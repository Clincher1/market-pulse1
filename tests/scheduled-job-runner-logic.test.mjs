import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import {
  applyObservationFreshness,
  evaluateAsset,
  latestCompletedNySessionDate,
  moscowHourKey,
  overallVerdict,
  percentChange,
  shouldWarnForStagnation,
  weekendMarketReminder,
} from '../supabase/functions/scheduled-job-runner/logic.mjs';

const now = new Date('2026-11-25T18:00:00.000Z');

test('gold uses the two-hour updated_at freshness limit; the daily Brent spot series a 24-hour cache limit', () => {
  const fresh = evaluateAsset('brent-spot-eia', { price: '98.28', updated_at: '2026-11-25T16:00:00.000Z' }, now);
  const stale = evaluateAsset('gold', { price: 4000, updated_at: '2026-11-25T15:59:00.000Z' }, now);
  assert.equal(fresh.status, 'ok');
  assert.equal(stale.status, 'stale');
  // EIA перечитывается раз в четыре часа, после отказов — пауза до двенадцати
  // часов: сутки без записи в кэш означают, что встал конвейер, а не расписание.
  const recent = evaluateAsset('brent-spot-eia', { price: '98.28', updated_at: '2026-11-24T18:30:00.000Z' }, now);
  const old = evaluateAsset('brent-spot-eia', { price: '98.28', updated_at: '2026-11-24T17:59:00.000Z' }, now);
  assert.equal(recent.status, 'ok');
  assert.equal(old.status, 'stale');
  assert.equal(old.reason, 'cache_age_minutes_1441');
  assert.equal(old.ageMinutes, 1441);
});

test('missing Brent spot updated_at and invalid/far-future timestamps are not considered fresh', () => {
  assert.equal(evaluateAsset('brent-spot-eia', { price: 98, updated_at: null }, now).status, 'no_data');
  assert.throws(() => evaluateAsset('brent-spot-eia', { price: 98, updated_at: 'not-a-date' }, now), /Invalid brent-spot-eia updated_at timestamp/);
  assert.throws(() => evaluateAsset('brent-spot-eia', { price: 98, updated_at: '2026-11-26T00:00:00Z' }, now), /Future brent-spot-eia updated_at timestamp/);
  // Фьючерс BZ=F (бывший актив монитора «brent») более не поддерживается.
  assert.throws(() => evaluateAsset('brent', { price: 70, updated_at: now.toISOString() }, now), /Unsupported monitor asset: brent/);
});

test('timestamps up to ten minutes ahead tolerate clock skew; farther future values name asset and field', () => {
  const brent = evaluateAsset('brent-spot-eia', {
    price: 98,
    updated_at: '2026-11-25T18:10:00.000Z',
  }, now);
  const gold = evaluateAsset('gold', {
    price: 4000,
    updated_at: '2026-11-25T18:00:00.000Z',
    as_of: '2026-11-25T18:10:00.000Z',
  }, now);
  assert.equal(brent.status, 'ok');
  assert.equal(gold.status, 'ok');
  assert.throws(
    () => evaluateAsset('brent-spot-eia', { price: 98, updated_at: '2026-11-25T18:10:01.000Z' }, now),
    /Future brent-spot-eia updated_at timestamp/,
  );
  assert.throws(
    () => evaluateAsset('gold', {
      price: 4000,
      updated_at: '2026-11-25T18:00:00.000Z',
      as_of: '2026-11-25T18:10:01.000Z',
    }, now),
    /Future gold as_of date/,
  );
  assert.throws(
    () => evaluateAsset('gold', {
      price: 4000,
      updated_at: '2026-11-25T23:55:00.000Z',
      as_of: '2026-11-26',
    }, new Date('2026-11-25T23:55:00.000Z')),
    /Future gold as_of date/,
    'date-only observations do not get timestamp clock-skew tolerance',
  );
  // S&P 500 (session-date validation branch) is no longer monitored: the asset
  // was retired in 12.2026 and its row is left in the cache with an old price.
  assert.throws(
    () => evaluateAsset('sp500', { price: 6800, updated_at: '2026-11-25T18:00:00.000Z', as_of: '2026-11-25' }, now),
    /Unsupported monitor asset: sp500/,
    'a retired asset is never evaluated, so a stale cache row cannot look fresh',
  );
});

