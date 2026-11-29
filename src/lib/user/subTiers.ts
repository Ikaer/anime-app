/**
 * Sub-tiers store — `user/sub_tiers.json`, the decimal rungs inside a score on
 * `/tier` (docs/subTiers/DESIGN.md). The arithmetic is the client-safe
 * `@/lib/domain/subTiers`; this module only reads and writes the file.
 *
 * ⚠️ Durable user data, like `boxes.json`: a hand sort exists in exactly one
 * place and no provider can re-supply it.
 *
 * In `lib/user/`, not `lib/reco/`: nothing ranks on it today (any reco use is a
 * later, measured step — DESIGN §7). Off the seven-slice join, so a write here
 * changes no assembled row and does not invalidate the row cache.
 */
import { dataFile, readJsonFile, writeJsonFile } from '@/lib/store/jsonStore';
import { applyLayout, type SubTierStore } from '@/lib/domain/subTiers';

const SUB_TIERS_FILE = dataFile('user/sub_tiers.json');

export function getSubTiers(): SubTierStore {
  return readJsonFile<SubTierStore>(SUB_TIERS_FILE, {});
}

/**
 * Renumber one score from its full layout (TOP rung first). Returns the new
 * store. Throws past `MAX_RUNGS`. Synchronous read-modify-write, so two calls
 * in one process cannot interleave.
 */
export function setSubTierLayout(score: number, layout: string[][]): SubTierStore {
  const next = applyLayout(getSubTiers(), score, layout);
  writeJsonFile(SUB_TIERS_FILE, next);
  return next;
}
