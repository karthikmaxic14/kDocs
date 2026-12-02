import React, { useState } from "react";
import { LogOut, LogIn, Building2, HardDrive, FileText, FolderArchive } from "lucide-react";
import { useAuth } from "../auth/AuthContext.jsx";
import { useActiveWorkspace } from "../workspace/ActiveWorkspace.jsx";
import { navigate, useRoute } from "../router.js";

const ROLE = { OWNER: "Owner", ORG_ADMIN: "Admin", ORG_MEMBER: "Member", WORKSPACE_ADMIN: "Admin", EDITOR: "Editor", VIEWER: "Viewer" };

/* The slim bar on top: workspace picker, your role there, who you are, sign out.
   Picking another workspace goes to its documents. In local mode it says
   documents stay in this browser and offers sign-in. */
export default function AccountBar() {
  const { status, me, logout, showSignIn } = useAuth();
  const [busy, setBusy] = useState(false);

  if (status === "local") {
    return (
      <div className="kd-bar">
        <span className="kd-bar-note"><HardDrive size={14} /> Working without an account: documents are saved in this browser only.</span>
        <span className="kd-spring" />
        <button type="button" className="kd-bar-btn" onClick={showSignIn}><LogIn size={14} /> Sign in</button>
      </div>
    );
  }
  if (status !== "signedIn" || !me) return null;
  return <SignedInBar me={me} busy={busy} setBusy={setBusy} logout={logout} />;
}

function SignedInBar({ me, busy, setBusy, logout }) {
  const { choices, active, choose } = useActiveWorkspace();
  const route = useRoute();
  const u = me.user;
  const initials = `${u.firstName?.[0] || ""}${u.lastName?.[0] || ""}`.toUpperCase() || "?";
  return (
    <div className="kd-bar">
      <Building2 size={14} className="kd-bar-ico" aria-hidden="true" />
      {choices.length > 0 ? (
        <select className="kd-ws" aria-label="Workspace" value={active?.id || ""}
          onChange={(e) => { choose(e.target.value); navigate("/"); }}>
          {(me.organizations || []).map((o) => (
            <optgroup key={o.id} label={o.name}>
              {o.workspaces.map((w) => <option key={w.id} value={w.id}>{o.name} / {w.name}</option>)}
            </optgroup>
          ))}
        </select>
      ) : <span className="kd-bar-note">No workspace yet</span>}
      {active && <span className="kd-role" title="Your role in this workspace">{ROLE[active.ws.role] || active.ws.role}</span>}
      <nav className="kd-nav" aria-label="Sections">
        <a href="#/" className={route.page === "generated" ? "" : "on"} aria-current={route.page === "docs" ? "page" : undefined}>
          <FileText size={14} /> Documents
        </a>
        <a href="#/generated" className={route.page === "generated" ? "on" : ""} aria-current={route.page === "generated" ? "page" : undefined}>
          <FolderArchive size={14} /> Generated files
        </a>
      </nav>
      <span className="kd-spring" />
      <span className="kd-user" title={u.email}>
        <span className="kd-avatar" aria-hidden="true">{initials}</span>
        <span className="kd-name">{u.firstName} {u.lastName}</span>
      </span>
      <button type="button" className="kd-bar-btn" disabled={busy}
        onClick={async () => { setBusy(true); try { await logout(); navigate("/"); } finally { setBusy(false); } }}>
        <LogOut size={14} /> {busy ? "Signing out…" : "Sign out"}
      </button>
    </div>
  );
}
