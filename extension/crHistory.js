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
 *
 * Titles are asked in ENGLISH (locale en-US): the app's catalog carries
 * romaji / English / Japanese names, never Crunchyroll's French ones.
 */
/* eslint-disable */
var CR_BASE = 'https://www.crunchyroll.com';
var CR_LOCALE = 'en-US';

async function crSession(deviceId) {
  var html = await (await fetch(CR_BASE + '/fr', { credentials: 'include' })).text();
  var m = /"accountAuthClientId"\s*:\s*"([^"]+)"/.exec(html);
  if (!m) throw new Error('Crunchyroll: client id not found in the page');
  var tokenRes = await fetch(CR_BASE + '/auth/v1/token', {
    method: 'POST',
    credentials: 'include',
    headers: { Authorization: 'Basic ' + btoa(m[1] + ':'), 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=etp_rt_cookie&device_id=' + encodeURIComponent(deviceId) + '&device_type=Chrome',
  });
  if (!tokenRes.ok) throw new Error('Crunchyroll: not signed in (token ' + tokenRes.status + ')');
  var token = await tokenRes.json();
  var headers = { Authorization: 'Bearer ' + token.access_token };
  var account = token.account_id;
  if (!account) account = (await (await fetch(CR_BASE + '/accounts/v1/me', { headers: headers })).json()).account_id;
  return { headers: headers, account: account };
}

async function crHistory(session, pageSize) {
  var res = await fetch(CR_BASE + '/content/v2/' + session.account + '/watch-history?page_size=' + (pageSize || 50) + '&locale=' + CR_LOCALE, { headers: session.headers });
  if (!res.ok) throw new Error('Crunchyroll: history ' + res.status);
  var data = (await res.json()).data || [];
  return data.map(function (x) {
    var em = (x.panel && x.panel.episode_metadata) || {};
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

/**
 * The first episode NUMBER of a Crunchyroll season — 49 for a season 3 whose
 * numbering runs on from 48 earlier episodes. Its "minus one" is the offset the
 * popup proposes. Null when the season lists nothing numbered.
 */
async function crSeasonFirstEpisode(session, seasonId) {
  var res = await fetch(CR_BASE + '/content/v2/cms/seasons/' + encodeURIComponent(seasonId) + '/episodes?locale=' + CR_LOCALE, { headers: session.headers });
  if (!res.ok) return null;
  var nums = ((await res.json()).data || [])
    .map(function (e) { return e.episode_number; })
    .filter(function (n) { return Number.isInteger(n) && n > 0; });
  return nums.length ? Math.min.apply(null, nums) : null;
}

// Page-side fallback (content script): history rows only.
async function crFetchHistory(deviceId, pageSize) {
  return crHistory(await crSession(deviceId), pageSize);
}
