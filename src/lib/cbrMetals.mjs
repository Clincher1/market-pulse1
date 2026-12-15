/**
 * Учётные цены Банка России на аффинированные драгоценные металлы.
 *
 * Справочный блок рядом со статическим снимком: ЦБ РФ ежедневно (по рабочим
 * дням) устанавливает учётные цены на золото, серебро, платину и палладий
 * в рублях за грамм. Цены рассчитываются по лондонскому споту на 15:30 МСК
 * и применяются со следующего календарного дня (Указание № 6799-У).
 *
 * Это не котировки рынка и не инвестиционная рекомендация: блок только
 * показывает официальные учётные цены и дату, с которой они действуют.
 *
 * Модуль на чистом JS: его импортируют React-компонент, сборщик статических
 * страниц и скрипт обновления `data/cbr-metals.json`.
 */

export const CBR_METALS_SOURCE = Object.freeze({
  name: 'Банк России',
  url: 'https://www.cbr.ru/hd_base/metall/metall_base_new/',
  xmlUrl: 'https://www.cbr.ru/scripts/xml_metall.asp',
  methodologyUrl: 'https://www.cbr.ru/hd_base/metall/',
});

export const CBR_METALS_UNIT = '₽/г';
export const CBR_METALS_CURRENCY = 'RUB';
/** Допустимый возраст последней учётной цены: праздники и задержки публикации. */
export const CBR_METALS_MAX_AGE_DAYS = 10;

/**
 * Коды `Code` в XML ЦБ: 1 — золото, 2 — серебро, 3 — платина, 4 — палладий.
 * Диапазоны — грубая защита от подмены порядка и разбора не того числа:
 * они на порядок шире наблюдаемых значений в рублях за грамм.
 */
export const CBR_METALS = Object.freeze([
  Object.freeze({ code: '1', ticker: 'XAU', instrument: 'Золото', minValue: 1000, maxValue: 200000 }),
  Object.freeze({ code: '2', ticker: 'XAG', instrument: 'Серебро', minValue: 10, maxValue: 50000 }),
  Object.freeze({ code: '3', ticker: 'XPT', instrument: 'Платина', minValue: 500, maxValue: 100000 }),
  Object.freeze({ code: '4', ticker: 'XPD', instrument: 'Палладий', minValue: 500, maxValue: 100000 }),
]);

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const DECIMAL = /^\d+(?:\.\d+)?$/;
const RECORD = /<Record\b([^>]*)>([\s\S]*?)<\/Record>/gi;
const TAG = (tag) => new RegExp(`<${tag}>\\s*([^<]*?)\\s*</${tag}>`, 'i');

