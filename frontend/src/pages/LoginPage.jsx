import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { Eye, EyeOff } from 'lucide-react';
import Logo from '../components/Logo';
import ThemeToggle from '../components/ThemeToggle';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';

const RIGHT_CHIPS = [
  { label: 'Receipt verified', dotClass: 'bg-[var(--dot-green)]' },
  { label: 'Duplicate caught', dotClass: 'bg-[var(--dot-amber)]' },
  { label: 'Edit detected', dotClass: 'bg-[var(--dot-red)]' },
];

export default function LoginPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const { showToast } = useToast();
  const {
    user,
    initializing,
    isConfigured,
    authNotice,
    clearAuthNotice,
    signInWithGoogle,
    signInWithEmail,
    signUpWithEmail,
    sendPasswordReset,
  } = useAuth();

  const initialModeParam = searchParams.get('mode');
  const [mode, setMode] = useState(
    initialModeParam === 'signup' || initialModeParam === 'reset' ? initialModeParam : 'signin'
  );
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [rememberMe, setRememberMe] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  const [fieldErrors, setFieldErrors] = useState({ name: '', email: '', password: '' });
  const [formError, setFormError] = useState('');
  const [infoMessage, setInfoMessage] = useState('');

  const destination = location.state?.from?.pathname || '/upload';

  useEffect(() => {
    const paramMode = searchParams.get('mode');
    if (paramMode === 'signup' || paramMode === 'reset') {
      setMode(paramMode);
    } else if (!paramMode) {
      setMode((prev) => (prev === 'signup' ? 'signin' : prev));
    }
  }, [searchParams]);

  useEffect(() => {
    if (!initializing && user) {
      navigate(destination, { replace: true });
    }
  }, [user, initializing, destination, navigate]);

  function switchMode(nextMode) {
    setMode(nextMode);
    if (nextMode === 'signup' || nextMode === 'reset') {
      setSearchParams({ mode: nextMode }, { replace: true });
    } else {
      setSearchParams({}, { replace: true });
    }
    setFieldErrors({ name: '', email: '', password: '' });
    setFormError('');
    setInfoMessage('');
    clearAuthNotice();
  }

  function validateFields() {
    const errors = { name: '', email: '', password: '' };
    const trimmedEmail = email.trim();

    if (mode === 'signup' && !name.trim()) {
      errors.name = 'Please enter your name.';
    }
    if (!trimmedEmail) {
      errors.email = 'Please enter your work email.';
    } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      errors.email = 'Enter a valid email address.';
    }
    if (mode !== 'reset') {
      if (!password) {
        errors.password = 'Please enter your password.';
      } else if (mode === 'signup' && password.length < 6) {
        errors.password = 'Password must be at least 6 characters.';
      }
    }

    setFieldErrors(errors);
    return !errors.name && !errors.email && !errors.password;
  }

  async function handleGoogleLogin() {
    setFormError('');
    setInfoMessage('');
    setSubmitting(true);
    try {
      await signInWithGoogle();
    } catch (err) {
      console.error('Google sign-in error:', err);
      setFormError(err?.message || 'Unable to sign in with Google.');
    } finally {
      setSubmitting(false);
    }
  }

  function handleAppleLoginNotice() {
    setFormError('');
    setInfoMessage('Apple sign-in is not enabled in this workspace. Please continue with Google or email.');
  }

  async function handleSubmit(e) {
    e.preventDefault();
    setFormError('');
    setInfoMessage('');

    if (!validateFields()) return;

    setSubmitting(true);
    try {
      if (mode === 'signin') {
        await signInWithEmail(email, password);
      } else if (mode === 'signup') {
        await signUpWithEmail(email, password, name);
        showToast('Verification email sent. Please check your inbox.');
      } else {
        await sendPasswordReset(email);
        setInfoMessage('Password reset email sent. Check your inbox for instructions.');
        showToast('Password reset email sent.');
      }
    } catch (err) {
      console.error('Authentication error:', err);
      setFormError(err?.message || 'Unable to complete your request.');
    } finally {
      setSubmitting(false);
    }
  }

  const heading =
    mode === 'signup'
      ? 'Create your account'
      : mode === 'reset'
      ? 'Reset password'
      : 'Welcome back';

  const subtitle =
    mode === 'signup'
      ? 'Create your account to start verifying receipts.'
      : mode === 'reset'
      ? 'Enter your work email and we will send a reset link.'
      : 'Sign in to your account to continue.';

  return (
    <div className="min-h-screen grid grid-cols-1 min-[900px]:grid-cols-2 bg-bg text-ink">
      {/* Left column: Auth form */}
      <div className="flex flex-col justify-between px-6 py-7 sm:px-12 sm:py-9">
        <div className="flex items-center justify-between gap-4">
          <Logo to="/" />
          <ThemeToggle />
        </div>

        <main className="my-10 w-full max-w-[400px] mx-auto">
          <h1 className="text-[36px] sm:text-[42px] font-extrabold leading-[1.1] tracking-[-0.03em] text-ink">
            {heading}
          </h1>
          <p className="mt-2.5 text-[15px] text-muted">{subtitle}</p>

          {!isConfigured && (
            <div
              role="alert"
              className="mt-5 rounded-[14px] border border-[var(--dot-amber)]/35 bg-[var(--warning-bg)] px-4 py-3 text-[13px] text-[var(--warning-text)]"
            >
              Sign-in is not configured in this environment. Add Firebase configuration variables to continue.
            </div>
          )}

          {authNotice && (
            <div
              role="status"
              className="mt-5 rounded-[14px] border border-line bg-soft px-4 py-3 text-[13px] text-ink"
            >
              {authNotice}
            </div>
          )}

          {formError && (
            <div
              role="alert"
              className="mt-5 rounded-[14px] border border-[var(--dot-red)]/35 bg-[var(--danger-bg)] px-4 py-3 text-[13px] text-[var(--danger-text)]"
            >
              {formError}
            </div>
          )}

          {infoMessage && (
            <div
              role="status"
              className="mt-5 rounded-[14px] border border-[var(--dot-green)]/35 bg-[var(--success-bg)] px-4 py-3 text-[13px] text-[var(--success-text)]"
            >
              {infoMessage}
            </div>
          )}

          <form onSubmit={handleSubmit} noValidate className="mt-7 space-y-4">
            {mode === 'signup' && (
              <div>
                <label htmlFor="signup-name" className="block text-[14px] font-medium text-ink">
                  Name
                </label>
                <input
                  id="signup-name"
                  type="text"
                  autoComplete="name"
                  placeholder="Alex Morgan"
                  value={name}
                  onChange={(e) => {
                    setName(e.target.value);
                    if (fieldErrors.name) setFieldErrors((prev) => ({ ...prev, name: '' }));
                  }}
                  aria-invalid={Boolean(fieldErrors.name)}
                  aria-describedby={fieldErrors.name ? 'signup-name-error' : undefined}
                  disabled={!isConfigured}
                  className="mt-1.5 rs-input"
                />
                {fieldErrors.name && (
                  <p id="signup-name-error" className="mt-1.5 text-[12px] text-[var(--danger-text)]">
                    {fieldErrors.name}
                  </p>
                )}
              </div>
            )}

            <div>
              <label htmlFor="login-email" className="block text-[14px] font-medium text-ink">
                Work email
              </label>
              <input
                id="login-email"
                type="email"
                autoComplete="email"
                placeholder="you@company.com"
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  if (fieldErrors.email) setFieldErrors((prev) => ({ ...prev, email: '' }));
                }}
                aria-invalid={Boolean(fieldErrors.email)}
                aria-describedby={fieldErrors.email ? 'login-email-error' : undefined}
                disabled={!isConfigured}
                className="mt-1.5 rs-input"
              />
              {fieldErrors.email && (
                <p id="login-email-error" className="mt-1.5 text-[12px] text-[var(--danger-text)]">
                  {fieldErrors.email}
                </p>
              )}
            </div>

            {mode !== 'reset' && (
              <div>
                <label htmlFor="login-password" className="block text-[14px] font-medium text-ink">
                  Password
                </label>
                <div className="relative mt-1.5">
                  <input
                    id="login-password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
                    placeholder="Enter password"
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value);
                      if (fieldErrors.password) setFieldErrors((prev) => ({ ...prev, password: '' }));
                    }}
                    aria-invalid={Boolean(fieldErrors.password)}
                    aria-describedby={fieldErrors.password ? 'login-password-error' : undefined}
                    disabled={!isConfigured}
                    className="rs-input !pr-11"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    aria-pressed={showPassword}
                    disabled={!isConfigured}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 inline-flex h-8 w-8 items-center justify-center rounded-[10px] text-muted hover:text-ink hover:bg-soft transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                  >
                    {showPassword ? (
                      <EyeOff className="h-4 w-4" aria-hidden="true" />
                    ) : (
                      <Eye className="h-4 w-4" aria-hidden="true" />
                    )}
                  </button>
                </div>
                {fieldErrors.password && (
                  <p id="login-password-error" className="mt-1.5 text-[12px] text-[var(--danger-text)]">
                    {fieldErrors.password}
                  </p>
                )}
              </div>
            )}

            {mode === 'signin' && (
              <div className="flex items-center justify-between gap-3 pt-0.5">
                <label className="inline-flex items-center gap-2 text-[13px] text-muted cursor-pointer">
                  <input
                    type="checkbox"
                    checked={rememberMe}
                    onChange={(e) => setRememberMe(e.target.checked)}
                    className="h-4 w-4 rounded border-line accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                  />
                  <span>Remember me</span>
                </label>

                <button
                  type="button"
                  onClick={() => switchMode('reset')}
                  className="text-[13px] font-semibold text-primary dark:text-active-nav-text hover:underline rounded px-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                >
                  Forgot password?
                </button>
              </div>
            )}

            <button
              type="submit"
              disabled={submitting || !isConfigured}
              className="w-full rs-btn-primary !rounded-[14px] !py-3"
            >
              {submitting
                ? 'Please wait…'
                : mode === 'reset'
                ? 'Send reset email'
                : 'Continue'}
            </button>
          </form>

          {mode !== 'reset' && (
            <>
              <div className="my-5 flex items-center gap-3 text-[12px] text-muted">
                <span className="h-px flex-1 bg-line" aria-hidden="true" />
                <span>or</span>
                <span className="h-px flex-1 bg-line" aria-hidden="true" />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <button
                  type="button"
                  disabled={submitting || !isConfigured}
                  onClick={handleGoogleLogin}
                  className="rs-btn-secondary !rounded-[14px] !py-2.5 text-[14px]"
                >
                  Google
                </button>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={handleAppleLoginNotice}
                  className="rs-btn-secondary !rounded-[14px] !py-2.5 text-[14px]"
                >
                  Apple
                </button>
              </div>
            </>
          )}

          <div className="mt-6 text-center text-[14px] text-muted">
            {mode === 'signin' ? (
              <p>
                Don&apos;t have an account?{' '}
                <button
                  type="button"
                  onClick={() => switchMode('signup')}
                  className="font-semibold text-primary dark:text-active-nav-text hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded px-1"
                >
                  Sign up
                </button>
              </p>
            ) : (
              <p>
                Already have an account?{' '}
                <button
                  type="button"
                  onClick={() => switchMode('signin')}
                  className="font-semibold text-primary dark:text-active-nav-text hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded px-1"
                >
                  Sign in
                </button>
              </p>
            )}
          </div>
        </main>

        <div className="flex items-center justify-between text-[12px] text-muted">
          <span>© 2026 ReceiptShield</span>
          <div className="flex items-center gap-3">
            <Link to="/privacy" className="hover:text-ink transition-colors duration-150">
              Privacy
            </Link>
            <span aria-hidden="true">·</span>
            <Link to="/terms" className="hover:text-ink transition-colors duration-150">
              Terms
            </Link>
          </div>
        </div>
      </div>

      {/* Right column: Soft-surface panel hidden below 900px */}
      <aside
        className="hidden min-[900px]:flex p-5"
        aria-label="Verification highlights"
      >
        <div className="relative w-full rounded-[20px] bg-soft border border-line p-10 flex flex-col justify-between overflow-hidden">
          <div className="hero-editorial-grid absolute inset-0 pointer-events-none" aria-hidden="true" />

          <div className="relative flex flex-wrap gap-3">
            {RIGHT_CHIPS.map((chip) => (
              <span
                key={chip.label}
                className="inline-flex items-center gap-2 rounded-full border border-line bg-card px-4 py-2 shadow-card text-[13px] font-semibold text-ink"
              >
                <span className={`h-2 w-2 rounded-full ${chip.dotClass}`} aria-hidden="true" />
                {chip.label}
              </span>
            ))}
          </div>

          <div className="relative my-auto py-10 max-w-[340px] mx-auto w-full">
            <div className="rs-card shadow-hero p-7">
              <div className="space-y-3">
                <div className="h-3 w-28 rounded-full rs-placeholder-bar" />
                <div className="h-2.5 w-full rounded-full rs-placeholder-bar-soft" />
                <div className="h-2.5 w-4/5 rounded-full rs-placeholder-bar-soft" />
                <div className="h-2.5 w-3/4 rounded-full rs-placeholder-bar-soft" />
              </div>
              <div className="mt-5 pt-4 border-t border-dashed border-line flex items-center justify-between">
                <span className="text-[12px] font-mono uppercase tracking-wider text-muted">
                  Review status
                </span>
                <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--success-bg)] text-[var(--success-text)] px-3 py-1 text-[12px] font-semibold">
                  <span className="h-2 w-2 rounded-full bg-[var(--dot-green)]" aria-hidden="true" />
                  Verified
                </span>
              </div>
            </div>
          </div>

          <div className="relative">
            <p className="text-[34px] xl:text-[40px] font-extrabold leading-[1.12] tracking-[-0.03em] text-ink max-w-[380px]">
              Know every receipt is <span className="brand-gradient-text">real.</span>
            </p>
          </div>
        </div>
      </aside>
    </div>
  );
}
