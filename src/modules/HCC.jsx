import React, { useState, useEffect, useRef, createContext, useContext } from "react";
import { Ic, D, uid, ts, localTs, fmt, hoursAgo, Modal, Empty, SH, SL, SearchBar, NavCards, LoadingNote, ARCHIVE_ALL } from "../lib/utils.jsx";
import BarcodeInput from "../components/BarcodeScanner.jsx";
import ChecklistRunner from "../components/ChecklistRunner.jsx";
import { ChecklistViewer } from "./PPM.jsx";
import { exportHCCList, exportHCCByType } from "../lib/exportRecords.js";
import { printStickers, STICKER, hasDirectPrint, getPrinter, setPrinter, forgetPrinter } from "../lib/sticker.js";
import DefectiveSection, { useHccConfig, DefectiveReviewModal, ReportViewModal, AttachmentList } from "../components/DefectiveReview.jsx";
import { workingReportOf } from "../lib/hccReport.js";
import RosterSection, { useRoster, OnDutyStrip } from "../components/Roster.jsx";

const OVERDUE_H = 2;           // In Process: warn after two hours
const OUTGOING_OVERDUE_H = 24; // Outgoing: warn after one day

/** Keep digits only; Arabic-Indic digits typed on some keyboards become 0-9. */
const digitsOnly = (v) => String(v || "")
  .replace(/[\u0660-\u0669]/g, d => String(d.charCodeAt(0) - 0x0660))
  .replace(/[\u06F0-\u06F9]/g, d => String(d.charCodeAt(0) - 0x06F0))
  .replace(/\D/g, "");

/**
 * HCC v2 — every device has its own stage, but a patient's devices always
 * stay together under ONE record:
 *
 *   in_process ──working──▶ outgoing            (working-device report issued)
 *              └─defective─▶ defective_review ──admin decision──▶ outgoing
 *                                   └─corrective action (CM work order)─▶ in_process
 *
 * A record appears in every tab where it has devices (showing only those
 * devices), and is archived once ALL its devices are in Outgoing with Return
 * or Report set.
 */
const stageOf = (r, d) =>
  d.stage || (r.status === "outgoing" || r.status === "archived" ? "outgoing" : "in_process");
const devsAt = (r, stage) => (r.devices || []).filter(d => stageOf(r, d) === stage);
const isActive = (r) => r.status !== "archived";

/**
 * A device (by HTM/SN) may sit on only one ACTIVE record at a time — In
 * Process, Defective Review or Outgoing. Once its record is archived the same
 * device can be registered again. The patient's MRN may repeat freely.
 */
const HccRecordsCtx = createContext([]);
const normSn = (v) => String(v || "").trim().toUpperCase();
const STAGE_LABEL = { in_process: "In Process", defective_review: "Defective Review", outgoing: "Outgoing" };

function duplicateProblem(devices, hccRecords, exceptRecordId = null) {
  const seen = new Set();
  for (const d of devices) {
    const k = normSn(d.htmSn);
    if (!k) continue;
    if (seen.has(k)) return `Device ${d.htmSn.trim()} is entered twice in this form.`;
    seen.add(k);
  }
  for (const r of hccRecords) {
    if (r.id === exceptRecordId || !isActive(r)) continue;
    for (const d of r.devices || []) {
      if (seen.has(normSn(d.htmSn))) {
        return `Device ${d.htmSn} is already registered and is currently in ${STAGE_LABEL[stageOf(r, d)] || "progress"}. ` +
               `It can be registered again once its record is archived.`;
      }
    }
  }
  return "";
}

/**
 * Where an inspection result sends a device.
 * A WORKING result gets its working-device report. The database issues the
 * real one (schema v11); this copy only shows it until the next reload.
 */
const routed = (d, condition, sig) => condition === "working"
  ? { ...d, condition, stage: "outgoing", outgoingAt: ts(),
      workingReport: d.condition === "working" && d.workingReport ? d.workingReport
        : { issuedBy: sig?.name || null, issuedByUsername: sig?.username || null, issuedAt: ts() } }
  : { ...d, condition, stage: "defective_review", outgoingAt: "", workingReport: null };

/** When the record's first device reached Outgoing (for the 1-day warning). */
const outgoingSince = (r) => {
  const t = devsAt(r, "outgoing").map(d => d.outgoingAt).filter(Boolean).sort()[0];
  return t || r.outgoingAt || r.entryDate;
};

/**
 * Move a record back to an earlier stage (admin only).
 *
 * Nothing is erased: inspection results, checklists and notes all stay. An
 * automatic note records who sent it back and when, so the history stays
 * honest. Stamps that no longer apply to the new stage are cleared, otherwise
 * the "waiting since" and "archived at" times would be wrong.
 */
function sendBack(setRecords, record, target, session) {
  setRecords(rs => rs.map(r => {
    if (r.id !== record.id) return r;
    const from = r.status === "archived" ? "Archive" : "Outgoing";
    const to   = target === "in_process" ? "In Process" : "Outgoing";

    const next = {
      ...r,
      status: "in_process",          // active again
      exitDate: "", exitBy: "", receivedBadge: "", receivedName: "", receivedDept: "", receivedTitle: "",
      notes: [...(r.notes || []), {
        id: uid(),
        text: `Returned from ${from} to ${to}.`,
        by: session.username,
        at: ts(),
        system: true,
      }],
    };
    // Back to In Process: every device returns there; results are kept and
    // can be re-run.
    if (target === "in_process") {
      next.outgoingAt = "";
      next.devices = r.devices.map(d => ({ ...d, stage: "in_process", outgoingAt: "" }));
    }
    return next;
  }));
}

/**
 * Replace a device's checklist while keeping every earlier result.
 *
 * The previous version is pushed onto a revisions list inside the checklist
 * itself, and the new one is stamped with who edited it. Nothing is deleted,
 * so the original readings remain auditable.
 */
function reviseChecklist(prevChecklist, result, template, session) {
  const revisions = prevChecklist
    ? [...(prevChecklist.revisions || []), { ...prevChecklist, revisions: undefined }]
    : [];
  return {
    ...result,
    stepsSnapshot: result.stepsSnapshot || template?.steps || [],
    revisions,
    ...(prevChecklist ? { editedBy: session.username, editedAt: ts() } : {}),
  };
}

/** Human "2h 15m" / "1d 3h" from a number of hours. */
const durationText = (h) => {
  if (h >= 24) {
    const d = Math.floor(h / 24);
    const rem = Math.floor(h % 24);
    return `${d}d${rem ? " " + rem + "h" : ""}`;
  }
  return `${Math.floor(h)}h ${Math.round((h % 1) * 60)}m`;
};

/**
 * Edit an existing HCC record — patient details and the device list.
 *
 * Used from every stage. In "In Process" it is open to everyone; in Outgoing
 * and Archive it is admin-only (the caller decides whether to render the button).
 * Devices that already carry an inspection result keep it; only their
 * identifying fields (HTM/SN, type, model, manufacturer) are editable here.
 */
