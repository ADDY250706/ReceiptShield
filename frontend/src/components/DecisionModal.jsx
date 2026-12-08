import { useEffect, useState } from 'react';
import { CheckCircle2, Loader2, ShieldAlert, X } from 'lucide-react';

export default function DecisionModal({
  open,
  mode = 'approved', // 'approved' | 'rejected'
  merchantLabel,
  systemDecision = null,
  noteRequired = false,
  submitting = false,
  errorMessage = '',
  onClose,
  onSubmit,
}) {
  const [note, setNote] = useState('');

  useEffect(() => {
    if (open) {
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

  const isApprove = mode === 'approved';
  const trimmedNote = note.trim();
  const canSubmit = !submitting && (!noteRequired || trimmedNote.length > 0);
  const titleText = isApprove
    ? systemDecision === 'rejected'
      ? 'Override & approve receipt'
      : 'Approve receipt'
    : systemDecision === 'passed'
    ? 'Override & reject receipt'
    : 'Reject receipt';

  function handleSubmit(e) {
    e.preventDefault();
    if (!canSubmit) return;
    onSubmit({ decision: mode, note: trimmedNote });
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="decision-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) onClose();
      }}
    >
      <div className="rs-card w-full max-w-[460px] p-6 shadow-2xl">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 id="decision-modal-title" className="text-[18px] font-bold text-ink">
              {titleText}
            </h2>
            {merchantLabel && (
              <p className="mt-1 text-[13px] text-muted truncate">{merchantLabel}</p>
            )}
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            aria-label="Close decision dialog"
            className="inline-flex h-8 w-8 items-center justify-center rounded-[10px] text-muted hover:text-ink hover:bg-soft transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-4 space-y-4">
          {noteRequired && (
            <div className="rounded-[12px] border border-[var(--dot-amber)]/35 bg-[var(--warning-bg)] px-3.5 py-2.5 text-[13px] text-[var(--warning-text)]">
              This overrides an automatic system decision. A reason note is required for the audit log.
            </div>
          )}

          <div>
            <label htmlFor="decision-note-input" className="block text-[13px] font-semibold text-ink">
              {noteRequired ? 'Reason note (required)' : 'Note (optional)'}
            </label>
            <textarea
              id="decision-note-input"
              rows={3}
              maxLength={500}
              required={noteRequired}
              value={note}
              disabled={submitting}
              onChange={(e) => setNote(e.target.value)}
              placeholder={
                noteRequired
                  ? 'Explain why you are overriding the system decision...'
                  : 'Add an optional note for the audit trail...'
              }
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
            The original automated system decision is preserved alongside your override.
          </p>

          <div className="flex items-center justify-end gap-2.5 pt-1">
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
              disabled={!canSubmit}
              className={`inline-flex items-center gap-2 rounded-[12px] px-4 py-2 text-[13px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50 disabled:cursor-not-allowed ${
                isApprove
                  ? 'bg-[var(--dot-green)] text-white hover:opacity-95'
                  : 'bg-[var(--dot-red)] text-white hover:opacity-95'
              }`}
            >
              {submitting ? (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              ) : isApprove ? (
                <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
              ) : (
                <ShieldAlert className="h-4 w-4" aria-hidden="true" />
              )}
              {submitting
                ? 'Saving…'
                : isApprove
                ? 'Confirm approve'
                : 'Confirm reject'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
