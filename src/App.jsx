import React from "react";
import { Loader } from "lucide-react";
import WordDocumentEditor from "./WordDocumentEditor.jsx";
import { AuthProvider, useAuth } from "./auth/AuthContext.jsx";
import { ActiveWorkspaceProvider } from "./workspace/ActiveWorkspace.jsx";
import AuthPage from "./pages/AuthPage.jsx";
import DocumentsPage from "./pages/DocumentsPage.jsx";
import DocumentEditorPage from "./pages/DocumentEditorPage.jsx";
import GeneratedFilesPage from "./pages/GeneratedFilesPage.jsx";
import AccountBar from "./components/AccountBar.jsx";
import { useRoute } from "./router.js";

/* The app around the editor:
   - signed out: the sign-in page;
   - signed in:  the documents of the chosen workspace (#/) and one document
                 in the editor, saved on the server (#/doc/<id>);
   - local mode: the editor alone, saving in this browser, as before. */
export default function App() {
  return (
    <AuthProvider>
      <style dangerouslySetInnerHTML={{ __html: APP_CSS }} />
      <ActiveWorkspaceProvider>
        <Shell />
      </ActiveWorkspaceProvider>
    </AuthProvider>
  );
}

function Shell() {
  const { status } = useAuth();
  const route = useRoute();
  if (status === "loading") {
    return <div className="kd-splash" role="status"><Loader size={18} className="kd-spin" /> Loading…</div>;
  }
  if (status === "signedOut") return <AuthPage />;
  if (status === "local") {
    return (
      <div className="kd-app">
        <AccountBar />
        <div className="kd-editor"><WordDocumentEditor /></div>
      </div>
    );
  }
  return (
    <div className="kd-app">
      <AccountBar />
      {route.page === "doc" ? <DocumentEditorPage key={route.id} id={route.id} />
        : route.page === "generated" ? <GeneratedFilesPage /> : <DocumentsPage />}
    </div>
  );
}

