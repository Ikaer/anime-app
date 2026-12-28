/**
 * What a MAL ingest may overwrite in the local list. Client-safe: no `fs`.
 *
 * ⚠️ **A batch is as old as its FIRST read, not its save.** Big-sync reads the
 * current season in its first seconds and saves everything ~15 minutes later, so
 * an edit made in between comes back undone: live, 2026-12-28, five titles the
 * nightly `completeWatched` had just completed (on MAL too) went back to
 * `watching` here. Hence `readSince` on every ingest: an entry touched since
 * then is newer than what was read, and is kept.
 */

/** Was this list entry edited at or after `readSince` (unix ms)? */
export function editedSince(entry: { updated_at?: string } | undefined, readSince: number): boolean {
  // An entry with no usable date (NaN) compares false: MAL's answer wins.
  return !!entry?.updated_at && Date.parse(entry.updated_at) >= readSince;
}
