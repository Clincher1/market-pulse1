# Market Memory v2: публичный архив исторических наблюдений

Дата: 05.12.2026. Контракт: `market_memory_public_v2`.
Миграция: `supabase/migrations/20261205190000_market_memory_public_v2.sql`.
Откат: `supabase/sql/2026-12-05_market_memory_public_v2_rollback.sql`.
Проверка: `scripts/pg-market-memory-v2-check.mjs` (изолированный PostgreSQL; схема Production —
`scripts/pg-market-memory-v2-fixture.mjs`), планы на синтетическом объёме —
`scripts/pg-market-memory-v2-plan.mjs`.
Страница: `/memory` → `src/components/MarketMemory.tsx` → `src/data/liveMarketMemory.ts`.

## 1. Назначение

Market Memory — публичный архив исторических рыночных наблюдений. Читатель открывает
`/memory`, выбирает инструмент и видит датированные наблюдения с указанием:

* инструмента (что именно наблюдалось) и его типа (спот, фьючерс, индекс, FX, ETF);
* источника (провайдер, символ, ссылка на страницу источника);
* даты наблюдения и, если источник его зафиксировал, момента наблюдения;
* времени получения данных (когда сайт запросил значение у источника);
* единицы измерения — рядом с числом, из реестра инструментов;
* расчётной доходности — отдельно от наблюдений и только там, где для неё хватает данных.

Архив отвечает на вопрос «что источник зафиксировал в такие-то даты», а не «что будет
дальше». Прогнозные записи, оценки событий, новостные классификации и аналоги в этот
контракт не входят: они сняты с публикации прежними миграциями
(`20261116100142_restrict_public_legacy_data_reads.sql`,
`20261121063759_close_withdrawn_archive.sql`) и остаются доступными только сервисной роли.

## 2. Публичный контракт `market_memory_public_v2`

Четыре представления. Все выполняются от владельца (`security_invoker = false`), поэтому
анонимному ключу достаточно `SELECT` на самих представлениях.

### 2.1. `market_memory_observations_v2` — наблюдения

Одна строка = одно наблюдение одного инструмента за одну дату.

| Поле | Тип | Смысл |
| --- | --- | --- |
| `instrument_id` | text | идентификатор ряда в реестре `asset_instruments_v2` |
| `asset_key`, `frontend_asset_id` | text | актив и его frontend-id (`eurusd` → `usd-eur`) |
| `provider`, `provider_symbol` | text | поставщик и его символ (`BZ=F`, `XAU-USD-SPOT`) |
| `display_name` | text | человекочитаемое имя инструмента |
| `instrument_type` | text | `commodity_spot`, `commodity_future`, `cash_index`, `price_index`, `fx_reference`, `crypto_*`, `ETF` |
| `currency`, `unit` | text | валюта и код единицы (`usd_per_troy_ounce`, `index_points`, …) |
| `frequency` | text | `daily` или `intraday_snapshot` |
| `is_primary` | boolean | основной ли ряд актива в реестре |
| `observation_date` | date | дата наблюдения (только завершённые UTC-сутки) |
| `observed_at` | timestamptz | момент наблюдения, если источник его зафиксировал; иначе NULL |
| `price` | numeric | полученное значение (не расчёт), всегда > 0 |
| `close`, `previous_price`, `source_change_pct` | numeric | поля источника; NULL, если источник их не дал |
| `observation_method` | text | записанный писателем метод (`daily_bar_close`, `last_received_quote_per_utc_day`, …) или NULL |
| `not_official_close` | boolean | `true`, если писатель явно пометил «не официальный close»; NULL — маркер не записан |
| `bar_closed` | boolean | `true`/`false`, если записан признак закрытия бара; NULL — не записан |
| `source_url` | text | адрес, откуда получено значение |
| `retrieved_at` | timestamptz | время последнего получения данных |
| `first_retrieved_at` | timestamptz | время первого получения значения за эту дату |
| `revised_value`, `revision_seen_at` | numeric, timestamptz | последнее исправление значения, если оно было |

### 2.2. `market_memory_instruments_v2` — покрытие рядов

