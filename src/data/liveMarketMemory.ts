import { supabase } from '@/lib/supabase';
import { INSTRUMENT_UNIT_LABELS } from '@/lib/marketUnits';

/**
 * Market Memory v2 — публичный архив исторических рыночных наблюдений.
 *
 * Единственный контракт страницы: четыре представления
 * `market_memory_public_v2` (миграция 20261205190000). Другие источники
 * (включая снятые с публикации прогнозные ряды `market_memory_*_v1`) страница
 * не читает: один контракт вместо набора старых и новых представлений.
 *
 * Правила, которые модуль обеспечивает сам, а не «на доверии»:
 *   * значение наблюдения и расчёт прибыли — разные сущности и разные типы;
 *   * NULL остаётся отсутствующим значением и никогда не становится нулём;
 *   * единица измерения приходит из реестра инструментов и показывается рядом
 *     с числом, поэтому пункты индекса не читаются как USD за унцию;
 *   * некорректный ответ источника — ошибка, а не «пустой архив».
 */

/** Горизонт расчёта доходности, который показывает таблица по умолчанию. */
export const RETURN_LOOKBACKS = [1, 21] as const;
export type ReturnLookback = (typeof RETURN_LOOKBACKS)[number];

/** Дневной ряд без обновлений дольше этого срока показывается как устаревший. */
export const DAILY_STALE_AFTER_DAYS = 10;
export const INTRADAY_STALE_AFTER_DAYS = 2;

export interface MemorySummary {
  observationsTotal: number;
  instrumentsWithHistory: number;
  firstObservationDate: string | null;
  lastObservationDate: string | null;
  latestRetrievedAt: string | null;
  archiveUtcDate: string | null;
  archiveGeneratedAt: string | null;
}

export interface MemoryInstrument {
  instrumentId: string;
  assetKey: string;
  frontendAssetId: string;
  provider: string;
  providerSymbol: string | null;
  displayName: string;
  instrumentType: string;
  currency: string | null;
  unit: string;
  frequency: string;
  isPrimary: boolean;
  observationCount: number;
  firstObservationDate: string | null;
  lastObservationDate: string | null;
  lastObservedAt: string | null;
  earliestFirstRetrievedAt: string | null;
  latestRetrievedAt: string | null;
  notOfficialCloseCount: number;
  revisedObservationCount: number;
  sourceUrl: string | null;
}

/** Одно наблюдение источника. `price` — полученное значение, не расчёт. */
export interface MemoryObservation {
  instrumentId: string;
  assetKey: string;
  frontendAssetId: string;
  provider: string;
  instrumentType: string;
  unit: string;
  currency: string | null;
  observationDate: string;
  observedAt: string | null;
  price: number;
  close: number | null;
  previousPrice: number | null;
  sourceChangePct: number | null;
  observationMethod: string | null;
  /** null = писатель не записал маркер; true = явно «не официальный close». */
  notOfficialClose: boolean | null;
  barClosed: boolean | null;
  sourceUrl: string | null;
  retrievedAt: string | null;
  firstRetrievedAt: string | null;
  revisedValue: number | null;
  revisionSeenAt: string | null;
}

/** Расчётная доходность. Не наблюдение: считается из двух значений ряда. */
export interface MemoryReturn {
  instrumentId: string;
  observationDate: string;
  lookbackObservations: number;
  baseObservationDate: string | null;
  basePrice: number | null;
  price: number;
  returnPct: number | null;
  status: 'computed' | 'insufficient_history';
}

export interface MarketMemoryCatalog {
  summary: MemorySummary | null;
  instruments: MemoryInstrument[];
}

export interface MarketMemorySeries {
  instrumentId: string;
  observations: MemoryObservation[];
  returns: MemoryReturn[];
}

/** Ответ источника не соответствует контракту — это ошибка, а не пустой архив. */
export class MarketMemoryContractError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MarketMemoryContractError';
  }
}

type Row = Record<string, unknown>;

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

function requiredText(row: Row, key: string): string {
  const value = row[key];
  if (typeof value !== 'string' || value.trim() === '') {
    throw new MarketMemoryContractError(`Поле ${key} отсутствует или пустое`);
  }
  return value;
}

function optionalText(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

function requiredCount(value: unknown, key: string): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new MarketMemoryContractError(`Поле ${key} не является неотрицательным числом`);
  }
  return parsed;
}

/** Числовое значение: NULL остаётся NULL, NaN/Infinity и мусор — ошибка контракта. */
function requiredNumber(value: unknown, key: string): number {
  if (value === null || value === undefined || value === '') {
    throw new MarketMemoryContractError(`Поле ${key} пустое`);
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    throw new MarketMemoryContractError(`Поле ${key} не является числом`);
  }
  return parsed;
}

