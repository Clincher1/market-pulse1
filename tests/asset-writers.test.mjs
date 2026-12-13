import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { build } from 'esbuild';
import { checkChangeAgainstSeries } from '../supabase/functions/_shared/asset-truth.ts';
const directory = new URL('../.local/writer-tests/', import.meta.url);
await mkdir(directory, { recursive: true });
async function loadWriter(name) {
  const output = new URL(`${name}.mjs`, directory);
  await build({ entryPoints: [`supabase/functions/${name}/index.ts`], outfile: output.pathname,
    bundle: true, platform: 'node', format: 'esm', logLevel: 'silent',
    plugins: [{ name: 'no-server', setup(builder) {
      builder.onResolve({ filter: /observability\.ts$/ }, () => ({ path: 'serve', namespace: 'fixture' }));
      builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: 'export function serveWithErrorReporting(name, handler) { globalThis.__assetWriterHandler = handler; }' }));
    } }],
  });
  return import(output.href);
}
const { makeAsset, fetchGold, fetchSilver, fetchPlatinum, fetchPalladium, fetchEcbEurPair, fetchEiaDaily } = await loadWriter('update-assets');
const handler = globalThis.__assetWriterHandler;
delete globalThis.__assetWriterHandler;
const points = Array.from({ length: 8 }, (_, i) => ({ date: `2026-11-${12 + i}`, value: 3900 - i * 20 }));
points[6].value = 3723.72756; points[7].value = 3666.8714;
function asset(overrides = {}) {
  return makeAsset({ id: 'gold', name: 'Gold', provider: 'gold-api.com + Twelve Data', instrument: 'XAU/USD',
    points, currentPrice: 3567.9, asOf: '2026-11-20T14:45:06Z', updatedAt: '2026-11-20T14:45:08Z',
    formingBarDate: '2026-11-20', format: (n) => `$${n.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}`, ...overrides });
}
test('production row builder: live gold over cached yesterday history uses last close', () => {
  const { row, meta } = asset();
  assert.equal(meta.previous_price, 3666.8714);
  assert.equal(row.change, -2.6991);
  assert.equal(row.spark_dates.at(-1), '2026-11-19');
  assert.equal(row.as_of, '2026-11-20T14:45:06Z');
  assert.equal(checkChangeAgainstSeries(row).ok, true);
  assert.equal(checkChangeAgainstSeries({ ...row, change: -4.1861 }).ok, false);
});
test('same writer works both with forming bar and without live quote', () => {
  assert.equal(asset({ points: [...points, { date: '2026-11-20', value: 3555 }] }).row.change, -2.6991);
  const close = asset({ currentPrice: undefined, asOf: '2026-11-19', formingBarDate: null });
  assert.equal(close.meta.previous_price, 3723.72756);
  assert.equal(close.row.change, -1.5269);
  assert.equal(checkChangeAgainstSeries(close.row).ok, true);
});

test('Brent spot (EIA) price and percent use the same published daily series: no live quote, no futures', () => {
  // 12.2026: фьючерс BZ=F (Yahoo) убран, Brent на сайте — только дневной спот
  // U.S. EIA. Плитка показывает последнюю опубликованную точку, процент — к
  // предыдущей точке того же ряда; живой котировки и формирующегося бара нет.
  const history = Array.from({ length: 9 }, (_, index) => ({
    date: `2026-11-${12 + index}`,
    value: index === 8 ? 92.57 : 90 + index,
  }));
  history.push({ date: '2026-11-23', value: 86.58 });
  const result = makeAsset({
    id: 'brent-spot-eia', name: 'Brent, спот (EIA)', provider: 'U.S. EIA',
    instrument: 'Europe Brent Spot Price FOB, daily (U.S. EIA series RBRTE.D) — не фьючерс BZ=F',
    points: history, updatedAt: '2026-11-24T05:20:07Z', format: value => `$${value.toFixed(2)}`,
  });
  assert.equal(result.row.price, '$86.58');
  assert.equal(result.meta.previous_price, 92.57);
  assert.equal(result.row.change, -6.4708);
  assert.equal(result.row.as_of, '2026-11-23');
  assert.equal(checkChangeAgainstSeries(result.row).ok, true);
  assert.equal(checkChangeAgainstSeries(result.row).checked, true, 'спот EIA сверяется с собственным рядом');
});
test('fresh quote equal to yesterday close is zero, not the preceding daily move', () => {
  const { row } = asset({ currentPrice: points.at(-1).value });
  assert.equal(row.change, 0);
  assert.equal(checkChangeAgainstSeries(row).basis, 'quote');
  assert.equal(checkChangeAgainstSeries(row).ok, true);
});

