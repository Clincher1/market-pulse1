import { readFile, writeFile, rename, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { compareDailyCloseRevision } from '../supabase/functions/_shared/price-revisions.mjs';
import { RETIRED_SNAPSHOT_TICKERS } from '../src/lib/retiredSeries.mjs';
import { SNAPSHOT_MAX_AGE_DAYS } from '../src/lib/snapshotSeries.mjs';

const DAY = 86400000;
const PROJECT_URL = 'https://hekzplfftannlzwvgwwm.supabase.co';
// Сколько дней истории показывать по инструменту. Семь дней — «последние
// дневные наблюдения» для рядов, которые публикуются ежедневно. Спот Brent EIA
// выходит с отставанием около недели, поэтому в семидневном окне лежали бы одна-две
// точки; ему отведено тридцать дней — как «линия 30 дней» слота 37.
const DEFAULT_HISTORY_DAYS = 7;
const historyContracts = [
  { id: 'eia_brent_rbrte_d', ticker: 'RBRTE.D', historyDays: 30 },
  { id: 'gold_api_xau_observed_daily', ticker: 'XAU' },
  { id: 'gold_api_xag_observed_daily', ticker: 'XAG' },
  { id: 'gold_api_xpt_observed_daily', ticker: 'XPT' },
  { id: 'gold_api_xpd_observed_daily', ticker: 'XPD' },
];
// Серебро, платина и палладий — собственные наблюдения gold-api.com (последняя
// полученная котировка за UTC-сутки, не официальный close). Ряды уже пишутся в
// asset_price_snapshots_v2 функцией update-assets; снимок до этой правки их не
// публиковал. Провайдер в базе — 'gold-api', поэтому поле provider контракта
// совпадает с ним, а человекочитаемое имя источника задаётся отдельно.
const GOLD_API_METALS = [
  { id: 'gold_api_xag_observed_daily', symbol: 'XAG', instrument: 'Серебро, спот XAG/USD',
    min: 1, max: 1000 },
  { id: 'gold_api_xpt_observed_daily', symbol: 'XPT', instrument: 'Платина, спот XPT/USD',
    min: 10, max: 20000 },
  { id: 'gold_api_xpd_observed_daily', symbol: 'XPD', instrument: 'Палладий, спот XPD/USD',
    min: 10, max: 20000 },
];
// Золото живёт на одном из известных рядов провайдера: реестр выбирает ряд как
// enabled AND is_primary (см. миграцию static_snapshot_gold_primary_following).
// Публичный контракт показа — тикер XAU, спот XAU/USD, USD за тройскую унцию —
// не зависит от провайдера, поэтому смена ряда (в том числе откат) не ломает
// контракт и не требует новой миграции снимка.
const goldSeries = {
  gold_api_xau_observed_daily: {
    symbol: 'XAU', provider: 'gold-api.com',
    sourceUrls: ['https://api.gold-api.com/price/XAU'],
  },
  gold_goldprice_xau_spot_daily: {
    symbol: 'XAU-USD-SPOT', provider: 'goldprice.dev',
    // Условия Free-тарифа GoldPrice.dev: видимая ссылка на goldprice.dev рядом с ценой.
    sourcePage: 'https://goldprice.dev/',
    sourceUrls: [
      'https://api.goldprice.dev/v1/prices?symbol=XAU-USD-SPOT&include=sources',
      'https://api.goldprice.dev/v1/bars?symbol=XAU-USD-SPOT&interval=1d',
    ],
    basis: 'Датированное наблюдение GoldPrice.dev: закрытые дневные бары плюс последняя котировка завершённых UTC-суток, не официальный close; задержка Free-тарифа 15 минут; время — отметка расчёта поставщика, не подтверждённое время сделки.',
  },
};
// Ссылка-кредит (sourcePage) — тоже допустимый адрес источника в опубликованном снимке.
const goldSourceUrls = new Set([
  ...Object.values(goldSeries).flatMap(series => series.sourceUrls),
  ...Object.values(goldSeries).map(series => series.sourcePage).filter(Boolean),
]);

const EIA_SOURCE_URL = 'https://api.eia.gov/v2/petroleum/pri/spt/data/';
const EIA_SOURCE_PAGE = 'https://www.eia.gov/dnav/pet/hist/RBRTED.htm';
const contracts = [
  // Спот Brent — государственный дневной ряд U.S. EIA (серия RBRTE.D, public
  // domain при видимой атрибуции). Фьючерс BZ=F (Yahoo) убран 12.2026: у
  // правообладателя нет разрешения на публичное отображение. `sourceUrl` —
  // адрес, который записал писатель (сверяется с экспортом), `sourcePage` —
  // страница ряда для человека (ссылка «Источник» на сайте). `replaces` —
  // пункт прежнего снимка, который этот контракт заменяет однократно при
  // первой пересборке. `maxAgeDays` — допуск возраста наблюдения; берётся из
  // `src/lib/snapshotSeries.mjs`, чтобы число было одно и то же и для
  // публикации, и для окна истории. Почему 14, а не 10: EIA публикует ряд раз
  // в неделю по средам, нормальный возраст точки — до восьми суток, и десять
  // суток оставляли запас в два дня. Один пропущенный релиз (праздничная
  // неделя) останавливал публикацию; четырнадцать суток — это недельный цикл
  // плюс один пропущенный релиз. Порог монитора
  // (`maxAsOfAgeMinutes` в `_shared/data-contract.ts`) намеренно остаётся
  // десятью сутками: сигнал «источник отстаёт» приходит раньше остановки.
  { id: 'eia_brent_rbrte_d', symbol: 'RBRTE.D', provider: 'eia', sourceName: 'U.S. EIA',
    instrumentType: 'commodity_spot', unit: 'usd_per_barrel',
    instrument: 'Brent, спот (EIA)', displayUnit: 'USD за баррель',
    basis: 'Дневное наблюдение U.S. EIA, серия RBRTE.D (Europe Brent Spot Price FOB): дата дня наблюдения без времени; издатель публикует точку с отставанием около недели, поэтому дата наблюдения раньше даты снимка. Это спот, а не фьючерс: цена отличается от фьючерса BZ=F. Source: U.S. Energy Information Administration.',
    sourceUrl: EIA_SOURCE_URL, sourcePage: EIA_SOURCE_PAGE,
    maxAgeDays: SNAPSHOT_MAX_AGE_DAYS['RBRTE.D'], closedDayOnly: true,
    replaces: { ticker: 'BZ=F', instrument: 'Brent, фьючерс ближайшего месяца NYMEX' } },
  { id: 'gold_api_xau_observed_daily', symbol: 'XAU', provider: 'gold-api.com',
    instrumentType: 'commodity_spot', unit: 'usd_per_troy_ounce',
    instrument: 'Золото, спот XAU/USD', displayUnit: 'USD за тройскую унцию',
    sourceUrl: 'https://api.gold-api.com/price/XAU',
    series: goldSeries, timestamped: true },
  // Серебро, платина и палладий: тот же класс данных, что и золото, — живое
  // наблюдение gold-api.com с точной меткой времени. Диапазоны значений взяты из
  // проверок record_*_observation в базе, чтобы снимок отвергал перепутанные
  // значения до публикации.
  ...GOLD_API_METALS.map(metal => ({
    id: metal.id, symbol: metal.symbol, provider: 'gold-api', sourceName: 'gold-api.com',
    instrumentType: 'commodity_spot', unit: 'usd_per_troy_ounce',
    instrument: metal.instrument, displayUnit: 'USD за тройскую унцию',
    sourceUrl: `https://api.gold-api.com/price/${metal.symbol}`,
    basis: 'Датированное наблюдение gold-api.com: последняя полученная котировка за UTC-сутки, не официальный close; время — отметка поставщика, не подтверждённое время сделки; задержка публикации не заявлена.',
    minValue: metal.min, maxValue: metal.max, timestamped: true,
  })),
];

function calendar(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}
function timestamp(value) {
  return typeof value === 'string' && calendar(value.slice(0, 10))
    && /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,6})?Z$/.test(value)
    && Number.isFinite(Date.parse(value));
}
function requireThat(condition, reason) {
  if (!condition) throw new Error(reason);
}

