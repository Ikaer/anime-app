/**
 * Anime-related interfaces and types
 * Based on MyAnimeList API structure
 */

// ⚠️ TYPE-ONLY, and that is the whole point: this module is the client-safe
// type home and imports no values from anywhere. `import type` is erased at
// compile time, and `staffFields.ts` is itself client-safe — the family union
// is DERIVED from its runtime `STAFF_FAMILIES` array, so re-declaring it here
// would be a second list to keep in step.
import type { StaffFamily } from '@/lib/reco/staffFields';

// Base MAL anime data (from API)
export interface MALAnime {
  id: number;
  title: string;
  main_picture?: {
    medium: string;
    large: string;
  };
  alternative_titles?: {
    synonyms: string[];
    en: string;
    ja: string;
  };
  start_date?: string;
  end_date?: string;
  synopsis?: string;
  mean?: number; // MAL score rating
  rank?: number;
  popularity?: number;
  num_list_users?: number;
  num_scoring_users?: number;
  nsfw?: string;
  genres: Genre[];
  created_at?: string;
  updated_at?: string;
  media_type?: string;
  status?: string; // 'finished_airing' | 'currently_airing' | 'not_yet_aired'
  /**
   * TRANSIENT / ingest-only. MAL's API ships the viewer's personal-list block
   * inline on every seasonal/single-title fetch, so it is part of the wire
   * shape — but it is NEVER persisted to the catalog file. `upsertAnime` strips
   * it into the MAL personal slice (`personal/mal.json`, see
   * `MALPersonalEntry`); a stored catalog `MALAnime` carries no `my_list_status`.
   * The boot guard in `slices.ts` refuses to start if it finds one embedded —
   * that means an un-migrated store; run scripts/migrate-mal-personal.js.
   */
  my_list_status?: MALListStatus;
  num_episodes?: number;
  start_season?: {
    year: number;
    season: string; // 'winter' | 'spring' | 'summer' | 'fall'
  };
  broadcast?: {
    day_of_the_week: string;
    start_time: string;
  };
  source?: string;
  average_episode_duration?: number;
  rating?: string;
  pictures: Picture[];
  background?: string;
  related_anime: RelatedAnime[];
  studios: Studio[];
}

export interface Genre {
  id: number;
  name: string;
}

export interface Picture {
  medium: string;
  large: string;
}

export interface RelatedAnime {
  node: {
    id: number;
    title: string;
    main_picture?: {
      medium: string;
      large: string;
    };
  };
  relation_type: string;
  relation_type_formatted: string;
}

export type UserAnimeStatus = 'watching' | 'completed' | 'on_hold' | 'dropped' | 'plan_to_watch';

/**
 * Why a *completed* title carries no score — the owner's own annotation, and
 * deliberately NOT a sixth `UserAnimeStatus`.
 *
 * `UserAnimeStatus` is MAL's five-value vocabulary: every provider's slice is
 * normalized onto it at write time and every writer pushes it back out. A sixth
 * value would be unrepresentable outward (MAL's API rejects it) and would force
 * all four writers to invent a mapping. Both of these ARE `completed` to every
 * provider; what they add is a local judgement no provider has a field for:
 *
 * - `rewatch`    — « À revoir ». Seen long ago, liked it, want to rewatch
 *                  before committing a score. The score is *deferred*.
 * - `no_opinion` — « Sans avis ». Seen, forgotten, will not rewatch. The score
 *                  is *declined* — which is not a verdict on the show.
 *
 * So it lives in `user/rating_intent.json` beside `user/hidden.json` and
 * `user/reco_ignored.json`, off provider precedence entirely, and surfaces as
 * a status-like chip. It is meaningful only while the title is unrated — a
 * score write clears it (see `writePersonal`).
 */
export type RatingIntent = 'rewatch' | 'no_opinion';

export const RATING_INTENTS: RatingIntent[] = ['rewatch', 'no_opinion'];

/**
 * What the status filter ranges over — a PARTITION of the row set, not a union
 * of independent flags. Beyond MAL's five: `not_defined` for a row with no
 * status at all, and the two `RatingIntent` values, which are `completed` to
 * every provider but answer to their own chip here. `getStatusFilterKey` is the
 * one function that maps a record onto this.
 */
export type StatusFilterValue = UserAnimeStatus | RatingIntent | 'not_defined';

/**
 * MAL's personal-list block. This is the API **wire** shape — MAL ships it
 * inline on `MALAnime.my_list_status` on every fetch. The API-shaped field names
 * are load-bearing.
 *
 * `status` is a bare `string`, not `UserAnimeStatus`: it is whatever MAL sent,
 * including the empty string the local write path seeds before a score-only
 * patch. Read it through `personalState.ts`, never directly.
 */
export interface MALListStatus {
  status: string; // 'watching' | 'completed' | 'on_hold' | 'dropped' | 'plan_to_watch'
  score: number;
  num_episodes_watched: number;
  is_rewatching: boolean;
  updated_at: string;
}

/**
 * MAL's personal-list **stored** entry — the peer of `SimklPersonalEntry` /
 * `AniListPersonalEntry` / `LocalPersonalEntry`, living in its own slice file
 * (`personal/mal.json`, keyed by canonical id) rather than inside the catalog
 * payload.
 *
 * Structurally identical to the wire shape `MALListStatus` (verbatim MAL field
 * names), so it is a type alias rather than a second maintained shape.
 */
export type MALPersonalEntry = MALListStatus;

export interface Studio {
  id: number;
  name: string;
}

// SIMKL personal data (read-only, one-way sync). Keyed by MAL id in personal/simkl.json.
export interface SimklPersonalEntry {
  simkl_id: number;          // kept for deletion reconciliation (diff on ids.simkl)
  mal_id: number;
  status: UserAnimeStatus;   // normalized to MAL vocabulary at write time
  score: number | null;      // SIMKL user rating, 1-10; null if unrated
  num_episodes_watched: number | null;
  total_episodes: number | null;
  watched_at?: string;       // SIMKL last_watched
  ids?: SourceIds;           // full cross-source id block from SIMKL's show.ids
}

