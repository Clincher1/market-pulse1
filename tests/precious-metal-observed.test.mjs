import test from 'node:test';
import assert from 'node:assert/strict';
import { preciousMetalHistory } from '../supabase/functions/_shared/precious-metal-observed.mjs';

test('XPT/XPD history accepts only its own valid completed UTC observations', () => {
  const rows = [
    { instrument_id: 'gold_api_xpt_observed_daily', observation_date: '2026-12-01', price: 1200 },
    { instrument_id: 'gold_api_xpt_observed_daily', observation_date: '2026-12-02', price: 1210 },
    { instrument_id: 'gold_api_xpd_observed_daily', observation_date: '2026-12-02', price: 1100 },
    { instrument_id: 'gold_api_xpt_observed_daily', observation_date: '2026-12-03', price: 1220 },
    { instrument_id: 'gold_api_xpt_observed_daily', observation_date: '2026-12-04', price: 99999 },
    { instrument_id: 'gold_api_xpt_observed_daily', observation_date: 'bad-date', price: 1230 },
  ];
  const result = preciousMetalHistory(rows, 'gold_api_xpt_observed_daily', '2026-12-04T12:00:00Z', '2026-12-04T12:00:01Z');
  assert.deepEqual(result, [
    { date: '2026-12-01', value: 1200 },
    { date: '2026-12-02', value: 1210 },
    { date: '2026-12-03', value: 1220 },
  ]);
});

test('missing observations stay missing; no backfill or current-day point is invented', () => {
  const rows = [
    { instrument_id: 'gold_api_xpd_observed_daily', observation_date: '2026-12-01', price: 1000 },
    { instrument_id: 'gold_api_xpd_observed_daily', observation_date: '2026-12-03', price: 1010 },
  ];
  assert.deepEqual(
    preciousMetalHistory(rows, 'gold_api_xpd_observed_daily', '2026-12-04T00:00:00Z', '2026-12-04T00:00:01Z'),
    [{ date: '2026-12-01', value: 1000 }, { date: '2026-12-03', value: 1010 }],
  );
});
