import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  BACKUP_RUNS_API,
  assessBackupAge,
  assessBackupArtifact,
  backupAlertMessage,
  backupArtifactsApi,
  backupTransitionNotification,
  getLatestBackupStatus,
} from '../supabase/functions/_shared/backup-age.mjs';

const nowMs = Date.parse('2026-11-25T19:00:00.000Z');

function runFixture(overrides = {}) {
  return {
    id: 424242,
    conclusion: 'success',
    head_branch: 'main',
    event: 'schedule',
    updated_at: new Date(nowMs - 60 * 60 * 1000).toISOString(),
    ...overrides,
  };
}

function artifactFixture(runId, overrides = {}) {
  return {
    id: 9001,
    name: `encrypted-history-${runId}`,
    expired: false,
    size_in_bytes: 10_510_520,
    ...overrides,
  };
}

function mockFetch({ runs, artifactsByRunId = {}, runsStatus = 200, artifactsStatus = 200, badJsonFor = null, artifactsPayloadOverride = undefined } = {}) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    assert.equal(init.method, undefined, 'the Actions API request must remain read-only');
    const target = String(url);
    if (target === BACKUP_RUNS_API) {
      assert.equal(init.headers.authorization, 'Bearer fixture-github-token');
      calls.push('runs');
      if (badJsonFor === 'runs') return new Response('not json', { status: 200 });
      if (runsStatus !== 200) return new Response('', { status: runsStatus });
      return Response.json({ workflow_runs: runs ?? [] });
    }
    const match = target.match(/\/actions\/runs\/(\d+)\/artifacts$/);
    if (match) {
      assert.equal(init.headers.authorization, 'Bearer fixture-github-token');
      const runId = Number(match[1]);
      calls.push(`artifacts:${runId}`);
      if (badJsonFor === 'artifacts') return new Response('not json', { status: 200 });
      if (artifactsStatus !== 200) return new Response('', { status: artifactsStatus });
      if (artifactsPayloadOverride !== undefined) return Response.json(artifactsPayloadOverride);
      return Response.json({ artifacts: artifactsByRunId[runId] ?? [] });
    }
    throw new Error(`Unexpected fetch URL: ${target}`);
  };
  fetchImpl.calls = calls;
  return fetchImpl;
}

async function statusWith(fixture) {
  return getLatestBackupStatus({
    fetchImpl: mockFetch(fixture),
    token: 'fixture-github-token',
    nowMs,
  });
}

test('1. fresh successful main run with a valid encrypted artifact produces no watchdog alert', async () => {
  const status = await statusWith({
    runs: [runFixture()],
    artifactsByRunId: { 424242: [artifactFixture(424242)] },
  });
  assert.equal(status.ok, true);
  assert.match(status.detail, /limit 26 hours/);
  assert.equal(backupAlertMessage(status), null);
});

test('2. a successful run outside main is not a production backup', async () => {
  const fetchImpl = mockFetch({
    runs: [runFixture({ head_branch: 'codex/some-feature' })],
    artifactsByRunId: { 424242: [artifactFixture(424242)] },
  });
  const status = await getLatestBackupStatus({ fetchImpl, token: 'fixture-github-token', nowMs });
  assert.equal(status.ok, false);
  assert.match(status.detail, /No successful production history backup/);
  assert.deepEqual(fetchImpl.calls, ['runs'], 'artifact lookup must not run for a non-main run');
});

test('3. a successful run with an unexpected event is not counted', async () => {
  const status = await statusWith({
    runs: [runFixture({ event: 'push' })],
    artifactsByRunId: { 424242: [artifactFixture(424242)] },
  });
  assert.equal(status.ok, false);
  assert.match(status.detail, /No successful production history backup/);
});

test('4. a missing artifact makes the latest successful run unhealthy', async () => {
  const status = await statusWith({
    runs: [runFixture()],
    artifactsByRunId: { 424242: [] },
  });
  assert.equal(status.ok, false);
  assert.match(status.detail, /encrypted-history-424242 is missing/);
  assert.doesNotMatch(status.detail, /zero size/, 'a missing artifact must not be reported as a zero-size backup');
  assert.notEqual(backupAlertMessage(status), null);
});

test('5. an expired artifact makes the backup unhealthy', async () => {
  const status = await statusWith({
    runs: [runFixture()],
    artifactsByRunId: { 424242: [artifactFixture(424242, { expired: true })] },
  });
  assert.equal(status.ok, false);
  assert.match(status.detail, /encrypted-history-424242 is expired/);
});