/**
 * AniList personal-list data, imported from the OAuth'd viewer's own list into
 * `personal/anilist.json`. It is the LOWEST personal-state fallback tier
 * (SIMKL > MAL > AniList) — see `getEffective*` in animeUtils.ts — so a
 * MAL/SIMKL user is unaffected while an AniList-only user still gets their
 * state. Deliberately the locked 4-field shape (no `mal_id`): the store keys
 * the record externally, so the entry itself stays source-pure.
 */
export interface AniListPersonalEntry {
  status?: UserAnimeStatus;  // normalized to MAL vocabulary at import time
  score?: number;            // 1-10 scale (AniList POINT_10); 0/undefined = unrated
  progress?: number;         // episodes watched
  anilist_id: number;        // AniList media id
  /**
   * The LIST ENTRY id — a different id space from `anilist_id`, and the one
   * `DeleteMediaListEntry(id:)` takes. Free: `MediaListCollection` returns it on
   * the import's own query.
   *
   * Optional and **never trusted alone**: it is absent on entries written by
   * `push.ts`'s `reflectLocally`, and it goes STALE whenever an entry is deleted
   * and recreated (live-measured: 576959147 -> 583805092 on the same media). So
   * the delete path treats it as a hint and falls back to a live
   * `MediaList(userId:, mediaId:)` lookup — same shape as `resolveAnilistMediaId`.
   */
  entry_id?: number;
}

/**
 * In-app **local** personal state — the write target when no external provider
 * is connected. It has its own slice (`personal/local.json`, keyed by canonical
 * id), its own extractor in `personalState.ts` and its own precedence tier,
 * exactly like SIMKL and AniList, so a local edit is never conflated with a
 * provider's mirror of it.
 * Deliberately the locked shape (no `mal_id` — the store keys by canonical id
 * externally). Local edits ARE the authority, so `updated_at` is kept as a mtime.
 */
export interface LocalPersonalEntry {
  status?: UserAnimeStatus;   // MAL vocabulary
  score?: number;             // 1-10 scale; 0/undefined = unrated
  progress?: number;          // episodes watched
  updated_at: string;         // ISO — local edits are the authority, so keep a mtime
}

/**
 * Cross-source id crosswalk. SIMKL's all-items response carries a rich `ids`
 * block (mal, anilist, anidb, kitsu, tmdb, imdb, tvdb…); we store it verbatim.
 * `mal` may arrive as a string from SIMKL. Kept deliberately open-ended.
 */
export interface SourceIds {
  simkl?: number;
  mal?: number | string;
  anilist?: number | string;
  anidb?: number | string;
  kitsu?: number | string;
  tmdb?: number | string;
  imdb?: string;
  [key: string]: number | string | undefined;
}

/**
 * One provider's RAW personal state — the shape every provider's slice is
 * mapped onto by `personalState.ts`, feeding BOTH hydration (narrowed to
 * `AnimePersonal`) and the discrepancy comparison, which additionally needs the
 * `present`/`total` fields below. Built from `sources.<provider>`, never from the
 * merged/effective value — the whole point is to detect mismatches *between*
 * sources. `total` is that provider's own episode count: MAL and SIMKL disagree
 * on totals often enough that the reconciliation below needs each side's own.
 */
export interface ProviderPersonalState {
  status?: UserAnimeStatus;
  score?: number | null;
  progress?: number | null;
  total?: number | null;
  present: boolean; // does this provider have an entry for the title at all?
  /**
   * Is this the **reference list** absence is judged against (`presenceAnchors`)?
   * Set by `buildProviderStates`, which is the only place the resolved precedence
   * — and therefore the anchor — is known. It rides on the state rather than
   * being a second argument to `computeDiscrepancy` so that the comparison stays
   * a pure function of what it is handed: the discrepancies page re-runs it
   * client-side over a filtered subset of these very states, and excluding the
   * anchor provider there correctly removes the anchoring with it.
   *
   * An anchor is the one provider that may appear with `present: false` and no
   * slice entry at all — see `buildProviderStates`.
   */
  anchor?: boolean;
}

/**
 * A detected mismatch between two or more personal providers for one title.
 * Generalized from the original pairwise MAL-vs-SIMKL shape to a per-provider
 * map so `local` (and later providers) participate for free.
 */
export interface Discrepancy {
  /** Every provider that has an entry, plus any anchor provider that lacks one. */
  providers: Partial<Record<ProvenanceSource, ProviderPersonalState>>;
  /** Which dimensions actually disagree — drives cell highlighting. */
  disagree: { status: boolean; score: boolean; progress: boolean };
  /** Soft split: the title lives on some providers but not on the anchor one. */
  presence?: { present: ProvenanceSource[]; absent: ProvenanceSource[] };
}

// AniList catalog metadata (read-only, public API). Keyed by MAL id in
// catalog/anilist.json. The interface name still says "Tag" for historical
// reasons; the entry has held staff and banner art for a while now.
export interface AniListTagEntry {
  name: string;
  rank: number;       // AniList relevance rank, 0-100
  category?: string;
}
// A staff credit from AniList (Director, Character Design, Music…). The `id` is
// a stable cross-anime AniList staff id — it's the key the reco source matches on.
export interface AniListStaffEntry {
  id: number;
  name: string;
  role: string;
}
/**
 * One AniList relation edge. `relationType` is AniList's vocabulary (`SEQUEL`,
 * `PREQUEL`, `SIDE_STORY`, `PARENT`, `ALTERNATIVE`, `ADAPTATION`…) — stored
 * verbatim so the franchise rules can change without a re-sync. Only ANIME
 * targets are kept: an `ADAPTATION` edge's `idMal` is the *manga's* id and would
 * collide with an unrelated anime.
 *
 * **Both ids are optional, and at least one is always present.** Flattening onto
 * the MAL join key alone drops every edge whose target has no MAL id — i.e. the
 * AniList-only titles the keyless catalog crawl mints. `id` is the target's
 * AniList id, always available since the edge came from AniList; `idMal` is the
 * preferred join key because the catalog is overwhelmingly MAL-anchored.
 *
 * AniList is the source because MAL's `related_anime` is a **detail-only**
 * field: its list and seasonal endpoints omit it, so a crawled catalog has
 * relations for almost nothing. AniList returns them 50 titles per query, which
 * is what makes a catalog-wide relation graph affordable at all.
 */
