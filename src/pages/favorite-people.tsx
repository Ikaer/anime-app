/**
 * /favorite-people — « Mes personnes favorites ».
 *
 * One block per favourite person (`user/person_favorites.json`): who they are,
 * what they are starred for (a voice, or a staff craft — the KIND), how much of
 * their work you have seen, and the leads you have not — the question a
 * favourite actually asks ("what is she scoring / leading that I haven't
 * watched?"). Starring happens on /credits/seiyuu/[id] and /credits/staff/[id];
 * this page can unstar, so the list it shows is also where it is pruned.
 *
 * **The kind filter (`k`, comma-separated) narrows the whole page**: the person
 * blocks AND « Où plusieurs se croisent ». It is a URL key read server-side,
 * not a client filter over the rendered rows, because a crossing row is
 * computed over its people — its face, its lead count and its order all change
 * when a kind drops out, and filtering finished rows would show a row ranked
 * for a casting the reader just excluded.
 *
 * Reads the same `getFavPeopleIndex()` the rankers do, inverted per person, so
 * a title counts here exactly when it counts there. A favourite seiyuu whose
 * filmography has not landed yet is `pending` — its numbers then cover ~your
 * own list only, and the block says so rather than looking thin.
 *
 * SSR with no API route, like /franchise/[id]: the inversion is O(index) on the
 * server and only a lean projection crosses the wire.
 */
import Head from 'next/head';
import Link from 'next/link';
import { useRouter } from 'next/router';
import type { GetServerSideProps } from 'next';
import { useState } from 'react';
import { getAnimeForDisplay, getAllAnilistCast, getAllAnilistSeiyuu } from '@/lib/store';
import { getFavPeopleIndex, getPersonFavorites } from '@/lib/reco/personFavorites';
import { PERSON_KINDS, isPersonKind, hitsOfKinds, type PersonKind } from '@/lib/reco/favPeople';
import { findCrossings, type CrossingCandidate } from '@/lib/reco/favPeopleCrossings';
import { SEEN_STATUSES, isPrematureSequel } from '@/lib/reco/scoring';
import { isUnseenCandidate } from '@/lib/reco/affinity';
import { getIgnoredIdSet } from '@/lib/reco/ignored';
import { buildRelationIndex } from '@/lib/domain/relations';
import { getFranchiseIndex } from '@/lib/domain/franchise';
import { getEffectiveStatus, getEffectiveScore, getPrimaryTitle } from '@/lib/domain/animeUtils';
import { getTitleLanguage } from '@/lib/config/settings';
import { usePersonFavorites } from '@/hooks/usePersonFavorites';
import { useT, type TranslationKey } from '@/lib/i18n';

/** How many unseen leads each block shows before linking out. */
const MAX_TODO = 10;
/** Crossing rows shown before « Voir tout ». */
const CROSSINGS_FOLD = 12;

interface CrossingRow {
  id: string;
  title: string;
  image: string | null;
  year: string | null;
  mediaType: string | null;
  mean: number | null;
  others: number;
  sequel: boolean;
  people: { id: number; name: string; kind: PersonKind; lead: boolean; detail: string | null }[];
}

interface FavTitle {
  id: string;
  title: string;
  image: string | null;
  lead: boolean;
  detail: string[];
  status: string | null;
  score: number | null;
  startDate: string | null;
}

interface FavBlock {
  id: number;
  name: string;
  nameNative: string | null;
  image: string | null;
  kinds: PersonKind[];
  pending: boolean;
  /** False when the stored filmography was cut at its page cap. */
  complete: boolean;
  total: number;
  seen: number;
  completed: number;
  /** Mean of your scores over their titles you rated, one decimal. */
  meanScore: number | null;
  /** Unseen leads, newest first (unaired included — announcements are the point). */
  todo: FavTitle[];
  todoTotal: number;
}

interface Props {
  blocks: FavBlock[];
  crossings: CrossingRow[];
  /** The kinds carried by at least one favourite — the filter offers these only. */
  availableKinds: PersonKind[];
  /** The active filter; empty = every kind. */
  kinds: PersonKind[];
}

