# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
npm run dev          # Start dev server + CSS type watcher (concurrently)
npm run build        # prebuild (CSS types, lint, tests), then next build
npm run lint         # ESLint CLI (`eslint .`) — `next lint` was removed in Next 16
npm test             # node:test over tests/**/*.test.ts (also runs in prebuild)
npm run css:types    # Regenerate CSS Module typings (run after any .module.css change)
npm run data:copy    # Pull the live NAS store into the local DATA_PATH (office machine)
npm run data:copy-salon   # Same pull, salon machine
npm run screenshots  # Playwright capture into docs/screenshots
```

**The test suite pins ⚠️ invariants, and nothing else.** `npm test` is `node:test` over `tests/**/*.test.ts`, run through `scripts/lib/ts-loader.js` — the same loader the measurement scripts use, so there is no second TypeScript pipeline to configure and no test framework in `package.json`. It is wired into `prebuild`, so a broken invariant fails `npm run build` exactly the way the eslint `files` blocks fail it for a client-safety or MCP-write violation. That is what the suite is FOR: this file carries a great deal of ⚠️ "do NOT undo this", and a prose warning is enforced by whoever reads it while a test is enforced by the build. ⚠️ **`node --test` exits 0 when its glob matches nothing**, so `pretest` runs [scripts/check-suite-discovered.js](scripts/check-suite-discovered.js), which fails the build when `tests/` is absent or empty — without it, renaming the folder or switching to a `.spec.ts` convention would leave `prebuild` green while enforcing nothing, which is the same silent failure one level up.

**It is not a coverage effort, and the exclusions are deliberate.** No component tests, no E2E, no mocked providers, and above all **no snapshots of feed or ranking output** — the ranking is meant to change, so a snapshot would turn every tuning run red. The bugs this project actually has (the aliased-`Media` null bomb, `scoreRaw` over `score`, SIMKL's contaminated foreign keys, the cron secret) are live-provider and config failures that no unit test reaches; those are still verified by `npm run build` plus a live check against a real store pulled with `data:copy*`. A ranking change is still justified by `scripts/backtest-reco.js`, which **measures rather than asserts** — do NOT convert it into pass/fail, it has no ground truth to assert against.

**A test earns its place by pinning something that fails SILENTLY.** [tests/domain/genreAxis.test.ts](tests/domain/genreAxis.test.ts) is the model: skip the alias before the whitelist check and `Suspense` is misfiled as a theme on 1,000+ titles, with no crash, no build error and nothing visibly wrong on screen. A test that merely restates what the types already guarantee is noise. Tests needing a store on disk are a harder, separate thing — `DATA_PATH` is a module-init const in `jsonStore.ts` and `readJsonFile`'s parse cache is module-level, so a fixture must be written through `writeJsonFile` (which evicts) and `DATA_PATH` set before the module is imported. The suite stays on pure functions until that is worth solving. **A function in an `fs` module that takes its data as arguments is still pure** — importing the module reads nothing (perf logging only runs under `NEXT_RUNTIME`; `DATA_PATH` is resolved, not opened). [tests/reco/profileRanking.test.ts](tests/reco/profileRanking.test.ts) runs the real `rankBoxCandidates` that way, handing it fixture rows and `groups: []`, and points `DATA_PATH` at a missing folder before a dynamic `import()` so a future edit that makes it read the store sees an empty one rather than the owner's.

**What is covered today**, so a ⚠️ below can be traced to the test holding it: `genreAxis` (the alias before the whitelist), `staffRole` (the three qualifier rules, and each of the two trims the lookup depends on), `url/animeParams` (the encode/decode round-trip, driven off a `AnimeFiltersState`-typed sample so a new filter is a compile error there), `url/narrowingParams` (the narrowing codec every page outside `/` shares — URL round-trip, API encode → server parse, a page default riding on absence yet still sent to the API, garbage numbers decoding to `null` rather than `NaN`), `providers/discrepancy` (the progress exception and the asymmetric presence rule), `providers/simklOAuth` (the authorize URL asking for `media:write` with `%20`, PKCE S256, a refresh answer never dropping the refresh token, an expired V2 access token still a working session, a V1 token flagged for reconnection), `reco/scoring` (`popularityScale` spanning [0,1], `fieldMatch`'s divide-by-value-count, the discriminative netting, and an UNWATCHED title feeding neither taste profile — the floor that keeps « Ignorer » a pure subtraction), `reco/staffFields` (the reco-profile craft families: every boundary docs/recoProfiles/DESIGN.md §3 rejected, dub credits out, one person once per family, `denomFor` routing a family to `PROFILE_DENOM` and a metadata field to `MATCH_DENOM_FLOOR`, the family-scoped IDF, and a per-episode credit counting by its SHARE of the title on both the profile and the candidate side), `reco/profileWeights` (`anilistStaff` forced to 0 whenever a family is on — even when set explicitly — each ranker overriding only its own base's keys, sparse-by-intent sanitizing, presets stating their zero, `mintProfileId` never re-minting a dead id a box still names, and `resolveProfileOver`'s base < profile < URL order with the zeroing holding AFTER the URL), `reco/profileRanking` (a box's profile reaching the rankers: families built only when non-zero, scored through `denomFor` never plain `fieldMatch`, an explain line naming the credit that puts the person IN the family, `scoreWithBreakdown` explaining every term it sums, and the real `rankBoxCandidates` on fixture rows — lifting a shared director, listing the family in `matched`, zeroing `anilistStaff`), `reco/profilePreview` (the preview pool IS the « Recommandé » mark's population, an « Ignorer » reaches it with the same row array — so it must not be memoized on it — the unseen pool still skips members and écartés, the §8 diagnostic counting recurrence across UNITS, and every static route under `api/anime/profiles/` being a reserved profile id), `reco/profileBaseline` (the profile page's "against Défaut" framing: a re-faced franchise group found again rather than counted `nouveau`, and "tunes nothing" decided on the pool's RESOLVED weights, not the stored keys), `reco/affinity` (the scoreable-only threshold population, the eligibility set, the denominator floor, anticipation's within-season cohort, and `sortByAffinity` — shared by `/` and the MCP — sorting unjudged rows last both ways without reordering its input), `reco/markHistory` (`first` written once, `ep3` only off a day-precise date and only inside its window, pre-air read at the date's own precision), `reco/recoCredit` (the credited-but-never-started bucket, `plan_to_watch` counting as not started, a scored ABANDONMENT staying out of the satisfaction comparison, and the control holding every other scored completion — four ways to make the feed look better than it is, all silent), `mcp/tools`' `projectWhy` (the per-sign trim), `domain/franchiseOrder` (the undated-entry sentinel, naming after the earliest AIRED member, and what "watch next" steps over), `domain/boxUnits` (only DECLARED groups collapse, every unit sums to one vote, a duplicate id is one node — asserted on the WEIGHT, since the count alone cannot see it — and the source pane keeps a partially-filed show's card while a lone title stays a chip), `domain/slug`'s `mintGroupId` (a dead group id a box still declares is never re-minted — `mintProfileId`'s rule for regroupements), `domain/boxWrites` (excluding also unfiles; declaring never files; « Créer et ajouter » skips écartés and unwatched titles), `domain/boxComposition` (every tally counts UNITS, not entries), `reco/favPeople` (a favourite counts once per title at their best weight, the noisy-OR never letting bit parts overtake a lead, the cast slice unioned in by person, AniList-then-MAL resolution, a staff favourite counting ONLY in its starred family and by its coverage of the title, the list filter lead-only, and a person starrable only for families they hold credits in), `reco/favPeopleCrossings` (no crowd voice counted, one row per franchise, the earliest-aired non-sequel face over a stronger entry, people and rank unioned over the franchise, leads before people), `domain/characterFavorites` (the favourite-character join: the cast slice winning over the stored copy so a refill reaches the registry, the stored copy surviving a title that LEFT the slice, an unresolvable title left undefined rather than invented, and each favourite from a shared title keeping its own identity), `domain/leanRow`'s `sortLeanRows` (unrated last in BOTH score directions, undated last in `feed`, ties keep the input order), `domain/franchiseSpread` (only real scores make a spread, two sub-tier rungs of one score included, judged over the visible entries, the whole franchise returned), `domain/subTiers` (a stale decimal falling back to the bare score, renumbering keeping order, an empty placeholder rung reserving no value, the equal-slice spacing (`.0/.5`, `.0/.3/.7`) never reaching the next score, and the MCP's reader showing a split score's bottom rung while a stale value splits nothing), `domain/airing` + `domain/watchLog` + `domain/watchQueue` (a refreshed window replacing the slots it covers, an airing show with no schedule reading `null` never 0, a show on a break counting up to its announced next episode, an episode past a known count — or past the next scheduled one on an airing show, or past the premiere of a title with nothing out — rejected rather than clamped, progress never going down, only a FINISHED show completing, a duplicate report being one viewing, and a premiere decided off the schedule's episode 1), `domain/resumePrompts` (a report asking about a dropped title rather than resuming it — `on_hold` and `plan_to_watch` still resuming — the newest viewing naming the question, the answer deciding the status only, a « Non » on an older episode writing nothing, and a title no longer dropped never asked about), `domain/animeMapping` (a split cour picked by offset and renumbered, a tie at one offset being null, the other database tried only for a show the first does not know), `domain/streamMapping` (an offset below the cour is null not clamped, candidates watching-first and an unaired one last, a re-reported held viewing held once, the proposed offset off the season's first episode), `domain/activityFeed` (a SIMKL date a logged viewing covers shown once, one the log does not cover kept), `domain/episodeStrip` (ticked under the progress or logged, unticking lowering the progress only when it covered the episode, « Tout marquer » completing a finished show only — and at air date logging only the episodes shown unwatched, never a stand-in or future date — removing one episode's rows keeping the rest), `domain/filmReleases` (a cinema date never putting a film in the queue, any country's digital or disc release doing it, a platform already there at the first check not being news, the title AND date match of the TMDB search), `domain/airDates` (AniList's slot over the catalog, the weekly run only when the end date checks out, the broadcast time read as JST, a month-precise date dating nothing), and the two i18n files above. **Every one of them was verified by breaking the thing it guards** — if you add a test here, do that too: a test that has never failed has proved nothing.

**Pick the `data:copy*` variant by destination, not by guessing.** The two scripts are identical apart from the target — office is `E:\Workspace\local\AnimeTracker\data`, salon is `D:\Workspaces\local\AnimeTracker\data`. Whichever of the two already exists is the machine you're on. Run it before measuring anything against real store data; both mirror with `/PURGE`, which the layout guard depends on (a half-migrated store makes the first read throw).

`scripts/` also holds one-shot store migrations (`migrate-canonical`, `migrate-layout`, `migrate-mal-personal`, `migrate-registry` — the last exposed as `npm run registry:migrate`). The thrown message names the script to run.

**`scripts/lib/ts-loader.js` lets a plain `node scripts/*.js` import the app's own TypeScript**, so a measurement script exercises the REAL engine instead of a JS re-implementation that would drift from it. It registers a `module.registerHooks()` pair — ⚠️ **which is why this repo needs node >= 22.15** (`engines` declares it, and `.github/workflows/ci.yml` pins the runner to 22): on node 20 the loader dies with `registerHooks is not a function`, and since `prebuild` runs the test suite through it, that takes the whole build down. The CI runner was on 20 and green until the suite was wired in, because nothing in a build had ever loaded this file. The pair is: one resolving the `@/` alias and the omitted extensions `moduleResolution: bundler` allows, one running each file through `ts.transpileModule`. ⚠️ The transpile is not decoration — node's built-in type stripping cannot tell a type from a value, so `feed.ts`'s opening `import { AnimeRecord, … } from '@/models/anime'` (all interfaces, imported as values) would fail to link; TS elides exactly the imports never used in a value position. It also hands back bare `.json` imports as modules, since `src/locales/*.json` is imported without the attribute node's ESM loader demands.

**`node scripts/backtest-reco.js --cutoff YYYY-MM-DD` is how a ranking change gets justified** — see "Measuring a ranking change" below. Its sibling `node scripts/probe-affinity.js --season YYYY-season` does the same job for the main list's « Recommandé » mark, `node scripts/probe-marks.js` reads what the mark ACTUALLY said before air (see "Mark history" below), and `node scripts/probe-reco-credit.js` reads what the feed actually DELIVERED (see « Vu grâce à la reco » below); all four MEASURE rather than assert, and none is a test.

## Project posture — a single-user hobby app

One person's anime tracker, running on their own NAS, for themselves. No other users, no SLA, no migration window, no support burden. That changes which trade-offs are correct: **pick the design you'd want if the store were empty, then pay whatever one-time cost gets you there.**

**"That would require re-syncing / re-crawling / rewriting the store" is a line in the plan, not a reason to pick the other option.** Specifically, these are cheap and must never block a better design:

- **Reprocessing data** — re-parsing, re-keying or rewriting any slice, the ~40 MB catalog included.
- **Reshaping the store** — new file, new folder, renamed field, different key. Write the one-shot script in `scripts/`, run it, move on. Don't design a compat shim, a version field or a dual-read path for a store with exactly one copy in the world. The MAL catalog/personal split (H1) is the precedent: a migration paid to get a better shape.
- **Long sweeps** — the cast sweep is ~20 minutes, the bulk crawl longer. They're resumable and fire-and-forget; nobody is waiting on them.
- **Dropping anything a provider can re-supply** — catalog, tags, staff, cast, relations, banners, recos. Delete-and-repull is a legitimate fix.
- **Breaking old URLs, removing unused features, deleting dead paths** — there is one user, and they can be told.

**The costs that are real**, and the only ones worth designing around:

- **Durable user data** — `personal/local.json`, `user/hidden.json`, `user/reco_ignored.json`, `user/rating_intent.json`, `user/reco_credit.json` (a statement about the owner's own behaviour, unrepeatable), `user/boxes.json`, `history/affinity_marks.json` (a past observation, unrepeatable), and any score/status that lives only here. Not refetchable; resolve-before-mint in the registry exists for exactly this. `npm run data:copy*` before anything destructive, and **ask before an operation that can lose it** (spending CPU time needs no permission).
- **Someone else's API** — AniList's ~30 req/min, SIMKL's 20s write lock + 1 req/s, MAL's limits. Wall-clock time is free; hammering a free public API is not.
- **Hot-path latency** — work paid on *every* row build, request or page load. Several notes below are justified by cost (the cast slice off the seven-slice join, the parse/row caches, the MAL personal/catalog split). Those are this category, not migration cost — don't generalize them into a rule against restructuring, and don't read this section as licensing their removal.

**This changes the cost calculus, not the facts.** Live-verified provider behaviour and every "do NOT undo this" note below (the aliased-`Media` null bomb, `scoreRaw` over `score`, AniList's supplied-but-null filter, the `prebuild` lint/test wiring, the pinned holdbacks) stay absolute. Hobby ≠ sloppy either: still run `npm run css:types` after a `.module.css` edit, still build before declaring done, and never leave the store half-migrated — the layout guard turns that into a hard throw on the first read.

## Architecture

**Anime Tracker** — a MyAnimeList integration app. Next.js 14 (Pages Router), TypeScript, deployed via Docker on the NUC (Portainer Git stack, `http://nuc:12350`). Single page at `/` optimized for TV browser at 4K (dark theme only, 300% zoom).

### State management: URL is the single source of truth

All filter and display state lives in the URL query string. The `useAnimeUrlState` hook in [src/hooks/useAnimeUrlState.ts](src/hooks/useAnimeUrlState.ts) parses the URL into `filters` and `display` objects, and exposes updaters that call `router.push`. `applyPreset` replaces filter state while preserving persistent UI keys (layout, imageSize, etc.). Empty URLs are redirected to a default preset.

URL encoding/decoding and the preset logic (`VIEW_PRESETS`) live in [src/lib/url/animeParams.ts](src/lib/url/animeParams.ts).

`minScore`/`maxScore` filter MAL's `mean` score, NOT the user's personal score (`my_list_status.score`).

Adding a new filter dimension touches ~6 spots: `AnimeFiltersState` + `DEFAULT_FILTERS` + `PARAM_KEYS` + encode/decode in `url/animeParams.ts`, the `filters` memo in `useAnimeUrlState.ts`, request-param building in `index.tsx`, the handler in `api/anime/animes/index.ts`, and the `AnimeListResponse.filters` echo type.

### Data storage: JSON files, no database

All data is stored as JSON files under `DATA_PATH` (env var, defaults to `/app/data`), **organized into role folders** rather than filename prefixes (docs/DATA-LAYOUT.md — `mal_auth.json` became `auth/mal.json`, `animes_mal.json` became `catalog/mal.json`, and so on). The role is the folder; the basename is the provider, so the same basename under `catalog/` and `personal/` is the point, not a collision. Every anime slice file below is keyed by the **canonical id** (`a_<n>`, minted/resolved by the registry — see "Canonical-id store" below); the registry is the identity spine every other file hangs off:

Two files sit at the root, for reasons: `settings.json` (tier-1 config, read before the store exists — filing it under a data folder would invert the dependency) and `registry.json` (the spine the roles hang off; it belongs to no role).

**`personal/` holds exactly one file per `ProvenanceSource`** — the same set personal precedence ranges over, `personalWriters` registers, and `buildProviderStates` iterates. That is the folder's whole point: a missing file is a visible bug rather than something to remember, and adding a provider is "add a file, add a `ProvenanceSource`" with no third place to update.
- `registry.json` — the identity spine: `Record<canonicalId, SourceIds>` (the crosswalk of provider ids — `mal`/`anilist`/`simkl`/…). Every write path resolves-before-mint against this file (`resolveCanonicalId(s)` in [store/registry.ts](src/lib/store/registry.ts)), so a rebuild never reattaches durable user data to the wrong title.
- `catalog/mal.json` — raw MAL API data (`MALAnime`), keyed by canonical id. **Pure catalog** since the H1 split — it no longer carries `my_list_status` (see below).
- `personal/mal.json` — MAL personal-list entries (`MALPersonalEntry`), keyed by canonical id. Split out of the MAL catalog slice (docs/DECISIONS.md, H1) so MAL is a personal slice like the other three, and a rating write no longer rewrites the 39 MB catalog. Filled by split-on-ingest (`upsertAnime` strips the inline `my_list_status` off every MAL fetch and routes it here) and by the personal-list sync.
- `user/hidden.json` — array of hidden **canonical ids**
- `personal/simkl.json` — SIMKL personal entries (`SimklPersonalEntry`), keyed by canonical id
- `catalog/anilist.json` — AniList catalog metadata (tags + staff + banner + catalog fields) keyed by canonical id (see "AniList tags + staff integration"). The code calls it `anilistMeta`.
- `personal/anilist.json` — AniList personal-list entries (`AniListPersonalEntry`) imported from the **OAuth'd viewer's own list**, keyed by canonical id (see "AniList OAuth" below). An entry here always belongs to a connected account — there is no anonymous import path.
- `catalog/anilist_cast.json` — characters + Japanese seiyuu (`AniListCastEntry`), keyed by canonical id. **NOT joined in `getAnimeForDisplay()`** — read only by the detail page, filled lazily per title (see "Cast" below).
- `catalog/anilist_seiyuu.json` — one seiyuu's ANIME credits as AniList reports them (`AniListSeiyuuEntry`), **keyed by AniList staff id — the one slice here not keyed by canonical id**, because a filmography belongs to a person rather than a title. Also off the row join, also filled lazily, one person at a time (see "Seiyuu filmography" below).
- `personal/local.json` — **in-app** personal state (`LocalPersonalEntry`: status/score/progress + `updated_at`), keyed by canonical id (see "Local personal-data provider").
- `auth/mal.json` — MAL OAuth token + user data (its peers: `auth/simkl.json`, `auth/anilist.json`, and the three transient `auth/oauth_state_*.json` CSRF files)
- `sync/mal_seasons.json` — set of historical seasons already crawled (keyed as `"YYYY-season"`) — the seasonal-crawl checkpoint, sitting next to `sync/simkl_checkpoint.json` (all-items watermark + `lastRatedAt`), `sync/anilist_import.json` and `sync/anilist_years.json` (AniList's back-catalog checkpoint, `{ syncedYears: number[] }` — a year is never re-crawled, so re-running the window means deleting the file).
- `sync/cron_health.json` — the cron watermark: last scheduled arrival, last scheduled run, last MANUAL run (recorded but never counted), last rejection. Feeds the `/connections` freshness indicator; see "Scheduled sync". Rebuildable in the sense that a deleted file simply reports `unknown` until the next tick.
- `user/reco_credit.json` — « Vu grâce à la reco »: `{ canonicalId: { at } }`, the owner crediting the engine for a title (see the section below). ⚠️ Durable user data; it is EVALUATION data and never a ranking input
- `user/reco_ignored.json` — « Ignorer »: a bare `string[]` of canonical ids no recommendation surface proposes again (see the "Pour toi" section). It replaced the 👍/👎 thumbs' `user/reco_feedback.json`; `node scripts/migrate-reco-ignored.js` folds an old file's BOTH sides into it (each thumb already hard-excluded its title) and deletes it
- `user/rating_intent.json` — why a completed title is deliberately unscored, `{ canonicalId: 'rewatch' | 'no_opinion' }` (see "Rating intent" below)
- `user/watch_log.json` — the episode log, `{ canonicalId: { episode, at, source }[] }`, one row per episode actually watched (see "Watch queue" below). ⚠️ Durable user data — a past viewing, like `affinity_marks.json`
- `user/stream_mappings.json` — the owner's confirmations of which title a Crunchyroll/ADN season is, `{ "site:series:season": { canonicalId, offset, … } }` (see "Browser extension" below). ⚠️ Durable user data
- `user/stream_pending.json` — the extension's episodes held until their season is confirmed on `/stream-mappings`. ⚠️ Durable user data: viewings logged nowhere else yet
- `user/resume_prompts.json` — « Tu l'as repris ? »: dropped titles a reporter saw an episode of, `{ canonicalId: { episodes, at, source } }`, waiting for the owner's answer on `/to-watch` (see "Watch queue" below). Not durable in `boxes.json`'s sense — a lost prompt leaves the title `dropped`, and the viewing is in the log
- `cache/anime_mapping.json` — Fribb's anime-lists reduced to tvdb/tmdb season + offset → AniList/MAL, the Plex webhook's lookup. Rebuildable, refetched weekly
- `catalog/tmdb_films.json` — when the planned FILMS can be watched at home (`FilmReleaseEntry`, keyed by canonical id), from TMDB. Rebuildable, off the row join (see "Watch queue" below)
- `catalog/anilist_airing.json` — per-episode air times (`AiringEntry`, keyed by canonical id) for the titles on the list where a new episode is news. Rebuildable, off the row join (see "Watch queue" below)
- `user/sub_tiers.json` — the owner's hand sort INSIDE a score on `/tier`, `{ canonicalId: 8.5 }` (see "Sub-tiers" in the tier section). ⚠️ Durable user data like `boxes.json`; never pushed to a provider
- `user/boxes.json` — « Mes boîtes »: hand-drawn taste axes, a bare `Box[]` whose `members` are canonical ids, plus the optional `excluded` (« écartés ») and `groups` (which regroupements collapse HERE) — see the "/boxes" section
- `user/groups.json` — « Mes regroupements »: a bare `UserGroup[]`, the owner's own statements that several titles are ONE thing. Global definitions; a box declares which of them apply to it. ⚠️ Durable user data like `boxes.json` — no provider can re-supply it
- `user/reco_profiles.json` — reco profiles: a bare `RecoProfile[]`, hand-tuned weightings a box points at through `Box.profileId` (docs/recoProfiles/; PLAN.md records what each phase decided and measured; edited on `/profiles`, see below). Store `reco/profiles.ts`, shape and resolver the client-safe `reco/profileWeights.ts`. ⚠️ Durable user data like `boxes.json`. A deleted profile leaves the box's `profileId` in place, inert; `mintProfileId` reserves every id a box still names, so a re-created profile of the same name can never silently re-bind it
- `user/person_favorites.json` — favourite people, `{ id, name, kinds, addedAt }[]` keyed by **AniList staff id**, `kinds` = `seiyuu` and/or staff craft families (see "Favourite people" below). ⚠️ Durable user data like `boxes.json`
- `user/character_favorites.json` — favourite characters, keyed by **AniList character id**, each carrying the character's identity and the title it was starred from (see "Favourite characters" below). ⚠️ Durable user data like `boxes.json`. A REGISTRY, not a signal: nothing ranks on it
- `curated/playlists.json` — Claude-curated watch lists, a bare `Playlist[]` (see "/playlists" below). `curated/` is its own role: a MODEL's proposals, not the owner's statements, so losing it loses suggestions and the MCP may delete them
- `user/playlist_credit.json` — « Grâce aux playlists », `{ canonicalId: { at, playlists } }`: the owner crediting a curated playlist for a title, the curator's only feedback. ⚠️ Durable user data like `reco_credit.json`
- `history/affinity_marks.json` — what the « Recommandé » mark said per title before air and at J+21 (`MarkHistory`, keyed by canonical id), written by the cron. ⚠️ Derived but **durable**: nothing can re-supply a past observation — see "Mark history" below
- `cache/recommendations.json` — cached recommendations feed data (the one **rebuildable** file: `cache/` says so) (crowd/AniList seeds + hydrated candidates); the code constant is `RECOMMENDATIONS_FILE`. **Canonical-id-keyed like every other file here** since E10 (docs/DECISIONS.md), and carrying a `v` (`RECO_CACHE_VERSION`): an older MAL-keyed file parses fine but would miss every lookup and render an empty feed silently, so a version mismatch **discards** it rather than migrating — it is `cache/`, the next refresh rebuilds it.
- `logs/connection_log.json` — the sync-progress feed, and since 2026-12-27 the owner's own edit history: `writePersonal` logs every in-app edit by title (channel `edit`; a caller with its own line passes `loggedByCaller`), and an ingest that changes a MAL list entry logs `mal-external` — something other than the app wrote to MAL (live case: a drop undone 23 min later by an outside service, SIMKL's MAL sync suspected). Channels, categories and filters are the client-safe [domain/logChannels.ts](src/lib/domain/logChannels.ts). ⚠️ Retention is per CATEGORY (`trimLog`), or one nightly sweep evicts the evening's edits; pinned in [tests/domain/logChannels.test.ts](tests/domain/logChannels.test.ts). Named like diagnostics, but it is **app data**: the Connections panel and the first-run onboarding bar *poll* it (there is no SSE for meta-sync, the cast sweep or the catalog crawl — this log IS the transport). So it lives in the store under `DATA_PATH`, **not** under `LOGS_PATH`, which is reserved for real debug output — today the perf log (see "Perf log" below).

[src/lib/store/jsonStore.ts](src/lib/store/jsonStore.ts) owns the raw file-I/O primitives (`DATA_PATH`, `dataFile`, `readJsonFile`, `writeJsonFile`); every module that persists a JSON file goes through it. `dataFile('personal/mal.json')` is the single seam the folder layout goes through, so `ensureDataDirectory` creates the file's **own parent**, not just `DATA_PATH` — otherwise the first write on a fresh install `ENOENT`s. A pre-layout store (flat `animes_*.json`, no `catalog/`) makes the first read **throw** rather than fall through to first-run onboarding on top of a full store; the flag latches only once the check passes, never before the throw, so every read fails consistently. `readJsonFile` carries a **parse cache keyed on the file's `mtimeMs + size`** (the big slices are ~40MB and ~26MB — parsing them dominated every cold path), and `writeJsonFile` evicts the entry. **Shared-reference contract:** callers may receive the same parsed object as other callers; mutate-then-write is safe (the write evicts), but never mutate a read result without writing it back — the mutation would leak into every later read.

`src/lib/store/` owns the **local record**. It is four modules plus a barrel, stacked bottom-up (docs/DECISIONS.md) — [registry.ts](src/lib/store/registry.ts) the identity spine (mint-or-resolve canonical ids, depends on nothing but `jsonStore`), [slices.ts](src/lib/store/slices.ts) one read/write block per JSON file with ids resolved on the way in, [record.ts](src/lib/store/record.ts) the join that turns the seven slices into `AnimeRecord[]`, and [recordCache.ts](src/lib/store/recordCache.ts). **`index.ts` is a barrel** re-exporting all 39 symbols, so the ~25 `@/lib/store` importers neither know nor care about the split; import the leaf module directly only inside `store/` itself.

The row cache on `getAnimeForDisplay()` is keyed on the **identity of the seven parsed slices** (no TTL — the rows rebuild exactly when a slice file actually changed on disk, detected via the parse cache's mtime check). Write functions (`saveAnime`, `addHiddenAnimeId`, `removeHiddenAnimeId`, …) still call `invalidateRecordCache()` as a same-bundle belt-and-braces. **That cache lives in its own two-variable module for a structural reason**: `record.ts` imports every slice reader, so if the cache lived there the slice writers would have to import back from it and the two files would be mutually recursive. **Naming rule:** functions here carry no source prefix, because they are about the local record rather than about MAL. A `MAL`/`Simkl`/`Anilist` prefix means the function genuinely concerns that one source's slice of the data. One deliberate exception to the layering: `getMalIdForCanonical` is a crosswalk read but sits in `slices.ts`, not `registry.ts`, because it consults the MAL catalog slice first — and the registry must stay *below* the slices so slice writes can resolve ids without a cycle.

The MAL pipe is split the way SIMKL's already was: [src/lib/providers/mal/client.ts](src/lib/providers/mal/client.ts) (OAuth token store + API reads, including the single `MAL_ANIME_FIELDS` field list every MAL read shares), [src/lib/providers/mal/sync.ts](src/lib/providers/mal/sync.ts) (big-sync + historical-crawl orchestration), [src/lib/providers/mal/write.ts](src/lib/providers/mal/write.ts) (writes back to MAL).

**Cross-bundle caches — ONE per process in production, and warmed after every write.** In a production Next build the API routes and the pages get separate module instances, but they run in one Node process, so the parse cache (`jsonStore.ts`) and the row cache (`recordCache.ts`) live on `globalThis` through [store/processShared.ts](src/lib/store/processShared.ts) — production only, since `next dev` re-evaluates a module on edit and a cache held across that would serve rows built by the old code. Before, each bundle re-parsed and rebuilt on its own after every slice write, so the first anime page after a sync sat on a ~2 s NAS assembly the API side had already done (measured 2026-12-06: 6.2 s of blank page). Freshness is still the file's mtime, so a page read after an API write sees it. **[store/warm.ts](src/lib/store/warm.ts) rebuilds in the background after a write**: `writeJsonFile` reports each write, a file that had been parsed before is re-parsed, then the registered warmers run (`rows` from `record.ts`, then the indexes registered at module scope by the module owning them: `detailContext`, `listMarks` — the main list's « Recommandé » marks, owned by `reco/listMarks.ts` — `genres`, `tags`). A warmer exists once a module registering it has been loaded in this process, so the very first visit after a restart is still cold. ⚠️ **A cast fetch moves the list's marks too**: opening a never-seen title writes `catalog/anilist_cast.json`, which is part of the favourite-people index's key, which keys the marks — so before `listMarks` was a warmer, opening a new anime page made the next list load rebuild them (~0.4 s locally, several seconds on the NAS). ⚠️ **Trailing debounce on a 3 s quiet period, no max wait** — writes come in bursts (the nightly sync, a rating's slice-then-remote fan-out, an AniList sweep rewriting a 26 MB file every batch), and warming per write would parse that file over and over for nobody; a request landing inside the window builds the rows itself as before and the warm-up then hits. The warm-up blocks the event loop as long as the rebuild takes — the time the next request would have spent, moved to when nobody is usually waiting. Only under `NEXT_RUNTIME`, so `node scripts/*.js` writes schedule nothing. A `warm` line in the perf log reports each run. ⚠️ Index caches memoized on the row array's identity (WeakMaps — `byCredits`, franchise, staff affinity…) are still per bundle; a page needing one should fetch it from an API route, which is what the anime page does. **The anime page ([src/pages/anime/[id].tsx](src/pages/anime/[id].tsx)) server-renders only its own record** (`getAnimeByCanonicalId()`, milliseconds against the shared parse cache); « Dans le même studio / staff », « Anime liés », the staff « N dans ta liste » marks and the franchise link need the whole catalog and arrive after paint from `GET /api/anime/animes/[id]/context` ([domain/detailContext.ts](src/lib/domain/detailContext.ts)). ⚠️ Do not move them back into `getServerSideProps`: that is what put a full row build in front of the page's first byte. The client tags the response with the id it was fetched for, so a hop to another title never shows the previous one's sections.

### Canonical-id store: one record shape, no MAL id outward

The store is keyed by a **synthetic canonical id** (`a_<n>`), not the MAL id — the MAL id survives only as `crosswalk.mal` / `sources.mal.id`, used solely to call MAL's/SIMKL's APIs or link out. `AnimeRecord` ([src/models/anime/index.ts](src/models/anime/index.ts)) is the **one** local-record shape (no `extends MALAnime`, no `AnimeForDisplay` compat type — that transitional interface was retired in the provider-free cutover's Phase E):

```ts
interface AnimeRecord {
  id: string;                 // canonical id — the ONLY id, outward and internal (URLs, routes, React keys, hidden/ignored keys)
  crosswalk: SourceIds;       // { mal?, anilist?, simkl?, ... } — provider ids, for API calls / external links only
  catalog: AnimeCatalog;      // hydrated across providers (MAL-first by default)
  personal: AnimePersonal;    // hydrated across providers (SIMKL > MAL > AniList)
  sources: AnimeSources;      // raw per-provider slices: { mal?, simkl?, anilist?, anilistPersonal? }
  provenance: RecordProvenance; // per-field origin (which provider each catalog/personal field hydrated from)
  hidden?: boolean;
  discrepancy?: Discrepancy | null;
}
```

- **Hydration engine** ([src/lib/domain/animeUtils.ts](src/lib/domain/animeUtils.ts), `toAnimeRecord`): each provider exposes a partial extractor — catalog ones (`catalogFromMal`, `catalogFromAnilist`, …) live in `domain/animeUtils.ts`; the **personal** ones live in [src/lib/providers/personalState.ts](src/lib/providers/personalState.ts) because they are shared with discrepancy detection (see below). A generic precedence merge walks every field and takes the first source in precedence order with a defined value, recording the winner in `provenance`. Catalog precedence is **per field** (`catalogPrecedenceFor(field)` over `CATALOG_PRECEDENCE_BY_FIELD` layered on `DEFAULT_CATALOG_PRECEDENCE`, MAL-first); personal precedence is one decision for the whole block, SIMKL > MAL > AniList (`DEFAULT_PERSONAL_PRECEDENCE`). `genres` is the one catalog field NOT decided by precedence — `unionGenres` merges it element-wise afterwards and overrides whatever the merge chose, so `provenance.catalog.genres` means nothing and `/precedence` reports it as `union`.
- **Catalog precedence is user-configurable** (`/settings`, E5 — docs/DECISIONS.md). `settings.json`'s `catalogPrecedence` map layers over the shipped `CATALOG_PRECEDENCE_BY_FIELD`, resolved by `getCatalogPrecedenceByField()` in `config/settings.ts` — **the single seam**: `getAnimeForDisplay` threads it into the merge AND folds it into the row-cache key (so a save repoints every affected field immediately), and `/precedence` renders from it rather than from the constant, or the one page whose job is to be trusted about the merge would report the shipped default while the merge used the user's choice. The editor offers only the fields BOTH contributors produce (`CONFIGURABLE_CATALOG_FIELDS`, minus `genres`) and only `mal`/`anilist` as winners (`CATALOG_CONTRIBUTORS`) — SIMKL and local return `{}` from their catalog extractors, so ordering them is a knob attached to nothing. The stored shape is still a full ordering array, so the mechanism stays general; `sanitizeCatalogPrecedence` drops entries that match what the field already resolves to, keeping the store sparse so a future change to the shipped defaults isn't frozen by a no-op.
- **The three axes inside `genres` are a derived lookup, not three fields** ([src/lib/domain/genreAxis.ts](src/lib/domain/genreAxis.ts), docs/DECISIONS.md, E3). MAL's `genres` conflates genre proper, theme/setting and demographic; `genreAxis(name)` splits them as a **pure function of the name**, which works because names are already the identity key (the same property that lets `unionGenres` dedupe across providers). Consequence: **no new catalog fields, no precedence entries, no migration** — and a misclassification is fixed by editing an array, not by re-running a sync. Genre and demographic are **whitelists** (closed sets — AniList's `GenreCollection` transcribed, plus 5 demographics and 6 MAL-only genres); `theme` is the **fall-through**, so a genre a provider adds later is imprecise but never unclassified. ⚠️ The whitelist must go through the same `GENRE_ALIASES` map the union uses: the store holds MAL's `Suspense` while AniList's collection says `Thriller`, so skipping the alias silently misfiles a genre as a theme. Live split: 78 values → 25 / 5 / 48.
- **The genre filter is ONE dimension with three presentation groups.** `AnimeFiltersState.genres` (URL key `g`) carries all three axes in one list — the split never reaches the URL or the store, only [GenresSection](src/components/anime/sidebar/GenresSection.tsx). Its vocabulary comes from `GET /api/anime/genres` (memoized on the row array's identity) rather than a constant, because only the store knows which names are actually carried and `theme` is open by construction. **`/recommendations` renders the same component** off its own `g` key (`RecoUrlState.genres`), so the two pages share one genre filter rather than two; `/tier` keeps a flat inline list instead, on purpose — its scope is the ~600-title statused list, and the catalog-wide vocabulary would offer genres no card on the board carries. Note the vocabulary's counts are always catalog-wide, so on the feed they read as "how common is this genre", not "how many results". Note the API's `genres` param predated any UI by a long way — nothing sent it until the filter shipped.
- **AniList tags are a second vocabulary filter beside genres** (`tags`, URL key `tg`, API key `tags`), carried by both `AnimeFiltersState` and the shared narrowing codec, AND-ed like genres, rendered by [TagsSection](src/components/anime/sidebar/TagsSection.tsx) on `/`, `/recommendations` and `/mix` over `GET /api/anime/tags` ([domain/tagVocabulary.ts](src/lib/domain/tagVocabulary.ts)). ⚠️ A title answers to a tag only at `TAG_FILTER_MIN_RANK` (60, the box ranker's and the mark's floor) — AniList's median tag sits at rank 62, and a rank-20 `Tragedy` is a scene, not the show. ⚠️ The vocabulary's counts and the filter both go through `filterTagNames`, or every count overstates its result and below-floor-only tags are offered and match nothing. Grouped by AniList's top-level category (420 names → theme/setting/cast/demographic/technical/sexual). `/activity` and `/catch-up` drop it with genres (`NARROWING_FIELDS_NO_GENRES`). Pinned in [tests/domain/tagFilter.test.ts](tests/domain/tagFilter.test.ts).
- **`/precedence?id=<canonicalId>`** is the inspector (E6): per catalog field, the winning provider, the ordering in force, the effective value and every provider's raw value, contested fields first. A pure reader over `explainCatalogPrecedence`. Deliberately untranslated — the content is field identifiers, provider ids and raw JSON.
- **The inline counterpart is [ProvenanceChip](src/components/anime/ProvenanceChip.tsx)** on the detail page — a tiny provider label beside the title, synopsis, genres, studios and every catalog-sheet field, answering the same question where the value is actually read. Three states, matching the inspector's own colours: *settled* (one provider had it — dimmed, because it decided nothing), *contested* (amber, precedence arbitrated), *union* (`∪`, `genres` only). It renders from `catalogFieldOrigins()`, the lean projection of `explainCatalogPrecedence` — **never off `record.provenance.catalog` directly**, or `genres` would name whichever provider the merge picked before `unionGenres` overrode it. The detail page builds it in `getServerSideProps` under `getCatalogPrecedenceByField()`, same reason `/precedence` does: reading the shipped constant would describe an ordering the record wasn't built with. No chip on "added/updated on MAL" — those are raw-slice reads by nature (K7), with no precedence question to report.
- **`getEffectiveStatus`/`getEffectiveScore`/`getEffectiveProgress`** in `domain/animeUtils.ts` are now thin reads of the already-hydrated `record.personal.*` — the SIMKL>MAL>AniList precedence itself lives in the hydration engine above, not in these three helpers. They're kept as the read seam: every personal read used for filtering, seeding, or exclusion still goes through them rather than reading `.sources.*` directly.
- **Provider ids are converted to canonical ids AT THE BOUNDARY, and nothing downstream speaks a provider id.** External data arriving keyed by a provider id (crowd edges as MAL ids, AniList recommendation edges as AniList ids) is resolved via `buildCrosswalkIndexes()` where it enters — `refresh.ts` for the feed, the `similar/[id]` route for the drill-down. Past that boundary `computeFeed` / `computeSimilarTo` / `byCredits` and `cache/recommendations.json` are all canonical. Each provider method still takes **its own** id out of the crosswalk (AniList methods take AniList ids, MAL methods take MAL ids), and **if the crosswalk holds no id for a provider, that provider simply does not enrich that title** — no gap-bridging, no foreign key promoted to a primary key. *This supersedes the older "the reco engine stays MAL-keyed internally by design" stance (B3), which was right that crowd edges ARRIVE as MAL ids and wrong to let them stay that way; E8–E11 did the conversion (docs/DECISIONS.md).* The conversion is **resolve-only, never mint**: minting for an unhydratable edge would seed `registry.json` with entries no slice backs, and `getAnimeForDisplay` unions the registry's keys, so each would surface as a phantom row.
- **Relation edges are the one provider-id payload left, and they are resolved, not compared.** [src/lib/domain/relations.ts](src/lib/domain/relations.ts) is the single seam: `buildRelationIndex(records)` + `resolveRelations(anime, index)` union MAL's `catalog.relatedAnime` with AniList's `sources.anilist.relations`, normalize AniList's vocabulary into MAL's, and hand back the **target record** rather than an id. Every consumer goes through it — the detail page's relations section, `isPrematureSequel`, the franchise exclusions in `similar.ts`/`byCredits.ts`, and `groupIntoFranchises`. Reading `catalog.relatedAnime` directly is the bug it exists to prevent: MAL only returns relations from its single-title *detail* endpoint, so that field alone is populated on **48 of 25,391** titles against AniList's 11,419 — every relation-dependent behaviour was silently dead. Do NOT "fix" this by merging AniList into `catalog.relatedAnime`: that field's `node` carries a MAL id plus a title and picture, which an `AniListRelationEntry` has not got.
- Legacy MAL-numeric-id URLs (bookmarks predating the cutover) resolve via `resolveByMalId()` and redirect to the canonical URL — a **convenience for one user's bookmarks, not an invariant**; it can go the day it costs something.

**Deliberate MAL couplings that STAY — stop re-flagging these** (K5–K7; K4, the `/rate?id=` Rating Calculator, was removed with the page). Each is join identity or a provider-specific datum, not a precedence exception, and the distinction is the whole point (docs/DECISIONS.md): *"precedence has no exceptions" and "some things are legitimately MAL-keyed" are both true, because they operate on different layers* — precedence decides which provider **fills a field**, join identity decides which key **groups records**.

| # | Item | Where | Why it stays |
|---|---|---|---|
| K5 | `getMalIdForCanonical` consults the MAL catalog slice | `store/slices.ts` | A crosswalk read; the registry must stay *below* the slices so slice writes can resolve ids without a cycle |
| K6 | Legacy MAL-numeric-id URL redirects | `resolveByMalId()` | Bookmark compatibility |
| K7 | "Added to MAL" / "Updated on MAL" on the detail page | `anime/[id].tsx` | A provider-specific datum with no neutral equivalent — see the E7 rule on `AnimeSources` |

### CSS Modules with generated typings

**Components** use CSS Modules (`ComponentName.module.css`); **pages** use `<style jsx>` for their own one-off layout (`index.tsx`, `anime/[id].tsx`, `tier.tsx`, `recommendations.tsx` and `connections.tsx` all do). Follow whichever convention matches the file you are editing. Type definition files (`.module.css.d.ts`) are auto-generated by `typed-css-modules`. **Always run `npm run css:types` after modifying any `.module.css` file.** Classes use camelCase. Colors come from CSS custom properties defined in [src/styles/globals.css](src/styles/globals.css).

⚠️ **styled-jsx only scopes JSX inside the component's own `return`, and it suffixes EVERY compound in a selector chain** — `.foo .bar` compiles to `.foo.jsx-x .bar.jsx-x`. So a rule written in `<style jsx>` silently does **nothing** for markup produced by a `renderRow`-style helper or held in a hoisted `const sidebar = (…)`, because those elements never receive the scope class. **Live-confirmed 2026-08-23** on a production build, which is also how to re-check it: `document.querySelector('.bx-side .hint').classList` is `["hint"]` while `.bx-main .bx-header` is `["jsx-2d81…", "bx-header"]`. ⚠️ Consequently `catch-up.tsx`'s own `.hint` rule, which sits in its SCOPED block while every `.hint` element lives in its hoisted sidebar, is dead — treat the existing pages as examples of the split, not as proof they got it right. It is why `catch-up.tsx` and `tier.tsx` each carry a SECOND `<style jsx global>` block whose selectors are all prefixed with a page-unique root class (`.cu-main …`), letting that prefix do the scoping instead. Follow that split when adding a page — scoped block for the returned tree, global block for helper- and sidebar-rendered markup — and remember an unprefixed rule in the global block really is global. The failure mode is invisible in review and in the build: the page compiles, the class name appears in the DOM, and the styles are simply absent. ⚠️ **A backtick inside a CSS comment in either block terminates the template literal** and produces a wall of unrelated JSX syntax errors — never write `.foo .bar` in those comments.

### Key data flow

1. `index.tsx` fetches `/api/anime/animes` with filter params derived from the URL state
2. API handler at [src/pages/api/anime/animes/index.ts](src/pages/api/anime/animes/index.ts) calls `getAnimeForDisplay()` then applies filtering/sorting via [src/lib/domain/animeUtils.ts](src/lib/domain/animeUtils.ts)
3. Results render in `AnimeCardView` — the **only** list layout, inside `AnimePageLayout` with `AnimeSidebar` and [AnimeListHeader](src/components/anime/AnimeListHeader.tsx). The `AnimeTable` alternative and its `layout`/`lt` URL key were removed (unused since the card view landed); an old `?lt=table` bookmark just ignores the param — that removal is the house style: **delete the unused thing rather than keep it working**. That took the main list's one inline personal editor with it — editing lives on `/tier`, `/quick-rate` and the detail page's `PersonalStateEditor`. `VisibleColumns` / the `cols` URL key went too: four of the five columns were table-only, and the fifth (`score`) is now unconditional on the card.
4. **The two control surfaces split by question, not by convenience.** `AnimeSidebar` answers *which* anime (search, views, filters); `AnimeListHeader` — a bar above the grid, SIMKL-style — answers *how they look* (sort, cards per row) plus the result count. Both drive URL updates via callbacks from `index.tsx`; nothing else moved, the header just re-renders `SortOrderSection`/`DisplaySection` with `variant="inline"`. **That variant is CSS-only** (one class flipping `flex-direction`), because `/recommendations` still renders `DisplaySection` as a stacked sidebar section — branching the markup would fork controls that must stay identical. The header is one flat wrapping flex row rather than count+controls nested: the TV target is 4K at 300% zoom ≈ 1280 CSS px, and a nested control block drops onto a line of its own there.
5. **"Image size" is gone, and `ImageSize` is now `/tier`-only.** Those four buttons sized the *table's* thumbnails; `AnimeCardView` took the prop and never read it (its grid is `cardsPerRow` or `minmax(280px, 1fr)`), so they were a visible no-op on `/` **and** `/recommendations` — verified live, `img=0` and `img=1` rendered identical 406×608 posters. The control, the `img` URL key and the dead prop were removed rather than given a new meaning, since cards-per-row already answers "how big are the cards". `/tier`'s S/M/L/XL `thumbSize` buttons are a separate, genuinely wired control that still uses the `ImageSize` type.
6. **The season filter has two selectors behind one seam**, [SeasonFilter](src/components/anime/SeasonFilter.tsx) — the only thing `/` and `/tier` mount. Default is [SeasonPicker](src/components/anime/SeasonPicker.tsx): ONE season, a searchable dropdown ordered `(year, season)` DESC (`listSeasonsDesc()`, derived arithmetic from `next` back to `EARLIEST_SEASON_YEAR = 1960` — a season with no rows is a legitimate empty answer, so it does not ask the catalog), flanked by prev/next steppers that walk `shiftSeason` one step at a time. Clearing writes `[]`, which is what drops `sn` from the URL. The legacy multi-season chip list survives as `SeasonSelector`; both write the same `SeasonInfo[]`, so a URL written in one mode is readable in the other. **The mode is a `localStorage` preference** ([useSeasonSelectorMode](src/hooks/useSeasonSelectorMode.ts), `anime-app.seasonSelectorMode`), not a URL key: it says how the control *looks*, not which anime are shown, and one preference beats a persistent key on each of the two surfaces. Same hydration rule as the language toggle — server and first client render use the default. Two details worth keeping: the picker labels seasons **year-first** (`2026 Automne`) so the years line up down the column, and its `position: fixed` panel **flips above the field** when the room below is short, because the season block sits low in a long sidebar.

### "Pour toi" recommendations — a dedicated page, NOT a view

The recommendation feed is a **computed candidate set + affinity ranking**, which is not expressible as a filter combination. It therefore lives on its own route [src/pages/recommendations.tsx](src/pages/recommendations.tsx) with its own URL state ([useRecommendationsUrlState](src/hooks/useRecommendationsUrlState.ts)) — it does **not** pollute `AnimeFiltersState`/`VIEW_PRESETS`. The page composes the existing sidebar section components (Account, Recommendations, RecoFilters, Display) directly rather than reusing the monolithic `AnimeSidebar`.

It renders **the same `AnimeListHeader` as `/`** (see "Key data flow" above), so the two pages read as one app: cards-per-row and the "show all explains" toggle live in that bar rather than in a sidebar `Affichage` section. What differs is passed as slots — a `title` (which names the feed, or the review list), a `count` that swaps to a back button in the `rev` sub-views, and the toggle as `children`. It passes **no `sort`**: the feed's order *is* the affinity ranking, so a sort control would contradict the page. **`sort` and `display` are both optional groups** (`/tier` fills neither — its rows are wrapped thumbnails, not a card grid), and the header places dividers *between whichever groups a page filled* rather than hardcoding one after `sort`, which with two optional groups would be orphaned or missing depending on the combination. Making the header's shell fixed and its content slot-driven is deliberate — the earlier version had each page style its own bar, and they drifted (one bordered panel, one bare row).

Ranking + fetch logic live in `src/lib/reco/`, split along the engine's own seam — the expensive **fetch** ([refresh.ts](src/lib/reco/refresh.ts)) writes `cache/recommendations.json` ([data.ts](src/lib/reco/data.ts)); the cheap **ranking** ([feed.ts](src/lib/reco/feed.ts)) recomputes the whole feed live from it, so changing a knob never triggers a re-fetch. The scoring math itself is the **client-safe** [scoring.ts](src/lib/reco/scoring.ts) (IDF, taste profiles, `fieldMatch`, `isPrematureSequel`, and `TUNING` — every knob in one place), shared with [anchored.ts](src/lib/reco/anchored.ts) (the N-anchor ranker behind "Plus comme ça" and `/mix` — see below); [ignored.ts](src/lib/reco/ignored.ts) owns the « Ignorer » store. Endpoints under `src/pages/api/anime/recommendations/` (GET feed, POST refresh via SSE, POST/DELETE `ignore/[id]`).

**The refresh runs with or without a MAL account** (B4 — docs/DECISIONS.md). `performRecommendationsRefresh` takes `accessToken: string | null`; with `null` the two MAL sources (crowd edges, personal suggestions) and the niche 2-hop are skipped, and the anonymous `anilistCrowd` source carries the feed alone. **Candidate hydration follows the same rule and is the load-bearing half** — `computeFeed` drops any candidate with no local record, so a keyless run hydrates through `fetchAnilistCatalog` (AniList queries by its OWN id, 50 per request, landing as a `catalog` block via `upsertAnilistCatalogFields`) instead of MAL's one-at-a-time `fetchAnimeDetail`. Every run returns a per-source `RecoRefreshSources` outcome map, also attached to the terminal SSE `complete` event, so a degraded run is declared rather than merely thinner. Don't reintroduce a `requireMalAuth` gate here: the engine needs MAL *ids* (which AniList supplies free), not a MAL *session* — that distinction is the whole of B4, and B3 is the unrelated one. The *narrowing* filters that DO apply to the feed (media type, search, `mean` score range, release-year range, genres) go through the shared `applyNarrowingFilters` in [src/lib/domain/animeUtils.ts](src/lib/domain/animeUtils.ts) — the same function the main `/api/anime/animes` handler uses, so there is one filter implementation, not two. **Their encoding is shared too**: [lib/url/narrowingParams.ts](src/lib/url/narrowingParams.ts) is the one codec every page hook outside `/` (`/recommendations`, `/mix`, `/tier`, `/quick-rate`, `/catch-up`, `/activity`, the credits pages) and every route reading them (`parseNarrowingQuery`) goes through — two key spaces, the short URL keys (`q`/`mt`/`g`…) and the API's (`search`/`mediaType`/`genres`…). Adding a narrowing dimension is an edit there plus `applyNarrowingFilters`, not thirteen. The main list's own `AnimeFiltersState` codec stays separate. Status filter and sort do NOT apply (replaced by the hard "unseen" filter and affinity ranking).

**« Anime court » (`qk=1`) is the one narrowing filter that does NOT go through `applyNarrowingFilters`** — [domain/quickAnime.ts](src/lib/domain/quickAnime.ts), a shortcut answering "what can I start tonight and finish": a known run of `QUICK_MAX_EPISODES` (15) episodes or fewer AND no sequel/prequel in the catalog. Neither half answers it alone — a 12-episode first season of a five-season franchise is not a short watch, and a self-contained 50-episode show is not either. It is applied in the route rather than in the shared function because "a single season" is a question about the relation GRAPH, and `applyNarrowingFilters` takes records alone (it also runs CLIENT-side on `/tier` and in box quick edit, over a fetched subset, where a graph built from what was fetched would answer wrong). The index is `buildRelationIndex`, memoized on the row array's identity — `computeFeed` has already built the same one, so the filter is free. ⚠️ **An unknown episode count does NOT pass**: `numEpisodes` is 0/absent on everything MAL has not finished counting, airing shows above all, so `(numEpisodes || 0) <= 15` would silently admit exactly the population whose length is the open question. ⚠️ **"One season" is `DIRECT_RELATIONS` (sequel/prequel) over BOTH providers' payloads** — side stories, OVAs, recaps and spin-offs hang off a show rather than extending it, and reading MAL's `catalog.relatedAnime` alone (48 of ~25k titles) would call nearly every sequel-having show standalone. Live on the store: 1,035 candidates → 549, and the TV head loses Takagi-san, Vanitas, Chihayafuru and Mushishi while keeping Katanagatari and 91 Days. Both silent failures are pinned in [tests/domain/quickAnime.test.ts](tests/domain/quickAnime.test.ts).

**Scoring model (weighted sources).** `computeFeed` scores each candidate as an additive weighted sum `score = Σ weight · normalizedSourceValue`, where each source value is normalized to `[0,1]`. Sources: `crowd` (MAL crowd recos from seeds — the anchor), `suggestions` (MAL suggestions endpoint), `genre`/`studio`/`nsfw`/`rating`/`anilistTags`/`anilistStaff` (IDF-weighted taste-profile affinity — rare values carry more signal), plus `communityScore` (the crowd's VERDICT — `catalog.mean` as a percentile of the pool — as opposed to `crowd`'s adjacency), plus `rejection`, `crowdRejection` and `popularity` which default to **negative** weights. The candidate set stays anchored to crowd-edge targets + suggestions; the metadata sources only re-rank within it (they never inject new candidates). Each card carries a per-source `recoMeta.breakdown` powering the on-demand "Pourquoi ?" explain. Per-source weights are the tunable knobs, persisted in the URL as a single packed `w=crowd:1,studio:.8` param. **`DEFAULT_WEIGHTS`, the URL (de)serialization, and the UI metadata all live in the client-safe [src/lib/reco/weights.ts](src/lib/reco/weights.ts)** — never import them from the `fs`-bound reco modules (`feed.ts` / `refresh.ts` / `similar.ts`). Sidebar sliders in `RecoWeightsSection` commit to the URL on release (not per-tick) to avoid history spam.

⚠️ **`communityScore` ships at 0 and the measurement is why — it is a KNOB, not a recommendation (2026-10-29).** It was added to answer "the feed ranks on crowd adjacency and taste overlap but ignores the crowd's actual verdict", after `catalog.mean` measured an **AUC of 0.690** separating the owner's 8+ from their 6-7 over their 535 scored completions (against `num_list_users` at 0.533 and episode count at 0.544 — i.e. nothing). ⚠️ **That AUC does not survive conditioning on the pool.** The feed's candidates are already crowd-recommended, so they are already mean-selected, and backtested at three cutoffs the source lifts the held-out 6-7s **more** than the held-out 8+: positives' MRR stays flat (0.0406→0.0421, 0.0499→0.0500, 0.0741→0.0759 at w=0.2) while the 6-7s' rises 19-33% (0.0216→0.0287), and their `recall@10` goes 2→3 where the positives' does not move. What it genuinely does is rescue good titles from the TAIL — positives' `recall@50` 13→17 and median rank 192→123 at w=1 — so read it as "surface the well-regarded ones I have not reached", never as "predict what I will love". On the case that motivated it (*Eden of The East*, `mean` 7.72, finished at 6) it moves #5 → #8 only at w=1, because 7.72 is still the **73rd percentile** of a pool the crowd pre-filtered. ⚠️ It must never be given to `buildAffinityIndex`: the « Recommandé » mark's population is pre-air, where `mean` is null by construction, so every candidate would score the floor at once — which is also why `AFFINITY_WEIGHTS` is `Record<MetaField, number>` and cannot name it.

**« Compenser l'ancienneté » (`age=1`, API `crowdAge=1`) and `recency` — the feed's two answers to "it recommends old stuff" (2026-12-07).** Crowd edges ACCUMULATE: in the live cache a 2011-16 target averages ~12 MAL backers per edge against 3.4 for 2024 and 2.0 for 2026, so the feed leaned old by construction — 57% of the owner's scored completions are 2020+, against 15% of the TV top 40. The owner's own scores do not depend on the era (67% of 8+ on 2010-14, 60% on 2023+), so this was the crowd's bias, not taste. ⚠️ Measured and rejected as modernity signals: the T1 staff's career age (SNAFU 3 yrs, Kaguya 11) and the studio's founding year. The checkbox divides each candidate's crowd contributions by `crowdExposure` (`1 - e^(-(age+½)/τ)`, τ 7 for MAL and 3 for AniList, fitted on that cache, floored at 0.25 = ×4 max). ⚠️ Age is measured against `lastRefresh`, the day the edges were counted, and an UNDATED title keeps full exposure rather than the floor — both pinned in [tests/reco/crowdAge.test.ts](tests/reco/crowdAge.test.ts). It is an on/off rather than a weight so the two orders can be compared; the explain says « compensé ×N ». The feed only: `/mix` and the anchored rankers do not take it. Backtest (`--crowd-age`, 4 cutoffs 2025-07 → 2026-04): MRR up at all four (0.0377→0.0401, 0.0412→0.0423, 0.0412→0.0420, 0.0483→0.0494), `recall@10` +1 at three, equal at one — small but one-directional. `recency` is a separate SOURCE (start date as a percentile of the pool, `meanScale`), shipped at 0 as a stated preference; the « Récent » preset sets it to 0.5 with `communityScore` 0.2. ⚠️ The harness FLATTERS `recency`: held-out titles are those watched after the cutoff, which skews toward titles airing then, so read its `recall@10` gain (5→7/8) as an upper bound.

**Measuring a ranking change — `node scripts/backtest-reco.js --cutoff YYYY-MM-DD`.** `affinityScore` is a hand-weighted sum with no ground truth, so every knob used to be tuned by eyeballing the feed. The harness replays history instead: it builds a temp store that looks like the real one did before a cutoff (post-cutoff personal entries stripped from all four slices), runs the REAL `computeFeed` against it, and asks where the titles the owner *went on to complete and score >= 8* landed. Reports `reachable` (the ceiling — positives in the candidate pool at all), `recall@k` and MRR.

- **`personal/simkl.json`'s `watched_at` is the clock**, and it is the only usable one: 650/691 coverage and a genuine watch date (Evangelion aired 1995, stamped 2026-05). MAL's `updated_at` cannot serve — 463 of 712 entries carry the same 2026-07 bulk-sync timestamp. AniList's import carries no date at all.
- ⚠️ **Pruning the reco cache's seeds is load-bearing, not tidiness.** `cache/recommendations.json` was fetched from *today's* seeds, so a post-cutoff favourite is in the pool partly BECAUSE it is now a seed itself. Dropping every seed the owner had not yet watched (including the negative ones) is what stops the harness from grading the engine on its own answers.
- **The numbers are comparable run-to-run, never absolute.** The surviving edges are still today's crowd graph rather than the cutoff's, and the pool is smaller than a real point-in-time refresh would have produced. Read the direction of a change, not the magnitude.
- **Check more than one cutoff, and prefer MRR.** The reachable set is 44-56 titles, so a single cutoff moves on noise. MRR and `recall@10` describe the top of the feed — the only part actually read; mean/median rank describe the middle and can move the opposite way. Two changes were rejected on exactly that split (see the ⚠️ on `staffT1Extractor`).
- ⚠️ **The harness cannot grade `suggestions`, and it is biased AGAINST it.** MAL's suggestions endpoint omits every title on the owner's list *today*, so a held-out title (one watched after the cutoff) can never carry a suggestion: measured 2026-11-17, **0 of 67 / 57 / 39** held-out positives, and 0 of ~150-180 later-statused titles, against 65 of ~950 in the pool. In a backtest the source can only lift titles that are NOT positives, so any weight above 0 scores worse there. Do not read a backtest as evidence about `suggestions`, in either direction. That includes the rank-discount gain recorded below, which may be partly this artefact.

**Three scoring fixes came out of that harness** (docs/audits/recommend-algo-notes.md, an external audit of the MCP's output):

- **`popularity` was a ratio, not a normalization** — `log10(users)/log10(maxUsers)`, with no minimum subtracted. Since a candidate pool is made of titles the crowd already recommends, its members sit within about one order of magnitude of each other, so the value never left `[0.488, 1.0]` (IQR 0.107) and the -0.15 weight acted as a near-constant offset. `popularityScale(min, max)` in `scoring.ts` is the shared fix, used by `feed.ts` and `anchored.ts`.
- **`suggestions` threw away MAL's ordering** — the source scored a flat `1` for all 100 suggestions while `data.suggestions[].rank` sat unused in the cache. Now discounted `1/log2(1+rank)`. Measured: `recall@50` 20.5% → 22.7%, MRR 0.0523 → 0.0542 — but see the ⚠️ above: the harness never sees a suggestion on a held-out title, so shrinking the source helps there mechanically.
  ⚠️ **The source ships at 0 since 2026-12-28, in the « Sûr » preset too.** MAL's list is close to a
  fresh draw every night (11 of the 57 suggestions in the feed were in the previous night's list;
  Kanon went from rank 63 to 1), and rank 1 gets the full weight: at 0.35 that alone put Kanon #1
  instead of #38. Argued from that instability, not from the harness, which cannot grade it. The
  slider stays, and suggested titles still enter the candidate pool.
- **`seedGapBonus`** re-weights a seed by how far the owner out-scored the community on it (a 10 on a MAL-7.4 title says more than a 10 on a MAL-8.4 one). ⚠️ **Bounded and multiplicative on purpose** — the raw `score − mean` the audit proposed is negative for a large share of seeds (they skew toward titles the crowd also rates 8+, and this owner's mean gap is −0.57), which would silently drop half the seed set and make the rest subtract their own backers. `TUNING.SEED_GAP_BONUS = 0` disables it; the measured effect is small (MRR +0.001 at three cutoffs, `recall@250` slightly down).

⚠️ **Two changes from that audit were built, measured WORSE, and reverted. Do not re-add them without re-running the harness.**

- **Negative crowd seeds** — fetching the crowd edges OF the dislike set (dropped / scored <= 5) and subtracting them, which the audit ranked as its highest-leverage item. Built end to end and measured against a real refresh (144 disliked titles, 842 MAL + 1,916 AniList edges): **every non-zero weight scored worse than zero, monotonically**, MRR falling at all three cutoffs (0.0547→0.0484, 0.0467→0.0401, 0.0505→0.0432 at -0.4). The reason is that the crowd graph is largely an adjacency/popularity graph, so the dislike neighbourhood is *not* orthogonal to the seed neighbourhood — measured Pearson **r = +0.34** between the positive and negative crowd values, and the top-100 candidates by `crowd` carry nearly double the pool's mean negative value (0.326 vs 0.178). It does not add a signal; it partially cancels `crowd`, the feed's anchor. Note the content-based `rejection` profile does not have this problem because `buildDiscriminativeProfiles` NETS the two sides — the crowd graph has no such netting, which is precisely what is missing. Also worth weighing against a retry: it cost 143 extra MAL requests per refresh.
- **Narrowing the positive `anilistStaff` source to T1** — see the ⚠️ on `staffT1Extractor` in `scoring.ts`.

⚠️ **The audit's two wrong claims were both caused by the MCP surface, not by the reader, and both are now fixed** — a defective explanation surface produces confident wrong conclusions, so treat these as bugs of the same weight as a scoring bug.

- **`projectWhy` in [mcp/tools.ts](src/lib/mcp/tools.ts) trimmed by absolute contribution**, which structurally erased the negative half: `crowd` is max-normalized to 1.0 at the top of the pool while `rejection` sits around 0.03, so a single `slice(0, 4)` cut dropped it from every card. Live-measured before the fix — `rejection` contributed on **15 of 15** top cards and surfaced on **0**, `rating` likewise. The audit concluded the dropped list was unused signal and proposed rebuilding it; that was a correct inference from what the tool showed. Now trimmed **per sign** (`WHY_POSITIVE_LIMIT` / `WHY_NEGATIVE_LIMIT`), and rounded before the zero filter so a −0.0004 is omitted rather than rendered as a misleading `0`. Shared with `similar_to`, which had the same blind spot.
- **`becauseOf` is positive by construction** (a seed IS a highly-scored completion) but reads like the whole explanation. The `recommend` tool description now says so, and states outright that negative `contribution` values are model output — the same reason `tier_list`'s description now spells out its filter asymmetry.

The audit's remaining ideas were assessed and not built: a **predicted-rating model** over the 653 labelled titles (selection bias — labels exist only on titles the owner chose to watch; plus feature leakage, since every score->=8 completion is itself a seed), a **P(drop) classifier** (~138 labels, and a drop is a verdict on writing, which no catalog field encodes), and a **`num_episodes` commitment knob** (a preference, not an accuracy claim — the harness cannot falsify it, so it would be exactly the kind of eyeballed knob the harness exists to prevent).

⚠️ **Learning the weights instead of hand-tuning them was built, measured WORSE, and not kept (2026-11-17).** The approach was a logistic regression over each candidate's per-source `breakdown` values. It was trained at cutoff A on the 8+ titles watched in [A, B), then graded at B on the 8+ titles watched after B, so it was never graded on a title it was fitted to. Four splits (2025-01→2026-01, 2025-07→2026-04, 2025-10→2026-07, 2026-01→2026-07) were run with `suggestions` off on both sides (see the harness ⚠️ above), at two regularization strengths. The hand weights won the top of the feed on every split: `recall@10` 6/6/6/6 against 6/4/2/3 (and 6/4/4/3 regularized), with MRR lower each time. The median rank improved, which is the middle-of-feed split already rejected twice above. The learned weights are also unstable: `rejection` flips sign between splits and `crowd` drifts to ~0. Each fit has only 20-31 positives in the pool, so the model fits noise. Retrying needs more labels, not a fancier model. The useful version of "train a model" is collaborative filtering over OTHER users' lists, which is a different project.

⚠️ **Collaborative filtering over other users' lists was probed too, and it does not earn a feature either (2026-11-18).**
- **Data.** 3,000 AniList lists recruited off the global `ANIME_LIST` activity feed, which is random with respect to the owner's taste, so nothing leaks. The owner's own account was excluded. Each list was read through `MediaListCollection(userId:)` with `score(format: POINT_100)`, keeping completed and dropped entries only, and a list needed at least 30 scored rows to count. About 45% of recruited users qualify; the full collection cost ~5,500 requests over ~3h at the shared throttle.
- **Method.** User-user neighbours, one shrunk Pearson per neighbour on co-rated titles. Graded at cutoffs 2026-01, 2026-04 and 2026-07 against the same held-out 8+ as `backtest-reco.js`, with `suggestions` off on both sides.
- **Results.** The neighbours alone lose to the feed everywhere: `recall@10` 1-5 against 6. Blended into the feed (best at K=50, weight 1 on a max-normalized CF value), `recall@50` rises by 3-4 (16→20, 16→19, 15→19), but `recall@10` goes 6→5 / 6→5 / 6→6 and MRR falls at all three cutoffs. That is the middle-of-feed split already rejected above.
- **More data did not help.** A 500-list run showed `recall@10` 6→6 / 6→6 / 6→8, which was noise, since six times the data took it away. The best neighbour similarity only rose from ~0.5 to ~0.6: random recruits are distant cousins, and closer neighbours would need orders of magnitude more lists than a free API should be asked for.
- **What it genuinely has.** The neighbours' top 200 holds 7-12 held-out favourites that the feed's candidate pool never contains. An injection source might be worth a look one day, but they rank those titles poorly.

**The taste profiles are DISCRIMINATIVE, not two independent tallies** (`buildDiscriminativeProfiles` in [scoring.ts](src/lib/reco/scoring.ts)). `genre`/`studio` and the `rejection` side are built as a netted pair: each side's per-value **rate** (share of that set's mass, so the ~280 seeds and the ~138 dislikes are comparable at all) minus `TUNING.DISCRIMINATION ×` the other's. A value equally present in both says nothing about what you will drop, so it now scores on **neither** side — before, it scored on both at once. Measured on the live store: negative genre values 65 → 35, with `Drama` (0.87), `Action` (0.77) and `Shounen` (0.73) leaving the rejection profile entirely while staying positive, and `Production I.G` / `Madhouse` likewise; what survives is what really concentrates in the drops (`Romance`, `Ecchi`, studios seen only there). The positive side shifts too — it now leads with what *separates* liked from dropped (`Psychological`, `Military`) rather than with whatever is merely frequent.

⚠️ **Do NOT "fix" this by widening the rejection side to more content fields.** Genre, studio and tags describe what a show is *about*; a drop is usually a verdict on how it was *written*, which no catalog field encodes — so more content fields teach the wrong lesson faster. Netting needs no such guess: non-predictive values fall out on their own. The one field that does carry the verdict is staff, hence `rejection` = `REJECTION_MIX` over genre `0.35` / studio `0.25` / **`staffT1` `0.4`** — `staffT1Extractor`, the T1 auteur tier from [staffRole.ts](src/lib/domain/staffRole.ts) (director, series composition, character design, music…). **T1, not the full top-50**: `fieldMatch` divides by the candidate's value count, and the live store measures **5.2 T1 credits per title against 40.8 total**, so the full list dilutes a series composer to noise while T1 sits on roughly genre's scale. Deliberately not a `MetaField` (that would add a seventh IDF pass and a positive profile nothing reads); it reuses `idf.anilistStaff`, which measures how rare the *person* is — the same question whatever the role. Coverage on the live store is 138/138 dislikes; an unsynced store scores it 0, which weakens the penalty rather than skewing it.

⚠️ **Widening it DOWNWARD — the 6-7 "dead zone" — was built, measured and rejected too (2026-10-29).** The two thresholds do not meet: a seed is `completed` + score >= `DEFAULT_SEED_THRESHOLD` (8), a dislike is `dropped` or score <= `NEGATIVE_SCORE_THRESHOLD` (5), so **213 of the live store's 567 completed titles teach the engine nothing at all** — a larger population than the whole dislike set (163). Folding them in as a weighted soft band (completed, 6-7, weight 0.25 / 0.5 / 1, `valueRates` skipping `w <= 0` so the baseline stays byte-identical) moved `backtest-reco.js` barely and in both directions at three cutoffs: MRR of the held-out 8+ **+0.002 to +0.003** (0.0410→0.0442, 0.0500→0.0532, 0.0750→0.0770 at w=0.5), but `recall@10` **identical at all three**, `recall@50` down 1 at two of them, the median rank moving both ways, and **0-2 of the top 20 cards changing**. MRR up with the top of the feed unmoved is the same split the two audit changes above were rejected on. Three further findings make it a no:
- **It does not do the thing it is for.** The held-out titles the owner went on to score 6-7 do not sink — their own MRR is flat (0.0216→0.0206) and their `recall@25` *rises* from 5 to 6 at two cutoffs. Worth knowing that this near-miss is the base rate rather than an accident: at the 2026-04 cutoff the top 50 held 13 future-8+ **and 10 future-6-7**.
- ⚠️ **It makes the motivating case WORSE, because a rate-based penalty can be weakened by widening it.** *Eden of The East* (`a_4180`) — the top-5 card that prompted the question, finished at 6 — goes **#5 → #3 → #2** as the band's weight rises: `rejection` is a share-of-mass rate, so growing the set from 79 to 227 titles dilutes the per-value rates the real drops had concentrated, and Eden's own value falls 0.110 → 0.071.
- **The band is a diluted copy of the dislike profile, not new information.** Against the 8+ set it measures cosine **0.970** on genre and **0.967** on tags (the drops: 0.936 / 0.926), only ~15% of its mass survives the netting, and what survives is the list the drops already supply at twice the magnitude — `Comedy 2.0 · Romance 1.6 · Isekai 1.4 · School 1.4 · Ecchi 1.2` against `Comedy 4.0 · Romance 3.8 · Slice of Life 1.5 · Ecchi 1.4`. Which is this section's own thesis measured: a 6 is a verdict on the writing, and no catalog field encodes it.

⚠️ **Do not mistake that MRR bump for "rejection is too strong" either** — measured in control, `rejection: 0` does NOT reproduce it (0.0410→0.0413, 0.0500→0.0493, 0.0750→0.0738), so the band genuinely reshapes the negative profile, just not usefully. And the term it was reaching for is a different one: Eden scored **85% crowd** (`crowd` 0.918 + `anilistCrowd` 0.468 of a 1.62 net score, every metadata source under 0.11, its two top backers *Mirai Nikki (TV)* at 74 and *Zankyou no Terror* at 27), so no content-profile change can move a crowd-driven card at all. The lever for that class of near-miss is the owner's own **seed mute**, which is exactly why that annotation exists and why no harness can grade it.

### « Ignorer » — one control on a feed card, and it moves no ranking

`user/reco_ignored.json`, a bare `string[]` of canonical ids, store
[reco/ignored.ts](src/lib/reco/ignored.ts) (filed in `reco/` for `seedMutes.ts`'
reason — an engine annotation off the seven-slice join, so a write here cannot
change an assembled row). An ignored title keeps its score and status, keeps
counting in `/stats`, stays in its boxes, stays in the main list; all it loses is
the right to be shown as a recommendation. Route is
`POST`/`DELETE /api/anime/recommendations/ignore/[id]`, body-less — there is one
verdict to record — and the review-and-undo list is `?rev=1` (« Ignorés »).

⚠️ **It replaced the 👍/👎 thumbs, and the removal was measured.** « Bonne
pioche » / « Pas pour moi » asked a PREDICTIVE question — *will you like this
title you have not watched?* — which is the one thing the owner cannot answer:
before watching there is nothing to judge, and a title they have started has
already left the feed as already-seen. The live store agreed, flatly:
`user/reco_feedback.json` held **2 entries after fifteen months**, both `down`,
written the same day. So the `feedback` source scored a flat 0 on every candidate
the feed ever ranked, the 👍-as-crowd-seed path never once fired, and the 👎 fold
added 2 titles to a 163-title dislike set. Removed with it: the `feedback`
`RecoSource` and its slider, `TUNING.GENRE_WEIGHT`/`STUDIO_WEIGHT` (they served
only that profile), `TUNING.FEEDBACK_SEED_WEIGHT` and both crowd loops' seed
fallback, the `downIds` parameter threaded through
`buildDiscriminativeProfiles`/`discriminativeProfilesBuilder`, and the `rev=up` /
`rev=down` pair. ⚠️ Do NOT read any of that as evidence that hand-labeling fails
— « Mes boîtes » is the same owner labeling hundreds of titles happily, because a
box asks a RETROSPECTIVE question about shows already watched. It is evidence
that *pre-watch* labeling fails, which is the same finding the boxes section
already records about the thumbs.

⚠️ **It is NOT `user/hidden.json`**, and the two must not be merged. A hide takes
a title out of the catalog list — "I do not want this in my app". An ignore is
scoped to the reco surfaces: the title stays browsable, searchable and
filterable. Collapsing them would make dismissing one feed card quietly delete a
row from `/`.

⚠️ **It asserts nothing about taste**, which is the whole point and the owner's
own requirement. Nothing an ignore writes may reach the dislike profile — that
set is decided by WATCH HISTORY alone (dropped, or scored <= 5). Re-wiring the
ignored set back into `buildDiscriminativeProfiles` is the one "obvious
improvement" here, and it would break the promise SILENTLY: dismissing a card
would start penalizing everything resembling it, with nothing on screen to say
so. Pinned from the floor in
[tests/reco/scoring.test.ts](tests/reco/scoring.test.ts) — an unwatched title
feeds neither profile. It is also `seedMutes.ts`' design rule on the candidate
side: subtracting a disliked set's crowd edges was built, measured monotonically
worse at all three cutoffs and reverted (see the ⚠️ above), because that
neighbourhood correlates with the positive one and cancels `crowd`.

**The exclusion is every reco surface, not just the feed** — `computeFeed` (both
pools), `computeAnchored` (so `/mix`, « Plus comme ça » and the box recos tab),
the « Recommandé » mark's eligibility and the reco-profile preview's pool. That
is the `RatingIntent` reading, not the already-seen one: an ignore is the owner
saying *stop putting this in front of me*, which holds however narrow the pool
is, so it sits beside `hidden` rather than behind `excludeSeen`.

**The card's button is `secondary`, not `primary-negative`.** The control says
nothing about the show, and dressing it as a verdict is exactly what made the old
👎 read like one. ⚠️ Ignoring drops the card **client-side** rather than
refetching — the opposite of a seed mute, and for a stated reason: an ignore
changes nothing about how the other candidates score, so re-ranking the whole
feed would move cards the reader was not acting on.

**The MCP cannot write it** — `addIgnored` / `removeIgnored` are in
[eslint.config.mjs](eslint.config.mjs)' MCP write-block list, `addSeedMute`'s
objection in weaker form (a subtraction the owner sees only as an absence).

The legacy pure-hide `user/reco_dismissed.json` was **already gone** before this
— kept read-only "so dismissed titles stay excluded", but no such file existed on
the live store, so the exclusion and its MAL-keyed lookup were dead weight.

### « Vu grâce à la reco » — the one thing no harness can reconstruct

`user/reco_credit.json`, `{ canonicalId: { at } }`. Pure half
[reco/recoCredit.ts](src/lib/reco/recoCredit.ts) (client-safe), `fs` half
[reco/recoCreditStore.ts](src/lib/reco/recoCreditStore.ts) — `markHistory.ts` /
`markHistoryStore.ts`'s split, and `seedMutes.ts`' filing: an engine annotation
off the seven-slice join, so a write cannot change an assembled row. Route is
`POST`/`DELETE /api/anime/animes/[id]/reco-credit`, read by
`node scripts/probe-reco-credit.js`.

**Why it exists.** `scripts/backtest-reco.js` grades the engine on "titles the
owner went on to complete and score >= 8" — which scores a lucky ranking exactly
like a causal one. Nothing in the store says *the feed is why I watched this*,
and nothing can work it out afterwards. Same argument `markHistory.ts` makes for
the mark, and the gap `probe-marks.js` already names ("a ★ is more likely to be
started").

⚠️ **It is EVALUATION data and must never become a ranking input.** Three
reasons, in order of force:
- **It is circular.** A title watched BECAUSE the feed ranked it high is by
  construction one the feed already liked; weighting it feeds the engine's prior
  back into itself and the ranking narrows onto what it already surfaces.
  Structurally the mirror of the negative-crowd-seeds experiment — there the
  signal was not orthogonal to `crowd` and CANCELLED it (r = +0.34); here it is
  not orthogonal either, so it AMPLIFIES.
- **The label can only exist on titles the feed surfaced**, so it says nothing
  about what the feed MISSED — the error that actually matters.
- **No volume, and the useful part is redundant.** Measured: 41 scored
  completions in 2023, 43 in 2024, 79 in 2025 (2026's 191 is inflated by SIMKL
  import dates). A third of that is ~15-25 rows a year against **322** seeds —
  and the ones worth learning from are scored >= 8, hence already seeds.

⚠️ **ONE control, one meaning, every surface** — feed card and detail page fire
the same route and write the same thing. An earlier design had two buttons, the
card's capturing a `recoMeta` snapshot the detail page could not; it was dropped
because it made "the same button" behave differently depending on where the
owner happened to be, and in practice the detail page IS the common path (two
episodes in, the title has already left the feed on `SEEN_STATUSES`). The
snapshot that design wanted is a separate, optional future piece — a daily
impression log written by the cron, `affinity_marks.json`'s exact shape, which
the flag would JOIN against instead of capturing. Nothing here blocks it.

**Two behaviours that look like oversights and are not.** The card does **not**
move on a click (unlike « Ignorer »): the flag records the past rather than
changing what should be shown, and a card vanishing mid-playlist would both lose
the reader's place and read as a dismissal. And `addRecoCredit` is ⚠️ idempotent
**on the date** — re-crediting keeps the first `at`, because that date is the one
unrecoverable field here and overwriting it would turn an old pick into a new one
in every per-period count.

**What the probe reports**, and the three readings that keep it honest:
- ⚠️ **« jamais lancé » is the bucket not to look away from.** It exists only
  because the flag can be filed before watching. Joining the credit map against
  the watched list — the obvious tidy-up — measures the feed on the titles it
  succeeded with, which is survivorship bias and makes it look perfect. Pinned.
- ⚠️ **The control is contaminated, in the feed's disfavour.** « autrement » is
  titles found alone PLUS every pick the owner forgot to flag, and a forgotten
  pick drags it UP — so a credited-vs-other gap is a LOWER bound. Do NOT "fix"
  this by reading an absent flag as "found alone".
- **It starts empty**, like the mark history: a row needs a pick, weeks of
  watching, then a score. First useful numbers a season or two out.

**The MCP cannot write it** — `@/lib/reco/recoCreditStore` is in the MCP
write-block list. `deleteBox`'s objection rather than `addSeedMute`'s: nothing
ranks on this, but it is the owner's own statement about their own behaviour and
a model inventing one would corrupt the only yardstick the engine has.

### « Ne plus partir de ce titre » — seed mutes

A durable set of canonical ids that stop acting as SEEDS, in `user/seed_mutes.json`
(a bare `string[]`, beside `hidden.json` / `reco_ignored.json` / `rating_intent.json`).
The title keeps its score, keeps counting in `/stats`, stays in its boxes and stays
excluded from the feed as already-seen — all it loses is the right to project crowd
edges and to feed the positive taste profile. Store is
[reco/seedMutes.ts](src/lib/reco/seedMutes.ts), filed in `reco/` for `ignored.ts`'s
reason: it is an engine annotation, off the seven-slice join, so a write here cannot
change an assembled row and does not invalidate the row cache.

**It removes a term from the sum; it never adds a negative one**, and that is the
whole design. Measured on the live store, three titles (Kimi no Na wa, Koe no Katachi,
GITS) were the PRIMARY backer of 5 of the top 20; muting them dropped that cluster
(Kimi no Suizou #2 → #291, Kokoro ga Sakebitagatterunda #7 → out of the top 300,
Byousoku 5cm #15 → #165) and moved nothing else. The two shapes NOT to reach for:

- ⚠️ **Subtracting a disliked set's crowd edges** is the negative-crowd-seeds
  experiment that was built, measured monotonically worse at all three cutoffs and
  reverted (see the ⚠️ above) — it cancels `crowd` rather than adding signal. A mute
  has no such failure mode because it asserts nothing.
- ⚠️ **An "anti-box" folding these titles into the `rejection` profile is
  arithmetically a no-op.** The titles worth muting are high-scored completions, so
  they sit in `likedAnimes`; `buildDiscriminativeProfiles` nets each side's rate
  against the other, so their genres, studios and T1 staff cancel to ~zero. Removing
  them from the positive side IS the mute.

⚠️ **The gate lives in TWO places and neither is redundant.** `getSeeds()` covers the
ranking's taste profiles AND `refresh.ts`'s fetch from one filter (the seed definition
is one function) — but `computeFeed` does not read `getSeeds` for the crowd
accumulation, it iterates `data.seeds` from the **cache**, whose edges were fetched
before the mute existed. So both crowd loops carry their own `continue`, and it sits
**before the threshold check**, so a muted seed is dropped whatever its score.
(It used to have to sit before a *branch*: a muted title that was also 👍'd would
fall through to the thumbs' seed fallback and keep seeding at
`FEEDBACK_SEED_WEIGHT`. That fallback went with the thumbs — see « Ignorer » — so
the ordering is now merely tidy rather than load-bearing. Keep it anyway: a
second way to become a seed would restore the hazard.) Verified by measurement —
0 of 704 topSeed attributions name a muted seed, in normal and niche mode.

⚠️ **`anchored.ts` deliberately does NOT honour it.** On `/mix`, `/boxes`' recos tab and
« Plus comme ça » the anchor is something the reader just picked; silencing it there
would be the annotation overruling an explicit choice. A mute is about what the feed
*starts from on its own*.

⚠️ **Any tally of "which seed dominates" must be WINDOWED to the top of the feed.**
Concentration is a top-of-feed phenomenon and washes out completely at full length:
live-measured, the leading seed holds 15% of the top 20, 8% of the top 50 and **1% of
all 968 candidates**, and over the full feed the titles actually crowding the top no
longer place in the top five at all. A whole-feed tally ranks the merely-prolific seeds
above the ones the reader is complaining about. `RecoSeedsSection` uses `TALLY_WINDOW =
50`; the MCP tallies the RETURNED slice and reports `seedInfluenceWindow` as the
denominator. Ordering is `leads` (candidates a seed is the strongest backer of) with
`appears` only as a tie-break — the two disagree exactly for a broadly-connected title
that is second on everything and decisive on nothing. Both rules are pinned in
[tests/mcp/seedInfluence.test.ts](tests/mcp/seedInfluence.test.ts).

**UI is two placements, both on `/recommendations`** — no URL key, since this is durable
state like `hidden.json` rather than view state. (1) A quiet ⊘ on the card's
« Recommandé par les fans de X » hint: that sentence IS the diagnosis, so the fix sits
on it. `AnimeCardView` takes `onMuteSeed` and the feed is the only caller. (2) The
« Sources » sidebar section — the seeds behind the visible feed, ranked by `leads`, with
the muted ones struck through below a divider carrying the ↩ undo. Muting **auto-expands
that section** (a card mute otherwise has no confirmation and its undo is collapsed out
of sight), and the collapsed header states the muted count so an old mute stays findable.
Write route is `POST`/`DELETE /api/anime/animes/[id]/seed-mute`, `hide.ts`'s shape for
`rating-intent.ts`'s reason — a `user/` annotation with no remote to fan out to.

**The MCP reads it and must never write it.** `recommend` honours mutes for free (it goes
through `computeFeed`) and reports `seedInfluence` / `seedInfluenceWindow` / `mutedSeeds`
so a model can state the concentration and *suggest* a mute. ⚠️ `addSeedMute` /
`removeSeedMute` are blocked **by name** in [eslint.config.mjs](eslint.config.mjs) — a
name block rather than a `WRITE_MODULES` pattern, which would take the readers down with
them. A mute silently changes every ranking that follows, so a model able to set one
would be tuning the answer it is about to give: the same objection that keeps ratings
read-only, and sharper than the boxes carve-out faced, since a box is a named object the
owner sees on `/boxes` while a mute is a subtraction.

⚠️ **`scripts/backtest-reco.js` will score a mute WORSE, and that is not an argument
against it.** The harness grades on titles the owner went on to complete and score >= 8,
so removing a genuine 8+ seed removes real predictive signal. The harness judges ranking
changes; a mute is not one — it is the owner overriding the ranking on purpose, the same
category as the `num_episodes` commitment knob that was rejected, but inverted: that one
was a guess dressed as a model change, this one is the owner speaking directly.

### « Seconde chance » — the feed's engine pointed at the DROPPED titles

A sub-view of `/recommendations` (URL key `sc=1`, button beside « Bonnes pioches » /
« Pas pour moi »), not a page: `computeFeed({ pool: 'dropped' })` runs the SAME seeds,
crowd edges, taste profiles, weights and seed mutes, and only swaps the eligible
population from "unseen" to "effective status `dropped`". So every sidebar knob keeps
its meaning, and the question becomes "which of my drops do the things I love point
at". `rev` wins over `sc` in the API; the page clears one when it sets the other.

- **Every drop is a candidate**, not only the crowd-edge targets (66 of 120 on the live
  store when this shipped). An unreached drop scores 0 on `crowd` and ranks on its
  metadata; hiding it would claim the crowd had judged titles it never mentioned.
  `isPrematureSequel`, hidden and « Ignorer » still exclude, as in the feed.
- ⚠️ **Leave-one-out on the netted pair is mandatory, not polish.** A drop is itself in
  the dislike set, so judged against the shared profile it partly penalizes ITSELF — a
  director credited on that one drop alone fires `rejection` at full strength on the
  very title that put them there, and the most distinctive drops sink for being
  distinctive. `discriminativeProfilesBuilder` (in `scoring.ts`;
  `buildDiscriminativeProfiles` is its no-omit call) computes the liked rates and the
  dislike list once and rebuilds only the dislike rates per omitted id: ~340 ms warm vs
  ~170 ms for the feed. Pinned in [tests/reco/scoring.test.ts](tests/reco/scoring.test.ts).
- **The cards carry « Ignorer », the same control as the feed** (`ignoreMode:
  'offer'`). It used to be a 👎-only pair — the 👍 was withheld because it made a
  title a crowd SEED and would have pulled the drop's neighbours into « Pour toi »,
  a verdict nobody gave, while the 👎 "changed no ranking and only removed the
  card". That last sentence is now simply what the single button does everywhere,
  so the special case is gone; undo is in « Ignorés ».
- **Two signals deliberately NOT used.** The owner's score on a drop (117 of 120 are
  scored, almost all 4-5, so it separates nothing) and time since the drop: 94 of 120
  carry a 2025-2026 SIMKL `watched_at`, which reads as import dates, not drop dates.
  Where a drop stopped IS shown — the « Abandonné » badge reads `· 3/12` on every
  surface, since 1/12 and 10/12 are different verdicts.
- **Unfalsifiable by design**: the titles the owner did resume and enjoy are now
  `completed`, so the store keeps no history to backtest against. Read the ranking,
  don't tune it against the harness.

### MAL sync

- `/api/anime/mal/sync` — lightweight personal list sync (updates `my_list_status` on existing anime only, never inserts)
- `/api/anime/mal/big-sync` — full seasonal sync, fetches 8 years of seasons + upcoming ranking via MAL API, SSE progress streaming
- `/api/anime/mal/historical-crawl` — GET returns crawl stats; POST runs a 5-season batch crawl going back to 1960. Uses a module-level lock to prevent concurrent runs. Cron-sync also calls this directly from lib after triggering big-sync.
- `/api/anime/mal/auth` — MAL OAuth (`login` / `status` / `logout` + the callback), one shape with `simkl/auth` and `anilist/auth`. It lived at the generic `/api/anime/auth` until 2026-07-25, from when MAL was the only provider; being the OAuth app's **registered redirect URI** kept it there, which is a one-time edit at https://myanimelist.net/apiconfig, not a reason to own the generic path. `getMalRedirectUri` derives the new path, so moving it again means re-registering again.
- `/api/anime/cron-sync` — cron-triggered, authenticated via `CRON_SECRET` header. Stays outside `mal/` on purpose: an external cron job on the NAS calls this exact path, and it spans **every** provider, not just MAL. See "Scheduled sync (cron-sync)" below for what it runs.
- `/api/anime/animes/[id]/refresh` (POST) — on-demand single-title refill from ALL THREE sources in parallel (MAL single-title GET merged over the local record, AniList force-refetch of tags+staff+banner+relations — by MAL id when there is one, by AniList id otherwise, so it works on a MAL-less title; SIMKL incremental sync). Each source is isolated/non-fatal; returns a per-source `{ mal, anilist, simkl }` outcome. Backs the detail-page `RefreshButton`.

### SIMKL integration (read-only)

A second, read-only personal-data source alongside MAL. SIMKL data lives in a lean side-file `personal/simkl.json` (env `DATA_PATH`), **keyed by canonical id**, storing SIMKL-unique personal fields (`SimklPersonalEntry`: status normalized to MAL vocabulary, score, progress, watched date, the `simkl` id, and the full cross-source `ids` crosswalk). It is **joined onto the record in `getAnimeForDisplay()`** exactly like `user/hidden.json`. MAL stays the **catalog** authority, but SIMKL is now the **personal-state** authority: see "Local cache authority" below.

- Sync is **one-way (SIMKL → app), personal library only** (statused anime), following SIMKL's two-phase model (`docs/simkl/apirules.md`): initial `/sync/all-items/anime` (plain — NOT `extended=ids_only`, which strips per-item status/rating/progress; the plain call already returns those plus full `ids` incl. `mal`, verified against a live account), then `/sync/activities` + `date_from` deltas, with `sync/simkl_checkpoint.json` holding the `anime.all` watermark. **Rating-only edits are a delta blind spot** (verified live 2026-07-06): a freshly-rated title does NOT appear in `all-items?date_from=…` even though its `activities.anime.rated_at`/`all` advanced — so the checkpoint also tracks `lastRatedAt`, and when it moves the sync falls back to a **FULL** `all-items` pull to capture the new score. Existing checkpoints predate `lastRatedAt` (undefined), so the first sync after this shipped does one backfilling full pull. Deletion reconciliation diffs `extended=simkl_ids_only` against the local store. Orchestration in [src/lib/providers/simkl/sync.ts](src/lib/providers/simkl/sync.ts); auth/state/watermark in [src/lib/providers/simkl/client.ts](src/lib/providers/simkl/client.ts); endpoints under `src/pages/api/anime/simkl/` (`auth`, `sync`). **Writes to SIMKL are limited to TWO narrow carve-outs, both user-initiated: a rating** (pushed from the Tier list board, see below) **and a removal from the list** (`removeSimklEntry`, `POST /sync/history/remove`, the SIMKL half of "clear status"). Nothing automatic ever writes to SIMKL — sync remains one-way SIMKL → app. Removal had to join: SIMKL is **first** in personal precedence, so clearing MAL + AniList while leaving SIMKL's entry would leave `getEffectiveStatus` still returning a status — a "clear" that visibly does nothing. ⚠️ SIMKL's `deleted` counter is **not an effect signal** (live-measured: removing an already-absent entry still answered `201 deleted.shows: 1` — it echoes the request); only `not_found` is meaningful, and only about whether SIMKL knows the title.
- **Discrepancy detection** is no longer SIMKL-specific — see "Local personal-data provider" below.
- **Auth is OAuth 2.0 ("AUTH V2", migrated 2026-12-19)** — SIMKL retires V1 around April 2027 (https://api.simkl.org/guides/migrating-v1-to-v2). Authorization code + **PKCE S256** (mandatory even for a confidential client) against `https://simkl.com/oauth2/authorize` / `https://api.simkl.com/oauth2/token`, client secret in the form body. The pure half (endpoints, PKCE, authorize URL, what a stored token means) is [providers/simkl/oauth.ts](src/lib/providers/simkl/oauth.ts), pinned in [tests/providers/simklOAuth.test.ts](tests/providers/simklOAuth.test.ts); the store, refresh and calls are in `client.ts`, whose `simklFetch(path)` / `simklPost(path, body)` supply the token themselves — refresh before expiry, and once more on a 401, single-flight. Callers never hold a token. ⚠️ **The scope must name `media:write`**: omitted or misspelt, SIMKL silently grants read-only and every rating / push-only list move answers `403 insufficient_scope`. ⚠️ **A V2 access token lives 7 days and that is routine** — `isSimklTokenValid` asks whether the REFRESH token (180 days, sliding, non-rotating) still works, not the access token's clock; reading it as a clock would turn SIMKL off weekly. A refresh answering `invalid_grant` stamps `revoked_at` and KEEPS the token, so /connections says « Session expirée » and the writers still try-and-report rather than silently skipping SIMKL. A **V2 app is a new registration** (new client id + secret; a V1 id answers `401 invalid_client`) and **V1 tokens cannot be exchanged**: a token without `refresh_token` is V1, keeps working until SIMKL shuts V1 down, and /connections flags it (`ProviderStatus.reconnect`: `legacyAuth`, also `clientChanged` and `readOnlyScope`). The token records the `client_id` it was issued to and every call names that one. Every POST is spaced at least 1.1 s after the previous one finished, in `client.ts` (`queuePost`) — SIMKL asks for a second between POSTs per user token; callers never sleep (the ad-hoc pause between status and rating in `writers.ts` went with it). Quotas in `docs/simkl/apirules.md`. Re-connecting revokes the previous V2 grant (each authorization is a new independent grant); disconnecting revokes too, best effort, after the local clear. Not built: the device/PIN flow (no redirect URI needed) — the fallback if SIMKL ever refuses a LAN `http://` redirect URI.
- ⚠️ **SIMKL's foreign keys are NOT trustworthy; its own id is.** SIMKL routinely files a chibi/short companion series' MAL id on the MAIN show's record, and the payload contradicts *itself* when it does — live-measured, simkl 1670325 `Youjo Senki II` reports `ids.mal` = 64577 (*Youjo Shenki 2*, the chibi) alongside `ids.anilist` = 135865 (the main show). `resolveCanonicalIds` looks up **mal → anilist → simkl, first hit wins**, which is right for MAL- and AniList-sourced payloads and wrong for SIMKL's: the main show's watch state landed on the chibi, and the merge loop then copied SIMKL's whole `ids` block onto it. Three titles were affected (Re:Zero *Break Time 4th*, *Youjo Shenki 2*, *Akuyaku Reijou … Mini*), each surfacing as a second watched anime carrying the main show's score — and `anilistPush`, the one automated write, recreated it on AniList every cron tick. Two guards, both in effect:
  - **`simklCrosswalkFor` in [store/slices.ts](src/lib/store/slices.ts)**: when SIMKL's own id is already anchored to a canonical record and its `ids.mal` names a *different* one, the anchor wins and **every contested foreign id is discarded** — the crosswalk handed to `resolveCanonicalIds` carries `simkl` (+ SIMKL's slug) and nothing else. Dropping `mal` is not optional: leaving it in makes the merge loop OVERWRITE the anchor record's real MAL id with the chibi's. Do NOT "simplify" this into reordering `resolveCanonicalIds` to simkl-first — that order is correct for the other two providers, and `buildSimklIndex` is first-hit-wins, so a simkl-first order over a *contaminated* registry is decided by key iteration order.
  - **`dropOrphanedEntries` in [providers/simkl/sync.ts](src/lib/providers/simkl/sync.ts)**: one SIMKL library item owns exactly one canonical record. An entry whose `simkl_id` is anchored elsewhere is dropped. It runs on **every** delta, not behind `removed_from_list` like the remote id diff — it is local and free, and the drift it repairs has nothing to do with a deletion; gating it there is what let the duplicates accumulate unseen. Anchored *nowhere* is left alone (a registry gap, not a duplicate).
  - ⚠️ **Neither foreign key is reliably the wrong one**, so do not "improve" this by preferring `ids.anilist`: on four other titles (`K-On!!: Keikaku!`, `Jiyi Guanli Ju`, `Lycoris Recoil: Friends Are Thieves of Time.`, `Parco x Ginga Tokkyuu Milky☆Subway`) it is `ids.anilist` that names the parent while `ids.mal` is right. The rule keys on SIMKL's own id precisely because it does not have to guess. Those four must stay untouched no-ops — they are the regression test.
  - The store damage already done is repaired by the one-shot `node scripts/fix-simkl-crosswalk.js <dataPath> [--dry-run]`, which finds any provider id bound to more than one canonical record and strips the contaminated block from the non-native holder. Idempotent.
- Deferred: MAL-internal discrepancies. (The SIMKL delta is wired into cron-sync since F1.) (Catalog-wide **tags** were originally planned as a SIMKL "big-sync" — superseded, see below: SIMKL's public API has no tags field or tag-filterable endpoint, verified against its live OpenAPI spec.)

### Local cache authority (personal-state precedence)

The architecture moved from "MAL-authoritative" to **local-cache-authority**: the merged local record is authority; MAL / SIMKL / AniList are interchangeable, absent-tolerant refill pipes. The user notes anime in SIMKL (SIMKL → MAL one-way), so **SIMKL is the authority for PERSONAL fields**, MAL the fallback.

- **The seam is three helpers in [src/lib/domain/animeUtils.ts](src/lib/domain/animeUtils.ts)** — `getEffectiveStatus` / `getEffectiveScore` / `getEffectiveProgress` (SIMKL-first, MAL fallback; `0`/`null` score = unrated). They are thin reads of the hydrated `record.personal.*` block — the actual SIMKL>MAL>AniList precedence lives in the hydration engine's `DEFAULT_PERSONAL_PRECEDENCE` (see "Canonical-id store" above), not in these three functions. **Every personal read used for filtering, seeding, or exclusion MUST go through them** — never read `sources.malPersonal` directly in those paths. This is atomic: a half-flip crashes the feed for a SIMKL-only completion that has no MAL entry (`getSeeds` no longer guarantees one). Routed spots: status + `unrated` filters (`api/anime/animes`), and in `reco/feed.ts` `getSeeds`, the seed live-weight, `seedW`, the rejection profile, and `isPrematureSequel`'s prequel lookup. Catalog fields (`mean`, genres, studios…) stay MAL-first — the helpers are personal-only. `computeDiscrepancy` deliberately still compares RAW per-provider slices (`sources.malPersonal`/`sources.simkl`/`sources.local` — it detects mismatches, not the effective value).
- **The list view reads effective too** (`AnimeCardView`'s status badge). This was once a deliberate deferral — the card carried an explicit "MAL status" label and surfaced other providers only via the discrepancy badge — but under local-record authority with MAL opt-in it made the main list the one surface that looked *empty* to a SIMKL-/AniList-/local-only user, while `/tier`, `/stats` and `/quick-rate` showed their data. Fixed (C1 — docs/DECISIONS.md). Per-provider detail still lives on the `DiscrepancyBadge`, which is where it belongs. **The optimistic overlay had to follow the read**: `index.tsx`'s post-commit patch now writes `record.personal`, not `sources.mal.my_list_status` — the old overlay was invisible to an effective read, and was skipped outright on a title with no MAL slice.
- **Crosswalk-on-record, now load-bearing.** `record.crosswalk` (`SourceIds`) is assembled from every pipe: MAL self-id + SIMKL's rich `ids` block (mal, anilist, anidb, kitsu, tmdb, imdb…) captured at sync + AniList's own `idMal`-resolved id (authoritative over SIMKL's occasionally-mirrored `anilist`). Unlike its pre-cutover description, this is **not** merely informational: `registry.json` persists exactly this crosswalk keyed by canonical id, and `resolveCanonicalId(s)` in [store/registry.ts](src/lib/store/registry.ts) reads/writes it on every sync to mint-or-resolve the canonical id — it is the identity spine the whole store hangs off (see "Canonical-id store" above). Existing SIMKL entries backfill `ids` on their next sync.

### Local personal-data provider (in-app rating, no external account)

A fourth personal source — the app's own — so the whole thing is usable with no MAL/SIMKL account, and so the write path generalizes to future providers (an AniList writer). See docs/DECISIONS.md for the rulings behind it.

- **Provider identity is two modules, split on client-safety** (D2 — docs/DECISIONS.md). [src/lib/providers/capabilities.ts](src/lib/providers/capabilities.ts) is the **declarative** half — `PROVIDER_CAPABILITIES`, a `Record<ProvenanceSource, …>` (so a missing row is a compile error) declaring what each provider *is and can do*. **Roles are keys** (`catalog?` / `personal?`) and **each role carries its own auth kind**: AniList's catalog role is `anonymous` — the tags/staff sync and bulk crawl need no account — while its personal role is `oauth+secret`. One auth kind per *provider* cannot say that, which is why it is per role. Static data only, no fs: React components may import it, and the Connections page renders from it (see below). [src/lib/providers/registry.ts](src/lib/providers/registry.ts) is the **runtime** half (server-only — it reads the auth files) and the only place the two compose. A third module, [src/lib/providers/status.ts](src/lib/providers/status.ts), joins the two plus the personal slices into **one status row per provider** behind `GET /api/anime/providers` — the uniform *read* the UI needs; the per-provider `auth` endpoints keep owning the OAuth *flows*, which genuinely differ.
- **One enablement predicate**: `isPersonalProviderEnabled(id)` in `providers/registry.ts` — token **presence, not validity** for an external provider, the settings for `local`. `hasWritableExternal()` and `canClearStatus()` are queries over it + the descriptors, never hand-read auth files, and **writers carry no `isEnabled` of their own**. The local provider is enabled by default iff `hasWritableExternal()` is false, so an existing MAL/SIMKL user is unaffected (`local` is then absent from the precedence list entirely and a stray slice entry is never consulted). Settings expose `localProviderEnabled` / `localPrecedenceMode` (`auto` | `localTop` | `localBottom`); the pure math is `resolveLocalPrecedence` in `domain/animeUtils.ts`. `providers/registry.ts` is its own module to dodge the settings↔simkl import cycle. ⚠️ **A disconnected external provider leaves the personal precedence too** (`connectedPersonalPrecedence`, pinned in [tests/domain/personalPrecedence.test.ts](tests/domain/personalPrecedence.test.ts)). Disconnecting clears the token and nothing else — `personal/simkl.json` stays on purpose, its `watched_at` being the only pre-log history (`getLastWatchedAt` reads the raw slice, so `/activity` keeps it). Left in the precedence, that frozen copy kept winning: the evening SIMKL was unplugged, « Abandonné » set on Elaina reached MAL and AniList and the app still showed SIMKL's « En cours 1/12 », with the nightly AniList push about to write it back.
- **SIMKL push-only (`simklSyncMode`: `twoWay` | `pushOnly`, /settings → SIMKL).** For after SIMKL stopped being the source of truth: the account stays connected but only to MIRROR the app's edits out. ⚠️ **Two predicates, on purpose**: `isPersonalProviderEnabled` (reads — precedence, discrepancies, cron, `enabled` on /connections) is FALSE for a push-only SIMKL, exactly like a disconnected one, so the frozen `personal/simkl.json` never wins again; `isPersonalWriterEnabled` (only `writers.ts` asks it) adds it back. In push-only the writer sends status (`POST /sync/add-to-list`, `SIMKL_LIST_FOR_STATUS`) then score — declared as `pushOnlyWrite` on the descriptor, progress stays out — and never touches the local slice (write or removal), which stays the pre-log history. `performSimklSync` is a noop in that mode, gated inside it so no caller can pull. `hasWritableExternal` counts READ-enabled providers, so a push-only SIMKL alone still leaves `local` on to hold the state. The SIMKL status write is not live-verified yet: `[simkl-rating]` logs every request/response.
- **Writes go through a registry**, [src/lib/providers/writers.ts](src/lib/providers/writers.ts): each `PersonalWriter` has `writeLocal` (sync) / `writeRemote` (async) — enablement is NOT a writer concern, the registry filters on `isPersonalProviderEnabled` — and `writePersonal(canonicalId, patch)` runs **every** local-authority write before **any** remote push (structurally encoding local-cache-authority), then fans the remotes out serially (SIMKL's 20s write-lock). It returns `{ found, outcomes: Record<providerId, WriteOutcome> }` — both `rating.ts` and `personal.ts` (`PUT /api/anime/animes/[id]/personal`, renamed from `mal-status` — a route fanning out to every enabled provider cannot be named after one) are collapsed onto it. **The patch is narrowed per provider from `supportedDimensions()` before either pass**, so a writer never checks its own capabilities: SIMKL is score-only *by declaration*, and the status/progress it cannot take come back as `WriteOutcome.unsupported` (plus `skipped` when nothing applied) instead of the bare `ok: true` that used to render as a success (D1). `ok` stays true for a discard — it is a **partial** write, not a failure, and the UI must distinguish the two (`PersonalStateEditor` shows a muted note; the red list is failures only). - **`PersonalPatch.status = null` is a REMOVAL, not a status write**, and it is the one path that inverts the ordering above. Every provider models "no status" as deleting the whole list entry (taking score and progress with it), so each `PersonalWriter` also has `deleteRemote` / `deleteLocal`, and `writePersonal` routes `status: null` to `deletePersonal` **before** any narrowing — removal is not a *dimension*, so SIMKL's score-only `write` declaration does not exclude it. All four providers now declare `personal.clearStatus`, so `canClearStatus()` is true on a normal multi-provider install and the detail-page control is no longer local-only.
  - **Remote first, and the local slice dropped only for providers whose remote confirmed.** The opposite of every other write here, for a specific reason: a local entry deleted while the remote survives does not persist as a visible discrepancy — it **silently reverts**. `importAnilistPersonalList` full-replaces `personal/anilist.json` (on the refresh button and every cron tick) and MAL's list sync rewrites `my_list_status` on existing entries, so the next sync restores the status the user just cleared, after the UI said it worked. A visible discrepancy would be the better failure. Do NOT "fix" this back to local-first.
  - **The three providers agree on nothing, so each writer normalizes its own "already gone"** (all live-measured): MAL's DELETE is **idempotent** (200 on an absent entry), AniList's second delete is **400** `"The selected id is invalid."`, and SIMKL's `deleted` counter reports 1 either way. `deleteAnilistEntry` also treats a stale/absent entry id as success — AniList's list-entry id is a *different id space* from the media id, rides free on `MediaListCollection` into `AniListPersonalEntry.entry_id`, but goes **stale** after any delete/recreate, so it is a hint with a live `MediaList(userId:, mediaId:)` fallback.
  - `personal.ts` **rejects `status: null` combined with `score`/`progress`** (400) rather than discarding them — the removal leaves nowhere for them to land.
- **The bootstrap surface** is [PersonalStateEditor](src/components/anime/PersonalStateEditor.tsx) on the detail page — the one control that takes an *unstatused catalog title* to statused + scored. It has to exist: the tier board only fetches already-statused titles and the reco feed needs completed+scored seeds, so a fresh local-only install renders empty everywhere else. No auto-complete on rating (that's /quick-rate's idea, not this page's).
- **Discrepancy detection is N-provider**, [src/lib/providers/discrepancy.ts](src/lib/providers/discrepancy.ts) (client-safe/pure, the old `simklCompare.ts`): `computeDiscrepancy(states)` takes a `Partial<Record<ProvenanceSource, ProviderPersonalState>>` and reports a per-provider map + which dimensions `disagree`. The map is built from the RAW slices by `buildProviderStates` in [src/lib/providers/personalState.ts](src/lib/providers/personalState.ts) — **the same per-provider extractor table hydration uses**, so all four providers (MAL, SIMKL, AniList, local) participate and a provider cannot be added to one path without the other. **A provider participates iff it appears in the resolved `personalPrecedence`** — one enablement predicate, not one per surface. Two rules worth knowing: differing progress where every present provider has watched all of **its own** total is not a disagreement (MAL 12/12 vs SIMKL 13/13); and **presence is deliberately asymmetric** — only "present somewhere, absent from the **anchor**" flags, because the anchor is the user's reference list while the others are subset feeds, and a symmetric rule would flag most of the list. The anchor is **one** provider, `presenceAnchors(precedence)` in `providers/capabilities.ts`: the first `listCoverage: 'full'` provider in the resolved precedence (MAL where connected, else AniList, else none — never both, which measured 430 of 671 titles flagged). `buildProviderStates` marks it `anchor: true` **and gives it a state even when it holds no entry** — a missing entry is the whole point of a presence split, so it cannot be represented by omission (this is what H1 accidentally broke: post-split `personal/mal.json` holds only statused titles, so presence detection silently stopped firing altogether until A2). The flag rides on the state rather than being an argument so `computeDiscrepancy` stays a pure function of what it is handed — the discrepancies page re-runs it client-side over a *filtered* subset of the same states. Surfaced by `DiscrepancyBadge`, the `discrepanciesOnly` (`disc`) URL filter, and the [discrepancies page](src/pages/discrepancies.tsx), which renders the **grouped long format** (one sub-row per provider under each anime) so a new provider costs a row, not a column.

### Rating intent — « À revoir » / « Sans avis », and NOT a sixth status

Two answers to "why is this completed title unscored": `rewatch` (« À revoir » —
seen long ago, rewatch before committing a score) and `no_opinion` (« Sans avis »
— seen, forgotten, will not rewatch). Stored in `user/rating_intent.json`,
joined onto the row as `AnimeRecord.ratingIntent` exactly like `hidden`.

- ⚠️ **Deliberately not a sixth `UserAnimeStatus`, and it must not become one.**
  That union is MAL's five-value vocabulary: every provider's slice is normalized
  onto it at write time and every `PersonalWriter` pushes it back out. A sixth
  value is unrepresentable outward (MAL's API rejects it) and would force all
  four writers to invent a mapping. Both intents ARE `completed` to every
  provider — `personal.status` is untouched — so `/stats`, `/catch-up`'s anchor
  rule, the reco seeds and every provider write behave exactly as before. What
  the annotation adds is a local judgement no provider has a field for, which is
  why it lives in `user/` beside `hidden.json` and `reco_ignored.json`, off
  personal precedence entirely, and never reaches `writers.ts`.
- **It REPLACES the status wherever the status is a chip**, via the one function
  `getStatusFilterKey` in `domain/animeUtils.ts` — the status filter, the card
  badge and the credits page all key on it. Replacement rather than addition is
  what keeps the filter a **partition**: a title marked « À revoir » answers to
  that chip and no longer to « Terminé », the same way an unstatused row answers
  only to `not_defined`. Additive semantics would leave « Terminé » returning the
  whole pile and the two new chips narrowing nothing. `ALL_STATUSES` in
  `url/animeParams.ts` is that partition, exported so the sidebar, the credits
  page and the URL codec cannot offer different sets (three transcriptions of it
  had already drifted); codes are `r` and `o`.
- **Two surfaces clean themselves for free, and that is the payoff.** The
  `to_rate` preset ("completed shows you haven't scored yet") and the tier
  board's « à noter » tray both select on status, so a marked title drops out of
  each with no code — the tier board fetches four statuses and the intent is no
  longer one of them. Recovery is the `rewatch` chip on `/`, or scoring it on the
  detail page.
- **It is meaningful only while the title is unrated**, and that is enforced
  twice on purpose: `writePersonal` clears the intent on a real score write
  (score `0` is an un-rating and leaves it alone), and `getRatingIntent` ignores
  a stale entry on read, so a rogue writer can never surface one.
- ⚠️ **Marking an UNSTATUSED title completes it**, through the normal writer
  fan-out, because both intents assert "I have seen this" and
  `getStatusFilterKey` would otherwise answer `rewatch` for a row no provider
  believes was ever watched. Measured on the live store when this shipped:
  completed-and-unrated was **1 title of 26,721**, so this — not the tray — is
  the path that actually gets used. A title that already carries a status keeps
  it: overwriting a deliberate `dropped` would be the annotation deciding
  something it was never asked about.
- Set from `PersonalStateEditor` on the detail page (the row appears only when
  the question exists: unrated, and completed or unstatused), through its own
  `PUT /api/anime/animes/[id]/rating-intent` — its own route because this is not
  a `PersonalPatch` dimension and has no remote to fan out to, so it takes
  `hide.ts`'s shape rather than `personal.ts`'s. Also set by dragging on the
  tier board, which is the bulk surface — see below.
- **Excluded from every recommendation surface.** `computeFeed` and
  `computeAnchored` both drop an intent-marked title. In `anchored.ts` the check
  sits with `hidden` and « Ignorer » and is ⚠️ **deliberately NOT behind `excludeSeen`**:
  "Plus comme ça" keeps seen titles on purpose (its pool is ~25 edges and
  dropping them would gut the block), but an intent is not a watch status — it
  is the owner saying *stop putting this in front of me*, which holds however
  small the pool is. Verified by measurement rather than by reading, since the
  feed path's exclusion is otherwise indistinguishable from the plain
  already-seen one: marking a statused-unrated title removed it from an anchored
  pool, 13 → 12, with every other candidate intact. Both lines are stated rather
  than left implicit — an intent's status is `completed`, so relying on that
  would make the guarantee an accident of `completed` being in `SEEN_STATUSES`.

### "/quick-rate" — franchise-bulk rating

A third rating surface, separable from localRating: one score fanned out over a whole **franchise**, and "just put a score, it counts as watched". Route `/quick-rate` with its own [useQuickRateUrlState](src/hooks/useQuickRateUrlState.ts), composing the sidebar sections like `/tier` does.

- **Franchise = connected component of the relation graph**, [src/lib/domain/franchise.ts](src/lib/domain/franchise.ts) (pure). Edges are undirected and restricted to sequel/prequel/side-story/parent — `alternative_version`/`other`/`spin_off` are excluded on purpose, because one bad merge sends a bulk score to the wrong show. Edge resolution is `domain/relations.ts`' job (see "Canonical-id store"); this module only walks what it returns, so the franchise filter matches **one** vocabulary and `PARENT` arriving as `parent_story` is not a special case here.
- **The relation data comes from AniList, not MAL.** MAL returns `related_anime` only from its single-title *detail* endpoint — its list/seasonal endpoints omit it, so a crawled catalog has relations for almost nothing (46 of 25,370 when this shipped). `AniListMetaEntry.relations` (`AniListRelationEntry[]`, ANIME targets only — an `ADAPTATION` edge's `idMal` is the *manga's*) is fetched in the SAME batch query as tags/staff/banner and backfills on the `undefined` signal, so populating it is one "Sync AniList Metadata" run. MAL edges are still unioned in. Each edge stores **both** ids (`idMal` optional, `id` = the target's AniList id) and `resolveRelations` tries MAL-first then AniList — keying on `idMal` alone silently dropped every edge into an AniList-only title.
- **Scope is the whole catalog, unstatused titles included** — the one hard difference from the tier board (statused-only), because the unseen seasons of a franchise are exactly what you want to sweep. That volume is why [api/anime/quick-rate](src/pages/api/anime/quick-rate.ts) does the grouping AND a lean projection server-side (never ship 25k `AnimeRecord`s), and why **filtering refetches** instead of running client-side. The narrowing filters select *seeds*; each seed then expands to its whole franchise — **except media type, which also re-applies to members**, because it answers "what kind of entry do I rate at all" rather than "which franchise", and a TV-only watcher must not have "set all" score the franchise's movies. Component index is cached on the row-cache array's identity; output is **paginated** 20 groups per page (`page` query param, `p` URL key), since no filter combination narrows ~25k titles to one screenful and the old 60-group cap simply hid the remainder.
- **Rating auto-completes here and only here** (`{score, status:'completed', progress: numEpisodes}`, progress omitted when the episode count is unknown). Page-scoped and opt-out-able via the `ac` URL key — a deliberate score-only edit on the detail page or tier board is never hijacked. Writes reuse the tier board’s serial queue over `PUT …/personal` → `writePersonal` (not score-only `rating`), optimistic with revert and per-provider failure badges.

### AniList tags + staff integration (read-only, no auth)

A third, read-only catalog-metadata source, added after confirming SIMKL's public API doesn't expose tags (only `genres`, which duplicates MAL). AniList's GraphQL API (`https://graphql.anilist.co`) is public/anonymous and exposes a rich tag taxonomy (`name`, `rank` 0-100 relevance, `category`) **and staff credits** (`role` + staff `id`/`name`) directly queryable by MAL id (`Media(idMal: Int, type: ANIME)`), so — unlike SIMKL — no id-resolution step is needed.

- **One transport for every AniList call**: [src/lib/providers/anilist/client.ts](src/lib/providers/anilist/client.ts) owns the endpoint, the ~2.1s throttle (~28 req/min, under AniList's degraded 30/min limit; normally 90/min), the one-shot `429`/`Retry-After` retry, and the optional Bearer header. **The throttle is a single module-level slot allocator, and that is the point** (docs/DECISIONS.md): the meta sync, cast sweep, catalog crawl, personal import and push sweep each used to carry a private copy of it, so any two running at once each respected 28 req/min while together exceeding the ceiling. Every AniList request in the process now queues on the same clock, and the sweep loops carry no `setTimeout` pacing of their own. Three entry points because the callers genuinely disagree about what an error is: `anilistQuery` (strict — HTTP or GraphQL errors throw; what the sweeps want), `anilistFetch` (raw envelope + status, for `cast.ts`, which reads a 404 as "AniList doesn't have this title"), `anilistGraphQL` (authenticated envelope passthrough, since AniList reports business errors in `errors` under a 200). **The queries stay with their callers** — the `Page.media`-vs-aliased-`Media`, one-id-filter and complexity-ceiling constraints below are per query, and `client.ts` knows nothing about them.
- Storage: `catalog/anilist.json` (`AniListMetaEntry`, keyed by canonical id), joined onto the record in `getAnimeForDisplay()` exactly like `personal/simkl.json`. Holds `tags`, `staff` (`AniListStaffEntry[]`, top-50 by relevance — two aliased pages of 25, AniList's per-page hard cap), `banner_image` AND `relations` (the franchise graph — see "/quick-rate" above). The latter two are optional and **a `undefined` field is the backfill signal** — that exists to keep the sweep *incremental* (it queues only what's missing), not because a from-scratch re-sync would be too costly. Adding a field the same way is the cheap move; making one required and re-running the whole sweep is also fine. `banner_image` is therefore written as an explicit `null` when AniList has none (common), so an absent banner never re-queues forever.
- Sync: [src/lib/providers/anilist/sync.ts](src/lib/providers/anilist/sync.ts)'s `performAnilistMetaSync()` fetches **tags + staff + bannerImage in one query per batch** (`Page(perPage:50){ media(id_in:$ids){ bannerImage tags … staffPage1: staff(sort:RELEVANCE, page:1, perPage:25){ edges{ role node } } staffPage2: staff(…, page:2, …) } }` — verified live to stay under AniList's query-complexity ceiling; `bannerImage` is a scalar and costs nothing, but staff must stay nested in `Page.media`, NOT an aliased `Media`, which null-bombs on any miss). **Incremental**: queues titles with no entry OR an entry lacking `staff`/`banner_image`/`relations` (so those backfill onto already-tagged titles). Gracefully skips ids AniList doesn't have.
  - **Staff depth is pages, not a perPage number**: 25 is AniList's hard cap on that connection (asking 50 returns 25), so depth only comes from more aliased pages. Aliasing a *connection inside* `Page.media` is fine and is a different thing from the aliased-`Media` null bomb — verified live, every sampled title populated both pages. The cap was 15 until 2026-07-25, which truncated 35% of the ~19k entries and cut real credits: AniList's RELEVANCE sort is only loosely importance-first (on AniList 8407, Theme Song Composition and Art Setting rank *below* per-episode key animation, at 30-35). Titles fully covered, measured over a 200-title sample of the live store: 67.5% at 15, 75.0% at 25, **84.5% at 50**. **Never read `staff.pageInfo.total` on page 1** — it reports a placeholder (500/lastPage 20 for a title that has 40); only the last page's pageInfo is truthful.
  - Raising the cap does NOT refill an existing store — `selectMetaTargets` queues on `staff === undefined`, and 15 credits look complete. `scripts/refill-anilist-staff.js` strips `staff` off every entry to re-arm that signal; then the normal sweep refills at no extra request cost (the widened staff rides the same query). That is the posture's delete-and-repull, not a version field on the entry.
- **ONE id space: AniList's own** (E8 — docs/DECISIONS.md). Every AniList query here — `TAGS_QUERY`, `CATALOG_BY_ANILIST_QUERY`, `RECS_QUERY`, `cast.ts`'s `CAST_QUERY` — filters on `id`/`id_in`, and `selectMetaTargets` scans the **registry** (not the MAL catalog slice — that scan could not even *name* a title MAL doesn't know) taking each title's AniList id. `idMal` is still SELECTED, as AniList declaring its own crosswalk; it is never a query key. **No AniList id in the crosswalk ⇒ AniList does not enrich that title** — and that costs nothing, because a title without one is precisely a title AniList never returned, so the old `idMal_in` route was guaranteed to miss. It cost ~122 requests a run that never converged. Coverage there is the **season crawl's** job: `syncAnilistDiscovery` in cron-sync runs a bounded current-season crawl before the sweeps so new MAL titles gain an AniList id, and `performAnilistBulkCatalogCrawl` is the depth tool. **A batch still carries exactly one id filter** — AniList applies a supplied-but-null argument as a real filter (see `cast.ts`), which is a hazard `id`-only avoids by construction rather than by discipline. The one surviving `Media(idMal:)` is `resolveAnilistMediaId` in `anilist/write.ts`: that is crosswalk *resolution for a write*, and refusing it would drop a user's rating rather than skip a metadata refill.
- `banner_image` is AniList's landscape key art — the one catalog field MAL has no equivalent of. The anime **detail page uses it as a full-page fixed backdrop** (crisp, at natural width, anchored top, masked into a blurred ambient fill of the same image + a grain layer). When it's null the page falls back to the portrait poster, which plays the ambient role only — a portrait cover-cropped to a wide viewport is a meaningless band, so it's blurred hard. All the tuning knobs are CSS vars on `.backdrop` in [src/pages/anime/[id].tsx](src/pages/anime/[id].tsx). The `.section` panels are deliberately translucent (incl. [MoreLikeThis.module.css](src/components/anime/MoreLikeThis.module.css), which carries its own copy of that style) so the backdrop reads through them. Triggered via "Sync AniList Metadata" on the Connections page (`POST /api/anime/anilist/meta-sync`, fire-and-forget like `big-sync`); progress via `appendLog('anilist-meta-sync', …)` polled by the connection log panel, not SSE.
- Reco sources: `anilistTags` AND `anilistStaff` are `MetaField`s (these two keep the `Tags` name — they really are tag- and staff-specific, and `anilistTags` is persisted in the URL weights param) in [src/lib/reco/scoring.ts](src/lib/reco/scoring.ts), both following the exact `genre`/`studio` IDF-weighted-affinity pattern (tags = plain tag-name list; staff = stable AniList staff `id`, so a shared director/composer is a rare, strong signal; `role` feeds the "Pourquoi?" explain). Neither folds AniList's `rank` into scoring yet. Both ship at weight `0` by default in [src/lib/reco/weights.ts](src/lib/reco/weights.ts) until a sync has populated coverage.
- **AniList crowd recos** (`anilistCrowd` source): a SECOND crowd source alongside MAL's `crowd`, NOT a taste-profile source. `fetchAnilistRecommendations()` in [sync.ts](src/lib/providers/anilist/sync.ts) queries the `Media.recommendations` connection for the same seed set (`Page(perPage:50){ media(id_in:$ids){ id recommendations(sort:RATING_DESC, perPage:15){ edges{ node{ rating mediaRecommendation{ id idMal } } } } } }` — kept as its OWN query, not stacked on the tags+staff one, to stay under the complexity ceiling; verified live). **Each edge carries BOTH ids** (E11): selecting only `idMal` threw away AniList's own identifier for a title AniList had just handed us, which dropped every rec AniList couldn't map to MAL — exactly the AniList-only titles a keyless install exists to surface — and forced hydration to ask AniList *back* by MAL id. The refresh resolves each edge to a canonical id at ingest (AniList id first, MAL id second), so an AniList-only rec is now a first-class candidate. Unlike SIMKL, whose `users_recommendations` carry only a `simkl` id — which is why SIMKL crowd recos were NOT adopted. Fetched during `performRecommendationsRefresh` (after MAL suggestions), stored in `RecommendationsData.anilistSeeds` (parallel to `seeds`, keyed by seed canonical id; `num` = AniList net `rating`). In `computeFeed` it has its OWN accumulator + normalization denom (AniList `rating` ≠ MAL `num_recommendations`) and INJECTS new candidates like `crowd` does. Ships at weight `0` until a refresh populates it.

### Cast (characters + seiyuu) — a lazily-filled OFF-hot-path slice

The detail page's Cast section: each character paired with its Japanese voice
actor(s), from AniList. Storage is `catalog/anilist_cast.json` (`AniListCastEntry`,
keyed by canonical id) — **its own slice, deliberately NOT part of the seven-slice
join** in `getAnimeForDisplay()`, and the one AniList data set that works this way:

- **Why not on `AniListMetaEntry`.** Cast is display-only (it feeds no reco
  source, unlike `tags`/`staff`), and it's the bulkiest AniList payload there is
  (up to 100 characters × 2 portraits + 2 names per title — tens of MB catalog-wide,
  bigger than `catalog/mal.json`). `catalog/anilist.json` is parsed on every
  cold row build and the row cache keys on those seven slices' identity, so putting
  cast there would tax every row build for data one page reads. **That is a
  hot-path cost, not a migration cost** — moving the slice would be trivial and
  is not the objection; the per-request tax is. Hence
  `upsertAnilistCast` **does not invalidate the row cache** — a cast write cannot
  change any assembled row.
- **Filled lazily, one title at a time**, by `getOrFetchAnilistCast` in
  [src/lib/providers/anilist/cast.ts](src/lib/providers/anilist/cast.ts) (its own module — `providers/anilist/sync.ts`
  is for catalog-wide sweeps that feed hydration/recos). `getServerSideProps`
  reads the slice and passes `cast`; a `null` (never fetched) makes `CastSection`
  fetch `GET /api/anime/animes/[id]/cast` **once on mount**. It auto-fetches
  rather than click-to-load like `MoreLikeThis`, because it's one cheap request
  that happens at most once per title ever, and cast is core detail content.
- **An empty `characters: []` is persisted on purpose.** A MISSING entry means
  "never asked"; `[]` means "asked, AniList has none". Without storing the empty,
  a title AniList lacks would re-query on every page view. Relatedly, AniList
  answers an unknown id with a GraphQL **`404 Not Found` + `data.Media: null`**,
  which `fetchCast` treats as "no cast", NOT as an error.
- **Single-title query, so `Media(...)` is used directly** — the aliased-`Media`
  null-bomb caveat that forces `Page.media` in `providers/anilist/sync.ts` is a batching
  concern and doesn't apply. **Keyed on the AniList id alone** (E8); it took
  `idMal` OR `id` until then, which made this the one live `Media(idMal:)` query
  key outside the write path. A title with no AniList id is skipped by the sweep
  rather than bridged.
- **Never send an id as an explicit `null`.** AniList applies a supplied-but-null
  argument as a real filter (`id = null`), matching nothing and answering 404.
  This is not a hypothetical: the original two-variable code sent
  `{malId, anilistId: null}` on every call, so every fetch 404'd, was read as
  "AniList has no cast", and persisted an empty `characters: []` — permanently,
  since empties short-circuit. Verified live 2026-07-19 and fixed. The single
  variable makes the hazard unreachable here, but the rule holds wherever an
  AniList query takes an optional id.
- **Producers ride along on this query** (`studios { edges { isMain node } }`),
  and it is the app's ONLY producers source — MAL's API has no producers field,
  and the batched `TAGS_QUERY` already sits near the complexity ceiling, so this
  single-title query (which has headroom) carries them instead. `isMain: false`
  = producer. Consequence: `catalog.studios` is catalog-complete (MAL), while
  producers exist only for titles the cast sweep has reached.
- **`performAnilistCastSweep()` bulk-fills the STATUSED list** (~500-700 titles),
  behind the /stats page's button — never the ~25k catalog. It reuses the
  single-title path rather than batching `characters { voiceActors }` through
  `Page.media`, which is exactly the complexity gamble this file keeps warning
  about. **Resumable by construction**: each title persists as it lands and only
  missing ones re-queue, so an interrupted ~20-minute run loses nothing (verified
  live: cut at 69/665, restart queued 596). Which makes running it a **normal
  step, not a last resort** — "this needs a full cast sweep afterwards" is a note
  in the plan, never a reason to avoid a change. Fire-and-forget + `appendLog(
  'anilist-cast-sweep', …)`, same idiom as meta-sync/catalog-crawl.
- **Up to 100 characters, as four pages of 25** — AniList caps the connection at
  25 per page, so depth is pages, paged on `hasNextPage` (a short cast is still
  one request). It was one page of 25 until 2026-10-20, which truncated 425 of
  751 entries: Bleach reports 273 characters and Nelliel, 68th, never reached the
  store, nor did her seiyuu. A page failing after page 1 throws rather than
  persisting a cut cast, since a stored entry short-circuits forever. Raising the
  cap does not refill an existing store — `node scripts/refill-anilist-cast.js
  <dataPath>` drops the entries sitting at the old cap, then the lazy fetch or
  the /stats sweep refills them. A TEMPORARY button on /connections' AniList
  catalog card (`CastRefillButton` → `api/anime/anilist/cast-refill` →
  `performAnilistCastRefill`) does better, in place: it force-refetches every
  entry fetched BEFORE the change, so the old cast stays shown until replaced.
  ⚠️ Not "every entry at 25", which the first version used and the script still
  uses: a title fetched while airing holds fewer than 25 and is stale anyway
  (Kashin-tan: 15 stored in July, 35 on AniList now). Delete all three once the
  NAS store reports « Tous les casts sont à jour ».
- **Japanese VAs only** (`voiceActors(language: JAPANESE)`) — these are seiyuu, not
  dub actors. **All** of a character's VAs render, not just the first: dual casting
  (a child self + an adult inner monologue) and mid-series recasts are common.
- **Seiyuu link to `/credits/seiyuu/[id]`, never to `/credits/staff/[id]`.** The
  two share an id space and nothing else: `listAnimeByStaff` scans
  `sources.anilist.staff`, the top-50 *production* credits, which by
  construction never contain voice actors — so a staff link would resolve to
  nothing. `seiyuu` is a third credit TYPE for exactly that reason, and it reads
  its own slice (see "Seiyuu filmography" below), not this one.

### Seiyuu filmography — the cast slice, inverted

`/credits/seiyuu/[id]` answers "what has this voice actor been in", which the
cast slice **cannot** answer and never could. [seiyuu.ts](src/lib/providers/anilist/seiyuu.ts)
fetches it from AniList by staff id into `catalog/anilist_seiyuu.json`.

- ⚠️ **Deriving a filmography from `catalog/anilist_cast.json` returns the titles
  you have already WATCHED.** That slice is keyed by title and filled per title —
  lazily on a detail-page view, plus the /stats sweep over the statused list — so
  the pool it draws from is your own list. Measured when this shipped: 715 cast
  entries out of 26,666 catalog titles, **689 of them statused**. So the page's
  `sans statut` filter was structurally guaranteed to return nothing, on every
  seiyuu, however many credits existed. Shion Wakayama: the scan found 29 credits,
  all 29 watched; AniList has 63, of which 30 are unwatched. Takahiro Sakurai: 66
  vs **622, 516 unwatched**. Do NOT "fix" this back into a cast-slice scan — the
  scan survives only as the stand-in rendered while the fetch is in flight.
- **`Staff.characterMedia`, one edge per CHARACTER**, so a recast or a twin
  arrives as several edges naming the same title and they are merged by media id.
  `perPage: 50` is silently capped at **25** (the same hard cap `sync.ts`
  documents for the `staff` connection), and ⚠️ `pageInfo.total`/`lastPage` report
  the same 500/20 placeholder on every page but the last — page on `hasNextPage`
  alone. There is no `type` argument on this connection (AniList answers
  `Unknown argument "type"`), so MANGA edges are filtered client-side; they are
  rare (500 edges → 487 anime on the sample).
- **Persisted, not process-cached**, unlike `/mix`'s per-anchor edge cache. Live
  timings: Shion Wakayama 3 pages / 4.5s, Youko Hikasa 528 credits / 44s,
  Takahiro Sakurai 622 credits / 53s at the shared ~2.1s throttle.
  `MAX_FILMOGRAPHY_PAGES = 30` (750 credits) clears the real tail; past it
  `complete: false` is declared rather than the truncation being silent.
- **Therefore NOT awaited in `getServerSideProps`.** A 50-second server render
  reads as a hang, so the page renders the cast-slice stand-in, fetches once on
  mount (the `CastSection` idiom), then `router.replace`s its own route so the
  normal server path resolves and filters the new slice. The endpoint returns no
  rows for that reason. Every later view is a plain local read.
- **Resolution is the ingest boundary** (E9): AniList media id first, `idMal`
  second, resolve-only. Both keys earn their place — Sakurai has 3 credits the
  local catalog lacks, and the `idMal` fallback is what resolves titles the
  registry holds no AniList id for. Unresolvable credits are **counted and
  stated**, never silently dropped.
- ⚠️ **A pending seiyuu must not 404.** Nothing local knows the person precisely
  when the cast slice has never covered them — which is exactly the case this
  feature exists for — so `getServerSideProps` renders a placeholder and lets the
  fetch run. 404 is still correct for a seiyuu already fetched and unknown.
- **The header search finds seiyuu** (`searchCatalog`'s `seiyuu` group, linking
  to this page). ⚠️ Off the cast slice AND the filmography slice, which
  `api/anime/search` reads and passes in — the cast slice alone is this
  section's trap again, unable to find a seiyuu met only through a filmography.
  Counted per title (twins are one anime), the filmography's count winning when
  known; family-first order matches too (`Kiyoto Arisa`). Pinned in
  [tests/domain/globalSearchSeiyuu.test.ts](tests/domain/globalSearchSeiyuu.test.ts).
  The MCP `search_anime` tool does not pass the slices, so returns no seiyuu.
- A transient AniList failure is **never persisted**: an empty entry
  short-circuits forever, same discipline as the cast slice's stored empties, so
  only a real "AniList has no such person" answer is written.

### Favourite people — a person-keyed annotation that feeds four surfaces

`user/person_favorites.json` (store [reco/personFavorites.ts](src/lib/reco/personFavorites.ts),
pure index + arithmetic in the client-safe [reco/favPeople.ts](src/lib/reco/favPeople.ts)). A
favourite is an AniList staff id starred for one or more **kinds**: `seiyuu`, or one of the eight
craft families of `staffFields.ts` (`staffMusic`, `staffDirector`…). Starred on
`/credits/seiyuu/[id]` (kind `seiyuu`) and `/credits/staff/[id]` (one ☆ per family the person holds
credits in, `staffKindsOf`); `/stats`' seiyuu and staff tabs show a read-only ★. It was
favourite-SEIYUU only until 2026-11-29; `node scripts/migrate-person-favorites.js` folds an old
`user/seiyuu_favorites.json` in as `kinds: ['seiyuu']` and deletes it.

- ⚠️ **The KIND is load-bearing, not a label.** A staff favourite counts only on credits in a
  STARRED family: Yuki Kajiura starred for `staffMusic` counts on Fate/Zero's score and not on
  Aldnoah.Zero, where she wrote only the opening (`Theme Song *` is in no family, by
  `staffFields.ts`' own measured rule). A person with no family credit (a `Music Producer`) cannot
  be starred — the page says so. The case that motivated it: the owner liked Vanitas' score, looked
  it up and found Yasunori Mori — Aniplex's music PRODUCER, riding along on Kajiura's work — rather
  than Kajiura, the composer. Pinned.
- ⚠️ **Seiyuu: the FILMOGRAPHY slice inverted, unioned with the cast slice — never the cast slice
  alone.** The cast slice covers ~the owner's own list (743 titles), so a source reading it scores 0
  on every unseen candidate: the "Seiyuu filmography" trap again. That is why starring a seiyuu
  fires `getOrFetchSeiyuuFilmography` (not awaited — up to ~60s) and why the cron's
  `seiyuuFavorites` step exists: page 1 of the newest-first `characterMedia` per favourite seiyuu,
  one request each, so new announcements land; one with no filmography yet gets the full fetch
  there. Measured: 7 filmographies resolved 99%+ of their credits and reached 1,142 unseen titles.
  `pending` (seiyuu with no filmography) is returned so the UI need not look inert.
- **Staff: the rows' own `sources.anilist.staff`, already catalog-wide** — so no fetch, no
  `pending`, no cron step on that side; the trap above does not exist. The top-50 cap is the one
  limit, and the families are the high-relevance credits AniList sorts first. Measured: Kajiura as
  `staffMusic` = 82 titles, 51 unseen where she signs the score; the index builds in ~20 ms.
- **A favourite counts once per title, at their best weight; people combine as a noisy-OR.**
  Seiyuu by role (`FAV_SEIYUU_ROLE_WEIGHT`: MAIN 0.7, SUPPORTING 0.25, BACKGROUND 0); staff
  `FAV_STAFF_WEIGHT` (MAIN's 0.7) × `creditCoverage` — a composer on 9 of 12 episodes is 0.75 of
  one, a one-episode cue next to nothing. A hit is a **lead** at MAIN or at coverage ≥ 0.5. Twins,
  `Music` + `Music (ep 3)`, and a person starred both as seiyuu and composer are each ONE hit.
  Four supporting roles (0.68) stay under a lead + one supporting (0.78). Pinned.
- **Four surfaces.** `favPeople` is a `RecoSource` (renamed from `favSeiyuu`; an old `w=` key is
  simply ignored): the feed re-ranks with it (never injects, like the metadata sources; ships at
  weight **0** — a knob the owner turns up), the anchored ranker likewise (and under `catalog` a
  weighted hit admits a title, as a content field does — it is also a profile slider, since the
  recos tab reads it). The « Recommandé » mark adds `AFFINITY_FAV_PEOPLE_WEIGHT × value` (0.3) when
  `api/anime/animes` passes the index — absent in probes and tests, so those rank as before — and
  its memo is keyed on the index too, or a star would not re-score until the next slice write. The
  list filter `fv` = a favourite holds a LEAD.
- **[/favorite-people](src/pages/favorite-people.tsx) reads the collection** (it was
  `/favorite-seiyuu`, and `/favorites` before that — too generic a name for an anime app, where it
  should mean favourite ANIME; no redirect). ⚠️ **The kind filter `k` is a URL key read
  SERVER-side** and narrows the person blocks AND the crossings: a crossing row's face, lead count
  and order are computed over its people, so filtering finished rows client-side would show a row
  ranked for people the reader just excluded. Above the per-person blocks, « Où plusieurs se
  croisent »: unseen titles (`isUnseenCandidate`, the mark's notion) where ≥2 favourites hold a
  weighing hit, pure half [reco/favPeopleCrossings.ts](src/lib/reco/favPeopleCrossings.ts). Its
  silent rules, pinned in [tests/reco/favPeopleCrossings.test.ts](tests/reco/favPeopleCrossings.test.ts):
  ⚠️ **one row per franchise** (wide scope — measured 264 qualifying entries → 161 franchises,
  *Kanojo, Okarishimasu* alone was 10 rows of one casting, « +N » links to `/franchise/[id]`);
  ⚠️ **the face is the EARLIEST-AIRED non-premature-sequel qualifying entry, never the strongest**
  (by strength it opened *Rent-a-Girlfriend* on an ONA date movie, *KonoSuba* on its film, and a
  sequel face opens *Isekai Quartet 3*), while ⚠️ **the row's people and its rank are the UNION over
  the franchise's qualifying entries**, best hit each; ⚠️ **ordered by lead count then people, NOT
  by `favPeopleValue`** — the noisy-OR saturates (two leads = 0.91)
  and ties dozens of rows the counts still separate; PVs/CMs/music never rows. The community mean
  breaks ties and is SHOWN, never a filter: the top of the list is crossover casts (*Isekai
  Quartet*), franchise castings and kids' films, because a cast says nothing about quality.
- ⚠️ **No harness can tune it.** Favourites are picked because of shows already loved, so a
  backtest would find the held-out positives through the choice itself — `num_list_users`'
  hindsight. A stated preference, the seed mutes' category; read it, don't optimise it.
- **The MCP reads it, never writes it** — `addPersonFavorite`/`removePersonFavorite` are blocked
  by name in eslint, `addSeedMute`'s objection.

### Favourite characters — a registry, and the one place the seiyuu trick does NOT transfer

`user/character_favorites.json` (store [user/characterFavorites.ts](src/lib/user/characterFavorites.ts),
pure join in the client-safe [domain/characterFavorites.ts](src/lib/domain/characterFavorites.ts)),
starred from an anime's cast section and read on [/characters](src/pages/characters.tsx).
⚠️ Durable user data like `boxes.json`.

⚠️ **It feeds NOTHING, and that is a measured conclusion rather than a scope cut.**
The favourite seiyuu above pay off because `catalog/anilist_seiyuu.json` inverts a
PERSON over the whole catalog — 7 favourites reached 1,142 unseen titles. A character
does not invert that way. Measured over the live store's 751 cast-swept titles (15,057
credits, 11,394 distinct characters): **80.6% appear in exactly one title**, and of the
2,207 that recur only **40 (1.8%)** cross a franchise boundary — 15 of the 637 recurring
MAIN ones. Those 40 are overwhelmingly gaps in the relation graph (the Kimi no Na wa film
and its recap, Yuru Camp entries, Fate crossovers), not real cross-franchise appearances;
the top recurrers are Eren Yeager over 7 AoT entries and Bell Cranel over 8 of DanMachi.
So inverting a favourite character returns the franchise the owner has already watched: a
`favCharacter` source would score ~0 on every unseen candidate. Hence no reco source, no
list filter, no cron step and **no AniList fetch on star** — the one real difference from
`seiyuu-favorites/[id].ts`, which must kick off a filmography to be worth anything.
Do NOT "complete" this by wiring it into `scoring.ts`.
⚠️ Watch for AniList's generic **`Narrator`**: one character id spanning 58 titles and 47
franchises on the live store. Any "appears in N" tally has to expect it.

- **It lives in `lib/user/`, not `lib/reco/`.** Everything in `reco/` is an engine
  annotation — a seed mute removes a term from the sum, a favourite seiyuu adds one.
  Filing this beside them would advertise a knob that does not exist. `@/lib/user/**` is
  in the client-safety eslint block for `jsonStore`'s usual reason.
- **Identity is denormalized at star time** (name, native name, portrait, role, and the
  canonical id of the title it was starred from), so the gallery needs no join to render
  and a card survives a title leaving the cast slice. ⚠️ The cast slice still WINS where it
  covers the character — a refill may have improved the portrait, and the 25 → 100 cap
  change replaced thousands of entries. Both halves of that rule fail silently and are
  pinned in [tests/domain/characterFavorites.test.ts](tests/domain/characterFavorites.test.ts).
- **The gallery links each character to its seiyuu**, which is the point of the
  « relais » : the genuinely predictive favourite is the PERSON, and this is the natural
  path to finding them. The ★ that files one stays on `/credits/seiyuu/[id]`, and
  `/favorite-people` is where that collection is read — ⚠️ a SIBLING page to this one, not a
  duplicate: `/favorite-people` inverts a person over the catalog and can therefore list the
  lead roles still unseen, which is exactly the thing `/characters` cannot do and does
  not try to.
- **Filing happens only in `CastSection`** — the ★ is a sibling of the character link, not
  nested in it. `/characters` can unstar and nothing else.
- Sorting and search there are component state, not URL keys: neither says which characters
  exist, and nothing links into a sorted view of a personal list — `/activity`'s call.
  The sort labels use a `satisfies Record<Sort, TranslationKey>` map rather than a
  `` `characters.sort.${s}` as TranslationKey `` dynamic key, so a new sort is a compile
  error until its string exists and the family needs no entry in `dynamicKeys.test.ts`.
- **The MCP cannot write it** — `addCharacterFavorite`/`removeCharacterFavorite` are blocked
  by name in eslint. Not `addSeedMute`'s objection (nothing ranks on this) but `deleteBox`'s:
  a hand-made collection no provider can re-supply.

### Staff importance tiers — a lookup, not a data field

The detail page ranks `sources.anilist.staff` into four tiers via
[src/lib/domain/staffRole.ts](src/lib/domain/staffRole.ts) (`staffRoleTier`), because AniList's
RELEVANCE sort is only loosely importance-first and the flat list gave
`Episode Director (eps 8, 13, 20)` the same weight as `Director`. Full extraction
and the rejected alternatives are in docs/staffRoleTiers.md.

**Same shape as `genreAxis`, deliberately**: a pure function of the role string,
closed whitelists for T1/T2/T4 with an open **fall-through to T3**, so no new
catalog field, no precedence entry, no migration, and a misclassification is fixed
by editing an array. Live split: 298,362 credits → 16 / 23 / 32 / 30 %.

- **The qualifier rules carry more of the value than the whitelists.** 28,812
  distinct raw role strings collapse to 2,502 once trailing parentheticals are
  parsed off. `ADR *` or a dub-language qualifier → **T4 unconditionally** (~7% of
  all credits); an `ep`/`eps` qualifier **demotes exactly one tier** (not a floor —
  that keeps an anthology's per-segment directors visible in T2); `OP`/`ED` are
  **ignored** (15,486 instances — on `Theme Song Performance (ED)` the qualifier
  says *which song*).
- ⚠️ **The tier lookup trims in TWO places and neither is redundant.** The store
  holds `"Producer "` (770), `"Director "` (436) and `"Music "` (313) as distinct
  strings; matching unnormalized drops 1,549 credits out of T1/T2 into the
  fall-through — silently misfiled, the `GENRE_ALIASES` failure mode. That case
  is covered by **both** trims, which is exactly why each looks like dead code
  when removed alone. Each also guards a case only it reaches:
  `parseStaffRole`'s `raw.trim()` feeds a `$`-anchored peel regex, so whitespace
  *after* the closing paren stops the qualifier being peeled at all (141 credits);
  `key()`'s trim normalizes the parts `staffRoleTier` manufactures by splitting a
  qualifier on `;`, where the dub language may not be first — `(OP; English)`
  (37 credits). ⚠️ So a single trim at the function's entry cannot replace the
  pair: the split happens after it. All three cases are pinned individually in
  [tests/domain/staffRole.test.ts](tests/domain/staffRole.test.ts).
- **The producer/planning family is pinned to T3 as a group.** Left to the
  whitelists it scattered across three tiers; consolidating it cut JoJo Part 4's
  T2 from 18 rows to 11 of pure creative crew. `Animation Producer` stays in T2 —
  a creative anchor, not a committee seat.
- ⚠️ **T1 can be empty; the render must tolerate it.** 1,690 titles with staff
  carry no T1 credit (shorts, music videos, and anthologies where every `Director`
  is `(ep N)`). *JAA Meets Yokohama* genuinely credits 36 directors.
- **"N dans ta liste" counts T1 credits only, and the scoping is structural.**
  `buildStaffAffinity` counts the user's statused titles where a person holds a
  **T1** credit. Raw prolificacy measures the *role's* throughput, not the person
  (a 95th-percentile Sound Director holds 77 credits; a Chief Director, 6) — over
  T1+T2, 15 of the top 25 were sound directors and editors, so the mark would have
  read "98" beside Jin Aketagawa and "30" beside Sawano. T1-only excludes those
  roles by construction; **do not "improve" this with a within-role percentile**,
  which was measured and rejected (it marks 19 of 23 rows on Cowboy Bebop, and
  Watanabe fails the p99 Director cut while the pseudonym `Hajime Yatate` tops it).
- **The mark is sent only for titles with no effective status.** It fires on 56% of
  T1 rows on a watched title — its staff recur in your list by definition — versus
  15.8% on an unseen one, where it is a reason to watch. Index memoized on the row
  array's identity (the `byCredits` / `api/anime/genres` WeakMap trick).

### AniList OAuth (login tier: write-back)

AniList is a fourth **writable** personal provider, OAuth'd
(see docs/DECISIONS.md). Auth lives in
[src/lib/providers/anilist/auth.ts](src/lib/providers/anilist/auth.ts) (token store `auth/anilist.json`
+ the CSRF state + the viewer lookup — the transport itself is
`anilist/client.ts`, shared with the anonymous sweeps), the flow in
[src/pages/api/anime/anilist/auth.ts](src/pages/api/anime/anilist/auth.ts), and
writes in [src/lib/providers/anilist/write.ts](src/lib/providers/anilist/write.ts), registered as the
`anilist` entry in `providers/writers.ts`. Four things that differ from MAL/SIMKL:

- **No scopes, no refresh tokens, 1-year tokens.** There is no refresh path to
  write; on expiry the user re-authenticates. `isAnilistTokenValid` is a clock check.
- **The callback tolerates a missing `state`.** AniList isn't *documented* to
  round-trip it (though live-verification 2026-07-18 showed it does), so the
  callback keys on `code` alone and rejects only a state that came back *and* is
  stale/forged. Do NOT "fix" this into SIMKL's hard reject — the behaviour is
  undocumented and may change.
- **`SaveMediaListEntry(mediaId:)` takes the ANILIST id, not the MAL id** — the
  one write path that doesn't key off `crosswalk.mal`. `resolveAnilistMediaId`
  falls back to a live `Media(idMal:)` lookup when the crosswalk has no AniList id.
- **Always write `scoreRaw` (0-100 base), never `score`** — `score` is read in the
  user's own `scoreFormat`, so app-8 sent as `score` means 8/100 to a POINT_100
  user. `scoreRaw: score * 10` is correct for every profile.

Unlike SIMKL's score-only carve-out, this writer handles status + score +
progress (`SaveMediaListEntry` is an upsert). Note **AniList auto-fills
`progress` to the episode count when status becomes COMPLETED** (live-verified) —
so the app's own progress value is redundant on that path, not authoritative.
Clearing a status is refused (`ok: false` with a reason, never a silent drop),
same carve-out as MAL's writer. AniList sits **last** in personal precedence
even when OAuth'd — deliberate: it is first on *catalog* precedence but an
absent-tolerant refill pipe for *personal* state.

**The read half** is [src/lib/providers/anilist/personalSync.ts](src/lib/providers/anilist/personalSync.ts):
`importAnilistPersonalList()` pulls the OAuth'd viewer's OWN list by `userId`,
**private entries included**, in a single `MediaListCollection` call (it returns
the whole list — not a paginated connection — so no throttled batch loop), and
full-replaces `personal/anilist.json`. It is **authenticated-only** —
there is no anonymous read-by-username path. That is load-bearing rather than
merely a limitation: because every entry in the slice belongs to a connected
account, AniList participates in discrepancy detection with no actionability
gate.

### « Recommandé » — the taste mark on the main list

Two badges on the card in [AnimeCardView](src/components/anime/AnimeCardView.tsx) — ★ *Recommandé* and ☆ *À regarder* — plus an `affinity` sort column, computed by [src/lib/reco/affinity.ts](src/lib/reco/affinity.ts) and attached by [api/anime/animes](src/pages/api/anime/animes/index.ts). It answers the question a season start asks: `catalog.mean` is null on every row of a season that has not aired, so the list has nothing to say about 90 new titles.

- **It is a FOURTH ranker, and reusing the feed was never an option.** `computeFeed` and `computeAnchored` build their candidate set out of **crowd edges**; an unaired title has none, so it is not thin there, it is *structurally absent*. So the score is metadata-only (genre, tags above the rank floor, T1-inclusive staff, studio, netted against `rejection`) — every field of it available the day a title is announced. Nothing here calls a provider.
- **Measured before it was built, then re-measured through the shipped module** — `node scripts/probe-affinity.js --season 2024-fall`, which replays a past season exactly as `backtest-reco.js` replays the feed (profile rebuilt from what the owner had watched by the cutoff, SIMKL `watched_at` as the clock). Over six seasons of TV titles, 420 candidates, 40 held-out favourites: **p90 badged 24% of the season and caught 60%**, p95 12% / 48%, p97 7% / 38%. Unlike the feed's harness it needs **no cache pruning** — this ranker never reads `cache/recommendations.json`, so no seed leaks back in.
- ⚠️ **Those numbers are a ceiling, because AniList tags accumulate as a show airs.** Live-measured: an aired season carries a median 12 tags (8 above rank 60) and 20 staff credits; the NEXT season carries **4 / 1 / 8**, with 32 of 72 TV titles holding no strong tag at all. `--thin` truncates candidates to that density and costs about a fifth of the recall. Two consequences: the mark is *sparse at announcement and fills in over the first weeks* (free — the list re-scores every request), and the tier cuts drift downward the thinner the population is. Live on the store, the four most recent seasons' median affinity ran 0.044 → 0.096 → 0.202 → 0.302 as their density ran 11 → 18 → 25 → 27; that is the metadata arriving, not taste changing.
- ⚠️ **The floor is mandatory here, not tidy.** `MATCH_DENOM_FLOOR` + `flooredFieldMatch` moved from `boxes.ts` into [scoring.ts](src/lib/reco/scoring.ts) so both rankers share one measured constant (the feed still does NOT use it — there `crowd` anchors the ranking, so a sparse title cannot ride one tag to the top). Season-start titles are *the* evidence-poor population, so without the floor the badge would preferentially mark the thinnest new entries — the *LONA* failure the box ranker measured.
- ⚠️ **The tier cut is a percentile of the SCOREABLE UNSEEN CATALOG — a fixed population, never the current view.** A cut over whatever is filtered on screen badges the same share of every screen and therefore asserts nothing; a weak season must be allowed to come out with two marks. And "scoreable" is load-bearing: ~40% of unseen rows carry no AniList entry and score a flat 0, so a percentile over all of them lands inside a block of zeros and badges everything. That is `popularityScale`'s lesson in threshold form, and it is pinned in [tests/reco/affinity.test.ts](tests/reco/affinity.test.ts).
- **Eligibility follows the feed's `SEEN_STATUSES`, not "has any status"** — `plan_to_watch` is a title you flagged, not one you judged, and both `computeFeed` and `/mix` count it as unseen. Also excluded: hidden, ignored, and **premature sequels** (a season is mostly sequels, and ★ on part 3 of a show never started would discredit the mark on sight). ⚠️ **It is exported, and the reco-profile preview's catalog pool is exactly it** (`isUnseenCandidate` → `isScoreable` → `isPrematureSequel`, composed by `buildUnseenPool` in the mark's own order — as TWO predicates, because the first alone decides `coverage.unseen`). Pinned by comparing the two populations. The preview borrows the population only: no profile ever reaches the mark (docs/recoProfiles/DESIGN.md §10).
- ⚠️ **MAL member counts are NOT in the score, and that is a measurement rule.** `num_list_users` is the one crowd figure that exists pre-air (2026-fall TV: zero titles with a `mean`, but a median 5,006 members, p90 35,463) and it is real anticipation — so `buildAnticipationIndex` surfaces it as a 🔥 chip **in the score's slot, only while there is no `mean`**, ranked **within the title's own season** (counts grow with age, so cross-season ranking measures age, not hype). It cannot enter the *ranking* because the store keeps only a present-day snapshot: Dandadan carries 1,019,332 members today, 23× its season's median, precisely BECAUSE it was a hit — a backtest would "discover" pure hindsight. Making it scoreable needs a member-count history the store does not keep. Same class as the rejected `num_episodes` knob: a preference the harness cannot falsify.
- **Computed catalog-wide, memoized on the row array's identity** (the `byCredits` / `getFranchiseIndex` WeakMap trick, so it self-invalidates with the store) — the cut needs the whole population, the route returns 200 rows. The memo is [reco/listMarks.ts](src/lib/reco/listMarks.ts) (`getListMarks`, server-only: it reads the ignored set and favourite people), shared by `api/anime/animes` and the MCP `list_anime`, and both sort through `sortByAffinity` — ⚠️ two builds of the index would rank one season two ways, since the cuts depend on the ignored set and favourites as well as the rows. ~400 ms per store change, then a Map lookup. ⚠️ Marks ride on a **copy** (`AnimeListRow`), never written onto the record: `getAnimeForDisplay()` hands back the shared cache array.
- ⚠️ **The mark is the main list's and is NOT threaded into `/recommendations` or `/mix`**, which render the same `AnimeCardView`. Those already answer "why is this here" with `recoMeta`, and a second verdict derived from different evidence (metadata-only vs crowd-anchored) reads as a contradiction the moment the two disagree. A ★ title therefore shows nothing there — deliberate, not an oversight. The MCP follows the same split: `list_anime` carries the mark (`affinity.percentile` / `mark` / `why`, and `anticipation`) and sorts by it (`sortBy: "affinity"`, with `seasons` — "a season by my taste"), while `recommend` and `similar_to` do not. ⚠️ The percentile is `percentileOf` over the unseen catalog, never a rank inside the query, or every season would show a 100. Eligibility also excludes a `RatingIntent` (« À revoir » / « Sans avis ») outright rather than relying on those riding on a `completed` status, so moving where the intent is stored cannot put « Recommandé » on a show the owner watched and declined to score.
- **The `why` tooltip resolves staff ids to names.** `FIELD_EXTRACTORS.anilistStaff` keys on the AniList staff **id** — right for the math, unreadable in a badge, and live-verified rendering as `anilistStaff: 120066, 100070` before `labelFor` fixed it.
- **`affinity` sort does not go through `sortAnimeRecords`**: the score is a per-request sibling of the record, not a catalog field, and threading the index into the shared sorter would hand every other caller a parameter it has no use for. Unscored rows sort last either way, matching that function's `numOrNull` rule.

### Mark history — what the mark said BEFORE the owner judged it

`history/affinity_marks.json`, written by the cron's `affinityMarks` step through
[reco/markHistoryStore.ts](src/lib/reco/markHistoryStore.ts) over the pure
[reco/markHistory.ts](src/lib/reco/markHistory.ts), read by `node scripts/probe-marks.js`.
It exists because `probe-affinity.js` can only score a past season with TODAY's tags, i.e. a
ceiling; the honest question ("was the badge on it the day it aired, and what did I give it")
needs a snapshot taken at the time.

- **Per title, never per season** — shows span seasons, and some are announced a year out.
  Three points: `first` (first unaired sighting, written once), `preAir` (overwritten every
  tick until it airs, then frozen — the badge on release day), `ep3` (first tick at
  `startDate + 21` days, where the community score has roughly settled; written once).
- ⚠️ **`ep3` only off a DAY-PRECISE `startDate`, and only inside `[21, 35]` days.**
  `Date.parse('2026-10')` is Oct 1st, so a vague date would pin J+21 to the wrong day; and
  without the window, the first capture would stamp every title that aired years ago with
  a fake J+21. Both pinned in tests/reco/markHistory.test.ts.
- `ep3` scores the title even when the owner is already watching it — hence
  `AffinityIndex.scoreOf` / `percentileOf`, which score ANY record without touching the
  thresholds. It also records the raw MAL/AniList means, so the probe can ask whether the
  community score at J+21 or the mark predicts the owner's score better. `pct` (percentile
  in the eligible pool) is the comparable number across time; the raw score drifts as the
  profile does.
- ⚠️ **The mark steers what gets watched**: a ★ is more likely to be started, so the probe
  reports precision and recall side by side plus the ★ nobody started. And the file starts
  empty — the first readable numbers are a season or two out.

### "Plus comme ça" — the single-target drill-down (detail page)

The detail page's second reco block ([MoreLikeThis.tsx](src/components/anime/MoreLikeThis.tsx)), backed by `GET /api/anime/recommendations/similar/[id]` and `computeSimilarTo` in [similar.ts](src/lib/reco/similar.ts). It flips the feed's question from "what fits my taste" to "what resembles THIS title", by running the **same weighted-source machinery** (`computeIdf` / `buildFieldProfile` / `fieldMatch` / `isPrematureSequel` / the additive `Σ weight · value` + `RecoContribution[]` breakdown) with **one anchor instead of the user's whole seed set**. Consequences, all deliberate:

- **The positive taste profiles are built from the target anime alone**, so a source scores "shares a *rare* genre/tag/studio/creator with this title". `suggestions` is user-global and has no per-title meaning, so `ANCHORED_WEIGHTS` forces it to `0`; `rejection` and `popularity` stay on (they hold for any candidate). ⚠️ `anchored.ts` calls `buildDiscriminativeProfiles` **without** a `liked` set, so the netting reference is the user's global likes: netting the dislikes against a one-title anchor profile would assert "this anchor's genres aren't rejections", which is not a claim about the user. Its positive profiles stay un-netted for the same reason — here they mean "shares a rare value with what you picked", not "fits your taste".
- **Candidate set = the target's crowd edges only** (MAL `fetchRecoEdges` ∪ AniList `fetchAnilistRecommendations`, fetched in parallel, each non-fatal with a per-source outcome in the response). That fetch-and-resolve orchestration lives in [similarFetch.ts](src/lib/reco/similarFetch.ts), not in the route — lifted out when the MCP `similar_to` tool needed the same thing, so the two callers cannot drift on which sources are asked or how edges are resolved. It is the **ingest boundary** (E9): each provider is asked with its OWN id and every edge is converted to a canonical id there, resolve-only. Metadata only *re-ranks* within that set, never injects — which is exactly what keeps this block distinct from the sibling **"Dans le même studio / staff"** block ([similarByCredits.ts](src/lib/reco/byCredits.ts)), a pure catalog-wide credit similarity computed in `getServerSideProps`.
- **Seen titles are NOT excluded** (unlike `computeFeed`). The pool is ≤ ~25 edges before filtering, so hard-dropping seen titles guts the block for a heavy watcher; they're returned with their effective `status` and marked "👁 Déjà vu". Still excluded: the target + its `related_anime`, hidden, ignored, premature sequels.
- **Stateless and hydration-free.** It never reads or writes `RecommendationsData`, and a crowd edge pointing at a title absent from the local catalog is simply skipped (no metadata to rank on) rather than triggering a MAL detail fetch.
- **Click-to-load**, because the detail page otherwise makes zero external calls and this block costs a MAL + an AniList round-trip.

**The ranking itself is not this module's** — it is [anchored.ts](src/lib/reco/anchored.ts)'s `computeAnchored`, which takes N anchors; `similar.ts` is the one-anchor caller plus the lean `SimilarItem` projection (`topSeeds`/`fromSuggestions` are meaningless with a single anchor, and the block only needs a poster card). `/mix` below is the other caller. Everything in the list above lives in `anchored.ts` except the seen-titles rule, which is the one genuinely per-surface choice (`excludeSeen`).

### "/mix" — recommendations from a hand-picked set

[/mix](src/pages/mix.tsx) is the **middle ground between the two reco surfaces**: "Plus comme ça" has one anchor and no choice (it is whatever title you are looking at), "Pour toi" has every high-scored completion and no choice either. Here the user picks the anchors — a search box adds titles, the feed re-ranks on every add/remove. Its own route with its own [useMixUrlState](src/hooks/useMixUrlState.ts) (anchors in the `a` key, so a mix is bookmarkable and the back button retraces the picks), composing the same sidebar sections + `AnimeListHeader` + `AnimeCardView` as `/recommendations`.

- **Same engine as the drill-down, N anchors instead of one** — `computeAnchored` pools every anchor's crowd edges and builds ONE taste profile from all of them. **Overlap is deliberately not a source of its own**: a title several anchors point at sums their backers into `crowd` and matches the pooled profile better, so it rises without a knob attached to nothing. The per-anchor split rides along in `recoMeta.topSeeds`, which is what makes the full-record card shape right here and the lean one right on the detail page.
- **Seen titles ARE excluded by default** (`excludeSeen`, toggle in the header), the opposite of the drill-down: the pool is N anchors wide, so it can afford it, and the question is what to watch *next*. `plan_to_watch` still counts as unseen.
- **The fetch is its own module, and edges are cached per anchor** ([reco/mixFetch.ts](src/lib/reco/mixFetch.ts): `boxAnchorIds`, `loadMixEdges`, process-lifetime, no TTL). It was the route's half until `scripts/probe-profile.js --rank --pool anchored` needed the exact same anchors and edges — `similarFetch.ts`' reason; the route ([mix.ts](src/pages/api/anime/recommendations/mix.ts)) keeps the request parsing, the weights' precedence and the card projection. The page refetches on every add/remove; without the cache, adding a 5th anchor would re-ask MAL about the other four. Crowd edges move on a scale of months, and only successful fetches are cached, so a dead source retries. MAL costs one request per anchor, AniList one for all of them (`id_in`) — cost scales with anchors *added*, not anchor count. `MAX_MIX_ANCHORS = 12` is a guard on that cost.
- **Weights resolve against `ANCHORED_WEIGHTS`, not `DEFAULT_WEIGHTS`** — client-side too, which is why that constant and `ANCHORED_SOURCES` live in the client-safe [weights.ts](src/lib/reco/weights.ts) rather than in `fs`-bound `anchored.ts`. `encodeSourceWeights`/`resolveWeights` take the base as a parameter so the `w` param stays sparse on both surfaces; `RecoWeightsSection` takes an optional `sources` list and renders only the anchored ones.
- **No « Ignorer » on the cards.** A mix is a throwaway question, and silencing a title on every *other* reco surface would be a surprising side effect of asking it. Already-ignored and hidden titles are still excluded, as everywhere.

### "/boxes" — « Mes boîtes », hand-drawn taste axes

[/boxes](src/pages/boxes/index.tsx) + [/boxes/[id]](src/pages/boxes/[id].tsx) over
`user/boxes.json` and `user/groups.json`, with the store and both rankers in
[src/lib/reco/boxes.ts](src/lib/reco/boxes.ts). A box is a label the owner draws by hand
over their WATCHED list — "quand je suis fatigué", "pour l'animation", "concept bizarre".
Rebuilt v1 → v2 in one swap; docs/boxesV2/DESIGN.md is the design and
docs/boxesV2/PLAN.md records what each phase measured.

- **Why it exists: the feed's positive signal is derived entirely from SCORES.** Every
  seed is a `completed` title scored >= 8, so nothing records *why* one was liked. The
  👍/👎 thumbs were the earlier attempt and went unused, correctly — they asked a
  **predictive** question ("will you like this unwatched title?"), which is the one thing
  the owner cannot answer. A box asks a **retrospective** one, against ~712 titles that
  can answer it. Do not read the thumbs' disuse as evidence that hand-labeling fails;
  it is evidence that PRE-WATCH labeling fails.
- **A box IS an anchor set, and that is the whole payoff.** `members` is a flat canonical-id
  array precisely so `computeAnchored` consumes it unmodified: `/api/anime/recommendations/mix`
  takes `box=<id>` alongside its own `ids=`, and the recos tab is `/mix` pointed at the box.
  `MAX_BOX_ANCHORS = 40` rather than `MAX_MIX_ANCHORS = 12` — `ids=` is arbitrary URL input,
  a box is a curated file, and the per-anchor edge cache makes MAL's one-request-per-anchor a
  once-per-process cost.
- ⚠️ **Membership persists as canonical ids, never a franchise key**, even though the UI writes
  a whole show per click. Components are derived from relation data that changes on every
  AniList sync, so a stored key would silently re-scope; ids also give the per-title override a
  recap movie or a comedy spin-off needs.

#### « Mes regroupements » — the owner's own units, in `user/groups.json`

A `UserGroup` (`{ id, name, members, createdAt }`) is a global, reusable, hand-drawn
statement that several titles **are one thing**. The provider relation graph is a
*suggestion* it is seeded from, never an authority it obeys. Store is
[reco/groups.ts](src/lib/reco/groups.ts) (`fs`, server-only); the arithmetic is the
client-safe [domain/boxUnits.ts](src/lib/domain/boxUnits.ts), because the quick-edit panes
resolve their own regions in the browser. ⚠️ Durable user data — no provider can re-supply
it; it belongs in the "costs that are real" list.

- ⚠️ **It is an OVERLAY, not a membership unit.** `Box.members` stays a flat id array and a
  group never appears in it. Per-title control survives ("TYBW in, base Bleach out" would
  otherwise mean splitting a GLOBAL group and silently re-scoping every other box using it);
  `/mix?box=`, `computeAnchored` and the four MCP box tools keep reading a flat id array; and
  reuse costs one click rather than a rebuild. "Add all 17" is a **button**, not the storage
  model.
- ⚠️ **Application is declared PER BOX** (`Box.groups`), definition stays global. Auto-applying
  every group wherever its members landed was designed first and **rejected**: a broad
  « Gundam » group made for a mecha box would fuse 08th MS Team and Iron-Blooded Orphans in
  `Absolute cinema`, where they are two achievements deliberately filed as two. The silence is
  the problem — the owner never asked that question there. A group may be declared by any
  number of boxes; editing its members changes all of them, which is the intended behaviour.
- ⚠️ **A declaration NEVER adds membership.** `members` is authoritative, `groups` is a lens
  over it. If declaring also filed the titles, the two would be sources of truth that can
  drift — and every consumer reads `members` alone, so a title in `groups` but not `members`
  would be invisible to the very ranking this fixes. Under the lens rule a declared-but-unfiled
  group contributes nothing and a deleted group is an unresolvable id to ignore, which is why
  `deleteGroup` deliberately does NOT sweep `Box.groups`. ⚠️ The math ignores a dead id for free;
  a COUNT does not — so the two routes that echo `box.groups` (`boxes/index`, `boxes/[id]/members`)
  pass it through `liveDeclared` first, or « 1 regroupement » would sit over a box where nothing
  collapses. Reachable since the group blade gained its delete button; its confirmation names the
  boxes that declare the group (`declaredBy`, on the group GET), because "these stop counting it
  as one" is what a group delete actually does. ⚠️ **A dead id stays inert only because it is
  never re-minted**: `createGroup` mints through `mintGroupId` (client-safe, in
  [domain/slug.ts](src/lib/domain/slug.ts)), which reserves every id any box still declares —
  `mintProfileId`'s rule. Without it, deleting « Bleach » and creating a new « Bleach » re-issued
  `bleach`, and every box still declaring it silently started collapsing the new group's members.
  `createGroup` takes the boxes as a **required** argument (both callers pass `getBoxes()`) rather
  than reading them itself, because `boxes.ts` imports `groups.ts` and the reverse import would be
  the cycle `slug.ts` exists to avoid. Pinned in [tests/domain/slug.test.ts](tests/domain/slug.test.ts).
- **Collapse arithmetic** (`resolveBoxUnits`): connected components of "shares a DECLARED group
  with", **restricted to the box's own members**, weighting each member `1 / componentSize`.
  Both restrictions are load-bearing — counting a group's unfiled members would divide TYBW's
  four cours by five. The invariant it buys: **every unit sums to exactly one vote**, whatever
  the topology. Two overlapping declared groups fuse into one unit in the MATH and still render
  as two cards; math and display answer different questions and need not agree. ⚠️ Do not
  reintroduce a single-draw rule — an earlier draft paid for that assumption with an invented
  tie-break and a divergence marker, both removed.
- ⚠️ **Fractional weights in the profile ranker, a REPRESENTATIVE in the mix route**, and they
  are not inconsistent. `buildFieldProfile` reads every member's metadata, so fractional
  weighting keeps a tag all four cours share at 1 and a cour-specific one at 1/4; electing one
  member would replace TYBW's tags with base Bleach's. `/api/anime/recommendations/mix?box=`
  fetches CROWD EDGES per anchor — you either ask MAL about a title or you do not, so there is
  nothing for a fraction to apply to. Live: `Shonen I dig` asks about **3** anchors instead of
  14.
- Pinned in [tests/domain/boxUnits.test.ts](tests/domain/boxUnits.test.ts) and
  [tests/reco/boxWrites.test.ts](tests/reco/boxWrites.test.ts) — every rule there fails
  SILENTLY, which is the whole reason those files exist.

#### The two rankers, and which box each one works for

- **The grow ranker is metadata-only and touches no network** — `computeIdfSet` /
  `buildFieldProfile` / a floored `fieldMatch` over the owner's own statused list. Crowd edges
  are the WRONG signal here: they point at titles not yet seen, which is the opposite question.
  Two things it does NOT share with the feed, both measured with `node scripts/probe-box.js`:
  - **`BOX_WEIGHTS`, not `ANCHORED_WEIGHTS`.** The feed's weighting returned *Black Bullet*,
    *Freezing* and *Shield Hero* for an adventure box — every one a Kinema Citrus title, because
    Made in Abyss is. `studio` is near-binary, so `fieldMatch`'s divide-by-value-count makes a
    studio hit score ~1.0 against a tag hit's ~0.4, and studio/staff double-count the same
    evidence. Tags lead (1.0), studio is demoted to 0.05.
  - **`MATCH_DENOM_FLOOR` and `BOX_TAG_MIN_RANK = 60`.** Qualifying tags run p25 10 / median 14,
    but 24 of 712 titles carry fewer than four, so a title with ONE matching tag scored a perfect
    1.0 — *LONA* ranked #2 on `Female Protagonist` alone, ahead of *Girls' Last Tour*.
  - ⚠️ **It skips the box's « écartés ».** Those are candidates the owner already said no to,
    so re-proposing them is the one thing that set exists to prevent — and it was doing exactly
    that until the MCP tools were built on it. Skipped inside the loop rather than filtered
    afterwards, or `limit` would silently return fewer rows than asked for.
  - ⚠️ **It weights by UNIT, not by entry.** `() => 1` was a ranking bug: N filed cours cast N
    votes, which on the live store handed the biggest show **50% of the profile in three of the
    13 non-empty boxes** (and 71% in `Laugh++`). Measured with `probe-box.js --diff`, collapsing
    changed 10 of the top 15 proposals for `Absolute cinema` and surfaced the box's own third
    show from under its Bleach and Link Click blocs. The fix is **inert until a group is
    declared** — `Bancal et je l'assume` churns 0/15 — which is §4's ruling observed rather than
    argued.
- ⚠️ **How well the grow loop works depends on the box, and that is the measured finding, not a
  defect.** A content axis projects beautifully (an "aventure exotique" box shares `Steampunk`
  5/6, `Lost Civilization` 5/6, `Aviation` 4/6 and proposes **Mirai Shounen Conan**). A FORM axis
  does not: eight deliberately-weird titles shared only `Philosophy` and exactly **one** T1
  credit, and the ranking drifted to Death Note and Monster. No catalog field encodes form. For
  those boxes the **recos tab** is the answer — the crowd graph encodes tone even though no field
  does. Neither tab is a fallback for the other, and the composition block (below) is what tells
  the two apart before either is trusted.
- **A box's reco profile re-weights BOTH** (`Box.profileId` → `getBoxProfile`; docs/recoProfiles/,
  PLAN.md phase 4). Each ranker resolves it over its OWN base — `BOX_WEIGHTS` in the fill loop,
  `ANCHORED_WEIGHTS` on the recos tab — through `resolveProfile`, which zeroes `anilistStaff`
  whenever a staff craft family is on. The families are scored by `staffFields.ts`' shared
  `buildFamilyTerms` / `matchFamilyTerms`, only for non-zero families, so a box with no profile
  ranks byte-identically (`probe-box.js --box all` diffed clean). ⚠️ **Through `denomFor`, never
  plain `fieldMatch`** — `computeAnchored` scores its metadata fields unfloored, which on a
  near-binary family is the uncorrected ~3× scale `PROFILE_DENOM` exists to remove. ⚠️ **In the
  same explain as every source**: `RecoContribution.source` is `RecoSource | StaffFamily`, the
  anchored ranker sums and lists through ONE pass (`scoreWithBreakdown`, which the feed uses too)
  and the fill loop pushes each family into `matched` beside its score — a family scored but not
  listed is `projectWhy`'s under-reporting bug. `mix?box=` resolves base < profile < URL
  (`resolveProfileOver`, which re-applies the zeroing after a hand-typed `w=anilistStaff:…`) and
  echoes `profile.base`, the weights a control must encode `w` against or a slider set to the
  anchored default snaps back to the profile. `rankBoxCandidates` takes the profile as an option
  rather than reading it — `profiles.ts` imports `boxes.ts`. Measured with `probe-profile.js
  --rank`: `staffDirector: 1` on `Bancal et je l'assume` turns 7 of the fill loop's top 12 into
  Tetsurou Araki's filmography (DESIGN §8, reproduced), but moves only 2 of 12 on the recos tab,
  where `crowd` is max-normalized to 1.0 and a family tops out near 1/3 — a nudge there, not a
  takeover.
- ⚠️ **A per-episode credit counts by its share, in every craft family** (`creditCoverage` in
  `staffFields.ts`): `Music (eps 1-9)` on a 12-episode show weighs 0.75, `Music (ep 2, … Carmen)`
  on Fairy Tail's 175 weighs 1/175, on the box's side AND the candidate's. A ratio, never an
  exclusion — the owner's call: a composer on 9 of 12 episodes is the show's composer. Before it,
  Bizet weighed as much as Takanashi and pulled *Chiisana Konomi* into a « Sound » top 3. An
  unknown episode count, or a qualifier it cannot read, keeps the full credit (only 166 of 12,259
  music credits carry one at all).
- ⚠️ **With a profile attached, the recos tab lets the CATALOG into its pool**
  (`computeAnchored`'s `catalog` option, set by `mix?box=` iff the box has a profile). Before, the
  tab could only re-order the ~80 titles its anchors' crowd edges named, so a « Sound » profile with
  every crowd slider at 0 ranked those 80 by leftover noise (`rating` +0.05, `rejection`,
  `popularity`) while the owner's composers' other work never entered — and the profile page's
  « Catalogue non vu » tab showed a list the box could never produce. Now one ranking answers to
  every slider: crowd at its default keeps the crowd head unchanged (top 5 identical on
  `love-the-sound`), crowd at 0 ranks the catalog by the profile's own fields. Two rules make that
  safe, both silent if dropped: a title off the crowd edges is admitted only on a weighted CONTENT
  hit (genre / studio / tags / staff / a family — `rating` and `nsfw` match nearly everything and
  would admit the catalog on noise), and every metadata field scores through `MATCH_DENOM_FLOOR`
  in that mode (no crowd anchor, so the box ranker's *LONA* one-tag case applies). The pool runs to
  thousands (1,397 for « Sound », 18k under the anchored defaults), so the route caps it at
  `MAX_PROFILE_CARDS`; ~0.3-0.5 s per rank. A profile-less box, `/mix?ids=` and « Plus comme ça »
  are untouched.
- **`POST /api/anime/profiles/preview` is the tuning instrument** ([reco/profilePreview.ts](src/lib/reco/profilePreview.ts),
  PLAN.md phase 5) — what a weighting retrieves for a box or an ad-hoc anchor set, before anything
  is saved. The page asks for `anchored` only — the recos tab exactly, catalog let in; the other
  two pools stay for `probe-profile.js`. Three pools, each the ranker a profile really drives: `catalog` (default, local) is
  `rankBoxCandidates` with `pool` set to the « Recommandé » mark's unseen population — ⚠️ the fill
  loop's own ranker, so it predicts what the profile does, and it still skips members and écartés
  inside the loop (écartés hold UNWATCHED ids, so this pool can reach them); `statused` is the fill
  loop unchanged; `anchored` is the recos tab through `mixFetch` (the only one calling MAL /
  AniList). It ships the §8 diagnostic from [reco/profileDiagnostic.ts](src/lib/reco/profileDiagnostic.ts)
  — per family, people and recurrence across UNITS with a verdict (`empty | retrieval | axis`) —
  because a craft slider on a small box retrieves "more by these people" rather than learning an
  axis, and only this block says which. `probe-profile.js` reads both modules rather than copies;
  the `/profiles/[id]` page (below) is its one UI caller.
  ⚠️ `preview` is a reserved profile id: the static route would shadow `profiles/[id]`.

#### The pages

**`/boxes` is the list of BOXES**, not of titles, and the inversion is the point. The page it
replaced asked an O(titles × boxes) question — 473 franchise groups down the page, a 26-chip row
under each, 12,298 cells — and the coverage said nobody answers it: **108 of 720 watched titles
(15%) filed anywhere, 13 of 26 boxes empty** after two labeling sessions.

**Navigation over edition, everywhere but one place.** The landing card is navigation only —
its header links to the présentation, « Éditer » to edition mode (`?e=1`), each poster to its
anime, a trailing « +N » tile to the présentation — and the présentation is read-only. Every
edit (name, emoji, description, membership, groups, écartés) lives in **edition mode**, whose
header swaps the heading for fields and whose only way out is « Retour à la présentation »; no
tabs and no delete there, delete sits on the présentation. This replaced in-place fields on the
card and the page, a `+` picker and a `×` per poster on the card, and a `−` per poster on the
présentation: browsing read as a form, and a stray click was a write. Each card carries:

- **A top ten of UNITS, not of entries.** By entry, `Shonen I dig`'s top ten is seven Demon
  Slayer cours and three other things. ⚠️ Any per-slot action takes the whole UNIT — acting on
  only the faced title of a « +6 » slot would leave six behind and re-face the slot, which reads
  as a control that did nothing (edition's écartés strip and the écartés tab follow it).
- **An honest count: « 3 séries · 14 entrées ».** Where the inflation becomes visible per box and
  therefore fixable by judgement. ⚠️ There is deliberately **no migration** collapsing existing
  memberships — the four TYBW cours may well be filed on purpose.

**`/boxes/[id]` is three tabs** — présentation (default), recos, écartés — with quick edit as a
MODE on présentation rather than a fourth tab, because "what is this box" stays the page's
answer. One request feeds all of it: `GET /api/anime/boxes/[id]/members` ships the box record,
the resolved units, the écartés rows and the composition block.

- **« De quoi cette boîte est faite »** ([domain/boxComposition.ts](src/lib/domain/boxComposition.ts))
  — shared tags, studios, T1 staff, score range, year range. It is a DIAGNOSIS: it says whether
  an axis is a content axis (will project) or a form axis (will not) before any ranked list is
  trusted. Live, `Absolute cinema` — a box holding three shows — reports Bleach's composer,
  character designer and original creator at 5/10 each. ⚠️ **Every tally counts UNITS**, or the
  block would reproduce the inflation in the one place the owner goes to check for it; the score
  and year RANGES are over entries on purpose, being immune to duplication. Pinned in
  [tests/domain/boxComposition.test.ts](tests/domain/boxComposition.test.ts).
- **Quick edit** is three panes — watched list, box, « Mes regroupements » — in TWO columns, with
  « écartés » as one full-width collapsible strip below. « Mes regroupements » is the SOURCE side's
  groups region, split out of the watched list whose scroll it used to share (browsing meant
  scrolling past every group, and reaching a card lost your place); it also carries every group
  without a card, so it is a superset of the rail index it replaced. The two source panes share
  the left column as an **accordion** (`QuickEditPane`'s `collapsible`; watched list open, groups
  folded, exactly one open) and the box takes the right. That replaced a column per pane, which
  with the filter rail beside them left 257-424px a pane and 32px posters; two columns give
  ~524px at the TV's ~1280 and room for 64px posters. The filter rail is **folded by default**
  behind a toolbar toggle that badges how many filters are narrowing; search and sort live in that
  toolbar, always visible. ⚠️ A folded pane is still a drop target (the section keeps its drag
  handlers), and the open fold's height gives up exactly the closed one's (`--qe-fold-h`, measured)
  so both columns end on one line. ⚠️ **The box pane keeps its groups region
  inside it** — a groups region (one card per group with **≥2** members present) over a flat
  region — populated from `box.groups` only, because that region is a picture of how the ranker
  sees the box; the source groups column shows every global group, because nothing there is
  declared yet and it exists to let one click file a whole show. A group with one member present stays flat,
  carrying a chip — ⚠️ except in the SOURCE pane, where the two-member test counts the source AND
  the box together (`groupsToFile`): a partially-filed show (Black Lagoon: S1 filed, Second
  Barrage left, the OVA unwatched) keeps its « 1 restant » card, because « Ajouter » there both
  finishes the show and declares it. Counting the source alone dropped it to a bare chip. The card
  passes its group id to `onAdd`; the old `ids.length > 1` stand-in for "came from a group card"
  would have filed that one title without declaring anything. All group lists here sort by name,
  once, where `QuickEdit` loads them. The **title** lists (watched, box, écartés) follow the
  toolbar's « Trier par » — `sortLeanRows` in [domain/leanRow.ts](src/lib/domain/leanRow.ts): my
  score ↓/↑, title, or « Vu récemment » off `getLastWatchedAt` (SIMKL's clock, the one `/activity`
  reads; the option is not offered when no row carries one). Client-side over the one fetch, like
  the filters, and ⚠️ applied inside the memos rather than at render, because shift-range
  selection reads those same arrays. Group cards keep their own order. Card body = select (shift-click ranges, Escape clears), hover buttons act on
  one card, drag moves — and dragging a selected card drags the selection. Native HTML5 drag,
  `/tier`'s rule. The declaration **nudge** sits ABOVE the box pane, never inside its groups
  region, or the region would stop meaning what it means.
- **The group blade** ([GroupBlade](src/components/anime/boxes/GroupBlade.tsx)) is a blade, not a
  modal, so the pane being filed stays readable. Seeded from `GET /api/anime/franchise-component`
  (direct scope) with every entry checked and the name pre-filled from the earliest AIRED member;
  a picker for what the graph does not connect; overlaps labelled with the other group's name
  (informational, never blocking); **unwatched entries listable and checkable**, inert until one
  is filed. From quick edit, a NEW group also offers « Créer et ajouter à la boîte »: the blade
  still saves only the definition, and `QuickEdit` sends the card's own `{ add, declare }` pair
  over `groupMembersToFile` (watched, unfiled, and ⚠️ never an écarté — pinned). ⚠️ It measures the app header rather than hardcoding a top offset — the nav wraps to
  two lines on a narrow viewport, i.e. exactly when a constant would be wrong.
- **The recos tab flips `includeSeen` ON by default**, the opposite of `/mix`. With seen titles
  in, every card is a question about the box — « Oui, c'est ça » files it, « Non » sets it aside
  — and it is the only fill mechanism that works for a form axis. The checkbox stays; the URL
  carries the **OFF** case (`seen=0`). ⚠️ « Non » goes through `AnimeCardView`'s `onBoxVerdict`,
  never `onFeedback`: the thumbs reshape the GLOBAL feed, while a box verdict is box-local. ⚠️ A
  « Oui » does not remove the card from an `includeSeen` feed on its own (the title is still a
  crowd neighbour), so answered cards are hidden client-side for the instant response — AND the
  mix route passes the box's `members` ∪ `excluded` to `computeAnchored` as `excludeIds`. The
  client-side half alone was a live bug: every « Non » came back on reload. Members count, not
  just anchors: only one representative per unit is asked about, so filed cours reappeared too.
- ⚠️ **`Box.excluded` will contain UNWATCHED ids** — the recos tab surfaces unseen candidates and
  « Non » files them — so nothing that renders or counts that list may join it against the
  watched list. Same failure shape as deriving a seiyuu filmography from the cast slice. It is
  **box-local and must never reach the global feed**: not an « Ignorer », not a hide, not a seed mute.
  Excluding also drops the title from `members`; un-excluding is deliberately **not** symmetric.

**Toggles, not drag-and-drop, for the per-title chips.** `/tier` drags because a score is
EXCLUSIVE: one destination, and leaving the source is correct. A title belongs to any number of
boxes, so a card must stay put. [BoxChips](src/components/anime/boxes/BoxChips.tsx) is one click
per (title, box) pair, and its caller is now the **anime detail page**
([AnimeBoxChips](src/components/anime/boxes/AnimeBoxChips.tsx)) — filing became a side-effect of
browsing rather than a labeling session. Writes are **incremental** (`add`/`remove`, never a full
`members` replacement) because many toggles fire against many boxes and a read-modify-write would
let the second clobber the first. The pure half of every box write lives in the client-safe
[domain/boxWrites.ts](src/lib/domain/boxWrites.ts) so its two silent rules can be tested without
a store on disk.

- **Every box carries an emoji** (`DEFAULT_BOX_EMOJI` in `@/models/anime` — client-safe, because
  the create form is client-rendered and importing it from `reco/boxes` would pull `fs` into the
  browser bundle, which `src/pages/**` being exempt from the client-safety rule would NOT have
  caught). An iconless chip renders shorter than its neighbours, so a row stops lining up.
- **`description` is optional prose and nothing ranks on it** — the axis stated in the owner's
  own words, so a box that is only a name months later still says where its line was drawn.
  Unlike `emoji` it is **not** defaulted on the way out: its absence is what makes the editor show
  a placeholder. The MCP reads it on `list_boxes` and can write it, which is the point of
  exposing it there.
- **French singulars are separate keys chosen by a ternary** (`boxes.countOne` / `entriesOne`),
  never a constructed key — building one needs a `TranslationKey` cast, and that cast is exactly
  what disables the missing-key compile check. ⚠️ The test is `<= 1`, not `=== 1`: French takes
  the singular at zero too, and half the boxes are empty.
- Routes: `boxes/index` (list + create), `boxes/[id]/index` (PATCH/PUT/DELETE, with `add`/
  `remove`/`exclude`/`unexclude`/`declare`/`undeclare`), `boxes/[id]/members` (the detail read),
  `groups/index` + `groups/[id]` (« Mes regroupements » CRUD), `franchise-component` (the blade's
  seed), and [watched](src/pages/api/anime/watched.ts) — the quick-edit source query, flat and
  unpaginated. ⚠️ That last one **used to group by provider franchise and paginate**, for the
  chip grid that no longer exists; the v2 panes group by the owner's own regroupements instead,
  so the provider's components are the wrong axis there. ⚠️ `search` stays SERVER-side while every
  other filter runs in the browser: `applyNarrowingFilters` matches romaji + English + Japanese +
  synonyms, and a `LeanAnimeRow` carries only the displayed title, so a client-side match would
  stop a `native` reader finding a show by the name on their own screen. Both project through
  [domain/leanRow.ts](src/lib/domain/leanRow.ts), and `projectGroup` lives in
  [domain/groupSummary.ts](src/lib/domain/groupSummary.ts), for `leanRow.ts`'s own reason —
  nothing in this repo imports a value out of another API route.

### "/profiles" — reco profiles, tuned against a box

[/profiles](src/pages/profiles/index.tsx) (list, create from a `PROFILE_PRESETS` key) and
[/profiles/[id]](src/pages/profiles/[id].tsx) — the sliders on the left
([ProfileSliders](src/components/anime/profiles/ProfileSliders.tsx)), and on the right what they
change for a chosen box (`?box=`, defaulting to the first box using the profile) or an ad-hoc set
(`?a=`, `/mix`'s key — « Tester un profil » on `/mix` carries its picks over). The right side IS
the box's recos tab as it will rank. docs/recoProfiles/PLAN.md phase 6 has the decisions.

- ⚠️ **No pool tabs, deliberately.** The page used to offer three (« Catalogue non vu », « Ma
  liste », « Recos communautaires »), and the crowd sliders were live on only one of them. The owner
  read the tabs as previews, could not find where the crowd sliders unlocked, and found that none of
  them matched what the box showed. One preview, every slider live, and it is the box's own list.

- ⚠️ **The ranking is only ever shown AGAINST `Défaut`** ([reco/profileBaseline.ts](src/lib/reco/profileBaseline.ts)):
  every row carries its shift against the same pool unweighted, and a weighting that ranks exactly
  like `Défaut` there gets a sentence and no list. "Tunes nothing" is decided on the RESOLVED
  weights, not the stored keys, and shifts match on ANY shared
  entry id, because a franchise group's face is its best-scoring member and re-weighting re-faces
  it. Both pinned.
- ⚠️ **The sliders are sparse-aware, NOT `RecoWeightsSection`.** A profile is sparse by intent: a
  row is inherited (the pool's base, muted), set, or reset — and reset DELETES the key
  (`resetProfileField`). A panel initialised from the displayed base and saved whole would make
  every profile dense and freeze `BOX_WEIGHTS.genre` (0.25) into a map the recos tab then ranks
  with where `ANCHORED_WEIGHTS` says 0.2. Only a row that actually moved commits on release.
- **Saved on every release** (one PATCH, chained so they land in order), and the header names the
  boxes each release re-ranks — a profile is referenced, not copied. `anilistStaff` is disabled
  with a note whenever a family is on.
- **The §8 diagnostic is under every staff slider** (`vide` / `recherche` / `axe`, and who is
  shared across how many units): on a small box a craft slider is "more by these people", and
  without the sentence that is invisible and confident.
- **Attach is in box EDITION** ([BoxProfileControl](src/components/anime/boxes/BoxProfileControl.tsx)),
  présentation states it read-only (a deleted profile reads « Profil supprimé (inactif) »), the
  recos tab names the profile it ranked with, and the profile page attaches to the box it is being
  tested on. The box recos tab deliberately has NO sliders: one tuning surface per weighting.

### Tier list rating board — a dedicated page that WRITES scores

A drag-and-drop rating surface at [src/pages/tier.tsx](src/pages/tier.tsx) (route `/tier`). Like `/recommendations` it's its own route with its own lean URL state ([useTierUrlState](src/hooks/useTierUrlState.ts)), **not** a third layout of the main list — it has editing semantics the main `AnimeFiltersState` shouldn't carry. Its sidebar is `RecoFiltersSection` and nothing else; every display control sits in `AnimeListHeader` (see below).

- **A tier IS a score.** Ten rows (10→1, colored green→red with MAL's word labels) plus an "à noter" tray (unrated). Dropping a card into a row sets that MAL/personal score; dropping into the tray clears it (score 0).
- **Two further rows on the `me` axis are NOT scores: « À revoir » and « Sans avis »** (see "Rating intent" above). They make the board the bulk surface for the annotation — the detail page sets one title at a time, this sets a pile. Dropping into them writes the intent instead of a score, so `TierRow` is `number | RatingIntent` and the write queue carries a discriminated union: a score and an intent go to **different endpoints**, and they share one serial queue precisely because they are mutually exclusive destinations on the same board — two queues would let a score land after the intent write meant to replace it. Set off from the 10→1 ladder with a dashed border and a gap, the same visual language as the tray, which is the other "no number here" destination.
  - **They exist only on `me`.** On `mal`/`anilist`/`gap` a row is a *reading* of a number a provider published, and "the owner declined to score this" is not one; those axes bucket an intent-marked title by its mean like any other.
  - ⚠️ **The board has to ask for the two intents by name** (`TIER_BOARD_STATUSES`), because the list API partitions on `getStatusFilterKey` and an intent-marked title no longer answers to `completed` — without that the two rows would always render empty. Deliberately NOT folded into `TIER_STATUSES`: that set is compared against `getEffectiveStatus`, by the board's own status checkboxes and by the MCP `tier_list` tool, and that never returns an intent, so a checkbox there would match nothing.
  - ⚠️ **Dragging OUT of an intent row clears the intent client-side, and that is not redundant.** `writePersonal` clears it on a real score, but dropping onto the **tray** is `score: 0` — an un-rating, which the server leaves alone by design. Without the explicit clear, a card dragged from « Sans avis » to « à noter » would snap straight back.
  - **"N notés" counts real scores only.** Folding intent-marked cards in would report the very pile these two rows exist to empty.
- **« Franchises dispersées » (`fd=1`) narrows the board to franchises whose visible entries sit on 2+ integer scores** — an on/off in the header, pure half [domain/franchiseSpread.ts](src/lib/domain/franchiseSpread.ts), keys from `GET /api/anime/franchise-keys`. ⚠️ Grouped SERVER-side over the whole catalog, in `direct` (sequel/prequel) scope: the board's own rows would split S1/S3 around an unwatched S2, and the wide scope makes Gundam one franchise. Judged after the filters and on the EFFECTIVE score, so a franchise leaves the view the moment a drag makes it agree; unrated and intent entries count for nothing but are shown with their franchise; ⚠️ sub-tier RUNGS count (8.0 vs 8.5 is spread — the owner's call, normalizing includes the rungs), read off the live layout (`valuesFromLayout(layoutOf(s))`) so an unsaved rung edit counts too. Pinned in [tests/domain/franchiseSpread.test.ts](tests/domain/franchiseSpread.test.ts). The same keys (fetched on mount) drive a **hover highlight** on every axis, toggle on or off: hovering a card outlines its franchise's other cards wherever they sit, kept through a drag.
- **Sub-tiers: decimal rungs inside a score row, on `me` only** (docs/subTiers/DESIGN.md). The 7 and 8 rows held 54% of the 580 completed titles when this shipped, so a row can be split into up to `MAX_RUNGS` (10) rungs with « + cran » on a lone rung and « +↑ / +↓ / × » once split (on hover), each rung carrying a decimal in equal slices (8.0 / 8.5, then 8.0 / 8.3 / 8.7) stored in `user/sub_tiers.json`. Pure half [domain/subTiers.ts](src/lib/domain/subTiers.ts), store [user/subTiers.ts](src/lib/user/subTiers.ts), routes `GET /api/anime/sub-tiers` and `PUT /api/anime/sub-tiers/[score]` (a score's full layout, top rung first; the server renumbers).
  - ⚠️ **The decimal is ordinal and never leaves the app.** No writer, no provider, and `getEffectiveScore` still returns the integer, so nothing that filters, seeds or compares moved. Any reco use (the 175 eights all weigh `seedWeight` 1) is a later, `backtest-reco.js`-measured step, DESIGN §7.
  - ⚠️ **A value counts only while its floor is the title's CURRENT score** (`resolveSubTier`). A title re-scored elsewhere lands at the bottom of its new score. Absent = `s.0` = the bottom rung, which is where unsorted titles sit.
  - ⚠️ **Rungs are DERIVED from values over the whole list, never the filtered view**, so an empty rung exists only in client state until a card lands in it. Every add or delete renumbers the whole score in equal slices, preserving order.
  - ⚠️ **The server does not check a title's current score on a layout write**: a cross-score drop sends it while the score write still waits on SIMKL's lock in the serial queue. Layout writes are chained client-side, off that queue. The MCP cannot write it (`setSubTierLayout` is blocked by name in eslint).
  - **The MCP reads it** (`subTierReader` in the pure half): `subTier` on every card and `tier_list` entry, `rungs` in `tier_list`'s `me` distribution, and `sortBy: my_score` orders by it. ⚠️ Shown only on a score the owner SPLIT, decided over the whole store and never the filtered view — there the bottom rung reads the bare score, so a model can tell it from an unsplit score, and a stale value splits nothing. Without it the MCP reported 23 plain 10s on a board where the owner had sorted them.
- **The rows have four possible meanings** (URL key `by`): `me` (my score — the original board and the **only writable axis**), `mal` / `anilist` (that provider's community mean, rounded to 1-10), and `gap` (my score *minus* the comparison provider's rounded mean, rows +5…−5, clamped with "or more"/"or less" end labels). Both switches — plus thumbnail size, an icon + `<select>` rather than a label and four buttons, since it is the bar's least-used group and a wrapping bar is the constraint — live in **`AnimeListHeader`**, the same bar `/` and `/recommendations` render, so all three pages read as one app; the tier sidebar is now filters and nothing else. That is the header's own split (*which* anime vs *how they look*), and it is also a discoverability fix: as a sidebar section under the filters they landed ~1100px down, below the scrolling genre list, where they were unfindable. A second key `vs` (`none`|`mal`|`anilist`) picks the comparison provider for the per-card gap chip; `gap` coerces `none` to `mal` rather than emptying the board, and suppresses the chip because the row already **is** the chip. Cards sort by gap descending inside a row whenever the chip is on, so contested titles cluster. `by !== 'me'` drops `draggable` and the drop handlers outright — a community mean and a difference are readings, not settings. Anything with no value on the active axis falls to the tray, which is relabelled accordingly (on `me` that's "unrated", on a provider axis "that provider has no mean").
- **The comparison reads RAW per-provider means, not `catalog.mean`.** `catalog.mean` is the precedence winner — one number, whichever provider won — so comparing against it would compare a title to itself whenever that provider won the field. `extractCatalogBySource(record.sources)` rebuilds each provider's own value (both already on MAL's 1-10 scale; AniList's `averageScore` is divided by 10 at hydration), memoized once per fetched list. ⚠️ **Expect the `mal`/`anilist` axes to look lopsided and that is the honest result** — community means cluster hard, live-measured 520 of 632 statused titles in rows 7-8 with rows 10 and 1-4 empty. That clustering is exactly why `gap` exists and is the more useful of the two.
- **Scope = the personal list, not the catalog.** Fetches `?status=watching,completed,on_hold,dropped&limit=all` (≈500 titles) — `plan_to_watch` is excluded (you can't rate what you haven't seen), which also means every card is already statused, so score writes never touch status. Splitting the *whole crawled catalog* (back to 1960) by score would be wrong. Cards are bucketed client-side by `getEffectiveScore`; all narrowing filters run client-side (via `applyNarrowingFilters`) so filtering never refetches.
- **Writes fan out to EVERY enabled provider**, not just MAL+SIMKL. The endpoint `POST /api/anime/animes/[id]/rating` ([rating.ts](src/pages/api/anime/animes/[id]/rating.ts)) is now a thin wrapper over `writePersonal` (see "Local personal-data provider" above), so it is the registry — not this route — that decides who gets written: every local-authority slice first (local-cache-authority; SIMKL-first `getEffectiveScore` means the local SIMKL bump is required for the drag to show through), then the enabled remotes serially. Since AniList OAuth landed that includes AniList. The original "both MAL and SIMKL" intent (keep them in sync, avoid a spurious discrepancy badge) is preserved as a *consequence* of fanning out to all writers, not as a hardcoded pair.
- **Remote-write failures are surfaced, not silent.** The endpoint returns the registry's per-provider `outcomes` map; the board shows a red badge on the card when a source didn't take. This matters because a SIMKL-first effective score would otherwise *hide* a failed SIMKL push (local MAL + local SIMKL already show the new value, so no discrepancy, and no sync corrects it). Both [tier.tsx](src/pages/tier.tsx) and `PersonalStateEditor` **iterate the outcomes map** rather than naming providers — hardcoding `mal`/`simkl` is what silently swallowed AniList failures once OAuth write-back shipped. `local` needs no filtering: its `writeRemote` is a no-op that always reports `ok`.
- **SIMKL ratings bucket = `shows` for anime** (live-verified 2026-07-05: a TV anime rating returned `201 added.shows:1`, empty `not_found`, `type:"show"` — score-only, status untouched). `pushSimklRating` still tries a bucket by `media_type` and self-corrects on `not_found` (kept as a safety net — anime *movies* under `media_type=movie` try `movies` first and are not yet live-verified). Every write is logged (`[simkl-rating]`).
- **Client write queue is serial** (`await` each before the next) — sidesteps SIMKL's 20s per-user write-lock and 1 req/s POST cap without batching. Optimistic move with revert-on-failure. Drag/drop is native HTML5 (zero-dep; score is the only persisted state, so within-row order doesn't matter). One shared hover-zoom preview element shows the large poster (not 500 large `<img>`s).

### "/catch-up" — the holes in franchises you finished something of

« À rattraper »: read-only, its own route + [useCatchUpUrlState](src/hooks/useCatchUpUrlState.ts),
backed by [api/anime/catch-up](src/pages/api/anime/catch-up.ts). The main list
cannot express it (a connected-component question, not a filter combination) and
`/quick-rate` reaches the same titles to *rate* them, not to ask what is left.

- **Two membership rules, and every other status is neither.** A franchise is in
  scope iff it holds an entry with effective status `completed` (the anchor —
  evidence you like the thing); a hole is an entry with **no effective status at
  all**. `watching`/`on_hold`/`dropped` are decisions in progress and
  `plan_to_watch` is a hole you already logged — listing them would make this a
  second view of the personal list instead of a view of what is absent from it.
- **The narrowing filters describe the HOLE, not the franchise** (the inverse of
  `/quick-rate`, where they pick seeds that expand). Search is the exception: you
  type a franchise name, so it matches any member and keeps the whole group.
- **« Suites directes » (`dr`) narrows the GRAPH, not the rows.** It re-walks the
  components over `DIRECT_RELATIONS` (sequel/prequel) instead of
  `FRANCHISE_RELATIONS`, so a side story stops being a *member* rather than being
  filtered out of one — which also severs the chain wherever a spin-off was the
  only thing joining two halves. That severing is the point: it is what stops the
  Steins;Gate group from dragging in ChäoS;HEAd, Robotics;Notes and ChäoS;Child.
  Live-measured, 659 holes → 172, and what survives is the actual continuations
  (Link Click *Season 2* + *Bridon Arc*, Haikyu's *Dumpster Battle*, Kaguya's
  *First Kiss That Never Ends*). `getFranchiseIndex` therefore caches **one index
  per scope** — the toggle flips between them on consecutive requests, and a
  single slot would make every flip a ~25k regroup. Note the edge classification
  is the providers' (overwhelmingly AniList's): an OVA they label `SEQUEL` stays,
  by design — this reads their vocabulary, it does not second-guess it.
- **A group is named after the first entry you COMPLETED**, not the component's
  earliest member. Live-measured, that is the difference between calling a
  franchise "Steins;Gate" and calling it "ChäoS;HEAd" — one graph, but you find
  it by the thing you actually watched.
- **`pv` and `cm` are never holes**, whatever the filters say. Only 9 rows of 668
  on the live store, so this is about not looking like noise — and it cannot be
  expressed as a filter, since `RecoFiltersSection`'s media-type list doesn't
  offer them (nor `tv_special`, which IS listed, deliberately).
- Unaired entries are hidden by default behind the `ua` key and **counted out
  rather than dropped** (`unairedHidden` per group), so "3 à rattraper" never
  quietly omits the sequel airing next season. Franchises sort by your best score
  on the anchor, descending: loved-but-unfinished first.
- Grouping goes through `getFranchiseIndex` in
  [domain/franchise.ts](src/lib/domain/franchise.ts) — shared with `/quick-rate`,
  memoized on the row array's identity.

### "/franchise/[id]" — one franchise as a watch order

[/franchise/[id]](src/pages/franchise/[id].tsx) over the pure
[domain/franchiseOrder.ts](src/lib/domain/franchiseOrder.ts). `domain/franchise.ts`
answers "which titles are the same franchise"; this answers the next question —
"in what order do I watch them, and where am I in that line". Reached from the
detail page's topbar, beside « Noter » and « Rafraîchir » — it goes somewhere
inside the app, unlike the external links that follow it, and it is deliberately
NOT in the « Anime liés » block: that block is the same edges unordered, so the
two read as rivals rather than as a question and its answer. Hidden on a
franchise of one, where the page would only restate the title you are on.

- **The URL names a MEMBER, not a franchise, and no redirect canonicalizes it.**
  A franchise is a derived component with no id anywhere in the store — the same
  reason `/boxes` persists canonical ids rather than a franchise key (a stored
  key would silently re-scope on every AniList sync). So every member is a valid
  URL for its franchise, the detail-page link is just `/franchise/${anime.id}`,
  and the member you arrived by is **marked** in the line rather than reordering
  it. ⚠️ Do NOT "improve" this by starting the list at the focus title: the same
  franchise would then render differently through each of its members. Pinned.
- ⚠️ **The order is air date, and that is a claim, not a fallback.** No provider
  publishes a story order, and relation edges are a graph rather than a sequence
  — undirected here by construction, with several entries routinely sharing one
  parent. `catalog.startDate` covers **99.1%** of multi-member-franchise members
  (9,429 of 9,519, live-measured) and reproduces Kara no Kyoukai's canonical
  release order exactly. Where the recommended order genuinely differs
  (Monogatari) this is wrong, and the page **says so** rather than implying an
  authority it hasn't got. Do NOT fix that with a hand-maintained order table:
  2,542 multi-member franchises, and no provider to re-supply one.
- ⚠️ **The undated sentinel in `compareByAirDate` is load-bearing.**
  `Date.parse(undefined)` is `NaN` and every comparison against it is false, so a
  comparator forwarding it returns 0 for every pair touching an undated entry and
  `sort` leaves those wherever the catalog put them — quite possibly opening the
  watch order on a special. Same guard, same reason, as `/catch-up`'s `byAirDate`.
- **Named after its earliest AIRED member**, which is why the name is read off
  `entries[0]` *after* the sort — `members[0]` is catalog order, and would title
  the Gundam page after whichever of its 131 entries the crawl landed first. The
  longest-common-prefix alternative was built and **measured worse**: empty on 22%
  of components (490 of 2,542) and truncating mid-name on much of the rest
  ("Cowboy", "Aa", "Hunter x", "Full Metal"). What ships reads correctly —
  "Bakemonogatari", "Neon Genesis Evangelion", "The Garden of Sinners Chapter 1".
- **"À voir ensuite" is the point of the page**: the first entry in air order you
  have neither completed nor dropped, skipping anything unaired. A `watching`
  entry stops it (resuming IS the action); `dropped` does not, or the one call to
  action on the page would point at an abandoned title forever. `null` renders as
  "up to date", which is a different statement from an empty list.
- **The `dr` scope toggle is `/catch-up`'s « suites directes », and here it is
  the defence against the giant components.** Only **10 of 2,542** multi-member
  franchises exceed 30 entries, so the wide scope is right by default; those ten
  are the long-runners (Gundam 131, Conan 124, Pokémon 108) where it chains
  unrelated series together. The toggle states BOTH counts so the effect is
  visible before the click.
- **SSR with no API route**, like the detail page it is reached from: grouping is
  O(catalog) so it happens server-side and only the lean `FranchiseEntry[]`
  crosses the wire, and the one control is a URL key, so nothing refetches. Both
  scope indexes cost 51ms/47ms once per bundle and 0ms after (memoized on the row
  array's identity). `titleLang` is a prop for the usual SSR reason.
- ⚠️ **Every class riding on a `next/link` needs `:global()`**, hand-scoped under
  `.fr-page`. styled-jsx rewrites `className` on DOM elements only — a className
  handed to a COMPONENT passes through untouched, so the scoped rule matches
  nothing. Live symptom when this was got wrong: every row rendered as a stack
  instead of a line, on a page that compiled clean. Same arrangement as the detail
  page's `.related :global(.related-card)`, and a third face of the styled-jsx
  trap already documented above.
- **French singulars are separate keys chosen by an inline ternary** (`...One`),
  never a constructed key: building `franchise.entryCountOne` as a string needs a
  `TranslationKey` cast, and that cast is exactly what disables the missing-key
  compile check. Only the counts that actually inflect have a variant. Reachable
  in normal use — `dr=1` narrows Crayon Shin-chan to a single entry.

### Watch queue — the SIMKL dashboard, computed locally

The daily "what is out that I have not watched / what airs next / what did I last
watch", so the SIMKL subscription can lapse. Three pure modules over two new files,
plus three routes, read by [/to-watch](src/pages/to-watch.tsx) (« À regarder », in the main
bar): episodes out, the 45-day calendar grouped by local day, the schedule-less titles, the
caught-up count and the last viewings, with a « Vu l'ép. N » button that is the episode strip's
own tick (`POST …/episodes {mark}`). ⚠️ The queue's progress is the HIGHER of the effective
progress and the highest logged episode: while SIMKL is connected it takes no progress write,
so without the log the button would offer the same N forever (pinned in
tests/domain/watchQueue.test.ts).

**« Suites à commencer »** (`WatchQueue.sequels`, only when the caller passes a
`RelationIndex`) replaces SIMKL flipping the next season to "watching" by itself: the
`sequel` edges (`resolveRelations`, both providers) of a title COMPLETED within
`SEQUEL_DAYS` (30) of its last viewing, offered with « Vu l'ép. 1 ». ⚠️ DERIVED, never
written — a status write would put "watching 0" on MAL and AniList for a show nobody
started, and an unwanted sequel would need cleaning up; here it simply ages out. ⚠️ Silent
rules, each pinned: SEQUEL only (a side story is not the next season), unstatused or
`plan_to_watch` with no progress AND no log row (the log can know before the status does),
already aired (an announced one belongs to the calendar), and a premiering plan-to-watch
sequel stays in `toWatch` rather than appearing twice.

- **Air times: `catalog/anilist_airing.json`**, fetched by
  [providers/anilist/airing.ts](src/lib/providers/anilist/airing.ts) through AniList's
  ROOT `Page.airingSchedules(mediaId_in:, airingAt_greater:, airingAt_lesser:, sort: TIME)`
  — it pages over EPISODES in the window across every title, so a finished show costs
  nothing (live: 100 titles, 6 requests, ~11 s at the shared throttle). Scope is the
  effective status `watching` / `plan_to_watch` / `on_hold`; window −60 / +120 days.
  Cron step `anilistAiring` (after the personal pulls — its scope is tonight's
  statuses), or `POST /api/anime/anilist/airing-refresh`. Same per-episode honesty as
  SIMKL, no better: an unannounced break is missed until AniList's community edits it.
- ⚠️ **A FILM enters on its HOME release, never its cinema one** (owner's rule, 2026-12-29):
  AniList's "episode 1" of a film is a Japanese cinema showing, so the queue offered films nobody
  here could see, then dropped them after 21 days, months before the disc. « At home » = a digital
  or physical release in ANY country, or a platform in France; a cinema date never counts, French
  or not. Pure half [domain/filmReleases.ts](src/lib/domain/filmReleases.ts), fetch
  [providers/tmdb/films.ts](src/lib/providers/tmdb/films.ts) (cron step `filmReleases` + the page's
  refresh button; needs `tmdbToken`, without it a film just waits undated). Until then a
  plan-to-watch film sits in `waitingFilms` (« Films en attente », folded), and films never appear
  in `upcoming`; a film SEQUEL is offered under the same test. No fixed delay could replace the
  lookup: 3 to 12 months, measured on 17 films. ⚠️ TMDB gives no platform arrival date, so
  `platformsSince` is when WE first saw one, and `null` = already there at the first check, which is
  not news. ⚠️ Past `PRESUMED_HOME_DAYS` (540) a film is backlog: available, never news, not asked
  about. The TMDB id is anime-lists', else a search on title AND date (14 of 36 recent films were
  missing from anime-lists; the search found 13). Pinned in
  [tests/domain/filmReleases.test.ts](tests/domain/filmReleases.test.ts).
- ⚠️ **A refresh REPLACES the stored slots inside its window** (`mergeAiringWindow`):
  a delayed or cancelled episode must leave, or the queue announces an episode that
  never comes. History outside the window accumulates.
- ⚠️ **`aired` is `null` when unknown, never 0** (`airedState`): an airing show with
  no schedule must not read "caught up". A FINISHED show is its `numEpisodes`; a show
  on a break with nothing aired in the window counts up to its announced next episode
  (One Piece, three months between 1180 and 1181).
- **The episode log, `user/watch_log.json`** ([user/watchLog.ts](src/lib/user/watchLog.ts)
  over [domain/watchLog.ts](src/lib/domain/watchLog.ts)) — one row per episode, the
  clock that replaces SIMKL's single `watched_at`. Written ONLY through
  `scrobble()` in [user/scrobble.ts](src/lib/user/scrobble.ts) — behind
  `POST /api/anime/animes/[id]/scrobble` (`{ episode, at?, source }`) and the Plex webhook — the one door
  every reporter uses after resolving its own title to a canonical id. It logs, then
  writes the personal state through `writePersonal` per `scrobbleDecision`:
  ⚠️ an episode past a KNOWN count is a 422 (Plex's absolute numbering on a
  multi-cour show — clamping would complete the wrong title); ⚠️ so is anything past
  episode 1 of a title with NOTHING out (`airedState(...).aired === 0`), whatever count
  it announces — ep 1 passes, the catalog may say unaired until the night's sync on
  premiere day; progress never goes
  down; `completed` is never touched; the last episode completes a title only once its
  run is over (`isRunOver`, next bullet); ⚠️ `dropped` is never resumed (below); anything else becomes `watching`. ⚠️ A duplicate (same episode within
  6 h — Plex and the extension can both see one viewing) writes NOTHING on either
  side. Not `/api/anime/watched`, which is quick edit's unrelated watched-list query.
- ⚠️ **« Terminé » has two halves, and neither is enough alone.** (1) At the viewing,
  `isRunOver` ([domain/airing.ts](src/lib/domain/airing.ts)), the one test shared by
  `scrobbleDecision`, « Tout marquer vu » and `resumePatch`: the catalog says finished, OR
  the schedule shows the last episode out with none still to come. The catalog alone lands
  with the nightly sync, hours after a finale is watched (live, 2026-12-27: 6 weekly shows
  stuck at 12/12 `watching`, unnoticed while SIMKL still completed them for us). (2) At night,
  the cron step `completeWatched` ([user/completeWatched.ts](src/lib/user/completeWatched.ts))
  completes every `watching` title whose run is over and whose episodes are all under the
  progress or logged (`completionPatch`), on every provider. ⚠️ The latest logged viewing must
  be the LAST episode, or a rewatch would be completed overnight on its first run's rows.
- ⚠️ **A MAL ingest never overwrites an entry edited since its first read** (`readSince`, a
  required argument of `upsertAnime`; [domain/malIngest.ts](src/lib/domain/malIngest.ts)).
  Big-sync reads the current season in its first seconds and saves ~15 min later, so it undid
  every edit made in between: 5 of the 9 titles `completeWatched` first completed
  (2026-12-28), logged as `mal-external` though nothing outside had written.
- **The pre-log history was backfilled once from a SIMKL dump** (2026-12-06, after SIMKL
  was disconnected): `node scripts/import-simkl-watch-log.js <dataPath> <anime.json>
  [--dry-run]`, the dump being `tv-show-app/scripts/simkl-dump.mjs`' raw
  `/sync/all-items/anime?episode_watched_at=yes`. Rows carry `source: 'simkl'` — NOT a
  `WatchSource`, so the scrobble route still refuses it, and `/activity` renders it like
  SIMKL's own clock (no label). Rules in the pure [domain/simklLogImport.ts](src/lib/domain/simklLogImport.ts),
  pinned in tests: ⚠️ a run of 3+ rows of one title under 5 min apart is a "mark all" click
  and is dropped (2,916 rows — its date is the click's; the progress already says they were
  seen), season 1 only, and ⚠️ a title whose SIMKL numbering runs past the local count is
  skipped WHOLE (6: SIMKL folds Kara no Kyoukai's films into one entry, its K-On!! resolves
  to a one-episode special). Never through `scrobble()` (that would write MAL/AniList per
  row); through `appendWatchEvent`, so the 6 h rule held against the live rows and a re-run
  adds nothing. Measured on the live store: 30 → 9,113 rows on 668 titles; the watch queue
  unchanged except « vus récemment » gaining episode numbers.
- ⚠️ **A report never undoes a drop — « Tu l'as repris ? »** ([domain/resumePrompts.ts](src/lib/domain/resumePrompts.ts),
  store [user/resumePrompts.ts](src/lib/user/resumePrompts.ts)). Live case (2026-12-14): a show
  dropped at 18:21, Crunchyroll dated the episode being watched 18:27, the extension reported
  it at 18:34, and `scrobbleDecision`'s old "dropped → watching" undid the drop on MAL and
  AniList with nothing on screen. From Plex or the extension a dropped title's viewing is now
  LOGGED and becomes a question at the top of `/to-watch`, with nothing written to any provider;
  « Oui, en cours » writes `watching` (`completed` on a finished show's last episode), « Non »
  keeps the drop, and either moves the progress up to the highest episode seen
  (`POST /api/anime/animes/[id]/resume-prompt { resumed }`). ⚠️ **No time window**, on
  purpose: the store keeps no drop date (MAL's `updated_at` moves on any edit, AniList has none),
  and the extension can send an episode days late, so a window guesses wrong in both directions.
  ⚠️ A tick on the detail page's strip (`source: 'app'`, the owner's click beside the status
  control) moves the progress and keeps the drop — no question. ⚠️ A stale question is dropped
  twice: any status write through `writePersonal` clears it, and `resumeQuestions` ignores a
  title no longer `dropped` on read. `on_hold` and `plan_to_watch` still resume on their own.
- ⚠️ **While SIMKL is connected it stays first in personal precedence and is
  score-only as a writer**, so a scrobbled progress does not show as the effective one
  until SIMKL is disconnected. Expected during the transition, not a bug.
- **`GET /api/anime/watch-queue`** ([domain/watchQueue.ts](src/lib/domain/watchQueue.ts)):
  `toWatch` (`watching` with episodes out, newest release first; then a `plan_to_watch`
  title ONLY as a premiere — ⚠️ decided off the schedule's episode 1 within 21 days,
  never off MAL's month-precise `startDate`, or the backlog re-enters), `unknown`,
  `caughtUp` (a count), `upcoming` (45 days), `recentlyWatched` (the later of the log
  and SIMKL's clock). Network-free, and the contract a future TV-series app would read,
  hence titles and posters on every item.
- **The detail page's episode strip** ([EpisodeStrip](src/components/anime/EpisodeStrip.tsx),
  pure half [domain/episodeStrip.ts](src/lib/domain/episodeStrip.ts), route
  `GET`/`POST /api/anime/animes/[id]/episodes`) replaced the progress number field, and the
  personal editor moved into the hero with it. A pill is ticked when it is at or under the
  progress OR logged; ticking is a `scrobble()` dated now (`source: 'app'`), so it follows
  every rule above. ⚠️ Unticking N is the ONE path where progress goes DOWN (to N − 1, and
  `completed` reopens) — the owner asked for it on that episode; `scrobbleDecision`'s "never
  down" is about late reporters. « Tout marquer vu » writes the progress, and its date choice
  decides the log: « à leur date de diffusion » (default — tv-show-app's bulk mark, owner's
  request 2026-12-20) logs each newly ticked episode AT ITS AIR DATE (`planMarkAll`, counted
  by a `dryRun`, confirmed, one write), « sans date » logs nothing. ⚠️ Never "now": a row per
  episode dated now would fake a binge at the top of `/activity`, so an episode with no known
  air date gets no row and is ticked by the progress alone; nor does an episode already ticked
  (under the progress or logged) — a catch-up, never a rewatch. Dates come from
  [domain/airDates.ts](src/lib/domain/airDates.ts), first answer wins: AniList's slot (there
  from ~2016, measured: 27 of 28 older full fetches empty); else a weekly run at MAL's JST
  broadcast time, ⚠️ only when the day-precise start and end are exactly N − 1 weeks apart
  (434/463 slots exact to the minute against real schedules; the check is what stops a break
  shifting every later date); else the premiere (start date) and a finished show's finale (end
  date). A month-precise date dates nothing. Pinned in
  [tests/domain/airDates.test.ts](tests/domain/airDates.test.ts). Air dates for a title
  outside the cron's scope come from `ensureFullSchedule` (whole schedule, once; again daily
  while airing), marked `fullAt` on the airing entry — the window refresh keeps it.
- The MCP cannot write either file: `recordWatchEvent(s)` and `removeWatchEvents` are name-blocked,
  `providers/anilist/airing`, `user/scrobble` and `user/resumePrompts` are in `WRITE_MODULES`.

### Plex webhook — the first reporter

`POST /api/anime/plex/webhook` ([api/anime/plex/webhook.ts](src/pages/api/anime/plex/webhook.ts)), set in
Plex → Settings → Webhooks (Plex Pass). Multipart with the JSON in a `payload` part, so
`bodyParser: false` and a small parser in the route. Only `media.scrobble` (~90% of the
runtime, or a scrub past it), only an episode or a film, only from a library whose TITLE is
in `plexAnimeLibraries` (default `Anime`) — `TV Shows` belongs to tv-show-app
(`D:\Workspaces\tv-show-app`, NAS port 12355, its own second webhook).

- **Anime FILMS sit in Plex's general `Movies` library**, not in `Anime` (35 of its 312 resolve
  to an anime on the live server: AKIRA, Paprika, Kimi no Na wa…). So a film from a
  `plexMovieLibraries` library (default `Movies`) is taken too, but ONLY when its tmdb movie id
  resolves through anime-lists — routing is the pure [domain/plexLibrary.ts](src/lib/domain/plexLibrary.ts),
  pinned in [tests/domain/plexLibrary.test.ts](tests/domain/plexLibrary.test.ts). ⚠️ A non-anime
  film there answers `200 { ignored: 'not anime' }` and is NOT logged: it is the normal case, and
  logging it as a failure would bury the `scrobble` channel under every Marvel film. An episode
  from a film library is never taken.
- ⚠️ **anime-lists files many franchise films as specials of their show, with no TMDB movie id**
  (Patlabor, 2027-01-02: viewing dropped as « not anime », logged nowhere). So a film falls back on
  its IMDb id (`filmImdb`, `type: MOVIE` rows only; ⚠️ an id on several films is null, never a
  guess), Plex's or TMDB's ([providers/tmdb/filmIds.ts](src/lib/providers/tmdb/filmIds.ts), cached in
  `cache/tmdb_film_ids.json`), here and in `by-tmdb-movie`. A JAPANESE ANIMATED film that still does
  not resolve is logged as an error; without `tmdbToken` it stays silent. Bump `MAPPING_VERSION`
  when `reduceFribbRow` keeps a new field.
- **Ownership rule with tv-show-app (owner's decision, 2026-12-06):** both apps log the VIEWING of
  an anime film (a fact; the duplicate is harmless), but its score and status are owned HERE.
  tv-show-app reads them through `GET /api/anime/by-tmdb-movie?ids=…`
  ([by-tmdb-movie.ts](src/pages/api/anime/by-tmdb-movie.ts)): `{ known: { [tmdbMovieId]: { id,
  title, score, status, ratingIntent, path } } }`, an absent id = not an anime this app has,
  same anime-lists resolution as the webhook (IMDb fallback included, waiting 2 s at most for TMDB), open CORS. ⚠️ TMDB MOVIE ids only — a tmdb tv id is
  another id space and may collide.

- ⚠️ **The payload's `Guid` array is the EPISODE's**, and the show appears only as an opaque
  `plex://show/…` guid (live-verified: Shiki ep 7 carried tvdb 2522181, the show is 172941).
  So [providers/plex/client.ts](src/lib/providers/plex/client.ts) asks the Plex server for the
  show's tvdb/tmdb ids (`/library/metadata/{grandparentRatingKey}?includeGuids=1`) and for the
  library's `showOrdering` — which needs `plexUrl` + `plexToken` (settings, env `PLEX_URL` /
  `PLEX_TOKEN`). The owner's Anime library is `tmdbAiring`.
- **(show, season, episode) → one title** is [providers/plex/resolve.ts](src/lib/providers/plex/resolve.ts)
  (`resolveEpisodeToCanonical`, `resolveMovieToCanonical`): the ONE resolver for any reporter that
  speaks TVDB/TMDB, the webhook today, a player tomorrow. It asks Plex nothing (the caller brings the
  show's ids and file list), writes nothing, and is resolve-only against the registry (AniList id,
  then MAL). Dataset: Fribb's anime-lists, cached reduced in `cache/anime_mapping.json`
  ([providers/plex/mapping.ts](src/lib/providers/plex/mapping.ts), lazy, refreshed weekly, a failed
  refresh keeps the stale copy).
- **The season rule comes first**, [domain/animeMapping.ts](src/lib/domain/animeMapping.ts). ⚠️ An
  entry is picked by season AND the largest `episode_offset` below the episode, then renumbered (AoT
  S3E13 → Part 2 ep 1); ⚠️ two entries at one offset (most season-0 specials) is null, never a
  guess. Pinned in [tests/domain/animeMapping.test.ts](tests/domain/animeMapping.test.ts).
- **What the season cannot say is [domain/episodeResolution.ts](src/lib/domain/episodeResolution.ts)**,
  pinned in [tests/domain/episodeResolution.test.ts](tests/domain/episodeResolution.test.ts). Measured
  2026-12-22 on the owner's viewed anime episodes: 1,893 → 3,589 of 3,616. ⚠️ Plex MISREADS numbers in
  titles (« Naruto - 116 - 360 Degrees » is S1E360): refused when the file states another number.
  Entries with no season at all (One Piece, Naruto, Fairy Tail) are numbered in ABSOLUTE episodes.
  ⚠️ But the index is not always absolute (Fairy Tail S5 restarts at 1 where S2-4 do not), so past
  season 1 the show's other files have to show it. A season past the last one the library's database
  has is read in the other database (Bleach S17), ⚠️ never a hole below it. `SEASON_EXCEPTIONS` is the
  last resort (Fairy Tail S5, Jormungand S2). ⚠️ Every doubt is a refusal, and without the file list
  the new rules all refuse.
- ⚠️ **Every non-success lands in the `scrobble` log channel** (unmatched show, no mapping,
  not in the catalog, Plex unreachable): Plex ignores the response, so a 422 logged nowhere
  is a viewing lost without a trace. `at` is Plex's `lastViewedAt`.
- Known gaps: files Plex numbers wrong (renaming or re-matching them in Plex fixes it), most
  specials, shows absent from anime-lists; no `Account.id` filter, so a shared Plex server would scrobble every account.

### Browser extension — Crunchyroll and ADN, by their watch HISTORY

[extension/](extension/README.md), a plain-JS MV3 extension loaded unpacked (ignored by eslint).
It reads each site's own watch history with the browser's session — SIMKL's import, not a
player watcher — so a viewing on the TV or the phone counts too.

- **Crunchyroll**: the service worker polls `/content/v2/{account}/watch-history` every 15 min
  (bearer from `/auth/v1/token` `grant_type=etp_rt_cookie`, the web client id read off the
  page's inline `__APP_CONFIG__`; never stored). **ADN**: `gw.api…/viewing/history`, but the
  token is in the page's localStorage, so it is read from a content script whenever an ADN page
  is open. Both rows carry series id, season, episode number, date and a fully-watched flag.
- ⚠️ **A site season is CONFIRMED by the owner once, never guessed** ([domain/streamMapping.ts](src/lib/domain/streamMapping.ts),
  store `user/stream_mappings.json`): no dataset maps either site, and a title search cannot
  tell cours apart. `POST /api/anime/extension/scrobble` HOLDS an unconfirmed season's episodes
  in `user/stream_pending.json` and answers `pending` + the list of waiting keys; the extension
  only badges and fires a Chrome notification (once per new season) that opens
  [/stream-mappings](src/pages/stream-mappings.tsx) — the confirmation lives in the APP, where a
  poster grid and a search fit, never in the popup. Candidates are ranked WATCHING first (live:
  Shadows House S1 → the watching TV entry, ADN's Sword S2 → its Season 2) — ⚠️ but a title with
  nothing aired goes LAST whatever its status, and is never pre-selected: an announced sequel is
  routinely `plan_to_watch`, so on status alone Frieren S1 rewatched on Crunchyroll pre-selected
  *Golden Land Arc* (2027). Confirming (`POST /api/anime/extension/mappings`) replays the held
  episodes server-side in viewing order; ⚠️ it is REFUSED (422 + `code`, nothing saved) when a held
  episode would bounce off the title (`scrobbleRejection`), since saving would drop the held
  viewings and point every later episode at a title that refuses them. A confirmed mapping is corrected in the same editor (« Modifier » under the pending seasons, same POST): ⚠️ only what comes NEXT moves — episodes already recorded stay on the old title, nothing is migrated.
  ⚠️ `addPending` holds one viewing (episode + date) ONCE: the extension re-reports it until it is
  confirmed, and a duplicate would be replayed twice. ⚠️ An offset renumbers a site that continues its
  numbering across cours, and an episode below it is null, never clamped to 1. Pinned in
  [tests/domain/streamMapping.test.ts](tests/domain/streamMapping.test.ts).
- ⚠️ **Crunchyroll is read in `en-US`**, whatever the site's language: the catalog has no French
  titles, and `locale=fr-FR` ("Les Carnets de l'apothicaire") found nothing at all. A bare
  "Season 1" names nothing and is dropped from the query (`GENERIC_SEASON`), the series title
  searching instead. The offset is PROPOSED from the season's own first episode
  (`/content/v2/cms/seasons/{id}/episodes`, cached per season in the extension and sent as
  `seasonFirstEpisode`; live: Apothecary S3 starts at E49 → 48) — the held episode alone cannot
  say where a continued numbering starts. Candidates are computed when the page asks, so they
  never go stale.
- The extension keeps a per-site checkpoint (newest date handled), moved only once the app
  answered; the first run starts 24 h back. Duplicates across reporters fall to `scrobble()`'s
  window. ⚠️ **The checkpoint alone loses episodes**: it passes every row it read, finished or
  not, and Crunchyroll marks an episode watched later WITHOUT moving its date (live: The
  Vermilion Mask E9, polled unfinished, then `fully_watched` at the same 18:34:38 — never sent).
  So an unfinished row is remembered (`unfinished`, 7 days) and sent the poll it turns finished,
  whatever its date; and an extension UPDATE rewinds every checkpoint 48 h, safe because a
  re-reported viewing is « déjà compté » and a held one is held once. Holds and dismissals land
  in the `scrobble` log channel, so "did the app ever receive it" has an answer on its side. `user/streamMappings` is in the MCP's `WRITE_MODULES`.

### "/activity" — « Fil d'activité », the watch history

[/activity](src/pages/activity.tsx) over [api/anime/activity](src/pages/api/anime/activity.ts):
what you watched, newest first, grouped by day. The main list cannot express
it — "group by day" is not a filter combination.

- **Two clocks, merged by [domain/activityFeed.ts](src/lib/domain/activityFeed.ts).**
  The episode log (`user/watch_log.json`, see "Watch queue") gives one row per
  EPISODE with its reporter (Plex / the extension / the app); SIMKL's
  `watched_at` gives one date per title and is the only history from before
  the log was wired. ⚠️ A SIMKL date is dropped only when a logged viewing of
  the SAME title sits within `DUPLICATE_WINDOW_MS` of it — never "the title
  has a log entry", which would erase its whole pre-log history the day one
  episode was logged. Pinned in [tests/domain/activityFeed.test.ts](tests/domain/activityFeed.test.ts).
  « Par franchise » counts other TITLES in `alsoWatched`, not other rows, or a
  binged season reads as a dozen shows. `available` is true on either clock.
- **Held streaming episodes are listed above the feed** with the same
  [PendingCard](src/components/anime/streaming/StreamMapping.tsx) as
  `/stream-mappings` (folded behind « Confirmer… »), so a viewing missing from
  the feed can be confirmed where it was looked for; confirming bumps the feed's
  reload token, since the replay lands in the log. The one write on this page.
- **Before the log, SIMKL's `watched_at` was the ONLY usable clock** (and it
  still is for older history). Re-measured on the live store when the page was built: SIMKL
  650/691; MAL's `updated_at` present on all 712 but spread over just 114
  distinct days with 183 sharing one (a bulk-sync artefact, not a history);
  AniList's import carries **no date field at all**; `LocalPersonalEntry.
  updated_at` is an edit mtime, a different question. Same finding the reco
  backtest harness rests on. Read through `getLastWatchedAt` in `domain/animeUtils.ts`, so every
  "most recently watched" order (this page, quick edit's « Vu récemment ») reads the same clock.
- ⚠️ **`watched_at` advances per EPISODE, not per completion** — the most recent
  rows are `watching` at partial progress, which is what makes this a feed
  rather than a completion log. It is also the ceiling: SIMKL gives exactly ONE
  timestamp per title, so the page can say "last watched Slime S4 at 19/24 on
  the 21st" and can never say which day episode 18 was. A real per-episode log
  needs SIMKL's activity endpoint captured on every sync — a different project.
- **`available: false` is its own render state**, distinct from "no results": on
  a MAL-only, AniList-only or keyless install the page says the store has no
  watch clock instead of looking broken. Measured **before** the filters, or a
  narrow filter would misreport a SIMKL install as having no history. Same
  declare-the-degraded-mode posture as `RecoRefreshSources` (B4). `undated` is
  reported next to the count for the same reason.
- **Days are grouped CLIENT-side.** `watched_at` is a UTC instant and only the
  browser knows the reader's timezone; grouping server-side would file a 23:30Z
  session under the wrong day for anyone east of Greenwich. The API returns a
  flat sorted list and the page cuts it into local days — so a day may straddle
  a page boundary, which merely repeats its header.
- **« Grouper par : Franchise » (`grp=franchise`) is SIMKL's list instead** — one
  row per franchise (wide `getFranchiseIndex` scope), its most recently watched
  entry standing for it with a `+N` count, flat with no day headers, so an old
  show being rewatched sits at the top. ⚠️ Collapsed **server-side** (`group=
  franchise`), unlike the day cut: the feed is paged, and a franchise's older
  entries live on later pages only the server sees. `total` then counts franchises.
- **No sort key**, deliberately: the feed's order IS the clock, so a sort control
  would contradict the page — the same reasoning that keeps `sort` off
  `/recommendations`. `statuses` (`st`) is the one filter outside the shared
  narrowing set, because the feed mixes `completed`/`watching`/`dropped` by
  nature and "only what I finished" is the question most often asked of a
  history.
- **The SIMKL sync button lives here, not only on /connections**, because this
  is the one page whose freshness depends entirely on that delta. Gated on
  `byId.simkl?.connected` — token presence, the same predicate the write path
  uses, so the button cannot disagree with what the sync will do. It bumps a
  `reloadToken` rather than touching the filters; the delta rewrites
  `personal/simkl.json`, whose mtime invalidates the row cache, so the refetch
  sees the new dates (live-verified: a sync returning "3 updated" moved the top
  row and opened a new "Aujourd'hui" group).

### "/stats" — repartition of the statused list

A read-only analysis surface at [src/pages/stats.tsx](src/pages/stats.tsx), its own
route with its own lean URL state ([useStatsUrlState](src/hooks/useStatsUrlState.ts):
just `st` statuses + `dim` dimension). Six dimensions, each a top-50 ranked by
share desc: studios, seiyuu (with portraits), technical staff, producers, tags,
genres.

- **Scope is the STATUSED list** (`getEffectiveStatus` defined), not the ~25k
  crawled catalog — a repartition over never-watched titles would describe MAL's
  catalog rather than the user's taste. Unlike the tier board, `plan_to_watch` IS
  offered (asking what your backlog is made of is legitimate; you just can't rate it).
- **A score range narrows it further** (`smin`/`smax` URL keys → `minMyScore` /
  `maxMyScore` on `ComputeStatsOptions` and on the `my_stats` MCP tool), because
  the flat ranking measures **volume**, which tracks how much of a genre exists
  as much as it tracks taste. Live-measured on the statused list: Action leads at
  55.9% overall but Drama overtakes it inside the 9-10 band (54.7% vs 51.8%), and
  Comedy leads the ≤5 band — the divergence is the whole point of the control.
  Bounds are on the **owner's own** score, hence not named `minScore`/`maxScore`
  like `NarrowingFilters`' community-mean bounds. **Either bound present drops
  UNRATED titles**: "what are my 9s made of" is a question about scored titles.
  The two `<select>`s clamp each other rather than letting an inverted range
  blank the page.
- **Aggregation counts DISTINCT anime, never credits** — a seiyuu voicing three
  characters in one show counts once. Multi-valued dimensions sum past 100% on
  purpose (a title has many genres); the percentage reads "X% of your list
  features this", denominator = filtered title count.
- **Computed server-side** ([api/anime/stats.ts](src/pages/api/anime/stats.ts) over
  the pure [src/lib/domain/stats.ts](src/lib/domain/stats.ts)), same reasoning as `/quick-rate`:
  shipping ~600 records PLUS their cast entries to rank them in the browser would
  be tens of megabytes for a few kilobytes of output. The cast slice is read
  separately — it is deliberately not in `getAnimeForDisplay()`'s join.
- **Four dimensions are free off the record** (studios/genres from `catalog`,
  tags/staff from `sources.anilist`); **seiyuu and producers are not** — both come
  from the lazily-filled cast slice, so every dimension reports its own `covered`
  count and the two cast-backed ones offer the sweep button when titles are missing.
- Staff rows link to `/credits/staff/[id]`; **seiyuu rows deliberately do not** —
  that page scans production credits, which never contain voice actors (see the
  Cast section above).

### "/connections" — split by ROLE, one card shape per provider

[src/pages/connections.tsx](src/pages/connections.tsx) is two groups — **Catalogue** and **Mes listes** — each mapping `providersWithRole(role)` over a single [ProviderCard](src/components/anime/connections/ProviderCard.tsx) (E1–E4 — docs/DECISIONS.md). It replaced four hardcoded provider-named sections plus a 24-prop `DataSyncSection` catch-all.

- **A card is a (provider, role) pair, not a provider.** MAL and AniList render twice, and **the auth kind is read from the role** — which is the point: AniList's catalog card says "aucun compte requis" (its metadata sync and bulk crawl are anonymous) while its list card asks for OAuth. Filing the two together is what made an unauthenticated action look like it needed a login. A dual-role provider shows its account control in the **personal** group only; the catalog card states the requirement and points at it.
- **Status comes from `GET /api/anime/providers`** via [useProviderStatuses](src/hooks/useProviderStatuses.ts) — the *only* client reader, shared with the header badges. `connected` is token **presence** (same predicate as `isPersonalProviderEnabled`, so a badge cannot disagree with the write path); `tokenValid` is separate, and `connected && !tokenValid` renders as an amber "session expirée" rather than as "not connected".
- **The header badges are one component** ([ConnectionBadges](src/components/anime/ConnectionBadges.tsx)) over that one fetch, replacing three near-identical stateful wrappers. `local` gets a badge **only while enabled** — an off local provider is not a connection.
- **`local` has a card**: active/inactive, entry count, precedence rank, why `auto` switched it off, and a link to `/settings`. On a keyless install it is the only active personal provider, and it previously appeared nowhere in the UI.
- **Actions are NOT abstracted.** Each provider's sync stays its own block in [CatalogRoleActions](src/components/anime/connections/CatalogRoleActions.tsx) / [PersonalRoleActions](src/components/anime/connections/PersonalRoleActions.tsx), passed to the card as children — MAL's seasonal crawl, SIMKL's delta and AniList's GraphQL batch are different operations (docs/DECISIONS.md). Only the card around them is uniform. Note MAL's list sync is a *personal*-role action while big-sync/historical-crawl are *catalog* ones; the sync-error state is split the same way.

### "/playlists" — watch lists curated by Claude, never by the owner

[/playlists](src/pages/playlists/index.tsx) (a card grid) and [/playlists/[id]](src/pages/playlists/[id].tsx) (one list in
watch order, with each entry's reason; 404 once Claude deletes it) — both SSR, no API route, both projecting through
the server-only [curated/playlistView.ts](src/lib/curated/playlistView.ts) — render `curated/playlists.json`, written ONLY by
scheduled Claude sessions through four MCP tools — `list_playlists`, `create_playlist`, `edit_playlist`,
`delete_playlist` — the morning-digest idea applied to anime: short coherent lists around a mood, a theme, a
box, a creator. Store [curated/playlists.ts](src/lib/curated/playlists.ts), pure gate
[domain/playlists.ts](src/lib/domain/playlists.ts). A playlist is a title, optional description / emoji /
`image` (an http(s) URL or a canonical id whose AniList banner, else poster, is resolved at render), and 1-10
entries in watch order, each with an optional `reason`.

- ⚠️ **A bad entry list is REJECTED whole, never repaired** (`checkEntries`): >10, a duplicate or an unknown
  id fails the call with every problem listed. The writer reads its result back, and a silent truncation would
  leave it believing the playlist holds what it sent. Pinned in [tests/domain/playlists.test.ts](tests/domain/playlists.test.ts).
- **Delete is open here and nowhere else**, because the objection behind `deleteBox` — labeling that exists in
  one place — does not apply: these are a model's proposals. `edit_playlist`'s `entries` REPLACES the list
  (≤10 lines whose order is the watch order) and returns `before`.
- **A grid, not every list stacked in full**: the lists accumulate, and at ten playlists of up to ten titles the
  stacked page was a hundred rows to scroll past. `/boxes`' list → présentation shape. A card shows the banner, or a
  mosaic of the first posters when the playlist has no `image`, plus « N/M déjà vus » (any status but « à voir »).
- **It feeds nothing.** No ranker reads a playlist; folding Claude's picks back into the engine is
  `recoCredit`'s circularity.
- **« Grâce aux playlists »** ([user/playlistCredit.ts](src/lib/user/playlistCredit.ts), route
  `POST`/`DELETE /api/anime/animes/[id]/playlist-credit`) is « Vu grâce à la reco »'s twin: a chip beside it in
  `PersonalStateEditor`, offered only while a playlist holds the title or once it is credited. It stores which
  playlists held the title AT CREDIT TIME, since a playlist may be rewritten or deleted later, and is idempotent
  on the date. `list_playlists` returns it (`creditedAt` per entry + a `credited` list that outlives deleted
  playlists) — the curator's only real feedback. ⚠️ The MCP reads it and must never write it
  (`addPlaylistCredit`/`removePlaylistCredit` blocked by name in eslint): a model crediting its own playlists
  would grade itself.

### MCP — the store as a read-only tool surface

`POST /api/anime/mcp` ([mcp.ts](src/pages/api/anime/mcp.ts)) exposes the local record to an MCP
client (`claude mcp add --transport http anime-tracker http://<host>:12350/api/anime/mcp`). Twenty-four
tools, in [mcp/server.ts](src/lib/mcp/server.ts) (schemas) over [mcp/tools.ts](src/lib/mcp/tools.ts)
(handlers): `search_anime`, `get_anime`, `list_anime`, `list_genres`, `my_stats`, `recommend`,
`similar_to`, `tier_list`, plus the box and group tools — `list_boxes`, `get_box`,
`box_candidates`, `create_box`, `edit_box`, `list_groups`, `create_group`, `edit_group`, the
profile tools `list_profiles`, `create_profile`, `edit_profile`, `set_box_profile`, and the curated
playlist tools `list_playlists`, `create_playlist`, `edit_playlist`, `delete_playlist` (see "/playlists").

⚠️ **`get_box` is the one to start from when proposing**, not `box_candidates`: it returns the
box's UNITS, its « écartés », the composition block and the ranking in ONE call, because a
proposal needs all four at once. Reasoning off `box.count` over-weights whatever the owner filed
most granularly; re-proposing an écarté is the one thing that set exists to prevent; and the
composition is what says whether the ranking below it is strong (content axis) or drifting (form
axis). Its `suggestedGroups` names the provider franchises a box is over-counting with no
regroupement collapsing them — the group nudge in tool form.

- **Read-only about the RECORD, enforced — with three named carve-outs: boxes, groups, profiles.** A *second* `files`
  block in [eslint.config.mjs](eslint.config.mjs) fails the build when anything under
  `src/lib/mcp/**` or `api/anime/mcp.ts` imports a write path — the same posture as the
  client-safety guard below, not a convention. **Ratings, statuses, hides and syncs stay
  unreachable**, and that is the point rather than caution: the owner's score is the ground truth
  every ranking here is measured against (`scripts/backtest-reco.js` grades the engine on exactly
  those labels), so a model writing one would be marking its own homework.
- **Boxes are the exception, opened deliberately.** `@/lib/reco/boxes` is importable because a box
  is a *judgement the owner is trying to articulate*, and "what do these eight shows have in
  common" is the thing a model is genuinely good at — measurably better than `rankBoxCandidates`,
  which cannot see a form or tone axis at all. ⚠️ **`deleteBox` is still blocked by name**, via an
  `importNames` entry rather than the blanket pattern: filling a box wrong costs a few chip clicks
  to undo, but dropping one throws away labeling that exists in exactly one place and that no
  provider can re-supply. Keep any future carve-out this shape — a named exception with a stated
  reason, never widening the pattern list.
- **« Mes regroupements » is the SECOND writable surface**, opened once the box tools existed to
  make it useful. Naming what several cours have in common is exactly what a model is good at, and
  the blast radius is contained by the two-step shape the data model already had: `create_group`
  changes **no ranking at all** until a box declares it, so a grouping made for one box is never
  silently imposed on another. `edit_group` returns `declaredBy` — every box a membership edit
  moves — and its description says to report that rather than let it be discovered.
  ⚠️ **`deleteGroup` stays blocked by name**, `deleteBox`'s carve-out in the same shape and for
  the same reason: creating and editing are proposals the owner reads, deleting is a loss of
  labeling that exists in exactly one place.
- **Reco profiles are the THIRD writable surface** (opened 2026-11-29 on the owner's request,
  reversing docs/recoProfiles/DESIGN.md §9): `list_profiles`, `create_profile`, `edit_profile`,
  `set_box_profile`. The §9 objection — "a model able to set one would be tuning the answer it is
  about to give" — was weighed against three facts and lost: a profile re-weights ONLY the boxes
  attached to it (never « Pour toi », the « Recommandé » mark or a score), it is a named object the
  owner sees on `/profiles` and on the box, and it is not evaluation data (no harness grades on
  it), so it lacks both what makes a seed mute dangerous (an invisible subtraction) and what makes
  a score untouchable (ground truth). What replaces the block is DISCLOSURE on every write:
  `usedBy` names the boxes an edit re-ranks, `edit_profile` returns `before`, `set_box_profile`
  returns `previous` (so either can be undone), and both return `preview` — the box recos tab's top
  10 ranked through `previewProfile` against the same tab with no profile, each row tagged
  `new` / `up N` / `down N` / `same`, the profile page's "against Défaut" framing. That preview
  reaches the network (MAL + AniList crowd edges, cached per anchor), `similar_to`'s cost.
  `edit_profile` is INCREMENTAL (`set` / `reset`), never a replacement, `edit_box`'s reason; and
  ⚠️ `reset` DELETES the key (`resetProfileField`) — writing a base value to mean "default" would
  freeze one ranker's base into the map. The tool descriptions say to write only on the owner's
  explicit request and name the measured pitfalls (`popularity` near -1 rewarding obscurity
  outright; both crowd sources at 0 letting the whole catalog in with nothing vouching for
  quality) — that discipline is the model's, not the build's, and is the accepted trade.
  ⚠️ **`deleteProfile` stays blocked by name**, `deleteBox`'s carve-out. `get_box` /
  `box_candidates` still rank through the attached profile and return it as `profile`, and a
  craft-family hit in `matched` still means "more by this person", not evidence of the axis.
- **The tools are thin adapters over the existing domain functions**, never a second
  implementation: `searchCatalog`, `computeStats`, `computeFeed`, `loadSimilarTo`,
  `applyNarrowingFilters`, `sortAnimeRecords`, `tierGap.ts`, `getListMarks`. A tool needing new behaviour gets it
  in `domain/` or `reco/`, where the pages can reach it too.
- **The binding constraint is TOKENS, not bytes** — a tool result is text in a model's context
  window. [mcp/project.ts](src/lib/mcp/project.ts) is the projection layer, and it never emits
  `sources`, `provenance` or `pictures`: that is the bulk of a record and none of it means anything
  to a model. Same server-side-projection posture as `/api/anime/quick-rate` and
  `/api/anime/catch-up`, only stricter. ⚠️ The `jsonStore` shared-reference contract applies —
  every projector BUILDS a new object and must never trim a record in place.
- **A fresh server per request** (`sessionIdGenerator: undefined`, `enableJsonResponse: true`)
  costs nothing: the expensive state is the module-level parse cache and row cache, which survive.
  ⚠️ Next's `bodyParser` stays **ON** — the parsed body is `handleRequest`'s third argument, so the
  streaming-route reflex of disabling it (as `mal/big-sync.ts` does) makes every call hang.
  Unauthenticated like every other route here, riding the same LAN boundary.
- **`similar_to` is the one tool that reaches the network** (MAL + AniList crowd edges, via
  [similarFetch.ts](src/lib/reco/similarFetch.ts)); every other tool is a pure store read. The
  memoize-on-row-array-identity trick is reused for its relation index and id map.
- ⚠️ **A tool description is part of the contract, not decoration.** Both wrong claims in the
  external audit (docs/audits/recommend-algo-notes.md) came from what this surface *showed*, not
  from the reader — which is why `projectWhy` now trims per sign, `recommend` states that negative
  contributions are model output, and `tier_list` spells out its filter asymmetry. Treat a
  misleading description as a bug of the same weight as a scoring bug. The box tools are
  written to that standard: `box_candidates` states in its own description that its ranking
  drifts on a tone axis and names the measurement, because a confident-looking ordering is
  exactly what a model would otherwise trust; `edit_box` says to CHECK `rejected`, since an
  unresolvable id comes back there rather than failing the call.

### Scheduled sync (cron-sync) — provider steps, none of them a gate

[cronSync.ts](src/lib/providers/cronSync.ts) is the one place scheduled work
is orchestrated, and since F1 it covers every provider, not
just MAL. It is **not** a generic loop (docs/DECISIONS.md): MAL's
seasonal crawl, SIMKL's two-phase delta and AniList's GraphQL batch are
genuinely different operations. What is uniform is *enablement* and *reporting*.

- **It is a lib module, not a route, because it has TWO entry points**:
  [api/anime/cron-sync](src/pages/api/anime/cron-sync.ts) (the NAS cron job,
  secret-authenticated) and [api/anime/sync-now](src/pages/api/anime/sync-now.ts)
  (the "Tout synchroniser" button at the top of `/connections`, ungated and
  fire-and-forget). Both are thin — the secret check and the response shape are
  all that differ. The rejected alternative was having the button fetch the cron
  route over localhost with the secret attached, `startBigSync`-style: that
  reintroduces a secret matched in two places plus a hardcoded `localhost:3000`.
  `startBigSync` keeps its hop because *that* route owns a run lock and an SSE
  stream; this orchestration owned nothing that couldn't move.
- **`runCronSync` holds the run lock itself**, not the routes — a per-route check
  lets the button and the 02:00 tick each pass their own and double every step.
  ⚠️ The lock covers the *orchestration*, not the whole run: `syncMal` starts
  big-sync over HTTP and returns immediately, and the last two steps are
  fire-and-forget by design; those three are serialized by their own locks.
- **The button is ungated for a NARROWER reason than the other Connections
  buttons.** meta-sync / catalog-crawl / catalog-sweep are ungated because
  AniList's catalog role is `anonymous` (E4). That does not carry here —
  `runCronSync` includes `anilistPush`, a provider *write*. It is ungated because
  pressing it *is* the user-initiated authorization on a single-user LAN app.
  Don't generalize either reason onto the other set of routes.

- **Ten steps, each isolated and non-fatal**: MAL catalog (big-sync via HTTP,
  which owns the run lock, then a 5-season historical crawl), SIMKL delta,
  AniList list import, the **AniList push** (`anilistPush`), the AniList season
  crawl (`anilistDiscovery`), the AniList back-catalog crawl
  (`anilistHistorical`, 3 years a tick), the airing schedules (`anilistAiring`,
  see "Watch queue"), the recommendations refresh (after `completeWatched`, the
  other scheduled WRITE, see "« Terminé » has two halves"), then the
  AniList metadata sync and catalog sweep. `seiyuuFavorites` (one AniList request per favourite seiyuu,
  see "Favourite people") runs just before a tenth, local step,
  `affinityMarks`, sits between the reco refresh and the two sweeps and touches no
  provider (see "Mark history").
  Each returns a `CronStepOutcome` and they are all echoed in the response
  — same "declare the degraded mode" shape as `RecoRefreshSources` (B4).
  `skipped: true` = not applicable (no account); `ok: false` = it should have run
  and didn't. **The handler answers 200 even when a step failed** — a non-2xx
  would tell the NAS cron job "nothing ran", which is exactly what F1 removed.
- ⚠️ **The 405 and 401 guards LOG before returning, and must keep doing so.**
  They are the only exits that produce no run at all, so a silent one is
  indistinguishable from a cron job that was never scheduled. Live case
  (2026-08-06): a `cronSecret` saved via `/settings` silently outranked the
  `CRON_SECRET` env var the compose cron container still sent — `resolveSetting`
  reads **stored before env** — so every 02:00 call 401'd for 11 days with
  nothing in `logs/connection_log.json`, the one log the Connections panel polls.
  Symptom was AniList progress frozen while MAL/SIMKL advanced, because
  `anilistPush` only ever runs from here. **The secret lives in two places by
  construction** (settings.json and the container env); `docker-compose.yml`
  substitutes `${CRON_SECRET}` into BOTH services so they cannot drift, but a
  stored `settings.json` value still wins over it and must be kept in sync or
  removed. Never log either value — only whether a header arrived.
- ⚠️ **The secret never goes into a `printf` format string, and never into the
  crontab.** The cron container writes it to `/run/cron_secret` with
  `printf '%s' "$CRON_SECRET"` — value as an **argument** — and the job reads it
  back with `$(cat …)`. Live case (2026-08-24): the old compose baked
  `${CRON_SECRET}` into printf's *format*, a metacharacter in the value
  truncated the output mid-quote, and `/etc/crontabs/root` ended up holding
  `… -H "Authorization: Bearer X2`. crond then ran `sh -c` on that every night —
  `/bin/sh: syntax error: unterminated quoted string`, nothing reaching the app,
  so **not even the 401 path above logged**: `connection_log.json` simply stops.
  That silence is the signature of a request that never arrived, as opposed to
  one that was rejected. Don't reintroduce a "keep the secret alphanumeric" rule
  in place of the `%s` argument — the rule is what failed.
- **The freshness indicator on `/connections` is the answer to both of those**,
  and it exists because both outages were **absences**: the 401 logged errors
  nobody was looking for, and the `printf` truncation logged *nothing at all*.
  A watermark (`sync/cron_health.json`, written by
  [providers/cronHealth.ts](src/lib/providers/cronHealth.ts)) is read by the pure
  [domain/cronFreshness.ts](src/lib/domain/cronFreshness.ts) and rendered in
  `SyncNowPanel`. It rides on `GET /api/anime/sync-now`, which the page already
  polls for the run lock, so it costs no extra request.
  ⚠️ **It is NOT derived from `logs/connection_log.json`** — that is a
  rolling buffer (300 lines for every sync channel together), so a busy day evicts a whole run and "scrolled out of the
  buffer" would be indistinguishable from "never happened", which is the exact
  distinction this has to make.
  ⚠️ **A manual "Tout synchroniser" never counts.** `runCronSync` takes a
  required `trigger`, and the manual run is recorded under its own key and
  reported but excluded from the verdict — otherwise the first thing anyone does
  while investigating a dead cron would turn the light green.
  ⚠️ **Arrival is stamped by the ROUTE, before `runCronSync`**, which separates
  the two silences (nothing arriving = crontab/container; arriving but never
  completing = a hung run) and stops a lock collision from crying wolf: a tick
  landing during a manual run returns immediately and completes nothing. `ok` is
  therefore decided before `stalled`. Levels are `ok`/`rejected`/`stalled`/
  `silent`/`unknown` — each a different FIX, with degradation carried as
  `failedSteps` rather than a sixth level. `unknown` is deliberately not an alarm:
  the watermark is empty until the first tick after this shipped.
- **`anilistPush` is the one step that WRITES**, and the only provider write in
  this app outside a user-initiated edit. `writers.ts` already mirrors every edit
  made *here* to AniList; this step exists for the edits that never pass through
  it — **a rating made directly on the SIMKL website**, which arrives via the
  SIMKL delta and would otherwise leave AniList drifting until someone pressed
  the Connections button. It runs after the SIMKL delta (which lands the
  ratings) and after the AniList import, whose **full-replace** write would
  otherwise clobber the slice updates `performAnilistPersonalPush` makes as it
  goes. Awaited and uncapped, unlike the two fire-and-forget sweeps: it diffs
  against a fresh remote read and pushes only what differs, so a converged
  install spends **one GraphQL request per tick and writes nothing**. Only the
  first run is long, and it is resumable by construction.
- **No provider gates the run.** Until F1 a missing or expired MAL token was a
  400 for the whole handler, so a SIMKL-only, AniList-only or keyless install got
  nothing at all — including the recommendations refresh, which B4 had already
  made MAL-optional. Each personal step now guards itself with the one enablement
  predicate, `isPersonalProviderEnabled(id)`.
- **The three AniList catalog steps are ungated on purpose** — that role's auth
  kind is `anonymous`, so they run on an install with no account of any kind.
  Gating them on the AniList *account* is E4's mistake in orchestration form.
- **`anilistDiscovery` exists because of E8.** Now that AniList is queried only
  by AniList ids, a title enters the enrichment queue only once its AniList id is
  in the crosswalk, and the only thing that puts it there is an AniList-native
  call returning `id` alongside `idMal`. Without a recurring crawl, every title
  MAL's seasonal sync adds from here on would be permanently invisible to AniList
  enrichment — the MAL-id bridge used to paper over that. Bounded on purpose:
  the current season, ≤8 pages, early-exit on `hasNextPage`.
- **Depth is `anilistHistorical`'s job, and it is a THIRD crawl with its own
  query.** `performAnilistHistoricalCrawl` walks the back catalog **by year, on
  `startDate_greater`/`_lesser`**, checkpointed per year in
  `sync/anilist_years.json`, paging each year to exhaustion (cron takes 3 years a
  tick; the Connections button runs it uncapped, ~12 min for the whole
  2017→1960 window). Two traps it exists to avoid, both live-measured:
  **`season` is null on 23-45% of pre-2018 titles**, so no depth of season-keyed
  sweep can reach them — hence the date range; and `startDate_greater` is
  strict while fuzzy dates store as `YYYY0000`, so the lower bound must be
  `YYYY0000 - 1` or every month-unknown title is dropped (28 of 1998's 234).
  ⚠️ **It does NOT close the ~24% of the registry holding no AniList id, and
  nothing will**: a full run moved that gap by zero, and 30 sampled gap titles
  returned 0 hits when asked for individually — they are recaps, specials, PVs,
  CMs, music videos and CN/KR web animation that MAL lists standalone and
  AniList does not carry. It earns its place by adding titles AniList *does*
  have (1,693 on the first run, 572 of them with no MAL id anywhere).
- **Order is load-bearing.** Data pulls first, so the reco refresh consumes what
  they just landed (measured: 4 seeds keyless vs 274 after the SIMKL + AniList
  imports on the same store). `anilistDiscovery` is **awaited**, before the
  sweeps, precisely so they see the ids it lands. The AniList metadata sweep and
  catalog sweep go **last** and fire-and-forget: they are incremental but
  unbounded, awaiting them would put the next tick's SIMKL delta behind them, and
  they throttle against the same AniList rate limit the reco refresh just used.
  `isAnilistMetaSyncRunning()` is what lets a fire-and-forget step still report
  "already running" honestly.

### Header navigation — two arrays, and the "others" list is DERIVED

[Layout.tsx](src/components/Layout.tsx) drives the whole bar from `PRIMARY_NAV`
and `OTHER_NAV`, rather than a hand-written `<Link>` per entry as before.

- **The bar carries only the five daily surfaces** — `/`, `/recommendations`,
  `/tier`, `/to-watch`, `/activity` — with everything else under "Autres". The target is a
  4K TV at 300% zoom (~1280 CSS px), where the previous seven-item bar plus the
  language toggle and three connection badges wrapped onto three lines;
  measured, the reorganised bar is one 26px row.
- ⚠️ **`OTHER_ROUTES` is `OTHER_NAV.map(i => i.href)`, never a literal.** It
  decides whether the dropdown trigger highlights, and as a separately
  maintained list it had already drifted: `/precedence` was in the
  menu but absent from the list, so the parent read as inactive there.
  Deriving it makes that unrepresentable — adding a menu entry cannot forget it.
  An entry also owns its sub-routes (`isRouteActive`: exact, or `href + '/'`
  prefix, `/` exact-only), so `/boxes/[id]` and `/profiles/[id]` light it too —
  an exact `pathname` match left every detail page reading as nowhere.
- **`/connections` sits in the dropdown**, which costs nothing because the three
  connection badges to the right of the bar are themselves links to it. The
  badges are the permanent entry point; the menu item is the discoverable one.
- ⚠️ **`overflow-x: hidden` belongs to `html` ALONE, never to `html, body`**
  (2026-11-10). On html it propagates to the viewport, clipping the horizontal
  overflow while html itself computes `visible`, so the viewport stays the one
  scroll container. On **body** the same declaration computes `overflow-y: auto`,
  which makes body a scroll container — and `position: sticky` on `.header` then
  resolves against BODY's scrollport, which never moves while the document
  scrolls. So the sticky header **did nothing on every scrolling page** for as
  long as that rule stood (live-measured: scrolling 200px put the header's rect
  at -200), and three surfaces written to sit under it — `GroupBlade`,
  `/profiles/[id]`'s slider column, `/settings`' section nav — were compensating
  for a header that was not there. Splitting the selector fixed all four at once;
  re-check `document.documentElement.scrollWidth === clientWidth` if a wide
  element ever reappears, because the clipping now happens only at the viewport.
- ⚠️ **Anything else that pins to the top offsets by `--app-header-h`, never by a
  constant or by `top: 0`.** Layout publishes the header's own height on the
  document root through a `ResizeObserver`; the header is opaque at `z-index:
  100`, so `top: 0` now means *behind the nav*, which is invisible rather than
  wrong-looking. ⚠️ **One seam** — `GroupBlade`, `/profiles/[id]` and `/settings`
  each used to measure `.header` themselves; read the variable instead of adding
  a fourth. Measured rather than hardcoded for `GroupBlade`'s original reason:
  the bar wraps to two lines at the TV target, i.e. exactly where a 68px constant
  would be wrong. The `0px` fallback each consumer carries is the pre-hydration
  frame, not a default to rely on.
- ⚠️ **The same trap sat one level down, in `AnimePageLayout.module.css`**, and
  it was removed with the body one. That file declared `height: 100%` on the row
  plus `overflow-y: auto` on both panes — the two-column layout where sidebar and
  grid scroll independently. It never worked (no resolved height anywhere up the
  chain, so `height: 100%` computed to `auto`), but it still made the main pane a
  SCROLLPORT, which is what kept `/activity`'s day headers from pinning. Measured
  on all eight pages that mount it before touching anything: `scrollWidth ===
  clientWidth` AND `scrollHeight === clientHeight` on `.mainContent`, every one —
  dead weight, not a feature. Geometry after removal is byte-identical page by
  page, and the day headers now pin under the nav at every scroll offset.
  ⚠️ **`min-width: 0` on `.mainContent` replaces something that `overflow` was
  doing** and must stay: a flex item's `min-width: auto` floors it at its
  content's intrinsic width *except* when its computed overflow is not `visible`,
  so the scrollport was also what let that pane shrink. Without the line, one
  intrinsically wide child would push the pane past the viewport and html's
  `overflow-x: hidden` would CLIP it rather than scroll to it. ⚠️ Giving a pane a
  real bounded height later is allowed, but it takes the viewport away from every
  sticky inside it again — a single wide table wants an inner wrapper instead,
  the way `/precedence` does it.
- ⚠️ **The dropdown caps its own height and scrolls INSIDE itself**, measured off
  the `.nav-dropdown` wrapper on open and on every resize/scroll. Without the cap
  the menu overflowed the fold and its last entries were **unreachable on a short
  page** — the overflow created a scroll range on *body* (back when body was a
  scroll container), which is where the sticky header did engage, so the scrollbar
  moved the page under a menu that stayed put. Live-measured 2026-11-10 on
  `/discrepancies`: body scrolled 47px, exactly the menu's overflow, with the
  header and menu rects unchanged. Both halves of that are now fixed, and the cap
  stays because it is the right behaviour on its own: a menu taller than the room
  below the bar scrolls itself rather than the page.
- **The dropdown is grouped, and every entry carries an emoji.** At ten entries
  a flat list stopped being scannable, so `OTHER_NAV_GROUPS` splits it by what
  you are trying to do — *Explorer* (the three surfaces that were top-level
  until the bar was trimmed), *Analyse* (read-only), *Sources & données* (the
  providers and the data itself), then Settings alone and unlabelled at the
  foot, where every application puts it. Groups are separated by a top border on
  the group rather than an `<hr>`, so the first one needs no special case.
  ⚠️ An earlier pass left the diagnostic entries **without** icons on purpose,
  so the split would read at a glance; the group headings now do that job
  properly, and a menu where two thirds of the rows have an icon looked
  unfinished. Adding an entry means adding an icon in BOTH locale files.
  ⚠️ **And it must render in COLOUR**: 🎛 🎚 🕸 are text-presentation by default,
  so without a trailing U+FE0F Windows draws a grey outline among colour icons
  (live-seen on Mon mix, Graphe and Profils de recos). `locales.test.ts` checks
  the leading glyph is `Emoji_Presentation` or pictographic + U+FE0F.

### First-run onboarding (empty store)

When the store is **genuinely empty**, `index.tsx` renders [FirstRunOnboarding](src/components/anime/FirstRunOnboarding.tsx) instead of the list: the resolved data folder (from `GET /api/anime/settings`), a link to `/settings`, and a button that seeds the catalog from AniList with a live progress bar.

- **The gate is the registry count**, not the filtered list length: a mount-time `GET /api/anime/anilist/catalog-crawl` returns `totalCanonicalIds` (0 = empty) — so a filter combination that hides everything never false-positives into onboarding. The same response's `crawlRunning` lets a mid-crawl page reload resume the progress view.
- **The button fires the bulk crawl** — `POST /api/anime/anilist/catalog-crawl` with `{scope: 'bulk'}` → `performAnilistBulkCatalogCrawl` in [anilistSync.ts](src/lib/providers/anilist/sync.ts): seasons newest-first from the NEXT season back 8 years (~36 seasons × ≤3 pages × 50 titles, mirroring MAL big-sync's window), **persisting after every season** (a mid-crawl failure keeps everything already fetched; one bad season is non-fatal and logged at `info` level — an `error`-level entry is the onboarding's fatal signal). Shares the run lock and the `anilist-catalog-crawl` log channel with the single-season crawl (which stays wired to the Connections page).
- **Progress = polling `GET /api/anime/connection-log`** for the per-season entries' `{seasonIndex, totalSeasons}` detail (no SSE — same pattern as the connections log panel). The panel snapshots the log head id before starting so stale entries from an earlier crawl (LOGS_PATH survives a data reset) are never misread as ours. On the `success` entry it flips back to the list; newest-first crawling means the default preset (current-season TV) has rows immediately.

### i18n (FR/EN, localStorage-backed)

A lightweight, dependency-free i18n built for GitHub visibility (the app is single-user, so path-based locale routing / SEO buy nothing and would fight the "URL is source of truth" + single-page architecture). Lives in [src/lib/i18n.tsx](src/lib/i18n.tsx); strings in [src/locales/fr.json](src/locales/fr.json) + [src/locales/en.json](src/locales/en.json) (flat dotted keys).

- **`fr` is the canonical key set.** `TranslationKey = keyof typeof fr`, and `DICTS` is typed `Record<Lang, Record<TranslationKey, string>>` so a key present in `fr.json` but missing from `en.json` is a **compile error**. A contributor adds a language by copying a JSON file and registering it in `DICTS`.
- **Active language lives in `localStorage`** (`anime-app.lang`), not the URL. To stay hydration-safe, the **server and first client render always use `DEFAULT_LANG` (`fr`)**; `I18nProvider`'s mount effect then reads `localStorage` and swaps. So EN only ever appears after client hydration — SSR HTML is always FR. `LanguageToggle` (in [Layout.tsx](src/components/Layout.tsx)) flips + persists.
- **Client usage:** `useT()` → `t(key, params?)`; `{name}` placeholders interpolate via the `params` object. **Dynamic keys** built from stable data ids use a cast: `` t(`statusShort.${status}` as TranslationKey) `` — the cast **bypasses the missing-key compile check**, so those families (`airing.*`, `seasonName.*`, `status.*`/`statusShort.*`, `field.*`, `reco.source.*` (the `RecoSource`s AND the eight staff craft families a reco profile scores — both render as « Pourquoi ? » rows), `reco.preset.*`, `profiles.preset.*`/`profiles.presetHint.*`, `profiles.verdict.*`, `profiles.pool.*`/`profiles.poolHint.*`, `views.*`, `tierWord.*`, `tierGap.*`, `tier.axis.*`, `tier.vs.*`, `detail.staffTier.*`, `activity.source.*`) must be kept exhaustive by hand. **That is now enforced** by [tests/i18n/dynamicKeys.test.ts](tests/i18n/dynamicKeys.test.ts), which drives each family from the id source its call site uses — an exported constant where one exists, otherwise a `satisfies Record<Union, 0>` literal, so growing the union is a compile error in the test until the key is added. Two caveats worth knowing before trusting it: `airing.*` is transcribed rather than derived (MAL types `airingStatus` as a bare `string`, so there is no union to grow), and `detail.staffTier.*` is asserted for **T2/T3 only** because the family is partial by design — T1 has its own heading and T4 folds into `detail.staffTierMore`. Whole-dictionary invariants the typing cannot see — orphaned `en` keys, empty strings, `{placeholder}` drift between languages, and the nav-emoji rule — are in [tests/i18n/locales.test.ts](tests/i18n/locales.test.ts). The shared data files (`reco/weights.ts` `SOURCE_META`, `url/animeParams.ts` `VIEW_PRESETS`) are **not** translated — keys are derived from their stable `source`/`key` fields in the rendering components, keeping those modules server-safe.
- **Server usage:** `translate(lang, key, params?)` / `makeT(lang)` are framework-free (no React context) for the reco **"Pourquoi ?"** detail strings built in [feed.ts](src/lib/reco/feed.ts) / [similar.ts](src/lib/reco/similar.ts) (`computeFeed` / `computeSimilarTo` take a `lang`, keyed `recoDetail.*`). The client passes `?lang=` to `/api/anime/recommendations` and `…/similar/[id]`; both default to `fr`.
- `formatUserStatus` is still used for the catalog `source` field (language-neutral prettify), not for watch statuses.

### Title language — a display preference that is ALSO read server-side

Which of a title's three names shows as the primary one: `english`
(`alternativeTitles.en`), `romaji` (`catalog.title` — MAL's and AniList's own
default) or `native` (`alternativeTitles.ja`). The vocabulary is AniList's
`userPreferredTitleLanguage`, because that is the wording the owner already
meets on the site most of these titles come from.

- **It is a `ViewDefaults` key, not a new settings field.** `titleLanguage` sits
  in [src/lib/url/viewDefaults.ts](src/lib/url/viewDefaults.ts) beside
  `cardsPerRow`/`sidebarExpanded` — "how it looks", never URL state — so it
  inherits that module's whole apparatus for free: sparse storage under
  `settings.json.viewDefaults`, `resolveViewDefaults`/`sparseViewDefaults`
  sanitizing and no-op-dropping it, `GET/POST /api/anime/view-defaults` as the
  transport, and `useViewDefaults`'s **one module-level store, one fetch per
  page** on the client. Adding it as a top-level `AppSettings` field would have
  meant a second endpoint and a second client cache for the same kind of value.
- ⚠️ **Not the FR/EN UI language, and the two must never be merged.** The UI
  language is `lib/i18n.tsx`, `localStorage`-backed, per-browser, threaded as
  `lang`. This one is stored server-side and also decides what several endpoints
  put in a `title` **field**. English UI + Japanese titles is a legitimate
  combination. `computeFeed`/`computeSimilarTo`/`computeAnchored` now take BOTH,
  as `lang` and `titleLang` — do not collapse them.
- **The preference reaches the render two ways, and which one is correct depends
  on where the page gets its data.** Client-fetched pages (`/`, `/tier`,
  `/discrepancies`, `/recommendations`, `/mix`) read `useTitleLanguage()` — they
  already render an empty grid until their own fetch lands, so the preference
  arrives with the rows and there is nothing to flicker. SSR pages
  (`/anime/[id]`, `/credits/[type]/[id]`) take it as a **prop** resolved by
  `getTitleLanguage()` in `getServerSideProps`, because the hook's pre-fetch
  value is `SHIPPED_TITLE_LANGUAGE` and using it there would paint an English
  headline title and then swap it.
- **`getTitleLanguage()` (in `config/settings.ts`) is server-only, which is why
  the helpers take a parameter at all.** `getPrimaryTitle`/`getSecondaryTitle`/
  `getCatalogPrimaryTitle` live in `lib/domain/animeUtils.ts`, and that folder —
  along with `lib/reco/byCredits.ts` — is in the enforced client-safety eslint
  block, so it cannot read the setting itself. Server callers pass it down; the
  outermost boundary (API route, `getServerSideProps`, MCP handler) is where
  `getTitleLanguage()` is actually called.
- ⚠️ **The `pref` parameter defaults to `SHIPPED_TITLE_LANGUAGE`, and that
  default means "not yet threaded", never "deliberately English".** It exists so
  that ~47 call sites could be converted without a flag day. A new call site
  that omits it is a bug that will not announce itself — pass the preference.
- **Two places read a title WITHOUT going through a type error, so they were
  found by grep, not by the compiler** — check them if a title ever looks wrong.
  `sortAnimeRecords`' `case 'title'` (an alphabetical sort computed on English
  titles while the grid renders romaji reads as a broken sort, hence its
  `titleLang` is required, not defaulted). The second is an exemption:
- ⚠️ **The Google/JustWatch links deliberately do NOT follow the preference.**
  `searchTitle` in `AnimeCardView` and on the detail page stays English-then-
  romaji, because building a *search query* is a different question from naming
  a show — both services index Latin-script titles. It looks like an
  un-threaded call site and is not one; both spots carry a comment saying so.
- **The detail page's title provenance chips derive their field from the string
  shown**, not from `en ? 'alternativeTitles' : 'title'` as before. That test
  assumed English-first and mislabels every romaji/native reader. Note `en` and
  `ja` are BOTH `alternativeTitles`, so only `catalog.title` distinguishes
  itself — and the standalone Japanese line is suppressed when `ja` is already
  the primary or secondary, or `native` renders it twice.
- **Search is deliberately preference-INDEPENDENT and matches every name a
  title carries.** `applyNarrowingFilters`, `globalSearch`'s `bestTitleRank` and
  `/catch-up`'s franchise filter all test romaji + `en` + `ja` (+ synonyms in the
  global one) whatever `titleLanguage` says: you must be able to find a show by a
  name it has, not only by the one currently rendered. `ja` was missing from all
  three before this shipped, which was invisible while everything displayed
  English and would have meant a `native` reader could not search for what was on
  their own screen.
- **Fallback is an ordered list, not a single field.** `titleCandidates` returns
  all three in the preference's order; the primary is the first non-empty one
  and the secondary is the next *distinct* one. Only `catalog.title` is
  guaranteed present (`alternativeTitles` is absent on AniList-only titles, and
  MAL stores `en: ''` far more often than a real English title), so a `native`
  reader on a title with no Japanese name gets romaji with English underneath
  rather than a blank. This also generalized `getSecondaryTitle`, whose old
  "the romaji title when it differs" rule was only correct while the primary was
  always English.

### Perf log — where a slow request's time went

[store/perf.ts](src/lib/store/perf.ts) + the client probe [clientPerf.ts](src/lib/clientPerf.ts), added (2026-09-11) to chase "`/boxes` and `/boxes/[id]` are fine for five minutes, then one load takes ~10s" on the NAS. JSON lines in `LOGS_PATH/perf.log` (NAS: `\\Syno\root4\AppData\AnimeTracker\logs\perf.log`), mirrored to `docker logs` as `[perf] …`; `GET /api/anime/perf` is a store-free snapshot (uptime, heap vs limit, last rebuild and why).

- **Each line is built so the candidate causes leave different traces**: `rebuild` + `changed` (which cache input moved — a cold row build), `statMs` (the one disk touch a WARM read still makes — a sleeping data volume), `lagMaxMs` + `stall` (event loop blocked by something else), `gc`, `boot`/`up` (a restart), and the browser's `client` line (`queueMs`/`ttfbMs`/`serverMs`/`renderMs`, POSTed only when ≥1.5s) for time the server never saw. `ttfbMs − serverMs` is time before the handler ran — measured locally as ~0.5-1.3s on the FIRST hit of each route in a fresh process (route code loading), which the server line alone cannot see.
- **Wired on the two box routes only** (`beginRequest` → `finish(res)` before the body, which also sets `Server-Timing`). The stat/read/parse/assemble accounting lives in `jsonStore`/`record.ts`, so another route is two lines to add.
- ⚠️ **Appends are async on purpose**: the log sits on the data volume, and a synchronous append would add the very disk spin-up it may be measuring. Output only runs under `NEXT_RUNTIME`, so `node scripts/*.js` never writes lines.
- **What it found (2026-09-11): the ~10s was NOT the app.** The slow `/boxes` load logged `queueMs: 6031`, `ttfbMs: 38`, `serverMs: 18` on a fresh connection — the time went on resolving the hostname `syno` before the request left the browser. On the office PC no DNS server knows that single-label name (NordLynx's, 8.8.8.8 and the router all time out, 7-11s) and Windows only then falls back to LLMNR/NetBIOS (15ms); the answer caches for about a minute, hence "fine, then one slow load". Fix is client-side (a hosts entry or the IP), not code. Check `queueMs` before chasing a slow load server-side.
- Measured baselines (2026-09-11, prod store): local desktop cold build 1.3s (read 0.4 · parse 0.5 · assemble 0.36), rebuild after a `catalog/anilist.json` change 1.0s, after a small personal-slice change 0.3s (assembly alone), warm 4-7ms in the handler / ~45ms click-to-paint. NAS: cold `/api/anime/boxes` 6.1s, warm 47-150ms. API routes share ONE cache in the Turbopack prod build; SSR pages held a second until the caches moved onto `globalThis` (see "Cross-bundle caches").

### Environment variables

| Variable | Purpose |
|---|---|
| `DATA_PATH` | Root for JSON data files (default: `/app/data`) |
| `LOGS_PATH` | Diagnostics directory. Its one writer is `perf.log` (see "Perf log" below) — the connection log moved into the store (`DATA_PATH/logs/`, see above). |
| `PERF_LOG` | `0` turns the perf log's file/console output off (accounting and `Server-Timing` stay). |
| `MAL_CLIENT_ID` | MyAnimeList OAuth app client ID |
| `MAL_REDIRECT_URI` | OAuth redirect URI |
| `APP_VERSION` | The commit the image was built from (Dockerfile `GIT_SHA` build arg), served by `GET /api/anime/version`. Unset locally |
| `CRON_SECRET` | Auth token for cron-sync endpoint. ⚠️ A `cronSecret` saved via `/settings` **overrides** this (`resolveSetting` reads stored before env) — see the cron-sync section |
| `SIMKL_CLIENT_ID` | SIMKL OAuth 2.0 (V2) app client ID, type « Server apps & services » (required query param on every SIMKL request) |
| `SIMKL_CLIENT_SECRET` | SIMKL OAuth token exchange + refresh + revoke (confidential client) |
| `SIMKL_APP_NAME` | Sent as `app-name` query param + `User-Agent` on SIMKL requests |
| `SIMKL_REDIRECT_URI` | SIMKL OAuth redirect URI |
| `ANILIST_CLIENT_ID` | AniList OAuth app client ID (login tier only — the catalog/tags sync needs no key) |
| `ANILIST_CLIENT_SECRET` | AniList OAuth token exchange |
| `ANILIST_REDIRECT_URI` | AniList OAuth redirect URI |
| `PLEX_URL` / `PLEX_TOKEN` | Plex server + `X-Plex-Token`, for the webhook's show-id lookup (settings win) |
| `TMDB_TOKEN` | TMDB v4 read token, for the films' home-release dates (settings win) |
| `PLEX_ANIME_LIBRARIES` | Comma-separated Plex library titles treated as anime (default `Anime`) |
| `PLEX_MOVIE_LIBRARIES` | Comma-separated Plex film library titles where anime films may sit, taken only when they resolve (default `Movies`) |

### Pages importing from `@/lib/store`

Everything under [src/lib/store/](src/lib/store/) uses Node.js `fs`/`path` (via `jsonStore.ts`) and must never be bundled client-side. Only **pages** (`getServerSideProps`, API routes) import it, and always as values, since they run server-side. Client **components** never need it — they get their types (`AnimeRecord`, `UserAnimeStatus`, etc.) from [@/models/anime](src/models/anime/index.ts), which has no `fs` dependency and is safe to import as values from either side.

**This is enforced, not merely conventional** (docs/DECISIONS.md). A `files`-scoped block in [eslint.config.mjs](eslint.config.mjs) fails `npm run lint` — and `npm run build`, whose `prebuild` step runs the linter — when anything under `src/components/`, `src/hooks/` or `src/models/` imports a server-only path as a **value**: `@/lib/store/**`, `@/lib/config/{settings,connectionLog}`, `@/lib/providers/{registry,status,writers,cronSync}`, `@/lib/providers/{mal,simkl,anilist}/**`, `@/lib/reco/{anchored,boxes,data,feed,groups,ignored,listMarks,markHistoryStore,mixFetch,profilePreview,profiles,personFavorites,recoCreditStore,refresh,similar}`, `@/lib/user/**`, `@/lib/curated/**` (each pattern doubled as `**/lib/…` so a relative path can't dodge the `@/` alias). It uses `@typescript-eslint/no-restricted-imports` **specifically for `allowTypeImports: true`** — the ~10 existing `import type` uses (e.g. `SimilarItem` from `reco/similar` in `MoreLikeThis`) are legitimate and erased at compile time; the base ESLint rule cannot tell the two apart. The client-safe set is the complement: `@/lib/domain/**`, `@/lib/url/**`, `@/lib/i18n`, `@/lib/reco/{weights,scoring,byCredits,staffFields,profileWeights,profileDiagnostic,profileBaseline,affinity,markHistory,recoCredit,favPeople,favPeopleCrossings}`, `@/lib/providers/{capabilities,personalState,discrepancy}`, `@/lib/redirectUri`. `src/pages/**` is deliberately unguarded — it is the sanctioned seam. If you add a client-safe module to a guarded folder's reach, keep it out of the pattern list; if you make a listed module client-safe, remove it rather than adding an eslint-disable.

**Next 16 removed `next lint`, and `next build` no longer lints at all**, so the guard's enforcement is deliberately re-wired through `prebuild` (`css:types && lint && test`) — that script is the only reason a build still fails on a bad import, and now the only reason it fails on a broken invariant. Don't "simplify" `prebuild` back to `css:types` alone. **CI is `npm run build` and nothing else** ([.github/workflows/ci.yml](.github/workflows/ci.yml), push to main; no `pull_request` — this repo commits straight to main), so a check that belongs in CI belongs in `prebuild`, where local and CI cannot disagree. ⚠️ The sibling `copilot-setup-steps.yml` keeps its filename and job id because **both are reserved** — GitHub's Copilot coding agent runs that exact job to prepare its environment, so renaming it unhooks the agent silently. That is why the build moved into `ci.yml` instead of that file being renamed. The config is flat (`eslint.config.mjs`, ESLint 9); the parser/plugin come from the `typescript-eslint` meta package rather than the two `@typescript-eslint/*` packages, which is also what `eslint-config-next` itself depends on. Two rules from `eslint-plugin-react-hooks` v7 (the React Compiler set: `set-state-in-effect`, `refs`) are downgraded to **warnings** there — they flag ~26 long-standing fetch-in-effect patterns that are perf advisories, not bugs, and silencing them as errors is what keeps the real errors visible. There is a **second `files` block** in the same config, unrelated to client safety: it keeps `src/lib/mcp/**` and `api/anime/mcp.ts` from importing any write path, so the MCP surface stays read-only by build failure rather than by discipline.

**Two pinned holdbacks** (re-check when upstream moves): `eslint` stays on **9.x** because `eslint-config-next@16` bundles an `eslint-plugin-react` that crashes on ESLint 10 (`contextOrFilename.getFilename is not a function`), and `typescript` stays on **5.9.x** because `typescript-eslint@8` declares `typescript >=4.8.4 <6.1.0`, so TS 7 fails to install. Everything else is on latest.

### Import aliases

```typescript
import { ... } from '@/components/anime';
import { ... } from '@/models/anime';
import { ... } from '@/components/shared';
import { ... } from '@/lib/url/animeParams';
```

### Docker deployment

Multi-stage build, `next build --output standalone`, port `12350:3000`. Volume mounts for `/app/data` and `/app/logs` (`DATA_DIR` / `LOGS_DIR` stack variables, `/srv/docker/anime-tracker/{data,logs}` on the NUC, copied nightly to the Syno). See [Dockerfile](Dockerfile) and [docker-compose.yml](docker-compose.yml).

The image is built by GitHub ([.github/workflows/image.yml](.github/workflows/image.yml), every push to `main`) as the private `ghcr.io/ikaer/anime-app`; the workflow then force-pushes the branch `deploy`, where the compose is pinned to that image. The Portainer stack on the NUC follows `refs/heads/deploy` with polling on its Git source, so a push goes live a few minutes later with no click. Portainer cannot build on the NUC: never put `build:` back.

**`npm run deploy:wait [commit]` says when a push is LIVE** ([scripts/wait-deploy.js](scripts/wait-deploy.js), default `HEAD`): it follows the `image` run through `gh`, prints the `deploy` commit Portainer will show, then polls `GET /api/anime/version` ([version.ts](src/pages/api/anime/version.ts)) until the RUNNING build contains the commit — exit 0 live, 1 build failed or not pushed, 2 timeout (15 min) with the last state and the likely fix. The image carries its own sha (`GIT_SHA` build arg → `APP_VERSION`). ⚠️ Portainer's page shows the `deploy` branch's own `Deploy <sha>` commit, never main's, and keeps showing the new commit over an OLD container when the stack is inactive or a pull failed, so only the version route says what runs. ⚠️ "Contains", not "equals": the workflow cancels a run when a newer push lands, so an older commit may only ever go live inside a newer one. **After every push, run it in the background and tell the owner when it is live** — they rely on that, not on Portainer.

### Browser API constraints (production)
The NAS serves the app over HTTP (not HTTPS). Secure-context-only APIs (`navigator.clipboard`, etc.) are unavailable in production but work on localhost. Always provide a `document.execCommand` fallback for clipboard operations.
