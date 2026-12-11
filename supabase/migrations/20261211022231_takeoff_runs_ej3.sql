-- takeoff_runs: the takeoff tool now reads EJ3 Measurements' roof reports (the
-- Residential Roof Report PDF EJ3DESIGN plots from AutoCAD; Report Reader
-- 2.25.0, takeoff-web: parser 'ej3', file type 'ej3-pdf'), so they join the
-- allowed values. Apply this before the takeoff app with Report Reader 2.25.0
-- is deployed. Without it, the row of every run the new reader makes is
-- refused. A kept EJ3 upload the app leaves for a person (one its reader
-- refuses, or one that fails any of the takeoff's own checks) still tells the
-- roofer that we're finishing the takeoff and will email it, but with no row
-- it never reaches the desk queue and alerts no one. Staff also don't see any
-- EJ3 run on the Takeoff activity page.
--
-- The lists are the live ones, dumped again on 2026-12-10 at 22:40 UTC, plus
-- the two new values. The live lists already carry values that no migration in
-- this folder adds (file types 'ridgetop-pdf', 'hover-pdf' and 'spec-book';
-- parsers 'ridgetop', 'hover-pdf' and 'roofing-specs'); they are kept. None of
-- the earlier values are removed, so every row already logged still passes.
-- Both checks change in the one transaction the migration runs in (like every
-- migration here, it has no begin or commit of its own): there is no moment
-- with either one missing, and a failure leaves both as they were.
alter table public.takeoff_runs drop constraint takeoff_runs_file_type_check;
alter table public.takeoff_runs add constraint takeoff_runs_file_type_check check (file_type = any (array[
  'eagleview-pdf', 'eagleview-xml', 'eagleview-dxf', 'hover-xml', 'applicad-xml', 'roofr-pdf', 'instantroofer-pdf',
  'rooforders-pdf', 'iroofing-pdf', 'sketchmyroof-pdf', 'roofscope-pdf', 'firstmate-pdf', 'nearmap-pdf', 'ridgetop-pdf',
  'hover-pdf', 'ej3-pdf', 'roof-plan', 'spec-book', 'other', 'walls'
]::text[]));
alter table public.takeoff_runs drop constraint takeoff_runs_parser_check;
alter table public.takeoff_runs add constraint takeoff_runs_parser_check check (parser = any (array[
  'eagleview', 'eagleview-xml', 'eagleview-dxf', 'hover', 'applicad', 'roofr', 'instantroofer', 'rooforders',
  'iroofing', 'sketchmyroof', 'firstmate', 'nearmap', 'ridgetop', 'hover-pdf', 'ej3', 'plan-trace', 'roofing-specs',
  'ai', 'none', 'walls'
]::text[]));
