import test from 'node:test';
import assert from 'node:assert/strict';
import handler from '../api/gold-api.js';

function response() {
  return {
    statusCode: 0,
    headers: {},
    body: null,
    setHeader(name, value) { this.headers[name] = value; return this; },
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; return this; },
  };
}

test('Gold-API proxy serves a validated XPT quote with short shared cache', async (t) => {
  const quote = { symbol: 'XPT', currency: 'USD', price: 1250.25, updatedAt: '2026-12-05T07:00:00Z' };
  t.mock.method(globalThis, 'fetch', async () => Response.json(quote));
  const res = response();
  await handler({ method: 'GET', query: { symbol: 'XPT' } }, res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, quote);
  assert.equal(res.headers['Cache-Control'], 'public, s-maxage=60, stale-while-revalidate=30');
});

test('Gold-API proxy rejects unsupported symbols without upstream access', async (t) => {
  let called = false;
  t.mock.method(globalThis, 'fetch', async () => { called = true; return Response.json({}); });
  const res = response();
  await handler({ method: 'GET', query: { symbol: 'BTC' } }, res);
  assert.equal(res.statusCode, 400);
  assert.equal(called, false);
});

test('Gold-API proxy never forwards an invalid upstream quote', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    symbol: 'XPD', currency: 'EUR', price: 1200, updatedAt: '2026-12-05T07:00:00Z',
  }));
  const res = response();
  await handler({ method: 'GET', query: { symbol: 'XPD' } }, res);
  assert.equal(res.statusCode, 502);
  assert.deepEqual(res.body, { error: 'invalid_upstream_quote' });
});
