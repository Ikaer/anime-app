/**
 * « Tu l'as repris ? » — the pure half of `user/resume_prompts.json` (store:
 * `@/lib/user/resumePrompts`). Client-safe: no `fs`.
 *
 * **Why it exists.** A reporter (Plex, the browser extension) used to put a
 * `dropped` title back to `watching` on the first episode it saw. Live case
 * (2026-12-14): the owner dropped a show at 18:21, Crunchyroll dated the episode
 * they were watching 18:27, the extension reported it at 18:34 and the drop was
 * undone on MAL and AniList without a word. A reporter cannot tell a resume from
 * the tail of the very viewing that led to the drop, and neither can a time
 * window (the extension may send an episode days late, when Crunchyroll marks it
 * finished without moving its date). So the viewing is logged, NOTHING is written
 * to any provider, and the owner answers on `/to-watch`.
 *
 * ⚠️ Only for an automated reporter. A tick on the detail page's episode strip
 * is the owner's own click, next to the status control: it moves the progress
 * and leaves the drop alone (`scrobble()`).
 *
 * Not durable in the `boxes.json` sense: a lost prompt leaves the title
 * `dropped`, the safe default, and the viewing itself is in the episode log.
 */
import type { UserAnimeStatus } from '@/models/anime';
import type { WatchSource } from './watchLog';

export interface ResumePrompt {
  /** Every episode reported since the drop, ascending, each once. */
  episodes: number[];
  /** ISO instant of the most recent of those viewings. */
  at: string;
  /** Who reported the most recent one. */
  source: WatchSource;
}

/** `user/resume_prompts.json`, keyed by canonical id. */
export type ResumePrompts = Record<string, ResumePrompt>;

/** Fold one more viewing into a title's question. Never mutates its input. */
export function addResumePrompt(
  prompts: ResumePrompts,
  canonicalId: string,
  event: { episode: number; at: string; source: WatchSource }
): ResumePrompts {
  const prior = prompts[canonicalId];
  const episodes = [...new Set([...(prior?.episodes ?? []), event.episode])].sort((a, b) => a - b);
  const later = !prior || Date.parse(event.at) >= Date.parse(prior.at);
  return {
    ...prompts,
    [canonicalId]: {
      episodes,
      at: later ? event.at : prior.at,
      source: later ? event.source : prior.source,
    },
  };
}

export interface ResumeState {
  status?: string;
  progress?: number;
  airingStatus?: string;
  numEpisodes?: number;
}

/**
 * What the owner's answer writes. The answer decides the STATUS only; the
 * progress follows the highest episode seen either way (it never goes down).
 *
 * - « Oui » → `watching`, or `completed` when the last episode of a FINISHED
 *   show is among them (`scrobbleDecision`'s rule).
 * - « Non » → the status stays `dropped`; the progress moves up if the viewing
 *   went past it, otherwise nothing is written at all (`null`).
 */
export function resumePatch(
  state: ResumeState,
  episodes: readonly number[],
  resumed: boolean
): { status?: UserAnimeStatus; progress?: number } | null {
  const progress = state.progress ?? 0;
  const highest = Math.max(0, ...episodes);
  const nextProgress = Math.max(progress, highest);
  if (!resumed) return nextProgress > progress ? { progress: nextProgress } : null;
  const total = state.numEpisodes && state.numEpisodes > 0 ? state.numEpisodes : undefined;
  const finishes = !!total && highest >= total && state.airingStatus === 'finished_airing';
  return { progress: nextProgress, status: finishes ? 'completed' : 'watching' };
}

export interface ResumeQuestion extends ResumePrompt {
  id: string;
  /** The progress the drop stopped at. */
  progress: number;
  numEpisodes?: number;
}

/**
 * The questions still worth asking, newest viewing first. ⚠️ Only while the
 * title is STILL `dropped`: if the owner changed the status some other way (the
 * detail page, MAL's site), the question has been answered — a stale prompt is
 * ignored on read, the same belt-and-braces as `getRatingIntent`.
 */
export function resumeQuestions(
  prompts: ResumePrompts,
  stateOf: (id: string) => (ResumeState & { status?: string }) | undefined
): ResumeQuestion[] {
  const out: ResumeQuestion[] = [];
  for (const [id, prompt] of Object.entries(prompts)) {
    const state = stateOf(id);
    if (!state || state.status !== 'dropped') continue;
    out.push({ id, ...prompt, progress: state.progress ?? 0, numEpisodes: state.numEpisodes || undefined });
  }
  return out.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}
