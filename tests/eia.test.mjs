// Слот 37: дневной ряд спота Brent от U.S. EIA (RBRTE.D).
//
// Проверяем разбор ответа «по документации» на фикстурах — живой запрос требует
// ключа и выполняется отдельно (scripts/check-eia-live.mjs). Обе формы ответа
// EIA v2 обязаны читаться, ошибка API — превращаться в исключение, а ключ не
// должен попадать ни в текст ошибки, ни в лог.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EIA_ATTRIBUTION,
  EIA_BRENT,
  EIA_FACET_SERIES,
  EIA_HENRY_HUB,
  EIA_WTI_CUSHING,
  EIA_INSTRUMENT,
  EIA_LABEL,
  EIA_LEGACY_SERIES_ID,
  EIA_SERIES_ALIASES,
  EIA_SERIES_ID,
  EIA_REQUEST_LENGTH,
  eiaConfigured,
  eiaDailyUrl,
  eiaSeriesIdUrl,
  fetchEiaPoints,
  latestEiaPoint,
  normaliseEiaDate,
  parseEiaPoints,
} from '../supabase/functions/_shared/eia.ts';

const KEY = 'TESTKEY-do-not-log-1234567890';
const FETCHED_AT = '2026-12-07T09:00:00.000Z';

/**
 * Ответ маршрута petroleum/pri/spt/data в живой форме (07.12.2026): значение
 * строкой в поле `value`, код ряда в поле `series` — фасет `RBRTE`.
 */
const routePayload = {
  response: {
    total: 3,
    dateFormat: 'YYYY-MM-DD',
    frequency: 'daily',
    data: [
      { period: '2026-12-04', duoarea: 'EU', 'area-name': 'Europe', product: 'EPCB', 'product-name': 'Crude Oil, Brent', process: 'BRE', 'process-name': 'Spot Price', series: 'RBRTE', 'series-description': 'Europe Brent Spot Price FOB, Daily', value: '74.31', units: '$/bbl' },
      { period: '2026-12-03', duoarea: 'EU', 'area-name': 'Europe', product: 'EPCB', 'product-name': 'Crude Oil, Brent', process: 'BRE', 'process-name': 'Spot Price', series: 'RBRTE', 'series-description': 'Europe Brent Spot Price FOB, Daily', value: '73.88', units: '$/bbl' },
      { period: '2026-12-02', duoarea: 'EU', 'area-name': 'Europe', product: 'EPCB', 'product-name': 'Crude Oil, Brent', process: 'BRE', 'process-name': 'Spot Price', series: 'RBRTE', 'series-description': 'Europe Brent Spot Price FOB, Daily', value: '73.05', units: '$/bbl' },
    ],
  },
  request: { route: 'petroleum/pri/spt', facets: { series: ['RBRTE'] } },
  apiVersion: '2.56.0',
};

/** Ответ маршрута seriesid в форме документации: пары [YYYYMMDD, значение]. */
const seriesIdPayload = {
  series: [
    {
      series_id: 'PET.RBRTE.D',
      name: 'Europe Brent Spot Price FOB, Daily',
      units: 'Dollars per Barrel',
      f: 'D',
      unit: '$/bbl',
      last_updated: '2026-12-05T12:00:00Z',
      data: [['20261204', 74.31], ['20261203', 73.88], ['20261202', 73.05]],
    },
  ],
  request: { command: 'seriesid', series_id: 'PET.RBRTE.D' },
  apiVersion: '2.56.0',
};

test('константы слота 37: отдельный инструмент, обязательная атрибуция EIA', () => {
  assert.equal(EIA_SERIES_ID, 'RBRTE.D');
  // Фасет v2 — прежний id без префикса и суффикса частоты (PET.RBRTE.D → RBRTE),
  // как PET.RNGWHHD.D → RNGWHHD в документации; с «RBRTE.D» живой ответ 07.12.2026
  // содержал ноль строк.
  assert.equal(EIA_FACET_SERIES, 'RBRTE');
  assert.equal(EIA_LEGACY_SERIES_ID, 'PET.RBRTE.D');
  assert.deepEqual([...EIA_SERIES_ALIASES].sort(), ['PET.RBRTE.D', 'RBRTE', 'RBRTE.D', 'RBRTE_D']);
  assert.equal(EIA_INSTRUMENT, 'eia_brent_rbrte_d');
  assert.match(EIA_LABEL, /RBRTE\.D/);
  // EIA требует видимую атрибуцию при любом публичном использовании данных.
  assert.equal(EIA_ATTRIBUTION, 'Source: U.S. Energy Information Administration');
});

