/**
 * GET /api/anime/watch-queue — the daily "what is out to watch" read: episodes
 * out and unwatched, what airs next, what was last watched, and the sequels
 * of recent completions waiting to be started, and « Tu l'as repris ? » — the
 * dropped titles a reporter saw an episode of (`domain/resumePrompts.ts`).
 * Computed by the pure
 * `domain/watchQueue.ts` over the record, `catalog/anilist_airing.json` and
 * `user/watch_log.json`; this route only projects titles and posters.
 *
 * Network-free: it reads whatever the last airing refresh stored (the cron, or
 * `POST /api/anime/anilist/airing-refresh`), and TMDB's home releases for films. `airingFetchedAt` says how old that is.
 *
 * Also the contract a second app (a TV-series tracker composing one daily page)
 * would read, which is why every item carries its own title and poster rather
 * than an id to resolve elsewhere.
 */
import { NextApiRequest, NextApiResponse } from 'next';
import { getAnimeForDisplay } from '@/lib/store';
import { getEffectiveProgress, getEffectiveStatus, getPrimaryTitle, posterUrl } from '@/lib/domain/animeUtils';
import { getTitleLanguage } from '@/lib/config/settings';
import { buildWatchQueue } from '@/lib/domain/watchQueue';
import { getAiringStore } from '@/lib/providers/anilist/airing';
import { getFilmReleases } from '@/lib/providers/tmdb/films';
import { getWatchLog } from '@/lib/user/watchLog';
import { buildRelationIndex } from '@/lib/domain/relations';
import { resumeQuestions } from '@/lib/domain/resumePrompts';
import { getResumePrompts } from '@/lib/user/resumePrompts';
import type { AnimeRecord } from '@/models/anime';

export default function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', ['GET']);
    return res.status(405).json({ error: `Method ${req.method} not allowed` });
  }
  try {
    const records = getAnimeForDisplay();
    const airing = getAiringStore();
    const queue = buildWatchQueue(records, airing, getWatchLog(), Date.now(), buildRelationIndex(records), getFilmReleases());

    const titleLang = getTitleLanguage();
    const byId = new Map<string, AnimeRecord>(records.map(r => [r.id, r]));
    const face = (id: string) => {
      const r = byId.get(id);
      return r ? { title: getPrimaryTitle(r, titleLang), picture: posterUrl(r.catalog), mediaType: r.catalog.mediaType } : {};
    };
    const withFace = <T extends { id: string }>(items: T[]) => items.map(i => ({ ...i, ...face(i.id) }));
    const resume = resumeQuestions(getResumePrompts(), id => {
      const r = byId.get(id);
      return r && {
        status: getEffectiveStatus(r),
        progress: getEffectiveProgress(r),
        numEpisodes: r.catalog.numEpisodes,
      };
    });

    const fetchedAts = Object.values(airing).map(e => e.fetchedAt);
    return res.status(200).json({
      toWatch: withFace(queue.toWatch),
      unknown: withFace(queue.unknown),
      caughtUp: queue.caughtUp.length,
      upcoming: withFace(queue.upcoming),
      recentlyWatched: withFace(queue.recentlyWatched),
      sequels: withFace(queue.sequels).map(s => ({ ...s, afterTitle: face(s.afterId).title })),
      waitingFilms: withFace(queue.waitingFilms),
      resume: withFace(resume),
      airingFetchedAt: fetchedAts.length ? Math.max(...fetchedAts) : null,
    });
  } catch (error) {
    console.error('Error building the watch queue:', error);
    return res.status(500).json({ error: 'Failed to build the watch queue' });
  }
}
