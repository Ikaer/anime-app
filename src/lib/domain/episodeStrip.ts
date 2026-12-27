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
 * - **Tout marquer** sets the progress to what has aired. « sans date » writes
 *   no log row: twenty rows dated "now" would put a binge that never happened
 *   at the top of /activity. « à leur date de diffusion » (the default,
 *   tv-show-app's bulk mark) also logs each newly ticked episode AT ITS AIR
 *   DATE (`planMarkAll`, dates from `domain/airDates.ts`), so a catch-up lands
 *   on the days the episodes came out — never "now".
 */
import type { UserAnimeStatus } from '@/models/anime';
import { isRunOver, type AiringEpisode, type RunFacts } from './airing';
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
 * « Tout marquer »: the progress up to what has aired. Completes only a run that
 * is over (`isRunOver`, `scrobbleDecision`'s rule — an airing show's count may be
 * the planned one). `null` when nothing is known to have aired.
 */
export function markAllDecision(
  state: { status?: string; progress?: number },
  facts: RunFacts & { aired: number | null }
): ProgressPatch | null {
  if (!facts.aired) return null;
  const finished = isRunOver(facts);
  const progress = Math.max(state.progress ?? 0, facts.aired);
  if (finished) return { progress, status: 'completed' };
  return { progress, ...(state.status !== 'watching' ? { status: 'watching' } : {}) };
}

export type MarkAllWhen = 'airDate' | 'undated';
export const MARK_ALL_WHENS: readonly MarkAllWhen[] = ['airDate', 'undated'];

export function isMarkAllWhen(v: unknown): v is MarkAllWhen {
  return typeof v === 'string' && (MARK_ALL_WHENS as readonly string[]).includes(v);
}

export interface MarkAllPlan {
  /** Log rows to add, `source: 'app'`, episode order. */
  events: WatchEvent[];
  /** Episodes newly ticked with no known air date: covered by the progress alone. */
  undated: number;
}

/**
 * « Tout marquer vu » at air date: what the strip shows UNWATCHED among the
 * aired episodes — past the progress and never logged — each dated at its air
 * date when known. Rules, each silent if dropped:
 *
 * - ⚠️ **An episode already ticked gets no row**, whether by the progress or by
 *   the log: a bulk mark is a catch-up, never a rewatch, and a row under the
 *   progress would invent a date for a viewing the owner recorded without one.
 * - ⚠️ **No date, no row** — never "now" as a stand-in, the very block this
 *   exists to avoid. The progress `markAllDecision` writes still ticks it.
 * - **A date in the future dates nothing** (a slot re-timed later than the run
 *   the catalog counts as aired).
 */
export function planMarkAll(
  input: { progress?: number; log: readonly WatchEvent[]; aired: number | null },
  airDate: (episode: number) => string | undefined,
  nowMs: number
): MarkAllPlan {
  const logged = new Set(input.log.map(e => e.episode));
  const events: WatchEvent[] = [];
  let undated = 0;
  for (let n = (input.progress ?? 0) + 1; n <= (input.aired ?? 0); n++) {
    if (logged.has(n)) continue;
    const at = airDate(n);
    if (at && Date.parse(at) <= nowMs) events.push({ episode: n, at, source: 'app' });
    else undated++;
  }
  return { events, undated };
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
