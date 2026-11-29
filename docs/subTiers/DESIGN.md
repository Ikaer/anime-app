# Sub-tiers — finer rungs inside a score row on `/tier`

Status: **built** (2026-11-29). Code: `domain/subTiers.ts` (pure), `user/subTiers.ts` (store), `api/anime/sub-tiers/`, `/tier`.

The owner's ask: the MAL score stays what it is, but it does not spread the list. Nearly everything
watched is "fine", so it all lands between 5 and 10, with a soft middle around 7-8. Inside a score
row the owner wants to sort titles roughly, by hand, on the tier board they already use, and to add
a rung wherever one turns out to be needed (« 8 haut / 8 / 8 bas »). The first goal is **clarity**.
Any effect on recommendations comes later and is measured separately (§7).

---

## 1. The measured problem

`completed` titles, owner score, live store 2026-11-29 (`tier_list`, axis `me`):

| score | 10 | 9 | 8 | 7 | 6 | 5 | ≤4 | total |
|---|---|---|---|---|---|---|---|---|
| titles | 51 | 101 | **175** | **137** | 85 | 25 | 6 | 580 |

7 and 8 hold 54% of the list, and the 8 row alone is 175 cards, so in practice the scale is used as
five rungs, not ten. Today the order inside a row means nothing: cards sort alphabetically, or by gap
when the comparison chip is on.

## 2. What it is, and what it is not

- **A sub-tier is a decimal inside ONE score**: 8.0, 8.5, 8.9. A higher decimal is a higher rung.
  The value is ordinal: 8.9 means "top rung of my 8s", not "almost a 9".
- ⚠️ **The decimal never leaves the app.** It is a local annotation, filed in `user/` beside
  `rating_intent.json`. It never reaches `writers.ts` and is never pushed to MAL, SIMKL or AniList,
  each of which would round it differently. The outward score stays the integer, and
  `getEffectiveScore` keeps returning the integer: the decimal is read through its own function, so
  no existing filter, seed rule or provider comparison changes.
- **Only on the `me` axis, only on score rows.** On `mal`/`anilist`/`gap` a row is a reading of a
  provider's number, with nothing to sort. The « À revoir » / « Sans avis » rows and the tray carry
  no rungs.
- **At most 10 rungs per score** (one decimal digit each, §3).

## 3. Storage — `user/sub_tiers.json`

```ts
/** canonical id → decimal value, e.g. { "a_123": 8.5 } */
type SubTierStore = Record<string, number>;
```

- ⚠️ **Durable user data**, like `boxes.json`: a hand sort exists in exactly one place.
- **Absent means the integer.** A title with no entry sits at `score.0`. An untouched score costs
  nothing, and on day one the board is exactly today's.
- ⚠️ **A value is valid only while `Math.floor(value) === effective score`.** Otherwise it is
  **ignored on read and the title resolves to `score.0`**. This is the `getRatingIntent` rule: a
  title re-scored on SIMKL, MAL or the detail page lands at the bottom rung of its new score instead
  of carrying an 8.x on a 9. There is no cleanup pass to forget, and a reverted score write repairs
  itself for the same reason (§5). One function, `resolveSubTier(record, store)`, is the only reader.
- **The rungs of a score are DERIVED** from the distinct resolved values of that score's titles.
  Nothing else is stored. Two consequences:
  - ⚠️ **Rungs are computed over the whole statused list, never the filtered view.** Otherwise a
    filter that hides every card of a rung would make the rung vanish. `/tier` already fetches the
    full list and filters client-side, so it has what it needs.
  - **An empty rung is not persisted.** A rung created with « + » lives in client state until a card
    is dropped into it. If it is still empty on reload, it is gone. This is intended, not a bug.
- **Spacing**: `k` rungs of score `s` get `s + round(10·i/k)/10` for `i = 0…k−1`, so 1 rung is
  `s.0`; 2 are `.0/.5`; 3 are `.0/.3/.7`; 10 are `.0…​.9` — equal slices of the score (changed from a `.0…​.9` spread, whose top rung read 10.9 = "almost the next score"). The bottom rung is always `s.0` and the
  top at most `s.9`, so a value never reaches `s + 1`. The values are spread evenly so they read
  sensibly if shown.
- **Sparse on write**: a title resolving to `s.0` has its entry deleted rather than stored.
- **Off the seven-slice join.** It is read by `/tier` through its own route and never joined onto
  `AnimeRecord`, so a write cannot invalidate the row cache. This is the seed-mutes and
  `reco_ignored` filing: an annotation one page reads.

## 4. Operations — every structural change renumbers the score

The owner's view of a score is an ordered list of rungs, each a list of titles. **Any change is sent
as that score's full layout, and the server re-derives every value from it** with the spacing rule.

| operation | effect |
|---|---|
| add a rung above / below a rung | client-only placeholder; nothing is written until a card lands in it |
| drop a card into a rung, same score | new layout → renumber that score |
| drop a card into a rung, other score | the normal score write through the existing queue, plus the new layout of the destination score |
| drop on the score row as a whole | bottom rung (`s.0`), as close to today as possible |
| delete a rung | its cards merge into the rung below (else above) → renumber; the last rung cannot be deleted |
| more than 10 rungs | « + » is disabled at 10 |

- ⚠️ **Renumbering rewrites values but must preserve relative order.** That is the invariant that
  replaces "inserting moves nothing" in an id-based design. Because the bottom rung is always `s.0`,
  adding a rung below it rewrites the old bottom's titles into explicit entries. That is correct,
  and on one local file it is cheap.
