import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { GOLD_API_PROXY_URL, fetchGoldApiRoute, goldApiTargets } from '../supabase/functions/_shared/gold-api-route.mjs';

const upstream = ticker => `https://api.gold-api.com/price/${ticker}`;

test('Прокси остаётся первым адресом, прямой gold-api.com — запасным', () => {
  for (const ticker of ['XAG', 'XPT', 'XPD']) {
    const { symbol, targets } = goldApiTargets(upstream(ticker));
    assert.equal(symbol, ticker);
    assert.deepEqual(targets, [`${GOLD_API_PROXY_URL}?symbol=${ticker}`, upstream(ticker)]);
    // Запасной адрес — сам источник, а не другая методика и не другой металл.
    assert.match(targets[1], new RegExp(`/price/${ticker}$`));
  }
});

test('Прочие адреса gold-api.com и чужой URL не получают прокси', () => {
  for (const url of [
    'https://api.gold-api.com/price/XAU',
    'https://api.gold-api.com/price/XAG/',
    'https://api.gold-api.com/history/XAG',
    'https://example.test/price/XAG',
    'not a url',
  ]) {
    const { symbol, targets } = goldApiTargets(url);
    assert.equal(symbol, null, url);
    assert.deepEqual(targets, [url], url);
  }
});

test('Свой адрес прокси можно подменить, порядок от этого не меняется', () => {
  const { targets } = goldApiTargets(upstream('XPT'), 'https://example.test/api/gold-api');
  assert.deepEqual(targets, ['https://example.test/api/gold-api?symbol=XPT', upstream('XPT')]);
});

test('Отказ прокси — переход на прямой адрес, данные не теряются', async () => {
  const calls = [];
  const warnings = [];
  const payload = { symbol: 'XAG', price: 43.3025 };
  const result = await fetchGoldApiRoute(upstream('XAG'), async (target) => {
    calls.push(target);
    if (target.startsWith(GOLD_API_PROXY_URL)) throw new Error('502 upstream_unavailable; upstream_status=404');
    return payload;
  }, { warn: (target, error, url) => warnings.push({ target, error: String(error), url }) });
  assert.deepEqual(result, payload);
  assert.deepEqual(calls, [`${GOLD_API_PROXY_URL}?symbol=XAG`, upstream('XAG')]);
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].target, `${GOLD_API_PROXY_URL}?symbol=XAG`);
  assert.match(warnings[0].error, /upstream_status=404/);
});

test('Успешный прокси — прямого запроса нет: запасной путь не создаёт лишней нагрузки', async () => {
  const calls = [];
  const payload = { symbol: 'XPD', price: 892.75 };
  const result = await fetchGoldApiRoute(upstream('XPD'), async (target) => {
    calls.push(target);
    return payload;
  });
  assert.deepEqual(result, payload);
  assert.deepEqual(calls, [`${GOLD_API_PROXY_URL}?symbol=XPD`]);
});

test('Отказали оба адреса — наружу уходит ошибка последнего, а не первого', async () => {
  const calls = [];
  await assert.rejects(
    fetchGoldApiRoute(upstream('XPT'), async (target) => {
      calls.push(target);
      throw new Error(`fail ${calls.length}: ${target}`);
    }),
    /fail 2: https:\/\/api\.gold-api\.com\/price\/XPT/,
  );
  assert.equal(calls.length, 2);
});

test('Адрес без прокси (XAU) не получает второй попытки', async () => {
  const calls = [];
  await assert.rejects(
    fetchGoldApiRoute(upstream('XAU'), async (target) => {
      calls.push(target);
      throw new Error('boom');
    }),
    /boom/,
  );
  assert.deepEqual(calls, [upstream('XAU')]);
});

test('Писатель идёт через маршрут с запасным адресом', async () => {
  const writer = await readFile(new URL('../supabase/functions/update-assets/index.ts', import.meta.url), 'utf8');
  assert.match(writer, /import \{ fetchGoldApiRoute \} from "\.\.\/_shared\/gold-api-route\.mjs";/);
  assert.match(writer, /return await fetchGoldApiRoute\(url, \(target\) => fetchJson\(target, headers\), \{/);
  assert.match(writer, /console\.warn\(`gold-api: \$\{target\} не ответил/);
  // Собственного адреса прокси в писателе нет: он живёт в одном месте.
  assert.equal(writer.includes('const GOLD_API_PROXY_URL'), false);
});

test('gold-api опрашивается раз в 15 минут и не выходит за суточный бюджет', async () => {
  const sources = await readFile(new URL('../supabase/functions/_shared/price-sources.ts', import.meta.url), 'utf8');
  const block = sources.slice(sources.indexOf("id: 'gold-api'"));
  const spec = block.slice(0, block.indexOf('},') + 2);
  assert.match(spec, /minIntervalMinutes: 15,/);
  assert.match(spec, /dailyBudget: 500,/);
  assert.match(spec, /assets: \['gold', 'silver', 'platinum', 'palladium'\]/);
  // Три металла раз в 15 минут: 288 вызовов в сутки — бюджет остаётся с запасом.
  assert.ok(3 * 96 <= 500);
  // Без ключа GoldPrice.dev XAU идёт сюда же: 4 × 96 = 384 — тоже в бюджете.
  assert.ok(4 * 96 <= 500);
});
