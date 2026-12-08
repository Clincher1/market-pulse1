import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';

// Сторож правила публикации Market Memory v2 (решение владельца, 08.12.2026):
//
//   публикуется только ряд, у которого одновременно is_primary = true,
//   источник имеет подтверждённый статус `pass` в реестре оснований показа,
//   а инструмент не является внутренним, вспомогательным или сверочным.
//
// SQL не умеет читать `src/data/sourceLicenses.json`, поэтому состав публикуемых
// рядов задан явной таблицей `market_memory_public_sources_v1` в миграции.
// Этот тест держит связь между двумя источниками истины: миграцией и реестром.
// Если статус источника в реестре опустится до warning/blocked/not-verified,
// тест упадёт, пока строку не уберут из allowlist, — незаметно опубликовать
// запрещённые данные нельзя.

const migration = await readFile(
  new URL('../supabase/migrations/20261205190000_market_memory_public_v2.sql', import.meta.url),
  'utf8',
);
const rollback = await readFile(
  new URL('../supabase/sql/2026-12-05_market_memory_public_v2_rollback.sql', import.meta.url),
  'utf8',
);
const registry = JSON.parse(
  await readFile(new URL('../src/data/sourceLicenses.json', import.meta.url), 'utf8'),
);
const dataLayer = await readFile(
  new URL('../src/data/liveMarketMemory.ts', import.meta.url),
  'utf8',
);

const migrationsDirectory = new URL('../supabase/migrations/', import.meta.url);
const migrationFiles = (await readdir(migrationsDirectory)).filter((name) => name.endsWith('.sql'));
const allMigrations = (
  await Promise.all(migrationFiles.map((name) => readFile(new URL(name, migrationsDirectory), 'utf8')))
).join('\n');

const STATUS_BY_SOURCE = new Map(registry.sources.map((entry) => [entry.id, entry.status]));
const USAGE_BY_SOURCE = new Map(registry.sources.map((entry) => [entry.id, entry.usage]));

// APPROVED = status `pass`. Словарь реестра (docs/SOURCE-LICENSES.md, §статусы)
// определяет pass как «текст разрешает нужное использование»; warning и ниже —
// разрешением не являются. Второе условие — источник должен работать как
// основной (usage = primary): backup, transport, crosscheck, candidate и retired
// публично не показываются, даже когда текст источника формально разрешает показ.
const APPROVED_STATUS = 'pass';
const APPROVED_USAGE = 'primary';

/** Правило публикации в чистом виде: этим предикатом проверяются и seed, и негативные примеры. */
function publishableSource(sourceId) {
  return STATUS_BY_SOURCE.get(sourceId) === APPROVED_STATUS && USAGE_BY_SOURCE.get(sourceId) === APPROVED_USAGE;
}

