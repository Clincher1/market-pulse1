import test from 'node:test';
import assert from 'node:assert/strict';

import {
  GRAMS_PER_TROY_OUNCE,
  buildGoldRub,
  pickGoldObservation,
  ruDate,
} from '../src/lib/goldRub.ts';

// Золото в рублях за грамм — расчёт сайта из двух разрешённых рядов: мирового
// спота XAU/USD (доллары за тройскую унцию, датированные закрытия) и
// официального курса доллара Банка России. Биржевой рублёвой котировки на
// сайте нет с 12.2026, и этот расчёт не должен притворяться котировкой:
// формула, даты обоих слагаемых и расхождение дат — на экране.
//
// Числа — настоящие: закрытие XAU/USD 3 809,59 $/унц. (06.12.2026, GoldPrice.dev,
// строка кэша `gold`), официальный курс 83,3782 ₽ за $ (на 05.12.2026, ЦБ).

const NBSP = '\u00A0';
const plain = (text) => String(text ?? '').replaceAll(NBSP, ' ');

const GOLD_ASSET = {
  id: 'gold',
  sparkline: [3784.11, 3812.4, 3800.02, 3809.59],
  sparkDates: ['2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06'],
};

test('тройская унция — 31,1034768 г: пересчёт в граммы не «примерно 31»', () => {
  assert.equal(GRAMS_PER_TROY_OUNCE, 31.1034768);
});

test('грамм в рублях = ($/унц. ÷ 31,1035 г) × курс; формула и даты напечатаны', () => {
  const fact = buildGoldRub({ gold: { value: 3809.59, date: '2026-12-06' }, goldSource: 'GoldPrice.dev · XAU/USD spot, задержка 15 минут', usdRub: 83.3782, usdRubDate: '2026-12-05' });
  assert.ok(fact);
  const expected = (3809.59 / 31.1034768) * 83.3782;
  assert.equal(Math.abs(fact.rubPerGram - expected) < 1e-9, true);
  assert.equal(plain(fact.valueLabel), `${expected.toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).replaceAll(NBSP, ' ')} ₽/г`);
  assert.equal(plain(fact.formula), '3 809,59 $/унц. ÷ 31,1035 г/унц. × 83,3782 ₽/$');
  assert.equal(fact.sameDate, false);
  assert.equal(
    plain(fact.basis),
    'золото — закрытие 06.12.2026, GoldPrice.dev; курс — официальный курс Банка России на 05.12.2026. Даты не совпадают: сайт не подгоняет наблюдения друг под друга',
  );
});

test('если в ряду золота есть закрытие на дату курса — берётся оно, и даты совпадают', () => {
  const observation = pickGoldObservation(GOLD_ASSET, '2026-12-05');
  assert.deepEqual(observation, { value: 3800.02, date: '2026-12-05' });
  const fact = buildGoldRub({ gold: observation, usdRub: 83.3782, usdRubDate: '2026-12-05' });
  assert.ok(fact);
  assert.equal(fact.sameDate, true);
  assert.equal(plain(fact.basis), 'золото — закрытие 05.12.2026; курс — официальный курс Банка России на 05.12.2026');
  assert.equal(Math.round(fact.rubPerGram * 100) / 100, Math.round(((3800.02 / 31.1034768) * 83.3782) * 100) / 100);
});

test('нет закрытия на дату курса — берётся последнее закрытие, а не «ближайшее по смыслу»', () => {
  assert.deepEqual(pickGoldObservation(GOLD_ASSET, '2026-12-07'), { value: 3809.59, date: '2026-12-06' });
  assert.deepEqual(pickGoldObservation(GOLD_ASSET, '2026-11-30'), { value: 3809.59, date: '2026-12-06' });
  // Дата курса не читается — тоже последнее закрытие (расхождение покажет basis).
  assert.deepEqual(pickGoldObservation(GOLD_ASSET, 'not-a-date'), { value: 3809.59, date: '2026-12-06' });
});

test('без дат, с битым рядом или с нулем золота числа нет — нет и строки', () => {
  assert.equal(pickGoldObservation(undefined, '2026-12-05'), null);
  assert.equal(pickGoldObservation({ sparkline: [1, 2], sparkDates: ['2026-12-05'] }, '2026-12-05'), null);
  assert.equal(pickGoldObservation({ sparkline: [], sparkDates: [] }, '2026-12-05'), null);
  // Ряд с нулём («до первой сделки») целиком не читается, даже если нужная дата
  // валидна: одно подозрительное значение — повод не доверять ряду.
  assert.equal(pickGoldObservation({ sparkline: [3800, 0], sparkDates: ['2026-12-05', '2026-12-06'] }, '2026-12-05'), null);
  assert.equal(pickGoldObservation({ sparkline: [3800, 0], sparkDates: ['2026-12-05', '2026-12-06'] }, '2026-12-06'), null);
  assert.equal(pickGoldObservation({ sparkline: [3800], sparkDates: ['06.12.2026'] }, '2026-12-06'), null);
});

test('без любого слагаемого строка не считается: курс без даты или ноль — не результат', () => {
  const gold = { value: 3809.59, date: '2026-12-06' };
  assert.equal(buildGoldRub({ gold: null, usdRub: 83.3782, usdRubDate: '2026-12-05' }), null);
  assert.equal(buildGoldRub({ gold, usdRub: null, usdRubDate: '2026-12-05' }), null);
  assert.equal(buildGoldRub({ gold, usdRub: 0, usdRubDate: '2026-12-05' }), null);
  assert.equal(buildGoldRub({ gold, usdRub: Number.NaN, usdRubDate: '2026-12-05' }), null);
  assert.equal(buildGoldRub({ gold, usdRub: 83.3782, usdRubDate: null }), null);
  assert.equal(buildGoldRub({ gold, usdRub: 83.3782, usdRubDate: '05.12.2026' }), null);
  assert.equal(buildGoldRub({ gold: { value: 0, date: '2026-12-06' }, usdRub: 83.3782, usdRubDate: '2026-12-05' }), null);
  assert.equal(buildGoldRub({ gold: { value: 3809.59, date: '' }, usdRub: 83.3782, usdRubDate: '2026-12-05' }), null);
});

test('подпись источника золота необязательна: без неё basis называет только закрытие и банк', () => {
  const fact = buildGoldRub({ gold: { value: 3809.59, date: '2026-12-06' }, usdRub: 83.3782, usdRubDate: '2026-12-06' });
  assert.ok(fact);
  assert.equal(plain(fact.basis), 'золото — закрытие 06.12.2026; курс — официальный курс Банка России на 06.12.2026');
});

test('дата в подписи — день.месяц.год, как на плитках курсов', () => {
  assert.equal(ruDate('2026-12-05'), '05.12.2026');
});