function EditRecordModal({ record, deviceTypes = [], onSave, onClose }) {
  const hccRecords = useContext(HccRecordsCtx);
  const [mrn, setMrn]     = useState(record.mrn || "");
  const [name, setName]   = useState(record.patientName || "");
  const [ptype, setPtype] = useState(record.patientType || "outpatient");
  const [ward, setWard]   = useState(record.ward || "");
  const [phone, setPhone] = useState(record.phone || "");
  const [devs, setDevs]   = useState(() =>
    (record.devices || []).map(d => ({ ...d })).concat(
      { id: uid(), htmSn: "", deviceType: "", model: "", manufacturer: "", _new: true }
    )
  );
  const [err, setErr] = useState("");

  const updDev = (id, k, v) => {
    setDevs(ds => {
      const next = ds.map(d => d.id === id ? { ...d, [k]: v } : d);
      const last = next[next.length - 1];
      if (last.htmSn.trim() && last.deviceType) {
        next.push({ id: uid(), htmSn: "", deviceType: "", model: "", manufacturer: "", _new: true });
      }
      return next;
    });
  };
  const removeDev = (id) => setDevs(ds => ds.filter(d => d.id !== id));

  const save = () => {
    setErr("");
    if (!mrn.trim())   { setErr("MRN is required."); return; }
    if (!name.trim())  { setErr("Patient Name is required."); return; }
    if (!phone.trim()) { setErr("Phone / Extension is required."); return; }
    if (ptype === "inpatient" && !ward.trim()) { setErr("Ward Number is required for Inpatient."); return; }

    const filled = devs.filter(d => d.htmSn.trim() || d.deviceType);
    if (!filled.length) { setErr("Keep at least one device."); return; }
    if (filled.some(d => !d.htmSn.trim() || !d.deviceType)) {
      setErr("Every device row needs an HTM/SN and a Device Type."); return;
    }
    if (isActive(record)) {
      const dup = duplicateProblem(filled, hccRecords, record.id);
      if (dup) { setErr(dup); return; }
    }

    onSave({
      ...record,
      mrn: mrn.trim(), patientName: name.trim(), patientType: ptype,
      ward: ptype === "inpatient" ? ward.trim() : "", phone: phone.trim(),
      devices: filled.map(({ _new, ...d }) => d),
    });
    onClose();
  };

  return (
    <Modal title={`Edit Record — ${record.mrn || ""}`} onClose={onClose} wide
      footer={<>
        <button className="btn-ghost" onClick={onClose}>Cancel</button>
        <button className="btn-primary" onClick={save}>
          <Ic d={D.save} size={13} stroke="#fff" /> Save Changes
        </button>
      </>}>

      {err && <div className="alert alert-error"><Ic d={D.close} size={13} />{err}</div>}

      <SL>Patient Information</SL>
      <div className="grid-3" style={{ marginTop: 12 }}>
        <div className="field"><label>MRN *</label>
          <input value={mrn} maxLength={50} inputMode="numeric" pattern="[0-9]*" autoComplete="off" onChange={e => setMrn(digitsOnly(e.target.value))} /></div>
        <div className="field"><label>Patient Name *</label>
          <input value={name} maxLength={150} onChange={e => setName(e.target.value)} /></div>
        <div className="field"><label>Patient Type *</label>
          <select value={ptype} onChange={e => setPtype(e.target.value)}>
            <option value="outpatient">Outpatient</option>
            <option value="inpatient">Inpatient</option>
          </select></div>
      </div>
      <div className="grid-3">
        {ptype === "inpatient" && (
          <div className="field"><label>Ward Number *</label>
            <input value={ward} onChange={e => setWard(e.target.value)} placeholder="W-3A" /></div>
        )}
        <div className="field"><label>Phone / Extension *</label>
          <input value={phone} maxLength={40} inputMode="numeric" pattern="[0-9]*" autoComplete="off" onChange={e => setPhone(digitsOnly(e.target.value))} /></div>
      </div>

      <div style={{ borderTop: "1px solid var(--border)", margin: "8px 0 16px" }} />
      <SL>Devices — a new row is added automatically</SL>
      <div style={{ marginTop: 12 }}>
        {devs.map((d, i) => (
          <div key={d.id} style={{ background: "var(--surface2)", border: "1px solid var(--border)", borderRadius: 8, padding: 13, marginBottom: 9 }}>
            <div className="grid-2" style={{ marginBottom: 9 }}>
              <div className="field" style={{ marginBottom: 0 }}>
                <label>HTM / SN {d.condition && <span className="badge badge-gray" style={{ marginLeft: 6 }}>inspected</span>}</label>
                <BarcodeInput value={d.htmSn} onChange={v => updDev(d.id, "htmSn", v)}
                              placeholder={d._new ? "(next device…)" : "Scan or type"} />
              </div>
              <div className="field" style={{ marginBottom: 0 }}>
                <label>Device Type</label>
                <select value={d.deviceType} onChange={e => updDev(d.id, "deviceType", e.target.value)}>
                  <option value="">Select type…</option>
                  {deviceTypes.map(t => <option key={t} value={t}>{t}</option>)}
                  {/* keep an unknown existing value selectable */}
                  {d.deviceType && !deviceTypes.includes(d.deviceType) && <option value={d.deviceType}>{d.deviceType}</option>}
                </select>
              </div>
            </div>
            <div className="grid-2">
              <div className="field" style={{ marginBottom: 0 }}>
                <label>Model</label>
                <input value={d.model || ""} onChange={e => updDev(d.id, "model", e.target.value)} style={{ fontFamily: "var(--mono)" }} />
              </div>
              <div className="field" style={{ marginBottom: 0 }}>
                <label>Manufacturer</label>
                <input value={d.manufacturer || ""} onChange={e => updDev(d.id, "manufacturer", e.target.value)} />
              </div>
            </div>
            <div className="field" style={{ marginBottom: 0, marginTop: 9 }}>
              <label>Patient Complaint <span style={{ textTransform: "none", fontWeight: 500, color: "var(--text3)" }}>(optional — what the patient says is wrong)</span></label>
              <textarea value={d.complaint || ""} rows={2} maxLength={500} dir="auto"
                        onChange={e => updDev(d.id, "complaint", e.target.value)}
                        placeholder="e.g. Device turns off suddenly / الجهاز يطفي فجأة" />
            </div>
            {!d._new && devs.filter(x => !x._new).length > 1 && (
              <button className="btn-danger btn-sm" style={{ marginTop: 9 }} onClick={() => removeDev(d.id)}>
                <Ic d={D.trash} size={11} /> Remove device
              </button>
            )}
          </div>
        ))}
      </div>
    </Modal>
  );
}

// ── Shared small row components ────────────────────────────────────────
function RH({ r, children, archived }) {
  return (
    <div className="cardhead" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
      <div style={{ display: "flex", gap: 9, alignItems: "center", flexWrap: "wrap" }}>
        <span style={{ fontFamily: "var(--mono)", fontWeight: 700, color: "var(--green)", fontSize: 14 }}>{r.mrn}</span>
        <span style={{ fontWeight: 600, fontSize: 14 }}>{r.patientName || "—"}</span>
        <span className={"badge " + (r.patientType === "inpatient" ? "badge-gold" : "badge-blue")}>{r.patientType}</span>
        {r.patientType === "inpatient" && r.ward && <span className="badge badge-gray">Ward {r.ward}</span>}
        {archived && <span className="badge badge-green">Archived</span>}
      </div>
      {children && <div className="card-actions" style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>{children}</div>}
    </div>
  );
}

function RM({ r }) {
  return (
    <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 4 }}>
      {r.phone && <span className="info-pill">📞 {r.phone}</span>}
      <span className="info-pill">📅 {fmt(r.entryDate)}</span>
      <span className="info-pill"><Ic d={D.user} size={11} /> {r.createdBy}</span>
    </div>
  );
}

function DI({ d }) {
  return (
    <div style={{ flex: 1, minWidth: 130 }}>
      <div style={{ fontFamily: "var(--mono)", fontSize: 13, fontWeight: 600 }}>
        {d.htmSn}
        {d.deviceNo && <span className="badge badge-gray" style={{ marginLeft: 6, fontFamily: "var(--mono)" }}>{d.deviceNo}</span>}
      </div>
      <div style={{ fontSize: 12, color: "var(--text3)", fontWeight: 500 }}>
        {d.deviceType}
        {d.model && <span style={{ fontFamily: "var(--mono)" }}> · {d.model}</span>}
        {(d.correctiveActions || []).length > 0 && (
          <span className="badge badge-purple" style={{ marginLeft: 6 }}
                title={(d.correctiveActions || []).map(c => `${fmt(c.at)} · ${c.byName || c.by}: ${c.foundProblem}`).join("\n")}>
            Repaired{d.correctiveActions.length > 1 ? " ×" + d.correctiveActions.length : ""}
          </span>
        )}
      </div>
      {d.complaint && (
        <div dir="auto" style={{ fontSize: 12, color: "var(--text2)", marginTop: 3, textAlign: "start" }}>
          <b style={{ color: "var(--text3)", fontWeight: 600 }}>Complaint:</b> {d.complaint}
        </div>
      )}
      {d.checklist?.errorCode && (
        <div style={{ fontSize: 12, color: "var(--red)", marginTop: 2 }}>
          <b style={{ fontWeight: 600 }}>Error:</b> <span dir="auto" style={{ fontFamily: "var(--mono)" }}>{d.checklist.errorCode}</span>
        </div>
      )}
    </div>
  );
}

function CB({ c }) {
  return <span className={"badge " + (c === "working" ? "badge-green" : "badge-red")}>
    {c === "working" ? "✓ Working" : "✗ Defective"}
  </span>;
}

/** Report / attachments buttons for a device that went through Defective Review. */
function DecisionButtons({ d, isAdmin, onReport, onFiles, onDecide }) {
  const hasDecision = d.report || d.ownedByHospital === true;
  return (
    <>
      {(d.report || workingReportOf(d)) && (
        <button className="btn-ghost btn-sm" onClick={onReport}
                title={d.report ? "View or print the defective-device report" : "View or print the working-device report"}>
          <Ic d={D.text} size={12} /> Report
        </button>
      )}
      {d.ownedByHospital === true && (
        <button className="btn-ghost btn-sm" onClick={onFiles} title="Hospital-owned — attached files">
          <Ic d={D.copy} size={12} /> Files ({(d.attachments || []).length})
        </button>
      )}
      {isAdmin && hasDecision && onDecide && (
        <button className="btn-ghost btn-sm" onClick={onDecide} title="Change the decision, report or files">
          <Ic d={D.pencil} size={12} /> Decision
        </button>
      )}
    </>
  );
}

function LiveClock({ onTick, manualRef }) {
  useEffect(() => {
    const timer = setInterval(() => { if (!manualRef.current) onTick(localTs()); }, 1000);
    return () => clearInterval(timer);
  }, []);
  return null;
}

/**
 * Append-only notes for an HCC record (used in Outgoing).
 *
 * Anyone may add a note; it is stamped with the author and the exact time and
 * can never be edited. Notes are shown in the order they were written. Only an
 * admin may delete a note.
 */
function NotesModal({ record, session, onAdd, onDelete, onClose }) {
  const [text, setText] = useState("");
  const notes = record?.notes || [];

  const add = () => {
    if (!text.trim()) return;
    onAdd(record.id, text.trim());
    setText("");
  };

  return (
    <Modal title={`Notes — ${record?.mrn || ""}`} onClose={onClose} wide
      footer={<button className="btn-ghost" onClick={onClose}>Close</button>}>

      <SL>Notes are permanent — they can be added but never edited</SL>

      <div style={{ marginTop: 12, marginBottom: 18 }}>
        {notes.length === 0 && <Empty label="No notes yet" sub="Add the first note below" />}

        {notes.map((n, i) => (
          <div key={n.id} style={{
            background: "var(--surface2)", border: "1px solid var(--border)",
            borderRadius: 9, padding: "11px 14px", marginBottom: 9
          }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 6 }}>
              <span style={{
                width: 22, height: 22, borderRadius: 6, background: "var(--green-lt)",
                color: "var(--green)", fontSize: 11, fontWeight: 800, fontFamily: "var(--mono)",
                display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0
              }}>{i + 1}</span>
              <span style={{ fontWeight: 700, fontSize: 13 }}>{n.by}</span>
              <span className="info-pill">🕒 {fmt(n.at)}</span>
              {session.role === "admin" && (
                <button className="btn-danger btn-sm" style={{ marginLeft: "auto" }}
                        onClick={() => { if (window.confirm("Delete this note permanently?")) onDelete(record.id, n.id); }}>
                  <Ic d={D.trash} size={11} /> Delete
                </button>
              )}
            </div>
            <div style={{ fontSize: 13.5, color: "var(--text2)", lineHeight: 1.6, whiteSpace: "pre-wrap" }}>
              {n.text}
            </div>
          </div>
        ))}
      </div>

      <div style={{ borderTop: "1px solid var(--border)", paddingTop: 14 }}>
        <label>Add a note</label>
        <textarea value={text} onChange={e => setText(e.target.value)} autoFocus
                  placeholder="Type your note…" style={{ minHeight: 90, fontSize: 13 }} />
        <button className="btn-primary" style={{ marginTop: 10 }} onClick={add} disabled={!text.trim()}>
          <Ic d={D.plus} size={13} stroke="#fff" /> Add Note
        </button>
      </div>
    </Modal>
  );
}

