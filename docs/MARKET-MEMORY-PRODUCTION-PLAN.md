# Market Memory v2: план применения в Production

Дата: 08.12.2026. Контракт: `market_memory_public_v2`.
Миграция: `supabase/migrations/20261209090000_market_memory_public_v2.sql`.
Откат: `supabase/sql/2026-12-05_market_memory_public_v2_rollback.sql`.
Описание контракта: `docs/MARKET-MEMORY.md`.

> **Статус: НЕ ПРИМЕНЕНО.** В Production ничего не менялось. Этот документ — план,
> а не отчёт о выполнении. Каждое действие из §4 требует отдельного письменного
> разрешения владельца; сам факт наличия плана разрешением не является.

## 1. Что изменится в Production

Миграция создаёт три новых объекта, четыре представления и один адресный ключ.
Ни одна существующая строка не изменяется и не удаляется; backfill отсутствует.

| Объект | Вид | Что делает |
| --- | --- | --- |
| `market_memory_public_source_providers_v1` | новая таблица | отображение `source_id` реестра лицензий → `provider` реестра инструментов (`ecb` → `ECB`) |
| `market_memory_public_sources_v1` | новая таблица | allowlist публикуемых рядов; сейчас одна строка — `eurusd_ecb_daily` / `ecb` / `ECB` / `pass` |
| `asset_instruments_v2_id_provider_key` | новое ограничение `UNIQUE (id, provider)` на существующей таблице | адрес составного внешнего ключа; `id` уже первичный ключ, данные не меняются |
| `market_memory_observations_v2` | новое представление | датированные наблюдения с происхождением; исправление публикуется только из ревизии со статусом `accepted` |
| `market_memory_instruments_v2` | новое представление | покрытие истории по инструментам |
| `market_memory_returns_v2` | новое представление | расчётные доходности 1/5/21 |
| `market_memory_summary_v2` | новое представление | сводка архива |

Права: `revoke all` на представления у `public, anon, authenticated`, затем
`grant select` на четыре представления ролям `anon`, `authenticated`, `service_role`.
Таблицы allowlist и отображения закрыты полностью: `service_role` получает только
`select`, `anon`/`authenticated` — ничего. RLS нижележащих таблиц миграция **не
трогает** (она включена предыдущими миграциями).

Функций, `SECURITY DEFINER`, `search_path`, cron-задач и Edge Functions миграция не
создаёт. PostgREST получает `notify pgrst, 'reload schema'` в конце файла.

Проверено на изолированном PostgreSQL 16.2 (`scripts/pg-market-memory-v2-check.mjs`,
84/84): применение, идемпотентность при повторе, откат и повторное применение,
а также отбор ревизий по статусу (принятая, `pending review`, `rejected`,
неизвестный статус, отсутствие допустимой ревизии).

## 2. Предусловия (что должно быть верно до применения)

1. В Production уже есть `asset_instruments_v2`, `asset_price_snapshots_v2`,
   `asset_price_revisions_v1` — таблицы, которые контракт читает.
2. Имён `market_memory_observations_v2`, `_instruments_v2`, `_returns_v2`, `_summary_v2`,
   `market_memory_public_sources_v1`, `market_memory_public_source_providers_v1` в схеме
   `public` ещё нет.
3. Ограничения `asset_instruments_v2_id_provider_key` ещё нет.
4. Ряд `eurusd_ecb_daily` существует, `provider = 'ECB'`, `is_primary = true`,
   `enabled = true`. Если provider когда-нибудь станет другим, строка allowlist
   (`ecb` → `ECB`) перестанет проходить составной ключ, и миграция упадёт — это
   ожидаемое поведение, а не повод править ключи.
5. Нет длинных транзакций, держащих `asset_instruments_v2`: `ALTER TABLE … ADD
   CONSTRAINT … UNIQUE` берёт `ACCESS EXCLUSIVE` и ждёт освобождения блокировки.
