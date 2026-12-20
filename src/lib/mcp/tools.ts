/**
 * The MCP tool handlers — thin adapters over the existing domain functions.
 *
 * **Read-only about the RECORD, with one deliberate carve-out: boxes.** Nothing
 * under `src/lib/mcp/` may import a write path; that is enforced in
 * `eslint.config.mjs` rather than left to discipline, the same way the
 * client-side store guard is. A tool that rates, syncs, hides or pushes to a
 * provider still does not belong here — the surface exists so a model can ASK
 * about the local record, not edit it.
 *
 * `user/boxes.json` is the exception, opened deliberately (see the "/boxes"
 * section of CLAUDE.md). The reason it is a good one and rating is not: a box is
 * a JUDGEMENT the owner is trying to articulate, and articulating "what these
 * eight shows have in common" is the thing a model is actually good at, while
 * the metadata ranker measurably cannot do it for a form or tone axis. A score
 * is the opposite — it is the owner's own verdict, the ground truth every ranking
 * here is measured against, and a model has no standing to write one.
 *
 * ⚠️ The carve-out is NARROW and the lint rule keeps it that way: `deleteBox` is
 * still blocked by name. Filling a box wrong costs a few chip clicks to undo;
 * dropping one throws away labeling that exists nowhere else and that no provider
 * can re-supply.
 *
 * Server-only (reads the store).
 */
import { getAllAnilistCast, getAnimeByCanonicalId, getAnimeForDisplay, isCanonicalId } from '@/lib/store';
import { searchCatalog, MIN_QUERY_LENGTH } from '@/lib/domain/globalSearch';
import { computeStats, STATS_DIMENSIONS, type StatsDimension } from '@/lib/domain/stats';
import { computeFeed } from '@/lib/reco/feed';
import { getRecommendationsData } from '@/lib/reco/data';
// Readers only — the two writers are blocked by name in eslint.config.mjs.
import { getMutedSeedAnime } from '@/lib/reco/seedMutes';
import { loadSimilarTo, type SimilarSources } from '@/lib/reco/similarFetch';
import type { Lang } from '@/lib/i18n';
import { buildRelationIndex, resolveRelations, type RelationIndex } from '@/lib/domain/relations';
import {
  applyNarrowingFilters,
  getEffectiveScore,
  getEffectiveStatus,
  getPrimaryTitle,
  sortAnimeRecords,
} from '@/lib/domain/animeUtils';
import { getGenreVocabulary, type GenreVocabulary } from '@/lib/domain/genreVocabulary';
import {
  GAP_ROWS, TIER_SCORES, TIER_STATUSES,
  clampGapRow, gapOf, meanRow, providerMeans, type GapProvider, type TierAxis,
} from '@/lib/domain/tierGap';
import {
  projectCard, projectDetail, projectListCard, type McpAnimeCard, type McpAnimeDetail, type McpListCard,
} from '@/lib/mcp/project';
import { sortByAffinity } from '@/lib/reco/affinity';
// Reads the marks only — the ignored set and favourite people it scores with are
// read-only there, their writers blocked by name in eslint.config.mjs.
import { getListMarks } from '@/lib/reco/listMarks';
import { subTierReader, type SubTierOf } from '@/lib/domain/subTiers';
// Reader only — `setSubTierLayout` is blocked by name in eslint.config.mjs.
import { getSubTiers } from '@/lib/user/subTiers';
import {
  getBoxes, getBox, createBox, updateBox, setBoxMembers, rankBoxCandidates,
  editBoxExcluded, editBoxGroups, setBoxProfile, BOX_TAG_MIN_RANK,
} from '@/lib/reco/boxes';
import {
  getGroups, getGroup, createGroup, updateGroup, editGroupMembers,
} from '@/lib/reco/groups';
// Readers only — the profile writers and `setBoxProfile` are blocked by name.
import { getBoxProfile, getProfiles, getProfile, boxesUsingProfile, createProfile, updateProfile } from '@/lib/reco/profiles';
import {
  sanitizeProfileWeights, isProfileField, profileFieldBounds, setProfileField, resetProfileField,
  type RecoProfile, type ProfileField, type ProfileWeights,
} from '@/lib/reco/profileWeights';
import { previewProfile } from '@/lib/reco/profilePreview';
import { shiftsAgainst, tunesNothing, type RankShift } from '@/lib/reco/profileBaseline';
import { SOURCE_META, ANCHORED_WEIGHTS } from '@/lib/reco/weights';
import { STAFF_FAMILIES } from '@/lib/reco/staffFields';
import { resolveBoxUnits, faceUnits, groupsPresentIn } from '@/lib/domain/boxUnits';
import { buildBoxComposition, type BoxComposition } from '@/lib/domain/boxComposition';
import { getFranchiseIndex } from '@/lib/domain/franchise';
import { DEFAULT_BOX_EMOJI, type UserGroup } from '@/models/anime';
import type { AnimeRecord, RecoContribution, RecoMeta, SortColumn } from '@/models/anime';
import type { TitleLanguage } from '@/lib/url/viewDefaults';
import { getPlaylists, getPlaylist, createPlaylist, updatePlaylist, deletePlaylist } from '@/lib/curated/playlists';
import { checkEntries, imageKind } from '@/lib/domain/playlists';
// Reader only — the writers are blocked by name in eslint.config.mjs.
import { getPlaylistCredits, type PlaylistCreditMap } from '@/lib/user/playlistCredit';
import type { Playlist } from '@/models/anime';

/** Default page size for list_anime; the tool schema caps the ceiling. */
const DEFAULT_LIST_LIMIT = 20;

/**
 * Relation index + id lookup, memoized on the row array's IDENTITY — the same
 * trick `getFranchiseIndex` / `domain/genreVocabulary` use. The row cache
 * rebuilds exactly when a slice file changes on disk, so a new array means
 * stale indexes.
 */
const relationIndexes = new WeakMap<AnimeRecord[], RelationIndex>();
const recordsById = new WeakMap<AnimeRecord[], Map<string, AnimeRecord>>();

function relationIndexFor(rows: AnimeRecord[]): RelationIndex {
  let idx = relationIndexes.get(rows);
  if (!idx) { idx = buildRelationIndex(rows); relationIndexes.set(rows, idx); }
  return idx;
}

function byIdFor(rows: AnimeRecord[]): Map<string, AnimeRecord> {
  let map = recordsById.get(rows);
  if (!map) { map = new Map(rows.map(a => [a.id, a])); recordsById.set(rows, map); }
  return map;
}

/**
 * The owner's sub-tiers (`user/sub_tiers.json`, the decimal rungs inside a score
 * on `/tier`) as every tool reads them. ⚠️ Pass the WHOLE row array, never a
 * filtered one: which scores are split is a question about the whole list (see
 * `subTierReader`). Not memoized — the store is a few hundred keys behind the
 * parse cache.
 */
function subTiersFor(rows: AnimeRecord[]): SubTierOf {
  const byId = byIdFor(rows);
  return subTierReader(getSubTiers(), id => {
    const a = byId.get(id);
    return a ? getEffectiveScore(a) : undefined;
  });
}

// ---------------------------------------------------------------------------
// search_anime
// ---------------------------------------------------------------------------

export interface SearchResult {
  animes: McpAnimeCard[];
  /** Catalog credits matching the query — feed the id to a credits lookup. */
  studios: Array<{ id: number; name: string; count: number }>;
  staff: Array<{ id: number; name: string; role?: string; count: number }>;
}

/**
 * Catalog-wide search by title, studio or staff name.
 *
 * Anime hits are re-projected to the full card shape rather than passed through
 * as `AnimeSearchHit`s: the hit carries no personal state, and "have I already
 * seen this" is the first thing worth knowing about a result.
 */
export function searchAnime(query: string, limit: number, titleLang: TitleLanguage): SearchResult {
  const trimmed = query.trim();
  if (trimmed.length < MIN_QUERY_LENGTH) {
    return { animes: [], studios: [], staff: [] };
  }

  const rows = getAnimeForDisplay();
  const results = searchCatalog(trimmed, rows, titleLang);
  const byId = byIdFor(rows);
  const subTierOf = subTiersFor(rows);

  const animes: McpAnimeCard[] = [];
  for (const hit of results.animes.slice(0, limit)) {
    const record = byId.get(hit.id);
    if (record) animes.push(projectCard(record, titleLang, subTierOf));
  }

  return {
    animes,
    studios: results.studios.map(s => ({ id: s.id, name: s.name, count: s.count })),
    staff: results.staff.map(s => ({ id: s.id, name: s.name, role: s.role, count: s.count })),
  };
}

// ---------------------------------------------------------------------------
// get_anime
// ---------------------------------------------------------------------------

export type GetAnimeResult =
  | { found: true; anime: McpAnimeDetail }
  | { found: false; error: string };

/**
 * One title in full, by canonical id.
 *
 * Canonical-only on purpose: `a_<n>` is the app's only outward id, and every
 * other tool hands one back. A MAL id arriving here is a caller confusion worth
 * naming rather than silently resolving.
 */
export function getAnime(id: string, titleLang: TitleLanguage): GetAnimeResult {
  if (!isCanonicalId(id)) {
    return {
      found: false,
      error: `"${id}" is not a canonical id. Ids look like "a_1234" and come from search_anime.`,
    };
  }

  const record = getAnimeByCanonicalId(id);
  if (!record) return { found: false, error: `No anime with id "${id}".` };

  // The relation index needs the whole catalog; the record itself is cheap.
  const rows = getAnimeForDisplay();
  const relations = resolveRelations(record, relationIndexFor(rows));
  return { found: true, anime: projectDetail(record, titleLang, subTiersFor(rows), relations) };
}

// ---------------------------------------------------------------------------
// list_anime
// ---------------------------------------------------------------------------

