import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Head from 'next/head';
import Link from 'next/link';
import { AnimePageLayout, AnimeListHeader } from '@/components/anime';
import { RecoFiltersSection } from '@/components/anime/sidebar';
import SeasonFilter from '@/components/anime/SeasonFilter';
import filterStyles from '@/components/anime/sidebar/RecoFiltersSection.module.css';
import { Button, CollapsibleSection } from '@/components/shared';
import { AnimeRecord, ImageSize, RATING_INTENTS, type RatingIntent } from '@/models/anime';
import { posterUrl, applyNarrowingFilters, getEffectiveScore, getEffectiveStatus, getPrimaryTitle, getRatingIntent } from '@/lib/domain/animeUtils';
import { useTitleLanguage } from '@/hooks/useViewDefaults';
import {
  GAP_MAX, GAP_ROWS, TIER_BOARD_STATUSES, TIER_SCORES, TIER_STATUSES,
  clampGapRow, gapOf as computeGap, meanRow, providerMeans,
} from '@/lib/domain/tierGap';
import { useTierUrlState } from '@/hooks';
import type { TierAxis, TierVersus } from '@/hooks/useTierUrlState';
import { useT, TranslationKey } from '@/lib/i18n';
import { spreadFranchiseIds } from '@/lib/domain/franchiseSpread';
import { MAX_RUNGS, deriveLayout, rungValue, valuesFromLayout, type SubTierStore } from '@/lib/domain/subTiers';

// The rows, the gap arithmetic and the board's status scope live in
// `domain/tierGap.ts`, shared with the MCP `tier_list` tool so the two cannot
// disagree about which mean is compared. Scores 10→1 carry MAL's word labels
// (localized via `tierWord.<n>`); gap labels are `tierGap.<p5…p1|zero|m1…m5>`, a
// dynamic key family, so keep it exhaustive by hand (see CLAUDE.md's i18n note).

const AXES: readonly TierAxis[] = ['me', 'mal', 'anilist', 'gap'];
const VERSUS: readonly TierVersus[] = ['none', 'mal', 'anilist'];

function gapKey(d: number): TranslationKey {
  const suffix = d === 0 ? 'zero' : d > 0 ? `p${d}` : `m${-d}`;
  return `tierGap.${suffix}` as TranslationKey;
}

// Blue when I rate above the crowd, amber when below, neutral when we agree —
// the same encoding the per-card chip uses, so a chip predicts its gap row.
function gapColor(d: number): string {
  if (d === 0) return 'var(--bg-secondary, #33373d)';
  const strength = Math.min(Math.abs(d), GAP_MAX) / GAP_MAX;
  const light = 30 + Math.round(strength * 22);
  return d > 0 ? `hsl(213, 60%, ${light}%)` : `hsl(32, 62%, ${light}%)`;
}


// green (10) → red (1)
function scoreColor(n: number): string {
  return `hsl(${Math.round(((n - 1) / 9) * 120)}, 55%, 42%)`;
}

/**
 * A row on the board. Numeric on every axis — a score, a rounded mean or a gap —
 * plus, on the writable `me` axis only, the two rating intents, which are rows
 * rather than scores because they are the answer "this one is not getting a
 * number". Same colours as the card badge, so a row predicts its chip.
 */
type TierRow = number | RatingIntent;

const isIntentRow = (r: TierRow): r is RatingIntent => typeof r === 'string';

const INTENT_COLOR: Record<RatingIntent, string> = {
  rewatch: '#0d9488',
  no_opinion: '#64748b',
};

const THUMB_W: Record<ImageSize, number> = { 0: 46, 1: 62, 2: 84, 3: 112 };
const THUMB_LABELS: Record<ImageSize, string> = { 0: 'S', 1: 'M', 2: 'L', 3: 'XL' };
const POSTER_RATIO = 0.7; // width / height

interface Preview { anime: AnimeRecord; x: number; y: number; }
/**
 * One pending write. A score and an intent go to DIFFERENT endpoints (`rating`
 * fans out to every provider; `rating-intent` writes one local `user/` file),
 * but they share this queue because they are mutually exclusive destinations on
 * the same board — interleaving them on two queues would let a score land after
 * the intent write that was meant to replace it.
 */
type QueueItem =
  | { kind: 'score'; id: string; score: number; prevScore: number }
  | { kind: 'intent'; id: string; intent: RatingIntent | null; prevIntent: RatingIntent | null };

