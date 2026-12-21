# History backup scheduling fallback

GitHub Actions' 03:30 UTC backup schedule can start many hours late. The fallback
is an independent Supabase cron invoking a protected Edge Function every two hours
at minute 10. It checks the existing GitHub backup verifier, including the named,
non-expired, non-empty artifact. If the last verified backup is under 22 hours old,
it does nothing. Otherwise, if no recent queued/running backup is found, it requests
the existing workflow on `main`. Workflow concurrency still applies. A run stuck
for 90 minutes no longer suppresses a retry; a delayed scheduled event can still
arrive later and cause an additional backup. API or parsing errors fail closed and
are not reported as a successful dispatch. The regular selfcheck remains responsible
for monitoring backup age; a dispatch acceptance is not a successful backup.

This is not an SLA: Supabase cron, GitHub API, runner scheduling, credentials, and
the backup itself can fail. The fallback creates only the existing encrypted
public-schema backup, and does not change its 14-day artifact retention or certify
full Supabase recovery. Verify over time, including scheduled-run times, artifact
availability and restore-check results.

## Rollout and rollback (not automatic)

1. Review and merge the change using the normal release process. Deploy the Edge
   Function and confirm that `CRON_SECRET` and the existing
   `GITHUB_ACTIONS_DISPATCH_TOKEN` are configured, and that the token has the
   required GitHub Actions read and workflow dispatch permissions. Do not print them.
2. Apply the exact repository migration through the managed Supabase migration
   process, only after the function is deployed. It creates the Vault endpoint and
   the cron job; it does not write backup data. Verify job configuration and observe
   actual function responses and GitHub runs. The cron SQL's success alone means
   the HTTP request was queued, not that GitHub accepted it or a backup completed.
3. Observe at least several daily cycles; check expected artifact and restore job,
   26-hour selfcheck, and late or duplicate runs. Do not claim reliability from a
   single green execution. Failures leave the existing schedule and alerts in place.
4. To stop the fallback, use a reviewed migration to unschedule only
   `dispatch-history-backup-fallback`; the original GitHub schedule remains.
   Do not remove backups or historical health records as part of rollback.