- **Unsorted titles sit in the bottom rung** (`s.0`), because absent means `s.0`. To sort « 8 bas »
  under the unsorted mass, add a rung below and drop those titles there. The unsorted titles then
  move up a rung by renumbering, without being touched.
- ⚠️ **The server does NOT check that a listed title currently holds `s`** (changed while building
  it). A cross-score drop sends the layout while the score write still waits in `/tier`'s serial
  queue, behind SIMKL's write lock for up to 20s. A server-side check would see the OLD score and
  drop the very title being placed. The read-side staleness rule is what makes a wrong value
  harmless. Titles of `s` absent from the layout keep their values.
- **Consequence, accepted**: a title re-scored away from 8 and later back to 8 OUTSIDE `/tier` gets
  its old 8.x back. That can briefly show an extra rung until the next write on that score
  renumbers it. Pruning stale entries server-side was rejected because of the same race.

Pure functions in a client-safe `src/lib/domain/subTiers.ts` (`resolveSubTier`, `rungsOf`,
`spacing`, `valuesFromLayout`), with the `fs` store in `src/lib/user/subTiers.ts`. That is the
`boxWrites` split, so the silent rules can be tested without a store on disk.

## 5. `/tier` UI

- A score row renders its rungs as **stacked sub-rows under one label**, « 8 » on the left, with thin
  separators. A row with one rung looks exactly like today's.
- Each rung shows its value small (« 8.5 ») when the score has more than one rung (§9).
- On hover, a lone rung offers one **« + cran »** button (the new rung goes ABOVE, since unsorted titles sit at the bottom); once split, each rung offers **« +↑ / +↓ »**. A **×** on
  a non-last rung deletes it. A non-empty rung asks for confirmation, stating where its cards go.
- **Drag and drop is unchanged in spirit**: native HTML5, a rung is a drop target, and the card moves
  optimistically. ⚠️ The score write keeps its revert-on-failure. The layout write needs no revert of
  its own: if the score write fails and reverts, the value written for the new score becomes stale
  and is ignored (§3).
- ⚠️ **The layout write does NOT go through the score queue.** That queue exists for SIMKL's write
  lock. A layout write is a local file write with no remote, so it is sent directly. Its ordering
  relative to the score write does not matter, for the same staleness reason.
- **Within a rung**, cards keep today's order (gap when the chip is on, else title). Free ordering
  inside a rung is out of scope: rungs are the « à peu près » the owner asked for.
- **"N notés" is unchanged.** Rungs do not change what counts as scored.

## 6. Routes

- `GET /api/anime/sub-tiers`: the whole file (a few KB), fetched by `/tier` beside its list fetch.
- `PUT /api/anime/sub-tiers/[score]`: `{ rungs: string[][] }`, the full layout of one score, top to
  bottom. The server renumbers and returns the new values for that score.

Their shape follows `hide.ts`/`rating-intent.ts`: a `user/` annotation with no remote to fan out to.

**MCP**: `tier_list` may later expose a title's decimal, read-only. The writer is blocked by name in
`eslint.config.mjs`, for `deleteBox`'s reason: a hand sort that no provider can re-supply.

## 7. Recommendations — deliberately later, and measured

Not part of v1. Recorded here so the later step is not designed in a hurry:

- **The decimal is directly usable.** `seedWeight` in [scoring.ts](../../src/lib/reco/scoring.ts)
  gives 8 → 1, 9 → 2, 10 → 3, so the 175 eights (54% of the 327 seeds) weigh exactly the same.
  Feeding it the resolved decimal instead of the integer (8.0 → 1, 8.9 → 1.9) is a one-line change,
  behind a `TUNING` switch.
  - ⚠️ That would make 8.9 weigh almost like a 9.0. It may be worth compressing the decimal (for
    example ×0.5) so a rung never overtakes the next score. Decide this when measuring.
- **Expect a small effect.** `seedGapBonus` already re-weights seeds by a finer signal, and it
  measured MRR +0.001 across three cutoffs. A decimal is the same kind of change.
- **The one idea worth a separate measurement**: let the top rung of 7 act as a light seed. This is
  not the rejected 6-7 soft band (CLAUDE.md, 2026-10-29). That experiment folded every 6-7 in and
  diluted the rates. This would be a hand-picked subset. Still measure it before believing it.
- ⚠️ **Backtest rule**: the decimals are set TODAY. They may weight pre-cutoff seeds, but held-out
  positives stay defined by integer score ≥ 8, never by decimal. Otherwise the harness grades the
  engine on a label made with hindsight.
- Ship any of it at "off" until `backtest-reco.js` says otherwise.

## 8. Tests — the silent failures

Pinned in `tests/domain/subTiers.test.ts`, each verified by breaking it:

- renumbering preserves the relative order of every title of the score;
- a value whose floor is not the current score resolves to `score.0` (staleness);
- an absent entry resolves to `score.0`, and a title renumbered to `score.0` has its entry removed;
- spacing: 2 rungs → `.0/.5`, 3 rungs → `.0/.3/.7`, 10 rungs → `.0…​.9`, no value ever reaches `score + 1`;
- a layout id whose effective score differs is ignored and gets no value;
- rungs are derived from the full list, so filtering the view cannot change them.

## 9. Decisions (owner, 2026-11-29)

1. **Each rung shows its decimal** (« 8.5 »). The position (« 2/3 ») read as ambiguous.
2. **Unsorted titles sit in the bottom rung** (`s.0`).
