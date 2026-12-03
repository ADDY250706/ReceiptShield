import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Flag,
  Search,
  ShieldAlert,
} from 'lucide-react';
import AppShell from '../components/AppShell';
import StatusPill from '../components/StatusPill';
import ErrorBanner from '../components/ErrorBanner';
import { getReceipts } from '../services/api';
import { formatCurrency, formatReceiptDate, getFieldInfo } from '../utils/formatters';
import { getRiskLevelBadge } from '../utils/statusMappings';

function isFlaggedReceipt(item) {
  const level = item?.risk?.level;
  if (level === 'HIGH_RISK' || level === 'REVIEW_REQUIRED') return true;
  if (item?.tampering_analysis?.status === 'REVIEW_REQUIRED') return true;
  if (item?.verification?.arithmetic?.status === 'MISMATCH') return true;
  const dup = item?.verification?.duplicate;
  if (dup) {
    const statuses = [
      dup.exact_file?.status,
      dup.visual_similarity?.status,
      dup.transaction?.status,
    ];
    if (statuses.includes('MATCH') || statuses.includes('POTENTIAL_MATCH')) return true;
  }
  return false;
}

function extractFlagReasons(item) {
  const reasons = [];
  if (Array.isArray(item?.risk?.reasons)) {
    item.risk.reasons.forEach((r) => {
      if (typeof r === 'string' && r.trim()) reasons.push(r.trim());
    });
  }
  if (reasons.length === 0 && item?.verification?.arithmetic?.status === 'MISMATCH') {
    reasons.push(
      item.verification.arithmetic.message || 'Calculated total differs from printed total.'
    );
  }
  if (reasons.length === 0 && Array.isArray(item?.tampering_analysis?.indicators)) {
    item.tampering_analysis.indicators.forEach((ind) => {
      if (ind?.description) reasons.push(ind.description);
    });
  }
  return reasons;
}

