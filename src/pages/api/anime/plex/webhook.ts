import type { NextApiRequest, NextApiResponse } from 'next';
import { appendLog } from '@/lib/config/connectionLog';
import { getPlexAnimeLibraries, getPlexMovieLibraries } from '@/lib/config/settings';
import { plexLibraryRole } from '@/lib/domain/plexLibrary';
import { scrobble } from '@/lib/user/scrobble';
import { getLibraryOrdering, getShowEpisodes, getShowIds, isPlexConfigured, parsePlexGuids } from '@/lib/providers/plex/client';
import { resolveEpisodeToCanonical, resolveMovieToCanonical, type CanonicalResolution } from '@/lib/providers/plex/resolve';
import { lookupTmdbFilms } from '@/lib/providers/tmdb/filmIds';
import { schemeForOrdering } from '@/lib/domain/animeMapping';

/**
 * POST /api/anime/plex/webhook — Plex's webhook (Settings → Webhooks on the Plex
 * server, Plex Pass). Plex POSTs `multipart/form-data` with the event JSON in a
 * `payload` field, followed by a binary thumbnail part on some events — hence
 * `bodyParser: false` and the small parser below.
 *
 * Only `media.scrobble` counts (Plex sends it at ~90% of the runtime, or when
 * the playhead is dragged past it), only for an episode or a film, and only from
 * a library whose TITLE is in `plexAnimeLibraries` (default `Anime`) — or a FILM
 * from a `plexMovieLibraries` one (default `Movies`) that resolves to an anime:
 * the owner's anime films sit in the general film library, which tv-show-app
 * also reads (its own webhook logs the viewing; the score/status of an anime
 * film is owned here). Routing is `domain/plexLibrary.ts`. `TV Shows` belongs
 * to tv-show-app and is ignored here.
 *
 * Resolution: the payload's `Guid` array is the EPISODE's, so the show's
 * tvdb/tmdb ids are asked of the Plex server (`plex/client.ts`), the library's
 * episode ordering picks which database the season number is in, the show's file
 * list is the evidence for the doubtful cases, and `plex/resolve.ts` turns
 * (show, season, episode) into one title and its own episode number.
 * Resolve-only against the registry — a title not in the local catalog is
 * logged, never minted.
 *
 * ⚠️ **Every outcome that is not a success lands in the `scrobble` log channel**:
 * Plex ignores the response, so an unresolved show answered with a 4xx and
 * logged nowhere would be a viewing lost without a trace.
 *
 * The one exception is a film of a GENERAL film library that is not an anime:
 * ignored unlogged, being the normal case. ⚠️ But a Japanese animated film that
 * does not resolve IS logged (TMDB says which it is) — Patlabor was lost exactly
 * there, with nothing anywhere to say so.
 *
 * Unauthenticated like every route here, on the same LAN boundary. Plex sends
 * plays of every account on the server; a shared server would want an
 * `Account.id` filter.
 */
export const config = { api: { bodyParser: false } };

const FUTURE_TOLERANCE_MS = 5 * 60 * 1000;

interface PlexPayload {
  event?: string;
  Account?: { id?: number; title?: string };
  Metadata?: {
    type?: string;
    title?: string;
    grandparentTitle?: string;
    grandparentRatingKey?: string;
    librarySectionTitle?: string;
    librarySectionID?: number | string;
    parentIndex?: number;
    index?: number;
    lastViewedAt?: number;
    Guid?: { id?: string }[];
  };
}

async function readBody(req: NextApiRequest): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  return Buffer.concat(chunks);
}

