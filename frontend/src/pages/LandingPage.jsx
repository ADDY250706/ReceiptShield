import { useEffect } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Scan, Calculator, Copy, Eye, Lock, FileCheck2, UserCheck } from 'lucide-react';
import PublicNavbar from '../components/PublicNavbar';
import Logo, { LogoMark } from '../components/Logo';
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

function HeroVerificationIllustration() {
  return (
    <div
      className="rs-card shadow-hero p-7 sm:p-9 max-w-[520px] w-full lg:ml-auto"
      aria-label="Receipt verification workflow illustration"
    >
      <div className="flex items-center justify-between gap-4 pb-5 border-b border-border">
        <div className="flex items-center gap-3.5">
          <div className="h-11 w-11 rounded-[8px] bg-[#17233B] text-[#E3C783] dark:bg-[#D6B36A] dark:text-[#17233B] flex items-center justify-center">
            <LogoMark className="h-6 w-6" />
          </div>
          <div className="space-y-2">
            <div className="h-3.5 w-36 rounded-full bg-text-primary/15" />
            <div className="h-2.5 w-24 rounded-full bg-text-muted/25" />
          </div>
        </div>
        <span className="inline-flex h-7 w-24 rounded-full bg-[var(--status-pass-bg)] border border-[var(--status-pass-accent)]/20" />
      </div>

      {/* Abstract receipt + verification checklist illustration (no fake numbers or merchants) */}
      <div className="mt-6 grid grid-cols-12 gap-5 items-center">
        <div className="col-span-5 rounded-[10px] border border-border bg-surface-secondary p-5">
          <div className="mx-auto h-3 w-16 rounded-full bg-input-border" />
          <div className="mt-5 space-y-3">
            <div className="h-2.5 w-full rounded-full bg-border" />
            <div className="h-2.5 w-4/5 rounded-full bg-border" />
            <div className="h-2.5 w-full rounded-full bg-border" />
            <div className="h-2.5 w-3/4 rounded-full bg-border" />
          </div>
          <div className="mt-6 pt-3.5 border-t border-dashed border-input-border flex justify-between">
            <div className="h-2.5 w-9 rounded-full bg-text-muted/35" />
            <div className="h-2.5 w-14 rounded-full bg-accent/65" />
          </div>
        </div>

        <div className="col-span-7 space-y-3.5">
          {['Totals add up', 'Duplicate check', 'Required details', 'Image check'].map((label) => (
            <div
              key={label}
              className="flex items-center justify-between gap-2 rounded-[8px] border border-border bg-surface px-4 py-3"
            >
              <span className="text-[14px] font-medium text-text-primary">{label}</span>
              <span
                className="h-2.5 w-2.5 rounded-full bg-[var(--status-pass-accent)]"
                aria-hidden="true"
              />
            </div>
          ))}
        </div>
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
    <div className="min-h-screen flex flex-col bg-background text-text-primary">
      <PublicNavbar />

      <main className="flex-1">
        {/* Hero section */}
        <section className="bg-surface border-b border-border transition-colors duration-150">
          <div className="max-w-[1200px] mx-auto px-5 sm:px-8 py-14 sm:py-20 lg:py-24">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-center">
              <div className="lg:col-span-6">
                <span className="inline-flex items-center px-3 py-1 rounded-full bg-accent-background text-accent-foreground border border-border text-[12px] font-semibold">
                  Expense verification
                </span>

                <h1 className="mt-5 text-[38px] sm:text-[54px] font-bold leading-[1.06] tracking-[-0.03em] text-text-primary">
                  Know every receipt is real.
                </h1>

                <p className="mt-5 text-[17px] sm:text-[18px] leading-[1.55] text-text-secondary max-w-[460px]">
                  Catch errors, duplicates and edited receipts before they reach your books.
                </p>

                <div className="mt-8 flex flex-wrap items-center gap-3.5">
                  <Link to="/upload" className="rs-btn-primary">
                    Upload a receipt
                  </Link>
                  {user ? (
                    <Link to="/receipts" className="rs-btn-secondary">
                      View receipts
                    </Link>
                  ) : (
                    <Link to="/login" className="rs-btn-secondary">
                      Log in
                    </Link>
                  )}
                </div>
              </div>

              <div className="lg:col-span-6">
                <HeroVerificationIllustration />
              </div>
            </div>
          </div>
        </section>

        {/* Features section */}
        <section id="features" className="bg-background py-16 sm:py-20">
          <div className="max-w-[1200px] mx-auto px-5 sm:px-8">
            <h2 className="text-center text-[26px] sm:text-[32px] font-bold tracking-[-0.02em] text-text-primary">
              Everything you need to review with confidence
            </h2>

            <div className="mt-10 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6">
              {FEATURES.map((feature) => {
                const Icon = feature.icon;
                return (
                  <div
                    key={feature.title}
                    className="rs-card p-7 sm:p-8 min-h-[220px] flex flex-col"
                  >
                    <div className="h-12 w-12 rounded-[10px] bg-accent-background text-accent-foreground border border-border flex items-center justify-center">
                      <Icon className="h-6 w-6" aria-hidden="true" />
                    </div>
                    <h3 className="mt-6 text-[18px] font-bold text-text-primary">
                      {feature.title}
                    </h3>
                    <p className="mt-2.5 text-[15px] leading-[23px] text-text-secondary">
                      {feature.description}
                    </p>
                  </div>
                );
              })}
            </div>

            {/* Security section */}
            <div id="security" className="mt-20 pt-4">
              <h2 className="text-center text-[24px] sm:text-[30px] font-bold tracking-[-0.02em] text-text-primary">
                Designed for careful expense review
              </h2>
              <div className="mt-10 grid grid-cols-1 md:grid-cols-3 gap-6">
                {SECURITY_POINTS.map((item) => {
                  const Icon = item.icon;
                  return (
                    <div
                      key={item.title}
                      className="rs-card p-7 sm:p-8 min-h-[210px] flex flex-col"
                    >
                      <div className="h-12 w-12 rounded-[10px] bg-accent-background text-accent-foreground border border-border flex items-center justify-center">
                        <Icon className="h-6 w-6" aria-hidden="true" />
                      </div>
                      <h3 className="mt-5 text-[18px] font-bold text-text-primary">
                        {item.title}
                      </h3>
                      <p className="mt-2.5 text-[15px] leading-[23px] text-text-secondary">
                        {item.description}
                      </p>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Deep Navy CTA banner */}
            <div className="mt-16 bg-[#17233B] dark:bg-[#111B2E] border border-[#2B374B] rounded-[12px] px-8 py-10 sm:px-12 sm:py-12 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-6">
              <h2 className="text-[24px] sm:text-[28px] font-bold tracking-[-0.02em] text-[#F8FAFC]">
                Start checking receipts today.
              </h2>
              <Link to="/upload" className="rs-btn-accent shrink-0">
                Get started
              </Link>
            </div>
          </div>
        </section>
      </main>

      <footer className="bg-navbar border-t border-border py-8 transition-colors duration-150">
        <div className="max-w-[1200px] mx-auto px-5 sm:px-8 flex flex-col sm:flex-row items-center justify-between gap-4 text-[13px] text-text-secondary">
          <div className="flex items-center gap-4">
            <Logo to="/" />
            <span>© 2026 ReceiptShield</span>
          </div>
          <div className="flex items-center gap-3">
            <Link to="/privacy" className="hover:text-text-primary transition-colors duration-150">
              Privacy
            </Link>
            <span aria-hidden="true">·</span>
            <Link to="/terms" className="hover:text-text-primary transition-colors duration-150">
              Terms
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
