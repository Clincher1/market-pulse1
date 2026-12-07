import { setBrowserNoStore, setVercelCdnCache } from './_shared/responseCache.js';
import { fetchReservesRecords } from './_shared/cbrReserves.js';
import {
  monthDative,
  monthEndDate,
  monthLabel,
  parseInflationTable,
  pickLatestInflation,
} from './_shared/cbrInflation.js';
import { fetchRuoniaRecords } from './_shared/cbrRuonia.js';
import { FEED_DEADLINE_MS, RUN_DEADLINE_MS, hostQueue, withRetry, withinDeadline } from './_shared/fetchRetry.js';

const TIMEOUT_MS = 6500;
// У RSS-ленты бюджет меньше: это XML на несколько сотен килобайт, а не SOAP.
// Замер 11.11: одна лента (Frank Media, 300 КБ) не укладывалась и держала
// весь снимок до общего срока. 4 секунды на ленту — снимок отвечает, а
// медленная лента честно выпадает и возвращается на следующем запросе.
const FEED_TIMEOUT_MS = 4000;
// SOAP-сервис ЦБ отвечает медленнее обычного XML, и 6,5 секунды ему мало:
// именно на нём первом срабатывал таймаут в ночных прогонах самопроверки.
const SOAP_TIMEOUT_MS = 10000;
const USER_AGENT = 'MarketPulse/1.0 (+https://market-pulse1-eta.vercel.app/)';

const CBR_CURRENCIES = [
  { id: 'usd-rub', code: 'R01235', name: 'USD/RUB', label: 'Доллар США' },
  { id: 'eur-rub', code: 'R01239', name: 'EUR/RUB', label: 'Евро' },
  { id: 'cny-rub-cbr', code: 'R01375', name: 'CNY/RUB', label: 'Китайский юань' },
];

const RSS_SOURCES = [
  {
    id: 'kommersant-economics',
    name: 'Коммерсантъ',
    section: 'Экономика',
    url: 'https://www.kommersant.ru/rss/section-economics.xml',
    limit: 8,
  },
  {
    id: 'kommersant-business',
    name: 'Коммерсантъ',
    section: 'Бизнес',
    url: 'https://www.kommersant.ru/rss/section-business.xml',
    limit: 8,
  },
  {
    id: 'vedomosti-economics',
    name: 'Ведомости',
    section: 'Экономика',
    url: 'https://www.vedomosti.ru/rss/rubric/economics',
    limit: 8,
  },
  {
    id: 'vedomosti-finance',
    name: 'Ведомости',
    section: 'Финансы',
    url: 'https://www.vedomosti.ru/rss/rubric/finance',
    limit: 8,
  },
  {
    id: 'frank-media',
    name: 'Frank Media',
    section: 'Финансы',
    url: 'https://frankmedia.ru/feed',
    limit: 6,
  },
];