test('адреса запросов: фасет серии, дневная частота, ключ только в параметре', () => {
  const url = new URL(eiaDailyUrl(KEY));
  assert.equal(url.origin + url.pathname, 'https://api.eia.gov/v2/petroleum/pri/spt/data/');
  assert.equal(url.searchParams.get('facets[series][]'), EIA_FACET_SERIES);
  assert.equal(url.searchParams.get('frequency'), 'daily');
  assert.equal(url.searchParams.get('data[0]'), 'value');
  assert.equal(url.searchParams.get('sort[0][column]'), 'period');
  assert.equal(url.searchParams.get('sort[0][direction]'), 'desc');
  assert.equal(url.searchParams.get('length'), String(EIA_REQUEST_LENGTH));
  assert.equal(url.searchParams.get('api_key'), KEY);
  // 07.12.2026 живой API вернул HTTP 400 на этих именах: их быть не должно.
  // Допустимые имена параметров перечислены в тексте того отказа.
  for (const name of [...url.searchParams.keys()]) {
    assert.ok(
      ['frequency', 'data', 'facets', 'start', 'end', 'sort', 'offset', 'length', 'api_key']
        .includes(name.replace(/\[.*$/, '')),
      `недопустимое имя параметра EIA: ${name}`,
    );
    assert.ok(!/^(sortColumn|sortDirection|data)$/.test(name), `имя из отказавшего запроса: ${name}`);
  }

  const fallback = new URL(eiaSeriesIdUrl(KEY));
  assert.equal(fallback.origin + fallback.pathname, 'https://api.eia.gov/v2/seriesid/PET.RBRTE.D');
  assert.equal(fallback.searchParams.get('api_key'), KEY);
  // Ключ не зашит в константы модуля: без него адрес содержит пустой параметр.
  assert.equal(new URL(eiaDailyUrl('')).searchParams.get('api_key'), '');
});

test('eiaConfigured смотрит только в EIA_API_KEY и не возвращает значение', () => {
  assert.equal(eiaConfigured(() => undefined), false);
  assert.equal(eiaConfigured((name) => (name === 'EIA_API_KEY' ? '' : undefined)), false);
  assert.equal(eiaConfigured((name) => (name === 'EIA_API_KEY' ? 'x' : undefined)), true);
});

test('разбор маршрута petroleum/pri/spt/data: строки с period, значение строкой', () => {
  const points = parseEiaPoints(routePayload);
  assert.deepEqual(points, [
    { date: '2026-12-02', value: 73.05 },
    { date: '2026-12-03', value: 73.88 },
    { date: '2026-12-04', value: 74.31 },
  ]);
  assert.deepEqual(latestEiaPoint(points), { date: '2026-12-04', value: 74.31 });
  assert.equal(latestEiaPoint([]), null);
});

test('разбор маршрута seriesid: пары YYYYMMDD и число, сортировка по возрастанию', () => {
  assert.deepEqual(parseEiaPoints(seriesIdPayload), [
    { date: '2026-12-02', value: 73.05 },
    { date: '2026-12-03', value: 73.88 },
    { date: '2026-12-04', value: 74.31 },
  ]);
});

test('разбор маршрута seriesid: строки с period и единственный ряд без series_id', () => {
  // Живой seriesid 07.12.2026 пришёл строками response.data с полем series —
  // принимаем эту форму (в ответе без поля-идентификатора: адрес называет ряд)
  // и любое из имён ряда; чужой код ряда по-прежнему отбрасывается.
  const rows = {
    response: {
      total: 4,
      data: [
        { period: '2026-12-04', series: 'RBRTE', value: '74.31' },
        { period: '2026-12-03', series: 'PET.RBRTE.D', value: '73.88' },
        { period: 'bad', series: 'RBRTE', value: '1.00' },
        { period: '2026-12-02', series: 'RWTC', value: '70.00' },
      ],
    },
    request: { redirect: 'https://api.eia.gov/v2/petroleum/pri/spt/data/?api_key=SECRET' },
  };
  assert.deepEqual(parseEiaPoints(rows), [
    { date: '2026-12-03', value: 73.88 },
    { date: '2026-12-04', value: 74.31 },
  ]);
  // Несколько рядов (форма документации) без совпавшего идентификатора — не читаем ничего.
  const foreign = { series: [{ data: [['20261204', 70]] }, { data: [['20261204', 71]] }] };
  assert.throws(() => parseEiaPoints(foreign), /EIA: ряд пуст .*series=2/);
  // Чужой series внутри строк и мусор отбрасываются так же, как в основном маршруте.
  const mixed = {
    series: [
      {
        series_id: 'PET.RBRTE.D',
        data: [
          { period: '2026-12-04', series: 'RWTC.D', value: '71.00' },
          { period: '2026-12-04', series: 'RBRTE.D', value: '74.31' },
          ['20261203', 73.88],
          'garbage',
        ],
      },
    ],
  };
  assert.deepEqual(parseEiaPoints(mixed), [
    { date: '2026-12-03', value: 73.88 },
    { date: '2026-12-04', value: 74.31 },
  ]);
});

test('чужой series и мусорные строки отбрасываются, дубли схлопываются в последнюю', () => {
  const payload = {
    response: {
      data: [
        { period: '2026-12-04', series: 'RBRTE.D', 'RBRTE.D': '74.31' },
        { period: '2026-12-04', series: 'RBRTE.D', 'RBRTE.D': '74.44' },
        { period: '2026-12-04', series: 'RWTC.D', 'RWTC.D': '71.00' },
        { period: 'not-a-date', series: 'RBRTE.D', 'RBRTE.D': '70.00' },
        { period: '2026-12-01', series: 'RBRTE.D', 'RBRTE.D': 'n/a' },
      ],
    },
  };
  assert.deepEqual(parseEiaPoints(payload), [{ date: '2026-12-04', value: 74.44 }]);
});

test('ошибка API — исключение с кодом, а не пустой ряд', () => {
  assert.throws(() => parseEiaPoints({ error: 'Invalid API Key', code: '403' }), /EIA: Invalid API Key \(код 403\)/);
  assert.throws(() => parseEiaPoints({ error: 'Forbidden' }), /EIA: Forbidden/);
  assert.throws(() => parseEiaPoints({ response: { error: 'no data', code: 500 } }), /EIA: no data \(код 500\)/);
});

test('пустой или неузнаваемый ответ — исключение: «нет данных» не ноль и не прежняя цена', () => {
  assert.throws(() => parseEiaPoints({ response: { total: 0, data: [] } }), /EIA: ряд пуст/);
  // В тексте — форма ответа (имена ключей и счётчики), чтобы следующий отказ
  // можно было понять без живого запроса; значений в тексте нет.
  const empty = { response: { total: 0, data: [] }, request: { redirect: 'https://api.eia.gov/?api_key=SECRET' } };
  assert.throws(
    () => parseEiaPoints(empty),
    /EIA: ряд пуст — нет ни одной распознанной даты с ценой \[keys=response\|request response\.data=0\]/,
  );
  assert.throws(() => parseEiaPoints(empty), (error) => !String(error.message).includes('SECRET'));
  // Живой отказ 07.12.2026: фильтр по неверному значению фасета дал ноль строк,
  // а ответ seriesid с чужим кодом ряда не прошёл фильтр — текст называет форму
  // ответа и коды рядов, по ним нужный фасет виден без нового запроса.
  assert.throws(
    () => parseEiaPoints({ response: { total: 0, data: [] }, request: {}, apiVersion: '2' }),
    /EIA: ряд пуст .*keys=response\|request\|apiVersion response\.data=0\]/,
  );
  assert.throws(
    () => parseEiaPoints({ response: { total: 1, data: [{ period: '2026-12-04', series: 'RWTC', value: '70.00' }] } }),
    /EIA: ряд пуст .*series_in_rows=RWTC/,
  );
  assert.throws(() => parseEiaPoints({}), /EIA: в ответе нет ни response\.data, ни series/);
  assert.throws(() => parseEiaPoints(null), /EIA: ответ не является объектом/);
  assert.throws(() => parseEiaPoints('oops'), /EIA: ответ не является объектом/);
});

