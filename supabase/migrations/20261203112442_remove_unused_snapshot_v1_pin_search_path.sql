-- Remove the obsolete public.export_static_snapshot_v1() RPC and pin the
-- search_path of the public tension-history statistics functions.
--
-- Consumer audit (2026-12-03): no active consumers of export_static_snapshot_v1()
-- remain. Repository code, scripts, workflows and tests call only
-- export_static_snapshot_v2(); pg_proc bodies, pg_depend and cron.job hold no
-- references to v1. The historical creation migrations stay untouched and the
-- static_snapshot_reader role, its grants/policies, tables, history and data are
-- not dropped here.
--
-- The statistics functions keep their exact calculation logic, signatures,
-- volatility, owners, grants and trigger behaviour; only search_path is pinned
-- to '' and the catalog functions they call are schema-qualified explicitly,
-- matching the style of export_static_snapshot_v2(). SECURITY DEFINER/INVOKER
-- is unchanged for both functions.

-- 1. Drop the obsolete v1 RPC (its execute grants and comment drop with it).
drop function if exists public.export_static_snapshot_v1();

-- 2. Pin search_path = '' for the statistics helper.
create or replace function public.compute_tension_history_stats(current_value integer)
returns jsonb
language sql
stable
set search_path = ''
as $$
  with s as (
    select
      pg_catalog.count(*)::int as days,
      pg_catalog.count(*) filter (where th.value < current_value)::int as below_days,
      pg_catalog.count(*) filter (where th.value > current_value)::int as above_days,
      pg_catalog.count(*) filter (where th.value = current_value)::int as equal_days,
      pg_catalog.percentile_cont(0.5) within group (order by th.value) as median,
      pg_catalog.min(th.value) as min_v,
      pg_catalog.max(th.value) as max_v,
      pg_catalog.min(th.date) as first_date,
      pg_catalog.max(th.date) as last_date
    from public.tension_history th
  )
  select case
    when days = 0 then null
    else pg_catalog.jsonb_build_object(
      'days', days,
      'below_days', below_days,
      'above_days', above_days,
      'equal_days', equal_days,
      'median', pg_catalog.round(median::numeric, 1),
      'min', min_v,
      'max', max_v,
      'first_date', first_date,
      'last_date', last_date,
      'value', current_value
    )
  end
  from s;
$$;

-- 3. Pin search_path = '' for the trigger function (same body).
create or replace function public.set_cached_tension_history_stats()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.history_stats := public.compute_tension_history_stats(new.value);
  return new;
end;
$$;
