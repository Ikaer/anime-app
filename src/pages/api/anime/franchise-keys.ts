import type { NextApiRequest, NextApiResponse } from 'next';
import { getAnimeForDisplay } from '@/lib/store';
import { getFranchiseIndex } from '@/lib/domain/franchise';
import { getEffectiveStatus } from '@/lib/domain/animeUtils';

/**
 * GET /api/anime/franchise-keys — which statused titles share a franchise.
 *
 * Feeds the tier board's « Franchises dispersées » toggle. One key per statused
 * title, and only for titles whose franchise holds at least two statused
 * entries — a franchise of one cannot be spread, so it is left out to keep the
 * payload to the few hundred ids that can.
 *
 * ⚠️ Grouped over the WHOLE catalog, never over the board's own rows. The board
 * fetches statused titles only, so a component built from them would split
 * S1 and S3 wherever the S2 between them is unwatched.
 *
 * ⚠️ Scope is `direct` (sequel/prequel), `franchise-component`'s reason: the
 * wide scope chains unrelated shows (Gundam, 131 entries), where a spread of
 * scores is no inconsistency at all. Side stories and films legitimately score
 * apart from their show; the question here is whether the SEASONS agree.
 *
 * The key is an arbitrary but stable member id — the client only compares keys.
 */
export interface FranchiseKeysResponse {
  keys: Record<string, string>;
}

export default function handler(req: NextApiRequest, res: NextApiResponse<FranchiseKeysResponse | string>) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', ['GET']);
    return res.status(405).end(`Method ${req.method} Not Allowed`);
  }
  const all = getAnimeForDisplay();
  const index = getFranchiseIndex(all, 'direct');
  const keys: Record<string, string> = {};
  const done = new Set<AnimeRecordGroup>();
  for (const group of index.values()) {
    if (done.has(group)) continue;
    done.add(group);
    const statused = group.filter(r => !!getEffectiveStatus(r));
    if (statused.length < 2) continue;
    const key = group[0].id;
    for (const r of statused) keys[r.id] = key;
  }
  res.status(200).json({ keys });
}

type AnimeRecordGroup = ReturnType<typeof getFranchiseIndex> extends Map<string, infer G> ? G : never;
