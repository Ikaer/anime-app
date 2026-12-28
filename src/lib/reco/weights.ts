/**
 * Per-source weight config for the "Pour toi" scoring model — the single
 * client-safe home for defaults, URL (de)serialization, and UI metadata.
 *
 * Lives here (not in `@/lib/recommendations`, which is server-only via `fs`)
 * so the sidebar, the URL-state hook, and the API route all share ONE encode
 * / decode and ONE set of defaults. `recommendations.ts` imports the defaults
 * from here too.
 */

import type { RecoSource, SourceWeights } from '@/models/anime';
import type { MetaField } from '@/lib/reco/scoring';

/**
 * Default weights for `score = Σ weight · normalizedSourceValue`. MAL `crowd`
 * anchors the feed; `anilistCrowd` is the second crowd source (a distinct
 * community — correlated, so weighted below MAL). Metadata sources gently
 * re-rank; `rejection`/`popularity` are negative (they push a candidate down).
 *
 * IMPORTANT — metadata weights are NOT on a common scale. `fieldMatch` divides
 * the matched IDF weight by the candidate's value COUNT, so high-cardinality
 * fields yield structurally smaller values. Measured over the live corpus, a
 * typical match is ~0.40 for BOTH `genre` and `anilistTags`, but only ~0.05 for
 * `anilistStaff` (diluted by ~13 credits). So `anilistStaff` needs a ~1.0 weight
 * just to contribute on par with `genre` at 0.2 — that's why its default and
 * slider range sit an order of magnitude higher, not a typo.
 *
 * `nsfw` ships at 0 — with 2 values (~91% "white") it barely discriminates, so
 * it's available-but-off. The three AniList sources need a "Sync AniList" run to be populated (see the
 * Connections page); on an unsynced install they simply score 0 (no penalty).
 */
export const DEFAULT_WEIGHTS: SourceWeights = {
  crowd: 1.0,
  anilistCrowd: 0.7,
  // Off: MAL's list is close to a fresh draw every night (2026-12-28: 11 of the
  // 57 suggestions in the feed were in the previous night's list), and its #1
  // gets the full weight. At 0.35 that alone put Kanon first instead of 38th.
  // Suggested titles still enter the candidate pool.
  suggestions: 0,
  genre: 0.2,
  studio: 0.15,
  nsfw: 0.0,
  rating: 0.05,
  anilistTags: 0.3,
  anilistStaff: 1.0,
  // A stated preference, not a measured weight: the backtest cannot judge it
  // (favourites are chosen BECAUSE of shows already loved — see favPeople.ts),
  // so it ships off and the owner turns it up.
  favPeople: 0,
  // The crowd's VERDICT, as opposed to `crowd`'s adjacency — see `meanScale`.
  // Ships at 0 like every source whose weight has not been argued from a
  // measurement; turn it up on the sidebar.
  communityScore: 0,
  // The start date as a percentile of the pool. A stated preference, not a
  // measured weight (the owner's scores do not depend on the era — 67% of 8+
  // on 2010-14, 60% on 2023+), so it ships off; the « Récent » preset turns it up.
  recency: 0,
  rejection: -0.35,
  popularity: -0.15,
};

/**
 * Base weights for an ANCHORED ranking — "Plus comme ça" and the "/mix" page.
 * `suggestions` is a user-global source with no per-anchor meaning, so it is
 * off; everything else holds for any candidate.
 *
 * It lives here rather than in `reco/anchored.ts` for the reason the whole
 * module does: the "/mix" URL state and its sliders are client-side and need
 * the same base the server ranks with, and `anchored.ts` is `fs`-bound.
 */
export const ANCHORED_WEIGHTS: SourceWeights = { ...DEFAULT_WEIGHTS, suggestions: 0 };

