/**
 * U.S. EIA — Europe Brent Spot Price FOB, дневной ряд `RBRTE.D`.
 *
 * Зачем этот модуль. Фьючерс BZ=F (слот 1) живёт на недокументированном
 * интерфейсе Yahoo: реестр лицензий (#235, §9) закрывает его как BLOCKED —
 * разрешения на публичное отображение у владельца нет. Спот Brent при этом
 * публикует государственное ведомство США: данные EIA относятся к public
 * domain, обязательным условием является видимая атрибуция
 * «Source: U.S. Energy Information Administration». Отсюда и слот 37: отдельная
 * величина «Brent, спот — EIA», а не замена фьючерса.
 *
 * Почему отдельный `asset_key` и отдельный `instrument_id`. Спот и фьючерс —
 * разные инструменты с разной датой и разным смыслом наблюдения. Смешивать их
 * в один ряд значило бы подменить инструмент молча, поэтому ряд EIA живёт под
 * своим ключом `brent-spot-eia` и никогда не склеивается с `brent_yahoo_bzf`.
 *
 * Ключ существует только как секрет окружения (`Deno.env.get('EIA_API_KEY')`)
 * и попадает исключительно в строку запроса. Модуль не хранит ключ как
 * значение: его передаёт вызывающий код. В сообщениях об ошибках ключ
 * вырезается — иначе первый же отказ API унёс бы секрет в логи функции.
 *
 * Контракт ответа (документация EIA v2 API и живые ответы 07.12.2026):
 *   GET /v2/petroleum/pri/spt/data/?facets[series][]=RBRTE&frequency=daily
 *       &data[0]=value&sort[0][column]=period&sort[0][direction]=desc
 *       &length=120&api_key=…
 *   → { response: { total, data: [ { period:'YYYY-MM-DD', duoarea, area-name,
 *        product, product-name, process, process-name, series:'RBRTE',
 *        'series-description', value:'78.23', units } ] }, request, apiVersion }
 *   GET /v2/seriesid/PET.RBRTE.D?api_key=…
 *   → тот же формат строк в response.data (всего до 5000, с начала истории),
 *     либо, по документации, series[0].data парами [YYYYMMDD, значение].
 *   Ошибка: { error:'…', code:'…' } либо HTTP-статус с тем же объектом.
 *   Два факта с живых ответов: имя параметра не из списка допустимых — HTTP 400
 *   с перечислением допустимых; неверное значение фасета — не ошибка, а ноль
 *   строк (total: 0). Значение фасета `series` — прежний id ряда без префикса
 *   и суффикса частоты (PET.RBRTE.D → RBRTE, как PET.RNGWHHD.D → RNGWHHD).
 *
 * Модуль без Deno и без сети: разбор ответа проверяют обычные тесты
 * (`tests/eia.test.mjs`), а не живой запрос — живая проверка требует ключа и
 * выполняется отдельно (`scripts/check-eia-live.mjs`).
 */

export const EIA_SOURCE_ID = 'eia';

/**
 * Описание одного дневного ряда EIA. Один и тот же разборщик обслуживает
 * нефтяной ряд (Brent, WTI Cushing) и газовый (Henry Hub): отличается только
 * маршрут API, значение фасета, id ряда и правдоподобный диапазон цены.
 * Единица измерения приходит вместе с рядом: баррель нефти и MMBtu газа —
 * разные величины, и перепутать их на плитке нельзя.
 */
export interface EiaSeriesSpec {
  /** id ряда с частотой, как его называет EIA: RBRTE.D, RWTC.D, RNGWHHD.D. */
  seriesId: string;
  /** Значение фасета `series` в маршруте v2 — id без префикса и частоты. */
  facet: string;
  /** Прежний полный id для маршрута `v2/seriesid`. */
  legacyId: string;
  /** Как этот же ряд может быть назван в поле `series` строки ответа. */
  aliases: readonly string[];
  /** Путь маршрута v2 без `/v2/` и без `data/`. */
  routePath: string;
  /** Правдоподобный диапазон значения в единицах ряда. */
  min: number;
  max: number;
  /** Единица реестра инструментов: usd_per_barrel или usd_per_mmbtu. */
  unit: string;
}

function seriesAliases(facet: string, seriesId: string, legacyId: string): readonly string[] {
  return [facet, seriesId, seriesId.replace('.', '_'), legacyId];
}