// ── HCC root ───────────────────────────────────────────────────────────
export default function HCC({ records, setRecords, session, deviceTypes, templates, users = [], cmActions = [], archive = ARCHIVE_ALL }) {
  const [tab, setTab] = useState("incoming");
  // The archive is fetched the first time its page is opened
  useEffect(() => { if (tab === "archive" && !archive.loaded) archive.request(); }, [tab, archive.loaded]); // eslint-disable-line react-hooks/exhaustive-deps
  const roster = useRoster();
  const { config: hccConfig, reload: reloadHccConfig } = useHccConfig();

  const hcc       = records.filter(r => r.module === "HCC");
  const active    = hcc.filter(isActive);
  const inProcess = active.filter(r => devsAt(r, "in_process").length);
  const defective = active.filter(r => devsAt(r, "defective_review").length);
  const outgoing  = active.filter(r => devsAt(r, "outgoing").length);
  const archived  = hcc.filter(r => r.status === "archived");
  const overdue   = inProcess.filter(r => hoursAgo(r.entryDate) > OVERDUE_H).length;
  const outOverdue = outgoing.filter(r => hoursAgo(outgoingSince(r)) > OUTGOING_OVERDUE_H).length;
  const defCount  = defective.reduce((n, r) => n + devsAt(r, "defective_review").length, 0);

  /** Change one device (used by the Defective Review decision). */
  const updateDevice = (rid, did, patch) =>
    setRecords(rs => rs.map(r => r.id !== rid ? r : {
      ...r, devices: r.devices.map(d => d.id !== did ? d : { ...d, ...patch }),
    }));

  /**
   * Corrective action from Defective Review: add the CM work order and send
   * the device back to In Process, with a note on the record.
   */
  const correctiveAction = (rid, did, cm, patch) =>
    setRecords(rs => [cm, ...rs.map(r => r.id !== rid ? r : {
      ...r,
      status: "in_process",
      devices: r.devices.map(d => d.id !== did ? d : { ...d, ...patch }),
      notes: [...(r.notes || []), {
        id: uid(),
        text: `Corrective action on ${(r.devices.find(d => d.id === did) || {}).htmSn || "device"} — ` +
              `recorded as a CM work order; sent back to In Process for re-inspection.`,
        by: session.username, at: ts(), system: true,
      }],
    })]);

  // One row of cards: each shows its number and opens its page
  const navCards = [
    { key: "incoming",   label: "Incoming",         icon: D.inbox },
    { key: "in_process", label: "In Process",       value: inProcess.length, color: overdue > 0 ? "var(--orange)" : "var(--gold)", warn: overdue },
    { key: "defective",  label: "Defective Review", value: defCount,         color: defCount > 0 ? "var(--red)" : "var(--text2)" },
    { key: "outgoing",   label: "Outgoing",         value: outgoing.length,  color: outOverdue > 0 ? "var(--orange)" : "var(--green)", warn: outOverdue },
    { key: "archive",    label: "Archived",         value: archive.loaded ? archived.length : (archive.counts?.HCC ?? 0), color: "var(--text2)" },
    { key: "roster",     label: "On-Call",          icon: D.calendar },
  ];

  return (
    <HccRecordsCtx.Provider value={hcc}>
    <div>
      {tab !== "roster" && <OnDutyStrip roster={roster} users={users} onOpen={() => setTab("roster")} />}

      {/* Navigation */}
      <NavCards items={navCards} active={tab} onPick={setTab} />

      {tab === "incoming"   && <IncomingSection   setRecords={setRecords} session={session} deviceTypes={deviceTypes} />}
      {tab === "in_process" && <InProcessSection  records={inProcess} setRecords={setRecords} session={session} templates={templates} deviceTypes={deviceTypes}
                                                  signatory={hccConfig?.template?.workingSignatory} />}
      {tab === "defective"  && <DefectiveSection  records={defective} stageOf={stageOf} session={session} config={hccConfig}
                                                  reloadConfig={reloadHccConfig} deviceTypes={deviceTypes} updateDevice={updateDevice}
                                                  users={users} cmActions={cmActions}
                                                  correctiveAction={session.role === "admin" ? correctiveAction : undefined} />}
      {tab === "outgoing"   && <OutgoingSection   records={outgoing}  setRecords={setRecords} session={session} deviceTypes={deviceTypes} templates={templates}
                                                  hccConfig={hccConfig} updateDevice={updateDevice} />}
      {tab === "archive"    && (archive.loaded
        ? <ArchiveSection records={archived} setRecords={setRecords} session={session} deviceTypes={deviceTypes}
                          hccConfig={hccConfig} updateDevice={updateDevice} />
        : <LoadingNote label="Loading archive…" />)}
      {tab === "roster"     && <RosterSection     roster={roster} users={users} session={session} />}
    </div>
    </HccRecordsCtx.Provider>
  );
}

// ── Incoming ───────────────────────────────────────────────────────────
function IncomingSection({ setRecords, session, deviceTypes }) {
  const hccRecords = useContext(HccRecordsCtx);
  const blank = () => ({ id: uid(), htmSn: "", deviceType: "", model: "", manufacturer: "" });
  const [mrn, setMrn]     = useState("");
  const [name, setName]   = useState("");
  const [ptype, setPtype] = useState("outpatient");
  const [ward, setWard]   = useState("");
  const [phone, setPhone] = useState("");
  const [edate, setEdate] = useState(() => localTs());
  const edateManualRef    = useRef(false);
  const [devs, setDevs]   = useState([blank()]);
  const [err, setErr]     = useState("");
  const [ok, setOk]       = useState("");

  const updDev = (id, k, v) => {
    setDevs(ds => {
      const next = ds.map(d => d.id === id ? { ...d, [k]: v } : d);
      const last = next[next.length - 1];
      if (last.htmSn.trim() && last.deviceType) next.push(blank());
      return next;
    });
  };

  const submit = () => {
    setErr("");
    if (!mrn.trim())   { setErr("MRN is required."); return; }
    if (!name.trim())  { setErr("Patient Name is required."); return; }
    if (!phone.trim()) { setErr("Phone / Extension is required."); return; }
    if (ptype === "inpatient" && !ward.trim()) { setErr("Ward Number is required for Inpatient."); return; }
    if (!edate)        { setErr("Entry Date & Time is required."); return; }

    const filled = devs.filter(d => d.htmSn.trim() || d.deviceType);
    if (!filled.length) { setErr("Add at least one device."); return; }
    if (filled.some(d => !d.htmSn.trim() || !d.deviceType)) {
      setErr("All device rows must have HTM/SN and Device Type."); return;
    }
    const dup = duplicateProblem(filled, hccRecords);
    if (dup) { setErr(dup); return; }

    const rec = {
      id: uid(), module: "HCC",
      mrn: mrn.trim(), patientName: name, patientType: ptype,
      ward: ptype === "inpatient" ? ward : "", phone,
      // The picker returns a naive local string; store a true instant so it can
      // never be misread as UTC and appear later than the exit time.
      entryDate: edate ? new Date(edate).toISOString() : ts(),
      status: "in_process",
      createdBy: session.username, createdAt: ts(),
      devices: filled.map(d => ({
        ...d, condition: "", checklist: null,
        returnChecked: false, reportChecked: false, stage: "in_process",
        inspectionDate: "", inspectedBy: ""
      }))
    };
    setRecords(rs => [rec, ...rs]);
    setMrn(""); setName(""); setPtype("outpatient"); setWard(""); setPhone("");
    setDevs([blank()]); setEdate(localTs()); edateManualRef.current = false;
    setOk("MRN " + rec.mrn + " submitted → In Process.");
    setTimeout(() => setOk(""), 4000);
  };

  return (
    <div>
      <LiveClock onTick={setEdate} manualRef={edateManualRef} />
      <SH title="Register Incoming Device" sub="Register devices entering the workshop for processing" />

      {err && <div className="alert alert-error"><Ic d={D.close} size={14} />{err}</div>}
      {ok  && <div className="alert alert-success"><Ic d={D.check} size={14} />{ok}</div>}

      <div style={{ background: "var(--surface2)", border: "1px solid var(--border)", borderRadius: 10, padding: 20, marginBottom: 14 }}>
        <SL>Patient Information</SL>
        <div className="grid-3" style={{ marginTop: 12 }}>
          <div className="field"><label>MRN *</label>
            <input value={mrn} maxLength={50} inputMode="numeric" pattern="[0-9]*" autoComplete="off" onChange={e => setMrn(digitsOnly(e.target.value))} placeholder="123456" /></div>
          <div className="field"><label>Patient Name *</label>
            <input value={name} maxLength={150} onChange={e => setName(e.target.value)} placeholder="Full name" /></div>
          <div className="field"><label>Patient Type *</label>
            <select value={ptype} onChange={e => setPtype(e.target.value)}>
              <option value="outpatient">Outpatient</option>
              <option value="inpatient">Inpatient</option>
            </select></div>
        </div>
        <div className="grid-3">
          {ptype === "inpatient" && (
            <div className="field"><label>Ward Number *</label>
              <input value={ward} onChange={e => setWard(e.target.value)} placeholder="W-3A" /></div>
          )}
          <div className="field"><label>Phone / Extension *</label>
            <input value={phone} maxLength={40} inputMode="numeric" pattern="[0-9]*" autoComplete="off" onChange={e => setPhone(digitsOnly(e.target.value))} placeholder="05xxxxxxxx" /></div>
          <div className="field"><label>Entry Date & Time *</label>
            <input type="datetime-local" value={edate} step="1"
                   onChange={e => { setEdate(e.target.value); edateManualRef.current = true; }} /></div>
        </div>
      </div>

      <div style={{ background: "var(--surface2)", border: "1px solid var(--border)", borderRadius: 10, padding: 20, marginBottom: 18 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12, flexWrap: "wrap", gap: 8 }}>
          <SL>Devices — new row adds automatically</SL>
        </div>

        {devs.map((d, i) => (
          <div key={d.id} style={{
            background: "var(--surface)", border: "1px solid var(--border)",
            borderRadius: 8, padding: 13, marginBottom: 9
          }}>
            <div className="grid-2" style={{ marginBottom: 9 }}>
              <div className="field" style={{ marginBottom: 0 }}>
                <label>HTM / SN {i === 0 && "*"}</label>
                <BarcodeInput value={d.htmSn} onChange={v => updDev(d.id, "htmSn", v)}
                              placeholder={i === devs.length - 1 ? "(next device…)" : "Scan or type"} />
              </div>
              <div className="field" style={{ marginBottom: 0 }}>
                <label>Device Type {i === 0 && "*"}</label>
                <select value={d.deviceType} onChange={e => updDev(d.id, "deviceType", e.target.value)}>
                  <option value="">Select type…</option>
                  {deviceTypes.map(t => <option key={t} value={t}>{t}</option>)}
                </select>
              </div>
            </div>
            <div className="grid-2">
              <div className="field" style={{ marginBottom: 0 }}>
                <label>Model <span style={{ textTransform: "none", fontWeight: 500, color: "var(--text3)" }}>(optional)</span></label>
                <input value={d.model} onChange={e => updDev(d.id, "model", e.target.value)}
                       placeholder="e.g. Servo-i" style={{ fontFamily: "var(--mono)" }} />
              </div>
              <div className="field" style={{ marginBottom: 0 }}>
                <label>Manufacturer <span style={{ textTransform: "none", fontWeight: 500, color: "var(--text3)" }}>(optional)</span></label>
                <input value={d.manufacturer} onChange={e => updDev(d.id, "manufacturer", e.target.value)}
                       placeholder="e.g. Getinge" />
              </div>
            </div>
            <div className="field" style={{ marginBottom: 0, marginTop: 9 }}>
              <label>Patient Complaint <span style={{ textTransform: "none", fontWeight: 500, color: "var(--text3)" }}>(optional — what the patient says is wrong)</span></label>
              <textarea value={d.complaint || ""} rows={2} maxLength={500} dir="auto"
                        onChange={e => updDev(d.id, "complaint", e.target.value)}
                        placeholder="e.g. Device turns off suddenly / الجهاز يطفي فجأة" />
            </div>
            {devs.length > 1 && i < devs.length - 1 && (
              <button className="btn-danger btn-sm" style={{ marginTop: 9 }}
                      onClick={() => setDevs(ds => ds.filter(x => x.id !== d.id))}>
                <Ic d={D.trash} size={11} /> Remove
              </button>
            )}
          </div>
        ))}
      </div>

      <button className="btn-primary btn-lg" onClick={submit}>
        <Ic d={D.arrow} size={15} stroke="#fff" /> Submit & Send to In Process
      </button>

    </div>
  );
}