Одна строка на включённый инструмент, у которого есть хотя бы одно датированное
наблюдение: `observation_count`, `first_observation_date`, `last_observation_date`,
`last_observed_at`, `latest_retrieved_at`, `earliest_first_retrieved_at`,
`not_official_close_count`, `revised_observation_count`, `source_url` + метаданные реестра.
Ряды без наблюдений в представление не попадают — «пустых» инструментов архив не показывает.

### 2.3. `market_memory_returns_v2` — расчётная доходность

Одна строка на (инструмент, дата, горизонт). Горизонт — `lookback_observations` ∈ {1, 5, 21}.

| Поле | Смысл |
| --- | --- |
| `base_observation_date`, `base_price` | базовое наблюдение того же ряда или NULL |
| `price` | значение текущего наблюдения |
| `return_pct` | `numeric`, процент к базовому наблюдению; NULL, если базы нет |
| `status` | `computed` или `insufficient_history` |

### 2.4. `market_memory_summary_v2` — сводка архива

Одна строка: `observations_total`, `instruments_with_history`, `first_observation_date`,
`last_observation_date`, `latest_retrieved_at`, `archive_utc_date`, `archive_generated_at`.

## 3. Структура данных и происхождение

Контракт читает только три объекта и ничего не пишет:

* `asset_instruments_v2` — реестр инструментов (тип, валюта, единица, частота, `is_primary`, `enabled`);
* `asset_price_snapshots_v2` — датированные наблюдения (`snapshot_key` — детерминированный ключ upsert);
* `asset_price_revisions_v1` — append-only журнал исправлений закрытых дневных значений.

Отбор строк (одинаков во всех четырёх представлениях, потому что три из них построены
поверх `market_memory_observations_v2`):

```sql
i.enabled = true
  and s.observation_date is not null
  and s.price > 0
  and s.observation_date < (now() at time zone 'utc')::date
```

Правила происхождения:

* **Инструмент.** Каждый ряд — отдельный `instrument_id`. Два золотых ряда
  (`gold_api_xau_observed_daily` от gold-api.com и `gold_goldprice_xau_spot_daily` от
  GoldPrice.dev) показываются раздельно и никогда не склеиваются в одну линию.
* **Источник.** `provider` + `provider_symbol` + `source_url` приходят из строки наблюдения
  и реестра, а не из подписи плитки: подпись плитки может смениться, архив — нет.
* **Время наблюдения ≠ время получения.** `observation_date`/`observed_at` — что зафиксировал
  источник; `retrieved_at`/`first_retrieved_at` — когда сайт это получил.
* **Единица измерения.** `unit` приходит из реестра. Индекс в пунктах
  (`index_points_not_usd_per_ounce`) физически не может быть показан как USD за унцию:
  в архиве у него другая единица и другой `instrument_type`.
* **Сырые метаданные.** `raw` наружу не отдаётся. Публичны только вычисленные из него
  маркеры `observation_method`, `not_official_close`, `bar_closed` — и только если писатель
  их записал; иначе NULL (не `false`).
* **Отключённые ряды** (например, FRED SP500/DCOILBRENTEU после перехода на Yahoo) остаются
  внутренними: та же политика, что у `asset_price_history_v1`.

## 4. Правила расчёта доходности

Расчёт выполняется в SQL на уровне ряда:

```
return_pct = round(((price − base_price) / base_price) × 100, 6)
base_price = значение того же инструмента на N наблюдений назад (N ∈ {1, 5, 21})
```

* Горизонт считается **наблюдениями**, а не календарными днями: пропуски в ряду не
  «схлопываются» и не подменяются соседними датами. Базовая дата всегда показана рядом
  с процентом, поэтому читатель видит реальный диапазон.
* При нехватке истории `return_pct IS NULL`, `base_observation_date IS NULL`,
  `status = 'insufficient_history'`. Ноль вместо пропуска не подставляется.
* Реальный ноль (`0,00 %`) возможен и отличим от отсутствия данных: это `status = 'computed'`
  при равных значениях.
* Тип `return_pct` — `numeric`. Все ветки `CASE` в представлении имеют один тип
  (`round(...)::numeric` и `null::numeric`), поэтому ошибки PostgreSQL о несовместимых
  типах в `CASE` здесь невозможны.
