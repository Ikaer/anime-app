/**
 * GET /api/anime/watch-queue — the daily "what is out to watch" read: episodes
 * out and unwatched, what airs next, what was last watched, and the sequels
 * of recent completions waiting to be started. Computed by the pure
 * `domain/watchQueue.ts` over the record, `catalog/anilist_airing.json` and
 * `user/watch_log.json`; this route only projects titles and posters.
 *
 * Network-free: it reads whatever the last airing refresh stored (the cron, or
 * `POST /api/anime/anilist/airing-refresh`). `airingFetchedAt` says how old that is.
 *
 * Also the contract a second app (a TV-series tracker composing one daily page)
 * would read, which is why every item carries its own title and poster rather
 * than an id to resolve elsewhere.
 */
import { NextApiRequest, NextApiResponse } from 'next';
import { getAnimeForDisplay } from '@/lib/store';
import { getPrimaryTitle, posterUrl } from '@/lib/domain/animeUtils';
import { getTitleLanguage } from '@/lib/config/settings';
import { buildWatchQueue } from '@/lib/domain/watchQueue';
import { getAiringStore } from '@/lib/providers/anilist/airing';
import { getWatchLog } from '@/lib/user/watchLog';
import { buildRelationIndex } from '@/lib/domain/relations';
import type { AnimeRecord } from '@/models/anime';

export default function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', ['GET']);
    return res.status(405).json({ error: `Method ${req.method} not allowed` });
  }
  try {
    const records = getAnimeForDisplay();
    const airing = getAiringStore();
    const queue = buildWatchQueue(records, airing, getWatchLog(), Date.now(), buildRelationIndex(records));

    const titleLang = getTitleLanguage();
    const byId = new Map<string, AnimeRecord>(records.map(r => [r.id, r]));
    const face = (id: string) => {
      const r = byId.get(id);
      return r ? { title: getPrimaryTitle(r, titleLang), picture: posterUrl(r.catalog), mediaType: r.catalog.mediaType } : {};
    };
    const withFace = <T extends { id: string }>(items: T[]) => items.map(i => ({ ...i, ...face(i.id) }));

    const fetchedAts = Object.values(airing).map(e => e.fetchedAt);
    return res.status(200).json({
      toWatch: withFace(queue.toWatch),
      unknown: withFace(queue.unknown),
      caughtUp: queue.caughtUp.length,
      upcoming: withFace(queue.upcoming),
      recentlyWatched: withFace(queue.recentlyWatched),
      sequels: withFace(queue.sequels).map(s => ({ ...s, afterTitle: face(s.afterId).title })),
      airingFetchedAt: fetchedAts.length ? Math.max(...fetchedAts) : null,
    });
  } catch (error) {
    console.error('Error building the watch queue:', error);
    return res.status(500).json({ error: 'Failed to build the watch queue' });
  }
}
