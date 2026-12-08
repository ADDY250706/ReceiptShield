import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  CopyCheck,
  Loader2,
  RotateCcw,
  Search,
  ShieldAlert,
} from 'lucide-react';
import AppShell from '../components/AppShell';
import StatusPill from '../components/StatusPill';
import ErrorBanner from '../components/ErrorBanner';
import DecisionModal from '../components/DecisionModal';
import DecisionStatusBadges from '../components/DecisionStatusBadges';
import { ReceiptDates, ReviewedByLine } from '../components/ReceiptDates';
import DuplicateCompareCard from '../components/DuplicateCompareCard';
import DuplicateDecisionModal from '../components/DuplicateDecisionModal';
import {
  getDashboardStats,
  getReceipts,
  restoreReceipt,
  submitDuplicateDecision,
  submitReceiptDecision,
  undoDuplicateDecision,
  undoReceiptDecision,
} from '../services/api';
import { formatMoney, getFieldInfo } from '../utils/formatters';
import { formatReviewedDateShort } from '../utils/formatDate';
import {
  DUPLICATE_UNAVAILABLE_MESSAGE,
  getDisplayReceiptSummary,
  isMissingDuplicateEndpointError,
  normalizeDuplicateInfo,
} from '../utils/duplicateHelpers';
import {
  extractReceiptDecision,
  formatActorName,
  getFlagReasonDisplay,
  getLowConfidenceFields,
  isMissingDecisionEndpointError,
} from '../utils/statusMappings';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';

const UNAVAILABLE_DECISION_MSG = 'Not available on the server yet';

