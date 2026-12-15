/**
 * « Tu l'as repris ? » — `domain/resumePrompts.ts` and the `dropped` branch of
 * `scrobbleDecision`.
 *
 * Every rule here fails SILENTLY. The live case that motivated it: a show
 * dropped at 18:21, the episode being watched dated 18:27 by Crunchyroll and
 * reported at 18:34, and the drop undone on MAL and AniList with nothing on
 * screen to say so. Each test was verified by breaking the line it guards.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scrobbleDecision } from '@/lib/domain/watchLog';
import { addResumePrompt, resumePatch, resumeQuestions, type ResumePrompts } from '@/lib/domain/resumePrompts';

test('scrobble: a dropped title is never put back to watching by a report — it asks', () => {
  // The live case: dropped at 5/12, episode 6 reported.
  assert.deepEqual(scrobbleDecision({ status: 'dropped', progress: 5, numEpisodes: 12, airingStatus: 'finished_airing' }, 6), { kind: 'askResume' });
  // An older episode, and the last one of a finished show, ask too — never complete on their own.
  assert.deepEqual(scrobbleDecision({ status: 'dropped', progress: 7, numEpisodes: 12 }, 3), { kind: 'askResume' });
  assert.deepEqual(scrobbleDecision({ status: 'dropped', progress: 11, numEpisodes: 12, airingStatus: 'finished_airing' }, 12), { kind: 'askResume' });
  // The guards still come first: an impossible episode is rejected, not asked about.
  assert.equal(scrobbleDecision({ status: 'dropped', progress: 5, numEpisodes: 12 }, 30).kind, 'reject');
  // Every other status keeps resuming: playing an on-hold or planned show IS resuming it.
  assert.deepEqual(scrobbleDecision({ status: 'on_hold', progress: 5, numEpisodes: 12 }, 6), { kind: 'write', patch: { progress: 6, status: 'watching' } });
  assert.deepEqual(scrobbleDecision({ status: 'plan_to_watch', progress: 0, numEpisodes: 12 }, 1), { kind: 'write', patch: { progress: 1, status: 'watching' } });
});

test('prompt: each episode once, ascending; the newest viewing names the date and the reporter', () => {
  const empty: ResumePrompts = {};
  const one = addResumePrompt(empty, 'a_1', { episode: 7, at: '2026-12-14T18:00:00Z', source: 'extension' });
  assert.deepEqual(empty, {}, 'never mutates — the store hands every reader the same object');
  const two = addResumePrompt(one, 'a_1', { episode: 6, at: '2026-12-14T17:00:00Z', source: 'plex' });
  assert.deepEqual(two.a_1, { episodes: [6, 7], at: '2026-12-14T18:00:00Z', source: 'extension' },
    'an OLDER viewing reported late adds its episode but does not take over the date');
  const three = addResumePrompt(two, 'a_1', { episode: 7, at: '2026-12-15T09:00:00Z', source: 'plex' });
  assert.deepEqual(three.a_1, { episodes: [6, 7], at: '2026-12-15T09:00:00Z', source: 'plex' });
});

test('answer: it decides the status only — the progress follows the highest episode either way', () => {
  const dropped = { status: 'dropped', progress: 5, numEpisodes: 12, airingStatus: 'finished_airing' };
  assert.deepEqual(resumePatch(dropped, [6], true), { progress: 6, status: 'watching' });
  assert.deepEqual(resumePatch(dropped, [6, 8], false), { progress: 8 }, '« Non » keeps the drop, moves the progress');
  assert.equal(resumePatch(dropped, [3], false), null, '« Non » on an older episode writes nothing at all');
  assert.deepEqual(resumePatch({ ...dropped, progress: 7 }, [3], true), { progress: 7, status: 'watching' }, 'never down');
  // The last episode of a FINISHED show completes it; of an airing one it does not.
  assert.deepEqual(resumePatch(dropped, [11, 12], true), { progress: 12, status: 'completed' });
  assert.deepEqual(resumePatch({ ...dropped, airingStatus: 'currently_airing' }, [12], true), { progress: 12, status: 'watching' });
});

test('questions: only a title STILL dropped is asked about, newest viewing first', () => {
  const prompts: ResumePrompts = {
    a_old: { episodes: [2], at: '2026-12-10T10:00:00Z', source: 'plex' },
    a_new: { episodes: [6], at: '2026-12-14T17:27:49Z', source: 'extension' },
    a_moot: { episodes: [4], at: '2026-12-15T10:00:00Z', source: 'plex' },
    a_gone: { episodes: [1], at: '2026-12-15T11:00:00Z', source: 'plex' },
  };
  const states: Record<string, { status?: string; progress?: number; numEpisodes?: number }> = {
    a_old: { status: 'dropped', progress: 1, numEpisodes: 0 },
    a_new: { status: 'dropped', progress: 5, numEpisodes: 12 },
    // Set back to watching on the detail page: the question was answered there.
    a_moot: { status: 'watching', progress: 4 },
  };
  const qs = resumeQuestions(prompts, id => states[id]);
  assert.deepEqual(qs.map(q => q.id), ['a_new', 'a_old']);
  assert.deepEqual(qs[0], { id: 'a_new', episodes: [6], at: '2026-12-14T17:27:49Z', source: 'extension', progress: 5, numEpisodes: 12 });
  assert.equal(qs[1].numEpisodes, undefined, 'an unknown count is absent, never 0');
});