/**
 * Sort keys this tool accepts.
 *
 * `my_score` / `my_progress` are why this union exists rather than `SortColumn`
 * alone: `SortColumn` is the MAIN LIST's URL-facing vocabulary (`SORT_TO_CODE`
 * in `url/animeParams.ts` is an exhaustive `Record` over it, and
 * `SortOrderSection` renders one option per entry), so adding a personal key
 * there would mean inventing a URL code and a sidebar option for a sort no page
 * offers. The two personal keys are ordered here; every catalog key delegates to
 * the shared `sortAnimeRecords`, so there is still ONE catalog sort implementation.
 * `affinity` is the third key ordered here, through the same `sortByAffinity` and
 * the same marks index as the `/` list's affinity sort (`reco/listMarks.ts`).
 */
export const MCP_SORT_KEYS = [
  'my_score',
  'my_progress',
  'affinity',
  'mean',
  'title',
  'start_date',
  'num_episodes',
  'rank',
  'popularity',
  'num_list_users',
] as const;
export type McpSortKey = (typeof MCP_SORT_KEYS)[number];

export interface ListAnimeParams {
  /** Effective status (SIMKL > MAL > AniList > local). `not_defined` = untouched. */
  statuses?: string[];
  /** The OWNER's own score, 1-10. Deliberately distinct from `minMean`. */
  minMyScore?: number;
  maxMyScore?: number;
  /** The COMMUNITY mean, 1-10 — what `minScore`/`maxScore` mean in the REST API. */
  minMean?: number;
  maxMean?: number;
  minYear?: number;
  maxYear?: number;
  /** Premiere seasons as `"YYYY-season"` keys — `TierListParams.seasons`' format and rule. */
  seasons?: string[];
  genres?: string[];
  mediaTypes?: string[];
  search?: string;
  ratedOnly?: boolean;
  unratedOnly?: boolean;
  includeHidden?: boolean;
  sortBy?: McpSortKey;
  sortDir?: 'asc' | 'desc';
  limit?: number;
  offset?: number;
}

export interface ListAnimeResult {
  items: McpListCard[];
  /** Matches BEFORE paging — so a truncated answer is visible, never silent. */
  total: number;
  offset: number;
  limit: number;
  /** True when more matches remain; page on with `offset`. */
  hasMore: boolean;
  /**
   * Only when sorted by `affinity`: how many of `total` the mark could judge at
   * all, and from how many seeds. The rest sort last, and the number is what
   * tells "not judged" (seen, no metadata yet, a premature sequel) apart from
   * "judged low" — the `/` list's declare-the-degraded-mode posture.
   */
  affinityCoverage?: { scored: number; of: number; seeds: number };
  note?: string;
}

/**
 * A title belongs to the season it STARTED airing in (`catalog.startSeason`, the
 * `/` list's season filter), so a two-cour show is not in its second cour's.
 * Shared by `list_anime` and `tier_list`.
 */
function filterBySeasons(rows: AnimeRecord[], seasons: string[] | undefined): AnimeRecord[] {
  if (!seasons || seasons.length === 0) return rows;
  const wanted = new Set(seasons);
  return rows.filter(a => {
    const s = a.catalog.startSeason;
    return s != null && wanted.has(`${s.year}-${s.season}`);
  });
}

/**
 * `my_score` / `my_progress` / `affinity` here; every other key delegates to the
 * shared sorter. `my_score` orders by the sub-tier where the owner split a score,
 * so the top of their 10s comes first rather than the 10s in catalog order.
 */
function sortRecords(
  rows: AnimeRecord[],
  key: McpSortKey,
  dir: 'asc' | 'desc',
  titleLang: TitleLanguage,
  subTierOf: SubTierOf,
  affinityScores: ReadonlyMap<string, number>,
): AnimeRecord[] {
  if (key === 'affinity') return sortByAffinity(rows, affinityScores, dir);
  if (key !== 'my_score' && key !== 'my_progress') {
    return sortAnimeRecords(rows, key as SortColumn, dir, titleLang);
  }
  const sign = dir === 'asc' ? 1 : -1;
  const valueOf = (a: AnimeRecord) => {
    if (key === 'my_progress') return a.personal.progress;
    const score = getEffectiveScore(a);
    return subTierOf(a.id, score) ?? score;
  };
  // Copy before sorting: an unfiltered `rows` is still the shared long-lived
  // cache array, and sorting it in place would mutate every other reader's view.
  return [...rows].sort((a, b) => {
    const av = valueOf(a);
    const bv = valueOf(b);
    // No value sorts last whatever the direction — same rule as sortAnimeRecords.
    if (av == null || bv == null) {
      if (av == bv) return 0;
      return av == null ? 1 : -1;
    }
    return (av - bv) * sign;
  });
}

/**
 * The owner's list (and the wider catalog), filtered, sorted and paged.
 *
 * This is the tool that answers "what are my favourites" — `statuses:
 * ['completed'], sortBy: 'my_score', sortDir: 'desc'` — which `search_anime`
 * structurally cannot, being a name lookup.
 *
 * ⚠️ **Personal score and community mean are separate parameters and must stay
 * that way.** `minScore`/`maxScore` on the REST list endpoint filter MAL's
 * `mean`, not the owner's score; collapsing the two here would quietly answer a
 * different question than the one asked.
 */
export function listAnime(params: ListAnimeParams, titleLang: TitleLanguage): ListAnimeResult {
  const limit = params.limit ?? DEFAULT_LIST_LIMIT;
  const offset = params.offset ?? 0;

  const all = getAnimeForDisplay();
  // Off the whole list, before any filter — see `subTiersFor`.
  const subTierOf = subTiersFor(all);
  let rows = all;

  // Hidden titles are excluded by default: the owner hid them deliberately.
  if (!params.includeHidden) rows = rows.filter(a => a.hidden !== true);

  // Catalog narrowing — the SAME function `/api/anime/animes` and the reco feed
  // use, so there is one filter implementation rather than three. Note its genre
  // semantics are AND (every listed genre must be present).
  rows = applyNarrowingFilters(rows, {
    mediaTypes: params.mediaTypes,
    search: params.search,
    minScore: params.minMean ?? null,
    maxScore: params.maxMean ?? null,
    minYear: params.minYear ?? null,
    maxYear: params.maxYear ?? null,
    genres: params.genres,
  });

  rows = filterBySeasons(rows, params.seasons);

  if (params.statuses && params.statuses.length > 0) {
    const wanted = new Set(params.statuses);
    rows = rows.filter(a => wanted.has(getEffectiveStatus(a) ?? 'not_defined'));
  }

  if (params.ratedOnly) rows = rows.filter(a => getEffectiveScore(a) != null);
  if (params.unratedOnly) rows = rows.filter(a => getEffectiveScore(a) == null);

  if (params.minMyScore != null) {
    const min = params.minMyScore;
    rows = rows.filter(a => { const s = getEffectiveScore(a); return s != null && s >= min; });
  }
  if (params.maxMyScore != null) {
    const max = params.maxMyScore;
    rows = rows.filter(a => { const s = getEffectiveScore(a); return s != null && s <= max; });
  }

  // Over the WHOLE store (`all`), never the filtered rows: the percentiles and
  // the tier cuts are a function of the entire scoreable unseen catalog, and the
  // `/` list reads this same memoized index.
  const marks = getListMarks(all);
  const scores = marks.affinity.scores;
  const sortBy = params.sortBy ?? 'my_score';

  const total = rows.length;
  const sorted = sortRecords(rows, sortBy, params.sortDir ?? 'desc', titleLang, subTierOf, scores);
  const page = sorted.slice(offset, offset + limit);
  const withSeason = (params.seasons?.length ?? 0) > 0;

  const result: ListAnimeResult = {
    items: page.map(a => {
      const score = scores.get(a.id);
      return projectListCard(a, titleLang, subTierOf, {
        percentile: score === undefined ? undefined : marks.affinity.percentileOf(score),
        mark: marks.affinity.marks.get(a.id),
        anticipation: marks.anticipation.get(a.id),
      }, withSeason);
    }),
    total,
    offset,
    limit,
    hasMore: total > offset + page.length,
  };

  if (sortBy === 'affinity') {
    result.affinityCoverage = {
      scored: rows.reduce((n, a) => n + (scores.has(a.id) ? 1 : 0), 0),
      of: total,
      seeds: marks.affinity.seedCount,
    };
    if (marks.affinity.seedCount === 0) {
      result.note = 'No seeds (no completed title scored high enough), so nothing could be scored for affinity.';
    }
  }
  return result;
}

// ---------------------------------------------------------------------------
// list_genres
// ---------------------------------------------------------------------------

/**
 * The genre vocabulary actually present in the store, split on the three axes
 * `genres` conflates. A model filtering by genre has to be told which names
 * exist — `theme` is open-ended, so guessing produces empty result sets.
 */
export function listGenres(): GenreVocabulary {
  return getGenreVocabulary(getAnimeForDisplay());
}

// ---------------------------------------------------------------------------
// my_stats
// ---------------------------------------------------------------------------

/** A stats row, minus the fields only a web page can use. */
export interface McpStatEntry {
  name: string;
  /** DISTINCT anime carrying this entity — never a credit count. */
  count: number;
  /** Share of the filtered title total, 0-100. */
  pct: number;
  /** AniList staff id, for `staff` and `seiyuu` rows. */
  id?: number;
  /** Most frequent role (staff) or sample characters (seiyuu). */
  detail?: string;
}

export interface McpDimensionStats {
  dimension: StatsDimension;
  entries: McpStatEntry[];
  /** Distinct entities before the top-N cut — "top 15 of 412". */
  distinct: number;
  /** Titles in scope carrying ANY data here. Below `total` means partial coverage. */
  covered: number;
}

export interface MyStatsParams {
  dimensions?: StatsDimension[];
  statuses?: string[];
  /**
   * Bounds on the OWNER'S OWN score (1-10), inclusive. Either one present drops
   * unrated titles — see `ComputeStatsOptions`. Named for whose score it is,
   * because `minMean`/`maxMean` elsewhere are the community's.
   */
  minMyScore?: number;
  maxMyScore?: number;
  limit?: number;
}

