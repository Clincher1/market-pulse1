-- Independent backup trigger when GitHub Actions' scheduled event is late.
-- The function verifies the last successful artifact and avoids active runs.
-- GitHub credentials remain in Edge Function Secrets; pg_cron reads only the
-- existing invocation secret and endpoint from Vault. No backup data is changed.
create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;

do $vault$
begin
  if not exists (select 1 from vault.secrets where name = 'backup_workflow_dispatch_url') then
    perform vault.create_secret(
      'https://hekzplfftannlzwvgwwm.supabase.co/functions/v1/dispatch-backup-workflow',
      'backup_workflow_dispatch_url',
      'Supabase Edge Function URL for the history backup scheduling fallback',
      null
    );
  end if;
end;
$vault$;

do $schedule$
declare existing_job_id bigint;
begin
  select jobid into existing_job_id from cron.job where jobname = 'dispatch-history-backup-fallback';
  if existing_job_id is not null then
    perform cron.unschedule(existing_job_id);
  end if;
  perform cron.schedule(
    'dispatch-history-backup-fallback',
    '10 */2 * * *',
    $command$
      select net.http_post(
        url := (select decrypted_secret from vault.decrypted_secrets where name = 'backup_workflow_dispatch_url'),
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret')
        ),
        body := '{}'::jsonb,
        timeout_milliseconds := 70000
      );
    $command$
  );
end;
$schedule$;
