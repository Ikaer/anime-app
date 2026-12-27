/**
 * The connection log's silent failures: a nightly sweep evicting the owner's
 * own edits, and an outside change to the MAL list described as nothing.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LOG_RETENTION, describeListChange, matchesLogFilter, trimLog } from '@/lib/domain/logChannels';

test('a noisy category never evicts another one', () => {
  const edit = { source: 'edit', n: -1 };
  const sweep = Array.from({ length: LOG_RETENTION.catalog + 50 }, (_, n) => ({ source: 'anilist-meta-sync', n }));
  const kept = trimLog([edit, ...sweep]);
  assert.equal(kept[0], edit);
  assert.equal(kept.length, LOG_RETENTION.catalog + 1);
  // The newest lines survive, still in order.
  assert.equal(kept[1].n, 50);
  assert.equal(kept.at(-1)!.n, LOG_RETENTION.catalog + 49);
});

test('a list change names every dimension that moved, and only those', () => {
  const before = { status: 'dropped', score: 6, progress: 2 };
  assert.equal(
    describeListChange(before, { status: 'watching', score: 6, progress: 3 }),
    'status dropped → watching, progress 2 → 3'
  );
  assert.equal(describeListChange(before, { score: 0 }), 'score 6 → –');
  assert.equal(describeListChange(before, { status: null, score: null, progress: null }), 'status dropped → –, score 6 → –, progress 2 → 0');
});

test('unrated is one state, whether stored as 0, null or nothing', () => {
  assert.equal(describeListChange({ status: 'watching', score: 0 }, { status: 'watching', score: null, progress: 0 }), null);
  assert.equal(describeListChange({}, { status: '', score: 0, progress: 0 }), null);
});

test('the search finds a title that is only in the detail', () => {
  const entry = { source: 'edit', level: 'success', message: 'x', detail: { title: 'Kakushigoto' } };
  assert.ok(matchesLogFilter(entry, { category: 'edits', errorsOnly: false, search: 'kakushi' }));
  assert.ok(!matchesLogFilter(entry, { category: 'sync', errorsOnly: false, search: 'kakushi' }));
  assert.ok(!matchesLogFilter(entry, { category: null, errorsOnly: true, search: '' }));
});
