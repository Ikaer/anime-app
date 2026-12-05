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

async function render() {
  var s = await chrome.storage.local.get(['status', 'pendingKeys', 'recent', 'server']);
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

  var keys = s.pendingKeys || [];
  var pend = document.getElementById('pending');
  pend.innerHTML = '';
  if (keys.length) {
    pend.appendChild(el('div', { class: 'pending' }, [
      el('span', { text: keys.length === 1 ? '1 saison à confirmer' : keys.length + ' saisons à confirmer' }),
      el('button', { text: 'Ouvrir dans l’app', onclick: function () { chrome.runtime.sendMessage({ type: 'open-confirm' }); window.close(); } }),
    ]));
  }

  // A held line whose season is no longer waiting was confirmed in the app.
  var rec = document.getElementById('recent');
  rec.innerHTML = '';
  var counted = {};
  (s.recent || []).forEach(function (r) { if (r.outcome !== 'à confirmer') counted[r.at] = true; });
  (s.recent || [])
    .filter(function (r) { return r.outcome !== 'à confirmer' || !counted[r.at]; })
    .map(function (r) {
      if (r.outcome === 'à confirmer' && r.key && keys.indexOf(r.key) === -1) return Object.assign({}, r, { outcome: 'confirmé dans l’app' });
      return r;
    })
    .sort(function (a, b) { return Date.parse(b.at) - Date.parse(a.at); })
    .slice(0, 10)
    .forEach(function (r) { rec.appendChild(el('li', { text: r.label + ' — ' + r.outcome + ' (' + ago(r.at) + ')' })); });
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
chrome.runtime.sendMessage({ type: 'refresh-pending' }).then(render);
