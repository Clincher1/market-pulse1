import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';

/**
 * Статический контракт `market_memory_public_v2`.
 *
 * Эти проверки читают исходники (миграцию, откат, фронтенд) и фиксируют
 * договорённости, которые нельзя нарушить молча:
 *   * один публичный контракт вместо набора старых и новых представлений;
 *   * наблюдение ≠ расчёт, NULL ≠ 0, ряды разных инструментов не склеиваются;
 *   * публичный доступ только на чтение и только к представлениям.
 *
 * Реальное поведение SQL проверяется отдельно, на изолированном PostgreSQL:
 * scripts/pg-market-memory-v2-check.mjs.
 */

/** SQL без комментариев: проверки не должны срабатывать на пояснения в SQL. */
function sqlOnly(text) {
  return text
    .split('\n')
    .filter((line) => !line.trim().startsWith('--'))
    .join('\n');
}

const MIGRATION_PATH = 'supabase/migrations/20261209090000_market_memory_public_v2.sql';
const ROLLBACK_PATH = 'supabase/sql/2026-12-05_market_memory_public_v2_rollback.sql';
const VIEWS = [
  'market_memory_observations_v2',
  'market_memory_instruments_v2',
  'market_memory_returns_v2',
  'market_memory_summary_v2',
];

const migration = readFileSync(MIGRATION_PATH, 'utf8');
const migrationSql = sqlOnly(migration);
const rollback = readFileSync(ROLLBACK_PATH, 'utf8');
const dataLayer = readFileSync('src/data/liveMarketMemory.ts', 'utf8');
const component = readFileSync('src/components/MarketMemory.tsx', 'utf8');

function viewDefinition(name) {
  const start = migration.indexOf(`create or replace view public.${name}`);
  assert.ok(start >= 0, `представление ${name} не создано`);
  const next = migration.indexOf('create or replace view', start + 1);
  const comment = migration.indexOf('comment on view', start);
  const end = [next, comment].filter((index) => index > start).sort((a, b) => a - b)[0];
  return sqlOnly(migration.slice(start, end === undefined || end < 0 ? undefined : end));
}

test('миграция создаёт allowlist и ровно четыре представления контракта', () => {
  const created = [...migration.matchAll(/create or replace view public\.(\w+)/g)].map(([, name]) => name);
  assert.deepEqual(created, VIEWS);
  const tables = [...migration.matchAll(/create table if not exists public\.(\w+)/g)].map(([, name]) => name);
  assert.deepEqual(tables, ['market_memory_public_source_providers_v1', 'market_memory_public_sources_v1'],
    'таблицы миграции — allowlist и явное отображение source_id → provider');
  assert.match(migrationSql, /insert into public\.market_memory_public_sources_v1/i,
    'allowlist заполняется той же миграцией: разрешение нельзя «забыть» внести');
  // Никакой записи в нижележащие таблицы: архив читает, а не сочиняет историю.
  for (const forbidden of [
    /insert into public\.asset_/i, /update public\.asset_/i, /delete from public\.asset_/i,
    /drop table public\.asset_/i, /truncate/i, /create index/i,
  ]) {
    assert.ok(!forbidden.test(migrationSql), `миграция не должна содержать ${forbidden}`);
  }
  // alter table допустим только для собственных таблиц миграции и для адресного
  // уникального ключа (id, provider) в реестре инструментов: он нужен внешнему
  // ключу allowlist и не меняет ни одной строки.
  const altered = [...new Set([...migrationSql.matchAll(/alter table (public\.\w+)/gi)].map(([, name]) => name))].sort();
  assert.deepEqual(altered, [
    'public.asset_instruments_v2',
    'public.market_memory_public_source_providers_v1',
    'public.market_memory_public_sources_v1',
  ]);
  const instrumentAlterations = [...migrationSql.matchAll(/alter table public\.asset_instruments_v2\s+([\s\S]*?);/gi)]
    .map(([, body]) => body.replace(/\s+/g, ' ').trim());
  assert.deepEqual(instrumentAlterations, ['add constraint asset_instruments_v2_id_provider_key unique (id, provider)'],
    'в реестре инструментов миграция добавляет только адресный уникальный ключ');
  assert.doesNotMatch(migrationSql, /create (or replace )?function|security definer/i,
    'SECURITY DEFINER-функции не нужны: контракт читается через представления');
  assert.match(migrationSql, /notify pgrst, 'reload schema';/i);
});

test('все представления выполняются от владельца: anon не нужен доступ к таблицам', () => {
  for (const name of VIEWS) {
    assert.match(viewDefinition(name), new RegExp(`create or replace view public\\.${name}\\s+with \\(security_invoker = false\\) as`));
  }
});

