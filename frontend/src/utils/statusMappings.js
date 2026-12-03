// Canonical status-to-pill mappings (never uses brand gradient)

export const PILL_TONES = {
  green: 'bg-[var(--success-bg)] text-[var(--success-text)]',
  amber: 'bg-[var(--warning-bg)] text-[var(--warning-text)]',
  red: 'bg-[var(--danger-bg)] text-[var(--danger-text)]',
  neutral: 'bg-[var(--neutral-bg)] text-[var(--neutral-text)]',
};

export const DOT_COLORS = {
  green: 'bg-[var(--dot-green)]',
  amber: 'bg-[var(--dot-amber)]',
  red: 'bg-[var(--dot-red)]',
  neutral: 'bg-[var(--dot-neutral)]',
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
