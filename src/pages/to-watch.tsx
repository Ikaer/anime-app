/**
 * `/to-watch` — « À regarder », the daily page that replaces SIMKL's dashboard:
 * episodes out and not watched, what airs next, what was watched last. A view
 * over `GET /api/anime/watch-queue` (`domain/watchQueue.ts` has the rules).
 *
 * The one write is « Vu l'ép. N », the same click as a tick on the detail
 * page's episode strip (`POST …/episodes {mark}` → `scrobble()`), so a viewing
 * nothing reported (another site, the TV) is one click here. « Suites à
 * commencer » offers the same click on episode 1 of a sequel — SIMKL flipped
 * those to "watching" on its own; here nothing is written until the click.
 * « Tu l'as repris ? », first when present, is the other write: a reporter saw
 * an episode of a DROPPED title, and the owner says whether that was a resume
 * (`domain/resumePrompts.ts`) — nothing reached a provider until they answer.
 *
 * A film is offered on its HOME release, not its cinema one; until then it sits
 * folded in « Films en attente » (`domain/filmReleases.ts`).
 *
 * Client-fetched: the page is small and every click changes it.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import Head from 'next/head';
import Link from 'next/link';
import { useI18n, useT, type TranslationKey } from '@/lib/i18n';
import type { QueueItem, RecentItem, SequelItem, UpcomingItem, WaitingFilm } from '@/lib/domain/watchQueue';
import type { HomeRelease } from '@/lib/domain/filmReleases';
import type { ResumeQuestion } from '@/lib/domain/resumePrompts';

type Face = { title?: string; picture?: string; mediaType?: string };
interface QueueResponse {
  toWatch: (QueueItem & Face)[];
  unknown: (QueueItem & Face)[];
  caughtUp: number;
  upcoming: (UpcomingItem & Face)[];
  recentlyWatched: (RecentItem & Face)[];
  sequels: (SequelItem & Face & { afterTitle?: string })[];
  waitingFilms: (WaitingFilm & Face)[];
  resume: (ResumeQuestion & Face)[];
  airingFetchedAt: number | null;
}

/** Local-midnight key, so the calendar groups by the reader's day. */
function dayKey(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

export default function ToWatchPage() {
  const t = useT();
  const { lang } = useI18n();
  const locale = lang === 'en' ? 'en-GB' : 'fr-FR';
  const [data, setData] = useState<QueueResponse | null>(null);
  const [loadedAt, setLoadedAt] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    const res = await fetch('/api/anime/watch-queue');
    setData(await res.json());
    setLoadedAt(Date.now());
  }, []);
  useEffect(() => { load(); }, [load]);

  const mark = async (item: { id: string; title?: string; mediaType?: string }, episode: number) => {
    setBusy(item.id);
    setNotice(null);
    try {
      const res = await fetch(`/api/anime/animes/${item.id}/episodes`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mark: episode }),
      });
      const json = await res.json().catch(() => ({}));
      setNotice(res.ok
        ? t(item.mediaType === 'movie' ? 'toWatch.filmMarked' : 'toWatch.marked', { title: item.title ?? item.id, n: episode })
        : (json.error ?? t('personalEdit.writeFailed')));
      await load();
    } finally {
      setBusy(null);
    }
  };

  const answer = async (item: { id: string; title?: string }, resumed: boolean) => {
    setBusy(item.id);
    setNotice(null);
    try {
      const res = await fetch(`/api/anime/animes/${item.id}/resume-prompt`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ resumed }),
      });
      const json = await res.json().catch(() => ({}));
      const failed = Object.entries((json.outcomes ?? {}) as Record<string, { ok?: boolean }>)
        .filter(([, o]) => o && o.ok === false).map(([p]) => p);
      const title = item.title ?? item.id;
      setNotice(!res.ok
        ? (json.error ?? t('personalEdit.writeFailed'))
        : `${t(resumed ? 'toWatch.resumedYes' : 'toWatch.resumedNo', { title })}${failed.length ? ` ${t('toWatch.resumeFailed', { providers: failed.join(', ') })}` : ''}`);
      await load();
    } finally {
      setBusy(null);
    }
  };

  const refreshAiring = async () => {
    setRefreshing(true);
    try {
      await fetch('/api/anime/anilist/airing-refresh', { method: 'POST' });
      await load();
    } finally {
      setRefreshing(false);
    }
  };

  const ago = (ms: number) => {
    const h = Math.round((loadedAt - ms) / 3600000);
    return h < 1 ? t('toWatch.agoNow') : h < 48 ? t('toWatch.agoHours', { n: h }) : t('toWatch.agoDays', { n: Math.round(h / 24) });
  };
  /** `inline` = inside a sentence, so « aujourd’hui » rather than a heading's « Aujourd’hui ». */
  const fmtDay = (ms: number, inline = false) => {
    if (dayKey(ms) === dayKey(loadedAt)) return t(inline ? 'toWatch.todayInline' : 'activity.today');
    if (dayKey(ms) === dayKey(loadedAt + 86400000)) return t(inline ? 'toWatch.tomorrowInline' : 'toWatch.tomorrow');
    return new Date(ms).toLocaleDateString(locale, { weekday: 'long', day: 'numeric', month: 'long' });
  };
  const fmtTime = (ms: number) => new Date(ms).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });

  /** A date at the precision it has: « 24 mars 2027 », « mars 2027 », « 2027 ». */
  const fmtDate = (date: string) => new Date(date).toLocaleDateString(locale, {
    timeZone: 'UTC', year: 'numeric',
    ...(date.length >= 7 ? { month: 'long' } : {}),
    ...(date.length >= 10 ? { day: 'numeric' } : {}),
  });
  const country = (code: string) => {
    try { return new Intl.DisplayNames([locale], { type: 'region' }).of(code) ?? code; } catch { return code; }
  };
  const past = (date: string) => date.length >= 10 && Date.parse(date) <= loadedAt;

  const filmLine = (film: NonNullable<QueueItem['film']>) => {
    const { platforms, release } = film;
    if (platforms?.length) return t('toWatch.filmOn', { platforms: platforms.slice(0, 3).join(', ') });
    if (!release) return '';
    return t(release.kind === 'digital' ? 'toWatch.filmDigital' : 'toWatch.filmPhysical', { country: country(release.country) });
  };
  const homeLine = (home: HomeRelease) =>
    t(home.kind === 'digital' ? 'toWatch.waitingDigital' : 'toWatch.waitingPhysical', { country: country(home.country), when: fmtDate(home.date) });
  const waitingLine = (f: WaitingFilm) => {
    const parts = [
      f.home ? homeLine(f.home) : '',
      f.cinemaFr ? t(past(f.cinemaFr) ? 'toWatch.waitingCinemaFrPast' : 'toWatch.waitingCinemaFr', { when: fmtDate(f.cinemaFr) }) : '',
    ].filter(Boolean);
    if (parts.length) return parts.join(' · ');
    if (!f.startDate) return t('toWatch.waitingUnknown');
    return t(past(f.startDate) ? 'toWatch.waitingJapanPast' : 'toWatch.waitingJapan', { when: fmtDate(f.startDate) });
  };

  const calendar = useMemo(() => {
    const out: { key: string; at: number; items: (UpcomingItem & Face)[] }[] = [];
    for (const u of data?.upcoming ?? []) {
      const ms = u.airingAt * 1000;
      const last = out[out.length - 1];
      if (last && last.key === dayKey(ms)) last.items.push(u);
      else out.push({ key: dayKey(ms), at: ms, items: [u] });
    }
    return out;
  }, [data]);

  const poster = (f: Face, id: string) => (
    <Link className="wq-poster" href={`/anime/${id}`}>
      {f.picture ? <img src={f.picture} alt="" loading="lazy" /> : <span className="wq-noimg" />}
    </Link>
  );

  return (
    <div className="wq-page">
      <Head><title>{t('toWatch.pageTitle')}</title></Head>
      <div className="wq-head">
        <h1>{t('nav.toWatch')}</h1>
        {data && (
          <span className="wq-muted">
            {data.airingFetchedAt ? t('toWatch.airingAge', { ago: ago(data.airingFetchedAt) }) : t('toWatch.airingNever')}
          </span>
        )}
        <button className="wq-btn secondary" disabled={refreshing} onClick={refreshAiring}>
          {refreshing ? t('toWatch.refreshing') : t('toWatch.refresh')}
        </button>
      </div>
      {notice && <p className="wq-notice">{notice}</p>}
      {!data && <p className="wq-muted">{t('common.loading')}</p>}

      {data && (
        <div className="wq-cols">
          <div className="wq-main">
            {data.resume.length > 0 && (
              <section className="wq-resume">
                <h2>{t('toWatch.resume')} <span className="wq-count">{data.resume.length}</span></h2>
                <p className="wq-muted">{t('toWatch.resumeHint')}</p>
                {data.resume.map(item => {
                  const from = item.episodes[0];
                  const to = item.episodes[item.episodes.length - 1];
                  const when = fmtDay(Date.parse(item.at), true);
                  return (
                    <div key={item.id} className="wq-card">
                      {poster(item, item.id)}
                      <div className="wq-body">
                        <Link className="wq-title" href={`/anime/${item.id}`}>{item.title ?? item.id}</Link>
                        <span className="wq-muted">
                          {item.numEpisodes
                            ? t('toWatch.resumeDropped', { progress: item.progress, total: item.numEpisodes })
                            : t('toWatch.resumeDroppedNoTotal', { progress: item.progress })}
                        </span>
                        <span className="wq-muted">
                          {from === to
                            ? t('toWatch.resumeSeen', { n: to, when })
                            : t('toWatch.resumeSeenRange', { from, to, when })}
                          {` · ${t(`activity.source.${item.source}` as TranslationKey)}`}
                        </span>
                      </div>
                      <div className="wq-actions">
                        <button className="wq-btn" disabled={busy === item.id} onClick={() => answer(item, true)}>
                          {t('toWatch.resumeYes')}
                        </button>
                        <button className="wq-btn secondary" disabled={busy === item.id} onClick={() => answer(item, false)}>
                          {t('toWatch.resumeNo')}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </section>
            )}

            <h2>{t('toWatch.out')} <span className="wq-count">{data.toWatch.length}</span></h2>
            {data.toWatch.length === 0 && <p className="wq-muted">{t('toWatch.outEmpty')}</p>}
            {data.toWatch.map(item => (
              <div key={item.id} className="wq-card">
                {poster(item, item.id)}
                <div className="wq-body">
                  <Link className="wq-title" href={`/anime/${item.id}`}>{item.title ?? item.id}</Link>
                  <span className="wq-muted">
                    {item.premiere && <span className="wq-badge">{t('toWatch.premiere')}</span>}
                    {item.film ? filmLine(item.film) : (
                      <>
                        {t('toWatch.progress', { progress: item.progress, aired: item.aired ?? '?' })}
                        {item.numEpisodes ? ` / ${item.numEpisodes}` : ''}
                        {item.behind && item.behind > 1 ? ` · ${t('toWatch.behind', { n: item.behind })}` : ''}
                      </>
                    )}
                  </span>
                  <span className="wq-muted">
                    {item.lastAiredAt ? t(item.film ? 'toWatch.filmSince' : 'toWatch.lastAired', { when: fmtDay(item.lastAiredAt * 1000, true) }) : ''}
                    {item.next ? ` · ${t('toWatch.nextAir', { n: item.next.episode, when: fmtDay(item.next.airingAt * 1000, true) })}` : ''}
                  </span>
                </div>
                <button className="wq-btn" disabled={busy === item.id} onClick={() => mark(item, item.progress + 1)}>
                  {item.film ? t('toWatch.filmSeen') : t('toWatch.markNext', { n: item.progress + 1 })}
                </button>
              </div>
            ))}

            {data.sequels.length > 0 && (
              <>
                <h2>{t('toWatch.sequels')} <span className="wq-count">{data.sequels.length}</span></h2>
                <p className="wq-muted">{t('toWatch.sequelsHint')}</p>
                {data.sequels.map(item => (
                  <div key={item.id} className="wq-card small">
                    {poster(item, item.id)}
                    <div className="wq-body">
                      <Link className="wq-title" href={`/anime/${item.id}`}>{item.title ?? item.id}</Link>
                      <span className="wq-muted">
                        {t('toWatch.sequelAfter', { title: item.afterTitle ?? item.afterId })}
                        {item.aired ? ` · ${t('toWatch.sequelAired', { n: item.aired })}` : ''}
                      </span>
                    </div>
                    <button className="wq-btn secondary" disabled={busy === item.id} onClick={() => mark(item, 1)}>
                      {item.mediaType === 'movie' ? t('toWatch.filmSeen') : t('toWatch.markNext', { n: 1 })}
                    </button>
                  </div>
                ))}
              </>
            )}
            {data.waitingFilms.length > 0 && (
              <details className="wq-waiting">
                <summary>{t('toWatch.waiting')} <span className="wq-count">{data.waitingFilms.length}</span></summary>
                <p className="wq-muted">{t('toWatch.waitingHint')}</p>
                {data.waitingFilms.map(film => (
                  <div key={film.id} className="wq-card small">
                    {poster(film, film.id)}
                    <div className="wq-body">
                      <Link className="wq-title" href={`/anime/${film.id}`}>{film.title ?? film.id}</Link>
                      <span className="wq-muted">{waitingLine(film)}</span>
                    </div>
                  </div>
                ))}
              </details>
            )}
            {data.unknown.length > 0 && (
              <>
                <h2>{t('toWatch.unknown')} <span className="wq-count">{data.unknown.length}</span></h2>
                <p className="wq-muted">{t('toWatch.unknownHint')}</p>
                {data.unknown.map(item => (
                  <div key={item.id} className="wq-card small">
                    {poster(item, item.id)}
                    <div className="wq-body">
                      <Link className="wq-title" href={`/anime/${item.id}`}>{item.title ?? item.id}</Link>
                      <span className="wq-muted">{t('toWatch.progressOnly', { progress: item.progress })}</span>
                    </div>
                    <button className="wq-btn secondary" disabled={busy === item.id} onClick={() => mark(item, item.progress + 1)}>
                      {t('toWatch.markNext', { n: item.progress + 1 })}
                    </button>
                  </div>
                ))}
              </>
            )}
            {data.caughtUp > 0 && <p className="wq-muted wq-caught">{t('toWatch.caughtUp', { n: data.caughtUp })}</p>}
          </div>

          <div className="wq-side">
            <h2>{t('toWatch.upcoming')}</h2>
            {calendar.length === 0 && <p className="wq-muted">{t('toWatch.upcomingEmpty')}</p>}
            {calendar.map(day => (
              <section key={day.key} className="wq-day">
                <h3>{fmtDay(day.at)}</h3>
                {day.items.map(u => (
                  <Link key={`${u.id}-${u.episode}`} className="wq-line" href={`/anime/${u.id}`}>
                    <span className="wq-time">{fmtTime(u.airingAt * 1000)}</span>
                    <span className="wq-lineTitle">{u.title ?? u.id}</span>
                    <span className="wq-muted">{t('activity.episode', { n: u.episode })}</span>
                    {u.status !== 'watching' && <span className="wq-status">{t(`statusShort.${u.status}` as TranslationKey)}</span>}
                  </Link>
                ))}
              </section>
            ))}

            <h2 className="wq-recentHead">
              {t('toWatch.recent')}
              <Link className="wq-more" href="/activity">{t('toWatch.allActivity')}</Link>
            </h2>
            {data.recentlyWatched.slice(0, 8).map(r => (
              <Link key={`${r.id}-${r.at}`} className="wq-line" href={`/anime/${r.id}`}>
                <span className="wq-time">{new Date(r.at).toLocaleDateString(locale, { day: 'numeric', month: 'short' })}</span>
                <span className="wq-lineTitle">{r.title ?? r.id}</span>
                {r.episode ? <span className="wq-muted">{t('activity.episode', { n: r.episode })}</span> : null}
              </Link>
            ))}
          </div>
        </div>
      )}

      {/* Global, hand-scoped under .wq-page: the posters, titles and lines are
          next/link components, which a scoped styled-jsx rule never matches. */}
      <style jsx global>{`
        .wq-page { padding: 1.25rem 1.5rem 3rem; color: var(--text-primary); max-width: 80rem; }
        .wq-page .wq-head { display: flex; align-items: baseline; gap: 1rem; flex-wrap: wrap; margin-bottom: 1rem; }
        .wq-page h1 { margin: 0; font-size: 1.5rem; }
        .wq-page h2 { font-size: 1.05rem; margin: 0.25rem 0 0.75rem; display: flex; align-items: center; gap: 0.5rem; }
        .wq-page h3 { font-size: 0.85rem; margin: 0.9rem 0 0.35rem; color: var(--text-secondary); font-weight: 600; }
        .wq-page h3::first-letter { text-transform: uppercase; }
        .wq-page .wq-muted { color: var(--text-secondary); font-size: 0.82rem; }
        .wq-page .wq-count { font-size: 0.75rem; font-weight: 500; color: var(--text-secondary);
            background: var(--bg-secondary); border-radius: 999px; padding: 0.1rem 0.5rem; }
        .wq-page .wq-notice { background: var(--bg-secondary); border-radius: 6px; padding: 0.5rem 0.75rem; }
        .wq-page .wq-cols { display: grid; grid-template-columns: minmax(0, 1.6fr) minmax(0, 1fr); gap: 2rem; }
        @media (max-width: 900px) { .wq-page .wq-cols { grid-template-columns: 1fr; } }
        .wq-page .wq-card { display: flex; align-items: center; gap: 0.8rem; padding: 0.5rem;
            border-radius: 8px; background: var(--bg-secondary); margin-bottom: 0.5rem; }
        .wq-page .wq-poster { flex: none; display: block; }
        .wq-page .wq-poster img, .wq-page .wq-noimg { width: 48px; height: 68px; object-fit: cover; border-radius: 4px;
            display: block; background: var(--bg-tertiary); }
        .wq-page .wq-card.small .wq-poster img, .wq-page .wq-card.small .wq-noimg { width: 34px; height: 48px; }
        .wq-page .wq-body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 0.15rem; }
        .wq-page .wq-title { color: var(--text-primary); text-decoration: none; font-weight: 600;
            overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .wq-page .wq-title:hover { color: var(--accent-primary); }
        .wq-page .wq-badge { background: #b45309; color: #fff; border-radius: 4px; padding: 0 0.35rem;
            font-size: 0.72rem; margin-right: 0.4rem; }
        .wq-page .wq-btn { background: var(--accent-primary); color: #fff; border: 0; border-radius: 6px;
            padding: 0.4rem 0.8rem; font: inherit; font-size: 0.85rem; cursor: pointer; white-space: nowrap; }
        .wq-page .wq-btn:hover:not(:disabled) { background: var(--accent-hover); }
        .wq-page .wq-btn:disabled { opacity: 0.5; cursor: default; }
        .wq-page .wq-btn.secondary { background: var(--bg-tertiary); color: var(--text-primary); }
        .wq-page .wq-waiting { margin: 1rem 0; }
        .wq-page .wq-waiting summary { font-size: 1.05rem; font-weight: 700; cursor: pointer; }
        .wq-page .wq-caught { margin-top: 1rem; }
        .wq-page .wq-resume { margin-bottom: 1.5rem; }
        .wq-page .wq-actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 0.4rem; }
        .wq-page .wq-line { display: flex; align-items: baseline; gap: 0.6rem; padding: 0.25rem 0.35rem;
            border-radius: 5px; color: var(--text-primary); text-decoration: none; font-size: 0.88rem; }
        .wq-page .wq-line:hover { background: var(--bg-secondary); }
        .wq-page .wq-time { flex: 0 0 3.4rem; color: var(--text-secondary); font-variant-numeric: tabular-nums; font-size: 0.8rem; }
        .wq-page .wq-lineTitle { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .wq-page .wq-status { font-size: 0.7rem; color: var(--text-secondary); background: var(--bg-tertiary);
            border-radius: 999px; padding: 0 0.45rem; }
        .wq-page .wq-recentHead { margin-top: 1.75rem; }
        .wq-page .wq-more { margin-left: auto; font-size: 0.78rem; font-weight: 500; color: var(--text-secondary); }
      `}</style>
    </div>
  );
}