function optionalNumber(value: unknown, key: string): number | null {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    throw new MarketMemoryContractError(`Поле ${key} не является числом`);
  }
  return parsed;
}

function requiredDay(value: unknown, key: string): string {
  const text = requiredText({ [key]: value }, key).slice(0, 10);
  if (!ISO_DAY.test(text)) {
    throw new MarketMemoryContractError(`Поле ${key} не является датой YYYY-MM-DD`);
  }
  return text;
}

function optionalDay(value: unknown, key: string): string | null {
  if (value === null || value === undefined || value === '') return null;
  return requiredDay(value, key);
}

function optionalTimestamp(value: unknown, key: string): string | null {
  const text = optionalText(value);
  if (text === null) return null;
  if (!Number.isFinite(Date.parse(text))) {
    throw new MarketMemoryContractError(`Поле ${key} не является временной меткой`);
  }
  return text;
}

function optionalBool(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null;
}

export function normalizeSummary(row: Row | undefined): MemorySummary {
  if (!row) {
    throw new MarketMemoryContractError('Сводка архива пуста: представление market_memory_summary_v2 не вернуло строку');
  }
  return {
    observationsTotal: requiredCount(row.observations_total, 'observations_total'),
    instrumentsWithHistory: requiredCount(row.instruments_with_history, 'instruments_with_history'),
    firstObservationDate: optionalDay(row.first_observation_date, 'first_observation_date'),
    lastObservationDate: optionalDay(row.last_observation_date, 'last_observation_date'),
    latestRetrievedAt: optionalTimestamp(row.latest_retrieved_at, 'latest_retrieved_at'),
    archiveUtcDate: optionalDay(row.archive_utc_date, 'archive_utc_date'),
    archiveGeneratedAt: optionalTimestamp(row.archive_generated_at, 'archive_generated_at'),
  };
}

export function normalizeInstrument(row: Row): MemoryInstrument {
  return {
    instrumentId: requiredText(row, 'instrument_id'),
    assetKey: requiredText(row, 'asset_key'),
    frontendAssetId: requiredText(row, 'frontend_asset_id'),
    provider: requiredText(row, 'provider'),
    providerSymbol: optionalText(row.provider_symbol),
    displayName: requiredText(row, 'display_name'),
    instrumentType: requiredText(row, 'instrument_type'),
    currency: optionalText(row.currency),
    unit: requiredText(row, 'unit'),
    frequency: requiredText(row, 'frequency'),
    isPrimary: row.is_primary === true,
    observationCount: requiredCount(row.observation_count, 'observation_count'),
    firstObservationDate: optionalDay(row.first_observation_date, 'first_observation_date'),
    lastObservationDate: optionalDay(row.last_observation_date, 'last_observation_date'),
    lastObservedAt: optionalTimestamp(row.last_observed_at, 'last_observed_at'),
    earliestFirstRetrievedAt: optionalTimestamp(row.earliest_first_retrieved_at, 'earliest_first_retrieved_at'),
    latestRetrievedAt: optionalTimestamp(row.latest_retrieved_at, 'latest_retrieved_at'),
    notOfficialCloseCount: requiredCount(row.not_official_close_count, 'not_official_close_count'),
    revisedObservationCount: requiredCount(row.revised_observation_count, 'revised_observation_count'),
    sourceUrl: optionalText(row.source_url),
  };
}

export function normalizeObservation(row: Row): MemoryObservation {
  const price = requiredNumber(row.price, 'price');
  if (price <= 0) {
    throw new MarketMemoryContractError('Наблюдение с неположительной ценой не является наблюдением');
  }
  return {
    instrumentId: requiredText(row, 'instrument_id'),
    assetKey: requiredText(row, 'asset_key'),
    frontendAssetId: requiredText(row, 'frontend_asset_id'),
    provider: requiredText(row, 'provider'),
    instrumentType: requiredText(row, 'instrument_type'),
    unit: requiredText(row, 'unit'),
    currency: optionalText(row.currency),
    observationDate: requiredDay(row.observation_date, 'observation_date'),
    observedAt: optionalTimestamp(row.observed_at, 'observed_at'),
    price,
    close: optionalNumber(row.close, 'close'),
    previousPrice: optionalNumber(row.previous_price, 'previous_price'),
    sourceChangePct: optionalNumber(row.source_change_pct, 'source_change_pct'),
    observationMethod: optionalText(row.observation_method),
    notOfficialClose: optionalBool(row.not_official_close),
    barClosed: optionalBool(row.bar_closed),
    sourceUrl: optionalText(row.source_url),
    retrievedAt: optionalTimestamp(row.retrieved_at, 'retrieved_at'),
    firstRetrievedAt: optionalTimestamp(row.first_retrieved_at, 'first_retrieved_at'),
    revisedValue: optionalNumber(row.revised_value, 'revised_value'),
    revisionSeenAt: optionalTimestamp(row.revision_seen_at, 'revision_seen_at'),
  };
}