* Расчёт всегда внутри одного `instrument_id`: базовое наблюдение определяется
  `lag(…, N) over (partition by instrument_id order by observation_date)`, поэтому
  чужой ряд в базу попасть не может. Фильтр по `instrument_id` проталкивается под
  оконную функцию (это ключ партиции), и стоимость запроса одного ряда зависит от
  длины ряда, а не от объёма архива (см. §11).
* Расчёт — не наблюдение источника. В интерфейсе он подписан бейджем «расчёт»,
  а наблюдение показано отдельной колонкой «Значение».

## 5. Безопасность публичного доступа

Проверено на изолированном PostgreSQL (`scripts/pg-market-memory-v2-check.mjs`, сценарии 13):

* нижележащие таблицы доступны только `service_role`: RLS включён, grants у
  `anon`/`authenticated` отозваны прежними миграциями;
* `anon` читает все четыре представления и **не читает** `asset_price_snapshots_v2`,
  `asset_instruments_v2`, `asset_price_revisions_v1`;
* `INSERT`/`UPDATE`/`DELETE` через представления невозможны: привилегии не выданы, а
  `pg_relation_is_updatable(...) = 0` для всех четырёх (агрегаты, оконные функции,
  соединения — представление не является автоматически обновляемым);
* выданы только `SELECT` для `anon`, `authenticated`, `service_role`; `revoke all from public`
  идёт перед выдачей;
* `security_invoker = false` подтверждён у всех четырёх представлений;
* наружу не отдаются `raw`, `raw_meta`, `notes` и внутренние поля прогнозов;
* контракт ссылается только на три перечисленные таблицы — прогнозные, событийные и
  новостные объекты в нём отсутствуют;
* миграция **не создаёт функций**, поэтому вопросов `SECURITY DEFINER` и `search_path`
  к этому контракту нет.

## 6. Применение и откат миграции

Применение (только по решению владельца, Production-применение — отдельная задача):

```bash
supabase db push            # или штатный workflow деплоя миграций
```

Миграция идемпотентна (`create or replace view`), данные не меняет, таблиц не создаёт
и не удаляет. После применения PostgREST получает `notify pgrst, 'reload schema'`.

Postflight-проверки после применения (только чтение):

```sql
-- 1. Четыре представления на месте и не обновляемы.
select c.relname, pg_relation_is_updatable(c.oid::regclass, true)
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
 where n.nspname = 'public' and c.relname like 'market_memory_%\_v2';

-- 2. Публичный доступ — только чтение.
select c.relname,
       has_table_privilege('anon', c.oid, 'select') as anon_select,
       has_table_privilege('anon', c.oid, 'insert') as anon_insert
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
 where n.nspname = 'public' and c.relname like 'market_memory_%\_v2';

-- 3. Контракт отдаёт данные.
select * from public.market_memory_summary_v2;
select * from public.market_memory_instruments_v2 order by asset_key, instrument_id;

-- 4. Прогнозный архив по-прежнему не публичен (ожидается permission denied для anon).
select has_table_privilege('anon', 'public.market_memory_forecasts_v1', 'select') as must_be_false;
```

Откат: `supabase/sql/2026-12-05_market_memory_public_v2_rollback.sql` — удаляет четыре
представления в порядке зависимостей (без `CASCADE`, чтобы не задеть чужие объекты) и
переотправляет `notify pgrst`. Данные наблюдений, реестр инструментов и журнал исправлений
не затрагиваются. После отката повторное применение миграции возвращает контракт без
потери истории (проверено сценарием 15).

## 7. Ограничения истории

* В архив попадают **только завершённые UTC-сутки**: наблюдение текущего дня ещё
  формируется и показывается в live-блоке, а не в архиве.
* Ряды копятся по мере работы источников. У новых серий (XAG/XPT/XPD, GoldPrice.dev)
  история короткая, а задним числом она **не дописывается**: обратная заливка возможна
  только явным однократным запросом (например, `?goldprice_bars_backfill=1`), и она
  помечает записи признаком backfill.
* Пропуски остаются пропусками: «дыра» в ряду не заполняется нулём, предыдущим значением
  или чужим источником.