export function validIsoDate(value) {
  if (typeof value !== 'string' || !ISO_DATE.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function attribute(attributes, name) {
  const match = new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`, 'i').exec(attributes);
  return match ? match[1].trim() : null;
}

function decimal(raw) {
  const value = String(raw ?? '').trim().replace(/\s+/g, '').replace(',', '.');
  if (!DECIMAL.test(value)) throw new Error(`CBR metals: unexpected decimal "${raw}"`);
  return value;
}

function cbrDate(raw) {
  const match = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(String(raw ?? '').trim());
  if (!match) throw new Error(`CBR metals: unexpected date "${raw}"`);
  const iso = `${match[3]}-${match[2]}-${match[1]}`;
  if (!validIsoDate(iso)) throw new Error(`CBR metals: impossible date "${raw}"`);
  return iso;
}

/**
 * Разбирает XML `scripts/xml_metall.asp`. Возвращает наблюдения, отсортированные
 * по дате вступления в силу. Значения остаются строками без округления.
 */
export function parseCbrMetalsXml(xml) {
  if (typeof xml !== 'string' || !xml.includes('<Record')) {
    throw new Error('CBR metals: empty or malformed XML');
  }
  const byCode = new Map(CBR_METALS.map(metal => [metal.code, metal]));
  const rows = [];
  for (const [, attributes, body] of xml.matchAll(RECORD)) {
    const date = cbrDate(attribute(attributes, 'Date'));
    const code = attribute(attributes, 'Code');
    const metal = byCode.get(code);
    if (!metal) throw new Error(`CBR metals: unexpected metal code "${code}"`);
    const buy = TAG('Buy').exec(body)?.[1];
    const sell = TAG('Sell').exec(body)?.[1] ?? buy;
    rows.push({ effectiveDate: date, code, ticker: metal.ticker, value: decimal(buy), sellValue: decimal(sell) });
  }
  return validateCbrMetalsObservations(rows);
}

/** Проверки полноты и диапазонов для списка наблюдений. */
export function validateCbrMetalsObservations(rows) {
  if (!Array.isArray(rows) || rows.length === 0) throw new Error('CBR metals: no observations');
  const seen = new Set();
  for (const row of rows) {
    if (!validIsoDate(row?.effectiveDate)) throw new Error('CBR metals: invalid effective date');
    const metal = CBR_METALS.find(item => item.code === row.code && item.ticker === row.ticker);
    if (!metal) throw new Error(`CBR metals: unknown metal "${row.ticker}"`);
    if (seen.has(`${row.effectiveDate}|${row.code}`)) {
      throw new Error(`CBR metals: duplicate record ${row.effectiveDate} ${row.ticker}`);
    }
    seen.add(`${row.effectiveDate}|${row.code}`);
    const value = Number(row.value);
    if (!Number.isFinite(value) || row.value !== row.value.trim() || !DECIMAL.test(row.value)) {
      throw new Error(`CBR metals: invalid value for ${row.ticker}`);
    }
    if (value < metal.minValue || value > metal.maxValue) {
      throw new Error(`CBR metals: ${row.ticker} value ${row.value} outside ${metal.minValue}–${metal.maxValue}`);
    }
  }
  return [...rows].sort((a, b) => a.effectiveDate.localeCompare(b.effectiveDate) || a.code.localeCompare(b.code));
}

/**
 * Собирает документ `data/cbr-metals.json` из наблюдений: берётся последняя
 * дата, с которой действуют учётные цены, и требует полный набор четырёх металлов.
 */
export function buildCbrMetalsDocument(rows, { retrievedAt, lastAttemptOn } = {}) {
  const observations = validateCbrMetalsObservations(rows);
  const effectiveDate = observations.at(-1).effectiveDate;
  const latest = observations.filter(row => row.effectiveDate === effectiveDate);
  if (latest.length !== CBR_METALS.length) {
    throw new Error(`CBR metals: expected ${CBR_METALS.length} metals on ${effectiveDate}, got ${latest.length}`);
  }
  const stamp = retrievedAt ?? new Date().toISOString();
  if (!Number.isFinite(new Date(stamp).getTime())) throw new Error('CBR metals: invalid retrievedAt');
  return {
    schemaVersion: 1,
    currency: CBR_METALS_CURRENCY,
    unit: CBR_METALS_UNIT,
    effectiveDate,
    values: Object.fromEntries(CBR_METALS.map(metal => {
      const row = latest.find(item => item.code === metal.code);
      if (!row) throw new Error(`CBR metals: missing ${metal.ticker} on ${effectiveDate}`);
      return [metal.ticker, row.value];
    })),
    source: { name: CBR_METALS_SOURCE.name, url: CBR_METALS_SOURCE.url },
    methodologyUrl: CBR_METALS_SOURCE.methodologyUrl,
    retrievedAt: stamp,
    lastAttemptOn: lastAttemptOn ?? stamp.slice(0, 10),
  };
}

/** Select the currently effective complete set and, if published, the next set.
 * Future prices must never displace today's prices before midnight in Moscow. */
export function buildCbrMetalsSchedule(rows, now = new Date()) {
  const observations = validateCbrMetalsObservations(rows);
  const today = moscowParts(now).date;
  const current = observations.filter(row => row.effectiveDate <= today);
  if (!current.length) throw new Error('CBR metals: no currently effective observations');
  const doc = buildCbrMetalsDocument(current, { retrievedAt: now.toISOString(), lastAttemptOn: today });
  const futureDates = [...new Set(observations.filter(row => row.effectiveDate > today).map(row => row.effectiveDate))].sort();
  if (futureDates.length) {
    const nextDate = futureDates[0];
    const next = buildCbrMetalsDocument(observations.filter(row => row.effectiveDate === nextDate), { retrievedAt: now.toISOString(), lastAttemptOn: today });
    doc.next = { effectiveDate: next.effectiveDate, values: next.values };
  }
  return doc;
}

/** Choose the price in force on the Moscow calendar day. */
export function effectiveCbrMetals(document, now = new Date()) {
  const today = moscowParts(now).date;
  return document.next && document.next.effectiveDate <= today
    ? { ...document, effectiveDate: document.next.effectiveDate, values: document.next.values, next: undefined }
    : document;
}

/** Проверяет документ из репозитория перед показом блока. */
export function validateCbrMetalsDocument(document) {
  if (!document || typeof document !== 'object') throw new Error('CBR metals: document missing');
  if (document.schemaVersion !== 1) throw new Error('CBR metals: unsupported schemaVersion');
  if (document.currency !== CBR_METALS_CURRENCY || document.unit !== CBR_METALS_UNIT) {
    throw new Error('CBR metals: unexpected currency or unit');
  }
  if (!validIsoDate(document.effectiveDate)) throw new Error('CBR metals: invalid effectiveDate');
  if (!Number.isFinite(new Date(document.retrievedAt).getTime())) throw new Error('CBR metals: invalid retrievedAt');
  if (!document.source || document.source.name !== CBR_METALS_SOURCE.name
    || document.source.url !== CBR_METALS_SOURCE.url) {
    throw new Error('CBR metals: unexpected source');
  }
  if (!document.values || Object.keys(document.values).length !== CBR_METALS.length) {
    throw new Error('CBR metals: expected exactly four metals');
  }
  const rows = CBR_METALS.map(metal => {
    const value = document.values[metal.ticker];
    if (typeof value !== 'string' || !DECIMAL.test(value)) {
      throw new Error(`CBR metals: invalid value for ${metal.ticker}`);
    }
    return {
      effectiveDate: document.effectiveDate, code: metal.code, ticker: metal.ticker, value,
    };
  });
  validateCbrMetalsObservations(rows);
  if (document.next != null) {
    if (!validIsoDate(document.next.effectiveDate) || document.next.effectiveDate <= document.effectiveDate) {
      throw new Error('CBR metals: invalid next effective date');
    }
    // Apply exactly the same source, completeness and value checks to future prices.
    validateCbrMetalsDocument({ ...document, ...document.next, next: undefined });
  }
  return document;
}

/** Возраст учётной цены в календарных днях (по дате, не по времени суток). */
export function cbrMetalsAgeDays(document, today) {
  const date = typeof today === 'string' ? today : (Number.isFinite(today?.getTime()) ? moscowParts(today).date : '');
  if (!validIsoDate(date)) throw new Error('CBR metals: invalid today');
  return Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${document.effectiveDate}T00:00:00Z`)) / 86_400_000);
}

