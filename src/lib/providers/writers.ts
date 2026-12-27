/**
 * Personal-state **writer registry** (server-only). The write-side mirror of the
 * read-side per-provider extractors in [personalState.ts](personalState.ts): a
 * rating/status/progress edit fans out to every enabled writable provider and
 * returns a per-provider outcome map.
 *
 * Two phases, in this order:
 *   1. **Local-cache authority writes**, for every enabled writer. These bump
 *      whichever local slice feeds `getEffective*` under the current precedence,
 *      so a subsequent read — or a hung/failed remote — already reflects the edit.
 *   2. **Remote fan-out**, serial (SIMKL holds a 20s per-user write-lock and caps
 *      POSTs at 1 req/s), collecting a `WriteOutcome` per provider.
 *
 * **`status: null` is the one path that inverts that order** — see
 * `deletePersonal` below for why local-first is actively wrong for a removal.
 */
import type {
  AnimeRecord,
  AniListPersonalEntry,
  LocalPersonalEntry,
  MALPersonalEntry,
  ProvenanceSource,
  UserAnimeStatus,
} from '@/models/anime';
import {
  getAllAnime,
  getAllMalPersonal,
  upsertMalPersonal,
  removeMalPersonal,
  getAllSimklEntries,
  upsertSimklEntries,
  removeSimklEntries,
  getAllLocalEntries,
  upsertLocalEntries,
  removeLocalEntries,
  upsertAnilistPersonalEntries,
  removeAnilistPersonalEntries,
  getAnimeByCanonicalId,
  setRatingIntent,
} from '@/lib/store';
import { updateMalListStatus, deleteMalListEntry } from '@/lib/providers/mal/write';
import { pushSimklRating, pushSimklStatus, removeSimklEntry } from '@/lib/providers/simkl/write';
import { pushAnilistEntry, deleteAnilistEntry } from '@/lib/providers/anilist/write';
import { isPersonalWriterEnabled, isPushOnlyProvider } from '@/lib/providers/registry';
import { clearResumePrompt } from '@/lib/user/resumePrompts';
import { appendLog } from '@/lib/config/connectionLog';
import { describeListChange } from '@/lib/domain/logChannels';
import { getPrimaryTitle } from '@/lib/domain/animeUtils';
import {
  PROVIDER_CAPABILITIES,
  supportsDimension,
  type PersonalDimension,
} from '@/lib/providers/capabilities';

/**
 * The provider-neutral edit. `score` 0 clears the rating; `status: null` clears
 * the status.
 *
 * **`status: null` is not a status write — it removes the whole list entry** on
 * every provider, taking the score and progress with it. Hence it routes to
 * `deletePersonal` rather than the normal fan-out; it bypasses `narrowPatch`
 * (removal is not a *dimension*, so SIMKL's score-only declaration does not
 * exclude it from a removal); and it may not be combined with `score`/`progress`
 * — `personal.ts` rejects that combination rather than silently discarding them.
 */
export interface PersonalPatch {
  status?: UserAnimeStatus | null;
  score?: number;
  progress?: number;
}

export interface WriteOutcome {
  ok: boolean;
  /** Provider matched the title (SIMKL's `not_found` case). */
  matched?: boolean;
  /**
   * Dimensions of the patch this provider does not implement, and therefore did
   * NOT apply — read off the capability descriptor, never re-derived per writer.
   * SIMKL is the case: score-only, so a status or progress patch is discarded.
   *
   * `ok` stays true, because nothing failed: declining a dimension it never
   * claimed is a **partial** write, and the distinction the UI has to make is
   * *failed* vs *not applicable*.
   */
  unsupported?: PersonalDimension[];
  /** No dimension of the patch applied at all — the write never reached this
   *  provider, locally or remotely. Implies `unsupported` covers the whole patch. */
  skipped?: boolean;
  error?: string;
}

interface WriteContext {
  canonicalId: string;
  /** The assembled record — `undefined` for a title that has no assemblable
   *  row (a true local-only title with no `crosswalk.mal`). */
  record?: AnimeRecord;
}

/**
 * A writer carries no enablement of its own: "is this provider usable right
 * now?" is `isPersonalWriterEnabled` in [registry.ts](registry.ts) — the read
 * predicate `isPersonalProviderEnabled` plus a connected push-only provider.
 */
