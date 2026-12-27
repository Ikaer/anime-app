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
import { isRunOver, type RunFacts } from './airing';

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
  /**
   * `airedState`'s count: episodes out, `0` when nothing is (unaired, or a schedule
   * whose first slot is episode 1), `null` when unknown.
   */
  aired?: number | null;
}

/** Why a report was refused — a stable code, so a UI can say it in its own language. */
export type ScrobbleRejectCode = 'invalid' | 'pastCount' | 'notAired' | 'notStarted';

export type ScrobbleDecision =
  | { kind: 'reject'; code: ScrobbleRejectCode; reason: string; limit?: number }
  | { kind: 'logOnly' }
  /** A `dropped` title: logged, nothing written — the owner says whether it is a resume. */
  | { kind: 'askResume' }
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
 * - ⚠️ **A title with NOTHING out takes its premiere at most**, whatever count it
 *   announces: past episode 1 it is the wrong title — a rewatch of a finished
 *   show confirmed onto its announced sequel would otherwise put that sequel "in
 *   progress" at the rewatched episode, on every provider. Episode 1 passes: on
 *   premiere day the catalog may still say unaired until the night's sync.
 * - **Progress never goes down.** Episode 3 after progress 7 is a rewatch of an
 *   old episode, logged but not written — overwriting would undo a week of
 *   tracking on one stray click.
 * - **`completed` is not touched** (a rewatch is logged, the status stands).
 * - **The last episode completes the title once the run is over** (`isRunOver`:
 *   the catalog says finished, or the schedule shows the last episode out).
 *   Otherwise it does not: `numEpisodes` may be the planned count while the
 *   finale has not aired. What this misses, `completionPatch` catches at night.
 * - ⚠️ **`dropped` is never resumed by a report** — `askResume`: the viewing is
 *   logged and the owner answers « Tu l'as repris ? » on `/to-watch`
 *   (`domain/resumePrompts.ts` says why: a reporter cannot tell a resume from the
 *   tail of the viewing that led to the drop).
 * - Anything else that watches an episode becomes `watching` — `on_hold` and
 *   `plan_to_watch` included: playing it IS resuming it.
 */
export function scrobbleDecision(state: ScrobbleState, episode: number): ScrobbleDecision {
  if (!Number.isInteger(episode) || episode < 1) {
    return { kind: 'reject', code: 'invalid', reason: 'Episode must be a positive integer' };
  }
  const total = state.numEpisodes && state.numEpisodes > 0 ? state.numEpisodes : undefined;
  if (total && episode > total) {
    return { kind: 'reject', code: 'pastCount', reason: `Episode ${episode} is past this title's ${total} episodes`, limit: total };
  }
  if (state.aired === 0 && episode > 1) {
    return { kind: 'reject', code: 'notStarted', reason: `Episode ${episode} of a title that has not started — nothing has aired`, limit: 1 };
  }
  if (!total && state.nextEpisode && episode > state.nextEpisode) {
    return {
      kind: 'reject', code: 'notAired', limit: state.nextEpisode,
      reason: `Episode ${episode} has not aired — the next scheduled is ${state.nextEpisode}`,
    };
  }
  if (state.status === 'completed') return { kind: 'logOnly' };
  if (state.status === 'dropped') return { kind: 'askResume' };
  const progress = state.progress ?? 0;
  const finishes = !!total && episode >= total && isRunOver(state);
  if (episode <= progress && !finishes && state.status === 'watching') return { kind: 'logOnly' };

  const patch: { status?: UserAnimeStatus; progress: number } = { progress: Math.max(progress, episode) };
  if (finishes) patch.status = 'completed';
  else if (state.status !== 'watching') patch.status = 'watching';
  return { kind: 'write', patch };
}

export interface CompletionState extends RunFacts {
  status?: string;
  progress?: number;
  /** MAL's own rewatch flag. */
  rewatching?: boolean;
}

/**
 * The nightly catch-up: what completes a title left `watching` with every
 * episode seen, or null. `scrobbleDecision` decides at the viewing and never
 * looks again, so a finale reported before anything said the run was over (or a
 * counter an outside service set back) stays stuck without this.
 *
 * - An episode is seen when the progress covers it OR the log has it — the
 *   strip's own rule: a counter at 11 with episode 12 logged is a finished show.
 * - ⚠️ **The latest logged viewing must BE the last episode.** A rewatch has the
 *   whole run in the log from the first time; its latest viewing is episode 3,
 *   and completing it overnight would undo the owner's restart. No log at all
 *   leaves the progress alone to say it.
 * - Only `watching`: `on_hold` and `dropped` are the owner's own words.
 */
export function completionPatch(
  state: CompletionState,
  events: readonly WatchEvent[]
): { status: UserAnimeStatus; progress: number } | null {
  if (state.status !== 'watching' || state.rewatching) return null;
  const total = state.numEpisodes ?? 0;
  if (total <= 0 || !isRunOver(state)) return null;
  const last = events[events.length - 1];
  if (last && last.episode < total) return null;
  const progress = state.progress ?? 0;
  const logged = new Set(events.map(e => e.episode));
  for (let n = progress + 1; n <= total; n++) if (!logged.has(n)) return null;
  return { status: 'completed', progress: Math.max(progress, total) };
}
