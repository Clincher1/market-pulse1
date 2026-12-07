/**
 * Подпись к цене: на какой момент она верна.
 *
 * В кэше активов два разных времени, и путать их нельзя:
 *   as_of      — что сказал источник: дата закрытия у дневных рядов
 *                или момент котировки у внутридневных;
 *   updated_at — когда писатель цен сходил за данными.
 *
 * У спота Brent (EIA) источник отдаёт день наблюдения, публикуя его
 * с отставанием около недели, поэтому в кэше лежит дата прошлой недели.
 * Золото сохраняется как последнее
 * наблюдение gold-api.com с временем price_timestamp, а не как официальный close.
 */

// Locale/time-zone options are fixed. Reuse the native ICU formatters across
// ticker, tiles and favorites instead of rebuilding them on every render.
let clockFormatter: Intl.DateTimeFormat | undefined;
let observationDayFormatter: Intl.DateTimeFormat | undefined;
let moscowDayFormatter: Intl.DateTimeFormat | undefined;

/** Время по Москве: «12:02». Пустая строка, если времени нет. */
export function moscowClock(value?: string | null): string {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return (clockFormatter ??= new Intl.DateTimeFormat('ru-RU', {
    timeZone: 'Europe/Moscow',
    hour: '2-digit',
    minute: '2-digit',
  })).format(date);
}

/**
 * «за 29 окт.» для даты наблюдения, «на 08:45 МСК» для момента котировки.
 * Пустая строка — если сказать нечего (тогда плитка покажет только время
 * записи в кэш и не будет утверждать ничего о дате цены).
 *
 * Полночь в UTC считается датой, а не временем: Postgres хранит «2026-10-29»
 * в timestamptz как 2026-10-29T00:00:00+00, и без этого правила закрытие
 * показывалось бы как котировка в 03:00 по Москве.
 */
export function observationLabel(asOf?: string | null): string {
  if (!asOf) return '';
  const iso = asOf.trim();
  if (!iso) return '';
  const dateOnly =
    /^\d{4}-\d{2}-\d{2}$/.test(iso) ||
    /^\d{4}-\d{2}-\d{2}[T ]00:00(:00(\.0+)?)?(Z|[+-]00(:?00)?)$/.test(iso);
  if (dateOnly) {
    const day = new Date(`${iso.slice(0, 10)}T00:00:00Z`);
    if (Number.isNaN(day.getTime())) return '';
    return `за ${(observationDayFormatter ??= new Intl.DateTimeFormat('ru-RU', {
      day: 'numeric',
      month: 'short',
      timeZone: 'Europe/Moscow',
    })).format(day)}`;
  }
  const clock = moscowClock(iso);
  return clock ? `на ${clock} МСК` : '';
}

const DAY_MS = 86_400_000;

/** GoldPrice.dev XAU/USD spot session in New York time. Holidays are not modeled. */
export function isGoldSpotMarketClosed(now = new Date()): boolean | null {
  if (!Number.isFinite(now.getTime())) return null;
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York', weekday: 'short', hour: '2-digit',
      minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(now);
    const part = (type: string) => parts.find((item) => item.type === type)?.value ?? '';
    const weekday = part('weekday');
    const hour = Number(part('hour'));
    const minute = Number(part('minute'));
    if (!['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].includes(weekday) ||
        !Number.isInteger(hour) || hour < 0 || hour > 23 ||
        !Number.isInteger(minute) || minute < 0 || minute > 59) return null;
    const minutes = hour * 60 + minute;
    if (weekday === 'Sat') return true;
    if (weekday === 'Sun') return minutes < 18 * 60;
    if (weekday === 'Fri') return minutes >= 17 * 60;
    return minutes >= 17 * 60 && minutes < 18 * 60;
  } catch {
    return null;
  }
}

