import type { NextApiRequest, NextApiResponse } from 'next';
import { getAnimeByCanonicalId, isCanonicalId } from '@/lib/store';
import {
  getStreamMappings, getStreamPending, removePending, removeStreamMapping, setStreamMapping, streamCandidates,
} from '@/lib/user/streamMappings';
import { scrobble, scrobbleRejection } from '@/lib/user/scrobble';
import { mapEpisode, suggestOffset } from '@/lib/domain/streamMapping';
import { getPrimaryTitle, posterUrl } from '@/lib/domain/animeUtils';
import { getTitleLanguage } from '@/lib/config/settings';
import { appendLog } from '@/lib/config/connectionLog';

/**
 * The page `/stream-mappings` reads and writes through here.
 *
 * - GET `?candidates=<key>` → the candidates for an already-confirmed mapping
 *   (its editor on the page), ranked like a pending season's.
 * - GET → `{ pending, mappings }`: every season waiting for the owner, with its
 *   held episodes, ranked candidates and a proposed offset; and every confirmed
 *   mapping with the title it points at.
 * - POST `{ key, canonicalId, offset? }` → confirms (or corrects a confirmed one —
 *   an edit moves only what comes NEXT; episodes already recorded on the old
 *   title stay there), then REPLAYS the held
 *   episodes of that key through `scrobble()` in viewing order, and drops them.
 *   A held episode the title would refuse makes it a 422 with `code`, nothing saved.
 * - DELETE `?key=` forgets a mapping (the next episode asks again);
 *   DELETE `?pending=` drops a pending season WITH its held episodes.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const titleLang = getTitleLanguage();
  if (req.method === 'GET' && typeof req.query.candidates === 'string') {
    const m = getStreamMappings()[req.query.candidates];
    return res.json({ candidates: m ? streamCandidates(m) : [] });
  }
  if (req.method === 'GET') {
    const pending = Object.values(getStreamPending())
      .sort((a, b) => Date.parse(b.lastSeenAt) - Date.parse(a.lastSeenAt))
      .map(p => ({ ...p, suggestedOffset: suggestOffset(p.firstEpisode), candidates: streamCandidates(p) }));
    const mappings = Object.entries(getStreamMappings())
      .map(([key, m]) => {
        const r = getAnimeByCanonicalId(m.canonicalId);
        return {
          key, ...m,
          title: r ? getPrimaryTitle(r, titleLang) : null,
          poster: r ? posterUrl(r.catalog) : undefined,
          year: r?.catalog.startSeason?.year,
          mediaType: r?.catalog.mediaType,
        };
      })
      .sort((a, b) => Date.parse(b.confirmedAt) - Date.parse(a.confirmedAt));
    return res.json({ pending, mappings });
  }

  if (req.method === 'POST') {
    const b = (req.body ?? {}) as { key?: unknown; canonicalId?: unknown; offset?: unknown };
    if (typeof b.key !== 'string' || !/^(crunchyroll|adn):/.test(b.key)) return res.status(400).json({ error: 'Invalid key' });
    if (typeof b.canonicalId !== 'string' || !isCanonicalId(b.canonicalId) || !getAnimeByCanonicalId(b.canonicalId)) {
      return res.status(404).json({ error: 'Unknown anime' });
    }
    const offset = b.offset === undefined ? 0 : Number(b.offset);
    if (!Number.isInteger(offset) || offset < 0) return res.status(400).json({ error: 'Invalid offset' });
    const held = getStreamPending()[b.key];
    // ⚠️ Refused BEFORE anything is saved when a held episode would bounce off the
    // title (a finished show's rewatch onto its unaired sequel, an offset past the
    // run): saving would drop the held viewings AND point every later episode of
    // the season at a title that refuses them. The owner picks again instead.
    for (const item of held?.items ?? []) {
      const local = mapEpisode({ offset }, item.episode);
      if (local === null) continue;
      const rejected = scrobbleRejection(b.canonicalId, local);
      if (rejected) {
        return res.status(422).json({
          error: rejected.reason, code: rejected.code, episode: item.episode, local, limit: rejected.limit,
        });
      }
    }
    // An edit of a confirmed mapping has nothing held: keep the site's names it had.
    const prior = getStreamMappings()[b.key];
    const seriesTitle = held?.seriesTitle ?? prior?.seriesTitle;
    const seasonTitle = held?.seasonTitle ?? prior?.seasonTitle;
    const mapping = {
      canonicalId: b.canonicalId,
      offset,
      ...(seriesTitle ? { seriesTitle } : {}),
      ...(seasonTitle ? { seasonTitle } : {}),
      confirmedAt: new Date().toISOString(),
    };
    setStreamMapping(b.key, mapping);

    const replayed: unknown[] = [];
    for (const item of held?.items ?? []) {
      const local = mapEpisode(mapping, item.episode);
      if (local === null) {
        replayed.push({ episode: item.episode, error: 'before the mapped title (offset)' });
        continue;
      }
      const r = await scrobble(b.canonicalId, { episode: local, at: item.at, source: 'extension' });
      replayed.push({ episode: item.episode, local, status: r.status, ...r.body });
    }
    removePending(b.key);
    return res.json({ ok: true, replayed });
  }

  if (req.method === 'DELETE') {
    if (typeof req.query.pending === 'string') {
      const held = getStreamPending()[req.query.pending];
      const removed = removePending(req.query.pending);
      if (removed) {
        appendLog('scrobble', 'info', `Extension — ${held?.seriesTitle ?? req.query.pending}: ${held?.items.length ?? 0} held episode(s) dismissed, never recorded`,
          { key: req.query.pending, episodes: held?.items.map(i => i.episode) });
      }
      return res.json({ removed });
    }
    const key = typeof req.query.key === 'string' ? req.query.key : '';
    return res.json({ removed: removeStreamMapping(key) });
  }

  res.setHeader('Allow', ['GET', 'POST', 'DELETE']);
  return res.status(405).json({ error: `Method ${req.method} not allowed` });
}
