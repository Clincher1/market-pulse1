// Изолированная проверка PostgreSQL контракта market_memory_public_v2
// (supabase/migrations/20261205190000_market_memory_public_v2.sql).
//
// Проверка идёт на точной схеме Production затронутых таблиц (включая
// asset_key-check с silver/platinum/palladium, частичные уникальные индексы,
// snapshot_key, first_retrieved_at и append-only журнал изменений), с
// включённым RLS и отозванными у anon/authenticated правами на таблицы.
//
// Usage (любой достижимый PostgreSQL; на запуск создаётся отдельная база и
// удаляется после — чужие базы не затрагиваются):
//   PG_MODULE_PATH=/path/to/node_modules/pg node scripts/pg-market-memory-v2-check.mjs
// Connection env: PGHOST (127.0.0.1), PGPORT (54329), PGUSER (postgres).
// Results JSON: RESULTS_PATH (default .local/market-memory-v2-check-results.json).
//
// Сценарии:
//   1. миграция применяется на чистой базе и идемпотентна при повторе;
//   2. отключённые ряды и ряды без датированных наблюдений наружу не отдаются;
//   3. текущие (незавершённые) UTC-сутки и неположительные цены исключены;
//   4. NULL не подменяется нулём (close, previous_price, not_official_close);
//   5. спот, фьючерс, индекс и FX не смешиваются: тип инструмента и единица
//      измерения приходят из реестра и совпадают с ним построчно;
//   6. происхождение сохраняется: provider, source_url, retrieved_at,
//      first_retrieved_at, observed_at, observation_method, not_official_close;
//   7. исправленные значения присоединяются к своей строке и не протекают в чужие;
//   8. представление инструментов считает покрытие точно и не отдаёт пустые ряды;
//   9. расчёт доходности: return_pct имеет тип numeric, арифметика совпадает
//      с независимой проверкой, 0 % отличим от отсутствия данных;
//  10. при нехватке истории return_pct IS NULL и status='insufficient_history';
//  11. базовое наблюдение всегда из того же инструмента (ряды не склеиваются);
//  12. дубликат (instrument_id, observation_date) невозможен — защита 23505;
//  13. безопасность: security_invoker=false, только SELECT для anon/authenticated,
//      таблицы anon не читает, запись через представления невозможна,
//      представления не обновляемы, raw/notes наружу не отдаются,
//      миграция не создаёт функций (нет SECURITY DEFINER и search_path);
//  14. сортировка и ограничение выборки работают, фильтр по инструменту тоже;
//  15. откат удаляет четыре представления, не трогает данные, повторное
//      применение миграции возвращает контракт (postflight).
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROLES_SQL, SCHEMA_SQL } from './pg-market-memory-v2-fixture.mjs';

const require = createRequire(import.meta.url);
const pg = require(process.env.PG_MODULE_PATH || 'pg');

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MIGRATION = resolve(ROOT, 'supabase/migrations/20261205190000_market_memory_public_v2.sql');
const ROLLBACK = resolve(ROOT, 'supabase/sql/2026-12-05_market_memory_public_v2_rollback.sql');
const HOST = process.env.PGHOST || '127.0.0.1';
const PORT = Number(process.env.PGPORT || 54329);
const USER = process.env.PGUSER || 'postgres';
// Уникальное имя базы на каждый запуск: чужие базы не удаляются.
const DB = `market_memory_v2_check_${process.pid}_${Date.now()}`;
const RESULTS_PATH = process.env.RESULTS_PATH
  || resolve(ROOT, '.local/market-memory-v2-check-results.json');

// Точная схема Production затронутых таблиц и кластерные роли — общий fixture
// (scripts/pg-market-memory-v2-fixture.mjs), чтобы проверка контракта и
// проверка планов выполнялись на одной и той же схеме.
const INSTRUMENTS_SQL = `
INSERT INTO public.asset_instruments_v2
 (id, asset_key, provider, provider_symbol, display_name, instrument_type, currency, unit,
  frequency, is_primary, enabled, notes) VALUES
 ('sp500_yahoo_gspc', 'sp500', 'Yahoo Finance', '^GSPC',
  'S&P 500 (Yahoo Finance ^GSPC, дневное закрытие)', 'cash_index', 'USD', 'index_points', 'daily', true, true,
  'внутренняя заметка реестра — наружу не отдаётся'),
 ('brent_yahoo_bzf', 'Brent', 'Yahoo Finance', 'BZ=F',
  'Brent, фьючерс ближайшего месяца (Yahoo BZ=F)', 'commodity_future', 'USD', 'usd_per_barrel', 'daily', true, true, NULL),
 ('eurusd_ecb_daily', 'eurusd', 'ECB', 'USD',
  'EUR/USD ECB daily reference', 'fx_reference', 'USD', 'usd_per_eur', 'daily', true, true, NULL),
 ('gold_api_xau_observed_daily', 'gold', 'gold-api', 'XAU',
  'Gold spot: last observed quote per UTC day (not official close)', 'commodity_spot', 'USD',
  'usd_per_troy_ounce', 'daily', true, true, NULL),
 ('gold_goldprice_xau_spot_daily', 'gold', 'goldprice.dev', 'XAU-USD-SPOT',
  'Gold spot XAU/USD: GoldPrice.dev spot, 15-minute delayed', 'commodity_spot', 'USD',
  'usd_per_troy_ounce', 'daily', false, true, NULL),
 ('gold_fred_nasdaq_index', 'gold', 'FRED/Nasdaq', 'NASDAQQGLDI',
  'Nasdaq Global Gold Index (FRED NASDAQQGLDI)', 'price_index', NULL,
  'index_points_not_usd_per_ounce', 'daily', false, false, NULL),
 ('sp500_twelve_spy_quote', 'sp500', 'Twelve Data', 'SPY',
  'SPY ETF quote (secondary)', 'ETF', 'USD', 'usd_per_share', 'intraday_snapshot', false, true, NULL);
`;