const APP_CSS = `
.kd-auth,.kd-splash,.kd-bar,.kd-docs,.kd-docbar,.kd-strip,.kd-scrim{--kd-accent:#2f5fd0;--kd-accent-2:#244db0;--kd-ink:#1b1e24;--kd-ink-2:#545b67;--kd-ink-3:#8a909c;
 --kd-line:#e4e6ec;--kd-line-2:#d3d7df;--kd-bg:#f4f5f8;--kd-panel:#fff;
 font:14px/1.45 "Inter","Segoe UI Variable Text","Segoe UI",ui-sans-serif,system-ui,-apple-system,sans-serif;color:var(--kd-ink)}
.kd-splash{height:100%;display:flex;align-items:center;justify-content:center;gap:10px;color:var(--kd-ink-2);background:var(--kd-bg)}
@keyframes kd-spin{to{transform:rotate(360deg)}}
.kd-spin{animation:kd-spin 1s linear infinite}

/* sign-in / create account */
.kd-auth{min-height:100%;box-sizing:border-box;display:flex;flex-direction:column;align-items:center;justify-content:center;
 gap:18px;padding:32px 16px;background:radial-gradient(1200px 600px at 50% -10%,#e8eefc 0%,var(--kd-bg) 60%)}
.kd-auth *{box-sizing:border-box}
.kd-card{width:100%;max-width:420px;background:var(--kd-panel);border:1px solid var(--kd-line);border-radius:14px;
 padding:28px 28px 22px;box-shadow:0 1px 2px rgba(16,24,40,.05),0 16px 40px -12px rgba(16,24,40,.18)}
.kd-brand{display:flex;align-items:center;gap:9px;font-size:14px;margin-bottom:22px}
.kd-mark{width:28px;height:28px;border-radius:8px;background:var(--kd-accent);display:inline-flex;align-items:center;justify-content:center}
.kd-card h1{margin:0;font-size:21px;font-weight:650;letter-spacing:-.01em}
.kd-sub{margin:6px 0 18px;color:var(--kd-ink-2);font-size:13.5px}
.kd-banner{display:flex;align-items:flex-start;gap:8px;margin:0 0 14px;padding:10px 12px;border-radius:9px;font-size:13px;
 background:#eef3fd;color:#22407f;border:1px solid #d6e1fa}
.kd-banner.bad{background:#fdf0ef;color:#8f2a22;border-color:#f6d3cf}
.kd-banner.warn{background:#fdf6e9;color:#7a4a08;border-color:#f3e1bd}
.kd-banner svg{flex:none;margin-top:2px}
.kd-row{display:grid;grid-template-columns:1fr 1fr;gap:12px}
@media (max-width:420px){.kd-row{grid-template-columns:1fr;gap:0}.kd-card{padding:22px 18px 18px}}
.kd-field{margin-bottom:14px}
.kd-field label{display:block;margin-bottom:5px;font-size:12.5px;font-weight:600;color:var(--kd-ink-2)}
.kd-opt{font-weight:400;color:var(--kd-ink-3)}
.kd-field input{width:100%;height:38px;padding:0 11px;border:1px solid var(--kd-line-2);border-radius:8px;background:#fff;
 font:inherit;font-size:14px;color:var(--kd-ink);transition:border-color .12s,box-shadow .12s}
.kd-field input::placeholder{color:#a9aeb7}
.kd-field input:focus{outline:none;border-color:var(--kd-accent);box-shadow:0 0 0 3px rgba(47,95,208,.18)}
.kd-field input[aria-invalid="true"]{border-color:#d0463b}
.kd-field input[aria-invalid="true"]:focus{box-shadow:0 0 0 3px rgba(208,70,59,.16)}
.kd-pw{position:relative}
.kd-pw input{padding-right:40px}
.kd-eye{position:absolute;right:4px;top:4px;width:30px;height:30px;border:0;border-radius:6px;background:none;color:var(--kd-ink-3);
 display:inline-flex;align-items:center;justify-content:center;cursor:pointer}
.kd-eye:hover{color:var(--kd-ink);background:#f1f3f6}
.kd-eye:focus-visible{outline:none;box-shadow:0 0 0 3px rgba(47,95,208,.18)}
.kd-err{margin:5px 0 0;font-size:12.5px;color:#b3362c}
.kd-hint{margin:5px 0 0;font-size:12.5px;color:var(--kd-ink-3)}
.kd-primary{width:100%;height:40px;margin-top:6px;border:0;border-radius:9px;background:var(--kd-accent);color:#fff;
 font:inherit;font-size:14px;font-weight:600;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:8px;
 transition:background .12s}
.kd-primary:hover:not(:disabled){background:var(--kd-accent-2)}
.kd-primary:focus-visible{outline:none;box-shadow:0 0 0 3px rgba(47,95,208,.3)}
.kd-primary:disabled{opacity:.75;cursor:default}
.kd-switch{margin:16px 0 0;text-align:center;font-size:13px;color:var(--kd-ink-2)}
.kd-link{border:0;background:none;padding:0;font:inherit;color:var(--kd-accent);font-weight:600;cursor:pointer}
.kd-link:hover{text-decoration:underline}
.kd-link:focus-visible{outline:none;text-decoration:underline}
.kd-local{display:flex;flex-direction:column;align-items:center;gap:2px;font-size:12.5px;color:var(--kd-ink-3)}
.kd-local .kd-link{font-weight:500;color:var(--kd-ink-2)}

/* app shell: account bar over the page */
.kd-app{height:100%;display:flex;flex-direction:column}
.kd-editor{flex:1;min-height:0}
.kd-bar{flex:none;display:flex;align-items:center;gap:10px;height:38px;padding:0 12px;background:#fff;border-bottom:1px solid var(--kd-line);font-size:12.5px}
.kd-bar-ico{color:var(--kd-ink-3);flex:none}
.kd-ws{height:26px;max-width:min(360px,45vw);border:1px solid var(--kd-line-2);border-radius:7px;background:#fff;padding:0 6px;font:inherit;font-size:12.5px;color:var(--kd-ink)}
.kd-ws:focus{outline:none;border-color:var(--kd-accent);box-shadow:0 0 0 3px rgba(47,95,208,.18)}
.kd-role{padding:2px 7px;border-radius:999px;background:#eef3fd;color:#22407f;font-size:11.5px;font-weight:600}
.kd-bar-note{display:inline-flex;align-items:center;gap:6px;color:var(--kd-ink-2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.kd-spring{flex:1}
.kd-user{display:inline-flex;align-items:center;gap:7px;min-width:0}
.kd-avatar{width:24px;height:24px;border-radius:50%;background:var(--kd-accent);color:#fff;font-size:10.5px;font-weight:700;
 display:inline-flex;align-items:center;justify-content:center;flex:none}
.kd-name{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:180px}
.kd-bar-btn{display:inline-flex;align-items:center;gap:6px;height:26px;padding:0 10px;border:1px solid var(--kd-line-2);border-radius:7px;
 background:#fff;font:inherit;font-size:12.5px;color:var(--kd-ink-2);cursor:pointer;white-space:nowrap}
.kd-bar-btn:hover:not(:disabled){border-color:#c2c7d1;color:var(--kd-ink)}
.kd-nav{display:flex;align-items:center;gap:2px;margin-left:6px}
.kd-nav a{display:inline-flex;align-items:center;gap:6px;height:26px;padding:0 10px;border-radius:7px;color:var(--kd-ink-2);text-decoration:none;font-size:12.5px;white-space:nowrap}
.kd-nav a:hover{background:#f1f3f6;color:var(--kd-ink)}
.kd-nav a.on{background:#eef3fd;color:var(--kd-accent);font-weight:600}
@media (max-width:720px){.kd-nav a{padding:0 7px}.kd-nav a svg{display:none}}
.kd-bar-btn:focus-visible{outline:none;box-shadow:0 0 0 3px rgba(47,95,208,.18)}
@media (max-width:640px){.kd-name,.kd-role{display:none}.kd-bar-note{font-size:11.5px}}

/* small buttons shared by the pages */
.kd-mini{display:inline-flex;align-items:center;gap:6px;height:30px;padding:0 12px;border:1px solid var(--kd-line-2);border-radius:8px;
 background:#fff;font:inherit;font-size:13px;color:var(--kd-ink);cursor:pointer;white-space:nowrap}
.kd-mini:hover:not(:disabled){border-color:#c2c7d1}
.kd-mini.solid{background:var(--kd-accent);border-color:var(--kd-accent);color:#fff;font-weight:600}
.kd-mini.solid:hover:not(:disabled){background:var(--kd-accent-2)}
.kd-mini.danger{background:#c0392b;border-color:#c0392b;color:#fff;font-weight:600}
.kd-mini:disabled{opacity:.6;cursor:default}
.kd-mini:focus-visible,.kd-icon:focus-visible,.kd-new:focus-visible,.kd-back:focus-visible,.kd-more:focus-visible{outline:none;box-shadow:0 0 0 3px rgba(47,95,208,.25)}
.kd-icon{width:30px;height:30px;border:0;border-radius:7px;background:none;color:var(--kd-ink-3);display:inline-flex;align-items:center;justify-content:center;cursor:pointer}
.kd-icon:hover:not(:disabled){background:#eef0f4;color:var(--kd-ink)}
.kd-icon.danger:hover:not(:disabled){background:#fdecea;color:#c0392b}

/* documents page */
.kd-docs{flex:1;min-height:0;overflow:auto;box-sizing:border-box;padding:28px max(16px,calc((100% - 920px)/2)) 48px;background:var(--kd-bg)}
.kd-docs *{box-sizing:border-box}
.kd-docs-head{display:flex;align-items:flex-end;gap:12px;flex-wrap:wrap;margin-bottom:18px}
.kd-docs-crumb{margin:0 0 2px;font-size:12.5px;color:var(--kd-ink-3)}
.kd-docs-head h1{margin:0;font-size:22px;font-weight:650;letter-spacing:-.01em}
.kd-search{display:flex;align-items:center;gap:7px;height:36px;padding:0 10px;border:1px solid var(--kd-line-2);border-radius:9px;background:#fff;color:var(--kd-ink-3);width:min(280px,100%)}
.kd-search:focus-within{border-color:var(--kd-accent);box-shadow:0 0 0 3px rgba(47,95,208,.18)}
.kd-search input{flex:1;min-width:0;border:0;outline:none;background:none;font:inherit;font-size:13.5px;color:var(--kd-ink)}
.kd-new{display:inline-flex;align-items:center;gap:7px;height:36px;padding:0 14px;border:0;border-radius:9px;background:var(--kd-accent);color:#fff;
 font:inherit;font-size:13.5px;font-weight:600;cursor:pointer;white-space:nowrap}
.kd-new:hover:not(:disabled){background:var(--kd-accent-2)}
.kd-new:disabled{opacity:.75}
.kd-doclist{list-style:none;margin:0;padding:0;background:#fff;border:1px solid var(--kd-line);border-radius:12px;overflow:hidden}
.kd-docrow{display:flex;align-items:center;gap:6px;padding-right:8px;border-top:1px solid var(--kd-line)}
.kd-docrow:first-child{border-top:0}
.kd-docrow:hover{background:#fafbfd}
.kd-docopen{flex:1;min-width:0;display:grid;grid-template-columns:auto minmax(0,1fr) auto;align-items:center;gap:12px;padding:13px 16px;color:inherit;text-decoration:none}
.kd-docopen:focus-visible{outline:none;box-shadow:inset 0 0 0 2px var(--kd-accent);border-radius:8px}
.kd-docico{color:var(--kd-accent)}
.kd-docname{font-weight:550;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.kd-docmeta{font-size:12.5px;color:var(--kd-ink-3);white-space:nowrap}
.kd-docacts{display:flex;align-items:center;gap:2px;flex:none}
.kd-rename{flex:1;display:flex;align-items:center;gap:8px;padding:8px 8px 8px 16px}
.kd-rename input{flex:1;min-width:0;height:32px;padding:0 10px;border:1px solid var(--kd-accent);border-radius:7px;font:inherit;font-size:14px;box-shadow:0 0 0 3px rgba(47,95,208,.18);outline:none}
.kd-docs-empty{display:flex;flex-direction:column;align-items:center;gap:10px;padding:48px 16px;border:1px dashed var(--kd-line-2);border-radius:12px;background:#fff;color:var(--kd-ink-2);text-align:center}
.kd-docs-empty svg{color:var(--kd-ink-3)}
.kd-docs-empty p{margin:0}
.kd-docs-loading{display:flex;align-items:center;gap:8px;justify-content:center;color:var(--kd-ink-3);font-size:13px}
.kd-more{display:block;margin:14px auto 0;height:34px;padding:0 16px;border:1px solid var(--kd-line-2);border-radius:9px;background:#fff;font:inherit;font-size:13px;cursor:pointer}
@media (max-width:640px){.kd-docmeta{display:none}.kd-docs-head h1{font-size:19px}}

/* delete confirmation */
.kd-scrim{position:fixed;inset:0;z-index:300;display:grid;place-items:center;padding:16px;background:rgba(16,24,40,.32)}
.kd-dialog{position:relative;width:min(420px,100%);padding:22px 22px 18px;background:#fff;border-radius:12px;box-shadow:0 20px 50px -12px rgba(16,24,40,.35)}
.kd-dialog h2{margin:0 28px 8px 0;font-size:17px;font-weight:650}
.kd-dialog p{margin:0;color:var(--kd-ink-2);font-size:13.5px}
.kd-dialog-x{position:absolute;top:12px;right:12px}
.kd-dialog-foot{display:flex;justify-content:flex-end;gap:8px;margin-top:20px}

/* document page: back, save status, banners */
.kd-docpage{flex:1;min-height:0;display:flex;flex-direction:column}
.kd-docbar{flex:none;display:flex;align-items:center;gap:10px;height:40px;padding:0 12px;background:#fbfcfd;border-bottom:1px solid var(--kd-line);font-size:12.5px}
.kd-back{display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 10px 0 6px;border:0;border-radius:7px;background:none;font:inherit;font-size:13px;font-weight:550;color:var(--kd-ink-2);cursor:pointer}
.kd-back:hover{background:#eef0f4;color:var(--kd-ink)}
.kd-pill{display:inline-flex;align-items:center;gap:6px;height:24px;padding:0 10px;border-radius:999px;background:#eef0f4;color:var(--kd-ink-2);font-size:12px;font-weight:600;white-space:nowrap}
.kd-pill.ok{background:#e8f6ee;color:#1f7a45}
.kd-pill.warn{background:#fdf3e1;color:#8a5306}
.kd-pill.bad{background:#fdecea;color:#a8322a}
.kd-pill.view{background:#eef3fd;color:#22407f}
.kd-strip{flex:none;display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:8px 12px;font-size:13px;border-bottom:1px solid var(--kd-line)}
.kd-strip.info{background:#eef3fd;color:#22407f}
.kd-strip.warn{background:#fdf6e9;color:#7a4a08}
.kd-strip svg{flex:none}
.kd-strip > span:not(.kd-spring){flex:1 1 320px}
`;
