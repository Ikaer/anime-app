/**
 * (show, season, episode) → one AniList/MAL entry, with the rules that need more
 * than the season number. Sits on `resolveEpisode` (`./animeMapping`), which
 * stays the first answer; this file adds what it cannot say alone. Pure and
 * client-safe: the caller (the Plex webhook today, a player tomorrow) brings the
 * evidence, `@/lib/providers/plex/resolve` brings the dataset and the registry.
 *
 * In order, the first that applies:
 *
 *  1. **Misread index → refused.** Plex takes the episode number from the file
 *     name and sometimes from the TITLE in it: « Naruto - 116 - 360 Degrees… »
 *     is filed S1E360, « Bleach - 179 - … Gotei 13 » S1E13 (live: 16 files).
 *  2. **`SEASON_EXCEPTIONS`** — seasons the dataset files wrong or not at all.
 *  3. **The season rule**, `resolveEpisode`.
 *  4. **Absolute numbering.** An entry with no season in either database is one
 *     long series numbered from 1 to the end (One Piece, Naruto, Fairy Tail),
 *     its offset counted in absolute episodes.
 *     ⚠️ « The index is the absolute number » is NOT always true: Fairy Tail's
 *     season 5 restarts at 1 in the same library where seasons 2-4 do not.
 *     So past season 1 it has to be shown by the show's other files.
 *  5. **The other database's season**, when the preferred one has no such season
 *     (Bleach S17 in a TMDB library: files named after TVDB).
 *
 * ⚠️ Rules 4 and 5 refuse without evidence, and every doubt is a refusal: an
 * unresolved viewing is logged and can be entered by hand, one on the wrong
 * entry is written to MAL and AniList with nothing on screen.
 */
import {
  resolveEpisode,
  type MappingEntry,
  type MappingHit,
  type MappingIndex,
  type MappingScheme,
} from './animeMapping';

/** One file of the show, as the library numbers it. */
export interface LibraryEpisode {
  season: number;
  episode: number;
  /** File name, with or without its folder. */
  file?: string;
  /** The library matched it to an episode of its database (it carries a tvdb/tmdb episode id). */
  matched?: boolean;
}

export interface EpisodeQuery {
  /** The SHOW's ids, never the episode's. */
  ids: { tvdb?: number; tmdb?: number };
  season: number;
  episode: number;
  /** The database the library's season numbers come from. */
  scheme: MappingScheme;
  /** Every file of the show, the one being resolved included. Absent = unknown. */
  library?: readonly LibraryEpisode[];
}

export type ResolutionRule = 'season' | 'absolute' | 'otherScheme' | 'exception';

export type EpisodeResolution =
  | { hit: MappingHit; rule: ResolutionRule }
  | { hit: null; reason: string };

/**
 * Seasons the dataset gets wrong, checked by hand against titles and air dates.
 * ⚠️ Last resort: a show belongs here only when no rule can place it. `episodes`
 * is the entry's own count, so an absolute number in that season never matches.
 */
interface SeasonException {
  tmdb: number;
  season: number;
  anilist: number;
  mal: number;
  episodes: number;
}

export const SEASON_EXCEPTIONS: readonly SeasonException[] = [
  // Fairy Tail (2014): TMDB restarts at S5E1, the dataset only knows « absolute 176 ».
  { tmdb: 46261, season: 5, anilist: 20626, mal: 22043, episodes: 102 },
  // Jormungand: Perfect Order is TMDB season 2; the dataset says season 1, offset 12.
  { tmdb: 46279, season: 2, anilist: 13331, mal: 13331, episodes: 12 },
];

const baseName = (file: string) => file.split(/[\\/]/).pop()!.replace(/\.[a-z0-9]{2,4}$/i, '');

/** The numbers standing alone between dashes: « Show - 116 - Title » → [116]. */
function dashedNumbers(name: string): number[] {
  return [...name.matchAll(/\s-\s(\d{1,4})(?:v\d)?(?=\s-\s|$)/g)].map(m => Number(m[1]));
}

/**
 * The library took its episode number from the title: the file states another
 * number, and the index is found further along in the name.
 */
export function isMisreadIndex(ep: Pick<LibraryEpisode, 'episode' | 'file'>): boolean {
  if (!ep.file) return false;
  const name = baseName(ep.file);
  const stated = dashedNumbers(name);
  if (!stated.length || stated.includes(ep.episode)) return false;
  return [...name.matchAll(/\d+/g)].some(m => Number(m[0]) === ep.episode);
}

const seasonIn = (e: MappingEntry, scheme: MappingScheme) => (scheme === 'tvdb' ? e.tvdbSeason : e.tmdbSeason);
const offsetIn = (e: MappingEntry, scheme: MappingScheme) => (scheme === 'tvdb' ? e.tvdbOffset : e.tmdbOffset) ?? 0;
const other = (scheme: MappingScheme): MappingScheme => (scheme === 'tvdb' ? 'tmdb' : 'tvdb');

function entriesOf(index: MappingIndex, ids: EpisodeQuery['ids'], scheme: MappingScheme): readonly MappingEntry[] {
  const id = scheme === 'tvdb' ? ids.tvdb : ids.tmdb;
  return (id !== undefined && (scheme === 'tvdb' ? index.tvdb : index.tmdbTv).get(id)) || [];
}

/** Above this share of numbers already used by other seasons, a season counts from 1 again. */
const MAX_SHARED = 0.2;