export interface AniListRelationEntry {
  idMal?: number;
  /** Target's AniList id. Absent only on entries written before it was stored. */
  id?: number;
  relationType: string;
}

/**
 * A Japanese voice actor (seiyuu) credit from AniList. The `id` is a stable
 * cross-anime AniList staff id — the SAME id space as `AniListStaffEntry.id`,
 * so a seiyuu links to the existing /credits/staff/[id] page for free.
 */
export interface AniListVoiceActorEntry {
  id: number;
  name: string;
  /** Japanese-script name, when AniList has one. */
  nameNative?: string;
  /** AniList-hosted portrait URL (s4.anilist.co), hot-linked like `banner_image`. */
  image?: string;
}

/**
 * One character in an anime's cast, with its Japanese voice actor(s). AniList
 * models VAs as a list because a character can be shared across a dub/recast —
 * in practice it's 0 or 1 for `language: JAPANESE`.
 */
export interface AniListCharacterEntry {
  id: number;
  name: string;
  /** Japanese-script name, when AniList has one. */
  nameNative?: string;
  /** AniList-hosted portrait URL. AniList serves a grey placeholder rather than
   *  omitting the field, so this is present far more often than it is useful. */
  image?: string;
  /** AniList's `MAIN` | `SUPPORTING` | `BACKGROUND`. Stored verbatim. */
  role: string;
  voiceActors: AniListVoiceActorEntry[];
}

/**
 * An anime's cast, stored in its OWN slice (`catalog/anilist_cast.json`, keyed by
 * canonical id) rather than on `AniListMetaEntry` — deliberately.
 *
 * Cast is display-only (the detail page's Cast section); unlike `tags`/`staff`
 * it feeds no reco source. `catalog/anilist.json` is one of the six slices
 * `getAnimeForDisplay()` parses on every cold row build, and cast is by far the
 * bulkiest AniList payload (~12 characters × 2 portraits × 2 names per title,
 * i.e. tens of MB catalog-wide). Living here keeps that cost off the hot path:
 * this slice is read ONLY by the detail page, one record at a time, and is
 * filled lazily — a title is fetched the first time someone opens it.
 */
export interface AniListCastEntry {
  /** Absent for an AniList-only title, same as on `AniListMetaEntry`. */
  mal_id?: number;
  anilist_id?: number;
  /** Empty array = AniList was asked and genuinely has no cast. A MISSING entry
   *  (not an empty one) is the "never fetched" signal — same discipline as
   *  `banner_image: null` / `relations: []` on `AniListMetaEntry`. */
  characters: AniListCharacterEntry[];
  /**
   * Studio credits, split by `isMain` — **the app's only source of producers**.
   * MAL's API has no producers field at all, and AniList's batched meta query
   * already sits near the complexity ceiling (see `TAGS_QUERY`), so this rides
   * along on the single-title cast query instead, which has complexity headroom
   * to spare. Consequence: `isMain` studios here duplicate `catalog.studios`
   * (MAL-sourced, catalog-complete), while producers exist ONLY for titles the
   * cast sweep has reached. That asymmetry is unavoidable and accepted.
   *
   * `undefined` = fetched before this field existed, and is the backfill signal
   * (same pattern as `staff`/`banner_image` on `AniListMetaEntry`); `[]` = asked
   * and AniList has none.
   */
  studios?: AniListCastStudioEntry[];
  fetched_at: string;
}

/**
 * One seiyuu's ANIME credits as AniList reports them, stored in its OWN slice
 * (`catalog/anilist_seiyuu.json`) keyed by **AniList staff id**.
 *
 * **The inverse index of `AniListCastEntry`, and it has to be fetched, not
 * derived.** `catalog/anilist_cast.json` answers "who is in this title"; a
 * filmography asks "what is this person in", and scanning the cast slice for it
 * can only ever return titles that slice already covers — which is the statused
 * list plus whatever detail pages have been opened. So the one question the
 * page exists to answer ("what has she done that I have NOT seen") was
 * guaranteed to come back empty. Asking AniList from the PERSON's side is the
 * only way round it; see `getOrFetchSeiyuuFilmography`.
 *
 * Keyed by staff id rather than canonical id — deliberately, and the one slice
 * in the store that is. A filmography is a property of the person, not of any
 * one title, so there is no canonical id to hang it off. Like the cast slice it
 * is off the row join and writing it never invalidates the record cache.
 */
export interface AniListSeiyuuEntry {
  /** AniList staff id — same id space as `AniListVoiceActorEntry.id`. */
  staff_id: number;
  name: string;
  /** Japanese-script name, when AniList has one. */
  nameNative?: string;
  /** AniList-hosted portrait URL, hot-linked like the cast section's. */
  image?: string;
  /** ANIME credits only, newest first. Empty = AniList was asked and has none;
   *  a MISSING entry is the "never fetched" signal, same discipline as the cast
   *  slice's empty `characters`. */
  credits: AniListSeiyuuCredit[];
  /** False when paging stopped at `MAX_FILMOGRAPHY_PAGES` — the credits are then
   *  the most recent N, not the whole filmography, and the page must say so. */
  complete: boolean;
  fetched_at: string;
}

/** One title a seiyuu is credited on. Provider ids only — resolving them to a
 *  canonical id is the reader's job (resolve-only, at the ingest boundary). */
export interface AniListSeiyuuCredit {
  /** AniList media id — the crosswalk key this resolves through. */
  anilist_id: number;
  /** AniList's own declared crosswalk, when it has one. Fallback key only. */
  mal_id?: number;
  /** Every character this seiyuu voices in this title: AniList returns one edge
   *  per character, so a recast or a twin merges into several entries here. */
  characters: AniListSeiyuuCharacter[];
}

