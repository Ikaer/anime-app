/**
 * A film enters the watch queue on its HOME release, never on its cinema one.
 *
 * Every rule fails SILENTLY: the page renders fine and offers a film nobody can
 * watch, or never offers it at all. Each test was verified by breaking the rule
 * it guards.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { filmState, matchTmdbFilm, reduceTmdbMovie, type FilmReleaseStore } from '@/lib/domain/filmReleases';
import { buildWatchQueue, filmsToCheck } from '@/lib/domain/watchQueue';
import { buildRelationIndex } from '@/lib/domain/relations';
import type { AiringStore } from '@/lib/domain/airing';
import type { AnimeRecord } from '@/models/anime';

const DAY = 86400000;
const now = Date.parse('2026-12-29T12:00:00Z');
const START = '2026-12-11';

const film = (id: string, startDate: string | undefined = START, status: string | undefined = 'plan_to_watch') => ({
  id, crosswalk: {}, sources: {}, provenance: { catalog: {}, personal: {} },
  catalog: { title: id, mediaType: 'movie', numEpisodes: 1, airingStatus: 'finished_airing', startDate },
  personal: { status, progress: 0 },
}) as unknown as AnimeRecord;

const dates = (rows: [string, number, string][]) => ({
  release_dates: { results: rows.map(([iso_3166_1, type, d]) => ({ iso_3166_1, release_dates: [{ type, release_date: `${d}T00:00:00.000Z` }] })) },
});
const onFr = (...names: string[]) => ({ 'watch/providers': { results: { FR: { flatrate: names.map(provider_name => ({ provider_name })) } } } });

test('a cinema showing puts a film in the waiting block, not in the queue nor the calendar', () => {
  const airing: AiringStore = {
    a_out: { anilistId: 1, fetchedAt: now, episodes: [{ episode: 1, airingAt: Date.parse(START) / 1000 }] },
    a_soon: { anilistId: 2, fetchedAt: now, episodes: [{ episode: 1, airingAt: now / 1000 + 86400 }] },
  };
  const films: FilmReleaseStore = { a_out: reduceTmdbMovie(1, dates([['JP', 3, START], ['FR', 3, '2026-12-20']]), undefined, now) };
  const q = buildWatchQueue([film('a_out'), film('a_soon', '2026-12-30')], airing, {}, now, undefined, films);
  assert.deepEqual(q.toWatch, []);
  assert.deepEqual(q.upcoming, []);
  assert.deepEqual(q.waitingFilms.map(f => [f.id, f.cinemaFr]), [['a_out', '2026-12-20'], ['a_soon', undefined]]);
});

test('a digital or disc release in ANY country brings the film in, for the premiere window', () => {
  for (const [type, kind] of [[4, 'digital'], [5, 'physical']] as const) {
    const films = { a: reduceTmdbMovie(1, dates([['JP', type, '2026-12-20']]), undefined, now) };
    const q = buildWatchQueue([film('a', '2026-06-01')], {}, {}, now, undefined, films);
    assert.deepEqual(q.toWatch.map(i => [i.id, i.film?.release?.kind, i.film?.release?.country]), [['a', kind, 'JP']]);
    assert.deepEqual(buildWatchQueue([film('a', '2026-06-01')], {}, {}, now + 30 * DAY, undefined, films).toWatch, []);
  }
  const future = { a: reduceTmdbMovie(1, dates([['JP', 5, '2027-02-01']]), undefined, now) };
  const q = buildWatchQueue([film('a')], {}, {}, now, undefined, future);
  assert.equal(q.toWatch.length, 0, 'announced is not out');
  assert.equal(q.waitingFilms[0].home?.date, '2027-02-01');
});

test('a French platform is dated by when it was first seen; one already there is not news', () => {
  const first = reduceTmdbMovie(1, onFr('ADN'), undefined, now);
  assert.equal(first.platformsSince, null);
  assert.deepEqual(filmState(START, first, now), { atHome: true }, 'available, and not dated today');

  const none = reduceTmdbMovie(1, {}, undefined, now - DAY);
  const arrived = reduceTmdbMovie(1, onFr('ADN'), none, now);
  assert.equal(arrived.platformsSince, '2026-12-29');
  // The date survives later checks, a removal and a return.
  const gone = reduceTmdbMovie(1, {}, arrived, now + 5 * DAY);
  assert.equal(reduceTmdbMovie(1, onFr('ADN'), gone, now + 9 * DAY).platformsSince, '2026-12-29');
  // An entry from before the film was found on TMDB is not a check.
  assert.equal(reduceTmdbMovie(1, onFr('ADN'), { checkedAt: 1 }, now).platformsSince, null);
});

test('the newest event wins: a French platform after a foreign disc is news again', () => {
  const entry = { tmdb: 1, checkedAt: now, home: { date: '2026-07-23', country: 'JP', kind: 'physical' as const }, platformsSince: '2026-12-25' };
  assert.equal(filmState('2026-03-20', entry, now).since, Date.parse('2026-12-25'));
});

test('an old film is backlog: never waiting, never news, never asked about', () => {
  const old = film('a_old', '2009-11-28');
  const q = buildWatchQueue([old], {}, {}, now, undefined, { a_old: { tmdb: 1, checkedAt: now, platformsSince: '2026-12-28' } });
  assert.deepEqual([q.toWatch, q.waitingFilms], [[], []]);
  const relations = buildRelationIndex([old]);
  assert.deepEqual(filmsToCheck([old], {}, now, relations), []);
  const undated = film('a_none');
  undated.catalog.startDate = undefined;
  assert.equal(filmsToCheck([undated], {}, now, relations).length, 1, 'undated is unknown, not old');
});

test('a sequel that is a film is asked about, and offered only once watchable at home', () => {
  const show = {
    ...film('a_s1', '2025-01-01', 'completed'),
    catalog: { title: 's1', mediaType: 'tv', numEpisodes: 12, airingStatus: 'finished_airing' },
    crosswalk: { mal: 1 },
    sources: { anilist: { anilist_id: 11, relations: [{ id: 22, idMal: 2, relationType: 'SEQUEL', type: 'ANIME' }] } },
  } as unknown as AnimeRecord;
  const movie = { ...film('a_mov', START, undefined), crosswalk: { mal: 2, anilist: 22 }, personal: {} } as unknown as AnimeRecord;
  const records = [show, movie];
  const relations = buildRelationIndex(records);
  const log = { a_s1: [{ episode: 12, at: new Date(now - DAY).toISOString(), source: 'app' as const }] };
  assert.deepEqual(filmsToCheck(records, log, now, relations).map(f => f.id), ['a_mov']);
  assert.deepEqual(buildWatchQueue(records, {}, log, now, relations).sequels, []);
  const out = { a_mov: reduceTmdbMovie(1, dates([['US', 4, '2026-12-28']]), undefined, now) };
  assert.deepEqual(buildWatchQueue(records, {}, log, now, relations, out).sequels.map(s => s.id), ['a_mov']);
});

test('TMDB search: the same title AND the same release, or nothing', () => {
  const row = { id: 7, original_title: '劇場版 モノノ怪', title: 'Mononoke', release_date: '2026-05-29', genre_ids: [16] };
  assert.equal(matchTmdbFilm(['モノノ怪'], '2026-05-29', [row]), 7);
  assert.equal(matchTmdbFilm(['モノノ怪'], '2024-07-26', [row]), undefined, 'another film of the series');
  assert.equal(matchTmdbFilm(['モノノ怪'], '2026-05-29', [{ ...row, genre_ids: [28] }]), undefined, 'the live action');
  assert.equal(matchTmdbFilm(['モノノ怪'], '2026-05-29', [row, { ...row, id: 8 }]), undefined, 'two candidates are no answer');
});
