/**
 * `domain/streamMapping.ts` — the browser extension's site-season → title rules.
 * Both fail SILENTLY: a wrong episode lands in the log and on every provider
 * with a success status. Each test was verified by breaking the line it guards.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addPending, mapEpisode, rankCandidates, streamKey, suggestOffset } from '@/lib/domain/streamMapping';

test('an offset renumbers a continued cour, and an episode before the cour is null — never clamped to 1', () => {
  assert.equal(mapEpisode({ offset: 12 }, 13), 1);
  assert.equal(mapEpisode({ offset: 12 }, 24), 12);
  assert.equal(mapEpisode({ offset: 12 }, 5), null);
  assert.equal(mapEpisode({ offset: 0 }, 7), 7);
});

test('candidates: the title being watched comes first, the rest keep search order', () => {
  const status: Record<string, string> = { a_3: 'watching', a_4: 'plan_to_watch' };
  const ranked = rankCandidates([{ id: 'a_1' }, { id: 'a_2' }, { id: 'a_4' }, { id: 'a_3' }], id => ({ status: status[id] }));
  assert.deepEqual(ranked.map(h => h.id), ['a_3', 'a_4', 'a_1', 'a_2']);
});

test('candidates: a title with nothing aired goes last, even when it is planned — the first one is pre-selected', () => {
  // Frieren S1 rewatched on Crunchyroll: the announced sequel is plan_to_watch, the show itself completed.
  const info: Record<string, { status?: string; unaired?: boolean }> = {
    a_golden: { status: 'plan_to_watch', unaired: true },
    a_s1: { status: 'completed' },
    a_s2: { status: 'completed' },
  };
  const ranked = rankCandidates([{ id: 'a_golden' }, { id: 'a_s1' }, { id: 'a_s2' }], id => info[id]);
  assert.deepEqual(ranked.map(h => h.id), ['a_s1', 'a_s2', 'a_golden']);
});

test('keys are per site, series and season', () => {
  assert.equal(streamKey('crunchyroll', 'GG5H5XQX4', 'Season 1'), 'crunchyroll:GG5H5XQX4:season 1');
  assert.notEqual(streamKey('adn', '561', 1), streamKey('adn', '561', 2));
});

test('a held viewing is held ONCE however often it is re-reported, and titles follow the latest report', () => {
  const item = { site: 'crunchyroll' as const, seriesId: 'G3K', seasonTitle: 'Saison 3', episode: 58, at: '2026-12-04T20:00:00Z' };
  let store = addPending({}, 'k', item, '2026-12-04T20:15:00Z');
  store = addPending(store, 'k', { ...item, seasonTitle: 'Season 3', seasonFirstEpisode: 49 }, '2026-12-04T20:30:00Z');
  store = addPending(store, 'k', { ...item, seasonTitle: 'Season 3' }, '2026-12-04T20:45:00Z');
  assert.equal(store.k.items.length, 1, 'replaying a duplicate would scrobble one viewing twice');
  assert.equal(store.k.seasonTitle, 'Season 3');
  assert.equal(store.k.firstEpisode, 49, 'a later report without it keeps the known first episode');
  assert.equal(store.k.firstSeenAt, '2026-12-04T20:15:00Z');
});

test("the proposed offset is the season's first episode minus one, else 0", () => {
  assert.equal(suggestOffset(49), 48);
  assert.equal(suggestOffset(1), 0);
  assert.equal(suggestOffset(undefined), 0);
});