test('handler: all gated sources are an explained no-op, not an empty 502', async (t) => {
  const { PRICE_SOURCES } = await import('../supabase/functions/_shared/price-sources.ts');
  const previousDeno = globalThis.Deno;
  globalThis.Deno = { env: { get: (key) => key === 'SUPABASE_SERVICE_ROLE_KEY' ? 'fixture-service' : undefined } };
  t.after(() => { if (previousDeno === undefined) delete globalThis.Deno; else globalThis.Deno = previousDeno; });
  const now = new Date();
  const states = PRICE_SOURCES.map((source) => ({ source_id: source.id, last_attempt_at: now.toISOString(),
    last_ok_at: now.toISOString(), last_status: 200, consecutive_failures: 0, paused_until: null,
    requests_today: 1, day: now.toISOString().slice(0, 10), last_error: null }));
  const writes = [];
  t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    const table = new URL(url).pathname.split('/').at(-1);
    assert.ok(['cached_assets', 'asset_source_state', 'source_preferences', 'data_slot_registry'].includes(table), 'No external provider requests');
    if (init.method === 'POST') { writes.push(table); return new Response(null, { status: 204 }); }
    return Response.json(table === 'asset_source_state' ? states : []);
  });
  const response = await handler(new Request('https://example.test/functions/v1/update-assets', {
    headers: { Authorization: 'Bearer fixture-service' },
  }));
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.success, true);
  assert.equal(result.skipped, true);
  assert.equal(result.reason, 'all_sources_gated');
  assert.equal(result.published, false);
  // Одиннадцать планов: восемь прежних минус выбывший слот 1 (фьючерс BZ=F,
  // Yahoo), плюс валютные пары ЕЦБ — EUR/JPY (38) и EUR/GBP (39), плюс
  // энергия EIA — WTI Cushing (40) и Henry Hub (41).
  assert.equal(result.skipped_by_gate.length, 11);
  assert.ok(result.skipped_by_gate.every((slot) => slot.reasons.length > 0));
  assert.equal(result.slots.length, 11);
  assert.ok(result.slots.every((slot) => slot.slot_id !== 'price.brent'), 'фьючерс BZ=F больше не в плане писателя');
  assert.ok(result.slots.some((slot) => slot.slot_id === 'price.brent-spot-eia'));
  assert.deepEqual(result.errors, []);
  assert.deepEqual(writes, ['data_slot_registry']);
});


test('new silver writer: keyless XAG quote is stored in its own daily series', async (t) => {
  const previousDeno = globalThis.Deno;
  globalThis.Deno = { env: { get: key => key === 'SUPABASE_SERVICE_ROLE_KEY' ? 'fixture-service' : undefined } };
  t.after(() => { if (previousDeno === undefined) delete globalThis.Deno; else globalThis.Deno = previousDeno; });
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    const target = String(url);
    calls.push([target, init.method || 'GET', init.body || null]);
    if (target.includes('/api/gold-api?symbol=XAG')) {
      return Response.json({ symbol: 'XAG', currency: 'USD', price: 46.3535, updatedAt: '2026-12-05T05:18:45Z' });
    }
    if (target.includes('/rpc/record_silver_observation')) return new Response(null, { status: 204 });
    if (target.includes('/asset_price_snapshots_v2')) return Response.json([]);
    throw new Error('Unexpected request: ' + target);
  });
  const result = await fetchSilver('2026-12-05T05:18:46Z', true);
  assert.equal(result.row.id, 'silver');
  assert.equal(result.row.price, '$46.35');
  assert.equal(result.row.change, null);
  assert.deepEqual(result.row.sparkline, []);
  assert.equal(result.meta.instrument, 'gold_api_xag_observed_daily');
  assert.equal(result.meta.provider, 'gold-api.com · последние наблюдения UTC, не официальный close');
  assert.equal(result.meta.source_outcomes['gold-api'], 'ok');
  const rpc = calls.find(([url]) => url.includes('/rpc/record_silver_observation'));
  assert.ok(rpc);
  assert.match(rpc[2], /46\.3535/);
  assert.ok(calls.some(([url]) => url.includes('/api/gold-api?symbol=XAG')));
  assert.ok(!calls.some(([url]) => /\/history\/|\/ohlc\//.test(url)));
});