/** A character voiced, carrying the role it was credited in on that title. */
export interface AniListSeiyuuCharacter {
  id: number;
  name: string;
  nameNative?: string;
  image?: string;
  /** AniList's `MAIN` | `SUPPORTING` | `BACKGROUND`. Stored verbatim. */
  role: string;
}

/** One studio credit on a title. `isMain: false` is what the app calls a producer. */
export interface AniListCastStudioEntry {
  id: number;
  name: string;
  /** AniList's `isMain`: true = animation studio, false = producer. */
  isMain: boolean;
}

export interface AniListMetaEntry {
  /**
   * Absent for an AniList-only title (no MAL id) — the crawler mints a bare
   * canonical id for those (see `performAnilistCatalogCrawl`) and this entry
   * carries only `catalog`/`anilist_id`. Presence of `mal_id` is what lets the
   * tags/staff enrichment sync (which IS MAL-id-keyed) find this entry.
   */
  mal_id?: number;
  anilist_id: number;
  tags: AniListTagEntry[];
  // Top-relevance staff credits. Optional so entries written before staff was
  // added stay valid; a missing `staff` field is the signal to backfill.
  staff?: AniListStaffEntry[];
  /**
   * AniList's landscape banner art — the one thing MAL has no equivalent of, and
   * what the detail page uses as its page backdrop. AniList genuinely has none for
   * many titles, so a fetched-but-absent banner is stored as `null`; `undefined`
   * means never fetched, and is the backfill signal (same pattern as `staff`).
   */
  banner_image?: string | null;
  /**
   * Franchise relation edges. Written as `[]` when AniList has none, so
   * `undefined` keeps meaning "never fetched" and stays the backfill signal
   * (same pattern as `staff` / `banner_image`).
   */
  relations?: AniListRelationEntry[];
  /**
   * AniList's OWN catalog view of this title,
   * populated by the season/popularity crawler in anilistSync.ts — distinct
   * from `tags`/`staff`/`banner_image`, which come from the per-MAL-id
   * enrichment sync. Optional as a whole: `undefined` means "never crawled",
   * the backfill signal (same pattern as `staff`/`banner_image`). Deliberately
   * a NARROW subset (title + mean only) — genres/studios carry incompatible
   * shapes from MAL's (`Genre[]`/`Studio[]` with ids) and are left MAL-only
   * until a real cross-source genre/studio identity exists.
   */
  catalog?: {
    /**
     * Schema version of this block (`CATALOG_SCHEMA_VERSION` in
     * `providers/anilist/sync.ts`). `undefined` = written before versioning, i.e.
     * by the pre-`isMain` query whose `studios` folded in producers.
     *
     * This is what lets a *shape* change re-queue already-fetched entries: the
     * ordinary `undefined` backfill signal can only say "never fetched", which is
     * useless when 19k entries were fetched correctly under a wrong query.
     */
    v?: number;
    title: string;
    /** AniList's romaji title, kept as the `alternative_titles`-less fallback secondary. */
    titleRomaji?: string;
    /** AniList's English title — mapped onto `alternative_titles.en` at hydration. */
    titleEnglish?: string;
    mean?: number; // AniList averageScore/10, on MAL's 1-10 scale
    /**
     * AniList genres (Phase 3 P3a). AniList exposes genres as NAMES only (no
     * id), so these carry a synthetic `id: 0` — safe because every genre
     * consumer keys off `name` (filters, the reco genre IDF profile). Merged
     * via catalog precedence in `toAnimeRecord`; MAL-first by default, so this
     * only wins for AniList-only titles or a future anilist-first flip.
     */
    genres?: Genre[];
    /**
     * AniList studios (Phase 3 P3a) — **animation studios only**. AniList's
     * studios connection carries producers in the same list; `isMain` separates
     * them and `toCatalogEntry` keeps only mains. Blocks at `v: undefined`
     * predate that filter and hold producers too; they re-queue on sight.
     *
     * Ids are AniList's namespace, NOT MAL's — so a title present on BOTH keeps
     * MAL studios under the default MAL-first precedence, and the ~524 titles
     * only AniList has studios for carry AniList ids by fall-through. That
     * mixing is live, which is why the reco/stats consumers key studio identity
     * on the normalized NAME rather than on `id` (docs/DECISIONS.md). The
     * `/credits/studio/[id]` route is the one surface still id-keyed — see
     * docs/CREDITS-ID-NAMESPACE.md.
     *
     * `undefined` when AniList has none, never `[]`: the precedence merge takes
     * the first `!== undefined` value, so an empty array would WIN and blank the
     * field under an anilist-first flip.
     */
    studios?: Studio[];
    // ── Wider catalog fields (added so an AniList-only title renders a full row
    // with no MAL record behind it). All optional and normalized to MAL's
    // vocabulary at crawl time (see anilistSync.ts): `mediaType` lowercase like
    // MAL's; `airingStatus` = finished_airing|currently_airing|not_yet_aired;
    // `startSeason.season` lowercase; `startDate` = "YYYY-MM-DD". ──
    coverImage?: { medium: string; large: string };
    synopsis?: string;
    mediaType?: string;
    airingStatus?: string;
    numEpisodes?: number;
    startDate?: string;
    startSeason?: { year: number; season: string };
    /** AniList `popularity` is a member count (not MAL's rank), so it maps onto `num_list_users`. */
    numListUsers?: number;
  };
  fetched_at: string; // ISO timestamp of last successful fetch
}

// ============================================================================
// AnimeRecord — the provider-neutral local record
// ============================================================================
//
// NO `extends MALAnime`: every catalog/personal field is read via
// `.catalog.*` / `.personal.*` (hydrated across providers by `toAnimeRecord`
// in animeUtils.ts), never as a raw top-level MAL field. `.sources.mal` is the
// one place a reader that genuinely wants MAL's raw value (not the
// merged/effective one) can still reach it — see `AnimeSources`'s doc comment.

