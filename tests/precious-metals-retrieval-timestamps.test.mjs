import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';

import {
  BASE_MIGRATIONS,
  METALS,
  TIMESTAMP_MIGRATION,
  applyMigration,
  callObservation,
  createMigratedDatabase,
  readMigration,
  rowsFor,
  secondsAgo,
  tick,
  truncateSnapshots,
} from './helpers/precious-metals-db.mjs';

const sql = await readMigration(TIMESTAMP_MIGRATION);
const goldApiSource = await readFile(
  new URL('../supabase/functions/_shared/gold-api.ts', import.meta.url),
  'utf8',
);
const updateAssetsSource = await readFile(
  new URL('../supabase/functions/update-assets/index.ts', import.meta.url),
  'utf8',
);

function functionBody(name) {
  const start = sql.indexOf('CREATE OR REPLACE FUNCTION public.' + name);
  assert.notEqual(start, -1, name + ' must be replaced in the timestamp migration');
  const end = sql.indexOf('END $$;', start);
  assert.notEqual(end, -1, name + ' function body must be complete');
  return sql.slice(start, end);
}

/**
 * One migrated database is reused by the behavioural tests; each of them starts
 * from an empty snapshot table so the writers are exercised in isolation.
 */
let sharedDatabase;
function migratedDatabase() {
  sharedDatabase ??= createMigratedDatabase([...BASE_MIGRATIONS, TIMESTAMP_MIGRATION]);
  return sharedDatabase;
}

after(async () => {
  if (sharedDatabase) await (await sharedDatabase).close();
});

/** The migration text with dollar-quoted function/DO bodies removed. */
function migrationOutsideBodies() {
  return sql.replace(/\$\$[\s\S]*?\$\$/g, '');
}

// --- Static contract -------------------------------------------------------

test('all precious-metal RPCs keep the monotonic price and always record retrieval', () => {
  for (const metal of METALS) {
    const body = functionBody(metal.rpc);

    assert.match(body, new RegExp(`'${metal.instrument}','${metal.assetKey}'`), `${metal.rpc}: instrument/asset_key pair`);
    assert.match(body, new RegExp(`'https://api.gold-api.com/price/${metal.symbol}'`), `${metal.rpc}: provider URL`);
    assert.match(body, /retrieved_at,first_retrieved_at,updated_at/);
    assert.match(body, /now\(\),now\(\),now\(\)/);
    assert.match(body, /retrieved_at=EXCLUDED\.retrieved_at/, `${metal.rpc}: every call must refresh retrieved_at`);
    assert.match(
      body,
      /first_retrieved_at=COALESCE\(old\.first_retrieved_at,old\.retrieved_at,EXCLUDED\.first_retrieved_at\)/,
      `${metal.rpc}: first_retrieved_at must be preserved once known`,
    );
    assert.match(body, /price=CASE WHEN old\.price_timestamp < EXCLUDED\.price_timestamp THEN EXCLUDED\.price ELSE old\.price END/);
    assert.match(body, /price_timestamp=CASE WHEN old\.price_timestamp < EXCLUDED\.price_timestamp/);
    assert.match(body, /raw=CASE WHEN old\.price_timestamp < EXCLUDED\.price_timestamp THEN EXCLUDED\.raw ELSE old\.raw END/);
    assert.doesNotMatch(body, /WHERE old\.price_timestamp/, `${metal.rpc}: a stale observation must still record retrieval`);
    assert.match(body, /SECURITY INVOKER SET search_path = ''/);
  }
});

test('the migration re-asserts service-role-only execution for every writer', () => {
  for (const metal of METALS) {
    assert.match(
      sql,
      new RegExp(`REVOKE ALL ON FUNCTION public\\.${metal.rpc}\\(numeric,timestamptz\\) FROM PUBLIC,anon,authenticated;`),
      `${metal.rpc}: browser roles must not execute the writer`,
    );
    assert.match(
      sql,
      new RegExp(`GRANT EXECUTE ON FUNCTION public\\.${metal.rpc}\\(numeric,timestamptz\\) TO service_role;`),
      `${metal.rpc}: service_role must keep EXECUTE`,
    );
  }
});

