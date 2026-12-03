export default function RiskScoreRing({ score, level }) {
  const palette =
    level === 'LOW_RISK'
      ? 'bg-[var(--success-bg)] text-[var(--success-text)]'
      : level === 'HIGH_RISK'
      ? 'bg-[var(--danger-bg)] text-[var(--danger-text)]'
      : 'bg-[var(--warning-bg)] text-[var(--warning-text)]';

  const displayScore = score === null || score === undefined ? '—' : score;

  return (
    <div
      className={`h-[68px] w-[68px] rounded-full flex items-center justify-center shrink-0 ${palette}`}
      aria-label={`Risk score ${displayScore}`}
    >
      <span className="text-[26px] font-extrabold leading-none tracking-[-0.02em]">
        {displayScore}
      </span>
    </div>
  );
}
