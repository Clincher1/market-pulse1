import type { AssetPriceHistory, AssetHistoryPoint, AssetObservationType } from '@/data/assetPriceHistory';
import { WORLD_ASSET_UNITS } from './marketUnits';
import { validDate } from './marketDesk';

// Separate, fail-closed export boundary: only the public provider series may
// be exported. GoldPrice.dev and Gold-API remain distinct instruments.
const PUBLIC_SERIES: Record<string, string[]> = {
  'usd-eur': ['eurusd_ecb_daily'],
  sp500: ['sp500_yahoo_gspc'],
  brent: ['brent_yahoo_bzf'],
  btc: ['btc_kraken_xbtusd_daily'],
  gold: ['gold_goldprice_xau_spot_daily', 'gold_api_xau_observed_daily'],
};

function parseHttpsUrl(value: string): URL | null {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url : null;
  } catch {
    return null;
  }
}

function isGoldSourceHost(hostname: string, instrumentId: string): boolean {
  const host = hostname.toLowerCase();
  if (instrumentId === 'gold_goldprice_xau_spot_daily') {
    return host === 'goldprice.dev' || host.endsWith('.goldprice.dev');
  }
  if (instrumentId === 'gold_api_xau_observed_daily') {
    return host === 'gold-api.com' || host.endsWith('.gold-api.com');
  }
  return false;
}

function isValidGoldProvider(history: AssetPriceHistory, sourceUrl: URL): boolean {
  if (history.instrumentId === 'gold_goldprice_xau_spot_daily') {
    return /goldprice\.dev/i.test(history.provider) &&
      isGoldSourceHost(sourceUrl.hostname, history.instrumentId);
  }
  if (history.instrumentId === 'gold_api_xau_observed_daily') {
    return /gold-api(?:\.com)?/i.test(history.provider) &&
      isGoldSourceHost(sourceUrl.hostname, history.instrumentId);
  }
  return false;
}

function pointObservationType(
  assetId: string,
  point: AssetHistoryPoint,
): AssetObservationType {
  return point.observationType ?? (assetId === 'gold' ? 'latest_observation' : 'daily_observation');
}

function observationTypeLabel(type: AssetObservationType): string {
  if (type === 'daily_close') return 'Дневное закрытие';
  if (type === 'latest_observation') return 'Последнее наблюдение (не официальный close)';
  return 'Дневное наблюдение';
}

function validPointSourceUrl(point: AssetHistoryPoint, inputUrl: URL, history: AssetPriceHistory): boolean {
  if (!point.sourceUrl) return true;
  const pointUrl = parseHttpsUrl(point.sourceUrl);
  if (!pointUrl) return false;
  if (history.assetId === 'gold') return isGoldSourceHost(pointUrl.hostname, history.instrumentId);
  return pointUrl.hostname.toLowerCase() === inputUrl.hostname.toLowerCase();
}

export interface ChartCsvInput {
  assetId: string;
  assetName: string;
  sourceUrl: string;
  history: AssetPriceHistory;
  points: AssetHistoryPoint[];
}

export function canExportChart(input: ChartCsvInput): boolean {
  const { history, points, assetId } = input;
  const allowedInstruments = PUBLIC_SERIES[assetId];
  const inputUrl = parseHttpsUrl(input.sourceUrl);
  if (
    !allowedInstruments ||
    !allowedInstruments.includes(history.instrumentId) ||
    history.assetId !== assetId ||
    !history.provider.trim() ||
    !input.assetName.trim() ||
    points.length < 2 ||
    !inputUrl
  ) return false;

  if (assetId === 'gold' && !isValidGoldProvider(history, inputUrl)) return false;

  const original = new Map(history.points.map(point => [point.date, point]));
  if (original.size !== history.points.length) return false;

  return points.every((point, index) => {
    const sourcePoint = original.get(point.date);
    return validDate(point.date) &&
      Number.isFinite(point.value) &&
      point.value > 0 &&
      sourcePoint !== undefined &&
      sourcePoint.value === point.value &&
      pointObservationType(assetId, sourcePoint) === pointObservationType(assetId, point) &&
      validPointSourceUrl(point, inputUrl, history) &&
      (index === 0 || points[index - 1].date < point.date);
  });
}

function cell(value: string): string {
  // Quoting alone does not prevent spreadsheet formula injection.
  const safe = /^\s*[=+\-@]/u.test(value) || /^[\t\r\n]/.test(value) ? "'" + value : value;
  return '"' + safe.replace(/"/g, '""') + '"';
}

/** The line's actual visible observations only; never a quote, fill or estimate. */
export function buildChartCsv(input: ChartCsvInput): { text: string; filename: string } | null {
  if (!canExportChart(input)) return null;
  const { history, points, assetId } = input;
  const rows = [
    ['Дата наблюдения', 'Значение', 'Единица', 'Инструмент', 'Идентификатор ряда', 'Тип наблюдения', 'Источник', 'Обозначение источника', 'Ссылка точки источника', 'Частота'],
    ...points.map(point => [
      point.date,
      String(point.value).replace('.', ','),
      WORLD_ASSET_UNITS[assetId],
      input.assetName,
      history.instrumentId,
      observationTypeLabel(pointObservationType(assetId, point)),
      history.provider,
      history.providerSymbol,
      point.sourceUrl ?? input.sourceUrl,
      'Дневные значения; без заполнения пропусков',
    ]),
  ];
  return {
    text: '\uFEFF' + rows.map(row => row.map(cell).join(';')).join('\r\n') + '\r\n',
    filename: 'market-pulse-' + assetId + '-' + points[0].date + '-' + points[points.length - 1].date + '.csv',
  };
}