function round(value, digits = 4) {
  if (!Number.isFinite(value)) return null;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function decodeBuffer(buffer, contentType = '') {
  const prefix = new TextDecoder('windows-1252').decode(buffer.slice(0, 512));
  const declared = prefix.match(/encoding=["']([^"']+)["']/i)?.[1];
  const fromHeader = contentType.match(/charset=([^;]+)/i)?.[1]?.trim();
  const encoding = (declared || fromHeader || 'utf-8').toLowerCase();
  try {
    return new TextDecoder(encoding).decode(buffer);
  } catch {
    return new TextDecoder('utf-8').decode(buffer);
  }
}

/**
 * Очереди по хосту.
 *
 * В одном снимке шесть запросов к cbr.ru и пять RSS-лент — раньше они
 * уходили одновременно. Со стороны источника это не «шесть индикаторов», а
 * шесть соединений за долю секунды от одного адреса, то есть картина бота.
 * Два одновременных запроса на адрес — это меньше, чем открывает обычный
 * браузер на одну страницу, и в разы меньше прежнего залпа. Один на адрес
 * оказался слишком строгим: холодный ответ страницы растягивался с 2-4 до 10
 * секунд, а он же попадает в проверку `ru_insights` с её 25 секундами.
 */
const runOnMarketHost = hostQueue({ limit: 2 });
const runOnFeedHost = hostQueue({ limit: 2 });

function errorLogDetails(error, depth = 0) {
  if (error instanceof Error) {
    const details = { name: error.name, message: error.message };
    for (const key of ['code', 'errno', 'syscall', 'hostname', 'address', 'port']) {
      if (error[key] !== undefined) details[key] = error[key];
    }
    if (error.cause !== undefined && depth < 3) {
      details.cause = errorLogDetails(error.cause, depth + 1);
    }
    return details;
  }
  if (error && typeof error === 'object') {
    const details = {};
    for (const key of ['name', 'message', 'code', 'errno', 'syscall', 'hostname', 'address', 'port']) {
      if (error[key] !== undefined) details[key] = error[key];
    }
    if (error.cause !== undefined && depth < 3) {
      details.cause = errorLogDetails(error.cause, depth + 1);
    }
    return details;
  }
  return { message: String(error) };
}

function logFetchFailure(url, init, attempt, startedAt, error) {
  let endpoint = url;
  try {
    const parsed = new URL(url);
    endpoint = `${parsed.origin}${parsed.pathname}`;
  } catch {
    // Keep the original URL only when it cannot be parsed.
  }
  console.error('[russia-insights] upstream fetch failed', JSON.stringify({
    endpoint,
    method: init?.method ?? 'GET',
    attempt,
    elapsedMs: Date.now() - startedAt,
    httpStatus: error?.httpStatus ?? null,
    error: errorLogDetails(error),
  }));
}

async function timedFetch(url, init, timeoutMs, attempt = 1) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const startedAt = Date.now();
  try {
    const response = await fetch(url, { ...init, signal: controller.signal });
    if (!response.ok) {
      // Retry-After несём в ошибку: повтор раньше, чем просил источник, — это
      // ровно то поведение, из-за которого ставят блокировку по адресу.
      const header = response.headers.get('retry-after');
      const seconds = header ? Number(header) : Number.NaN;
      const error = new Error(`HTTP ${response.status}${header ? ` retry-after=${header}` : ''}`);
      error.httpStatus = response.status;
      if (Number.isFinite(seconds) && seconds > 0) error.retryAfterMs = seconds * 1000;
      throw error;
    }
    return response;
  } catch (error) {
    logFetchFailure(url, init, attempt, startedAt, error);
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchWithTimeout(url, parseResponse, timeoutMs = TIMEOUT_MS, retryTimeouts = true) {
  // Один повтор на таймаут или сетевой сбой: источник на секунду задумался —
  // это не повод терять индикатор на весь час.
  let attempt = 0;
  return withRetry(async () => {
    const response = await timedFetch(
      url,
      {
        headers: {
          'user-agent': USER_AGENT,
          accept: 'application/json, application/xml, text/xml;q=0.9, */*;q=0.5',
        },
      },
      timeoutMs,
      ++attempt,
    );
    return parseResponse(response);
  }, { retryTimeouts });
}

async function fetchText(url, timeoutMs = TIMEOUT_MS, retryTimeouts = true) {
  return fetchWithTimeout(
    url,
    async (response) => {
      const buffer = await response.arrayBuffer();
      return decodeBuffer(buffer, response.headers.get('content-type') || '');
    },
    timeoutMs,
    retryTimeouts,
  );
}

/**
 * POST для SOAP-сервиса ЦБ. Курсы отдаются обычным XML по GET, а ключевая
 * ставка — только через DailyInfo.asmx, поэтому нужен отдельный вызов.
 */
async function fetchTextPost(url, body, soapAction) {
  let attempt = 0;
  return withRetry(async () => {
    const response = await timedFetch(
      url,
      {
        method: 'POST',
        headers: {
          'user-agent': USER_AGENT,
          'content-type': 'text/xml; charset=utf-8',
          soapaction: soapAction,
          accept: 'text/xml, application/xml;q=0.9, */*;q=0.5',
        },
        body,
      },
      SOAP_TIMEOUT_MS,
      ++attempt,
    );
    const buffer = await response.arrayBuffer();
    return decodeBuffer(buffer, response.headers.get('content-type') || '');
  });
}

function formatCbrDate(date) {
  const dd = String(date.getUTCDate()).padStart(2, '0');
  const mm = String(date.getUTCMonth() + 1).padStart(2, '0');
  return `${dd}/${mm}/${date.getUTCFullYear()}`;
}

function cbrDateToIso(value) {
  const match = value.match(/^(\d{2})\.(\d{2})\.(\d{4})$/);
  return match ? `${match[3]}-${match[2]}-${match[1]}` : value;
}

export function officialRateAsOfLabel(date, today) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date)) || !/^\d{4}-\d{2}-\d{2}$/.test(String(today))) return null;
  const dayMonth = `${date.slice(8, 10)}.${date.slice(5, 7)}`;
  return date > today ? `Курс, действующий с ${dayMonth}` : `Официальный курс на ${dayMonth}`;
}

