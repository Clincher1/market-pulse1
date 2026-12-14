import snapshot from '../../../data/snapshot.json' with { type: 'json' };

const SITE_URL = 'https://market-pulse1-eta.vercel.app/';
const MAX_AGE_MS = 72 * 60 * 60 * 1000;
// EIA publishes the spot series with a delay; the monitoring budget is 10 days.
const EIA_BRENT_MAX_AGE_MS = 10 * 24 * 60 * 60 * 1000;
const dayFormatter = new Intl.DateTimeFormat('ru-RU', {
  day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC',
});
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

function figureLines(data, now, exportedAt) {
  const figures = [
    { ticker: 'RBRTE.D', label: 'Brent, спот (EIA)', maxAgeMs: EIA_BRENT_MAX_AGE_MS },
    { ticker: 'XAU', label: 'Золото XAU/USD', maxAgeMs: MAX_AGE_MS },
  ];
  const items = Array.isArray(data?.items) ? data.items : [];
  const blocks = [];
  for (const { ticker, label, maxAgeMs } of figures) {
    const item = items.find(candidate => candidate?.ticker === ticker);
    if (!item || typeof item.value !== 'string' || !item.value.trim()) continue;
    const observed = parseObservedAt(item.observedAt);
    const value = Number(item.value);
    if (!observed || !Number.isFinite(value) || value <= 0 ||
        observed.date.getTime() > now.getTime() || observed.date.getTime() > exportedAt.getTime() ||
        now.getTime() - observed.date.getTime() > maxAgeMs) continue;
    const formatted = numberFormatter.format(value);
    const sourceName = String(item.source?.name ?? '').toLowerCase();
    if (ticker === 'RBRTE.D') {
      if (sourceName !== 'u.s. eia' || !observed.dateOnly || item.unit !== 'USD за баррель') continue;
      blocks.push([
        `<b>${label}</b>`,
        `<b>${formatted} USD / баррель</b>`,
        `Наблюдение: ${dayFormatter.format(observed.date)}`,
        '<a href="https://www.eia.gov/dnav/pet/hist/RBRTED.htm">Source: U.S. Energy Information Administration</a>',
        'Публикация EIA выходит с задержкой.',
      ].join('\n'));
    } else {
      if (observed.dateOnly || item.unit !== 'USD за тройскую унцию') continue;
      const goldprice = sourceName === 'goldprice.dev';
      if (!goldprice && sourceName !== 'gold-api.com') continue;
      const sourceLine = goldprice
        ? '<a href="https://goldprice.dev/">GoldPrice.dev</a> · задержка 15 минут'
        : '<a href="https://gold-api.com/">gold-api.com</a>';
      blocks.push([
        `<b>${label}</b>`,
        `<b>${formatted} USD / тр. унцию</b>`,
        `${goldprice ? 'Время расчёта источника' : 'Время котировки'}: ${timeFormatter.format(observed.date)} МСК`,
        sourceLine,
      ].join('\n'));
    }
  }
  return blocks;
}

/** HTML is limited to static labels and allowlisted URLs; no upstream text is embedded. */
export function dailyPostText(now = new Date(), data = snapshot) {
  const exported = exportedDate(data, now);
  const blocks = exported ? figureLines(data, now, exported) : [];
  return [
    '<b>📊 Market Pulse · срез рынков</b>',
    ...(blocks.length ? [`Снимок выгружен: ${timeFormatter.format(exported)} МСК`, ...blocks]
      : ['Подходящие данные из снимка сейчас недоступны.']),
    `<a href="${SITE_URL}">Открыть Market Pulse →</a>`,
    'Не является инвестиционной рекомендацией.',
  ].join('\n\n');
}
