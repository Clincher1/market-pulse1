import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildSnapshot, fetchStaticSnapshotExport, snapshotExportState, updateSnapshot } from '../scripts/update-static-snapshot.mjs';
import { SNAPSHOT_MAX_AGE_DAYS } from '../src/lib/snapshotSeries.mjs';

// 12.2026: фьючерс BZ=F (Yahoo Finance, вердикт BLOCKED в реестре лицензий —
// issue #235) убран из статического снимка. Brent в снимке — дневной спот
// U.S. EIA, серия RBRTE.D (public domain при видимой атрибуции), тикер пункта
// «RBRTE.D». Золото не менялось.
//
// Фикстуры детерминированы и не читают живой файл: прежний снимок бывает в двух
// состояниях — до первой пересборки (пункт BZ=F) и после (пункт RBRTE.D).
// Сборщик обязан корректно работать в обоих: в первом — по явно описанному
// пути замены (`replaces` в контракте), во втором — по обычной сверке контракта.
const EIA_SOURCE_URL = 'https://api.eia.gov/v2/petroleum/pri/spt/data/';
const EIA_SOURCE_PAGE = 'https://www.eia.gov/dnav/pet/hist/RBRTED.htm';
const GOLD_SOURCE = { name: 'gold-api.com', url: 'https://api.gold-api.com/price/XAU' };
const EIA_SOURCE = { name: 'U.S. EIA', url: EIA_SOURCE_PAGE };
const BZ_SOURCE = { name: 'Yahoo Finance', url: 'https://query1.finance.yahoo.com/v8/finance/chart/BZ%3DF?range=1y&interval=1d' };
const exportedAt = '2026-11-22T07:15:49.790667Z';
const now = new Date('2026-11-22T07:15:50Z');
const previousExportedAt = '2026-11-22T06:25:25.816306Z';

const goldItem = {
  ticker: 'XAU', instrument: 'Золото, спот XAU/USD', value: '3530.0000000000', unit: 'USD за тройскую унцию',
  observedAt: '2026-11-21T07:09:39.000000Z',
  basis: 'Дневное наблюдение gold-api.com: спот XAU/USD, момент котировки.',
  source: GOLD_SOURCE,
};
// Снимок после пересборки: пункт спота EIA на месте.
// Серебро, платина и палладий: собственные наблюдения gold-api.com. В прежнем
// снимке их ещё нет (публикация начинается этой правкой), поэтому контракт
// сравнивается только с теми пунктами, которые уже были.
const metalItems = [
  { ticker: 'XAG', instrument: 'Серебро, спот XAG/USD', value: '30.1420000000', url: 'https://api.gold-api.com/price/XAG' },
  { ticker: 'XPT', instrument: 'Платина, спот XPT/USD', value: '1371.7600000000', url: 'https://api.gold-api.com/price/XPT' },
  { ticker: 'XPD', instrument: 'Палладий, спот XPD/USD', value: '939.6700000000', url: 'https://api.gold-api.com/price/XPD' },
].map(metal => ({
  ticker: metal.ticker, instrument: metal.instrument, value: metal.value,
  unit: 'USD за тройскую унцию', observedAt: '2026-11-21T07:10:02.000000Z',
  basis: 'Датированное наблюдение gold-api.com: последняя полученная котировка за UTC-сутки, не официальный close.',
  source: { name: 'gold-api.com', url: metal.url },
}));
const previousEia = {
  schemaVersion: 1, exportedAt: previousExportedAt,
  items: [
    {
      ticker: 'RBRTE.D', instrument: 'Brent, спот (EIA)', value: '89.0000000000', unit: 'USD за баррель',
      observedAt: '2026-11-18',
      basis: 'Дневное наблюдение U.S. EIA, серия RBRTE.D (Europe Brent Spot Price FOB): дата дня наблюдения без времени; издатель публикует точку с отставанием около недели.',
      source: EIA_SOURCE,
    },
    goldItem,
    ...metalItems,
  ],
  series: { 'RBRTE.D': [], XAU: [], XAG: [], XPT: [], XPD: [] },
};
// Снимок до пересборки: пункт фьючерса BZ=F, который контракт EIA заменяет.
const previousFutures = {
  schemaVersion: 1, exportedAt: previousExportedAt,
  items: [
    {
      ticker: 'BZ=F', instrument: 'Brent, фьючерс ближайшего месяца NYMEX', value: '91.6299972534', unit: 'USD за баррель',
      observedAt: '2026-11-20',
      basis: 'Дневное наблюдение Yahoo Finance BZ=F, дата торговой сессии без времени; текущий незакрытый день исключён. Не спотовая цена Brent.',
      source: BZ_SOURCE,
    },
    goldItem,
    ...metalItems,
  ],
  series: { 'BZ=F': [], XAU: [], XAG: [], XPT: [], XPD: [] },
};

function eiaRow(overrides = {}) {
  return {
    id: 'eia_brent_rbrte_d', symbol: 'RBRTE.D', provider: 'eia',
    instrumentType: 'commodity_spot', unit: 'usd_per_barrel', currency: 'USD', frequency: 'daily',
    value: '89.9499969482', observationDate: '2026-11-18', priceTimestamp: '2026-11-18T00:00:00.000000Z',
    sourceUrl: EIA_SOURCE_URL, ...overrides,
  };
}
function goldRow(overrides = {}) {
  return {
    id: 'gold_api_xau_observed_daily', symbol: 'XAU', provider: 'gold-api.com',
    instrumentType: 'commodity_spot', unit: 'usd_per_troy_ounce', currency: 'USD', frequency: 'daily',
    value: '3539.0000000000', observationDate: '2026-11-22', priceTimestamp: '2026-11-22T07:09:39.000000Z',
    sourceUrl: GOLD_SOURCE.url, ...overrides,
  };
}
function metalRow(symbol, overrides = {}) {
  const spec = {
    XAG: { id: 'gold_api_xag_observed_daily', value: '30.1420000000' },
    XPT: { id: 'gold_api_xpt_observed_daily', value: '1371.7600000000' },
    XPD: { id: 'gold_api_xpd_observed_daily', value: '939.6700000000' },
  }[symbol];
  return {
    id: spec.id, symbol, provider: 'gold-api',
    instrumentType: 'commodity_spot', unit: 'usd_per_troy_ounce', currency: 'USD', frequency: 'daily',
    value: spec.value, observationDate: '2026-11-22', priceTimestamp: '2026-11-22T07:10:02.000000Z',
    sourceUrl: `https://api.gold-api.com/price/${symbol}`, ...overrides,
  };
}
function payload({ retired = false } = {}) {
  // Ответ публичного RPC: действующие спот EIA и четыре металла; пока миграция
  // не применена, функция отдаёт и выбывшие строки (BZ=F, ^GSPC) — сборщик
  // обязан их игнорировать, а не публиковать.
  const rows = [eiaRow(), goldRow(), metalRow('XAG'), metalRow('XPT'), metalRow('XPD')];
  if (retired) {
    rows.push(
      { id: 'brent_yahoo_bzf', symbol: 'BZ=F', provider: 'Yahoo Finance',
        instrumentType: 'commodity_future', unit: 'usd_per_barrel', currency: 'USD', frequency: 'daily',
        value: '91.6299972534', observationDate: '2026-11-20', priceTimestamp: null, sourceUrl: BZ_SOURCE.url },
      { id: 'sp500_yahoo_gspc', symbol: '^GSPC', provider: 'Yahoo Finance',
        instrumentType: 'cash_index', unit: 'index_points', currency: 'USD', frequency: 'daily',
        value: '6910.3901367188', observationDate: '2026-11-20', priceTimestamp: null,
        sourceUrl: 'https://query1.finance.yahoo.com/v8/finance/chart/%5EGSPC?range=1y&interval=1d' },
    );
  }
  return { exportedAt, rows };
}
const build = data => buildSnapshot(data, structuredClone(previousEia), now);

