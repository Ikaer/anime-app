/**
 * The lean, render-ready projection of the curated playlists — shared by
 * `/playlists` (the card grid) and `/playlists/[id]` (one list), both SSR.
 * Server-only: it joins the store. Nothing here crosses the wire but strings
 * and numbers, a few kilobytes per playlist.
 */
import type { Playlist } from '@/models/anime';
import { getAnimeByCanonicalId } from '@/lib/store';
import { getPlaylists, getPlaylist } from '@/lib/curated/playlists';
import { getPlaylistCredits, type PlaylistCreditMap } from '@/lib/user/playlistCredit';
import { imageKind } from '@/lib/domain/playlists';
import { getEffectiveScore, getPrimaryTitle, getStatusFilterKey, posterUrl } from '@/lib/domain/animeUtils';
import type { TitleLanguage } from '@/lib/url/viewDefaults';

export interface PlaylistEntryView {
  id: string;
  title: string;
  poster: string | null;
  year: string | null;
  mediaType: string | null;
  episodes: number | null;
  mean: number | null;
  /** `getStatusFilterKey` — the status chip's partition, so « À revoir » reads as itself. */
  status: string | null;
  score: number | null;
  reason: string | null;
  credited: boolean;
}

export interface PlaylistView {
  id: string;
  title: string;
  description: string | null;
  emoji: string | null;
  /** Resolved header image, or null (the card then shows a poster mosaic). */
  image: string | null;
  createdAt: string;
  entries: PlaylistEntryView[];
}

function resolveImage(image: string | undefined): string | null {
  if (!image) return null;
  const kind = imageKind(image);
  if (kind === 'url') return image;
  if (kind === 'anime') {
    const a = getAnimeByCanonicalId(image);
    return a?.sources.anilist?.banner_image || (a ? posterUrl(a.catalog, 'large') ?? null : null);
  }
  return null;
}

function project(p: Playlist, titleLang: TitleLanguage, credits: PlaylistCreditMap): PlaylistView {
  return {
    id: p.id,
    title: p.title,
    description: p.description ?? null,
    emoji: p.emoji ?? null,
    image: resolveImage(p.image),
    createdAt: p.createdAt,
    entries: p.entries.map((e): PlaylistEntryView => {
      const a = getAnimeByCanonicalId(e.animeId);
      return {
        id: e.animeId,
        title: a ? getPrimaryTitle(a, titleLang) : e.animeId,
        poster: a ? posterUrl(a.catalog) ?? null : null,
        year: a?.catalog.startDate?.slice(0, 4) ?? null,
        mediaType: a?.catalog.mediaType ?? null,
        episodes: a?.catalog.numEpisodes || null,
        mean: a?.catalog.mean ?? null,
        status: a ? getStatusFilterKey(a) ?? null : null,
        score: a ? getEffectiveScore(a) ?? null : null,
        reason: e.reason ?? null,
        credited: e.animeId in credits,
      };
    }),
  };
}

/** Every playlist, newest first. */
export function listPlaylistViews(titleLang: TitleLanguage): PlaylistView[] {
  const credits = getPlaylistCredits();
  return getPlaylists()
    .slice()
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map(p => project(p, titleLang, credits));
}

export function getPlaylistView(id: string, titleLang: TitleLanguage): PlaylistView | null {
  const p = getPlaylist(id);
  return p ? project(p, titleLang, getPlaylistCredits()) : null;
}
