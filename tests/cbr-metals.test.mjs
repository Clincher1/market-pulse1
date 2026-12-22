import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import {
  CBR_METALS, CBR_METALS_MAX_AGE_DAYS, CBR_METALS_SOURCE, buildCbrMetalsDocument,
  cbrMetalsIsStale, cbrMetalsRefreshDue, parseCbrMetalsXml, validateCbrMetalsDocument,
  buildCbrMetalsSchedule, effectiveCbrMetals,
} from '../src/lib/cbrMetals.mjs';
import { updateCbrMetals } from '../scripts/update-cbr-metals.mjs';
import { addStaticDocument } from '../scripts/static-document.mjs';

// Поведенческие тесты обновления берут собственный документ с фиксированными
// датами, а не data/cbr-metals.json. Рабочий поток обновления снимка запускает
// обновление справочника ЦБ в том же чекауте, поэтому к моменту прогона тестов
// метка lastAttemptOn в файле может быть сегодняшней, а дата ЦБ — новой; тест,
// читающий файл как неизменный образец, падал именно в тот день, когда ЦБ
// публикует цены. Проверки самого файла (источник, валюта, диапазоны значений)
// по-прежнему идут по data/cbr-metals.json.
const root = new URL('../', import.meta.url);
const repositoryDocument = JSON.parse(await readFile(new URL('data/cbr-metals.json', root), 'utf8'));

// Полностью независимый образец: в производственном файле может появиться
// `next` или другие поля, которые не должны менять сценарии с фиксированными датами.
const pinnedDocument = validateCbrMetalsDocument({
  schemaVersion: 1,
  currency: 'RUB',
  unit: '₽/г',
  effectiveDate: '2026-12-09',
  values: { XAU: '10192.08', XAG: '122.47', XPT: '3689.46', XPD: '2579.58' },
  source: { name: CBR_METALS_SOURCE.name, url: CBR_METALS_SOURCE.url },
  methodologyUrl: CBR_METALS_SOURCE.methodologyUrl,
  retrievedAt: '2026-12-09T16:56:00Z',
  lastAttemptOn: '2026-12-09',
});

function record(date, code, buy, sell = buy) {
  return `\n<Record Date="${date}" Code="${code}">\n<Buy>${buy}</Buy>\n<Sell>${sell}</Sell>\n</Record>`;
}

function xml(...records) {
  return `<?xml version="1.0" encoding="windows-1251"?>\n<metall>${records.join('')}\n</metall>`;
}

const twoDays = record('04.12.2026', '1', '9737,7')
  + record('04.12.2026', '2', '116,81')
  + record('04.12.2026', '3', '3562,83')
  + record('04.12.2026', '4', '2547,98')
  + record('05.12.2026', '1', '10092,85')
  + record('05.12.2026', '2', '123,54')
  + record('05.12.2026', '3', '3663,4')
  + record('05.12.2026', '4', '2572,5');

async function tempDocumentPath(t) {
  await mkdir(new URL('.local/', root), { recursive: true });
  const dir = await mkdtemp(new URL('.local/cbr-metals-', root));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return `${dir}/cbr-metals.json`;
}

test('XML ЦБ РФ разбирается в наблюдения с десятичной точкой и поддержкой пробелов', () => {
  const rows = parseCbrMetalsXml(xml(twoDays));
  assert.equal(rows.length, 8);
  assert.deepEqual(rows.map(row => row.ticker), [
    'XAU', 'XAG', 'XPT', 'XPD', 'XAU', 'XAG', 'XPT', 'XPD',
  ]);
  assert.equal(rows[0].effectiveDate, '2026-12-04');
  assert.equal(rows.at(-1).effectiveDate, '2026-12-05');
  assert.equal(rows.at(-4).value, '10092.85');
  assert.equal(rows.at(-1).value, '2572.5');
  const padded = parseCbrMetalsXml(xml(record('05.12.2026', '1', ' 3960, 25 '),
    record('05.12.2026', '2', '46,3'), record('05.12.2026', '3', '1400,5'), record('05.12.2026', '4', '900,25')));
  assert.equal(padded[0].value, '3960.25');
});