test('static export accepts a same-session revision at or below 2% and marks it', () => {
  const prior = structuredClone(previousEia);
  prior.items[0].observedAt = '2026-11-18';
  prior.items[0].value = '100.0000000000';
  const data = payload();
  data.rows[0].value = '102.0000000000';
  const result = buildSnapshot(data, prior, now);
  assert.equal(result.items[0].value, '102.0000000000');
  assert.equal(result.items[0].revision.status, 'accepted');
  assert.equal(result.items[0].revision.originalValue, '100.0000000000');
  assert.equal(result.items[0].revision.deltaPct, 2);
  assert.equal(result.items[0].revision.source, 'U.S. EIA');
});

test('static export publishes other instruments but retains the accepted value for a >2% revision', () => {
  const prior = structuredClone(previousEia);
  prior.items[0].observedAt = '2026-11-18';
  prior.items[0].value = '100.0000000000';
  const data = payload();
  data.rows[0].value = '103.0000000000';
  const result = buildSnapshot(data, prior, now);
  assert.equal(result.items[0].value, '100.0000000000');
  assert.equal(result.items[0].revision.status, 'pending review');
  assert.equal(result.items[0].revision.revisedValue, '103.0000000000');
  assert.equal(result.items[1].value, '3539.0000000000');
  assert.deepEqual(result.items.map(item => item.ticker), ['RBRTE.D', 'XAU', 'XAG', 'XPT', 'XPD']);
  // Остальные металлы публикуются независимо от пересмотра Brent.
  assert.deepEqual(result.items.slice(2).map(item => item.value),
    ['30.1420000000', '1371.7600000000', '939.6700000000']);
});

test('static export renders an existing Supabase revision annotation even when canonical value is retained', () => {
  const prior = structuredClone(previousEia);
  prior.items[0].observedAt = '2026-11-18';
  prior.items[0].value = '100.0000000000';
  const data = payload();
  data.rows[0].value = '100.0000000000';
  data.revisions = [{ instrument: 'eia_brent_rbrte_d', observation_date: '2026-11-18',
    original_value: '100.0000000000', revised_value: '105.0000000000', delta_pct: '5.00000000',
    first_seen_at: '2026-11-19T05:20:00Z', revision_seen_at: '2026-11-20T05:20:00Z',
    source: 'U.S. EIA', status: 'pending review', note: 'Pending' }];
  const result = buildSnapshot(data, prior, now);
  assert.equal(result.items[0].value, '100.0000000000');
  assert.equal(result.items[0].revision.status, 'pending review');
  assert.equal(result.items[0].revision.revisedValue, '105.0000000000');
});

test('static export does not let an older audit annotation hide a newer detected revision', () => {
  const prior = structuredClone(previousEia);
  prior.items[0].observedAt = '2026-11-18';
  prior.items[0].value = '100.0000000000';
  const data = payload();
  data.rows[0].value = '102.0000000000';
  data.revisions = [{ instrument: 'eia_brent_rbrte_d', observation_date: '2026-11-18',
    original_value: '100.0000000000', revised_value: '101.0000000000', delta_pct: '1.00000000',
    first_seen_at: '2026-11-19T05:20:00Z', revision_seen_at: '2026-11-20T05:20:00Z',
    source: 'U.S. EIA', status: 'accepted', note: 'Older accepted revision' }];
  const result = buildSnapshot(data, prior, now);
  assert.equal(result.items[0].value, '102.0000000000');
  assert.equal(result.items[0].revision.revisedValue, '102.0000000000');
});

test('static export accepts a revision annotation recorded for the retired Yahoo instrument only for its own rows', () => {
  // Аннотации журнала относятся к конкретному инструменту: строка прежнего
  // ряда (brent_yahoo_bzf) не может подменить значение спота EIA.
  const prior = structuredClone(previousEia);
  prior.items[0].observedAt = '2026-11-18';
  prior.items[0].value = '89.9499969482';
  const data = payload();
  data.revisions = [{ instrument: 'brent_yahoo_bzf', observation_date: '2026-11-18',
    original_value: '80.0000000000', revised_value: '95.0000000000', delta_pct: '18.00000000',
    first_seen_at: '2026-11-19T05:20:00Z', revision_seen_at: '2026-11-20T05:20:00Z',
    source: 'Yahoo Finance', status: 'accepted', note: 'other instrument' }];
  const result = buildSnapshot(data, prior, now);
  assert.equal(result.items[0].value, '89.9499969482');
  assert.equal(result.items[0].revision, undefined);
});

test('first rebuild after the switch replaces the retired BZ=F item through the explicit contract path', () => {
  const result = buildSnapshot(payload({ retired: true }), structuredClone(previousFutures), now);
  assert.deepEqual(result.items.map(item => item.ticker), ['RBRTE.D', 'XAU', 'XAG', 'XPT', 'XPD']);
  const brent = result.items[0];
  assert.equal(brent.instrument, 'Brent, спот (EIA)');
  assert.equal(brent.unit, 'USD за баррель');
  assert.equal(brent.source.name, 'U.S. EIA');
  assert.equal(brent.source.url, EIA_SOURCE_PAGE, 'ссылка «Источник» ведёт на страницу ряда, а не на API с ключом');
  assert.equal(brent.observedAt, '2026-11-18');
  assert.equal(brent.revision, undefined, 'пункт другого инструмента не считается «пересмотром той же сессии»');
  assert.match(brent.basis, /U\.S\. Energy Information Administration/);
  assert.equal(result.items.some(item => item.ticker === 'BZ=F' || /yahoo|stooq/i.test(item.source.name)), false);
});

