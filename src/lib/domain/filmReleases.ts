/**
 * When a FILM can be watched at home — the pure half of `catalog/tmdb_films.json`
 * (fetched by `providers/tmdb/films.ts`). Client-safe.
 *
 * **Why it is needed.** AniList's "episode 1" of a film is its first showing in
 * a Japanese cinema. The watch queue read it as a premiere, so a film was
 * offered the day nobody here could see it, and left the queue 21 days later —
 * months before the digital or Blu-ray release that would have made it news
 * (measured 2026-12: 3 to 12 months, too wide for a fixed delay).
 *
 * « At home » is the owner's rule: a digital or physical release in ANY country,
 * or a streaming / rental platform in France. A cinema date, French or not,
 * never counts.
 */

/** TMDB's `release_dates` types that mean "at home". 1-3 are cinema, 6 is TV. */
const DIGITAL = 4;
const PHYSICAL = 5;
const CINEMA = new Set([2, 3]);

export type HomeKind = 'digital' | 'physical';

export interface HomeRelease {
  /** `YYYY-MM-DD`. */
  date: string;
  /** ISO 3166-1. */
  country: string;
  kind: HomeKind;
}

export interface FilmReleaseEntry {
  /** Absent = not found on TMDB. */
  tmdb?: number;
  /** Unix ms. */
  checkedAt: number;
  /** Earliest digital / physical release anywhere. */
  home?: HomeRelease;
  /** Earliest one in France, when there is one. */
  homeFr?: HomeRelease;
  /** Earliest French cinema date. */
  cinemaFr?: string;
  /** French platforms today (subscription, free, rent, buy). */
  platforms?: string[];
  /**
   * `YYYY-MM-DD` a platform was first SEEN. TMDB publishes no arrival date, so
   * ⚠️ `null` = already there on the first check: available, but since when is
   * unknown, and it must not read as "arrived today".
   */
  platformsSince?: string | null;
}

/** `catalog/tmdb_films.json`, keyed by canonical id. */
export type FilmReleaseStore = Record<string, FilmReleaseEntry>;

/** A film this old is presumed available, whatever TMDB does not know. */
export const PRESUMED_HOME_DAYS = 540;

const DAY_MS = 86400000;
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** Past the age where home availability is still a question. An undated film is not. */
export function isOldFilm(startDate: string | undefined, now: number): boolean {
  const start = startDate ? Date.parse(startDate) : NaN;
  return Number.isFinite(start) && now - start > PRESUMED_HOME_DAYS * DAY_MS;
}

export interface TmdbMoviePayload {
  release_dates?: {
    results?: { iso_3166_1: string; release_dates: { type: number; release_date: string }[] }[];
  };
  'watch/providers'?: { results?: Record<string, Record<string, unknown>> };
}

const PLATFORM_KINDS = ['flatrate', 'free', 'ads', 'rent', 'buy'] as const;

/** One TMDB `/movie/{id}` answer → what is stored. `prior` keeps the platform clock. */
export function reduceTmdbMovie(
  tmdb: number,
  movie: TmdbMoviePayload,
  prior: FilmReleaseEntry | undefined,
  now: number
): FilmReleaseEntry {
  const rows = (movie.release_dates?.results ?? []).flatMap(r =>
    r.release_dates.map(d => ({ country: r.iso_3166_1, type: d.type, date: (d.release_date ?? '').slice(0, 10) }))
  ).filter(r => r.date).sort((a, b) => a.date.localeCompare(b.date));
  const homes: HomeRelease[] = rows
    .filter(r => r.type === DIGITAL || r.type === PHYSICAL)
    .map(r => ({ date: r.date, country: r.country, kind: r.type === DIGITAL ? 'digital' : 'physical' }));
  const homeFr = homes.find(h => h.country === 'FR');
  const cinemaFr = rows.find(r => r.country === 'FR' && CINEMA.has(r.type))?.date;

  const fr = movie['watch/providers']?.results?.FR ?? {};
  const platforms = [...new Set(PLATFORM_KINDS.flatMap(k =>
    ((fr[k] as { provider_name?: string }[] | undefined) ?? []).map(p => p.provider_name ?? '').filter(Boolean)
  ))];

  // Only a check of the SAME film that found nothing makes today an arrival.
  const known = prior?.tmdb === tmdb ? prior : undefined;
  const since = known?.platformsSince !== undefined
    ? known.platformsSince
    : platforms.length === 0 ? undefined : known ? isoDay(now) : null;

  return {
    tmdb,
    checkedAt: now,
    ...(homes[0] ? { home: homes[0] } : {}),
    ...(homeFr ? { homeFr } : {}),
    ...(cinemaFr ? { cinemaFr } : {}),
    ...(platforms.length ? { platforms } : {}),
    ...(since !== undefined ? { platformsSince: since } : {}),
  };
}