interface PersonalWriter {
  id: ProvenanceSource;
  /** Authority write into the local cache slice — sync, cannot fail on network. */
  writeLocal(ctx: WriteContext, patch: PersonalPatch): void;
  /** Remote push. Local writer is a no-op ({ ok: true }). */
  writeRemote(ctx: WriteContext, patch: PersonalPatch): Promise<WriteOutcome>;
  /**
   * Remove the provider's whole list entry. Every provider implements this
   * (they all declare `clearStatus`), but each normalizes its own "already
   * gone" — the three disagree completely, see the `delete*` functions.
   */
  deleteRemote(ctx: WriteContext): Promise<WriteOutcome>;
  /**
   * Drop the local slice entry. Called ONLY after `deleteRemote` reports
   * success — see `deletePersonal`.
   */
  deleteLocal(ctx: WriteContext): void;
}

/** The real MAL id for a record, coerced (crosswalk may carry it as a string). */
function malIdOf(record?: AnimeRecord): number | undefined {
  const raw = record?.crosswalk.mal ?? record?.sources.mal?.id;
  if (raw === undefined) return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
}

// ── MAL ──────────────────────────────────────────────────────────────────────
// Writes to BOTH the local MAL personal slice (`personal/mal.json`, the
// authority) and the MAL API.
const malWriter: PersonalWriter = {
  id: 'mal',
  writeLocal({ canonicalId }, patch) {
    // Only titles the MAL catalog holds get a MAL personal entry — a MAL-less
    // title has no business in the MAL slice (the local writer covers it).
    if (!getAllAnime()[canonicalId]) return;
    const existing = getAllMalPersonal()[canonicalId];
    const entry: MALPersonalEntry = existing
      ? { ...existing }
      : { status: '', score: 0, num_episodes_watched: 0, is_rewatching: false, updated_at: '' };
    if (patch.status !== undefined) entry.status = patch.status ?? '';
    if (patch.score !== undefined) entry.score = patch.score;
    if (patch.progress !== undefined) entry.num_episodes_watched = patch.progress;
    entry.updated_at = new Date().toISOString();
    upsertMalPersonal({ [canonicalId]: entry });
  },
  async writeRemote({ record }, patch) {
    if (patch.status === null) return { ok: false, error: 'MAL cannot clear a status (list removal only)' };
    const malId = malIdOf(record);
    if (malId === undefined) return { ok: false, error: 'No MAL id for this title' };
    try {
      await updateMalListStatus(malId, {
        status: patch.status,
        score: patch.score,
        num_episodes_watched: patch.progress,
      });
      return { ok: true, matched: true };
    } catch (e) {
      const error = e instanceof Error ? e.message : 'MAL write failed';
      console.error(`[personalWriters] MAL write failed for ${malId}:`, e);
      return { ok: false, error };
    }
  },
  async deleteRemote({ record }) {
    const malId = malIdOf(record);
    if (malId === undefined) return { ok: false, error: 'No MAL id for this title' };
    try {
      await deleteMalListEntry(malId);
      return { ok: true, matched: true };
    } catch (e) {
      const error = e instanceof Error ? e.message : 'MAL delete failed';
      console.error(`[personalWriters] MAL delete failed for ${malId}:`, e);
      return { ok: false, error };
    }
  },
  deleteLocal({ canonicalId }) {
    removeMalPersonal([canonicalId]);
  },
};

// ── SIMKL ──────────────────────────────────────────────────────────────────
// Two modes (`simklSyncMode`, read through `isPushOnlyProvider`):
//  - two-way: score-only by DECLARATION (`write: ['score']`) — `writePersonal`
//    narrows status/progress away and reports them `unsupported`. Bumps the
//    local SIMKL entry first (it is first in precedence), then pushes.
//  - push-only: status + score (`pushOnlyWrite`), and the local slice is never
//    touched. `personal/simkl.json` is then the frozen pre-log history (its
//    `watched_at` feeds /activity) and is out of precedence, so writing it
//    would only blur that history; a removal leaves it alone for the same reason.
const simklWriter: PersonalWriter = {
  id: 'simkl',
  writeLocal({ canonicalId }, patch) {
    if (isPushOnlyProvider('simkl')) return;
    if (patch.score === undefined) return;
    const entries = getAllSimklEntries();
    const entry = entries[canonicalId];
    if (!entry) return; // no local SIMKL entry to bump
    entry.score = patch.score > 0 ? patch.score : null;
    upsertSimklEntries([entry]);
  },
  async writeRemote({ record }, patch) {
    const malId = malIdOf(record);
    if (malId === undefined) return { ok: false, error: 'No MAL id for this title' };
    const opts = {
      simklId: record?.sources.simkl?.simkl_id,
      mediaType: record?.catalog.mediaType,
    };
    // Status first: moving an entry to `completed` on SIMKL marks its episodes
    // watched, and the rating then lands on an entry that exists.
    if (patch.status) {
      const result = await pushSimklStatus(malId, patch.status, opts);
      if (!result.ok) return { ok: false, matched: result.matched, error: result.error };
      // No pause before the rating: `simklPost` spaces every SIMKL POST itself.
    }
    if (patch.score !== undefined) {
      const result = await pushSimklRating(malId, patch.score, opts);
      return { ok: result.ok, matched: result.matched, error: result.error };
    }
    return { ok: true, matched: true };
  },
  // Removal is NOT narrowed away by the score-only `write` declaration: that
  // lists patch *dimensions*, and removing an entry is not one. In two-way mode
  // SIMKL has to participate — it is precedence rank 0, so an entry left behind
  // here would keep supplying a status after every other provider cleared
  // theirs. In push-only mode it participates because it mirrors the app.
  async deleteRemote({ record }) {
    const malId = malIdOf(record);
    if (malId === undefined) return { ok: false, error: 'No MAL id for this title' };
    const result = await removeSimklEntry(malId, {
      simklId: record?.sources.simkl?.simkl_id,
      mediaType: record?.catalog.mediaType,
    });
    return { ok: result.ok, matched: result.matched, error: result.error };
  },
  deleteLocal({ canonicalId }) {
    if (isPushOnlyProvider('simkl')) return;
    removeSimklEntries([canonicalId]);
  },
};

