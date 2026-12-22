import { getLatestBackupStatus } from './backup-age.mjs';

// Independent of GitHub's cron. Only this fixed repository/workflow can run.
export const BACKUP_RECENT_RUNS = 'https://api.github.com/repos/Clincher1/market-pulse1/actions/workflows/backup-history.yml/runs?branch=main&per_page=30';
export const BACKUP_DISPATCH = 'https://api.github.com/repos/Clincher1/market-pulse1/actions/workflows/backup-history.yml/dispatches';
export const BACKUP_RETRY_AGE_MS = 22 * 60 * 60 * 1000;
export const ACTIVE_RUN_WINDOW_MS = 90 * 60 * 1000;
const ACTIVE = new Set(['queued', 'in_progress', 'waiting', 'requested', 'pending']);

/** Query the existing backup verifier before asking GitHub for another run. */
export async function ensureBackup({ fetchImpl = globalThis.fetch, token = '', nowMs = Date.now() } = {}) {
  if (!token || !Number.isFinite(nowMs)) throw new Error('not configured');
  const status = await getLatestBackupStatus({ fetchImpl, token, nowMs });
  if (status.ok && status.ageMs !== null && status.ageMs < BACKUP_RETRY_AGE_MS) {
    return { action: 'fresh', completedAt: status.completedAt };
  }
  const headers = {
    accept: 'application/vnd.github+json',
    authorization: `Bearer ${token}`,
    'x-github-api-version': '2022-11-28',
  };
  const options = { headers, signal: AbortSignal.timeout(15_000) };
  const response = await fetchImpl(BACKUP_RECENT_RUNS, options);
  if (!response.ok) throw new Error('cannot inspect backup runs');
  const data = await response.json();
  if (!Array.isArray(data?.workflow_runs)) throw new Error('invalid backup runs response');
  for (const run of data.workflow_runs) {
    if (run?.head_branch !== 'main' || !['schedule', 'workflow_dispatch'].includes(run?.event) || !ACTIVE.has(run?.status)) continue;
    const started = Date.parse(run.created_at ?? '');
    // Fail closed: an invalid active run timestamp must not create duplicates.
    if (!Number.isFinite(started) || started > nowMs) throw new Error('invalid active backup timestamp');
    if (nowMs - started < ACTIVE_RUN_WINDOW_MS) return { action: 'in_progress' };
  }
  const dispatched = await fetchImpl(BACKUP_DISPATCH, {
    method: 'POST',
    headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify({ ref: 'main' }),
    signal: AbortSignal.timeout(15_000),
  });
  if (dispatched.status !== 204) throw new Error('backup dispatch rejected');
  return { action: 'dispatched' };
}