// ── In Process — with checklist ────────────────────────────────────────
/** Asks for the manufacturer and model before a device is inspected. */
function DeviceDetailsGate({ device, onSave, onClose }) {
  const [mfr, setMfr] = useState(device.manufacturer || "");
  const [model, setModel] = useState(device.model || "");
  const [err, setErr] = useState("");
  const save = () => {
    if (!mfr.trim() || !model.trim()) { setErr("Enter both the manufacturer and the model."); return; }
    onSave(mfr.trim(), model.trim());
  };
  return (
    <Modal title={`Device details — ${device.htmSn}`} onClose={onClose}
      footer={<>
        <button className="btn-ghost" onClick={onClose}>Cancel</button>
        <button className="btn-primary" onClick={save}><Ic d={D.check} size={13} stroke="#fff" /> Save & continue</button>
      </>}>
      <div style={{ fontSize: 13, color: "var(--text2)", marginBottom: 12 }}>
        The manufacturer and model appear on the device report, so they are needed before the inspection.
      </div>
      {err && <div className="alert alert-error"><Ic d={D.close} size={13} />{err}</div>}
      <div className="grid-2">
        <div className="field"><label>Manufacturer *</label>
          <input value={mfr} maxLength={80} autoFocus onChange={e => { setMfr(e.target.value); setErr(""); }} /></div>
        <div className="field"><label>Model *</label>
          <input value={model} maxLength={80} onChange={e => { setModel(e.target.value); setErr(""); }}
                 onKeyDown={e => { if (e.key === "Enter") save(); }} /></div>
      </div>
    </Modal>
  );
}

function InProcessSection({ records, setRecords, session, templates, deviceTypes, signatory }) {
  // Manufacturer and model are required before a device is inspected
  const [needDetails, setNeedDetails] = useState(null);   // { recordId, device, then }
  const hasDetails = (d) => !!(d.manufacturer?.trim() && d.model?.trim());
  const withDetails = (recordId, device, then) =>
    hasDetails(device) ? then(device) : setNeedDetails({ recordId, device, then });
  const [q, setQ] = useState("");
  const [runner, setRunner] = useState(null); // { recordId, device, template }
  const [viewCl, setViewCl] = useState(null);
  const [edit, setEdit] = useState(null);

  const saveEdit = (updated) =>
    setRecords(rs => rs.map(r => r.id === updated.id ? updated : r));

  const list = records.filter(r => {
    if (!q) return true;
    const s = q.toLowerCase();
    return r.mrn.toLowerCase().includes(s)
        || (r.patientName || "").toLowerCase().includes(s)
        || r.devices.some(d => d.htmSn.toLowerCase().includes(s) || d.deviceType.toLowerCase().includes(s));
  });

  // Resolve HCC checklist template by device TYPE only (per requirement)
  const findTemplate = (deviceType) =>
    templates.find(t => t.module === "HCC" && t.deviceType === deviceType) || null;

  const startChecklist = (recordId, device) => withDetails(recordId, device, (dev) => runChecklist(recordId, dev));
  const runChecklist = (recordId, device) => {
    const tpl = findTemplate(device.deviceType);
    if (!tpl) {
      window.alert(
        `لا توجد قائمة فحص لنوع الجهاز "${device.deviceType}".\n` +
        `No checklist template exists for device type "${device.deviceType}".\n\n` +
        `An administrator can create one in Checklist Builder.`
      );
      return;
    }
    setRunner({ recordId, device, template: tpl });
  };

  // Checklist result → automatic Working / Defective
  const handleChecklistSubmit = (result) => {
    const { recordId, device, template } = runner;
    const condition = result.summary.overall === "pass" ? "working" : "defective";

    setRecords(rs => rs.map(r => {
      if (r.id !== recordId) return r;
      return {
        ...r,
        // The result routes the device at once: working → Outgoing,
        // defective → Defective Review. It stays under this patient's record.
        devices: r.devices.map(d => d.id !== device.id ? d : routed({
          ...d,
          // Re-running keeps the earlier result as a revision
          checklist: reviseChecklist(d.checklist, result, template, session),
          inspectionDate: ts(),
          inspectedBy: session.username
        }, condition, signatory))
      };
    }));
    setRunner(null);
  };

  // Manual override (admin only) — in case no template exists
  const setCondition = (rid, did, condition) => {
    const dev = records.find(r => r.id === rid)?.devices.find(d => d.id === did);
    if (dev && !hasDetails(dev)) { withDetails(rid, dev, () => setCondition(rid, did, condition)); return; }
    setRecords(rs => rs.map(r => r.id !== rid ? r : {
      ...r,
      devices: r.devices.map(d => d.id !== did ? d : routed({
        ...d,
        inspectionDate: ts(),
        inspectedBy: session.username
      }, condition, signatory))
    }));
  };

  const delRec = (rid) => {
    if (window.confirm("Delete this record permanently?")) setRecords(rs => rs.filter(r => r.id !== rid));
  };

  return (
    <div>
      <SH title="In Process" sub="Run the checklist for each device — working devices move to Outgoing, defective ones to Defective Review" />
      <div style={{ marginBottom: 16 }}>
        <SearchBar value={q} onChange={setQ} placeholder="Search by MRN, name, HTM/SN, or device type…" />
      </div>

      {list.length === 0 && <Empty label="Nothing in process" />}

      {list.map(r => {
        const h = hoursAgo(r.entryDate);
        const isOverdue = h > OVERDUE_H;
        const here = devsAt(r, "in_process");
        const elsewhere = r.devices.length - here.length;

        return (
          <div key={r.id} className={"card" + (isOverdue ? " card-overdue" : "")}>
            {isOverdue && (
              <div className="overdue-banner">
                <Ic d={D.warn} size={13} />
                Overdue — in process for {Math.floor(h)}h {Math.round((h % 1) * 60)}m (limit: {OVERDUE_H}h)
              </div>
            )}

            <RH r={r}>
              <button className="btn-ghost btn-sm" onClick={() => setEdit(r)}>
                <Ic d={D.pencil} size={13} /> Edit
              </button>
              {session.role === "admin" && (
                <button className="btn-danger btn-sm" onClick={() => delRec(r.id)}>
                  <Ic d={D.trash} size={13} /> Delete
                </button>
              )}
            </RH>
            <RM r={r} />
            {elsewhere > 0 && (
              <div style={{ fontSize: 11.5, color: "var(--text3)", marginTop: 6 }}>
                {elsewhere} other device{elsewhere === 1 ? "" : "s"} of this patient already inspected
                {devsAt(r, "outgoing").length ? ` · ${devsAt(r, "outgoing").length} in Outgoing` : ""}
                {devsAt(r, "defective_review").length ? ` · ${devsAt(r, "defective_review").length} in Defective Review` : ""}
              </div>
            )}

            <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 12 }}>
              {here.map(d => (
                <div key={d.id} className="device-row">
                  <DI d={d} />

                  {d.condition ? (
                    <>
                      <CB c={d.condition} />
                      {d.checklist?.editedBy && (
                        <span className="badge badge-purple" title={`Edited by ${d.checklist.editedBy}`}>Edited</span>
                      )}
                      {d.checklist && (
                        <button className="btn-ghost btn-sm" onClick={() => setViewCl({ ...d, htmSn: d.htmSn })}>
                          <Ic d={D.list} size={12} /> View Checklist
                        </button>
                      )}
                      <span className="info-pill">
                        {fmt(d.inspectionDate)} · {d.inspectedBy}
                      </span>
                      <button className="btn-primary btn-sm" onClick={() => startChecklist(r.id, d)}>
                        <Ic d={D.pencil} size={12} stroke="#fff" /> Re-run
                      </button>
                      {session.role === "admin" && (
                        <button className="btn-ghost btn-sm" title="Send on using the current result"
                                onClick={() => setRecords(rs => rs.map(x => x.id !== r.id ? x : {
                                  ...x, devices: x.devices.map(y => y.id !== d.id ? y : routed(y, y.condition, signatory)),
                                }))}>
                          Send on <Ic d={D.arrow} size={12} />
                        </button>
                      )}
                    </>
                  ) : (
                    <>
                      <button className="btn-primary btn-sm" onClick={() => startChecklist(r.id, d)}>
                        <Ic d={D.play} size={12} stroke="#fff" /> Run Checklist
                      </button>
                      {session.role === "admin" && (
                        <div style={{ display: "flex", gap: 6 }}>
                          <button className="btn-ghost btn-sm" onClick={() => setCondition(r.id, d.id, "working")}
                                  title="Manual override — mark working without checklist">
                            ✓ Working
                          </button>
                          <button className="btn-ghost btn-sm" onClick={() => setCondition(r.id, d.id, "defective")}
                                  title="Manual override — mark defective without checklist">
                            ✗ Defective
                          </button>
                        </div>
                      )}
                    </>
                  )}
                </div>
              ))}
            </div>
          </div>
        );
      })}

      {needDetails && (
        <DeviceDetailsGate device={needDetails.device} onClose={() => setNeedDetails(null)}
          onSave={(manufacturer, model) => {
            const { recordId, device, then } = needDetails;
            setRecords(rs => rs.map(r => r.id !== recordId ? r : {
              ...r, devices: r.devices.map(d => d.id !== device.id ? d : { ...d, manufacturer, model }),
            }));
            setNeedDetails(null);
            then({ ...device, manufacturer, model });
          }} />
      )}

      {runner && (
        <ChecklistRunner
          template={runner.template}
          context={{
            title: `Inspection — ${runner.device.htmSn}`,
            subtitle: `${runner.device.deviceType}${runner.device.model ? " · " + runner.device.model : ""}${runner.device.manufacturer ? " · " + runner.device.manufacturer : ""}`
          }}
          onSubmit={handleChecklistSubmit}
          onCancel={() => setRunner(null)}
        />
      )}

      {viewCl && <ChecklistViewer record={viewCl} onClose={() => setViewCl(null)} />}
      {edit && (
        <EditRecordModal record={edit} deviceTypes={deviceTypes}
                         onSave={saveEdit} onClose={() => setEdit(null)} />
      )}
    </div>
  );
}

