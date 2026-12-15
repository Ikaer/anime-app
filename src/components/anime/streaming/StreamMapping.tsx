/**
 * Confirming which title a streaming-site season is — the card and editor that
 * `/stream-mappings` and `/activity` both render, so a held episode can be
 * confirmed where it is noticed. Writes through
 * `POST /api/anime/extension/mappings`, which replays the held episodes.
 */
import { useEffect, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useT, useI18n, type TranslationKey } from '@/lib/i18n';
import type { StreamPendingEntry } from '@/lib/domain/streamMapping';
import type { ScrobbleRejectCode } from '@/lib/domain/watchLog';
import styles from './StreamMapping.module.css';

export interface Candidate {
  id: string;
  title: string;
  year?: number;
  mediaType?: string;
  poster?: string;
  status: string | null;
  numEpisodes: number | null;
  /** Nothing of it has aired yet (absent on a free-search hit). */
  unaired?: boolean;
}

/** The confirmation's refusal, said here rather than in the route's English. */
const REJECT_KEY = {
  invalid: 'streamMap.rejectInvalid',
  pastCount: 'streamMap.rejectPastCount',
  notAired: 'streamMap.rejectNotAired',
  notStarted: 'streamMap.rejectNotStarted',
} satisfies Record<ScrobbleRejectCode, TranslationKey>;

export type PendingRow = StreamPendingEntry & { suggestedOffset: number; candidates: Candidate[] };

export const SITE_LABEL: Record<string, string> = { crunchyroll: 'Crunchyroll', adn: 'ADN' };

/** « Série — Saison », unless the season already names the series (or is it). */
export function siteHeading(seriesTitle?: string, seasonTitle?: string, fallback = ''): string {
  const series = seriesTitle ?? '';
  const season = seasonTitle ?? '';
  if (!season || season === series) return series || fallback;
  if (series && !season.toLowerCase().includes(series.toLowerCase())) return `${series} — ${season}`;
  return season;
}

/**
 * The title + offset editor. `baseEpisode` is the site episode the preview
 * renumbers: the first held one, or for an edit the one the current offset maps
 * to episode 1.
 */
