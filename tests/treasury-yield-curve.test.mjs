import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TREASURY_CURRENT_JSON_URL,
  TREASURY_MAX_OBSERVATION_AGE_DAYS,
  buildTreasurySnapshot,
  fetchTreasuryCurve,
  mergeTreasuryPoints,
  parseTreasuryCurrentJson,
  parseTreasuryYieldXml,
  toBasisPoints,
  treasuryYearXmlUrl,
} from '../api/_shared/treasuryYieldCurve.js';
import { FIXTURE_DATES, curveXml, currentJson } from './fixtures/ust-par-curve.mjs';

// Числа — живой ответ издателя 07.12.2026 (наблюдения 02.12, 03.12, 04.12),
// даты подставлены на последние рабочие дни, чтобы снимок не «устарел».
const [d1, d2, d3] = FIXTURE_DATES;
const NOW = new Date(`${d3}T21:30:00Z`);

test('годовой XML разбирается по именам полей: даты, 14 сроков, время публикации; дубль 30Y не попадает в ряд', () => {
  const points = parseTreasuryYieldXml(curveXml());
  assert.deepEqual(points.map((point) => point.date), [d1, d2, d3]);
  const latest = points[2];
  assert.equal(latest.publishedAt, `${d3}T20:44:48.000Z`);
  assert.equal(latest.rates['10Y'], 5.01);
  assert.equal(latest.rates['1M'], 4.28);
  assert.equal(latest.rates['1.5M'], 4.30);
  assert.equal(latest.rates['30Y'], 5.37);
  assert.equal(Object.keys(latest.rates).length, 14, 'ровно 14 сроков, BC_30YEARDISPLAY не читаем');
  assert.equal('30YEARDISPLAY' in latest.rates, false);
  assert.equal(points[0].rates['10Y'], 5.07);
});

test('разбор не зависит от префикса пространства имён и допускает только дату без времени', () => {
  const points = parseTreasuryYieldXml(curveXml(FIXTURE_DATES, { prefix: '' }));
  assert.deepEqual(points.map((point) => point.date), FIXTURE_DATES);
  assert.equal(points[2].rates['2Y'], 4.79);
});

test('запись без 10Y пропускается; ни одной принятой записи — исключение с формой ответа', () => {
  const broken = curveXml([d1]).replace(/<d:BC_10YEAR>[\d.]+<\/d:BC_10YEAR>/, '');
  assert.throws(() => parseTreasuryYieldXml(broken), /ни одна запись не принята.*fields0=.*NEW_DATE\|BC_1MONTH/);
  assert.throws(() => parseTreasuryYieldXml('<html><body>maintenance</body></html>'), /нет ни одной записи <entry>/);
  assert.throws(() => parseTreasuryYieldXml(''), /пустой ответ/);
});

test('доходность вне правдоподобного диапазона не принимается, запись без 2Y и 10Y отбрасывается', () => {
  const xml = curveXml([d1, d2, d3]).replace('<d:BC_10YEAR>5.08</d:BC_10YEAR>', '<d:BC_10YEAR>480.08</d:BC_10YEAR>');
  const points = parseTreasuryYieldXml(xml);
  assert.deepEqual(points.map((point) => point.date), [d1, d3]);
});

test('current.json разбирается: дата MM/DD/YYYY, 14 сроков, время публикации', () => {
  const current = parseTreasuryCurrentJson(JSON.parse(currentJson()));
  assert.equal(current.date, d3);
  assert.equal(current.publishedAt, `${d3}T20:46:57.759Z`, 'время публикации — как его отдал издатель, до миллисекунд');
  assert.equal(current.rates['10Y'], 5.01);
  assert.equal(current.rates['1.5M'], 4.30);
  assert.equal(Object.keys(current.rates).length, 14);
});

test('current.json: незавершённая публикация — null, расхождение дат — исключение', () => {
  assert.equal(parseTreasuryCurrentJson(JSON.parse(currentJson(FIXTURE_DATES, { complete: false }))), null);
  assert.throws(
    () => parseTreasuryCurrentJson(JSON.parse(currentJson(FIXTURE_DATES, { effectiveDate: d2 }))),
    /не совпадает с effective_date/,
  );
  assert.throws(() => parseTreasuryCurrentJson(null), /не является объектом/);
});

