/**
 * The slice files: one read/write block per JSON file under `DATA_PATH`.
 *
 * Nothing here joins anything — a slice function reads or writes exactly one
 * file, resolving provider ids to canonical ids through `registry.ts` on the way
 * in. The join that turns these seven slices into an `AnimeRecord` is
 * `record.ts`; the two are separate because almost every caller in the app wants
 * one or the other, never both.
 *
 * Naming: functions here are about the *local record*, so they carry no source
 * prefix unless they genuinely concern one source's slice — hence `getAllAnime`
 * (the record's catalog) but `getAllSimklEntries` (SIMKL's slice).
 *
 * Every write clears the assembled-row cache (`recordCache.ts`), with one
 * documented exception: the cast slice, which no row reads.
 *
 * Server-only (uses `fs` via `jsonStore`). Client components must
 * `import type` from here, never import values.
 */

import { MALAnime, SyncMetadata, SimklPersonalEntry, AniListMetaEntry, AniListCastEntry, AniListSeiyuuEntry, AniListPersonalEntry, LocalPersonalEntry, MALListStatus, MALPersonalEntry, RatingIntent, SourceIds } from '@/models/anime';
import { dataFile, readJsonFile, writeJsonFile } from '@/lib/store/jsonStore';
import { buildCrosswalkIndexes, getRegistry, resolveByMalId, resolveCanonicalIds, toNum } from '@/lib/store/registry';
import { invalidateRecordCache } from '@/lib/store/recordCache';
import { createIdSetStore } from '@/lib/store/idSet';
import { getSeasonInfos } from '@/lib/domain/animeUtils';
import { appendLog } from '@/lib/config/connectionLog';
import { describeListChange } from '@/lib/domain/logChannels';
import { editedSince } from '@/lib/domain/malIngest';

// Role folders, not filename prefixes. The same basename under catalog/ and
// personal/ is the point: `catalog/mal.json` is the MAL catalog slice,
// `personal/mal.json` its personal one.
const ANIME_MAL_FILE = dataFile('catalog/mal.json');
const ANIME_MAL_PERSONAL_FILE = dataFile('personal/mal.json');
const RATING_INTENT_FILE = dataFile('user/rating_intent.json');
const ANIME_SIMKL_FILE = dataFile('personal/simkl.json');
const ANIME_ANILIST_META_FILE = dataFile('catalog/anilist.json');
const ANIME_ANILIST_CAST_FILE = dataFile('catalog/anilist_cast.json');
const ANIME_ANILIST_SEIYUU_FILE = dataFile('catalog/anilist_seiyuu.json');
const ANIME_ANILIST_PERSONAL_FILE = dataFile('personal/anilist.json');
const ANIME_LOCAL_PERSONAL_FILE = dataFile('personal/local.json');

// ============================================================================
// Un-migrated-store guard
// ============================================================================
//
// There is no central process-boot hook (no instrumentation.ts), so "refuse to
// start on an un-migrated store" is a one-time lazy guard on the first catalog
// read. Nothing here ever writes `my_list_status` into the catalog file, so
// finding one embedded unambiguously means the store predates the split.
// Runs once per process (the check is cheap but not free on 25k rows).

let malStoreChecked = false;

function assertMigratedMalStore(animes?: Record<string, MALAnime>): void {
  if (malStoreChecked) return;
  const catalog = animes ?? readJsonFile<Record<string, MALAnime>>(ANIME_MAL_FILE, {});
  for (const anime of Object.values(catalog)) {
    if (anime && anime.my_list_status !== undefined) {
      throw new Error(
        'Un-migrated MAL store: `my_list_status` is still embedded in ' +
          'the MAL catalog slice. Run `node scripts/migrate-mal-personal.js <dataPath>` ' +
          'before starting this version.'
      );
    }
  }
  malStoreChecked = true;
}

// ============================================================================
// Rating intent — why a completed title is deliberately unrated
// ============================================================================
//
// A `user/` annotation like `hidden.json` and `reco_ignored.json`, NOT provider
// state: `RatingIntent` is not a sixth `UserAnimeStatus` (see the type's own
// note), so it never reaches a writer and never enters personal precedence.
// Keyed by canonical id, values 'rewatch' | 'no_opinion'.