export function MappingEditor({ mappingKey, initialCandidates, initialChosenId, initialOffset, baseEpisode, saveLabel, onSaved, children }: {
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
  // Never pre-select an unaired title: it is ranked last, so this only matters
  // when every candidate is one — and then the owner should search, not click.
  const [chosen, setChosen] = useState<Candidate | null>(
    initialCandidates.find(c => c.id === initialChosenId) ?? initialCandidates.find(c => !c.unaired) ?? null);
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
      if (!res.ok) {
        const key = REJECT_KEY[json.code as ScrobbleRejectCode] as TranslationKey | undefined;
        throw new Error(key
          ? t(key, { site: json.episode, local: json.local, limit: json.limit ?? '?', title: chosen.title })
          : json.error ?? `HTTP ${res.status}`);
      }
      onSaved(chosen.title, (json.replayed ?? []).filter((r: { logged?: boolean }) => r.logged).length);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  return (
    <>
      <div className={styles.cands}>
        {candidates.length === 0 && <p className={styles.muted}>{t('streamMap.noCandidates')}</p>}
        {candidates.map(c => (
          <label key={c.id} className={`${styles.cand}${chosen?.id === c.id ? ` ${styles.candOn}` : ''}`}>
            <input type="radio" name={mappingKey} checked={chosen?.id === c.id} onChange={() => setChosen(c)} />
            {c.poster ? <img className={styles.poster} src={c.poster} alt="" /> : <span className={styles.noPoster} />}
            <span className={styles.candText}>
              <span className={styles.candTitle}>{c.title}</span>
              <span className={styles.muted}>
                {[c.year, c.mediaType?.toUpperCase(), c.numEpisodes ? t('streamMap.episodes', { n: c.numEpisodes }) : null,
                  c.unaired ? t('streamMap.unaired') : null,
                  c.status ? t(`status.${c.status}` as TranslationKey) : null].filter(Boolean).join(' · ')}
              </span>
            </span>
            <Link className={styles.open} href={`/anime/${c.id}`} target="_blank">↗</Link>
          </label>
        ))}
      </div>

      <div className={styles.row}>
        <input
          className={`${styles.input} ${styles.grow}`}
          placeholder={t('streamMap.searchPlaceholder')}
          value={query}
          onChange={e => setQuery(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') search(); }}
        />
        <button className={`${styles.btn} ${styles.secondary}`} onClick={search}>{t('streamMap.search')}</button>
      </div>

      <div className={styles.row}>
        <label className={styles.offset}>
          {t('streamMap.offset')}
          <input className={styles.input} type="number" min={0} value={offset}
            onChange={e => setOffset(Math.max(0, parseInt(e.target.value, 10) || 0))} />
        </label>
        <span className={local >= 1 ? styles.muted : styles.error}>
          {local >= 1
            ? t('streamMap.preview', { site: baseEpisode, local, title: chosen?.title ?? '…' })
            : t('streamMap.previewInvalid', { site: baseEpisode })}
        </span>
      </div>

      <div className={styles.row}>
        <button className={styles.btn} disabled={!chosen || busy || local < 1} onClick={save}>{saveLabel}</button>
        {children}
        {error && <span className={styles.error}>{error}</span>}
      </div>
    </>
  );
}

/**
 * One season waiting for the owner. `collapsed` starts with the editor folded
 * behind « Confirmer… » — /activity lists these above the feed, where a wall
 * of open editors would push the history off screen.
 */
export function PendingCard({ p, onDone, collapsed = false }: {
  p: PendingRow;
  onDone: (message: string) => void;
  collapsed?: boolean;
}) {
  const t = useT();
  const { lang } = useI18n();
  const [open, setOpen] = useState(!collapsed);
  const dismiss = async () => {
    if (!window.confirm(t('streamMap.dismissConfirm', { count: p.items.length }))) return;
    await fetch(`/api/anime/extension/mappings?pending=${encodeURIComponent(p.key)}`, { method: 'DELETE' });
    onDone(t('streamMap.dismissed'));
  };
  const when = (iso: string) => new Date(iso).toLocaleString(lang === 'en' ? 'en-GB' : 'fr-FR', {
    day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
  });
  const items = [...p.items].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));

  return (
    <article className={styles.card}>
      <header className={styles.cardHead}>
        <div className={styles.cardHeadRow}>
          <h2 className={styles.cardTitle}>{siteHeading(p.seriesTitle, p.seasonTitle, p.key)}</h2>
          {!open && (
            <button className={styles.btn} onClick={() => setOpen(true)}>{t('streamMap.confirmOpen')}</button>
          )}
        </div>
        <span className={styles.muted}>
          {SITE_LABEL[p.site] ?? p.site}
          {p.firstEpisode && p.firstEpisode > 1 ? ` · ${t('streamMap.seasonStarts', { n: p.firstEpisode })}` : ''}
        </span>
        <span className={`${styles.muted} ${styles.held}`}>
          {items.map(i => <span key={`${i.episode}-${i.at}`}>E{i.episode} · {when(i.at)}</span>)}
        </span>
      </header>
      {open && (
        <MappingEditor
          mappingKey={p.key}
          initialCandidates={p.candidates}
          initialOffset={p.suggestedOffset}
          baseEpisode={Math.min(...p.items.map(i => i.episode))}
          saveLabel={t('streamMap.confirm')}
          onSaved={(title, count) => onDone(t('streamMap.confirmed', { title, count }))}
        >
          <button className={`${styles.btn} ${styles.secondary}`} onClick={dismiss}>{t('streamMap.dismiss')}</button>
          {collapsed && (
            <button className={`${styles.btn} ${styles.secondary}`} onClick={() => setOpen(false)}>{t('streamMap.cancel')}</button>
          )}
        </MappingEditor>
      )}
    </article>
  );
}

/**
 * Correcting a confirmed mapping. Its candidates are asked for on open; the
 * current title is kept first even when the search no longer ranks it.
 */
export function EditMapping({ m, onDone, onCancel }: {
  m: { key: string; canonicalId: string; offset: number; seriesTitle?: string; seasonTitle?: string; title: string | null; poster?: string };
  onDone: (message: string) => void;
  onCancel: () => void;
}) {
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
          ?? { id: m.canonicalId, title: m.title ?? m.canonicalId, poster: m.poster, status: null, numEpisodes: null };
        setCandidates([current, ...found.filter(c => c.id !== m.canonicalId)]);
      });
    return () => { live = false; };
  }, [m.key, m.canonicalId, m.title, m.poster]);

  return (
    <article className={`${styles.card} ${styles.editCard}`}>
      <header className={styles.cardHead}>
        <h2 className={styles.cardTitle}>{siteHeading(m.seriesTitle, m.seasonTitle, m.key)}</h2>
        <span className={styles.muted}>{t('streamMap.editNote')}</span>
      </header>
      {!candidates
        ? <p className={styles.muted}>{t('streamMap.loading')}</p>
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
            <button className={`${styles.btn} ${styles.secondary}`} onClick={onCancel}>{t('streamMap.cancel')}</button>
          </MappingEditor>
        )}
    </article>
  );
}
