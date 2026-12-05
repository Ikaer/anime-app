/**
 * `catalog/anilist_airing.json` — per-episode air times for the titles on the
 * owner's list that can still have something new to watch. The arithmetic is
 * the client-safe `@/lib/domain/airing`; this module only fetches and stores.
 *
 * **One query shape: the ROOT `Page.airingSchedules` connection**, filtered by
 * `mediaId_in` and an `airingAt` window, sorted by time — not `Media.airingSchedule`
 * nested in `Page.media`. The root connection pages over EPISODES across every
 * title at once, so the request count follows how much airs in the window, not
 * how many titles are asked about (a finished show costs nothing), and it
 * carries no nested-connection complexity. Live-verified 2026-12-05.
 *
 * **Scope: `watching` / `plan_to_watch` / `on_hold`** — the statuses where a new
 * episode is news. Not `completed` or `dropped` (nothing to queue), not the
 * catalog (the calendar is about the owner's list). Keyed on the AniList id
 * alone (E8): a title AniList does not know is skipped, not bridged.
 *
 * In `catalog/`: rebuildable. AniList keeps past schedules (One Piece's runs back
 * a thousand episodes), so deleting the file and refreshing with a wide window
 * restores it.
 *
 * Off the seven-slice join, like the cast slice: one route reads it, and a write
 * here changes no assembled row, so it does not invalidate the row cache.
 *
 * Server-only.
 */
import { dataFile, readJsonFile, writeJsonFile } from '@/lib/store/jsonStore';
import { getAnimeForDisplay } from '@/lib/store';
import { toNum } from '@/lib/store/registry';
import { getEffectiveStatus } from '@/lib/domain/animeUtils';
import { mergeAiringWindow, type AiringEntry, type AiringEpisode, type AiringStore } from '@/lib/domain/airing';
import { anilistQuery } from './client';
import type { AnimeRecord } from '@/models/anime';

const AIRING_FILE = dataFile('catalog/anilist_airing.json');

/** Statuses whose titles are refreshed. */
export const AIRING_STATUSES: ReadonlySet<string> = new Set(['watching', 'plan_to_watch', 'on_hold']);

/** How far back a refresh reaches — wide enough to cover a missed week of ticks. */
const WINDOW_BACK_DAYS = 60;
/** How far ahead — next season's premieres are announced about that early. */
const WINDOW_AHEAD_DAYS = 120;
/** Ids per query. A GraphQL list argument, kept modest. */
const IDS_PER_QUERY = 150;
/** AniList's hard cap on `perPage`. */
const PER_PAGE = 50;
/** Guard against a runaway loop; ~2,000 episodes per id chunk. */
const MAX_PAGES = 40;

const AIRING_QUERY = `
query ($ids: [Int], $from: Int, $to: Int, $page: Int) {
  Page(page: $page, perPage: ${PER_PAGE}) {
    pageInfo { hasNextPage }
    airingSchedules(mediaId_in: $ids, airingAt_greater: $from, airingAt_lesser: $to, sort: TIME) {
      mediaId
      episode
      airingAt
    }
  }
}`;

interface AiringQueryResult {
  Page?: {
    pageInfo?: { hasNextPage?: boolean };
    airingSchedules?: Array<{ mediaId: number; episode: number; airingAt: number }>;
  };
}

export function getAiringStore(): AiringStore {
  return readJsonFile<AiringStore>(AIRING_FILE, {});
}

/** AniList's own resolved id first, then the crosswalk's (which may be SIMKL's mirror). */
export function anilistIdOf(anime: AnimeRecord): number | undefined {
  return anime.sources.anilist?.anilist_id ?? toNum(anime.crosswalk.anilist);
}

/** A full schedule older than this is re-asked for a show still airing. */
const FULL_STALE_MS = 24 * 3600 * 1000;

/**
 * The WHOLE schedule of one title (no window), for the detail page's episode
 * strip — "last episode aired on …" on a finished show the cron never covers.
 * Asked once per title, again only while it airs and the copy is a day old.
 * Same root query as the refresh, its window opened to every instant. Returns
 * the stored entry; a failure leaves the store alone (the strip renders
 * without dates).
 */
