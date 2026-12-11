import snapshot from '../../../data/snapshot.json' with { type: 'json' };

const SITE_URL = 'https://market-pulse1-eta.vercel.app/';
const DISCLAIMER = 'Не является инвестиционной рекомендацией';
const MAX_AGE_MS = 72 * 60 * 60 * 1000;
// Спот Brent U.S. EIA публикуется с отставанием около недели (фьючерс BZ=F от
// Yahoo выбыл 12.2026): его бюджет тот же, что в контракте ряда, — 10 суток.
const EIA_BRENT_MAX_AGE_MS = 10 * 24 * 60 * 60 * 1000;

function figureLines(now = new Date()) {
  const figures = [
    { ticker: 'RBRTE.D', label: 'Brent, спот (EIA)', unit: 'USD/барр.', maxAgeMs: EIA_BRENT_MAX_AGE_MS },
    { ticker: 'XAU', label: 'Золото XAU/USD', unit: 'USD/тр. унцию', maxAgeMs: MAX_AGE_MS },
  ];
  const items = Array.isArray(snapshot?.items) ? snapshot.items : [];
  const lines = [];
  for (const { ticker, label: name, unit, maxAgeMs } of figures) {
    const item = items.find((candidate) => candidate?.ticker === ticker);
    if (!item || typeof item.value !== 'string' || !item.observedAt) continue;
    const observedAt = new Date(item.observedAt.length === 10
      ? `${item.observedAt}T12:00:00Z`
      : item.observedAt);
    if (Number.isNaN(observedAt.getTime()) || now.getTime() - observedAt.getTime() > maxAgeMs) continue;
    const value = Number(item.value);
    if (!Number.isFinite(value)) continue;
    const formatted = new Intl.NumberFormat('ru-RU', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(value);
    const date = new Intl.DateTimeFormat('ru-RU', {
      day: '2-digit',
      month: '2-digit',
      timeZone: 'Europe/Moscow',
    }).format(observedAt);
    // Free-тариф GoldPrice.dev: видимая ссылка-кредит рядом с ценой.
    const credit = /goldprice/i.test(String(item.source?.name ?? '')) ? ' · GoldPrice.dev — https://goldprice.dev' : '';
    lines.push(`• ${name}: ${formatted} ${unit} (${date})${credit}`);
  }
  return lines;
}

// Пост собирается из сборки сайта, а сборка отстаёт от коммита снимка на одну-две
// минуты. Время выгрузки в тексте делает эту разницу видимой: читатель видит,
// какой именно снимок опубликован, а не догадывается по датам наблюдений.
function exportedLine() {
  const raw = snapshot?.exportedAt;
  if (typeof raw !== 'string') return null;
  const exported = new Date(raw);
  if (Number.isNaN(exported.getTime())) return null;
  const formatted = new Intl.DateTimeFormat('ru-RU', {
    day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit',
    timeZone: 'Europe/Moscow',
  }).format(exported);
  return `Снимок выгружен: ${formatted} МСК`;
}

function postText(greeting, now = new Date()) {
  const figures = figureLines(now);
  const exported = figures.length ? exportedLine() : null;
  return [
    greeting,
    ...(figures.length ? ['Ключевые значения из последнего снимка:', ...figures] : ['Актуальный снимок с ключевыми значениями пока недоступен.']),
    ...(exported ? [exported] : []),
    SITE_URL,
    DISCLAIMER,
  ].join('\n');
}

export function dailyPostText(now = new Date()) {
  return postText('📊 Дайджест Market Pulse', now);
}
