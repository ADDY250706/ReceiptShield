import { formatReceiptDate, getFieldInfo } from './formatters.js';
import { normalizeCurrencyCode } from './formatMoney.js';

const MATCH_TYPE_LABELS = {
  exact_file: 'Exact file',
  same_transaction: 'Same transaction',
  transaction: 'Same transaction',
  visual: 'Visually similar',
  visual_similarity: 'Visually similar',
};

export function normalizeMatchType(rawType) {
  const key = String(rawType || '').trim().toLowerCase();
  if (key === 'exact_file') return 'exact_file';
  if (key === 'same_transaction' || key === 'transaction') return 'same_transaction';
  if (key === 'visual' || key === 'visual_similarity') return 'visual';
  return 'same_transaction';
}

export function getMatchTypeLabel(rawType) {
  const norm = normalizeMatchType(rawType);
  return MATCH_TYPE_LABELS[norm] || 'Possible match';
}

export function formatShortReceiptId(receiptId) {
  if (!receiptId) return '#unknown';
  const str = String(receiptId).trim();
  if (str.length <= 6) return `#${str}`;
  return `#${str.slice(0, 6)}`;
}

export function formatSimilarityPercent(similarity, matchType) {
  if (similarity !== null && similarity !== undefined && !Number.isNaN(Number(similarity))) {
    const num = Number(similarity);
    const pct = num <= 1 && num >= 0 ? Math.round(num * 100) : Math.round(num);
    return Math.max(0, Math.min(100, pct));
  }
  if (normalizeMatchType(matchType) === 'exact_file') return 100;
  return null;
}

export function getDisplayReceiptSummary(item) {
  if (!item || typeof item !== 'object') {
    return {
      receipt_id: null,
      merchant: '',
      date: '',
      total: null,
      currency: null,
      currencySymbol: null,
      invoice_number: '',
      uploaded_at: '',
      image_url: null,
    };
  }
  const rec = item.receipt && typeof item.receipt === 'object' ? item.receipt : item;
  const currency = normalizeCurrencyCode(
    item.currency ?? getFieldInfo(rec.currency).value ?? null
  );
  const currencySymbol = item.currency_symbol ?? rec.currency_symbol ?? null;
  return {
    receipt_id: item.receipt_id || item.matched_receipt_id || null,
    merchant: item.merchant ?? getFieldInfo(rec.merchant).value ?? '',
    date: item.date ?? getFieldInfo(rec.date).value ?? '',
    total: item.total ?? getFieldInfo(rec.total).value ?? null,
    currency,
    currencySymbol,
    invoice_number:
      item.invoice_number ??
      item.receipt_number ??
      getFieldInfo(rec.invoice_number).value ??
      getFieldInfo(rec.receipt_number).value ??
      '',
    uploaded_at: item.uploaded_at || item.created_at || item.matched_at || '',
    image_url: item.image_url || null,
  };
}

function getSortableTimeMs(match) {
  const candidate =
    match?.summary?.uploaded_at || match?.matched_at || match?.summary?.date || '';
  if (!candidate) return Number.MAX_SAFE_INTEGER;
  const ms = new Date(candidate).getTime();
  return Number.isNaN(ms) ? Number.MAX_SAFE_INTEGER : ms;
}

