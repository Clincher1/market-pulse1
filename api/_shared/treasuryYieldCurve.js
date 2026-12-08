/**
 * U.S. Department of the Treasury — Daily Treasury Par Yield Curve Rates (CMT).
 *
 * Зачем этот модуль. «Стоимость денег» на сайте начинается с базовой цены
 * долларового заимствования — кривой доходности казначейских бумаг США. Её
 * считает и публикует само Казначейство каждый рабочий день около 15:45 по
 * Нью-Йорку (около 20:45 UTC): это первоисточник, а не пересказ. Данные —
 * работа правительства США (17 U.S.C. § 105: авторское право на них не
 * распространяется), Казначейство заявляет свои данные открытыми для любого
 * использования; сайт показывает подпись «Source: U.S. Department of the
 * Treasury» и дату наблюдения у каждого числа.
 *
 * Два адреса одного издателя (проверены живьём 07.12.2026):
 *   1. Годовой архив в Atom/XML — история за год, по одной <entry> на день:
 *      https://home.treasury.gov/resource-center/data-chart-center/interest-rates/
 *        daily-treasury-rate-archives/par-yield-curve-rates-2026.xml
 *      В <content> лежат поля <d:NEW_DATE>, <d:BC_1MONTH>, <d:BC_1_5MONTH>,
 *      <d:BC_2MONTH>, <d:BC_3MONTH>, <d:BC_4MONTH>, <d:BC_6MONTH>,
 *      <d:BC_1YEAR> … <d:BC_30YEAR> и хвост <d:BC_30YEARDISPLAY> (дубль
 *      30-летней; не читаем). Последняя запись 07.12.2026 — 04.12.2026,
 *      обновлена в день публикации (20:44:48Z), то есть архив не отстаёт.
 *   2. «Текущее» значение в JSON — одно наблюдение с датой публикации:
 *      https://home.treasury.gov/api/rates/daily_treasury_yield_curve/current.json
 *      → { schema_version, complete, effective_date, published_at, current:
 *          { "Date": "12/04/2026", "1 Mo": "4.28", … "30 Yr": "5.37" } }
 *
 * Имена полей XML в живом ответе видны только по порядку значений (15 чисел
 * на запись, последнее равно предыдущему), поэтому разбор идёт по имени поля
 * через таблицу синонимов, а не по позиции: если имя не распознано, поле
 * игнорируется, а запись без 2Y и 10Y не принимается. Ошибка разбора —
 * исключение, а не «ноль»: пустой снимок выглядит как отказ ряда, а не как
 * кривая.
 *
 * Модуль без сети и без Deno: разбор и арифметику проверяют обычные тесты
 * (tests/treasury-yield-curve.test.mjs); запрос выполняет api/cost-of-money.js,
 * передавая сюда функцию fetch.
 */

export const TREASURY_SOURCE_ID = 'us-treasury';
export const TREASURY_PROVIDER = 'U.S. Department of the Treasury';
export const TREASURY_DATASET = 'Daily Treasury Par Yield Curve Rates (CMT)';
export const TREASURY_ATTRIBUTION = 'Source: U.S. Department of the Treasury — Daily Treasury Par Yield Curve Rates';
/** Страница ряда для человека: таблица за год и описание методики. */
export const TREASURY_DATASET_URL =
  'https://home.treasury.gov/resource-center/data-chart-center/interest-rates/TextView?type=daily_treasury_yield_curve&field_tdr_date_value=2026';
export const TREASURY_LICENCE_URL = 'https://fiscaldata.treasury.gov/api-documentation/';
export const TREASURY_LAW_URL = 'https://www.copyright.gov/title17/92chap1.html#105';
export const TREASURY_CURRENT_JSON_URL =
  'https://home.treasury.gov/api/rates/daily_treasury_yield_curve/current.json';

export function treasuryYearXmlUrl(year) {
  return `https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rate-archives/par-yield-curve-rates-${year}.xml`;
}

/**
 * Сроки кривой в порядке издателя. `months` — срок в месяцах: по нему точки
 * кривой расставляются на логарифмической оси, а не на равном расстоянии,
 * иначе разница «1 месяц / 3 месяца» и «10 лет / 30 лет» выглядела бы одинаковой.
 */
