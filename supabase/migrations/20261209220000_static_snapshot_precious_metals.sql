-- Статический снимок: публикация серебра, платины и палладия.
--
-- Ряды уже существуют и наполняются: update-assets пишет последнее наблюдение
-- gold-api.com за UTC-сутки в asset_price_snapshots_v2 через функции
-- record_silver_observation / record_platinum_observation /
-- record_palladium_observation (миграции 20261205120000 и 20261205130000).
-- Публичный экспорт снимка при этом отдавал только золото и спот Brent, поэтому
-- на статических страницах (и в JSON-LD) этих трёх металлов не было.
--
-- Что меняет миграция (ровно одно): export_static_snapshot_v2 начинает отдавать
-- основные включённые ряды asset_key in ('gold','silver','platinum','palladium')
-- вместе с прежним рядом EIA. Состав золота и Brent не меняется, выбывшие строки
-- Yahoo не возвращаются, права и владелец функции переподтверждаются.
--
-- Порядок выката: миграция применяется ДО мержа клиентской части. После
-- применения старый клиент продолжает работать: он отвергает экспорт с
-- незнакомыми строками, поэтому публикация снимка останавливается до выката
-- новой версии, а не публикует неполный набор. Обратный порядок (сначала код)
-- дал бы отказ на каждом запуске, потому что контракт требует строк, которых
-- экспорт ещё не отдаёт.

-- Ряды обязаны существовать и быть основными: иначе экспорт молча потеряет металл.
do $verify_precious_metals_instruments$
declare
  missing text;
begin
  select pg_catalog.string_agg(expected.id, ', ')
    into missing
  from (values
    ('gold_api_xag_observed_daily', 'silver', 'XAG'),
    ('gold_api_xpt_observed_daily', 'platinum', 'XPT'),
    ('gold_api_xpd_observed_daily', 'palladium', 'XPD')
  ) as expected(id, asset_key, symbol)
  where not exists (
    select 1 from public.asset_instruments_v2 i
    where i.id = expected.id and i.asset_key = expected.asset_key
      and i.provider_symbol = expected.symbol
      and i.unit = 'usd_per_troy_ounce'
      and i.enabled and i.is_primary
  );

  if missing is not null then
    raise exception 'Precious-metal series missing or not primary/enabled: %', missing;
  end if;
end;
$verify_precious_metals_instruments$;

create or replace function public.export_static_snapshot_v2()
returns jsonb
language sql
stable security definer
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
      -- Дневной ряд EIA публикует только закрытые дни; точка за текущие UTC-сутки
      -- в снимок не попадает. Наблюдения металлов — с меткой времени, для них
      -- текущий день допустим.
      and (i.id <> 'eia_brent_rbrte_d'
        or p.observation_date < (pg_catalog.statement_timestamp() at time zone 'UTC')::date)
    order by p.observation_date desc nulls last,
      p.price_timestamp desc nulls last, p.id desc
    limit 1
  ) s on true
  where i.enabled and i.is_primary
    and (i.id = 'eia_brent_rbrte_d'
      or i.asset_key in ('gold', 'silver', 'platinum', 'palladium'));
$function$;

-- Поверхность вызова не меняется: public не имеет EXECUTE, три роли — имеют.
revoke all on function public.export_static_snapshot_v2() from public;
grant execute on function public.export_static_snapshot_v2()
  to anon, authenticated, service_role;

comment on function public.export_static_snapshot_v2() is
  'Exports the latest closed daily observation of the U.S. EIA Brent spot series (RBRTE.D, public domain with attribution) plus the latest timestamped observations of the primary gold, silver, platinum and palladium series (gold-api.com, last quote per UTC day, not official close). Retired Yahoo rows (BZ=F futures, ^GSPC) are not exported. Current-day EIA bars are excluded. Plan B: parallel v2 RPC; v1 unchanged.';

-- Падать, а не молчать: владелец и гранты обязаны остаться прежними.
do $verify_static_snapshot_v2_surface$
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
end;
$verify_static_snapshot_v2_surface$;

notify pgrst, 'reload schema';
