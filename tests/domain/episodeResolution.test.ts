/**
 * `domain/episodeResolution.ts` — the cases the season number alone cannot
 * settle. Every one of them fails SILENTLY: a wrong answer is written to MAL and
 * AniList, on a title or an episode the owner did not watch. Ids, offsets and
 * file names are the live ones (anime-lists and the Plex library, 2026-12-22).
 * Each refusal was verified by removing the line it guards.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildMappingIndex, type MappingEntry } from '@/lib/domain/animeMapping';
import { isMisreadIndex, resolveLibraryEpisode, type EpisodeQuery, type LibraryEpisode } from '@/lib/domain/episodeResolution';

const entry = (mal: number, tvdb: number, tmdbTv: number, rest: Partial<MappingEntry> = {}): MappingEntry =>
  ({ mal, anilist: mal, tvdb, tmdbTv, ...rest });
/** Same season and offset in both databases. */
const at = (season: number, offset?: number): Partial<MappingEntry> =>
  ({ tvdbSeason: season, tmdbSeason: season, ...(offset ? { tvdbOffset: offset, tmdbOffset: offset } : {}) });

const index = buildMappingIndex([
  // Haikyu!!
  entry(20583, 278157, 60863, at(1)), entry(28891, 278157, 60863, at(2)), entry(32935, 278157, 60863, at(3)),
  entry(38883, 278157, 60863, at(4)), entry(40776, 278157, 60863, at(4, 13)),
  // KONOSUBA
  entry(30831, 303867, 65844, at(1)), entry(32937, 303867, 65844, at(2)), entry(49458, 303867, 65844, at(3)),
  entry(32380, 303867, 65844, at(0, 2)),
  // Monogatari
  entry(5081, 102261, 46195, at(1)), entry(11597, 102261, 46195, at(2)), entry(17074, 102261, 46195, at(3)),
  entry(31181, 102261, 46195, at(4)), entry(35247, 102261, 46195, at(5)),
  entry(15689, 102261, 46195, at(0)), entry(21855, 102261, 46195, at(0)), entry(32268, 102261, 46195, at(0, 20)),
  // One Piece, Naruto: no season at all
  entry(21, 81797, 37854), entry(20, 78857, 46260), entry(442, 78857, 46260, at(0)),
  // Fairy Tail: three series, offsets in absolute episodes, given once
  entry(6702, 114801, 46261), entry(22043, 114801, 46261, { tvdbOffset: 175 }), entry(35972, 114801, 46261, { tvdbOffset: 277 }),
  // Gintama: the long series, then numbered seasons
  entry(918, 79895, 57041), entry(9969, 79895, 57041, at(5)),
  // Bleach: TVDB season 17 is TMDB season 2
  entry(269, 74796, 30984, { tmdbSeason: 1 }),
  entry(41467, 74796, 30984, { tvdbSeason: 17, tmdbSeason: 2 }),
  entry(53998, 74796, 30984, { tvdbSeason: 17, tvdbOffset: 13, tmdbSeason: 2, tmdbOffset: 13 }),
  // Jormungand, as the dataset has it
  entry(12413, 257756, 46279, at(1)), entry(13331, 257756, 46279, at(1, 12)),
  // KAMUI: not placed on TMDB yet
  entry(63468, 473913, 325052, { tvdbSeason: 1 }), entry(63469, 473913, 325052, { tvdbSeason: 0 }),
  // A show the databases cut differently: TVDB season 2 is TMDB S1E13+.
  entry(701, 7000, 8000, at(1)), entry(702, 7000, 8000, { tvdbSeason: 2, tmdbSeason: 1, tmdbOffset: 12 }),
  entry(703, 7000, 8000, { tvdbSeason: 3 }),
]);

const HAIKYU = { tvdb: 278157, tmdb: 60863 };
const KONOSUBA = { tvdb: 303867, tmdb: 65844 };
const MONOGATARI = { tvdb: 102261, tmdb: 46195 };
const ONE_PIECE = { tvdb: 81797, tmdb: 37854 };
const NARUTO = { tvdb: 78857, tmdb: 46260 };
const FAIRY_TAIL = { tvdb: 114801, tmdb: 46261 };
const BLEACH = { tvdb: 74796, tmdb: 30984 };

const file = (season: number, episode: number, name?: string, matched = false): LibraryEpisode =>
  ({ season, episode, file: name, matched });
const range = (season: number, from: number, to: number, show = 'Show', matched = false) =>
  Array.from({ length: to - from + 1 }, (_, i) => file(season, from + i, `${show} - ${from + i} - Title.mkv`, matched));

