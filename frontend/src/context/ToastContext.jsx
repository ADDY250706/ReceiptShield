import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { CheckCircle2, AlertCircle, X } from 'lucide-react';

const ToastContext = createContext(null);

export function ToastProvider({ children }) {
  const [toasts, setToasts] = useState([]);
  const timersRef = useRef(new Map());

  const removeToast = useCallback((id) => {
    const existingTimer = timersRef.current.get(id);
    if (existingTimer) {
      clearTimeout(existingTimer);
      timersRef.current.delete(id);
    }
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      timers.forEach((timerId) => clearTimeout(timerId));
      timers.clear();
    };
  }, []);

  const showToast = useCallback(
    (message, type = 'success', options = {}) => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const duration =
        typeof options?.duration === 'number' && options.duration > 0
          ? options.duration
          : 4000;

      setToasts((prev) => [
        ...prev,
        {
          id,
          message,
          type,
          actionLabel: options?.actionLabel || null,
          onAction: typeof options?.onAction === 'function' ? options.onAction : null,
          secondaryActionLabel: options?.secondaryActionLabel || null,
          onSecondaryAction:
            typeof options?.onSecondaryAction === 'function' ? options.onSecondaryAction : null,
        },
      ]);

      const timerId = setTimeout(() => {
        timersRef.current.delete(id);
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, duration);
      timersRef.current.set(id, timerId);
      return id;
    },
    []
  );

  return (
    <ToastContext.Provider value={{ showToast, removeToast }}>
      {children}
      <div
        aria-live="polite"
        aria-atomic="true"
        className="fixed bottom-5 right-5 z-50 flex flex-col gap-2.5 max-w-[400px] w-[calc(100vw-2.5rem)] pointer-events-none"
      >
        {toasts.map((toast) => {
          const isError = toast.type === 'error';
          return (
            <div
              key={toast.id}
              role="status"
              className={`pointer-events-auto flex items-center gap-3 rounded-[16px] border px-4 py-3 shadow-lg text-[14px] font-medium transition-colors duration-150 ${
                isError
                  ? 'bg-[var(--danger-bg)] border-[var(--dot-red)]/35 text-[var(--danger-text)]'
                  : 'bg-card border-line text-ink'
              }`}
            >
              {isError ? (
                <AlertCircle
                  className="h-4 w-4 shrink-0 text-[var(--dot-red)]"
                  aria-hidden="true"
                />
              ) : (
                <CheckCircle2
                  className="h-4 w-4 shrink-0 text-[var(--dot-green)]"
                  aria-hidden="true"
                />
              )}
              <span className="flex-1 min-w-0">{toast.message}</span>
              {toast.actionLabel && toast.onAction && (
                <button
                  type="button"
                  onClick={() => {
                    const cb = toast.onAction;
                    removeToast(toast.id);
                    cb();
                  }}
                  className="shrink-0 rounded-[10px] border border-line bg-soft px-2.5 py-1 text-[12px] font-bold text-primary dark:text-active-nav-text hover:bg-card transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                >
                  {toast.actionLabel}
                </button>
              )}
              {toast.secondaryActionLabel && toast.onSecondaryAction && (
                <button
                  type="button"
                  onClick={() => {
                    const cb = toast.onSecondaryAction;
                    removeToast(toast.id);
                    cb();
                  }}
                  className="shrink-0 rounded-[10px] border border-line bg-soft px-2.5 py-1 text-[12px] font-bold text-ink hover:bg-card transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                >
                  {toast.secondaryActionLabel}
                </button>
              )}
              <button
                type="button"
                onClick={() => removeToast(toast.id)}
                aria-label="Dismiss notification"
                className="rounded-full p-1 hover:bg-soft transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          );
        })}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast() {
  const ctx = useContext(ToastContext);
  if (!ctx) {
    throw new Error('useToast must be used inside ToastProvider');
  }
  return ctx;
}
