import type { NextApiRequest, NextApiResponse } from 'next';
import { getAnimeByCanonicalId, isCanonicalId } from '@/lib/store';
import {
  getStreamMappings, getStreamPending, removePending, removeStreamMapping, setStreamMapping, streamCandidates,
} from '@/lib/user/streamMappings';
import { scrobble } from '@/lib/user/scrobble';
import { mapEpisode, suggestOffset } from '@/lib/domain/streamMapping';
import { getPrimaryTitle } from '@/lib/domain/animeUtils';
import { getTitleLanguage } from '@/lib/config/settings';

/**
 * The page `/stream-mappings` reads and writes through here.
 *
 * - GET → `{ pending, mappings }`: every season waiting for the owner, with its
 *   held episodes, ranked candidates and a proposed offset; and every confirmed
 *   mapping with the title it points at.
 * - POST `{ key, canonicalId, offset? }` → confirms, then REPLAYS the held
 *   episodes of that key through `scrobble()` in viewing order, and drops them.
 * - DELETE `?key=` forgets a mapping (the next episode asks again);
 *   DELETE `?pending=` drops a pending season WITH its held episodes.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const titleLang = getTitleLanguage();
  if (req.method === 'GET') {
    const pending = Object.values(getStreamPending())
      .sort((a, b) => Date.parse(b.lastSeenAt) - Date.parse(a.lastSeenAt))
      .map(p => ({ ...p, suggestedOffset: suggestOffset(p.firstEpisode), candidates: streamCandidates(p) }));
    const mappings = Object.entries(getStreamMappings())
      .map(([key, m]) => {
        const r = getAnimeByCanonicalId(m.canonicalId);
        return { key, ...m, title: r ? getPrimaryTitle(r, titleLang) : null };
      })
      .sort((a, b) => Date.parse(b.confirmedAt) - Date.parse(a.confirmedAt));
    return res.json({ pending, mappings });
  }

  if (req.method === 'POST') {
    const b = (req.body ?? {}) as { key?: unknown; canonicalId?: unknown; offset?: unknown };
    if (typeof b.key !== 'string' || !/^(crunchyroll|adn):/.test(b.key)) return res.status(400).json({ error: 'Invalid key' });
    if (typeof b.canonicalId !== 'string' || !isCanonicalId(b.canonicalId) || !getAnimeByCanonicalId(b.canonicalId)) {
      return res.status(404).json({ error: 'Unknown anime' });
    }
    const offset = b.offset === undefined ? 0 : Number(b.offset);
    if (!Number.isInteger(offset) || offset < 0) return res.status(400).json({ error: 'Invalid offset' });
    const held = getStreamPending()[b.key];
    const mapping = {
      canonicalId: b.canonicalId,
      offset,
      ...(held?.seriesTitle ? { seriesTitle: held.seriesTitle } : {}),
      ...(held?.seasonTitle ? { seasonTitle: held.seasonTitle } : {}),
      confirmedAt: new Date().toISOString(),
    };
    setStreamMapping(b.key, mapping);

    const replayed: unknown[] = [];
    for (const item of held?.items ?? []) {
      const local = mapEpisode(mapping, item.episode);
      if (local === null) {
        replayed.push({ episode: item.episode, error: 'before the mapped title (offset)' });
        continue;
      }
      const r = await scrobble(b.canonicalId, { episode: local, at: item.at, source: 'extension' });
      replayed.push({ episode: item.episode, local, status: r.status, ...r.body });
    }
    removePending(b.key);
    return res.json({ ok: true, replayed });
  }

  if (req.method === 'DELETE') {
    if (typeof req.query.pending === 'string') return res.json({ removed: removePending(req.query.pending) });
    const key = typeof req.query.key === 'string' ? req.query.key : '';
    return res.json({ removed: removeStreamMapping(key) });
  }

  res.setHeader('Allow', ['GET', 'POST', 'DELETE']);
  return res.status(405).json({ error: `Method ${req.method} not allowed` });
}
