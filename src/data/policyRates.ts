import { supabase } from '@/lib/supabase';

/**
 * Ключевые ставки центробанков из кэша `policy_rates_cache` (BIS WS_CBPOL).
 *
 * Кэш собирает писатель `update-policy-rates`; на фронте ничего не
 * пересчитывается. Это важно именно для ставок: «изменение» здесь — разница
 * в процентных пунктах, а не процент изменения, и посчитать её на клиенте от
 * округлённых значений значило бы показывать одно, а хранить другое.
 */
export interface PolicyRateStep {
  date: string;
  value: number;
}

export interface PolicyRate {
  areaCode: string;
  areaName: string;
  bank: string;
  /** Что именно BIS считает главным инструментом у этого банка. */
  instrument: string;
  ratePct: number;
  /** Дата, с которой действует текущее значение. */
  effectiveDate: string;
  /**
   * `false` — дата взята с начала окна запроса, а не из решения банка: ставка
   * держится дольше, чем BIS отдал по запросу. Такую дату нельзя печатать как
   * «действует с» — только как «не позднее».
   */
  effectiveDateExact: boolean;
  /** Последняя дата наблюдения BIS (может быть позже даты вступления в силу). */
  observedDate: string;
  previousRatePct: number | null;
  /** Изменение в процентных пунктах, не в процентах. */
  changePp: number | null;
  steps: PolicyRateStep[];
  sourceUrl: string;
  sourceLabel: string;
  attribution: string;
  updatedAt: string;
}

/**
 * Порядок строк: сначала те, кто задаёт мировую ставку, затем остальные.
 * Неизвестный код экономики отбрасывается: показывать строку, для которой у
 * нас нет ни банка, ни подписи инструмента, нельзя.
 */
const AREA_ORDER = ['US', 'XM', 'GB', 'JP', 'CN', 'CH'];

interface CacheRow {
  area_code?: unknown;
  area_name?: unknown;
  bank?: unknown;
  instrument?: unknown;
  rate_pct?: unknown;
  effective_date?: unknown;
  effective_date_exact?: unknown;
  observed_date?: unknown;
  previous_rate_pct?: unknown;
  change_pp?: unknown;
  steps?: unknown;
  source_url?: unknown;
  source_label?: unknown;
  attribution?: unknown;
  updated_at?: unknown;
}

function finiteOrNull(value: unknown): number | null {
  const parsed = typeof value === 'string' ? Number(value) : value;
  return typeof parsed === 'number' && Number.isFinite(parsed) ? parsed : null;
}

function stepsOf(value: unknown): PolicyRateStep[] {
  if (!Array.isArray(value)) return [];
  const steps: PolicyRateStep[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') continue;
    const date = String((entry as { date?: unknown }).date ?? '').slice(0, 10);
    const rate = finiteOrNull((entry as { value?: unknown }).value);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || rate === null) continue;
    steps.push({ date, value: rate });
  }
  return steps;
}

export function mapPolicyRateRow(row: CacheRow): PolicyRate | null {
  const areaCode = String(row.area_code ?? '').trim();
  const ratePct = finiteOrNull(row.rate_pct);
  const effectiveDate = String(row.effective_date ?? '').slice(0, 10);
  if (!AREA_ORDER.includes(areaCode) || ratePct === null) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(effectiveDate)) return null;
  const areaName = String(row.area_name ?? '').trim();
  const bank = String(row.bank ?? '').trim();
  if (!areaName || !bank) return null;
  return {
    areaCode,
    areaName,
    bank,
    instrument: String(row.instrument ?? '').trim(),
    ratePct,
    effectiveDate,
    effectiveDateExact: row.effective_date_exact !== false,
    observedDate: String(row.observed_date ?? '').slice(0, 10),
    previousRatePct: finiteOrNull(row.previous_rate_pct),
    changePp: finiteOrNull(row.change_pp),
    steps: stepsOf(row.steps),
    sourceUrl: String(row.source_url ?? '').trim(),
    sourceLabel: String(row.source_label ?? '').trim(),
    attribution: String(row.attribution ?? '').trim(),
    updatedAt: String(row.updated_at ?? '').trim(),
  };
}

export interface PolicyRatesResult {
  rates: PolicyRate[];
  error: string | null;
}

/**
 * Загрузка ставок. Ошибка не прячется: возвращается текстом, а блок показывает
 * её вместо пустой таблицы. Пустая таблица читалась бы как «ставок нет», хотя
 * на самом деле не ответила база.
 */
export async function loadPolicyRates(): Promise<PolicyRatesResult> {
  const { data, error } = await supabase
    .from('policy_rates_cache')
    .select('area_code, area_name, bank, instrument, rate_pct, effective_date, observed_date, previous_rate_pct, change_pp, steps, source_url, source_label, attribution, updated_at');
  if (error) return { rates: [], error: String((error as { message?: string }).message ?? 'Не удалось загрузить ставки') };
  const rows = Array.isArray(data) ? (data as CacheRow[]) : [];
  const rates = rows
    .map(mapPolicyRateRow)
    .filter((rate): rate is PolicyRate => rate !== null)
    .sort((a, b) => AREA_ORDER.indexOf(a.areaCode) - AREA_ORDER.indexOf(b.areaCode));
  return { rates, error: null };
}

/**
 * Ставка в процентах годовых: «3,875 %», «4 %», «−0,75 %».
 *
 * Запятая — десятичный разделитель, как в остальном русском тексте сайта.
 * Нули не добиваются: «4 %» честнее «4,000 %», если источник дал 4.
 */
export function formatPolicyRate(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '—';
  const text = value.toLocaleString('ru-RU', { maximumFractionDigits: 3 });
  return `${text} %`;
}

/** Изменение ставки в процентных пунктах: «+0,125 п.п.», «0 п.п.», «−0,25 п.п.». */
export function formatPolicyChange(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '—';
  const rounded = Math.round(value * 1000) / 1000;
  if (rounded === 0) return '0 п.п.';
  const text = Math.abs(rounded).toLocaleString('ru-RU', { maximumFractionDigits: 3 });
  return `${rounded > 0 ? '+' : '−'}${text} п.п.`;
}
