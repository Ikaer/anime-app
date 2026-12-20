import { useCallback, useEffect, useState } from 'react';
import { useI18n, useT, type TranslationKey } from '@/lib/i18n';
import type { MarkAllPlan, MarkAllWhen, StripEpisode } from '@/lib/domain/episodeStrip';
import type { AiringEpisode } from '@/lib/domain/airing';
import styles from './EpisodeStrip.module.css';

/**
 * SIMKL's row of episode ticks, on the detail page — it replaced the progress
 * number field. A pill is ticked when it is at or under the progress or when a
 * reporter logged it (`domain/episodeStrip.ts`); a click ticks (a scrobble
 * dated now, the same door as Plex) or unticks it. « Tout marquer vu » ticks
 * every aired episode, by default logging each at its air date (counted, then
 * confirmed — tv-show-app's bulk mark), or « sans date » on the progress alone.
 * Everything goes through `…/episodes`, then `onWritten` re-reads the page's
 * personal state.
 *
 * Long runs are paged by `PAGE` pills, opening on the page that holds the next
 * episode to watch, so One Piece does not draw 1,100 circles.
 */
const PAGE = 50;

interface StripData {
  episodes: StripEpisode[];
  aired: number | null;
  total: number | null;
  next: AiringEpisode | null;
  lastAiredAt: number | null;
  progress: number;
}