function parseCbrRecords(xml) {
  const records = [];
  const pattern = /<Record\b[^>]*Date="([^"]+)"[^>]*>([\s\S]*?)<\/Record>/gi;
  let match;
  while ((match = pattern.exec(xml)) !== null) {
    const body = match[2];
    const nominal = Number(body.match(/<Nominal>([^<]+)<\/Nominal>/i)?.[1]?.replace(',', '.'));
    const value = Number(body.match(/<Value>([^<]+)<\/Value>/i)?.[1]?.replace(',', '.'));
    const unit = Number(body.match(/<VunitRate>([^<]+)<\/VunitRate>/i)?.[1]?.replace(',', '.'));
    const rate = Number.isFinite(unit) && unit > 0 ? unit : value / nominal;
    if (Number.isFinite(rate) && rate > 0) {
      records.push({ date: cbrDateToIso(match[1]), rate });
    }
  }
  return records.sort((a, b) => a.date.localeCompare(b.date));
}

async function fetchCbrIndicator(currency) {
  const now = new Date();
  const end = new Date(now.getTime() + 24 * 60 * 60 * 1000);
  const start = new Date(now.getTime() - 14 * 24 * 60 * 60 * 1000);
  const url =
    'https://www.cbr.ru/scripts/XML_dynamic.asp' +
    `?date_req1=${formatCbrDate(start)}&date_req2=${formatCbrDate(end)}&VAL_NM_RQ=${currency.code}`;
  const records = parseCbrRecords(await fetchText(url));
  if (records.length < 2) throw new Error('Недостаточно записей ЦБ');

  const latest = records[records.length - 1];
  const previous = records[records.length - 2];
  return {
    id: currency.id,
    name: currency.name,
    label: currency.label,
    value: round(latest.rate, 4),
    unit: '₽',
    changePct: round(((latest.rate - previous.rate) / previous.rate) * 100, 3),
    asOf: latest.date,
    asOfLabel: officialRateAsOfLabel(latest.date, moscowToday()),
    previousDate: previous.date,
    provider: 'Банк России',
    basis: 'Официальный курс',
    sourceUrl: 'https://www.cbr.ru/currency_base/daily/',
  };
}

const KEY_RATE_SOAP_URL = 'https://www.cbr.ru/DailyInfoWebServ/DailyInfo.asmx';

function isoDate(date) {
  return date.toISOString().slice(0, 10);
}

function ruDate(iso) {
  const match = String(iso).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return match ? `${match[3]}.${match[2]}.${match[1]}` : String(iso);
}

/**
 * Ключевая ставка Банка России.
 *
 * Источник — публичный SOAP-сервис ЦБ DailyInfo, метод KeyRateXML: он отдаёт
 * историю ставки с датами вступления в силу. Берём последнюю запись и
 * предыдущее отличающееся значение, чтобы подпись «действует с» была фактом,
 * а не догадкой.
 */
