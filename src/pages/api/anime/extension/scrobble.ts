import type { NextApiRequest, NextApiResponse } from 'next';
import { getAnimeForDisplay, getAnimeByCanonicalId } from '@/lib/store';
import { appendLog } from '@/lib/config/connectionLog';
import { getTitleLanguage } from '@/lib/config/settings';
import { scrobble } from '@/lib/user/scrobble';
import { getStreamMappings } from '@/lib/user/streamMappings';
import { mapEpisode, rankCandidates, streamKey, STREAM_SITES, type StreamSite } from '@/lib/domain/streamMapping';
import { searchCatalog } from '@/lib/domain/globalSearch';
import { getEffectiveStatus, getPrimaryTitle } from '@/lib/domain/animeUtils';

const FUTURE_TOLERANCE_MS = 5 * 60 * 1000;
const MAX_ITEMS = 100;
const MAX_CANDIDATES = 8;
const GENERIC_SEASON = /^(season|saison|part|partie)\s*\d+$/i;

export interface ExtensionItem {
  site: StreamSite;
  seriesId: string;
  /** The site's season id or label — what the mapping is keyed on. */
  season?: string;
  seriesTitle?: string;
  seasonTitle?: string;
  /** Another name to search by (ADN original title). */
  altTitle?: string;
  episode: number;
  /** ISO instant of the viewing. */
  at?: string;
}

/**
 * POST /api/anime/extension/scrobble — the browser extension's door. Body
 * `{ items: ExtensionItem[] }` (Crunchyroll's history poll sends a batch, ADN's
 * player one at a time); answers one result per item, in order:
 *
 * - `ok` — mapped, renumbered and handed to `scrobble()` (`result` is its body:
 *   logged / duplicate / rejected);
 * - `needsMapping` — this (site, series, season) has never been confirmed. The
 *   extension HOLDS the item and asks the owner, with `candidates` ranked
 *   watching-first; after `POST …/extension/mappings` it replays it.
 *
 * ⚠️ Nothing is guessed: a title search cannot tell a show's cours apart, so an
 * unconfirmed season is never scrobbled (see `domain/streamMapping.ts`).
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', ['POST']);
    return res.status(405).json({ error: `Method ${req.method} not allowed` });
  }
  const items = (req.body?.items ?? []) as ExtensionItem[];
  if (!Array.isArray(items) || items.length > MAX_ITEMS) return res.status(400).json({ error: 'Expected `items` (at most 100)' });

  const mappings = getStreamMappings();
  const now = Date.now();
  const results: unknown[] = [];
  for (const item of items) {
    try {
      if (!STREAM_SITES.includes(item?.site) || typeof item.seriesId !== 'string' || !item.seriesId) {
        results.push({ error: 'invalid item' });
        continue;
      }
      const episode = Number(item.episode);
      const parsedAt = item.at ? Date.parse(item.at) : now;
      const at = new Date(Number.isFinite(parsedAt) && parsedAt <= now + FUTURE_TOLERANCE_MS ? parsedAt : now).toISOString();
      const key = streamKey(item.site, item.seriesId, item.season);
      const mapping = mappings[key];
      if (!mapping || !getAnimeByCanonicalId(mapping.canonicalId)) {
        results.push({ needsMapping: true, key, candidates: candidatesFor(item) });
        continue;
      }
      const local = mapEpisode(mapping, episode);
      const label = `${item.seriesTitle ?? item.seriesId}${item.seasonTitle ? ` / ${item.seasonTitle}` : ''} E${episode}`;
      if (local === null) {
        appendLog('scrobble', 'error', `Extension — ${label}: before the mapped title starts (offset ${mapping.offset})`, { key, ...item });
        results.push({ error: 'episode before the mapped title (offset)', key });
        continue;
      }
      const result = await scrobble(mapping.canonicalId, { episode: local, at, source: 'extension' }, now);
      const record = getAnimeByCanonicalId(mapping.canonicalId);
      const title = record ? getPrimaryTitle(record, getTitleLanguage()) : undefined;
      results.push({ ok: true, key, canonicalId: mapping.canonicalId, title, episode: local, status: result.status, result: result.body });
    } catch (error) {
      results.push({ error: error instanceof Error ? error.message : 'Unknown error' });
    }
  }
  return res.status(200).json({ results });
}

function candidatesFor(item: ExtensionItem) {
  const titleLang = getTitleLanguage();
  const catalog = getAnimeForDisplay();
  // A bare "Season 1" / "Saison 2" names nothing — the series title is the query then.
  const seasonTitle = item.seasonTitle && !GENERIC_SEASON.test(item.seasonTitle.trim()) ? item.seasonTitle : undefined;
  const queries = [seasonTitle, item.seriesTitle, item.altTitle].filter((q): q is string => Boolean(q && q.trim()));
  const seen = new Set<string>();
  const hits = [];
  for (const q of queries) {
    for (const h of searchCatalog(q.replace(/\((saison|season)[^)]*\)/i, '').trim(), catalog, titleLang).animes) {
      if (seen.has(h.id)) continue;
      seen.add(h.id);
      hits.push(h);
    }
  }
  return rankCandidates(hits, id => {
    const r = getAnimeByCanonicalId(id);
    return r ? getEffectiveStatus(r) : undefined;
  })
    .slice(0, MAX_CANDIDATES)
    .map(h => {
      const r = getAnimeByCanonicalId(h.id);
      return {
        id: h.id, title: h.title, year: h.year, mediaType: h.mediaType, poster: h.poster,
        status: r ? getEffectiveStatus(r) ?? null : null,
        numEpisodes: r?.catalog.numEpisodes || null,
      };
    });
}
