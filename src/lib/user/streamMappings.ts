/**
 * `user/stream_mappings.json` — the owner's confirmations of which title a
 * streaming-site season is — and `user/stream_pending.json`, the episodes held
 * until one is made (see `@/lib/domain/streamMapping`).
 *
 * ⚠️ Both are durable user data: a confirmation is a judgement made once, and a
 * held episode is a viewing logged nowhere else yet. Off the seven-slice join.
 */
import { dataFile, readJsonFile, writeJsonFile } from '@/lib/store/jsonStore';
import { getAnimeByCanonicalId, getAnimeForDisplay } from '@/lib/store';
import { getTitleLanguage } from '@/lib/config/settings';
import { searchCatalog } from '@/lib/domain/globalSearch';
import { getEffectiveStatus } from '@/lib/domain/animeUtils';
import { airedState } from '@/lib/domain/airing';
import { getAiringStore } from '@/lib/providers/anilist/airing';
import {
  addPending, rankCandidates,
  type PendingItemInput, type StreamMapping, type StreamMappings, type StreamPending,
} from '@/lib/domain/streamMapping';

const FILE = dataFile('user/stream_mappings.json');
const PENDING_FILE = dataFile('user/stream_pending.json');
const MAX_CANDIDATES = 8;
/** A bare "Season 1" / "Saison 2" names nothing — the series title is the query then. */
const GENERIC_SEASON = /^(season|saison|part|partie)\s*\d+$/i;

export function getStreamMappings(): StreamMappings {
  return readJsonFile<StreamMappings>(FILE, {});
}

export function setStreamMapping(key: string, mapping: StreamMapping): void {
  writeJsonFile(FILE, { ...getStreamMappings(), [key]: mapping });
}

export function removeStreamMapping(key: string): boolean {
  const all = getStreamMappings();
  if (!(key in all)) return false;
  const next = { ...all };
  delete next[key];
  writeJsonFile(FILE, next);
  return true;
}

export function getStreamPending(): StreamPending {
  return readJsonFile<StreamPending>(PENDING_FILE, {});
}

/** False when that viewing was already held — the extension re-reports it until confirmed. */
export function holdPendingItem(key: string, item: PendingItemInput): boolean {
  const before = getStreamPending();
  const after = addPending(before, key, item, new Date().toISOString());
  writeJsonFile(PENDING_FILE, after);
  return (after[key]?.items.length ?? 0) > (before[key]?.items.length ?? 0);
}

export function removePending(key: string): boolean {
  const all = getStreamPending();
  if (!(key in all)) return false;
  const next = { ...all };
  delete next[key];
  writeJsonFile(PENDING_FILE, next);
  return true;
}

export interface StreamCandidate {
  id: string;
  title: string;
  year?: number;
  mediaType?: string;
  poster?: string;
  status: string | null;
  numEpisodes: number | null;
  /** Nothing of it has aired yet — ranked last, and labelled so on the page. */
  unaired: boolean;
}

/** Catalog titles a site season may be, the one being WATCHED first, an unaired one last. */
export function streamCandidates(titles: { seriesTitle?: string; seasonTitle?: string; altTitle?: string }): StreamCandidate[] {
  const titleLang = getTitleLanguage();
  const catalog = getAnimeForDisplay();
  const seasonTitle = titles.seasonTitle && !GENERIC_SEASON.test(titles.seasonTitle.trim()) ? titles.seasonTitle : undefined;
  const queries = [seasonTitle, titles.seriesTitle, titles.altTitle].filter((q): q is string => Boolean(q && q.trim()));
  const seen = new Set<string>();
  const hits = [];
  for (const q of queries) {
    for (const h of searchCatalog(q.replace(/\((saison|season)[^)]*\)/i, '').trim(), catalog, titleLang).animes) {
      if (seen.has(h.id)) continue;
      seen.add(h.id);
      hits.push(h);
    }
  }
  const airing = getAiringStore();
  const nowSec = Math.floor(Date.now() / 1000);
  const infoOf = (id: string) => {
    const r = getAnimeByCanonicalId(id);
    if (!r) return undefined;
    // `scrobbleDecision`'s own notion of "nothing out", so a title ranked last here
    // is exactly one that would refuse a held episode past its premiere.
    return { status: getEffectiveStatus(r), unaired: airedState(r.catalog, airing[id]?.episodes, nowSec).aired === 0 };
  };
  return rankCandidates(hits, infoOf)
    .slice(0, MAX_CANDIDATES)
    .map(h => {
      const r = getAnimeByCanonicalId(h.id);
      return {
        id: h.id, title: h.title, year: h.year, mediaType: h.mediaType, poster: h.poster,
        status: r ? getEffectiveStatus(r) ?? null : null,
        numEpisodes: r?.catalog.numEpisodes || null,
        unaired: infoOf(h.id)?.unaired ?? false,
      };
    });
}