/** The whole map. Callers that need one title should index this. */
export function getRatingIntents(): Record<string, RatingIntent> {
  return readJsonFile<Record<string, RatingIntent>>(RATING_INTENT_FILE, {});
}

/** Set the intent, or clear it with `null`. No-ops when nothing would change. */
export function setRatingIntent(canonicalId: string, intent: RatingIntent | null): void {
  const intents = getRatingIntents();
  const current = intents[canonicalId];
  if (intent === null) {
    if (current === undefined) return;
    delete intents[canonicalId];
  } else {
    if (current === intent) return;
    intents[canonicalId] = intent;
  }
  writeJsonFile(RATING_INTENT_FILE, intents);
  invalidateRecordCache();
}

// ============================================================================
// Hidden anime ids
// ============================================================================

// On the seven-slice join (`hidden` rides on the row), so a change invalidates
// the row cache — the one difference from the two `reco/` id sets.
const hiddenIds = createIdSetStore('user/hidden.json', invalidateRecordCache);

/** Canonical ids. */
export function getHiddenAnimeIds(): string[] {
  return hiddenIds.list();
}

export function addHiddenAnimeId(canonicalId: string): void {
  hiddenIds.add(canonicalId);
}

export function removeHiddenAnimeId(canonicalId: string): void {
  hiddenIds.remove(canonicalId);
}

// ============================================================================
// The catalog itself — a raw MAL slice, keyed by canonical id (resolved from
// each record's MAL id at write time; see resolveCanonicalIds).
// ============================================================================

export function getAllAnime(): Record<string, MALAnime> {
  const animes = readJsonFile<Record<string, MALAnime>>(ANIME_MAL_FILE, {});
  assertMigratedMalStore(animes);
  return animes;
}

export function saveAnime(animeData: Record<string, MALAnime>): void {
  writeJsonFile(ANIME_MAL_FILE, animeData);
  invalidateRecordCache();
}

/** Past this, a batch is a first import or a long-overdue one: one line for all. */
const MAX_LOGGED_LIST_CHANGES = 30;

/**
 * Log what MAL is about to change in the local list. Every in-app edit writes
 * the local slice first, so a difference here means something ELSE wrote to MAL
 * (its site, SIMKL's own MAL sync) or a write of ours never reached it: the
 * silent revert the owner otherwise only notices as a wrong status. Call it
 * BEFORE the slice is written.
 */
function logMalListChanges(
  catalog: Record<string, MALAnime>,
  incoming: [string, MALListStatus | undefined][]
): void {
  const personal = getAllMalPersonal();
  const stateOf = (e?: MALPersonalEntry | MALListStatus) =>
    ({ status: e?.status ?? null, score: e?.score ?? null, progress: e?.num_episodes_watched ?? null });
  const lines = incoming.flatMap(([id, next]) => {
    const change = describeListChange(stateOf(personal[id]), stateOf(next));
    return change ? [{ id, title: catalog[id]?.title, change, malUpdatedAt: next?.updated_at }] : [];
  });
  if (lines.length > MAX_LOGGED_LIST_CHANGES) {
    appendLog('mal-external', 'info', `${lines.length} list entries changed on MAL`, { titles: lines.slice(0, 10).map(l => l.title) });
    return;
  }
  for (const { change, ...detail } of lines) {
    appendLog('mal-external', 'info', `Changed on MAL — ${detail.title}: ${change}`, detail);
  }
}

/**
 * Ingest incoming MAL API records, **splitting on ingest**. MAL ships the
 * viewer's `my_list_status` inline on every fetch; the catalog file must stay
 * pure catalog, so it is stripped off each record and routed into the MAL
 * personal slice.
 *
 * Full-object-replace semantics, scoped to the batch: a record WITH a status
 * upserts the personal entry; a record WITHOUT one
 * clears any existing entry (a title removed from the MAL list stops being
 * statused). Every caller is an authenticated MAL fetch that carries the
 * viewer's status inline, so this never wipes a still-listed title.
 *
 * ⚠️ `readSince` (unix ms) is when the batch's FIRST request went out: an entry
 * edited since is newer than what was read, and is kept (`domain/malIngest.ts`).
 * A title REMOVED from the list meanwhile leaves no date to compare, so it comes
 * back until the next sync.
 */
