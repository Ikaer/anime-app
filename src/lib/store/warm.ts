import path from 'path';
import { DATA_PATH, readJsonFile, setWriteListener } from '@/lib/store/jsonStore';
import { perfLog } from '@/lib/store/perf';

/**
 * Rebuild the caches right after the store changes, instead of making the next
 * visitor wait for it.
 *
 * Every cache here invalidates on a file's mtime, which is correct and lazy: the
 * nightly sync, a rating, a MAL or AniList pull all rewrite slices, and the
 * FIRST request afterwards re-parses them and reassembles ~27k rows. On the NAS
 * that is 2-5 s, and the request that pays it is whichever one comes first —
 * typically opening an anime page, which then shows nothing for that long.
 *
 * So a write schedules a warm-up: re-parse every file that was written AND had
 * been read before (`wasCached` — a file nobody reads is not worth parsing),
 * then run the registered warmers, the row assembly first and the indexes built
 * on the rows after it. Each warmer is an ordinary cached read, so one that
 * finds nothing changed costs a few `stat`s.
 *
 * ⚠️ **Debounced on a QUIET period, trailing, with no max wait.** Writes come in
 * bursts — the nightly sync rewrites a dozen files over minutes, a rating writes
 * several slices then waits on SIMKL's lock, an AniList sweep rewrites a 26 MB
 * file every batch — and warming after each would parse that file over and over
 * for nobody. Waiting for `QUIET_MS` of silence warms once per burst. A request
 * arriving inside the window simply builds the rows itself, as before, and the
 * warm-up then finds them cached. No overlap is possible: the warm-up is
 * synchronous on the one event loop, like the reads it replaces.
 *
 * The warm-up blocks the event loop for as long as the rebuild takes (~2-5 s on
 * the NAS) — the same time the next request would have spent, moved to a moment
 * when, most of the time, nobody is waiting.
 *
 * Only inside the Next server: a `node scripts/*.js` run writing the store must
 * neither schedule timers nor do work nobody will read.
 */

const ENABLED = process.env.NEXT_RUNTIME === 'nodejs';

/** Silence required after the last write before warming. */
const QUIET_MS = 3000;

interface Warmer {
  name: string;
  run: () => void;
}

const warmers: Warmer[] = [];
const pending = new Set<string>();
let timer: ReturnType<typeof setTimeout> | null = null;

/**
 * Registers a warm-up step, run in registration order after the re-parse.
 * Idempotent by name. Registered at module scope by the module that owns the
 * cache, so a warmer exists only in a bundle that has loaded that module — i.e.
 * one that will actually read the cache.
 */
export function addWarmer(name: string, run: () => void): void {
  if (warmers.some(w => w.name === name)) return;
  warmers.push({ name, run });
}

function runWarm(): void {
  timer = null;
  const files = [...pending];
  pending.clear();
  const t0 = performance.now();
  for (const file of files) readJsonFile<unknown>(file, null);
  const parsedMs = performance.now() - t0;
  const steps: Record<string, number> = {};
  for (const w of warmers) {
    const s = performance.now();
    try {
      w.run();
    } catch (error) {
      console.error(`[warm] ${w.name} failed:`, error);
    }
    steps[w.name] = Math.round(performance.now() - s);
  }
  perfLog('warm', {
    files: files.map(f => path.relative(DATA_PATH, f)),
    parseMs: Math.round(parsedMs),
    steps,
    ms: Math.round(performance.now() - t0),
  });
}

function onWrite(filePath: string, wasCached: boolean): void {
  if (!ENABLED || !wasCached) return;
  pending.add(filePath);
  if (timer) clearTimeout(timer);
  timer = setTimeout(runWarm, QUIET_MS);
  timer.unref?.();
}

setWriteListener(onWrite);
