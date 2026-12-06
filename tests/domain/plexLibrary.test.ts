/**
 * `domain/plexLibrary.ts` — which Plex plays the webhook takes. Both failures
 * are silent: an anime film in the general `Movies` library never reaching the
 * log (it looks like the owner simply did not watch it), or a TV-show play being
 * read as anime. Each test was verified by breaking the line it guards.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { plexLibraryRole } from '@/lib/domain/plexLibrary';

const ANIME = ['anime'];
const MOVIES = ['movies'];

test('a film from the general film library is a candidate (resolved later, ignored if not anime)', () => {
  assert.equal(plexLibraryRole('Movies', 'movie', ANIME, MOVIES), 'movies');
});

test('an EPISODE from a film library is not taken', () => {
  assert.equal(plexLibraryRole('Movies', 'episode', ANIME, MOVIES), null);
});

test('the TV Shows library stays tv-show-app\'s', () => {
  assert.equal(plexLibraryRole('TV Shows', 'episode', ANIME, MOVIES), null);
  assert.equal(plexLibraryRole('TV Shows', 'movie', ANIME, MOVIES), null);
});

test('the anime library takes episodes and films, and wins over a film library listing the same title', () => {
  assert.equal(plexLibraryRole(' Anime ', 'episode', ANIME, MOVIES), 'anime');
  assert.equal(plexLibraryRole('Anime', 'movie', ANIME, ['anime']), 'anime');
});

test('library titles match case- and whitespace-insensitively; a missing title is nobody\'s', () => {
  assert.equal(plexLibraryRole('  MOVIES ', 'movie', ANIME, MOVIES), 'movies');
  assert.equal(plexLibraryRole(undefined, 'movie', ANIME, MOVIES), null);
});
