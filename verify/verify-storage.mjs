/* Storage seam checks: the local and API adapters behind the editor's
   storage prop. The API adapter runs against an in-memory fake of the planned
   endpoints (GET /documents/{id}, PUT /documents/{id}/content with If-Match). */
import { LocalStorageAdapter, ApiStorageAdapter, createDocumentStorage } from "../src/storage/documentStorage.js";

const checks = {};
const memStore = () => {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), _m: m };
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const draft = (html, extra = {}) => JSON.stringify({ name: "Offer letter", pageSize: "A4", margin: 1, ml: 1, mr: 1, iv: 11, html,
  hfOn: { header: true, footer: false }, firstDiff: false, headerHtml: "<p>Ünïcödé – “quotes” ₹</p>", pageBorder: null, at: 1 });

/* A fake server: one document, revision-checked saves, switchable failures. */
function fakeServer({ content = null, revision = 0 } = {}) {
  const s = { doc: { revision, content }, puts: [], mode: "ok", gate: null, getStatus: 200 };
  s.fetch = async (url, init = {}) => {
    if (s.mode === "offline") throw new TypeError("Failed to fetch");
    if (init.method === "GET") {
      if (s.getStatus !== 200) return { ok: false, status: s.getStatus, json: async () => ({}) };
      return { ok: true, status: 200, json: async () => ({ documentId: "d1", revision: s.doc.revision, content: s.doc.content }) };
    }
    s.puts.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    if (s.gate) await s.gate;
    const want = init.headers["If-Match"];
    if (want !== undefined && want !== `"${s.doc.revision}"`) return { ok: false, status: 409, json: async () => ({}) };
    s.doc = { revision: s.doc.revision + 1, content: JSON.parse(init.body).content };
    return { ok: true, status: 200, json: async () => ({ documentId: "d1", revision: s.doc.revision, savedAt: "2026-11-29T12:00:00Z" }) };
  };
  return s;
}

/* ── Local adapter ── */
{
  const ls = memStore();
  const a = new LocalStorageAdapter({ storage: ls });
  let nf = null;
  try { await a.get("kwx-doc-v1"); } catch (e) { nf = e; }
  checks["local: no draft yet → notFound (editor may start fresh)"] = !!nf && nf.notFound === true;
  const v = draft("<p>Hello</p>");
  await a.set("kwx-doc-v1", v);
  checks["local: draft saved and read back byte-for-byte"] = (await a.get("kwx-doc-v1")).value === v && ls.getItem("kwx-doc-v1") === v;
  const full = { getItem: () => null, setItem: () => { throw new Error("QuotaExceededError"); }, removeItem() {} };
  let q = null;
  try { await new LocalStorageAdapter({ storage: full }).set("k", v); } catch (e) { q = e; }
  checks["local: full storage → 'quota' error with a message for the user"] = q?.code === "quota" && /storage is full/.test(q.userMessage);
  checks["createDocumentStorage picks the adapter by mode"] =
    createDocumentStorage({ storage: ls }) instanceof LocalStorageAdapter &&
    createDocumentStorage({ mode: "api", documentId: "x", fetchImpl: async () => ({}) }) instanceof ApiStorageAdapter;
}

/* ── API adapter: load ── */
{
  const srv = fakeServer({ content: null, revision: 0 });
  const a = new ApiStorageAdapter({ documentId: "d1", fetchImpl: srv.fetch, recoveryStorage: memStore() });
  let e1 = null;
  try { await a.get("d1"); } catch (e) { e1 = e; }
  checks["api: new document (no content) → notFound, revision remembered"] = e1?.notFound === true && a.revision === 0;

  const v = draft("<p>Stored</p>");
  const srv2 = fakeServer({ content: JSON.parse(v), revision: 7 });
  const b = new ApiStorageAdapter({ documentId: "d1", fetchImpl: srv2.fetch, recoveryStorage: memStore() });
  const got = await b.get("d1");
  checks["api: load returns the stored draft unchanged"] = JSON.stringify(JSON.parse(got.value)) === JSON.stringify(JSON.parse(v)) && b.revision === 7;

  const srv3 = fakeServer();
  srv3.getStatus = 403;
  let e3 = null;
  try { await new ApiStorageAdapter({ documentId: "d1", fetchImpl: srv3.fetch, recoveryStorage: memStore() }).get("d1"); } catch (e) { e3 = e; }
  checks["api: no access → a real error (not notFound), so the editor won't autosave over it"] = e3?.code === "forbidden" && e3.notFound === false;
}