export function upsertAnime(newAnime: MALAnime[], readSince: number): void {
  if (newAnime.length === 0) return;
  const existingAnime = getAllAnime();
  const ids = resolveCanonicalIds(newAnime.map(a => ({ mal: a.id }))).ids;

  const personal = getAllMalPersonal();
  const personalUpserts: Record<string, MALPersonalEntry> = {};
  const personalClears: string[] = [];
  newAnime.forEach((anime, i) => {
    const { my_list_status, ...catalog } = anime;
    existingAnime[ids[i]] = catalog as MALAnime;
    if (editedSince(personal[ids[i]], readSince)) return;
    if (my_list_status?.status) personalUpserts[ids[i]] = my_list_status;
    else personalClears.push(ids[i]);
  });

  logMalListChanges(existingAnime, [
    ...Object.entries(personalUpserts),
    ...personalClears.map((id): [string, undefined] => [id, undefined]),
  ]);
  saveAnime(existingAnime);
  upsertMalPersonal(personalUpserts); // no-op on empty
  removeMalPersonal(personalClears);  // no-op unless an entry actually existed
}

/**
 * The MAL id for a canonical id, when one is resolvable — the mirror of
 * `resolveByMalId` (mal → canonical) for the routes (personal, rating, refresh,
 * similar) that need the real MAL id for a remote API call.
 * Checks the MAL slice's own id first (authoritative when it exists), falling
 * back to the registry crosswalk — same precedence `assembleDisplayRow` uses,
 * so a refresh/similar call never disagrees with what the detail page shows
 * for the same title. Undefined for a true AniList-only title (no `idMal`).
 *
 * Lives here rather than in `registry.ts` precisely because of that first step:
 * it consults the MAL catalog slice, and the registry sits *below* the slices in
 * the dependency graph so slice writes can resolve ids without a cycle.
 */
export function getMalIdForCanonical(canonicalId: string): number | undefined {
  const mal = getAllAnime()[canonicalId];
  if (mal) return mal.id;
  return toNum(getRegistry()[canonicalId]?.mal);
}

// ============================================================================
// MAL personal-list slice, keyed by canonical id — the peer of the SIMKL /
// AniList / local personal slices. Kept out of `catalog/mal.json` so a rating
// write does not rewrite the 39 MB catalog, and so `MALAnime` is pure catalog.
// Filled by `upsertAnime` (split-on-ingest) and by `updatePersonalStatusBatch`.
// ============================================================================

export function getAllMalPersonal(): Record<string, MALPersonalEntry> {
  const entries = readJsonFile<Record<string, MALPersonalEntry>>(ANIME_MAL_PERSONAL_FILE, {});
  assertMigratedMalStore();
  return entries;
}

/** Merge canonical-id-keyed MAL personal entries onto the store. */
export function upsertMalPersonal(entriesByCanonicalId: Record<string, MALPersonalEntry>): void {
  const keys = Object.keys(entriesByCanonicalId);
  if (keys.length === 0) return;
  const existing = readJsonFile<Record<string, MALPersonalEntry>>(ANIME_MAL_PERSONAL_FILE, {});
  for (const key of keys) existing[key] = entriesByCanonicalId[key];
  writeJsonFile(ANIME_MAL_PERSONAL_FILE, existing);
  invalidateRecordCache();
}

/** Delete MAL personal entries by canonical id. */
export function removeMalPersonal(canonicalIds: string[]): void {
  if (canonicalIds.length === 0) return;
  const existing = readJsonFile<Record<string, MALPersonalEntry>>(ANIME_MAL_PERSONAL_FILE, {});
  let changed = false;
  for (const id of canonicalIds) {
    if (existing[id]) {
      delete existing[id];
      changed = true;
    }
  }
  if (changed) {
    writeJsonFile(ANIME_MAL_PERSONAL_FILE, existing);
    invalidateRecordCache();
  }
}