/**
 * Per-field catalog authority order.
 * Reuses `ProvenanceSource` — any provider the hydration engine knows about can
 * appear in a precedence list, including `simkl` (a no-op catalog contributor
 * today, wired uniformly so a future SIMKL catalog field needs no type change).
 */
export type CatalogSource = ProvenanceSource;

/**
 * Catalog-authority fields. Currently sourced MAL-first (mirrors `MALAnime`
 * 1:1 today); the doc's plan is a per-field precedence list that can flip to
 * `['anilist','mal']` once an AniList catalog crawler exists (Phase 3) — this
 * type is what makes that flip a projection change, not a field rename at 150
 * call sites.
 *
 * Field names are deliberately camelCase, NOT a mirror of MAL's snake_case
 * (`MALAnime`). That is a conscious choice, not an oversight: this type
 * should read as source-neutral, and camelCase is the rest of this
 * codebase's convention outside raw MAL payloads. The cost is real — any
 * shared helper that takes both shapes needs a twin (see
 * `getCatalogPrimaryTitle` next to `getPrimaryTitle` in animeUtils.ts) — but
 * a snake_case mirror would read as "still secretly MAL", which is the exact
 * coupling this type exists to shed. Future consumer migrations should
 * expect one-off adapter functions like that, not a pure find-replace.
 */
export interface AnimeCatalog {
  title: string;
  alternativeTitles?: MALAnime['alternative_titles'];
  mainPicture?: MALAnime['main_picture'];
  pictures: Picture[];
  synopsis?: string;
  background?: string;
  startDate?: string;
  endDate?: string;
  mean?: number;
  rank?: number;
  popularity?: number;
  numListUsers?: number;
  numScoringUsers?: number;
  nsfw?: string;
  genres: Genre[];
  mediaType?: string;
  /** Airing status: 'finished_airing' | 'currently_airing' | 'not_yet_aired'. Named to not collide with `AnimePersonal.status`. */
  airingStatus?: string;
  numEpisodes?: number;
  startSeason?: MALAnime['start_season'];
  broadcast?: MALAnime['broadcast'];
  source?: string;
  averageEpisodeDuration?: number;
  rating?: string;
  relatedAnime: RelatedAnime[];
  studios: Studio[];
}

/**
 * Personal-state fields, already provider-neutral: SIMKL-first / MAL-fallback,
 * exactly the `getEffective*` precedence in animeUtils.ts. `undefined` score
 * means unrated (0 and null both collapse here, same as `getEffectiveScore`).
 */
export interface AnimePersonal {
  status?: UserAnimeStatus;
  score?: number;
  progress?: number;
}

/**
 * Raw, verbatim per-provider slices — nothing is lost in the catalog/personal
 * merge. Needed for reads that deliberately want ONE source's raw value rather
 * than the effective/merged one.
 *
 * **When reading from here is legitimate** (the E7 rule, docs/DECISIONS.md).
 * A `record.sources.<p>.<field>` read is a VIOLATION if a precedence-merged
 * equivalent exists on `catalog.*` / `personal.*` — it silently pins that
 * surface to one provider, which is how the card's status badge and the
 * discrepancy chip each ended up invisible to a non-SIMKL user. It is
 * LEGITIMATE when:
 *
 *  - the datum is **provider-specific by nature** and has no neutral equivalent
 *    — "added to MAL on <date>", AniList's `tags` / `staff` / `banner_image` /
 *    `relations`;
 *  - the read IS the per-provider comparison — `computeDiscrepancy` and the
 *    detail page's provider table exist to show where sources disagree, so a
 *    merged value is exactly what they must not show;
 *  - it is **join identity** — a provider's own id, for an API call or a link out
 *    (prefer `crosswalk` where it has the id; these slices are the fallback).
 *
 * Audited under this rule; every surviving read in the codebase falls into one
 * of those three.
 */
export interface AnimeSources {
  /** Raw MAL catalog slice. Post-H1 it carries NO `my_list_status` — MAL's
   *  personal state lives in `malPersonal` (see `MALPersonalEntry`). */
  mal?: MALAnime;
  /** MAL's personal-list entry, split out of the catalog payload (H1). */
  malPersonal?: MALPersonalEntry;
  simkl?: SimklPersonalEntry;
  anilist?: AniListMetaEntry;
  anilistPersonal?: AniListPersonalEntry;
  local?: LocalPersonalEntry;
}

/**
 * The providers the hydration engine can pull a field from. `local` is a
 * personal-only source — it contributes no catalog fields
 * (`catalogFromLocal` is a no-op and it's absent from `DEFAULT_CATALOG_PRECEDENCE`),
 * but it's part of the union so `CatalogSource = ProvenanceSource` and the
 * per-provider provenance maps type it uniformly with the others.
 */
export type ProvenanceSource = 'mal' | 'anilist' | 'simkl' | 'local';

/** Per-field origin of the hydrated `catalog` block: which provider's value won. */
export type CatalogProvenance = Partial<Record<keyof AnimeCatalog, ProvenanceSource>>;

/** Per-field origin of the hydrated `personal` block: which provider's value won. */
export type PersonalProvenance = Partial<Record<keyof AnimePersonal, ProvenanceSource>>;

/**
 * Per-field origin map produced by the hydration engine alongside
 * `catalog`/`personal`. A field absent from the map means no source had a value
 * for it (stayed `undefined`/default).
 */
export interface RecordProvenance {
  catalog: CatalogProvenance;
  personal: PersonalProvenance;
}

/**
 * The provider-neutral local record.
 * `id` is the SYNTHETIC canonical id minted by the Phase 1 registry — tied to
 * no provider. It is also the OUTWARD id (URLs, API route params, React keys,
 * hidden/feedback keys). A provider's
 * own id, when genuinely needed (a MAL/AniList/SIMKL API call, an external
 * link), is reachable via `crosswalk.mal` / `sources.mal.id` etc.
 */
