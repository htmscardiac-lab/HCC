import React, { useState } from "react";
import { Ic, D, Modal } from "../lib/utils.jsx";
import { friendlyError, passwordProblem, PASSWORD_RULE } from "../lib/supabase.js";
import { MNGHA_LOGO, HTMS_LOGO } from "../lib/logos.js";
import * as api from "../lib/api.js";

/**
 * Self-service password reset by email.
 *
 *  · ForgotPasswordModal — login screen: username → reset link by email
 *  · ResetPasswordScreen — opened from the link: choose a new password
 *  · AddEmailScreen      — after sign-in, for accounts that have no email yet
 */

function Card({ children }) {
  return (
    <div style={{ minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", padding: 20, background: "var(--bg)" }}>
      <div style={{ background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 14, padding: 30,
                    width: "min(420px,100%)", boxShadow: "var(--shadow2)" }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 10, marginBottom: 14 }}>
          <img src={MNGHA_LOGO} alt="MNGHA" style={{ width: 50, height: 50, borderRadius: "50%", objectFit: "cover", border: "3px solid var(--green-mid)" }} />
          <img src={HTMS_LOGO} alt="HTMS" style={{ width: 50, height: 50, borderRadius: 10, objectFit: "cover", border: "2px solid var(--border2)" }} />
        </div>
        {children}
      </div>
    </div>
  );
}

export function ForgotPasswordModal({ onClose }) {
  const [u, setU] = useState("");
  const [err, setErr] = useState("");
  const [state, setState] = useState("");   // "" | "sent" | "noemail"
  const [busy, setBusy] = useState(false);

  const send = async () => {
    if (busy) return;
    setErr(""); setBusy(true);
    try { await api.requestPasswordReset(u); setState("sent"); }
    catch (e) { if (e.message === "NO_EMAIL") setState("noemail"); else setErr(friendlyError(e)); }
    finally { setBusy(false); }
  };

  if (state) {
    const sent = state === "sent";
    return (
      <Modal title="Forgot Password" onClose={onClose}
        footer={<button className="btn-primary" onClick={onClose}>Got it</button>}>
        <div style={{ textAlign: "center", padding: "6px 4px 2px" }}>
          <div style={{ width: 52, height: 52, borderRadius: "50%", margin: "0 auto 14px", display: "flex", alignItems: "center", justifyContent: "center",
                        background: sent ? "var(--green-lt)" : "var(--gold-lt)", border: `2px solid ${sent ? "var(--green-mid)" : "var(--gold-mid)"}` }}>
            <Ic d={sent ? D.check : D.key} size={24} stroke={sent ? "var(--green)" : "var(--gold)"} />
          </div>
          <div style={{ fontSize: 15, fontWeight: 800, color: "var(--green3)", marginBottom: 10 }}>
            {sent ? "Check your email" : "No email on this account"}
          </div>
          <p style={{ fontSize: 13, color: "var(--text2)", lineHeight: 1.65, maxWidth: 380, margin: "0 auto" }}>
            {sent ? <>A link to choose a new password was sent to the email on <strong>@{u.trim().toLowerCase()}</strong>.
                      It works once and expires in 1 hour.<br /><br />
                      Not there? Check the <strong>Spam / Junk</strong> folder.</>
                  : <>This account was created before emails were collected, so there is nowhere to send a link.
                      Ask an HTMS administrator to reset your password. After you sign in, you will be asked to add your email.</>}
          </p>
        </div>
      </Modal>
    );
  }

  return (
    <Modal title="Forgot Password" onClose={onClose}
      footer={<>
        <button className="btn-ghost" onClick={onClose}>Cancel</button>
        <button className="btn-primary" onClick={send} disabled={busy}>{busy ? "Sending…" : "Send reset link"}</button>
      </>}>
      <p style={{ fontSize: 13, color: "var(--text2)", lineHeight: 1.6, marginTop: 0 }}>
        Enter your username. We will email you a link to choose a new password.
      </p>
      {err && <div className="alert alert-error"><Ic d={D.close} size={13} />{err}</div>}
      <div className="field" style={{ marginBottom: 0 }}>
        <label>Username</label>
        <input value={u} onChange={e => setU(e.target.value)} autoFocus autoCapitalize="none"
               onKeyDown={e => e.key === "Enter" && send()} style={{ fontFamily: "var(--mono)" }} />
      </div>
    </Modal>
  );
}

export function ResetPasswordScreen({ onDone }) {
  const [p, setP] = useState("");
  const [c, setC] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  const save = async () => {
    if (busy) return;
    setErr("");
    if (passwordProblem(p)) return setErr(passwordProblem(p));
    if (p !== c) return setErr("The two passwords do not match.");
    setBusy(true);
    try { await api.finishPasswordReset(p); onDone(); }
    catch (e) { setErr(friendlyError(e)); }
    finally { setBusy(false); }
  };

  return (
    <Card>
      <h1 style={{ fontSize: 18, fontWeight: 800, color: "var(--green3)", textAlign: "center", margin: "0 0 4px" }}>Choose a new password</h1>
      <p style={{ fontSize: 12.5, color: "var(--text3)", textAlign: "center", margin: "0 0 18px" }}>{PASSWORD_RULE}</p>
      {err && <div className="alert alert-error"><Ic d={D.close} size={13} />{err}</div>}
      <div className="field">
        <label>New password</label>
        <input type="password" value={p} onChange={e => setP(e.target.value)} autoFocus />
      </div>
      <div className="field">
        <label>Confirm new password</label>
        <input type="password" value={c} onChange={e => setC(e.target.value)} onKeyDown={e => e.key === "Enter" && save()} />
      </div>
      <button className="btn-primary btn-lg" onClick={save} disabled={busy} style={{ width: "100%", justifyContent: "center" }}>
        {busy ? "Saving…" : "Save new password"}
      </button>
    </Card>
  );
}

export function AddEmailScreen({ session, onSaved, onLogout }) {
  const [e, setE] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  const save = async () => {
    if (busy) return;
    setErr(""); setBusy(true);
    try { await api.setMyEmail(e); onSaved(); }
    catch (x) { setErr(friendlyError(x)); }
    finally { setBusy(false); }
  };

  return (
    <Card>
      <h1 style={{ fontSize: 18, fontWeight: 800, color: "var(--green3)", textAlign: "center", margin: "0 0 6px" }}>Add your email</h1>
      <p style={{ fontSize: 13, color: "var(--text2)", textAlign: "center", lineHeight: 1.6, margin: "0 0 18px" }}>
        Hi {session.name?.split(" ")[0] || session.username}. Add your email so you can reset your password yourself if you forget it.
        You will still sign in with your username.
      </p>
      {err && <div className="alert alert-error"><Ic d={D.close} size={13} />{err}</div>}
      <div className="field">
        <label>Email</label>
        <input type="email" inputMode="email" autoCapitalize="none" value={e} autoFocus
               onChange={x => setE(x.target.value)} onKeyDown={x => x.key === "Enter" && save()} />
      </div>
      <button className="btn-primary btn-lg" onClick={save} disabled={busy} style={{ width: "100%", justifyContent: "center" }}>
        {busy ? "Saving…" : "Save and continue"}
      </button>
      <div style={{ textAlign: "center", marginTop: 12 }}>
        <button onClick={onLogout} style={{ background: "none", border: "none", color: "var(--text3)", fontSize: 12, textDecoration: "underline", cursor: "pointer" }}>
          Sign out
        </button>
      </div>
    </Card>
  );
}
