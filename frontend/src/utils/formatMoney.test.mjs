import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatMoney,
  groupTotalsByCurrency,
  normalizeCurrencyCode,
} from './formatMoney.js';

test('normalizeCurrencyCode preserves valid ISO codes and rejects ambiguous/missing ones', () => {
  assert.equal(normalizeCurrencyCode('INR'), 'INR');
  assert.equal(normalizeCurrencyCode('inr'), 'INR');
  assert.equal(normalizeCurrencyCode('₹'), 'INR');
  assert.equal(normalizeCurrencyCode('Rs.'), 'INR');
  assert.equal(normalizeCurrencyCode('USD'), 'USD');
  assert.equal(normalizeCurrencyCode('EUR'), 'EUR');
  assert.equal(normalizeCurrencyCode('GBP'), 'GBP');
  assert.equal(normalizeCurrencyCode('JPY'), 'JPY');
  assert.equal(normalizeCurrencyCode('$'), null);
  assert.equal(normalizeCurrencyCode('¥'), null);
  assert.equal(normalizeCurrencyCode(null), null);
  assert.equal(normalizeCurrencyCode(undefined), null);
  assert.equal(normalizeCurrencyCode('INVALID'), null);
});

test('formatMoney formats INR using en-IN grouping without defaulting unknown currency', () => {
  assert.equal(formatMoney(123456, 'INR'), '₹1,23,456.00');
  assert.equal(formatMoney(48.2, 'INR', { includeCode: true }), '₹48.20 · INR');
  assert.equal(formatMoney(1234.56, 'USD'), '$1,234.56');
  assert.equal(formatMoney(1234.56, 'USD', { includeCode: true }), '$1,234.56 · USD');

  const eurFormatted = formatMoney(1234.56, 'EUR');
  assert.ok(eurFormatted.includes('1.234,56'));
  assert.ok(eurFormatted.includes('€'));

  const jpyFormatted = formatMoney(1234, 'JPY');
  assert.ok(!jpyFormatted.includes('.'));
  assert.ok(jpyFormatted.includes('1,234'));

  // Missing or ambiguous currency must NEVER show '$' or '₹'
  assert.equal(formatMoney(48.2, null), '48.20');
  assert.equal(formatMoney(48.2, '$'), '48.20');
  assert.equal(formatMoney(48.2, null, { showUnknownNote: true }), '48.20 (Unknown currency)');
});

test('groupTotalsByCurrency separates currencies instead of summing them together', () => {
  const result = groupTotalsByCurrency([
    { total: 12000, currency: 'INR' },
    { total: 340, currency: 'USD' },
    { total: 500, currency: 'INR' },
    { total: 99, currency: null },
  ]);

  assert.equal(result.groups.length, 2);
  assert.equal(result.groups[0].currency, 'INR');
  assert.equal(result.groups[0].formatted, '₹12,500.00');
  assert.equal(result.groups[1].currency, 'USD');
  assert.equal(result.groups[1].formatted, '$340.00');
  assert.equal(result.summaryText, '₹12,500.00 + $340.00');
  assert.equal(result.unknownCount, 1);
  assert.equal(result.hasUnknownCurrency, true);
});
