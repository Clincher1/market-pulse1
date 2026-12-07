import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile, stat } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

// Сторож выбывших данных Мосбиржи (слоты 9, 10, 11, 15, 16, 18, 19; 12.2026).
// ПАО «Московская Биржа» ответило владельцу проекта: использование биржевой
// информации допускается только через подключение коммерческого продукта —
// независимо от того, коммерческий проект или нет (реестр лицензий, #235;
// задача удаления — #236). Платные продукты проект не подключает, поэтому
// всё, что приходит из ISS (`iss.moex.com`), убрано с сайта: индексы IMOEX и
// RGBI (значения и история), кривая доходности ОФЗ (ZCYC), биржевые пары
// CNYRUB_TOM и GLDRUB_TOM, производные «премия за срок» и «наклон кривой».
//
// Тест читает исходники и не даёт рядам вернуться молча — ни запросом к
// бирже, ни плиткой, ни пунктом снимка, ни видимым текстом. Исключения
// перечислены явно и с причиной: всё, что не в списке, — дефект.
//
// Что сознательно остаётся: CA-бандл `certs/moex-ca-bundle.pem` (Russian
// Trusted Root CA). Он подключён к `/api/russia-*` через `NODE_EXTRA_CA_CERTS`
// и может требоваться для TLS к cbr.ru; имя файла менять нельзя, пока на него
// ссылается настройка окружения Vercel. Проверяется только срок сертификатов
// в самом бандле, без «живой» цепочки iss.moex.com.

const root = fileURLToPath(new URL('../', import.meta.url));
const scannedRoots = ['src', 'api', 'supabase/functions', 'scripts', '.github/workflows'];
const extensions = new Set(['.ts', '.tsx', '.js', '.mjs', '.json', '.yml', '.yaml', '.html', '.sh']);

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

function isCommentLine(line, rel) {
  const trimmed = line.trim();
  if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) return true;
  // Bash: строки, начинающиеся с «#» (shebang в том числе).
  if (rel.endsWith('.sh')) return trimmed.startsWith('#');
  return false;
}

async function scannedFiles() {
  const files = [];
  for (const directory of scannedRoots) files.push(...await walk(join(root, directory)));
  return files;
}

/** Хост биржи и её инструменты: не должны встречаться ни в коде, ни в комментариях. */
const HOST_AND_INSTRUMENT_NEEDLES = ['iss.moex.com', 'www.moex.com', 'fetchMoex', 'GLDRUB', 'CNYRUB', 'parseIssHistory'];

/** Хост и инструменты разрешены только в выбывших записях реестра (пояснение в заметке). */
const ALLOWED_HOST_AND_INSTRUMENT = {
  'src/data/sourceLicenses.json': 'реестр лицензий: строка выбывшего источника — ссылка на уведомление правообладателя; данные не запрашиваются',
  'supabase/functions/_shared/slots.ts': 'выбывшие слоты 11 и 16: в заметке назван инструмент, который больше не запрашивается (CNYRUB_TOM, GLDRUB_TOM)',
};

/**
 * Имена и идентификаторы рядов: в строках-не-комментариях допустимы только там,
 * где ряд прямо называется выбывшим. Комментарии не ограничиваются: объяснение,
 * почему ряда нет, — часть кода.
 */
