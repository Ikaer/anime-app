/**
 * The assembled-row cache, in its own module purely to keep `slices.ts` and
 * `record.ts` acyclic.
 *
 * `record.ts` fills it; every slice writer in `slices.ts` invalidates it. If the
 * cache lived in `record.ts` (where it is used) the writers would have to import
 * back from it, and `record.ts` already imports every slice reader — so the two
 * files would be mutually recursive. Holding two module-level variables here
 * costs nothing and makes the dependency arrows point one way.
 *
 * The invalidation is belt-and-braces, not the primary mechanism: rows are keyed
 * on the IDENTITY of the parsed slices (jsonStore's parse cache returns the same
 * object until the file's mtime/size changes), so a write from ANOTHER bundle
 * still rebuilds these rows. The explicit clear only covers the same-bundle case
 * one tick sooner. (In production the cache is one per process anyway — below.)
 *
 * Server-only (the values it holds come from `fs` reads).
 */

import { AnimeRecord } from '@/models/anime';
import { processShared } from '@/lib/store/processShared';

/**
 * One per process in production, shared by the API and page bundles — see
 * `processShared`. Before, each bundle rebuilt its own copy after every slice
 * write, so the first detail page after a sync paid a ~2 s assembly on the NAS
 * that the API side had already done.
 */
interface RowCacheState {
  rows: AnimeRecord[] | null;
  inputs: readonly unknown[] | null;
  /**
   * The inputs of the last build, kept through `invalidateRecordCache` — for the
   * perf log's "why did this rebuild", never for a cache decision.
   */
  lastBuiltInputs: readonly unknown[] | null;
}
const state = processShared<RowCacheState>('rowCache', () => ({ rows: null, inputs: null, lastBuiltInputs: null }));

/** Cached rows if every cache input is reference-identical to last time, else null. */
export function getCachedRows(inputs: readonly unknown[]): AnimeRecord[] | null {
  const { rows, inputs: cachedInputs } = state;
  if (!rows || !cachedInputs) return null;
  if (inputs.length !== cachedInputs.length) return null;
  return inputs.every((v, i) => v === cachedInputs[i]) ? rows : null;
}

export function setCachedRows(rows: AnimeRecord[], inputs: readonly unknown[]): void {
  state.rows = rows;
  state.inputs = inputs;
  state.lastBuiltInputs = inputs;
}

/**
 * Positions of the inputs that differ from the last build. `null` when this
 * module instance has never built — a cold start rather than a change. An empty
 * array means nothing moved and the rebuild came from an explicit invalidation.
 */
export function changedCacheInputs(inputs: readonly unknown[]): number[] | null {
  const last = state.lastBuiltInputs;
  if (!last) return null;
  return inputs.flatMap((v, i) => (v === last[i] ? [] : [i]));
}

/** Called by every slice write in `slices.ts` (except the cast one — see there). */
export function invalidateRecordCache(): void {
  state.rows = null;
  state.inputs = null;
}