test('platinum and palladium writers keep independent XPT/XPD observations', async (t) => {
  const previousDeno = globalThis.Deno;
  globalThis.Deno = { env: { get: key => key === 'SUPABASE_SERVICE_ROLE_KEY' ? 'fixture-service' : undefined } };
  t.after(() => { if (previousDeno === undefined) delete globalThis.Deno; else globalThis.Deno = previousDeno; });
  const calls = [];
  let activeQuotes = 0;
  let maxActiveQuotes = 0;
  t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    const target = String(url);
    calls.push([target, init.method || 'GET', init.body || null]);
    if (target.includes('/api/gold-api?symbol=XPT') || target.includes('/api/gold-api?symbol=XPD')) {
      activeQuotes += 1;
      maxActiveQuotes = Math.max(maxActiveQuotes, activeQuotes);
      await new Promise(resolve => setTimeout(resolve, 10));
      activeQuotes -= 1;
      if (target.includes('symbol=XPT')) return Response.json({ symbol: 'XPT', currency: 'USD', price: 1250.25, updatedAt: '2026-12-05T05:18:45Z' });
      return Response.json({ symbol: 'XPD', currency: 'USD', price: 1180.75, updatedAt: '2026-12-05T05:18:45Z' });
    }
    if (target.includes('/rpc/record_platinum_observation') || target.includes('/rpc/record_palladium_observation')) return new Response(null, { status: 204 });
    if (target.includes('/asset_price_snapshots_v2')) return Response.json([]);
    throw new Error('Unexpected request: ' + target);
  });
  const [platinum, palladium] = await Promise.all([
    fetchPlatinum('2026-12-05T05:18:46Z', true),
    fetchPalladium('2026-12-05T05:18:46Z', true),
  ]);
  assert.equal(platinum.row.id, 'platinum');
  assert.equal(platinum.row.price, '$1,250.25');
  assert.equal(platinum.meta.instrument, 'gold_api_xpt_observed_daily');
  assert.equal(palladium.row.id, 'palladium');
  assert.equal(palladium.row.price, '$1,180.75');
  assert.equal(palladium.meta.instrument, 'gold_api_xpd_observed_daily');
  assert.ok(calls.some(([url]) => url.includes('/api/gold-api?symbol=XPT')));
  assert.ok(calls.some(([url]) => url.includes('/api/gold-api?symbol=XPD')));
  assert.ok(calls.some(([url]) => url.includes('/rpc/record_platinum_observation')));
  assert.ok(calls.some(([url]) => url.includes('/rpc/record_palladium_observation')));
  assert.equal(maxActiveQuotes, 1, 'Gold-API spot quote requests must be serialized');
  assert.ok(!calls.some(([url]) => url.includes('/history/') || url.includes('/ohlc/')));
});

after(() => rm(directory, { recursive: true, force: true }));