// Pure validation: no writes and no fallback to an older/convenient observation.
// Ages are UTC calendar-day differences, inclusive of day 7, for EACH row.
export function buildSnapshot(payload, previous, now = new Date()) {
  requireThat(timestamp(payload?.exportedAt), 'Invalid database export timestamp');
  const exportedTime = Date.parse(payload.exportedAt);
  requireThat(Number.isFinite(now.getTime()) && Math.abs(exportedTime - now.getTime()) <= 300000,
    'Database export timestamp differs from runner clock by over five minutes');
  // Предыдущий снимок — не эталон состава: он может быть неполным (до применения
  // миграции расширения набора, как сейчас с XAG/XPT/XPD) и может содержать
  // выбывшие пункты (S&P 500, фьючерс BZ=F) до первой пересборки. Проверяем
  // читаемость, отсутствие повторов и незнакомых тикеров; состав публикации
  // задаёт экспорт RPC, а не прежний файл.
  const knownTickers = new Set([...contracts.map(contract => contract.symbol), ...RETIRED_SNAPSHOT_TICKERS]);
  requireThat(previous?.schemaVersion === 1 && Array.isArray(previous.items)
    && previous.items.every(item => knownTickers.has(item?.ticker))
    && new Set(previous.items.map(item => item?.ticker)).size === previous.items.length,
  'Existing snapshot contract is invalid');
  requireThat(timestamp(previous.exportedAt) && Date.parse(previous.exportedAt) <= exportedTime,
    'Export would move the snapshot backwards');
  // Публичный RPC продолжает экспортировать выбывшие ряды (S&P 500, фьючерс
  // BZ=F), пока их адреса не убраны из самой функции (это миграция). Такую
  // строку игнорируем; любую другую лишнюю — отвергаем, недостающую — тоже.
  const retiredExportInstruments = new Set(['sp500_yahoo_gspc', 'brent_yahoo_bzf']);
  const instrumentIds = contract => (contract.series ? Object.keys(contract.series) : [contract.id]);
  const knownInstruments = new Set(contracts.flatMap(instrumentIds));
  requireThat(Array.isArray(payload.rows)
    && new Set(payload.rows.map(row => row?.id)).size === payload.rows.length
    && payload.rows.every(row => knownInstruments.has(row?.id) || retiredExportInstruments.has(row?.id))
    && contracts.every(contract => payload.rows.some(row => instrumentIds(contract).includes(row?.id))),
  'Export must contain every contract instrument and no unknown instruments');
  const exportDay = payload.exportedAt.slice(0, 10);
  const instrumentFailures = [];
  const items = contracts.map(contract => {
    try {
      const row = contract.series
        ? payload.rows.find(candidate => contract.series[candidate?.id])
        : payload.rows.find(candidate => candidate?.id === contract.id);
      const label = contract.symbol;
      const series = contract.series?.[row?.id];
      requireThat(row && ['instrumentType', 'unit'].every(field => row[field] === contract[field])
        && (contract.series
          ? series && row.symbol === series.symbol && row.provider === series.provider
            && series.sourceUrls.includes(row.sourceUrl)
          : ['symbol', 'provider'].every(field => row[field] === contract[field])
            && row.sourceUrl === contract.sourceUrl)
        && row.currency === 'USD' && row.frequency === 'daily', `${label}: instrument metadata mismatch`);
      requireThat(typeof row.value === 'string' && /^\d+(?:\.\d+)?$/.test(row.value)
        && Number.isFinite(Number(row.value)) && Number(row.value) > 0,
      `${label}: missing or invalid numeric string`);
      if (contract.minValue !== undefined) {
        requireThat(Number(row.value) >= contract.minValue && Number(row.value) <= contract.maxValue,
          `${label}: value is outside the accepted range`);
      }
      requireThat(calendar(row.observationDate), `${label}: invalid observation calendar date`);
      const age = (Date.parse(exportDay) - Date.parse(row.observationDate)) / DAY;
      const maxAgeDays = contract.maxAgeDays ?? 7;
      const ageLimit = maxAgeDays === 7 ? 'seven' : String(maxAgeDays);
      requireThat(age >= 0 && age <= maxAgeDays,
        `${label}: observation is future-dated or older than ${ageLimit} UTC calendar days`);
      if (contract.closedDayOnly) {
        requireThat(row.observationDate < exportDay,
          `${label}: current daily bar is incomplete and must not enter the static snapshot`);
      }
      if (row.priceTimestamp !== null) {
        requireThat(timestamp(row.priceTimestamp)
          && row.priceTimestamp.slice(0, 10) === row.observationDate
          && Date.parse(row.priceTimestamp) <= exportedTime,
        `${label}: invalid or future price timestamp`);
      }
      requireThat(!contract.timestamped || timestamp(row.priceTimestamp),
        `${label}: exact observation time is required`);
      // Контракт показа сверяется с прежним пунктом снимка — кроме одного
      // случая: когда контракт открыто заменяет выбывший инструмент и называет
      // его (`replaces`). Тогда в прежнем снимке лежит пункт с другим тикером,
      // и instrument/unit берутся из контракта, а не из старого пункта. Любое
      // другое расхождение — «контракт показа изменился» — по-прежнему ошибка.
      const old = previous.items.find(item => item.ticker === label);
      const replaced = !old && contract.replaces
        ? previous.items.find(item => item.ticker === contract.replaces.ticker)
        : undefined;
      if (!old) {
        // Пункта ещё нет в прежнем снимке — он входит в набор впервые: либо файл
        // собран до расширения набора (XAG/XPT/XPD, второй ряд Brent), либо
        // контракт открыто заменяет выбывший ряд, который в файле и лежит.
        // Сверять нечего, но если прежний выбывший пункт на месте, его подпись
        // обязана совпасть с объявленной заменой.
        const retiredItem = contract.replaces
          ? previous.items.find(item => item.ticker === contract.replaces.ticker)
          : undefined;
        if (retiredItem) {
          requireThat(retiredItem.instrument === contract.replaces.instrument,
            `${label}: replaced snapshot item ${contract.replaces.ticker} is missing or unexpected`);
        }
      }
      const sourceName = series?.provider ?? contract.sourceName ?? contract.provider;
      if (old) {
        const oldSourceValid = contract.series
          ? goldSourceUrls.has(old.source?.url)
          : old.source?.url === (contract.sourcePage ?? contract.sourceUrl);
        requireThat(old.instrument === contract.instrument && old.unit === contract.displayUnit
          && old.source?.name && oldSourceValid
          && typeof old.basis === 'string' && old.basis.trim(), `${label}: existing display contract changed`);
      }
      const instrument = old ? old.instrument : contract.instrument;
      const unit = old ? old.unit : contract.displayUnit;

      const observationDate = contract.timestamped ? row.priceTimestamp : row.observationDate;
      let value = row.value;
      let revision = null;
      const sameClosedSession = Boolean(contract.closedDayOnly)
        && old?.observedAt === observationDate;
      if (sameClosedSession && Number(old.value) !== Number(row.value)) {
        const comparison = compareDailyCloseRevision({
          instrumentId: contract.id,
          observationDate,
          utcToday: exportDay,
          originalValue: old.value,
          revisedValue: row.value,
        });
        if (comparison.isRevision) {
          revision = {
            status: comparison.action === 'pending_review' ? 'pending review' : 'accepted',
            originalValue: old.value,
            revisedValue: row.value,
            deltaPct: comparison.deltaPct,
            source: sourceName,
            revisionSeenAt: payload.exportedAt,
            note: comparison.action === 'pending_review'
              ? 'Изменение закрытой точки превышает 2%; сохранено прежнее значение, новая версия ожидает проверки.'
              : 'Изменение закрытой точки не превышает 2%; новая версия принята и помечена.',
          };
          // A large revision is published as an annotation, not as a silent
          // replacement of the accepted historical value.
          if (comparison.action === 'pending_review') value = old.value;
        }
      }

      const storedRevision = (payload.revisions ?? []).find(candidate =>
        candidate?.instrument === row.id && candidate?.observation_date === observationDate
        && candidate?.source === sourceName);
      if (storedRevision) {
        const stored = {
          status: storedRevision.status,
          originalValue: String(storedRevision.original_value),
          revisedValue: String(storedRevision.revised_value),
          deltaPct: Number(storedRevision.delta_pct),
          source: storedRevision.source,
          firstSeenAt: storedRevision.first_seen_at,
          revisionSeenAt: storedRevision.revision_seen_at,
          note: storedRevision.note ?? null,
        };
        const matchesCurrentRevision = revision
          && revision.originalValue === stored.originalValue
          && revision.revisedValue === stored.revisedValue;
        // The live comparison is newer than the advisory view if it has
        // detected another change during this export; don't mask it with an
        // older, already-recorded revision for the same date.
        if (!revision || matchesCurrentRevision) {
          revision = stored;
          if (revision.status === 'pending review') {
            value = old?.observedAt === observationDate ? old.value : revision.originalValue;
          } else {
            value = revision.revisedValue;
          }
        }
      }

      return {
        ticker: label, instrument, value, unit,
        observedAt: observationDate,
        ...(revision ? { revision } : {}),
        basis: contract.series
          ? series.basis ?? old?.basis
          : contract.basis ?? old?.basis,
        source: {
          name: sourceName,
          url: series?.sourcePage ?? contract.sourcePage ?? row.sourceUrl,
        },
      };
    } catch (error) {
      instrumentFailures.push(error.message);
      return null;
    }
  });
  requireThat(instrumentFailures.length === 0, instrumentFailures.join('; '));
  return { schemaVersion: 1, exportedAt: payload.exportedAt, items };
}

