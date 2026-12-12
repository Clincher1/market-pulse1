import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createSnapshotHeartbeatReport, freshnessWarning, formatSnapshotHeartbeat, isCatchUpRun, metalsOpenMinutes, runSnapshotWithHeartbeat, sendSnapshotHeartbeat, snapshotChartTickers, snapshotHeartbeatTickers, staleSnapshotItems } from '../scripts/snapshot-heartbeat.mjs';

// Снимок с 09.12.2026 — пять пунктов: спот Brent U.S. EIA и четыре металла.
const snapshot = {
  exportedAt: '2026-10-28T06:10:12.000Z',
  items: ['RBRTE.D', 'XAU', 'XAG', 'XPT', 'XPD'].map(ticker => ({ ticker })),
};

test('full success uses exact template, actual MSK run time, count, and elapsed duration', async () => {
  const moments = [new Date('2026-10-28T06:10:00.000Z'), new Date('2026-10-28T06:10:12.000Z')];
  let sent;
  const result = await runSnapshotWithHeartbeat({
    refresh: async () => snapshot,
    notify: async ({ message }) => { sent = message; return { ok: true }; },
    now: () => moments.shift(),
  });
  assert.equal(sent, '✅ Snapshot OK — 09:10 MSK. Instruments: 5/5. Took 12s.');
  assert.equal(result.report.outcome, 'ok');
});

test('stale heartbeat adds only the catch-up line; fresh heartbeat keeps the normal message', async () => {
  const startedAt = new Date('2026-10-28T12:10:00.000Z');
  const staleHeartbeat = '2026-10-28T06:09:59.999Z';
  const freshHeartbeat = '2026-10-28T07:10:00.000Z';
  const catchUpLine = 'Догоняющий прогон: предыдущий слот пропущен шедулером';
  const expectedNormal = '✅ Snapshot OK — 15:10 MSK. Instruments: 5/5. Took 12s.';

  assert.equal(isCatchUpRun(staleHeartbeat, startedAt), true);
  assert.equal(isCatchUpRun(freshHeartbeat, startedAt), false);
  assert.equal(isCatchUpRun('2026-10-28T06:10:00.000Z', startedAt), false);
  assert.equal(isCatchUpRun(null, startedAt), true);

  async function messageFor(lastHeartbeat) {
    const moments = [startedAt, new Date(startedAt.getTime() + 12000)];
    let message;
    await runSnapshotWithHeartbeat({
      refresh: async () => snapshot,
      notify: async ({ message: value }) => { message = value; return { ok: true }; },
      now: () => moments.shift(),
      catchUp: isCatchUpRun(lastHeartbeat, startedAt),
    });
    return message;
  }

  assert.equal(await messageFor(staleHeartbeat), `${expectedNormal}\n${catchUpLine}`);
  assert.equal(await messageFor(freshHeartbeat), expectedNormal);
});

test('Brent partial failure identifies the instrument by human name', async () => {
  const moments = [new Date('2026-10-28T06:10:00.000Z'), new Date('2026-10-28T06:10:14.000Z')];
  let sent;
  const result = await runSnapshotWithHeartbeat({
    refresh: async () => { throw new Error('RBRTE.D: source unavailable; original file unchanged'); },
    notify: async ({ message }) => { sent = message; return { ok: true }; },
    now: () => moments.shift(),
  });
  assert.equal(sent, '⚠️ Snapshot partial — 09:10 MSK. Brent failed (source error). Other instruments OK. Took 14s.');
  assert.equal(result.report.instrument, 'Brent');
});

