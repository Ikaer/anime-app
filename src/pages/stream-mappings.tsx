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
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import Head from 'next/head';
import Link from 'next/link';
import { useT, type TranslationKey } from '@/lib/i18n';
import type { StreamPendingEntry } from '@/lib/domain/streamMapping';

interface Candidate {
  id: string;
  title: string;
  year?: number;
  mediaType?: string;
  poster?: string;
  status: string | null;
  numEpisodes: number | null;
}

type PendingRow = StreamPendingEntry & { suggestedOffset: number; candidates: Candidate[] };

interface MappingRow {
  key: string;
  canonicalId: string;
  offset: number;
  seriesTitle?: string;
  seasonTitle?: string;
  confirmedAt: string;
  title: string | null;
}

const SITE_LABEL: Record<string, string> = { crunchyroll: 'Crunchyroll', adn: 'ADN' };

/** « Série — Saison », unless the season already names the series (or is it). */
function siteHeading(seriesTitle?: string, seasonTitle?: string, fallback = ''): string {
  const series = seriesTitle ?? '';
  const season = seasonTitle ?? '';
  if (!season || season === series) return series || fallback;
  if (series && !season.toLowerCase().includes(series.toLowerCase())) return `${series} — ${season}`;
  return season;
}

/**
 * The title + offset editor, shared by a pending season (confirm) and a
 * confirmed mapping (correct). `baseEpisode` is the site episode the preview
 * renumbers: the first held one, or for an edit the one the current offset maps
 * to episode 1.
 */
