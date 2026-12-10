-- Saved takeoffs (public.takeoff_reports): a signed-in user's row may only point at that user's own files and runs.
-- Project masters (public.takeoff_projects): a signed-in user may only point a project at its own master files.
-- Runs (public.takeoff_runs): a run is never logged under an id another user's saved takeoff already holds.
--
-- Why: the insert policy checks only user_id = auth.uid() (and the hourly row limit). Nothing checked pdf_path,
-- result_path, source_path or run_id, so a signed-in roofer could save a row whose report files are in another user's
-- folder (or outside any folder), whose source_path names another user's upload, or whose run_id is another user's
-- run. Staff then see that row as a report of that run (the activity page's Report PDF, the staff run view
-- /?report=<run id>). A project's master had the same gap: takeoff_projects_before_update only checks that pdf_path
-- and result_path start with "<user_id>/<project id>/master-", so "master-x/../../../<another user>/..." got past it,
-- and staff open that file as the project's "Master report PDF" (the browser resolves the "..").
-- Also: the app saves a takeoff's rows before it logs the run, under a run id the browser picks, so an id one account
-- saved rows under could afterwards be logged as another account's run; and created_at is the signed-in user's to
-- set, so a back-dated row was never counted by the insert policy's hourly limit (which a many-row insert also got
-- past: the policy counts only rows already saved before the statement) and a forward-dated one stayed at the top of
-- the user's lists.
--
-- What it adds (nothing is replaced, dropped or rewritten; no existing row is read, changed or re-checked):
--   * public.takeoff_report_path_ok(path, user_id): whether a storage path is in that user's own folder, the way
--     storage's own folder rule reads it: it starts with "<user_id>/", and has no empty, "." or ".." part, no
--     backslash, no control character, and no "%", "?" or "#". (The takeoff tool downloads a path without encoding
--     it, and a browser or Node fetch reads "%2e%2e", ".%2e" and "%2e." in a URL as "..": "<user_id>/%2e%2e/<another
--     user>/..." is another user's file to the reader. "?" and "#" would end the path. The app's paths never have
--     any of the three: they are made of uuids.)
--   * public.takeoff_report_run_taken(run_id): whether a run id is already another user's than the signed-in one's
--     (a takeoff_runs row, a takeoff_reports row, or a desk request on another user's run). SECURITY DEFINER: it has
--     to see other users' rows, which RLS hides from the signed-in user. It answers true/false only.
--   * the trigger takeoff_reports_before_write (BEFORE INSERT, and BEFORE UPDATE of user_id, run_id, pdf_path,
--     result_path, source_path or created_at), on a write by a signed-in user (current_user = 'authenticated') that
--     is not staff (public.is_staff(): the staff table): it refuses the row, with SQLSTATE 42501, when
--       - pdf_path or result_path is not in the row owner's own folder, or
--       - source_path is set and is not in the row owner's own folder, or
--       - run_id is set and is already another user's run (see takeoff_report_run_taken), or
--       - created_at is more than 15 minutes before the database's clock or more than 2 minutes after it (the app
--         sends its server's time of the save, at most a few seconds old; leaving it out gives now()), or
--       - on an INSERT, the user already has 100 or more rows saved in the last hour (recent_takeoff_report_rows(),
--         the insert policy's own count and limit). Counted here, row by row, it also sees the rows the same
--         statement saved before this one, so a single many-row insert is held to the limit as well.
--     A run that does not exist yet is allowed: the app saves a takeoff's rows first and logs its run afterwards.
--     On an UPDATE only a column that changes is checked (and every path and the run when user_id changes), so the
--     page's "fill in the source hash" update of an old row is never refused for what the row already holds.
--   * the index takeoff_reports_run on takeoff_reports (run_id), for those lookups (and the staff run view's).
--   * public.takeoff_runs_id_owner() and its trigger takeoff_runs_id_owner (BEFORE INSERT on takeoff_runs): it refuses
--     a run whose id another user's saved takeoff (a takeoff_reports row) already holds, with SQLSTATE 23505
--     (unique_violation). The takeoff tool's insertRun answers 23505 by logging the run under a fresh id; the desk
--     tick's orphan-upload intake catches it for that upload and goes on. Every writer is checked (the service role,
--     definer functions, the SQL editor): no legitimate run shares its id with another user's saved takeoff.
--     SECURITY DEFINER, to see every user's rows.
--   * public.takeoff_projects_master_path() and its trigger takeoff_projects_master_path (BEFORE UPDATE of pdf_path or
--     result_path on takeoff_projects): on a write by a signed-in user it refuses (SQLSTATE 42501) a changed, non-null
--     pdf_path that is not exactly "<user_id>/<project id>/master-<uuid>/report.pdf", or result_path that is not
--     exactly ".../result.json": the two files the app's master route saves, the same shape storage's own policy for
--     project masters allows (takeoff_project_master_path_ok). Triggers on one event fire in name order, so it runs
--     after takeoff_projects_before_update, which it leaves as it is (that one may clear both paths; null is fine).
--     Staff get the same check, as they do in takeoff_projects_before_update: their own projects' masters are saved by
--     the same route. The desk (takeoff_cases_project_state, a definer function: cases/<request>/master/...) and the
--     service role are not checked.
-- Not checked (takeoff_reports and takeoff_projects): the service role (the desk's Send writes the roofer's history
-- under cases/<request>/ and a desk request id), SECURITY DEFINER functions, the SQL editor, and (for takeoff_reports)
-- staff on the staff table. No policy, grant or column of takeoff_reports, takeoff_projects or takeoff_runs changes,
-- and no existing trigger is replaced.
-- What it cannot stop: a signed-in user can still save a row for their own files and their own run with whatever
-- figures and "verified" they like (the app's server saves as the user), and the content of their own files (a wall
-- takeoff's result.json names its drawings: the takeoff tool must take that path only as the owner's own upload).
-- Closing those is an app change: save rows with the service role and drop the signed-in INSERT; read a saved file's
-- content as the owner's data.
--
-- One paste in the Supabase SQL editor. It runs in one transaction and can be run again (functions are created or
-- replaced, the index only if missing, the triggers created or replaced). It stops, and changes nothing, if a
-- prerequisite is missing or if one of its functions is already there with a different body. It waits at most 2
-- seconds for each table's lock, taking takeoff_projects first and takeoff_reports last, so a save waiting behind it
-- waits seconds at most (inside the 8-second limits of the app's requests); if it cannot get a lock it stops, changes
-- nothing, and is run again.
set local lock_timeout = '2s';

do $need$
begin
  if to_regclass('public.takeoff_reports') is null or to_regclass('public.takeoff_runs') is null
     or to_regclass('public.takeoff_redo_requests') is null or to_regclass('public.takeoff_projects') is null
     or to_regprocedure('public.is_staff()') is null or to_regprocedure('public.recent_takeoff_report_rows()') is null
     or (select count(*) from information_schema.columns
          where table_schema = 'public' and table_name = 'takeoff_reports'
            and column_name in ('user_id', 'run_id', 'pdf_path', 'result_path', 'source_path', 'created_at')) <> 6
     or (select count(*) from information_schema.columns
          where table_schema = 'public' and table_name = 'takeoff_runs' and column_name in ('id', 'user_id')) <> 2
     or (select count(*) from information_schema.columns
          where table_schema = 'public' and table_name = 'takeoff_projects'
            and column_name in ('id', 'user_id', 'pdf_path', 'result_path')) <> 4 then
    raise exception 'takeoff_reports, takeoff_runs, takeoff_redo_requests, takeoff_projects, is_staff() or recent_takeoff_report_rows() is missing: nothing applied' using errcode = '55000';
  end if;
end $need$;

-- (applied as reviewed: each function this file makes is either not there yet or already exactly as this file makes it)
do $guard$
begin
  if exists (select 1
               from (values ('public.takeoff_report_path_ok(text, uuid)', '47fdd981e787731c5b179fee18d89467'),
                            ('public.takeoff_report_run_taken(uuid)', 'd9d9dfb65aabe0d4f52da81270864349'),
                            ('public.takeoff_reports_before_write()', 'a084f27f401d40112f8c8cbb8f931102'),
                            ('public.takeoff_runs_id_owner()', 'd6de9921d76d1e490643cc417e66666a'),
                            ('public.takeoff_projects_master_path()', '3692f6e4d5288be4ddf1ac52048c625f')) as f (sig, body_md5)
               join pg_proc p on p.oid = to_regprocedure(f.sig)
              where md5(p.prosrc) <> f.body_md5) then
    raise exception 'a takeoff_reports, takeoff_runs or takeoff_projects check function is already there with a different body: nothing applied' using errcode = '55000';
  end if;
end $guard$;

-- ---------------------------------------------------------------------------------------------------------------------
-- Whether a storage path is in this user's own folder: "<user_id>/" and at least one more part; no empty part (no
-- leading, trailing or double slash), no "." or ".." part, no backslash, no control character, no "%", "?" or "#" (a
-- reader that puts the path in a URL as it is would read "%2e%2e" as "..", and "?" or "#" as the end of the path).
create or replace function public.takeoff_report_path_ok(p_path text, p_user uuid)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(
    starts_with(p_path, p_user::text || '/')
    and p_path ~ '^[^/]+(/[^/]+)+$'
    and p_path !~ '(^|/)\.\.?(/|$)'
    and p_path !~ '[[:cntrl:]\\%?#]',
    false)
$$;
revoke all on function public.takeoff_report_path_ok(text, uuid) from public, anon, authenticated;
grant execute on function public.takeoff_report_path_ok(text, uuid) to authenticated, service_role;
comment on function public.takeoff_report_path_ok(text, uuid) is
  'Whether a storage path is in this user''s own folder ("<user_id>/...", no empty, "." or ".." part, no backslash, control character, "%", "?" or "#"). Used by takeoff_reports_before_write.';

-- Whether a run id is already another user's than the signed-in one's: a run, a saved takeoff, or a desk request on
-- another user's run. (A run id nobody has used yet is not taken: the app logs a run after saving its rows.)
create or replace function public.takeoff_report_run_taken(p_run uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  return exists (select 1 from public.takeoff_runs r where r.id = p_run and r.user_id is distinct from auth.uid())
      or exists (select 1 from public.takeoff_reports t where t.run_id = p_run and t.user_id is distinct from auth.uid())
      or exists (select 1 from public.takeoff_redo_requests q join public.takeoff_runs r on r.id = q.run_id
                  where q.id = p_run and r.user_id is distinct from auth.uid());
end;
$$;
revoke all on function public.takeoff_report_run_taken(uuid) from public, anon, authenticated;
grant execute on function public.takeoff_report_run_taken(uuid) to authenticated, service_role;
comment on function public.takeoff_report_run_taken(uuid) is
  'Whether a run id is already another user''s than the signed-in user''s (a run, a saved takeoff, or a desk request on another user''s run). Used by takeoff_reports_before_write.';

-- The check itself. SECURITY INVOKER, so current_user is the writer: only a signed-in user's write ('authenticated')
-- is checked, as takeoff_projects_before_update does; and of those, not staff on the staff table. VOLATILE (the
-- default), so its row count sees the rows the same statement saved before this one.
create or replace function public.takeoff_reports_before_write()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  every_column boolean;
  bad text;
begin
  if current_user <> 'authenticated' then
    return new;
  end if;
  every_column := tg_op = 'INSERT' or new.user_id is distinct from old.user_id;
  if new.pdf_path is not null and (every_column or new.pdf_path is distinct from old.pdf_path)
     and not public.takeoff_report_path_ok(new.pdf_path, new.user_id) then
    bad := 'pdf_path';
  elsif new.result_path is not null and (every_column or new.result_path is distinct from old.result_path)
     and not public.takeoff_report_path_ok(new.result_path, new.user_id) then
    bad := 'result_path';
  elsif new.source_path is not null and (every_column or new.source_path is distinct from old.source_path)
     and not public.takeoff_report_path_ok(new.source_path, new.user_id) then
    bad := 'source_path';
  elsif new.run_id is not null and (every_column or new.run_id is distinct from old.run_id)
     and public.takeoff_report_run_taken(new.run_id) then
    bad := 'run_id';
  elsif (tg_op = 'INSERT' or new.created_at is distinct from old.created_at)
     and (new.created_at < now() - interval '15 minutes' or new.created_at > now() + interval '2 minutes') then
    bad := 'created_at';
  elsif tg_op = 'INSERT' and public.recent_takeoff_report_rows() >= 100 then
    bad := 'rows';
  end if;
  if bad is null or coalesce(public.is_staff(), false) then
    return new;
  end if;
  if bad = 'run_id' then
    raise exception using
      errcode = '42501',
      message = 'takeoff_reports.run_id is another user''s run',
      detail = 'A signed-in user can save a takeoff report only under their own run, a new run id nobody has used yet, '
               'or no run (null). This run id already belongs to another user''s run, saved report or desk request.',
      hint = 'Only the service role (the desk''s Send) and staff can file a report under another user''s run.';
  end if;
  if bad = 'created_at' then
    raise exception using
      errcode = '42501',
      message = 'takeoff_reports.created_at must be the time the report is saved',
      detail = 'A signed-in user''s saved takeoff report is dated when it is saved: created_at may be at most 15 '
               'minutes before the database''s clock and at most 2 minutes after it.',
      hint = 'Leave created_at out (it defaults to now()), or send the server''s own time of the save. Only the service '
             'role and staff can date a report otherwise.';
  end if;
  if bad = 'rows' then
    raise exception using
      errcode = '42501',
      message = 'takeoff_reports: at most 100 saved takeoff reports an hour',
      detail = 'A signed-in user can save at most 100 takeoff reports in an hour (the insert policy''s limit). It is '
               'counted row by row, so the rows one statement saves count too.',
      hint = 'Try again later. The service role and staff are not held to it.';
  end if;
  raise exception using
    errcode = '42501',
    message = format('takeoff_reports.%s must be a file in the row owner''s own folder ("<user_id>/...")', bad),
    detail = 'A signed-in user can save a takeoff report only for files in their own storage folder: pdf_path, '
             'result_path and source_path (when set) start with the row''s user_id and a slash, with no empty, "." '
             'or ".." part, no backslash, no control character and no "%", "?" or "#".',
    hint = 'Only the service role (the desk''s Send, which writes under cases/) and staff can save other paths.';
end;
$$;
revoke all on function public.takeoff_reports_before_write() from public, anon, authenticated;
grant execute on function public.takeoff_reports_before_write() to service_role;
comment on function public.takeoff_reports_before_write() is
  'A signed-in, non-staff write to takeoff_reports may only name the owner''s own files (pdf_path, result_path, source_path) and a run that is not another user''s (run_id), dated when it is saved (created_at), within 100 rows an hour. The service role, definer functions and the SQL editor are not checked.';

-- ---------------------------------------------------------------------------------------------------------------------
-- A run, as it is logged: never under an id another user's saved takeoff already holds. The app saves a takeoff's rows
-- first and logs its run afterwards, under a run id the browser picks, so without this an id one account saved rows
-- under could afterwards be logged as another account's run, and the staff run view (/?report=<run id>) would open the
-- first account's row as that run's takeoff. SQLSTATE 23505, which the takeoff tool's insertRun already answers by
-- logging the run under a fresh id (and which the desk tick's orphan-upload intake catches for that one upload). Every
-- writer is checked; SECURITY DEFINER, to see every user's rows.
create or replace function public.takeoff_runs_id_owner()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (select 1 from public.takeoff_reports t where t.run_id = new.id and t.user_id is distinct from new.user_id) then
    raise exception using
      errcode = '23505',
      message = 'takeoff_runs.id is already the run id of another user''s saved takeoff',
      detail = 'A run is logged only under its own user''s id: another user already saved a takeoff report under '
               'this run id.',
      hint = 'Log the run under a fresh id (the takeoff tool does that on 23505).';
  end if;
  return new;
end;
$$;
revoke all on function public.takeoff_runs_id_owner() from public, anon, authenticated;
grant execute on function public.takeoff_runs_id_owner() to service_role;
comment on function public.takeoff_runs_id_owner() is
  'Refuses (23505) a takeoff_runs row whose id another user''s takeoff_reports row already holds as its run_id, so a run is never logged for one user under rows another user saved. Every writer is checked.';

-- ---------------------------------------------------------------------------------------------------------------------
-- A project's master, as a signed-in user may set it: exactly the two files the app's master route saves,
-- "<user_id>/<project id>/master-<uuid>/report.pdf" (pdf_path) and ".../result.json" (result_path), the shape storage's
-- own policy for project masters allows (takeoff_project_master_path_ok). takeoff_projects_before_update (unchanged,
-- and first: triggers on one event fire in name order) checks only the "<user_id>/<project id>/master-" start. Only a
-- path that changes and is not null is checked; the service role and definer functions (the desk's
-- cases/<request>/master/...) are not.
create or replace function public.takeoff_projects_master_path()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  dir text := '^' || new.user_id::text || '/' || new.id::text
              || '/master-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/';
  bad text;
  file text;
begin
  if current_user <> 'authenticated' then
    return new;
  end if;
  if new.pdf_path is not null and new.pdf_path is distinct from old.pdf_path
     and not coalesce(new.pdf_path ~ (dir || 'report\.pdf$'), false) then
    bad := 'pdf_path';
    file := 'report.pdf';
  elsif new.result_path is not null and new.result_path is distinct from old.result_path
     and not coalesce(new.result_path ~ (dir || 'result\.json$'), false) then
    bad := 'result_path';
    file := 'result.json';
  end if;
  if bad is null then
    return new;
  end if;
  raise exception using
    errcode = '42501',
    message = format('takeoff_projects.%s must be the project''s own master file ("<user_id>/<project id>/master-<uuid>/%s")', bad, file),
    detail = 'A signed-in user can point a project only at the master files the takeoff tool saves for it: '
             '"<user_id>/<project id>/master-<uuid>/report.pdf" and ".../result.json", with that project''s own '
             'user_id and id and a lower-case uuid.',
    hint = 'Only the service role and the desk''s own functions can set another master path.';
end;
$$;
revoke all on function public.takeoff_projects_master_path() from public, anon, authenticated;
grant execute on function public.takeoff_projects_master_path() to service_role;
comment on function public.takeoff_projects_master_path() is
  'A signed-in user''s change to a project''s pdf_path / result_path must be exactly "<user_id>/<project id>/master-<uuid>/report.pdf" / ".../result.json". Runs after takeoff_projects_before_update (name order). The service role and definer functions are not checked.';

-- ---------------------------------------------------------------------------------------------------------------------
-- The triggers and the index, one table at a time: takeoff_projects (no rows yet, few writes) first, takeoff_reports
-- (the signed-in saves) last, so the lock on takeoff_reports is held only for the last two statements.
create or replace trigger takeoff_projects_master_path
  before update of pdf_path, result_path on public.takeoff_projects
  for each row execute function public.takeoff_projects_master_path();

create or replace trigger takeoff_runs_id_owner
  before insert on public.takeoff_runs
  for each row execute function public.takeoff_runs_id_owner();

create or replace trigger takeoff_reports_before_write
  before insert or update of user_id, run_id, pdf_path, result_path, source_path, created_at on public.takeoff_reports
  for each row execute function public.takeoff_reports_before_write();

create index if not exists takeoff_reports_run on public.takeoff_reports (run_id) where run_id is not null;

