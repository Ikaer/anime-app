/**
 * `domain/simklLogImport.ts` — backfilling the episode log from a SIMKL dump.
 * Every rule fails silently: a bulk "mark all" lands as a fake 1,000-episode
 * binge on /activity, a special ticks the wrong episode, or a folded SIMKL
 * entry files real dates on another title. Each test was verified by breaking
 * the line it guards.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dropBursts, simklItemRows } from '@/lib/domain/simklLogImport';

const at = (min: number) => new Date(Date.UTC(2025, 0, 1, 20, 0) + min * 60_000).toISOString();
const rows = (mins: number[]) => mins.map((m, i) => ({ episode: i + 1, at: at(m) }));

test('three rows seconds apart are a "mark all" click and are dropped', () => {
  const { kept, dropped } = dropBursts(rows([0, 0.05, 0.1, 0.15]));
  assert.equal(kept.length, 0);
  assert.equal(dropped, 4);
});

test('two rows close together are kept (a double tick, a short)', () => {
  assert.equal(dropBursts(rows([0, 1])).kept.length, 2);
});

test('a real binge, one episode every ~24 minutes, is kept whole', () => {
  assert.equal(dropBursts(rows([0, 24, 48, 72, 96])).kept.length, 5);
});

test('a burst inside a real history drops only the burst', () => {
  const { kept, dropped } = dropBursts(rows([0, 1440, 1440.1, 1440.2, 2880]));
  assert.deepEqual(kept.map(r => r.episode), [1, 5]);
  assert.equal(dropped, 3);
});

test('season 0 and the 1970 placeholder are never imported', () => {
  const r = simklItemRows({
    seasons: [
      { number: 0, episodes: [{ number: 1, watched_at: '2024-01-01T20:00:00Z' }] },
      { number: 1, episodes: [
        { number: 1, watched_at: '1970-01-01T00:00:01Z' },
        { number: 2, watched_at: '2024-01-08T20:00:00Z' },
      ] },
    ],
  }, 12);
  assert.deepEqual(r.rows, [{ episode: 2, at: '2024-01-08T20:00:00.000Z' }]);
  assert.equal(r.placeholders, 1);
});

test('a title whose SIMKL numbering runs past the local count is skipped whole', () => {
  const eps = Array.from({ length: 7 }, (_, i) => ({ number: i + 1, watched_at: at(i * 2000) }));
  const r = simklItemRows({ seasons: [{ number: 1, episodes: eps }] }, 1);
  assert.equal(r.skip, 'over-count');
  assert.equal(r.rows.length, 0);
});

test('an unknown local count (airing) does not skip', () => {
  const r = simklItemRows({ seasons: [{ number: 1, episodes: [{ number: 30, watched_at: at(0) }] }] }, 0);
  assert.equal(r.skip, undefined);
  assert.equal(r.rows.length, 1);
});
