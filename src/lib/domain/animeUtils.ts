import type {
  AnimeRecord, AnimeCatalog, AnimePersonal, CatalogSource,
  ProvenanceSource, SeasonName, SeasonInfo, MALAnime, MALPersonalEntry, SimklPersonalEntry, AniListMetaEntry, AniListPersonalEntry,
  LocalPersonalEntry, RatingIntent, SourceIds, Discrepancy, Genre, SortColumn, SortDirection,
} from '@/models/anime';
import type { TFunction, TranslationKey } from '@/lib/i18n';
import { buildProviderStates, toAnimePersonal } from '@/lib/providers/personalState';
import { SHIPPED_TITLE_LANGUAGE, type TitleLanguage } from '@/lib/url/viewDefaults';
import { filterTagNames } from '@/lib/domain/tagVocabulary';

// ============================================================================
// Display titles
// ============================================================================

type TitleFields = Pick<AnimeRecord, 'catalog'>;
type CatalogTitleFields = { title: string; alternativeTitles?: { en?: string; ja?: string } };

/**
 * The three titles a record can carry, in the preference's own order. `title`
 * is the romaji original (MAL's and AniList's default), and it is the ONLY one
 * guaranteed present — `alternativeTitles` is absent on an AniList-only title
 * the crawler filled without a MAL slice, and MAL itself stores `en: ''` far
 * more often than it stores a real English title.
 *
 * Order matters twice over: the first non-empty entry is the primary title, and
 * the next distinct one is the secondary. So a `native` reader with no Japanese
 * title on file falls back to romaji and shows English underneath, rather than
 * showing nothing or showing the same string twice.
 */
function titleCandidates(c: CatalogTitleFields, pref: TitleLanguage): (string | undefined)[] {
  const english = c.alternativeTitles?.en;
  const native = c.alternativeTitles?.ja;
  const romaji = c.title;
  switch (pref) {
    case 'romaji': return [romaji, english, native];
    case 'native': return [native, romaji, english];
    case 'english':
    default: return [english, romaji, native];
  }
}

/**
 * Primary display title under the user's `titleLanguage` preference, falling
 * back through the other two when the preferred one is missing or blank.
 *
 * ⚠️ **`pref` defaults to `SHIPPED_TITLE_LANGUAGE`, and that default is
 * load-bearing rather than a convenience.** There are ~47 call sites across
 * server projections, client components and the MCP tools; the default is what
 * makes an un-threaded one keep today's exact English-first behaviour instead
 * of breaking. Read it as "not yet threaded", never as "deliberately English".
 */
export function getPrimaryTitle(a: TitleFields, pref: TitleLanguage = SHIPPED_TITLE_LANGUAGE): string {
  return getCatalogPrimaryTitle(a.catalog, pref);
}

/**
 * Secondary title: the best title that is NOT the one being shown as primary,
 * or `undefined` when the record carries only one distinct title.
 *
 * This generalizes the old "the romaji title when it differs" rule, which was
 * correct only while primary was always English. Under `romaji` the romaji
 * title IS the primary, so the useful second line is the English one — hence
 * "the next distinct candidate" rather than a named field.
 */
export function getSecondaryTitle(a: TitleFields, pref: TitleLanguage = SHIPPED_TITLE_LANGUAGE): string | undefined {
  const primary = getPrimaryTitle(a, pref);
  return titleCandidates(a.catalog, pref).find(t => t && t !== primary) || undefined;
}

/** `getPrimaryTitle` for `AnimeRecord.catalog` (camelCase field names). */
export function getCatalogPrimaryTitle(c: CatalogTitleFields, pref: TitleLanguage = SHIPPED_TITLE_LANGUAGE): string {
  return titleCandidates(c, pref).find(t => t) || c.title;
}

/**
 * The poster to show for a title: the asked-for size, falling back to the
 * other one (AniList-only titles often carry just one). `medium` for cards and
 * thumbnails, `large` where the poster is the page's hero or a hover zoom.
 */
export function posterUrl(
  c: { mainPicture?: { medium?: string; large?: string } },
  size: 'medium' | 'large' = 'medium',
): string | undefined {
  const p = c.mainPicture;
  return size === 'large' ? p?.large || p?.medium : p?.medium || p?.large;
}

// ============================================================================
// Narrowing filters (shared by /api/anime/animes and /api/anime/recommendations)
// ============================================================================

export interface NarrowingFilters {
  mediaTypes?: string[];
  search?: string;
  minScore?: number | null;
  maxScore?: number | null;
  minYear?: number | null;
  maxYear?: number | null;
  /** MAL genre names (not AniList tags) — AND semantics: every listed genre must be present. */
  genres?: string[];
  /**
   * AniList tag names — AND semantics like `genres`, and a title answers to a
   * tag only at `TAG_FILTER_MIN_RANK` or above (`domain/tagVocabulary.ts`).
   */
  tags?: string[];
  /** MAL content-rating levels (`NSFW_LEVELS`) — OR semantics, see `getNsfwLevel`. */
  nsfw?: string[];
}

/**
 * MAL's three-value content rating (`white` safe, `gray` suggestive, `black`
 * explicit) plus `unknown`. MAL is the only provider supplying it, so every
 * AniList-only title is `unknown` (1,716 of 27,636 on the live store, against
 * 23,376 white / 2,544 gray / 0 black). `unknown` is its own chip rather than
 * being folded into `white`: "only safe" must not silently admit titles nobody
 * rated, and "hide gray" must not silently drop them either.
 */
export const NSFW_LEVELS = ['white', 'gray', 'black', 'unknown'] as const;
export type NsfwLevel = typeof NSFW_LEVELS[number];