export const TREASURY_TENORS = Object.freeze([
  { id: '1M', label: '1 месяц', short: '1M', months: 1 },
  { id: '1.5M', label: '1,5 месяца', short: '1,5M', months: 1.5 },
  { id: '2M', label: '2 месяца', short: '2M', months: 2 },
  { id: '3M', label: '3 месяца', short: '3M', months: 3 },
  { id: '4M', label: '4 месяца', short: '4M', months: 4 },
  { id: '6M', label: '6 месяцев', short: '6M', months: 6 },
  { id: '1Y', label: '1 год', short: '1Y', months: 12 },
  { id: '2Y', label: '2 года', short: '2Y', months: 24 },
  { id: '3Y', label: '3 года', short: '3Y', months: 36 },
  { id: '5Y', label: '5 лет', short: '5Y', months: 60 },
  { id: '7Y', label: '7 лет', short: '7Y', months: 84 },
  { id: '10Y', label: '10 лет', short: '10Y', months: 120 },
  { id: '20Y', label: '20 лет', short: '20Y', months: 240 },
  { id: '30Y', label: '30 лет', short: '30Y', months: 360 },
]);

/** Поля XML по имени (без префикса пространства имён, заглавными). */
const XML_FIELDS = Object.freeze({
  BC_1MONTH: '1M', BC_1MO: '1M', BC_1M: '1M',
  BC_1_5MONTH: '1.5M', BC_15MONTH: '1.5M', BC_1_5MO: '1.5M', BC_15MO: '1.5M', 'BC_1.5MONTH': '1.5M',
  BC_2MONTH: '2M', BC_2MO: '2M',
  BC_3MONTH: '3M', BC_3MO: '3M',
  BC_4MONTH: '4M', BC_4MO: '4M',
  BC_6MONTH: '6M', BC_6MO: '6M',
  BC_1YEAR: '1Y', BC_1YR: '1Y', BC_1Y: '1Y',
  BC_2YEAR: '2Y', BC_2YR: '2Y', BC_2Y: '2Y',
  BC_3YEAR: '3Y', BC_3YR: '3Y', BC_3Y: '3Y',
  BC_5YEAR: '5Y', BC_5YR: '5Y', BC_5Y: '5Y',
  BC_7YEAR: '7Y', BC_7YR: '7Y', BC_7Y: '7Y',
  BC_10YEAR: '10Y', BC_10YR: '10Y', BC_10Y: '10Y',
  BC_20YEAR: '20Y', BC_20YR: '20Y', BC_20Y: '20Y',
  BC_30YEAR: '30Y', BC_30YR: '30Y', BC_30Y: '30Y',
});

/** Ключи current.json ровно так, как их печатает издатель. */
const JSON_FIELDS = Object.freeze({
  '1 Mo': '1M', '1.5 Month': '1.5M', '2 Mo': '2M', '3 Mo': '3M', '4 Mo': '4M', '6 Mo': '6M',
  '1 Yr': '1Y', '2 Yr': '2Y', '3 Yr': '3Y', '5 Yr': '5Y', '7 Yr': '7Y', '10 Yr': '10Y', '20 Yr': '20Y', '30 Yr': '30Y',
});

/** Спреды, которые сайт считает из той же кривой: длинный минус короткий срок. */
export const TREASURY_SPREADS = Object.freeze([
  { id: '10y-2y', long: '10Y', short: '2Y', label: '10 лет − 2 года' },
  { id: '10y-3m', long: '10Y', short: '3M', label: '10 лет − 3 месяца' },
  { id: '30y-10y', long: '30Y', short: '10Y', label: '30 лет − 10 лет' },
]);

/** Правдоподобный диапазон паушальной доходности, % годовых (в 2020–2021 короткие сроки уходили ниже нуля). */
export const TREASURY_RATE_MIN = -10;
export const TREASURY_RATE_MAX = 40;
/** Запись без этих сроков не принимается: по ним считаются заголовок и спреды. */
const REQUIRED_TENORS = Object.freeze(['2Y', '10Y']);
/** Меньше стольких сроков в записи — это не кривая, а обрывок. */
const MIN_TENORS_PER_POINT = 8;
/** Если в файле текущего года меньше стольких наблюдений (январь), догружаем прошлый год. */
export const TREASURY_MIN_POINTS_BEFORE_PREVIOUS_YEAR = 45;
/** Наблюдение старше стольких дней — издатель молчит, и сайт об этом говорит, а не показывает старое как текущее. */
export const TREASURY_MAX_OBSERVATION_AGE_DAYS = 10;

