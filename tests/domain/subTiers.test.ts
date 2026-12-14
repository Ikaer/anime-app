/**
 * Sub-tiers — the decimal rungs inside a score on `/tier`.
 *
 * Every rule here fails silently: a wrong rung renders as a card one sub-row
 * off, with no error anywhere. Verified by breaking each: dropping the floor
 * check in `resolveSubTier` fails the staleness test, sorting `deriveLayout`
 * ascending fails the order test, and keeping empty rungs in `valuesFromLayout`
 * fails the placeholder test. The MCP reader's two tests: marking a score split
 * off the stored value's floor (not the title's current score) fails the
 * staleness one, and answering on an unsplit score fails the bottom-rung one.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_RUNGS, applyLayout, deriveLayout, resolveSubTier, rungValue, subTierReader, valuesFromLayout,
} from '@/lib/domain/subTiers';

test('spacing: equal slices of the score, exact tenths, never reaching s+1', () => {
  // Two rungs read 7.0 / 7.5, not 7.0 / 7.9: a top rung at .9 reads "almost an 8".
  assert.deepEqual([0, 1].map(i => rungValue(7, i, 2)), [7, 7.5]);
  assert.deepEqual([0, 1, 2].map(i => rungValue(8, i, 3)), [8, 8.3, 8.7]);
  assert.equal(rungValue(8, 0, 1), 8);
  const ten = Array.from({ length: MAX_RUNGS }, (_, i) => rungValue(10, i, MAX_RUNGS));
  assert.deepEqual(ten, [10, 10.1, 10.2, 10.3, 10.4, 10.5, 10.6, 10.7, 10.8, 10.9]);
  for (let k = 1; k <= MAX_RUNGS; k++) {
    for (let i = 0; i < k; i++) assert.ok(rungValue(8, i, k) < 9);
  }
});

test('a value whose floor is not the current score is ignored (re-scored elsewhere)', () => {
  const store = { a: 8.5 };
  assert.equal(resolveSubTier('a', 8, store), 8.5);
  // Re-scored to 9 on SIMKL: lands at the bottom of the 9s, not as an 8.5 among them.
  assert.equal(resolveSubTier('a', 9, store), 9);
  assert.equal(resolveSubTier('a', 7, store), 7);
  // Absent = bare score.
  assert.equal(resolveSubTier('b', 8, store), 8);
});

test('layout is derived top rung first, and unsorted titles sit in the bottom rung', () => {
  const store = { hi: 8.9, mid: 8.5, stale: 9.4 };
  const layout = deriveLayout(8, ['plain', 'mid', 'hi', 'stale'], store);
  assert.deepEqual(layout, [['hi'], ['mid'], ['plain', 'stale']]);
});

test('renumbering preserves relative order and keeps the file sparse', () => {
  // Owner adds a rung under the unsorted mass and drops 'low' there.
  const before = { top: 8.9 };
  const next = applyLayout(before, 8, [['top'], ['u1', 'u2'], ['low']]);
  assert.deepEqual(next, { top: 8.7, u1: 8.3, u2: 8.3 });
  const after = deriveLayout(8, ['top', 'u1', 'u2', 'low'], next);
  assert.deepEqual(after, [['top'], ['u1', 'u2'], ['low']]);
  // Collapsing back to one rung deletes every entry of the score.
  assert.deepEqual(applyLayout(next, 8, [['top', 'u1', 'u2', 'low']]), {});
});

test('an empty placeholder rung reserves no value', () => {
  const values = valuesFromLayout(8, [['a'], [], ['b']]);
  assert.equal(values.get('a'), 8.5);
  assert.equal(values.get('b'), 8);
});

test('an id listed twice keeps its first rung, and other scores are untouched', () => {
  const next = applyLayout({ other: 7.5 }, 8, [['a'], ['a', 'b']]);
  assert.deepEqual(next, { other: 7.5, a: 8.5 });
});

test('more than MAX_RUNGS non-empty rungs is refused', () => {
  const layout = Array.from({ length: MAX_RUNGS + 1 }, (_, i) => [`t${i}`]);
  assert.throws(() => valuesFromLayout(8, layout));
  assert.doesNotThrow(() => valuesFromLayout(8, [...layout.slice(0, MAX_RUNGS), []]));
});

test('MCP reader: a split score shows its bottom rung, an unsplit one shows nothing', () => {
  const scores: Record<string, number> = { top: 10, plain: 10, eight: 8 };
  const read = subTierReader({ top: 10.8 }, id => scores[id]);
  assert.equal(read('top', 10), 10.8);
  // Unsorted 10 sits on the bottom rung of a split row: said explicitly, so a
  // reader can tell it from a score the owner never split.
  assert.equal(read('plain', 10), 10);
  assert.equal(read('eight', 8), undefined);
  assert.equal(read('unrated', null), undefined);
});

test('MCP reader: a stale value splits nothing, neither its old score nor its new one', () => {
  // `moved` was sorted to 8.5, then re-scored 9 elsewhere. Splitting the 8s off
  // that value would hang `subTier: 8` on every 8 of an unsorted row.
  const scores: Record<string, number> = { moved: 9, other8: 8, other9: 9 };
  const read = subTierReader({ moved: 8.5 }, id => scores[id]);
  assert.equal(read('other8', 8), undefined);
  assert.equal(read('other9', 9), undefined);
  assert.equal(read('moved', 9), undefined);
});