test('Разбор отвергает пустой ответ, чужой код металла, повтор и невозможную дату', () => {
  assert.throws(() => parseCbrMetalsXml(''), /empty or malformed/);
  assert.throws(() => parseCbrMetalsXml('<metall></metall>'), /empty or malformed/);
  assert.throws(() => parseCbrMetalsXml(xml(record('05.12.2026', '5', '1,5'))), /unexpected metal code/);
  assert.throws(() => parseCbrMetalsXml(xml(record('05.12.2026', '1', '10092,85'),
    record('05.12.2026', '1', '10093,15'))), /duplicate record/);
  assert.throws(() => parseCbrMetalsXml(xml(record('31.02.2026', '1', '100,5'))), /impossible date/);
  assert.throws(() => parseCbrMetalsXml(xml(record('05.12.2026', '1', 'десять'))), /unexpected decimal/);
});

test('Значение вне разумного диапазона металла останавливает разбор', () => {
  assert.throws(() => parseCbrMetalsXml(xml(record('05.12.2026', '1', '10092,85'),
    record('05.12.2026', '2', '3,5'), record('05.12.2026', '3', '3663,4'),
    record('05.12.2026', '4', '2572,5'))), /outside/);
});

test('Документ собирается из последней даты и требует полный набор четырёх металлов', () => {
  const document = buildCbrMetalsDocument(parseCbrMetalsXml(xml(twoDays)), {
    retrievedAt: '2026-12-09T12:00:00Z', lastAttemptOn: '2026-12-09',
  });
  assert.equal(document.effectiveDate, '2026-12-05');
  assert.deepEqual(Object.keys(document.values), ['XAU', 'XAG', 'XPT', 'XPD']);
  assert.deepEqual(document.values, {
    XAU: '10092.85', XAG: '123.54', XPT: '3663.4', XPD: '2572.5',
  });
  assert.equal(document.unit, '₽/г');
  assert.equal(document.currency, 'RUB');
  assert.deepEqual(document.source, { name: CBR_METALS_SOURCE.name, url: CBR_METALS_SOURCE.url });
  assert.throws(() => buildCbrMetalsDocument(parseCbrMetalsXml(xml(
    record('04.12.2026', '1', '9737,7'), record('04.12.2026', '2', '116,81'),
    record('04.12.2026', '3', '3562,83'), record('04.12.2026', '4', '2547,98'),
    record('05.12.2026', '1', '10092,85'), record('05.12.2026', '2', '123,54'),
  ))), /expected 4 metals on 2026-12-05, got 2/);
});

test('Проверка документа ловит подмену источника, лишний металл и число вместо строки', () => {
  assert.doesNotThrow(() => validateCbrMetalsDocument(repositoryDocument));
  const wrongSource = { ...repositoryDocument, source: { name: 'Другой источник', url: CBR_METALS_SOURCE.url } };
  assert.throws(() => validateCbrMetalsDocument(wrongSource), /unexpected source/);
  const extraMetal = { ...repositoryDocument, values: { ...repositoryDocument.values, XRH: '1.00' } };
  assert.throws(() => validateCbrMetalsDocument(extraMetal), /exactly four/);
  const numeric = { ...repositoryDocument, values: { ...repositoryDocument.values, XAU: 10092.85 } };
  assert.throws(() => validateCbrMetalsDocument(numeric), /invalid value for XAU/);
  assert.throws(() => validateCbrMetalsDocument({ ...repositoryDocument, unit: '$/oz' }), /currency or unit/);
  assert.throws(() => validateCbrMetalsDocument({ ...repositoryDocument, effectiveDate: '2026-12-32' }), /effectiveDate/);
});

test('Файл в репозитории свеж по дате и содержит все четыре металла ЦБ РФ', () => {
  const document = validateCbrMetalsDocument(repositoryDocument);
  assert.deepEqual(Object.keys(document.values).sort(), ['XAG', 'XAU', 'XPD', 'XPT']);
  for (const metal of CBR_METALS) {
    const value = Number(document.values[metal.ticker]);
    assert.ok(value >= metal.minValue && value <= metal.maxValue, metal.ticker);
  }
  assert.equal(document.unit, '₽/г');
  assert.ok(Number.isFinite(Date.parse(document.retrievedAt)), 'retrievedAt is a timestamp');
  assert.ok(document.effectiveDate >= '2026-11-01', document.effectiveDate);
});

