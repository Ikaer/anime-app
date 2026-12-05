/**
 * GET /api/anime/activity — what you have actually been watching, newest first.
 *
 * **Two clocks since the watch queue landed.** The episode log
 * (`user/watch_log.json`, written by Plex, the browser extension and the app)
 * gives one row per EPISODE; SIMKL's `watched_at` gives one date per title and
 * is the only history before the log was wired. `buildActivityEvents` merges
 * them (a SIMKL date a logged viewing already covers is dropped). The rest of
 * this comment is why SIMKL was the only clock before that, and still is for
 * everything older.
 *
 * The SIMKL clock is `personal/simkl.json`'s `watched_at` (SIMKL's `last_watched`),
 * and it is the ONLY usable one in the store — the same finding the reco
 * backtest harness rests on, re-measured when this page was built:
 *
 * | source  | date field   | live store            |
 * |---------|--------------|-----------------------|
 * | simkl   | `watched_at` | 650 / 691 entries     |
 * | mal     | `updated_at` | 712, but 114 distinct days and 183 on one |
 * | anilist | —            | 0 entries carry a date |
 * | local   | `updated_at` | an edit mtime, not a watch date |
 *
 * MAL's is a bulk-sync artefact, not a history; AniList's import carries no
 * date at all; and `LocalPersonalEntry.updated_at` records when the row was
 * *edited*, which is a different question. So this endpoint is deliberately
 * SIMKL-only, and says so via `available` rather than rendering an empty page
 * that looks broken — same "declare the degraded mode" posture as
 * `RecoRefreshSources` (B4).
 *
 * ⚠️ **`watched_at` advances per EPISODE, not per completion.** Measured: the
 * most recent entries are `watching` at partial progress. That is what makes
 * this a feed rather than a completion log — and it is also the ceiling, since
 * SIMKL gives exactly ONE timestamp per title. This can say "you last watched
 * Slime S4 on the 21st at 19/24"; it can never say which day episode 18 was.
 * A real per-episode log would need SIMKL's activity endpoint captured on every
 * sync, which is a different project.
 *
 * No separate slice read: the SIMKL entry is already on the joined record as
 * `sources.simkl`, so this rides `getAnimeForDisplay()`'s cache like every
 * other reader.
 */
import { NextApiRequest, NextApiResponse } from 'next';
import { getAnimeForDisplay } from '@/lib/store';
import {
  posterUrl,
  applyNarrowingFilters,
  getEffectiveScore,
  getEffectiveStatus,
  getLastWatchedAt,
  getPrimaryTitle,
} from '@/lib/domain/animeUtils';
import { getTitleLanguage } from '@/lib/config/settings';
import { getFranchiseIndex } from '@/lib/domain/franchise';
import { buildActivityEvents, type ActivityEvent, type ActivitySource } from '@/lib/domain/activityFeed';
import { getWatchLog } from '@/lib/user/watchLog';
import type { AnimeRecord } from '@/models/anime';
import type { TitleLanguage } from '@/lib/url/viewDefaults';
import { parseNarrowingQuery, parseUrlList, parseUrlNumber } from '@/lib/url/narrowingParams';

/** Everything one feed row needs, and nothing else. */
export interface ActivityEntry {
  id: string;
  title: string;
  picture?: string;
  /** ISO instant of the viewing. Grouped into days by the CLIENT. */
  watchedAt: string;
  /** Which clock: the episode log's reporter, or SIMKL's one date per title. */
  source: ActivitySource;
  /** The episode watched — episode-log rows only; a SIMKL row has `progress`. */
  episode?: number;
  /** Effective personal status at read time — today's, not the status then. */
  status?: string;
  score?: number;
  /** SIMKL's own progress pair; `total` is SIMKL's count, which can differ from MAL's. */
  progress?: number;
  totalEpisodes?: number;
  mean?: number;
  year?: number;
  /**
   * `group=franchise` only: how many OTHER entries of this title's franchise are
   * in the feed too, collapsed under this — their most recently watched — one.
   */
  alsoWatched?: number;
  mediaType?: string;
}

export interface ActivityResponse {
  entries: ActivityEntry[];
  /** Rows matching the filters, before paging. */
  total: number;
  page: number;
  totalPages: number;
  /**
   * Titles that have a personal status but NO watch date, after the same
   * filters. Reported so the feed's count never silently implies these do not
   * exist — on the live store they are the 33 `plan_to_watch` entries (nothing
   * watched, correctly dateless) plus a handful of `dropped` ones.
   */
  undated: number;
  /**
   * False when nothing in the store supplies a watch clock at all — no SIMKL
   * date and an empty episode log. Distinguishes "no history yet" from "this install cannot
   * have a history", which the page renders differently.
   */
  available: boolean;
}

