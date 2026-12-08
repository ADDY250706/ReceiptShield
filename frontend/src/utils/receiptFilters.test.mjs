import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computePeriodDelta,
  computePeriodRange,
  countActiveFilters,
  DEFAULT_RECEIPTS_FILTERS,
  extractRowFlags,
  formatDurationSeconds,
  loadSavedViews,
  parseReceiptsQueryParams,
  saveNamedView,
  serializeReceiptsQueryParams,
} from './receiptFilters.js';

test('computePeriodRange returns day buckets for <=45d and week buckets for >45d', () => {
  const r7 = computePeriodRange('7d', '', '', '2026-12-04');
  assert.equal(r7.from, '2026-11-28');
  assert.equal(r7.to, '2026-12-04');
  assert.equal(r7.bucket, 'day');

  const r90 = computePeriodRange('90d', '', '', '2026-12-04');
  assert.equal(r90.dayCount, 90);
  assert.equal(r90.bucket, 'week');

  const rCustomLong = computePeriodRange('custom', '2026-09-01', '2026-12-04');
  assert.equal(rCustomLong.bucket, 'week');
});

test('formatDurationSeconds formats seconds cleanly and keeps null null', () => {
  assert.equal(formatDurationSeconds(null), null);
  assert.equal(formatDurationSeconds(42), '42s');
  assert.equal(formatDurationSeconds(252), '4m 12s');
  assert.equal(formatDurationSeconds(8100), '2h 15m');
});

test('computePeriodDelta omits delta when missing and formats percentage or count deltas', () => {
  assert.equal(computePeriodDelta(50, null), null);
  const delta = computePeriodDelta(72.5, 60.0, { suffix: '%', decimals: 1 });
  assert.equal(delta.direction, 'up');
  assert.equal(delta.formatted, '+12.5% vs prior period');
});

test('parseReceiptsQueryParams and serializeReceiptsQueryParams round-trip all filters', () => {
  const input = {
    ...DEFAULT_RECEIPTS_FILTERS,
    status: 'needs_review',
    q: 'GARAM',
    receiptDateFrom: '2026-09-01',
    receiptDateTo: '2026-09-30',
    checkedFrom: '2026-12-01',
    checkedTo: '2026-12-04',
    currency: 'INR',
    amountMin: '100',
    amountMax: '2000',
    decisionSource: 'user',
    reviewer: 'alice@example.com',
    flagReason: 'unconfirmed_currency',
    sort: 'risk_desc',
    page: 2,
    pageSize: 25,
  };
  const qs = serializeReceiptsQueryParams(input);
  const parsed = parseReceiptsQueryParams(qs);
  assert.deepEqual(parsed, input);
  assert.equal(countActiveFilters(parsed), 8);
});

test('extractRowFlags excludes non-flag clean_pass/shadow_mode and counts active flags', () => {
  const clean = extractRowFlags({
    decision_reasons: [{ key: 'clean_pass', reason: 'Clean', points: 0 }],
  });
  assert.equal(clean.count, 0);

  const flagged = extractRowFlags({
    decision_reasons: [
      { key: 'visual_anomaly', reason: 'Tampering regions', points: 20 },
      { key: 'partial_date', reason: 'Date unclear', points: 10 },
    ],
    spot_check: true,
    currency_needs_review: true,
  });
  assert.equal(flagged.count, 4);
});

test('parseReceiptsQueryParams and saved views ignore deprecated deleted status', () => {
  const parsed = parseReceiptsQueryParams('status=deleted&q=test');
  assert.equal(parsed.status, 'all');
  assert.equal(parsed.q, 'test');

  const store = new Map();
  const mockStorage = {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, v),
  };
  store.set(
    'receiptshield_saved_views_v1',
    JSON.stringify([
      { id: 'v1', name: 'Old Trash', filters: { status: 'deleted', q: 'chai' } },
    ])
  );
  const loaded = loadSavedViews(mockStorage);
  assert.equal(loaded[0].filters.status, 'all');
  assert.equal(loaded[0].filters.q, 'chai');

  const afterSave = saveNamedView('Trash View', { status: 'deleted', q: 'abc' }, mockStorage);
  const saved = afterSave.find((v) => v.name === 'Trash View');
  assert.equal(saved.filters.status, 'all');
  assert.equal(saved.filters.q, 'abc');
});
