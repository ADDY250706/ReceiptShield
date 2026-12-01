import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Vite configuration for ReceiptShield frontend
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: false,
  },
});