test('6. a zero-size artifact makes the backup unhealthy', async () => {
  const status = await statusWith({
    runs: [runFixture()],
    artifactsByRunId: { 424242: [artifactFixture(424242, { size_in_bytes: 0 })] },
  });
  assert.equal(status.ok, false);
  assert.match(status.detail, /encrypted-history-424242 is empty \(zero size_in_bytes\)/);
});

test('strict expiration 1: an artifact with expired === false is accepted', async () => {
  const status = await statusWith({
    runs: [runFixture()],
    artifactsByRunId: { 424242: [artifactFixture(424242, { expired: false })] },
  });
  assert.equal(status.ok, true);
  assert.equal(backupAlertMessage(status), null);
});

test('strict expiration 2: an artifact with expired === true is rejected', async () => {
  const status = await statusWith({
    runs: [runFixture()],
    artifactsByRunId: { 424242: [artifactFixture(424242, { expired: true })] },
  });
  assert.equal(status.ok, false);
  assert.match(status.detail, /encrypted-history-424242 is expired/);
});

test('strict expiration 3: an artifact without an expired field is rejected', async () => {
  const artifactWithoutExpiredField = { id: 9001, name: 'encrypted-history-424242', size_in_bytes: 10_510_520 };
  assert.equal('expired' in artifactWithoutExpiredField, false);
  const status = await statusWith({
    runs: [runFixture()],
    artifactsByRunId: { 424242: [artifactWithoutExpiredField] },
  });
  assert.equal(status.ok, false);
  assert.match(status.detail, /encrypted-history-424242 does not confirm expired === false/);
});

test('strict expiration 4: an artifact with expired === null is rejected', async () => {
  const status = await statusWith({
    runs: [runFixture()],
    artifactsByRunId: { 424242: [artifactFixture(424242, { expired: null })] },
  });
  assert.equal(status.ok, false);
  assert.match(status.detail, /encrypted-history-424242 does not confirm expired === false/);
});

test('strict expiration 5: an artifact with an unknown expired value is rejected', async () => {
  const status = await statusWith({
    runs: [runFixture()],
    artifactsByRunId: { 424242: [artifactFixture(424242, { expired: 'false' })] },
  });
  assert.equal(status.ok, false);
  assert.match(status.detail, /encrypted-history-424242 does not confirm expired === false/);
});

test('strict size 1: a numeric size of 14003425 is accepted', async () => {
  const status = await statusWith({
    runs: [runFixture()],
    artifactsByRunId: { 424242: [artifactFixture(424242, { size_in_bytes: 14_003_425 })] },
  });
  assert.equal(status.ok, true);
  assert.equal(backupAlertMessage(status), null);
});

test('strict size 2: a string size is rejected without coercion', async () => {
  const status = await statusWith({
    runs: [runFixture()],
    artifactsByRunId: { 424242: [artifactFixture(424242, { size_in_bytes: '14003425' })] },
  });
  assert.equal(status.ok, false);
  assert.match(status.detail, /encrypted-history-424242 does not confirm a positive numeric size_in_bytes/);
  assert.doesNotMatch(status.detail, /zero/, 'an unknown size must not be described as zero');
});

test('strict size 3: boolean true is rejected', async () => {
  const status = await statusWith({
    runs: [runFixture()],
    artifactsByRunId: { 424242: [artifactFixture(424242, { size_in_bytes: true })] },
  });
  assert.equal(status.ok, false);
  assert.match(status.detail, /does not confirm a positive numeric size_in_bytes/);
  assert.doesNotMatch(status.detail, /zero/);
});

test('strict size 4: boolean false is rejected', async () => {
  const status = await statusWith({
    runs: [runFixture()],
    artifactsByRunId: { 424242: [artifactFixture(424242, { size_in_bytes: false })] },
  });
  assert.equal(status.ok, false);
  assert.match(status.detail, /does not confirm a positive numeric size_in_bytes/);
  assert.doesNotMatch(status.detail, /zero/);
});

test('strict size 5: null is rejected', async () => {
  const status = await statusWith({
    runs: [runFixture()],
    artifactsByRunId: { 424242: [artifactFixture(424242, { size_in_bytes: null })] },
  });
  assert.equal(status.ok, false);
  assert.match(status.detail, /does not confirm a positive numeric size_in_bytes/);
  assert.doesNotMatch(status.detail, /zero/);
});

test('strict size 6: a missing size field is rejected', async () => {
  const artifactWithoutSize = { id: 9001, name: 'encrypted-history-424242', expired: false };
  assert.equal('size_in_bytes' in artifactWithoutSize, false);
  const status = await statusWith({
    runs: [runFixture()],
    artifactsByRunId: { 424242: [artifactWithoutSize] },
  });
  assert.equal(status.ok, false);
  assert.match(status.detail, /does not confirm a positive numeric size_in_bytes/);
  assert.doesNotMatch(status.detail, /zero/);
});

