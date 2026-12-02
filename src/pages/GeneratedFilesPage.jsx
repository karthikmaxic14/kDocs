import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  FolderArchive, FileText, Download, Trash2, Loader, AlertCircle, X, Clock, CheckCircle2, XCircle, ChevronDown, RefreshCw, Archive,
} from "lucide-react";
import * as client from "../api/apiClient.js";
import { useActiveWorkspace } from "../workspace/ActiveWorkspace.jsx";

const PAGE = 50;

const bytes = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} B`);
const time = (iso) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const day = (iso) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });

/** "Today", "Yesterday", or the full date, for a job's local creation day. */
function dayLabel(d) {
  const start = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((start(new Date()) - start(d)) / 86400000);
  if (diff === 0) return "Today";
  if (diff === 1) return "Yesterday";
  return d.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long", year: "numeric" });
}

function save(blob, fileName) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}

/* Generated files: your generation jobs in this workspace, newest first, grouped by day.
   Jobs run on the server; this page follows the ones still running. */
/* "30 PDF files", "30 PDF and 30 Word files", "2 Word files": what a job makes, from its files once done. */
function filesLabel(j) {
  const files = j.files || [];
  const word = files.filter((f) => /.docx$/i.test(f.name)).length;
  const pdf = files.length ? files.length - word : j.total;
  const n = (k, what) => `${k} ${what} ${k === 1 ? "file" : "files"}`;
  if (word && pdf) return `${pdf} PDF and ${n(word, "Word")}`;
  return word ? n(word, "Word") : n(pdf, "PDF");
}

export default function GeneratedFilesPage() {
  const { active } = useActiveWorkspace();
  const [items, setItems] = useState([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [open, setOpen] = useState(() => new Set());       // jobs whose file list is shown
  const [busy, setBusy] = useState(null);                  // "<jobId>" or "<jobId>:<index>" while downloading
  const [confirmDelete, setConfirmDelete] = useState(null);
  const pages = useRef(1);

  const load = useCallback(async ({ quiet = false } = {}) => {
    if (!active) return;
    if (!quiet) setLoading(true);
    try {
      const r = await client.listGenerations(active.id, { page: 0, size: PAGE * pages.current });
      setItems(r.items);
      setTotal(r.total);
      setError(null);
    } catch (e) {
      if (!quiet) setError(e.message);
    } finally {
      if (!quiet) setLoading(false);
    }
  }, [active]);

  useEffect(() => { pages.current = 1; load(); }, [load]);

  /* Follow running jobs: refresh every few seconds while any is queued or running (and the tab is visible). */
  const running = items.some((j) => j.status === "QUEUED" || j.status === "RUNNING");
  useEffect(() => {
    if (!running) return undefined;
    const t = setInterval(() => { if (!document.hidden) load({ quiet: true }); }, 2500);
    return () => clearInterval(t);
  }, [running, load]);

  const groups = useMemo(() => {
    const out = [];
    items.forEach((j) => {
      const d = new Date(j.createdAt);
      const key = d.toDateString();
      if (!out.length || out[out.length - 1].key !== key) out.push({ key, label: dayLabel(d), jobs: [] });
      out[out.length - 1].jobs.push(j);
    });
    return out;
  }, [items]);

  const downloadAll = async (j) => {
    setBusy(j.id);
    try {
      const f = (j.files?.length || 0) === 1
        ? await client.downloadGenerationFile(j.id, 0)
        : await client.downloadFile(`/generations/${encodeURIComponent(j.id)}/file`);
      save(f.blob, f.fileName);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(null);
    }
  };
  const downloadOne = async (j, f) => {
    setBusy(`${j.id}:${f.index}`);
    try {
      const r = await client.downloadGenerationFile(j.id, f.index);
      save(r.blob, r.fileName);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(null);
    }
  };
  const remove = async (j) => {
    setBusy(j.id);
    try {
      await client.deleteGeneration(j.id);
      setItems((xs) => xs.filter((x) => x.id !== j.id));
      setTotal((t) => t - 1);
      setConfirmDelete(null);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(null);
    }
  };
  const toggle = (id) => setOpen((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  if (!active) return <main className="kd-docs"><p className="kd-docs-loading">No workspace selected.</p></main>;

  return (
    <main className="kd-docs kd-gen">
      <style dangerouslySetInnerHTML={{ __html: GEN_CSS }} />
      <div className="kd-docs-head">
        <div style={{ flex: 1, minWidth: 0 }}>
          <p className="kd-docs-crumb">{active.org.name} / {active.ws.name}</p>
          <h1>Generated files</h1>
          <p className="kd-gen-sub">PDF (and Word) files made from your data, newest first. They're kept for 30 days.</p>
        </div>
        <button type="button" className="kd-bar-btn" onClick={() => load()} disabled={loading}>
          <RefreshCw size={14} className={loading ? "kd-spin" : ""} /> Refresh
        </button>
      </div>

      {error && (
        <div className="kd-banner bad kd-gen-err" role="alert">
          <AlertCircle size={15} /><span>{error}</span>
          <button type="button" className="kd-icon" aria-label="Dismiss" onClick={() => setError(null)}><X size={14} /></button>
        </div>
      )}

      {!loading && items.length === 0 && !error && (
        <div className="kd-docs-empty">
          <FolderArchive size={28} />
          <p><b>No generated files yet.</b></p>
          <p>Open a document that uses variables, then choose <b>Generate from data</b> and <b>Separate PDF files</b>.
            The files appear here, by date.</p>
        </div>
      )}

      {groups.map((g) => (
        <section key={g.key} className="kd-gen-day" aria-label={g.label}>
          <h2>{g.label}</h2>
          <ul className="kd-doclist">
            {g.jobs.map((j) => {
              const isOpen = open.has(j.id);
              const pct = j.total ? Math.round((j.done / j.total) * 100) : 0;
              return (
                <li key={j.id} className={`kd-job ${j.status.toLowerCase()}`}>
                  <div className="kd-job-row">
                    <span className="kd-job-ico" aria-hidden="true">
                      {j.status === "DONE" ? <CheckCircle2 size={18} /> : j.status === "FAILED" ? <XCircle size={18} />
                        : j.status === "RUNNING" ? <Loader size={18} className="kd-spin" /> : j.status === "QUEUED" ? <Clock size={18} /> : <Archive size={18} />}
                    </span>
                    <div className="kd-job-main">
                      <div className="kd-job-name">{j.name}</div>
                      <div className="kd-job-meta">
                        <span>{time(j.createdAt)}</span>
                        <span>from <a href={`#/doc/${j.documentId}`}>{j.documentName || "a document"}</a></span>
                        {j.total > 0 && <span>{filesLabel(j)}{j.sizeBytes > 0 && ` · ${bytes(j.sizeBytes)}`}</span>}
                      </div>
                      {j.status === "RUNNING" && j.total === 0 && <div className="kd-job-state">Reading the data and laying the documents out…</div>}
                      {j.status === "RUNNING" && j.total > 0 && (
                        <div className="kd-job-progress">
                          <div className="kd-job-bar" role="progressbar" aria-valuemin={0} aria-valuemax={j.total} aria-valuenow={j.done}
                            aria-label={`${j.done} of ${j.total} made`}><span style={{ width: `${pct}%` }} /></div>
                          <span>{j.done} of {j.total}</span>
                        </div>
                      )}
                      {j.status === "QUEUED" && <div className="kd-job-state">Waiting to start…</div>}
                      {j.status === "FAILED" && <div className="kd-job-state bad">Failed: {j.error || "the PDF files couldn't be made."}</div>}
                      {j.status === "EXPIRED" && <div className="kd-job-state">Files deleted (kept for 30 days).</div>}
                      {j.status === "DONE" && j.expiresAt && <div className="kd-job-state ok">Ready · kept until {day(j.expiresAt)}</div>}
                    </div>
                    <div className="kd-job-acts">
                      {j.status === "DONE" && (<>
                        <button type="button" className="kd-mini solid" onClick={() => downloadAll(j)} disabled={busy === j.id}>
                          {busy === j.id ? <Loader size={14} className="kd-spin" /> : <Download size={14} />}
                          {j.files?.length === 1 ? ` Download ${/.docx$/i.test(j.files[0].name) ? "Word file" : "PDF"}` : " Download all (ZIP)"}
                        </button>
                        {j.files?.length > 1 && (
                          <button type="button" className="kd-mini" aria-expanded={isOpen} onClick={() => toggle(j.id)}>
                            Files <ChevronDown size={14} style={{ transform: isOpen ? "rotate(180deg)" : "none" }} />
                          </button>
                        )}
                      </>)}
                      <button type="button" className="kd-icon danger" title={j.status === "RUNNING" || j.status === "QUEUED" ? "Cancel and delete" : "Delete"}
                        aria-label={`Delete ${j.name}`} onClick={() => setConfirmDelete(j)}><Trash2 size={15} /></button>
                    </div>
                  </div>
                  {isOpen && j.status === "DONE" && (
                    <ul className="kd-job-files">
                      {j.files.map((f) => (
                        <li key={f.index}>
                          <FileText size={15} aria-hidden="true" />
                          <span className="kd-job-fname" title={f.name}>{f.name}</span>
                          <span className="kd-job-fsize">{bytes(f.size)}</span>
                          <button type="button" className="kd-icon" title="Download" aria-label={`Download ${f.name}`}
                            onClick={() => downloadOne(j, f)} disabled={busy === `${j.id}:${f.index}`}>
                            {busy === `${j.id}:${f.index}` ? <Loader size={15} className="kd-spin" /> : <Download size={15} />}
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      ))}

      {loading && <p className="kd-docs-loading"><Loader size={15} className="kd-spin" /> Loading…</p>}
      {!loading && items.length < total && (
        <button type="button" className="kd-more" onClick={() => { pages.current += 1; load(); }}>
          Show older ({total - items.length} more)
        </button>
      )}

      {confirmDelete && (
        <div className="kd-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) setConfirmDelete(null); }}>
          <div className="kd-dialog" role="alertdialog" aria-modal="true" aria-labelledby="kd-gdel-title"
            onKeyDown={(e) => { if (e.key === "Escape") setConfirmDelete(null); }}>
            <button type="button" className="kd-icon kd-dialog-x" aria-label="Close" onClick={() => setConfirmDelete(null)}><X size={16} /></button>
            <h2 id="kd-gdel-title">Delete “{confirmDelete.name}”?</h2>
            <p>
              {confirmDelete.status === "RUNNING" || confirmDelete.status === "QUEUED"
                ? "The job stops and nothing is kept."
                : `Its ${confirmDelete.files?.length || confirmDelete.total} ${(confirmDelete.files?.length || confirmDelete.total) === 1 ? "file is" : "files are"} deleted from the server. The document itself isn't affected.`}
            </p>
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

const GEN_CSS = `
.kd-gen-sub{margin:4px 0 0;font-size:13px;color:var(--kd-ink-2)}
.kd-gen-err{display:flex;align-items:center;gap:8px;margin-bottom:14px}
.kd-gen-err span{flex:1}
.kd-gen-day{margin-bottom:22px}
.kd-gen-day h2{margin:0 0 8px;font-size:12px;font-weight:650;letter-spacing:.05em;text-transform:uppercase;color:var(--kd-ink-3)}
.kd-job{border-top:1px solid var(--kd-line)}
.kd-job:first-child{border-top:0}
.kd-job-row{display:flex;align-items:flex-start;gap:12px;padding:13px 12px 13px 16px}
.kd-job-ico{flex:none;margin-top:1px;color:var(--kd-ink-3)}
.kd-job.done .kd-job-ico{color:#1d7044}
.kd-job.failed .kd-job-ico{color:#b3362c}
.kd-job.running .kd-job-ico{color:var(--kd-accent)}
.kd-job-main{flex:1;min-width:0}
.kd-job-name{font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.kd-job-meta{display:flex;flex-wrap:wrap;gap:2px 0;margin-top:2px;font-size:12.5px;color:var(--kd-ink-3)}
.kd-job-meta span+span::before{content:"·";margin:0 7px}
.kd-job-meta a{color:var(--kd-ink-2);text-decoration:none}
.kd-job-meta a:hover{color:var(--kd-accent);text-decoration:underline}
.kd-job-state{margin-top:5px;font-size:12.5px;color:var(--kd-ink-2)}
.kd-job-state.ok{color:#1d7044}
.kd-job-state.bad{color:#b3362c}
.kd-job-progress{display:flex;align-items:center;gap:10px;margin-top:7px;font-size:12px;color:var(--kd-ink-2)}
.kd-job-bar{flex:1;max-width:320px;height:6px;border-radius:999px;background:#e8ebf1;overflow:hidden}
.kd-job-bar span{display:block;height:100%;background:var(--kd-accent);transition:width .3s}
.kd-job-acts{display:flex;align-items:center;gap:6px;flex:none}
.kd-job-acts .kd-mini{display:inline-flex;align-items:center;gap:5px;white-space:nowrap}
.kd-job-files{list-style:none;margin:0;padding:4px 12px 10px 46px;border-top:1px dashed var(--kd-line)}
.kd-job-files li{display:flex;align-items:center;gap:9px;padding:3px 0;font-size:13px;color:var(--kd-ink-2)}
.kd-job-files svg{flex:none;color:var(--kd-ink-3)}
.kd-job-fname{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--kd-ink)}
.kd-job-fsize{font-size:12px;color:var(--kd-ink-3);white-space:nowrap}
@media (max-width:640px){
  .kd-job-row{flex-wrap:wrap}
  .kd-job-acts{width:100%;justify-content:flex-end}
  .kd-job-files{padding-left:16px}
}
`;
