import React, { useState, useEffect } from "react";
import { Ic, D, uid, ts, fmt, Modal, Empty, SH, SL, SearchBar, NavCards, LoadingNote, ARCHIVE_ALL } from "../lib/utils.jsx";
import BarcodeInput from "../components/BarcodeScanner.jsx";
import ChecklistRunner from "../components/ChecklistRunner.jsx";
import { modelKey } from "../components/ListsManager.jsx";
import { exportPPMRecord, exportPPMList } from "../lib/exportRecords.js";

const isClosed = (r) => r.cmmsStatus === "closed";

/**
 * PPM — Preventive Maintenance
 * Flow: select device type → select model → enter HTM/SN → run checklist → save.
 *
 * A record then sits in "Awaiting CMMS" until the engineer has entered it into
 * the hospital CMMS and marks it logged, which moves it to History.
 *   New PPM  →  Awaiting CMMS  →  History
 */
export default function PPM({ records, setRecords, session, deviceTypes, models, templates, archive = ARCHIVE_ALL }) {
  const [tab, setTab] = useState("new");
  // History is fetched the first time its page is opened
  useEffect(() => { if (tab === "history" && !archive.loaded) archive.request(); }, [tab, archive.loaded]); // eslint-disable-line react-hooks/exhaustive-deps

  const ppmRecords = records.filter(r => r.module === "PPM");
  const awaiting = ppmRecords.filter(r => !isClosed(r));
  const history  = ppmRecords.filter(isClosed);

  return (
    <div>
      <NavCards active={tab} onPick={setTab} items={[
        { key: "new",      label: "New PPM",     icon: D.plus },
        { key: "awaiting", label: "Awaiting Transfer", value: awaiting.length, color: awaiting.length ? "var(--orange)" : "var(--text2)" },
        { key: "history",  label: "History",           value: archive.loaded ? history.length : (archive.counts?.PPM ?? 0), color: "var(--green)" },
      ]} />

      {tab === "new"      && <NewPPM setRecords={setRecords} session={session} deviceTypes={deviceTypes} models={models} templates={templates} onDone={() => setTab("awaiting")} />}
      {tab === "awaiting" && <PPMList records={awaiting} setRecords={setRecords} session={session} mode="awaiting" />}
      {tab === "history"  && (archive.loaded
        ? <PPMList records={history}  setRecords={setRecords} session={session} mode="history" />
        : <LoadingNote label="Loading history…" />)}
    </div>
  );
}


