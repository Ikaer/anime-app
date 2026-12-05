/* eslint-disable */
// Service worker: polls Crunchyroll's history every 15 minutes, takes ADN's from
// the content script, and posts finished episodes to anime-app. An item whose
// (site, series, season) the owner has never confirmed is HELD here, shown in
// the popup, and replayed once the owner picks the title — nothing is lost
// while waiting. A checkpoint per site (the newest date already handled) keeps
// each viewing from being sent twice; it only moves once the app answered.
importScripts('crHistory.js');

var DEFAULT_SERVER = 'http://Syno:12350';
var MIN_PLAYED = 0.85;
var EPISODE_TYPES = { crunchyroll: 'episode', adn: 'EPS' };

function get(keys) { return chrome.storage.local.get(keys); }
function set(obj) { return chrome.storage.local.set(obj); }

async function init() {
  var s = await get(['deviceId', 'checkpoints', 'server']);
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
    await refreshPending('crunchyroll', rows, session);
    await relabelRecent(rows);
  } catch (e) {
    await setStatus('crunchyroll', { error: String((e && e.message) || e) });
  }
}

async function post(path, body) {
  var s = await get(['server']);
  var res = await fetch((s.server || DEFAULT_SERVER).replace(/\/+$/, '') + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error('anime-app ' + path + ': HTTP ' + res.status);
  return res.json();
}

function finished(r) {
  if (r.fullyWatched) return true;
  return r.durationMs > 0 && r.playhead * 1000 >= MIN_PLAYED * r.durationMs;
}

async function ingest(site, rows, session) {
  var s = await get(['checkpoints']);
  var cps = s.checkpoints || {};
  var cp = Date.parse(cps[site] || 0) || 0;
  var fresh = rows.filter(function (r) { return r.datePlayed && Date.parse(r.datePlayed) > cp; });
  var items = fresh
    .filter(function (r) { return r.type === EPISODE_TYPES[site] && r.seriesId && Number.isInteger(r.episode) && finished(r); })
    .sort(function (a, b) { return Date.parse(a.datePlayed) - Date.parse(b.datePlayed); })
    .map(function (r) {
      return { site: site, seriesId: r.seriesId, season: r.seasonId, seriesTitle: r.seriesTitle, seasonTitle: r.seasonTitle,
        altTitle: r.altTitle, episode: r.episode, at: r.datePlayed };
    });
  if (items.length) {
    try {
      await send(items, session);
    } catch (e) {
      await setStatus(site, { error: String((e && e.message) || e) });
      return; // checkpoint stays: the next poll retries
    }
  }
  var newest = fresh.reduce(function (m, r) { return Math.max(m, Date.parse(r.datePlayed)); }, cp);
  cps[site] = new Date(newest).toISOString();
  await set({ checkpoints: cps });
  await setStatus(site, { ok: true, sent: items.length });
}

async function send(items, session, opts) {
  opts = opts || {};
  var out = await post('/api/anime/extension/scrobble', { items: items });
  var s = await get(['pending', 'recent']);
  var pending = s.pending || {};
  var recent = s.recent || [];
  var newSeasons = [];
  out.results.forEach(function (r, i) {
    var it = items[i];
    // The app's own title once mapped; the site's « Série — Saison » until then.
    var label = r.title ? r.title + ' — ép. ' + r.episode + ' (E' + it.episode + ' du site)' : siteLabel(it) + ' E' + it.episode;
    if (r.needsMapping) {
      var p = pending[r.key] || { key: r.key, site: it.site, seriesTitle: it.seriesTitle, seasonTitle: it.seasonTitle, items: [] };
      p.candidates = r.candidates;
      p.seriesTitle = it.seriesTitle || p.seriesTitle;
      p.seasonTitle = it.seasonTitle || p.seasonTitle;
      if (p.firstEpisode === undefined && opts.firstEpisodes && r.key in opts.firstEpisodes) p.firstEpisode = opts.firstEpisodes[r.key];
      if (it.site === 'crunchyroll' && session && it.season && p.firstEpisode === undefined) newSeasons.push(p);
      if (!p.items.some(function (x) { return x.episode === it.episode && x.at === it.at; })) p.items.push(it);
      pending[r.key] = p;
      if (!opts.refresh) recent.unshift({ at: it.at, label: label, outcome: 'à confirmer', pending: true });
    } else if (r.ok) {
      var body = r.result || {};
      var outcome = r.status === 422 ? 'refusé : ' + body.error : body.duplicate ? 'déjà compté' : 'enregistré';
      // The episode is no longer waiting: drop the « à confirmer » line it left
      // while it was held (same viewing = same history date), or the list shows
      // a pending entry for something already counted.
      recent = recent.filter(function (x) { return !(x.pending && x.at === it.at) && !(x.outcome === 'à confirmer' && x.at === it.at); });
      recent.unshift({ at: it.at, label: label, outcome: outcome });
    } else {
      recent.unshift({ at: it.at, label: label, outcome: 'erreur : ' + r.error });
    }
  });
  for (var k = 0; k < newSeasons.length; k++) {
    try { newSeasons[k].firstEpisode = await crSeasonFirstEpisode(session, newSeasons[k].items[0].season); }
    catch (e) { newSeasons[k].firstEpisode = null; }
  }
  // Newest VIEWING first, not newest report: a batch arrives oldest-first, and a
  // replayed held item is older than what was reported since.
  recent.sort(function (a, b) { return Date.parse(b.at) - Date.parse(a.at); });
  await set({ pending: pending, recent: recent.slice(0, 20) });
  await badge();
}

/**
 * Re-ask the app about every held item of this site, with the titles the
 * history carries NOW: candidates computed from an older payload (French
 * titles, a mapping confirmed elsewhere since) would otherwise stay stale until
 * the owner dismissed them. A held item whose season got mapped meanwhile is
 * simply scrobbled by the same call. Read-only on the app's side otherwise.
 */
async function refreshPending(site, rows, session) {
  var s = await get(['pending']);
  var pending = s.pending || {};
  var held = [];
  var firstEpisodes = {};
  Object.keys(pending).forEach(function (key) {
    var p = pending[key];
    if (p.site !== site) return;
    p.items.forEach(function (it) {
      var row = rows.find(function (r) { return r.seasonId === it.season && r.seriesId === it.seriesId; });
      if (row) { it.seriesTitle = row.seriesTitle; it.seasonTitle = row.seasonTitle; }
      held.push(it);
    });
    if (p.firstEpisode !== undefined) firstEpisodes[key] = p.firstEpisode;
    delete pending[key];
  });
  if (!held.length) return;
  await set({ pending: pending });
  await send(held, session, { refresh: true, firstEpisodes: firstEpisodes });
}

function siteLabel(it) {
  var series = it.seriesTitle || '', season = it.seasonTitle || '';
  if (!season || season === series) return series || it.seriesId;
  if (series && season.toLowerCase().indexOf(series.toLowerCase()) === -1) return series + ' — ' + season;
  return season;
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

async function badge() {
  var s = await get(['pending']);
  var n = Object.keys(s.pending || {}).length;
  chrome.action.setBadgeText({ text: n ? String(n) : '' });
  chrome.action.setBadgeBackgroundColor({ color: '#d97706' });
}

async function confirm(msg) {
  await post('/api/anime/extension/mappings', {
    key: msg.key, canonicalId: msg.canonicalId, offset: msg.offset, seriesTitle: msg.seriesTitle, seasonTitle: msg.seasonTitle,
  });
  var s = await get(['pending']);
  var p = (s.pending || {})[msg.key];
  var pending = s.pending || {};
  delete pending[msg.key];
  await set({ pending: pending });
  if (p && p.items.length) await send(p.items);
  await badge();
}

chrome.runtime.onInstalled.addListener(function () { init().then(pollCrunchyroll); });
chrome.runtime.onStartup.addListener(function () { init().then(pollCrunchyroll); });
chrome.alarms.onAlarm.addListener(function (a) { if (a.name === 'cr-poll') pollCrunchyroll(); });

chrome.runtime.onMessage.addListener(function (msg, sender, reply) {
  (async function () {
    if (msg.type === 'cr-page-open') {
      var s = await get(['status', 'deviceId']);
      var st = (s.status || {}).crunchyroll;
      reply({ wantPagePoll: !st || !!st.error, deviceId: s.deviceId });
    } else if (msg.type === 'history-rows') {
      await ingest(msg.site, msg.rows);
      reply({ ok: true });
    } else if (msg.type === 'cr-error' || msg.type === 'adn-error') {
      await setStatus(msg.type === 'cr-error' ? 'crunchyroll' : 'adn', { error: msg.error });
      reply({ ok: true });
    } else if (msg.type === 'poll-now') {
      await pollCrunchyroll();
      reply({ ok: true });
    } else if (msg.type === 'confirm') {
      try { await confirm(msg); reply({ ok: true }); } catch (e) { reply({ error: String((e && e.message) || e) }); }
    } else if (msg.type === 'dismiss') {
      var d = await get(['pending']);
      var pend = d.pending || {};
      delete pend[msg.key];
      await set({ pending: pend });
      await badge();
      reply({ ok: true });
    } else {
      reply({ error: 'unknown message' });
    }
  })();
  return true;
});
