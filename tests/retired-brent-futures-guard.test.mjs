import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

// Сторож выбывшего фьючерса Brent BZ=F (слот 1, 12.2026). У Yahoo Finance и у
// резерва Stooq нет разрешения на публичное отображение котировок (вердикт
// BLOCKED в реестре лицензий — issue #235), законной замены фьючерсу нет.
// Brent на сайте — только дневной спот U.S. EIA (ряд RBRTE.D, слот 37,
// `brent-spot-eia`). Тест читает исходники и не даёт фьючерсу вернуться молча:
// ни запросом к Yahoo/Stooq, ни плиткой «brent», ни пунктом снимка BZ=F, ни
// строкой в Telegram. Исключения перечислены явно и с причиной.

const root = fileURLToPath(new URL('../', import.meta.url));
const scannedRoots = ['src', 'api', 'supabase/functions', 'scripts', '.github/workflows'];
const extensions = new Set(['.ts', '.tsx', '.js', '.mjs', '.json', '.yml', '.yaml', '.html']);

async function walk(directory) {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === '.local') continue;
      files.push(...await walk(path));
    } else if (extensions.has(extensionOf(entry.name))) {
      files.push(path);
    }
  }
  return files;
}

function extensionOf(name) {
  const index = name.lastIndexOf('.');
  return index === -1 ? '' : name.slice(index);
}

function relativePath(path) {
  return relative(root, path).split('\\').join('/');
}

function isCommentLine(line) {
  const trimmed = line.trim();
  return trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*');
}

/** Где упоминание разрешено и почему. Всё остальное — дефект. */
const ALLOWED = {
  'BZ=F': {
    'src/data/sourceLicenses.json': 'реестр лицензий: строка выбывшего источника Yahoo называет убранный фьючерс и причину',
    'src/lib/retiredSeries.mjs': 'константа выбывших тикеров снимка: фильтр читателей',
    'src/lib/methodology.json': 'пункт методики объясняет, что фьючерс показывался и убран',
    'scripts/update-static-snapshot.mjs': 'контракт `replaces`: первая пересборка заменяет пункт BZ=F на спот EIA; описание прежнего состояния экспорта',
    'scripts/check-snapshot-access.mjs': 'проба доступа строго описывает оба известных состояния публичного RPC (до и после миграции B3)',
    '.github/workflows/snapshot-access.yml': 'комментарий шага проверки конфигурации описывает прежний экспорт до миграции B3',
    'scripts/pg-gold-switch-check.mjs': 'историческая проверка RPC с теми же инструментами, что были в БД до B3',
    'supabase/functions/_shared/slots.ts': 'слот 1 остаётся в реестре как выбывший; номер не переиспользуется',
    'src/components/MarketMemory.tsx': 'подпись архива прогнозов говорит, каким был архивный ряд и что он не пополняется',
    'supabase/functions/update-assets/index.ts': 'метаданные ряда EIA отделяют спот от фьючерса',
  },
  'BZ%3DF': {},
  'brent_yahoo_bzf': {
    'scripts/update-static-snapshot.mjs': 'публикация игнорирует строку выбывшего ряда, которую RPC мог бы ещё отдавать',
    'scripts/pg-gold-switch-check.mjs': 'историческая проверка RPC с теми же инструментами, что были в БД до B3',
  },
  'finance.yahoo.com': {
    'src/data/sourceLicenses.json': 'реестр лицензий: адрес бывшего источника записан как выбывший (blocked); сайт его не запрашивает',
  },
  'query1.finance.yahoo.com': {
    'src/data/sourceLicenses.json': 'реестр лицензий: адрес бывшего источника записан как выбывший (blocked); сайт его не запрашивает',
  },
  'query2.finance.yahoo.com': {
    'src/data/sourceLicenses.json': 'реестр лицензий: адрес бывшего источника записан как выбывший (blocked); сайт его не запрашивает',
  },
  'Brent (фьючерс)': {},
};

