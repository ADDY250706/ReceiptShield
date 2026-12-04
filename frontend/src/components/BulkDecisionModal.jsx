import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, X } from 'lucide-react';

export default function BulkDecisionModal({
  open,
  action, // 'approved' | 'rejected'
  selectedCount = 0,
  unresolvedDupCount = 0,
  submitting = false,
  onCancel,
  onConfirm,
}) {
  const dialogRef = useRef(null);
  const [note, setNote] = useState('');
  const [validationError, setValidationError] = useState('');

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return undefined;
    if (open) {
      setNote('');
      setValidationError('');
      if (!dlg.open) dlg.showModal();
    } else if (dlg.open) {
      dlg.close();
    }
    return undefined;
  }, [open]);

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return undefined;
    const handleClose = () => {
      dlg.returnValue = '';
      onCancel?.();
    };
    dlg.addEventListener('close', handleClose);
    return () => dlg.removeEventListener('close', handleClose);
  }, [onCancel]);

  const isReject = action === 'rejected';

  function handleSubmit(e) {
    e.preventDefault();
    const cleaned = note.trim();
    if (isReject && !cleaned) {
      setValidationError('A note is required when rejecting receipts.');
      return;
    }
    setValidationError('');
    onConfirm?.(cleaned);
  }

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="bulk-modal-title"
      className="m-auto w-full max-w-md rounded-[20px] border border-line bg-card text-ink p-6 shadow-2xl"
    >
      <div className="flex items-start justify-between gap-3">
        <h1 id="bulk-modal-title" className="text-[18px] font-bold text-ink">
          {isReject
            ? `Reject ${selectedCount} receipt${selectedCount === 1 ? '' : 's'}?`
            : `Approve ${selectedCount} receipt${selectedCount === 1 ? '' : 's'}?`}
        </h1>
        <button
          type="button"
          onClick={() => dialogRef.current?.close()}
          aria-label="Close confirmation dialog"
          className="h-8 w-8 rounded-[10px] border border-line text-muted hover:text-ink hover:bg-soft flex items-center justify-center"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      <p className="mt-2 text-[14px] text-muted">
        {isReject
          ? 'This will mark all selected receipts as rejected. Existing automatic approvals will be overridden.'
          : 'This will mark eligible selected receipts as approved. Receipts requiring an override note need a brief reason below.'}
      </p>

      {!isReject && unresolvedDupCount > 0 && (
        <div className="mt-3 rounded-[12px] bg-[var(--warning-bg)] text-[var(--warning-text)] px-3.5 py-2.5 text-[13px] flex items-start gap-2">
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
          <span>
            {unresolvedDupCount} selected receipt{unresolvedDupCount === 1 ? '' : 's'} ha
            {unresolvedDupCount === 1 ? 's' : 've'} unresolved duplicate matches and will be
            reported as skipped/failed until resolved individually.
          </span>
        </div>
      )}

      <form onSubmit={handleSubmit} className="mt-4 space-y-3">
        <div>
          <label htmlFor="bulk-note" className="block text-[13px] font-semibold text-ink">
            {isReject ? 'Rejection note (required)' : 'Reviewer note (required for overrides)'}
          </label>
          <textarea
            id="bulk-note"
            rows={3}
            value={note}
            onChange={(e) => {
              setNote(e.target.value);
              if (validationError) setValidationError('');
            }}
            placeholder={
              isReject
                ? 'Explain why these receipts are rejected...'
                : 'Optional audit note (required if overriding a rejected receipt)...'
            }
            className="rs-input mt-1.5 text-[14px]"
          />
          {validationError && (
            <p className="mt-1 text-[12px] font-medium text-[var(--danger-text)]">
              {validationError}
            </p>
          )}
        </div>

        <div className="flex items-center justify-end gap-2.5 pt-2">
          <button
            type="button"
            autoFocus
            disabled={submitting}
            onClick={() => dialogRef.current?.close()}
            className="rs-btn-secondary !py-2 !px-4 text-[13px]"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={submitting}
            className={`!py-2 !px-4 text-[13px] font-semibold rounded-[12px] transition-opacity focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50 ${
              isReject
                ? 'bg-[var(--danger-bg)] text-[var(--danger-text)]'
                : 'rs-btn-primary'
            }`}
          >
            {submitting
              ? `Applying (${selectedCount})...`
              : isReject
              ? `Reject ${selectedCount}`
              : `Approve ${selectedCount}`}
          </button>
        </div>
      </form>
    </dialog>
  );
}
