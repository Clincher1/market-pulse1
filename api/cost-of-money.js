/**
 * «Стоимость денег»: кривая доходности Казначейства США — серверная функция.
 *
 * Зачем серверная функция, а не запрос из браузера. Политика CSP сайта
 * разрешает браузеру ходить только на свой домен и на Supabase; серверная
 * функция — тот же домен. Заодно источник получает один формат запросов с
 * понятным User-Agent, а не сотню браузерных, и ответ кэшируется на краю CDN:
 * Казначейство публикует кривую один раз в рабочий день, чаще спрашивать
 * нечего.
 *
 * Что здесь запрещено:
 *  - подменить кривую чужой (FRED, торговой площадкой, оценкой «по последней сделке»):
 *    слот 38 — индикатор с единственным источником, и его отказ означает
 *    «источник не ответил», а не другое число;
 *  - показать наблюдение старше TREASURY_MAX_OBSERVATION_AGE_DAYS как
 *    текущее (проверка в buildTreasurySnapshot);
 *  - спрятать ошибку: при отказе ответ 502 с текстом причины и коротким
 *    кэшем, чтобы блок восстановился, как только издатель ответит.
 *
 * Ответ: { generatedAt, elapsed_ms, treasury, source, errors, notes }.
 * `treasury` — снимок кривой (см. _shared/treasuryYieldCurve.js) либо null.
 */
import { setBrowserNoStore, setVercelCdnCache } from './_shared/responseCache.js';
import { RUN_DEADLINE_MS, withinDeadline, withRetry } from './_shared/fetchRetry.js';
import {
  TREASURY_ATTRIBUTION,
  TREASURY_CURRENT_JSON_URL,
  TREASURY_DATASET,
  TREASURY_DATASET_URL,
  TREASURY_LAW_URL,
  TREASURY_LICENCE_URL,
  TREASURY_PROVIDER,
  buildTreasurySnapshot,
  fetchTreasuryCurve,
  treasuryYearXmlUrl,
} from './_shared/treasuryYieldCurve.js';

const TIMEOUT_MS = 8000;
const USER_AGENT = 'MarketPulse/1.0 (+https://market-pulse1-eta.vercel.app/; non-commercial public dashboard)';
const ACCEPT = 'application/xml, application/json, text/xml;q=0.9, */*;q=0.5';

async function timedFetch(url, timeoutMs = TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      headers: { 'user-agent': USER_AGENT, accept: ACCEPT },
      signal: controller.signal,
    });
    if (!response.ok) {
      const header = response.headers.get('retry-after');
      const seconds = header ? Number(header) : Number.NaN;
      const error = new Error(`HTTP ${response.status}${header ? ` retry-after=${header}` : ''}`);
      error.httpStatus = response.status;
      if (Number.isFinite(seconds) && seconds > 0) error.retryAfterMs = seconds * 1000;
      throw error;
    }
    return await response.text();
  } finally {
    clearTimeout(timer);
  }
}

/** Один повтор на таймаут, обрыв сети, 429 или 5xx — тот же адрес, ничего другого. */
function fetchText(url) {
  return withRetry(() => timedFetch(url), { attempts: 2 });
}

export default async function handler(req, res) {
  // Браузер не кэширует; срок жизни на краю CDN задаём ниже и только для удачного снимка.
  setBrowserNoStore(res);
  if (req.method && !['GET', 'HEAD'].includes(req.method)) {
    res.setHeader('Allow', 'GET, HEAD');
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  const startedAt = Date.now();
  const deadline = startedAt + RUN_DEADLINE_MS;
  const errors = [];
  const notes = [];
  let treasury = null;
  const year = new Date(startedAt).getUTCFullYear();

  try {
    const curve = await withinDeadline(
      fetchTreasuryCurve({ fetchText, now: new Date(startedAt) }),
      deadline,
    );
    notes.push(...curve.notes);
    treasury = buildTreasurySnapshot(curve.points, { now: new Date(startedAt) });
  } catch (error) {
    errors.push(`${TREASURY_PROVIDER}: ${error?.message || 'недоступно'}`);
  }

  // Удачный снимок живёт на краю 15 минут и дозакешируется фоном ещё час:
  // кривая меняется раз в рабочий день, но проверять «опубликовали ли сегодня»
  // стоит чаще, чем раз в сутки. Неудачный — минуту: источник ожил — блок ожил.
  setVercelCdnCache(
    res,
    errors.length > 0 ? 's-maxage=60, stale-while-revalidate=120' : 's-maxage=900, stale-while-revalidate=3600',
  );
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.status(errors.length > 0 ? 502 : 200).json({
    generatedAt: new Date().toISOString(),
    elapsed_ms: Date.now() - startedAt,
    treasury,
    source: {
      provider: TREASURY_PROVIDER,
      dataset: TREASURY_DATASET,
      attribution: TREASURY_ATTRIBUTION,
      datasetUrl: TREASURY_DATASET_URL.replace(/field_tdr_date_value=\d{4}/, `field_tdr_date_value=${year}`),
      licenceUrl: TREASURY_LICENCE_URL,
      lawUrl: TREASURY_LAW_URL,
      apiUrls: [treasuryYearXmlUrl(year), TREASURY_CURRENT_JSON_URL],
      // Как читать числа: паушальная доходность в % годовых, bond-equivalent
      // basis; дата наблюдения — день закрытия; публикуется тем же днём около
      // 15:45 по Нью-Йорку. Это не котировка и не прогноз.
      basis: 'Par yield curve (CMT), % годовых, bond-equivalent basis; наблюдение — день закрытия, публикация в тот же рабочий день около 15:45 America/New_York',
    },
    errors,
    notes: [
      ...notes,
      'Казначейство США — первоисточник кривой: сайт показывает его числа без сглаживания и без чужих рядов. Спреды и изменения — арифметика сайта по этим же числам, в базисных пунктах.',
    ],
  });
}
