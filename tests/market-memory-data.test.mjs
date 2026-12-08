import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';

/**
 * Слой данных Market Memory v2 (src/data/liveMarketMemory.ts).
 *
 * Проверяется на реальном модуле: единственная подмена — клиент Supabase
 * (граница чтения). Ответы имитируют то, что реально отдаёт PostgREST:
 * numeric приходит строкой, даты — строками, NULL — null.
 *
 * Что здесь важно:
 *   * отсутствующее значение остаётся null и никогда не становится нулём;
 *   * расчёт без значения и значение без расчёта — ошибка контракта;
 *   * чужой инструмент в ответе ряда — ошибка (ряды не склеиваются);
 *   * запросы идут только к представлениям market_memory_*_v2.
 */

const directory = new URL('../.local/market-memory-data-tests/', import.meta.url);
await mkdir(directory, { recursive: true });
const outfile = new URL('data.mjs', directory).pathname;

const SUPABASE_STUB = `
export const supabase = {
  from(table) {
    const state = { table, columns: null, filters: [], orders: [], limit: null };
    globalThis.__memoryCalls.push(state);
    const builder = {
      select(columns) { state.columns = columns; return builder; },
      eq(column, value) { state.filters.push({ op: 'eq', column, value }); return builder; },
      in(column, values) { state.filters.push({ op: 'in', column, values }); return builder; },
      order(column, options) { state.orders.push({ column, options }); return builder; },
      limit(count) { state.limit = count; return builder; },
      then(resolve, reject) {
        const responder = globalThis.__memoryResponder;
        let outcome;
        try {
          outcome = responder ? responder(state) : { data: [], error: null };
        } catch (error) {
          outcome = { data: null, error: { message: error.message } };
        }
        return Promise.resolve(outcome).then(resolve, reject);
      },
    };
    return builder;
  },
};
`;

await build({
  entryPoints: ['src/data/liveMarketMemory.ts'],
  outfile,
  bundle: true,
  platform: 'node',
  format: 'esm',
  logLevel: 'silent',
  alias: { '@': './src' },
  plugins: [{
    name: 'supabase-read-boundary',
    setup(builder) {
      builder.onResolve({ filter: /lib\/supabase$/ }, () => ({ path: 'supabase', namespace: 'fixtures' }));
      builder.onLoad({ filter: /.*/, namespace: 'fixtures' }, () => ({ contents: SUPABASE_STUB }));
    },
  }],
});

const require = createRequire(import.meta.url);
const memory = await import(outfile);
const {
  MarketMemoryContractError,
  DAILY_STALE_AFTER_DAYS,
  OBSERVATION_ROW_LIMIT,
  RETURN_LOOKBACKS,
  fetchMarketMemoryCatalog,
  fetchMarketMemorySeries,
  insufficientHistoryReason,
  instrumentFreshness,
  instrumentTypeLabel,
  normalizeInstrument,
  normalizeObservation,
  normalizeReturn,
  normalizeSummary,
  pluralObservations,
  returnFor,
  unitLabel,
} = memory;

globalThis.__memoryCalls = [];

const instrumentRow = {
  instrument_id: 'gold_goldprice_xau_spot_daily',
  asset_key: 'gold',
  provider: 'goldprice.dev',
  provider_symbol: 'XAU-USD-SPOT',
  display_name: 'Gold spot XAU/USD: GoldPrice.dev spot, 15-minute delayed',
  instrument_type: 'commodity_spot',
  currency: 'USD',
  unit: 'usd_per_troy_ounce',
  frequency: 'daily',
  is_primary: true,
  observation_count: '3',
  first_observation_date: '2026-12-01',
  last_observation_date: '2026-12-03',
  last_observed_at: '2026-12-03T23:59:59.000Z',
  earliest_first_retrieved_at: '2026-12-01T21:05:00.000Z',
  latest_retrieved_at: '2026-12-04T06:12:00.000Z',
  not_official_close_count: '3',
  revised_observation_count: '0',
  source_url: 'https://api.goldprice.dev/v1/bars',
};

const observationRow = {
  instrument_id: 'gold_goldprice_xau_spot_daily',
  asset_key: 'gold',
  provider: 'goldprice.dev',
  instrument_type: 'commodity_spot',
  unit: 'usd_per_troy_ounce',
  currency: 'USD',
  observation_date: '2026-12-03',
  observed_at: '2026-12-03T23:59:59.000Z',
  price: '4055.5000000000',
  close: null,
  previous_price: null,
  source_change_pct: null,
  observation_method: 'daily_bar_close',
  not_official_close: false,
  bar_closed: null,
  source_url: 'https://api.goldprice.dev/v1/bars',
  retrieved_at: '2026-12-04T06:12:00.000Z',
  first_retrieved_at: '2026-12-01T21:05:00.000Z',
  revised_value: null,
  revision_seen_at: null,
};

