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

/**
 * @typedef {Object} GoldApiRouteOptions
 * @property {string} [proxyUrl] адрес нашего прокси
 * @property {(target: string, error: unknown, url: string) => void} [warn] вызывается при переходе на следующий адрес
 */

/**
 * Запрос котировки по адресам по порядку: прокси, затем прямой источник.
 *
 * Функция принимает сам способ запроса, поэтому её поведение проверяется
 * подставным транспортом: отказ прокси не должен доходить до вызывающего кода,
 * пока не исчерпан последний адрес. Предупреждение о переходе отдаётся
 * вызывающему, чтобы он писал его своим логгером.
 *
 * @param {string} url адрес gold-api.com
 * @param {(target: string) => Promise<unknown>} fetchJson способ запроса
 * @param {GoldApiRouteOptions} [options] адрес прокси и обработчик перехода
 * @returns {Promise<unknown>}
 */
export async function fetchGoldApiRoute(url, fetchJson, { proxyUrl = GOLD_API_PROXY_URL, warn = () => {} } = {}) {
  const { targets } = goldApiTargets(url, proxyUrl);
  let lastError = null;
  for (const [index, target] of targets.entries()) {
    try {
      return await fetchJson(target);
    } catch (error) {
      lastError = error;
      if (index < targets.length - 1) warn(target, error, url);
    }
  }
  throw lastError ?? new Error(`gold-api: запрос не выполнен: ${url}`);
}
