import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { GOLD_API_PROXY_URL, goldApiTargets } from '../supabase/functions/_shared/gold-api-route.mjs';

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

test('Писатель пробует адреса по очереди и падает только после последнего', async () => {
  const writer = await readFile(new URL('../supabase/functions/update-assets/index.ts', import.meta.url), 'utf8');
  assert.match(writer, /import \{ goldApiTargets \} from "\.\.\/_shared\/gold-api-route\.mjs";/);
  assert.match(writer, /const \{ targets \} = goldApiTargets\(url\);/);
  assert.match(writer, /for \(const \[index, target\] of targets\.entries\(\)\)/);
  assert.match(writer, /throw lastError \?\? new Error\(`gold-api: запрос не выполнен: \$\{url\}`\);/);
  // Собственного адреса прокси в писателе больше нет: он живёт в одном месте.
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
