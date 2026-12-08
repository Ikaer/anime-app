import { useState } from 'react';
import EpisodeStrip from './EpisodeStrip';
import { RATING_INTENTS, type RatingIntent, type UserAnimeStatus } from '@/models/anime';
import { useT, type TranslationKey } from '@/lib/i18n';
import styles from './PersonalStateEditor.module.css';

/**
 * The **bootstrap surface** for personal state.
 *
 * Every other rating surface assumes personal state already exists — the tier
 * board only fetches already-statused titles, and the reco feed needs completed
 * + scored seeds. This is the one control that takes an *unstatused catalog
 * title* to statused + scored, which is what first writes
 * `personal/local.json` for a local-only user.
 *
 * Status and score go through the same `PUT …/personal` endpoint → the
 * `writePersonal` registry, so the edit fans out to whichever providers are
 * enabled and comes back with a per-provider outcome map. Rating and marking
 * watched stay two explicit acts — no auto-complete here (that's quick-rate's
 * whole point, not this page's). Progress is the episode strip's
 * (`EpisodeStrip`), which writes through `…/episodes`.
 */

const STATUSES: UserAnimeStatus[] = ['watching', 'completed', 'on_hold', 'dropped', 'plan_to_watch'];
const SCORES = [10, 9, 8, 7, 6, 5, 4, 3, 2, 1];

interface WriteOutcome {
  ok: boolean;
  matched?: boolean;
  /** Dimensions the provider never claimed and therefore did not apply. */
  unsupported?: ('status' | 'score' | 'progress')[];
  skipped?: boolean;
  error?: string;
}

interface Props {
  animeId: string;
  /** The record's *effective* values — `getEffectiveStatus` is typed loosely
   *  (`string`), so compare rather than narrow. */
  status?: string;
  score?: number;
  /** No writable external provider connected — so clearing a status is safe
   *  (nothing remote to diverge from). See `PersonalPatch` in personalWriters. */
  canClearStatus: boolean;
  /** The owner's « pourquoi pas de note » annotation, if any. Not provider
   *  state — see `RatingIntent`. */
  ratingIntent?: RatingIntent;
  /**
   * « Vu grâce à la reco » — whether the owner has credited the engine for this
   * title (see `reco/recoCredit.ts`). Not provider state either, and unlike
   * `ratingIntent` it is not joined onto the record: the flag is deliberately
   * off the seven-slice join, so the page reads it separately and passes it in.
   *
   * ⚠️ **The SAME control as the feed card's, on purpose.** The snapshot a card
   * could take and this page cannot was the only thing that ever argued for two
   * different buttons, and that argument was dropped: one act, one meaning,
   * wherever the owner happens to be when they remember. Here is where it gets
   * used in practice — two episodes in, the title has left the feed.
   */
  recoCredited?: boolean;
  /**
   * « Grâce aux playlists » — `recoCredited`'s twin for the Claude-curated
   * playlists (`user/playlistCredit.ts`). The chip is offered only while a
   * playlist holds the title, or once it is credited (so it can be undone after
   * the playlist went away) — elsewhere it would ask a question with no subject.
   */
  playlistCredit?: { credited: boolean; offered: boolean };
  /** Labels above their controls — the hero column is too narrow for a label column. */
  compact?: boolean;
  /** Re-run the page's `getServerSideProps` so the effective values re-read. */
  onWritten: () => void;
}

type Patch = { status?: UserAnimeStatus | null; score?: number; progress?: number };

