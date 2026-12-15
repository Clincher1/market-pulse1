import { readFile, rename, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import {
  CBR_METALS_SOURCE, buildCbrMetalsSchedule, cbrMetalsRefreshDue, effectiveCbrMetals, parseCbrMetalsXml,
  validateCbrMetalsDocument,
} from '../src/lib/cbrMetals.mjs';

/**
 * Обновляет справочный файл учётных цен Банка России (`data/cbr-metals.json`).
 *
 * Правила, из-за которых скрипт не похож на обычную загрузку:
 *  - утренняя проверка и повторные запросы не чаще раза в два часа после
 *    15:45 МСК, пока опубликованные цены на следующий день не получены;
 *  - сеть и разбор не роняют сборку: при любой ошибке остаётся прошлый файл,
 *    а сборщик снимка продолжает работу (кэш — часть репозитория);
 *  - документ проверяется теми же валидаторами, что и при показе на сайте.
 */

const root = new URL('../', import.meta.url);
export const CBR_METALS_PATH = fileURLToPath(new URL('data/cbr-metals.json', root));
const FETCH_TIMEOUT_MS = 20_000;

function dateParam(date) {
  const [year, month, day] = date.split('-');
  return `${day}.${month}.${year}`;
}

async function readDocument(path) {
  try {
    return validateCbrMetalsDocument(JSON.parse(await readFile(path, 'utf8')));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

async function writeDocument(path, document) {
  const temporary = `${path}.tmp`;
  validateCbrMetalsDocument(document);
  await writeFile(temporary, `${JSON.stringify(document, null, 2)}\n`, 'utf8');
  await rename(temporary, path);
}

export async function updateCbrMetals({
  path = CBR_METALS_PATH,
  now = new Date(),
  fetchImpl = globalThis.fetch,
  xmlUrl = CBR_METALS_SOURCE.xmlUrl,
  force = false,
} = {}) {
  let current = await readDocument(path);
  if (current) {
    const effective = effectiveCbrMetals(current, now);
    if (effective.effectiveDate !== current.effectiveDate) {
      await writeDocument(path, effective);
      current = effective;
    }
  }
  if (!force && current && !cbrMetalsRefreshDue(current, now)) {
    return { status: 'skipped', reason: 'waiting for the next scheduled source check', document: current };
  }
  // Окно две недели: последняя действующая дата всегда внутри ответа, даже после
  // праздников, а документ получает весь набор четырёх металлов.
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Moscow', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(now);
  const from = new Date(`${today}T00:00:00Z`);
  from.setUTCDate(from.getUTCDate() - 14);
  const through = new Date(`${today}T00:00:00Z`);
  through.setUTCDate(through.getUTCDate() + 1);
  const url = `${xmlUrl}?date_req1=${dateParam(from.toISOString().slice(0, 10))}&date_req2=${dateParam(through.toISOString().slice(0, 10))}`;

  let xml;
  try {
    const response = await fetchImpl(url, {
      headers: { 'user-agent': 'MarketPulse snapshot bot (cbr metals reference)' },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`CBR metals: HTTP ${response.status}`);
    xml = await response.text();
  } catch (error) {
    process.stderr.write(`CBR metals: fetch failed, keeping previous file — ${error.message}\n`);
    return { status: 'unavailable', reason: error.message, document: current };
  }

  try {
    const document = buildCbrMetalsSchedule(parseCbrMetalsXml(xml), now);
    const effective = current && effectiveCbrMetals(current, now);
    if (effective && document.effectiveDate < effective.effectiveDate) {
      throw new Error('CBR metals: source response would roll back the effective date');
    }
    // Do not discard a previously verified future publication if the source
    // temporarily returns an older subset. Same-date revisions are retained.
    if (effective?.next && !document.next) document.next = effective.next;
    const changed = !current || JSON.stringify([effective.effectiveDate, effective.values, effective.next ?? null]) !==
      JSON.stringify([document.effectiveDate, document.values, document.next ?? null]);
    await writeDocument(path, document);
    return { status: changed ? 'updated' : 'unchanged', document };
  } catch (error) {
    process.stderr.write(`CBR metals: response rejected, keeping previous file — ${error.message}\n`);
    return { status: 'rejected', reason: error.message, document: current };
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const result = await updateCbrMetals({ force: process.argv.includes('--force') });
  process.stdout.write(`CBR metals: ${result.status}${result.reason ? ` (${result.reason})` : ''}` +
    `${result.document ? `, effective ${result.document.effectiveDate}` : ''}\n`);
  if (result.status === 'unavailable' || result.status === 'rejected') process.exitCode = 1;
}