test('latest completed New York session follows the 16:00 close', () => {
  // The only production consumer was the S&P 500 freshness verdict, retired with
  // the asset (12.2026). No production caller is left: the helper is kept as the
  // NY session calendar and these tests pin its behaviour, so removing it later
  // cannot silently change what counts as a completed NY session.
  assert.equal(latestCompletedNySessionDate(new Date('2026-11-25T20:59:00Z')), '2026-11-24');
  assert.equal(latestCompletedNySessionDate(new Date('2026-11-25T21:01:00Z')), '2026-11-25');
  assert.equal(latestCompletedNySessionDate(new Date('2026-11-26T18:00:00Z')), '2026-11-25');
});

test('Thanksgiving and the 2026 post-holiday early close select only real NY sessions', () => {
  const beforeEarlyClose = new Date('2026-11-27T06:28:00.000Z'); // 01:28 EST; Thanksgiving was closed
  assert.equal(latestCompletedNySessionDate(beforeEarlyClose), '2026-11-25');

  assert.equal(latestCompletedNySessionDate(new Date('2026-11-27T17:59:00.000Z')), '2026-11-25',
    'the shortened Friday session is still in progress before 13:00 EST');
  assert.equal(latestCompletedNySessionDate(new Date('2026-11-27T18:01:00.000Z')), '2026-11-27',
    'the shortened Friday session is complete after 13:00 EST');
});

test('Moscow hour helper returns the hour for the digest timezone', () => {
  assert.equal(moscowHourKey(new Date('2026-11-26T06:12:00.000Z')), 9);
  assert.equal(moscowHourKey(new Date('2026-11-25T21:12:00.000Z')), 0);
});

test('a recent cache write cannot mask a stale shared observation in the digest', () => {
  const recentlyWritten = evaluateAsset('brent-spot-eia', {
    price: 98,
    updated_at: '2026-11-25T17:59:00.000Z',
    as_of: '2026-11-13',
  }, now);
  const sharedFreshness = {
    ok: false,
    ageMinutes: 12 * 24 * 60,
    allowedMinutes: 10 * 24 * 60,
    note: 'brent-spot-eia: 12 суток, допустимо 10',
  };
  const combined = applyObservationFreshness(recentlyWritten, sharedFreshness);
  assert.equal(recentlyWritten.status, 'ok');
  assert.equal(combined.status, 'stale');
  assert.match(combined.reason, /brent-spot-eia: 12 суток/);
});

test('overall verdict selects the worst asset and percent change is relative to yesterday', () => {
  assert.equal(overallVerdict({ a: { status: 'ok' }, b: { status: 'stale' } }), 'stale');
  assert.equal(overallVerdict({ a: { status: 'stale' }, b: { status: 'no_data' } }), 'no_data');
  assert.equal(percentChange(101, 100), 1);
});

test('gold uses the 2-hour limit while open and latest-session freshness while shut', () => {
  const freshOpen = evaluateAsset('gold', {
    price: 4000, updated_at: '2026-11-25T18:45:00.000Z',
  }, new Date('2026-11-25T20:30:00.000Z')); // 23:30 MSK, session still open
  const staleOpen = evaluateAsset('gold', {
    price: 4000, updated_at: '2026-11-25T18:20:00.000Z',
  }, new Date('2026-11-25T20:30:00.000Z'));
  const freshPreopen = evaluateAsset('gold', {
    price: 4000, updated_at: '2026-11-25T20:45:00.000Z',
  }, new Date('2026-11-26T05:30:00.000Z')); // 08:30 MSK, before open
  const staleBeforeLastOpen = evaluateAsset('gold', {
    price: 4000, updated_at: '2026-11-25T05:50:00.000Z',
  }, new Date('2026-11-26T05:30:00.000Z'));
  assert.equal(freshOpen.status, 'ok');
  assert.equal(staleOpen.status, 'stale');
  assert.equal(freshPreopen.status, 'ok');
  assert.equal(staleBeforeLastOpen.status, 'stale');
});

