import type { NextApiRequest, NextApiResponse } from 'next';
import { getAnimeByCanonicalId, isCanonicalId } from '@/lib/store';
import { getStreamMappings, removeStreamMapping, setStreamMapping } from '@/lib/user/streamMappings';
import { getPrimaryTitle } from '@/lib/domain/animeUtils';
import { getTitleLanguage } from '@/lib/config/settings';

/**
 * The owner's site-season → title confirmations (`user/stream_mappings.json`).
 * GET lists them, POST `{ key, canonicalId, offset?, seriesTitle?, seasonTitle? }`
 * confirms one, DELETE `?key=` forgets one (the next episode asks again).
 */
export default function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method === 'GET') {
    const titleLang = getTitleLanguage();
    const all = getStreamMappings();
    return res.json({
      mappings: Object.entries(all).map(([key, m]) => {
        const r = getAnimeByCanonicalId(m.canonicalId);
        return { key, ...m, title: r ? getPrimaryTitle(r, titleLang) : null };
      }),
    });
  }
  if (req.method === 'POST') {
    const b = (req.body ?? {}) as { key?: unknown; canonicalId?: unknown; offset?: unknown; seriesTitle?: unknown; seasonTitle?: unknown };
    if (typeof b.key !== 'string' || !/^(crunchyroll|adn):/.test(b.key)) return res.status(400).json({ error: 'Invalid key' });
    if (typeof b.canonicalId !== 'string' || !isCanonicalId(b.canonicalId) || !getAnimeByCanonicalId(b.canonicalId)) {
      return res.status(404).json({ error: 'Unknown anime' });
    }
    const offset = b.offset === undefined ? 0 : Number(b.offset);
    if (!Number.isInteger(offset) || offset < 0) return res.status(400).json({ error: 'Invalid offset' });
    setStreamMapping(b.key, {
      canonicalId: b.canonicalId,
      offset,
      ...(typeof b.seriesTitle === 'string' ? { seriesTitle: b.seriesTitle } : {}),
      ...(typeof b.seasonTitle === 'string' ? { seasonTitle: b.seasonTitle } : {}),
      confirmedAt: new Date().toISOString(),
    });
    return res.json({ ok: true });
  }
  if (req.method === 'DELETE') {
    const key = typeof req.query.key === 'string' ? req.query.key : '';
    return res.json({ removed: removeStreamMapping(key) });
  }
  res.setHeader('Allow', ['GET', 'POST', 'DELETE']);
  return res.status(405).json({ error: `Method ${req.method} not allowed` });
}
