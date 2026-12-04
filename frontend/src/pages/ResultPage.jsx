import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  Check,
  CheckCircle2,
  ClipboardCheck,
  Copy,
  Download,
  HelpCircle,
  Loader2,
  RotateCcw,
} from 'lucide-react';
import AppShell from '../components/AppShell';
import StatusPill from '../components/StatusPill';
import RiskScoreRing from '../components/RiskScoreRing';
import ReceiptPreview from '../components/ReceiptPreview';
import ErrorBanner from '../components/ErrorBanner';
import ReviewModal from '../components/ReviewModal';
import {
  confirmReceiptCurrency,
  downloadAuditReport,
  getReceipt,
  reviewReceipt,
} from '../services/api';
import {
  formatMoney,
  formatReceiptDate,
  getFieldInfo,
  guessLikelyCurrency,
  normalizeCurrencyCode,
} from '../utils/formatters';
import {
  DOT_COLORS,
  getCheckStatusBadge,
  getFlagReasonDisplay,
  getLowConfidenceFields,
  getOverallDuplicateStatus,
  getReviewStatusBadge,
  getRiskLevelBadge,
  normalizeIntegritySignals,
} from '../utils/statusMappings';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';

function DetailValue({ field, formatter }) {
  const info = getFieldInfo(field);
  if (info.status === 'MISSING' || info.value === null || info.value === undefined) {
    return <span className="text-[14px] font-medium text-muted">Not found</span>;
  }
  const display = formatter ? formatter(info.value) : String(info.value);
  return (
    <span className="inline-flex items-center gap-2 flex-wrap justify-end">
      <span className="text-[14px] font-semibold text-ink">{display}</span>
      {info.status === 'LOW_CONFIDENCE' && (
        <StatusPill label="Low confidence" tone="amber" showDot />
      )}
    </span>
  );
}

function DuplicateRow({ label, entry }) {
  const badge = getCheckStatusBadge(entry?.status || 'NOT_CHECKED');
  const matchedId = entry?.matched_receipt_id;

  return (
    <div className="py-3.5 flex items-center justify-between gap-3 flex-wrap">
      <div className="min-w-0">
        <p className="text-[14px] font-medium text-ink">{label}</p>
        {matchedId && (
          <p className="mt-0.5 text-[13px] text-muted">
            Matched receipt:{' '}
            <Link
              to={`/receipts/${matchedId}`}
              className="font-semibold text-primary dark:text-active-nav-text hover:underline"
            >
              {matchedId}
            </Link>
          </p>
        )}
      </div>
      <StatusPill label={badge.label} tone={badge.tone} showDot />
    </div>
  );
}