6. Версия миграции новее последней применённой в Production. Supabase CLI
   отказывается применять миграцию, чья версия сортируется раньше уже записанной
   (`Found local migration files to be inserted before the last migration on remote
   database`), и предлагает `--include-all`. Гвард обходится только флагом, который
   для обычного деплоя не рекомендуется; правильное лечение — версия новее
   последней применённой. На 09.12.2026 последняя применённая в Production —
   `20261208081456`, поэтому файл называется `20261209090000_…`.

## 3. Preflight (только чтение)

Выполнять под ролью с правом читать схему (в Supabase — `postgres`).

```sql
-- 3.1. Версия сервера и текущий контекст.
select version() as server_version, current_user, current_database();

-- 3.2. Обязательные колонки. Ожидается 0 строк (пустой результат = всё на месте).
with expected(table_name, column_name) as (values
  ('asset_instruments_v2','id'),          ('asset_instruments_v2','provider'),
  ('asset_instruments_v2','is_primary'),  ('asset_instruments_v2','enabled'),
  ('asset_instruments_v2','asset_key'),   ('asset_instruments_v2','provider_symbol'),
  ('asset_instruments_v2','display_name'),('asset_instruments_v2','instrument_type'),
  ('asset_instruments_v2','currency'),    ('asset_instruments_v2','unit'),
  ('asset_instruments_v2','frequency'),
  ('asset_price_snapshots_v2','instrument_id'), ('asset_price_snapshots_v2','asset_key'),
  ('asset_price_snapshots_v2','observation_date'), ('asset_price_snapshots_v2','price_timestamp'),
  ('asset_price_snapshots_v2','price'),   ('asset_price_snapshots_v2','close'),
  ('asset_price_snapshots_v2','previous_price'), ('asset_price_snapshots_v2','change_pct'),
  ('asset_price_snapshots_v2','raw'),     ('asset_price_snapshots_v2','source_url'),
  ('asset_price_snapshots_v2','retrieved_at'), ('asset_price_snapshots_v2','first_retrieved_at'),
  ('asset_price_revisions_v1','instrument'), ('asset_price_revisions_v1','observation_date'),
  ('asset_price_revisions_v1','revised_value'), ('asset_price_revisions_v1','revision_seen_at')
)
select e.table_name, e.column_name, 'колонка отсутствует' as problem
  from expected e
  left join information_schema.columns c
    on c.table_schema = 'public' and c.table_name = e.table_name and c.column_name = e.column_name
 where c.column_name is null;

-- 3.3. Коллизии имён. Ожидается: все NULL, затем 0 строк по ограничениям.
select
  to_regclass('public.market_memory_observations_v2')            as observations_v2,
  to_regclass('public.market_memory_instruments_v2')             as instruments_v2,
  to_regclass('public.market_memory_returns_v2')                 as returns_v2,
  to_regclass('public.market_memory_summary_v2')                 as summary_v2,
  to_regclass('public.market_memory_public_sources_v1')          as allowlist,
  to_regclass('public.market_memory_public_source_providers_v1') as mapping;

select conname
  from pg_constraint
 where conname in ('asset_instruments_v2_id_provider_key',
                   'market_memory_public_sources_v1_instrument_provider_fkey',
                   'market_memory_public_sources_v1_source_provider_fkey');

-- 3.4. Ряд, который будет опубликован. Ожидается: ECB / true / true / usd_per_eur / daily.
select id, provider, is_primary, enabled, unit, frequency
  from public.asset_instruments_v2
 where id = 'eurusd_ecb_daily';

-- 3.5. Сколько наблюдений попадёт в архив (тот же фильтр, что в представлении).
--      Ожидается count > 0; если 0 — страница покажет «пустой архив», и это не ошибка.
select count(*)              as observations,
       min(observation_date) as first_date,
       max(observation_date) as last_date
  from public.asset_price_snapshots_v2 s
  join public.asset_instruments_v2 i on i.id = s.instrument_id
 where s.instrument_id = 'eurusd_ecb_daily'
   and i.is_primary and i.enabled
   and s.observation_date is not null
   and s.price > 0
   and s.observation_date < (now() at time zone 'utc')::date;

-- 3.6. Нижележащие таблицы закрыты. Ожидается: rls = true, anon/auth select = false.
select c.relname, c.relrowsecurity as rls,
       has_table_privilege('anon', c.oid, 'select')          as anon_select,
       has_table_privilege('authenticated', c.oid, 'select') as auth_select
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
 where n.nspname = 'public'
   and c.relname in ('asset_instruments_v2','asset_price_snapshots_v2','asset_price_revisions_v1');

-- 3.7. Последняя применённая миграция. Версия нашей должна быть больше.
select version, name
  from supabase_migrations.schema_migrations
 order by version desc
 limit 1;

-- 3.8. Кто держит блокировки. Ожидается: нет долгих транзакций.
select pid, state, wait_event_type, now() - xact_start as xact_age, left(query, 80) as query
  from pg_stat_activity
 where datname = current_database() and pid <> pg_backend_pid()
   and state <> 'idle'
 order by xact_start;
```

