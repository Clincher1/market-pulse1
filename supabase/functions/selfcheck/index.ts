// Self-check for the whole public contour.
import { goldAccumulating, GOLD_OBSERVED_INSTRUMENT } from "../_shared/gold-observed.ts";
import { serveWithErrorReporting, verifyDsn } from "../_shared/observability.ts";
import { checkChangeAgainstSeries, checkNameMatchesInstrument } from "../_shared/asset-truth.ts";
import { ASSET_CONTRACTS, contractFor, freshnessVerdict, labelMatchesContract, quoteLagVerdict } from "../_shared/data-contract.ts";
import { politenessVerdict } from "../_shared/price-sources.ts";
import { registryVerdict } from "../_shared/slots.ts";
import { findForeignResourceHosts } from "../_shared/loaded-resource-hosts.mjs";
import { publishedSnapshotVerdict } from "../_shared/published-snapshot.mjs";
import { cbrMetalsCheckUrl, publishedCbrMetalsVerdict } from "../_shared/published-cbr-metals.mjs";
import { backupTransitionNotification, getLatestBackupStatus } from "../_shared/backup-age.mjs";
import { selfcheckFailureDelta } from "../_shared/selfcheck-alerts.mjs";
import {
  calculateTensionIndex,
  selectTensionNews,
  tensionNewsQueryParams,
  TENSION_BLOCKED_SOURCES,
  TENSION_MIN_CONFIDENCE as MIN_CONFIDENCE,
  TENSION_MIN_IMPORTANCE as MIN_IMPORTANCE,
  TENSION_MIN_NEWS,
} from "../_shared/tension-sample.mjs";
//
// Two ways in:
//   • pg_cron job 20 calls it every hour at :25 with the shared cron secret;
//   • anyone can call it with the project's public key (that is what the
//     «Проверить сейчас» button on the status page does). Public calls are
//     throttled to one per MANUAL_COOLDOWN_MIN minutes and are recorded with
//     trigger = 'manual', so the hourly record stays clean.
//
// Three things happen with the result:
//   1. it is written to `site_health` — the evidence;
//   2. a red check opens a Linear issue, and it closes itself when the check
//      turns green again;
//   3. where a machine cannot decide, Linear gets a *decision* issue that no
//      automation will close — only a person.
//
// One red check also gets a single retry of the job that should have kept it
// green. Exactly one per run: this is a nudge, not a loop.
//
// The Linear bridge was proven end to end on 2026-10-28: a deliberately broken
// news_fresh threshold made the check fail, the bridge opened issue CLI-5 in
// team «Clincher», and restoring the threshold closed it again with a comment.
//
// The site must be able to prove that it works without a person standing next
// to it. This is that proof.

const SUPABASE_URL = 'https://hekzplfftannlzwvgwwm.supabase.co';
// Адрес сайта берётся из секрета SITE_URL, а не зашит в код. Причина простая:
// после переезда на другой хостинг проверки продолжали бы смотреть на старый
// домен и показывать «всё зелёное» уже не про тот сайт. По умолчанию — текущий
// прод, поэтому без секрета ничего не меняется.
const SITE = (Deno.env.get('SITE_URL') ?? 'https://market-pulse1-eta.vercel.app')
  .trim()
  .replace(/\/+$/, '');
const MANUAL_COOLDOWN_MIN = 5;

const FRESH_NEWS_HOURS = 6;
const FRESH_ASSETS_MINUTES = 45;
const FRESH_FEED_HOURS = 24;
// Порог свежести у каждого ряда свой и живёт в _shared/data-contract.ts.
// Единый порог на все ряды был ошибкой: он сравнивал дневной спот Brent
// (EIA, публикация с отставанием около недели) с курсом ЕЦБ, который
// публикуется раз в сутки, и при этом
// смотрел только на самый свежий ряд из пяти — золото с отставшим на
// одиннадцать часов наблюдением проходило проверку молча.
// Сколько может пройти без новых точек у каждого ряда истории. Это НЕ «задержка
// сайта», а расписание источников: ЦБ публикует курс на дату, RUONIA — на
// следующий день, резервы — раз в неделю (отчётная пятница, публикация на
// следующей неделе). Если поставить всем один порог, проверка будет красной
// каждые выходные по построению.
const HISTORY_MAX_AGE_DAYS: Record<string, number> = {
  // 7 дней на дневные ряды — не «запас на всякий случай», а цена компромисса:
  // с 5 днями проверка краснела бы на длинных праздниках (Новый год, майские),
  // когда закрыты публикации ЦБ, и это была бы ложная тревога.
  // Ряд без новых точек дольше недели — уже поломка, а не календарь.
  // (Ряды Мосбиржи IMOEX/RGBI убраны 12.2026 вместе с их источником.)
  'usd-rub': 7,
  ruonia: 7,
  // Резервы: отчётная пятница, публикация на следующей неделе, плюс запас.
  reserves: 21,
  // Ключевой ставки здесь нет намеренно. Это ступень: точка появляется только
  // в день решения ЦБ, поэтому «возраст последней точки» у неё равен времени с
  // прошлого изменения и может быть любым. Проверять её возрастом — значит
  // краснеть каждый месяц без единой поломки; для неё проверяется наличие ряда.
};
const ASSET_HISTORY_MAX_AGE_DAYS = 7;
// Исключения по рядам: у дневного спота Brent издатель (U.S. EIA) публикует
// точку с отставанием около недели, поэтому семь дней для него — не поломка,
// а расписание. Десять суток совпадают с допуском контракта ряда
// (`maxAsOfAgeMinutes` в _shared/data-contract.ts).
const ASSET_HISTORY_MAX_AGE_DAYS_BY_ASSET: Record<string, number> = { 'brent-spot-eia': 10 };

/**
 * Ключ реестра инструментов для ключа плитки. Совпадают они не всегда: на
 * экране валютная пара называется «usd-eur», «eur-jpy», «eur-gbp», а в реестре
 * — «eurusd», «eurjpy», «eurgbp» (так валюту называет источник). Остальные
 * ряды совпадают буквально.
 */
const REGISTRY_KEY_BY_ASSET: Record<string, string> = {
  'usd-eur': 'eurusd',
  'eur-jpy': 'eurjpy',
  'eur-gbp': 'eurgbp',
};
const MIN_SAMPLE = 20;
const TENSION_TOLERANCE = 2;

const HEAL_TIMEOUT_MS = 25_000;

// Сколько проверка ждёт нашу же функцию Vercel. Ждать надо ДОЛЬШЕ платформенного
// лимита (`maxDuration: 30` в vercel.json у brief-image и russia-insights):
// иначе «Signal timed out» означает не отказ функции, а наше собственное
// «перестал ждать» раньше, чем платформа успела сказать своё слово. 12.12 в
// 02:25 UTC так покраснели сразу две строки (brief_image и ru_insights), и
// Linear получил два High-issue CLI-82/CLI-83, которые через час сами же
// закрылись: функции были живы, медленным был первый ответ. 40 с — это 30 с
// лимита плюс запас, за которым уже точно стоит ответ платформы, а не мы.
const FUNCTION_CALL_TIMEOUT_MS = 40_000;

// Which job is responsible for which red check. One retry, nothing more.
// Проверки, которые нельзя вылечить повторным запуском, сюда не попадают:
// heal() повторяет первую красную запись, и «неизлечимая» строка съедала бы
// попытку у той, которую действительно можно починить.
const HEAL_BY_CHECK: Record<string, string> = {
  assets_fresh: 'update-assets',
  news_fresh: 'update-news-v2',
};

// Признаки телеметрии в разметке. Проверка 10 ловит чужие домены, эта —
// отправку данных куда бы то ни было: собственный счётчик Vercel ходит по
// своему пути на нашем же домене, и доменным фильтром его не поймать.
const TELEMETRY_MARKERS = [
  '/_vercel/insights',
  'vercel-insights',
  'va.vercel-scripts',
  'vitals.vercel',
  'googletagmanager',
  'gtag/js',
  'mc.yandex',
  'metrika',
  'hotjar',
  'clarity.ms',
  'segment.com/analytics',
];

const DIGEST_TITLE = 'Дайджест недели: Market Pulse';

type AnyRecord = Record<string, unknown>;
type Check = { ok: boolean; detail: string };

function serviceKey(): string {
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? Deno.env.get('SERVICE_KEY');
  if (!key) throw new Error('Missing SERVICE_KEY/SUPABASE_SERVICE_ROLE_KEY secret');
  return key;
}

// The browser calls this function straight from the status page button, so the
// preflight OPTIONS request has to be answered and every response has to carry
// the headers.
const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-cron-secret',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function json(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json', ...CORS_HEADERS },
  });
}

