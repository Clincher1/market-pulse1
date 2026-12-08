-- Market Memory v2: публичный архив исторических рыночных наблюдений.
--
-- Контракт `market_memory_public_v2` — allowlist публикуемых рядов и четыре
-- представления, которые его соблюдают:
--   market_memory_observations_v2 — датированные наблюдения с происхождением;
--   market_memory_instruments_v2  — покрытие истории по инструментам;
--   market_memory_returns_v2      — расчётные доходности (только при достаточных данных);
--   market_memory_summary_v2      — сводные показатели архива.
--
-- Правило публикации (решение владельца, 08.12.2026):
--   * публикуется только ряд, у которого одновременно is_primary = true,
--     источник имеет подтверждённый статус `pass` в реестре оснований показа
--     (src/data/sourceLicenses.json), а инструмент не является внутренним,
--     вспомогательным или сверочным;
--   * `enabled = true` — флаг писателя, а не разрешение на показ: он говорит,
--     что в ряд пишут, и ничего не говорит о правах;
--   * состав публикуемых рядов задан явно таблицей
--     market_memory_public_sources_v1 (allowlist), а не вычисляется из данных:
--     SQL не может прочитать реестр репозитория, поэтому единственный
--     безопасный вариант — перечислить разрешённые ряды и проверять список
--     тестом tests/market-memory-publication.test.mjs. Если статус источника в
--     реестре опустится до warning/blocked/not-verified, тест упадёт, пока
--     строку не уберут из allowlist; незаметно опубликовать нельзя;
--   * строки, которые сейчас не проходят правило (EIA Brent-спот, Kraken,
--     gold-api, goldprice.dev — статус warning; FRED — not-verified и сверка),
--     остаются в базе и живут в live-блоках, но в публичный архив не попадают
--     до отдельного решения владельца и правки allowlist.
--
-- Правила контракта:
--   * валюта не переворачивается: ряд описывается asset_key и unit из реестра
--     инструментов (`usd_per_eur` = «USD за 1 EUR»). Поля вида `usd-eur`,
--     которое можно прочитать как обратную пару, контракт не отдаёт вовсе —
--     именно из-за этой двусмысленности frontend_asset_id убран;
--   * одно наблюдение = один инструмент + одна дата наблюдения. Ряды разных
--     провайдеров никогда не склеиваются: золотой индекс FRED/Nasdaq ( пункты)
--     не выдаётся за спот XAU/USD (USD за тройскую унцию), спот Brent не
--     подменяется фьючерсом BZ=F. Единица измерения приходит из реестра
--     инструментов и отдаётся наружу вместе со значением.
--   * отсутствующие значения остаются NULL. Нули вместо пропусков не
--     подставляются ни в наблюдениях, ни в расчётных показателях.
--   * расчётная доходность считается только при наличии базового наблюдения;
--     иначе return_pct = NULL и status = 'insufficient_history'. Базовое
--     наблюдение — N-е по счёту ранее в том же ряду (lag по датам), поэтому
--     стоимость запроса одного ряда не зависит от объёма всего архива.
--   * в архив попадают только завершённые UTC-дни: наблюдение текущих суток
--     ещё формируется и показывается в live-блоке, а не в архиве.
--   * публично отдаются только ряды из allowlist, у которых is_primary = true и
--     enabled = true. Отключённые и неподтверждённые ряды (сверки FRED,
--     выбывшие активы, источники без письменного разрешения) остаются
--     внутренними: их нет в allowlist.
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
-- Атомарность: весь файл выполняется одной транзакцией. Представления
-- пересоздаются (drop + create), поэтому без транзакции ошибка в середине
-- оставила бы публичную страницу без представлений: старые уже удалены, новые
-- ещё не созданы. С явными begin/commit при ошибке откатывается всё, включая
-- восстановление прежних определений. Вложенный begin для раннеров, которые уже
-- оборачивают миграцию (например, psql -1), — предупреждение, а не второй
-- уровень: наш commit завершает внешнюю транзакцию последним оператором файла.
--
-- Откат: supabase/sql/2026-12-05_market_memory_public_v2_rollback.sql
-- Проверка: scripts/pg-market-memory-v2-check.mjs (изолированная база; схема
-- Production — scripts/pg-market-memory-v2-fixture.mjs), планы на синтетическом
-- объёме — scripts/pg-market-memory-v2-plan.mjs.

begin;

-- Allowlist подтверждённых источников. Единственный источник истины по правам —
-- реестр репозитория; здесь только его проекция на конкретные ряды.
-- Обновление статуса в реестре без правки этой таблицы ловится тестом.
create table if not exists public.market_memory_public_sources_v1 (
  instrument_id text primary key references public.asset_instruments_v2(id),
  source_id text not null,
  registry_status text not null,
  approved_on date not null,
  basis text not null,
  created_at timestamptz not null default now(),
  constraint market_memory_public_sources_v1_status_check
    check (registry_status = 'pass')
);