test('строки PostgREST нормализуются: numeric-строки становятся числами, NULL остаётся NULL', () => {
  const instrument = normalizeInstrument(instrumentRow);
  assert.equal(instrument.observationCount, 3);
  assert.equal(instrument.unit, 'usd_per_troy_ounce');
  assert.equal(instrument.lastObservationDate, '2026-12-03');

  const observation = normalizeObservation(observationRow);
  assert.equal(observation.price, 4055.5);
  assert.equal(observation.close, null);
  assert.equal(observation.previousPrice, null);
  assert.equal(observation.sourceChangePct, null);
  assert.equal(observation.notOfficialClose, false);
  assert.equal(observation.barClosed, null, 'незаписанный маркер остаётся неизвестным, а не false');
});

test('сводка архива нормализуется, а пустая сводка — ошибка контракта', () => {
  const summary = normalizeSummary({
    observations_total: '37', instruments_with_history: '5',
    first_observation_date: '2026-11-12', last_observation_date: '2026-12-04',
    latest_retrieved_at: '2026-12-05T06:12:00.000Z',
    archive_utc_date: '2026-12-05', archive_generated_at: '2026-12-05T06:12:01.000Z',
  });
  assert.equal(summary.observationsTotal, 37);
  assert.equal(summary.instrumentsWithHistory, 5);
  assert.throws(() => normalizeSummary(undefined), MarketMemoryContractError);
  assert.throws(() => normalizeSummary({ observations_total: 'много' }), /observations_total/);
});

test('некорректный ответ источника — ошибка, а не «пустой архив»', () => {
  assert.throws(() => normalizeInstrument({ ...instrumentRow, unit: null }), MarketMemoryContractError);
  assert.throws(() => normalizeInstrument({ ...instrumentRow, observation_count: -1 }), MarketMemoryContractError);
  assert.throws(() => normalizeObservation({ ...observationRow, observation_date: '03.12.2026' }), MarketMemoryContractError);
  assert.throws(() => normalizeObservation({ ...observationRow, price: 'abc' }), MarketMemoryContractError);
  assert.throws(() => normalizeObservation({ ...observationRow, price: '0' }), /неположительной/,
    'ноль не выдаётся за наблюдение');
  assert.throws(() => normalizeObservation({ ...observationRow, observed_at: 'не дата' }), MarketMemoryContractError);
  assert.throws(() => normalizeReturn({ ...observationRow, status: 'maybe' }), MarketMemoryContractError);
});

test('расчёт без значения и значение без расчёта невозможны', () => {
  const base = {
    instrument_id: 'sp500_yahoo_gspc', observation_date: '2026-12-03', lookback_observations: '1',
    base_observation_date: '2026-12-02', base_price: '7000', price: '7100',
  };
  assert.equal(normalizeReturn({ ...base, return_pct: '1.428571', status: 'computed' }).returnPct, 1.428571);
  assert.throws(() => normalizeReturn({ ...base, return_pct: null, status: 'computed' }), MarketMemoryContractError);
  assert.throws(
    () => normalizeReturn({ ...base, base_observation_date: null, base_price: null, return_pct: '0', status: 'insufficient_history' }),
    MarketMemoryContractError,
    'недостаточная история не может иметь return_pct = 0',
  );
  const insufficient = normalizeReturn({
    ...base, base_observation_date: null, base_price: null, return_pct: null, status: 'insufficient_history',
  });
  assert.equal(insufficient.returnPct, null);
  assert.equal(insufficient.baseObservationDate, null);
});

test('единицы и типы инструментов подписываются по реестру, а не по плитке', () => {
  assert.equal(unitLabel('usd_per_troy_ounce'), 'USD за тройскую унцию');
  assert.equal(unitLabel('usd_per_barrel'), 'USD за баррель');
  assert.equal(unitLabel('index_points'), 'пункты индекса');
  assert.equal(unitLabel('index_points_not_usd_per_ounce'), 'пункты индекса (не USD за унцию)');
  assert.equal(unitLabel('usd_per_eur'), 'USD за 1 EUR');
  assert.equal(unitLabel('unknown_unit'), 'unknown_unit', 'неизвестная единица показывается как есть, а не выдумывается');

  assert.equal(instrumentTypeLabel('commodity_spot'), 'спот');
  assert.equal(instrumentTypeLabel('commodity_future'), 'фьючерс ближайшего месяца');
  assert.equal(instrumentTypeLabel('cash_index'), 'индекс (наличный)');
  assert.equal(instrumentTypeLabel('price_index'), 'индекс в пунктах');
  assert.equal(instrumentTypeLabel('fx_reference'), 'справочный курс FX');
  assert.equal(instrumentTypeLabel('ETF'), 'ETF (биржевой фонд)');
  assert.equal(instrumentTypeLabel('something_new'), 'something_new');
});

