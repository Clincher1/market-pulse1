import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

/**
 * Сторож для политики использования данных: docs/SOURCE-USAGE-POLICY.md.
 *
 * Тест ловит три класса расхождений, которые уже случались в проекте:
 * 1) реестр и документ разошлись — в матрице нет источника, который есть в реестре;
 * 2) в матрице потерян сценарий или статус написан вне словаря;
 * 3) публичный архив объявлен разрешённым там, где права на датасет нет
 *    (показ ≠ архив, письма это прямо оговаривают).
 */

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
// Цитаты в документах переносятся по строкам и помечены «> »; для сверки
// дословности убираем разметку цитаты и схлопываем пробелы.
const flatten = (text) => text.replace(/^\s*>\s?/gm, '').replace(/\s+/g, ' ');

const registry = JSON.parse(await read('src/data/sourceLicenses.json'));
const policy = await read('docs/SOURCE-USAGE-POLICY.md');

const SCENARIOS = [
  'Получение данных',
  'Внутреннее хранение',
  'Публичное отображение live',
  'Публичные графики',
  'Расчёт производных показателей',
  'Публичная историческая база',
  'Скачивание исходных данных',
  'Собственный публичный API',
  'Коммерческое использование',
];

// Словарь статусов сценария; «НП до письма» — не подтверждено и ждёт ответа.
const ALLOWED = new Set(['П', 'ПО', 'НП', 'З', 'н/п', 'НП до письма']);

// Поставщики, для которых матрица расписана полностью, по разделам «### 4.x».
const FOCUS = [
  { heading: /^### 4\.1 Kraken/m, id: 'kraken', name: 'Kraken' },
  { heading: /^### 4\.2 gold-api\.com/m, id: 'gold-api', name: 'gold-api.com' },
  { heading: /^### 4\.3 GoldPrice\.dev/m, id: 'goldprice-dev', name: 'GoldPrice.dev' },
];

function section(text, headingPattern) {
  const start = text.search(headingPattern);
  if (start < 0) return null;
  const rest = text.slice(start + 1);
  const next = rest.search(/^### 4\./m);
  return next < 0 ? text.slice(start) : text.slice(start, start + 1 + next);
}

function scenarioRows(block) {
  const rows = new Map();
  for (const line of block.split('\n')) {
    if (!line.startsWith('|')) continue;
    const cells = line.split('|').map((cell) => cell.trim());
    const name = cells[1] ?? '';
    if (!SCENARIOS.includes(name)) continue;
    rows.set(name, (cells[2] ?? '').replace(/\*\*/g, '').trim());
  }
  return rows;
}

test('политика использования данных существует и держит обязательные разделы', () => {
  for (const marker of [
    'Политика использования данных',
    '## 2. Словарь: статусы сценариев',
    '## 3. Три уровня доступа к данным',
    '## 5. Kraken: отдельный вывод по двум письмам',
    '## 6. Live-показ против публичного архива',
    '## 7. Что требует письменного подтверждения',
    '## 8. Критерии выбора нового поставщика золота, серебра, платины и палладия',
  ]) {
    assert.ok(policy.includes(marker), `в docs/SOURCE-USAGE-POLICY.md нет раздела «${marker}»`);
  }
});

test('каждый источник реестра упомянут в матрице сценариев', () => {
  for (const entry of registry.sources) {
    assert.ok(
      policy.includes(`\`${entry.id}\``),
      `источник «${entry.id}» есть в src/data/sourceLicenses.json, но не разобран в docs/SOURCE-USAGE-POLICY.md`,
    );
  }
});

test('у основных поставщиков расписаны все девять сценариев и статусы из словаря', () => {
  for (const { heading, name } of FOCUS) {
    const block = section(policy, heading);
    assert.ok(block, `в политике нет раздела ${name}`);
    const rows = scenarioRows(block);
    for (const scenario of SCENARIOS) {
      const status = rows.get(scenario);
      assert.ok(status, `${name}: нет строки «${scenario}»`);
      assert.ok(ALLOWED.has(status), `${name}: «${scenario}» — статус «${status}» вне словаря`);
    }
  }
});

test('права на публичный архив не приписываются там, где его нет', () => {
  for (const { heading, id, name } of FOCUS) {
    const rows = scenarioRows(section(policy, heading));
    const archive = rows.get('Публичная историческая база');
    assert.ok(
      archive === 'З' || archive === 'НП',
      `${name} (${id}): «Публичная историческая база» не может быть «${archive}» — ни одно письмо не даёт права на датасет`,
    );
    const entry = registry.sources.find((candidate) => candidate.id === id);
    assert.notEqual(
      entry.status,
      'pass',
      `«${id}» не может быть pass, пока публичный показ подтверждён пересказом, а не дословным текстом`,
    );
  }
});

test('дословные письма поставщиков лежат в репозитории', async () => {
  const kraken = flatten(await read('docs/source-research/kraken-support-2026-12-06.md'));
  assert.match(kraken, /Larry/, 'в письме Kraken не указан отправитель');
  assert.match(kraken, /06\.12\.2026/, 'в письме Kraken не указана дата');
  assert.match(
    kraken,
    /Displaying market data would be permitted thus this would not require a license or written approval/,
    'дословная цитата письма Kraken потеряна',
  );
  assert.match(
    kraken,
    /remain for your own benefit/,
    'в письме Kraken потеряна оговорка «for your own benefit» — без неё разрешение читается шире, чем дано',
  );

  const goldApi = flatten(await read('docs/source-research/gold-api-permission.md'));
  assert.match(
    goldApi,
    /You may display prices on your website, store the data you pull in from the API, display charts and calculate changes/,
    'дословная цитата письма gold-api.com потеряна',
  );
  assert.match(goldApi, /6 запросов в секунду/, 'у письма gold-api.com потерян лимит 6 запросов в секунду');
});

test('черновик уточняющего письма в Kraken существует и помечен как неотправленный', async () => {
  const draft = flatten(await read('docs/source-research/kraken-public-display-clarification-draft.md'));
  assert.match(draft, /Не отправлено/i, 'черновик письма должен быть явно помечен как неотправленный');
  assert.match(draft, /public website where anonymous visitors/, 'в письме нет вопроса о публичном сайте');
  assert.match(draft, /Download CSV/, 'в письме нет вопроса о CSV графика');
});
