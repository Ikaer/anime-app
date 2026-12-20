/**
 * Builds the MCP server and registers the tool set.
 *
 * A fresh server is built **per request** by `api/anime/mcp.ts` (stateless
 * transport), which costs nothing: the expensive state is the store's
 * mtime-keyed parse cache and row cache, which are module-level and survive.
 *
 * Every tool carries `readOnlyHint: true` EXCEPT `create_box` / `edit_box`, the
 * deliberate carve-out documented in the header of `tools.ts` — the annotation
 * is what tells a client which is which, so it has to stay honest per tool.
 *
 * ⚠️ A tool description is part of the contract, not decoration: both wrong
 * claims in docs/audits/recommend-algo-notes.md came from what this surface
 * SHOWED, not from the reader. The box descriptions therefore state outright
 * where the ranker is unreliable, rather than leaving a model to infer it from a
 * confident-looking ordering.
 *
 * Server-only (its handlers read and, for boxes, write the store).
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import {
  getAnime, listAnime, listGenres, myStats, recommend, searchAnime, similarTo, tierList,
  listBoxes, boxCandidates, getBoxDetail, createBoxTool, editBox,
  listGroups, createGroupTool, editGroup, MCP_SORT_KEYS,
  listProfiles, createProfileTool, editProfileTool, setBoxProfileTool,
  listPlaylists, createPlaylistTool, editPlaylistTool, deletePlaylistTool,
} from '@/lib/mcp/tools';
import { MAX_PLAYLIST_ENTRIES, MAX_REASON_LENGTH } from '@/lib/domain/playlists';
import { STATS_DIMENSIONS, type StatsDimension } from '@/lib/domain/stats';
import { getTitleLanguage } from '@/lib/config/settings';

/** Default / ceiling on list results — the constraint is the model's context. */
const DEFAULT_SEARCH_LIMIT = 10;
const MAX_SEARCH_LIMIT = 50;
const MAX_LIST_LIMIT = 100;

/**
 * Effective watch statuses. `not_defined` is a real value here, not a gap: it is
 * how you ask for catalog titles the owner has never touched.
 */
const STATUSES = ['watching', 'completed', 'on_hold', 'dropped', 'plan_to_watch', 'not_defined'] as const;

/**
 * The store's whole `catalog.mediaType` vocabulary (MAL's `media_type` strings),
 * measured on the live store 2026-12-20, minus `unknown` (68 titles). Wider than
 * the sidebar's `MEDIA_TYPES` on purpose: a model must be able to name
 * `tv_special`, which is a DIFFERENT value from `special` (799 vs 1,744 titles)
 * and matches only when listed. An enum rather than free text so the choice is
 * offered, not guessed — a guessed "film" or "TV" would match nothing, silently.
 */
const MEDIA_TYPES = ['tv', 'movie', 'ona', 'ova', 'special', 'tv_special', 'music', 'pv', 'cm'] as const;

const mediaTypesParam = () => z.array(z.enum(MEDIA_TYPES)).optional()
  .describe('Any listed type matches. "tv" TV series, "movie" film, "ona" web series, "ova" direct-to-video, ' +
    '"special" and "tv_special" (two distinct values — list both for every special), "music" music video, ' +
    '"pv" promo video, "cm" commercial. Omit for every type.');

/** `"YYYY-season"`, the `/` list's and the MCP's one season key. */
const seasonsParam = (extra: string) => z.array(z.string().regex(/^\d{4}-(winter|spring|summer|fall)$/)).optional()
  .describe('Premiere seasons as "YYYY-season" (winter|spring|summer|fall), e.g. ["2027-winter"]. Any listed ' +
    'season matches. A title belongs to the season it STARTED airing in, so a two-cour show is not in its ' +
    'second cour\'s season.' + extra);

/**
 * Shared by `box_candidates` and `get_box`: a box's reco profile re-weights the
 * ranking, and the craft families it turns on are a RETRIEVAL knob on a small
 * box (docs/recoProfiles/DESIGN.md §2) — "more by these people", not a learned
 * axis. Said here because a model would otherwise read a `staffDirector` hit as
 * evidence the box is about direction.
 */
const BOX_PROFILE_NOTE =
  'When the box has a reco profile attached, `profile` names it and the ranking is weighted ' +
  'by it: `matched` may then carry staff craft families (staffDirector, staffWriting, ' +
  'staffCharaDesign, staffAnimation, staffArt, staffMusic, staffSound, staffOriginal) whose ' +
  'values are people\'s names. Such a hit means "more work by a person credited in that craft ' +
  'on this box" — the owner\'s chosen weighting, not evidence of what the box is about. ' +
  'Profiles are listed by list_profiles and changed with create_profile / edit_profile / ' +
  'set_box_profile, on the owner\'s request only.';

/** MCP wants tool output as text content; compact JSON, indentation is tokens. */
function json(value: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(value) }] };
}

