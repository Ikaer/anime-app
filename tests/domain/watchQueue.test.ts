/**
 * The watch queue's three pure halves — `domain/airing.ts`, `domain/watchLog.ts`,
 * `domain/watchQueue.ts`.
 *
 * Every rule here fails SILENTLY: the daily page renders fine and simply says
 * the wrong thing — an episode announced that never comes, an airing show
 * reading "nothing to watch", Plex's absolute numbering completing the wrong
 * cour, a stray old episode undoing a week of progress, a backlog title
 * re-entering the queue as a "premiere". Each test was verified by breaking the
 * line it guards.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { airedState, mergeAiringWindow, type AiringStore } from '@/lib/domain/airing';
import { appendWatchEvent, completionPatch, scrobbleDecision, DUPLICATE_WINDOW_MS } from '@/lib/domain/watchLog';
import { buildWatchQueue } from '@/lib/domain/watchQueue';
import { buildRelationIndex } from '@/lib/domain/relations';
import type { AnimeRecord } from '@/models/anime';

const DAY = 86400;

test('a refreshed window REPLACES what it covers: a cancelled slot leaves, history stays', () => {
  const stored = [
    { episode: 1, airingAt: 100 },  // before the window — history, kept
    { episode: 2, airingAt: 1000 }, // inside — re-timed by the fresh fetch
    { episode: 3, airingAt: 1700 }, // inside — no longer announced, must go
  ];
  const fresh = [{ episode: 2, airingAt: 1200 }];
  assert.deepEqual(mergeAiringWindow(stored, fresh, { from: 500, to: 2000 }), [
    { episode: 1, airingAt: 100 },
    { episode: 2, airingAt: 1200 },
  ]);
});

test('an episode that moved across the window edge is taken from the fresh fetch, once', () => {
  const stored = [{ episode: 5, airingAt: 3000 }]; // stored past `to`, then pulled forward
  const fresh = [{ episode: 5, airingAt: 1500 }];
  assert.deepEqual(mergeAiringWindow(stored, fresh, { from: 500, to: 2000 }), [{ episode: 5, airingAt: 1500 }]);
});

test('aired count: schedule while airing, numEpisodes once finished, null when unknown — never 0', () => {
  const eps = [{ episode: 39, airingAt: 100 }, { episode: 40, airingAt: 200 }, { episode: 41, airingAt: 900 }];
  const airing = airedState({ airingStatus: 'currently_airing', numEpisodes: 52 }, eps, 500);
  assert.equal(airing.aired, 40, 'absolute episode numbers: a short window still counts a long run');
  assert.deepEqual(airing.next, { episode: 41, airingAt: 900 });

  // Finished with only the tail captured (or nothing at all): the catalog count wins.
  assert.equal(airedState({ airingStatus: 'finished_airing', numEpisodes: 12 }, [{ episode: 3, airingAt: 1 }], 500).aired, 12);
  assert.equal(airedState({ airingStatus: 'finished_airing', numEpisodes: 12 }, undefined, 500).aired, 12);

  // On a break: nothing aired inside the window, the next episode announced.
  assert.equal(airedState({ airingStatus: 'currently_airing' }, [{ episode: 1181, airingAt: 900 }], 500).aired, 1180);
  assert.equal(airedState({ airingStatus: 'not_yet_aired' }, [{ episode: 1, airingAt: 900 }], 500).aired, 0);

  assert.equal(airedState({ airingStatus: 'not_yet_aired' }, undefined, 500).aired, 0);
  assert.equal(airedState({ airingStatus: 'currently_airing', numEpisodes: 12 }, undefined, 500).aired, null);
});

test('scrobble: an episode past a known count is rejected, never clamped into a completion', () => {
  const d = scrobbleDecision({ status: 'watching', progress: 11, airingStatus: 'finished_airing', numEpisodes: 12 }, 30);
  assert.equal(d.kind, 'reject');
});

test('scrobble: an airing show with no count is capped by its schedule', () => {
  // MAL leaves num_episodes at 0 while a show airs — the count guard alone protects nothing there.
  assert.equal(scrobbleDecision({ status: 'watching', progress: 8, airingStatus: 'currently_airing', nextEpisode: 10 }, 99).kind, 'reject');
  // The next scheduled episode itself passes (early stream, another timezone).
  assert.equal(scrobbleDecision({ status: 'watching', progress: 8, airingStatus: 'currently_airing', nextEpisode: 10 }, 10).kind, 'write');
});

test('scrobble: a title with nothing out takes its premiere at most, whatever count it announces', () => {
  // A finished show's rewatch confirmed onto its announced sequel: no schedule, no count.
  const golden = { status: 'plan_to_watch', progress: 0, airingStatus: 'not_yet_aired', aired: 0 };
  assert.equal(scrobbleDecision(golden, 20).kind, 'reject', 'it would put the sequel "in progress" at ep 20');
  // An announced count does not lift it — 20 is within 24 and still impossible.
  assert.equal(scrobbleDecision({ ...golden, numEpisodes: 24 }, 20).kind, 'reject');
  // Premiere day with the catalog still saying unaired until tonight's sync: ep 1 passes.
  assert.deepEqual(scrobbleDecision(golden, 1), { kind: 'write', patch: { progress: 1, status: 'watching' } });
  // Unknown is not "nothing out": an airing show with no schedule is not capped by this.
  assert.equal(scrobbleDecision({ status: 'watching', progress: 3, airingStatus: 'currently_airing', aired: null }, 5).kind, 'write');
});

test('scrobble: progress never goes down, and completed is never touched', () => {
  assert.deepEqual(scrobbleDecision({ status: 'watching', progress: 7, numEpisodes: 12 }, 3), { kind: 'logOnly' });
  assert.deepEqual(scrobbleDecision({ status: 'completed', progress: 12, numEpisodes: 12 }, 4), { kind: 'logOnly' });
  // Resuming an on-hold show from an earlier episode keeps the progress, flips the status.
  assert.deepEqual(scrobbleDecision({ status: 'on_hold', progress: 7, numEpisodes: 12 }, 3), {
    kind: 'write', patch: { progress: 7, status: 'watching' },
  });
});

test('scrobble: the last episode completes only a run that is over', () => {
  assert.deepEqual(scrobbleDecision({ status: 'watching', progress: 11, airingStatus: 'finished_airing', numEpisodes: 12 }, 12), {
    kind: 'write', patch: { progress: 12, status: 'completed' },
  });
  // Airing: 12 may be the planned count, or the finale may not have aired.
  assert.deepEqual(scrobbleDecision({ status: 'watching', progress: 11, airingStatus: 'currently_airing', numEpisodes: 12 }, 12), {
    kind: 'write', patch: { progress: 12 },
  });
  // Finale night: the catalog still says airing, the schedule shows the last episode out.
  const finale = { status: 'watching', progress: 11, airingStatus: 'currently_airing', numEpisodes: 12, aired: 12 };
  assert.deepEqual(scrobbleDecision(finale, 12), { kind: 'write', patch: { progress: 12, status: 'completed' } });
  // Not out yet, or a 13th announced: the count is not the end of the run.
  assert.deepEqual(scrobbleDecision({ ...finale, aired: 11, nextEpisode: 12 }, 12), { kind: 'write', patch: { progress: 12 } });
  assert.deepEqual(scrobbleDecision({ ...finale, nextEpisode: 13 }, 12), { kind: 'write', patch: { progress: 12 } });
  // Unstatused → watching.
  assert.deepEqual(scrobbleDecision({}, 1), { kind: 'write', patch: { progress: 1, status: 'watching' } });
});

test('catch-up: a fully seen run left watching is completed, a rewatch or a gap is not', () => {
  const ev = (episode: number, day: number) => ({ episode, at: new Date(Date.UTC(2026, 11, day)).toISOString(), source: 'extension' as const });
  const over = { status: 'watching', airingStatus: 'finished_airing', numEpisodes: 3 };
  const done = { status: 'completed', progress: 3 };
  assert.deepEqual(completionPatch({ ...over, progress: 3 }, []), done, 'the counter alone is enough');
  assert.deepEqual(completionPatch({ ...over, progress: 2 }, [ev(2, 1), ev(3, 8)]), done, 'counter set back, finale logged');
  assert.equal(completionPatch({ ...over, progress: 2 }, [ev(2, 1)]), null, 'the finale is not seen');
  assert.equal(completionPatch({ ...over, progress: 1 }, [ev(1, 1), ev(3, 8)]), null, 'episode 2 is missing');
  // Rewatch: the whole run is in the log, the latest viewing is an early episode.
  assert.equal(completionPatch({ ...over, progress: 3 }, [ev(1, 1), ev(2, 2), ev(3, 3), ev(1, 20)]), null);
  assert.equal(completionPatch({ ...over, progress: 3, rewatching: true }, []), null);
  // Still airing with nothing to say the count is real; and the owner's own words stand.
  assert.equal(completionPatch({ ...over, airingStatus: 'currently_airing', progress: 3 }, []), null);
  assert.equal(completionPatch({ status: 'watching', airingStatus: 'finished_airing', progress: 3 }, []), null, 'unknown count');
  assert.equal(completionPatch({ ...over, status: 'on_hold', progress: 3 }, []), null);
  assert.equal(completionPatch({ ...over, status: 'dropped', progress: 3 }, []), null);
});

test('log: the same episode reported twice within the window is one viewing; days apart is a rewatch', () => {
  const t0 = Date.parse('2026-12-01T20:00:00Z');
  const first = appendWatchEvent({}, 'a_1', { episode: 3, at: new Date(t0).toISOString(), source: 'plex' });
  assert.equal(first.added, true);
  const dup = appendWatchEvent(first.log, 'a_1', { episode: 3, at: new Date(t0 + 60_000).toISOString(), source: 'extension' });
  assert.equal(dup.added, false);
  assert.equal(dup.log, first.log, 'a duplicate returns the log untouched — nothing to write');
  const rewatch = appendWatchEvent(first.log, 'a_1', { episode: 3, at: new Date(t0 + DUPLICATE_WINDOW_MS + 1).toISOString(), source: 'app' });
  assert.equal(rewatch.added, true);
  assert.equal(first.log.a_1.length, 1, 'never mutates its input (shared parse cache)');
});

function rec(id: string, status: string | undefined, progress: number, catalog: Partial<AnimeRecord['catalog']>): AnimeRecord {
  return {
    id,
    crosswalk: {},
    catalog: { title: id, ...catalog } as AnimeRecord['catalog'],
    personal: { status, progress } as AnimeRecord['personal'],
    sources: {},
    provenance: { catalog: {}, personal: {} },
  } as AnimeRecord;
}

test('queue: a premiere is decided off the schedule, so a backlog title never re-enters', () => {
  const now = Date.parse('2026-12-05T12:00:00Z');
  const nowSec = now / 1000;
  const records = [
    rec('a_new', 'plan_to_watch', 0, { airingStatus: 'currently_airing' }),
    // Long-finished backlog title — no schedule; must not be a "premiere".
    rec('a_old', 'plan_to_watch', 0, { airingStatus: 'finished_airing', numEpisodes: 12 }),
    // A show whose ep 1 aired months ago and is still airing — not a premiere either.
    rec('a_late', 'plan_to_watch', 0, { airingStatus: 'currently_airing' }),
    rec('a_airing', 'watching', 2, { airingStatus: 'currently_airing' }), // no schedule: unknown
  ];
  const airing: AiringStore = {
    a_new: { anilistId: 1, fetchedAt: now, episodes: [{ episode: 1, airingAt: nowSec - 3 * DAY }, { episode: 2, airingAt: nowSec + 4 * DAY }] },
    a_late: { anilistId: 2, fetchedAt: now, episodes: [{ episode: 1, airingAt: nowSec - 90 * DAY }, { episode: 13, airingAt: nowSec - DAY }] },
  };
  const q = buildWatchQueue(records, airing, {}, now);
  assert.deepEqual(q.toWatch.map(i => i.id), ['a_new']);
  assert.equal(q.toWatch[0].premiere, true);
  assert.deepEqual(q.unknown.map(i => i.id), ['a_airing'], 'an unknown count is listed as unknown, not as caught up');
  assert.deepEqual(q.upcoming.map(i => [i.id, i.episode]), [['a_new', 2]]);
});

test('queue: a logged episode counts as progress, or the next-episode button never advances under SIMKL', () => {
  const now = Date.parse('2026-12-05T12:00:00Z');
  const nowSec = now / 1000;
  const records = [rec('a_w', 'watching', 2, { airingStatus: 'currently_airing' })];
  const airing: AiringStore = {
    a_w: { anilistId: 1, fetchedAt: now, episodes: [{ episode: 4, airingAt: nowSec - DAY }, { episode: 5, airingAt: nowSec + 6 * DAY }] },
  };
  const log = { a_w: [{ episode: 3, at: '2026-12-04T20:00:00Z', source: 'app' as const }] };
  const q = buildWatchQueue(records, airing, log, now);
  assert.equal(q.toWatch[0].progress, 3);
  assert.equal(q.toWatch[0].behind, 1);
});

function withRelations(r: AnimeRecord, anilistId: number, rels: { id: number; relationType: string }[]): AnimeRecord {
  return { ...r, crosswalk: { anilist: anilistId }, sources: { anilist: { relations: rels } } } as unknown as AnimeRecord;
}

test('sequels: the next season of a RECENT completion, out and unstarted — never a side story, an unaired one or an old completion', () => {
  const now = Date.parse('2026-12-05T12:00:00Z');
  const recent = '2026-12-01T20:00:00Z';
  const records = [
    withRelations(rec('a_s1', 'completed', 12, { airingStatus: 'finished_airing', numEpisodes: 12 }), 1,
      [{ id: 2, relationType: 'SEQUEL' }, { id: 3, relationType: 'SIDE_STORY' }, { id: 4, relationType: 'SEQUEL' }]),
    withRelations(rec('a_s2', undefined, 0, { airingStatus: 'finished_airing', numEpisodes: 12 }), 2, []),
    withRelations(rec('a_ova', undefined, 0, { airingStatus: 'finished_airing', numEpisodes: 1 }), 3, []),
    withRelations(rec('a_s3', undefined, 0, { airingStatus: 'not_yet_aired' }), 4, []),
    withRelations(rec('a_old', 'completed', 12, { airingStatus: 'finished_airing', numEpisodes: 12 }), 5, [{ id: 6, relationType: 'SEQUEL' }]),
    withRelations(rec('a_old2', undefined, 0, { airingStatus: 'finished_airing', numEpisodes: 12 }), 6, []),
  ];
  const log = {
    a_s1: [{ episode: 12, at: recent, source: 'plex' as const }],
    a_old: [{ episode: 12, at: '2026-09-01T20:00:00Z', source: 'plex' as const }],
  };
  const q = buildWatchQueue(records, {}, log, now, buildRelationIndex(records));
  assert.deepEqual(q.sequels.map(s => [s.id, s.afterId]), [['a_s2', 'a_s1']]);
  // Without an index the section is simply empty — callers that do not ask pay nothing.
  assert.deepEqual(buildWatchQueue(records, {}, log, now).sequels, []);
});

test('sequels: a sequel already started is not offered — not even when only the log knows', () => {
  const now = Date.parse('2026-12-05T12:00:00Z');
  const records = [
    withRelations(rec('a_s1', 'completed', 12, { airingStatus: 'finished_airing', numEpisodes: 12 }), 1, [{ id: 2, relationType: 'SEQUEL' }]),
    withRelations(rec('a_s2', 'plan_to_watch', 0, { airingStatus: 'finished_airing', numEpisodes: 12 }), 2, []),
  ];
  const log = {
    a_s1: [{ episode: 12, at: '2026-12-01T20:00:00Z', source: 'plex' as const }],
    a_s2: [{ episode: 1, at: '2026-12-02T20:00:00Z', source: 'app' as const }],
  };
  assert.deepEqual(buildWatchQueue(records, {}, log, now, buildRelationIndex(records)).sequels, []);
});
