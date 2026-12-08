/**
 * Pure half of the Claude-curated playlists (`curated/playlists.json`) — the
 * validation every write goes through, client-safe so it is testable without a
 * store on disk. The store is `@/lib/curated/playlists`.
 *
 * ⚠️ **A bad entry list is REJECTED, never repaired.** The writer is a model
 * reading the result: truncating an 11th entry or dropping a duplicate silently
 * would leave it believing the playlist holds what it sent. So `checkEntries`
 * reports every problem and the tool fails the call; the only normalization is
 * trimming whitespace, which changes no meaning.
 */
import type { PlaylistEntry } from '@/models/anime';

export const MIN_PLAYLIST_ENTRIES = 1;
export const MAX_PLAYLIST_ENTRIES = 10;
/** A reason is one or two sentences; past this it is an essay on a card. */
export const MAX_REASON_LENGTH = 400;

export type EntriesCheck =
  | { ok: true; entries: PlaylistEntry[] }
  | { ok: false; errors: string[] };

/**
 * Validate an ordered entry list against the catalog (`known` answers whether a
 * canonical id resolves). Duplicates, unknown ids and the 1-10 bound are all
 * errors; an empty reason is dropped rather than stored as `''`.
 */
export function checkEntries(
  raw: { animeId: string; reason?: string | null }[],
  known: (id: string) => boolean,
): EntriesCheck {
  const errors: string[] = [];
  if (raw.length < MIN_PLAYLIST_ENTRIES || raw.length > MAX_PLAYLIST_ENTRIES) {
    errors.push(`A playlist holds ${MIN_PLAYLIST_ENTRIES} to ${MAX_PLAYLIST_ENTRIES} entries; got ${raw.length}.`);
  }
  const seen = new Set<string>();
  const entries: PlaylistEntry[] = [];
  for (const e of raw) {
    const id = e.animeId.trim();
    if (seen.has(id)) { errors.push(`"${id}" appears twice.`); continue; }
    seen.add(id);
    if (!known(id)) { errors.push(`"${id}" is not a canonical id in the catalog (use search_anime).`); continue; }
    const reason = e.reason?.trim();
    if (reason && reason.length > MAX_REASON_LENGTH) {
      errors.push(`The reason for "${id}" is ${reason.length} characters; keep it under ${MAX_REASON_LENGTH}.`);
    }
    entries.push(reason ? { animeId: id, reason } : { animeId: id });
  }
  return errors.length > 0 ? { ok: false, errors } : { ok: true, entries };
}

/** What `Playlist.image` names: an http(s) URL, a canonical id, or nothing usable. */
export function imageKind(image: string): 'url' | 'anime' | null {
  if (/^https?:\/\/\S+$/i.test(image)) return 'url';
  if (/^a_\d+$/.test(image)) return 'anime';
  return null;
}
