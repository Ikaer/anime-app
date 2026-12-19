import { dataFile, readJsonFile, writeJsonFile } from '@/lib/store/jsonStore';
import { getSimklAppName, getSimklClientId, getSimklClientSecret } from '@/lib/config/settings';
import { appendLog } from '@/lib/config/connectionLog';
import {
  SIMKL_REVOKE_URL,
  SIMKL_TOKEN_URL,
  isSimklTokenUsable,
  needsSimklRefresh,
  simklErrorCode,
  tokenFromResponse,
  type SimklAuthData,
  type SimklTokenResponse,
} from '@/lib/providers/simkl/oauth';

export type { SimklAuthData } from '@/lib/providers/simkl/oauth';

const SIMKL_AUTH_FILE = dataFile('auth/simkl.json');
const SIMKL_STATE_FILE = dataFile('auth/oauth_state_simkl.json');
const STATE_TTL_MS = 10 * 60_000;
const SIMKL_APP_VERSION = '1.0';
const SIMKL_API = 'https://api.simkl.com';

export interface SimklUser {
  user?: {
    name?: string;
  };
  account?: {
    id?: number;
  };
  [key: string]: unknown;
}

export function getSimklAuthData(): { user: SimklUser | null; token: SimklAuthData | null } {
  return readJsonFile(SIMKL_AUTH_FILE, { user: null, token: null });
}

export function saveSimklAuthData(user: SimklUser | null, token: SimklAuthData | null): void {
  writeJsonFile(SIMKL_AUTH_FILE, { user, token });
}

export function clearSimklAuthData(): void {
  saveSimklAuthData(null, null);
}

/**
 * Can the stored token still get a request through (after a refresh if need
 * be)? A V2 access token expiring is routine — it is refreshed on the next call
 * — so this is NOT an expiry clock check: see `isSimklTokenUsable`.
 */
export function isSimklTokenValid(token: SimklAuthData | null): boolean {
  return isSimklTokenUsable(token, Date.now());
}

// ── OAuth state: CSRF `state` → PKCE verifier ─────────────────────────────────
// V2 requires PKCE even from a confidential client, so the state file now maps
// each pending `state` to its verifier (it held bare timestamps under V1; such
// an entry is read as unknown and swept).

interface PendingAuth {
  verifier: string;
  at: number;
}

function readPendingAuths(): Record<string, PendingAuth> {
  const raw = readJsonFile<Record<string, unknown>>(SIMKL_STATE_FILE, {});
  const now = Date.now();
  const live: Record<string, PendingAuth> = {};
  for (const [state, entry] of Object.entries(raw)) {
    const e = entry as Partial<PendingAuth> | null;
    if (e && typeof e.verifier === 'string' && typeof e.at === 'number' && now - e.at <= STATE_TTL_MS) {
      live[state] = { verifier: e.verifier, at: e.at };
    }
  }
  return live;
}

export function saveOAuthState(state: string, verifier: string): void {
  const pending = readPendingAuths();
  pending[state] = { verifier, at: Date.now() };
  writeJsonFile(SIMKL_STATE_FILE, pending);
}

/** The PKCE verifier issued with `state`, or null when unknown or expired. Single use. */
export function consumeOAuthState(state: string): string | null {
  const pending = readPendingAuths();
  const entry = pending[state];
  delete pending[state];
  writeJsonFile(SIMKL_STATE_FILE, pending);
  return entry?.verifier ?? null;
}

// ── Token endpoint ────────────────────────────────────────────────────────────

function userAgent(): string {
  return `${getSimklAppName()}/${SIMKL_APP_VERSION}`;
}

type TokenCall =
  | { ok: true; token: SimklTokenResponse }
  | { ok: false; status: number; error: string | null; text: string };

/** POST to `/oauth2/token`, authenticating as `clientId` (secret in the body). */
async function postToken(params: Record<string, string>, clientId: string): Promise<TokenCall> {
  const body = new URLSearchParams({ ...params, client_id: clientId });
  const secret = getSimklClientSecret();
  if (secret) body.set('client_secret', secret);
  const res = await fetch(SIMKL_TOKEN_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
      'User-Agent': userAgent(),
    },
    body: body.toString(),
  });
  const text = await res.text();
  if (!res.ok) return { ok: false, status: res.status, error: simklErrorCode(text), text };
  return { ok: true, token: JSON.parse(text) as SimklTokenResponse };
}

