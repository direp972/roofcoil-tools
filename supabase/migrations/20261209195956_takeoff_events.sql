-- What a roofer does in the takeoff tool that leaves no other trace: a sign-in, a report PDF
-- downloaded, a saved report opened from the history, a measurement run again. The takeoff
-- app writes these as the roofer (own rows only, throttled), and only staff read them
-- (roofcoil.com/takeoff-activity.html). No file contents, prices or IP addresses.
create table public.takeoff_events (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  kind text not null check (kind in ('signed_in', 'pdf_downloaded', 'report_opened', 'ran_again')),
  run_id uuid,
  report_id uuid,
  project_id uuid,
  detail text check (char_length(detail) <= 200),
  device text check (char_length(device) <= 300)
);

comment on table public.takeoff_events is
  'Takeoff tool activity with no other trace: signed_in (device = user agent), pdf_downloaded (detail = the PDF''s file name), report_opened (a saved report or project opened from the history), ran_again (a saved measurement loaded to run again). Written by the roofer''s own session (insert only, under 300 an hour); staff read. No file contents, prices or IP addresses.';

create index takeoff_events_user_created on public.takeoff_events (user_id, created_at desc);

alter table public.takeoff_events enable row level security;

-- the throttle counts the roofer's own last hour, which their insert policy cannot see for itself
create or replace function public.takeoff_events_last_hour()
returns integer
language sql
stable
security definer
set search_path to ''
as $function$
  select count(*)::integer
  from public.takeoff_events
  where user_id = auth.uid()
    and created_at > now() - interval '1 hour';
$function$;

revoke all on function public.takeoff_events_last_hour() from public, anon;
grant execute on function public.takeoff_events_last_hour() to authenticated;

create policy "roofer notes own takeoff events"
  on public.takeoff_events
  for insert
  to authenticated
  with check (
    user_id = (select auth.uid())
    and (select public.takeoff_events_last_hour()) < 300
  );

create policy "staff read takeoff events"
  on public.takeoff_events
  for select
  to authenticated
  using ((select public.is_staff()));

-- id, created_at and user_id always come from their defaults: the roofer sends only these columns
revoke all on public.takeoff_events from public, anon, authenticated;
grant insert (kind, run_id, report_id, project_id, detail, device) on public.takeoff_events to authenticated;
grant select on public.takeoff_events to authenticated;
