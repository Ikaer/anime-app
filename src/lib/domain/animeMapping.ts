/**
 * TVDB / TMDB show + season + episode → one AniList/MAL entry + its own episode
 * number. Pure and client-safe; the dataset is fetched by
 * `@/lib/providers/plex/mapping`.
 *
 * **Why it is needed.** A TV-database show is the whole franchise (Shiki is one
 * show; Bleach is one show of 17 seasons), while AniList/MAL file each cour as
 * its own title with episodes numbered from 1. Plex speaks the former. The
 * mapping is Fribb's anime-lists (anime-list-full.json), the Anime-Lists
 * project's anidb ↔ tvdb ↔ tmdb table with the season and episode offset of each
 * entry.
 *
 * ⚠️ **An entry is chosen by season AND offset**, never by season alone: a split
 * cour sits in ONE TVDB season as two entries (offset 0 and offset 12), and the
 * season-only match would file every episode of the second cour on the first,
 * where `scrobbleDecision` then rejects ep 13+ — or, worse, accepts ep 13 of a
 * 25-episode first entry. The rule is the entry with the LARGEST offset still
 * below the episode, and the episode is renumbered by that offset.
 *
 * ⚠️ **The scheme follows the Plex library's ordering** (`tmdbAiring` → tmdb,
 * `aired` → tvdb): the two databases number seasons differently on exactly the
 * long-runners where it matters. The other scheme is tried only when the first
 * knows nothing about the SHOW at all — and the caller logs which one resolved.
 */

export type MappingScheme = 'tvdb' | 'tmdb';

/** One AniList/MAL entry as the TV databases see it. Reduced from Fribb's row. */
export interface MappingEntry {
  anilist?: number;
  mal?: number;
  tvdb?: number;
  tvdbSeason?: number;
  tvdbOffset?: number;
  tmdbTv?: number;
  tmdbSeason?: number;
  tmdbOffset?: number;
  /** TMDB movie ids — a film in an anime library. */
  tmdbMovies?: number[];
  /**
   * IMDb ids, kept on FILMS only (`type: MOVIE`). anime-lists often files a
   * franchise film as a special of its show, with no TMDB movie id at all
   * (the three Patlabor films), and IMDb is then the only id naming the film.
   */
  filmImdb?: string[];
}

export interface MappingHit {
  anilist?: number;
  mal?: number;
  /** The entry's own episode number. */
  episode: number;
  scheme: MappingScheme;
}

/** Fribb's raw row → `MappingEntry`. Tolerant of the fields it omits. */
export function reduceFribbRow(row: Record<string, unknown>): MappingEntry | null {
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
  const season = (row.season ?? {}) as Record<string, unknown>;
  const offset = (row.episode_offset ?? {}) as Record<string, unknown>;
  const tmdb = row.themoviedb_id;
  const tmdbObj = (tmdb && typeof tmdb === 'object' ? tmdb : {}) as Record<string, unknown>;
  const imdb = row.type === 'MOVIE' && Array.isArray(row.imdb_id)
    ? row.imdb_id.filter((v): v is string => typeof v === 'string' && v.startsWith('tt')) : [];
  const entry: MappingEntry = {
    anilist: num(row.anilist_id),
    mal: num(row.mal_id),
    tvdb: num(row.tvdb_id),
    tvdbSeason: num(season.tvdb),
    tvdbOffset: num(offset.tvdb),
    tmdbTv: num(tmdbObj.tv) ?? (row.type !== 'MOVIE' ? num(tmdb) : undefined),
    tmdbSeason: num(season.tmdb),
    tmdbOffset: num(offset.tmdb),
    tmdbMovies: Array.isArray(tmdbObj.movie) ? (tmdbObj.movie as unknown[]).map(num).filter((n): n is number => n !== undefined) : undefined,
    filmImdb: imdb.length ? imdb : undefined,
  };
  if (!entry.anilist && !entry.mal) return null;
  if (!entry.tvdb && !entry.tmdbTv && !entry.tmdbMovies?.length && !entry.filmImdb) return null;
  for (const k of Object.keys(entry) as (keyof MappingEntry)[]) if (entry[k] === undefined) delete entry[k];
  if (entry.tmdbMovies && !entry.tmdbMovies.length) delete entry.tmdbMovies;
  return entry;
}