// ============================================================================
// SIMKL personal-entry slice, keyed by canonical id (resolved from each entry's
// SIMKL `ids` crosswalk — mal / simkl — at write time).
// ============================================================================

export function getAllSimklEntries(): Record<string, SimklPersonalEntry> {
  return readJsonFile<Record<string, SimklPersonalEntry>>(ANIME_SIMKL_FILE, {});
}

/**
 * Where one SIMKL library item lands, given that **SIMKL's foreign keys are not
 * trustworthy and its own id is**.
 *
 * `resolveCanonicalIds` looks up mal → anilist → simkl, first hit wins, which is
 * right for MAL- and AniList-sourced payloads. It is wrong for SIMKL's, because
 * SIMKL routinely files a chibi/short companion series' MAL id on the MAIN
 * show's record: live-measured on this store, `Youjo Senki II` (simkl 1670325)
 * reports `ids.mal` = 64577 (*Youjo Shenki 2*, the chibi) while its own
 * `ids.anilist` = 135865 (the main show) — the payload contradicts itself, so
 * one of the two foreign keys is provably wrong and SIMKL will not say which.
 * Taking `ids.mal` first filed the main show's watch state onto the chibi.
 *
 * So: **when SIMKL's own id is already anchored to a canonical record and its
 * `ids.mal` names a different one, the anchor wins and every contested foreign
 * id is discarded** — the returned crosswalk carries `simkl` (+ SIMKL's own
 * slug) and nothing else. Dropping `mal` is not optional: leaving it in would
 * make `resolveCanonicalIds`' merge loop OVERWRITE the anchor record's real MAL
 * id with the chibi's.
 *
 * Two things this deliberately does NOT do:
 *  - it never fires for an item SIMKL has not filed before (no anchor ⇒ nothing
 *    to contradict ⇒ plain mal-first resolution, as before);
 *  - it never fires when the anchor and `ids.mal` agree — which is the case for
 *    the four titles here where it is SIMKL's `ids.anilist` that is the odd one
 *    out (`K-On!!: Keikaku!`, …). Neither foreign key is reliably right, so the
 *    rule keys on SIMKL's own id rather than on picking a better foreign one.
 */
function simklCrosswalkFor(
  entry: SimklPersonalEntry,
  bySimkl: Map<number, string>,
  byMal: Map<number, string>
): SourceIds {
  const anchored = bySimkl.get(entry.simkl_id);
  const viaMal = byMal.get(entry.mal_id);
  if (anchored && viaMal && anchored !== viaMal) {
    return { simkl: entry.simkl_id, ...(entry.ids?.slug ? { slug: entry.ids.slug } : {}) };
  }
  return { ...(entry.ids || {}), mal: entry.mal_id, simkl: entry.simkl_id };
}

export function upsertSimklEntries(entries: SimklPersonalEntry[]): void {
  if (entries.length === 0) return;
  const existing = getAllSimklEntries();
  const { byMal, bySimkl } = buildCrosswalkIndexes();
  const ids = resolveCanonicalIds(
    entries.map(e => simklCrosswalkFor(e, bySimkl, byMal))
  ).ids;
  entries.forEach((entry, i) => {
    existing[ids[i]] = entry;
  });
  writeJsonFile(ANIME_SIMKL_FILE, existing);
  invalidateRecordCache();
}

/** Delete SIMKL entries by canonical id (the file's key). */
export function removeSimklEntries(canonicalIds: string[]): void {
  const existing = getAllSimklEntries();
  let changed = false;
  canonicalIds.forEach(id => {
    if (existing[id]) {
      delete existing[id];
      changed = true;
    }
  });
  if (changed) {
    writeJsonFile(ANIME_SIMKL_FILE, existing);
    invalidateRecordCache();
  }
}

// ============================================================================
// AniList catalog-metadata slice, keyed by canonical id (resolved from each
// entry's { mal, anilist } crosswalk at write time).
// ============================================================================

