-- Update 3: let coaches pause a member's check-ins (holidays, injury breaks).
-- Paste into Supabase > SQL Editor > New query > Run. Safe to run more than once.
alter table public.profiles add column if not exists paused_until date;

-- Members still can't change anything except their own name and phone.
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
