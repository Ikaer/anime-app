/**
 * `/playlists/[id]` — one curated playlist in full, in watch order with each
 * entry's reason. Reached from the card grid on `/playlists`.
 *
 * Read-only for the owner (see `playlists/index.tsx`). SSR with no API route:
 * ≤10 titles, a few kilobytes, nothing refetches. An id that no longer exists
 * (Claude may delete a playlist) is a plain 404.
 */
import Head from 'next/head';
import Link from 'next/link';
import type { GetServerSideProps } from 'next';
import { getPlaylistView, type PlaylistView } from '@/lib/curated/playlistView';
import { getTitleLanguage } from '@/lib/config/settings';
import { useT, type TranslationKey } from '@/lib/i18n';

interface Props {
  playlist: PlaylistView;
}

export default function PlaylistPage({ playlist: p }: Props) {
  const t = useT();

  return (
    <div className="pl-page">
      <Head><title>{`${p.title} — ${t('playlists.title')}`}</title></Head>

      <Link className="pl-back" href="/playlists">{t('playlists.back')}</Link>

      <section className="pl-list">
        {p.image && (
          <div className="pl-banner">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={p.image} alt="" />
          </div>
        )}
        <div className="pl-head">
          <h1>{p.emoji && <span className="pl-emoji">{p.emoji}</span>}{p.title}</h1>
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

      <style jsx>{`
        .pl-page { padding: 1.25rem 1.5rem; color: var(--text-primary); max-width: 60rem; }
        .pl-meta { color: var(--text-muted); font-size: 0.88rem; }

        .pl-list { background: var(--bg-secondary); border: 1px solid var(--border-color); border-radius: 12px;
            overflow: hidden; }
        .pl-banner { height: 180px; background: var(--bg-primary); }
        .pl-banner img { width: 100%; height: 100%; object-fit: cover; display: block; }
        .pl-head { display: flex; align-items: baseline; gap: 0.75rem; flex-wrap: wrap; padding: 0.9rem 1rem 0; }
        .pl-head h1 { margin: 0; font-size: 1.3rem; }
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
        .pl-page :global(.pl-back) { display: inline-block; margin-bottom: 0.9rem; color: var(--text-muted);
            font-size: 0.88rem; text-decoration: none; }
        .pl-page :global(.pl-back:hover) { color: var(--text-primary); }
        .pl-page :global(.pl-poster) { flex: none; display: block; width: 64px; aspect-ratio: 2 / 3;
            border-radius: 6px; overflow: hidden; background: var(--bg-primary); }
        .pl-page :global(.pl-poster img) { width: 100%; height: 100%; object-fit: cover; display: block; }
        .pl-page :global(.pl-title) { color: var(--text-primary); font-size: 0.95rem; text-decoration: none; }
        .pl-page :global(.pl-title:hover) { text-decoration: underline; }
      `}</style>
    </div>
  );
}

export const getServerSideProps: GetServerSideProps<Props> = async ({ params }) => {
  const id = typeof params?.id === 'string' ? params.id : '';
  const playlist = getPlaylistView(id, getTitleLanguage());
  return playlist ? { props: { playlist } } : { notFound: true };
};
