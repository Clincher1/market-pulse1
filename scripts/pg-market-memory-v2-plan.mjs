// Проверка планов выполнения представлений market_memory_public_v2 на реалистичном
// синтетическом объёме — без подключения к Production.
//
// Использует ту же точную схему Production, что и проверка контракта
// (scripts/pg-market-memory-v2-fixture.mjs), применяет реальную миграцию и
// выполняет ровно те запросы, которые отправляет src/data/liveMarketMemory.ts
// через PostgREST:
//   1. наблюдения одного инструмента, по дате убывания, limit 120;
//   2. расчёты одного инструмента по горизонтам 1 и 21, limit 240;
//   3. реестр инструментов архива (полный агрегат), limit 40;
//   4. сводка архива (полный агрегат), limit 1.
//
// Объём (масштаб SCALE, по умолчанию 1; умножает число рядов, длина ряда
// фиксирована — так проверяется независимость запросов одного ряда от ширины
// архива):
//   * 12 × SCALE дневных инструментов × 1 500 наблюдений (≈ 4 года календарных
//     дней на ряд);
//   * 2 × SCALE внутридневных инструментов × 10 000 строк без observation_date —
//     в архив не попадают, но лежат в той же таблице, как и в Production;
//   * 170 × SCALE исправлений закрытых значений на дневной ряд.
//
// COMPARE_WITH (необязательно): путь к JSON предыдущего прогона. Если archive
// наблюдений вырос минимум в 5 раз, а медиана запроса одного ряда выросла
// больше чем в 3 раза — WARNING: стоимость запроса ряда зависит от объёма архива.
//
// Usage:
//   PG_MODULE_PATH=/path/to/node_modules/pg node scripts/pg-market-memory-v2-plan.mjs
// Env: PGHOST (127.0.0.1), PGPORT (54330), PGUSER (postgres), SCALE (1),
//      RESULTS_PATH (default .local/market-memory-v2-plan-results.json).
// На запуск создаётся отдельная база и удаляется после; чужие базы не затрагиваются.
// Порог предупреждения для запросов одного инструмента: 100 мс или Seq Scan по
// asset_price_snapshots_v2. Полные агрегаты (3, 4) последовательным сканом
// ожидаются — для них важна только длительность.

import { createRequire } from 'node:module';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROLES_SQL, SCHEMA_SQL } from './pg-market-memory-v2-fixture.mjs';

const require = createRequire(import.meta.url);
const pg = require(process.env.PG_MODULE_PATH || 'pg');

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
// MIGRATION_PATH позволяет сравнить планы старой и новой версии представления
// (например, выгрузкой прежней ревизии файла через git show).
const MIGRATION = process.env.MIGRATION_PATH
  ? resolve(process.env.MIGRATION_PATH)
  : resolve(ROOT, 'supabase/migrations/20261205190000_market_memory_public_v2.sql');
const HOST = process.env.PGHOST || '127.0.0.1';
const PORT = Number(process.env.PGPORT || 54330);
const USER = process.env.PGUSER || 'postgres';
const SCALE = Math.max(1, Math.round(Number(process.env.SCALE || 1)));
const RESULTS_PATH = process.env.RESULTS_PATH || resolve(ROOT, '.local/market-memory-v2-plan-results.json');
const COMPARE_WITH = process.env.COMPARE_WITH ? resolve(process.env.COMPARE_WITH) : null;
const PER_INSTRUMENT_BUDGET_MS = 100;
const DB = `market_memory_v2_plan_${process.pid}_${Date.now()}`;
const MIGRATION_SQL = readFileSync(MIGRATION, 'utf8');

const DAILY_INSTRUMENTS = 12;
const DAILY_ROWS_PER_INSTRUMENT = 1500;
const INTRADAY_INSTRUMENTS = 2;
const INTRADAY_ROWS_PER_INSTRUMENT = 10_000;
const REVISIONS_PER_INSTRUMENT = 170;