export function getNsfwLevel(a: AnimeRecord): NsfwLevel {
  const v = a.catalog.nsfw;
  return v === 'white' || v === 'gray' || v === 'black' ? v : 'unknown';
}

/** Release year, preferring the season year, falling back to the start date. */
function animeYear(a: AnimeRecord): number | undefined {
  if (a.catalog.startSeason?.year) return a.catalog.startSeason.year;
  if (a.catalog.startDate && a.catalog.startDate.length >= 4) {
    const y = parseInt(a.catalog.startDate.slice(0, 4), 10);
    return Number.isFinite(y) ? y : undefined;
  }
  return undefined;
}

/**
 * Apply the "narrowing" filter dimensions that make sense on any anime list —
 * including the ranked recommendations feed. Deliberately excludes status,
 * season, hidden and sort (those are page-specific). `minScore`/`maxScore`
 * filter MAL's `mean` (not the personal score), matching CLAUDE.md.
 * Generic over the item type so extra fields (e.g. `recoMeta`) survive.
 */
export function applyNarrowingFilters<T extends AnimeRecord>(
  items: T[],
  f: NarrowingFilters
): T[] {
  let out = items;

  if (f.mediaTypes && f.mediaTypes.length > 0) {
    const wanted = f.mediaTypes.map(t => t.toLowerCase());
    out = out.filter(a => wanted.includes((a.catalog.mediaType || '').toLowerCase()));
  }

  if (f.search && f.search.trim()) {
    const term = f.search.toLowerCase();
    // Matches EVERY name a title carries, deliberately independent of the
    // `titleLanguage` display preference: you must be able to find a show by a
    // name it has, not only by the one currently rendered. `ja` matters most
    // here — a `native` reader sees Japanese titles, and without it could not
    // search for what is on screen.
    out = out.filter(a =>
      (a.catalog.title || '').toLowerCase().includes(term) ||
      (a.catalog.alternativeTitles?.en || '').toLowerCase().includes(term) ||
      (a.catalog.alternativeTitles?.ja || '').toLowerCase().includes(term)
    );
  }

  if (f.minScore != null && Number.isFinite(f.minScore)) {
    out = out.filter(a => !!a.catalog.mean && a.catalog.mean >= f.minScore!);
  }

  if (f.maxScore != null && Number.isFinite(f.maxScore)) {
    out = out.filter(a => !!a.catalog.mean && a.catalog.mean <= f.maxScore!);
  }

  if (f.minYear != null && Number.isFinite(f.minYear)) {
    out = out.filter(a => { const y = animeYear(a); return y != null && y >= f.minYear!; });
  }

  if (f.maxYear != null && Number.isFinite(f.maxYear)) {
    out = out.filter(a => { const y = animeYear(a); return y != null && y <= f.maxYear!; });
  }

  if (f.genres && f.genres.length > 0) {
    const wanted = f.genres;
    out = out.filter(a => {
      const names = new Set((a.catalog.genres || []).map(g => g.name));
      return wanted.every(g => names.has(g));
    });
  }

  if (f.tags && f.tags.length > 0) {
    const wanted = f.tags;
    out = out.filter(a => {
      const names = filterTagNames(a);
      return wanted.every(t => names.has(t));
    });
  }

  if (f.nsfw && f.nsfw.length > 0) {
    const wanted = new Set(f.nsfw);
    out = out.filter(a => wanted.has(getNsfwLevel(a)));
  }

  return out;
}

// ============================================================================
// Sorting (shared by /api/anime/animes and the credits pages)
// ============================================================================

/**
 * Order a record list by one of `SortColumn`'s catalog fields.
 *
 * Always copies first: `applyNarrowingFilters` hands back its input array by
 * reference when no filter applied, and that array can be the long-lived
 * `getAnimeForDisplay()` cache — sorting it in place would reorder every other
 * reader's view of the store.
 *
 * The four count/rank columns treat a MISSING value as last in both directions:
 * `rank` and `popularity` are 1 = best and absent on much of the catalog, so
 * the `|| 0` idiom the other columns use would float unranked titles to the top
 * on `asc`. The five original columns are kept byte-identical to what the main
 * list has always done.
 */
export function sortAnimeRecords<T extends AnimeRecord>(
  items: T[],
  column: SortColumn,
  direction: SortDirection,
  // Only `column: 'title'` reads it, but it is required rather than defaulted:
  // an alphabetical sort computed on English titles while the grid renders
  // romaji ones looks like a broken sort, and a silent default is exactly how
  // that would ship.
  titleLang: TitleLanguage,
): T[] {
  const dir = direction === 'asc' ? 1 : -1;

  // `null` = no value; sorted last whatever the direction.
  const numOrNull = (v: number | undefined): number | null => (typeof v === 'number' ? v : null);

  const valueOf = (a: T): string | number | null => {
    switch (column) {
      case 'title': return getPrimaryTitle(a, titleLang).toLowerCase();
      case 'mean': return a.catalog.mean || 0;
      case 'start_date': return a.catalog.startDate ? new Date(a.catalog.startDate).getTime() : 0;
      case 'status': return a.catalog.airingStatus || '';
      case 'num_episodes': return a.catalog.numEpisodes || 0;
      case 'rank': return numOrNull(a.catalog.rank);
      case 'popularity': return numOrNull(a.catalog.popularity);
      case 'num_list_users': return numOrNull(a.catalog.numListUsers);
      case 'num_scoring_users': return numOrNull(a.catalog.numScoringUsers);
      default: return a.catalog.mean || 0;
    }
  };

  return [...items].sort((a, b) => {
    const av = valueOf(a);
    const bv = valueOf(b);
    if (av === null || bv === null) {
      if (av === bv) return 0;
      return av === null ? 1 : -1;
    }
    if (av < bv) return -dir;
    if (av > bv) return dir;
    return 0;
  });
}