function normalizeMatchEntry(rawMatch, receiptsById) {
  if (!rawMatch || typeof rawMatch !== 'object') return null;
  const matchedId = rawMatch.matched_receipt_id || rawMatch.receipt_id || null;
  if (!matchedId) return null;

  const matchType = normalizeMatchType(rawMatch.match_type);
  const linkedRecord = receiptsById instanceof Map ? receiptsById.get(matchedId) : null;
  const fallbackSummary = getDisplayReceiptSummary(linkedRecord);
  const rawSummary = rawMatch.summary && typeof rawMatch.summary === 'object' ? rawMatch.summary : {};

  const summary = {
    receipt_id: matchedId,
    merchant: rawSummary.merchant ?? fallbackSummary.merchant ?? '',
    date: rawSummary.date ?? fallbackSummary.date ?? '',
    total:
      rawSummary.total !== undefined && rawSummary.total !== null
        ? rawSummary.total
        : fallbackSummary.total,
    currency: normalizeCurrencyCode(rawSummary.currency ?? fallbackSummary.currency ?? null),
    currencySymbol: rawSummary.currency_symbol ?? fallbackSummary.currencySymbol ?? null,
    invoice_number: rawSummary.invoice_number ?? fallbackSummary.invoice_number ?? '',
    uploaded_at:
      rawSummary.uploaded_at ||
      rawMatch.matched_at ||
      fallbackSummary.uploaded_at ||
      '',
    deleted: Boolean(rawMatch.matched_receipt_deleted || rawSummary.deleted),
    days_left: rawSummary.days_left ?? null,
    image_url: rawSummary.image_url || fallbackSummary.image_url || null,
  };

  return {
    matched_receipt_id: matchedId,
    matchedReceiptDeleted: Boolean(rawMatch.matched_receipt_deleted || rawSummary.deleted),
    match_type: matchType,
    matchTypeLabel: getMatchTypeLabel(matchType),
    similarity: rawMatch.similarity ?? null,
    similarityPct: formatSimilarityPercent(rawMatch.similarity, matchType),
    matched_at: rawMatch.matched_at || summary.uploaded_at || '',
    summary,
  };
}

/**
 * Normalize duplicate information from either the target contract (`receipt.duplicate.matches`)
 * or the legacy verification breakdown (`verification.duplicate.{exact_file,transaction,visual_similarity}`).
 */
export function normalizeDuplicateInfo(item, receiptsById = null) {
  if (!item || typeof item !== 'object') {
    return {
      status: 'clear',
      decision: null,
      originalId: null,
      shortOriginalId: null,
      note: null,
      matches: [],
      exactFileHistory: null,
      visualDeletedNote: false,
      isUnresolved: false,
      isConfirmedDuplicate: false,
      isNotDuplicate: false,
    };
  }

  const dupContract =
    item.receipt?.duplicate && typeof item.receipt.duplicate === 'object'
      ? item.receipt.duplicate
      : item.duplicate && typeof item.duplicate === 'object'
      ? item.duplicate
      : null;

  const legacyDup =
    item.verification?.duplicate && typeof item.verification.duplicate === 'object'
      ? item.verification.duplicate
      : null;

  const exactFileHistory =
    legacyDup?.exact_file_history?.status === 'MATCH'
      ? legacyDup.exact_file_history
      : dupContract?.exact_file_history?.status === 'MATCH'
      ? dupContract.exact_file_history
      : null;
  const visualDeletedNote = Boolean(
    legacyDup?.visual_similarity?.permanently_deleted &&
      (legacyDup?.visual_similarity?.status === 'MATCH' ||
        legacyDup?.visual_similarity?.status === 'POTENTIAL_MATCH')
  );

  const matches = [];
  if (Array.isArray(dupContract?.matches)) {
    dupContract.matches.forEach((m) => {
      const normalized = normalizeMatchEntry(m, receiptsById);
      if (normalized) matches.push(normalized);
    });
  } else if (legacyDup) {
    const seenKeys = new Set();
    [
      ['exact_file', legacyDup.exact_file],
      ['same_transaction', legacyDup.transaction],
      ['visual', legacyDup.visual_similarity],
    ].forEach(([matchType, entry]) => {
      if (!entry || typeof entry !== 'object') return;
      if (entry.status !== 'MATCH' && entry.status !== 'POTENTIAL_MATCH') return;
      const matchedId = entry.matched_receipt_id;
      if (!matchedId) return;
      const key = `${matchType}:${matchedId}`;
      if (seenKeys.has(key)) return;
      seenKeys.add(key);
      const normalized = normalizeMatchEntry(
        {
          matched_receipt_id: matchedId,
          match_type: matchType,
          similarity: entry.similarity ?? (matchType === 'exact_file' ? 1.0 : null),
          matched_at: entry.matched_at || '',
          summary: entry.summary || null,
        },
        receiptsById
      );
      if (normalized) matches.push(normalized);
    });
  }

  // Default earliest uploaded match first
  matches.sort((a, b) => getSortableTimeMs(a) - getSortableTimeMs(b));

  const rawStatus = String(dupContract?.status || '').trim().toLowerCase();
  const rawDecision = String(dupContract?.decision || item.duplicate_decision || '')
    .trim()
    .toLowerCase();

  const isConfirmedDuplicate =
    rawDecision === 'duplicate' ||
    rawStatus === 'duplicate' ||
    rawStatus === 'confirmed_duplicate' ||
    Boolean(item.duplicate_of);

  const isNotDuplicate =
    !isConfirmedDuplicate &&
    (rawDecision === 'not_duplicate' || rawStatus === 'not_duplicate' || rawStatus === 'dismissed');

  const isUnresolved =
    !isConfirmedDuplicate &&
    !isNotDuplicate &&
    (matches.length > 0 || rawStatus === 'unresolved' || rawStatus === 'possible_duplicate');

  const originalId =
    dupContract?.original_id ||
    item.duplicate_of ||
    dupContract?.matched_receipt_id ||
    matches[0]?.matched_receipt_id ||
    null;

  return {
    status: isConfirmedDuplicate
      ? 'duplicate'
      : isNotDuplicate
      ? 'not_duplicate'
      : isUnresolved
      ? 'unresolved'
      : 'clear',
    decision: isConfirmedDuplicate
      ? 'duplicate'
      : isNotDuplicate
      ? 'not_duplicate'
      : null,
    originalId,
    shortOriginalId: originalId ? formatShortReceiptId(originalId) : null,
    note: dupContract?.note || null,
    decidedAt: dupContract?.decided_at || null,
    matches,
    exactFileHistory,
    visualDeletedNote,
    isUnresolved,
    isConfirmedDuplicate,
    isNotDuplicate,
  };
}

