/**
 * `/playlists` — « Playlists », watch lists curated by Claude: a grid of cards,
 * one per playlist, each opening on `/playlists/[id]`.
 *
 * A grid rather than every list stacked in full, because the lists accumulate:
 * at ten playlists of up to ten titles the stacked page was a hundred rows to
 * scroll past to reach the newest. `/boxes`' list → présentation shape.
 *
 * Read-only for the owner, on purpose: every playlist is written by a Claude
 * session through the MCP (`create_playlist` / `edit_playlist` /
 * `delete_playlist`). The owner's one act is watching — and saying so with
 * « Grâce aux playlists » on the anime page (`user/playlistCredit.ts`).
 */
import Head from 'next/head';
import Link from 'next/link';
import type { GetServerSideProps } from 'next';
import { listPlaylistViews, type PlaylistView } from '@/lib/curated/playlistView';
import { getTitleLanguage } from '@/lib/config/settings';
import { useT } from '@/lib/i18n';

/** What a card needs: the list's identity, the first posters, the counts. */
interface PlaylistCard {
  id: string;
  title: string;
  description: string | null;
  emoji: string | null;
  image: string | null;
  createdAt: string;
  posters: string[];
  total: number;
  seen: number;
  credited: number;
}

interface Props {
  playlists: PlaylistCard[];
}

const MOSAIC_POSTERS = 5;

/** Anything statused except « à voir » counts as seen. */
const isSeen = (status: string | null) => !!status && status !== 'plan_to_watch' && status !== 'not_defined';

function toCard(p: PlaylistView): PlaylistCard {
  return {
    id: p.id,
    title: p.title,
    description: p.description,
    emoji: p.emoji,
    image: p.image,
    createdAt: p.createdAt,
    posters: p.entries.map(e => e.poster).filter((x): x is string => !!x).slice(0, MOSAIC_POSTERS),
    total: p.entries.length,
    seen: p.entries.filter(e => isSeen(e.status)).length,
    credited: p.entries.filter(e => e.credited).length,
  };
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

      <div className="pl-grid">
        {playlists.map(p => (
          <Link key={p.id} href={`/playlists/${p.id}`} className="pl-card">
            <div className="pl-visual">
              {p.image ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img className="pl-banner" src={p.image} alt="" loading="lazy" />
              ) : (
                <div className="pl-mosaic" style={{ gridTemplateColumns: `repeat(${Math.max(p.posters.length, 1)}, 1fr)` }}>
                  {p.posters.map((src, i) => (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img key={i} src={src} alt="" loading="lazy" />
                  ))}
                </div>
              )}
            </div>
            <div className="pl-body">
              <span className="pl-name">{p.emoji && <span className="pl-emoji">{p.emoji}</span>}{p.title}</span>
              <span className="pl-meta">
                {t(p.total <= 1 ? 'playlists.entriesOne' : 'playlists.entries', { count: p.total })}
                {' · '}
                {t('playlists.seenOf', { seen: p.seen, total: p.total })}
                {' · '}
                {new Date(p.createdAt).toLocaleDateString()}
              </span>
              {p.description && <span className="pl-desc">{p.description}</span>}
              {p.credited > 0 && <span className="pl-credited">{t('playlists.credited')} ×{p.credited}</span>}
            </div>
          </Link>
        ))}
      </div>

      <style jsx>{`
        .pl-page { padding: 1.25rem 1.5rem; color: var(--text-primary); }
        .pl-header { display: flex; align-items: baseline; gap: 0.75rem; flex-wrap: wrap; }
        .pl-header h1 { margin: 0; font-size: 1.4rem; }
        .pl-count { color: var(--text-muted); font-size: 0.88rem; }
        .pl-note { color: var(--text-muted); font-size: 0.88rem; margin: 0.35rem 0 1.25rem; max-width: 60rem; }
        .pl-empty { border: 1px dashed var(--border-color); border-radius: 10px; padding: 1.5rem; max-width: 46rem; }
        .pl-empty p { margin: 0; }
        .pl-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(280px, 1fr)); gap: 1rem; }
      `}</style>
      {/* Everything inside the card rides on next/link, which styled-jsx does
          not scope — so these rules are global, prefixed with the page root. */}
      <style jsx global>{`
        .pl-page .pl-card { display: flex; flex-direction: column; background: var(--bg-secondary);
            border: 1px solid var(--border-color); border-radius: 12px; overflow: hidden;
            color: var(--text-primary); text-decoration: none; transition: border-color 0.15s, transform 0.15s; }
        .pl-page .pl-card:hover { border-color: var(--accent-color, #5b8def); transform: translateY(-2px); }
        .pl-page .pl-visual { height: 130px; background: var(--bg-primary); overflow: hidden; }
        .pl-page .pl-banner { width: 100%; height: 100%; object-fit: cover; display: block; }
        .pl-page .pl-mosaic { display: grid; height: 100%; }
        .pl-page .pl-mosaic img { width: 100%; height: 100%; object-fit: cover; display: block; }
        .pl-page .pl-body { display: flex; flex-direction: column; gap: 0.3rem; padding: 0.7rem 0.85rem 0.85rem; }
        .pl-page .pl-name { font-size: 1.05rem; font-weight: 600; }
        .pl-page .pl-emoji { margin-right: 0.4rem; }
        .pl-page .pl-meta { color: var(--text-muted); font-size: 0.8rem; }
        .pl-page .pl-desc { color: var(--text-secondary); font-size: 0.86rem; line-height: 1.4;
            display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
        .pl-page .pl-credited { align-self: flex-start; font-size: 0.74rem; border-radius: 999px; padding: 1px 8px;
            border: 1px solid #3fae6a; color: #7fd6a0; }
      `}</style>
    </div>
  );
}

export const getServerSideProps: GetServerSideProps<Props> = async () => ({
  props: { playlists: listPlaylistViews(getTitleLanguage()).map(toCard) },
});
