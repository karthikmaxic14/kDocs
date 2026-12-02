import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { useAuth } from "../auth/AuthContext.jsx";

/* The workspace the user is working in: chosen in the account bar, listed on
   the documents page, remembered per user in this browser. */
const Ctx = createContext(null);

export function ActiveWorkspaceProvider({ children }) {
  const { me } = useAuth();
  const choices = useMemo(() => (me?.organizations || []).flatMap((o) =>
    o.workspaces.map((w) => ({ id: w.id, org: o, ws: w }))), [me]);
  const prefKey = me ? `kd-workspace:${me.user.id}` : null;
  const [activeId, setActiveId] = useState(null);

  useEffect(() => {
    if (!choices.length) { setActiveId(null); return; }
    let saved = null;
    try { saved = prefKey && localStorage.getItem(prefKey); } catch { /* storage unavailable */ }
    setActiveId((cur) => (choices.some((c) => c.id === cur) ? cur : choices.some((c) => c.id === saved) ? saved : choices[0].id));
  }, [choices, prefKey]);

  const choose = useCallback((id) => {
    setActiveId(id);
    try { prefKey && localStorage.setItem(prefKey, id); } catch { /* storage unavailable */ }
  }, [prefKey]);

  const value = useMemo(() => ({
    choices, active: choices.find((c) => c.id === activeId) || null, choose,
    byId: (id) => choices.find((c) => c.id === id) || null,
  }), [choices, activeId, choose]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useActiveWorkspace() {
  const v = useContext(Ctx);
  if (!v) throw new Error("useActiveWorkspace must be used inside <ActiveWorkspaceProvider>");
  return v;
}

/** Can this workspace role create and change documents? */
export const canEdit = (role) => role === "WORKSPACE_ADMIN" || role === "EDITOR";