export default function EpisodeStrip({ animeId, onWritten }: { animeId: string; onWritten: () => void }) {
  const t = useT();
  const { lang } = useI18n();
  const locale = lang === 'en' ? 'en-GB' : 'fr-FR';
  const [data, setData] = useState<StripData | null>(null);
  const [page, setPage] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [when, setWhen] = useState<MarkAllWhen>('airDate');
  // The clock the countdown reads, taken when the data lands (render stays pure).
  const [loadedAt, setLoadedAt] = useState(0);

  const load = useCallback(async () => {
    const res = await fetch(`/api/anime/animes/${animeId}/episodes`);
    if (!res.ok) { setError(t('episodes.loadFailed')); return; }
    setData(await res.json());
    setLoadedAt(Date.now());
  }, [animeId, t]);
  useEffect(() => { load(); }, [load]);

  const post = async (body: Record<string, unknown>) => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/anime/animes/${animeId}/episodes`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) setError(json.error ?? t('personalEdit.writeFailed'));
      await load();
      onWritten();
    } finally {
      setBusy(false);
    }
  };

  /** « Tout marquer vu »: at air date, the plan is counted first and confirmed. */
  const markAll = async () => {
    if (when === 'undated') { post({ all: true, when }); return; }
    setBusy(true);
    setError(null);
    let plan: MarkAllPlan;
    try {
      const res = await fetch(`/api/anime/animes/${animeId}/episodes`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ all: true, when, dryRun: true }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) { setError(json.error ?? t('personalEdit.writeFailed')); return; }
      plan = json;
    } finally {
      setBusy(false);
    }
    const { events, undated } = plan;
    if (events.length || undated) {
      const date = (iso: string) => new Date(iso).toLocaleDateString(locale, { day: 'numeric', month: 'short', year: 'numeric' });
      const from = events.length ? date(events[0].at) : '';
      const to = events.length ? date(events[events.length - 1].at) : '';
      const range = from === to ? from : `${from} → ${to}`;
      const n = events.length + undated;
      const message = !events.length
        ? t('episodes.markAllConfirmUndated')
        : undated
          ? t('episodes.markAllConfirmMixed', { n, dated: events.length, range })
          : n === 1
            ? t('episodes.markAllConfirmOne', { ep: events[0].episode, date: range })
            : t('episodes.markAllConfirm', { n, range });
      if (!window.confirm(message)) return;
    }
    post({ all: true, when });
  };

  if (!data) return <div className={styles.info}>{error ?? t('common.loading')}</div>;

  const eps = data.episodes;
  const watchedCount = eps.filter(e => e.watched).length;
  const firstUnwatched = eps.find(e => !e.watched && e.aired)?.episode ?? eps.length;
  const pages = Math.max(1, Math.ceil(eps.length / PAGE));
  const current = page ?? Math.min(pages - 1, Math.floor((Math.max(firstUnwatched, 1) - 1) / PAGE));
  const shown = eps.slice(current * PAGE, current * PAGE + PAGE);

  const day = (sec: number) => new Date(sec * 1000).toLocaleDateString(locale, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  const short = (iso: string) => new Date(iso).toLocaleString(locale, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  const inDays = data.next ? Math.max(0, Math.ceil((data.next.airingAt * 1000 - loadedAt) / 86400000)) : null;

  const tip = (e: StripEpisode): string => {
    const parts = [t('episodes.ep', { n: e.episode })];
    if (e.lastWatched) parts.push(t('episodes.watchedOn', { date: short(e.lastWatched.at), source: t(`activity.source.${e.lastWatched.source}` as TranslationKey) }));
    else if (e.watched) parts.push(t('episodes.watchedUndated'));
    if (e.airingAt) parts.push(t(e.aired ? 'episodes.airedOn' : 'episodes.airsOn', { date: day(e.airingAt) }));
    return parts.join(' — ');
  };

  const click = (e: StripEpisode) => {
    if (!e.aired && !e.watched) return;
    if (!e.watched) { post({ mark: e.episode }); return; }
    // Unticking under the progress brings it DOWN to N − 1: say so when that
    // drops more than the episode clicked.
    if (e.episode < data.progress && !window.confirm(t('episodes.unmarkConfirm', { n: e.episode, progress: e.episode - 1 }))) return;
    post({ unmark: e.episode });
  };

  return (
    <div className={styles.strip}>
      <div className={styles.info}>
        <span><span className={styles.count}>{watchedCount}</span> / {data.total ?? data.aired ?? '?'} {t('episodes.watched')}</span>
        {data.lastAiredAt && <span>{t('episodes.lastAired', { date: day(data.lastAiredAt) })}</span>}
        {data.next && inDays !== null && (
          <span>{t(inDays === 0 ? 'episodes.nextToday' : 'episodes.nextIn', { n: data.next.episode, days: inDays })}</span>
        )}
      </div>

      {eps.length === 0
        ? <div className={styles.info}>{t('episodes.none')}</div>
        : (
          <div className={styles.grid}>
            {shown.map(e => (
              <button
                key={e.episode}
                type="button"
                disabled={busy}
                title={tip(e)}
                className={`${styles.ep} ${e.watched ? styles.watched : !e.aired ? styles.future : ''}`}
                onClick={() => click(e)}
              >
                {e.episode}
              </button>
            ))}
          </div>
        )}

      {pages > 1 && (
        <div className={styles.nav}>
          <button type="button" className={styles.link} disabled={current === 0} onClick={() => setPage(current - 1)}>‹</button>
          <span>{current * PAGE + 1}–{Math.min(eps.length, current * PAGE + PAGE)} / {eps.length}</span>
          <button type="button" className={styles.link} disabled={current >= pages - 1} onClick={() => setPage(current + 1)}>›</button>
        </div>
      )}

      <div className={styles.actions}>
        <span className={styles.markAll}>
          <button type="button" className={styles.link} disabled={busy || !data.aired} onClick={markAll}>
            {t('episodes.markAll')}
          </button>
          <select
            className={styles.when}
            value={when}
            disabled={busy || !data.aired}
            aria-label={t('episodes.markAllWhen')}
            onChange={e => setWhen(e.target.value as MarkAllWhen)}
          >
            <option value="airDate">{t('episodes.whenAirDate')}</option>
            <option value="undated">{t('episodes.whenUndated')}</option>
          </select>
        </span>
        <button
          type="button"
          className={styles.link}
          disabled={busy || watchedCount === 0}
          onClick={() => { if (window.confirm(t('episodes.unmarkAllConfirm'))) post({ none: true }); }}
        >
          {t('episodes.unmarkAll')}
        </button>
        {error && <span className={styles.error}>{error}</span>}
      </div>
    </div>
  );
}
