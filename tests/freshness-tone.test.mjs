import assert from 'node:assert/strict';
import test from 'node:test';
import { freshnessTone, quoteTimestampUnverified } from '../src/lib/asOf.ts';

test('intraday quote freshness uses the instrument age budget, not only calendar date', () => {
  const now = new Date('2026-12-02T18:00:00.000Z');
  assert.equal(freshnessTone('2026-12-02T17:55:00.000Z', now, 180), 'live');
  assert.equal(freshnessTone('2026-12-02T14:59:00.000Z', now, 180), 'stale');
  // Exactly 120 minutes is still within the configured budget.
  assert.equal(freshnessTone('2026-12-02T16:00:00.000Z', now, 120), 'live');
  // 119 minutes exceeds a stricter 118-minute budget.
  assert.equal(freshnessTone('2026-12-02T16:01:00.000Z', now, 118), 'stale');
});

test('date-only market observations keep calendar-based closed/stale semantics', () => {
  const now = new Date('2026-12-02T18:00:00.000Z');
  assert.equal(freshnessTone('2026-12-02', now, 180), 'closed');
  assert.equal(freshnessTone('2026-12-01', now, 180), 'stale');
});

test('invalid or missing timestamp cannot be labelled as a live quote with an age budget', () => {
  const now = new Date('2026-12-02T18:00:00.000Z');
  assert.equal(freshnessTone(undefined, now, 180), 'closed');
  assert.equal(freshnessTone('not-a-date', now, 180), 'closed');
});

test('future intraday observations and an invalid reference clock cannot be labelled live', () => {
  const now = new Date('2026-12-02T18:00:00.000Z');
  assert.equal(freshnessTone('2026-12-02T18:00:00.001Z', now, 180), 'closed');
  assert.equal(freshnessTone('2026-12-02T17:59:00.000Z', new Date('invalid'), 180), 'closed');
  assert.equal(quoteTimestampUnverified('2026-12-02T18:00:00.001Z', now), true);
  assert.equal(quoteTimestampUnverified('not-a-date', now), true);
  assert.equal(quoteTimestampUnverified(undefined, now), true);
  assert.equal(quoteTimestampUnverified('2026-12-02', now), true);
  assert.equal(quoteTimestampUnverified('2026-12-02T00:00:00Z', now), true);
  assert.equal(quoteTimestampUnverified('2026-12-02T17:59:00.000Z', now), false);
});
