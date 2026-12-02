# Karthik Docs PDF renderer: HTML → PDF with headless Chromium. Internal only.
#   docker build -t karthik-docs-renderer renderer/
# The Chromium is the build Playwright pins for its version, so the two always match.
FROM node:22-bookworm-slim
ENV NODE_ENV=production \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    PORT=3100
WORKDIR /renderer
COPY package.json package-lock.json ./
# Chromium and the libraries it needs, then fonts:
# - Carlito / Caladea: the same widths as Calibri / Cambria (the editor also sends them inline);
# - Liberation: the same widths as Arial, Times New Roman and Courier New;
# - Noto / DejaVu: everything else (₹, Indian scripts, symbols).
# Same widths mean lines wrap where they wrapped in the editor.
RUN npm ci --omit=dev --no-audit --no-fund \
 && node node_modules/playwright-core/cli.js install --with-deps chromium \
 && apt-get update \
 && apt-get install -y --no-install-recommends fontconfig fonts-liberation fonts-crosextra-carlito fonts-crosextra-caladea \
      fonts-noto-core fonts-dejavu-core \
 && fc-cache -f \
 && rm -rf /var/lib/apt/lists/* /root/.npm \
 && groupadd -r renderer && useradd -r -g renderer -m renderer
COPY server.mjs ./
USER renderer
EXPOSE 3100
HEALTHCHECK --interval=30s --timeout=3s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3100/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server.mjs"]
