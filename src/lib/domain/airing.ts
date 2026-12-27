/**
 * Airing schedule arithmetic — the pure half of `catalog/anilist_airing.json`
 * (fetched by `providers/anilist/airing.ts`). Client-safe: no `fs`.
 *
 * The source is AniList's root `Page.airingSchedules` connection, queried by
 * `mediaId_in` over a time window. One entry per broadcast EPISODE, with its
 * own `airingAt` — which is what MAL's `broadcast` (a weekday + a JST time)
 * cannot give: a skipped week or a double episode leaves the weekday rule
 * confidently wrong, while AniList's community corrects its schedule when a
 * delay is announced. Not perfect (an unannounced break is missed until
 * someone edits it), but per-episode rather than extrapolated.
 *
 * ⚠️ Times are unix SECONDS, as AniList sends them — never milliseconds.
 */

export interface AiringEpisode {
  episode: number;
  /** Unix seconds. */
  airingAt: number;
}

export interface AiringEntry {
  anilistId: number;
  /** Sorted by episode ascending. Accumulates across refreshes — see `mergeAiringWindow`. */
  episodes: AiringEpisode[];
  /** Unix ms of the last refresh that covered this title. */
  fetchedAt: number;
  /**
   * Unix ms of the last FULL-schedule fetch (every episode, no window) — the
   * detail page's episode strip asks for one the first time it opens a title.
   * The cron's window refresh keeps it.
   */
  fullAt?: number;
}

/** `catalog/anilist_airing.json`, keyed by canonical id. */
export type AiringStore = Record<string, AiringEntry>;

export interface AiringWindow {
  /** Unix seconds, exclusive (AniList's `airingAt_greater`). */
  from: number;
  /** Unix seconds, exclusive (AniList's `airingAt_lesser`). */
  to: number;
}

/**
 * Fold one refresh into what is stored for a title.
 *
 * ⚠️ **The fresh window REPLACES every stored entry inside it**, rather than
 * being unioned in. A delay re-times an episode, and a cancelled or renumbered
 * one disappears from AniList: unioning would keep the stale slot forever, and
 * the queue would announce an episode that is never coming (or count it as
 * aired). Entries OUTSIDE the window are kept — that is the history the window
 * no longer reaches — except where the fresh fetch names the same episode
 * number, because then the fresh one has simply moved across the boundary
 * (the per-episode map below, fresh last, is what decides that).
 */
export function mergeAiringWindow(
  stored: readonly AiringEpisode[] | undefined,
  fresh: readonly AiringEpisode[],
  window: AiringWindow
): AiringEpisode[] {
  const kept = (stored ?? []).filter(e => !(e.airingAt > window.from && e.airingAt < window.to));
  const byEp = new Map<number, AiringEpisode>();
  for (const e of [...kept, ...fresh]) byEp.set(e.episode, { episode: e.episode, airingAt: e.airingAt });
  return [...byEp.values()].sort((a, b) => a.episode - b.episode);
}

export interface AiredState {
  /**
   * Episodes out by `now`. `null` = UNKNOWN, which is not 0: an airing show
   * with no schedule data must not read as "nothing to watch".
   */
  aired: number | null;
  /** Unix seconds of the most recent aired episode, when the schedule has it. */
  lastAiredAt?: number;
  /** The first episode still to air, when the schedule has it. */
  next?: AiringEpisode;
}

export interface AiringCatalogFacts {
  /** 'finished_airing' | 'currently_airing' | 'not_yet_aired' (MAL's vocabulary). */
  airingStatus?: string;
  numEpisodes?: number;
}

/**
 * How many episodes of a title are out, from its schedule and its catalog.
 *
 * Rules, each of which fails silently if dropped:
 * - the schedule's highest episode with `airingAt <= now` wins while the show
 *   airs — episode numbers are absolute, so a window that only reaches back two
 *   months still counts a 40-episode run correctly;
 * - a FINISHED show is its `numEpisodes` even with no schedule at all (most of
 *   the list predates any refresh) and even when the schedule's last captured
 *   episode is lower (history the window never reached);
 * - with nothing aired in the window but a NEXT episode announced, everything
 *   before it is out: a show on a long break (One Piece's three months between
 *   1180 and 1181) has no aired entry inside the window and would otherwise read
 *   as unknown;
 * - `not_yet_aired` with nothing aired is 0, a known answer;
 * - airing with no schedule at all is `null` — unknown, never 0.
 */
export function airedState(
  facts: AiringCatalogFacts,
  episodes: readonly AiringEpisode[] | undefined,
  nowSec: number
): AiredState {
  let lastAired: AiringEpisode | undefined;
  let next: AiringEpisode | undefined;
  for (const e of episodes ?? []) {
    if (e.airingAt <= nowSec) {
      if (!lastAired || e.episode > lastAired.episode) lastAired = e;
    } else if (!next || e.episode < next.episode) {
      next = e;
    }
  }

  const total = facts.numEpisodes && facts.numEpisodes > 0 ? facts.numEpisodes : undefined;
  let aired: number | null;
  if (facts.airingStatus === 'finished_airing' && total) {
    aired = Math.max(total, lastAired?.episode ?? 0);
  } else if (lastAired) {
    aired = lastAired.episode;
  } else if (next) {
    aired = next.episode - 1;
  } else if (facts.airingStatus === 'not_yet_aired') {
    aired = 0;
  } else {
    aired = null;
  }

  return {
    aired,
    ...(lastAired ? { lastAiredAt: lastAired.airingAt } : {}),
    ...(next ? { next } : {}),
  };
}

export interface RunFacts extends AiringCatalogFacts {
  /** `airedState`'s count. */
  aired?: number | null;
  /** The first episode still to air (`airedState`'s `next`). */
  nextEpisode?: number;
}

/**
 * Is the last episode out? The ONE test for « watching the last episode
 * completes the title ».
 *
 * ⚠️ The catalog's `finished_airing` alone is not enough: it lands with the
 * nightly sync, and a finale is usually watched hours after it airs — every
 * weekly show then stopped at 12/12, still `watching` (2026-12, 6 titles). The
 * schedule says it the same evening.
 *
 * ⚠️ It must be the schedule and not the count alone: an airing show's
 * `numEpisodes` may be the planned one. A slot still to come vetoes it — the
 * run goes on past that count.
 */
export function isRunOver(facts: RunFacts): boolean {
  if (facts.airingStatus === 'finished_airing') return true;
  const total = facts.numEpisodes ?? 0;
  return total > 0 && (facts.aired ?? 0) >= total && facts.nextEpisode === undefined;
}
