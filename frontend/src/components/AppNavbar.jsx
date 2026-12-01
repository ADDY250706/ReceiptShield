import { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { LogOut, Menu, X } from 'lucide-react';
import Logo from './Logo';
import ThemeToggle from './ThemeToggle';
import UserMenu from './UserMenu';
import { useAuth } from '../context/AuthContext';

export default function AppNavbar() {
  const location = useLocation();
  const navigate = useNavigate();
  const { user, logout } = useAuth();
  const [menuOpen, setMenuOpen] = useState(false);

  const isUpload = location.pathname === '/upload';
  const isReceipts = location.pathname.startsWith('/receipts');

  const displayName = user?.displayName || 'Account';
  const email = user?.email || '';

  async function handleLogout() {
    setMenuOpen(false);
    await logout();
    navigate('/login');
  }

  return (
    <header className="bg-navbar border-b border-border transition-colors duration-150">
      <div className="max-w-[1200px] mx-auto px-5 sm:px-8 h-[68px] flex items-center justify-between gap-4">
        <Logo to="/" />

        <nav className="hidden sm:flex items-center gap-6" aria-label="Workspace">
          <Link
            to="/upload"
            aria-current={isUpload ? 'page' : undefined}
            className={`text-[15px] transition-colors duration-150 pb-0.5 ${
              isUpload
                ? 'font-semibold text-accent-hover dark:text-accent border-b-2 border-accent'
                : 'font-medium text-text-secondary hover:text-text-primary'
            }`}
          >
            Upload
          </Link>
          <Link
            to="/receipts"
            aria-current={isReceipts ? 'page' : undefined}
            className={`text-[15px] transition-colors duration-150 pb-0.5 ${
              isReceipts
                ? 'font-semibold text-accent-hover dark:text-accent border-b-2 border-accent'
                : 'font-medium text-text-secondary hover:text-text-primary'
            }`}
          >
            Receipts
          </Link>

          <ThemeToggle />
          <UserMenu />
        </nav>

        <div className="flex sm:hidden items-center gap-2">
          <ThemeToggle />
          <UserMenu onAfterLogout={() => setMenuOpen(false)} />
          <button
            type="button"
            className="inline-flex items-center justify-center p-2 rounded-[8px] border border-input-border bg-surface text-text-primary hover:bg-hover-background transition-colors duration-150"
            aria-expanded={menuOpen}
            aria-controls="app-mobile-menu"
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
          id="app-mobile-menu"
          aria-label="Mobile workspace"
          className="sm:hidden border-t border-border bg-navbar px-5 py-3 space-y-1.5"
        >
          <div className="py-2 border-b border-border">
            <p className="text-[14px] font-semibold text-text-primary truncate">
              {displayName}
            </p>
            {email && (
              <p className="text-[12px] text-text-secondary truncate">{email}</p>
            )}
          </div>
          <Link
            to="/upload"
            onClick={() => setMenuOpen(false)}
            aria-current={isUpload ? 'page' : undefined}
            className={`block py-2 text-[15px] ${
              isUpload
                ? 'font-semibold text-accent-hover dark:text-accent'
                : 'font-medium text-text-secondary'
            }`}
          >
            Upload
          </Link>
          <Link
            to="/receipts"
            onClick={() => setMenuOpen(false)}
            aria-current={isReceipts ? 'page' : undefined}
            className={`block py-2 text-[15px] ${
              isReceipts
                ? 'font-semibold text-accent-hover dark:text-accent'
                : 'font-medium text-text-secondary'
            }`}
          >
            Receipts
          </Link>
          <button
            type="button"
            onClick={handleLogout}
            className="w-full flex items-center gap-2 py-2 text-left text-[15px] font-medium text-[var(--status-high-text)]"
          >
            <LogOut className="h-4 w-4" aria-hidden="true" />
            Log out
          </button>
        </nav>
      )}
    </header>
  );
}