function moscowDateKey(value: Date): string | null {
  if (Number.isNaN(value.getTime())) return null;
  const parts = (moscowDayFormatter ??= new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Moscow',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })).formatToParts(value);
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? '';
  const year = part('year');
  const month = part('month');
  const day = part('day');
  return /^\d{4}$/.test(year) && /^\d{2}$/.test(month) && /^\d{2}$/.test(day)
    ? `${year}-${month}-${day}`
    : null;
}

/** Calendar-date lag in Moscow time; this does not claim a trading-session delay. */
export function observationLagDays(asOf?: string | null, now = new Date()): number | null {
  if (!asOf?.trim()) return null;
  const observation = new Date(asOf.trim());
  const observationKey = moscowDateKey(observation);
  const todayKey = moscowDateKey(now);
  if (!observationKey || !todayKey) return null;
  const observationMs = Date.parse(`${observationKey}T00:00:00Z`);
  const todayMs = Date.parse(`${todayKey}T00:00:00Z`);
  if (!Number.isFinite(observationMs) || !Number.isFinite(todayMs)) return null;
  return Math.max(0, Math.round((todayMs - observationMs) / DAY_MS));
}

function calendarDaysWord(days: number): string {
  const mod10 = days % 10;
  const mod100 = days % 100;
  if (mod10 === 1 && mod100 !== 11) return 'календарный день';
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return 'календарных дня';
  return 'календарных дней';
}

/** Explicit calendar lag for daily series; an unknown date stays unlabelled. */
export function observationLagLabel(asOf?: string | null, now = new Date()): string {
  const days = observationLagDays(asOf, now);
  if (days === null) return '';
  if (days === 0) return 'сегодня по календарю источника';
  return `отстаёт от сегодняшней даты на ${days} ${calendarDaysWord(days)}`;
}

/** True when an intraday quote timestamp cannot be trusted as an observation time. */
export function quoteTimestampUnverified(asOf?: string | null, now = new Date()): boolean {
  if (!asOf?.trim()) return true;
  const iso = asOf.trim();
  // Date-only values (including Postgres midnight-UTC date encodings) do not
  // prove an intraday observation time for assets with a quote-age budget.
  const dateOnly =
    /^\d{4}-\d{2}-\d{2}$/.test(iso) ||
    /^\d{4}-\d{2}-\d{2}[T ]00:00(:00(\.0+)?)?(Z|[+-]00(:?00)?)$/.test(iso);
  if (dateOnly) return true;
  const observedAt = Date.parse(iso);
  const nowMs = now.getTime();
  return !Number.isFinite(observedAt) || !Number.isFinite(nowMs) || observedAt > nowMs;
}

/** Presentation tone derived only from the existing observation-date labels. */
export type FreshnessTone = 'live' | 'closed' | 'stale';

export function freshnessTone(
  asOf?: string | null,
  now = new Date(),
  maxQuoteAgeMinutes?: number,
  marketClosed = false,
): FreshnessTone {
  const label = observationLabel(asOf);
  // Date-only observations (daily closes and official rates) are judged by
  // their source calendar day, not by an invented intraday timestamp.
  if (label.startsWith('за ')) {
    const lag = observationLagLabel(asOf, now);
    return lag.startsWith('отстаёт') ? 'stale' : 'closed';
  }

  // Intraday quotes need an instrument-specific age budget. A timestamp from
  // earlier today is not automatically live: Gold can be many hours old while
  // still sharing today's Moscow calendar date.
  if (maxQuoteAgeMinutes !== undefined) {
    if (!asOf?.trim() || !Number.isFinite(maxQuoteAgeMinutes) || maxQuoteAgeMinutes <= 0) {
      return 'closed';
    }
    if (quoteTimestampUnverified(asOf, now)) return 'closed';
    // Keep a verified last quote distinct from stale data during scheduled closure.
    if (marketClosed) return 'closed';
    const ageMs = now.getTime() - Date.parse(asOf.trim());
    return ageMs > maxQuoteAgeMinutes * 60_000 ? 'stale' : 'live';
  }

  const lag = observationLagLabel(asOf, now);
  if (lag.startsWith('отстаёт')) return 'stale';
  return label.startsWith('на ') ? 'live' : 'closed';
}