/** Europe Brent Spot Price FOB — слот 37. */
export const EIA_BRENT: EiaSeriesSpec = {
  seriesId: 'RBRTE.D',
  facet: 'RBRTE',
  legacyId: 'PET.RBRTE.D',
  aliases: seriesAliases('RBRTE', 'RBRTE.D', 'PET.RBRTE.D'),
  routePath: 'petroleum/pri/spt/data',
  min: 1,
  max: 1000,
  unit: 'usd_per_barrel',
};

/**
 * WTI Cushing Spot — слот 40. Тот же нефтяной маршрут `petroleum/pri/spt`,
 * другая серия: цена физической нефти в Кушинге, не фьючерс NYMEX.
 */
export const EIA_WTI_CUSHING: EiaSeriesSpec = {
  seriesId: 'RWTC.D',
  facet: 'RWTC',
  legacyId: 'PET.RWTC.D',
  aliases: seriesAliases('RWTC', 'RWTC.D', 'PET.RWTC.D'),
  routePath: 'petroleum/pri/spt/data',
  min: 1,
  max: 1000,
  unit: 'usd_per_barrel',
};

/**
 * Henry Hub Natural Gas Spot — слот 41. Газовый маршрут `natural-gas/pri/fut`,
 * единица — доллары за MMBtu (а не за баррель): пересчёт в баррель нефтяного
 * эквивалента здесь не делается, это была бы другая величина.
 */
export const EIA_HENRY_HUB: EiaSeriesSpec = {
  seriesId: 'RNGWHHD.D',
  facet: 'RNGWHHD',
  legacyId: 'PET.RNGWHHD.D',
  aliases: seriesAliases('RNGWHHD', 'RNGWHHD.D', 'PET.RNGWHHD.D'),
  routePath: 'natural-gas/pri/fut/data',
  min: 0.1,
  max: 200,
  unit: 'usd_per_mmbtu',
};

export const EIA_SERIES_ID = EIA_BRENT.seriesId;
export const EIA_FACET_SERIES = EIA_BRENT.facet;
export const EIA_LEGACY_SERIES_ID = EIA_BRENT.legacyId;
/** Алиасы ряда Brent: чужой ряд (RWTC, RNGWHHD) в этот список не входит. */
export const EIA_SERIES_ALIASES: readonly string[] = EIA_BRENT.aliases;
export const EIA_INSTRUMENT = 'eia_brent_rbrte_d';
export const EIA_LABEL = 'U.S. EIA · Europe Brent Spot Price FOB (RBRTE.D), дневной';
export const EIA_HOME_URL = 'https://www.eia.gov/';
/** Обязательная атрибуция: EIA требует её при любом публичном использовании. */
export const EIA_ATTRIBUTION = 'Source: U.S. Energy Information Administration';
export const EIA_DAILY_PATH = 'https://api.eia.gov/v2/petroleum/pri/spt/data/';
export const EIA_SERIESID_PATH = `https://api.eia.gov/v2/seriesid/${EIA_LEGACY_SERIES_ID}`;

/**
 * Сколько последних периодов просим за один вызов: покрывает квартал, даёт
 * запас на пропущенные запуски и оставляет ответ маленьким (сотня строк).
 */
export const EIA_REQUEST_LENGTH = 120;

/** Правдоподобие цены спота Brent, USD за баррель. Совпадает с LIMITS писателя. */
export const EIA_PRICE_MIN = EIA_BRENT.min;
export const EIA_PRICE_MAX = EIA_BRENT.max;

export type EiaPoint = { date: string; value: number };
export type EiaFetcher = (url: string, headers?: Record<string, string>) => Promise<unknown>;

/** Ключ настроен только как секрет окружения; значение никогда не возвращается. */
export function eiaConfigured(getEnv: (name: string) => string | undefined): boolean {
  return Boolean(getEnv('EIA_API_KEY'));
}

/**
 * Основной адрес: дневной ряд RBRTE.D, последние периоды, новое сверху.
 *
 * Имена параметров — ровно те, что принимает EIA v2 (проверено живым отказом
 * 07.12.2026: `sortColumn`/`sortDirection` API вернул с HTTP 400 «Invalid
 * parameter», перечислив допустимые: frequency, data, facets, start, end,
 * sort, offset, length, api_key). Сортировка и состав данных передаются
 * массивами в скобочной записи, как в документации EIA и в её Query Builder.
 * Значение фасета — `RBRTE`: с `RBRTE.D` живой ответ 07.12.2026 содержал ноль
 * строк (неверное значение фасета EIA не считает ошибкой).
 */
export function eiaDailyUrl(apiKey: string, spec: EiaSeriesSpec = EIA_BRENT): string {
  const params = new URLSearchParams({
    'facets[series][]': spec.facet,
    frequency: 'daily',
    'data[0]': 'value',
    'sort[0][column]': 'period',
    'sort[0][direction]': 'desc',
    length: String(EIA_REQUEST_LENGTH),
    api_key: apiKey,
  });
  return `https://api.eia.gov/v2/${spec.routePath}/?${params}`;
}

