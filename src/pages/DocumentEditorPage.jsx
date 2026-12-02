import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Check, CloudOff, Loader, AlertTriangle, Eye, History } from "lucide-react";
import WordDocumentEditor from "../WordDocumentEditor.jsx";
import * as client from "../api/apiClient.js";
import { ApiStorageAdapter } from "../storage/ApiStorageAdapter.js";
import { StorageError } from "../storage/StorageError.js";
import { useActiveWorkspace, canEdit } from "../workspace/ActiveWorkspace.jsx";
import { navigate } from "../router.js";
import { timeAgo } from "./DocumentsPage.jsx";

/* One server document in the editor. The editor itself is unchanged: it loads
   and saves through an ApiStorageAdapter (revision-checked saves, one at a time,
   copies kept on this device when a save fails). This page adds the status pill,
   the conflict and restore banners, and a read-only notice for viewers. */
export default function DocumentEditorPage({ id }) {
  const { byId, choose, active } = useActiveWorkspace();
  const [meta, setMeta] = useState(null);           // the document as the API lists it (no content needed)
  const [loadError, setLoadError] = useState(null);
  const [mount, setMount] = useState({ n: 0, restore: false });   // remount the editor: reload / restore
  const [status, setStatus] = useState({ state: "saved" });
  const [recovery, setRecovery] = useState(null);   // { at } — unsaved changes left on this device
  const [conflict, setConflict] = useState(false);
  const [resolving, setResolving] = useState(false);
  const adapterRef = useRef(null);
  const pendingRef = useRef(false);

  /* What the document is and what we may do with it, before the editor mounts. */
  useEffect(() => {
    let cancelled = false;
    setMeta(null);
    setLoadError(null);
    client.getDocument(id).then((d) => {
      if (cancelled) return;
      setMeta({ id: d.id, name: d.name, role: d.role, workspaceId: d.workspaceId, revision: d.revision, updatedAt: d.updatedAt });
      if (byId(d.workspaceId) && active?.id !== d.workspaceId) choose(d.workspaceId);
    }).catch((e) => { if (!cancelled) setLoadError(e); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const readOnly = meta ? !canEdit(meta.role) : false;

  const onStatus = useCallback((s) => {
    if (s.status === "saving") { pendingRef.current = true; setStatus({ state: "saving" }); }
    else if (s.status === "saved") {
      pendingRef.current = false;
      setStatus({ state: "saved", at: Date.now() });
      /* A save can finish after this page is gone (it's flushed on leaving): tell the documents list. */
      window.dispatchEvent(new CustomEvent("kd:document-saved"));
    }
    else if (s.status === "offline") setStatus({ state: "offline", retryIn: s.retryIn });
    else if (s.status === "conflict") { setConflict(true); setStatus({ state: "conflict" }); }
    else if (s.status === "failed") setStatus({ state: "failed", message: s.error?.userMessage || s.error?.message });
  }, []);

  /* A fresh adapter per document and per (re)mount. Viewers get one that never saves. */
  const storage = useMemo(() => {
    if (!meta) return null;
    const a = new ApiStorageAdapter({
      documentId: id, baseUrl: client.API_BASE, getAccessToken: client.getFreshAccessToken,
      onStatus, restoreLocalCopy: mount.restore,
    });
    adapterRef.current = a;
    if (!canEdit(meta.role)) {
      return {
        get: (k) => a.get(k),
        set: () => Promise.reject(new StorageError("forbidden", "You can view this document but not change it, so your edits aren't saved.")),
      };
    }
    return a;
  }, [meta, id, mount, onStatus]);

  /* Unsaved changes left on this device (a save failed, or the tab closed while offline)? Offer them. */
  useEffect(() => {
    if (!storage || mount.restore) return;
    const rec = adapterRef.current?.readRecovery();
    setRecovery(rec ? { at: rec.at } : null);
  }, [storage, mount.restore]);

  /* The editor's own report: a save it started, or one refused before reaching the server. */
  /* Generating PDF files from data runs on the server: the editor lays the pages out, the API makes the PDFs. */
  const generator = useMemo(() => ({
    start: (payload) => client.startGeneration(id, payload),
    status: (runId) => client.getGeneration(runId),
    cancel: (runId) => client.cancelGeneration(runId),
    download: (runId) => client.downloadGeneration(runId),
  }), [id]);
  const onSaveState = useCallback((s) => {
    if (s.status === "saving") pendingRef.current = true;
    if (s.status === "failed" && s.error?.code === "forbidden") setStatus({ state: "readonly" });
  }, []);

  /* Leaving with a save still waiting or in flight: let the browser ask first. */
  useEffect(() => {
    const warn = (e) => {
      if (pendingRef.current || adapterRef.current?.busy) { e.preventDefault(); e.returnValue = ""; }
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, []);

  const reloadLatest = () => {
    setConflict(false);
    setStatus({ state: "saved" });
    setMount((m) => ({ n: m.n + 1, restore: false }));   // the copy stays on this device: the restore banner offers it
  };
  const keepMine = async () => {
    setResolving(true);
    try {
      await adapterRef.current.keepMine();
      setConflict(false);
      setStatus({ state: "saved", at: Date.now() });
    } catch (e) {
      setStatus({ state: "failed", message: e.userMessage || e.message });
    } finally {
      setResolving(false);
    }
  };
  const restoreLocal = () => { setRecovery(null); setMount((m) => ({ n: m.n + 1, restore: true })); };
  const discardLocal = () => { adapterRef.current?.clearRecovery(); setRecovery(null); };
  const newDocument = useCallback(async () => {
    if (!meta) return;
    try {
      const d = await client.createDocument(meta.workspaceId, "Untitled document");
      navigate(`/doc/${d.id}`);
    } catch (e) {
      setStatus({ state: "failed", message: e.message });
    }
  }, [meta]);

  if (loadError) {
    return (
      <main className="kd-docs">
        <div className="kd-banner bad" role="alert"><AlertTriangle size={15} />
          {loadError.status === 404 ? "This document doesn't exist, or you don't have access to it." : loadError.message}
        </div>
        <button type="button" className="kd-mini" onClick={() => navigate("/")}><ArrowLeft size={14} /> Back to documents</button>
      </main>
    );
  }
  if (!meta || !storage) {
    return <div className="kd-splash" role="status"><Loader size={18} className="kd-spin" /> Opening document…</div>;
  }

  return (
    <div className="kd-docpage">
      <div className="kd-docbar">
        <button type="button" className="kd-back" onClick={() => navigate("/")}><ArrowLeft size={15} /> Documents</button>
        <span className="kd-spring" />
        {readOnly
          ? <span className="kd-pill view"><Eye size={13} /> View only</span>
          : <SavePill status={status} />}
      </div>
      {readOnly && (
        <div className="kd-strip info" role="status">
          You can view this document but not change it. Ask a workspace admin for editor access to make changes.
        </div>
      )}
      {conflict && (
        <div className="kd-strip warn" role="alert">
          <AlertTriangle size={15} />
          <span>Someone else saved this document since you opened it, so your latest changes weren't saved over theirs.
            Your version is kept on this device.</span>
          <span className="kd-spring" />
          <button type="button" className="kd-mini" onClick={reloadLatest} disabled={resolving}>Reload latest</button>
          <button type="button" className="kd-mini solid" onClick={keepMine} disabled={resolving}>
            {resolving ? "Saving…" : "Keep my version"}
          </button>
        </div>
      )}
      {recovery && !conflict && !readOnly && (
        <div className="kd-strip info" role="status">
          <History size={15} />
          <span>Unsaved changes from {timeAgo(new Date(recovery.at).toISOString())} are kept on this device.</span>
          <span className="kd-spring" />
          <button type="button" className="kd-mini" onClick={discardLocal}>Discard them</button>
          <button type="button" className="kd-mini solid" onClick={restoreLocal}>Restore them</button>
        </div>
      )}
      <div className="kd-editor">
        <WordDocumentEditor key={`${id}:${mount.n}`} docKey={id} storage={storage}
          onSaveState={onSaveState} onNewDocument={canEdit(meta.role) ? newDocument : null} generator={generator} />
      </div>
    </div>
  );
}

function SavePill({ status }) {
  const s = status.state;
  if (s === "saving") return <span className="kd-pill"><Loader size={13} className="kd-spin" /> Saving…</span>;
  if (s === "offline") return <span className="kd-pill warn" title="Changes are kept on this device and save by themselves when you're back online"><CloudOff size={13} /> Offline: will save when back online</span>;
  if (s === "conflict") return <span className="kd-pill bad"><AlertTriangle size={13} /> Not saved: changed elsewhere</span>;
  if (s === "failed") return <span className="kd-pill bad" title={status.message}><AlertTriangle size={13} /> Not saved</span>;
  if (s === "readonly") return <span className="kd-pill view"><Eye size={13} /> View only</span>;
  return <span className="kd-pill ok"><Check size={13} /> Saved</span>;
}
