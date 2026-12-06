import type { NextApiRequest, NextApiResponse } from 'next';
import { getAnimeForDisplay, isCanonicalId } from '@/lib/store';
import { addWarmer } from '@/lib/store/warm';
import { getTitleLanguage } from '@/lib/config/settings';
import { buildRelationIndex } from '@/lib/domain/relations';
import { computeDetailContext, warmDetailContext } from '@/lib/domain/detailContext';

/**
 * The catalog-wide half of an anime page (similar by credits, relations, staff
 * affinity, franchise size) — see `domain/detailContext.ts` for why it is not in
 * the page's `getServerSideProps`.
 *
 * Registers its indexes with the post-write warm-up, so after a sync they are
 * rebuilt in the background with the rows rather than on the next page view.
 */
addWarmer('detailContext', () => warmDetailContext(getAnimeForDisplay()));

export default function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', ['GET']);
    return res.status(405).json({ error: `Method ${req.method} not allowed` });
  }
  const id = typeof req.query.id === 'string' ? req.query.id : '';
  if (!isCanonicalId(id)) return res.status(400).json({ error: 'Invalid anime id' });

  const rows = getAnimeForDisplay();
  // The row out of the same array (memoized index), not a separate assembly.
  const anime = buildRelationIndex(rows).byCanonical.get(id);
  if (!anime) return res.status(404).json({ error: 'Not found' });

  return res.status(200).json(computeDetailContext(anime, rows, getTitleLanguage()));
}
