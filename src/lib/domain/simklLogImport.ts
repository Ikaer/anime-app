/**
 * Backfilling `user/watch_log.json` from a raw SIMKL dump — the pure half of
 * `scripts/import-simkl-watch-log.js`. SIMKL's per-episode `watched_at`
 * (`/sync/all-items/anime?episode_watched_at=yes`) is the only per-episode
 * history from before the log existed; the store only ever kept SIMKL's ONE
 * date per title.
 *
 * Three rules, each silent when wrong:
 *
 * - ⚠️ **A burst is not a viewing.** SIMKL stamps a "mark all watched" or an
 *   import with consecutive seconds (live dump: 1,124 rows over six titles in
 *   two hours on 2026-07-09, 87 rows of one title in an hour). Three or more
 *   rows of one title less than `BURST_GAP_MS` apart are dropped: the date is
 *   the click's, not the episode's, and the progress already says they were
 *   seen. Two rows that close are kept (a double-tick, or a short). The owner's
 *   deliberate "watched on the air date" rows are weekly-spaced and survive.
 * - **Only season 1.** SIMKL files an anime entry's episodes under season 1 in
 *   the entry's own numbering; season 0 holds specials numbered in another
 *   space, which would tick the wrong episodes.
 * - ⚠️ **A title whose SIMKL numbering runs past the local episode count is
 *   skipped WHOLE.** That is a structural mismatch, not a long show: SIMKL folds
 *   seven Kara no Kyoukai films into one entry, and its K-On!! resolves to a
 *   one-episode special locally. Keeping episodes 1..N would file real dates on
 *   the wrong title.
 *
 * Client-safe and pure.
 */

export const BURST_GAP_MS = 5 * 60 * 1000;
export const BURST_MIN_RUN = 3;
/** SIMKL's "a very long time ago" placeholder. */
const PLACEHOLDER_YEAR = '1970';

export interface SimklDumpEpisode {
  number?: number;
  watched_at?: string | null;
}

export interface SimklDumpItem {
  show?: { title?: string; ids?: Record<string, unknown> };
  seasons?: { number?: number; episodes?: SimklDumpEpisode[] }[];
}

export interface ImportRow {
  episode: number;
  at: string;
}

export interface ItemRows {
  rows: ImportRow[];
  placeholders: number;
  bursts: number;
  /** Set when the whole title must be skipped. */
  skip?: 'over-count';
  maxEpisode: number;
}

/** Drop runs of BURST_MIN_RUN+ rows each less than BURST_GAP_MS from the previous. */
export function dropBursts(rows: readonly ImportRow[]): { kept: ImportRow[]; dropped: number } {
  const sorted = [...rows].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const kept: ImportRow[] = [];
  let dropped = 0;
  let i = 0;
  while (i < sorted.length) {
    let j = i;
    while (j + 1 < sorted.length && Date.parse(sorted[j + 1].at) - Date.parse(sorted[j].at) < BURST_GAP_MS) j++;
    const run = sorted.slice(i, j + 1);
    if (run.length >= BURST_MIN_RUN) dropped += run.length;
    else kept.push(...run);
    i = j + 1;
  }
  return { kept, dropped };
}

/** The rows one SIMKL item contributes, given the local episode count (0 = unknown). */
export function simklItemRows(item: SimklDumpItem, knownEpisodes: number): ItemRows {
  const raw: ImportRow[] = [];
  let placeholders = 0;
  for (const season of item.seasons ?? []) {
    if (season.number !== 1) continue;
    for (const ep of season.episodes ?? []) {
      if (!Number.isInteger(ep.number) || (ep.number as number) < 1 || !ep.watched_at) continue;
      if (ep.watched_at.startsWith(PLACEHOLDER_YEAR) || Number.isNaN(Date.parse(ep.watched_at))) { placeholders++; continue; }
      raw.push({ episode: ep.number as number, at: new Date(Date.parse(ep.watched_at)).toISOString() });
    }
  }
  const maxEpisode = raw.reduce((m, r) => Math.max(m, r.episode), 0);
  if (knownEpisodes > 0 && maxEpisode > knownEpisodes) {
    return { rows: [], placeholders, bursts: 0, skip: 'over-count', maxEpisode };
  }
  const { kept, dropped } = dropBursts(raw);
  return { rows: kept, placeholders, bursts: dropped, maxEpisode };
}
