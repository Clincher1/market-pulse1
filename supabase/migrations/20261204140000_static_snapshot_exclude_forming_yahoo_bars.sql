-- Static snapshot: restore the forming-Yahoo-bar exclusion in the export.
--
-- The tracked v2 RPC (migrations 20261123170000_static_snapshot_closed_yahoo_bars.sql
-- and 20261125181705_track_static_snapshot_v2_rpc.sql) has always excluded
-- forming Yahoo daily bars — "Current forming Yahoo daily bars are excluded" —
-- by skipping rows dated on or after the export UTC date for BZ=F and ^GSPC.
-- The 20261204130000 gold-primary-following redefine kept the gold-follows-
-- is_primary change but accidentally dropped that date filter. A backfilled
-- forming bar (e.g. after an early contract-roll history write) then became the
-- "latest" row, leaked into the export, and failed the snapshot build with
-- "current daily bar is incomplete and must not enter the static snapshot".
--
-- This migration restores the documented contract deterministically: for the two
-- Yahoo daily instruments the lateral join skips any row dated on or after
-- the export's UTC date, so the export always returns the last closed
-- session bar. Gold is timestamped and keeps its same-day observation.
-- Idempotent (create or replace). The generator keeps its own date rule as
-- defence in depth.

create or replace function public.export_static_snapshot_v2()
returns jsonb
language sql stable security definer
set search_path = ''
set row_security = on
as $function$
  select pg_catalog.jsonb_build_object(
    'exportedAt', pg_catalog.to_char(pg_catalog.statement_timestamp() at time zone 'UTC',
      'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'rows', coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
      'id', i.id, 'provider', i.provider, 'symbol', i.provider_symbol,
      'instrumentType', i.instrument_type, 'currency', i.currency,
      'unit', i.unit, 'frequency', i.frequency,
      'value', s.price::text, 'observationDate', s.observation_date::text,
      'priceTimestamp', case when s.price_timestamp is not null then
        pg_catalog.to_char(s.price_timestamp at time zone 'UTC',
          'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') end,
      'sourceUrl', s.source_url
    ) order by i.id), '[]'::jsonb)
  )
  from public.asset_instruments_v2 i
  left join lateral (
    select p.price, p.observation_date, p.price_timestamp, p.source_url
    from public.asset_price_snapshots_v2 p
    where p.instrument_id = i.id
      and (i.id not in ('brent_yahoo_bzf', 'sp500_yahoo_gspc')
        or p.observation_date < (pg_catalog.statement_timestamp() at time zone 'UTC')::date)
    order by p.observation_date desc nulls last,
      p.price_timestamp desc nulls last, p.id desc
    limit 1
  ) s on true
  where i.enabled and i.is_primary
    and (i.id in ('brent_yahoo_bzf', 'sp500_yahoo_gspc') or i.asset_key = 'gold');
$function$;

comment on function public.export_static_snapshot_v2() is
  'Exports the latest closed Yahoo daily observation for BZ=F and ^GSPC, plus the latest timestamped XAU observation from the registry primary enabled gold series. Current forming Yahoo daily bars are excluded at export time (rows dated on or after the export UTC date are skipped for the Yahoo instruments). The gold row follows is_primary and enabled; no gold instrument id is pinned.';

-- Fail atomically if the owner or public caller grants diverge.
do $verify_static_snapshot_v2_no_forming_bars$
begin
  if (select pg_get_userbyid(p.proowner)
      from pg_proc p
      where p.oid = 'public.export_static_snapshot_v2()'::regprocedure)
      is distinct from 'postgres' then
    raise exception 'export_static_snapshot_v2 owner changed from postgres';
  end if;

  if not has_function_privilege('anon', 'public.export_static_snapshot_v2()', 'EXECUTE')
     or not has_function_privilege('authenticated', 'public.export_static_snapshot_v2()', 'EXECUTE')
     or not has_function_privilege('service_role', 'public.export_static_snapshot_v2()', 'EXECUTE')
     or has_function_privilege('public', 'public.export_static_snapshot_v2()', 'EXECUTE') then
    raise exception 'export_static_snapshot_v2 EXECUTE grants differ from intended surface';
  end if;

  if obj_description('public.export_static_snapshot_v2()'::regprocedure, 'pg_proc') is distinct from
     'Exports the latest closed Yahoo daily observation for BZ=F and ^GSPC, plus the latest timestamped XAU observation from the registry primary enabled gold series. Current forming Yahoo daily bars are excluded at export time (rows dated on or after the export UTC date are skipped for the Yahoo instruments). The gold row follows is_primary and enabled; no gold instrument id is pinned.' then
    raise exception 'export_static_snapshot_v2 comment differs from intended contract';
  end if;
end;
$verify_static_snapshot_v2_no_forming_bars$;

notify pgrst, 'reload schema';
