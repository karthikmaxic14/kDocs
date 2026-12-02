import React, { useEffect, useMemo, useState } from "react";
import { LogOut, LogIn, Building2, HardDrive } from "lucide-react";
import { useAuth } from "../auth/AuthContext.jsx";

const ROLE = { OWNER: "Owner", ORG_ADMIN: "Admin", ORG_MEMBER: "Member", WORKSPACE_ADMIN: "Admin", EDITOR: "Editor", VIEWER: "Viewer" };

/* A slim bar above the editor: who's signed in, which organization/workspace
   they're in, and sign-out. In local mode it says documents stay in this
   browser and offers sign-in. (Documents move to workspaces in Milestone 4.) */
export default function AccountBar() {
  const { status, me, logout, showSignIn } = useAuth();
  const [busy, setBusy] = useState(false);

  const choices = useMemo(() => (me?.organizations || []).flatMap((o) =>
    o.workspaces.map((w) => ({ key: w.id, org: o, ws: w }))), [me]);
  const prefKey = me ? `kd-workspace:${me.user.id}` : null;
  const [active, setActive] = useState(null);

  useEffect(() => {
    if (!choices.length) { setActive(null); return; }
    let saved = null;
    try { saved = prefKey && localStorage.getItem(prefKey); } catch { /* storage unavailable */ }
    setActive(choices.some((c) => c.key === saved) ? saved : choices[0].key);
  }, [choices, prefKey]);

  const pick = (key) => {
    setActive(key);
    try { prefKey && localStorage.setItem(prefKey, key); } catch { /* storage unavailable */ }
  };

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

  const u = me.user;
  const initials = `${u.firstName?.[0] || ""}${u.lastName?.[0] || ""}`.toUpperCase() || "?";
  const current = choices.find((c) => c.key === active);
  return (
    <div className="kd-bar">
      <Building2 size={14} className="kd-bar-ico" aria-hidden="true" />
      {choices.length > 0 ? (
        <select className="kd-ws" aria-label="Workspace" value={active || ""} onChange={(e) => pick(e.target.value)}>
          {(me.organizations || []).map((o) => (
            <optgroup key={o.id} label={o.name}>
              {o.workspaces.map((w) => <option key={w.id} value={w.id}>{o.name} / {w.name}</option>)}
            </optgroup>
          ))}
        </select>
      ) : <span className="kd-bar-note">No workspace yet</span>}
      {current && <span className="kd-role" title="Your role in this workspace">{ROLE[current.ws.role] || current.ws.role}</span>}
      <span className="kd-spring" />
      <span className="kd-user" title={u.email}>
        <span className="kd-avatar" aria-hidden="true">{initials}</span>
        <span className="kd-name">{u.firstName} {u.lastName}</span>
      </span>
      <button type="button" className="kd-bar-btn" disabled={busy}
        onClick={async () => { setBusy(true); try { await logout(); } finally { setBusy(false); } }}>
        <LogOut size={14} /> {busy ? "Signing out…" : "Sign out"}
      </button>
    </div>
  );
}
