/**
 * Favourite people — the pure half: which titles a favourite is credited on,
 * and how much that weighs. Client-safe (no `fs`); the store and the memoized
 * index live in `personFavorites.ts`.
 *
 * A favourite is a PERSON (an AniList staff id — seiyuu and production staff
 * share that id space) starred for one or more KINDS: `seiyuu`, or one of the
 * eight craft families of `staffFields.ts` (`staffMusic`, `staffDirector`…).
 * The kind is what the owner is a fan of, and it is load-bearing: Yuki Kajiura
 * starred as a composer must count on Fate/Zero, where she wrote the score,
 * and NOT on Aldnoah.Zero, where she wrote only the opening song — a
 * `Theme Song *` credit is in no family, by `staffFields.ts`' own measured rule.
 * A person whose credits fall in no family (a `Music Producer`) cannot be
 * starred at all, which is the honest answer: there is nothing to follow.
 *
 * **Two inversions, because the two kinds of credit live in different slices.**
 *
 * - **Seiyuu: the FILMOGRAPHY slice, unioned with the cast slice — never the
 *   cast slice alone.** `catalog/anilist_cast.json` is keyed by title and filled
 *   per title (detail-page views + the /stats sweep over the statused list):
 *   essentially the owner's own list. A knob reading it would score 0 on every
 *   unseen candidate — the signal structurally absent exactly where a
 *   recommendation needs it. `catalog/anilist_seiyuu.json` is keyed by PERSON
 *   and covers the whole catalog, which is why starring a seiyuu fetches their
 *   filmography. The cast slice is still unioned in: it is free, and a title
 *   opened since the filmography was fetched may be newer.
 * - **Staff: the rows' own `sources.anilist.staff`, which is already
 *   catalog-wide** (the top-50 credits of every title AniList has, swept by the
 *   meta sync and re-swept for new titles by the cron). So there is no fetch, no
 *   `pending` state and no cron step on this side — the seiyuu trap does not
 *   exist here. The top-50 cap is the one limit, and the families a person is
 *   starred for are the high-relevance ones AniList sorts first.
 *
 * **Each favourite counts ONCE per title, at their best weight there.** A
 * seiyuu voicing twins, a composer credited `Music` and `Music (ep 3)`, a
 * person starred both as seiyuu and as composer — one person, one hit.
 *
 * **Weights.** A seiyuu weighs by role (`FAV_SEIYUU_ROLE_WEIGHT`). A staff hit
 * weighs `FAV_STAFF_WEIGHT × coverage` — `creditCoverage`, the share of the
 * title the credit covers, so a composer on 9 of 12 episodes is 0.75 of a
 * composer and a one-episode cue is next to nothing. A staff credit in the
 * starred family is the person's own craft, so it sits at MAIN's level.
 *
 * **Combined as a noisy-OR across people**: `1 − Π(1 − w)`. Bounded in [0,1]
 * like every source, a second favourite always adds something, and a stack of
 * minor roles never overtakes a lead (four SUPPORTING ≈ 0.68 < one MAIN + one
 * SUPPORTING ≈ 0.78).
 *
 * ⚠️ **No harness can tune this, and that is not a defect.** The owner picks
 * favourites BECAUSE of shows they loved, so `scripts/backtest-reco.js` would
 * "discover" the held-out favourites through the very choice that made them
 * favourites — pure hindsight, `num_list_users`' trap. It is the owner speaking
 * directly, the seed mutes' category: ships at weight 0 on the feed, and the
 * weights below are a stated preference, not a measurement.
 */

import type { AniListCastEntry, AniListSeiyuuEntry, AnimeRecord } from '@/models/anime';
import { STAFF_FAMILIES, staffFamilyOf, creditCoverage, type StaffFamily } from '@/lib/reco/staffFields';

export type SeiyuuRole = 'MAIN' | 'SUPPORTING' | 'BACKGROUND';

/** What a person is starred FOR. `seiyuu`, or a staff craft family. */
export type PersonKind = 'seiyuu' | StaffFamily;

/** Display order of the kind filter: voices first, then the families in `staffFields` order. */
export const PERSON_KINDS: readonly PersonKind[] = ['seiyuu', ...STAFF_FAMILIES];

export function isPersonKind(raw: unknown): raw is PersonKind {
  return typeof raw === 'string' && (PERSON_KINDS as readonly string[]).includes(raw);
}

/**
 * How much one favourite seiyuu on a title weighs, by their best role there.
 * BACKGROUND is 0: a crowd voice is not a reason to watch anything. MAIN is
 * below 1 so two leads still rank above one (noisy-OR saturates at 1).
 */
export const FAV_SEIYUU_ROLE_WEIGHT: Record<SeiyuuRole, number> = {
  MAIN: 0.7,
  SUPPORTING: 0.25,
  BACKGROUND: 0,
};

