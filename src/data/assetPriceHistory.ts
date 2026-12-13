import { supabase } from '@/lib/supabase';

export interface AssetHistoryPoint {
  date: string;
  value: number;
}

export interface AssetPriceHistory {
  assetId: string;
  instrumentId: string;
  provider: string;
  providerSymbol: string;
  points: AssetHistoryPoint[];
  /**
   * Сегодняшняя точка исключена, потому что день ещё не закрыт.
   *
   * Дневной ряд обновляется в течение дня, поэтому последняя точка за сегодня
   * — это незавершённая свеча. На графике она выглядела бы как закрытие дня и
   * не совпадала бы с живой ценой на плитке: у BTC расхождение доходило до
   * 0,73 %. Завершённые дни не двигаются, незавершённый — двигается.
   */
  unfinishedDayExcluded: boolean;
}

/**
 * The expanded asset panel must use the same provider series as the tile.
 * This is intentionally an explicit allowlist rather than `is_primary`:
 * shadow primary flags belong to Market Memory evaluation, while the public
 * tiles use the U.S. EIA daily Brent spot series (с 12.2026 — единственный
 * Brent на сайте; фьючерс BZ=F от Yahoo Finance убран: у правообладателя нет
 * разрешения на публичное отображение), ECB for the FX tile,
 * Kraken for BTC and our observed gold-api.com spot quotes for gold. In particular, the FRED/Nasdaq gold
 * index must never be presented as the XAU/USD spot series, and спот Brent не
 * подменяется фьючерсом внутри одной линии.
 */
const HISTORY_INSTRUMENT_BY_ASSET: Record<string, string> = {
  'usd-eur': 'eurusd_ecb_daily',
  // Валютные пары ЕЦБ (слоты 38–39): тот же файл eurofxref, отдельные ряды.
  'eur-jpy': 'eurjpy_ecb_daily',
  'eur-gbp': 'eurgbp_ecb_daily',
  // Спот Brent от U.S. EIA (слот 37): отдельный ряд с датой наблюдения,
  // публикуется с отставанием около недели.
  'brent-spot-eia': 'eia_brent_rbrte_d',
  // Энергия EIA: свои ряды, единица газа — MMBtu, а не баррель.
  'wti-cushing-eia': 'eia_wti_rwtc_d',
  'henry-hub-eia': 'eia_henry_hub_rngwhhd_d',
  gold: 'gold_api_xau_observed_daily',
  silver: 'gold_api_xag_observed_daily',
  platinum: 'gold_api_xpt_observed_daily',
  palladium: 'gold_api_xpd_observed_daily',
  btc: 'btc_kraken_xbtusd_daily',
};

/**
 * Приоритетные instrument_id для плитки: для золота — два отдельных ряда
 * разных провайдеров (GoldPrice.dev при настроенном ключе и прежний
 * gold-api.com). Выбирается первый ряд с достаточными данными, ряды двух
 * провайдеров никогда не смешиваются в одном графике.
 */
const HISTORY_INSTRUMENT_CANDIDATES: Record<string, string[]> = {
  gold: ['gold_goldprice_xau_spot_daily', 'gold_api_xau_observed_daily'],
};

interface AssetPriceHistoryRow {
  frontend_asset_id: string;
  instrument_id: string;
  provider: string;
  provider_symbol: string;
  observation_date: string;
  price: number | string;
  close: number | string | null;
  updated_at: string;
}

function positiveNumber(value: number | string | null | undefined): number | null {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
}

/**
 * Loads the newest dated daily observations for one explicitly mapped
 * instrument from the sanitized public view. Rows are requested newest
 * first and capped, so long-term accumulation in the shadow table cannot
 * eventually push recent observations out of the response.
 *
 * Returns null on any failure/insufficient data; the panel then keeps the
 * honest undated cached sparkline fallback instead of inventing dates.
 */
export async function fetchAssetPriceHistory(
  assetId: string,
): Promise<AssetPriceHistory | null> {
  const candidates = HISTORY_INSTRUMENT_CANDIDATES[assetId] ??
    (HISTORY_INSTRUMENT_BY_ASSET[assetId] ? [HISTORY_INSTRUMENT_BY_ASSET[assetId]] : []);
  for (const instrumentId of candidates) {
    // Первый ряд с достаточными данными выигрывает целиком: график никогда
    // не склеивается из точек двух провайдеров.
    const loaded = await loadInstrumentHistory(assetId, instrumentId);
    if (loaded) return loaded;
  }
  return null;
}

async function loadInstrumentHistory(
  assetId: string,
  instrumentId: string,
): Promise<AssetPriceHistory | null> {
  try {
    const { data, error } = await supabase
      .from('asset_price_history_v1')
      .select(
        'frontend_asset_id, instrument_id, provider, provider_symbol, observation_date, price, close, updated_at',
      )
      .eq('frontend_asset_id', assetId)
      .eq('instrument_id', instrumentId)
      .order('observation_date', { ascending: false })
      .order('updated_at', { ascending: false })
      .limit(500);

    if (error || !data) throw error ?? new Error('Нет датированной истории');

    const rows = data as AssetPriceHistoryRow[];
    const byDate = new Map<string, AssetHistoryPoint>();

    // Rows arrive newest-update first for each date, so the first valid row
    // for a calendar date is the one to keep if a provider ever emits two
    // daily bars that slice to the same date.
    for (const row of rows) {
      const date = String(row.observation_date ?? '').slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || byDate.has(date)) continue;

      const rawValue = positiveNumber(row.close) ?? positiveNumber(row.price);
      if (rawValue === null) continue;

      // ECB stores market-convention EURUSD (USD per 1 EUR). The public
      // tile is USD/EUR, so the displayed dated series is explicitly
      // inverted here and only here.
      const value = assetId === 'usd-eur' ? 1 / rawValue : rawValue;
      if (!Number.isFinite(value) || value <= 0) continue;

      byDate.set(date, { date, value });
    }

    const allPoints = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));

    // Сегодняшний день ещё формируется: убираем его из графика, чтобы последняя
    // точка была закрытием, а не промежуточным значением.
    const todayIso = new Date().toISOString().slice(0, 10);
    const unfinishedDayExcluded =
      allPoints.length > 1 && allPoints[allPoints.length - 1].date === todayIso;
    const points = unfinishedDayExcluded ? allPoints.slice(0, -1) : allPoints;
    if (points.length < 2) return null;

    const latestRow = rows.find((row) => row.instrument_id === instrumentId);
    return {
      assetId,
      instrumentId,
      provider: latestRow?.provider ?? '',
      providerSymbol: latestRow?.provider_symbol ?? '',
      points,
      unfinishedDayExcluded,
    };
  } catch (error) {
    console.error('Ошибка загрузки датированной истории актива:', error);
    return null;
  }
}