/** Where a person's filmography lives: a seiyuu page reads voices, a staff page production credits. */
const personHref = (id: number, kind: PersonKind) => `/credits/${kind === 'seiyuu' ? 'seiyuu' : 'staff'}/${id}`;

export default function FavoritePeoplePage({ blocks, crossings, availableKinds, kinds }: Props) {
  const t = useT();
  const router = useRouter();
  const favs = usePersonFavorites();
  const [allCrossings, setAllCrossings] = useState(false);
  const kindLabel = (k: PersonKind) => (k === 'seiyuu' ? t('people.kind.seiyuu') : t(`reco.source.${k}.label` as TranslationKey));

  const setKinds = (next: PersonKind[]) => {
    const query = { ...router.query };
    if (next.length) query.k = next.join(','); else delete query.k;
    void router.push({ pathname: router.pathname, query });
  };
  const toggleKind = (k: PersonKind) => setKinds(kinds.includes(k) ? kinds.filter(x => x !== k) : [...kinds, k]);

  // An unstar here drops that person from the rows at once; a row left with
  // fewer than two people is no longer a crossing.
  const liveCrossings = (favs.loaded
    ? crossings
      .map(c => ({ ...c, people: c.people.filter(p => favs.isFavorite(p.id, p.kind)) }))
      .filter(c => c.people.length >= 2)
    : crossings);
  const shownCrossings = allCrossings ? liveCrossings : liveCrossings.slice(0, CROSSINGS_FOLD);
  // Once the client store has loaded, it is the truth: an unstar here removes
  // the block at once instead of waiting for a reload.
  const shown = favs.loaded ? blocks.filter(b => favs.isFavorite(b.id)) : blocks;

  return (
    <div className="fav-page">
      <Head>
        <title>{t('favorites.pageTitle')}</title>
      </Head>

      <header className="fav-head">
        <div>
          <h1>{t('favorites.heading')}</h1>
          <p className="sub">{t('favorites.sub')}</p>
        </div>
        {shown.length > 0 && (
          <Link className="all-link" href="/?fv=1">{t('favorites.allTitles')}</Link>
        )}
      </header>

      {availableKinds.length > 1 && (
        <div className="kinds" role="group" aria-label={t('favorites.kindFilter')}>
          <span className="label">{t('favorites.kindFilter')}</span>
          <button type="button" className={`kind${kinds.length === 0 ? ' on' : ''}`} aria-pressed={kinds.length === 0} onClick={() => setKinds([])}>
            {t('favorites.kindAll')}
          </button>
          {availableKinds.map(k => (
            <button key={k} type="button" className={`kind${kinds.includes(k) ? ' on' : ''}`} aria-pressed={kinds.includes(k)} onClick={() => toggleKind(k)}>
              {kindLabel(k)}
            </button>
          ))}
        </div>
      )}

      {shown.length === 0 && <p className="empty">{t('favorites.empty')}</p>}

      {liveCrossings.length > 0 && (
        <section className="block">
          <div>
            <h2 className="cross-title">{t('favorites.crossHeading', { count: liveCrossings.length })}</h2>
            <p className="sub">{t('favorites.crossSub')}</p>
          </div>
          <div className="cross-grid">
            {shownCrossings.map(c => (
              <div key={c.id} className="cross">
                <Link className="cross-poster" href={`/anime/${c.id}`}>
                  {c.image
                    // eslint-disable-next-line @next/next/no-img-element
                    ? <img src={c.image} alt={c.title} loading="lazy" />
                    : <span className="poster-fallback" />}
                </Link>
                <div className="cross-body">
                  <Link className="cross-name" href={`/anime/${c.id}`}>{c.title}</Link>
                  <span className="card-meta">
                    {[c.year, c.mediaType ? c.mediaType.toUpperCase() : null].filter(Boolean).join(' · ')}
                    {c.mean !== null && <> · ★ {c.mean.toFixed(2)}</>}
                  </span>
                  {(c.sequel || c.others > 0) && (
                    <span className="note">
                      {c.sequel && t('favorites.crossSequel')}
                      {c.sequel && c.others > 0 && ' · '}
                      {c.others > 0 && (
                        <Link className="to-franchise" href={`/franchise/${c.id}`}>
                          {t(c.others === 1 ? 'favorites.crossOthersOne' : 'favorites.crossOthers', { count: c.others })}
                        </Link>
                      )}
                    </span>
                  )}
                  <ul className="people">
                    {c.people.map(p => (
                      <li key={p.id} className={p.lead ? 'lead' : ''}>
                        <Link className="person" href={personHref(p.id, p.kind)}>{p.name}</Link>
                        {p.detail && <span className="as"> · {p.detail}</span>}
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            ))}
          </div>
          {liveCrossings.length > CROSSINGS_FOLD && (
            <button type="button" className="more-btn" onClick={() => setAllCrossings(v => !v)}>
              {allCrossings ? t('favorites.crossLess') : t('favorites.crossAll', { count: liveCrossings.length })}
            </button>
          )}
        </section>
      )}

      {shown.map(b => (
        <section key={b.id} className="block">
          <div className="who">
            {b.image
              // eslint-disable-next-line @next/next/no-img-element
              ? <img className="portrait" src={b.image} alt={b.name} loading="lazy" />
              : <span className="portrait fallback">★</span>}
            <div className="who-text">
              <Link className="name" href={personHref(b.id, b.kinds[0])}>
                <span className="star">★</span> {b.name}
              </Link>
              {b.nameNative && <span className="native">{b.nameNative}</span>}
              <span className="kind-tags">
                {b.kinds.map(k => <span key={k} className="kind-tag">{kindLabel(k)}</span>)}
              </span>
              <span className="stats">
                {t('favorites.counts', { total: b.total, seen: b.seen, completed: b.completed })}
                {b.meanScore !== null && <> · {t('favorites.mean', { mean: b.meanScore.toFixed(1) })}</>}
              </span>
              {b.pending && <span className="note">{t('favorites.pending')}</span>}
              {!b.pending && !b.complete && <span className="note">{t('favorites.incomplete')}</span>}
            </div>
            <button
              type="button"
              className="unfav"
              title={t('credits.unfavorite')}
              onClick={() => void favs.remove(b.id)}
            >
              {t('credits.unfavorite')}
            </button>
          </div>

          <h3 className="todo-head">
            {t('favorites.todoHeading', { count: b.todoTotal })}
          </h3>
          {b.todo.length === 0 ? (
            <p className="empty small">{t('favorites.todoNone')}</p>
          ) : (
            <div className="row">
              {b.todo.map(a => (
                <Link key={a.id} className="card" href={`/anime/${a.id}`} title={a.detail.join(', ')}>
                  {a.image
                    // eslint-disable-next-line @next/next/no-img-element
                    ? <img src={a.image} alt={a.title} loading="lazy" />
                    : <span className="poster-fallback" />}
                  <span className="card-title">{a.title}</span>
                  <span className="card-meta">
                    {a.detail[0] ?? ''}
                    {a.startDate ? ` · ${a.startDate.slice(0, 4)}` : ''}
                  </span>
                  {a.status && (
                    <span className="card-status">{t(`statusShort.${a.status}` as TranslationKey)}</span>
                  )}
                </Link>
              ))}
              {b.todoTotal > b.todo.length && (
                <Link className="card more" href={`${personHref(b.id, b.kinds[0])}?st=not_defined,plan_to_watch`}>
                  +{b.todoTotal - b.todo.length}
                </Link>
              )}
            </div>
          )}
        </section>
      ))}

      <style jsx>{`
        .fav-page { max-width: 1400px; margin: 0 auto; padding: 1rem 1.25rem 3rem;
          display: flex; flex-direction: column; gap: 1rem; }
        .fav-head { display: flex; align-items: flex-end; justify-content: space-between; gap: 1rem; flex-wrap: wrap; }
        h1 { margin: 0; font-size: 1.6rem; color: var(--text-primary); }
        .sub { margin: 4px 0 0; color: var(--text-secondary); font-size: 0.85rem; }
        .empty { color: var(--text-muted); }
        .empty.small { font-size: 0.82rem; margin: 0; }

        .kinds { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
        .kinds .label { color: var(--text-muted); font-size: 0.78rem; margin-right: 2px; }
        .kind { cursor: pointer; font: inherit; font-size: 0.78rem; padding: 2px 10px; border-radius: 999px;
          background: var(--bg-secondary); border: 1px solid var(--border-color); color: var(--text-secondary); }
        .kind:hover { border-color: var(--border-hover); color: var(--text-primary); }
        .kind.on { border-color: #f5c518; color: #f5c518; }
        .kind-tags { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 2px; }
        .kind-tag { font-size: 0.68rem; padding: 0 7px; border-radius: 999px; color: var(--text-secondary);
          background: var(--bg-tertiary); border: 1px solid var(--border-color); }

        /* Classes carried by a next/link are :global() and scoped by hand —
           styled-jsx leaves a className handed to a COMPONENT untouched. */
        .fav-page :global(.all-link) { padding: 0.35rem 0.8rem; border-radius: 999px; text-decoration: none;
          font-size: 0.82rem; background: var(--bg-secondary); border: 1px solid var(--border-color);
          color: var(--text-secondary); }
        .fav-page :global(.all-link):hover { border-color: var(--accent-primary); color: var(--text-primary); }

        .block { background: var(--bg-secondary); border: 1px solid var(--border-color); border-radius: 12px;
          padding: 1rem 1.25rem; display: flex; flex-direction: column; gap: 0.75rem; }
        .who { display: flex; align-items: center; gap: 1rem; }
        .portrait { width: 72px; height: 72px; border-radius: 50%; object-fit: cover; flex: none;
          box-shadow: 0 0 0 2px #f5c518; background: var(--bg-tertiary); }
        .portrait.fallback { display: flex; align-items: center; justify-content: center; color: #f5c518; font-size: 1.6rem; }
        .who-text { display: flex; flex-direction: column; gap: 2px; min-width: 0; flex: 1; }
        .fav-page :global(.name) { color: var(--text-primary); font-size: 1.15rem; font-weight: 600; text-decoration: none; }
        .fav-page :global(.name):hover { text-decoration: underline; }
        .star { color: #f5c518; }
        .native { color: var(--text-muted); font-size: 0.8rem; }
        .stats { color: var(--text-secondary); font-size: 0.82rem; }
        .note { color: var(--text-muted); font-size: 0.75rem; font-style: italic; }
        .unfav { flex: none; cursor: pointer; font: inherit; font-size: 0.72rem; font-weight: 600; padding: 2px 8px;
          border-radius: 999px; color: #f5c518; background: var(--bg-tertiary); border: 1px solid #f5c518; }
        .unfav:hover { color: var(--text-primary); border-color: var(--border-hover); }

        .todo-head { margin: 0; font-size: 0.78rem; text-transform: uppercase; letter-spacing: 0.06em;
          color: var(--text-muted); font-weight: 600; }
        .row { display: grid; grid-template-columns: repeat(auto-fill, minmax(120px, 1fr)); gap: 0.75rem; }
        .row :global(.card) { display: flex; flex-direction: column; gap: 3px; text-decoration: none;
          color: var(--text-primary); min-width: 0; }
        .row :global(.card) img, .row :global(.card) .poster-fallback { width: 100%; aspect-ratio: 2 / 3;
          object-fit: cover; border-radius: 6px; background: var(--bg-tertiary); display: block; }
        .row :global(.card):hover img { outline: 2px solid var(--accent-primary); }
        .card-title { font-size: 0.78rem; line-height: 1.2; overflow: hidden; display: -webkit-box;
          -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
        .card-meta { color: var(--text-muted); font-size: 0.7rem; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
        .card-status { align-self: flex-start; font-size: 0.65rem; padding: 0 6px; border-radius: 999px;
          background: var(--bg-tertiary); color: var(--text-secondary); border: 1px solid var(--border-color); }
        .row :global(.card.more) { align-items: center; justify-content: center; aspect-ratio: 2 / 3;
          border: 1px dashed var(--border-color); border-radius: 6px; color: var(--text-secondary); font-size: 1.1rem; }
        .row :global(.card.more):hover { border-color: var(--accent-primary); color: var(--text-primary); }

        .cross-title { margin: 0; font-size: 1.15rem; color: var(--text-primary); }
        .cross-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(300px, 1fr)); gap: 0.75rem; }
        .cross { display: flex; gap: 0.75rem; min-width: 0; padding: 0.5rem; border-radius: 8px;
          background: var(--bg-tertiary); border: 1px solid var(--border-color); }
        .cross-grid :global(.cross-poster) { flex: none; width: 72px; }
        .cross-grid :global(.cross-poster) img, .cross-grid :global(.cross-poster) .poster-fallback { width: 72px;
          aspect-ratio: 2 / 3; object-fit: cover; border-radius: 6px; display: block; background: var(--bg-secondary); }
        .cross-grid :global(.cross-poster):hover img { outline: 2px solid var(--accent-primary); }
        .cross-body { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
        .cross-grid :global(.cross-name) { color: var(--text-primary); font-size: 0.85rem; font-weight: 600;
          text-decoration: none; line-height: 1.2; }
        .cross-grid :global(.cross-name):hover { text-decoration: underline; }
        .cross-grid :global(.to-franchise) { color: inherit; }
        .cross-grid :global(.to-franchise):hover { color: var(--text-primary); }
        .people { list-style: none; margin: 2px 0 0; padding: 0; display: flex; flex-direction: column; gap: 1px;
          font-size: 0.75rem; color: var(--text-muted); }
        .people li { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
        .people :global(.person) { color: var(--text-secondary); text-decoration: none; }
        .people li.lead :global(.person) { color: #f5c518; font-weight: 600; }
        .people :global(.person):hover { text-decoration: underline; }
        .more-btn { align-self: center; cursor: pointer; font: inherit; font-size: 0.8rem; padding: 0.35rem 0.9rem;
          border-radius: 999px; background: var(--bg-tertiary); border: 1px solid var(--border-color);
          color: var(--text-secondary); }
        .more-btn:hover { border-color: var(--accent-primary); color: var(--text-primary); }
      `}</style>
    </div>
  );
}

export const getServerSideProps: GetServerSideProps<Props> = async (ctx) => {
  const all = getPersonFavorites();
  const availableKinds = PERSON_KINDS.filter(k => all.some(f => f.kinds.includes(k)));
  const raw = typeof ctx.query.k === 'string' ? ctx.query.k.split(',') : [];
  // Only kinds someone carries: a stale `k` naming a kind nobody is starred
  // for would otherwise filter the page to nothing with no visible cause.
  const kinds = raw.filter(isPersonKind).filter(k => availableKinds.includes(k));
  const wanted = kinds.length ? new Set<PersonKind>(kinds) : null;
  const favorites = wanted ? all.filter(f => f.kinds.some(k => wanted.has(k))) : all;
  if (favorites.length === 0) return { props: { blocks: [], crossings: [], availableKinds, kinds } };

  const titleLang = getTitleLanguage();
  const index = getFavPeopleIndex();
  const pending = new Set(index.pending);
  const anySeiyuu = favorites.some(f => f.kinds.includes('seiyuu'));
  const filmographies = anySeiyuu ? getAllAnilistSeiyuu() : {};
  const byId = new Map(getAnimeForDisplay().map(r => [r.id, r]));

  // Invert the per-title index into per-person title lists, under the filter.
  const perStaff = new Map<number, { id: string; lead: boolean; detail: string[] }[]>();
  for (const [animeId, hits] of index.byAnime) {
    for (const hit of hitsOfKinds(hits, wanted)) {
      let list = perStaff.get(hit.staffId);
      if (!list) { list = []; perStaff.set(hit.staffId, list); }
      list.push({ id: animeId, lead: hit.lead, detail: hit.detail });
    }
  }

  // A seiyuu with no filmography yet has no portrait there; the cast slice is
  // read only then, being the bulkiest AniList payload there is. Staff carry
  // no portrait anywhere in the store and fall back to the ★ disc.
  let castFaces: Map<number, { image?: string; nameNative?: string }> | null = null;
  const faceFromCast = (staffId: number) => {
    if (!castFaces) {
      castFaces = new Map();
      const want = new Set(favorites.filter(f => f.kinds.includes('seiyuu') && !filmographies[String(f.id)]).map(f => f.id));
      if (want.size) {
        for (const entry of Object.values(getAllAnilistCast())) {
          for (const ch of entry.characters) {
            for (const va of ch.voiceActors) {
              if (want.has(va.id) && !castFaces.has(va.id)) castFaces.set(va.id, { image: va.image, nameNative: va.nameNative });
            }
          }
        }
      }
    }
    return castFaces.get(staffId);
  };

  const blocks: FavBlock[] = favorites.map(fav => {
    const isVoice = fav.kinds.includes('seiyuu');
    const film = isVoice ? filmographies[String(fav.id)] : undefined;
    const face = film ?? (isVoice ? faceFromCast(fav.id) : undefined);
    const titles: FavTitle[] = [];
    for (const credit of perStaff.get(fav.id) ?? []) {
      const record = byId.get(credit.id);
      if (!record) continue;
      const score = getEffectiveScore(record);
      titles.push({
        id: record.id,
        title: getPrimaryTitle(record, titleLang),
        image: record.catalog.mainPicture?.medium ?? null,
        lead: credit.lead,
        detail: credit.detail,
        status: getEffectiveStatus(record) ?? null,
        score: score && score > 0 ? score : null,
        startDate: record.catalog.startDate ?? null,
      });
    }
    const scored = titles.filter(a => a.score !== null);
    const todoAll = titles
      .filter(a => a.lead && !(a.status && SEEN_STATUSES.has(a.status)))
      // Undated last: an announcement with no date yet is still news, but not the newest.
      .sort((a, b) => (b.startDate ?? '').localeCompare(a.startDate ?? '') || a.title.localeCompare(b.title));
    return {
      id: fav.id,
      name: film?.name || fav.name,
      nameNative: face?.nameNative ?? null,
      image: face?.image ?? null,
      // Display order is the filter's, so a seiyuu-and-composer reads the same everywhere.
      kinds: PERSON_KINDS.filter(k => fav.kinds.includes(k)),
      pending: pending.has(fav.id),
      complete: film ? film.complete : true,
      total: titles.length,
      seen: titles.filter(a => a.status && SEEN_STATUSES.has(a.status)).length,
      completed: titles.filter(a => a.status === 'completed').length,
      meanScore: scored.length ? Math.round((scored.reduce((s, a) => s + (a.score ?? 0), 0) / scored.length) * 10) / 10 : null,
      todo: todoAll.slice(0, MAX_TODO),
      todoTotal: todoAll.length,
    };
  });

  blocks.sort((a, b) => b.seen - a.seen || a.name.localeCompare(b.name));

  // Crossings: the « Recommandé » mark's notion of unseen (hidden, « Ignorer »
  // and a rating intent all refuse), the wide franchise scope, and the mark's
  // premature-sequel test to pick each row's entry point. Computed over the
  // FILTERED hits — see the header on why this is not a client-side filter.
  const rows = getAnimeForDisplay();
  const ignored = getIgnoredIdSet();
  const franchises = getFranchiseIndex(rows);
  const relations = buildRelationIndex(rows);
  const candidates: CrossingCandidate[] = [];
  for (const [animeId, allHits] of index.byAnime) {
    const hits = hitsOfKinds(allHits, wanted);
    if (hits.length < 2) continue;
    const record = byId.get(animeId);
    if (!record || !isUnseenCandidate(record, ignored)) continue;
    candidates.push({
      id: record.id,
      hits,
      mediaType: record.catalog.mediaType,
      startDate: record.catalog.startDate,
      mean: record.catalog.mean ?? null,
      franchiseKey: franchises.get(record.id)?.[0]?.id ?? record.id,
      sequel: isPrematureSequel(record, relations),
    });
  }
  const names = new Map(blocks.map(b => [b.id, b.name]));
  const crossings: CrossingRow[] = findCrossings(candidates).map(c => {
    const record = byId.get(c.id)!;
    return {
      id: c.id,
      title: getPrimaryTitle(record, titleLang),
      image: record.catalog.mainPicture?.medium ?? null,
      year: record.catalog.startDate?.slice(0, 4) ?? null,
      mediaType: record.catalog.mediaType ?? null,
      mean: c.mean,
      others: c.others,
      sequel: c.sequel,
      people: c.hits.map(h => ({
        id: h.staffId,
        name: names.get(h.staffId) || h.name,
        kind: h.kind,
        lead: h.lead,
        detail: h.detail[0] ?? null,
      })),
    };
  });

  return { props: { blocks, crossings, availableKinds, kinds } };
};