// Utility function to format season display with nice labels and colors

export const formatSeason = (year: number, season: string, t?: TFunction) => {
  const seasonMap: Record<string, { label: string; color: string }> = {
    'spring': { label: 'Spring', color: '#10B981' }, // Green
    'summer': { label: 'Summer', color: '#F59E0B' }, // Orange
    'fall': { label: 'Fall', color: '#EF4444' },     // Red
    'winter': { label: 'Winter', color: '#3B82F6' }  // Blue
  };

  const seasonInfo = seasonMap[season] || { label: season, color: '#6B7280' };
  // When a translator is supplied (client components), localize the season word;
  // server callers (no `t`) keep the English label.
  const seasonWord = t && seasonMap[season] ? t(`seasonName.${season}` as TranslationKey) : seasonInfo.label;
  return {
    label: `${seasonWord} ${year}`,
    color: seasonInfo.color
  };
}


export type SeasonInfos = { current: SeasonInfo; previous: SeasonInfo; next: SeasonInfo };

/**
 * The current season plus its neighbours, derived from today's date. This is
 * the single implementation of the season arithmetic — everything that needs a
 * "which season are we in" answer calls it.
 */
export function getSeasonInfos(): SeasonInfos {
  const currentDate = new Date();
  const currentYear = currentDate.getFullYear();

  // Determine current season
  const month = currentDate.getMonth(); // 0-11
  let currentSeason: SeasonName;
  if (month >= 0 && month <= 2) currentSeason = 'winter';
  else if (month >= 3 && month <= 5) currentSeason = 'spring';
  else if (month >= 6 && month <= 8) currentSeason = 'summer';
  else currentSeason = 'fall';

  // Determine previous season
  let prevYear = currentYear;
  let prevSeason: SeasonName;
  if (currentSeason === 'winter') { prevSeason = 'fall'; prevYear--; }
  else if (currentSeason === 'spring') prevSeason = 'winter';
  else if (currentSeason === 'summer') prevSeason = 'spring';
  else prevSeason = 'summer';

  // Determine next season
  let nextYear = currentYear;
  let nextSeason: SeasonName;
  if (currentSeason === 'winter') nextSeason = 'spring';
  else if (currentSeason === 'spring') nextSeason = 'summer';
  else if (currentSeason === 'summer') nextSeason = 'fall';
  else { nextSeason = 'winter'; nextYear++; }

  return {
    current: { year: currentYear, season: currentSeason },
    previous: { year: prevYear, season: prevSeason },
    next: { year: nextYear, season: nextSeason },
  };
}

/** Chronological order within a year — the axis every helper below counts on. */
const SEASON_ORDER: SeasonName[] = ['winter', 'spring', 'summer', 'fall'];

/**
 * The oldest season the pickers offer. Matches MAL's historical crawl floor
 * (`/api/anime/mal/historical-crawl` goes back to 1960), so the list never
 * proposes a season the store cannot possibly hold.
 */
export const EARLIEST_SEASON_YEAR = 1960;

/** `"2026-summer"` — the identity key for a season, as used by the URL codec. */
export function seasonKey(s: SeasonInfo): string {
  return `${s.year}-${s.season}`;
}

export function sameSeason(a: SeasonInfo, b: SeasonInfo): boolean {
  return a.year === b.year && a.season === b.season;
}

/**
 * Move `delta` seasons forward (positive) or back (negative), rolling the year.
 * Seasons are a single ordinal axis (`year * 4 + index`), so the arithmetic is
 * one line rather than the four-branch cascade `getSeasonInfos` grew.
 */
export function shiftSeason({ year, season }: SeasonInfo, delta: number): SeasonInfo {
  const abs = year * 4 + SEASON_ORDER.indexOf(season) + delta;
  return { year: Math.floor(abs / 4), season: SEASON_ORDER[((abs % 4) + 4) % 4] };
}

/**
 * Every season from the NEXT one (the furthest ahead the catalog is crawled)
 * down to winter `EARLIEST_SEASON_YEAR`, newest first — the vocabulary of the
 * simple season picker. ~270 entries, derived rather than read from the store:
 * a season with no rows is a legitimate (empty) answer, and asking the catalog
 * would cost a request for a list that never changes within a session.
 */
export function listSeasonsDesc(): SeasonInfo[] {
  const newest = getSeasonInfos().next;
  const count = (newest.year - EARLIEST_SEASON_YEAR) * 4 + SEASON_ORDER.indexOf(newest.season) + 1;
  return Array.from({ length: count }, (_, i) => shiftSeason(newest, -i));
}

// ============================================================================
// Effective personal state (the "local cache authority" seam)
// ============================================================================
//
// The user notes anime in SIMKL (SIMKL → MAL one-way), so SIMKL is the
// authority for PERSONAL fields; MAL is the fallback; an anonymously-imported
// The AniList list is the LOWEST fallback tier, so an
// AniList-only user still gets their state while existing MAL/SIMKL users are
// unaffected (their higher tiers win). Precedence: SIMKL > MAL > AniList. Every
// personal read used for filtering, seeding, or exclusion goes through these
// three helpers so the precedence lives in exactly one place. Catalog fields
// (mean, genres, studios…) stay MAL — these helpers are personal-only.

/**
 * Effective personal watch status (SIMKL-first, then MAL, then AniList). A thin
 * read of the hydration engine's `personal` projection — `toAnimeRecord` already
 * applied this precedence via `DEFAULT_PERSONAL_PRECEDENCE`, so there is one
 * implementation, not two.
 */
export function getEffectiveStatus(anime: AnimeRecord): string | undefined {
  return anime.personal.status;
}

