import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';

import "./fonts.js";

/* The component owns its own chrome and fills its container.
   window.storage (draft autosave) is provided by some hosts; this shim
   keeps the standalone build working with localStorage. */
if (typeof window !== 'undefined' && !window.storage) {
  window.storage = {
    get: async (k) => { const v = localStorage.getItem(k); if (v === null) throw new Error('not found'); return { key: k, value: v }; },
    set: async (k, v) => { localStorage.setItem(k, v); return { key: k, value: v }; },
    delete: async (k) => { localStorage.removeItem(k); return { key: k, deleted: true }; },
    list: async (p = '') => ({ keys: Object.keys(localStorage).filter((k) => k.startsWith(p)) }),
  };
}

createRoot(document.getElementById('root')).render(
  <React.StrictMode><App /></React.StrictMode>
);