test('the explicit replacement path requires the retired item it names; any other gap is still rejected', () => {
  const prior = structuredClone(previousFutures);
  prior.items[0].instrument = 'Brent spot';
  assert.throws(() => buildSnapshot(payload(), prior, now), /replaced snapshot item BZ=F is missing or unexpected/);
  // Прежний файл может быть неполным по составу: до применения миграции
  // расширения набора (XAG/XPT/XPD) в нём всего два пункта. Состав публикации
  // задаёт экспорт RPC, поэтому неполный, но корректный файл публикацию не блокирует.
  const truncated = structuredClone(previousFutures);
  truncated.items = [goldItem];
  assert.doesNotThrow(() => buildSnapshot(payload(), truncated, now));
  // А вот незнакомый тикер или повтор в прежнем файле — по-прежнему отказ.
  const unknown = structuredClone(previousEia);
  unknown.items = [...unknown.items, { ...structuredClone(unknown.items[1]), ticker: 'XYZ' }];
  assert.throws(() => buildSnapshot(payload(), unknown, now), /Existing snapshot contract is invalid/);
  const duplicated = structuredClone(previousEia);
  duplicated.items = [...duplicated.items, structuredClone(duplicated.items[1])];
  assert.throws(() => buildSnapshot(payload(), duplicated, now), /Existing snapshot contract is invalid/);
  // Когда пункт RBRTE.D уже есть, прежний пункт BZ=F в файле оказаться не может:
  // контракт показа сверяется с новым пунктом, а не с выбывшим.
  const both = structuredClone(previousEia);
  both.items.unshift(structuredClone(previousFutures.items[0]));
  both.items[1].instrument = 'Brent spot';
  assert.throws(() => buildSnapshot(payload(), both, now), /contract changed/);
});

test('exports exact numeric strings, the EIA observation day, gold time and unchanged display metadata', () => {
  const data = payload();
  data.rows.reverse();
  const result = build(data);
  assert.equal(result.schemaVersion, 1);
  assert.equal(result.exportedAt, exportedAt);
  assert.deepEqual(result.items.map(row => row.value),
    ['89.9499969482', '3539.0000000000', '30.1420000000', '1371.7600000000', '939.6700000000']);
  assert.deepEqual(result.items.map(row => row.observedAt), ['2026-11-18', '2026-11-22T07:09:39.000000Z',
    '2026-11-22T07:10:02.000000Z', '2026-11-22T07:10:02.000000Z', '2026-11-22T07:10:02.000000Z']);
  result.items.forEach((row, index) => {
    for (const field of ['ticker', 'instrument', 'unit', 'source']) {
      assert.deepEqual(row[field], previousEia.items[index][field]);
    }
    if (row.ticker === 'RBRTE.D') {
      assert.match(row.basis, /Source: U\.S\. Energy Information Administration/);
    } else if (row.ticker === 'XAU') {
      assert.equal(row.basis, previousEia.items[index].basis);
    } else {
      // Металлы публикуются впервые: подпись берётся из контракта и прямо
      // говорит, что это наблюдение, а не официальный close.
      assert.match(row.basis, /gold-api\.com/);
      assert.match(row.basis, /не официальный close/);
    }
  });
});

const invalidCases = [
  ['missing row', d => d.rows.pop()],
  ['extra row', d => d.rows.push({ ...d.rows[0], id: 'other' })],
  ['duplicate ID', d => d.rows[1] = { ...d.rows[0] }],
  ['unknown instrument', d => d.rows[0].id = 'brent_yahoo_bzf'],
  ['null row', d => d.rows[1] = null],
  ['no rows', d => delete d.rows],
  ['invalid export calendar', d => d.exportedAt = '2026-02-30T07:15:49Z'],
  ['date-only export', d => d.exportedAt = '2026-11-22'],
  ['future export clock', d => d.exportedAt = '2026-11-22T08:15:49Z'],
  ['old export clock', d => d.exportedAt = '2026-11-22T06:15:49Z'],
  ['current (incomplete) EIA day', d => { d.rows[0].observationDate = '2026-11-22'; d.rows[0].priceTimestamp = '2026-11-22T00:00:00.000000Z'; }],
  ['fifteenth-day-old EIA observation', d => { d.rows[0].observationDate = '2026-11-07'; d.rows[0].priceTimestamp = '2026-11-07T00:00:00.000000Z'; }],
];
for (const field of ['symbol', 'provider', 'instrumentType', 'unit', 'currency', 'frequency', 'sourceUrl']) {
  invalidCases.push([`wrong ${field}`, d => d.rows[0][field] = 'incorrect']);
}
for (const value of [null, 89.9, '', '0', '-1', 'NaN', 'Infinity', '1e3', ' 3 ', '1,23', '9'.repeat(400)]) {
  invalidCases.push([`bad numeric ${String(value).slice(0, 15)}`, d => d.rows[0].value = value]);
}
for (const date of ['2026-02-30', '2026-11-31', '2026-1-01', null, '2026-11-23', '2026-11-07']) {
  invalidCases.push([`bad EIA date ${date}`, d => d.rows[0].observationDate = date]);
}
for (const time of [null, '', '2026-11-22', '2026-02-30T07:09:39Z', '2026-11-22T24:00:00Z',
  '2026-11-22T07:09:60Z', '2026-11-22T07:16:00Z', '2026-11-21T07:09:39Z']) {
  invalidCases.push([`bad gold timestamp ${time}`, d => d.rows[1].priceTimestamp = time]);
}
invalidCases.push(['stale gold, not just stale EIA', d => {
  d.rows[1].observationDate = '2026-11-14';
  d.rows[1].priceTimestamp = '2026-11-14T07:09:39Z';
}]);
invalidCases.push(['future EIA auxiliary timestamp', d => d.rows[0].priceTimestamp = '2026-11-19T00:00:00Z']);
invalidCases.push(['EIA timestamp on another day', d => d.rows[0].priceTimestamp = '2026-11-17T00:00:00.000000Z']);
for (const [name, mutate] of invalidCases) {
  test(`rejects ${name}`, () => {
    const data = payload();
    mutate(data);
    assert.throws(() => build(data));
  });
}

test('retired export rows (S&P 500, BZ=F futures) are ignored: not published and not validated as live instruments', () => {
  // Строки выбывших рядов приходят из RPC, но в снимок не попадают; правила
  // действующих рядов (формирующийся бар, возраст) к ним не применяются.
  const data = payload({ retired: true });
  const retiredBrent = data.rows.find(row => row.id === 'brent_yahoo_bzf');
  retiredBrent.observationDate = '2026-10-01';
  retiredBrent.value = 'not-a-number';
  const retiredSp500 = data.rows.find(row => row.id === 'sp500_yahoo_gspc');
  retiredSp500.observationDate = '2026-10-01';
  retiredSp500.value = 'not-a-number';
  const result = build(data);
  assert.deepEqual(result.items.map(item => item.ticker), ['RBRTE.D', 'XAU', 'XAG', 'XPT', 'XPD']);
  assert.equal(JSON.stringify(result).includes('^GSPC'), false);
  assert.equal(JSON.stringify(result).includes('Yahoo'), false);
});