export function parseKeyRateXml(xml) {
  const records = [];
  const pattern = /<KR\b[^>]*>([\s\S]*?)<\/KR>/gi;
  let match;
  while ((match = pattern.exec(xml)) !== null) {
    const rate = Number(
      match[1].match(/<Rate>\s*([-\d.,]+)\s*<\/Rate>/i)?.[1]?.replace(',', '.'),
    );
    const dt = match[1].match(/<DT>\s*([^<]+?)\s*<\/DT>/i)?.[1] ?? '';
    if (!Number.isFinite(rate) || !dt) continue;
    records.push({ date: dt.slice(0, 10), rate });
  }
  return records.sort((a, b) => a.date.localeCompare(b.date));
}

async function fetchCbrKeyRate() {
  const to = new Date();
  const from = new Date(to.getTime() - 400 * 24 * 60 * 60 * 1000);
  const body =
    '<?xml version="1.0" encoding="utf-8"?>' +
    '<soap:Envelope xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" ' +
    'xmlns:xsd="http://www.w3.org/2001/XMLSchema" ' +
    'xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">' +
    '<soap:Body><KeyRateXML xmlns="http://web.cbr.ru/">' +
    `<fromDate>${isoDate(from)}</fromDate><ToDate>${isoDate(to)}</ToDate>` +
    '</KeyRateXML></soap:Body></soap:Envelope>';

  const xml = await fetchTextPost(KEY_RATE_SOAP_URL, body, 'http://web.cbr.ru/KeyRateXML');
  const records = parseKeyRateXml(xml);
  if (records.length === 0) throw new Error('ЦБ не отдал ключевую ставку');

  const latest = records[records.length - 1];
  // Дата вступления в силу — не «последняя запись», а первый день, с которого
  // действует текущее значение. Сервис ЦБ может отдавать как точки изменения,
  // так и подневный ряд; при подневном ряде «действует с» = дата последней
  // записи было бы неправдой (сегодняшним числом каждый день).
  let changeIndex = -1;
  for (let index = records.length - 1; index >= 0; index -= 1) {
    if (records[index].rate !== latest.rate) {
      changeIndex = index;
      break;
    }
  }
  const effective = changeIndex >= 0 ? records[changeIndex + 1] : null;
  const previous = changeIndex >= 0 ? records[changeIndex] : null;
  const formatRate = (rate) => rate.toFixed(2).replace('.', ',');

  return {
    id: 'key-rate',
    name: 'Ключевая ставка',
    label: 'Ставка Банка России',
    value: round(latest.rate, 2),
    unit: '%',
    changePct: null,
    asOf: effective?.date ?? latest.date,
    previousDate: previous?.date ?? null,
    provider: 'Банк России',
    basis: effective
      ? `Действует с ${ruDate(effective.date)}; до этого — ${formatRate(previous.rate)} % с ${ruDate(previous.date)}`
      : `Текущее значение ${formatRate(latest.rate)} %; даты вступления в силу в доступном окне нет`,
    sourceUrl: 'https://www.cbr.ru/hd_base/KeyRate/',
  };
}

/**
 * RUONIA — эталонная ставка однодневных межбанковских кредитов.
 *
 * На неё ссылаются плавающие ставки в кредитных договорах, поэтому для бизнеса
 * это не «ещё один процент», а та ставка, которую видно в договоре. ЦБ
 * публикует значение за дату на следующий день — это подписано в базисе,
 * чтобы «вчера» не выглядело задержкой загрузки.
 */
