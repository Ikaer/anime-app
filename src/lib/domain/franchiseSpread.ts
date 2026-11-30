/**
 * « Franchises dispersées » on the tier board: which visible titles belong to a
 * franchise whose entries sit on more than one score.
 *
 * Pure and client-safe; the franchise keys come from `GET /api/anime/franchise-keys`
 * (grouped over the whole catalog, sequel/prequel scope).
 *
 * Rules, each of which fails silently if dropped:
 * - **The spread is over the VISIBLE entries**, so the toggle composes with the
 *   filters: under « TV » only, a franchise whose film alone disagrees is not spread.
 * - **Only real scores count** (`> 0`). An unrated entry or one marked « À revoir » /
 *   « Sans avis » is no disagreement — but it IS returned with its franchise, since
 *   rating it is part of normalizing.
 * - **Sub-tier decimals count**: 8.0 and 8.5 are two rungs, so a franchise split
 *   across them is spread (the owner's call — normalizing includes the rungs).
 *   Callers pass the decimal the board shows, intent-marked titles as 0.
 */
export function spreadFranchiseIds(
  ids: readonly string[],
  keyOf: (id: string) => string | undefined,
  scoreOf: (id: string) => number,
): Set<string> {
  const members = new Map<string, string[]>();
  const scores = new Map<string, Set<number>>();
  for (const id of ids) {
    const key = keyOf(id);
    if (!key) continue;
    if (!members.has(key)) { members.set(key, []); scores.set(key, new Set()); }
    members.get(key)!.push(id);
    const s = scoreOf(id);
    if (s > 0) scores.get(key)!.add(Math.round(s * 10));
  }
  const out = new Set<string>();
  for (const [key, list] of members) {
    if (scores.get(key)!.size < 2) continue;
    for (const id of list) out.add(id);
  }
  return out;
}