const DAY = 86_400_000;
const utcDay = (offsetFromToday) => new Date(Date.now() + offsetFromToday * DAY).toISOString().slice(0, 10);
const GOLDPRICE_DATES = Array.from({ length: 22 }, (_, i) => utcDay(-23 + i)); // 22 завершённых дня
const SP500_DATES = Array.from({ length: 5 }, (_, i) => utcDay(-6 + i));
const BRENT_DATES = Array.from({ length: 5 }, (_, i) => utcDay(-6 + i));
const ECB_DATES = Array.from({ length: 2 }, (_, i) => utcDay(-3 + i));
const GOLDAPI_DATES = Array.from({ length: 3 }, (_, i) => utcDay(-4 + i));

function row(instrumentId, assetKey, date, price, extra = {}) {
  const parts = [
    `'${instrumentId}'`, `'${assetKey}'`, `'${date}'`,
    extra.priceTimestamp === undefined ? 'NULL' : `'${extra.priceTimestamp}'`,
    `'${instrumentId}|${date}|'`,
    String(price),
    extra.close === undefined ? 'NULL' : String(extra.close),
    extra.raw === undefined ? `'{}'::jsonb` : `'${JSON.stringify(extra.raw).replaceAll("'", "''")}'::jsonb`,
    extra.retrievedAt === undefined ? 'now()' : `'${extra.retrievedAt}'`,
    extra.firstRetrievedAt === undefined ? 'NULL' : `'${extra.firstRetrievedAt}'`,
  ];
  return `(${parts.join(',')})`;
}

const OBSERVATIONS_SQL = `
INSERT INTO public.asset_price_snapshots_v2
 (instrument_id, asset_key, observation_date, price_timestamp, snapshot_key, price, close, raw,
  retrieved_at, first_retrieved_at, source_url) VALUES
${GOLDPRICE_DATES.map((d, i) => row('gold_goldprice_xau_spot_daily', 'gold', d, 4000 + i * 10, {
  close: 4000 + i * 10,
  raw: { method: 'daily_bar_close', is_closed: true },
  retrievedAt: `${d}T21:05:00Z`,
  firstRetrievedAt: `${d}T21:05:00Z`,
}).replace(/\)$/, `, 'https://api.goldprice.dev/v1/bars')`)).join(',\n')},
${SP500_DATES.map((d, i) => row('sp500_yahoo_gspc', 'sp500', d, 7000 + i * 100, { close: 7000 + i * 100 })
  .replace(/\)$/, `, 'https://finance.yahoo.com/quote/%5EGSPC')`)).join(',\n')},
${BRENT_DATES.map((d, i) => row('brent_yahoo_bzf', 'Brent', d, 90 + i, { close: 90 + i })
  .replace(/\)$/, `, 'https://finance.yahoo.com/quote/BZ%3DF')`)).join(',\n')},
${ECB_DATES.map((d, i) => row('eurusd_ecb_daily', 'eurusd', d, 1.08 - i * 0.01, { close: 1.08 - i * 0.01 })
  .replace(/\)$/, `, 'https://www.ecb.europa.eu/stats/eurofxref/')`)).join(',\n')},
${GOLDAPI_DATES.map((d, i) => row('gold_api_xau_observed_daily', 'gold', d, 4050 + i * 5, {
  priceTimestamp: `${d}T14:30:00Z`,
  raw: { method: 'last_received_quote_per_utc_day', not_official_close: true },
  retrievedAt: `${d}T14:31:00Z`,
  firstRetrievedAt: `${d}T14:31:00Z`,
}).replace(/\)$/, `, 'https://api.gold-api.com/price/XAU')`)).join(',\n')},
${row('gold_goldprice_xau_spot_daily', 'gold', utcDay(0), 4999, { close: 4999 })
  .replace(/\)$/, `, 'https://api.goldprice.dev/v1/bars')`)},
${row('gold_goldprice_xau_spot_daily', 'gold', utcDay(-1), 0, { close: 0 })
  .replace(/\)$/, `, 'https://api.goldprice.dev/v1/bars')`)},
${GOLDAPI_DATES.map((d, i) => row('gold_fred_nasdaq_index', 'gold', d, 3000 + i, { close: 3000 + i })
  .replace(/\)$/, `, 'https://fred.stlouisfed.org/series/NASDAQQGLDI')`)).join(',\n')};
`;

const REVISIONS_SQL = `
INSERT INTO public.asset_price_revisions_v1
 (instrument, observation_date, original_value, revised_value, first_seen_at, revision_seen_at, source, status)
VALUES
 ('sp500_yahoo_gspc', '${SP500_DATES[1]}', 7100, 7150, '${SP500_DATES[1]}T21:00:00Z',
  '${SP500_DATES[2]}T21:00:00Z', 'yahoo_recheck', 'accepted'),
 ('gold_api_xau_observed_daily', '${GOLDAPI_DATES[0]}', 4050, 4055, '${GOLDAPI_DATES[0]}T14:31:00Z',
  '${GOLDAPI_DATES[1]}T14:31:00Z', 'gold_api_recheck', 'pending review');
`;

const VIEWS = [
  'market_memory_observations_v2',
  'market_memory_instruments_v2',
  'market_memory_returns_v2',
  'market_memory_summary_v2',
];

const DATA_LAYER = resolve(ROOT, 'src/data/liveMarketMemory.ts');
const MIGRATION_SQL = readFileSync(MIGRATION, 'utf8');
const ROLLBACK_SQL = readFileSync(ROLLBACK, 'utf8');

const results = [];
const assert = (name, pass, detail = '') => {
  results.push({ name, status: pass ? 'PASS' : 'FAIL', detail: String(detail ?? '').slice(0, 500) });
  console.log(pass ? 'PASS' : 'FAIL', name, pass ? '' : String(detail).slice(0, 300));
  return pass;
};