### 3.9. Preflight выполнен на Production 09.12.2026 (только чтение)

Запросы выше прогнаны на проекте `hekzplfftannlzwvgwwm` («Market Pulse»).
Ничего не изменялось: выполнялись только `select`.

| Проверка | Результат |
| --- | --- |
| Сервер | PostgreSQL **17.11**, роль `postgres`, база `postgres` |
| 3.2 обязательные колонки | **0 отсутствующих** — все 27 колонок на месте |
| 3.3 коллизии имён | все шесть объектов `null`; ни одного из трёх ограничений нет |
| 3.4 ряд ECB | `eurusd_ecb_daily` / `ECB` / `is_primary = true` / `enabled = true` / `usd_per_eur` / `daily` |
| 3.5 объём архива | **279** завершённых наблюдений, 2025-11-04 … 2026-12-08 |
| 3.6 закрытость таблиц | `rls = true`, `anon`/`authenticated` без `select` и `insert`, `service_role` с `select` — у всех трёх таблиц |
| 3.7 версия | последняя применённая — `20261208081456`; наша версия после переименования выше |
| 3.8 блокировки | активных транзакций нет |

Расхождение, найденное preflight'ом и исправленное: файл миграции назывался
`20261205190000_…`, то есть сортировался **раньше** уже применённых миграций от
07–08.12. `supabase db push` в таком состоянии отказывается работать, а обход через
`--include-all` меняет порядок применения. Файл переименован в
`20261209090000_market_memory_public_v2.sql` (содержимое не изменилось); ссылки в
коде, тестах и документации обновлены. Файл отката `supabase/sql/2026-12-05_…` — не
миграция, порядок для него не важен.

Ревизии в Production (read-only, 09.12.2026): `eurusd_ecb_daily` — **ни одной**;
`brent_yahoo_bzf` — 2 `accepted` (03–04.12) и 4 `pending review` (27.11–02.12);
`sp500_yahoo_gspc` — 4 `accepted` (01–04.12). Оба ряда с ревизиями вне allowlist,
поэтому новый фильтр статуса на видимый архив сейчас не влияет — но контракт от него
не зависит и останется верным, когда allowlist расширят.

Наблюдение на будущее: подписи провайдеров в Production отличаются от тех, что
записаны в старых seed-миграциях (`eia_brent_rbrte_d.provider = 'eia'`,
`gold_api_* .provider = 'gold-api'`, а не `EIA`/`gold-api.com`; `eurusd_ecb_daily`
совпадает — `ECB`). Для текущего allowlist это неважно, но при расширении allowlist
строку отображения нужно брать из фактического значения `provider` в базе, а не из
исторических seed-файлов.

## 4. Применение (требует отдельного разрешения владельца)

Порядок важен: **сначала миграция, потом деплой фронтенда.** Обратный порядок даёт
страницу `/memory` в состоянии ошибки (не пустую и не выдуманные числа) на время между
деплоями.