function resolve(ids: EpisodeQuery['ids'], season: number, episode: number, library?: LibraryEpisode[], scheme: 'tmdb' | 'tvdb' = 'tmdb') {
  const r = resolveLibraryEpisode(index, { ids, season, episode, scheme, library });
  return r.hit ? { mal: r.hit.mal, episode: r.hit.episode, rule: r.rule } : null;
}

test('what the season rule already resolved is unchanged, with or without the file list', () => {
  const cases: [EpisodeQuery['ids'], number, number, number, number][] = [
    [HAIKYU, 1, 25, 20583, 25], [HAIKYU, 2, 1, 28891, 1], [HAIKYU, 3, 10, 32935, 10], [HAIKYU, 4, 13, 38883, 13], [HAIKYU, 4, 14, 40776, 1],
    [KONOSUBA, 1, 10, 30831, 10], [KONOSUBA, 2, 1, 32937, 1], [KONOSUBA, 3, 11, 49458, 11],
    [MONOGATARI, 1, 15, 5081, 15], [MONOGATARI, 2, 11, 11597, 11], [MONOGATARI, 3, 26, 17074, 26], [MONOGATARI, 4, 12, 31181, 12],
    [MONOGATARI, 5, 7, 35247, 7], [MONOGATARI, 0, 21, 32268, 1],
  ];
  for (const [ids, s, e, mal, episode] of cases) {
    assert.deepEqual(resolve(ids, s, e), { mal, episode, rule: 'season' });
    assert.deepEqual(resolve(ids, s, e, [file(s, e, `Show S0${s}E${e}.mkv`, true)]), { mal, episode, rule: 'season' });
  }
});

test('a special the dataset does not place stays unresolved', () => {
  assert.equal(resolve(KONOSUBA, 0, 1, [file(0, 1)]), null);
  assert.equal(resolve(MONOGATARI, 0, 2, [file(0, 2)]), null);
  // Nor is it borrowed from the other database.
  assert.equal(resolve({ tvdb: 473913, tmdb: 325052 }, 0, 1, [file(0, 1)]), null);
  // On a long series the log says « not mapped », not « absolute numbering » (a special has none).
  const special = resolveLibraryEpisode(index, { ids: ONE_PIECE, season: 0, episode: 1, scheme: 'tmdb', library: [file(0, 1)] });
  assert.match(special.hit ? '' : special.reason, /no anime-lists entry/);
});

test('a long series without seasons is numbered in absolute episodes', () => {
  const naruto = range(1, 1, 220, 'Naruto');
  assert.deepEqual(resolve(NARUTO, 1, 220, naruto), { mal: 20, episode: 220, rule: 'absolute' });
  const onePiece = [...range(1, 1, 8), ...range(13, 382, 481), ...range(14, 482, 516)];
  assert.deepEqual(resolve(ONE_PIECE, 14, 483, onePiece), { mal: 21, episode: 483, rule: 'absolute' });
});

test('an absolute offset splits the long series, in either database', () => {
  const library = [...range(1, 1, 48), ...range(4, 151, 180)];
  for (const scheme of ['tmdb', 'tvdb'] as const) {
    assert.deepEqual(resolve(FAIRY_TAIL, 4, 175, library, scheme), { mal: 6702, episode: 175, rule: 'absolute' });
    assert.deepEqual(resolve(FAIRY_TAIL, 4, 176, library, scheme), { mal: 22043, episode: 1, rule: 'absolute' });
  }
});

test('absolute numbering is never assumed: no evidence, no answer', () => {
  assert.equal(resolve(NARUTO, 1, 5), null);
  assert.equal(resolve(ONE_PIECE, 14, 483, range(14, 482, 516)), null, 'no earlier season to compare with');
  assert.equal(resolve(NARUTO, 1, 5, [file(1, 5, 'Naruto - 6 - Title.mkv')]), null, 'the file says another number');
});

test('a season that restarts at 1 is not absolute, not even past the first season’s last number', () => {
  const library = [...range(1, 1, 12), ...range(2, 1, 25)];
  assert.equal(resolve(ONE_PIECE, 2, 5, library), null);
  assert.equal(resolve(ONE_PIECE, 2, 20, library), null);
  // Its first file missing: the numbers it shares with season 1 still tell.
  assert.equal(resolve(ONE_PIECE, 2, 20, library.filter(e => e.season === 1 || e.episode > 1)), null);
  // Season 1 mostly missing: its own episode 1 tells.
  assert.equal(resolve(ONE_PIECE, 2, 20, [...range(1, 5, 5), ...range(2, 1, 25)]), null);
});