test('цена вне правдоподобного диапазона отвергается', () => {
  assert.throws(
    () => parseEiaPoints({ response: { data: [{ period: '2026-12-04', series: 'RBRTE.D', 'RBRTE.D': '0.5' }] } }),
    /вне правдоподобного диапазона/,
  );
  assert.throws(
    () => parseEiaPoints({ response: { data: [{ period: '2026-12-04', series: 'RBRTE.D', 'RBRTE.D': '5000' }] } }),
    /вне правдоподобного диапазона/,
  );
});

test('normaliseEiaDate понимает обе формы даты и не выдумывает дату из мусора', () => {
  assert.equal(normaliseEiaDate('2026-12-04'), '2026-12-04');
  assert.equal(normaliseEiaDate('20261204'), '2026-12-04');
  assert.equal(normaliseEiaDate(' 2026-12-04 '), '2026-12-04');
  assert.equal(normaliseEiaDate('2026-13-04'), null, 'нет тринадцатого месяца');
  assert.equal(normaliseEiaDate('2026-02-30'), null, '30 февраля не существует');
  assert.equal(normaliseEiaDate('2026/12/04'), null);
  assert.equal(normaliseEiaDate(20261204), null);
  assert.equal(normaliseEiaDate(null), null);
});

test('fetchEiaPoints: основной маршрут отказал — используется резервный того же ряда', async () => {
  const calls = [];
  const fetcher = async (url) => {
    calls.push(url);
    if (url.includes('/petroleum/pri/spt/data/')) throw new Error('HTTP 503 upstream unavailable');
    return seriesIdPayload;
  };
  const points = await fetchEiaPoints(fetcher, KEY, FETCHED_AT);
  assert.equal(points.at(-1).date, '2026-12-04');
  assert.equal(calls.length, 2);
  assert.match(calls[0], /petroleum\/pri\/spt\/data/);
  assert.match(calls[1], /seriesid\/PET\.RBRTE\.D/);
});