export interface MyStatsResult {
  /** Titles in scope after the status AND score filters — the percentage denominator. */
  total: number;
  /** Titles carrying a status at all, before the status filter. */
  totalStatused: number;
  dimensions: McpDimensionStats[];
  /**
   * Set when a requested dimension is thin: `seiyuu` and `producers` come from
   * the lazily-filled cast slice, so a low `covered` means the sweep has not
   * reached those titles — not that the taste isn't there.
   */
  note?: string;
}

/** Default rows per dimension. The page shows 50; a model rarely needs that many. */
const DEFAULT_STATS_LIMIT = 15;

/**
 * What the owner's list is MADE OF — top studios, seiyuu, staff, producers, tags
 * and genres by share of titles.
 *
 * Scope is the STATUSED list, never the ~25k catalog: a repartition over
 * never-watched titles would describe MAL's catalog rather than the owner's
 * taste. Counts are DISTINCT anime, so multi-valued dimensions sum past 100% on
 * purpose (a title has many genres).
 *
 * The score bounds are what separate "what do I watch a lot of" from "what do I
 * actually rate highly" — over a whole list, volume tracks what a genre PRODUCES
 * as much as what the owner loves, so the unbounded ranking answers only the
 * first question.
 */
export function myStats(params: MyStatsParams = {}): MyStatsResult {
  const { dimensions, statuses, minMyScore, maxMyScore, limit } = params;
  const rows = limit ?? DEFAULT_STATS_LIMIT;
  const wanted = dimensions && dimensions.length > 0 ? dimensions : STATS_DIMENSIONS;

  // The cast slice is read separately — it is deliberately NOT in
  // `getAnimeForDisplay()`'s join, and `seiyuu`/`producers` are the two
  // dimensions that depend on it.
  const stats = computeStats(getAnimeForDisplay(), getAllAnilistCast(), {
    statuses: statuses ?? [], minMyScore, maxMyScore,
  });

  const projected = wanted.map(dimension => {
    const d = stats.dimensions[dimension];
    return {
      dimension,
      entries: d.entries.slice(0, rows).map(e => compactEntry({
        name: e.name,
        count: e.count,
        pct: e.pct,
        id: e.id,
        detail: e.detail,
      })),
      distinct: d.distinct,
      covered: d.covered,
    };
  });

  // Declare thin coverage rather than letting a half-swept slice read as taste.
  const thin = projected.filter(d => stats.total > 0 && d.covered < stats.total * 0.5);
  const note = thin.length
    ? `Partial coverage on ${thin.map(d => `${d.dimension} (${d.covered}/${stats.total})`).join(', ')}` +
      ' — these come from the lazily-filled AniList cast slice, so the ranking covers only swept titles.'
    : undefined;

  return { total: stats.total, totalStatused: stats.totalStatused, dimensions: projected, ...(note ? { note } : {}) };
}

/** Drop `undefined` keys so the JSON a model reads carries no empty fields. */
function compactEntry(e: McpStatEntry): McpStatEntry {
  if (e.id === undefined) delete e.id;
  if (e.detail === undefined) delete e.detail;
  return e;
}

// ---------------------------------------------------------------------------
// recommend
// ---------------------------------------------------------------------------

/** One recommended title: the card, plus why the engine put it there. */
export interface McpRecommendation extends McpAnimeCard {
  /** The additive weighted-sum affinity score the ranking is by. */
  affinityScore: number;
  /**
   * Seeds whose crowd recos point here — **positive by construction**, since a
   * seed IS a title the owner completed and scored highly. This field is not
   * the whole explanation and must not be read as one: the penalties live in
   * `why`, as negative `contribution` values.
   */
  becauseOf: Array<{ id: string; title: string }>;
  /**
   * Top contributing sources, strongest first, already localized. A
   * `contribution` may be NEGATIVE — `rejection` (resemblance to what the owner
   * dropped or scored <= 5) and `popularity` push a candidate down. Trimmed per
   * sign, so the penalties are always represented — see `WHY_POSITIVE_LIMIT`.
   */
  why: Array<{ source: string; contribution: number; detail?: string }>;
}

export interface RecommendParams {
  limit?: number;
  nicheMode?: boolean;
  crowdAge?: boolean;
  threshold?: number;
  diversity?: number;
  mediaTypes?: string[];
  genres?: string[];
  minMean?: number;
  maxMean?: number;
  minYear?: number;
  maxYear?: number;
  search?: string;
  lang?: Lang;
}

/** One of the owner's own titles, and how much of the feed it is responsible for. */
export interface McpSeedInfluence {
  id: string;
  title: string;
  /** Candidates this seed is the PRIMARY backer of — what "dominates my feed" means. */
  leads: number;
  /** Candidates it backs at all (primary or second). */
  appears: number;
}

export interface RecommendResult {
  items: McpRecommendation[];
  total: number;
  /** ISO timestamp of the last cache refresh, or null if it has never run. */
  lastRefresh: string | null;
  /**
   * The heaviest seeds behind the RETURNED items — the aggregate `becauseOf`
   * does not give, since it is per card.
   *
   * ⚠️ **The window matters, and it is deliberately the returned slice rather
   * than the whole narrowed feed.** Seed concentration is a top-of-feed
   * phenomenon: measured on the live store, the leading seed holds 15% of the
   * top 20, 8% of the top 50 and 1% of all 968 candidates, and by the full-feed
   * window the titles actually dominating the top are no longer even in the top
   * five. A whole-feed tally would therefore answer a question nobody asked and
   * would hide the one being asked. `window` states the denominator so a share
   * can be computed rather than guessed.
   */
  seedInfluence: McpSeedInfluence[];
  /** How many items `seedInfluence` was tallied over — the share's denominator. */
  seedInfluenceWindow: number;
  /**
   * Seeds the owner has muted (« ne plus partir de ce titre »). Reported so a
   * concentration reading is not made against a stale picture, and so the same
   * title is not proposed for muting twice. Omitted when there are none.
   */
  mutedSeeds?: Array<{ id: string; title: string }>;
  /** Set when the answer is empty or degraded, so a thin feed is never silent. */
  note?: string;
}

/** How many seeds to report. The binding constraint here is TOKENS, not rows. */
const SEED_INFLUENCE_LIMIT = 5;

/**
 * Tally `topSeeds` across the feed. Exported so the leads-before-appears
 * ordering can be asserted: the two disagree whenever a seed backs many
 * candidates without ever being the strongest voice on one, and it is `leads`
 * that matches what the owner perceives.
 */
export function projectSeedInfluence(metas: RecoMeta[]): McpSeedInfluence[] {
  const rows = new Map<string, McpSeedInfluence>();
  for (const meta of metas) {
    meta.topSeeds.forEach((seed, rank) => {
      const row = rows.get(seed.id) ?? { id: seed.id, title: seed.title, leads: 0, appears: 0 };
      row.appears += 1;
      if (rank === 0) row.leads += 1;
      rows.set(seed.id, row);
    });
  }
  return [...rows.values()]
    .sort((a, b) => b.leads - a.leads || b.appears - a.appears)
    .slice(0, SEED_INFLUENCE_LIMIT);
}

const DEFAULT_RECO_LIMIT = 15;
/**
 * How many contributions to surface per card, **per sign**. The full breakdown
 * is one line per source and mostly zeros, so it has to be trimmed — but it must
 * not be trimmed by magnitude alone.
 *
 * ⚠️ **The split is the whole point; do not collapse it back into one
 * `slice(0, N)` by absolute contribution.** The negative sources are
 * structurally an order of magnitude smaller than `crowd` (which is
 * max-normalized to 1.0 at the top of the pool), so a single ranked cut drops
 * them from every card. Live-measured on the top 15: `rejection` contributed on
 * 15 of 15 cards and was surfaced on 0, and `rating` likewise — the feed looked
 * like it had no negative half at all. An external audit of this tool's output
 * concluded exactly that and proposed rebuilding a rejection signal that has
 * existed since the discriminative profiles shipped
 * (docs/audits/recommend-algo-notes.md). A consumer that cannot see a penalty
 * cannot reason about it.
 */
const WHY_POSITIVE_LIMIT = 4;
const WHY_NEGATIVE_LIMIT = 2;

/** Exported so the per-sign trim above can be asserted; not part of the tool surface. */
export function projectWhy(breakdown: RecoContribution[]): McpRecommendation['why'] {
  // Rounded BEFORE the zero filter: a contribution of -0.0004 is not a penalty
  // worth reporting, and listing it as a literal `0` reads as a bug rather than
  // as "negligible". (`-0 !== 0` is false, so a rounded negative zero drops out
  // here too.)
  const scored = breakdown
    .map(c => ({
      source: c.source,
      contribution: Math.round(c.contribution * 1000) / 1000,
      ...(c.detail ? { detail: c.detail } : {}),
    }))
    .filter(c => c.contribution !== 0);
  const byMagnitude = (a: { contribution: number }, b: { contribution: number }) =>
    Math.abs(b.contribution) - Math.abs(a.contribution);
  return [
    ...scored.filter(c => c.contribution > 0).sort(byMagnitude).slice(0, WHY_POSITIVE_LIMIT),
    ...scored.filter(c => c.contribution < 0).sort(byMagnitude).slice(0, WHY_NEGATIVE_LIMIT),
  ].sort(byMagnitude);
}

/**
 * The "Pour toi" feed — unseen titles ranked by affinity to the owner's taste.
 *
 * Reads the cached candidate set and re-ranks it live; it **never refreshes**.
 * The refresh is the expensive half (it calls MAL and AniList and writes
 * `cache/recommendations.json`), which is a write and therefore not something
 * this surface may do — so an empty cache is REPORTED rather than repaired.
 *
 * The narrowing filters go through the same `applyNarrowingFilters` the feed
 * route uses. Status and sort deliberately do not apply: the feed is unseen
 * titles by construction, and its order IS the affinity ranking.
 */