export function normalizeReturn(row: Row): MemoryReturn {
  const status = requiredText(row, 'status');
  if (status !== 'computed' && status !== 'insufficient_history') {
    throw new MarketMemoryContractError(`Неизвестный статус расчёта: ${status}`);
  }
  const returnPct = optionalNumber(row.return_pct, 'return_pct');
  // Контракт: расчёт без значения и значение без расчёта невозможны.
  if (status === 'computed' && returnPct === null) {
    throw new MarketMemoryContractError('Расчёт со статусом computed без return_pct');
  }
  if (status === 'insufficient_history' && returnPct !== null) {
    throw new MarketMemoryContractError('Недостаточная история, но return_pct не пуст');
  }
  return {
    instrumentId: requiredText(row, 'instrument_id'),
    observationDate: requiredDay(row.observation_date, 'observation_date'),
    lookbackObservations: requiredCount(row.lookback_observations, 'lookback_observations'),
    baseObservationDate: optionalDay(row.base_observation_date, 'base_observation_date'),
    basePrice: optionalNumber(row.base_price, 'base_price'),
    price: requiredNumber(row.price, 'price'),
    returnPct,
    status,
  };
}

/** Подпись единицы измерения по коду реестра инструментов. */
export function unitLabel(unit: string): string {
  return INSTRUMENT_UNIT_LABELS[unit] ?? unit;
}

/** Читаемая подпись типа инструмента: спот, фьючерс, индекс, FX, ETF, крипто. */
export function instrumentTypeLabel(instrumentType: string): string {
  switch (instrumentType) {
    case 'commodity_spot':
      return 'спот';
    case 'commodity_future':
      return 'фьючерс ближайшего месяца';
    case 'cash_index':
      return 'индекс (наличный)';
    case 'price_index':
      return 'индекс в пунктах';
    case 'fx_reference':
      return 'справочный курс FX';
    case 'crypto_reference':
      return 'крипто-ориентир';
    case 'crypto_spot':
      return 'спот (крипто)';
    case 'ETF':
      return 'ETF (биржевой фонд)';
    default:
      return instrumentType;
  }
}

export interface InstrumentFreshness {
  /** Сколько полных дней прошло с последнего наблюдения; null — наблюдений нет. */
  daysSinceLastObservation: number | null;
  stale: boolean;
  thresholdDays: number;
}

/**
 * Устаревание ряда — отдельное состояние, а не ошибка архива: наблюдения
 * остаются настоящими, просто источник давно не давал новых.
 */
export function instrumentFreshness(instrument: MemoryInstrument, now = new Date()): InstrumentFreshness {
  const thresholdDays = instrument.frequency === 'intraday_snapshot'
    ? INTRADAY_STALE_AFTER_DAYS
    : DAILY_STALE_AFTER_DAYS;
  if (!instrument.lastObservationDate) {
    return { daysSinceLastObservation: null, stale: false, thresholdDays };
  }
  const last = Date.parse(`${instrument.lastObservationDate}T00:00:00Z`);
  if (!Number.isFinite(last)) {
    return { daysSinceLastObservation: null, stale: false, thresholdDays };
  }
  const days = Math.floor((now.getTime() - last) / 86_400_000);
  return { daysSinceLastObservation: Math.max(0, days), stale: days > thresholdDays, thresholdDays };
}

/**
 * Почему доходность не показывается: недостаточно наблюдений в этом ряду.
 * Возвращает null, когда расчёт возможен хотя бы для одного наблюдения.
 */
export function insufficientHistoryReason(series: MarketMemorySeries, lookback: ReturnLookback): string | null {
  const rows = series.returns.filter((row) => row.lookbackObservations === lookback);
  if (rows.some((row) => row.status === 'computed')) return null;
  if (series.observations.length === 0) return 'В этом ряду нет ни одного завершённого наблюдения.';
  return `Для расчёта за ${lookback} ${pluralObservations(lookback)} нужно минимум ${lookback + 1} ${pluralObservations(lookback + 1)}; в ряду ${series.observations.length}.`;
}