async function fetchRuonia() {
  const to = new Date();
  const from = new Date(to.getTime() - 20 * 24 * 60 * 60 * 1000);
  const records = await fetchRuoniaRecords(isoDate(from), isoDate(to));
  if (records.length === 0) throw new Error('ЦБ не отдал RUONIA');
  const latest = records[records.length - 1];
  const previous = records[records.length - 2] ?? null;
  const volume = latest.volume === null ? null : latest.volume.toFixed(2).replace('.', ',');

  return {
    id: 'ruonia',
    name: 'RUONIA',
    label: 'Ставка однодневных кредитов',
    value: round(latest.rate, 2),
    unit: '%',
    changePct: null,
    asOf: latest.date,
    previousDate: previous?.date ?? null,
    // Разница с предыдущим опубликованным значением в процентных пунктах:
    // процент от процента читался бы как «ставка выросла на 0,36 %», и это
    // было бы неправдой. Для RUONIA важна именно разница в п.п.
    changeAbs: previous ? round(latest.rate - previous.rate, 2) : null,
    changeAbsUnit: 'п.п.',
    provider: 'Банк России',
    basis: volume
      ? `Ставка за ${ruDate(latest.date)}; объём сделок ${volume} млрд ₽. ЦБ публикует значение за дату на следующий день`
      : `Ставка за ${ruDate(latest.date)}; ЦБ публикует значение за дату на следующий день`,
    sourceUrl: 'https://www.cbr.ru/hd_base/ruonia/',
  };
}

/**
 * Международные резервы — валютные активы и монетарное золото ЦБ.
 *
 * Это не «ещё один индекс»: резервы показывают, из какой подушки ЦБ проводит
 * операции на валютном рынке и чем отвечает по внешним обязательствам.
 * Ряд недельный, отчётная дата — пятница, значение публикуется на следующей
 * неделе. Поэтому последняя точка честно вчерашняя по отчётной дате, и это
 * подписано в базисе, чтобы «не сегодня» не выглядело поломкой загрузки.
 *
 * Изменение даётся в млрд долларов, а не в процентах: разница — то же число,
 * что и в первоисточнике, без пересчёта.
 */
async function fetchReserves() {
  const to = new Date();
  const from = new Date(to.getTime() - 60 * 24 * 60 * 60 * 1000);
  const records = await fetchReservesRecords(isoDate(from), isoDate(to));
  if (records.length === 0) throw new Error('ЦБ не отдал международные резервы');
  const latest = records[records.length - 1];
  const previous = records[records.length - 2] ?? null;

  return {
    id: 'reserves',
    name: 'Международные резервы',
    label: 'Валютные активы и монетарное золото',
    value: round(latest.value, 2),
    unit: 'млрд $',
    changePct: null,
    asOf: latest.date,
    previousDate: previous?.date ?? null,
    changeAbs: previous ? round(latest.value - previous.value, 2) : null,
    changeAbsUnit: 'млрд $',
    provider: 'Банк России',
    basis: `На конец отчётной даты ${ruDate(latest.date)}. Ряд недельный: значение публикуется на следующей неделе, поэтому последняя точка — за прошлую пятницу`,
    sourceUrl: 'https://www.cbr.ru/hd_base/mrrf/mrrf_7d/',
  };
}

/** «Сегодня» по Москве как YYYY-MM-DD: дата курса ЦБ считается по Москве. */
function moscowToday() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Moscow',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

// Страница ЦБ с таблицей «ключевая ставка / инфляция / цель». Таблица приходит
// в самой разметке, поэтому читается обычным запросом без браузера.
// This parser consumes the configured HTML table, not XLSX binary bytes.
// A bare DownloadExcel URL returned 404 in both live audit rounds; a workbook
// is not a second HTML feed and must not be advertised as a working fallback.
const INFLATION_PAGE = 'https://www.cbr.ru/hd_base/infl/';

/**
 * Инфляция год к году из таблицы Банка России (данные Росстата).
 *
 * Последняя цифра — за опубликованный месяц: ЦБ публикует её в середине
 * следующего. Поэтому месяц печатается в подписи — иначе «6,35 %» в начале
 * ноября читалось бы как инфляция за ноябрь.
 *
 * Изменение считается в процентных пунктах: 6,33 → 6,35 это «+0,02 п.п.», а
 * не «+0,3 %». Процент от процента — другое число.
 */
