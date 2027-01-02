/**
 * What TMDB says a film IS — its IMDb id, and whether it is Japanese animation —
 * for the TMDB movie ids anime-lists does not have. The IMDb id is the second
 * way into anime-lists (`resolveMovie`); the flag is what tells a missed anime
 * film, worth logging, from a Marvel one.
 *
 * Cached in `cache/tmdb_film_ids.json` (rebuildable), since tv-show-app asks
 * about the same few hundred films on every page. Never throws: no token, or
 * TMDB down, leaves a film out of the answer, and it is asked again next time.
 *
 * Server-only.
 */
import { getTmdbToken } from '@/lib/config/settings';
import { dataFile, readJsonFile, writeJsonFile } from '@/lib/store/jsonStore';

const FILE = dataFile('cache/tmdb_film_ids.json');
const TIMEOUT_MS = 10000;
const CONCURRENCY = 8;
/** A film with no IMDb id yet may gain one; an id, once there, stays. */
const RECHECK_MS = 30 * 24 * 3600 * 1000;
const ANIMATION_GENRE = 16;

export interface TmdbFilmIds {
  imdb?: string;
  japaneseAnimation: boolean;
  /** Unix ms. */
  checkedAt: number;
}

interface MoviePayload {
  imdb_id?: string | null;
  original_language?: string;
  genres?: { id: number }[];
}

const inflight = new Map<number, Promise<void>>();

const readCache = () => readJsonFile<Record<string, TmdbFilmIds>>(FILE, {});

async function fetchFilm(token: string, id: number): Promise<TmdbFilmIds> {
  const res = await fetch(`https://api.themoviedb.org/3/movie/${id}`, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (res.status === 404) return { japaneseAnimation: false, checkedAt: Date.now() };
  if (!res.ok) throw new Error(`TMDB HTTP ${res.status}`);
  const movie = (await res.json()) as MoviePayload;
  return {
    ...(movie.imdb_id ? { imdb: movie.imdb_id } : {}),
    japaneseAnimation: movie.original_language === 'ja' && (movie.genres ?? []).some(g => g.id === ANIMATION_GENRE),
    checkedAt: Date.now(),
  };
}

async function fetchAll(token: string, ids: readonly number[]): Promise<void> {
  const queue = [...ids];
  const fresh: Record<string, TmdbFilmIds> = {};
  let error: unknown;
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, async () => {
    for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
      try {
        fresh[id] = await fetchFilm(token, id);
      } catch (e) {
        error = e;
      }
    }
  }));
  if (error) console.warn(`[tmdb-film-ids] ${error instanceof Error ? error.message : error}`);
  if (Object.keys(fresh).length) writeJsonFile(FILE, { ...readCache(), ...fresh });
}

/** `waitMs` bounds the wait, not the work: what is late is cached for the next call. */
export async function lookupTmdbFilms(ids: readonly number[], waitMs = TIMEOUT_MS): Promise<Map<number, TmdbFilmIds>> {
  const cached = readCache();
  const now = Date.now();
  const missing = ids.filter(id => {
    const film = cached[id];
    return !film || (!film.imdb && now - film.checkedAt > RECHECK_MS);
  });
  const token = getTmdbToken();
  if (missing.length && token) {
    const asked = missing.filter(id => !inflight.has(id));
    if (asked.length) {
      const run = fetchAll(token, asked)
        .catch(e => console.warn(`[tmdb-film-ids] ${e instanceof Error ? e.message : e}`))
        .finally(() => { for (const id of asked) inflight.delete(id); });
      for (const id of asked) inflight.set(id, run);
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      Promise.all(missing.map(id => inflight.get(id))),
      new Promise(resolve => { timer = setTimeout(resolve, waitMs); }),
    ]);
    clearTimeout(timer);
  }
  const store = readCache();
  return new Map(ids.flatMap(id => (store[id] ? [[id, store[id]] as const] : [])));
}
