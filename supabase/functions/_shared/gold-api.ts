/**
 * Gold-API.com — подготовленный клиент драгоценных металлов XAU/XAG/XPT/XPD для MarketPulse.
 *
 * Что уже работает без этого модуля и НЕ меняется: текущая цена золота
 * идёт keyless-путём `gold-observed.ts` (`goldQuote`, инструмент
 * `gold_api_xau_observed_daily`), а при настроенном `GOLDPRICE_API_KEY`
 * основным источником XAU остаётся GoldPrice.dev (`goldprice-dev.ts`).
 * XAG подключается отдельным наблюдаемым рядом `gold_api_xag_observed_daily`:
 * миграция регистрирует инструмент и RPC, а писатель сохраняет последнюю
 * котировку за UTC-день. XAU и его текущие источники остаются без изменений.
 *
 * Подтверждено реальной проверкой 05.12.2026 (GOLD-API-VERIFY-2026-12-05):
 *   GET /price/XAU, GET /price/XAG — без ключа и регистрации, JSON вида
 *   {currency:'USD', price:number, symbol:'XAU'|'XAG', updatedAt:ISO-UTC}.
 *   Цена — спот, USD за тройскую унцию; провайдер обновляет цены примерно
 *   раз в 30 секунд и просит кэшировать ответ на это время (иначе возможен
 *   бан за спам). Единиц и типа контракта в самом ответе НЕТ: подписи
 *   «спот, USD за тройскую унцию» ставит потребитель, а не провайдер.
 *   Поле `updatedAtReadable` («a few seconds ago») ненадёжно и здесь
 *   игнорируется: время наблюдения — только `updatedAt`.
 *
 * История и OHLC — `BLOCKED` до появления ключа: `/history` и `/ohlc`
 * требуют бесплатный API-ключ в заголовке `x-api-key`, лимит Free —
 * 10 запросов в час суммарно на оба эндпоинта. Ключа в защищённом
 * хранилище на 05.12.2026 нет, поэтому форма полей истории/OHLC реальным
 * ответом не подтверждена. Клиент ниже сознательно НЕ выдумывает поля
 * (close/timestamp/интервалы): до первого ключевого smoke test он только
 * выполняет запрос и проверяет, что ответ — массив; нормализация полей
 * добавляется после того, как будет виден настоящий ответ.
 *
 * Ключ существует только как секрет окружения на сервере
 * (`Deno.env.get('GOLD_API_KEY')` у вызывающего кода): значение не
 * попадает в URL, код, логи, ответы функции и фронтенд. Для `/price`
 * ключ не отправляется вовсе — эндпоинт keyless, и лишняя передача
 * секрета только расширяет поверхность утечки.
 *
 * Истории разных провайдеров не смешиваются: ряд gold-api.com
 * (`gold_api_xau_observed_daily`, будущий `gold_api_xag_observed_daily`)
 * живёт отдельно от ряда GoldPrice.dev (`gold_goldprice_xau_spot_daily`).
 * Инструмент XAG регистрируется отдельной миграцией и пишет только новые
 * наблюдения; история не backfill-ится и не смешивается с XAU.
 */

export const GOLD_API_SOURCE_ID = 'gold-api';
export const GOLD_API_BASE_URL = 'https://api.gold-api.com';
export const GOLD_API_HOME_URL = 'https://gold-api.com/';
export const GOLD_API_UNIT = 'usd_per_troy_ounce';
export const GOLD_API_UNIT_DISPLAY = 'USD за тройскую унцию';
export const GOLD_API_CONTRACT_TYPE = 'spot';

/** Существующий ряд наблюдений XAU (не меняется и не переключается). */
export const GOLD_API_XAU_INSTRUMENT = 'gold_api_xau_observed_daily';
/**
 * Предложенный ряд наблюдений XAG. НЕ зарегистрирован в базе: регистрация —
 * отдельная миграция вне этого кандидата. До неё значение — только имя
 * будущего ряда, чтобы писатель и тесты не изобретали второе.
 */
export const GOLD_API_XAG_INSTRUMENT = 'gold_api_xag_observed_daily';
export const GOLD_API_XPT_INSTRUMENT = 'gold_api_xpt_observed_daily';
export const GOLD_API_XPD_INSTRUMENT = 'gold_api_xpd_observed_daily';
export const GOLD_API_XAG_LABEL = 'gold-api.com · последние наблюдения UTC, не официальный close';
export const GOLD_API_XPT_LABEL = 'gold-api.com · последние наблюдения UTC, не официальный close';
export const GOLD_API_XPD_LABEL = 'gold-api.com · последние наблюдения UTC, не официальный close';