test('устаревший ряд определяется по дате последнего наблюдения, а не по времени получения', () => {
  const now = new Date('2026-12-05T12:00:00Z');
  const fresh = normalizeInstrument(instrumentRow);
  assert.equal(instrumentFreshness(fresh, now).stale, false);
  assert.equal(instrumentFreshness(fresh, now).daysSinceLastObservation, 2);

  const stale = normalizeInstrument({ ...instrumentRow, last_observation_date: '2026-11-20' });
  const state = instrumentFreshness(stale, now);
  assert.equal(state.stale, true);
  assert.equal(state.daysSinceLastObservation, 15);
  assert.equal(state.thresholdDays, DAILY_STALE_AFTER_DAYS);

  const intraday = normalizeInstrument({ ...instrumentRow, frequency: 'intraday_snapshot' });
  assert.equal(instrumentFreshness(intraday, now).thresholdDays, 2);

  const empty = normalizeInstrument({
    ...instrumentRow, last_observation_date: null, last_observed_at: null, observation_count: '0',
  });
  assert.deepEqual(instrumentFreshness(empty, now), {
    daysSinceLastObservation: null, stale: false, thresholdDays: DAILY_STALE_AFTER_DAYS,
  });
});

test('недостаточная история объясняется словами, а не нулём', () => {
  const series = {
    instrumentId: 'gold_api_xau_observed_daily',
    observations: [{ ...normalizeObservation(observationRow), observationDate: '2026-12-03' }],
    returns: [{
      instrumentId: 'gold_api_xau_observed_daily', observationDate: '2026-12-03', lookbackObservations: 1,
      baseObservationDate: null, basePrice: null, price: 4055.5, returnPct: null, status: 'insufficient_history',
    }],
  };
  assert.match(insufficientHistoryReason(series, 1), /нет ни одного завершённого наблюдения|нужно минимум/);
  assert.match(insufficientHistoryReason(series, 21), /21 наблюдени/);
  assert.equal(returnFor(series, '2026-12-03', 1).status, 'insufficient_history');
  assert.equal(returnFor(series, '2026-12-03', 21), null);

  const computed = {
    instrumentId: 'sp500_yahoo_gspc',
    observations: [{ ...normalizeObservation(observationRow), observationDate: '2026-12-03' }],
    returns: [{
      instrumentId: 'sp500_yahoo_gspc', observationDate: '2026-12-03', lookbackObservations: 1,
      baseObservationDate: '2026-12-02', basePrice: 7000, price: 7100, returnPct: 1.428571, status: 'computed',
    }],
  };
  assert.equal(insufficientHistoryReason(computed, 1), null, 'если расчёт есть — предупреждения нет');
  assert.equal(returnFor(computed, '2026-12-03', 1).returnPct, 1.428571);
  assert.equal(pluralObservations(1), 'наблюдение');
  assert.equal(pluralObservations(21), 'наблюдение');
  assert.equal(pluralObservations(3), 'наблюдения');
  assert.equal(pluralObservations(5), 'наблюдений');
});

test('каталог запрашивается из сводки и реестра контракта, а не из таблиц', async () => {
  globalThis.__memoryCalls = [];
  globalThis.__memoryResponder = (state) => {
    if (state.table === 'market_memory_summary_v2') {
      return {
        data: [{
          observations_total: '37', instruments_with_history: '5', first_observation_date: '2026-11-12',
          last_observation_date: '2026-12-04', latest_retrieved_at: '2026-12-05T06:12:00.000Z',
          archive_utc_date: '2026-12-05', archive_generated_at: '2026-12-05T06:12:01.000Z',
        }],
        error: null,
      };
    }
    if (state.table === 'market_memory_instruments_v2') return { data: [instrumentRow], error: null };
    return { data: null, error: { message: `unexpected table ${state.table}` } };
  };

  const catalog = await fetchMarketMemoryCatalog();
  assert.equal(catalog.instruments.length, 1);
  assert.equal(catalog.summary.observationsTotal, 37);
  assert.deepEqual(
    globalThis.__memoryCalls.map((call) => call.table).sort(),
    ['market_memory_instruments_v2', 'market_memory_summary_v2'],
  );
  assert.ok(globalThis.__memoryCalls.every((call) => !call.columns.includes('*')), 'колонки перечислены явно');
});

