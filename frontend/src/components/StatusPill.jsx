import { AlertTriangle, CheckCircle2, Info, ShieldAlert } from 'lucide-react';
import { DOT_COLORS, PILL_TONES } from '../utils/statusMappings';

const TONE_ICONS = {
  green: CheckCircle2,
  amber: AlertTriangle,
  red: ShieldAlert,
  neutral: Info,
};

export default function StatusPill({
  label,
  tone = 'neutral',
  showDot = false,
  showIcon = true,
  className = '',
}) {
  const toneClasses = PILL_TONES[tone] || PILL_TONES.neutral;
  const dotColor = DOT_COLORS[tone] || DOT_COLORS.neutral;
  const Icon = TONE_ICONS[tone] || Info;

  return (
    <span
      className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[12px] leading-[16px] font-semibold whitespace-nowrap ${toneClasses} ${className}`}
    >
      {showIcon ? (
        <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      ) : showDot ? (
        <span className={`h-2 w-2 rounded-full ${dotColor}`} aria-hidden="true" />
      ) : null}
      {label}
    </span>
  );
}
