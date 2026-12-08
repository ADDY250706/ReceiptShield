import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Download,
  HelpCircle,
  Loader2,
  MoreVertical,
  RotateCcw,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import AppShell from '../components/AppShell';
import StatusPill from '../components/StatusPill';
import DecisionModal from '../components/DecisionModal';
import DecisionStatusBadges from '../components/DecisionStatusBadges';
import { CheckedOnCell, ReceiptDateCell, ReviewedByLine } from '../components/ReceiptDates';
import RiskScoreRing from '../components/RiskScoreRing';
import ReceiptPreview from '../components/ReceiptPreview';
import ErrorBanner from '../components/ErrorBanner';
import DuplicateCompareCard from '../components/DuplicateCompareCard';
import DuplicateDecisionModal from '../components/DuplicateDecisionModal';
import ConfirmDeleteDialog from '../components/ConfirmDeleteDialog';
import {
  confirmReceiptCurrency,
  deleteReceipt,
  downloadAuditReport,
  getAuditLogs,
  getReceipt,
  restoreReceipt,
  submitDuplicateDecision,
  submitReceiptDecision,
  undoDuplicateDecision,
  undoReceiptDecision,
} from '../services/api';
import {
  formatMoney,
  getFieldInfo,
  guessLikelyCurrency,
  normalizeCurrencyCode,
} from '../utils/formatters';
import { formatReviewedDateShort } from '../utils/formatDate';
import {
  DUPLICATE_UNAVAILABLE_MESSAGE,
  formatShortReceiptId,
  formatUploadTimestamp,
  getDisplayReceiptSummary,
  getUnifiedDuplicateView,
  isMissingDuplicateEndpointError,
  normalizeDuplicateInfo,
} from '../utils/duplicateHelpers';
import {
  DOT_COLORS,
  extractReceiptDecision,
  formatActorName,
  getCheckStatusBadge,
  getFlagReasonDisplay,
  getLowConfidenceFields,
  isMissingDecisionEndpointError,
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

const AUDIT_ACTION_LABELS = {
  UPLOADED: 'Uploaded',
  IMPORTED: 'Imported',
  DECISION_AUTO: 'Auto-decision',
  APPROVED: 'Approved',
  REJECTED: 'Rejected',
  REOPENED: 'Reopened',
  DECISION_UNDONE: 'Decision undone',
  CURRENCY_CONFIRMED: 'Currency confirmed',
  DUPLICATE_CONFIRMED: 'Marked duplicate',
  DUPLICATE_DISMISSED: 'Dismissed duplicate',
  DUPLICATE_UNDONE: 'Duplicate decision undone',
  PAID_OUT: 'Marked paid',
  DELETED: 'Moved to Recently deleted',
  RESTORED: 'Restored',
  PERMANENTLY_DELETED: 'Deleted forever',
  PURGED: 'Purged after retention',
};

function DuplicateRow({ row, onRestoreDeletedMatch, restoringMatchId = null }) {
  const {
    label,
    badge,
    matchedId,
    shortId,
    matchedReceiptDeleted,
    permanentlyDeleted,
    detailText,
  } = row;

  return (
    <div className="py-3.5 flex items-center justify-between gap-3 flex-wrap">
      <div className="min-w-0">
        <p className="text-[14px] font-medium text-ink">{label}</p>
        {detailText && (
          <p className="mt-0.5 text-[13px] text-muted">{detailText}</p>
        )}
        {matchedId && permanentlyDeleted && (
          <p className="mt-0.5 text-[13px] text-muted">
            Matched receipt: permanently deleted ({shortId || formatShortReceiptId(matchedId)})
          </p>
        )}
        {matchedId && matchedReceiptDeleted && !permanentlyDeleted && (
          <div className="mt-0.5 flex items-center gap-2 flex-wrap text-[13px] text-muted">
            <span>
              Matched receipt:{' '}
              <Link
                to={`/receipts/${matchedId}`}
                className="font-semibold text-primary dark:text-active-nav-text hover:underline"
              >
                {shortId || formatShortReceiptId(matchedId)}
              </Link>{' '}
              (in Recently deleted)
            </span>
            {onRestoreDeletedMatch && (
              <button
                type="button"
                disabled={restoringMatchId === matchedId}
                onClick={() => onRestoreDeletedMatch(matchedId)}
                className="inline-flex items-center gap-1 rounded-[8px] border border-line bg-card px-2 py-0.5 text-[12px] font-semibold text-ink hover:bg-soft disabled:opacity-50"
              >
                <RotateCcw className="h-3 w-3" aria-hidden="true" />
                Restore
              </button>
            )}
          </div>
        )}
        {matchedId && !permanentlyDeleted && !matchedReceiptDeleted && (
          <p className="mt-0.5 text-[13px] text-muted">
            Matched receipt:{' '}
            <Link
              to={`/receipts/${matchedId}`}
              className="font-semibold text-primary dark:text-active-nav-text hover:underline"
            >
              {shortId || formatShortReceiptId(matchedId)}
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
  const navigate = useNavigate();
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
  const [decisionModal, setDecisionModal] = useState({
    open: false,
    mode: 'approved',
    noteRequired: false,
  });
  const [decisionSubmitting, setDecisionSubmitting] = useState(null); // 'approve' | 'reject' | 'reopen' | 'undo' | null
  const [decisionModalError, setDecisionModalError] = useState('');
  const [decisionActionError, setDecisionActionError] = useState('');
  const [activeTooltipIdx, setActiveTooltipIdx] = useState(null);
  const [matchedReceiptsMap, setMatchedReceiptsMap] = useState(() => new Map());
  const [dupModalState, setDupModalState] = useState({
    open: false,
    mode: 'confirm_duplicate',
    match: null,
  });
  const [dupActionLoading, setDupActionLoading] = useState(null);
  const [dupActionError, setDupActionError] = useState('');
  const [dupModalError, setDupModalError] = useState('');
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [restoringReceipt, setRestoringReceipt] = useState(false);
  const [restoringMatchId, setRestoringMatchId] = useState(null);
  const [auditHistory, setAuditHistory] = useState([]);
  const [moreActionsOpen, setMoreActionsOpen] = useState(false);
  const moreActionsRef = useRef(null);

  useEffect(() => {
    if (!moreActionsOpen) return undefined;
    const onDocClick = (e) => {
      if (moreActionsRef.current && !moreActionsRef.current.contains(e.target)) {
        setMoreActionsOpen(false);
      }
    };
    const onKeyDown = (e) => {
      if (e.key === 'Escape') setMoreActionsOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [moreActionsOpen]);

  const loadReceipt = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    setReportError(false);
    setChangingCurrency(false);
    setCurrencyServerNotice('');
    setDupActionError('');
    try {
      const [res, auditRes] = await Promise.all([
        getReceipt(id),
        getAuditLogs({ receiptId: id, pageSize: 25 }).catch(() => null),
      ]);
      setData(res);
      setAuditHistory(Array.isArray(auditRes?.items) ? auditRes.items : []);
      const sym = res?.receipt?.currency_symbol ?? res?.currency_symbol ?? null;
      setSelectedCurrencyInput(guessLikelyCurrency(sym));

      // Best-effort fetch of matched receipt summaries when backend omits embedded summary fields
      const baseDup = normalizeDuplicateInfo(res);
      const idsNeedingSummary = baseDup.matches
        .filter(
          (m) =>
            !m.permanentlyDeleted &&
            !m.summary?.merchant &&
            m.matched_receipt_id &&
            m.matched_receipt_id !== id
        )
        .map((m) => m.matched_receipt_id);
      if (idsNeedingSummary.length > 0) {
        Promise.allSettled(idsNeedingSummary.map((mid) => getReceipt(mid))).then((results) => {
          const map = new Map();
          results.forEach((r) => {
            if (r.status === 'fulfilled' && r.value?.receipt_id) {
              map.set(r.value.receipt_id, r.value);
            }
          });
          if (map.size > 0) {
            setMatchedReceiptsMap(map);
          }
        });
      }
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

  async function handleConfirmDelete() {
    if (!data?.receipt_id || deleting) return;
    const deletedId = data.receipt_id;
    setDeleting(true);
    try {
      await deleteReceipt(deletedId);
      setDeleteConfirmOpen(false);
      showToast('Moved to Recently deleted', 'success', {
        duration: 6000,
        actionLabel: 'Undo',
        onAction: async () => {
          try {
            await restoreReceipt(deletedId);
            showToast('Restored');
            navigate(`/receipts/${deletedId}`);
          } catch (err) {
            showToast(err?.message || 'Could not restore receipt.', 'error');
          }
        },
        secondaryActionLabel: 'View',
        onSecondaryAction: () => navigate('/deleted'),
      });
      navigate('/receipts', { replace: true });
    } catch (err) {
      showToast(err?.message || 'Failed to delete receipt.', 'error');
    } finally {
      setDeleting(false);
    }
  }

  async function handleRestoreThisReceipt() {
    if (!data?.receipt_id || restoringReceipt) return;
    setRestoringReceipt(true);
    try {
      await restoreReceipt(data.receipt_id);
      showToast('Restored');
      await loadReceipt();
    } catch (err) {
      showToast(err?.message || 'Could not restore receipt.', 'error');
    } finally {
      setRestoringReceipt(false);
    }
  }

  async function handleRestoreDeletedMatch(matchedId) {
    if (!matchedId || restoringMatchId) return;
    setRestoringMatchId(matchedId);
    try {
      await restoreReceipt(matchedId);
      showToast('Restored');
      await loadReceipt();
    } catch (err) {
      showToast(err?.message || 'Could not restore receipt.', 'error');
    } finally {
      setRestoringMatchId(null);
    }
  }

  async function handleUndoDecision() {
    if (!data || decisionSubmitting) return;
    setDecisionSubmitting('undo');
    setDecisionActionError('');
    try {
      await undoReceiptDecision(data.receipt_id);
      const refreshed = await getReceipt(data.receipt_id);
      setData(refreshed);
      showToast('Decision undone.');
    } catch (err) {
      console.error('Failed to undo receipt decision:', err);
      const msg = isMissingDecisionEndpointError(err)
        ? 'Not available on the server yet'
        : err?.message || 'Could not undo decision right now.';
      setDecisionActionError(msg);
      showToast(msg, 'error');
    } finally {
      setDecisionSubmitting(null);
    }
  }

  async function handleSubmitDecision({ decision, note = '' }) {
    if (!data || decisionSubmitting) return;
    const key =
      decision === 'approved' ? 'approve' : decision === 'rejected' ? 'reject' : 'reopen';
    setDecisionSubmitting(key);
    setDecisionModalError('');
    setDecisionActionError('');

    try {
      await submitReceiptDecision(data.receipt_id, { decision, note });
      const refreshed = await getReceipt(data.receipt_id);
      setData(refreshed);
      setDecisionModal({ open: false, mode: 'approved', noteRequired: false });

      const msg =
        decision === 'approved'
          ? 'Receipt approved.'
          : decision === 'rejected'
          ? 'Receipt rejected.'
          : 'Receipt reopened for review.';
      showToast(msg, 'success', {
        duration: 10000,
        actionLabel: 'Undo',
        onAction: handleUndoDecision,
      });
    } catch (err) {
      console.error('Failed to save receipt decision:', err);
      if (isMissingDecisionEndpointError(err)) {
        setDecisionModal({ open: false, mode: 'approved', noteRequired: false });
        showToast('Not available on the server yet', 'error');
      } else {
        const msg = err?.message || 'Could not save decision right now.';
        if (decisionModal.open) {
          setDecisionModalError(msg);
        } else {
          setDecisionActionError(msg);
          showToast(msg, 'error');
        }
      }
    } finally {
      setDecisionSubmitting(null);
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

  async function handleUndoDuplicate() {
    if (!data || dupActionLoading) return;
    setDupActionLoading('undo');
    setDupActionError('');
    try {
      await undoDuplicateDecision(data.receipt_id);
      const refreshed = await getReceipt(data.receipt_id);
      setData(refreshed);
      showToast('Duplicate decision undone.');
    } catch (err) {
      console.error('Failed to undo duplicate decision:', err);
      if (isMissingDuplicateEndpointError(err)) {
        showToast(DUPLICATE_UNAVAILABLE_MESSAGE, 'error');
      } else {
        const msg = err?.message || 'Could not undo duplicate decision right now.';
        setDupActionError(msg);
        showToast(msg, 'error');
      }
    } finally {
      setDupActionLoading(null);
    }
  }

  async function handleDuplicateDecisionSubmit({ decision, original_id, note }) {
    if (!data || dupActionLoading) return;
    const actionKey = decision === 'duplicate' ? 'confirm' : 'dismiss';
    setDupActionLoading(actionKey);
    setDupModalError('');
    setDupActionError('');

    try {
      await submitDuplicateDecision(data.receipt_id, {
        decision,
        original_id: decision === 'duplicate' ? original_id : original_id || null,
        note,
      });
      const refreshed = await getReceipt(data.receipt_id);
      setData(refreshed);
      setDupModalState({ open: false, mode: 'confirm_duplicate', match: null });

      if (decision === 'duplicate') {
        const shortOrig = original_id ? `#${String(original_id).slice(0, 6)}` : '';
        showToast(
          shortOrig ? `Marked as duplicate of ${shortOrig}.` : 'Marked as duplicate.',
          'success',
          {
            duration: 10000,
            actionLabel: 'Undo',
            onAction: handleUndoDuplicate,
          }
        );
      } else {
        showToast('Marked as not a duplicate.');
      }
    } catch (err) {
      console.error('Failed to submit duplicate decision:', err);
      if (isMissingDuplicateEndpointError(err)) {
        setDupModalState({ open: false, mode: 'confirm_duplicate', match: null });
        showToast(DUPLICATE_UNAVAILABLE_MESSAGE, 'error');
      } else {
        setDupModalError(
          err?.message || 'Could not save duplicate decision right now. Please try again.'
        );
      }
    } finally {
      setDupActionLoading(null);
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
  const dupView = getUnifiedDuplicateView(data, matchedReceiptsMap);
  const duplicateInfo = dupView.dupInfo;
  const currentSummary = getDisplayReceiptSummary(data);
  const decisionInfo = extractReceiptDecision(data);
  const approveBlockedByDuplicate = duplicateInfo.isUnresolved;
  const tampering = data.tampering_analysis || {};
  const risk = data.risk || {};
  const decActorName = formatActorName(decisionInfo.decidedBy, user);
  const decDateLabel = decisionInfo.decidedAt ? formatReviewedDateShort(decisionInfo.decidedAt) : '';

  let decisionLifecycleText = '';
  if (decisionInfo.isOverridden) {
    decisionLifecycleText = `Overridden by ${decActorName}${decDateLabel ? ` on ${decDateLabel}` : ''}`;
  } else if (decisionInfo.finalDecision === 'passed' && decisionInfo.decisionSource === 'system') {
    decisionLifecycleText = 'Passed automatically';
  } else if (decisionInfo.finalDecision === 'rejected' && decisionInfo.decisionSource === 'system') {
    decisionLifecycleText = 'Rejected automatically';
  } else if (decisionInfo.decisionSource === 'user') {
    decisionLifecycleText = `${
      decisionInfo.finalDecision === 'passed'
        ? 'Approved'
        : decisionInfo.finalDecision === 'rejected'
        ? 'Rejected'
        : 'Reopened'
    } by ${decActorName}${decDateLabel ? ` on ${decDateLabel}` : ''}`;
  }

  const isDeleted = Boolean(data.deleted_at);
  const daysLeft = data.days_left ?? 0;

  const duplicateExplanation = dupView.checklistExplanation;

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
      badge: dupView.checklistBadge,
      explanation: duplicateExplanation,
    },
    {
      label: 'Required details',
      badge: getCheckStatusBadge(verification.required_fields?.status),
      explanation: requiredExplanation,
    },
    {
      label: 'Receipt date',
      badge: getCheckStatusBadge(verification.date?.status),
      explanation: verification.date?.message || 'Date validation ran.',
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
    !dupView.hasAnyMatch;
  const decisionReasonItems =
    decisionInfo.decisionReasons.length > 0
      ? decisionInfo.decisionReasons.map((r) => {
          const disp = getFlagReasonDisplay(r.reason, {
            tamperingStatus: tampering.status,
            reasonKey: r.key,
            deletedAt: r.deleted_at,
          });
          return {
            key: r.key,
            text: disp.text,
            points: r.points,
            tooltip: disp.tooltip,
          };
        })
      : Array.isArray(risk.reasons)
      ? risk.reasons.map((r) =>
          getFlagReasonDisplay(r, { tamperingStatus: tampering.status, breakdown: risk.breakdown })
        )
      : [];

  const hasNonCleanSignal = decisionReasonItems.some(
    (sig) =>
      sig.key !== 'clean_pass' &&
      !String(sig.text || '').toLowerCase().includes('no significant issues were detected')
  );
  const visibleReasonItems = hasNonCleanSignal
    ? decisionReasonItems.filter(
        (sig) =>
          !String(sig.text || '').toLowerCase().includes('no significant issues were detected')
      )
    : decisionReasonItems;
  const recommendationText =
    hasNonCleanSignal &&
    String(data.recommendation || '')
      .toLowerCase()
      .includes('no significant issues were detected')
      ? ''
      : data.recommendation;
  const isHumanReviewed =
    decisionInfo.decisionSource === 'user' ||
    data.review_status === 'approved' ||
    data.review_status === 'rejected';
  const signalsSectionHeading = isHumanReviewed
    ? 'Flag signals (resolved by review)'
    : 'Why this decision';

  const titleText =
    merchantInfo.status === 'MISSING' || !merchantInfo.value
      ? 'Receipt details'
      : merchantInfo.value;

  const subtitleNode = (
    <div className="space-y-1">
      <div className="flex items-center gap-3 flex-wrap">
        <span className="inline-flex items-center gap-1.5">
          <span>Receipt date:</span>
          <ReceiptDateCell item={data} />
        </span>
        <span aria-hidden="true">·</span>
        <span className="inline-flex items-center gap-1.5">
          <span>Checked on:</span>
          <CheckedOnCell item={data} className="text-ink font-medium" />
        </span>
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
      <ReviewedByLine item={data} currentUser={user} className="text-[12px]" />
    </div>
  );

  const headerActions = isDeleted ? null : (
    <div className="flex items-center gap-2.5 flex-wrap">
      {decisionInfo.finalDecision === 'needs_review' && (
        <>
          <span
            title={approveBlockedByDuplicate ? 'Resolve the duplicate first' : undefined}
            className="inline-flex shrink-0"
          >
            <button
              type="button"
              disabled={Boolean(decisionSubmitting) || approveBlockedByDuplicate}
              title={approveBlockedByDuplicate ? 'Resolve the duplicate first' : undefined}
              onClick={() => {
                setDecisionModalError('');
                setDecisionModal({ open: true, mode: 'approved', noteRequired: false });
              }}
              className="inline-flex items-center gap-2 rounded-[12px] bg-[var(--dot-green)] px-4 py-2.5 text-[14px] font-semibold text-white hover:opacity-95 transition-opacity focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {decisionSubmitting === 'approve' ? (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              ) : (
                <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
              )}
              Approve
            </button>
          </span>
          <button
            type="button"
            disabled={Boolean(decisionSubmitting)}
            onClick={() => {
              setDecisionModalError('');
              setDecisionModal({ open: true, mode: 'rejected', noteRequired: false });
            }}
            className="inline-flex items-center gap-2 rounded-[12px] border border-[var(--dot-red)]/40 bg-[var(--danger-bg)] px-4 py-2.5 text-[14px] font-semibold text-[var(--danger-text)] hover:opacity-95 transition-opacity focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50"
          >
            {decisionSubmitting === 'reject' ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <ShieldAlert className="h-4 w-4" aria-hidden="true" />
            )}
            Reject
          </button>
        </>
      )}

      {decisionInfo.finalDecision === 'rejected' && (
        <button
          type="button"
          disabled={Boolean(decisionSubmitting)}
          onClick={() => {
            setDecisionModalError('');
            setDecisionModal({ open: true, mode: 'approved', noteRequired: true });
          }}
          className="rs-btn-secondary shrink-0"
        >
          {decisionSubmitting === 'approve' && (
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          )}
          Review anyway
        </button>
      )}

      {decisionInfo.finalDecision === 'passed' && (
        <button
          type="button"
          disabled={Boolean(decisionSubmitting)}
          onClick={() => handleSubmitDecision({ decision: 'needs_review' })}
          className="rs-btn-secondary shrink-0"
        >
          {decisionSubmitting === 'reopen' ? (
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          ) : (
            <RotateCcw className="h-4 w-4" aria-hidden="true" />
          )}
          Reopen
        </button>
      )}

      <button
        type="button"
        disabled={downloading || deleting}
        onClick={handleDownloadReport}
        className="rs-btn-secondary shrink-0"
      >
        <Download className="h-4 w-4" aria-hidden="true" />
        {downloading ? 'Preparing report...' : 'Download report'}
      </button>

      <div ref={moreActionsRef} className="relative shrink-0">
        <button
          type="button"
          aria-label="More actions"
          aria-expanded={moreActionsOpen}
          aria-haspopup="menu"
          onClick={() => setMoreActionsOpen((v) => !v)}
          className="h-10 w-10 rounded-[12px] border border-line bg-card text-muted hover:text-ink hover:bg-soft inline-flex items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        >
          <MoreVertical className="h-4 w-4" aria-hidden="true" />
        </button>
        {moreActionsOpen && (
          <div
            role="menu"
            aria-label="More receipt actions"
            className="absolute right-0 mt-1.5 w-44 rounded-[12px] border border-line bg-card shadow-lg p-1 z-30"
          >
            <button
              type="button"
              role="menuitem"
              disabled={deleting}
              onClick={() => {
                setMoreActionsOpen(false);
                setDeleteConfirmOpen(true);
              }}
              className="w-full flex items-center gap-2 rounded-[8px] px-3 py-2 text-[13px] font-semibold text-[var(--danger-text)] hover:bg-[var(--danger-bg)] disabled:opacity-50 text-left"
            >
              <Trash2 className="h-4 w-4" aria-hidden="true" />
              Delete
            </button>
          </div>
        )}
      </div>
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
        {isDeleted && (
          <div
            role="region"
            aria-label="Deleted receipt banner"
            className="rounded-[16px] border border-[var(--dot-amber)]/45 bg-[var(--warning-bg)] px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
          >
            <div className="flex items-start gap-3 min-w-0">
              <Trash2
                className="h-5 w-5 shrink-0 mt-0.5 text-[var(--warning-text)]"
                aria-hidden="true"
              />
              <div className="min-w-0">
                <p className="text-[14px] font-bold text-[var(--warning-text)]">
                  Deleted, {daysLeft === 1 ? '1 day' : `${daysLeft} days`} left
                </p>
                <p className="mt-0.5 text-[13px] text-[var(--warning-text)]/90">
                  Deleted receipts are removed for good after 30 days. Restore it to resume reviewing or export its report.
                </p>
              </div>
            </div>
            <button
              type="button"
              disabled={restoringReceipt}
              onClick={handleRestoreThisReceipt}
              className="rs-btn-secondary !py-2 !px-3.5 text-[13px] shrink-0 self-start sm:self-center"
            >
              {restoringReceipt ? (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              ) : (
                <RotateCcw className="h-4 w-4" aria-hidden="true" />
              )}
              Restore
            </button>
          </div>
        )}

        {reportError && (
          <ErrorBanner
            title="Report download failed"
            message="We could not generate the audit report right now. Please try again."
            onRetry={handleDownloadReport}
          />
        )}

        {duplicateInfo.isUnresolved && (
          <div
            role="region"
            aria-label="Unresolved duplicate alert"
            className="rounded-[16px] border border-[var(--dot-amber)]/45 bg-[var(--warning-bg)] px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
          >
            <div className="flex items-start gap-3 min-w-0">
              <AlertTriangle
                className="h-5 w-5 shrink-0 mt-0.5 text-[var(--warning-text)]"
                aria-hidden="true"
              />
              <div className="min-w-0">
                <p className="text-[14px] font-bold text-[var(--warning-text)]">
                  Possible duplicate detected — resolve before approving
                </p>
                <p className="mt-0.5 text-[13px] text-[var(--warning-text)]/90">
                  {duplicateInfo.matches[0]
                    ? `${duplicateInfo.matches[0].matchTypeLabel}${
                        duplicateInfo.matches[0].similarityPct !== null
                          ? ` (${duplicateInfo.matches[0].similarityPct}% match)`
                          : ''
                      } with ${duplicateInfo.matches[0].summary?.merchant || duplicateInfo.shortOriginalId}.`
                    : 'Compare this receipt with the matching submission below before marking it reviewed.'}
                </p>
              </div>
            </div>
            <a
              href="#duplicate-matches-section"
              className="rs-btn-secondary !py-2 !px-3.5 text-[13px] shrink-0 self-start sm:self-center"
            >
              Review match
            </a>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left column: Original receipt image/PDF + Items table */}
          <div className="lg:col-span-6 space-y-6 min-w-0">
            <ReceiptPreview
              receiptId={data.receipt_id}
              pages={data.ocr?.pages}
              suspiciousRegions={tampering.suspicious_regions}
              tampering={tampering}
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
                    <DecisionStatusBadges decisionInfo={decisionInfo} currentUser={user} />
                  </div>
                </div>

                {decisionActionError && (
                  <p
                    role="alert"
                    className="mt-4 rounded-[10px] bg-[var(--danger-bg)] px-3.5 py-2.5 text-[13px] font-medium text-[var(--danger-text)]"
                  >
                    {decisionActionError}
                  </p>
                )}

                {(decisionLifecycleText || decisionInfo.decisionNote) && (
                  <div className="mt-4 rounded-[12px] border border-line bg-soft/60 px-3.5 py-2.5 text-[13px] text-ink">
                    {decisionLifecycleText && (
                      <span className="font-semibold">{decisionLifecycleText}</span>
                    )}
                    {decisionInfo.decisionNote && (
                      <p className="mt-0.5 text-muted">{decisionInfo.decisionNote}</p>
                    )}
                  </div>
                )}

                {/* Why this decision breakdown (reasons + points from server) */}
                <div className="mt-4 space-y-3">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <p className="text-[12px] font-semibold uppercase tracking-wide text-muted">
                      {signalsSectionHeading}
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

                  {visibleReasonItems.length > 0 && (
                    <div className="space-y-1.5">
                      <p className="text-[12px] font-medium text-muted">Decision factors</p>
                      <ul className="space-y-2 text-[14px] leading-[21px] text-ink">
                        {visibleReasonItems.map((sig, idx) => (
                          <li key={sig.key || idx} className="space-y-1">
                            <div className="flex items-start gap-2">
                              <span
                                className={`mt-2 h-1.5 w-1.5 rounded-full shrink-0 ${
                                  decisionInfo.finalDecision === 'passed'
                                    ? 'bg-[var(--dot-green)]'
                                    : decisionInfo.finalDecision === 'rejected'
                                    ? 'bg-[var(--dot-red)]'
                                    : 'bg-[var(--dot-amber)]'
                                }`}
                                aria-hidden="true"
                              />
                              <span className="flex-1 min-w-0">
                                {sig.text}
                                {sig.points !== null &&
                                  sig.points !== undefined &&
                                  sig.points > 0 && (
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

                {recommendationText && (
                  <p className="mt-3 text-[14px] leading-[20px] text-muted">
                    {recommendationText}
                  </p>
                )}
              </section>
              <p className="mt-2 px-1 text-[13px] text-muted">
                Server decision rules{decisionInfo.rulesVersion ? ` (${decisionInfo.rulesVersion})` : ''}.
                {decisionLifecycleText && (
                  <span className="font-medium text-ink"> · {decisionLifecycleText}.</span>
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

            {/* Duplicate matches review section */}
            <section
              id="duplicate-matches-section"
              className="rs-card p-6 sm:p-7"
              aria-labelledby="duplicate-matches-heading"
            >
              <div className="flex items-center justify-between gap-3 flex-wrap">
                <h2 id="duplicate-matches-heading" className="text-[16px] font-bold text-ink">
                  Duplicate matches
                </h2>
                {duplicateInfo.isConfirmedDuplicate ? (
                  <StatusPill
                    label={`Duplicate of ${duplicateInfo.shortOriginalId}`}
                    tone="red"
                    showIcon
                  />
                ) : duplicateInfo.isNotDuplicate ? (
                  <StatusPill label="Not a duplicate" tone="green" showIcon />
                ) : duplicateInfo.isUnresolved ? (
                  <StatusPill label="Needs resolution" tone="amber" showIcon />
                ) : (
                  <StatusPill label="No matches" tone="green" showDot />
                )}
              </div>

              {duplicateInfo.matches.length > 0 ||
              duplicateInfo.isConfirmedDuplicate ||
              duplicateInfo.isNotDuplicate ? (
                <div className="mt-4">
                    <DuplicateCompareCard
                    currentSummary={currentSummary}
                    duplicateInfo={duplicateInfo}
                    actionLoading={dupActionLoading}
                    actionError={dupActionError}
                    hideUndo={
                      duplicateInfo.isConfirmedDuplicate && decisionInfo.decisionSource === 'system'
                    }
                    onOpenConfirmDuplicate={(match) => {
                      setDupModalError('');
                      setDupModalState({ open: true, mode: 'confirm_duplicate', match });
                    }}
                    onOpenNotDuplicate={(match) => {
                      setDupModalError('');
                      setDupModalState({ open: true, mode: 'not_duplicate', match });
                    }}
                    onUndoDuplicate={handleUndoDuplicate}
                    onRestoreDeletedMatch={handleRestoreDeletedMatch}
                    restoringMatchId={restoringMatchId}
                  />
                </div>
              ) : (
                <p className="mt-3 text-[14px] text-muted">
                  No matching duplicate submissions were detected for this receipt.
                </p>
              )}
            </section>

            {/* Duplicate checks breakdown */}
            <section className="rs-card p-6 sm:p-7" aria-labelledby="duplicates-heading">
              <h2 id="duplicates-heading" className="text-[16px] font-bold text-ink">
                Duplicate checks
              </h2>
              <div className="mt-3 divide-y divide-line">
                {dupView.breakdownRows.map((row) => (
                  <DuplicateRow
                    key={row.key}
                    row={row}
                    onRestoreDeletedMatch={handleRestoreDeletedMatch}
                    restoringMatchId={restoringMatchId}
                  />
                ))}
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
                  <dt className="text-[14px] text-muted">Receipt date</dt>
                  <dd className="text-right">
                    <ReceiptDateCell item={data} />
                  </dd>
                </div>
                <div className="py-3 flex items-center justify-between gap-4">
                  <dt className="text-[14px] text-muted">Checked on</dt>
                  <dd className="text-right">
                    <CheckedOnCell item={data} className="text-ink font-medium" />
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

            {/* Receipt History (read-only audit log) */}
            <section className="rs-card p-6 sm:p-7" aria-labelledby="history-heading">
              <div className="flex items-center justify-between gap-2">
                <h2 id="history-heading" className="text-[16px] font-bold text-ink">
                  History
                </h2>
                <Link
                  to="/reports?tab=activity"
                  className="text-[12px] font-semibold text-primary dark:text-active-nav-text hover:underline"
                >
                  View activity log
                </Link>
              </div>
              {auditHistory.length === 0 ? (
                <p className="mt-3 text-[13px] text-muted">No recorded events yet.</p>
              ) : (
                <ul className="mt-3 divide-y divide-line">
                  {auditHistory.map((ev) => {
                    const actionLabel =
                      AUDIT_ACTION_LABELS[ev.action] || String(ev.action || '').replace(/_/g, ' ');
                    const isSystem = String(ev.actor || '').toLowerCase() === 'system';
                    return (
                      <li key={ev.id} className="py-2.5 flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <p className="text-[13px] font-semibold text-ink">{actionLabel}</p>
                          <p className="text-[12px] text-muted flex items-center gap-1.5 flex-wrap">
                            <Clock className="h-3 w-3 shrink-0" aria-hidden="true" />
                            <span>{formatUploadTimestamp(ev.created_at)}</span>
                            <span aria-hidden="true">·</span>
                            <span>{isSystem ? 'System' : 'You'}</span>
                          </p>
                        </div>
                        {ev.decision && (
                          <span className="shrink-0 rounded-full bg-soft px-2.5 py-0.5 text-[11px] font-semibold text-muted">
                            {ev.decision}
                            {ev.risk_score !== null && ev.risk_score !== undefined
                              ? ` · ${ev.risk_score}`
                              : ''}
                          </span>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          </div>
        </div>
      </div>

      <DecisionModal
        open={decisionModal.open}
        mode={decisionModal.mode}
        merchantLabel={titleText}
        systemDecision={decisionInfo.systemDecision}
        noteRequired={decisionModal.noteRequired}
        submitting={Boolean(decisionSubmitting)}
        errorMessage={decisionModalError}
        onClose={() => {
          setDecisionModalError('');
          setDecisionModal({ open: false, mode: 'approved', noteRequired: false });
        }}
        onSubmit={handleSubmitDecision}
      />

      <DuplicateDecisionModal
        open={dupModalState.open}
        mode={dupModalState.mode}
        receiptSummary={currentSummary}
        originalMatch={dupModalState.match}
        submitting={Boolean(dupActionLoading)}
        errorMessage={dupModalError}
        onClose={() => {
          setDupModalError('');
          setDupModalState({ open: false, mode: 'confirm_duplicate', match: null });
        }}
        onSubmit={handleDuplicateDecisionSubmit}
      />

      <ConfirmDeleteDialog
        open={deleteConfirmOpen}
        receiptLabel={titleText !== 'Receipt details' ? titleText : data?.receipt_id || ''}
        submitting={deleting}
        onCancel={() => {
          if (!deleting) setDeleteConfirmOpen(false);
        }}
        onConfirm={handleConfirmDelete}
      />
    </AppShell>
  );
}