const LOAD_SQL = (scale) => {
  const dailyInstruments = DAILY_INSTRUMENTS * scale;
  const intradayInstruments = INTRADAY_INSTRUMENTS * scale;
  const dailyRows = DAILY_ROWS_PER_INSTRUMENT;
  const intradayRows = INTRADAY_ROWS_PER_INSTRUMENT;
  const revisionsPerInstrument = REVISIONS_PER_INSTRUMENT;
  return `
INSERT INTO public.asset_instruments_v2
 (id, asset_key, provider, provider_symbol, display_name, instrument_type, currency, unit,
  frequency, is_primary, enabled)
SELECT 'perf_daily_' || g, (ARRAY['platinum','Brent','gold','eurusd','btc','silver'])[1 + (g % 6)],
       'perf', 'P' || g, 'Perf daily ' || g, 'commodity_spot', 'USD', 'usd_per_troy_ounce',
       'daily', false, true
  FROM generate_series(1, ${dailyInstruments}) g;

INSERT INTO public.asset_instruments_v2
 (id, asset_key, provider, provider_symbol, display_name, instrument_type, currency, unit,
  frequency, is_primary, enabled)
SELECT 'perf_intraday_' || g, 'gold', 'perf', 'Q' || g, 'Perf intraday ' || g, 'commodity_spot',
       'USD', 'usd_per_troy_ounce', 'intraday_snapshot', false, true
  FROM generate_series(1, ${intradayInstruments}) g;

-- Дневные наблюдения: каждая календарная дата до вчерашней (UTC), по ${dailyRows} строк на ряд.
INSERT INTO public.asset_price_snapshots_v2
 (instrument_id, asset_key, observation_date, price_timestamp, snapshot_key, price, close,
  source_url, retrieved_at, first_retrieved_at, raw)
SELECT i.id, i.asset_key, d::date, d + interval '23 hours', i.id || '|' || d::date || '|',
       (1000 + (random() * 10)::numeric(24, 10))::numeric(24, 10), NULL,
       'https://example.invalid/perf', d + interval '23 hours 30 minutes', d + interval '23 hours 30 minutes',
       '{"method":"daily_bar_close","is_closed":true}'::jsonb
  FROM public.asset_instruments_v2 i
  CROSS JOIN LATERAL generate_series(
    ((now() at time zone 'utc')::date - ${dailyRows})::timestamp,
    ((now() at time zone 'utc')::date - 1)::timestamp,
    interval '1 day') d
 WHERE i.id LIKE 'perf_daily_%';

-- Внутридневные строки без observation_date: в архив не попадают, но лежат в таблице.
INSERT INTO public.asset_price_snapshots_v2
 (instrument_id, asset_key, observation_date, price_timestamp, snapshot_key, price,
  source_url, retrieved_at, raw)
SELECT i.id, i.asset_key, NULL, date_trunc('minute', now()) - (g || ' minutes')::interval,
       i.id || '|ts|' || g, (1000 + (g % 100))::numeric(24, 10),
       'https://example.invalid/perf', now(), '{}'::jsonb
  FROM public.asset_instruments_v2 i
  CROSS JOIN LATERAL generate_series(1, ${intradayRows}) g
 WHERE i.id LIKE 'perf_intraday_%';

-- Исправления закрытых дневных значений (append-only журнал).
INSERT INTO public.asset_price_revisions_v1
 (instrument, observation_date, original_value, revised_value, first_seen_at, source, status)
SELECT i.id, (now() at time zone 'utc')::date - (1 + (g % (${dailyRows} - 100))::int),
       1000, 1001, now() - interval '1 day', 'perf', 'accepted'
  FROM public.asset_instruments_v2 i
  CROSS JOIN LATERAL generate_series(1, ${revisionsPerInstrument}) g
 WHERE i.id LIKE 'perf_daily_%';

ANALYZE public.asset_instruments_v2;
ANALYZE public.asset_price_snapshots_v2;
ANALYZE public.asset_price_revisions_v1;
`;
};