function buildHistory(rows, item, exportDay, historyDays = DEFAULT_HISTORY_DAYS) {
  requireThat(Array.isArray(rows) && rows.length <= historyDays,
    `${item.ticker}: history response must contain at most ${historyDays} rows`);
  const windowStart = new Date(Date.parse(`${exportDay}T00:00:00Z`) - (historyDays - 1) * DAY).toISOString().slice(0, 10);
  const byDate = new Map();
  for (const row of rows) {
    requireThat(row && typeof row === 'object' && calendar(row.observation_date)
      && row.observation_date <= item.observedAt.slice(0, 10)
      && row.observation_date <= exportDay,
    `${item.ticker}: invalid or future history date`);
    const value = typeof row.price === 'string' ? row.price : String(row.price);
    requireThat(/^\d+(?:\.\d+)?$/.test(value) && Number.isFinite(Number(value)) && Number(value) > 0,
      `${item.ticker}: invalid history price`);
    requireThat(!byDate.has(row.observation_date), `${item.ticker}: duplicate history date`);
    byDate.set(row.observation_date, { observedAt: row.observation_date, value });
  }
  // The validated current snapshot row is the final observation. It also supplies
  // today's XAU quote because the public historical view intentionally omits the
  // still-open UTC day. Same-date history is replaced, never duplicated.
  byDate.set(item.observedAt.slice(0, 10), {
    observedAt: item.observedAt.slice(0, 10),
    value: item.value,
  });
  return [...byDate.values()]
    .filter(point => point.observedAt >= windowStart && point.observedAt <= exportDay)
    .sort((a, b) => a.observedAt.localeCompare(b.observedAt));
}