/** Строки, которые миграция кладёт в allowlist: (instrument_id, source_id, status, ...). */
function allowlistSeed(sql) {
  const block = sql.slice(sql.indexOf('insert into public.market_memory_public_sources_v1'));
  const body = block.slice(0, block.indexOf('on conflict'));
  return [...body.matchAll(/\(\s*'([a-z0-9_-]+)',\s*'([a-z0-9.-]+)',\s*'([a-z-]+)'/g)].map(([, instrument, source, status]) => ({
    instrument,
    source,
    status,
  }));
}

/** Определение представления без шапки-комментария. */
function viewBody(sql, name) {
  const start = sql.search(new RegExp(`create or replace view public\\.${name}\\b`));
  assert.ok(start >= 0, `представление ${name} не найдено в миграции`);
  const rest = sql.slice(start);
  const end = rest.indexOf('comment on view');
  return end === -1 ? rest : rest.slice(0, end);
}

test('allowlist не пуст и каждая строка ссылается на источник со статусом pass', () => {
  const seed = allowlistSeed(migration);
  assert.ok(seed.length > 0, 'allowlist обязан содержать хотя бы один подтверждённый ряд');
  for (const entry of seed) {
    assert.ok(STATUS_BY_SOURCE.has(entry.source), `источник ${entry.source} отсутствует в реестре лицензий`);
    assert.equal(
      STATUS_BY_SOURCE.get(entry.source),
      'pass',
      `источник ${entry.source} имеет статус ${STATUS_BY_SOURCE.get(entry.source)}: warning/blocked/not-verified — не разрешение на показ`,
    );
    assert.equal(entry.status, 'pass', 'в allowlist допустим только статус pass');
  }
});

test('APPROVED — это pass и primary; warning, candidate и сверки правилом не проходят', () => {
  // Положительный пример правила.
  assert.equal(publishableSource('ecb'), true, 'ECB: pass + primary — единственный разрешённый источник');
  // Негативные примеры: каждый обязан быть отклонён именно правилом, а не отсутствием строки.
  const denied = {
    kraken: 'warning',
    eia: 'warning',
    'gold-api': 'warning',
    'goldprice-dev': 'warning',
    fred: 'not-verified + сверка',
    yahoo: 'blocked + выбывший',
    stooq: 'not-verified + выбывший',
    moex: 'blocked + выбывший',
    'twelve-data': 'blocked + выбывший',
    bis: 'pass, но usage = candidate — не рабочий источник',
    frankfurter: 'pass, но transport — не самостоятельный источник данных',
  };
  for (const [id, reason] of Object.entries(denied)) {
    assert.ok(STATUS_BY_SOURCE.has(id), `${id} обязан быть в реестре: проверка статуса бессмысленна без строки`);
    assert.equal(publishableSource(id), false, `${id} (${reason}) не может проходить правило публикации`);
  }
});

test('каждый источник, разрешённый правилом, действительно pass + primary', () => {
  for (const entry of allowlistSeed(migration)) {
    assert.equal(publishableSource(entry.source), true,
      `${entry.source}: строка allowlist не проходит правило (нужно status=pass и usage=primary)`);
  }
});

test('в allowlist нет источников со статусом ниже pass и внутренних сверок', () => {
  const seed = allowlistSeed(migration);
  const allowedSources = seed.map((entry) => entry.source);
  for (const [id, status] of STATUS_BY_SOURCE) {
    if (status === 'pass') continue;
    assert.ok(!allowedSources.includes(id), `источник ${id} (${status}) не может быть в allowlist`);
  }
  // Сверочные ряды не публикуются, даже когда их источник когда-нибудь получит pass.
  for (const entry of seed) {
    assert.notEqual(USAGE_BY_SOURCE.get(entry.source), 'crosscheck', `сверочный источник ${entry.source} не публикуется`);
  }
});

test('каждый ряд allowlist — реальный инструмент из миграций репозитория', () => {
  for (const entry of allowlistSeed(migration)) {
    assert.match(
      allMigrations,
      new RegExp(`'${entry.instrument}'`),
      `инструмент ${entry.instrument} не заводится ни одной миграцией — строка allowlist повиснет на внешнем ключе`,
    );
  }
});

test('представление наблюдений публикует только primary-ряды из allowlist', () => {
  const body = viewBody(migration, 'market_memory_observations_v2');
  assert.match(body, /join public\.market_memory_public_sources_v1 allowed\s+on allowed\.instrument_id = i\.id/,
    'публикация обязана опираться на allowlist, а не только на enabled');
  assert.match(body, /allowed\.registry_status = 'pass'/, 'статус источника проверяется в самом представлении');
  assert.match(body, /i\.is_primary = true/, 'не-primary ряд не публикуется');
  assert.match(body, /i\.enabled = true/, 'выключенный ряд не публикуется');
  assert.doesNotMatch(body, /is_primary\s*=\s*false/, 'условие is_primary не должно быть инвертировано');
});

test('enabled сам по себе не является разрешением: без allowlist строка не публикуется', () => {
  const body = viewBody(migration, 'market_memory_observations_v2');
  assert.ok(!/where\s+i\.enabled = true\s*;/i.test(body), 'фильтр не может заканчиваться на enabled');
  const allowedJoin = body.indexOf('market_memory_public_sources_v1');
  const where = body.indexOf('where i.enabled = true');
  assert.ok(allowedJoin > 0 && where > allowedJoin, 'allowlist обязан участвовать в соединении до фильтра');
});

test('allowlist закрыт для anon: список разрешённых рядов не публичные данные', () => {
  assert.match(migration, /alter table public\.market_memory_public_sources_v1 enable row level security;/);
  assert.match(migration, /revoke all on public\.market_memory_public_sources_v1 from public, anon, authenticated;/);
  assert.match(migration, /grant select on public\.market_memory_public_sources_v1 to service_role;/);
  assert.doesNotMatch(migration, /grant [^;]*on public\.market_memory_public_sources_v1 to [^;]*anon/i);
});

test('статус в allowlist ограничен значением pass на уровне схемы', () => {
  assert.match(migration, /constraint market_memory_public_sources_v1_status_check\s+check \(registry_status = 'pass'\)/);
});

test('направление валютной пары задаётся только unit: поля usd-eur в контракте нет', () => {
  // Комментарии объясняют, почему поле убрано, — проверяем только исполняемый SQL.
  const sqlOnly = migration
    .split('\n')
    .filter((line) => !line.trim().startsWith('--'))
    .join('\n');
  assert.doesNotMatch(sqlOnly, /frontend_asset_id/, 'поле, читаемое как обратная пара, из контракта убрано');
  assert.doesNotMatch(sqlOnly, /'usd-eur'/i, 'литерал usd-eur в публичном контракте недопустим');
  const dataLayerCode = dataLayer
    .split('\n')
    .filter((line) => {
      const trimmed = line.trim();
      return !trimmed.startsWith('//') && !trimmed.startsWith('*') && !trimmed.startsWith('/*');
    })
    .join('\n');
  assert.doesNotMatch(dataLayerCode, /frontend_asset_id/, 'слой данных не запрашивает frontend_asset_id');
  assert.doesNotMatch(dataLayerCode, /usd-eur/i, 'слой данных не переворачивает валюту сам');
});

test('откат удаляет и представления, и allowlist', () => {
  for (const view of ['market_memory_summary_v2', 'market_memory_returns_v2', 'market_memory_instruments_v2', 'market_memory_observations_v2']) {
    assert.match(rollback, new RegExp(`drop view if exists public\\.${view};`));
  }
  assert.match(rollback, /drop table if exists public\.market_memory_public_sources_v1;/);
  assert.doesNotMatch(rollback, /drop table[^;]*asset_(price_snapshots|instruments|price_revisions)/i,
    'откат не удаляет данные наблюдений');
});