/** Why `season`/`episode` cannot be read as an absolute number, or null when it can. */
function notAbsolute(season: number, episode: number, library: readonly LibraryEpisode[]): string | null {
  const files = library.filter(e => e.season > 0 && !isMisreadIndex(e));
  const self = files.find(e => e.season === season && e.episode === episode);
  if (!self) return 'the episode is not among the library files given';
  const stated = self.file ? dashedNumbers(baseName(self.file)) : [];
  if (stated.length && !stated.includes(episode)) return 'the file name states another number';
  if (season === 1) return null;

  if (!files.some(e => e.season < season)) return 'no earlier season to tell absolute numbers from seasonal ones';
  const elsewhere = new Set(files.filter(e => e.season !== season).map(e => e.episode));
  if (elsewhere.has(episode)) return 'the same number exists in another season';
  const own = files.filter(e => e.season === season).map(e => e.episode);
  const shared = own.filter(n => elsewhere.has(n)).length;
  if (own.includes(1) || shared > own.length * MAX_SHARED) return 'the season is numbered from 1 again';
  return null;
}

/**
 * The absolute-numbered entry holding `episode`. `undefined` = the show has none
 * for this season, null = two of them claim it.
 */
function pickAbsolute(entries: readonly MappingEntry[], scheme: MappingScheme, season: number, episode: number): MappingHit | null | undefined {
  // A season at or past one the dataset numbers is the season rule's business:
  // there the entry without a season is a stray OVA or a gap, not the series.
  const seasons = entries.map(e => seasonIn(e, scheme)).filter((s): s is number => s !== undefined && s > 0);
  if (seasons.some(s => s <= season)) return undefined;
  const long = entries
    .filter(e => e.tvdbSeason === undefined && e.tmdbSeason === undefined)
    // An absolute offset does not depend on the database: Fribb gives it once.
    .map(e => ({ e, offset: e.tvdbOffset ?? e.tmdbOffset ?? 0 }));
  if (!long.length) return undefined;
  const below = long.filter(x => x.offset < episode);
  if (!below.length) return null;
  const offset = Math.max(...below.map(x => x.offset));
  const best = below.filter(x => x.offset === offset);
  if (best.length !== 1) return null;
  return { anilist: best[0].e.anilist, mal: best[0].e.mal, episode: episode - offset, scheme };
}

/** Rule 5. Null whenever the two numberings could be describing different seasons. */
function fromOtherScheme(index: MappingIndex, q: EpisodeQuery, preferred: readonly MappingEntry[]): MappingHit | null {
  const self = q.library?.find(e => e.season === q.season && e.episode === q.episode);
  if (!self) return null;
  const alt = other(q.scheme);
  const id = alt === 'tvdb' ? q.ids.tvdb : q.ids.tmdb;
  if (id === undefined) return null;
  // ⚠️ Only past the last season the preferred database numbers. A hole below it
  // means the two disagree on this very show, and the number is the preferred one's.
  if (preferred.some(e => (seasonIn(e, q.scheme) ?? 0) >= q.season)) return null;

  const hit = resolveEpisode(index, alt === 'tvdb' ? { tvdb: id } : { tmdb: id }, q.season, q.episode, alt);
  if (!hit || !self.matched) return hit; // unmatched: the number is the file name's, not the preferred database's

  // Matched: the preferred database does have this season, and the dataset has
  // not caught up. The other one's number holds only if they agree everywhere else.
  const placed = preferred.filter(e => (seasonIn(e, q.scheme) ?? 0) > 0);
  const agree = placed.every(e => seasonIn(e, alt) === seasonIn(e, q.scheme) && offsetIn(e, alt) === offsetIn(e, q.scheme));
  return agree ? hit : null;
}

/** Resolve one episode, or say why not — the caller logs the reason. */
export function resolveLibraryEpisode(index: MappingIndex, q: EpisodeQuery): EpisodeResolution {
  const { ids, season, episode, scheme, library } = q;
  const self = library?.find(e => e.season === season && e.episode === episode);
  if (self && isMisreadIndex(self)) {
    return { hit: null, reason: `the library misread the episode number (file: ${baseName(self.file!)})` };
  }

  const exception = scheme === 'tmdb'
    ? SEASON_EXCEPTIONS.find(x => x.tmdb === ids.tmdb && x.season === season && episode >= 1 && episode <= x.episodes)
    : undefined;
  if (exception) return { hit: { anilist: exception.anilist, mal: exception.mal, episode, scheme }, rule: 'exception' };

  const bySeason = resolveEpisode(index, ids, season, episode, scheme);
  if (bySeason) return { hit: bySeason, rule: 'season' };

  const none = 'no anime-lists entry for this show / season / episode';
  // Specials are never guessed, whatever the numbering.
  if (season < 1 || episode < 1) return { hit: null, reason: none };

  let from = scheme;
  let entries = entriesOf(index, ids, scheme);
  if (!entries.length) {
    from = other(scheme);
    entries = entriesOf(index, ids, from);
  }
  const absolute = pickAbsolute(entries, from, season, episode);
  if (absolute !== undefined) {
    if (absolute === null) return { hit: null, reason: 'several absolute-numbered entries claim this episode' };
    const doubt = library ? notAbsolute(season, episode, library) : 'the show’s files are unknown';
    return doubt ? { hit: null, reason: `absolute numbering not established: ${doubt}` } : { hit: absolute, rule: 'absolute' };
  }

  const fallback = from === scheme ? fromOtherScheme(index, q, entries) : null;
  return fallback ? { hit: fallback, rule: 'otherScheme' } : { hit: null, reason: none };
}
