import React, { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { Ic, D, uid, fmt, Modal, Empty, SH, SL, SearchBar, NavCards, LoadingNote } from "../lib/utils.jsx";
import BarcodeInput from "../components/BarcodeScanner.jsx";
import { supabase, friendlyError } from "../lib/supabase.js";
import * as A from "../lib/acceptance.js";
import { exportAcceptance } from "../lib/exportAcceptance.js";
import TestTemplates from "../components/AccTestTemplates.jsx";

/**
 * ACC — Acceptance of new equipment.
 *
 *   Admin opens a procedure (supplier, KN required?, electrical-safety tests
 *   required?, warranty) with one or more models (type, manufacturer, model,
 *   quantity, price, HTM range, test limits).
 *   Engineers enter each delivered device: HTM, KN (when required), serial and
 *   the test readings (when required). A reading outside its limits, or an HTM
 *   outside the model's range, is marked and the admin decides: accept or
 *   reject. A rejected device stays on record and frees its numbers for the
 *   replacement device.
 *   Admin exports the procedure to Excel and closes it (read-only after).
 */
export default function ACC({ session, deviceTypes = [], setDeviceTypes }) {
  const isAdmin = session.role === "admin";
  const [data, setData] = useState(null);
  const [err, setErr] = useState("");
  const [tab, setTab] = useState("open");
  const [openId, setOpenId] = useState(null);
  const [editing, setEditing] = useState(null);     // procedure being created/edited

  const reload = useCallback(async () => {
    try { setData(await A.loadAcceptance(isAdmin)); setErr(""); }
    catch (e) { setErr(friendlyError(e)); }
  }, [isAdmin]);

  // Load, then follow other people's changes (same light check as the rest of the platform)
  const lastV = useRef(null);
  useEffect(() => {
    reload();
    const t = setInterval(async () => {
      const { data: v } = await supabase.rpc("data_version");
      if (lastV.current !== null && v !== lastV.current) reload();
      lastV.current = v;
    }, 20000);
    return () => clearInterval(t);
  }, [reload]);

  if (!data) return err ? <div className="alert alert-error">{err}</div> : <LoadingNote label="Loading acceptance…" />;

  const open = data.procedures.filter(p => p.status === "open");
  const closed = data.procedures.filter(p => p.status === "closed");
  const needReview = (p) => p.devices.filter(d => d.status === "entered" && A.deviceFlags(p, p.models.find(m => m.id === d.modelId) || { tests: [] }, d).length).length;
  const reviewTotal = open.reduce((n, p) => n + needReview(p), 0);
  const current = data.procedures.find(p => p.id === openId);

  const items = [
    ...(isAdmin ? [{ key: "new", label: "New Procedure", icon: D.plus }] : []),
    { key: "open", label: "Open", value: open.length, color: open.length ? "var(--blue)" : "var(--text2)" },
    { key: "closed", label: "Closed", value: closed.length, color: "var(--green)" },
    ...(isAdmin ? [{ key: "tests", label: "Test Templates", icon: D.gauge }] : []),
  ];

  const pick = (k) => {
    if (k === "new") { setEditing({}); return; }
    setTab(k); setOpenId(null);
  };

  return (
    <div>
      <NavCards active={current ? (current.status === "open" ? "open" : "closed") : tab} onPick={pick} items={items} />
      {err && <div className="alert alert-error"><Ic d={D.warn} size={14} />{err}</div>}
      {isAdmin && reviewTotal > 0 && !current && (
        <div className="alert alert-warn"><Ic d={D.warn} size={14} />
          {reviewTotal} device{reviewTotal === 1 ? "" : "s"} need{reviewTotal === 1 ? "s" : ""} your decision — out-of-range readings or HTM numbers. Open the procedure to accept or reject.
        </div>
      )}

      {current ? (
        <ProcedurePage proc={current} session={session} isAdmin={isAdmin} reload={reload}
                       onBack={() => setOpenId(null)} onEdit={() => setEditing(current)} />
      ) : tab === "tests" && isAdmin ? (
        <TestTemplates tests={data.tests} deviceTypes={deviceTypes} setDeviceTypes={setDeviceTypes} reload={reload} />
      ) : (
        <ProcedureList list={tab === "closed" ? closed : open} closed={tab === "closed"} isAdmin={isAdmin}
                       needReview={needReview} onOpen={setOpenId} />
      )}

      {editing && (
        <ProcedureForm proc={editing.id ? editing : null} data={data} deviceTypes={deviceTypes}
                       onClose={() => setEditing(null)}
                       onSaved={async (id) => { setEditing(null); await reload(); setOpenId(id); }} />
      )}
    </div>
  );
}

/** Phone-size screen (Honeywell CT30P ≈ 360 px wide): stack fields, show cards instead of a table. */
function useNarrow(px = 720) {
  const q = `(max-width: ${px}px)`;
  const [n, setN] = useState(() => typeof window !== "undefined" && window.matchMedia(q).matches);
  useEffect(() => {
    const m = window.matchMedia(q);
    const f = () => setN(m.matches);
    m.addEventListener ? m.addEventListener("change", f) : m.addListener(f);
    return () => { m.removeEventListener ? m.removeEventListener("change", f) : m.removeListener(f); };
  }, [q]);
  return n;
}

// ── list ────────────────────────────────────────────────────────────────
const accepted = (p, modelId) => p.devices.filter(d => d.status !== "rejected" && (!modelId || d.modelId === modelId)).length;
const expected = (p) => p.models.reduce((n, m) => n + (Number(m.quantity) || 0), 0);

function Progress({ done, total }) {
  const pct = total ? Math.min(100, Math.round(done / total * 100)) : 0;
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 150 }}>
      <div style={{ flex: 1, height: 7, background: "var(--bg2, #eef2ef)", borderRadius: 4, overflow: "hidden" }}>
        <div style={{ width: pct + "%", height: "100%", background: done >= total && total ? "var(--green)" : "var(--blue)" }} />
      </div>
      <span style={{ fontSize: 12, fontWeight: 700, fontFamily: "var(--mono)", color: "var(--text2)" }}>{done}/{total}</span>
    </div>
  );
}