const ENTRY_RE = /<entry\b[^>]*>([\s\S]*?)<\/entry>/gi;
/** `<d:BC_10YEAR>5.01</d:BC_10YEAR>` → имя без префикса и значение. Контейнеры с детьми не совпадут: у них внутри есть `<`. */
const PROPERTY_RE = /<(?:[A-Za-z_][\w.-]*:)?([A-Za-z_][\w.-]*)>([^<]*)<\/(?:[A-Za-z_][\w.-]*:)?\1>/g;

function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function normaliseIsoDate(raw) {
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (!text) return null;
  const iso = text.length > 10 ? text.slice(0, 10) : text;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const ms = Date.parse(`${iso}T00:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === iso ? iso : null;
}

/** `12/04/2026` (MM/DD/YYYY — формат current.json) → `2026-12-04`; иначе `null`. */
function normaliseUsDate(raw) {
  const text = typeof raw === 'string' ? raw.trim() : '';
  const match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text);
  if (!match) return null;
  return normaliseIsoDate(`${match[3]}-${match[1].padStart(2, '0')}-${match[2].padStart(2, '0')}`);
}

function finiteRate(raw) {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (typeof raw !== 'string') return null;
  const text = raw.replace(/[%,\s]/g, '');
  if (!text || text === 'N/A') return null;
  const parsed = Number(text);
  if (!Number.isFinite(parsed) || parsed < TREASURY_RATE_MIN || parsed > TREASURY_RATE_MAX) return null;
  return parsed;
}

function acceptPoint(date, rates) {
  if (!date) return false;
  if (REQUIRED_TENORS.some((tenor) => rates[tenor] === undefined)) return false;
  return Object.keys(rates).length >= MIN_TENORS_PER_POINT;
}

function shapeOfEntries(text) {
  const entries = text.match(ENTRY_RE) ?? [];
  const first = entries[0] ?? '';
  const names = [...first.matchAll(PROPERTY_RE)].map((match) => match[1]);
  return `entries=${entries.length} fields0=${names.slice(0, 18).join('|')}`;
}

/**
 * Разбор годового Atom/XML. Возвращает наблюдения по возрастанию даты; у
 * каждого — дата, время публикации записи (если есть) и доходности по срокам.
 * Записи без даты или без обязательных сроков пропускаются; если не принято
 * ни одной — исключение с описанием формы ответа (без значений: ответ
 * публичный, но текст ошибки должен называть форму, а не пересказывать данные).
 */
export function parseTreasuryYieldXml(text) {
  if (typeof text !== 'string' || !text.trim()) throw new Error('Treasury XML: пустой ответ');
  const entries = text.match(ENTRY_RE) ?? [];
  if (!entries.length) {
    throw new Error('Treasury XML: в ответе нет ни одной записи <entry> (это не годовой файл кривой)');
  }
  const byDate = new Map();
  for (const entry of entries) {
    const fields = new Map();
    for (const match of entry.matchAll(PROPERTY_RE)) {
      const name = match[1];
      if (!fields.has(name)) fields.set(name, match[2].trim());
    }
    const date = normaliseIsoDate(fields.get('NEW_DATE') ?? fields.get('Date') ?? fields.get('date'));
    const rates = {};
    for (const [name, value] of fields) {
      const tenor = XML_FIELDS[name.toUpperCase()];
      if (!tenor) continue;
      const rate = finiteRate(value);
      if (rate !== null) rates[tenor] = rate;
    }
    if (!acceptPoint(date, rates)) continue;
    const updated = fields.get('updated');
    const publishedAt = updated && Number.isFinite(Date.parse(updated)) ? new Date(updated).toISOString() : null;
    byDate.set(date, { date, publishedAt, rates });
  }
  if (!byDate.size) {
    throw new Error(`Treasury XML: ни одна запись не принята (нет даты или сроков ${REQUIRED_TENORS.join(', ')}) [${shapeOfEntries(text)}]`);
  }
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * Разбор current.json — одного последнего наблюдения. Возвращает `null`, если
 * публикация ещё не завершена (`complete: false`) или данных нет; расхождение
 * даты в `current.Date` и `effective_date` — исключение: какое из двух чисел
 * верно, мы знать не можем, а показать «текущее» с неверной датой — враньё.
 */
export function parseTreasuryCurrentJson(payload) {
  if (!isRecord(payload)) throw new Error('Treasury current.json: ответ не является объектом');
  if (payload.complete === false) return null;
  const current = isRecord(payload.current) ? payload.current : null;
  if (!current) return null;
  const date = normaliseUsDate(current.Date) ?? normaliseIsoDate(current.Date);
  const rates = {};
  for (const [key, value] of Object.entries(current)) {
    const tenor = JSON_FIELDS[key] ?? XML_FIELDS[key.toUpperCase()];
    if (!tenor) continue;
    const rate = finiteRate(value);
    if (rate !== null) rates[tenor] = rate;
  }
  if (!acceptPoint(date, rates)) return null;
  const effective = normaliseIsoDate(payload.effective_date);
  if (effective && effective !== date) {
    throw new Error(`Treasury current.json: дата наблюдения ${date} не совпадает с effective_date ${effective}`);
  }
  const publishedRaw = typeof payload.published_at === 'string' ? payload.published_at : '';
  const publishedMs = Date.parse(publishedRaw);
  const publishedAt = Number.isFinite(publishedMs) ? new Date(publishedMs).toISOString() : null;
  return { date, publishedAt, rates };
}

/**
 * Склеить наблюдения из нескольких ответов: по одной точке на дату, более
 * поздние списки перекрывают ранние (current.json новее годового файла).
 * Если одна и та же дата в двух списках разошлась больше чем на 0,005 п.п.,
 * это записывается в заметки: принято значение из более позднего списка,
 * расхождение не спрятано.
 */
export function mergeTreasuryPoints(...lists) {
  const merged = new Map();
  const notes = [];
  for (const list of lists) {
    for (const point of list) {
      const existing = merged.get(point.date);
      if (existing) {
        const differs = TREASURY_TENORS.filter(({ id }) => {
          const before = existing.rates[id];
          const after = point.rates[id];
          return before !== undefined && after !== undefined && Math.abs(before - after) > 0.005;
        }).map(({ id }) => id);
        if (differs.length) {
          const detail = differs.slice(0, 3).map((id) => `${id} ${existing.rates[id]}→${point.rates[id]}`).join(', ');
          notes.push(`Казначейство: за ${point.date} значения в двух файлах издателя разошлись (${detail}); принято значение из более свежего файла`);
        }
      }
      merged.set(point.date, { ...existing, ...point, rates: { ...(existing?.rates ?? {}), ...point.rates } });
    }
  }
  return { points: [...merged.values()].sort((a, b) => a.date.localeCompare(b.date)), notes };
}

/** Базовые пункты без «−0»: разность доходностей в п.п., умноженная на 100. */
export function toBasisPoints(value) {
  const bp = Math.round(value * 100);
  return bp === 0 ? 0 : bp;
}

function historyFor(points, tenor, limit) {
  const rows = points.filter((point) => point.rates[tenor] !== undefined).map((point) => ({ date: point.date, value: point.rates[tenor] }));
  const window = rows.slice(-limit);
  const values = window.map((row) => row.value);
  return {
    tenor,
    points: window,
    firstDate: window[0]?.date ?? null,
    lastDate: window.at(-1)?.date ?? null,
    min: values.length ? Math.min(...values) : null,
    max: values.length ? Math.max(...values) : null,
  };
}

/**
 * Снимок для экрана из ряда наблюдений: последнее наблюдение, предыдущий
 * рабочий день (как его дал издатель — без подстановки пропущенных дней),
 * изменения в базисных пунктах, три спреда и линия 10Y за последние 65
 * наблюдений (примерно три месяца).
 *
 * Проверки, которые не дают показать старое или будущее как текущее:
 *  - дата последнего наблюдения не позже сегодняшней (UTC);
 *  - возраст последнего наблюдения не больше TREASURY_MAX_OBSERVATION_AGE дней
 *    (иначе издатель молчит, и сайт скажет «источник не ответил», а не
 *    покажет трёхнедельную кривую как сегодняшнюю);
 *  - наблюдений минимум два: без предыдущей даты изменение не считается.
 */
export function buildTreasurySnapshot(points, { now = new Date(), historyLimit = 65 } = {}) {
  const sorted = [...points].sort((a, b) => a.date.localeCompare(b.date));
  if (sorted.length < 2) {
    throw new Error(`Treasury: для снимка нужно минимум два наблюдения, получено ${sorted.length}`);
  }
  const today = now.toISOString().slice(0, 10);
  const latest = sorted.at(-1);
  const previous = sorted.at(-2);
  if (latest.date > today) throw new Error(`Treasury: дата наблюдения ${latest.date} позже сегодняшней (${today})`);
  const ageDays = Math.floor((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${latest.date}T00:00:00Z`)) / 86_400_000);
  if (ageDays > TREASURY_MAX_OBSERVATION_AGE_DAYS) {
    throw new Error(`Treasury: последнее наблюдение ${latest.date} старше ${TREASURY_MAX_OBSERVATION_AGE_DAYS} дней — издатель не публикует`);
  }

  const tenors = TREASURY_TENORS.map((tenor) => {
    const rate = latest.rates[tenor.id];
    const previousRate = previous.rates[tenor.id];
    return {
      ...tenor,
      rate: rate ?? null,
      previousRate: previousRate ?? null,
      deltaBp: rate !== undefined && previousRate !== undefined ? toBasisPoints(rate - previousRate) : null,
    };
  });

  const spreads = TREASURY_SPREADS.map((spread) => {
    const valueBp = toBasisPoints(latest.rates[spread.long] - latest.rates[spread.short]);
    const previousValueBp = toBasisPoints(previous.rates[spread.long] - previous.rates[spread.short]);
    const deltaBp = valueBp - previousValueBp;
    return {
      ...spread,
      valueBp,
      previousValueBp,
      // Оба слагаемых уже в базисных пунктах: разность не умножается повторно.
      deltaBp: deltaBp === 0 ? 0 : deltaBp,
      // Отрицательный спред — факт арифметики, а не прогноз рецессии.
      inverted: valueBp < 0,
    };
  });

  const history = historyFor(sorted, '10Y', historyLimit);
  const headline = {
    tenor: '10Y',
    rate: latest.rates['10Y'],
    previousRate: previous.rates['10Y'],
    deltaBp: toBasisPoints(latest.rates['10Y'] - previous.rates['10Y']),
  };

  return {
    asOf: latest.date,
    publishedAt: latest.publishedAt ?? null,
    previousDate: previous.date,
    previousPublishedAt: previous.publishedAt ?? null,
    ageDays,
    headline,
    tenors,
    spreads,
    history,
  };
}

