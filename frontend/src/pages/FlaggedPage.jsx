import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ClipboardCheck,
  Flag,
  HelpCircle,
  Loader2,
  RotateCcw,
  Search,
  ShieldAlert,
} from 'lucide-react';
import AppShell from '../components/AppShell';
import StatusPill from '../components/StatusPill';
import ErrorBanner from '../components/ErrorBanner';
import ReviewModal from '../components/ReviewModal';
import { getReceipts, reviewReceipt } from '../services/api';
import { formatMoney, formatReceiptDate, getFieldInfo } from '../utils/formatters';
import {
  getFlagReasonDisplay,
  getLowConfidenceFields,
  getReviewStatusBadge,
  getRiskLevelBadge,
  getStatusLabel,
} from '../utils/statusMappings';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';

function isFlaggedReceipt(item) {
  if (item?.review_status === 'approved' || item?.review_status === 'rejected') return true;
  const level = item?.risk?.level;
  if (level === 'HIGH_RISK' || level === 'REVIEW_REQUIRED') return true;
  if (item?.currency_needs_review || item?.receipt?.currency_needs_review) return true;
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

function areCoreChecklistItemsPassed(item) {
  const v = item?.verification || {};
  const arithmeticOk = !v.arithmetic?.status || v.arithmetic.status === 'PASS';
  const lineItemsOk = !v.line_items?.status || v.line_items.status === 'PASS';
  const reqOk = !v.required_fields?.status || v.required_fields.status === 'PASS';
  const dateOk = !v.date?.status || v.date.status === 'PASS';
  const exactOk = !v.duplicate?.exact_file?.status || v.duplicate.exact_file.status === 'CLEAR';
  const txOk = !v.duplicate?.transaction?.status || v.duplicate.transaction.status === 'CLEAR';
  const imgOk = !item?.tampering_analysis?.status || item.tampering_analysis.status === 'CLEAR';
  return arithmeticOk && lineItemsOk && reqOk && dateOk && exactOk && txOk && imgOk;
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

function formatReviewerLabel(reviewedBy, currentUser) {
  if (!reviewedBy) return 'reviewer';
  const matchesCurrent =
    currentUser &&
    (reviewedBy === currentUser.email ||
      reviewedBy === currentUser.displayName ||
      reviewedBy === currentUser.uid);
  return matchesCurrent ? 'you' : reviewedBy;
}

export default function FlaggedPage() {
  const { user } = useAuth();
  const { showToast } = useToast();

  const [receipts, setReceipts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [levelFilter, setLevelFilter] = useState('ALL');
  const [reviewTab, setReviewTab] = useState('pending'); // 'pending' | 'reviewed' | 'all'

  const [modalTarget, setModalTarget] = useState(null);
  const [submittingId, setSubmittingId] = useState(null);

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
      .map((row) => {
        const currency = row.currency ?? getFieldInfo(row.receipt?.currency).value ?? null;
        const currencySymbol = row.currency_symbol ?? row.receipt?.currency_symbol ?? null;
        const tamperingStatus = row.tampering_analysis?.status || null;
        const rawReasons = extractFlagReasons(row);
        const flagSignals = rawReasons.map((r) =>
          getFlagReasonDisplay(r, { tamperingStatus, breakdown: row.risk?.breakdown })
        );
        const lowConfFields = getLowConfidenceFields(row.receipt || row);
        return {
          receipt_id: row.receipt_id,
          merchant: row.merchant ?? getFieldInfo(row.receipt?.merchant).value ?? '',
          invoice_number:
            row.invoice_number ?? getFieldInfo(row.receipt?.invoice_number).value ?? '',
          date: row.date ?? getFieldInfo(row.receipt?.date).value ?? '',
          total: row.total ?? getFieldInfo(row.receipt?.total).value ?? null,
          currency,
          currencySymbol,
          currencyNeedsReview: Boolean(
            row.currency_needs_review ?? row.receipt?.currency_needs_review ?? !currency
          ),
          checklistAllPassed: areCoreChecklistItemsPassed(row),
          risk: row.risk || null,
          flagSignals,
          lowConfFields,
          review_status: row.review_status || null,
          reviewed_by: row.reviewed_by || null,
          reviewed_at: row.reviewed_at || null,
          review_note: row.review_note || null,
        };
      });
  }, [receipts]);

  // Stat cards count only pending items for Needs review / High risk, plus a Reviewed card
  const counts = useMemo(() => {
    let pending = 0;
    let high = 0;
    let review = 0;
    let reviewed = 0;

    flaggedRows.forEach((row) => {
      if (row.review_status === 'approved' || row.review_status === 'rejected') {
        reviewed += 1;
        return;
      }
      pending += 1;
      if (row.risk?.level === 'HIGH_RISK') high += 1;
      else review += 1;
    });

    return { pending, high, review, reviewed, all: flaggedRows.length };
  }, [flaggedRows]);

  const visibleRows = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    return flaggedRows.filter((row) => {
      const isReviewed = row.review_status === 'approved' || row.review_status === 'rejected';
      if (reviewTab === 'pending' && isReviewed) return false;
      if (reviewTab === 'reviewed' && !isReviewed) return false;

      if (levelFilter !== 'ALL' && row.risk?.level !== levelFilter) return false;
      if (!query) return true;
      return (
        String(row.merchant).toLowerCase().includes(query) ||
        String(row.invoice_number).toLowerCase().includes(query) ||
        String(row.receipt_id).toLowerCase().includes(query) ||
        row.flagSignals.some((s) => s.text.toLowerCase().includes(query))
      );
    });
  }, [flaggedRows, reviewTab, levelFilter, searchQuery]);

  async function applyReviewDecision(receiptId, decision, note = '') {
    const prevReceipts = receipts;
    const isUndo = decision === 'pending' || decision === null;
    const optimisticReview = isUndo
      ? {
          review_status: null,
          reviewed_by: null,
          reviewed_at: null,
          review_note: null,
        }
      : {
          review_status: decision,
          reviewed_by: user?.email || user?.displayName || user?.uid || 'you',
          reviewed_at: new Date().toISOString(),
          review_note: note?.trim() || null,
        };

    setSubmittingId(receiptId);
    setReceipts((curr) =>
      curr.map((item) =>
        item.receipt_id === receiptId ? { ...item, ...optimisticReview } : item
      )
    );

    try {
      const updated = await reviewReceipt(receiptId, decision, note);
      setReceipts((curr) =>
        curr.map((item) =>
          item.receipt_id === receiptId
            ? {
                ...item,
                review_status: updated.review_status ?? null,
                reviewed_by: updated.reviewed_by ?? null,
                reviewed_at: updated.reviewed_at ?? null,
                review_note: updated.review_note ?? null,
              }
            : item
        )
      );
      setModalTarget(null);
      if (isUndo) {
        showToast('Receipt reopened for review.');
      } else {
        showToast(
          decision === 'approved'
            ? 'Receipt marked as approved.'
            : 'Receipt marked as rejected.'
        );
      }
    } catch (err) {
      console.error('Failed to submit review decision:', err);
      setReceipts(prevReceipts);
      showToast(err?.message || 'Could not save review decision. Please try again.', 'error');
    } finally {
      setSubmittingId(null);
    }
  }

  const tabs = [
    { id: 'pending', label: 'Pending', count: counts.pending },
    { id: 'reviewed', label: 'Reviewed', count: counts.reviewed },
    { id: 'all', label: 'All', count: counts.all },
  ];

  return (
    <AppShell
      title="Flagged receipts"
      subtitle="Review receipts flagged by automated verification checks."
    >
      <div className="space-y-6">
        {/* Summary bar (Pending counts + Reviewed card) */}
        <div className="grid grid-cols-2 xl:grid-cols-4 gap-4 sm:gap-5">
          <div className="rs-card p-5 sm:p-6">
            <div className="flex items-center justify-between gap-3">
              <p className="text-[13px] font-medium text-muted">Flagged pending</p>
              <span className="h-9 w-9 rounded-[10px] bg-active-nav-bg text-active-nav-text flex items-center justify-center">
                <Flag className="h-4 w-4" aria-hidden="true" />
              </span>
            </div>
            {loading ? (
              <div className="mt-3 h-8 w-16 rounded-full bg-soft animate-pulse" />
            ) : (
              <p className="mt-3 text-[28px] font-extrabold tracking-[-0.025em] text-ink">
                {error ? 0 : counts.pending}
              </p>
            )}
          </div>

          <div className="rs-card p-5 sm:p-6">
            <div className="flex items-center justify-between gap-3">
              <p className="text-[13px] font-medium text-muted">{getStatusLabel('REVIEW_REQUIRED')}</p>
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
              <p className="text-[13px] font-medium text-muted">{getStatusLabel('HIGH_RISK')}</p>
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

          <div className="rs-card p-5 sm:p-6">
            <div className="flex items-center justify-between gap-3">
              <p className="text-[13px] font-medium text-muted">Reviewed</p>
              <span className="h-9 w-9 rounded-[10px] bg-[var(--success-bg)] text-[var(--success-text)] flex items-center justify-center">
                <ClipboardCheck className="h-4 w-4" aria-hidden="true" />
              </span>
            </div>
            {loading ? (
              <div className="mt-3 h-8 w-16 rounded-full bg-soft animate-pulse" />
            ) : (
              <p className="mt-3 text-[28px] font-extrabold tracking-[-0.025em] text-ink">
                {error ? 0 : counts.reviewed}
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
            {/* Filter Tabs + Search & Risk Level Filter */}
            <div className="rs-card p-4 sm:p-5 space-y-4">
              <div className="flex items-center justify-between gap-3 flex-wrap">
                <div
                  role="tablist"
                  aria-label="Review queue filter"
                  className="inline-flex rounded-[12px] bg-soft p-1 gap-1"
                >
                  {tabs.map((tab) => {
                    const active = reviewTab === tab.id;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        onClick={() => setReviewTab(tab.id)}
                        className={`inline-flex items-center gap-2 rounded-[10px] px-3.5 py-1.5 text-[13px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                          active
                            ? 'bg-card text-ink shadow-sm'
                            : 'text-muted hover:text-ink'
                        }`}
                      >
                        <span>{tab.label}</span>
                        <span className="rounded-full bg-soft px-2 py-0.5 text-[11px] font-bold text-muted">
                          {tab.count}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="flex flex-col sm:flex-row gap-3">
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
                    <option value="ALL">All risk levels</option>
                    <option value="LOW_RISK">{getStatusLabel('LOW_RISK')}</option>
                    <option value="REVIEW_REQUIRED">{getStatusLabel('REVIEW_REQUIRED')}</option>
                    <option value="HIGH_RISK">{getStatusLabel('HIGH_RISK')}</option>
                  </select>
                </div>
              </div>
            </div>

            {visibleRows.length === 0 ? (
              <div className="rs-card p-8 text-center">
                <h2 className="text-[17px] font-bold text-ink">
                  {reviewTab === 'pending'
                    ? 'No pending flagged receipts'
                    : reviewTab === 'reviewed'
                    ? 'No reviewed receipts yet'
                    : 'No matching flagged receipts'}
                </h2>
                <p className="mt-1 text-[14px] text-muted">
                  {reviewTab === 'pending' && counts.reviewed > 0
                    ? 'All flagged receipts have been reviewed. Switch to Reviewed or All to inspect decisions.'
                    : 'Try switching tabs or clearing your search and filter.'}
                </p>
                {(searchQuery || levelFilter !== 'ALL') && (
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
                )}
              </div>
            ) : (
              <div className="space-y-4">
                {visibleRows.map((item) => {
                  const riskBadge = getRiskLevelBadge(item.risk?.level);
                  const reviewBadge = getReviewStatusBadge(item.review_status);
                  const isReviewed = Boolean(reviewBadge);
                  const isSubmitting = submittingId === item.receipt_id;
                  const hasScore =
                    item.risk?.score !== null && item.risk?.score !== undefined;

                  return (
                    <article
                      key={item.receipt_id}
                      className="rs-card p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-5"
                    >
                      <div className="min-w-0 flex-1 space-y-3">
                        <div className="flex items-center gap-2.5 flex-wrap">
                          <h2 className="text-[17px] font-bold text-ink truncate">
                            {item.merchant || 'Not found'}
                          </h2>
                          {reviewBadge ? (
                            <StatusPill label={reviewBadge.label} tone={reviewBadge.tone} showIcon />
                          ) : (
                            <StatusPill label={riskBadge.label} tone={riskBadge.tone} showIcon />
                          )}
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
                              {formatMoney(item.total, item.currency, {
                                includeCode: Boolean(item.currency),
                                printedSymbol: item.currencySymbol,
                              }) || 'Not found'}
                            </strong>
                          </span>
                          {item.currencyNeedsReview && (
                            <StatusPill label="Currency unconfirmed" tone="amber" showIcon />
                          )}
                          <span className="font-mono text-[12px]">ID: {item.receipt_id}</span>
                        </div>

                        {isReviewed && (
                          <div className="rounded-[12px] border border-line bg-soft/60 px-3.5 py-2 text-[13px] text-ink">
                            <span className="font-medium">
                              Reviewed by {formatReviewerLabel(item.reviewed_by, user)}
                              {item.reviewed_at
                                ? ` on ${formatReceiptDate(item.reviewed_at)}`
                                : ''}
                            </span>
                            {item.review_note && (
                              <span className="text-muted"> — {item.review_note}</span>
                            )}
                          </div>
                        )}

                        {/* Why flagged section */}
                        <div className="rounded-[12px] border border-line bg-bg/60 p-3.5 space-y-2">
                          <div className="flex items-center justify-between gap-2 flex-wrap">
                            <span className="text-[12px] font-semibold uppercase tracking-wide text-muted">
                              Why flagged
                            </span>
                            {item.checklistAllPassed ? (
                              <span className="inline-flex items-center gap-1 rounded-full bg-[var(--success-bg)] text-[var(--success-text)] px-2.5 py-0.5 text-[11px] font-semibold">
                                <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                                Checklist: all passed
                              </span>
                            ) : (
                              <span className="text-[11px] font-medium text-muted">
                                Checklist includes items needing confirmation
                              </span>
                            )}
                          </div>

                          {item.flagSignals.length > 0 ? (
                            <ul className="space-y-1.5">
                              {item.flagSignals.map((sig, idx) => (
                                <li
                                  key={`${item.receipt_id}-sig-${idx}`}
                                  className="flex items-start gap-2 text-[13px] text-ink"
                                >
                                  <span
                                    className="mt-1.5 h-1.5 w-1.5 rounded-full bg-[var(--dot-amber)] shrink-0"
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
                                  <span
                                    title={sig.tooltip}
                                    aria-label={sig.tooltip}
                                    className="text-muted hover:text-ink shrink-0 mt-0.5 cursor-help"
                                  >
                                    <HelpCircle className="h-3.5 w-3.5" aria-hidden="true" />
                                  </span>
                                </li>
                              ))}
                            </ul>
                          ) : (
                            <p className="text-[13px] text-muted">
                              Open receipt details to inspect verification signals.
                            </p>
                          )}

                          {item.lowConfFields.length > 0 && (
                            <div className="pt-1 flex items-center gap-2 flex-wrap text-[12px]">
                              <span className="text-muted font-medium">Low OCR confidence:</span>
                              {item.lowConfFields.map((f) => (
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
                      </div>

                      <div className="shrink-0 flex items-center gap-2.5 flex-wrap">
                        {isReviewed ? (
                          <button
                            type="button"
                            disabled={isSubmitting}
                            onClick={() => applyReviewDecision(item.receipt_id, 'pending')}
                            className="rs-btn-secondary !py-2.5 !px-4 text-[13px]"
                          >
                            {isSubmitting ? (
                              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                            ) : (
                              <RotateCcw className="h-4 w-4" aria-hidden="true" />
                            )}
                            Undo review
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={isSubmitting}
                            onClick={() => setModalTarget(item)}
                            className="rs-btn-primary !py-2.5 !px-4 text-[13px]"
                          >
                            {isSubmitting ? (
                              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                            ) : (
                              <ClipboardCheck className="h-4 w-4" aria-hidden="true" />
                            )}
                            Mark as reviewed
                          </button>
                        )}
                        <Link
                          to={`/receipts/${item.receipt_id}`}
                          className="rs-btn-secondary !py-2.5 !px-4 text-[13px]"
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

      <ReviewModal
        open={Boolean(modalTarget)}
        merchantLabel={modalTarget?.merchant || modalTarget?.receipt_id}
        submitting={Boolean(submittingId)}
        onClose={() => setModalTarget(null)}
        onSubmit={(decision, note) => {
          if (modalTarget) {
            applyReviewDecision(modalTarget.receipt_id, decision, note);
          }
        }}
      />
    </AppShell>
  );
}