test('публично выданы только права на чтение четырёх представлений', () => {
  for (const name of VIEWS) {
    assert.match(migration, new RegExp(`revoke all on public\\.${name} from public, anon, authenticated;`));
    assert.match(migration, new RegExp(`grant select on public\\.${name} to anon, authenticated, service_role;`));
  }
  assert.doesNotMatch(migration, /grant\s+(insert|update|delete|all)/i, 'публичная запись в архив запрещена');
  assert.doesNotMatch(migration, /grant[^;]*on (public\.)?asset_(price_snapshots|instruments|price_revisions)/i,
    'нижележащие таблицы остаются service_role-only');
});

test('наблюдения отдают происхождение: инструмент, источник, единица, время наблюдения и получения', () => {
  const view = viewDefinition('market_memory_observations_v2');
  for (const column of [
    'instrument_id', 'asset_key', 'provider', 'provider_symbol', 'display_name', 'instrument_type',
    'currency', 'unit', 'frequency', 'observation_date', 'price_timestamp as observed_at', 'price',
    'source_url', 'retrieved_at', 'first_retrieved_at', 'observation_method', 'not_official_close',
  ]) {
    assert.ok(view.includes(column), `в представлении наблюдений нет колонки ${column}`);
  }
  assert.doesNotMatch(view, /\bs\.raw\b(?!\s*->>)/, 'сырой JSON поставщика наружу не отдаётся, только вычисленные маркеры');
  assert.doesNotMatch(view, /\bi\.notes\b/, 'внутренние заметки реестра наружу не отдаются');
});

test('в архив попадают только включённые ряды, завершённые сутки и положительные цены', () => {
  const view = viewDefinition('market_memory_observations_v2');
  assert.match(view, /i\.enabled = true/);
  assert.match(view, /s\.observation_date is not null/);
  assert.match(view, /s\.price > 0/);
  assert.match(view, /s\.observation_date < \(now\(\) at time zone 'utc'\)::date/,
    'незавершённые UTC-сутки — live-данные, а не архив');
  assert.doesNotMatch(view, /coalesce\s*\(\s*(s\.price|s\.close|s\.previous_price|s\.change_pct)\s*,\s*0/i,
    'отсутствующие значения не подменяются нулём');
});

test('расчёт доходности типизирован как numeric и не подменяет отсутствие данных нулём', () => {
  const view = viewDefinition('market_memory_returns_v2');
  assert.match(view, /then round\(\(\(\(r\.price - r\.base_price\) \/ r\.base_price\) \* 100\)::numeric, 6\)/,
    'все ветки CASE — numeric: смешение типов в CASE недопустимо');
  assert.match(view, /else null::numeric/, 'при нехватке истории возвращается NULL, а не 0');
  assert.match(view, /'insufficient_history'::text/, 'нехватка истории — явный статус, а не пустое число');
  assert.match(view, /values \(1\), \(5\), \(21\)/, 'горизонты расчёта заданы явно: 1, 5 и 21 наблюдение');
  assert.match(view, /window w as \(partition by o\.instrument_id order by o\.observation_date\)/,
    'базовое наблюдение ищется внутри того же инструмента, по порядку дат');
  for (const lookback of [1, 5, 21]) {
    assert.match(view, new RegExp(`lag\\(o\\.observation_date, ${lookback}\\) over w`));
    assert.match(view, new RegExp(`lag\\(o\\.price, ${lookback}\\) over w`));
  }
  assert.match(view, /cross join \(values \(1\), \(5\), \(21\)\) as l\(lookback_observations\)/,
    'горизонт — число наблюдений назад в том же ряду, а не календарных дней');
  assert.doesNotMatch(view, /row_number\(\)|\bseq\b/,
    'самосоединение по row_number материализует окно по всему архиву до фильтра по инструменту');
  assert.doesNotMatch(view, /coalesce\s*\(\s*[^)]*return_pct[^)]*0/i);
  assert.doesNotMatch(view, /cross join[^;]*asset_price_snapshots_v2/i, 'ряды инструментов не склеиваются');
});

test('наблюдение без проверенной ревизии несёт null, а не ноль и не исходное значение', () => {
  assert.match(dataLayer, /revisedValue: optionalNumber\(row\.revised_value, 'revised_value'\)/,
    'нет исправления — поле остаётся null');
  assert.match(dataLayer, /revisionSeenAt: optionalTimestamp\(row\.revision_seen_at, 'revision_seen_at'\)/);
  const mapping = dataLayer.slice(dataLayer.indexOf('revisedValue:'));
  assert.doesNotMatch(mapping.slice(0, 200), /\?\?\s*0|\|\|\s*0/, 'ноль как замена отсутствия ревизии запрещён');
  const view = sqlOnly(migration);
  assert.match(view, /and r\.status = 'accepted'/,
    'исправлением считается только ревизия со статусом accepted');
});