test('слияние: одна точка на дату, свежий список перекрывает ранний, расхождение названо в заметке', () => {
  const xml = parseTreasuryYieldXml(curveXml());
  const same = parseTreasuryCurrentJson(JSON.parse(currentJson()));
  const merged = mergeTreasuryPoints(xml, [same]);
  assert.equal(merged.points.length, 3);
  assert.deepEqual(merged.notes, [], 'одинаковые значения — без заметок');
  assert.equal(merged.points[2].publishedAt, `${d3}T20:46:57.759Z`, 'время публикации — из более свежего списка');

  const revised = parseTreasuryCurrentJson(JSON.parse(currentJson(FIXTURE_DATES, { rates: [4.28, 4.30, 4.34, 4.34, 4.44, 4.51, 4.67, 4.79, 4.81, 4.85, 4.91, 5.02, 5.42, 5.37] })));
  const withRevision = mergeTreasuryPoints(xml, [revised]);
  assert.equal(withRevision.points[2].rates['10Y'], 5.02);
  assert.equal(withRevision.notes.length, 1);
  assert.match(withRevision.notes[0], /разошлись \(10Y 5\.01→5\.02\)/);
});

test('снимок: заголовок 10Y, изменения в б.п. к предыдущему наблюдению, три спреда, история', () => {
  const points = parseTreasuryYieldXml(curveXml());
  const snapshot = buildTreasurySnapshot(points, { now: NOW });
  assert.equal(snapshot.asOf, d3);
  assert.equal(snapshot.previousDate, d2);
  assert.equal(snapshot.ageDays, 0);
  assert.deepEqual(snapshot.headline, { tenor: '10Y', rate: 5.01, previousRate: 5.08, deltaBp: -7 });
  assert.equal(snapshot.publishedAt, `${d3}T20:44:48.000Z`);
  const byId = Object.fromEntries(snapshot.tenors.map((tenor) => [tenor.id, tenor]));
  assert.equal(byId['2Y'].deltaBp, -7);
  assert.equal(byId['3M'].deltaBp, 0);
  assert.equal(byId['30Y'].deltaBp, -5);
  assert.equal(byId['10Y'].label, '10 лет');
  assert.equal(byId['10Y'].months, 120);
  assert.equal(snapshot.tenors.length, 14);

  const spreads = Object.fromEntries(snapshot.spreads.map((spread) => [spread.id, spread]));
  assert.deepEqual(spreads['10y-2y'], { id: '10y-2y', label: '10 лет − 2 года', long: '10Y', short: '2Y', valueBp: 22, previousValueBp: 22, deltaBp: 0, inverted: false });
  assert.equal(spreads['10y-3m'].valueBp, 67);
  assert.equal(spreads['10y-3m'].deltaBp, -7, 'предыдущее: 5,08 − 4,34 = 74 б.п.');
  assert.equal(spreads['30y-10y'].valueBp, 36);
  assert.equal(spreads['30y-10y'].deltaBp, 2);
  assert.equal(spreads['30y-10y'].inverted, false);

  assert.equal(snapshot.history.tenor, '10Y');
  assert.deepEqual(snapshot.history.points, [
    { date: d1, value: 5.07 }, { date: d2, value: 5.08 }, { date: d3, value: 5.01 },
  ]);
  assert.equal(snapshot.history.min, 5.01);
  assert.equal(snapshot.history.max, 5.08);
});

test('отрицательный спред — факт с пометкой inverted, а не выброс', () => {
  const invertedRows = [
    [4.30, 4.32, 4.33, 4.35, 4.45, 4.55, 4.60, 4.70, 4.60, 4.40, 4.25, 4.10, 4.30, 4.40],
    [4.30, 4.32, 4.33, 4.36, 4.46, 4.56, 4.62, 4.72, 4.62, 4.42, 4.27, 4.12, 4.32, 4.42],
    [4.30, 4.32, 4.34, 4.36, 4.46, 4.57, 4.63, 4.74, 4.64, 4.44, 4.29, 4.14, 4.34, 4.44],
  ];
  const override = Object.fromEntries(FIXTURE_DATES.map((date, index) => [date, invertedRows[index]]));
  const snapshot = buildTreasurySnapshot(parseTreasuryYieldXml(curveXml(FIXTURE_DATES, { override })), { now: NOW });
  const spread = snapshot.spreads.find((row) => row.id === '10y-2y');
  assert.equal(spread.valueBp, -60);
  assert.equal(spread.deltaBp, 0);
  assert.equal(spread.previousValueBp, -60);
  assert.equal(spread.inverted, true);
});

