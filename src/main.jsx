import React from 'react';
import { createRoot } from 'react-dom/client';
import WordDocumentEditor from './WordDocumentEditor.jsx';

/* Calibri and Cambria are Microsoft-licensed — without Office installed,
   browsers fall back past them. Carlito/Caladea are the metrically-identical
   open-source stand-ins (same glyph widths, so on-screen pagination still
   matches); bundling them here means the editor renders like Word on any
   machine, standalone build only — Claude artifacts inline this differently. */
import '@fontsource/carlito/latin.css';
import '@fontsource/caladea/latin.css';
import carlito400 from '@fontsource/carlito/files/carlito-latin-400-normal.woff2?url';
import carlito400i from '@fontsource/carlito/files/carlito-latin-400-italic.woff2?url';
import carlito700 from '@fontsource/carlito/files/carlito-latin-700-normal.woff2?url';
import carlito700i from '@fontsource/carlito/files/carlito-latin-700-italic.woff2?url';

/* Aptos — Word 365's default font since 2023 — reaches Office as a private
   cloud font that browsers cannot see, and has no open metric clone. These
   faces are Calibri (or its clone Carlito) scaled to Aptos's average glyph
   width, measured from the real font files against the same sample text:
   regular ×1.046, bold ×1.077; Aptos Display (headings) ×0.98 / ×1.01.
   Lines then wrap where Word wraps them. If Aptos is installed on the
   machine, the real font is used instead (it comes first in the stack). */
{
  const face = (family, weight, style, adjust, url, local) =>
    `@font-face{font-family:"${family}";font-weight:${weight};font-style:${style};size-adjust:${adjust}%;` +
    `src:local("${local}"),url(${url}) format("woff2")}`;
  const set = (family, reg, bold) => [
    face(family, 400, 'normal', reg, carlito400, 'Calibri'),
    face(family, 400, 'italic', reg, carlito400i, 'Calibri Italic'),
    face(family, 700, 'normal', bold, carlito700, 'Calibri Bold'),
    face(family, 700, 'italic', bold, carlito700i, 'Calibri Bold Italic'),
  ].join('');
  const el = document.createElement('style');
  el.textContent = set('Aptos Fallback', 104.6, 107.7) + set('Aptos Display Fallback', 98, 101);
  document.head.appendChild(el);
}

/* The component owns its own chrome and fills its container.
   window.storage (draft autosave) only exists inside Claude artifacts —
   this shim keeps the standalone build working. */
if (typeof window !== 'undefined' && !window.storage) {
  window.storage = {
    get: async (k) => { const v = localStorage.getItem(k); if (v === null) throw new Error('not found'); return { key: k, value: v }; },
    set: async (k, v) => { localStorage.setItem(k, v); return { key: k, value: v }; },
    delete: async (k) => { localStorage.removeItem(k); return { key: k, deleted: true }; },
    list: async (p = '') => ({ keys: Object.keys(localStorage).filter((k) => k.startsWith(p)) }),
  };
}

createRoot(document.getElementById('root')).render(
  <React.StrictMode><WordDocumentEditor /></React.StrictMode>
);
