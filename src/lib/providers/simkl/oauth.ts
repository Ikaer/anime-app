/**
 * SIMKL OAuth 2.0 ("AUTH V2") — the pure half: endpoints, PKCE, the authorize
 * URL, and what a stored token means. No store access, so
 * tests/providers/simklOAuth.test.ts runs it directly; the token file, the
 * refresh and the HTTP calls live in client.ts.
 *
 * V2 replaces the V1 flow SIMKL retires around April 2027 (no fixed date —
 * https://api.simkl.org/guides/migrating-v1-to-v2). What changed for this app:
 *  - **a NEW app registration** (new client_id + secret). A V1 client_id answers
 *    `401 invalid_client` on `/oauth2/*`, and a V1 token cannot be exchanged for
 *    a V2 one: the owner authorizes the V2 app once.
 *  - **PKCE S256**, mandatory for every client type, a confidential one included.
 *  - **an explicit scope.** Omitted or misspelt, it SILENTLY grants read-only, and
 *    every rating / list push then fails with `403 insufficient_scope`.
 *  - **7-day access tokens + a refresh token** valid 180 days, sliding (each use
 *    resets it) and non-rotating (the same one comes back).
 * The data API is unchanged: same endpoints, and still `client_id` / `app-name` /
 * `app-version` + `User-Agent` on every call.
 *
 * Client-auth: `client_id` + `client_secret` in the form body
 * (`client_secret_post`, listed in SIMKL's discovery document beside Basic).
 * Basic would need RFC 6749's form-encoding of both values before base64, which
 * SIMKL's pages do not say they decode — the body form has no such ambiguity.
 */
import crypto from 'crypto';

export const SIMKL_AUTHORIZE_URL = 'https://simkl.com/oauth2/authorize';
export const SIMKL_TOKEN_URL = 'https://api.simkl.com/oauth2/token';
export const SIMKL_REVOKE_URL = 'https://api.simkl.com/oauth2/revoke';
/** The `iss` SIMKL puts on the callback (RFC 9207), checked against mix-up. */
export const SIMKL_ISSUER = 'https://simkl.com';

/** `media:write` implies read. The app writes: ratings, removals, push-only list moves. */
export const SIMKL_SCOPE = 'media:read media:write';

/** Access-token lifetime when a response omits `expires_in` (SIMKL issues 7 days). */
const DEFAULT_ACCESS_TTL_S = 7 * 24 * 3600;
/** The refresh token lives 180 days from its LAST use (sliding). */
export const SIMKL_REFRESH_TTL_MS = 180 * 24 * 3600_000;
/** Refresh this long before the access token expires, so a call never races it. */
export const SIMKL_REFRESH_MARGIN_MS = 10 * 60_000;

export interface SimklAuthData {
  access_token: string;
  token_type: string;
  scope?: string;
  /** Seconds, from SIMKL's response. */
  expires_in: number;
  /** Timestamp (ms), set by us when THIS access token was obtained. */
  created_at: number;
  /** V2 only — its absence is what marks a V1 token (see `isLegacySimklToken`). */
  refresh_token?: string;
  /** The client the grant belongs to: refresh and API calls must name this one. */
  client_id?: string;
  /** Set when a refresh answered `invalid_grant`: the grant is dead, reconnect. */
  revoked_at?: number;
}

/** What `/oauth2/token` answers, for every grant type. */
export interface SimklTokenResponse {
  access_token?: string;
  token_type?: string;
  expires_in?: number;
  refresh_token?: string;
  scope?: string;
}

/** Why a connected account should be reconnected, shown on /connections. */
export type SimklReconnectReason = 'legacyAuth' | 'clientChanged' | 'readOnlyScope';

/** A fresh PKCE pair. 48 random bytes → a 64-char base64url verifier (43-128 allowed). */
export function createPkcePair(): { verifier: string; challenge: string } {
  const verifier = crypto.randomBytes(48).toString('base64url');
  return { verifier, challenge: pkceChallenge(verifier) };
}

/** S256: base64url(SHA-256(verifier)), no padding — SIMKL accepts nothing else. */
export function pkceChallenge(verifier: string): string {
  return crypto.createHash('sha256').update(verifier).digest('base64url');
}