export function getAllAnilistMeta(): Record<string, AniListMetaEntry> {
  return readJsonFile<Record<string, AniListMetaEntry>>(ANIME_ANILIST_META_FILE, {});
}

export function getAnilistMetaCount(): number {
  return Object.keys(getAllAnilistMeta()).length;
}

export function upsertAnilistMeta(entries: AniListMetaEntry[]): void {
  if (entries.length === 0) return;
  const existing = getAllAnilistMeta();
  const ids = resolveCanonicalIds(
    entries.map(e => ({ mal: e.mal_id, anilist: e.anilist_id }))
  ).ids;
  entries.forEach((entry, i) => {
    // Merge onto any existing entry rather than overwrite: `entry` here never
    // carries `catalog` (only the tags/staff/banner sync writes through this
    // function), so a plain overwrite would silently erase a `catalog` block
    // the AniList catalog crawler (Phase 3) already wrote for this title.
    existing[ids[i]] = { ...existing[ids[i]], ...entry };
  });
  writeJsonFile(ANIME_ANILIST_META_FILE, existing);
  invalidateRecordCache();
}

/**
 * Merge the AniList catalog crawler's `catalog` block onto each entry, WITHOUT
 * touching `tags`/`staff`/`banner_image` (unlike `upsertAnilistMeta`, which
 * overwrites the whole entry — fine for the tags/staff sync since it always
 * fetches all three together, wrong here since the crawler only ever has
 * `catalog`). Creates a bare entry (empty `tags`) if the tags/staff sync
 * hasn't reached this title yet. `mal_id` is omitted for an AniList-only title
 * (no MAL id) — the entry then carries only `catalog`/`anilist_id`, and the
 * canonical id is resolved/minted off the `anilist` crosswalk alone.
 */
export function upsertAnilistCatalogFields(
  entries: Array<{ mal_id?: number; anilist_id: number; catalog: NonNullable<AniListMetaEntry['catalog']> }>
): void {
  if (entries.length === 0) return;
  const existing = getAllAnilistMeta();
  const now = new Date().toISOString();
  const ids = resolveCanonicalIds(
    entries.map(e => ({ mal: e.mal_id, anilist: e.anilist_id }))
  ).ids;
  entries.forEach(({ mal_id, anilist_id, catalog }, i) => {
    const key = ids[i];
    const current = existing[key];
    existing[key] = current
      ? { ...current, catalog }
      : { mal_id, anilist_id, tags: [], catalog, fetched_at: now };
  });
  writeJsonFile(ANIME_ANILIST_META_FILE, existing);
  invalidateRecordCache();
}

// ============================================================================
// AniList cast slice (characters + Japanese seiyuu), keyed by canonical id.
//
// Deliberately NOT part of the six-slice join in getAnimeForDisplay(): cast is
// display-only detail-page data (it feeds no reco source), and it is the
// bulkiest AniList payload there is. Reading it here would make every cold row
// build parse tens of MB nothing else uses. So these functions do NOT clear
// the record cache — writing cast cannot change any assembled row.
//
// Filled lazily, one title at a time, the first time a detail page is opened.
// ============================================================================

export function getAllAnilistCast(): Record<string, AniListCastEntry> {
  return readJsonFile<Record<string, AniListCastEntry>>(ANIME_ANILIST_CAST_FILE, {});
}

export function getAnilistCastCount(): number {
  return Object.keys(getAllAnilistCast()).length;
}

/**
 * One title's cast, or `undefined` when it was never fetched. Note the
 * distinction the caller depends on: `undefined` = never asked, whereas an
 * entry with `characters: []` = asked, AniList has none (don't re-fetch).
 */
export function getAnilistCast(canonicalId: string): AniListCastEntry | undefined {
  return getAllAnilistCast()[canonicalId];
}

export function upsertAnilistCast(canonicalId: string, entry: AniListCastEntry): void {
  const existing = getAllAnilistCast();
  existing[canonicalId] = entry;
  writeJsonFile(ANIME_ANILIST_CAST_FILE, existing);
  // No `invalidateRecordCache()` on purpose — see the block comment above.
}

