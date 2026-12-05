/**
 * Episode log store — `user/watch_log.json`. The rules (duplicates, what a
 * scrobble does to the personal state) are the client-safe
 * `@/lib/domain/watchLog`; this module only reads and writes the file.
 *
 * ⚠️ Durable user data: a past viewing is an observation that exists in
 * exactly one place. Off the seven-slice join, so a write here changes no
 * assembled row and does not invalidate the row cache.
 */
import { dataFile, readJsonFile, writeJsonFile } from '@/lib/store/jsonStore';
import { appendWatchEvent, type WatchEvent, type WatchLog } from '@/lib/domain/watchLog';

const WATCH_LOG_FILE = dataFile('user/watch_log.json');

export function getWatchLog(): WatchLog {
  return readJsonFile<WatchLog>(WATCH_LOG_FILE, {});
}

/**
 * Record one viewing. Synchronous read-modify-write, so two calls in one process
 * cannot interleave. Returns whether it was new (a duplicate writes nothing).
 */
export function recordWatchEvent(canonicalId: string, event: WatchEvent): boolean {
  const { log, added } = appendWatchEvent(getWatchLog(), canonicalId, event);
  if (added) writeJsonFile(WATCH_LOG_FILE, log);
  return added;
}
