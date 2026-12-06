import type { AnimeRecord } from '@/models/anime';
import type { TitleLanguage } from '@/lib/url/viewDefaults';
import { getEffectiveStatus, getPrimaryTitle } from '@/lib/domain/animeUtils';
import { buildRelationIndex, resolveRelations } from '@/lib/domain/relations';
import { getFranchiseIndex } from '@/lib/domain/franchise';
import { getStaffAffinity, pickStaffAffinity } from '@/lib/domain/staffRole';
import { computeSimilarByCredits, warmSimilarByCredits, type SimilarByCredits } from '@/lib/reco/byCredits';

/**
 * The parts of an anime page that need the WHOLE catalog — fetched by the page
 * after it has painted, from `GET /api/anime/animes/[id]/context`.
 *
 * They used to be computed in `getServerSideProps`, which made the page's first
 * byte wait on the full row array: after any store write that meant a ~2 s row
 * assembly plus each catalog index (the credit IDF, the franchise components,
 * the staff affinity) on the NAS — 6 s of blank screen, measured 2026-12-06. The
 * page itself needs only its own record, which assembles in milliseconds. Moving
 * these behind a fetch also puts them on the API bundle's caches, which the
 * list pages keep warm.
 *
 * Pure over its arguments, so client-safe like the rest of `domain/`.
 */

export interface RelatedItem {
  id: string;
  title: string;
  picture?: string;
  relation: string;
}

export interface DetailContext {
  /** « Dans le même studio / staff ». */
  similar: SimilarByCredits[];
  /** Relations from BOTH providers, resolved to canonical ids — see
   *  `domain/relations.ts`. MAL's `catalog.relatedAnime` alone covers 48 titles
   *  catalog-wide. */
  related: RelatedItem[];
  /**
   * `{ staffId: count }` — how many of the user's statused titles each headline
   * (T1) credit on this title also holds a T1 credit on, for the "N dans ta
   * liste" mark. **Empty on a title the user has already watched**: measured,
   * the mark fires on 56% of T1 rows there versus 15.8% on unseen ones, where
   * it is a genuine discovery signal rather than decoration.
   */
  staffAffinity: Record<number, number>;
  /** Titles in this one's franchise (`FRANCHISE_RELATIONS` scope) — the
   *  watch-order link is offered when it is >1. */
  franchiseSize: number;
}

export function computeDetailContext(
  anime: AnimeRecord,
  rows: AnimeRecord[],
  titleLang: TitleLanguage,
): DetailContext {
  return {
    similar: computeSimilarByCredits(anime, rows, titleLang, 3),
    related: resolveRelations(anime, buildRelationIndex(rows)).map(r => ({
      id: r.record.id,
      title: getPrimaryTitle(r.record, titleLang),
      picture: r.record.catalog.mainPicture?.medium,
      relation: r.formatted,
    })),
    staffAffinity: getEffectiveStatus(anime)
      ? {}
      : pickStaffAffinity(anime.sources.anilist?.staff || [], getStaffAffinity(rows)),
    // A title with no in-catalog franchise edges is in no component: a
    // franchise of one.
    franchiseSize: (getFranchiseIndex(rows).get(anime.id) ?? [anime]).length,
  };
}

/** Every index `computeDetailContext` memoizes on `rows`, built ahead of need. */
export function warmDetailContext(rows: AnimeRecord[]): void {
  warmSimilarByCredits(rows);
  getStaffAffinity(rows);
  getFranchiseIndex(rows);
}