test('Brent spot (EIA) is a daily series: 24-hour cache limit, no trading sessions', () => {
  // Сессий у государственного дневного ряда нет: субботняя запись в кэш
  // свежа ровно сутки, как и будничная. Прежняя логика фьючерса BZ=F
  // («открыт — 2 часа, закрыт — с последнего открытия сессии») к нему не применима.
  const saturday = new Date('2026-11-28T17:00:00.000Z'); // Saturday 12:00 ET
  const fresh = evaluateAsset('brent-spot-eia', { price: 98, updated_at: '2026-11-28T09:00:00.000Z' }, saturday);
  const stale = evaluateAsset('brent-spot-eia', { price: 98, updated_at: '2026-11-27T16:59:00.000Z' }, saturday);
  assert.equal(fresh.status, 'ok');
  assert.equal(fresh.reason, null);
  assert.equal(stale.status, 'stale');
  assert.match(stale.reason, /^cache_age_minutes_1441$/);
  const weekday = new Date('2026-11-25T18:00:00.000Z');
  assert.equal(evaluateAsset('brent-spot-eia', { price: 98, updated_at: '2026-11-25T15:30:00.000Z' }, weekday).status, 'ok',
    'в будний день двухчасовой лимит фьючерса к дневному ряду не применяется');
});

test('weekend gold updates remain fresh after the last session opened; Brent spot keeps its 24-hour cache limit', () => {
  const gold = evaluateAsset('gold', {
    price: 4000, updated_at: '2026-11-27T08:00:00.000Z',
  }, new Date('2026-11-28T09:00:00.000Z')); // Saturday 12:00 MSK
  const goldOld = evaluateAsset('gold', {
    price: 4000, updated_at: '2026-11-26T20:00:00.000Z',
  }, new Date('2026-11-28T09:00:00.000Z'));
  const brent = evaluateAsset('brent-spot-eia', {
    price: 98, updated_at: '2026-11-28T09:00:00.000Z',
  }, new Date('2026-11-28T09:00:00.000Z'));
  const brentOld = evaluateAsset('brent-spot-eia', {
    price: 98, updated_at: '2026-11-27T08:59:00.000Z',
  }, new Date('2026-11-28T09:00:00.000Z'));
  assert.equal(gold.status, 'ok');
  assert.equal(goldOld.status, 'stale');
  assert.equal(brent.status, 'ok');
  assert.equal(brentOld.status, 'stale');
});

test('gold holiday approximation shifts weekend holidays and skips them as sessions', () => {
  const gold = evaluateAsset('gold', {
    price: 4000, updated_at: '2026-03-06T07:00:00.000Z',
  }, new Date('2026-03-09T07:00:00.000Z')); // Monday 10:00 MSK, observed March 8 holiday
  assert.equal(gold.status, 'ok');
});

test('Sunday digest suppresses the stagnation warning for unchanged prices; Brent spot is exempt on weekdays', () => {
  assert.equal(shouldWarnForStagnation('2026-11-29', 0), false);
  assert.equal(shouldWarnForStagnation('2026-11-30', 0), true);
  assert.equal(shouldWarnForStagnation('2026-11-30', 0.5), false);
  assert.equal(shouldWarnForStagnation('2026-11-30', null), false, 'no yesterday price — no warning');
});

test('weekend market reminder explains repeated close values and is absent on weekdays', () => {
  const saturday = weekendMarketReminder('2026-11-28');
  const sunday = weekendMarketReminder('2026-11-29');
  assert.match(saturday, /часть бирж закрыта/);
  assert.match(saturday, /цены и даты последнего закрытия .* могут повторяться/);
  assert.match(saturday, /Утренний отчёт всё равно приходит каждый день/);
  assert.match(saturday, /это штатно, не ошибка/);
  assert.equal(sunday, saturday);
  assert.equal(weekendMarketReminder('2026-11-27'), null);
  assert.equal(weekendMarketReminder('2026-11-30'), null);
});

test('NYSE early-close sessions are complete from 13:00 local time', () => {
  assert.equal(latestCompletedNySessionDate(new Date('2026-11-27T17:59:00.000Z')), '2026-11-25');
  assert.equal(latestCompletedNySessionDate(new Date('2026-11-27T18:01:00.000Z')), '2026-11-27');
  assert.equal(latestCompletedNySessionDate(new Date('2025-07-03T17:01:00.000Z')), '2025-07-03');
  assert.equal(latestCompletedNySessionDate(new Date('2025-12-24T18:01:00.000Z')), '2025-12-24');
});

test('selfcheck counter counts cron health results separately from runner cron-job outcomes', async () => {
  const migration = await readFile(new URL('../supabase/migrations/20261127070000_monitor_selfcheck_counts.sql', import.meta.url), 'utf8');
  assert.match(migration, /from public\.site_health h/);
  assert.match(migration, /h\.trigger = 'cron'/);
  assert.match(migration, /h\.checked_at >= p_since/);
  assert.match(migration, /where h\.ok is true/);
  assert.match(migration, /where h\.ok is false/);
  assert.match(migration, /grant execute on function public\.monitor_selfcheck_counts\(timestamptz\) to service_role/);
});