comment on table public.market_memory_public_sources_v1 is
  'Market Memory v2: allowlist публикуемых рядов. Строка есть — ряд публикуется (при is_primary), строки нет — ряд остаётся внутренним. registry_status фиксирует статус источника в реестре на момент одобрения и может быть только pass.';

comment on column public.market_memory_public_sources_v1.source_id is
  'id источника в src/data/sourceLicenses.json; сверяется тестом tests/market-memory-publication.test.mjs.';

alter table public.market_memory_public_sources_v1 enable row level security;
revoke all on public.market_memory_public_sources_v1 from public, anon, authenticated;
grant select on public.market_memory_public_sources_v1 to service_role;

-- На 08.12.2026 правило публикации проходит ровно один ряд в Production:
-- справочный курс ECB. EIA и Kraken — warning (письменного разрешения нет),
-- gold-api — warning, goldprice.dev — warning, FRED — not-verified и сверка.
insert into public.market_memory_public_sources_v1
  (instrument_id, source_id, registry_status, approved_on, basis)
values
  ('eurusd_ecb_daily', 'ecb', 'pass', date '2026-12-08',
   'Реестр src/data/sourceLicenses.json: ecb — status=pass, usage=primary, basis=public-text; ряд — справочный курс ЕЦБ, не сверочный')
on conflict (instrument_id) do update set
  source_id = excluded.source_id,
  registry_status = excluded.registry_status,
  approved_on = excluded.approved_on,
  basis = excluded.basis;

-- Представления пересоздаются, а не «or replace»: список колонок меняется
-- (убран frontend_asset_id), а create or replace view не умеет удалять колонки.
-- Порядок — от зависимых к базовому, чтобы не понадобился cascade.
drop view if exists public.market_memory_summary_v2;
drop view if exists public.market_memory_returns_v2;
drop view if exists public.market_memory_instruments_v2;
drop view if exists public.market_memory_observations_v2;

create or replace view public.market_memory_observations_v2
with (security_invoker = false) as
select
  s.instrument_id,
  s.asset_key,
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
join public.market_memory_public_sources_v1 allowed
  on allowed.instrument_id = i.id
left join lateral (
  select r.revised_value, r.revision_seen_at
  from public.asset_price_revisions_v1 r
  where r.instrument = s.instrument_id
    and r.observation_date = s.observation_date
  order by r.revision_seen_at desc, r.id desc
  limit 1
) rev on true
where i.enabled = true
  and i.is_primary = true
  and allowed.registry_status = 'pass'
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
select
  r.instrument_id,
  r.asset_key,
  r.provider,
  r.display_name,
  r.instrument_type,
  r.unit,
  r.currency,
  r.observation_date,
  r.lookback_observations,
  r.base_observation_date,
  r.base_price,
  r.price,
  case
    when r.base_observation_date is not null and r.base_price > 0 and r.price > 0
      then round((((r.price - r.base_price) / r.base_price) * 100)::numeric, 6)
    else null::numeric
  end as return_pct,
  case
    when r.base_observation_date is null then 'insufficient_history'::text
    else 'computed'::text
  end as status
from (
  select
    n.instrument_id,
    n.asset_key,
    n.provider,
    n.display_name,
    n.instrument_type,
    n.unit,
    n.currency,
    n.observation_date,
    n.price,
    l.lookback_observations,
    case l.lookback_observations
      when 1 then n.base_date_1
      when 5 then n.base_date_5
      else n.base_date_21
    end as base_observation_date,
    case l.lookback_observations
      when 1 then n.base_price_1
      when 5 then n.base_price_5
      else n.base_price_21
    end as base_price
  from (
    -- Базовое наблюдение — N-е по счёту ранее в том же инструменте (по дате).
    -- lag() вместо row_number()+самосоединения: фильтр по instrument_id
    -- проталкивается под оконную функцию (instrument_id — ключ партиции),
    -- поэтому стоимость запроса одного ряда не зависит от объёма всего архива.
    select
      o.instrument_id,
      o.asset_key,
      o.provider,
      o.display_name,
      o.instrument_type,
      o.unit,
      o.currency,
      o.observation_date,
      o.price,
      lag(o.observation_date, 1) over w as base_date_1,
      lag(o.price, 1) over w as base_price_1,
      lag(o.observation_date, 5) over w as base_date_5,
      lag(o.price, 5) over w as base_price_5,
      lag(o.observation_date, 21) over w as base_date_21,
      lag(o.price, 21) over w as base_price_21
    from public.market_memory_observations_v2 o
    window w as (partition by o.instrument_id order by o.observation_date)
  ) n
  cross join (values (1), (5), (21)) as l(lookback_observations)
) r;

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

commit;
