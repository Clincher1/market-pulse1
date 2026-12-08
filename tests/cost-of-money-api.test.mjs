import test from 'node:test';
import assert from 'node:assert/strict';
import handler from '../api/cost-of-money.js';
import { FIXTURE_DATES, curveXml, currentJson } from './fixtures/ust-par-curve.mjs';

// Серверная функция «Стоимость денег»: что она отдаёт браузеру и как себя
// ведёт при отказе издателя. Сеть подменяется: функция получает тексты ответов
// в форме живого издателя (годовой Atom/XML и current.json).

const [d1, d2, d3] = FIXTURE_DATES;

function mockResponse() {
  return {
    headers: {},
    code: null,
    body: null,
    setHeader(name, value) { this.headers[name] = value; },
    status(code) { this.code = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

async function call(req, fetchImpl) {
  const previous = globalThis.fetch;
  globalThis.fetch = fetchImpl;
  try {
    const res = mockResponse();
    await handler(req, res);
    return res;
  } finally {
    globalThis.fetch = previous;
  }
}

const okFetch = ({ xml, json } = {}) => async (url) => {
  if (url.includes('par-yield-curve-rates-')) return new Response(xml ?? curveXml(), { status: 200 });
  if (url.endsWith('/current.json')) return new Response(json ?? currentJson(), { status: 200 });
  throw new Error(`неожидаемый адрес ${url}`);
};

test('успех: 200, снимок кривой, подпись источника, браузеру no-store, краю CDN — 15 минут', async () => {
  const res = await call({ method: 'GET' }, okFetch());
  assert.equal(res.code, 200);
  assert.equal(res.headers['Cache-Control'], 'no-store');
  assert.equal(res.headers['Vercel-CDN-Cache-Control'], 's-maxage=900, stale-while-revalidate=3600');
  assert.equal(res.headers['Content-Type'], 'application/json; charset=utf-8');
  assert.equal(res.body.treasury.asOf, d3);
  assert.equal(res.body.treasury.previousDate, d2);
  assert.equal(res.body.treasury.headline.rate, 5.01);
  assert.equal(res.body.treasury.headline.deltaBp, -7);
  assert.equal(res.body.treasury.tenors.length, 14);
  assert.equal(res.body.treasury.spreads.find((spread) => spread.id === '10y-2y').valueBp, 22);
  assert.equal(res.body.treasury.history.points.at(-1).date, d3);
  assert.deepEqual(res.body.errors, []);
  assert.equal(res.body.source.provider, 'U.S. Department of the Treasury');
  assert.equal(res.body.source.dataset, 'Daily Treasury Par Yield Curve Rates (CMT)');
  assert.match(res.body.source.attribution, /^Source: U\.S\. Department of the Treasury/);
  assert.match(res.body.source.datasetUrl, /field_tdr_date_value=\d{4}/);
  assert.equal(res.body.source.licenceUrl, 'https://fiscaldata.treasury.gov/api-documentation/');
  assert.equal(res.body.source.lawUrl, 'https://www.copyright.gov/title17/92chap1.html#105');
  assert.equal(res.body.source.apiUrls.length, 2);
  assert.match(res.body.source.basis, /Par yield curve \(CMT\)/);
  assert.equal(typeof res.body.generatedAt, 'string');
  assert.ok(Number.isFinite(res.body.elapsed_ms));
  // Запрос идёт с понятным издателю агентом и заголовком accept, а не «из браузера».
  // В фикстуре три наблюдения, поэтому функция догружает и прошлый год (в живом
  // файле к марту наблюдений больше 45, и лишнего запроса нет): запросов 2 или 3.
  const seen = [];
  await call({ method: 'GET' }, async (url, init) => { seen.push(init.headers); return okFetch()(url); });
  assert.ok(seen.length === 2 || seen.length === 3, `запросов к издателю ${seen.length}`);
  for (const headers of seen) {
    assert.match(headers['user-agent'], /^MarketPulse\/1\.0 \(\+https:\/\/market-pulse1-eta\.vercel\.app/);
    assert.match(headers.accept, /application\/xml/);
  }
});

test('HEAD разрешён, POST — 405 с Allow', async () => {
  const head = await call({ method: 'HEAD' }, okFetch());
  assert.equal(head.code, 200);
  const post = await call({ method: 'POST' }, okFetch());
  assert.equal(post.code, 405);
  assert.equal(post.headers.Allow, 'GET, HEAD');
});

test('издатель не ответил: 502 с причиной, короткий кэш края, null вместо кривой — никаких резервных чисел', async () => {
  const failing = async () => { throw new Error('fetch failed'); };
  const res = await call({ method: 'GET' }, failing);
  assert.equal(res.code, 502);
  assert.equal(res.body.treasury, null);
  assert.equal(res.body.errors.length, 1);
  assert.match(res.body.errors[0], /^U\.S\. Department of the Treasury: .*годовой файл \d{4} не прочитан/);
  assert.equal(res.headers['Vercel-CDN-Cache-Control'], 's-maxage=60, stale-while-revalidate=120');
  assert.equal(res.headers['Cache-Control'], 'no-store');
});

test('HTTP 500 издателя не повторяется бесконечно и не подменяется: два запроса к году, затем 502', async () => {
  const urls = [];
  const res = await call({ method: 'GET' }, async (url) => { urls.push(url); return new Response('maintenance', { status: 500 }); });
  assert.equal(res.code, 502);
  assert.match(res.body.errors[0], /HTTP 500/);
  assert.equal(urls.length, 2, 'один повтор на 5xx — и ничего другого');
  assert.ok(urls.every((url) => url.includes('par-yield-curve-rates-')), 'current.json без годового файла не спрашивается');
});

test('наблюдение старше 10 дней — отказ, а не «текущая» кривая трёхнедельной давности', async () => {
  const old = new Date();
  old.setUTCDate(old.getUTCDate() - 30);
  const dates = [0, 1, 2].map((offset) => { const day = new Date(old); day.setUTCDate(day.getUTCDate() + offset); return day.toISOString().slice(0, 10); });
  const res = await call({ method: 'GET' }, okFetch({ xml: curveXml(dates), json: currentJson(dates) }));
  assert.equal(res.code, 502);
  assert.match(res.body.errors[0], /старше 10 дней — издатель не публикует/);
  assert.equal(res.body.treasury, null);
});