test('new gold writer: valid live quote works with zero history, no fake percent or Twelve request', async (t) => {
  const previousDeno = globalThis.Deno;
  globalThis.Deno = { env: { get: key => key === 'SUPABASE_SERVICE_ROLE_KEY' ? 'fixture-service' : undefined } };
  t.after(() => { globalThis.Deno = previousDeno; });
  const calls=[];
  t.mock.method(globalThis,'fetch',async (url,init={})=> {
    calls.push([String(url),init.method || 'GET']);
    if(String(url).includes('/price/XAU')) return Response.json({symbol:'XAU',currency:'USD',price:3500,updatedAt:'2026-10-28T12:00:00Z'});
    if(String(url).includes('/rpc/')) return new Response(null,{status:204});
    return Response.json([]);
  });
  const result=await fetchGold('2026-10-28T12:00:01Z',{publish:true});
  assert.equal(result.row.change,null);
  assert.deepEqual(result.row.sparkline,[]);
  assert.deepEqual(result.row.spark_dates,[]);
  assert.equal(result.row.price,'$3,500.0');
  assert.ok(calls.some(([url,method])=>url.includes('record_gold_observation')&&method==='POST'));
  assert.ok(calls.every(([url])=>!url.includes('twelvedata')));
});
test('XAU retrieval migration keeps first fetch and advances latest retrieved_at on newer quotes', async () => {
  const migration = await readFile(new URL('../supabase/migrations/20261123171000_gold_retrieval_timestamps.sql', import.meta.url), 'utf8');
  assert.match(migration, /ADD COLUMN IF NOT EXISTS first_retrieved_at/);
  assert.match(migration, /first_retrieved_at\s*=\s*retrieved_at\s+WHERE instrument_id = 'gold_api_xau_observed_daily'/);
  assert.match(migration, /retrieved_at=EXCLUDED\.retrieved_at/);
  assert.match(migration, /first_retrieved_at=COALESCE\(old\.first_retrieved_at,old\.retrieved_at\)/);
  assert.match(migration, /price=CASE WHEN old\.price_timestamp < EXCLUDED\.price_timestamp THEN EXCLUDED\.price ELSE old\.price END/);
  assert.doesNotMatch(migration, /WHERE old\.price_timestamp < EXCLUDED\.price_timestamp/);
});

test('new gold shadow reads only; it never records observations', async (t) => {
  const previousDeno=globalThis.Deno;
  globalThis.Deno={env:{get:()=> 'fixture-service'}};
  t.after(()=>{globalThis.Deno=previousDeno;});
  t.mock.method(globalThis,'fetch',async (url,init={})=> {
    assert.notEqual(init.method,'POST');
    if(String(url).includes('/price/XAU')) return Response.json({symbol:'XAU',price:3500,updatedAt:'2026-10-28T12:00:00Z'});
    return Response.json([{instrument_id:'gold_api_xau_observed_daily',observation_date:'2026-10-27',price:3600}]);
  });
  const result=await fetchGold('2026-10-28T12:00:01Z',{publish:false});
  assert.equal(result.row.change,-2.7778);
  assert.deepEqual(result.row.spark_dates,['2026-10-27']);
});