test('digest gate uses Moscow time and date, retries pending same-day rows, and skips sent rows', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'scheduled-job-runner-'));
  const bundle = join(directory, 'index.mjs');
  await build({
    entryPoints: ['supabase/functions/scheduled-job-runner/index.ts'],
    outfile: bundle,
    bundle: true,
    platform: 'node',
    format: 'esm',
    logLevel: 'silent',
  });

  const NativeDate = globalThis.Date;
  let nowMs = NativeDate.parse('2026-11-25T21:12:00.000Z'); // 00:12 MSK on Nov 26
  globalThis.Date = class FrozenDate extends NativeDate {
    constructor(...args) { super(...(args.length ? args : [nowMs])); }
    static now() { return nowMs; }
  };
  const previousDeno = globalThis.Deno;
  const historyUpdates = [];
  const historyReadDates = [];
  const digestAttempts = [];
  const telegramMessages = [];
  const healthcheckPings = [];
  let healthcheckUrl = 'https://hc.example/fixture-id';
  let failCachedAssets = false;
  let cachedAssetRowsOverride = null;
  let historyStatus = 'pending';
  let countCalls = 0;
  globalThis.Deno = {
    env: { get: (key) => ({
      SUPABASE_URL: 'https://db.example.test',
      SERVICE_KEY: 'fixture-service-key',
      CRON_SECRET: 'fixture-cron-secret',
      DIGEST_HOUR_MSK: '09',
      TELEGRAM_BOT_TOKEN: 'fixture-token',
      TELEGRAM_CHAT_ID: 'fixture-chat',
      HEALTHCHECK_PING_URL: healthcheckUrl,
    })[key] },
    serve: (handler) => { globalThis.__scheduledJobRunnerHandler = handler; },
  };
  t.mock.method(globalThis, 'fetch', async (input, init = {}) => {
    const url = new URL(String(input));
    if (url.hostname === 'api.telegram.org') {
      telegramMessages.push(JSON.parse(init.body).text);
      return Response.json({ ok: true });
    }
    if (url.hostname === 'hc.example') {
      healthcheckPings.push(url.pathname);
      return new Response(null, { status: 200 });
    }
    if (url.hostname !== 'db.example.test') throw new Error(`Unexpected fetch host: ${url.hostname}`);
    if (url.pathname.endsWith('/cached_assets')) {
      if (failCachedAssets) return Response.json({ error: 'unavailable' }, { status: 503 });
      if (cachedAssetRowsOverride) return Response.json(cachedAssetRowsOverride);
      const updatedAt = new NativeDate(nowMs - 30 * 60 * 1000).toISOString();
      return Response.json([
        { id: 'brent-spot-eia', price: '98.28', updated_at: updatedAt, as_of: '2026-11-25' },
        { id: 'gold', price: '4000', updated_at: updatedAt, as_of: '2026-11-25T18:30:00.000Z' },
        { id: 'sp500', price: '6800', updated_at: updatedAt, as_of: '2026-11-25' },
      ]);
    }
    if (url.pathname.endsWith('/monitor_digest_attempts')) {
      assert.equal(init.method, 'POST');
      digestAttempts.push(JSON.parse(init.body));
      return new Response(null, { status: 204 });
    }
    if (url.pathname.endsWith('/monitor_history')) {
      if (init.method === 'POST' && url.searchParams.get('select') === 'id') {
        return Response.json([{ id: 18 }]);
      }
      if (init.method === 'PATCH') {
        const update = JSON.parse(init.body);
        historyUpdates.push(update);
        historyStatus = update.delivery_status;
        return new Response(null, { status: 204 });
      }
      if ((!init.method || init.method === 'GET') && url.searchParams.get('select') === 'id,delivery_status') {
        const digestDate = url.searchParams.get('digest_date')?.replace(/^eq\./, '');
        historyReadDates.push(digestDate);
        if (digestDate === '2026-11-26') {
          return Response.json([{ id: 17, delivery_status: historyStatus }]);
        }
      }
      return Response.json([]);
    }
    if (url.pathname.endsWith('/rpc/monitor_cron_counts')) {
      countCalls++;
      return Response.json([{ succeeded: 3, failed: 0 }]);
    }
    if (url.pathname.endsWith('/rpc/monitor_selfcheck_counts')) {
      return Response.json([{ succeeded: 14, failed: 2 }]);
    }
    throw new Error(`Unexpected REST route: ${url.pathname}`);
  });

  try {
    await import(`${pathToFileURL(bundle).href}?moscow-digest-test`);
    const handler = globalThis.__scheduledJobRunnerHandler;
    const request = () => new Request('https://edge.example.test/functions/v1/scheduled-job-runner', {
      method: 'POST',
      headers: { 'x-cron-secret': 'fixture-cron-secret' },
    });

    const beforeDigestHour = await handler(request());
    assert.equal(beforeDigestHour.status, 200);
    assert.deepEqual(await beforeDigestHour.json(), { status: 'fresh' });
    assert.deepEqual(healthcheckPings, ['/fixture-id'], 'every successful scheduled invocation pings, even before digest hour');
    assert.deepEqual(digestAttempts[0], {
      attempted_at: '2026-11-25T21:12:00.000Z',
      outcome: 'skipped',
      reason: 'digest_window_not_open',
    });
    assert.equal(telegramMessages.length, 0, '00:12 MSK must not send or retry a new-date digest');
    assert.deepEqual(historyReadDates, [], 'the daily row is not read before the MSK digest hour');

    nowMs = NativeDate.parse('2026-11-26T06:12:00.000Z'); // 09:12 MSK
    const scheduledResponse = await handler(request());
    assert.equal(scheduledResponse.status, 200);
    assert.deepEqual(await scheduledResponse.json(), { status: 'digest_sent', overall_status: 'ok' });
    assert.deepEqual(historyReadDates, ['2026-11-26'], '09:12 MSK uses the current Moscow date');
    assert.equal(telegramMessages.length, 1, 'the digest is sent at 09:12 MSK');
    assert.match(telegramMessages[0], /Market Pulse — 26\.11/);
    assert.match(telegramMessages[0], /первый отчёт — сравнение за 24ч появится завтра/);
    assert.doesNotMatch(telegramMessages[0], /На выходных/, 'the weekday digest has no weekend market reminder');
    assert.deepEqual(historyUpdates.map((update) => update.delivery_status), ['pending', 'sent']);
    const digestAssets = historyUpdates[0].payload.assets;
    assert.equal(digestAssets['brent-spot-eia'].as_of, '2026-11-25');
    assert.equal(digestAssets.gold.as_of, '2026-11-25T18:30:00.000Z', 'digest preserves the original observation timestamp');
    assert.equal(digestAssets['brent-spot-eia'].freshness_verdict.ok, true);
    assert.equal(digestAssets['brent-spot-eia'].freshness_verdict.allowed_minutes, 10 * 24 * 60);
    assert.equal(historyUpdates[0].payload.freshness['brent-spot-eia'], 'ok');
    assert.match(telegramMessages[0], /• Brent, спот \(EIA\): 98\.28/);
    assert.equal(Object.hasOwn(digestAssets, 'brent'), false, 'фьючерс BZ=F в дайджест не попадает');
    assert.equal(digestAttempts[1].outcome, 'sent', 'successful Telegram delivery is recorded');
    assert.equal(digestAttempts[1].reason, null);
    assert.deepEqual(healthcheckPings, ['/fixture-id', '/fixture-id'], 'successful digest delivery adds its run ping');
    assert.match(telegramMessages[0], /Самопроверка: 14 успешных запусков, 2 с ошибками за 24ч/,
      'the digest separately counts red selfcheck runs rather than only scheduled-job-runner errors');

    historyStatus = 'pending';
    nowMs = NativeDate.parse('2026-11-26T07:12:00.000Z'); // 10:12 MSK; next hourly retry
    const retryResponse = await handler(request());
    assert.equal(retryResponse.status, 200);
    assert.deepEqual(await retryResponse.json(), { status: 'digest_sent', overall_status: 'ok' });
    assert.equal(telegramMessages.length, 2, 'a pending row is retried on the next hourly run that same MSK day');
    assert.equal(digestAttempts[2].outcome, 'sent', 'a successful retry is recorded as sent');
    assert.deepEqual(healthcheckPings, ['/fixture-id', '/fixture-id', '/fixture-id']);

    nowMs = NativeDate.parse('2026-11-26T08:12:00.000Z'); // 11:12 MSK
    const sentResponse = await handler(request());
    assert.equal(sentResponse.status, 200);
    assert.deepEqual(await sentResponse.json(), { status: 'digest_sent', overall_status: 'ok' });
    assert.equal(telegramMessages.length, 2, 'sent history must not be delivered twice');
    assert.equal(countCalls, 2, 'sent history returns before another previous-digest read/count');
    assert.deepEqual(healthcheckPings, ['/fixture-id', '/fixture-id', '/fixture-id', '/fixture-id'],
      'an already-sent digest does not suppress the successful runner heartbeat');
    assert.deepEqual(
      [digestAttempts[3].outcome, digestAttempts[3].reason],
      ['skipped', 'daily_digest_already_sent'],
    );

    nowMs = NativeDate.parse('2026-11-28T06:12:00.000Z'); // Saturday 09:12 MSK
    const weekendUpdatedAt = new NativeDate(nowMs - 30 * 60 * 1000).toISOString();
    cachedAssetRowsOverride = [
      { id: 'brent-spot-eia', price: '98.28', updated_at: weekendUpdatedAt, as_of: '2026-11-27' },
      { id: 'gold', price: '4000', updated_at: weekendUpdatedAt, as_of: '2026-11-27' },
      { id: 'sp500', price: '6800', updated_at: weekendUpdatedAt, as_of: '2026-11-27' },
    ];
    const weekendResponse = await handler(request());
    assert.equal(weekendResponse.status, 200);
    assert.deepEqual(await weekendResponse.json(), { status: 'digest_sent', overall_status: 'ok' });
    assert.equal(telegramMessages.length, 3, 'Saturday still receives the usual morning digest');
    assert.match(telegramMessages[2], /Market Pulse — 28\.11/);
    assert.match(telegramMessages[2], /На выходных часть бирж закрыта/);
    assert.match(telegramMessages[2], /цены и даты последнего закрытия .* могут повторяться/);
    assert.match(telegramMessages[2], /это штатно, не ошибка/);
    assert.equal(digestAttempts[4].outcome, 'sent');
    assert.equal(countCalls, 3);
    assert.equal(healthcheckPings.length, 5);

    nowMs = NativeDate.parse('2026-11-26T08:12:00.000Z'); // restore weekday clock for future-date validation
    cachedAssetRowsOverride = [
      { id: 'brent-spot-eia', price: '98.28', updated_at: new NativeDate(nowMs - 30 * 60 * 1000).toISOString(), as_of: '2026-11-26' },
      { id: 'gold', price: '4000', updated_at: new NativeDate(nowMs - 30 * 60 * 1000).toISOString(), as_of: '2026-11-26' },
      { id: 'brent-spot-eia', price: '98.28', updated_at: new NativeDate(nowMs - 30 * 60 * 1000).toISOString(), as_of: '2026-11-27' },
    ];
    cachedAssetRowsOverride[0] = { id: 'gold', price: '4000', updated_at: new NativeDate(nowMs - 30 * 60 * 1000).toISOString(), as_of: '2026-11-26' };
    const invalidTimestampResponse = await handler(request());
    assert.equal(invalidTimestampResponse.status, 503);
    assert.match((await invalidTimestampResponse.json()).error, /Future brent-spot-eia as_of/);
    assert.equal(telegramMessages.length, 3, 'timestamp validation failure must not send an alert or digest');
    assert.equal(digestAttempts[5].outcome, 'skipped', 'asset validation failures count as skipped digest attempts');
    assert.match(digestAttempts[5].reason, /http_503: Future brent-spot-eia as_of/);
    assert.equal(healthcheckPings.length, 5, 'invalid source data returns 503 and does not add a success or /fail ping');

    failCachedAssets = true;
    const databaseFailure = await handler(request());
    assert.equal(databaseFailure.status, 500);
    assert.equal(healthcheckPings.at(-1), '/fixture-id/fail', 'database failures call the optional failure endpoint');
    healthcheckUrl = '';
    const databaseFailureWithoutMonitor = await handler(request());
    assert.equal(databaseFailureWithoutMonitor.status, 500);
    assert.equal(healthcheckPings.length, 6, 'an unset optional URL is silently skipped');
  } finally {
    delete globalThis.__scheduledJobRunnerHandler;
    if (previousDeno === undefined) delete globalThis.Deno;
    else globalThis.Deno = previousDeno;
    globalThis.Date = NativeDate;
    await rm(directory, { recursive: true, force: true });
  }
});