export default function FlaggedPage() {
  const { user } = useAuth();
  const { showToast } = useToast();

  const [receipts, setReceipts] = useState([]);
  const [stats, setStats] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [activeTab, setActiveTab] = useState('needs_review'); // 'passed' | 'needs_review' | 'rejected' | 'all'
  const [duplicatesOnly, setDuplicatesOnly] = useState(false);

  const [decisionModal, setDecisionModal] = useState({
    open: false,
    mode: 'approved',
    item: null,
    noteRequired: false,
  });
  const [decisionSubmittingId, setDecisionSubmittingId] = useState(null);
  const [decisionActionKey, setDecisionActionKey] = useState({}); // { [id]: 'approve'|'reject'|'reopen'|'undo' }
  const [decisionModalError, setDecisionModalError] = useState('');
  const [cardErrors, setCardErrors] = useState({});

  const [dupModalState, setDupModalState] = useState({
    open: false,
    mode: 'confirm_duplicate',
    item: null,
    match: null,
  });
  const [dupSubmittingId, setDupSubmittingId] = useState(null);
  const [dupLoadingAction, setDupLoadingAction] = useState({});
  const [dupErrors, setDupErrors] = useState({});
  const [dupModalError, setDupModalError] = useState('');
  const [restoringMatchId, setRestoringMatchId] = useState(null);

  const loadData = useCallback(async ({ silent = false } = {}) => {
    if (!silent) setLoading(true);
    setError(null);
    try {
      const [itemsRes, statsRes] = await Promise.all([
        getReceipts(),
        getDashboardStats(),
      ]);
      setReceipts(Array.isArray(itemsRes) ? itemsRes : []);
      setStats(statsRes || null);
    } catch (err) {
      console.error('Failed to load review queue:', err);
      if (!silent) {
        setError({
          title: 'Unable to load receipts',
          message:
            err?.status === 404
              ? 'The review queue endpoints are not available on the server yet.'
              : err?.message || 'We could not reach the verification service right now.',
        });
      }
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  // Clear duplicates-only filter chip when switching away from Needs review / Rejected
  useEffect(() => {
    if (activeTab !== 'needs_review' && activeTab !== 'rejected') {
      setDuplicatesOnly(false);
    }
  }, [activeTab]);

  const receiptsById = useMemo(() => {
    const map = new Map();
    receipts.forEach((r) => {
      if (r?.receipt_id) map.set(r.receipt_id, r);
    });
    return map;
  }, [receipts]);

  const rows = useMemo(() => {
    return receipts.map((row) => {
      const currency = row.currency ?? getFieldInfo(row.receipt?.currency).value ?? null;
      const currencySymbol = row.currency_symbol ?? row.receipt?.currency_symbol ?? null;
      const tamperingStatus = row.tampering_analysis?.status || null;
      const decisionInfo = extractReceiptDecision(row);
      const duplicateInfo = normalizeDuplicateInfo(row, receiptsById);
      const summary = getDisplayReceiptSummary(row);
      const lowConfFields = getLowConfidenceFields(row.receipt || row);

      const reasonsList =
        decisionInfo.decisionReasons.length > 0
          ? decisionInfo.decisionReasons.map((r) => {
              const disp = getFlagReasonDisplay(r.reason, {
                tamperingStatus,
                reasonKey: r.key,
                deletedAt: r.deleted_at,
              });
              return {
                text: disp.text,
                points: r.points,
                key: r.key,
                tooltip: disp.tooltip,
              };
            })
          : (Array.isArray(row.risk?.reasons) ? row.risk.reasons : []).map((txt) =>
              getFlagReasonDisplay(txt, {
                tamperingStatus,
                breakdown: row.risk?.breakdown,
              })
            );

      return {
        receipt_id: row.receipt_id,
        raw: row,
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
        risk: row.risk || null,
        reasonsList,
        lowConfFields,
        duplicateInfo,
        decisionInfo,
        summary,
      };
    });
  }, [receipts, receiptsById]);

  const visibleRows = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    return rows.filter((row) => {
      const dec = row.decisionInfo.finalDecision;
      if (activeTab === 'passed' && dec !== 'passed') return false;
      if (activeTab === 'needs_review' && dec !== 'needs_review') return false;
      if (activeTab === 'rejected' && dec !== 'rejected') return false;

      if (duplicatesOnly) {
        const isDup =
          activeTab === 'needs_review'
            ? row.duplicateInfo.isUnresolved
            : row.duplicateInfo.isConfirmedDuplicate || Boolean(row.decisionInfo.duplicateOf);
        if (!isDup) return false;
      }

      if (!query) return true;
      return (
        String(row.merchant).toLowerCase().includes(query) ||
        String(row.invoice_number).toLowerCase().includes(query) ||
        String(row.receipt_id).toLowerCase().includes(query) ||
        row.reasonsList.some((r) => String(r.text || '').toLowerCase().includes(query))
      );
    });
  }, [rows, activeTab, duplicatesOnly, searchQuery]);

  async function handleUndoDecision(receiptId) {
    setDecisionSubmittingId(receiptId);
    setDecisionActionKey((prev) => ({ ...prev, [receiptId]: 'undo' }));
    setCardErrors((prev) => ({ ...prev, [receiptId]: '' }));
    try {
      await undoReceiptDecision(receiptId);
      await loadData({ silent: true });
      showToast('Decision undone.');
    } catch (err) {
      console.error('Failed to undo decision:', err);
      const msg = isMissingDecisionEndpointError(err)
        ? UNAVAILABLE_DECISION_MSG
        : err?.message || 'Could not undo decision right now.';
      setCardErrors((prev) => ({ ...prev, [receiptId]: msg }));
      showToast(msg, 'error');
    } finally {
      setDecisionSubmittingId(null);
      setDecisionActionKey((prev) => ({ ...prev, [receiptId]: null }));
    }
  }

  async function handleSubmitDecision(receiptId, { decision, note = '' }) {
    const key =
      decision === 'approved' ? 'approve' : decision === 'rejected' ? 'reject' : 'reopen';
    setDecisionSubmittingId(receiptId);
    setDecisionActionKey((prev) => ({ ...prev, [receiptId]: key }));
    setDecisionModalError('');
    setCardErrors((prev) => ({ ...prev, [receiptId]: '' }));

    try {
      await submitReceiptDecision(receiptId, { decision, note });
      await loadData({ silent: true });
      setDecisionModal({ open: false, mode: 'approved', item: null, noteRequired: false });

      const msg =
        decision === 'approved'
          ? 'Receipt approved.'
          : decision === 'rejected'
          ? 'Receipt rejected.'
          : 'Receipt reopened for review.';
      showToast(msg, 'success', {
        duration: 10000,
        actionLabel: 'Undo',
        onAction: () => handleUndoDecision(receiptId),
      });
    } catch (err) {
      console.error('Failed to save decision:', err);
      if (isMissingDecisionEndpointError(err)) {
        setDecisionModal({ open: false, mode: 'approved', item: null, noteRequired: false });
        showToast(UNAVAILABLE_DECISION_MSG, 'error');
      } else {
        const msg = err?.message || 'Could not save decision right now.';
        if (decisionModal.open) {
          setDecisionModalError(msg);
        } else {
          setCardErrors((prev) => ({ ...prev, [receiptId]: msg }));
          showToast(msg, 'error');
        }
      }
    } finally {
      setDecisionSubmittingId(null);
      setDecisionActionKey((prev) => ({ ...prev, [receiptId]: null }));
    }
  }

  async function handleUndoDuplicateDecision(receiptId) {
    setDupSubmittingId(receiptId);
    setDupLoadingAction((prev) => ({ ...prev, [receiptId]: 'undo' }));
    setDupErrors((prev) => ({ ...prev, [receiptId]: '' }));
    try {
      await undoDuplicateDecision(receiptId);
      await loadData({ silent: true });
      showToast('Duplicate decision undone.');
    } catch (err) {
      console.error('Failed to undo duplicate decision:', err);
      if (isMissingDuplicateEndpointError(err)) {
        showToast(DUPLICATE_UNAVAILABLE_MESSAGE, 'error');
      } else {
        const msg = err?.message || 'Could not undo duplicate decision right now.';
        setDupErrors((prev) => ({ ...prev, [receiptId]: msg }));
        showToast(msg, 'error');
      }
    } finally {
      setDupSubmittingId(null);
      setDupLoadingAction((prev) => ({ ...prev, [receiptId]: null }));
    }
  }

  async function handleDuplicateDecisionSubmit({ decision, original_id, note }) {
    const targetItem = dupModalState.item;
    if (!targetItem) return;
    const receiptId = targetItem.receipt_id;
    const actionKey = decision === 'duplicate' ? 'confirm' : 'dismiss';

    setDupSubmittingId(receiptId);
    setDupLoadingAction((prev) => ({ ...prev, [receiptId]: actionKey }));
    setDupModalError('');
    setDupErrors((prev) => ({ ...prev, [receiptId]: '' }));

    try {
      await submitDuplicateDecision(receiptId, {
        decision,
        original_id: decision === 'duplicate' ? original_id : original_id || null,
        note,
      });
      await loadData({ silent: true });
      setDupModalState({ open: false, mode: 'confirm_duplicate', item: null, match: null });

      if (decision === 'duplicate') {
        const shortOrig = original_id ? `#${String(original_id).slice(0, 6)}` : '';
        showToast(
          shortOrig ? `Rejected as duplicate of ${shortOrig}.` : 'Marked as duplicate.',
          'success',
          {
            duration: 10000,
            actionLabel: 'Undo',
            onAction: () => handleUndoDuplicateDecision(receiptId),
          }
        );
      } else {
        showToast('Marked as not a duplicate.', 'success', {
          duration: 10000,
          actionLabel: 'Undo',
          onAction: () => handleUndoDuplicateDecision(receiptId),
        });
      }
    } catch (err) {
      console.error('Failed to submit duplicate decision:', err);
      if (isMissingDuplicateEndpointError(err)) {
        setDupModalState({ open: false, mode: 'confirm_duplicate', item: null, match: null });
        showToast(DUPLICATE_UNAVAILABLE_MESSAGE, 'error');
      } else {
        setDupModalError(
          err?.message || 'Could not save duplicate decision. Please try again.'
        );
      }
    } finally {
      setDupSubmittingId(null);
      setDupLoadingAction((prev) => ({ ...prev, [receiptId]: null }));
    }
  }

  // Backend counts strictly from stats (never recomputed locally)
  const passedCount = stats?.passed ?? null;
  const needsReviewCount = stats?.needs_review ?? null;
  const rejectedCount = stats?.rejected ?? null;
  const pendingDupCount = stats?.pending_duplicates ?? 0;
  const rejectedDupCount = stats?.rejected_as_duplicate ?? stats?.confirmed_duplicates ?? 0;
  const totalDuplicatesCount = stats ? pendingDupCount + rejectedDupCount : null;
  const allCount = stats
    ? Number(passedCount ?? 0) + Number(needsReviewCount ?? 0) + Number(rejectedCount ?? 0)
    : null;

  const tabs = [
    { id: 'passed', label: 'Passed', count: passedCount },
    { id: 'needs_review', label: 'Needs review', count: needsReviewCount },
    { id: 'rejected', label: 'Rejected', count: rejectedCount },
    { id: 'all', label: 'All', count: allCount },
  ];

  const statCards = [
    {
      label: 'Passed',
      value: passedCount ?? '—',
      icon: CheckCircle2,
      tileClass: 'bg-[var(--success-bg)] text-[var(--success-text)]',
    },
    {
      label: 'Needs review',
      value: needsReviewCount ?? '—',
      icon: AlertTriangle,
      tileClass: 'bg-[var(--warning-bg)] text-[var(--warning-text)]',
    },
    {
      label: 'Rejected',
      value: rejectedCount ?? '—',
      icon: ShieldAlert,
      tileClass: 'bg-[var(--danger-bg)] text-[var(--danger-text)]',
    },
    {
      label: 'Duplicates',
      value: totalDuplicatesCount ?? '—',
      sub: stats ? `${pendingDupCount} pending · ${rejectedDupCount} confirmed` : null,
      icon: CopyCheck,
      tileClass: 'bg-[var(--warning-bg)] text-[var(--warning-text)]',
    },
  ];

  return (
    <AppShell
      title="Flagged & review queue"
      subtitle="Automatic decisions evaluated on the server. Review exceptions, duplicates, and overrides."
    >
      <div className="space-y-6">
        {stats?.shadow_mode && (
          <div className="rounded-[14px] border border-line bg-soft px-4 py-3 text-[13px] text-ink">
            <strong>Shadow mode active:</strong> The server records recommended automatic decisions while keeping new receipts in <strong>Needs review</strong> for human sign-off.
          </div>
        )}

        {/* Backend-sourced Stat Cards */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 sm:gap-5">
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
                  <>
                    <p className="mt-3 text-[28px] font-extrabold tracking-[-0.025em] text-ink">
                      {error ? '—' : card.value}
                    </p>
                    {card.sub && (
                      <p className="mt-1 text-[12px] text-muted">{card.sub}</p>
                    )}
                  </>
                )}
              </div>
            );
          })}
        </div>

        {error ? (
          <ErrorBanner title={error.title} message={error.message} onRetry={() => loadData()} />
        ) : loading ? (
          <div className="space-y-4" aria-label="Loading receipts">
            {[1, 2, 3].map((row) => (
              <div key={row} className="rs-card p-6 h-32 animate-pulse" />
            ))}
          </div>
        ) : (
          <>
            {/* Navigation Tabs + Duplicates Filter Chip + Search */}
            <div className="rs-card p-4 sm:p-5 space-y-4">
              <div className="flex items-center justify-between gap-3 flex-wrap">
                <div
                  role="tablist"
                  aria-label="Decision status filter"
                  className="inline-flex flex-wrap rounded-[12px] bg-soft p-1 gap-1"
                >
                  {tabs.map((tab) => {
                    const active = activeTab === tab.id;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        onClick={() => setActiveTab(tab.id)}
                        className={`inline-flex items-center gap-2 rounded-[10px] px-3.5 py-1.5 text-[13px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                          active ? 'bg-card text-ink shadow-sm' : 'text-muted hover:text-ink'
                        }`}
                      >
                        <span>{tab.label}</span>
                        {tab.count !== null && tab.count !== undefined && (
                          <span className="rounded-full bg-soft px-2 py-0.5 text-[11px] font-bold text-muted">
                            {tab.count}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>

                {(activeTab === 'needs_review' || activeTab === 'rejected') && (
                  <button
                    type="button"
                    aria-pressed={duplicatesOnly}
                    onClick={() => setDuplicatesOnly((v) => !v)}
                    className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-[12px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                      duplicatesOnly
                        ? 'border-[var(--dot-amber)] bg-[var(--warning-bg)] text-[var(--warning-text)]'
                        : 'border-line bg-card text-muted hover:text-ink hover:bg-soft'
                    }`}
                  >
                    <CopyCheck className="h-3.5 w-3.5" aria-hidden="true" />
                    Duplicates only
                  </button>
                )}
              </div>

              <div className="relative">
                <Search
                  className="h-4 w-4 text-muted absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                  aria-hidden="true"
                />
                <label htmlFor="flagged-search" className="sr-only">
                  Search receipts
                </label>
                <input
                  id="flagged-search"
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search merchant, receipt ID, or decision reason..."
                  className="rs-input !pl-10"
                />
              </div>
            </div>

            {visibleRows.length === 0 ? (
              <div className="rs-card p-8 text-center">
                <h2 className="text-[17px] font-bold text-ink">
                  {activeTab === 'needs_review'
                    ? 'Nothing waiting for review'
                    : activeTab === 'passed'
                    ? 'No passed receipts yet'
                    : activeTab === 'rejected'
                    ? 'No rejected receipts'
                    : 'No receipts yet'}
                </h2>
                <p className="mt-1 text-[14px] text-muted">
                  {duplicatesOnly
                    ? 'No duplicate matches in this tab.'
                    : searchQuery
                    ? 'Try clearing your search query.'
                    : 'Switch tabs or upload a new receipt.'}
                </p>
                {(searchQuery || duplicatesOnly) && (
                  <button
                    type="button"
                    onClick={() => {
                      setSearchQuery('');
                      setDuplicatesOnly(false);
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
                  const { decisionInfo, duplicateInfo } = item;
                  const finalDec = decisionInfo.finalDecision;
                  const isBusy = decisionSubmittingId === item.receipt_id;
                  const activeAction = decisionActionKey[item.receipt_id] || null;
                  const approveBlockedByDuplicate = duplicateInfo.isUnresolved;
                  const showDuplicateBlock =
                    duplicateInfo.matches.length > 0 ||
                    duplicateInfo.isConfirmedDuplicate ||
                    duplicateInfo.isNotDuplicate;
                  const hasScore =
                    item.risk?.score !== null && item.risk?.score !== undefined;
                  const actorName = formatActorName(decisionInfo.decidedBy, user);
                  const dateLabel = decisionInfo.decidedAt
                    ? formatReviewedDateShort(decisionInfo.decidedAt)
                    : '';

                  let lifecycleNote = '';
                  if (decisionInfo.isOverridden) {
                    lifecycleNote = `Overridden by ${actorName}${dateLabel ? ` on ${dateLabel}` : ''}`;
                  } else if (finalDec === 'passed' && decisionInfo.decisionSource === 'system') {
                    lifecycleNote = 'Passed automatically';
                  } else if (finalDec === 'rejected' && decisionInfo.decisionSource === 'system') {
                    lifecycleNote = 'Rejected automatically';
                  } else if (decisionInfo.decisionSource === 'user') {
                    lifecycleNote = `${
                      finalDec === 'passed'
                        ? 'Approved'
                        : finalDec === 'rejected'
                        ? 'Rejected'
                        : 'Reopened'
                    } by ${actorName}${dateLabel ? ` on ${dateLabel}` : ''}`;
                  }

                  return (
                    <article key={item.receipt_id} className="rs-card p-6 flex flex-col gap-5">
                      <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-5">
                        <div className="min-w-0 flex-1 space-y-3">
                          <div className="flex items-center gap-2.5 flex-wrap">
                            <h2 className="text-[17px] font-bold text-ink truncate">
                              {item.merchant || 'Not found'}
                            </h2>
                            <DecisionStatusBadges decisionInfo={decisionInfo} currentUser={user} />
                            {hasScore && (
                              <span className="inline-flex items-center rounded-full bg-soft px-3 py-1 text-[12px] font-semibold text-ink">
                                Risk score: {item.risk.score} / 100
                              </span>
                            )}
                          </div>

                          <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-[13px] text-muted">
                            <ReceiptDates item={item.raw} variant="inline" />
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
                          <ReviewedByLine item={item.raw} currentUser={user} />

                          {(lifecycleNote || decisionInfo.decisionNote) && (
                            <div className="rounded-[12px] border border-line bg-soft/60 px-3.5 py-2 text-[13px] text-ink">
                              {lifecycleNote && <span className="font-medium">{lifecycleNote}</span>}
                              {decisionInfo.decisionNote && (
                                <span className="text-muted"> — {decisionInfo.decisionNote}</span>
                              )}
                            </div>
                          )}

                          {/* Decision reasons from server */}
                          {item.reasonsList.length > 0 && (
                            <div className="rounded-[12px] border border-line bg-bg/60 p-3.5 space-y-2">
                              <span className="text-[12px] font-semibold uppercase tracking-wide text-muted">
                                Why this decision
                              </span>
                              <ul className="space-y-1.5">
                                {item.reasonsList.map((r, idx) => (
                                  <li
                                    key={`${item.receipt_id}-reason-${r.key || idx}`}
                                    className="flex items-start gap-2 text-[13px] text-ink"
                                  >
                                    <span
                                      className={`mt-1.5 h-1.5 w-1.5 rounded-full shrink-0 ${
                                        finalDec === 'passed'
                                          ? 'bg-[var(--dot-green)]'
                                          : finalDec === 'rejected'
                                          ? 'bg-[var(--dot-red)]'
                                          : 'bg-[var(--dot-amber)]'
                                      }`}
                                      aria-hidden="true"
                                    />
                                    <span className="flex-1 min-w-0">
                                      {r.text}
                                      {r.points !== null && r.points !== undefined && r.points > 0 && (
                                        <span className="ml-2 inline-flex rounded-full bg-soft px-2 py-0.5 text-[11px] font-semibold text-muted">
                                          +{r.points}
                                        </span>
                                      )}
                                    </span>
                                  </li>
                                ))}
                              </ul>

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
                          )}

                          {cardErrors[item.receipt_id] && (
                            <p
                              role="alert"
                              className="rounded-[10px] bg-[var(--danger-bg)] px-3 py-2 text-[13px] font-medium text-[var(--danger-text)]"
                            >
                              {cardErrors[item.receipt_id]}
                            </p>
                          )}
                        </div>

                        {/* Actions strictly matching Passed / Needs review / Rejected */}
                        <div className="shrink-0 flex items-center gap-2.5 flex-wrap">
                          {finalDec === 'needs_review' && (
                            <>
                              <span
                                title={
                                  approveBlockedByDuplicate
                                    ? 'Resolve the duplicate first'
                                    : undefined
                                }
                                className="inline-flex"
                              >
                                <button
                                  type="button"
                                  disabled={isBusy || approveBlockedByDuplicate}
                                  title={
                                    approveBlockedByDuplicate
                                      ? 'Resolve the duplicate first'
                                      : undefined
                                  }
                                  onClick={() => {
                                    setDecisionModalError('');
                                    setDecisionModal({
                                      open: true,
                                      mode: 'approved',
                                      item,
                                      noteRequired: false,
                                    });
                                  }}
                                  className="inline-flex items-center gap-2 rounded-[12px] bg-[var(--dot-green)] px-4 py-2.5 text-[13px] font-semibold text-white hover:opacity-95 transition-opacity focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50 disabled:cursor-not-allowed"
                                >
                                  {isBusy && activeAction === 'approve' ? (
                                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                                  ) : (
                                    <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                                  )}
                                  Approve
                                </button>
                              </span>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => {
                                  setDecisionModalError('');
                                  setDecisionModal({
                                    open: true,
                                    mode: 'rejected',
                                    item,
                                    noteRequired: false,
                                  });
                                }}
                                className="inline-flex items-center gap-2 rounded-[12px] border border-[var(--dot-red)]/40 bg-[var(--danger-bg)] px-4 py-2.5 text-[13px] font-semibold text-[var(--danger-text)] hover:opacity-95 transition-opacity focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50"
                              >
                                {isBusy && activeAction === 'reject' ? (
                                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                                ) : (
                                  <ShieldAlert className="h-4 w-4" aria-hidden="true" />
                                )}
                                Reject
                              </button>
                            </>
                          )}

                          {finalDec === 'rejected' && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => {
                                setDecisionModalError('');
                                setDecisionModal({
                                  open: true,
                                  mode: 'approved',
                                  item,
                                  noteRequired: true,
                                });
                              }}
                              className="rs-btn-secondary !py-2.5 !px-4 text-[13px]"
                            >
                              {isBusy && activeAction === 'approve' && (
                                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                              )}
                              Review anyway
                            </button>
                          )}

                          {finalDec === 'passed' && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() =>
                                handleSubmitDecision(item.receipt_id, {
                                  decision: 'needs_review',
                                })
                              }
                              className="rs-btn-secondary !py-2.5 !px-4 text-[13px]"
                            >
                              {isBusy && activeAction === 'reopen' ? (
                                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                              ) : (
                                <RotateCcw className="h-4 w-4" aria-hidden="true" />
                              )}
                              Reopen
                            </button>
                          )}

                          <Link
                            to={`/receipts/${item.receipt_id}`}
                            className="rs-btn-secondary !py-2.5 !px-4 text-[13px]"
                          >
                            Check details
                            <ArrowRight className="h-4 w-4" aria-hidden="true" />
                          </Link>
                        </div>
                      </div>

                      {showDuplicateBlock && (
                        <DuplicateCompareCard
                          currentSummary={item.summary}
                          duplicateInfo={duplicateInfo}
                          actionLoading={dupLoadingAction[item.receipt_id] || null}
                          actionError={dupErrors[item.receipt_id] || ''}
                          onOpenConfirmDuplicate={(match) => {
                            setDupModalError('');
                            setDupModalState({
                              open: true,
                              mode: 'confirm_duplicate',
                              item,
                              match,
                            });
                          }}
                          onOpenNotDuplicate={(match) => {
                            setDupModalError('');
                            setDupModalState({
                              open: true,
                              mode: 'not_duplicate',
                              item,
                              match,
                            });
                          }}
                          onUndoDuplicate={() => handleUndoDuplicateDecision(item.receipt_id)}
                          restoringMatchId={restoringMatchId}
                          onRestoreDeletedMatch={async (matchedId) => {
                            if (!matchedId || restoringMatchId) return;
                            setRestoringMatchId(matchedId);
                            try {
                              await restoreReceipt(matchedId);
                              showToast('Restored');
                              await loadData({ silent: true });
                            } catch (err) {
                              showToast(err?.message || 'Could not restore receipt.', 'error');
                            } finally {
                              setRestoringMatchId(null);
                            }
                          }}
                        />
                      )}
                    </article>
                  );
                })}
              </div>
            )}
          </>
        )}
      </div>

      <DecisionModal
        open={decisionModal.open}
        mode={decisionModal.mode}
        merchantLabel={decisionModal.item?.merchant || decisionModal.item?.receipt_id}
        systemDecision={decisionModal.item?.decisionInfo?.systemDecision}
        noteRequired={decisionModal.noteRequired}
        submitting={Boolean(decisionSubmittingId)}
        errorMessage={decisionModalError}
        onClose={() => {
          setDecisionModalError('');
          setDecisionModal({ open: false, mode: 'approved', item: null, noteRequired: false });
        }}
        onSubmit={({ decision, note }) => {
          if (decisionModal.item) {
            handleSubmitDecision(decisionModal.item.receipt_id, { decision, note });
          }
        }}
      />

      <DuplicateDecisionModal
        open={dupModalState.open}
        mode={dupModalState.mode}
        receiptSummary={dupModalState.item?.summary}
        originalMatch={dupModalState.match}
        submitting={Boolean(dupSubmittingId)}
        errorMessage={dupModalError}
        onClose={() => {
          setDupModalError('');
          setDupModalState({ open: false, mode: 'confirm_duplicate', item: null, match: null });
        }}
        onSubmit={handleDuplicateDecisionSubmit}
      />
    </AppShell>
  );
}
