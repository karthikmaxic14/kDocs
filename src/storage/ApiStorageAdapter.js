import { StorageError } from "./StorageError.js";

/* Drafts on the server, for one document. Contract (HANDOVER / SaaS plan):
     GET  {baseUrl}/documents/{id}          → 200 { revision, content }   (content: the draft object, or null when new)
     PUT  {baseUrl}/documents/{id}/content  ← If-Match: "<revision>", { content }
                                            → 200 { revision, savedAt } | 409/412 when someone saved first
   The draft is the editor's own JSON, passed through unchanged (parsed only to
   send it as an object, which JSON keeps lossless).

   Saving rules:
   - one request in flight; the newest draft waits, older pending ones are dropped;
   - every save carries the revision it was based on; the revision moves on only
     after the server says so;
   - a conflict stops all further saves (nothing is silently overwritten) until the
     host reloads the document;
   - when offline or failing, the newest draft is kept on this device as a recovery
     copy, and offline saves retry with backoff;
   - onStatus({ status, revision, error }) tells the host page: "saving" | "saved" |
     "offline" | "conflict" | "failed". */
export class ApiStorageAdapter {
  constructor({
    documentId,
    baseUrl = "/api/v1",
    getAccessToken = async () => null,
    fetchImpl = globalThis.fetch ? globalThis.fetch.bind(globalThis) : null,
    recoveryStorage = globalThis.localStorage,
    onStatus = null,
    retryDelays = [2000, 5000, 10000, 30000],
  } = {}) {
    if (!documentId) throw new Error("ApiStorageAdapter needs a documentId");
    this.documentId = documentId;
    this.baseUrl = baseUrl.replace(/\/$/, "");
    this.getAccessToken = getAccessToken;
    this.fetch = fetchImpl;
    this.recovery = recoveryStorage;
    this.onStatus = onStatus;
    this.retryDelays = retryDelays;
    this.revision = null;        // last revision the server confirmed
    this.latest = null;          // newest draft not yet sent
    this.waiters = [];           // set() promises waiting for `latest`
    this.inflight = false;
    this.conflict = null;        // the conflict error, once one happened
    this.retryTimer = null;
    this.retryIndex = 0;
  }

  get recoveryKey() { return `kwx-recovery-${this.documentId}`; }

  /* A draft kept on this device after a failed save, if any: { value, at, baseRevision }. */
  readRecovery() {
    try { const r = JSON.parse(this.recovery?.getItem(this.recoveryKey) || "null"); return r && typeof r.value === "string" ? r : null; }
    catch { return null; }
  }
  clearRecovery() { try { this.recovery?.removeItem(this.recoveryKey); } catch { /* storage unavailable */ } }
  #keepRecovery(value) {
    try { this.recovery?.setItem(this.recoveryKey, JSON.stringify({ value, at: Date.now(), baseRevision: this.revision })); }
    catch { /* nowhere to keep it — the editor still holds the document */ }
  }
  #status(status, extra = {}) { this.onStatus?.({ status, revision: this.revision, ...extra }); }

  async #request(method, path, { body, headers = {} } = {}) {
    if (!this.fetch) throw new StorageError("offline", "No network access in this environment.");
    const token = await this.getAccessToken();
    let res;
    try {
      res = await this.fetch(`${this.baseUrl}${path}`, {
        method,
        headers: {
          Accept: "application/json",
          ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...headers,
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        credentials: "include",
      });
    } catch (e) {
      throw new StorageError("offline", "You're offline. Your changes are kept on this device and will save when you're back online.", { cause: e });
    }
    if (res.ok) return res.status === 204 ? null : res.json();
    if (res.status === 409 || res.status === 412)
      throw new StorageError("conflict", "This document was saved somewhere else since you opened it, so your edits weren't saved over it. They're kept on this device; reload to see the other changes.", { status: res.status });
    if (res.status === 401)
      throw new StorageError("unauthorized", "Your session has expired. Sign in again; your changes are kept on this device.", { status: 401 });
    if (res.status === 403 || res.status === 404)
      throw new StorageError("forbidden", "You don't have access to this document, or it no longer exists.", { status: res.status });
    throw new StorageError("server", "The server couldn't save your changes. They're kept on this device; try again shortly.", { status: res.status });
  }

  /* Load: the editor calls get(key) once, on mount. */
  async get(key) {
    const doc = await this.#request("GET", `/documents/${encodeURIComponent(this.documentId)}`);
    this.revision = doc?.revision ?? null;
    if (!doc || doc.content === null || doc.content === undefined) throw new StorageError("notFound");
    return { key, value: typeof doc.content === "string" ? doc.content : JSON.stringify(doc.content) };
  }

  /* Save: resolves once this draft, or a newer one that replaced it, is on the server. */
  set(key, value) {
    if (this.conflict) {
      this.#keepRecovery(value);
      return Promise.reject(this.conflict);
    }
    this.latest = value;
    return new Promise((resolve, reject) => {
      this.waiters.push({ resolve, reject });
      this.#pump();
    });
  }

  async #pump() {
    if (this.inflight || this.latest === null || this.conflict) return;
    clearTimeout(this.retryTimer);
    this.retryTimer = null;
    const value = this.latest;
    const waiters = this.waiters;
    this.latest = null;
    this.waiters = [];
    this.inflight = true;
    this.#status("saving");
    try {
      const res = await this.#request("PUT", `/documents/${encodeURIComponent(this.documentId)}/content`, {
        body: { content: JSON.parse(value) },
        headers: this.revision !== null ? { "If-Match": `"${this.revision}"` } : {},
      });
      if (res && res.revision !== undefined) this.revision = res.revision;
      this.retryIndex = 0;
      if (this.latest === null) this.clearRecovery();
      this.#status("saved", { savedAt: res?.savedAt });
      waiters.forEach((w) => w.resolve(res));
    } catch (error) {
      this.#keepRecovery(this.latest ?? value);
      if (error.code === "conflict") {
        this.conflict = error;
        this.#status("conflict", { error });
      } else if (error.code === "offline") {
        /* Try again later with the newest draft (unless a newer save is already queued). */
        if (this.latest === null) this.latest = value;
        const delay = this.retryDelays[Math.min(this.retryIndex++, this.retryDelays.length - 1)];
        this.retryTimer = setTimeout(() => this.#pump(), delay);
        this.#status("offline", { error, retryIn: delay });
      } else {
        this.#status("failed", { error });
      }
      waiters.forEach((w) => w.reject(error));
      if (this.conflict) this.waiters.splice(0).forEach((w) => w.reject(error));
    } finally {
      this.inflight = false;
      if (this.latest !== null && !this.conflict && !this.retryTimer) this.#pump();
    }
  }

  /* Stop retrying (e.g. when the editor closes). */
  dispose() { clearTimeout(this.retryTimer); this.retryTimer = null; }
}
