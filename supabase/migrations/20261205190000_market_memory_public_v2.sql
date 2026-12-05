-- Market Memory v2: публичный архив исторических рыночных наблюдений.
--
-- Контракт `market_memory_public_v2` — четыре представления:
--   market_memory_observations_v2 — датированные наблюдения с происхождением;
--   market_memory_instruments_v2  — покрытие истории по инструментам;
--   market_memory_returns_v2      — расчётные доходности (только при достаточных данных);
--   market_memory_summary_v2      — сводные показатели архива.
--
-- Правила контракта:
--   * одно наблюдение = один инструмент + одна дата наблюдения. Ряды разных
--     провайдеров никогда не склеиваются: золотой индекс FRED/Nasdaq ( пункты)
--     не выдаётся за спот XAU/USD (USD за тройскую унцию), спот Brent не
--     подменяется фьючерсом BZ=F. Единица измерения приходит из реестра
--     инструментов и отдаётся наружу вместе со значением.
--   * отсутствующие значения остаются NULL. Нули вместо пропусков не
--     подставляются ни в наблюдениях, ни в расчётных показателях.
--   * расчётная доходность считается только при наличии базового наблюдения;
--     иначе return_pct = NULL и status = 'insufficient_history'.
--   * в архив попадают только завершённые UTC-дни: наблюдение текущих суток
--     ещё формируется и показывается в live-блоке, а не в архиве.
--   * публично отдаются только включённые ряды (i.enabled = true) — та же
--     политика, что у asset_price_history_v1. Отключённые ряды (например,
--     FRED SP500/DCOILBRENTEU после перехода на Yahoo) остаются внутренними.
--   * сырые метаданные поставщика (raw) наружу не отдаются: публично видны
--     только вычисленные из них маркеры observation_method / not_official_close
--     / bar_closed, и то лишь когда писатель их записал (иначе NULL).
--
-- Модель безопасности:
--   * нижележащие таблицы доступны только service_role: RLS включён, grants
--     для anon/authenticated отозваны предыдущими миграциями;
--   * представления выполняются от владельца (security_invoker = false),
--     поэтому anon достаточно SELECT на самих представлениях, а не на таблицах;
--   * представление с агрегатами, оконными функциями и соединениями не является
--     автоматически обновляемым: публично изменить архив нельзя;
--   * функций и SECURITY DEFINER в миграции нет — search_path не участвует.
--
-- Откат: supabase/sql/2026-12-05_market_memory_public_v2_rollback.sql
-- Проверка: scripts/pg-market-memory-v2-check.mjs (изолированная база).

create or replace view public.market_memory_observations_v2
with (security_invoker = false) as
select
  s.instrument_id,
  s.asset_key,
  case lower(s.asset_key)
    when 'eurusd' then 'usd-eur'
    else lower(s.asset_key)
  end as frontend_asset_id,
  i.provider,
  i.provider_symbol,
  i.display_name,
  i.instrument_type,
  i.currency,
  i.unit,
  i.frequency,
  i.is_primary,
  s.observation_date,
  s.price_timestamp as observed_at,
  s.price,
  s.close,
  s.previous_price,
  s.change_pct as source_change_pct,
  nullif(s.raw ->> 'method', '') as observation_method,
  case s.raw ->> 'not_official_close'
    when 'true' then true
    when 'false' then false
    else null
  end as not_official_close,
  case s.raw ->> 'is_closed'
    when 'true' then true
    when 'false' then false
    else null
  end as bar_closed,
  s.source_url,
  s.retrieved_at,
  s.first_retrieved_at,
  rev.revised_value,
  rev.revision_seen_at
from public.asset_price_snapshots_v2 s
join public.asset_instruments_v2 i
  on i.id = s.instrument_id
left join lateral (
  select r.revised_value, r.revision_seen_at
  from public.asset_price_revisions_v1 r
  where r.instrument = s.instrument_id
    and r.observation_date = s.observation_date
  order by r.revision_seen_at desc, r.id desc
  limit 1
) rev on true
where i.enabled = true
  and s.observation_date is not null
  and s.price > 0
  and s.observation_date < (now() at time zone 'utc')::date;

comment on view public.market_memory_observations_v2 is
  'Market Memory v2: датированные наблюдения включённых инструментов с провайдером, единицей измерения, временем наблюдения, временем получения и маркерами происхождения. Только завершённые UTC-дни. Пропуски остаются NULL.';

