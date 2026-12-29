/**
 * The watch queue — "what is out that I have not watched, what airs next, what
 * did I last watch". The question SIMKL's dashboard answers, computed off the
 * local record + the airing slice + the episode log. Pure and client-safe; the
 * route projects titles and posters.
 *
 * Scope is the owner's list, never the catalog: `watching` is the queue,
 * `plan_to_watch` enters it only on a PREMIERE (a backlog title from 2019 is not
 * news), `on_hold` only shows in the calendar.
 *
 * ⚠️ A FILM follows none of the schedule rules: its "episode 1" is a Japanese
 * cinema showing. It enters on its home release (`domain/filmReleases.ts`), sits
 * in `waitingFilms` until then, and never appears in the calendar.
 */
import type { AnimeRecord } from '@/models/anime';
import { getEffectiveProgress, getEffectiveStatus, getLastWatchedAt } from './animeUtils';
import { airedState, type AiringEpisode, type AiringStore } from './airing';
import { lastWatchEvent, type WatchLog } from './watchLog';
import { filmState, isOldFilm, nextHomeRelease, type FilmReleaseStore, type HomeRelease } from './filmReleases';
import { resolveRelations, type RelationIndex } from './relations';

/** A plan-to-watch title whose episode 1 aired this recently is a premiere. */
export const PREMIERE_DAYS = 21;
/** How far ahead the calendar looks. */
export const UPCOMING_DAYS = 45;
export const RECENT_LIMIT = 20;
/** A title completed this recently offers its direct sequel. */
export const SEQUEL_DAYS = 30;
/** Never a season to start: promo videos, commercials, music videos. */
const NOT_A_SEQUEL = new Set(['pv', 'cm', 'music']);

const UPCOMING_STATUSES: ReadonlySet<string> = new Set(['watching', 'plan_to_watch', 'on_hold']);

export interface QueueItem {
  id: string;
  status: string;
  progress: number;
  /** Episodes out — `null` when unknown (airing, no schedule). */
  aired: number | null;
  /** `aired - progress`, or `null` when `aired` is. */
  behind: number | null;
  numEpisodes?: number;
  /** Unix seconds of the newest aired episode. */
  lastAiredAt?: number;
  next?: AiringEpisode;
  /** ISO instant of the last viewing, from the episode log or SIMKL. */
  lastWatchedAt?: string;
  /** A `plan_to_watch` title that just started airing. */
  premiere?: boolean;
  /** Set on a film: how it became watchable at home. */
  film?: { platforms?: string[]; release?: HomeRelease };
}

/** A plan-to-watch film that cannot be watched at home yet. */
export interface WaitingFilm {
  id: string;
  /** The next announced digital / physical release. */
  home?: HomeRelease;
  /** French cinema date, `YYYY-MM-DD`, past or future. */
  cinemaFr?: string;
  /** The catalog's own date (Japan), at whatever precision it has. */
  startDate?: string;
}

export interface UpcomingItem {
  id: string;
  status: string;
  episode: number;
  /** Unix seconds. */
  airingAt: number;
}

export interface RecentItem {
  id: string;
  /** ISO instant. */
  at: string;
  /** Known only from the episode log; SIMKL's clock has no episode. */
  episode?: number;
  source: 'log' | 'simkl';
}

/**
 * « Suites à commencer »: the direct sequel of a title completed recently, out
 * and not started. What SIMKL does by flipping the sequel to "watching" — here
 * DERIVED, never written, so MAL and AniList never hold a "watching at 0" for
 * a show nobody started, and an unwanted sequel leaves on its own after
 * `SEQUEL_DAYS`.
 */
export interface SequelItem {
  /** The sequel. */
  id: string;
  /** `plan_to_watch` or absent. */
  status?: string;
  aired: number | null;
  numEpisodes?: number;
  /** The completed title it follows. */
  afterId: string;
  /** ISO instant that title was last watched. */
  afterAt: string;
}

export interface WatchQueue {
  /** Something out to watch, newest release first. */
  toWatch: QueueItem[];
  /** `watching` titles whose aired count is unknown — said, not hidden. */
  unknown: QueueItem[];
  /** `watching` titles fully caught up. Counted, not listed, by most callers. */
  caughtUp: QueueItem[];
  upcoming: UpcomingItem[];
  recentlyWatched: RecentItem[];
  /** Empty unless the caller passed a relation index. */
  sequels: SequelItem[];
  /** Soonest known home release first, then French cinema, then Japan. */
  waitingFilms: WaitingFilm[];
}