/** Lookup tables over the dataset, built once per load. */
export interface MappingIndex {
  tvdb: Map<number, MappingEntry[]>;
  tmdbTv: Map<number, MappingEntry[]>;
  tmdbMovie: Map<number, MappingEntry>;
  /** ⚠️ `null` = several films carry this id (a series' own id copied onto them): no answer. */
  filmImdb: Map<string, MappingEntry | null>;
}

export function buildMappingIndex(entries: readonly MappingEntry[]): MappingIndex {
  const index: MappingIndex = { tvdb: new Map(), tmdbTv: new Map(), tmdbMovie: new Map(), filmImdb: new Map() };
  const push = (map: Map<number, MappingEntry[]>, key: number | undefined, e: MappingEntry) => {
    if (key === undefined) return;
    const list = map.get(key) ?? [];
    list.push(e);
    map.set(key, list);
  };
  for (const e of entries) {
    push(index.tvdb, e.tvdb, e);
    push(index.tmdbTv, e.tmdbTv, e);
    for (const m of e.tmdbMovies ?? []) if (!index.tmdbMovie.has(m)) index.tmdbMovie.set(m, e);
    for (const i of e.filmImdb ?? []) index.filmImdb.set(i, index.filmImdb.has(i) ? null : e);
  }
  return index;
}

function pick(entries: readonly MappingEntry[] | undefined, scheme: MappingScheme, season: number, episode: number): MappingHit | null {
  let best: MappingEntry | undefined;
  let bestOffset = -1;
  let tied = false;
  for (const e of entries ?? []) {
    const s = scheme === 'tvdb' ? e.tvdbSeason : e.tmdbSeason;
    if (s !== season) continue;
    const offset = (scheme === 'tvdb' ? e.tvdbOffset : e.tmdbOffset) ?? 0;
    if (offset >= episode) continue;
    if (offset > bestOffset) {
      best = e;
      bestOffset = offset;
      tied = false;
    } else if (offset === bestOffset && e.anilist !== best?.anilist) {
      tied = true;
    }
  }
  // ⚠️ Two entries at the same offset is "the dataset does not say" — season 0
  // above all, where every OVA and film of a show sits at offset 0. Guessing
  // would log the viewing on the wrong special; null lets the caller say so.
  if (!best || tied) return null;
  return { anilist: best.anilist, mal: best.mal, episode: episode - bestOffset, scheme };
}

/**
 * Resolve one episode. `ids` are the SHOW's ids (Plex's show-level Guids, never
 * the episode's). Returns null when nothing matches — the caller logs it.
 */
export function resolveEpisode(
  index: MappingIndex,
  ids: { tvdb?: number; tmdb?: number },
  season: number,
  episode: number,
  preferred: MappingScheme
): MappingHit | null {
  const order: MappingScheme[] = preferred === 'tmdb' ? ['tmdb', 'tvdb'] : ['tvdb', 'tmdb'];
  for (const scheme of order) {
    const key = scheme === 'tvdb' ? ids.tvdb : ids.tmdb;
    if (key === undefined) continue;
    const entries = (scheme === 'tvdb' ? index.tvdb : index.tmdbTv).get(key);
    if (!entries?.length) continue; // the scheme knows nothing about this show — try the other
    // The scheme knows the show: its answer is final, even "no match". Falling
    // through to the other numbering here would apply tvdb seasons to a tmdb
    // number on exactly the shows where the two disagree.
    return pick(entries, scheme, season, episode);
  }
  return null;
}

/** A film: TMDB movie id, else IMDb id → its entry, as episode 1. */
export function resolveMovie(index: MappingIndex, ids: { tmdb?: number; imdb?: string }): MappingHit | null {
  const e = (ids.tmdb !== undefined ? index.tmdbMovie.get(ids.tmdb) : undefined)
    ?? (ids.imdb !== undefined ? index.filmImdb.get(ids.imdb) : undefined);
  return e ? { anilist: e.anilist, mal: e.mal, episode: 1, scheme: 'tmdb' } : null;
}

/** Plex's `showOrdering` → the scheme its season numbers come from. */
export function schemeForOrdering(ordering: string | undefined): MappingScheme {
  return ordering && ordering.startsWith('tmdb') ? 'tmdb' : 'tvdb';
}