* Короткий ряд не даёт расчёта: при N наблюдениях горизонт 21 недоступен, и интерфейс
  показывает «недостаточно истории», а не число.
* Устаревший ряд (нет наблюдений дольше 10 дней для дневных, 2 дней для внутридневных)
  помечается предупреждением; наблюдения при этом остаются показанными, потому что они
  настоящие — просто источник давно не давал новых.
* Страница показывает последние 120 наблюдений выбранного ряда; покрытие целиком
  (`observation_count`, первая и последняя даты) указано в карточке инструмента.
* Отключённые ряды публично не видны (см. §3).

## 8. Как работает frontend

Один контракт, один модуль данных, одна страница:

* `src/data/liveMarketMemory.ts` — единственная точка чтения. Модуль запрашивает
  `market_memory_summary_v2` + `market_memory_instruments_v2` (каталог) и затем
  `market_memory_observations_v2` + `market_memory_returns_v2` выбранного инструмента.
  Колонки перечислены явно, выборка ограничена (`limit`), сортировка — по дате
  убывания. Старые представления (`market_memory_*_v1`, `asset_price_history_v1`) страница
  не читает, параллельных механизмов загрузки нет.
* Модуль строго проверяет ответ: пустое обязательное поле, нечисловая цена,
  неположительная цена, неверная дата, `computed` без значения или
  `insufficient_history` со значением, чужой `instrument_id` в ответе ряда — всё это
  `MarketMemoryContractError`, а не «пустой архив».
* `src/components/MarketMemory.tsx` — страница архива: сводка, переключатель инструментов,
  карточка ряда (тип, источник, единица, покрытие, характер ряда, исправления,
  устаревание) и таблица наблюдений с двумя расчётными колонками. Таблица — именованный
  регион с `tabIndex=0` (прокрутка с клавиатуры), у расчётных колонок бейдж «расчёт».

Состояния, которые различаются визуально:

| Состояние | Что видит читатель |
| --- | --- |
| загрузка | скелет и подпись «Загружаем инструменты архива…», `aria-busy` |
| ошибка источника | `role="alert"` с текстом ошибки и кнопкой повтора |
| некорректный ответ | та же ошибка, но с причиной контракта («не является числом») |
| пустой архив | «В архиве пока нет ни одного ряда…» — не ошибка |
| пустой ряд | «В этом ряду нет завершённых наблюдений…» |
| недостаточная история | предупреждение «Недостаточно истории для расчёта: … нужно минимум …» |
| устаревший ряд | предупреждение «Ряд не обновлялся N дней…» при показанных наблюдениях |

Маршрутизация: `/memory` — самостоятельная страница (`src/App.tsx`, ветка `memory`),
`vercel.json` отдаёт `/memory.html`, вложенные адреса (`/memory/old`) ведут на `/memory`,
старые закладки `#market-memory` — тоже на `/memory`. Статический документ
`/memory.html` строится `scripts/static-document.mjs` (в sitemap страница есть).
Ссылка на архив — в подвале сайта; в основной навигации пункта нет, как и у
«Состояния системы».

## 9. Источники котировок и будущая замена поставщика

Архив архитектурно независим от конкретного поставщика: публичный интерфейс оперирует
`instrument_id`, `provider`, `provider_symbol`, `instrument_type`, `unit`, `currency`,
`observation_date`, `observed_at`, `source_url`, `retrieved_at`. Внутренний API провайдера
в контракт не протекает.

Текущие источники (сверено с кодом на 05.12.2026, смены не вносились):

* XAU/USD — GoldPrice.dev (`gold_goldprice_xau_spot_daily`) и отдельный ряд
  gold-api.com (`gold_api_xau_observed_daily`); переключение основного ряда — отдельный
  этап по runbook `docs/DATA-CONTRACT.md` §4.4;
* XAG/XPT/XPD — gold-api.com через Vercel proxy (`gold_api_{xag,xpt,xpd}_observed_daily`);
* S&P 500 и Brent — Yahoo Finance (`sp500_yahoo_gspc`, `brent_yahoo_bzf`);
* EUR/USD — ECB (`eurusd_ecb_daily`); BTC — Kraken (`btc_kraken_xbtusd_daily`).

Что нужно, чтобы заменить поставщика без переписывания Market Memory:

