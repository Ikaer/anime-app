/**
 * URL state for the dedicated "/tier" rating board.
 *
 * Same principle as the rest of the app — URL is the single source of truth —
 * kept separate from useAnimeUrlState/useRecommendationsUrlState because the
 * tier board's state is its own small shape: the shared narrowing filters plus
 * a thumbnail size. Mirrors useRecommendationsUrlState's readiness pattern.
 */
import { useRouter } from 'next/router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ImageSize, SeasonInfo, SeasonName } from '@/models/anime';

// Season codes: w=winter, sp=spring, su=summer, f=fall — same scheme as
// url/animeParams.ts's (unexported) encodeSeasons/decodeSeasons, duplicated
// here rather than shared because this module's encode/decode are otherwise
// self-contained per-field functions with no shared helper module.
const SEASON_TO_CODE: Record<SeasonName, string> = {
  winter: 'w',
  spring: 'sp',
  summer: 'su',
  fall: 'f',
};
const CODE_TO_SEASON: Record<string, SeasonName> = {
  w: 'winter',
  sp: 'spring',
  su: 'summer',
  f: 'fall',
};

/**
 * What the board's rows mean.
 *
 * `me` is the original board (rows = my score, the only writable mode); `mal` /
 * `anilist` re-bucket the same cards on that provider's community mean rounded
 * to MAL's 1-10 scale; `gap` makes the rows the difference itself.
 *
 * Declared in `domain/tierGap.ts` alongside the arithmetic it selects, and
 * re-exported here because this hook is where the URL key lives — the server-side
 * `tier_list` tool needs the same union without importing a hook.
 */
import type { TierAxis } from '@/lib/domain/tierGap';
import {
  decodeNarrowing, encodeNarrowing, parseUrlList, NARROWING_FIELDS, type NarrowingUrlState,
} from '@/lib/url/narrowingParams';
export type { TierAxis };

/** Which community mean the per-card gap chip (and the `gap` axis) compares to. */
export type TierVersus = 'none' | 'mal' | 'anilist';

export interface TierUrlState extends NarrowingUrlState {
  /** Effective (SIMKL-first) personal status — OR semantics, empty = no filter (show all). */
  statuses: string[];
  /** Start-season filter, OR semantics, empty = no filter. Matches `catalog.startSeason`. */
  seasons: SeasonInfo[];
  /** Thumbnail size for the board (small by default — hover zooms to large). */
  thumbSize: ImageSize;
  /** What the rows mean. Anything but `me` makes the board read-only. */
  by: TierAxis;
  /** Comparison provider for the gap chip; `gap` coerces `none` to `mal`. */
  vs: TierVersus;
  /** « Franchises dispersées »: only titles whose franchise sits on 2+ scores. */
  spread: boolean;
}

export const TIER_DEFAULTS: TierUrlState = {
  search: '',
  mediaTypes: [],
  nsfw: [],
  minScore: null,
  maxScore: null,
  minYear: null,
  maxYear: null,
  genres: [],
  tags: [],
  statuses: [],
  seasons: [],
  thumbSize: 1,
  by: 'me',
  vs: 'mal',
  spread: false,
};

const AXES: readonly TierAxis[] = ['me', 'mal', 'anilist', 'gap'];
const VERSUS: readonly TierVersus[] = ['none', 'mal', 'anilist'];

/** This page's own keys; the narrowing ones are `NARROWING_URL_KEYS`. */
const KEYS = {
  statuses: 'st',
  seasons: 'sn',
  thumbSize: 'ts',
  by: 'by',
  vs: 'vs',
  spread: 'fd',
} as const;

function encodeSeasons(seasons: SeasonInfo[]): string | null {
  if (seasons.length === 0) return null;
  return seasons.map(s => `${s.year}${SEASON_TO_CODE[s.season]}`).join(',');
}

function decodeSeasons(value: string | null): SeasonInfo[] {
  if (!value) return [];
  const result: SeasonInfo[] = [];
  for (const token of value.split(',')) {
    const match = token.match(/^(\d{4})(w|sp|su|f)$/);
    if (match) {
      const season = CODE_TO_SEASON[match[2]];
      if (season) result.push({ year: parseInt(match[1], 10), season });
    }
  }
  return result;
}

function decode(params: URLSearchParams): TierUrlState {
  return {
    ...decodeNarrowing(params, NARROWING_FIELDS),
    statuses: parseUrlList(params.get(KEYS.statuses)),
    seasons: decodeSeasons(params.get(KEYS.seasons)),
    thumbSize: params.has(KEYS.thumbSize)
      ? (parseInt(params.get(KEYS.thumbSize)!, 10) as ImageSize)
      : TIER_DEFAULTS.thumbSize,
    by: oneOf(params.get(KEYS.by), AXES, TIER_DEFAULTS.by),
    vs: oneOf(params.get(KEYS.vs), VERSUS, TIER_DEFAULTS.vs),
    spread: params.get(KEYS.spread) === '1',
  };
}

/** Guard a closed-set param: an unknown value falls back rather than typing a lie. */
function oneOf<T extends string>(value: string | null, allowed: readonly T[], fallback: T): T {
  return allowed.includes(value as T) ? (value as T) : fallback;
}

function encode(state: TierUrlState): string {
  const params = encodeNarrowing(new URLSearchParams(), state, NARROWING_FIELDS);
  if (state.statuses.length > 0) params.set(KEYS.statuses, state.statuses.join(','));
  const encodedSeasons = encodeSeasons(state.seasons);
  if (encodedSeasons) params.set(KEYS.seasons, encodedSeasons);
  if (state.thumbSize !== TIER_DEFAULTS.thumbSize) params.set(KEYS.thumbSize, String(state.thumbSize));
  if (state.by !== TIER_DEFAULTS.by) params.set(KEYS.by, state.by);
  if (state.vs !== TIER_DEFAULTS.vs) params.set(KEYS.vs, state.vs);
  if (state.spread) params.set(KEYS.spread, '1');
  const qs = params.toString().replace(/%2C/g, ',');
  return qs ? `/tier?${qs}` : '/tier';
}

export interface UseTierUrlStateReturn {
  state: TierUrlState;
  update: (updates: Partial<TierUrlState>) => void;
  isReady: boolean;
}

export function useTierUrlState(): UseTierUrlStateReturn {
  const router = useRouter();

  const [isReady, setIsReady] = useState(false);
  useEffect(() => {
    if (router.isReady) setIsReady(true);
  }, [router.isReady]);

  const queryString = useMemo(() => {
    if (!router.isReady) return '';
    const params = new URLSearchParams();
    Object.entries(router.query).forEach(([key, value]) => {
      if (typeof value === 'string') params.set(key, value);
    });
    params.sort();
    return params.toString();
  }, [router.isReady, router.query]);

  const state = useMemo<TierUrlState>(() => {
    if (!router.isReady) return { ...TIER_DEFAULTS };
    return decode(new URLSearchParams(queryString));
  }, [router.isReady, queryString]);

  const update = useCallback((updates: Partial<TierUrlState>) => {
    const next = { ...state, ...updates };
    router.push(encode(next), undefined, { shallow: true });
  }, [state, router]);

  return { state, update, isReady };
}

export default useTierUrlState;
