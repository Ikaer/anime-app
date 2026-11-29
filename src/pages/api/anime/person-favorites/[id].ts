/**
 * Star / unstar one person (AniList staff id) for one kind — `seiyuu`, or a
 * staff craft family (`staffMusic`…). `seed-mute.ts`' shape: a `user/`
 * annotation with no remote to fan out to.
 *
 * POST `{ name, kind }` adds the kind; DELETE `?kind=` removes it (and the
 * person with their last kind); DELETE with no kind removes the person.
 *
 * ⚠️ Starring a SEIYUU also starts the filmography fetch, fire-and-forget. That
 * is what makes the favourite reach the rankers at all: without it the index
 * has only the cast slice, which covers the owner's own list and almost no
 * unseen title (see `reco/favPeople.ts`). Not awaited — a prolific seiyuu is
 * ~60s of throttled AniList paging — and a failure is retried by the cron's
 * `seiyuuFavorites` step. A staff kind needs no fetch: production credits are
 * already catalog-wide.
 */
import type { NextApiRequest, NextApiResponse } from 'next';
import { addPersonFavorite, removePersonFavorite } from '@/lib/reco/personFavorites';
import { isPersonKind } from '@/lib/reco/favPeople';
import { getOrFetchSeiyuuFilmography } from '@/lib/providers/anilist/seiyuu';

export default function handler(req: NextApiRequest, res: NextApiResponse) {
  const staffId = Number(req.query.id);
  if (!Number.isInteger(staffId) || staffId <= 0) {
    return res.status(400).json({ error: 'Invalid staff ID' });
  }

  try {
    switch (req.method) {
      case 'POST': {
        const kind = req.body?.kind;
        if (!isPersonKind(kind)) return res.status(400).json({ error: 'Invalid kind' });
        const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
        addPersonFavorite(staffId, name, kind);
        if (kind === 'seiyuu') {
          void getOrFetchSeiyuuFilmography(staffId).then(r => {
            if (!r.ok) console.warn(`[person-favorite] filmography fetch failed for ${staffId}: ${r.error}`);
          });
        }
        return res.status(200).json({ ok: true });
      }
      case 'DELETE': {
        const kind = req.query.kind;
        if (kind !== undefined && !isPersonKind(kind)) return res.status(400).json({ error: 'Invalid kind' });
        removePersonFavorite(staffId, kind);
        return res.status(200).json({ ok: true });
      }
      default:
        res.setHeader('Allow', ['POST', 'DELETE']);
        return res.status(405).end(`Method ${req.method} Not Allowed`);
    }
  } catch (error) {
    console.error(`Error updating person favourite ${staffId}:`, error);
    return res.status(500).json({ error: 'Internal Server Error' });
  }
}
