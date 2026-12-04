import {
  formatMoney,
  groupTotalsByCurrency,
  guessLikelyCurrency,
  normalizeCurrencyCode,
} from './formatMoney.js';
import {
  formatCalendarDateString,
  formatCheckedTimestamp,
  resolveReceiptDateDisplay,
} from './formatDate.js';

export {
  formatCalendarDateString,
  formatCheckedTimestamp,
  formatMoney,
  groupTotalsByCurrency,
  guessLikelyCurrency,
  normalizeCurrencyCode,
  resolveReceiptDateDisplay,
};

export function getFieldInfo(field) {
  if (field && typeof field === 'object' && 'status' in field) {
    return {
      value: field.value ?? null,
      status: field.status || (field.value == null ? 'MISSING' : 'FOUND'),
      confidence: field.confidence ?? null,
    };
  }
  if (field === null || field === undefined || field === '') {
    return {
      value: null,
      status: 'MISSING',
      confidence: null,
    };
  }
  return {
    value: field,
    status: 'FOUND',
    confidence: null,
  };
}

export function formatCurrency(value, currency = null, options = {}) {
  return formatMoney(value, currency, options);
}

export function formatReceiptDate(dateStr) {
  if (!dateStr) return null;
  const info = resolveReceiptDateDisplay(dateStr);
  if (info.status === 'valid') return info.label;
  return String(dateStr).trim();
}
