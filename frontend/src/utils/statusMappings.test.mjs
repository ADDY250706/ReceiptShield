import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatMoney,
  guessLikelyCurrency,
} from './formatMoney.js';
import {
  extractReceiptDecision,
  getCheckStatusBadge,
  getDecisionBadge,
  getDecisionSourceLabel,
  getFlagReasonDisplay,
  getLowConfidenceFields,
  getRiskLevelBadge,
  getStatusLabel,
  normalizeIntegritySignals,
} from './statusMappings.js';

test('getStatusLabel and getRiskLevelBadge map LOW_RISK to Reviewed while PASS stays Passed', () => {
  assert.equal(getStatusLabel('LOW_RISK'), 'Reviewed');
  assert.equal(getStatusLabel('low_risk'), 'Reviewed');
  assert.equal(getStatusLabel('low'), 'Reviewed');
  assert.deepEqual(getRiskLevelBadge('LOW_RISK'), { label: 'Reviewed', tone: 'green' });
  assert.deepEqual(getCheckStatusBadge('PASS'), { label: 'Passed', tone: 'green' });
});

test('unconfirmed currency formats with printed symbol and suggests likely ISO code', () => {
  assert.equal(formatMoney(55.6, null, { printedSymbol: '$' }), '$55.60');
  assert.equal(guessLikelyCurrency('$'), 'USD');
  assert.equal(guessLikelyCurrency('¥'), 'JPY');
  assert.equal(guessLikelyCurrency('₹'), 'INR');
});

test('normalizeIntegritySignals parses backend name/score/explanation fields cleanly', () => {
  const signals = normalizeIntegritySignals({
    status: 'CLEAR',
    indicators: [
      {
        name: 'ela_compression',
        score: 0.09,
        explanation: 'No strong localized JPEG recompression outlier was detected.',
      },
      {
        name: 'noise_consistency',
        score: 0.86,
        explanation: 'Found 1 unusually smooth background candidate region(s).',
      },
    ],
  });

  assert.equal(signals.length, 2);
  assert.equal(signals[0].label, 'Compression consistency (ELA)');
  assert.equal(signals[0].statusLabel, 'Clear');
  assert.equal(signals[0].score, 0.09);
  assert.equal(signals[1].statusLabel, 'Warning');
  assert.deepEqual(normalizeIntegritySignals({ status: 'CLEAR', indicators: [] }), []);
});

test('getFlagReasonDisplay and getLowConfidenceFields clarify AJA EXPRESS flags', () => {
  const clearVisual = getFlagReasonDisplay('Visual anomaly indicators require manual review.', {
    tamperingStatus: 'CLEAR',
    breakdown: [{ reason: 'Receipt currency is missing or ambiguous and needs confirmation.', points: 15 }],
  });
  assert.equal(clearVisual.text, 'Overall image quality signal (no specific area found)');
  assert.equal(clearVisual.points, null);

  const currReason = getFlagReasonDisplay('Receipt currency is missing or ambiguous and needs confirmation.', {
    tamperingStatus: 'CLEAR',
    breakdown: [{ reason: 'Receipt currency is missing or ambiguous and needs confirmation.', points: 15 }],
  });
  assert.equal(currReason.points, 15);

  const lowFields = getLowConfidenceFields({
    confidence: { merchant: 1.0, currency: 0.4 },
    uncertain_fields: ['currency'],
  });
  assert.deepEqual(lowFields, [{ field: 'currency', label: 'Currency', score: 0.4 }]);
});

test('decision workflow badges and metadata reflect backend fields without local recomputation', () => {
  assert.deepEqual(getDecisionBadge('passed'), { label: 'Passed', tone: 'green', key: 'passed' });
  assert.deepEqual(getDecisionBadge('needs_review'), {
    label: 'Needs review',
    tone: 'amber',
    key: 'needs_review',
  });
  assert.deepEqual(getDecisionBadge('rejected'), { label: 'Rejected', tone: 'red', key: 'rejected' });

  assert.equal(getDecisionSourceLabel('system', 'system'), 'Auto');
  assert.equal(getDecisionSourceLabel('user', 'alex@company.com', { email: 'other@x.com' }), 'By alex');
  assert.equal(getDecisionSourceLabel('user', 'alex@company.com', { email: 'alex@company.com' }), 'By you');

  const extracted = extractReceiptDecision({
    receipt: {
      system_decision: 'rejected',
      final_decision: 'passed',
      decision_source: 'user',
      decision_reasons: [{ key: 'exact_duplicate', reason: 'Exact duplicate', points: 40 }],
      decided_by: 'alice@example.com',
      spot_check: false,
    },
  });
  assert.equal(extracted.hasDecisionFields, true);
  assert.equal(extracted.isOverridden, true);
  assert.equal(extracted.decisionReasons.length, 1);
});