test('Telegram failure logs and retries once after 60 seconds without blocking snapshot generation', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'snapshot-heartbeat-'));
  const output = join(directory, 'snapshot.json');
  const moments = [new Date('2026-10-28T06:10:00.000Z'), new Date('2026-10-28T06:10:02.000Z')];
  const logs = [];
  const waits = [];
  let attempts = 0;
  try {
    const result = await runSnapshotWithHeartbeat({
      refresh: async () => {
        await writeFile(output, JSON.stringify(snapshot));
        return snapshot;
      },
      notify: options => sendSnapshotHeartbeat({
        ...options,
        token: 'bot-token',
        chatId: 'private-owner-id',
        fetchImpl: async () => { attempts++; throw new Error('network unavailable'); },
        sleepImpl: async ms => { waits.push(ms); },
        logger: line => logs.push(line),
      }),
      now: () => moments.shift(),
      logger: () => {},
    });
    assert.equal(JSON.parse(await readFile(output, 'utf8')).items.length, 5);
    assert.equal(result.notification.ok, false);
    assert.equal(attempts, 2);
    assert.deepEqual(waits, [60000]);
    assert.equal(logs.length, 2);
    assert.match(logs[0], /attempt 1\/2/);
    assert.match(logs[1], /attempt 2\/2/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('состав пульса совпадает с составом снимка: пять тикеров и пять графиков', () => {
  // Пульс отвечает «снимок полный?», поэтому его эталон обязан совпадать с
  // контрактом снимка. Пока здесь было два инструмента, каждый прогон после
  // перехода на пять пунктов сообщал «❌ Snapshot failed».
  assert.deepEqual(snapshotHeartbeatTickers(), ['RBRTE.D', 'XAU', 'XAG', 'XPT', 'XPD']);
  assert.deepEqual(snapshotHeartbeatTickers(), snapshotChartTickers());
});

test('пропавший металл — частичный отказ с именем пункта, пропавшие два — отказ целиком', () => {
  const four = { exportedAt: snapshot.exportedAt, items: snapshot.items.filter(item => item.ticker !== 'XAG') };
  const partial = createSnapshotHeartbeatReport({ snapshot: four, durationSeconds: 9 });
  assert.equal(partial.outcome, 'partial');
  assert.equal(partial.instrument, 'Silver');
  assert.equal(partial.error, 'not in snapshot');

  const three = { exportedAt: snapshot.exportedAt, items: snapshot.items.filter(item => !['XAG', 'XPD'].includes(item.ticker)) };
  const failed = createSnapshotHeartbeatReport({ snapshot: three, durationSeconds: 9 });
  assert.equal(failed.outcome, 'failed');
  assert.match(failed.error, /missing 2 of 5 instruments: XAG, XPD/);

  const complete = createSnapshotHeartbeatReport({ snapshot, durationSeconds: 9 });
  assert.equal(complete.outcome, 'ok');
  assert.equal(complete.okCount, 5);
  assert.equal(complete.totalCount, 5);
});

test('свежесть: отставшие металлы называются по тикеру и возрасту, Brent в проверку не входит', () => {
  // 10.12.2026: gold-api.com отдавал цены трёхчасовой давности, а пульс бодро
  // писал «Instruments: 5/5» — формально правда, по сути молчание о проблеме.
  const now = new Date('2026-12-10T10:00:00Z');
  const items = [
    { ticker: 'RBRTE.D', observedAt: '2026-12-08' },
    { ticker: 'XAU', observedAt: '2026-12-10T09:35:00.580Z' },
    { ticker: 'XAG', observedAt: '2026-12-10T06:54:37.000Z' },
    { ticker: 'XPT', observedAt: '2026-12-10T06:54:40.000Z' },
    { ticker: 'XPD', observedAt: '2026-12-10T09:59:00.000Z' },
  ];
  assert.deepEqual(staleSnapshotItems({ items }, now), [
    { ticker: 'XAG', ageMinutes: 185, sessionMinutes: 185 },
    { ticker: 'XPT', ageMinutes: 185, sessionMinutes: 185 },
  ]);
  assert.equal(freshnessWarning({ items }, now), '⚠️ Наблюдения отстают: XAG 3 ч 5 мин, XPT 3 ч 5 мин');

  const fresh = { items: items.filter(item => ['RBRTE.D', 'XAU', 'XPD'].includes(item.ticker)) };
  assert.equal(freshnessWarning(fresh, now), '');
  assert.deepEqual(staleSnapshotItems({ items: [{ ticker: 'XAU' }] }, now), [], 'без observedAt возраст не выдумывается');
});

test('сообщение об успехе добавляет строку о свежести только когда она нужна', () => {
  const now = new Date('2026-12-10T10:00:00Z');
  const stale = {
    exportedAt: '2026-12-10T10:00:21.000Z',
    items: [
      { ticker: 'RBRTE.D', observedAt: '2026-12-08' },
      { ticker: 'XAU', observedAt: '2026-12-10T09:35:00Z' },
      { ticker: 'XAG', observedAt: '2026-12-10T06:54:00Z' },
      { ticker: 'XPT', observedAt: '2026-12-10T09:58:00Z' },
      { ticker: 'XPD', observedAt: '2026-12-10T09:59:00Z' },
    ],
  };
  const report = createSnapshotHeartbeatReport({ snapshot: stale, durationSeconds: 7 });
  assert.equal(report.outcome, 'ok');
  const message = formatSnapshotHeartbeat(report, { timestamp: now });
  assert.equal(message, '✅ Snapshot OK — 13:00 MSK. Instruments: 5/5. Took 7s.\n⚠️ Наблюдения отстают: XAG 3 ч 6 мин');

  const allFresh = { ...stale, items: stale.items.map(item => ({ ...item, observedAt: '2026-12-10T09:58:00Z' })) };
  const freshReport = createSnapshotHeartbeatReport({ snapshot: allFresh, durationSeconds: 7 });
  assert.equal(
    formatSnapshotHeartbeat(freshReport, { timestamp: now }),
    '✅ Snapshot OK — 13:00 MSK. Instruments: 5/5. Took 7s.',
  );
});

test('Выходные: закрытый рынок металлов — не отставание источника', () => {
  // 12.12.2026 — суббота: золото закрылось в пятницу вечером, серебро
  // обновилось утром, Brent EIA живёт по недельному календарю.
  const items = [
    { ticker: 'XAU', observedAt: '2026-12-11T22:08:00Z' },
    { ticker: 'XAG', observedAt: '2026-12-12T06:54:00Z' },
    { ticker: 'RBRTE.D', observedAt: '2026-12-08' },
  ];
  assert.equal(freshnessWarning({ items }, new Date('2026-12-12T07:13:00Z')), '',
    'в субботу предупреждения нет');
  // Воскресенье, рынок ещё закрыт — тоже нет.
  assert.equal(freshnessWarning({ items }, new Date('2026-12-13T12:00:00Z')), '');
  // Понедельник 00:30 UTC: рынок открыт с воскресенья 23:00, то есть 90 минут.
  assert.match(freshnessWarning({ items }, new Date('2026-12-14T00:30:00Z')), /XAU/);
});

test('Сессия металлов: 30 минут после открытия — не отставание, 61-я — уже да', () => {
  const items = [{ ticker: 'XAU', observedAt: '2026-12-11T22:08:00Z' }];
  assert.equal(staleSnapshotItems({ items }, new Date('2026-12-13T23:30:00Z')).length, 0);
  assert.equal(staleSnapshotItems({ items }, new Date('2026-12-14T00:00:00Z')).length, 0, 'ровно 60 открытых минут — порог не превышен');
  const stale = staleSnapshotItems({ items }, new Date('2026-12-14T00:01:00Z'));
  assert.equal(stale.length, 1);
  // В сообщении остаётся настоящий возраст наблюдения, а не открытые минуты.
  assert.equal(stale[0].ageMinutes, 2993, 'пятница 22:08 → понедельник 00:01 по часам');
  assert.equal(stale[0].sessionMinutes, 61);
});

test('В рабочий день отставание считается как раньше, без скидок', () => {
  const items = [{ ticker: 'XAU', observedAt: '2026-12-10T06:55:00Z' }];
  const stale = staleSnapshotItems({ items }, new Date('2026-12-10T10:00:00Z'));
  assert.equal(stale.length, 1);
  assert.equal(stale[0].ageMinutes, 185);
  assert.equal(stale[0].sessionMinutes, 185);
});

test('Открытые минуты считаются по недельному расписанию металлов', () => {
  const minute = 60 * 1000;
  const at = iso => Date.parse(iso);
  // Пятница 21:30 → 22:30 UTC: открыто 30 минут из 60.
  assert.equal(metalsOpenMinutes(at('2026-12-11T21:30:00Z'), at('2026-12-11T22:30:00Z')), 30);
  // Вся суббота закрыта.
  assert.equal(metalsOpenMinutes(at('2026-12-12T00:00:00Z'), at('2026-12-12T23:00:00Z')), 0);
  // Воскресенье 22:30 → 23:30: открыто 30 минут.
  assert.equal(metalsOpenMinutes(at('2026-12-13T22:30:00Z'), at('2026-12-13T23:30:00Z')), 30);
  // Понедельник целиком открыт.
  assert.equal(metalsOpenMinutes(at('2026-12-14T00:00:00Z'), at('2026-12-14T06:00:00Z')), 360);
  // Пустой и обратный интервал — ноль, без исключений.
  assert.equal(metalsOpenMinutes(at('2026-12-14T00:00:00Z'), at('2026-12-14T00:00:00Z')), 0);
  assert.equal(metalsOpenMinutes(at('2026-12-14T06:00:00Z'), at('2026-12-14T00:00:00Z')), 0);
  assert.equal(metalsOpenMinutes(Number.NaN, at('2026-12-14T00:00:00Z')), 0);
  assert.equal(minute, 60000);
});