function ProcedureList({ list, closed, isAdmin, needReview, onOpen }) {
  const [q, setQ] = useState("");
  const s = q.trim().toLowerCase();
  const shown = list.filter(p => !s || [p.refNo, p.supplier, ...p.models.flatMap(m => [m.model, m.manufacturer, m.deviceType]),
    ...p.devices.flatMap(d => [d.htm, d.serial, d.kn])].some(v => String(v || "").toLowerCase().includes(s)));
  return (
    <div>
      <SH title={closed ? "Closed Procedures" : "Open Acceptance Procedures"}
          sub={closed ? "Finished acceptance procedures — read only" : "Open a procedure to enter the delivered devices"} />
      <div style={{ marginBottom: 14 }}>
        <SearchBar value={q} onChange={setQ} placeholder="Search by reference, supplier, model, HTM or serial…" />
      </div>
      {shown.length === 0 && <Empty label={closed ? "No closed procedures" : "No open procedures"}
                                    sub={!closed && isAdmin ? "Start one with New Procedure." : ""} />}
      {shown.map(p => {
        const r = needReview(p), done = accepted(p), total = expected(p);
        return (
          <div key={p.id} className="card" style={{ cursor: "pointer" }} onClick={() => onOpen(p.id)}>
            <div className="cardhead" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
              <div style={{ display: "flex", gap: 9, alignItems: "center", flexWrap: "wrap" }}>
                <span style={{ fontFamily: "var(--mono)", fontWeight: 700, color: "var(--purple, #6b3fa0)", fontSize: 14 }}>{p.refNo}</span>
                <span style={{ fontWeight: 700, fontSize: 14 }}>{p.supplier}</span>
                {p.knRequired && <span className="badge badge-blue">KN</span>}
                {p.esaRequired && <span className="badge badge-gold">Electrical safety</span>}
                {isAdmin && r > 0 && <span className="badge badge-red">{r} to review</span>}
                {closed && <span className="badge badge-green">Closed {fmt(p.closedAt)}</span>}
              </div>
              <Progress done={done} total={total} />
            </div>
            <div style={{ padding: "10px 16px 14px", display: "flex", gap: 8, flexWrap: "wrap" }}>
              {p.models.map(m => (
                <span key={m.id} className="badge badge-gray" style={{ fontSize: 12 }}>
                  {m.deviceType} · {m.manufacturer} {m.model} — {accepted(p, m.id)}/{m.quantity}
                </span>
              ))}
              <span style={{ fontSize: 12, color: "var(--text3)", marginLeft: "auto" }}>Opened by {p.createdBy} · {fmt(p.createdAt)}</span>
            </div>
          </div>
        );
      })}
    </div>
  );
}