test('Устаревание считается по календарным дням, будущая дата — тоже сигнал', () => {
  const document = validateCbrMetalsDocument(repositoryDocument);
  const day = offset => new Date(Date.parse(`${document.effectiveDate}T00:00:00Z`) + offset * 86_400_000)
    .toISOString().slice(0, 10);
  assert.equal(cbrMetalsIsStale(document, day(0)), false);
  assert.equal(cbrMetalsIsStale(document, day(CBR_METALS_MAX_AGE_DAYS)), false);
  assert.equal(cbrMetalsIsStale(document, day(CBR_METALS_MAX_AGE_DAYS + 1)), true);
  assert.equal(cbrMetalsIsStale(document, day(-1)), true);
  assert.equal(CBR_METALS_MAX_AGE_DAYS, 10);
  assert.equal(cbrMetalsIsStale({ ...document, effectiveDate: '2026-12-15' }, new Date('2026-12-14T21:00:00Z')), false, 'Moscow midnight, not UTC midnight');
});

test('source checks run each morning and retry after 15:45 until tomorrow is available', () => {
  const morning = { ...pinnedDocument, effectiveDate: '2026-12-10', lastAttemptOn: '2026-12-10', retrievedAt: '2026-12-10T05:00:00Z' };
  assert.equal(cbrMetalsRefreshDue(morning, new Date('2026-12-10T12:44:00Z')), false);
  assert.equal(cbrMetalsRefreshDue(morning, new Date('2026-12-10T12:46:00Z')), true);
  const afternoon = { ...morning, retrievedAt: '2026-12-10T13:00:00Z' };
  assert.equal(cbrMetalsRefreshDue(afternoon, new Date('2026-12-10T14:59:59Z')), false);
  assert.equal(cbrMetalsRefreshDue(afternoon, new Date('2026-12-10T15:00:00Z')), true);
  const announced = { ...afternoon, next: { effectiveDate: '2026-12-11', values: pinnedDocument.values } };
  assert.equal(cbrMetalsRefreshDue(announced, new Date('2026-12-10T20:00:00Z')), false);
  assert.equal(cbrMetalsRefreshDue(announced, new Date('2026-12-10T21:00:00Z')), true, 'midnight Moscow starts a new check');
  const missingCurrent = { ...morning, effectiveDate: '2026-12-09' };
  assert.equal(cbrMetalsRefreshDue(missingCurrent, new Date('2026-12-10T06:59:00Z')), false);
  assert.equal(cbrMetalsRefreshDue(missingCurrent, new Date('2026-12-10T07:00:00Z')), true, 'retry an old current date during the morning too');
});

test('Обновление: не дёргает сеть, если попытка сегодня уже была', async t => {
  const path = await tempDocumentPath(t);
  await writeFile(path, `${JSON.stringify(pinnedDocument)}\n`);
  let calls = 0;
  const result = await updateCbrMetals({
    path, now: new Date('2026-12-09T17:00:00Z'),
    fetchImpl: async () => { calls += 1; throw new Error('must not run'); },
  });
  assert.equal(calls, 0);
  assert.equal(result.status, 'skipped');
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), pinnedDocument);
});

