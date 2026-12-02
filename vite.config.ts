import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    host: true,
    watch: {
      ignored: ['**/data_raw/**', '**/dist/**', '**/*.tif', '**/*.tiff']
    }
  },
  preview: {
    port: 10000,
    host: '0.0.0.0',
    strictPort: false,
    allowedHosts: [
      'chapoli-dam-3d-q1dk.onrender.com',
      '.onrender.com'
    ]
  }
});
