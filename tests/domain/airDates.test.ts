/**
 * Air dates for « Tout marquer vu » at air date. Every rule fails silently: a
 * run with a break dated a week off from the break on, a premiere at a month
 * precision put on the 1st, a broadcast time read as UTC (late-night shows land
 * on the wrong Paris day), or the catalog's guess overriding AniList's real slot.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { airDateLookup } from '@/lib/domain/airDates';

const parisDay = (iso: string) => new Date(iso).toLocaleDateString('sv-SE', { timeZone: 'Europe/Paris' });

// 13 weekly episodes, 2008-04-05 → 2008-06-28 (12 weeks apart), Saturday 01:30 JST.
const weeklyShow = {
  startDate: '2008-04-05', endDate: '2008-06-28', airingStatus: 'finished_airing', numEpisodes: 13,
  broadcast: { start_time: '01:30' },
};

test('a schedule slot wins over the catalog', () => {
  const at = airDateLookup(weeklyShow, [{ episode: 3, airingAt: 1_207_000_000 }]);
  assert.equal(at(3), new Date(1_207_000_000 * 1000).toISOString());
});

test('a weekly run from the premiere, at the JST broadcast time', () => {
  const at = airDateLookup(weeklyShow, []);
  assert.equal(at(1), '2008-04-04T16:30:00.000Z', '01:30 JST is 16:30 UTC the day before');
  assert.equal(at(13), '2008-06-27T16:30:00.000Z');
  assert.equal(parisDay(at(2)!), '2008-04-11', 'a late-night slot is the previous day in Paris');
  assert.equal(at(14), undefined, 'nothing past the count');
});

test('no weekly run unless the end date checks out — a break dates only the premiere and the finale', () => {
  const at = airDateLookup({ ...weeklyShow, endDate: '2008-07-05' }, []);
  assert.equal(at(2), undefined);
  assert.equal(at(12), undefined);
  assert.equal(at(1), '2008-04-04T16:30:00.000Z');
  assert.equal(at(13), '2008-07-04T16:30:00.000Z');
});

test('an airing show is no weekly run and has no finale', () => {
  const at = airDateLookup({ ...weeklyShow, airingStatus: 'currently_airing' }, []);
  assert.equal(at(2), undefined);
  assert.equal(at(13), undefined);
  assert.ok(at(1));
});

test('no broadcast time: noon UTC, the same day in Paris', () => {
  const at = airDateLookup({ startDate: '2004-07-17', endDate: '2004-07-17', airingStatus: 'finished_airing', numEpisodes: 1 }, []);
  assert.equal(at(1), '2004-07-17T12:00:00.000Z');
  assert.equal(parisDay(at(1)!), '2004-07-17');
});

test('a month-precise date dates nothing', () => {
  const at = airDateLookup({ startDate: '1998-04', endDate: '1998-09', airingStatus: 'finished_airing', numEpisodes: 26 }, []);
  assert.equal(at(1), undefined);
  assert.equal(at(26), undefined);
});