/** Effective personal score on the shared 1–10 scale. See `getEffectiveStatus`. */
export function getEffectiveScore(anime: AnimeRecord): number | undefined {
  return anime.personal.score;
}

/** Effective watched-episode progress. See `getEffectiveStatus`. */
export function getEffectiveProgress(anime: AnimeRecord): number | undefined {
  return anime.personal.progress;
}

/**
 * When you last watched this title — SIMKL's `watched_at`, an ISO instant.
 *
 * ⚠️ Deliberately NOT a precedence read like the three above: SIMKL is the only
 * provider with a usable watch clock (MAL's `updated_at` is a bulk-sync artefact,
 * AniList's import carries no date, local's is an edit mtime — measured in
 * `api/anime/activity.ts`). One function so `/activity` and every other "most
 * recently watched" order read the same clock. Advances per EPISODE, not per
 * completion.
 */
export function getLastWatchedAt(anime: AnimeRecord): string | undefined {
  return anime.sources.simkl?.watched_at || undefined;
}

/**
 * Is this title's rating intent in force? Only while it is genuinely unrated —
 * the annotation answers "why is this completed title unscored", so a score
 * settles the question and the intent stops applying. `writePersonal` clears it
 * on a real score write; this guard is the belt to that braces, and is what
 * keeps a stale entry from ever being *displayed* as one.
 */
export function getRatingIntent(anime: AnimeRecord): RatingIntent | undefined {
  if (!anime.ratingIntent) return undefined;
  return getEffectiveScore(anime) == null ? anime.ratingIntent : undefined;
}

/**
 * The single value the status filter and the status badge both key on — the
 * effective status, REPLACED by the rating intent where one is in force.
 *
 * Replacement, not addition, is what makes the status filter a partition again:
 * a title marked « À revoir » answers to that chip and no longer to
 * « Terminé », exactly as an unstatused title answers only to `not_defined`.
 * Filtering « Terminé » would otherwise still return the whole completed pile
 * and the two new chips would narrow nothing.
 */
export function getStatusFilterKey(anime: AnimeRecord): string | undefined {
  return getRatingIntent(anime) ?? getEffectiveStatus(anime);
}

export function formatUserStatus(status?: string) {
  if (!status) return 'Unknown';
  return status.replace(/_/g, ' ').replace(/\b\w/g, l => l.toUpperCase());
}

// ============================================================================
// Hydration engine
// ============================================================================
//
// One generic mechanism for both `catalog` and `personal`: each provider
// exposes a partial extractor (`catalogFromMal`, `catalogFromAnilist`, …), a
// precedence-merge walks every field the extractors produced and picks the
// first source in precedence order that has a defined value, and records that
// source in a sibling `provenance` map. Values stay flat — `record.catalog.title`
// is the string, no `.value` wrapper — so no consumer needs to change shape.

/**
 * Default catalog field precedence: MAL-first, matching pre-Phase-C behavior
 * exactly. AniList wins only where MAL is absent (e.g. an AniList-only title)
 * — flipping the DEFAULT before MAL coverage is universal would blank fields
 * for titles the AniList crawler hasn't reached yet. `simkl` is included for
 * uniformity (see `catalogFromSimkl`) but never wins today: it contributes no
 * catalog fields.
 */
export const DEFAULT_CATALOG_PRECEDENCE: CatalogSource[] = ['mal', 'anilist', 'simkl'];

/**
 * Per-field catalog precedence overrides, layered over
 * `DEFAULT_CATALOG_PRECEDENCE`. A field absent from this map uses the default,
 * so the common case stays a one-liner and this map holds only the fields whose
 * ordering is a deliberate, argued decision.
 *
 * Since E5 this is the **shipped default**, not the last word: the user's
 * `settings.json` overrides layer on top of it (`getCatalogPrecedenceByField` in
 * `config/settings.ts`). Clearing a field in `/settings` restores the entry
 * here, which is why the arguments below still matter.
 *
 * The point of per-field ordering (docs/DECISIONS.md, E1) is that "which
 * provider is the catalog authority" is not one question — MAL wins `mean` on
 * voter count while AniList would win a field like `synopsis` on freshness, and
 * a single global array cannot express both.
 *
 * Current entries:
 *
 * - **`mean` → MAL, explicitly.** MAL's larger voter base gives a more reliable
 *   central tendency, and `mean` backs the `minScore`/`maxScore` filters — a
 *   mixed source would mean mixed filter semantics inside one sorted list. It
 *   already won by falling through the default; pinning it states the reason so
 *   a future default flip cannot silently take it.
 *
 * Deliberately NOT here:
 *
 * - **`genres`** — not a precedence question at all. Merged element-wise by
 *   `unionGenres`, which runs after this map and overrides whatever it chose.
 * - **`studios`** — measured, and MAL simply covers more (15,391 titles vs
 *   12,254). AniList's 524 unique titles already fall through under the default,
 *   so an override would gain nothing and only swap id namespaces. See
 *   docs/DECISIONS.md.
 */
export const CATALOG_PRECEDENCE_BY_FIELD: Partial<Record<keyof AnimeCatalog, CatalogSource[]>> = {
  mean: ['mal', 'anilist', 'simkl'],
};

/**
 * The precedence a given catalog field resolves under. Single seam, so the
 * inspector page (E6) and the `/settings` editor (E5) report exactly what the
 * merge did rather than re-deriving it.
 */
export function catalogPrecedenceFor(
  field: keyof AnimeCatalog,
  base: CatalogSource[] = DEFAULT_CATALOG_PRECEDENCE,
  byField: Partial<Record<keyof AnimeCatalog, CatalogSource[]>> = CATALOG_PRECEDENCE_BY_FIELD
): CatalogSource[] {
  return byField[field] ?? base;
}