/** Trade the callback's `code` for a token (throws with a readable reason). */
export async function exchangeSimklCode(code: string, redirectUri: string, verifier: string): Promise<SimklAuthData> {
  const clientId = getSimklClientId();
  const res = await postToken(
    { grant_type: 'authorization_code', code, redirect_uri: redirectUri, code_verifier: verifier },
    clientId,
  );
  if (!res.ok) {
    const hint =
      res.error === 'invalid_client'
        ? ' — the client id/secret in Settings must be a SIMKL OAuth 2.0 (V2) app; a V1 app is refused'
        : '';
    throw new Error(`Token exchange failed: ${res.status} ${res.text}${hint}`);
  }
  return tokenFromResponse(res.token, clientId, Date.now());
}

// One refresh at a time. SIMKL replaces the grant's access token the moment it
// refreshes, so two concurrent refreshes would invalidate each other's result.
// Every SIMKL call is made from an API route, i.e. one module instance; a refresh
// raced from elsewhere is still recovered by the 401 → refresh → retry below.
let inFlightRefresh: Promise<SimklAuthData | null> | null = null;

async function refreshSimklToken(current: SimklAuthData): Promise<SimklAuthData | null> {
  const clientId = current.client_id ?? getSimklClientId();
  let res: TokenCall;
  try {
    res = await postToken({ grant_type: 'refresh_token', refresh_token: current.refresh_token ?? '' }, clientId);
  } catch (error) {
    // Network failure: the grant may be fine. Keep it; the call fails this time.
    console.error('SIMKL token refresh error:', error);
    return null;
  }
  const { user } = getSimklAuthData();
  if (!res.ok) {
    if (res.error === 'invalid_grant') {
      // Revoked, unused for 180 days, or issued to another client: dead for good.
      // Kept (not cleared) so /connections says "expired" rather than "not
      // connected", and so the writers still try — and report — instead of
      // silently skipping SIMKL.
      saveSimklAuthData(user, { ...current, revoked_at: Date.now() });
    }
    appendLog('simkl-auth', 'error', 'SIMKL token refresh failed — reconnect SIMKL on /connections', {
      status: res.status,
      error: res.error ?? res.text.slice(0, 200),
    });
    return null;
  }
  const next = tokenFromResponse(res.token, clientId, Date.now(), current);
  saveSimklAuthData(user, next);
  return next;
}

function refreshOnce(current: SimklAuthData): Promise<SimklAuthData | null> {
  inFlightRefresh ??= refreshSimklToken(current).finally(() => {
    inFlightRefresh = null;
  });
  return inFlightRefresh;
}

/** The token to call with: refreshed first when it is about to expire. */
async function tokenForRequest(): Promise<SimklAuthData | null> {
  const { token } = getSimklAuthData();
  if (!token || token.revoked_at) return null;
  if (!needsSimklRefresh(token, Date.now())) return token;
  return refreshOnce(token);
}

/** After a 401 on `failedAccessToken`: refresh, unless someone already did. */
async function tokenAfter401(failedAccessToken: string): Promise<SimklAuthData | null> {
  const { token } = getSimklAuthData();
  if (!token || token.revoked_at || !token.refresh_token) return null;
  if (token.access_token !== failedAccessToken) return token;
  return refreshOnce(token);
}

/**
 * Revoke a V2 grant (best effort — SIMKL answers 200 whatever the token).
 * Either token revokes the whole grant; the refresh token is the long-lived one.
 * A V1 token has no V2 grant to revoke.
 */
export async function revokeSimklGrant(token: SimklAuthData): Promise<void> {
  if (!token.refresh_token) return;
  const body = new URLSearchParams({ token: token.refresh_token, client_id: token.client_id ?? getSimklClientId() });
  const secret = getSimklClientSecret();
  if (secret) body.set('client_secret', secret);
  try {
    const res = await fetch(SIMKL_REVOKE_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': userAgent() },
      body: body.toString(),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) console.error('SIMKL revoke failed:', res.status, await res.text());
  } catch (error) {
    console.error('SIMKL revoke error:', error);
  }
}

// ── Data API ──────────────────────────────────────────────────────────────────

const SIMKL_CHECKPOINT_FILE = dataFile('sync/simkl_checkpoint.json');
// client_id / app-name resolve at request time via the settings store
// (settings.json ?? env ?? default). See @/lib/settings.

export interface SimklCheckpoint {
  // The activities.anime.all timestamp, stored EXACTLY as received (ISO 8601 UTC).
  lastActivityAll: string | null;
  // The activities.anime.removed_from_list timestamp, for deletion reconciliation.
  lastRemovedFromList: string | null;
  // The activities.anime.rated_at timestamp. Tracked separately because SIMKL's
  // all-items `date_from` delta does NOT surface rating-only changes (verified
  // live: a freshly-rated title is absent from all-items?date_from=…). When this
  // advances we must fall back to a FULL pull to capture the new rating.
  lastRatedAt?: string | null;
}

