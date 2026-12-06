/**
 * Process-wide state, shared by the API bundle and the page bundle.
 *
 * In a production Next build the API routes and the SSR pages each get their
 * own instance of every module (measured — `perf.ts` tags its lines with which
 * one). A module-level cache therefore exists TWICE: the parse cache held the
 * ~40 MB catalog once per bundle, and after any slice write each bundle paid its
 * own row rebuild — on the NAS the detail page's first view after a sync sat on
 * a ~2 s assembly the API side had already done, sometimes plus a ~2 s re-parse.
 * Both bundles run in ONE Node process, so `globalThis` is the seam they share.
 *
 * Production only. In `next dev` a module is re-evaluated when its source
 * changes, and a cache held across that reload would keep serving rows built by
 * the old code until a slice happened to change.
 *
 * Only plain data belongs here — parsed JSON and the rows assembled from it.
 * Both bundles are compiled from the same source in the same build, so they
 * agree on its shape. Never a class instance, never a closure.
 */
const SHARED = process.env.NODE_ENV === 'production';

export function processShared<T>(key: string, init: () => T): T {
  if (!SHARED) return init();
  const g = globalThis as unknown as Record<symbol, unknown>;
  const sym = Symbol.for(`anime-app.${key}`);
  if (!(sym in g)) g[sym] = init();
  return g[sym] as T;
}
