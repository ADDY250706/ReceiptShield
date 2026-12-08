// Canonical status-to-pill mappings and risk/integrity explanation helpers (never uses brand gradient)

export const PILL_TONES = {
  green: 'bg-[var(--success-bg)] text-[var(--success-text)]',
  amber: 'bg-[var(--warning-bg)] text-[var(--warning-text)]',
  red: 'bg-[var(--danger-bg)] text-[var(--danger-text)]',
  neutral: 'bg-[var(--neutral-bg)] text-[var(--neutral-text)]',
};

export const DOT_COLORS = {
  green: 'bg-[var(--dot-green)]',
  amber: 'bg-[var(--dot-amber)]',
  red: 'bg-[var(--dot-red)]',
  neutral: 'bg-[var(--dot-neutral)]',
};

import { formatReasonText } from './duplicateHelpers.js';

const STATUS_LABELS = {
  checked: 'Checked',
  low_risk: 'Reviewed',
  LOW_RISK: 'Reviewed',
  low: 'Reviewed',
  needs_review: 'Needs review',
  REVIEW_REQUIRED: 'Needs review',
  high_risk: 'High risk',
  HIGH_RISK: 'High risk',
  high: 'High risk',
};

export function getStatusLabel(keyOrLevel) {
  if (!keyOrLevel) return 'Needs review';
  return STATUS_LABELS[keyOrLevel] || STATUS_LABELS[String(keyOrLevel).toLowerCase()] || 'Needs review';
}

export function getCheckStatusBadge(status) {
  switch (status) {
    case 'PASS':
      return { label: 'Passed', tone: 'green' };
    case 'CLEAR':
      return { label: 'Clear', tone: 'green' };
    case 'MATCH':
      return { label: 'Match found', tone: 'red' };
    case 'MISMATCH':
      return { label: 'Mismatch', tone: 'red' };
    case 'POTENTIAL_MATCH':
      return { label: 'Possible match', tone: 'amber' };
    case 'INCOMPLETE':
      return { label: 'Incomplete', tone: 'amber' };
    case 'REVIEW_REQUIRED':
      return { label: 'Needs review', tone: 'amber' };
    case 'ERROR':
      return { label: 'Error', tone: 'red' };
    case 'COULD_NOT_VERIFY':
      return { label: 'Could not verify', tone: 'neutral' };
    case 'NOT_CHECKED':
    case 'NOT_ENOUGH_DATA':
    case 'NOT_AVAILABLE':
    default:
      return { label: 'Not checked', tone: 'neutral' };
  }
}

export function getReviewStatusBadge(reviewStatus) {
  if (reviewStatus === 'approved') {
    return { label: 'Reviewed · Approved', tone: 'green' };
  }
  if (reviewStatus === 'rejected') {
    return { label: 'Reviewed · Rejected', tone: 'red' };
  }
  return null;
}

export function getRiskLevelBadge(level) {
  switch (level) {
    case 'LOW_RISK':
    case 'low':
    case 'low_risk':
      return { label: getStatusLabel('LOW_RISK'), tone: 'green' };
    case 'HIGH_RISK':
    case 'high':
    case 'high_risk':
      return { label: getStatusLabel('HIGH_RISK'), tone: 'red' };
    case 'REVIEW_REQUIRED':
    default:
      return { label: getStatusLabel('REVIEW_REQUIRED'), tone: 'amber' };
  }
}

export function getOverallDuplicateStatus(duplicate) {
  if (!duplicate) return 'NOT_CHECKED';
  const statuses = [
    duplicate.exact_file?.status,
    duplicate.exact_file_history?.status,
    duplicate.visual_similarity?.status,
    duplicate.transaction?.status,
  ].filter(Boolean);

  if (
    duplicate.exact_file?.status === 'MATCH' ||
    duplicate.transaction?.status === 'MATCH' ||
    duplicate.visual_similarity?.status === 'MATCH'
  ) {
    return 'MATCH';
  }
  if (statuses.includes('ERROR')) return 'ERROR';
  if (
    statuses.includes('POTENTIAL_MATCH') ||
    duplicate.exact_file_history?.status === 'MATCH'
  ) {
    return 'POTENTIAL_MATCH';
  }
  if (statuses.length > 0 && statuses.every((s) => s === 'CLEAR')) return 'PASS';
  if (statuses.includes('CLEAR')) return 'CLEAR';
  return 'NOT_CHECKED';
}