test('fetchEiaPoints: оба маршрута отказали — исключение называет оба маршрута и не раскрывает ключ', async () => {
  const fetcher = async () => {
    throw new Error(`request to https://api.eia.gov/v2/x?api_key=${KEY} failed`);
  };
  await assert.rejects(
    () => fetchEiaPoints(fetcher, KEY, FETCHED_AT),
    (error) => {
      const text = String(error.message);
      assert.match(text, /EIA: оба маршрута отказали/);
      assert.match(text, /petroleum\/pri\/spt\/data/);
      assert.match(text, /seriesid/);
      assert.equal(text.includes(KEY), false, 'ключ не должен попадать в текст ошибки');
      assert.equal(text.includes('api_key=TESTKEY'), false);
      return true;
    },
  );
});

test('fetchEiaPoints: без ключа ряд не запрашивается вовсе', async () => {
  let called = 0;
  await assert.rejects(
    () => fetchEiaPoints(async () => { called += 1; return routePayload; }, '', FETCHED_AT),
    /EIA: не задан EIA_API_KEY/,
  );
  assert.equal(called, 0);
});

test('fetchEiaPoints: дата наблюдения из будущего отвергается', async () => {
  const payload = {
    response: { data: [{ period: '2027-01-05', series: 'RBRTE.D', 'RBRTE.D': '80.00' }] },
  };
  await assert.rejects(
    () => fetchEiaPoints(async () => payload, KEY, FETCHED_AT),
    /EIA: оба маршрута отказали.*дат позже текущей/,
  );
});

