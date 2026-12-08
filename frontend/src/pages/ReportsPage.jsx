import { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  CopyCheck,
  Download,
  FileSpreadsheet,
  Loader2,
  Search,
  ShieldAlert,
} from 'lucide-react';
import AppShell from '../components/AppShell';
import StatusPill from '../components/StatusPill';
import DecisionStatusBadges from '../components/DecisionStatusBadges';
import ErrorBanner from '../components/ErrorBanner';
import DashboardCharts from '../components/DashboardCharts';
import {
  CheckedOnCell,
  ReceiptDateCell,
  ReceiptDates,
  ReviewedByLine,
} from '../components/ReceiptDates';
import {
  downloadAuditReport,
  exportAuditCsv,
  getAuditLogs,
  getDashboardStats,
  getReceipts,
} from '../services/api';
import {
  formatMoney,
  getFieldInfo,
  groupTotalsByCurrency,
} from '../utils/formatters';
import { extractReceiptDecision } from '../utils/statusMappings';
import {
  formatShortReceiptId,
  formatUploadTimestamp,
  normalizeDuplicateInfo,
} from '../utils/duplicateHelpers';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';

const AUDIT_ACTION_META = {
  UPLOADED: { label: 'Uploaded', tone: 'neutral' },
  IMPORTED: { label: 'Imported', tone: 'neutral' },
  DECISION_AUTO: { label: 'Auto-decision', tone: 'neutral' },
  APPROVED: { label: 'Approved', tone: 'green' },
  REJECTED: { label: 'Rejected', tone: 'red' },
  REOPENED: { label: 'Reopened', tone: 'amber' },
  DECISION_UNDONE: { label: 'Decision undone', tone: 'neutral' },
  CURRENCY_CONFIRMED: { label: 'Currency confirmed', tone: 'green' },
  DUPLICATE_CONFIRMED: { label: 'Duplicate confirmed', tone: 'red' },
  DUPLICATE_DISMISSED: { label: 'Duplicate dismissed', tone: 'green' },
  DUPLICATE_UNDONE: { label: 'Duplicate undone', tone: 'neutral' },
  PAID_OUT: { label: 'Paid out', tone: 'green' },
  DELETED: { label: 'Moved to deleted', tone: 'amber' },
  RESTORED: { label: 'Restored', tone: 'green' },
  PERMANENTLY_DELETED: { label: 'Deleted forever', tone: 'red' },
  PURGED: { label: 'Purged', tone: 'red' },
};

const AUDIT_ACTION_OPTIONS = [
  { value: '', label: 'All actions' },
  { value: 'UPLOADED', label: 'Uploaded' },
  { value: 'DECISION_AUTO', label: 'Auto-decision' },
  { value: 'APPROVED', label: 'Approved' },
  { value: 'REJECTED', label: 'Rejected' },
  { value: 'REOPENED', label: 'Reopened' },
  { value: 'CURRENCY_CONFIRMED', label: 'Currency confirmed' },
  { value: 'DUPLICATE_CONFIRMED', label: 'Duplicate confirmed' },
  { value: 'DUPLICATE_DISMISSED', label: 'Duplicate dismissed' },
  { value: 'DELETED', label: 'Moved to deleted' },
  { value: 'RESTORED', label: 'Restored' },
  { value: 'PERMANENTLY_DELETED', label: 'Deleted forever' },
  { value: 'IMPORTED', label: 'Imported' },
];

