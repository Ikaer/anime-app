/**
 * POST /api/anime/animes/[id]/resume-prompt `{ resumed: boolean }` — the owner's
 * answer to « Tu l'as repris ? » on `/to-watch` (`domain/resumePrompts.ts`).
 *
 * « Oui » writes `watching` (or `completed`, the last episode of a finished
 * show) and the progress through `writePersonal`, like any edit; « Non » keeps
 * the drop and only moves the progress up if the viewing went past it. Either
 * way the question is cleared. 404 when there is no live question — the title
 * was never asked about, or is no longer `dropped`.
 */
import type { NextApiRequest, NextApiResponse } from 'next';
import { getAnimeByCanonicalId, isCanonicalId } from '@/lib/store';
import { writePersonal } from '@/lib/providers/writers';
import { clearResumePrompt, getResumePrompts } from '@/lib/user/resumePrompts';
import { resumePatch, resumeQuestions } from '@/lib/domain/resumePrompts';
import { getEffectiveProgress, getEffectiveStatus, getPrimaryTitle } from '@/lib/domain/animeUtils';
import { appendLog } from '@/lib/config/connectionLog';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', ['POST']);
    return res.status(405).json({ error: `Method ${req.method} not allowed` });
  }
  const id = String(req.query.id ?? '');
  if (!isCanonicalId(id)) return res.status(400).json({ error: 'Invalid id' });
  const resumed = (req.body ?? {}).resumed;
  if (typeof resumed !== 'boolean') return res.status(400).json({ error: 'Expected { resumed: boolean }' });

  const record = getAnimeByCanonicalId(id);
  if (!record) return res.status(404).json({ error: 'Anime not found' });
  const state = {
    status: getEffectiveStatus(record),
    progress: getEffectiveProgress(record),
    airingStatus: record.catalog.airingStatus,
    numEpisodes: record.catalog.numEpisodes,
  };
  const question = resumeQuestions(getResumePrompts(), q => (q === id ? state : undefined))[0];
  if (!question) {
    clearResumePrompt(id);
    return res.status(404).json({ error: 'No pending question for this title' });
  }

  const patch = resumePatch(state, question.episodes, resumed);
  const outcomes = patch ? (await writePersonal(id, patch, { loggedByCaller: true })).outcomes : null;
  clearResumePrompt(id);
  appendLog('scrobble', 'info',
    `Resume question — ${getPrimaryTitle(record)}: ${resumed ? 'resumed' : 'still dropped'}`,
    { id, episodes: question.episodes, patch, outcomes });
  return res.json({ personal: patch, outcomes });
}