async function readJsonResponse(response, label) {
  requireThat(response.ok, `${label} failed: HTTP ${response.status}`);
  let raw;
  try { raw = await response.text(); } catch { throw new Error(`${label} response read failed`); }
  requireThat(raw.length <= 65536, `${label} response is too large`);
  try { return JSON.parse(raw); } catch { throw new Error(`${label} returned invalid JSON`); }
}

export async function fetchSnapshotHistory({ url, key, fetchImpl, snapshot, goldInstrumentId = 'gold_api_xau_observed_daily' }) {
  const exportDay = snapshot.exportedAt.slice(0, 10);
  const series = {};
  const failures = [];
  for (const contract of historyContracts) {
    try {
      // История золота читается по ряду, который вернул экспорт (реестр
      // переключает ряд через is_primary); остальные инструменты фиксированы.
      const instrumentId = contract.ticker === 'XAU' ? goldInstrumentId : contract.id;
      const item = snapshot.items.find(candidate => candidate.ticker === contract.ticker);
      requireThat(item, `${contract.ticker}: current snapshot row is missing`);
      const historyDays = contract.historyDays ?? DEFAULT_HISTORY_DAYS;
      const query = new URLSearchParams({
        select: 'instrument_id,observation_date,price',
        instrument_id: `eq.${instrumentId}`,
        observation_date: `lte.${item.observedAt.slice(0, 10)}`,
        order: 'observation_date.desc',
        limit: String(historyDays),
      });
      let response;
      try {
        response = await fetchImpl(`${url.replace(/\/$/, '')}/rest/v1/asset_price_history_v1?${query}`, {
          method: 'GET', headers: { apikey: key, Accept: 'application/json' },
          redirect: 'error', signal: AbortSignal.timeout(20000),
        });
      } catch {
        throw new Error('history request failed or timed out');
      }
      const rows = await readJsonResponse(response, `${contract.ticker} history query`);
      requireThat(Array.isArray(rows) && rows.every(row => row?.instrument_id === instrumentId),
        `${contract.ticker}: history response contains an unexpected instrument`);
      series[contract.ticker] = buildHistory(rows, item, exportDay, historyDays);
    } catch (error) {
      failures.push(`${contract.ticker}: ${error.message}`);
    }
  }
  requireThat(failures.length === 0, `${failures.join('; ')}; original file unchanged`);
  return series;
}

