import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spreadFranchiseIds } from '@/lib/domain/franchiseSpread';

const keys: Record<string, string> = { s1: 'A', s2: 'A', s3: 'A', b1: 'B', b2: 'B', c1: 'C', c2: 'C' };
const keyOf = (id: string) => keys[id];

test('a franchise on two scores is returned whole, unrated entries included', () => {
  const scores: Record<string, number> = { s1: 9, s2: 7, s3: 0, b1: 8, b2: 8 };
  const out = spreadFranchiseIds(['s1', 's2', 's3', 'b1', 'b2'], keyOf, id => scores[id] ?? 0);
  assert.deepEqual([...out].sort(), ['s1', 's2', 's3']);
});

test('an unrated entry is no disagreement', () => {
  const scores: Record<string, number> = { b1: 8, b2: 0 };
  assert.equal(spreadFranchiseIds(['b1', 'b2'], keyOf, id => scores[id] ?? 0).size, 0);
});

test('sub-tier decimals inside one score are not a spread', () => {
  const scores: Record<string, number> = { c1: 8, c2: 8.5 };
  assert.equal(spreadFranchiseIds(['c1', 'c2'], keyOf, id => scores[id] ?? 0).size, 0);
});

test('the spread is over the visible entries only', () => {
  const scores: Record<string, number> = { s1: 9, s2: 7 };
  assert.equal(spreadFranchiseIds(['s1'], keyOf, id => scores[id] ?? 0).size, 0);
});

test('a title with no franchise key is never returned', () => {
  assert.equal(spreadFranchiseIds(['x', 'y'], keyOf, () => 5).size, 0);
});