/* ── API adapter: save, revision, queue ── */
{
  const srv = fakeServer({ content: null, revision: 3 });
  const statuses = [];
  const a = new ApiStorageAdapter({ documentId: "d1", fetchImpl: srv.fetch, recoveryStorage: memStore(), onStatus: (s) => statuses.push(s.status) });
  try { await a.get("d1"); } catch { /* new document */ }
  const v1 = draft("<p>One</p>");
  const r1 = await a.set("d1", v1);
  checks["api: save sends If-Match with the loaded revision and the draft as an object"] =
    srv.puts[0].headers["If-Match"] === '"3"' && JSON.stringify(srv.puts[0].body.content) === JSON.stringify(JSON.parse(v1));
  checks["api: revision moves on only after the server confirms"] = r1.revision === 4 && a.revision === 4;

  /* three edits while a save is in flight → one more request, carrying the newest */
  let open;
  srv.gate = new Promise((r) => { open = r; });
  const p1 = a.set("d1", draft("<p>A</p>"));
  await sleep(5);
  const p2 = a.set("d1", draft("<p>B</p>"));
  const p3 = a.set("d1", draft("<p>C</p>"));
  srv.gate = null;
  open();
  await Promise.all([p1, p2, p3]);
  checks["api: one save in flight; queued edits collapse to the newest draft"] =
    srv.puts.length === 3 && srv.puts[1].body.content.html === "<p>A</p>" && srv.puts[2].body.content.html === "<p>C</p>"
    && srv.puts[2].headers["If-Match"] === '"5"' && srv.doc.content.html === "<p>C</p>" && a.revision === 6;
  checks["api: status updates for the host page (saving → saved)"] = statuses[0] === "saving" && statuses.includes("saved");
}

/* ── API adapter: conflict ── */
{
  const srv = fakeServer({ content: JSON.parse(draft("<p>Base</p>")), revision: 1 });
  const rec = memStore();
  const statuses = [];
  const a = new ApiStorageAdapter({ documentId: "d1", fetchImpl: srv.fetch, recoveryStorage: rec, onStatus: (s) => statuses.push(s.status) });
  await a.get("d1");
  srv.doc = { revision: 2, content: JSON.parse(draft("<p>Saved elsewhere</p>")) };   // someone else saved
  let c1 = null;
  try { await a.set("d1", draft("<p>Mine</p>")); } catch (e) { c1 = e; }
  checks["api: stale revision → conflict; the other save is not overwritten"] =
    c1?.code === "conflict" && srv.doc.content.html === "<p>Saved elsewhere</p>" && statuses.includes("conflict");
  checks["api: my conflicting version is kept on this device"] = JSON.parse(a.readRecovery().value).html === "<p>Mine</p>";
  const before = srv.puts.length;
  let c2 = null;
  try { await a.set("d1", draft("<p>Mine, more</p>")); } catch (e) { c2 = e; }
  checks["api: after a conflict, no further saves are sent until reload"] =
    c2?.code === "conflict" && srv.puts.length === before && JSON.parse(a.readRecovery().value).html === "<p>Mine, more</p>";
}

/* ── API adapter: offline, recovery copy, retry ── */
{
  const srv = fakeServer({ content: null, revision: 0 });
  const rec = memStore();
  const statuses = [];
  const a = new ApiStorageAdapter({ documentId: "d1", fetchImpl: srv.fetch, recoveryStorage: rec, retryDelays: [20], onStatus: (s) => statuses.push(s.status) });
  try { await a.get("d1"); } catch { /* new */ }
  srv.mode = "offline";
  let o = null;
  try { await a.set("d1", draft("<p>Offline edit</p>")); } catch (e) { o = e; }
  checks["api: offline → 'offline' error, draft kept on this device"] =
    o?.code === "offline" && JSON.parse(a.readRecovery().value).html === "<p>Offline edit</p>" && statuses.includes("offline");
  srv.mode = "ok";
  await sleep(80);
  checks["api: back online → the kept draft saves by itself and the recovery copy is cleared"] =
    srv.doc.content?.html === "<p>Offline edit</p>" && a.readRecovery() === null && statuses[statuses.length - 1] === "saved";
  a.dispose();
}

let ok = true;
for (const [k, v] of Object.entries(checks)) {
  console.log(v ? "PASS" : "FAIL", k);
  if (!v) ok = false;
}
if (!ok) process.exit(1);
