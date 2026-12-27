import type { NextApiRequest, NextApiResponse } from 'next';
import { getAnimeByCanonicalId, isCanonicalId } from '@/lib/store';
import { ensureFullSchedule } from '@/lib/providers/anilist/airing';
import { getWatchLog, recordWatchEvents, removeWatchEvents } from '@/lib/user/watchLog';
import { scrobble } from '@/lib/user/scrobble';
import { writePersonal } from '@/lib/providers/writers';
import { airedState } from '@/lib/domain/airing';
import { airDateLookup } from '@/lib/domain/airDates';
import { buildEpisodeStrip, isMarkAllWhen, markAllDecision, planMarkAll, unmarkDecision } from '@/lib/domain/episodeStrip';
import { getEffectiveProgress, getEffectiveStatus, getPrimaryTitle } from '@/lib/domain/animeUtils';
import { appendLog } from '@/lib/config/connectionLog';

/**
 * The detail page's episode strip (`domain/episodeStrip.ts` has the rules).
 *
 * - GET → `{ episodes, aired, total, next, lastAiredAt, progress }`. Asks
 *   AniList for the title's full schedule the first time (`ensureFullSchedule`),
 *   so a finished show gets its air dates too.
 * - POST `{ mark: n }` → a scrobble dated now, `source: 'app'` — the same door
 *   as Plex and the extension.
 * - POST `{ unmark: n }` → drops episode n's log rows, and the progress back to
 *   n − 1 when it covered n.
 * - POST `{ all: true, when?: 'airDate' | 'undated', dryRun? }` → the progress
 *   up to what has aired. `airDate` also logs each newly ticked episode at its
 *   air date (`planMarkAll`), one write, one log line; `undated` (the default)
 *   writes no row. `dryRun` answers the plan — `{ events, undated }` — and
 *   writes nothing (the page's confirm).
 * - POST `{ none: true }` → every log row of the title, and the progress to 0.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const id = String(req.query.id ?? '');
  if (!isCanonicalId(id)) return res.status(400).json({ error: 'Invalid id' });
  const record = getAnimeByCanonicalId(id);
  if (!record) return res.status(404).json({ error: 'Anime not found' });

  const now = Date.now();
  const entry = await ensureFullSchedule(record, now);
  const facts = { airingStatus: record.catalog.airingStatus, numEpisodes: record.catalog.numEpisodes };
  const state = airedState(facts, entry?.episodes, Math.floor(now / 1000));

  if (req.method === 'GET') {
    const progress = getEffectiveProgress(record);
    return res.json({
      episodes: buildEpisodeStrip({
        progress,
        log: getWatchLog()[id] ?? [],
        aired: state.aired,
        total: facts.numEpisodes && facts.numEpisodes > 0 ? facts.numEpisodes : undefined,
        next: state.next,
        schedule: entry?.episodes ?? [],
      }),
      aired: state.aired,
      total: facts.numEpisodes || null,
      next: state.next ?? null,
      lastAiredAt: state.lastAiredAt ?? null,
      progress: progress ?? 0,
    });
  }

  if (req.method === 'POST') {
    const b = (req.body ?? {}) as { mark?: unknown; unmark?: unknown; all?: unknown; none?: unknown; when?: unknown; dryRun?: unknown };
    const personal = { status: getEffectiveStatus(record), progress: getEffectiveProgress(record) };

    if (b.mark !== undefined) {
      const r = await scrobble(id, { episode: Number(b.mark), at: new Date(now).toISOString(), source: 'app' }, now);
      return res.status(r.status).json(r.body);
    }
    if (b.unmark !== undefined) {
      const n = Number(b.unmark);
      if (!Number.isInteger(n) || n < 1) return res.status(400).json({ error: 'Invalid episode' });
      const removed = removeWatchEvents(id, n);
      const patch = unmarkDecision(personal, n);
      const outcomes = patch ? (await writePersonal(id, patch, { loggedByCaller: true })).outcomes : null;
      appendLog('scrobble', 'info', `Unticked — ${getPrimaryTitle(record)} ep ${n}`, { id, episode: n, removed, patch });
      return res.json({ removed, personal: patch, outcomes });
    }
    if (b.all === true) {
      const when = b.when ?? 'undated';
      if (!isMarkAllWhen(when)) return res.status(400).json({ error: 'when must be airDate or undated' });
      const patch = markAllDecision(personal, { ...facts, aired: state.aired, nextEpisode: state.next?.episode });
      if (!patch) return res.status(422).json({ error: 'No aired episode is known' });
      const plan = when === 'airDate'
        ? planMarkAll(
            { progress: personal.progress, log: getWatchLog()[id] ?? [], aired: state.aired },
            airDateLookup(record.catalog, entry?.episodes ?? []),
            now
          )
        : { events: [], undated: 0 };
      if (b.dryRun === true) return res.json(plan);

      // Rows first, then the personal state — `scrobble()`'s order.
      const dated = plan.events.length ? recordWatchEvents(id, plan.events) : 0;
      const { outcomes } = await writePersonal(id, patch, { loggedByCaller: when === 'airDate' });
      if (when === 'airDate') {
        const first = plan.events[0], last = plan.events[plan.events.length - 1];
        appendLog('scrobble', 'success',
          `Marked all — ${getPrimaryTitle(record)}: ${dated} episode(s) logged at air date${first ? ` (ep ${first.episode} → ${last.episode})` : ''}, ${plan.undated} undated`,
          { id, dated, undated: plan.undated, patch });
      }
      return res.json({ personal: patch, outcomes, dated });
    }
    if (b.none === true) {
      const removed = removeWatchEvents(id);
      const patch = { progress: 0, ...(personal.status === 'completed' ? { status: 'watching' as const } : {}) };
      const { outcomes } = await writePersonal(id, patch, { loggedByCaller: true });
      appendLog('scrobble', 'info', `Unticked every episode — ${getPrimaryTitle(record)}`, { id, removed });
      return res.json({ removed, personal: patch, outcomes });
    }
    return res.status(400).json({ error: 'Expected mark, unmark, all or none' });
  }

  res.setHeader('Allow', ['GET', 'POST']);
  return res.status(405).json({ error: `Method ${req.method} not allowed` });
}
