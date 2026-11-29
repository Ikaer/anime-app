/**
 * Favourite people — the rules that fail silently.
 *
 * Every one of these leaves a plausible ranking on screen: a twin role counted
 * twice quietly favours double-casting over leads, a dropped cast-slice union
 * leaves a just-starred seiyuu inert until the filmography lands, a stack of
 * bit parts overtaking a lead just reads as "the knob is noisy" — and on the
 * staff side, a composer starred for her scores who also counts on every
 * theme song she wrote, or a one-episode cue weighing like a whole score, both
 * look exactly like a working favourite.
 *
 * Each was verified by breaking the thing it guards.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildFavPeopleIndex,
  favPeopleValue,
  hasLeadFavPerson,
  hitsOfKinds,
  staffKindsOf,
  FAV_SEIYUU_ROLE_WEIGHT,
  FAV_STAFF_WEIGHT,
  type FavPersonHit,
  type PersonFavorite,
  type PersonKind,
} from '@/lib/reco/favPeople';
import type { AniListCastEntry, AniListSeiyuuEntry, AnimeRecord } from '@/models/anime';

const fav = (id: number, kinds: PersonKind[] = ['seiyuu'], name = `p${id}`): PersonFavorite =>
  ({ id, name, kinds, addedAt: '2026-10-14' });
const hit = (staffId: number, weight: number, lead = false): FavPersonHit =>
  ({ staffId, name: `p${staffId}`, kind: 'seiyuu', weight, lead, detail: [] });

const film = (staffId: number, credits: { anilist: number; mal?: number; chars: [string, string][] }[]): AniListSeiyuuEntry => ({
  staff_id: staffId,
  name: `p${staffId}`,
  complete: true,
  fetched_at: '2026-10-14',
  credits: credits.map(c => ({
    anilist_id: c.anilist,
    mal_id: c.mal,
    characters: c.chars.map(([name, role], i) => ({ id: c.anilist * 100 + i, name, role })),
  })),
});

const castEntry = (chars: { name: string; role: string; vas: number[] }[]): AniListCastEntry => ({
  fetched_at: '2026-10-14',
  characters: chars.map((c, i) => ({ id: i, name: c.name, role: c.role, voiceActors: c.vas.map(id => ({ id, name: `p${id}` })) })),
});

/** A row carrying only what the staff side reads. */
const row = (id: string, staff: [number, string][], numEpisodes = 12): AnimeRecord => ({
  id,
  catalog: { numEpisodes },
  sources: { anilist: { staff: staff.map(([sid, role]) => ({ id: sid, name: `p${sid}`, role })) } },
} as unknown as AnimeRecord);

const resolveBy = (anilist: Record<number, string>, mal: Record<number, string> = {}) =>
  (a: number, m?: number) => anilist[a] ?? (m != null ? mal[m] : undefined);
const none = () => undefined;

test('a seiyuu counts ONCE per title, at their best role — twins are not two hits', () => {
  const index = buildFavPeopleIndex(
    [fav(1)],
    { 1: film(1, [{ anilist: 10, chars: [['Twin A', 'SUPPORTING'], ['Twin B', 'MAIN']] }]) },
    {},
    [],
    resolveBy({ 10: 'a_1' }),
  );
  const hits = index.byAnime.get('a_1')!;
  assert.equal(hits.length, 1);
  assert.equal(hits[0].role, 'MAIN');
  assert.equal(hits[0].lead, true);
  assert.deepEqual(hits[0].detail, ['Twin A', 'Twin B']);
  assert.equal(favPeopleValue(hits), FAV_SEIYUU_ROLE_WEIGHT.MAIN);
});

test('noisy-OR: a second favourite adds, bit parts never overtake a lead, background weighs nothing', () => {
  const { MAIN, SUPPORTING, BACKGROUND } = FAV_SEIYUU_ROLE_WEIGHT;
  const lead = favPeopleValue([hit(1, MAIN)]);
  assert.ok(favPeopleValue([hit(1, MAIN), hit(2, MAIN)]) > lead);
  assert.ok(favPeopleValue([hit(1, SUPPORTING), hit(2, SUPPORTING), hit(3, SUPPORTING), hit(4, SUPPORTING)]) < lead);
  assert.equal(favPeopleValue([hit(1, BACKGROUND)]), 0);
  assert.ok(favPeopleValue([hit(1, MAIN), hit(2, MAIN), hit(3, MAIN)]) <= 1);
});

test('the cast slice is unioned in, merged by person — not double-counted, and a pending seiyuu still scores', () => {
  const index = buildFavPeopleIndex(
    [fav(1), fav(2)],
    // 1 has a filmography naming a_1 as SUPPORTING; 2 has none yet (pending).
    { 1: film(1, [{ anilist: 10, chars: [['Hero', 'SUPPORTING']] }]) },
    {
      // The cast slice names 1 again on a_1 (now MAIN — announced late) and 2 on a_2.
      a_1: castEntry([{ name: 'Hero', role: 'MAIN', vas: [1] }]),
      a_2: castEntry([{ name: 'Rival', role: 'MAIN', vas: [2, 99] }]),
    },
    [],
    resolveBy({ 10: 'a_1' }),
  );
  assert.deepEqual(index.pending, [2]);
  assert.equal(index.byAnime.get('a_1')!.length, 1);
  assert.equal(index.byAnime.get('a_1')![0].role, 'MAIN');
  assert.equal(index.byAnime.get('a_2')!.map(h => h.staffId).join(), '2', 'a non-favourite VA (99) is ignored');
});