async function fetchInflation() {
  const rows = parseInflationTable(await fetchText(INFLATION_PAGE));
  const picked = pickLatestInflation(rows);
  if (!picked) throw new Error('Таблица инфляции ЦБ не разобрана');

  const { latest, previous } = picked;
  const change = previous ? round(latest.inflation - previous.inflation, 2) : null;
  return {
    id: 'inflation',
    name: 'Инфляция',
    label: 'Рост цен, год к году',
    value: round(latest.inflation, 2),
    unit: '%',
    changePct: null,
    asOf: monthEndDate(latest.month),
    previousDate: previous ? monthEndDate(previous.month) : null,
    // Месячные данные нельзя сравнивать «к 31.08»: это читается как сравнение
    // с днём. Плитка печатает то же самое, что и подпись, — «к августу».
    previousLabel: previous ? monthDative(previous.month) : null,
    changeAbs: change,
    changeAbsUnit: 'п.п.',
    provider: 'Банк России (данные Росстата)',
    basis:
      `Инфляция за ${monthLabel(latest.month)} к тому же месяцу прошлого года; ` +
      (previous
        ? `изменение — к ${monthDative(previous.month)}, в процентных пунктах. `
        : '') +
      'ЦБ публикует месячное значение в середине следующего месяца, поэтому показываем последний опубликованный месяц, указанный рядом со значением',
    sourceUrl: 'https://www.cbr.ru/hd_base/infl/',
  };
}