/** Подстроки, регистронезависимо: источники без разрешения на показ. */
const ALLOWED_SOURCES = {
  yahoo: {
    'src/data/sourceLicenses.json': 'реестр лицензий: строка выбывшего источника Yahoo — статус blocked и цитата запрета',
    'scripts/update-static-snapshot.mjs': 'идентификаторы выбывших экспортных рядов (sp500_yahoo_gspc, brent_yahoo_bzf)',
    'scripts/pg-gold-switch-check.mjs': 'историческая проверка миграций снимка с Yahoo-рядами',
    'src/lib/methodology.json': 'пункт методики объясняет выбытие фьючерса BZ=F (Yahoo Finance)',
    'supabase/functions/_shared/slots.ts': 'текст слота 1 объясняет, почему слот выбыл',
    'scripts/check-snapshot-access.mjs': 'строка отчёта проба доступа: выбывшие Yahoo-строки игнорируются',
  },
  stooq: {
    'src/data/sourceLicenses.json': 'реестр лицензий: строка выбывшего источника Stooq — разрешения на показ нет',
    'src/lib/methodology.json': 'пункт методики называет Stooq запретным резервом',
    'supabase/functions/_shared/slots.ts': 'текст слота 1 объясняет, почему слот выбыл',
    'supabase/functions/_shared/price-sources.ts': 'сообщение onFailure: другой инструмент (фьючерс) не подставляется',
  },
};

/** Идентификатор актива `brent` (фьючерс) как элемент данных или ключ объекта. */
const ALLOWED_ASSET_ID = {
  'src/data/marketTypes.ts': 'RETIRED_ASSET_IDS: читатели кэша отбрасывают строку выбывшего актива',
  'supabase/functions/_shared/asset-truth.ts': 'SUPPORTED: сверка изменений ещё знает старый ряд — его проверки с фикстурами фьючерса остались в силе, строку кэша удалила миграция',
};

