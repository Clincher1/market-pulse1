import { readFile, rename, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import {
  CBR_METALS_SOURCE, buildCbrMetalsDocument, cbrMetalsRefreshDue, parseCbrMetalsXml,
  validateCbrMetalsDocument,
} from '../src/lib/cbrMetals.mjs';

/**
 * Обновляет справочный файл учётных цен Банка России (`data/cbr-metals.json`).
 *
 * Правила, из-за которых скрипт не похож на обычную загрузку:
 *  - не больше одного запроса к `cbr.ru` в московские сутки и только после
 *    15:45 МСК: ЦБ РФ публикует цены на следующий день во второй половине дня;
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
  const current = await readDocument(path);
  if (!force && current && !cbrMetalsRefreshDue(current, now)) {
    return { status: 'skipped', reason: 'already attempted today or before 15:45 MSK', document: current };
  }
  // Окно две недели: последняя действующая дата всегда внутри ответа, даже после
  // праздников, а документ получает весь набор четырёх металлов.
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Moscow', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(now);
  const from = new Date(`${today}T00:00:00Z`);
  from.setUTCDate(from.getUTCDate() - 14);
  const url = `${xmlUrl}?date_req1=${dateParam(from.toISOString().slice(0, 10))}&date_req2=${dateParam(today)}`;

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
    const document = buildCbrMetalsDocument(parseCbrMetalsXml(xml), {
      retrievedAt: now.toISOString(), lastAttemptOn: today,
    });
    if (!force && current && current.effectiveDate === document.effectiveDate) {
      // ЦБ ещё не поднял новые цены: фиксируем только попытку, чтобы не
      // повторять запрос в те же сутки.
      const attempted = { ...current, retrievedAt: document.retrievedAt, lastAttemptOn: document.lastAttemptOn };
      await writeDocument(path, attempted);
      return { status: 'unchanged', document: attempted };
    }
    await writeDocument(path, document);
    return { status: 'updated', document };
  } catch (error) {
    process.stderr.write(`CBR metals: response rejected, keeping previous file — ${error.message}\n`);
    return { status: 'rejected', reason: error.message, document: current };
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const result = await updateCbrMetals({ force: process.argv.includes('--force') });
  process.stdout.write(`CBR metals: ${result.status}${result.reason ? ` (${result.reason})` : ''}` +
    `${result.document ? `, effective ${result.document.effectiveDate}` : ''}\n`);
}
