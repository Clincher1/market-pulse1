import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, rm } from 'node:fs/promises';
import { build } from 'esbuild';
const directory = new URL('../.local/snapshot-writer-tests/', import.meta.url);
await mkdir(directory, { recursive: true });
async function loadWriter(name) {
  const output = new URL(`${name}.mjs`, directory);
  await build({ entryPoints: [`supabase/functions/${name}/index.ts`], outfile: output.pathname,
    bundle: true, platform: 'node', format: 'esm', logLevel: 'silent',
    plugins: [{ name: 'no-server', setup(builder) {
      builder.onResolve({ filter: /observability\.ts$/ }, () => ({ path: 'serve', namespace: 'fixture' }));
      builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: 'export function serveWithErrorReporting(name, handler) { globalThis.__snapshotHandler = handler; }' }));
    } }],
  });
  return import(output.href);
}
const { snapshotLastObservation, snapshotPriceLabels } = await loadWriter('snapshot-morning');
const handler = globalThis.__snapshotHandler;
delete globalThis.__snapshotHandler;
test('snapshot value and date keep the original paired last index', () => {
  assert.deepEqual(snapshotLastObservation([100, 110], ['2026-11-18', '2026-11-19']), { last: 110, last_date: '2026-11-19' });
  for (const dates of [null, [], ['2026-11-19'], ['2026-11-19', '2026-11-18'], ['2026-11-18', '2026-02-30']]) {
    assert.deepEqual(snapshotLastObservation([100, 110], dates), { last: 110, last_date: null });
  }
  assert.deepEqual(snapshotLastObservation([100, null], ['2026-11-18', '2026-11-19']), { last: null, last_date: null });
});

test('snapshot labels distinguish the cached quote from its dated daily-series point', () => {
  const quote = snapshotPriceLabels('brent-spot-eia', '2026-12-01T00:00:00Z', '2026-12-07T12:50:03Z', 'U.S. EIA');
  assert.equal(quote.price_label, 'Дневная точка официального ряда U.S. EIA на дату наблюдения; живой котировки нет');
  assert.equal(quote.last_label, 'Последняя датированная точка дневного ряда');
  assert.notEqual(quote.price_label, quote.last_label);
  assert.match(snapshotPriceLabels('btc', '2026-11-23T16:47:00Z', '2026-11-23T16:47:05Z', 'Kraken').price_label, /Live-котировка Kraken/);
  assert.match(snapshotPriceLabels('btc', '2026-11-23T00:00:00+00:00', '2026-11-23T05:20:00Z', 'Kraken').price_label, /live-котировка не подтверждена/);
});
function setupHandler(t, { duplicate = false, missingDate = false } = {}) {
  const previous = globalThis.Deno;
  globalThis.Deno = { env: { get: (key) => key === 'SUPABASE_SERVICE_ROLE_KEY' ? 'fixture-service' : undefined } };
  t.after(() => { if (previous === undefined) delete globalThis.Deno; else globalThis.Deno = previous; });
  const writes = [];
  // «brent» (фьючерс BZ=F) и «sp500» — выбывшие строки кэша: в снимок не попадают.
  const assets = ['usd-eur', 'sp500', 'brent', 'brent-spot-eia', 'gold', 'btc'].map((id) => ({ id, name: id, price: '$110', change: 1,
    sparkline: [100, 110], spark_dates: missingDate && id === 'gold' ? [] : ['2026-11-18', '2026-11-19'],
    as_of: '2026-11-20T03:55:00Z', updated_at: '2026-11-20T03:55:00Z',
    source_label: id === 'btc' ? 'Kraken' : id === 'usd-eur' ? 'ECB' : id === 'gold' ? 'gold-api.com' : id === 'brent-spot-eia' ? 'U.S. EIA' : 'Yahoo Finance' }));
  const fetch = t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    const path = new URL(url).pathname;
    if (path === '/api/russia-insights') return Response.json({ markets: [] });
    if (path.endsWith('/cached_tension')) return Response.json([]);
    if (path.endsWith('/cached_assets')) return Response.json(assets);
    if (path.endsWith('/daily_snapshots') && init.method === 'POST') {
      assert.equal(init.headers.get('Prefer'), 'resolution=ignore-duplicates,return=representation');
      writes.push(JSON.parse(init.body));
      return Response.json(duplicate ? [] : [writes[0]]);
    }
    throw Error('Unexpected request');
  });
  return { writes, fetch, request: new Request('https://example.test/snapshot-morning', { headers: { Authorization: 'Bearer fixture-service' } }) };
}
test('full snapshot handler inserts four paired dates without forecasts and skips the retired S&P 500 and BZ=F rows', async (t) => {
  const { writes, request } = setupHandler(t);
  const response = await handler(request);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).inserted, true);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].assets.length, 4);
  assert.equal(writes[0].assets.some((a) => a.id === 'sp500'), false, 'retired S&P 500 cache row is not frozen into the snapshot');
  assert.equal(writes[0].assets.some((a) => a.id === 'brent'), false, 'retired BZ=F futures cache row is not frozen into the snapshot');
  assert.ok(writes[0].assets.every((a) => a.last === 110 && a.last_date === '2026-11-19'));
  assert.ok(writes[0].assets.every((a) => a.price_label && a.last_label && a.price_label !== a.last_label));
  const brent = writes[0].assets.find((a) => a.id === 'brent-spot-eia');
  assert.equal(brent.price, '$110');
  assert.equal(brent.last, 110);
  assert.equal(brent.price_label, 'Дневная точка официального ряда U.S. EIA на дату наблюдения; живой котировки нет');
  assert.equal(brent.last_label, 'Последняя датированная точка дневного ряда');
  const btc = writes[0].assets.find((a) => a.id === 'btc');
  assert.equal(btc.price_label, 'Live-котировка Kraken на момент снимка');
  assert.equal('forecasts' in writes[0], false);
});
test('full handler never overwrites a first daily baseline on retry', async (t) => {
  const { request } = setupHandler(t, { duplicate: true });
  assert.equal((await (await handler(request)).json()).inserted, false);
});
test('full handler refuses to freeze a missing or undated world asset', async (t) => {
  const { writes, request } = setupHandler(t, { missingDate: true });
  const response = await handler(request);
  assert.equal(response.status, 500);
  assert.match((await response.json()).error, /gold/);
  assert.equal(writes.length, 0);
});
test('unauthorized snapshot request has no IO', async (t) => {
  const { writes, fetch } = setupHandler(t);
  assert.equal((await handler(new Request('https://example.test/snapshot-morning'))).status, 401);
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal(writes.length, 0);
});
after(() => rm(directory, { recursive: true, force: true }));
