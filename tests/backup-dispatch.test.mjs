import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { BACKUP_RUNS_API, backupArtifactsApi } from '../supabase/functions/_shared/backup-age.mjs';
import { ensureBackup, BACKUP_RECENT_RUNS, BACKUP_DISPATCH, BACKUP_RETRY_AGE_MS, ACTIVE_RUN_WINDOW_MS } from '../supabase/functions/_shared/backup-dispatch.mjs';

const nowMs = Date.parse('2026-12-21T12:00:00Z');
const run = (age = 3600000) => ({ id: 123, conclusion: 'success', event: 'schedule', head_branch: 'main', updated_at: new Date(nowMs - age).toISOString() });
const artifact = { name: 'encrypted-history-123', expired: false, size_in_bytes: 123 };
function fixture({ runs = [run()], artifacts = [artifact], active = [], errorAt, dispatchStatus = 204 } = {}) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    if (url === errorAt) return new Response('', { status: 503 });
    if (url === BACKUP_RUNS_API) return Response.json({ workflow_runs: runs });
    if (url === backupArtifactsApi(123)) return Response.json({ artifacts });
    if (url === BACKUP_RECENT_RUNS) return Response.json({ workflow_runs: active });
    if (url === BACKUP_DISPATCH) return new Response(null, { status: dispatchStatus });
    throw new Error('unexpected url');
  };
  return { calls, execute: () => ensureBackup({ fetchImpl, token: 'test-token', nowMs }) };
}
const active = (age = 1000) => ({ head_branch: 'main', event: 'schedule', status: 'queued', created_at: new Date(nowMs - age).toISOString() });

test('fresh verified artifact never dispatches', async () => {
  const f = fixture();
  assert.equal((await f.execute()).action, 'fresh');
  assert.equal(f.calls.length, 2);
});
test('stale backup requests only the fixed main workflow', async () => {
  const f = fixture({ runs: [run(BACKUP_RETRY_AGE_MS)] });
  assert.equal((await f.execute()).action, 'dispatched');
  const call = f.calls.at(-1);
  assert.equal(call.url, BACKUP_DISPATCH);
  assert.equal(call.init.method, 'POST');
  assert.deepEqual(JSON.parse(call.init.body), { ref: 'main' });
});
test('missing, expired or empty artifact is not treated as a fresh backup', async () => {
  for (const artifacts of [[], [{ ...artifact, expired: true }], [{ ...artifact, size_in_bytes: 0 }]]) {
    assert.equal((await fixture({ artifacts }).execute()).action, 'dispatched');
  }
});
test('no successful backup prompts recovery; active recent run prevents duplicates', async () => {
  assert.equal((await fixture({ runs: [] }).execute()).action, 'dispatched');
  const f = fixture({ runs: [], active: [active()] });
  assert.equal((await f.execute()).action, 'in_progress');
  assert.ok(!f.calls.some(c => c.url === BACKUP_DISPATCH));
});
test('a stuck run is retried but unknown timestamps fail closed', async () => {
  assert.equal((await fixture({ runs: [], active: [active(ACTIVE_RUN_WINDOW_MS)] }).execute()).action, 'dispatched');
  await assert.rejects(fixture({ runs: [], active: [{ ...active(), created_at: 'bad' }] }).execute());
});
test('unrelated runs do not block fallback', async () => {
  for (const override of [{ head_branch: 'other' }, { event: 'push' }, { status: 'completed' }]) {
    assert.equal((await fixture({ runs: [], active: [{ ...active(), ...override }] }).execute()).action, 'dispatched');
  }
});
test('API errors fail closed and dispatch rejection is reported', async () => {
  for (const errorAt of [BACKUP_RUNS_API, backupArtifactsApi(123), BACKUP_RECENT_RUNS]) {
    const f = fixture({ runs: [run(BACKUP_RETRY_AGE_MS)], errorAt });
    await assert.rejects(f.execute());
    assert.ok(!f.calls.some(c => c.url === BACKUP_DISPATCH));
  }
  await assert.rejects(fixture({ runs: [], dispatchStatus: 403 }).execute());
  await assert.rejects(ensureBackup({ token: '', nowMs }));
});
test('protected endpoint and migration preserve explicit schedule', () => {
  const endpoint = readFileSync('supabase/functions/dispatch-backup-workflow/index.ts', 'utf8');
  const config = readFileSync('supabase/config.toml', 'utf8');
  const migration = readFileSync('supabase/migrations/20261221121000_backup_dispatch_fallback.sql', 'utf8');
  assert.match(endpoint, /x-cron-secret/);
  assert.match(config, /\[functions\.dispatch-backup-workflow\]\s*verify_jwt = false/);
  assert.match(migration, /'10 \*\/2 \* \* \*'/);
  assert.match(migration, /vault\.decrypted_secrets/);
});
