import { AlertTriangle } from 'lucide-react';
import {
  formatCheckedTimestamp,
  formatReviewedDateShort,
  getCheckedTimestampValue,
  resolveReceiptDateDisplay,
} from '../utils/formatDate';
import { formatActorName } from '../utils/statusMappings';

export function ReceiptDateCell({ item, className = '' }) {
  const info = resolveReceiptDateDisplay(item);

  if (info.status === 'unclear') {
    return (
      <span
        tabIndex={0}
        title={info.tooltip}
        aria-label={`Date unclear. ${info.tooltip}`}
        className={`group relative inline-flex items-center gap-1.5 text-[var(--warning-text)] font-medium rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary cursor-help ${className}`}
      >
        <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span>{info.label}</span>
        <span
          role="tooltip"
          className="pointer-events-none invisible opacity-0 group-hover:visible group-hover:opacity-100 group-focus:visible group-focus:opacity-100 transition-opacity absolute left-0 bottom-full mb-1.5 z-30 whitespace-nowrap rounded-[10px] bg-ink px-2.5 py-1 text-[11px] font-medium text-card shadow-lg"
        >
          {info.tooltip}
        </span>
      </span>
    );
  }

  if (info.status === 'missing') {
    return <span className={`text-muted ${className}`}>{info.label}</span>;
  }

  return <span className={`text-ink font-medium ${className}`}>{info.label}</span>;
}

export function CheckedOnCell({ item, className = '' }) {
  const ts = getCheckedTimestampValue(item);
  const info = formatCheckedTimestamp(ts);

  if (!info.tooltip) {
    return <span className={`text-muted ${className}`}>{info.label}</span>;
  }

  return (
    <span
      tabIndex={0}
      title={info.tooltip}
      aria-label={`Checked on ${info.tooltip}`}
      className={`group relative inline-flex items-center rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary cursor-help text-muted ${className}`}
    >
      <span>{info.label}</span>
      <span
        role="tooltip"
        className="pointer-events-none invisible opacity-0 group-hover:visible group-hover:opacity-100 group-focus:visible group-focus:opacity-100 transition-opacity absolute left-0 bottom-full mb-1.5 z-30 whitespace-nowrap rounded-[10px] bg-ink px-2.5 py-1 text-[11px] font-medium text-card shadow-lg"
      >
        {info.tooltip}
      </span>
    </span>
  );
}

export function ReviewedByLine({ item, currentUser = null, className = '' }) {
  const isReviewed =
    item?.decision_source === 'user' ||
    item?.decisionInfo?.decisionSource === 'user' ||
    item?.review_status === 'approved' ||
    item?.review_status === 'rejected';
  if (!isReviewed) return null;

  const rawBy = item?.reviewed_by ?? item?.decisionInfo?.decidedBy ?? item?.decided_by ?? null;
  const rawAt = item?.reviewed_at ?? item?.decisionInfo?.decidedAt ?? item?.decided_at ?? null;
  if (!rawBy && !rawAt) return null;

  const actor = formatActorName(rawBy, currentUser);
  const when = formatReviewedDateShort(rawAt);

  return (
    <p className={`text-[11px] text-muted ${className}`}>
      Reviewed by {actor}
      {when ? ` on ${when}` : ''}
    </p>
  );
}

export function ReceiptDates({ item, variant = 'inline', className = '' }) {
  if (variant === 'stacked') {
    return (
      <div className={`text-[12px] space-y-0.5 ${className}`}>
        <div className="flex items-center gap-1.5 flex-wrap">
          <span className="text-muted">Receipt date:</span>
          <ReceiptDateCell item={item} />
        </div>
        <div className="flex items-center gap-1.5 flex-wrap">
          <span className="text-muted">Checked:</span>
          <CheckedOnCell item={item} />
        </div>
      </div>
    );
  }

  return (
    <div className={`flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] ${className}`}>
      <span className="inline-flex items-center gap-1.5">
        <span className="text-muted">Receipt date:</span>
        <ReceiptDateCell item={item} />
      </span>
      <span className="text-muted" aria-hidden="true">
        ·
      </span>
      <span className="inline-flex items-center gap-1.5">
        <span className="text-muted">Checked on:</span>
        <CheckedOnCell item={item} className="text-ink font-medium" />
      </span>
    </div>
  );
}
