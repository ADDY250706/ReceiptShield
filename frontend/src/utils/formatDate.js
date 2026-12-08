/**
 * Canonical date formatting utilities separating:
 * 1. Receipt calendar date ("28 Sep 2026" — date only, NO timezone conversion)
 * 2. System checked timestamp ("4 Dec 2026, 3:12 PM" in user local timezone, full + relative in tooltip)
 */

const MONTHS_SHORT = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

function parseIsoCalendarParts(text) {
  const m = String(text || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  return { year, month, day };
}

export function formatCalendarDateString(rawIso) {
  const parts = parseIsoCalendarParts(rawIso);
  if (!parts) return null;
  return `${parts.day} ${MONTHS_SHORT[parts.month - 1]} ${parts.year}`;
}

/**
 * Resolve receipt calendar date state WITHOUT ever falling back to upload/checked timestamps.
 * Returns { status: 'valid'|'unclear'|'missing', label: string, iso: string|null, rawText: string|null, tooltip: string|null }
 */
export function resolveReceiptDateDisplay(itemOrRaw) {
  let receiptDate = null;
  let validFlag = null;
  let rawText = null;

  if (itemOrRaw && typeof itemOrRaw === 'object') {
    const rec = itemOrRaw.receipt && typeof itemOrRaw.receipt === 'object' ? itemOrRaw.receipt : {};
    receiptDate = itemOrRaw.receipt_date ?? rec.receipt_date ?? null;
    if (itemOrRaw.receipt_date_valid !== undefined && itemOrRaw.receipt_date_valid !== null) {
      validFlag = Boolean(itemOrRaw.receipt_date_valid);
    } else if (rec.receipt_date_valid !== undefined && rec.receipt_date_valid !== null) {
      validFlag = Boolean(rec.receipt_date_valid);
    }
    const candRaw =
      itemOrRaw.raw_receipt_date ??
      rec.raw_receipt_date ??
      itemOrRaw.date ??
      rec.date?.value ??
      rec.date ??
      null;
    rawText = candRaw !== null && candRaw !== undefined && String(candRaw).trim()
      ? String(candRaw).trim()
      : null;

    if (!receiptDate && validFlag !== false && rawText && parseIsoCalendarParts(rawText)) {
      receiptDate = rawText;
    }
  } else if (itemOrRaw !== null && itemOrRaw !== undefined && String(itemOrRaw).trim()) {
    rawText = String(itemOrRaw).trim();
    if (parseIsoCalendarParts(rawText)) {
      receiptDate = rawText;
      validFlag = true;
    } else {
      validFlag = false;
    }
  }

  if (receiptDate && validFlag !== false) {
    const formatted = formatCalendarDateString(receiptDate);
    if (formatted) {
      return {
        status: 'valid',
        label: formatted,
        iso: String(receiptDate).trim(),
        rawText: rawText || String(receiptDate).trim(),
        tooltip: null,
      };
    }
  }

  if (rawText) {
    return {
      status: 'unclear',
      label: 'Date unclear',
      iso: null,
      rawText,
      tooltip: `Extracted date text: "${rawText}"`,
    };
  }

  return {
    status: 'missing',
    label: 'Not found',
    iso: null,
    rawText: null,
    tooltip: null,
  };
}

export function formatRelativeTime(dateObj, now = new Date()) {
  if (!(dateObj instanceof Date) || Number.isNaN(dateObj.getTime())) return '';
  const diffSec = Math.round((now.getTime() - dateObj.getTime()) / 1000);
  const abs = Math.abs(diffSec);
  const suffix = diffSec >= 0 ? 'ago' : 'from now';
  if (abs < 45) return 'just now';
  if (abs < 3600) {
    const mins = Math.max(1, Math.round(abs / 60));
    return `${mins} ${mins === 1 ? 'minute' : 'minutes'} ${suffix}`;
  }
  if (abs < 86400) {
    const hrs = Math.round(abs / 3600);
    return `${hrs} ${hrs === 1 ? 'hour' : 'hours'} ${suffix}`;
  }
  if (abs < 86400 * 30) {
    const days = Math.round(abs / 86400);
    return `${days} ${days === 1 ? 'day' : 'days'} ${suffix}`;
  }
  const months = Math.round(abs / (86400 * 30));
  return `${months} ${months === 1 ? 'month' : 'months'} ${suffix}`;
}

export function formatCheckedTimestamp(rawTs, { now = new Date() } = {}) {
  if (!rawTs) {
    return { label: 'Not checked', tooltip: null, relative: null, iso: null, ms: 0 };
  }
  const text = String(rawTs).trim();
  const parsed = new Date(text);
  if (Number.isNaN(parsed.getTime())) {
    return { label: text, tooltip: text, relative: null, iso: text, ms: 0 };
  }

  const datePart = parsed.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
  const timePart = parsed.toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });
  const fullWithTz = parsed.toLocaleString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
    timeZoneName: 'short',
  });
  const relative = formatRelativeTime(parsed, now);

  return {
    label: `${datePart}, ${timePart}`,
    tooltip: relative ? `${fullWithTz} (${relative})` : fullWithTz,
    relative,
    iso: parsed.toISOString(),
    ms: parsed.getTime(),
  };
}

export function getCheckedTimestampValue(item) {
  if (!item || typeof item !== 'object') return null;
  const rec = item.receipt && typeof item.receipt === 'object' ? item.receipt : {};
  return item.checked_at || rec.checked_at || item.created_at || null;
}

export function formatReviewedDateShort(rawTs) {
  if (!rawTs) return '';
  const parsed = new Date(String(rawTs).trim());
  if (Number.isNaN(parsed.getTime())) return '';
  const datePart = parsed.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
  const timePart = parsed.toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });
  return `${datePart}, ${timePart}`;
}
