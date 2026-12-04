-- Static snapshot: the gold row follows the registry instead of a pinned id.
--
-- Gold series can change owners (gold-api.com observed daily -> GoldPrice.dev
-- spot and back). Before this migration the snapshot export pinned one gold
-- instrument id in three places: the export RPC WHERE clause, the two
-- static_snapshot_reader RLS policies, and the static snapshot generator
-- (scripts/update-static-snapshot.mjs). After the goldprice primary switch the
-- pinned id stops being primary, the RPC silently drops the gold row, and the
-- generator fails closed on "Export must contain exactly three unique
-- instruments".
--
-- This migration makes the database side primary-following:
--   * the export RPC returns whichever gold series is enabled AND is_primary;
--   * the reader policies allow the same dynamic gold row.
-- The public snapshot contract (ticker XAU, spot XAU/USD, USD per troy ounce)
-- is unchanged and stays stable across series changes; the generator accepts
-- the known gold series and resolves history from the returned instrument id.
-- A future gold series change therefore needs no snapshot migration again.
--
-- Idempotent by design (safe to re-run): create or replace plus
-- drop policy if exists / create policy. Grants and the reader role are
-- unchanged; the asset_key column grant is widened because the new policies
-- filter on it.

grant select (asset_key) on public.asset_instruments_v2 to static_snapshot_reader;

drop policy if exists static_snapshot_instruments_read on public.asset_instruments_v2;
create policy static_snapshot_instruments_read on public.asset_instruments_v2
  for select to static_snapshot_reader
  using (id in ('brent_yahoo_bzf', 'sp500_yahoo_gspc')
    or (asset_key = 'gold' and enabled and is_primary));

drop policy if exists static_snapshot_prices_read on public.asset_price_snapshots_v2;
create policy static_snapshot_prices_read on public.asset_price_snapshots_v2
  for select to static_snapshot_reader
  using (instrument_id in ('brent_yahoo_bzf', 'sp500_yahoo_gspc')
    or exists (select 1 from public.asset_instruments_v2 g
      where g.id = instrument_id and g.asset_key = 'gold'
        and g.enabled and g.is_primary));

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
    order by p.observation_date desc nulls last,
      p.price_timestamp desc nulls last, p.id desc
    limit 1
  ) s on true
  where i.enabled and i.is_primary
    and (i.id in ('brent_yahoo_bzf', 'sp500_yahoo_gspc') or i.asset_key = 'gold');
$function$;

comment on function public.export_static_snapshot_v2() is
  'Exports the latest closed Yahoo daily observation for BZ=F and ^GSPC, plus the latest timestamped XAU observation from the registry primary enabled gold series. Current forming Yahoo daily bars are excluded. The gold row follows is_primary and enabled; no gold instrument id is pinned.';

-- Fail atomically if the owner or public caller grants diverge.
do $verify_static_snapshot_v2_gold_following$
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
     'Exports the latest closed Yahoo daily observation for BZ=F and ^GSPC, plus the latest timestamped XAU observation from the registry primary enabled gold series. Current forming Yahoo daily bars are excluded. The gold row follows is_primary and enabled; no gold instrument id is pinned.' then
    raise exception 'export_static_snapshot_v2 comment differs from intended contract';
  end if;
end;
$verify_static_snapshot_v2_gold_following$;

notify pgrst, 'reload schema';
