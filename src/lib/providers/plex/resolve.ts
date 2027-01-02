/**
 * An episode or a film as a video library names it → a canonical title and its
 * own episode number. The one resolver for every reporter that speaks TVDB/TMDB:
 * the Plex webhook, and a player with its own index. Nothing here asks Plex
 * anything — the caller brings the show's ids and files.
 *
 * Resolve-only against the registry: a title the catalog does not have comes
 * back as a reason, never a mint. Writes nothing.
 *
 * Server-only (registry + mapping cache).
 */
import { buildCrosswalkIndexes } from '@/lib/store/registry';
import { resolveMovie, type MappingHit } from '@/lib/domain/animeMapping';
import { resolveLibraryEpisode, type EpisodeQuery, type ResolutionRule } from '@/lib/domain/episodeResolution';
import { getMappingIndex } from './mapping';

export type CanonicalResolution =
  | { ok: true; canonicalId: string; episode: number; hit: MappingHit; rule: ResolutionRule | 'movie' }
  /** `notMapped`: the dataset has no (sure) answer. `notInCatalog`: it does, the app does not have the title. */
  | { ok: false; code: 'notMapped' | 'notInCatalog'; reason: string; hit?: MappingHit };

function toCanonical(hit: MappingHit, rule: ResolutionRule | 'movie'): CanonicalResolution {
  const { byAnilist, byMal } = buildCrosswalkIndexes();
  const canonicalId = (hit.anilist !== undefined ? byAnilist.get(hit.anilist) : undefined)
    ?? (hit.mal !== undefined ? byMal.get(hit.mal) : undefined);
  if (!canonicalId) return { ok: false, code: 'notInCatalog', reason: 'mapped title is not in the local catalog', hit };
  return { ok: true, canonicalId, episode: hit.episode, hit, rule };
}

export async function resolveEpisodeToCanonical(query: EpisodeQuery): Promise<CanonicalResolution> {
  const { index } = await getMappingIndex();
  const found = resolveLibraryEpisode(index, query);
  return found.hit ? toCanonical(found.hit, found.rule) : { ok: false, code: 'notMapped', reason: found.reason };
}

export async function resolveMovieToCanonical(ids: { tmdb?: number; imdb?: string }): Promise<CanonicalResolution> {
  const { index } = await getMappingIndex();
  const hit = resolveMovie(index, ids);
  return hit ? toCanonical(hit, 'movie') : { ok: false, code: 'notMapped', reason: 'no anime-lists entry for this film' };
}