test('EIA allows fourteen UTC calendar days of publication lag inclusive; the fifteenth day is rejected; gold keeps seven', () => {
  // Четырнадцать — недельный цикл EIA плюс один пропущенный релиз (см. допуск
  // в src/lib/snapshotSeries.mjs). Десяти суток не хватало: 09.12.2026 точка за
  // 01.12 была старше восьми суток ещё до релиза, и один пропуск выводил ряд за
  // прежний допуск, останавливая публикацию.
  const data = payload();
  data.rows[0].observationDate = '2026-11-08';
  data.rows[0].priceTimestamp = '2026-11-08T00:00:00.000000Z';
  assert.equal(build(data).items.length, 5);
  data.rows[0].observationDate = '2026-11-07';
  data.rows[0].priceTimestamp = '2026-11-07T00:00:00.000000Z';
  assert.throws(() => build(data), /older than 14 UTC calendar days/);
  const goldData = payload();
  goldData.rows[1].observationDate = '2026-11-15';
  goldData.rows[1].priceTimestamp = '2026-11-15T00:00:00.000000Z';
  assert.equal(build(goldData).items.length, 5);
  goldData.rows[1].observationDate = '2026-11-14';
  goldData.rows[1].priceTimestamp = '2026-11-14T00:00:00.000000Z';
  assert.throws(() => build(goldData), /older than seven UTC calendar days/);
});

test('the EIA age limit is one number for publication and for the chart window', () => {
  // Сборщик берёт допуск из `SNAPSHOT_MAX_AGE_DAYS`, а не из собственной копии
  // числа: граница проверяется ровно на день и по общему значению. Если кто-то
  // поменяет число в одном месте, этот тест покажет расхождение раньше продакшена.
  const limit = SNAPSHOT_MAX_AGE_DAYS['RBRTE.D'];
  const exportMs = Date.parse('2026-11-22T00:00:00Z');
  const iso = (daysBack) => new Date(exportMs - daysBack * 86400000).toISOString().slice(0, 10);
  const atLimit = payload();
  atLimit.rows[0].observationDate = iso(limit);
  atLimit.rows[0].priceTimestamp = `${iso(limit)}T00:00:00.000000Z`;
  assert.equal(build(atLimit).items.length, 5);
  const pastLimit = payload();
  pastLimit.rows[0].observationDate = iso(limit + 1);
  pastLimit.rows[0].priceTimestamp = `${iso(limit + 1)}T00:00:00.000000Z`;
  assert.throws(() => build(pastLimit), new RegExp(`older than ${limit} UTC calendar days`));
});

test('valid leap calendar date is accepted', () => {
  const data = payload();
  data.exportedAt = '2028-03-01T00:00:00Z';
  for (const row of data.rows) row.observationDate = '2028-02-29';
  data.rows[0].priceTimestamp = '2028-02-29T00:00:00.000000Z';
  data.rows[1].priceTimestamp = '2028-02-29T23:59:59Z';
  for (const row of data.rows.slice(2)) row.priceTimestamp = '2028-02-29T23:59:59Z';
  assert.equal(buildSnapshot(data, previousEia, new Date(data.exportedAt)).items[0].observedAt, '2028-02-29');
});

test('rejects previous metadata changes and backwards export', () => {
  const altered = structuredClone(previousEia);
  altered.items[0].instrument = 'Brent spot';
  assert.throws(() => buildSnapshot(payload(), altered, now), /contract changed/);
  altered.items[0] = previousEia.items[0];
  altered.exportedAt = '2026-11-22T07:15:51Z';
  assert.throws(() => buildSnapshot(payload(), altered, now), /backwards/);
});

test('the previous futures item is never compared as the same session, so no revision is fabricated at the switch', () => {
  const prior = structuredClone(previousFutures);
  prior.items[0].observedAt = '2026-11-18';
  prior.items[0].value = '50.0000000000';
  const result = buildSnapshot(payload(), prior, now);
  assert.equal(result.items[0].value, '89.9499969482');
  assert.equal(result.items[0].revision, undefined);
});

async function withFile(previous, callback) {
  const dir = await mkdtemp(join(tmpdir(), 'static-snapshot-'));
  const file = join(dir, 'snapshot.json');
  const bytes = `${JSON.stringify(previous, null, 2)}\n`;
  await writeFile(file, bytes);
  try { await callback({ dir, file, bytes }); } finally { await rm(dir, { recursive: true, force: true }); }
}
const config = { url: 'https://hekzplfftannlzwvgwwm.supabase.co', key: 'sb_publishable_test_only', now: () => now };
const jsonResponse = data => new Response(JSON.stringify(data), { status: 200 });
const historyFixtures = {
  eia_brent_rbrte_d: [
    { instrument_id: 'eia_brent_rbrte_d', observation_date: '2026-11-18', price: '89.9499969482' },
    { instrument_id: 'eia_brent_rbrte_d', observation_date: '2026-11-17', price: '91.9800033569' },
    { instrument_id: 'eia_brent_rbrte_d', observation_date: '2026-11-16', price: '91.9499969482' },
  ],
  gold_api_xau_observed_daily: [
    { instrument_id: 'gold_api_xau_observed_daily', observation_date: '2026-11-22', price: '3539.0000000000' },
    { instrument_id: 'gold_api_xau_observed_daily', observation_date: '2026-11-21', price: '3529.0000000000' },
    { instrument_id: 'gold_api_xau_observed_daily', observation_date: '2026-11-20', price: '3510.0000000000' },
  ],
  gold_api_xag_observed_daily: [
    { instrument_id: 'gold_api_xag_observed_daily', observation_date: '2026-11-22', price: '30.1420000000' },
    { instrument_id: 'gold_api_xag_observed_daily', observation_date: '2026-11-21', price: '29.8700000000' },
  ],
  gold_api_xpt_observed_daily: [
    { instrument_id: 'gold_api_xpt_observed_daily', observation_date: '2026-11-22', price: '1371.7600000000' },
    { instrument_id: 'gold_api_xpt_observed_daily', observation_date: '2026-11-21', price: '1366.1000000000' },
  ],
  gold_api_xpd_observed_daily: [
    { instrument_id: 'gold_api_xpd_observed_daily', observation_date: '2026-11-22', price: '939.6700000000' },
    { instrument_id: 'gold_api_xpd_observed_daily', observation_date: '2026-11-21', price: '931.4000000000' },
  ],
};
const historyLimits = {
  eia_brent_rbrte_d: '30', gold_api_xau_observed_daily: '7',
  gold_api_xag_observed_daily: '7', gold_api_xpt_observed_daily: '7', gold_api_xpd_observed_daily: '7',
};
const fetchAll = async (url, options) => {
  if (url === `${config.url}/rest/v1/rpc/export_static_snapshot_v2`) return jsonResponse(payload());
  if (url.includes('/rest/v1/asset_price_revisions_public_v1?')) {
    // Журнал пересмотров запрашивается по инструменту закрытого дневного ряда —
    // споту EIA, а не по выбывшему фьючерсу.
    assert.ok(url.includes('instrument=eq.eia_brent_rbrte_d'), 'revisions queried for the retired instrument');
    assert.equal(url.includes('brent_yahoo_bzf'), false);
    return jsonResponse([]);
  }
  assert.equal(options.method, 'GET');
  assert.equal(options.headers.apikey, config.key);
  assert.equal(options.headers.Authorization, undefined);
  assert.equal(options.redirect, 'error');
  assert.ok(options.signal instanceof AbortSignal);
  const query = new URL(url).searchParams;
  const id = query.get('instrument_id')?.slice(3);
  assert.ok(historyFixtures[id], `unexpected history instrument ${id}`);
  assert.equal(query.get('limit'), historyLimits[id]);
  assert.equal(query.get('select'), 'instrument_id,observation_date,price');
  return jsonResponse(historyFixtures[id]);
};

