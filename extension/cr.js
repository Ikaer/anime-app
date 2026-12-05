/* eslint-disable */
// Fallback poll from inside a crunchyroll.com page: if the service worker's own
// request is refused the session (cookie rules), the page's is first-party.
chrome.runtime.sendMessage({ type: 'cr-page-open' }, function (reply) {
  if (!reply || !reply.wantPagePoll) return;
  crFetchHistory(reply.deviceId, 50)
    .then(function (rows) { chrome.runtime.sendMessage({ type: 'history-rows', site: 'crunchyroll', rows: rows }); })
    .catch(function (e) { chrome.runtime.sendMessage({ type: 'cr-error', error: String(e && e.message || e) }); });
});
