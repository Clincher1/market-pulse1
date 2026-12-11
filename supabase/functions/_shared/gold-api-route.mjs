/**
 * Маршрут котировки металла: прокси на нашем домене, затем прямой адрес.
 *
 * 10.12.2026 прокси на Vercel отдавал 502 с внутренни 404 по всем трём
 * металлам, а прямой запрос с того же IP получал 200 с теми же данными. Прокси
 * остаётся первым адресом — он появился потому, что gold-api.com рвёт часть
 * параллельных TLS-сессий из Edge-среды, — но отказ прокси больше не означает
 * отказ источника: следующий адрес в списке — сам gold-api.com.
 *
 * Функция чистая: никаких запросов и окружения, только список адресов по
 * порядку. Поэтому её поведение проверяется обычным тестом, а не только живым
 * прогоном функции.
 */

export const GOLD_API_PROXY_URL = 'https://market-pulse1-eta.vercel.app/api/gold-api';

/**
 * @param url адрес gold-api.com вида https://api.gold-api.com/price/XAG
 * @param proxyUrl адрес нашего прокси
 * @returns символ металла (null для остальных адресов) и адреса по порядку
 */
export function goldApiTargets(url, proxyUrl = GOLD_API_PROXY_URL) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return { symbol: null, targets: [url] };
  }
  // Чужой адрес через свой прокси не отправляем: прокси умеет только символы
  // металлов gold-api.com, и подменять ему цель незачем.
  const host = parsed.hostname.toLowerCase();
  if (host !== 'api.gold-api.com' && host !== 'www.gold-api.com') {
    return { symbol: null, targets: [url] };
  }
  const symbol = /\/price\/(XAG|XPT|XPD)$/.exec(parsed.pathname)?.[1] ?? null;
  if (!symbol) return { symbol: null, targets: [url] };
  // Один металл — один запрос: четыре металла подряд gold-api.com принимает,
  // а параллельные TLS-сессии рвёт. Порядок адресов от этого не зависит.
  return { symbol, targets: [`${proxyUrl}?symbol=${symbol}`, url] };
}
