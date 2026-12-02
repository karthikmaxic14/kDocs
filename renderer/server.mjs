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
   POST /layout  {"content": "<draft JSON>", "data": {...}, ...}           → {"ok": <job>} | 422 {"error"}
   GET  /health  → {"status":"UP"}

   /layout is for documents made through the API, where no browser laid the pages out:
   it opens the app's own layout page (LAYOUT_URL, served by the app) with the editor
   people use, which reads the data, fills in each record and lays it out, and returns
   the same job the Generate button sends. That page runs JavaScript, so it is fenced
   in differently: only GET requests for the app's own files (never /api/) get through,
   the app's Content-Security-Policy allows only its own scripts, and each job gets a
   fresh browser context.

   Settings (environment):
   PORT (3100), CHROMIUM_PATH (a browser executable; default: Playwright's own), CONCURRENCY (2),
   QUEUE_LIMIT (100), MAX_BODY_MB (64), RENDER_TIMEOUT_MS (60000),
   LAYOUT_URL (http://app:8080/layout.html), LAYOUT_CONCURRENCY (1), LAYOUT_TIMEOUT_MS (600000). */
import http from "node:http";
import { chromium } from "playwright-core";

const PORT = +(process.env.PORT || 3100);
const CHROMIUM_PATH = process.env.CHROMIUM_PATH || undefined;   // unset: the Chromium Playwright installed (the image)
const CONCURRENCY = Math.max(1, +(process.env.CONCURRENCY || 2));
const QUEUE_LIMIT = +(process.env.QUEUE_LIMIT || 100);
const MAX_BODY = +(process.env.MAX_BODY_MB || 64) * 1024 * 1024;
const TIMEOUT = +(process.env.RENDER_TIMEOUT_MS || 60000);
const LAYOUT_URL = process.env.LAYOUT_URL || "http://app:8080/layout.html";
const LAYOUT_CONCURRENCY = Math.max(1, +(process.env.LAYOUT_CONCURRENCY || 1));
const LAYOUT_TIMEOUT = +(process.env.LAYOUT_TIMEOUT_MS || 600000);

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

/* At most `limit` at once; the rest wait their turn. */
function gate(limit) {
  const g = { running: 0, waiting: [] };
  g.acquire = () => (g.running < limit ? (g.running++, Promise.resolve()) : new Promise((r) => g.waiting.push(r)));
  g.release = () => { const next = g.waiting.shift(); if (next) next(); else g.running--; };
  g.full = () => g.running >= limit && g.waiting.length >= QUEUE_LIMIT;
  return g;
}
const renders = gate(CONCURRENCY);
const layouts = gate(LAYOUT_CONCURRENCY);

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

/* The app's built files (/assets/…) never change under one name: keep them, so each
   layout doesn't fetch the editor again. */
const appFiles = new Map();
const layoutOrigin = new URL(LAYOUT_URL).origin;

async function layout(job) {
  const b = await browser();
  const ctx = await b.newContext({
    javaScriptEnabled: true, serviceWorkers: "block", acceptDownloads: false,
    viewport: { width: 1400, height: 1000 }, deviceScaleFactor: 1, locale: "en-US", timezoneId: process.env.TZ || "UTC",
  });
  try {
    await ctx.route("**/*", async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.protocol === "data:" || url.protocol === "blob:") return route.continue();
      if (url.origin !== layoutOrigin || req.method() !== "GET" || url.pathname.startsWith("/api/")) return route.abort("blockedbyclient");
      const cached = appFiles.get(url.href);
      if (cached) return route.fulfill(cached);
      const res = await route.fetch();
      if (res.ok() && url.pathname.startsWith("/assets/")) {
        const keep = { status: res.status(), headers: res.headers(), body: await res.body() };
        if (appFiles.size < 200) appFiles.set(url.href, keep);
        return route.fulfill(keep);
      }
      return route.fulfill({ response: res });
    });
    await ctx.routeWebSocket?.("**/*", (ws) => ws.close());
    const page = await ctx.newPage();
    page.setDefaultTimeout(LAYOUT_TIMEOUT);
    const problems = [];
    page.on("pageerror", (e) => problems.push(String(e?.message || e).slice(0, 300)));
    await page.goto(LAYOUT_URL, { waitUntil: "load", timeout: 60000 });
    await page.waitForFunction(() => window.kdLayoutReady === true, null, { timeout: 60000 });
    const out = await page.evaluate((j) => window.kdLayout(j), job);
    if (out?.detail || problems.length) log("WARN", "Layout page problem", { "error.message": [out?.detail, ...problems].filter(Boolean).join(" | ").slice(0, 800) });
    return out;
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
  const route = req.method === "POST" && (req.url === "/pdf" || req.url === "/layout") ? req.url : null;
  if (!route) return send(res, 404, { error: "not found" });
  const g = route === "/pdf" ? renders : layouts;
  if (g.full()) return send(res, 503, { error: "busy" });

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

  if (route === "/layout") {
    if (typeof job?.content !== "string" || !job.data) return send(res, 400, { error: "content and data are required" });
    const t0 = Date.now();
    await g.acquire();
    try {
      const out = await layout(job);
      if (out?.ok) {
        log("INFO", "Laid out documents", { documents: out.ok.records?.length, "event.duration": (Date.now() - t0) * 1e6 });
        return send(res, 200, out);
      }
      return send(res, 422, { error: out?.error || "The document couldn't be laid out." });
    } catch (e) {
      log("ERROR", "Layout failed", { "error.message": String(e?.message || e).slice(0, 500) });
      return send(res, 500, { error: "layout failed" });
    } finally {
      g.release();
    }
  }

  const { html, width, height } = job || {};
  if (typeof html !== "string" || !html || !(width >= 50 && width <= 10000) || !(height >= 50 && height <= 10000)) {
    return send(res, 400, { error: "html, width and height (CSS px) are required" });
  }

  const t0 = Date.now();
  await g.acquire();
  try {
    const pdf = await render({ html, width, height });
    log("INFO", "Rendered PDF", { bytes: pdf.length, "html.bytes": size, "event.duration": (Date.now() - t0) * 1e6 });
    send(res, 200, pdf, "application/pdf");
  } catch (e) {
    log("ERROR", "Render failed", { "error.message": String(e?.message || e).slice(0, 500) });
    send(res, 500, { error: "render failed" });
  } finally {
    g.release();
  }
});
server.requestTimeout = Math.max(TIMEOUT * 3, LAYOUT_TIMEOUT + 60000);
server.listen(PORT, () => log("INFO", `PDF renderer listening on ${PORT}`, { concurrency: CONCURRENCY, layout: LAYOUT_URL }));

const stop = () => { server.close(); browserP?.then((b) => b.close()).finally(() => process.exit(0)); setTimeout(() => process.exit(0), 5000).unref(); };
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