export interface AnimeRecord {
  id: string;
  crosswalk: SourceIds;
  catalog: AnimeCatalog;
  personal: AnimePersonal;
  sources: AnimeSources;
  provenance: RecordProvenance;
  hidden?: boolean;
  /**
   * Why this completed title is unrated, when the owner has said so. Rides here
   * exactly like `hidden` — a `user/` annotation joined onto the row, never
   * provider state. Only meaningful while `personal.score` is unset.
   */
  ratingIntent?: RatingIntent;
  discrepancy?: Discrepancy | null;
}

// MAL Authentication
export interface MALAuthData {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  token_type: string;
  created_at: number; // timestamp
}

export interface MALUser {
  id: number;
  name: string;
  picture?: string;
}

export interface MALAuthState {
  isAuthenticated: boolean;
  user?: MALUser;
  token?: MALAuthData;
}

// Sync metadata
export interface SyncMetadata {
  lastSyncDate: string;
  currentSeason: {
    year: number;
    season: string;
  };
  previousSeason: {
    year: number;
    season: string;
  };
  totalAnimeCount: number;
}

// Filter and sort options
export type SortColumn = 'title' | 'mean' | 'start_date' | 'status' | 'num_episodes' | 'rank' | 'popularity' | 'num_list_users' | 'num_scoring_users' | 'affinity';
export type SortDirection = 'asc' | 'desc';

// Seasons (shared across API and UI)
export type SeasonName = 'winter' | 'spring' | 'summer' | 'fall';
export interface SeasonInfo { year: number; season: SeasonName }

// ---------------------------------------------------------------------------
// Recommendations ("Pour toi") scoring model
// ---------------------------------------------------------------------------

/**
 * The individually-weighted signals that compose a recommendation's score.
 * Each contributes a normalized value in [0,1]; the final score is the
 * weighted sum `Σ weight · value`. `rejection` and `popularity` default to
 * negative weights (they push a candidate down).
 */
export type RecoSource =
  | 'crowd'        // MAL crowd recommendations from the user's high-scored seeds
  | 'anilistCrowd' // AniList crowd recommendations from the user's high-scored seeds
  | 'suggestions'  // MAL personal "suggestions" endpoint
  | 'genre'        // taste-profile affinity on genres (IDF-weighted)
  | 'studio'       // taste-profile affinity on studios (IDF-weighted)
  | 'nsfw'         // taste-profile affinity on the nsfw flag (IDF-weighted)
  | 'rating'       // taste-profile affinity on the age rating (IDF-weighted)
  | 'anilistTags'  // taste-profile affinity on AniList catalog tags (IDF-weighted)
  | 'anilistStaff' // taste-profile affinity on AniList staff/creators (IDF-weighted)
  | 'favPeople'    // a favourite person is credited here — a voice, or their starred craft (noisy-OR — see reco/favPeople.ts)
  | 'communityScore' // the crowd's VERDICT (catalog.mean), as a percentile of the pool
  | 'recency'      // start date as a percentile of the pool — newer is higher
  | 'rejection'    // overlap with the "disliked" profile (dropped / low-scored)
  | 'popularity';  // MAL popularity — negative weight makes the feed nichier

/** Per-source weight configuration (the tunable knobs, all live in the URL). */
export type SourceWeights = Record<RecoSource, number>;

// ---------------------------------------------------------------------------
// « Recommandé » — the taste mark on the main list (see lib/reco/affinity.ts)
// ---------------------------------------------------------------------------

/**
 * Two tiers rather than one, so a glance carries a ranking without a sort.
 * `strong` cuts at the 97th percentile of the scoreable unseen catalog,
 * `notable` at the 90th — a fixed population, so a weak season is allowed to
 * come out with two marks and a strong one with fifteen.
 */
export type AffinityTier = 'strong' | 'notable';

/** The mark itself, computed per request and attached beside the record. */
export interface AffinityMark {
  tier: AffinityTier;
  score: number;
  /** Which fields earned it, strongest first — the tooltip's whole content. */
  why: { field: string; values: string[] }[];
}

/**
 * MAL member count read as anticipation, ranked within the title's own season.
 * Only ever present on a title with no `mean` yet — see `buildAnticipationIndex`
 * for why it is scoped that way and why it stays out of the affinity score.
 */
export interface AnticipationMark {
  users: number;
  rank: number;
  cohort: number;
  /** 1 = most anticipated of its season, 0 = least. */
  percentile: number;
}

/**
 * One hand-drawn taste axis — « une boîte » — over the owner's own watched list.
 *
 * The point of the thing: the reco engine's positive signal is derived entirely
 * from SCORES, so nothing records *why* a title was liked. AniList's tags cover
 * content axes well (a measured "exotic adventure" set shares `Steampunk`,
 * `Lost Civilization`, `Aviation`) but cannot express form or tone — a measured
 * "weird concept" set of eight auteur titles shared exactly one T1 credit and no
 * tag beyond `Philosophy`. A box records that axis by hand instead of inferring
 * it, and its payoff is that `members` IS an anchor set: `computeAnchored`
 * consumes it unmodified, which is what makes a box a query rather than a label.
 *
 * ⚠️ `members` holds CANONICAL IDS, never a franchise key, even though the UI
 * writes a whole direct-relation component at a time. Franchise components are
 * derived from relation data that changes on every AniList sync, so a stored key
 * would silently re-scope; ids also give the per-title override a recap movie or
 * a comedy spin-off needs.
 */
