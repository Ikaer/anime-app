/**
 * GET the whole sub-tier store (`user/sub_tiers.json`, a few KB) for `/tier`.
 * Writes go through `sub-tiers/[score]`.
 */
import type { NextApiRequest, NextApiResponse } from 'next';
import { getSubTiers } from '@/lib/user/subTiers';

export default function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', ['GET']);
    return res.status(405).end(`Method ${req.method} Not Allowed`);
  }
  res.status(200).json({ subTiers: getSubTiers() });
}
