/**
 * `AnimeRecord` → the lean shapes the MCP tools emit.
 *
 * The binding constraint here is **tokens, not bytes**: a tool result is text in
 * a model's context window, so this is the same server-side-projection posture as
 * `/api/anime/quick-rate` and `/api/anime/catch-up`, only stricter. Never emit
 * `sources`, `provenance` or `pictures` — that is the bulk of a record and none
 * of it means anything to a model.
 *
 * Pure and client-safe (no `fs`): the record is passed in, same convention as
 * `globalSearch.ts` / `stats.ts`.
 *
 * ⚠️ **The shared-reference contract applies** (see `jsonStore.ts`):
 * `getAnimeForDisplay()` may hand this module the same parsed objects other
 * callers hold, so every function below BUILDS a new object and never mutates or
 * trims a record in place.
 */
import type { AffinityMark, AffinityTier, AnimeRecord, AnticipationMark } from '@/models/anime';
import {
  getPrimaryTitle,
  getSecondaryTitle,
  getEffectiveStatus,
  getEffectiveScore,
  getEffectiveProgress,
} from '@/lib/domain/animeUtils';
import { groupByAxis } from '@/lib/domain/genreAxis';
import { groupStaffByTier } from '@/lib/domain/staffRole';
import type { ResolvedRelation } from '@/lib/domain/relations';
import type { SubTierOf } from '@/lib/domain/subTiers';
import type { TitleLanguage } from '@/lib/url/viewDefaults';

/** The card shape every LIST tool returns — ~10 fields, no prose. */
export interface McpAnimeCard {
  id: string;
  title: string;
  /** Original (romaji) title, only when it differs from the primary. */
  secondaryTitle?: string;
  year?: number;
  mediaType?: string;
  numEpisodes?: number;
  /** MAL-scale community mean (the precedence winner), 1-10. */
  mean?: number;
  genres: string[];
  studios: string[];
  /** Effective personal state — SIMKL > MAL > AniList > local, never a raw slice. */
  status?: string;
  score?: number;
  /**
   * The owner's hand sort INSIDE `score` on the tier board (8.5 sits above 8.0).
   * Ordinal, never a score. Present only when the owner split that score into
   * rungs — see `subTierReader`.
   */
  subTier?: number;
  progress?: number;
}

/**
 * The main list's « Recommandé » verdict on a title, as `list_anime` reports it.
 * Only on titles the mark judges (unseen or plan-to-watch, with AniList metadata,
 * not a premature sequel, not ignored).
 */
export interface McpAffinity {
  /**
   * Share of the scoreable UNSEEN CATALOG this title outranks, 0-100 — never a
   * rank inside the current query, so a weak season can come out with nothing
   * above 80 and a strong one with ten titles above 95.
   */
  percentile: number;
  /** The badge on `/`: `strong` = ★ « Recommandé » (top 3%), `notable` = ☆ « À regarder » (top 10%). */
  mark?: AffinityTier;
  /** What earned the badge, strongest first — fields `genre`/`studio`/`anilistTags`/`anilistStaff`/`favPeople`. */
  why?: { field: string; values: string[] }[];
}

/** MAL members read as anticipation, ranked within the title's own premiere season. */
export interface McpAnticipation {
  members: number;
  rankInSeason: number;
  seasonSize: number;
}

/** A `list_anime` card: the shared card plus the main list's marks. */
export interface McpListCard extends McpAnimeCard {
  /** Premiere season, `"YYYY-season"` — only when the query filtered by season. */
  season?: string;
  affinity?: McpAffinity;
  anticipation?: McpAnticipation;
}

/** What the marks index knows about one title — see `projectListCard`. */
export interface ListCardMarks {
  /** `AffinityIndex.percentileOf` the title's score, in [0,1]; absent when it is not judged. */
  percentile?: number;
  mark?: AffinityMark;
  anticipation?: AnticipationMark;
}

/**
 * `projectCard` plus the main list's marks. Kept OFF the shared card on purpose:
 * `recommend` and `similar_to` already explain their own ranking, and a second
 * verdict from different evidence (metadata-only vs crowd-anchored) reads as a
 * contradiction the moment the two disagree — the reason `/recommendations` and
 * `/mix` do not show the mark either.
 */
export function projectListCard(
  a: AnimeRecord,
  titleLang: TitleLanguage,
  subTierOf: SubTierOf,
  marks: ListCardMarks,
  withSeason: boolean,
): McpListCard {
  const card: McpListCard = projectCard(a, titleLang, subTierOf);
  const s = a.catalog.startSeason;
  if (withSeason && s) card.season = `${s.year}-${s.season}`;
  if (marks.percentile != null) {
    card.affinity = compact({
      percentile: Math.round(marks.percentile * 100),
      mark: marks.mark?.tier,
      // Copied: the mark is the shared index's object (see the file header).
      why: marks.mark?.why.map(w => ({ field: w.field, values: [...w.values] })),
    });
  }
  if (marks.anticipation) {
    card.anticipation = {
      members: marks.anticipation.users,
      rankInSeason: marks.anticipation.rank,
      seasonSize: marks.anticipation.cohort,
    };
  }
  return card;
}

