import React, { useEffect, useRef, useState } from "react";
import { FileText, Eye, EyeOff, Loader, WifiOff } from "lucide-react";
import { useAuth } from "../auth/AuthContext.jsx";
import { APP_NAME } from "../appInfo.js";

/* Sign in / create account. Errors come back from the API as problem details:
   field errors go under their fields, anything else in the banner. */
export default function AuthPage() {
  const { login, register, continueLocal, notice, serverDown } = useAuth();
  const [mode, setMode] = useState("signin");          // "signin" | "register"
  const [form, setForm] = useState({ firstName: "", lastName: "", email: "", password: "", organizationName: "" });
  const [showPw, setShowPw] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);            // banner text
  const [fieldErrors, setFieldErrors] = useState({});
  const firstField = useRef(null);

  useEffect(() => { firstField.current?.focus(); }, [mode]);

  const set = (k) => (e) => {
    setForm((f) => ({ ...f, [k]: e.target.value }));
    if (fieldErrors[k]) setFieldErrors((fe) => ({ ...fe, [k]: undefined }));
  };

  const switchMode = (m) => {
    setMode(m);
    setError(null);
    setFieldErrors({});
  };

  const submit = async (e) => {
    e.preventDefault();
    setError(null);
    /* Quick checks here; the server checks everything again. */
    const fe = {};
    if (!form.email.trim()) fe.email = "Enter your email address.";
    if (!form.password) fe.password = mode === "signin" ? "Enter your password." : "Choose a password.";
    if (mode === "register") {
      if (!form.firstName.trim()) fe.firstName = "Enter your first name.";
      if (!form.lastName.trim()) fe.lastName = "Enter your last name.";
      if (form.password && form.password.length < 10) fe.password = "Use at least 10 characters.";
    }
    setFieldErrors(fe);
    if (Object.keys(fe).length) return;
    setBusy(true);
    try {
      if (mode === "signin") await login(form.email.trim(), form.password);
      else await register({ ...form, email: form.email.trim(), organizationName: form.organizationName.trim() });
    } catch (err) {
      setFieldErrors(err.fieldErrors || {});
      if (!err.fieldErrors || !Object.keys(err.fieldErrors).length) {
        setError(err.code === "email_taken"
          ? <>An account with this email already exists. <button type="button" className="kd-link" onClick={() => switchMode("signin")}>Sign in instead</button></>
          : err.code === "rate_limited"
            ? `Too many attempts. Try again in ${Math.ceil((err.retryAfter || 60) / 60)} minute${(err.retryAfter || 60) > 60 ? "s" : ""}.`
            : err.message);
      }
    } finally {
      setBusy(false);
    }
  };

  const field = (name, label, props = {}, hint = null) => (
    <div className="kd-field">
      <label htmlFor={`kd-${name}`}>{label}</label>
      <input id={`kd-${name}`} name={name} value={form[name]} onChange={set(name)}
        aria-invalid={!!fieldErrors[name]} aria-describedby={fieldErrors[name] ? `kd-${name}-err` : hint ? `kd-${name}-hint` : undefined}
        {...props} />
      {fieldErrors[name]
        ? <p className="kd-err" id={`kd-${name}-err`}>{fieldErrors[name]}</p>
        : hint && <p className="kd-hint" id={`kd-${name}-hint`}>{hint}</p>}
    </div>
  );

  const signin = mode === "signin";
  return (
    <main className="kd-auth">
      <div className="kd-card">
        <div className="kd-brand">
          <span className="kd-mark"><FileText size={16} strokeWidth={2.2} color="#fff" /></span>
          <b>{APP_NAME}</b>
        </div>
        <h1>{signin ? "Sign in" : "Create your account"}</h1>
        <p className="kd-sub">{signin ? "Welcome back. Pick up where you left off." : "Get an organization and a workspace for your documents."}</p>

        {serverDown && (
          <div className="kd-banner warn" role="status">
            <WifiOff size={15} /> Can't reach the {APP_NAME} server right now. You can still work without an account.
          </div>
        )}
        {notice && !error && <div className="kd-banner" role="status">{notice}</div>}
        {error && <div className="kd-banner bad" role="alert">{error}</div>}

        <form onSubmit={submit} noValidate>
          {!signin && (
            <div className="kd-row">
              {field("firstName", "First name", { ref: firstField, autoComplete: "given-name", maxLength: 100 })}
              {field("lastName", "Last name", { autoComplete: "family-name", maxLength: 100 })}
            </div>
          )}
          {field("email", "Email", { ref: signin ? firstField : undefined, type: "email", autoComplete: signin ? "username" : "email", inputMode: "email", maxLength: 254 })}
          <div className="kd-field">
            <label htmlFor="kd-password">Password</label>
            <div className="kd-pw">
              <input id="kd-password" name="password" type={showPw ? "text" : "password"} value={form.password} onChange={set("password")}
                autoComplete={signin ? "current-password" : "new-password"} maxLength={64}
                aria-invalid={!!fieldErrors.password} aria-describedby={fieldErrors.password ? "kd-password-err" : !signin ? "kd-password-hint" : undefined} />
              <button type="button" className="kd-eye" onClick={() => setShowPw((v) => !v)}
                aria-label={showPw ? "Hide password" : "Show password"} title={showPw ? "Hide password" : "Show password"}>
                {showPw ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
            </div>
            {fieldErrors.password
              ? <p className="kd-err" id="kd-password-err">{fieldErrors.password}</p>
              : !signin && <p className="kd-hint" id="kd-password-hint">10 to 64 characters.</p>}
          </div>
          {!signin && field("organizationName", <>Organization <span className="kd-opt">(optional)</span></>,
            { autoComplete: "organization", maxLength: 120, placeholder: form.firstName ? `${form.firstName}'s organization` : "e.g. Acme Ltd" },
            "A first workspace, “General”, is created inside it.")}

          <button type="submit" className="kd-primary" disabled={busy}>
            {busy ? <><Loader size={15} className="kd-spin" /> {signin ? "Signing in…" : "Creating account…"}</> : signin ? "Sign in" : "Create account"}
          </button>
        </form>

        <p className="kd-switch">
          {signin
            ? <>New here? <button type="button" className="kd-link" onClick={() => switchMode("register")}>Create an account</button></>
            : <>Already have an account? <button type="button" className="kd-link" onClick={() => switchMode("signin")}>Sign in</button></>}
        </p>
      </div>

      <div className="kd-local">
        <button type="button" className="kd-link" onClick={continueLocal}>Continue without an account</button>
        <span>Documents are kept only in this browser.</span>
      </div>
    </main>
  );
}
