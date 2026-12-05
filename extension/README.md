# Anime Tracker — scrobbler (Chrome extension)

Reports the episodes watched on **Crunchyroll** and **ADN** to anime-app, the
way SIMKL's import does: by reading each site's own watch HISTORY with the
browser's session, so a viewing on the TV or the phone counts too.

- **Crunchyroll**: the service worker reads the history every 15 minutes, no
  tab needed (fallback: from any crunchyroll.com page you open, if the
  background request is refused the session).
- **ADN**: the session token lives in the page, so the history is read whenever
  an ADN page is open (on load, then every 15 minutes) — anything watched
  elsewhere is caught up on the next visit.
- An episode counts when the site flags it fully watched, or past 85%.
- The first time a (site, series, season) shows up, anime-app holds its episodes
  and the extension fires a Chrome notification (badge too) that opens the app's
  **/stream-mappings** page, where the owner picks the title — watching first —
  and an offset when the site's numbering runs on across cours (proposed from
  Crunchyroll's own first episode of the season). Confirming replays the held
  episodes. A wrong confirmation is fixed there too (« Modifier »); only later
  episodes follow the correction.
- First run starts from the last 24 hours, not the whole history.

Install: `chrome://extensions` → Developer mode → **Load unpacked** → this
folder. The server (default `http://Syno:12350`) is set in the popup.
Server side: `POST /api/anime/extension/scrobble`, `GET/POST/DELETE
/api/anime/extension/mappings`.
