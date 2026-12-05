import test from 'node:test';
import assert from 'node:assert/strict';
import { silverHistory } from '../supabase/functions/_shared/silver-observed.mjs';

const instrument = 'gold_api_xag_observed_daily';

test('silver history keeps only valid rows for its own instrument and completed UTC days', () => {
  const rows = [
    { instrument_id: instrument, observation_date: '2026-12-01', price: 46.1 },
    { instrument_id: instrument, observation_date: '2026-12-02', price: 46.2 },
    { instrument_id: 'gold_api_xau_observed_daily', observation_date: '2026-12-02', price: 3800 },
    { instrument_id: instrument, observation_date: '2026-12-03', price: 0 },
    { instrument_id: instrument, observation_date: 'not-a-date', price: 46.3 },
  ];
  assert.deepEqual(silverHistory(rows, '2026-12-03T10:00:00.000Z', '2026-12-03T10:01:00.000Z'),
    [{ date: '2026-12-01', value: 46.1 }, { date: '2026-12-02', value: 46.2 }]);
});

test('silver history excludes the current UTC day and future dates', () => {
  const rows = [
    { instrument_id: instrument, observation_date: '2026-12-04', price: 46.4 },
    { instrument_id: instrument, observation_date: '2026-12-05', price: 46.5 },
  ];
  assert.deepEqual(silverHistory(rows, '2026-12-05T08:00:00.000Z', '2026-12-05T08:01:00.000Z'),
    [{ date: '2026-12-04', value: 46.4 }]);
});

test('silver history is capped to the newest 30 observations', () => {
  const rows = Array.from({ length: 30 }, (_, index) => {
    const day = String(index + 1).padStart(2, '0');
    return { instrument_id: instrument, observation_date: `2026-11-${day}`, price: 40 + index / 10 };
  });
  const result = silverHistory(rows, '2026-12-01T00:00:00.000Z', '2026-12-01T00:01:00.000Z');
  assert.equal(result.length, 30);
  assert.equal(result[0].date, '2026-11-01');
  assert.equal(result.at(-1).date, '2026-11-30');
});
