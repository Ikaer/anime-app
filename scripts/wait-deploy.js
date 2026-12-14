/**
 * Wait until a commit is RUNNING on the NUC: `npm run deploy:wait [commit]`
 * (default HEAD). Exits 0 once live, 1 when the image build failed or the commit
 * was never pushed, 2 on timeout — with what it last saw and the likely fix.
 *
 * The push → live chain has three stages, and the script follows each:
 *   1. GitHub's `image` workflow builds `ghcr.io/ikaer/anime-app:<sha>`, then
 *      force-pushes the `deploy` branch: main plus one `Deploy <sha>` commit
 *      pinning the compose to that image (read through `gh`).
 *   2. Portainer polls `deploy` every 2 min and redeploys.
 *   3. The new container answers `GET /api/anime/version` with its baked sha.
 *
 * ⚠️ Stage 3 is the only one that proves anything, so it is the one the exit
 * code rests on. Portainer's page shows the `deploy` commit (`Deploy <sha>`),
 * never main's sha — and it keeps showing the new commit over an OLD container
 * when the stack is inactive or a pull failed. Stages 1-2 are progress reports
 * and a diagnosis when stage 3 never comes.
 *
 * "Live" means the running build CONTAINS the commit, not equals it: the
 * workflow cancels a run when a newer push lands (`cancel-in-progress`), so an
 * older commit may only ever go live inside a newer one.
 *
 * Options: `--url http://nuc:12350` (or DEPLOY_URL), `--timeout 15` (minutes).
 */
const { execFileSync } = require('node:child_process');

const args = process.argv.slice(2);
function option(name, fallback) {
  const i = args.indexOf(name);
  if (i === -1) return fallback;
  const value = args[i + 1];
  args.splice(i, 2);
  return value;
}
const BASE_URL = option('--url', process.env.DEPLOY_URL || 'http://nuc:12350').replace(/\/$/, '');
const TIMEOUT_MIN = Number(option('--timeout', '15'));
const POLL_MS = 10_000;

const git = (...a) => execFileSync('git', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const gitOk = (...a) => { try { git(...a); return true; } catch { return false; } };

const short = s => (s ? s.slice(0, 7) : '?');
const start = Date.now();
const deadline = start + TIMEOUT_MIN * 60_000;
const elapsed = () => {
  const s = Math.round((Date.now() - start) / 1000);
  return `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}`;
};
const log = msg => console.log(`[deploy ${elapsed()}] ${msg}`);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const clock = iso => new Date(iso).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });

/** The latest `image` run for the commit; null = not started; undefined = gh unusable. */
function imageRun(sha) {
  try {
    const out = execFileSync(
      'gh',
      ['run', 'list', '--workflow', 'image.yml', '--commit', sha, '--limit', '1', '--json', 'status,conclusion,url'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    );
    return JSON.parse(out)[0] ?? null;
  } catch {
    return undefined;
  }
}

async function runningBuild() {
  try {
    const res = await fetch(`${BASE_URL}/api/anime/version`, { signal: AbortSignal.timeout(5000) });
    if (res.status === 404) return { state: 'no-endpoint' };
    if (!res.ok) return { state: 'down', detail: `HTTP ${res.status}` };
    const body = await res.json();
    return { state: 'up', sha: body.sha, startedAt: body.startedAt };
  } catch (err) {
    return { state: 'down', detail: err.cause?.code || err.name };
  }
}

/** Does the running build include `sha`? Refetches main once if it is unknown here. */
function contains(running, sha) {
  if (!running) return false;
  if (running === sha) return true;
  if (!gitOk('cat-file', '-e', `${running}^{commit}`)) gitOk('fetch', '-q', 'origin', 'main');
  return gitOk('merge-base', '--is-ancestor', sha, running);
}

function describe(b) {
  if (b.state === 'down') return `NUC injoignable (${b.detail}), normal pendant un redémarrage`;
  if (b.state === 'no-endpoint') return 'le NUC sert une version antérieure à /api/anime/version';
  if (!b.sha) return 'le NUC sert un build sans sha (construit hors GitHub ?)';
  return `le NUC sert encore ${short(b.sha)} (démarré à ${clock(b.startedAt)})`;
}

async function main() {
  const sha = git('rev-parse', '--verify', `${args[0] || 'HEAD'}^{commit}`);
  const subject = git('log', '-1', '--format=%s', sha);
  log(`commit ${short(sha)} « ${subject} » → ${BASE_URL}`);

  gitOk('fetch', '-q', 'origin', 'main', 'deploy');
  if (!gitOk('merge-base', '--is-ancestor', sha, 'origin/main')) {
    console.error(`${short(sha)} n'est pas sur origin/main : aucun workflow ne le déploiera. Pousse d'abord.`);
    process.exit(1);
  }

  // Stages 1-2 — the image build, then the deploy branch.
  let last = '';
  while (Date.now() < deadline) {
    const run = imageRun(sha);
    if (run === undefined) { log('gh indisponible : je passe directement au NUC'); break; }
    const status = run === null ? 'pending' : run.status === 'completed' ? run.conclusion : run.status;
    if (status !== last) {
      last = status;
      if (status === 'pending') log('en attente du démarrage du workflow image…');
      else if (status === 'success') { log('image construite, branche deploy déplacée'); break; }
      else if (status === 'cancelled') { log('run annulé par un push plus récent : j\'attends un build qui contient ce commit'); break; }
      else if (run.status === 'completed') {
        console.error(`Le workflow image a échoué (${status}) : ${run.url}`);
        process.exit(1);
      } else log(`workflow image : ${status} (≈2 min)`);
    }
    await sleep(POLL_MS);
  }

  if (gitOk('fetch', '-q', 'origin', 'deploy')) {
    log(`branche deploy : ${git('log', '-1', '--format=%h %s', 'origin/deploy')} — c'est le commit que Portainer affiche`);
  }

  // Stage 3 — what actually runs. Portainer polls every 2 min, then pulls and recreates.
  let build = { state: 'down', detail: 'pas encore interrogé' };
  last = '';
  while (Date.now() < deadline) {
    build = await runningBuild();
    if (build.state === 'up' && contains(build.sha, sha)) {
      const via = build.sha === sha ? '' : ` (dans ${short(build.sha)}, plus récent)`;
      log(`✓ déployé : ${short(sha)} tourne sur le NUC${via}, conteneur démarré à ${clock(build.startedAt)}`);
      process.exit(0);
    }
    const line = describe(build);
    if (line !== last) { last = line; log(`${line} — j'attends Portainer (sonde toutes les 2 min)`); }
    await sleep(POLL_MS);
  }

  console.error(`\nPas déployé après ${TIMEOUT_MIN} min : ${describe(build)}.`);
  if (build.state === 'up') {
    console.error('Portainer n\'a pas redéployé. Stack inactive ou pull en échec : Portainer → Stacks → ' +
      'anime-tracker, vérifier qu\'elle est active, puis « Pull and redeploy ».');
  }
  process.exit(2);
}

main().catch(err => { console.error(err); process.exit(1); });
