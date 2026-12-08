import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { CheckCircle2, ExternalLink, ShieldAlert, Trash2, X } from 'lucide-react';
import { deleteReceipt, getReceipt, restoreReceipt, submitReceiptDecision } from '../services/api';
import { formatMoney, getFieldInfo } from '../utils/formatters';
import { extractReceiptDecision, getRiskLevelBadge } from '../utils/statusMappings';
import { extractRowFlags } from '../utils/receiptFilters';
import ReceiptPreview from './ReceiptPreview';
import DecisionStatusBadges from './DecisionStatusBadges';
import { CheckedOnCell, ReceiptDateCell, ReviewedByLine } from './ReceiptDates';
import StatusPill from './StatusPill';
import ConfirmDeleteDialog from './ConfirmDeleteDialog';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';

export default function ReceiptQuickDrawer({
  receiptId,
  initialSummary = null,
  onClose,
  onReceiptUpdated,
}) {
  const { user } = useAuth();
  const { showToast } = useToast();
  const navigate = useNavigate();
  const dialogRef = useRef(null);
  const [detail, setDetail] = useState(null);
  const [loading, setLoading] = useState(false);
  const [note, setNote] = useState('');
  const [pendingAction, setPendingAction] = useState(null); // null | 'approved' | 'rejected'
  const [submitting, setSubmitting] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return undefined;

    if (receiptId) {
      if (!dlg.open) {
        dlg.showModal();
      }
      setPendingAction(null);
      setNote('');
    } else if (dlg.open) {
      dlg.close();
    }
    return undefined;
  }, [receiptId]);

  useEffect(() => {
    if (!receiptId) return undefined;
    let active = true;
    setLoading(true);
    setDetail(initialSummary || null);

    getReceipt(receiptId)
      .then((res) => {
        if (active && res) setDetail(res);
      })
      .catch((err) => {
        console.error('Failed to load receipt quick preview:', err);
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [receiptId, initialSummary]);

  // Native <dialog> light-dismiss + native Esc close handling
  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return undefined;

    const handleClose = () => {
      dlg.returnValue = '';
      onClose?.();
    };
    const isOutside = (e) => {
      const r = dlg.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    let pressedOutside = false;
    const handlePointerDown = (e) => {
      pressedOutside = isOutside(e);
    };
    const handlePointerUp = (e) => {
      if (pressedOutside && isOutside(e)) {
        dlg.close();
      }
      pressedOutside = false;
    };

    dlg.addEventListener('close', handleClose);
    dlg.addEventListener('pointerdown', handlePointerDown);
    dlg.addEventListener('pointerup', handlePointerUp);
    return () => {
      dlg.removeEventListener('close', handleClose);
      dlg.removeEventListener('pointerdown', handlePointerDown);
      dlg.removeEventListener('pointerup', handlePointerUp);
    };
  }, [onClose]);

  const data = detail || initialSummary || {};
  const rec = data.receipt || {};
  const merchant = data.merchant ?? getFieldInfo(rec.merchant).value ?? 'Not found';
  const invoice = data.invoice_number ?? getFieldInfo(rec.invoice_number).value ?? 'Not found';
  const total = data.total ?? getFieldInfo(rec.total).value ?? null;
  const subtotal = rec.subtotal ?? getFieldInfo(rec.subtotal).value ?? null;
  const tax = rec.tax ?? getFieldInfo(rec.tax).value ?? null;
  const currency = data.currency ?? getFieldInfo(rec.currency).value ?? null;
  const symbol = data.currency_symbol ?? rec.currency_symbol ?? null;
  const decisionInfo = extractReceiptDecision(data);
  const riskScore = data.risk?.score ?? 0;
  const riskBadge = getRiskLevelBadge(data.risk?.level, {
    finalDecision: decisionInfo.finalDecision,
  });
  const flags = extractRowFlags(data);
  const dupUnresolved = rec.duplicate?.status === 'unresolved';
  const needsOverrideNote =
    (pendingAction === 'approved' &&
      (decisionInfo.systemDecision === 'rejected' || Boolean(decisionInfo.duplicateOf))) ||
    (pendingAction === 'rejected' && decisionInfo.systemDecision === 'passed') ||
    pendingAction === 'rejected';

  async function handleSubmitDecision(actionType, requireNote = false) {
    if (!receiptId || submitting) return;
    const trimmed = note.trim();
    if (requireNote && !trimmed) {
      showToast('Please enter a short note explaining this decision.', 'error');
      return;
    }
    setSubmitting(true);
    try {
      const updated = await submitReceiptDecision(receiptId, {
        decision: actionType,
        note: trimmed,
      });
      setDetail(updated);
      setPendingAction(null);
      setNote('');
      showToast(actionType === 'approved' ? 'Receipt approved.' : 'Receipt rejected.');
      onReceiptUpdated?.(updated);
    } catch (err) {
      if (err?.status === 422 && !pendingAction) {
        setPendingAction(actionType);
        showToast(err.message || 'Please add a note to override the system decision.', 'error');
      } else {
        showToast(err?.message || 'Could not save decision right now.', 'error');
      }
    } finally {
      setSubmitting(false);
    }
  }

  async function handleConfirmDelete() {
    if (!receiptId || deleting) return;
    const targetId = receiptId;
    setDeleting(true);
    try {
      await deleteReceipt(targetId);
      setDeleteOpen(false);
      showToast('Moved to Recently deleted', 'success', {
        duration: 6000,
        actionLabel: 'Undo',
        onAction: async () => {
          try {
            await restoreReceipt(targetId);
            showToast('Restored');
            onReceiptUpdated?.(null, targetId);
          } catch (err) {
            showToast(err?.message || 'Could not restore receipt.', 'error');
          }
        },
        secondaryActionLabel: 'View',
        onSecondaryAction: () => navigate('/deleted'),
      });
      onReceiptUpdated?.(null, targetId);
      dialogRef.current?.close();
    } catch (err) {
      showToast(err?.message || 'Failed to delete receipt.', 'error');
    } finally {
      setDeleting(false);
    }
  }

  return (
    <>
    <dialog
      ref={dialogRef}
      aria-labelledby="quick-drawer-title"
      className="m-0 ml-auto h-full max-h-screen w-full max-w-2xl border-l border-line bg-card text-ink shadow-2xl p-0 open:flex open:flex-col"
    >
      {/* Header */}
      <div className="flex items-start justify-between gap-4 border-b border-line px-6 py-4 bg-card sticky top-0 z-10">
        <div className="min-w-0">
          <h1 id="quick-drawer-title" className="text-[18px] font-bold text-ink truncate">
            {merchant}
          </h1>
          <div className="mt-1 flex items-center gap-2 flex-wrap">
            <DecisionStatusBadges decisionInfo={decisionInfo} currentUser={user} compact />
            <StatusPill
              label={`${riskBadge.label} · ${riskScore}/100`}
              tone={riskBadge.tone}
              showDot
            />
          </div>
        </div>
        <button
          type="button"
          autoFocus
          onClick={() => dialogRef.current?.close()}
          aria-label="Close preview drawer"
          className="h-9 w-9 rounded-[10px] border border-line bg-card text-muted hover:text-ink hover:bg-soft flex items-center justify-center shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 overflow-y-auto p-6 space-y-6">
        {loading && !detail?.tampering_analysis && (
          <div className="h-64 rounded-[16px] bg-soft animate-pulse" />
        )}

        {receiptId && (
          <ReceiptPreview
            receiptId={receiptId}
            pages={data.ocr?.pages || []}
            suspiciousRegions={data.tampering_analysis?.suspicious_regions || []}
            tampering={data.tampering_analysis || null}
          />
        )}

        {/* Key Extracted Fields */}
        <section className="rounded-[16px] border border-line bg-bg/50 p-4 sm:p-5">
          <h2 className="text-[14px] font-bold text-ink">Key details</h2>
          <dl className="mt-3 grid grid-cols-2 sm:grid-cols-3 gap-x-4 gap-y-3 text-[13px]">
            <div>
              <dt className="text-muted text-[12px]">Amount</dt>
              <dd className="mt-0.5 font-bold text-ink tabular-nums">
                {formatMoney(total, currency, { printedSymbol: symbol }) || 'Not found'}
                {data.currency_needs_review && (
                  <span className="ml-1.5 text-[11px] font-semibold text-[var(--warning-text)]">
                    (Unconfirmed)
                  </span>
                )}
              </dd>
            </div>
            <div>
              <dt className="text-muted text-[12px]">Invoice #</dt>
              <dd className="mt-0.5 font-medium text-ink truncate">{invoice || 'Not found'}</dd>
            </div>
            <div>
              <dt className="text-muted text-[12px]">Currency</dt>
              <dd className="mt-0.5 font-mono text-ink">
                {currency || (symbol ? `Unconfirmed (${symbol})` : 'Not found')}
              </dd>
            </div>
            <div>
              <dt className="text-muted text-[12px]">Subtotal / Tax</dt>
              <dd className="mt-0.5 font-medium text-ink tabular-nums">
                {formatMoney(subtotal, currency, { printedSymbol: symbol }) || '—'} /{' '}
                {formatMoney(tax, currency, { printedSymbol: symbol }) || '—'}
              </dd>
            </div>
            <div>
              <dt className="text-muted text-[12px]">Receipt date</dt>
              <dd className="mt-0.5">
                <ReceiptDateCell item={data} />
              </dd>
            </div>
            <div>
              <dt className="text-muted text-[12px]">Checked on</dt>
              <dd className="mt-0.5">
                <CheckedOnCell item={data} />
              </dd>
            </div>
          </dl>
          <ReviewedByLine item={data} currentUser={user} className="mt-3" />
        </section>

        {/* Flag reasons */}
        <section className="rounded-[16px] border border-line bg-bg/50 p-4 sm:p-5">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-[14px] font-bold text-ink">
              Flag reasons ({flags.count})
            </h2>
          </div>
          {flags.count === 0 ? (
            <p className="mt-2 text-[13px] text-muted">
              No active flags detected for this receipt.
            </p>
          ) : (
            <ul className="mt-3 space-y-2 text-[13px]">
              {flags.items.map((flag) => (
                <li
                  key={flag.key}
                  className="flex items-start justify-between gap-3 rounded-[10px] bg-card border border-line px-3 py-2"
                >
                  <span className="text-ink">{flag.reason}</span>
                  {flag.points > 0 && (
                    <span className="text-[11px] font-bold text-[var(--warning-text)] shrink-0">
                      +{flag.points} pts
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>

        {pendingAction && (
          <div className="rounded-[16px] border border-line bg-soft/60 p-4 space-y-3">
            <label htmlFor="drawer-decision-note" className="block text-[13px] font-semibold text-ink">
              {pendingAction === 'rejected'
                ? 'Rejection note (required)'
                : 'Override note (required)'}
            </label>
            <textarea
              id="drawer-decision-note"
              rows={2}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Explain why you are approving or rejecting this receipt..."
              className="rs-input text-[13px]"
            />
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setPendingAction(null);
                  setNote('');
                }}
                className="rs-btn-secondary !py-1.5 !px-3 text-[13px]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={() => handleSubmitDecision(pendingAction, needsOverrideNote)}
                className="rs-btn-primary !py-1.5 !px-4 text-[13px]"
              >
                {submitting
                  ? 'Saving...'
                  : pendingAction === 'approved'
                  ? 'Confirm approve'
                  : 'Confirm reject'}
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Footer Actions */}
      <div className="border-t border-line bg-card px-6 py-4 flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            disabled={submitting || deleting || dupUnresolved}
            title={dupUnresolved ? 'Resolve the duplicate before approving' : undefined}
            onClick={() => {
              const needsNote =
                decisionInfo.systemDecision === 'rejected' || Boolean(decisionInfo.duplicateOf);
              if (needsNote) {
                setPendingAction('approved');
              } else {
                handleSubmitDecision('approved', false);
              }
            }}
            className="inline-flex items-center gap-1.5 rounded-[12px] bg-[var(--success-bg)] text-[var(--success-text)] hover:opacity-90 disabled:opacity-50 px-3.5 py-2 text-[13px] font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
            Approve
          </button>

          <button
            type="button"
            disabled={submitting || deleting}
            onClick={() => setPendingAction('rejected')}
            className="inline-flex items-center gap-1.5 rounded-[12px] bg-[var(--danger-bg)] text-[var(--danger-text)] hover:opacity-90 disabled:opacity-50 px-3.5 py-2 text-[13px] font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            <ShieldAlert className="h-4 w-4" aria-hidden="true" />
            Reject
          </button>

          <button
            type="button"
            disabled={submitting || deleting}
            onClick={() => setDeleteOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-[12px] border border-[var(--danger-border)] bg-card text-[var(--danger-text)] hover:bg-[var(--danger-bg)] disabled:opacity-50 px-3.5 py-2 text-[13px] font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            <Trash2 className="h-4 w-4" aria-hidden="true" />
            Delete
          </button>
        </div>

        <div className="flex items-center gap-2">
          <Link
            to={`/receipts/${receiptId}`}
            onClick={() => dialogRef.current?.close()}
            className="rs-btn-secondary !py-2 !px-3.5 text-[13px] inline-flex items-center gap-1.5"
          >
            Check details
          </Link>
          <Link
            to={`/receipts/${receiptId}`}
            onClick={() => dialogRef.current?.close()}
            className="rs-btn-primary !py-2 !px-3.5 text-[13px] inline-flex items-center gap-1.5"
          >
            <span>View full details</span>
            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
          </Link>
        </div>
      </div>
    </dialog>

    <ConfirmDeleteDialog
      open={deleteOpen}
      receiptLabel={merchant && merchant !== 'Not found' ? merchant : receiptId || ''}
      submitting={deleting}
      onCancel={() => {
        if (!deleting) setDeleteOpen(false);
      }}
      onConfirm={handleConfirmDelete}
    />
    </>
  );
}