export async function fetchSnapshotRevisions({ url, key, fetchImpl, snapshot }) {
  // Журнал пересмотров читается по инструменту закрытого дневного ряда
  // (сейчас — спот Brent EIA); для остальных инструментов пересмотр не определён.
  const closedDaily = contracts.find(contract => contract.closedDayOnly);
  if (!closedDaily) return [];
  const observations = snapshot.items
    .filter(item => item.ticker === closedDaily.symbol)
    .map(item => item.observedAt.slice(0, 10));
  if (!observations.length) return [];
  const query = new URLSearchParams({
    select: 'instrument,observation_date,original_value,revised_value,delta_pct,first_seen_at,revision_seen_at,source,status,note',
    instrument: `eq.${closedDaily.id}`,
    observation_date: `gte.${observations.sort()[0]}`,
    order: 'revision_seen_at.desc',
    limit: '100',
  });
  let response;
  try {
    response = await fetchImpl(`${url.replace(/\/$/, '')}/rest/v1/asset_price_revisions_public_v1?${query}`, {
      method: 'GET', headers: { apikey: key, Accept: 'application/json' },
      redirect: 'error', signal: AbortSignal.timeout(20000),
    });
  } catch {
    throw new Error('revision annotation request failed or timed out');
  }
  const rows = await readJsonResponse(response, 'Price revision annotations query');
  requireThat(Array.isArray(rows) && rows.every(row =>
    row?.instrument === closedDaily.id
    && calendar(row?.observation_date)
    && ['accepted', 'pending review'].includes(row?.status)),
  'Price revision query returned invalid annotations');
  const dates = new Set(observations);
  return rows.filter(row => dates.has(row.observation_date));
}

