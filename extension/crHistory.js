/*
 * Crunchyroll's watch history, read with the browser's own Crunchyroll session —
 * the same thing SIMKL's import does. Shared by the service worker (background
 * poll, no tab needed) and the content script (fallback from inside a
 * crunchyroll.com page, where the session cookie is first-party for certain).
 *
 * Flow, as the web app does it: the public web client id sits in the page's
 * inline __APP_CONFIG__; POST /auth/v1/token with grant_type=etp_rt_cookie
 * trades the session cookie for a short bearer token; the token's account_id
 * names the history. The token is never stored — one per poll.
 */
/* eslint-disable */
async function crFetchHistory(deviceId, pageSize) {
  const base = 'https://www.crunchyroll.com';
  const html = await (await fetch(base + '/fr', { credentials: 'include' })).text();
  const m = /"accountAuthClientId"\s*:\s*"([^"]+)"/.exec(html);
  if (!m) throw new Error('Crunchyroll: client id not found in the page');
  const tokenRes = await fetch(base + '/auth/v1/token', {
    method: 'POST',
    credentials: 'include',
    headers: { Authorization: 'Basic ' + btoa(m[1] + ':'), 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=etp_rt_cookie&device_id=' + encodeURIComponent(deviceId) + '&device_type=Chrome',
  });
  if (!tokenRes.ok) throw new Error('Crunchyroll: not signed in (token ' + tokenRes.status + ')');
  const token = await tokenRes.json();
  const headers = { Authorization: 'Bearer ' + token.access_token };
  let account = token.account_id;
  if (!account) account = (await (await fetch(base + '/accounts/v1/me', { headers })).json()).account_id;
  const res = await fetch(base + '/content/v2/' + account + '/watch-history?page_size=' + (pageSize || 50) + '&locale=fr-FR', { headers });
  if (!res.ok) throw new Error('Crunchyroll: history ' + res.status);
  const data = (await res.json()).data || [];
  // Lean rows: only what the app needs.
  return data.map(function (x) {
    const em = (x.panel && x.panel.episode_metadata) || {};
    return {
      datePlayed: x.date_played,
      fullyWatched: !!x.fully_watched,
      playhead: x.playhead || 0,
      durationMs: em.duration_ms || 0,
      type: x.panel && x.panel.type,
      seriesId: em.series_id,
      seriesTitle: em.series_title,
      seasonId: em.season_id,
      seasonTitle: em.season_title,
      episode: em.episode_number,
    };
  });
}