export default function ReportsPage() {
  const { user } = useAuth();
  const { showToast } = useToast();
  const [searchParams, setSearchParams] = useSearchParams();
  const activeTab = searchParams.get('tab') === 'activity' ? 'activity' : 'summary';

  const [stats, setStats] = useState(null);
  const [receipts, setReceipts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [statsError, setStatsError] = useState(null);
  const [receiptsError, setReceiptsError] = useState(null);
  const [downloadingId, setDownloadingId] = useState(null);

  const [dateField, setDateField] = useState('checked_at'); // 'checked_at' | 'receipt_date'
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [sortOrder, setSortOrder] = useState('checked_at'); // 'checked_at' | 'receipt_date'

  // Activity log tab state
  const [auditAction, setAuditAction] = useState('');
  const [auditFrom, setAuditFrom] = useState('');
  const [auditTo, setAuditTo] = useState('');
  const [auditSearchInput, setAuditSearchInput] = useState('');
  const [auditSearchQuery, setAuditSearchQuery] = useState('');
  const [auditPage, setAuditPage] = useState(1);
  const [auditData, setAuditData] = useState({ items: [], total: 0, page: 1, page_size: 25 });
  const [auditLoading, setAuditLoading] = useState(false);
  const [auditError, setAuditError] = useState(null);
  const [exportingAudit, setExportingAudit] = useState(false);

  const setActiveTab = (nextTab) => {
    const next = new URLSearchParams(searchParams);
    if (nextTab === 'activity') {
      next.set('tab', 'activity');
    } else {
      next.delete('tab');
    }
    setSearchParams(next, { replace: true });
  };

  useEffect(() => {
    const t = setTimeout(() => {
      setAuditPage(1);
      setAuditSearchQuery(auditSearchInput.trim());
    }, 250);
    return () => clearTimeout(t);
  }, [auditSearchInput]);

  const loadAuditData = useCallback(async () => {
    if (activeTab !== 'activity') return;
    setAuditLoading(true);
    setAuditError(null);
    try {
      const res = await getAuditLogs({
        page: auditPage,
        pageSize: 25,
        action: auditAction,
        dateFrom: auditFrom,
        dateTo: auditTo,
        q: auditSearchQuery,
      });
      setAuditData({
        items: Array.isArray(res?.items) ? res.items : [],
        total: Number(res?.total ?? 0),
        page: Number(res?.page ?? auditPage),
        page_size: Number(res?.page_size ?? 25),
      });
    } catch (err) {
      console.error('Failed to load audit log:', err);
      setAuditError(err?.message || 'Could not load activity log right now. Please try again.');
    } finally {
      setAuditLoading(false);
    }
  }, [activeTab, auditPage, auditAction, auditFrom, auditTo, auditSearchQuery]);

  useEffect(() => {
    loadAuditData();
  }, [loadAuditData]);

  async function handleExportAuditCsv() {
    if (exportingAudit) return;
    setExportingAudit(true);
    try {
      await exportAuditCsv({
        action: auditAction,
        dateFrom: auditFrom,
        dateTo: auditTo,
        q: auditSearchQuery,
      });
      showToast('Activity log exported as CSV.');
    } catch (err) {
      showToast(err?.message || 'Could not export activity log CSV.', 'error');
    } finally {
      setExportingAudit(false);
    }
  }

  const loadReportsData = useCallback(async () => {
    setLoading(true);
    setStatsError(null);
    setReceiptsError(null);

    const [statsResult, receiptsResult] = await Promise.allSettled([
      getDashboardStats(),
      getReceipts({
        sort: sortOrder,
        dateField,
        from: dateFrom || undefined,
        to: dateTo || undefined,
      }),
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
  }, [sortOrder, dateField, dateFrom, dateTo]);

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

  const pendingDup = Number(stats?.pending_duplicates ?? 0);
  const confirmedDup = Number(stats?.rejected_as_duplicate ?? stats?.confirmed_duplicates ?? 0);
  const statCards = [
    {
      label: 'Passed',
      value: stats?.passed ?? 0,
      icon: CheckCircle2,
      tileClass: 'bg-[var(--success-bg)] text-[var(--success-text)]',
    },
    {
      label: 'Needs review',
      value: stats?.needs_review ?? 0,
      icon: AlertTriangle,
      tileClass: 'bg-[var(--warning-bg)] text-[var(--warning-text)]',
    },
    {
      label: 'Rejected',
      value: stats?.rejected ?? 0,
      icon: ShieldAlert,
      tileClass: 'bg-[var(--danger-bg)] text-[var(--danger-text)]',
    },
    {
      label: 'Duplicates',
      value: pendingDup + confirmedDup,
      icon: CopyCheck,
      tileClass: 'bg-[var(--warning-bg)] text-[var(--warning-text)]',
    },
  ];

  const currencySummary = groupTotalsByCurrency(
    receipts.filter((r) => {
      const dupInfo = normalizeDuplicateInfo(r);
      const decInfo = extractReceiptDecision(r);
      return !dupInfo.isConfirmedDuplicate && !decInfo.duplicateOf && decInfo.finalDecision !== 'rejected';
    })
  );

  const auditRows = auditData.items || [];
  const auditTotalPages = Math.max(
    1,
    Math.ceil((auditData.total || 0) / (auditData.page_size || 25))
  );
  const auditStartIdx =
    auditData.total === 0 ? 0 : (auditData.page - 1) * (auditData.page_size || 25) + 1;
  const auditEndIdx = Math.min(
    auditData.total,
    auditData.page * (auditData.page_size || 25)
  );
  const hasAuditFilters = Boolean(auditAction || auditFrom || auditTo || auditSearchInput.trim());

  return (
    <AppShell
      title="Reports"
      subtitle="Verification summary statistics, downloadable receipt audit reports, and account activity."
    >
      <div className="space-y-6">
        <div
          role="tablist"
          aria-label="Reports view tabs"
          className="inline-flex flex-wrap rounded-[14px] bg-soft p-1 gap-1 border border-line/60"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'summary'}
            onClick={() => setActiveTab('summary')}
            className={`inline-flex items-center gap-2 rounded-[10px] px-3.5 py-1.5 text-[13px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
              activeTab === 'summary'
                ? 'bg-card text-ink shadow-sm'
                : 'text-muted hover:text-ink'
            }`}
          >
            Summary & PDFs
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'activity'}
            onClick={() => setActiveTab('activity')}
            className={`inline-flex items-center gap-2 rounded-[10px] px-3.5 py-1.5 text-[13px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
              activeTab === 'activity'
                ? 'bg-card text-ink shadow-sm'
                : 'text-muted hover:text-ink'
            }`}
          >
            Activity log
          </button>
        </div>

        {activeTab === 'activity' ? (
          <div className="space-y-5">
            {auditError && (
              <ErrorBanner
                title="Activity log unavailable"
                message={auditError}
                onRetry={loadAuditData}
              />
            )}

            <section className="rs-card p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-3">
                  <div className="relative">
                    <Search
                      className="h-4 w-4 text-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                      aria-hidden="true"
                    />
                    <input
                      type="search"
                      aria-label="Search activity log by receipt ID or merchant"
                      placeholder="Search receipt ID or merchant..."
                      value={auditSearchInput}
                      onChange={(e) => setAuditSearchInput(e.target.value)}
                      className="rs-input !pl-9 !py-1.5 !text-[13px] w-64 max-w-full"
                    />
                  </div>

                  <select
                    aria-label="Filter by action"
                    value={auditAction}
                    onChange={(e) => {
                      setAuditPage(1);
                      setAuditAction(e.target.value);
                    }}
                    className="rs-input !w-auto !py-1.5 !px-2.5 !text-[13px]"
                  >
                    {AUDIT_ACTION_OPTIONS.map((opt) => (
                      <option key={opt.value || 'all'} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>

                  <div className="inline-flex items-center gap-2">
                    <label htmlFor="audit-date-from" className="text-[12px] font-medium text-muted">
                      From
                    </label>
                    <input
                      id="audit-date-from"
                      type="date"
                      value={auditFrom}
                      onChange={(e) => {
                        setAuditPage(1);
                        setAuditFrom(e.target.value);
                      }}
                      className="rs-input !w-auto !py-1.5 !px-2.5 !text-[13px]"
                    />
                  </div>

                  <div className="inline-flex items-center gap-2">
                    <label htmlFor="audit-date-to" className="text-[12px] font-medium text-muted">
                      To
                    </label>
                    <input
                      id="audit-date-to"
                      type="date"
                      value={auditTo}
                      onChange={(e) => {
                        setAuditPage(1);
                        setAuditTo(e.target.value);
                      }}
                      className="rs-input !w-auto !py-1.5 !px-2.5 !text-[13px]"
                    />
                  </div>

                  {hasAuditFilters && (
                    <button
                      type="button"
                      onClick={() => {
                        setAuditAction('');
                        setAuditFrom('');
                        setAuditTo('');
                        setAuditSearchInput('');
                        setAuditSearchQuery('');
                        setAuditPage(1);
                      }}
                      className="rs-btn-secondary !py-1.5 !px-3 text-[12px]"
                    >
                      Clear
                    </button>
                  )}
                </div>

                <button
                  type="button"
                  disabled={exportingAudit}
                  onClick={handleExportAuditCsv}
                  className="rs-btn-secondary !py-1.5 !px-3.5 text-[13px] shrink-0"
                >
                  {exportingAudit ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <FileSpreadsheet className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  Export CSV
                </button>
              </div>
            </section>

            <section className="rs-card overflow-hidden" aria-labelledby="activity-log-heading">
              <div className="px-6 py-4 border-b border-line flex items-center justify-between gap-2">
                <h2 id="activity-log-heading" className="text-[16px] font-bold text-ink">
                  Activity log
                </h2>
                <span className="text-[12px] text-muted tabular-nums">
                  {auditData.total} event{auditData.total === 1 ? '' : 's'}
                </span>
              </div>

              {auditLoading ? (
                <div className="p-6 space-y-3" aria-label="Loading activity log">
                  {[1, 2, 3, 4].map((row) => (
                    <div key={row} className="h-11 rounded-[12px] bg-soft animate-pulse" />
                  ))}
                </div>
              ) : auditRows.length === 0 ? (
                <div className="p-10 text-center">
                  <p className="text-[16px] font-bold text-ink">No activity found</p>
                  <p className="mt-1 text-[14px] text-muted">
                    {hasAuditFilters
                      ? 'Try clearing or adjusting your activity log filters.'
                      : 'Receipt uploads, review decisions, and deletions will appear here.'}
                  </p>
                </div>
              ) : (
                <>
                  <div className="overflow-x-auto">
                    <table className="w-full border-collapse text-left">
                      <thead>
                        <tr className="border-b border-line text-[12px] font-semibold uppercase tracking-[0.04em] text-muted">
                          <th className="px-4 sm:px-6 py-3.5">Time</th>
                          <th className="px-4 sm:px-6 py-3.5">Action</th>
                          <th className="px-4 sm:px-6 py-3.5">Receipt</th>
                          <th className="px-4 sm:px-6 py-3.5">Decision & Risk</th>
                          <th className="px-4 sm:px-6 py-3.5 text-right">Actor</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-line text-[14px]">
                        {auditRows.map((ev) => {
                          const meta = AUDIT_ACTION_META[ev.action] || {
                            label: String(ev.action || '').replace(/_/g, ' '),
                            tone: 'neutral',
                          };
                          const isPurged =
                            ev.action === 'PERMANENTLY_DELETED' || ev.action === 'PURGED';
                          const isSystem = String(ev.actor || '').toLowerCase() === 'system';
                          const amtText =
                            ev.amount !== null && ev.amount !== undefined
                              ? formatMoney(ev.amount, ev.currency, {
                                  includeCode: Boolean(ev.currency),
                                })
                              : null;

                          return (
                            <tr key={ev.id} className="hover:bg-soft/40 transition-colors">
                              <td className="px-4 sm:px-6 py-3.5 text-[13px] text-muted whitespace-nowrap">
                                {formatUploadTimestamp(ev.created_at)}
                              </td>
                              <td className="px-4 sm:px-6 py-3.5 whitespace-nowrap">
                                <StatusPill label={meta.label} tone={meta.tone} />
                              </td>
                              <td className="px-4 sm:px-6 py-3.5">
                                <div className="min-w-0">
                                  {isPurged ? (
                                    <span className="font-semibold text-ink block">
                                      {ev.merchant_name || 'Receipt'}
                                    </span>
                                  ) : (
                                    <Link
                                      to={`/receipts/${ev.receipt_id}`}
                                      className="font-semibold text-ink hover:text-primary dark:hover:text-active-nav-text block"
                                    >
                                      {ev.merchant_name || 'Receipt'}
                                    </Link>
                                  )}
                                  <div className="text-[12px] text-muted flex items-center gap-2 flex-wrap">
                                    <span className="font-mono">
                                      {formatShortReceiptId(ev.receipt_id)}
                                    </span>
                                    {amtText && <span>· {amtText}</span>}
                                  </div>
                                </div>
                              </td>
                              <td className="px-4 sm:px-6 py-3.5 whitespace-nowrap">
                                {ev.decision ? (
                                  <div className="inline-flex items-center gap-2">
                                    <span className="text-[13px] font-medium text-ink">
                                      {String(ev.decision).replace(/_/g, ' ')}
                                    </span>
                                    {ev.risk_score !== null && ev.risk_score !== undefined && (
                                      <span className="rounded-full bg-soft px-2 py-0.5 text-[11px] font-semibold text-muted tabular-nums">
                                        Risk {ev.risk_score}
                                      </span>
                                    )}
                                  </div>
                                ) : (
                                  <span className="text-muted text-[13px]">—</span>
                                )}
                              </td>
                              <td className="px-4 sm:px-6 py-3.5 text-right whitespace-nowrap text-[13px] font-medium text-ink">
                                {isSystem ? 'System' : 'You'}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>

                  <div className="border-t border-line px-4 sm:px-6 py-3.5 flex flex-wrap items-center justify-between gap-3 text-[13px] text-muted">
                    <span className="tabular-nums">
                      Showing {auditStartIdx}–{auditEndIdx} of {auditData.total}
                    </span>
                    <div className="inline-flex items-center gap-2">
                      <button
                        type="button"
                        disabled={auditPage <= 1}
                        onClick={() => setAuditPage((p) => Math.max(1, p - 1))}
                        className="rs-btn-secondary !py-1.5 !px-3 text-[12px] disabled:opacity-50"
                      >
                        <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
                        Prev
                      </button>
                      <span className="text-[12px] tabular-nums">
                        Page {auditPage} of {auditTotalPages}
                      </span>
                      <button
                        type="button"
                        disabled={auditPage >= auditTotalPages}
                        onClick={() => setAuditPage((p) => Math.min(auditTotalPages, p + 1))}
                        className="rs-btn-secondary !py-1.5 !px-3 text-[12px] disabled:opacity-50"
                      >
                        Next
                        <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                </>
              )}
            </section>
          </div>
        ) : (
        <>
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

        {/* Date-range filters (Filter by: Checked date / Receipt date) */}
        <section className="rs-card p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4" aria-label="Report date filters">
          <div className="flex items-center gap-2.5 flex-wrap">
            <span className="text-[13px] font-semibold text-muted">Filter by:</span>
            <div
              role="group"
              aria-label="Date field filter switch"
              className="inline-flex rounded-[12px] bg-soft p-1 gap-1"
            >
              <button
                type="button"
                aria-pressed={dateField === 'checked_at'}
                onClick={() => setDateField('checked_at')}
                className={`rounded-[10px] px-3 py-1.5 text-[12px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                  dateField === 'checked_at' ? 'bg-card text-ink shadow-sm' : 'text-muted hover:text-ink'
                }`}
              >
                Checked date
              </button>
              <button
                type="button"
                aria-pressed={dateField === 'receipt_date'}
                onClick={() => setDateField('receipt_date')}
                className={`rounded-[10px] px-3 py-1.5 text-[12px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                  dateField === 'receipt_date' ? 'bg-card text-ink shadow-sm' : 'text-muted hover:text-ink'
                }`}
              >
                Receipt date
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div className="inline-flex items-center gap-2">
              <label htmlFor="report-date-from" className="text-[12px] font-medium text-muted">
                From
              </label>
              <input
                id="report-date-from"
                type="date"
                value={dateFrom}
                onChange={(e) => setDateFrom(e.target.value)}
                className="rs-input !w-auto !py-1.5 !px-2.5 text-[13px]"
              />
            </div>
            <div className="inline-flex items-center gap-2">
              <label htmlFor="report-date-to" className="text-[12px] font-medium text-muted">
                To
              </label>
              <input
                id="report-date-to"
                type="date"
                value={dateTo}
                onChange={(e) => setDateTo(e.target.value)}
                className="rs-input !w-auto !py-1.5 !px-2.5 text-[13px]"
              />
            </div>
            <div className="inline-flex items-center gap-2">
              <label htmlFor="report-sort-select" className="text-[12px] font-medium text-muted">
                Sort
              </label>
              <select
                id="report-sort-select"
                value={sortOrder}
                onChange={(e) => setSortOrder(e.target.value)}
                className="rs-input !w-auto !py-1.5 !px-2.5 text-[13px]"
              >
                <option value="checked_at">Checked on (newest)</option>
                <option value="receipt_date">Receipt date (newest)</option>
              </select>
            </div>
            {(dateFrom || dateTo) && (
              <button
                type="button"
                onClick={() => {
                  setDateFrom('');
                  setDateTo('');
                }}
                className="rs-btn-secondary !py-1.5 !px-3 text-[12px]"
              >
                Clear
              </button>
            )}
          </div>
        </section>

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
              <table className="w-full border-collapse text-left">
                <thead>
                  <tr className="border-b border-line text-[12px] font-semibold uppercase tracking-[0.04em] text-muted">
                    <th className="px-4 sm:px-6 py-3.5">Merchant</th>
                    <th className="px-4 sm:px-6 py-3.5">Amount</th>
                    <th className="px-4 sm:px-6 py-3.5 hidden md:table-cell">Receipt date</th>
                    <th className="px-4 sm:px-6 py-3.5 hidden md:table-cell">Checked on</th>
                    <th className="px-4 sm:px-6 py-3.5 text-right">Status</th>
                    <th className="px-4 sm:px-6 py-3.5 text-right">Report</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line text-[14px]">
                  {receipts.map((row) => {
                    const merchant =
                      row.merchant ?? getFieldInfo(row.receipt?.merchant).value ?? '';
                    const total = row.total ?? getFieldInfo(row.receipt?.total).value ?? null;
                    const rowCurrency =
                      row.currency ?? getFieldInfo(row.receipt?.currency).value ?? null;
                    const printedSymbol =
                      row.currency_symbol ?? row.receipt?.currency_symbol ?? null;
                    const decInfo = extractReceiptDecision(row);
                    const dupInfo = normalizeDuplicateInfo(row);
                    const isDownloading = downloadingId === row.receipt_id;

                    return (
                      <tr key={row.receipt_id} className="hover:bg-soft/40 transition-colors">
                        <td className="px-4 sm:px-6 py-4 font-semibold text-ink">
                          <Link
                            to={`/receipts/${row.receipt_id}`}
                            className="hover:text-primary dark:hover:text-active-nav-text"
                          >
                            {merchant || 'Not found'}
                          </Link>
                          <ReceiptDates
                            item={row}
                            variant="stacked"
                            className="mt-1.5 font-normal md:hidden"
                          />
                        </td>
                        <td className="px-4 sm:px-6 py-4 text-ink font-medium whitespace-nowrap">
                          {formatMoney(total, rowCurrency, {
                            includeCode: Boolean(rowCurrency),
                            printedSymbol,
                          }) || 'Not found'}
                        </td>
                        <td className="px-4 sm:px-6 py-4 whitespace-nowrap hidden md:table-cell">
                          <ReceiptDateCell item={row} />
                        </td>
                        <td className="px-4 sm:px-6 py-4 whitespace-nowrap hidden md:table-cell">
                          <CheckedOnCell item={row} />
                        </td>
                        <td className="px-4 sm:px-6 py-4 text-right">
                          <div className="inline-flex flex-col items-end gap-1">
                            <div className="inline-flex items-center justify-end gap-1.5 flex-wrap">
                              <DecisionStatusBadges decisionInfo={decInfo} currentUser={user} compact />
                              {dupInfo.isUnresolved && (
                                <StatusPill
                                  label="Possible duplicate"
                                  tone="amber"
                                  showIcon
                                />
                              )}
                            </div>
                            <ReviewedByLine item={row} currentUser={user} className="text-right" />
                          </div>
                        </td>
                        <td className="px-4 sm:px-6 py-4 text-right whitespace-nowrap">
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
        </>
        )}
      </div>
    </AppShell>
  );
}