export function buildServer(): McpServer {
  // Read once per request (a fresh server is built per request — see the file
  // doc comment) and closed over by every handler below, rather than each
  // handler reading the setting itself.
  const titleLang = getTitleLanguage();

  const server = new McpServer(
    { name: 'anime-tracker', version: '1.0.0' },
    {
      instructions:
        'A personal anime tracker: a local catalog (~25k titles ' +
        'merged from MyAnimeList, AniList and SIMKL) plus the owner\'s own watch ' +
        'statuses and scores. Titles are keyed by a canonical id like "a_1234" — ' +
        'always get one from search_anime before calling another tool. `status` and ' +
        '`score` fields are the OWNER\'s personal state (score is 1-10); `mean` is the ' +
        'community average. `subTier` (e.g. 8.5, 10.8) is the owner\'s hand sort INSIDE a ' +
        'score on their tier board: a higher decimal sits higher among titles of the same ' +
        'score. It is a rank, never a score — 8.9 is still an 8, below every 9. It appears ' +
        'only on titles whose score the owner has split into rungs; there, a title showing ' +
        'the bare value (subTier 8) sits on the bottom rung, while a title with no subTier ' +
        'has a score that is not split at all. It cannot rate, update, hide or sync anything — the owner\'s ' +
        'scores and statuses are read-only here, deliberately: they are the ground truth ' +
        'every ranking in this app is measured against. The ONE writable thing is BOXES ' +
        '(list_boxes / get_box / box_candidates / create_box / edit_box, plus list_groups / '  +
        'create_group / edit_group): hand-drawn taste axes over ' +
        'titles the owner has watched, like "made me cry" or "watch it for the animation". ' +
        'Helping name and fill those is what this server is open for. RECO PROFILES are ' +
        'writable too (list_profiles / create_profile / edit_profile / set_box_profile): ' +
        'weightings that re-rank only the boxes they are attached to; change them only when ' +
        'the owner asks. PLAYLISTS are Claude\'s own (list_playlists / create_playlist / ' +
        'edit_playlist / delete_playlist): short curated watch lists shown on the app\'s ' +
        '/playlists page, which Claude may create, rewrite and delete freely. Apart from ' +
        'playlists, nothing can be deleted through this server.',
    }
  );

  server.registerTool(
    'search_anime',
    {
      title: 'Search anime',
      description:
        'Search the catalog by anime title, studio name or staff name. Returns matching ' +
        'titles with the owner\'s personal status and score, plus any studio/staff credits ' +
        'whose name matches. Use this to resolve a title to its canonical id.',
      inputSchema: {
        query: z.string().min(2).describe('Title, studio or staff name. At least 2 characters.'),
        limit: z.number().int().min(1).max(MAX_SEARCH_LIMIT).optional()
          .describe(`Max anime results (default ${DEFAULT_SEARCH_LIMIT}, max ${MAX_SEARCH_LIMIT}).`),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ query, limit }) => json(searchAnime(query, limit ?? DEFAULT_SEARCH_LIMIT, titleLang))
  );

  server.registerTool(
    'get_anime',
    {
      title: 'Get anime details',
      description:
        'Full details for one title by canonical id: synopsis, genres split by axis, ' +
        'AniList tags, key staff (director/composer/character design tier first), related ' +
        'entries in the same franchise, community ranking, and the owner\'s personal status ' +
        'and score. Get the id from search_anime.',
      inputSchema: {
        id: z.string().describe('Canonical id, e.g. "a_1234".'),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ id }) => {
      const result = getAnime(id, titleLang);
      if (!result.found) return { ...json({ error: result.error }), isError: true };
      return json(result.anime);
    }
  );

  server.registerTool(
    'list_anime',
    {
      title: 'List / rank anime',
      description:
        "The owner's list and the wider catalog, filtered, sorted and paged. This is how " +
        'you answer questions about the list as a whole — favourites, what they dropped, ' +
        'the backlog, the best unseen titles of a year — rather than looking titles up one ' +
        'by one. Favourites: statuses ["completed"], sortBy "my_score", sortDir "desc" — ' +
        'which orders each split score by `subTier`, so the top of the 10s comes first. ' +
        'Unwatched catalog: statuses ["not_defined"]. Results are paged: check `total` and ' +
        '`hasMore`, and page on with `offset` rather than assuming you saw everything. ' +
        'A SEASON BY THE OWNER\'S TASTE: seasons ["2027-winter"], sortBy "affinity" (add mediaTypes ["tv"] ' +
        'for series only). This is the app\'s « Recommandé » mark, the same ranking as its main list: a ' +
        'metadata-only score (genres, AniList tags, key staff, studio, favourite people, minus resemblance ' +
        'to what the owner dropped), so it works before a title airs, unlike recommend. Each judged card ' +
        'carries `affinity.percentile` — the share of the whole unseen catalog it outranks, so a weak ' +
        'season can top out at 80 — plus `mark` ("strong" = ★ top 3%, "notable" = ☆ top 10%) and `why` ' +
        'when badged. Not judged, and sorted last: titles already watched or watching (plan_to_watch IS ' +
        'judged), titles with no AniList metadata yet, sequels of a show the owner has not seen, and ' +
        'titles they hid or ignored. `affinityCoverage` says how many were judged; say so when it is ' +
        'low. Before and in the first weeks of a season the score runs on thin metadata (AniList tags ' +
        'arrive as a show airs), so treat it as a first read, not a verdict. `anticipation` (MAL members ' +
        'ranked within the season, only while there is no community mean) is hype, NOT taste, and is ' +
        'never part of the affinity score.',
      inputSchema: {
        statuses: z.array(z.enum(STATUSES)).optional()
          .describe("Effective watch status. Omit for every title in the catalog."),
        minMyScore: z.number().min(1).max(10).optional()
          .describe("Lower bound on the OWNER'S OWN score (1-10). Not the community score."),
        maxMyScore: z.number().min(1).max(10).optional().describe("Upper bound on the owner's own score."),
        minMean: z.number().min(0).max(10).optional()
          .describe('Lower bound on the COMMUNITY mean (1-10). Not the owner\'s score.'),
        maxMean: z.number().min(0).max(10).optional().describe('Upper bound on the community mean.'),
        minYear: z.number().int().optional().describe('Earliest release year, inclusive.'),
        maxYear: z.number().int().optional().describe('Latest release year, inclusive.'),
        seasons: seasonsParam(''),
        genres: z.array(z.string()).optional()
          .describe('Genre/theme/demographic names, ALL of which must be present. Get exact names from list_genres.'),
        mediaTypes: mediaTypesParam(),
        search: z.string().optional().describe('Substring match on the title, combined with the other filters.'),
        ratedOnly: z.boolean().optional().describe('Only titles the owner has scored.'),
        unratedOnly: z.boolean().optional().describe('Only titles the owner has NOT scored.'),
        includeHidden: z.boolean().optional().describe('Include titles the owner hid. Default false.'),
        sortBy: z.enum(MCP_SORT_KEYS).optional()
          .describe('Default "my_score". "mean" is the community score; "my_score" is the owner\'s, ordered by `subTier` ' +
            'inside a split score; "affinity" is the « Recommandé » score, unjudged titles last in either direction.'),
        sortDir: z.enum(['asc', 'desc']).optional().describe('Default "desc".'),
        limit: z.number().int().min(1).max(MAX_LIST_LIMIT).optional()
          .describe(`Page size (default 20, max ${MAX_LIST_LIMIT}).`),
        offset: z.number().int().min(0).optional().describe('Page offset, for paging through `total`.'),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (params) => json(listAnime(params, titleLang))
  );

  server.registerTool(
    'my_stats',
    {
      title: "What the owner's list is made of",
      description:
        "Repartition of the owner's WATCHED list by studio, seiyuu, technical staff, producer, " +
        'AniList tag or genre — each ranked by how many of their titles it appears on. Use this ' +
        'for "what do I watch a lot of", "favourite studio", "which voice actor keeps showing up". ' +
        'Counts are distinct anime, and multi-valued dimensions sum past 100% (a title has many ' +
        'genres). Scope is the statused list only, never the whole catalog. Narrow with ' +
        'minMyScore/maxMyScore to ask what the owner LOVES rather than what they merely watch a ' +
        'lot of: over the whole list, a ranking tracks how much of a genre exists as much as how ' +
        'much they like it, and the two answers often disagree.',
      inputSchema: {
        dimensions: z.array(z.enum(STATS_DIMENSIONS as [StatsDimension, ...StatsDimension[]])).optional()
          .describe('Which repartitions to return. Omit for all six.'),
        statuses: z.array(z.enum(STATUSES)).optional()
          .describe('Restrict to these watch statuses. Omit for every statused title. "not_defined" yields nothing here.'),
        minMyScore: z.number().min(1).max(10).optional()
          .describe("Lower bound on the OWNER'S OWN score (1-10), inclusive. Not the community mean. " +
            'Setting either bound also excludes titles they never scored.'),
        maxMyScore: z.number().min(1).max(10).optional()
          .describe("Upper bound on the owner's own score, inclusive."),
        limit: z.number().int().min(1).max(50).optional().describe('Rows per dimension (default 15, max 50).'),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (params) => json(myStats(params))
  );

  server.registerTool(
    'recommend',
    {
      title: 'Recommend what to watch next',
      description:
        'The "Pour toi" feed: UNSEEN titles ranked by affinity to the owner\'s taste, each with ' +
        'the seeds it came from and why it scored. Use this for "what should I watch next". ' +
        'It re-ranks a cached candidate set and never refreshes it, so check `lastRefresh` and ' +
        'any `note` before trusting an empty or thin answer. For titles similar to ONE specific ' +
        'anime, use similar_to instead. ' +
        'READING THE SCORE — `affinityScore` is an additive weighted sum over sources that push ' +
        'both ways, and `why` lists them with a signed `contribution`. Negative entries are ' +
        'real model output, not noise: `rejection` scores how much a candidate resembles what ' +
        'the owner DROPPED or scored <= 5 (a taste profile over genres, studios and lead staff, ' +
        'netted against their likes), and `popularity` pushes well-known titles down. ' +
        '`becauseOf` lists only the liked seeds whose crowd recommendations point at the title, ' +
        'so it is positive by construction — do not read it as the full explanation, and do not ' +
        'conclude from it that the dropped or low-scored titles are unused signal. `why` is ' +
        'trimmed per sign, so a penalty is never crowded out by a larger positive. ' +
        'SEED CONCENTRATION — `seedInfluence` tallies, ' +
        'across the RETURNED items (`seedInfluenceWindow` is the denominator), which of the ' +
        'titles the owner rated highly the ranking leans on: ' +
        '`leads` counts candidates a seed is the STRONGEST backer of, which is what the owner ' +
        'experiences as "this one title keeps deciding my feed". One seed leading a large share ' +
        'is worth saying out loud. The owner can silence a seed in the app (« ne plus partir de ' +
        'ce titre », on the feed card or the « Sources » sidebar section); already-silenced ones ' +
        'come back in `mutedSeeds`. This tool cannot mute or unmute — suggest, do not act.',
      inputSchema: {
        limit: z.number().int().min(1).max(50).optional().describe('How many to return (default 15, max 50).'),
        nicheMode: z.boolean().optional()
          .describe('Favour lesser-known titles over popular ones. Default false.'),
        crowdAge: z.boolean().optional()
          .describe('Divide crowd backers by how long a title has had to collect them, so recent titles are not ' +
            'outranked merely for being young (crowd edges pile up over years). Default false.'),
        threshold: z.number().min(1).max(10).optional()
          .describe('Minimum owner score for a completed title to seed the feed. Defaults to the stored setting.'),
        diversity: z.number().min(0).optional()
          .describe('0 (default) keeps the pure affinity order; higher spreads genres/studios apart.'),
        mediaTypes: mediaTypesParam(),
        genres: z.array(z.string()).optional().describe('ALL must be present. Exact names from list_genres.'),
        minMean: z.number().min(0).max(10).optional().describe('Lower bound on the COMMUNITY mean.'),
        maxMean: z.number().min(0).max(10).optional().describe('Upper bound on the community mean.'),
        minYear: z.number().int().optional().describe('Earliest release year, inclusive.'),
        maxYear: z.number().int().optional().describe('Latest release year, inclusive.'),
        search: z.string().optional().describe('Substring match on the title.'),
        lang: z.enum(['fr', 'en']).optional()
          .describe('Language of the `why` explanations. Default "fr".'),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (params) => json(recommend(params, titleLang))
  );

  server.registerTool(
    'similar_to',
    {
      title: 'Find anime similar to one title',
      description:
        'Titles resembling ONE specific anime, from its crowd recommendations on MAL and ' +
        "AniList, re-ranked against the owner's taste. Use this for \"something like X\"; use " +
        'recommend for "what should I watch next" in general. Titles the owner has already ' +
        'seen are included and flagged `seen` rather than dropped. This call queries MAL and ' +
        'AniList live, so it is slower than the other tools and worth calling once per title.',
      inputSchema: {
        id: z.string().describe('Canonical id of the anime to find lookalikes for, e.g. "a_1234".'),
        limit: z.number().int().min(1).max(50).optional().describe('How many to return (default 15, max 50).'),
        lang: z.enum(['fr', 'en']).optional().describe('Language of the `why` explanations. Default "fr".'),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ id, limit, lang }) => {
      const result = await similarTo(id, limit, lang, titleLang);
      if (!result.ok) return { ...json({ error: result.error }), isError: true };
      return json({ items: result.items, sources: result.sources, ...(result.note ? { note: result.note } : {}) });
    }
  );

  server.registerTool(
    'tier_list',
    {
      title: 'Tier board and the gap vs the community',
      description:
        "The owner's tier board as data, and how their scores compare to the community. " +
        'Default axis "gap" buckets titles by (owner score − provider\'s rounded mean), so ' +
        'sortDir "desc" surfaces where they rate FAR ABOVE the crowd and "asc" where they rate ' +
        'below; sortBy "abs_gap" gives the biggest disagreements either way. `gapSummary` says ' +
        'whether they are a generous or harsh rater overall. Scope is watching/completed/on_hold/' +
        'dropped — plan_to_watch is excluded, since an unwatched title has no score. ' +
        'The owner sorts titles by hand INSIDE a score: each entry carries `subTier` where ' +
        'that score is split, and on axis "me" a split row of `distribution` lists its ' +
        '`rungs` top first. For "my tier list" use axis "me", sortBy "my_score". ' +
        'IMPORTANT — the filters do not all reach the same fields. statuses/genres/mediaTypes/' +
        'minYear/maxYear/seasons select the board itself, so `distribution`, `gapSummary`, `total` and ' +
        '`items` all describe that same narrowed set. minGap/maxGap instead narrow ONLY `total` ' +
        'and `items`: `distribution` and `gapSummary` still describe the whole board, because ' +
        'the shape answers "what does their board look like" while the gap bounds answer "show ' +
        'me the disagreements". Paging never affects `distribution` either. So when a gap bound ' +
        'is set, do not read `gapSummary.comparable` as the size of the filtered result — that ' +
        'is `total`.',
      inputSchema: {
        axis: z.enum(['gap', 'me', 'mal', 'anilist']).optional()
          .describe('What the rows mean: "gap" (default) the difference, "me" the owner\'s score, "mal"/"anilist" that provider\'s mean.'),
        vs: z.enum(['mal', 'anilist']).optional()
          .describe('Which community mean the gap compares against. Default "mal".'),
        statuses: z.array(z.enum(['watching', 'completed', 'on_hold', 'dropped'])).optional()
          .describe('Restrict the board. Omit for all four.'),
        minGap: z.number().int().optional()
          .describe('Only titles at least this far ABOVE the provider. Use e.g. 3 for "much higher than MAL". Narrows `items`/`total` only, NOT `distribution`/`gapSummary`.'),
        maxGap: z.number().int().optional()
          .describe('Only titles at most this gap. Use e.g. -3 for "much lower than MAL". Narrows `items`/`total` only, NOT `distribution`/`gapSummary`.'),
        genres: z.array(z.string()).optional().describe('ALL must be present. Exact names from list_genres.'),
        mediaTypes: mediaTypesParam(),
        minYear: z.number().int().optional().describe('Earliest release year, inclusive.'),
        maxYear: z.number().int().optional().describe('Latest release year, inclusive.'),
        seasons: seasonsParam(' Selects the board, so `distribution`/`gapSummary` describe the season. ' +
          'For "my tier list of a season" use axis "me". For the UNSEEN titles of a season ranked by taste, ' +
          'use list_anime with sortBy "affinity".'),
        search: z.string().optional().describe('Substring match on the title.'),
        sortBy: z.enum(['gap', 'abs_gap', 'my_score', 'mean', 'title']).optional()
          .describe('Default "gap" (signed). "abs_gap" ranks by disagreement size regardless of direction. "my_score" orders by `subTier` inside a split score.'),
        sortDir: z.enum(['asc', 'desc']).optional().describe('Default "desc".'),
        limit: z.number().int().min(1).max(MAX_LIST_LIMIT).optional()
          .describe(`Page size for \`items\` (default 25, max ${MAX_LIST_LIMIT}). \`distribution\` ignores this.`),
        offset: z.number().int().min(0).optional().describe('Page offset for `items`.'),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (params) => json(tierList(params, titleLang))
  );

  server.registerTool(
    'list_genres',
    {
      title: 'List genre vocabulary',
      description:
        'Every genre, theme and demographic name present in the catalog, with how many titles ' +
        'carry each. Call this before filtering by genre in list_anime — the names must match ' +
        'exactly, and the theme list is open-ended, so guessing returns nothing.',
      inputSchema: {},
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => json(listGenres())
  );

  // --- Boxes: the writable carve-out (see the header of `mcp/tools.ts`) -----

  server.registerTool(
    'list_boxes',
    {
      title: 'List taste boxes',
      description:
        'The owner\'s « boîtes » — hand-drawn taste axes over titles they have WATCHED, each ' +
        'a name plus a set of members (e.g. "anime qui m\'ont chialer", "concept bizarre"). A ' +
        'box records what no catalog field encodes — tone, register, why a show landed — ' +
        'which is exactly why the owner writes them by hand. Members come back best-scored ' +
        'first. Start here to learn what a box currently MEANS before proposing anything for it. ' +
        '`description`, when present, is the owner stating that meaning in their own words — ' +
        'read it as the box\'s definition and prefer it over what the members merely suggest. ' +
        'When it is ABSENT the members are the only definition there is, so say what you infer ' +
        'the axis to be before proposing for it.',
      inputSchema: {},
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => json(listBoxes(titleLang))
  );

  server.registerTool(
    'box_candidates',
    {
      title: 'Ranked candidates for a box',
      description:
        'What the app\'s own metadata ranker proposes for a box, from the owner\'s watched ' +
        'list, with the tag/genre/studio/staff values that earned each one. Read those values ' +
        'before trusting the order: on a CONTENT axis the ranking is strong and your job is to ' +
        'filter it, but on a form or tone axis it drifts badly — measured, eight deliberately ' +
        'weird titles shared only the tag `Philosophy` and one staff credit, and the ranking ' +
        'wandered off to Death Note and Monster. When the matched values look thin or ' +
        'off-topic, say so and reason from list_anime instead of ranking down this list. ' +
        '`franchise` is what accepting a group would add, so you can state the blast radius. ' +
        BOX_PROFILE_NOTE,
      inputSchema: {
        boxId: z.string().describe('Box id from list_boxes.'),
        limit: z.number().int().min(1).max(100).optional().describe('Max candidates (default 30).'),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ boxId, limit }) => {
      const result = boxCandidates(boxId, limit ?? 30, titleLang);
      if (!result.found) return { ...json({ error: result.error }), isError: true };
      return json(result);
    }
  );

  server.registerTool(
    'get_box',
    {
      title: 'One box in full, with candidates',
      description:
        'Everything needed to propose for one box, in a single call: what it holds as UNITS, ' +
        'what the owner has set aside, what the box is made of, which franchises it is ' +
        'probably over-counting, and the ranker\'s proposals. Start here, not at ' +
        'box_candidates. Four fields decide whether a proposal is any good: ' +
        '(1) `units` is the box\'s real size — `box.count` counts filed ENTRIES, and seven ' +
        'cours of one show are seven of those and one unit, so reasoning off the count ' +
        'over-weights whatever the owner filed most granularly. ' +
        '(2) `excluded` is what they already refused — never propose one of those again. ' +
        '(3) `composition` says whether this is a CONTENT axis (values shared by most units: ' +
        'the ranking below is strong, filter it) or a FORM or tone axis (little shared: no ' +
        'catalog field encodes form, the ranking drifts to whatever is merely adjacent, and ' +
        'your own reading of tone is worth more than the ordering — say so rather than ' +
        'presenting it as fact). ' +
        '(4) `suggestedGroups` are franchises with several entries filed and no regroupement ' +
        'collapsing them, i.e. exactly what is inflating the count; propose one with ' +
        'create_group and make it count with edit_box\'s `declare`. ' +
        BOX_PROFILE_NOTE,
      inputSchema: {
        boxId: z.string().describe('Box id from list_boxes.'),
        candidates: z
          .number()
          .int()
          .min(0)
          .max(100)
          .optional()
          .describe('How many ranked proposals to include; 0 returns the contents alone. Default 20.'),
      },
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ boxId, candidates }) => {
      const result = getBoxDetail(boxId, candidates ?? 20, titleLang);
      if (!result.found) return { ...json({ error: result.error }), isError: true };
      return json(result);
    }
  );

  // --- « Mes regroupements »: global units the owner draws by hand ----------
  server.registerTool(
    'list_groups',
    {
      title: 'List regroupements',
      description:
        'The owner\'s own statements that several titles are ONE thing — usually a show ' +
        'filed as several cours or seasons. A regroupement is GLOBAL and reusable; a box ' +
        'then declares which ones apply to it, and only a declared one changes that box\'s ' +
        'ranking. `declaredBy` names every box a membership edit would move, which is the ' +
        'blast radius to state before changing one.',
      inputSchema: {},
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async () => json(listGroups(titleLang))
  );

  server.registerTool(
    'create_group',
    {
      title: 'Create a regroupement',
      description:
        'Declare that several titles are one thing. Safe and additive: a new group changes ' +
        'NO ranking until a box declares it with edit_box\'s `declare` — creating and ' +
        'declaring are deliberately two steps, because a grouping made for one box is not ' +
        'automatically right in another (a broad Gundam group is one show in a mecha box and ' +
        'four unrelated series in a box about direction). ' +
        'Name it the way the owner would say it, and get the members from get_box\'s ' +
        '`suggestedGroups` where possible — those are the franchises actually inflating a ' +
        'box. Ids that do not resolve come back in `rejected`, so CHECK that field.',
      inputSchema: {
        name: z.string().min(1).describe('What the owner would call this show.'),
        members: z.array(z.string()).min(1).describe('Canonical ids that are one thing.'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ name, members }) => json(createGroupTool(name, members, titleLang))
  );

  server.registerTool(
    'edit_group',
    {
      title: 'Edit a regroupement',
      description:
        'Add or remove members, or rename. Incremental, never a replacement, so a stale ' +
        'list_groups snapshot cannot wipe anything; unresolved ids come back in `rejected`. ' +
        'IMPORTANT: a regroupement is GLOBAL, so editing its members re-ranks EVERY box that ' +
        'declares it, not only the one you are working on. The result\'s `declaredBy` names ' +
        'them — report what else moved rather than leaving it to be discovered. If the change ' +
        'is only right for one box, undeclare it there instead, or make a second group. ' +
        'There is no delete: dropping a grouping throws away labeling that exists in exactly ' +
        'one place, so the owner does that in the app.',
      inputSchema: {
        groupId: z.string().describe('Group id from list_groups.'),
        add: z.array(z.string()).optional().describe('Canonical ids to add.'),
        remove: z.array(z.string()).optional().describe('Canonical ids to take out.'),
        name: z.string().min(1).optional().describe('New name.'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ groupId, add, remove, name }) => {
      const result = editGroup(groupId, { add, remove, name }, titleLang);
      if (!result.found) return { ...json({ error: result.error }), isError: true };
      return json(result);
    }
  );

  server.registerTool(
    'create_box',
    {
      title: 'Create a taste box',
      description:
        'Create a new empty box, then fill it with edit_box. The name is the owner\'s own ' +
        'vocabulary rather than a tidy category — keep their phrasing when they give you one. ' +
        'Set `description` whenever the owner has said what the axis means: it is what they ' +
        'will read months later to remember where the line was drawn, and what a later ' +
        'proposal gets checked against. Returns the box including its generated id.',
      inputSchema: {
        name: z.string().min(1).describe('Box name, in the owner\'s own words.'),
        emoji: z.string().max(4).optional().describe('Optional icon; defaults to 📦.'),
        description: z.string().optional().describe(
          'What the axis means and where it stops, in the owner\'s own words — a sentence or two. ' +
          'Do not invent one they have not expressed.'
        ),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ name, emoji, description }) => json(createBoxTool(name, emoji, description, titleLang))
  );

  server.registerTool(
    'edit_box',
    {
      title: 'Edit a taste box',
      description:
        'Add or remove members, rename, re-describe, or change the icon. Members are ' +
        'canonical ids — get them from box_candidates, list_anime or search_anime. ' +
        'Ids that do not resolve come ' +
        'back in `rejected` instead of failing the call, so CHECK that field rather than ' +
        'assuming every id landed. Adding is incremental, never a replacement, so a stale ' +
        'list_boxes snapshot cannot wipe anything. Only add a title the owner has actually ' +
        'watched and that you can justify against what the box means: a box is their ' +
        'judgement, and a wrong member quietly skews the recommendations built from it. ' +
        'Writing `description` REPLACES the owner\'s own words with yours, so only do it when ' +
        'they asked for it or dictated the wording; an empty string erases it. ' +
        'There is no delete — boxes are removed in the app. ' +
        '`exclude` records a refusal, which is a different act from `remove`: removing just ' +
        'unfiles, while excluding also stops the title being proposed again. Use it when the ' +
        'owner says no to a suggestion. `declare` makes a regroupement count in this box — ' +
        'that is how you fix a box whose count is inflated by one show filed as many cours.',
      inputSchema: {
        boxId: z.string().describe('Box id from list_boxes.'),
        add: z.array(z.string()).optional().describe('Canonical ids to file into the box.'),
        remove: z.array(z.string()).optional().describe('Canonical ids to take out.'),
        exclude: z.array(z.string()).optional().describe(
          'Canonical ids to set aside — « non, pas cet axe ». Box-local: it is not a hide, ' +
          'not a thumbs-down and not a seed mute, and says nothing about any other surface. ' +
          'It also REMOVES the title from the box, and stops the ranker proposing it again.'
        ),
        unexclude: z.array(z.string()).optional().describe(
          'Undo a set-aside. It does NOT file the title back in — that is a separate `add`.'
        ),
        declare: z.array(z.string()).optional().describe(
          'Regroupement ids (from list_groups) whose collapse should apply HERE, so their ' +
          'members count as one instead of several. Declaring files nothing.'
        ),
        undeclare: z.array(z.string()).optional().describe('Stop applying a regroupement here.'),
        name: z.string().min(1).optional().describe('New name.'),
        emoji: z.string().max(4).optional().describe('New icon.'),
        description: z.string().optional().describe(
          'New statement of what the axis means; an empty string clears it. Overwrites what ' +
          'the owner wrote — only on their request.'
        ),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ boxId, add, remove, exclude, unexclude, declare, undeclare, name, emoji, description }) => {
      const result = editBox(
        boxId,
        { add, remove, exclude, unexclude, declare, undeclare, name, emoji, description },
        titleLang
      );
      if (!result.found) return { ...json({ error: result.error }), isError: true };
      return json(result);
    }
  );

  // --- Reco profiles: create, edit, attach — never delete ------------------
  const weightMap = z.record(z.string(), z.number());

  server.registerTool(
    'list_profiles',
    {
      title: 'List reco profiles',
      description:
        'The owner\'s reco profiles: named weightings a box can point at to re-weight ITS ' +
        'rankings (the box\'s recos tab and get_box / box_candidates) — and nothing else; no ' +
        'profile touches « Pour toi », the « Recommandé » mark or any score. `weights` is ' +
        'SPARSE: an absent field inherits the ranker\'s own default. `usedBy` names the boxes ' +
        'each one re-ranks. `fields` is the vocabulary a profile can hold, with each field\'s ' +
        'bounds and its default on the recos tab — read it before setting a weight, so you know ' +
        'the scale you are moving. Staff craft families (staffDirector, staffMusic…) retrieve ' +
        '"more by the people credited in that craft on this box": on a small box that is more ' +
        'of the same people, not an axis learned.',
      inputSchema: {},
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async () => json(listProfiles())
  );

  server.registerTool(
    'create_profile',
    {
      title: 'Create a reco profile',
      description:
        'Create a named weighting. Only on the owner\'s explicit request — a profile is their ' +
        'tuning, so do not create one to support an answer you are about to give. It is ' +
        'attached to nothing, so it re-ranks nothing until set_box_profile. Set only the ' +
        'fields that matter (sparse): every field left out keeps inheriting the default, which ' +
        'is what you want. Known pitfalls, measured: `popularity` near -1 rewards obscurity so ' +
        'hard it outweighs every match (a 63-member OVA wins); setting both crowd sources to 0 ' +
        'lets the whole catalog in, specials included, with nothing vouching for quality — keep ' +
        '`communityScore` up when you do; several staff families at once dilute each other. ' +
        'Unknown fields come back in `rejected` and out-of-bounds values in `clamped`, so CHECK ' +
        'both.',
      inputSchema: {
        name: z.string().min(1).describe('Profile name, in the owner\'s words.'),
        weights: weightMap.optional().describe('Field -> weight, only the fields to change. See list_profiles `fields`.'),
        emoji: z.string().max(4).optional().describe('Optional icon.'),
        description: z.string().optional().describe('What the weighting is for, in the owner\'s words. Do not invent one.'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ name, weights, emoji, description }) => json(createProfileTool(name, weights, emoji, description))
  );

  server.registerTool(
    'edit_profile',
    {
      title: 'Edit a reco profile',
      description:
        'Change a profile\'s weights, name, icon or description. Only on the owner\'s explicit ' +
        'request. Incremental: `set` writes the given fields, `reset` deletes fields so they ' +
        'inherit the default again — never write a default value to mean "reset", it freezes ' +
        'one ranker\'s default into the profile. IMPORTANT: a profile is shared, so an edit ' +
        're-ranks EVERY box in `usedBy`, not only the one you are working on — say which ones ' +
        'moved. The result carries `before` (the weights you replaced) and `preview`: the top ' +
        'of a box\'s recos tab with the new weights, each title placed against `Défaut` ' +
        '(`new`, `up N`, `down N`, `same`). Report the preview rather than claiming the change ' +
        'worked; if many rows are `new` and obscure, the weighting is probably too strong. ' +
        'Unknown fields come back in `rejected`, out-of-bounds values in `clamped`. There is ' +
        'no delete — the owner does that in the app.',
      inputSchema: {
        profileId: z.string().describe('Profile id from list_profiles.'),
        set: weightMap.optional().describe('Field -> weight to write.'),
        reset: z.array(z.string()).optional().describe('Fields to remove, so they inherit the default.'),
        name: z.string().min(1).optional().describe('New name.'),
        emoji: z.string().max(4).optional().describe('New icon.'),
        description: z.string().optional().describe('New description; an empty string clears it. Overwrites the owner\'s words — only on request.'),
        previewBoxId: z.string().optional().describe('Box to preview on; defaults to the first box in `usedBy`.'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async ({ profileId, set, reset, name, emoji, description, previewBoxId }) => {
      const result = await editProfileTool(profileId, { set, reset, name, emoji, description, previewBoxId }, titleLang);
      if (!result.found) return { ...json({ error: result.error }), isError: true };
      return json(result);
    }
  );

  server.registerTool(
    'set_box_profile',
    {
      title: 'Attach a reco profile to a box',
      description:
        'Point a box at a profile, or pass `profileId: null` to detach it. Only on the owner\'s ' +
        'explicit request. It re-weights that box\'s recos tab and its candidates, and nothing ' +
        'else. With a profile attached, the recos tab also lets the CATALOG into its pool ' +
        '(not only the crowd\'s neighbours), so a profile with weak crowd weights changes the ' +
        'list a lot. `previous` is what was attached before, so the change can be undone; ' +
        '`preview` is the recos tab\'s new top against `Défaut` — report it.',
      inputSchema: {
        boxId: z.string().describe('Box id from list_boxes.'),
        profileId: z.string().nullable().describe('Profile id from list_profiles, or null to detach.'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async ({ boxId, profileId }) => {
      const result = await setBoxProfileTool(boxId, profileId, titleLang);
      if (!result.found) return { ...json({ error: result.error }), isError: true };
      return json(result);
    }
  );

  // --- Curated playlists: Claude's own, the owner only reads them ----------
  const entrySchema = z.object({
    animeId: z.string().describe('Canonical id from search_anime / recommend / get_box.'),
    reason: z.string().max(MAX_REASON_LENGTH).optional()
      .describe('Why THIS title is in THIS playlist, one or two sentences in French, specific to the title.'),
  });
  const entriesSchema = z.array(entrySchema).min(1).max(MAX_PLAYLIST_ENTRIES);
  const PLAYLIST_GUIDE =
    'A playlist is a short, COHERENT watch list (1-' + MAX_PLAYLIST_ENTRIES + ' titles, in the order ' +
    'to watch them) built around one idea: a mood, a theme, a box, a studio, a creator, a ' +
    'season, a format. It is not a dump of the top of `recommend`. Prefer titles the owner has ' +
    'not seen (status absent or plan_to_watch); a rewatch is fine when the reason says why. ' +
    'Write the title, description and reasons in French. Every id must resolve: a bad list is ' +
    'rejected whole, with every problem listed in `errors`, never silently trimmed.';

  server.registerTool(
    'list_playlists',
    {
      title: 'List curated playlists',
      description:
        'Every playlist already on /playlists, newest first, each entry with the owner\'s current ' +
        'status and score. Read this before proposing a new one: do not repeat a theme or reuse ' +
        'the same titles, and notice entries the owner has since started or finished. ' +
        '`creditedAt` on an entry, and the `credited` list (which outlives deleted playlists), ' +
        'are the owner saying « Grâce aux playlists »: a playlist is why they watched that title. ' +
        'It is your only real feedback — learn which kinds of list get watched, and how they were ' +
        'scored. Only the owner sets it; an entry merely started is not a credit.',
      inputSchema: {},
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async () => json(listPlaylists(titleLang))
  );

  server.registerTool(
    'create_playlist',
    {
      title: 'Create a curated playlist',
      description: PLAYLIST_GUIDE + ' Returns the playlist with its generated id.',
      inputSchema: {
        title: z.string().min(1).describe('Short, evocative title, in French.'),
        description: z.string().optional().describe('What ties the list together and when to watch it, a few sentences.'),
        emoji: z.string().max(8).optional().describe('One emoji shown beside the title.'),
        image: z.string().optional().describe(
          'Header image: an http(s) image URL, or a canonical id whose banner art is used (usually one of the entries).'
        ),
        entries: entriesSchema.describe('The titles, in watch order.'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (input) => {
      const result = createPlaylistTool(input, titleLang);
      if (!result.ok) return { ...json({ errors: result.errors }), isError: true };
      return json(result);
    }
  );

  server.registerTool(
    'edit_playlist',
    {
      title: 'Edit a curated playlist',
      description:
        'Change a playlist. Fields left out are kept; `null` (or an empty string) clears description, ' +
        'emoji or image. `entries`, when given, REPLACES the whole ordered list — send every entry ' +
        'you want to keep, with its reason. ' + PLAYLIST_GUIDE + ' Returns `before` and the new state.',
      inputSchema: {
        playlistId: z.string().describe('Playlist id from list_playlists.'),
        title: z.string().min(1).optional(),
        description: z.string().nullable().optional(),
        emoji: z.string().max(8).nullable().optional(),
        image: z.string().nullable().optional(),
        entries: entriesSchema.optional().describe('The full new list, in watch order.'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ playlistId, ...patch }) => {
      const result = editPlaylistTool(playlistId, patch, titleLang);
      if (!result.ok) return { ...json({ errors: result.errors }), isError: true };
      return json(result);
    }
  );

  server.registerTool(
    'delete_playlist',
    {
      title: 'Delete a curated playlist',
      description:
        'Remove a playlist from /playlists — for one that went stale (the owner watched most of it) ' +
        'or that a better one replaces. Returns what was deleted.',
      inputSchema: {
        playlistId: z.string().describe('Playlist id from list_playlists.'),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ playlistId }) => {
      const result = deletePlaylistTool(playlistId, titleLang);
      if (!result.ok) return { ...json({ errors: result.errors }), isError: true };
      return json(result);
    }
  );

  return server;
}