test('revision-view failure does not block snapshot publication and leaves an explicit warning flag', async () => {
  await withFile(previousEia, async ({ file }) => {
    let calls = 0;
    const result = await updateSnapshot({ ...config, file, fetchImpl: async url => {
      calls += 1;
      if (String(url).includes('/rpc/export_static_snapshot_v2')) return jsonResponse(payload());
      if (String(url).includes('asset_price_revisions_public_v1')) return new Response('', { status: 503 });
      const query = new URL(url).searchParams;
      return jsonResponse(historyFixtures[query.get('instrument_id')?.slice(3)]);
    } });
    const saved = JSON.parse(await readFile(file, 'utf8'));
    assert.equal(calls, 7);
    assert.equal(saved.revisionAnnotationsAvailable, false);
    assert.equal(result.revisionAnnotationsAvailable, false);
    assert.equal(saved.items.length, 5);
  });
});

test('atomic success fetches the validated snapshot and histories with publishable apikey only', async () => {
  await withFile(previousEia, async ({ dir, file }) => {
    const result = await updateSnapshot({ ...config, file, fetchImpl: fetchAll });
    const saved = JSON.parse(await readFile(file, 'utf8'));
    assert.deepEqual(saved, result);
    assert.deepEqual(saved.items, build(payload()).items);
    assert.deepEqual(Object.keys(saved.series), ['RBRTE.D', 'XAU', 'XAG', 'XPT', 'XPD']);
    assert.deepEqual(saved.series['RBRTE.D'].map(point => point.observedAt), ['2026-11-16', '2026-11-17', '2026-11-18']);
    assert.equal(saved.series['RBRTE.D'].at(-1).value, '89.9499969482');
    assert.equal(saved.series.XAU.at(-1).value, '3539.0000000000');
    assert.deepEqual(await readdir(dir), ['snapshot.json']);
  });
});

test('first publication after the switch rewrites the BZ=F file in one atomic step', async () => {
  await withFile(previousFutures, async ({ dir, file }) => {
    const result = await updateSnapshot({ ...config, file, fetchImpl: fetchAll });
    const saved = JSON.parse(await readFile(file, 'utf8'));
    assert.deepEqual(saved.items.map(item => item.ticker), ['RBRTE.D', 'XAU', 'XAG', 'XPT', 'XPD']);
    assert.deepEqual(Object.keys(saved.series), ['RBRTE.D', 'XAU', 'XAG', 'XPT', 'XPD']);
    assert.equal(result.items[0].source.url, EIA_SOURCE_PAGE);
    assert.deepEqual(await readdir(dir), ['snapshot.json']);
  });
});

for (const [name, mutate] of invalidCases) {
  test(`all-or-nothing file preservation: ${name}`, async () => {
    await withFile(previousEia, async ({ dir, file, bytes }) => {
      const data = payload();
      mutate(data);
      await assert.rejects(updateSnapshot({ ...config, file, fetchImpl: async () => jsonResponse(data) }));
      assert.equal(await readFile(file, 'utf8'), bytes);
      assert.deepEqual(await readdir(dir), ['snapshot.json']);
    });
  });
}
for (const [name, fetchImpl] of [
  ['network timeout', async () => { throw new Error('sensitive request details'); }],
  ['unauthorized', async () => new Response('sensitive response', { status: 401 })],
  ['rate limited', async () => new Response('', { status: 429 })],
  ['invalid JSON', async () => new Response('sensitive response')],
  ['oversize', async () => new Response('x'.repeat(65537))],
  ['response stream failure', async () => ({ ok: true, text: async () => { throw new Error('sensitive'); } })],
]) {
  test(`preserves file and hides response/request details: ${name}`, async () => withFile(previousEia, async ({ file, bytes }) => {
    await assert.rejects(updateSnapshot({ ...config, file, fetchImpl }), error => !error.message.includes('sensitive'));
    assert.equal(await readFile(file, 'utf8'), bytes);
  }));
}

test('history failure or malformed rows preserve the previous complete snapshot', async () => {
  await withFile(previousEia, async ({ file, bytes }) => {
    let calls = 0;
    await assert.rejects(updateSnapshot({ ...config, file, fetchImpl: async () => {
      calls += 1;
      if (calls === 1) return jsonResponse(payload());
      if (calls === 2) return jsonResponse([]);
      return new Response('sensitive details', { status: 503 });
    } }), /history query failed: HTTP 503/);
    assert.equal(await readFile(file, 'utf8'), bytes);
  });
  await withFile(previousEia, async ({ file, bytes }) => {
    let calls = 0;
    await assert.rejects(updateSnapshot({ ...config, file, fetchImpl: async () => {
      calls += 1;
      if (calls === 1) return jsonResponse(payload());
      if (calls === 2) return jsonResponse([]);
      return jsonResponse([{ ...historyFixtures.eia_brent_rbrte_d[0], observation_date: '2026-11-19' }]);
    } }), /invalid or future history date/);
    assert.equal(await readFile(file, 'utf8'), bytes);
  });
});

test('missing history is not filled with invented points; current quote remains one actual observation', async () => {
  const { fetchSnapshotHistory } = await import('../scripts/update-static-snapshot.mjs');
  const latest = build(payload());
  const series = await fetchSnapshotHistory({ url: config.url, key: config.key,
    snapshot: latest, fetchImpl: async () => jsonResponse([]) });
  assert.deepEqual(series['RBRTE.D'], [{ observedAt: '2026-11-18', value: '89.9499969482' }]);
  assert.deepEqual(series.XAU, [{ observedAt: '2026-11-22', value: '3539.0000000000' }]);
});

