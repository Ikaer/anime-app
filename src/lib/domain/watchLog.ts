/**
 * The episode log — the pure half of `user/watch_log.json` (store:
 * `@/lib/user/watchLog`). Client-safe: no `fs`.
 *
 * **Why it exists.** SIMKL's `watched_at` is the only watch clock the store had,
 * and it is ONE instant per title: it can say "last watched on the 21st at
 * 19/24", never which day episode 18 was. This log keeps one row per episode
 * actually watched, written by whatever saw it happen (Plex, the browser
 * extension, a click in the app), so it is the clock that survives SIMKL.
 *
 * ⚠️ Durable user data: a past viewing is an observation no provider can
 * re-supply, exactly like `history/affinity_marks.json`.
 */
import type { UserAnimeStatus } from '@/models/anime';

/** The live REPORTERS — what `scrobble()` and its route accept. */
export type WatchSource = 'plex' | 'extension' | 'app';
export const WATCH_SOURCES: readonly WatchSource[] = ['plex', 'extension', 'app'];

export interface WatchEvent {
  episode: number;
  /** ISO instant the episode was watched. */
  at: string;
  /**
   * `simkl` = backfilled once from a SIMKL dump (`scripts/import-simkl-watch-log.js`),
   * never a live reporter — hence not in `WATCH_SOURCES`, so the scrobble route
   * still refuses it. `/activity` renders it like SIMKL's own clock: no label.
   */
  source: WatchSource | 'simkl';
}

/** `user/watch_log.json`, keyed by canonical id, each list oldest first. */
export type WatchLog = Record<string, WatchEvent[]>;

/**
 * Two reports of the same episode this close together are ONE viewing. Plex and
 * the extension can both see a session played through Plex in a browser, and a
 * scrobble fired again on a re-opened player must not count twice. A real
 * rewatch is days apart, not hours.
 */
export const DUPLICATE_WINDOW_MS = 6 * 3600 * 1000;

/**
 * Append one viewing. Returns the SAME log object (unchanged) when it is a
 * duplicate — the caller writes only on `added`. Never mutates its input: the
 * store's parse cache hands every reader the same object.
 */
export function appendWatchEvent(
  log: WatchLog,
  canonicalId: string,
  event: WatchEvent
): { log: WatchLog; added: boolean } {
  const at = Date.parse(event.at);
  const prior = log[canonicalId] ?? [];
  const duplicate = prior.some(
    e => e.episode === event.episode && Math.abs(Date.parse(e.at) - at) < DUPLICATE_WINDOW_MS
  );
  if (duplicate) return { log, added: false };
  const list = [...prior, event].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  return { log: { ...log, [canonicalId]: list }, added: true };
}

/** The most recent viewing of a title, or undefined. */
export function lastWatchEvent(log: WatchLog, canonicalId: string): WatchEvent | undefined {
  const list = log[canonicalId];
  return list && list.length ? list[list.length - 1] : undefined;
}

export interface ScrobbleState {
  status?: string;
  progress?: number;
  airingStatus?: string;
  numEpisodes?: number;
  /**
   * The first episode the airing schedule says has NOT aired yet (`airedState`'s
   * `next`). The cap for an airing show, whose `numEpisodes` is usually 0.
   */
  nextEpisode?: number;
}

export type ScrobbleDecision =
  | { kind: 'reject'; reason: string }
  | { kind: 'logOnly' }
  | { kind: 'write'; patch: { status?: UserAnimeStatus; progress: number } };

/**
 * What one watched episode does to the personal state. The log row is written
 * in every case but `reject`.
 *
 * - ⚠️ **An episode past a KNOWN count is rejected, not clamped.** It means the
 *   reporter numbers differently from the catalog — Plex's absolute numbering
 *   on a multi-cour show is the classic case (S01E30 for the second cour's
 *   episode 5). Clamping would silently complete the wrong title; rejecting
 *   makes the mapping bug visible where it happens.
 * - ⚠️ **An airing show is capped by its schedule** when the count is unknown —
 *   which it is on most airing shows (MAL leaves `num_episodes` at 0 until the
 *   run ends), so without this the guard above protects nothing exactly where
 *   absolute numbering bites. The cap is the next scheduled episode, not the
 *   last aired one: it may stream a few hours early somewhere, or already be out
 *   in another timezone than the schedule's.
 * - **Progress never goes down.** Episode 3 after progress 7 is a rewatch of an
 *   old episode, logged but not written — overwriting would undo a week of
 *   tracking on one stray click.
 * - **`completed` is not touched** (a rewatch is logged, the status stands).
 * - **The last episode of a FINISHED show completes it.** Of an airing show it
 *   does not: `numEpisodes` may be the planned count while the finale has not
 *   aired, or simply wrong until the run ends.
 * - Anything else that watches an episode becomes `watching` — including
 *   `dropped` and `on_hold`: playing it IS resuming it.
 */
export function scrobbleDecision(state: ScrobbleState, episode: number): ScrobbleDecision {
  if (!Number.isInteger(episode) || episode < 1) return { kind: 'reject', reason: 'Episode must be a positive integer' };
  const total = state.numEpisodes && state.numEpisodes > 0 ? state.numEpisodes : undefined;
  if (total && episode > total) {
    return { kind: 'reject', reason: `Episode ${episode} is past this title's ${total} episodes` };
  }
  if (!total && state.nextEpisode && episode > state.nextEpisode) {
    return { kind: 'reject', reason: `Episode ${episode} has not aired — the next scheduled is ${state.nextEpisode}` };
  }
  if (state.status === 'completed') return { kind: 'logOnly' };
  const progress = state.progress ?? 0;
  const finishes = !!total && episode >= total && state.airingStatus === 'finished_airing';
  if (episode <= progress && !finishes && state.status === 'watching') return { kind: 'logOnly' };

  const patch: { status?: UserAnimeStatus; progress: number } = { progress: Math.max(progress, episode) };
  if (finishes) patch.status = 'completed';
  else if (state.status !== 'watching') patch.status = 'watching';
  return { kind: 'write', patch };
}
