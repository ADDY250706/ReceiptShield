import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, Check, Copy, Download, Plus } from 'lucide-react';
import AppNavbar from '../components/AppNavbar';
import StatusPill from '../components/StatusPill';
import RiskScoreRing from '../components/RiskScoreRing';
import ReceiptPreview from '../components/ReceiptPreview';
import ErrorBanner from '../components/ErrorBanner';
import { downloadAuditReport, getReceipt } from '../services/api';
import { formatCurrency, formatReceiptDate, getFieldInfo } from '../utils/formatters';
import {
  getCheckStatusBadge,
  getOverallDuplicateStatus,
  getRiskLevelBadge,
} from '../utils/statusMappings';
import { useToast } from '../context/ToastContext';

function DetailValue({ field, formatter }) {
  const info = getFieldInfo(field);
  if (info.status === 'MISSING' || info.value === null || info.value === undefined) {
    return (
      <span className="text-[14px] font-medium text-text-secondary">
        Not found
      </span>
    );
  }
  const display = formatter ? formatter(info.value) : String(info.value);
  return (
    <span className="inline-flex items-center gap-2 flex-wrap justify-end">
      <span className="text-[14px] font-semibold text-text-primary">{display}</span>
      {info.status === 'LOW_CONFIDENCE' && (
        <StatusPill label="Low confidence" tone="amber" />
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
        <p className="text-[14px] font-medium text-text-primary">{label}</p>
        {matchedId && (
          <p className="mt-0.5 text-[13px] text-text-secondary">
            Matched receipt:{' '}
            <Link
              to={`/receipts/${matchedId}`}
              className="font-semibold text-accent-hover dark:text-accent hover:underline"
            >
              {matchedId}
            </Link>
          </p>
        )}
      </div>
      <StatusPill label={badge.label} tone={badge.tone} />
    </div>
  );
}

export default function ResultPage() {
  const { id } = useParams();
  const { showToast } = useToast();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [reportError, setReportError] = useState(null);
  const [downloading, setDownloading] = useState(false);
  const [copiedId, setCopiedId] = useState(false);

  const loadReceipt = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    setReportError(null);
    try {
      const res = await getReceipt(id);
      setData(res);
    } catch (err) {
      setLoadError({
        code: err?.code || 'ERROR',
        message: err?.message || 'Service unavailable. Could not load receipt details.',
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
    setReportError(null);
    try {
      await downloadAuditReport(data.receipt_id);
      showToast('Audit report downloaded.');
    } catch (err) {
      const msg =
        err?.message || 'Could not generate the audit report right now. Please try again.';
      setReportError(msg);
      showToast(msg, 'error');
    } finally {
      setDownloading(false);
    }
  }

  if (loading) {
    return (
      <div className="min-h-screen flex flex-col bg-background">
        <AppNavbar />
        <main className="flex-1 max-w-[1200px] w-full mx-auto px-5 sm:px-8 py-10 space-y-6">
          <div className="h-9 w-60 rounded bg-surface-secondary animate-pulse" />
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-6 rs-card p-6 h-[520px] animate-pulse" />
            <div className="lg:col-span-6 space-y-5">
              <div className="rs-card p-6 h-36 animate-pulse" />
              <div className="rs-card p-6 h-60 animate-pulse" />
            </div>
          </div>
        </main>
      </div>
    );
  }

  if (loadError || !data) {
    const isNotFound = loadError?.code === 'NOT_FOUND';
    return (
      <div className="min-h-screen flex flex-col bg-background">
        <AppNavbar />
        <main className="flex-1 max-w-[720px] w-full mx-auto px-5 sm:px-8 py-12">
          {isNotFound ? (
            <div className="rs-card p-8 text-center">
              <h1 className="text-[22px] font-bold text-text-primary">
                Receipt not found
              </h1>
              <p className="mt-2 text-[15px] text-text-secondary">
                We could not find an analysis record for that receipt.
              </p>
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
              title={
                loadError?.code === 'SERVICE_UNAVAILABLE'
                  ? 'Service unavailable'
                  : 'Unable to open receipt'
              }
              message={loadError?.message}
              onRetry={loadReceipt}
            />
          )}
        </main>
      </div>
    );
  }

  const receipt = data.receipt || {};
  const merchantInfo = getFieldInfo(receipt.merchant);
  const dateInfo = getFieldInfo(receipt.date);
  const items = Array.isArray(receipt.items) ? receipt.items : [];
  const verification = data.verification || {};
  const duplicate = verification.duplicate || {};
  const tampering = data.tampering_analysis || {};
  const risk = data.risk || {};
  const riskBadge = getRiskLevelBadge(risk.level);

  const checks = [
    {
      label: 'Totals add up',
      badge: getCheckStatusBadge(verification.arithmetic?.status),
      detail:
        verification.arithmetic?.status === 'MISMATCH'
          ? verification.arithmetic?.message
          : null,
    },
    {
      label: 'Duplicate check',
      badge: getCheckStatusBadge(getOverallDuplicateStatus(duplicate)),
    },
    {
      label: 'Required details',
      badge: getCheckStatusBadge(verification.required_fields?.status),
    },
    {
      label: 'Date check',
      badge: getCheckStatusBadge(verification.date?.status),
    },
    {
      label: 'Image check',
      badge: getCheckStatusBadge(tampering.status),
    },
  ];

  const tamperingBadge = getCheckStatusBadge(tampering.status);
  const indicators = Array.isArray(tampering.indicators) ? tampering.indicators : [];

  return (
    <div className="min-h-screen flex flex-col bg-background text-text-primary">
      <AppNavbar />

      <main className="flex-1">
        <div className="max-w-[1200px] mx-auto px-5 sm:px-8 py-8 sm:py-10">
          <div className="mb-4">
            <Link
              to="/receipts"
              className="inline-flex items-center gap-1.5 text-[14px] font-medium text-text-secondary hover:text-text-primary transition-colors duration-150"
            >
              <ArrowLeft className="h-4 w-4" aria-hidden="true" />
              Back to receipts
            </Link>
          </div>

          {/* Header */}
          <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
            <div>
              <div className="flex items-center gap-2.5 flex-wrap">
                <h1 className="text-[26px] sm:text-[30px] font-bold tracking-[-0.02em]">
                  {merchantInfo.status === 'MISSING' || !merchantInfo.value
                    ? 'Not found'
                    : merchantInfo.value}
                </h1>
                {merchantInfo.status === 'LOW_CONFIDENCE' && (
                  <StatusPill label="Low confidence" tone="amber" />
                )}
              </div>
              <div className="mt-1.5 flex items-center gap-3 flex-wrap text-[14px] text-text-secondary">
                <span>Date: {formatReceiptDate(dateInfo.value) || 'Not found'}</span>
                <span aria-hidden="true">·</span>
                <button
                  type="button"
                  onClick={handleCopyId}
                  aria-label="Copy receipt ID"
                  className="inline-flex items-center gap-1.5 rounded-[8px] border border-border bg-surface px-2.5 py-0.5 text-[12px] font-semibold text-text-primary hover:bg-hover-background transition-colors duration-150"
                >
                  <span>ID: {data.receipt_id}</span>
                  {copiedId ? (
                    <Check
                      className="h-3.5 w-3.5 text-[var(--status-pass-accent)]"
                      aria-hidden="true"
                    />
                  ) : (
                    <Copy className="h-3.5 w-3.5 text-text-secondary" aria-hidden="true" />
                  )}
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <Link to="/upload" className="rs-btn-secondary">
                <Plus className="h-4 w-4" aria-hidden="true" />
                Analyze another
              </Link>
              <button
                type="button"
                disabled={downloading}
                onClick={handleDownloadReport}
                className="rs-btn-primary shrink-0"
              >
                <Download className="h-4 w-4" aria-hidden="true" />
                {downloading ? 'Preparing report...' : 'Download report'}
              </button>
            </div>
          </div>

          {reportError && (
            <div className="mt-5">
              <ErrorBanner
                title="Report download failed"
                message={reportError}
                onRetry={handleDownloadReport}
              />
            </div>
          )}

          {/* Two-column body */}
          <div className="mt-7 grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* Left column: Receipt preview + Items table */}
            <div className="lg:col-span-6 space-y-6 min-w-0">
              <ReceiptPreview
                receiptId={data.receipt_id}
                pages={data.ocr?.pages}
                suspiciousRegions={tampering.suspicious_regions}
              />

              {/* Items table */}
              <section className="rs-card p-6 sm:p-7" aria-labelledby="items-heading">
                <h2 id="items-heading" className="text-[16px] font-bold">
                  Items
                </h2>

                {items.length === 0 ? (
                  <p className="mt-3 text-[14px] text-text-secondary">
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
                        <tr className="border-b border-border text-[12px] font-semibold uppercase tracking-wide text-text-secondary">
                          <th className="pb-2.5 pr-4">Item</th>
                          <th className="pb-2.5 px-3 text-right">Qty</th>
                          <th className="pb-2.5 px-3 text-right">Unit price</th>
                          <th className="pb-2.5 pl-3 text-right">Line total</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border text-[14px]">
                        {items.map((item, idx) => (
                          <tr key={`${item.name}-${idx}`}>
                            <td className="py-3 pr-4 font-medium">
                              {item.name || 'Not found'}
                            </td>
                            <td className="py-3 px-3 text-right text-text-secondary">
                              {item.quantity ?? '—'}
                            </td>
                            <td className="py-3 px-3 text-right text-text-secondary">
                              {formatCurrency(item.unit_price) ?? '—'}
                            </td>
                            <td className="py-3 pl-3 text-right font-semibold">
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

            {/* Right column: Risk, Checks, Duplicate checks, Tampering, Details */}
            <div className="lg:col-span-6 space-y-5 min-w-0">
              {/* Risk summary card */}
              <div>
                <section className="rs-card p-6 sm:p-7" aria-label="Risk summary">
                  <div className="flex items-start gap-5">
                    <RiskScoreRing score={risk.score} level={risk.level} />

                    <div className="flex-1 min-w-0">
                      <StatusPill label={riskBadge.label} tone={riskBadge.tone} />

                      {Array.isArray(risk.reasons) && risk.reasons.length > 0 && (
                        <ul className="mt-2.5 space-y-1 text-[14px] leading-[21px]">
                          {risk.reasons.map((reason, idx) => (
                            <li key={idx}>{reason}</li>
                          ))}
                        </ul>
                      )}

                      {data.recommendation && (
                        <p className="mt-2 text-[14px] leading-[20px] text-text-secondary">
                          {data.recommendation}
                        </p>
                      )}
                    </div>
                  </div>
                </section>
                <p className="mt-2 px-1 text-[13px] text-text-secondary">
                  Automated review. A person should confirm flagged receipts.
                </p>
              </div>

              {/* Checks card */}
              <section className="rs-card p-6 sm:p-7" aria-labelledby="checks-heading">
                <h2 id="checks-heading" className="text-[16px] font-bold">
                  Checks
                </h2>
                <div className="mt-3 divide-y divide-border">
                  {checks.map((item) => (
                    <div
                      key={item.label}
                      className="py-3.5 flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <p className="text-[14px] font-medium">{item.label}</p>
                        {item.detail && (
                          <p className="mt-0.5 text-[13px] text-text-secondary">
                            {item.detail}
                          </p>
                        )}
                      </div>
                      <StatusPill label={item.badge.label} tone={item.badge.tone} />
                    </div>
                  ))}
                </div>
              </section>

              {/* Duplicate card (3 separate rows) */}
              <section className="rs-card p-6 sm:p-7" aria-labelledby="duplicates-heading">
                <h2 id="duplicates-heading" className="text-[16px] font-bold">
                  Duplicate checks
                </h2>
                <div className="mt-3 divide-y divide-border">
                  <DuplicateRow label="Exact file" entry={duplicate.exact_file} />
                  <DuplicateRow
                    label="Visually similar"
                    entry={duplicate.visual_similarity}
                  />
                  <DuplicateRow label="Same transaction" entry={duplicate.transaction} />
                </div>
              </section>

              {/* Tampering card */}
              <section className="rs-card p-6 sm:p-7" aria-labelledby="tampering-heading">
                <div className="flex items-center justify-between gap-3">
                  <h2 id="tampering-heading" className="text-[16px] font-bold">
                    Image review
                  </h2>
                  <StatusPill label={tamperingBadge.label} tone={tamperingBadge.tone} />
                </div>

                {indicators.length > 0 ? (
                  <ul className="mt-4 space-y-2.5">
                    {indicators.map((indicator, idx) => (
                      <li
                        key={idx}
                        className="rounded-[8px] border border-border bg-surface-secondary px-3.5 py-2.5 flex items-center justify-between gap-3 flex-wrap"
                      >
                        <span className="text-[14px]">{indicator.description}</span>
                        {indicator.confidence !== null &&
                          indicator.confidence !== undefined && (
                            <span className="text-[12px] font-semibold text-text-secondary whitespace-nowrap">
                              Score: {indicator.confidence}
                            </span>
                          )}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="mt-3 text-[14px] text-text-secondary">
                    {tampering.status === 'CLEAR'
                      ? 'No visual anomalies flagged.'
                      : 'Image check was not available for this receipt.'}
                  </p>
                )}
              </section>

              {/* Details card */}
              <section className="rs-card p-6 sm:p-7" aria-labelledby="details-heading">
                <h2 id="details-heading" className="text-[16px] font-bold">
                  Details
                </h2>
                <dl className="mt-3 divide-y divide-border">
                  <div className="py-3 flex items-center justify-between gap-4">
                    <dt className="text-[14px] text-text-secondary">Merchant</dt>
                    <dd className="text-right">
                      <DetailValue field={receipt.merchant} />
                    </dd>
                  </div>
                  <div className="py-3 flex items-center justify-between gap-4">
                    <dt className="text-[14px] text-text-secondary">Invoice no.</dt>
                    <dd className="text-right">
                      <DetailValue field={receipt.invoice_number} />
                    </dd>
                  </div>
                  <div className="py-3 flex items-center justify-between gap-4">
                    <dt className="text-[14px] text-text-secondary">Date</dt>
                    <dd className="text-right">
                      <DetailValue field={receipt.date} formatter={formatReceiptDate} />
                    </dd>
                  </div>
                  <div className="py-3 flex items-center justify-between gap-4">
                    <dt className="text-[14px] text-text-secondary">Subtotal</dt>
                    <dd className="text-right">
                      <DetailValue field={receipt.subtotal} formatter={formatCurrency} />
                    </dd>
                  </div>
                  <div className="py-3 flex items-center justify-between gap-4">
                    <dt className="text-[14px] text-text-secondary">Tax</dt>
                    <dd className="text-right">
                      <DetailValue field={receipt.tax} formatter={formatCurrency} />
                    </dd>
                  </div>
                  <div className="py-3 flex items-center justify-between gap-4">
                    <dt className="text-[14px] text-text-secondary">Total</dt>
                    <dd className="text-right">
                      <DetailValue field={receipt.total} formatter={formatCurrency} />
                    </dd>
                  </div>
                </dl>
              </section>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