test('ряд запрашивается только по своему инструменту, а чужой инструмент в ответе — ошибка', async () => {
  globalThis.__memoryCalls = [];
  const computedRow = {
    instrument_id: 'gold_goldprice_xau_spot_daily', observation_date: '2026-12-03', lookback_observations: '1',
    base_observation_date: '2026-12-02', base_price: '4000', price: '4055.5',
    return_pct: '1.387500', status: 'computed',
  };
  globalThis.__memoryResponder = (state) => {
    if (state.table === 'market_memory_observations_v2') return { data: [observationRow], error: null };
    if (state.table === 'market_memory_returns_v2') return { data: [computedRow], error: null };
    return { data: null, error: { message: `unexpected table ${state.table}` } };
  };

  const series = await fetchMarketMemorySeries('gold_goldprice_xau_spot_daily');
  assert.equal(series.observations.length, 1);
  assert.equal(series.returns.length, 1);
  const instrumentFilters = globalThis.__memoryCalls
    .flatMap((call) => call.filters)
    .filter((filter) => filter.column === 'instrument_id');
  assert.equal(instrumentFilters.length, 2, 'фильтр по инструменту стоит в обоих запросах');
  assert.ok(instrumentFilters.every((filter) => filter.value === 'gold_goldprice_xau_spot_daily'));
  assert.ok(globalThis.__memoryCalls.every((call) => call.limit > 0), 'выборка ограничена');
  assert.equal(OBSERVATION_ROW_LIMIT, 120);
  assert.deepEqual([...RETURN_LOOKBACKS], [1, 21]);

  globalThis.__memoryCalls = [];
  globalThis.__memoryResponder = (state) => (state.table === 'market_memory_observations_v2'
    ? { data: [{ ...observationRow, instrument_id: 'brent_spot_eia_daily' }], error: null }
    : { data: [], error: null });
  await assert.rejects(
    () => fetchMarketMemorySeries('gold_goldprice_xau_spot_daily'),
    /другой инструмент: brent_spot_eia_daily/,
    'ряды разных инструментов не склеиваются',
  );
});

test('ошибка источника превращается в исключение, а не в пустой список', async () => {
  globalThis.__memoryResponder = () => ({ data: null, error: { message: 'permission denied for table market_memory_summary_v2' } });
  await assert.rejects(() => fetchMarketMemoryCatalog(), /permission denied/);

  globalThis.__memoryResponder = () => ({ data: { unexpected: 'object' }, error: null });
  await assert.rejects(() => fetchMarketMemoryCatalog(), MarketMemoryContractError);
});

test('направление валютной пары: значение читается по unit, а не по выбывшему frontend-id', () => {
  // ECB отдаёт USD за 1 EUR. В контракте нет frontend_asset_id, поэтому
  // единственная подпись направления — unit реестра.
  assert.equal(unitLabel('usd_per_eur'), 'USD за 1 EUR');
  assert.equal(unitLabel('eurusd'), 'eurusd', 'неизвестный код единицы отдаётся как есть, а не додумывается');

  const fxRow = {
    instrument_id: 'eurusd_ecb_daily',
    asset_key: 'eurusd',
    provider: 'ECB',
    instrument_type: 'fx_reference',
    unit: 'usd_per_eur',
    currency: 'USD',
    observation_date: '2026-12-05',
    observed_at: '2026-12-05T14:15:00.000Z',
    price: '1.0840000000',
    close: '1.0840000000',
    previous_price: null,
    source_change_pct: null,
    observation_method: null,
    not_official_close: null,
    bar_closed: null,
    source_url: 'https://www.ecb.europa.eu/stats/eurofxref/',
    retrieved_at: '2026-12-05T14:20:00.000Z',
    first_retrieved_at: '2026-12-05T14:20:00.000Z',
  };
  const observation = normalizeObservation(fxRow);
  assert.equal(observation.unit, 'usd_per_eur');
  assert.equal(observation.price, 1.084, 'значение не переворачивается: 1.084 USD за 1 EUR');
  assert.equal(unitLabel(observation.unit), 'USD за 1 EUR');
  assert.equal('frontendAssetId' in observation, false, 'поле, читаемое как обратная пара, из контракта убрано');
});
