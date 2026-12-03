import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { LogOut, Settings } from 'lucide-react';
import { useAuth } from '../context/AuthContext';

export default function UserMenu({ onAfterLogout }) {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [imgFailed, setImgFailed] = useState(false);
  const menuRef = useRef(null);

  useEffect(() => {
    setImgFailed(false);
  }, [user?.photoURL]);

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
  const photoUrl =
    typeof user.photoURL === 'string' && user.photoURL.startsWith('https://') && !imgFailed
      ? user.photoURL
      : '';

  async function handleLogout() {
    setOpen(false);
    if (onAfterLogout) onAfterLogout();
    await logout();
    navigate('/');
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
        className="inline-flex h-9 w-9 items-center justify-center overflow-hidden rounded-full bg-active-nav-bg text-active-nav-text border border-line text-[14px] font-bold transition-colors duration-150 hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
      >
        {photoUrl ? (
          <img
            src={photoUrl}
            alt={displayName}
            onError={() => setImgFailed(true)}
            className="h-full w-full object-cover"
          />
        ) : (
          initial
        )}
      </button>

      {open && (
        <div
          role="menu"
          className="absolute right-0 mt-2 w-64 rounded-[16px] border border-line bg-card p-2 shadow-lg z-40"
        >
          <div className="px-3 py-2.5 border-b border-line">
            <p className="text-[14px] font-semibold text-ink truncate">{displayName}</p>
            {email && <p className="mt-0.5 text-[12px] text-muted truncate">{email}</p>}
          </div>
          <Link
            to="/settings"
            role="menuitem"
            onClick={() => setOpen(false)}
            className="mt-1.5 w-full flex items-center gap-2.5 rounded-[12px] px-3 py-2 text-[14px] font-medium text-ink hover:bg-soft transition-colors duration-150"
          >
            <Settings className="h-4 w-4 text-muted" aria-hidden="true" />
            Settings
          </Link>
          <button
            type="button"
            role="menuitem"
            onClick={handleLogout}
            className="mt-0.5 w-full flex items-center gap-2.5 rounded-[12px] px-3 py-2 text-[14px] font-medium text-ink hover:bg-soft transition-colors duration-150"
          >
            <LogOut className="h-4 w-4 text-muted" aria-hidden="true" />
            Log out
          </button>
        </div>
      )}
    </div>
  );
}
