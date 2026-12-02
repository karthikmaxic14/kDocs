/* Talks to the Karthik Docs API.
   - The access token lives only in memory (never localStorage): a page script
     can't find it on disk, and a reload gets a fresh one from the refresh cookie.
   - The refresh token is an HttpOnly cookie the browser sends to /api/v1/auth only;
     this code never sees it. Refresh and logout must carry X-Requested-With.
   - A 401 on a normal call triggers one refresh and one retry.
   - Refreshes are serialised across tabs (Web Locks): the server treats two uses
     of the same refresh token as theft and signs the user out everywhere. */

export const API_BASE = import.meta.env?.VITE_API_BASE || "/api/v1";
const APP_HEADER = { "X-Requested-With": "KarthikDocs" };

/** An error from the API, in its problem-details form. */
export class ApiError extends Error {
  constructor(status, problem = {}) {
    super(problem.detail || problem.title || `Request failed (${status})`);
    this.name = "ApiError";
    this.status = status;
    this.code = problem.code || (status === 0 ? "offline" : `http_${status}`);
    this.fieldErrors = problem.errors || {};
    this.retryAfter = problem.retryAfter;
  }
}

let accessToken = null;
let accessExpiresAt = 0;
let refreshing = null;
const listeners = new Set();

/** Be told when the session ends unexpectedly (refresh failed, reuse detected…). */
export function onSessionLost(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function setAccess(res) {
  accessToken = res?.accessToken || null;
  accessExpiresAt = res?.expiresAt ? Date.parse(res.expiresAt) : 0;
}

export function hasAccessToken() {
  return !!accessToken;
}

async function raw(path, { method = "GET", body, rawBody, headers = {}, auth = true } = {}) {
  /* Built before sending: a body too big to build is not a connection problem. */
  let payload = rawBody;
  if (payload === undefined && body !== undefined) {
    try {
      payload = JSON.stringify(body);
    } catch {
      throw new ApiError(413, { detail: "This is too large to send in one go.", code: "too_large" });
    }
  }
  let res;
  try {
    res = await fetch(API_BASE + path, {
      method,
      credentials: "same-origin",
      headers: {
        Accept: "application/json",
        ...(payload !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(auth && accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
        ...headers,
      },
      body: payload,
    });
  } catch {
    throw new ApiError(0, { detail: "Can't reach the server. Check your connection and try again." });
  }
  if (res.status === 204) return null;
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  if (!res.ok) {
    const problem = data && typeof data === "object" ? data : {};
    const ra = res.headers.get("Retry-After");
    if (ra) problem.retryAfter = Number(ra);
    if (res.status >= 500 && !problem.code) {
      /* Not our API's JSON: the dev proxy or a gateway answered because the API is down. */
      problem.detail = "The server isn't running or can't be reached right now.";
      problem.code = "server_unavailable";
    } else if (res.status >= 500 && !problem.detail) {
      problem.detail = "The server had a problem. Please try again shortly.";
    }
    throw new ApiError(res.status, problem);
  }
  return data;
}

/** One refresh at a time, in this tab and across tabs. Resolves to true when signed in. */
export function refreshSession() {
  if (refreshing) return refreshing;
  const run = async () => {
    /* Another tab may have refreshed while we waited for the lock: its new
       cookie is already ours, so just refresh again with it. */
    try {
      const res = await raw("/auth/refresh", { method: "POST", headers: APP_HEADER, auth: false });
      setAccess(res);
      return true;
    } catch (e) {
      setAccess(null);
      if (e.code === "refresh_reused") listeners.forEach((fn) => fn(e));
      if (e.status === 0 || e.status >= 500) throw e;   // can't tell: don't pretend to be signed out
      return false;
    }
  };
  const locked = typeof navigator !== "undefined" && navigator.locks?.request
    ? navigator.locks.request("kd-refresh", run)
    : run();
  refreshing = locked.finally(() => { refreshing = null; });
  return refreshing;
}

/** Call the API as the signed-in user; refreshes once on an expired token. */
export async function api(path, options = {}) {
  if (accessToken && accessExpiresAt && Date.now() > accessExpiresAt - 30_000) {
    await refreshSession().catch(() => {});
  }
  try {
    return await raw(path, options);
  } catch (e) {
    if (e.status !== 401 || options.auth === false) throw e;
    const ok = await refreshSession().catch(() => false);
    if (!ok) {
      listeners.forEach((fn) => fn(e));
      throw e;
    }
    return raw(path, options);
  }
}

export async function login(email, password) {
  const res = await raw("/auth/login", { method: "POST", body: { email, password }, auth: false });
  setAccess(res);
  return res;
}

export function register({ firstName, lastName, email, password, organizationName }) {
  return raw("/auth/register", {
    method: "POST",
    auth: false,
    body: { firstName, lastName, email, password, ...(organizationName ? { organizationName } : {}) },
  });
}

export async function logout() {
  try {
    await raw("/auth/logout", { method: "POST", headers: APP_HEADER, auth: false });
  } finally {
    setAccess(null);
  }
}

export const getMe = () => api("/auth/me");
export const getApiInfo = () => raw("/info", { auth: false });

/** An access token that's good for at least 30 more seconds (refreshing first if needed), or null. */
export async function getFreshAccessToken({ force = false } = {}) {
  if (force || !accessToken || (accessExpiresAt && Date.now() > accessExpiresAt - 30_000)) {
    await refreshSession().catch(() => false);
  }
  return accessToken;
}

/* ── documents ── (drafts themselves load and save through ApiStorageAdapter) */
const q = (params) => {
  const s = new URLSearchParams();
  Object.entries(params).forEach(([k, v]) => { if (v !== undefined && v !== null && v !== "") s.set(k, v); });
  const t = s.toString();
  return t ? `?${t}` : "";
};
export const listDocuments = (workspaceId, { query, page = 0, size = 30 } = {}) =>
  api(`/workspaces/${encodeURIComponent(workspaceId)}/documents${q({ q: query, page, size })}`);
export const createDocument = (workspaceId, name) =>
  api(`/workspaces/${encodeURIComponent(workspaceId)}/documents`, { method: "POST", body: { name } });
export const getDocument = (id) => api(`/documents/${encodeURIComponent(id)}`);
export const renameDocument = (id, name) => api(`/documents/${encodeURIComponent(id)}`, { method: "PATCH", body: { name } });
export const duplicateDocument = (id) => api(`/documents/${encodeURIComponent(id)}/duplicate`, { method: "POST" });
export const deleteDocument = (id) => api(`/documents/${encodeURIComponent(id)}`, { method: "DELETE" });

/* Generation jobs: PDF files made on the server, in the background, from a document and rows of data. */

/** The job's JSON as a Blob built from pieces (one per record), so no single huge string is ever made. */
function jobBlob(payload) {
  const { records, ...rest } = payload;
  const head = JSON.stringify(rest);
  const parts = [head.slice(0, -1), ',"records":['];
  records.forEach((r, i) => { if (i) parts.push(","); parts.push(JSON.stringify(r)); });
  parts.push("]}");
  return new Blob(parts, { type: "application/json" });
}

/** Queue a job. The upload is gzip-compressed when the browser can (about ten times smaller). */
export async function submitGeneration(documentId, payload) {
  const blob = jobBlob(payload);
  let rawBody = blob, headers = {};
  if (typeof CompressionStream !== "undefined") {
    rawBody = await new Response(blob.stream().pipeThrough(new CompressionStream("gzip"))).blob();
    headers = { "Content-Encoding": "gzip" };
  }
  return api(`/documents/${encodeURIComponent(documentId)}/generations`, { method: "POST", rawBody, headers });
}
export const listGenerations = (workspaceId, { page = 0, size = 50 } = {}) =>
  api(`/generations${q({ workspaceId, page, size })}`);
export const getGeneration = (jobId) => api(`/generations/${encodeURIComponent(jobId)}`);
export const deleteGeneration = (jobId) => api(`/generations/${encodeURIComponent(jobId)}`, { method: "DELETE" });
export const downloadGenerationFile = (jobId, index) =>
  downloadFile(`/generations/${encodeURIComponent(jobId)}/files/${index}`);

/** A binary download as the signed-in user → { blob, fileName }. Refreshes once on an expired token. */
export async function downloadFile(path) {
  const get = () => fetch(API_BASE + path, {
    credentials: "same-origin",
    headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : {},
  }).catch(() => { throw new ApiError(0, { detail: "Can't reach the server. Check your connection and try again." }); });
  let res = await get();
  if (res.status === 401 && await refreshSession().catch(() => false)) res = await get();
  if (!res.ok) {
    let problem = {};
    try { problem = await res.json(); } catch { /* not JSON */ }
    throw new ApiError(res.status, problem);
  }
  const cd = res.headers.get("Content-Disposition") || "";
  const star = /filename\*=UTF-8''([^;]+)/i.exec(cd);
  const plain = /filename="?([^";]+)"?/i.exec(cd);
  const fileName = star ? decodeURIComponent(star[1]) : plain ? plain[1] : "download";
  return { blob: await res.blob(), fileName };
}
export const downloadGeneration = (runId) => downloadFile(`/generations/${encodeURIComponent(runId)}/file`);
