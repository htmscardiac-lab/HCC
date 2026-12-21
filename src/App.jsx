import React, { useState, useEffect, useCallback, useRef } from "react";
import { STYLE } from "./lib/theme.js";
import { MNGHA_LOGO, HTMS_LOGO } from "./lib/logos.js";
import { Ic, D, uid, Modal, SL, DevCredit } from "./lib/utils.jsx";
import { supabase, friendlyError, passwordProblem } from "./lib/supabase.js";
import { useSynced } from "./lib/useSynced.js";
import { writesSettled, syncState } from "./lib/syncState.js";
import * as api from "./lib/api.js";
import Launcher from "./components/Launcher.jsx";
import ChecklistBuilder from "./components/ChecklistBuilder.jsx";
import ListsManager from "./components/ListsManager.jsx";
import { FaultyPartsAdmin } from "./components/DefectiveReview.jsx";
import { SignupModal, RequestsPanel } from "./components/SignupRequest.jsx";
import { UnlockScreen, VaultModal } from "./components/Vault.jsx";
import * as V from "./lib/vault.js";
import HCC from "./modules/HCC.jsx";
import PPM from "./modules/PPM.jsx";
import CM  from "./modules/CM.jsx";
import ACC from "./modules/ACC.jsx";

const VERSION = "2.0.0";

const MODULE_META = {
  HCC: { name: "Home Care Control",       color: "#1a6b3c", icon: D.home },
  PPM: { name: "Preventive Maintenance",  color: "#1a4f8a", icon: D.cog },
  CM:  { name: "Corrective Maintenance",  color: "#d35400", icon: D.wrench },
  ACC: { name: "Acceptance",              color: "#6b3fa0", icon: D.check },
};

// Global fix: restore input focus when Electron loses it
if (typeof window !== "undefined") {
  window.addEventListener("mousedown", (e) => {
    const el = e.target;
    if (el && (el.tagName === "INPUT" || el.tagName === "SELECT" || el.tagName === "TEXTAREA")) {
      setTimeout(() => { try { el.focus(); } catch (err) {} }, 10);
    }
  }, true);
}

