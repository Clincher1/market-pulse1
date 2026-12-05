/**
 * Gold-API.com — подготовленный клиент XAU/XAG: строгий разбор keyless-цен,
 * 30-секундный кэш, ключевой доступ к /history и /ohlc без утечки ключа и
 * без выдуманной нормализации. Фикстуры повторяют реальные ответы
 * 05.12.2026 (GOLD-API-VERIFY-2026-12-05). Действующий путь золота
 * (gold-observed.ts) и GoldPrice.dev этот модуль не переключает.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  GOLD_API_CACHE_TTL_SECONDS,
  GOLD_API_FREE_HISTORY_OHLC_PER_HOUR,
  GOLD_API_HOME_URL,
  GOLD_API_UNIT,
  GOLD_API_XAG_INSTRUMENT,
  GOLD_API_XAU_INSTRUMENT,
  assertGoldApiSymbol,
  fetchGoldApiHistoryRaw,
  fetchGoldApiOhlcRaw,
  fetchGoldApiQuote,
  goldApiHistoryUrl,
  goldApiKeyConfigured,
  goldApiOhlcUrl,
  goldApiPriceUrl,
  isGoldApiCacheFresh,
  parseGoldApiQuote,
} from '../supabase/functions/_shared/gold-api.ts';
import { GOLD_OBSERVED_INSTRUMENT, goldQuote } from '../supabase/functions/_shared/gold-observed.ts';
import { GOLDPRICE_INSTRUMENT } from '../supabase/functions/_shared/goldprice-dev.ts';

// Реальные ответы api.gold-api.com от 05.12.2026 (секретов в них нет).
const xauPayload = {
  currency: 'USD', currencySymbol: '$', exchangeRate: 1.0, name: 'Gold',
  price: 3795.149902, symbol: 'XAU',
  updatedAt: '2026-12-05T05:14:46Z', updatedAtReadable: 'a few seconds ago',
};
const xptPayload = { currency: 'USD', name: 'Platinum', price: 1250.25, symbol: 'XPT', updatedAt: '2026-12-05T05:18:45Z' };\nconst xpdPayload = { currency: 'USD', name: 'Palladium', price: 1180.75, symbol: 'XPD', updatedAt: '2026-12-05T05:18:45Z' };\nconst xagPayload = {
  currency: 'USD', currencySymbol: '$', exchangeRate: 1.0, name: 'Silver',
  price: 46.3535, symbol: 'XAG',
  updatedAt: '2026-12-05T05:18:45Z', updatedAtReadable: 'a few seconds ago',
};
const fetchedAt = '2026-12-05T05:19:00Z';

test('XAU: реальный keyless-ответ разбирается в спот USD за тройскую унцию', () => {
  const quote = parseGoldApiQuote(xauPayload, 'XAU', fetchedAt);
  assert.equal(quote.price, 3795.149902);
  assert.equal(quote.at, '2026-12-05T05:14:46.000Z');
  assert.equal(quote.currency, 'USD');
  assert.equal(quote.unit, GOLD_API_UNIT);
  assert.equal(quote.unit, 'usd_per_troy_ounce');
  assert.equal(quote.contractType, 'spot');
});

test('XPT и XPD: keyless-котировки платины и палладия разбираются отдельно', () => {\n  assert.equal(parseGoldApiQuote(xptPayload, 'XPT', fetchedAt).price, 1250.25);\n  assert.equal(parseGoldApiQuote(xpdPayload, 'XPD', fetchedAt).price, 1180.75);\n});\n\ntest('XAG: реальный keyless-ответ разбирается так же строго', () => {
  const quote = parseGoldApiQuote(xagPayload, 'XAG', fetchedAt);
  assert.equal(quote.symbol, 'XAG');
  assert.equal(quote.price, 46.3535);
  assert.equal(quote.at, '2026-12-05T05:18:45.000Z');
});

test('паритет XAU: новый разбор совпадает с действующим goldQuote', () => {
  const legacy = goldQuote(xauPayload, fetchedAt);
  const prepared = parseGoldApiQuote(xauPayload, 'XAU', fetchedAt);
  assert.equal(prepared.price, legacy.price);
  assert.equal(prepared.at, legacy.at);
});

test('updatedAtReadable игнорируется: время — только updatedAt', () => {
  const quote = parseGoldApiQuote(
    { ...xauPayload, updatedAtReadable: 'a few seconds ago' },
    'XAU',
    '2026-12-05T05:20:00Z',
  );
  assert.equal(quote.at, '2026-12-05T05:14:46.000Z');
});

test('отказ: чужой символ, не-USD, нечисловая и неправдоподобная цена', () => {
  assert.throws(() => parseGoldApiQuote(xagPayload, 'XAU', fetchedAt), /нет строки XAU/);
  assert.throws(() => parseGoldApiQuote({ ...xauPayload, currency: 'EUR' }, 'XAU', fetchedAt), /не USD/);
  assert.throws(() => parseGoldApiQuote({ ...xauPayload, price: '3795.15' }, 'XAU', fetchedAt), /вне правдоподобного/);
  assert.throws(() => parseGoldApiQuote({ ...xauPayload, price: 50 }, 'XAU', fetchedAt), /вне правдоподобного/);
  assert.throws(() => parseGoldApiQuote({ ...xagPayload, price: 5000 }, 'XAG', fetchedAt), /вне правдоподобного/);
  assert.throws(() => parseGoldApiQuote({ ...xagPayload, price: 0 }, 'XAG', fetchedAt), /вне правдоподобного/);
  assert.throws(() => parseGoldApiQuote(null, 'XAU', fetchedAt), /не объект/);
});

test('отказ: updatedAt отсутствует, из будущего или старше трёх суток', () => {
  const { updatedAt: _omit, ...noTime } = xauPayload;
  assert.throws(() => parseGoldApiQuote(noTime, 'XAU', fetchedAt), /не разбирается/);
  assert.throws(
    () => parseGoldApiQuote({ ...xauPayload, updatedAt: '2026-12-05T06:00:00Z' }, 'XAU', fetchedAt),
    /из будущего/,
  );
  assert.throws(
    () => parseGoldApiQuote({ ...xauPayload, updatedAt: '2026-11-30T05:14:46Z' }, 'XAU', fetchedAt),
    /старше трёх суток/,
  );
});

test('URL: только XAU/XAG, ключ в адресе не появляется никогда', () => {
  assert.equal(goldApiPriceUrl('XAU'), 'https://api.gold-api.com/price/XAU');
  assert.equal(goldApiPriceUrl('XAG'), 'https://api.gold-api.com/price/XAG');\n  assert.equal(goldApiPriceUrl('XPT'), 'https://api.gold-api.com/price/XPT');\n  assert.equal(goldApiPriceUrl('XPD'), 'https://api.gold-api.com/price/XPD');
  assert.equal(goldApiHistoryUrl('XAU'), 'https://api.gold-api.com/history/XAU');
  assert.equal(goldApiOhlcUrl('XAG'), 'https://api.gold-api.com/ohlc/XAG');
  assert.throws(() => assertGoldApiSymbol('XYZ'), /неподдерживаемый символ/);
  assert.throws(() => goldApiPriceUrl('BTC'), /неподдерживаемый символ/);
});

test('fetchGoldApiQuote: keyless, без заголовка ключа, с разбором ответа', async () => {
  const calls = [];
  const fetcher = async (url, headers) => { calls.push({ url, headers }); return xagPayload; };
  const quote = await fetchGoldApiQuote(fetcher, 'XAG', fetchedAt);
  assert.equal(quote.price, 46.3535);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.gold-api.com/price/XAG');
  assert.equal(calls[0].headers, undefined, 'keyless-эндпоинт не получает ключ даже при его наличии');
});

test('fetchGoldApiQuote: недоступность API — исключение, не подмена', async () => {
  const fetcher = async () => { throw new Error('HTTP 503'); };
  await assert.rejects(() => fetchGoldApiQuote(fetcher, 'XAU', fetchedAt), /HTTP 503/);
});

test('кэш: свежий в пределах 30 секунд, дальше — переспросить', () => {
  assert.equal(GOLD_API_CACHE_TTL_SECONDS, 30);
  assert.equal(isGoldApiCacheFresh('2026-12-05T05:19:00Z', '2026-12-05T05:19:30Z'), true);
  assert.equal(isGoldApiCacheFresh('2026-12-05T05:19:00Z', '2026-12-05T05:19:31Z'), false);
  assert.equal(isGoldApiCacheFresh('2026-12-05T05:19:00Z', '2026-12-05T05:18:00Z'), false);
  assert.equal(isGoldApiCacheFresh('мусор', '2026-12-05T05:19:00Z'), false);
});

test('история/OHLC без ключа: запрос не выполняется, квота не тратится', async () => {
  let calls = 0;
  const fetcher = async () => { calls += 1; return []; };
  await assert.rejects(() => fetchGoldApiHistoryRaw(fetcher, 'XAU', undefined, fetchedAt), /GOLD_API_KEY не настроен/);
  await assert.rejects(() => fetchGoldApiOhlcRaw(fetcher, 'XAG', undefined, fetchedAt), /GOLD_API_KEY не настроен/);
  await assert.rejects(() => fetchGoldApiHistoryRaw(fetcher, 'XAU', '', fetchedAt), /GOLD_API_KEY не настроен/);
  assert.equal(calls, 0, 'без ключа сеть не трогаем вообще');
  assert.equal(GOLD_API_FREE_HISTORY_OHLC_PER_HOUR, 10);
});

test('история с ключом: заголовок x-api-key, ключа нет в URL и в ошибках', async () => {
  const secret = '[SECURITY_DATA]';
  const calls = [];
  const fetcher = async (url, headers) => { calls.push({ url, headers }); return [{ any: 'shape' }]; };
  const series = await fetchGoldApiHistoryRaw(fetcher, 'XAU', secret, fetchedAt);
  assert.equal(series.symbol, 'XAU');
  assert.deepEqual(series.rows, [{ any: 'shape' }], 'строки не нормализуются выдуманными полями');
  assert.equal(calls[0].url, 'https://api.gold-api.com/history/XAU');
  assert.equal(calls[0].headers['x-api-key'], secret);
  assert.ok(!calls[0].url.includes(secret), 'ключ не в URL');

  const failing = async () => { throw new Error('HTTP 401'); };
  await assert.rejects(
    () => fetchGoldApiOhlcRaw(failing, 'XAG', secret, fetchedAt),
    (error) => !String(error).includes(secret),
  );
  const notArray = async () => ({ data: [] });
  await assert.rejects(() => fetchGoldApiHistoryRaw(notArray, 'XAU', secret, fetchedAt), /неожиданный формат/);
});

test('goldApiKeyConfigured: только факт наличия, значение не возвращается', () => {
  assert.equal(goldApiKeyConfigured((name) => (name === 'GOLD_API_KEY' ? 'secret' : undefined)), true);
  assert.equal(goldApiKeyConfigured(() => undefined), false);
  assert.equal(goldApiKeyConfigured(() => ''), false);
});

test('ряды не смешиваются: инструменты gold-api отделены от GoldPrice.dev', () => {
  assert.equal(GOLD_API_XAU_INSTRUMENT, GOLD_OBSERVED_INSTRUMENT);
  assert.equal(GOLD_API_XAU_INSTRUMENT, 'gold_api_xau_observed_daily');
  assert.equal(GOLD_API_XAG_INSTRUMENT, 'gold_api_xag_observed_daily');
  assert.notEqual(GOLD_API_XAG_INSTRUMENT, GOLDPRICE_INSTRUMENT);
});

test('гигиена модуля: ключ не зашит, в URL не подставляется, дома провайдера назван', async () => {
  const shared = await readFile(new URL('../supabase/functions/_shared/gold-api.ts', import.meta.url), 'utf8');
  assert.ok(!/GOLD_API_KEY\s*=/.test(shared), 'ключ не зашивается в код');
  assert.ok(!/api[-_]?key=/i.test(shared.replace(/'x-api-key'/g, '')), 'ключ не передаётся параметром URL');
  assert.match(shared, /x-api-key/, 'ключ уходит только заголовком');
  assert.equal(GOLD_API_HOME_URL, 'https://gold-api.com/');
});
