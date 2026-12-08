/**
 * `/playlists` — « Playlists », watch lists curated by Claude.
 *
 * Read-only for the owner, on purpose: every playlist is written by a scheduled
 * Claude session through the MCP (`create_playlist` / `edit_playlist` /
 * `delete_playlist`, store `@/lib/curated/playlists`). The owner's one act here
 * is watching — and saying so with « Grâce aux playlists » on the anime page,
 * which is the curator's feedback (`user/playlistCredit.ts`).
 *
 * SSR with no API route: a handful of playlists of ≤10 titles, so the lean
 * projection is a few kilobytes and nothing on the page refetches.
 */
import Head from 'next/head';
import Link from 'next/link';
import type { GetServerSideProps } from 'next';
import { getAnimeByCanonicalId } from '@/lib/store';
import { getPlaylists } from '@/lib/curated/playlists';
import { getPlaylistCredits } from '@/lib/user/playlistCredit';
import { imageKind } from '@/lib/domain/playlists';
import { getEffectiveScore, getPrimaryTitle, getStatusFilterKey, posterUrl } from '@/lib/domain/animeUtils';
import { getTitleLanguage } from '@/lib/config/settings';
import { useT, type TranslationKey } from '@/lib/i18n';

interface EntryView {
  id: string;
  title: string;
  poster: string | null;
  year: string | null;
  mediaType: string | null;
  episodes: number | null;
  mean: number | null;
  status: string | null;
  score: number | null;
  reason: string | null;
  credited: boolean;
}

interface PlaylistView {
  id: string;
  title: string;
  description: string | null;
  emoji: string | null;
  image: string | null;
  createdAt: string;
  entries: EntryView[];
}

interface Props {
  playlists: PlaylistView[];
}