const PAGE_SIZE = 60;

function toEntry(a: AnimeRecord, ev: ActivityEvent, titleLang: TitleLanguage): ActivityEntry {
  const simkl = a.sources.simkl;
  return {
    id: a.id,
    title: getPrimaryTitle(a, titleLang),
    picture: posterUrl(a.catalog),
    watchedAt: ev.at,
    source: ev.source,
    ...(ev.episode !== undefined ? { episode: ev.episode } : {}),
    status: getEffectiveStatus(a),
    score: getEffectiveScore(a) ?? undefined,
    // SIMKL's progress describes ITS date; a log row says its own episode instead.
    progress: ev.source === 'simkl' ? simkl?.num_episodes_watched ?? undefined : undefined,
    totalEpisodes: ev.source === 'simkl' ? simkl?.total_episodes ?? a.catalog.numEpisodes : a.catalog.numEpisodes,
    mean: a.catalog.mean,
    year: a.catalog.startSeason?.year,
    mediaType: a.catalog.mediaType,
  };
}

export default function handler(req: NextApiRequest, res: NextApiResponse) {
  try {
    const q = req.query;
    const str = (v: string | string[] | undefined): string =>
      (typeof v === 'string' ? v : '').trim();

    const all = getAnimeForDisplay();

    // Scope is the personal list, not the catalog: a row exists only where the
    // user has a status. Hidden titles stay hidden here as everywhere.
    const statused = all.filter(a => !a.hidden && getEffectiveStatus(a));

    const wantedStatuses = parseUrlList(q.status);
    const byStatus = wantedStatuses.length > 0
      ? statused.filter(a => wantedStatuses.includes(getEffectiveStatus(a) || ''))
      : statused;

    // The same shared narrowing implementation every other surface uses, so
    // there is one filter behaviour rather than a second one that drifts.
    const filtered = applyNarrowingFilters(byStatus, parseNarrowingQuery(q));

    const log = getWatchLog();
    const byId = new Map(filtered.map(a => [a.id, a]));
    const events = buildActivityEvents(filtered.map(a => ({ id: a.id, simklAt: getLastWatchedAt(a) })), log);
    const dated = events.map(ev => ({ record: byId.get(ev.id)!, ev }));
    const seen = new Set(events.map(e => e.id));
    const undated = filtered.filter(a => !seen.has(a.id)).length;

    // `available` asks whether the STORE has a clock, so it is measured before
    // the filters — otherwise a narrow filter would misreport an install as
    // having no watch history at all.
    const available = Object.keys(log).length > 0 || all.some(a => !!getLastWatchedAt(a));

    // « Par franchise »: one row per franchise, the entry watched most recently
    // standing for it — SIMKL's "show, latest season" list. Collapsed HERE, not
    // in the browser, because the feed is paged: a franchise's older seasons sit
    // on later pages, and only the server sees them all. `total` then counts
    // franchises, which is what the pager is paging over.
    // Counts OTHER TITLES, not other rows: with the episode log a title has a
    // row per episode, and "+12" for one season binged would read as 12 shows.
    const others = new Map<string, Set<string>>();
    let rows = dated;
    if (str(q.group) === 'franchise') {
      const index = getFranchiseIndex(all);
      const leadOf = new Map<string, string>();
      rows = [];
      for (const d of dated) {
        const key = index.get(d.record.id)?.[0].id ?? d.record.id;
        const lead = leadOf.get(key);
        if (lead) {
          if (d.record.id !== lead) others.set(lead, (others.get(lead) ?? new Set()).add(d.record.id));
          continue;
        }
        leadOf.set(key, d.record.id);
        rows.push(d);
      }
    }

    const total = rows.length;
    const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    const page = Math.min(Math.max(0, Math.floor(parseUrlNumber(q.page) ?? 0)), totalPages - 1);
    const slice = rows.slice(page * PAGE_SIZE, page * PAGE_SIZE + PAGE_SIZE);

    const titleLang = getTitleLanguage();
    const body: ActivityResponse = {
      entries: slice.map(d => {
        const entry = toEntry(d.record, d.ev, titleLang);
        const n = others.get(d.record.id)?.size;
        return n ? { ...entry, alsoWatched: n } : entry;
      }),
      total,
      page,
      totalPages,
      undated,
      available,
    };
    res.status(200).json(body);
  } catch (error) {
    console.error('Activity feed error:', error);
    res.status(500).json({ error: 'Failed to build the activity feed' });
  }
}