/**
 * Публичный экспорт снимка — тот же запрос к RPC export_static_snapshot_v2,
 * что делает публикация. Нужен и пробе доступа, и проверке конфигурации: по
 * составу строк видно, применена ли миграция 20261207170000 (B3).
 */
export async function fetchStaticSnapshotExport({ url = PROJECT_URL, key, fetchImpl = fetch } = {}) {
  requireThat(typeof key === 'string' && key.length > 0,
    'Set SNAPSHOT_SUPABASE_READ_KEY to the existing publishable key (not service_role/secret)');
  let response;
  try {
    response = await fetchImpl(`${url.replace(/\/$/, '')}/rest/v1/rpc/export_static_snapshot_v2`, {
      method: 'POST', headers: { apikey: key, 'Content-Type': 'application/json' }, body: '{}',
      redirect: 'error', signal: AbortSignal.timeout(20000),
    });
  } catch {
    throw new Error('Snapshot RPC request failed or timed out; original file unchanged');
  }
  requireThat(response.ok, `Snapshot RPC failed: HTTP ${response.status}`);
  // Database response is deliberately small. Bound parsing as well as the request timeout.
  let raw;
  try { raw = await response.text(); } catch { throw new Error('Snapshot RPC response read failed'); }
  requireThat(raw.length <= 65536, 'Snapshot RPC response is too large');
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error('Snapshot RPC returned invalid JSON');
  }
}

