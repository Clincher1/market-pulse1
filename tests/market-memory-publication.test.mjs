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
//
// Вторая половина сторожа — связь «ряд ↔ провайдер ↔ источник». Строка allowlist
// хранит provider и соединена с реестром инструментов и с отображением source_id →
// provider составными ключами (SQL), а этот тест проверяет ту же пару в чистом виде:
// источник `ecb` не открывает ряд Kraken, `usage = transport/candidate` не
// публикуется и источник без строки отображения не проходит.

/** SQL без комментариев: проверки не должны срабатывать на пояснения. */
function sqlOnly(text) {
  return text
    .split('\n')
    .filter((line) => !line.trim().startsWith('--'))
    .join('\n');
}

const migration = await readFile(
  new URL('../supabase/migrations/20261209090000_market_memory_public_v2.sql', import.meta.url),
  'utf8',
);
const revisionsMigration = await readFile(
  new URL('../supabase/migrations/20261128072159_asset_price_revisions_v1.sql', import.meta.url),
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
const fxMigrationText = await readFile(
  new URL('../supabase/migrations/20261209150000_ecb_fx_extra_daily.sql', import.meta.url),
  'utf8',
);
const unitLabels = await readFile(
  new URL('../src/lib/marketUnits.ts', import.meta.url),
  'utf8',
);

const migrationsDirectory = new URL('../supabase/migrations/', import.meta.url);
const migrationFiles = (await readdir(migrationsDirectory)).filter((name) => name.endsWith('.sql'));
const allMigrations = (
  await Promise.all(migrationFiles.map((name) => readFile(new URL(name, migrationsDirectory), 'utf8')))
).join('\n');

const STATUS_BY_SOURCE = new Map(registry.sources.map((entry) => [entry.id, entry.status]));
const USAGE_BY_SOURCE = new Map(registry.sources.map((entry) => [entry.id, entry.usage]));

/** Подпись провайдера каждого инструмента: побеждает последняя вставка в asset_instruments_v2. */
function instrumentProviders(sql) {
  const map = new Map();
  const pattern = /\(\s*'([a-z0-9_]+)',\s*'(?:sp500|btc|Brent|gold|eurusd|silver|platinum|palladium|brent-spot-eia|eurgbp|eurjpy)',\s*'([^']+)'/g;
  for (const [, instrument, provider] of sql.matchAll(pattern)) map.set(instrument, provider);
  return map;
}

/**
 * Явное отображение `source_id` реестра → `provider` инструмента. Оно задано
 * таблицей миграции, а не выводится из регистра букв: у ЕЦБ это `ecb` против
 * `ECB`, у Kraken — `kraken` против `Kraken`, у goldprice.dev — `goldprice-dev`
 * против `goldprice.dev`.
 */