export function getSimklCheckpoint(): SimklCheckpoint {
  return readJsonFile<SimklCheckpoint>(SIMKL_CHECKPOINT_FILE, {
    lastActivityAll: null,
    lastRemovedFromList: null,
    lastRatedAt: null,
  });
}

export function saveSimklCheckpoint(cp: SimklCheckpoint): void {
  writeJsonFile(SIMKL_CHECKPOINT_FILE, cp);
}

function sendWith(token: SimklAuthData, pathAndQuery: string, init: { method: 'GET' | 'POST'; body?: unknown }) {
  const appName = getSimklAppName();
  const url = new URL(`${SIMKL_API}${pathAndQuery}`);
  // The grant's own client: during a client change the stored token still
  // belongs to the app that issued it.
  url.searchParams.set('client_id', token.client_id ?? getSimklClientId());
  url.searchParams.set('app-name', appName);
  url.searchParams.set('app-version', SIMKL_APP_VERSION);
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token.access_token}`,
    'User-Agent': `${appName}/${SIMKL_APP_VERSION}`,
  };
  if (init.body !== undefined) headers['Content-Type'] = 'application/json';
  return fetch(url.toString(), {
    method: init.method,
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
}

// SIMKL allows one POST per second per user token, and asks callers to wait for
// each request to finish and leave at least a second before the next POST. Every
// POST goes through `queuePost`, so the rule holds whoever sends: a rating after
// a list move, a bucket retry right after a `not_found`, the next title of a bulk
// write, a POST repeated after a 401. A chain rather than a timestamp check, so
// two POSTs started together still leave one after the other. Per module
// instance, which is enough: every SIMKL call is made from an API route.
const SIMKL_POST_GAP_MS = 1100;
let postChain: Promise<unknown> = Promise.resolve();
let lastPostDoneAt = 0;

function queuePost(send: () => Promise<Response>): Promise<Response> {
  const run = postChain.then(async () => {
    const wait = lastPostDoneAt + SIMKL_POST_GAP_MS - Date.now();
    if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait));
    try {
      return await send();
    } finally {
      lastPostDoneAt = Date.now();
    }
  });
  postChain = run.catch(() => undefined);
  return run;
}

function send(token: SimklAuthData, pathAndQuery: string, init: { method: 'GET' | 'POST'; body?: unknown }) {
  return init.method === 'POST'
    ? queuePost(() => sendWith(token, pathAndQuery, init))
    : sendWith(token, pathAndQuery, init);
}

/**
 * One authenticated SIMKL call. Supplies the token itself — refreshing it when
 * it is about to expire, and once more on a 401 (expired early, revoked, or a
 * concurrent refresh replaced it) before giving up. Throws when there is no
 * usable token, so callers surface "reconnect" rather than a bare 401.
 */
async function simklRequest(pathAndQuery: string, init: { method: 'GET' | 'POST'; body?: unknown }): Promise<Response> {
  const token = await tokenForRequest();
  if (!token) throw new Error('SIMKL session expired — reconnect SIMKL on /connections');
  const res = await send(token, pathAndQuery, init);
  if (res.status !== 401 || !token.refresh_token) return res;
  await res.text().catch(() => undefined);
  const fresh = await tokenAfter401(token.access_token);
  if (!fresh) throw new Error('SIMKL session expired — reconnect SIMKL on /connections');
  return send(fresh, pathAndQuery, init);
}

/**
 * Authenticated SIMKL GET with the required client_id/app-name/app-version query
 * params and Authorization/User-Agent headers.
 * `pathAndQuery` starts with '/' (e.g. '/sync/all-items/anime?extended=ids_only').
 */
export function simklFetch(pathAndQuery: string): Promise<Response> {
  return simklRequest(pathAndQuery, { method: 'GET' });
}

/**
 * Authenticated SIMKL POST (JSON body), same params and headers as simklFetch.
 * Spaced at least a second after the previous POST has finished (`queuePost`);
 * SIMKL also serializes writes with a 20s per-user lock (docs/simkl/apirules.md).
 */
export function simklPost(pathAndQuery: string, body: unknown): Promise<Response> {
  return simklRequest(pathAndQuery, { method: 'POST', body });
}

/** `/users/settings` for a token just issued (null when SIMKL will not say). */
export async function fetchSimklUser(token: SimklAuthData): Promise<SimklUser | null> {
  const res = await sendWith(token, '/users/settings', { method: 'GET' });
  if (!res.ok) {
    console.error('Simkl user info request failed:', res.status, await res.text());
    return null;
  }
  return (await res.json()) as SimklUser;
}