export default function TierPage() {
  const t = useT();
  const titleLang = useTitleLanguage();
  const { state, update, isReady } = useTierUrlState();

  const [animes, setAnimes] = useState<AnimeRecord[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState('');

  // Optimistic score overrides layered on the fetched data (0 = unrated / tray).
  const [overrides, setOverrides] = useState<Map<string, number>>(new Map());
  // The same, for the rating intent. `null` is a real value here — "cleared" —
  // so absence from the map means "no override", not "no intent".
  const [intentOverrides, setIntentOverrides] = useState<Map<string, RatingIntent | null>>(new Map());
  const [saving, setSaving] = useState<Set<string>>(new Set());
  const [failed, setFailed] = useState<Map<string, string>>(new Map());

  const [draggingId, setDraggingId] = useState<string | null>(null);

  // ---- Sub-tiers: decimal rungs inside a score (docs/subTiers/DESIGN.md). ----
  // The store as last answered by the server, plus, per score touched this
  // session, the layout the owner is looking at — it is what carries an EMPTY
  // rung just added with « + », which the store cannot hold (rungs are derived
  // from values, and an empty one has none).
  const [subTiers, setSubTiers] = useState<SubTierStore>({});
  const [layoutOverrides, setLayoutOverrides] = useState<Map<number, string[][]>>(new Map());
  const [preview, setPreview] = useState<Preview | null>(null);

  // ---- Manual auto-scroll while dragging. Native HTML5 drag auto-scroll ----
  // doesn't fire reliably here, so we drive it ourselves. `scrollContainerRef`
  // points at the layout's `<main>`, which today scrolls nothing: it used to
  // declare `overflow-y: auto` that never engaged, and that declaration is gone
  // (it was a scrollport that never moved, so it silently disabled every
  // `position: sticky` inside it — see AnimePageLayout.module.css). The runtime
  // test below therefore always picks the document, and stays as the guard for
  // the day a pane is given a real bounded height.
  const scrollContainerRef = useRef<HTMLElement | null>(null);
  const dragYRef = useRef<number | null>(null);
  const autoScrollRafRef = useRef<number | null>(null);
  const AUTO_SCROLL_EDGE = 80; // px from top/bottom edge that triggers scrolling
  const AUTO_SCROLL_MAX_SPEED = 18; // px per frame at the very edge

  useEffect(() => {
    if (draggingId === null) {
      dragYRef.current = null;
      if (autoScrollRafRef.current !== null) {
        cancelAnimationFrame(autoScrollRafRef.current);
        autoScrollRafRef.current = null;
      }
      return;
    }

    const onWindowDragOver = (e: DragEvent) => { dragYRef.current = e.clientY; };
    window.addEventListener('dragover', onWindowDragOver);

    const tick = () => {
      const y = dragYRef.current;
      if (y !== null) {
        const inner = scrollContainerRef.current;
        const useInner = !!inner && inner.scrollHeight > inner.clientHeight;
        const scrollEl = useInner ? inner! : (document.scrollingElement || document.documentElement);
        const top = useInner ? inner!.getBoundingClientRect().top : 0;
        const bottom = useInner ? inner!.getBoundingClientRect().bottom : window.innerHeight;
        const distTop = y - top;
        const distBottom = bottom - y;
        if (distTop < AUTO_SCROLL_EDGE) {
          const speed = AUTO_SCROLL_MAX_SPEED * (1 - Math.max(distTop, 0) / AUTO_SCROLL_EDGE);
          scrollEl.scrollTop -= speed;
        } else if (distBottom < AUTO_SCROLL_EDGE) {
          const speed = AUTO_SCROLL_MAX_SPEED * (1 - Math.max(distBottom, 0) / AUTO_SCROLL_EDGE);
          scrollEl.scrollTop += speed;
        }
      }
      autoScrollRafRef.current = requestAnimationFrame(tick);
    };
    autoScrollRafRef.current = requestAnimationFrame(tick);

    return () => {
      window.removeEventListener('dragover', onWindowDragOver);
      if (autoScrollRafRef.current !== null) {
        cancelAnimationFrame(autoScrollRafRef.current);
        autoScrollRafRef.current = null;
      }
    };
  }, [draggingId]);

  const [expanded, setExpanded] = useState<Record<string, boolean>>({ filters: true });
  const toggle = (key: string) => setExpanded(prev => ({ ...prev, [key]: !prev[key] }));

  // ---- Load: the user's watched list (statused, excluding plan_to_watch). ----
  // Everything is fetched once; filtering happens client-side so it never refetches.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      setIsLoading(true);
      setError('');
      try {
        // The two intents are their OWN statuses to the list API (it partitions
        // on `getStatusFilterKey`), so they have to be asked for by name or the
        // board's two intent rows would always render empty.
        const res = await fetch(`/api/anime/animes?status=${TIER_BOARD_STATUSES.join(',')}&limit=all`);
        if (!res.ok) throw new Error('load failed');
        const data = await res.json();
        if (!cancelled) setAnimes(data.animes || []);
      } catch {
        if (!cancelled) setError(t('tier.loadFailed'));
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  // « Franchises dispersées »: franchise keys, grouped server-side over the whole
  // catalog (the board's own rows would split S1/S3 around an unwatched S2).
  // Also drives the hover highlight, so it is fetched on mount (a few hundred
  // ids). Non-fatal — without it the toggle finds nothing and hover lights nothing.
  const [franchiseKeys, setFranchiseKeys] = useState<Record<string, string> | null>(null);
  useEffect(() => {
    if (franchiseKeys) return;
    fetch('/api/anime/franchise-keys')
      .then(r => (r.ok ? r.json() : null))
      .then(data => setFranchiseKeys(data?.keys ?? {}))
      .catch(() => setFranchiseKeys({}));
  }, [franchiseKeys]);

  // Franchise of the hovered card: its siblings get outlined wherever they sit on
  // the board. Kept through a drag (mouse events stop firing during a native
  // drag), so the target row can be picked with the siblings in view.
  const [hoverKey, setHoverKey] = useState<string | null>(null);

  // Non-fatal: without it every score is one rung, i.e. the board as it was.
  useEffect(() => {
    fetch('/api/anime/sub-tiers')
      .then(r => (r.ok ? r.json() : null))
      .then(data => { if (data?.subTiers) setSubTiers(data.subTiers); })
      .catch(() => {});
  }, []);

  // Base (server-known) effective score per anime; 0 = unrated.
  const baseScore = useMemo(() => {
    const m = new Map<string, number>();
    for (const a of animes) m.set(a.id, getEffectiveScore(a) ?? 0);
    return m;
  }, [animes]);

  const effScoreOf = useCallback(
    (id: string): number => (overrides.has(id) ? overrides.get(id)! : (baseScore.get(id) ?? 0)),
    [overrides, baseScore],
  );

  // Base (server-known) intent. `getRatingIntent`, not `record.ratingIntent`:
  // it ignores a stale entry on a scored title, the same guard the badge uses.
  const baseIntent = useMemo(() => {
    const m = new Map<string, RatingIntent | null>();
    for (const a of animes) m.set(a.id, getRatingIntent(a) ?? null);
    return m;
  }, [animes]);

  const effIntentOf = useCallback(
    (id: string): RatingIntent | null =>
      (intentOverrides.has(id) ? intentOverrides.get(id)! : (baseIntent.get(id) ?? null)),
    [intentOverrides, baseIntent],
  );

  // Community means, per provider, RAW rather than merged — see `providerMeans`
  // for why `catalog.mean` is the wrong number to compare against.
  const meansById = useMemo(() => {
    const m = new Map<string, ReturnType<typeof providerMeans>>();
    for (const a of animes) m.set(a.id, providerMeans(a));
    return m;
  }, [animes]);

  // `gap` has to compare against something, so `vs: 'none'` falls back to MAL
  // there rather than emptying the board. On the other axes `none` just hides
  // the chip, and `vsProvider` goes unused.
  const vsProvider: 'mal' | 'anilist' = state.vs === 'anilist' ? 'anilist' : 'mal';
  const showChip = state.vs !== 'none' && state.by !== 'gap';

  /** My score minus the comparison provider's rounded mean; null if either is missing. */
  const gapOf = useCallback(
    (id: string): number | null => computeGap(effScoreOf(id), meansById.get(id)?.[vsProvider] ?? null),
    [effScoreOf, meansById, vsProvider],
  );

  /** Which row a card lands in on the active axis; null sends it to the tray. */
  const rowOf = useCallback((id: string): TierRow | null => {
    if (state.by === 'me') {
      // The intent wins over the score, for the same reason it replaces the
      // status everywhere else: it is the more specific answer. A scored title
      // cannot hold one anyway — `getRatingIntent` drops it and a score write
      // clears it server-side — so the two can never contend for long.
      const intent = effIntentOf(id);
      if (intent) return intent;
      const s = effScoreOf(id);
      return s > 0 ? s : null;
    }
    if (state.by === 'gap') {
      const d = gapOf(id);
      return d === null ? null : clampGapRow(d);
    }
    const mean = meansById.get(id)?.[state.by === 'anilist' ? 'anilist' : 'mal'];
    return mean == null ? null : meanRow(mean);
  }, [state.by, effScoreOf, effIntentOf, gapOf, meansById]);

  // Only my own scores are writable — a community mean and a difference are both
  // readings, not settings, so those axes drop the drag affordance entirely.
  const readOnly = state.by !== 'me';
  // The intent rows exist only on the writable axis: on `mal`/`anilist`/`gap` a
  // row is a READING of a number the provider published, and "the owner declined
  // to score this" is not one — those axes bucket an intent-marked title by its
  // mean like any other.
  const rows: TierRow[] = state.by === 'gap'
    ? GAP_ROWS
    : state.by === 'me'
      ? [...TIER_SCORES, ...RATING_INTENTS]
      : TIER_SCORES;

  // Client-side narrowing (search / media type / mean range / year range / genres),
  // plus the tier board's own status filter (page-specific, so not in
  // applyNarrowingFilters — same reasoning as the main list page). OR semantics:
  // no box checked = no filter (show all four statuses already fetched).
  const narrowed = useMemo(() => {
    let out = applyNarrowingFilters(animes, {
      search: state.search,
      mediaTypes: state.mediaTypes,
      minScore: state.minScore,
      maxScore: state.maxScore,
      minYear: state.minYear,
      maxYear: state.maxYear,
      genres: state.genres,
      nsfw: state.nsfw,
    });
    if (state.statuses.length > 0) {
      const wanted = new Set(state.statuses);
      out = out.filter(a => {
        const s = getEffectiveStatus(a);
        return !!s && wanted.has(s);
      });
    }
    if (state.seasons.length > 0) {
      const wanted = new Set(state.seasons.map(s => `${s.year}-${s.season}`));
      out = out.filter(a => {
        const ss = a.catalog.startSeason;
        return !!ss && wanted.has(`${ss.year}-${ss.season}`);
      });
    }
    return out;
  }, [animes, state.search, state.mediaTypes, state.minScore, state.maxScore, state.minYear, state.maxYear, state.genres, state.nsfw, state.statuses, state.seasons]);

  // ⚠️ Every title holding each score over the WHOLE list, never `filtered`:
  // rungs are derived from these, and a layout sent from a filtered view would
  // leave the hidden cards out of the renumbering.
  const idsByScore = useMemo(() => {
    const m = new Map<number, string[]>();
    for (const a of animes) {
      if (effIntentOf(a.id)) continue;
      const s = effScoreOf(a.id);
      if (s <= 0) continue;
      const list = m.get(s);
      if (list) list.push(a.id);
      else m.set(s, [a.id]);
    }
    return m;
  }, [animes, effScoreOf, effIntentOf]);

  /**
   * One score's full layout, TOP rung first: this session's override if any,
   * else derived from the store — then normalized against who actually holds
   * the score now. A title that left (a reverted or later drag) is dropped; a
   * title that arrived without being placed falls into the bottom rung, which
   * is where an unsorted title belongs.
   */
  const layoutOf = useCallback((score: number): string[][] => {
    const ids = idsByScore.get(score) ?? [];
    const base = layoutOverrides.get(score) ?? deriveLayout(score, ids, subTiers);
    const holding = new Set(ids);
    const placed = new Set<string>();
    const out = base.map(rung => rung.filter(id => {
      if (!holding.has(id) || placed.has(id)) return false;
      placed.add(id);
      return true;
    }));
    if (out.length === 0) out.push([]);
    out[out.length - 1].push(...ids.filter(id => !placed.has(id)));
    return out;
  }, [idsByScore, layoutOverrides, subTiers]);

  // Each scored title's DECIMAL as the board shows it (sub-tier rungs included,
  // this session's unsaved layout too), so two seasons on different rungs of
  // the same score count as spread.
  const subValueOf = useMemo(() => {
    const m = new Map<string, number>();
    for (const sc of TIER_SCORES) {
      for (const [id, v] of valuesFromLayout(sc, layoutOf(sc))) m.set(id, v);
    }
    return m;
  }, [layoutOf]);

  // The toggle runs AFTER the filters, so a spread is judged over what is visible,
  // and on the EFFECTIVE score: normalizing a franchise by drag makes it leave the
  // view at once, which is the confirmation that it now agrees.
  const spreadIds = useMemo(() => {
    if (!state.spread || !franchiseKeys) return null;
    return spreadFranchiseIds(narrowed.map(a => a.id), id => franchiseKeys[id], id => subValueOf.get(id) ?? 0);
  }, [state.spread, franchiseKeys, narrowed, subValueOf]);

  const filtered = useMemo(
    () => (spreadIds ? narrowed.filter(a => spreadIds.has(a.id)) : narrowed),
    [narrowed, spreadIds],
  );

  const spreadCount = useMemo(() => {
    if (!spreadIds || !franchiseKeys) return 0;
    return new Set([...spreadIds].map(id => franchiseKeys[id])).size;
  }, [spreadIds, franchiseKeys]);

  // Distinct MAL genre names (not AniList tags) across the loaded list, alphabetized.
  const availableGenres = useMemo(() => {
    const names = new Set<string>();
    for (const a of animes) for (const g of a.catalog.genres || []) names.add(g.name);
    return Array.from(names).sort((a, b) => a.localeCompare(b));
  }, [animes]);

  // Bucket the filtered list onto the active axis; whatever has no value there
  // falls to the tray. On the `me` axis that means unrated titles, and unrated
  // `watching` ones DO land there: rating mid-watch is a legitimate verdict
  // ("I'm 8 episodes in and it's an 8"), and excluding them made the board
  // render empty whenever the status filter was narrowed to En Cours alone.
  // On a provider axis it means "that provider has no mean for this title",
  // and on `gap` it means either side is missing. Dropping into a row is
  // score-only — status is untouched.
  //
  // Within a row, cards sort by gap descending when the chip is on, so the
  // titles you disagree with the crowd about cluster at one end; alphabetical
  // otherwise (and as the tiebreak).
  const cardCmp = useCallback((a: AnimeRecord, c: AnimeRecord) => {
    if (showChip) {
      const ga = gapOf(a.id);
      const gc = gapOf(c.id);
      if (ga !== gc) {
        if (ga === null) return 1;
        if (gc === null) return -1;
        return gc - ga;
      }
    }
    return getPrimaryTitle(a, titleLang).localeCompare(getPrimaryTitle(c, titleLang));
  }, [showChip, gapOf, titleLang]);

  const board = useMemo(() => {
    const byRow = new Map<TierRow, AnimeRecord[]>();
    for (const r of rows) byRow.set(r, []);
    const tray: AnimeRecord[] = [];
    for (const a of filtered) {
      const r = rowOf(a.id);
      if (r === null || !byRow.has(r)) tray.push(a);
      else byRow.get(r)!.push(a);
    }
    for (const list of byRow.values()) list.sort(cardCmp);
    tray.sort((a, c) => getPrimaryTitle(a, titleLang).localeCompare(getPrimaryTitle(c, titleLang)));
    return { byRow, tray };
  }, [filtered, rows, rowOf, cardCmp, titleLang]);


  /** Per score row on `me`: its rungs as visible cards, top rung first. */
  const rungBoard = useMemo(() => {
    const m = new Map<number, AnimeRecord[][]>();
    if (state.by !== 'me') return m;
    const visible = new Map(filtered.map(a => [a.id, a] as const));
    for (const s of TIER_SCORES) {
      m.set(s, layoutOf(s).map(rung =>
        rung.map(id => visible.get(id)).filter((a): a is AnimeRecord => !!a).sort(cardCmp)));
    }
    return m;
  }, [state.by, filtered, layoutOf, cardCmp]);

  // ---- Serial write queue (respects SIMKL's 1 req/s + 20s per-user lock). ----
  const queueRef = useRef<QueueItem[]>([]);
  const processingRef = useRef(false);

  const processQueue = useCallback(async () => {
    if (processingRef.current) return;
    processingRef.current = true;
    while (queueRef.current.length > 0) {
      const item = queueRef.current.shift()!;
      const { id } = item;
      setSaving(prev => new Set(prev).add(id));

      // An intent write is a different endpoint and a different failure story:
      // it touches ONE local file, so there is no per-provider outcome map to
      // read and nothing that can partially succeed.
      if (item.kind === 'intent') {
        try {
          const res = await fetch(`/api/anime/animes/${id}/rating-intent`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ intent: item.intent }),
          });
          const data = await res.json().catch(() => ({} as any));
          if (!res.ok || data.ok === false) {
            setIntentOverrides(prev => new Map(prev).set(id, item.prevIntent));
            setFailed(prev => new Map(prev).set(id, data.error || t('tier.saveFailed')));
          } else {
            // Marking an unstatused title completes it through the writer
            // fan-out, so this call CAN carry provider outcomes after all.
            const outcomes: Record<string, { ok?: boolean }> = data.outcomes || {};
            const bad = Object.entries(outcomes)
              .filter(([, o]) => o && o.ok === false)
              .map(([provider]) => provider.toUpperCase());
            setFailed(prev => {
              const n = new Map(prev);
              if (bad.length) n.set(id, t('tier.notSynced', { sources: bad.join(' + ') }));
              else n.delete(id);
              return n;
            });
          }
        } catch {
          setIntentOverrides(prev => new Map(prev).set(id, item.prevIntent));
          setFailed(prev => new Map(prev).set(id, t('tier.networkError')));
        } finally {
          setSaving(prev => { const n = new Set(prev); n.delete(id); return n; });
        }
        continue;
      }

      const { score, prevScore } = item;
      try {
        const res = await fetch(`/api/anime/animes/${id}/rating`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ score }),
        });
        const data = await res.json().catch(() => ({} as any));
        if (!res.ok || data.ok === false) {
          // Hard failure — nothing persisted. Revert the optimistic move.
          setOverrides(prev => new Map(prev).set(id, prevScore));
          setFailed(prev => new Map(prev).set(id, data.error || t('tier.saveFailed')));
        } else {
          // Persisted locally; warn if a remote push didn't take. Iterate the map
          // rather than naming providers — `writePersonal` fans out to every
          // ENABLED writer, so hardcoding mal/simkl silently swallowed AniList
          // once OAuth write-back shipped. `local` never lands here (its
          // writeRemote is a no-op that always reports ok), so it needs no filter.
          const outcomes: Record<string, { ok?: boolean }> = data.outcomes || {};
          const bad = Object.entries(outcomes)
            .filter(([, o]) => o && o.ok === false)
            .map(([provider]) => provider.toUpperCase());
          setFailed(prev => {
            const n = new Map(prev);
            if (bad.length) n.set(id, t('tier.notSynced', { sources: bad.join(' + ') }));
            else n.delete(id);
            return n;
          });
        }
      } catch {
        setOverrides(prev => new Map(prev).set(id, prevScore));
        setFailed(prev => new Map(prev).set(id, t('tier.networkError')));
      } finally {
        setSaving(prev => { const n = new Set(prev); n.delete(id); return n; });
      }
    }
    processingRef.current = false;
  }, []);

  const assignScore = useCallback((id: string, score: number) => {
    const prevScore = effScoreOf(id);
    const prevIntent = effIntentOf(id);
    if (prevScore === score && !prevIntent) return;
    setFailed(prev => { const n = new Map(prev); n.delete(id); return n; });

    // Leaving an intent row for a score row clears the intent. The server does
    // this too (`writePersonal` drops it on a real score), but only for a real
    // score — dropping onto the TRAY is `score: 0`, an un-rating, which the
    // server leaves alone. So the board has to say so explicitly, or a card
    // dragged from « Sans avis » to « à noter » would snap straight back.
    if (prevIntent) {
      setIntentOverrides(prev => new Map(prev).set(id, null));
      queueRef.current.push({ kind: 'intent', id, intent: null, prevIntent });
    }
    if (prevScore !== score) {
      setOverrides(prev => new Map(prev).set(id, score));
      queueRef.current.push({ kind: 'score', id, score, prevScore });
    }
    processQueue();
  }, [effScoreOf, effIntentOf, processQueue]);

  /**
   * Drop onto « À revoir » / « Sans avis ». The score is cleared alongside,
   * because the two rows mean "this one has no number" — leaving a stale score
   * behind would make the card jump back to its score row on the next load,
   * where `getRatingIntent` would already have dropped the intent as stale.
   */
  const assignIntent = useCallback((id: string, intent: RatingIntent) => {
    const prevIntent = effIntentOf(id);
    const prevScore = effScoreOf(id);
    if (prevIntent === intent && prevScore === 0) return;
    setFailed(prev => { const n = new Map(prev); n.delete(id); return n; });

    if (prevScore !== 0) {
      setOverrides(prev => new Map(prev).set(id, 0));
      queueRef.current.push({ kind: 'score', id, score: 0, prevScore });
    }
    if (prevIntent !== intent) {
      setIntentOverrides(prev => new Map(prev).set(id, intent));
      queueRef.current.push({ kind: 'intent', id, intent, prevIntent });
    }
    processQueue();
  }, [effIntentOf, effScoreOf, processQueue]);

  // ---- Sub-tier writes. ----
  // Chained, so two quick drops on one score land in the order they were made:
  // each PUT carries a FULL layout, and an older one arriving last would undo
  // the newer. NOT on the score queue — that one waits on SIMKL's write lock,
  // and this is one local file. `applyLayout`'s comment says why the order
  // between the two does not matter.
  const layoutChainRef = useRef<Promise<void>>(Promise.resolve());
  const sendLayout = useCallback((score: number, layout: string[][]) => {
    layoutChainRef.current = layoutChainRef.current.then(async () => {
      try {
        const res = await fetch(`/api/anime/sub-tiers/${score}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ rungs: layout }),
        });
        const data = await res.json().catch(() => ({} as any));
        if (!res.ok || !data.subTiers) throw new Error(data.error || 'failed');
        setSubTiers(data.subTiers);
      } catch {
        setError(t('tier.rungSaveFailed'));
      }
    });
  }, [t]);

  /** Drop a card into rung `index` (0 = top) of `score`, re-scoring it if needed. */
  const placeInRung = (id: string, score: number, index: number) => {
    const layout = layoutOf(score).map(rung => rung.filter(x => x !== id));
    const at = Math.max(0, Math.min(index, layout.length - 1));
    layout[at] = [...layout[at], id];
    setLayoutOverrides(prev => new Map(prev).set(score, layout));
    assignScore(id, score);
    sendLayout(score, layout);
  };

  const addRung = (score: number, index: number, where: 'above' | 'below') => {
    const layout = layoutOf(score);
    if (layout.length >= MAX_RUNGS) return;
    layout.splice(where === 'above' ? index : index + 1, 0, []);
    setLayoutOverrides(prev => new Map(prev).set(score, layout));
  };

  /** Its cards merge into the rung below, else the one above. */
  const deleteRung = (score: number, index: number) => {
    const layout = layoutOf(score);
    if (layout.length <= 1) return;
    const moving = layout[index];
    const target = index < layout.length - 1 ? index + 1 : index - 1;
    if (moving.length > 0) {
      // The value the target rung will carry once this one is gone.
      const k = layout.length - 1;
      const targetAfter = target > index ? target - 1 : target;
      const label = rungValue(score, k - 1 - targetAfter, k).toFixed(1);
      if (!window.confirm(t('tier.rungDeleteConfirm', { count: moving.length, target: label }))) return;
    }
    layout[target] = [...layout[target], ...moving];
    layout.splice(index, 1);
    setLayoutOverrides(prev => new Map(prev).set(score, layout));
    // An empty placeholder held no value, so removing it renumbers nothing.
    if (moving.length > 0) sendLayout(score, layout);
  };

  // ---- Drag & drop (native HTML5 — zero-dep; score is the only persisted state). ----
  const onDragStart = (e: React.DragEvent, id: string) => {
    e.dataTransfer.setData('text/plain', id);
    e.dataTransfer.effectAllowed = 'move';
    setDraggingId(id);
    setPreview(null);
  };
  const onDragEnd = () => { setDraggingId(null); setHoverKey(null); };
  const onDropTo = (e: React.DragEvent, row: TierRow) => {
    e.preventDefault();
    const id = e.dataTransfer.getData('text/plain');
    if (id) {
      if (isIntentRow(row)) assignIntent(id, row);
      // A score row as a whole (its label) is the BOTTOM rung — where an
      // unsorted title belongs, and the closest thing to the board as it was.
      else if (row > 0) placeInRung(id, row, Number.MAX_SAFE_INTEGER);
      else assignScore(id, row);
    }
    setDraggingId(null);
  };
  const onDropToRung = (e: React.DragEvent, score: number, index: number) => {
    e.preventDefault();
    e.stopPropagation();
    const id = e.dataTransfer.getData('text/plain');
    if (id) placeInRung(id, score, index);
    setDraggingId(null);
  };
  const allowDrop = (e: React.DragEvent) => e.preventDefault();

  // ---- Hover zoom: a single shared preview element (not 500 large imgs). ----
  const onCardEnter = (e: React.MouseEvent, anime: AnimeRecord) => {
    if (draggingId !== null) return;
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const PREVIEW_W = 240;
    // Reserve the preview's real height so it never spills below the viewport:
    // the poster is PREVIEW_W wide at the poster ratio, plus the title/mean rows.
    const PREVIEW_H = Math.round(PREVIEW_W / POSTER_RATIO) + 60;
    // Prefer to the right of the card; flip left if it would overflow.
    const x = r.right + PREVIEW_W + 16 < window.innerWidth ? r.right + 8 : r.left - PREVIEW_W - 8;
    const y = Math.max(8, Math.min(r.top, window.innerHeight - PREVIEW_H - 8));
    setPreview({ anime, x, y });
  };
  const onCardLeave = () => setPreview(null);

  const thumbW = THUMB_W[state.thumbSize];
  const thumbH = Math.round(thumbW / POSTER_RATIO);

  // On `me`, "notés" counts REAL scores — an intent-marked card is placed on the
  // board but deliberately unscored, so folding it in here would report the very
  // pile the two rows exist to take titles out of. On a reading axis there are no
  // intent rows, so "placed" is simply everything off the tray.
  const placedCount = useMemo(
    () => state.by === 'me'
      ? filtered.filter(a => effScoreOf(a.id) > 0).length
      : filtered.length - board.tray.length,
    [filtered, board, state.by, effScoreOf],
  );

  const renderCard = (a: AnimeRecord) => {
    const thumb = posterUrl(a.catalog) || '';
    const isSaving = saving.has(a.id);
    const fail = failed.get(a.id);
    const gap = showChip ? gapOf(a.id) : null;
    return (
      <div
        key={a.id}
        className={`card ${draggingId === a.id ? 'dragging' : ''} ${fail ? 'failed' : ''} ${readOnly ? 'readonly' : ''} ${hoverKey && franchiseKeys?.[a.id] === hoverKey ? 'fr-sib' : ''}`}
        draggable={!readOnly}
        onDragStart={readOnly ? undefined : (e) => onDragStart(e, a.id)}
        onDragEnd={readOnly ? undefined : onDragEnd}
        onMouseEnter={(e) => { setHoverKey(franchiseKeys?.[a.id] ?? null); onCardEnter(e, a); }}
        onMouseLeave={() => { if (draggingId === null) setHoverKey(null); onCardLeave(); }}
        title={getPrimaryTitle(a, titleLang)}
        style={{ width: thumbW, height: thumbH }}
      >
        {thumb
          ? <img src={thumb} alt="" loading="lazy" draggable={false} style={{ width: '100%', height: '100%' }} />
          : <div className="noimg">{getPrimaryTitle(a, titleLang).slice(0, 2)}</div>}
        {gap !== null && (
          <span
            className={`gap-chip ${gap > 0 ? 'gap-up' : gap < 0 ? 'gap-down' : 'gap-eq'}`}
            title={t('tier.gapChipHint', { provider: vsProvider === 'anilist' ? 'AniList' : 'MAL' })}
          >{gap === 0 ? '=' : gap > 0 ? `+${gap}` : `−${-gap}`}</span>
        )}
        {/* New tab, on the owner's request (2026-11-30): the one in-app link
            that does — the board's scroll position and filters survive. */}
        <Link
          className="detail-link"
          href={`/anime/${a.id}`}
          target="_blank"
          rel="noopener"
          draggable={false}
          onClick={(e) => e.stopPropagation()}
          title={t('table.localInfo')}
        >↗</Link>
        {isSaving && <span className="badge saving">…</span>}
        {!isSaving && fail && <span className="badge fail" title={fail}>!</span>}
      </div>
    );
  };

  const sidebar = (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem', padding: '1rem' }}>
      <CollapsibleSection title={t('section.filters')} isExpanded={expanded.filters} onToggle={() => toggle('filters')}>
        <RecoFiltersSection
          search={state.search}
          onSearchChange={(v: string) => update({ search: v })}
          mediaTypes={state.mediaTypes}
          onMediaTypesChange={(v: string[]) => update({ mediaTypes: v })}
          nsfw={state.nsfw}
          onNsfwChange={(v: string[]) => update({ nsfw: v })}
          minScore={state.minScore}
          onMinScoreChange={(v: number | null) => update({ minScore: v })}
          maxScore={state.maxScore}
          onMaxScoreChange={(v: number | null) => update({ maxScore: v })}
          minYear={state.minYear}
          maxYear={state.maxYear}
          onYearChange={(min: number | null, max: number | null) => update({ minYear: min, maxYear: max })}
        />

        <div className={filterStyles.filterGroup}>
          <label className={filterStyles.label}>{t('tier.statuses')}</label>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            {TIER_STATUSES.map(s => (
              <label key={s} className={filterStyles.checkboxLabel}>
                <input
                  type="checkbox"
                  checked={state.statuses.includes(s)}
                  onChange={(e) => {
                    const next = e.target.checked
                      ? [...state.statuses, s]
                      : state.statuses.filter(x => x !== s);
                    update({ statuses: next });
                  }}
                /> {t(`status.${s}` as TranslationKey)}
              </label>
            ))}
          </div>
        </div>

        <div className={filterStyles.fieldGroup}>
          <label className={filterStyles.label}>{t('filters.season')}</label>
          <SeasonFilter value={state.seasons} onChange={(seasons) => update({ seasons })} />
        </div>

        {availableGenres.length > 0 && (
          <div className={filterStyles.filterGroup}>
            <label className={filterStyles.label}>{t('tier.genres')}</label>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 220, overflowY: 'auto' }}>
              {availableGenres.map(g => (
                <label key={g} className={filterStyles.checkboxLabel}>
                  <input
                    type="checkbox"
                    checked={state.genres.includes(g)}
                    onChange={(e) => {
                      const next = e.target.checked
                        ? [...state.genres, g]
                        : state.genres.filter(x => x !== g);
                      update({ genres: next });
                    }}
                  /> {g}
                </label>
              ))}
            </div>
          </div>
        )}
      </CollapsibleSection>

    </div>
  );

  return (
    <>
      <Head>
        <title>{t('tier.pageTitle')}</title>
        <link rel="icon" href="/anime-favicon.svg" />
      </Head>
      <AnimePageLayout sidebar={sidebar} ref={scrollContainerRef}>
        <div className="tier-main">
          {error && <div className="error-banner">{error} <button onClick={() => setError('')}>×</button></div>}

          {/* The same bar `/` and `/recommendations` render — these are all
              "how the board looks" controls, so they belong next to the board
              rather than in the sidebar, which answers *which* anime.
              No `display` slot: the rows are wrapped thumbnails, not a card
              grid, so cards-per-row means nothing here — thumbnail size is
              this page's equivalent and rides in as a child. */}
          <AnimeListHeader
            title={t('nav.tierList')}
            count={state.by === 'me'
              ? t('tier.headerCount', { rated: placedCount, toRate: board.tray.length })
              : t('tier.headerCountRead', { placed: placedCount, missing: board.tray.length })}
          >
            <div className="hdr-group">
              <span className="hdr-label">{t('tier.axisLabel')}</span>
              {AXES.map(a => (
                <Button
                  key={a}
                  variant="secondary"
                  size="xs"
                  className={state.by === a ? 'thumb-active' : ''}
                  onClick={() => update({ by: a })}
                >
                  {t(`tier.axis.${a}` as TranslationKey)}
                </Button>
              ))}
            </div>

            <div className="hdr-group">
              <span className="hdr-label">{t('tier.vsLabel')}</span>
              {(state.by === 'gap' ? VERSUS.filter(v => v !== 'none') : VERSUS).map(v => (
                <Button
                  key={v}
                  variant="secondary"
                  size="xs"
                  className={(state.by === 'gap' ? vsProvider : state.vs) === v ? 'thumb-active' : ''}
                  onClick={() => update({ vs: v })}
                >
                  {t(`tier.vs.${v}` as TranslationKey)}
                </Button>
              ))}
            </div>

            {/* Icon + dropdown rather than a label and four buttons: this is the
                header's least-used group and it was costing ~200px on a bar that
                already wraps at the TV target. The label survives as the icon's
                tooltip and the select's aria-label, so it is still named. */}
            <div className="hdr-group">
              <span className="hdr-icon" title={t('section.thumbnailSize')} aria-hidden="true">🖼</span>
              <select
                className="hdr-select"
                aria-label={t('section.thumbnailSize')}
                value={state.thumbSize}
                onChange={(e) => update({ thumbSize: parseInt(e.target.value, 10) as ImageSize })}
              >
                {([0, 1, 2, 3] as ImageSize[]).map(s => (
                  <option key={s} value={s}>{THUMB_LABELS[s]}</option>
                ))}
              </select>
            </div>

            <div className="hdr-group">
              <Button
                variant="secondary"
                size="xs"
                className={state.spread ? 'thumb-active' : ''}
                title={t('tier.spreadHint')}
                aria-pressed={state.spread}
                onClick={() => update({ spread: !state.spread })}
              >
                {state.spread && spreadIds && !isLoading
                  ? t(spreadCount <= 1 ? 'tier.spreadOnOne' : 'tier.spreadOn', { count: spreadCount })
                  : t('tier.spread')}
              </Button>
            </div>

            {readOnly && <span className="hdr-note">{t('tier.readOnlyNote')}</span>}
          </AnimeListHeader>

          {!isReady || isLoading ? (
            <div className="loading-state">{t('common.loading')}</div>
          ) : (
            <div className="board">
              {rows.map(r => (
                <div
                  key={String(r)}
                  className={`tier-row${isIntentRow(r) ? ' intent-row' : ''}`}
                  onDragOver={readOnly ? undefined : allowDrop}
                  onDrop={readOnly ? undefined : (e) => onDropTo(e, r)}
                >
                  <div
                    className={`tier-label ${state.by === 'gap' || isIntentRow(r) ? 'wide' : ''}`}
                    style={{
                      background: isIntentRow(r)
                        ? INTENT_COLOR[r]
                        : state.by === 'gap' ? gapColor(r) : scoreColor(r),
                    }}
                  >
                    {isIntentRow(r) ? (
                      <>
                        <span className="tier-num">{r === 'rewatch' ? '🔁' : '🤷'}</span>
                        <span className="tier-word">{t(`ratingIntent.${r}` as TranslationKey)}</span>
                      </>
                    ) : (
                      <>
                        <span className="tier-num">
                          {state.by === 'gap' ? (r > 0 ? `+${r}` : r < 0 ? `−${-r}` : '0') : r}
                        </span>
                        <span className="tier-word">
                          {t(state.by === 'gap' ? gapKey(r) : (`tierWord.${r}` as TranslationKey))}
                        </span>
                      </>
                    )}
                  </div>
                  {!isIntentRow(r) && rungBoard.has(r) ? (
                    <div className={`rungs${rungBoard.get(r)!.length > 1 ? ' multi' : ''}`}>
                      {rungBoard.get(r)!.map((cards, j, rungs) => (
                        <div
                          key={j}
                          className="rung"
                          onDragOver={allowDrop}
                          onDrop={(e) => onDropToRung(e, r, j)}
                        >
                          {rungs.length > 1 && (
                            <span className="rung-value">{rungValue(r, rungs.length - 1 - j, rungs.length).toFixed(1)}</span>
                          )}
                          <div className="tier-cards">{cards.map(renderCard)}</div>
                          <div className="rung-ctl">
                            {/* One rung: a single « split » button. The new rung
                                goes ABOVE, since unsorted titles sit at the bottom. */}
                            {rungs.length === 1 ? (
                              <button type="button" title={t('tier.rungAddAbove')} onClick={() => addRung(r, j, 'above')}>
                                {t('tier.rungSplit')}
                              </button>
                            ) : (['above', 'below'] as const).map(where => (
                              <button
                                key={where}
                                type="button"
                                disabled={rungs.length >= MAX_RUNGS}
                                title={rungs.length >= MAX_RUNGS
                                  ? t('tier.rungMax', { max: MAX_RUNGS })
                                  : t(where === 'above' ? 'tier.rungAddAbove' : 'tier.rungAddBelow')}
                                onClick={() => addRung(r, j, where)}
                              >{where === 'above' ? '+↑' : '+↓'}</button>
                            ))}
                            {rungs.length > 1 && (
                              <button type="button" title={t('tier.rungDelete')} onClick={() => deleteRung(r, j)}>×</button>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="tier-cards">
                      {board.byRow.get(r)!.map(renderCard)}
                    </div>
                  )}
                </div>
              ))}

              <div className="tray" onDragOver={readOnly ? undefined : allowDrop} onDrop={readOnly ? undefined : (e) => onDropTo(e, 0)}>
                <div className="tray-label">
                  {state.by === 'me'
                    ? t('tier.trayLabel', { count: board.tray.length })
                    : t('tier.trayLabelRead', { count: board.tray.length })}
                </div>
                <div className="tier-cards">
                  {board.tray.map(renderCard)}
                </div>
              </div>
            </div>
          )}
        </div>
      </AnimePageLayout>

      {preview && (
        <div className="hover-preview" style={{ left: preview.x, top: preview.y }}>
          <img src={posterUrl(preview.anime.catalog, 'large') || ''} alt="" />
          <div className="hover-title">{getPrimaryTitle(preview.anime, titleLang)}</div>
          <div className="hover-mean">
            {[
              meansById.get(preview.anime.id)?.mal != null ? `MAL ${meansById.get(preview.anime.id)!.mal!.toFixed(2)}` : null,
              meansById.get(preview.anime.id)?.anilist != null ? `AniList ${meansById.get(preview.anime.id)!.anilist!.toFixed(2)}` : null,
              effScoreOf(preview.anime.id) > 0 ? t('tier.hoverMine', { score: effScoreOf(preview.anime.id) }) : null,
            ].filter(Boolean).join(' · ') || '—'}
          </div>
        </div>
      )}

      <style jsx>{`
        .tier-main { display: flex; flex-direction: column; gap: 1rem; }
        .error-banner { background: #fee2e2; color: #dc2626; padding: 1rem; border-radius: 8px; }
        /* Header children: one group each, shaped like DisplaySection's inline
           variant (nowrap label + controls) so they sit flush with the shared
           groups on the main list and the reco feed. NOTE: no backticks in here
           — this whole block is a template literal, and one would end it. */
        .hdr-group { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }
        .hdr-label { font-weight: 600; color: var(--text-primary); font-size: 0.9rem; white-space: nowrap; }
        .hdr-note { color: var(--text-secondary); font-size: 0.8rem; font-style: italic; }
        .hdr-icon { font-size: 1rem; line-height: 1; cursor: default; }
        /* Matches SortOrderSection's inline .select so the two read as one bar. */
        .hdr-select { padding: 5px 8px; background: var(--bg-secondary); color: var(--text-primary);
          border: 1px solid #444; border-radius: 4px; font-size: 0.9rem; cursor: pointer; }
        .hdr-select:hover, .hdr-select:focus { outline: none; border-color: var(--accent-primary); }
        .loading-state { text-align: center; padding: 3rem; color: var(--text-secondary); }

        .board { display: flex; flex-direction: column; gap: 6px; }
        .tier-row { display: flex; align-items: stretch; gap: 8px; background: var(--bg-primary);
          border: 1px solid var(--border-color); border-radius: 8px; min-height: 64px; }
        .tier-label { flex: 0 0 96px; display: flex; flex-direction: column; align-items: center;
          justify-content: center; border-radius: 8px 0 0 8px; color: #fff; padding: 4px; }
        .tier-label.wide { flex: 0 0 132px; }
        .tier-num { font-size: 1.6rem; font-weight: 800; line-height: 1; }
        .tier-word { font-size: 0.7rem; opacity: 0.9; text-align: center; }
        .tier-cards { display: flex; flex-wrap: wrap; gap: 6px; padding: 6px; flex: 1 1 auto; align-content: flex-start; }

        /* Sub-tiers: the rungs of one score stacked under its single label. A
           one-rung row carries no value tag and no separator, so it looks like
           the board before rungs existed; the controls appear on hover. */
        .rungs { flex: 1 1 auto; display: flex; flex-direction: column; min-width: 0; }
        .rung { display: flex; align-items: stretch; flex: 1 1 auto; min-height: 48px; }
        .rungs.multi .rung + .rung { border-top: 1px dashed var(--border-color); }
        /* Top-anchored: a 180-card rung is many lines tall, and a centred tag
           sits off-screen while the rung's top edge is what you are looking at. */
        .rung-value { flex: 0 0 auto; align-self: flex-start; padding: 10px 2px 0 8px; font-size: 0.75rem;
          font-weight: 700; color: var(--text-secondary); font-variant-numeric: tabular-nums; }
        .rung-ctl { flex: 0 0 auto; align-self: flex-start; display: flex; align-items: center; gap: 2px; padding: 8px 6px 0;
          opacity: 0; transition: opacity 0.12s; }
        .rung:hover .rung-ctl { opacity: 1; }
        .rung-ctl button { background: var(--bg-secondary, #33373d); color: var(--text-primary);
          border: 1px solid var(--border-color); border-radius: 4px; font-size: 0.7rem; line-height: 1;
          padding: 3px 5px; cursor: pointer; }
        .rung-ctl button:hover:not(:disabled) { border-color: var(--accent-primary, #3b82f6); }
        .rung-ctl button:disabled { opacity: 0.4; cursor: default; }

        /* The two intent rows are not part of the 10→1 ladder, so they are set
           off from it rather than continuing it: a gap above the first one and a
           dashed border, the same visual language as the « à noter » tray, which
           is the other "no number here" destination. */
        .tier-row.intent-row { border-style: dashed; }
        .tier-row.intent-row:first-of-type { margin-top: 10px; }
        .intent-row .tier-num { font-size: 1.15rem; }

        .tray { border: 1px dashed var(--border-color); border-radius: 8px; background: var(--bg-secondary, var(--bg-primary)); margin-top: 6px; }
        .tray-label { padding: 6px 10px; color: var(--text-secondary); font-weight: 600; }

        :global(.thumb-active) { outline: 2px solid var(--accent-color, #3b82f6); }
      `}</style>
      <style jsx global>{`
        /* Card rules live here (not in the scoped block) because renderCard is a
           nested helper — styled-jsx only scopes JSX in the component's own
           return, so scoped .card selectors never match these elements. Scoped
           under .board so they don't leak beyond the tier board. */
        .board .card { position: relative; flex: 0 0 auto; border-radius: 4px; overflow: hidden;
          cursor: grab; background: var(--bg-secondary, #222); border: 1px solid transparent; }
        .board .card img { object-fit: cover; display: block; }
        .board .card.dragging { opacity: 0.4; }
        .board .card.fr-sib { border-color: #fbbf24; box-shadow: 0 0 0 2px #fbbf24; }
        .board .card.readonly { cursor: default; }

        /* Gap chip sits top-LEFT: top-right is taken by the saving/failure badge.
           Blue = I rate above the crowd, amber = below, neutral = we agree. */
        .board .gap-chip { position: absolute; top: 2px; left: 2px; min-width: 17px; height: 15px;
          padding: 0 3px; border-radius: 8px; font-size: 0.65rem; line-height: 15px; text-align: center;
          font-weight: 700; pointer-events: none; }
        .board .gap-up { background: #bfdbfe; color: #1e3a5f; }
        .board .gap-down { background: #fde3b8; color: #663d0a; }
        .board .gap-eq { background: rgba(0,0,0,0.55); color: #d4d4d8; }
        .board .card.failed { border-color: #dc2626; box-shadow: 0 0 0 1px #dc2626; }
        .board .noimg { width: 100%; height: 100%; display: flex; align-items: center; justify-content: center;
          font-size: 0.7rem; color: var(--text-secondary); }
        .board .badge { position: absolute; top: 2px; right: 2px; width: 16px; height: 16px; border-radius: 50%;
          display: flex; align-items: center; justify-content: center; font-size: 0.7rem; font-weight: 700; color: #fff; }
        .board .badge.saving { background: rgba(0,0,0,0.6); }
        .board .badge.fail { background: #dc2626; }
        .board .detail-link { position: absolute; bottom: 2px; right: 2px; width: 16px; height: 16px; border-radius: 4px;
          display: flex; align-items: center; justify-content: center; font-size: 0.7rem; font-weight: 700;
          color: #fff; background: rgba(0,0,0,0.55); text-decoration: none; opacity: 0; transition: opacity 0.12s; }
        .board .card:hover .detail-link { opacity: 1; }
        .board .detail-link:hover { background: var(--accent-primary, #3b82f6); }

        .hover-preview { position: fixed; z-index: 1000; width: 240px; pointer-events: none;
          background: var(--bg-primary); border: 1px solid var(--border-color); border-radius: 8px;
          box-shadow: 0 8px 30px rgba(0,0,0,0.5); overflow: hidden; }
        .hover-preview img { width: 100%; display: block; }
        .hover-title { padding: 6px 8px; font-size: 0.85rem; color: var(--text-primary); }
        .hover-mean { padding: 0 8px 6px; font-size: 0.75rem; color: var(--text-secondary); }
      `}</style>
    </>
  );
}