async function restJson(path: string, init: RequestInit = {}): Promise<unknown> {
  const key = serviceKey();
  const headers = new Headers(init.headers);
  headers.set('apikey', key);
  headers.set('Authorization', `Bearer ${key}`);
  headers.set('Accept', 'application/json');
  if (init.body) headers.set('Content-Type', 'application/json');
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, { ...init, headers });
  const text = await res.text();
  if (!res.ok) throw new Error(`Supabase REST ${res.status}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}

// Cron and the dashboard button are different callers: the scheduled job and
// the service role may run at any time, everyone else is throttled.
function isPrivileged(req: Request): boolean {
  const auth = req.headers.get('Authorization') ?? '';
  const serviceRole = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? Deno.env.get('SERVICE_KEY') ?? '';
  if (serviceRole && auth === `Bearer ${serviceRole}`) return true;
  const cronSecret = Deno.env.get('CRON_SECRET') ?? '';
  const provided = req.headers.get('x-cron-secret') ?? '';
  if (!cronSecret || !provided || provided.length !== cronSecret.length) return false;
  let diff = 0;
  for (let i = 0; i < cronSecret.length; i++) diff |= provided.charCodeAt(i) ^ cronSecret.charCodeAt(i);
  return diff === 0;
}

const hoursAgo = (iso: string | null | undefined): number | null => {
  if (!iso) return null;
  const ts = Date.parse(iso);
  return Number.isFinite(ts) ? (Date.now() - ts) / 3_600_000 : null;
};

async function check(name: string, run: () => Promise<Check>): Promise<[string, Check]> {
  try {
    return [name, await run()];
  } catch (error) {
    return [name, { ok: false, detail: `ошибка проверки: ${error instanceof Error ? error.message.slice(0, 160) : String(error).slice(0, 160)}` }];
  }
}

// ---------------------------------------------------------------------------
// Self-healing: one nudge at the job that should have kept the check green.
// ---------------------------------------------------------------------------

async function invokeFunction(name: string): Promise<string> {
  try {
    const key = serviceKey();
    const res = await fetch(`${SUPABASE_URL}/functions/v1/${name}`, {
      method: 'POST',
      signal: AbortSignal.timeout(HEAL_TIMEOUT_MS),
      headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: '{}',
    });
    const text = await res.text().catch(() => '');
    return `код ${res.status}${res.ok ? '' : `: ${text.slice(0, 70)}`}`;
  } catch (error) {
    return `не удалось вызвать: ${(error instanceof Error ? error.message : String(error)).slice(0, 70)}`;
  }
}

// At most one attempt per run, on purpose: two red checks must not turn the
// hourly check into a traffic jam of retries.
// Anything that happens after the report is written must not be able to fail
// the run: a missing view or a silent Linear costs a line, not the check.
async function guard(what: string, run: () => Promise<string>): Promise<string> {
  try {
    return await run();
  } catch (error) {
    return `${what} не сработало: ${(error instanceof Error ? error.message : String(error)).slice(0, 100)}`;
  }
}

async function heal(results: Record<string, Check>): Promise<string> {
  const name = Object.keys(HEAL_BY_CHECK).find((key) => results[key] && !results[key].ok);
  if (!name) return '';
  const target = HEAL_BY_CHECK[name];
  return `повторный запуск: ${name} → ${target} (${await invokeFunction(target)})`;
}

// ---------------------------------------------------------------------------
// Linear bridge. Inactive until LINEAR_API_KEY exists, and never allowed to
// break the check itself: every failure is swallowed into the report text.
//
// The key needs read AND write, not just "create issues": the bridge also moves
// a recovered issue to Done and comments on it.
// ---------------------------------------------------------------------------

async function linearGraphql(query: string, variables: AnyRecord): Promise<AnyRecord | null> {
  const key = Deno.env.get('LINEAR_API_KEY') ?? '';
  if (!key) return null;
  const res = await fetch('https://api.linear.app/graphql', {
    method: 'POST',
    signal: AbortSignal.timeout(15000),
    headers: { 'Content-Type': 'application/json', Authorization: key },
    body: JSON.stringify({ query, variables }),
  });
  if (!res.ok) return null;
  const payload = await res.json().catch(() => null) as AnyRecord | null;
  if (!payload || (Array.isArray(payload.errors) && payload.errors.length)) return null;
  return (payload.data as AnyRecord) ?? null;
}

// The team does not have to be configured: without LINEAR_TEAM_ID or
// LINEAR_TEAM_NAME the first available team is used, and its name goes into the
// report — so it is always visible where the issues land and fixable with one
// environment variable.
async function resolveTeam(): Promise<{ id: string; name: string } | null> {
  const wantedId = Deno.env.get('LINEAR_TEAM_ID') ?? '';
  const wantedName = (Deno.env.get('LINEAR_TEAM_NAME') ?? '').trim().toLowerCase();
  const reply = await linearGraphql('query { teams { nodes { id name key } } }', {});
  const nodes = ((((reply?.teams) as AnyRecord)?.nodes) as AnyRecord[]) ?? [];
  if (!nodes.length) return null;
  const pick = (n: AnyRecord): { id: string; name: string } => ({ id: String(n.id), name: String(n.name) });
  const byId = wantedId ? nodes.find((n) => String(n.id) === wantedId) : undefined;
  if (byId) return pick(byId);
  const byName = wantedName
    ? nodes.find((n) => String(n.name).toLowerCase() === wantedName || String(n.key).toLowerCase() === wantedName)
    : undefined;
  if (byName) return pick(byName);
  return pick(nodes[0]);
}

interface LinearCtx {
  teamId: string;
  teamName: string;
  doneStateId: string | null;
  openByTitle: Map<string, string>;
}

async function linearContext(): Promise<LinearCtx | null> {
  if (!Deno.env.get('LINEAR_API_KEY')) return null;
  const team = await resolveTeam();
  if (!team) return null;

  const statesReply = await linearGraphql(
    `query($t:String!){ team(id:$t){ states{ nodes{ id name type } } } }`,
    { t: team.id },
  );
  const stateNodes = ((((statesReply?.team as AnyRecord)?.states) as AnyRecord)?.nodes as AnyRecord[]) ?? [];
  const done = stateNodes.find((s) => s.type === 'completed');

  const openReply = await linearGraphql(
    `query($t:String!){ team(id:$t){ issues(filter:{ state:{ type:{ nin:["completed","canceled"] } } }){ nodes{ id title } } } }`,
    { t: team.id },
  );
  const issueNodes = ((((openReply?.team as AnyRecord)?.issues) as AnyRecord)?.nodes as AnyRecord[]) ?? [];

  return {
    teamId: team.id,
    teamName: team.name,
    doneStateId: done ? String(done.id) : null,
    openByTitle: new Map(issueNodes.map((n) => [String(n.title), String(n.id)])),
  };
}

function linearUnavailable(): string {
  return Deno.env.get('LINEAR_API_KEY')
    ? 'Linear: ключ есть, но команда не видна — проверьте права ключа'
    : 'Linear не подключён';
}

async function createIssue(ctx: LinearCtx, title: string, description: string, priority: number): Promise<string | null> {
  const reply = await linearGraphql(
    `mutation($team:String!,$title:String!,$description:String!,$priority:Int){ issueCreate(input:{ teamId:$team, title:$title, description:$description, priority:$priority }){ success issue{ id } } }`,
    { team: ctx.teamId, title, description, priority },
  );
  const created = reply?.issueCreate as AnyRecord | undefined;
  if (!created?.success) return null;
  const id = String((created.issue as AnyRecord)?.id ?? '');
  if (id) ctx.openByTitle.set(title, id);
  return id || null;
}

async function syncLinear(ctx: LinearCtx | null, results: Record<string, Check>, checkedAt: string): Promise<string> {
  if (!ctx) return linearUnavailable();
  const created: string[] = [];
  const closed: string[] = [];

  for (const [name, value] of Object.entries(results)) {
    const title = `Самопроверка сайта: ${name}`;
    const openId = ctx.openByTitle.get(title);

    if (!value.ok) {
      if (openId) continue; // already tracked, one issue per failing check
      const id = await createIssue(ctx, title, [
        `Проверка \`${name}\` провалилась ${checkedAt} (UTC).`,
        '',
        value.detail,
        '',
        `Отчёт целиком: ${SITE}/#status`,
        'Задача заведена автоматически; закроется сама, когда проверка снова станет зелёной.',
      ].join('\n'), 2);
      if (id) created.push(name);
      continue;
    }

    if (openId && ctx.doneStateId) {
      await linearGraphql(
        `mutation($issue:String!,$body:String!){ commentCreate(input:{ issueId:$issue, body:$body }){ success } }`,
        { issue: openId, body: `Вновь в норме ${checkedAt} (UTC): ${value.detail}` },
      );
      await linearGraphql(
        `mutation($id:String!,$state:String!){ issueUpdate(id:$id, input:{ stateId:$state }){ success } }`,
        { id: openId, state: ctx.doneStateId },
      );
      closed.push(name);
    }
  }

  return `Linear: команда «${ctx.teamName}», заведено ${created.length}, закрыто ${closed.length}`;
}

// ---------------------------------------------------------------------------
// Escalations. A machine can notice; only a person can decide. These issues are
// never closed by automation — that is the whole point.
// ---------------------------------------------------------------------------

