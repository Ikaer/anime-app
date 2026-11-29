/**
 * Favourite people — `user/person_favorites.json`, and the memoized index the
 * rankers read. Server-only (uses `fs` via `jsonStore`); the arithmetic is the
 * client-safe `favPeople.ts`.
 *
 * ⚠️ Durable user data, like `boxes.json`: no provider can re-supply which
 * people the owner chose, nor what for. Keyed by AniList staff id, the one id
 * space a person has here (seiyuu and production staff share it). It replaced
 * `user/seiyuu_favorites.json` — `node scripts/migrate-person-favorites.js`
 * folds an old file in as `kinds: ['seiyuu']` and deletes it.
 *
 * Lives in `reco/` for `seedMutes.ts`' reason: an engine annotation off the
 * seven-slice join, so a write here changes no assembled row and does not
 * invalidate the row cache. The index is memoized on the identity of its four
 * inputs instead — each `readJsonFile` result is the same object until its file
 * changes on disk, so this self-invalidates exactly like the row cache.
 */

import type { AnimeRecord } from '@/models/anime';
import { getAnimeForDisplay, getAllAnilistCast, getAllAnilistSeiyuu, buildCrosswalkIndexes } from '@/lib/store';
import { dataFile, readJsonFile, writeJsonFile } from '@/lib/store/jsonStore';
import {
  buildFavPeopleIndex,
  EMPTY_FAV_PEOPLE_INDEX,
  type FavPeopleIndex,
  type PersonFavorite,
  type PersonKind,
} from '@/lib/reco/favPeople';

const PERSON_FAVORITES_FILE = dataFile('user/person_favorites.json');

export function getPersonFavorites(): PersonFavorite[] {
  return readJsonFile<PersonFavorite[]>(PERSON_FAVORITES_FILE, []);
}

/** Star `id` for `kind`. Returns false when it already was. */
export function addPersonFavorite(id: number, name: string, kind: PersonKind): boolean {
  const favs = getPersonFavorites();
  const existing = favs.find(f => f.id === id);
  if (existing?.kinds.includes(kind)) return false;
  const next = existing
    ? favs.map(f => (f.id === id ? { ...f, name: f.name || name, kinds: [...f.kinds, kind] } : f))
    : [...favs, { id, name, kinds: [kind], addedAt: new Date().toISOString() }];
  writeJsonFile(PERSON_FAVORITES_FILE, next);
  return true;
}

/**
 * Unstar `id` for `kind`, or entirely when `kind` is omitted. A person left
 * with no kind is removed — an empty `kinds` would be a favourite that counts
 * nowhere, which the index has no way to show.
 */
export function removePersonFavorite(id: number, kind?: PersonKind): void {
  const favs = getPersonFavorites();
  const next = favs.flatMap(f => {
    if (f.id !== id) return [f];
    const kinds = kind ? f.kinds.filter(k => k !== kind) : [];
    return kinds.length ? [{ ...f, kinds }] : [];
  });
  if (JSON.stringify(next) !== JSON.stringify(favs)) writeJsonFile(PERSON_FAVORITES_FILE, next);
}

let cache: {
  favorites: PersonFavorite[];
  filmographies: object;
  cast: object;
  rows: AnimeRecord[];
  index: FavPeopleIndex;
} | null = null;

/**
 * The favourites inverted onto canonical ids. The row array is part of the key
 * twice over: it carries the staff credits the staff side inverts, and the
 * registry moves with it (a crawl that adds an AniList id lets a previously
 * unresolvable seiyuu credit resolve). Cheap with no favourites, and the two
 * seiyuu slices are read only when a seiyuu is starred — the cast slice is the
 * bulkiest AniList payload there is.
 */
export function getFavPeopleIndex(): FavPeopleIndex {
  const favorites = getPersonFavorites();
  if (favorites.length === 0) return EMPTY_FAV_PEOPLE_INDEX;
  const anySeiyuu = favorites.some(f => f.kinds.includes('seiyuu'));
  const filmographies = anySeiyuu ? getAllAnilistSeiyuu() : {};
  const cast = anySeiyuu ? getAllAnilistCast() : {};
  const rows = getAnimeForDisplay();
  if (cache && cache.favorites === favorites && cache.rows === rows
    && (!anySeiyuu || (cache.filmographies === filmographies && cache.cast === cast))) {
    return cache.index;
  }
  const { byAnilist, byMal } = buildCrosswalkIndexes();
  const index = buildFavPeopleIndex(favorites, filmographies, cast, rows, (anilistId, malId) =>
    byAnilist.get(anilistId) ?? (malId != null ? byMal.get(malId) : undefined));
  cache = { favorites, filmographies, cast, rows, index };
  return index;
}
