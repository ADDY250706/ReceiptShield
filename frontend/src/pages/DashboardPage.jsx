import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ChevronLeft, ChevronRight, Search } from 'lucide-react';
import AppNavbar from '../components/AppNavbar';
import StatusPill from '../components/StatusPill';
import ErrorBanner from '../components/ErrorBanner';
import DashboardCharts from '../components/DashboardCharts';
import { getDashboardStats, getReceipts } from '../services/api';
import { formatCurrency, formatReceiptDate, getFieldInfo } from '../utils/formatters';
import { getRiskLevelBadge } from '../utils/statusMappings';

const PAGE_SIZE = 10;

function computeStatusCounts(receiptList) {
  let low = 0;
  let review = 0;
  let high = 0;
  receiptList.forEach((item) => {
    const level = item?.risk?.level;
    if (level === 'LOW_RISK') low += 1;
    else if (level === 'HIGH_RISK') high += 1;
    else if (level === 'REVIEW_REQUIRED') review += 1;
  });
  return {
    checked: receiptList.length,
    low_risk: low,
    needs_review: review,
    high_risk: high,
  };
}

export default function DashboardPage() {
  const navigate = useNavigate();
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
      } catch {
        // Fallback: plain status counts from GET /api/receipts if /api/dashboard/stats is unavailable
        setStats(computeStatusCounts(receiptsRes));
      }
    } catch (err) {
      setError({
        title:
          err?.code === 'SERVICE_UNAVAILABLE'
            ? 'Service unavailable'
            : 'Unable to load receipts',
        message:
          err?.message || 'Service unavailable. Unable to load receipt history.',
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
      return {
        receipt_id: row.receipt_id,
        merchant,
        invoice_number: invoice,
        date,
        total,
        risk: row.risk,
      };
    });
  }, [receipts]);

  const filteredAndSorted = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    const filtered = normalizedRows.filter((row) => {
      const matchesRisk =
        riskFilter === 'ALL' || row.risk?.level === riskFilter;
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

  const statCards = [
    { label: 'Checked', value: stats.checked ?? 0 },
    { label: 'Low risk', value: stats.low_risk ?? 0 },
    { label: 'Needs review', value: stats.needs_review ?? 0 },
    { label: 'High risk', value: stats.high_risk ?? 0 },
  ];

  return (
    <div className="min-h-screen flex flex-col bg-background text-text-primary">
      <AppNavbar />

      <main className="flex-1">
        <div className="max-w-[1200px] mx-auto px-5 sm:px-8 py-9 sm:py-11">
          <div className="flex items-center justify-between gap-4 flex-wrap">
            <h1 className="text-[28px] sm:text-[32px] font-bold tracking-[-0.02em]">
              Receipts
            </h1>
            <Link to="/upload" className="rs-btn-primary">
              Upload receipt
            </Link>
          </div>

          {/* Summary count cards */}
          <div className="mt-7 grid grid-cols-2 lg:grid-cols-4 gap-5">
            {statCards.map((card) => (
              <div key={card.label} className="rs-card p-6 sm:p-7">
                <p className="text-[14px] font-medium text-text-secondary">
                  {card.label}
                </p>
                {loading ? (
                  <div className="mt-2 h-8 w-16 rounded bg-surface-secondary animate-pulse" />
                ) : (
                  <p className="mt-2 text-[28px] sm:text-[32px] font-bold tracking-[-0.02em]">
                    {error ? '—' : card.value}
                  </p>
                )}
              </div>
            ))}
          </div>

          {error ? (
            <div className="mt-6">
              <ErrorBanner
                title={error.title}
                message={error.message}
                onRetry={loadDashboard}
              />
            </div>
          ) : loading ? (
            <div className="mt-6 space-y-5">
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <div className="rs-card p-6 h-[290px] animate-pulse" />
                <div className="rs-card p-6 h-[290px] animate-pulse" />
              </div>
              <div className="rs-card p-6 h-[260px] animate-pulse" />
            </div>
          ) : receipts.length === 0 ? (
            <div className="mt-6 rs-card p-10 text-center">
              <h2 className="text-[18px] font-bold">No receipts yet</h2>
              <p className="mt-1.5 text-[14px] text-text-secondary">
                Upload your first receipt to run verification checks.
              </p>
              <div className="mt-5">
                <Link to="/upload" className="rs-btn-primary">
                  Upload receipt
                </Link>
              </div>
            </div>
          ) : (
            <>
              {/* Real data visualizations */}
              <div className="mt-6">
                <DashboardCharts stats={stats} receipts={receipts} />
              </div>

              {/* Search, filter, sort bar */}
              <div className="mt-6 rs-card p-4 sm:p-5 flex flex-col md:flex-row gap-3">
                <div className="relative flex-1">
                  <Search
                    className="h-4 w-4 text-text-muted absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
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
                      Filter by risk level
                    </label>
                    <select
                      id="risk-filter"
                      value={riskFilter}
                      onChange={(e) => setRiskFilter(e.target.value)}
                      className="rs-input !w-auto min-w-[150px]"
                    >
                      <option value="ALL">All statuses</option>
                      <option value="LOW_RISK">Low risk</option>
                      <option value="REVIEW_REQUIRED">Needs review</option>
                      <option value="HIGH_RISK">High risk</option>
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
                      <option value="total_desc">Total (highest)</option>
                      <option value="total_asc">Total (lowest)</option>
                    </select>
                  </div>
                </div>
              </div>

              {/* History table */}
              {filteredAndSorted.length === 0 ? (
                <div className="mt-5 rs-card p-8 text-center">
                  <h2 className="text-[17px] font-bold">No matching receipts</h2>
                  <p className="mt-1 text-[14px] text-text-secondary">
                    Try adjusting your search or filter.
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
                <div className="mt-5 rs-card overflow-hidden">
                  <div
                    className="overflow-x-auto"
                    tabIndex={0}
                    role="region"
                    aria-label="Receipt history"
                  >
                    <table className="w-full min-w-[520px] border-collapse text-left">
                      <thead>
                        <tr className="border-b border-border text-[12px] font-semibold uppercase tracking-[0.04em] text-text-secondary">
                          <th className="px-4 sm:px-6 py-4">Merchant</th>
                          <th className="px-4 sm:px-6 py-4">Date</th>
                          <th className="px-4 sm:px-6 py-4">Total</th>
                          <th className="px-4 sm:px-6 py-4 text-right">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border text-[14px]">
                        {pageRows.map((row) => {
                          const badge = getRiskLevelBadge(row.risk?.level);
                          return (
                            <tr
                              key={row.receipt_id}
                              onClick={() => navigate(`/receipts/${row.receipt_id}`)}
                              className="hover:bg-hover-background cursor-pointer transition-colors duration-150"
                            >
                              <td className="px-4 sm:px-6 py-4 font-semibold whitespace-nowrap">
                                <Link
                                  to={`/receipts/${row.receipt_id}`}
                                  onClick={(e) => e.stopPropagation()}
                                  className="hover:text-accent-hover dark:hover:text-accent focus-visible:outline-none focus-visible:underline"
                                >
                                  {row.merchant || 'Not found'}
                                </Link>
                              </td>
                              <td className="px-4 sm:px-6 py-4 text-text-secondary whitespace-nowrap">
                                {formatReceiptDate(row.date) || 'Not found'}
                              </td>
                              <td className="px-4 sm:px-6 py-4 text-text-secondary whitespace-nowrap">
                                {formatCurrency(row.total) || 'Not found'}
                              </td>
                              <td className="px-4 sm:px-6 py-4 text-right whitespace-nowrap">
                                <StatusPill label={badge.label} tone={badge.tone} />
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>

                  {totalPages > 1 && (
                    <div className="border-t border-border px-4 sm:px-6 py-3.5 flex items-center justify-between gap-3 text-[13px] text-text-secondary">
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
      </main>
    </div>
  );
}
