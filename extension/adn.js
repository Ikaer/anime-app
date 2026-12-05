/* eslint-disable */
// ADN's viewing history, read from inside an ADN page: the session token lives
// in the page's localStorage, which only a page-side script can read (it is
// used for the one request and never stored). So the history is read whenever
// an ADN page is open — on load, then every 15 minutes while it stays open —
// and anything watched elsewhere (TV, phone) is caught up the next time.
(function () {
  function token() {
    var t = localStorage.getItem('token');
    if (!t) return null;
    try { var p = JSON.parse(t); if (p && typeof p === 'object') return p.accessToken || p.access_token || p.token || null; if (typeof p === 'string') return p; } catch (e) {}
    return t;
  }
  function poll() {
    var t = token();
    if (!t) { chrome.runtime.sendMessage({ type: 'adn-error', error: 'ADN: not signed in' }); return; }
    fetch('https://gw.api.animationdigitalnetwork.com/viewing/history?offset=0&limit=50', {
      headers: { Authorization: 'Bearer ' + t, 'X-Target-Distribution': localStorage.getItem('distribution') || 'fr' },
    })
      .then(function (r) { if (!r.ok) throw new Error('ADN: history ' + r.status); return r.json(); })
      .then(function (j) {
        var rows = (j.videos || []).map(function (v) {
          var u = v.user || {}, s = v.show || {};
          return {
            datePlayed: u.watchDate,
            fullyWatched: !!u.isFullyWatched,
            playhead: u.stoptime || 0,
            durationMs: (v.duration || 0) * 1000,
            type: v.type,
            seriesId: s.id != null ? String(s.id) : undefined,
            seriesTitle: s.title,
            altTitle: s.originalTitle,
            seasonId: v.season || undefined,
            seasonTitle: v.season ? s.title + ' ' + v.season : undefined,
            episode: parseInt(v.shortNumber, 10),
          };
        });
        chrome.runtime.sendMessage({ type: 'history-rows', site: 'adn', rows: rows });
      })
      .catch(function (e) { chrome.runtime.sendMessage({ type: 'adn-error', error: String(e && e.message || e) }); });
  }
  poll();
  setInterval(poll, 15 * 60 * 1000);
})();
