/** @type {import('tailwindcss').Config} */
export default {
  darkMode: 'class',
  content: ['./index.html', './src/**/*.{js,jsx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['Inter', 'ui-sans-serif', 'system-ui', '-apple-system', 'sans-serif'],
        mono: ['ui-monospace', 'SFMono-Regular', 'Menlo', 'Monaco', 'Consolas', 'monospace'],
      },
      colors: {
        bg: 'var(--bg)',
        card: 'var(--card)',
        rail: 'var(--rail)',
        ink: 'var(--text)',
        muted: 'var(--muted)',
        line: 'var(--border)',
        soft: 'var(--soft)',
        primary: 'var(--primary)',
        'primary-hover': 'var(--primary-hover)',
        secondary: 'var(--secondary)',
        accent: 'var(--accent)',
        'active-nav-bg': 'var(--active-nav-bg)',
        'active-nav-text': 'var(--active-nav-text)',
      },
      borderRadius: {
        card: '20px',
        input: '14px',
        appbtn: '12px',
      },
      boxShadow: {
        card: '0 2px 10px rgba(22, 19, 31, 0.04)',
        hero: '0 14px 38px rgba(22, 19, 31, 0.07)',
      },
    },
  },
  plugins: [],
};