/** Резервный адрес: тот же ряд через прежний маршрут seriesid. */
export function eiaSeriesIdUrl(apiKey: string, spec: EiaSeriesSpec = EIA_BRENT): string {
  return `https://api.eia.gov/v2/seriesid/${spec.legacyId}?${new URLSearchParams({ api_key: apiKey })}`;
}

function validIsoDate(iso: string): boolean {
  const ms = Date.parse(`${iso}T00:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === iso;
}

/** `2024-01-02` или `20240102` → `2024-01-02`; иначе `null`. */
export function normaliseEiaDate(raw: unknown): string | null {
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return validIsoDate(text) ? text : null;
  if (/^\d{8}$/.test(text)) {
    const iso = `${text.slice(0, 4)}-${text.slice(4, 6)}-${text.slice(6, 8)}`;
    return validIsoDate(iso) ? iso : null;
  }
  return null;
}

function finitePrice(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string') return null;
  const text = value.replace(/[$,\s]/g, '');
  if (!text) return null;
  const parsed = Number(text);
  return Number.isFinite(parsed) ? parsed : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** Текст ошибки EIA, если ответ описан как ошибка; иначе `null`. */
function eiaErrorMessage(payload: unknown): string | null {
  if (!isRecord(payload)) return null;
  const direct = payload.error ?? (isRecord(payload.response) ? payload.response.error : undefined);
  if (direct === undefined || direct === null) return null;
  const text = typeof direct === 'string' ? direct : JSON.stringify(direct);
  const code = payload.code ?? (isRecord(payload.response) ? payload.response.code : undefined);
  return code === undefined ? `EIA: ${text}` : `EIA: ${text} (код ${String(code)})`;
}

/**
 * Краткое описание формы ответа для текста ошибки «ряд пуст»: имена ключей,
 * счётчики и типы — никаких значений (ответ EIA повторяет ключ в поле request,
 * поэтому значения в текст ошибки не попадают никогда).
 */
function eiaShape(payload: Record<string, unknown>): string {
  const parts: string[] = [`keys=${Object.keys(payload).slice(0, 8).join('|')}`];
  const response = isRecord(payload.response) ? payload.response : null;
  if (response) {
    parts.push(`response.data=${Array.isArray(response.data) ? response.data.length : typeof response.data}`);
    const first = Array.isArray(response.data) ? response.data[0] : undefined;
    if (isRecord(first)) parts.push(`row0=${Object.keys(first).slice(0, 8).join('|')}`);
    // Коды рядов в первых строках — публичные идентификаторы, по ним видно,
    // какой фасет вернул API, если наш фильтр не совпал.
    const codes = new Set<string>();
    for (const raw of (Array.isArray(response.data) ? response.data : []).slice(0, 50)) {
      if (isRecord(raw) && raw.series !== undefined) codes.add(String(raw.series));
    }
    if (codes.size) parts.push(`series_in_rows=${[...codes].slice(0, 3).join('|')}`);
  }
  if (Array.isArray(payload.series)) {
    const entry: unknown = payload.series[0];
    const data = isRecord(entry) ? entry.data : undefined;
    parts.push(`series=${payload.series.length}`, `series.data=${Array.isArray(data) ? data.length : typeof data}`);
    const first = Array.isArray(data) ? data[0] : undefined;
    if (isRecord(first)) parts.push(`point0=${Object.keys(first).slice(0, 8).join('|')}`);
    else if (Array.isArray(first)) parts.push(`point0=array(${first.length})`);
    if (isRecord(entry)) parts.push(`series0=${Object.keys(entry).slice(0, 10).join('|')}`);
  }
  return parts.join(' ');
}

/**
 * Разбор дневного ряда. Понимает обе формы ответа EIA v2: маршрут
 * `petroleum/pri/spt/data` (строки с `period` и значением под именем серии) и
 * маршрут `seriesid` (пары `[YYYYMMDD, значение]`; допускаются и те же строки
 * с `period`, что в основном маршруте, — живая форма seriesid 07.12.2026 не
 * распознана, поэтому здесь принимаются обе).
 *
 * Отбрасывается молча только мусор внутри ответа: нечисловая цена, дата не
 * формата ISO, чужой `series`. Пустой результат и описание ошибки — исключение:
 * «нет данных» обязано выглядеть как отказ ряда, а не как ноль или прежняя цена.
 */
export function parseEiaPoints(payload: unknown, spec: EiaSeriesSpec = EIA_BRENT): EiaPoint[] {
  const message = eiaErrorMessage(payload);
  if (message) throw new Error(message);
  if (!isRecord(payload)) throw new Error('EIA: ответ не является объектом');

  const byDate = new Map<string, number>();
  const rows = isRecord(payload.response) && Array.isArray(payload.response.data)
    ? payload.response.data
    : null;

  if (rows) {
    for (const raw of rows) {
      if (!isRecord(raw)) continue;
      if (raw.series !== undefined && !spec.aliases.includes(String(raw.series))) continue;
      const date = normaliseEiaDate(raw.period);
      if (!date) continue;
      const price = finitePrice(raw.value ?? raw[spec.seriesId]);
      if (price === null) continue;
      byDate.set(date, price);
    }
  } else if (Array.isArray(payload.series)) {
    const entries = payload.series.filter(isRecord);
    // Адрес запроса называет один ряд, поэтому единственный ответ — всегда он,
    // даже если поле с идентификатором названо иначе, чем в документации.
    // Несколько рядов без совпавшего идентификатора — не читаем ничего.
    const series = entries.find((entry) => String(entry.series_id ?? '') === spec.legacyId) ??
      (entries.length === 1 ? entries[0] : undefined);
    const data = series && Array.isArray(series.data) ? series.data : [];
    for (const row of data) {
      if (Array.isArray(row)) {
        const date = normaliseEiaDate(row[0]);
        const price = finitePrice(row[1]);
        if (date && price !== null) byDate.set(date, price);
        continue;
      }
      if (!isRecord(row)) continue;
      if (row.series !== undefined && !EIA_SERIES_ALIASES.includes(String(row.series))) continue;
      const date = normaliseEiaDate(row.period ?? row.date);
      const price = finitePrice(row.value ?? row[spec.seriesId]);
      if (date && price !== null) byDate.set(date, price);
    }
  } else {
    throw new Error('EIA: в ответе нет ни response.data, ни series');
  }

  const points = [...byDate]
    .map(([date, value]) => ({ date, value }))
    .sort((a, b) => a.date.localeCompare(b.date));

  if (!points.length) {
    throw new Error(`EIA: ряд пуст — нет ни одной распознанной даты с ценой [${eiaShape(payload)}]`);
  }

  for (const point of points) {
    if (point.value < spec.min || point.value > spec.max) {
      throw new Error(
        `EIA: ${spec.seriesId}: цена ${point.value} за ${point.date} вне правдоподобного диапазона ` +
          `${spec.min}..${spec.max} (${spec.unit})`,
      );
    }
  }
  return points;
}

/** Последняя точка ряда — та, что публикуется на плитке. */
export function latestEiaPoint(points: EiaPoint[]): EiaPoint | null {
  return points.length ? points[points.length - 1] : null;
}

function redact(text: string, apiKey: string): string {
  return text.split(apiKey).join('<KEY>').replace(/api_key=[^&\s"']+/gi, 'api_key=<KEY>');
}

/**
 * Запрос ряда: сначала основной маршрут, при его отказе — резервный.
 * Оба отказа — исключение с текстом без ключа. Молчаливой подмены другим
 * источником (тем более фьючерсом BZ=F) здесь нет и быть не может: у слота 37
 * один источник, и его отказ означает «ряд не обновился», а не «возьмём другое
 * число».
 */
export async function fetchEiaPoints(
  fetcher: EiaFetcher,
  apiKey: string,
  fetchedAt: string,
  spec: EiaSeriesSpec = EIA_BRENT,
): Promise<EiaPoint[]> {
  if (!apiKey) throw new Error('EIA: не задан EIA_API_KEY — ряд не запрашивается');
  const attempts: Array<[string, string]> = [
    [spec.routePath, eiaDailyUrl(apiKey, spec)],
    ['seriesid', eiaSeriesIdUrl(apiKey, spec)],
  ];
  const failures: string[] = [];
  for (const [route, url] of attempts) {
    try {
      const payload = await fetcher(url);
      const points = parseEiaPoints(payload, spec);
      const today = fetchedAt.slice(0, 10);
      const future = points.filter((point) => point.date > today);
      if (future.length) {
        throw new Error(`EIA: ${future.length} дат позже текущей (${future[0].date})`);
      }
      return points;
    } catch (error) {
      failures.push(`${route}: ${redact(error instanceof Error ? error.message : String(error), apiKey)}`);
    }
  }
  throw new Error(`EIA: оба маршрута отказали — ${failures.join('; ')}`);
}
