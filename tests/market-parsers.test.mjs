import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  officialRateAsOfLabel,
  parseKeyRateXml,
} from '../api/russia-insights.js';
import {
  buildKeyRateSteps,
  parseCbrDynamicXml,
} from '../api/russia-history.js';
import { parseReservesXml } from '../api/_shared/cbrReserves.js';
import { parseRuoniaXml } from '../api/_shared/cbrRuonia.js';

/**
 * Разборщики первоисточников — единственное место, где сайт может молча
 * начать врать: если формат ответа поменяется, числа не станут «примерно
 * такими же», они станут другими. Реальные ошибки уже были пойманы именно
 * здесь (пустая ячейка как 0, срок в годах), поэтому проверки живут в
 * репозитории, а не в чьей-то памяти.
 *
 * Проверки разбора ISS Мосбиржи (история индексов, блок ZCYC кривой ОФЗ,
 * TRADEDATE/SYSTIME) убраны 12.2026 вместе с самими разборщиками: данные
 * биржи сайт больше не запрашивает.
 */

test('future-dated CBR official rate is labeled as effective from that day', () => {
  assert.equal(officialRateAsOfLabel('2026-11-24', '2026-11-23'), 'Курс, действующий с 24.11');
  assert.equal(officialRateAsOfLabel('2026-11-23', '2026-11-23'), 'Официальный курс на 23.11');
  assert.equal(officialRateAsOfLabel('not-a-date', '2026-11-23'), null);
});

test('ЦБ XML_dynamic: запятые, номинал 10, пустые значения', () => {
  const xml = `<?xml version="1.0" encoding="windows-1251"?>
<ValCurs ID="R01235">
  <Record Date="28.10.2026"><Nominal>1</Nominal><Value>80,5307</Value><VunitRate>80,5307</VunitRate></Record>
  <Record Date="29.10.2026"><Nominal>1</Nominal><Value>80,8664</Value><VunitRate>80,8664</VunitRate></Record>
  <Record Date="26.10.2026"><Nominal>1</Nominal><Value></Value><VunitRate></VunitRate></Record>
  <Record Date="01.10.2026"><Nominal>10</Nominal><Value>8,5</Value><VunitRate>0,85</VunitRate></Record>
</ValCurs>`;

  const points = parseCbrDynamicXml(xml);
  assert.deepEqual(
    points.map((point) => point.date),
    ['2026-10-01', '2026-10-28', '2026-10-29'],
  );
  assert.equal(points[0].value, 0.85);
  assert.equal(points.at(-1).value, 80.8664);
  assert.deepEqual(parseCbrDynamicXml('<ValCurs></ValCurs>'), []);
});

test('ключевая ставка: точки изменения дают ту же ступень, что подневный ряд', () => {
  const changePoints = parseKeyRateXml(
    '<KR><DT>2026-07-24T00:00:00+03:00</DT><Rate>14.25</Rate></KR>' +
      '<KR><DT>2026-07-27T00:00:00+03:00</DT><Rate>14.00</Rate></KR>',
  );
  assert.deepEqual(buildKeyRateSteps(changePoints, '2026-07-29'), [
    { date: '2026-07-29', value: 14, since: '2026-07-27' },
  ]);
  // Ряд начинается ровно с началом окна: дату вступления в силу в такой
  // выборке не видно, поэтому она не утверждается (null), а не подставляется.
  assert.deepEqual(buildKeyRateSteps(changePoints, '2026-07-24'), [
    { date: '2026-07-24', value: 14.25, since: null },
    { date: '2026-07-27', value: 14, since: '2026-07-27' },
  ]);

  const daily = [
    { date: '2026-07-24', rate: 14.25 },
    { date: '2026-07-25', rate: 14.25 },
    { date: '2026-07-27', rate: 14 },
    { date: '2026-07-28', rate: 14 },
    { date: '2026-07-29', rate: 14 },
  ];
  assert.deepEqual(buildKeyRateSteps(daily, '2026-07-29'), [
    { date: '2026-07-29', value: 14, since: '2026-07-27' },
  ]);
  assert.equal(buildKeyRateSteps([], '2026-07-29').length, 0);
});

test('RUONIA: форма ответа ЦБ (ro/D0/ruo/vol), мусор отбрасывается', () => {
  // Ответ снят с живого вызова RuoniaXML 29.10.2026; значения сверены
  // с публичной таблицей ЦБ: 28.10 — 14,09 % и 992,86 млрд руб.
  const xml =
    '<RuoniaXMLResult><Ruonia>' +
    '<ro><D0>2026-10-28T00:00:00+03:00</D0><ruo>14.0900</ruo><vol>992.8600</vol>' +
    '<DateUpdate>2026-10-29T14:19:26.19+03:00</DateUpdate></ro>' +
    '<ro><D0>2026-10-27T00:00:00+03:00</D0><ruo>14.0400</ruo><vol>736.0900</vol>' +
    '<DateUpdate>2026-10-28T14:24:58.8+03:00</DateUpdate></ro>' +
    '<ro><D0>2026-10-26T00:00:00+03:00</D0><ruo></ruo><vol>810.27</vol></ro>' +
    '</Ruonia></RuoniaXMLResult>';

  const records = parseRuoniaXml(xml);
  assert.deepEqual(
    records.map((record) => record.date),
    ['2026-10-27', '2026-10-28'],
  );
  assert.equal(records.at(-1).rate, 14.09);
  assert.equal(records.at(-1).volume, 992.86);
  assert.deepEqual(parseRuoniaXml('<Ruonia></Ruonia>'), []);
});

test('международные резервы: недельный ряд mmrf7d, дубль val и мусор', () => {
  // Ответ снят с живого вызова mrrf7DXML 29.10.2026. В нём реально встречается
  // строка с двумя <val> подряд (24.07.2026). Значения сверены с публичной
  // таблицей ЦБ: 23.10 — 729,6; 16.10 — 723,2; 24.07 — 732,1 (одно число,
  // а не сумма двух).
  const xml =
    '<mrrf7DXMLResult><mmrf7d>' +
    '<mr><D0>2026-10-16T00:00:00+03:00</D0><val>723.20</val></mr>' +
    '<mr><D0>2026-10-23T00:00:00+03:00</D0><val>729.60</val></mr>' +
    '<mr><D0>2026-07-24T00:00:00+03:00</D0><val>732.10</val><val>732.10</val></mr>' +
    '<mr><D0>2026-10-09T00:00:00+03:00</D0><val></val></mr>' +
    '<mr><D0>не дата</D0><val>700.00</val></mr>' +
    '<mr><D0>2026-10-02T00:00:00+03:00</D0><val>0</val></mr>' +
    '</mmrf7d></mrrf7DXMLResult>';

  const records = parseReservesXml(xml);
  assert.deepEqual(
    records.map((record) => record.date),
    ['2026-07-24', '2026-10-16', '2026-10-23'],
  );
  // Дубль <val> не складывается: это одно и то же наблюдение.
  assert.equal(records[0].value, 732.1);
  assert.equal(records.at(-1).value, 729.6);
  assert.deepEqual(parseReservesXml('<mmrf7d></mmrf7d>'), []);
});