export default function PlaylistsPage({ playlists }: Props) {
  const t = useT();

  return (
    <div className="pl-page">
      <Head><title>{t('playlists.title')}</title></Head>

      <header className="pl-header">
        <h1>{t('playlists.heading')}</h1>
        <span className="pl-count">
          {t(playlists.length <= 1 ? 'playlists.countOne' : 'playlists.count', { count: playlists.length })}
        </span>
      </header>
      <p className="pl-note">{t('playlists.intro')}</p>

      {playlists.length === 0 && (
        <div className="pl-empty"><p>{t('playlists.empty')}</p></div>
      )}

      {playlists.map(p => (
        <section key={p.id} id={p.id} className="pl-list">
          {p.image && (
            <div className="pl-banner">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={p.image} alt="" loading="lazy" />
            </div>
          )}
          <div className="pl-head">
            <h2>{p.emoji && <span className="pl-emoji">{p.emoji}</span>}{p.title}</h2>
            <span className="pl-meta">
              {t(p.entries.length <= 1 ? 'playlists.entriesOne' : 'playlists.entries', { count: p.entries.length })}
              {' · '}
              {new Date(p.createdAt).toLocaleDateString()}
            </span>
          </div>
          {p.description && <p className="pl-desc">{p.description}</p>}

          <ol className="pl-entries">
            {p.entries.map((e, i) => (
              <li key={e.id} className="pl-entry">
                <span className="pl-rank">{i + 1}</span>
                <Link className="pl-poster" href={`/anime/${e.id}`} title={e.title}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  {e.poster ? <img src={e.poster} alt={e.title} loading="lazy" /> : <span />}
                </Link>
                <div className="pl-body">
                  <Link className="pl-title" href={`/anime/${e.id}`}>{e.title}</Link>
                  <span className="pl-facts">
                    {[e.mediaType?.toUpperCase(), e.year, e.episodes ? t('playlists.episodes', { count: e.episodes }) : null,
                      e.mean ? `★ ${e.mean.toFixed(2)}` : null].filter(Boolean).join(' · ')}
                  </span>
                  {(e.status || e.credited) && (
                    <span className="pl-state">
                      {e.status && (
                        <span className="pl-status">
                          {t(`statusShort.${e.status}` as TranslationKey)}{e.score ? ` · ${e.score}/10` : ''}
                        </span>
                      )}
                      {e.credited && <span className="pl-credited">{t('playlists.credited')}</span>}
                    </span>
                  )}
                  {e.reason && <p className="pl-reason">{e.reason}</p>}
                </div>
              </li>
            ))}
          </ol>
        </section>
      ))}

      <style jsx>{`
        .pl-page { padding: 1.25rem 1.5rem; color: var(--text-primary); max-width: 72rem; }
        .pl-header { display: flex; align-items: baseline; gap: 0.75rem; flex-wrap: wrap; }
        .pl-header h1 { margin: 0; font-size: 1.4rem; }
        .pl-count, .pl-meta { color: var(--text-muted); font-size: 0.88rem; }
        .pl-note { color: var(--text-muted); font-size: 0.88rem; margin: 0.35rem 0 1.25rem; }
        .pl-empty { border: 1px dashed var(--border-color); border-radius: 10px; padding: 1.5rem; max-width: 46rem; }
        .pl-empty p { margin: 0; }

        .pl-list { background: var(--bg-secondary); border: 1px solid var(--border-color); border-radius: 12px;
            overflow: hidden; margin-bottom: 1.5rem; scroll-margin-top: calc(var(--app-header-h, 0px) + 1rem); }
        .pl-banner { height: 140px; background: var(--bg-primary); }
        .pl-banner img { width: 100%; height: 100%; object-fit: cover; display: block; }
        .pl-head { display: flex; align-items: baseline; gap: 0.75rem; flex-wrap: wrap; padding: 0.9rem 1rem 0; }
        .pl-head h2 { margin: 0; font-size: 1.15rem; }
        .pl-emoji { margin-right: 0.45rem; }
        .pl-desc { margin: 0.4rem 1rem 0; color: var(--text-secondary); font-size: 0.92rem; line-height: 1.45; white-space: pre-line; }

        .pl-entries { list-style: none; margin: 0; padding: 0.75rem 1rem 1rem; display: flex; flex-direction: column; gap: 0.6rem; }
        .pl-entry { display: flex; gap: 0.75rem; align-items: flex-start; }
        .pl-rank { flex: none; width: 1.4rem; text-align: right; color: var(--text-muted); font-size: 0.95rem; padding-top: 0.2rem; }
        .pl-body { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
        .pl-facts { color: var(--text-muted); font-size: 0.78rem; }
        .pl-state { display: flex; gap: 0.4rem; flex-wrap: wrap; }
        .pl-status, .pl-credited { font-size: 0.74rem; border-radius: 999px; padding: 1px 8px;
            border: 1px solid var(--border-color); color: var(--text-secondary); }
        .pl-credited { border-color: #3fae6a; color: #7fd6a0; }
        .pl-reason { margin: 2px 0 0; color: var(--text-secondary); font-size: 0.86rem; line-height: 1.4; }

        /* Rides on next/link: styled-jsx does not scope a className handed to
           a component, so these are :global() under .pl-page. */
        .pl-page :global(.pl-poster) { flex: none; display: block; width: 64px; aspect-ratio: 2 / 3;
            border-radius: 6px; overflow: hidden; background: var(--bg-primary); }
        .pl-page :global(.pl-poster img) { width: 100%; height: 100%; object-fit: cover; display: block; }
        .pl-page :global(.pl-title) { color: var(--text-primary); font-size: 0.95rem; text-decoration: none; }
        .pl-page :global(.pl-title:hover) { text-decoration: underline; }
      `}</style>
    </div>
  );
}

export const getServerSideProps: GetServerSideProps<Props> = async () => {
  const titleLang = getTitleLanguage();
  const credits = getPlaylistCredits();
  const playlists = getPlaylists()
    .slice()
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map((p): PlaylistView => {
      let image: string | null = null;
      if (p.image) {
        const kind = imageKind(p.image);
        if (kind === 'url') image = p.image;
        else if (kind === 'anime') {
          const a = getAnimeByCanonicalId(p.image);
          image = a?.sources.anilist?.banner_image || (a ? posterUrl(a.catalog, 'large') ?? null : null);
        }
      }
      return {
        id: p.id,
        title: p.title,
        description: p.description ?? null,
        emoji: p.emoji ?? null,
        image,
        createdAt: p.createdAt,
        entries: p.entries.map((e): EntryView => {
          const a = getAnimeByCanonicalId(e.animeId);
          return {
            id: e.animeId,
            title: a ? getPrimaryTitle(a, titleLang) : e.animeId,
            poster: a ? posterUrl(a.catalog) ?? null : null,
            year: a?.catalog.startDate?.slice(0, 4) ?? null,
            mediaType: a?.catalog.mediaType ?? null,
            episodes: a?.catalog.numEpisodes || null,
            mean: a?.catalog.mean ?? null,
            // The status chip's partition key, so « À revoir » reads as itself.
            status: a ? getStatusFilterKey(a) ?? null : null,
            score: a ? getEffectiveScore(a) ?? null : null,
            reason: e.reason ?? null,
            credited: e.animeId in credits,
          };
        }),
      };
    });
  return { props: { playlists } };
};