const ASSET_ID_PATTERN = /['"]brent['"]|\bbrent\s*:/;

async function scannedFiles() {
  const files = [];
  for (const directory of scannedRoots) files.push(...await walk(join(root, directory)));
  return files;
}

test('тикер BZ=F и адреса Yahoo не запрашиваются и не показываются нигде, кроме явно разрешённых мест', async () => {
  const offenders = [];
  for (const path of await scannedFiles()) {
    const rel = relativePath(path);
    const lines = (await readFile(path, 'utf8')).split('\n');
    lines.forEach((line, index) => {
      if (isCommentLine(line)) return;
      for (const [needle, allowed] of Object.entries(ALLOWED)) {
        if (line.includes(needle) && !allowed[rel]) offenders.push(`${rel}:${index + 1}: ${needle}`);
      }
    });
  }
  assert.deepEqual(offenders, [], `Фьючерс BZ=F (Yahoo) вернулся в код: ${offenders.join('; ')}`);
});

test('источники Yahoo и Stooq не упоминаются в коде, кроме явно разрешённых мест', async () => {
  const offenders = [];
  for (const path of await scannedFiles()) {
    const rel = relativePath(path);
    const lines = (await readFile(path, 'utf8')).split('\n');
    lines.forEach((line, index) => {
      if (isCommentLine(line)) return;
      for (const [needle, allowed] of Object.entries(ALLOWED_SOURCES)) {
        if (line.toLowerCase().includes(needle) && !allowed[rel]) offenders.push(`${rel}:${index + 1}: ${needle}`);
      }
    });
  }
  assert.deepEqual(offenders, [], `Yahoo/Stooq вернулись в код: ${offenders.join('; ')}`);
});

test('идентификатор актива brent (фьючерс) остался только там, где он нужен, чтобы его не показывать', async () => {
  const offenders = [];
  for (const path of await scannedFiles()) {
    const rel = relativePath(path);
    const lines = (await readFile(path, 'utf8')).split('\n');
    lines.forEach((line, index) => {
      if (!ASSET_ID_PATTERN.test(line) || isCommentLine(line)) return;
      if (ALLOWED_ASSET_ID[rel]) return;
      offenders.push(`${rel}:${index + 1}`);
    });
  }
  assert.deepEqual(offenders, [], `актив brent (фьючерс) используется вне списка исключений: ${offenders.join('; ')}`);
});

test('спот EIA — единственный Brent на каждой поверхности: плитки, стол, CSV, история, снимок, Telegram', async () => {
  const read = path => readFile(join(root, path), 'utf8');
  const heatmap = await read('src/components/MarketHeatmap.tsx');
  assert.match(heatmap, /"brent-spot-eia": \{\s*provider: "U\.S\. Energy Information Administration"/, 'плитка Brent подписана источником U.S. EIA');
  assert.equal(heatmap.includes('yahoo-observation-lag'), false);
  assert.equal(heatmap.includes('brent-stale-status'), false);

  const order = await read('src/data/liveAssets.ts');
  // С 13.12.2026 перед Brent стоят валютные пары ЕЦБ (слоты 38–39), а за ним —
  // энергия EIA (40–41): проверка требует, чтобы Brent шёл рядом с ними, а не
  // вместо них.
  assert.match(order, /'brent-spot-eia', 'wti-cushing-eia', 'henry-hub-eia', 'gold'/);
  const placeholders = await read('src/data/marketTypes.ts');
  assert.match(placeholders, /RETIRED_ASSET_IDS: readonly string\[\] = \['sp500', 'brent'\]/);
  assert.equal(/id: 'brent', name:/.test(placeholders), false, 'заготовка плитки фьючерса удалена');
  assert.match(placeholders, /id: 'brent-spot-eia', name: 'Brent, спот \(EIA\)'/);

  const desk = await read('src/lib/marketDesk.ts');
  assert.match(desk, /DESK_ASSET_IDS = \['usd-eur', 'brent-spot-eia', 'gold', 'btc'\]/);
  const csv = await read('src/lib/chartCsv.ts');
  assert.match(csv, /'brent-spot-eia': 'eia_brent_rbrte_d'/);
  assert.equal(csv.includes('brent_yahoo_bzf'), false);
  const history = await read('src/data/assetPriceHistory.ts');
  assert.match(history, /'brent-spot-eia': 'eia_brent_rbrte_d'/);
  assert.equal(history.includes('brent_yahoo_bzf'), false);

  const retired = await read('src/lib/retiredSeries.mjs');
  assert.match(retired, /RETIRED_SNAPSHOT_TICKERS = \['\^GSPC', 'BZ=F'\]/);
  const series = await read('src/lib/snapshotSeries.mjs');
  // Графики статического снимка: спот EIA, золото и три металла gold-api.com.
  // Выбывших тикеров (BZ=F, ^GSPC) здесь быть не должно.
  for (const file of ['brent.svg', 'gold.svg', 'silver.svg', 'platinum.svg', 'palladium.svg']) {
    assert.match(series, new RegExp(`'${file.replace('.', '\\.')}'`));
  }
  assert.doesNotMatch(series, /BZ=F|GSPC/);

  const telegram = await read('api/telegram/channel/daily-message.js');
  assert.match(telegram, /Текущая котировка недоступна/);
  assert.doesNotMatch(telegram, /ticker: 'RBRTE\.D'/);
  const brief = await read('api/brief-image.js');
  assert.match(brief, /KNOWN_ASSET_IDS = \['usd-eur', 'brent-spot-eia', 'gold', 'btc'\]/);
  assert.match(brief, /'brent-spot-eia' \? 'eia_brent_rbrte_d'/);
  const charts = await read('scripts/build-static-market-charts.mjs');
  assert.equal(charts.includes("'BZ=F'"), false);
  const heartbeat = await read('scripts/snapshot-heartbeat.mjs');
  assert.equal(heartbeat.includes('brent_yahoo_bzf'), false);
});

test('контракт данных, план писателя и реестр источников знают только спот EIA', async () => {
  const read = path => readFile(join(root, path), 'utf8');
  const contract = await read('supabase/functions/_shared/data-contract.ts');
  assert.match(contract, /id: 'brent-spot-eia'/);
  assert.equal(/id: 'brent',/.test(contract), false, 'контракт фьючерса brent должен быть удалён');
  const writer = await read('supabase/functions/update-assets/index.ts');
  assert.equal(writer.includes('fetchYahoo'), false, 'писатель не должен запрашивать Yahoo');
  assert.equal(writer.includes('fetchStooq'), false, 'писатель не должен запрашивать Stooq');
  assert.equal(/['"]price\.brent['"]/.test(writer), false, 'в плане записи не должно быть слота 1 (price.brent — без -spot-eia)');
  const sources = await read('supabase/functions/_shared/price-sources.ts');
  assert.equal(/sourceId:\s*["'](yahoo|stooq)["']/.test(sources), false, 'в реестре источников нет Yahoo и Stooq');
  assert.equal(/assets:\s*\[[^\]]*'brent'/.test(sources), false, 'источники не кормят актив brent');
  const slots = await read('supabase/functions/_shared/slots.ts');
  assert.match(slots, /number:\s*1,\s*\n\s*id:\s*'price\.brent'[\s\S]{0,200}?retired:\s*true/, 'слот 1 должен быть помечен выбывшим');
  assert.match(slots, /number: 37, id: 'price\.brent-spot-eia', section: 'Ключевые активы'/, 'слот 37 — действующий слот спота EIA');
  assert.doesNotMatch(slots, /number: 37,[^\n]*retired:\s*true/, 'слот 37 не может быть выбывшим');
});