// ── Outgoing ───────────────────────────────────────────────────────────
/**
 * Staff badge QR: "<badge>#<name>#<department>#<job title>#".
 * Returns null when the text is not in that form.
 */
function parseBadgeQr(raw) {
  if (!raw || !raw.includes("#")) return null;
  const parts = raw.split("#").map(x => x.trim());
  const badge = digitsOnly(parts[0] || "");
  if (!badge) return null;
  return { badge, name: parts[1] || "", dept: parts[2] || "", title: parts[3] || "" };
}

/** Inpatient hand-over: the collector's badge number is required to archive. */
function HandoverModal({ record, onClose, onConfirm }) {
  const [f, setF] = useState({ badge: "", name: "", dept: "", title: "" });
  const [raw, setRaw] = useState("");          // badge box text while a scan is being typed in
  const [err, setErr] = useState("");
  const [scanned, setScanned] = useState(false);
  const timer = useRef(null);
  useEffect(() => () => clearTimeout(timer.current), []);

  const set = (k, v) => { setF(x => ({ ...x, [k]: v })); setErr(""); };
  const applyScan = (text) => {
    const p = parseBadgeQr(text);
    if (!p) { setRaw(digitsOnly(text)); set("badge", digitsOnly(text)); return false; }
    setF(p); setRaw(p.badge); setScanned(true); setErr("");
    return true;
  };
  // A hardware scanner types the QR text a character at a time: wait until it
  // stops, then split it into its fields. Plain typing keeps digits only.
  const onBadge = (v) => {
    clearTimeout(timer.current);
    if (v.includes("#")) {
      setRaw(v);
      timer.current = setTimeout(() => applyScan(v), 150);
    } else {
      setRaw(digitsOnly(v)); set("badge", digitsOnly(v));
    }
  };
  const flush = () => { if (raw.includes("#")) { clearTimeout(timer.current); applyScan(raw); } };

  const go = () => {
    let cur = f;
    if (raw.includes("#")) {
      const p = parseBadgeQr(raw);
      if (p) { cur = p; setF(p); setRaw(p.badge); }
    }
    if (!cur.badge.trim()) { setErr("Enter the badge number of the person collecting the device(s)."); return; }
    onConfirm({
      badge: cur.badge.trim(), name: cur.name.trim().slice(0, 120),
      dept: cur.dept.trim().slice(0, 120), title: cur.title.trim().slice(0, 120),
    });
  };
  return (
    <Modal title="Hand Over — Inpatient" onClose={onClose}
      footer={<>
        <button className="btn-ghost" onClick={onClose}>Cancel</button>
        <button className="btn-primary" onClick={go}>
          <Ic d={D.check} size={13} stroke="#fff" /> Complete &amp; Archive
        </button>
      </>}>
      <div style={{ fontSize: 13, color: "var(--text2)", marginBottom: 14 }}>
        <b style={{ fontFamily: "var(--mono)", color: "var(--green)" }}>{record.mrn}</b> · {record.patientName || "—"}
        {record.ward && <> · Ward {record.ward}</>}
        <div style={{ marginTop: 4, color: "var(--text3)" }}>
          {record.devices.length} device{record.devices.length === 1 ? "" : "s"}: {record.devices.map(d => d.deviceNo || d.htmSn).join(", ")}
        </div>
      </div>
      {err && <div className="alert alert-error"><Ic d={D.close} size={13} />{err}</div>}
      <div className="field">
        <label>Receiver's Badge Number *</label>
        <BarcodeInput value={raw} onChange={onBadge} autoFocus formats={["qr_code"]}
                      title="Scan the badge QR with the camera"
                      onBlur={flush}
                      onKeyDown={e => { if (e.key === "Enter") { flush(); if (!raw.includes("#")) go(); } }}
                      placeholder="Scan the badge QR or type the number" />
        <div style={{ fontSize: 11.5, color: scanned ? "var(--green)" : "var(--text3)", marginTop: 4 }}>
          {scanned ? "Filled from the badge QR — check the details below." : "Scanning the badge QR fills the fields below."}
        </div>
      </div>
      <div className="field">
        <label>Name</label>
        <input value={f.name} maxLength={120} autoComplete="off" onChange={e => set("name", e.target.value)} placeholder="Optional" />
      </div>
      <div className="field">
        <label>Department</label>
        <input value={f.dept} maxLength={120} autoComplete="off" onChange={e => set("dept", e.target.value)} placeholder="Optional" />
      </div>
      <div className="field" style={{ marginBottom: 0 }}>
        <label>Job Title</label>
        <input value={f.title} maxLength={120} autoComplete="off" onChange={e => set("title", e.target.value)} placeholder="Optional" />
      </div>
    </Modal>
  );
}

