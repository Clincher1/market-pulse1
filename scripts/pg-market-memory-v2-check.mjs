// Изолированная проверка PostgreSQL контракта market_memory_public_v2
// (supabase/migrations/20261209090000_market_memory_public_v2.sql).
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
//   2a. allowlist связывает инструмент, провайдера и источник реестра двумя
//       составными ключами; ecb не открывает ряд Kraken, источник без строки
//       отображения не проходит, переименование провайдера не расходится молча;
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
const MIGRATION = resolve(ROOT, 'supabase/migrations/20261209090000_market_memory_public_v2.sql');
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
 ('eurusd_ecb_daily', 'eurusd', 'ECB', 'USD',
  'EUR/USD ECB daily reference', 'fx_reference', 'USD', 'usd_per_eur', 'daily', true, true,
  'Источник со статусом pass — единственный ряд, проходящий правило публикации'),
 ('eurusd_bis_reference', 'eurusd', 'BIS', 'USD',
  'BIS reference rate (вспомогательный ряд)', 'fx_reference', 'USD', 'usd_per_eur', 'daily', false, true,
  'Источник pass, ряд в allowlist, но не primary — публиковать нельзя'),
 ('brent_spot_eia_daily', 'Brent', 'EIA', 'RBRTE',
  'Brent Europe spot (EIA spot)', 'commodity_spot', 'USD', 'usd_per_barrel', 'daily', true, true,
  'Источник warning: письменного разрешения нет — в публичный архив не идёт'),
 ('btc_fred_coinbase', 'btc', 'FRED/Coinbase', 'CBBTCUSD',
  'Bitcoin Coinbase daily (FRED CBBTCUSD)', 'crypto_reference', 'USD', 'usd_per_btc', 'daily', false, true,
  'Только для сверки рядов — внутренний ряд, публиковать нельзя'),
 ('btc_kraken_xbtusd_daily', 'btc', 'Kraken', 'XBTUSD',
  'Bitcoin / USD Kraken daily candles', 'crypto_spot', 'USD', 'usd_per_btc', 'daily', false, true,
  'Источник warning: разрешение запрошено письмом, ответа нет'),
 ('gold_fred_nasdaq_index', 'gold', 'FRED/Nasdaq', 'NASDAQQGLDI',
  'Nasdaq Global Gold Index (FRED NASDAQQGLDI)', 'price_index', NULL,
  'index_points_not_usd_per_ounce', 'daily', false, false,
  'Выключен 11.11.2026: уровень индекса, а не цена спота'),
 ('gold_goldprice_xau_spot_daily', 'gold', 'goldprice.dev', 'XAU-USD-SPOT',
  'Gold spot XAU/USD: GoldPrice.dev spot, 15-minute delayed', 'commodity_spot', 'USD',
  'usd_per_troy_ounce', 'daily', false, true,
  'Источник warning и только внутридневные снимки — датированных наблюдений нет');
`;

const DAY = 86_400_000;
const utcDay = (offsetFromToday) => new Date(Date.now() + offsetFromToday * DAY).toISOString().slice(0, 10);
// 22 завершённых дня разрешённого ряда — столько нужно, чтобы проверить горизонт 21.
const ECB_DATES = Array.from({ length: 22 }, (_, i) => utcDay(-23 + i));
const EIA_DATES = Array.from({ length: 5 }, (_, i) => utcDay(-6 + i));
const BIS_DATES = Array.from({ length: 2 }, (_, i) => utcDay(-3 + i));
const FRED_BTC_DATES = Array.from({ length: 3 }, (_, i) => utcDay(-4 + i));
const GOLD_INDEX_DATES = Array.from({ length: 3 }, (_, i) => utcDay(-4 + i));

function row(instrumentId, assetKey, date, price, extra = {}) {
  const parts = [
    `'${instrumentId}'`, `'${assetKey}'`, date === null ? 'NULL' : `'${date}'`,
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

// Разрешённый ряд: 22 завершённых наблюдения с записанными маркерами и датой наблюдения.
const ECB_ROWS = ECB_DATES.map((d, i) => row('eurusd_ecb_daily', 'eurusd', d, 1.09 - i * 0.005, {
  // Часть строк — без close и без записанных маркеров: NULL должен остаться NULL.
  ...(i % 4 === 3 ? {} : { close: 1.09 - i * 0.005 }),
  ...(i % 5 === 4 ? {} : { raw: { method: 'ecb_daily_reference', not_official_close: false, is_closed: true } }),
  priceTimestamp: `${d}T14:15:00Z`,
  retrievedAt: `${d}T14:20:00Z`,
  firstRetrievedAt: `${d}T14:20:00Z`,
}).replace(/\)$/, `, 'https://www.ecb.europa.eu/stats/eurofxref/')`));

const OBSERVATIONS_SQL = `
INSERT INTO public.asset_price_snapshots_v2
 (instrument_id, asset_key, observation_date, price_timestamp, snapshot_key, price, close, raw,
  retrieved_at, first_retrieved_at, source_url) VALUES