test('the only data statement outside the RPC bodies backfills first_retrieved_at', () => {
  const outside = migrationOutsideBodies();
  const writes = outside.match(/\b(insert\s+into|update|delete\s+from)\s+public\.asset_price_snapshots_v2/gi) ?? [];
  assert.equal(writes.length, 1, 'exactly one backfill statement may touch stored rows');

  const backfill = /UPDATE public\.asset_price_snapshots_v2\s+SET first_retrieved_at = retrieved_at\s+WHERE first_retrieved_at IS NULL\s+AND instrument_id IN \(([^)]*)\)/i.exec(outside);
  assert.ok(backfill, 'first_retrieved_at must be backfilled from the row\'s own retrieved_at');
  for (const metal of METALS) assert.ok(backfill[1].includes(`'${metal.instrument}'`), `${metal.instrument}: must be backfilled`);
  // The backfill statement itself must assign nothing but first_retrieved_at.
  const statement = outside.slice(outside.search(/UPDATE public\.asset_price_snapshots_v2/i)).split(';')[0];
  const assigned = [...statement.matchAll(/(\w+)\s*=/g)].map((match) => match[1]);
  assert.deepEqual(assigned, ['first_retrieved_at'], 'the backfill may not rewrite other columns');
});

test('the timestamp migration is the newest definition of the three writers', async () => {
  const files = (await readdir(new URL('../supabase/migrations/', import.meta.url))).sort();
  assert.ok(files.includes(TIMESTAMP_MIGRATION), 'migration must be present in supabase/migrations');
  for (const metal of METALS) {
    const later = files.slice(files.indexOf(TIMESTAMP_MIGRATION) + 1);
    for (const file of later) {
      const text = await readMigration(file);
      assert.ok(!text.includes(`FUNCTION public.${metal.rpc}`), `${file} redefines ${metal.rpc} after the timestamp migration`);
    }
  }
});

test('SQL instruments and RPC names match the Edge writer constants', () => {
  for (const metal of METALS) {
    assert.ok(
      goldApiSource.includes(`export const GOLD_API_${metal.symbol}_INSTRUMENT = '${metal.instrument}';`),
      `${metal.symbol}: instrument constant drifted from the migration`,
    );
    assert.match(
      updateAssetsSource,
      new RegExp(`fetchPreciousMetal\\("${metal.assetKey}", "${metal.symbol}"[\\s\\S]{0,200}"${metal.rpc}"`),
      `${metal.assetKey}: writer must call ${metal.rpc}`,
    );
  }
});

// --- Execution on a real PostgreSQL engine ---------------------------------

test('the migration slice applies to PostgreSQL and registers all three series', async () => {
  const db = await createMigratedDatabase([...BASE_MIGRATIONS, TIMESTAMP_MIGRATION]);
  const { rows } = await db.query(
    `select id, asset_key, provider, provider_symbol, enabled
       from public.asset_instruments_v2
      where asset_key in ('silver','platinum','palladium')
      order by asset_key`,
  );
  assert.deepEqual(rows.map((row) => [row.id, row.provider, row.provider_symbol, row.enabled]), [
    ['gold_api_xpd_observed_daily', 'gold-api', 'XPD', true],
    ['gold_api_xpt_observed_daily', 'gold-api', 'XPT', true],
    ['gold_api_xag_observed_daily', 'gold-api', 'XAG', true],
  ]);
  await db.close();
});