// ============================================================================
// AniList seiyuu filmography slice, keyed by **AniList staff id** — the one
// slice here that is not keyed by canonical id, because a filmography belongs
// to a person rather than to a title.
//
// It exists because the cast slice cannot answer the question. Cast is keyed by
// title and filled only for titles someone has already looked at (the /stats
// sweep covers the statused list), so deriving a filmography from it returns
// almost exactly the titles the owner has SEEN — which makes "what has this
// seiyuu done that I have NOT watched" structurally unanswerable. This slice
// holds the same person's credits as AniList reports them from her own side.
//
// Off the row join and cache-neutral for the same reason as cast: no assembled
// row reads it, so these functions do NOT clear the record cache.
// ============================================================================

export function getAllAnilistSeiyuu(): Record<string, AniListSeiyuuEntry> {
  return readJsonFile<Record<string, AniListSeiyuuEntry>>(ANIME_ANILIST_SEIYUU_FILE, {});
}

/**
 * One seiyuu's filmography, or `undefined` when it was never fetched. Same
 * distinction the cast slice depends on: `undefined` = never asked, whereas an
 * entry with `credits: []` = asked, AniList has none.
 */
export function getAnilistSeiyuu(staffId: number): AniListSeiyuuEntry | undefined {
  return getAllAnilistSeiyuu()[String(staffId)];
}

export function upsertAnilistSeiyuu(staffId: number, entry: AniListSeiyuuEntry): void {
  const existing = getAllAnilistSeiyuu();
  existing[String(staffId)] = entry;
  writeJsonFile(ANIME_ANILIST_SEIYUU_FILE, existing);
  // No `invalidateRecordCache()` on purpose — see the block comment above.
}

// ============================================================================
// AniList personal-list slice. Imported from the OAuth'd viewer's own list;
// lowest personal-state fallback tier (see getEffective* in animeUtils.ts). The
// import is always a FULL pull, so the mutator REPLACES the whole file —
// removals from the AniList list drop out for free, with no delta or reconcile
// step (unlike SIMKL).
// ============================================================================

export function getAllAnilistPersonalEntries(): Record<string, AniListPersonalEntry> {
  return readJsonFile<Record<string, AniListPersonalEntry>>(ANIME_ANILIST_PERSONAL_FILE, {});
}

export function getAnilistPersonalCount(): number {
  return Object.keys(getAllAnilistPersonalEntries()).length;
}

/**
 * Replace the entire AniList personal-list store. The caller (anilistPersonalSync)
 * hands a MAL-id-keyed map (the entry stays the locked 4-field
 * `AniListPersonalEntry` shape, no `mal_id` bolted on); this re-keys it to
 * canonical id at write time via the resolver (using each entry's `{ mal, anilist }`
 * crosswalk), so the file on disk is canonical-keyed like every other slice.
 * Invalidates the merged-record cache like every other write here.
 */
export function replaceAnilistPersonalEntries(entriesByMalId: Record<string, AniListPersonalEntry>): void {
  const pairs = Object.entries(entriesByMalId);
  const ids = resolveCanonicalIds(
    pairs.map(([malId, entry]) => ({ mal: Number(malId), anilist: entry.anilist_id }))
  ).ids;
  const byCanonical: Record<string, AniListPersonalEntry> = {};
  pairs.forEach(([, entry], i) => {
    byCanonical[ids[i]] = entry;
  });
  writeJsonFile(ANIME_ANILIST_PERSONAL_FILE, byCanonical);
  invalidateRecordCache();
}

/**
 * Merge AniList personal entries by canonical id (the write-path counterpart of
 * `replaceAnilistPersonalEntries`, which is the import path's full replace).
 * Used by the AniList personal writer to reflect a push into the local slice.
 *
 * CAVEAT: a subsequent anonymous username import calls the *replace* above and
 * will drop any entry the import doesn't also carry. Harmless in practice — a
 * logged-in user's push lands on AniList, so the next import reads it back — but
 * it does mean this slice is not a durable local-only store the way
 * `personal/local.json` is.
 */
