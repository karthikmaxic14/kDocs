import React from "react";
import { Loader } from "lucide-react";
import WordDocumentEditor from "./WordDocumentEditor.jsx";
import { AuthProvider, useAuth } from "./auth/AuthContext.jsx";
import AuthPage from "./pages/AuthPage.jsx";
import AccountBar from "./components/AccountBar.jsx";

/* The app around the editor: sign-in first, then the editor under an account bar.
   The editor itself is unchanged and still saves drafts in this browser —
   documents move to workspaces on the server in Milestone 4. */
export default function App() {
  return (
    <AuthProvider>
      <style dangerouslySetInnerHTML={{ __html: APP_CSS }} />
      <Shell />
    </AuthProvider>
  );
}

function Shell() {
  const { status } = useAuth();
  if (status === "loading") {
    return <div className="kd-splash" role="status"><Loader size={18} className="kd-spin" /> Loading…</div>;
  }
  if (status === "signedOut") return <AuthPage />;
  return (
    <div className="kd-app">
      <AccountBar />
      <div className="kd-editor"><WordDocumentEditor /></div>
    </div>
  );
}

const APP_CSS = `
.kd-auth,.kd-splash,.kd-bar{--kd-accent:#2f5fd0;--kd-accent-2:#244db0;--kd-ink:#1b1e24;--kd-ink-2:#545b67;--kd-ink-3:#8a909c;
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

/* app shell: account bar over the editor */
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
.kd-bar-btn:focus-visible{outline:none;box-shadow:0 0 0 3px rgba(47,95,208,.18)}
@media (max-width:640px){.kd-name,.kd-role{display:none}.kd-bar-note{font-size:11.5px}}
`;
