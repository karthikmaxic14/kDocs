import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

/* In development the API is reached through this proxy, so the browser sees one
   origin: the refresh cookie (Path=/api/v1/auth) just works and no CORS is needed.
   Point it elsewhere with VITE_API_PROXY (the local launcher uses port 8090). */
const apiTarget = process.env.VITE_API_PROXY || 'http://localhost:8090';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    open: true,
    proxy: { '/api': { target: apiTarget, changeOrigin: false } },
  },
  build: {
    rollupOptions: {
      /* The app, and the page the PDF renderer lays out API-made documents with. */
      input: { main: 'index.html', layout: 'layout.html' },
    },
  },
});
