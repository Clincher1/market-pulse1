/**
 * Золото в рублях за грамм — расчёт сайта, а не котировка.
 *
 * Биржевая рублёвая цена золота с сайта убрана (12.2026): биржа не разрешает
 * использовать свою информацию вне платного продукта. Но «сколько стоит
 * грамм» — вопрос, с которым читатель приходит на страницу России, и на него
 * можно ответить арифметикой из двух разрешённых рядов: мирового спота в
 * долларах за тройскую унцию и официального курса доллара Банка России.
 *
 * Правила те же, что у «реальной ставки» в spreads.ts: только опубликованные
 * числа, формула напечатана рядом, даты обоих слагаемых названы. Если дат или
 * чисел нет — строки нет. Если даты не совпали — это сказано прямо, а не
 * спрятано: сайт не подгоняет наблюдения друг под друга.
 */

/** Граммов в тройской унции (31,1034768 г — фиксированная величина, не курс). */
export const GRAMS_PER_TROY_OUNCE = 31.1034768;

export interface DatedValue {
  value: number;
  /** Дата наблюдения в ISO (YYYY-MM-DD, UTC). */
  date: string;
  /** Время источника, если используется последняя котировка. */
  asOf?: string;
}

export interface GoldRubFact {
  /** Рублей за один грамм. */
  rubPerGram: number;
  /** «10 212,50 ₽/г» */
  valueLabel: string;
  /** «3 809,59 $/унц. ÷ 31,1035 г/унц. × 83,3782 ₽/$» */
  formula: string;
  /** Откуда взято каждое число и на какую дату. */
  basis: string;
  /** Совпала ли дата наблюдения золота с датой курса. */
  sameDate: boolean;
}

export interface GoldRubInput {
  /** Датированная цена золота в долларах за тройскую унцию. */
  gold: DatedValue | null;
  /** Кто опубликовал цену золота (подпись плитки мирового блока), если известен. */
  goldSource?: string | null;
  /** Официальный курс доллара: рублей за 1 $. */
  usdRub: number | null | undefined;
  /** Дата, на которую установлен курс (YYYY-MM-DD). */
  usdRubDate: string | null | undefined;
}

const NBSP = '\u00A0';

function isIsoDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}

function fmt(value: number, digits: number): string {
  return new Intl.NumberFormat('ru-RU', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(value);
}

/** «2026-12-05» → «05.12.2026». */
export function ruDate(isoDate: string): string {
  return isoDate.split('-').reverse().join('.');
}

/**
 * Точка дневного ряда золота из строки кэша мирового блока (`sparkline` и
 * `sparkDates` — пары «закрытие — дата»). Предпочитается закрытие на ту же
 * дату, что и курс; если его нет — последнее закрытие, а расхождение дат
 * caller показывает явно. Бездатый или битый ряд не даёт ничего.
 */
export function pickGoldObservation(
  asset: { sparkline?: number[] | null; sparkDates?: string[] | null } | null | undefined,
  rateDate: string | null | undefined,
): DatedValue | null {
  const values = asset?.sparkline;
  const dates = asset?.sparkDates;
  if (!Array.isArray(values) || !Array.isArray(dates) || values.length === 0 || dates.length !== values.length) return null;
  if (!values.every((value) => Number.isFinite(value) && value > 0)) return null;
  if (!dates.every(isIsoDate)) return null;
  if (isIsoDate(rateDate)) {
    const sameDay = dates.lastIndexOf(rateDate);
    if (sameDay >= 0) return { value: values[sameDay], date: dates[sameDay] };
  }
  return { value: values[values.length - 1], date: dates[dates.length - 1] };
}

/** Последняя цена из той же плитки золота; время берём у источника, не из кэша. */
export function pickCurrentGoldQuote(
  asset: { price?: string | null; asOf?: string | null; sourceLabel?: string | null } | null | undefined,
): DatedValue | null {
  if (!asset?.sourceLabel?.trim() || typeof asset.price !== 'string' || typeof asset.asOf !== 'string') return null;
  const text = asset.price.trim();
  // Формат цены писателя: $3,657.88. Не принимаем произвольный текст как число.
  if (!/^\$?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/.test(text)) return null;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(asset.asOf) || !isIsoDate(asset.asOf.slice(0, 10))) return null;
  const time = Date.parse(asset.asOf);
  const value = Number(text.replace(/[$,]/g, ''));
  if (!Number.isFinite(time) || !Number.isFinite(value) || value <= 0) return null;
  const asOf = new Date(time).toISOString();
  return { value, date: asOf.slice(0, 10), asOf };
}

/** Из двух опубликованных чисел — рублей за грамм; без любого слагаемого — null. */
export function buildGoldRub(input: GoldRubInput): GoldRubFact | null {
  const { gold, usdRub, usdRubDate } = input;
  if (!gold || !Number.isFinite(gold.value) || gold.value <= 0 || !isIsoDate(gold.date)) return null;
  if (typeof usdRub !== 'number' || !Number.isFinite(usdRub) || usdRub <= 0) return null;
  if (!isIsoDate(usdRubDate)) return null;
  const rubPerGram = (gold.value / GRAMS_PER_TROY_OUNCE) * usdRub;
  if (!Number.isFinite(rubPerGram) || rubPerGram <= 0) return null;

  // Время провайдера может означать расчёт/кэш, не время сделки.
  const stamp = gold.asOf && Number.isFinite(Date.parse(gold.asOf))
    ? new Date(gold.asOf).toISOString().replace('T', ' ').slice(0, 16) + ' UTC'
    : `${ruDate(gold.date)} (дневное наблюдение, не официальный close)`;
  const sourceNote = input.goldSource?.trim() ? `, ${input.goldSource.trim()}` : '';
  const goldLabel = `цена источника на ${stamp}${sourceNote}`;
  const sameDate = gold.date === usdRubDate;
  return {
    rubPerGram,
    valueLabel: `${fmt(rubPerGram, 2)}${NBSP}₽/г`,
    formula: `${fmt(gold.value, 2)}${NBSP}$/унц. ÷ ${fmt(GRAMS_PER_TROY_OUNCE, 4)} г/унц. × ${fmt(usdRub, 4)}${NBSP}₽/$`,
    basis: sameDate
      ? `золото — ${goldLabel}; курс — официальный курс Банка России на ${ruDate(usdRubDate)}`
      : `золото — ${goldLabel}; курс — официальный курс Банка России на ${ruDate(usdRubDate)}. Даты не совпадают: сайт не подгоняет наблюдения друг под друга`,
    sameDate,
  };
}