// Запросы фронтенда (src/data/liveMarketMemory.ts). instrument_id — произвольный
// дневной ряд из загруженных.
const QUERIES = [
  {
    name: 'observations_by_instrument',
    description: 'наблюдения одного инструмента, дата убыв., limit 120',
    perInstrument: true,
    sql: `SELECT * FROM public.market_memory_observations_v2
           WHERE instrument_id = $1
           ORDER BY observation_date DESC
           LIMIT 120`,
    params: ['perf_daily_1'],
  },
  {
    name: 'returns_by_instrument',
    description: 'расчёты одного инструмента, горизонты 1 и 21, limit 240',
    perInstrument: true,
    sql: `SELECT * FROM public.market_memory_returns_v2
           WHERE instrument_id = $1 AND lookback_observations IN (1, 21)
           ORDER BY observation_date DESC, lookback_observations ASC
           LIMIT 240`,
    params: ['perf_daily_1'],
  },
  {
    name: 'instruments_catalog',
    description: 'реестр инструментов архива (полный агрегат), limit 40',
    perInstrument: false,
    sql: `SELECT * FROM public.market_memory_instruments_v2
           ORDER BY asset_key ASC, is_primary DESC, instrument_id ASC
           LIMIT 40`,
    params: [],
  },
  {
    name: 'summary',
    description: 'сводка архива (полный агрегат), limit 1',
    perInstrument: false,
    sql: 'SELECT * FROM public.market_memory_summary_v2 LIMIT 1',
    params: [],
  },
];

const results = [];
let c;
let admin;
let volume = null;
let dbCreatedByThisRun = false;

function executionTime(plan) {
  const match = plan.match(/Execution Time: ([\d.]+) ms/);
  return match ? Number(match[1]) : NaN;
}

function planningTime(plan) {
  const match = plan.match(/Planning Time: ([\d.]+) ms/);
  return match ? Number(match[1]) : NaN;
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

try {
  admin = new pg.Client({ host: HOST, port: PORT, user: USER, database: 'postgres' });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${DB}`);
  dbCreatedByThisRun = true;
  c = new pg.Client({ host: HOST, port: PORT, user: USER, database: DB });
  await c.connect();
  const serverVersion = (await c.query('show server_version')).rows[0].server_version;
  console.log(`PostgreSQL server_version ${serverVersion}`);

  await c.query(ROLES_SQL);
  await c.query(SCHEMA_SQL);
  await c.query(MIGRATION_SQL);
  await c.query(LOAD_SQL(SCALE));

  const counts = (await c.query(
    `SELECT (SELECT count(*)::int FROM public.asset_price_snapshots_v2) AS snapshots_total,
            (SELECT count(*)::int FROM public.asset_price_snapshots_v2 WHERE observation_date IS NOT NULL) AS snapshots_dated,
            (SELECT count(*)::int FROM public.asset_price_revisions_v1) AS revisions,
            (SELECT count(*)::int FROM public.market_memory_observations_v2) AS archive_observations,
            (SELECT count(*)::int FROM public.market_memory_returns_v2) AS archive_returns,
            pg_size_pretty(pg_total_relation_size('public.asset_price_snapshots_v2')) AS snapshots_size`,
  )).rows[0];
  volume = counts;
  console.log(`VOLUME ${JSON.stringify(counts)}`);

  for (const query of QUERIES) {
    // Три прогона: медиана устойчивее одного холодного выполнения.
    const plans = [];
    for (let run = 0; run < 3; run += 1) {
      plans.push((await c.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT) ${query.sql}`, query.params)).rows
        .map((row) => row['QUERY PLAN']).join('\n'));
    }
    const times = plans.map(executionTime);
    const med = median(times);
    const seqScanSnapshots = plans.some((plan) => /Seq Scan on public\.asset_price_snapshots_v2/.test(plan));
    const parallel = plans.some((plan) => /Workers Launched/.test(plan));
    const warnings = [];
    if (query.perInstrument && seqScanSnapshots) {
      warnings.push('Seq Scan по asset_price_snapshots_v2 в запросе одного инструмента');
    }
    if (query.perInstrument && med > PER_INSTRUMENT_BUDGET_MS) {
      warnings.push(`медиана ${med.toFixed(1)} мс выше порога ${PER_INSTRUMENT_BUDGET_MS} мс`);
    }
    const status = warnings.length ? 'WARNING' : 'PASS';
    results.push({
      name: query.name,
      description: query.description,
      perInstrument: query.perInstrument,
      status,
      execution_ms: { min: Math.min(...times), median: med, max: Math.max(...times) },
      planning_ms_median: median(plans.map(planningTime)),
      seq_scan_snapshots: seqScanSnapshots,
      parallel_workers: parallel,
      warnings,
      plan_last: plans.at(-1),
    });
    console.log(`PLAN ${query.name} ${status} median=${med.toFixed(1)}ms seq_scan_snapshots=${seqScanSnapshots}${warnings.length ? ` (${warnings.join('; ')})` : ''}`);
  }
} catch (error) {
  results.push({ name: 'runner', status: 'FAIL', error: error.message });
  console.log('FAIL runner', error.message);
} finally {
  try { await c?.end(); } catch { /* уже закрыт */ }
  if (admin && dbCreatedByThisRun) {
    // Удаляем только базу, созданную этим запуском.
    try { await admin.query(`DROP DATABASE ${DB}`); } catch { /* уже удалена */ }
    try { await admin.end(); } catch { /* уже закрыт */ }
  }
}

