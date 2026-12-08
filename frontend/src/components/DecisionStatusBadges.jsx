import { Link } from 'react-router-dom';
import StatusPill from './StatusPill';
import { formatShortReceiptId } from '../utils/duplicateHelpers';
import { getDecisionBadge, getDecisionSourceLabel } from '../utils/statusMappings';

export default function DecisionStatusBadges({
  decisionInfo,
  currentUser = null,
  showShadowHint = true,
  compact = false,
}) {
  if (!decisionInfo) return null;

  const {
    systemDecision,
    finalDecision,
    decisionSource,
    decidedBy,
    duplicateOf,
    spotCheck,
  } = decisionInfo;

  const badge = getDecisionBadge(finalDecision);
  const sourceLabel = getDecisionSourceLabel(decisionSource, decidedBy, currentUser);
  const isDuplicateRejection = finalDecision === 'rejected' && Boolean(duplicateOf);
  const showShadowRecommend =
    showShadowHint &&
    finalDecision === 'needs_review' &&
    systemDecision &&
    systemDecision !== 'needs_review';
  const sysRecommendLabel =
    systemDecision === 'passed'
      ? 'System recommends: Passed'
      : systemDecision === 'rejected'
      ? 'System recommends: Rejected'
      : null;

  return (
    <div className="inline-flex items-center gap-1.5 flex-wrap">
      {isDuplicateRejection ? (
        <Link
          to={`/receipts/${duplicateOf}`}
          onClick={(e) => e.stopPropagation()}
          className="inline-flex items-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          title={`View original receipt ${formatShortReceiptId(duplicateOf)}`}
        >
          <StatusPill
            label={`Rejected: duplicate of ${formatShortReceiptId(duplicateOf)}`}
            tone="red"
            showIcon
            className="hover:underline"
          />
        </Link>
      ) : (
        <StatusPill label={badge.label} tone={badge.tone} showIcon />
      )}

      <span className="inline-flex items-center rounded-full border border-line bg-soft px-2.5 py-0.5 text-[11px] font-semibold text-muted">
        {sourceLabel}
      </span>

      {finalDecision === 'passed' && spotCheck && (
        <StatusPill label="Spot check" tone="amber" showIcon={false} showDot />
      )}

      {showShadowRecommend && sysRecommendLabel && (
        <span
          className={`inline-flex items-center rounded-full border border-dashed border-line px-2.5 py-0.5 font-medium text-muted ${
            compact ? 'text-[11px]' : 'text-[12px]'
          }`}
        >
          {sysRecommendLabel}
        </span>
      )}
    </div>
  );
}