export function upsertAnilistPersonalEntries(entriesByCanonicalId: Record<string, AniListPersonalEntry>): void {
  const keys = Object.keys(entriesByCanonicalId);
  if (keys.length === 0) return;
  const existing = getAllAnilistPersonalEntries();
  for (const key of keys) existing[key] = entriesByCanonicalId[key];
  writeJsonFile(ANIME_ANILIST_PERSONAL_FILE, existing);
  invalidateRecordCache();
}

/** Delete AniList personal entries by canonical id. */
export function removeAnilistPersonalEntries(canonicalIds: string[]): void {
  const existing = getAllAnilistPersonalEntries();
  let changed = false;
  for (const id of canonicalIds) {
    if (existing[id]) {
      delete existing[id];
      changed = true;
    }
  }
  if (!changed) return;
  writeJsonFile(ANIME_ANILIST_PERSONAL_FILE, existing);
  invalidateRecordCache();
}

// ============================================================================
// Local personal-state slice, keyed DIRECTLY by canonical id — unlike the
// external slices, a local edit has no provider crosswalk to resolve from, and
// the write path already holds the canonical id.
// ============================================================================

export function getAllLocalEntries(): Record<string, LocalPersonalEntry> {
  return readJsonFile<Record<string, LocalPersonalEntry>>(ANIME_LOCAL_PERSONAL_FILE, {});
}

/** Merge canonical-id-keyed local entries onto the store. */
export function upsertLocalEntries(entriesByCanonicalId: Record<string, LocalPersonalEntry>): void {
  const keys = Object.keys(entriesByCanonicalId);
  if (keys.length === 0) return;
  const existing = getAllLocalEntries();
  for (const key of keys) existing[key] = entriesByCanonicalId[key];
  writeJsonFile(ANIME_LOCAL_PERSONAL_FILE, existing);
  invalidateRecordCache();
}

/** Delete local entries by canonical id. */
export function removeLocalEntries(canonicalIds: string[]): void {
  const existing = getAllLocalEntries();
  let changed = false;
  for (const id of canonicalIds) {
    if (existing[id]) {
      delete existing[id];
      changed = true;
    }
  }
  if (changed) {
    writeJsonFile(ANIME_LOCAL_PERSONAL_FILE, existing);
    invalidateRecordCache();
  }
}

// ============================================================================
// Sync metadata
// ============================================================================

export function getSyncMetadata(): SyncMetadata | null {
  const malAnime = getAllAnime();
  const animeList = Object.values(malAnime);

  if (animeList.length === 0) return null;

  // Find the most recent sync by looking at updated_at timestamps
  const mostRecent = animeList.reduce((latest, anime) => {
    if (!anime.updated_at) return latest;
    if (!latest.updated_at) return anime;
    return new Date(anime.updated_at) > new Date(latest.updated_at) ? anime : latest;
  });

  if (!mostRecent.updated_at) return null;

  const { current, previous } = getSeasonInfos();

  return {
    lastSyncDate: mostRecent.updated_at,
    currentSeason: current,
    previousSeason: previous,
    totalAnimeCount: animeList.length
  };
}

// ============================================================================
// Personal status writes — the MAL personal slice. Deliberately NOT the catalog
// slice, which would be a 39 MB rewrite per call.
// ============================================================================

interface PersonalStatusUpdateResult {
  updated: boolean;
  changes: string[];
}

/**
 * Update personal status for a single anime if it exists and differs from
 * current state. Does NOT insert — only updates titles the catalog already
 * holds (unchanged "don't insert" contract; the personal-list sync must never
 * add a catalog row).
 *
 * `existing` is the current MAL personal map, mutated in place by the caller
 * (`updatePersonalStatusBatch` reads once and persists once) so a batch is a
 * single ~100 KB write rather than one write per title.
 */