async function raiseDecision(ctx: LinearCtx | null, title: string, body: string): Promise<boolean> {
  if (!ctx) return false;
  if (ctx.openByTitle.has(title)) return false; // the question is already asked
  return Boolean(await createIssue(ctx, title, body, 3));
}

// ---------------------------------------------------------------------------
// Weekly digest: one standing issue, one comment a week. Notifications are for
// exceptions; this is for the person who wants to see the trend.
// ---------------------------------------------------------------------------

async function lastCommentHoursAgo(issueId: string): Promise<number | null> {
  const reply = await linearGraphql(
    `query($id:String!){ issue(id:$id){ comments(last:1){ nodes{ createdAt } } } }`,
    { id: issueId },
  );
  const nodes = ((((reply?.issue as AnyRecord)?.comments) as AnyRecord)?.nodes as AnyRecord[]) ?? [];
  return hoursAgo(String(nodes[0]?.createdAt ?? ''));
}

async function weeklyDigest(ctx: LinearCtx | null, now: Date): Promise<string> {
  // Monday, early enough to be the first run of the week.
  if (!ctx || now.getUTCDay() !== 1 || now.getUTCHours() > 3) return '';

  let id = ctx.openByTitle.get(DIGEST_TITLE) ?? null;
  if (!id) {
    id = await createIssue(ctx, DIGEST_TITLE, [
      'Сюда раз в неделю (в понедельник, UTC) сайт пишет сводку: сколько проверок прошло,',
      'сколько было красных, как движется честный счёт прогнозов, какие ленты молчат.',
      '',
      'Задача не закрывается — она накапливает историю. Если сводка не нужна,',
      'закройте задачу и удалите её: новая не заведётся, пока эта открыта.',
    ].join('\n'), 4);
  }
  if (!id) return '';

  const sinceLastComment = await lastCommentHoursAgo(id);
  if (sinceLastComment !== null && sinceLastComment < 24 * 6) return ''; // already wrote this week

  const weekAgo = new Date(now.getTime() - 7 * 86_400_000).toISOString();
  const history = (await restJson(
    `site_health?select=ok,checked_at&checked_at=gte.${encodeURIComponent(weekAgo)}`,
  )) as AnyRecord[];
  const red = history.filter((r) => !r.ok).length;

  const tension = (await restJson('cached_tension?select=value,news_count&id=eq.1')) as AnyRecord[];
  const feeds = (await restJson('news_source_health_v2?select=source_id,created_at&ok=eq.true&created_at=gte.' + encodeURIComponent(weekAgo))) as AnyRecord[];
  const lastFeedRun = new Map<string, number>();
  for (const run of feeds) {
    const id = String(run.source_id ?? '');
    const age = hoursAgo(String(run.created_at ?? ''));
    if (!id || age === null) continue;
    const known = lastFeedRun.get(id);
    if (known === undefined || age < known) lastFeedRun.set(id, age);
  }
  const silent = [...lastFeedRun.entries()]
    .filter(([, age]) => age > FRESH_FEED_HOURS)
    .map(([id]) => id);

  const lines = [
    `**Неделя ${now.toISOString().slice(0, 10)} (UTC)**`,
    '',
    `- Самопроверок: ${history.length}, из них красных: ${red}`,
    `- Индекс напряжённости: ${tension[0]?.value ?? '—'} (${tension[0]?.news_count ?? 0} материалов в окне)`,
    `- Ленты: ${silent.length ? `молчат ${silent.join(', ')}` : `все ${lastFeedRun.size} давали материалы`}`,
    '',
    `Полный отчёт: ${SITE}/#status`,
  ];

  await linearGraphql(
    `mutation($issue:String!,$body:String!){ commentCreate(input:{ issueId:$issue, body:$body }){ success } }`,
    { issue: id, body: lines.join('\n') },
  );
  return 'дайджест недели добавлен в Linear';
}

async function notifyTelegramFailure(
  results: Record<string, Check>,
  checkedAt: string,
  previousChecks: Record<string, Check>,
): Promise<void> {
  const failed = Object.entries(results).filter(([name, value]) => name !== 'backup_history' && !value.ok);
  const failureDelta = selfcheckFailureDelta(results, previousChecks);
  const backupTransition = backupTransitionNotification(previousChecks.backup_history, results.backup_history);
  // Exact same unresolved checks stay quiet. Changed/new failure details and any
  // recovery always notify; there is no periodic repeat marker.
  if (!failureDelta.shouldNotify && !backupTransition) return;

  const token = Deno.env.get('TELEGRAM_BOT_TOKEN') ?? '';
  const chatId = Deno.env.get('TELEGRAM_CHAT_ID') ?? '';
  const lines = failed.map(([name, value]) => `• ${name}: ${value.detail}`);
  for (const name of failureDelta.recovered) lines.push(`✅ ${name}: ошибка устранена`);
  if (backupTransition) lines.push(`• ${backupTransition}`);
  const maxLength = 3900;
  const hasRecovery = failureDelta.recovered.length > 0 || Boolean(backupTransition);
  const backupOnlyRecovery = failed.length === 0 && failureDelta.recovered.length === 0 && Boolean(backupTransition);
  const heading = backupOnlyRecovery
    ? '✅ Резервная копия Market Pulse восстановлена'
    : failed.length === 0 && hasRecovery
      ? '✅ Самопроверка Market Pulse восстановилась'
      : '🚨 Самопроверка Market Pulse завершилась с ошибками';
  let text = `${heading} (${checkedAt}):\n${lines.join('\n')}`;
  if (text.length > maxLength) text = `${text.slice(0, maxLength - 24)}\n… список сокращён`;

  try {
    const response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
      signal: AbortSignal.timeout(10_000),
    });
    const responseText = await response.text();
    let body: AnyRecord | null = null;
    try {
      body = JSON.parse(responseText) as AnyRecord;
    } catch {
      // A non-JSON response still gets logged in full below.
    }
    if (!response.ok || body?.ok !== true) {
      console.error('[selfcheck] Telegram delivery failed; full Telegram response follows:', responseText || '(empty response body)');
    }
  } catch {
    // Fetch errors may include the request URL; it contains the bot token.
    console.error('[selfcheck] Telegram request failed before an HTTP response was received.');
  }
}