/**
 * How a box's grow ranker (`rankBoxCandidates`) is weighted, and it is NOT the
 * feed's weighting — measured.
 *
 * The feed's `ANCHORED_WEIGHTS` were the obvious starting point and produced a
 * visibly worse list than the raw tag math the feature was designed on. Probed
 * on the live store with the `exotic-adventure` fixture, the top 12 came back
 * as *Black Bullet*, *Freezing*, *Shield Hero S3* and *Sayonara Lara* — every
 * one of them a Kinema Citrus title, pulled in because Made in Abyss is a
 * Kinema Citrus title. Two compounding causes:
 *
 *  - **`studio` is a near-binary field.** `fieldMatch` divides by the
 *    candidate's value count, and a title has ONE studio, so a studio hit
 *    scores ~1.0 where a tag hit scores ~0.4. At the feed's 0.15 it therefore
 *    outweighed the entire tag profile.
 *  - **`studio` and `anilistStaff` are the same evidence counted twice** — the
 *    same studio means largely the same credited crew, so a studio match drags
 *    its staff match along with it.
 *
 * That is fine for the FEED, where "more from a studio you like" is a real
 * recommendation. It is wrong for a box, which asks "is this the same KIND of
 * thing", and a production house is not a kind of thing. So tags carry the box,
 * genre supports it coarsely, and studio/staff are advisors rather than voters.
 *
 * ⚠️ These weights are box-local on purpose. Do not "unify" them with
 * `ANCHORED_WEIGHTS` — those are backtested against held-out favourites by
 * `scripts/backtest-reco.js`, this set answers a different question and the
 * harness cannot score it (see the module header on `scripts/probe-box.js`).
 *
 * Lives here rather than in the `fs`-bound `boxes.ts` for `ANCHORED_WEIGHTS`'
 * reason: a reco profile overrides it, and the profile page has to show what an
 * untouched slider resolves to.
 */
export const BOX_WEIGHTS: Record<MetaField, number> = {
  genre: 0.25,
  studio: 0.05,
  nsfw: 0,
  rating: 0,
  anilistTags: 1.0,
  anilistStaff: 0.35,
};

/**
 * The sources worth a slider on an anchored surface — the complement of the
 * `ANCHORED_WEIGHTS` zero. Offering it would be a knob attached to nothing
 * (same argument as `CATALOG_CONTRIBUTORS` on the precedence editor).
 */
export const ANCHORED_SOURCES: RecoSource[] = (Object.keys(ANCHORED_WEIGHTS) as RecoSource[])
  .filter(src => src !== 'suggestions');

/**
 * Diversity re-rank (MMR) slider bound. `λ = 0` reproduces the pure affinity
 * ordering (backward-compatible default); higher λ trades affinity for variety
 * across the ranked list. Client-safe so the URL hook and the sidebar slider
 * share the same ceiling. Consumed server-side by `computeFeed`'s MMR pass.
 */
export const DIVERSITY_MAX = 1;
export const DIVERSITY_STEP = 0.05;

/** UI metadata for each weightable source: label, hint, and slider bounds. */
export interface SourceMeta {
  source: RecoSource;
  label: string;
  hint: string;
  min: number;
  max: number;
  step: number;
}

/** Display order + bounds for the weights sidebar. */
export const SOURCE_META: SourceMeta[] = [
  { source: 'crowd', label: 'Recommandations MAL', hint: 'Fans de tes séries les mieux notées', min: 0, max: 2, step: 0.05 },
  { source: 'anilistCrowd', label: 'Recommandations AniList', hint: 'La communauté AniList des fans de tes séries les mieux notées — nécessite une sync', min: 0, max: 2, step: 0.05 },
  { source: 'suggestions', label: 'Suggestions MAL', hint: 'Le flux de suggestions perso de MAL', min: 0, max: 1, step: 0.05 },
  { source: 'genre', label: 'Genres', hint: 'Affinité de genres (pondérée par rareté)', min: 0, max: 1, step: 0.05 },
  { source: 'studio', label: 'Studios', hint: 'Affinité de studios (pondérée par rareté)', min: 0, max: 1, step: 0.05 },
  { source: 'rating', label: 'Classification', hint: 'Âge conseillé (PG, R…), pondéré par rareté', min: 0, max: 1, step: 0.05 },
  { source: 'nsfw', label: 'NSFW', hint: 'Signal faible (2 valeurs) — off par défaut', min: 0, max: 1, step: 0.05 },
  { source: 'anilistTags', label: 'Tags AniList', hint: 'Affinité de tags fins (pondérée par rareté) — nécessite une sync', min: 0, max: 1, step: 0.05 },
  { source: 'anilistStaff', label: 'Staff AniList', hint: 'Affinité de créateurs : réalisateur, chara-design, musique… — échelle plus large (dilué par ~15 crédits ; nécessite une sync)', min: 0, max: 3, step: 0.1 },
  { source: 'favPeople', label: 'Personnes favorites', hint: 'Un de tes seiyuu ou membres du staff favoris y est crédité', min: 0, max: 2, step: 0.05 },
  { source: 'communityScore', label: 'Note communautaire', hint: 'Le verdict de la foule : la note moyenne MAL, en percentile du pool — pas son adjacence', min: 0, max: 1, step: 0.05 },
  { source: 'recency', label: 'Récence', hint: 'Date de sortie, en percentile du pool — plus récent = plus haut', min: 0, max: 1, step: 0.05 },
  { source: 'rejection', label: 'Rejet', hint: 'Pénalise ce qui ressemble à tes abandons / notes basses', min: -1, max: 0, step: 0.05 },
  { source: 'popularity', label: 'Popularité', hint: 'Négatif = feed plus niche', min: -1, max: 1, step: 0.05 },
];

