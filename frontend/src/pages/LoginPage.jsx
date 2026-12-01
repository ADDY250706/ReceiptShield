import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import Logo from '../components/Logo';
import ThemeToggle from '../components/ThemeToggle';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';

export default function LoginPage() {
  const navigate = useNavigate();
  const location = useLocation();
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

  const [mode, setMode] = useState('signin'); // 'signin' | 'signup' | 'reset'
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [infoMessage, setInfoMessage] = useState('');

  const destination = location.state?.from?.pathname || '/upload';

  useEffect(() => {
    if (!initializing && user) {
      navigate(destination, { replace: true });
    }
  }, [user, initializing, destination, navigate]);

  function switchMode(nextMode) {
    setMode(nextMode);
    setErrorMessage('');
    setInfoMessage('');
    clearAuthNotice();
  }

  async function handleGoogleLogin() {
    setErrorMessage('');
    setInfoMessage('');
    setSubmitting(true);
    try {
      await signInWithGoogle();
    } catch (err) {
      setErrorMessage(err?.message || 'Unable to sign in with Google.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSubmit(e) {
    e.preventDefault();
    setErrorMessage('');
    setInfoMessage('');

    if (!email.trim()) {
      setErrorMessage('Please enter your email address.');
      return;
    }
    if (mode !== 'reset' && !password) {
      setErrorMessage('Please enter your password.');
      return;
    }

    setSubmitting(true);
    try {
      if (mode === 'signin') {
        await signInWithEmail(email, password);
      } else if (mode === 'signup') {
        await signUpWithEmail(email, password);
        showToast('Verification email sent. Please check your inbox.');
      } else {
        await sendPasswordReset(email);
        setInfoMessage('Password reset email sent. Check your inbox for instructions.');
        showToast('Password reset email sent.');
      }
    } catch (err) {
      setErrorMessage(err?.message || 'Unable to complete your request.');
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
      ? 'Sign up to start verifying receipts.'
      : mode === 'reset'
      ? 'Enter your email and we will send a reset link.'
      : 'Log in to your account.';

  return (
    <div className="min-h-screen grid grid-cols-1 lg:grid-cols-2 bg-background">
      {/* Left deep navy panel */}
      <aside className="bg-[#17233B] dark:bg-[#111B2E] border-b lg:border-b-0 lg:border-r border-[#2B374B] text-[#F8FAFC] px-7 py-8 sm:px-12 sm:py-10 flex flex-col justify-between min-h-[210px] lg:min-h-screen">
        <div className="flex items-center justify-between gap-4">
          <Logo to="/" dark />
          <div className="lg:hidden">
            <ThemeToggle onDarkSurface />
          </div>
        </div>

        <div className="my-10 lg:my-0">
          <span className="inline-block h-0.5 w-10 bg-[#D6B36A] mb-5" aria-hidden="true" />
          <h1 className="text-[30px] sm:text-[42px] font-bold leading-[1.15] tracking-[-0.025em] max-w-[380px] text-[#F8FAFC]">
            Know every receipt is real.
          </h1>
        </div>

        <p className="text-[13px] text-[#94A3B8]">© 2026 ReceiptShield</p>
      </aside>

      {/* Right form panel */}
      <main className="relative flex items-center justify-center px-6 py-12 sm:px-12 bg-background">
        <div className="hidden lg:block absolute top-8 right-10">
          <ThemeToggle />
        </div>

        <div className="w-full max-w-[400px] rs-card p-7 sm:p-8">
          <h2 className="text-[26px] font-bold tracking-[-0.02em] text-text-primary">
            {heading}
          </h2>
          <p className="mt-1.5 text-[15px] text-text-secondary">{subtitle}</p>

          {!isConfigured && (
            <div
              role="alert"
              className="mt-5 rounded-[8px] border border-[var(--status-review-accent)]/40 bg-[var(--status-review-bg)] px-4 py-3 text-[13px] text-[var(--status-review-text)]"
            >
              Sign-in is not configured in this environment. Add Firebase configuration variables to continue.
            </div>
          )}

          {authNotice && (
            <div
              role="status"
              className="mt-5 rounded-[8px] border border-border bg-surface-secondary px-4 py-3 text-[13px] text-text-primary"
            >
              {authNotice}
            </div>
          )}

          {errorMessage && (
            <div
              role="alert"
              className="mt-5 rounded-[8px] border border-[var(--status-high-accent)]/40 bg-[var(--status-high-bg)] px-4 py-3 text-[13px] text-[var(--status-high-text)]"
            >
              {errorMessage}
            </div>
          )}

          {infoMessage && (
            <div
              role="status"
              className="mt-5 rounded-[8px] border border-[var(--status-pass-accent)]/40 bg-[var(--status-pass-bg)] px-4 py-3 text-[13px] text-[var(--status-pass-text)]"
            >
              {infoMessage}
            </div>
          )}

          {mode !== 'reset' && (
            <>
              <button
                type="button"
                disabled={submitting || !isConfigured}
                onClick={handleGoogleLogin}
                className="mt-7 w-full rs-btn-secondary"
              >
                Continue with Google
              </button>

              <div className="my-5 text-center text-[13px] text-text-muted">or</div>
            </>
          )}

          <form onSubmit={handleSubmit} className={`space-y-4 ${mode === 'reset' ? 'mt-7' : ''}`}>
            <div>
              <label
                htmlFor="login-email"
                className="block text-[14px] font-medium text-text-primary"
              >
                Email
              </label>
              <input
                id="login-email"
                type="email"
                autoComplete="email"
                placeholder="you@company.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                disabled={!isConfigured}
                className="mt-1.5 rs-input"
              />
            </div>

            {mode !== 'reset' && (
              <div>
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor="login-password"
                    className="block text-[14px] font-medium text-text-primary"
                  >
                    Password
                  </label>
                  {mode === 'signin' && (
                    <button
                      type="button"
                      onClick={() => switchMode('reset')}
                      className="text-[13px] font-medium text-accent-hover dark:text-accent hover:underline"
                    >
                      Forgot password?
                    </button>
                  )}
                </div>
                <input
                  id="login-password"
                  type="password"
                  autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
                  placeholder="Enter password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  disabled={!isConfigured}
                  className="mt-1.5 rs-input"
                />
              </div>
            )}

            <button
              type="submit"
              disabled={submitting || !isConfigured}
              className="mt-2 w-full rs-btn-primary"
            >
              {submitting
                ? 'Please wait...'
                : mode === 'signup'
                ? 'Create account'
                : mode === 'reset'
                ? 'Send reset email'
                : 'Log in'}
            </button>
          </form>

          <div className="mt-6 text-center text-[14px] text-text-secondary">
            {mode === 'signin' ? (
              <p>
                New here?{' '}
                <button
                  type="button"
                  onClick={() => switchMode('signup')}
                  className="font-semibold text-accent-hover dark:text-accent hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring rounded"
                >
                  Create an account
                </button>
              </p>
            ) : (
              <p>
                Already have an account?{' '}
                <button
                  type="button"
                  onClick={() => switchMode('signin')}
                  className="font-semibold text-accent-hover dark:text-accent hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring rounded"
                >
                  Log in
                </button>
              </p>
            )}
          </div>

          <p className="mt-6 text-center text-[12px] text-text-muted">
            <Link to="/privacy" className="hover:underline">
              Privacy
            </Link>{' '}
            ·{' '}
            <Link to="/terms" className="hover:underline">
              Terms
            </Link>
          </p>
        </div>
      </main>
    </div>
  );
}