/** Choose the Bluetooth printer by scanning the QR on its lid. */
function PrinterConnect({ current, onClose, onSave, onForget }) {
  const [raw, setRaw] = useState("");
  const [err, setErr] = useState("");
  const save = (v = raw) => {
    const mac = setPrinter(v);
    if (!mac) { setErr("That is not a printer QR. Scan the QR on the printer lid."); return; }
    onSave(mac);
  };
  const onScan = (v) => {
    setRaw(v); setErr("");
    // A full printer QR ("##" + 12 characters) is used straight away
    if (/^#*[0-9A-Fa-f]{12}$/.test(String(v).trim())) save(v);
  };
  return (
    <Modal title="Connect printer" onClose={onClose}
      footer={<>
        {current && <button className="btn-ghost" onClick={onForget}>Forget printer</button>}
        <button className="btn-ghost" onClick={onClose}>Cancel</button>
        <button className="btn-primary" onClick={() => save()}>Save</button>
      </>}>
      <div style={{ fontSize: 13, color: "var(--text2)", marginBottom: 12, lineHeight: 1.55 }}>
        Scan the QR on the printer lid. This phone will then print stickers straight to it.
        {current && <div style={{ marginTop: 6 }}>Current printer: <b style={{ fontFamily: "var(--mono)" }}>{current}</b></div>}
      </div>
      {err && <div className="alert alert-error"><Ic d={D.close} size={13} />{err}</div>}
      <div className="field" style={{ marginBottom: 0 }}>
        <label>Printer QR</label>
        <BarcodeInput value={raw} onChange={onScan} autoFocus formats={["qr_code"]}
                      title="Scan the printer QR with the camera"
                      onKeyDown={e => { if (e.key === "Enter") save(); }}
                      placeholder="Scan the printer QR" />
      </div>
    </Modal>
  );
}

function OutgoingSection({ records, setRecords, session, deviceTypes, templates, hccConfig, updateDevice }) {
  const [q, setQ] = useState("");
  const [viewCl, setViewCl] = useState(null);
  const [edit, setEdit] = useState(null);
  const [notesId, setNotesId] = useState(null);
  const [runner, setRunner] = useState(null);   // admin re-running a checklist
  const [printHelp, setPrintHelp] = useState(false);
  const [printerAsk, setPrinterAsk] = useState(null);   // { r, list } waiting for a printer, or {} to change it
  const [printerMac, setPrinterMac] = useState(getPrinter());
  const direct = hasDirectPrint();
  /** Print through the paired printer, asking for its QR the first time. */
  const doPrint = (r, list) => printStickers(r, list, { onNeedPrinter: () => setPrinterAsk({ r, list }) });
  const [viewReport, setViewReport] = useState(null);   // { record, device }
  const [files, setFiles] = useState(null);             // device with attachments
  const [decide, setDecide] = useState(null);           // admin editing a decision
  const isAdmin = session.role === "admin";

  /** Devices of this record that are in Outgoing and carry a result. */
  const printable = (r) => devsAt(r, "outgoing").filter(d => d.condition);

  const findTemplate = (deviceType) =>
    templates.find(t => t.module === "HCC" && t.deviceType === deviceType) || null;

  const startChecklist = (recordId, device) => {
    const tpl = findTemplate(device.deviceType);
    if (!tpl) {
      window.alert(`No checklist template exists for "${device.deviceType}".`);
      return;
    }
    setRunner({ recordId, device, template: tpl });
  };

  const handleChecklistSubmit = (result) => {
    const { recordId, device, template } = runner;
    const condition = result.summary.overall === "pass" ? "working" : "defective";
    setRecords(rs => rs.map(r => r.id !== recordId ? r : {
      ...r,
      devices: r.devices.map(d => {
        if (d.id !== device.id) return d;
        const next = {
          ...d,
          condition,
          checklist: reviseChecklist(d.checklist, result, template, session),
          inspectionDate: ts(),
          inspectedBy: session.username,
        };
        // Newly found defective, with no decision yet → Defective Review
        const undecided = !d.report && (d.ownedByHospital === null || d.ownedByHospital === undefined);
        return condition === "defective" && undecided ? routed(next, "defective") : next;
      })
    }));
    setRunner(null);
  };
  const saveEdit = (updated) =>
    setRecords(rs => rs.map(r => r.id === updated.id ? updated : r));

  const addNote = (rid, text) =>
    setRecords(rs => rs.map(r => r.id !== rid ? r : {
      ...r, notes: [...(r.notes || []), { id: uid(), text, by: session.username, at: ts() }]
    }));
  const deleteNote = (rid, nid) =>
    setRecords(rs => rs.map(r => r.id !== rid ? r : {
      ...r, notes: (r.notes || []).filter(n => n.id !== nid)
    }));

  const noteRec = records.find(r => r.id === notesId);

  const list = records.filter(r => {
    if (!q) return true;
    const s = q.toLowerCase();
    return r.mrn.toLowerCase().includes(s) || (r.patientName || "").toLowerCase().includes(s)
        || r.devices.some(d => d.htmSn.toLowerCase().includes(s) || (d.deviceNo || "").toLowerCase().includes(s));
  })
  // Longest waiting first, so anything overdue for collection is at the top.
  .slice().sort((a, b) => new Date(outgoingSince(a) || 0) - new Date(outgoingSince(b) || 0));

  const toggle = (rid, did, field) => {
    setRecords(rs => rs.map(r => r.id !== rid ? r : {
      ...r, devices: r.devices.map(d => d.id !== did ? d : { ...d, [field]: !d[field] })
    }));
  };

  const complete = (rid) => {
    const rec = records.find(r => r.id === rid);
    if (!rec) return;
    const notHere = rec.devices.filter(d => stageOf(rec, d) !== "outgoing");
    if (notHere.length > 0) {
      window.alert(
        "لا يمكن الأرشفة قبل وصول كل أجهزة المريض إلى Outgoing.\n" +
        "All of this patient's devices must reach Outgoing before archiving.\n\n" +
        "Still in progress: " + notHere.map(d => d.deviceNo || d.htmSn).join(", ")
      );
      return;
    }
    const pending = rec.devices.filter(d => !d.returnChecked && !d.reportChecked);
    if (pending.length > 0) {
      window.alert(
        "يجب تحديد Return أو Report لكل جهاز قبل الإكمال.\n" +
        "Please select Return or Report for all devices before completing.\n\n" +
        "Devices pending: " + pending.map(d => d.htmSn).join(", ")
      );
      return;
    }
    // Inpatient devices are collected by staff: record who took them
    if (rec.patientType === "inpatient") { setHandover(rec); return; }
    archive(rid, null);
  };
  const archive = (rid, who) => {
    setRecords(rs => rs.map(r => r.id !== rid ? r : {
      ...r, status: "archived", exitDate: ts(), exitBy: session.username,
      receivedBadge: who?.badge || "", receivedName: who?.name || "",
      receivedDept: who?.dept || "", receivedTitle: who?.title || "",
    }));
  };
  const [handover, setHandover] = useState(null);

  return (
    <div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, flexWrap: "wrap" }}>
        <SH title="Outgoing" sub="Mark Return and Report for every device before archiving" />
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <span className="info-pill" title="Must match the label size set in Print Service by Honeywell">
            Sticker {STICKER.label}
          </span>
          {direct && (
            <button className="btn-ghost btn-sm" onClick={() => setPrinterAsk({})}
                    title="Scan the QR on the printer lid to choose the printer">
              <Ic d={D.copy} size={13} /> {printerMac ? "Printer " + printerMac.slice(-5) : "Connect printer"}
            </button>
          )}
          <button className="btn-ghost btn-sm" onClick={() => setPrintHelp(true)} title="Printer setup">
            <Ic d={D.warn} size={13} /> Setup
          </button>
        </div>
      </div>
      <div style={{ marginBottom: 16 }}>
        <SearchBar value={q} onChange={setQ} placeholder="Search by MRN, name, or HTM/SN…" />
      </div>

      {list.length === 0 && <Empty label="Nothing outgoing" />}

      {list.map(r => {
        const here = devsAt(r, "outgoing");
        const notHere = r.devices.length - here.length;
        const pending = here.filter(d => !d.returnChecked && !d.reportChecked).length + notHere;
        // Waiting time starts when the first device reached Outgoing
        const waited = hoursAgo(outgoingSince(r));
        const isOverdue = waited > OUTGOING_OVERDUE_H;
        return (
          <div key={r.id} className={"card" + (isOverdue ? " card-overdue" : "")}>
            {isOverdue && (
              <div className="overdue-banner">
                <Ic d={D.warn} size={13} />
                Awaiting collection for {durationText(waited)} (limit: 1 day)
              </div>
            )}
            <RH r={r}>
              <button className="btn-ghost btn-sm" onClick={() => setNotesId(r.id)}>
                <Ic d={D.text} size={13} /> Notes
                {(r.notes || []).length > 0 && <span className="count-dot">{r.notes.length}</span>}
              </button>
              <button className="btn-blue btn-sm"
                      onClick={() => doPrint(r, printable(r))}
                      disabled={printable(r).length === 0}
                      style={{ opacity: printable(r).length ? 1 : .5 }}
                      title="Print one sticker for every inspected device on this record">
                <Ic d={D.copy} size={13} stroke="#fff" /> Print Stickers
                {printable(r).length > 0 && (
                  <span className="count-dot" style={{ background: "rgba(255,255,255,.2)", color: "#fff", borderColor: "rgba(255,255,255,.35)" }}>
                    {printable(r).length}
                  </span>
                )}
              </button>
              {isAdmin && (
                <button className="btn-ghost btn-sm" onClick={() => setEdit(r)}>
                  <Ic d={D.pencil} size={13} /> Edit
                </button>
              )}
              {isAdmin && (
                <button className="btn-ghost btn-sm" title="Send back so the engineer can correct it"
                        onClick={() => { if (window.confirm("Send this record back to In Process?")) sendBack(setRecords, r, "in_process", session); }}>
                  <Ic d={D.arrowL} size={13} /> Back to In Process
                </button>
              )}
              {isAdmin && (
                <button className="btn-danger btn-sm"
                        onClick={() => { if (window.confirm("Delete this record?")) setRecords(rs => rs.filter(x => x.id !== r.id)); }}>
                  <Ic d={D.trash} size={13} /> Delete
                </button>
              )}
              <button className="btn-outline btn-sm" onClick={() => complete(r.id)}
                      style={{ opacity: pending > 0 ? .55 : 1 }}>
                <Ic d={D.check} size={13} stroke="var(--green)" /> Complete & Archive
                {pending > 0 && (
                  <span style={{ background: "var(--orange)", color: "#fff", borderRadius: 10, padding: "1px 6px", fontSize: 10, marginLeft: 2 }}>
                    {pending} pending
                  </span>
                )}
              </button>
            </RH>
            <RM r={r} />
            {notHere > 0 && (
              <div className="alert alert-warn" style={{ marginTop: 8, marginBottom: 0, fontSize: 12 }}>
                <Ic d={D.clock} size={13} />
                {notHere} more device{notHere === 1 ? "" : "s"} of this patient still in
                {devsAt(r, "in_process").length ? " In Process" : ""}
                {devsAt(r, "in_process").length && devsAt(r, "defective_review").length ? " /" : ""}
                {devsAt(r, "defective_review").length ? " Defective Review" : ""} — they will join here.
              </div>
            )}

            <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 12 }}>
              {here.map(d => (
                <div key={d.id} className="device-row">
                  <DI d={d} />
                  {d.condition && <CB c={d.condition} />}
                  {d.checklist?.editedBy && <span className="badge badge-purple" title={`Edited by ${d.checklist.editedBy}`}>Edited</span>}
                  {d.checklist && (
                    <button className="btn-ghost btn-sm" onClick={() => setViewCl(d)}>
                      <Ic d={D.list} size={12} /> Checklist
                    </button>
                  )}
                  <DecisionButtons d={d} r={r} isAdmin={isAdmin}
                                   onReport={() => setViewReport({ record: r, device: d })}
                                   onFiles={() => setFiles(d)}
                                   onDecide={() => setDecide({ record: r, device: d })} />
                  {d.condition && (
                    <button className="btn-blue btn-sm" title="Print a sticker for this device"
                            onClick={() => doPrint(r, [d])}>
                      <Ic d={D.copy} size={12} stroke="#fff" /> Print
                    </button>
                  )}
                  {isAdmin && (
                    <button className="btn-ghost btn-sm" title="Correct the readings — the previous result is kept"
                            onClick={() => startChecklist(r.id, d)}>
                      <Ic d={D.pencil} size={12} /> Edit Checklist
                    </button>
                  )}
                  <label className="checkbox-custom">
                    <input type="checkbox" checked={d.returnChecked} onChange={() => toggle(r.id, d.id, "returnChecked")} />
                    Return
                  </label>
                  <label className="checkbox-custom">
                    <input type="checkbox" checked={d.reportChecked} onChange={() => toggle(r.id, d.id, "reportChecked")} />
                    Report
                  </label>
                </div>
              ))}
            </div>
          </div>
        );
      })}

      {viewReport && (
        <ReportViewModal record={viewReport.record} device={viewReport.device} template={hccConfig?.template}
                         report={viewReport.device.report ? undefined : workingReportOf(viewReport.device)}
                         onEdit={isAdmin && viewReport.device.report ? () => { setDecide(viewReport); setViewReport(null); } : null}
                         onClose={() => setViewReport(null)} />
      )}
      {files && (
        <Modal title={`Attachments — ${files.deviceNo || files.htmSn}`} onClose={() => setFiles(null)}
          footer={<button className="btn-ghost" onClick={() => setFiles(null)}>Close</button>}>
          <AttachmentList items={files.attachments || []} />
        </Modal>
      )}
      {decide && (
        <DefectiveReviewModal record={decide.record} device={decide.device} session={session} config={hccConfig} mode="edit"
                              onSave={(patch) => updateDevice(decide.record.id, decide.device.id, patch)}
                              onClose={() => setDecide(null)} />
      )}

      {runner && (
        <ChecklistRunner
          template={runner.template}
          context={{
            title: `Edit Inspection — ${runner.device.htmSn}`,
            subtitle: `${runner.device.deviceType}${runner.device.model ? " · " + runner.device.model : ""} — the previous result is kept as a revision`
          }}
          onSubmit={handleChecklistSubmit}
          onCancel={() => setRunner(null)}
        />
      )}

      {viewCl && <ChecklistViewer record={viewCl} onClose={() => setViewCl(null)} />}
      {edit && (
        <EditRecordModal record={edit} deviceTypes={deviceTypes}
                         onSave={saveEdit} onClose={() => setEdit(null)} />
      )}
      {noteRec && (
        <NotesModal record={noteRec} session={session}
                    onAdd={addNote} onDelete={deleteNote}
                    onClose={() => setNotesId(null)} />
      )}

      {printerAsk && (
        <PrinterConnect current={printerMac}
          onClose={() => setPrinterAsk(null)}
          onForget={() => { forgetPrinter(); setPrinterMac(""); setPrinterAsk(null); }}
          onSave={(mac) => {
            setPrinterMac(mac);
            const job = printerAsk;
            setPrinterAsk(null);
            if (job.r) doPrint(job.r, job.list);
          }} />
      )}

      {printHelp && (
        <Modal title="Printer setup — one time per phone" onClose={() => setPrintHelp(false)}
          footer={<button className="btn-primary" onClick={() => setPrintHelp(false)}>Got it</button>}>

          <SL>Android · Honeywell RP2 / RP4 over Bluetooth</SL>
          <div style={{ marginTop: 12, display: "flex", flexDirection: "column", gap: 11 }}>
            {[
              ...(direct ? [
              ["This app prints directly",
               "Tap Connect printer and scan the QR on the printer lid once. After that, Print sends the sticker straight to the printer — no dialog. If the phone asks to pair, the code is 0000."],
              ] : []),
              ["Install the print service",
               "From Google Play, install “Print Service by Honeywell”. It acts as the printer driver — Chrome cannot see a Bluetooth printer without it."],
              ["Pair the printer",
               "Turn the printer on, then pair it in the phone’s Bluetooth settings as usual."],
              ["Turn the service on",
               "Phone Settings → Connections → Printing → enable “Print Service by Honeywell”, then ⋮ → Add printer and select your RP2."],
              ["Set the label size",
               "In the print service, set the media size to 51 × 32 mm (2 × 1.25 in). If it differs, the sticker will be cut in the wrong place."],
              ["Print",
               "Tap Print on any device here, then pick the RP2 in the print dialog."],
            ].map(([h, d], i) => (
              <div key={i} style={{ display: "flex", gap: 11 }}>
                <span style={{
                  width: 24, height: 24, borderRadius: 7, background: "var(--green-lt)",
                  color: "var(--green)", fontSize: 12, fontWeight: 800, flexShrink: 0,
                  display: "flex", alignItems: "center", justifyContent: "center",
                  fontFamily: "var(--mono)",
                }}>{i + 1}</span>
                <div>
                  <div style={{ fontSize: 13.5, fontWeight: 700, color: "var(--green3)" }}>{h}</div>
                  <div style={{ fontSize: 12.5, color: "var(--text2)", lineHeight: 1.55, marginTop: 2 }}>{d}</div>
                </div>
              </div>
            ))}
          </div>

          <div className="alert" style={{ marginTop: 16, marginBottom: 0, background: "var(--surface2)", border: "1px solid var(--border)", color: "var(--text2)", fontSize: 12 }}>
            <Ic d={D.shield} size={13} />
            The printer is thermal and prints in black only, so the sticker marks a
            defective device with a solid black block rather than a colour.
          </div>
        </Modal>
      )}
      {handover && (
        <HandoverModal record={handover} onClose={() => setHandover(null)}
                       onConfirm={(who) => { archive(handover.id, who); setHandover(null); }} />
      )}
    </div>
  );
}