export function recommend(params: RecommendParams, titleLang: TitleLanguage): RecommendResult {
  const limit = params.limit ?? DEFAULT_RECO_LIMIT;
  const data = getRecommendationsData();

  const ranked = computeFeed({
    nicheMode: params.nicheMode ?? false,
    crowdAge: params.crowdAge ?? false,
    threshold: params.threshold ?? null,
    diversity: params.diversity ?? null,
    lang: params.lang ?? 'fr',
    titleLang,
  });

  const filtered = applyNarrowingFilters(ranked, {
    mediaTypes: params.mediaTypes,
    search: params.search,
    minScore: params.minMean ?? null,
    maxScore: params.maxMean ?? null,
    minYear: params.minYear ?? null,
    maxYear: params.maxYear ?? null,
    genres: params.genres,
  });

  const subTierOf = subTiersFor(getAnimeForDisplay());
  const items = filtered.slice(0, limit).map(item => ({
    ...projectCard(item, titleLang, subTierOf),
    affinityScore: Math.round(item.recoMeta.affinityScore * 1000) / 1000,
    becauseOf: item.recoMeta.topSeeds.slice(0, 3).map(s => ({ id: s.id, title: s.title })),
    why: projectWhy(item.recoMeta.breakdown),
  }));

  let note: string | undefined;
  if (!data.lastRefresh) {
    note = 'The recommendations cache has never been refreshed, so the feed is empty. ' +
      'This tool cannot refresh it (that would write); the owner refreshes from the app\'s ' +
      'Connections page or the nightly cron sync.';
  } else if (ranked.length === 0) {
    note = `The cache was last refreshed ${data.lastRefresh} but ranks no candidates — ` +
      'likely too few completed+scored titles to seed from.';
  } else if (filtered.length === 0) {
    note = `${ranked.length} candidates ranked, but none matched the filters.`;
  }

  const muted = getMutedSeedAnime().map(a => ({ id: a.id, title: getPrimaryTitle(a, titleLang) }));

  return {
    items,
    total: filtered.length,
    lastRefresh: data.lastRefresh,
    // Over `items`, not `filtered` — see the field's note on the window.
    seedInfluence: projectSeedInfluence(filtered.slice(0, limit).map(f => f.recoMeta)),
    seedInfluenceWindow: Math.min(limit, filtered.length),
    ...(muted.length > 0 ? { mutedSeeds: muted } : {}),
    ...(note ? { note } : {}),
  };
}

// ---------------------------------------------------------------------------
// similar_to
// ---------------------------------------------------------------------------

export interface McpSimilarItem {
  id: string;
  title: string;
  year?: number;
  mediaType?: string;
  mean?: number;
  /** The owner's effective status, when they already listed it. */
  status?: string;
  /** True when the owner has already watched it — NOT excluded, just marked. */
  seen: boolean;
  score: number;
  /**
   * Same shape and same per-sign trimming as `recommend`'s — a `contribution`
   * may be negative (`rejection`, `popularity`), and those entries are model
   * output rather than noise.
   */
  why: Array<{ source: string; contribution: number; detail?: string }>;
}

export type SimilarToResult =
  | {
      ok: true;
      items: McpSimilarItem[];
      /** Per-source outcome — a dead pipe is declared, not hidden behind a thin list. */
      sources: SimilarSources;
      note?: string;
    }
  | { ok: false; error: string };

const DEFAULT_SIMILAR_LIMIT = 15;

/**
 * Titles resembling ONE anime, from its crowd recommendations.
 *
 * The one tool here that REACHES THE NETWORK: it asks MAL and AniList for that
 * title's recommendation edges on every call (in parallel, each non-fatal), then
 * re-ranks them against the owner's taste. It is still a read — nothing is
 * persisted — but it spends AniList's ~30 req/min budget, so it is not free the
 * way the store-backed tools are.
 *
 * Seen titles are NOT excluded, unlike the feed: the pool is ~25 edges before
 * filtering, so dropping them would gut the answer for a heavy watcher. They
 * come back flagged `seen` instead.
 */
export async function similarTo(
  id: string,
  limit: number | undefined,
  lang: Lang | undefined,
  titleLang: TitleLanguage
): Promise<SimilarToResult> {
  if (!isCanonicalId(id)) {
    return { ok: false, error: `"${id}" is not a canonical id. Ids look like "a_1234" and come from search_anime.` };
  }

  const result = await loadSimilarTo(id, titleLang, limit ?? DEFAULT_SIMILAR_LIMIT, lang ?? 'fr');

  if (!result.ok) {
    switch (result.failure.kind) {
      case 'invalid_id':
        return { ok: false, error: `"${id}" is not a canonical id.` };
      case 'no_provider_id':
        return { ok: false, error: `No MAL or AniList id is known for "${id}", so neither crowd source can be asked.` };
      case 'all_sources_failed':
        return {
          ok: false,
          error: `Both crowd sources failed — MAL: ${result.failure.sources.mal.error ?? 'unknown'}; ` +
            `AniList: ${result.failure.sources.anilist.error ?? 'unknown'}.`,
        };
    }
  }

  const items = result.items.map(item => ({
    id: item.id,
    title: item.title,
    year: item.year,
    mediaType: item.mediaType,
    mean: item.mean,
    status: item.status,
    seen: item.seen,
    score: Math.round(item.score * 1000) / 1000,
    why: projectWhy(item.breakdown),
  }));

  // One pipe down halves the pool, which reads as a thin answer rather than a
  // degraded one unless it is said out loud.
  const dead = [
    !result.sources.mal.ok ? `MAL (${result.sources.mal.error})` : null,
    !result.sources.anilist.ok ? `AniList (${result.sources.anilist.error})` : null,
  ].filter(Boolean);
  const note = dead.length
    ? `Only part of the pool was available — ${dead.join(', ')}. Results are thinner than usual.`
    : items.length === 0
      ? 'Both sources answered, but neither knows any recommendation for this title.'
      : undefined;

  return { ok: true, items, sources: result.sources, ...(note ? { note } : {}) };
}

// ---------------------------------------------------------------------------
// tier_list
// ---------------------------------------------------------------------------

export interface McpTierEntry {
  id: string;
  title: string;
  year?: number;
  mediaType?: string;
  status?: string;
  /** The owner's own score, 1-10. Absent means unrated. */
  myScore?: number;
  /** The owner's rung inside `myScore` (8.5 above 8.0), only where that score is split. */
  subTier?: number;
  /** MAL's own community mean — NOT the precedence-merged `mean`. */
  malMean?: number;
  /** AniList's own community mean, already on MAL's 1-10 scale. */
  anilistMean?: number;
  /** myScore − round(comparison provider's mean). Positive = rates it above the crowd. */
  gap?: number;
  /** Which board row it lands in on the requested axis. */
  row: number;
}

export interface McpTierRow {
  /** Row value: 10..1 on a score axis, +5..−5 on the gap axis. */
  row: number;
  count: number;
  /**
   * Axis `me` only, and only on a score the owner split: the rungs inside the
   * row, TOP first, each a sub-tier value and how many titles sit on it.
   */
  rungs?: Array<{ subTier: number; count: number }>;
}

export interface TierGapSummary {
  comparable: number;
  /** Mean of (my score − provider's rounded mean). Positive = generous vs the crowd. */
  averageGap: number;
  above: number;
  equal: number;
  below: number;
}

export interface TierListResult {
  axis: TierAxis;
  /** Which provider the gaps compare against. */
  vs: GapProvider;
  /** Titles matching the filters, after gap narrowing — what `items` pages through. */
  total: number;
  /** Every row with its count, board order. The tier list's SHAPE, always complete. */
  distribution: McpTierRow[];
  /** Titles with no value on this axis: unrated, or the provider has no mean. */
  unplaced: number;
  /** How the owner compares to the provider overall. Null when nothing is comparable. */
  gapSummary: TierGapSummary | null;
  /** The titles themselves, paged. `distribution` already covers the whole board. */
  items: McpTierEntry[];
  offset: number;
  limit: number;
  hasMore: boolean;
}

export interface TierListParams {
  axis?: TierAxis;
  vs?: GapProvider;
  statuses?: string[];
  /** Keep only titles at least this far above the provider (negatives for below). */
  minGap?: number;
  maxGap?: number;
  genres?: string[];
  mediaTypes?: string[];
  minYear?: number;
  maxYear?: number;
  /**
   * Premiere seasons as `"YYYY-season"` keys (`seasonKey`'s format, e.g.
   * `"2024-fall"`). A title matches on `catalog.startSeason`, the main list's
   * season filter — so a two-cour show belongs to the season it STARTED in.
   */
  seasons?: string[];
  search?: string;
  /** `gap` (default) is signed: desc surfaces where the owner is most generous. */
  sortBy?: 'gap' | 'abs_gap' | 'my_score' | 'mean' | 'title';
  sortDir?: 'asc' | 'desc';
  limit?: number;
  offset?: number;
}

const DEFAULT_TIER_LIMIT = 25;

/**
 * The tier board as data — the owner's scores bucketed into rows, and how each
 * title's score compares to the community mean.
 *
 * Scope matches the board exactly: the four statuses that mean "seen, or being
 * seen". `plan_to_watch` is excluded because you cannot rate what you have not
 * watched, so it would be a row of blanks.
 *
 * ⚠️ **The comparison reads each provider's OWN mean, never `catalog.mean`** —
 * see `providerMeans`. Comparing against the merged value would compare a title
 * to itself whenever that provider won the precedence for the field.
 *
 * `distribution` is always the WHOLE board, even when `items` is one page: the
 * shape is the cheap part and the thing a tier list actually IS, so it must not
 * become a function of paging.
 */