test('strict size 7: zero is rejected as an empty artifact', async () => {
  const status = await statusWith({
    runs: [runFixture()],
    artifactsByRunId: { 424242: [artifactFixture(424242, { size_in_bytes: 0 })] },
  });
  assert.equal(status.ok, false);
  assert.match(status.detail, /encrypted-history-424242 is empty \(zero size_in_bytes\)/);
});

test('strict size 8: a negative size is rejected', async () => {
  const status = await statusWith({
    runs: [runFixture()],
    artifactsByRunId: { 424242: [artifactFixture(424242, { size_in_bytes: -1 })] },
  });
  assert.equal(status.ok, false);
  assert.match(status.detail, /does not confirm a positive numeric size_in_bytes/);
  assert.doesNotMatch(status.detail, /zero/);
});

test('strict size 9: NaN is rejected in a unit mock', () => {
  const result = assessBackupArtifact({ id: 424242 }, [
    { name: 'encrypted-history-424242', expired: false, size_in_bytes: NaN },
  ]);
  assert.equal(result.valid, false);
  assert.match(result.detail, /does not confirm a positive numeric size_in_bytes/);
  assert.doesNotMatch(result.detail, /zero/);
});

test('strict size 10: Infinity is rejected in a unit mock', () => {
  const result = assessBackupArtifact({ id: 424242 }, [
    { name: 'encrypted-history-424242', expired: false, size_in_bytes: Infinity },
  ]);
  assert.equal(result.valid, false);
  assert.match(result.detail, /does not confirm a positive numeric size_in_bytes/);
  assert.doesNotMatch(result.detail, /zero/);
});

test('7. an artifact with an unexpected name is rejected', async () => {
  const status = await statusWith({
    runs: [runFixture()],
    artifactsByRunId: { 424242: [artifactFixture(424242, { name: 'backup-424242' })] },
  });
  assert.equal(status.ok, false);
  assert.match(status.detail, /no artifact named encrypted-history-424242/);
});

test('8. an artifact name carrying a different run id is rejected', async () => {
  const status = await statusWith({
    runs: [runFixture()],
    artifactsByRunId: { 424242: [artifactFixture(999999, { name: 'encrypted-history-999999' })] },
  });
  assert.equal(status.ok, false);
  assert.match(status.detail, /no artifact named encrypted-history-424242/);
});

test('9. the latest run without an artifact does not fall back to an older archive', async () => {
  const fetchImpl = mockFetch({
    runs: [
      runFixture({ id: 424242 }),
      runFixture({ id: 111111, updated_at: new Date(nowMs - 3 * 60 * 60 * 1000).toISOString() }),
    ],
    artifactsByRunId: {
      424242: [],
      111111: [artifactFixture(111111)],
    },
  });
  const status = await getLatestBackupStatus({ fetchImpl, token: 'fixture-github-token', nowMs });
  assert.equal(status.ok, false, 'an older valid artifact must never substitute the latest run');
  assert.match(status.detail, /run 424242/);
  assert.deepEqual(fetchImpl.calls, ['runs', 'artifacts:424242'], 'only the latest eligible run may be inspected');
});

test('10. a stale successful run stays unhealthy even with a valid artifact', async () => {
  const status = await statusWith({
    runs: [runFixture({ updated_at: new Date(nowMs - 27 * 60 * 60 * 1000).toISOString() })],
    artifactsByRunId: { 424242: [artifactFixture(424242)] },
  });
  assert.equal(status.ok, false);
  assert.match(backupAlertMessage(status), /History backup alert/);
  assert.match(backupAlertMessage(status), /26 hours/);
});

test('11. invalid and future completion times cannot be treated as a fresh backup', () => {
  const invalid = assessBackupAge({ conclusion: 'success', updated_at: 'not-a-date' }, nowMs);
  assert.equal(invalid.ok, false);
  assert.match(invalid.detail, /invalid completion time/);
  const future = assessBackupAge({
    conclusion: 'success',
    updated_at: new Date(nowMs + 60_000).toISOString(),
  }, nowMs);
  assert.equal(future.ok, false);
  assert.notEqual(backupAlertMessage(future), null);
});

