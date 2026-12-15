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

export interface CandidateInfo {
  status?: string;
  /** Nothing of it has aired (`airedState(...).aired === 0`). */
  unaired?: boolean;
}

/**
 * Order search hits for the confirmation prompt: what the owner is WATCHING
 * first (the overwhelmingly likely answer), then on-hold and planned, then the
 * rest in search order. Stable.
 *
 * ⚠️ **A title with nothing aired goes LAST, whatever its status** — and the
 * first candidate is the one pre-selected. An announced sequel is routinely
 * `plan_to_watch`, so on status alone it outranked the finished show being
 * rewatched (Frieren S1 on Crunchyroll → *Golden Land Arc*, 2027) and one click
 * on « Confirmer » would have filed the rewatch on it.
 */
export function rankCandidates<T extends { id: string }>(
  hits: readonly T[],
  infoOf: (id: string) => CandidateInfo | undefined
): T[] {
  return hits
    .map((h, i) => {
      const info = infoOf(h.id);
      return { h, i, r: info?.unaired ? 4 : STATUS_RANK[info?.status ?? ''] ?? 3 };
    })
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map(x => x.h);
}

/**
 * Episodes waiting for a confirmation, kept by the APP (`user/stream_pending.json`)
 * rather than by the extension: the owner confirms on the app's own page, and the
 * confirmation replays them server-side. ⚠️ Durable user data — each item is a
 * viewing not logged anywhere else yet.
 */
export interface StreamPendingEntry {
  key: string;
  site: StreamSite;
  seriesId: string;
  seriesTitle?: string;
  seasonTitle?: string;
  altTitle?: string;
  /** The site's own first episode number for this season, when it said. */
  firstEpisode?: number;
  items: { episode: number; at: string }[];
  firstSeenAt: string;
  lastSeenAt: string;
}

export type StreamPending = Record<string, StreamPendingEntry>;

export interface PendingItemInput {
  site: StreamSite;
  seriesId: string;
  seriesTitle?: string;
  seasonTitle?: string;
  altTitle?: string;
  seasonFirstEpisode?: number;
  episode: number;
  at: string;
}

/**
 * Hold one more episode under `key`. ⚠️ The same viewing (episode + date) is held
 * ONCE: the extension re-reports a held item on every poll until it is confirmed,
 * and a duplicate here would be replayed twice on confirmation. Titles follow the
 * latest report (they may have been fetched in another language before). Never
 * mutates its input.
 */
export function addPending(store: StreamPending, key: string, item: PendingItemInput, now: string): StreamPending {
  const prior = store[key];
  const items = prior ? [...prior.items] : [];
  if (!items.some(i => i.episode === item.episode && i.at === item.at)) items.push({ episode: item.episode, at: item.at });
  items.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const firstEpisode = Number.isInteger(item.seasonFirstEpisode) && (item.seasonFirstEpisode as number) > 0
    ? item.seasonFirstEpisode
    : prior?.firstEpisode;
  const entry: StreamPendingEntry = {
    key,
    site: item.site,
    seriesId: item.seriesId,
    ...(item.seriesTitle ?? prior?.seriesTitle ? { seriesTitle: item.seriesTitle ?? prior?.seriesTitle } : {}),
    ...(item.seasonTitle ?? prior?.seasonTitle ? { seasonTitle: item.seasonTitle ?? prior?.seasonTitle } : {}),
    ...(item.altTitle ?? prior?.altTitle ? { altTitle: item.altTitle ?? prior?.altTitle } : {}),
    ...(firstEpisode ? { firstEpisode } : {}),
    items,
    firstSeenAt: prior?.firstSeenAt ?? now,
    lastSeenAt: now,
  };
  return { ...store, [key]: entry };
}

/**
 * The offset to propose: the site's own first episode of the season minus one
 * (Crunchyroll's Apothecary S3 opens at E49 → 48). Without it, 0 — a held episode
 * past the title's run says the numbering continues, not from where.
 */
export function suggestOffset(firstEpisode: number | undefined): number {
  return Number.isInteger(firstEpisode) && (firstEpisode as number) > 1 ? (firstEpisode as number) - 1 : 0;
}
