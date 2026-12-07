/**
 * « Compenser l'ancienneté » — the crowd-exposure divisor and the `recency`
 * value. Each rule below fails SILENTLY: the feed still ranks, just on a
 * divisor that quietly rewards the wrong titles.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crowdExposure, startYearValue, meanScale, TUNING } from '@/lib/reco/scoring';

const AS_OF = Date.parse('2026-12-01');
const TAU = TUNING.CROWD_AGE_TAU.mal;

test('an undated title keeps FULL exposure — never the floor', () => {
  // Dividing by the floor would multiply the crowd value of exactly the titles
  // the catalog knows least about.
  assert.equal(crowdExposure(undefined, AS_OF, TAU), 1);
  assert.equal(crowdExposure(null, AS_OF, TAU), 1);
  assert.equal(crowdExposure('not a date', AS_OF, TAU), 1);
});

test('an unaired or brand-new title is capped at the floor, not divided by ~0', () => {
  assert.equal(crowdExposure('2027-04-01', AS_OF, TAU), TUNING.CROWD_AGE_FLOOR);
  assert.equal(crowdExposure('2026-11-20', AS_OF, TAU), TUNING.CROWD_AGE_FLOOR);
});

test('exposure rises with age and stays in (0,1]', () => {
  const dates = ['2025-10-01', '2023-01-01', '2020-01-01', '2013-04-01', '1995-10-01'];
  const values = dates.map(d => crowdExposure(d, AS_OF, TAU));
  for (let i = 1; i < values.length; i++) assert.ok(values[i] >= values[i - 1], `${dates[i]} below ${dates[i - 1]}`);
  for (const v of values) assert.ok(v > 0 && v <= 1);
  // A 2013 title has had close to its whole crowd; a 2024 one has not.
  assert.ok(crowdExposure('2013-04-01', AS_OF, TAU) > 0.8);
  assert.ok(crowdExposure('2024-07-01', AS_OF, TAU) < 0.5);
});

test('age is measured against the day the edges were counted, not today', () => {
  // The same title is younger relative to an older refresh.
  const early = crowdExposure('2024-01-01', Date.parse('2024-06-01'), TAU);
  const late = crowdExposure('2024-01-01', AS_OF, TAU);
  assert.ok(early < late);
});

test('recency: undated scores the floor, newest scores 1', () => {
  const years = ['1998-04-01', '2013-04-01', '2024-07-01'].map(d => startYearValue(d)!);
  const scale = meanScale(years);
  assert.equal(scale(startYearValue(undefined)), 0);
  assert.equal(scale(startYearValue('2024-07-01')), 1);
  assert.equal(scale(startYearValue('1998-04-01')), 0);
  assert.ok(scale(startYearValue('2013-04-01')) > 0 && scale(startYearValue('2013-04-01')) < 1);
});
