/**
 * `domain/animeMapping.ts` — Plex's (show, season, episode) → one AniList entry.
 * Every rule fails SILENTLY: a viewing lands on the wrong cour or the wrong
 * special, and the only symptom is a progress that is quietly off. Each test
 * was verified by breaking the line it guards.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildMappingIndex, reduceFribbRow, resolveEpisode, resolveMovie, schemeForOrdering } from '@/lib/domain/animeMapping';

// Attack on Titan, as Fribb files it (tmdb 1429): S3 is two entries, the second at offset 12.
const rows = [
  { anilist_id: 99147, mal_id: 35760, type: 'TV', tvdb_id: 267440, themoviedb_id: { tv: 1429 }, season: { tvdb: 3, tmdb: 3 } },
  { anilist_id: 104578, mal_id: 38524, type: 'TV', tvdb_id: 267440, themoviedb_id: { tv: 1429 }, season: { tvdb: 3, tmdb: 3 }, episode_offset: { tvdb: 12, tmdb: 12 } },
  { anilist_id: 18397, type: 'OVA', tvdb_id: 267440, themoviedb_id: { tv: 1429 }, season: { tvdb: 0, tmdb: 0 } },
  { anilist_id: 20958, type: 'OVA', tvdb_id: 267440, themoviedb_id: { tv: 1429 }, season: { tvdb: 0, tmdb: 0 } },
  // A show the two databases number differently: tvdb season 2 is tmdb season 1 at offset 24.
  { anilist_id: 500, tvdb_id: 900, themoviedb_id: { tv: 800 }, season: { tvdb: 2, tmdb: 1 }, episode_offset: { tmdb: 24 } },
  { anilist_id: 600, type: 'MOVIE', themoviedb_id: { movie: [4242] } },
  // Patlabor, as Fribb files it: a film with no TMDB movie id, only the show's.
  { anilist_id: 1095, mal_id: 1095, type: 'MOVIE', tvdb_id: 80789, themoviedb_id: { tv: 21738 }, season: { tvdb: 0, tmdb: 0 }, imdb_id: ['tt0100339'] },
  // One IMDb id on two films, and one on a series.
  { anilist_id: 701, type: 'MOVIE', imdb_id: ['tt0000700'] },
  { anilist_id: 702, type: 'MOVIE', imdb_id: ['tt0000700'] },
  { anilist_id: 324, type: 'TV', tvdb_id: 393352, imdb_id: ['tt0160423'] },
];
const index = buildMappingIndex(rows.map(reduceFribbRow).filter(e => e !== null));

test('a split cour resolves by OFFSET, and the episode is renumbered from 1', () => {
  assert.deepEqual(resolveEpisode(index, { tmdb: 1429 }, 3, 12, 'tmdb'), { anilist: 99147, mal: 35760, episode: 12, scheme: 'tmdb' });
  assert.deepEqual(resolveEpisode(index, { tmdb: 1429 }, 3, 13, 'tmdb'), { anilist: 104578, mal: 38524, episode: 1, scheme: 'tmdb' });
});

test('two entries at one offset are ambiguous — null, never a guess', () => {
  assert.equal(resolveEpisode(index, { tvdb: 267440, tmdb: 1429 }, 0, 1, 'tvdb'), null);
});

test('the preferred scheme numbers the season; the other is tried only for an unknown show', () => {
  assert.deepEqual(resolveEpisode(index, { tvdb: 900, tmdb: 800 }, 1, 25, 'tmdb'), { anilist: 500, mal: undefined, episode: 1, scheme: 'tmdb' });
  // tvdb ordering: tvdb season 1 does not exist for this show — the answer is null, NOT a tmdb fallback.
  assert.equal(resolveEpisode(index, { tvdb: 900, tmdb: 800 }, 1, 25, 'tvdb'), null);
  // The preferred database does not know the show at all: the other one answers.
  assert.equal(resolveEpisode(index, { tvdb: 900, tmdb: 1 }, 2, 3, 'tmdb')?.anilist, 500);
});

test('a film without a TMDB movie id resolves by IMDb, never by a shared or a series id', () => {
  assert.equal(resolveMovie(index, { tmdb: 14571 }), null);
  assert.equal(resolveMovie(index, { tmdb: 14571, imdb: 'tt0100339' })?.anilist, 1095);
  assert.equal(resolveMovie(index, { tmdb: 4242, imdb: 'tt0100339' })?.anilist, 600); // TMDB's answer wins
  assert.equal(resolveMovie(index, { imdb: 'tt0000700' }), null);
  assert.equal(resolveMovie(index, { imdb: 'tt0160423' }), null);
});

test('films resolve off the TMDB movie id; orderings map to schemes', () => {
  assert.deepEqual(resolveMovie(index, { tmdb: 4242 }), { anilist: 600, mal: undefined, episode: 1, scheme: 'tmdb' });
  assert.equal(schemeForOrdering('tmdbAiring'), 'tmdb');
  assert.equal(schemeForOrdering('aired'), 'tvdb');
  assert.equal(schemeForOrdering(undefined), 'tvdb');
});