export function buildSimklAuthorizeUrl(p: {
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
}): string {
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: p.clientId,
    redirect_uri: p.redirectUri,
    scope: SIMKL_SCOPE,
    state: p.state,
    code_challenge: p.codeChallenge,
    code_challenge_method: 'S256',
  });
  // URLSearchParams writes a space as `+`; SIMKL documents `%20` and says nothing
  // of `+`. A literal `+` in a value is already `%2B`, so every `+` left is a space.
  return `${SIMKL_AUTHORIZE_URL}?${params.toString().replace(/\+/g, '%20')}`;
}

/**
 * The stored token for a `/oauth2/token` answer. `previous` is the token being
 * refreshed, when there is one.
 */
export function tokenFromResponse(
  res: SimklTokenResponse,
  clientId: string,
  now: number,
  previous?: SimklAuthData | null,
): SimklAuthData {
  if (typeof res.access_token !== 'string' || !res.access_token) {
    throw new Error('SIMKL token response carries no access_token');
  }
  return {
    access_token: res.access_token,
    token_type: res.token_type ?? 'Bearer',
    scope: res.scope ?? previous?.scope,
    expires_in: typeof res.expires_in === 'number' ? res.expires_in : DEFAULT_ACCESS_TTL_S,
    created_at: now,
    // Non-rotating: SIMKL hands the same refresh token back. Keep the old one if
    // an answer ever omits it — dropping it would kill the grant at the next
    // expiry, a week later, with nothing on screen until then.
    refresh_token: res.refresh_token ?? previous?.refresh_token,
    client_id: clientId,
  };
}

/** A V1 token: no refresh token. Long-lived, works until SIMKL retires V1. */
export function isLegacySimklToken(token: SimklAuthData | null | undefined): boolean {
  return !!token && !token.refresh_token;
}

function accessExpiresAt(token: SimklAuthData): number {
  return token.created_at + token.expires_in * 1000;
}

/**
 * Can this token still get a request through — now, or after a refresh? The
 * access token expiring is NORMAL in V2 (weekly); only a dead refresh token
 * (revoked, or unused for 180 days) means the account must be reconnected.
 */
export function isSimklTokenUsable(token: SimklAuthData | null | undefined, now: number): boolean {
  if (!token || token.revoked_at) return false;
  if (now < accessExpiresAt(token)) return true;
  // created_at is the last refresh (or the grant), i.e. the refresh token's last use.
  return !!token.refresh_token && now < token.created_at + SIMKL_REFRESH_TTL_MS;
}

/** Refresh before using it? Never for a V1 token, which has nothing to refresh with. */
export function needsSimklRefresh(token: SimklAuthData, now: number): boolean {
  return !!token.refresh_token && now >= accessExpiresAt(token) - SIMKL_REFRESH_MARGIN_MS;
}

/** Does the grant allow writes? V1 tokens (`scope: public`) had no scopes: full access. */
export function hasSimklWriteScope(token: SimklAuthData): boolean {
  if (isLegacySimklToken(token)) return true;
  // Space-separated per the docs; SIMKL also accepts commas.
  return (token.scope ?? '').split(/[\s,]+/).includes('media:write');
}

export function simklReconnectReason(
  token: SimklAuthData | null | undefined,
  configuredClientId: string,
): SimklReconnectReason | null {
  if (!token) return null;
  if (isLegacySimklToken(token)) return 'legacyAuth';
  // The grant belongs to another app than the one in Settings: its refresh would
  // be sent with the new app's secret and fail.
  if (token.client_id && configuredClientId && token.client_id !== configuredClientId) return 'clientChanged';
  if (!hasSimklWriteScope(token)) return 'readOnlyScope';
  return null;
}

/** The `error` code of a SIMKL error body (data API or `/oauth2/*`), or null. */
export function simklErrorCode(body: string): string | null {
  try {
    const parsed = JSON.parse(body) as { error?: unknown };
    return typeof parsed.error === 'string' ? parsed.error : null;
  } catch {
    return null;
  }
}