/**
 * Запрос к издателю: годовой XML (и прошлогодний, если в текущем мало
 * наблюдений), затем current.json. Функция `fetch` передаётся вызывающим кодом,
 * поэтому модуль остаётся без сети. Ошибки HTTP/сети — исключение наверх;
 * пустой или не разобранный ответ — тоже исключение (см. разбор выше).
 */
export async function fetchTreasuryCurve({ fetchText, now = new Date(), minPointsBeforePreviousYear = TREASURY_MIN_POINTS_BEFORE_PREVIOUS_YEAR }) {
  const year = Number(now.toISOString().slice(0, 4));
  const requests = [];
  const read = async (label, url) => {
    requests.push(url);
    const text = await fetchText(url);
    return { label, text };
  };

  let yearPoints;
  try {
    const { text } = await read('year-xml', treasuryYearXmlUrl(year));
    yearPoints = parseTreasuryYieldXml(text);
  } catch (error) {
    throw new Error(`Treasury: годовой файл ${year} не прочитан — ${error instanceof Error ? error.message : String(error)}`);
  }

  const lists = [yearPoints];
  const notes = [];
  if (yearPoints.length < minPointsBeforePreviousYear) {
    try {
      const { text } = await read('previous-year-xml', treasuryYearXmlUrl(year - 1));
      lists.unshift(parseTreasuryYieldXml(text));
      notes.push(`Казначейство: в файле ${year} года пока ${yearPoints.length} наблюдений — добавлен файл ${year - 1} года`);
    } catch (error) {
      notes.push(`Казначейство: файл ${year - 1} года не прочитан (${error instanceof Error ? error.message : String(error)}) — показываем только ${year} год`);
    }
  }

  try {
    const { text } = await read('current-json', TREASURY_CURRENT_JSON_URL);
    const current = parseTreasuryCurrentJson(JSON.parse(text));
    if (current) lists.push([current]);
    else notes.push('Казначейство: current.json сообщил о незавершённой публикации — использован только годовой файл');
  } catch (error) {
    notes.push(`Казначейство: current.json не прочитан (${error instanceof Error ? error.message : String(error)}) — использован только годовой файл`);
  }

  const merged = mergeTreasuryPoints(...lists);
  return { points: merged.points, notes: [...notes, ...merged.notes], requests };
}
