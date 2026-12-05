import { NextApiRequest, NextApiResponse } from 'next';
import { getAnimeByCanonicalId, isCanonicalId } from '@/lib/store';
import { writePersonal } from '@/lib/providers/writers';
import { recordWatchEvent } from '@/lib/user/watchLog';
import { scrobbleDecision, WATCH_SOURCES, type WatchSource } from '@/lib/domain/watchLog';
import { getEffectiveProgress, getEffectiveStatus, getPrimaryTitle } from '@/lib/domain/animeUtils';
import { appendLog } from '@/lib/config/connectionLog';
import { getAiringStore } from '@/lib/providers/anilist/airing';
import { airedState } from '@/lib/domain/airing';

/** A report this far in the future is a clock bug, not a viewing. */
const FUTURE_TOLERANCE_MS = 5 * 60 * 1000;

/**
 * POST /api/anime/animes/[id]/scrobble — "I watched episode N of this title".
 * Body `{ episode, at?, source? }`; `at` is an ISO instant (default now),
 * `source` one of `WATCH_SOURCES` (default `app`).
 *
 * The one door every watch reporter goes through — the Plex webhook and the
 * browser extension resolve their own title to a canonical id first, then call
 * this. Two writes, in this order:
 *
 * 1. **The log row** (`user/watch_log.json`), whatever the personal state does
 *    with it — a rewatch of an old episode is still a viewing.
 * 2. **The personal state**, through `writePersonal` like every other edit, so
 *    MAL / AniList / local follow (`scrobbleDecision` says what changes).
 *
 * ⚠️ **A duplicate writes NOTHING, on either side** — not just no log row. A
 * second report of the same episode within the duplicate window is the same
 * viewing reported twice; the first report already did the personal write.
 *
 * ⚠️ While SIMKL is connected it stays FIRST in personal precedence and is
 * score-only as a writer, so the progress written here does not show as the
 * effective progress until SIMKL catches up on its own (or is disconnected).
 * The outcomes map reports SIMKL's `unsupported` dimensions honestly.
 *
 * A rejected episode (past a known count) is 422 and writes nothing: that is a
 * numbering mismatch in the reporter, and the reporter is where it gets fixed.
 *
 * ⚠️ **Every outcome is logged to the `scrobble` channel** of the connection log
 * (and the server console), the 422 above all: a reporter is a machine — a Plex
 * webhook nobody watches — so a rejection returned to it and nowhere else would
 * be a viewing silently lost. The log is where a missing episode is explained.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const { id } = req.query;
  const canonicalId = typeof id === 'string' ? id : '';

  if (req.method !== 'POST') {
    res.setHeader('Allow', ['POST']);
    return res.status(405).json({ error: `Method ${req.method} not allowed` });
  }
  if (!isCanonicalId(canonicalId)) return res.status(400).json({ error: 'Invalid anime id' });

  const body = (req.body ?? {}) as { episode?: unknown; at?: unknown; source?: unknown };
  const episode = typeof body.episode === 'number' ? body.episode : Number(body.episode);
  const source = (body.source ?? 'app') as WatchSource;
  if (!WATCH_SOURCES.includes(source)) return res.status(400).json({ error: 'Invalid source' });

  const now = Date.now();
  let at = new Date(now).toISOString();
  if (body.at !== undefined) {
    const parsed = typeof body.at === 'string' ? Date.parse(body.at) : NaN;
    if (!Number.isFinite(parsed)) return res.status(400).json({ error: 'Invalid `at` — expected an ISO instant' });
    if (parsed > now + FUTURE_TOLERANCE_MS) return res.status(400).json({ error: '`at` is in the future' });
    at = new Date(parsed).toISOString();
  }

  const record = getAnimeByCanonicalId(canonicalId);
  if (!record) return res.status(404).json({ error: 'Anime not found' });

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
    return res.status(422).json({ error: decision.reason });
  }

  try {
    const logged = recordWatchEvent(canonicalId, { episode, at, source });
    if (!logged) {
      appendLog('scrobble', 'info', `Scrobble ignored (duplicate) — ${title} ep ${episode}`, detail);
      return res.status(200).json({ logged: false, duplicate: true });
    }

    if (decision.kind === 'logOnly') {
      appendLog('scrobble', 'info', `Scrobble logged — ${title} ep ${episode} (personal state unchanged)`, detail);
      return res.status(200).json({ logged: true, personal: null });
    }

    const { outcomes } = await writePersonal(canonicalId, decision.patch);
    const failed = Object.entries(outcomes).filter(([, o]) => o && !o.ok).map(([p]) => p);
    appendLog(
      'scrobble',
      failed.length ? 'error' : 'success',
      `Scrobble — ${title} ep ${episode}${failed.length ? ` (failed on ${failed.join(', ')})` : ''}`,
      { ...detail, patch: decision.patch, outcomes }
    );
    return res.status(200).json({ logged: true, personal: decision.patch, outcomes });
  } catch (error) {
    console.error('Error recording a watched episode:', error);
    return res.status(500).json({ error: 'Failed to record the watched episode' });
  }
}
