export function getFieldInfo(field, fallbackMissing = false) {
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
      status: fallbackMissing ? 'MISSING' : 'MISSING',
      confidence: null,
    };
  }
  return {
    value: field,
    status: 'FOUND',
    confidence: null,
  };
}

export function formatCurrency(value, currency = 'INR') {
  if (value === null || value === undefined || Number.isNaN(Number(value))) {
    return null;
  }

  const currencyMap = {
    '$': 'USD',
    'US$': 'USD',
    'USD': 'USD',
    '₹': 'INR',
    'INR': 'INR',
    '€': 'EUR',
    'EUR': 'EUR',
    '£': 'GBP',
    'GBP': 'GBP',
  };

  const code = currencyMap[String(currency).trim().toUpperCase()]
    || currencyMap[String(currency).trim()]
    || String(currency).trim().toUpperCase();

  try {
    return new Intl.NumberFormat(
      code === 'INR' ? 'en-IN' : 'en-US',
      {
        style: 'currency',
        currency: code,
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      }
    ).format(Number(value));
  } catch {
    return Number(value).toFixed(2);
  }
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