test('a newer observation advances price and retrieval but keeps the first retrieval', async (t) => {
  const db = await migratedDatabase();
  await truncateSnapshots(db);

  for (const metal of METALS) {
    const firstAt = secondsAgo(7200);
    const secondAt = secondsAgo(3600);
    await callObservation(db, metal, metal.okPrice, firstAt);
    await tick();
    const [afterFirst] = await rowsFor(db, metal);
    await callObservation(db, metal, metal.updatedPrice, secondAt);
    const [afterSecond] = await rowsFor(db, metal);

    assert.equal(afterSecond.instrument_id, metal.instrument);
    assert.equal(afterSecond.asset_key, metal.assetKey);
    assert.equal(afterSecond.source_url, `https://api.gold-api.com/price/${metal.symbol}`);
    assert.equal(Number(afterSecond.price), metal.updatedPrice, `${metal.assetKey}: newer quote must replace the price`);
    assert.equal(afterSecond.price_timestamp.toISOString(), secondAt, `${metal.assetKey}: observation time must move forward`);
    assert.ok(
      afterSecond.retrieved_at > afterFirst.retrieved_at,
      `${metal.assetKey}: retrieved_at must advance on every successful write`,
    );
    assert.equal(
      afterSecond.first_retrieved_at.toISOString(),
      afterFirst.first_retrieved_at.toISOString(),
      `${metal.assetKey}: first_retrieved_at must be preserved`,
    );
    assert.equal(Number(afterFirst.price), metal.okPrice);
  }
});

test('an older observation cannot roll a row back but still records the retrieval', async (t) => {
  const db = await migratedDatabase();
  await truncateSnapshots(db);

  for (const metal of METALS) {
    await callObservation(db, metal, metal.okPrice, secondsAgo(3600));
    await tick();
    const [beforeStale] = await rowsFor(db, metal);
    await callObservation(db, metal, metal.stalePrice, secondsAgo(7200));
    const [afterStale] = await rowsFor(db, metal);

    assert.equal(Number(afterStale.price), metal.okPrice, `${metal.assetKey}: stale quote must not overwrite the price`);
    assert.equal(
      afterStale.price_timestamp.toISOString(),
      beforeStale.price_timestamp.toISOString(),
      `${metal.assetKey}: stale quote must not move price_timestamp`,
    );
    assert.deepEqual(afterStale.raw, beforeStale.raw, `${metal.assetKey}: stale quote must not rewrite raw provenance`);
    assert.ok(
      afterStale.retrieved_at > beforeStale.retrieved_at,
      `${metal.assetKey}: a successful stale write must still advance retrieved_at`,
    );
    assert.equal(
      afterStale.first_retrieved_at.toISOString(),
      beforeStale.first_retrieved_at.toISOString(),
      `${metal.assetKey}: first_retrieved_at must survive a stale write`,
    );
    assert.equal(Number(afterStale.price), metal.okPrice);
    assert.equal(afterStale.raw.method, 'last_received_quote_per_utc_day');
    assert.equal(afterStale.raw.not_official_close, true);
  }
});

test('repeating the same provider timestamp does not rewrite the stored price', async (t) => {
  const db = await migratedDatabase();
  await truncateSnapshots(db);

  const metal = METALS[0];
  const at = secondsAgo(1800);
  await callObservation(db, metal, metal.okPrice, at);
  await tick();
  const [before] = await rowsFor(db, metal);
  await callObservation(db, metal, metal.updatedPrice, at);
  const [after] = await rowsFor(db, metal);

  assert.equal(Number(after.price), metal.okPrice, 'an equal timestamp keeps the first stored quote');
  assert.equal(after.retrieved_at > before.retrieved_at, true);
  assert.equal(after.first_retrieved_at.toISOString(), before.first_retrieved_at.toISOString());
});

test('observations are filed by their own UTC day, including across midnight', async (t) => {
  const db = await migratedDatabase();
  await truncateSnapshots(db);

  const metal = METALS[1];
  const day = new Date(Date.now() - 2 * 86400_000).toISOString().slice(0, 10);
  const nextDay = new Date(Date.parse(`${day}T00:00:00Z`) + 86400_000).toISOString().slice(0, 10);
  await callObservation(db, metal, metal.okPrice, `${day}T23:59:30Z`);
  await callObservation(db, metal, metal.updatedPrice, `${nextDay}T00:00:30Z`);

  const rows = await rowsFor(db, metal);
  assert.deepEqual(
    rows.map((row) => [row.observation_date.toISOString().slice(0, 10), Number(row.price)]),
    [[day, metal.okPrice], [nextDay, metal.updatedPrice]],
  );
});