function MappingEditor({ mappingKey, initialCandidates, initialChosenId, initialOffset, baseEpisode, saveLabel, onSaved, children }: {
  mappingKey: string;
  initialCandidates: Candidate[];
  initialChosenId?: string;
  initialOffset: number;
  baseEpisode: number;
  saveLabel: string;
  onSaved: (title: string, counted: number) => void;
  children?: ReactNode;
}) {
  const t = useT();
  const [candidates, setCandidates] = useState<Candidate[]>(initialCandidates);
  const [chosen, setChosen] = useState<Candidate | null>(
    initialCandidates.find(c => c.id === initialChosenId) ?? initialCandidates[0] ?? null);
  const [offset, setOffset] = useState(initialOffset);
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const local = baseEpisode - offset;

  const search = async () => {
    if (query.trim().length < 2) return;
    const res = await fetch(`/api/anime/search?q=${encodeURIComponent(query)}`);
    const json = await res.json();
    const found: Candidate[] = (json.animes ?? []).slice(0, 8).map((a: Candidate) => ({
      id: a.id, title: a.title, year: a.year, mediaType: a.mediaType, poster: a.poster, status: null, numEpisodes: null,
    }));
    setCandidates(found);
    setChosen(found[0] ?? null);
  };

  const save = async () => {
    if (!chosen) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/anime/extension/mappings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: mappingKey, canonicalId: chosen.id, offset }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
      onSaved(chosen.title, (json.replayed ?? []).filter((r: { logged?: boolean }) => r.logged).length);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  return (
    <>
      <div className="sm-cands">
        {candidates.length === 0 && <p className="sm-muted">{t('streamMap.noCandidates')}</p>}
        {candidates.map(c => (
          <label key={c.id} className={`sm-cand${chosen?.id === c.id ? ' on' : ''}`}>
            <input type="radio" name={mappingKey} checked={chosen?.id === c.id} onChange={() => setChosen(c)} />
            {c.poster ? <img src={c.poster} alt="" /> : <span className="sm-noPoster" />}
            <span className="sm-candText">
              <span className="sm-candTitle">{c.title}</span>
              <span className="sm-muted">
                {[c.year, c.mediaType?.toUpperCase(), c.numEpisodes ? t('streamMap.episodes', { n: c.numEpisodes }) : null,
                  c.status ? t(`status.${c.status}` as TranslationKey) : null].filter(Boolean).join(' · ')}
              </span>
            </span>
            <Link className="sm-open" href={`/anime/${c.id}`} target="_blank">↗</Link>
          </label>
        ))}
      </div>

      <div className="sm-row">
        <input
          className="sm-input sm-grow"
          placeholder={t('streamMap.searchPlaceholder')}
          value={query}
          onChange={e => setQuery(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') search(); }}
        />
        <button className="sm-btn secondary" onClick={search}>{t('streamMap.search')}</button>
      </div>

      <div className="sm-row">
        <label className="sm-offset">
          {t('streamMap.offset')}
          <input className="sm-input" type="number" min={0} value={offset}
            onChange={e => setOffset(Math.max(0, parseInt(e.target.value, 10) || 0))} />
        </label>
        <span className={local >= 1 ? 'sm-muted' : 'sm-error'}>
          {local >= 1
            ? t('streamMap.preview', { site: baseEpisode, local, title: chosen?.title ?? '…' })
            : t('streamMap.previewInvalid', { site: baseEpisode })}
        </span>
      </div>

      <div className="sm-row">
        <button className="sm-btn" disabled={!chosen || busy || local < 1} onClick={save}>{saveLabel}</button>
        {children}
        {error && <span className="sm-error">{error}</span>}
      </div>
    </>
  );
}

function PendingCard({ p, onDone }: { p: PendingRow; onDone: (message: string) => void }) {
  const t = useT();
  const dismiss = async () => {
    if (!window.confirm(t('streamMap.dismissConfirm', { count: p.items.length }))) return;
    await fetch(`/api/anime/extension/mappings?pending=${encodeURIComponent(p.key)}`, { method: 'DELETE' });
    onDone(t('streamMap.dismissed'));
  };

  return (
    <article className="sm-card">
      <header className="sm-cardHead">
        <h2>{siteHeading(p.seriesTitle, p.seasonTitle, p.key)}</h2>
        <span className="sm-muted">
          {SITE_LABEL[p.site] ?? p.site}
          {' · '}
          {t('streamMap.held', { count: p.items.length, episodes: p.items.map(i => `E${i.episode}`).join(', ') })}
          {p.firstEpisode && p.firstEpisode > 1 ? ` · ${t('streamMap.seasonStarts', { n: p.firstEpisode })}` : ''}
        </span>
      </header>
      <MappingEditor
        mappingKey={p.key}
        initialCandidates={p.candidates}
        initialOffset={p.suggestedOffset}
        baseEpisode={Math.min(...p.items.map(i => i.episode))}
        saveLabel={t('streamMap.confirm')}
        onSaved={(title, count) => onDone(t('streamMap.confirmed', { title, count }))}
      >
        <button className="sm-btn secondary" onClick={dismiss}>{t('streamMap.dismiss')}</button>
      </MappingEditor>
    </article>
  );
}

/**
 * Correcting a confirmed mapping. Its candidates are asked for on open; the
 * current title is kept first even when the search no longer ranks it.
 */
function EditMapping({ m, onDone, onCancel }: { m: MappingRow; onDone: (message: string) => void; onCancel: () => void }) {
  const t = useT();
  const [candidates, setCandidates] = useState<Candidate[] | null>(null);
  useEffect(() => {
    let live = true;
    fetch(`/api/anime/extension/mappings?candidates=${encodeURIComponent(m.key)}`)
      .then(r => r.json())
      .then((json: { candidates?: Candidate[] }) => {
        if (!live) return;
        const found = json.candidates ?? [];
        const current: Candidate = found.find(c => c.id === m.canonicalId)
          ?? { id: m.canonicalId, title: m.title ?? m.canonicalId, status: null, numEpisodes: null };
        setCandidates([current, ...found.filter(c => c.id !== m.canonicalId)]);
      });
    return () => { live = false; };
  }, [m.key, m.canonicalId, m.title]);

  return (
    <article className="sm-card sm-editCard">
      <header className="sm-cardHead">
        <h2>{siteHeading(m.seriesTitle, m.seasonTitle, m.key)}</h2>
        <span className="sm-muted">{t('streamMap.editNote')}</span>
      </header>
      {!candidates
        ? <p className="sm-muted">{t('streamMap.loading')}</p>
        : (
          <MappingEditor
            mappingKey={m.key}
            initialCandidates={candidates}
            initialChosenId={m.canonicalId}
            initialOffset={m.offset}
            baseEpisode={m.offset + 1}
            saveLabel={t('streamMap.save')}
            onSaved={title => onDone(t('streamMap.saved', { title }))}
          >
            <button className="sm-btn secondary" onClick={onCancel}>{t('streamMap.cancel')}</button>
          </MappingEditor>
        )}
    </article>
  );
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
              <tbody>
                {data.mappings.map(m => editing === m.key ? (
                  <tr key={m.key}>
                    <td colSpan={5}><EditMapping m={m} onDone={done} onCancel={() => setEditing(null)} /></td>
                  </tr>
                ) : (
                  <tr key={m.key}>
                    <td>{SITE_LABEL[m.key.split(':')[0]] ?? m.key.split(':')[0]}</td>
                    <td>{siteHeading(m.seriesTitle, m.seasonTitle, m.key)}</td>
                    <td>→ {m.title ? <Link className="sm-link" href={`/anime/${m.canonicalId}`}>{m.title}</Link> : m.canonicalId}</td>
                    <td className="sm-muted">{m.offset ? t('streamMap.offsetShort', { n: m.offset }) : ''}</td>
                    <td className="sm-actions">
                      <button className="sm-btn secondary small" onClick={() => { setNotice(null); setEditing(m.key); }}>{t('streamMap.edit')}</button>
                      <button className="sm-btn secondary small" onClick={() => forget(m)}>{t('streamMap.forget')}</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}

      {/* Global, hand-scoped under .sm-page: PendingCard is its own component, so
          a scoped block here would not reach its markup, and the links are
          next/link components that a scoped rule never matches anyway. */}
      <style jsx global>{`
        .sm-page { padding: 1.25rem 1.5rem; color: var(--text-primary); max-width: 64rem; }
        .sm-page h1 { margin: 0 0 0.25rem; font-size: 1.4rem; }
        .sm-page .sm-intro { margin: 0 0 1rem; max-width: 46rem; }
        .sm-page .sm-muted { color: var(--text-secondary); font-size: 0.85rem; }
        .sm-page .sm-error { color: var(--accent-danger); font-size: 0.85rem; }
        .sm-page .sm-notice { background: var(--bg-tertiary); border-radius: 6px; padding: 0.5rem 0.75rem; }
        .sm-page .sm-card { background: var(--bg-secondary); border: 1px solid #b45309; border-radius: 10px;
            padding: 0.9rem 1rem; margin-bottom: 1rem; display: flex; flex-direction: column; gap: 0.6rem; }
        .sm-page .sm-cardHead h2 { margin: 0; font-size: 1.05rem; }
        .sm-page .sm-cands { display: grid; grid-template-columns: repeat(auto-fill, minmax(20rem, 1fr)); gap: 0.4rem; }
        .sm-page .sm-cand { display: flex; align-items: center; gap: 0.6rem; padding: 0.35rem 0.5rem; border-radius: 8px;
            border: 1px solid var(--border-color); cursor: pointer; }
        .sm-page .sm-cand.on { border-color: var(--accent-primary); background: rgba(59, 130, 246, 0.08); }
        .sm-page .sm-cand img, .sm-page .sm-noPoster { width: 40px; height: 57px; object-fit: cover; border-radius: 4px;
            flex: none; background: var(--bg-tertiary); }
        .sm-page .sm-candText { display: flex; flex-direction: column; min-width: 0; flex: 1; }
        .sm-page .sm-candTitle { font-size: 0.92rem; overflow-wrap: anywhere; }
        .sm-page .sm-open { color: var(--text-muted); text-decoration: none; padding: 0 0.25rem; }
        .sm-page .sm-open:hover { color: var(--text-primary); }
        .sm-page .sm-row { display: flex; gap: 0.6rem; align-items: center; flex-wrap: wrap; }
        .sm-page .sm-grow { flex: 1; min-width: 14rem; }
        .sm-page .sm-input { background: var(--bg-primary); border: 1px solid var(--border-color); border-radius: 6px;
            color: var(--text-primary); padding: 0.35rem 0.6rem; font: inherit; font-size: 0.88rem; }
        .sm-page .sm-offset { display: flex; align-items: center; gap: 0.4rem; font-size: 0.88rem; }
        .sm-page .sm-offset input { width: 5rem; }
        .sm-page .sm-btn { background: var(--accent-primary); color: #fff; border: 0; border-radius: 6px;
            padding: 0.4rem 0.9rem; font: inherit; font-size: 0.88rem; cursor: pointer; }
        .sm-page .sm-btn:hover:not(:disabled) { background: var(--accent-hover); }
        .sm-page .sm-btn:disabled { opacity: 0.5; cursor: default; }
        .sm-page .sm-btn.secondary { background: var(--bg-tertiary); }
        .sm-page .sm-btn.small { padding: 0.2rem 0.6rem; font-size: 0.8rem; }
        .sm-page .sm-section { font-size: 1.05rem; margin: 1.5rem 0 0.5rem; }
        .sm-page .sm-table { border-collapse: collapse; font-size: 0.88rem; }
        .sm-page .sm-table td { padding: 0.3rem 0.75rem 0.3rem 0; border-bottom: 1px solid var(--border-color); }
        .sm-page .sm-link { color: var(--text-primary); }
        .sm-page .sm-actions { display: flex; gap: 0.4rem; }
        .sm-page .sm-editCard { border-color: var(--accent-primary); margin: 0.5rem 0; }
      `}</style>
    </div>
  );
}
