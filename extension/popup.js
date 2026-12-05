/* eslint-disable */
function el(tag, attrs, children) {
  var e = document.createElement(tag);
  Object.keys(attrs || {}).forEach(function (k) { if (k === 'text') e.textContent = attrs[k]; else if (k.startsWith('on')) e.addEventListener(k.slice(2), attrs[k]); else e.setAttribute(k, attrs[k]); });
  (children || []).forEach(function (c) { if (c) e.appendChild(c); });
  return e;
}
function ago(iso) {
  if (!iso) return '';
  var m = Math.round((Date.now() - Date.parse(iso)) / 60000);
  return m < 1 ? "à l'instant" : m < 60 ? 'il y a ' + m + ' min' : 'il y a ' + Math.round(m / 60) + ' h';
}
var STATUS_FR = { watching: 'en cours', completed: 'terminé', on_hold: 'en pause', dropped: 'abandonné', plan_to_watch: 'prévu' };

// The site's own first episode of the season wins (Crunchyroll: E49 opening a
// season 3 → 48). Without it, a held episode past the title's whole run says
// the numbering runs on, but not from where — 0 is the honest default then.
function suggestOffset(p, cand, minEp) {
  if (Number.isInteger(p.firstEpisode) && p.firstEpisode > 1) return p.firstEpisode - 1;
  return 0;
}
function heading(p) {
  var series = p.seriesTitle || '', season = p.seasonTitle || '';
  if (!season || season === series) return series || p.key;
  if (series && season.toLowerCase().indexOf(series.toLowerCase()) === -1) return series + ' — ' + season;
  return season;
}

async function server() { return ((await chrome.storage.local.get(['server'])).server || 'http://Syno:12350').replace(/\/+$/, ''); }

function renderPending(p) {
  var minEp = Math.min.apply(null, p.items.map(function (i) { return i.episode; }));
  var chosen = null;
  var offset = el('input', { type: 'number', min: '0', value: '0', style: 'width:56px' });
  var preview = el('span', { class: 'muted' });
  function upd() { var o = parseInt(offset.value, 10) || 0; preview.textContent = 'E' + minEp + ' du site = ép. ' + (minEp - o) + (chosen ? ' de « ' + chosen.title + ' »' : ''); }
  offset.addEventListener('input', upd);
  var list = el('div');
  function addCands(cands) {
    list.innerHTML = '';
    cands.forEach(function (c, i) {
      var radio = el('input', { type: 'radio', name: p.key });
      var pick = function () { radio.checked = true; chosen = c; offset.value = suggestOffset(p, c, minEp); upd(); };
      list.appendChild(el('label', { class: 'cand', onclick: pick }, [
        radio,
        c.poster ? el('img', { src: c.poster }) : null,
        el('span', { text: c.title + (c.year ? ' (' + c.year + ')' : '') + ' · ' + (c.mediaType || '?') + (c.numEpisodes ? ' · ' + c.numEpisodes + ' ép.' : '') + (c.status ? ' · ' + (STATUS_FR[c.status] || c.status) : '') }),
      ]));
      if (i === 0) pick();
    });
    if (!cands.length) list.appendChild(el('div', { class: 'muted', text: 'Aucun titre trouvé — cherche ci-dessous.' }));
  }
  addCands(p.candidates || []);
  var q = el('input', { placeholder: 'Chercher un autre titre…', style: 'flex:1' });
  q.addEventListener('keydown', async function (ev) {
    if (ev.key !== 'Enter') return;
    var r = await fetch((await server()) + '/api/anime/search?q=' + encodeURIComponent(q.value));
    var j = await r.json();
    addCands((j.animes || []).slice(0, 8).map(function (a) { return { id: a.id, title: a.title, year: a.year, mediaType: a.mediaType, poster: a.poster }; }));
  });
  var msg = el('div', { class: 'err' });
  var box = el('div', { class: 'pending' }, [
    el('div', {}, [el('b', { text: heading(p) }), el('span', { class: 'muted', text: ' · ' + p.site + ' · ' + p.items.length + ' épisode(s) en attente' + (Number.isInteger(p.firstEpisode) ? ' · la saison commence à E' + p.firstEpisode : '') })]),
    list,
    el('div', { class: 'row' }, [q]),
    el('div', { class: 'row', style: 'margin-top:6px' }, [el('span', { text: 'Décalage' }), offset, preview]),
    el('div', { class: 'row', style: 'margin-top:6px' }, [
      el('button', { text: 'Confirmer', onclick: async function () {
        if (!chosen) return;
        var r = await chrome.runtime.sendMessage({ type: 'confirm', key: p.key, canonicalId: chosen.id, offset: parseInt(offset.value, 10) || 0, seriesTitle: p.seriesTitle, seasonTitle: p.seasonTitle });
        if (r && r.error) msg.textContent = r.error; else render();
      } }),
      el('button', { class: 'secondary', text: 'Ignorer', onclick: async function () { await chrome.runtime.sendMessage({ type: 'dismiss', key: p.key }); render(); } }),
    ]),
    msg,
  ]);
  upd();
  return box;
}

async function render() {
  var s = await chrome.storage.local.get(['status', 'pending', 'recent', 'server']);
  var st = document.getElementById('status');
  st.innerHTML = '';
  ['crunchyroll', 'adn'].forEach(function (site) {
    var x = (s.status || {})[site];
    var name = site === 'adn' ? 'ADN' : 'Crunchyroll';
    st.appendChild(el('div', {}, [
      el('b', { text: name + ' : ' }),
      !x ? el('span', { class: 'muted', text: site === 'adn' ? 'lu à la prochaine visite sur ADN' : 'pas encore lu' })
        : x.error ? el('span', { class: 'err', text: x.error + ' (' + ago(x.at) + ')' })
        : el('span', { class: 'ok', text: 'lu ' + ago(x.at) + (x.sent ? ' · ' + x.sent + ' envoyé(s)' : '') }),
    ]));
  });
  var pend = document.getElementById('pending');
  pend.innerHTML = '';
  var ps = Object.values(s.pending || {});
  if (ps.length) {
    pend.appendChild(el('h2', { text: 'À confirmer' }));
    ps.forEach(function (p) { pend.appendChild(renderPending(p)); });
  }
  var rec = document.getElementById('recent');
  rec.innerHTML = '';
  // A held line whose viewing has since been counted is history, not a pending
  // item (lines written before the background dropped them itself).
  var counted = {};
  (s.recent || []).forEach(function (r) { if (r.outcome !== 'à confirmer') counted[r.at] = true; });
  (s.recent || []).filter(function (r) { return r.outcome !== 'à confirmer' || !counted[r.at]; }).slice().sort(function (a, b) { return Date.parse(b.at) - Date.parse(a.at); }).slice(0, 10).forEach(function (r) {
    rec.appendChild(el('li', { text: r.label + ' — ' + r.outcome + ' (' + ago(r.at) + ')' }));
  });
  if (!(s.recent || []).length) rec.appendChild(el('li', { class: 'muted', text: 'rien pour l’instant' }));
  document.getElementById('server').value = s.server || 'http://Syno:12350';
}

document.getElementById('poll').addEventListener('click', async function () {
  this.disabled = true; await chrome.runtime.sendMessage({ type: 'poll-now' }); this.disabled = false; render();
});
document.getElementById('save').addEventListener('click', async function () {
  await chrome.storage.local.set({ server: document.getElementById('server').value.trim() }); render();
});
render();
