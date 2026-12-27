/**
 * The connection log's channels and the category each belongs to. Client-safe:
 * the panel filters on it, the store (`config/connectionLog.ts`) trims on it.
 *
 * ⚠️ **Retention is per CATEGORY, not global.** One shared buffer let a single
 * nightly sweep (hundreds of lines) evict what the owner had done that evening,
 * which is exactly what they open the log to check.
 */

/**
 * One per sync/auth flow. Source-specific channels carry their source's prefix;
 * `cron-sync` and `refresh` have none because they span every source.
 *
 * - `edit`: a status / score / progress change made IN the app (`writePersonal`).
 * - `mal-external`: an ingest from MAL that changed a list entry, i.e. something
 *   other than the app wrote to MAL (or a write of ours never reached it).
 */
export type LogSource =
  | 'edit'
  | 'mal-external'
  | 'scrobble'
  | 'cron-sync'
  | 'refresh'
  | 'mal-sync'
  | 'simkl-sync'
  | 'anilist-personal-import'
  | 'anilist-personal-push'
  | 'anilist-rating'
  | 'mal-big-sync'
  | 'mal-historical-crawl'
  | 'anilist-meta-sync'
  | 'anilist-catalog-crawl'
  | 'anilist-catalog-sweep'
  | 'anilist-cast'
  | 'anilist-cast-sweep'
  | 'mal-auth'
  | 'simkl-auth'
  | 'anilist-auth';

export const LOG_CATEGORIES = ['edits', 'watching', 'sync', 'catalog', 'accounts'] as const;
export type LogCategory = (typeof LOG_CATEGORIES)[number];

const CATEGORY_BY_SOURCE: Record<LogSource, LogCategory> = {
  edit: 'edits',
  'mal-external': 'edits',
  scrobble: 'watching',
  'cron-sync': 'sync',
  refresh: 'sync',
  'mal-sync': 'sync',
  'simkl-sync': 'sync',
  'anilist-personal-import': 'sync',
  'anilist-personal-push': 'sync',
  // The provider's echo of a write; the edit itself is the `edit` line.
  'anilist-rating': 'sync',
  'mal-big-sync': 'catalog',
  'mal-historical-crawl': 'catalog',
  'anilist-meta-sync': 'catalog',
  'anilist-catalog-crawl': 'catalog',
  'anilist-catalog-sweep': 'catalog',
  'anilist-cast': 'catalog',
  'anilist-cast-sweep': 'catalog',
  'mal-auth': 'accounts',
  'simkl-auth': 'accounts',
  'anilist-auth': 'accounts',
};

/** A channel the file still holds but the code no longer knows reads as `sync`. */
export function logCategoryOf(source: string): LogCategory {
  return CATEGORY_BY_SOURCE[source as LogSource] ?? 'sync';
}

/** Lines kept per category. The owner's own history goes back furthest. */
export const LOG_RETENTION: Record<LogCategory, number> = {
  edits: 600,
  watching: 600,
  sync: 300,
  catalog: 300,
  accounts: 100,
};

/** Keep the newest lines of each category, in their original order. */
export function trimLog<T extends { source: string }>(entries: readonly T[]): T[] {
  const left = { ...LOG_RETENTION };
  const kept: T[] = [];
  for (let i = entries.length - 1; i >= 0; i--) {
    const category = logCategoryOf(entries[i].source);
    if (left[category] <= 0) continue;
    left[category]--;
    kept.push(entries[i]);
  }
  return kept.reverse();
}

export interface LogFilter {
  category: LogCategory | null;
  errorsOnly: boolean;
  search: string;
}

interface FilterableEntry {
  source: string;
  level: string;
  message: string;
  detail?: Record<string, unknown>;
}

/** The search reads the detail too: a title is often only there. */
export function matchesLogFilter(entry: FilterableEntry, filter: LogFilter): boolean {
  if (filter.category && logCategoryOf(entry.source) !== filter.category) return false;
  if (filter.errorsOnly && entry.level !== 'error') return false;
  const needle = filter.search.trim().toLowerCase();
  if (!needle) return true;
  const haystack = `${entry.source} ${entry.message} ${entry.detail ? JSON.stringify(entry.detail) : ''}`;
  return haystack.toLowerCase().includes(needle);
}

export interface ListState {
  status?: string | null;
  score?: number | null;
  progress?: number | null;
}

/**
 * What moved between two states of a list entry, as « status watching →
 * dropped, score – → 6 »; null when nothing did. A dimension absent from
 * `after` was not touched. No score and score 0 are the same: unrated.
 */
export function describeListChange(before: ListState, after: ListState): string | null {
  const parts: string[] = [];
  if (after.status !== undefined && (before.status || null) !== (after.status || null)) {
    parts.push(`status ${before.status || '–'} → ${after.status || '–'}`);
  }
  if (after.score !== undefined && (before.score || 0) !== (after.score || 0)) {
    parts.push(`score ${before.score || '–'} → ${after.score || '–'}`);
  }
  if (after.progress !== undefined && (before.progress ?? 0) !== (after.progress ?? 0)) {
    parts.push(`progress ${before.progress ?? 0} → ${after.progress ?? 0}`);
  }
  return parts.length ? parts.join(', ') : null;
}
