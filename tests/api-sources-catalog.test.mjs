import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Каталог «Источники API/» — читаемый список сайтов для владельца, разработчика и
 * ИИ-агента. Источник правды — реестр src/data/sourceLicenses.json; эта папка обязана
 * с ним сходиться: идентификатор лежит в нужном файле и с тем же статусом.
 */
const root = fileURLToPath(new URL('../', import.meta.url));
const catalogDir = path.join(root, 'Источники API');

const FILES = {
  readme: 'README.md',
  active: '01-Разрешённые-источники.md',
  candidate: '02-Кандидаты.md',
  denied: '03-Запрещённые-и-выбывшие.md',
  howto: '04-Как-добавить-источник.md',
  open: '05-Открытые-вопросы.md',
};

// Те же подписи, что в SOURCE_LICENSE_STATUS_LABELS (src/data/sourceLicenses.ts):
// JSON-импорт из TS в node:test недоступен без атрибута type, поэтому карта продублирована.
const LABELS = {
  pass: 'текст разрешает',
  warning: 'разрешение с оговоркой',
  'not-verified': 'не подтверждено',
  blocked: 'запрещено',
};

const registry = JSON.parse(await readFile(path.join(root, 'src/data/sourceLicenses.json'), 'utf8'));
const texts = Object.fromEntries(
  await Promise.all(
    Object.entries(FILES).map(async ([key, name]) => [key, await readFile(path.join(catalogDir, name), 'utf8')]),
  ),
);

function targetKey(entry) {
  if (entry.usage === 'candidate') return 'candidate';
  if (entry.usage === 'retired' || entry.status === 'blocked' || entry.usage === 'backup') return 'denied';
  return 'active';
}

function rowFor(id, text) {
  return text.split('\n').find((line) => line.includes(`\`${id}\``)) ?? null;
}

test('the catalog folder exists with all six files in Russian and README links to them', () => {
  assert.match(texts.readme, /Нет лицензии — нет источника/);
  for (const [key, name] of Object.entries(FILES)) {
    if (key === 'readme') continue;
    assert.ok(texts.readme.includes(`](${name})`), `README не ссылается на ${name}`);
    assert.ok(texts[key].length > 1000, `${name} слишком короткий — похоже, пустой`);
  }
  assert.match(texts.howto, /Шаг 0\. Основание показа/);
});

test('every registry source has a row in the right catalog file with the same status', () => {
  for (const entry of registry.sources) {
    const key = targetKey(entry);
    const row = rowFor(entry.id, texts[key]);
    assert.ok(row, `«${entry.id}»: нет строки с идентификатором в ${FILES[key]}`);
    const statusWord = Object.values(LABELS).find((label) => row.includes(label));
    assert.ok(statusWord, `«${entry.id}»: в строке нет статуса (${FILES[key]})`);
    assert.equal(
      statusWord,
      LABELS[entry.status],
      `«${entry.id}»: статус в каталоге «${statusWord}», в реестре «${LABELS[entry.status]}»`,
    );
  }
});

test('the denied list names every retired or blocked source', () => {
  for (const id of ['yahoo', 'stooq', 'moex', 'twelve-data', 'sp500', 'coinbase']) {
    const entry = registry.sources.find((candidate) => candidate.id === id);
    assert.ok(entry, `в реестре нет выбывшего ряда «${id}»`);
    assert.equal(targetKey(entry), 'denied', `«${id}» должен быть в списке запрещённых и выбывших`);
  }
});

test('every open question of the registry is tracked in 05', () => {
  for (const entry of registry.sources) {
    if (!entry.todo) continue;
    assert.ok(texts.open.includes(`\`${entry.id}\``), `открытый шаг «${entry.id}» не записан в ${FILES.open}`);
  }
});