// ── The configurable surface (E5) ────────────────────────────────────────────
//
// Client-safe: the settings page renders from these and the settings API
// validates against them, so the editor's option list and the merge's accepted
// values cannot drift apart. The *stored* shape stays a full ordering array —
// the mechanism is general — even though the UI only asks "who wins", for the
// reason stated on `CATALOG_CONTRIBUTORS`.

/** A per-field catalog ordering map, as stored in `settings.json`. */
export type CatalogPrecedenceOverrides = Partial<Record<keyof AnimeCatalog, CatalogSource[]>>;

/**
 * Providers that can actually supply a catalog field. `catalogFromSimkl` and
 * `catalogFromLocal` return `{}` — SIMKL's public API adds nothing MAL doesn't
 * already give, and the local provider is personal-only — so ordering them is a
 * knob attached to nothing. The real question every configurable field asks is
 * MAL or AniList, and offering the six permutations of a three-element array
 * would dress that up as five decisions it isn't.
 */
export const CATALOG_CONTRIBUTORS: CatalogSource[] = ['mal', 'anilist'];

/**
 * Catalog fields whose ordering is worth configuring: the ones **both**
 * contributors produce, so precedence genuinely arbitrates. Every other field
 * has exactly one possible supplier and a setting for it would be inert.
 *
 * Tracks `catalogFromAnilist`'s key set (MAL's is a superset) minus `genres`,
 * which is not a precedence question at all — `unionGenres` merges it
 * element-wise afterwards and overrides whatever the merge chose. Adding an
 * AniList catalog field means adding it here too; the inspector page shows the
 * field either way, so the failure mode is a missing knob, not a wrong value.
 */
export const CONFIGURABLE_CATALOG_FIELDS: (keyof AnimeCatalog)[] = [
  'title',
  'alternativeTitles',
  'mainPicture',
  'pictures',
  'synopsis',
  'startDate',
  'mean',
  'numListUsers',
  'mediaType',
  'airingStatus',
  'numEpisodes',
  'startSeason',
  'studios',
];

/**
 * The full ordering that makes `winner` win: it moves to the front and everyone
 * else keeps their relative order in `base`. Storing the whole array rather than
 * just the winner keeps `settings.json` in the shape `mergeWithProvenance`
 * consumes, so nothing has to reconstitute an ordering at read time.
 *
 * `base` defaults to `CATALOG_CONTRIBUTORS`, **not** `DEFAULT_CATALOG_PRECEDENCE`.
 * A stored ordering is an order among the providers that can actually fill the
 * field, so a tail of providers whose extractors return `{}` would be noise the
 * validator then has to accept. It did not accept it: building over the default
 * appended `simkl`, `sanitizeCatalogPrecedence` rejected the entry as containing
 * a non-contributor, and every save silently persisted nothing.
 */
export function catalogOrderingWithWinner(
  winner: CatalogSource,
  base: CatalogSource[] = CATALOG_CONTRIBUTORS
): CatalogSource[] {
  return [winner, ...base.filter(s => s !== winner)];
}

/** The provider an ordering puts first — the inverse of `catalogOrderingWithWinner`. */
export function catalogWinnerOf(ordering: CatalogSource[]): CatalogSource | undefined {
  return ordering[0];
}

/**
 * Personal-state precedence: SIMKL > MAL > AniList — exactly the pre-Phase-C
 * `getEffective*` order. `local`'s position is NOT baked here: it's inserted by
 * `resolveLocalPrecedence` (top or bottom) only when the local provider is
 * enabled, so the default array preserves today's behavior byte-for-byte.
 */
export const DEFAULT_PERSONAL_PRECEDENCE: ProvenanceSource[] = ['simkl', 'mal', 'anilist'];

/**
 * Drop every EXTERNAL provider that is not connected from a personal
 * precedence. `local` is left alone — whether it takes part is
 * `resolveLocalPrecedence`'s question.
 *
 * ⚠️ Disconnecting a provider clears its token and nothing else: its slice
 * (`personal/simkl.json`…) stays on disk on purpose, since SIMKL's `watched_at`
 * is the only pre-log watch history. Left in the precedence, that FROZEN copy
 * kept winning — live: SIMKL disconnected, Elaina set to « Abandonné » on MAL
 * and AniList, the app still showing SIMKL's « En cours 1/12», and the nightly
 * AniList push about to write it back.
 */
export function connectedPersonalPrecedence(
  base: ProvenanceSource[],
  isConnected: (id: ProvenanceSource) => boolean
): ProvenanceSource[] {
  return base.filter(id => id === 'local' || isConnected(id));
}

/** How the local tier sits relative to the external providers. */
export type LocalPrecedenceMode = 'auto' | 'localTop' | 'localBottom';

/**
 * Insert `local` into a base personal-precedence array.
 * Pure and client-safe so the settings page can preview the resolved order.
 *
 * - `localTop`    → local wins over every external source.
 * - `localBottom` → local is the last resort (never shadows an external edit).
 * - `auto`        → bottom when a writable external provider is connected (model B,
 *                   "write-through, no shadowing"), top when local is the only source.
 */
export function resolveLocalPrecedence(
  mode: LocalPrecedenceMode,
  base: ProvenanceSource[],
  opts: { hasWritableExternal: boolean }
): ProvenanceSource[] {
  if (mode === 'localTop') return ['local', ...base];
  if (mode === 'localBottom') return [...base, 'local'];
  return opts.hasWritableExternal ? [...base, 'local'] : ['local', ...base];
}