const isFilm = (anime: AnimeRecord) => anime.catalog.mediaType === 'movie';

/**
 * The last viewing of a title: the episode log's when there is one, SIMKL's
 * `watched_at` otherwise — whichever is LATER, since during the transition both
 * clocks run and either may have seen the newest episode.
 */
function lastViewing(anime: AnimeRecord, log: WatchLog): RecentItem | undefined {
  const event = lastWatchEvent(log, anime.id);
  const simkl = getLastWatchedAt(anime);
  if (event && (!simkl || Date.parse(event.at) >= Date.parse(simkl))) {
    return { id: anime.id, at: event.at, episode: event.episode, source: 'log' };
  }
  return simkl ? { id: anime.id, at: simkl, source: 'simkl' } : undefined;
}

const byNewer = (a?: number | string, b?: number | string) => {
  const ta = typeof a === 'string' ? Date.parse(a) : a ?? -Infinity;
  const tb = typeof b === 'string' ? Date.parse(b) : b ?? -Infinity;
  return tb - ta;
};

/**
 * The direct sequels of a recently completed title that nobody has started.
 * ⚠️ SEQUEL only — a side story or a recap is not "the next season" — and a
 * sequel already watching, dropped or completed is the owner's decision already.
 */
function unstartedSequels(
  anime: AnimeRecord,
  viewing: RecentItem | undefined,
  log: WatchLog,
  now: number,
  relations: RelationIndex
): AnimeRecord[] {
  if (getEffectiveStatus(anime) !== 'completed' || !viewing) return [];
  if (now - Date.parse(viewing.at) > SEQUEL_DAYS * 86400000) return [];
  return resolveRelations(anime, relations)
    .filter(rel => rel.relationType === 'sequel')
    .map(rel => rel.record)
    .filter(next => {
      const status = getEffectiveStatus(next);
      if (next.hidden || NOT_A_SEQUEL.has(next.catalog.mediaType ?? '')) return false;
      if (status && status !== 'plan_to_watch') return false;
      return (getEffectiveProgress(next) ?? 0) === 0 && (log[next.id]?.length ?? 0) === 0;
    });
}

/** The films whose home release this queue depends on — what TMDB is asked about. */
export function filmsToCheck(
  records: readonly AnimeRecord[],
  log: WatchLog,
  now: number,
  relations: RelationIndex
): AnimeRecord[] {
  const films = new Map<string, AnimeRecord>();
  const add = (a: AnimeRecord) => {
    if (isFilm(a) && !isOldFilm(a.catalog.startDate, now)) films.set(a.id, a);
  };
  for (const anime of records) {
    if (anime.hidden) continue;
    if (getEffectiveStatus(anime) === 'plan_to_watch') add(anime);
    unstartedSequels(anime, lastViewing(anime, log), log, now, relations).forEach(add);
  }
  return [...films.values()];
}

