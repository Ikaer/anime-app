/**
 * SIMKL OAuth 2.0 (AUTH V2) — the pure half in `providers/simkl/oauth.ts`.
 *
 * Every rule here fails SILENTLY, and late:
 *  - a missing or misspelt `scope` is not an error at SIMKL — it grants
 *    read-only, and the first rating or push-only list move answers 403 days
 *    later, from a write the owner thought had gone out;
 *  - a wrong PKCE transform only surfaces at the next reconnect, months away;
 *  - a refresh answer that drops the refresh token, or a validity check that
 *    reads the 7-day access token as the session, turns SIMKL off a week later
 *    (the writers skip it as "not authenticated", /connections says expired);
 *  - a V1 token not flagged means the owner learns about the V1 shutdown
 *    (~April 2027) from pushes failing, not from the Connections page.
 *
 * The module is pure, so everything here is fixtures. The token store, the
 * refresh-on-401 and the HTTP calls (client.ts) are deliberately not under test:
 * no mocked providers.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import {
  SIMKL_REFRESH_MARGIN_MS,
  SIMKL_REFRESH_TTL_MS,
  buildSimklAuthorizeUrl,
  createPkcePair,
  hasSimklWriteScope,
  isLegacySimklToken,
  isSimklTokenUsable,
  needsSimklRefresh,
  pkceChallenge,
  simklErrorCode,
  simklReconnectReason,
  tokenFromResponse,
  type SimklAuthData,
} from '@/lib/providers/simkl/oauth';

const DAY = 24 * 3600_000;
const NOW = Date.UTC(2026, 11, 19, 12);

/** A healthy V2 token issued `ageMs` before NOW. */
const v2 = (s: Partial<SimklAuthData> = {}, ageMs = 0): SimklAuthData => ({
  access_token: 'simkl_at_x',
  token_type: 'Bearer',
  scope: 'media:read media:write',
  expires_in: 604800,
  created_at: NOW - ageMs,
  refresh_token: 'simkl_rt_x',
  client_id: 'client-v2',
  ...s,
});

/** The live store's V1 token, as stored before this migration. */
const v1: SimklAuthData = {
  access_token: 'a'.repeat(64),
  token_type: 'bearer',
  scope: 'public',
  expires_in: 157680000,
  created_at: Date.UTC(2026, 11, 6, 16),
};

test('the authorize URL asks for write access, spelt as SIMKL documents it', () => {
  const url = buildSimklAuthorizeUrl({
    clientId: 'client-v2',
    redirectUri: 'http://nuc:12350/api/anime/simkl/auth',
    state: 'st',
    codeChallenge: 'ch',
  });
  const params = new URL(url).searchParams;
  assert.equal(params.get('scope'), 'media:read media:write');
  // `+` for a space is not documented by SIMKL; `%20` is.
  assert.ok(!url.includes('+'), url);
  assert.equal(params.get('response_type'), 'code');
  assert.equal(params.get('code_challenge_method'), 'S256');
  assert.equal(params.get('code_challenge'), 'ch');
  assert.equal(params.get('redirect_uri'), 'http://nuc:12350/api/anime/simkl/auth');
  assert.ok(url.startsWith('https://simkl.com/oauth2/authorize?'), url);
});

test('PKCE is S256 over the verifier, base64url without padding', () => {
  const { verifier, challenge } = createPkcePair();
  assert.match(verifier, /^[A-Za-z0-9\-._~]{43,128}$/);
  assert.equal(challenge, pkceChallenge(verifier));
  // Recomputed by a different route than the module's: hex digest → base64 → url-safe.
  const expected = Buffer.from(crypto.createHash('sha256').update(verifier, 'ascii').digest('hex'), 'hex')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
  assert.equal(challenge, expected);
  assert.equal(challenge.length, 43);
  assert.notEqual(challenge, verifier, '`plain` is not accepted by SIMKL');
});

test('a refresh answer without a refresh token keeps the one we hold', () => {
  const previous = v2({}, 8 * DAY);
  const next = tokenFromResponse(
    { access_token: 'simkl_at_new', token_type: 'Bearer', expires_in: 604800 },
    'client-v2',
    NOW,
    previous,
  );
  assert.equal(next.refresh_token, 'simkl_rt_x');
  assert.equal(next.access_token, 'simkl_at_new');
  assert.equal(next.created_at, NOW);
  assert.equal(next.scope, 'media:read media:write', 'scope carried over when omitted');
  assert.equal(next.client_id, 'client-v2');
});

test('a token answer without an access token is refused, not stored', () => {
  assert.throws(() => tokenFromResponse({ refresh_token: 'simkl_rt_x' }, 'client-v2', NOW));
});

test('an expired V2 access token is still a working session while the refresh token lives', () => {
  const lapsed = v2({}, 30 * DAY);
  assert.ok(isSimklTokenUsable(lapsed, NOW), 'a week-old access token is routine in V2');
  assert.ok(needsSimklRefresh(lapsed, NOW));
  // The refresh token slides from its last use, i.e. the last refresh.
  assert.ok(!isSimklTokenUsable(v2({}, SIMKL_REFRESH_TTL_MS + DAY), NOW));
  assert.ok(!isSimklTokenUsable(v2({ revoked_at: NOW - 1 }), NOW), 'invalid_grant kills it');
  assert.ok(!isSimklTokenUsable(null, NOW));
});

test('a refresh starts just before expiry, never for a V1 token', () => {
  const fresh = v2({}, 0);
  assert.ok(!needsSimklRefresh(fresh, NOW));
  const almost = v2({}, 604800_000 - SIMKL_REFRESH_MARGIN_MS + 1);
  assert.ok(needsSimklRefresh(almost, NOW));
  assert.ok(!needsSimklRefresh({ ...v1, created_at: NOW - 10 * 365 * DAY }, NOW));
});

test('the stored V1 token keeps working, and is flagged for reconnection', () => {
  assert.ok(isLegacySimklToken(v1));
  assert.ok(isSimklTokenUsable(v1, NOW));
  assert.ok(hasSimklWriteScope(v1), 'V1 `public` was full access');
  assert.equal(simklReconnectReason(v1, 'client-v1'), 'legacyAuth');
  assert.equal(simklReconnectReason(v1, 'client-v2'), 'legacyAuth');
});

test('a V2 session is flagged when its app is not the configured one, or it cannot write', () => {
  assert.equal(simklReconnectReason(v2(), 'client-v2'), null);
  assert.equal(simklReconnectReason(v2(), 'client-other'), 'clientChanged');
  assert.equal(simklReconnectReason(v2({ scope: 'media:read' }), 'client-v2'), 'readOnlyScope');
  assert.equal(simklReconnectReason(v2({ scope: undefined }), 'client-v2'), 'readOnlyScope');
  assert.equal(simklReconnectReason(v2({ scope: 'media:read,media:write' }), 'client-v2'), null);
  assert.equal(simklReconnectReason(null, 'client-v2'), null);
});

test('error codes are read from both SIMKL envelopes', () => {
  assert.equal(simklErrorCode('{"error":"invalid_grant","error_description":"x"}'), 'invalid_grant');
  assert.equal(simklErrorCode('{"error":"invalid_token","code":401,"message":"Access token has expired"}'), 'invalid_token');
  assert.equal(simklErrorCode('<html>bad gateway</html>'), null);
  assert.equal(simklErrorCode(''), null);
});
