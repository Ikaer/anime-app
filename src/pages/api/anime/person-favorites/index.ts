/**
 * The favourite people, for every ★ control and the /stats marker — one small
 * read the client hook (`usePersonFavorites`) fetches once per page.
 *
 * `pending` lists favourite SEIYUU whose filmography is not stored yet: until
 * it is, they reach the rankers only through the cast slice (≈ the owner's own
 * list), so the UI can say "still loading" rather than look like it did
 * nothing. A staff kind is never pending — its credits are already catalog-wide.
 */
import type { NextApiRequest, NextApiResponse } from 'next';
import { getPersonFavorites } from '@/lib/reco/personFavorites';
import { getAllAnilistSeiyuu } from '@/lib/store';

export default function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', ['GET']);
    return res.status(405).end(`Method ${req.method} Not Allowed`);
  }
  const favorites = getPersonFavorites();
  const voices = favorites.filter(f => f.kinds.includes('seiyuu'));
  const filmographies = voices.length ? getAllAnilistSeiyuu() : {};
  res.status(200).json({
    favorites,
    pending: voices.filter(f => !filmographies[String(f.id)]).map(f => f.id),
  });
}