/**
 * Какой экспорт отдаёт публичная функция прямо сейчас:
 *   'eia-brent-spot'        — миграция 20261207170000 применена: ряд EIA и золото,
 *                             выбывших строк Yahoo нет (целевое состояние B3);
 *   'retired-brent-futures' — функция ещё прежняя: фьючерс BZ=F, индекс S&P 500 и золото, ряда EIA нет
 *                             (публикация обязана отказать, а не публиковать фьючерс);
 *   null                    — неизвестная смесь строк: ни то, ни другое, дефект.
 */
export function snapshotExportState(payload) {
  const ids = new Set((Array.isArray(payload?.rows) ? payload.rows : []).map(row => row?.id).filter(Boolean));
  const eia = ids.has('eia_brent_rbrte_d');
  const futures = ids.has('brent_yahoo_bzf');
  const sp500 = ids.has('sp500_yahoo_gspc');
  if (eia && !futures && !sp500) return 'eia-brent-spot';
  if (!eia && futures && sp500) return 'retired-brent-futures';
  return null;
}

export async function updateSnapshot({
  file = new URL('../data/snapshot.json', import.meta.url),
  url = process.env.SUPABASE_URL, key = process.env.SNAPSHOT_SUPABASE_READ_KEY,
  fetchImpl = fetch, now = () => new Date(),
} = {}) {
  requireThat(typeof url === 'string' && url.replace(/\/$/, '') === PROJECT_URL,
    'Set SUPABASE_URL to the Market Pulse project URL');
  requireThat(typeof key === 'string' && /^sb_publishable_[A-Za-z0-9_-]+$/.test(key),
    'Set SNAPSHOT_SUPABASE_READ_KEY to the existing publishable key (not service_role/secret)');
  const previous = JSON.parse(await readFile(file, 'utf8'));
  const payload = await fetchStaticSnapshotExport({ url: PROJECT_URL, key, fetchImpl });
  const validated = buildSnapshot(payload, previous, now());
  let revisions = [];
  let revisionAnnotationsAvailable = true;
  try {
    revisions = await fetchSnapshotRevisions({ url: PROJECT_URL, key, fetchImpl, snapshot: validated });
  } catch (error) {
    // Revision lookup is advisory: a missing audit view must not block the
    // independently validated static export or its other instruments.
    revisionAnnotationsAvailable = false;
    console.warn(`Revision annotations unavailable; publishing validated snapshot: ${error.message}`);
  }
  const latest = buildSnapshot({ ...payload, revisions }, previous, now());
  const goldInstrumentId = payload.rows.find(row => goldSeries[row?.id])?.id
    ?? 'gold_api_xau_observed_daily';
  const series = await fetchSnapshotHistory({
    url: PROJECT_URL, key, fetchImpl, snapshot: latest, goldInstrumentId,
  });
  const snapshot = { ...latest, series, ...(revisionAnnotationsAvailable ? {} : { revisionAnnotationsAvailable: false }) };
  const temp = new URL(`.snapshot-${randomUUID()}.tmp`, pathToFileURL(
    typeof file === 'string' ? file : file.pathname,
  ));
  try {
    await writeFile(temp, `${JSON.stringify(snapshot, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
    await rename(temp, file);
  } finally {
    await rm(temp, { force: true });
  }
  return snapshot;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = await updateSnapshot();
    console.log(`Snapshot refreshed: ${result.items.length} validated observations; exportedAt=${result.exportedAt}`);
  } catch (error) {
    // Never print request objects, headers, credentials or API response bodies.
    console.error(`Snapshot refresh stopped: ${error.message}`);
    process.exitCode = 1;
  }
}