function updatePersonalStatus(
  animeId: number,
  newListStatus: MALListStatus,
  catalog: Record<string, MALAnime>,
  personal: Record<string, MALPersonalEntry>
): PersonalStatusUpdateResult {
  // `animeId` is a MAL id; the slices are canonical-keyed. Resolve read-only —
  // an un-anchored MAL id means the title isn't in the local record, which is
  // exactly the "don't insert" case below.
  const animeKey = resolveByMalId(animeId);

  // Anime doesn't exist locally - don't insert it
  if (!animeKey || !catalog[animeKey]) {
    return { updated: false, changes: [] };
  }

  const current = personal[animeKey];
  const changes: string[] = [];

  // If no personal entry yet, initialize it
  if (!current) {
    personal[animeKey] = {
      status: newListStatus.status,
      score: newListStatus.score,
      num_episodes_watched: newListStatus.num_episodes_watched,
      is_rewatching: newListStatus.is_rewatching,
      updated_at: newListStatus.updated_at,
    };
    changes.push('initialized');
    return { updated: true, changes };
  }

  // Compare each field and track changes
  if (current.status !== newListStatus.status) {
    changes.push(`status: ${current.status} -> ${newListStatus.status}`);
    current.status = newListStatus.status;
  }

  if (current.score !== newListStatus.score) {
    changes.push(`score: ${current.score} -> ${newListStatus.score}`);
    current.score = newListStatus.score;
  }

  if (current.num_episodes_watched !== newListStatus.num_episodes_watched) {
    changes.push(
      `episodes: ${current.num_episodes_watched} -> ${newListStatus.num_episodes_watched}`
    );
    current.num_episodes_watched = newListStatus.num_episodes_watched;
  }

  if (current.is_rewatching !== newListStatus.is_rewatching) {
    changes.push(`rewatching: ${current.is_rewatching} -> ${newListStatus.is_rewatching}`);
    current.is_rewatching = newListStatus.is_rewatching;
  }

  // Refresh updated_at only when something else changed.
  if (changes.length > 0) {
    current.updated_at = newListStatus.updated_at;
  }

  return { updated: changes.length > 0, changes };
}

interface BatchUpdateStats {
  totalProcessed: number;
  updated: number;
  skipped: number;
  failed: number;
  updates: Array<{ animeId: number; changes: string[] }>;
}

/**
 * Apply personal status updates to multiple anime.
 * Only updates existing anime, never inserts new ones. `readSince`: as in
 * `upsertAnime`, an entry edited since the read is kept (counted as skipped).
 */
export function updatePersonalStatusBatch(
  updates: Array<{ animeId: number; listStatus: MALListStatus }>,
  readSince: number
): BatchUpdateStats {
  const stats: BatchUpdateStats = {
    totalProcessed: 0,
    updated: 0,
    skipped: 0,
    failed: 0,
    updates: [],
  };

  // Read both slices once; mutate the personal map in place; persist once at the
  // end (a single ~100 KB write for the whole batch).
  const catalog = getAllAnime();
  const personal = getAllMalPersonal();
  let anyChange = false;

  const isKept = (id: string | undefined) => !!id && editedSince(personal[id], readSince);

  logMalListChanges(catalog, updates.flatMap(({ animeId, listStatus }): [string, MALListStatus][] => {
    const id = resolveByMalId(animeId);
    return id && catalog[id] && !isKept(id) ? [[id, listStatus]] : [];
  }));

  for (const update of updates) {
    if (isKept(resolveByMalId(update.animeId))) {
      stats.totalProcessed++;
      stats.skipped++;
      continue;
    }
    try {
      const result = updatePersonalStatus(update.animeId, update.listStatus, catalog, personal);
      stats.totalProcessed++;

      if (result.updated) {
        stats.updated++;
        anyChange = true;
        stats.updates.push({ animeId: update.animeId, changes: result.changes });
      } else {
        stats.skipped++;
      }
    } catch (error) {
      stats.failed++;
      console.error(`Failed to update personal status for anime ${update.animeId}:`, error);
    }
  }

  if (anyChange) {
    writeJsonFile(ANIME_MAL_PERSONAL_FILE, personal);
    invalidateRecordCache();
  }

  return stats;
}