create or replace view public.market_memory_instruments_v2
with (security_invoker = false) as
select
  o.instrument_id,
  o.asset_key,
  o.frontend_asset_id,
  o.provider,
  o.provider_symbol,
  o.display_name,
  o.instrument_type,
  o.currency,
  o.unit,
  o.frequency,
  o.is_primary,
  count(*)::bigint as observation_count,
  min(o.observation_date) as first_observation_date,
  max(o.observation_date) as last_observation_date,
  max(o.observed_at) as last_observed_at,
  min(o.first_retrieved_at) as earliest_first_retrieved_at,
  max(o.retrieved_at) as latest_retrieved_at,
  count(*) filter (where o.not_official_close is true)::bigint as not_official_close_count,
  count(*) filter (where o.revised_value is not null)::bigint as revised_observation_count,
  max(o.source_url) as source_url
from public.market_memory_observations_v2 o
group by
  o.instrument_id,
  o.asset_key,
  o.frontend_asset_id,
  o.provider,
  o.provider_symbol,
  o.display_name,
  o.instrument_type,
  o.currency,
  o.unit,
  o.frequency,
  o.is_primary;

comment on view public.market_memory_instruments_v2 is
  'Market Memory v2: покрытие истории по каждому включённому инструменту — количество наблюдений, первая и последняя дата, время получения, число неофициальных close и исправленных значений.';

create or replace view public.market_memory_returns_v2
with (security_invoker = false) as
with numbered as (
  select
    o.instrument_id,
    o.asset_key,
    o.frontend_asset_id,
    o.provider,
    o.display_name,
    o.instrument_type,
    o.unit,
    o.currency,
    o.observation_date,
    o.price,
    row_number() over (partition by o.instrument_id order by o.observation_date) as seq
  from public.market_memory_observations_v2 o
),
lookbacks (lookback_observations) as (
  values (1), (5), (21)
)
select
  n.instrument_id,
  n.asset_key,
  n.frontend_asset_id,
  n.provider,
  n.display_name,
  n.instrument_type,
  n.unit,
  n.currency,
  n.observation_date,
  l.lookback_observations,
  b.observation_date as base_observation_date,
  b.price as base_price,
  n.price as price,
  case
    when b.price is not null and b.price > 0 and n.price > 0
      then round((((n.price - b.price) / b.price) * 100)::numeric, 6)
    else null::numeric
  end as return_pct,
  case
    when b.observation_date is null then 'insufficient_history'::text
    else 'computed'::text
  end as status
from numbered n
cross join lookbacks l
left join numbered b
  on b.instrument_id = n.instrument_id
 and b.seq = n.seq - l.lookback_observations;

comment on view public.market_memory_returns_v2 is
  'Market Memory v2: расчётная доходность в процентах к наблюдению, отстоящему на 1/5/21 наблюдение назад внутри одного инструмента. return_pct numeric NULL и status=insufficient_history, когда базового наблюдения нет. Это расчёт, а не наблюдение источника.';

create or replace view public.market_memory_summary_v2
with (security_invoker = false) as
select
  count(*)::bigint as observations_total,
  count(distinct o.instrument_id)::bigint as instruments_with_history,
  min(o.observation_date) as first_observation_date,
  max(o.observation_date) as last_observation_date,
  max(o.retrieved_at) as latest_retrieved_at,
  (now() at time zone 'utc')::date as archive_utc_date,
  now() as archive_generated_at
from public.market_memory_observations_v2 o;

comment on view public.market_memory_summary_v2 is
  'Market Memory v2: сводка архива — число наблюдений, число инструментов с историей, первая и последняя дата наблюдения, последнее время получения данных.';

-- Публичный доступ: только чтение четырёх представлений. Нижележащие таблицы
-- остаются service_role-only, представление не обновляемо.
revoke all on public.market_memory_observations_v2 from public, anon, authenticated;
revoke all on public.market_memory_instruments_v2 from public, anon, authenticated;
revoke all on public.market_memory_returns_v2 from public, anon, authenticated;
revoke all on public.market_memory_summary_v2 from public, anon, authenticated;

grant select on public.market_memory_observations_v2 to anon, authenticated, service_role;
grant select on public.market_memory_instruments_v2 to anon, authenticated, service_role;
grant select on public.market_memory_returns_v2 to anon, authenticated, service_role;
grant select on public.market_memory_summary_v2 to anon, authenticated, service_role;

notify pgrst, 'reload schema';
