import { ensureBackup } from '../_shared/backup-dispatch.mjs';

function json(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status, headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

Deno.serve(async (request: Request) => {
  if (request.method !== 'POST') return json(405, { error: 'method_not_allowed' });
  const expected = Deno.env.get('CRON_SECRET');
  if (!expected || request.headers.get('x-cron-secret') !== expected) return json(401, { error: 'unauthorized' });
  const token = Deno.env.get('GITHUB_ACTIONS_DISPATCH_TOKEN');
  if (!token) return json(500, { error: 'dispatch_not_configured' });
  try {
    return json(200, await ensureBackup({ token }));
  } catch {
    // No upstream body, token or exception in logs or responses.
    return json(502, { error: 'backup_check_or_dispatch_failed' });
  }
});
