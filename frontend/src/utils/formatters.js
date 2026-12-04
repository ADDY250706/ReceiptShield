import {
  formatMoney,
  groupTotalsByCurrency,
  guessLikelyCurrency,
  normalizeCurrencyCode,
} from './formatMoney';

export { formatMoney, groupTotalsByCurrency, guessLikelyCurrency, normalizeCurrencyCode };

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
  const parsed = new Date(dateStr);
  if (Number.isNaN(parsed.getTime())) return String(dateStr);
  return parsed.toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}
