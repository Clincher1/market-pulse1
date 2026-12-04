/**
 * GoldPrice.dev — основной источник спота XAU/USD при настроенном
 * `GOLDPRICE_API_KEY`. «Основной» здесь про источник live-котировки;
 * реестровый `is_primary` переключается на `gold_goldprice_xau_spot_daily`
 * миграцией 20261203214000_goldprice_xau_primary_switch.sql в порядке §4.4
 * и от наличия ключа не зависит. Отдельный модуль, чтобы парсинг и правила
 * проверки жили без Deno и проверялись обычными тестами.
 *
 * Ключ существует только как секрет окружения (`Deno.env.get`): он не
 * попадает в код, логи, ответы функции и фронтенд. Здесь ключа как значения
 * нет и быть не может: модуль получает уже готовый вызывающий код.
 *
 * Контракт ответа (docs/quickstart + docs/api-reference, проверено 03.12.2026):
 *   GET /v1/prices?symbol=XAU-USD-SPOT&include=sources
 *   → { symbols: SpotRow[], delayed_minutes?: 15 }
 *   SpotRow: symbol='XAU', quote_currency='USD', unit='troy_ounce',
 *            contract_type='spot', is_stale: boolean,
 *            price?: decimal-as-string, computed_at?: ISO-8601 UTC,
 *            sources?: Source[] (при include=sources).
 *
 * Free-тариф: 5000 запросов в месяц, 10 в минуту, задержка 15 минут,
 * 30 дней дневной истории (/v1/bars, только закрытые бары). Публичный показ
 * разрешён при видимой ссылке на goldprice.dev рядом с ценой (terms §6).
 *
 * История GoldPrice.dev живёт в отдельном instrument_id и никогда не
 * смешивается с наблюдениями gold-api.com (`gold_api_xau_observed_daily`).
 */

export const GOLDPRICE_SOURCE_ID = 'goldprice-dev';
export const GOLDPRICE_INSTRUMENT = 'gold_goldprice_xau_spot_daily';
export const GOLDPRICE_LABEL = 'GoldPrice.dev · XAU/USD spot, задержка 15 минут';
export const GOLDPRICE_HOME_URL = 'https://goldprice.dev/';
export const GOLDPRICE_PRICES_URL =
  'https://api.goldprice.dev/v1/prices?symbol=XAU-USD-SPOT&include=sources';
export const GOLDPRICE_BARS_URL =
  'https://api.goldprice.dev/v1/bars?symbol=XAU-USD-SPOT&interval=1d';
/** Ожидаемый Free-тариф: месячная квота с запасом при dailyBudget 90. */
export const GOLDPRICE_FREE_MONTHLY_QUOTA = 5000;
export const GOLDPRICE_FREE_DELAYED_MINUTES = 15;

/** Ключ настроен только как секрет окружения; значение никогда не возвращается. */
export function goldpriceConfigured(getEnv: (name: string) => string | undefined): boolean {
  return Boolean(getEnv('GOLDPRICE_API_KEY'));
}

export type GoldpriceQuote = {
  price: number;
  /** Момент, на который верна цена по поставщику (`computed_at`). */
  at: string;
  delayedMinutes: number | null;
  /** Происхождение и статусы источников из `sources[]`, если API их вернул. */
  sources: unknown;
};