/**
 * Generic precedence merge: for every field any extractor produced, walk that
 * field's precedence and take the first source with a defined value, recording
 * which source won in a sibling provenance map. A field no source touched is
 * simply absent from both `merged` and `provenance`.
 *
 * Precedence is resolved **per field**: `byField` supplies an ordering for the
 * fields that have a deliberate one, and everything else uses `precedence`.
 * Passing no `byField` reproduces the old single-array behaviour exactly, which
 * is what the personal merge still does (SIMKL > MAL > AniList is one decision
 * for the whole block, not a per-field one).
 *
 * Note `value !== undefined` is the test, so a field an extractor sets to an
 * empty array WINS. Extractors must emit `undefined` for "this provider has no
 * value" — see the `genres`/`studios` note in `providers/anilist/sync.ts`.
 */
function mergeWithProvenance<T extends object>(
  precedence: ProvenanceSource[],
  extracted: Partial<Record<ProvenanceSource, Partial<T>>>,
  byField?: Partial<Record<keyof T, ProvenanceSource[]>>
): { merged: Partial<T>; provenance: Partial<Record<keyof T, ProvenanceSource>> } {
  const merged: Partial<T> = {};
  const provenance: Partial<Record<keyof T, ProvenanceSource>> = {};
  const allKeys = new Set<keyof T>();
  for (const values of Object.values(extracted)) {
    if (!values) continue;
    for (const key of Object.keys(values) as (keyof T)[]) allKeys.add(key);
  }
  for (const key of allKeys) {
    for (const source of byField?.[key] ?? precedence) {
      const values = extracted[source];
      const value = values ? values[key] : undefined;
      if (value !== undefined) {
        merged[key] = value;
        provenance[key] = source;
        break;
      }
    }
  }
  return { merged, provenance };
}

// ── Genre union ──────────────────────────────────────────────────────────────
//
// `genres` is the ONE catalog field merged element-wise instead of by precedence
// (docs/DECISIONS.md, E3). Every other field takes
// its value wholesale from the first provider in precedence that has one.
//
// Why genres get the exception, when `studios` explicitly does NOT:
//
//  - Genres are identified by NAME. AniList exposes them as names only (synthetic
//    `id: 0`) and every consumer keys on `name`, so dedupe is a Set and no
//    cross-source identity problem exists. Studios are id-keyed across two
//    namespaces, so a union there needs an identity answer first — and measured,
//    it would list the same studio twice on 4.6% of titles while adding a real
//    one on only 7.6%.
//  - The union genuinely adds data: measured on the live store, AniList
//    contributes a genre MAL omits on 45.6% of both-present titles (11,087
//    assignments — `Slice of Life` alone on 1,893 titles).
//
// Vocabulary is unaffected: MAL carries 78 values, AniList 19, and `Thriller` is
// the only AniList-only name — which is MAL's `Suspense` under another label.

/**
 * AniList genre names that denote a MAL genre under a different label. Without
 * the alias the union lists both spellings as separate genres, splitting the
 * filter and the reco IDF profile for one concept.
 */
const GENRE_ALIASES: Record<string, string> = { thriller: 'Suspense' };

/**
 * Identity key for a catalog value that is named rather than stably identified
 * — genres and studios both qualify, for the same reason: their provider ids do
 * not survive a crossing between MAL's and AniList's namespaces, so the name is
 * the only key the two sources agree on.
 *
 * Case- and punctuation-insensitive, whitespace stripped, which is what makes
 * `P.A. Works` and `P.A.WORKS` one studio. Measured agreement across the live
 * store: **87.9%** of titles carrying studios from both providers have
 * name-identical sets under this key. The residue is genuine aliasing
 * (`Gallop` / `Studio Gallop`) that only a hand-written table would collapse —
 * see docs/DECISIONS.md.
 */
export const catalogNameKey = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * Element-wise union of every provider's genres, deduped by normalized name and
 * ordered by catalog precedence — so a genre both providers carry keeps the
 * higher-precedence provider's entry (and therefore MAL's real genre id, rather
 * than AniList's synthetic 0).
 *
 * Returns `undefined` rather than `[]` when no provider had genres, matching the
 * merge's own "absent means absent" contract.
 */
function unionGenres(
  precedence: ProvenanceSource[],
  extracted: Partial<Record<ProvenanceSource, Partial<AnimeCatalog>>>
): Genre[] | undefined {
  const out: Genre[] = [];
  const seen = new Set<string>();
  for (const source of precedence) {
    for (const genre of extracted[source]?.genres ?? []) {
      const name = GENRE_ALIASES[catalogNameKey(genre.name)] ?? genre.name;
      const key = catalogNameKey(name);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ ...genre, name });
    }
  }
  return out.length > 0 ? out : undefined;
}

/** MAL's raw shape → the provider-neutral `AnimeCatalog` field names. */
function catalogFromMal(mal?: MALAnime): Partial<AnimeCatalog> {
  if (!mal) return {};
  return {
    title: mal.title,
    alternativeTitles: mal.alternative_titles,
    mainPicture: mal.main_picture,
    pictures: mal.pictures,
    synopsis: mal.synopsis,
    background: mal.background,
    startDate: mal.start_date,
    endDate: mal.end_date,
    mean: mal.mean,
    rank: mal.rank,
    popularity: mal.popularity,
    numListUsers: mal.num_list_users,
    numScoringUsers: mal.num_scoring_users,
    nsfw: mal.nsfw,
    genres: mal.genres,
    mediaType: mal.media_type,
    airingStatus: mal.status,
    numEpisodes: mal.num_episodes,
    startSeason: mal.start_season,
    broadcast: mal.broadcast,
    source: mal.source,
    averageEpisodeDuration: mal.average_episode_duration,
    rating: mal.rating,
    relatedAnime: mal.related_anime,
    studios: mal.studios,
  };
}

