// BIS WS_CBPOL: ключевые ставки центробанков — разбор ответа и сводка.
//
// Форма ответа взята из живого ответа BIS 13.12.2026 (format=sdmx-json):
// серии адресуются индексами измерений FREQ:REF_AREA, наблюдения — индексами
// TIME_PERIOD, пропуск (выходной) приходит строкой "NaN". Тест ловит именно
// это: чужой формат, пропуск, выданный за ноль, и «предыдущую» ставку,
// взятую не оттуда.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BIS_ATTRIBUTION,
  BIS_CBPOL_AREAS,
  bisRequestUrl,
  parseCbpol,
  summarisePolicyRate,
} from '../supabase/functions/_shared/bis-cbpol.mjs';

/** Ответ в форме SDMX-JSON, как его отдаёт BIS (две экономики, окно 5 дней). */
function fixture() {
  return {
    data: {
      dataSets: [
        {
          series: {
            // CH — индекс 0 в REF_AREA, US — индекс 1; первый индекс — FREQ.
            '0:0': {
              observations: {
                0: ['0', 0, 0, null],
                1: ['0', 0, 0, null],
                2: ['NaN', 1, 0, null],
                3: ['0', 0, 0, null],
                4: ['0', 0, 0, null],
              },
            },
            '0:1': {
              observations: {
                0: ['3.75', 0, 0, null],
                1: ['3.875', 0, 0, null],
                2: ['NaN', 1, 0, null],
                3: ['3.875', 0, 0, null],
                4: ['3.875', 0, 0, null],
              },
            },
          },
        },
      ],
      structure: {
        dimensions: {
          series: [
            { id: 'FREQ', values: [{ id: 'D', name: 'Daily' }] },
            {
              id: 'REF_AREA',
              values: [
                { id: 'CH', name: 'Switzerland' },
                { id: 'US', name: 'United States' },
              ],
            },
          ],
          observation: [
            {
              id: 'TIME_PERIOD',
              values: [
                { id: '2026-12-01' },
                { id: '2026-12-02' },
                { id: '2026-12-03' },
                { id: '2026-12-04' },
                { id: '2026-12-05' },
              ],
            },
          ],
        },
      },
    },
  };
}

test('BIS: адрес запроса называет экономики и окно, а не «всё что есть»', () => {
  const url = bisRequestUrl('2025-11-08');
  assert.match(url, /^https:\/\/stats\.bis\.org\/api\/v2\/data\/dataflow\/BIS\/WS_CBPOL\/1\.0\/D\.US\+XM\+GB\+JP\+CN\+CH\?/);
  assert.match(url, /startPeriod=2025-11-08/);
  assert.match(url, /format=sdmx-json/);
  // Россия намеренно не в списке: её ставка на сайте берётся у ЦБ напрямую.
  assert.equal(url.includes('RU'), false);
  assert.deepEqual(BIS_CBPOL_AREAS.map((area) => area.code), ['US', 'XM', 'GB', 'JP', 'CN', 'CH']);
});

test('BIS: разбор ответа, пропуск «NaN» не превращается в ноль', () => {
  const areas = parseCbpol(fixture());
  const us = areas.find((area) => area.code === 'US');
  const ch = areas.find((area) => area.code === 'CH');
  assert.ok(us && ch);
  assert.equal(us.areaName, 'United States');
  // Суббота и воскресенье у BIS — пропуск; в ответе их нет вовсе, и это
  // правильнее, чем ровная линия из повторённого пятничного значения.
  assert.deepEqual(us.observations.map((point) => point.date), [
    '2026-12-01', '2026-12-02', '2026-12-04', '2026-12-05',
  ]);
  assert.deepEqual(us.observations.map((point) => point.value), [3.75, 3.875, 3.875, 3.875]);
  assert.deepEqual(ch.observations.map((point) => point.value), [0, 0, 0, 0]);
});

test('BIS: сводка даёт ставку, дату вступления в силу и изменение в п.п.', () => {
  const us = parseCbpol(fixture()).find((area) => area.code === 'US');
  const summary = summarisePolicyRate(us.observations, { today: '2026-12-13' });
  assert.equal(summary.ratePct, 3.875);
  assert.equal(summary.effectiveDate, '2026-12-02');
  assert.equal(summary.observedDate, '2026-12-05');
  assert.equal(summary.previousRatePct, 3.75);
  // Изменение — разница ставок, а не процент: +0,125 п.п., не +3,3 %.
  assert.equal(summary.changePp, 0.125);
  assert.deepEqual(summary.steps, [
    { date: '2026-12-01', value: 3.75 },
    { date: '2026-12-02', value: 3.875 },
  ]);
});

test('BIS: ставка вне правдоподобного диапазона — отказ, а не строка кэша', () => {
  assert.throws(
    () => summarisePolicyRate([{ date: '2026-12-01', value: 250 }], { today: '2026-12-13' }),
    /вне правдоподобного диапазона/,
  );
  assert.throws(
    () => summarisePolicyRate([{ date: '2026-12-20', value: 4 }], { today: '2026-12-13' }),
    /дат позже текущей/,
  );
  // Отрицательная ставка — законная (Швейцария), и проверка её не отбрасывает.
  const negative = summarisePolicyRate([{ date: '2026-12-01', value: -0.75 }], { today: '2026-12-13' });
  assert.equal(negative.ratePct, -0.75);
});

test('BIS: ответ без ряда и ответ без чисел — разные ошибки, обе громкие', () => {
  assert.throws(() => parseCbpol({ data: { dataSets: [{}] } }), /нет ряда/);
  assert.throws(() => parseCbpol({ nope: true }), /нет data/);
  const noNumbers = fixture();
  noNumbers.data.dataSets[0].series['0:0'].observations = { 0: ['NaN', 1, 0, null] };
  noNumbers.data.dataSets[0].series['0:1'].observations = { 0: ['NaN', 1, 0, null] };
  assert.throws(() => parseCbpol(noNumbers), /ни одного числового наблюдения/);
});

test('BIS: подпись источника — обязательная строка, а не украшение', () => {
  assert.equal(BIS_ATTRIBUTION, 'Source: BIS');
});

test('BIS: дата вступления в силу — не первая точка окна, если решение было раньше', () => {
  // Живой случай 13.12.2026: у Китая и Швейцарии ставка держится дольше
  // запрошенного окна, и начало постоянного ряда совпадает с первым днём окна.
  // Печатать этот день как дату решения нельзя — только «не позднее».
  const windowStart = summarisePolicyRate(
    [
      { date: '2025-11-08', value: 3 },
      { date: '2026-12-08', value: 3 },
    ],
    { today: '2026-12-13' },
  );
  assert.equal(windowStart.ratePct, 3);
  assert.equal(windowStart.effectiveDate, '2025-11-08');
  assert.equal(windowStart.effectiveDateExact, false);
  assert.equal(windowStart.changePp, null);

  // А когда изменение попало внутрь окна, дата настоящая.
  const inside = summarisePolicyRate(
    [
      { date: '2026-09-01', value: 3.5 },
      { date: '2026-09-17', value: 3.875 },
      { date: '2026-12-08', value: 3.875 },
    ],
    { today: '2026-12-13' },
  );
  assert.equal(inside.effectiveDate, '2026-09-17');
  assert.equal(inside.effectiveDateExact, true);
  assert.equal(inside.changePp, 0.375);
});
