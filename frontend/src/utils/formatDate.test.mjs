import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatCalendarDateString,
  formatCheckedTimestamp,
  resolveReceiptDateDisplay,
} from './formatDate.js';

test('formatCalendarDateString formats ISO calendar date without timezone shift', () => {
  assert.equal(formatCalendarDateString('2026-09-28'), '28 Sep 2026');
  assert.equal(formatCalendarDateString('2020-03-20'), '20 Mar 2020');
  assert.equal(formatCalendarDateString('02/17'), null);
});

test('resolveReceiptDateDisplay handles valid, unclear, and missing receipt dates distinctly', () => {
  const valid = resolveReceiptDateDisplay({
    receipt_date: '2026-09-28',
    receipt_date_valid: true,
    raw_receipt_date: '2026-09-28',
    checked_at: '2026-12-04T09:42:00Z',
  });
  assert.equal(valid.status, 'valid');
  assert.equal(valid.label, '28 Sep 2026');

  const partial = resolveReceiptDateDisplay({
    receipt_date: null,
    receipt_date_valid: false,
    raw_receipt_date: '02/17',
    checked_at: '2026-12-04T09:42:00Z',
  });
  assert.equal(partial.status, 'unclear');
  assert.equal(partial.label, 'Date unclear');
  assert.match(partial.tooltip, /02\/17/);

  const missing = resolveReceiptDateDisplay({
    receipt_date: null,
    receipt_date_valid: false,
    raw_receipt_date: null,
    checked_at: '2026-12-04T09:42:00Z',
  });
  assert.equal(missing.status, 'missing');
  assert.equal(missing.label, 'Not found');
});

test('formatCheckedTimestamp puts local date+time in main label and relative+tz in tooltip', () => {
  const now = new Date('2026-12-04T11:42:00Z');
  const out = formatCheckedTimestamp('2026-12-04T09:42:00Z', { now });
  assert.ok(out.label.includes('2026'), out.label);
  assert.ok(!out.label.includes('ago'), out.label);
  assert.match(out.tooltip, /2 hours ago/);
});
