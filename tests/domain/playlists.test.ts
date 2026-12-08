/**
 * `checkEntries` — the gate every playlist write goes through.
 *
 * The writer is a model that reads the result back. A list silently trimmed to
 * ten, or a duplicate silently dropped, would leave it believing the playlist
 * holds what it sent — so every bound is an ERROR, never a repair. Verified by
 * breaking it: truncating to MAX instead of rejecting fails the first test,
 * deduping silently fails the second.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkEntries, imageKind, MAX_PLAYLIST_ENTRIES } from '@/lib/domain/playlists';

const known = (id: string) => /^a_\d+$/.test(id);
const ids = (n: number) => Array.from({ length: n }, (_, i) => ({ animeId: `a_${i + 1}` }));

test('the 1-10 bound rejects, it never truncates', () => {
  assert.equal(checkEntries(ids(MAX_PLAYLIST_ENTRIES), known).ok, true);
  assert.equal(checkEntries(ids(MAX_PLAYLIST_ENTRIES + 1), known).ok, false);
  assert.equal(checkEntries([], known).ok, false);
});

test('a duplicate or an unknown id fails the whole call, naming each', () => {
  const r = checkEntries([{ animeId: 'a_1' }, { animeId: 'a_1' }, { animeId: 'nope' }], known);
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.errors.length, 2);
});

test('reasons are trimmed and an empty one is not stored', () => {
  const r = checkEntries([{ animeId: 'a_1', reason: '  parce que  ' }, { animeId: 'a_2', reason: '   ' }], known);
  assert.deepEqual(r, { ok: true, entries: [{ animeId: 'a_1', reason: 'parce que' }, { animeId: 'a_2' }] });
});

test('image is a URL, a canonical id, or rejected', () => {
  assert.equal(imageKind('https://s4.anilist.co/x.jpg'), 'url');
  assert.equal(imageKind('a_42'), 'anime');
  assert.equal(imageKind('javascript:alert(1)'), null);
});