async function expectError(name, sql, pattern) {
  let message = '';
  try {
    await exec(sql);
  } catch (error) {
    message = error.message;
    try { await exec('ROLLBACK'); } catch { /* транзакции нет */ }
  }
  return assert(name, pattern.test(message), message || 'ошибка не произошла');
}

let c;
let admin;
let serverVersion = null;
let dbCreatedByThisRun = false;
async function exec(sql, params) {
  return params === undefined ? c.query(sql) : c.query(sql, params);
}

try {
  admin = new pg.Client({ host: HOST, port: PORT, user: USER, database: 'postgres' });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${DB}`);
  dbCreatedByThisRun = true;
  c = new pg.Client({ host: HOST, port: PORT, user: USER, database: DB });
  await c.connect();
  // Реальная версия сервера попадает в отчёт: проверка не выдаёт одну версию за другую.
  serverVersion = (await exec('show server_version')).rows[0].server_version;
  console.log(`PostgreSQL server_version ${serverVersion}`);
  await exec(ROLES_SQL);
  await exec(SCHEMA_SQL);
  await exec(INSTRUMENTS_SQL);
  await exec(OBSERVATIONS_SQL);
  await exec(REVISIONS_SQL);

  // 1. Миграция на чистой базе и идемпотентность.
  await exec(MIGRATION_SQL);
  const created = (await exec(
    `SELECT viewname FROM pg_views WHERE schemaname='public' AND viewname = ANY($1) ORDER BY viewname`,
    [VIEWS],
  )).rows.map((r) => r.viewname);
  assert('миграция создаёт четыре представления контракта', JSON.stringify(created) === JSON.stringify([...VIEWS].sort()), JSON.stringify(created));
  await exec(MIGRATION_SQL);
  const createdAgain = (await exec(
    `SELECT count(*)::int AS n FROM pg_views WHERE schemaname='public' AND viewname = ANY($1)`,
    [VIEWS],
  )).rows[0].n;
  assert('повторное выполнение миграции идемпотентно (ровно четыре представления)', createdAgain === 4, String(createdAgain));

  const beforeCounts = (await exec(
    `SELECT (SELECT count(*)::int FROM public.asset_price_snapshots_v2) AS snapshots,
            (SELECT count(*)::int FROM public.asset_instruments_v2) AS instruments,
            (SELECT count(*)::int FROM public.asset_price_revisions_v1) AS revisions`,
  )).rows[0];

  // 2. Отключённые ряды и ряды без наблюдений наружу не отдаются.
  const exposed = (await exec(
    `SELECT DISTINCT instrument_id FROM public.market_memory_observations_v2 ORDER BY instrument_id`,
  )).rows.map((r) => r.instrument_id);
  assert('отключённый ряд gold_fred_nasdaq_index не отдаётся публично',
    !exposed.includes('gold_fred_nasdaq_index'), JSON.stringify(exposed));
  assert('ряд без датированных наблюдений (sp500_twelve_spy_quote) не отдаётся публично',
    !exposed.includes('sp500_twelve_spy_quote'), JSON.stringify(exposed));
  assert('включённые ряды с историей отдаются (5 инструментов)',
    JSON.stringify(exposed) === JSON.stringify([
      'brent_yahoo_bzf', 'eurusd_ecb_daily', 'gold_api_xau_observed_daily',
      'gold_goldprice_xau_spot_daily', 'sp500_yahoo_gspc',
    ]), JSON.stringify(exposed));

  // 3. Незавершённые сутки и неположительные цены исключены.
  const todayRows = (await exec(
    `SELECT count(*)::int AS n FROM public.market_memory_observations_v2 WHERE observation_date >= (now() at time zone 'utc')::date`,
  )).rows[0].n;
  assert('наблюдение текущих (незавершённых) UTC-суток в архив не попадает', todayRows === 0, String(todayRows));
  const zeroRows = (await exec(
    `SELECT count(*)::int AS n FROM public.market_memory_observations_v2 WHERE price <= 0`,
  )).rows[0].n;
  assert('строка с нулевой ценой в архив не попадает (0 не выдаётся за наблюдение)', zeroRows === 0, String(zeroRows));
  const goldpriceCount = (await exec(
    `SELECT count(*)::int AS n FROM public.market_memory_observations_v2 WHERE instrument_id='gold_goldprice_xau_spot_daily'`,
  )).rows[0].n;
  assert('ряд GoldPrice: 22 завершённых наблюдения (сегодня и ноль отфильтрованы)', goldpriceCount === 22, String(goldpriceCount));

  // 4. NULL не подменяется нулём.
  const nullShape = (await exec(
    `SELECT count(*)::int AS total,
            count(*) filter (where close is null)::int AS close_null,
            count(*) filter (where previous_price is null)::int AS prev_null,
            count(*) filter (where previous_price = 0)::int AS prev_zero,
            count(*) filter (where source_change_pct = 0)::int AS chg_zero
       FROM public.market_memory_observations_v2`,
  )).rows[0];
  assert('отсутствующие close/previous_price/change_pct остаются NULL, а не 0',
    nullShape.total > 0 && nullShape.close_null > 0 && nullShape.prev_null === nullShape.total
      && nullShape.prev_zero === 0 && nullShape.chg_zero === 0,
    JSON.stringify(nullShape));
  const nullMismatch = (await exec(
    `SELECT count(*)::int AS n
       FROM public.market_memory_observations_v2 o
       JOIN public.asset_price_snapshots_v2 s
         ON s.instrument_id = o.instrument_id AND s.observation_date = o.observation_date
      WHERE (o.close IS NULL) <> (s.close IS NULL)
         OR coalesce(o.previous_price, -1) <> coalesce(s.previous_price, -1)
         OR coalesce(o.source_change_pct, -1) <> coalesce(s.change_pct, -1)`,
  )).rows[0].n;
  assert('NULL-ы представления совпадают с исходной таблицей построчно', nullMismatch === 0, String(nullMismatch));

  // 5. Спот, фьючерс, индекс и FX не смешиваются.
  const provenance = (await exec(
    `SELECT o.instrument_id, o.asset_key, o.frontend_asset_id, o.provider, o.instrument_type, o.unit, o.currency,
            i.instrument_type AS registry_type, i.unit AS registry_unit
       FROM public.market_memory_observations_v2 o
       JOIN public.asset_instruments_v2 i ON i.id = o.instrument_id
      GROUP BY 1,2,3,4,5,6,7,8,9 ORDER BY 1`,
  )).rows;
  assert('тип инструмента и единица измерения совпадают с реестром по каждой строке',
    provenance.length === 5 && provenance.every((r) => r.instrument_type === r.registry_type && r.unit === r.registry_unit),
    JSON.stringify(provenance));
  const brent = provenance.find((r) => r.instrument_id === 'brent_yahoo_bzf');
  const goldSpot = provenance.find((r) => r.instrument_id === 'gold_api_xau_observed_daily');
  const spx = provenance.find((r) => r.instrument_id === 'sp500_yahoo_gspc');
  assert('Brent подписан фьючерсом (commodity_future, usd_per_barrel), а не спотом',
    brent?.instrument_type === 'commodity_future' && brent?.unit === 'usd_per_barrel', JSON.stringify(brent));
  assert('золото — спот XAU/USD (commodity_spot, usd_per_troy_ounce)',
    goldSpot?.instrument_type === 'commodity_spot' && goldSpot?.unit === 'usd_per_troy_ounce', JSON.stringify(goldSpot));
  assert('S&P 500 — индекс в пунктах (cash_index, index_points), не цена золота',
    spx?.instrument_type === 'cash_index' && spx?.unit === 'index_points', JSON.stringify(spx));
  assert('EUR/USD отдаётся как USD за 1 EUR (usd_per_eur) и как frontend_asset_id usd-eur',
    provenance.find((r) => r.instrument_id === 'eurusd_ecb_daily')?.unit === 'usd_per_eur'
      && provenance.find((r) => r.instrument_id === 'eurusd_ecb_daily')?.frontend_asset_id === 'usd-eur',
    JSON.stringify(provenance.find((r) => r.instrument_id === 'eurusd_ecb_daily')));
  assert('два золотых ряда разных провайдеров остаются раздельными инструментами',
    provenance.filter((r) => r.asset_key === 'gold').length === 2
      && provenance.filter((r) => r.asset_key === 'gold').map((r) => r.provider).join(',') === 'gold-api,goldprice.dev',
    JSON.stringify(provenance.filter((r) => r.asset_key === 'gold')));

  // 6. Происхождение сохраняется.
  const provenanceNulls = (await exec(
    `SELECT count(*)::int AS total,
            count(*) filter (where provider is null or source_url is null)::int AS missing_source,
            count(*) filter (where retrieved_at is null)::int AS missing_retrieved,
            count(*) filter (where first_retrieved_at is not null)::int AS first_retrieved_present
       FROM public.market_memory_observations_v2`,
  )).rows[0];
  assert('у каждого наблюдения есть provider, source_url и retrieved_at; first_retrieved_at сохранён, где записан',
    provenanceNulls.missing_source === 0 && provenanceNulls.missing_retrieved === 0
      && provenanceNulls.first_retrieved_present > 0,
    JSON.stringify(provenanceNulls));
  const firstRetrievedMismatch = (await exec(
    `SELECT count(*)::int AS n
       FROM public.market_memory_observations_v2 o
       JOIN public.asset_price_snapshots_v2 s
         ON s.instrument_id = o.instrument_id AND s.observation_date = o.observation_date
      WHERE (o.first_retrieved_at IS NULL) <> (s.first_retrieved_at IS NULL)
         OR o.retrieved_at IS DISTINCT FROM s.retrieved_at`,
  )).rows[0].n;
  assert('время получения (retrieved_at/first_retrieved_at) передаётся без искажений',
    firstRetrievedMismatch === 0, String(firstRetrievedMismatch));
  const markers = (await exec(
    `SELECT instrument_id,
            bool_and(not_official_close is true)::bool AS all_not_official,
            bool_and(observed_at is not null)::bool AS all_have_observed_at,
            min(observation_method) AS method
       FROM public.market_memory_observations_v2
      WHERE instrument_id = 'gold_api_xau_observed_daily'
      GROUP BY instrument_id`,
  )).rows[0];
  assert('ряд gold-api: not_official_close=true и observed_at сохранены (не официальный close)',
    markers?.all_not_official === true && markers?.all_have_observed_at === true
      && markers?.method === 'last_received_quote_per_utc_day',
    JSON.stringify(markers));
  const unknownMarker = (await exec(
    `SELECT count(*)::int AS n FROM public.market_memory_observations_v2
      WHERE observation_method IS NULL AND not_official_close IS NULL AND bar_closed IS NULL`,
  )).rows[0].n;
  assert('незаписанные маркеры остаются NULL, а не становятся false/ложью', unknownMarker > 0, String(unknownMarker));
  // Явный false от писателя — это false, а не NULL и не true (вторая ветвь CASE).
  await exec(`UPDATE public.asset_price_snapshots_v2
                 SET raw = '{"method":"daily_bar_close","is_closed":true,"not_official_close":false}'::jsonb
               WHERE instrument_id = 'sp500_yahoo_gspc' AND observation_date = '${SP500_DATES[0]}'`);
  const falseBranch = (await exec(
    `SELECT not_official_close, bar_closed, observation_method
       FROM public.market_memory_observations_v2
      WHERE instrument_id = 'sp500_yahoo_gspc' AND observation_date = '${SP500_DATES[0]}'`,
  )).rows[0];
  assert('CASE-маркеры: явный false остаётся false, is_closed=true читается как true',
    falseBranch?.not_official_close === false && falseBranch?.bar_closed === true
      && falseBranch?.observation_method === 'daily_bar_close',
    JSON.stringify(falseBranch));

  // 7. Исправленные значения присоединены к своей строке.
  const revisions = (await exec(
    `SELECT instrument_id, observation_date::text AS d, revised_value::text AS revised
       FROM public.market_memory_observations_v2
      WHERE revised_value IS NOT NULL ORDER BY 1,2`,
  )).rows;
  assert('исправление присоединено ровно к своей строке (S&P 500 и gold-api)',
    revisions.length === 2
      && revisions.some((r) => r.instrument_id === 'sp500_yahoo_gspc' && r.d === SP500_DATES[1] && Number(r.revised) === 7150)
      && revisions.some((r) => r.instrument_id === 'gold_api_xau_observed_daily' && r.d === GOLDAPI_DATES[0] && Number(r.revised) === 4055),
    JSON.stringify(revisions));
  const revisionLeak = (await exec(
    `SELECT count(*)::int AS n FROM public.market_memory_observations_v2 o
       WHERE o.revised_value IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM public.asset_price_revisions_v1 r
                          WHERE r.instrument = o.instrument_id AND r.observation_date = o.observation_date)`,
  )).rows[0].n;
  assert('исправления не протекают в чужие строки', revisionLeak === 0, String(revisionLeak));

  // 8. Покрытие по инструментам.
  const instruments = (await exec(
    `SELECT instrument_id, observation_count::int AS n, first_observation_date::text AS first_d,
            last_observation_date::text AS last_d, revised_observation_count::int AS revised,
            not_official_close_count::int AS not_official
       FROM public.market_memory_instruments_v2 ORDER BY instrument_id`,
  )).rows;
  const gp = instruments.find((r) => r.instrument_id === 'gold_goldprice_xau_spot_daily');
  assert('покрытие GoldPrice: 22 наблюдения, первая и последняя даты ряда',
    gp?.n === 22 && gp.first_d === GOLDPRICE_DATES[0] && gp.last_d === GOLDPRICE_DATES[21], JSON.stringify(gp));
  const spxRow = instruments.find((r) => r.instrument_id === 'sp500_yahoo_gspc');
  assert('покрытие S&P 500: 5 наблюдений, 1 исправленное значение',
    spxRow?.n === 5 && spxRow.revised === 1, JSON.stringify(spxRow));
  assert('в представлении инструментов нет отключённых и пустых рядов',
    instruments.length === 5 && !instruments.some((r) => r.instrument_id === 'gold_fred_nasdaq_index'),
    JSON.stringify(instruments.map((r) => r.instrument_id)));
  const crossCheck = (await exec(
    `SELECT count(*)::int AS n FROM public.market_memory_instruments_v2 i
      WHERE i.observation_count <> (SELECT count(*) FROM public.market_memory_observations_v2 o
                                      WHERE o.instrument_id = i.instrument_id)`,
  )).rows[0].n;
  assert('observation_count совпадает с фактическим числом наблюдений', crossCheck === 0, String(crossCheck));

  // 9. Расчёт доходности: тип, арифметика, отличимость нуля.
  const returnType = (await exec(
    `SELECT data_type, numeric_precision, numeric_scale FROM information_schema.columns
      WHERE table_schema='public' AND table_name='market_memory_returns_v2' AND column_name='return_pct'`,
  )).rows[0];
  assert('return_pct имеет тип numeric (не integer и не text)', returnType?.data_type === 'numeric', JSON.stringify(returnType));
  const lookbacks = (await exec(
    `SELECT DISTINCT lookback_observations FROM public.market_memory_returns_v2 ORDER BY 1`,
  )).rows.map((r) => r.lookback_observations);
  assert('горизонты расчёта: 1, 5 и 21 наблюдение', JSON.stringify(lookbacks) === '[1,5,21]', JSON.stringify(lookbacks));

  const arithmetic = (await exec(
    `WITH expected AS (
       SELECT o.instrument_id, o.observation_date, 1 AS lb,
              lag(o.price) OVER (PARTITION BY o.instrument_id ORDER BY o.observation_date) AS base_price,
              o.price
         FROM public.market_memory_observations_v2 o)
     SELECT count(*)::int AS mismatches
       FROM public.market_memory_returns_v2 r
       JOIN expected e
         ON e.instrument_id = r.instrument_id AND e.observation_date = r.observation_date AND e.lb = r.lookback_observations
      WHERE r.status = 'computed'
        AND abs(r.return_pct - round(((e.price - e.base_price) / e.base_price) * 100, 6)) > 0.0000001`,
  )).rows[0].mismatches;
  assert('арифметика return_pct совпадает с независимой проверкой (lag по тому же ряду)', arithmetic === 0, String(arithmetic));

  await exec(
    `INSERT INTO public.asset_price_snapshots_v2
       (instrument_id, asset_key, observation_date, snapshot_key, price, close, raw, retrieved_at, first_retrieved_at, source_url)
     VALUES
       ('eurusd_ecb_daily','eurusd','${utcDay(-1)}','eurusd_ecb_daily|${utcDay(-1)}|',1.07,1.07,'{}'::jsonb, now(), now(), 'https://www.ecb.europa.eu/stats/eurofxref/')`,
  );
  const exactZero = (await exec(
    `SELECT r.return_pct::text AS value, r.status
       FROM public.market_memory_returns_v2 r
      WHERE r.instrument_id='eurusd_ecb_daily' AND r.observation_date='${utcDay(-1)}' AND r.lookback_observations=1`,
  )).rows[0];
  assert('реальный 0 % отличим от отсутствия данных: return_pct = 0.000000 при status=computed',
    exactZero?.status === 'computed' && Number(exactZero?.value) === 0, JSON.stringify(exactZero));

  // 10. Недостаточная история → NULL, а не 0.
  const insufficient = (await exec(
    `SELECT count(*)::int AS total,
            count(*) filter (where return_pct is null)::int AS null_pct,
            count(*) filter (where base_observation_date is null)::int AS null_base
       FROM public.market_memory_returns_v2 WHERE status='insufficient_history'`,
  )).rows[0];
  assert('при нехватке истории return_pct и base_observation_date всегда NULL',
    insufficient.total > 0 && insufficient.null_pct === insufficient.total && insufficient.null_base === insufficient.total,
    JSON.stringify(insufficient));
  const noOrphans = (await exec(
    `SELECT count(*)::int AS n FROM public.market_memory_returns_v2
      WHERE (status='computed' AND return_pct IS NULL) OR (status='insufficient_history' AND return_pct IS NOT NULL)`,
  )).rows[0].n;
  assert('status и return_pct согласованы (нет «рассчитано без значения» и наоборот)', noOrphans === 0, String(noOrphans));
  const shortSeries = (await exec(
    `SELECT r.lookback_observations, r.status
       FROM public.market_memory_returns_v2 r
      WHERE r.instrument_id='gold_api_xau_observed_daily'
        AND r.observation_date=(SELECT max(observation_date) FROM public.market_memory_observations_v2
                                 WHERE instrument_id='gold_api_xau_observed_daily')
      ORDER BY 1`,
  )).rows;
  assert('короткий ряд (3 наблюдения): 1 наблюдение — расчёт, 5 и 21 — недостаточно истории',
    shortSeries.length === 3 && shortSeries[0].status === 'computed'
      && shortSeries[1].status === 'insufficient_history' && shortSeries[2].status === 'insufficient_history',
    JSON.stringify(shortSeries));

  // 11. Базовое наблюдение всегда из того же инструмента.
  const mixed = (await exec(
    `SELECT count(*)::int AS n FROM public.market_memory_returns_v2 r
      WHERE r.base_observation_date IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM public.market_memory_observations_v2 o
                         WHERE o.instrument_id = r.instrument_id
                           AND o.observation_date = r.base_observation_date
                           AND o.price = r.base_price)`,
  )).rows[0].n;
  assert('базовое наблюдение всегда принадлежит тому же инструменту (ряды не склеиваются)', mixed === 0, String(mixed));
  const lookbackSpan = (await exec(
    `SELECT count(*)::int AS n FROM public.market_memory_returns_v2 r
      WHERE r.lookback_observations = 5 AND r.status='computed'
        AND (SELECT count(*) FROM public.market_memory_observations_v2 o
              WHERE o.instrument_id = r.instrument_id
                AND o.observation_date > r.base_observation_date
                AND o.observation_date <= r.observation_date) <> 5`,
  )).rows[0].n;
  assert('«5 наблюдений назад» — это ровно 5 строк ряда, а не 5 календарных дней', lookbackSpan === 0, String(lookbackSpan));

  // 12. Защита от дубликатов.
  await expectError(
    'дубликат (instrument_id, observation_date) отклоняется уникальным индексом 23505',
    `INSERT INTO public.asset_price_snapshots_v2
       (instrument_id, asset_key, observation_date, snapshot_key, price, source_url)
     VALUES ('sp500_yahoo_gspc','sp500','${SP500_DATES[0]}','sp500_yahoo_gspc|dup|',7001,'https://finance.yahoo.com/quote/%5EGSPC')`,
    /23505|asset_price_snapshots_v2_daily_unique/,
  );

  // 13. Безопасность.
  const invoker = (await exec(
    `SELECT c.relname, c.reloptions FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND c.relkind='v' AND c.relname = ANY($1)`,
    [VIEWS],
  )).rows;
  assert('все четыре представления выполняются от владельца (security_invoker=false)',
    invoker.length === 4 && invoker.every((r) => (r.reloptions ?? []).includes('security_invoker=false')),
    JSON.stringify(invoker));

  const updatable = (await exec(
    `SELECT c.relname, pg_relation_is_updatable(c.oid::regclass, true) AS updatable
       FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND c.relname = ANY($1)`,
    [VIEWS],
  )).rows;
  assert('представления не обновляемы (pg_relation_is_updatable = 0)',
    updatable.length === 4 && updatable.every((r) => r.updatable === 0), JSON.stringify(updatable));

  const anonRead = await (async () => {
    const out = {};
    for (const view of VIEWS) {
      try {
        await exec('SET ROLE anon');
        await exec(`SELECT count(*) FROM public.${view}`);
        out[view] = 'ok';
      } catch (error) {
        out[view] = error.message;
      } finally {
        try { await exec('RESET ROLE'); } catch { /* роль не была установлена */ }
      }
    }
    return out;
  })();
  assert('anon читает все четыре представления', Object.values(anonRead).every((v) => v === 'ok'), JSON.stringify(anonRead));

  const anonDenied = await (async () => {
    const tables = ['asset_price_snapshots_v2', 'asset_instruments_v2', 'asset_price_revisions_v1'];
    const out = {};
    for (const table of tables) {
      try {
        await exec('SET ROLE anon');
        await exec(`SELECT count(*) FROM public.${table}`);
        out[table] = 'доступ разрешён';
      } catch (error) {
        out[table] = /permission denied|relative permission denied/i.test(error.message) ? 'denied' : error.message;
      } finally {
        try { await exec('RESET ROLE'); } catch { /* роль не была установлена */ }
      }
    }
    return out;
  })();
  assert('anon не читает нижележащие таблицы (RLS + отозванные grants)',
    Object.values(anonDenied).every((v) => v === 'denied'), JSON.stringify(anonDenied));

  const anonWrite = await (async () => {
    const attempts = {
      insert: `INSERT INTO public.market_memory_observations_v2 (instrument_id) VALUES ('x')`,
      update: `UPDATE public.market_memory_observations_v2 SET price = 1`,
      delete: `DELETE FROM public.market_memory_observations_v2`,
      insert_returns: `INSERT INTO public.market_memory_returns_v2 (instrument_id) VALUES ('x')`,
    };
    const out = {};
    for (const [name, sql] of Object.entries(attempts)) {
      try {
        await exec('SET ROLE anon');
        await exec(sql);
        out[name] = 'запись выполнена';
      } catch (error) {
        out[name] = /permission denied|cannot insert into view|cannot update view|cannot delete from view|relative permission denied/i
          .test(error.message) ? 'denied' : error.message;
      } finally {
        try { await exec('RESET ROLE'); } catch { /* роль не была установлена */ }
      }
    }
    return out;
  })();
  assert('публичная запись в архив невозможна (INSERT/UPDATE/DELETE через представления)',
    Object.values(anonWrite).every((v) => v === 'denied'), JSON.stringify(anonWrite));

  const privileges = (await exec(
    `SELECT c.relname,
            has_table_privilege('anon', c.oid, 'SELECT') AS anon_select,
            has_table_privilege('anon', c.oid, 'INSERT') AS anon_insert,
            has_table_privilege('anon', c.oid, 'UPDATE') AS anon_update,
            has_table_privilege('anon', c.oid, 'DELETE') AS anon_delete,
            has_table_privilege('authenticated', c.oid, 'SELECT') AS auth_select,
            has_table_privilege('authenticated', c.oid, 'INSERT') AS auth_insert,
            has_table_privilege('service_role', c.oid, 'SELECT') AS service_select
       FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND c.relname = ANY($1)`,
    [VIEWS],
  )).rows;
  assert('права: SELECT у anon/authenticated/service_role, записи нет',
    privileges.length === 4 && privileges.every((r) => r.anon_select && r.auth_select && r.service_select
      && !r.anon_insert && !r.anon_update && !r.anon_delete && !r.auth_insert),
    JSON.stringify(privileges));

  const leakedColumns = (await exec(
    `SELECT table_name, column_name FROM information_schema.columns
      WHERE table_schema='public' AND table_name = ANY($1)
        AND column_name IN ('raw','raw_meta','notes','internal','prompt_version','score_up','weighted_balance')`,
    [VIEWS],
  )).rows;
  assert('сырые данные и внутренние поля наружу не отдаются (raw/raw_meta/notes отсутствуют)',
    leakedColumns.length === 0, JSON.stringify(leakedColumns));

  const referenced = (await exec(
    `SELECT DISTINCT CASE WHEN c.relkind='v' THEN c.relname ELSE c.relname END AS name
       FROM pg_depend d
       JOIN pg_rewrite rw ON rw.oid = d.objid
       JOIN pg_class c ON c.oid = d.refobjid
       JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname='public'
        AND rw.ev_class IN (SELECT oid FROM pg_class WHERE relname = ANY($1))
        AND d.classid = 'pg_rewrite'::regclass
      ORDER BY 1`,
    [VIEWS],
  )).rows.map((r) => r.name);
  const allowed = new Set([...VIEWS, 'asset_instruments_v2', 'asset_price_snapshots_v2', 'asset_price_revisions_v1']);
  assert('контракт ссылается только на реестр инструментов, снимки и журнал исправлений',
    referenced.length > 0 && referenced.every((name) => allowed.has(name)), JSON.stringify(referenced));

  const functionsAdded = (await exec(
    `SELECT count(*)::int AS n FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname='public' AND p.proname LIKE '%market_memory%'`,
  )).rows[0].n;
  assert('миграция не создаёт функций (нет SECURITY DEFINER и вопросов search_path)', functionsAdded === 0, String(functionsAdded));

  // 14. Сортировка, ограничение выборки и фильтр по инструменту.
  const ordered = (await exec(
    `SELECT observation_date::text AS d FROM public.market_memory_observations_v2
      WHERE instrument_id='gold_goldprice_xau_spot_daily'
      ORDER BY observation_date DESC LIMIT 3`,
  )).rows.map((r) => r.d);
  assert('фильтр по инструменту + сортировка по убыванию даты + limit работают',
    JSON.stringify(ordered) === JSON.stringify([...GOLDPRICE_DATES].reverse().slice(0, 3)), JSON.stringify(ordered));
  const returnsOrdered = (await exec(
    `SELECT lookback_observations FROM public.market_memory_returns_v2
      WHERE instrument_id='gold_goldprice_xau_spot_daily' AND observation_date='${GOLDPRICE_DATES[21]}'
      ORDER BY lookback_observations`,
  )).rows.map((r) => r.lookback_observations);
  assert('фильтр расчётов по инструменту, дате и горизонту работает', JSON.stringify(returnsOrdered) === '[1,5,21]', JSON.stringify(returnsOrdered));

  const summary = (await exec(
    `SELECT observations_total::text AS observations_total,
            instruments_with_history::text AS instruments_with_history,
            first_observation_date::text AS first_observation_date,
            last_observation_date::text AS last_observation_date,
            latest_retrieved_at::text AS latest_retrieved_at,
            archive_utc_date::text AS archive_utc_date,
            archive_generated_at::text AS archive_generated_at
       FROM public.market_memory_summary_v2`,
  )).rows[0];
  assert('сводка архива: 5 инструментов, 38 наблюдений, последняя дата — завершённый день',
    Number(summary.observations_total) === 38 && Number(summary.instruments_with_history) === 5
      && summary.last_observation_date === utcDay(-1)
      && summary.first_observation_date === GOLDPRICE_DATES[0]
      && summary.latest_retrieved_at !== null && summary.archive_generated_at !== null,
    JSON.stringify(summary));

  // 16. Паритет фронтенда и SQL: слой данных запрашивает только существующие колонки.
  const dataLayerSource = readFileSync(DATA_LAYER, 'utf8');
  const columnSets = {
    market_memory_summary_v2: 'SUMMARY_COLUMNS',
    market_memory_instruments_v2: 'INSTRUMENT_COLUMNS',
    market_memory_observations_v2: 'OBSERVATION_COLUMNS',
    market_memory_returns_v2: 'RETURN_COLUMNS',
  };
  const parity = [];
  for (const [view, constant] of Object.entries(columnSets)) {
    const block = dataLayerSource.match(new RegExp(`const ${constant} = \\[([\\s\\S]*?)\\]\\.join\\(', '\\);`))
      ?? dataLayerSource.match(new RegExp(`const ${constant} = '([^']*)';`));
    const requested = (block?.[1] ?? '')
      .split(',')
      .map((name) => name.trim().replace(/^'|'$/g, ''))
      .filter(Boolean);
    const available = (await exec(
      `SELECT column_name FROM information_schema.columns
        WHERE table_schema='public' AND table_name=$1 ORDER BY ordinal_position`,
      [view],
    )).rows.map((r) => r.column_name);
    const missing = requested.filter((name) => !available.includes(name));
    parity.push({ view, requested: requested.length, missing });
    assert(`фронтенд запрашивает только существующие колонки ${view} (${requested.length} полей)`,
      requested.length > 0 && missing.length === 0,
      `нет в представлении: ${missing.join(', ')}`);
  }
  const lookbackBlock = dataLayerSource.match(/export const RETURN_LOOKBACKS = \[([^\]]*)\] as const;/);
  const frontendLookbacks = (lookbackBlock?.[1] ?? '').split(',').map((value) => Number(value.trim())).filter(Number.isFinite);
  const availableLookbacks = (await exec(
    `SELECT DISTINCT lookback_observations FROM public.market_memory_returns_v2 ORDER BY 1`,
  )).rows.map((r) => Number(r.lookback_observations));
  assert('горизонты расчёта фронтенда существуют в представлении доходностей',
    frontendLookbacks.length === 2 && frontendLookbacks.every((lookback) => availableLookbacks.includes(lookback)),
    `фронтенд: ${frontendLookbacks.join(', ')}; представление: ${availableLookbacks.join(', ')}`);
  const instrumentLimit = Number(dataLayerSource.match(/OBSERVATION_ROW_LIMIT = (\d+);/)?.[1]);
  assert('выборка ряда ограничена (защита от роста архива)',
    Number.isFinite(instrumentLimit) && instrumentLimit > 0 && instrumentLimit <= 1000, String(instrumentLimit));

  // 15. Откат и postflight.
  await exec(ROLLBACK_SQL);
  const afterRollback = (await exec(
    `SELECT count(*)::int AS n FROM pg_views WHERE schemaname='public' AND viewname = ANY($1)`,
    [VIEWS],
  )).rows[0].n;
  assert('откат удаляет все четыре представления', afterRollback === 0, String(afterRollback));
  const afterCounts = (await exec(
    `SELECT (SELECT count(*)::int FROM public.asset_price_snapshots_v2) AS snapshots,
            (SELECT count(*)::int FROM public.asset_instruments_v2) AS instruments,
            (SELECT count(*)::int FROM public.asset_price_revisions_v1) AS revisions`,
  )).rows[0];
  assert('откат не удаляет ни одного наблюдения, инструмента и исправления',
    Number(afterCounts.snapshots) === Number(beforeCounts.snapshots) + 1
      && Number(afterCounts.instruments) === Number(beforeCounts.instruments)
      && Number(afterCounts.revisions) === Number(beforeCounts.revisions),
    `${JSON.stringify(beforeCounts)} → ${JSON.stringify(afterCounts)}`);
  await exec(MIGRATION_SQL);
  const restored = (await exec(
    `SELECT count(*)::int AS n FROM pg_views WHERE schemaname='public' AND viewname = ANY($1)`,
    [VIEWS],
  )).rows[0].n;
  assert('postflight: повторное применение миграции после отката возвращает контракт', restored === 4, String(restored));
  const restoredCounts = (await exec(
    `SELECT (SELECT count(*)::int FROM public.market_memory_observations_v2) AS observations,
            (SELECT count(*)::int FROM public.market_memory_instruments_v2) AS instruments,
            (SELECT count(*)::int FROM public.market_memory_returns_v2 WHERE status='computed') AS computed_returns`,
  )).rows[0];
  assert('postflight: данные и расчёты на месте после отката и повторного применения',
    Number(restoredCounts.observations) === 38 && Number(restoredCounts.instruments) === 5
      && Number(restoredCounts.computed_returns) > 0,
    JSON.stringify(restoredCounts));
} catch (error) {
  assert('выполнение раннера без непредвиденных ошибок', false, error.message);
} finally {
  try { await c?.end(); } catch { /* уже закрыт */ }
  if (admin && dbCreatedByThisRun) {
    // Удаляем только базу, созданную этим запуском.
    try { await admin.query(`DROP DATABASE ${DB}`); } catch { /* уже удалена */ }
    try { await admin.end(); } catch { /* уже закрыт */ }
  }
}

const pass = results.filter((r) => r.status === 'PASS').length;
console.log(`PG_MARKET_MEMORY_V2_CHECKS postgres ${serverVersion} total ${results.length} pass ${pass} fail ${results.length - pass}`);
mkdirSync(dirname(RESULTS_PATH), { recursive: true });
writeFileSync(
  RESULTS_PATH,
  JSON.stringify({
    ran_at: new Date().toISOString(),
    server_version: serverVersion ?? null,
    environment: process.env.PG_VERSION_NOTE || 'local isolated',
    total: results.length,
    pass,
    fail: results.length - pass,
    results,
  }, null, 2),
);
process.exit(pass === results.length ? 0 : 1);
