import { backupAlertMessage, getLatestBackupStatus } from '../supabase/functions/_shared/backup-age.mjs';

const supabaseUrl = process.env.SUPABASE_URL;
const readKey = process.env.SNAPSHOT_SUPABASE_READ_KEY;
const githubToken = process.env.GITHUB_TOKEN;
const outputPath = process.env.GITHUB_OUTPUT;
const staleAfterMs = 26 * 60 * 60 * 1000;

if (!supabaseUrl || !readKey || !githubToken || !outputPath) {
  throw new Error('Watchdog requires its Supabase read connection, GitHub token, and GitHub output environment.');
}

async function readSiteHealth(query) {
  const url = new URL(`/rest/v1/${query}`, supabaseUrl);
  let response;
  try {
    response = await fetch(url, {
      headers: {
        apikey: readKey,
        authorization: `Bearer ${readKey}`,
        accept: 'application/json',
      },
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new Error('Could not read the site_health rows from Supabase.');
  }

  if (!response.ok) {
    throw new Error(`Supabase site_health query failed with HTTP ${response.status}.`);
  }

  let rows;
  try {
    rows = await response.json();
  } catch {
    throw new Error('Supabase site_health response was not valid JSON.');
  }
  if (!Array.isArray(rows)) throw new Error('Supabase site_health response had an unexpected format.');
  return rows;
}

/** Имена проверок, которые в этой записи selfcheck помечены красными. */
function failingCheckNames(checks) {
  if (!checks || typeof checks !== 'object' || Array.isArray(checks)) return [];
  return Object.entries(checks)
    .filter(([, value]) => value && typeof value === 'object' && value.ok === false)
    .map(([name]) => name);
}

const greenRows = await readSiteHealth('site_health?select=checked_at&ok=eq.true&order=checked_at.desc&limit=1');

const messages = [];
if (greenRows.length === 0) {
  messages.push('selfcheck молчит: последняя зелёная запись отсутствует');
} else {
  const checkedAt = Date.parse(greenRows[0]?.checked_at);
  if (!Number.isFinite(checkedAt)) throw new Error('Latest green site_health row has an invalid checked_at value.');
  if (Date.now() - checkedAt > staleAfterMs) {
    const dateUtc = new Date(checkedAt).toISOString();
    messages.push(`selfcheck молчит: последняя зелёная запись ${dateUtc} (старше 26 часов)`);
  }
}

// Тревога «selfcheck молчит» ничего не говорит о причине: 02–08.12.2026 она
// приходила ежедневно, а красными были одни и те же две проверки. Поэтому к
// сообщению добавляются их имена — иначе непонятно, что именно чинить.
if (messages.length) {
  try {
    const latestRows = await readSiteHealth('site_health?select=checked_at,ok,checks&order=checked_at.desc&limit=1');
    const latest = latestRows[0];
    const failing = failingCheckNames(latest?.checks);
    if (failing.length) {
      const stamp = Number.isFinite(Date.parse(latest?.checked_at)) ? new Date(latest.checked_at).toISOString() : '—';
      messages.push(`последняя запись ${stamp} красная: ${failing.join(', ')}`);
    }
  } catch {
    // Детали — подспорье; сама тревога о молчании важнее и не должна пропасть.
  }
}

const backupStatus = await getLatestBackupStatus({ token: githubToken });
const backupMessage = backupAlertMessage(backupStatus);
if (backupMessage) messages.push(backupMessage);
const message = messages.join('\n');

const delimiter = `WATCHDOG_ALERT_${Date.now()}`;
const lines = [
  `notify=${message ? 'true' : 'false'}`,
  `message<<${delimiter}`,
  message,
  delimiter,
  '',
].join('\n');
const { appendFile } = await import('node:fs/promises');
await appendFile(outputPath, lines, 'utf8');

if (message) console.log('Selfcheck watchdog found a stale health record or backup.');
else console.log('Selfcheck watchdog found fresh health and backup records; no Telegram message is needed.');
