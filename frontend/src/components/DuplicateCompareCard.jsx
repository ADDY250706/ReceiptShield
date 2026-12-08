import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  CheckCircle2,
  CopyCheck,
  ExternalLink,
  FileImage,
  Loader2,
  RotateCcw,
  ShieldAlert,
} from 'lucide-react';
import StatusPill from './StatusPill';
import { CheckedOnCell, ReceiptDateCell } from './ReceiptDates';
import { fetchReceiptFileBlobUrl } from '../services/api';
import { formatCheckedTimestamp } from '../utils/formatDate';
import { formatMoney } from '../utils/formatters';
import {
  compareSummaryFields,
  formatShortReceiptId,
} from '../utils/duplicateHelpers';

function ReceiptThumb({ receiptId, imageUrl, alt }) {
  const [src, setSrc] = useState('');
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    let objectUrl = '';

    async function resolveThumb() {
      setFailed(false);
      if (imageUrl && !String(imageUrl).includes('/api/')) {
        setSrc(imageUrl);
        return;
      }
      if (!receiptId) {
        setFailed(true);
        return;
      }
      try {
        const res = await fetchReceiptFileBlobUrl(receiptId);
        objectUrl = res.objectUrl;
        if (!active) {
          URL.revokeObjectURL(res.objectUrl);
          return;
        }
        if (res.contentType.includes('pdf')) {
          setFailed(true);
          return;
        }
        setSrc(res.objectUrl);
      } catch {
        if (active) setFailed(true);
      }
    }

    resolveThumb();
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [receiptId, imageUrl]);

  if (failed || !src) {
    return (
      <div className="h-16 w-16 rounded-[10px] border border-line bg-soft flex items-center justify-center text-muted shrink-0">
        <FileImage className="h-5 w-5" aria-hidden="true" />
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      onError={() => setFailed(true)}
      className="h-16 w-16 rounded-[10px] border border-line object-cover bg-soft shrink-0"
    />
  );
}

function CompareFieldRow({ label, value, differs = false, mono = false }) {
  return (
    <div
      className={`flex items-start justify-between gap-2 rounded-[8px] px-2 py-1 text-[12px] ${
        differs ? 'bg-[var(--warning-bg)]/55 text-[var(--warning-text)]' : ''
      }`}
    >
      <span className="text-muted shrink-0">{label}</span>
      <span
        className={`text-right font-medium text-ink break-words ${mono ? 'font-mono text-[11px]' : ''}`}
      >
        {value || 'Not found'}
        {differs && (
          <span className="ml-1.5 inline-block rounded-full bg-[var(--warning-bg)] text-[var(--warning-text)] px-1.5 py-0.2 text-[10px] font-bold">
            Differs
          </span>
        )}
      </span>
    </div>
  );
}

