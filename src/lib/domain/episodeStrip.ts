/**
 * The detail page's episode strip — SIMKL's row of ticks — as pure functions.
 * Client-safe. Store side: `api/anime/animes/[id]/episodes`.
 *
 * The personal state holds ONE progress counter per title, and the episode log
 * holds the viewings the reporters saw. The strip is the union of the two, and
 * every write here goes back to that counter:
 *
 * - **ticked = at or under the progress, OR logged.** The counter carries the
 *   history from before the log existed (no date); the log carries the dates,
 *   and a rewatched old episode.
 * - **Cocher N** is a scrobble like Plex's (`source: 'app'`, dated now) — the
 *   same door, the same rules (`scrobbleDecision`).
 * - **Décocher N** removes N's log rows and, when N is within the progress,
 *   brings the progress back to N − 1. ⚠️ That is the ONE path where progress
 *   goes down, and it exists only because the owner asked for it on that
 *   episode; `scrobbleDecision`'s "never down" guards against a late reporter,
 *   not against this.
 * - **Tout marquer** sets the progress to what has aired WITHOUT writing a log
 *   row per episode: twenty rows dated "now" would put a binge that never
 *   happened at the top of /activity.
 */
import type { UserAnimeStatus } from '@/models/anime';
import type { AiringEpisode } from './airing';
import type { WatchEvent, WatchLog } from './watchLog';

export interface StripInput {
  progress?: number;
  /** This title's log rows. */
  log: readonly WatchEvent[];
  /** `airedState().aired` — null when unknown. */
  aired: number | null;
  /** The catalog's count, when known (> 0). */
  total?: number;
  /** The first episode still to air. */
  next?: AiringEpisode;
  /** Every known slot of the schedule. */
  schedule: readonly AiringEpisode[];
}

export interface StripEpisode {
  episode: number;
  watched: boolean;
  /** False only when the episode is KNOWN not to have aired. */
  aired: boolean;
  /** Unix seconds, from the schedule. */
  airingAt?: number;
  /** The latest logged viewing. */
  lastWatched?: WatchEvent;
}

/** One pill per episode, up to the count, the aired run, the progress or the next announced one. */
export function buildEpisodeStrip(input: StripInput): StripEpisode[] {
  const progress = input.progress ?? 0;
  const maxLogged = input.log.reduce((m, e) => Math.max(m, e.episode), 0);
  const count = Math.max(input.total ?? 0, input.aired ?? 0, progress, maxLogged, input.next?.episode ?? 0);
  const airingAt = new Map(input.schedule.map(s => [s.episode, s.airingAt]));
  const lastByEp = new Map<number, WatchEvent>();
  for (const e of input.log) {
    const prior = lastByEp.get(e.episode);
    if (!prior || Date.parse(e.at) > Date.parse(prior.at)) lastByEp.set(e.episode, e);
  }
  const out: StripEpisode[] = [];
  for (let n = 1; n <= count; n++) {
    const last = lastByEp.get(n);
    const at = airingAt.get(n);
    out.push({
      episode: n,
      watched: n <= progress || !!last,
      aired: input.aired === null ? true : n <= input.aired,
      ...(at !== undefined ? { airingAt: at } : {}),
      ...(last ? { lastWatched: last } : {}),
    });
  }
  return out;
}

export type ProgressPatch = { progress: number; status?: UserAnimeStatus };

/**
 * Unticking N: the progress comes back to N − 1 if it covered N, and a
 * `completed` title is no longer complete. `null` = the counter is untouched
 * (N was ticked by its log rows alone, which the caller removes anyway).
 */
export function unmarkDecision(state: { status?: string; progress?: number }, episode: number): ProgressPatch | null {
  const progress = state.progress ?? 0;
  if (episode > progress) return null;
  return { progress: episode - 1, ...(state.status === 'completed' ? { status: 'watching' } : {}) };
}

/**
 * « Tout marquer »: the progress up to what has aired. Completes only a
 * FINISHED show (`scrobbleDecision`'s rule — an airing show's count may be the
 * planned one). `null` when nothing is known to have aired.
 */
export function markAllDecision(
  state: { status?: string; progress?: number },
  facts: { aired: number | null; airingStatus?: string }
): ProgressPatch | null {
  if (!facts.aired) return null;
  const finished = facts.airingStatus === 'finished_airing';
  const progress = Math.max(state.progress ?? 0, facts.aired);
  if (finished) return { progress, status: 'completed' };
  return { progress, ...(state.status !== 'watching' ? { status: 'watching' } : {}) };
}

/** The log without one episode's rows (or without all of the title's). Never mutates. */
export function withoutWatchEvents(log: WatchLog, canonicalId: string, episode?: number): WatchLog {
  const list = log[canonicalId];
  if (!list) return log;
  const kept = episode === undefined ? [] : list.filter(e => e.episode !== episode);
  if (kept.length === list.length) return log;
  const next = { ...log };
  if (kept.length) next[canonicalId] = kept;
  else delete next[canonicalId];
  return next;
}