function NewPPM({ setRecords, session, deviceTypes, models, templates, onDone }) {
  const [stage, setStage]   = useState(1);   // 1 = device info, 2 = checklist
  const [dtype, setDtype]   = useState("");
  const [model, setModel]   = useState("");
  const [htmSn, setHtmSn]   = useState("");
  const [location, setLoc]  = useState("");
  const [err, setErr]       = useState("");
  const [ok, setOk]         = useState("");

  // PPM checklists are bound to a specific MODEL
  const modelList  = models[modelKey("PPM", dtype)] || [];
  const ppmForType = templates.filter(t => t.module === "PPM" && t.deviceType === dtype);
  const forModel   = ppmForType.filter(t => model && t.model === model);
  const [chosenTplId, setChosenTplId] = useState("");
  const autoTpl    = forModel[0] || null;
  const activeTpl  = forModel.find(t => t.id === chosenTplId) || autoTpl;

  const startChecklist = () => {
    setErr("");
    if (!dtype)         { setErr("Select a device type."); return; }
    if (!model)         { setErr("Select a model."); return; }
    if (!htmSn.trim())  { setErr("HTM / SN is required."); return; }
    if (!activeTpl)     { setErr(`No PPM checklist exists for ${dtype} — ${model}. Ask an administrator to create one.`); return; }
    setStage(2);
  };

  const handleSubmit = (result) => {
    const rec = {
      id: uid(), module: "PPM",
      deviceType: dtype, model,
      htmSn: htmSn.trim(), location,
      checklist: result,
      performedBy: session.username,
      performedAt: ts(),
      status: result.summary.overall,
    };
    setRecords(rs => [rec, ...rs]);
    setStage(1); setDtype(""); setModel(""); setHtmSn(""); setLoc(""); setChosenTplId("");
    setOk(`PPM for ${rec.htmSn} recorded — ${result.summary.overall === "pass" ? "PASS" : "FAIL"}.`);
    setTimeout(() => { setOk(""); onDone(); }, 1800);
  };

  return (
    <div>
      <SH title="New Preventive Maintenance" sub="Select the device, then complete the maintenance checklist" />

      {err && <div className="alert alert-error"><Ic d={D.close} size={14} />{err}</div>}
      {ok  && <div className="alert alert-success"><Ic d={D.check} size={14} />{ok}</div>}

      <div style={{ background: "var(--surface2)", border: "1px solid var(--border)", borderRadius: 10, padding: 20, marginBottom: 16 }}>
        <SL>Device Information</SL>
        <div className="grid-2" style={{ marginTop: 12 }}>
          <div className="field">
            <label>Device Type *</label>
            <select value={dtype} onChange={e => { setDtype(e.target.value); setModel(""); setChosenTplId(""); }}>
              <option value="">Select type…</option>
              {deviceTypes.map(dt => <option key={dt} value={dt}>{dt}</option>)}
            </select>
          </div>
          <div className="field">
            <label>Model *</label>
            <select value={model} onChange={e => { setModel(e.target.value); setChosenTplId(""); }} disabled={!dtype}>
              <option value="">{dtype ? (modelList.length ? "Select model…" : "No models defined for this type") : "Select a device type first"}</option>
              {modelList.map(m => <option key={m} value={m}>{m}</option>)}
            </select>
            {dtype && modelList.length === 0 && (
              <p style={{ fontSize: 11, color: "var(--orange)", marginTop: 5, fontWeight: 600 }}>
                An administrator must add models for “{dtype}” in the Lists screen.
              </p>
            )}
          </div>
        </div>
        <div className="grid-2">
          <div className="field">
            <label>HTM / SN *</label>
            <BarcodeInput value={htmSn} onChange={setHtmSn} placeholder="Scan or type HTM / Serial Number" />
          </div>
          <div className="field">
            <label>Location / Ward</label>
            <input value={location} onChange={e => setLoc(e.target.value)} placeholder="e.g. ICU-2" />
          </div>
        </div>
      </div>

      {/* Template resolution */}
      {dtype && model && (
        <div style={{
          background: activeTpl ? "var(--green-lt)" : "var(--orange-lt)",
          border: "1px solid " + (activeTpl ? "var(--green-mid)" : "#f5c6a0"),
          borderRadius: 10, padding: "13px 16px", marginBottom: 16
        }}>
          {activeTpl ? (
            <>
              <div style={{ display: "flex", alignItems: "center", gap: 9, flexWrap: "wrap" }}>
                <Ic d={D.check} size={16} stroke="var(--green)" />
                <span style={{ fontSize: 13, fontWeight: 700, color: "var(--green)" }}>
                  Checklist: {activeTpl.name}
                </span>
                <span className="badge badge-green">{activeTpl.steps.length} steps</span>
                <span className="badge badge-gray">model: {activeTpl.model}</span>
              </div>
              {forModel.length > 1 && (
                <div style={{ marginTop: 10 }}>
                  <label>Use a different checklist for this model</label>
                  <select value={chosenTplId} onChange={e => setChosenTplId(e.target.value)}>
                    <option value="">Auto-selected ({autoTpl?.name})</option>
                    {forModel.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
                  </select>
                </div>
              )}
            </>
          ) : (
            <div style={{ display: "flex", alignItems: "center", gap: 9 }}>
              <Ic d={D.warn} size={16} stroke="var(--orange)" />
              <span style={{ fontSize: 13, fontWeight: 600, color: "var(--orange)" }}>
                No PPM checklist exists for “{dtype} — {model}”. An administrator must create one first.
              </span>
            </div>
          )}
        </div>
      )}

      <button className="btn-primary btn-lg" onClick={startChecklist} disabled={!activeTpl}
              style={{ opacity: activeTpl ? 1 : .5 }}>
        <Ic d={D.play} size={15} stroke="#fff" /> Start Checklist
      </button>

      {stage === 2 && activeTpl && (
        <ChecklistRunner
          template={activeTpl}
          context={{
            title: `PPM — ${htmSn}`,
            subtitle: `${dtype} · ${model}${location ? " · " + location : ""}`
          }}
          onSubmit={handleSubmit}
          onCancel={() => setStage(1)}
        />
      )}
    </div>
  );
}

function PPMList({ records, setRecords, session, mode }) {
  const [q, setQ] = useState("");
  const [view, setView] = useState(null);

  const awaiting = mode === "awaiting";

  const list = records.filter(r => {
    if (!q) return true;
    const s = q.toLowerCase();
    return (r.htmSn || "").toLowerCase().includes(s)
        || (r.deviceType || "").toLowerCase().includes(s)
        || (r.model || "").toLowerCase().includes(s)
        || (r.location || "").toLowerCase().includes(s);
  });

  // The card plays a short "leaving" animation before it moves list, and a
  // toast says where it went — so it never just vanishes.
  const [leaving, setLeaving] = useState({});
  const [toast, setToast] = useState("");
  const moveTo = (id, status, msg) => {
    if (leaving[id]) return;
    setLeaving(l => ({ ...l, [id]: true }));
    setTimeout(() => {
      setRecords(rs => rs.map(r => r.id === id ? { ...r, cmmsStatus: status } : r));
      setLeaving(l => { const n = { ...l }; delete n[id]; return n; });
      setToast(msg);
      setTimeout(() => setToast(t => t === msg ? "" : t), 2600);
    }, 550);
  };
  const markLogged = (id) => moveTo(id, "closed", "✓ Moved to History");
  const reopen = (id) => moveTo(id, "pending", "↩ Moved back to Awaiting Transfer");

  return (
    <div>
      {toast && <div className="move-toast">{toast}</div>}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, flexWrap: "wrap" }}>
        <SH title={awaiting ? "Awaiting Transfer" : "PPM History"}
            sub={awaiting
              ? "Records completed here and waiting to be entered into the CMMS. Review or export them, then mark as done."
              : "All completed preventive maintenance records"} />
        <div style={{ display: "flex", gap: 8 }}>
          {session.role === "admin" && !awaiting && records.length > 0 && (
            <button className="btn-danger btn-sm"
                    onClick={() => { if (window.confirm(`Delete all ${records.length} PPM history records? This cannot be undone.`)) setRecords(rs => rs.filter(r => !(r.module === "PPM" && r.cmmsStatus === "closed"))); }}>
              <Ic d={D.trash} size={13} /> Delete All
            </button>
          )}
          {session.role === "admin" && (
            <button className="btn-gold btn-sm" onClick={() => exportPPMList(list, awaiting ? "PPM_Awaiting" : "PPM_History")} disabled={list.length === 0}>
              <Ic d={D.excel} size={13} stroke="#fff" /> Export All to Excel
            </button>
          )}
        </div>
      </div>
      <div style={{ marginBottom: 16 }}>
        <SearchBar value={q} onChange={setQ} placeholder="Search by HTM/SN, type, model, or location…" />
      </div>

      {list.length === 0 && <Empty label={awaiting ? "Nothing awaiting CMMS entry" : "No history yet"} />}

      {list.map(r => (
        <div key={r.id} className={"card" + (awaiting ? " card-overdue" : "") + (leaving[r.id] ? " card-leaving" : "")}>
          <div className="cardhead" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <div style={{ display: "flex", gap: 9, alignItems: "center", flexWrap: "wrap" }}>
              <span style={{ fontFamily: "var(--mono)", fontWeight: 700, color: "var(--blue)", fontSize: 14 }}>{r.htmSn}</span>
              <span style={{ fontWeight: 600, fontSize: 14 }}>{r.deviceType}</span>
              {r.model && <span className="badge badge-gray">{r.model}</span>}
              <span className={"badge " + (r.status === "pass" ? "badge-green" : "badge-red")}>
                {r.status === "pass" ? "✓ PASS" : "✗ FAIL"}
              </span>
              {awaiting && <span className="badge badge-orange">Awaiting Transfer</span>}
              {(() => {
                const n = Object.values(r.checklist?.answers || {}).filter(a => a?.note).length;
                return n > 0 ? <span className="badge badge-gold">{n} note{n === 1 ? "" : "s"}</span> : null;
              })()}
            </div>
            <div className="card-actions" style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <button className="btn-ghost btn-sm" onClick={() => setView(r)}>
                <Ic d={D.list} size={12} /> View Checklist
              </button>
              {session.role === "admin" && (
                <button className="btn-gold btn-sm" onClick={() => exportPPMRecord(r)}>
                  <Ic d={D.excel} size={12} stroke="#fff" /> Export Excel
                </button>
              )}
              {session.role === "admin" && (awaiting ? (
                <button className="btn-primary btn-sm" onClick={() => markLogged(r.id)}>
                  <Ic d={D.check} size={12} stroke="#fff" /> {leaving[r.id] ? "Done ✓" : "Mark Done → History"}
                </button>
              ) : (
                <button className="btn-ghost btn-sm" onClick={() => reopen(r.id)} title="Send back to Awaiting Transfer">
                  <Ic d={D.arrowL} size={12} /> Reopen
                </button>
              ))}
              {session.role === "admin" && (
                <button className="btn-danger btn-sm"
                        onClick={() => { if (window.confirm("Delete this PPM record?")) setRecords(rs => rs.filter(x => x.id !== r.id)); }}>
                  <Ic d={D.trash} size={12} />
                </button>
              )}
            </div>
          </div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 9 }}>
            {r.location && <span className="info-pill">📍 {r.location}</span>}
            <span className="info-pill">📅 {fmt(r.performedAt)}</span>
            <span className="info-pill"><Ic d={D.user} size={11} /> {r.performedBy}</span>
            <span className="info-pill">
              {r.checklist?.summary?.passed || 0} pass
              {r.checklist?.summary?.failed ? ` · ${r.checklist.summary.failed} fail` : ""}
            </span>
          </div>

          {/* Awaiting cards show the full checklist inline so it can be copied
              into the CMMS without opening a dialog. */}
          {awaiting && <InlineChecklist record={r} />}
        </div>
      ))}

      {view && <ChecklistViewer record={view} onClose={() => setView(null)} />}
    </div>
  );
}