/** What `get_anime` returns: the card plus everything a model needs to reason. */
export interface McpAnimeDetail extends McpAnimeCard {
  synopsis?: string;
  /** 'finished_airing' | 'currently_airing' | 'not_yet_aired'. */
  airingStatus?: string;
  season?: string;
  startDate?: string;
  endDate?: string;
  rank?: number;
  popularity?: number;
  numListUsers?: number;
  source?: string;
  rating?: string;
  nsfw?: string;
  averageEpisodeDurationMin?: number;
  /** `genres` split on the three axes it conflates (a derived lookup, not a field). */
  genreAxes?: { genre: string[]; demographic: string[]; theme: string[] };
  /** AniList tags, most relevant first. */
  tags?: Array<{ name: string; rank: number; category?: string }>;
  /** T1 (auteur tier) and T2 credits only — T3/T4 are noise at this altitude. */
  staff?: { tier1: Array<{ name: string; role: string }>; tier2: Array<{ name: string; role: string }> };
  relations?: Array<{ id: string; title: string; relationType: string }>;
  /** Provider ids, for linking out only — never a key. */
  externalUrls?: Record<string, string>;
}

/** Release year, preferring the season year, falling back to the start date. */
function year(a: AnimeRecord): number | undefined {
  if (a.catalog.startSeason?.year) return a.catalog.startSeason.year;
  const d = a.catalog.startDate;
  if (d && d.length >= 4) {
    const y = parseInt(d.slice(0, 4), 10);
    return Number.isFinite(y) ? y : undefined;
  }
  return undefined;
}

/** Drop `undefined` entries so the JSON a model reads carries no empty keys. */
function compact<T extends object>(o: T): T {
  for (const k of Object.keys(o) as Array<keyof T>) {
    if (o[k] === undefined) delete o[k];
  }
  return o;
}

/**
 * `subTierOf` is required, not defaulted: a card without it would silently show
 * a split score as a bare one — the gap this parameter exists to close.
 */
export function projectCard(a: AnimeRecord, titleLang: TitleLanguage, subTierOf: SubTierOf): McpAnimeCard {
  const score = getEffectiveScore(a);
  return compact({
    id: a.id,
    title: getPrimaryTitle(a, titleLang),
    secondaryTitle: getSecondaryTitle(a, titleLang),
    year: year(a),
    mediaType: a.catalog.mediaType,
    numEpisodes: a.catalog.numEpisodes || undefined,
    mean: a.catalog.mean,
    genres: (a.catalog.genres || []).map(g => g.name),
    studios: (a.catalog.studios || []).map(s => s.name),
    status: getEffectiveStatus(a),
    score,
    subTier: subTierOf(a.id, score),
    progress: getEffectiveProgress(a),
  });
}

/** How many AniList tags are worth spending context on. */
const TAG_LIMIT = 15;

export function projectDetail(
  a: AnimeRecord,
  titleLang: TitleLanguage,
  subTierOf: SubTierOf,
  relations: ResolvedRelation[] = []
): McpAnimeDetail {
  const genres = (a.catalog.genres || []).map(g => g.name);
  const meta = a.sources.anilist;

  const staff = meta?.staff ? groupStaffByTier(meta.staff) : undefined;
  const credit = (c: { name: string; role: string }) => ({ name: c.name, role: c.role });

  const urls: Record<string, string> = {};
  const malId = a.crosswalk.mal;
  const anilistId = a.crosswalk.anilist;
  const simklId = a.crosswalk.simkl;
  if (malId != null) urls.mal = `https://myanimelist.net/anime/${malId}`;
  if (anilistId != null) urls.anilist = `https://anilist.co/anime/${anilistId}`;
  if (simklId != null) urls.simkl = `https://simkl.com/anime/${simklId}`;

  const season = a.catalog.startSeason
    ? `${a.catalog.startSeason.year} ${a.catalog.startSeason.season}`
    : undefined;

  const duration = a.catalog.averageEpisodeDuration
    ? Math.round(a.catalog.averageEpisodeDuration / 60)
    : undefined;

  return compact({
    ...projectCard(a, titleLang, subTierOf),
    synopsis: a.catalog.synopsis,
    airingStatus: a.catalog.airingStatus,
    season,
    startDate: a.catalog.startDate,
    endDate: a.catalog.endDate,
    rank: a.catalog.rank,
    popularity: a.catalog.popularity,
    numListUsers: a.catalog.numListUsers,
    source: a.catalog.source,
    rating: a.catalog.rating,
    nsfw: a.catalog.nsfw,
    averageEpisodeDurationMin: duration,
    genreAxes: genres.length ? groupByAxis(genres) : undefined,
    tags: meta?.tags?.length
      ? [...meta.tags]
          .sort((x, y) => y.rank - x.rank)
          .slice(0, TAG_LIMIT)
          .map(t => compact({ name: t.name, rank: t.rank, category: t.category }))
      : undefined,
    staff: staff && (staff[1].length || staff[2].length)
      ? { tier1: staff[1].map(credit), tier2: staff[2].map(credit) }
      : undefined,
    relations: relations.length
      ? relations.map(r => ({
          id: r.record.id,
          title: getPrimaryTitle(r.record, titleLang),
          relationType: r.relationType,
        }))
      : undefined,
    externalUrls: Object.keys(urls).length ? urls : undefined,
  });
}