export function tierList(params: TierListParams, titleLang: TitleLanguage): TierListResult {
  const axis: TierAxis = params.axis ?? 'gap';
  const vs: GapProvider = params.vs ?? 'mal';
  const limit = params.limit ?? DEFAULT_TIER_LIMIT;
  const offset = params.offset ?? 0;
  const statuses = params.statuses && params.statuses.length > 0
    ? new Set<string>(params.statuses)
    : new Set<string>(TIER_STATUSES);

  const all = getAnimeForDisplay();
  // Off the whole list, before any filter — see `subTiersFor`.
  const subTierOf = subTiersFor(all);
  let rows = all.filter(a => {
    const s = getEffectiveStatus(a);
    return s != null && statuses.has(s);
  });

  rows = applyNarrowingFilters(rows, {
    mediaTypes: params.mediaTypes,
    search: params.search,
    minYear: params.minYear ?? null,
    maxYear: params.maxYear ?? null,
    genres: params.genres,
    minScore: null,
    maxScore: null,
  });

  // Applied with the board-selecting filters, so `distribution` and `gapSummary`
  // describe the season too — unlike minGap/maxGap, which narrow `items` only.
  rows = filterBySeasons(rows, params.seasons);

  // Build every entry once; the axis decides which value places it in a row.
  const built = rows.map(a => {
    const means = providerMeans(a);
    const myScore = getEffectiveScore(a);
    const gap = gapOf(myScore, means[vs]);

    let row: number | null;
    if (axis === 'me') {
      row = myScore != null && myScore > 0 ? myScore : null;
    } else if (axis === 'gap') {
      row = gap === null ? null : clampGapRow(gap);
    } else {
      const mean = means[axis];
      row = mean == null ? null : meanRow(mean);
    }

    const entry: McpTierEntry = {
      id: a.id,
      title: getPrimaryTitle(a, titleLang),
      year: a.catalog.startSeason?.year,
      mediaType: a.catalog.mediaType,
      status: getEffectiveStatus(a),
      myScore: myScore && myScore > 0 ? myScore : undefined,
      subTier: subTierOf(a.id, myScore),
      malMean: means.mal ?? undefined,
      anilistMean: means.anilist ?? undefined,
      gap: gap ?? undefined,
      row: row ?? 0,
    };
    for (const k of ['year', 'mediaType', 'status', 'myScore', 'subTier', 'malMean', 'anilistMean', 'gap'] as const) {
      if (entry[k] === undefined) delete entry[k];
    }
    return { entry, placed: row !== null };
  });

  const placed = built.filter(b => b.placed);
  const unplaced = built.length - placed.length;

  // The board's shape, over everything placed — never a function of paging.
  const boardRows = axis === 'gap' ? GAP_ROWS : TIER_SCORES;
  const counts = new Map<number, number>(boardRows.map(r => [r, 0]));
  for (const b of placed) counts.set(b.entry.row, (counts.get(b.entry.row) ?? 0) + 1);
  // Rungs exist only on the owner's own score, the one axis `/tier` sorts by hand.
  const rungCounts = new Map<number, Map<number, number>>();
  if (axis === 'me') {
    for (const b of placed) {
      const v = b.entry.subTier;
      if (v === undefined) continue;
      const row = rungCounts.get(b.entry.row) ?? new Map<number, number>();
      row.set(v, (row.get(v) ?? 0) + 1);
      rungCounts.set(b.entry.row, row);
    }
  }
  const distribution: McpTierRow[] = boardRows.map(row => {
    const rungs = rungCounts.get(row);
    return {
      row,
      count: counts.get(row) ?? 0,
      ...(rungs
        ? { rungs: [...rungs].sort((x, y) => y[0] - x[0]).map(([subTier, count]) => ({ subTier, count })) }
        : {}),
    };
  });

  // Gap stats span every comparable title in scope, independent of the axis —
  // "how do I compare to MAL" is worth answering even while reading a score axis.
  const gaps = built.map(b => b.entry.gap).filter((g): g is number => g !== undefined);
  const gapSummary: TierGapSummary | null = gaps.length
    ? {
        comparable: gaps.length,
        averageGap: Math.round((gaps.reduce((s, g) => s + g, 0) / gaps.length) * 100) / 100,
        above: gaps.filter(g => g > 0).length,
        equal: gaps.filter(g => g === 0).length,
        below: gaps.filter(g => g < 0).length,
      }
    : null;

  // Gap filters narrow the ITEMS, not the distribution: the shape answers "what
  // does my board look like", these answer "show me the disagreements".
  let items = placed.map(b => b.entry);
  const { minGap, maxGap } = params;
  if (minGap != null) items = items.filter(e => e.gap != null && e.gap >= minGap);
  if (maxGap != null) items = items.filter(e => e.gap != null && e.gap <= maxGap);

  const dir = (params.sortDir ?? 'desc') === 'asc' ? 1 : -1;
  const sortBy = params.sortBy ?? 'gap';
  const keyOf = (e: McpTierEntry): number | string | null => {
    switch (sortBy) {
      case 'gap': return e.gap ?? null;
      case 'abs_gap': return e.gap == null ? null : Math.abs(e.gap);
      // The sub-tier orders within a split score; elsewhere it is the score.
      case 'my_score': return e.subTier ?? e.myScore ?? null;
      case 'mean': return (vs === 'anilist' ? e.anilistMean : e.malMean) ?? null;
      case 'title': return e.title.toLowerCase();
    }
  };
  items = [...items].sort((a, b) => {
    const av = keyOf(a);
    const bv = keyOf(b);
    // No value sorts last whatever the direction — same rule as sortAnimeRecords.
    if (av === null || bv === null) {
      if (av === bv) return 0;
      return av === null ? 1 : -1;
    }
    if (av < bv) return -dir;
    if (av > bv) return dir;
    return 0;
  });

  const total = items.length;
  const page = items.slice(offset, offset + limit);

  return {
    axis,
    vs,
    total,
    distribution,
    unplaced,
    gapSummary,
    items: page,
    offset,
    limit,
    hasMore: total > offset + page.length,
  };
}

// ---------------------------------------------------------------------------
// Boxes — the one writable surface here
// ---------------------------------------------------------------------------

export interface McpBox {
  id: string;
  name: string;
  emoji: string;
  /**
   * The owner's own statement of what the axis means. Absent when they never
   * wrote one — which is information: the members are then the only definition
   * there is, and a proposal has nothing to check itself against.
   */
  description?: string;
  /** Raw entries filed. */
  count: number;
  /**
   * ⚠️ Resolved UNITS — « 3 séries · 14 entrées ». Read THIS as the box's real
   * size: `count` counts filed entries, and seven cours of one show are seven
   * of those and one unit. A proposal reasoned off `count` alone will
   * systematically over-weight whatever the owner filed most granularly.
   */
  units: number;
  /** « Mes regroupements » declared here — the ones whose collapse applies. */
  groups?: { id: string; name: string }[];
  /** How many titles the owner has set aside from this box. See get_box. */
  excludedCount?: number;
  /** Member titles, best-scored first — what the box actually looks like. */
  members: { id: string; title: string; score?: number }[];
}

/** Every box, with its members resolved to titles. */
export function listBoxes(titleLang: TitleLanguage): { boxes: McpBox[] } {
  const all = getAnimeForDisplay();
  const byId = new Map(all.map(a => [a.id, a]));
  const groups = getGroups();
  const nameOf = new Map(groups.map(g => [g.id, g.name]));
  return {
    boxes: getBoxes().map(box => ({
      id: box.id,
      name: box.name,
      emoji: box.emoji || DEFAULT_BOX_EMOJI,
      ...(box.description ? { description: box.description } : {}),
      count: box.members.length,
      units: resolveBoxUnits(box, groups).units.length,
      // A declared id the store no longer resolves is skipped rather than
      // reported: `deleteGroup` deliberately leaves declarations behind, so a
      // dangling one is expected and means nothing to a caller.
      ...(box.groups?.length
        ? { groups: box.groups.filter(id => nameOf.has(id)).map(id => ({ id, name: nameOf.get(id)! })) }
        : {}),
      ...(box.excluded?.length ? { excludedCount: box.excluded.length } : {}),
      members: box.members
        .map(id => byId.get(id))
        .filter((a): a is AnimeRecord => !!a)
        .sort((a, b) => (getEffectiveScore(b) || 0) - (getEffectiveScore(a) || 0))
        .map(a => {
          const score = getEffectiveScore(a);
          return { id: a.id, title: getPrimaryTitle(a, titleLang), ...(score ? { score } : {}) };
        }),
    })),
  };
}

/**
 * The reco profile a box's candidates were ranked with (docs/recoProfiles/).
 *
 * Stated in the result rather than applied silently: a profile re-weights the
 * ranking — a `staffDirector` line in `matched` exists only because of it — and
 * a model reading the order as the app's default weighting would explain it
 * wrong. Writable through create_profile / edit_profile / set_box_profile.
 */
export interface McpBoxProfile {
  id: string;
  name: string;
  /** The SPARSE stored weights — only the sliders the owner moved. */
  weights: RecoProfile['weights'];
}

function projectBoxProfile(profile: RecoProfile | undefined): { profile?: McpBoxProfile } {
  return profile ? { profile: { id: profile.id, name: profile.name, weights: profile.weights } } : {};
}

/**
 * What the metadata ranker would propose for a box, with the values that earned
 * each one — `rankBoxCandidates`, the fill loop, weighted by the box's reco
 * profile when one is attached. (No page reads it since the boxesV2 swap; the
 * box's visible recos tab is `computeAnchored`.)
 *
 * Exposed so a model reasons WITH the ranker rather than instead of it: on a
 * content axis the ranking is strong and the model's job is to filter it, while
 * on a form or tone axis (measured: eight deliberately-weird titles shared one
 * tag and one T1 credit) the ranking drifts and the model should say so and work
 * from `list_anime` instead. Handing over the matched values is what makes that
 * distinction visible rather than something to guess at.
 */
