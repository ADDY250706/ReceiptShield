import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  FileCheck2,
  Receipt,
  Search,
  ShieldAlert,
} from 'lucide-react';
import AppShell from '../components/AppShell';
import StatusPill from '../components/StatusPill';
import ErrorBanner from '../components/ErrorBanner';
import DashboardCharts from '../components/DashboardCharts';
import { getDashboardStats, getReceipts } from '../services/api';
import {
  formatMoney,
  formatReceiptDate,
  getFieldInfo,
  groupTotalsByCurrency,
} from '../utils/formatters';
import {
  DOT_COLORS,
  getRiskLevelBadge,
  getStatusLabel,
} from '../utils/statusMappings';

const PAGE_SIZE = 10;

function getEffectiveRiskLevel(item) {
  if (item?.review_status === 'approved') return 'LOW_RISK';
  if (item?.review_status === 'rejected') return 'HIGH_RISK';
  return item?.risk?.level || 'REVIEW_REQUIRED';
}

function computeStatusCounts(receiptList) {
  let low = 0;
  let review = 0;
  let high = 0;
  receiptList.forEach((item) => {
    const level = getEffectiveRiskLevel(item);
    if (level === 'LOW_RISK') low += 1;
    else if (level === 'HIGH_RISK') high += 1;
    else review += 1;
  });
  return {
    checked: low + review + high,
    low_risk: low,
    needs_review: review,
    high_risk: high,
  };
}

function deriveRecentActivity(receipts) {
  return receipts.slice(0, 5).map((item) => {
    const level = getEffectiveRiskLevel(item);
    const merchant = item.merchant ?? getFieldInfo(item.receipt?.merchant).value ?? 'Receipt';
    const rawDate = item.date ?? getFieldInfo(item.receipt?.date).value;
    const total = item.total ?? getFieldInfo(item.receipt?.total).value ?? null;
    const currency = item.currency ?? getFieldInfo(item.receipt?.currency).value ?? null;
    const printedSymbol = item.currency_symbol ?? item.receipt?.currency_symbol ?? null;
    const formattedTotal = formatMoney(total, currency, { printedSymbol });
    const dateText = formatReceiptDate(rawDate) || 'Recently checked';

    let label = getStatusLabel('LOW_RISK');
    let dot = DOT_COLORS.green;

    if (level === 'HIGH_RISK') {
      label = 'Duplicate or high risk';
      dot = DOT_COLORS.red;
    } else if (
      level === 'REVIEW_REQUIRED' ||
      (!item.review_status && (item.currency_needs_review || item.receipt?.currency_needs_review))
    ) {
      label = 'Flagged for review';
      dot = DOT_COLORS.amber;
    }

    return {
      id: item.receipt_id,
      label,
      merchant,
      dateText: formattedTotal ? `${formattedTotal} · ${dateText}` : dateText,
      dot,
    };
  });
}

