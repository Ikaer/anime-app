/**
 * The Plex API reads the webhook needs. A webhook payload names a show only
 * by an opaque `plex://show/…` guid and a library-local `ratingKey` — its
 * `Guid` array is the EPISODE's (live-verified 2026-12-05: Shiki ep 7 carried
 * tvdb 2522181, the show is 172941). So the show's tvdb/tmdb ids are asked of the
 * server, along with the library's episode ordering, which says which database
 * the season numbers come from.
 *
 * Needs `plexUrl` + `plexToken` (settings or env). Results are cached for the
 * process: a show's ids and a library's ordering change on an edit in Plex, not
 * between two episodes.
 *
 * Server-only.
 */
import { getPlexToken, getPlexUrl } from '@/lib/config/settings';
import type { LibraryEpisode } from '@/lib/domain/episodeResolution';

export interface PlexShowIds {
  tvdb?: number;
  tmdb?: number;
  imdb?: string;
  /** A per-show ordering override, when set in Plex. */
  showOrdering?: string;
}

const showCache = new Map<string, PlexShowIds>();
const orderingCache = new Map<string, { value: string | undefined; at: number }>();
const ORDERING_TTL_MS = 3600 * 1000;

export function isPlexConfigured(): boolean {
  return Boolean(getPlexUrl() && getPlexToken());
}

async function plexGet<T>(path: string): Promise<T> {
  const base = getPlexUrl();
  const token = getPlexToken();
  if (!base || !token) throw new Error('Plex is not configured (plexUrl / plexToken)');
  const res = await fetch(`${base}${path}`, {
    headers: { 'X-Plex-Token': token, Accept: 'application/json' },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`Plex ${path.split('?')[0]}: HTTP ${res.status}`);
  return (await res.json()) as T;
}

/** Parse `tvdb://172941`-style guids. */
export function parsePlexGuids(guids: ReadonlyArray<{ id?: string }> | undefined): Omit<PlexShowIds, 'showOrdering'> {
  const out: Omit<PlexShowIds, 'showOrdering'> = {};
  for (const g of guids ?? []) {
    const m = /^(tvdb|tmdb|imdb):\/\/(.+)$/.exec(g.id ?? '');
    if (!m) continue;
    if (m[1] === 'imdb') out.imdb = m[2];
    else {
      const n = Number(m[2]);
      if (Number.isInteger(n)) out[m[1] as 'tvdb' | 'tmdb'] = n;
    }
  }
  return out;
}

export async function getShowIds(ratingKey: string): Promise<PlexShowIds> {
  const cached = showCache.get(ratingKey);
  if (cached) return cached;
  const data = await plexGet<{ MediaContainer?: { Metadata?: Array<{ Guid?: { id?: string }[]; showOrdering?: string }> } }>(
    `/library/metadata/${encodeURIComponent(ratingKey)}?includeGuids=1`
  );
  const meta = data.MediaContainer?.Metadata?.[0];
  const ids: PlexShowIds = { ...parsePlexGuids(meta?.Guid), ...(meta?.showOrdering ? { showOrdering: meta.showOrdering } : {}) };
  if (ids.tvdb || ids.tmdb) showCache.set(ratingKey, ids);
  return ids;
}

/**
 * Every episode file of a show — what tells an absolute number from a seasonal
 * one, and a misread one from both (`domain/episodeResolution.ts`). Not cached:
 * the file being watched may have been added a minute ago.
 */
export async function getShowEpisodes(ratingKey: string): Promise<LibraryEpisode[]> {
  const data = await plexGet<{
    MediaContainer?: {
      Metadata?: Array<{ parentIndex?: number; index?: number; Guid?: { id?: string }[]; Media?: { Part?: { file?: string }[] }[] }>;
    };
  }>(`/library/metadata/${encodeURIComponent(ratingKey)}/allLeaves?includeGuids=1`);
  return (data.MediaContainer?.Metadata ?? []).flatMap(e => {
    if (!Number.isInteger(e.parentIndex) || !Number.isInteger(e.index)) return [];
    const guids = parsePlexGuids(e.Guid);
    return [{
      season: e.parentIndex as number,
      episode: e.index as number,
      file: e.Media?.[0]?.Part?.[0]?.file,
      matched: guids.tvdb !== undefined || guids.tmdb !== undefined,
    }];
  });
}

/** The library's `showOrdering` pref (`aired` = TVDB, `tmdbAiring` = TMDB…). */
export async function getLibraryOrdering(sectionId: string): Promise<string | undefined> {
  const hit = orderingCache.get(sectionId);
  if (hit && Date.now() - hit.at < ORDERING_TTL_MS) return hit.value;
  const data = await plexGet<{ MediaContainer?: { Setting?: Array<{ id: string; value?: unknown }> } }>(
    `/library/sections/${encodeURIComponent(sectionId)}/prefs`
  );
  const v = data.MediaContainer?.Setting?.find(s => s.id === 'showOrdering')?.value;
  const value = typeof v === 'string' && v ? v : undefined;
  orderingCache.set(sectionId, { value, at: Date.now() });
  return value;
}
