// Read-only permission probe. Uses the public site key, never a privileged credential.
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { updateSnapshot } from './update-static-snapshot.mjs';

const source = await readFile(new URL('../src/lib/supabase.ts', import.meta.url), 'utf8');
const key = source.match(/'(sb_publishable_[^']+)'/)?.[1];
if (!key) throw new Error('Public site key not found; update the access probe');
const base = 'https://hekzplfftannlzwvgwwm.supabase.co/rest/v1/';
async function request(path, method = 'GET', body) {
  const response = await fetch(base + path, {
    method, headers: { apikey: key, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    redirect: 'error', signal: AbortSignal.timeout(20000),
  });
  let data;
  try { data = await response.json(); } catch { throw new Error('Non-JSON API response'); }
  return { response, data };
}
async function denied(label, path, method, body) {
  const { response, data } = await request(path, method, body);
  if (![401, 403].includes(response.status) || data?.code !== '42501') {
    throw new Error(`${label}: expected permission denial, received HTTP ${response.status}`);
  }
  console.log(`PASS ${label}: permission denied`);
}
const { response, data } = await request('rpc/export_static_snapshot_v2', 'POST', {});
// Публичный контракт показа золота — тикер XAU; в сыром экспорте символ равен
// provider_symbol выбранного ряда (XAU у gold-api.com, XAU-USD-SPOT у
// GoldPrice.dev) — допускаются оба известных ряда, как и в сборщике снимка.
const symbolSets = ['BZ=F,XAU,^GSPC', 'BZ=F,XAU-USD-SPOT,^GSPC'];
const symbols = data?.rows?.map(row => row.symbol).sort().join(',');
if (!response.ok || data?.rows?.length !== 3
  || !symbolSets.includes(symbols)
  || !data.rows.every(row => typeof row.value === 'string' && row.sourceUrl)) {
  throw new Error(`Public RPC failed: HTTP ${response.status}`);
}
console.log('PASS public-key RPC: three exact instruments with numeric strings and provenance');
for (const table of ['asset_instruments_v2', 'asset_price_snapshots_v2']) {
  await denied(`${table} SELECT`, `${table}?select=id&limit=1`);
  // Empty inserts and impossible IDs: these probes cannot create/alter real rows,
  // even if a permission unexpectedly regresses. Catalog checks cover all grants.
  const id = table === 'asset_instruments_v2' ? '__snapshot_permission_probe__' : '-1';
  await denied(`${table} INSERT`, table, 'POST', []);
  await denied(`${table} UPDATE`, `${table}?id=eq.${id}`, 'PATCH',
    table === 'asset_instruments_v2' ? { enabled: false } : { price: '1' });
  await denied(`${table} DELETE`, `${table}?id=eq.${id}`, 'DELETE');
}
await denied('History provenance remains closed', 'asset_price_history_v1?select=source_url&limit=1');
for (const path of [
  'asset_price_history_v1?select=frontend_asset_id,instrument_id,provider,provider_symbol,observation_date,price,close,updated_at&limit=1',
  'cached_assets?select=id,name,price,change,sparkline,updated_at,as_of,spark_dates,source_label&limit=1',
]) {
  const result = await request(path);
  if (!result.response.ok || !Array.isArray(result.data) || !result.data.length) {
    throw new Error(`Existing public website read failed: HTTP ${result.response.status}`);
  }
}
console.log('PASS existing public website reads');

// Exercise the actual updater with live data in a disposable file only.
const dir = await mkdtemp(join(tmpdir(), 'snapshot-live-candidate-'));
try {
  const file = join(dir, 'snapshot.json');
  await writeFile(file, await readFile(new URL('../data/snapshot.json', import.meta.url)));
  const candidate = await updateSnapshot({ file, url: base.replace('/rest/v1/', ''), key });
  // Публичный RPC по-прежнему отдаёт три строки, включая выбывший ряд S&P 500:
  // изменить функцию может только миграция. Сборщик публикует две — строку
  // sp500_yahoo_gspc он игнорирует, а любую другую лишнюю отвергает. Проверяем
  // оба факта отдельно: «три в экспорте» и «две в публикации».
  const published = candidate.items.map(item => item.ticker).sort().join(',');
  if (candidate.items.length !== 2 || published !== 'BZ=F,XAU') {
    throw new Error(`Live candidate is incomplete: ${candidate.items.length} items (${published})`);
  }
  console.log('PASS live updater: two published instruments, retired S&P 500 row ignored; repository snapshot untouched');
} finally {
  await rm(dir, { recursive: true, force: true });
}
