-- Update 2: sleep rating, mood rating and steps on the daily check-in.
-- Paste into Supabase > SQL Editor > New query > Run. Safe to run more than once.
alter table public.check_ins add column if not exists sleep_rating smallint check (sleep_rating between 1 and 10);
alter table public.check_ins add column if not exists mood_rating  smallint check (mood_rating between 1 and 10);
alter table public.check_ins add column if not exists steps        int      check (steps >= 0);
alter table public.check_ins add column if not exists sleep_note   text not null default '';
alter table public.check_ins add column if not exists mood_note    text not null default '';
