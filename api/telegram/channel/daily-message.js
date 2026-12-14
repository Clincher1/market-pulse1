import snapshot from '../../../data/snapshot.json' with { type: 'json' };

const SITE_URL = 'https://market-pulse1-eta.vercel.app/';
// A daily post must not present an hours-old quote as fresh. This display
// threshold is separate from provider uptime and market-closure monitoring.
const GOLD_MAX_AGE_MS = 2 * 60 * 60 * 1000;
const timeFormatter = new Intl.DateTimeFormat('ru-RU', {
  day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
  timeZone: 'Europe/Moscow',
});
const numberFormatter = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// Never turn a date-only publication into an invented quote time. Reject invalid
// calendar dates and ambiguous timestamps instead of normalizing them silently.
function parseObservedAt(raw) {
  if (typeof raw !== 'string') return null;
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(raw);
  if (!dateOnly && !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(raw)) return null;
  const date = new Date(dateOnly ? `${raw}T00:00:00Z` : raw);
  if (!Number.isFinite(date.getTime())) return null;
  // Validate the calendar part even when an explicit offset is present.
  const calendar = new Date(`${raw.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(calendar.getTime()) || calendar.toISOString().slice(0, 10) !== raw.slice(0, 10)) return null;
  return { date, dateOnly };
}

function exportedDate(data, now) {
  const parsed = parseObservedAt(data?.exportedAt);
  return parsed && !parsed.dateOnly && parsed.date.getTime() <= now.getTime() ? parsed.date : null;
}

function goldBlock(data, now, exportedAt) {
  const item = Array.isArray(data?.items) ? data.items.find(candidate => candidate?.ticker === 'XAU') : null;
  const observed = parseObservedAt(item?.observedAt);
  const value = typeof item?.value === 'string' && item.value.trim() ? Number(item.value) : NaN;
  const sourceName = String(item?.source?.name ?? '').toLowerCase();
  const goldprice = sourceName === 'goldprice.dev';
  if (!exportedAt || !observed || observed.dateOnly || !Number.isFinite(value) || value <= 0 ||
      observed.date.getTime() > now.getTime() || observed.date.getTime() > exportedAt.getTime() ||
      now.getTime() - observed.date.getTime() > GOLD_MAX_AGE_MS ||
      item.unit !== 'USD за тройскую унцию' || (!goldprice && sourceName !== 'gold-api.com')) {
    return '<b>Золото XAU/USD</b>\nСвежая котировка недоступна.';
  }
  const sourceLine = goldprice
    ? '<a href="https://goldprice.dev/">GoldPrice.dev</a> · задержка 15 минут'
    : '<a href="https://gold-api.com/">gold-api.com</a>';
  return [
    '<b>Золото XAU/USD</b>',
    `<b>${numberFormatter.format(value)} USD / тр. унцию</b>`,
    `${goldprice ? 'Время расчёта источника' : 'Время котировки'}: ${timeFormatter.format(observed.date)} МСК`,
    sourceLine,
  ].join('\n');
}

/** HTML is limited to static labels and allowlisted URLs; no upstream text is embedded. */
export function dailyPostText(now = new Date(), data = snapshot) {
  const exported = exportedDate(data, now);
  return [
    '<b>📊 Market Pulse · срез рынков</b>',
    exported ? `Снимок выгружен: ${timeFormatter.format(exported)} МСК` : 'Время снимка не подтверждено.',
    [
      '<b>Brent</b>',
      'Текущая котировка недоступна. Дневные данные EIA публикуются с задержкой; прошлую цену не выдаём за сегодняшнюю.',
      '<a href="https://www.eia.gov/dnav/pet/hist/RBRTED.htm">Source: U.S. Energy Information Administration</a>',
    ].join('\n'),
    goldBlock(data, now, exported),
    `<a href="${SITE_URL}">Открыть Market Pulse →</a>`,
    'Не является инвестиционной рекомендацией.',
  ].join('\n\n');
}
