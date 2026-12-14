/**
 * Sub-tiers — finer rungs inside one score on `/tier` (docs/subTiers/DESIGN.md).
 *
 * A rung is a DECIMAL inside its score: 8.0, 8.5, 8.9. Higher decimal = higher
 * rung. The value is ordinal ("top of my 8s"), never a score: it lives in
 * `user/sub_tiers.json`, never reaches a provider, and `getEffectiveScore` keeps
 * returning the integer.
 *
 * Pure and client-safe: `/tier` derives its rungs in the browser, the route
 * renumbers on the server, and both go through the functions below.
 *
 * ⚠️ Three rules here fail SILENTLY, and are pinned in
 * tests/domain/subTiers.test.ts:
 *  - a value is valid only while its floor is the title's CURRENT score — a
 *    title re-scored elsewhere must land at the bottom of its new score, not
 *    carry an 8.x into the 9s;
 *  - renumbering rewrites every value of the score but must keep their order;
 *  - rungs are derived from the WHOLE list, never the filtered view, or a filter
 *    hiding a rung's cards would delete the rung on the next write.
 */

/** canonical id → decimal value. Absent = the bare score (`s.0`, bottom rung). */
export type SubTierStore = Record<string, number>;

/** One decimal digit per score: `s.0` … `s.9`. */
export const MAX_RUNGS = 10;

/**
 * The value of rung `i` (0 = bottom) among `k` rungs of `score`: the score's
 * unit divided into `k` equal slices, so 2 rungs read `.0/.5`, 3 read
 * `.0/.3/.7`, 10 read `.0 … .9`. Not spread to `s.9`: with two rungs that made
 * the top one read "almost the next score" (10.9), which it is not. Computed in
 * tenths, so the result is an exact one-decimal number rather than `8.499999…`.
 */
export function rungValue(score: number, i: number, k: number): number {
  if (k <= 1) return score;
  const step = Math.round((10 * i) / k);
  return (score * 10 + step) / 10;
}

/**
 * A title's resolved decimal: its stored value while that value still belongs
 * to `score`, else the bare score. One reader, so the staleness rule cannot be
 * forgotten at a call site.
 */
export function resolveSubTier(id: string, score: number, store: SubTierStore): number {
  const v = store[id];
  if (typeof v !== 'number' || !Number.isFinite(v)) return score;
  const tenths = Math.round(v * 10);
  if (Math.floor(tenths / 10) !== score) return score;
  return tenths / 10;
}

/** A title's sub-tier as a reader outside `/tier` should SEE it, or `undefined`. */
export type SubTierOf = (id: string, score: number | null | undefined) => number | undefined;

/**
 * The sub-tier to SHOW off the board (the MCP): the resolved decimal on every
 * title whose score the owner has split into rungs, and `undefined` on a score
 * they have not — so a split row's bottom rung reads `8`, explicitly, while an
 * unsplit row reads nothing at all rather than repeating its score.
 *
 * ⚠️ Which scores are split is decided over the WHOLE store through `scoreOf`
 * (every title's CURRENT score), never over the titles being shown: a filtered
 * view holding only a split row's bottom rung would otherwise read as unsplit —
 * `deriveLayout`'s whole-list rule, from the reading side. And a stale value
 * (`resolveSubTier`'s floor rule) splits nothing, neither its old score nor its
 * new one, or one re-scored title would hang `subTier: 8` on every other 8.
 */
export function subTierReader(
  store: SubTierStore,
  scoreOf: (id: string) => number | null | undefined,
): SubTierOf {
  const split = new Set<number>();
  for (const id of Object.keys(store)) {
    const score = scoreOf(id);
    if (score == null || score <= 0) continue;
    if (resolveSubTier(id, score, store) !== score) split.add(score);
  }
  return (id, score) =>
    score == null || !split.has(score) ? undefined : resolveSubTier(id, score, store);
}

/**
 * The layout of one score, TOP rung first: ids grouped by resolved value. Pass
 * every title currently holding `score` — the whole list, not the visible one.
 */
export function deriveLayout(score: number, ids: readonly string[], store: SubTierStore): string[][] {
  const byValue = new Map<number, string[]>();
  for (const id of ids) {
    const v = resolveSubTier(id, score, store);
    const list = byValue.get(v);
    if (list) list.push(id);
    else byValue.set(v, [id]);
  }
  return [...byValue.entries()].sort((a, b) => b[0] - a[0]).map(([, list]) => list);
}

/**
 * The values a layout (TOP rung first) gives its titles. Empty rungs are
 * dropped before spacing — a placeholder rung the owner never filled must not
 * reserve a value — and an id listed twice keeps its first (highest) rung.
 * Throws past `MAX_RUNGS`, which one digit cannot represent.
 */
export function valuesFromLayout(score: number, layout: readonly (readonly string[])[]): Map<string, number> {
  const seen = new Set<string>();
  const rungs: string[][] = [];
  for (const rung of layout) {
    const fresh = rung.filter(id => !seen.has(id));
    fresh.forEach(id => seen.add(id));
    if (fresh.length > 0) rungs.push(fresh);
  }
  if (rungs.length > MAX_RUNGS) throw new Error(`at most ${MAX_RUNGS} rungs per score`);
  const k = rungs.length;
  const out = new Map<string, number>();
  rungs.forEach((rung, j) => {
    const value = rungValue(score, k - 1 - j, k);
    for (const id of rung) out.set(id, value);
  });
  return out;
}

/**
 * A new store with `layout` applied to `score`. A title landing on the bare
 * score has its entry DELETED rather than stored, so the file stays sparse.
 *
 * ⚠️ It does not check that a listed title currently holds `score`, on purpose:
 * a cross-score drop sends this layout while the score write is still waiting
 * in `/tier`'s serial queue (SIMKL's write lock can hold it for 20s), so the
 * server would see the OLD score and drop the very title being placed. The
 * read-side staleness rule in `resolveSubTier` is what keeps a wrong value
 * harmless instead.
 */
export function applyLayout(
  store: SubTierStore,
  score: number,
  layout: readonly (readonly string[])[],
): SubTierStore {
  const next: SubTierStore = { ...store };
  for (const [id, value] of valuesFromLayout(score, layout)) {
    if (value === score) delete next[id];
    else next[id] = value;
  }
  return next;
}