1. Завести **новый** `instrument_id` в `asset_instruments_v2` с собственными
   `provider`, `provider_symbol`, `display_name`, `instrument_type`, `currency`, `unit`,
   `frequency`. Не переиспользовать старый id и не переносить в него значения.
2. Писать наблюдения в `asset_price_snapshots_v2` с обязательными полями:
   `instrument_id`, `asset_key`, `observation_date` (или `price_timestamp`),
   `snapshot_key` (`instrument_id|date|`), `price > 0`, `source_url`,
   `retrieved_at`, `first_retrieved_at`, `raw` (служебные метаданные: метод,
   `not_official_close`, `is_closed`).
3. Исправления закрытых значений писать только добавлением строк в
   `asset_price_revisions_v1` (append-only).
4. Старый ряд не удалять: снять `enabled`/`is_primary`, история остаётся доказательством.
5. Тип инструмента и единица измерения должны соответствовать действительности:
   фьючерс — `commodity_future`, спот — `commodity_spot`, индекс — `cash_index`/
   `price_index`, FX — `fx_reference`. Единица — из словаря реестра
   (`usd_per_troy_ounce`, `usd_per_barrel`, `usd_per_eur`, `usd_per_btc`,
   `usd_per_share`, `index_points`, `index_points_not_usd_per_ounce`); для новой единицы
   добавить подпись в `INSTRUMENT_UNIT_LABELS` (`src/lib/marketUnits.ts`).

Лицензии и права на распространение данных текущих источников: **NOT VERIFIED**.
Сайт не заявляет таких прав, ключи и провайдеры в рамках этой задачи не менялись.
Легализация поставщиков — отдельная задача владельца; она не блокирует архив, потому что
архив сохраняет происхождение каждого значения и не приписывает себе права на данные.

## 10. Результаты проверок

Выполнено 05.12.2026 в изолированной среде (Production не затрагивался):

| Проверка | Результат |
| --- | --- |
| `scripts/pg-market-memory-v2-check.mjs` — **PostgreSQL 17.11** (изолированная база, точная схема Production затронутых таблиц из общего fixture, роли `anon`/`authenticated`/`service_role`, RLS включён; версия сервера пишется в отчёт) | PASS (59/59): применение и идемпотентность, четыре представления, NULL ≠ 0, все ветви CASE-маркеров (true/false/NULL), spot/futures/индекс/FX, происхождение, исправления, тип `numeric` и арифметика `return_pct`, реальный 0 % отличим от отсутствия данных, нехватка истории, защита от дублей 23505, `security_invoker=false`, `pg_relation_is_updatable = 0`, anon читает представления и не читает таблицы, запись невозможна, права только SELECT, отсутствие `raw`/`notes`, сортировка/limit/фильтры, паритет колонок фронтенда и SQL, откат и postflight |
| `scripts/pg-market-memory-v2-plan.mjs` — планы на синтетическом объёме, PostgreSQL 17.11 | PASS 4/4 на 18 000 и 180 000 наблюдений архива: запросы одного ряда не зависят от ширины архива (см. §11) |
| `npm test` | PASS (все тесты, включая `tests/market-memory-contract.test.mjs`, `tests/market-memory-data.test.mjs`, `tests/market-memory-ui.test.mjs`) |
| `npm run typecheck` | PASS |
| `npm run lint` | PASS |
| `npm run build` | PASS |

Повторить проверки (любой достижимый PostgreSQL 17, `pg` из node_modules):

```bash
PG_MODULE_PATH=/path/to/node_modules/pg node scripts/pg-market-memory-v2-check.mjs
PG_MODULE_PATH=/path/to/node_modules/pg node scripts/pg-market-memory-v2-plan.mjs           # 12 рядов × 1 500 дней
PG_MODULE_PATH=/path/to/node_modules/pg SCALE=10 COMPARE_WITH=.local/market-memory-v2-plan-results.json \
  RESULTS_PATH=.local/market-memory-v2-plan-results-10x.json node scripts/pg-market-memory-v2-plan.mjs
```

Неподтверждённые моменты (обозначены явно, а не «зелёные по умолчанию»):