test('fetchEiaPoints: ошибка API приходит как исключение с текстом EIA, ключ вырезан', async () => {
  await assert.rejects(
    () => fetchEiaPoints(async () => ({ error: `bad key ${KEY}`, code: '403' }), KEY, FETCHED_AT),
    (error) => {
      const text = String(error.message);
      assert.match(text, /код 403/);
      assert.equal(text.includes(KEY), false);
      return true;
    },
  );
});

// Слоты 40–41: те же маршруты и тот же разборщик, но другие серии и единицы.
// Главная проверка здесь — что чужой ряд не читается под нашим ключом: цена
// газа не должна попасть в ряд нефти, и наоборот.
test('WTI: серия RWTC.D читается, единица — USD за баррель', () => {
  const payload = {
    response: {
      data: [
        { period: '2026-12-09', series: 'RWTC', value: '62.41' },
        { period: '2026-12-08', series: 'RWTC', value: '61.90' },
        { period: '2026-12-07', series: 'RBRTE', value: '78.00' },
      ],
    },
  };
  const points = parseEiaPoints(payload, EIA_WTI_CUSHING);
  assert.deepEqual(points, [
    { date: '2026-12-08', value: 61.9 },
    { date: '2026-12-09', value: 62.41 },
  ]);
  assert.equal(EIA_WTI_CUSHING.unit, 'usd_per_barrel');
  assert.equal(EIA_WTI_CUSHING.aliases.includes('RBRTE'), false);
  // Параметры уходят в URLSearchParams, поэтому скобки закодированы: проверяем
  // и маршрут, и значение фасета, а не буквальную форму строки.
  assert.match(eiaDailyUrl(KEY, EIA_WTI_CUSHING), /^https:\/\/api\.eia\.gov\/v2\/petroleum\/pri\/spt\/data\//);
  assert.match(eiaDailyUrl(KEY, EIA_WTI_CUSHING), /=RWTC&/);
  assert.match(eiaSeriesIdUrl(KEY, EIA_WTI_CUSHING), /seriesid\/PET\.RWTC\.D/);
});

test('Henry Hub: серия RNGWHHD.D читается с газового маршрута, единица — USD за MMBtu', () => {
  const payload = {
    response: {
      data: [
        { period: '2026-12-09', series: 'RNGWHHD', value: '3.041' },
        { period: '2026-12-08', series: 'RNGWHHD', value: '3.118' },
        { period: '2026-12-07', series: 'RWTC', value: '61.90' },
      ],
    },
  };
  const points = parseEiaPoints(payload, EIA_HENRY_HUB);
  assert.deepEqual(points, [
    { date: '2026-12-08', value: 3.118 },
    { date: '2026-12-09', value: 3.041 },
  ]);
  assert.equal(EIA_HENRY_HUB.unit, 'usd_per_mmbtu');
  assert.match(eiaDailyUrl(KEY, EIA_HENRY_HUB), /^https:\/\/api\.eia\.gov\/v2\/natural-gas\/pri\/fut\/data\//);
  // Газ дешевле нефти: диапазон ряда свой, иначе баррельная проверка молча
  // отбросила бы нормальную цену газа как «вне правдоподобного».
  assert.ok(EIA_HENRY_HUB.max < EIA_BRENT.max);
  // 250 USD за MMBtu — уже не газ, а ошибка источника: диапазон ряда свой.
  assert.throws(() => parseEiaPoints({ response: { data: [{ period: '2026-12-09', series: 'RNGWHHD', value: '250' }] } }, EIA_HENRY_HUB),
    /вне правдоподобного диапазона/);
});

test('ряд Brent не принимает цену газа и наоборот: ключи серий не пересекаются', () => {
  const gas = { response: { data: [{ period: '2026-12-09', series: 'RNGWHHD', value: '3.041' }] } };
  assert.throws(() => parseEiaPoints(gas, EIA_BRENT), /ряд пуст/);
  const oil = { response: { data: [{ period: '2026-12-09', series: 'RWTC', value: '62.41' }] } };
  assert.throws(() => parseEiaPoints(oil, EIA_HENRY_HUB), /ряд пуст/);
});