/**
 * AniList's catalog crawler shape → `AnimeCatalog` field names (see
 * `AniListMetaEntry.catalog`'s doc comment — already MAL-vocabulary-normalized
 * at crawl time). This is what lets an AniList-only title (no MAL slice)
 * render a full row.
 */
function catalogFromAnilist(entry?: AniListMetaEntry): Partial<AnimeCatalog> {
  const c = entry?.catalog;
  if (!c) return {};
  return {
    title: c.title,
    alternativeTitles: c.titleEnglish ? { synonyms: [], en: c.titleEnglish, ja: c.titleRomaji ?? '' } : undefined,
    mainPicture: c.coverImage,
    pictures: c.coverImage ? [c.coverImage] : undefined,
    synopsis: c.synopsis,
    startDate: c.startDate,
    mean: c.mean,
    numListUsers: c.numListUsers,
    genres: c.genres,
    mediaType: c.mediaType,
    airingStatus: c.airingStatus,
    numEpisodes: c.numEpisodes,
    startSeason: c.startSeason,
    studios: c.studios,
  };
}

/**
 * SIMKL contributes no catalog fields today (its public API has no tags/genre
 * detail beyond what MAL already gives — see CLAUDE.md's SIMKL section). Wired
 * uniformly with the other extractors so a future SIMKL catalog field is a
 * one-line addition here, not a new merge path.
 */
function catalogFromSimkl(): Partial<AnimeCatalog> {
  return {};
}

/**
 * The local provider is personal-only — it contributes no catalog fields.
 * No-op, wired uniformly with the other catalog extractors (`CatalogSource =
 * ProvenanceSource`, so `'local'` is nominally a catalog source); it never wins
 * a catalog field, being absent from `DEFAULT_CATALOG_PRECEDENCE`.
 */
function catalogFromLocal(): Partial<AnimeCatalog> {
  return {};
}

/**
 * The raw per-provider slices `toAnimeRecord` hydrates from — exactly what
 * `getAnimeRecord` gathers per canonical id before any merging happens.
 * `mal` is optional: a canonical id anchored only by AniList (no MAL slice)
 * still produces a full record.
 */
export interface RawAnimeSlices {
  mal?: MALAnime;
  malPersonal?: MALPersonalEntry;
  simkl?: SimklPersonalEntry;
  anilistMeta?: AniListMetaEntry;
  anilistPersonal?: AniListPersonalEntry;
  local?: LocalPersonalEntry;
  hidden?: boolean;
  ratingIntent?: RatingIntent;
  discrepancy?: Discrepancy | null;
  crosswalk?: SourceIds;
}

// ============================================================================
// Precedence inspector (E6) — a READER, not a new data path
// ============================================================================

/** Per-provider normalized catalog views — the inputs the merge chose between. */
export type CatalogBySource = Partial<Record<CatalogSource, Partial<AnimeCatalog>>>;

/**
 * Rebuild each provider's normalized catalog view from a record's raw slices.
 *
 * The same extractors `toAnimeRecord` feeds the merge, so the inspector compares
 * providers on the **neutral field names** (`numEpisodes`) rather than on their
 * raw shapes (MAL's `num_episodes` vs AniList's `numEpisodes`) — which is the
 * only way the comparison is readable by eye.
 */
export function extractCatalogBySource(sources: AnimeRecord['sources']): CatalogBySource {
  return {
    mal: catalogFromMal(sources.mal),
    anilist: catalogFromAnilist(sources.anilist),
    simkl: catalogFromSimkl(),
    local: catalogFromLocal(),
  };
}

/** How a field's final value was arrived at. */
export type CatalogMergeMode = 'precedence' | 'union';

export interface CatalogFieldExplain {
  field: keyof AnimeCatalog;
  mergeMode: CatalogMergeMode;
  /** The ordering this field resolved under — its override, or the default. */
  precedence: CatalogSource[];
  /**
   * Which provider supplied the value. `undefined` for a `union` field, where
   * "who won" is the wrong question.
   */
  winner?: ProvenanceSource;
  /** The value actually sitting on `record.catalog`. */
  effective: unknown;
  /** Every provider's value for this field, losers included. */
  bySource: Partial<Record<CatalogSource, unknown>>;
  /** More than one provider offered a value — i.e. precedence really decided something. */
  contested: boolean;
}

/**
 * Per-field account of how `record.catalog` was assembled: the winning value,
 * the winning provider, the ordering in force, and every provider's raw value.
 *
 * Everything here already exists on the record — this only arranges it, which is
 * why the inspector needs no bespoke API. Pure and client-safe.
 *
 * Contested fields sort first: on a debugging surface the interesting rows are
 * the ones where providers disagreed, not the thirty where only MAL had anything.
 */
export function explainCatalogPrecedence(
  record: AnimeRecord,
  base: CatalogSource[] = DEFAULT_CATALOG_PRECEDENCE,
  byField: Partial<Record<keyof AnimeCatalog, CatalogSource[]>> = CATALOG_PRECEDENCE_BY_FIELD
): CatalogFieldExplain[] {
  const bySource = extractCatalogBySource(record.sources);

  // Field list = every key any provider produced. Derived rather than hardcoded,
  // so a new catalog field appears here without touching this function.
  const fields = new Set<keyof AnimeCatalog>();
  for (const values of Object.values(bySource)) {
    for (const key of Object.keys(values ?? {}) as (keyof AnimeCatalog)[]) fields.add(key);
  }

  const rows = [...fields].map<CatalogFieldExplain>(field => {
    const values: Partial<Record<CatalogSource, unknown>> = {};
    let present = 0;
    for (const source of Object.keys(bySource) as CatalogSource[]) {
      const value = bySource[source]?.[field];
      if (value === undefined) continue;
      values[source] = value;
      present++;
    }
    // `genres` is unioned AFTER the merge, so its provenance entry names whoever
    // the merge happened to pick and means nothing. Reporting that as a winner is
    // the one lie this page could most easily tell, on the page whose entire job
    // is to stop people re-deriving this.
    const mergeMode: CatalogMergeMode = field === 'genres' ? 'union' : 'precedence';
    return {
      field,
      mergeMode,
      precedence: catalogPrecedenceFor(field, base, byField),
      winner: mergeMode === 'union' ? undefined : record.provenance.catalog[field],
      effective: record.catalog[field],
      bySource: values,
      contested: present > 1,
    };
  });

  return rows.sort((a, b) =>
    Number(b.contested) - Number(a.contested) || a.field.localeCompare(b.field)
  );
}

