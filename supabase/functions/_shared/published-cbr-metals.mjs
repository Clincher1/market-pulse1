/** Independent comparison of the published HTML with the CBR XML source. */
const METALS = { '1': 'XAU', '2': 'XAG', '3': 'XPT', '4': 'XPD' };
const DAY_MS = 86_400_000;

function moscowDay(now) {
  return new Date(now.getTime() + 3 * 3_600_000).toISOString().slice(0, 10);
}
function cbrDate(date) {
  return `${date.slice(8, 10)}.${date.slice(5, 7)}.${date.slice(0, 4)}`;
}
export function cbrMetalsCheckUrl(now = new Date()) {
  const end = moscowDay(now);
  const start = new Date(Date.parse(`${end}T00:00:00Z`) - 30 * DAY_MS).toISOString().slice(0, 10);
  const params = new URLSearchParams({ date_req1: cbrDate(start), date_req2: cbrDate(end) });
  return `https://www.cbr.ru/scripts/xml_metall.asp?${params}`;
}
function publishedRows(html) {
  const section = /<section\b[^>]*class="cbr-metals"[^>]*>([\s\S]*?)<\/section>/i.exec(html)?.[1];
  if (!section) throw new Error('на сайте отсутствует таблица металлов ЦБ');
  const rows = {};
  for (const [, ticker, raw, date] of section.matchAll(/<th\b[^>]*>\s*(XAU|XAG|XPT|XPD)\s*[\s\S]*?<\/th>\s*<td[^>]*>([^<]+)<\/td>\s*<td[^>]*>[^<]*<\/td>\s*<td[^>]*>\s*<time\b[^>]*datetime="(\d{4}-\d{2}-\d{2})"/gi)) {
    const key = ticker.toUpperCase();
    if (rows[key]) throw new Error(`на сайте повторяется ${key}`);
    const value = Number(raw.replace(/&nbsp;|&#160;|&#8239;|\s/gi, '').replace(',', '.'));
    if (!Number.isFinite(value) || value <= 0) throw new Error(`некорректная цена ${key} на сайте`);
    rows[key] = { value, date };
  }
  if (Object.keys(rows).length !== 4) throw new Error('на сайте таблица металлов ЦБ неполная');
  return rows;
}
function sourceRows(xml, today) {
  if (typeof xml !== 'string') throw new Error('пустой ответ ЦБ');
  const days = new Map();
  for (const [, attributes, body] of xml.matchAll(/<Record\b([^>]*)>([\s\S]*?)<\/Record>/gi)) {
    const dateMatch = /\bDate\s*=\s*"(\d{2})\.(\d{2})\.(\d{4})"/i.exec(attributes);
    const code = /\bCode\s*=\s*"([1-4])"/i.exec(attributes)?.[1];
    if (!dateMatch || !code) throw new Error('некорректные атрибуты XML ЦБ');
    const [, dd, mm, yyyy] = dateMatch;
    const date = `${yyyy}-${mm}-${dd}`;
    if (!Number.isFinite(Date.parse(`${date}T00:00:00Z`)) || new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date) throw new Error('некорректная дата в XML ЦБ');
    const text = /<Buy>\s*([^<]+)\s*<\/Buy>/i.exec(body)?.[1]?.replace(/\s/g, '').replace(',', '.');
    if (!text || !/^\d+(?:\.\d+)?$/.test(text) || Number(text) <= 0) throw new Error('некорректная цена в XML ЦБ');
    if (date > today) continue;
    if (!days.has(date)) days.set(date, {});
    const values = days.get(date);
    if (values[METALS[code]] !== undefined) throw new Error('повтор металла в XML ЦБ');
    values[METALS[code]] = Number(text);
  }
  const latest = [...days.keys()].sort().at(-1);
  if (!latest || Object.keys(days.get(latest)).length !== 4) throw new Error('в XML ЦБ нет полного набора цен');
  return { date: latest, values: days.get(latest) };
}

/** 2h after Moscow midnight allow the scheduled publication to catch up. */
export function publishedCbrMetalsVerdict(html, xml, now = new Date()) {
  try {
    const today = moscowDay(now);
    const expected = sourceRows(xml, today);
    const rows = publishedRows(html);
    const wrongDates = Object.entries(rows).filter(([, row]) => row.date !== expected.date);
    const moscowHour = new Date(now.getTime() + 3 * 3_600_000).getUTCHours();
    if (wrongDates.length) {
      if (expected.date === today && moscowHour < 2 && wrongDates.length === 4 && Object.values(rows).every(row => row.date < today)) {
        return { ok: true, detail: `ЦБ уже установил цены с ${today}; публикации сайта даны два часа после полуночи МСК` };
      }
      return { ok: false, detail: `дата цен на сайте не совпадает с ЦБ: источник ${expected.date}; ${wrongDates.map(([key, row]) => `${key} ${row.date}`).join(', ')}` };
    }
    const wrong = Object.entries(rows).filter(([key, row]) => Math.abs(row.value - expected.values[key]) > 0.005).map(([key]) => key);
    if (wrong.length) return { ok: false, detail: `цены ${wrong.join(', ')} на сайте не совпадают с ЦБ за ${expected.date}` };
    return { ok: true, detail: `все четыре опубликованные цены совпадают с ЦБ, действуют с ${expected.date}` };
  } catch (error) {
    return { ok: false, detail: `сверка металлов ЦБ не выполнена: ${error instanceof Error ? error.message : String(error)}` };
  }
}