```bash
# 4.1. Убедиться, что в очереди ровно одна миграция — эта.
ls supabase/migrations | tail -5
git rev-parse HEAD        # ожидается SHA из PR #259, прошедший CI

# 4.2. Применение — Management API (apply_migration / create_migration):
#      ровно один файл, одной транзакцией, со set local lock_timeout и
#      statement_timeout сразу после begin. Это подтверждённый путь для этой
#      миграции, а не универсальная процедура: перед любой другой операцией
#      заново выполняется preflight §3 и проверяется, что применится ровно один
#      файл и что его версия новее последней применённой.

# 4.3. Вариант B — psql, одной транзакцией (файл сам содержит begin … commit).
PGOPTIONS='-c lock_timeout=5s -c statement_timeout=120s' \
  psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -f supabase/migrations/20261209090000_market_memory_public_v2.sql
```

**`supabase db push` в этом репозитории неприменим** — и это не следствие Market
Memory. CLI сравнивает версии локальных файлов (`<timestamp>_<name>.sql`) с
версиями в `supabase_migrations.schema_migrations` и на 09.12.2026 видит 78
записей истории против 76 файлов: по версии совпадают 28, по имени файла — 45,
ещё 5 записей не сопоставляются ни с чем. Первым срабатывает барьер
`Remote migration versions not found in local migrations directory.` — команда
завершается ошибкой и **ничего не применяет**; `--include-all` этот барьер не
обходит (он открывает только второй, «локальный файл старше головы истории»).
Подсказка CLI (`migration repair --status reverted`) означала бы удаление записей
о применённых миграциях и поэтому не применяется. Историю проекта ведёт
Management API: версия в ней — время применения, а имя файла сохраняется в `name`
(так легли и EIA-пара `20261207092601`/`20261207171754`, и эта миграция —
`20261209061607` / `20261209090000_market_memory_public_v2`).

Универсальной команды «применить миграцию» у проекта нет: путь ниже подтверждён
для `20261209090000_market_memory_public_v2` в состоянии Production на 09.12.2026,
и каждая следующая операция начинается с preflight §3, а не с копирования команды.

Фактически применено 09.12.2026 в 06:16 UTC: version `20261209061607`, name
`20261209090000_market_memory_public_v2`, statements = 1. Postflight §5 пройден:
четыре представления `updatable = 0`, allowlist — одна строка ECB, `anon` читает
представления и не читает allowlist, архив — 280 наблюдений ECB (2025-11-04 …
2026-12-08), опубликованных ревизий нет.

`lock_timeout` ограничивает ожидание `ACCESS EXCLUSIVE` на `asset_instruments_v2`:
если таблицу держит чужая транзакция, применение откатится целиком, а не повиснет.
Файл атомарен: ошибка в середине откатывает и удаление прежних определений
представлений (проверено внедрением ошибки в изолированной базе).

## 5. Postflight (только чтение)