/** Провайдер обновляет цены ~раз в 30 секунд и просит столько же кэшировать. */
export const GOLD_API_CACHE_TTL_SECONDS = 30;
/** Free-тариф: 10 запросов в час суммарно на `/history` и `/ohlc`. */
export const GOLD_API_FREE_HISTORY_OHLC_PER_HOUR = 10;

export type GoldApiSymbol = 'XAU' | 'XAG' | 'XPT' | 'XPD';

const GOLD_API_SYMBOLS: readonly GoldApiSymbol[] = ['XAU', 'XAG', 'XPT', 'XPD'];

/**
 * Правдоподобие цены, USD за тройскую унцию. Границы ловят мусор (цена за
 * килограмм, в центах, битый JSON), а не прогнозируют рынок. Для XAU диапазон
 * совпадает с `goldQuote` и лимитом писателя (100..50000), чтобы правила
 * двух путей не расходились; серебро исторически — единицы и десятки
 * долларов за унцию, запас вверх — на порядок.
 */
const PRICE_RANGES: Record<GoldApiSymbol, { min: number; max: number }> = {
  XAU: { min: 100, max: 50000 },
  XAG: { min: 1, max: 1000 },
  XPT: { min: 10, max: 20000 },
  XPD: { min: 10, max: 20000 },
};

export function assertGoldApiSymbol(symbol: string): GoldApiSymbol {
  if ((GOLD_API_SYMBOLS as readonly string[]).includes(symbol)) return symbol as GoldApiSymbol;
  throw new Error(`gold-api: неподдерживаемый символ ${JSON.stringify(symbol)} (доступны XAU, XAG, XPT, XPD)`);
}

export function goldApiPriceUrl(symbol: GoldApiSymbol): string {
  return `${GOLD_API_BASE_URL}/price/${assertGoldApiSymbol(symbol)}`;
}

export function goldApiHistoryUrl(symbol: GoldApiSymbol): string {
  return `${GOLD_API_BASE_URL}/history/${assertGoldApiSymbol(symbol)}`;
}

export function goldApiOhlcUrl(symbol: GoldApiSymbol): string {
  return `${GOLD_API_BASE_URL}/ohlc/${assertGoldApiSymbol(symbol)}`;
}

export interface GoldApiQuote {
  symbol: GoldApiSymbol;
  price: number;
  /** Момент наблюдения провайдера (`updatedAt`, UTC) — не время нашего запроса. */
  at: string;
  currency: 'USD';
  unit: typeof GOLD_API_UNIT;
  contractType: typeof GOLD_API_CONTRACT_TYPE;
}

/**
 * Строгий разбор keyless-ответа `/price/{symbol}`. Чужой символ, не-USD
 * валюта, нечисловая или неправдоподобная цена, `updatedAt` из будущего
 * (дальше 2 минут на расхождение часов) или старше трёх суток — отказ,
 * а не «покажем как есть». Правила свежести повторяют `goldQuote`, чтобы
 * подготовленный путь не был слабее действующего.
 */
export function parseGoldApiQuote(payload: unknown, symbol: GoldApiSymbol, fetchedAt: string): GoldApiQuote {
  assertGoldApiSymbol(symbol);
  const row = payload && typeof payload === 'object' ? payload as Record<string, unknown> : null;
  if (!row) throw new Error('gold-api: ответ не объект');
  if (row.symbol !== symbol) throw new Error(`gold-api: в ответе нет строки ${symbol}`);
  if (row.currency != null && row.currency !== 'USD') throw new Error('gold-api: не USD котировка');

  const price = typeof row.price === 'number' ? row.price : NaN;
  const range = PRICE_RANGES[symbol];
  if (!Number.isFinite(price) || price < range.min || price > range.max) {
    throw new Error(`gold-api: цена ${symbol} отсутствует или вне правдоподобного диапазона`);
  }

  const atMs = typeof row.updatedAt === 'string' ? Date.parse(row.updatedAt) : NaN;
  const nowMs = Date.parse(fetchedAt);
  if (!Number.isFinite(atMs) || !Number.isFinite(nowMs)) {
    throw new Error('gold-api: updatedAt не разбирается как дата');
  }
  if (atMs > nowMs + 120_000) throw new Error('gold-api: updatedAt из будущего');
  if (atMs < nowMs - 3 * 86400_000) throw new Error('gold-api: updatedAt старше трёх суток');

  return {
    symbol,
    price,
    at: new Date(atMs).toISOString(),
    currency: 'USD',
    unit: GOLD_API_UNIT,
    contractType: GOLD_API_CONTRACT_TYPE,
  };
}