test('history export keeps genuine observations inside each instrument window: 30 days for EIA, 7 for gold', async () => {
  const { fetchSnapshotHistory } = await import('../scripts/update-static-snapshot.mjs');
  const latest = build(payload());
  const responses = [
    [
      { instrument_id: 'eia_brent_rbrte_d', observation_date: '2026-10-23', price: '80.0000000000' }, // вне окна (30 дней: с 24 октября)
      { instrument_id: 'eia_brent_rbrte_d', observation_date: '2026-10-24', price: '80.1000000000' },
      { instrument_id: 'eia_brent_rbrte_d', observation_date: '2026-10-25', price: '81.1000000000' },
      ...historyFixtures.eia_brent_rbrte_d,
      { instrument_id: 'eia_brent_rbrte_d', observation_date: '2026-11-15', price: '88.1000000000' },
    ],
    [
      ...historyFixtures.gold_api_xau_observed_daily,
      { instrument_id: 'gold_api_xau_observed_daily', observation_date: '2026-11-15', price: '3500.0000000000' }, // вне окна (7 дней: с 16 ноября)
    ],
    [
      ...historyFixtures.gold_api_xag_observed_daily,
      { instrument_id: 'gold_api_xag_observed_daily', observation_date: '2026-11-15', price: '29.5000000000' },
    ],
    [
      ...historyFixtures.gold_api_xpt_observed_daily,
      { instrument_id: 'gold_api_xpt_observed_daily', observation_date: '2026-11-15', price: '1350.0000000000' },
    ],
    [
      ...historyFixtures.gold_api_xpd_observed_daily,
      { instrument_id: 'gold_api_xpd_observed_daily', observation_date: '2026-11-15', price: '920.0000000000' },
    ],
  ];
  let request = 0;
  const series = await fetchSnapshotHistory({ url: config.url, key: config.key, snapshot: latest,
    fetchImpl: async () => jsonResponse(responses[request++]) });
  assert.equal(request, 5);
  assert.deepEqual(series['RBRTE.D'].map(point => point.observedAt), ['2026-10-24', '2026-10-25', '2026-11-15', '2026-11-16', '2026-11-17', '2026-11-18']);
  assert.deepEqual(series.XAU.map(point => point.observedAt), ['2026-11-20', '2026-11-21', '2026-11-22']);
});

test('rejects wrong project and privileged/missing keys before any HTTP request', async () => {
  for (const override of [{ url: 'https://other.supabase.co' }, { url: '' }, { key: '' },
    { key: 'sb_secret_rejected' }, { key: 'eyJ.service_role.rejected' }]) {
    await withFile(previousEia, async ({ file, bytes }) => {
      await assert.rejects(updateSnapshot({ ...config, ...override, file,
        fetchImpl: async () => assert.fail('must not make a request') }));
      assert.equal(await readFile(file, 'utf8'), bytes);
    });
  }
});

test('database static export excludes the current Yahoo daily bar but retains current XAU quotes', async () => {
  const migration = await readFile(new URL('../supabase/migrations/20261123170000_static_snapshot_closed_yahoo_bars.sql', import.meta.url), 'utf8');
  assert.match(migration, /i\.id not in \('brent_yahoo_bzf', 'sp500_yahoo_gspc'\)/);
  assert.match(migration, /p\.observation_date < \(pg_catalog\.statement_timestamp\(\) at time zone 'UTC'\)::date/);
  assert.match(migration, /timestamped live observation and is intentionally allowed on the current day/);
});

test('tracked v2 RPC reproduces the live definition, grants, and comment without changing ownership', async () => {
  const migration = await readFile(
    new URL('../supabase/migrations/20261125181705_track_static_snapshot_v2_rpc.sql', import.meta.url),
    'utf8',
  );
  assert.match(migration, /create or replace function public\.export_static_snapshot_v2\(\)/);
  assert.match(migration, /set search_path = ''/);
  assert.match(migration, /set row_security = on/);
  assert.match(migration, /p\.observation_date < \(pg_catalog\.statement_timestamp\(\) at time zone 'UTC'\)::date/);
  assert.match(migration, /'value', s\.price::text/);
  assert.match(migration, /'priceTimestamp'/);
  assert.match(migration, /to anon, authenticated, service_role/);
  assert.match(migration, /comment on function public\.export_static_snapshot_v2\(\)/);
  assert.match(migration, /create temporary table _static_snapshot_v2_definition_before/);
  assert.match(migration, /before_definition is distinct from after_definition/);
  assert.match(migration, /owner changed from postgres/);
  assert.match(migration, /Ownership and the postgres -> static_snapshot_reader membership are intentionally/);
  assert.match(migration, /clean full-history replay could not be verified/);
  assert.match(migration, /42c033e53b941349f8126766c4048a53/);
  assert.match(migration, /excluding pg_temp_\* and pg_toast_temp_\*/);
  assert.match(migration, /filtered digest cannot be reconstructed/);
  assert.match(migration, /changes grants only on this target function/);
  assert.match(migration, /After merge, recompute/);
  assert.match(migration, /filtered ACL digest once/);
  assert.match(migration, /confirm it equals the baseline above/);
  assert.doesNotMatch(migration, /alter function public\.export_static_snapshot_v2\(\) owner to/);
  assert.doesNotMatch(migration, /revoke static_snapshot_reader from postgres/);
  assert.doesNotMatch(migration, /static_snapshot_v2_precheck/);
});

test('B3 migration exports the EIA Brent spot instead of the retired Yahoo rows and removes retired cache residue', async () => {
  const sql = await readFile(
    new URL('../supabase/migrations/20261207170000_static_snapshot_eia_brent_spot.sql', import.meta.url),
    'utf8',
  );
  assert.match(sql, /create or replace function public\.export_static_snapshot_v2\(\)/);
  assert.match(sql, /stable security definer/);
  assert.match(sql, /set search_path = ''/);
  assert.match(sql, /set row_security = on/);
  assert.match(sql, /i\.id = 'eia_brent_rbrte_d' or i\.asset_key = 'gold'/);
  assert.match(sql, /i\.id <> 'eia_brent_rbrte_d'/, 'closed-day rule stays for the EIA daily series');
  assert.doesNotMatch(sql, /'brent_yahoo_bzf', 'sp500_yahoo_gspc'\)/, 'retired Yahoo rows are no longer exported');
  assert.match(sql, /grant execute on function public\.export_static_snapshot_v2\(\)\s+to anon, authenticated, service_role/);
  assert.match(sql, /notify pgrst, 'reload schema'/);
  // Остатки выбывших рядов: строки кэша с ценами Yahoo и состояние шлюза по
  // источникам, которых больше нет в реестре.
  assert.match(sql, /delete from public\.cached_assets where id in \('brent', 'sp500'\)/);
  assert.match(sql, /delete from public\.asset_source_state where source_id in \('yahoo', 'stooq'\)/);
});