/** Full checklist values rendered inline (read-only), for CMMS transfer. */
function InlineChecklist({ record }) {
  const cl = record.checklist;
  if (!cl) return null;
  const steps = cl.stepsSnapshot || [];
  if (!steps.length) return null;
  return (
    <div style={{ marginTop: 12, borderTop: "1px dashed var(--border)", paddingTop: 12, display: "flex", flexDirection: "column", gap: 5 }}>
      {steps.map((s, i) => {
        const a = cl.answers?.[s.id];
        let display = "—", cls = null;
        if (a) {
          if (s.type === "pass_fail" || s.type === "pass_fail_na") {
            display = a.value === "pass" ? "Pass" : a.value === "fail" ? "Fail" : "N/A";
            cls = a.value === "pass" ? "badge-green" : a.value === "fail" ? "badge-red" : "badge-gray";
          } else if (s.type === "number_range") {
            const v = Number(a.value);
            const lo = s.min === "" ? -Infinity : Number(s.min);
            const hi = s.max === "" ?  Infinity : Number(s.max);
            display = String(a.value) + (s.unit ? " " + s.unit : "");
            cls = (!isNaN(v) && v >= lo && v <= hi) ? "badge-green" : "badge-red";
          } else {
            display = String(a.value ?? "—") + (s.unit ? " " + s.unit : "");
          }
        }
        return (
          <div key={s.id}>
            <div style={{ display: "flex", alignItems: "center", gap: 9, fontSize: 12.5 }}>
              <span style={{ color: "var(--text3)", fontFamily: "var(--mono)", fontSize: 11, minWidth: 18 }}>{i + 1}.</span>
              <span style={{ flex: 1, minWidth: 120, fontWeight: 500 }}>{s.label}</span>
              {cls ? <span className={"badge " + cls}>{display}</span>
                   : <span style={{ fontWeight: 600, color: "var(--text2)" }}>{display}</span>}
            </div>
            {/* The engineer's note is shown here so it can be read without
                opening the checklist — it often explains a failed reading. */}
            {a?.note && (
              <div style={{
                marginLeft: 27, marginTop: 3, padding: "5px 9px",
                background: "var(--gold-lt)", border: "1px solid var(--gold-mid)",
                borderRadius: 5, fontSize: 11.5, color: "#7A5B08", lineHeight: 1.5,
              }}>
                <strong>Note:</strong> {a.note}
              </div>
            )}
          </div>
        );
      })}
      {cl.errorCode && (
        <div style={{ fontSize: 12.5, marginTop: 4 }}>
          <b style={{ color: "var(--text3)" }}>Error Code / Message:</b>{" "}
          <span dir="auto" style={{ fontFamily: "var(--mono)", color: "var(--red)" }}>{cl.errorCode}</span>
        </div>
      )}
    </div>
  );
}