test('снимок отказывается показывать старое и будущее: возраст > 10 дней, дата позже сегодня, одно наблюдение', () => {
  const points = parseTreasuryYieldXml(curveXml());
  const later = new Date(points[2].date);
  later.setUTCDate(later.getUTCDate() + TREASURY_MAX_OBSERVATION_AGE_DAYS + 1);
  assert.throws(() => buildTreasurySnapshot(points, { now: later }), /старше 10 дней — издатель не публикует/);
  const exactlyOld = new Date(points[2].date);
  exactlyOld.setUTCDate(exactlyOld.getUTCDate() + TREASURY_MAX_OBSERVATION_AGE_DAYS);
  assert.equal(buildTreasurySnapshot(points, { now: exactlyOld }).ageDays, TREASURY_MAX_OBSERVATION_AGE_DAYS, 'ровно 10 дней — ещё показываем');
  const before = new Date(`${d3}T00:00:00Z`);
  before.setUTCDate(before.getUTCDate() - 1);
  assert.throws(() => buildTreasurySnapshot(points, { now: before }), /позже сегодняшней/);
  assert.equal(buildTreasurySnapshot(points.slice(1), { now: NOW }).asOf, d3, 'двух наблюдений достаточно: есть предыдущая дата');
  assert.throws(() => buildTreasurySnapshot(points.slice(2), { now: NOW }), /минимум два наблюдения, получено 1/);
});

test('запрос: годовой XML + current.json; в январе добавляется прошлый год; отказ current.json — заметка, отказ XML — исключение', async () => {
  const calls = [];
  const makeFetch = ({ xmlYear = 2026, january = false, jsonFails = false, xmlFails = false } = {}) => async (url) => {
    calls.push(url);
    if (url.includes('par-yield-curve-rates-2026.xml')) {
      if (xmlFails) throw new Error('HTTP 500');
      return january ? curveXml([FIXTURE_DATES[2]]) : curveXml();
    }
    if (url.includes('par-yield-curve-rates-2025.xml')) {
      return curveXml([d1], { override: { [d1]: [4.20, 4.27, 4.30, 4.37, 4.36, 4.45, 4.57, 4.63, 4.69, 4.74, 4.81, 4.92, 5.33, 5.29] } }).replace(/id=4\d\d/g, 'id=1');
    }
    if (url === TREASURY_CURRENT_JSON_URL) {
      if (jsonFails) throw new Error('HTTP 503');
      return currentJson();
    }
    throw new Error(`неожидаемый адрес ${url}`);
  };

  const now = new Date(`${d3}T21:30:00Z`);
  // В фикстуре три наблюдения, поэтому порог «догрузить прошлый год» понижен: в живом файле к марту их больше 45.
  const result = await fetchTreasuryCurve({ fetchText: makeFetch(), now, minPointsBeforePreviousYear: 2 });
  assert.deepEqual(calls, [treasuryYearXmlUrl(2026), TREASURY_CURRENT_JSON_URL]);
  assert.deepEqual(result.points.map((point) => point.date), [d1, d2, d3]);
  assert.deepEqual(result.notes, []);
  assert.equal(result.requests.length, 2);

  calls.length = 0;
  const january = await fetchTreasuryCurve({ fetchText: makeFetch({ january: true }), now });
  assert.deepEqual(calls, [treasuryYearXmlUrl(2026), treasuryYearXmlUrl(2025), TREASURY_CURRENT_JSON_URL]);
  assert.equal(january.points.length, 2);
  assert.match(january.notes[0], /в файле 2026 года пока 1 наблюдений — добавлен файл 2025 года/);

  calls.length = 0;
  const noJson = await fetchTreasuryCurve({ fetchText: makeFetch({ jsonFails: true }), now, minPointsBeforePreviousYear: 2 });
  assert.equal(noJson.points.length, 3);
  assert.match(noJson.notes[0], /current\.json не прочитан \(HTTP 503\)/);

  calls.length = 0;
  await assert.rejects(
    fetchTreasuryCurve({ fetchText: makeFetch({ xmlFails: true }), now, minPointsBeforePreviousYear: 2 }),
    /годовой файл 2026 не прочитан — HTTP 500/,
  );
  assert.deepEqual(calls, [treasuryYearXmlUrl(2026)], 'после отказа годового файла current.json не спрашивается: без истории снимка не будет');
});

test('адреса и арифметика: URL по году, базисные пункты без «−0»', () => {
  assert.equal(treasuryYearXmlUrl(2026), 'https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rate-archives/par-yield-curve-rates-2026.xml');
  assert.equal(toBasisPoints(5.01 - 4.99), 2);
  assert.equal(toBasisPoints(4.79 - 4.86), -7);
  assert.ok(Object.is(toBasisPoints(-0.0001), 0), '−0 не должен печататься как «−0»');
});
