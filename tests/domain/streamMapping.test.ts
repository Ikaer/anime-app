/**
 * `domain/streamMapping.ts` — the browser extension's site-season → title rules.
 * Both fail SILENTLY: a wrong episode lands in the log and on every provider
 * with a success status. Each test was verified by breaking the line it guards.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mapEpisode, rankCandidates, streamKey } from '@/lib/domain/streamMapping';

test('an offset renumbers a continued cour, and an episode before the cour is null — never clamped to 1', () => {
  assert.equal(mapEpisode({ offset: 12 }, 13), 1);
  assert.equal(mapEpisode({ offset: 12 }, 24), 12);
  assert.equal(mapEpisode({ offset: 12 }, 5), null);
  assert.equal(mapEpisode({ offset: 0 }, 7), 7);
});

test('candidates: the title being watched comes first, the rest keep search order', () => {
  const status: Record<string, string> = { a_3: 'watching', a_4: 'plan_to_watch' };
  const ranked = rankCandidates([{ id: 'a_1' }, { id: 'a_2' }, { id: 'a_4' }, { id: 'a_3' }], id => status[id]);
  assert.deepEqual(ranked.map(h => h.id), ['a_3', 'a_4', 'a_1', 'a_2']);
});

test('keys are per site, series and season', () => {
  assert.equal(streamKey('crunchyroll', 'GG5H5XQX4', 'Season 1'), 'crunchyroll:GG5H5XQX4:season 1');
  assert.notEqual(streamKey('adn', '561', 1), streamKey('adn', '561', 2));
});
