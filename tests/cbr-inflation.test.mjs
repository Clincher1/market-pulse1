// Инфляция ЦБ — ряд, у которого нет платного ключа.
//
// Место опасное: инфляция читается из разметки страницы ЦБ, и ошибка в разборе
// дала бы правдоподобное, но чужое число.
//
// Фикстура ниже — настоящие данные: строки таблицы инфляции со страницы ЦБ
// (за сентябрь 2026 — 6,35 %). Тесты базы изменения для золота Мосбиржи
// (GLDRUB_TOM, площадки CETS/CNGD) убраны 12.2026 вместе с рядом и его
// парсерами: они фиксировали поведение кода, которого больше нет.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  monthDative,
  monthEndDate,
  monthLabel,
  parseInflationTable,
  pickLatestInflation,
} from '../api/_shared/cbrInflation.js';

/** Строка таблицы ЦБ так, как она приходит в разметке. */
function row(month, keyRate, inflation, target) {
  return `<tr><td class="fixed">${month}</td><td>${keyRate}</td><td>${inflation}</td><td>${target}</td></tr>`;
}

const CBR_PAGE = `<!DOCTYPE html><html><body>
<div class="widget">
<table class="data">
<tr><th>Дата</th><th>Ключевая ставка, % годовых</th><th>Инфляция, % г/г</th><th>Цель по инфляции, %</th></tr>
${row('09.2026', '14,00', '6,35', '4,00')}
${row('08.2026', '14,00', '6,33', '4,00')}
${row('07.2026', '14,00', '5,98', '4,00')}
${row('06.2026', '14,25', '6,02', '4,00')}
${row('05.2026', '14,50', '5,31', '4,00')}
</table>
</div></body></html>`;

test('таблица инфляции читается из разметки страницы ЦБ', () => {
  const rows = parseInflationTable(CBR_PAGE);
  assert.deepEqual(rows.map((item) => item.month), [
    '2026-05',
    '2026-06',
    '2026-07',
    '2026-08',
    '2026-09',
  ]);
  const picked = pickLatestInflation(rows);
  assert.equal(picked.latest.inflation, 6.35);
  assert.equal(picked.latest.month, '2026-09');
  assert.equal(picked.latest.keyRate, 14);
  assert.equal(picked.previous.month, '2026-08');
});

test('страница печатает месяцы от новых к старым, а берётся последний по календарю', () => {
  // Обратный порядок — особенность страницы, а не повод показать май.
  const rows = parseInflationTable(CBR_PAGE);
  assert.equal(rows[0].month, '2026-05');
  assert.equal(pickLatestInflation(rows).latest.month, '2026-09');
});

test('выгрузка ЦБ с точкой вместо запятой даёт те же числа', () => {
  const exportTable = `<table><tr><td>Дата</td><td>Ключевая ставка, % годовых</td><td>Инфляция, % г/г</td><td>Цель по инфляции</td></tr>
    <tr><td>09.2026</td><td>14.00</td><td>6.35</td><td>4.00</td></tr>
    <tr><td>08.2026</td><td>14.00</td><td>6.33</td><td>4.00</td></tr></table>`;
  const rows = parseInflationTable(exportTable);
  assert.equal(rows.length, 2);
  assert.equal(pickLatestInflation(rows).latest.inflation, 6.35);
});

test('пустая и чужая разметка не превращаются в число', () => {
  assert.deepEqual(parseInflationTable(''), []);
  assert.deepEqual(parseInflationTable('<html><body>нет таблицы</body></html>'), []);
  // Календарь на той же странице: строки с днями месяца, а не с «ММ.ГГГГ».
  const calendar = `<table><tr><td>1</td><td>2</td><td>3</td><td>4</td></tr></table>`;
  assert.deepEqual(parseInflationTable(calendar), []);
  // Значение вне правдоподобия отбрасывается, а не подгоняется.
  const wild = `<table>${row('09.2026', '14,00', '6350,00', '4,00')}</table>`;
  assert.deepEqual(parseInflationTable(wild), []);
  assert.equal(pickLatestInflation([]), null);
});

test('месяц в подписи и дата конца месяца считаются честно', () => {
  assert.equal(monthLabel('2026-09'), 'сентябрь 2026');
  assert.equal(monthLabel('2026-01'), 'январь 2026');
  assert.equal(monthLabel(''), '');
  assert.equal(monthEndDate('2026-09'), '2026-09-30');
  assert.equal(monthEndDate('2026-02'), '2026-02-28');
  assert.equal(monthEndDate('2024-02'), '2024-02-29');
  assert.equal(monthEndDate('2026-13'), null);
  assert.equal(monthDative('2026-08'), 'августу');
  assert.equal(monthDative('2026-09'), 'сентябрю');
  assert.equal(monthDative(''), '');
});
