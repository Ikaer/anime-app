/**
 * Streaming-site series → canonical title, for the browser extension
 * (Crunchyroll, ADN). Pure and client-safe; the store is
 * `@/lib/user/streamMappings`.
 *
 * **Why a confirmed mapping rather than a guess.** A site's "series" is not an
 * AniList entry: Crunchyroll files Frieren's 28 episodes as "Season 1" of one
 * series, and a later cour may continue the numbering (E13) or restart it; ADN
 * cuts One Piece into "sagas" and often gives each season its own show id.
 * No dataset maps either site (Fribb covers tvdb/tmdb, not them), and a title
 * search alone cannot tell a show's cours apart. So the owner confirms ONCE per
 * (site, series, season) which title it is — with an episode offset when the
 * site's numbering runs on — and every later episode of that season resolves
 * without asking. Reports that arrive before the confirmation are held by the
 * extension and replayed after it, so nothing is lost while waiting.
 */

export const STREAM_SITES = ['crunchyroll', 'adn'] as const;
export type StreamSite = (typeof STREAM_SITES)[number];

export interface StreamMapping {
  canonicalId: string;
  /** Site episode N is the title's episode N - offset. */
  offset: number;
  /** The site's own names, to make the list readable. */
  seriesTitle?: string;
  seasonTitle?: string;
  confirmedAt: string;
}

export type StreamMappings = Record<string, StreamMapping>;

/** One key per (site, series, season). `season` is the site's own label or number. */
export function streamKey(site: StreamSite, seriesId: string, season: string | number | undefined): string {
  const s = season === undefined || season === '' ? '-' : String(season).trim().toLowerCase();
  return `${site}:${seriesId}:${s}`;
}

/**
 * The title's own episode number for site episode `episode`, or null when the
 * offset puts it at or below 0 — an episode from BEFORE the mapped title starts,
 * i.e. the mapping is for a later cour than the one being watched. Null, never
 * clamped to 1: a clamp would log every earlier episode as the cour's first.
 */
export function mapEpisode(mapping: Pick<StreamMapping, 'offset'>, episode: number): number | null {
  if (!Number.isInteger(episode) || episode < 1) return null;
  const local = episode - (mapping.offset || 0);
  return local >= 1 ? local : null;
}

const STATUS_RANK: Record<string, number> = { watching: 0, on_hold: 1, plan_to_watch: 2 };

/**
 * Order search hits for the confirmation prompt: what the owner is WATCHING
 * first (the overwhelmingly likely answer), then on-hold and planned, then the
 * rest in search order. Stable.
 */
export function rankCandidates<T extends { id: string }>(hits: readonly T[], statusOf: (id: string) => string | undefined): T[] {
  return hits
    .map((h, i) => ({ h, i, r: STATUS_RANK[statusOf(h.id) ?? ''] ?? 3 }))
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map(x => x.h);
}