function sourceProviderMapping(sql) {
  const start = sql.indexOf('insert into public.market_memory_public_source_providers_v1');
  assert.ok(start >= 0, 'миграция обязана содержать отображение source_id → provider');
  const body = sql.slice(start).split(';')[0];
  return new Map(
    [...body.matchAll(/\(\s*'([a-z0-9-]+)',\s*'([^']+)'/g)].map(([, source, provider]) => [source, provider]),
  );
}

const INSTRUMENT_PROVIDER = instrumentProviders(allMigrations);
const SOURCE_PROVIDER = sourceProviderMapping(migration);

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

/**
 * Правило «ряд ↔ источник» целиком: права источника (pass + primary), наличие
 * отображения `source_id → provider` и совпадение этого провайдера с подписью
 * инструмента. Возвращает `null`, если пара допустима, иначе — причину отказа.
 * Этим предикатом проверяются и строки allowlist, и негативные примеры.
 */
function pairRejection(instrumentId, sourceId) {
  const instrumentProvider = INSTRUMENT_PROVIDER.get(instrumentId);
  if (!instrumentProvider) return `инструмент ${instrumentId} не заведён ни одной миграцией`;
  if (!STATUS_BY_SOURCE.has(sourceId)) return `источник ${sourceId} отсутствует в реестре лицензий`;
  if (!publishableSource(sourceId)) return `источник ${sourceId} не проходит правило: нужно status=pass и usage=primary`;
  if (!SOURCE_PROVIDER.has(sourceId)) return `для ${sourceId} нет отображения source_id → provider`;
  const mapped = SOURCE_PROVIDER.get(sourceId);
  if (mapped !== instrumentProvider) {
    return `${sourceId} отображается на провайдера ${mapped}, а ряд принадлежит ${instrumentProvider}`;
  }
  return null;
}

/** Строки, которые миграция кладёт в allowlist: (instrument_id, source_id, status, ...). */
function allowlistSeed(sql) {
  const block = sql.slice(sql.indexOf('insert into public.market_memory_public_sources_v1'));
  const body = block.slice(0, block.indexOf('on conflict'));
  return [
    ...body.matchAll(/\(\s*'([a-z0-9_-]+)',\s*'([a-z0-9.-]+)',\s*'([^']*)',\s*'([a-z-]+)'/g),
  ].map(([, instrument, source, provider, status]) => ({
    instrument,
    source,
    provider,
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

test('каждая строка allowlist связывает инструмент, его провайдера и источник реестра', () => {
  const seed = allowlistSeed(migration);
  assert.ok(seed.length > 0, 'allowlist не может быть пустым');
  for (const entry of seed) {
    assert.equal(
      entry.provider,
      INSTRUMENT_PROVIDER.get(entry.instrument),
      `${entry.instrument}: provider в allowlist не совпадает с провайдером инструмента в asset_instruments_v2`,
    );
    assert.equal(
      entry.provider,
      SOURCE_PROVIDER.get(entry.source),
      `${entry.source}: provider в allowlist не совпадает с отображением source_id → provider`,
    );
    assert.equal(
      pairRejection(entry.instrument, entry.source),
      null,
      `${entry.instrument} / ${entry.source}: ${pairRejection(entry.instrument, entry.source)}`,
    );
  }
});

test('разрешённый источник не открывает инструмент другого провайдера (ecb ≠ Kraken)', () => {
  // Та же комбинация, что и в негативном SQL-сценарии
  // scripts/pg-market-memory-v2-check.mjs: source_id = ecb на ряд Kraken.
  assert.match(
    pairRejection('btc_kraken_xbtusd_daily', 'ecb'),
    /Kraken/,
    'ecb обязан отображаться на ECB и не может открыть ряд Kraken',
  );
  assert.equal(pairRejection('eurusd_ecb_daily', 'ecb'), null, 'положительный пример остаётся разрешённым');
  // Права источника проверяются раньше провайдера: warning не становится
  // разрешением от того, что ряд и провайдер совпали.
  assert.match(pairRejection('eurusd_ecb_daily', 'kraken'), /status=pass и usage=primary/);
  assert.match(pairRejection('eurusd_ecb_daily', 'frankfurter'), /status=pass и usage=primary/);
  // Инструмент, которого нет ни в одной миграции, нельзя «дописать» в allowlist:
  // он не пройдёт и пару, и внешний ключ. BIS живёт только в тестовой фикстуре
  // PostgreSQL-проверки, в репозитории таких миграций нет.
  assert.match(pairRejection('eurusd_bis_reference', 'bis'), /не заведён ни одной миграцией/);
  // Чужой инструмент не проходит и с «правильным» источником своего провайдера.
  assert.match(pairRejection('btc_fred_coinbase', 'fred'), /status=pass и usage=primary/);
});

test('связь инструмент ↔ провайдер ↔ источник закреплена схемой, а не только тестом', () => {
  // Составной ключ (instrument_id, provider) — ряд принадлежит этому провайдеру.
  assert.match(
    migration,
    /foreign key \(instrument_id, provider\)\s+references public\.asset_instruments_v2 \(id, provider\)/,
    'allowlist обязан ссылаться на провайдера инструмента составным ключом',
  );
  // Составной ключ (source_id, provider) — источник реестра отображается на него.
  assert.match(
    migration,
    /foreign key \(source_id, provider\)\s+references public\.market_memory_public_source_providers_v1 \(source_id, provider\)/,
    'allowlist обязан сверять source_id с отображением источник → провайдер',
  );
  assert.match(
    migration,
    /add constraint asset_instruments_v2_id_provider_key unique \(id, provider\)/,
    'составному ключу нужен адрес: уникальность (id, provider) в реестре инструментов',
  );
  assert.match(
    migration,
    /alter table public\.market_memory_public_sources_v1\s+add column if not exists provider text;/,
    'колонка provider обязана добавляться идемпотентно',
  );
  assert.match(
    migration,
    /alter table public\.market_memory_public_sources_v1\s+alter column provider set not null;/,
    'provider в allowlist обязателен',
  );
  // Представление соединяет allowlist не только по id, но и по провайдеру.
  const body = viewBody(migration, 'market_memory_observations_v2');
  assert.match(body, /on allowed\.instrument_id = i\.id\s+and allowed\.provider = i\.provider/,
    'публикация обязана требовать совпадения провайдера, а не только идентификатора ряда');
});

test('отображение источник → провайдер закрыто и не выдумывает источники', () => {
  assert.ok(SOURCE_PROVIDER.size > 0, 'отображение не может быть пустым');
  const instrumentProvidersKnown = new Set(INSTRUMENT_PROVIDER.values());
  for (const [sourceId, provider] of SOURCE_PROVIDER) {
    assert.ok(STATUS_BY_SOURCE.has(sourceId), `${sourceId}: отображение ссылается на источник, которого нет в реестре`);
    assert.ok(instrumentProvidersKnown.has(provider), `${sourceId}: провайдер ${provider} не встречается ни у одного инструмента`);
  }
  assert.match(migration, /alter table public\.market_memory_public_source_providers_v1 enable row level security;/);
  assert.match(migration, /revoke all on public\.market_memory_public_source_providers_v1 from public, anon, authenticated;/);
  assert.match(migration, /grant select on public\.market_memory_public_source_providers_v1 to service_role;/);
  assert.doesNotMatch(migration, /grant [^;]*on public\.market_memory_public_source_providers_v1 to [^;]*anon/i);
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
    frankfurter: 'pass, но transport — не самостоятельный источник данных',
  };
  // BIS с 13.12.2026 — pass + primary (ставки центробанков), правило публикации его
  // пропускает; в allowlist Market Memory он не входит, потому что там ценовые ряды,
  // а ставки — процент, а не цена. Отдельная проверка ниже это и требует.
  assert.equal(publishableSource('bis'), true, 'BIS: pass + primary — правило пропускает');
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

test('каждый ряд allowlist во всех миграциях проходит правило источника', () => {
  const rows = [...allMigrations.matchAll(/insert into public\.market_memory_public_sources_v1[\s\S]*?;/g)]
    .flatMap(([statement]) => allowlistSeed(statement));
  assert.ok(rows.length >= 1, 'ни одна миграция не заполняет allowlist');
  for (const entry of rows) {
    assert.equal(entry.status, 'pass', `${entry.instrument}: в allowlist допустим только статус pass`);
    assert.equal(
      pairRejection(entry.instrument, entry.source),
      null,
      `${entry.instrument}: ${pairRejection(entry.instrument, entry.source)}`,
    );
  }
});

test('валютные ряды ЕЦБ не добавляют источника и получают единицу из словаря', () => {
  const rows = ['eurgbp_ecb_daily', 'eurjpy_ecb_daily'];
  for (const id of rows) {
    assert.equal(pairRejection(id, 'ecb'), null, `${id}: ${pairRejection(id, 'ecb')}`);
    assert.match(allMigrations, new RegExp(`'${id}'`), `ряд ${id} не заводится ни одной миграцией`);
  }
  // Тот же источник, что у EUR/USD: расширение покрытия не открывает новых прав.
  assert.match(fxMigrationText, /'ecb'/, 'ряды ЕЦБ должны ссылаться на источник ecb');
  for (const forbidden of ["'kraken'", "'eia'", "'fred'", "'gold-api'", "'goldprice-dev'"]) {
    assert.ok(!fxMigrationText.includes(forbidden), `миграция валют не должна ссылаться на ${forbidden}`);
  }
  assert.match(fxMigrationText, /gbp_per_eur/, 'единица GBP за 1 EUR объявлена в миграции');
  assert.match(fxMigrationText, /jpy_per_eur/, 'единица JPY за 1 EUR объявлена в миграции');
  for (const unit of ['gbp_per_eur', 'jpy_per_eur']) {
    assert.ok(unitLabels.includes(`${unit}:`), `для единицы ${unit} нет подписи в marketUnits.ts`);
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
  assert.match(body, /join public\.market_memory_public_sources_v1 allowed\s+on allowed\.instrument_id = i\.id\s+and allowed\.provider = i\.provider/,
    'публикация обязана опираться на allowlist и на совпадение провайдера, а не только на enabled');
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

test('публикуется только проверенная ревизия: белый список статусов, а не «всё, кроме pending review»', () => {
  const body = viewBody(migration, 'market_memory_observations_v2');
  assert.match(body, /and r\.status = 'accepted'/, 'ревизия попадает в публикацию только со статусом accepted');
  assert.doesNotMatch(body, /status\s+is\s+distinct\s+from\s+'pending review'/i,
    'чёрный список «всё, кроме pending review» пропустил бы rejected и будущие статусы');
  assert.doesNotMatch(body, /status\s*(<>|!=)\s*'pending review'/i, 'фильтр не может быть отрицанием одного статуса');
  assert.doesNotMatch(body, /status\s+not\s+in\s*\(/i, 'перечисление запрещённых статусов устаревает молча');
});

test('статус accepted — тот же, что разрешает сама таблица ревизий', () => {
  const check = revisionsMigration.match(/check \(status in \(([^)]*)\)\)/i);
  assert.ok(check, 'у таблицы ревизий обязан быть явный список допустимых статусов');
  const allowed = [...check[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
  assert.ok(allowed.includes('accepted'), `в контракте ревизий нет статуса accepted: ${allowed.join(', ')}`);
  assert.ok(!allowed.includes('rejected'), 'отклонённая ревизия не должна попадать в допустимые статусы таблицы');
});

test('без проверенной ревизии публикуется NULL, а не ноль и не исходное значение', () => {
  const body = viewBody(migration, 'market_memory_observations_v2');
  assert.doesNotMatch(body, /coalesce\s*\(\s*r\.revised_value/i, 'отсутствие ревизии нельзя подменять числом');
  assert.doesNotMatch(sqlOnly(body), /r\.original_value/, 'исходное значение не выдаётся за исправленное');
  assert.doesNotMatch(body, /revised_value\s*\*\s*0|0\s*as\s+revised_value/i, 'ноль — не признак отсутствия ревизии');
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
  assert.match(rollback, /drop constraint if exists asset_instruments_v2_id_provider_key/,
    'откат обязан снимать адресный уникальный ключ, иначе повторное применение упадёт на конфликте имён');
  assert.match(rollback, /drop table if exists public\.market_memory_public_source_providers_v1;/,
    'откат обязан удалять отображение источник → провайдер');
  assert.doesNotMatch(rollback, /drop table[^;]*asset_(price_snapshots|instruments|price_revisions)/i,
    'откат не удаляет данные наблюдений');
});
