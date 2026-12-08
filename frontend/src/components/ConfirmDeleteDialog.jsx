import { useEffect, useRef } from 'react';
import { Trash2, X } from 'lucide-react';

export default function ConfirmDeleteDialog({
  open,
  receiptLabel = '',
  count = 1,
  mode = 'soft', // 'soft' | 'permanent'
  submitting = false,
  onCancel,
  onConfirm,
}) {
  const dialogRef = useRef(null);

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return undefined;
    if (open) {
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

  const isMulti = count > 1;
  const isPermanent = mode === 'permanent';
  const headingText = isPermanent
    ? isMulti
      ? `Delete ${count} receipts forever?`
      : 'Delete forever?'
    : isMulti
      ? `Move ${count} receipts to trash?`
      : 'Delete receipt?';
  const bodyText = isPermanent
    ? isMulti
      ? `Permanently delete ${count} selected receipts? This removes the receipt records and stored files from ReceiptShield and cannot be undone.`
      : receiptLabel
        ? `Permanently delete "${receiptLabel}"? This removes the receipt record and stored file forever and cannot be undone.`
        : 'Permanently delete this receipt? This removes the receipt record and stored file forever and cannot be undone.'
    : isMulti
      ? `Move ${count} selected receipts to Recently deleted? They stay recoverable for 30 days before permanent purge.`
      : receiptLabel
        ? `Move "${receiptLabel}" to Recently deleted? It stays recoverable for 30 days before permanent purge.`
        : 'Move this receipt to Recently deleted? It stays recoverable for 30 days before permanent purge.';
  const confirmLabel = submitting
    ? 'Deleting...'
    : isPermanent
      ? isMulti
        ? `Delete ${count} forever`
        : 'Delete forever'
      : isMulti
        ? `Delete ${count} receipts`
        : 'Delete receipt';

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="delete-receipt-title"
      className="m-auto w-full max-w-md rounded-[20px] border border-line bg-card text-ink p-6 shadow-2xl"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <span className="h-9 w-9 rounded-[10px] bg-[var(--danger-bg)] text-[var(--danger-text)] flex items-center justify-center shrink-0">
            <Trash2 className="h-4 w-4" aria-hidden="true" />
          </span>
          <h1 id="delete-receipt-title" className="text-[18px] font-bold text-ink">
            {headingText}
          </h1>
        </div>
        <button
          type="button"
          onClick={() => dialogRef.current?.close()}
          aria-label="Close confirmation dialog"
          className="h-8 w-8 rounded-[10px] border border-line text-muted hover:text-ink hover:bg-soft flex items-center justify-center"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      <p className="mt-3 text-[14px] text-muted">{bodyText}</p>

      <div className="mt-6 flex items-center justify-end gap-2.5">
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
          type="button"
          disabled={submitting}
          onClick={() => onConfirm?.()}
          className="inline-flex items-center gap-1.5 rounded-[12px] bg-[var(--danger-bg)] text-[var(--danger-text)] hover:opacity-90 disabled:opacity-50 px-4 py-2 text-[13px] font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        >
          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
          {confirmLabel}
        </button>
      </div>
    </dialog>
  );
}