* **NOT VERIFIED** — проверка выполнена на PostgreSQL 17.11 (embedded-сборка
  `@embedded-postgres/linux-x64`), но не на самом Production: данные и объём
  Production не запрашивались, миграция в Production не применялась.
* **NOT VERIFIED** — применение миграции в Production: запрещено без отдельного
  разрешения владельца.
* **NOT VERIFIED** — живая интеграция с Supabase из браузера: страница и слой данных
  проверены на реальном модуле с подменой клиента чтения, реальный HTTP-ответ
  Production в этой задаче не запрашивался.
* **NOT VERIFIED** — лицензии и права на распространение котировок текущих источников.
* **NOT VERIFIED** — планы на реальных данных Production: измерены на синтетических
  объёмах (§11); индексы не добавлялись, запросы опираются на существующие
  (`asset_price_snapshots_v2_daily_unique`, `asset_price_revisions_v1_latest_idx`).
* **NOT VERIFIED** — `scripts/production-audit.mjs` обновлён под публичный `/memory`,
  но сам аудит требует Playwright и живого Production-деплоя и здесь не запускался.
* **WARNING** — двухдневная незакоммиченная работа, описанная в задании (каталог
  `docs/sql-candidates/market_memory_public_v2/`, ~425 файлов, тесты
  `live-market-memory-contract` / `market-memory-ui`, изменения
  `MarketMemory.tsx` и `liveMarketMemory.ts`), в этом checkout отсутствует: рабочая
  копия чистая, в удалённых ветках (включая `arena/286d89f8-market-pulse1`) этих файлов
  нет. Контракт реализован заново поверх актуального `origin/main`; сохранены и
  использованы все закоммиченные наработки (`asset_price_history_v1`, реестр
  инструментов, серии наблюдений металлов, журнал исправлений, `asset-history.ts`).

## 11. Производительность

Измерено 05.12.2026 на PostgreSQL 17.11 (`scripts/pg-market-memory-v2-plan.mjs`, три
прогона на запрос, медиана). Синтетика: 12 × SCALE дневных рядов по 1 500 наблюдений
(≈ 4 года на ряд), 2 × SCALE внутридневных рядов по 10 000 строк без даты (в архив не
попадают, но лежат в таблице), 170 × SCALE исправлений. Результаты — в
`.local/market-memory-v2-plan-results*.json`.

| Запрос фронтенда | 18 000 наблюдений (SCALE=1) | 180 000 наблюдений (SCALE=10) | Характер |
| --- | --- | --- | --- |
| наблюдения одного ряда, `limit 120` | 0,6 мс | 0,6 мс | Index Scan по `(instrument_id, observation_date)`; от ширины архива не зависит |
| расчёты одного ряда, горизонты 1/21, `limit 240` | 9,7 мс | 10,0 мс | окно `lag()` только по строкам запрошенного ряда; от ширины архива не зависит |
| реестр инструментов (полный агрегат) | 102 мс | 574 мс | линейно по архиву; один раз на загрузку страницы |
| сводка архива (полный агрегат) | 60 мс | 667 мс | линейно по архиву; один раз на загрузку страницы |

Что было исправлено по результату замера. Первая версия `market_memory_returns_v2`
использовала CTE с `row_number()` и самосоединением: CTE материализовался по всему
архиву до фильтра по инструменту, и запрос одного ряда стоил 108 мс на 18 000 и
1 101 мс на 180 000 наблюдений (×10 вместе с архивом). После перехода на `lag()` по
партиции инструмента фильтр проталкивается под оконную функцию: 9,7 → 10,0 мс на тех
же объёмах, семантика и типы колонок не изменились (все 59 сценариев проверки
контракта, включая независимую сверку арифметики, проходят). Индексы не добавлялись:
существующих достаточно, а необходимости в новых замер не показал.

Полные агрегаты (реестр и сводка) по природе линейны по архиву; при реалистичном
текущем объёме Production (сотни наблюдений) это единицы миллисекунд, 18 000
наблюдений — это примерно шесть лет работы всех восьми дневных рядов. Если архив
вырастет на порядки, следующее минимальное исправление — считать реестр и сводку из
базовых таблиц без присоединения исправлений по каждой строке; до этого необходимости
нет.
