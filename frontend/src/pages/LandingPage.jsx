import { useEffect } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Scan, Calculator, Copy, Eye, Lock, FileCheck2, UserCheck } from 'lucide-react';
import PublicNavbar from '../components/PublicNavbar';
import Logo from '../components/Logo';
import { useAuth } from '../context/AuthContext';

const FEATURES = [
  {
    icon: Scan,
    title: 'Instant extraction',
    description: 'Read merchant, items and totals straight from the image.',
  },
  {
    icon: Calculator,
    title: 'Math checks',
    description: "Spot totals and tax that don't add up.",
  },
  {
    icon: Copy,
    title: 'Duplicate detection',
    description: 'Find receipts submitted more than once.',
  },
  {
    icon: Eye,
    title: 'Edit detection',
    description: 'Flag areas of an image that look altered.',
  },
];

const SECURITY_POINTS = [
  {
    icon: Lock,
    title: 'Private account access',
    description: 'Only signed-in users can upload documents and view their own verification history.',
  },
  {
    icon: FileCheck2,
    title: 'Original upload preserved',
    description: 'Every receipt image or PDF stays intact alongside the extracted record and report.',
  },
  {
    icon: UserCheck,
    title: 'Built for human review',
    description: 'Automated checks highlight items for a person to confirm before any payout.',
  },
];

const FLOATING_CHIPS = [
  {
    label: 'Totals add up',
    dotClass: 'bg-[var(--dot-green)]',
    positionClass: 'sm:-top-4 sm:left-4',
  },
  {
    label: 'Duplicate check passed',
    dotClass: 'bg-[var(--dot-green)]',
    positionClass: 'sm:top-10 sm:-right-4',
  },
  {
    label: 'Edit detected',
    dotClass: 'bg-[var(--dot-red)]',
    positionClass: 'sm:bottom-16 sm:-left-4',
  },
  {
    label: 'Risk score 12 / 100',
    dotClass: 'bg-[var(--dot-amber)]',
    positionClass: 'sm:-bottom-4 sm:right-6',
  },
];