function finitePrice(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string' || value.trim() === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Строгий разбор котировки: неверный инструмент, валюта, единица, тип
 * контракта, stale-состояние, пустая/нечисловая цена и `computed_at` из
 * будущего — это отказ, а не «покажем как есть».
 */
export function parseGoldpriceQuote(payload: unknown, fetchedAt: string): GoldpriceQuote {
  const root = payload && typeof payload === 'object' ? payload as Record<string, unknown> : null;
  const symbols = root && Array.isArray(root.symbols) ? root.symbols : null;
  const row = symbols
    ? symbols.find((entry) => Boolean(entry) && typeof entry === 'object' &&
        (entry as Record<string, unknown>).symbol === 'XAU') as Record<string, unknown> | undefined
    : undefined;
  if (!row) throw new Error('goldprice: в ответе нет строки XAU');

  if (row.quote_currency !== 'USD') throw new Error('goldprice: не USD котировка');
  if (row.unit !== 'troy_ounce') throw new Error('goldprice: не тройская унция');
  if (row.contract_type !== 'spot') throw new Error('goldprice: не спот-контракт');
  if (row.is_stale !== false) throw new Error('goldprice: котировка помечена устаревшей');

  const price = finitePrice(row.price);
  // Правдоподобие цены совпадает с LIMITS.gold писателя: 100..50000 USD/oz.
  if (price === null || price < 100 || price > 50000) {
    throw new Error('goldprice: цена отсутствует или вне правдоподобного диапазона');
  }

  const atMs = typeof row.computed_at === 'string' ? Date.parse(row.computed_at) : NaN;
  const nowMs = Date.parse(fetchedAt);
  if (!Number.isFinite(atMs) || !Number.isFinite(nowMs)) {
    throw new Error('goldprice: computed_at не разбирается как дата');
  }
  if (atMs > nowMs + 120_000) throw new Error('goldprice: computed_at из будущего');
  if (atMs < nowMs - 3 * 86400_000) throw new Error('goldprice: computed_at старше трёх суток');

  const delayedRaw = root!.delayed_minutes;
  const delayedMinutes = typeof delayedRaw === 'number' && Number.isFinite(delayedRaw) && delayedRaw >= 0
    ? delayedRaw
    : null;

  // sources[] сохраняем как есть (происхождение и статусы поставщика), если
  // API их вернул. Никогда не трактуем как отдельное время котировки:
  // computed_at — момент расчёта/кэша поставщика, а не время сделки upstream.
  const sources = Array.isArray(row.sources) ? row.sources : null;

  return {
    price,
    at: new Date(atMs).toISOString(),
    delayedMinutes,
    sources,
  };
}

export type GoldpriceBar = {
  date: string;
  close: number;
  barStart: string;
};

/**
 * Разбор /v1/bars: в историю идут только закрытые бары (`is_closed === true`).
 * Формирующийся бар, нечисловой close и некорректные даты отбрасываются.
 */
export function parseGoldpriceBars(payload: unknown): GoldpriceBar[] {
  const root = payload && typeof payload === 'object' ? payload as Record<string, unknown> : null;
  const bars = root && Array.isArray(root.bars) ? root.bars : [];
  const out: GoldpriceBar[] = [];
  for (const raw of bars) {
    if (!raw || typeof raw !== 'object') continue;
    const bar = raw as Record<string, unknown>;
    if (bar.is_closed !== true) continue;
    const barStart = typeof bar.bar_start === 'string' ? bar.bar_start : '';
    const startMs = Date.parse(barStart);
    if (!Number.isFinite(startMs)) continue;
    const date = new Date(startMs).toISOString().slice(0, 10);
    const close = finitePrice(bar.close);
    if (close === null || close < 100 || close > 50000) continue;
    out.push({ date, close, barStart: new Date(startMs).toISOString() });
  }
  out.sort((a, b) => a.date.localeCompare(b.date));
  const byDate = new Map<string, GoldpriceBar>();
  for (const bar of out) {
    if (!byDate.has(bar.date)) byDate.set(bar.date, bar);
  }
  return [...byDate.values()];
}

/**
 * Дневные наблюдения ряда GoldPrice.dev. Ряды других провайдеров
 * (включая gold-api.com) отбрасываются: истории никогда не смешиваются.
 */
export function goldpriceHistory(rows: unknown, asOf: string, fetchedAt: string) {
  const cutoff = [asOf.slice(0, 10), fetchedAt.slice(0, 10)].sort()[0];
  const dates = new Map<string, number>();
  for (const raw of Array.isArray(rows) ? rows : []) {
    if (!raw || typeof raw !== 'object') continue;
    const row = raw as Record<string, unknown>;
    const date = String(row.observation_date ?? '');
    const value = Number(row.price);
    if (row.instrument_id !== GOLDPRICE_INSTRUMENT || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
        !Number.isFinite(Date.parse(`${date}T00:00:00Z`)) ||
        new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date ||
        date >= cutoff || !Number.isFinite(value) || value <= 0) continue;
    dates.set(date, value);
  }
  return [...dates].sort(([a], [b]) => a.localeCompare(b)).slice(-30).map(([date, value]) => ({ date, value }));
}

export type GoldpriceFetcher = (url: string, headers?: Record<string, string>) => Promise<unknown>;

/**
 * Запрос котировки GoldPrice.dev. Вызывается только при настроенном ключе;
 * при его отсутствии вызывающий код остаётся на прежней схеме gold-api.com.
 * При ошибке API или валидации — исключение: молчаливой подмены старым
 * источником нет, и последняя проверенная котировка остаётся со своей датой.
 */
export async function fetchGoldpriceQuote(
  fetcher: GoldpriceFetcher,
  apiKey: string | undefined,
  fetchedAt: string,
): Promise<GoldpriceQuote> {
  if (!apiKey) throw new Error('goldprice: GOLDPRICE_API_KEY не настроен');
  const payload = await fetcher(GOLDPRICE_PRICES_URL, { Authorization: `Bearer ${apiKey}` });
  return parseGoldpriceQuote(payload, fetchedAt);
}
