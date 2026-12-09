import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@dam-config': path.resolve(__dirname, 'config/dam.json')
    }
  },
  build: {
    rollupOptions: {
      input: {
        main: path.resolve(__dirname, 'index.html'),
        simulator: path.resolve(__dirname, 'simulator.html')
      }
    }
  },
  server: {
    port: 5173,
    host: true,
    fs: {
      allow: ['.']
    },
    watch: {
      ignored: ['**/data_raw/**', '**/dist/**', '**/*.tif', '**/*.tiff', '**/models/verify/**', '**/*.webm']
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
