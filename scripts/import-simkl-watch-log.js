/**
 * One-shot backfill of `user/watch_log.json` from a raw SIMKL dump — the
 * per-episode `watched_at` SIMKL had all along but the store never kept (it
 * kept ONE date per title). Rules live in `src/lib/domain/simklLogImport.ts`
 * (bursts dropped, season 1 only, over-count titles skipped whole) and are
 * pinned in tests/domain/simklLogImport.test.ts.
 *
 *   node scripts/import-simkl-watch-log.js <dataPath> <anime.json> [--dry-run]
 *
 * `anime.json` is `tv-show-app/scripts/simkl-dump.mjs`' raw
 * `/sync/all-items/anime?extended=full&episode_watched_at=yes&include_all_episodes=yes`.
 *
 * ⚠️ Writes durable user data. Never calls `scrobble()`: that would fan a
 * personal-state write out to MAL and AniList for every row. Rows are appended
 * through `appendWatchEvent`, so the 6 h duplicate rule holds against what
 * Plex / the extension / the app already logged, and a re-run adds nothing.
 * The previous file is copied to `user/watch_log.before-simkl-import.json`.
 *
 * Also reports what the import would CHANGE elsewhere, because the log is read
 * by the watch queue and the episode strip as a progress floor: any title whose
 * highest imported episode is above its effective progress is listed.
 */
const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const [dataPath, dumpPath] = args.filter(a => !a.startsWith('--'));
if (!dataPath || !fs.existsSync(dataPath) || !dumpPath || !fs.existsSync(dumpPath)) {
  console.error('Usage: node scripts/import-simkl-watch-log.js <dataPath> <anime.json> [--dry-run]');
  process.exit(1);
}
process.env.DATA_PATH = path.resolve(dataPath);

require('./lib/ts-loader.js');
const { getAnimeForDisplay, buildCrosswalkIndexes } = require('@/lib/store');
const { getEffectiveProgress, getEffectiveStatus, getPrimaryTitle } = require('@/lib/domain/animeUtils');
const { appendWatchEvent } = require('@/lib/domain/watchLog');
const { simklItemRows } = require('@/lib/domain/simklLogImport');

const LOG_FILE = path.join(process.env.DATA_PATH, 'user', 'watch_log.json');
const BACKUP_FILE = path.join(process.env.DATA_PATH, 'user', 'watch_log.before-simkl-import.json');

const items = JSON.parse(fs.readFileSync(dumpPath, 'utf8')).anime ?? [];
const rows = getAnimeForDisplay();
const byId = new Map(rows.map(r => [r.id, r]));
const { byMal, byAnilist, bySimkl } = buildCrosswalkIndexes();
const num = v => (v === undefined || v === null || v === '' ? undefined : Number(v));

const before = fs.existsSync(LOG_FILE) ? JSON.parse(fs.readFileSync(LOG_FILE, 'utf8')) : {};
let log = before;
const stats = { items: items.length, unresolved: [], overCount: [], titles: 0, added: 0, duplicate: 0, bursts: 0, placeholders: 0 };
const aboveProgress = [];
/** Every row offered, so the write can re-apply them onto a FRESH read. */
const imported = [];

for (const item of items) {
  const ids = item.show?.ids ?? {};
  const id = bySimkl.get(num(ids.simkl)) ?? byMal.get(num(ids.mal)) ?? byAnilist.get(num(ids.anilist));
  const record = id ? byId.get(id) : undefined;
  if (!record) { stats.unresolved.push(item.show?.title); continue; }
  const r = simklItemRows(item, record.catalog.numEpisodes || 0);
  stats.placeholders += r.placeholders;
  if (r.skip) { stats.overCount.push(`${item.show?.title} → ${id} (SIMKL ${r.maxEpisode} > ${record.catalog.numEpisodes})`); continue; }
  stats.bursts += r.bursts;
  if (!r.rows.length) continue;
  stats.titles++;
  for (const row of r.rows) {
    const event = { episode: row.episode, at: row.at, source: 'simkl' };
    imported.push([id, event]);
    const res = appendWatchEvent(log, id, event);
    if (res.added) { log = res.log; stats.added++; } else stats.duplicate++;
  }
  const maxImported = r.rows.reduce((m, x) => Math.max(m, x.episode), 0);
  const progress = getEffectiveProgress(record) ?? 0;
  if (maxImported > progress) {
    aboveProgress.push(`${getPrimaryTitle(record)} (${id}, ${getEffectiveStatus(record) ?? 'no status'}): log ep ${maxImported} > progress ${progress}`);
  }
}

const count = l => Object.values(l).reduce((s, list) => s + list.length, 0);
console.log(`SIMKL items: ${stats.items} · unresolved: ${stats.unresolved.length} · titles with rows: ${stats.titles}`);
console.log(`rows added: ${stats.added} · duplicates of existing rows: ${stats.duplicate} · burst rows dropped: ${stats.bursts} · 1970 placeholders: ${stats.placeholders}`);
console.log(`log: ${count(before)} rows on ${Object.keys(before).length} titles → ${count(log)} rows on ${Object.keys(log).length} titles`);
if (stats.unresolved.length) console.log(`\nunresolved:\n  ${stats.unresolved.join('\n  ')}`);
if (stats.overCount.length) console.log(`\nskipped whole (numbering mismatch):\n  ${stats.overCount.join('\n  ')}`);
console.log(`\nlog above effective progress (${aboveProgress.length}) — the queue and episode strip will read these as watched:`);
for (const line of aboveProgress) console.log(`  ${line}`);

if (dryRun) { console.log('\n--dry-run: nothing written.'); process.exit(0); }
if (log === before) { console.log('\nNothing new to write.'); process.exit(0); }
// ⚠️ Re-read right before writing: the app keeps scrobbling (Plex, the
// extension) while the store is assembled above, and writing the copy read at
// startup would silently drop any viewing logged in between.
let fresh = fs.existsSync(LOG_FILE) ? JSON.parse(fs.readFileSync(LOG_FILE, 'utf8')) : {};
if (fs.existsSync(LOG_FILE) && !fs.existsSync(BACKUP_FILE)) fs.copyFileSync(LOG_FILE, BACKUP_FILE);
for (const [id, event] of imported) fresh = appendWatchEvent(fresh, id, event).log;
fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
fs.writeFileSync(LOG_FILE, JSON.stringify(fresh, null, 2));
console.log(`fresh read: ${count(fresh)} rows on ${Object.keys(fresh).length} titles written`);
console.log(`\nWritten ${LOG_FILE}${fs.existsSync(BACKUP_FILE) ? ` (previous copy: ${path.basename(BACKUP_FILE)})` : ''}`);
