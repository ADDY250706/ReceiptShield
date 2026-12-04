import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileCheck2,
  Loader2,
  ShieldAlert,
} from 'lucide-react';
import AppShell from '../components/AppShell';
import StatusPill from '../components/StatusPill';
import ErrorBanner from '../components/ErrorBanner';
import DashboardCharts from '../components/DashboardCharts';
import { downloadAuditReport, getDashboardStats, getReceipts } from '../services/api';
import {
  formatMoney,
  formatReceiptDate,
  getFieldInfo,
  groupTotalsByCurrency,
} from '../utils/formatters';
import { getRiskLevelBadge, getStatusLabel } from '../utils/statusMappings';
import { useToast } from '../context/ToastContext';

export default function ReportsPage() {
  const { showToast } = useToast();
  const [stats, setStats] = useState(null);
  const [receipts, setReceipts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [statsError, setStatsError] = useState(null);
  const [receiptsError, setReceiptsError] = useState(null);
  const [downloadingId, setDownloadingId] = useState(null);

  const loadReportsData = useCallback(async () => {
    setLoading(true);
    setStatsError(null);
    setReceiptsError(null);

    const [statsResult, receiptsResult] = await Promise.allSettled([
      getDashboardStats(),
      getReceipts(),
    ]);

    if (statsResult.status === 'fulfilled') {
      setStats(statsResult.value);
    } else {
      const err = statsResult.reason;
      console.error('Failed to load report statistics:', err);
      setStats(null);
      setStatsError({
        title: 'Statistics unavailable',
        message:
          err?.status === 404
            ? 'The verification statistics endpoint (/api/dashboard/stats) is not available on the server.'
            : 'We could not reach the statistics endpoint (/api/dashboard/stats) right now. Please try again.',
      });
    }

    if (receiptsResult.status === 'fulfilled') {
      setReceipts(Array.isArray(receiptsResult.value) ? receiptsResult.value : []);
    } else {
      const err = receiptsResult.reason;
      console.error('Failed to load receipts for reports:', err);
      setReceipts([]);
      setReceiptsError({
        title: 'Receipt list unavailable',
        message:
          err?.status === 404
            ? 'The receipt history endpoint (/api/receipts) is not available on the server.'
            : 'We could not load receipts for audit report downloads right now.',
      });
    }

    setLoading(false);
  }, []);

  useEffect(() => {
    loadReportsData();
  }, [loadReportsData]);

  async function handleDownloadReport(receiptId) {
    if (!receiptId || downloadingId) return;
    setDownloadingId(receiptId);
    try {
      await downloadAuditReport(receiptId);
      showToast('Audit report downloaded.');
    } catch (err) {
      console.error('Failed to download report:', err);
      showToast(
        'Could not generate the audit report. Confirm that the report endpoint is available.',
        'error'
      );
    } finally {
      setDownloadingId(null);
    }
  }

  const statCards = [
    {
      label: 'Total receipts checked',
      value: stats?.checked ?? 0,
      icon: FileCheck2,
      tileClass: 'bg-active-nav-bg text-active-nav-text',
    },
    {
      label: getStatusLabel('LOW_RISK'),
      value: stats?.low_risk ?? 0,
      icon: CheckCircle2,
      tileClass: 'bg-[var(--success-bg)] text-[var(--success-text)]',
    },
    {
      label: getStatusLabel('REVIEW_REQUIRED'),
      value: stats?.needs_review ?? 0,
      icon: AlertTriangle,
      tileClass: 'bg-[var(--warning-bg)] text-[var(--warning-text)]',
    },
    {
      label: getStatusLabel('HIGH_RISK'),
      value: stats?.high_risk ?? 0,
      icon: ShieldAlert,
      tileClass: 'bg-[var(--danger-bg)] text-[var(--danger-text)]',
    },
  ];

  const currencySummary = groupTotalsByCurrency(receipts);

  return (
    <AppShell
      title="Reports"
      subtitle="Verification summary statistics and downloadable receipt audit reports."
    >
      <div className="space-y-6">
        {(currencySummary.groups.length > 0 || currencySummary.hasUnknownCurrency) && (
          <div className="rs-card px-5 py-4 flex items-center justify-between gap-3 flex-wrap">
            <span className="text-[13px] font-medium text-muted">Totals by currency</span>
            <div className="flex items-center gap-2.5 flex-wrap">
              {currencySummary.groups.map((grp) => (
                <span
                  key={grp.currency}
                  className="inline-flex items-center gap-1.5 rounded-full bg-soft px-3 py-1 text-[13px] font-semibold text-ink"
                >
                  <span>{grp.formatted}</span>
                  <span className="text-[11px] font-mono text-muted">{grp.currency}</span>
                </span>
              ))}
              {currencySummary.hasUnknownCurrency && (
                <span className="inline-flex items-center rounded-full bg-[var(--warning-bg)] text-[var(--warning-text)] px-3 py-1 text-[12px] font-semibold">
                  {currencySummary.unknownCount} with unverified currency
                </span>
              )}
            </div>
          </div>
        )}

        {statsError ? (
          <ErrorBanner
            title={statsError.title}
            message={statsError.message}
            onRetry={loadReportsData}
          />
        ) : (
          <>
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4 sm:gap-5">
              {statCards.map((card) => {
                const Icon = card.icon;
                return (
                  <div key={card.label} className="rs-card p-5 sm:p-6">
                    <div className="flex items-center justify-between gap-3">
                      <p className="text-[13px] font-medium text-muted">{card.label}</p>
                      <span
                        className={`h-9 w-9 rounded-[10px] flex items-center justify-center shrink-0 ${card.tileClass}`}
                      >
                        <Icon className="h-4 w-4" aria-hidden="true" />
                      </span>
                    </div>
                    {loading ? (
                      <div className="mt-3 h-8 w-16 rounded-full bg-soft animate-pulse" />
                    ) : (
                      <p className="mt-3 text-[28px] sm:text-[32px] font-extrabold tracking-[-0.025em] text-ink">
                        {card.value}
                      </p>
                    )}
                  </div>
                );
              })}
            </div>

            {!loading && stats && <DashboardCharts stats={stats} receipts={receipts} />}
          </>
        )}

        {/* Exportable audit reports */}
        <section className="rs-card overflow-hidden" aria-labelledby="audit-reports-heading">
          <div className="px-6 py-5 border-b border-line flex items-center justify-between gap-3 flex-wrap">
            <div>
              <h2 id="audit-reports-heading" className="text-[16px] font-bold text-ink">
                PDF audit reports
              </h2>
              <p className="mt-0.5 text-[13px] text-muted">
                Download official verification PDFs generated by the backend report service.
              </p>
            </div>
            <Link to="/receipts" className="rs-btn-secondary !py-2 !px-3.5 text-[13px]">
              View all receipts
            </Link>
          </div>

          {loading ? (
            <div className="p-6 space-y-3" aria-label="Loading receipt reports">
              {[1, 2, 3].map((row) => (
                <div key={row} className="h-12 rounded-[12px] bg-soft animate-pulse" />
              ))}
            </div>
          ) : receiptsError ? (
            <div className="p-6">
              <ErrorBanner
                title={receiptsError.title}
                message={receiptsError.message}
                onRetry={loadReportsData}
              />
            </div>
          ) : receipts.length === 0 ? (
            <div className="p-10 text-center">
              <p className="text-[16px] font-bold text-ink">No reports available yet</p>
              <p className="mt-1 text-[14px] text-muted">
                Upload and check a receipt first to generate its PDF audit report.
              </p>
              <div className="mt-5">
                <Link to="/upload" className="rs-btn-primary">
                  Upload receipt
                </Link>
              </div>
            </div>
          ) : (
            <div
              className="overflow-x-auto"
              tabIndex={0}
              role="region"
              aria-label="Downloadable audit reports"
            >
              <table className="w-full min-w-[560px] border-collapse text-left">
                <thead>
                  <tr className="border-b border-line text-[12px] font-semibold uppercase tracking-[0.04em] text-muted">
                    <th className="px-6 py-3.5">Merchant</th>
                    <th className="px-6 py-3.5">Date</th>
                    <th className="px-6 py-3.5">Amount</th>
                    <th className="px-6 py-3.5">Status</th>
                    <th className="px-6 py-3.5 text-right">Report</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line text-[14px]">
                  {receipts.map((row) => {
                    const merchant =
                      row.merchant ?? getFieldInfo(row.receipt?.merchant).value ?? '';
                    const date = row.date ?? getFieldInfo(row.receipt?.date).value ?? '';
                    const total = row.total ?? getFieldInfo(row.receipt?.total).value ?? null;
                    const rowCurrency =
                      row.currency ?? getFieldInfo(row.receipt?.currency).value ?? null;
                    const printedSymbol =
                      row.currency_symbol ?? row.receipt?.currency_symbol ?? null;
                    const effectiveLevel =
                      row.review_status === 'approved'
                        ? 'LOW_RISK'
                        : row.review_status === 'rejected'
                        ? 'HIGH_RISK'
                        : row.risk?.level;
                    const badge = getRiskLevelBadge(effectiveLevel);
                    const isDownloading = downloadingId === row.receipt_id;

                    return (
                      <tr key={row.receipt_id} className="hover:bg-soft/40 transition-colors">
                        <td className="px-6 py-4 font-semibold text-ink whitespace-nowrap">
                          <Link
                            to={`/receipts/${row.receipt_id}`}
                            className="hover:text-primary dark:hover:text-active-nav-text"
                          >
                            {merchant || 'Not found'}
                          </Link>
                        </td>
                        <td className="px-6 py-4 text-muted whitespace-nowrap">
                          {formatReceiptDate(date) || 'Not found'}
                        </td>
                        <td className="px-6 py-4 text-ink font-medium whitespace-nowrap">
                          {formatMoney(total, rowCurrency, {
                            includeCode: Boolean(rowCurrency),
                            printedSymbol,
                          }) || 'Not found'}
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap">
                          <StatusPill label={badge.label} tone={badge.tone} showIcon />
                        </td>
                        <td className="px-6 py-4 text-right whitespace-nowrap">
                          <button
                            type="button"
                            disabled={Boolean(downloadingId)}
                            onClick={() => handleDownloadReport(row.receipt_id)}
                            className="rs-btn-secondary !py-1.5 !px-3.5 text-[13px]"
                          >
                            {isDownloading ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                            ) : (
                              <Download className="h-3.5 w-3.5" aria-hidden="true" />
                            )}
                            Download PDF
                          </button>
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
    </AppShell>
  );
}
