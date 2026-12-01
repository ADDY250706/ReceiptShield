// Canonical status-to-pill mappings (semantic verification colors independent of brand theme)

export const PILL_TONES = {
  green: 'bg-[var(--status-pass-bg)] text-[var(--status-pass-text)]',
  amber: 'bg-[var(--status-review-bg)] text-[var(--status-review-text)]',
  red: 'bg-[var(--status-high-bg)] text-[var(--status-high-text)]',
  neutral: 'bg-[var(--status-neutral-bg)] text-[var(--status-neutral-text)]',
  info: 'bg-[var(--status-info-bg)] text-[var(--status-info-text)]',
};

export function getCheckStatusBadge(status) {
  switch (status) {
    case 'PASS':
      return { label: 'Passed', tone: 'green' };
    case 'CLEAR':
      return { label: 'Clear', tone: 'green' };
    case 'MATCH':
      return { label: 'Match found', tone: 'red' };
    case 'MISMATCH':
      return { label: 'Mismatch', tone: 'red' };
    case 'POTENTIAL_MATCH':
      return { label: 'Possible match', tone: 'amber' };
    case 'INCOMPLETE':
      return { label: 'Incomplete', tone: 'amber' };
    case 'REVIEW_REQUIRED':
      return { label: 'Needs review', tone: 'amber' };
    case 'ERROR':
      return { label: 'Error', tone: 'red' };
    case 'NOT_CHECKED':
    case 'NOT_ENOUGH_DATA':
    case 'NOT_AVAILABLE':
    default:
      return { label: 'Not checked', tone: 'neutral' };
  }
}

export function getRiskLevelBadge(level) {
  switch (level) {
    case 'LOW_RISK':
      return { label: 'Low risk', tone: 'green' };
    case 'REVIEW_REQUIRED':
      return { label: 'Needs review', tone: 'amber' };
    case 'HIGH_RISK':
      return { label: 'High risk', tone: 'red' };
    default:
      return { label: 'Needs review', tone: 'amber' };
  }
}

export function getOverallDuplicateStatus(duplicate) {
  if (!duplicate) return 'NOT_CHECKED';
  const statuses = [
    duplicate.exact_file?.status,
    duplicate.visual_similarity?.status,
    duplicate.transaction?.status,
  ].filter(Boolean);

  if (statuses.includes('MATCH')) return 'MATCH';
  if (statuses.includes('ERROR')) return 'ERROR';
  if (statuses.includes('POTENTIAL_MATCH')) return 'POTENTIAL_MATCH';
  if (statuses.length > 0 && statuses.every((s) => s === 'CLEAR')) return 'PASS';
  if (statuses.includes('CLEAR')) return 'CLEAR';
  return 'NOT_CHECKED';
}
