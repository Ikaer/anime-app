/**
 * A disconnected provider decides nothing. Its slice stays on disk (SIMKL's
 * `watched_at` is the only pre-log history), so leaving it in the precedence
 * fails SILENTLY: every status set afterwards on MAL and AniList is shadowed by
 * the frozen copy, the edit "does nothing", and the nightly AniList push writes
 * the frozen value back. Live-hit the evening SIMKL was unplugged.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { connectedPersonalPrecedence, resolveLocalPrecedence } from '@/lib/domain/animeUtils';
import type { ProvenanceSource } from '@/models/anime';

const BASE: ProvenanceSource[] = ['simkl', 'mal', 'anilist'];

test('a disconnected provider leaves the precedence; the rest keep their order', () => {
  const connected = new Set<ProvenanceSource>(['mal', 'anilist']);
  assert.deepEqual(connectedPersonalPrecedence(BASE, id => connected.has(id)), ['mal', 'anilist']);
});

test('local is not the filter\'s call: with nothing connected it is the whole precedence', () => {
  const base = connectedPersonalPrecedence(BASE, () => false);
  assert.deepEqual(base, []);
  assert.deepEqual(resolveLocalPrecedence('auto', base, { hasWritableExternal: false }), ['local']);
  assert.deepEqual(connectedPersonalPrecedence(['local', ...BASE], () => false), ['local']);
});