export function buildWatchQueue(
  records: readonly AnimeRecord[],
  airing: AiringStore,
  log: WatchLog,
  now = Date.now(),
  relations?: RelationIndex,
  films: FilmReleaseStore = {}
): WatchQueue {
  const nowSec = Math.floor(now / 1000);
  const queue: WatchQueue = { toWatch: [], unknown: [], caughtUp: [], upcoming: [], recentlyWatched: [], sequels: [], waitingFilms: [] };
  const sequels = new Map<string, SequelItem>();

  for (const anime of records) {
    if (anime.hidden) continue;
    const status = getEffectiveStatus(anime);
    const viewing = lastViewing(anime, log);
    if (viewing) queue.recentlyWatched.push(viewing);

    if (relations && viewing) {
      for (const next of unstartedSequels(anime, viewing, log, now, relations)) {
        const aired = airedState(next.catalog, airing[next.id]?.episodes, nowSec).aired;
        // ⚠️ Out, not merely announced: an unaired sequel belongs to the calendar,
        // and a film still only in cinemas is not out.
        if (aired === 0) continue;
        if (isFilm(next) && !filmState(next.catalog.startDate, films[next.id], now).atHome) continue;
        const prior = sequels.get(next.id);
        if (prior && Date.parse(prior.afterAt) >= Date.parse(viewing.at)) continue;
        const nextStatus = getEffectiveStatus(next);
        sequels.set(next.id, {
          id: next.id,
          ...(nextStatus ? { status: nextStatus } : {}),
          aired,
          ...(next.catalog.numEpisodes ? { numEpisodes: next.catalog.numEpisodes } : {}),
          afterId: anime.id,
          afterAt: viewing.at,
        });
      }
    }
    if (!status || !UPCOMING_STATUSES.has(status)) continue;

    const episodes = airing[anime.id]?.episodes;
    const state = airedState(anime.catalog, episodes, nowSec);

    if (!isFilm(anime) && state.next && state.next.airingAt - nowSec <= UPCOMING_DAYS * 86400) {
      queue.upcoming.push({ id: anime.id, status, episode: state.next.episode, airingAt: state.next.airingAt });
    }

    // ⚠️ The log counts too: while SIMKL is connected it stays first in
    // personal precedence and takes no progress write, so an episode ticked in
    // the app (or seen by Plex) would leave the effective progress behind — and
    // the queue's « Vu l'ép. N » button would offer the same N forever.
    const logged = (log[anime.id] ?? []).reduce((m, e) => Math.max(m, e.episode), 0);
    const progress = Math.max(getEffectiveProgress(anime) ?? 0, logged);
    const item: QueueItem = {
      id: anime.id,
      status,
      progress,
      aired: state.aired,
      behind: state.aired === null ? null : Math.max(0, state.aired - progress),
      ...(anime.catalog.numEpisodes ? { numEpisodes: anime.catalog.numEpisodes } : {}),
      ...(state.lastAiredAt ? { lastAiredAt: state.lastAiredAt } : {}),
      ...(state.next ? { next: state.next } : {}),
      ...(viewing ? { lastWatchedAt: viewing.at } : {}),
    };

    if (status === 'watching') {
      if (item.behind === null) queue.unknown.push(item);
      else if (item.behind > 0) queue.toWatch.push(item);
      else queue.caughtUp.push(item);
    } else if (status === 'plan_to_watch' && progress === 0 && isFilm(anime)) {
      const entry = films[anime.id];
      const { atHome, since, release } = filmState(anime.catalog.startDate, entry, now);
      if (!atHome) {
        const home = nextHomeRelease(entry, now);
        queue.waitingFilms.push({
          id: anime.id,
          ...(home ? { home } : {}),
          ...(entry?.cinemaFr ? { cinemaFr: entry.cinemaFr } : {}),
          ...(anime.catalog.startDate ? { startDate: anime.catalog.startDate } : {}),
        });
      } else if (since !== undefined && now - since <= PREMIERE_DAYS * 86400000) {
        queue.toWatch.push({
          ...item,
          aired: 1,
          behind: 1,
          lastAiredAt: Math.floor(since / 1000),
          premiere: true,
          film: { ...(entry?.platforms ? { platforms: entry.platforms } : {}), ...(release ? { release } : {}) },
        });
      }
    } else if (status === 'plan_to_watch' && progress === 0) {
      // ⚠️ A premiere is decided off the SCHEDULE's episode 1, never off the
      // catalog's start date: MAL's `startDate` is month-precise on much of the
      // list, and a backlog title must not re-enter the queue every time it is
      // refreshed. Only a captured episode 1 inside the window counts.
      const ep1 = episodes?.find(e => e.episode === 1);
      if (ep1 && ep1.airingAt <= nowSec && nowSec - ep1.airingAt <= PREMIERE_DAYS * 86400) {
        queue.toWatch.push({ ...item, premiere: true });
      }
    }
  }

  // A plan-to-watch sequel that is premiering is already in `toWatch`.
  const inQueue = new Set(queue.toWatch.map(i => i.id));
  queue.sequels = [...sequels.values()].filter(i => !inQueue.has(i.id)).sort((a, b) => byNewer(a.afterAt, b.afterAt));
  // A bare year sorts after the dated ones of that year; nothing known goes last.
  const waitKey = (f: WaitingFilm) => (f.home ? `0${f.home.date}` : f.cinemaFr ? `1${f.cinemaFr}` : `2${(f.startDate ?? '').padEnd(10, '~')}`);
  queue.waitingFilms.sort((a, b) => (waitKey(a) < waitKey(b) ? -1 : 1));
  queue.toWatch.sort((a, b) => byNewer(a.lastAiredAt, b.lastAiredAt) || byNewer(a.lastWatchedAt, b.lastWatchedAt));
  queue.unknown.sort((a, b) => byNewer(a.lastWatchedAt, b.lastWatchedAt));
  queue.caughtUp.sort((a, b) => byNewer(a.lastWatchedAt, b.lastWatchedAt));
  queue.upcoming.sort((a, b) => a.airingAt - b.airingAt);
  queue.recentlyWatched.sort((a, b) => byNewer(a.at, b.at));
  queue.recentlyWatched = queue.recentlyWatched.slice(0, RECENT_LIMIT);
  return queue;
}