export default function PersonalStateEditor({
  animeId, status, score, canClearStatus, ratingIntent, recoCredited, playlistCredit, compact, onWritten,
}: Props) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [outcomes, setOutcomes] = useState<Record<string, WriteOutcome> | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function send(patch: Patch) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/anime/animes/${animeId}/personal`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data?.error || t('personalEdit.writeFailed'));
        return;
      }
      setOutcomes(data.outcomes || {});
      onWritten();
    } catch {
      setError(t('personalEdit.writeFailed'));
    } finally {
      setBusy(false);
    }
  }

  /**
   * The intent has its own route: it is a `user/` annotation, not a dimension of
   * `PersonalPatch`, so it never goes through `writePersonal` from here. Clicking
   * the active one clears it — the chips are a tri-state, not a latch.
   */
  async function sendIntent(next: RatingIntent | null) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/anime/animes/${animeId}/rating-intent`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ intent: next }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data?.error || t('personalEdit.writeFailed'));
        return;
      }
      if (data.outcomes) setOutcomes(data.outcomes);
      onWritten();
    } catch {
      setError(t('personalEdit.writeFailed'));
    } finally {
      setBusy(false);
    }
  }

  /**
   * Credit / un-credit the engine. Its own route, not a `PersonalPatch`
   * dimension, for `sendIntent`'s reason — no provider has a field for it.
   *
   * ⚠️ It calls `onWritten()` like the others even though no record field
   * changed: the flag arrives as a prop resolved in `getServerSideProps`, so
   * without the re-render the chip would stay on its old state until a manual
   * reload and the click would look like it did nothing.
   */
  async function sendRecoCredit(next: boolean, route: 'reco-credit' | 'playlist-credit' = 'reco-credit') {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/anime/animes/${animeId}/${route}`, {
        method: next ? 'POST' : 'DELETE',
      });
      if (!res.ok) {
        setError(t('personalEdit.writeFailed'));
        return;
      }
      onWritten();
    } catch {
      setError(t('personalEdit.writeFailed'));
    } finally {
      setBusy(false);
    }
  }

  // The annotation answers "why is this completed title unscored", so it is
  // offered only where that question exists: unrated, and either already
  // completed or not in the list at all (marking one completes it server-side).
  // A `watching`/`dropped`/`on_hold` title is a decision in progress, not a
  // deferred score.
  const intentApplies =
    (score == null || score === 0) && (status === 'completed' || !status);

  // Only remote pushes can fail here — the local-cache authority write already
  // landed — so a failed provider means "didn't reach the service", not "lost".
  const failed = Object.entries(outcomes || {}).filter(([, o]) => o.ok === false);
  // Distinct from failure: a provider that never claimed the dimension (SIMKL is
  // score-only), so nothing went wrong. Shown muted, and only when something was
  // actually discarded.
  const partial = Object.entries(outcomes || {}).filter(
    ([, o]) => o.ok !== false && (o.unsupported?.length ?? 0) > 0
  );

  return (
    <div className={`${styles.editor} ${compact ? styles.compact : ''}`}>
      <div className={styles.row}>
        <span className={styles.label}>{t('personalEdit.status')}</span>
        <div className={styles.controls}>
          {STATUSES.map(s => (
            <button
              key={s}
              type="button"
              disabled={busy}
              className={`${styles.chip} ${status === s ? styles.active : ''}`}
              onClick={() => send({ status: s })}
            >
              {t(`statusShort.${s}` as TranslationKey)}
            </button>
          ))}
          {canClearStatus && status && (
            <button
              type="button"
              disabled={busy}
              className={`${styles.chip} ${styles.clear}`}
              onClick={() => send({ status: null })}
            >
              {t('personalEdit.clearStatus')}
            </button>
          )}
        </div>
      </div>

      <div className={styles.row}>
        <span className={styles.label}>{t('personalEdit.score')}</span>
        <div className={styles.controls}>
          {SCORES.map(n => (
            <button
              key={n}
              type="button"
              disabled={busy}
              className={`${styles.chip} ${styles.num} ${score === n ? styles.active : ''}`}
              onClick={() => send({ score: n })}
            >
              {n}
            </button>
          ))}
          {score != null && score > 0 && (
            <button
              type="button"
              disabled={busy}
              className={`${styles.chip} ${styles.clear}`}
              onClick={() => send({ score: 0 })}
            >
              {t('personalEdit.clearScore')}
            </button>
          )}
        </div>
      </div>

      {/* Always offered, unlike the intent row above: "where did I find this"
          has an answer at every stage — before starting, two episodes in, or
          years later — and a control that appeared only sometimes would be the
          surface-dependent behaviour this flag exists without. */}
      <div className={styles.row}>
        <span className={styles.label}>{t('personalEdit.fromReco')}</span>
        <div className={styles.controls}>
          <button
            type="button"
            disabled={busy}
            className={`${styles.chip} ${recoCredited ? styles.active : ''}`}
            title={t('personalEdit.fromRecoHint')}
            onClick={() => sendRecoCredit(!recoCredited)}
          >
            {t('personalEdit.fromRecoChip')}
          </button>
          {playlistCredit && (playlistCredit.offered || playlistCredit.credited) && (
            <button
              type="button"
              disabled={busy}
              className={`${styles.chip} ${playlistCredit.credited ? styles.active : ''}`}
              title={t('personalEdit.fromPlaylistHint')}
              onClick={() => sendRecoCredit(!playlistCredit.credited, 'playlist-credit')}
            >
              {t('personalEdit.fromPlaylistChip')}
            </button>
          )}
        </div>
      </div>

      {intentApplies && (
        <div className={styles.row}>
          <span className={styles.label}>{t('personalEdit.intent')}</span>
          <div className={styles.controls}>
            {RATING_INTENTS.map(i => (
              <button
                key={i}
                type="button"
                disabled={busy}
                className={`${styles.chip} ${ratingIntent === i ? styles.active : ''}`}
                title={t(`ratingIntentHint.${i}` as TranslationKey)}
                onClick={() => sendIntent(ratingIntent === i ? null : i)}
              >
                {t(`ratingIntent.${i}` as TranslationKey)}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* The episode strip replaced the progress number field: ticking an
          episode IS the progress write (a scrobble), and the strip shows which
          ones the log dated. */}
      <div className={styles.row}>
        <span className={styles.label}>{t('personalEdit.episodes')}</span>
        <div className={styles.controls}>
          <EpisodeStrip animeId={animeId} onWritten={onWritten} />
        </div>
      </div>

      {error && <div className={styles.error}>{error}</div>}
      {failed.length > 0 && (
        <div className={styles.error}>
          {failed.map(([provider, o]) => (
            <div key={provider}>{t('personalEdit.providerFailed', { provider: provider.toUpperCase() })} {o.error || ''}</div>
          ))}
        </div>
      )}
      {partial.length > 0 && (
        <div className={styles.note}>
          {partial.map(([provider, o]) => (
            <div key={provider}>
              {t('personalEdit.providerUnsupported', {
                provider: provider.toUpperCase(),
                dimensions: (o.unsupported || [])
                  .map(d => t(`personalEdit.${d}` as TranslationKey).toLowerCase())
                  .join(', '),
              })}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
