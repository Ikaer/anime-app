import { NextApiRequest, NextApiResponse } from 'next';
import { appendLog } from '@/lib/config/connectionLog';
import crypto from 'crypto';
import {
  getSimklAuthData,
  saveSimklAuthData,
  clearSimklAuthData,
  isSimklTokenValid,
  saveOAuthState,
  consumeOAuthState,
  exchangeSimklCode,
  fetchSimklUser,
  revokeSimklGrant,
} from '@/lib/providers/simkl/client';
import {
  SIMKL_ISSUER,
  buildSimklAuthorizeUrl,
  createPkcePair,
  hasSimklWriteScope,
} from '@/lib/providers/simkl/oauth';
import { getSimklClientId } from '@/lib/config/settings';
import { getSimklRedirectUri } from '@/lib/redirectUri';

/**
 * SIMKL OAuth 2.0 (AUTH V2): authorization code + PKCE S256, confidential
 * client. `login` answers the authorize URL, SIMKL calls back here with `code`
 * (or `error`), `logout` revokes the grant. Token store, refresh and the API
 * calls are in `@/lib/providers/simkl/client`; the pure protocol bits in
 * `@/lib/providers/simkl/oauth`.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  try {
    switch (req.method) {
      case 'GET':
        await handleGetAuth(req, res);
        break;
      case 'POST':
        await handlePostAuth(req, res);
        break;
      default:
        res.setHeader('Allow', ['GET', 'POST']);
        res.status(405).json({ error: `Method ${req.method} Not Allowed` });
    }
  } catch (error) {
    console.error('Simkl auth error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
}

function queryString(value: string | string[] | undefined): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

async function handleGetAuth(req: NextApiRequest, res: NextApiResponse) {
  const code = queryString(req.query.code);
  const state = queryString(req.query.state);
  const error = queryString(req.query.error);
  const action = queryString(req.query.action);

  if (state && error) {
    // The owner refused on SIMKL's consent page (`access_denied`), or SIMKL
    // refused the request itself. Either way a browser landing here, not an API call.
    consumeOAuthState(state);
    appendLog('simkl-auth', 'error', `SIMKL authorization refused: ${error}`, {
      description: queryString(req.query.error_description),
    });
    res.redirect('/?simkl_auth=error');
    return;
  }

  if (code && state) {
    await handleOAuthCallback(req, res, code, state);
    return;
  }

  switch (action) {
    case 'login':
      await initiateOAuthFlow(req, res);
      break;
    case 'logout':
      await logout(res);
      break;
    case 'status':
    default:
      await getAuthStatus(res);
  }
}

async function handlePostAuth(req: NextApiRequest, res: NextApiResponse) {
  const { action } = req.body ?? {};
  if (action === 'logout') {
    await logout(res);
    return;
  }
  res.status(400).json({ error: 'Invalid action' });
}

async function getAuthStatus(res: NextApiResponse) {
  const { user, token } = getSimklAuthData();

  if (!user || !token || !isSimklTokenValid(token)) {
    res.json({ isAuthenticated: false, user: null });
    return;
  }

  res.json({ isAuthenticated: true, user });
}

async function initiateOAuthFlow(req: NextApiRequest, res: NextApiResponse) {
  const clientId = getSimklClientId();
  if (!clientId) {
    res.status(500).json({ error: 'Simkl client ID not configured' });
    return;
  }

  const state = crypto.randomUUID();
  const { verifier, challenge } = createPkcePair();
  saveOAuthState(state, verifier);

  const authUrl = buildSimklAuthorizeUrl({
    clientId,
    redirectUri: getSimklRedirectUri(req),
    state,
    codeChallenge: challenge,
  });
  appendLog('simkl-auth', 'info', 'SIMKL login initiated');

  res.json({ authUrl });
}

async function handleOAuthCallback(req: NextApiRequest, res: NextApiResponse, code: string, state: string) {
  const verifier = consumeOAuthState(state);
  if (!verifier) {
    appendLog('simkl-auth', 'error', 'SIMKL OAuth callback failed: invalid or expired state');
    res.status(400).json({ error: 'Invalid or expired state parameter' });
    return;
  }
  // RFC 9207: SIMKL names itself on the callback. A different issuer means the
  // code came from somewhere else; spending it against SIMKL would be wrong.
  const iss = queryString(req.query.iss);
  if (iss && iss !== SIMKL_ISSUER) {
    appendLog('simkl-auth', 'error', `SIMKL OAuth callback failed: unexpected issuer ${iss}`);
    res.redirect('/?simkl_auth=error');
    return;
  }

  try {
    const previous = getSimklAuthData().token;
    const token = await exchangeSimklCode(code, getSimklRedirectUri(req), verifier);
    const user = (await fetchSimklUser(token)) ?? {};
    saveSimklAuthData(user, token);

    // Each authorization is a new, independent grant: re-connecting does not
    // retire the old one, so revoke it rather than leave it live on SIMKL.
    if (previous?.refresh_token && previous.refresh_token !== token.refresh_token) {
      await revokeSimklGrant(previous);
    }

    appendLog('simkl-auth', 'success', `SIMKL OAuth callback succeeded for user ${user.user?.name ?? 'unknown'}`, {
      user: user.user?.name,
      scope: token.scope,
    });
    if (!hasSimklWriteScope(token)) {
      appendLog('simkl-auth', 'error', `SIMKL granted "${token.scope ?? ''}" without media:write — ratings and list pushes will be refused`);
    }

    res.redirect('/?simkl_auth=success');
  } catch (error) {
    console.error('Simkl OAuth callback error:', error);
    appendLog('simkl-auth', 'error', 'SIMKL OAuth callback failed', {
      error: error instanceof Error ? error.message : 'Unknown error',
    });
    res.redirect('/?simkl_auth=error');
  }
}

async function logout(res: NextApiResponse) {
  const { token } = getSimklAuthData();
  clearSimklAuthData();
  // Best effort, after the local clear: a SIMKL outage must not keep the account linked.
  if (token) await revokeSimklGrant(token);
  appendLog('simkl-auth', 'info', 'SIMKL account disconnected');
  res.json({ success: true });
}
