// Read-only permission probe. Uses the public site key, never a privileged credential.
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { snapshotExportState, updateSnapshot } from './update-static-snapshot.mjs';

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
//
// Три известных состояния экспорта, и каждое проверяется строго:
//   • миграции 20261207170000 (B3) и 20261209220000 применены — пять
//     инструментов: спот Brent U.S. EIA (RBRTE.D, слот 37) и XAU/XAG/XPT/XPD;
//     выбывших строк Yahoo нет;
//   • применена только B3 — два инструмента (RBRTE.D и золото): так выглядит
//     публичная поверхность до миграции драгоценных металлов, и публикация
//     в этом состоянии обязана отказать (см. ниже);
//   • миграция B3 ещё не применена — прежние три строки (BZ=F, ^GSPC, золото);
//     проба подтверждает, что публичная поверхность ровно такая, без смеси строк.
//
// Состав публикует RPC, а не файл репозитория: проба принимает только целые
// состояния целиком, поэтому неполный набор (четыре строки, лишняя строка,
// смесь рядов) — отказ, а не «почти получилось».
const exportState = snapshotExportState(data);
const symbols = data?.rows?.map(row => row.symbol).sort().join(',');
const provenance = Array.isArray(data?.rows) && data.rows.length > 0
  && data.rows.every(row => typeof row.value === 'string' && typeof row.sourceUrl === 'string' && row.sourceUrl);
const surfaces = {
  'eia-brent-spot': [
    {
      count: 2,
      symbolSets: ['RBRTE.D,XAU', 'RBRTE.D,XAU-USD-SPOT'],
      report: 'two exact instruments (EIA Brent spot, gold) — migration 20261209220000 pending',
    },
    {
      count: 5,
      symbolSets: ['RBRTE.D,XAG,XAU,XPD,XPT', 'RBRTE.D,XAG,XAU-USD-SPOT,XPD,XPT'],
      report: 'five exact instruments (EIA Brent spot, XAU, XAG, XPT, XPD)',
    },
  ],
  'retired-brent-futures': [{
    count: 3,
    symbolSets: ['BZ=F,XAU,^GSPC', 'BZ=F,XAU-USD-SPOT,^GSPC'],
    report: 'three exact legacy instruments — migration 20261207170000 pending',
  }],
};
const matched = (surfaces[exportState] ?? []).find(option =>
  data?.rows?.length === option.count && option.symbolSets.includes(symbols) && provenance);
if (!response.ok || !matched) {
  throw new Error(`Public RPC failed: HTTP ${response.status} (${data?.rows?.map(row => row.id).join(',') || 'no rows'}; ${symbols ?? ''})`);
}
console.log(`PASS public-key RPC: ${matched.report} with numeric strings and provenance`);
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
  const repositorySnapshot = await readFile(new URL('../data/snapshot.json', import.meta.url), 'utf8');
  await writeFile(file, repositorySnapshot);
  const updater = { file, url: base.replace('/rest/v1/', ''), key };
  if (exportState === 'retired-brent-futures') {
    // Ряда EIA в экспорте нет: публикация обязана отказать закрытой дверью —
    // фьючерс BZ=F обратно в снимок не попадает ни при каком раскладе.
    let refusal = null;
    try {
      await updateSnapshot(updater);
    } catch (error) {
      refusal = error;
    }
    if (!refusal || !/Export must contain every contract instrument and no unknown instruments/.test(String(refusal.message))) {
      throw new Error(`Live updater must refuse the pre-migration export, got: ${refusal ? refusal.message : 'a published candidate'}`);
    }
    if (await readFile(file, 'utf8') !== repositorySnapshot) throw new Error('Refused candidate modified the snapshot copy');
    console.log('PASS live updater: refuses the pre-migration export (no EIA row) and leaves the snapshot untouched; apply migration 20261207170000');
  } else {
    // С 09.12.2026 сборщик ожидает пять инструментов (EIA Brent, XAU, XAG, XPT,
    // XPD). Пока миграция 20261209220000 не применена, экспорт отдаёт два ряда,
    // и публикация обязана отказать закрытой дверью — ровно как для состояния
    // до B3. После применения миграции публикуются ровно пять пунктов.
    let candidate = null;
    let refusal = null;
    try {
      candidate = await updateSnapshot(updater);
    } catch (error) {
      refusal = error;
    }
    if (candidate) {
      const published = candidate.items.map(item => item.ticker).sort().join(',');
      if (candidate.items.length !== 5 || published !== 'RBRTE.D,XAG,XAU,XPD,XPT') {
        throw new Error(`Live candidate is incomplete: ${candidate.items.length} items (${published})`);
      }
      console.log('PASS live updater: five published instruments (EIA Brent spot, gold, silver, platinum, palladium); repository snapshot untouched');
    } else {
      if (!/Export must contain every contract instrument and no unknown instruments/.test(String(refusal?.message))) {
        throw new Error(`Live updater must refuse the pre-migration export, got: ${refusal ? refusal.message : 'a published candidate'}`);
      }
      if (await readFile(file, 'utf8') !== repositorySnapshot) throw new Error('Refused candidate modified the snapshot copy');
      console.log('PASS live updater: refuses the two-row export (migration 20261209220000 not applied yet) and leaves the snapshot untouched');
    }
  }
} finally {
  await rm(dir, { recursive: true, force: true });
}