test('12. GitHub API failures and malformed responses throw instead of reporting healthy', async () => {
  await assert.rejects(
    getLatestBackupStatus({ fetchImpl: mockFetch({ runsStatus: 503 }), token: 'fixture-github-token', nowMs }),
    /GitHub backup workflow query failed with HTTP 503/,
  );
  await assert.rejects(
    getLatestBackupStatus({ fetchImpl: mockFetch({ badJsonFor: 'runs' }), token: 'fixture-github-token', nowMs }),
    /GitHub backup workflow response was not valid JSON/,
  );
  await assert.rejects(
    getLatestBackupStatus({ fetchImpl: mockFetch({ runs: [runFixture()], artifactsPayloadOverride: { artifacts: 'nope' } }), token: 'fixture-github-token', nowMs }),
    /GitHub backup artifacts response had an unexpected format/,
  );
  await assert.rejects(
    getLatestBackupStatus({ fetchImpl: mockFetch({ runs: [runFixture()], artifactsStatus: 500 }), token: 'fixture-github-token', nowMs }),
    /GitHub backup artifacts query failed with HTTP 500/,
  );
  await assert.rejects(
    getLatestBackupStatus({ fetchImpl: mockFetch({ runs: [runFixture()], badJsonFor: 'artifacts' }), token: 'fixture-github-token', nowMs }),
    /GitHub backup artifacts response was not valid JSON/,
  );
});

test('13. artifact loss transitions to unhealthy and a restored artifact recovers once', async () => {
  const healthy = await statusWith({
    runs: [runFixture()],
    artifactsByRunId: { 424242: [artifactFixture(424242)] },
  });
  const broken = await statusWith({
    runs: [runFixture()],
    artifactsByRunId: { 424242: [] },
  });
  const fixed = await statusWith({
    runs: [runFixture()],
    artifactsByRunId: { 424242: [artifactFixture(424242)] },
  });

  const firstFailure = backupTransitionNotification(healthy, broken);
  assert.match(firstFailure, /became unhealthy/);
  assert.match(firstFailure, /encrypted-history-424242 is missing/);

  const recovery = backupTransitionNotification(broken, fixed);
  assert.match(recovery, /recovered/);
});

test('14. repeated identical statuses do not resend notifications', async () => {
  const healthy = await statusWith({
    runs: [runFixture()],
    artifactsByRunId: { 424242: [artifactFixture(424242)] },
  });
  const broken = await statusWith({
    runs: [runFixture()],
    artifactsByRunId: { 424242: [artifactFixture(424242, { expired: true })] },
  });
  assert.equal(backupTransitionNotification(healthy, healthy), null, 'stable healthy state is quiet');
  assert.equal(backupTransitionNotification(broken, broken), null, 'repeated failure does not resend');
});

test('missing successful backup history produces a watchdog alert', async () => {
  const status = await statusWith({ runs: [] });
  assert.equal(status.ok, false);
  assert.match(backupAlertMessage(status), /History backup alert/);
  assert.match(backupAlertMessage(status), /No successful production history backup/);
});

test('site_health records backup freshness as a named selfcheck result', () => {
  const selfcheck = readFileSync(new URL('../supabase/functions/selfcheck/index.ts', import.meta.url), 'utf8');
  const labels = readFileSync(new URL('../src/lib/checkLabels.ts', import.meta.url), 'utf8');
  assert.match(selfcheck, /check\('backup_history', async \(\) => \{[\s\S]*getLatestBackupStatus\(\)/);
  assert.match(selfcheck, /backupTransitionNotification\(previousChecks\.backup_history, results\.backup_history\)/);
  assert.match(selfcheck, /notifyTelegramFailure\(results, checkedAt, previousChecks\)/);
  assert.match(selfcheck, /checks: results/);
  assert.match(labels, /backup_history:/);
});

test('watchdog workflow grants only Actions read permission and passes its built-in token', () => {
  const workflow = readFileSync(new URL('../.github/workflows/selfcheck-watchdog.yml', import.meta.url), 'utf8');
  assert.match(workflow, /permissions:[\s\S]*?contents: read[\s\S]*?actions: read/);
  assert.match(workflow, /GITHUB_TOKEN: \$\{\{ github\.token \}\}/);
});

test('Actions API targets the verified workflow on main and exact artifact endpoint per run', () => {
  const workflow = readFileSync(new URL('../.github/workflows/backup-history.yml', import.meta.url), 'utf8');
  assert.match(workflow, /name: Verified encrypted history backup/);
  assert.match(workflow, /schedule:/);
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(BACKUP_RUNS_API, /\/actions\/workflows\/backup-history\.yml\/runs\?branch=main&status=success&per_page=20$/);
  assert.doesNotMatch(BACKUP_RUNS_API, /workflows\/\d+\/runs/);
  assert.equal(backupArtifactsApi(424242), 'https://api.github.com/repos/Clincher1/market-pulse1/actions/runs/424242/artifacts');
});