export interface FilmState {
  atHome: boolean;
  /** Unix ms of the newest thing that made it watchable. Absent when undatable. */
  since?: number;
  /** The release behind it, when it is not a platform. */
  release?: HomeRelease;
}

/**
 * ⚠️ The NEWEST past event dates the film, not the first: a Japanese Blu-ray in
 * July then Crunchyroll in October is news twice, and the second is the one that
 * comes with subtitles.
 */
export function filmState(
  startDate: string | undefined,
  entry: FilmReleaseEntry | undefined,
  now: number
): FilmState {
  // Old films are backlog: a platform picking one up is not a release.
  if (isOldFilm(startDate, now)) return { atHome: true };
  const events: { at: number; release?: HomeRelease }[] = [];
  for (const release of [entry?.home, entry?.homeFr]) {
    if (release) events.push({ at: Date.parse(release.date), release });
  }
  if (entry?.platformsSince) events.push({ at: Date.parse(entry.platformsSince) });
  const past = events.filter(e => e.at <= now).sort((a, b) => b.at - a.at);
  const atHome = past.length > 0 || entry?.platformsSince !== undefined;
  return {
    atHome,
    ...(past[0] ? { since: past[0].at, ...(past[0].release ? { release: past[0].release } : {}) } : {}),
  };
}

/** The next announced home release, for a film still waiting. */
export function nextHomeRelease(entry: FilmReleaseEntry | undefined, now: number): HomeRelease | undefined {
  return [entry?.home, entry?.homeFr]
    .filter((h): h is HomeRelease => !!h && Date.parse(h.date) > now)
    .sort((a, b) => a.date.localeCompare(b.date))[0];
}

/** Titles compared without case, punctuation or the « movie » wording around them. */
export function normalizeFilmTitle(title: string): string {
  return title.normalize('NFKC').toLowerCase()
    .replace(/劇場版|映画|\b(the )?movie\b|\bgekijou?ban\b/g, '')
    .replace(/[^\p{L}\p{N}]/gu, '');
}

export interface TmdbSearchRow {
  id: number;
  title?: string;
  original_title?: string;
  release_date?: string;
  genre_ids?: number[];
}

const ANIMATION = 16;
/** Preview screenings and festival dates move a release by weeks, not months. */
const SAME_RELEASE_DAYS = 60;

/**
 * The search result that IS this film, or undefined. ⚠️ Same title AND same
 * release: a remake, a recap or a live action shares the first without the
 * second, and a wrong match would announce another film's Blu-ray.
 */
export function matchTmdbFilm(
  titles: readonly string[],
  startDate: string | undefined,
  rows: readonly TmdbSearchRow[]
): number | undefined {
  if (!startDate) return undefined;
  const wanted = new Set(titles.map(normalizeFilmTitle).filter(Boolean));
  const hits = rows.filter(r => {
    if (!r.release_date || !r.genre_ids?.includes(ANIMATION)) return false;
    if (![r.title, r.original_title].some(t => t && wanted.has(normalizeFilmTitle(t)))) return false;
    if (startDate.length < 10) return r.release_date.startsWith(startDate);
    return Math.abs(Date.parse(r.release_date) - Date.parse(startDate)) <= SAME_RELEASE_DAYS * DAY_MS;
  });
  return new Set(hits.map(h => h.id)).size === 1 ? hits[0].id : undefined;
}