test('workflow gates main commits on candidate checks, permits only snapshot, never force pushes', async () => {
  const workflow = await readFile(new URL('../.github/workflows/update-static-snapshot.yml', import.meta.url), 'utf8');
  assert.match(workflow, /cron: '\*\/30 \* \* \* \*'/);
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /if: github\.ref == 'refs\/heads\/main'/);
  for (const command of ['npm ci', 'npm test', 'npm run typecheck', 'npm run lint', 'npm run build', 'deno@2 check']) {
    assert.ok(workflow.indexOf(command) < workflow.indexOf('git commit -m'));
  }
  assert.match(workflow, /public\/snapshot-charts\/brent\.svg\|public\/snapshot-charts\/gold\.svg/);
  assert.doesNotMatch(workflow, /sp500/);
  assert.doesNotMatch(workflow, /finance\.yahoo|stooq\.com/);
  assert.match(workflow, /git add -A -- data\/snapshot\.json data\/cbr-metals\.json public\/snapshot-charts\/brent\.svg/);
  for (const chart of ['silver', 'platinum', 'palladium']) {
    assert.match(workflow, new RegExp(`public/snapshot-charts/${chart}\\.svg`));
  }
  // Справочные цены ЦБ РФ обновляются после всех проверок и до коммита: шаг
  // переписывает data/cbr-metals.json в рабочем дереве, и проверка, читающая
  // этот файл, не должна зависеть от того, успел ли ЦБ опубликовать новую дату
  // к этому прогону (10.12.2026 такой порядок остановил коммит снимка).
  assert.match(workflow, /node scripts\/update-cbr-metals\.mjs/);
  const cbrStep = workflow.indexOf('node scripts/update-cbr-metals.mjs');
  assert.ok(cbrStep < workflow.indexOf('git commit -m'));
  assert.ok(workflow.indexOf('npm test') < cbrStep, 'обновление ЦБ идёт после тестов, а не до них');
  assert.ok(workflow.indexOf('deno@2 check') < cbrStep, 'и после проверки типов функций');
  assert.match(workflow, /- name: Refresh CBR precious-metals reference prices\n\s+id: refresh_cbr_metals\n\s+continue-on-error: true/);
  assert.match(workflow, /node scripts\/build-static-market-charts\.mjs/);
  assert.match(workflow, /git rev-parse FETCH_HEAD/);
  assert.match(workflow, /git push origin HEAD:main/);
  assert.doesNotMatch(workflow, /git push[^\n]*(?:--force|-f\b)|gh pr merge|pull_request_target/);
  assert.match(workflow, /secrets\.SNAPSHOT_SUPABASE_READ_KEY/);
  assert.match(workflow, /vars\.SUPABASE_URL/);
});

test('checked-in snapshot is in one of the two known Brent states and never carries an S&P 500 item', async () => {
  const snapshot = JSON.parse(await readFile(new URL('../data/snapshot.json', import.meta.url), 'utf8'));
  assert.equal(snapshot.schemaVersion, 1);
  const tickers = snapshot.items.map(item => item.ticker);
  // Три известных состояния: до B3 (фьючерс Yahoo), после B3 (спот EIA и золото)
  // и с 09.12.2026 — пять пунктов (спот EIA и четыре металла).
  const knownStates = [
    ['BZ=F', 'XAU'],
    ['RBRTE.D', 'XAU'],
    ['RBRTE.D', 'XAU', 'XAG', 'XPT', 'XPD'],
  ];
  assert.ok(knownStates.some(state => state.length === tickers.length
    && state.every((ticker, index) => tickers[index] === ticker)),
  `неизвестное состояние снимка: ${tickers.join(', ')}`);
  if (tickers.includes('BZ=F')) {
    // Состояние до первой пересборки: сборщик обязан пройти путь замены.
    // Даты экспорта берутся из самого файла, чтобы проверка не зависела от
    // того, когда файл был перезаписан рабочим потоком.
    const day = snapshot.exportedAt.slice(0, 10);
    const eiaDate = new Date(Date.parse(`${day}T00:00:00Z`) - 6 * 86400000).toISOString().slice(0, 10);
    const data = payload();
    data.exportedAt = snapshot.exportedAt;
    data.rows[0].observationDate = eiaDate;
    data.rows[0].priceTimestamp = `${eiaDate}T00:00:00.000000Z`;
    data.rows[1].observationDate = day;
    data.rows[1].priceTimestamp = snapshot.exportedAt;
    const result = buildSnapshot(data, snapshot, new Date(snapshot.exportedAt));
    assert.deepEqual(result.items.map(item => item.ticker), ['RBRTE.D', 'XAU']);
  } else {
    const brent = snapshot.items[0];
    assert.equal(brent.instrument, 'Brent, спот (EIA)');
    assert.equal(brent.source.name, 'U.S. EIA');
    assert.doesNotMatch(brent.basis, /Yahoo|фьючерс ближайшего месяца/);
  }
  assert.equal(tickers.includes('^GSPC'), false);
});

// Толерантность золота: ряд выбирает реестр (enabled AND is_primary), публичный
// контракт показа (XAU / XAU/USD / USD за тройскую унцию) стабилен.
function switchedGoldPayload() {
  const data = payload();
  data.rows[1] = {
    id: 'gold_goldprice_xau_spot_daily', symbol: 'XAU-USD-SPOT', provider: 'goldprice.dev',
    instrumentType: 'commodity_spot', unit: 'usd_per_troy_ounce', currency: 'USD', frequency: 'daily',
    value: '3539.0000000000', observationDate: '2026-11-22', priceTimestamp: '2026-11-22T07:09:39.000000Z',
    sourceUrl: 'https://api.goldprice.dev/v1/prices?symbol=XAU-USD-SPOT&include=sources',
  };
  return data;
}

test('gold follows the registry primary series and tolerates a known series switch', () => {
  const snapshot = build(switchedGoldPayload());
  const gold = snapshot.items[1];
  assert.equal(gold.ticker, 'XAU');
  assert.equal(gold.instrument, 'Золото, спот XAU/USD');
  assert.equal(gold.unit, 'USD за тройскую унцию');
  assert.equal(gold.observedAt, '2026-11-22T07:09:39.000000Z');
  assert.equal(gold.source.name, 'goldprice.dev');
  // Free-тариф GoldPrice.dev: ссылка-кредит на сайт, а не на эндпоинт API.
  assert.equal(gold.source.url, 'https://goldprice.dev/');
});

