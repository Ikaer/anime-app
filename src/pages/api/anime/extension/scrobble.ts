import type { NextApiRequest, NextApiResponse } from 'next';
import { getAnimeByCanonicalId } from '@/lib/store';
import { appendLog } from '@/lib/config/connectionLog';
import { getTitleLanguage } from '@/lib/config/settings';
import { scrobble } from '@/lib/user/scrobble';
import { getStreamMappings, getStreamPending, holdPendingItem } from '@/lib/user/streamMappings';
import { mapEpisode, streamKey, STREAM_SITES, type StreamSite } from '@/lib/domain/streamMapping';
import { getPrimaryTitle } from '@/lib/domain/animeUtils';

const FUTURE_TOLERANCE_MS = 5 * 60 * 1000;
const MAX_ITEMS = 100;

export interface ExtensionItem {
  site: StreamSite;
  seriesId: string;
  /** The site's season id or label — what the mapping is keyed on. */
  season?: string;
  seriesTitle?: string;
  seasonTitle?: string;
  /** Another name to search by (ADN's original title). */
  altTitle?: string;
  /** The site's first episode number of this season, when the extension knows it. */
  seasonFirstEpisode?: number;
  episode: number;
  /** ISO instant of the viewing. */
  at?: string;
}

/**
 * POST /api/anime/extension/scrobble — the browser extension's door. Body
 * `{ items: ExtensionItem[] }`; answers one result per item, in order, plus
 * `pendingKeys` — every season still waiting for the owner, so the extension can
 * badge and notify:
 *
 * - `ok` — mapped, renumbered and handed to `scrobble()`;
 * - `pending` — this (site, series, season) has never been confirmed. The item
 *   is HELD here (`user/stream_pending.json`) and replayed by the confirmation
 *   on `/stream-mappings` (`POST …/extension/mappings`).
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
  const titleLang = getTitleLanguage();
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
        if (!Number.isInteger(episode) || episode < 1) {
          results.push({ error: 'invalid episode', key });
          continue;
        }
        // Logged, so "did the app ever get this episode" has an answer on the
        // app's side too — a lost viewing was otherwise undiagnosable.
        if (holdPendingItem(key, { ...item, episode, at })) {
          appendLog('scrobble', 'info', `Extension — ${item.seriesTitle ?? item.seriesId}${item.seasonTitle ? ` / ${item.seasonTitle}` : ''} E${episode}: held until the season is confirmed`, { key, episode, at });
        }
        results.push({ pending: true, key });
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
      const title = record ? getPrimaryTitle(record, titleLang) : undefined;
      results.push({ ok: true, key, canonicalId: mapping.canonicalId, title, episode: local, status: result.status, result: result.body });
    } catch (error) {
      results.push({ error: error instanceof Error ? error.message : 'Unknown error' });
    }
  }
  return res.status(200).json({ results, pendingKeys: Object.keys(getStreamPending()) });
}