export function cbrMetalsIsStale(document, today) {
  const age = cbrMetalsAgeDays(document, today);
  return !Number.isFinite(age) || age > CBR_METALS_MAX_AGE_DAYS || age < 0;
}

function moscowParts(now) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Moscow', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false,
  }).formatToParts(now);
  const pick = type => parts.find(part => part.type === type)?.value;
  return {
    date: `${pick('year')}-${pick('month')}-${pick('day')}`,
    minutes: Number(pick('hour')) * 60 + Number(pick('minute')),
  };
}

/** Check on a new Moscow day. Retry old current prices every two hours, and
 * after the normal publication time retry until the next set is obtained. */
export function cbrMetalsRefreshDue(document, now = new Date()) {
  if (!Number.isFinite(now?.getTime())) throw new Error('CBR metals: invalid now');
  const { date, minutes } = moscowParts(now);
  if (!document || document.lastAttemptOn !== date) return true;
  const waitingForCurrent = document.effectiveDate < date && !(document.next && document.next.effectiveDate <= date);
  if (!waitingForCurrent && (minutes < 15 * 60 + 45 || (document.next && document.next.effectiveDate > date))) return false;
  const last = new Date(document.retrievedAt);
  if (!Number.isFinite(last.getTime())) return true;
  const lastParts = moscowParts(last);
  if (lastParts.date !== date) return true;
  if (!waitingForCurrent && lastParts.minutes < 15 * 60 + 45) return true;
  return now.getTime() - last.getTime() >= 2 * 60 * 60 * 1000;
}
