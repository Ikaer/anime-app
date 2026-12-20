/**
 * The main list's « Recommandé » marks and 🔥 anticipation, built once per store
 * change and shared by every reader that ranks by them: `api/anime/animes` (the
 * `/` list and its `affinity` sort) and the MCP `list_anime` tool.
 *
 * It lived in the route until the MCP needed it. Lifted rather than rebuilt,
 * because two builds of one index are two answers to "how much would I like this
 * season": the tier cuts and percentiles below are a function of the whole
 * eligible population AND of the ignored set and favourite people, so a second
 * copy built with a different input would rank the same season differently from
 * the page, with nothing on either side to say so. Nothing in this repo imports a
 * value out of an API route, hence a `lib/` module.
 *
 * Server-only: it reads `user/reco_ignored.json` and the favourite-people
 * store. The math is the client-safe `reco/affinity.ts`.
 */
import { getAnimeForDisplay } from '@/lib/store';
import { addWarmer } from '@/lib/store/warm';
import { buildAffinityIndex, buildAnticipationIndex, type AffinityIndex } from '@/lib/reco/affinity';
import { getIgnoredIdSet } from '@/lib/reco/ignored';
import { getFavPeopleIndex } from '@/lib/reco/personFavorites';
import type { FavPeopleIndex } from '@/lib/reco/favPeople';
import type { AnimeRecord, AnticipationMark } from '@/models/anime';

export interface ListMarks {
  affinity: AffinityIndex;
  anticipation: Map<string, AnticipationMark>;
  /** The favourites index the marks were scored with — also the list's `fv` filter. */
  favPeople: FavPeopleIndex;
}

/**
 * Memoized on the row array's IDENTITY — the WeakMap trick `byCredits`,
 * `api/anime/genres` and `getFranchiseIndex` all use. The row array is replaced
 * whenever a slice's mtime moves, so this self-invalidates with the store and
 * never needs a TTL.
 *
 * It has to be computed over the whole catalog rather than over the page: the
 * tier cuts are percentiles of the entire scoreable unseen population, which a
 * 200-row slice cannot see. Measured at ~230 ms for 25.6k records, once per
 * store change; every request after that is a Map lookup.
 */
const cache = new WeakMap<AnimeRecord[], ListMarks>();

export function getListMarks(all: AnimeRecord[]): ListMarks {
  // The favourites index is NOT derived from the row array (favourites are off
  // the join), so it is part of the key: starring a person must re-score the
  // marks without waiting for a slice write.
  const favPeople = getFavPeopleIndex();
  const hit = cache.get(all);
  if (hit && hit.favPeople === favPeople) return hit;
  const built: ListMarks = {
    affinity: buildAffinityIndex(all, { ignoredIds: getIgnoredIdSet(), favPeople }),
    anticipation: buildAnticipationIndex(all),
    favPeople,
  };
  cache.set(all, built);
  return built;
}

/**
 * Rebuilt in the background after every store write (`store/warm.ts`), so the
 * first list load after a sync, a rating or a cast fetch is a Map lookup rather
 * than the full mark build — ~0.4 s locally, several seconds on the NAS. A cast
 * fetch counts: it moves the favourite-people index, which is part of the key.
 * Registered here rather than by each reader, so it exists in any bundle that
 * reads the marks — and `addWarmer` is idempotent by name.
 */
addWarmer('listMarks', () => {
  getListMarks(getAnimeForDisplay());
});
