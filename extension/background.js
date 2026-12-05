/* eslint-disable */
// Service worker: polls Crunchyroll's history every 15 minutes, takes ADN's from
// the content script, and posts finished episodes to anime-app. A season the
// owner has never confirmed is HELD BY THE APP (user/stream_pending.json) and
// confirmed on its /stream-mappings page; here there is only a Chrome
// notification and a badge pointing there. A checkpoint per site (the newest
// date already handled) keeps each viewing from being sent twice; it only
// moves once the app answered.
//
// ⚠️ A checkpoint alone LOSES episodes: it passes every row it read, finished or
// not, and Crunchyroll marks an episode watched later WITHOUT moving its date
// (live: The Vermilion Mask E9, polled unfinished, then fully_watched at the
// same 18:34:38 — never sent). So an unfinished row is remembered
// (`unfinished`) and sent the poll it turns finished, whatever its date. And an
// update re-reads the last RESCAN_HOURS: the app answers a viewing it already
// has with « déjà compté » and writes nothing, so a re-read can only recover.
importScripts('crHistory.js');

var DEFAULT_SERVER = 'http://Syno:12350';
var MIN_PLAYED = 0.85;
var EPISODE_TYPES = { crunchyroll: 'episode', adn: 'EPS' };
var CONFIRM_PATH = '/stream-mappings';
var UNFINISHED_DAYS = 7;
var RESCAN_HOURS = 48;

function get(keys) { return chrome.storage.local.get(keys); }
function set(obj) { return chrome.storage.local.set(obj); }
async function serverUrl() { return ((await get(['server'])).server || DEFAULT_SERVER).replace(/\/+$/, ''); }

async function init() {
  var s = await get(['deviceId', 'checkpoints', 'server', 'pending']);
  var patch = {};
  if (!s.deviceId) patch.deviceId = crypto.randomUUID();
  // First run: start from yesterday, not from the whole history (the app has it).
  if (!s.checkpoints) {
    var since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
    patch.checkpoints = { crunchyroll: since, adn: since };
  }
  if (!s.server) patch.server = DEFAULT_SERVER;
  await set(patch);
  chrome.alarms.create('cr-poll', { periodInMinutes: 15, delayInMinutes: 1 });
  // 0.1 held unconfirmed episodes HERE; hand them to the app, which holds them now.
  if (s.pending && Object.keys(s.pending).length) {
    var items = [];
    Object.keys(s.pending).forEach(function (k) { items = items.concat(s.pending[k].items || []); });
    try { await send(items); await chrome.storage.local.remove('pending'); } catch (e) { /* retried next start */ }
  }
}

async function setStatus(site, status) {
  var s = await get(['status']);
  var all = s.status || {};
  all[site] = Object.assign({ at: new Date().toISOString() }, status);
  await set({ status: all });
}

async function pollCrunchyroll() {
  var s = await get(['deviceId']);
  try {
    var session = await crSession(s.deviceId);
    var rows = await crHistory(session, 50);
    await ingest('crunchyroll', rows, session);
    await relabelRecent(rows);
  } catch (e) {
    await setStatus('crunchyroll', { error: String((e && e.message) || e) });
  }
}

