/**
 * The scrobble core — "I watched episode N of this canonical title" — shared by
 * `POST /api/anime/animes/[id]/scrobble` and the Plex webhook, so every reporter
 * goes through ONE door. Two writes, in this order:
 *
 * 1. **The log row** (`user/watch_log.json`), whatever the personal state does
 *    with it — a rewatch of an old episode is still a viewing.
 * 2. **The personal state**, through `writePersonal` like every other edit, so
 *    MAL / AniList / local follow (`scrobbleDecision` says what changes).
 *
 * ⚠️ **A duplicate writes NOTHING, on either side** — the first report already
 * did the personal write (Plex and the extension can both see one viewing).
 *
 * ⚠️ While SIMKL is connected it stays FIRST in personal precedence and is
 * score-only as a writer, so the progress written here does not show as the
 * effective one until SIMKL catches up (or is disconnected).
 *
 * ⚠️ **Every outcome is logged to the `scrobble` channel**, a rejection above
 * all: a reporter is a machine nobody watches, so a rejection returned to it and
 * nowhere else would be a viewing silently lost.
 *
 * Server-only.
 */
import { getAnimeByCanonicalId } from '@/lib/store';
import { writePersonal } from '@/lib/providers/writers';
import { recordWatchEvent } from './watchLog';
import { scrobbleDecision, type WatchSource } from '@/lib/domain/watchLog';
import { getEffectiveProgress, getEffectiveStatus, getPrimaryTitle } from '@/lib/domain/animeUtils';
import { appendLog } from '@/lib/config/connectionLog';
import { getAiringStore } from '@/lib/providers/anilist/airing';
import { airedState } from '@/lib/domain/airing';

export interface ScrobbleResult {
  /** HTTP status a route should answer with. */
  status: 200 | 404 | 422;
  body: Record<string, unknown>;
}

/** `at` is an ISO instant, already validated by the caller. */
export async function scrobble(
  canonicalId: string,
  event: { episode: number; at: string; source: WatchSource },
  now = Date.now()
): Promise<ScrobbleResult> {
  const record = getAnimeByCanonicalId(canonicalId);
  if (!record) return { status: 404, body: { error: 'Anime not found' } };

  const { episode, at, source } = event;
  const next = airedState(record.catalog, getAiringStore()[canonicalId]?.episodes, Math.floor(now / 1000)).next;
  const decision = scrobbleDecision(
    {
      nextEpisode: next?.episode,
      status: getEffectiveStatus(record),
      progress: getEffectiveProgress(record),
      airingStatus: record.catalog.airingStatus,
      numEpisodes: record.catalog.numEpisodes,
    },
    episode
  );
  const title = getPrimaryTitle(record);
  const detail = { id: canonicalId, title, episode, source, at };
  if (decision.kind === 'reject') {
    console.warn(`[scrobble] rejected ${title} ep ${episode} (${source}): ${decision.reason}`);
    appendLog('scrobble', 'error', `Scrobble rejected — ${title} ep ${episode}: ${decision.reason}`, detail);
    return { status: 422, body: { error: decision.reason } };
  }

  const logged = recordWatchEvent(canonicalId, { episode, at, source });
  if (!logged) {
    appendLog('scrobble', 'info', `Scrobble ignored (duplicate) — ${title} ep ${episode}`, detail);
    return { status: 200, body: { logged: false, duplicate: true } };
  }

  if (decision.kind === 'logOnly') {
    appendLog('scrobble', 'info', `Scrobble logged — ${title} ep ${episode} (personal state unchanged)`, detail);
    return { status: 200, body: { logged: true, personal: null } };
  }

  const { outcomes } = await writePersonal(canonicalId, decision.patch);
  const failed = Object.entries(outcomes).filter(([, o]) => o && !o.ok).map(([p]) => p);
  appendLog(
    'scrobble',
    failed.length ? 'error' : 'success',
    `Scrobble — ${title} ep ${episode}${failed.length ? ` (failed on ${failed.join(', ')})` : ''}`,
    { ...detail, patch: decision.patch, outcomes }
  );
  return { status: 200, body: { logged: true, personal: decision.patch, outcomes } };
}
