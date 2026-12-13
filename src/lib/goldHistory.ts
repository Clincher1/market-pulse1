import type { AssetPriceHistory } from '@/data/assetPriceHistory';
import type { AssetData } from '@/data/marketTypes';
import { validDate } from './marketDesk';

/** Source identity comes from the cache, never from an assumed default. */
export function goldHistoryFromCache(asset: AssetData, today = new Date().toISOString().slice(0, 10)): AssetPriceHistory | null {
  const label = (asset.sourceLabel ?? '').toLowerCase();
  const goldPrice = label.includes('goldprice.dev');
  const goldApi = label.includes('gold-api.com');
  const dates = asset.sparkDates ?? [];
  if (goldPrice === goldApi || dates.length !== asset.sparkline.length) return null;

  const allPoints = dates.map((date, index) => ({ date, value: asset.sparkline[index] }));
  if (!allPoints.every((point, index) => validDate(point.date) && Number.isFinite(point.value) && point.value > 0 &&
    (index === 0 || allPoints[index - 1].date < point.date) && point.date <= today)) return null;

  const unfinishedDayExcluded = allPoints[allPoints.length - 1]?.date === today;
  const points = unfinishedDayExcluded ? allPoints.slice(0, -1) : allPoints;
  if (points.length < 2) return null;
  return {
    assetId: 'gold',
    instrumentId: goldPrice ? 'gold_goldprice_xau_spot_daily' : 'gold_api_xau_observed_daily',
    provider: goldPrice ? 'GoldPrice.dev' : 'gold-api.com · наши наблюдения UTC',
    providerSymbol: goldPrice ? 'XAU-USD-SPOT' : 'XAU',
    points,
    unfinishedDayExcluded,
  };
}
