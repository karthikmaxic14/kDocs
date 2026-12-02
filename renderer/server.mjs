/* Karthik Docs PDF renderer: HTML in, PDF out, with headless Chromium.

   The editor lays every page out in the browser; the API sends this service one
   finished, self-contained HTML document per PDF (fonts and pictures inlined as
   data: URLs) and gets the PDF back. Internal only: never publish its port.

   The HTML comes from users, so each render is locked down:
   - JavaScript is off;
   - every network request is refused (data: URLs need none), so a page can't
     reach the internet or anything on the internal network;
   - a fresh browser context per render: nothing is shared between documents.

   POST /pdf     {"html": "...", "width": 816, "height": 1056}   (CSS px)  → application/pdf
   GET  /health  → {"status":"UP"}

   Settings (environment):
   PORT (3100), CHROMIUM_PATH (a browser executable; default: Playwright's own), CONCURRENCY (2),
   QUEUE_LIMIT (100), MAX_BODY_MB (64), RENDER_TIMEOUT_MS (60000). */
import http from "node:http";
import { chromium } from "playwright-core";

const PORT = +(process.env.PORT || 3100);
const CHROMIUM_PATH = process.env.CHROMIUM_PATH || undefined;   // unset: the Chromium Playwright installed (the image)
const CONCURRENCY = Math.max(1, +(process.env.CONCURRENCY || 2));
const QUEUE_LIMIT = +(process.env.QUEUE_LIMIT || 100);
const MAX_BODY = +(process.env.MAX_BODY_MB || 64) * 1024 * 1024;
const TIMEOUT = +(process.env.RENDER_TIMEOUT_MS || 60000);

const log = (level, message, extra = {}) =>
  console.log(JSON.stringify({ "@timestamp": new Date().toISOString(), "log.level": level, message, ...extra }));

/* One browser for the process; started again if it goes away. */
let browserP = null;
function browser() {
  if (!browserP) {
    browserP = chromium.launch({
      executablePath: CHROMIUM_PATH,
      args: ["--disable-dev-shm-usage", "--disable-gpu", "--no-first-run", "--disable-extensions", "--font-render-hinting=none"],
    }).then((b) => {
      b.on("disconnected", () => { log("WARN", "Browser disconnected; it starts again on the next render"); browserP = null; });
      return b;
    }).catch((e) => { browserP = null; throw e; });
  }
  return browserP;
}

/* At most CONCURRENCY renders at once; the rest wait their turn. */
let running = 0;
const waiting = [];
const acquire = () => (running < CONCURRENCY ? (running++, Promise.resolve()) : new Promise((r) => waiting.push(r)));
const release = () => { const next = waiting.shift(); if (next) next(); else running--; };

async function render({ html, width, height }) {
  const b = await browser();
  const ctx = await b.newContext({ javaScriptEnabled: false, serviceWorkers: "block", acceptDownloads: false, bypassCSP: false });
  try {
    await ctx.route("**/*", (route) => route.abort("blockedbyclient"));
    await ctx.routeWebSocket?.("**/*", (ws) => ws.close());
    const page = await ctx.newPage();
    page.setDefaultTimeout(TIMEOUT);
    await page.setContent(html, { waitUntil: "load", timeout: TIMEOUT });
    /* Inlined fonts decode asynchronously; the PDF must not catch them half-way. */
    await page.evaluate(() => document.fonts.ready.then(() => true)).catch(() => true);
    return await page.pdf({
      width: `${width}px`, height: `${height}px`, printBackground: true, preferCSSPageSize: true,
      margin: { top: "0", right: "0", bottom: "0", left: "0" },
    });
  } finally {
    await ctx.close().catch(() => {});
  }
}

const send = (res, status, body, type = "application/json") => {
  res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store" });
  res.end(type === "application/json" ? JSON.stringify(body) : body);
};

const server = http.createServer(async (req, res) => {
  if (req.method === "GET" && req.url === "/health") return send(res, 200, { status: "UP" });
  if (req.method !== "POST" || req.url !== "/pdf") return send(res, 404, { error: "not found" });
  if (running >= CONCURRENCY && waiting.length >= QUEUE_LIMIT) return send(res, 503, { error: "busy" });

  const chunks = [];
  let size = 0;
  try {
    for await (const c of req) {
      size += c.length;
      if (size > MAX_BODY) return send(res, 413, { error: "too large" });
      chunks.push(c);
    }
  } catch { return; }
  let job;
  try {
    job = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch { return send(res, 400, { error: "invalid JSON" }); }
  const { html, width, height } = job || {};
  if (typeof html !== "string" || !html || !(width >= 50 && width <= 10000) || !(height >= 50 && height <= 10000)) {
    return send(res, 400, { error: "html, width and height (CSS px) are required" });
  }

  const t0 = Date.now();
  await acquire();
  try {
    const pdf = await render({ html, width, height });
    log("INFO", "Rendered PDF", { bytes: pdf.length, "html.bytes": size, "event.duration": (Date.now() - t0) * 1e6 });
    send(res, 200, pdf, "application/pdf");
  } catch (e) {
    log("ERROR", "Render failed", { "error.message": String(e?.message || e).slice(0, 500) });
    send(res, 500, { error: "render failed" });
  } finally {
    release();
  }
});
server.requestTimeout = TIMEOUT * 3;
server.listen(PORT, () => log("INFO", `PDF renderer listening on ${PORT}`, { concurrency: CONCURRENCY }));

const stop = () => { server.close(); browserP?.then((b) => b.close()).finally(() => process.exit(0)); setTimeout(() => process.exit(0), 5000).unref(); };
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
