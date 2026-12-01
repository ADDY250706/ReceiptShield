import { PILL_TONES } from '../utils/statusMappings';

export default function StatusPill({ label, tone = 'neutral', className = '' }) {
  const toneClasses = PILL_TONES[tone] || PILL_TONES.neutral;
  return (
    <span
      className={`inline-flex items-center px-3 py-1 rounded-full text-[12px] leading-[16px] font-semibold whitespace-nowrap ${toneClasses} ${className}`}
    >
      {label}
    </span>
  );
}