export function boxCandidates(
  boxId: string,
  limit: number,
  titleLang: TitleLanguage
): { found: false; error: string } | {
  found: true;
  boxId: string;
  seeds: number;
  profile?: McpBoxProfile;
  candidates: { id: string; title: string; score: number; franchise: string[]; matched: { field: string; values: string[] }[] }[];
} {
  const box = getBox(boxId);
  if (!box) return { found: false, error: `No box with id "${boxId}". Call list_boxes.` };

  const all = getAnimeForDisplay();
  const held = new Set(box.members);
  const profile = getBoxProfile(box);
  return {
    found: true,
    boxId,
    seeds: box.members.length,
    ...projectBoxProfile(profile),
    candidates: rankBoxCandidates(box, all, { limit, profile: profile?.weights }).map(g => {
      const anchor = g.members.find(a => a.id === g.id) ?? g.members[0];
      return {
        id: g.id,
        title: getPrimaryTitle(anchor, titleLang),
        score: Number(g.score.toFixed(4)),
        // What accepting adds, so a model proposing the group knows its blast radius.
        franchise: g.members.filter(a => !held.has(a.id)).map(a => a.id),
        matched: g.matched.map(m => ({ field: m.field, values: m.values.map(String) })),
      };
    }),
  };
}

/** Create a box. Returns it, so the caller can fill it in the same turn. */
export function createBoxTool(
  name: string,
  emoji: string | undefined,
  description: string | undefined,
  titleLang: TitleLanguage
): { box: McpBox } {
  const created = createBox(name, emoji, description);
  const box = listBoxes(titleLang).boxes.find(b => b.id === created.id)!;
  return { box };
}

/**
 * Edit a box: rename, re-emoji, re-describe, and add/remove members.
 *
 * Incremental (`add`/`remove`) rather than a full member list, for the reason the
 * HTTP route is: a replacement is a read-modify-write, and a model working from a
 * `list_boxes` snapshot taken several turns ago would silently drop everything
 * filed since. Unknown ids are reported in `rejected` rather than dropped
 * quietly — a hallucinated id must not look like a successful write.
 */
export function editBox(
  boxId: string,
  patch: {
    name?: string; emoji?: string; description?: string;
    add?: string[]; remove?: string[];
    exclude?: string[]; unexclude?: string[];
    declare?: string[]; undeclare?: string[];
  },
  titleLang: TitleLanguage
): { found: false; error: string } | {
  found: true; box: McpBox;
  added: string[]; removed: string[]; excluded: string[]; declared: string[];
  rejected: string[];
} {
  const box = getBox(boxId);
  if (!box) return { found: false, error: `No box with id "${boxId}". Call list_boxes.` };

  if (patch.name !== undefined || patch.emoji !== undefined || patch.description !== undefined) {
    updateBox(boxId, {
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.emoji !== undefined ? { emoji: patch.emoji } : {}),
      // An empty string clears it, the same as through the HTTP route.
      ...(patch.description !== undefined ? { description: patch.description } : {}),
    });
  }

  const known = new Set(getAnimeForDisplay().map(a => a.id));
  const rejected: string[] = [];
  const valid = (ids: string[] | undefined): string[] =>
    (ids ?? []).filter(id => {
      const ok = isCanonicalId(id) && known.has(id);
      if (!ok) rejected.push(id);
      return ok;
    });

  const add = valid(patch.add);
  const remove = valid(patch.remove);
  if (add.length > 0 || remove.length > 0) {
    const dropped = new Set(remove);
    const current = getBox(boxId)!.members;
    setBoxMembers(boxId, [...current.filter(m => !dropped.has(m)), ...add]);
  }

  // ⚠️ AFTER the membership edit, never before: excluding also drops the title
  // from `members`, so a combined { add, exclude } run the other way round would
  // re-file the very title it just set aside.
  const exclude = valid(patch.exclude);
  const unexclude = valid(patch.unexclude);
  if (exclude.length > 0 || unexclude.length > 0) editBoxExcluded(boxId, exclude, unexclude);

  // Group ids are slugs, not canonical ids, so they get their own check — and an
  // unknown one is rejected rather than stored, since a declaration naming
  // nothing is silently inert.
  const knownGroups = new Set(getGroups().map(g => g.id));
  const groupIds = (ids: string[] | undefined): string[] =>
    (ids ?? []).filter(id => {
      const ok = knownGroups.has(id);
      if (!ok) rejected.push(id);
      return ok;
    });
  const declare = groupIds(patch.declare);
  const undeclare = groupIds(patch.undeclare);
  // ⚠️ Declaring NEVER files anything: `members` is authoritative and `groups`
  // is a lens over it. A title in a declared group but not in `members`
  // contributes nothing.
  if (declare.length > 0 || undeclare.length > 0) editBoxGroups(boxId, declare, undeclare);

  const updated = listBoxes(titleLang).boxes.find(b => b.id === boxId)!;
  return {
    found: true, box: updated,
    added: add, removed: remove, excluded: exclude, declared: declare,
    rejected,
  };
}

// ---------------------------------------------------------------------------
// One box in full — contents AND candidates, so a proposal takes one call
// ---------------------------------------------------------------------------

export interface McpBoxUnit {
  /** The unit's best-scored member — what it is called. */
  id: string;
  title: string;
  score?: number;
  /**
   * The other entries this unit collapses, if any. Present only when the owner
   * declared a group that fuses them.
   */
  alsoIn?: { id: string; title: string }[];
  /** Which declared regroupement(s) collapsed it. */
  groups?: string[];
}

export interface McpBoxDetail {
  box: McpBox;
  /**
   * The box as the RANKER sees it: one entry per unit. `box.members` is the raw
   * filed list; this is what actually votes.
   */
  units: McpBoxUnit[];
  /**
   * ⚠️ Titles the owner has set aside from this box — « non, pas cet axe ».
   * **Never propose one of these again.** The candidate ranker already skips
   * them; this list is here so a model reasoning from `list_anime` or its own
   * knowledge does not re-suggest what has already been refused.
   *
   * It may contain titles the owner has NOT watched: the box's recos tab
   * surfaces unseen candidates and « Non » files them here.
   */
  excluded: { id: string; title: string }[];
  /**
   * What the box is made of — shared tags, studios and T1 staff, counted over
   * UNITS, plus the score and year ranges.
   *
   * ⚠️ Read this before trusting `candidates`. Values shared by most units mean
   * the axis is a CONTENT axis and the metadata ranking below is strong. Little
   * or nothing shared means it is a FORM or tone axis — no catalog field encodes
   * form, the ranking will drift toward whatever is merely adjacent, and your
   * own judgement about tone is worth more than the ordering. Say which case you
   * think it is rather than presenting the ranking as fact.
   */
  composition: BoxComposition;
  /**
   * Provider franchise components with ≥2 members in the box that NO declared
   * regroupement already collapses — i.e. what the box is probably
   * over-counting right now.
   *
   * A suggestion drawn from the relation graph, never an authority: propose the
   * group to the owner, do not assume it. Creating one is `create_group`, and
   * making it count in this box is `edit_box`'s `declare`.
   */
  suggestedGroups: { title: string; members: { id: string; title: string }[] }[];
  /** The reco profile `candidates` were ranked with, when the box has one. */
  profile?: McpBoxProfile;
  /** The metadata ranker's proposals. Empty when `candidates: 0` was asked for. */
  candidates: McpBoxCandidate[];
}

export interface McpBoxCandidate {
  id: string;
  title: string;
  score: number;
  /** Every id accepting the whole franchise would add, the anchor excluded. */
  franchise: string[];
  matched: { field: string; values: string[] }[];
}

/**
 * One box, resolved: what it holds, what it means, what it refuses, and what the
 * ranker proposes — in a single call.
 *
 * Built as one tool rather than three because a proposal needs all of it at
 * once: the units (so a show filed as seven cours is not read as seven shows),
 * the écartés (so a refused title is not re-suggested), the composition (so the
 * ranking is trusted or discounted for the right reason), and only then the
 * ranking itself.
 */
export function getBoxDetail(
  boxId: string,
  candidateLimit: number,
  titleLang: TitleLanguage
): { found: false; error: string } | ({ found: true } & McpBoxDetail) {
  const box = getBox(boxId);
  if (!box) return { found: false, error: `No box with id "${boxId}". Call list_boxes.` };

  const all = getAnimeForDisplay();
  const byId = new Map(all.map(a => [a.id, a]));
  const groups = getGroups();
  const title = (id: string) => {
    const a = byId.get(id);
    return a ? getPrimaryTitle(a, titleLang) : id;
  };

  // Display order: personal score desc — the same order every box surface uses,
  // so the unit a model names is the one the owner sees on the card.
  const rank = new Map(
    box.members
      .map(id => byId.get(id))
      .filter((a): a is AnimeRecord => !!a)
      .sort((a, b) => (getEffectiveScore(b) || 0) - (getEffectiveScore(a) || 0))
      .map((a, i) => [a.id, i] as const)
  );
  const resolution = resolveBoxUnits(box, groups);
  const faced = faceUnits(resolution, rank);
  const declared = groups.filter(g => (box.groups ?? []).includes(g.id));

  const units: McpBoxUnit[] = faced.map(unit => {
    const score = byId.get(unit.face) ? getEffectiveScore(byId.get(unit.face)!) : undefined;
    const rest = unit.members.slice(1);
    const held = declared.filter(g => unit.members.some(id => g.members.includes(id)));
    return {
      id: unit.face,
      title: title(unit.face),
      ...(score ? { score } : {}),
      ...(rest.length > 0 ? { alsoIn: rest.map(id => ({ id, title: title(id) })) } : {}),
      ...(held.length > 0 ? { groups: held.map(g => g.name) } : {}),
    };
  });

  // Provider franchises the box over-counts: ≥2 members present, and no declared
  // group already fusing them. `direct` scope — the wide one chains four
  // unrelated Gundam series into one 129-entry component.
  const memberSet = new Set(box.members);
  const collapsed = new Set(
    faced.filter(u => u.members.length > 1).flatMap(u => u.members)
  );
  const franchises = getFranchiseIndex(all, 'direct');
  const seen = new Set<string>();
  const suggestedGroups: McpBoxDetail['suggestedGroups'] = [];
  for (const id of box.members) {
    const component = franchises.get(id);
    if (!component || seen.has(component[0].id)) continue;
    seen.add(component[0].id);
    const present = component.filter(a => memberSet.has(a.id) && !collapsed.has(a.id));
    if (present.length < 2) continue;
    suggestedGroups.push({
      title: getPrimaryTitle(present[0], titleLang),
      members: present.map(a => ({ id: a.id, title: getPrimaryTitle(a, titleLang) })),
    });
  }

  const excludedIds = box.excluded ?? [];
  const profile = getBoxProfile(box);
  return {
    found: true,
    box: listBoxes(titleLang).boxes.find(b => b.id === boxId)!,
    units,
    // Resolved from ids alone — this list contains unwatched titles by design.
    excluded: excludedIds.map(id => ({ id, title: title(id) })),
    composition: buildBoxComposition(faced, byId, BOX_TAG_MIN_RANK),
    suggestedGroups,
    ...projectBoxProfile(profile),
    candidates: candidateLimit <= 0 ? [] : rankBoxCandidates(box, all, {
      limit: candidateLimit,
      groups,
      profile: profile?.weights,
    }).map(g => {
      const anchor = g.members.find(a => a.id === g.id) ?? g.members[0];
      return {
        id: g.id,
        title: getPrimaryTitle(anchor, titleLang),
        score: Number(g.score.toFixed(4)),
        franchise: g.members.filter(a => !memberSet.has(a.id)).map(a => a.id),
        matched: g.matched.map(m => ({ field: m.field, values: m.values.map(String) })),
      };
    }),
  };
}

