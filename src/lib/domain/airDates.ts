/**
 * When each episode of a title aired — for « Tout marquer vu » dated at the air
 * date (tv-show-app's bulk mark, itself SIMKL's): a catch-up lands on the days
 * the episodes came out instead of as one block on today. Client-safe, pure.
 *
 * Per episode, the first answer wins:
 *
 * 1. **AniList's schedule slot** — the real broadcast instant. It exists from
 *    about 2016 on: measured on the store (2026-12-20), every 2016+ title whose
 *    full schedule had been fetched had one, and 27 of the 28 older ones came
 *    back empty.
 * 2. **A weekly run from the premiere, at MAL's broadcast time (JST)** — ONLY
 *    when the run checks out: a finished show whose day-precise start and end
 *    dates are exactly N − 1 weeks apart. Measured against the 36 such titles
 *    that also have an AniList schedule: 434 of 463 episodes exact to the
 *    minute, 439 on the same Paris day. ⚠️ The end-date check is what makes this
 *    a fact rather than an extrapolation: a break or a double episode moves the
 *    end date, and without the check every later episode would be dated a week
 *    off, silently. It reaches 71 of the 157 pre-2016 multi-episode titles of
 *    the owner's list, which have no schedule at all.
 * 3. **The premiere and the finale** — episode 1 on the start date, the last
 *    episode of a finished show on the end date. Both are what the catalog
 *    states; what lies between gets no date.
 *
 * A day with no broadcast time is noon UTC: the same calendar day in Paris (and
 * in Japan). ⚠️ A month-precise date (`2005-04`) dates nothing — it would put
 * every viewing on the 1st.
 */
import type { AiringEpisode } from './airing';

export interface AirDateFacts {
  startDate?: string;
  endDate?: string;
  /** MAL's vocabulary: 'finished_airing' | 'currently_airing' | 'not_yet_aired'. */
  airingStatus?: string;
  numEpisodes?: number;
  /** MAL's weekly slot; `start_time` is JST, `HH:MM`. */
  broadcast?: { start_time?: string };
}

const DAY_MS = 86_400_000;
const DAY_PRECISE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

function dayPrecise(d: string | undefined): d is string {
  return !!d && DAY_PRECISE.test(d);
}

/** A catalog day, `n` days on, at the broadcast time (JST) or noon UTC. */
function instantOf(day: string, plusDays: number, time: string | undefined): string {
  if (time && TIME.test(time)) return new Date(Date.parse(`${day}T${time}:00+09:00`) + plusDays * DAY_MS).toISOString();
  return new Date(Date.parse(`${day}T12:00:00.000Z`) + plusDays * DAY_MS).toISOString();
}

/**
 * The title's air dates, as a lookup: episode → ISO instant, or undefined when
 * it is not known. Build once per title, ask per episode.
 */
export function airDateLookup(facts: AirDateFacts, schedule: readonly AiringEpisode[]): (episode: number) => string | undefined {
  const slots = new Map(schedule.map(s => [s.episode, new Date(s.airingAt * 1000).toISOString()]));
  const total = facts.numEpisodes && facts.numEpisodes > 0 ? facts.numEpisodes : undefined;
  const finished = facts.airingStatus === 'finished_airing';
  const time = facts.broadcast?.start_time;
  const start = dayPrecise(facts.startDate) ? facts.startDate : undefined;
  const end = finished && dayPrecise(facts.endDate) ? facts.endDate : undefined;
  const weekly = !!(start && end && total && total > 1
    && (Date.parse(end) - Date.parse(start)) / DAY_MS === 7 * (total - 1));

  return (episode: number) => {
    const slot = slots.get(episode);
    if (slot) return slot;
    if (weekly && episode >= 1 && episode <= total!) return instantOf(start!, 7 * (episode - 1), time);
    if (episode === 1 && start) return instantOf(start, 0, time);
    if (total && episode === total && end) return instantOf(end, 0, time);
    return undefined;
  };
}
