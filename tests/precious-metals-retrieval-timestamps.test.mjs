import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const sql = await readFile(
  new URL('../supabase/migrations/20261205133000_precious_metals_retrieval_timestamps.sql', import.meta.url),
  'utf8',
);

const functions = [
  'record_silver_observation',
  'record_platinum_observation',
  'record_palladium_observation',
];

test('all precious-metal RPCs update last retrieval and preserve first retrieval', () => {
  for (const name of functions) {
    const start = sql.indexOf('CREATE OR REPLACE FUNCTION public.' + name);
    assert.notEqual(start, -1, name + ' must be replaced in the new migration');
    const end = sql.indexOf('END $$;', start);
    assert.notEqual(end, -1, name + ' function body must be complete');
    const body = sql.slice(start, end);

    assert.match(body, /retrieved_at,first_retrieved_at,updated_at/);
    assert.match(body, /now\(\),now\(\),now\(\)/);
    assert.match(body, /retrieved_at=EXCLUDED\.retrieved_at/);
    assert.match(body, /first_retrieved_at=COALESCE\(old\.first_retrieved_at,old\.retrieved_at,EXCLUDED\.first_retrieved_at\)/);
    assert.match(body, /price_timestamp=CASE WHEN old\.price_timestamp < EXCLUDED\.price_timestamp/);
    assert.doesNotMatch(body, /WHERE old\.price_timestamp/);
    assert.match(body, /SECURITY INVOKER SET search_path = ''/);
  }
});

test('the migration does not rewrite existing observation rows outside the RPC bodies', () => {
  const functionEnd = 'END ' + String.fromCharCode(36, 36) + ';';
  const afterFunctions = sql.slice(sql.lastIndexOf(functionEnd) + functionEnd.length);
  assert.doesNotMatch(afterFunctions, /^\s*(UPDATE|INSERT)\s+public\.asset_price_snapshots_v2/im);
  assert.match(afterFunctions, /NOTIFY pgrst, 'reload schema'/);
});
