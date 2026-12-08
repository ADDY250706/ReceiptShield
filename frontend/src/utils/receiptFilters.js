import { formatReasonText } from './duplicateHelpers.js';

const SAVED_VIEWS_KEY = 'receiptshield_saved_views_v1';

const NON_FLAG_REASON_KEYS = new Set(['clean_pass', 'shadow_mode']);

export const DEFAULT_RECEIPTS_FILTERS = {
  status: 'all',
  q: '',
  receiptDateFrom: '',
  receiptDateTo: '',
  checkedFrom: '',
  checkedTo: '',
  currency: '',
  amountMin: '',
  amountMax: '',
  decisionSource: '',
  reviewer: '',
  flagReason: '',
  sort: 'checked_at',
  page: 1,
  pageSize: 15,
};

function formatUtcDateOnly(dateObj) {
  const y = dateObj.getUTCFullYear();
  const m = String(dateObj.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dateObj.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function parseIsoDay(isoDay) {
  if (!isoDay || !/^\d{4}-\d{2}-\d{2}$/.test(isoDay)) return null;
  const [y, m, d] = isoDay.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

/**
 * Compute inclusive YYYY-MM-DD range & timeseries bucket for dashboard period selector.
 */
export function computePeriodRange(preset = '30d', customFrom = '', customTo = '', todayOverride = null) {
  const todayDate = todayOverride
    ? parseIsoDay(todayOverride) || new Date()
    : parseIsoDay(formatUtcDateOnly(new Date()));
  const todayIso = formatUtcDateOnly(todayDate);

  if (preset === 'custom') {
    const start = parseIsoDay(customFrom);
    const end = parseIsoDay(customTo);
    const effFrom = start ? customFrom : todayIso;
    const effTo = end ? customTo : todayIso;
    const orderedFrom = effFrom <= effTo ? effFrom : effTo;
    const orderedTo = effFrom <= effTo ? effTo : effFrom;
    const d1 = parseIsoDay(orderedFrom);
    const d2 = parseIsoDay(orderedTo);
    const dayCount = d1 && d2 ? Math.max(1, Math.round((d2 - d1) / 86400000) + 1) : 1;
    return {
      preset: 'custom',
      from: orderedFrom,
      to: orderedTo,
      dayCount,
      bucket: dayCount > 45 ? 'week' : 'day',
      label: `${orderedFrom} to ${orderedTo}`,
    };
  }

  const daysMap = { '7d': 7, '30d': 30, '90d': 90 };
  const days = daysMap[preset] || 30;
  const start = new Date(todayDate.getTime() - (days - 1) * 86400000);
  return {
    preset: days === 7 ? '7d' : days === 90 ? '90d' : '30d',
    from: formatUtcDateOnly(start),
    to: todayIso,
    dayCount: days,
    bucket: days > 45 ? 'week' : 'day',
    label: `Last ${days} days`,
  };
}

export function formatDurationSeconds(seconds) {
  if (seconds === null || seconds === undefined || Number.isNaN(Number(seconds))) {
    return null;
  }
  const sec = Math.max(0, Math.round(Number(seconds)));
  if (sec < 60) return `${sec}s`;
  const mins = Math.floor(sec / 60);
  const remSec = sec % 60;
  if (mins < 60) return remSec > 0 ? `${mins}m ${remSec}s` : `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const remMin = mins % 60;
  if (hrs < 24) return remMin > 0 ? `${hrs}h ${remMin}m` : `${hrs}h`;
  const days = Math.floor(hrs / 24);
  const remHr = hrs % 24;
  return remHr > 0 ? `${days}d ${remHr}h` : `${days}d`;
}

export function computePeriodDelta(currentVal, prevVal, { suffix = '', decimals = 0 } = {}) {
  if (
    currentVal === null ||
    currentVal === undefined ||
    prevVal === null ||
    prevVal === undefined ||
    Number.isNaN(Number(currentVal)) ||
    Number.isNaN(Number(prevVal))
  ) {
    return null;
  }
  const diff = Number(currentVal) - Number(prevVal);
  const rounded = decimals > 0 ? Number(diff.toFixed(decimals)) : Math.round(diff);
  const sign = rounded > 0 ? '+' : '';
  const direction = rounded > 0 ? 'up' : rounded < 0 ? 'down' : 'flat';
  return {
    diff: rounded,
    direction,
    formatted: `${sign}${rounded}${suffix} vs prior period`,
  };
}

export function extractRowFlags(item) {
  if (!item || typeof item !== 'object') return { count: 0, items: [] };
  const reasons = [];
  const seen = new Set();

  const sourceList =
    Array.isArray(item.decision_reasons) && item.decision_reasons.length > 0
      ? item.decision_reasons
      : Array.isArray(item.risk?.breakdown)
      ? item.risk.breakdown
      : [];

  for (const r of sourceList) {
    if (!r || typeof r !== 'object') continue;
    const key = String(r.key || '').trim();
    if (!key || NON_FLAG_REASON_KEYS.has(key) || seen.has(key)) continue;
    seen.add(key);
    reasons.push({
      key,
      reason: formatReasonText(r) || key.replace(/_/g, ' '),
      points: Number(r.points || 0),
    });
  }

  if (
    (item.currency_needs_review || item.receipt?.currency_needs_review) &&
    !seen.has('unconfirmed_currency')
  ) {
    seen.add('unconfirmed_currency');
    reasons.push({
      key: 'unconfirmed_currency',
      reason: 'Currency needs confirmation',
      points: 0,
    });
  }

  if (item.spot_check && !seen.has('spot_check')) {
    seen.add('spot_check');
    reasons.push({
      key: 'spot_check',
      reason: 'Selected for quality spot-check',
      points: 0,
    });
  }

  return { count: reasons.length, items: reasons };
}

export function parseReceiptsQueryParams(searchParams) {
  const sp =
    searchParams instanceof URLSearchParams
      ? searchParams
      : new URLSearchParams(searchParams || '');
  const rawPage = Number(sp.get('page') || DEFAULT_RECEIPTS_FILTERS.page);
  const rawPageSize = Number(sp.get('page_size') || DEFAULT_RECEIPTS_FILTERS.pageSize);
  const rawStatus = (sp.get('status') || DEFAULT_RECEIPTS_FILTERS.status).toLowerCase();
  const status = rawStatus === 'deleted' ? DEFAULT_RECEIPTS_FILTERS.status : rawStatus;
  return {
    status,
    q: sp.get('q') || '',
    receiptDateFrom: sp.get('receipt_date_from') || '',
    receiptDateTo: sp.get('receipt_date_to') || '',
    checkedFrom: sp.get('checked_from') || '',
    checkedTo: sp.get('checked_to') || '',
    currency: sp.get('currency') || '',
    amountMin: sp.get('amount_min') || '',
    amountMax: sp.get('amount_max') || '',
    decisionSource: sp.get('decision_source') || '',
    reviewer: sp.get('reviewer') || '',
    flagReason: sp.get('flag_reason') || '',
    sort: sp.get('sort') || DEFAULT_RECEIPTS_FILTERS.sort,
    page: Number.isFinite(rawPage) && rawPage >= 1 ? Math.floor(rawPage) : 1,
    pageSize:
      Number.isFinite(rawPageSize) && rawPageSize >= 5 && rawPageSize <= 100
        ? Math.floor(rawPageSize)
        : DEFAULT_RECEIPTS_FILTERS.pageSize,
  };
}

export function serializeReceiptsQueryParams(filters) {
  const params = new URLSearchParams();
  if (filters.status && filters.status !== 'all') params.set('status', filters.status);
  if (filters.q && filters.q.trim()) params.set('q', filters.q.trim());
  if (filters.receiptDateFrom) params.set('receipt_date_from', filters.receiptDateFrom);
  if (filters.receiptDateTo) params.set('receipt_date_to', filters.receiptDateTo);
  if (filters.checkedFrom) params.set('checked_from', filters.checkedFrom);
  if (filters.checkedTo) params.set('checked_to', filters.checkedTo);
  if (filters.currency) params.set('currency', filters.currency);
  if (filters.amountMin !== '' && filters.amountMin !== undefined) {
    params.set('amount_min', String(filters.amountMin));
  }
  if (filters.amountMax !== '' && filters.amountMax !== undefined) {
    params.set('amount_max', String(filters.amountMax));
  }
  if (filters.decisionSource) params.set('decision_source', filters.decisionSource);
  if (filters.reviewer && filters.reviewer.trim()) params.set('reviewer', filters.reviewer.trim());
  if (filters.flagReason) params.set('flag_reason', filters.flagReason);
  if (filters.sort && filters.sort !== DEFAULT_RECEIPTS_FILTERS.sort) {
    params.set('sort', filters.sort);
  }
  if (filters.page && Number(filters.page) > 1) params.set('page', String(filters.page));
  if (filters.pageSize && Number(filters.pageSize) !== DEFAULT_RECEIPTS_FILTERS.pageSize) {
    params.set('page_size', String(filters.pageSize));
  }
  return params;
}

export function countActiveFilters(filters) {
  if (!filters) return 0;
  let n = 0;
  if (filters.q?.trim()) n += 1;
  if (filters.receiptDateFrom || filters.receiptDateTo) n += 1;
  if (filters.checkedFrom || filters.checkedTo) n += 1;
  if (filters.currency) n += 1;
  if (filters.amountMin !== '' || filters.amountMax !== '') n += 1;
  if (filters.decisionSource) n += 1;
  if (filters.reviewer?.trim()) n += 1;
  if (filters.flagReason) n += 1;
  return n;
}

function sanitizeSavedFilters(filters) {
  const merged = { ...DEFAULT_RECEIPTS_FILTERS, ...(filters || {}), page: 1 };
  if (String(merged.status || '').toLowerCase() === 'deleted') {
    merged.status = DEFAULT_RECEIPTS_FILTERS.status;
  }
  return merged;
}

export function loadSavedViews(storage = typeof window !== 'undefined' ? window.localStorage : null) {
  if (!storage) return [];
  try {
    const raw = storage.getItem(SAVED_VIEWS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map((v) =>
      v && typeof v === 'object' ? { ...v, filters: sanitizeSavedFilters(v.filters) } : v
    );
  } catch {
    return [];
  }
}

export function saveNamedView(
  name,
  filters,
  storage = typeof window !== 'undefined' ? window.localStorage : null
) {
  const cleanName = String(name || '').trim();
  if (!cleanName || !storage) return loadSavedViews(storage);
  const existing = loadSavedViews(storage);
  const next = [
    ...existing.filter((v) => v.name.toLowerCase() !== cleanName.toLowerCase()),
    {
      id: `view-${Date.now()}`,
      name: cleanName,
      filters: sanitizeSavedFilters(filters),
      createdAt: new Date().toISOString(),
    },
  ];
  try {
    storage.setItem(SAVED_VIEWS_KEY, JSON.stringify(next));
  } catch {
    // ignore storage quota errors
  }
  return next;
}

export function deleteSavedView(
  id,
  storage = typeof window !== 'undefined' ? window.localStorage : null
) {
  if (!storage) return [];
  const next = loadSavedViews(storage).filter((v) => v.id !== id);
  try {
    storage.setItem(SAVED_VIEWS_KEY, JSON.stringify(next));
  } catch {
    // ignore
  }
  return next;
}
