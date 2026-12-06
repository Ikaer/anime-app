/**
 * Provider **status** — the runtime half of provider identity: "is this provider
 * connected / enabled right now?". The declarative half — what each provider is
 * and what it can do — is [capabilities.ts](capabilities.ts), which is
 * client-safe. Every question of the form "who can do X?" is answered by
 * composing the two here, in ONE place.
 *
 * `isPersonalProviderEnabled` is the single enablement predicate. `writers.ts`
 * calls it rather than carrying an `isEnabled` per writer, so a registered
 * writer cannot disagree with `hasWritableExternal` about whether its provider
 * is on.
 *
 * Kept in its own module rather than in `settings.ts` because it must read the
 * MAL/SIMKL auth files, and `simkl.ts` already imports `settings.ts` (importing
 * them back would be a cycle). The pure precedence math lives in `animeUtils.ts`
 * (`resolveLocalPrecedence`); this module supplies it the auth-derived facts.
 *
 * Server-only (reads auth JSON via mal/simkl/anilistAuth).
 */

import type { ProvenanceSource } from '@/models/anime';
import { getMALAuthData } from '@/lib/providers/mal/client';
import { getSimklAuthData } from '@/lib/providers/simkl/client';
import { getAnilistAuthData } from '@/lib/providers/anilist/auth';
import {
  DEFAULT_PERSONAL_PRECEDENCE,
  connectedPersonalPrecedence,
  resolveLocalPrecedence,
} from '@/lib/domain/animeUtils';
import { getLocalPrecedenceMode, getLocalProviderEnabledMode, getSimklSyncMode } from '@/lib/config/settings';
import {
  PROVIDER_IDS,
  isExternalPersonalProvider,
  isWritableProvider,
  supportsStatusClear,
} from '@/lib/providers/capabilities';

/**
 * Token **presence** per external provider — the one place an auth file is read
 * for the purpose of enablement. Presence, not validity: an
 * expired-but-refreshable MAL token still means "this is a MAL user", and the
 * point is to classify the *deployment* (does it route writes to local?), which
 * a token lapsing mid-refresh must not flip.
 *
 * Only external providers appear; `local` has no token, and asking about it goes
 * through `isPersonalProviderEnabled`.
 */
const TOKEN_READERS: Partial<Record<ProvenanceSource, () => boolean>> = {
  mal: () => getMALAuthData().token != null,
  simkl: () => getSimklAuthData().token != null,
  anilist: () => getAnilistAuthData().token != null,
};

/** Is this external provider's account connected (token present)? */
export function isProviderConnected(id: ProvenanceSource): boolean {
  return TOKEN_READERS[id]?.() ?? false;
}

/**
 * **The** enablement predicate for a personal provider: an external one is
 * enabled when its account is connected; `local` when the settings say so.
 * `personalWriters.ts` filters its registry on exactly this, so there is no
 * second definition to drift.
 */
export function isPersonalProviderEnabled(id: ProvenanceSource): boolean {
  if (isExternalPersonalProvider(id)) return isProviderConnected(id) && !isPushOnlyProvider(id);
  if (id === 'local') return isLocalProviderEnabled();
  return false;
}

/**
 * Is this provider set to **push-only** — its account used to mirror the app's
 * edits out, and for nothing else? Only SIMKL can be (`simklSyncMode`), the
 * account it replaced as the source of truth when the app took over.
 *
 * A push-only provider is NOT enabled in the sense above: it leaves the personal
 * precedence, the discrepancy map, every sync and the status card's "active",
 * exactly like a disconnected one — its frozen `personal/simkl.json` must not
 * win again (see `connectedPersonalPrecedence`). It differs from disconnected in
 * one place only: `isPersonalWriterEnabled`, the writer registry's filter.
 */
export function isPushOnlyProvider(id: ProvenanceSource): boolean {
  return id === 'simkl' && getSimklSyncMode() === 'pushOnly';
}

/**
 * Does an edit fan out to this provider? Every enabled provider, plus a
 * connected push-only one. Deliberately a SECOND predicate rather than a branch
 * inside the first: reads and writes are the two things push-only separates, so
 * each caller has to say which one it means. Only `writers.ts` asks this.
 */
export function isPersonalWriterEnabled(id: ProvenanceSource): boolean {
  return isPersonalProviderEnabled(id) || (isPushOnlyProvider(id) && isProviderConnected(id));
}

/**
 * Is a writable external personal provider connected? A query over declared
 * capability now, not a hand-maintained list of three auth files: a provider
 * joins by gaining a `personal.write` entry in the descriptor, and adding one
 * to the writer registry without a descriptor row is a compile error.
 */
export function hasWritableExternal(): boolean {
  return PROVIDER_IDS.some(
    // Enabled, not merely connected: a push-only SIMKL holds none of the user's
    // state, so on its own it must still leave `local` on (auto) to hold it.
    id => isExternalPersonalProvider(id) && isWritableProvider(id) && isPersonalProviderEnabled(id)
  );
}

/**
 * May the UI offer "clear status"? Only when every enabled personal provider can
 * actually express it — i.e. today, when `local` is the only one on. Previously
 * spelled `!hasWritableExternal()`, which was the same answer derived from the
 * wrong question: it assumed no external provider could ever clear a status
 * rather than reading whether they declare it.
 */
export function canClearStatus(): boolean {
  return PROVIDER_IDS.filter(isPersonalProviderEnabled).every(supportsStatusClear);
}

/**
 * Is the local provider active? `on`/`off` are explicit; `auto` = on iff no
 * writable external provider (so an existing MAL/SIMKL user has local OFF and
 * today's write path is preserved — purely additive).
 */
export function isLocalProviderEnabled(): boolean {
  const mode = getLocalProviderEnabledMode();
  if (mode === 'on') return true;
  if (mode === 'off') return false;
  return !hasWritableExternal();
}

/**
 * The personal-state precedence actually in force: the default SIMKL > MAL >
 * AniList order minus every provider that is not connected, with `local` inserted (top/bottom) only when the local provider
 * is enabled. When disabled, `local` is absent entirely so a stray
 * `personal/local.json` entry is never consulted. This is what
 * `store.ts` threads into `toAnimeRecord` (and folds into its row-cache key).
 */
export function getResolvedPersonalPrecedence(): ProvenanceSource[] {
  // A disconnected provider's slice stays on disk (history) but decides nothing.
  const base = connectedPersonalPrecedence(DEFAULT_PERSONAL_PRECEDENCE, isPersonalProviderEnabled);
  if (!isLocalProviderEnabled()) return base;
  return resolveLocalPrecedence(getLocalPrecedenceMode(), base, {
    hasWritableExternal: hasWritableExternal(),
  });
}
