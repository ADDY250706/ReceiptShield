import { DOT_COLORS, PILL_TONES } from '../utils/statusMappings';

export default function StatusPill({ label, tone = 'neutral', showDot = false, className = '' }) {
  const toneClasses = PILL_TONES[tone] || PILL_TONES.neutral;
  const dotColor = DOT_COLORS[tone] || DOT_COLORS.neutral;

  return (
    <span
      className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[12px] leading-[16px] font-semibold whitespace-nowrap ${toneClasses} ${className}`}
    >
      {showDot && <span className={`h-2 w-2 rounded-full ${dotColor}`} aria-hidden="true" />}
      {label}
    </span>
  );
}