// ── AniList ──────────────────────────────────────────────────────────────────
// Full status/score/progress writer — `SaveMediaListEntry` is an upsert over all
// three. Keys off the ANILIST media id, not the MAL id (see anilist/write.ts),
// and falls back to a live idMal lookup when the crosswalk has no AniList id.
const anilistWriter: PersonalWriter = {
  id: 'anilist',
  writeLocal({ canonicalId, record }, patch) {
    const existing = record?.sources.anilistPersonal;
    // The slice is keyed on the AniList media id; with no existing entry and no
    // crosswalk id there's nothing well-formed to write, so skip the local
    // reflection and let the remote push (which resolves the id live) carry it.
    const anilistId = Number(existing?.anilist_id ?? record?.crosswalk.anilist);
    if (!Number.isFinite(anilistId) || anilistId <= 0) return;

    const next: AniListPersonalEntry = { ...existing, anilist_id: anilistId };
    if (patch.status !== undefined) next.status = patch.status ?? undefined;
    if (patch.score !== undefined) next.score = patch.score > 0 ? patch.score : undefined;
    if (patch.progress !== undefined) next.progress = patch.progress;
    upsertAnilistPersonalEntries({ [canonicalId]: next });
  },
  async writeRemote({ record }, patch) {
    return pushAnilistEntry(patch, {
      anilistId: record?.crosswalk.anilist ?? record?.sources.anilistPersonal?.anilist_id,
      malId: malIdOf(record),
    });
  },
  async deleteRemote({ record }) {
    // `entry_id` is a hint only — absent on entries written by push.ts's
    // reflectLocally, and stale after any delete/recreate. deleteAnilistEntry
    // re-resolves on a miss rather than failing.
    return deleteAnilistEntry({
      anilistId: record?.crosswalk.anilist ?? record?.sources.anilistPersonal?.anilist_id,
      malId: malIdOf(record),
      entryId: record?.sources.anilistPersonal?.entry_id,
    });
  },
  deleteLocal({ canonicalId }) {
    removeAnilistPersonalEntries([canonicalId]);
  },
};

// ── Local ────────────────────────────────────────────────────────────────────
// The write of last resort: an in-app slice, no external service. Merges the
// patch onto any existing entry (a score-only edit must not wipe status/progress
// — `upsertLocalEntries` replaces per key), and CREATES when none exists (a
// local-only title has no MAL slice). Always stamps `updated_at`.
const localWriter: PersonalWriter = {
  id: 'local',
  writeLocal({ canonicalId }, patch) {
    const existing = getAllLocalEntries()[canonicalId];
    const next: LocalPersonalEntry = {
      ...existing,
      updated_at: new Date().toISOString(),
    };
    if (patch.status !== undefined) next.status = patch.status ?? undefined;
    if (patch.score !== undefined) next.score = patch.score > 0 ? patch.score : undefined;
    if (patch.progress !== undefined) next.progress = patch.progress;
    upsertLocalEntries({ [canonicalId]: next });
  },
  async writeRemote() {
    return { ok: true }; // no remote — the local slice IS the store
  },
  async deleteRemote() {
    return { ok: true }; // no remote; deleteLocal below is the whole operation
  },
  deleteLocal({ canonicalId }) {
    removeLocalEntries([canonicalId]);
  },
};

