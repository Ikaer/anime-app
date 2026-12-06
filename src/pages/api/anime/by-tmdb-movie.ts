import type { NextApiRequest, NextApiResponse } from 'next';
import { buildCrosswalkIndexes, getAnimeByCanonicalId } from '@/lib/store';
import { getTitleLanguage } from '@/lib/config/settings';
import { getMappingIndex } from '@/lib/providers/plex/mapping';
import { resolveMovie } from '@/lib/domain/animeMapping';
import { getEffectiveScore, getEffectiveStatus, getPrimaryTitle, getRatingIntent } from '@/lib/domain/animeUtils';

/**
 * GET /api/anime/by-tmdb-movie?ids=149,372058 — which TMDB MOVIE ids are anime
 * this app owns, for tv-show-app (a sibling app on the NAS). The owner's anime
 * films sit in Plex's general `Movies` library, so both apps log a viewing; the
 * score and status of an anime film are owned HERE, and tv-show-app shows them
 * read-only through this route.
 *
 * Resolution is the webhook's: Fribb's anime-lists (`themoviedb_id.movie`) →
 * AniList/MAL id → canonical id, resolve-only. ⚠️ TMDB movie ids only — a TMDB
 * tv id is a different id space and may collide.
 *
 * Response: `{ known: { [tmdbMovieId]: AnimeFilm } }`; an id absent from `known`
 * is not an anime this app has. Read-only, open CORS (LAN boundary, like every
 * route here) so tv-show-app's browser may call it as well as its server.
 */
export interface AnimeFilm {
  id: string;
  title: string;
  score: number | null;
  status: string | null;
  ratingIntent: string | null;
  path: string;
}

const MAX_IDS = 500;

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (req.method !== 'GET') {
    res.setHeader('Allow', ['GET']);
    return res.status(405).json({ error: `Method ${req.method} not allowed` });
  }
  const raw = typeof req.query.ids === 'string' ? req.query.ids : '';
  const ids = [...new Set(raw.split(',').map(s => Number(s.trim())).filter(n => Number.isInteger(n) && n > 0))];
  if (!ids.length) return res.status(400).json({ error: 'ids: comma-separated TMDB movie ids' });
  if (ids.length > MAX_IDS) return res.status(400).json({ error: `at most ${MAX_IDS} ids` });

  try {
    const { index, fetchedAt } = await getMappingIndex();
    const { byAnilist, byMal } = buildCrosswalkIndexes();
    const titleLang = getTitleLanguage();
    const known: Record<string, AnimeFilm> = {};
    for (const tmdb of ids) {
      const hit = resolveMovie(index, tmdb);
      if (!hit) continue;
      const id = (hit.anilist !== undefined ? byAnilist.get(hit.anilist) : undefined)
        ?? (hit.mal !== undefined ? byMal.get(hit.mal) : undefined);
      const record = id ? getAnimeByCanonicalId(id) : undefined;
      if (!id || !record) continue;
      known[String(tmdb)] = {
        id,
        title: getPrimaryTitle(record, titleLang),
        score: getEffectiveScore(record) || null,
        status: getEffectiveStatus(record) ?? null,
        ratingIntent: getRatingIntent(record) ?? null,
        path: `/anime/${id}`,
      };
    }
    return res.status(200).json({ known, mappingFetchedAt: fetchedAt });
  } catch (error) {
    return res.status(502).json({ error: error instanceof Error ? error.message : 'Unknown error' });
  }
}
