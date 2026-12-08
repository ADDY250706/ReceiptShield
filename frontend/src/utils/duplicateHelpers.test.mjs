import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  compareSummaryFields,
  formatReasonText,
  formatShortReceiptId,
  getUnifiedDuplicateView,
  isMissingDuplicateEndpointError,
  normalizeDuplicateInfo,
} from './duplicateHelpers.js';

test('normalizeDuplicateInfo sorts matches by earliest upload and formats match metadata', () => {
  const item = {
    receipt_id: 'dup-new-999',
    receipt: {
      merchant: "AJA'S EXPRESS",
      date: '2020-08-23',
      total: 55.6,
      currency: 'USD',
      duplicate: {
        status: 'unresolved',
        matches: [
          {
            matched_receipt_id: 'orig-later-222',
            match_type: 'visual',
            similarity: 0.91,
            matched_at: '2026-12-03T12:00:00Z',
            summary: {
              merchant: "AJA'S EXPRESS",
              date: '2020-08-23',
              total: 55.6,
              currency: 'USD',
              invoice_number: '5-44367-324',
              uploaded_at: '2026-12-03T12:00:00Z',
            },
          },
          {
            matched_receipt_id: 'orig-earliest-111',
            match_type: 'exact_file',
            similarity: 1.0,
            matched_at: '2026-12-01T08:00:00Z',
            summary: {
              merchant: "AJA'S EXPRESS",
              date: '2020-08-23',
              total: 55.6,
              currency: 'USD',
              invoice_number: '5-44367-324',
              uploaded_at: '2026-12-01T08:00:00Z',
            },
          },
        ],
      },
    },
  };

  const info = normalizeDuplicateInfo(item);
  assert.equal(info.isUnresolved, true);
  assert.equal(info.isConfirmedDuplicate, false);
  assert.equal(info.matches.length, 2);
  assert.equal(info.matches[0].matched_receipt_id, 'orig-earliest-111');
  assert.equal(info.originalId, 'orig-earliest-111');
  assert.equal(info.shortOriginalId, '#orig-e');
  assert.equal(info.matches[0].matchTypeLabel, 'Exact file');
  assert.equal(info.matches[0].similarityPct, 100);
  assert.equal(info.matches[1].matchTypeLabel, 'Visually similar');
  assert.equal(info.matches[1].similarityPct, 91);
});

test('normalizeDuplicateInfo falls back to legacy verification.duplicate and receipts map', () => {
  const origRecord = {
    receipt_id: 'abcdef123456',
    merchant: 'Garam Dharam',
    date: '2017-02-02',
    total: 563.0,
    currency: 'INR',
    invoice_number: 'R010716',
    created_at: '2026-12-04T05:31:51Z',
  };
  const byId = new Map([['abcdef123456', origRecord]]);
  const current = {
    receipt_id: 'f25094aa566e',
    verification: {
      duplicate: {
        exact_file: { status: 'MATCH', matched_receipt_id: 'abcdef123456' },
        transaction: { status: 'CLEAR', matched_receipt_id: null },
      },
    },
  };

  const info = normalizeDuplicateInfo(current, byId);
  assert.equal(info.isUnresolved, true);
  assert.equal(info.matches.length, 1);
  assert.equal(info.matches[0].summary.merchant, 'Garam Dharam');
  assert.equal(info.matches[0].summary.currency, 'INR');
  assert.equal(formatShortReceiptId('abcdef123456'), '#abcdef');
});

test('normalizeDuplicateInfo tracks confirmed duplicate and not_duplicate states', () => {
  const confirmed = normalizeDuplicateInfo({
    receipt_id: 'r2',
    receipt: {
      duplicate: {
        status: 'duplicate',
        decision: 'duplicate',
        original_id: '1234abcd99',
      },
    },
  });
  assert.equal(confirmed.isConfirmedDuplicate, true);
  assert.equal(confirmed.isUnresolved, false);
  assert.equal(confirmed.shortOriginalId, '#1234ab');

  const dismissed = normalizeDuplicateInfo({
    receipt_id: 'r3',
    receipt: {
      duplicate: {
        status: 'not_duplicate',
        decision: 'not_duplicate',
        note: 'Different order',
      },
    },
  });
  assert.equal(dismissed.isNotDuplicate, true);
  assert.equal(dismissed.isUnresolved, false);
});

test('compareSummaryFields highlights only fields that differ', () => {
  const diffs = compareSummaryFields(
    {
      merchant: "AJA'S EXPRESS",
      date: '2020-08-23',
      total: 55.6,
      currency: 'USD',
      invoice_number: '5-44367-324',
      uploaded_at: '2026-12-04T10:00:00Z',
    },
    {
      merchant: "AJA'S EXPRESS",
      date: '2020-08-24',
      total: 60.0,
      currency: 'USD',
      invoice_number: '5-44367-324',
      uploaded_at: '2026-12-01T10:00:00Z',
    }
  );
  assert.deepEqual(diffs, {
    merchant: false,
    date: true,
    amount: true,
    invoice_number: false,
    uploaded_at: true,
  });
});

test('normalizeDuplicateInfo preserves matched_receipt_deleted flag', () => {
  const info = normalizeDuplicateInfo({
    receipt_id: 'r-new',
    receipt: {
      duplicate: {
        status: 'unresolved',
        matches: [
          {
            matched_receipt_id: 'r-trashed',
            matched_receipt_deleted: true,
            match_type: 'exact_file',
            similarity: 1.0,
            summary: {
              merchant: 'Old Receipt',
              deleted: true,
              days_left: 29,
              image_url: null,
            },
          },
        ],
      },
    },
  });
  assert.equal(info.isUnresolved, true);
  assert.equal(info.matches[0].matchedReceiptDeleted, true);
  assert.equal(info.matches[0].summary.deleted, true);
  assert.equal(info.matches[0].summary.days_left, 29);
});

