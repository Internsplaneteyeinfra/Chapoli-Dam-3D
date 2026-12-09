import React from 'react';
import { createRoot } from 'react-dom/client';
import { SimulatorApp } from './SimulatorApp';

const el = document.getElementById('root');
if (!el) throw new Error('#root missing');

createRoot(el).render(
  <React.StrictMode>
    <SimulatorApp />
  </React.StrictMode>
);
