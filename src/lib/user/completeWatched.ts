/**
 * The nightly catch-up of « tous les épisodes vus, encore en cours » — completes
 * every title `completionPatch` (`domain/watchLog.ts`, the rules) says is over
 * and fully seen, through `writePersonal` like any edit, so MAL / AniList /
 * SIMKL / local follow.
 *
 * Self-healing: a title whose write is lost (a remote refused it, or MAL's
 * list, read before it, landed after) is still `watching` tomorrow and is tried
 * again.
 *
 * Server-only.
 */
import { getAnimeForDisplay } from '@/lib/store';
import { writePersonal } from '@/lib/providers/writers';
import { completionPatch } from '@/lib/domain/watchLog';
import { getEffectiveStatus, getPrimaryTitle } from '@/lib/domain/animeUtils';
import { appendLog } from '@/lib/config/connectionLog';
import { getWatchLog } from './watchLog';
import { scrobbleStateOf } from './scrobble';

export interface CompleteWatchedResult {
  completed: number;
  /** Titles at least one provider refused. */
  failed: number;
}

export async function completeWatchedTitles(now = Date.now()): Promise<CompleteWatchedResult> {
  const log = getWatchLog();
  // Decided before any write: each one invalidates the rows being read.
  const due = getAnimeForDisplay()
    .filter(record => getEffectiveStatus(record) === 'watching')
    .flatMap(record => {
      const state = { ...scrobbleStateOf(record, now), rewatching: record.sources.malPersonal?.is_rewatching };
      const patch = completionPatch(state, log[record.id] ?? []);
      return patch ? [{ id: record.id, title: getPrimaryTitle(record), from: state.progress ?? 0, patch }] : [];
    });

  const result: CompleteWatchedResult = { completed: 0, failed: 0 };
  for (const { id, title, from, patch } of due) {
    const { outcomes } = await writePersonal(id, patch, { loggedByCaller: true });
    const failed = Object.entries(outcomes).filter(([, o]) => o && !o.ok).map(([p]) => p);
    result.completed++;
    if (failed.length) result.failed++;
    appendLog(
      'scrobble',
      failed.length ? 'error' : 'success',
      `Completed (every episode seen) — ${title}${from < patch.progress ? `, progress ${from} → ${patch.progress}` : ''}${failed.length ? ` (failed on ${failed.join(', ')})` : ''}`,
      { id, title, patch, outcomes }
    );
  }
  return result;
}