function decodeEntities(value) {
  return String(value || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&nbsp;/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractTag(xml, tag) {
  const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = xml.match(new RegExp(`<${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${escaped}>`, 'i'));
  return decodeEntities(match?.[1] || '');
}

function extractCategories(xml) {
  return [...xml.matchAll(/<category(?:\s[^>]*)?>([\s\S]*?)<\/category>/gi)]
    .map((match) => decodeEntities(match[1]))
    .filter(Boolean)
    .slice(0, 5);
}

function parseRss(xml, source) {
  const now = Date.now();
  const maxAgeMs = 72 * 60 * 60 * 1000;
  const items = [...xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)].map((match) => match[1]);
  const parsed = [];

  for (const item of items) {
    const title = extractTag(item, 'title');
    const url = extractTag(item, 'link');
    const publishedRaw = extractTag(item, 'pubDate') || extractTag(item, 'dc:date');
    const publishedAt = new Date(publishedRaw);
    const categories = extractCategories(item);
    if (!title || !/^https?:\/\//i.test(url) || Number.isNaN(publishedAt.getTime())) continue;
    if (now - publishedAt.getTime() > maxAgeMs || publishedAt.getTime() - now > 24 * 60 * 60 * 1000) continue;
    if (source.linkIncludes && !url.includes(source.linkIncludes)) continue;
    if (source.categories && !categories.some((category) => source.categories.includes(category))) continue;

    parsed.push({
      id: `${source.id}:${url}`,
      source: source.name,
      section: source.section,
      title,
      url,
      publishedAt: publishedAt.toISOString(),
      categories,
    });
    if (parsed.length >= source.limit) break;
  }

  return parsed;
}

async function fetchRss(source) {
  // Таймаут ленты не повторяем: она либо отвечает за 4 секунды, либо не
  // отвечает вовсе. Повтор удваивал ожидание страницы и не спасал данные.
  return parseRss(await fetchText(source.url, FEED_TIMEOUT_MS, false), source);
}

function settledValues(results, labels, errors) {
  const values = [];
  results.forEach((result, index) => {
    if (result.status === 'fulfilled') values.push(...result.value);
    else errors.push(`${labels[index]}: ${result.reason?.message || 'недоступно'}`);
  });
  return values;
}

export default async function handler(req, res) {
  // Browsers must not retain API data. The shared edge TTL below is separate.
  setBrowserNoStore(res);
  if (req.method && !['GET', 'HEAD'].includes(req.method)) {
    res.setHeader('Allow', 'GET, HEAD');
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  const startedAt = Date.now();
  const errors = [];
  // Задачи-функции, а не готовые промисы: иначе все запросы стартуют до того,
  // как очередь по хосту успеет их придержать.
  const marketTasks = [
    ...CBR_CURRENCIES.map((currency) => ({ host: 'www.cbr.ru', run: () => fetchCbrIndicator(currency) })),
    { host: 'www.cbr.ru', run: () => fetchCbrKeyRate() },
    { host: 'www.cbr.ru', run: () => fetchRuonia() },
    { host: 'www.cbr.ru', run: () => fetchReserves() },
    { host: 'www.cbr.ru', run: () => fetchInflation() },
  ];
  // Только Банк России: биржевые ряды Мосбиржи (IMOEX, RGBI, юань, золото,
  // кривая ОФЗ) убраны 12.2026 — биржа не разрешает использовать свою
  // информацию вне платного продукта, и некоммерческий статус не исключение.
  const marketLabels = [
    ...CBR_CURRENCIES.map((currency) => currency.name),
    'Ключевая ставка ЦБ',
    'RUONIA',
    'Международные резервы',
    'Инфляция ЦБ',
  ];
  const rssLabels = RSS_SOURCES.map((source) => source.name);

  // Сроки на запуск: очередь бережёт источник, но лежащий источник не должен
  // превращать страницу в 504. У лент срок короче — их много, они мелкие и
  // обновляются каждую минуту; рыночным индикаторам нужен запас.
  const feedDeadline = Date.now() + FEED_DEADLINE_MS;
  const deadline = Date.now() + RUN_DEADLINE_MS;
  const [marketResults, rssResults] = await Promise.all([
    Promise.allSettled(
      marketTasks.map((task) => withinDeadline(
        runOnMarketHost(task.host, () => task.run()),
        deadline,
      )),
    ),
    Promise.allSettled(
      RSS_SOURCES.map((source) =>
        withinDeadline(runOnFeedHost(source.url, () => fetchRss(source)), feedDeadline, source.name),
      ),
    ),
  ]);

  const markets = [];
  marketResults.forEach((result, index) => {
    if (result.status === 'fulfilled') {
      markets.push(result.value);
    } else {
      errors.push(`${marketLabels[index]}: ${result.reason?.message || 'недоступно'}`);
    }
  });

  const headlinesRaw = settledValues(
    rssResults.map((result) =>
      result.status === 'fulfilled' ? { status: 'fulfilled', value: result.value } : result,
    ),
    rssLabels,
    errors,
  );

  // Не склеиваем похожие заголовки: у каждой публикации сохраняются её
  // собственные источник, время и ссылка. Похожие формулировки не доказывают,
  // что это одно событие.
  const headlines = headlinesRaw
    .sort((a, b) => new Date(b.publishedAt) - new Date(a.publishedAt))
    .slice(0, 18);

  // Неполный снимок не кэшируем надолго: если один источник не ответил,
  // плитка исчезает честно, но восстанавливаться должна за минуту-две, а не
  // висеть без значения четверть часа уже после того, как источник ожил.
  // Preserve the existing Vercel edge refresh cadence without browser caching.
  setVercelCdnCache(
    res,
    errors.length > 0
      ? 's-maxage=60, stale-while-revalidate=120'
      : 's-maxage=300, stale-while-revalidate=900',
  );
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.status(200).json({
    generatedAt: new Date().toISOString(),
    // Сколько занял снимок. Строка нужна не для красоты: спорить о «без
    // задержек» можно только числом, а не ощущением. Холодный ответ идёт
    // мимо кэша CDN, поэтому первое, что стоит смотреть при жалобе на
    // медленную страницу, — это значение здесь.
    elapsed_ms: Date.now() - startedAt,
    markets,
    headlines,
    errors,
    notes: [
      'Курсы ЦБ являются официальными дневными значениями, а не биржевыми котировками в реальном времени. Биржевые данные сайт не использует.',
      'Заголовки российских СМИ показаны со ссылками на первоисточники и не являются ИИ-оценкой Market Pulse.',
    ],
  });
}
