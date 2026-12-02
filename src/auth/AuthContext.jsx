import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import * as client from "../api/apiClient.js";

/* Who's using the app:
   - "loading":   checking for an existing session (refresh cookie) on start
   - "signedOut": show the sign-in page
   - "signedIn":  me = { user, organizations: [{ …, workspaces: [...] }] }
   - "local":     the user chose to work without an account (today's local-only editor) */
const AuthContext = createContext(null);
const LOCAL_KEY = "kd-local-mode";

const readLocalChoice = () => {
  try { return sessionStorage.getItem(LOCAL_KEY) === "1"; } catch { return false; }
};
const writeLocalChoice = (on) => {
  try { on ? sessionStorage.setItem(LOCAL_KEY, "1") : sessionStorage.removeItem(LOCAL_KEY); } catch { /* storage unavailable */ }
};

export function AuthProvider({ children }) {
  const [status, setStatus] = useState("loading");
  const [me, setMe] = useState(null);
  const [notice, setNotice] = useState(null);       // e.g. "You were signed out"
  const [serverDown, setServerDown] = useState(false);

  const loadMe = useCallback(async () => {
    const data = await client.getMe();
    setMe(data);
    setStatus("signedIn");
    writeLocalChoice(false);
    return data;
  }, []);

  /* On start: an existing session (refresh cookie) signs in silently. */
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const ok = await client.refreshSession();
        if (cancelled) return;
        if (ok) { await loadMe(); return; }
      } catch {
        if (!cancelled) setServerDown(true);   // no server: offer local mode, keep the sign-in form
      }
      if (!cancelled) setStatus(readLocalChoice() ? "local" : "signedOut");
    })();
    return () => { cancelled = true; };
  }, [loadMe]);

  /* The server ended the session (expired, revoked, signed in elsewhere after theft…). */
  useEffect(() => client.onSessionLost((e) => {
    setMe(null);
    setStatus("signedOut");
    setNotice(e?.code === "refresh_reused"
      ? "For your security you were signed out. Please sign in again."
      : "Your session has ended. Please sign in again.");
  }), []);

  const login = useCallback(async (email, password) => {
    await client.login(email, password);
    setNotice(null);
    setServerDown(false);
    return loadMe();
  }, [loadMe]);

  /* Create the account (with its organization and first workspace), then sign straight in. */
  const register = useCallback(async (form) => {
    await client.register(form);
    return login(form.email, form.password);
  }, [login]);

  const logout = useCallback(async () => {
    try { await client.logout(); } catch { /* signed out locally regardless */ }
    setMe(null);
    setNotice(null);
    setStatus("signedOut");
  }, []);

  const continueLocal = useCallback(() => {
    writeLocalChoice(true);
    setNotice(null);
    setStatus("local");
  }, []);

  const showSignIn = useCallback(() => {
    writeLocalChoice(false);
    setStatus("signedOut");
  }, []);

  const value = useMemo(() => ({
    status, me, notice, serverDown, login, register, logout, continueLocal, showSignIn, reload: loadMe,
  }), [status, me, notice, serverDown, login, register, logout, continueLocal, showSignIn, loadMe]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const v = useContext(AuthContext);
  if (!v) throw new Error("useAuth must be used inside <AuthProvider>");
  return v;
}
