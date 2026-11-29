import { useCallback, useEffect, useState } from 'react';
import type { PersonFavorite, PersonKind } from '@/lib/reco/favPeople';

/**
 * The favourite people, client side: the /stats markers and the cast section
 * read it, the /credits/{seiyuu,staff}/[id] buttons and /favorite-people read
 * and toggle it. Per-mount state rather than a module store — consumers that
 * never share a page.
 *
 * `toggle` is per (person, kind) and optimistic with revert, like the tier
 * board's writes: the click has to read as done immediately, and starring a
 * seiyuu also starts a filmography fetch the response does not wait for.
 */
export function usePersonFavorites() {
  const [favorites, setFavorites] = useState<PersonFavorite[]>([]);
  const [pending, setPending] = useState<number[]>([]);
  const [loaded, setLoaded] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch('/api/anime/person-favorites');
      if (!res.ok) return;
      const data = await res.json();
      setFavorites(data.favorites ?? []);
      setPending(data.pending ?? []);
    } catch {
      // Non-critical: the markers simply stay off.
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  /** Starred at all, or — with `kind` — starred for that kind. */
  const isFavorite = useCallback((id: number, kind?: PersonKind) => {
    const f = favorites.find(p => p.id === id);
    return !!f && (!kind || f.kinds.includes(kind));
  }, [favorites]);

  /** Starred for at least one staff craft (any kind but `seiyuu`). */
  const isStaffFavorite = useCallback((id: number) =>
    favorites.some(p => p.id === id && p.kinds.some(k => k !== 'seiyuu')), [favorites]);

  const send = useCallback(async (next: PersonFavorite[], request: () => Promise<Response>) => {
    const previous = favorites;
    setFavorites(next);
    try {
      const res = await request();
      if (!res.ok) throw new Error(String(res.status));
      void refresh();
    } catch {
      setFavorites(previous);
    }
  }, [favorites, refresh]);

  const toggle = useCallback((id: number, name: string, kind: PersonKind) => {
    const existing = favorites.find(f => f.id === id);
    const was = !!existing?.kinds.includes(kind);
    const next = was
      ? favorites.flatMap(f => {
        if (f.id !== id) return [f];
        const kinds = f.kinds.filter(k => k !== kind);
        return kinds.length ? [{ ...f, kinds }] : [];
      })
      : existing
        ? favorites.map(f => (f.id === id ? { ...f, kinds: [...f.kinds, kind] } : f))
        : [...favorites, { id, name, kinds: [kind], addedAt: new Date().toISOString() }];
    return send(next, () => fetch(`/api/anime/person-favorites/${id}${was ? `?kind=${kind}` : ''}`, {
      method: was ? 'DELETE' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: was ? undefined : JSON.stringify({ name, kind }),
    }));
  }, [favorites, send]);

  /** Unstar a person for every kind at once — the favourites page's button. */
  const remove = useCallback((id: number) =>
    send(favorites.filter(f => f.id !== id), () => fetch(`/api/anime/person-favorites/${id}`, { method: 'DELETE' })),
  [favorites, send]);

  return { favorites, pending, loaded, isFavorite, isStaffFavorite, toggle, remove };
}