```sql
-- 5.1. Четыре представления на месте и не обновляемы (ожидается 4 строки, updatable = 0).
select c.relname, pg_relation_is_updatable(c.oid, true) as updatable
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
 where n.nspname = 'public' and c.relname like 'market_memory_%\_v2' order by 1;

-- 5.2. Права: anon читает представления и не читает таблицы.
select c.relname,
       has_table_privilege('anon', c.oid, 'select') as anon_select,
       has_table_privilege('anon', c.oid, 'insert') as anon_insert
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
 where n.nspname = 'public'
   and c.relname in ('market_memory_observations_v2','market_memory_instruments_v2',
                     'market_memory_returns_v2','market_memory_summary_v2',
                     'market_memory_public_sources_v1','market_memory_public_source_providers_v1')
 order by 1;
-- ожидается: у четырёх представлений anon_select = true, insert = false; у двух таблиц — false/false.

-- 5.3. Allowlist и отображение — ровно по одной строке, и они согласованы.
select instrument_id, source_id, provider, registry_status, approved_on
  from public.market_memory_public_sources_v1;
select source_id, provider from public.market_memory_public_source_providers_v1;
-- ожидается: eurusd_ecb_daily / ecb / ECB / pass и ecb / ECB.

-- 5.4. Составные ключи на месте (ожидается 2 строки).
select conname from pg_constraint
 where conrelid = 'public.market_memory_public_sources_v1'::regclass
   and contype = 'f' order by 1;

-- 5.5. Контракт отдаёт данные (ожидается observations_total > 0, instruments_with_history = 1).
select * from public.market_memory_summary_v2;
select instrument_id, observation_count, first_observation_date, last_observation_date
  from public.market_memory_instruments_v2;

-- 5.6a. Публикуются только проверенные ревизии: ожидается 0.
--       (Сейчас у allowlist-ряда ECB ревизий нет, поэтому ноль ожидается и без фильтра;
--        запрос нужен на будущее, когда allowlist расширят.)
select count(*) as revised_without_accepted
  from public.market_memory_observations_v2 o
  join public.asset_price_revisions_v1 r
    on r.instrument = o.instrument_id
   and r.observation_date = o.observation_date
 where o.revised_value is not null
   and r.status <> 'accepted';

-- 5.6. Прогнозный архив по-прежнему не публичен: ожидается false
--      (null — если этой вьюхи в схеме уже нет; тогда проверка неприменима).
select case when to_regclass('public.market_memory_forecasts_v1') is null then null
            else has_table_privilege('anon', 'public.market_memory_forecasts_v1', 'select')
       end as anon_reads_forecasts;
```

Отдельно — проверка глазами `anon`. Второй запрос **обязан** упасть с
`permission denied`: allowlist закрыт, и это ожидаемый результат, а не сбой.
Поэтому он вынесен из блока выше, чтобы не ломать его код возврата.

```sql
-- 5.7. Что увидит браузер под anon-ключом.
set role anon;
select count(*) as observations_visible from public.market_memory_observations_v2;
select count(*) from public.market_memory_public_sources_v1;   -- ожидается: ERROR permission denied
reset role;
```

Проверка через PostgREST (после `notify pgrst`):

```
GET /rest/v1/market_memory_summary_v2?select=observations_total,instruments_with_history
GET /rest/v1/market_memory_instruments_v2?select=instrument_id,observation_count&limit=5
```

Ожидается `200` и данные для `anon`-ключа. Если приходит `404` — PostgREST ещё не
перечитал схему; повторить запрос через несколько секунд, а не менять права.

## 6. Откат

```bash
PGOPTIONS='-c lock_timeout=5s -c statement_timeout=120s' \
  psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -f supabase/sql/2026-12-05_market_memory_public_v2_rollback.sql
```

Что делает: удаляет четыре представления (в порядке зависимостей, без `CASCADE`),
таблицу allowlist, таблицу отображения и ограничение
`asset_instruments_v2_id_provider_key`; переотправляет `notify pgrst`.

Чего не делает: не трогает `asset_price_snapshots_v2`, `asset_instruments_v2`,
`asset_price_revisions_v1` и их строки, RLS и grants нижележащих таблиц. Данные
наблюдений остаются, поэтому повторное применение миграции возвращает контракт без
потери истории (проверено сценарием 15 в изолированной базе).

Postflight отката:

```sql
select to_regclass('public.market_memory_public_source_providers_v1') as mapping_must_be_null,
       to_regclass('public.market_memory_public_sources_v1')          as allowlist_must_be_null,
       (select count(*) from pg_constraint
         where conname = 'asset_instruments_v2_id_provider_key')      as key_must_be_zero;
select (select count(*) from public.asset_price_snapshots_v2)  as snapshots,
       (select count(*) from public.asset_instruments_v2)      as instruments,
       (select count(*) from public.asset_price_revisions_v1)  as revisions;  -- те же числа, что до применения
```

