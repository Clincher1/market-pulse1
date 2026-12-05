/**
 * Minimal PostgreSQL harness for the precious-metal writer RPCs.
 *
 * The repository has no database service in CI, so the SQL contract is checked
 * by executing the real migration files on an in-process PostgreSQL (PGlite).
 * Only the migrations that define the objects under test are replayed, in
 * filename order, on top of a small prelude that provides the database roles
 * Supabase creates (anon, authenticated, service_role) and the `cached_assets`
 * table touched by the source-label guards.
 *
 * Everything else (columns, constraints, functions, grants, views) comes from
 * the migration files themselves, so a drift in those files fails the test
 * instead of passing a hand-written fixture.
 */
import { readFile } from 'node:fs/promises';

const MIGRATIONS_URL = new URL('../../supabase/migrations/', import.meta.url);

/** Migrations that must exist before the timestamp migration under test. */
export const BASE_MIGRATIONS = [
  '20261022100000_stage3_price_snapshots.sql',
  '20261022101000_stage3_snapshot_key.sql',
  '20261123171000_gold_retrieval_timestamps.sql',
  '20261205120000_silver_gold_api_observed_series.sql',
  '20261205130000_precious_metals_xpt_xpd.sql',
];

/** The migration that rewrites the three writer RPCs. */
export const TIMESTAMP_MIGRATION = '20261205133000_precious_metals_retrieval_timestamps.sql';

/** One row per precious-metal writer; the single source of truth for the tests. */
export const METALS = [
  {
    assetKey: 'silver',
    instrument: 'gold_api_xag_observed_daily',
    symbol: 'XAG',
    rpc: 'record_silver_observation',
    lowPrice: 0.5,
    okPrice: 46.35,
    updatedPrice: 46.9,
    stalePrice: 40,
  },
  {
    assetKey: 'platinum',
    instrument: 'gold_api_xpt_observed_daily',
    symbol: 'XPT',
    rpc: 'record_platinum_observation',
    lowPrice: 9.99,
    okPrice: 1250.25,
    updatedPrice: 1268.5,
    stalePrice: 1180,
  },
  {
    assetKey: 'palladium',
    instrument: 'gold_api_xpd_observed_daily',
    symbol: 'XPD',
    rpc: 'record_palladium_observation',
    lowPrice: 9.99,
    okPrice: 1180.75,
    updatedPrice: 1199.5,
    stalePrice: 1100,
  },
];

const PRELUDE = `
create role anon;
create role authenticated;
-- Supabase grants service_role BYPASSRLS; without it every writer call would be
-- stopped by the row level security policies on the snapshot table.
create role service_role bypassrls;
create table public.cached_assets (
  id text primary key,
  change numeric,
  sparkline jsonb not null default '[]'::jsonb,
  spark_dates jsonb not null default '[]'::jsonb,
  source_label text,
  updated_at timestamptz not null default now()
);
`;

export async function readMigration(file) {
  return await readFile(new URL(file, MIGRATIONS_URL), 'utf8');
}

/**
 * Boots an in-process PostgreSQL with the Supabase roles and applies the given
 * migration files in order.
 */
export async function createMigratedDatabase(files = BASE_MIGRATIONS) {
  const { PGlite } = await import('@electric-sql/pglite');
  const db = new PGlite();
  await db.exec(PRELUDE);
  for (const file of files) await applyMigration(db, file);
  return db;
}

export async function applyMigration(db, file) {
  await db.exec(await readMigration(file));
}

/** PostgreSQL now() is per transaction; give consecutive calls distinct times. */
export function tick(milliseconds = 15) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

export function secondsAgo(seconds) {
  return new Date(Date.now() - seconds * 1000).toISOString();
}

export async function callObservation(db, metal, price, at) {
  await db.query(`select public.${metal.rpc}($1, $2)`, [price, at]);
}

export async function rowsFor(db, metal) {
  const { rows } = await db.query(
    `select instrument_id, asset_key, observation_date, price, price_timestamp,
            source_url, raw, retrieved_at, first_retrieved_at, updated_at
       from public.asset_price_snapshots_v2
      where instrument_id = $1
      order by observation_date`,
    [metal.instrument],
  );
  return rows;
}

export async function truncateSnapshots(db) {
  await db.exec('truncate table public.asset_price_snapshots_v2');
}
