import { useEffect, useState } from 'react';
import { CheckCircle2, Loader2, ShieldAlert, X } from 'lucide-react';

export default function ReviewModal({
  open,
  merchantLabel,
  submitting = false,
  errorMessage = '',
  onClose,
  onSubmit,
}) {
  const [decision, setDecision] = useState('approved');
  const [note, setNote] = useState('');

  useEffect(() => {
    if (open) {
      setDecision('approved');
      setNote('');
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

  function handleFormSubmit(e) {
    e.preventDefault();
    if (submitting) return;
    onSubmit(decision, note);
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="review-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) onClose();
      }}
    >
      <div className="rs-card w-full max-w-[460px] p-6 shadow-2xl">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 id="review-modal-title" className="text-[18px] font-bold text-ink">
              Mark receipt as reviewed
            </h2>
            {merchantLabel && (
              <p className="mt-1 text-[13px] text-muted truncate">
                {merchantLabel}
              </p>
            )}
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            aria-label="Close review dialog"
            className="inline-flex h-8 w-8 items-center justify-center rounded-[10px] text-muted hover:text-ink hover:bg-soft transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={handleFormSubmit} className="mt-5 space-y-4">
          <fieldset>
            <legend className="text-[13px] font-semibold text-ink mb-2">
              Review decision
            </legend>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <button
                type="button"
                disabled={submitting}
                onClick={() => setDecision('approved')}
                aria-pressed={decision === 'approved'}
                className={`flex items-center justify-center gap-2 rounded-[12px] border px-3.5 py-3 text-[13px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                  decision === 'approved'
                    ? 'border-[var(--dot-green)] bg-[var(--success-bg)] text-[var(--success-text)]'
                    : 'border-line bg-card text-ink hover:bg-soft'
                }`}
              >
                <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                Approve (mark Reviewed)
              </button>

              <button
                type="button"
                disabled={submitting}
                onClick={() => setDecision('rejected')}
                aria-pressed={decision === 'rejected'}
                className={`flex items-center justify-center gap-2 rounded-[12px] border px-3.5 py-3 text-[13px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                  decision === 'rejected'
                    ? 'border-[var(--dot-red)] bg-[var(--danger-bg)] text-[var(--danger-text)]'
                    : 'border-line bg-card text-ink hover:bg-soft'
                }`}
              >
                <ShieldAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
                Reject (confirm high risk)
              </button>
            </div>
          </fieldset>

          <div>
            <label htmlFor="review-note-input" className="block text-[13px] font-semibold text-ink">
              Review note (optional)
            </label>
            <textarea
              id="review-note-input"
              rows={3}
              maxLength={500}
              value={note}
              disabled={submitting}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Add reason or verification notes for the audit trail..."
              className="mt-1.5 rs-input resize-none"
            />
          </div>

          {errorMessage && (
            <p
              role="alert"
              className="rounded-[10px] bg-[var(--danger-bg)] px-3 py-2 text-[13px] font-medium text-[var(--danger-text)]"
            >
              {errorMessage}
            </p>
          )}

          <p className="text-[12px] text-muted">
            Automated risk score and original flags are preserved in the audit log.
          </p>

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
              {submitting && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
              {submitting ? 'Saving…' : 'Confirm review'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
