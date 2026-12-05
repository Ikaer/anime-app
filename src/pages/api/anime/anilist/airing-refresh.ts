import { NextApiRequest, NextApiResponse } from 'next';
import { refreshAiringSchedules } from '@/lib/providers/anilist/airing';

/**
 * POST /api/anime/anilist/airing-refresh — refresh the per-episode air times now
 * instead of waiting for the cron's `anilistAiring` step. Awaited, not
 * fire-and-forget: a run is a handful of AniList requests. Ungated, like every
 * AniList catalog action (the role is anonymous).
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', ['POST']);
    return res.status(405).json({ error: `Method ${req.method} not allowed` });
  }
  const result = await refreshAiringSchedules();
  return res.status(result.ok ? 200 : 502).json(result);
}
