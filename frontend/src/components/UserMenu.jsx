import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { LogOut } from 'lucide-react';
import { useAuth } from '../context/AuthContext';

export default function UserMenu({ onAfterLogout }) {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const menuRef = useRef(null);

  useEffect(() => {
    function handleOutsideClick(e) {
      if (menuRef.current && !menuRef.current.contains(e.target)) {
        setOpen(false);
      }
    }
    function handleEscape(e) {
      if (e.key === 'Escape') {
        setOpen(false);
      }
    }
    document.addEventListener('mousedown', handleOutsideClick);
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
      document.removeEventListener('keydown', handleEscape);
    };
  }, []);

  if (!user) return null;

  const displayName = user.displayName || 'Account';
  const email = user.email || '';
  const initial = (displayName[0] || email[0] || 'U').toUpperCase();

  async function handleLogout() {
    setOpen(false);
    if (onAfterLogout) onAfterLogout();
    await logout();
    navigate('/login');
  }

  return (
    <div className="relative" ref={menuRef}>
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label="Open account menu"
        title={email || displayName}
        className="inline-flex h-9 w-9 items-center justify-center rounded-full bg-accent-background text-accent-foreground border border-border text-[14px] font-bold transition-colors duration-150 hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
      >
        {initial}
      </button>

      {open && (
        <div
          role="menu"
          className="absolute right-0 mt-2 w-64 rounded-[12px] border border-border bg-surface p-2 shadow-lg z-40"
        >
          <div className="px-3 py-2.5 border-b border-border">
            <p className="text-[14px] font-semibold text-text-primary truncate">
              {displayName}
            </p>
            {email && (
              <p className="mt-0.5 text-[12px] text-text-secondary truncate">
                {email}
              </p>
            )}
          </div>
          <button
            type="button"
            role="menuitem"
            onClick={handleLogout}
            className="mt-1.5 w-full flex items-center gap-2.5 rounded-[8px] px-3 py-2 text-[14px] font-medium text-text-primary hover:bg-hover-background transition-colors duration-150"
          >
            <LogOut className="h-4 w-4 text-text-secondary" aria-hidden="true" />
            Log out
          </button>
        </div>
      )}
    </div>
  );
}
