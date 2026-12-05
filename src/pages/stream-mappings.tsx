/**
 * `/stream-mappings` — « Épisodes à confirmer ».
 *
 * The browser extension reads Crunchyroll's and ADN's watch history, but a
 * site's season is not an AniList entry, and nothing maps one to the other
 * (`@/lib/domain/streamMapping`). So the first episode of every new site season
 * is HELD by the app until the owner says which title it is — here, where there
 * is room for posters and a search, rather than in the extension's popup. The
 * extension only notifies and links to this page.
 *
 * Confirming replays the held episodes server-side, in viewing order. Below the
 * pending seasons, every confirmed mapping, which can be corrected in the same
 * editor (only what comes next moves — episodes already recorded stay on the
 * old title) or forgotten (the next episode of that season then asks again).
 *
 * Client-fetched: the page is a short list that changes on every action, and a
 * confirmation must not re-render the whole route.
 */
import { useCallback, useEffect, useState } from 'react';
import Head from 'next/head';
import Link from 'next/link';
import { useT } from '@/lib/i18n';
import { EditMapping, PendingCard, SITE_LABEL, type PendingRow } from '@/components/anime/streaming/StreamMapping';

interface MappingRow {
  key: string;
  canonicalId: string;
  offset: number;
  seriesTitle?: string;
  seasonTitle?: string;
  confirmedAt: string;
  title: string | null;
  poster?: string;
  year?: number;
  mediaType?: string;
}

/** The key is `site:series:season`; its parts stand in for names the site never sent. */
function keyParts(key: string): { site: string; series: string; season: string } {
  const [site, series = '', ...rest] = key.split(':');
  return { site, series, season: rest.join(':') };
}

export default function StreamMappingsPage() {
  const t = useT();
  const [data, setData] = useState<{ pending: PendingRow[]; mappings: MappingRow[] } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await fetch('/api/anime/extension/mappings');
    setData(await res.json());
  }, []);
  useEffect(() => { load(); }, [load]);

  const done = (message: string) => { setNotice(message); setEditing(null); load(); };

  const forget = async (m: MappingRow) => {
    if (!window.confirm(t('streamMap.forgetConfirm'))) return;
    await fetch(`/api/anime/extension/mappings?key=${encodeURIComponent(m.key)}`, { method: 'DELETE' });
    load();
  };

  return (
    <div className="sm-page">
      <Head><title>{t('streamMap.title')}</title></Head>
      <h1>{t('streamMap.title')}</h1>
      <p className="sm-muted sm-intro">{t('streamMap.intro')}</p>
      {notice && <p className="sm-notice">{notice}</p>}
      {!data && <p className="sm-muted">{t('streamMap.loading')}</p>}

      {data && (
        <>
          {data.pending.length === 0
            ? <p className="sm-muted">{t('streamMap.emptyPending')}</p>
            : data.pending.map(p => <PendingCard key={`${p.key}:${p.lastSeenAt}`} p={p} onDone={done} />)}

          <h2 className="sm-section">{t('streamMap.mappingsTitle')}</h2>
          {data.mappings.length === 0 && <p className="sm-muted">{t('streamMap.noMappings')}</p>}
          {data.mappings.length > 0 && (
            <table className="sm-table">
              <thead>
                <tr>
                  <th>{t('streamMap.col.site')}</th>
                  <th>{t('streamMap.col.series')}</th>
                  <th>{t('streamMap.col.season')}</th>
                  <th>{t('streamMap.col.anime')}</th>
                  <th className="sm-num">{t('streamMap.col.offset')}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {data.mappings.map(m => {
                  const k = keyParts(m.key);
                  if (editing === m.key) {
                    return (
                      <tr key={m.key}>
                        <td colSpan={6}><EditMapping m={m} onDone={done} onCancel={() => setEditing(null)} /></td>
                      </tr>
                    );
                  }
                  return (
                    <tr key={m.key}>
                      <td className="sm-muted">{SITE_LABEL[k.site] ?? k.site}</td>
                      <td>{m.seriesTitle ?? k.series}</td>
                      <td className="sm-muted">{m.seasonTitle && m.seasonTitle !== m.seriesTitle ? m.seasonTitle : '—'}</td>
                      <td>
                        {m.title ? (
                          <Link className="sm-anime" href={`/anime/${m.canonicalId}`}>
                            {m.poster ? <img src={m.poster} alt="" loading="lazy" /> : <span className="sm-noPoster" />}
                            <span className="sm-animeText">
                              <span>{m.title}</span>
                              <span className="sm-muted">{[m.year, m.mediaType?.toUpperCase()].filter(Boolean).join(' · ')}</span>
                            </span>
                          </Link>
                        ) : <span className="sm-muted">{m.canonicalId}</span>}
                      </td>
                      <td className="sm-num">{m.offset || <span className="sm-muted">—</span>}</td>
                      <td>
                        <span className="sm-actions">
                          <button className="sm-btn small" onClick={() => { setNotice(null); setEditing(m.key); }}>{t('streamMap.edit')}</button>
                          <button className="sm-btn small" onClick={() => forget(m)}>{t('streamMap.forget')}</button>
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </>
      )}

      {/* Global, hand-scoped under .sm-page: the anime cells are next/link
          components, which a scoped styled-jsx rule never matches. The cards
          and editor style themselves (StreamMapping.module.css). */}
      <style jsx global>{`
        .sm-page { padding: 1.25rem 1.5rem; color: var(--text-primary); max-width: 72rem; }
        .sm-page h1 { margin: 0 0 0.25rem; font-size: 1.4rem; }
        .sm-page .sm-intro { margin: 0 0 1rem; max-width: 46rem; }
        .sm-page .sm-muted { color: var(--text-secondary); font-size: 0.85rem; }
        .sm-page .sm-notice { background: var(--bg-tertiary); border-radius: 6px; padding: 0.5rem 0.75rem; }
        .sm-page .sm-section { font-size: 1.05rem; margin: 1.5rem 0 0.5rem; }
        .sm-page .sm-table { border-collapse: collapse; font-size: 0.9rem; width: 100%; }
        .sm-page .sm-table th { text-align: left; font-weight: 600; font-size: 0.78rem; color: var(--text-secondary);
            text-transform: uppercase; letter-spacing: 0.03em; padding: 0.3rem 0.75rem 0.4rem 0;
            border-bottom: 1px solid var(--border-color); }
        .sm-page .sm-table td { padding: 0.35rem 0.75rem 0.35rem 0; border-bottom: 1px solid var(--border-color);
            vertical-align: middle; }
        .sm-page .sm-table .sm-num { text-align: right; font-variant-numeric: tabular-nums; }
        .sm-page .sm-anime { display: flex; align-items: center; gap: 0.6rem; color: var(--text-primary); text-decoration: none; }
        .sm-page .sm-anime:hover { color: var(--accent-primary); }
        .sm-page .sm-anime img, .sm-page .sm-noPoster { width: 34px; height: 48px; object-fit: cover; border-radius: 4px;
            flex: none; background: var(--bg-tertiary); display: block; }
        .sm-page .sm-animeText { display: flex; flex-direction: column; }
        .sm-page .sm-actions { display: flex; gap: 0.4rem; justify-content: flex-end; }
        .sm-page .sm-btn { background: var(--bg-tertiary); color: var(--text-primary); border: 0; border-radius: 6px;
            padding: 0.25rem 0.65rem; font: inherit; font-size: 0.8rem; cursor: pointer; }
        .sm-page .sm-btn:hover { background: var(--accent-hover); color: #fff; }
      `}</style>
    </div>
  );
}
