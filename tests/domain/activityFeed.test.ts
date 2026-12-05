/**
 * `/activity`'s merge of the episode log and SIMKL's one date per title. Both
 * failures are silent: every episode shown twice since the log began, or a
 * title's whole pre-log history vanishing the day one episode was logged.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildActivityEvents } from '@/lib/domain/activityFeed';

test('a SIMKL date matching a logged viewing is that viewing, shown once', () => {
  const log = { a_1: [{ episode: 7, at: '2026-12-04T20:00:00Z', source: 'extension' as const }] };
  const rows = buildActivityEvents([{ id: 'a_1', simklAt: '2026-12-04T20:25:00Z' }], log);
  assert.deepEqual(rows.map(r => [r.source, r.episode]), [['extension', 7]]);
});

test('a SIMKL date the log does not cover is kept — the log only starts when it was wired', () => {
  const log = { a_1: [{ episode: 7, at: '2026-12-04T20:00:00Z', source: 'plex' as const }] };
  const rows = buildActivityEvents(
    [{ id: 'a_1', simklAt: '2026-10-01T20:00:00Z' }, { id: 'a_2', simklAt: '2026-12-05T10:00:00Z' }],
    log
  );
  assert.deepEqual(rows.map(r => [r.id, r.source]), [['a_2', 'simkl'], ['a_1', 'plex'], ['a_1', 'simkl']]);
});

test('one row per logged episode, newest first', () => {
  const log = { a_1: [
    { episode: 1, at: '2026-12-01T20:00:00Z', source: 'plex' as const },
    { episode: 2, at: '2026-12-01T20:30:00Z', source: 'plex' as const },
  ] };
  assert.deepEqual(buildActivityEvents([{ id: 'a_1' }], log).map(r => r.episode), [2, 1]);
});