/** The `payload` part of a multipart body (or the body itself when it is JSON). */
export function extractPayload(body: Buffer, contentType: string | undefined): string | null {
  const m = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType ?? '');
  if (!m) {
    const text = body.toString('utf8').trim();
    return text.startsWith('{') ? text : null;
  }
  const boundary = Buffer.from(`--${m[1] ?? m[2]}`);
  let pos = body.indexOf(boundary);
  while (pos !== -1) {
    const start = pos + boundary.length;
    const next = body.indexOf(boundary, start);
    if (next === -1) break;
    const part = body.subarray(start, next);
    const headerEnd = part.indexOf('\r\n\r\n');
    if (headerEnd !== -1) {
      const headers = part.subarray(0, headerEnd).toString('utf8');
      if (/name="payload"/i.test(headers)) {
        return part.subarray(headerEnd + 4).toString('utf8').replace(/\r\n$/, '');
      }
    }
    pos = next;
  }
  return null;
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', ['POST']);
    return res.status(405).json({ error: `Method ${req.method} not allowed` });
  }

  let payload: PlexPayload;
  try {
    const raw = extractPayload(await readBody(req), req.headers['content-type']);
    if (!raw) return res.status(400).json({ error: 'No payload part' });
    payload = JSON.parse(raw) as PlexPayload;
  } catch {
    return res.status(400).json({ error: 'Unreadable payload' });
  }

  const meta = payload.Metadata ?? {};
  if (payload.event !== 'media.scrobble') return res.status(200).json({ ignored: 'event' });
  if (meta.type !== 'episode' && meta.type !== 'movie') return res.status(200).json({ ignored: 'type' });
  const role = plexLibraryRole(meta.librarySectionTitle, meta.type, getPlexAnimeLibraries(), getPlexMovieLibraries());
  if (!role) return res.status(200).json({ ignored: 'library' });

  const label = meta.type === 'episode'
    ? `${meta.grandparentTitle ?? '?'} S${meta.parentIndex ?? '?'}E${meta.index ?? '?'}`
    : meta.title ?? '?';
  const fail = (reason: string, detail: Record<string, unknown> = {}) => {
    console.warn(`[plex-webhook] ${label}: ${reason}`);
    appendLog('scrobble', 'error', `Plex — ${label}: ${reason}`, { label, ...detail });
    return res.status(422).json({ error: reason });
  };

  if (!isPlexConfigured()) return fail('Plex URL / token not configured in /settings');

  try {
    let found: CanonicalResolution;
    let detail: Record<string, unknown> = {};

    if (meta.type === 'episode') {
      const { grandparentRatingKey: showKey, parentIndex: season, index: episode } = meta;
      if (!showKey || season === undefined || episode === undefined || !Number.isInteger(season) || !Number.isInteger(episode)) {
        return fail('episode without a show key, season or episode number');
      }
      const ids = await getShowIds(showKey);
      const ordering = ids.showOrdering
        ?? (meta.librarySectionID !== undefined ? await getLibraryOrdering(String(meta.librarySectionID)) : undefined);
      const scheme = schemeForOrdering(ordering);
      detail = { tvdb: ids.tvdb, tmdb: ids.tmdb, ordering, scheme };
      if (!ids.tvdb && !ids.tmdb) return fail('Plex has no tvdb/tmdb id for this show (unmatched?)', detail);
      // Without the file list the season rule still answers; only the rules that need evidence refuse.
      const library = await getShowEpisodes(showKey).catch((error: unknown) => {
        console.warn(`[plex-webhook] ${label}: file list unavailable — ${error instanceof Error ? error.message : error}`);
        return undefined;
      });
      found = await resolveEpisodeToCanonical({ ids, season, episode, scheme, library });
    } else {
      const { tmdb, imdb } = parsePlexGuids(meta.Guid);
      detail = { tmdbMovie: tmdb, imdb };
      found = tmdb || imdb
        ? await resolveMovieToCanonical({ tmdb, imdb })
        : { ok: false, code: 'notMapped', reason: 'Plex has no tmdb / imdb id for this film' };
      let japaneseAnimation = false;
      if (!found.ok && found.code === 'notMapped' && tmdb) {
        const film = (await lookupTmdbFilms([tmdb])).get(tmdb);
        japaneseAnimation = film?.japaneseAnimation ?? false;
        if (film?.imdb && film.imdb !== imdb) found = await resolveMovieToCanonical({ imdb: film.imdb });
      }
      // A general film library: most films are not anime, and that is no failure.
      if (!found.ok && found.code === 'notMapped' && role === 'movies' && !japaneseAnimation) {
        return res.status(200).json({ ignored: 'not anime', tmdbMovie: tmdb ?? null });
      }
    }
    if (!found.ok) return fail(found.reason, { ...detail, anilist: found.hit?.anilist, mal: found.hit?.mal });
    const { canonicalId, episode, hit, rule } = found;

    const now = Date.now();
    const viewed = (meta.lastViewedAt ?? 0) * 1000;
    const at = new Date(viewed > 0 && viewed <= now + FUTURE_TOLERANCE_MS ? viewed : now).toISOString();
    console.info(`[plex-webhook] ${label} → ${canonicalId} ep ${episode} (${hit.scheme}, ${rule})`);
    const result = await scrobble(canonicalId, { episode, at, source: 'plex' }, now);
    return res.status(result.status).json({ ...result.body, canonicalId, episode, scheme: hit.scheme, rule });
  } catch (error) {
    return fail(error instanceof Error ? error.message : 'Unknown error');
  }
}
