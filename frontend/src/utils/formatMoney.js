// Shared locale-aware money formatting and currency aggregation utilities.
// Never defaults missing/ambiguous currencies to USD or INR, and never uses browser locale.

export const CURRENCY_LOCALES = {
  INR: 'en-IN',
  USD: 'en-US',
  EUR: 'de-DE',
  GBP: 'en-GB',
  JPY: 'ja-JP',
  CNY: 'zh-CN',
  KRW: 'ko-KR',
  AED: 'en-AE',
  CAD: 'en-CA',
  AUD: 'en-AU',
  SGD: 'en-SG',
  CHF: 'de-CH',
  SAR: 'en-SA',
};

export const ZERO_DECIMAL_CURRENCIES = new Set([
  'BIF', 'CLP', 'DJF', 'GNF', 'IDR', 'JPY', 'KMF', 'KRW',
  'MGA', 'PYG', 'RWF', 'UGX', 'VND', 'VUV', 'XAF', 'XOF', 'XPF',
]);

export const THREE_DECIMAL_CURRENCIES = new Set([
  'BHD', 'IQD', 'JOD', 'KWD', 'LYD', 'OMR', 'TND',
]);

const UNAMBIGUOUS_TOKEN_TO_ISO = {
  '₹': 'INR',
  'RS': 'INR',
  'RS.': 'INR',
  'INR': 'INR',
  '€': 'EUR',
  'EUR': 'EUR',
  '£': 'GBP',
  'GBP': 'GBP',
  'US$': 'USD',
  'USD': 'USD',
  'CA$': 'CAD',
  'CAD': 'CAD',
  'A$': 'AUD',
  'AU$': 'AUD',
  'AUD': 'AUD',
  'S$': 'SGD',
  'SG$': 'SGD',
  'SGD': 'SGD',
  'AED': 'AED',
  'JPY': 'JPY',
  'CNY': 'CNY',
};

/**
 * Normalize an ISO 4217 code or unambiguous token.
 * Ambiguous symbols ('$', '¥') or missing values return null rather than guessing.
 */
export function normalizeCurrencyCode(currency) {
  if (currency === null || currency === undefined) return null;
  const trimmed = String(currency).trim();
  if (!trimmed) return null;

  // Never guess from ambiguous symbols alone
  if (trimmed === '$' || trimmed === '¥' || trimmed === '￥') return null;

  const upper = trimmed.toUpperCase();
  if (UNAMBIGUOUS_TOKEN_TO_ISO[trimmed]) return UNAMBIGUOUS_TOKEN_TO_ISO[trimmed];
  if (UNAMBIGUOUS_TOKEN_TO_ISO[upper]) return UNAMBIGUOUS_TOKEN_TO_ISO[upper];

  if (/^[A-Z]{3}$/.test(upper)) {
    try {
      new Intl.NumberFormat('en-US', { style: 'currency', currency: upper }).format(1);
      return upper;
    } catch {
      return null;
    }
  }
  return null;
}

export function getCurrencyDecimals(currency) {
  const code = normalizeCurrencyCode(currency);
  if (!code) return 2;
  if (ZERO_DECIMAL_CURRENCIES.has(code)) return 0;
  if (THREE_DECIMAL_CURRENCIES.has(code)) return 3;
  return 2;
}

export function guessLikelyCurrency(printedSymbol) {
  if (!printedSymbol) return 'INR';
  const trimmed = String(printedSymbol).trim();
  const upper = trimmed.toUpperCase();
  if (trimmed === '$' || upper === 'US$' || upper === 'USD') return 'USD';
  if (trimmed === '¥' || trimmed === '￥' || upper === 'JPY') return 'JPY';
  if (trimmed === '₹' || upper === 'RS' || upper === 'RS.' || upper === 'INR') return 'INR';
  if (trimmed === '€' || upper === 'EUR') return 'EUR';
  if (trimmed === '£' || upper === 'GBP') return 'GBP';
  if (upper === 'AED') return 'AED';
  return 'INR';
}

/**
 * Format a numeric monetary value in the receipt's own currency.
 * Returns null if value is missing/non-numeric.
 * Never invents a different currency symbol when currency is null/unknown;
 * if printedSymbol is provided while unconfirmed, prefixes that printed symbol.
 */
export function formatMoney(value, currency = null, options = {}) {
  const {
    includeCode = false,
    showUnknownNote = false,
    printedSymbol = null,
    fallbackLabel = null,
  } = options;

  if (value === null || value === undefined || value === '' || typeof value === 'boolean') {
    return fallbackLabel;
  }
  const num = Number(value);
  if (!Number.isFinite(num)) {
    return fallbackLabel;
  }

  const code = normalizeCurrencyCode(currency);
  if (!code) {
    const plain = new Intl.NumberFormat('en-US', {
      style: 'decimal',
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(num);
    if (printedSymbol) {
      const sym = String(printedSymbol).trim();
      if (sym) {
        const negative = num < 0;
        const absPlain = new Intl.NumberFormat('en-US', {
          style: 'decimal',
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        }).format(Math.abs(num));
        const joiner = sym.length > 1 && !sym.endsWith('$') ? `${sym} ` : sym;
        return `${negative ? '-' : ''}${joiner}${absPlain}`;
      }
    }
    return showUnknownNote ? `${plain} (Unknown currency)` : plain;
  }

  const locale = CURRENCY_LOCALES[code] || 'en-US';
  const decimals = getCurrencyDecimals(code);

  try {
    const formatted = new Intl.NumberFormat(locale, {
      style: 'currency',
      currency: code,
      currencyDisplay: code === 'AED' ? 'code' : 'symbol',
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    }).format(num);
    return includeCode && !formatted.includes(code) ? `${formatted} · ${code}` : formatted;
  } catch {
    const plain = new Intl.NumberFormat('en-US', {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    }).format(num);
    return `${code} ${plain}`;
  }
}

/**
 * Group and sum receipt totals strictly per currency (never adding different currencies together).
 */
export function groupTotalsByCurrency(receipts = []) {
  const totalsMap = new Map();
  let unknownCount = 0;

  for (const row of receipts) {
    if (!row) continue;
    const rawTotal =
      row.total ?? (row.receipt?.total && typeof row.receipt.total === 'object' ? row.receipt.total.value : row.receipt?.total);
    if (rawTotal === null || rawTotal === undefined || rawTotal === '') continue;
    const num = Number(rawTotal);
    if (!Number.isFinite(num)) continue;

    const rawCurrency =
      row.currency ??
      (row.receipt?.currency && typeof row.receipt.currency === 'object'
        ? row.receipt.currency.value
        : row.receipt?.currency);
    const code = normalizeCurrencyCode(rawCurrency);

    if (!code) {
      unknownCount += 1;
      continue;
    }

    const decimals = getCurrencyDecimals(code);
    const scale = 10 ** decimals;
    const minor = Math.round(num * scale);
    totalsMap.set(code, (totalsMap.get(code) || 0) + minor);
  }

  const groups = Array.from(totalsMap.entries())
    .sort(([a], [b]) => {
      if (a === 'INR') return -1;
      if (b === 'INR') return 1;
      return a.localeCompare(b);
    })
    .map(([code, minorSum]) => {
      const decimals = getCurrencyDecimals(code);
      const major = minorSum / 10 ** decimals;
      return {
        currency: code,
        total: major,
        formatted: formatMoney(major, code),
      };
    });

  return {
    groups,
    unknownCount,
    hasUnknownCurrency: unknownCount > 0,
    summaryText: groups.map((g) => g.formatted).join(' + '),
  };
}