// ---------------------------------------------------------------------------
// « Mes regroupements » — the owner's own units
// ---------------------------------------------------------------------------

export interface McpGroup {
  id: string;
  name: string;
  count: number;
  members: { id: string; title: string }[];
  /**
   * Boxes that DECLARE this group, i.e. every box whose ranking changes if its
   * membership is edited. The blast radius, stated rather than left to be
   * discovered.
   */
  declaredBy: { id: string; name: string }[];
}

function projectMcpGroup(
  group: UserGroup,
  byId: Map<string, AnimeRecord>,
  titleLang: TitleLanguage
): McpGroup {
  const boxes = getBoxes().filter(b => (b.groups ?? []).includes(group.id));
  return {
    id: group.id,
    name: group.name,
    count: group.members.length,
    members: group.members.map(id => {
      const a = byId.get(id);
      return { id, title: a ? getPrimaryTitle(a, titleLang) : id };
    }),
    declaredBy: boxes.map(b => ({ id: b.id, name: b.name })),
  };
}

/** Every regroupement, with what each one holds and which boxes it moves. */
export function listGroups(titleLang: TitleLanguage): { groups: McpGroup[] } {
  const byId = new Map(getAnimeForDisplay().map(a => [a.id, a]));
  return { groups: getGroups().map(g => projectMcpGroup(g, byId, titleLang)) };
}

/**
 * Create a regroupement. Additive and safe: a new definition changes no ranking
 * until a box declares it (`edit_box`'s `declare`).
 */
export function createGroupTool(
  name: string,
  members: string[],
  titleLang: TitleLanguage
): { group: McpGroup; rejected: string[] } {
  const byId = new Map(getAnimeForDisplay().map(a => [a.id, a]));
  const rejected = members.filter(id => !isCanonicalId(id) || !byId.has(id));
  const valid = members.filter(id => isCanonicalId(id) && byId.has(id));
  // `getBoxes()` so the mint never re-issues a dead id a box still declares —
  // without it, "changes no ranking until a box declares it" would be false.
  const created = createGroup(name, valid, getBoxes());
  return { group: projectMcpGroup(created, byId, titleLang), rejected };
}

/**
 * Edit a regroupement's membership or name.
 *
 * ⚠️ **A group is GLOBAL.** Editing its members changes the ranking of every box
 * that declares it, not just the one you are working on — which is the intended
 * behaviour (a group is one statement about what those titles are) and also the
 * reason the result reports `declaredBy`. Say what else moved.
 *
 * Incremental for `edit_box`'s reason: a full replacement from a stale snapshot
 * would silently drop whatever was added since.
 */
export function editGroup(
  groupId: string,
  patch: { name?: string; add?: string[]; remove?: string[] },
  titleLang: TitleLanguage
): { found: false; error: string } | { found: true; group: McpGroup; added: string[]; removed: string[]; rejected: string[] } {
  const group = getGroup(groupId);
  if (!group) return { found: false, error: `No group with id "${groupId}". Call list_groups.` };

  const byId = new Map(getAnimeForDisplay().map(a => [a.id, a]));
  const rejected: string[] = [];
  const valid = (ids: string[] | undefined): string[] =>
    (ids ?? []).filter(id => {
      const ok = isCanonicalId(id) && byId.has(id);
      if (!ok) rejected.push(id);
      return ok;
    });

  if (patch.name !== undefined) updateGroup(groupId, { name: patch.name });
  const add = valid(patch.add);
  const remove = valid(patch.remove);
  if (add.length > 0 || remove.length > 0) editGroupMembers(groupId, add, remove);

  return {
    found: true,
    group: projectMcpGroup(getGroup(groupId)!, byId, titleLang),
    added: add,
    removed: remove,
    rejected,
  };
}

// ---------------------------------------------------------------------------
// Reco profiles — the THIRD writable surface (create, edit, attach; never delete)
// ---------------------------------------------------------------------------

/**
 * Why profiles were opened (2026-11-29), and why it is not the seed mutes'
 * case: a profile re-weights ONLY the boxes it is attached to — never « Pour
 * toi », the « Recommandé » mark or a score — it is a named object the owner
 * sees on /profiles and on the box itself, and it is not evaluation data (no
 * harness grades on it, so "marking its own homework" does not apply). The
 * blast radius is stated on every write instead: `usedBy` names the boxes that
 * re-rank, and `preview` shows what the box's recos tab now ranks against
 * `Défaut`, the profile page's own framing. `deleteProfile` stays blocked by
 * name — `deleteBox`'s and `deleteGroup`'s carve-out.
 */

/** Rows of the preview shown on a write — the recos tab's head, not the whole pool. */
const PROFILE_PREVIEW_ROWS = 10;

export interface McpProfile {
  id: string;
  name: string;
  emoji?: string;
  description?: string;
  /** SPARSE: only the fields the owner (or a tool) set. An absent field inherits each ranker's base. */
  weights: ProfileWeights;
  /** Every box ranking with it — the blast radius of an edit. */
  usedBy: { id: string; name: string }[];
}

function projectProfile(p: RecoProfile): McpProfile {
  return {
    id: p.id,
    name: p.name,
    ...(p.emoji ? { emoji: p.emoji } : {}),
    ...(p.description ? { description: p.description } : {}),
    weights: p.weights,
    usedBy: boxesUsingProfile(p.id).map(b => ({ id: b.id, name: b.name })),
  };
}

/**
 * The vocabulary a profile may hold, with each field's bounds and what an
 * untouched field resolves to on the box recos tab — so a model sets a weight
 * knowing what it replaces, instead of guessing a scale.
 */
export function profileFieldCatalog(): { field: ProfileField; min: number; max: number; recosTabDefault: number }[] {
  const fields: ProfileField[] = [...SOURCE_META.map(m => m.source), ...STAFF_FAMILIES];
  return fields.map(field => ({
    field,
    ...profileFieldBounds(field),
    recosTabDefault: (ANCHORED_WEIGHTS as Record<string, number>)[field] ?? 0,
  }));
}

export function listProfiles(): { profiles: McpProfile[]; fields: ReturnType<typeof profileFieldCatalog> } {
  return { profiles: getProfiles().map(projectProfile), fields: profileFieldCatalog() };
}

/** Split a raw weight map into what the store will hold, what it refused, and what it clamped. */
function checkWeights(raw: Record<string, number> | undefined): { weights: ProfileWeights; rejected: string[]; clamped: string[] } {
  const weights = sanitizeProfileWeights(raw ?? {});
  const rejected = Object.keys(raw ?? {}).filter(k => !(k in weights));
  const clamped = Object.entries(weights)
    .filter(([k, v]) => raw !== undefined && raw[k] !== v)
    .map(([k, v]) => k + ' -> ' + v);
  return { weights, rejected, clamped };
}

export interface McpProfilePreviewRow {
  id: string;
  title: string;
  /** The owner's status, when they have one — the recos tab keeps seen titles in. */
  status?: string;
  /** Against the same box ranked with no profile (`Défaut`): `new`, `same`, `up N` or `down N`. */
  shift: string;
}

export interface McpProfilePreview {
  boxId: string;
  /** True when the weighting resolves to exactly `Défaut` on this tab — the list then says nothing. */
  tunesNothing: boolean;
  /** The recos tab's head with this profile, each row placed against `Défaut`. */
  top: McpProfilePreviewRow[];
  /** How many of `top` are not in `Défaut`'s head at all. */
  newInTop: number;
}

const shiftLabel = (s: RankShift): string =>
  s.kind === 'up' || s.kind === 'down' ? s.kind + ' ' + s.by : s.kind;

/**
 * What the box's recos tab now ranks — `previewProfile` on the `anchored` pool,
 * the call the profile page makes, once with the weights and once with none.
 * Reaches the network (MAL + AniList crowd edges, cached per anchor for the
 * process), like `similar_to`. A failure is reported, never thrown: the write
 * has already landed.
 */
async function previewForBox(
  boxId: string,
  weights: ProfileWeights,
  titleLang: TitleLanguage,
): Promise<McpProfilePreview | { boxId: string; error: string }> {
  const box = getBox(boxId);
  if (!box) return { boxId, error: 'box not found' };
  try {
    const common = { box, pool: 'anchored' as const, limit: PROFILE_PREVIEW_ROWS, lang: 'fr' as Lang, titleLang };
    // Sequential: both share the per-anchor edge cache, so the second is local.
    const withProfile = await previewProfile({ ...common, weights });
    const baseline = await previewProfile({ ...common, weights: {} });
    const shifts = shiftsAgainst(withProfile.items, baseline.items);
    const top = withProfile.items.map((item, i): McpProfilePreviewRow => ({
      id: item.row.id,
      title: item.row.title,
      ...(item.row.status ? { status: item.row.status } : {}),
      shift: shiftLabel(shifts[i]),
    }));
    return {
      boxId,
      tunesNothing: tunesNothing(ANCHORED_WEIGHTS, weights),
      top,
      newInTop: top.filter(r => r.shift === 'new').length,
    };
  } catch (error) {
    return { boxId, error: error instanceof Error ? error.message : 'preview failed' };
  }
}