export default function DuplicateCompareCard({
  currentSummary,
  duplicateInfo,
  onOpenConfirmDuplicate,
  onOpenNotDuplicate,
  onUndoDuplicate,
  onRestoreDeletedMatch,
  restoringMatchId = null,
  actionLoading = null, // 'confirm' | 'dismiss' | 'undo' | null
  actionError = '',
  hideUndo = false,
}) {
  const matches = duplicateInfo?.matches || [];
  const defaultId = duplicateInfo?.originalId || matches[0]?.matched_receipt_id || '';
  const [selectedMatchId, setSelectedMatchId] = useState(defaultId);

  useEffect(() => {
    setSelectedMatchId(defaultId);
  }, [defaultId]);

  if (!duplicateInfo) return null;

  const activeMatch =
    matches.find((m) => m.matched_receipt_id === selectedMatchId) || matches[0] || null;

  const originalSummary = activeMatch?.summary || null;
  const diffs = activeMatch
    ? compareSummaryFields(currentSummary, originalSummary)
    : {};

  const primaryTypeLabel = activeMatch?.matchTypeLabel || 'Duplicate match';
  const similaritySuffix =
    activeMatch?.similarityPct !== null && activeMatch?.similarityPct !== undefined
      ? ` · ${activeMatch.similarityPct}%`
      : '';

  const formatAmt = (s) =>
    s && s.total !== null && s.total !== undefined
      ? formatMoney(s.total, s.currency, {
          includeCode: Boolean(s.currency),
          printedSymbol: s.currencySymbol,
        })
      : 'Not found';

  return (
    <div className="rounded-[14px] border border-line bg-bg/70 p-4 space-y-4">
      <div className="flex items-center justify-between gap-2.5 flex-wrap">
        <div className="flex items-center gap-2 flex-wrap">
          {duplicateInfo.isConfirmedDuplicate ? (
            <StatusPill
              label={`Duplicate of ${duplicateInfo.shortOriginalId}`}
              tone="red"
              showIcon
            />
          ) : duplicateInfo.isNotDuplicate ? (
            <StatusPill label="Marked not a duplicate" tone="green" showIcon />
          ) : (
            <StatusPill
              label={`Possible duplicate · ${primaryTypeLabel}${similaritySuffix}`}
              tone="amber"
              showIcon
            />
          )}

          {activeMatch && matches.length > 1 && (
            <span className="text-[12px] text-muted font-medium">
              ({matches.length} matches found)
            </span>
          )}
        </div>

        {activeMatch && activeMatch.permanentlyDeleted ? (
          <StatusPill
            label={`Matched receipt: permanently deleted (${formatShortReceiptId(activeMatch.matched_receipt_id)})`}
            tone="red"
            showIcon
          />
        ) : activeMatch && activeMatch.matchedReceiptDeleted ? (
          <div className="flex items-center gap-2 flex-wrap">
            <StatusPill label="Matches a deleted receipt" tone="amber" showIcon />
            <Link
              to={`/receipts/${activeMatch.matched_receipt_id}`}
              className="inline-flex items-center gap-1 text-[12px] font-semibold text-primary dark:text-active-nav-text hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded"
            >
              View ({formatShortReceiptId(activeMatch.matched_receipt_id)})
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
            {onRestoreDeletedMatch && (
              <button
                type="button"
                disabled={restoringMatchId === activeMatch.matched_receipt_id}
                onClick={() => onRestoreDeletedMatch(activeMatch.matched_receipt_id)}
                className="rs-btn-secondary !py-1 !px-2.5 text-[12px]"
              >
                {restoringMatchId === activeMatch.matched_receipt_id ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                Restore
              </button>
            )}
          </div>
        ) : activeMatch ? (
          <Link
            to={`/receipts/${activeMatch.matched_receipt_id}`}
            className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-primary dark:text-active-nav-text hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded"
          >
            View original ({formatShortReceiptId(activeMatch.matched_receipt_id)})
            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
          </Link>
        ) : null}
      </div>

      {matches.length > 1 && duplicateInfo.isUnresolved && (
        <div className="flex items-center gap-2.5 flex-wrap text-[12px]">
          <label
            htmlFor={`orig-select-${currentSummary?.receipt_id || 'detail'}`}
            className="font-semibold text-ink"
          >
            Compare against original:
          </label>
          <select
            id={`orig-select-${currentSummary?.receipt_id || 'detail'}`}
            value={activeMatch?.matched_receipt_id || ''}
            onChange={(e) => setSelectedMatchId(e.target.value)}
            className="rs-input !w-auto !py-1.5 !px-2.5 !text-[12px]"
          >
            {matches.map((m, idx) => {
              const sim =
                m.similarityPct !== null && m.similarityPct !== undefined
                  ? ` (${m.similarityPct}%)`
                  : '';
              const earliestTag = idx === 0 ? ' — Earliest' : '';
              return (
                <option key={`${m.matched_receipt_id}-${m.match_type}`} value={m.matched_receipt_id}>
                  {formatShortReceiptId(m.matched_receipt_id)} · {m.summary?.merchant || 'Receipt'} ·{' '}
                  {m.matchTypeLabel}
                  {sim}
                  {earliestTag}
                </option>
              );
            })}
          </select>
        </div>
      )}

      {activeMatch && originalSummary && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
          {/* Original column */}
          <div className="rounded-[12px] border border-line bg-card p-3.5 space-y-2.5">
            <div className="flex items-center gap-3">
              <ReceiptThumb
                receiptId={originalSummary.receipt_id}
                imageUrl={originalSummary.image_url}
                alt={`Original receipt ${formatShortReceiptId(originalSummary.receipt_id)}`}
              />
              <div className="min-w-0">
                <span className="inline-flex items-center rounded-full bg-soft px-2 py-0.5 text-[11px] font-semibold text-muted">
                  {activeMatch.permanentlyDeleted
                    ? 'Permanently deleted receipt'
                    : `Original ${matches[0]?.matched_receipt_id === originalSummary.receipt_id ? '(earliest upload)' : ''}`}
                </span>
                <p className="mt-1 text-[13px] font-bold text-ink truncate">
                  {originalSummary.merchant ||
                    (activeMatch.permanentlyDeleted ? 'Matched receipt: permanently deleted' : 'Not found')}
                </p>
                <p className="text-[11px] font-mono text-muted">
                  {formatShortReceiptId(originalSummary.receipt_id)}
                </p>
              </div>
            </div>
            <div className="space-y-1 pt-1 border-t border-line/70">
              <CompareFieldRow
                label="Merchant"
                value={originalSummary.merchant}
                differs={!activeMatch.permanentlyDeleted && diffs.merchant}
              />
              {!activeMatch.permanentlyDeleted && (
                <CompareFieldRow
                  label="Receipt date"
                  value={<ReceiptDateCell item={{ raw_receipt_date: originalSummary.date }} />}
                  differs={diffs.date}
                />
              )}
              <CompareFieldRow
                label="Amount"
                value={formatAmt(originalSummary)}
                differs={!activeMatch.permanentlyDeleted && diffs.amount}
              />
              {!activeMatch.permanentlyDeleted && (
                <CompareFieldRow
                  label="Invoice no."
                  value={originalSummary.invoice_number}
                  differs={diffs.invoice_number}
                  mono
                />
              )}
              {activeMatch.permanentlyDeleted ? (
                <CompareFieldRow
                  label="Deleted on"
                  value={
                    activeMatch.deletedAt
                      ? formatCheckedTimestamp(activeMatch.deletedAt).label
                      : 'Permanently deleted'
                  }
                />
              ) : (
                <CompareFieldRow
                  label="Checked on"
                  value={<CheckedOnCell item={{ checked_at: originalSummary.uploaded_at }} />}
                  differs={diffs.uploaded_at}
                />
              )}
            </div>
          </div>

          {/* This receipt column */}
          <div className="rounded-[12px] border border-line bg-card p-3.5 space-y-2.5">
            <div className="flex items-center gap-3">
              <ReceiptThumb
                receiptId={currentSummary?.receipt_id}
                imageUrl={currentSummary?.image_url}
                alt={`Current receipt ${formatShortReceiptId(currentSummary?.receipt_id)}`}
              />
              <div className="min-w-0">
                <span className="inline-flex items-center rounded-full bg-active-nav-bg px-2 py-0.5 text-[11px] font-semibold text-active-nav-text">
                  This receipt
                </span>
                <p className="mt-1 text-[13px] font-bold text-ink truncate">
                  {currentSummary?.merchant || 'Not found'}
                </p>
                <p className="text-[11px] font-mono text-muted">
                  {formatShortReceiptId(currentSummary?.receipt_id)}
                </p>
              </div>
            </div>
            <div className="space-y-1 pt-1 border-t border-line/70">
              <CompareFieldRow
                label="Merchant"
                value={currentSummary?.merchant}
                differs={diffs.merchant}
              />
              <CompareFieldRow
                label="Receipt date"
                value={<ReceiptDateCell item={{ raw_receipt_date: currentSummary?.date }} />}
                differs={diffs.date}
              />
              <CompareFieldRow
                label="Amount"
                value={formatAmt(currentSummary)}
                differs={diffs.amount}
              />
              <CompareFieldRow
                label="Invoice no."
                value={currentSummary?.invoice_number}
                differs={diffs.invoice_number}
                mono
              />
              <CompareFieldRow
                label="Checked on"
                value={<CheckedOnCell item={{ checked_at: currentSummary?.uploaded_at }} />}
                differs={diffs.uploaded_at}
              />
            </div>
          </div>
        </div>
      )}

      {duplicateInfo.note && (
        <p className="text-[12px] text-muted">
          <strong className="text-ink">Decision note:</strong> {duplicateInfo.note}
        </p>
      )}

      {actionError && (
        <div
          role="alert"
          className="rounded-[10px] border border-[var(--dot-red)]/35 bg-[var(--danger-bg)] px-3 py-2 text-[12px] text-[var(--danger-text)]"
        >
          {actionError}
        </div>
      )}

      {duplicateInfo.isUnresolved && activeMatch && (
        <div className="flex items-center gap-2.5 flex-wrap pt-1">
          <button
            type="button"
            disabled={Boolean(actionLoading)}
            onClick={() => onOpenConfirmDuplicate?.(activeMatch)}
            className="rs-btn-primary !py-2 !px-3.5 text-[13px]"
          >
            {actionLoading === 'confirm' ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <CopyCheck className="h-4 w-4" aria-hidden="true" />
            )}
            Confirm duplicate
          </button>

          <button
            type="button"
            disabled={Boolean(actionLoading)}
            onClick={() => onOpenNotDuplicate?.(activeMatch)}
            className="rs-btn-secondary !py-2 !px-3.5 text-[13px]"
          >
            {actionLoading === 'dismiss' ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
            )}
            Not a duplicate
          </button>
        </div>
      )}

      {(duplicateInfo.isConfirmedDuplicate || duplicateInfo.isNotDuplicate) && !hideUndo && onUndoDuplicate && (
        <div className="flex items-center justify-between gap-2 flex-wrap pt-1">
          <span className="inline-flex items-center gap-1.5 text-[12px] text-muted">
            <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
            {duplicateInfo.isConfirmedDuplicate
              ? `Marked duplicate of ${duplicateInfo.shortOriginalId} and excluded from totals.`
              : 'Duplicate flag dismissed based on reviewer decision.'}
          </span>
          <button
            type="button"
            disabled={Boolean(actionLoading)}
            onClick={onUndoDuplicate}
            className="rs-btn-secondary !py-1.5 !px-3 text-[12px]"
          >
            {actionLoading === 'undo' ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            Undo decision
          </button>
        </div>
      )}
    </div>
  );
}