// ── procedure page ──────────────────────────────────────────────────────
function ProcedurePage({ proc, session, isAdmin, reload, onBack, onEdit }) {
  const [modelId, setModelId] = useState(proc.models[0]?.id);
  const [err, setErr] = useState("");
  const [deciding, setDeciding] = useState(null);     // { device, action }
  const [editDev, setEditDev] = useState(null);
  const [notes, setNotes] = useState(null);
  const model = proc.models.find(m => m.id === modelId) || proc.models[0];
  const isOpen = proc.status === "open";
  useEffect(() => { if (!proc.models.some(m => m.id === modelId)) setModelId(proc.models[0]?.id); }, [proc.models, modelId]);

  const run = async (fn) => { setErr(""); try { await fn(); await reload(); } catch (e) { setErr(friendlyError(e)); } };
  const devices = proc.devices.filter(d => d.modelId === model?.id);
  const canChange = (d) => isOpen && (isAdmin || (d.createdById === session.id && d.status === "entered"));

  const close = () => {
    const pending = proc.devices.filter(d => d.status === "entered" && A.deviceFlags(proc, proc.models.find(m => m.id === d.modelId), d).length).length;
    const short = expected(proc) - accepted(proc);
    const lines = [
      pending ? `• ${pending} marked device(s) still have no decision.` : "",
      short > 0 ? `• ${short} device(s) fewer than the expected quantity.` : "",
    ].filter(Boolean);
    if (!window.confirm(`Close ${proc.refNo}? It becomes read-only.${lines.length ? "\n\n" + lines.join("\n") : ""}`)) return;
    run(() => A.setProcedureStatus(proc.id, "closed", session.id));
  };

  return (
    <div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, flexWrap: "wrap", marginBottom: 12 }}>
        <div>
          <button className="btn-ghost btn-sm" onClick={onBack} style={{ marginBottom: 8 }}><Ic d={D.arrowL} size={12} /> All procedures</button>
          <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
            <span style={{ fontFamily: "var(--mono)", fontWeight: 800, fontSize: 18, color: "var(--purple, #6b3fa0)" }}>{proc.refNo}</span>
            <span style={{ fontWeight: 800, fontSize: 18 }}>{proc.supplier}</span>
            <span className={"badge " + (isOpen ? "badge-blue" : "badge-green")}>{isOpen ? "Open" : "Closed"}</span>
          </div>
          <div style={{ fontSize: 12.5, color: "var(--text3)", marginTop: 4 }}>
            KN {proc.knRequired ? "required" : "not required"} · Electrical safety tests {proc.esaRequired ? "required" : "not required"}
            {proc.warrantyYears !== null && proc.warrantyYears !== undefined && ` · Warranty ${proc.warrantyYears} yr`}
            {" · "}Opened by {proc.createdBy}, {fmt(proc.createdAt)}
            {!isOpen && ` · Closed by ${proc.closedBy}, ${fmt(proc.closedAt)}`}
          </div>
        </div>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          <button className="btn-ghost btn-sm" onClick={() => setNotes(proc.notes)}><Ic d={D.text} size={12} /> Notes{proc.notes ? " ●" : ""}</button>
          {isAdmin && isOpen && <button className="btn-ghost btn-sm" onClick={onEdit}><Ic d={D.pencil} size={12} /> Edit</button>}
          {isAdmin && <button className="btn-gold btn-sm" onClick={() => exportAcceptance(proc)}><Ic d={D.excel} size={12} stroke="#fff" /> Export to Excel</button>}
          {isAdmin && isOpen && <button className="btn-primary btn-sm" onClick={close}><Ic d={D.check} size={12} stroke="#fff" /> Close procedure</button>}
          {isAdmin && !isOpen && <button className="btn-ghost btn-sm" onClick={() => run(() => A.setProcedureStatus(proc.id, "open"))}>Reopen</button>}
          {isAdmin && (
            <button className="btn-danger btn-sm" onClick={() => {
              if (window.confirm(`Delete ${proc.refNo} with all its ${proc.devices.length} devices? This cannot be undone.`))
                run(async () => { await A.deleteProcedure(proc.id); onBack(); });
            }}><Ic d={D.trash} size={12} /></button>
          )}
        </div>
      </div>

      {err && <div className="alert alert-error"><Ic d={D.warn} size={14} />{err}</div>}

      {/* model tabs */}
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 12 }}>
        {proc.models.map(m => {
          const flagged = proc.devices.filter(d => d.modelId === m.id && d.status === "entered" && A.deviceFlags(proc, m, d).length).length;
          return (
            <button key={m.id} onClick={() => setModelId(m.id)}
                    className={m.id === model?.id ? "btn-primary btn-sm" : "btn-ghost btn-sm"}
                    style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <span>{m.manufacturer} {m.model}</span>
              <span style={{ fontFamily: "var(--mono)", opacity: .85 }}>{accepted(proc, m.id)}/{m.quantity}</span>
              {flagged > 0 && <span className="badge badge-red" style={{ padding: "0 6px" }}>{flagged}</span>}
            </button>
          );
        })}
      </div>

      {model && <ModelInfo proc={proc} model={model} isAdmin={isAdmin} />}
      {model && isOpen && (
        <EntryForm proc={proc} model={model} session={session}
                   onAdded={reload} onError={setErr} />
      )}
      {model && (
        <DeviceTable proc={proc} model={model} devices={devices} isAdmin={isAdmin} canChange={canChange}
                     onEdit={setEditDev} onDecide={(device, action) => setDeciding({ device, action })}
                     onDelete={(d) => { if (window.confirm(`Delete device ${d.htm}?`)) run(() => A.deleteDevice(d.id)); }}
                     onRestore={(d) => run(() => A.updateDevice(d.id, { status: "entered", decisionNote: "", decidedBy: null }))} />
      )}

      {deciding && (
        <DecisionModal {...deciding} onClose={() => setDeciding(null)}
          onSave={(note) => run(async () => {
            await A.updateDevice(deciding.device.id, { status: deciding.action, decisionNote: note, decidedBy: session.id });
            setDeciding(null);
          })} />
      )}
      {editDev && (
        <EditDeviceModal proc={proc} model={proc.models.find(m => m.id === editDev.modelId)} device={editDev}
          onClose={() => setEditDev(null)} onSaved={async () => { setEditDev(null); await reload(); }} />
      )}
      {notes !== null && (
        <Modal title={`Notes — ${proc.refNo}`} onClose={() => setNotes(null)}
          footer={<>
            <button className="btn-ghost" onClick={() => setNotes(null)}>Close</button>
            {isAdmin && <button className="btn-primary" onClick={() => run(async () => { await A.saveProcedureNotes(proc.id, notes); setNotes(null); })}>Save notes</button>}
          </>}>
          {isAdmin
            ? <textarea value={notes} maxLength={4000} dir="auto" onChange={e => setNotes(e.target.value)} style={{ minHeight: 160, width: "100%" }}
                        placeholder="General notes on this procedure…" />
            : <div style={{ whiteSpace: "pre-wrap", fontSize: 13.5 }} dir="auto">{proc.notes || "No notes."}</div>}
        </Modal>
      )}
    </div>
  );
}

function ModelInfo({ proc, model, isAdmin }) {
  const p = A.prices(model);
  const money = (v) => v === null ? "—" : Number(v).toLocaleString("en-US", { maximumFractionDigits: 2 }) + " SAR";
  const w = model.warrantyYears ?? proc.warrantyYears;
  return (
    <div style={{ display: "flex", gap: 18, flexWrap: "wrap", fontSize: 12.5, color: "var(--text2)", background: "var(--surface2, #f6f9f7)",
                  border: "1px solid var(--border)", borderRadius: 8, padding: "9px 14px", marginBottom: 12 }}>
      <span><b>Type</b> {model.deviceType}</span>
      <span><b>Manufacturer</b> {model.manufacturer}</span>
      <span><b>Model</b> {model.model}</span>
      <span><b>Quantity</b> {model.quantity}</span>
      {(model.htmFrom || model.htmTo) && <span><b>HTM range</b> {model.htmFrom || "…"} – {model.htmTo || "…"}</span>}
      {w !== null && w !== undefined && <span><b>Warranty</b> {w} yr</span>}
      {isAdmin && <span><b>Unit price</b> {money(p.unit)}</span>}
      {isAdmin && <span><b>Total</b> {money(p.total)}</span>}
    </div>
  );
}

// ── entry ───────────────────────────────────────────────────────────────
/** Inputs inside one row: Enter (or a scanner's Enter) moves to the next box. */
function useFieldChain(rootRef) {
  return (e, onLast) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    const boxes = [...rootRef.current.querySelectorAll("[data-chain] input")];
    const i = boxes.indexOf(e.target);
    if (i >= 0 && i < boxes.length - 1) boxes[i + 1].focus();
    else onLast?.();
  };
}

