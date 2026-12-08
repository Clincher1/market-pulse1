import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, readdirSync } from 'node:fs';

/**
 * Сторож меток получения у трёх металлов gold-api.
 *
 * `asset_price_snapshots_v2` различает первое получение (`first_retrieved_at`,
 * не двигается) и последнее обновление (`retrieved_at`). Золото писало обе
 * метки, а серебро, платина и палладий — только вторую: историю их строк
 * нельзя было отличить «пришло поздно» от «переписали». Проверка держит
 * миграцию, которая это выровняла.
 */

const dir = new URL('../supabase/migrations/', import.meta.url);
const files = readdirSync(dir).filter((name) => name.endsWith('.sql')).sort();

function migrationMentioning(fn) {
  let found = null;
  for (const name of files) {
    const source = readFileSync(new URL(name, dir), 'utf8');
    if (source.includes(fn) && source.includes('first_retrieved_at')) found = { name, source };
  }
  return found;
}

test('все три писателя металлов пишут метку первого получения', () => {
  for (const fn of ['record_silver_observation', 'record_platinum_observation', 'record_palladium_observation']) {
    const found = migrationMentioning(fn);
    assert.ok(found, `${fn}: нет миграции, которая пишет first_retrieved_at`);
    assert.match(found.source, /retrieved_at=EXCLUDED\.retrieved_at/);
    // Метка не должна съезжать вперёд при обновлении строки.
    assert.match(found.source, /first_retrieved_at=COALESCE\(old\.first_retrieved_at, old\.retrieved_at, EXCLUDED\.first_retrieved_at\)/);
  }
});

test('правило «обновляем только более новую точку» не потеряно', () => {
  const found = migrationMentioning('record_silver_observation');
  assert.match(found.source, /WHERE old\.price_timestamp < EXCLUDED\.price_timestamp/);
});

test('строки, записанные до миграции, получают метку из своего retrieved_at', () => {
  const found = migrationMentioning('record_silver_observation');
  assert.match(found.source, /SET first_retrieved_at = COALESCE\(first_retrieved_at, retrieved_at\)/);
  for (const instrument of ['gold_api_xag_observed_daily', 'gold_api_xpt_observed_daily', 'gold_api_xpd_observed_daily']) {
    assert.ok(found.source.includes(instrument), `вне области обновления: ${instrument}`);
  }
});
