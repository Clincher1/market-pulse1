import test, { after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { build } from 'esbuild';

const directory = new URL('../.local/asset-history-result-tests/', import.meta.url);
await mkdir(directory, { recursive: true });
const output = new URL('history.cjs', directory);
await build({
  entryPoints: ['src/data/assetPriceHistory.ts'],
  outfile: output.pathname,
  bundle: true,
  platform: 'node',
  format: 'cjs',
  alias: { '@': './src' },
  logLevel: 'silent',
  plugins: [{
    name: 'supabase-history-fixture',
    setup(builder) {
      builder.onResolve({ filter: /lib\/supabase$/ }, () => ({ path: 'supabase', namespace: 'fixture' }));
      builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
        contents: 'export const supabase = { from: (table) => globalThis.__historyFrom(table) };',
      }));
    },
  }],
});
const { fetchAssetPriceHistory, fetchAssetPriceHistoryResult } = createRequire(import.meta.url)(output.pathname);

function installRows(rowsByInstrument, error = null) {
  const calls = [];
  globalThis.__historyFrom = (table) => {
    assert.equal(table, 'asset_price_history_v1');
    let instrumentId = '';
    const query = {
      select() { return this; },
      eq(field, value) {
        if (field === 'instrument_id') {
          instrumentId = value;
          calls.push(value);
        }
        return this;
      },
      order() { return this; },
      limit() {
        return Promise.resolve(error
          ? { data: null, error }
          : { data: rowsByInstrument[instrumentId] ?? [], error: null });
      },
    };
    return query;
  };
  return calls;
}

afterEach(() => {
  delete globalThis.__historyFrom;
});
after(() => rm(directory, { recursive: true, force: true }));

const goldPriceRows = [
  {
    frontend_asset_id: 'gold', instrument_id: 'gold_goldprice_xau_spot_daily',
    provider: 'goldprice.dev', provider_symbol: 'XAU-USD-SPOT',
    observation_date: '2026-11-28', price: 3601.2, close: 3601.2,
    source_url: 'https://api.goldprice.dev/v1/bars?symbol=XAU-USD-SPOT',
    updated_at: '2026-11-28T23:59:00Z',
  },
  {
    frontend_asset_id: 'gold', instrument_id: 'gold_goldprice_xau_spot_daily',
    provider: 'goldprice.dev', provider_symbol: 'XAU-USD-SPOT',
    observation_date: '2026-11-29', price: 3604.8, close: null,
    source_url: 'https://api.goldprice.dev/v1/prices?symbol=XAU-USD-SPOT',
    updated_at: '2026-11-29T23:59:00Z',
  },
];

test('history retains per-point distinction between a closed bar and a latest quote', async () => {
  installRows({ gold_goldprice_xau_spot_daily: goldPriceRows });
  const result = await fetchAssetPriceHistoryResult('gold', 'gold_goldprice_xau_spot_daily');
  assert.equal(result.status, 'ready');
  if (result.status !== 'ready') return;
  assert.equal(result.history.provider, 'goldprice.dev');
  assert.deepEqual(result.history.points.map(point => point.observationType), [
    'daily_close',
    'latest_observation',
  ]);
  assert.match(result.history.points[0].sourceUrl ?? '', /\/v1\/bars/);
  assert.match(result.history.points[1].sourceUrl ?? '', /\/v1\/prices/);
});

test('one valid point is insufficient history, not a load error', async () => {
  installRows({ gold_goldprice_xau_spot_daily: goldPriceRows.slice(0, 1) });
  const result = await fetchAssetPriceHistoryResult('gold', 'gold_goldprice_xau_spot_daily');
  assert.deepEqual(result, { status: 'insufficient_history' });
});

test('a Supabase read failure is reported separately from insufficient history', async () => {
  installRows({}, new Error('database unavailable'));
  const result = await fetchAssetPriceHistoryResult('silver');
  assert.equal(result.status, 'load_error');
});

test('pinning GoldPrice.dev does not silently fall back to the Gold-API series', async () => {
  const goldApiRows = [
    { ...goldPriceRows[0], instrument_id: 'gold_api_xau_observed_daily', provider: 'gold-api', provider_symbol: 'XAU', close: null },
    { ...goldPriceRows[1], instrument_id: 'gold_api_xau_observed_daily', provider: 'gold-api', provider_symbol: 'XAU', close: null },
  ];
  const calls = installRows({
    gold_goldprice_xau_spot_daily: goldPriceRows.slice(0, 1),
    gold_api_xau_observed_daily: goldApiRows,
  });
  const result = await fetchAssetPriceHistoryResult('gold', 'gold_goldprice_xau_spot_daily');
  assert.deepEqual(result, { status: 'insufficient_history' });
  assert.deepEqual(calls, ['gold_goldprice_xau_spot_daily']);
});

test('legacy history API keeps its whole-series fallback for existing consumers', async () => {
  installRows({
    gold_goldprice_xau_spot_daily: goldPriceRows.slice(0, 1),
    gold_api_xau_observed_daily: [
      { ...goldPriceRows[0], instrument_id: 'gold_api_xau_observed_daily', provider: 'gold-api', provider_symbol: 'XAU', close: null },
      { ...goldPriceRows[1], instrument_id: 'gold_api_xau_observed_daily', provider: 'gold-api', provider_symbol: 'XAU', close: null },
    ],
  });
  const history = await fetchAssetPriceHistory('gold');
  assert.equal(history?.instrumentId, 'gold_api_xau_observed_daily');
});