function EntryForm({ proc, model, session, onAdded, onError }) {
  const blank = () => ({ htm: "", kn: "", serial: "", results: {}, note: "" });
  const [f, setF] = useState(blank);
  const [msg, setMsg] = useState("");
  const [saving, setSaving] = useState(false);
  const root = useRef(null);
  const chain = useFieldChain(root);
  useEffect(() => { setF(blank()); setMsg(""); }, [model.id]);

  const narrow = useNarrow();
  const tests = proc.esaRequired ? model.tests : [];
  const htmWarn = A.htmOutOfRange(model, f.htm);
  const badTests = tests.filter(t => A.outOfRange(t, f.results[t.id]));
  const full = accepted(proc, model.id) >= model.quantity;

  const add = async () => {
    setMsg(""); onError("");
    if (!f.htm.trim()) return setMsg("Enter the HTM number.");
    if (proc.knRequired && !f.kn.trim()) return setMsg("Enter the KN number.");
    if (!f.serial.trim()) return setMsg("Enter the serial number.");
    const missing = tests.filter(t => String(f.results[t.id] ?? "").trim() === "");
    if (missing.length) return setMsg(`Enter the reading for: ${missing.map(t => t.name).join(", ")}.`);
    const bad = tests.filter(t => Number.isNaN(Number(f.results[t.id])));
    if (bad.length) return setMsg(`Readings must be numbers: ${bad.map(t => t.name).join(", ")}.`);
    setSaving(true);
    try {
      for (const [k, label] of [["htm", "HTM"], ["serial", "serial"], ["kn", "KN"]]) {
        if (await A.numberTaken(k, f[k])) { setMsg(`This ${label} number is already entered in a procedure.`); return; }
      }
      await A.addDevice({ id: uid(), procedureId: proc.id, modelId: model.id, ...f });
      setF(blank());
      await onAdded();
      setTimeout(() => root.current?.querySelector("[data-chain] input")?.focus(), 50);
    } catch (e) { setMsg(friendlyError(e)); }
    finally { setSaving(false); }
  };

  return (
    <div ref={root} className="card" style={{ padding: 14, marginBottom: 12 }}>
      <SL>Add a device — {model.manufacturer} {model.model}</SL>
      {full && <div className="alert alert-success" style={{ marginTop: 8 }}><Ic d={D.check} size={13} />The expected quantity ({model.quantity}) is complete for this model.</div>}
      <div style={{ display: "grid", gap: narrow ? 10 : 8, marginTop: 10, alignItems: "end",
                    gridTemplateColumns: narrow ? "1fr 1fr"
                      : `repeat(${2 + (proc.knRequired ? 1 : 0)}, minmax(170px, 1fr)) ${tests.map(() => "minmax(110px, 1fr)").join(" ")} minmax(150px, 1.4fr) auto` }}>
        <div className="field" data-chain style={{ marginBottom: 0, gridColumn: narrow ? "1 / -1" : undefined }}>
          <label>HTM Number *</label>
          <BarcodeInput value={f.htm} onChange={v => setF(x => ({ ...x, htm: v }))} placeholder="Scan or type" autoFocus
                        onKeyDown={e => chain(e, add)} style={htmWarn ? { borderColor: "var(--orange)" } : undefined} />
        </div>
        {proc.knRequired && (
          <div className="field" data-chain style={{ marginBottom: 0, gridColumn: narrow ? "1 / -1" : undefined }}>
            <label>KN Number *</label>
            <BarcodeInput value={f.kn} onChange={v => setF(x => ({ ...x, kn: v }))} placeholder="Scan or type" onKeyDown={e => chain(e, add)} />
          </div>
        )}
        <div className="field" data-chain style={{ marginBottom: 0, gridColumn: narrow ? "1 / -1" : undefined }}>
          <label>Serial Number *</label>
          <BarcodeInput value={f.serial} onChange={v => setF(x => ({ ...x, serial: v }))} placeholder="Scan or type" onKeyDown={e => chain(e, add)} />
        </div>
        {tests.map(t => {
          const bad = A.outOfRange(t, f.results[t.id]);
          return (
            <div key={t.id} className="field" data-chain style={{ marginBottom: 0 }}>
              <label title={`Limit ${A.limitText(t)}`}>{t.name}{t.unit && <span style={{ textTransform: "none" }}> ({t.unit})</span>} *</label>
              <input value={f.results[t.id] ?? ""} inputMode="decimal" placeholder={A.limitText(t)}
                     onChange={e => setF(x => ({ ...x, results: { ...x.results, [t.id]: e.target.value } }))}
                     onKeyDown={e => chain(e, add)}
                     style={bad ? { borderColor: "var(--red)", color: "var(--red)", fontWeight: 700, background: "var(--red-lt, #fbeceb)" } : undefined} />
            </div>
          );
        })}
        <div className="field" data-chain style={{ marginBottom: 0, gridColumn: narrow ? "1 / -1" : undefined }}>
          <label>Note</label>
          <input value={f.note} maxLength={1000} dir="auto" placeholder="Optional" onChange={e => setF(x => ({ ...x, note: e.target.value }))}
                 onKeyDown={e => chain(e, add)} />
        </div>
        <button className="btn-primary" onClick={add} disabled={saving}
                style={{ height: narrow ? 46 : 38, gridColumn: narrow ? "1 / -1" : undefined, justifyContent: "center", fontSize: narrow ? 15 : undefined }}>
          <Ic d={D.plus} size={13} stroke="#fff" /> {saving ? "Adding…" : "Add"}
        </button>
      </div>
      {htmWarn && (
        <div className="alert alert-warn" style={{ marginTop: 10, marginBottom: 0 }}><Ic d={D.warn} size={13} />
          <span>HTM {f.htm} is outside this model's range ({model.htmFrom || "…"} – {model.htmTo || "…"}). Check it is the right model — you can still add it; it will be marked for the administrator.</span>
        </div>
      )}
      {badTests.length > 0 && (
        <div className="alert alert-error" style={{ marginTop: 10, marginBottom: 0 }}><Ic d={D.warn} size={13} />
          <span>Out of limit: {badTests.map(t => `${t.name} ${f.results[t.id]}${t.unit ? " " + t.unit : ""} (limit ${A.limitText(t)})`).join(" · ")}.{" "}
          <b>Report this to the administrator.</b> You can still add the device; the administrator decides whether it is accepted.</span>
        </div>
      )}
      {msg && <div className="alert alert-error" style={{ marginTop: 10, marginBottom: 0 }}><Ic d={D.close} size={13} />{msg}</div>}
    </div>
  );
}

// ── table ───────────────────────────────────────────────────────────────
function DeviceTable(props) {
  const { proc, model, devices } = props;
  const narrow = useNarrow();
  if (!devices.length) return <Empty label="No devices entered for this model yet" />;
  if (narrow) return <DeviceCards {...props} />;
  return <DeviceGrid {...props} />;
}