const SERIES_PATTERN = /IMOEX|RGBI|Мосбирж|МосБирж|мосбирж|['"](imoex|rgbi|ofz-10y|gold-moex|cny-rub-moex)['"]|zcyc/i;

const ALLOWED_SERIES_LINE = [
  { file: 'supabase/functions/_shared/slots.ts', test: /retired:\s*true|id:\s*'ru\.(imoex|rgbi|cny-rub-moex|ofz-10y|gold-moex)'|id:\s*'history\.(imoex|rgbi)'|title:\s*'[^']*слот выбыл|note:\s*'Слот выбыл 12\.2026/ },
  { file: 'src/components/RussiaBusiness.tsx', test: /WITHDRAWN_INDICATOR_IDS = new Set\(\['imoex', 'rgbi', 'cny-rub-moex', 'ofz-10y', 'gold-moex'\]\)/ },
  { file: 'src/data/russiaHistory.ts', test: /WITHDRAWN_HISTORY_SERIES_IDS: ReadonlySet<string> = new Set\(\['imoex', 'rgbi'\]\)/ },
  { file: 'src/lib/methodology.json', test: /не показываются с декабря 2026 года/ },
  { file: 'api/russia-history.js', test: /здесь не показываются: сайт не использует данные Мосбиржи/ },
];

test('хост iss.moex.com и инструменты биржи не встречаются нигде, кроме заметок выбывших слотов', async () => {
  const offenders = [];
  for (const path of await scannedFiles()) {
    const rel = relativePath(path);
    const text = await readFile(path, 'utf8');
    for (const needle of HOST_AND_INSTRUMENT_NEEDLES) {
      if (!text.includes(needle)) continue;
      if (ALLOWED_HOST_AND_INSTRUMENT[rel]) continue;
      offenders.push(`${rel}: ${needle}`);
    }
  }
  assert.deepEqual(offenders, [], `данные Мосбиржи вернулись в код: ${offenders.join('; ')}`);
});

test('ряды Мосбиржи названы в коде только как выбывшие, а не как действующие', async () => {
  const offenders = [];
  for (const path of await scannedFiles()) {
    const rel = relativePath(path);
    const lines = (await readFile(path, 'utf8')).split('\n');
    lines.forEach((line, index) => {
      if (!SERIES_PATTERN.test(line)) return;
      if (isCommentLine(line, rel)) return;
      const allowed = ALLOWED_SERIES_LINE.find((entry) => entry.file === rel);
      if (allowed && allowed.test.test(line)) return;
      if (rel === 'src/lib/methodology.json') return; // JSON: строка проверена выше по абзацу целиком
      if (rel === 'src/data/sourceLicenses.json') return; // реестр лицензий: ряды названы как выбывшие, с причиной и цитатой
      offenders.push(`${rel}:${index + 1}`);
    });
  }
  assert.deepEqual(offenders, [], `ряд Мосбиржи используется как действующий: ${offenders.join('; ')}`);
});

test('абзац методики про Мосбиржу — только объяснение удаления, без обещания показать ряд', async () => {
  const methodology = JSON.parse(await readFile(join(root, 'src/lib/methodology.json'), 'utf8'));
  const paragraphs = methodology.sections.flatMap((section) => section.paragraphs);
  const mentioning = paragraphs.filter((text) => SERIES_PATTERN.test(text));
  assert.equal(mentioning.length, 1, 'ровно один абзац методики говорит о Мосбирже');
  assert.match(mentioning[0], /не показываются с декабря 2026 года/);
  assert.match(mentioning[0], /коммерческого продукта/);
  assert.doesNotMatch(mentioning[0], /источник данных Мосбирж|котировки Мосбиржи показываются/);
});

test('реестр: слоты 9, 10, 11, 15, 16, 18, 19 выбыли, источник moex не кормит ни один слот', async () => {
  const slots = await readFile(join(root, 'supabase/functions/_shared/slots.ts'), 'utf8');
  for (const [number, id] of [[9, 'ru.imoex'], [10, 'ru.rgbi'], [11, 'ru.cny-rub-moex'], [15, 'ru.ofz-10y'], [16, 'ru.gold-moex'], [18, 'history.imoex'], [19, 'history.rgbi']]) {
    const pattern = new RegExp(`number:\\s*${number},\\s*\\n\\s*id:\\s*'${id.replace('.', '\\.')}'[\\s\\S]{0,260}?retired:\\s*true`);
    assert.match(slots, pattern, `слот ${number} (${id}) должен быть помечен выбывшим`);
  }
  assert.equal(/\bid:\s*'moex'/.test(slots), false, 'ни один слот (даже выбывший) не должен ссылаться на источник moex');
  const { SLOTS, slotsForSource, sourcesInUse } = await import('../supabase/functions/_shared/slots.ts');
  assert.equal(SLOTS.filter((slot) => slot.retired).length, 9, 'выбывших слотов: 1, 2 и семь слотов Мосбиржи');
  assert.deepEqual(slotsForSource('moex'), []);
  assert.equal(sourcesInUse().includes('moex'), false);
});

test('API России не запрашивает биржу и не отдаёт её ряды: в задачах только cbr.ru', async () => {
  for (const rel of ['api/russia-insights.js', 'api/russia-history.js']) {
    const text = await readFile(join(root, rel), 'utf8');
    assert.equal(/moex/i.test(text.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '')), false, `${rel}: код (не комментарий) упоминает moex`);
    assert.equal(/ofz|zcyc|GLDRUB|CNYRUB/i.test(text.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/'[^'\n]*'|"[^"\n]*"|\n/g, '')), false, `${rel}: код упоминает инструменты биржи`);
  }
  const insights = await readFile(join(root, 'api/russia-insights.js'), 'utf8');
  const hosts = [...insights.matchAll(/host:\s*'([^']+)'/g)].map((match) => match[1]);
  assert.ok(hosts.length >= 5, 'в снимке «Россия» задачи только Банка России (курсы — из списка валют, ещё четыре — явно)');
  assert.deepEqual([...new Set(hosts)], ['www.cbr.ru'], 'единственный хост задач — cbr.ru');
  assert.equal(insights.includes("export function pickOfz10y"), false);
  assert.equal(insights.includes("export function extractCurve"), false);
  assert.equal(insights.includes("export function moexAsOf"), false);
  assert.equal(insights.includes("export function pickPreviousClose"), false);
  const history = await readFile(join(root, 'api/russia-history.js'), 'utf8');
  assert.equal(history.includes("id: 'imoex'"), false);
  assert.equal(history.includes("id: 'rgbi'"), false);
  assert.equal(history.includes('export function parseIssHistory'), false);
});

test('самопроверка prod-контракта ждёт семь индикаторов ЦБ и не ждёт ряды биржи', async () => {
  const selfcheck = await readFile(join(root, 'supabase/functions/selfcheck/index.ts'), 'utf8');
  const block = selfcheck.slice(selfcheck.indexOf('const expected: Array<[string, string]> = ['), selfcheck.indexOf('const expected: Array<[string, string]> = [') + 900);
  const end = block.indexOf('];');
  const expected = block.slice(0, end);
  const ids = [...expected.matchAll(/\['([a-z0-9-]+)',\s*'/g)].map((match) => match[1]);
  assert.deepEqual(ids, ['usd-rub', 'eur-rub', 'cny-rub-cbr', 'key-rate', 'ruonia', 'reserves', 'inflation']);
  assert.doesNotMatch(selfcheck, /\b(imoex|rgbi):\s*7,/);
});

test('удалённые файлы не вернулись: компонент кривой ОФЗ, живая проверка цепочки iss.moex.com', async () => {
  for (const rel of ['src/components/OfzCurve.tsx', 'scripts/check-moex-certificate-expiry.sh', '.github/workflows/check-moex-certificate-expiry.yml']) {
    await assert.rejects(stat(join(root, rel)), `${rel} не должен существовать`);
  }
  const sources = (await walk(join(root, 'src'))).map(relativePath);
  assert.equal(sources.some((rel) => /OfzCurve|Ofz/.test(rel)), false, 'в src/ не должно быть компонентов кривой ОФЗ');
  const spreads = await readFile(join(root, 'src/lib/spreads.ts'), 'utf8');
  assert.equal(/ofz-premium|curve-slope|curvePoint/.test(spreads), false, 'производные по кривой ОФЗ убраны');
  assert.match(spreads, /export type SpreadId = 'real-rate';/);
});

test('CA-бандл Russian Trusted Root CA остаётся: файл, настройка Vercel, тест и недельная проверка срока на месте', async () => {
  await stat(join(root, 'certs/moex-ca-bundle.pem'));
  await stat(join(root, 'tests/moex-ca-bundle.test.mjs'));
  const vercel = JSON.parse(await readFile(join(root, 'vercel.json'), 'utf8'));
  const includes = JSON.stringify(vercel);
  assert.ok(includes.includes('certs/moex-ca-bundle.pem'), 'vercel.json включает бандл в функции');
  const workflow = await readFile(join(root, '.github/workflows/check-ca-bundle-expiry.yml'), 'utf8');
  assert.ok(workflow.includes('scripts/check-ca-bundle-expiry.sh'));
  assert.equal(/iss\.moex\.com/.test(workflow), false);
  const script = await readFile(join(root, 'scripts/check-ca-bundle-expiry.sh'), 'utf8');
  assert.equal(/s_client|openssl s_client|iss\.moex\.com/.test(script), false, 'проверяется только бандл, без живой цепочки биржи');
  assert.match(script, /certs\/moex-ca-bundle\.pem/);
});
