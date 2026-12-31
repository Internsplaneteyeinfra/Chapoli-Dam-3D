import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { AppErrorBoundary } from './components/AppErrorBoundary';
import './index.css';

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  // No StrictMode: in development it mounts everything twice, which built the whole 3D scene twice on every load
  <AppErrorBoundary>
    <App />
  </AppErrorBoundary>
);
