import React, { useCallback, useEffect, useRef, useState } from "react";
import { FileText, Plus, Search, Pencil, Copy, Trash2, Loader, AlertCircle, X } from "lucide-react";
import * as client from "../api/apiClient.js";
import { useActiveWorkspace, canEdit } from "../workspace/ActiveWorkspace.jsx";
import { navigate } from "../router.js";

const PAGE = 30;

/** "just now", "5 minutes ago", "yesterday", … — or the date when it's old. */
export function timeAgo(iso) {
  const t = Date.parse(iso);
  if (!t) return "";
  const s = Math.round((t - Date.now()) / 1000);
  const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
  const a = Math.abs(s);
  if (a < 45) return "just now";
  if (a < 3600) return rtf.format(Math.round(s / 60), "minute");
  if (a < 86400) return rtf.format(Math.round(s / 3600), "hour");
  if (a < 7 * 86400) return rtf.format(Math.round(s / 86400), "day");
  return new Date(t).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

/* The documents of the workspace picked in the account bar. */
export default function DocumentsPage() {
  const { active } = useActiveWorkspace();
  const [query, setQuery] = useState("");
  const [items, setItems] = useState([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(null);           // id of the row doing something, or "new"
  const [renaming, setRenaming] = useState(null);   // { id, name }
  const [confirmDelete, setConfirmDelete] = useState(null);
  const seq = useRef(0);

  const wsId = active?.id;
  const editable = canEdit(active?.ws.role);

  const load = useCallback(async (page = 0, append = false) => {
    if (!wsId) return;
    const mine = ++seq.current;
    setLoading(true);
    setError(null);
    try {
      const res = await client.listDocuments(wsId, { query: query.trim(), page, size: PAGE });
      if (mine !== seq.current) return;              // a newer search started
      setItems((cur) => (append ? [...cur, ...res.items] : res.items));
      setTotal(res.total);
    } catch (e) {
      if (mine === seq.current) setError(e.message);
    } finally {
      if (mine === seq.current) setLoading(false);
    }
  }, [wsId, query]);

  /* A document saved after we got here (its last save is flushed on leaving it): refresh. */
  useEffect(() => {
    let t;
    const on = () => { clearTimeout(t); t = setTimeout(() => load(0), 150); };
    window.addEventListener("kd:document-saved", on);
    return () => { window.removeEventListener("kd:document-saved", on); clearTimeout(t); };
  }, [load]);

  /* Search as you type, after a short pause. */
  useEffect(() => {
    const t = setTimeout(() => load(0), query ? 250 : 0);
    return () => clearTimeout(t);
  }, [load, query]);

  const run = async (id, fn) => {
    setBusy(id);
    setError(null);
    try { await fn(); } catch (e) { setError(e.message); } finally { setBusy(null); }
  };

  const createNew = () => run("new", async () => {
    const d = await client.createDocument(wsId, "Untitled document");
    navigate(`/doc/${d.id}`);
  });
  const saveRename = () => run(renaming.id, async () => {
    const name = renaming.name.trim();
    if (!name) return;
    const d = await client.renameDocument(renaming.id, name);
    setItems((cur) => cur.map((x) => (x.id === d.id ? { ...x, name: d.name, updatedAt: d.updatedAt } : x)));
    setRenaming(null);
  });
  const duplicate = (doc) => run(doc.id, async () => {
    await client.duplicateDocument(doc.id);
    await load(0);
  });
  const remove = (doc) => run(doc.id, async () => {
    await client.deleteDocument(doc.id);
    setConfirmDelete(null);
    setItems((cur) => cur.filter((x) => x.id !== doc.id));
    setTotal((t) => Math.max(0, t - 1));
  });

  if (!active) {
    return <main className="kd-docs"><p className="kd-docs-empty">You don't have a workspace yet.</p></main>;
  }
  return (
    <main className="kd-docs">
      <div className="kd-docs-head">
        <div>
          <p className="kd-docs-crumb">{active.org.name}</p>
          <h1>{active.ws.name}</h1>
        </div>
        <span className="kd-spring" />
        <label className="kd-search">
          <Search size={15} aria-hidden="true" />
          <input type="search" placeholder="Search documents" aria-label="Search documents" value={query}
            onChange={(e) => setQuery(e.target.value)} />
        </label>
        {editable && (
          <button type="button" className="kd-new" onClick={createNew} disabled={busy === "new"}>
            {busy === "new" ? <Loader size={15} className="kd-spin" /> : <Plus size={16} />} New document
          </button>
        )}
      </div>

      {error && <div className="kd-banner bad" role="alert"><AlertCircle size={15} /> {error}</div>}

      {items.length === 0 && !loading ? (
        <div className="kd-docs-empty">
          <FileText size={28} aria-hidden="true" />
          <p>{query ? <>No documents match “{query}”.</> : editable ? "No documents here yet." : "No documents here yet. Ask a workspace editor to add some."}</p>
          {!query && editable && <button type="button" className="kd-new" onClick={createNew}><Plus size={16} /> Create the first one</button>}
        </div>
      ) : (
        <ul className="kd-doclist" aria-busy={loading}>
          {items.map((d) => (
            <li key={d.id} className="kd-docrow">
              {renaming?.id === d.id ? (
                <form className="kd-rename" onSubmit={(e) => { e.preventDefault(); saveRename(); }}>
                  <input autoFocus value={renaming.name} maxLength={200} aria-label="Document name"
                    onChange={(e) => setRenaming({ ...renaming, name: e.target.value })}
                    onKeyDown={(e) => { if (e.key === "Escape") setRenaming(null); }} />
                  <button type="submit" className="kd-mini solid" disabled={busy === d.id || !renaming.name.trim()}>Save</button>
                  <button type="button" className="kd-mini" onClick={() => setRenaming(null)}>Cancel</button>
                </form>
              ) : (
                <a className="kd-docopen" href={`#/doc/${d.id}`}>
                  <FileText size={18} className="kd-docico" aria-hidden="true" />
                  <span className="kd-docname">{d.name}</span>
                  <span className="kd-docmeta">Edited {timeAgo(d.updatedAt)}</span>
                </a>
              )}
              {editable && renaming?.id !== d.id && (
                <span className="kd-docacts">
                  {busy === d.id && <Loader size={14} className="kd-spin" aria-label="Working" />}
                  <button type="button" className="kd-icon" title="Rename" aria-label={`Rename ${d.name}`}
                    onClick={() => setRenaming({ id: d.id, name: d.name })}><Pencil size={15} /></button>
                  <button type="button" className="kd-icon" title="Duplicate" aria-label={`Duplicate ${d.name}`}
                    onClick={() => duplicate(d)} disabled={busy === d.id}><Copy size={15} /></button>
                  <button type="button" className="kd-icon danger" title="Delete" aria-label={`Delete ${d.name}`}
                    onClick={() => setConfirmDelete(d)}><Trash2 size={15} /></button>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {loading && <p className="kd-docs-loading"><Loader size={15} className="kd-spin" /> Loading…</p>}
      {!loading && items.length < total && (
        <button type="button" className="kd-more" onClick={() => load(Math.floor(items.length / PAGE), true)}>
          Show more ({total - items.length} more)
        </button>
      )}

      {confirmDelete && (
        <div className="kd-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) setConfirmDelete(null); }}>
          <div className="kd-dialog" role="alertdialog" aria-modal="true" aria-labelledby="kd-del-title"
            onKeyDown={(e) => { if (e.key === "Escape") setConfirmDelete(null); }}>
            <button type="button" className="kd-icon kd-dialog-x" aria-label="Close" onClick={() => setConfirmDelete(null)}><X size={16} /></button>
            <h2 id="kd-del-title">Delete “{confirmDelete.name}”?</h2>
            <p>It disappears from this workspace for everyone. An administrator can still recover it.</p>
            <div className="kd-dialog-foot">
              <button type="button" className="kd-mini" autoFocus onClick={() => setConfirmDelete(null)}>Cancel</button>
              <button type="button" className="kd-mini danger" disabled={busy === confirmDelete.id} onClick={() => remove(confirmDelete)}>
                {busy === confirmDelete.id ? "Deleting…" : "Delete"}
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