test('Обновление: новая дата ЦБ заменяет файл, та же дата отмечает только попытку', async t => {
  const path = await tempDocumentPath(t);
  await writeFile(path, `${JSON.stringify(pinnedDocument)}\n`);
  const newer = xml(record('04.12.2026', '1', '9737,7'), record('04.12.2026', '2', '116,81'),
    record('04.12.2026', '3', '3562,83'), record('04.12.2026', '4', '2547,98'),
    record('10.12.2026', '1', '10100,55'), record('10.12.2026', '2', '124,1'),
    record('10.12.2026', '3', '3670,2'), record('10.12.2026', '4', '2580,4'));
  const result = await updateCbrMetals({
    path, now: new Date('2026-12-10T13:00:00Z'),
    fetchImpl: async () => new Response(newer, { status: 200 }),
  });
  assert.equal(result.status, 'updated');
  const written = JSON.parse(await readFile(path, 'utf8'));
  assert.equal(written.effectiveDate, '2026-12-10');
  assert.equal(written.values.XAU, '10100.55');
  assert.equal(written.lastAttemptOn, '2026-12-10');
  assert.equal(written.retrievedAt, '2026-12-10T13:00:00.000Z');

  const same = await updateCbrMetals({
    path, now: new Date('2026-12-11T13:00:00Z'),
    fetchImpl: async () => new Response(newer, { status: 200 }),
  });
  assert.equal(same.status, 'unchanged');
  const afterSame = JSON.parse(await readFile(path, 'utf8'));
  assert.equal(afterSame.effectiveDate, '2026-12-10');
  assert.equal(afterSame.lastAttemptOn, '2026-12-11');
});

test('Обновление: ошибка сети и подозрительный ответ оставляют прежний файл', async t => {
  const path = await tempDocumentPath(t);
  await writeFile(path, `${JSON.stringify(pinnedDocument)}\n`);
  const offline = await updateCbrMetals({
    path, now: new Date('2026-12-10T13:00:00Z'),
    fetchImpl: async () => { throw new Error('ECONNRESET'); },
  });
  assert.equal(offline.status, 'unavailable');
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), pinnedDocument);

  const broken = await updateCbrMetals({
    path, now: new Date('2026-12-10T13:00:00Z'),
    fetchImpl: async () => new Response('<html>captcha</html>', { status: 200 }),
  });
  assert.equal(broken.status, 'rejected');
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), pinnedDocument);

  const forbidden = await updateCbrMetals({
    path, now: new Date('2026-12-10T13:00:00Z'),
    fetchImpl: async () => new Response('nope', { status: 403 }),
  });
  assert.equal(forbidden.status, 'unavailable');
  assert.match(forbidden.reason, /HTTP 403/);
});

test('Обновление: --force игнорирует дневную очередь', async t => {
  const path = await tempDocumentPath(t);
  await writeFile(path, `${JSON.stringify(pinnedDocument)}\n`);
  let calls = 0;
  const result = await updateCbrMetals({
    path, now: new Date('2026-12-09T10:00:00Z'), force: true,
    fetchImpl: async () => { calls += 1; return new Response('<metall></metall>', { status: 200 }); },
  });
  assert.equal(calls, 1);
  assert.equal(result.status, 'rejected');
});

test('Статическая страница показывает блок учётных цен со ссылкой на ЦБ РФ', () => {
  const html = addStaticDocument('<div id="root"></div>', '', {
    cbrMetals: { document: pinnedDocument, now: new Date('2026-12-09T12:00:00Z') },
  });
  assert.match(html, /id="cbr-metals-title"/);
  for (const metal of CBR_METALS) {
    assert.match(html, new RegExp(`${metal.ticker} — ${metal.instrument}`));
  }
  assert.match(html, /datetime="2026-12-09"/);
  assert.match(html, /Учётные цены на аффинированные драгоценные металлы, ₽\/г/);
  assert.ok(html.includes(CBR_METALS_SOURCE.url));
  assert.ok(html.includes(CBR_METALS_SOURCE.methodologyUrl));
  assert.match(html, /не инвестиционная рекомендация/);
});

test('Статическая таблица переключает цены ЦБ ровно в полночь Москвы', () => {
  const document = { ...pinnedDocument, next: {
    effectiveDate: '2026-12-10',
    values: { XAU: '10100.55', XAG: '124.1', XPT: '3670.2', XPD: '2580.4' },
  } };
  const render = now => addStaticDocument('<div id="root"></div>', '', {
    cbrMetals: { document, now: new Date(now) },
  }).match(/<section class="cbr-metals"[\s\S]*?<\/section>/)[0];
  const before = render('2026-12-09T20:59:59Z');
  const after = render('2026-12-09T21:00:00Z');
  assert.match(before, /<time datetime="2026-12-09">/);
  assert.match(before, /они вступят в силу в указанную дату/i);
  assert.match(after, /<time datetime="2026-12-10">/);
  assert.doesNotMatch(after, /<time datetime="2026-12-09">/);
  assert.doesNotMatch(after, /они вступят в силу в указанную дату/i);
  // Verify values as well as dates; spaces in Russian thousands groups vary by runtime.
  assert.match(before.replace(/[\s\u00a0\u202f]/g, ''), /10192,08/);
  assert.match(after.replace(/[\s\u00a0\u202f]/g, ''), /10100,55/);
});