export default function ResultPage() {
  const { id } = useParams();
  const { user } = useAuth();
  const { showToast } = useToast();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [reportError, setReportError] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [copiedId, setCopiedId] = useState(false);
  const [changingCurrency, setChangingCurrency] = useState(false);
  const [selectedCurrencyInput, setSelectedCurrencyInput] = useState('');
  const [confirmingCurrency, setConfirmingCurrency] = useState(false);
  const [currencyServerNotice, setCurrencyServerNotice] = useState('');
  const [reviewModalOpen, setReviewModalOpen] = useState(false);
  const [submittingReview, setSubmittingReview] = useState(false);
  const [activeTooltipIdx, setActiveTooltipIdx] = useState(null);

  const loadReceipt = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    setReportError(false);
    setChangingCurrency(false);
    setCurrencyServerNotice('');
    try {
      const res = await getReceipt(id);
      setData(res);
      const sym = res?.receipt?.currency_symbol ?? res?.currency_symbol ?? null;
      setSelectedCurrencyInput(guessLikelyCurrency(sym));
    } catch (err) {
      console.error('Failed to load receipt detail:', err);
      setLoadError({
        code: err?.code || 'ERROR',
        message:
          err?.code === 'NOT_FOUND'
            ? 'We could not find an analysis record for that receipt.'
            : 'We could not reach the verification service right now. Please try again.',
      });
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    loadReceipt();
  }, [loadReceipt]);

  async function handleCopyId() {
    if (!data?.receipt_id) return;
    try {
      await navigator.clipboard.writeText(data.receipt_id);
      setCopiedId(true);
      showToast('Receipt ID copied.');
      setTimeout(() => setCopiedId(false), 2000);
    } catch {
      showToast('Could not copy receipt ID.', 'error');
    }
  }

  async function handleDownloadReport() {
    if (!data) return;
    setDownloading(true);
    setReportError(false);
    try {
      await downloadAuditReport(data.receipt_id);
      showToast('Audit report downloaded.');
    } catch (err) {
      console.error('Failed to download report:', err);
      setReportError(true);
      showToast('Could not generate the audit report right now.', 'error');
    } finally {
      setDownloading(false);
    }
  }

  async function handleReviewDecision(decision, note = '') {
    if (!data || submittingReview) return;
    const prevSnapshot = data;
    const isUndo = decision === 'pending' || decision === null;
    const optimisticPatch = isUndo
      ? { review_status: null, reviewed_by: null, reviewed_at: null, review_note: null }
      : {
          review_status: decision,
          reviewed_by: user?.email || user?.displayName || user?.uid || 'you',
          reviewed_at: new Date().toISOString(),
          review_note: note?.trim() || null,
        };

    setSubmittingReview(true);
    setData((curr) => (curr ? { ...curr, ...optimisticPatch } : curr));

    try {
      const updated = await reviewReceipt(data.receipt_id, decision, note);
      setData((curr) =>
        curr
          ? {
              ...curr,
              review_status: updated.review_status ?? null,
              reviewed_by: updated.reviewed_by ?? null,
              reviewed_at: updated.reviewed_at ?? null,
              review_note: updated.review_note ?? null,
            }
          : curr
      );
      setReviewModalOpen(false);
      showToast(
        isUndo
          ? 'Review cleared; receipt reopened.'
          : decision === 'approved'
          ? 'Receipt marked as approved.'
          : 'Receipt marked as rejected.'
      );
    } catch (err) {
      console.error('Failed to save receipt review:', err);
      setData(prevSnapshot);
      showToast(err?.message || 'Could not update review status. Please try again.', 'error');
    } finally {
      setSubmittingReview(false);
    }
  }

  async function handleConfirmCurrency(targetCode) {
    if (!data || !targetCode || confirmingCurrency) return;
    setConfirmingCurrency(true);
    setCurrencyServerNotice('');
    try {
      await confirmReceiptCurrency(data.receipt_id, targetCode);
      const refreshed = await getReceipt(data.receipt_id);
      setData(refreshed);
      setChangingCurrency(false);
      if (refreshed?.receipt?.currency_needs_review || !refreshed?.receipt?.currency) {
        setCurrencyServerNotice(
          'Currency saved, but the server still returned currency review flags.'
        );
      } else {
        showToast(`Currency confirmed as ${targetCode}.`);
      }
    } catch (err) {
      console.error(
        `Failed to confirm currency (status ${err?.status ?? 'unknown'} at ${
          err?.url || `/api/receipts/${encodeURIComponent(data.receipt_id)}/currency`
        }):`,
        err
      );
      try {
        const refreshed = await getReceipt(data.receipt_id);
        setData(refreshed);
      } catch {
        // Keep current backend snapshot if refetch also fails
      }
      const isMissingEndpoint = err?.status === 404 || err?.status === 405;
      const msg = isMissingEndpoint
        ? 'Currency confirmation endpoint is not available on the server yet.'
        : err?.message || 'Could not confirm currency right now. Please try again.';
      if (isMissingEndpoint) {
        setCurrencyServerNotice('');
      } else {
        setCurrencyServerNotice(msg);
      }
      showToast(msg, 'error');
    } finally {
      setConfirmingCurrency(false);
    }
  }

  if (loading) {
    return (
      <AppShell title="Receipt verification" backTo="/receipts" backLabel="Back to receipts">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-6 rs-card p-6 h-[520px] animate-pulse" />
          <div className="lg:col-span-6 space-y-5">
            <div className="rs-card p-6 h-36 animate-pulse" />
            <div className="rs-card p-6 h-64 animate-pulse" />
          </div>
        </div>
      </AppShell>
    );
  }

  if (loadError || !data) {
    const isNotFound = loadError?.code === 'NOT_FOUND';
    return (
      <AppShell title="Receipt verification" backTo="/receipts" backLabel="Back to receipts">
        <div className="max-w-[720px]">
          {isNotFound ? (
            <div className="rs-card p-8 text-center">
              <h2 className="text-[22px] font-bold text-ink">Receipt not found</h2>
              <p className="mt-2 text-[15px] text-muted">{loadError?.message}</p>
              <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
                <Link to="/receipts" className="rs-btn-secondary">
                  Back to receipts
                </Link>
                <Link to="/upload" className="rs-btn-primary">
                  Upload a receipt
                </Link>
              </div>
            </div>
          ) : (
            <ErrorBanner
              title="Unable to open receipt"
              message={loadError?.message}
              onRetry={loadReceipt}
            />
          )}
        </div>
      </AppShell>
    );
  }

  const receipt = data.receipt || {};
  const merchantInfo = getFieldInfo(receipt.merchant);
  const dateInfo = getFieldInfo(receipt.date);
  const totalInfo = getFieldInfo(receipt.total);
  const detectedCurrency = normalizeCurrencyCode(
    getFieldInfo(receipt.currency).value ?? data.currency ?? null
  );
  const activeCurrency = detectedCurrency;
  const currencySymbol = receipt.currency_symbol ?? data.currency_symbol ?? null;
  const likelyCurrency = guessLikelyCurrency(currencySymbol);
  const currencyNeedsReview = Boolean(
    receipt.currency_needs_review ?? data.currency_needs_review ?? !detectedCurrency
  );
  const formatReceiptAmount = (val) =>
    formatMoney(val, activeCurrency, { printedSymbol: currencySymbol });
  const items = Array.isArray(receipt.items) ? receipt.items : [];
  const verification = data.verification || {};
  const duplicate = verification.duplicate || {};
  const tampering = data.tampering_analysis || {};
  const risk = data.risk || {};
  const riskBadge = getRiskLevelBadge(risk.level);
  const reviewBadge = getReviewStatusBadge(data.review_status);
  const isReviewed = Boolean(reviewBadge);
  const reviewerName =
    data.reviewed_by &&
    user &&
    (data.reviewed_by === user.email ||
      data.reviewed_by === user.displayName ||
      data.reviewed_by === user.uid)
      ? 'you'
      : data.reviewed_by;

  const dupStatus = getOverallDuplicateStatus(duplicate);
  const duplicateExplanation =
    dupStatus === 'MATCH'
      ? 'Matching receipt already exists in your records.'
      : dupStatus === 'POTENTIAL_MATCH'
      ? 'Visually similar receipt found; confirm before approving.'
      : dupStatus === 'PASS' || dupStatus === 'CLEAR'
      ? 'No matching prior submissions detected.'
      : 'Duplicate comparison did not run.';

  const requiredMissing = verification.required_fields?.missing_fields || [];
  const requiredExplanation =
    verification.required_fields?.status === 'PASS'
      ? 'Merchant, date, and total were found.'
      : requiredMissing.length > 0
      ? `Missing fields: ${requiredMissing.join(', ').replace(/_/g, ' ')}.`
      : 'Required field check was not completed.';

  const imageExplanation =
    tampering.status === 'CLEAR'
      ? 'No localized visual anomalies flagged.'
      : tampering.status === 'REVIEW_REQUIRED'
      ? 'One or more regions were flagged for closer review.'
      : 'Image integrity check was not available.';

  const arithmeticExpected = verification.arithmetic?.expected_total;
  const arithmeticActual = verification.arithmetic?.actual_total;
  const arithmeticBaseMsg =
    verification.arithmetic?.message ||
    (verification.arithmetic?.status === 'PASS'
      ? 'Line items and tax match printed total.'
      : 'Arithmetic check was not completed.');
  const arithmeticExplanation =
    arithmeticExpected !== null &&
    arithmeticExpected !== undefined &&
    arithmeticActual !== null &&
    arithmeticActual !== undefined
      ? `${arithmeticBaseMsg} Expected ${formatMoney(
          arithmeticExpected,
          verification.arithmetic?.currency ?? activeCurrency,
          {
            includeCode: Boolean(verification.arithmetic?.currency ?? activeCurrency),
            printedSymbol: currencySymbol,
          }
        )}, printed ${formatMoney(
          arithmeticActual,
          verification.arithmetic?.currency ?? activeCurrency,
          {
            includeCode: Boolean(verification.arithmetic?.currency ?? activeCurrency),
            printedSymbol: currencySymbol,
          }
        )}.`
      : arithmeticBaseMsg;

  const checks = [
    {
      label: 'Totals add up',
      badge: getCheckStatusBadge(verification.arithmetic?.status),
      explanation: arithmeticExplanation,
    },
    {
      label: 'Duplicate check',
      badge: getCheckStatusBadge(dupStatus),
      explanation: duplicateExplanation,
    },
    {
      label: 'Required details',
      badge: getCheckStatusBadge(verification.required_fields?.status),
      explanation: requiredExplanation,
    },
    {
      label: 'Image check',
      badge: getCheckStatusBadge(tampering.status),
      explanation: imageExplanation,
    },
  ];

  const tamperingBadge = getCheckStatusBadge(tampering.status);
  const integritySignals = normalizeIntegritySignals(tampering);
  const lowConfidenceFields = getLowConfidenceFields(receipt);
  const checklistAllPassed =
    checks.every((c) => c.badge.tone === 'green') &&
    duplicate.exact_file?.status !== 'MATCH' &&
    duplicate.transaction?.status !== 'MATCH';
  const flagSignals = Array.isArray(risk.reasons)
    ? risk.reasons.map((r) =>
        getFlagReasonDisplay(r, { tamperingStatus: tampering.status, breakdown: risk.breakdown })
      )
    : [];

  const titleText =
    merchantInfo.status === 'MISSING' || !merchantInfo.value
      ? 'Receipt details'
      : merchantInfo.value;

  const subtitleNode = (
    <div className="flex items-center gap-3 flex-wrap">
      <span>Date: {formatReceiptDate(dateInfo.value) || 'Not found'}</span>
      <span aria-hidden="true">·</span>
      <button
        type="button"
        onClick={handleCopyId}
        aria-label="Copy receipt ID"
        className="inline-flex items-center gap-1.5 rounded-full border border-line bg-card px-3 py-0.5 text-[12px] font-mono font-semibold text-ink hover:bg-soft transition-colors duration-150"
      >
        <span>ID: {data.receipt_id}</span>
        {copiedId ? (
          <Check className="h-3.5 w-3.5 text-[var(--dot-green)]" aria-hidden="true" />
        ) : (
          <Copy className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
        )}
      </button>
      {merchantInfo.status === 'LOW_CONFIDENCE' && (
        <StatusPill label="Low confidence" tone="amber" showDot />
      )}
    </div>
  );

  const headerActions = (
    <div className="flex items-center gap-2.5 flex-wrap">
      {isReviewed ? (
        <button
          type="button"
          disabled={submittingReview}
          onClick={() => handleReviewDecision('pending')}
          className="rs-btn-secondary shrink-0"
        >
          {submittingReview ? (
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          ) : (
            <RotateCcw className="h-4 w-4" aria-hidden="true" />
          )}
          Undo review
        </button>
      ) : (
        <button
          type="button"
          disabled={submittingReview}
          onClick={() => setReviewModalOpen(true)}
          className="rs-btn-primary shrink-0"
        >
          <ClipboardCheck className="h-4 w-4" aria-hidden="true" />
          Mark as reviewed
        </button>
      )}
      <button
        type="button"
        disabled={downloading}
        onClick={handleDownloadReport}
        className="rs-btn-secondary shrink-0"
      >
        <Download className="h-4 w-4" aria-hidden="true" />
        {downloading ? 'Preparing report...' : 'Download report'}
      </button>
    </div>
  );

  return (
    <AppShell
      title={titleText}
      subtitle={subtitleNode}
      backTo="/receipts"
      backLabel="← Back to receipts"
      headerActions={headerActions}
    >
      <div className="space-y-6">
        {reportError && (
          <ErrorBanner
            title="Report download failed"
            message="We could not generate the audit report right now. Please try again."
            onRetry={handleDownloadReport}
          />
        )}

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left column: Original receipt image/PDF + Items table */}
          <div className="lg:col-span-6 space-y-6 min-w-0">
            <ReceiptPreview
              receiptId={data.receipt_id}
              pages={data.ocr?.pages}
              suspiciousRegions={tampering.suspicious_regions}
            />

            <section className="rs-card p-6 sm:p-7" aria-labelledby="items-heading">
              <h2 id="items-heading" className="text-[16px] font-bold text-ink">
                Items
              </h2>

              {items.length === 0 ? (
                <p className="mt-3 text-[14px] text-muted">
                  No line items extracted from this receipt.
                </p>
              ) : (
                <div
                  className="mt-4 overflow-x-auto"
                  tabIndex={0}
                  role="region"
                  aria-label="Receipt line items"
                >
                  <table className="w-full min-w-[420px] border-collapse text-left">
                    <thead>
                      <tr className="border-b border-line text-[12px] font-semibold uppercase tracking-wide text-muted">
                        <th className="pb-2.5 pr-4">Item</th>
                        <th className="pb-2.5 px-3 text-right">Qty</th>
                        <th className="pb-2.5 px-3 text-right">Unit price</th>
                        <th className="pb-2.5 pl-3 text-right">Line total</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line text-[14px]">
                      {items.map((item, idx) => {
                        const itemCurrency =
                          normalizeCurrencyCode(item.currency) || activeCurrency;
                        return (
                          <tr key={`${item.name}-${idx}`}>
                            <td className="py-3 pr-4 font-medium text-ink">
                              {item.name || 'Not found'}
                            </td>
                            <td className="py-3 px-3 text-right text-muted">
                              {item.quantity ?? '—'}
                            </td>
                            <td className="py-3 px-3 text-right text-muted">
                              {formatMoney(item.unit_price, itemCurrency, {
                                printedSymbol: currencySymbol,
                              }) ?? '—'}
                            </td>
                            <td className="py-3 pl-3 text-right font-semibold text-ink">
                              {formatMoney(item.line_total, itemCurrency, {
                                printedSymbol: currencySymbol,
                              }) ?? '—'}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </div>

          {/* Right column: Risk summary, Checklist, Duplicate checks, Image review, Details */}
          <div className="lg:col-span-6 space-y-5 min-w-0">
            <div>
              <section className="rs-card p-6 sm:p-7" aria-label="Risk summary">
                <div className="flex items-start justify-between gap-4 flex-wrap pb-4 border-b border-line">
                  <div className="min-w-0">
                    <p className="text-[12px] font-mono uppercase tracking-wider text-muted">
                      Extracted total
                    </p>
                    <p className="mt-1 text-[24px] font-extrabold tracking-[-0.02em] text-ink">
                      {totalInfo.value !== null && totalInfo.value !== undefined
                        ? formatMoney(totalInfo.value, activeCurrency, {
                            includeCode: Boolean(activeCurrency),
                            printedSymbol: currencySymbol,
                            showUnknownNote: !activeCurrency && !currencySymbol,
                          })
                        : 'Not found'}
                    </p>
                    {currencyNeedsReview && (
                      <div className="mt-2.5 space-y-2.5">
                        <div className="flex items-center gap-2 flex-wrap">
                          <StatusPill label="Currency unconfirmed" tone="amber" showIcon />
                        </div>

                        {!changingCurrency ? (
                          <div className="flex items-center gap-2 flex-wrap text-[13px]">
                            <span className="text-ink font-medium">
                              {currencySymbol
                                ? `Detected symbol ${currencySymbol}. Is this ${likelyCurrency}?`
                                : `No currency symbol detected. Is this ${likelyCurrency}?`}
                            </span>
                            <button
                              type="button"
                              disabled={confirmingCurrency}
                              onClick={() => handleConfirmCurrency(likelyCurrency)}
                              className="rs-btn-primary !py-1 !px-3 !text-[12px] !rounded-[10px]"
                            >
                              {confirmingCurrency && (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                              )}
                              Yes, {likelyCurrency}
                            </button>
                            <button
                              type="button"
                              disabled={confirmingCurrency}
                              onClick={() => {
                                setSelectedCurrencyInput(likelyCurrency);
                                setChangingCurrency(true);
                              }}
                              className="text-[12px] font-semibold text-primary dark:text-active-nav-text hover:underline px-1"
                            >
                              Change
                            </button>
                          </div>
                        ) : (
                          <div className="flex items-center gap-2 flex-wrap">
                            <label htmlFor="confirm-currency-select" className="sr-only">
                              Choose currency code
                            </label>
                            <select
                              id="confirm-currency-select"
                              value={selectedCurrencyInput}
                              disabled={confirmingCurrency}
                              onChange={(e) => setSelectedCurrencyInput(e.target.value)}
                              className="rs-input !w-auto !py-1 !px-2.5 !text-[12px] !rounded-[10px]"
                            >
                              <option value="INR">INR (₹)</option>
                              <option value="USD">USD ($)</option>
                              <option value="EUR">EUR (€)</option>
                              <option value="GBP">GBP (£)</option>
                              <option value="AED">AED</option>
                              <option value="CAD">CAD (CA$)</option>
                              <option value="AUD">AUD (A$)</option>
                              <option value="SGD">SGD (S$)</option>
                              <option value="JPY">JPY (¥)</option>
                              <option value="CNY">CNY (¥)</option>
                            </select>
                            <button
                              type="button"
                              disabled={confirmingCurrency || !selectedCurrencyInput}
                              onClick={() => handleConfirmCurrency(selectedCurrencyInput)}
                              className="rs-btn-primary !py-1 !px-3 !text-[12px] !rounded-[10px]"
                            >
                              {confirmingCurrency && (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                              )}
                              Confirm
                            </button>
                            <button
                              type="button"
                              disabled={confirmingCurrency}
                              onClick={() => setChangingCurrency(false)}
                              className="text-[12px] font-medium text-muted hover:text-ink px-1"
                            >
                              Cancel
                            </button>
                          </div>
                        )}

                        {currencyServerNotice && (
                          <p className="text-[12px] text-[var(--warning-text)] bg-[var(--warning-bg)]/60 rounded-[10px] px-2.5 py-1.5">
                            {currencyServerNotice}
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                  <div className="flex items-center gap-2.5 flex-wrap">
                    <RiskScoreRing score={risk.score} level={risk.level} />
                    <StatusPill label={riskBadge.label} tone={riskBadge.tone} showDot />
                    {reviewBadge && (
                      <StatusPill label={reviewBadge.label} tone={reviewBadge.tone} showIcon />
                    )}
                  </div>
                </div>

                {isReviewed && (
                  <div className="mt-4 rounded-[12px] border border-line bg-soft/60 px-3.5 py-2.5 text-[13px] text-ink">
                    <span className="font-semibold">
                      Reviewed by {reviewerName || 'reviewer'}
                      {data.reviewed_at ? ` on ${formatReceiptDate(data.reviewed_at)}` : ''}
                    </span>
                    {data.review_note && (
                      <p className="mt-0.5 text-muted">{data.review_note}</p>
                    )}
                  </div>
                )}

                {/* Why flagged breakdown */}
                <div className="mt-4 space-y-3">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <p className="text-[12px] font-semibold uppercase tracking-wide text-muted">
                      Why flagged
                    </p>
                    {checklistAllPassed ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-[var(--success-bg)] text-[var(--success-text)] px-2.5 py-0.5 text-[11px] font-semibold">
                        <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                        Checklist: all passed
                      </span>
                    ) : (
                      <span className="text-[12px] font-medium text-muted">
                        See checklist items below
                      </span>
                    )}
                  </div>

                  {flagSignals.length > 0 && (
                    <div className="space-y-1.5">
                      <p className="text-[12px] font-medium text-muted">Flag signals</p>
                      <ul className="space-y-2 text-[14px] leading-[21px] text-ink">
                        {flagSignals.map((sig, idx) => (
                          <li key={idx} className="space-y-1">
                            <div className="flex items-start gap-2">
                              <span
                                className="mt-2 h-1.5 w-1.5 rounded-full bg-[var(--dot-amber)] shrink-0"
                                aria-hidden="true"
                              />
                              <span className="flex-1 min-w-0">
                                {sig.text}
                                {sig.points !== null && (
                                  <span className="ml-2 inline-flex rounded-full bg-soft px-2 py-0.5 text-[11px] font-semibold text-muted">
                                    +{sig.points}
                                  </span>
                                )}
                              </span>
                              <button
                                type="button"
                                title={sig.tooltip}
                                aria-label={sig.tooltip}
                                aria-expanded={activeTooltipIdx === idx}
                                onClick={() =>
                                  setActiveTooltipIdx((prev) => (prev === idx ? null : idx))
                                }
                                className="mt-0.5 text-muted hover:text-ink rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary shrink-0"
                              >
                                <HelpCircle className="h-4 w-4" aria-hidden="true" />
                              </button>
                            </div>
                            {activeTooltipIdx === idx && (
                              <p className="ml-3.5 text-[12px] text-muted bg-soft rounded-[10px] px-3 py-1.5">
                                {sig.tooltip}
                              </p>
                            )}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {lowConfidenceFields.length > 0 && (
                    <div className="pt-1 flex items-center gap-2 flex-wrap text-[12px]">
                      <span className="text-muted font-medium">Low OCR confidence fields:</span>
                      {lowConfidenceFields.map((f) => (
                        <span
                          key={f.field}
                          className="rounded-full bg-[var(--warning-bg)] text-[var(--warning-text)] px-2.5 py-0.5 font-semibold"
                        >
                          {f.label}
                          {f.score !== null ? ` (${Math.round(f.score * 100)}%)` : ''}
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                {data.recommendation && (
                  <p className="mt-3 text-[14px] leading-[20px] text-muted">
                    {data.recommendation}
                  </p>
                )}
              </section>
              <p className="mt-2 px-1 text-[13px] text-muted">
                Automated review. A person should confirm flagged receipts before any payout.
                {isReviewed && (
                  <span className="font-medium text-ink">
                    {' '}
                    · Reviewed by {reviewerName || 'reviewer'}
                    {data.reviewed_at ? ` on ${formatReceiptDate(data.reviewed_at)}` : ''}.
                  </span>
                )}
              </p>
            </div>

            {/* Verification checklist */}
            <section className="rs-card p-6 sm:p-7" aria-labelledby="checks-heading">
              <h2 id="checks-heading" className="text-[16px] font-bold text-ink">
                Verification checklist
              </h2>
              <div className="mt-3 divide-y divide-line">
                {checks.map((item) => {
                  const dotClass = DOT_COLORS[item.badge.tone] || DOT_COLORS.neutral;
                  return (
                    <div
                      key={item.label}
                      className="py-3.5 flex items-start justify-between gap-3"
                    >
                      <div className="flex items-start gap-3 min-w-0">
                        <span
                          className={`mt-1.5 h-2.5 w-2.5 rounded-full shrink-0 ${dotClass}`}
                          aria-hidden="true"
                        />
                        <div className="min-w-0">
                          <p className="text-[14px] font-semibold text-ink">{item.label}</p>
                          <p className="mt-0.5 text-[13px] text-muted">{item.explanation}</p>
                        </div>
                      </div>
                      <StatusPill label={item.badge.label} tone={item.badge.tone} />
                    </div>
                  );
                })}
              </div>
            </section>

            {/* Duplicate checks breakdown */}
            <section className="rs-card p-6 sm:p-7" aria-labelledby="duplicates-heading">
              <h2 id="duplicates-heading" className="text-[16px] font-bold text-ink">
                Duplicate checks
              </h2>
              <div className="mt-3 divide-y divide-line">
                <DuplicateRow label="Exact file" entry={duplicate.exact_file} />
                <DuplicateRow label="Visually similar" entry={duplicate.visual_similarity} />
                <DuplicateRow label="Same transaction" entry={duplicate.transaction} />
              </div>
            </section>

            {/* Image review card */}
            <section className="rs-card p-6 sm:p-7" aria-labelledby="tampering-heading">
              <div className="flex items-center justify-between gap-3">
                <h2 id="tampering-heading" className="text-[16px] font-bold text-ink">
                  Image integrity
                </h2>
                <StatusPill label={tamperingBadge.label} tone={tamperingBadge.tone} showDot />
              </div>

              {integritySignals.length > 0 ? (
                <ul className="mt-4 space-y-2.5">
                  {integritySignals.map((sig) => (
                    <li
                      key={sig.key}
                      className="rounded-[12px] border border-line bg-soft px-3.5 py-3 space-y-1"
                    >
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <span className="text-[14px] font-semibold text-ink">{sig.label}</span>
                        <div className="flex items-center gap-2">
                          {sig.score !== null && (
                            <span className="text-[12px] font-mono text-muted">
                              Score: {sig.score}
                            </span>
                          )}
                          <StatusPill label={sig.statusLabel} tone={sig.statusTone} showIcon />
                        </div>
                      </div>
                      <p className="text-[13px] text-muted">{sig.detail}</p>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-3 text-[14px] text-muted">
                  Detailed integrity signals are not available for this receipt.
                </p>
              )}
            </section>

            {/* Extracted details card */}
            <section className="rs-card p-6 sm:p-7" aria-labelledby="details-heading">
              <h2 id="details-heading" className="text-[16px] font-bold text-ink">
                Extracted information
              </h2>
              <dl className="mt-3 divide-y divide-line">
                <div className="py-3 flex items-center justify-between gap-4">
                  <dt className="text-[14px] text-muted">Merchant</dt>
                  <dd className="text-right">
                    <DetailValue field={receipt.merchant} />
                  </dd>
                </div>
                <div className="py-3 flex items-center justify-between gap-4">
                  <dt className="text-[14px] text-muted">Invoice no.</dt>
                  <dd className="text-right">
                    <DetailValue field={receipt.invoice_number} />
                  </dd>
                </div>
                <div className="py-3 flex items-center justify-between gap-4">
                  <dt className="text-[14px] text-muted">Date</dt>
                  <dd className="text-right">
                    <DetailValue field={receipt.date} formatter={formatReceiptDate} />
                  </dd>
                </div>
                <div className="py-3 flex items-center justify-between gap-4">
                  <dt className="text-[14px] text-muted">Currency</dt>
                  <dd className="text-right flex items-center gap-2 justify-end flex-wrap">
                    {activeCurrency ? (
                      <span className="text-[14px] font-semibold text-ink">
                        {activeCurrency}
                        {currencySymbol && currencySymbol !== activeCurrency
                          ? ` (${currencySymbol})`
                          : ''}
                      </span>
                    ) : (
                      <StatusPill
                        label={currencySymbol ? `Currency unconfirmed (${currencySymbol})` : 'Currency unconfirmed'}
                        tone="amber"
                        showIcon
                      />
                    )}
                  </dd>
                </div>
                <div className="py-3 flex items-center justify-between gap-4">
                  <dt className="text-[14px] text-muted">Subtotal</dt>
                  <dd className="text-right">
                    <DetailValue field={receipt.subtotal} formatter={formatReceiptAmount} />
                  </dd>
                </div>
                {receipt.discount !== null && receipt.discount !== undefined && (
                  <div className="py-3 flex items-center justify-between gap-4">
                    <dt className="text-[14px] text-muted">Discount</dt>
                    <dd className="text-right">
                      <span className="text-[14px] font-semibold text-ink">
                        -{formatReceiptAmount(Math.abs(Number(receipt.discount)))}
                      </span>
                    </dd>
                  </div>
                )}
                <div className="py-3 flex items-center justify-between gap-4">
                  <dt className="text-[14px] text-muted">Tax</dt>
                  <dd className="text-right">
                    <DetailValue field={receipt.tax} formatter={formatReceiptAmount} />
                    {Array.isArray(receipt.tax_breakdown) && receipt.tax_breakdown.length > 0 && (
                      <div className="mt-1 space-y-0.5 text-[12px] text-muted">
                        {receipt.tax_breakdown.map((tb, idx) => (
                          <div key={`${tb.label}-${idx}`}>
                            {tb.label}
                            {tb.rate ? ` (${tb.rate})` : ''}:{' '}
                            {tb.amount != null ? formatReceiptAmount(tb.amount) : '—'}
                          </div>
                        ))}
                      </div>
                    )}
                  </dd>
                </div>
                {receipt.round_off !== null && receipt.round_off !== undefined && receipt.round_off !== 0 && (
                  <div className="py-3 flex items-center justify-between gap-4">
                    <dt className="text-[14px] text-muted">Round-off</dt>
                    <dd className="text-right">
                      <span className="text-[14px] font-semibold text-ink">
                        {Number(receipt.round_off) > 0 ? '+' : ''}
                        {formatReceiptAmount(receipt.round_off)}
                      </span>
                    </dd>
                  </div>
                )}
                <div className="py-3 flex items-center justify-between gap-4">
                  <dt className="text-[14px] text-muted">Total</dt>
                  <dd className="text-right">
                    <DetailValue
                      field={receipt.total}
                      formatter={(v) =>
                        formatMoney(v, activeCurrency, {
                          includeCode: Boolean(activeCurrency),
                          printedSymbol: currencySymbol,
                          showUnknownNote: !activeCurrency && !currencySymbol,
                        })
                      }
                    />
                  </dd>
                </div>
              </dl>
            </section>
          </div>
        </div>
      </div>

      <ReviewModal
        open={reviewModalOpen}
        merchantLabel={titleText}
        submitting={submittingReview}
        onClose={() => setReviewModalOpen(false)}
        onSubmit={handleReviewDecision}
      />
    </AppShell>
  );
}