export interface Box {
  /** Slug, minted from the name; the URL key on `/boxes/[id]`. */
  id: string;
  name: string;
  emoji?: string;
  /**
   * Free prose: what the axis actually MEANS, in the owner's own words.
   *
   * A name is a handle, not a definition — « concept bizarre » says nothing about
   * where the line was drawn, and the line is the whole content of a box. It is
   * read at the two moments a box is USED: the chip rows on `/boxes`, where the
   * decision is made one franchise at a time, and the MCP surface, where a model
   * proposing members has nothing else to check its guess against. Purely
   * descriptive — nothing ranks on it, `rankBoxCandidates` never sees it.
   */
  description?: string;
  /** Canonical ids. Order is insertion order and carries no meaning. */
  members: string[];
  /**
   * Canonical ids judged « pas cet axe » — a durable "no", not a skip.
   *
   * Skips were deliberately transient ("a skip means not now"), which was
   * defensible at three boxes and is the dominant cost at 26: the same
   * proposals are re-judged on every visit. "No, not this axis" is a judgement
   * of the same kind as membership, so it persists like one.
   *
   * ⚠️ **This list contains UNWATCHED ids.** The recos tab surfaces unseen
   * candidates and « Non » files them here, so nothing that renders or counts
   * it may join it against the watched list — that is the failure shape that
   * made a seiyuu filmography derived from the cast slice return only titles
   * already watched.
   *
   * ⚠️ **Box-local, and it must never reach the global feed.** It is not an ignore,
   * not a hide and not a seed mute: excluded from `Absolute cinema` says
   * nothing about `/recommendations`.
   *
   * Absent rather than `[]` when empty, like `description` and `emoji`.
   */
  excluded?: string[];
  /**
   * `UserGroup` ids whose collapse applies in THIS box — a lens over
   * `members`, never a second membership list.
   *
   * ⚠️ **Application is declared per box; the definition stays global.** A
   * group is not a universal fact, it is a judgement made with an aim in mind,
   * and the aim is the box. Auto-applying every group wherever its members
   * happened to land was designed first and is wrong: a broad « Gundam » group
   * made for a mecha box (the wide-scope component is 131 entries) would then
   * fuse 08th MS Team and Iron-Blooded Orphans inside `Absolute cinema`, where
   * they are two separate artistic achievements deliberately filed as two. The
   * defect is the silence — the owner was never asked that question here.
   *
   * ⚠️ **A declaration NEVER adds membership.** `members` is authoritative and
   * every consumer (`/mix?box=`, `computeAnchored`, `box_candidates`,
   * `list_boxes`) reads it alone, so a title present here but not in `members`
   * would be invisible to the very ranking this exists to fix. Under the lens
   * rule a declared-but-unfiled group contributes nothing, a deleted group is
   * an unresolvable id to ignore, and removing a title needs no bookkeeping.
   * That id stays unresolvable because `mintGroupId` never re-mints one a box
   * still names — otherwise a new group of the same name would inherit this
   * declaration silently.
   */
  groups?: string[];
  /**
   * The reco profile (`user/reco_profiles.json`) this box's recos are ranked
   * with — docs/recoProfiles/DESIGN.md §6.
   *
   * ⚠️ **Referenced, not copied.** Editing a profile must move every box
   * pointing at it; that is the whole reason a profile is an object rather than
   * a per-box weight blob. An id that no longer resolves is inert — read as "no
   * profile" — and `mintProfileId` never re-mints one, so a deleted profile's
   * slug cannot silently re-bind a box to a new profile of the same name.
   *
   * Absent when unset, like `emoji` / `description` / `excluded`.
   */
  profileId?: string;
  /** ISO 8601. */
  createdAt: string;
}

/**
 * « Mes regroupements » — a hand-drawn statement that several titles ARE one
 * thing, stored in `user/groups.json`.
 *
 * **Why it exists.** `buildFieldProfile` weights every box member `() => 1`, so
 * N filed entries of one show cast N votes. Measured on the live store, that
 * gives the biggest show **50% of the vote** in three of the 13 non-empty boxes
 * (Demon Slayer 7 + Bleach 5 + Chainsaw Man 2 = `Shonen I dig`), and holding
 * the exclusion set fixed, collapsing each show to one vote changes 11 of the
 * top 15 proposals for `Absolute cinema`. It is a ranking bug, not a cosmetic
 * one.
 *
 * **The provider relation graph is a suggestion it is seeded from, never an
 * authority it obeys** — that is the whole point of drawing one by hand. A
 * title may belong to several groups, deliberately: the owner picks different
 * subsets of seasons depending on what a box is about.
 *
 * ⚠️ **Durable user data.** Like `boxes.json`, no provider can re-supply it. It
 * belongs in CLAUDE.md's "costs that are real" list, not the reprocess-freely
 * one.
 *
 * Client-safe here for `DEFAULT_BOX_EMOJI`'s reason: the quick-edit panes
 * resolve their own groups regions in the browser, and importing the type from
 * the `fs`-bound store would be an `import type` away from a bundling mistake.
 */
export interface UserGroup {
  /** Slug minted from the name and deduped — the same mint as `Box`. */
  id: string;
  name: string;
  /** Canonical ids. */
  members: string[];
  /** ISO 8601. */
  createdAt: string;
}

/**
 * One line of a Claude-curated playlist (`curated/playlists.json`).
 *
 * `reason` is why THIS title is in THIS playlist — the curator's sentence, shown
 * under the poster. Optional because a playlist whose description already says
 * it all should not be forced to restate it ten times.
 */
export interface PlaylistEntry {
  /** Canonical id. */
  animeId: string;
  reason?: string;
}

/**
 * A playlist curated by Claude (scheduled sessions, through the MCP), never by
 * the owner — see "/playlists" in CLAUDE.md. 1 to `MAX_PLAYLIST_ENTRIES`
 * entries, in watch order.
 */
export interface Playlist {
  /** Slug minted from the title, deduped. */
  id: string;
  title: string;
  description?: string;
  /** An emoji, shown beside the title. */
  emoji?: string;
  /**
   * Header image: an http(s) URL, or a canonical id whose AniList banner (else
   * poster) is used. Resolved at render, so a canonical id follows a refill.
   */
  image?: string;
  entries: PlaylistEntry[];
  /** ISO 8601. */
  createdAt: string;
  /** ISO 8601. */
  updatedAt: string;
}

