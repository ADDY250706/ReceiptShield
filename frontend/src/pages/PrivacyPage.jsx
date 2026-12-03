import { Link } from 'react-router-dom';
import PublicNavbar from '../components/PublicNavbar';
import Logo from '../components/Logo';

export default function PrivacyPage() {
  return (
    <div className="min-h-screen flex flex-col bg-bg text-ink">
      <PublicNavbar />

      <main className="flex-1 max-w-[760px] w-full mx-auto px-5 sm:px-8 py-12">
        <div className="rs-card p-8">
          <h1 className="text-[28px] font-extrabold tracking-[-0.02em]">Privacy Policy</h1>
          <p className="mt-4 text-[15px] leading-[24px] text-muted">[TO BE ADDED BY TEAM]</p>
          <div className="mt-6">
            <Link to="/" className="rs-btn-pill-secondary">
              Back to home
            </Link>
          </div>
        </div>
      </main>

      <footer className="border-t border-line bg-card py-8">
        <div className="max-w-[1200px] mx-auto px-5 sm:px-8 flex items-center justify-between text-[13px] text-muted">
          <Logo to="/" />
          <span>© 2026 ReceiptShield</span>
        </div>
      </footer>
    </div>
  );
}