const INTEGRITY_LABELS = {
  ela_compression: 'Compression consistency (ELA)',
  noise_consistency: 'Surface noise consistency',
  copy_move: 'Copy-move region check',
};

export function normalizeIntegritySignals(tampering) {
  const rawIndicators = tampering?.indicators;
  if (!Array.isArray(rawIndicators) || rawIndicators.length === 0) return [];

  return rawIndicators
    .map((ind) => {
      if (!ind || typeof ind !== 'object') return null;
      const key = String(ind.name || ind.type || '').trim();
      const label =
        INTEGRITY_LABELS[key] ||
        (key ? key.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()) : 'Integrity signal');
      const score =
        ind.score !== null && ind.score !== undefined
          ? ind.score
          : ind.confidence !== null && ind.confidence !== undefined
          ? ind.confidence
          : null;
      const detail = ind.explanation || ind.description || '';

      let statusLabel = 'Not checked';
      let statusTone = 'neutral';
      if (score !== null && !Number.isNaN(Number(score))) {
        const numeric = Number(score);
        if (numeric >= 0.5) {
          statusLabel = 'Warning';
          statusTone = 'amber';
        } else {
          statusLabel = 'Clear';
          statusTone = 'green';
        }
      }

      if (!label && !detail && score === null) return null;
      return {
        key: key || label,
        label,
        statusLabel,
        statusTone,
        score,
        detail: detail || 'Signal check completed.',
      };
    })
    .filter(Boolean);
}

const FIELD_DISPLAY_NAMES = {
  merchant: 'Merchant',
  merchant_name: 'Merchant',
  receipt_number: 'Invoice no.',
  invoice_number: 'Invoice no.',
  date: 'Date',
  currency: 'Currency',
  subtotal: 'Subtotal',
  tax: 'Tax',
  total: 'Total',
  discount: 'Discount',
};

export function getLowConfidenceFields(receipt) {
  if (!receipt || typeof receipt !== 'object') return [];
  const confMap = receipt.confidence && typeof receipt.confidence === 'object' ? receipt.confidence : {};
  const uncertainList = Array.isArray(receipt.uncertain_fields) ? receipt.uncertain_fields : [];

  const seen = new Map();
  Object.entries(confMap).forEach(([field, val]) => {
    const score = Number(val);
    if (!Number.isNaN(score) && score < 0.75) {
      seen.set(field, score);
    }
  });
  uncertainList.forEach((field) => {
    const key = String(field);
    if (!seen.has(key)) {
      const rawScore = confMap[key];
      const num = rawScore !== undefined ? Number(rawScore) : null;
      seen.set(key, num !== null && !Number.isNaN(num) ? num : null);
    }
  });

  return Array.from(seen.entries()).map(([field, score]) => ({
    field,
    label: FIELD_DISPLAY_NAMES[field] || field.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()),
    score,
  }));
}

export function getFlagReasonDisplay(reasonText, { tamperingStatus, breakdown, reasonKey, deletedAt } = {}) {
  const raw = formatReasonText(
    reasonKey || deletedAt
      ? { key: reasonKey, reason: reasonText, deleted_at: deletedAt }
      : reasonText
  );
  const lower = raw.toLowerCase();

  let displayText = raw;
  let tooltip = 'Automated signal raised for reviewer confirmation.';

  if (lower.includes('visual anomaly')) {
    if (tamperingStatus === 'CLEAR') {
      displayText = 'Overall image quality signal (no specific area found)';
      tooltip =
        'Full-image heuristic checks ran and Image check is Clear with no localized altered region. Confirm against the receipt image if needed.';
    } else {
      tooltip =
        'Visual forensic checks flagged texture, compression, or copy-move patterns that may indicate an edit or photo artifact.';
    }
  } else if (lower.includes('currency')) {
    tooltip =
      'The printed symbol (such as $) can belong to multiple currencies or no ISO currency code was detected on the receipt.';
  } else if (lower.includes('ocr confidence')) {
    tooltip =
      'The text reader reported lower certainty on one or more extracted fields. Compare them with the receipt image.';
  } else if (lower.includes('arithmetic') || lower.includes('reconcile') || lower.includes('line-item')) {
    tooltip =
      'Extracted subtotal, discount, tax, and line-item values did not add up to the printed grand total within rounding tolerance.';
  } else if (lower.includes('visually similar')) {
    tooltip =
      'Another receipt in your account has a matching visual perceptual hash (dHash).';
  } else if (lower.includes('uploaded before') || lower.includes('permanently deleted')) {
    tooltip =
      'The file SHA-256 hash matches an entry in your audit history whose original receipt was permanently deleted.';
  } else if (lower.includes('duplicate') || lower.includes('identical') || lower.includes('matching transaction')) {
    tooltip =
      'Another receipt in your account shares the same file hash or merchant, invoice number, date, and amount.';
  } else if (lower.includes('date')) {
    tooltip =
      'The date string on the receipt could not be matched to a full calendar date (YYYY-MM-DD).';
  } else if (lower.includes('missing')) {
    tooltip = 'A core receipt field (merchant, date, or total) was not found cleanly.';
  }

  let points = null;
  if (Array.isArray(breakdown)) {
    const match = breakdown.find(
      (b) => b && typeof b === 'object' && String(b.reason || '').trim().toLowerCase() === lower
    );
    if (match && match.points !== undefined && match.points !== null) {
      points = Number(match.points);
    }
  }

  return { text: displayText, tooltip, points };
}

