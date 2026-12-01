export default function RiskScoreRing({ score, level }) {
  const palette =
    level === 'LOW_RISK'
      ? 'bg-[var(--status-pass-bg)] text-[var(--status-pass-text)] border-[var(--status-pass-accent)]/25'
      : level === 'HIGH_RISK'
      ? 'bg-[var(--status-high-bg)] text-[var(--status-high-text)] border-[var(--status-high-accent)]/25'
      : 'bg-[var(--status-review-bg)] text-[var(--status-review-text)] border-[var(--status-review-accent)]/25';

  const displayScore = score === null || score === undefined ? '—' : score;

  return (
    <div
      className={`h-[68px] w-[68px] rounded-full border flex items-center justify-center shrink-0 ${palette}`}
      aria-label={`Risk score ${displayScore}`}
    >
      <span className="text-[28px] font-bold leading-none tracking-[-0.02em]">
        {displayScore}
      </span>
    </div>
  );
}