export function compareSummaryFields(currentSummary, originalSummary) {
  const normText = (v) =>
    String(v || '')
      .trim()
      .toLowerCase()
      .replace(/\s+/g, ' ');

  const normAmount = (total, currency) => {
    const num = total !== null && total !== undefined && !Number.isNaN(Number(total))
      ? Number(total).toFixed(2)
      : '';
    return `${normText(currency)}:${num}`;
  };

  const normDate = (val) => {
    const formatted = formatReceiptDate(val);
    return normText(formatted || val);
  };

  const curr = currentSummary || {};
  const orig = originalSummary || {};

  return {
    merchant: Boolean((curr.merchant || orig.merchant) && normText(curr.merchant) !== normText(orig.merchant)),
    date: Boolean((curr.date || orig.date) && normDate(curr.date) !== normDate(orig.date)),
    amount: Boolean(
      (curr.total !== null || orig.total !== null) &&
        normAmount(curr.total, curr.currency) !== normAmount(orig.total, orig.currency)
    ),
    invoice_number: Boolean(
      (curr.invoice_number || orig.invoice_number) &&
        normText(curr.invoice_number) !== normText(orig.invoice_number)
    ),
    uploaded_at: Boolean(
      (curr.uploaded_at || orig.uploaded_at) &&
        normText(curr.uploaded_at) !== normText(orig.uploaded_at)
    ),
  };
}

export const DUPLICATE_UNAVAILABLE_MESSAGE =
  "Duplicate review isn't available on the server yet";

export function isMissingDuplicateEndpointError(err) {
  return (
    err?.status === 404 ||
    err?.status === 405 ||
    err?.code === 'NOT_FOUND'
  );
}

export function formatUploadTimestamp(ts) {
  if (!ts) return 'Not available';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return String(ts);
  return d.toLocaleString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}