export function pluralObservations(count: number): string {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return 'наблюдение';
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return 'наблюдения';
  return 'наблюдений';
}

/** Доходность за горизонт для конкретной даты наблюдения. */
export function returnFor(series: MarketMemorySeries, observationDate: string, lookback: ReturnLookback): MemoryReturn | null {
  return series.returns.find((row) => row.observationDate === observationDate && row.lookbackObservations === lookback) ?? null;
}

const SUMMARY_COLUMNS = 'observations_total, instruments_with_history, first_observation_date, last_observation_date, latest_retrieved_at, archive_utc_date, archive_generated_at';
const INSTRUMENT_COLUMNS = [
  'instrument_id', 'asset_key', 'frontend_asset_id', 'provider', 'provider_symbol', 'display_name',
  'instrument_type', 'currency', 'unit', 'frequency', 'is_primary', 'observation_count',
  'first_observation_date', 'last_observation_date', 'last_observed_at', 'earliest_first_retrieved_at',
  'latest_retrieved_at', 'not_official_close_count', 'revised_observation_count', 'source_url',
].join(', ');
const OBSERVATION_COLUMNS = [
  'instrument_id', 'asset_key', 'frontend_asset_id', 'provider', 'instrument_type', 'unit', 'currency',
  'observation_date', 'observed_at', 'price', 'close', 'previous_price', 'source_change_pct',
  'observation_method', 'not_official_close', 'bar_closed', 'source_url', 'retrieved_at',
  'first_retrieved_at', 'revised_value', 'revision_seen_at',
].join(', ');
const RETURN_COLUMNS = [
  'instrument_id', 'observation_date', 'lookback_observations', 'base_observation_date', 'base_price',
  'price', 'return_pct', 'status',
].join(', ');

export const OBSERVATION_ROW_LIMIT = 120;

function unwrap(result: { data: unknown; error: { message: string } | null }, source: string): Row[] {
  if (result.error) {
    throw new Error(`${source}: ${result.error.message}`);
  }
  if (!Array.isArray(result.data)) {
    throw new MarketMemoryContractError(`${source}: ответ не является списком строк`);
  }
  return result.data as Row[];
}

/** Каталог архива: сводка и список инструментов с историей. */
export async function fetchMarketMemoryCatalog(): Promise<MarketMemoryCatalog> {
  const [summaryResult, instrumentsResult] = await Promise.all([
    supabase.from('market_memory_summary_v2').select(SUMMARY_COLUMNS).limit(1),
    supabase
      .from('market_memory_instruments_v2')
      .select(INSTRUMENT_COLUMNS)
      .order('asset_key', { ascending: true })
      .order('is_primary', { ascending: false })
      .order('instrument_id', { ascending: true })
      .limit(40),
  ]);

  return {
    summary: normalizeSummary(unwrap(summaryResult, 'market_memory_summary_v2')[0]),
    instruments: unwrap(instrumentsResult, 'market_memory_instruments_v2').map(normalizeInstrument),
  };
}

/** Наблюдения и расчёты одного инструмента. Ряды разных инструментов не смешиваются. */
export async function fetchMarketMemorySeries(instrumentId: string): Promise<MarketMemorySeries> {
  const [observationsResult, returnsResult] = await Promise.all([
    supabase
      .from('market_memory_observations_v2')
      .select(OBSERVATION_COLUMNS)
      .eq('instrument_id', instrumentId)
      .order('observation_date', { ascending: false })
      .limit(OBSERVATION_ROW_LIMIT),
    supabase
      .from('market_memory_returns_v2')
      .select(RETURN_COLUMNS)
      .eq('instrument_id', instrumentId)
      .in('lookback_observations', [...RETURN_LOOKBACKS])
      .order('observation_date', { ascending: false })
      .order('lookback_observations', { ascending: true })
      .limit(OBSERVATION_ROW_LIMIT * RETURN_LOOKBACKS.length),
  ]);

  const observations = unwrap(observationsResult, 'market_memory_observations_v2').map(normalizeObservation);
  const returns = unwrap(returnsResult, 'market_memory_returns_v2').map(normalizeReturn);

  // Защита от склейки рядов: посторонние instrument_id считаются нарушением контракта.
  const foreign = observations.find((row) => row.instrumentId !== instrumentId)
    ?? returns.find((row) => row.instrumentId !== instrumentId);
  if (foreign) {
    throw new MarketMemoryContractError(`В ответе ряда ${instrumentId} попался другой инструмент: ${foreign.instrumentId}`);
  }

  return { instrumentId, observations, returns };
}
