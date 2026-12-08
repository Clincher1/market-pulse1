-- B3 (07.12.2026): статический снимок переходит с фьючерса BZ=F (Yahoo Finance)
-- на дневной спот Brent — ряд U.S. EIA RBRTE.D (Europe Brent Spot Price FOB,
-- public domain при видимой атрибуции «Source: U.S. Energy Information
-- Administration»). У Yahoo Finance и у резерва Stooq нет разрешения на публичное
-- отображение котировок (вердикт BLOCKED в реестре лицензий — issue #235),
-- бесплатного законного источника фьючерса нет: слот 1 выбыл, спот EIA (слот 37)
-- остался единственным Brent на сайте. Золото в экспорте не меняется.
--
-- Что меняет миграция (ровно три вещи, всё остальное не трогается):
--   1. RPC export_static_snapshot_v2 отдаёт eia_brent_rbrte_d и основной ряд
--      золота (enabled AND is_primary). Строки brent_yahoo_bzf и sp500_yahoo_gspc
--      больше не экспортируются; клиент до первой пересборки игнорирует их и
--      требует строку EIA.
--   2. Удаляются строки выбывших рядов в cached_assets («brent», «sp500») —
--      цены Yahoo, которые больше никто не обновляет. Пока они лежали,
--      selfcheck писал «ряд не описан контрактом», а утренний снимок и дайджест
--      могли подхватить устаревшее значение.
--   3. Удаляется состояние шлюза asset_source_state для источников yahoo/stooq:
--      их нет в реестре источников, строка «вне реестра» держала проверку
--      вежливости красной.
--
-- Владелец функции (postgres), SECURITY DEFINER, search_path и row_security
-- сохраняются: create or replace не меняет ни владельца, ни ACL; гранты
-- переподтверждаются явно, а проверка в конце падает, если поверхность вызова
-- изменилась.

-- Ряд EIA обязан существовать и быть основным: иначе экспорт Brent пуст.
do $verify_eia_brent_instrument$
begin
  if not exists (
    select 1 from public.asset_instruments_v2
    where id = 'eia_brent_rbrte_d' and asset_key = 'brent-spot-eia'
      and enabled and is_primary
  ) then
    raise exception 'eia_brent_rbrte_d is missing or not the enabled primary series';
  end if;
end;
$verify_eia_brent_instrument$;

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
      -- в снимок не попадает. Золото — живое наблюдение с меткой времени, для него
      -- текущий день допустим.
      and (i.id <> 'eia_brent_rbrte_d'
        or p.observation_date < (pg_catalog.statement_timestamp() at time zone 'UTC')::date)
    order by p.observation_date desc nulls last,
      p.price_timestamp desc nulls last, p.id desc
    limit 1
  ) s on true
  where i.enabled and i.is_primary
    and (i.id = 'eia_brent_rbrte_d' or i.asset_key = 'gold');
$function$;

-- Поверхность вызова не меняется: public не имеет EXECUTE, три роли — имеют.
revoke all on function public.export_static_snapshot_v2() from public;
grant execute on function public.export_static_snapshot_v2()
  to anon, authenticated, service_role;

comment on function public.export_static_snapshot_v2() is
  'Exports the latest closed daily observation of the U.S. EIA Brent spot series (RBRTE.D, public domain with attribution) plus the latest timestamped XAU observation of the primary gold series. Retired Yahoo rows (BZ=F futures, ^GSPC) are no longer exported. Current-day EIA bars are excluded. Plan B: parallel v2 RPC; v1 unchanged.';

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

-- Остатки выбывших рядов (S&P 500 — слот 2, фьючерс BZ=F — слот 1): строки кэша
-- с ценами Yahoo и состояние шлюза источников, которых больше нет в реестре.
delete from public.cached_assets where id in ('brent', 'sp500');
delete from public.asset_source_state where source_id in ('yahoo', 'stooq');