function HeroPreviewPanel() {
  return (
    <div
      className="rounded-[20px] bg-soft border border-line p-5 sm:p-10 relative max-w-[540px] w-full lg:ml-auto"
      aria-label="Receipt verification preview illustration"
    >
      <div className="relative mx-auto max-w-[320px]">
        <div className="rs-card shadow-hero p-6 sm:p-7">
          {/* Receipt header placeholder */}
          <div className="flex flex-col items-center space-y-2 pb-5 border-b border-line">
            <div className="h-3.5 w-28 rounded-full rs-placeholder-bar" />
            <div className="h-2.5 w-20 rounded-full rs-placeholder-bar-soft" />
          </div>

          {/* Line item placeholders */}
          <div className="py-5 space-y-3.5">
            <div className="flex items-center justify-between gap-4">
              <div className="h-2.5 w-28 rounded-full rs-placeholder-bar" />
              <div className="h-2.5 w-12 rounded-full rs-placeholder-bar" />
            </div>
            <div className="flex items-center justify-between gap-4">
              <div className="h-2.5 w-24 rounded-full rs-placeholder-bar-soft" />
              <div className="h-2.5 w-10 rounded-full rs-placeholder-bar-soft" />
            </div>
            <div className="flex items-center justify-between gap-4">
              <div className="h-2.5 w-32 rounded-full rs-placeholder-bar" />
              <div className="h-2.5 w-14 rounded-full rs-placeholder-bar" />
            </div>
            <div className="flex items-center justify-between gap-4">
              <div className="h-2.5 w-20 rounded-full rs-placeholder-bar-soft" />
              <div className="h-2.5 w-10 rounded-full rs-placeholder-bar-soft" />
            </div>
          </div>

          {/* Dashed divider + Total row with red-outlined flagged region */}
          <div className="pt-4 border-t border-dashed border-line flex items-center justify-between gap-3">
            <span className="text-[13px] font-bold text-ink">Total</span>
            <div className="rounded-[8px] border-2 border-[var(--dot-red)] bg-[var(--danger-bg)]/55 px-2.5 py-1.5">
              <div className="h-3 w-16 rounded-full bg-[var(--dot-red)]/45" />
            </div>
          </div>
        </div>
      </div>

      {/* Floating status chips */}
      <div className="mt-5 grid grid-cols-1 min-[420px]:grid-cols-2 gap-2.5 sm:mt-0 sm:block">
        {FLOATING_CHIPS.map((chip) => (
          <div
            key={chip.label}
            className={`sm:absolute ${chip.positionClass} inline-flex items-center gap-2 rounded-full border border-line bg-card px-3.5 py-2 shadow-card text-[12px] font-semibold text-ink`}
          >
            <span className={`h-2 w-2 rounded-full shrink-0 ${chip.dotClass}`} aria-hidden="true" />
            <span>{chip.label}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

export default function LandingPage() {
  const location = useLocation();
  const { user } = useAuth();

  useEffect(() => {
    if (location.hash) {
      const target = document.getElementById(location.hash.slice(1));
      if (target) {
        target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    }
  }, [location.hash]);

  return (
    <div className="min-h-screen flex flex-col bg-bg text-ink">
      <PublicNavbar />

      <main className="flex-1">
        {/* Hero section with subtle editorial grid & dotted circle texture */}
        <section className="relative overflow-hidden border-b border-line bg-bg">
          <div className="hero-editorial-grid absolute inset-0 pointer-events-none" aria-hidden="true" />
          <div
            className="hero-dotted-circle absolute -top-24 right-[6%] h-[420px] w-[420px] rounded-full pointer-events-none hidden lg:block"
            aria-hidden="true"
          />

          <div className="relative max-w-[1200px] mx-auto px-5 sm:px-8 py-16 sm:py-24 lg:py-28">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-12 items-center">
              <div className="lg:col-span-6">
                <span className="inline-flex items-center font-mono text-[12px] font-semibold uppercase tracking-[0.06em] px-3.5 py-1.5 rounded-full bg-active-nav-bg text-active-nav-text">
                  Expense verification
                </span>

                <h1 className="mt-6 text-[42px] sm:text-[56px] lg:text-[66px] font-extrabold leading-[1.03] tracking-[-0.035em] text-ink">
                  Know every receipt is <span className="brand-gradient-text">real.</span>
                </h1>

                <p className="mt-6 text-[17px] sm:text-[18px] leading-[1.6] text-muted max-w-[470px]">
                  Catch errors, duplicates and edited receipts before they reach your books.
                </p>

                <div className="mt-8 flex flex-wrap items-center gap-3.5">
                  <Link to="/upload" className="rs-btn-pill-primary">
                    Upload a receipt
                  </Link>
                  {user ? (
                    <Link to="/receipts" className="rs-btn-pill-secondary">
                      View receipts
                    </Link>
                  ) : (
                    <Link to="/login" className="rs-btn-pill-secondary">
                      Log in
                    </Link>
                  )}
                </div>
              </div>

              <div className="lg:col-span-6">
                <HeroPreviewPanel />
              </div>
            </div>
          </div>
        </section>

        {/* Features section */}
        <section id="features" className="bg-bg py-16 sm:py-24">
          <div className="max-w-[1200px] mx-auto px-5 sm:px-8">
            <h2 className="text-center text-[28px] sm:text-[34px] font-extrabold tracking-[-0.025em] text-ink">
              Everything you need to review with confidence
            </h2>

            <div className="mt-12 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6">
              {FEATURES.map((feature) => {
                const Icon = feature.icon;
                return (
                  <div key={feature.title} className="rs-card p-7 sm:p-8 flex flex-col">
                    <div className="h-12 w-12 rounded-[14px] bg-soft text-ink flex items-center justify-center">
                      <Icon className="h-5 w-5" aria-hidden="true" />
                    </div>
                    <h3 className="mt-6 text-[18px] font-bold text-ink">{feature.title}</h3>
                    <p className="mt-2.5 text-[15px] leading-[24px] text-muted">
                      {feature.description}
                    </p>
                  </div>
                );
              })}
            </div>

            {/* Security section */}
            <div id="security" className="mt-20 sm:mt-24 pt-4">
              <h2 className="text-center text-[26px] sm:text-[32px] font-extrabold tracking-[-0.025em] text-ink">
                Designed for careful expense review
              </h2>

              <div className="mt-10 grid grid-cols-1 md:grid-cols-3 gap-6">
                {SECURITY_POINTS.map((item) => {
                  const Icon = item.icon;
                  return (
                    <div key={item.title} className="rs-card p-7 sm:p-8 flex flex-col">
                      <div className="h-12 w-12 rounded-[14px] bg-soft text-ink flex items-center justify-center">
                        <Icon className="h-5 w-5" aria-hidden="true" />
                      </div>
                      <h3 className="mt-6 text-[18px] font-bold text-ink">{item.title}</h3>
                      <p className="mt-2.5 text-[15px] leading-[24px] text-muted">
                        {item.description}
                      </p>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Closing CTA band (solid card, solid primary pill button, no gradients) */}
            <div className="mt-20 rs-card p-8 sm:p-12 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-6">
              <div>
                <h2 className="text-[26px] sm:text-[32px] font-extrabold tracking-[-0.025em] text-ink">
                  Start checking receipts today.
                </h2>
                <p className="mt-2 text-[15px] text-muted">
                  Verify uploaded receipts in seconds before approval.
                </p>
              </div>
              <Link to={user ? '/upload' : '/login?mode=signup'} className="rs-btn-pill-primary shrink-0">
                Get started
              </Link>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-line bg-card py-8 transition-colors duration-150">
        <div className="max-w-[1200px] mx-auto px-5 sm:px-8 flex flex-col sm:flex-row items-center justify-between gap-4 text-[13px] text-muted">
          <div className="flex items-center gap-4">
            <Logo to="/" />
            <span>© 2026 ReceiptShield</span>
          </div>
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
      </footer>
    </div>
  );
}
