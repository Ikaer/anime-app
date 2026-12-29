/**
 * Home-release dates of the films the watch queue may offer, from TMDB into
 * `catalog/tmdb_films.json`. The rules are `domain/filmReleases.ts`'s; which
 * films to ask about is `filmsToCheck` in `domain/watchQueue.ts`.
 *
 * The TMDB id comes from anime-lists, then from a strict title + date search
 * (about 4 recent films in 10 are missing from anime-lists). One or two requests
 * a film, a dozen films: run nightly by the cron and by the « À regarder »
 * page's refresh button. Needs `tmdbToken`; without it nothing is fetched and a
 * recent film simply waits with no date.
 *
 * Server-only.
 */
import { getTmdbToken } from '@/lib/config/settings';
import { dataFile, readJsonFile, writeJsonFile } from '@/lib/store/jsonStore';
import { getAnimeForDisplay } from '@/lib/store';
import {
  matchTmdbFilm, reduceTmdbMovie, type FilmReleaseStore, type TmdbMoviePayload, type TmdbSearchRow,
} from '@/lib/domain/filmReleases';
import { filmsToCheck } from '@/lib/domain/watchQueue';
import { buildRelationIndex } from '@/lib/domain/relations';
import { getMappingIndex } from '@/lib/providers/plex/mapping';
import { getWatchLog } from '@/lib/user/watchLog';
import type { AnimeRecord } from '@/models/anime';

const FILMS_FILE = dataFile('catalog/tmdb_films.json');
const TIMEOUT_MS = 15000;

export function getFilmReleases(): FilmReleaseStore {
  return readJsonFile<FilmReleaseStore>(FILMS_FILE, {});
}

async function tmdb<T>(token: string, path: string): Promise<T> {
  const res = await fetch(`https://api.themoviedb.org/3${path}`, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`TMDB HTTP ${res.status}`);
  return (await res.json()) as T;
}

/** AniList / MAL id → TMDB film id, for the entries that name exactly one film. */
async function mappedFilms(): Promise<(anime: AnimeRecord) => number | undefined> {
  const { index } = await getMappingIndex();
  const byAnilist = new Map<number, number>();
  const byMal = new Map<number, number>();
  for (const e of new Set(index.tmdbMovie.values())) {
    if (e.tmdbMovies?.length !== 1) continue;
    if (e.anilist) byAnilist.set(e.anilist, e.tmdbMovies[0]);
    if (e.mal) byMal.set(e.mal, e.tmdbMovies[0]);
  }
  return anime => byAnilist.get(Number(anime.crosswalk.anilist)) ?? byMal.get(Number(anime.crosswalk.mal));
}

async function searchFilm(token: string, anime: AnimeRecord): Promise<number | undefined> {
  const { title, alternativeTitles, startDate } = anime.catalog;
  if (!startDate) return undefined;
  const titles = [alternativeTitles?.ja, title, alternativeTitles?.en].filter((t): t is string => !!t);
  for (const query of new Set(titles)) {
    const found = await tmdb<{ results?: TmdbSearchRow[] }>(token, `/search/movie?query=${encodeURIComponent(query)}`);
    const id = matchTmdbFilm(titles, startDate, found.results ?? []);
    if (id) return id;
  }
  return undefined;
}

export interface FilmRefreshResult {
  ok: boolean;
  skipped?: 'noToken' | 'running';
  error?: string;
  films: number;
  /** Films TMDB does not have, or not recognisably. */
  notFound: number;
  failed: number;
}

let running = false;

/** ⚠️ A film whose request fails keeps its stored entry: losing `platformsSince` would re-date it. */
export async function refreshFilmReleases(now = Date.now()): Promise<FilmRefreshResult> {
  const none = { films: 0, notFound: 0, failed: 0 };
  const token = getTmdbToken();
  if (!token) return { ok: true, skipped: 'noToken', ...none };
  if (running) return { ok: true, skipped: 'running', ...none };
  running = true;
  try {
    const records = getAnimeForDisplay();
    const films = filmsToCheck(records, getWatchLog(), now, buildRelationIndex(records));
    if (films.length === 0) return { ok: true, ...none };
    // anime-lists down is not fatal: the search still finds most films.
    const mapped = await mappedFilms().catch(() => () => undefined);
    const store = getFilmReleases();
    const fresh: FilmReleaseStore = {};
    let notFound = 0;
    let failed = 0;
    let error: string | undefined;
    for (const film of films) {
      try {
        const id = mapped(film) ?? store[film.id]?.tmdb ?? (await searchFilm(token, film));
        if (!id) {
          notFound++;
          fresh[film.id] = { checkedAt: now };
          continue;
        }
        const movie = await tmdb<TmdbMoviePayload>(token, `/movie/${id}?append_to_response=release_dates,watch/providers`);
        fresh[film.id] = reduceTmdbMovie(id, movie, store[film.id], now);
      } catch (e) {
        failed++;
        error = e instanceof Error ? e.message : String(e);
      }
    }
    writeJsonFile(FILMS_FILE, { ...store, ...fresh });
    return { ok: failed === 0, ...(error ? { error } : {}), films: films.length, notFound, failed };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e), ...none };
  } finally {
    running = false;
  }
}
