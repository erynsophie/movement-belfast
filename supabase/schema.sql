-- =====================================================================
-- Movement check-in portal: database setup
-- Paste this whole file into Supabase > SQL Editor > New query > Run.
-- Safe to run more than once: it only adds what is missing and never deletes data.
-- =====================================================================

-- ---------- Roles ----------
do $$ begin
  create type public.app_role as enum ('member', 'coach', 'admin');
exception when duplicate_object then null;
end $$;

-- ---------- People (one row per login) ----------
create table if not exists public.profiles (
  id                 uuid primary key references auth.users(id) on delete cascade,
  email              text,
  full_name          text not null default '',
  phone              text not null default '',
  role               public.app_role not null default 'member',
  rag                char(1) not null default 'G' check (rag in ('R','A','G')),   -- R daily, A weekly, G fortnightly
  coach_id           uuid references public.profiles(id) on delete set null,
  goal               text not null default 'lose' check (goal in ('lose','gain','maintain')),
  kcal_target        int  not null default 2000 check (kcal_target > 0),
  protein_target     int  not null default 120  check (protein_target > 0),
  start_date         date not null default current_date,
  last_coach_contact date not null default current_date,
  active             boolean not null default true,
  created_at         timestamptz not null default now()
);
alter table public.profiles add column if not exists paused_until date;

-- ---------- Daily entries members submit ----------
create table if not exists public.check_ins (
  id          bigint generated always as identity primary key,
  member_id   uuid not null references public.profiles(id) on delete cascade,
  entry_date  date not null,
  kcal_in     int check (kcal_in >= 0),
  kcal_out    int check (kcal_out >= 0),
  protein     int check (protein >= 0),
  weight      numeric(5,1) check (weight > 0),
  body_fat    numeric(4,1) check (body_fat >= 0 and body_fat <= 70),
  note        text not null default '',
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (member_id, entry_date)
);
-- Sleep, mood and steps (added in update 2)
alter table public.check_ins add column if not exists sleep_rating smallint check (sleep_rating between 1 and 10);
alter table public.check_ins add column if not exists mood_rating  smallint check (mood_rating between 1 and 10);
alter table public.check_ins add column if not exists steps        int      check (steps >= 0);
alter table public.check_ins add column if not exists sleep_note   text not null default '';
alter table public.check_ins add column if not exists mood_note    text not null default '';
create index if not exists check_ins_date_idx on public.check_ins (entry_date);

-- ---------- Private coach notes (members never see these) ----------
create table if not exists public.coach_notes (
  member_id  uuid primary key references public.profiles(id) on delete cascade,
  notes      text not null default '',
  updated_by uuid references public.profiles(id) on delete set null,
  updated_at timestamptz not null default now()
);

-- ---------- History of coach check-ins (who contacted whom, when) ----------
create table if not exists public.contact_log (
  id           bigint generated always as identity primary key,
  member_id    uuid not null references public.profiles(id) on delete cascade,
  coach_id     uuid references public.profiles(id) on delete set null,
  contacted_on date not null default current_date,
  message      text not null default '',
  created_at   timestamptz not null default now()
);

-- ---------- Helper functions used by the security rules ----------
create or replace function public.is_staff() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select role in ('coach','admin') from public.profiles where id = auth.uid()), false)
$$;

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select role = 'admin' from public.profiles where id = auth.uid()), false)
$$;

-- ---------- Every new login gets a profile automatically (as a member) ----------
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, email, full_name)
  values (new.id, new.email, coalesce(new.raw_user_meta_data->>'full_name', ''));
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------- Stop people giving themselves extra powers ----------
-- Only admins can change roles. Members can only change their own name and phone.
-- (Changes made in the SQL Editor have no logged-in user, so they are allowed:
--  that is how you make your first admin.)
create or replace function public.guard_profile_update() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then
    return new;
  end if;
  if new.role is distinct from old.role and not public.is_admin() then
    raise exception 'Only an admin can change roles';
  end if;
  if not public.is_staff() then
    new.email := old.email;  new.role := old.role;  new.rag := old.rag;
    new.coach_id := old.coach_id;  new.goal := old.goal;
    new.kcal_target := old.kcal_target;  new.protein_target := old.protein_target;
    new.start_date := old.start_date;  new.last_coach_contact := old.last_coach_contact;
    new.active := old.active;  new.paused_until := old.paused_until;
  end if;
  return new;
end $$;

drop trigger if exists guard_profile on public.profiles;
create trigger guard_profile
  before update on public.profiles
  for each row execute function public.guard_profile_update();

create or replace function public.touch_updated_at() returns trigger
language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists check_ins_touch on public.check_ins;
create trigger check_ins_touch
  before update on public.check_ins
  for each row execute function public.touch_updated_at();

-- ---------- Row level security: who can see and change what ----------
alter table public.profiles    enable row level security;
alter table public.check_ins   enable row level security;
alter table public.coach_notes enable row level security;
alter table public.contact_log enable row level security;

-- Profiles: you see yourself; coaches and admins see everyone.
drop policy if exists "profiles read" on public.profiles;
create policy "profiles read"   on public.profiles for select to authenticated
  using (id = auth.uid() or public.is_staff());
