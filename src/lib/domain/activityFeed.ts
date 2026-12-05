/**
 * The rows of `/activity` — one per episode from the episode log
 * (`user/watch_log.json`), plus SIMKL's single `watched_at` per title wherever
 * the log does not already account for it. Client-safe, pure.
 *
 * Two clocks, and the merge is the whole point: the log is the one that
 * survives SIMKL and knows WHICH episode, but it only starts the day Plex and
 * the extension were wired; SIMKL's date is the only history before that. So a
 * SIMKL date is kept unless a logged viewing of the SAME title sits within
 * `DUPLICATE_WINDOW_MS` of it — then it is that viewing seen twice (SIMKL's own
 * scrobbler, a few minutes late), and showing both would double every episode
 * watched since the log began. ⚠️ Matched per title and per instant, never
 * "the title has a log, drop SIMKL": that would erase the title's whole
 * pre-log history the first time one episode was logged.
 */
import { DUPLICATE_WINDOW_MS, type WatchLog, type WatchSource } from './watchLog';

export type ActivitySource = WatchSource | 'simkl';

export interface ActivityEvent {
  id: string;
  /** ISO instant. */
  at: string;
  /** The title's own episode number — absent on a SIMKL row, which has only progress. */
  episode?: number;
  source: ActivitySource;
}

/** Every viewing of the given titles, newest first. */
export function buildActivityEvents(
  titles: { id: string; simklAt?: string }[],
  log: WatchLog
): ActivityEvent[] {
  const out: ActivityEvent[] = [];
  for (const { id, simklAt } of titles) {
    const logged = log[id] ?? [];
    for (const e of logged) out.push({ id, at: e.at, episode: e.episode, source: e.source });
    if (simklAt) {
      const t = Date.parse(simklAt);
      const covered = logged.some(e => Math.abs(Date.parse(e.at) - t) < DUPLICATE_WINDOW_MS);
      if (!covered) out.push({ id, at: simklAt, source: 'simkl' });
    }
  }
  return out.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}
