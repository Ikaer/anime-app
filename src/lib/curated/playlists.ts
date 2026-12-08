/**
 * Claude-curated playlists — `curated/playlists.json`, a bare `Playlist[]`.
 *
 * **`curated/` is its own role folder, and the name is the point**: everything
 * under `user/` is the OWNER's statement, durable and unrepeatable. These are a
 * model's proposals, written by scheduled Claude sessions through the MCP and
 * only ever read on `/playlists`. Losing the file loses suggestions, not
 * labeling — so unlike `deleteBox`, deleting one is open to the MCP.
 *
 * Feeds nothing: no ranker, filter or cron step reads it. A playlist is an
 * output of the engine and the boxes, and folding it back in would be the
 * recoCredit circularity (the engine learning from its own picks).
 *
 * Server-only (`fs` via `jsonStore`); off the seven-slice join, so a write
 * changes no assembled row.
 */
import type { Playlist, PlaylistEntry } from '@/models/anime';
import { dataFile, readJsonFile, writeJsonFile } from '@/lib/store/jsonStore';
import { mintSlugId } from '@/lib/domain/slug';

const PLAYLISTS_FILE = dataFile('curated/playlists.json');

export function getPlaylists(): Playlist[] {
  return readJsonFile<Playlist[]>(PLAYLISTS_FILE, []);
}

export function getPlaylist(id: string): Playlist | undefined {
  return getPlaylists().find(p => p.id === id);
}

export interface PlaylistFields {
  title: string;
  description?: string;
  emoji?: string;
  image?: string;
  entries: PlaylistEntry[];
}

/** Entries must already have passed `checkEntries`. */
export function createPlaylist(fields: PlaylistFields): Playlist {
  const all = getPlaylists();
  const now = new Date().toISOString();
  const playlist: Playlist = {
    id: mintSlugId(fields.title, new Set(all.map(p => p.id)), 'playlist'),
    title: fields.title.trim(),
    ...(fields.description?.trim() ? { description: fields.description.trim() } : {}),
    ...(fields.emoji?.trim() ? { emoji: fields.emoji.trim() } : {}),
    ...(fields.image?.trim() ? { image: fields.image.trim() } : {}),
    entries: fields.entries,
    createdAt: now,
    updatedAt: now,
  };
  writeJsonFile(PLAYLISTS_FILE, [...all, playlist]);
  return playlist;
}

/**
 * Patch a playlist. `null` on an optional field clears it; `undefined` leaves it.
 * `entries`, when given, REPLACES the ordered list (it is at most ten lines and
 * its order is the watch order, so a replacement is the honest shape).
 */
export function updatePlaylist(
  id: string,
  patch: {
    title?: string;
    description?: string | null;
    emoji?: string | null;
    image?: string | null;
    entries?: PlaylistEntry[];
  },
): Playlist | undefined {
  const all = getPlaylists();
  const i = all.findIndex(p => p.id === id);
  if (i < 0) return undefined;
  // Build a new object: never mutate a read result (jsonStore's shared-reference contract).
  const next: Playlist = { ...all[i], entries: patch.entries ?? all[i].entries, updatedAt: new Date().toISOString() };
  if (patch.title !== undefined && patch.title.trim()) next.title = patch.title.trim();
  for (const key of ['description', 'emoji', 'image'] as const) {
    const v = patch[key];
    if (v === undefined) continue;
    if (v === null || !v.trim()) delete next[key];
    else next[key] = v.trim();
  }
  writeJsonFile(PLAYLISTS_FILE, all.map((p, j) => (j === i ? next : p)));
  return next;
}

/** Returns the removed playlist, so the caller can report what went. */
export function deletePlaylist(id: string): Playlist | undefined {
  const all = getPlaylists();
  const gone = all.find(p => p.id === id);
  if (gone) writeJsonFile(PLAYLISTS_FILE, all.filter(p => p.id !== id));
  return gone;
}
