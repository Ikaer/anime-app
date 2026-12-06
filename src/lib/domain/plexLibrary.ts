/**
 * Which Plex plays the webhook takes, decided by the play's LIBRARY.
 *
 * - An anime library (`plexAnimeLibraries`, default `Anime`): every episode and
 *   film is anime; one that does not resolve is an error worth logging.
 * - A film library (`plexMovieLibraries`, default `Movies`): a GENERAL library,
 *   shared with tv-show-app, where the owner's anime films also sit (35 of 312
 *   resolve on the live server). Only films count, and only those that resolve
 *   to an anime — ⚠️ a non-anime film there is the normal case, NOT a failure:
 *   logging it as one would bury the scrobble channel under every Marvel film.
 * - Anything else (`TV Shows`…) is tv-show-app's.
 *
 * An anime library wins when a title is listed in both. Client-safe and pure.
 */
export type PlexLibraryRole = 'anime' | 'movies';

export function plexLibraryRole(
  library: string | undefined,
  type: string | undefined,
  animeLibraries: readonly string[],
  movieLibraries: readonly string[],
): PlexLibraryRole | null {
  const name = (library ?? '').trim().toLowerCase();
  if (!name) return null;
  if (animeLibraries.includes(name)) return 'anime';
  if (type === 'movie' && movieLibraries.includes(name)) return 'movies';
  return null;
}