export function getDecisionBadge(finalDecision) {
  const norm = String(finalDecision || '').trim().toLowerCase();
  if (norm === 'passed' || norm === 'approved') {
    return { label: 'Passed', tone: 'green', key: 'passed' };
  }
  if (norm === 'rejected') {
    return { label: 'Rejected', tone: 'red', key: 'rejected' };
  }
  if (norm === 'needs_review') {
    return { label: 'Needs review', tone: 'amber', key: 'needs_review' };
  }
  return { label: 'Needs review', tone: 'amber', key: 'needs_review' };
}

export function formatActorName(decidedBy, currentUser = null) {
  if (!decidedBy || decidedBy === 'system') return 'Auto';
  const raw = String(decidedBy).trim();
  if (
    currentUser &&
    (raw === currentUser.email || raw === currentUser.displayName || raw === currentUser.uid)
  ) {
    return 'you';
  }
  if (raw.includes('@')) {
    return raw.split('@')[0];
  }
  return raw;
}

export function getDecisionSourceLabel(decisionSource, decidedBy, currentUser = null) {
  if (decisionSource === 'user') {
    return `By ${formatActorName(decidedBy, currentUser)}`;
  }
  return 'Auto';
}

export function extractReceiptDecision(item) {
  if (!item || typeof item !== 'object') {
    return {
      hasDecisionFields: false,
      systemDecision: null,
      finalDecision: 'needs_review',
      decisionSource: 'system',
      decisionReasons: [],
      decidedBy: null,
      decidedAt: null,
      decisionNote: null,
      rulesVersion: null,
      duplicateOf: null,
      spotCheck: false,
      shadowMode: false,
      isOverridden: false,
    };
  }
  const rec = item.receipt && typeof item.receipt === 'object' ? item.receipt : {};
  const systemDecision = item.system_decision ?? rec.system_decision ?? null;
  const finalDecision = item.final_decision ?? rec.final_decision ?? null;
  const decisionSource = item.decision_source ?? rec.decision_source ?? 'system';
  const decisionReasons = Array.isArray(item.decision_reasons)
    ? item.decision_reasons
    : Array.isArray(rec.decision_reasons)
    ? rec.decision_reasons
    : [];
  const decidedBy = item.decided_by ?? rec.decided_by ?? null;
  const decidedAt = item.decided_at ?? rec.decided_at ?? null;
  const decisionNote = item.decision_note ?? item.review_note ?? rec.decision_note ?? null;
  const rulesVersion = item.rules_version ?? rec.rules_version ?? null;
  const duplicateOf = item.duplicate_of ?? rec.duplicate_of ?? null;
  const spotCheck = Boolean(item.spot_check ?? rec.spot_check);
  const shadowMode = Boolean(item.shadow_mode ?? rec.shadow_mode);
  const hasDecisionFields = finalDecision !== null && systemDecision !== null;
  const effectiveFinal = finalDecision || 'needs_review';
  const isOverridden =
    decisionSource === 'user' && Boolean(systemDecision) && effectiveFinal !== systemDecision;

  return {
    hasDecisionFields,
    systemDecision,
    finalDecision: effectiveFinal,
    decisionSource,
    decisionReasons,
    decidedBy,
    decidedAt,
    decisionNote,
    rulesVersion,
    duplicateOf,
    spotCheck,
    shadowMode,
    isOverridden,
  };
}

export function isMissingDecisionEndpointError(err) {
  return err?.status === 404 || err?.status === 405;
}
