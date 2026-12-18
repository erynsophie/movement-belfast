-- Update 4: progress photos.
-- Paste into Supabase > SQL Editor > New query > Run. Safe to run more than once.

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
