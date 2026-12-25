import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import { wrdDailyReportPlugin } from './vite-plugin-wrd-report';

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), wrdDailyReportPlugin()],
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
    proxy: {
      '/naditwin': {
        target: 'https://naditwin-production.up.railway.app',
        changeOrigin: true,
        rewrite: (p) => p.replace(/^\/naditwin/, '')
      },
      '/jalnetra': {
        target: 'https://jalnetra-software-production.up.railway.app',
        changeOrigin: true,
        timeout: 15 * 60 * 1000,
        proxyTimeout: 15 * 60 * 1000,
        rewrite: (p) => p.replace(/^\/jalnetra/, '')
      }
    },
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
    allowedHosts: true,
    proxy: {
      '/jalnetra': {
        target: 'https://jalnetra-software-production.up.railway.app',
        changeOrigin: true,
        secure: true,
        rewrite: (p) => p.replace(/^\/jalnetra/, '')
      }
    }
  }
});