export default function App() {
  const [session, setSession] = useState(null);
  const [booting, setBooting] = useState(true);
  // False until the first load after sign-in has arrived — until then the
  // screens say "Loading…" instead of showing empty lists and zero counts.
  const [loaded, setLoaded] = useState(false);
  // Open acceptance procedures, for the home-screen card (Acceptance loads its own data)
  const [accOpen, setAccOpen] = useState(null);
  // Finished records (HCC archive, PPM/CM history) are loaded only once one
  // of those pages is opened. Until then only their counts are known.
  const [archive, setArchive] = useState({ loaded: false, loading: false, counts: { HCC: 0, PPM: 0, CM: 0 } });
  const archiveWanted = useRef(false);
  const lastVersion = useRef(null);
  const [error,   setError]   = useState("");

  const onError = useCallback((err) => {
    console.error(err);
    // A failed save keeps the entry on screen (we do NOT resync it away, so the
    // user never loses typed work) and shows a clear, persistent banner telling
    // them it has not been saved yet.
    setError(friendlyError(err) + " — your entry is not saved yet. Check the connection and try again.");
  }, []);

  // Shared data — the setters keep the same signature the screens already use,
  // but every change is diffed and pushed to Supabase instead of localStorage.
  const [users,     setUsersState] = useState([]);
  const [requests,  setRequests]   = useState([]);
  const [records,   setRecords,   resetRecords]   = useSynced([], api.syncRecords,   onError);
  const [templates, setTemplates, resetTemplates] = useSynced([], api.syncTemplates, onError);
  const [dtypes,    setDtypes,    resetDtypes]    = useSynced({ HCC: [], PPM: [], CM: [], ACC: [] }, api.syncDeviceTypes, onError);
  const [models,    setModels,    resetModels]    = useSynced({}, api.syncModels,    onError);
  const [cmActions, setCmActions, resetActions]   = useSynced([], api.syncCmActions, onError);

  const [rawModule, setModule]    = useState(null);
  const [showUsers,   setShowUsers]   = useState(false);
  const [showBuilder, setShowBuilder] = useState(false);
  const [showLists,   setShowLists]   = useState(false);
  const [showFaults,  setShowFaults]  = useState(false);
  const [showVault,   setShowVault]   = useState(false);

  // Patient-data encryption: checking | off | missing | locked | ready
  const [vault, setVault] = useState({ status: "checking", config: null });
  const vaultRef = useRef(vault);
  vaultRef.current = vault;

  const sessionRef = useRef(session);
  sessionRef.current = session;
  const reloadTimer = useRef(null);
  const [kickedOut, setKickedOut] = useState("");

  /** End the session immediately and explain why on the sign-in screen. */
  const forceSignOut = useCallback(async (reason) => {
    try { await api.signOut(); } catch {}
    V.lock();
    lastSig.current = "";
    setKickedOut(reason);
    setSession(null);
    setModule(null);
    resetRecords([]); resetTemplates([]); setUsersState([]); setRequests([]);
    setLoaded(false);
    archiveWanted.current = false; lastVersion.current = null;
    setArchive({ loaded: false, loading: false, counts: { HCC: 0, PPM: 0, CM: 0 } });
  }, [resetRecords, resetTemplates]);

  // Signature of the last payload we applied, so polling can skip the state
  // update (and the re-render) when the server has nothing new.
  const lastSig = useRef("");

  const reload = useCallback(async () => {
    if (!sessionRef.current) return;
    // Never overwrite local edits that are still being saved — wait until the
    // write queue is quiet, then refresh. This stops a realtime event from
    // wiping an entry the user just made.
    if (!writesSettled()) {
      clearTimeout(reloadTimer.current);
      reloadTimer.current = setTimeout(() => reload(), 1200);
      return;
    }
    try {
      // Everything in one round trip: the account check, the encryption check
      // and the data itself, instead of one request after another.
      const checkSalt = vaultRef.current.status === "ready";
      const withArchive = archiveWanted.current;
      const [users, cfg, lists, tpls, recData, reqs] = await Promise.all([
        api.loadUsers(),
        checkSalt ? api.loadVaultConfig() : Promise.resolve(null),
        api.loadLists(), api.loadTemplates(), api.loadRecords({ withArchive }), api.loadRequests(),
      ]);
      const recs = recData.records;

      // An administrator can suspend an account while its owner is still
      // signed in. Every refresh re-checks, so access is withdrawn within
      // seconds rather than waiting for them to sign out on their own.
      const me = users.find(u => u.id === sessionRef.current.id);
      if (me && !me.isActive) { forceSignOut("Your access has been suspended by an administrator."); return; }
      if (!me) { forceSignOut("Your account is no longer available. Contact an administrator."); return; }

      // Passphrase changed on another device? Ask for the new one before
      // loading, otherwise patient details would show as unreadable.
      if (checkSalt) {
        if (cfg && !cfg.missing && cfg.salt !== V.currentSalt()) {
          V.lock();
          setVault({ status: "locked", config: cfg });
          return;
        }
      }

      // Nothing new? Leave the screen completely untouched.
      // archiveCounts is null when everything was loaded (also the fallback)
      const archiveState = withArchive || !recData.archiveCounts
        ? { loaded: true, loading: false, counts: null }
        : { loaded: false, loading: false, counts: recData.archiveCounts };
      const sig = JSON.stringify([users, lists, tpls, recs, reqs, archiveState]);
      if (sig === lastSig.current) { setError(""); setLoaded(true); return; }
      lastSig.current = sig;

      setUsersState(users);
      resetDtypes(lists.dtypes);
      resetModels(lists.models);
      resetActions(lists.cmActions);
      resetTemplates(tpls);
      resetRecords(recs);
      setRequests(reqs);
      setArchive(archiveState);
      setError("");
      setLoaded(true);
    } catch (err) { onError(err); }
  }, [onError, forceSignOut, resetDtypes, resetModels, resetActions, resetTemplates, resetRecords]);

  /** Opened the HCC archive or PPM/CM history: load finished records too. */
  const requestArchive = useCallback(() => {
    if (archiveWanted.current) return;
    archiveWanted.current = true;
    setArchive(a => ({ ...a, loading: true }));
    reload();
  }, [reload]);

  // Restore an existing sign-in on start-up
  useEffect(() => {
    (async () => {
      try {
        const s = await api.restoreSession();
        if (s) setSession(s);
      } catch (err) { console.error(err); }
      setBooting(false);
    })();
  }, []);

  /** After sign-in: is patient data encrypted, and does this tab hold the key? */
  const checkVault = useCallback(async () => {
    try {
      const cfg = await api.loadVaultConfig();
      if (!cfg) { V.setRequired(false); setVault({ status: "off", config: null }); return; }
      if (cfg.missing) { V.setRequired(false); setVault({ status: "missing", config: null }); return; }
      V.setRequired(true);
      setVault({ status: (await V.restore(cfg)) ? "ready" : "locked", config: cfg });
    } catch (err) {
      // Never assume "off" on an error — that would save patient details as
      // plain text. Keep waiting and try again.
      console.error(err);
      setTimeout(() => { if (sessionRef.current) checkVault(); }, 3000);
    }
  }, []);

  useEffect(() => {
    if (!session) { setVault({ status: "checking", config: null }); return; }
    checkVault();
  }, [session, checkVault]);

  const dataReady = ["off", "missing", "ready"].includes(vault.status);

  /**
   * Load once signed in, then keep the screen fresh three ways, so new work
   * from another workstation shows up without anybody pressing refresh:
   *
   *  1. Realtime push — instant, but rides a WebSocket that some hospital
   *     networks block.
   *  2. Polling every 20s — the safety net when the socket is unavailable.
   *     Paused while the tab is hidden so it costs nothing in the background.
   *  3. On regaining focus — an immediate catch-up when you come back to the
   *     tab or wake the laptop.
   */
  useEffect(() => {
    if (!session || !dataReady) return;
    let stop = () => {};
    let poll = null;

    // Cheap check first: download everything only when something changed.
    // Without schema_hcc_v7.sql the check is unavailable (null) and it falls
    // back to a full reload, as before.
    const tick = async () => {
      if (document.hidden) return;
      const v = await api.loadDataVersion();
      if (v === null || v !== lastVersion.current) {
        lastVersion.current = v;
        reload();
      }
    };
    const onVisible = () => { tick(); };

    (async () => {
      lastVersion.current = await api.loadDataVersion();
      await reload();
      stop = api.subscribeAll(reload);
      poll = setInterval(tick, 20000);
      document.addEventListener("visibilitychange", onVisible);
      window.addEventListener("focus", onVisible);
      window.addEventListener("online", onVisible);
    })();

    return () => {
      stop();
      clearInterval(poll);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
      window.removeEventListener("online", onVisible);
    };
  }, [session, dataReady, reload]);

  const logout = async () => {
    try { await api.signOut(); } catch {}
    V.lock();
    lastSig.current = "";
    setSession(null); setModule(null);
    resetRecords([]); resetTemplates([]); setUsersState([]); setRequests([]);
    setLoaded(false);
    archiveWanted.current = false; lastVersion.current = null;
    setArchive({ loaded: false, loading: false, counts: { HCC: 0, PPM: 0, CM: 0 } });
  };

  // ── Render ───────────────────────────────────────────────────────────
  // Home-screen count of open acceptance procedures
  useEffect(() => {
    if (!session || rawModule) return;
    let alive = true;
    supabase.from("acc_procedures").select("id", { count: "exact", head: true }).eq("status", "open")
      .then(({ count, error }) => { if (alive) setAccOpen(error ? 0 : (count ?? 0)); });
    return () => { alive = false; };
  }, [session, rawModule]);

  if (booting) return <><style>{STYLE}</style></>;

  if (!session) {
    return <><style>{STYLE}</style>
      <Login notice={kickedOut}
             onLogin={(s) => { setKickedOut(""); setSession(s); }} />
    </>;
  }

  if (vault.status === "checking") {
    return <><style>{STYLE}</style>
      <div style={{ minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", color: "var(--text3)", fontSize: 13, fontWeight: 600 }}>
        Connecting…
      </div>
    </>;
  }
  if (vault.status === "locked") {
    return <><style>{STYLE}</style>
      <UnlockScreen config={vault.config} session={session} onLogout={logout}
                    onUnlocked={() => { lastSig.current = ""; setVault(v => ({ ...v, status: "ready" })); }} />
    </>;
  }

  // Corrective Maintenance is admin-only — never render it for anyone else,
  // even if the module was somehow selected.
  const module = (rawModule === "CM" && session.role !== "admin") ? null : rawModule;
  const pendingCount = requests.filter(r => r.status === "pending").length;

  // The admin tools are the same wherever they are opened from, so they are
  // built once here and rendered on the home screen as well as inside a module.
  const adminModals = (
    <>
      {showUsers && (
        <UsersModal users={users} session={session} reload={reload} onError={onError}
                    requests={requests} onClose={() => setShowUsers(false)} />
      )}
      {showBuilder && (
        <ChecklistBuilder templates={templates} setTemplates={setTemplates}
                          deviceTypes={dtypes} models={models}
                          session={session} onClose={() => setShowBuilder(false)} />
      )}
      {showVault && (
        <VaultModal status={vault.status}
                    onDone={() => { lastSig.current = ""; setVault(v => ({ ...v, status: "ready" })); checkVault(); reload(); }}
                    onClose={() => setShowVault(false)} />
      )}
      {showLists && (
        <ListsManager deviceTypes={dtypes} setDeviceTypes={setDtypes}
                      models={models} setModels={setModels}
                      cmActions={cmActions} setCmActions={setCmActions}
                      onClose={() => setShowLists(false)} />
      )}
      {showFaults && (
        <FaultyPartsAdmin deviceTypes={dtypes.HCC || []} onClose={() => setShowFaults(false)} />
      )}
    </>
  );

  if (!module) {
    const count = (m) => records.filter(r => r.module === m).length + (archive.loaded ? 0 : (archive.counts?.[m] || 0));
    const stats = loaded ? { HCC: count("HCC"), PPM: count("PPM"), CM: count("CM"), ACC: accOpen } : { HCC: null, PPM: null, CM: null, ACC: null };
    return (
      <>
        <style>{STYLE}</style>
        {error && <ErrorBar message={error} onClose={() => setError("")} />}
        <SaveStatus />
        <Launcher session={session} onPick={setModule} onLogout={logout} stats={stats}
                  onUsers={() => setShowUsers(true)}
                  onBuilder={() => setShowBuilder(true)}
                  onLists={() => setShowLists(true)}
                  onFaults={() => setShowFaults(true)}
                  onVault={() => setShowVault(true)}
                  vaultOff={session.role === "admin" && vault.status !== "ready"}
                  pendingCount={pendingCount} />
        {adminModals}
      </>
    );
  }

  const meta = MODULE_META[module];

  return (
    <>
      <style>{STYLE}</style>
      {error && <ErrorBar message={error} onClose={() => setError("")} />}
      <SaveStatus />
      <div style={{ minHeight: "100vh", display: "flex", flexDirection: "column" }}>
        <AppHeader
          session={session}
          module={module}
          meta={meta}
          onBack={() => setModule(null)}
          onLogout={logout}
          onUsers={() => setShowUsers(true)}
          onBuilder={() => setShowBuilder(true)}
          onLists={() => setShowLists(true)}
                  onFaults={() => setShowFaults(true)}
          onVault={() => setShowVault(true)}
          vaultOn={vault.status === "ready"}
          pendingCount={pendingCount}
        />

        <main style={{ flex: 1, padding: "20px 24px 40px", maxWidth: 1400, margin: "0 auto", width: "100%" }}>
          {!loaded && <LoadingBar />}
          {module === "HCC" && (
            <HCC records={records} setRecords={setRecords} session={session}
                 deviceTypes={dtypes.HCC} templates={templates} users={users} cmActions={cmActions}
                 archive={{ ...archive, request: requestArchive }} />
          )}
          {module === "PPM" && (
            <PPM records={records} setRecords={setRecords} session={session}
                 deviceTypes={dtypes.PPM} models={models} templates={templates}
                 archive={{ ...archive, request: requestArchive }} />
          )}
          {module === "ACC" && (
            <ACC session={session} deviceTypes={dtypes.ACC || []} setDeviceTypes={setDtypes} />
          )}
          {module === "CM" && (
            session.role === "admin" ? (
              <CM records={records} setRecords={setRecords} session={session}
                  deviceTypes={dtypes.CM} models={models} cmActions={cmActions}
                  archive={{ ...archive, request: requestArchive }} />
            ) : (
              <div className="alert alert-warn" style={{ marginTop: 8 }}>
                <Ic d={D.shield} size={14} />
                Corrective Maintenance is restricted to administrators.
              </div>
            )
          )}
        </main>

        <footer style={{ padding: "14px 24px", textAlign: "center", fontSize: 11, color: "var(--text3)", borderTop: "1px solid var(--border)" }}>
          Cardiac Lab Platform · v{VERSION} · MNGHA
          <DevCredit />
        </footer>
      </div>

      {adminModals}
    </>
  );
}

/**
 * Small pill, bottom-right, that makes saving visible: "Saving…" while a write
 * is in flight, then "Saved" briefly once it lands. Driven by the shared
 * syncState so it reflects the real write queue, not a guess.
 */
function SaveStatus() {
  const [st, setSt] = useState("idle"); // idle | saving | saved
  useEffect(() => {
    let prev = 0, hide = null;
    const t = setInterval(() => {
      const p = syncState.pending;
      if (p > 0) { setSt("saving"); clearTimeout(hide); }
      else if (prev > 0) { setSt("saved"); hide = setTimeout(() => setSt("idle"), 2200); }
      prev = p;
    }, 250);
    return () => { clearInterval(t); clearTimeout(hide); };
  }, []);

  if (st === "idle") return null;
  const saving = st === "saving";
  return (
    <div style={{
      position: "fixed", bottom: 16, right: 16, zIndex: 8000,
      display: "flex", alignItems: "center", gap: 8, padding: "8px 14px",
      borderRadius: 20, fontSize: 12.5, fontWeight: 700,
      background: saving ? "var(--gold-lt)" : "var(--green-lt)",
      color: saving ? "var(--gold)" : "var(--green)",
      border: "1px solid " + (saving ? "var(--gold-mid)" : "var(--green-mid)"),
      boxShadow: "var(--shadow)",
    }}>
      <span style={{
        width: 8, height: 8, borderRadius: "50%",
        background: saving ? "var(--gold)" : "var(--green)",
        animation: saving ? "pulse 1s infinite" : "none",
      }} />
      {saving ? "Saving…" : "Saved"}
    </div>
  );
}

/** Thin red strip shown only when the server rejects something. */
function ErrorBar({ message, onClose }) {
  return (
    <div style={{
      position: "fixed", top: 0, left: 0, right: 0, zIndex: 9000,
      background: "#b3261e", color: "#fff", padding: "9px 16px",
      display: "flex", alignItems: "center", gap: 10, fontSize: 12.5, fontWeight: 600
    }}>
      <Ic d={D.warn} size={14} stroke="#fff" />
      <span style={{ flex: 1 }}>{message}</span>
      <button onClick={onClose} style={{ background: "rgba(255,255,255,.15)", border: "none", color: "#fff", borderRadius: 5, padding: "3px 8px", cursor: "pointer" }}>
        <Ic d={D.close} size={12} stroke="#fff" />
      </button>
    </div>
  );
}

// Users list order: active before suspended, admins before users, then
// oldest account first.
const sortUsers = (list) => [...list].sort((a, b) =>
  (a.isActive === false) - (b.isActive === false) ||
  (a.role !== "admin") - (b.role !== "admin") ||
  String(a.createdAt || "\uffff").localeCompare(String(b.createdAt || "\uffff"))
);

/** Shown until the first load arrives, so empty lists are not mistaken for lost data. */
function LoadingBar() {
  return (
    <div className="loading-bar">
      <span className="loading-dot" /> Loading records…
    </div>
  );
}

// ── Header ─────────────────────────────────────────────────────────────
function AppHeader({ session, module, meta, onBack, onLogout, onUsers, onBuilder, onLists, onFaults, onVault, vaultOn, pendingCount }) {
  return (
    <header className="app-header" style={{
      background: "var(--green3)", borderBottom: "3px solid var(--gold)",
      padding: "0 20px", height: 64, display: "flex", alignItems: "center",
      justifyContent: "space-between", flexShrink: 0, boxShadow: "0 2px 12px rgba(0,0,0,.18)"
    }}>
      <div style={{ display: "flex", alignItems: "center", gap: 12, minWidth: 0 }}>
        <button onClick={onBack} title="Back to modules" style={{
          background: "rgba(255,255,255,.1)", border: "1px solid rgba(255,255,255,.2)",
          borderRadius: 6, padding: "7px 10px", color: "#fff", flexShrink: 0
        }}>
          <Ic d={D.grid} size={15} stroke="#fff" />
        </button>

        <img src={MNGHA_LOGO} alt="MNGHA" style={{ width: 42, height: 42, borderRadius: "50%", objectFit: "cover", border: "2px solid var(--gold)", background: "#fff", flexShrink: 0 }} />
        <img className="header-logo2" src={HTMS_LOGO} alt="HTMS" style={{ width: 40, height: 40, borderRadius: 7, objectFit: "cover", border: "1px solid rgba(255,255,255,.2)", flexShrink: 0 }} />

        <div className="header-logo2" style={{ width: 1, height: 34, background: "rgba(255,255,255,.2)", margin: "0 4px", flexShrink: 0 }} />

        <div style={{ display: "flex", alignItems: "center", gap: 9, minWidth: 0 }}>
          <div style={{
            width: 30, height: 30, borderRadius: 7, background: meta.color,
            display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0
          }}>
            <Ic d={meta.icon} size={16} stroke="#fff" />
          </div>
          <div style={{ minWidth: 0 }}>
            <div style={{ color: "#fff", fontWeight: 700, fontSize: 14, whiteSpace: "nowrap" }}>
              {module} — {meta.name}
            </div>
            <div className="header-sub" style={{ color: "rgba(255,255,255,.45)", fontSize: 11 }}>
              HTMS Platform <span style={{ fontFamily: "var(--mono)", opacity: .7 }}>v{VERSION}</span>
            </div>
          </div>
        </div>
      </div>

      <div className="header-actions" style={{ display: "flex", alignItems: "center", gap: 10 }}>
        {session.role === "admin" && (
          <>
            <button onClick={onBuilder} title="Checklist Builder" style={hBtn}>
              <Ic d={D.list} size={14} stroke="#fff" />
              <span style={{ fontSize: 12 }}>Checklists</span>
            </button>
            <button onClick={onLists} title="Manage dropdown lists" style={hBtn}>
              <Ic d={D.chip} size={14} stroke="#fff" />
              <span style={{ fontSize: 12 }}>Lists</span>
            </button>
            <button onClick={onFaults} title="Issues the HCC defective-device report can list" style={hBtn}>
              <Ic d={D.wrench} size={14} stroke="#fff" />
              <span style={{ fontSize: 12 }}>Report Issues</span>
            </button>
            <button onClick={onVault} title={vaultOn ? "Patient data encrypted" : "Patient data NOT encrypted"} style={hBtn}>
              <Ic d={D.key} size={14} stroke={vaultOn ? "#fff" : "var(--gold-mid)"} />
              <span style={{ fontSize: 12 }}>Encryption</span>
            </button>
            <button onClick={onUsers} title="User Management" style={{ ...hBtn, position: "relative" }}>
              <Ic d={D.users} size={14} stroke="#fff" />
              <span style={{ fontSize: 12 }}>Users</span>
              {pendingCount > 0 && (
                <span style={{
                  position: "absolute", top: -6, right: -6, minWidth: 18, height: 18,
                  borderRadius: 10, background: "var(--gold)", color: "#fff",
                  fontSize: 10.5, fontWeight: 800, display: "flex", alignItems: "center",
                  justifyContent: "center", padding: "0 5px", border: "2px solid var(--green3)"
                }}>{pendingCount}</span>
              )}
            </button>
          </>
        )}

        <div style={{ textAlign: "right" }}>
          <div style={{ color: "#fff", fontSize: 13, fontWeight: 600, whiteSpace: "nowrap" }}>{session.name}</div>
          <div style={{ color: "rgba(255,255,255,.45)", fontSize: 11 }}>@{session.username}</div>
        </div>
        <span className={"badge " + (session.role === "admin" ? "badge-gold" : "badge-green")} style={{ fontSize: 10 }}>
          {session.role.toUpperCase()}
        </span>
        <button onClick={onLogout} style={hBtn}>
          <Ic d={D.logout} size={13} stroke="#fff" /> <span style={{ fontSize: 12 }}>Sign Out</span>
        </button>
      </div>
    </header>
  );
}

const hBtn = {
  background: "rgba(255,255,255,.1)", color: "#fff", border: "1px solid rgba(255,255,255,.2)",
  borderRadius: 6, padding: "6px 11px", fontFamily: "var(--sans)", fontWeight: 600,
  cursor: "pointer", display: "flex", alignItems: "center", gap: 5
};

// ── Login ──────────────────────────────────────────────────────────────
function Login({ onLogin, notice = "" }) {
  const [u, setU] = useState("");
  const [p, setP] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [signup, setSignup] = useState(false);
  const [forgot, setForgot] = useState(false);

  const go = async () => {
    if (busy) return;
    setErr("");
    if (!u.trim() || !p) { setErr("Invalid username or password."); return; }
    setBusy(true);
    try { onLogin(await api.signIn(u, p)); }
    catch (e) { setErr(friendlyError(e)); }
    finally { setBusy(false); }
  };

  return (
    <div style={{ minHeight: "100vh", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 18, padding: 20, background: "var(--bg)" }}>
      <div style={{
        background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 14,
        padding: 34, width: "min(420px,100%)", boxShadow: "var(--shadow2)"
      }}>
        <div style={{ textAlign: "center", marginBottom: 26 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 12, marginBottom: 14 }}>
            <img src={MNGHA_LOGO} alt="MNGHA" style={{ width: 62, height: 62, borderRadius: "50%", objectFit: "cover", border: "3px solid var(--green-mid)" }} />
            <img src={HTMS_LOGO} alt="HTMS" style={{ width: 62, height: 62, borderRadius: 11, objectFit: "cover", border: "2px solid var(--border2)" }} />
          </div>
          <h1 style={{ fontSize: 19, fontWeight: 800, color: "var(--green3)", marginBottom: 4 }}>Cardiac Lab Platform</h1>
          <div style={{ fontSize: 12.5, fontWeight: 700, color: "var(--green)", marginBottom: 3 }}>
            Healthcare Technology Management Services
          </div>
        </div>

        {notice && !err && (
          <div className="alert alert-warn"><Ic d={D.shield} size={13} />{notice}</div>
        )}
        {err && <div className="alert alert-error"><Ic d={D.close} size={13} />{err}</div>}

        <div className="field">
          <label>Username</label>
          <input value={u} onChange={e => setU(e.target.value)} autoFocus
                 onKeyDown={e => e.key === "Enter" && go()} />
        </div>
        <div className="field">
          <label>Password</label>
          <input type="password" value={p} onChange={e => setP(e.target.value)}
                 onKeyDown={e => e.key === "Enter" && go()} />
        </div>
        <button className="btn-primary btn-lg" onClick={go} style={{ width: "100%", justifyContent: "center", marginTop: 6 }}>
          Sign In <Ic d={D.arrow} size={15} stroke="#fff" />
        </button>

        <div style={{ textAlign: "center", marginTop: 14 }}>
          <button onClick={() => setForgot(true)} style={{
            background: "none", border: "none", padding: 0,
            color: "var(--text3)", fontSize: 12, fontWeight: 600,
            textDecoration: "underline", cursor: "pointer"
          }}>
            Forgot your password?
          </button>
        </div>

        <div style={{ textAlign: "center", marginTop: 14, paddingTop: 16, borderTop: "1px solid var(--border)" }}>
          <span style={{ fontSize: 12.5, color: "var(--text3)" }}>Don't have an account? </span>
          <button onClick={() => setSignup(true)} style={{
            background: "none", border: "none", padding: 0,
            color: "var(--green)", fontSize: 12.5, fontWeight: 700,
            textDecoration: "underline", cursor: "pointer"
          }}>
            Request one
          </button>
        </div>
      </div>

      <DevCredit />

      {signup && <SignupModal onClose={() => setSignup(false)} onActivated={onLogin} />}

      {forgot && (
        <Modal title="Forgot Password" onClose={() => setForgot(false)}
          footer={<button className="btn-primary" onClick={() => setForgot(false)}>Got it</button>}>
          <div style={{ textAlign: "center", padding: "6px 4px 2px" }}>
            <div style={{
              width: 52, height: 52, borderRadius: "50%", background: "var(--gold-lt)",
              border: "2px solid var(--gold-mid)", display: "flex", alignItems: "center",
              justifyContent: "center", margin: "0 auto 16px"
            }}>
              <Ic d={D.key} size={24} stroke="var(--gold)" />
            </div>
            <div style={{ fontSize: 15, fontWeight: 800, color: "var(--green3)", marginBottom: 10 }}>
              Ask an HTMS administrator to reset it
            </div>
            <p style={{ fontSize: 13, color: "var(--text2)", lineHeight: 1.65, maxWidth: 380, margin: "0 auto" }}>
              Accounts here sign in with a username, not an email address, so there is no
              reset link to send. An administrator can set a new password for you in
              seconds from <strong>Users → Password</strong>.
              <br /><br />
              Once you are back in, change it to something only you know from the same screen.
            </p>
          </div>
        </Modal>
      )}
    </div>
  );
}

// ── Users ──────────────────────────────────────────────────────────────
function UsersModal({ users, session, requests, reload, onError, onClose }) {
  const [tab, setTab] = useState("users");
  const [add, setAdd] = useState(false);
  const [pw, setPw]   = useState(null);
  const [edit, setEdit] = useState(null);
  const [ef, setEf]   = useState({ name: "", username: "", role: "user" });
  const [f, setF]     = useState({ name: "", username: "", password: "", role: "user" });
  const [np, setNp]   = useState("");
  const [err, setErr] = useState("");
  const pendingReqs = requests.filter(r => r.status === "pending").length;

  const create = async () => {
    setErr("");
    if (!f.name.trim() || !f.username.trim() || !f.password.trim()) { setErr("All fields are required."); return; }
    if (passwordProblem(f.password)) { setErr(passwordProblem(f.password)); return; }
    if (users.some(x => x.username === f.username.trim())) { setErr("That username already exists."); return; }
    try {
      await api.createUser(f);
      await reload();
      setF({ name: "", username: "", password: "", role: "user" });
      setAdd(false);
    } catch (e) { setErr(friendlyError(e)); }
  };

  const run = async (fn) => {
    try { await fn(); await reload(); } catch (e) { onError(e); }
  };

  return (
    <>
      <Modal title="User Management" onClose={onClose} wide
        footer={<button className="btn-ghost" onClick={onClose}>Close</button>}>

        <div className="tab-bar" style={{ marginBottom: 18 }}>
          <button className={"tab-btn" + (tab === "users" ? " active" : "")} onClick={() => setTab("users")}>
            <Ic d={D.users} size={13} /> Users <span className="count-dot">{users.length}</span>
          </button>
          <button className={"tab-btn" + (tab === "requests" ? " active" : "")} onClick={() => setTab("requests")}>
            <Ic d={D.user} size={13} /> Account Requests
            {pendingReqs > 0 && (
              <span className="count-dot" style={{ background: "var(--gold-lt)", color: "var(--gold)", borderColor: "var(--gold-mid)" }}>
                {pendingReqs}
              </span>
            )}
          </button>
        </div>

        {tab === "requests" && (
          <RequestsPanel requests={requests} users={users} session={session}
                         reload={reload} onError={onError} />
        )}

        {tab === "users" && <>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 16 }}>
          <SL>Manage system users, roles and passwords</SL>
          <button className="btn-primary btn-sm" onClick={() => setAdd(true)}>
            <Ic d={D.plus} size={13} stroke="#fff" /> Add User
          </button>
        </div>

        {sortUsers(users).map(x => (
          <div key={x.id} style={{
            background: "var(--surface2)", border: "1px solid var(--border)", borderRadius: 8,
            padding: "12px 14px", marginBottom: 8, display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap"
          }}>
            <div style={{
              width: 34, height: 34, borderRadius: "50%",
              background: x.role === "admin" ? "var(--gold-lt)" : "var(--green-lt)",
              border: "1px solid " + (x.role === "admin" ? "var(--gold-mid)" : "var(--green-mid)"),
              display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0
            }}>
              <Ic d={D.user} size={16} stroke={x.role === "admin" ? "var(--gold)" : "var(--green)"} />
            </div>
            <div style={{ flex: 1, minWidth: 130 }}>
              <div style={{ fontWeight: 700, fontSize: 14 }}>{x.name}</div>
              <div style={{ fontSize: 12, color: "var(--text3)", fontFamily: "var(--mono)" }}>@{x.username}</div>
            </div>
            <span className={"badge " + (x.role === "admin" ? "badge-gold" : "badge-green")}>{x.role}</span>
            {!x.isActive && <span className="badge badge-red">Suspended</span>}
            {x.username === session.username && <span className="badge badge-gray">You</span>}
            <button className="btn-ghost btn-sm"
                    onClick={() => { setEdit(x); setEf({ name: x.name, username: x.username, role: x.role }); setErr(""); }}>
              <Ic d={D.pencil} size={12} /> Edit
            </button>
            {x.username !== session.username && (
              x.isActive ? (
                <button className="btn-ghost btn-sm" title="Block sign-in and sign them out — the account and its history are kept"
                        onClick={() => { if (window.confirm(`Suspend ${x.username}? They will be signed out and cannot sign in again until you restore access. Nothing is deleted.`)) run(() => api.setProfileActive(x.id, false)); }}>
                  <Ic d={D.close} size={12} /> Suspend
                </button>
              ) : (
                <button className="btn-primary btn-sm" title="Allow this account to sign in again"
                        onClick={() => run(() => api.setProfileActive(x.id, true))}>
                  <Ic d={D.check} size={12} stroke="#fff" /> Restore
                </button>
              )
            )}
            <button className="btn-ghost btn-sm" onClick={() => { setPw(x); setNp(""); setErr(""); }}>
              <Ic d={D.key} size={12} /> Password
            </button>
            {x.username !== session.username && (
              <button className="btn-danger btn-sm"
                      onClick={() => { if (window.confirm(`Remove user ${x.username}?`)) run(() => api.deleteProfile(x.id)); }}>
                <Ic d={D.trash} size={12} /> Remove
              </button>
            )}
          </div>
        ))}
        </>}
      </Modal>

      {add && (
        <Modal title="Create New User" onClose={() => setAdd(false)}
          footer={<>
            <button className="btn-ghost" onClick={() => setAdd(false)}>Cancel</button>
            <button className="btn-primary" onClick={create}>Create</button>
          </>}>
          {err && <div className="alert alert-error"><Ic d={D.close} size={13} />{err}</div>}
          <div className="field"><label>Full Name</label>
            <input value={f.name} onChange={e => setF({ ...f, name: e.target.value })} placeholder="Full name" /></div>
          <div className="field"><label>Username</label>
            <input value={f.username} onChange={e => setF({ ...f, username: e.target.value })} placeholder="Username" /></div>
          <div className="field"><label>Password</label>
            <input type="password" value={f.password} onChange={e => setF({ ...f, password: e.target.value })} placeholder="Password" /></div>
          <div className="field"><label>Role</label>
            <select value={f.role} onChange={e => setF({ ...f, role: e.target.value })}>
              <option value="user">User</option>
              <option value="admin">Admin</option>
            </select></div>
        </Modal>
      )}

      {edit && (
        <Modal title={`Edit Account — ${edit.name}`} onClose={() => setEdit(null)}
          footer={<>
            <button className="btn-ghost" onClick={() => setEdit(null)}>Cancel</button>
            <button className="btn-primary" onClick={async () => {
              setErr("");
              if (!ef.name.trim() || !ef.username.trim()) { setErr("Name and username are required."); return; }
              if (!/^[a-zA-Z0-9._-]+$/.test(ef.username.trim())) {
                setErr("Username may contain letters, numbers, dot, dash and underscore only."); return;
              }
              try { await api.updateProfile(edit.id, ef); await reload(); setEdit(null); }
              catch (e) { setErr(friendlyError(e)); }
            }}>Save Changes</button>
          </>}>
          {err && <div className="alert alert-error"><Ic d={D.close} size={13} />{err}</div>}
          <div className="field"><label>Full Name</label>
            <input value={ef.name} onChange={e => setEf({ ...ef, name: e.target.value })} autoFocus /></div>
          <div className="field"><label>Username</label>
            <input value={ef.username} onChange={e => setEf({ ...ef, username: e.target.value })}
                   style={{ fontFamily: "var(--mono)" }} /></div>
          <div className="field"><label>Role</label>
            <select value={ef.role} onChange={e => setEf({ ...ef, role: e.target.value })}
                    disabled={edit.username === session.username}>
              <option value="user">User</option>
              <option value="admin">Admin</option>
            </select>
            {edit.username === session.username && (
              <p style={{ fontSize: 11, color: "var(--text3)", marginTop: 5 }}>
                You cannot change your own role.
              </p>
            )}
          </div>
          <div className="alert" style={{ background: "var(--surface2)", border: "1px solid var(--border)", color: "var(--text2)", fontSize: 12, marginBottom: 0 }}>
            <Ic d={D.shield} size={13} />
            The new username takes effect immediately and the password stays the same.
            Existing records keep showing the name of whoever created them.
          </div>
        </Modal>
      )}

      {pw && (
        <Modal title={(pw.username === session.username ? "Change My Password" : `Reset Password — ${pw.name}`)}
          onClose={() => setPw(null)}
          footer={<>
            <button className="btn-ghost" onClick={() => setPw(null)}>Cancel</button>
            <button className="btn-primary" onClick={async () => {
              setErr("");
              if (passwordProblem(np)) { setErr(passwordProblem(np)); return; }
              try { await api.changePassword(pw, np); setPw(null); setNp(""); }
              catch (e) { setErr(friendlyError(e)); }
            }}>
              {pw.username === session.username ? "Update Password" : "Reset Password"}
            </button>
          </>}>
          {err && <div className="alert alert-error"><Ic d={D.close} size={13} />{err}</div>}

          {pw.username !== session.username && (
            <div className="alert" style={{ background: "var(--surface2)", border: "1px solid var(--border)", color: "var(--text2)", fontSize: 12 }}>
              <Ic d={D.key} size={13} />
              Set a temporary password for <strong style={{ fontFamily: "var(--mono)" }}>@{pw.username}</strong>,
              then tell them to sign in and change it from Users → Password.
            </div>
          )}

          <div className="field" style={{ marginBottom: 0 }}>
            <label>New Password</label>
            <input type="password" value={np} onChange={e => setNp(e.target.value)} autoFocus
                   placeholder="8+ characters, letters and numbers"
                   onKeyDown={e => { if (e.key === "Enter") e.preventDefault(); }} />
          </div>
        </Modal>
      )}
    </>
  );
}