test('isMissingDuplicateEndpointError identifies 404 and 405 missing endpoints', () => {
  assert.equal(isMissingDuplicateEndpointError({ status: 404 }), true);
  assert.equal(isMissingDuplicateEndpointError({ status: 405 }), true);
  assert.equal(isMissingDuplicateEndpointError({ code: 'NOT_FOUND' }), true);
  assert.equal(isMissingDuplicateEndpointError({ status: 409 }), false);
});

test('normalizeDuplicateInfo surfaces exactFileHistory and visualDeletedNote without blocking', () => {
  const info = normalizeDuplicateInfo({
    receipt_id: 'r-reupload',
    verification: {
      duplicate: {
        exact_file: { status: 'CLEAR', matched_receipt_id: null },
        exact_file_history: {
          status: 'MATCH',
          permanently_deleted: true,
          message: 'This exact file was uploaded before and permanently deleted on 08 Dec 2026, 04:42.',
        },
        visual_similarity: {
          status: 'POTENTIAL_MATCH',
          permanently_deleted: true,
        },
        transaction: { status: 'CLEAR', matched_receipt_id: null },
      },
    },
  });
  assert.ok(info.exactFileHistory);
  assert.equal(info.exactFileHistory.status, 'MATCH');
  assert.equal(info.visualDeletedNote, true);
  assert.equal(info.isUnresolved, false);
});

test('getUnifiedDuplicateView keeps Duplicate matches, checklist, and breakdown consistent for permanently deleted matches', () => {
  const view = getUnifiedDuplicateView({
    receipt_id: 'r-auto-rej',
    duplicate_of: '33e9dc2304ee427dbd8f1e4c8fc46d3e',
    duplicate_decision: 'duplicate',
    final_decision: 'rejected',
    system_decision: 'rejected',
    decision_source: 'system',
    receipt: {
      duplicate: {
        status: 'duplicate',
        decision: 'duplicate',
        original_id: '33e9dc2304ee427dbd8f1e4c8fc46d3e',
        matches: [
          {
            matched_receipt_id: '33e9dc2304ee427dbd8f1e4c8fc46d3e',
            matched_receipt_deleted: false,
            permanently_deleted: true,
            deleted_at: '2026-12-08T05:26:00Z',
            match_type: 'exact_file',
            similarity: 1.0,
            summary: {
              merchant: 'GARAM DHARAM',
              permanently_deleted: true,
              deleted_at: '2026-12-08T05:26:00Z',
            },
          },
        ],
      },
    },
    verification: {
      duplicate: {
        exact_file: {
          status: 'MATCH',
          matched_receipt_id: '33e9dc2304ee427dbd8f1e4c8fc46d3e',
          permanently_deleted: true,
          deleted_at: '2026-12-08T05:26:00Z',
        },
        visual_similarity: { status: 'CLEAR' },
        transaction: { status: 'CLEAR' },
      },
    },
  });

  assert.equal(view.dupInfo.isConfirmedDuplicate, true);
  assert.equal(view.dupInfo.matches.length, 1);
  assert.equal(view.dupInfo.matches[0].permanentlyDeleted, true);
  assert.equal(view.checklistBadge.label, 'Match found');
  assert.equal(view.checklistBadge.tone, 'red');
  const exactRow = view.breakdownRows.find((r) => r.key === 'exact_file');
  assert.equal(exactRow.badge.label, 'Match found');
  assert.equal(exactRow.badge.tone, 'red');
  assert.ok(exactRow.detailText.startsWith('Match found: permanently deleted receipt'));
  assert.equal(exactRow.shortId, '#33e9dc');
  assert.equal(exactRow.permanentlyDeleted, true);
});

test('formatReasonText formats UTC permanently-deleted timestamps in local time without UTC label', () => {
  const out = formatReasonText({
    key: 'PREVIOUSLY_DELETED_DUPLICATE',
    reason: 'Rejected: this exact file was uploaded before and permanently deleted on 2026-12-08 05:26 UTC.',
    deleted_at: '2026-12-08T05:26:00Z',
  });
  assert.ok(out.startsWith('Rejected: this exact file was uploaded before and permanently deleted on '));
  assert.ok(!out.includes('UTC'));
  assert.ok(out.includes('2026'));
});

test('ResultPage places Delete inside More actions menu and hides Approve/Reject when rejected', () => {
  const src = fs.readFileSync(
    new URL('../pages/ResultPage.jsx', import.meta.url),
    'utf8'
  );
  const actionsStart = src.indexOf('const headerActions =');
  const actionsEnd = src.indexOf('return (', actionsStart);
  const block = src.slice(actionsStart, actionsEnd);
  assert.ok(block.includes('aria-label="More actions"'));
  assert.ok(block.includes('role="menu"'));
  assert.ok(block.includes('role="menuitem"'));
  // Ensure Delete only appears inside the More actions menu
  const menuIdx = block.indexOf('role="menu"');
  const deleteMatch = /\bDelete\b/.exec(block);
  assert.ok(menuIdx !== -1 && deleteMatch && deleteMatch.index > menuIdx);
  // Approve/Reject only rendered under needs_review; rejected shows Review anyway
  assert.ok(block.includes("decisionInfo.finalDecision === 'needs_review'"));
  assert.ok(block.includes("decisionInfo.finalDecision === 'rejected'"));
  assert.ok(block.includes('Review anyway'));
});
