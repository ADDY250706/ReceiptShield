import { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import {
  BarChart3,
  FileText,
  Flag,
  LayoutDashboard,
  LogOut,
  Menu,
  Plus,
  Settings,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import Logo from './Logo';
import ThemeToggle from './ThemeToggle';
import UserMenu from './UserMenu';
import { useAuth } from '../context/AuthContext';

export default function AppShell({
  title,
  subtitle,
  backTo,
  backLabel = 'Back',
  headerActions,
  rightRail,
  children,
}) {
  const location = useLocation();
  const navigate = useNavigate();
  const { user, logout } = useAuth();
  const [drawerOpen, setDrawerOpen] = useState(false);

  const isDashboard = location.pathname === '/dashboard';
  const isUpload = location.pathname === '/upload';
  const isReceipts = location.pathname.startsWith('/receipts');
  const isFlagged = location.pathname === '/flagged';
  const isReports = location.pathname === '/reports';
  const isDeleted = location.pathname === '/deleted';
  const isSettings = location.pathname === '/settings';

  const navItems = [
    { to: '/dashboard', label: 'Dashboard', icon: LayoutDashboard, active: isDashboard },
    { to: '/upload', label: 'Upload', icon: Upload, active: isUpload },
    { to: '/receipts', label: 'Receipts', icon: FileText, active: isReceipts },
    { to: '/flagged', label: 'Flagged', icon: Flag, active: isFlagged },
    { to: '/reports', label: 'Reports', icon: BarChart3, active: isReports },
    { to: '/deleted', label: 'Recently deleted', icon: Trash2, active: isDeleted },
    { to: '/settings', label: 'Settings', icon: Settings, active: isSettings },
  ];

  async function handleMobileLogout() {
    setDrawerOpen(false);
    await logout();
    navigate('/');
  }

  return (
    <div className="min-h-screen flex flex-col lg:flex-row bg-bg text-ink">
      {/* Desktop Left Sidebar (230px) */}
      <aside
        className="hidden lg:flex lg:flex-col lg:w-[230px] shrink-0 bg-rail border-r border-line transition-colors duration-150"
        aria-label="Sidebar navigation"
      >
        <div className="p-6 pb-5">
          <Logo to="/" />
        </div>

        <nav className="px-3.5 py-2 space-y-1.5 flex-1" aria-label="Workspace">
          {navItems.map((item) => {
            const Icon = item.icon;
            return (
              <Link
                key={item.to}
                to={item.to}
                aria-current={item.active ? 'page' : undefined}
                className={`flex items-center gap-3 px-3.5 py-2.5 rounded-[12px] text-[15px] transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                  item.active
                    ? 'bg-active-nav-bg text-active-nav-text font-semibold'
                    : 'text-muted hover:text-ink hover:bg-soft font-medium'
                }`}
              >
                <Icon className="h-[18px] w-[18px] shrink-0" aria-hidden="true" />
                <span>{item.label}</span>
              </Link>
            );
          })}
        </nav>

        {user && (
          <div className="p-4 border-t border-line">
            <p className="text-[13px] font-semibold text-ink truncate">
              {user.displayName || 'Signed in'}
            </p>
            {user.email && (
              <p className="text-[12px] text-muted truncate mt-0.5">{user.email}</p>
            )}
          </div>
        )}
      </aside>

      {/* Mobile Top Bar + Drawer (< 1024px) */}
      <header className="lg:hidden bg-rail border-b border-line transition-colors duration-150">
        <div className="px-4 sm:px-6 h-16 flex items-center justify-between gap-3">
          <Logo to="/" />
          <div className="flex items-center gap-2">
            <ThemeToggle />
            <UserMenu onAfterLogout={() => setDrawerOpen(false)} />
            <button
              type="button"
              onClick={() => setDrawerOpen((prev) => !prev)}
              aria-expanded={drawerOpen}
              aria-controls="app-mobile-drawer"
              aria-label={drawerOpen ? 'Close navigation menu' : 'Open navigation menu'}
              className="inline-flex h-9 w-9 items-center justify-center rounded-[12px] border border-line bg-card text-ink hover:bg-soft transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            >
              {drawerOpen ? (
                <X className="h-5 w-5" aria-hidden="true" />
              ) : (
                <Menu className="h-5 w-5" aria-hidden="true" />
              )}
            </button>
          </div>
        </div>

        {drawerOpen && (
          <nav
            id="app-mobile-drawer"
            aria-label="Mobile workspace"
            className="border-t border-line bg-rail px-4 py-3 space-y-1.5"
          >
            {navItems.map((item) => {
              const Icon = item.icon;
              return (
                <Link
                  key={item.to}
                  to={item.to}
                  onClick={() => setDrawerOpen(false)}
                  aria-current={item.active ? 'page' : undefined}
                  className={`flex items-center gap-3 px-3.5 py-2.5 rounded-[12px] text-[15px] ${
                    item.active
                      ? 'bg-active-nav-bg text-active-nav-text font-semibold'
                      : 'text-muted hover:text-ink hover:bg-soft font-medium'
                  }`}
                >
                  <Icon className="h-[18px] w-[18px]" aria-hidden="true" />
                  <span>{item.label}</span>
                </Link>
              );
            })}
            <button
              type="button"
              onClick={handleMobileLogout}
              className="w-full flex items-center gap-3 px-3.5 py-2.5 rounded-[12px] text-[15px] font-medium text-[var(--danger-text)] hover:bg-[var(--danger-bg)]/40"
            >
              <LogOut className="h-[18px] w-[18px]" aria-hidden="true" />
              <span>Log out</span>
            </button>
          </nav>
        )}
      </header>

      {/* Main Content Column */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* App Header Bar */}
        <div className="px-5 sm:px-8 pt-6 pb-5 border-b border-line bg-card/70">
          <div className="max-w-[1280px] mx-auto flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
            <div className="min-w-0">
              {backTo && (
                <Link
                  to={backTo}
                  className="inline-flex items-center gap-1.5 text-[13px] font-medium text-muted hover:text-ink mb-2 transition-colors duration-150"
                >
                  {backLabel}
                </Link>
              )}
              <div className="flex items-center gap-2.5 flex-wrap">
                <h1 className="text-[28px] sm:text-[34px] font-extrabold leading-[1.12] tracking-[-0.03em] text-ink truncate">
                  {title}
                </h1>
              </div>
              {subtitle && (
                <div className="mt-1.5 text-[14px] text-muted">{subtitle}</div>
              )}
            </div>

            <div className="flex items-center gap-3 flex-wrap shrink-0">
              {headerActions}
              <Link to="/upload" className="rs-btn-primary">
                <Plus className="h-4 w-4" aria-hidden="true" />
                Upload receipt
              </Link>
              <div className="hidden lg:flex items-center gap-2.5">
                <ThemeToggle />
                <UserMenu />
              </div>
            </div>
          </div>
        </div>

        {/* Workspace Body + Optional Right Activity Rail */}
        <div className="flex-1 px-5 sm:px-8 py-7 sm:py-9">
          <div className="max-w-[1280px] mx-auto flex items-start gap-7">
            <main className="flex-1 min-w-0">{children}</main>
            {rightRail && (
              <aside
                className="hidden min-[1100px]:block w-[270px] shrink-0"
                aria-label="Recent activity"
              >
                {rightRail}
              </aside>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
