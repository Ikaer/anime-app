/**
 * « Grâce aux playlists » — `user/playlist_credit.json`,
 * `{ canonicalId: { at, playlists } }`: the owner saying a Claude-curated
 * playlist is why they watched this title. `recoCreditStore.ts`' twin, for the
 * other thing that proposes titles.
 *
 * ⚠️ Durable user data: a statement about the owner's own behaviour, which no
 * provider and no rebuild can re-supply. And it is the curator's ONLY feedback —
 * `list_playlists` reports it per entry, so the next scheduled session can see
 * which kind of list actually got watched. The MCP reads it and must never
 * write it (blocked by name in eslint): a model crediting itself would corrupt
 * the one yardstick it is judged by, `recoCredit`'s objection.
 *
 * `playlists` records which playlists held the title AT CREDIT TIME, because a
 * playlist is Claude's and may be deleted or rewritten later — the attribution
 * must survive that. Idempotent on the date, `addRecoCredit`'s rule.
 *
 * Server-only. Off the seven-slice join: a write changes no assembled row.
 */
import { dataFile, readJsonFile, writeJsonFile } from '@/lib/store/jsonStore';
import { getPlaylists } from '@/lib/curated/playlists';

export interface PlaylistCredit {
  /** YYYY-MM-DD. */
  at: string;
  /** Ids of the playlists that held the title when it was credited. */
  playlists: string[];
}
export type PlaylistCreditMap = Record<string, PlaylistCredit>;

const PLAYLIST_CREDIT_FILE = dataFile('user/playlist_credit.json');

export function getPlaylistCredits(): PlaylistCreditMap {
  return readJsonFile<PlaylistCreditMap>(PLAYLIST_CREDIT_FILE, {});
}

export function addPlaylistCredit(canonicalId: string, now = new Date()): void {
  const credits = getPlaylistCredits();
  if (credits[canonicalId]) return;
  const playlists = getPlaylists().filter(p => p.entries.some(e => e.animeId === canonicalId)).map(p => p.id);
  writeJsonFile(PLAYLIST_CREDIT_FILE, { ...credits, [canonicalId]: { at: now.toISOString().slice(0, 10), playlists } });
}

export function removePlaylistCredit(canonicalId: string): void {
  const credits = getPlaylistCredits();
  if (!(canonicalId in credits)) return;
  const next = { ...credits };
  delete next[canonicalId];
  writeJsonFile(PLAYLIST_CREDIT_FILE, next);
}
