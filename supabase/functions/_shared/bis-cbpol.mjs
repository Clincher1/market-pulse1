/**
 * BIS — ключевые ставки центральных банков (`WS_CBPOL`), дневной ряд.
 *
 * Зачем этот модуль. На сайте не было ни одной ставки мировых центробанков:
 * было видно, что делают валюты и нефть, но не то, чем регуляторы это
 * вызывают. BIS публикует ставки 40+ экономик одним набором `WS_CBPOL`
 * (методика: https://www.bis.org/statistics/cbpol/cbpol_doc.pdf), условия
 * использования — `https://data.bis.org/help/legal`: «The use of the statistics
 * is unrestricted, provided that: 1. if the statistics are reproduced, the BIS
 * must be cited in your publication or product as the source of the statistics;
 * … 3. your use of the statistics must not be potentially misleading, for
 * example by implying endorsement or affiliation with the BIS». Отсюда
 * обязательная подпись «Source: BIS» и никакой аффилиации в тексте.
 *
 * Что именно показывает ряд. Это не «ставка, которую назначил банк», а
 * значение, которое BIS считает главным инструментом денежной политики: для
 * ФРС — середина целевого диапазона, для ЕЦБ — его основная ставка по версии
 * BIS, для Китая — LPR (1 год). Разные инструменты в одной таблице, поэтому
 * подпись у каждой строки своя, а не общая «ключевая ставка».
 *
 * Почему только шесть экономик. Российская ставка на сайте уже есть — в блоке
 * «Россия» она берётся у Банка России напрямую; второй ряд того же числа из
 * BIS дублировал бы показатель и мог бы разойтись с первым. Здесь — то, чего на
 * сайте не было.
 *
 * Модуль без Deno и без сети: разбор проверяется на фикстурах
 * (`tests/bis-cbpol.test.mjs`), живой запрос выполняет писатель
 * `update-policy-rates`.
 */

/** Обязательная подпись BIS при любом воспроизведении статистики. */
export const BIS_ATTRIBUTION = 'Source: BIS';

/** Адрес dataflow без ключа ряда: ключ собирается из кодов экономик. */
export const BIS_CBPOL_DATAFLOW = 'https://stats.bis.org/api/v2/data/dataflow/BIS/WS_CBPOL/1.0/';

/** Публичная страница набора — по ней читатель проверяет методику и свежесть. */
export const BIS_CBPOL_TOPIC_URL = 'https://data.bis.org/topics/CBPOL';

/**
 * Экономики блока «Денежная политика».
 *
 * `instrument` — что именно BIS считает главным инструментом у этого банка.
 * Без этого поля строка «4,00 %» читалась бы как одна и та же величина у всех,
 * хотя у ФРС это середина диапазона, а у Китая — кредитная ставка LPR.
 */
export const BIS_CBPOL_AREAS = [
  { code: 'US', area: 'США', bank: 'ФРС', instrument: 'середина целевого диапазона ставки ФРС' },
  { code: 'XM', area: 'Еврозона', bank: 'ЕЦБ', instrument: 'основная ставка ЕЦБ по определению BIS' },
  { code: 'GB', area: 'Великобритания', bank: 'Банк Англии', instrument: 'официальная банковская ставка' },
  { code: 'JP', area: 'Япония', bank: 'Банк Японии', instrument: 'ориентир по ставке овернайт' },
  { code: 'CN', area: 'Китай', bank: 'Народный банк Китая', instrument: 'LPR, 1 год' },
  { code: 'CH', area: 'Швейцария', bank: 'Национальный банк Швейцарии', instrument: 'политическая ставка НБШ' },
];

/** Правдоподобие ставки: от мягко отрицательной до трёхзначной. */
export const POLICY_RATE_MIN = -10;
export const POLICY_RATE_MAX = 100;

/** Сколько шагов истории (изменений ставки) хранится для линии на плитке. */
export const POLICY_RATE_STEPS = 8;

/**
 * Адрес запроса. `startPeriod` — первый день окна: BIS отдаёт только
 * запрошенный интервал, поэтому окно должно покрывать хотя бы несколько
 * решений, иначе «предыдущая ставка» окажется неизвестной.
 */
export function bisRequestUrl(startPeriod, areas = BIS_CBPOL_AREAS.map((entry) => entry.code)) {
  const key = `D.${areas.join('+')}`;
  const params = new URLSearchParams({ startPeriod, format: 'sdmx-json' });
  return `${BIS_CBPOL_DATAFLOW}${key}?${params}`;
}

function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function numeric(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (!text || text === 'NaN' || text === 'null') return null;
  const parsed = Number(text);
  return Number.isFinite(parsed) ? parsed : null;
}

function isoDate(value) {
  const text = typeof value === 'string' ? value.trim().slice(0, 10) : '';
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : null;
}

/**
 * Разбор ответа SDMX-JSON.
 *
 * Форма ответа (живой ответ BIS 13.12.2026, `format=sdmx-json`):
 *   data.dataSets[0].series["0:1"].observations = { "0": ["3.875", 0, 0, null], … }
 *   — ключ серии это индексы измерений FREQ:REF_AREA, ключ наблюдения —
 *   индекс в structure.dimensions.observation[0].values (TIME_PERIOD).
 *   Значение может быть строкой "NaN" (выходной день: BIS не повторяет
 *   пятничную ставку, а честно пишет пропуск) — такие дни отбрасываются.
 *
 * Ничего не достраивается: нет значения — нет точки. Иначе линия выглядела бы
 * ровной там, где данных просто не было.
 */