test('one number in two seasons is refused, unless the other file is a misread', () => {
  const misread = file(4, 100, 'One Piece - 151 - 100 Million Man!.avi');
  const library = [...range(1, 1, 8), misread, ...range(7, 96, 108)];
  assert.deepEqual(resolve(ONE_PIECE, 7, 100, library), { mal: 21, episode: 100, rule: 'absolute' });
  assert.equal(resolve(ONE_PIECE, 4, 100, library), null);
  assert.equal(resolve(ONE_PIECE, 7, 100, [...library, file(5, 100, 'One.Piece.100.mkv')]), null);
});

test('an index Plex read in the title is refused, on a show the season rule knows too', () => {
  assert.equal(isMisreadIndex({ episode: 360, file: 'Naruto - 116 - 360 Degrees of Vision.mkv' }), true);
  assert.equal(isMisreadIndex({ episode: 17, file: '\\\\nas\\Anime\\Bleach\\Bleach - 08 - June 17, a Memory of Rain.avi' }), true);
  // Not misreads: the number agrees, is not stated, or the file counts its own cour.
  assert.equal(isMisreadIndex({ episode: 24, file: 'Fairy Tail - 24 - To Keep from Seeing Those Tears.mp4' }), false);
  assert.equal(isMisreadIndex({ episode: 1, file: 'Show S02E01 (WEB 1080p).mkv' }), false);
  assert.equal(isMisreadIndex({ episode: 14, file: 'Show Part 2 - 01 - Title.mkv' }), false);

  assert.deepEqual(resolve(BLEACH, 1, 13, range(1, 1, 20, 'Bleach')), { mal: 269, episode: 13, rule: 'season' });
  assert.equal(resolve(BLEACH, 1, 13, [file(1, 13, 'Bleach - 179 - Confrontation! Amagai vs. Gotei 13.mp4', true)]), null);
});

test('numbered seasons keep the long entry away from a season at or past them', () => {
  const ids = { tvdb: 79895, tmdb: 57041 };
  assert.deepEqual(resolve(ids, 1, 201, range(1, 1, 201)), { mal: 918, episode: 201, rule: 'absolute' });
  assert.equal(resolve(ids, 6, 300, [...range(1, 1, 201), ...range(6, 300, 310)]), null);
});

test('files numbered after the other database resolve there, past the last season the preferred one has', () => {
  const s17 = [file(17, 1, 'Bleach.S17E01.mkv'), file(17, 14, 'Bleach.S17E14.mkv')];
  assert.deepEqual(resolve(BLEACH, 17, 1, s17), { mal: 41467, episode: 1, rule: 'otherScheme' });
  assert.deepEqual(resolve(BLEACH, 17, 14, s17), { mal: 53998, episode: 1, rule: 'otherScheme' });
  assert.equal(resolve(BLEACH, 17, 1), null, 'no evidence');
  // Matched on TMDB, season 17 would be TMDB's own — not the entry TMDB files as season 2.
  assert.equal(resolve(BLEACH, 17, 1, [file(17, 1, 'Bleach.S17E01.mkv', true)]), null);
});

test('a matched episode borrows the other database only where the two agree on the rest', () => {
  assert.deepEqual(resolve({ tvdb: 473913, tmdb: 325052 }, 1, 8, [file(1, 8, 'KAMUI S01E08.mkv', true)]), { mal: 63468, episode: 8, rule: 'otherScheme' });
  // TVDB's season 3 is not TMDB's season 3 on a show whose season 2 already differs.
  assert.equal(resolve({ tvdb: 7000, tmdb: 8000 }, 3, 1, [file(3, 1, 'Show S03E01.mkv', true)]), null);
});

test('a hole below the preferred database’s last season is a disagreement, not a gap', () => {
  assert.equal(resolve({ tvdb: 7000, tmdb: 8000 }, 1, 13, [file(1, 13, 'Show S01E13.mkv')], 'tmdb')?.mal, 702);
  assert.equal(resolve(BLEACH, 1, 5, [file(1, 5, 'Bleach S01E05.mkv')], 'tvdb'), null);
});

test('hand-checked exceptions answer for their season only, within the entry’s count', () => {
  assert.deepEqual(resolve(FAIRY_TAIL, 5, 1), { mal: 22043, episode: 1, rule: 'exception' });
  assert.deepEqual(resolve({ tvdb: 257756, tmdb: 46279 }, 2, 12), { mal: 13331, episode: 12, rule: 'exception' });
  // An absolute number in that same season is not the exception's.
  assert.deepEqual(resolve(FAIRY_TAIL, 5, 176, [...range(1, 1, 48), ...range(5, 176, 180)]), { mal: 22043, episode: 1, rule: 'absolute' });
  assert.equal(resolve(FAIRY_TAIL, 5, 1, undefined, 'tvdb'), null);
});
