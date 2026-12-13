import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { build } from 'esbuild';

const text = await readFile(new URL('../src/components/AnalyticsGuide.tsx', import.meta.url), 'utf8');
const methodology = JSON.parse(await readFile(new URL('../src/lib/methodology.json', import.meta.url), 'utf8'));
const snapshot = JSON.parse(await readFile(new URL('../data/snapshot.json', import.meta.url), 'utf8'));
const about = methodology.sections.flatMap(section => section.paragraphs).join('\n');

test('guide covers the actual world assets and keeps stable links', () => {
  for (const name of ['USD/EUR', 'EUR/JPY', 'EUR/GBP', 'Brent', 'WTI', 'Henry Hub', 'золото', 'серебро', 'платина', 'палладий', 'биткоин']) assert.ok(text.includes(name), name);
  for (const id of ['guide-assets', 'guide-russia', 'guide-brief', 'guide-data-quality', 'guide-licenses', 'guide-not-here', 'guide-faq']) assert.ok(text.includes(`id="${id}"`), id);
  assert.doesNotMatch(text, /Семь плиток|Завершённый день не пересчитывается|Время на сайте показывается по Москве/);
  assert.match(text, /источник может пересмотреть/i);
});
test('about describes the static snapshot and distinctions between sources', () => {
  assert.deepEqual(snapshot.items.map(item => item.ticker), ['RBRTE.D', 'XAU', 'XAG', 'XPT', 'XPD']);
  assert.match(about, /XAU, XAG, XPT, XPD/);
  assert.match(about, /GoldPrice\.dev или gold-api\.com/);
  assert.match(about, /Source: BIS/);
  assert.match(about, /Brent EIA — именно дневной спот с задержкой/);
  assert.doesNotMatch(about, /в снимке показывается live-котировка|только спот Brent \(RBRTE.D\) и XAU/);
});

await mkdir('.local/guide-tests', { recursive: true });
await build({ entryPoints: ['src/lib/goldHistory.ts'], outfile: '.local/guide-tests/goldHistory.cjs', bundle: true, platform: 'node', format: 'cjs', alias: { '@': './src' }, logLevel: 'silent' });
const { goldHistoryFromCache } = createRequire(import.meta.url)('../.local/guide-tests/goldHistory.cjs');
const asset = { id: 'gold', name: 'Gold', price: '$3500', change: 1, sparkline: [10, 11, 12], sparkDates: ['2026-12-01', '2026-12-02', '2026-12-03'] };
test('gold graph keeps the cache provider and never labels GoldPrice.dev as gold-api.com', () => {
  const goldprice = goldHistoryFromCache({ ...asset, sourceLabel: 'GoldPrice.dev · XAU/USD spot' }, '2026-12-03');
  assert.equal(goldprice.instrumentId, 'gold_goldprice_xau_spot_daily');
  assert.equal(goldprice.provider, 'GoldPrice.dev');
  assert.equal(goldprice.unfinishedDayExcluded, true);
  assert.deepEqual(goldprice.points.map(p => p.date), ['2026-12-01', '2026-12-02']);
  const api = goldHistoryFromCache({ ...asset, sourceLabel: 'gold-api.com · наши наблюдения' }, '2026-12-04');
  assert.equal(api.instrumentId, 'gold_api_xau_observed_daily');
  assert.equal(api.unfinishedDayExcluded, false);
  for (const patch of [{}, {sourceLabel: 'unknown'}, {sourceLabel: 'GoldPrice.dev gold-api.com'}, {sourceLabel: 'GoldPrice.dev', sparkDates: ['2026-12-01']}, {sourceLabel: 'GoldPrice.dev', sparkDates: ['2026-12-01', '2026-12-01', '2026-12-03']}, {sourceLabel: 'GoldPrice.dev', sparkline: [10, NaN, 12]}]) {
    assert.equal(goldHistoryFromCache({ ...asset, ...patch }, '2026-12-04'), null);
  }
});