const ALL_SOURCES = SOURCE_META.map(m => m.source);

/**
 * Decode the packed `w` param (`crowd:1,genre:.3,popularity:-.2`) into a sparse
 * override map. Only well-formed, known, finite entries are kept.
 */
export function parseSourceWeights(packed: string | null | undefined): Partial<SourceWeights> {
  const out: Partial<SourceWeights> = {};
  if (!packed) return out;
  for (const part of packed.split(',')) {
    const [rawKey, rawVal] = part.split(':');
    const key = rawKey?.trim() as RecoSource;
    if (!ALL_SOURCES.includes(key)) continue;
    const val = parseFloat(rawVal);
    if (Number.isFinite(val)) out[key] = val;
  }
  return out;
}

/**
 * Encode weights back to the packed `w` param, emitting only values that differ
 * from `base`. Anchored surfaces pass `ANCHORED_WEIGHTS` so their URL stays as
 * clean as the feed's — with the feed's base they would always emit the two
 * zeroed sources.
 */
export function encodeSourceWeights(weights: SourceWeights, base: SourceWeights = DEFAULT_WEIGHTS): string {
  return ALL_SOURCES
    .filter(src => weights[src] !== base[src])
    .map(src => `${src}:${weights[src]}`)
    .join(',');
}

/** Merge sparse overrides onto a base (the feed's defaults unless told otherwise). */
export function resolveWeights(overrides: Partial<SourceWeights>, base: SourceWeights = DEFAULT_WEIGHTS): SourceWeights {
  return { ...base, ...overrides };
}

/** A named, one-click starting point for the weights sliders — not a replacement for manual tuning. */
export interface WeightPreset {
  key: string;
  label: string;
  hint: string;
  weights: Partial<SourceWeights>;
}

/**
 * `weights` are sparse — `resolveWeights` merges them onto `DEFAULT_WEIGHTS`,
 * so a preset only needs to state the sources it moves off the default.
 */
export const RECO_WEIGHT_PRESETS: WeightPreset[] = [
  {
    key: 'sur',
    label: 'Sûr',
    hint: 'Consensus des deux communautés (MAL + AniList) ; ignore les profils de goût fins',
    // Explicit zeros are required: the metadata sources now default non-zero, so
    // a "pure crowd" preset must override them or it silently inherits them.
    weights: {
      crowd: 1.4, anilistCrowd: 1.0,
      genre: 0, studio: 0, anilistTags: 0, anilistStaff: 0, rating: 0,
      popularity: 0,
    },
  },
  {
    key: 'decouverte',
    label: 'Découverte',
    hint: 'Priorise tes goûts fins (tags, staff, genres) et le niche, quitte à t’éloigner du consensus',
    weights: {
      crowd: 0.5, anilistCrowd: 0.4,
      genre: 0.4, studio: 0.4, anilistTags: 0.6, anilistStaff: 1.3,
      popularity: -0.5,
    },
  },
  {
    key: 'createurs',
    label: 'Créateurs',
    hint: 'Plus des réalisateurs, compositeurs et studios que tu aimes (signal staff AniList)',
    weights: {
      crowd: 0.6, anilistCrowd: 0.5,
      anilistStaff: 2.0, studio: 0.4, anilistTags: 0.5, genre: 0.15,
      popularity: -0.2,
    },
  },
  {
    key: 'recent',
    label: 'Récent',
    hint: 'Penche vers les sorties récentes sans couper les classiques ; combine avec « Compenser l’ancienneté »',
    // `recency` is a percentile, so 0.5 moves a title from the pool's oldest to
    // its newest by half a top crowd match — enough to reorder, not to let a
    // weak new title jump a strong one. `communityScore` keeps the new titles
    // it lifts the well-regarded ones.
    weights: {
      recency: 0.5, communityScore: 0.2,
    },
  },
  {
    key: 'defaut',
    label: 'Défaut',
    hint: 'Revient à la pondération de base',
    weights: {},
  },
];
