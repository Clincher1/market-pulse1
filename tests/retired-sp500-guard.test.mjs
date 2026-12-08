import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile, stat } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

// Сторож выбывшего S&P 500 (слот 2, 12.2026). У владельца индекса нет
// разрешения на публичное отображение котировок, законной замены нет, поэтому
// актив убран с сайта вместе со всеми производными показами. Тест читает
// исходники и не даёт ряду вернуться молча — ни запросом к Yahoo, ни плиткой,
// ни пунктом снимка, ни строкой в Telegram. Исключения перечислены явно и
// с причиной: всё, что не в списке, — дефект.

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

/** Где упоминание разрешено и почему. Всё остальное — дефект. */
const ALLOWED = {
  '^GSPC': {
    'src/lib/retiredSeries.mjs': 'константа выбывших тикеров снимка: фильтр читателей',
    'scripts/check-snapshot-access.mjs': 'проверка публичного RPC: функция в БД пока ещё экспортирует ряд (миграция не применялась)',
    'scripts/pg-gold-switch-check.mjs': 'проверка схемы/RPC с теми же тремя инструментами, что и в БД',
    '.github/workflows/snapshot-access.yml': 'комментарий шага проверки конфигурации описывает прежний экспорт (до миграции B3, когда функция ещё отдаёт ^GSPC)',
  },
  '%5EGSPC': {},
  'sp500_yahoo_gspc': {
    'scripts/update-static-snapshot.mjs': 'публикация игнорирует строку выбывшего ряда, которую RPC ещё отдаёт',
    'scripts/check-snapshot-access.mjs': 'проба доступа сверяет факт БД (RPC отдаёт три строки) с публикацией (две); сама ничего не запрашивает и не показывает',
    'scripts/pg-gold-switch-check.mjs': 'проверка схемы/RPC с теми же тремя инструментами, что и в БД',
  },
};

/** Идентификатор актива `sp500` как элемент данных (в кавычках или как ключ объекта). */
const ALLOWED_ASSET_ID = {
  'src/data/sourceLicenses.json': 'реестр лицензий: строка выбывшего ряда S&P 500 — причина выбытия и цитата правообладателя',
  'src/data/marketTypes.ts': 'RETIRED_ASSET_IDS: читатели кэша отбрасывают строку выбывшего актива',
  'src/components/MarketMemory.tsx': 'RETIRED_ARCHIVE_ASSETS: записи архива по выбывшему активу не показываются',
  'supabase/functions/_shared/slots.ts': 'слот 2 остаётся в реестре как выбывший; номер не переиспользуется',
  'supabase/functions/classify-events-v2-shadow/index.ts': 'теневой классификатор новостей: словарь влияния, котировки не запрашивает и не показывает',
  'scripts/update-static-snapshot.mjs': 'см. sp500_yahoo_gspc',
  'scripts/pg-gold-switch-check.mjs': 'см. sp500_yahoo_gspc',
};

/**
 * Построчные исключения для идентификатора актива: разрешена не строка целиком,
 * а конкретный вид строки. Сейчас это единственный случай — воспроизведение
 * действующего в Production CHECK-констрейнта `asset_key` в фикстуре схемы:
 * миграции хранят значение `sp500` и после выбытия слота 2, а фикстура обязана
 * повторять схему, иначе проверка контракта проверяет не то.
 */
