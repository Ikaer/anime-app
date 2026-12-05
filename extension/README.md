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
- The first time a (site, series, season) shows up, the popup asks which title
  it is (watching first), with an episode offset for a site whose numbering
  runs on across cours. Episodes held meanwhile are replayed after the
  confirmation. Mappings live in anime-app's `user/stream_mappings.json`.
- First run starts from the last 24 hours, not the whole history.

Install: `chrome://extensions` → Developer mode → **Load unpacked** → this
folder. The server (default `http://Syno:12350`) is set in the popup.
Server side: `POST /api/anime/extension/scrobble`, `GET/POST/DELETE
/api/anime/extension/mappings`.