/**
 * Свежесть кэша текущей цены. Провайдер обновляет цены примерно раз в
 * 30 секунд и прямо просит не спрашивать чаще (Cache-Control + антиспам):
 * пока кэшу не больше TTL, повторный запрос не нужен и не делается.
 */
export function isGoldApiCacheFresh(
  fetchedAt: string,
  now: string,
  ttlSeconds: number = GOLD_API_CACHE_TTL_SECONDS,
): boolean {
  const fetchedMs = Date.parse(fetchedAt);
  const nowMs = Date.parse(now);
  if (!Number.isFinite(fetchedMs) || !Number.isFinite(nowMs)) return false;
  const ageMs = nowMs - fetchedMs;
  return ageMs >= 0 && ageMs <= ttlSeconds * 1000;
}

/** Ключ настроен только как секрет окружения; значение никогда не возвращается. */
export function goldApiKeyConfigured(getEnv: (name: string) => string | undefined): boolean {
  return Boolean(getEnv('GOLD_API_KEY'));
}

export type GoldApiFetcher = (url: string, headers?: Record<string, string>) => Promise<unknown>;

/**
 * Текущая спот-цена металла. Keyless: ключ не отправляется, даже если настроен.
 * При ошибке сети или валидации — исключение: вызывающий код оставляет
 * последнюю проверенную котировку с её настоящим временем наблюдения,
 * молчаливой подмены другим источником нет.
 */
export async function fetchGoldApiQuote(
  fetcher: GoldApiFetcher,
  symbol: GoldApiSymbol,
  fetchedAt: string,
): Promise<GoldApiQuote> {
  const payload = await fetcher(goldApiPriceUrl(symbol));
  return parseGoldApiQuote(payload, symbol, fetchedAt);
}

export interface GoldApiRawSeries {
  symbol: GoldApiSymbol;
  /** Когда мы получили ответ (не время данных: его форма ещё не подтверждена). */
  fetchedAt: string;
  /** Строки ответа как есть, без выдуманной нормализации полей. */
  rows: unknown[];
}

function requireApiKey(apiKey: string | undefined): string {
  if (!apiKey) {
    throw new Error(
      'gold-api: GOLD_API_KEY не настроен — /history и /ohlc недоступны без ключа ' +
      `(Free: ${GOLD_API_FREE_HISTORY_OHLC_PER_HOUR} запросов/час суммарно)`,
    );
  }
  return apiKey;
}

function rawSeries(symbol: GoldApiSymbol, payload: unknown, fetchedAt: string, endpoint: string): GoldApiRawSeries {
  if (!Array.isArray(payload)) {
    throw new Error(`gold-api: ${endpoint} вернул неожиданный формат (ожидался массив)`);
  }
  for (const row of payload) {
    if (!row || typeof row !== 'object') {
      throw new Error(`gold-api: ${endpoint} вернул строку не-объект`);
    }
  }
  return { symbol, fetchedAt, rows: payload };
}

/**
 * Сырая история `/history/{symbol}` — транспортный слой до ключевого
 * smoke test. Ключ уходит только заголовком `x-api-key`, никогда в URL;
 * без ключа запрос не выполняется вообще (и не тратит чужую квоту зря).
 * Нормализация полей (даты, close, интервалы) появится после первого
 * реального ответа с ключом; придумывать её по догадкам нельзя.
 * Уважайте лимит Free: 10 запросов/час суммарно с `/ohlc`.
 */
export async function fetchGoldApiHistoryRaw(
  fetcher: GoldApiFetcher,
  symbol: GoldApiSymbol,
  apiKey: string | undefined,
  fetchedAt: string,
): Promise<GoldApiRawSeries> {
  const key = requireApiKey(apiKey);
  const payload = await fetcher(goldApiHistoryUrl(symbol), { 'x-api-key': key });
  return rawSeries(symbol, payload, fetchedAt, '/history');
}

/** Сырой OHLC `/ohlc/{symbol}`. Правила ключа и лимита — как у `/history`. */
export async function fetchGoldApiOhlcRaw(
  fetcher: GoldApiFetcher,
  symbol: GoldApiSymbol,
  apiKey: string | undefined,
  fetchedAt: string,
): Promise<GoldApiRawSeries> {
  const key = requireApiKey(apiKey);
  const payload = await fetcher(goldApiOhlcUrl(symbol), { 'x-api-key': key });
  return rawSeries(symbol, payload, fetchedAt, '/ohlc');
}
