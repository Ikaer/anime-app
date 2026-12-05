import { NextApiRequest, NextApiResponse } from 'next';
import { isCanonicalId } from '@/lib/store';
import { scrobble } from '@/lib/user/scrobble';
import { WATCH_SOURCES, type WatchSource } from '@/lib/domain/watchLog';

/** A report this far in the future is a clock bug, not a viewing. */
const FUTURE_TOLERANCE_MS = 5 * 60 * 1000;

/**
 * POST /api/anime/animes/[id]/scrobble — "I watched episode N of this title".
 * Body `{ episode, at?, source? }`; `at` is an ISO instant (default now),
 * `source` one of `WATCH_SOURCES` (default `app`).
 *
 * The door for reporters that resolve their own title to a canonical id (the
 * browser extension). The logic — log row, then `writePersonal`, duplicates and
 * rejections logged — is `@/lib/user/scrobble`, shared with the Plex webhook.
 * A rejected episode (past a known count) is 422 and writes nothing.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const { id } = req.query;
  const canonicalId = typeof id === 'string' ? id : '';

  if (req.method !== 'POST') {
    res.setHeader('Allow', ['POST']);
    return res.status(405).json({ error: `Method ${req.method} not allowed` });
  }
  if (!isCanonicalId(canonicalId)) return res.status(400).json({ error: 'Invalid anime id' });

  const body = (req.body ?? {}) as { episode?: unknown; at?: unknown; source?: unknown };
  const episode = typeof body.episode === 'number' ? body.episode : Number(body.episode);
  const source = (body.source ?? 'app') as WatchSource;
  if (!WATCH_SOURCES.includes(source)) return res.status(400).json({ error: 'Invalid source' });

  const now = Date.now();
  let at = new Date(now).toISOString();
  if (body.at !== undefined) {
    const parsed = typeof body.at === 'string' ? Date.parse(body.at) : NaN;
    if (!Number.isFinite(parsed)) return res.status(400).json({ error: 'Invalid `at` — expected an ISO instant' });
    if (parsed > now + FUTURE_TOLERANCE_MS) return res.status(400).json({ error: '`at` is in the future' });
    at = new Date(parsed).toISOString();
  }

  try {
    const result = await scrobble(canonicalId, { episode, at, source }, now);
    return res.status(result.status).json(result.body);
  } catch (error) {
    console.error('Error recording a watched episode:', error);
    return res.status(500).json({ error: 'Failed to record the watched episode' });
  }
}