drop policy if exists "profiles update" on public.profiles;
create policy "profiles update" on public.profiles for update to authenticated
  using (id = auth.uid() or public.is_staff())
  with check (id = auth.uid() or public.is_staff());
-- No insert or delete policy: profiles are created by the trigger above and
-- removed by deleting the user in Supabase > Authentication > Users.

-- Check-ins: members read and write only their own; coaches and admins read all.
drop policy if exists "check_ins read" on public.check_ins;
create policy "check_ins read"          on public.check_ins for select to authenticated
  using (member_id = auth.uid() or public.is_staff());
drop policy if exists "check_ins member insert" on public.check_ins;
create policy "check_ins member insert" on public.check_ins for insert to authenticated
  with check (member_id = auth.uid());
drop policy if exists "check_ins member update" on public.check_ins;
create policy "check_ins member update" on public.check_ins for update to authenticated
  using (member_id = auth.uid()) with check (member_id = auth.uid());
drop policy if exists "check_ins admin delete" on public.check_ins;
create policy "check_ins admin delete"  on public.check_ins for delete to authenticated
  using (public.is_admin());

-- Coach notes and contact history: coaches and admins only.
drop policy if exists "notes staff read" on public.coach_notes;
create policy "notes staff read"   on public.coach_notes for select to authenticated using (public.is_staff());
drop policy if exists "notes staff insert" on public.coach_notes;
create policy "notes staff insert" on public.coach_notes for insert to authenticated with check (public.is_staff());
drop policy if exists "notes staff update" on public.coach_notes;
create policy "notes staff update" on public.coach_notes for update to authenticated using (public.is_staff()) with check (public.is_staff());
drop policy if exists "log staff read" on public.contact_log;
create policy "log staff read"     on public.contact_log for select to authenticated using (public.is_staff());
drop policy if exists "log staff insert" on public.contact_log;
create policy "log staff insert"   on public.contact_log for insert to authenticated with check (public.is_staff() and coach_id = auth.uid());

-- ---------- Table permissions (logged-in users only; nothing for anonymous visitors) ----------
revoke all on public.profiles, public.check_ins, public.coach_notes, public.contact_log from anon;
grant select, update                 on public.profiles    to authenticated;
grant select, insert, update, delete on public.check_ins   to authenticated;
grant select, insert, update         on public.coach_notes to authenticated;
grant select, insert                 on public.contact_log to authenticated;
grant usage, select on all sequences in schema public to authenticated;
-- The invite-member function uses the admin (service_role) key; newer projects don't grant it automatically.
grant usage on schema public to service_role;
grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;
grant execute on all functions in schema public to service_role;

-- ---------- Live updates: coaches see new check-ins without refreshing ----------
do $$ begin
  if not exists (select 1 from pg_publication_tables
                 where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'check_ins') then
    alter publication supabase_realtime add table public.check_ins;
  end if;
end $$;

-- ---------- Profiles for anyone invited before this script first ran ----------
insert into public.profiles (id, email)
select u.id, u.email from auth.users u
where not exists (select 1 from public.profiles p where p.id = u.id);

-- =====================================================================
-- Added in update 4 (progress photos)
-- =====================================================================

-- The list of photos (the image files themselves live in Storage)
create table if not exists public.progress_photos (
  id         bigint generated always as identity primary key,
  member_id  uuid not null references public.profiles(id) on delete cascade,
  taken_on   date not null default current_date,
  pose       text not null check (pose in ('front','side','back','other')),
  path       text not null unique,
  note       text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists progress_photos_member_idx on public.progress_photos (member_id, taken_on);

-- Members see and manage their own photos; coaches and admins see everyone's.
alter table public.progress_photos enable row level security;
drop policy if exists "photos read" on public.progress_photos;
create policy "photos read"   on public.progress_photos for select to authenticated using (member_id = auth.uid() or public.is_staff());
drop policy if exists "photos insert" on public.progress_photos;
create policy "photos insert" on public.progress_photos for insert to authenticated with check (member_id = auth.uid() or public.is_staff());
drop policy if exists "photos delete" on public.progress_photos;
create policy "photos delete" on public.progress_photos for delete to authenticated using (member_id = auth.uid() or public.is_staff());

revoke all on public.progress_photos from anon;
grant select, insert, delete on public.progress_photos to authenticated;
grant all on public.progress_photos to service_role;
grant usage, select on all sequences in schema public to authenticated, service_role;

-- Private photo storage: one folder per member
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('progress-photos', 'progress-photos', false, 5242880, array['image/jpeg','image/png','image/webp'])
on conflict (id) do nothing;

drop policy if exists "progress photos read" on storage.objects;
create policy "progress photos read" on storage.objects for select to authenticated
  using (bucket_id = 'progress-photos' and ((storage.foldername(name))[1] = auth.uid()::text or public.is_staff()));
drop policy if exists "progress photos upload" on storage.objects;
create policy "progress photos upload" on storage.objects for insert to authenticated
  with check (bucket_id = 'progress-photos' and ((storage.foldername(name))[1] = auth.uid()::text or public.is_staff()));
drop policy if exists "progress photos delete" on storage.objects;
create policy "progress photos delete" on storage.objects for delete to authenticated
  using (bucket_id = 'progress-photos' and ((storage.foldername(name))[1] = auth.uid()::text or public.is_staff()));