// ── Archive ────────────────────────────────────────────────────────────
/** Export the archive to Excel: a date range, and one sheet per device type. */
function ExportArchiveModal({ records, filtered, onClose }) {
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [by, setBy] = useState("entry");
  const [layout, setLayout] = useState("byType");
  const [err, setErr] = useState("");

  const day = (iso) => {
    if (!iso) return "";
    const d = new Date(iso);
    return isNaN(d) ? "" : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };
  const inRange = records.filter(r => {
    const d = day(by === "exit" ? r.exitDate : r.entryDate);
    if (!d) return !from && !to;
    return (!from || d >= from) && (!to || d <= to);
  });
  const devCount = inRange.reduce((n, r) => n + (r.devices || []).length, 0);

  const go = () => {
    setErr("");
    if (from && to && from > to) { setErr("The From date is after the To date."); return; }
    if (!devCount) { setErr("No devices in this date range."); return; }
    if (layout === "byType") exportHCCByType(records, { from, to, by, label: "HCC_Archive" });
    else exportHCCList(inRange, `HCC_Archive${from || to ? `_${from || "start"}_to_${to || "today"}` : ""}`);
    onClose();
  };

  return (
    <Modal title="Export Archive to Excel" onClose={onClose}
      footer={<>
        <button className="btn-ghost" onClick={onClose}>Cancel</button>
        <button className="btn-gold" onClick={go} disabled={!devCount}>
          <Ic d={D.excel} size={13} stroke="#fff" /> Export {devCount} device{devCount === 1 ? "" : "s"}
        </button>
      </>}>
      {err && <div className="alert alert-error"><Ic d={D.close} size={13} />{err}</div>}
      <SL>Date range</SL>
      <div className="grid-2" style={{ marginTop: 10 }}>
        <div className="field"><label>From</label><input type="date" value={from} onChange={e => setFrom(e.target.value)} /></div>
        <div className="field"><label>To</label><input type="date" value={to} onChange={e => setTo(e.target.value)} /></div>
      </div>
      <div className="field">
        <label>Dates are</label>
        <select value={by} onChange={e => setBy(e.target.value)}>
          <option value="entry">Received date (Incoming)</option>
          <option value="exit">Archived date</option>
        </select>
      </div>
      <p style={{ fontSize: 11.5, color: "var(--text3)", marginTop: -6, marginBottom: 18 }}>Leave both dates empty to export everything.</p>

      <SL>Layout</SL>
      <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 10 }}>
        {[["byType", "One sheet per device type", "Each device on its own row, with that type's checklist items as columns."],
          ["all", "All devices in one sheet", "The previous format: a Devices sheet plus a Checklist Detail sheet."]].map(([k, t, sub]) => (
          <label key={k} className="checkbox-custom" style={{
            alignItems: "flex-start", textTransform: "none", letterSpacing: 0, padding: "9px 12px", borderRadius: 8,
            border: "1px solid " + (layout === k ? "var(--green)" : "var(--border)"),
            background: layout === k ? "var(--green-lt)" : "var(--surface2)",
          }}>
            <input type="radio" name="layout" checked={layout === k} onChange={() => setLayout(k)} style={{ marginTop: 3, width: "auto", flex: "none" }} />
            <span style={{ flex: 1, textAlign: "left" }}><b style={{ fontSize: 13 }}>{t}</b><br /><span style={{ fontSize: 12, color: "var(--text3)" }}>{sub}</span></span>
          </label>
        ))}
      </div>
      {filtered && (
        <p style={{ fontSize: 11.5, color: "var(--orange)", marginTop: 12, marginBottom: 0 }}>
          The search and condition filter on the Archive page apply to this export.
        </p>
      )}
    </Modal>
  );
}