const REGISTRY: readonly PersonalWriter[] = [malWriter, simklWriter, anilistWriter, localWriter];

export interface WritePersonalResult {
  /** Whether the title exists to be written (drives the endpoint's 404). */
  found: boolean;
  outcomes: Partial<Record<ProvenanceSource, WriteOutcome>>;
}

/** The dimensions this patch actually carries. `status: null` is still a status. */
function patchDimensions(patch: PersonalPatch): PersonalDimension[] {
  const dims: PersonalDimension[] = [];
  if (patch.status !== undefined) dims.push('status');
  if (patch.score !== undefined) dims.push('score');
  if (patch.progress !== undefined) dims.push('progress');
  return dims;
}

/**
 * Does this provider apply `dim` right now? Its declared `write`, or its
 * `pushOnlyWrite` while it is set to push-only.
 */
function writesDimension(id: ProvenanceSource, dim: PersonalDimension): boolean {
  if (isPushOnlyProvider(id)) {
    return PROVIDER_CAPABILITIES[id].personal?.pushOnlyWrite?.includes(dim) ?? false;
  }
  return supportsDimension(id, dim);
}

/**
 * The slice of a patch one provider will actually apply, per its declared
 * `write` dimensions. Narrowing here — once, from the descriptor — is what keeps
 * a writer from having to know its own capabilities, and what makes the
 * discarded remainder *reportable* instead of vanishing inside the writer.
 */
function narrowPatch(id: ProvenanceSource, patch: PersonalPatch): {
  applied: PersonalPatch;
  unsupported: PersonalDimension[];
} {
  const applied: PersonalPatch = {};
  const unsupported: PersonalDimension[] = [];
  for (const dim of patchDimensions(patch)) {
    if (!writesDimension(id, dim)) unsupported.push(dim);
    else if (dim === 'status') applied.status = patch.status;
    else if (dim === 'score') applied.score = patch.score;
    else applied.progress = patch.progress;
  }
  return { applied, unsupported };
}

/**
 * Fan a personal-state edit out to every enabled writer, or — with
 * `options.only` — to exactly one (the discrepancies page's "Apply SIMKL"
 * action: copy SIMKL's raw state onto MAL or AniList alone, never the whole
 * fan-out). Local-cache authority writes land first (so `getEffective*`
 * reflects the edit immediately), then the remote pushes fire serially.
 * Returns a per-provider outcome map, in which a provider that could only
 * apply part of the patch (or none of it) says so — see
 * `WriteOutcome.unsupported`.
 */
export async function writePersonal(
  canonicalId: string,
  patch: PersonalPatch,
  options?: WritePersonalOptions
): Promise<WritePersonalResult> {
  const record = getAnimeByCanonicalId(canonicalId);
  // Described before any write: the record's state is about to be the new one.
  const change = record ? describeEdit(record, patch) : null;
  const result = await fanOut(canonicalId, patch, record, options);
  if (record && result.found && !options?.loggedByCaller) {
    logEdit(record, patch, change, result.outcomes, options?.only);
  }
  return result;
}

export interface WritePersonalOptions {
  /** Restrict the write to this one provider. */
  only?: ProvenanceSource;
  /**
   * The caller writes its own log line for this edit (a scrobble, an untick).
   * Logging is the default, so a new write path cannot be silent by omission.
   */
  loggedByCaller?: boolean;
}

function describeEdit(record: AnimeRecord, patch: PersonalPatch): string {
  if (patch.status === null) return `removed from the list (was ${record.personal.status ?? 'without status'})`;
  return describeListChange(record.personal, patch) ?? 'saved again, no change';
}

/** The owner's edit, by title, in the `edit` channel. */
function logEdit(
  record: AnimeRecord,
  patch: PersonalPatch,
  change: string | null,
  outcomes: WritePersonalResult['outcomes'],
  only?: ProvenanceSource
): void {
  const failed = Object.entries(outcomes).filter(([, o]) => o && !o.ok).map(([p]) => p);
  const title = getPrimaryTitle(record);
  appendLog(
    'edit',
    failed.length ? 'error' : 'success',
    `${title}: ${change}${only ? ` (on ${only} only)` : ''}${failed.length ? ` (failed on ${failed.join(', ')})` : ''}`,
    { id: record.id, title: record.catalog.title, patch, outcomes }
  );
}

