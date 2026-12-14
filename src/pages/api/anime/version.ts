import type { NextApiRequest, NextApiResponse } from 'next';

/**
 * Which build is RUNNING: the git commit baked into the image, and when this
 * process started.
 *
 * `scripts/wait-deploy.js` polls it to say when a push is live on the NUC. It is
 * the one honest answer to that question: Portainer shows the `deploy` branch's
 * own `Deploy <sha>` commit, never main's, and a stack that is inactive or failed
 * to pull keeps showing the new commit over an old container. Only the process
 * itself knows what it is.
 *
 * `APP_VERSION` comes from the `GIT_SHA` build arg (`.github/workflows/image.yml`
 * → `Dockerfile`); a local build has none, hence `null`. Store-free, like
 * `GET /api/anime/perf`, so polling it touches nothing.
 */
const startedAt = new Date(Date.now() - process.uptime() * 1000).toISOString();

export default function handler(_req: NextApiRequest, res: NextApiResponse) {
  res.setHeader('Cache-Control', 'no-store');
  res.status(200).json({ sha: process.env.APP_VERSION || null, startedAt });
}