test('EUR/JPY и EUR/GBP: курсы ЕЦБ пишутся как опубликованы, без пересчёта', async () => {
  // 13.12.2026: слоты 38–39. ЕЦБ публикует «единицы валюты за 1 EUR», поэтому
  // значение идёт в плитку как есть; направление фиксирует unit реестра.
  const dates = Array.from({ length: 10 }, (_, index) => `2026-12-${String(index + 1).padStart(2, '0')}`);
  const jpy = [173.1, 173.4, 173.9, 174.25, 175.38, 174.98, 174.42, 174.1, 173.8, 174.42];
  const gbp = [0.836, 0.8355, 0.8351, 0.8349, 0.8339, 0.83418, 0.83505, 0.8344, 0.8341, 0.8351];
  const cubes = dates.map((date, index) =>
    `<Cube time="${date}"><Cube currency="USD" rate="1.1612"/><Cube currency="JPY" rate="${jpy[index]}"/><Cube currency="GBP" rate="${gbp[index]}"/></Cube>`
  ).join('');
  const xml = `<Envelope><Cube><Cube time="2026-12-01">${cubes}</Cube></Cube></Envelope>`;
  let xmlReads = 0;
  const loader = () => { xmlReads += 1; return Promise.resolve(xml); };

  const j = await fetchEcbEurPair('eur-jpy', 'JPY', (value) => value.toFixed(2), '2026-12-10T06:00:00Z', loader);
  assert.equal(j.row.id, 'eur-jpy');
  assert.equal(j.row.price, '174.42', 'иена за евро — как опубликовал ЕЦБ, не обратная величина');
  assert.equal(j.meta.unit, 'JPY per 1 EUR');
  assert.equal(j.meta.history_instrument, 'eurjpy_ecb_daily');
  // Дата наблюдения — сама цена, предыдущая точка (173.80) — база процента.
  assert.equal(j.row.change, 0.3567);
  // Курс ЕЦБ на дату финален, поэтому последняя точка линии совпадает с датой наблюдения.
  assert.equal(j.row.spark_dates.at(-1), '2026-12-10');
  assert.equal(j.row.as_of, '2026-12-10');

  const g = await fetchEcbEurPair('eur-gbp', 'GBP', (value) => value.toFixed(4), '2026-12-10T06:00:00Z', loader);
  assert.equal(g.row.price, '0.8351');
  assert.equal(g.meta.unit, 'GBP per 1 EUR');
  assert.equal(g.meta.history_instrument, 'eurgbp_ecb_daily');
  assert.equal(g.row.change, 0.1199);
  assert.equal(xmlReads, 2, 'файл ЕЦБ читает загрузчик, слоты делят один документ');
});

test('энергия EIA: WTI и Henry Hub в своих строках, история — под своей серией', async (t) => {
  const previousDeno = globalThis.Deno;
  globalThis.Deno = { env: { get: key => key === 'EIA_API_KEY' ? 'fixture-eia-key' : key === 'SUPABASE_SERVICE_ROLE_KEY' ? 'fixture-service' : undefined } };
  t.after(() => { if (previousDeno === undefined) delete globalThis.Deno; else globalThis.Deno = previousDeno; });
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    const target = String(url);
    calls.push([target, init.method || 'GET', init.body ?? null]);
    if (target.includes('api.eia.gov/v2/natural-gas/pri/fut/data/')) {
      const rows = Array.from({ length: 10 }, (_, index) => ({
        period: `2026-12-${String(index + 1).padStart(2, '0')}`,
        series: 'RNGWHHD',
        value: (3.2 - index * 0.02).toFixed(3),
      })).reverse();
      return Response.json({ response: { data: rows } });
    }
    if (target.includes('api.eia.gov/v2/petroleum/pri/spt/data/')) {
      const rows = Array.from({ length: 10 }, (_, index) => ({
        period: `2026-12-${String(index + 1).padStart(2, '0')}`,
        series: 'RWTC',
        value: (61 + index * 0.3).toFixed(2),
      })).reverse();
      return Response.json({ response: { data: rows } });
    }
    if (target.includes('/rpc/record_eia_energy_series')) return new Response(null, { status: 204 });
    throw new Error('Unexpected request: ' + target);
  });

  const wti = await fetchEiaDaily('wti-cushing-eia', '2026-12-10T06:00:00Z', true);
  assert.equal(wti.row.id, 'wti-cushing-eia');
  assert.equal(wti.row.price, '$63.70');
  assert.equal(wti.meta.unit, 'USD per barrel');
  assert.equal(wti.meta.series, 'RWTC.D');
  assert.equal(wti.meta.attribution, 'Source: U.S. Energy Information Administration');

  const hub = await fetchEiaDaily('henry-hub-eia', '2026-12-10T06:00:00Z', true);
  assert.equal(hub.row.id, 'henry-hub-eia');
  assert.equal(hub.row.price, '$3.020');
  assert.equal(hub.meta.unit, 'USD per MMBtu');
  assert.equal(hub.meta.series, 'RNGWHHD.D');

  const bodies = calls.filter(([, , body]) => body).map(([, , body]) => JSON.parse(body));
  assert.deepEqual(bodies.map(body => body.p_series), ['RWTC.D', 'RNGWHHD.D'],
    'каждая серия пишется под своим ключом истории');
});