function ArchiveSection({ records, setRecords, session, deviceTypes, hccConfig, updateDevice }) {
  const hccRecords = useContext(HccRecordsCtx);
  // A reopened record must not put a device on two active records
  const reopenBlocked = (r) => {
    const dup = duplicateProblem(r.devices || [], hccRecords, r.id);
    if (dup) window.alert(dup.replace("It can be registered again once its record is archived.", "Archive that record first, then reopen this one."));
    return !!dup;
  };
  const [q, setQ] = useState("");
  const [viewReport, setViewReport] = useState(null);
  const [files, setFiles] = useState(null);
  const [decide, setDecide] = useState(null);
  const [exporting, setExporting] = useState(false);
  const isAdmin = session.role === "admin";
  const [cond, setCond] = useState("all");
  const [viewCl, setViewCl] = useState(null);
  const [edit, setEdit] = useState(null);
  const [notesId, setNotesId] = useState(null);
  const saveEdit = (updated) =>
    setRecords(rs => rs.map(r => r.id === updated.id ? updated : r));

  const addNote = (rid, text) =>
    setRecords(rs => rs.map(r => r.id !== rid ? r : {
      ...r, notes: [...(r.notes || []), { id: uid(), text, by: session.username, at: ts() }]
    }));
  const deleteNote = (rid, nid) =>
    setRecords(rs => rs.map(r => r.id !== rid ? r : {
      ...r, notes: (r.notes || []).filter(n => n.id !== nid)
    }));
  const noteRec = records.find(r => r.id === notesId);

  const list = records.filter(r => {
    if (cond !== "all" && !r.devices.some(d => d.condition === cond)) return false;
    if (!q) return true;
    const s = q.toLowerCase();
    return r.mrn.toLowerCase().includes(s) || (r.patientName || "").toLowerCase().includes(s)
        || r.devices.some(d => d.htmSn.toLowerCase().includes(s) || d.deviceType.toLowerCase().includes(s)
                             || (d.deviceNo || "").toLowerCase().includes(s));
  })
  // Most recently archived first — a record archived today belongs at the top
  // even if it was registered weeks ago.
  .slice().sort((a, b) =>
    new Date(b.exitDate || b.entryDate || 0) - new Date(a.exitDate || a.entryDate || 0));


  return (
    <div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, flexWrap: "wrap" }}>
        <SH title="Archive" sub="Permanent history of all completed device records" />
        <div style={{ display: "flex", gap: 8 }}>
          {session.role === "admin" && records.length > 0 && (
            <button className="btn-danger btn-sm"
                    onClick={() => { if (window.confirm(`Delete all ${records.length} archived records? This cannot be undone.`)) setRecords(rs => rs.filter(r => !(r.module === "HCC" && r.status === "archived"))); }}>
              <Ic d={D.trash} size={13} /> Delete All
            </button>
          )}
          {session.role === "admin" && (
            <button className="btn-gold btn-sm" onClick={() => setExporting(true)}
                    disabled={list.length === 0}>
              <Ic d={D.excel} size={13} stroke="#fff" /> Export to Excel
            </button>
          )}
        </div>
      </div>

      <div style={{ display: "flex", gap: 10, marginBottom: 16, flexWrap: "wrap" }}>
        <SearchBar value={q} onChange={setQ} placeholder="Search by MRN, name, HTM/SN, or device type…" />
        <select value={cond} onChange={e => setCond(e.target.value)} style={{ maxWidth: 200 }}>
          <option value="all">All Conditions</option>
          <option value="working">Working only</option>
          <option value="defective">Defective only</option>
        </select>
      </div>

      {list.length === 0 && <Empty label="Archive is empty" />}

      {list.map(r => (
        <div key={r.id} className="card">
          <RH r={r} archived>
            <button className="btn-ghost btn-sm" onClick={() => setNotesId(r.id)}>
              <Ic d={D.text} size={13} /> Notes
              {(r.notes || []).length > 0 && <span className="count-dot">{r.notes.length}</span>}
            </button>
            {session.role === "admin" && (
              <button className="btn-ghost btn-sm" onClick={() => setEdit(r)}>
                <Ic d={D.pencil} size={13} /> Edit
              </button>
            )}
            {session.role === "admin" && (
              <button className="btn-ghost btn-sm" title="Reopen for correction"
                      onClick={() => { if (reopenBlocked(r)) return; if (window.confirm("Send this record back to Outgoing?")) sendBack(setRecords, r, "outgoing", session); }}>
                <Ic d={D.arrowL} size={13} /> To Outgoing
              </button>
            )}
            {session.role === "admin" && (
              <button className="btn-ghost btn-sm" title="Reopen for re-inspection"
                      onClick={() => { if (reopenBlocked(r)) return; if (window.confirm("Send this record back to In Process?")) sendBack(setRecords, r, "in_process", session); }}>
                <Ic d={D.arrowL} size={13} /> To In Process
              </button>
            )}
            {session.role === "admin" && (
              <button className="btn-danger btn-sm"
                      onClick={() => { if (window.confirm("Delete this record?")) setRecords(rs => rs.filter(x => x.id !== r.id)); }}>
                <Ic d={D.trash} size={13} /> Delete
              </button>
            )}
          </RH>

          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 4 }}>
            {r.phone && <span className="info-pill">📞 {r.phone}</span>}
            <span className="info-pill">📅 Entry: {fmt(r.entryDate)}</span>
            <span className="info-pill">🏁 Exit: {fmt(r.exitDate)}</span>
            <span className="info-pill"><Ic d={D.user} size={11} /> Created: {r.createdBy}</span>
            <span className="info-pill"><Ic d={D.check} size={11} /> Done: {r.exitBy}</span>
            {r.receivedBadge && <span className="info-pill" title={[r.receivedDept, r.receivedTitle].filter(Boolean).join(" · ")}>
              <Ic d={D.user} size={11} /> Received by {r.receivedName ? `${r.receivedName} (badge ${r.receivedBadge})` : `badge ${r.receivedBadge}`}
              {(r.receivedDept || r.receivedTitle) && <> · {[r.receivedDept, r.receivedTitle].filter(Boolean).join(" · ")}</>}
            </span>}
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 12 }}>
            {r.devices.map(d => (
              <div key={d.id} className="device-row">
                <DI d={d} />
                {d.condition && <CB c={d.condition} />}
                {d.checklist && (
                  <button className="btn-ghost btn-sm" onClick={() => setViewCl(d)}>
                    <Ic d={D.list} size={12} /> Checklist
                  </button>
                )}
                <DecisionButtons d={d} isAdmin={isAdmin}
                                 onReport={() => setViewReport({ record: r, device: d })}
                                 onFiles={() => setFiles(d)}
                                 onDecide={() => setDecide({ record: r, device: d })} />
                {d.returnChecked && <span className="badge badge-blue">Return ✓</span>}
                {d.reportChecked && <span className="badge badge-gold">Report ✓</span>}
                <span className="info-pill">Insp: {fmt(d.inspectionDate)} · {d.inspectedBy}</span>
              </div>
            ))}
          </div>
        </div>
      ))}

      {exporting && (
        <ExportArchiveModal records={list} filtered={!!q || cond !== "all"} onClose={() => setExporting(false)} />
      )}
      {viewReport && (
        <ReportViewModal record={viewReport.record} device={viewReport.device} template={hccConfig?.template}
                         report={viewReport.device.report ? undefined : workingReportOf(viewReport.device)}
                         onEdit={isAdmin && viewReport.device.report ? () => { setDecide(viewReport); setViewReport(null); } : null}
                         onClose={() => setViewReport(null)} />
      )}
      {files && (
        <Modal title={`Attachments — ${files.deviceNo || files.htmSn}`} onClose={() => setFiles(null)}
          footer={<button className="btn-ghost" onClick={() => setFiles(null)}>Close</button>}>
          <AttachmentList items={files.attachments || []} />
        </Modal>
      )}
      {decide && (
        <DefectiveReviewModal record={decide.record} device={decide.device} session={session} config={hccConfig} mode="edit"
                              onSave={(patch) => updateDevice(decide.record.id, decide.device.id, patch)}
                              onClose={() => setDecide(null)} />
      )}
      {viewCl && <ChecklistViewer record={viewCl} onClose={() => setViewCl(null)} />}
      {edit && (
        <EditRecordModal record={edit} deviceTypes={deviceTypes}
                         onSave={saveEdit} onClose={() => setEdit(null)} />
      )}
      {noteRec && (
        <NotesModal record={noteRec} session={session}
                    onAdd={addNote} onDelete={deleteNote}
                    onClose={() => setNotesId(null)} />
      )}
    </div>
  );
}