/** A full-coverage credit in the starred family — the person's own craft, so a lead's weight. */
export const FAV_STAFF_WEIGHT = FAV_SEIYUU_ROLE_WEIGHT.MAIN;

/**
 * A staff hit is a LEAD (the list filter, the favourites page's "to watch",
 * the crossings' lead count) from this share of the title on. Half: a composer
 * who scored most of the show, not one who supplied a cue.
 */
export const FAV_STAFF_LEAD_COVERAGE = 0.5;

const ROLE_RANK: Record<SeiyuuRole, number> = { MAIN: 2, SUPPORTING: 1, BACKGROUND: 0 };

/** AniList stores the role verbatim; anything unknown reads as BACKGROUND (weight 0). */
export function normalizeRole(raw: string | undefined): SeiyuuRole {
  return raw === 'MAIN' || raw === 'SUPPORTING' ? raw : 'BACKGROUND';
}

export interface PersonFavorite {
  /** AniList staff id — the id space of both `AniListVoiceActorEntry.id` and `AniListStaffEntry.id`. */
  id: number;
  /** Kept on the favourite itself so the list renders before (or without) a filmography. */
  name: string;
  /** What they are starred for. Never empty in the store — an unstarred last kind removes the person. */
  kinds: PersonKind[];
  addedAt: string;
}

/** One favourite on one title. */
export interface FavPersonHit {
  staffId: number;
  name: string;
  /** The kind that gave this hit its weight (the best one, when starred for several). */
  kind: PersonKind;
  /** This person's term in the noisy-OR, in [0, 1). */
  weight: number;
  /** A MAIN role, or a staff credit covering at least `FAV_STAFF_LEAD_COVERAGE` of the title. */
  lead: boolean;
  /** Seiyuu only: their best role across every character they voice here. */
  role?: SeiyuuRole;
  /** Characters voiced (seiyuu) or raw roles held (staff) — the explain text. */
  detail: string[];
}

export interface FavPeopleIndex {
  /** canonical id -> the favourites credited on it, strongest first. */
  byAnime: Map<string, FavPersonHit[]>;
  /** Favourite SEIYUU with no filmography stored yet — they score only through the cast slice. */
  pending: number[];
}

export const EMPTY_FAV_PEOPLE_INDEX: FavPeopleIndex = { byAnime: new Map(), pending: [] };

/**
 * Invert the slices over the favourite set. `resolve` maps an AniList media id
 * (then its MAL id) to a canonical id — resolve-only, never mint, the
 * filmography's own ingest rule; an unresolvable credit is simply not indexed.
 */
