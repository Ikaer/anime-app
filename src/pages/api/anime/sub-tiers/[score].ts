/**
 * PUT one score's full rung layout, TOP rung first: `{ rungs: string[][] }`.
 * The server renumbers every title of the layout (`applyLayout`) and answers
 * with the whole new store.
 *
 * ⚠️ It does NOT check each title's current score — see `applyLayout`: a
 * cross-score drop sends this before the score write has landed. The read-side
 * staleness rule is the guard. `hide.ts`'s shape otherwise: a `user/`
 * annotation with no remote to fan out to.
 */
import type { NextApiRequest, NextApiResponse } from 'next';
import { isCanonicalId } from '@/lib/store';
import { MAX_RUNGS } from '@/lib/domain/subTiers';
import { setSubTierLayout } from '@/lib/user/subTiers';

export default function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'PUT') {
    res.setHeader('Allow', ['PUT']);
    return res.status(405).end(`Method ${req.method} Not Allowed`);
  }

  const score = Number(req.query.score);
  if (!Number.isInteger(score) || score < 1 || score > 10) {
    return res.status(400).json({ error: 'score must be an integer from 1 to 10' });
  }

  const rungs = (req.body ?? {}).rungs;
  const valid = Array.isArray(rungs)
    && rungs.every(r => Array.isArray(r) && r.every(id => typeof id === 'string' && isCanonicalId(id)));
  if (!valid) {
    return res.status(400).json({ error: 'rungs must be an array of arrays of canonical ids' });
  }
  if ((rungs as string[][]).filter(r => r.length > 0).length > MAX_RUNGS) {
    return res.status(400).json({ error: `at most ${MAX_RUNGS} rungs per score` });
  }

  try {
    res.status(200).json({ subTiers: setSubTierLayout(score, rungs as string[][]) });
  } catch (error) {
    console.error(`Error setting sub-tiers for score ${score}:`, error);
    res.status(500).json({ error: 'Internal Server Error' });
  }
}
