import { useEffect, useState } from 'react';
import { CheckCircle2, CopyCheck, Loader2, ShieldCheck, X } from 'lucide-react';
import { formatMoney, formatReceiptDate } from '../utils/formatters';
import { formatShortReceiptId, formatUploadTimestamp } from '../utils/duplicateHelpers';

export default function DuplicateDecisionModal({
  open,
  mode, // 'confirm_duplicate' | 'not_duplicate'
  receiptSummary,
  originalMatch,
  submitting = false,
  errorMessage = '',
  onClose,
  onSubmit,
}) {
  const [note, setNote] = useState('');
  const [validationError, setValidationError] = useState('');

  useEffect(() => {
    if (open) {
      setNote('');
      setValidationError('');
    }
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;

    function handleEscape(e) {
      if (e.key === 'Escape' && !submitting) {
        onClose();
      }
    }
    document.addEventListener('keydown', handleEscape);
    return () => document.removeEventListener('keydown', handleEscape);
  }, [open, submitting, onClose]);

  if (!open) return null;

  const isConfirmDuplicate = mode === 'confirm_duplicate';
  const origSummary = originalMatch?.summary || {};
  const origShortId = formatShortReceiptId(originalMatch?.matched_receipt_id);
  const origAmount = formatMoney(origSummary.total, origSummary.currency, {
    includeCode: Boolean(origSummary.currency),
    printedSymbol: origSummary.currencySymbol,
  });

  function handleFormSubmit(e) {
    e.preventDefault();
    if (submitting) return;
    const trimmed = note.trim();
    if (!isConfirmDuplicate && !trimmed) {
      setValidationError('Please enter a note explaining why this is not a duplicate.');
      return;
    }
    setValidationError('');
    onSubmit({
      decision: isConfirmDuplicate ? 'duplicate' : 'not_duplicate',
      original_id: originalMatch?.matched_receipt_id || null,
      note: trimmed,
    });
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="duplicate-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) onClose();
      }}
    >
      <div className="rs-card w-full max-w-[480px] p-6 shadow-2xl">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-2.5 min-w-0">
            <span
              className={`mt-0.5 h-9 w-9 rounded-[10px] flex items-center justify-center shrink-0 ${
                isConfirmDuplicate
                  ? 'bg-[var(--danger-bg)] text-[var(--danger-text)]'
                  : 'bg-[var(--success-bg)] text-[var(--success-text)]'
              }`}
            >
              {isConfirmDuplicate ? (
                <CopyCheck className="h-4 w-4" aria-hidden="true" />
              ) : (
                <ShieldCheck className="h-4 w-4" aria-hidden="true" />
              )}
            </span>
            <div className="min-w-0">
              <h2 id="duplicate-modal-title" className="text-[18px] font-bold text-ink">
                {isConfirmDuplicate ? 'Confirm duplicate receipt' : 'Mark as not a duplicate'}
              </h2>
              <p className="mt-0.5 text-[13px] text-muted truncate">
                {receiptSummary?.merchant || receiptSummary?.receipt_id || 'Selected receipt'}
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            aria-label="Close duplicate decision dialog"
            className="inline-flex h-8 w-8 items-center justify-center rounded-[10px] text-muted hover:text-ink hover:bg-soft transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={handleFormSubmit} className="mt-5 space-y-4">
          {originalMatch && (
            <div className="rounded-[12px] border border-line bg-soft p-3.5 text-[13px] space-y-1">
              <p className="font-semibold text-ink">
                {isConfirmDuplicate
                  ? `Original receipt (${origShortId}):`
                  : `Matched receipt (${origShortId}):`}
              </p>
              <p className="text-ink font-medium">
                {origSummary.merchant || 'Unknown merchant'}
                {origAmount ? ` · ${origAmount}` : ''}
              </p>
              <p className="text-muted text-[12px]">
                Date: {formatReceiptDate(origSummary.date) || 'Not found'} · Uploaded:{' '}
                {formatUploadTimestamp(origSummary.uploaded_at)}
              </p>
              {origSummary.invoice_number && (
                <p className="text-muted text-[12px] font-mono">
                  Invoice: {origSummary.invoice_number}
                </p>
              )}
            </div>
          )}

          {isConfirmDuplicate ? (
            <p className="text-[13px] text-muted leading-[19px]">
              Confirming marks this submission as a duplicate of{' '}
              <strong className="text-ink">{origShortId}</strong>, excludes it from pending counts
              and totals, and gives you 10 seconds to undo.
            </p>
          ) : (
            <p className="text-[13px] text-muted leading-[19px]">
              Dismissing this match notifies the backend to re-evaluate the risk score and duplicate
              flag for this receipt.
            </p>
          )}

          <div>
            <label htmlFor="duplicate-decision-note" className="block text-[13px] font-semibold text-ink">
              {isConfirmDuplicate ? 'Note (optional)' : 'Reason note (required)'}
            </label>
            <textarea
              id="duplicate-decision-note"
              rows={3}
              maxLength={500}
              required={!isConfirmDuplicate}
              autoFocus
              value={note}
              disabled={submitting}
              onChange={(e) => {
                setNote(e.target.value);
                if (validationError) setValidationError('');
              }}
              placeholder={
                isConfirmDuplicate
                  ? 'Optional audit note...'
                  : 'e.g. Separate order placed on the same day with different items'
              }
              className="mt-1.5 rs-input resize-none"
            />
            {validationError && (
              <p className="mt-1.5 text-[12px] font-medium text-[var(--danger-text)]" role="alert">
                {validationError}
              </p>
            )}
          </div>

          {errorMessage && (
            <div
              role="alert"
              className="rounded-[12px] border border-[var(--dot-red)]/35 bg-[var(--danger-bg)] px-3.5 py-2.5 text-[13px] text-[var(--danger-text)]"
            >
              {errorMessage}
            </div>
          )}

          <div className="flex items-center justify-end gap-2.5 pt-2">
            <button
              type="button"
              disabled={submitting}
              onClick={onClose}
              className="rs-btn-secondary !py-2 !px-4 text-[13px]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="rs-btn-primary !py-2 !px-4 text-[13px]"
            >
              {submitting ? (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              ) : (
                <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
              )}
              {submitting
                ? 'Saving…'
                : isConfirmDuplicate
                ? 'Confirm duplicate'
                : 'Confirm not a duplicate'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