test('tomorrow prices are requested and activate at midnight Moscow, not before', async t => {
  const path = await tempDocumentPath(t);
  await writeFile(path, JSON.stringify({ ...pinnedDocument, effectiveDate: '2026-12-04', lastAttemptOn: '2026-12-08', retrievedAt: '2026-12-08T13:00:00Z' }));
  let requested;
  const result = await updateCbrMetals({ path, now: new Date('2026-12-09T13:00:00Z'),
    fetchImpl: async url => { requested = new URL(url); return new Response(xml(twoDays,
      record('10.12.2026', '1', '10100,55'), record('10.12.2026', '2', '124,1'),
      record('10.12.2026', '3', '3670,2'), record('10.12.2026', '4', '2580,4'))); } });
  assert.equal(requested.searchParams.get('date_req2'), '10.12.2026');
  assert.equal(result.document.effectiveDate, '2026-12-05');
  assert.equal(result.document.next.effectiveDate, '2026-12-10');
  assert.equal(effectiveCbrMetals(result.document, new Date('2026-12-09T20:59:59Z')).effectiveDate, '2026-12-05');
  assert.equal(effectiveCbrMetals(result.document, new Date('2026-12-09T21:00:00Z')).effectiveDate, '2026-12-10');
  await updateCbrMetals({ path, now: new Date('2026-12-09T21:10:00Z'), fetchImpl: async () => { throw new Error('offline'); } });
  assert.equal(JSON.parse(await readFile(path, 'utf8')).effectiveDate, '2026-12-10', 'known next price remains active even if source is offline');
});

test('incomplete future records and rolled-back source cannot replace valid current data', async t => {
  const path = await tempDocumentPath(t);
  await writeFile(path, JSON.stringify(pinnedDocument));
  const futureIncomplete = xml(twoDays, record('10.12.2026', '1', '10000'));
  const result = await updateCbrMetals({ path, now: new Date('2026-12-09T13:00:00Z'), force: true,
    fetchImpl: async () => new Response(futureIncomplete) });
  assert.equal(result.status, 'rejected');
  assert.equal(JSON.parse(await readFile(path, 'utf8')).effectiveDate, pinnedDocument.effectiveDate);
  assert.throws(() => buildCbrMetalsSchedule(parseCbrMetalsXml(xml(record('10.12.2026', '1', '10000'))), new Date('2026-12-09T13:00:00Z')));
});

test('same-day source corrections are not silently discarded', async t => {
  const path = await tempDocumentPath(t);
  await writeFile(path, JSON.stringify(pinnedDocument));
  const corrected = xml(record('09.12.2026', '1', '10100,55'), record('09.12.2026', '2', '124,1'),
    record('09.12.2026', '3', '3670,2'), record('09.12.2026', '4', '2580,4'));
  const result = await updateCbrMetals({ path, now: new Date('2026-12-10T13:00:00Z'), fetchImpl: async () => new Response(corrected) });
  assert.equal(result.status, 'updated');
  assert.equal(JSON.parse(await readFile(path, 'utf8')).values.XAU, '10100.55');
});

test('a previously obtained future set survives an older partial source response', async t => {
  const path = await tempDocumentPath(t);
  const scheduled = { ...pinnedDocument, effectiveDate: '2026-12-05', lastAttemptOn: '2026-12-08',
    next: { effectiveDate: '2026-12-10', values: { XAU: '10100.55', XAG: '124.1', XPT: '3670.2', XPD: '2580.4' } } };
  await writeFile(path, JSON.stringify(scheduled));
  const result = await updateCbrMetals({ path, now: new Date('2026-12-09T13:00:00Z'), force: true,
    fetchImpl: async () => new Response(xml(twoDays)) });
  assert.deepEqual(result.document.next, scheduled.next);
});