// Shared read-only checklist viewer (also used by HCC)
export function ChecklistViewer({ record, onClose, revisionOf = null }) {
  const [showRev, setShowRev] = useState(null);
  const cl = record.checklist;
  if (!cl) return null;

  // Viewing an older version of the same inspection
  if (showRev) {
    return (
      <ChecklistViewer
        record={{ ...record, checklist: showRev.cl }}
        revisionOf={{ index: showRev.index, total: (cl.revisions || []).length }}
        onClose={() => setShowRev(null)}
      />
    );
  }
  // Older records (saved before the fix) may not carry the step definitions.
  // Fall back to reconstructing rows from the answers so their values still show.
  let steps = cl.stepsSnapshot || [];
  if (steps.length === 0 && cl.answers) {
    steps = Object.keys(cl.answers).map((id, i) => ({
      id, label: `Item ${i + 1}`,
      type: (cl.answers[id]?.value === "pass" || cl.answers[id]?.value === "fail" || cl.answers[id]?.value === "na")
        ? "pass_fail_na" : "text_short",
    }));
  }

  return (
    <Modal
      title={revisionOf
        ? `Checklist v${revisionOf.index} (earlier version) — ${record.htmSn || ""}`
        : `Checklist — ${record.htmSn || ""}`}
      onClose={onClose} wide
      footer={<button className="btn-ghost" onClick={onClose}>
        {revisionOf ? "Back" : "Close"}
      </button>}>

      {revisionOf && (
        <div className="alert" style={{ background: "var(--surface2)", border: "1px solid var(--border)", color: "var(--text2)", fontSize: 12 }}>
          <Ic d={D.clock} size={13} />
          This is a superseded version, kept for the record. Close to return to the current result.
        </div>
      )}

      {!revisionOf && cl.editedBy && (
        <div className="alert" style={{ background: "var(--purple-lt)", border: "1px solid #d9b3e6", color: "var(--purple)", fontSize: 12 }}>
          <Ic d={D.pencil} size={13} />
          Edited by <strong>{cl.editedBy}</strong> on {fmt(cl.editedAt)} — earlier versions are listed below.
        </div>
      )}

      <div style={{
        background: cl.summary.overall === "pass" ? "var(--green-lt)" : "var(--red-lt)",
        border: "1px solid " + (cl.summary.overall === "pass" ? "var(--green-mid)" : "#f0c0bb"),
        borderRadius: 10, padding: "13px 17px", marginBottom: 16,
        display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap"
      }}>
        <Ic d={cl.summary.overall === "pass" ? D.check : D.warn} size={20}
            stroke={cl.summary.overall === "pass" ? "var(--green)" : "var(--red)"} />
        <div style={{ flex: 1, minWidth: 140 }}>
          <div style={{ fontWeight: 800, fontSize: 14, color: cl.summary.overall === "pass" ? "var(--green)" : "var(--red)" }}>
            {cl.templateName}
          </div>
          <div style={{ fontSize: 11.5, color: "var(--text3)", marginTop: 2 }}>
            Completed {fmt(cl.completedAt)}
          </div>
        </div>
        <div style={{ display: "flex", gap: 6 }}>
          <span className="badge badge-green">{cl.summary.passed} pass</span>
          {cl.summary.failed > 0 && <span className="badge badge-red">{cl.summary.failed} fail</span>}
          {cl.summary.na > 0 && <span className="badge badge-gray">{cl.summary.na} N/A</span>}
        </div>
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        {steps.map((s, i) => {
          const a = cl.answers[s.id];
          let display = "—", cls = null;
          if (a) {
            if (s.type === "pass_fail" || s.type === "pass_fail_na") {
              display = a.value === "pass" ? "Pass" : a.value === "fail" ? "Fail" : "N/A";
              cls = a.value === "pass" ? "badge-green" : a.value === "fail" ? "badge-red" : "badge-gray";
            } else if (s.type === "number_range") {
              const v = Number(a.value);
              const lo = s.min === "" ? -Infinity : Number(s.min);
              const hi = s.max === "" ?  Infinity : Number(s.max);
              display = String(a.value) + (s.unit ? " " + s.unit : "");
              cls = (!isNaN(v) && v >= lo && v <= hi) ? "badge-green" : "badge-red";
            } else if (s.type === "select" && s.scored) {
              display = String(a.value ?? "—");
              cls = (s.passOptions || []).includes(a.value) ? "badge-green" : "badge-red";
            } else if (s.type === "date" && (s.datePrecision || "month") === "month" && a.value) {
              const [yy, mm] = String(a.value).split("-");
              const nm = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
              display = mm ? `${nm[Number(mm) - 1]} ${yy}` : String(a.value);
            } else {
              display = String(a.value ?? "—") + (s.unit ? " " + s.unit : "");
            }
          }
          return (
            <div key={s.id} style={{
              background: "var(--surface2)", border: "1px solid var(--border)",
              borderRadius: 7, padding: "9px 12px", display: "flex",
              alignItems: "center", gap: 10, flexWrap: "wrap"
            }}>
              <span style={{
                width: 21, height: 21, borderRadius: 5, background: "var(--surface3)",
                color: "var(--text3)", fontSize: 10, fontWeight: 700, display: "flex",
                alignItems: "center", justifyContent: "center", flexShrink: 0, fontFamily: "var(--mono)"
              }}>{i + 1}</span>
              <div style={{ flex: 1, minWidth: 140 }}>
                <div style={{ fontSize: 12.5, fontWeight: 600 }}>{s.label}</div>
                {a?.note && <div style={{ fontSize: 11, color: "var(--text3)", fontStyle: "italic", marginTop: 2 }}>“{a.note}”</div>}
              </div>
              {cls
                ? <span className={"badge " + cls}>{display}</span>
                : <span style={{ fontSize: 12.5, fontWeight: 600, color: "var(--text2)" }}>{display}</span>}
            </div>
          );
        })}
      </div>

      <div style={{ marginTop: 12, fontSize: 13, padding: "9px 13px", background: "var(--surface2)", border: "1px solid var(--border)", borderRadius: 7 }}>
        <b style={{ color: "var(--text3)" }}>Error Code / Message:</b>{" "}
        <span dir="auto" style={{ fontFamily: "var(--mono)", color: cl.errorCode ? "var(--red)" : "var(--text3)" }}>{cl.errorCode || "N/A"}</span>
      </div>

      {/* Earlier versions of this inspection are kept, never overwritten */}
      {(cl.revisions || []).length > 0 && (
        <div style={{ marginTop: 18, borderTop: "1px solid var(--border)", paddingTop: 14 }}>
          <SL>Previous versions ({cl.revisions.length})</SL>
          <div style={{ marginTop: 8, display: "flex", flexDirection: "column", gap: 6 }}>
            {cl.revisions.slice().reverse().map((rev, i) => {
              const idx = cl.revisions.length - i;
              return (
                <div key={i} style={{
                  background: "var(--surface2)", border: "1px solid var(--border)",
                  borderRadius: 7, padding: "8px 12px", display: "flex",
                  alignItems: "center", gap: 10, flexWrap: "wrap"
                }}>
                  <span className="badge badge-gray">v{idx}</span>
                  <span style={{ flex: 1, minWidth: 130, fontSize: 12.5, color: "var(--text2)" }}>
                    {fmt(rev.completedAt)}
                  </span>
                  <span className={"badge " + (rev.summary?.overall === "pass" ? "badge-green" : "badge-red")}>
                    {rev.summary?.overall === "pass" ? "Pass" : "Fail"}
                  </span>
                  <button className="btn-ghost btn-sm" onClick={() => setShowRev({ cl: rev, index: idx })}>
                    <Ic d={D.list} size={11} /> View
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </Modal>
  );
}