/**
 * Emoji a box gets when none was picked.
 *
 * ⚠️ Lives HERE, not in `lib/reco/boxes.ts`, because `/boxes` is a client-rendered
 * page and its create form needs this value: importing it from the store module
 * would pull `fs` into the browser bundle. `src/pages/**` is exempt from the
 * client-safety lint rule (it is the sanctioned seam for `getServerSideProps`),
 * so that mistake would not have been caught — models is the client-safe home.
 *
 * A box without an emoji is not a cosmetic gap: the chip rows on `/boxes` ARE the
 * labeling control, and an iconless chip renders shorter than its neighbours, so
 * a row of them stops lining up.
 */
export const DEFAULT_BOX_EMOJI = '📦';

/** One line of the on-demand "Pourquoi ?" breakdown for a recommendation. */
export interface RecoContribution {
  /**
   * A weightable source, or — when a box's reco profile turns one on — a staff
   * craft family (docs/recoProfiles/DESIGN.md §3). ⚠️ The families are scored
   * into the same sum, so they MUST ride in the same breakdown: a term that
   * moves the score but is absent here makes « Pourquoi ? » under-report the
   * very thing doing the work (`projectWhy`'s bug class).
   */
  source: RecoSource | StaffFamily;
  /** Normalized source score in [0,1]. */
  value: number;
  /** The weight applied to this source at ranking time. */
  weight: number;
  /** `weight · value` — the signed contribution to the final score. */
  contribution: number;
  /** Human-readable French detail (matched genres, top seeds, rating, …). */
  detail?: string;
}

// Recommendation match metadata attached to each card in the "Pour toi" feed.
export interface RecoMeta {
  affinityScore: number;
  /** `id` is the seed's CANONICAL id (E9) — the whole engine speaks canonical. */
  topSeeds: { id: string; title: string; backers: number }[];
  /** Total number of seeds (liked/list anime) whose crowd recos point at this candidate. */
  totalSeeds: number;
  fromSuggestions: boolean;
  /** Per-source decomposition of the score, for the on-demand explain. */
  breakdown: RecoContribution[];
}

// Display options
/**
 * Thumbnail scale, S→XL. Used by `/tier`'s `thumbSize` and nothing else — the
 * main list's "image size" buttons drove the deleted table's thumbnails; the
 * card grid sizes itself from `cardsPerRow` (or `minmax(280px, 1fr)`), so the
 * control was a no-op there and was removed rather than given a new meaning.
 */
export type ImageSize = 0 | 1 | 2 | 3;

/**
 * A list row: the record plus the two per-request marks.
 *
 * ⚠️ Sibling fields on a COPY, never written onto the record. `getAnimeForDisplay()`
 * hands back the shared row-cache array, and the `jsonStore` shared-reference
 * contract means a mutation there leaks into every later reader — the same
 * reason `RecoCard` is `AnimeRecord & { recoMeta? }` rather than a field on
 * `AnimeRecord`.
 */
export type AnimeListRow = AnimeRecord & {
  affinity?: AffinityMark;
  anticipation?: AnticipationMark;
};

// API response model for anime list endpoint
export interface AnimeListResponse {
  animes: AnimeListRow[];
  total: number;
  // Filters echoed back as strings as they appear in query for traceability
  filters: {
    search: string | null;
    season: string | null;
    mediaType: string | null;
    nsfw: string | null;
    hidden: string | null;
    discrepancies: string | null;
    favPeople: string | null;
    unrated: string | null;
    genres: string | null;
    tags: string | null;
    status: string | null;
    minScore: string | null;
    maxScore: string | null;
  };
  sort: { column: SortColumn; direction: SortDirection };
  page: { limit: number | 'all'; offset: number; count: number };
  mode: 'full' | 'compact';
  /**
   * What the « Recommandé » pass could see. `scoreable` well below `unseen`
   * means AniList metadata is missing, not that nothing suits the owner — an
   * absent mark has two very different meanings and only this can separate them.
   */
  affinity?: {
    scoreable: number;
    unseen: number;
    seedCount: number;
  };
}

/**
 * One favourite character — `user/character_favorites.json`, keyed by the
 * stable AniList character id carried on `AniListCharacterEntry.id`.
 *
 * ⚠️ **A registry, NOT a reco signal, and the asymmetry with the favourite
 * seiyuu is measured rather than assumed.** Starring a seiyuu pays off because
 * `catalog/anilist_seiyuu.json` inverts the person over the whole catalog: 7
 * favourites reached 1,142 UNSEEN titles. A character does not invert that way
 * — measured on the live store's 751 cast-swept titles (15,057 credits, 11,394
 * distinct characters): **80.6% appear in exactly one title**, and of the 2,207
 * that recur only **40 (1.8%) cross a franchise boundary** — 15 of the 637
 * recurring MAIN characters. Those 40 are overwhelmingly gaps in the relation
 * graph (the Kimi no Na wa film and its recap, Yuru Camp entries, Fate
 * crossovers), not real cross-franchise appearances. So inverting a favourite
 * character returns the franchise the owner has already watched: a
 * `favCharacter` source would score ~0 on every unseen candidate, which is why
 * there is none, no list filter, no cron step and no AniList fetch on star.
 * Do NOT "complete" this by wiring it into `scoring.ts`.
 *
 * That is also why it lives in `lib/user/`, not `lib/reco/` beside
 * `personFavorites.ts`: `reco/` means an engine annotation, and this one
 * deliberately annotates nothing.
 *
 * Identity, name, portrait and origin title are denormalized at star time so
 * the gallery renders with no join at all — the cast slice is still preferred
 * when it holds the character (it is fresher, and a refill may have improved
 * the portrait), exactly as `PersonFavorite.name` renders before a filmography.
 */
export interface CharacterFavorite {
  /** AniList character id — the id space of `AniListCharacterEntry.id`. */
  id: number;
  name: string;
  nameNative?: string;
  image?: string;
  /** AniList's `MAIN` | `SUPPORTING` | `BACKGROUND` on the title it was starred
   *  from. A character's role differs per title, so this is not an identity. */
  role?: string;
  /** Canonical id of the title it was starred from — where the gallery links,
   *  and the cast entry it re-reads for fresher data. */
  animeId: string;
  addedAt: string;
}