/** Create a profile. Attached to nothing yet, so it re-ranks nothing until `set_box_profile`. */
export function createProfileTool(
  name: string,
  weights: Record<string, number> | undefined,
  emoji: string | undefined,
  description: string | undefined,
): { profile: McpProfile; rejected: string[]; clamped: string[] } {
  const checked = checkWeights(weights);
  const created = createProfile(name, { emoji, description, weights: checked.weights });
  return { profile: projectProfile(created), rejected: checked.rejected, clamped: checked.clamped };
}

/**
 * Edit a profile. `set` and `reset` are INCREMENTAL — `edit_box`'s reason: a
 * full replacement from a stale `list_profiles` snapshot would silently undo
 * whatever the owner moved on the page since. `reset` deletes the key, so the
 * field goes back to inheriting each ranker's base (`resetProfileField`'s
 * rule) — writing a base value to mean "default" would freeze one ranker's base
 * into the map.
 */
export async function editProfileTool(
  profileId: string,
  patch: {
    set?: Record<string, number>;
    reset?: string[];
    name?: string;
    emoji?: string;
    description?: string;
    previewBoxId?: string;
  },
  titleLang: TitleLanguage,
): Promise<{ found: false; error: string } | {
  found: true;
  profile: McpProfile;
  before: ProfileWeights;
  rejected: string[];
  clamped: string[];
  preview?: McpProfilePreview | { boxId: string; error: string };
}> {
  const current = getProfile(profileId);
  if (!current) return { found: false, error: 'No profile with id "' + profileId + '". Call list_profiles.' };

  // A copy: `getProfile` hands back the parsed store object (jsonStore's shared-reference contract).
  const before: ProfileWeights = { ...current.weights };
  const checked = checkWeights(patch.set);
  const rejected = [...checked.rejected];
  let weights: ProfileWeights = before;
  for (const [field, value] of Object.entries(checked.weights) as [ProfileField, number][]) {
    weights = setProfileField(weights, field, value);
  }
  for (const field of patch.reset ?? []) {
    if (isProfileField(field)) weights = resetProfileField(weights, field);
    else rejected.push(field);
  }

  const updated = updateProfile(profileId, {
    name: patch.name,
    emoji: patch.emoji,
    description: patch.description,
    weights,
  })!;
  const profile = projectProfile(updated);
  const previewBox = patch.previewBoxId ?? profile.usedBy[0]?.id;
  return {
    found: true,
    profile,
    before,
    rejected,
    clamped: checked.clamped,
    ...(previewBox ? { preview: await previewForBox(previewBox, updated.weights, titleLang) } : {}),
  };
}

/** Attach a profile to a box, or detach with `null`. Re-ranks that box's recos tab and its candidates. */
export async function setBoxProfileTool(
  boxId: string,
  profileId: string | null,
  titleLang: TitleLanguage,
): Promise<{ found: false; error: string } | {
  found: true;
  boxId: string;
  previous: string | null;
  profile: McpProfile | null;
  preview: McpProfilePreview | { boxId: string; error: string };
}> {
  const box = getBox(boxId);
  if (!box) return { found: false, error: 'No box with id "' + boxId + '". Call list_boxes.' };
  const profile = profileId ? getProfile(profileId) : undefined;
  if (profileId && !profile) return { found: false, error: 'No profile with id "' + profileId + '". Call list_profiles.' };

  const previous = getBoxProfile(box)?.id ?? null;
  setBoxProfile(boxId, profileId);
  return {
    found: true,
    boxId,
    previous,
    profile: profile ? projectProfile(profile) : null,
    preview: await previewForBox(boxId, profile?.weights ?? {}, titleLang),
  };
}

// ---------------------------------------------------------------------------
// Curated playlists — the one surface that is CLAUDE's, not the owner's
// ---------------------------------------------------------------------------

/**
 * Why create, edit AND delete are all open here when every other write surface
 * withholds delete: a playlist is not the owner's labeling. It is a model's
 * proposal (`curated/playlists.json`, see `@/lib/curated/playlists`), written by
 * scheduled sessions and only read on /playlists, so the objection behind
 * `deleteBox` — "labeling that exists in exactly one place" — does not apply.
 * Nothing ranks on it either.
 */
export interface McpPlaylist {
  id: string;
  title: string;
  description?: string;
  emoji?: string;
  image?: string;
  createdAt: string;
  updatedAt: string;
  /**
   * « Grâce aux playlists »: the day the owner said a playlist is why they
   * watched this entry — the curator's only real feedback.
   */
  entries: { id: string; title: string; status?: string; score?: number; mean?: number; reason?: string; creditedAt?: string }[];
}

function projectPlaylist(p: Playlist, titleLang: TitleLanguage, credits: PlaylistCreditMap = getPlaylistCredits()): McpPlaylist {
  return {
    id: p.id,
    title: p.title,
    ...(p.description ? { description: p.description } : {}),
    ...(p.emoji ? { emoji: p.emoji } : {}),
    ...(p.image ? { image: p.image } : {}),
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
    entries: p.entries.map(e => {
      const a = getAnimeByCanonicalId(e.animeId);
      return {
        id: e.animeId,
        title: a ? getPrimaryTitle(a, titleLang) : e.animeId,
        ...(a && getEffectiveStatus(a) ? { status: getEffectiveStatus(a) } : {}),
        ...(a && getEffectiveScore(a) ? { score: getEffectiveScore(a) } : {}),
        ...(a?.catalog.mean ? { mean: a.catalog.mean } : {}),
        ...(e.reason ? { reason: e.reason } : {}),
        ...(credits[e.animeId] ? { creditedAt: credits[e.animeId].at } : {}),
      };
    }),
  };
}

const knownAnime = (id: string): boolean => isCanonicalId(id) && getAnimeByCanonicalId(id) !== undefined;

function checkImage(image: string | null | undefined): string | null {
  if (image === undefined || image === null || image.trim() === '') return null;
  const kind = imageKind(image.trim());
  if (kind === null) return `image "${image}" is neither an http(s) URL nor a canonical id.`;
  if (kind === 'anime' && !knownAnime(image.trim())) return `image "${image}" is not a canonical id in the catalog.`;
  return null;
}

/** Every playlist, newest first — what has already been proposed. */
export function listPlaylists(titleLang: TitleLanguage): {
  playlists: McpPlaylist[];
  credited: { id: string; title: string; at: string; playlists: string[]; status?: string; score?: number }[];
} {
  const credits = getPlaylistCredits();
  const all = getPlaylists().slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  // Every credit, including those whose playlist has since been deleted or
  // rewritten — the attribution is the owner's and outlives the list.
  const credited = Object.entries(credits)
    .sort(([, a], [, b]) => b.at.localeCompare(a.at))
    .map(([id, c]) => {
      const a = getAnimeByCanonicalId(id);
      return {
        id,
        title: a ? getPrimaryTitle(a, titleLang) : id,
        at: c.at,
        playlists: c.playlists,
        ...(a && getEffectiveStatus(a) ? { status: getEffectiveStatus(a) } : {}),
        ...(a && getEffectiveScore(a) ? { score: getEffectiveScore(a) } : {}),
      };
    });
  return { playlists: all.map(p => projectPlaylist(p, titleLang, credits)), credited };
}

export function createPlaylistTool(
  input: { title: string; description?: string; emoji?: string; image?: string; entries: { animeId: string; reason?: string }[] },
  titleLang: TitleLanguage,
): { ok: false; errors: string[] } | { ok: true; playlist: McpPlaylist } {
  const checked = checkEntries(input.entries, knownAnime);
  const imageError = checkImage(input.image);
  const errors = [...(checked.ok ? [] : checked.errors), ...(imageError ? [imageError] : [])];
  if (!checked.ok || errors.length > 0) return { ok: false, errors };
  const created = createPlaylist({ ...input, entries: checked.entries });
  return { ok: true, playlist: projectPlaylist(created, titleLang) };
}

export function editPlaylistTool(
  playlistId: string,
  patch: {
    title?: string;
    description?: string | null;
    emoji?: string | null;
    image?: string | null;
    entries?: { animeId: string; reason?: string }[];
  },
  titleLang: TitleLanguage,
): { ok: false; errors: string[] } | { ok: true; before: McpPlaylist; playlist: McpPlaylist } {
  const existing = getPlaylist(playlistId);
  if (!existing) return { ok: false, errors: [`No playlist with id "${playlistId}". Call list_playlists.`] };
  const errors: string[] = [];
  let entries;
  if (patch.entries) {
    const checked = checkEntries(patch.entries, knownAnime);
    if (checked.ok) entries = checked.entries; else errors.push(...checked.errors);
  }
  const imageError = checkImage(patch.image);
  if (imageError) errors.push(imageError);
  if (errors.length > 0) return { ok: false, errors };
  const before = projectPlaylist(existing, titleLang);
  const updated = updatePlaylist(playlistId, { ...patch, entries })!;
  return { ok: true, before, playlist: projectPlaylist(updated, titleLang) };
}

export function deletePlaylistTool(
  playlistId: string,
  titleLang: TitleLanguage,
): { ok: false; errors: string[] } | { ok: true; deleted: McpPlaylist } {
  const gone = deletePlaylist(playlistId);
  if (!gone) return { ok: false, errors: [`No playlist with id "${playlistId}". Call list_playlists.`] };
  return { ok: true, deleted: projectPlaylist(gone, titleLang) };
}