// Сравнение масштабов: запросы одного ряда не должны дорожать вместе с архивом.
let comparison = null;
if (COMPARE_WITH) {
  try {
    const previous = JSON.parse(readFileSync(COMPARE_WITH, 'utf8'));
    const previousVolume = previous.volume?.archive_observations;
    const currentVolume = volume?.archive_observations;
    if (Number(previousVolume) > 0 && Number(currentVolume) > 0) {
      const volumeRatio = Number(currentVolume) / Number(previousVolume);
      const perInstrument = results.filter((r) => r.perInstrument ?? QUERIES.find((q) => q.name === r.name)?.perInstrument);
      const regressions = [];
      for (const row of perInstrument) {
        const before = previous.results.find((r) => r.name === row.name);
        if (!before?.execution_ms?.median) continue;
        const ratio = row.execution_ms.median / before.execution_ms.median;
        row.scale_comparison = { previous_median_ms: before.execution_ms.median, ratio };
        if (volumeRatio >= 5 && ratio > 3) {
          regressions.push(`${row.name}: ×${ratio.toFixed(1)} при росте архива ×${volumeRatio.toFixed(1)}`);
        }
      }
      comparison = { compared_with: COMPARE_WITH, volume_ratio: volumeRatio, regressions };
      for (const row of perInstrument) {
        if (row.scale_comparison && regressions.some((text) => text.startsWith(row.name))) {
          row.status = 'WARNING';
          row.warnings = [...(row.warnings ?? []), 'стоимость запроса одного ряда растёт вместе с архивом'];
        }
      }
      console.log(`COMPARE archive ×${volumeRatio.toFixed(1)}: ${regressions.length ? regressions.join('; ') : 'запросы одного ряда не зависят от ширины архива'}`);
    }
  } catch (error) {
    console.log(`COMPARE skipped: ${error.message}`);
  }
}

const pass = results.filter((r) => r.status === 'PASS').length;
const warn = results.filter((r) => r.status === 'WARNING').length;
const fail = results.filter((r) => r.status === 'FAIL').length;
console.log(`PG_MARKET_MEMORY_V2_PLAN total ${results.length} pass ${pass} warn ${warn} fail ${fail}`);
mkdirSync(dirname(RESULTS_PATH), { recursive: true });
writeFileSync(RESULTS_PATH, JSON.stringify({
  ran_at: new Date().toISOString(),
  scale: SCALE,
  volume,
  comparison,
  per_instrument_budget_ms: PER_INSTRUMENT_BUDGET_MS,
  results,
}, null, 2));
process.exit(fail ? 1 : 0);