export function parseCbpol(payload) {
  if (!isRecord(payload)) throw new Error('BIS: ответ не является объектом');
  const data = isRecord(payload.data) ? payload.data : null;
  if (!data) throw new Error('BIS: в ответе нет data');
  const dataSet = Array.isArray(data.dataSets) ? data.dataSets[0] : null;
  if (!isRecord(dataSet) || !isRecord(dataSet.series)) {
    throw new Error('BIS: в ответе нет ряда (dataSets[0].series)');
  }
  const structure = isRecord(data.structure) ? data.structure : null;
  const dimensions = structure && isRecord(structure.dimensions) ? structure.dimensions : null;
  const seriesDims = dimensions && Array.isArray(dimensions.series) ? dimensions.series : [];
  const obsDims = dimensions && Array.isArray(dimensions.observation) ? dimensions.observation : [];

  const areaDim = seriesDims.find((dimension) => isRecord(dimension) && dimension.id === 'REF_AREA');
  const areaValues = areaDim && Array.isArray(areaDim.values) ? areaDim.values : [];
  const timeDim = obsDims.find((dimension) => isRecord(dimension) && dimension.id === 'TIME_PERIOD');
  const timeValues = timeDim && Array.isArray(timeDim.values) ? timeDim.values : [];
  if (!areaValues.length) throw new Error('BIS: в структуре нет измерений REF_AREA');
  if (!timeValues.length) throw new Error('BIS: в структуре нет измерений TIME_PERIOD');

  const dates = timeValues.map((entry) => (isRecord(entry) ? isoDate(entry.id ?? entry.start) : null));
  const byArea = new Map();

  for (const [key, series] of Object.entries(dataSet.series)) {
    if (!isRecord(series) || !isRecord(series.observations)) continue;
    const parts = String(key).split(':');
    const areaIndex = Number(parts[1]);
    const area = Number.isInteger(areaIndex) ? areaValues[areaIndex] : null;
    if (!isRecord(area) || typeof area.id !== 'string') continue;
    const observations = [];
    for (const [obsKey, raw] of Object.entries(series.observations)) {
      const index = Number(obsKey);
      const date = Number.isInteger(index) ? dates[index] : null;
      const value = Array.isArray(raw) ? numeric(raw[0]) : numeric(raw);
      if (!date || value === null) continue;
      observations.push({ date, value });
    }
    observations.sort((a, b) => a.date.localeCompare(b.date));
    if (!observations.length) continue;
    byArea.set(area.id, { code: area.id, areaName: String(area.name ?? area.id), observations });
  }

  if (!byArea.size) throw new Error('BIS: ни одного числового наблюдения в ответе');
  return [...byArea.values()];
}

/**
 * Что показывает строка таблицы: текущая ставка, с какого дня она действует,
 * предыдущая ставка и изменение в процентных пунктах.
 *
 * `changePp` — именно разница ставок (14,00 − 14,25 = −0,25 п.п.), а не
 * процент изменения: у ставок так принято, и «−0,25 п.п.» нельзя спутать с
 * «−1,8 %», которые означали бы совсем другое.
 */
export function summarisePolicyRate(observations, options = {}) {
  const min = options.min ?? POLICY_RATE_MIN;
  const max = options.max ?? POLICY_RATE_MAX;
  const today = options.today ?? null;
  const points = (Array.isArray(observations) ? observations : [])
    .filter((point) => point && typeof point.date === 'string' && Number.isFinite(point.value))
    .sort((a, b) => a.date.localeCompare(b.date));
  if (!points.length) return null;

  for (const point of points) {
    if (point.value < min || point.value > max) {
      throw new Error(`BIS: ставка ${point.value} за ${point.date} вне правдоподобного диапазона ${min}..${max} %`);
    }
  }
  if (today) {
    const future = points.filter((point) => point.date > today);
    if (future.length) throw new Error(`BIS: ${future.length} дат позже текущей (${future[0].date})`);
  }

  const latest = points[points.length - 1];
  let runStart = points.length - 1;
  while (runStart > 0 && points[runStart - 1].value === latest.value) runStart -= 1;
  const previous = runStart > 0 ? points[runStart - 1] : null;

  const steps = [];
  for (let index = 0; index < points.length; index += 1) {
    const point = points[index];
    const last = steps[steps.length - 1];
    if (last && last.value === point.value) continue;
    steps.push({ date: point.date, value: point.value });
  }

  return {
    ratePct: latest.value,
    effectiveDate: points[runStart].date,
    // Начало ряда не означает «в этот день ставку изменили»: если значение
    // держится дольше запрошенного окна, первая точка ряда — просто граница
    // окна. Такая дата годится только в форме «не позднее», иначе таблица
    // утверждала бы дату решения, которой не видела.
    effectiveDateExact: runStart > 0,
    observedDate: latest.date,
    previousRatePct: previous ? previous.value : null,
    changePp: previous ? Math.round((latest.value - previous.value) * 10000) / 10000 : null,
    steps: steps.slice(-POLICY_RATE_STEPS),
  };
}
