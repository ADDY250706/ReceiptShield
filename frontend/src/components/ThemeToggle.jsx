import { Moon, Sun } from 'lucide-react';
import { useTheme } from '../context/ThemeContext';

export default function ThemeToggle({ onDarkSurface = false }) {
  const { isDark, toggleTheme } = useTheme();

  return (
    <button
      type="button"
      onClick={toggleTheme}
      aria-label={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
      title={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
      className={`inline-flex h-9 w-9 items-center justify-center rounded-[8px] border transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring ${
        onDarkSurface
          ? 'border-[#2B374B] bg-[#1D2A40] text-[#F8FAFC] hover:bg-[#253653]'
          : 'border-input-border bg-surface text-text-primary hover:bg-hover-background'
      }`}
    >
      {isDark ? (
        <Sun className="h-[18px] w-[18px] text-[#E3C783]" aria-hidden="true" />
      ) : (
        <Moon className="h-[18px] w-[18px]" aria-hidden="true" />
      )}
    </button>
  );
}