${ECB_ROWS.join(',\n')},
${EIA_DATES.map((d, i) => row('brent_spot_eia_daily', 'Brent', d, 64 + i, {
  close: 64 + i,
  raw: { method: 'eia_spot', not_official_close: true },
  retrievedAt: `${d}T20:00:00Z`,
}).replace(/\)$/, `, 'https://www.eia.gov/dnav/pet/hist/RBRTEd.htm')`)).join(',\n')},
${BIS_DATES.map((d, i) => row('eurusd_bis_reference', 'eurusd', d, 1.08 - i * 0.01, { close: 1.08 - i * 0.01 })
  .replace(/\)$/, `, 'https://www.bis.org/statistics/')`)).join(',\n')},
${FRED_BTC_DATES.map((d, i) => row('btc_fred_coinbase', 'btc', d, 90000 + i * 500, { close: 90000 + i * 500 })
  .replace(/\)$/, `, 'https://fred.stlouisfed.org/series/CBBTCUSD')`)).join(',\n')},
${GOLD_INDEX_DATES.map((d, i) => row('gold_fred_nasdaq_index', 'gold', d, 3000 + i, { close: 3000 + i })
  .replace(/\)$/, `, 'https://fred.stlouisfed.org/series/NASDAQQGLDI')`)).join(',\n')},
${row('eurusd_ecb_daily', 'eurusd', utcDay(0), 1.11, { close: 1.11 })
  .replace(/\)$/, `, 'https://www.ecb.europa.eu/stats/eurofxref/')`)},
${row('eurusd_ecb_daily', 'eurusd', utcDay(-30), 0, { close: 0 })
  .replace(/\)$/, `, 'https://www.ecb.europa.eu/stats/eurofxref/')`)},
${row('gold_goldprice_xau_spot_daily', 'gold', null, 4100, {
  priceTimestamp: `${utcDay(-1)}T12:00:00Z`, close: 4100,
}).replace(/\)$/, `, 'https://api.goldprice.dev/v1/bars')`)};
`;

const REVISIONS_SQL = `
INSERT INTO public.asset_price_revisions_v1
 (instrument, observation_date, original_value, revised_value, first_seen_at, revision_seen_at, source, status)
