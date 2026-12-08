import { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { LogOut, Menu, X } from 'lucide-react';
import Logo from './Logo';
import ThemeToggle from './ThemeToggle';
import UserMenu from './UserMenu';
import { useAuth } from '../context/AuthContext';

export default function PublicNavbar() {
  const [menuOpen, setMenuOpen] = useState(false);
  const location = useLocation();
  const navigate = useNavigate();
  const { user, logout } = useAuth();

  function scrollToSection(sectionId) {
    setMenuOpen(false);
    if (location.pathname !== '/') {
      navigate(`/#${sectionId}`);
      return;
    }
    const el = document.getElementById(sectionId);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  async function handleMobileLogout() {
    setMenuOpen(false);
    await logout();
    navigate('/');
  }

  return (
    <header className="bg-bg/90 backdrop-blur-sm border-b border-line sticky top-0 z-30 transition-colors duration-150">
      <div className="max-w-[1200px] mx-auto px-5 sm:px-8 h-[74px] flex items-center justify-between gap-4">
        <Logo to="/" />

        <nav className="hidden md:flex items-center gap-6" aria-label="Primary">
          <button
            type="button"
            onClick={() => scrollToSection('features')}
            className="text-[15px] font-medium text-muted hover:text-ink transition-colors duration-150 rounded-[8px] px-1.5 py-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            Features
          </button>
          <button
            type="button"
            onClick={() => scrollToSection('security')}
            className="text-[15px] font-medium text-muted hover:text-ink transition-colors duration-150 rounded-[8px] px-1.5 py-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            Security
          </button>
          {!user && (
            <Link
              to="/login"
              className="text-[15px] font-semibold text-ink hover:text-primary transition-colors duration-150 rounded-[8px] px-1.5 py-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            >
              Log in
            </Link>
          )}
          <ThemeToggle />
          {user ? (
            <div className="flex items-center gap-3">
              <Link to="/dashboard" className="rs-btn-pill-primary !py-[10px] !px-[20px] text-[14px]">
                Open workspace
              </Link>
              <UserMenu />
            </div>
          ) : (
            <Link
              to="/login?mode=signup"
              className="rs-btn-pill-primary !py-[10px] !px-[22px] text-[14px]"
            >
              Get started
            </Link>
          )}
        </nav>

        <div className="flex md:hidden items-center gap-2.5">
          <ThemeToggle />
          {user && <UserMenu />}
          <button
            type="button"
            className="inline-flex h-9 w-9 items-center justify-center rounded-[12px] border border-line bg-card text-ink hover:bg-soft transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            aria-expanded={menuOpen}
            aria-controls="public-mobile-menu"
            aria-label={menuOpen ? 'Close navigation menu' : 'Open navigation menu'}
            onClick={() => setMenuOpen((prev) => !prev)}
          >
            {menuOpen ? (
              <X className="h-5 w-5" aria-hidden="true" />
            ) : (
              <Menu className="h-5 w-5" aria-hidden="true" />
            )}
          </button>
        </div>
      </div>

      {menuOpen && (
        <nav
          id="public-mobile-menu"
          aria-label="Mobile primary"
          className="md:hidden border-t border-line bg-card px-5 py-4 space-y-3"
        >
          <button
            type="button"
            onClick={() => scrollToSection('features')}
            className="block w-full text-left py-2 text-[15px] font-medium text-muted hover:text-ink"
          >
            Features
          </button>
          <button
            type="button"
            onClick={() => scrollToSection('security')}
            className="block w-full text-left py-2 text-[15px] font-medium text-muted hover:text-ink"
          >
            Security
          </button>
          {user ? (
            <>
              <Link
                to="/dashboard"
                onClick={() => setMenuOpen(false)}
                className="rs-btn-pill-primary w-full text-center"
              >
                Open workspace
              </Link>
              <button
                type="button"
                onClick={handleMobileLogout}
                className="w-full flex items-center justify-center gap-2 py-2 text-[15px] font-medium text-[var(--danger-text)]"
              >
                <LogOut className="h-4 w-4" aria-hidden="true" />
                Log out
              </button>
            </>
          ) : (
            <>
              <Link
                to="/login"
                onClick={() => setMenuOpen(false)}
                className="block py-2 text-[15px] font-semibold text-ink hover:text-primary"
              >
                Log in
              </Link>
              <Link
                to="/login?mode=signup"
                onClick={() => setMenuOpen(false)}
                className="rs-btn-pill-primary w-full text-center"
              >
                Get started
              </Link>
            </>
          )}
        </nav>
      )}
    </header>
  );
}
