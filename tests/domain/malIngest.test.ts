/**
 * A stale MAL read must not undo a newer edit. Fails silently: the title just
 * goes back to its old status some minutes after the owner (or the nightly
 * catch-up) changed it.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { editedSince } from '@/lib/domain/malIngest';

test('an entry edited after the read began is newer than what was read', () => {
  const read = Date.parse('2026-12-28T02:00:00Z');
  assert.equal(editedSince({ updated_at: '2026-12-28T02:00:37.120Z' }, read), true, 'edited while the sync ran');
  assert.equal(editedSince({ updated_at: '2026-12-20T19:00:08+00:00' }, read), false, 'MAL’s own date format, older');
});

test('no entry, or no usable date: MAL’s answer wins', () => {
  assert.equal(editedSince(undefined, 0), false);
  assert.equal(editedSince({ updated_at: '' }, 0), false);
  assert.equal(editedSince({ updated_at: 'n/a' }, 0), false);
});