test('implausible or out-of-window observations are rejected and write nothing', async (t) => {
  const db = await migratedDatabase();
  await truncateSnapshots(db);

  for (const metal of METALS) {
    const rejected = [
      ['NaN', 'NaN', secondsAgo(600)],
      ['null price', null, secondsAgo(600)],
      ['below range', metal.lowPrice, secondsAgo(600)],
      ['above range', 1_000_000, secondsAgo(600)],
      ['future timestamp', metal.okPrice, new Date(Date.now() + 10 * 60_000).toISOString()],
      ['stale timestamp', metal.okPrice, secondsAgo(4 * 86400)],
    ];
    for (const [label, price, at] of rejected) {
      await assert.rejects(
        () => callObservation(db, metal, price, at),
        new RegExp(`Invalid ${metal.assetKey} observation`),
        `${metal.assetKey}: ${label} must be rejected`,
      );
    }
    assert.deepEqual(await rowsFor(db, metal), [], `${metal.assetKey}: rejected input must not create a row`);
  }
});

test('only service_role may execute the writer RPCs', async (t) => {
  const db = await migratedDatabase();
  await truncateSnapshots(db);

  const metal = METALS[2];
  for (const role of ['anon', 'authenticated']) {
    await db.exec(`set role ${role}`);
    try {
      await db.query(`select public.${metal.rpc}($1, $2)`, [metal.okPrice, secondsAgo(600)]);
      assert.fail(`${role} must not execute ${metal.rpc}`);
    } catch (error) {
      assert.match(error.message, /permission denied for function/);
    } finally {
      await db.exec('reset role');
    }
  }

  await db.exec('set role service_role');
  try {
    await db.query(`select public.${metal.rpc}($1, $2)`, [metal.okPrice, secondsAgo(600)]);
  } finally {
    await db.exec('reset role');
  }
  assert.equal((await rowsFor(db, metal)).length, 1, 'service_role writes the observation');
});

test('applying the migration backfills first_retrieved_at and fails closed on drift', async (t) => {
  const db = await createMigratedDatabase();
  t.after(() => db.close());

  // Rows written by the previous writer functions know only retrieved_at.
  const at = secondsAgo(1800);
  for (const metal of METALS) await callObservation(db, metal, metal.okPrice, at);
  const before = {};
  for (const metal of METALS) before[metal.instrument] = (await rowsFor(db, metal))[0];
  for (const metal of METALS) {
    assert.equal(before[metal.instrument].first_retrieved_at, null, `${metal.assetKey}: fixture starts without first_retrieved_at`);
  }

  // A drifted instrument must stop the migration instead of writing to the wrong series.
  await db.exec(`update public.asset_instruments_v2 set enabled = false where id = 'gold_api_xpt_observed_daily'`);
  await assert.rejects(
    () => applyMigration(db, TIMESTAMP_MIGRATION),
    /Precious-metal instruments are missing or drifted: gold_api_xpt_observed_daily/,
  );
  await db.exec(`update public.asset_instruments_v2 set enabled = true where id = 'gold_api_xpt_observed_daily'`);

  await applyMigration(db, TIMESTAMP_MIGRATION);

  for (const metal of METALS) {
    const [row] = await rowsFor(db, metal);
    assert.equal(
      row.first_retrieved_at.toISOString(),
      before[metal.instrument].retrieved_at.toISOString(),
      `${metal.assetKey}: first_retrieved_at must come from the row's own retrieved_at`,
    );
    assert.equal(Number(row.price), metal.okPrice, `${metal.assetKey}: the backfill must not touch the price`);
    assert.equal(
      row.price_timestamp.toISOString(),
      before[metal.instrument].price_timestamp.toISOString(),
      `${metal.assetKey}: the backfill must not touch price_timestamp`,
    );
  }

  // After the backfill a newer observation advances retrieved_at only.
  const metal = METALS[0];
  await tick();
  await callObservation(db, metal, metal.updatedPrice, secondsAgo(600));
  const [afterUpdate] = await rowsFor(db, metal);
  assert.equal(Number(afterUpdate.price), metal.updatedPrice);
  assert.equal(
    afterUpdate.first_retrieved_at.toISOString(),
    before[metal.instrument].retrieved_at.toISOString(),
    'first_retrieved_at must survive the first post-migration write',
  );
});