test('контракт не затрагивает снятые с публикации прогнозные и новостные данные', () => {
  for (const forbidden of [
    'market_forecasts_v2', 'forecast_outcomes_v2', 'event_price_impacts_v2', 'news_events_shadow',
    'news_event_classifications_shadow', 'daily_snapshots', 'cached_forecasts', 'cached_assets', 'tension',
  ]) {
    assert.ok(!migration.includes(forbidden), `миграция не должна ссылаться на ${forbidden}`);
  }
  assert.doesNotMatch(dataLayer, /market_memory_(?:stats|forecasts|events|event_outcomes|analogues)_v1/,
    'фронтенд не читает снятые прогнозные представления');
  const usedViews = [...dataLayer.matchAll(/\.from\('(market_memory_\w+)'\)/g)].map(([, name]) => name);
  assert.deepEqual([...new Set(usedViews)].sort(), [...VIEWS].sort(), 'фронтенд использует только контракт v2');
  assert.doesNotMatch(dataLayer, /asset_price_history_v1|asset_price_revisions_public_v1/,
    'нет параллельных механизмов загрузки истории: один контракт');
});

test('страница читает данные только через единый контракт', () => {
  assert.match(component, /from '@\/data\/liveMarketMemory'/);
  assert.doesNotMatch(component, /from '@\/lib\/supabase'/, 'компонент не ходит в базу в обход контракта');
  assert.match(component, /role="region"/);
  assert.match(component, /aria-label=\{`Таблица наблюдений /);
  assert.match(component, /tabIndex=\{0\}/);
});

test('маршрут /memory — публичная страница архива наблюдений', () => {
  const routes = readFileSync('src/lib/routes.ts', 'utf8');
  assert.match(routes, /memory: '\/memory'/);
  assert.doesNotMatch(routes, /=== '\/memory'\) return 'dashboard'/, 'совместительный редирект на главную убран');
  const app = readFileSync('src/App.tsx', 'utf8');
  assert.match(app, /case 'memory':[\s\S]*?<MarketMemory \/>/);
  const vercel = JSON.parse(readFileSync('vercel.json', 'utf8'));
  assert.deepEqual(vercel.rewrites.find((item) => item.source === '/memory'), {
    source: '/memory', destination: '/memory.html',
  });
  assert.deepEqual(vercel.redirects.find((item) => item.source.startsWith('/memory')), {
    source: '/memory/:path+', destination: '/memory', permanent: false,
  });
});

test('откат удаляет только представления контракта и не трогает историю', () => {
  for (const name of [...VIEWS].reverse()) {
    assert.match(rollback, new RegExp(`drop view if exists public\\.${name};`), `откат не удаляет ${name}`);
  }
  assert.doesNotMatch(rollback, /\b(drop|truncate|delete)\s+(table|from)\b[^;]*asset_(price_snapshots|instruments|price_revisions)/i,
    'откат не удаляет таблицы и строки истории');
  const rollbackAlterations = [...rollback.matchAll(/alter\s+table\s+([\s\S]*?);/gi)]
    .map(([, body]) => body.replace(/\s+/g, ' ').trim());
  assert.deepEqual(rollbackAlterations,
    ['public.asset_instruments_v2 drop constraint if exists asset_instruments_v2_id_provider_key'],
    'откат снимает только адресный уникальный ключ и не меняет больше ничего в реестре инструментов');
  assert.match(rollback, /notify pgrst, 'reload schema';/i);
  assert.match(rollback, /postflight/i, 'откат содержит postflight-проверку');
  const order = VIEWS.map((name) => rollback.indexOf(`drop view if exists public.${name};`));
  assert.equal(order.filter((index) => index < 0).length, 0);
  assert.ok(order[3] < order[0], 'базовое представление удаляется последним');
});

test('изолированная PostgreSQL-проверка контракта существует и указывает на эту миграцию', () => {
  const harnessPath = 'scripts/pg-market-memory-v2-check.mjs';
  assert.ok(existsSync(harnessPath), harnessPath);
  const harness = readFileSync(harnessPath, 'utf8');
  assert.match(harness, /supabase\/migrations\/20261209090000_market_memory_public_v2\.sql/);
  assert.match(harness, /supabase\/sql\/2026-12-05_market_memory_public_v2_rollback\.sql/);
  assert.match(harness, /CREATE DATABASE/, 'проверка идёт в отдельной базе, а не в Production');
  assert.match(harness, /DROP DATABASE/, 'созданная база удаляется после прогона');
  for (const scenario of ['insufficient_history', 'security_invoker', 'pg_relation_is_updatable', 'has_table_privilege', '23505']) {
    assert.ok(harness.includes(scenario), `в проверке нет сценария ${scenario}`);
  }
});

test('документация контракта описывает все обязательные разделы', () => {
  const doc = readFileSync('docs/MARKET-MEMORY.md', 'utf8');
  for (const section of [
    'назначение', 'контракт', 'структур', 'происхождение', 'доходност', 'безопасност',
    'откат', 'ограничен', 'поставщик', 'лицензи',
  ]) {
    assert.ok(doc.toLowerCase().includes(section), `в docs/MARKET-MEMORY.md нет раздела о «${section}»`);
  }
  const contract = readFileSync('docs/DATA-CONTRACT.md', 'utf8');
  assert.match(contract, /MARKET-MEMORY\.md/, 'DATA-CONTRACT.md ссылается на документацию Market Memory v2');
});
