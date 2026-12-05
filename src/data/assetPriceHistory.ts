import { supabase } from '@/lib/supabase';

export type AssetObservationType = 'daily_close' | 'latest_observation' | 'daily_observation';

export interface AssetHistoryPoint {
  date: string;
  value: number;
  /** Provenance for this exact point; a quote is not silently called a close. */
  observationType?: AssetObservationType;
  /** Provider endpoint recorded with the source row (used by the CSV export). */
  sourceUrl?: string;
}

export interface AssetPriceHistory {
  assetId: string;
  instrumentId: string;
  provider: string;
  providerSymbol: string;
  points: AssetHistoryPoint[];
  /**
   * True when the current UTC day was present in the source but excluded from
   * the completed-day chart.
   */
  unfinishedDayExcluded: boolean;
}

export type AssetPriceHistoryResult =
  | { status: 'ready'; history: AssetPriceHistory }
  | { status: 'insufficient_history' }
  | { status: 'load_error'; error: string };

/**
 * The expanded panel must use one explicitly mapped provider series.
 * Gold has two separate instruments; callers may pin the panel to the same
 * provider currently supplying the live tile. The legacy loader below keeps
 * the ordered fallback for existing consumers such as Daily Passport.
 */
const HISTORY_INSTRUMENT_BY_ASSET: Record<string, string> = {
  'usd-eur': 'eurusd_ecb_daily',
  sp500: 'sp500_yahoo_gspc',
  brent: 'brent_yahoo_bzf',
  gold: 'gold_api_xau_observed_daily',
  silver: 'gold_api_xag_observed_daily',
  platinum: 'gold_api_xpt_observed_daily',
  palladium: 'gold_api_xpd_observed_daily',
  btc: 'btc_kraken_xbtusd_daily',
};

const GOLD_INSTRUMENTS = [
  'gold_goldprice_xau_spot_daily',
  'gold_api_xau_observed_daily',
] as const;

const HISTORY_INSTRUMENT_CANDIDATES: Record<string, string[]> = {
  gold: [...GOLD_INSTRUMENTS],
};

interface AssetPriceHistoryRow {
  frontend_asset_id: string;
  instrument_id: string;
  provider: string;
  provider_symbol: string;
  observation_date: string;
  price: number | string;
  close: number | string | null;
  source_url?: string | null;
  updated_at: string;
}

function positiveNumber(value: number | string | null | undefined): number | null {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
}

/**
 * Loads one provider series and keeps failure separate from a valid but short
 * history. No synthetic points or cross-provider joins are ever introduced.
 */
export async function fetchAssetPriceHistoryResult(
  assetId: string,
  preferredInstrumentId?: string,
): Promise<AssetPriceHistoryResult> {
  const defaultCandidates = HISTORY_INSTRUMENT_CANDIDATES[assetId] ??
    (HISTORY_INSTRUMENT_BY_ASSET[assetId] ? [HISTORY_INSTRUMENT_BY_ASSET[assetId]] : []);

  if (preferredInstrumentId && (
    assetId !== 'gold' ||
    !GOLD_INSTRUMENTS.includes(preferredInstrumentId as typeof GOLD_INSTRUMENTS[number])
  )) {
    return { status: 'insufficient_history' };
  }

  const candidates = preferredInstrumentId ? [preferredInstrumentId] : defaultCandidates;
  if (!candidates.length) return { status: 'insufficient_history' };

  let lastError = '';
  for (const instrumentId of candidates) {
    const result = await loadInstrumentHistory(assetId, instrumentId);
    if (result.status === 'ready') return result;
    if (result.status === 'load_error') lastError = result.error;
  }

  return lastError
    ? { status: 'load_error', error: lastError }
    : { status: 'insufficient_history' };
}

/**
 * Backward-compatible API: existing consumers receive a history or null.
 * The expanded panel uses fetchAssetPriceHistoryResult for explicit states.
 */
export async function fetchAssetPriceHistory(
  assetId: string,
): Promise<AssetPriceHistory | null> {
  const result = await fetchAssetPriceHistoryResult(assetId);
  return result.status === 'ready' ? result.history : null;
}

async function loadInstrumentHistory(
  assetId: string,
  instrumentId: string,
): Promise<AssetPriceHistoryResult> {
  try {
    const { data, error } = await supabase
      .from('asset_price_history_v1')
      .select(
        'frontend_asset_id, instrument_id, provider, provider_symbol, observation_date, price, close, source_url, updated_at',
      )
      .eq('frontend_asset_id', assetId)
      .eq('instrument_id', instrumentId)
      .order('observation_date', { ascending: false })
      .order('updated_at', { ascending: false })
      .limit(500);

    if (error) {
      const message = error instanceof Error ? error.message : 'Ошибка чтения датированной истории';
      console.error('Ошибка загрузки датированной истории актива:', error);
      return { status: 'load_error', error: message };
    }
    if (!Array.isArray(data)) return { status: 'insufficient_history' };

    const rows = data as AssetPriceHistoryRow[];
    const byDate = new Map<string, AssetHistoryPoint>();

    // Rows arrive newest-update first for each date. Keep the first valid row
    // per UTC date, including its own close/observation classification.
    for (const row of rows) {
      const date = String(row.observation_date ?? '').slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || byDate.has(date)) continue;

      const closeValue = positiveNumber(row.close);
      const rawValue = closeValue ?? positiveNumber(row.price);
      if (rawValue === null) continue;

      // ECB stores market-convention EURUSD (USD per 1 EUR). The public
      // tile is USD/EUR, so the dated series is explicitly inverted here.
      const value = assetId === 'usd-eur' ? 1 / rawValue : rawValue;
      if (!Number.isFinite(value) || value <= 0) continue;

      const observationType: AssetObservationType = closeValue !== null
        ? 'daily_close'
        : assetId === 'gold' ? 'latest_observation' : 'daily_observation';

      byDate.set(date, {
        date,
        value,
        observationType,
        ...(assetId === 'gold' && row.source_url ? { sourceUrl: row.source_url } : {}),
      });
    }

    const allPoints = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
    const todayIso = new Date().toISOString().slice(0, 10);
    const unfinishedDayExcluded = allPoints.length > 0 &&
      allPoints[allPoints.length - 1].date === todayIso;
    const points = unfinishedDayExcluded ? allPoints.slice(0, -1) : allPoints;

    if (points.length < 2) return { status: 'insufficient_history' };

    const latestRow = rows.find((row) => row.instrument_id === instrumentId);
    return {
      status: 'ready',
      history: {
        assetId,
        instrumentId,
        provider: latestRow?.provider ?? '',
        providerSymbol: latestRow?.provider_symbol ?? '',
        points,
        unfinishedDayExcluded,
      },
    };
  } catch (error) {
    console.error('Ошибка загрузки датированной истории актива:', error);
    return {
      status: 'load_error',
      error: error instanceof Error ? error.message : 'Ошибка чтения датированной истории',
    };
  }
}
