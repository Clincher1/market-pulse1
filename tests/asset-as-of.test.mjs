import { test } from 'node:test';
import assert from 'node:assert/strict';

import { moscowClock, observationLabel, observationLagDays, observationLagLabel, freshnessTone, isGoldSpotMarketClosed } from '../src/lib/asOf.ts';

/**
 * Подпись к цене — единственное место, где сайт говорит, НА КАКОЙ МОМЕНТ
 * верно число на плитке. Ошибка здесь превращает закрытие вчерашнего дня в
 * «котировку в 08:45», то есть приписывает числу точность, которой у него нет.
 *
 * Ключевой случай — полночь в UTC: Postgres хранит дату «2026-10-29» в
 * timestamptz как 2026-10-29T00:00:00+00. Если считать это моментом котировки,
 * на экране появится «на 03:00 МСК» вместо «за 29 окт.».
 */

test('дата без времени показывается как дата наблюдения', () => {
  assert.equal(observationLabel('2026-10-29'), 'за 29 окт.');
});

test('полночь UTC — это дата, а не время', () => {
  assert.equal(observationLabel('2026-10-29T00:00:00+00'), 'за 29 окт.');
  assert.equal(observationLabel('2026-10-29T00:00:00+00:00'), 'за 29 окт.');
  assert.equal(observationLabel('2026-10-29T00:00:00Z'), 'за 29 окт.');
  assert.equal(observationLabel('2026-10-29T00:00:00.000Z'), 'за 29 окт.');
});

test('настоящий момент котировки показывается по Москве', () => {
  assert.equal(observationLabel('2026-10-30T05:45:00Z'), 'на 08:45 МСК');
  // Полночь — не единственное время суток, которое можно спутать с датой:
  // 00:00:01 уже момент котировки.
  assert.equal(observationLabel('2026-10-30T00:00:01Z'), 'на 03:00 МСК');
});

test('без даты подпись пустая, а не «сегодня»', () => {
  assert.equal(observationLabel(null), '');
  assert.equal(observationLabel(undefined), '');
  assert.equal(observationLabel(''), '');
  assert.equal(observationLabel('   '), '');
  assert.equal(observationLabel('мусор'), '');
});

test('время источника по Москве переводится, а не подставляется как есть', () => {
  assert.equal(moscowClock('2026-10-30T05:45:00Z'), '08:45');
  assert.equal(moscowClock('2026-10-30T00:00:01Z'), '03:00');
  assert.equal(moscowClock(null), '');
  assert.equal(moscowClock('мусор'), '');
});

test('календарное отставание Yahoo считается по московской дате', () => {
  const now = new Date('2026-10-30T00:30:00Z');
  assert.equal(observationLagDays('2026-10-29', now), 1);
  // UTC still says Oct 29, but 22:30 UTC is already Oct 30 in Moscow.
  assert.equal(observationLagDays('2026-10-29T22:30:00Z', now), 0);
  assert.equal(observationLagDays('2026-10-31', now), 0);
});

test('freshness tone follows the same observed date and lag labels', () => {
  const now = new Date('2026-10-30T00:30:00Z');
  assert.equal(freshnessTone('2026-10-30T05:45:00Z', now), 'live');
  assert.equal(freshnessTone('2026-10-30', now), 'closed');
  assert.equal(freshnessTone('2026-10-29', now), 'stale');
  assert.equal(freshnessTone(null, now), 'closed');
});

test('Yahoo lag label names calendar lag and stays blank for unknown dates', () => {
  const now = new Date('2026-10-30T00:30:00Z');
  assert.equal(
    observationLagLabel('2026-10-29', now),
    'отстаёт от сегодняшней даты на 1 календарный день',
  );
  assert.equal(
    observationLagLabel('2026-10-28', now),
    'отстаёт от сегодняшней даты на 2 календарных дня',
  );
  assert.equal(observationLagLabel(null, now), '');
  assert.equal(observationLagLabel('мусор', now), '');
});


test('gold spot session follows the published New York daily and weekend schedule', () => {
  assert.equal(isGoldSpotMarketClosed(new Date('2026-12-04T21:59:00Z')), false);
  assert.equal(isGoldSpotMarketClosed(new Date('2026-12-04T22:00:00Z')), true);
  assert.equal(isGoldSpotMarketClosed(new Date('2026-12-05T16:00:00Z')), true);
  assert.equal(isGoldSpotMarketClosed(new Date('2026-12-06T22:59:00Z')), true);
  assert.equal(isGoldSpotMarketClosed(new Date('2026-12-06T23:00:00Z')), false);
});

test('gold spot daily maintenance break is handled in New York time', () => {
  assert.equal(isGoldSpotMarketClosed(new Date('2026-12-07T21:59:00Z')), false);
  assert.equal(isGoldSpotMarketClosed(new Date('2026-12-07T22:00:00Z')), true);
  assert.equal(isGoldSpotMarketClosed(new Date('2026-12-07T22:59:00Z')), true);
  assert.equal(isGoldSpotMarketClosed(new Date('2026-12-07T23:00:00Z')), false);
});

test('gold spot session schedule follows EST/EDT daylight-saving transitions', () => {
  assert.equal(isGoldSpotMarketClosed(new Date('2026-03-08T21:59:00Z')), true);
  assert.equal(isGoldSpotMarketClosed(new Date('2026-03-08T22:00:00Z')), false);
  assert.equal(isGoldSpotMarketClosed(new Date('2026-11-01T22:59:00Z')), true);
  assert.equal(isGoldSpotMarketClosed(new Date('2026-11-01T23:00:00Z')), false);
});

test('verified old gold quote is closed rather than stale only during scheduled closure', () => {
  const quote = '2026-12-04T22:08:00Z';
  const weekend = new Date('2026-12-06T06:10:00Z');
  assert.equal(freshnessTone(quote, weekend, 180), 'stale');
  assert.equal(freshnessTone(quote, weekend, 180, true), 'closed');
  assert.equal(freshnessTone(quote, new Date('2026-12-07T06:10:00Z'), 180, false), 'stale');
  assert.equal(freshnessTone(null, weekend, 180, true), 'closed');
});

test('gold spot market session is unknown for invalid dates', () => {
  assert.equal(isGoldSpotMarketClosed(new Date(Number.NaN)), null);
});