export async function ensureFullSchedule(anime: AnimeRecord, now = Date.now()): Promise<AiringEntry | undefined> {
  const store = getAiringStore();
  const prior = store[anime.id];
  const airing = anime.catalog.airingStatus !== 'finished_airing';
  if (prior?.fullAt && (!airing || now - prior.fullAt < FULL_STALE_MS)) return prior;
  const anilistId = anilistIdOf(anime);
  if (!anilistId) return prior;
  const fresh: AiringEpisode[] = [];
  try {
    for (let page = 1; page <= MAX_PAGES; page++) {
      const data = await anilistQuery<AiringQueryResult>(AIRING_QUERY, {
        ids: [anilistId], from: 0, to: 2147483647, page,
      });
      for (const s of data?.Page?.airingSchedules ?? []) fresh.push({ episode: s.episode, airingAt: s.airingAt });
      if (!data?.Page?.pageInfo?.hasNextPage) break;
    }
  } catch (error) {
    console.warn(`[airing] full schedule failed for ${anime.id}:`, error);
    return prior;
  }
  const entry: AiringEntry = {
    anilistId,
    episodes: mergeAiringWindow(prior?.episodes, fresh, { from: -1, to: 2147483647 }),
    fetchedAt: prior?.fetchedAt ?? now,
    fullAt: now,
  };
  // Re-read: the cron may have written while AniList answered.
  writeJsonFile(AIRING_FILE, { ...getAiringStore(), [anime.id]: entry });
  return entry;
}

export interface AiringRefreshResult {
  ok: boolean;
  alreadyRunning?: boolean;
  error?: string;
  /** Titles asked about. */
  titles: number;
  /** In-scope titles skipped for having no AniList id. */
  noAnilistId: number;
  /** Titles that came back with at least one episode in the window. */
  withSchedule: number;
  requests: number;
}

let running = false;

export function isAiringRefreshRunning(): boolean {
  return running;
}

/**
 * Refresh every in-scope title. Persists once at the end: the run is a handful
 * of requests (measured on the live store in the cron step's detail), so there
 * is nothing worth resuming.
 *
 * A title asked about and returned with NOTHING in the window still has its
 * window cleared — that is how a cancelled episode leaves (see
 * `mergeAiringWindow`) — and its `fetchedAt` moves, so "checked, nothing airs"
 * is distinguishable from "never checked".
 */
export async function refreshAiringSchedules(now = Date.now()): Promise<AiringRefreshResult> {
  if (running) return { ok: true, alreadyRunning: true, titles: 0, noAnilistId: 0, withSchedule: 0, requests: 0 };
  running = true;
  try {
    const byAnilist = new Map<number, string>();
    let noAnilistId = 0;
    for (const anime of getAnimeForDisplay()) {
      const status = getEffectiveStatus(anime);
      if (!status || !AIRING_STATUSES.has(status)) continue;
      const anilistId = anilistIdOf(anime);
      if (!anilistId) { noAnilistId++; continue; }
      byAnilist.set(anilistId, anime.id);
    }

    const nowSec = Math.floor(now / 1000);
    const window = { from: nowSec - WINDOW_BACK_DAYS * 86400, to: nowSec + WINDOW_AHEAD_DAYS * 86400 };
    const fetched = new Map<number, AiringEpisode[]>();
    const ids = [...byAnilist.keys()];
    let requests = 0;

    for (let i = 0; i < ids.length; i += IDS_PER_QUERY) {
      const chunk = ids.slice(i, i + IDS_PER_QUERY);
      for (let page = 1; page <= MAX_PAGES; page++) {
        const data = await anilistQuery<AiringQueryResult>(AIRING_QUERY, {
          ids: chunk, from: window.from, to: window.to, page,
        });
        requests++;
        for (const s of data?.Page?.airingSchedules ?? []) {
          const list = fetched.get(s.mediaId) ?? [];
          list.push({ episode: s.episode, airingAt: s.airingAt });
          fetched.set(s.mediaId, list);
        }
        if (!data?.Page?.pageInfo?.hasNextPage) break;
      }
    }

    const store = getAiringStore();
    const next: AiringStore = { ...store };
    for (const [anilistId, canonicalId] of byAnilist) {
      const fresh = fetched.get(anilistId) ?? [];
      const prior = store[canonicalId];
      // Never asked before and nothing airs: no entry, so the file stays the
      // size of what actually has a schedule.
      if (!prior && fresh.length === 0) continue;
      next[canonicalId] = {
        ...prior,
        anilistId,
        episodes: mergeAiringWindow(prior?.episodes, fresh, window),
        fetchedAt: now,
      };
    }
    writeJsonFile(AIRING_FILE, next);

    return { ok: true, titles: byAnilist.size, noAnilistId, withSchedule: fetched.size, requests };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : 'Unknown error',
      titles: 0, noAnilistId: 0, withSchedule: 0, requests: 0,
    };
  } finally {
    running = false;
  }
}
