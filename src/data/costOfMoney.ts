/**
 * «Стоимость денег» — данные кривой доходности Казначейства США.
 *
 * Числа собирает серверная функция Vercel (api/cost-of-money.js): она читает
 * первоисточник, проверяет дату наблюдения и считает изменения в базисных
 * пунктах. Браузер получает готовый снимок и ничего не досчитывает, кроме
 * форматирования: расхождение «на сервере одно, на экране другое» исключено.
 */

export type TreasuryTenorId =
  | '1M' | '1.5M' | '2M' | '3M' | '4M' | '6M' | '1Y' | '2Y' | '3Y' | '5Y' | '7Y' | '10Y' | '20Y' | '30Y';

export interface TreasuryTenor {
  id: TreasuryTenorId;
  label: string;
  short: string;
  /** Срок в месяцах: по нему точки кривой стоят на логарифмической оси. */
  months: number;
  /** Доходность последнего наблюдения, % годовых. */
  rate: number | null;
  previousRate: number | null;
  /** Изменение к предыдущему наблюдению издателя, базисные пункты. */
  deltaBp: number | null;
}

export interface TreasurySpread {
  id: string;
  label: string;
  long: TreasuryTenorId;
  short: TreasuryTenorId;
  valueBp: number;
  previousValueBp: number;
  deltaBp: number;
  /** Отрицательный спред: факт арифметики, не прогноз. */
  inverted: boolean;
}

export interface TreasurySnapshot {
  asOf: string;
  publishedAt: string | null;
  previousDate: string;
  previousPublishedAt: string | null;
  ageDays: number;
  headline: { tenor: '10Y'; rate: number; previousRate: number; deltaBp: number };
  tenors: TreasuryTenor[];
  spreads: TreasurySpread[];
  history: {
    tenor: '10Y';
    points: Array<{ date: string; value: number }>;
    firstDate: string | null;
    lastDate: string | null;
    min: number | null;
    max: number | null;
  };
}

export interface CostOfMoneySource {
  provider: string;
  dataset: string;
  attribution: string;
  datasetUrl: string;
  licenceUrl: string;
  lawUrl: string;
  apiUrls: string[];
  basis: string;
}

export interface CostOfMoney {
  generatedAt: string;
  elapsed_ms: number;
  treasury: TreasurySnapshot | null;
  source: CostOfMoneySource | null;
  errors: string[];
  notes: string[];
}

const EMPTY: CostOfMoney = { generatedAt: '', elapsed_ms: 0, treasury: null, source: null, errors: [], notes: [] };

function finiteOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** Снимок приводится к типу по одному правилу: чего нет или что не число — того нет (null), а не ноль. */
function normaliseSnapshot(raw: Record<string, unknown>): TreasurySnapshot | null {
  const tenors = Array.isArray(raw.tenors) ? raw.tenors.filter((row): row is Record<string, unknown> => Boolean(row) && typeof row === 'object') : [];
  const spreads = Array.isArray(raw.spreads) ? raw.spreads.filter((row): row is Record<string, unknown> => Boolean(row) && typeof row === 'object') : [];
  const headline = raw.headline && typeof raw.headline === 'object' ? (raw.headline as Record<string, unknown>) : null;
  const historyRaw = raw.history && typeof raw.history === 'object' ? (raw.history as Record<string, unknown>) : null;
  const historyPoints = historyRaw && Array.isArray(historyRaw.points)
    ? historyRaw.points
        .filter((row): row is Record<string, unknown> => Boolean(row) && typeof row === 'object')
        .map((row) => ({ date: String(row.date ?? ''), value: finiteOrNull(row.value) }))
        .filter((row): row is { date: string; value: number } => /^\d{4}-\d{2}-\d{2}$/.test(row.date) && row.value !== null)
    : [];
  const headlineRate = finiteOrNull(headline?.rate);
  if (typeof raw.asOf !== 'string' || typeof raw.previousDate !== 'string' || headlineRate === null || tenors.length < 8 || !spreads.length) {
    return null;
  }
  return {
    asOf: raw.asOf,
    publishedAt: typeof raw.publishedAt === 'string' ? raw.publishedAt : null,
    previousDate: raw.previousDate,
    previousPublishedAt: typeof raw.previousPublishedAt === 'string' ? raw.previousPublishedAt : null,
    ageDays: finiteOrNull(raw.ageDays) ?? 0,
    headline: {
      tenor: '10Y',
      rate: headlineRate,
      previousRate: finiteOrNull(headline?.previousRate) ?? headlineRate,
      deltaBp: finiteOrNull(headline?.deltaBp) ?? 0,
    },
    tenors: tenors.map((row) => ({
      id: String(row.id ?? '') as TreasuryTenorId,
      label: String(row.label ?? ''),
      short: String(row.short ?? ''),
      months: finiteOrNull(row.months) ?? 0,
      rate: finiteOrNull(row.rate),
      previousRate: finiteOrNull(row.previousRate),
      deltaBp: finiteOrNull(row.deltaBp),
    })),
    spreads: spreads.map((row) => ({
      id: String(row.id ?? ''),
      label: String(row.label ?? ''),
      long: String(row.long ?? '') as TreasuryTenorId,
      short: String(row.short ?? '') as TreasuryTenorId,
      valueBp: finiteOrNull(row.valueBp) ?? 0,
      previousValueBp: finiteOrNull(row.previousValueBp) ?? 0,
      deltaBp: finiteOrNull(row.deltaBp) ?? 0,
      inverted: Boolean(row.inverted),
    })),
    history: {
      tenor: '10Y',
      points: historyPoints,
      firstDate: typeof historyRaw?.firstDate === 'string' ? historyRaw.firstDate : null,
      lastDate: typeof historyRaw?.lastDate === 'string' ? historyRaw.lastDate : null,
      min: finiteOrNull(historyRaw?.min),
      max: finiteOrNull(historyRaw?.max),
    },
  };
}

export async function fetchCostOfMoney(): Promise<CostOfMoney> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 15_000);
  try {
    const response = await fetch('/api/cost-of-money', {
      signal: controller.signal,
      headers: { accept: 'application/json' },
      cache: 'no-store',
    });
    const payload = (await response.json().catch(() => null)) as (Record<string, unknown> & { errors?: unknown }) | null;
    if (!response.ok || !payload) {
      const message = payload && Array.isArray(payload.errors) && payload.errors.length
        ? String(payload.errors[0])
        : `HTTP ${response.status}`;
      throw new Error(message);
    }
    const source = payload.source && typeof payload.source === 'object' ? (payload.source as CostOfMoneySource) : null;
    const treasury = payload.treasury && typeof payload.treasury === 'object'
      ? normaliseSnapshot(payload.treasury as Record<string, unknown>)
      : null;
    if (!treasury) throw new Error('снимок кривой пуст: издатель не дал наблюдение, которое можно показать');
    return {
      generatedAt: typeof payload.generatedAt === 'string' ? payload.generatedAt : '',
      elapsed_ms: finiteOrNull(payload.elapsed_ms) ?? 0,
      treasury,
      source,
      errors: [],
      notes: Array.isArray(payload.notes) ? payload.notes.map(String) : [],
    };
  } catch (error) {
    console.error('Не удалось загрузить блок «Стоимость денег»:', error);
    return { ...EMPTY, errors: [error instanceof Error ? error.message : String(error)] };
  } finally {
    window.clearTimeout(timer);
  }
}