/** Status badge + decision text, shared by the table and the phone cards. */
function StatusCell({ d, flags }) {
  return (<>
    {d.status === "rejected" && <span className="badge badge-red">Rejected</span>}
    {d.status === "accepted" && <span className="badge badge-green">Accepted by admin</span>}
    {d.status === "entered" && (flags.length ? <span className="badge badge-orange" title={flags.join("\n")}>Needs decision</span>
                                             : <span className="badge badge-green">OK</span>)}
    {d.decisionNote && <div style={{ fontSize: 11.5, color: "var(--text2)", marginTop: 3 }} dir="auto">{d.decisionNote}</div>}
    {d.decidedBy && <div style={{ fontSize: 11, color: "var(--text3)" }}>{d.decidedBy} · {fmt(d.decidedAt)}</div>}
  </>);
}

function RowActions({ proc, d, flags, isAdmin, canChange, onEdit, onDecide, onDelete, onRestore, wrap }) {
  return (
    <div style={{ display: "flex", gap: 4, justifyContent: "flex-end", flexWrap: wrap ? "wrap" : "nowrap" }}>
      {isAdmin && proc.status === "open" && d.status !== "rejected" && flags.length > 0 && d.status !== "accepted" && (
        <button className="btn-primary btn-sm" onClick={() => onDecide(d, "accepted")}>Accept</button>
      )}
      {isAdmin && proc.status === "open" && d.status !== "rejected" && (
        <button className="btn-danger btn-sm" onClick={() => onDecide(d, "rejected")}>Reject</button>
      )}
      {isAdmin && proc.status === "open" && d.status === "rejected" && (
        <button className="btn-ghost btn-sm" onClick={() => onRestore(d)} title="Undo the rejection">Undo</button>
      )}
      {canChange(d) && d.status !== "rejected" && <button className="btn-ghost btn-sm" onClick={() => onEdit(d)} title="Edit"><Ic d={D.pencil} size={11} /></button>}
      {canChange(d) && <button className="btn-danger btn-sm" onClick={() => onDelete(d)} title="Delete"><Ic d={D.trash} size={11} /></button>}
    </div>
  );
}

function DeviceCards(props) {
  const { proc, model, devices } = props;
  const tests = proc.esaRequired ? model.tests : [];
  return (
    <div>
      {devices.map((d, i) => {
        const flags = A.deviceFlags(proc, model, d);
        const rejected = d.status === "rejected";
        const htmBad = A.htmOutOfRange(model, d.htm);
        return (
          <div key={d.id} className="card" style={{ padding: "10px 12px", marginBottom: 8, opacity: rejected ? .8 : 1,
                background: rejected ? "#f4f4f4" : flags.length && d.status === "entered" ? "#fff6f5" : undefined }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 8 }}>
              <div>
                <span style={{ fontSize: 11, color: "var(--text3)", marginRight: 6 }}>#{i + 1}</span>
                <span style={{ fontFamily: "var(--mono)", fontWeight: 800, fontSize: 15, textDecoration: rejected ? "line-through" : "none",
                               color: htmBad ? "var(--orange)" : undefined }}>HTM {d.htm}{htmBad && " ⚠"}</span>
              </div>
              <div style={{ textAlign: "right" }}><StatusCell d={d} flags={flags} /></div>
            </div>
            <div style={{ fontFamily: "var(--mono)", fontSize: 12.5, color: "var(--text2)", marginTop: 4 }}>
              {proc.knRequired && <>KN {d.kn} · </>}SN {d.serial}
            </div>
            {tests.length > 0 && (
              <div style={{ display: "flex", flexWrap: "wrap", gap: 5, marginTop: 6 }}>
                {tests.map(t => {
                  const v = d.results?.[t.id]; const bad = A.outOfRange(t, v);
                  return (
                    <span key={t.id} style={{ fontSize: 11.5, padding: "2px 7px", borderRadius: 10,
                          background: bad ? "#fbeceb" : "var(--surface2, #f1f5f2)", color: bad ? "var(--red)" : "var(--text2)", fontWeight: bad ? 800 : 500 }}>
                      {t.name}: {v ?? "—"}{t.unit ? " " + t.unit : ""}
                    </span>
                  );
                })}
              </div>
            )}
            {d.note && <div style={{ fontSize: 12.5, marginTop: 5 }} dir="auto">{d.note}</div>}
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6, marginTop: 7 }}>
              <span style={{ fontSize: 11, color: "var(--text3)" }}>{d.createdBy} · {fmt(d.createdAt)}</span>
              <RowActions {...props} d={d} flags={flags} wrap />
            </div>
          </div>
        );
      })}
    </div>
  );
}