После отката страница `/memory` показывает состояние ошибки с кнопкой повтора — это
ожидаемо и честно: числа не подставляются. Чтобы вернуть страницу в нормальное
состояние без повторного применения, нужен деплой фронтенда без `/memory`, чего в
рамках этой задачи не планируется.

## 7. Риски

| Риск | Оценка | Что делать |
| --- | --- | --- |
| `ALTER TABLE … ADD CONSTRAINT … UNIQUE (id, provider)` берёт `ACCESS EXCLUSIVE` на `asset_instruments_v2` | Таблица маленькая (десятки строк), построение индекса — миллисекунды; но ожидание чужой блокировки остановит и запись в реестр | Выполнять в спокойное окно, заранее §3.7, `lock_timeout=5s`, чтобы откатиться, а не висеть |
| Миграция меняет схему чужой таблицы (единственная правка вне объектов Market Memory) | Ограничение не меняет данные (`id` уже уникален), но это новая зависимость реестра от контракта | Решение владельца от 08.12.2026 — принято; откат снимает ограничение |
| Фронтенд задеплоен раньше миграции | `/memory` покажет ошибку вместо архива | Порядок из §4: миграция → проверка → деплой |
| PostgREST не перечитал схему | `404` на `/rest/v1/market_memory_*` сразу после применения | Подождать `notify pgrst` (он в конце файла), повторить запрос |
| Архив пуст (нет завершённых наблюдений ECB) | Страница покажет «пустой архив» | Проверить §3.5 до применения; пустой архив — корректное состояние, а не ошибка |
| Повторное применение миграции | Идемпотентна (проверено), но `insert … on conflict do update` перезапишет `approved_on` значением из файла | Не перезапускать без нужды; при перезапуске строка allowlist останется одна |
| Откат при уже работающей странице | Пользователь увидит ошибку вместо архива | Откатывать вместе с осознанным решением по фронтенду |

## 8. Что не проверено и почему

| Пункт | Статус | Причина |
| --- | --- | --- |
| Применение миграции на PostgreSQL 17.11 | **NOT VERIFIED** | На 17.11 выполнен только read-only preflight схемы (§3.9); само применение, откат и повторное применение проверены на 16.2 |
| Supabase-кластер: PostgREST, пул соединений, поведение под нагрузкой | **NOT VERIFIED** | Read-only preflight на реальном проекте выполнен (§3.9), но применение миграции и вызовы `/rest/v1/...` в Production не выполнялись |
| Реальные роли и grants | **PASS (read-only)** | `has_table_privilege` на 17.11: базовые таблицы закрыты для `anon`/`authenticated`, `service_role` читает |
| Реальные объёмы и планы запросов | **NOT VERIFIED** | Измерения 05.12.2026 (PostgreSQL 17.11) сделаны на прежней редакции; в текущей редакции `pg-market-memory-v2-plan.mjs` не прогонялся |
| Соответствие реальной Production-схемы фикстуре | **NOT VERIFIED** | Проверяется preflight §3.2 на месте; расхождение сделает применение громко неуспешным, а не тихо неправильным |
| Фильтр ревизий на реальных данных Production | **PASS (read-only) + NOT VERIFIED** | На 09.12 `eurusd_ecb_daily` ревизий не имеет, у `brent_yahoo_bzf`/`sp500_yahoo_gspc` они есть, но эти ряды вне allowlist; поведение фильтра проверено на 16.2 пятью сценариями, на 17.11 — только чтением |
| Живая страница `/memory` против Production | **NOT VERIFIED** | Требует применённой миграции и деплоя; локально проверены сборка (`dist/memory.html`) и состояния интерфейса на подменённом клиенте |

## 9. Границы

Не применялось и не будет применено без отдельного разрешения: миграция в Supabase,
изменение RLS/grants/функций/Edge Functions/cron, Production-деплой, secrets и
настройки Vercel. Allowlist остаётся с одной строкой (`ecb`); новых источников нет.