async function post(path, body) {
  var res = await fetch((await serverUrl()) + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error('anime-app ' + path + ': HTTP ' + res.status);
  return res.json();
}

function finished(r) {
  if (r.fullyWatched) return true;
  return r.durationMs > 0 && r.playhead * 1000 >= MIN_PLAYED * r.durationMs;
}

/**
 * The first episode NUMBER of each Crunchyroll season in the batch, so the app
 * can propose the offset (E49 opening a season 3 → 48). Cached per season id
 * forever: a season's first episode does not move.
 */
async function attachFirstEpisodes(items, session) {
  if (!session) return;
  var s = await get(['firstEpisodes']);
  var cache = s.firstEpisodes || {};
  var changed = false;
  for (var i = 0; i < items.length; i++) {
    var it = items[i];
    if (it.site !== 'crunchyroll' || !it.season) continue;
    if (!(it.season in cache)) {
      try { cache[it.season] = await crSeasonFirstEpisode(session, it.season); } catch (e) { cache[it.season] = null; }
      changed = true;
    }
    if (cache[it.season]) it.seasonFirstEpisode = cache[it.season];
  }
  if (changed) await set({ firstEpisodes: cache });
}

/** One episode of one site season — what `unfinished` remembers. */
function rowKey(site, r) { return site + ':' + r.seriesId + ':' + (r.seasonId || '') + ':' + r.episode; }

async function ingest(site, rows, session) {
  var s = await get(['checkpoints', 'unfinished']);
  var cps = s.checkpoints || {};
  var cp = Date.parse(cps[site] || 0) || 0;
  var unfinished = s.unfinished || {};
  var isEpisode = function (r) { return r.type === EPISODE_TYPES[site] && r.seriesId && Number.isInteger(r.episode); };
  var fresh = rows.filter(function (r) { return r.datePlayed && Date.parse(r.datePlayed) > cp; });
  // Past the checkpoint, but skipped unfinished by an earlier poll.
  var retried = rows.filter(function (r) {
    return r.datePlayed && Date.parse(r.datePlayed) <= cp && isEpisode(r) && finished(r) && (rowKey(site, r) in unfinished);
  });
  var items = fresh.concat(retried)
    .filter(function (r) { return isEpisode(r) && finished(r); })
    .sort(function (a, b) { return Date.parse(a.datePlayed) - Date.parse(b.datePlayed); })
    .map(function (r) {
      return { site: site, seriesId: r.seriesId, season: r.seasonId, seriesTitle: r.seriesTitle, seasonTitle: r.seasonTitle,
        altTitle: r.altTitle, episode: r.episode, at: r.datePlayed };
    });
  var sentKeys = fresh.concat(retried).filter(function (r) { return isEpisode(r) && finished(r); })
    .map(function (r) { return rowKey(site, r); });
  if (items.length) {
    try {
      await attachFirstEpisodes(items, session);
      await send(items);
    } catch (e) {
      await setStatus(site, { error: String((e && e.message) || e) });
      return; // checkpoint stays: the next poll retries
    }
  }
  sentKeys.forEach(function (k) { delete unfinished[k]; });
  fresh.forEach(function (r) { if (isEpisode(r) && !finished(r)) unfinished[rowKey(site, r)] = r.datePlayed; });
  // An episode abandoned for a week is not coming back.
  var horizon = Date.now() - UNFINISHED_DAYS * 86400000;
  Object.keys(unfinished).forEach(function (k) { if (Date.parse(unfinished[k]) < horizon) delete unfinished[k]; });
  var newest = fresh.reduce(function (m, r) { return Math.max(m, Date.parse(r.datePlayed)); }, cp);
  cps[site] = new Date(newest).toISOString();
  await set({ checkpoints: cps, unfinished: unfinished });
  await setStatus(site, { ok: true, sent: items.length });
}

function siteLabel(it) {
  var series = it.seriesTitle || '', season = it.seasonTitle || '';
  if (!season || season === series) return series || it.seriesId;
  if (series && season.toLowerCase().indexOf(series.toLowerCase()) === -1) return series + ' — ' + season;
  return season;
}

async function send(items) {
  var out = await post('/api/anime/extension/scrobble', { items: items });
  var s = await get(['recent']);
  var recent = s.recent || [];
  out.results.forEach(function (r, i) {
    var it = items[i];
    if (r.pending) {
      recent.unshift({ at: it.at, key: r.key, label: siteLabel(it) + ' E' + it.episode, outcome: 'à confirmer', pending: true });
    } else if (r.ok) {
      var body = r.result || {};
      var outcome = r.status === 422 ? 'refusé : ' + body.error : body.duplicate ? 'déjà compté' : 'enregistré';
      var label = r.title ? r.title + ' — ép. ' + r.episode + ' (E' + it.episode + ' du site)' : siteLabel(it) + ' E' + it.episode;
      recent = recent.filter(function (x) { return !(x.pending && x.at === it.at); });
      recent.unshift({ at: it.at, key: r.key, label: label, outcome: outcome });
    } else {
      recent.unshift({ at: it.at, label: siteLabel(it) + ' E' + it.episode, outcome: 'erreur : ' + r.error });
    }
  });
  recent.sort(function (a, b) { return Date.parse(b.at) - Date.parse(a.at); });
  await set({ recent: recent.slice(0, 20) });
  await onPendingKeys(out.pendingKeys || []);
}

/**
 * Badge = seasons waiting in the app. A notification only for a season not
 * announced before, so a held season does not ring on every poll.
 */
async function onPendingKeys(keys) {
  var s = await get(['notified']);
  var notified = s.notified || [];
  var fresh = keys.filter(function (k) { return notified.indexOf(k) === -1; });
  await set({ pendingKeys: keys, notified: notified.filter(function (k) { return keys.indexOf(k) !== -1; }).concat(fresh) });
  chrome.action.setBadgeText({ text: keys.length ? String(keys.length) : '' });
  chrome.action.setBadgeBackgroundColor({ color: '#d97706' });
  if (fresh.length) {
    chrome.notifications.create('confirm-' + Date.now(), {
      type: 'basic',
      iconUrl: 'icon128.png',
      title: 'Anime Tracker — à confirmer',
      message: fresh.length === 1
        ? 'Une nouvelle saison attend ta confirmation dans l’app.'
        : fresh.length + ' nouvelles saisons attendent ta confirmation dans l’app.',
      priority: 1,
    });
  }
}

async function openConfirmPage() {
  chrome.tabs.create({ url: (await serverUrl()) + CONFIRM_PATH });
}

/**
 * Lines written before the labels named the series read « Season 1 E9 ». The
 * history still carries the same viewing (same date), so they are renamed from
 * it — only those whose label is a bare season, never one already naming a title.
 */
async function relabelRecent(rows) {
  var s = await get(['recent']);
  var recent = s.recent || [];
  var changed = false;
  recent.forEach(function (x) {
    if (!/^(season|saison)\s*\d+\s+E\d+$/i.test(x.label || '')) return;
    var row = rows.find(function (r) { return r.datePlayed === x.at; });
    if (!row) return;
    x.label = siteLabel({ seriesTitle: row.seriesTitle, seasonTitle: row.seasonTitle, seriesId: row.seriesId }) + ' E' + row.episode;
    changed = true;
  });
  if (changed) await set({ recent: recent });
}

/** Ask the app what is still waiting — after a confirmation on the page. */
async function refreshPendingKeys() {
  try {
    var res = await fetch((await serverUrl()) + '/api/anime/extension/mappings');
    var json = await res.json();
    await onPendingKeys((json.pending || []).map(function (p) { return p.key; }));
  } catch (e) { /* offline: keep the last count */ }
}

/** After an update, move every checkpoint back RESCAN_HOURS — see the header. */
async function rewindCheckpoints() {
  var s = await get(['checkpoints']);
  var cps = s.checkpoints || {};
  var back = Date.now() - RESCAN_HOURS * 3600 * 1000;
  Object.keys(cps).forEach(function (site) { cps[site] = new Date(Math.min(Date.parse(cps[site]) || back, back)).toISOString(); });
  await set({ checkpoints: cps });
}

chrome.runtime.onInstalled.addListener(function (details) {
  init()
    .then(function () { return details && details.reason === 'update' ? rewindCheckpoints() : null; })
    .then(pollCrunchyroll);
});
chrome.runtime.onStartup.addListener(function () { init().then(pollCrunchyroll); });
chrome.alarms.onAlarm.addListener(function (a) { if (a.name === 'cr-poll') pollCrunchyroll().then(refreshPendingKeys); });
chrome.notifications.onClicked.addListener(function (id) {
  if (id.indexOf('confirm-') === 0) { openConfirmPage(); chrome.notifications.clear(id); }
});

chrome.runtime.onMessage.addListener(function (msg, sender, reply) {
  (async function () {
    if (msg.type === 'cr-page-open') {
      var s = await get(['status', 'deviceId']);
      var st = (s.status || {}).crunchyroll;
      reply({ wantPagePoll: !st || !!st.error, deviceId: s.deviceId });
    } else if (msg.type === 'history-rows') {
      await ingest(msg.site, msg.rows, null);
      reply({ ok: true });
    } else if (msg.type === 'cr-error' || msg.type === 'adn-error') {
      await setStatus(msg.type === 'cr-error' ? 'crunchyroll' : 'adn', { error: msg.error });
      reply({ ok: true });
    } else if (msg.type === 'poll-now') {
      await pollCrunchyroll();
      await refreshPendingKeys();
      reply({ ok: true });
    } else if (msg.type === 'refresh-pending') {
      await refreshPendingKeys();
      reply({ ok: true });
    } else if (msg.type === 'open-confirm') {
      await openConfirmPage();
      reply({ ok: true });
    } else {
      reply({ error: 'unknown message' });
    }
  })();
  return true;
});