/** What an inline provenance chip needs to say about one catalog field. */
export interface CatalogFieldOrigin {
  /** Provider that supplied the effective value. Absent on a unioned field. */
  source?: ProvenanceSource;
  /** More than one provider offered a value — precedence really arbitrated. */
  contested: boolean;
  /** Merged element-wise (`genres`), so "who won" is the wrong question. */
  union: boolean;
}

/**
 * The lean, per-field projection of `explainCatalogPrecedence` — enough to label
 * a displayed value with its origin, without the losing values.
 *
 * Derived from the same function `/precedence` renders rather than read straight
 * off `record.provenance.catalog`, so the inline chips and the inspector cannot
 * disagree about `genres` (whose provenance entry names whoever the merge picked
 * before `unionGenres` overrode it) or about which fields were contested.
 *
 * A field no provider produced is simply absent — the caller then renders no
 * chip, rather than one claiming a source for a `—`.
 */
export function catalogFieldOrigins(
  record: AnimeRecord,
  base: CatalogSource[] = DEFAULT_CATALOG_PRECEDENCE,
  byField: Partial<Record<keyof AnimeCatalog, CatalogSource[]>> = CATALOG_PRECEDENCE_BY_FIELD
): Partial<Record<keyof AnimeCatalog, CatalogFieldOrigin>> {
  const out: Partial<Record<keyof AnimeCatalog, CatalogFieldOrigin>> = {};
  for (const row of explainCatalogPrecedence(record, base, byField)) {
    out[row.field] = {
      source: row.winner,
      contested: row.contested,
      union: row.mergeMode === 'union',
    };
  }
  return out;
}

/**
 * Build the provider-neutral `AnimeRecord` from a canonical id's raw slices
 * via the generic hydration engine above. `personal` reproduces the exact
 * `getEffective*` precedence (SIMKL > MAL > AniList) so there remains one
 * implementation of "which source wins" for personal state; `sources` keeps
 * every raw slice verbatim so nothing is lost in the merge.
 */
export function toAnimeRecord(
  slices: RawAnimeSlices,
  canonicalId: string,
  catalogPrecedence: CatalogSource[] = DEFAULT_CATALOG_PRECEDENCE,
  personalPrecedence: ProvenanceSource[] = DEFAULT_PERSONAL_PRECEDENCE,
  catalogPrecedenceByField: Partial<Record<keyof AnimeCatalog, CatalogSource[]>> = CATALOG_PRECEDENCE_BY_FIELD
): AnimeRecord {
  const { mal, malPersonal, simkl, anilistMeta, anilistPersonal, local, hidden, ratingIntent, discrepancy, crosswalk } = slices;

  const catalogExtracted = {
    mal: catalogFromMal(mal),
    anilist: catalogFromAnilist(anilistMeta),
    simkl: catalogFromSimkl(),
    local: catalogFromLocal(),
  };
  const { merged: catalogMerged, provenance: catalogProvenance } = mergeWithProvenance<AnimeCatalog>(
    catalogPrecedence,
    catalogExtracted,
    catalogPrecedenceByField
  );
  // `genres` is unioned across providers rather than taken wholesale — see
  // `unionGenres`. Provenance keeps naming the highest-precedence contributor
  // (what the merge already chose); the inspector page surfaces every provider's
  // raw list, which is where the full picture belongs.
  const unionedGenres = unionGenres(catalogPrecedence, catalogExtracted);
  if (unionedGenres) catalogMerged.genres = unionedGenres;
  const providerStates = buildProviderStates({ mal, malPersonal, simkl, anilist: anilistPersonal, local, anilistMeta }, personalPrecedence);
  const { merged: personalMerged, provenance: personalProvenance } = mergeWithProvenance<AnimePersonal>(
    personalPrecedence,
    {
      mal: toAnimePersonal(providerStates.mal),
      simkl: toAnimePersonal(providerStates.simkl),
      anilist: toAnimePersonal(providerStates.anilist),
      local: toAnimePersonal(providerStates.local),
    }
  );

  return {
    id: canonicalId,
    crosswalk: crosswalk ?? (mal ? { mal: mal.id } : {}),
    catalog: {
      // `title`/`genres`/`pictures`/`relatedAnime`/`studios` are non-optional on
      // `AnimeCatalog` — fall back to empty rather than `undefined` when no
      // source had a value (should only happen for a not-yet-hydrated record).
      ...catalogMerged,
      title: catalogMerged.title ?? '',
      genres: catalogMerged.genres ?? [],
      pictures: catalogMerged.pictures ?? [],
      relatedAnime: catalogMerged.relatedAnime ?? [],
      studios: catalogMerged.studios ?? [],
    },
    personal: personalMerged,
    provenance: { catalog: catalogProvenance, personal: personalProvenance },
    sources: { mal, malPersonal, simkl, anilist: anilistMeta, anilistPersonal, local },
    hidden,
    ratingIntent,
    discrepancy,
  };
}
