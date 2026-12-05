/**
 * The detail page's episode strip. Every rule fails silently: a pill showing
 * unwatched under a progress that says otherwise, an untick that moves nothing
 * (or sends a completed show back to zero), « Tout marquer » completing a show
 * still airing, or an untick erasing every other viewing of the title.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildEpisodeStrip, markAllDecision, unmarkDecision, withoutWatchEvents } from '@/lib/domain/episodeStrip';

const ev = (episode: number, at: string) => ({ episode, at, source: 'plex' as const });

test('ticked = under the progress OR logged; past the aired run is not aired', () => {
  const strip = buildEpisodeStrip({
    progress: 3, log: [ev(5, '2026-12-01T20:00:00Z')], aired: 6, total: 12, schedule: [],
  });
  assert.equal(strip.length, 12);
  assert.deepEqual(strip.filter(e => e.watched).map(e => e.episode), [1, 2, 3, 5]);
  assert.deepEqual(strip.filter(e => !e.aired).map(e => e.episode), [7, 8, 9, 10, 11, 12]);
  assert.equal(strip[4].lastWatched?.at, '2026-12-01T20:00:00Z');
});

test('an airing show with no count reaches its next announced episode; unknown aired stays clickable', () => {
  const strip = buildEpisodeStrip({ progress: 8, log: [], aired: 8, next: { episode: 9, airingAt: 2e9 }, schedule: [] });
  assert.equal(strip.length, 9);
  assert.equal(strip[8].aired, false);
  assert.equal(buildEpisodeStrip({ progress: 2, log: [], aired: null, schedule: [] }).every(e => e.aired), true);
});

test('untick: the progress comes back to N − 1 only when it covered N, and completed reopens', () => {
  assert.deepEqual(unmarkDecision({ status: 'watching', progress: 10 }, 10), { progress: 9 });
  assert.deepEqual(unmarkDecision({ status: 'completed', progress: 12 }, 12), { progress: 11, status: 'watching' });
  assert.equal(unmarkDecision({ status: 'watching', progress: 3 }, 5), null);
});

test('« Tout marquer » completes a finished show only', () => {
  assert.deepEqual(markAllDecision({ status: 'watching', progress: 2 }, { aired: 12, airingStatus: 'finished_airing' }),
    { progress: 12, status: 'completed' });
  assert.deepEqual(markAllDecision({ status: 'plan_to_watch' }, { aired: 8, airingStatus: 'currently_airing' }),
    { progress: 8, status: 'watching' });
  assert.equal(markAllDecision({}, { aired: null }), null);
});

test('removing one episode keeps the title’s other viewings and never mutates the shared log', () => {
  const log = { a_1: [ev(1, '2026-12-01T00:00:00Z'), ev(2, '2026-12-02T00:00:00Z')], a_2: [ev(1, '2026-12-03T00:00:00Z')] };
  const next = withoutWatchEvents(log, 'a_1', 2);
  assert.deepEqual(next.a_1.map(e => e.episode), [1]);
  assert.equal(log.a_1.length, 2);
  assert.equal(next.a_2, log.a_2);
  assert.equal(withoutWatchEvents(log, 'a_1').a_1, undefined);
});
