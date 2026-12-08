/**
 * Credit / un-credit the curated playlists for a title — « Grâce aux
 * playlists ». `reco-credit.ts`' twin: a `user/` annotation, no remote.
 */
import { addPlaylistCredit, removePlaylistCredit } from '@/lib/user/playlistCredit';
import { idToggleRoute } from '@/lib/api/idToggleRoute';

export default idToggleRoute({
  on: addPlaylistCredit,
  off: removePlaylistCredit,
  body: (credited) => ({ ok: true, credited }),
  label: 'playlist credit',
});