const ASSET_ID_LINE_EXCEPTIONS = {
  'scripts/pg-market-memory-v2-fixture.mjs': (line) => /CHECK \(asset_key = ANY \(ARRAY\[/.test(line),
};

function relativePath(path) {
  return relative(root, path).split('\\').join('/');
}

function isCommentLine(line) {
  const trimmed = line.trim();
  return trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*');
}

async function scannedFiles() {
  const files = [];
  for (const directory of scannedRoots) files.push(...await walk(join(root, directory)));
  return files;
}

test('тикер ^GSPC не запрашивается и не показывается нигде, кроме явно разрешённых мест', async () => {
  const offenders = [];
  for (const path of await scannedFiles()) {
    const rel = relativePath(path);
    const text = await readFile(path, 'utf8');
    for (const [needle, allowed] of Object.entries(ALLOWED)) {
      if (text.includes(needle) && !allowed[rel]) offenders.push(`${rel}: ${needle}`);
    }
  }
  assert.deepEqual(offenders, [], `Yahoo ^GSPC вернулся в код: ${offenders.join('; ')}`);
});

test('идентификатор актива sp500 остался только там, где он нужен, чтобы его не показывать', async () => {
  const offenders = [];
  const pattern = /['"]sp500['"]|\bsp500\s*:/;
  for (const path of await scannedFiles()) {
    const rel = relativePath(path);
    const text = await readFile(path, 'utf8');
    if (!pattern.test(text)) continue;
    if (ALLOWED_ASSET_ID[rel]) continue;
    const lineException = ASSET_ID_LINE_EXCEPTIONS[rel];
    if (!lineException) {
      offenders.push(rel);
      continue;
    }
    const badLines = text.split('\n')
      .map((line, index) => ({ line, number: index + 1 }))
      .filter(({ line }) => pattern.test(line) && !lineException(line));
    if (badLines.length) offenders.push(...badLines.map(({ number }) => `${rel}:${number}`));
  }
  assert.deepEqual(offenders, [], `актив sp500 используется вне разрешённых строк: ${offenders.join('; ')}`);
});

test('фикстура Market Memory упоминает выбывший актив только в CHECK-констрейнте и не создаёт таких строк', async () => {
  const fixture = await readFile(join(root, 'scripts/pg-market-memory-v2-fixture.mjs'), 'utf8');
  const mentioned = fixture.split('\n')
    .map((line, index) => ({ line, number: index + 1 }))
    .filter(({ line }) => /['"]sp500['"]/.test(line));
  assert.ok(mentioned.length > 0, 'ожидалось упоминание значения в CHECK-констрейнте — проверка не должна быть пустой');
  for (const { line, number } of mentioned) {
    assert.match(line, /CHECK \(asset_key = ANY \(ARRAY\[/, `fixture:${number}: sp500 вне CHECK-констрейнта`);
  }
  for (const name of ['pg-market-memory-v2-check.mjs', 'pg-market-memory-v2-plan.mjs']) {
    const text = await readFile(join(root, 'scripts', name), 'utf8');
    assert.equal(/['"]sp500['"]/.test(text), false, `${name} создаёт или упоминает выбывший актив`);
  }
});

test('видимый текст интерфейса и описания страниц не называют S&P 500 действующим инструментом', async () => {
  const offenders = [];
  for (const path of await scannedFiles()) {
    const rel = relativePath(path);
    if (!rel.startsWith('src/')) continue;
    const text = await readFile(path, 'utf8');
    const lines = text.split('\n');
    lines.forEach((line, index) => {
      if (!/S&P 500|S&amp;P 500/.test(line)) return;
      if (rel === 'src/lib/methodology.json' && line.includes('Индекс S&P 500 не показывается')) return;
      if (rel === 'src/data/sourceLicenses.json') return; // реестр лицензий: ряд назван выбывшим, цитата запрета — часть публичной страницы
      if (rel.endsWith('.json') || !isCommentLine(line)) offenders.push(`${rel}:${index + 1}`);
    });
  }
  assert.deepEqual(offenders, [], `S&P 500 упомянут как действующий инструмент: ${offenders.join('; ')}`);
});

test('файл графика sp500.svg удалён из репозитория, workflow его не собирает и не коммитит', async () => {
  await assert.rejects(stat(join(root, 'public/snapshot-charts/sp500.svg')));
  for (const name of await readdir(join(root, '.github/workflows'))) {
    if (!name.endsWith('.yml') && !name.endsWith('.yaml')) continue;
    const text = await readFile(join(root, '.github/workflows', name), 'utf8');
    assert.equal(/sp500/i.test(text), false, `.github/workflows/${name} всё ещё упоминает sp500`);
  }
  const charts = await readFile(join(root, 'scripts/build-static-market-charts.mjs'), 'utf8');
  assert.equal(charts.includes('sp500.svg'), false);
  const staticDocument = await readFile(join(root, 'scripts/static-document.mjs'), 'utf8');
  assert.equal(staticDocument.includes('sp500.svg'), false);
});

test('контракт данных, план писателя и реестр квот не знают S&P 500 как действующий ряд', async () => {
  const contract = await readFile(join(root, 'supabase/functions/_shared/data-contract.ts'), 'utf8');
  assert.equal(/id:\s*'sp500'/.test(contract), false, 'контракт sp500 должен быть удалён');
  const writer = await readFile(join(root, 'supabase/functions/update-assets/index.ts'), 'utf8');
  assert.equal(writer.includes('fetchSp500'), false, 'писатель не должен запрашивать S&P 500');
  assert.equal(writer.includes('price.sp500'), false, 'в плане записи не должно быть слота 2');
  assert.equal(writer.includes('GSPC'), false);
  const sources = await readFile(join(root, 'supabase/functions/_shared/price-sources.ts'), 'utf8');
  assert.equal(/assets:\s*\[[^\]]*'sp500'/.test(sources), false, 'в реестре квот Yahoo кормит только Brent');
  const slots = await readFile(join(root, 'supabase/functions/_shared/slots.ts'), 'utf8');
  assert.match(slots, /number:\s*2,\s*\n\s*id:\s*'price\.sp500'[\s\S]{0,200}?retired:\s*true/, 'слот 2 должен быть помечен выбывшим');
});
