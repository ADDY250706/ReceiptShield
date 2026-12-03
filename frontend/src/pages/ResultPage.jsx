import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Check, Copy, Download } from 'lucide-react';
import AppShell from '../components/AppShell';
import StatusPill from '../components/StatusPill';
import RiskScoreRing from '../components/RiskScoreRing';
import ReceiptPreview from '../components/ReceiptPreview';
import ErrorBanner from '../components/ErrorBanner';
import { downloadAuditReport, getReceipt } from '../services/api';
import { formatCurrency, formatReceiptDate, getFieldInfo } from '../utils/formatters';
import {
  DOT_COLORS,
  getCheckStatusBadge,
  getOverallDuplicateStatus,
  getRiskLevelBadge,
} from '../utils/statusMappings';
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
  const { showToast } = useToast();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [reportError, setReportError] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [copiedId, setCopiedId] = useState(false);

  const loadReceipt = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    setReportError(false);
    try {
      const res = await getReceipt(id);
      setData(res);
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
  const items = Array.isArray(receipt.items) ? receipt.items : [];
  const verification = data.verification || {};
  const duplicate = verification.duplicate || {};
  const tampering = data.tampering_analysis || {};
  const risk = data.risk || {};
  const riskBadge = getRiskLevelBadge(risk.level);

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

  const checks = [
    {
      label: 'Totals add up',
      badge: getCheckStatusBadge(verification.arithmetic?.status),
      explanation:
        verification.arithmetic?.message ||
        (verification.arithmetic?.status === 'PASS'
          ? 'Line items and tax match printed total.'
          : 'Arithmetic check was not completed.'),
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
  const indicators = Array.isArray(tampering.indicators) ? tampering.indicators : [];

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
    <button
      type="button"
      disabled={downloading}
      onClick={handleDownloadReport}
      className="rs-btn-secondary shrink-0"
    >
      <Download className="h-4 w-4" aria-hidden="true" />
      {downloading ? 'Preparing report...' : 'Download report'}
    </button>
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
                      {items.map((item, idx) => (
                        <tr key={`${item.name}-${idx}`}>
                          <td className="py-3 pr-4 font-medium text-ink">
                            {item.name || 'Not found'}
                          </td>
                          <td className="py-3 px-3 text-right text-muted">
                            {item.quantity ?? '—'}
                          </td>
                          <td className="py-3 px-3 text-right text-muted">
                            {formatCurrency(item.unit_price) ?? '—'}
                          </td>
                          <td className="py-3 pl-3 text-right font-semibold text-ink">
                            {formatCurrency(item.line_total) ?? '—'}
                          </td>
                        </tr>
                      ))}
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
                  <div>
                    <p className="text-[12px] font-mono uppercase tracking-wider text-muted">
                      Extracted total
                    </p>
                    <p className="mt-1 text-[24px] font-extrabold tracking-[-0.02em] text-ink">
                      {totalInfo.value !== null && totalInfo.value !== undefined
                        ? formatCurrency(totalInfo.value)
                        : 'Not found'}
                    </p>
                  </div>
                  <div className="flex items-center gap-3">
                    <RiskScoreRing score={risk.score} level={risk.level} />
                    <StatusPill label={riskBadge.label} tone={riskBadge.tone} showDot />
                  </div>
                </div>

                {Array.isArray(risk.reasons) && risk.reasons.length > 0 && (
                  <ul className="mt-4 space-y-1.5 text-[14px] leading-[21px] text-ink">
                    {risk.reasons.map((reason, idx) => (
                      <li key={idx}>{reason}</li>
                    ))}
                  </ul>
                )}

                {data.recommendation && (
                  <p className="mt-2.5 text-[14px] leading-[20px] text-muted">
                    {data.recommendation}
                  </p>
                )}
              </section>
              <p className="mt-2 px-1 text-[13px] text-muted">
                Automated review. A person should confirm flagged receipts before any payout.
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

              {indicators.length > 0 ? (
                <ul className="mt-4 space-y-2.5">
                  {indicators.map((indicator, idx) => (
                    <li
                      key={idx}
                      className="rounded-[12px] border border-line bg-soft px-3.5 py-2.5 flex items-center justify-between gap-3 flex-wrap"
                    >
                      <span className="text-[14px] text-ink">{indicator.description}</span>
                      {indicator.confidence !== null && indicator.confidence !== undefined && (
                        <span className="text-[12px] font-semibold text-muted whitespace-nowrap">
                          Score: {indicator.confidence}
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-3 text-[14px] text-muted">
                  {tampering.status === 'CLEAR'
                    ? 'No visual anomalies flagged.'
                    : 'Image integrity check was not available for this receipt.'}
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
                  <dt className="text-[14px] text-muted">Subtotal</dt>
                  <dd className="text-right">
                    <DetailValue field={receipt.subtotal} formatter={formatCurrency} />
                  </dd>
                </div>
                <div className="py-3 flex items-center justify-between gap-4">
                  <dt className="text-[14px] text-muted">Tax</dt>
                  <dd className="text-right">
                    <DetailValue field={receipt.tax} formatter={formatCurrency} />
                  </dd>
                </div>
                <div className="py-3 flex items-center justify-between gap-4">
                  <dt className="text-[14px] text-muted">Total</dt>
                  <dd className="text-right">
                    <DetailValue field={receipt.total} formatter={formatCurrency} />
                  </dd>
                </div>
              </dl>
            </section>
          </div>
        </div>
      </div>
    </AppShell>
  );
}