test('gold accepts both known GoldPrice source URLs and rejects an unknown gold series', () => {
  const bars = switchedGoldPayload();
  bars.rows[1].sourceUrl = 'https://api.goldprice.dev/v1/bars?symbol=XAU-USD-SPOT&interval=1d';
  // Обе известные ссылки API принимаются, а в снимок публикуется ссылка-кредит
  // Free-тарифа GoldPrice.dev — сайт, а не эндпоинт.
  assert.equal(build(bars).items[1].source.url, 'https://goldprice.dev/');
  const badUrl = switchedGoldPayload();
  badUrl.rows[1].sourceUrl = 'https://example.invalid/prices';
  assert.throws(() => build(badUrl), /metadata mismatch/);
  const unknown = switchedGoldPayload();
  unknown.rows[1].id = 'gold_other_provider_daily';
  // Неизвестный идентификатор ряда отвергается на уровне экспорта целиком;
  // выбывшие исключения — только строки S&P 500 и фьючерса BZ=F.
  assert.throws(() => build(unknown), /no unknown instruments/);
});

test('history follows the registry gold instrument id after a series switch', async () => {
  const { fetchSnapshotHistory } = await import('../scripts/update-static-snapshot.mjs');
  const latest = build(switchedGoldPayload());
  const requested = [];
  const series = await fetchSnapshotHistory({
    url: config.url, key: config.key, snapshot: latest,
    goldInstrumentId: 'gold_goldprice_xau_spot_daily',
    fetchImpl: async url => {
      requested.push(url);
      return jsonResponse(url.includes('eq.gold_goldprice_xau_spot_daily')
        ? [{ instrument_id: 'gold_goldprice_xau_spot_daily', observation_date: '2026-11-22', price: '3539.0000000000' }]
        : []);
    },
  });
  assert.ok(requested.some(url => url.includes('instrument_id=eq.gold_goldprice_xau_spot_daily')));
  assert.ok(requested.every(url => !url.includes('eq.gold_api_xau_observed_daily')));
  assert.deepEqual(series.XAU, [{ observedAt: '2026-11-22', value: '3539.0000000000' }]);
});

test('snapshot migration pins gold to is_primary and stays idempotent', async () => {
  const sql = await readFile(new URL(
    '../supabase/migrations/20261204130000_static_snapshot_gold_primary_following.sql', import.meta.url,
  ), 'utf8');
  assert.match(sql, /where i\.enabled and i\.is_primary\s+and \(i\.id in \('brent_yahoo_bzf', 'sp500_yahoo_gspc'\) or i\.asset_key = 'gold'\)/);
  assert.ok(!sql.includes("id in ('brent_yahoo_bzf', 'sp500_yahoo_gspc', 'gold_api_xau_observed_daily')"));
  assert.match(sql, /drop policy if exists static_snapshot_instruments_read/);
  assert.match(sql, /drop policy if exists static_snapshot_prices_read/);
  assert.match(sql, /create or replace function public\.export_static_snapshot_v2\(\)/);
});

test('snapshot migration ④ excludes forming Yahoo bars at export time', async () => {
  const sql = await readFile(new URL(
    '../supabase/migrations/20261204140000_static_snapshot_exclude_forming_yahoo_bars.sql', import.meta.url,
  ), 'utf8');
  assert.match(sql, /p\.observation_date < \(pg_catalog\.statement_timestamp\(\) at time zone 'UTC'\)::date/);
  assert.match(sql, /i\.id not in \('brent_yahoo_bzf', 'sp500_yahoo_gspc'\)/);
  assert.match(sql, /create or replace function public\.export_static_snapshot_v2\(\)/);
});

test('export state tells the migrated EIA surface from the pre-migration Yahoo one and rejects mixtures', () => {
  assert.equal(snapshotExportState(payload()), 'eia-brent-spot');
  // Прежний RPC: только BZ=F, ^GSPC и золото — публикация ждёт миграцию.
  const legacy = { exportedAt, rows: [
    ...payload({ retired: true }).rows.filter(row => row.id !== 'eia_brent_rbrte_d'),
  ] };
  assert.deepEqual(legacy.rows.map(row => row.id).sort(), [
    'brent_yahoo_bzf', 'gold_api_xag_observed_daily', 'gold_api_xau_observed_daily',
    'gold_api_xpd_observed_daily', 'gold_api_xpt_observed_daily', 'sp500_yahoo_gspc',
  ]);
  assert.equal(snapshotExportState(legacy), 'retired-brent-futures');
  // EIA вместе с выбывшими строками: публикация умеет это игнорировать, но для
  // «применена ли миграция» это уже не целевое и не прежнее состояние.
  assert.equal(snapshotExportState(payload({ retired: true })), null);
  assert.equal(snapshotExportState({ exportedAt, rows: [] }), null);
  assert.equal(snapshotExportState(null), null);
  assert.equal(snapshotExportState({}), null);
});

test('shared export fetch posts to the public RPC with the publishable key only and bounds the response', async () => {
  const calls = [];
  const data = await fetchStaticSnapshotExport({
    url: 'https://example.supabase.co/', key: 'sb_publishable_test', fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return new Response(JSON.stringify(payload()), { status: 200 });
    },
  });
  assert.deepEqual(data.rows.map(row => row.id), [
    'eia_brent_rbrte_d', 'gold_api_xau_observed_daily', 'gold_api_xag_observed_daily',
    'gold_api_xpt_observed_daily', 'gold_api_xpd_observed_daily',
  ]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://example.supabase.co/rest/v1/rpc/export_static_snapshot_v2');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers.apikey, 'sb_publishable_test');
  assert.equal(calls[0].init.redirect, 'error');
  await assert.rejects(
    fetchStaticSnapshotExport({ key: 'sb_publishable_test', fetchImpl: async () => new Response('x'.repeat(65537)) }),
    /Snapshot RPC response is too large/,
  );
  await assert.rejects(
    fetchStaticSnapshotExport({ key: '', fetchImpl: async () => { throw new Error('must not be called'); } }),
    /Set SNAPSHOT_SUPABASE_READ_KEY/,
  );
  await assert.rejects(
    fetchStaticSnapshotExport({ key: 'sb_publishable_test', fetchImpl: async () => new Response('{') }),
    /Snapshot RPC returned invalid JSON/,
  );
});

test('publication refuses the pre-migration export: no EIA row means no snapshot, never the futures', async () => {
  const legacy = { exportedAt, rows: payload({ retired: true }).rows.filter(row => row.id !== 'eia_brent_rbrte_d') };
  const file = join(await mkdtemp(join(tmpdir(), 'snapshot-legacy-')), 'snapshot.json');
  await writeFile(file, JSON.stringify(previousFutures));
  try {
    await assert.rejects(updateSnapshot({
      file, url: 'https://hekzplfftannlzwvgwwm.supabase.co', key: 'sb_publishable_test', now: () => now,
      fetchImpl: async url => jsonResponse(url.includes('rpc/export_static_snapshot_v2') ? legacy : []),
    }), /Export must contain every contract instrument and no unknown instruments/);
    assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), previousFutures, 'original file unchanged');
  } finally {
    await rm(join(file, '..'), { recursive: true, force: true });
  }
});
