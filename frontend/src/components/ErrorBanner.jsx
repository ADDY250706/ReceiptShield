import { AlertCircle, RefreshCw } from 'lucide-react';

export default function ErrorBanner({ title, message, onRetry }) {
  return (
    <div
      role="alert"
      className="rs-card p-6 border-[var(--status-high-accent)]/35 bg-[var(--status-high-bg)] text-[var(--status-high-text)]"
    >
      <div className="flex items-start gap-3.5">
        <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--status-high-accent)]/15 text-[var(--status-high-text)]">
          <AlertCircle className="h-5 w-5" aria-hidden="true" />
        </div>
        <div className="flex-1 min-w-0">
          {title && (
            <h2 className="text-[16px] font-semibold text-[var(--status-high-text)]">
              {title}
            </h2>
          )}
          <p className="mt-1 text-[14px] leading-[20px] text-[var(--status-high-text)]">
            {message}
          </p>
          {onRetry && (
            <div className="mt-4">
              <button
                type="button"
                onClick={onRetry}
                className="rs-btn-secondary !py-2 !px-4 text-[14px]"
              >
                <RefreshCw className="h-4 w-4" aria-hidden="true" />
                Try again
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