VALUES
 ('eurusd_ecb_daily', '${ECB_DATES[1]}', ${(1.09 - 0.005).toFixed(3)}, ${(1.09 - 0.005 + 0.002).toFixed(3)},
  '${ECB_DATES[1]}T14:20:00Z', '${ECB_DATES[2]}T14:20:00Z', 'ecb_revision', 'accepted'),
 ('eurusd_bis_reference', '${BIS_DATES[0]}', 1.08, 1.081,
  '${BIS_DATES[0]}T14:20:00Z', '${BIS_DATES[1]}T14:20:00Z', 'bis_recheck', 'pending review');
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
  // Allowlist из миграции содержит ровно один ряд Production (ECB). Для проверки
  // правила «allowlist есть, но ряд не primary» добавляем тестовую строку BIS —
  // она живёт только в этой одноразовой базе и удаляется вместе с ней.
  // Строка BIS требует ещё и отображения источник → провайдер: без него
  // составной ключ (source_id, provider) не пропустит вставку, и это правильно —
  // расширить allowlist одной строкой нельзя.
  await exec(`INSERT INTO public.market_memory_public_source_providers_v1 (source_id, provider, note)
              VALUES ('bis', 'BIS', 'тест: отображение для строки без is_primary')
              ON CONFLICT (source_id) DO NOTHING`);
  await exec(`INSERT INTO public.market_memory_public_sources_v1
                (instrument_id, source_id, provider, registry_status, approved_on, basis)
              VALUES ('eurusd_bis_reference','bis','BIS','pass',date '2026-12-08','тест: allowlist есть, ряд не primary')
              ON CONFLICT (instrument_id) DO NOTHING`);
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
  assert('отключённый ряд (FRED/Nasdaq, enabled=false) не отдаётся публично',
    !exposed.includes('gold_fred_nasdaq_index'), JSON.stringify(exposed));
  assert('ряд без датированных наблюдений (goldprice.dev, только внутридневные снимки) не отдаётся',
    !exposed.includes('gold_goldprice_xau_spot_daily'), JSON.stringify(exposed));
  assert('ряд со статусом warning (EIA) не отдаётся, хотя enabled и is_primary',
    !exposed.includes('brent_spot_eia_daily'), JSON.stringify(exposed));
  assert('ряд со статусом warning (Kraken) не отдаётся публично',
    !exposed.includes('btc_kraken_xbtusd_daily'), JSON.stringify(exposed));
  assert('внутренний сверочный ряд (FRED/Coinbase) не отдаётся публично',
    !exposed.includes('btc_fred_coinbase'), JSON.stringify(exposed));
  assert('ряд в allowlist, но не is_primary (BIS), не отдаётся публично',
    !exposed.includes('eurusd_bis_reference'), JSON.stringify(exposed));
  assert('публичный архив: ровно один ряд — подтверждённый первичный (ECB)',
    JSON.stringify(exposed) === JSON.stringify(['eurusd_ecb_daily']), JSON.stringify(exposed));

  // 2a. Allowlist — единственный вход в публичный архив.
  const seedRows = (await exec(
    `SELECT instrument_id, source_id, provider, registry_status::text FROM public.market_memory_public_sources_v1 ORDER BY 1`,
  )).rows;
  assert('allowlist из миграции содержит подтверждённый ряд ECB и тестовую строку BIS',
    seedRows.length === 2
      && seedRows.some((r) => r.instrument_id === 'eurusd_ecb_daily' && r.source_id === 'ecb'
        && r.provider === 'ECB' && r.registry_status === 'pass')
      && seedRows.some((r) => r.instrument_id === 'eurusd_bis_reference'),
    JSON.stringify(seedRows));

  // 2b. Связь «инструмент ↔ провайдер ↔ источник реестра» замкнута в схеме.
  const pairShape = (await exec(
    `SELECT allowed.provider AS allowed_provider,
            i.provider AS instrument_provider,
            mapped.provider AS mapped_provider
       FROM public.market_memory_public_sources_v1 allowed
       JOIN public.asset_instruments_v2 i ON i.id = allowed.instrument_id
       LEFT JOIN public.market_memory_public_source_providers_v1 mapped
              ON mapped.source_id = allowed.source_id
      WHERE allowed.instrument_id = 'eurusd_ecb_daily'`,
  )).rows[0];
  assert('строка allowlist несёт провайдера, совпадающего и с инструментом, и с отображением источника',
    pairShape && pairShape.allowed_provider === 'ECB' && pairShape.instrument_provider === 'ECB'
      && pairShape.mapped_provider === 'ECB',
    JSON.stringify(pairShape));

  const keyConstraints = (await exec(
    `SELECT conname FROM pg_constraint
      WHERE conrelid = 'public.market_memory_public_sources_v1'::regclass
        AND conname IN ('market_memory_public_sources_v1_instrument_provider_fkey',
                        'market_memory_public_sources_v1_source_provider_fkey')
      ORDER BY conname`,
  )).rows.map((r) => r.conname);
  assert('схема держит два составных ключа: инструмент↔провайдер и источник↔провайдер',
    keyConstraints.length === 2, JSON.stringify(keyConstraints));

  // Чтобы проверялся именно CHECK по статусу, а не внешний ключ, пара
  // «инструмент ↔ провайдер ↔ источник» здесь корректна: это отдельная проба
  // с провайдером ECB, которая в архив не попадает (is_primary = false).
  await exec(`INSERT INTO public.asset_instruments_v2
                (id, asset_key, provider, provider_symbol, display_name, instrument_type,
                 currency, unit, frequency, is_primary, enabled)
              VALUES ('eurusd_ecb_status_probe','eurusd','ECB','USD','проба CHECK по статусу',
                      'fx_reference','USD','usd_per_eur','daily',false,true)
              ON CONFLICT (id) DO NOTHING`);
  await expectError(
    'allowlist не принимает статус источника ниже pass (warning отклоняется ограничением)',
    `INSERT INTO public.market_memory_public_sources_v1
       (instrument_id, source_id, provider, registry_status, approved_on, basis)
     VALUES ('eurusd_ecb_status_probe','ecb','ECB','warning',date '2026-12-08','попытка опубликовать warning')`,
    /market_memory_public_sources_v1_status_check|violates check constraint/i,
  );
  // Проба удаляется сразу: проверка ниже сверяет, что откат не потерял ни одного
  // инструмента, и лишняя строка исказила бы счёт.
  await exec(`DELETE FROM public.asset_instruments_v2 WHERE id = 'eurusd_ecb_status_probe'`);

  // 2c. Негативные сценарии связи «инструмент ↔ источник»: разрешённый source_id
  // не открывает чужой ряд, а расхождение подписи провайдера не проходит молча.
  await expectError(
    'разрешённый source_id = ecb не открывает инструмент другого провайдера (Kraken)',
    `INSERT INTO public.market_memory_public_sources_v1
       (instrument_id, source_id, provider, registry_status, approved_on, basis)
     VALUES ('btc_kraken_xbtusd_daily','ecb','ECB','pass',date '2026-12-08','попытка: ecb на ряд Kraken')`,
    /instrument_provider_fkey/i,
  );

  await expectError(
    'источник ecb нельзя связать с провайдером Kraken (отображение source_id → provider)',
    `INSERT INTO public.market_memory_public_sources_v1
       (instrument_id, source_id, provider, registry_status, approved_on, basis)
     VALUES ('btc_kraken_xbtusd_daily','ecb','Kraken','pass',date '2026-12-08','попытка: ecb с подписью Kraken')`,
    /source_provider_fkey/i,
  );

  await expectError(
    'новый источник без строки отображения не проходит в allowlist даже при статусе pass',
    `INSERT INTO public.market_memory_public_sources_v1
       (instrument_id, source_id, provider, registry_status, approved_on, basis)
     VALUES ('btc_kraken_xbtusd_daily','kraken','Kraken','pass',date '2026-12-08','попытка: kraken без отображения')`,
    /source_provider_fkey/i,
  );

  await expectError(
    'переименование провайдера инструмента не может разойтись с allowlist молча',
    `UPDATE public.asset_instruments_v2 SET provider = 'Kraken' WHERE id = 'eurusd_ecb_daily'`,
    /source_provider_fkey|instrument_provider_fkey/i,
  );
  const providerUnchanged = (await exec(
    `SELECT provider FROM public.asset_instruments_v2 WHERE id = 'eurusd_ecb_daily'`,
  )).rows[0].provider;
  assert('после отклонённых попыток провайдер ряда и allowlist остались прежними',
    providerUnchanged === 'ECB', providerUnchanged);

  const anonReadOf = async (table) => {
    try {
      await exec('SET ROLE anon');
      await exec(`SELECT count(*) FROM public.${table}`);
      return 'доступ разрешён';
    } catch (error) {
      return /permission denied|relative permission denied/i.test(error.message) ? 'denied' : error.message;
    } finally {
      try { await exec('RESET ROLE'); } catch { /* роль не была установлена */ }
    }
  };
  const anonAllowlist = await anonReadOf('market_memory_public_sources_v1');
  assert('anon не читает allowlist (список разрешённых рядов — не публичные данные)', anonAllowlist === 'denied', anonAllowlist);
  const anonMapping = await anonReadOf('market_memory_public_source_providers_v1');
  assert('anon не читает отображение источник → провайдер', anonMapping === 'denied', anonMapping);

  await exec(`DELETE FROM public.market_memory_public_sources_v1 WHERE instrument_id = 'eurusd_ecb_daily'`);
  const afterRemoval = (await exec(
    `SELECT count(*)::int AS n FROM public.market_memory_observations_v2`,
  )).rows[0].n;
  assert('удаление строки allowlist немедленно убирает ряд из всех представлений', afterRemoval === 0, String(afterRemoval));

  await exec(`INSERT INTO public.market_memory_public_sources_v1
                (instrument_id, source_id, provider, registry_status, approved_on, basis)
              VALUES ('eurusd_ecb_daily','ecb','ECB','pass',date '2026-12-08','восстановлено в ходе проверки')`);
  const afterRestore = (await exec(
    `SELECT count(*)::int AS n FROM public.market_memory_observations_v2 WHERE instrument_id='eurusd_ecb_daily'`,
  )).rows[0].n;
  assert('возврат строки allowlist возвращает ряд', afterRestore === 22, String(afterRestore));

  // Разрешение, выданное владельцем, работает для ряда, который раньше был закрыт,
  // и markers такого ряда становятся видимыми; отзыв возвращает всё назад.
  // Выдача разрешения — две записи, а не одна: отображение источник → провайдер
  // и строка allowlist. Одной строки схема не примет.
  await expectError(
    'выдача разрешения одной строкой allowlist невозможна: нужна строка отображения',
    `INSERT INTO public.market_memory_public_sources_v1
       (instrument_id, source_id, provider, registry_status, approved_on, basis)
     VALUES ('brent_spot_eia_daily','eia','EIA','pass',date '2026-12-08','проверка: без отображения')`,
    /source_provider_fkey/i,
  );
  await exec(`INSERT INTO public.market_memory_public_source_providers_v1 (source_id, provider, note)
              VALUES ('eia', 'EIA', 'проверка: отображение для выдачи разрешения')
              ON CONFLICT (source_id) DO NOTHING`);
  await exec(`INSERT INTO public.market_memory_public_sources_v1
                (instrument_id, source_id, provider, registry_status, approved_on, basis)
              VALUES ('brent_spot_eia_daily','eia','EIA','pass',date '2026-12-08','проверка: разрешение выдано')`);
  const approvedEia = (await exec(
    `SELECT count(*)::int AS n, bool_and(not_official_close IS TRUE)::bool AS markers
       FROM public.market_memory_observations_v2 WHERE instrument_id='brent_spot_eia_daily'`,
  )).rows[0];
  assert('после выдачи разрешения primary-ряд EIA публикуется вместе со своими маркерами',
    approvedEia.n === 5 && approvedEia.markers === true, JSON.stringify(approvedEia));
  await exec(`DELETE FROM public.market_memory_public_sources_v1 WHERE instrument_id = 'brent_spot_eia_daily'`);
  const revokedEia = (await exec(
    `SELECT count(*)::int AS n FROM public.market_memory_observations_v2 WHERE instrument_id='brent_spot_eia_daily'`,
  )).rows[0].n;
  assert('отзыв разрешения убирает ряд и его маркеры из архива', revokedEia === 0, String(revokedEia));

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
    `SELECT count(*)::int AS n FROM public.market_memory_observations_v2 WHERE instrument_id='eurusd_ecb_daily'`,
  )).rows[0].n;
  assert('разрешённый ряд: 22 завершённых наблюдения (сегодняшние сутки и нулевая цена отфильтрованы)',
    goldpriceCount === 22, String(goldpriceCount));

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
    `SELECT o.instrument_id, o.asset_key, o.provider, o.instrument_type, o.unit, o.currency,
            i.instrument_type AS registry_type, i.unit AS registry_unit
       FROM public.market_memory_observations_v2 o
       JOIN public.asset_instruments_v2 i ON i.id = o.instrument_id
      GROUP BY 1,2,3,4,5,6,7,8 ORDER BY 1`,
  )).rows;
  assert('тип инструмента и единица измерения совпадают с реестром по каждой строке',
    provenance.length === 1 && provenance.every((r) => r.instrument_type === r.registry_type && r.unit === r.registry_unit),
    JSON.stringify(provenance));
  const ecb = provenance[0];
  assert('ряд FX подписан справочным курсом (fx_reference) и единицей usd_per_eur',
    ecb?.instrument_type === 'fx_reference' && ecb?.unit === 'usd_per_eur', JSON.stringify(ecb));
  // Направление пары: в контракте нет поля, которое можно прочитать как обратную пару.
  const usdEurColumns = (await exec(
    `SELECT column_name FROM information_schema.columns
      WHERE table_schema='public' AND table_name = ANY($1) AND column_name = 'frontend_asset_id'`,
    [VIEWS],
  )).rows;
  assert('в контракте нет frontend_asset_id: направление задаёт только unit', usdEurColumns.length === 0, JSON.stringify(usdEurColumns));
  const ecbPrices = (await exec(
    `SELECT min(price)::text AS lo, max(price)::text AS hi FROM public.market_memory_observations_v2
      WHERE instrument_id='eurusd_ecb_daily' AND observation_date < '${ECB_DATES[5]}'`,
  )).rows[0];
  assert('значение FX — USD за 1 EUR (около 1.09), а не обратная пара (около 0.9)',
    Number(ecbPrices.hi) > 1 && Number(ecbPrices.hi) < 2 && Number(ecbPrices.lo) > 1,
    JSON.stringify(ecbPrices));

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
      WHERE instrument_id = 'eurusd_ecb_daily'
      GROUP BY instrument_id`,
  )).rows[0];
  assert('ряд ECB: записанные маркеры читаются как есть, observed_at сохранён',
    markers?.all_have_observed_at === true && markers?.method === 'ecb_daily_reference',
    JSON.stringify(markers));
  const leakedMarker = (await exec(
    `SELECT count(*)::int AS n FROM public.market_memory_observations_v2 WHERE not_official_close IS TRUE`,
  )).rows[0].n;
  assert('маркеры неразрешённого ряда (EIA, not_official_close=true) наружу не протекают', leakedMarker === 0, String(leakedMarker));
  const unknownMarker = (await exec(
    `SELECT count(*)::int AS n FROM public.market_memory_observations_v2
      WHERE observation_method IS NULL AND not_official_close IS NULL AND bar_closed IS NULL`,
  )).rows[0].n;
  assert('незаписанные маркеры остаются NULL, а не становятся false/ложью', unknownMarker > 0, String(unknownMarker));
  // Вторая ветвь CASE: false остаётся false, is_closed читается как bool, чужая строка не меняется.
  const falseBranch = (await exec(
    `SELECT not_official_close, bar_closed, observation_method
       FROM public.market_memory_observations_v2
      WHERE instrument_id = 'eurusd_ecb_daily' AND observation_date = '${ECB_DATES[0]}'`,
  )).rows[0];
  assert('CASE-маркеры: явный false остаётся false, is_closed=true читается как true',
    falseBranch?.not_official_close === false && falseBranch?.bar_closed === true
      && falseBranch?.observation_method === 'ecb_daily_reference',
    JSON.stringify(falseBranch));

  // 7. Исправленные значения присоединены к своей строке.
  const revisions = (await exec(
    `SELECT instrument_id, observation_date::text AS d, revised_value::text AS revised
       FROM public.market_memory_observations_v2
      WHERE revised_value IS NOT NULL ORDER BY 1,2`,
  )).rows;
  assert('исправление присоединено к своей строке, правка внутреннего ряда наружу не выходит',
    revisions.length === 1
      && revisions[0].instrument_id === 'eurusd_ecb_daily'
      && revisions[0].d === ECB_DATES[1]
      && Math.abs(Number(revisions[0].revised) - (1.09 - 0.005 + 0.002)) < 0.0000001,
    JSON.stringify(revisions));
  const revisionLeak = (await exec(
    `SELECT count(*)::int AS n FROM public.market_memory_observations_v2 o
       WHERE o.revised_value IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM public.asset_price_revisions_v1 r
                          WHERE r.instrument = o.instrument_id AND r.observation_date = o.observation_date)`,
  )).rows[0].n;
  assert('исправления не протекают в чужие строки', revisionLeak === 0, String(revisionLeak));

  // 7a. Публикуется только проверенная ревизия. Проверка идёт в транзакции,
  // которая откатывается: таблица ревизий append-only, и добавленные ниже
  // строки не должны пережить проверку (счётчики сверяются после отката).
  const ecbPrice = (index) => (1.09 - index * 0.005).toFixed(3);
  const revisionRow = (date, revisionSeenAt, revised, source, status) =>
    `('eurusd_ecb_daily', '${date}', ${ecbPrice(ECB_DATES.indexOf(date))}, ${revised},`
    + ` '${date}T14:20:00Z', '${revisionSeenAt}', '${source}', '${status}')`;
  await exec('BEGIN');
  try {
    // «Ожидает проверки» пришла позже принятой — наружу обязан выйти accepted.
    await exec(`INSERT INTO public.asset_price_revisions_v1
                  (instrument, observation_date, original_value, revised_value,
                   first_seen_at, revision_seen_at, source, status)
                VALUES ${revisionRow(ECB_DATES[1], `${ECB_DATES[21]}T23:59:00Z`,
                   (1.09 - 0.005 + 0.004).toFixed(3), 'ecb_revision_pending', 'pending review')}`);
    // Дата, у которой есть только «ожидающая проверку» ревизия.
    await exec(`INSERT INTO public.asset_price_revisions_v1
                  (instrument, observation_date, original_value, revised_value,
                   first_seen_at, revision_seen_at, source, status)
                VALUES ${revisionRow(ECB_DATES[5], `${ECB_DATES[21]}T23:58:00Z`,
                   (1.09 - 0.025 + 0.003).toFixed(3), 'ecb_revision_pending', 'pending review')}`);

    const pendingSee = (await exec(
      `SELECT observation_date::text AS d, revised_value::text AS revised,
              revision_seen_at = '${ECB_DATES[2]}T14:20:00Z'::timestamptz AS seen_is_accepted,
              revision_seen_at IS NULL AS seen_is_null
         FROM public.market_memory_observations_v2
        WHERE observation_date IN ('${ECB_DATES[1]}', '${ECB_DATES[5]}')
        ORDER BY 1`,
    )).rows;
    const acceptedDay = pendingSee.find((r) => r.d === ECB_DATES[1]);
    const pendingOnlyDay = pendingSee.find((r) => r.d === ECB_DATES[5]);
    assert('ревизия «pending review» не публикуется: побеждает более ранняя accepted',
      acceptedDay
        && Math.abs(Number(acceptedDay.revised) - (1.09 - 0.005 + 0.002)) < 0.0000001
        && acceptedDay.seen_is_accepted === true,
      JSON.stringify(pendingSee));
    assert('если допустимой ревизии нет, публикуется NULL, а не «ожидающее» значение',
      pendingOnlyDay && pendingOnlyDay.revised === null && pendingOnlyDay.seen_is_null === true,
      JSON.stringify(pendingOnlyDay));

    // 'rejected' и неизвестный статус контракт не знает; проверяем белый список
    // при ослабленном ограничении таблицы — так видно, что защита не в CHECK.
    await exec('ALTER TABLE public.asset_price_revisions_v1 DROP CONSTRAINT asset_price_revisions_v1_status_check');
    await exec(`INSERT INTO public.asset_price_revisions_v1
                  (instrument, observation_date, original_value, revised_value,
                   first_seen_at, revision_seen_at, source, status)
                VALUES ${revisionRow(ECB_DATES[7], `${ECB_DATES[21]}T23:57:00Z`,
                   (1.09 - 0.035 + 0.004).toFixed(3), 'ecb_revision_rejected', 'rejected')},
                       ${revisionRow(ECB_DATES[7], `${ECB_DATES[21]}T23:56:00Z`,
                   (1.09 - 0.035 + 0.006).toFixed(3), 'ecb_revision_unknown', 'superseded')}`);
    const rejectedDay = (await exec(
      `SELECT revised_value::text AS revised, revision_seen_at::text AS seen
         FROM public.market_memory_observations_v2 WHERE observation_date = '${ECB_DATES[7]}'`,
    )).rows[0];
    assert('ревизии «rejected» и неизвестного статуса не публикуются (белый список, а не чёрный)',
      rejectedDay && rejectedDay.revised === null && rejectedDay.seen === null,
      JSON.stringify(rejectedDay));
    const acceptedStillWins = (await exec(
      `SELECT revised_value::text AS revised FROM public.market_memory_observations_v2
        WHERE observation_date = '${ECB_DATES[1]}'`,
    )).rows[0];
    assert('поздние ревизии с недопустимым статусом не вытесняют опубликованную accepted',
      acceptedStillWins && Math.abs(Number(acceptedStillWins.revised) - (1.09 - 0.005 + 0.002)) < 0.0000001,
      JSON.stringify(acceptedStillWins));
  } finally {
    await exec('ROLLBACK');
  }
  const revisionsAfterRollback = (await exec(
    `SELECT count(*)::int AS n FROM public.asset_price_revisions_v1`,
  )).rows[0].n;
  assert('проверка статусов ревизий не оставила следов в таблице (append-only не нарушен)',
    revisionsAfterRollback === 2, String(revisionsAfterRollback));

  // 8. Покрытие по инструментам.
  const instruments = (await exec(
    `SELECT instrument_id, observation_count::int AS n, first_observation_date::text AS first_d,
            last_observation_date::text AS last_d, revised_observation_count::int AS revised,
            not_official_close_count::int AS not_official
       FROM public.market_memory_instruments_v2 ORDER BY instrument_id`,
  )).rows;
  const gp = instruments.find((r) => r.instrument_id === 'eurusd_ecb_daily');
  assert('покрытие разрешённого ряда: 22 наблюдения, первая и последняя даты, 1 исправление',
    gp?.n === 22 && gp.first_d === ECB_DATES[0] && gp.last_d === ECB_DATES[21] && gp.revised === 1,
    JSON.stringify(gp));
  assert('в представлении инструментов только разрешённые ряды — ни отключённых, ни сверочных',
    instruments.length === 1 && !instruments.some((r) => r.instrument_id === 'gold_fred_nasdaq_index')
      && !instruments.some((r) => r.instrument_id === 'btc_fred_coinbase'),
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

  // Цена равна предыдущему наблюдению → доходность ровно 0 %, а не «нет данных».
  const prevPrice = (await exec(
    `SELECT price::text AS p FROM public.market_memory_observations_v2
      WHERE instrument_id='eurusd_ecb_daily' ORDER BY observation_date DESC LIMIT 1`,
  )).rows[0].p;
  await exec(
    `INSERT INTO public.asset_price_snapshots_v2
       (instrument_id, asset_key, observation_date, snapshot_key, price, close, raw, retrieved_at, first_retrieved_at, source_url)
     VALUES
       ('eurusd_ecb_daily','eurusd','${utcDay(-1)}','eurusd_ecb_daily|${utcDay(-1)}|',${prevPrice},${prevPrice},'{}'::jsonb, now(), now(), 'https://www.ecb.europa.eu/stats/eurofxref/')`,
  );
  const exactZero = (await exec(
    `SELECT r.return_pct::text AS value, r.status
       FROM public.market_memory_returns_v2 r
      WHERE r.instrument_id='eurusd_ecb_daily' AND r.observation_date='${utcDay(-1)}' AND r.lookback_observations=1`,
  )).rows[0];
  assert('реальный 0 % отличим от отсутствия данных: return_pct = 0.000000 при status=computed',
    exactZero?.status === 'computed' && Number(exactZero?.value) === 0, JSON.stringify(exactZero));
  // Строка добавлена только для этой проверки: убираем, чтобы не менять ожидаемые счётчики.
  await exec(`DELETE FROM public.asset_price_snapshots_v2
               WHERE instrument_id='eurusd_ecb_daily' AND observation_date='${utcDay(-1)}'`);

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
      WHERE r.instrument_id='eurusd_ecb_daily'
        AND r.observation_date=(SELECT min(observation_date) FROM public.market_memory_observations_v2
                                 WHERE instrument_id='eurusd_ecb_daily')
      ORDER BY 1`,
  )).rows;
  assert('первое наблюдение ряда: 1, 5 и 21 — недостаточно истории',
    shortSeries.length === 3 && shortSeries.every((row) => row.status === 'insufficient_history'),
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
     VALUES ('eurusd_ecb_daily','eurusd','${ECB_DATES[0]}','eurusd_ecb_daily|dup|',1.09,'https://www.ecb.europa.eu/stats/eurofxref/')`,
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
  const allowed = new Set([...VIEWS, 'asset_instruments_v2', 'asset_price_snapshots_v2', 'asset_price_revisions_v1',
    'market_memory_public_sources_v1']);
  assert('контракт ссылается только на реестр инструментов, снимки, журнал исправлений и allowlist',
    referenced.length > 0 && referenced.every((name) => allowed.has(name)), JSON.stringify(referenced));

  const functionsAdded = (await exec(
    `SELECT count(*)::int AS n FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname='public' AND p.proname LIKE '%market_memory%'`,
  )).rows[0].n;
  assert('миграция не создаёт функций (нет SECURITY DEFINER и вопросов search_path)', functionsAdded === 0, String(functionsAdded));

  // 14. Сортировка, ограничение выборки и фильтр по инструменту.
  const ordered = (await exec(
    `SELECT observation_date::text AS d FROM public.market_memory_observations_v2
      WHERE instrument_id='eurusd_ecb_daily'
      ORDER BY observation_date DESC LIMIT 3`,
  )).rows.map((r) => r.d);
  assert('фильтр по инструменту + сортировка по убыванию даты + limit работают',
    JSON.stringify(ordered) === JSON.stringify([...ECB_DATES].reverse().slice(0, 3)), JSON.stringify(ordered));
  const returnsOrdered = (await exec(
    `SELECT lookback_observations FROM public.market_memory_returns_v2
      WHERE instrument_id='eurusd_ecb_daily' AND observation_date='${ECB_DATES[21]}'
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
  assert('сводка архива: 1 инструмент, 22 наблюдения, последняя дата — завершённый день',
    Number(summary.observations_total) === 22 && Number(summary.instruments_with_history) === 1
      && summary.last_observation_date === ECB_DATES[21]
      && summary.first_observation_date === ECB_DATES[0]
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
  const allowlistAfterRollback = (await exec(
    `SELECT to_regclass('public.market_memory_public_sources_v1') IS NULL AS gone`,
  )).rows[0].gone;
  assert('откат удаляет allowlist публикуемых рядов', allowlistAfterRollback === true, String(allowlistAfterRollback));
  const linkAfterRollback = (await exec(
    `SELECT to_regclass('public.market_memory_public_source_providers_v1') IS NULL AS mapping_gone,
            (SELECT count(*)::int FROM pg_constraint
              WHERE conname = 'asset_instruments_v2_id_provider_key') AS key_left`,
  )).rows[0];
  assert('откат удаляет отображение источник → провайдер и адресный уникальный ключ',
    linkAfterRollback.mapping_gone === true && linkAfterRollback.key_left === 0,
    JSON.stringify(linkAfterRollback));
  const afterCounts = (await exec(
    `SELECT (SELECT count(*)::int FROM public.asset_price_snapshots_v2) AS snapshots,
            (SELECT count(*)::int FROM public.asset_instruments_v2) AS instruments,
            (SELECT count(*)::int FROM public.asset_price_revisions_v1) AS revisions`,
  )).rows[0];
  assert('откат не удаляет ни одного наблюдения, инструмента и исправления',
    Number(afterCounts.snapshots) === Number(beforeCounts.snapshots)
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
    Number(restoredCounts.observations) === 22 && Number(restoredCounts.instruments) === 1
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
