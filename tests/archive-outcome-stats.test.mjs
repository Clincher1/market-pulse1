import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdir } from 'node:fs/promises';
const directory = new URL('../.local/archive-stats-tests/', import.meta.url);
await mkdir(directory, { recursive: true });
const outfile = new URL('stats.mjs', directory).pathname;
await build({ entryPoints: ['src/data/liveMarketMemory.ts'], outfile, bundle: true, platform: 'node', format: 'esm', logLevel: 'silent', plugins: [{ name: 'supabase-read-boundary', setup(b) {
  b.onResolve({ filter: /lib\/supabase$/ }, () => ({ path: 'supabase', namespace: 'fixtures' }));
  b.onLoad({ filter: /.*/, namespace: 'fixtures' }, () => ({ contents: 'export const supabase={};' }));
} }] });
const { normalizeStats } = await import(outfile);
test('all unresolved outcomes include insufficient history, not just the empty pending queue', () => {
  assert.equal(normalizeStats({ forecast_snapshots: 150, evaluated_forecasts: 106, pending_forecasts: 0 }).pendingForecasts, 44);
  assert.equal(normalizeStats({ forecast_snapshots: 150, evaluated_forecasts: 56, pending_forecasts: 94 }).pendingForecasts, 94);
  assert.equal(normalizeStats({ forecast_snapshots: 150, evaluated_forecasts: 150, pending_forecasts: 0 }).pendingForecasts, 0);
});

test('archive labels match the original instruments, not current quote tile suppliers', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('../src/components/MarketMemory.tsx', import.meta.url), 'utf8');
  assert.match(source, /FRED DCOILBRENTEU, спот Brent/);
  assert.doesNotMatch(source, /Yahoo Finance/);
  // S&P 500 выбыл 12.2026: его записи архива не показываются, подписи ряда нет.
  assert.doesNotMatch(source, /FRED SP500/);
  assert.match(source, /RETIRED_ARCHIVE_ASSETS = new Set\(\['sp500'\]\)/);
  assert.match(source, /\.filter\(\(forecast\) => !RETIRED_ARCHIVE_ASSETS\.has\(forecast\.assetKey\)\)/);
});