export function buildFavPeopleIndex(
  favorites: PersonFavorite[],
  filmographies: Record<string, AniListSeiyuuEntry>,
  cast: Record<string, AniListCastEntry>,
  rows: readonly AnimeRecord[],
  resolve: (anilistId: number, malId?: number) => string | undefined,
): FavPeopleIndex {
  if (favorites.length === 0) return EMPTY_FAV_PEOPLE_INDEX;
  const names = new Map(favorites.map(f => [f.id, f.name]));
  const seiyuu = new Set(favorites.filter(f => f.kinds.includes('seiyuu')).map(f => f.id));
  const staffKinds = new Map<number, Set<PersonKind>>();
  for (const f of favorites) {
    const families = f.kinds.filter(k => k !== 'seiyuu');
    if (families.length) staffKinds.set(f.id, new Set(families));
  }
  // canonical id -> staff id -> hit, so a person is merged across slices and kinds.
  const acc = new Map<string, Map<number, FavPersonHit>>();
  const slot = (animeId: string) => {
    let perStaff = acc.get(animeId);
    if (!perStaff) { perStaff = new Map(); acc.set(animeId, perStaff); }
    return perStaff;
  };

  const addVoice = (animeId: string, staffId: number, role: SeiyuuRole, character: string) => {
    const perStaff = slot(animeId);
    const weight = FAV_SEIYUU_ROLE_WEIGHT[role];
    const hit = perStaff.get(staffId);
    if (!hit) {
      perStaff.set(staffId, { staffId, name: names.get(staffId) ?? '', kind: 'seiyuu', weight, lead: role === 'MAIN', role, detail: character ? [character] : [] });
      return;
    }
    // Voices are indexed BEFORE staff credits, so an existing hit here is always
    // a voice; the staff pass below is where a person's two kinds meet.
    if (ROLE_RANK[role] > ROLE_RANK[hit.role!]) { hit.role = role; hit.weight = weight; hit.lead = role === 'MAIN'; }
    if (character && !hit.detail.includes(character)) hit.detail.push(character);
  };

  const pending: number[] = [];
  for (const fav of favorites) {
    if (!seiyuu.has(fav.id)) continue;
    const entry = filmographies[String(fav.id)];
    if (!entry) { pending.push(fav.id); continue; }
    for (const credit of entry.credits) {
      const animeId = resolve(credit.anilist_id, credit.mal_id);
      if (!animeId) continue;
      for (const ch of credit.characters) addVoice(animeId, fav.id, normalizeRole(ch.role), ch.name);
    }
  }

  if (seiyuu.size > 0) {
    for (const [animeId, entry] of Object.entries(cast)) {
      for (const ch of entry.characters) {
        for (const va of ch.voiceActors) {
          if (seiyuu.has(va.id)) addVoice(animeId, va.id, normalizeRole(ch.role), ch.name);
        }
      }
    }
  }

  if (staffKinds.size > 0) {
    for (const record of rows) {
      const staff = record.sources.anilist?.staff;
      if (!staff) continue;
      for (const credit of staff) {
        const kinds = staffKinds.get(credit.id);
        if (!kinds) continue;
        const family = staffFamilyOf(credit.role);
        // ⚠️ Only a credit in a STARRED family counts: Kajiura the composer is not
        // Kajiura the theme-song writer.
        if (!family || !kinds.has(family)) continue;
        const coverage = creditCoverage(record, credit.role);
        const weight = FAV_STAFF_WEIGHT * coverage;
        const perStaff = slot(record.id);
        const hit = perStaff.get(credit.id);
        if (!hit) {
          perStaff.set(credit.id, {
            staffId: credit.id,
            name: names.get(credit.id) || credit.name,
            kind: family,
            weight,
            lead: coverage >= FAV_STAFF_LEAD_COVERAGE,
            detail: [credit.role.trim()],
          });
          continue;
        }
        if (hit.kind === 'seiyuu') {
          if (weight > hit.weight) Object.assign(hit, { kind: family, weight, lead: coverage >= FAV_STAFF_LEAD_COVERAGE, role: undefined, detail: [credit.role.trim()] });
          continue;
        }
        if (weight > hit.weight) { hit.weight = weight; hit.kind = family; hit.lead = coverage >= FAV_STAFF_LEAD_COVERAGE; }
        if (!hit.detail.includes(credit.role.trim())) hit.detail.push(credit.role.trim());
      }
    }
  }

  const byAnime = new Map<string, FavPersonHit[]>();
  for (const [animeId, perStaff] of acc) {
    byAnime.set(animeId, [...perStaff.values()].sort((a, b) => b.weight - a.weight || a.name.localeCompare(b.name)));
  }
  return { byAnime, pending };
}

/** Keep only the hits of the given kinds — the favourites page's kind filter. */
export function hitsOfKinds(hits: readonly FavPersonHit[], kinds: ReadonlySet<PersonKind> | null): FavPersonHit[] {
  return kinds ? hits.filter(h => kinds.has(h.kind)) : [...hits];
}

/** The `favPeople` source value: noisy-OR over people, each at their best weight. */
export function favPeopleValue(hits: readonly FavPersonHit[] | undefined): number {
  if (!hits || hits.length === 0) return 0;
  let miss = 1;
  for (const hit of hits) miss *= 1 - hit.weight;
  return 1 - miss;
}

/** The list filter's predicate: a favourite holds a lead (a MAIN role, or most of the title in their craft). */
export function hasLeadFavPerson(hits: readonly FavPersonHit[] | undefined): boolean {
  return !!hits?.some(h => h.lead);
}

/** « Pourquoi ? » text: the hits that weigh anything, as `Name (Character)` / `Name (Music)`. */
export function describeFavPeople(hits: readonly FavPersonHit[] | undefined): string | undefined {
  const parts = (hits ?? [])
    .filter(h => h.weight > 0)
    .map(h => (h.detail.length ? `${h.name} (${h.detail.slice(0, 2).join(', ')})` : h.name));
  return parts.length ? parts.join(', ') : undefined;
}

/**
 * The families a person can be starred for, from their credits over the rows:
 * every family they hold at least one credit in, most-credited first, counted
 * per TITLE. The staff page offers exactly these, so a star can never name a
 * craft the person has no credit in.
 */
export function staffKindsOf(staffId: number, rows: readonly AnimeRecord[]): { kind: StaffFamily; titles: number }[] {
  const counts = new Map<StaffFamily, number>();
  for (const record of rows) {
    const seen = new Set<StaffFamily>();
    for (const credit of record.sources.anilist?.staff ?? []) {
      if (credit.id !== staffId) continue;
      const family = staffFamilyOf(credit.role);
      if (family && !seen.has(family)) { seen.add(family); counts.set(family, (counts.get(family) ?? 0) + 1); }
    }
  }
  return [...counts].map(([kind, titles]) => ({ kind, titles })).sort((a, b) => b.titles - a.titles);
}