test('credits resolve AniList id first, MAL id second, and are skipped when neither resolves', () => {
  const index = buildFavPeopleIndex(
    [fav(1)],
    { 1: film(1, [
      { anilist: 10, chars: [['A', 'MAIN']] },
      { anilist: 11, mal: 500, chars: [['B', 'MAIN']] },
      { anilist: 12, mal: 501, chars: [['C', 'MAIN']] },
    ]) },
    {},
    [],
    resolveBy({ 10: 'a_1' }, { 500: 'a_2' }),
  );
  assert.deepEqual([...index.byAnime.keys()].sort(), ['a_1', 'a_2']);
});

test('a staff favourite counts ONLY in the family they were starred for — the composer is not the theme-song writer', () => {
  const index = buildFavPeopleIndex(
    [fav(7, ['staffMusic'])],
    {}, {},
    [
      row('a_score', [[7, 'Music']]),
      row('a_song', [[7, 'Theme Song Composition (OP)'], [7, 'Theme Song Lyrics (OP)']]),
      row('a_direct', [[7, 'Director']]),
    ],
    none,
  );
  assert.deepEqual([...index.byAnime.keys()], ['a_score']);
  assert.equal(index.byAnime.get('a_score')![0].kind, 'staffMusic');
  assert.equal(index.byAnime.get('a_score')![0].weight, FAV_STAFF_WEIGHT);
  assert.deepEqual(index.pending, [], 'a staff kind is never pending — there is no filmography to wait for');
});

test('a staff hit weighs by the share of the title it covers, and is a lead only from half of it', () => {
  const index = buildFavPeopleIndex(
    [fav(7, ['staffMusic'])],
    {}, {},
    [
      row('a_most', [[7, 'Music (eps 1-9)']], 12),
      row('a_cue', [[7, 'Music (ep 2)']], 175),
      // `Music` beside `Music (ep 3)` stays a full credit, once.
      row('a_both', [[7, 'Music (ep 3)'], [7, 'Music']], 12),
    ],
    none,
  );
  const most = index.byAnime.get('a_most')![0];
  assert.equal(most.weight, FAV_STAFF_WEIGHT * 0.75);
  assert.equal(most.lead, true);
  const cue = index.byAnime.get('a_cue')![0];
  assert.ok(cue.weight < 0.01);
  assert.equal(cue.lead, false);
  const both = index.byAnime.get('a_both')!;
  assert.equal(both.length, 1);
  assert.equal(both[0].weight, FAV_STAFF_WEIGHT);
});

test('a person starred as seiyuu AND for a craft is ONE hit per title, at their best weight', () => {
  const index = buildFavPeopleIndex(
    [fav(5, ['seiyuu', 'staffMusic'])],
    { 5: film(5, [{ anilist: 10, chars: [['Extra', 'SUPPORTING']] }]) },
    {},
    [row('a_1', [[5, 'Music']])],
    resolveBy({ 10: 'a_1' }),
  );
  const hits = index.byAnime.get('a_1')!;
  assert.equal(hits.length, 1);
  assert.equal(hits[0].kind, 'staffMusic');
  assert.equal(favPeopleValue(hits), FAV_STAFF_WEIGHT);
});

test('a seiyuu-only favourite ignores their production credits', () => {
  const index = buildFavPeopleIndex([fav(5, ['seiyuu'])], {}, {}, [row('a_1', [[5, 'Music']])], none);
  assert.equal(index.byAnime.size, 0);
});

test('the kind filter keeps only the hits of the chosen kinds', () => {
  const hits: FavPersonHit[] = [
    { ...hit(1, 0.7, true), kind: 'seiyuu' },
    { ...hit(2, 0.7, true), kind: 'staffMusic' },
  ];
  assert.deepEqual(hitsOfKinds(hits, new Set<PersonKind>(['staffMusic'])).map(h => h.staffId), [2]);
  assert.equal(hitsOfKinds(hits, null).length, 2);
});

test('the list filter wants a LEAD', () => {
  assert.equal(hasLeadFavPerson([hit(1, FAV_SEIYUU_ROLE_WEIGHT.SUPPORTING)]), false);
  assert.equal(hasLeadFavPerson([hit(1, 0.25), hit(2, 0.7, true)]), true);
  assert.equal(hasLeadFavPerson(undefined), false);
});

test('a person can be starred only for families they hold credits in, counted per title', () => {
  const kinds = staffKindsOf(7, [
    row('a', [[7, 'Music'], [7, 'Music Arrangement']]),
    row('b', [[7, 'Music'], [7, 'Director']]),
    row('c', [[7, 'Music Producer'], [8, 'Script']]),
  ]);
  assert.deepEqual(kinds, [{ kind: 'staffMusic', titles: 2 }, { kind: 'staffDirector', titles: 1 }]);
  assert.deepEqual(staffKindsOf(9, [row('a', [[9, 'Music Producer']])]), [], 'a producer has nothing to follow');
});