export default function FlaggedPage() {
  const [receipts, setReceipts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [levelFilter, setLevelFilter] = useState('ALL');

  const loadFlagged = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const items = await getReceipts();
      setReceipts(items);
    } catch (err) {
      console.error('Failed to load flagged receipts:', err);
      setError({
        title: 'Unable to load flagged receipts',
        message:
          err?.status === 404
            ? 'The receipt history endpoint (/api/receipts) is not available on the server.'
            : 'We could not reach the verification service right now. Please try again.',
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadFlagged();
  }, [loadFlagged]);

  const flaggedRows = useMemo(() => {
    return receipts
      .filter(isFlaggedReceipt)
      .map((row) => ({
        receipt_id: row.receipt_id,
        merchant: row.merchant ?? getFieldInfo(row.receipt?.merchant).value ?? '',
        invoice_number:
          row.invoice_number ?? getFieldInfo(row.receipt?.invoice_number).value ?? '',
        date: row.date ?? getFieldInfo(row.receipt?.date).value ?? '',
        total: row.total ?? getFieldInfo(row.receipt?.total).value ?? null,
        risk: row.risk || null,
        reasons: extractFlagReasons(row),
      }));
  }, [receipts]);

  const counts = useMemo(() => {
    let high = 0;
    let review = 0;
    flaggedRows.forEach((row) => {
      if (row.risk?.level === 'HIGH_RISK') high += 1;
      else review += 1;
    });
    return { total: flaggedRows.length, high, review };
  }, [flaggedRows]);

  const visibleRows = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    return flaggedRows.filter((row) => {
      if (levelFilter !== 'ALL' && row.risk?.level !== levelFilter) return false;
      if (!query) return true;
      return (
        String(row.merchant).toLowerCase().includes(query) ||
        String(row.invoice_number).toLowerCase().includes(query) ||
        String(row.receipt_id).toLowerCase().includes(query) ||
        row.reasons.some((r) => r.toLowerCase().includes(query))
      );
    });
  }, [flaggedRows, levelFilter, searchQuery]);

  return (
    <AppShell
      title="Flagged receipts"
      subtitle="Receipts marked for review or high risk by backend verification checks."
    >
      <div className="space-y-6">
        {/* Summary bar */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 sm:gap-5">
          <div className="rs-card p-5 sm:p-6">
            <div className="flex items-center justify-between gap-3">
              <p className="text-[13px] font-medium text-muted">Flagged total</p>
              <span className="h-9 w-9 rounded-[10px] bg-active-nav-bg text-active-nav-text flex items-center justify-center">
                <Flag className="h-4 w-4" aria-hidden="true" />
              </span>
            </div>
            {loading ? (
              <div className="mt-3 h-8 w-16 rounded-full bg-soft animate-pulse" />
            ) : (
              <p className="mt-3 text-[28px] font-extrabold tracking-[-0.025em] text-ink">
                {error ? 0 : counts.total}
              </p>
            )}
          </div>

          <div className="rs-card p-5 sm:p-6">
            <div className="flex items-center justify-between gap-3">
              <p className="text-[13px] font-medium text-muted">Needs review</p>
              <span className="h-9 w-9 rounded-[10px] bg-[var(--warning-bg)] text-[var(--warning-text)] flex items-center justify-center">
                <AlertTriangle className="h-4 w-4" aria-hidden="true" />
              </span>
            </div>
            {loading ? (
              <div className="mt-3 h-8 w-16 rounded-full bg-soft animate-pulse" />
            ) : (
              <p className="mt-3 text-[28px] font-extrabold tracking-[-0.025em] text-ink">
                {error ? 0 : counts.review}
              </p>
            )}
          </div>

          <div className="rs-card p-5 sm:p-6">
            <div className="flex items-center justify-between gap-3">
              <p className="text-[13px] font-medium text-muted">High risk</p>
              <span className="h-9 w-9 rounded-[10px] bg-[var(--danger-bg)] text-[var(--danger-text)] flex items-center justify-center">
                <ShieldAlert className="h-4 w-4" aria-hidden="true" />
              </span>
            </div>
            {loading ? (
              <div className="mt-3 h-8 w-16 rounded-full bg-soft animate-pulse" />
            ) : (
              <p className="mt-3 text-[28px] font-extrabold tracking-[-0.025em] text-ink">
                {error ? 0 : counts.high}
              </p>
            )}
          </div>
        </div>

        {error ? (
          <ErrorBanner
            title={error.title}
            message={error.message}
            onRetry={loadFlagged}
          />
        ) : loading ? (
          <div className="space-y-4" aria-label="Loading flagged receipts">
            {[1, 2, 3].map((row) => (
              <div key={row} className="rs-card p-6 h-32 animate-pulse" />
            ))}
          </div>
        ) : flaggedRows.length === 0 ? (
          <div className="rs-card p-10 text-center">
            <div className="mx-auto h-12 w-12 rounded-full bg-[var(--success-bg)] text-[var(--success-text)] flex items-center justify-center">
              <CheckCircle2 className="h-6 w-6" aria-hidden="true" />
            </div>
            <h2 className="mt-4 text-[18px] font-bold text-ink">No flagged receipts</h2>
            <p className="mt-1.5 text-[14px] text-muted max-w-[440px] mx-auto">
              {receipts.length === 0
                ? 'No receipts have been checked yet. Upload a receipt to see verification results.'
                : 'None of your checked receipts were flagged for review or high risk.'}
            </p>
            <div className="mt-6 flex items-center justify-center gap-3 flex-wrap">
              <Link to="/upload" className="rs-btn-primary">
                Upload a receipt
              </Link>
              {receipts.length > 0 && (
                <Link to="/receipts" className="rs-btn-secondary">
                  View all receipts
                </Link>
              )}
            </div>
          </div>
        ) : (
          <>
            {/* Search & Filter */}
            <div className="rs-card p-4 sm:p-5 flex flex-col sm:flex-row gap-3">
              <div className="relative flex-1">
                <Search
                  className="h-4 w-4 text-muted absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                  aria-hidden="true"
                />
                <label htmlFor="flagged-search" className="sr-only">
                  Search flagged receipts
                </label>
                <input
                  id="flagged-search"
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search merchant, receipt ID, or flag reason..."
                  className="rs-input !pl-10"
                />
              </div>
              <div>
                <label htmlFor="flagged-level-filter" className="sr-only">
                  Filter by risk level
                </label>
                <select
                  id="flagged-level-filter"
                  value={levelFilter}
                  onChange={(e) => setLevelFilter(e.target.value)}
                  className="rs-input !w-auto min-w-[165px]"
                >
                  <option value="ALL">All flagged</option>
                  <option value="REVIEW_REQUIRED">Needs review</option>
                  <option value="HIGH_RISK">High risk</option>
                </select>
              </div>
            </div>

            {visibleRows.length === 0 ? (
              <div className="rs-card p-8 text-center">
                <h2 className="text-[17px] font-bold text-ink">No matching flagged receipts</h2>
                <p className="mt-1 text-[14px] text-muted">
                  Try clearing your search or status filter.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    setLevelFilter('ALL');
                  }}
                  className="mt-4 rs-btn-secondary !py-2 !px-4 text-[13px]"
                >
                  Clear filters
                </button>
              </div>
            ) : (
              <div className="space-y-4">
                {visibleRows.map((item) => {
                  const badge = getRiskLevelBadge(item.risk?.level);
                  const hasScore =
                    item.risk?.score !== null && item.risk?.score !== undefined;

                  return (
                    <article
                      key={item.receipt_id}
                      className="rs-card p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-5"
                    >
                      <div className="min-w-0 flex-1 space-y-2.5">
                        <div className="flex items-center gap-3 flex-wrap">
                          <h2 className="text-[17px] font-bold text-ink truncate">
                            {item.merchant || 'Not found'}
                          </h2>
                          <StatusPill label={badge.label} tone={badge.tone} showIcon />
                          {hasScore && (
                            <span className="inline-flex items-center rounded-full bg-soft px-3 py-1 text-[12px] font-semibold text-ink">
                              Risk score: {item.risk.score} / 100
                            </span>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-[13px] text-muted">
                          <span>
                            Date:{' '}
                            <strong className="font-medium text-ink">
                              {formatReceiptDate(item.date) || 'Not found'}
                            </strong>
                          </span>
                          <span>
                            Amount:{' '}
                            <strong className="font-medium text-ink">
                              {formatCurrency(item.total) || 'Not found'}
                            </strong>
                          </span>
                          <span className="font-mono text-[12px]">ID: {item.receipt_id}</span>
                        </div>

                        {item.reasons.length > 0 ? (
                          <ul className="space-y-1 pt-1">
                            {item.reasons.map((reason, idx) => (
                              <li
                                key={`${item.receipt_id}-reason-${idx}`}
                                className="flex items-start gap-2 text-[13px] text-ink"
                              >
                                <span
                                  className="mt-1.5 h-1.5 w-1.5 rounded-full bg-[var(--dot-amber)] shrink-0"
                                  aria-hidden="true"
                                />
                                <span>{reason}</span>
                              </li>
                            ))}
                          </ul>
                        ) : (
                          <p className="text-[13px] text-muted pt-1">
                            Open receipt details to review full verification signals.
                          </p>
                        )}
                      </div>

                      <div className="shrink-0 flex items-center gap-3">
                        <Link
                          to={`/receipts/${item.receipt_id}`}
                          className="rs-btn-secondary !py-2.5 !px-4 text-[14px]"
                        >
                          View details
                          <ArrowRight className="h-4 w-4" aria-hidden="true" />
                        </Link>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </>
        )}
      </div>
    </AppShell>
  );
}
