import { Link } from 'react-router-dom';

export function LogoMark({ className = 'h-8 w-8' }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <path
        d="M6.5 6.5L16 3.5l9.5 3v10.2c0 4.6-2 8.4-4.7 11.2L18.4 25.5 16 28l-2.4-2.5-2.4 2.4C8.5 25.1 6.5 21.3 6.5 16.7V6.5Z"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinejoin="round"
      />
      <path
        d="M11.5 15.2l3 3 6-6"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export default function Logo({
  to = '/',
  iconOnly = false,
  dark = false,
  className = '',
}) {
  const content = (
    <span className={`inline-flex items-center gap-2.5 ${className}`}>
      <span
        className={`inline-flex h-8 w-8 items-center justify-center rounded-[8px] shrink-0 transition-colors duration-150 ${
          dark
            ? 'bg-[#D6B36A] text-[#17233B]'
            : 'bg-[#17233B] text-[#E3C783] dark:bg-[#D6B36A] dark:text-[#17233B]'
        }`}
      >
        <LogoMark className="h-5 w-5" />
      </span>
      {!iconOnly && (
        <span
          className={`text-[18px] font-bold tracking-[-0.015em] ${
            dark ? 'text-[#F8FAFC]' : 'text-text-primary'
          }`}
        >
          ReceiptShield
        </span>
      )}
    </span>
  );

  if (!to) return content;

  return (
    <Link
      to={to}
      aria-label={iconOnly ? 'ReceiptShield home' : undefined}
      className="inline-flex items-center rounded-[8px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
    >
      {content}
    </Link>
  );
}