serveWithErrorReporting("selfcheck", async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS });

  // ВРЕМЕННЫЙ ЗАМЕР (снимается после настройки классификатора): статистика по
  // связям «событие → актив», чтобы чинить качество оснований по числам, а не
  // на глаз. Наружу отдаются только агрегаты и короткие обрывки.
  if (new URL(req.url).searchParams.get('diagnose') === 'evidence' && isPrivileged(req)) {
    const rows = (await restJson(
      'news_event_classifications_shadow?select=relevance,importance,transmission_channel,impacts,rationale_ru,prompt_version,raw_response' +
        '&status=eq.classified&order=updated_at.desc&limit=400',
    )) as AnyRecord[];
    const flat: AnyRecord[] = [];
    for (const row of rows) {
      const impacts = Array.isArray(row.impacts) ? row.impacts as AnyRecord[] : [];
      for (const impact of impacts) {
        flat.push({
          channel: String(row.transmission_channel ?? ''),
          importance: Number(row.importance ?? 0),
          relevance: Number(row.relevance ?? 0),
          asset: String(impact.asset ?? ''),
          strength: Number(impact.strength ?? 0),
          direction: String(impact.direction ?? ''),
          version: String(row.prompt_version ?? ''),
          link: String(impact.link ?? 'нет поля'),
          why: String(impact.rationale_ru ?? '').slice(0, 70),
        });
      }
    }
    const pairs: Record<string, { n: number; sum: number; weak: number }> = {};
    for (const item of flat) {
      const key = `${item.channel} → ${item.asset}`;
      const bucket = pairs[key] ?? { n: 0, sum: 0, weak: 0 };
      bucket.n += 1;
      bucket.sum += Number(item.strength);
      if (Number(item.importance) <= 5 && Number(item.strength) >= 0.5) bucket.weak += 1;
      pairs[key] = bucket;
    }
    const ranked = Object.entries(pairs)
      .map(([key, value]) => `${key}: ${value.n} шт, средняя сила ${(value.sum / value.n).toFixed(2)}, слабых связей ${value.weak}`)
      .sort((a, b) => b.length - a.length)
      .slice(0, 14);
    const suspicious = flat
      .filter((item) => Number(item.importance) <= 5 && Number(item.strength) >= 0.5)
      .sort((a, b) => Number(b.strength) - Number(a.strength))
      .slice(0, 12)
      .map((item) => `${item.channel} имп.${item.importance} рел.${item.relevance} → ${item.asset} ${item.direction} ${item.strength}: ${item.why}`);
    const byVersion: Record<string, { n: number; direct: number; derived: number; sum: number }> = {};
    for (const item of flat) {
      const key = String(item.version);
      const bucket = byVersion[key] ?? { n: 0, direct: 0, derived: 0, sum: 0 };
      bucket.n += 1;
      if (item.link === 'direct') bucket.direct += 1; else bucket.derived += 1;
      bucket.sum += Number(item.strength);
      byVersion[key] = bucket;
    }
    // The model's full answer is kept in raw_response, so what was proposed and
    // what survived can be compared instead of taken on trust.
    let proposed = 0;
    let droppedAsDerived = 0;
    for (const row of rows) {
      if (!String(row.prompt_version ?? '').includes('v4')) continue;
      const raw = (row.raw_response ?? {}) as Record<string, unknown>;
      const content = typeof raw.content === 'string' ? raw.content : '';
      let rawImpacts: unknown[] = [];
      if (content) {
        try {
          const parsed = JSON.parse(content) as Record<string, unknown>;
          if (Array.isArray(parsed.impacts)) rawImpacts = parsed.impacts;
        } catch { rawImpacts = []; }
      }
      proposed += rawImpacts.length;
      droppedAsDerived += rawImpacts.filter((item) => {
        const value = (item ?? {}) as Record<string, unknown>;
        return String(value.link ?? '') !== 'direct';
      }).length;
    }
    const versions = Object.entries(byVersion).map(([version, value]) =>
      `${version}: связей ${value.n}, прямых ${value.direct}, выводных ${value.derived}, средняя сила ${(value.sum / value.n).toFixed(2)}`);
    const samples = flat
      .filter((item) => String(item.version).includes('v4'))
      .slice(0, 6)
      .map((item) => `${item.link} | ${item.channel} → ${item.asset} ${item.direction} ${item.strength}: ${item.why}`);
    return json({ ok: true, classifications: rows.length, impacts: flat.length, versions, samples, rejected: { proposed, droppedAsDerived }, pairs: ranked, suspicious });
  }

  const privileged = isPrivileged(req);
  const now = new Date();

  let latest: AnyRecord[] = [];
  try {
    latest = (await restJson(
      'site_health?select=checked_at,ok,checks,trigger&order=checked_at.desc&limit=1',
    )) as AnyRecord[];
  } catch {
    latest = [];
  }
  const lastAge = hoursAgo(String(latest[0]?.checked_at ?? ''));
  const previousChecks = (latest[0]?.checks ?? {}) as Record<string, Check>;

  // A public caller gets the stored report back instead of a fresh run when the
  // previous check is recent: the button cannot be used to hammer the database.
  // Linear is still synced here, so rapid presses never leave issues unattended.
  if (!privileged && lastAge !== null && lastAge * 60 < MANUAL_COOLDOWN_MIN) {
    const storedChecks = (latest[0]?.checks ?? {}) as Record<string, Check>;
    const ctx = await linearContext();
    const linear = await syncLinear(ctx, storedChecks, String(latest[0]?.checked_at ?? now.toISOString()));
    return json({
      success: true,
      ok: Boolean(latest[0]?.ok),
      skipped: true,
      detail: `проверка уже запускалась ${(lastAge * 60).toFixed(1)} мин назад (${String(latest[0]?.trigger ?? 'cron')}); повторно можно через ${MANUAL_COOLDOWN_MIN} мин`,
      checked_at: latest[0]?.checked_at ?? null,
      linear,
      checks: storedChecks,
    });
  }

  const since = new Date(Date.now() - 24 * 3_600_000).toISOString();
  const results: Record<string, Check> = {};

  for (const [name, value] of await Promise.all([
    check('backup_history', async () => {
      const backup = await getLatestBackupStatus();
      return { ok: backup.ok, detail: backup.detail };
    }),

    // 1. The index, recomputed here from raw rows, must match what is published.
    check('tension_matches', async () => {
      const published = (await restJson(
        'cached_tension?select=value,news_count,updated_at&id=eq.1',
      )) as AnyRecord[];
      const writerRunAt = new Date(String(published[0]?.updated_at ?? ''));
      if (!Number.isFinite(writerRunAt.getTime())) {
        throw new Error('cached_tension.updated_at is unavailable');
      }
      const params = tensionNewsQueryParams(writerRunAt);
      const rawNews = (await restJson(`cached_news?${params.toString()}`)) as AnyRecord[];
      const rows = selectTensionNews(rawNews);
      const { index: computed } = calculateTensionIndex(rows);
      const value = Number(published[0]?.value ?? 0);
      const diff = Math.abs(value - computed);
      const sampleIsPublishable = rows.length >= TENSION_MIN_NEWS;
      return {
        ok: sampleIsPublishable && diff <= TENSION_TOLERANCE,
        detail: sampleIsPublishable
          ? `опубликовано ${value}, пересчитано ${computed}, расхождение ${diff}, выборка ${rows.length}`
          : `не хватает квалифицированных публикаций для пересчёта: ${rows.length} из ${TENSION_MIN_NEWS}`,
      };
    }),

    // 2. News must keep arriving.
    check('news_fresh', async () => {
      const rows = (await restJson(
        'cached_news?select=published_at&order=published_at.desc&limit=1',
      )) as AnyRecord[];
      const age = hoursAgo(String(rows[0]?.published_at ?? ''));
      return {
        ok: age !== null && age <= FRESH_NEWS_HOURS,
        detail: age === null ? 'нет данных' : `свежему материалу ${age.toFixed(1)} ч`,
      };
    }),

    // 3. The sample must be big enough for the index to mean anything.
    check('sample_size', async () => {
      const rows = (await restJson(
        `cached_news?select=importance,confidence,source&published_at=gte.${encodeURIComponent(since)}&limit=500`,
      )) as AnyRecord[];
      const n = rows.filter(
        (r) =>
          Number(r.importance) >= MIN_IMPORTANCE &&
          Number(r.confidence) >= MIN_CONFIDENCE &&
          !TENSION_BLOCKED_SOURCES.includes(String(r.source ?? '')),
      ).length;
      return { ok: n >= MIN_SAMPLE, detail: `подходящих материалов ${n}` };
    }),

    // 4. Prices must stay current.
    check('assets_fresh', async () => {
      const rows = (await restJson('cached_assets?select=updated_at&order=updated_at.desc&limit=1')) as AnyRecord[];
      const age = hoursAgo(String(rows[0]?.updated_at ?? ''));
      return {
        ok: age !== null && age * 60 <= FRESH_ASSETS_MINUTES,
        detail: age === null ? 'нет данных' : `котировкам ${(age * 60).toFixed(0)} мин`,
      };
    }),

    // 5b. Кэш может быть свежим, а наблюдение — старым: закрытие дня приходит
    //     с задержкой, и «обновлено 5 минут назад» ничего не говорит о том,
    //     за какое число цена. Проверяем именно as_of, а не updated_at.
    // 5b. Свежесть — по контракту каждого ряда, а не по самому свежему из пяти.
    //
    // Прежняя версия смотрела на `updated_at` (время записи в кэш) и на один
    // порог в шесть суток для всех. Из-за этого: (а) золото, у которого момент
    // котировки отставал на одиннадцать часов, проходило проверку молча, и
    // (б) у всех рядов был общий порог, хотя у ЕЦБ расписание — раз в сутки,
    // а у спота Brent — дни (издатель публикует ряд с отставанием). Теперь сравнивается `as_of` каждого ряда с его
    // собственным допустимым возрастом, и в отчёте напечатан смысл даты:
    // «дата закрытия» и «момент котировки» — разные вещи, и путать их нельзя.
    check('assets_asof', async () => {
      const rows = (await restJson('cached_assets?select=id,as_of')) as AnyRecord[];
      if (!rows.length) return { ok: false, detail: 'кэша котировок нет' };
      const now = new Date();
      const verdicts = rows.map((row) => freshnessVerdict({ id: String(row.id ?? ''), as_of: row.as_of ? String(row.as_of) : null }, now));
      const stale = verdicts.filter((item) => !item.ok);
      return {
        ok: stale.length === 0,
        detail: stale.length
          ? `наблюдение старше допустимого: ${stale.map((item) => item.note).join(', ')}`
          : verdicts.map((item) => item.note).join('; '),
      };
    }),

    // 5b-0. Вежливость к источникам: мы не приходим чаще, чем они разрешают.
    //
    // Проверка читает ту же таблицу, по которой принимает решение шлюз, а не
    // обещания в комментариях. Поэтому «нас никто не блокировал» перестаёт
    // быть утверждением и становится числом: 24 запроса к ЕЦБ из 24 в сутки
    // хорошо, 192 — уже нет. Пауза после отказов — работающий механизм, её
    // проверка называет словами, а не считает поломкой.
    check('source_politeness', async () => {
      const rows = (await restJson(
        'asset_source_state?select=source_id,requests_today,paused_until,consecutive_failures,last_status,last_ok_at,last_error',
      )) as AnyRecord[];
      const verdict = politenessVerdict(
        // Retired Twelve state remains internal evidence, not an active polling source.
        rows.filter((row) => row.source_id !== 'twelve').map((row) => ({
          source_id: String(row.source_id ?? ''),
          requests_today: row.requests_today === null || row.requests_today === undefined ? null : Number(row.requests_today),
          paused_until: row.paused_until ? String(row.paused_until) : null,
          consecutive_failures: row.consecutive_failures === null || row.consecutive_failures === undefined ? null : Number(row.consecutive_failures),
          last_status: row.last_status === null || row.last_status === undefined ? null : Number(row.last_status),
          last_ok_at: row.last_ok_at ? String(row.last_ok_at) : null,
          last_error: row.last_error ? String(row.last_error) : null,
        })),
        new Date(),
      );
      // Пустая таблица — это не «всё хорошо»: значит писатель ещё ни разу не
      // спросил шлюз, и учёта расхода нет вовсе.
      if (!rows.length) return { ok: false, detail: 'asset_source_state пуста: расход по источникам не учитывается' };
      return verdict;
    }),

    // 5b-0b. Слоты: копия реестра в базе совпадает с кодом, выбор владельца
    // допустим.
    //
    // Проверка ловит не «источник молчит», а расхождение: писатель цен
    // синхронизирует реестр в базу при каждом запуске, поэтому отставшая копия
    // означает, что синхронизация перестала работать, а страница состояния
    // показывает не то, что делается на самом деле. Второе — недопустимый
    // выбор: например, попытка назначить Brent источник, который отдаёт другой
    // инструмент (спот вместо фьючерса или наоборот).
    check('slots_registry', async () => {
      const [registryRows, preferenceRows] = await Promise.all([
        restJson('data_slot_registry?select=slot_id,number,can_choose') as Promise<AnyRecord[]>,
        restJson('source_preferences?select=slot_id,source_id,priority,enabled') as Promise<AnyRecord[]>,
      ]);
      if (!registryRows.length) {
        return { ok: false, detail: 'реестр слотов в базе пуст: синхронизация из кода не выполняется' };
      }
      return registryVerdict(
        registryRows.map((row) => ({
          slot_id: String(row.slot_id ?? ''),
          number: Number(row.number ?? 0),
          can_choose: row.can_choose === true,
        })),
        preferenceRows.map((row) => ({
          slot_id: String(row.slot_id ?? ''),
          source_id: String(row.source_id ?? ''),
          priority: Number(row.priority ?? 1),
          enabled: row.enabled !== false,
        })),
      );
    }),

    // 5b-1. Цена, которая называет себя текущей, обязана быть текущей.
    //
    // Допуск свежести (5b) отвечает «ряд ещё жив»: у золота это трое суток на
    // выходные. Здесь другой вопрос — «цена на плитке действительно текущая»:
    // два-три часа на открытом рынке. Один порог на оба вопроса и был
    // дефектом: золото с одиннадцатью часами отставания (11.11, 06:50 UTC)
    // проходило проверку, потому что было младше трёх суток.
    check('asset_quote_lag', async () => {
      const rows = (await restJson('cached_assets?select=id,as_of,updated_at,spark_dates')) as AnyRecord[];
      if (!rows.length) return { ok: false, detail: 'кэша котировок нет' };
      // Anchor the completed-session calculation to the freshest DB data timestamp,
      // never the Edge Runtime host clock. This keeps date-only labels and the
      // expected exchange session on the same external time reference.
      const referenceMs = rows
        .map((row) => typeof row.updated_at === 'string' ? Date.parse(row.updated_at) : Number.NaN)
        .filter(Number.isFinite)
        .reduce((latest, value) => Math.max(latest, value), Number.NEGATIVE_INFINITY);
      if (!Number.isFinite(referenceMs)) {
        return { ok: false, detail: 'у кэша котировок нет пригодной метки времени для проверки сессии' };
      }
      const referenceAt = new Date(referenceMs);
      const verdicts = rows.map((row) => quoteLagVerdict(
        {
          id: String(row.id ?? ''),
          as_of: row.as_of ? String(row.as_of) : null,
          spark_dates: row.spark_dates,
        },
        referenceAt,
      ));
      const applicable = verdicts.filter((item) => item.applicable);
      const lagging = applicable.filter((item) => !item.ok);
      if (!applicable.length) return { ok: false, detail: 'ни один ряд не описан как «текущая цена»' };
      return {
        ok: lagging.length === 0,
        detail: lagging.length
          ? lagging.map((item) => item.note).join('; ')
          : applicable.map((item) => item.note).join('; '),
      };
    }),

    // 5b-2. Каждый ряд обязан быть описан контрактом, и подпись обязана
    // совпадать с ним. Это ловит не «источник молчит», а «писатель и экран
    // договорились между собой мимо контракта».
    check('asset_contract', async () => {
      const rows = (await restJson('cached_assets?select=id,name,price,as_of,sparkline,spark_dates')) as AnyRecord[];
      if (!rows.length) return { ok: false, detail: 'кэша котировок нет' };
      const undescribed = rows.map((row) => String(row.id ?? '')).filter((id) => !contractFor(id));
      const relabeled = rows
        .filter((row) => contractFor(String(row.id ?? '')) && !labelMatchesContract(String(row.id ?? ''), String(row.name ?? '')))
        .map((row) => `${String(row.id ?? '')}: в кэше «${String(row.name ?? '')}», по контракту «${contractFor(String(row.id ?? ''))?.label}»`);
      const undated = rows
        .filter((row) => {
          const values = Array.isArray(row.sparkline) ? row.sparkline : [];
          const dates = Array.isArray(row.spark_dates) ? row.spark_dates : [];
          return values.length !== dates.length || (values.length === 0 && row.id !== 'gold');
        })
        .map((row) => String(row.id ?? ''));
      if (undescribed.length) return { ok: false, detail: `ряды без контракта: ${undescribed.join(', ')}` };
      if (relabeled.length) return { ok: false, detail: `подпись расходится с контрактом — ${relabeled.join(' | ')}` };
      if (undated.length) return { ok: false, detail: `у ряда нет дат на каждое значение: ${undated.join(', ')}` };
      return {
        ok: true,
        detail: `все ${rows.length} рядов описаны контрактом; даты согласованы; новая история золота накапливается отдельно`,
      };
    }),

    // 5. У мировых котировок должны быть даты наблюдений. Раньше сайт писал
    // «источник не передаёт даты», хотя передаёт; без этой проверки отказ
    // сохранения дат прошёл бы молча — ряд снова стал бы бездатым.
    check('asset_dates', async () => {
      const rows = (await restJson('cached_assets?select=id,sparkline,spark_dates,as_of')) as AnyRecord[];
      if (!rows.length) return { ok: false, detail: 'кэша котировок нет' };
      // Отдельно от длины и порядка: точка истории не может быть позже момента
      // наблюдения цены. Именно так 01.11.2026 у золота появился «воскресный»
      // бар при цене от субботы — и пятничное число подписалось чужим днём.
      const afterAsOf = rows.filter((row) => {
        const dates = Array.isArray(row.spark_dates) ? row.spark_dates : [];
        const last = String(dates[dates.length - 1] ?? '').slice(0, 10);
        const asOf = String(row.as_of ?? '').slice(0, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(last) || !/^\d{4}-\d{2}-\d{2}$/.test(asOf)) return false;
        return last > asOf;
      });
      const broken = rows.filter((row) => {
        const values = Array.isArray(row.sparkline) ? row.sparkline : [];
        const dates = Array.isArray(row.spark_dates) ? row.spark_dates : [];
        if (dates.length !== values.length || (dates.length === 0 && row.id !== 'gold')) return true;
        const iso = /^\d{4}-\d{2}-\d{2}/;
        let previous = '';
        return dates.some((date) => {
          const text = String(date ?? '');
          if (!iso.test(text) || text <= previous) return true;
          previous = text;
          return false;
        });
      });
      const lastDate = (row: AnyRecord) => {
        const dates = Array.isArray(row.spark_dates) ? row.spark_dates : [];
        return String(dates[dates.length - 1] ?? '');
      };
      if (afterAsOf.length) {
        return {
          ok: false,
          detail: `точка истории позже момента наблюдения: ${afterAsOf
            .map((row) => {
              const dates = Array.isArray(row.spark_dates) ? row.spark_dates : [];
              const last = String(dates[dates.length - 1] ?? '').slice(0, 10);
              return `${String(row.id ?? '')} (${last} против as_of ${String(row.as_of ?? '').slice(0, 10)})`;
            })
            .join(', ')}`,
        };
      }
      const newest = rows.map(lastDate).filter(Boolean).sort().pop() ?? '';
      return {
        ok: broken.length === 0,
        detail: broken.length
          ? `даты не сохранены или не совпадают со значениями: ${broken
              .map((row) => String(row.id ?? ''))
              .join(', ')}`
          : `даты согласованы у ${rows.length} рядов (новая история золота может накапливаться с нуля), последняя — ${newest}`,
      };
    }),

    // 5c. Изменение на плитке обязано сходиться с опубликованным рядом.
    //     Почти все дефекты, которые находились на проде, были не «источник
    //     молчит», а «два числа об одном и том же не сходятся»: 01.11.2026
    //     при свежем кэше и зелёном assets_fresh на плитке стояло 0 % вместо
    //     −1,26 %, потому что предыдущая точка бралась та же, что и цена.
    check('asset_change_truth', async () => {
      const rows = (await restJson(
        'cached_assets?select=id,name,price,change,sparkline,spark_dates,as_of,source_label',
      )) as AnyRecord[];
      if (!rows.length) return { ok: false, detail: 'кэша котировок нет' };
      const goldRegistry = await restJson(`asset_instruments_v2?select=created_at&id=eq.${GOLD_OBSERVED_INSTRUMENT}`) as AnyRecord[];
      const accumulating = rows.filter(row => goldAccumulating(row, String(goldRegistry[0]?.created_at ?? ''), new Date().toISOString()));
      const accumulatingIds = new Set(accumulating.map(row => String(row.id)));
      const verdicts = rows.map((row) => ({
        id: String(row.id ?? ''),
        verdict: checkChangeAgainstSeries({
          id: String(row.id ?? ''),
          name: String(row.name ?? ''),
          price: row.price === null || row.price === undefined ? null : String(row.price),
          change: row.change === null || row.change === undefined ? null : Number(row.change),
          sparkline: row.sparkline,
          // spark_dates обязателен: без даты последнего закрытия сверка не
          // может отличить кавычку от закрытия и валится в ветку «два
          // последних закрытия». Так она и стояла красной восемь дней на
          // верных плитках: цена 91,25 против закрытия 92,57 считалась
          // изменением −5,85 %, хотя на плитке напечатано −1,43 % от
          // закрытия. Поле уже выбиралось в запросе — просто не передавалось.
          spark_dates: row.spark_dates,
          as_of: row.as_of === null || row.as_of === undefined ? null : String(row.as_of),
        }),
      }));
      const failed = verdicts.filter((item) => item.verdict.checked && !item.verdict.ok);
      const skipped = verdicts.filter((item) => !item.verdict.checked && !accumulatingIds.has(item.id)).map((item) => item.id);
      const checked = verdicts.filter(item => item.verdict.checked).length;
      if (failed.length) {
        return {
          ok: false,
          detail: failed
            .map(({ id, verdict }) => {
              const parts: string[] = [];
              if (verdict.priceMismatch) {
                parts.push(
                  `цена ${verdict.priceMismatch.printed} не равна последней точке ряда ${verdict.priceMismatch.fromSeries}`,
                );
              }
              if (verdict.stored === null || verdict.stored === undefined) {
                parts.push('изменение не сохранено');
              } else if (verdict.expected !== undefined) {
                parts.push(
                  `изменение ${verdict.stored.toFixed(2)} против ${verdict.expected.toFixed(2)} по ряду`,
                );
              }
              return `${id}: ${parts.join('; ')}`;
            })
            .join(' | '),
        };
      }
      return {
        ok: skipped.length === 0 && ['brent-spot-eia', 'usd-eur', 'gold', 'btc'].every((id) => verdicts.some((item) => item.id === id)),
        detail: `сходится у ${checked} из ${verdicts.length} рядов${accumulating.length ? '; gold: новый ряд накапливается, процент отсутствует (первые 72 часа)' : ''}${
          skipped.length ? `; база не проверена: ${skipped.join(', ')}` : ''
        }`,
      };
    }),

    // 5c. Тот самый ряд, который видит человек, и есть первичный.
    //
    // До 11.11.2026 это расходилось молча: у золота первичным был уровень
    // индекса Nasdaq (2381-3054 пункта), а плитка показывала спот 4048
    // долларов за унцию. Сайт ошибки не видел, потому что панель истории
    // ходит по явному списку, а не по is_primary. Зато по is_primary считают
    // оценки событий и прогнозы — то есть числа под тем же словом «gold»
    // были другими.
    check('asset_series_identity', async () => {
      const rows = (await restJson(
        'asset_instruments_v2?select=id,asset_key,unit,is_primary,enabled',
      )) as AnyRecord[];
      if (!rows.length) return { ok: false, detail: 'реестра инструментов нет' };
      const problems: string[] = [];
      const okParts: string[] = [];
      for (const contract of ASSET_CONTRACTS) {
        // Ключ реестра и ключ плитки пишутся по-разному: ряд «usd-eur» на
        // экране — это «eurusd» в реестре (так валюта называется у источника),
        // «eur-jpy» — «eurjpy». Таблица явная, а не «убрать дефис»: правило
        // «дефис вон» на следующем ряду тихо ошиблось бы.
        const key = REGISTRY_KEY_BY_ASSET[contract.id] ?? contract.id.toLowerCase();
        const rowsOfKey = rows.filter((row) => String(row.asset_key ?? '').toLowerCase() === key);
        const enabled = rowsOfKey.filter((row) => row.enabled === true);
        const primaries = enabled.filter((row) => row.is_primary === true);
        if (primaries.length !== 1) {
          problems.push(`${contract.id}: включённых первичных рядов ${primaries.length}, нужен ровно один`);
          continue;
        }
        const primary = primaries[0];
        if (String(primary.id) !== contract.historyInstrumentId) {
          problems.push(`${contract.id}: первичный ряд «${String(primary.id)}», а человек видит «${contract.historyInstrumentId}»`);
          continue;
        }
        if (String(primary.unit ?? '') !== contract.displayUnit) {
          problems.push(`${contract.id}: единица «${String(primary.unit ?? '')}», а на плитке «${contract.displayUnit}»`);
          continue;
        }
        okParts.push(`${contract.id}=${String(primary.id)}`);
      }
      return {
        ok: problems.length === 0,
        detail: problems.length ? problems.join('; ') : `первичный ряд совпадает с плиткой: ${okParts.join(', ')}`,
      };
    }),

    // 5d. Подпись ряда не должна противоречить типу инструмента в реестре.
    //     01.11.2026 Brent переехал со спота EIA на фьючерс NYMEX, а имя в
    //     кэше осталось «Brent»: одно слово для двух инструментов, которые
    //     расходятся на 8 %. С 12.2026 на сайте только спот EIA («Brent, спот
    //     (EIA)»), а фьючерс BZ=F убран — но подпись по-прежнему часть контракта.
    check('asset_names', async () => {
      const rows = (await restJson('cached_assets?select=id,name')) as AnyRecord[];
      const instruments = (await restJson(
        'asset_instruments_v2?select=asset_key,instrument_type,is_primary,enabled&enabled=eq.true&is_primary=eq.true',
      )) as AnyRecord[];
      if (!rows.length) return { ok: false, detail: 'кэша котировок нет' };
      if (!instruments.length) return { ok: false, detail: 'реестр инструментов пуст' };
      const byId = new Map<string, string>();
      for (const instrument of instruments) {
        const key = String(instrument.asset_key ?? '').toLowerCase();
        const id = key === 'eurusd' ? 'usd-eur' : key;
        if (id && !byId.has(id)) byId.set(id, String(instrument.instrument_type ?? ''));
      }
      const problems: string[] = [];
      for (const row of rows) {
        const id = String(row.id ?? '');
        const type = byId.get(id);
        if (!type) continue;
        const verdict = checkNameMatchesInstrument(
          row.name === null || row.name === undefined ? null : String(row.name),
          type,
        );
        if (!verdict.ok) problems.push(`${id}: ${verdict.reason}`);
      }
      return {
        ok: problems.length === 0,
        detail: problems.length
          ? problems.join(' | ')
          : `подписи не противоречат типу инструмента у ${rows.length} рядов`,
      };
    }),

    // 6. The daily memory snapshot must be taken.
    check('snapshot_taken', async () => {
      const rows = (await restJson('daily_snapshots?select=date&order=date.desc&limit=1')) as AnyRecord[];
      const date = String(rows[0]?.date ?? '');
      const todayIso = new Date().toISOString().slice(0, 10);
      const yesterdayIso = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
      return { ok: date === todayIso || date === yesterdayIso, detail: `последний снимок за ${date || '—'}` };
    }),

    // 7. Every feed must have produced something recently. This is the check
    //    that would have caught the frozen WSJ feed in a day instead of two years.
    // 8. Every enabled feed in the live registry must have produced a successful
    //    run in the last сутки. Прежняя версия смотрела в legacy-таблицу
    //    news_source_health, где осталось пять строк: проверка была зелёной,
    //    пока молчали пятнадцать лент. Теперь источник истины — реестр
    //    news_sources_v2 и журнал news_source_health_v2.
    check('feeds_fresh', async () => {
      const sources = (await restJson('news_sources_v2?select=id,name&enabled=eq.true')) as AnyRecord[];
      if (!sources.length) return { ok: false, detail: 'реестр лент пуст' };
      const since = new Date(Date.now() - FRESH_FEED_HOURS * 3_600_000).toISOString();
      const runs = (await restJson(
        `news_source_health_v2?select=source_id,created_at&ok=eq.true&created_at=gte.${encodeURIComponent(since)}&order=created_at.desc&limit=2000`,
      )) as AnyRecord[];
      const lastRun = new Map<string, number>();
      for (const run of runs) {
        const id = String(run.source_id ?? '');
        const age = hoursAgo(String(run.created_at ?? ''));
        if (!id || age === null) continue;
        const known = lastRun.get(id);
        if (known === undefined || age < known) lastRun.set(id, age);
      }
      const silent = sources
        .filter((row) => {
          const age = lastRun.get(String(row.id));
          return age === undefined || age > FRESH_FEED_HOURS;
        })
        .map((row) => {
          const age = lastRun.get(String(row.id));
          return `${String(row.name ?? row.id)} (${age === undefined ? 'нет запусков' : `${age.toFixed(0)} ч`})`;
        });
      const youngest = [...lastRun.values()].sort((a, b) => a - b)[0];
      return {
        ok: silent.length === 0,
        detail: silent.length
          ? `молчат ${silent.length} из ${sources.length}: ${silent.join(', ')}`
          : `все ${sources.length} включённых лент отработали за сутки, последняя — ${(youngest ?? 0).toFixed(0)} мин назад`,
      };
    }),

    // 9. The site promises no trackers and no third-party resources. Once this
    //     check exists, a font CDN, an analytics snippet or any other outside
    //     host reappearing in the markup shows up here within the hour.
    // Лента, которая отвечает отказом чаще, чем отвечает, — это не «шум в
    // журнале»: пока она включена, проверка feeds_fresh краснеет на каждом её
    // провале, а материал всё равно не приходит. 11.11.2026 так выглядел
    // reuters-google-business: 63 успеха из 201 попытки за 7 дней (31 %),
    // 138 ответов 503. Решение по нему принято отдельной миграцией, а эта
    // проверка нуждается, чтобы следующая такая лента не жила месяцами.
    //
    // Считаются только настоящие попытки: строки «пауза» и «пейсинг» — это
    // наши пропуски, а не отказы источника.
    check('feed_reliability', async () => {
      const sources = (await restJson('news_sources_v2?select=id,name&enabled=eq.true')) as AnyRecord[];
      if (!sources.length) return { ok: false, detail: 'реестр лент пуст' };
      const since = new Date(Date.now() - 7 * 24 * 3_600_000).toISOString();
      const rows = (await restJson(
        `news_source_health_v2?select=source_id,ok,paused&paused=eq.false&created_at=gte.${encodeURIComponent(since)}&limit=20000`,
      )) as AnyRecord[];
      const tally = new Map<string, { tries: number; ok: number }>();
      for (const row of rows) {
        const id = String(row.source_id ?? '');
        if (!id) continue;
        const item = tally.get(id) ?? { tries: 0, ok: 0 };
        item.tries += 1;
        if (row.ok === true) item.ok += 1;
        tally.set(id, item);
      }
      const weak: string[] = [];
      const parts: string[] = [];
      for (const source of sources) {
        const id = String(source.id ?? '');
        const item = tally.get(id);
        if (!item || item.tries < 20) {
          parts.push(`${id}: попыток ${item?.tries ?? 0}, судить рано`);
          continue;
        }
        const share = item.ok / item.tries;
        parts.push(`${id}: ${item.ok}/${item.tries}`);
        if (share < 0.6) {
          weak.push(`${String(source.name ?? id)} (${Math.round(share * 100)} % успеха: ${item.ok} из ${item.tries})`);
        }
      }
      return {
        ok: weak.length === 0,
        detail: weak.length
          ? `ленты, которые чаще отказывают, чем отвечают: ${weak.join(', ')}`
          : `все ${sources.length} включённых лент отвечают чаще, чем отказывают (${parts.slice(0, 4).join(', ')}…)`,
      };
    }),

    check('no_third_party', async () => {
      const html = await (await fetch(SITE, { signal: AbortSignal.timeout(20000) })).text();
      const foreign = findForeignResourceHosts(html, SITE);
      return {
        ok: foreign.length === 0,
        detail: foreign.length
          ? `загружаемые ресурсы или inline-стили обращаются к чужим доменам: ${foreign.join(', ')}`
          : 'в загружаемых ресурсах и inline-стилях чужих доменов нет',
      };
    }),

    // 10. The site itself must answer.
    check('site_online', async () => {
      const started = Date.now();
      const res = await fetch(SITE, { signal: AbortSignal.timeout(20000) });
      return { ok: res.ok, detail: `HTTP ${res.status} за ${Date.now() - started} мс` };
    }),

    // 10b. Опубликованный снимок обязан быть свежим — это не то же самое, что
    //      «база свежая». assets_asof и asset_quote_lag читают cached_assets:
    //      их обновляет крон Supabase. Числа на сайте приходят из собранного
    //      `data/snapshot.json`, и встать может именно конвейер снимка
    //      (workflow, сборка, деплой) — тогда сайт отдаёт старые значения при
    //      зелёном отчёте. До 13.12.2026 такой проверки не было ни одной.
    check('site_snapshot_fresh', async () => {
      const res = await fetch(SITE, { signal: AbortSignal.timeout(20000) });
      if (!res.ok) {
        return { ok: false, detail: `HTTP ${res.status}: опубликованный снимок не прочитать` };
      }
      return publishedSnapshotVerdict(await res.text(), new Date());
    }),

    // Independently compare the actual published table to the current CBR XML;
    // a fresh snapshot alone does not prove the accounting prices are current.
    check('published_cbr_metals', async () => {
      const now = new Date();
      const [site, cbr] = await Promise.all([
        fetch(SITE, { signal: AbortSignal.timeout(20000) }),
        fetch(cbrMetalsCheckUrl(now), { signal: AbortSignal.timeout(20000) }),
      ]);
      if (!site.ok || !cbr.ok) return { ok: false, detail: `сверка недоступна: сайт HTTP ${site.status}, ЦБ HTTP ${cbr.status}` };
      return publishedCbrMetalsVerdict(await site.text(), await cbr.text(), now);
    }),

    // 13a. The «Россия» block is built by our own Vercel function, which reads
    //     the CBR rates and the Russian feeds on the server. When it breaks the
    //     browser gets an empty block and says nothing: the page stays green and
    //     a whole section is quietly gone. Nothing watched it, so it is watched
    //     here — asked the same way the page asks.
    check('ru_insights', async () => {
      const started = Date.now();
      const res = await fetch(`${SITE}/api/russia-insights`, { signal: AbortSignal.timeout(FUNCTION_CALL_TIMEOUT_MS) });
      if (!res.ok) {
        return { ok: false, detail: `HTTP ${res.status} за ${Date.now() - started} мс` };
      }
      const payload = (await res.json().catch(() => null)) as
        | { markets?: Array<{ id?: string; provider?: string }>; headlines?: unknown[]; errors?: unknown[] }
        | null;
      if (!payload) return { ok: false, detail: 'ответ пришёл, но это не JSON' };
      const markets = Array.isArray(payload.markets) ? payload.markets : [];
      const headlines = Array.isArray(payload.headlines) ? payload.headlines.length : 0;
      const errors = Array.isArray(payload.errors) ? payload.errors.length : 0;
      // Раньше проверялись только счётчики «ЦБ ≥ 3, биржевых ≥ 3». Этого мало:
      // курсов ЦБ приходит три, поэтому смерть RUONIA или недельных резервов
      // проходила при зелёном счётчике. Теперь сверяется список по именам —
      // каждый из семи индикаторов, которые страница обещает показать
      // (пять биржевых рядов Мосбиржи убраны 12.2026 и здесь не ожидаются).
      const present = new Set(markets.map((m) => String(m?.id ?? '')));
      const expected: Array<[string, string]> = [
        ['usd-rub', 'USD/RUB ЦБ'],
        ['eur-rub', 'EUR/RUB ЦБ'],
        ['cny-rub-cbr', 'CNY/RUB ЦБ'],
        ['key-rate', 'ключевая ставка'],
        ['ruonia', 'RUONIA'],
        ['reserves', 'международные резервы'],
        ['inflation', 'инфляция'],
      ];
      const missing = expected.filter(([id]) => !present.has(id)).map(([, label]) => label);
      return {
        ok: missing.length === 0 && headlines > 0,
        detail: missing.length
          ? `не пришли: ${missing.join(', ')}; заголовков ${headlines} за ${Date.now() - started} мс`
          : `все ${expected.length} индикаторов и ${headlines} заголовков за ${Date.now() - started} мс` +
            `${errors ? `, ошибок источников ${errors}` : ''}`,
      };
    }),

    // 11. The site promises no trackers, no analytics, no telemetry. Promise is
    //     cheap: this looks for the actual markers in the shipped markup, so a
    //     metric quietly switched on in the dashboard shows up here — even when
    //     the beacon is served from our own domain.
    check('no_telemetry', async () => {
      const html = (await (await fetch(SITE, { signal: AbortSignal.timeout(20000) })).text()).toLowerCase();
      const found = TELEMETRY_MARKERS.filter((marker) => html.includes(marker));
      return {
        ok: found.length === 0,
        detail: found.length
          ? `в разметке найдены счётчики: ${found.join(', ')}`
          : `счётчиков нет: проверено ${TELEMETRY_MARKERS.length} признаков, ни одного в разметке`,
      };
    }),

    // 12. История за три месяца — это отдельный блок на странице, который
    //     собирает наш Vercel-функция из данных Банка России (ряды Мосбиржи
    //     убраны 12.2026). Если она упадёт, блок просто напишет «историю
    //     получить не удалось», и никто об этом не узнает: до сих пор её не
    //     смотрела ни одна проверка.
    //     Порог у каждого ряда свой (HISTORY_MAX_AGE_DAYS): недельные резервы
    //     и дневные котировки нельзя мерить одной линейкой.
    check('ru_history_api', async () => {
      const started = Date.now();
      // У russia-history свой maxDuration в vercel.json не задан: платформенный
      // лимит неизвестен, поэтому здесь остаётся прежнее ожидание.
      const res = await fetch(`${SITE}/api/russia-history`, { signal: AbortSignal.timeout(25000) });
      if (!res.ok) return { ok: false, detail: `HTTP ${res.status} за ${Date.now() - started} мс` };
      const payload = (await res.json().catch(() => null)) as
        | { series?: Array<{ id?: string; points?: Array<{ date?: string }> }> }
        | null;
      if (!payload) return { ok: false, detail: 'ответ пришёл, но это не JSON' };
      const series = Array.isArray(payload.series) ? payload.series : [];
      const byId = new Map(series.map((item) => [String(item.id ?? ''), item]));
      const today = Date.now();
      const problems: string[] = [];
      const okParts: string[] = [];
      // Ступенчатый ряд проверяется на наличие, а не на возраст: между
      // решениями ЦБ новых точек у него быть не может.
      const step = byId.get('key-rate');
      if (!step || !Array.isArray(step.points) || step.points.length === 0) {
        problems.push('key-rate: ступени ставки нет в окне');
      } else {
        okParts.push('key-rate ступень на месте');
      }
      for (const [id, maxDays] of Object.entries(HISTORY_MAX_AGE_DAYS)) {
        const row = byId.get(id);
        const points = Array.isArray(row?.points) ? row!.points! : [];
        const last = points.at(-1)?.date;
        if (!row || !last) {
          problems.push(`${id}: ряда нет`);
          continue;
        }
        const ageDays = (today - Date.parse(`${String(last).slice(0, 10)}T00:00:00Z`)) / 86_400_000;
        if (!Number.isFinite(ageDays)) {
          problems.push(`${id}: дата не читается`);
        } else if (ageDays > maxDays) {
          problems.push(`${id}: последняя точка ${String(last)} (${Math.round(ageDays)} дн при допуске ${maxDays})`);
        } else {
          okParts.push(`${id} ${Math.round(ageDays)}/${maxDays} дн`);
        }
      }
      return {
        ok: problems.length === 0,
        detail: problems.length
          ? `просрочено: ${problems.join(', ')}`
          : `все ${okParts.length} рядов в своём сроке: ${okParts.join(', ')} за ${Date.now() - started} мс`,
      };
    }),

    // 13. Панель «Проверить данные» под мировой плиткой берёт датированные
    //     закрытия из asset_price_history_v1. Если писатель истории встанет,
    //     плитка будет показывать свежую цену, а панель — старую историю, и
    //     расхождение никто не заметит.
    check('asset_history_panel', async () => {
      const rows = (await restJson(
        'asset_price_history_v1?select=frontend_asset_id,instrument_id,observation_date&order=observation_date.desc&limit=400',
      )) as AnyRecord[];
      const latest = new Map<string, string>();
      for (const row of rows) {
        const id = String(row.frontend_asset_id ?? '');
        const date = String(row.observation_date ?? '').slice(0, 10);
        // У золота два допустимых ряда (GoldPrice.dev при ключе и прежний
        // gold-api.com без ключа): экран показывает первый с данными, и панель
        // обязана считать свежим любой из них, иначе keyless-режим получит
        // ложное «нет свежих точек». Ряды при этом не смешиваются: берётся
        // просто максимальная дата, а не склейка точек.
        const contract = contractFor(id);
        const series = contract?.historyInstrumentIds ?? (contract ? [contract.historyInstrumentId] : []);
        if (!id || !date || !series.includes(String(row.instrument_id))) continue;
        const seen = latest.get(id);
        if (!seen || date > seen) latest.set(id, date);
      }
      const [goldCache, goldRegistry] = await Promise.all([
        restJson('cached_assets?select=id,source_label,change,sparkline,spark_dates,as_of&id=eq.gold'),
        restJson(`asset_instruments_v2?select=created_at&id=eq.${GOLD_OBSERVED_INSTRUMENT}`),
      ]) as [AnyRecord[], AnyRecord[]];
      const accumulating = !latest.has('gold') && goldAccumulating(goldCache[0] ?? {}, String(goldRegistry[0]?.created_at ?? ''), new Date().toISOString());
      const expected = ['usd-eur', 'brent-spot-eia', 'gold', 'btc'];
      const today = Date.now();
      const maxAgeDays = (id: string) => ASSET_HISTORY_MAX_AGE_DAYS_BY_ASSET[id] ?? ASSET_HISTORY_MAX_AGE_DAYS;
      const stale = expected.filter((id) => {
        if (id === 'gold' && accumulating) return false;
        const date = latest.get(id);
        if (!date) return true;
        const ageDays = (today - Date.parse(`${date}T00:00:00Z`)) / 86_400_000;
        return !Number.isFinite(ageDays) || ageDays > maxAgeDays(id);
      });
      return {
        ok: stale.length === 0,
        detail: stale.length
          ? `нет свежих датированных точек: ${stale.map((id) => `${id}${latest.get(id) ? ` (${latest.get(id)})` : ' (нет строк)'}`).join(', ')}`
          : `свежие точки выбранных источников не старше ${ASSET_HISTORY_MAX_AGE_DAYS} дн (brent-spot-eia: ${ASSET_HISTORY_MAX_AGE_DAYS_BY_ASSET['brent-spot-eia']})${accumulating ? '; gold: новый ряд накапливается (первые 72 часа), чужая история не подставляется' : ''}`,

      };
    }),

    // 15. Отчёты об ошибках действительно доходят. Без этой проверки «Sentry
    //     настроен» — обещание, а не факт: ключ мог быть сохранён с лишним
    //     пробелом, а отправка в этом случае молча выключается, и на странице
    //     об этом не было бы ни слова.
    check('sentry', async () => {
      const result = await verifyDsn('selfcheck');
      return { ok: result.ok, detail: result.detail };
    }),

    // 16. PNG-карточка для Telegram собирается на лету из тех же чисел. Она
    //     не видна на странице, поэтому её поломку не заметит никто, кроме
    //     того, кто нажмёт ссылку.
    check('brief_image', async () => {
      const started = Date.now();
      // ?diag=1 меняет только ответ при ошибке: вместо голого 500 приходит
      // JSON со стадией и текстом ошибки рендерера. Так в отчёте видно, что
      // именно сломалось, а не просто «не собралась».
      const res = await fetch(`${SITE}/api/brief-image?diag=1`, { signal: AbortSignal.timeout(FUNCTION_CALL_TIMEOUT_MS) });
      const type = res.headers.get('content-type') ?? '';
      if (type.includes('application/json')) {
        const payload = (await res.json().catch(() => null)) as
          | { stage?: string; error?: string }
          | null;
        return {
          ok: false,
          detail: `не собралась на стадии «${payload?.stage ?? '?'}»: ${(payload?.error ?? 'без текста').slice(0, 200)}`,
        };
      }
      if (!res.ok) return { ok: false, detail: `HTTP ${res.status} за ${Date.now() - started} мс` };
      const bytes = (await res.arrayBuffer()).byteLength;
      return {
        ok: type.startsWith('image/png') && bytes > 10_000,
        detail: `${type || 'без типа'}, ${Math.round(bytes / 1024)} КБ за ${Date.now() - started} мс`,
      };
    }),
  ])) {
    results[name] = value;
  }

  const ok = Object.values(results).every((r) => r.ok);
  const checkedAt = now.toISOString();
  const row = { checked_at: checkedAt, ok, checks: results, trigger: privileged ? 'cron' : 'manual' };

  try {
    await restJson('site_health', {
      method: 'POST',
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify(row),
    });
  } catch (error) {
    return json({
      success: false,
      ok,
      error: `не удалось записать site_health: ${error instanceof Error ? error.message.slice(0, 200) : String(error).slice(0, 200)}`,
      checks: results,
    }, 500);
  }

  // Notify red results after writing site_health. Backup failures notify only
  // on a state transition; recovery is one informational message. Telegram is
  // best-effort: delivery trouble must never change the recorded selfcheck.
  await notifyTelegramFailure(results, checkedAt, previousChecks);

  // One nudge, then the paperwork. The report is already written by now, so
  // nothing below is allowed to fail the run: a broken Linear or a missing view
  // costs a line in the report, never the whole check.
  const healing = ok ? '' : await guard('самолечение', () => heal(results));
  const ctx = await linearContext();
  const linear = await syncLinear(ctx, results, checkedAt);
  const digest = await guard('дайджест', () => weeklyDigest(ctx, now));

  return json({
    success: true,
    ok,
    checked_at: checkedAt,
    trigger: row.trigger,
    healing: healing || '',
    linear,
    digest,
    checks: results,
  });
});
