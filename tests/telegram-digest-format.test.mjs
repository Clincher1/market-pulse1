import test from 'node:test';
import assert from 'node:assert/strict';
import { dailyPostText } from '../api/telegram/channel/daily-message.js';

const now = new Date('2026-12-14T06:40:00Z');
const fixture = {
  exportedAt: '2026-12-14T06:30:00Z',
  items: [
    { ticker: 'RBRTE.D', value: '101.36', unit: 'USD за баррель', observedAt: '2026-12-08', source: { name: 'U.S. EIA' } },
    { ticker: 'XAU', value: '3708.69', unit: 'USD за тройскую унцию', observedAt: '2026-12-14T06:05:00Z', source: { name: 'goldprice.dev' } },
  ],
};
const replace = (ticker, patch) => ({ ...fixture, items: fixture.items.map(item => item.ticker === ticker ? { ...item, ...patch } : item) });

test('daily digest never presents delayed Brent as a current quote', () => {
  for (const date of ['2026-12-08', '2026-12-14', '2026-12-01']) {
    const post = dailyPostText(now, replace('RBRTE.D', { observedAt: date }));
    assert.doesNotMatch(post, /101[,.]36/);
    assert.match(post, /<b>Brent<\/b>\nТекущая котировка недоступна/);
    assert.match(post, /EIA публикуются с задержкой/);
    assert.match(post, /Source: U\.S\. Energy Information Administration<\/a>/);
  }
});

test('mobile digest labels fresh gold, snapshot export, and sources', () => {
  const post = dailyPostText(now, fixture);
  assert.match(post, /Снимок выгружен: 14\.12\.2026, 09:30 МСК/);
  assert.match(post, /<b>Золото XAU\/USD<\/b>\n<b>3[\u00a0\u202f ]708,69 USD \/ тр\. унцию<\/b>/);
  assert.match(post, /Время расчёта источника: 14\.12\.2026, 09:05 МСК/);
  assert.match(post, /<a href="https:\/\/goldprice\.dev\/">GoldPrice\.dev<\/a> · задержка 15 минут/);
  assert.match(post, /<a href="https:\/\/market-pulse1-eta\.vercel\.app\/">Открыть Market Pulse →<\/a>/);
  assert.doesNotMatch(post, /<a[^>]*>https?:\/\//);
});

test('invalid, unavailable, old or future gold is explicitly unavailable', () => {
  for (const patch of [
    { observedAt: '2026-12-15T00:00:00Z' },
    { observedAt: '2026-12-14T06:35:00Z' },
    { observedAt: '2026-02-30T01:00:00Z' },
    { observedAt: '2026-12-14' },
    { observedAt: '2026-12-14T04:39:59Z' },
    { value: '' }, { value: '-1' }, { value: 'NaN' },
    { unit: 'RUB за грамм' }, { source: { name: '<b>unknown</b>' } },
  ]) {
    const post = dailyPostText(now, replace('XAU', patch));
    assert.match(post, /Золото XAU\/USD<\/b>\nСвежая котировка недоступна/, JSON.stringify(patch));
    assert.doesNotMatch(post, /3[\u00a0\u202f ]708,69/);
  }
  assert.match(dailyPostText(now, replace('XAU', { observedAt: '2026-12-14T04:40:00Z' })), /708,69/);
  const futureSnapshot = dailyPostText(now, { ...fixture, exportedAt: '2026-12-15T06:30:00Z' });
  assert.match(futureSnapshot, /Время снимка не подтверждено/);
  assert.match(futureSnapshot, /Свежая котировка недоступна/);
});

test('gold-api has its own attribution, without GoldPrice delay', () => {
  const post = dailyPostText(now, replace('XAU', { source: { name: 'gold-api.com' } }));
  assert.match(post, /Время котировки: 14\.12\.2026, 09:05 МСК/);
  assert.match(post, /<a href="https:\/\/gold-api\.com\/">gold-api\.com<\/a>/);
  assert.doesNotMatch(post, /GoldPrice\.dev|задержка 15 минут/);
});