function DeviceGrid(props) {
  const { proc, model, devices } = props;
  const tests = proc.esaRequired ? model.tests : [];
  const th = { textAlign: "left", padding: "8px 10px", fontSize: 11.5, color: "var(--text3)", fontWeight: 700, borderBottom: "1px solid var(--border)", whiteSpace: "nowrap" };
  const td = { padding: "8px 10px", fontSize: 13, borderBottom: "1px solid var(--border)", verticalAlign: "top" };
  return (
    <div className="card" style={{ overflowX: "auto", padding: 0 }}>
      <table style={{ width: "100%", borderCollapse: "collapse" }}>
        <thead><tr>
          <th style={th}>#</th><th style={th}>HTM</th>{proc.knRequired && <th style={th}>KN</th>}<th style={th}>Serial</th>
          {tests.map(t => <th key={t.id} style={th} title={`Limit ${A.limitText(t)}`}>{t.name}{t.unit ? ` (${t.unit})` : ""}</th>)}
          <th style={th}>Note</th><th style={th}>Entered</th><th style={th}>Status</th><th style={th}></th>
        </tr></thead>
        <tbody>
          {devices.map((d, i) => {
            const flags = A.deviceFlags(proc, model, d);
            const rejected = d.status === "rejected";
            return (
              <tr key={d.id} style={{ background: rejected ? "#f4f4f4" : flags.length && d.status === "entered" ? "#fff6f5" : undefined, opacity: rejected ? .75 : 1 }}>
                <td style={td}>{i + 1}</td>
                <td style={{ ...td, fontFamily: "var(--mono)", fontWeight: 700, textDecoration: rejected ? "line-through" : "none",
                             color: A.htmOutOfRange(model, d.htm) ? "var(--orange)" : undefined }}
                    title={A.htmOutOfRange(model, d.htm) ? "Outside the model's HTM range" : ""}>
                  {d.htm}{A.htmOutOfRange(model, d.htm) && " ⚠"}
                </td>
                {proc.knRequired && <td style={{ ...td, fontFamily: "var(--mono)" }}>{d.kn}</td>}
                <td style={{ ...td, fontFamily: "var(--mono)" }}>{d.serial}</td>
                {tests.map(t => {
                  const v = d.results?.[t.id];
                  const bad = A.outOfRange(t, v);
                  return <td key={t.id} style={{ ...td, fontFamily: "var(--mono)", color: bad ? "var(--red)" : undefined, fontWeight: bad ? 800 : 400 }}>{v ?? ""}</td>;
                })}
                <td style={{ ...td, maxWidth: 220 }} dir="auto">{d.note}</td>
                <td style={{ ...td, fontSize: 12, color: "var(--text3)", whiteSpace: "nowrap" }}>{d.createdBy}<br />{fmt(d.createdAt)}</td>
                <td style={td}><StatusCell d={d} flags={flags} /></td>
                <td style={{ ...td, whiteSpace: "nowrap" }}><RowActions {...props} d={d} flags={flags} /></td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function DecisionModal({ device, action, onSave, onClose }) {
  const [note, setNote] = useState("");
  const [err, setErr] = useState("");
  const reject = action === "rejected";
  return (
    <Modal title={`${reject ? "Reject" : "Accept"} — HTM ${device.htm}`} onClose={onClose}
      footer={<>
        <button className="btn-ghost" onClick={onClose}>Cancel</button>
        <button className={reject ? "btn-danger" : "btn-primary"} onClick={() => {
          if (reject && !note.trim()) { setErr("Write the reason for rejection."); return; }
          onSave(note);
        }}>{reject ? "Reject device" : "Accept device"}</button>
      </>}>
      <p style={{ fontSize: 13, color: "var(--text2)", marginTop: 0 }}>
        {reject
          ? "The device stays on record as rejected and is not counted. Its HTM, KN and serial numbers become free, so the replacement device can take the same HTM number."
          : "The device is accepted despite the marked reading or HTM number."}
      </p>
      {err && <div className="alert alert-error"><Ic d={D.close} size={13} />{err}</div>}
      <div className="field" style={{ marginBottom: 0 }}>
        <label>{reject ? "Reason for rejection *" : "Note (optional)"}</label>
        <textarea value={note} maxLength={1000} dir="auto" autoFocus onChange={e => { setNote(e.target.value); setErr(""); }} style={{ minHeight: 90 }} />
      </div>
    </Modal>
  );
}

function EditDeviceModal({ proc, model, device, onClose, onSaved }) {
  const [f, setF] = useState({ htm: device.htm, kn: device.kn, serial: device.serial, results: { ...device.results }, note: device.note });
  const [err, setErr] = useState("");
  const tests = proc.esaRequired ? model.tests : [];
  const save = async () => {
    setErr("");
    if (!f.htm.trim() || !f.serial.trim() || (proc.knRequired && !f.kn.trim())) { setErr("HTM, serial" + (proc.knRequired ? " and KN" : "") + " are required."); return; }
    try {
      for (const [k, label] of [["htm", "HTM"], ["serial", "serial"], ["kn", "KN"]]) {
        if (f[k].trim().toUpperCase() !== String(device[k] || "").trim().toUpperCase() && await A.numberTaken(k, f[k], device.id)) {
          setErr(`This ${label} number is already entered in a procedure.`); return;
        }
      }
      await A.updateDevice(device.id, f); await onSaved();
    } catch (e) { setErr(friendlyError(e)); }
  };
  return (
    <Modal title={`Edit device — ${device.htm}`} onClose={onClose}
      footer={<><button className="btn-ghost" onClick={onClose}>Cancel</button><button className="btn-primary" onClick={save}>Save</button></>}>
      {err && <div className="alert alert-error"><Ic d={D.close} size={13} />{err}</div>}
      <div className="grid-2">
        <div className="field"><label>HTM Number *</label><input value={f.htm} maxLength={40} onChange={e => setF(x => ({ ...x, htm: e.target.value }))} /></div>
        {proc.knRequired && <div className="field"><label>KN Number *</label><input value={f.kn} maxLength={40} onChange={e => setF(x => ({ ...x, kn: e.target.value }))} /></div>}
        <div className="field"><label>Serial Number *</label><input value={f.serial} maxLength={80} onChange={e => setF(x => ({ ...x, serial: e.target.value }))} /></div>
        {tests.map(t => (
          <div key={t.id} className="field"><label>{t.name} <span style={{ textTransform: "none" }}>{t.unit ? `(${t.unit}) ` : ""}— limit {A.limitText(t)}</span></label>
            <input value={f.results[t.id] ?? ""} inputMode="decimal" onChange={e => setF(x => ({ ...x, results: { ...x.results, [t.id]: e.target.value } }))}
                   style={A.outOfRange(t, f.results[t.id]) ? { borderColor: "var(--red)", color: "var(--red)" } : undefined} /></div>
        ))}
      </div>
      <div className="field" style={{ marginBottom: 0 }}><label>Note</label>
        <input value={f.note} maxLength={1000} dir="auto" onChange={e => setF(x => ({ ...x, note: e.target.value }))} /></div>
    </Modal>
  );
}

// ── new / edit procedure (admin) ────────────────────────────────────────
const CHECK_STYLE = { display: "flex", gap: 8, alignItems: "center", fontSize: 13.5, fontWeight: 600, textTransform: "none",
  letterSpacing: 0, color: "var(--text)", margin: 0, cursor: "pointer" };
const blankModel = () => ({ id: uid(), deviceType: "", manufacturer: "", model: "", quantity: "", priceBasis: "total",
  unitPrice: "", totalPrice: "", ownWarranty: false, warrantyYears: "", htmFrom: "", htmTo: "", tests: [], _new: true });

function ProcedureForm({ proc, data, deviceTypes, onClose, onSaved }) {
  const [p, setP] = useState(() => proc
    ? { id: proc.id, supplier: proc.supplier, knRequired: proc.knRequired, esaRequired: proc.esaRequired,
        warrantyYears: proc.warrantyYears ?? "", notes: proc.notes }
    : { supplier: "", knRequired: false, esaRequired: false, warrantyYears: "", notes: "" });
  const [models, setModels] = useState(() => proc
    ? proc.models.map(m => ({ ...m, ownWarranty: m.warrantyYears !== null && m.warrantyYears !== undefined,
        warrantyYears: m.warrantyYears ?? "", unitPrice: m.unitPrice ?? "", totalPrice: m.totalPrice ?? "",
        priceBasis: m.priceBasis || "total", tests: m.tests || [] }))
    : [blankModel()]);
  const [removed, setRemoved] = useState([]);
  const [err, setErr] = useState("");
  const [saving, setSaving] = useState(false);
  const types = useMemo(() => [...new Set([...deviceTypes, ...data.tests.map(t => t.deviceType)])].sort(), [deviceTypes, data.tests]);

  const templateFor = (type) => data.tests.filter(t => t.deviceType === type)
    .map(t => ({ id: t.id, name: t.name, unit: t.unit, min: t.min ?? "", max: t.max ?? "" }));
  const setM = (id, patch) => setModels(ms => ms.map(m => {
    if (m.id !== id) return m;
    const next = { ...m, ...patch };
    if ("deviceType" in patch && patch.deviceType !== m.deviceType) next.tests = templateFor(patch.deviceType);
    return next;
  }));
  const devCount = (id) => proc ? proc.devices.filter(d => d.modelId === id).length : 0;

  const save = async () => {
    setErr("");
    if (!p.supplier.trim()) return setErr("Enter the supplier.");
    if (!models.length) return setErr("Add at least one model.");
    for (const [i, m] of models.entries()) {
      const n = `Model ${i + 1}`;
      if (!m.deviceType.trim() || !m.manufacturer.trim() || !m.model.trim()) return setErr(`${n}: device type, manufacturer and model are required.`);
      if (!(Number(m.quantity) >= 1)) return setErr(`${n}: enter the quantity.`);
      if (m.ownWarranty && m.warrantyYears === "") return setErr(`${n}: enter its warranty, or untick “different warranty”.`);
      if (p.esaRequired && !m.tests.length) return setErr(`${n}: no electrical safety tests. Add them here, or build the template for “${m.deviceType}” first.`);
      if (m.tests.some(t => !t.name.trim())) return setErr(`${n}: every test needs a name.`);
    }
    setSaving(true);
    try {
      await A.ensureSupplier(p.supplier, data.suppliers);
      const id = await A.saveProcedure(p, models.map(m => ({
        ...m, warrantyYears: m.ownWarranty ? m.warrantyYears : null,
        unitPrice: m.priceBasis === "unit" ? m.unitPrice : "", totalPrice: m.priceBasis === "total" ? m.totalPrice : "",
        tests: m.tests.map(t => ({ id: t.id || uid(), name: t.name.trim(), unit: (t.unit || "").trim(),
          min: t.min === "" ? null : Number(t.min), max: t.max === "" ? null : Number(t.max) })),
      })), removed);
      await onSaved(id);
    } catch (e) { setErr(friendlyError(e)); }
    finally { setSaving(false); }
  };

  return (
    <Modal wide title={proc ? `Edit ${proc.refNo}` : "New Acceptance Procedure"} onClose={onClose}
      footer={<>
        <button className="btn-ghost" onClick={onClose} disabled={saving}>Cancel</button>
        <button className="btn-primary" onClick={save} disabled={saving}><Ic d={D.check} size={13} stroke="#fff" /> {saving ? "Saving…" : proc ? "Save changes" : "Open procedure"}</button>
      </>}>
      {err && <div className="alert alert-error"><Ic d={D.close} size={13} />{err}</div>}

      <SL>Procedure</SL>
      <div className="grid-2" style={{ marginTop: 10 }}>
        <div className="field">
          <label>Supplier *</label>
          <input list="acc-suppliers" value={p.supplier} maxLength={150} dir="auto" onChange={e => setP(x => ({ ...x, supplier: e.target.value }))}
                 placeholder="Choose or type — a new name is added to the list" />
          <datalist id="acc-suppliers">{data.suppliers.map(s => <option key={s} value={s} />)}</datalist>
        </div>
        <div className="field">
          <label>Warranty (years)</label>
          <input value={p.warrantyYears} inputMode="decimal" maxLength={5} placeholder="Optional — e.g. 2"
                 onChange={e => setP(x => ({ ...x, warrantyYears: e.target.value.replace(/[^\d.]/g, "") }))} />
        </div>
      </div>
      <div style={{ display: "flex", gap: 22, flexWrap: "wrap", margin: "2px 0 14px" }}>
        <label style={CHECK_STYLE}>
          <input type="checkbox" style={{ width: "auto", margin: 0 }} checked={p.knRequired} onChange={e => setP(x => ({ ...x, knRequired: e.target.checked }))} /> KN number required
        </label>
        <label style={CHECK_STYLE}>
          <input type="checkbox" style={{ width: "auto", margin: 0 }} checked={p.esaRequired} onChange={e => setP(x => ({ ...x, esaRequired: e.target.checked }))} /> Electrical safety tests required
        </label>
      </div>
      <div className="field">
        <label>Notes</label>
        <textarea value={p.notes} maxLength={4000} dir="auto" onChange={e => setP(x => ({ ...x, notes: e.target.value }))} style={{ minHeight: 60 }} placeholder="Optional" />
      </div>

      {models.map((m, i) => {
        const pr = A.prices(m);
        const n = devCount(m.id);
        return (
          <div key={m.id} style={{ border: "1px solid var(--border)", borderRadius: 10, padding: "12px 14px", margin: "12px 0" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
              <SL>Model {i + 1}</SL>
              {models.length > 1 && (
                <button className="btn-danger btn-sm" disabled={n > 0} title={n ? `${n} devices are entered for this model` : "Remove this model"}
                        onClick={() => { setModels(ms => ms.filter(x => x.id !== m.id)); if (!m._new) setRemoved(r => [...r, m.id]); }}>
                  <Ic d={D.trash} size={11} /> Remove
                </button>
              )}
            </div>
            <div className="grid-4">
              <div className="field"><label>Device type *</label>
                <input list="acc-types" value={m.deviceType} maxLength={100} onChange={e => setM(m.id, { deviceType: e.target.value })} placeholder="e.g. ECG" />
              </div>
              <div className="field"><label>Manufacturer *</label><input value={m.manufacturer} maxLength={100} onChange={e => setM(m.id, { manufacturer: e.target.value })} /></div>
              <div className="field"><label>Model *</label><input value={m.model} maxLength={100} onChange={e => setM(m.id, { model: e.target.value })} /></div>
              <div className="field"><label>Quantity *</label>
                <input value={m.quantity} inputMode="numeric" maxLength={5} onChange={e => setM(m.id, { quantity: e.target.value.replace(/\D/g, "") })} /></div>
            </div>
            <div className="grid-4">
              <div className="field"><label>Price entered as</label>
                <select value={m.priceBasis} onChange={e => setM(m.id, { priceBasis: e.target.value })}>
                  <option value="total">Total for the quantity</option>
                  <option value="unit">Price per unit</option>
                </select></div>
              <div className="field"><label>{m.priceBasis === "unit" ? "Unit price (SAR)" : "Total price (SAR)"}</label>
                <input value={m.priceBasis === "unit" ? m.unitPrice : m.totalPrice} inputMode="decimal" placeholder="Optional"
                       onChange={e => setM(m.id, { [m.priceBasis === "unit" ? "unitPrice" : "totalPrice"]: e.target.value.replace(/[^\d.]/g, "") })} /></div>
              <div className="field"><label>{m.priceBasis === "unit" ? "Total (calculated)" : "Unit price (calculated)"}</label>
                <input readOnly value={(() => { const v = m.priceBasis === "unit" ? pr.total : pr.unit; return v === null ? "" : Number(v).toLocaleString("en-US", { maximumFractionDigits: 2 }); })()} /></div>
              <div className="field"><label style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <input type="checkbox" checked={m.ownWarranty} onChange={e => setM(m.id, { ownWarranty: e.target.checked })} style={{ width: "auto", margin: 0 }} />
                Different warranty (years)</label>
                <input value={m.warrantyYears} disabled={!m.ownWarranty} inputMode="decimal" placeholder={p.warrantyYears ? `Procedure: ${p.warrantyYears}` : ""}
                       onChange={e => setM(m.id, { warrantyYears: e.target.value.replace(/[^\d.]/g, "") })} /></div>
            </div>
            <div className="grid-2">
              <div className="field"><label>HTM range — from (optional)</label><input value={m.htmFrom} maxLength={40} onChange={e => setM(m.id, { htmFrom: e.target.value })} /></div>
              <div className="field"><label>HTM range — to (optional)</label><input value={m.htmTo} maxLength={40} onChange={e => setM(m.id, { htmTo: e.target.value })} /></div>
            </div>
            {p.esaRequired && <TestLimits model={m} onChange={(tests) => setM(m.id, { tests })} hasTemplate={templateFor(m.deviceType).length > 0}
                                          onReset={() => setM(m.id, { tests: templateFor(m.deviceType) })} />}
          </div>
        );
      })}
      <datalist id="acc-types">{types.map(t => <option key={t} value={t} />)}</datalist>
      <button className="btn-ghost btn-sm" onClick={() => setModels(ms => [...ms, blankModel()])}><Ic d={D.plus} size={12} /> Add another model</button>
    </Modal>
  );
}

/** The limits used for this procedure; copied from the template, editable here only. */
function TestLimits({ model, onChange, hasTemplate, onReset }) {
  const set = (i, k, v) => onChange(model.tests.map((t, j) => j === i ? { ...t, [k]: v } : t));
  return (
    <div style={{ background: "var(--surface2, #f6f9f7)", borderRadius: 8, padding: "10px 12px", marginTop: 4 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <div style={{ fontSize: 12.5, fontWeight: 700, color: "var(--text2)" }}>
          Electrical safety tests {model.deviceType ? `— ${model.deviceType}` : ""}
          <span style={{ fontWeight: 400, color: "var(--text3)" }}> · from the template; changes here apply to this procedure only</span>
        </div>
        {hasTemplate && <button className="btn-ghost btn-sm" onClick={onReset}>Reset to template</button>}
      </div>
      {!model.tests.length && (
        <div style={{ fontSize: 12.5, color: "var(--orange)", margin: "8px 0" }}>
          {model.deviceType ? `No test template for “${model.deviceType}”. Add the tests below, or build the template in Test Templates.` : "Choose the device type to load its tests."}
        </div>
      )}
      {model.tests.map((t, i) => (
        <div key={t.id || i} style={{ display: "grid", gridTemplateColumns: "2fr 1fr 1fr 1fr auto", gap: 6, marginTop: 6 }}>
          <input value={t.name} placeholder="Test" maxLength={120} onChange={e => set(i, "name", e.target.value)} />
          <input value={t.unit} placeholder="Unit" maxLength={20} onChange={e => set(i, "unit", e.target.value)} />
          <input value={t.min ?? ""} placeholder="Min" inputMode="decimal" onChange={e => set(i, "min", e.target.value)} />
          <input value={t.max ?? ""} placeholder="Max" inputMode="decimal" onChange={e => set(i, "max", e.target.value)} />
          <button className="btn-danger btn-sm" onClick={() => onChange(model.tests.filter((_, j) => j !== i))}><Ic d={D.trash} size={11} /></button>
        </div>
      ))}
      <button className="btn-ghost btn-sm" style={{ marginTop: 8 }} onClick={() => onChange([...model.tests, { id: uid(), name: "", unit: "", min: "", max: "" }])}>
        <Ic d={D.plus} size={11} /> Add test
      </button>
    </div>
  );
}