async function fanOut(
  canonicalId: string,
  patch: PersonalPatch,
  record: AnimeRecord | undefined,
  options?: WritePersonalOptions
): Promise<WritePersonalResult> {
  // Writer enablement, not read enablement: a push-only SIMKL is out of every
  // read but still receives every edit.
  let active = REGISTRY.filter(w => isPersonalWriterEnabled(w.id));
  // Restrict the fan-out to a single writer — the discrepancies page's
  // "Apply SIMKL" action, which must touch only the one target provider and
  // never the others (or SIMKL itself, which is the source here, not a target).
  if (options?.only) active = active.filter(w => w.id === options.only);
  const ctx: WriteContext = { canonicalId, record };

  // A title is "found" if it assembles a row, or the local provider can create
  // one (create-not-just-edit for a MAL-less title).
  const found = record !== undefined || active.some(w => w.id === 'local');
  if (!found) return { found: false, outcomes: {} };

  // Any status write — a removal included — answers the « Tu l'as repris ? »
  // question a reporter left on a dropped title (`domain/resumePrompts.ts`).
  // `resumeQuestions` also ignores a title no longer dropped on read; this is
  // the tidy half, so a later re-drop cannot resurface an old question.
  if (patch.status !== undefined) clearResumePrompt(canonicalId);

  // Clearing a status is a whole-entry removal, not a dimension write — a
  // different operation with a different ordering. Route it before any narrowing.
  if (patch.status === null) return deletePersonal(ctx, active);

  const narrowed = new Map(active.map(w => [w.id, narrowPatch(w.id, patch)]));
  const applicable = active.filter(w => Object.keys(narrowed.get(w.id)!.applied).length > 0);

  // A real score answers the very question a rating intent was standing in for
  // (« À revoir » / « Sans avis » = "completed, and here is why it is unrated"),
  // so scoring clears it. Only a real score: dropping a card back into the tier
  // board's tray is `score: 0`, an un-rating, which leaves the intent alone.
  // `getRatingIntent` also ignores a stale entry on read, so this is the tidy
  // half of a belt-and-braces pair rather than the only guard.
  if (typeof patch.score === 'number' && patch.score > 0) setRatingIntent(canonicalId, null);

  // Pass 1: local-cache authority writes — ALL before any remote.
  for (const w of applicable) w.writeLocal(ctx, narrowed.get(w.id)!.applied);

  // Pass 2: remote fan-out — serial (SIMKL's per-user write-lock / 1 req/s cap).
  const outcomes: Partial<Record<ProvenanceSource, WriteOutcome>> = {};
  for (const w of active) {
    const { applied, unsupported } = narrowed.get(w.id)!;
    // Wholly inapplicable: reported, never attempted — e.g. a status-only edit
    // against score-only SIMKL.
    if (Object.keys(applied).length === 0) {
      outcomes[w.id] = { ok: true, matched: false, skipped: true, unsupported };
      continue;
    }
    const outcome = await w.writeRemote(ctx, applied);
    outcomes[w.id] = unsupported.length > 0 ? { ...outcome, unsupported } : outcome;
  }

  return { found: true, outcomes };
}

/**
 * Remove the list entry from every enabled provider — what `status: null` means.
 *
 * **The ordering is inverted on purpose, and this is the load-bearing part.**
 * Everywhere else in this module the local slice is written first, because it is
 * the authority and a hung remote must not cost the user their edit. For a
 * removal that reasoning breaks down completely: a local slice entry that is
 * deleted while the remote entry survives does not *persist* as a visible
 * discrepancy — it **silently reverts**. `importAnilistPersonalList`
 * full-replaces `personal/anilist.json` (on the refresh button AND every cron
 * tick) and MAL's list sync rewrites `my_list_status` on existing entries, so
 * the next sync restores exactly the status the user just cleared, after the UI
 * told them it worked. A visible discrepancy would be the *better* failure.
 *
 * So: remote first, and the local slice is dropped only for providers whose
 * remote actually confirmed. A provider that failed keeps its local entry, which
 * is then honestly reported as a failure AND visibly still there.
 *
 * Serial for the same reason the write fan-out is (SIMKL's 20s per-user write
 * lock, 1 req/s POST cap).
 */
async function deletePersonal(
  ctx: WriteContext,
  active: readonly PersonalWriter[]
): Promise<WritePersonalResult> {
  const outcomes: Partial<Record<ProvenanceSource, WriteOutcome>> = {};
  for (const w of active) {
    const outcome = await w.deleteRemote(ctx);
    if (outcome.ok) w.deleteLocal(ctx);
    outcomes[w.id] = outcome;
  }
  return { found: true, outcomes };
}