export default function DashboardPage({ view = 'receipts' }) {
  const navigate = useNavigate();
  const isOverview = view === 'dashboard';
  const [stats, setStats] = useState({
    checked: 0,
    low_risk: 0,
    needs_review: 0,
    high_risk: 0,
  });
  const [receipts, setReceipts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [riskFilter, setRiskFilter] = useState('ALL');
  const [sortBy, setSortBy] = useState('date_desc');
  const [currentPage, setCurrentPage] = useState(1);

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const receiptsRes = await getReceipts();
      setReceipts(receiptsRes);
      try {
        const statsRes = await getDashboardStats();
        setStats(statsRes);
      } catch (statsErr) {
        console.error('Failed to load dashboard stats, counting receipt statuses:', statsErr);
        setStats(computeStatusCounts(receiptsRes));
      }
    } catch (err) {
      console.error('Failed to load dashboard receipts:', err);
      setError({
        title: 'Unable to load receipts',
        message: 'We could not reach the verification service right now. Please try again.',
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadDashboard();
  }, [loadDashboard]);

  const normalizedRows = useMemo(() => {
    return receipts.map((row) => {
      const merchant = row.merchant ?? getFieldInfo(row.receipt?.merchant).value ?? '';
      const invoice =
        row.invoice_number ?? getFieldInfo(row.receipt?.invoice_number).value ?? '';
      const date = row.date ?? getFieldInfo(row.receipt?.date).value ?? '';
      const total = row.total ?? getFieldInfo(row.receipt?.total).value ?? null;
      const currency = row.currency ?? getFieldInfo(row.receipt?.currency).value ?? null;
      const currencySymbol = row.currency_symbol ?? row.receipt?.currency_symbol ?? null;
      const currencyNeedsReview = Boolean(
        row.currency_needs_review ?? row.receipt?.currency_needs_review ?? !currency
      );
      return {
        receipt_id: row.receipt_id,
        merchant,
        invoice_number: invoice,
        date,
        total,
        currency,
        currencySymbol,
        currencyNeedsReview,
        review_status: row.review_status || null,
        reviewed_by: row.reviewed_by || null,
        reviewed_at: row.reviewed_at || null,
        effectiveLevel: getEffectiveRiskLevel(row),
        risk: row.risk,
      };
    });
  }, [receipts]);

  const currencySummary = useMemo(
    () => groupTotalsByCurrency(normalizedRows),
    [normalizedRows]
  );

  const filteredAndSorted = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    const filtered = normalizedRows.filter((row) => {
      const matchesRisk = riskFilter === 'ALL' || row.effectiveLevel === riskFilter;
      if (!matchesRisk) return false;
      if (!query) return true;
      return (
        String(row.merchant).toLowerCase().includes(query) ||
        String(row.invoice_number).toLowerCase().includes(query) ||
        String(row.receipt_id).toLowerCase().includes(query)
      );
    });

    return [...filtered].sort((a, b) => {
      if (sortBy === 'date_asc') {
        return String(a.date || '').localeCompare(String(b.date || ''));
      }
      if (sortBy === 'total_desc') {
        return Number(b.total ?? -1) - Number(a.total ?? -1);
      }
      if (sortBy === 'total_asc') {
        return (
          Number(a.total ?? Number.MAX_SAFE_INTEGER) -
          Number(b.total ?? Number.MAX_SAFE_INTEGER)
        );
      }
      return String(b.date || '').localeCompare(String(a.date || ''));
    });
  }, [normalizedRows, searchQuery, riskFilter, sortBy]);

  const totalPages = Math.max(1, Math.ceil(filteredAndSorted.length / PAGE_SIZE));
  const safePage = Math.min(currentPage, totalPages);
  const pageRows = filteredAndSorted.slice(
    (safePage - 1) * PAGE_SIZE,
    safePage * PAGE_SIZE
  );

  useEffect(() => {
    setCurrentPage(1);
  }, [searchQuery, riskFilter, sortBy]);

  const passedCount = Number(stats.low_risk ?? 0);
  const needsReviewCount = Number(stats.needs_review ?? 0);
  const highRiskCount = Number(stats.high_risk ?? 0);
  const checkedCount = passedCount + needsReviewCount + highRiskCount;

  const statCards = [
    {
      label: getStatusLabel('checked'),
      value: checkedCount,
      icon: FileCheck2,
      tileClass: 'bg-active-nav-bg text-active-nav-text',
    },
    {
      label: getStatusLabel('LOW_RISK'),
      value: passedCount,
      icon: CheckCircle2,
      tileClass: 'bg-[var(--success-bg)] text-[var(--success-text)]',
    },
    {
      label: getStatusLabel('REVIEW_REQUIRED'),
      value: needsReviewCount,
      icon: AlertTriangle,
      tileClass: 'bg-[var(--warning-bg)] text-[var(--warning-text)]',
    },
    {
      label: getStatusLabel('HIGH_RISK'),
      value: highRiskCount,
      icon: ShieldAlert,
      tileClass: 'bg-[var(--danger-bg)] text-[var(--danger-text)]',
    },
  ];

  const activityItems = useMemo(() => deriveRecentActivity(receipts), [receipts]);

  // Show right activity rail only when loading or when real activity items exist (never fake data)
  const rightRail =
    loading ? (
      <div className="rs-card p-6 space-y-4">
        <div className="h-4 w-32 rounded-full bg-soft animate-pulse" />
        {[1, 2, 3].map((idx) => (
          <div key={idx} className="h-12 rounded-[12px] bg-soft animate-pulse" />
        ))}
      </div>
    ) : activityItems.length > 0 ? (
      <div className="rs-card p-6">
        <h2 className="text-[15px] font-bold text-ink">Recent activity</h2>
        <ul className="mt-4 space-y-4">
          {activityItems.map((entry) => (
            <li key={entry.id}>
              <Link
                to={`/receipts/${entry.id}`}
                className="flex items-start gap-3 rounded-[12px] -mx-2 px-2 py-1.5 hover:bg-soft transition-colors duration-150"
              >
                <span
                  className={`mt-1.5 h-2 w-2 rounded-full shrink-0 ${entry.dot}`}
                  aria-hidden="true"
                />
                <div className="min-w-0 flex-1">
                  <p className="text-[13px] font-semibold text-ink">{entry.label}</p>
                  <p className="text-[12px] text-muted truncate">
                    {entry.merchant} · {entry.dateText}
                  </p>
                </div>
              </Link>
            </li>
          ))}
        </ul>
      </div>
    ) : null;

  return (
    <AppShell
      title={isOverview ? 'Dashboard' : 'Receipts'}
      subtitle={
        isOverview
          ? 'Verification overview and recent receipt checks.'
          : 'Review extracted receipts and verification statuses.'
      }
      rightRail={rightRail}
    >
      <div className="space-y-6">
        {/* 4 Summary count cards (skeletons while loading, never "—") */}
        <div className="grid grid-cols-2 xl:grid-cols-4 gap-4 sm:gap-5">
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
                    {error ? 0 : card.value}
                  </p>
                )}
              </div>
            );
          })}
        </div>

        {error ? (
          <ErrorBanner
            title={error.title}
            message={error.message}
            onRetry={loadDashboard}
          />
        ) : loading ? (
          <div className="space-y-5">
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <div className="rs-card p-6 h-[290px] animate-pulse" />
              <div className="rs-card p-6 h-[290px] animate-pulse" />
            </div>
            <div className="rs-card p-6 h-[260px] animate-pulse" />
          </div>
        ) : receipts.length === 0 ? (
          <div className="rs-card p-10 text-center">
            <div className="mx-auto h-12 w-12 rounded-full bg-soft text-primary flex items-center justify-center">
              <Receipt className="h-6 w-6" aria-hidden="true" />
            </div>
            <h2 className="mt-4 text-[18px] font-bold text-ink">No receipts yet</h2>
            <p className="mt-1.5 text-[14px] text-muted">
              Upload your first receipt to run totals, duplicate, and image integrity checks.
            </p>
            <div className="mt-6">
              <Link to="/upload" className="rs-btn-primary">
                Upload your first receipt
              </Link>
            </div>
          </div>
        ) : (
          <>
            {/* Per-currency aggregate totals (never sums mixed currencies together) */}
            {(currencySummary.groups.length > 0 || currencySummary.hasUnknownCurrency) && (
              <div className="rs-card px-5 py-4 flex items-center justify-between gap-3 flex-wrap">
                <div className="text-[13px] font-medium text-muted">
                  Totals by currency
                </div>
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

            {/* Charts */}
            <DashboardCharts stats={stats} receipts={receipts} />

            {/* Search, filter, sort bar */}
            <div className="rs-card p-4 sm:p-5 flex flex-col md:flex-row gap-3">
              <div className="relative flex-1">
                <Search
                  className="h-4 w-4 text-muted absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                  aria-hidden="true"
                />
                <label htmlFor="receipt-search" className="sr-only">
                  Search by merchant or invoice number
                </label>
                <input
                  id="receipt-search"
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search merchant or invoice number..."
                  className="rs-input !pl-10"
                />
              </div>

              <div className="flex flex-wrap sm:flex-nowrap gap-3">
                <div>
                  <label htmlFor="risk-filter" className="sr-only">
                    Filter by status
                  </label>
                  <select
                    id="risk-filter"
                    value={riskFilter}
                    onChange={(e) => setRiskFilter(e.target.value)}
                    className="rs-input !w-auto min-w-[150px]"
                  >
                    <option value="ALL">All statuses</option>
                    <option value="LOW_RISK">{getStatusLabel('LOW_RISK')}</option>
                    <option value="REVIEW_REQUIRED">{getStatusLabel('REVIEW_REQUIRED')}</option>
                    <option value="HIGH_RISK">{getStatusLabel('HIGH_RISK')}</option>
                  </select>
                </div>

                <div>
                  <label htmlFor="sort-order" className="sr-only">
                    Sort receipts
                  </label>
                  <select
                    id="sort-order"
                    value={sortBy}
                    onChange={(e) => setSortBy(e.target.value)}
                    className="rs-input !w-auto min-w-[165px]"
                  >
                    <option value="date_desc">Date (newest)</option>
                    <option value="date_asc">Date (oldest)</option>
                    <option value="total_desc">Amount (highest)</option>
                    <option value="total_asc">Amount (lowest)</option>
                  </select>
                </div>
              </div>
            </div>

            {/* History table */}
            {filteredAndSorted.length === 0 ? (
              <div className="rs-card p-8 text-center">
                <h2 className="text-[17px] font-bold text-ink">No matching receipts</h2>
                <p className="mt-1 text-[14px] text-muted">
                  Try adjusting your search or status filter.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    setRiskFilter('ALL');
                  }}
                  className="mt-4 rs-btn-secondary !py-2 !px-4 text-[13px]"
                >
                  Clear filters
                </button>
              </div>
            ) : (
              <div className="rs-card overflow-hidden">
                <div
                  className="overflow-x-auto"
                  tabIndex={0}
                  role="region"
                  aria-label="Receipt history"
                >
                  <table className="w-full min-w-[520px] border-collapse text-left">
                    <thead>
                      <tr className="border-b border-line text-[12px] font-semibold uppercase tracking-[0.04em] text-muted">
                        <th className="px-5 sm:px-6 py-4">Merchant</th>
                        <th className="px-5 sm:px-6 py-4">Amount</th>
                        <th className="px-5 sm:px-6 py-4">Date</th>
                        <th className="px-5 sm:px-6 py-4 text-right">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line text-[14px]">
                      {pageRows.map((row) => {
                        const badge = getRiskLevelBadge(row.effectiveLevel);
                        const isReviewed =
                          row.review_status === 'approved' || row.review_status === 'rejected';
                        return (
                          <tr
                            key={row.receipt_id}
                            onClick={() => navigate(`/receipts/${row.receipt_id}`)}
                            className="hover:bg-soft/60 cursor-pointer transition-colors duration-150"
                          >
                            <td className="px-5 sm:px-6 py-4 font-semibold text-ink whitespace-nowrap">
                              <Link
                                to={`/receipts/${row.receipt_id}`}
                                onClick={(e) => e.stopPropagation()}
                                className="hover:text-primary focus-visible:outline-none focus-visible:underline"
                              >
                                {row.merchant || 'Not found'}
                              </Link>
                            </td>
                            <td className="px-5 sm:px-6 py-4 text-ink font-medium whitespace-nowrap">
                              <div className="inline-flex items-center gap-2">
                                <span>
                                  {formatMoney(row.total, row.currency, {
                                    printedSymbol: row.currencySymbol,
                                  }) || 'Not found'}
                                </span>
                                {row.total !== null && row.currencyNeedsReview && (
                                  <span
                                    title="Currency needs confirmation"
                                    className="rounded-full bg-[var(--warning-bg)] text-[var(--warning-text)] px-2 py-0.5 text-[11px] font-semibold"
                                  >
                                    Unconfirmed
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="px-5 sm:px-6 py-4 text-muted whitespace-nowrap">
                              {formatReceiptDate(row.date) || 'Not found'}
                            </td>
                            <td className="px-5 sm:px-6 py-4 text-right whitespace-nowrap">
                              <div className="inline-flex items-center justify-end gap-1.5">
                                <StatusPill label={badge.label} tone={badge.tone} showIcon />
                                {isReviewed && badge.label !== 'Reviewed' && (
                                  <span className="inline-flex items-center rounded-full border border-line bg-soft px-2 py-0.5 text-[11px] font-semibold text-muted">
                                    Reviewed
                                  </span>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {totalPages > 1 && (
                  <div className="border-t border-line px-5 sm:px-6 py-3.5 flex items-center justify-between gap-3 text-[13px] text-muted">
                    <span>
                      Page {safePage} of {totalPages}
                    </span>
                    <div className="inline-flex items-center gap-2">
                      <button
                        type="button"
                        disabled={safePage <= 1}
                        onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                        aria-label="Previous page"
                        className="rs-btn-secondary !py-1.5 !px-3 text-[13px]"
                      >
                        <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                        Previous
                      </button>
                      <button
                        type="button"
                        disabled={safePage >= totalPages}
                        onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                        aria-label="Next page"
                        className="rs-btn-secondary !py-1.5 !px-3 text-[13px]"
                      >
                        Next
                        <ChevronRight className="h-4 w-4" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </AppShell>
  );
}
