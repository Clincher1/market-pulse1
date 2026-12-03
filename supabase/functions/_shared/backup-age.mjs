export const BACKUP_MAX_AGE_MS = 26 * 60 * 60 * 1000;
export const BACKUP_RUNS_API = 'https://api.github.com/repos/Clincher1/market-pulse1/actions/workflows/backup-history.yml/runs?branch=main&status=success&per_page=20';
export const BACKUP_ALLOWED_EVENTS = ['schedule', 'workflow_dispatch'];

export function backupArtifactsApi(runId) {
  return `https://api.github.com/repos/Clincher1/market-pulse1/actions/runs/${encodeURIComponent(String(runId))}/artifacts`;
}

export function assessBackupAge(run, nowMs = Date.now()) {
  if (!run || run.conclusion !== 'success') {
    return {
      ok: false,
      completedAt: null,
      ageMs: null,
      detail: 'No successful production history backup was found.',
    };
  }

  const completedMs = Date.parse(run.updated_at ?? run.created_at ?? '');
  if (!Number.isFinite(completedMs) || completedMs > nowMs) {
    return {
      ok: false,
      completedAt: null,
      ageMs: null,
      detail: 'The latest successful backup has an invalid completion time.',
    };
  }

  const ageMs = nowMs - completedMs;
  const completedAt = new Date(completedMs).toISOString();
  const ageHours = (ageMs / (60 * 60 * 1000)).toFixed(1);
  return {
    ok: ageMs <= BACKUP_MAX_AGE_MS,
    completedAt,
    ageMs,
    detail: `Latest successful history backup completed ${completedAt} (${ageHours} hours ago; limit 26 hours).`,
  };
}

function selectBackupRun(runs) {
  for (const run of runs) {
    if (!run || run.conclusion !== 'success') continue;
    if (run.head_branch !== 'main') continue;
    if (!BACKUP_ALLOWED_EVENTS.includes(run.event)) continue;
    return run;
  }
  return null;
}

export function assessBackupArtifact(run, artifacts) {
  const expectedName = `encrypted-history-${run.id}`;
  const match = artifacts.find((artifact) => artifact && artifact.name === expectedName);
  if (!match) {
    return {
      valid: false,
      detail: artifacts.length === 0
        ? `The latest successful history backup run ${run.id} has no artifacts at all: the expected encrypted archive ${expectedName} is missing.`
        : `The latest successful history backup run ${run.id} has no artifact named ${expectedName}.`,
    };
  }
  if (match.expired !== false) {
    return {
      valid: false,
      detail: match.expired === true
        ? `The expected encrypted archive ${expectedName} is expired.`
        : `The expected encrypted archive ${expectedName} does not confirm expired === false.`,
    };
  }
  if (
    typeof match.size_in_bytes !== 'number'
    || !Number.isFinite(match.size_in_bytes)
    || match.size_in_bytes <= 0
  ) {
    return {
      valid: false,
      detail: match.size_in_bytes === 0
        ? `The expected encrypted archive ${expectedName} is empty (zero size_in_bytes).`
        : `The expected encrypted archive ${expectedName} does not confirm a positive numeric size_in_bytes.`,
    };
  }
  return { valid: true, detail: '' };
}

export async function getLatestBackupStatus({
  fetchImpl = globalThis.fetch,
  token,
  nowMs = Date.now(),
} = {}) {
  if (typeof fetchImpl !== 'function') throw new Error('Fetch is unavailable for the GitHub Actions API.');

  const headers = {
    accept: 'application/vnd.github+json',
    'x-github-api-version': '2022-11-28',
  };
  if (token) headers.authorization = `Bearer ${token}`;
  const request = { headers, signal: AbortSignal.timeout(15_000) };

  let response;
  try {
    response = await fetchImpl(BACKUP_RUNS_API, request);
  } catch {
    throw new Error('Could not query the GitHub backup workflow history.');
  }
  if (!response.ok) throw new Error(`GitHub backup workflow query failed with HTTP ${response.status}.`);

  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new Error('GitHub backup workflow response was not valid JSON.');
  }
  if (!Array.isArray(payload?.workflow_runs)) {
    throw new Error('GitHub backup workflow response had an unexpected format.');
  }

  const run = selectBackupRun(payload.workflow_runs);
  const ageStatus = assessBackupAge(run, nowMs);
  if (!ageStatus.ok) return ageStatus;

  let artifactsResponse;
  try {
    artifactsResponse = await fetchImpl(backupArtifactsApi(run.id), request);
  } catch {
    throw new Error('Could not query the GitHub backup artifacts.');
  }
  if (!artifactsResponse.ok) throw new Error(`GitHub backup artifacts query failed with HTTP ${artifactsResponse.status}.`);

  let artifactsPayload;
  try {
    artifactsPayload = await artifactsResponse.json();
  } catch {
    throw new Error('GitHub backup artifacts response was not valid JSON.');
  }
  if (!Array.isArray(artifactsPayload?.artifacts)) {
    throw new Error('GitHub backup artifacts response had an unexpected format.');
  }

  const artifactStatus = assessBackupArtifact(run, artifactsPayload.artifacts);
  if (!artifactStatus.valid) {
    return {
      ok: false,
      completedAt: ageStatus.completedAt,
      ageMs: ageStatus.ageMs,
      detail: artifactStatus.detail,
    };
  }
  return ageStatus;
}

export function backupAlertMessage(status) {
  if (status.ok) return null;
  const completed = status.completedAt ? ` Last successful run: ${status.completedAt}.` : '';
  return `⚠️ History backup alert: ${status.detail}${completed}`;
}

export function backupTransitionNotification(previous, current) {
  if (!current) return null;
  if (!current.ok && previous?.ok !== false) {
    return `backup_history became unhealthy: ${current.detail}`;
  }
  if (previous?.ok === false && current.ok) {
    return `backup_history recovered: ${current.detail}`;
  }
  return null;
}
