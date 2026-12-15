import React, { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { Ic, D, Modal, Empty, SH, SL, SearchBar, fmt, ts, uid } from "../lib/utils.jsx";
import { friendlyError } from "../lib/supabase.js";
import * as api from "../lib/api.js";
import { DEFAULT_TEMPLATE, withDefaults, reportHtml, printReport } from "../lib/hccReport.js";
import { ChecklistViewer } from "../modules/PPM.jsx";

/**
 * HCC — Defective Review
 *
 * Every device whose inspection comes out DEFECTIVE lands here. Everyone can
 * see the list; only the admin decides:
 *
 *   Owned by the hospital?
 *     yes → optional attachments (PDF / images) → Outgoing
 *     no  → defective-device report: the issues found (ticked from
 *           admin-editable lists per device type + a common list), the
 *           patient's complaint, the error code, optionally the checklist
 *           results → preview → save → Outgoing (Report ticked)
 *
 *   Or, before that decision: Corrective action — the admin records the
 *   repair with the same fields as a CM work order. The work order is added
 *   to the CM module (Awaiting Transfer) and the device goes back to In
 *   Process to be inspected again.
 *
 * Only the report DATA is saved; the PDF is produced on request.
 */

// ── Lists + template, shared by the HCC screens ────────────────────────
export function useHccConfig() {
  const [config, setConfig] = useState(null);
  const reload = useCallback(async () => {
    try { setConfig(await api.loadHccConfig()); }
    catch (e) { console.error(e); setConfig(c => c || { error: e }); }
  }, []);
  useEffect(() => {
    reload();
    const stop = api.subscribeHccConfig(reload);
    return stop;
  }, [reload]);
  return { config, reload };
}


// ── Report preview (rendered exactly as it prints) ─────────────────────
export function ReportPreview({ record, device, template, report, height = "62vh" }) {
  const html = useMemo(() => reportHtml(record, device, template, report),
    [record, device, template, report]);
  return (
    <iframe title="Report preview" srcDoc={html}
            style={{ width: "100%", height, border: "1px solid var(--border)", borderRadius: 8, background: "#fff" }} />
  );
}

/** View a saved report, with print / PDF. */
export function ReportViewModal({ record, device, template, report, onEdit, onClose }) {
  const data = report || device.report || {};
  return (
    <Modal title={`Report — ${device.deviceNo || device.htmSn}`} onClose={onClose} wide
      footer={<>
        {onEdit && <button className="btn-ghost" onClick={onEdit}><Ic d={D.pencil} size={13} /> Edit report</button>}
        <button className="btn-ghost" onClick={onClose}>Close</button>
        <button className="btn-primary" onClick={() => printReport(record, device, template, data)}>
          <Ic d={D.copy} size={13} stroke="#fff" /> Print / Save PDF
        </button>
      </>}>
      <ReportPreview record={record} device={device} template={template} report={data} />
    </Modal>
  );
}

/** Attachments of a hospital-owned device: open in a new tab. */
export function AttachmentList({ items = [], onRemove }) {
  const [busy, setBusy] = useState("");
  const open = async (a) => {
    setBusy(a.path);
    try { window.open(await api.attachmentUrl(a.path), "_blank", "noopener"); }
    catch (e) { window.alert(friendlyError(e)); }
    finally { setBusy(""); }
  };
  if (!items.length) return <div style={{ fontSize: 12.5, color: "var(--text3)" }}>No attachments.</div>;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      {items.map(a => (
        <div key={a.path} style={{
          display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap",
          background: "var(--surface2)", border: "1px solid var(--border)", borderRadius: 7, padding: "7px 10px",
        }}>
          <Ic d={D.text} size={13} />
          <span style={{ fontSize: 12.5, fontWeight: 600, flex: 1, minWidth: 120, overflow: "hidden", textOverflow: "ellipsis" }}>{a.name}</span>
          <span className="badge badge-gray">{Math.max(1, Math.round(a.size / 1024))} KB</span>
          <button className="btn-ghost btn-sm" onClick={() => open(a)} disabled={busy === a.path}>
            {busy === a.path ? "Opening…" : "Open"}
          </button>
          {onRemove && (
            <button className="btn-danger btn-sm" onClick={() => onRemove(a)}><Ic d={D.trash} size={11} /></button>
          )}
        </div>
      ))}
    </div>
  );
}

// ── The admin's decision for one defective device ──────────────────────
/**
 * mode "review" — first decision; saving moves the device to Outgoing.
 * mode "edit"   — change a saved report / attachments; the stage is kept.
 */
const blankPart = () => ({ id: uid(), partNo: "", description: "", qty: "" });

export function DefectiveReviewModal({ record, device, session, config, mode = "review", cmActions = [], onSave, onCorrective, onClose }) {
  const template = withDefaults(config?.template);
  const typeIssues = (config?.issues?.byType?.[device.deviceType] || []).map(i => i.name);
  const commonIssues = (config?.issues?.common || []).map(i => i.name).filter(n => !typeIssues.includes(n));
  const listed = [...typeIssues, ...commonIssues];

  // Devices not owned by the hospital need manufacturer and model on the
  // report: typed in when missing, confirmed by the admin when already there.
  const hadDetails = !!(device.manufacturer?.trim() && device.model?.trim());
  const [mfr, setMfr] = useState(device.manufacturer || "");
  const [model, setModel] = useState(device.model || "");
  const [detailsOk, setDetailsOk] = useState(mode === "edit");
  const dev = { ...device, manufacturer: mfr.trim(), model: model.trim() };

  const [owned, setOwned] = useState(device.ownedByHospital);           // null | true | false | "repair"
  const repair = owned === "repair";
  // Corrective action — the same fields as a CM work order
  const [reported, setReported] = useState(device.complaint || "");
  const [found, setFound] = useState("");
  const [details, setDetails] = useState("");
  const [action, setAction] = useState(cmActions[0] || "");
  const [parts, setParts] = useState([blankPart()]);
  const updPart = (id, k, v) => setParts(ps => {
    const next = ps.map(p => p.id === id ? { ...p, [k]: v } : p);
    const last = next[next.length - 1];
    if (last.partNo.trim() || last.description.trim() || String(last.qty).trim()) next.push(blankPart());
    return next;
  });
  const removePart = (id) => setParts(ps => { const n = ps.filter(p => p.id !== id); return n.length ? n : [blankPart()]; });
  const [attachments, setAttachments] = useState(device.attachments || []);
  const uploadedNow = useRef([]);                                        // removed again on Cancel
  const [uploading, setUploading] = useState(false);

  const prev = device.report || {};
  const prevIssues = Array.isArray(prev.issues) ? prev.issues : [];
  const [picked, setPicked] = useState(() => new Set(prevIssues.filter(n => listed.includes(n))));
  const [others, setOthers] = useState(() => prevIssues.filter(n => !listed.includes(n)));
  // Error code is recorded during the inspection checklist; editable here
  const [errorCode, setErrorCode] = useState(prev.errorCode ?? device.checklist?.errorCode ?? "");
  const hasChecklist = (device.checklist?.stepsSnapshot || []).length > 0;
  const [includeChecklist, setIncludeChecklist] = useState(!!prev.includeChecklist);
  // The complaint as written at Incoming; the admin can tidy it for the report
  const [complaint, setComplaint] = useState(prev.complaint ?? device.complaint ?? "");
  const [step, setStep] = useState("form");                              // form | preview
  const [err, setErr] = useState("");
  const [saving, setSaving] = useState(false);

  const chosenIssues = useMemo(() => [
    ...listed.filter(n => picked.has(n)),
    ...others.map(o => o.trim()).filter(Boolean),
  ], [picked, others]); // eslint-disable-line react-hooks/exhaustive-deps

  const draft = {
    issues: chosenIssues,
    complaint: complaint.trim(),
    errorCode: errorCode.trim(),
    includeChecklist: hasChecklist && includeChecklist,
    issuedBy: session.name,
    issuedByUsername: session.username,
    issuedAt: mode === "edit" && prev.issuedAt ? prev.issuedAt : ts(),
    ...(mode === "edit" && prev.issuedAt ? { editedAt: ts(), editedBy: session.username } : {}),
  };

  const toggleIssue = (n) => { setErr(""); setPicked(p => { const x = new Set(p); x.has(n) ? x.delete(n) : x.add(n); return x; }); };

  const upload = async (files) => {
    setErr(""); setUploading(true);
    try {
      for (const f of files) {
        const meta = await api.uploadAttachment(f, record.id, device.id, session.username);
        uploadedNow.current.push(meta.path);
        setAttachments(a => [...a, meta]);
      }
    } catch (e) { setErr(friendlyError(e)); }
    finally { setUploading(false); }
  };
  const removeAttachment = async (a) => {
    if (!window.confirm(`Remove ${a.name}?`)) return;
    try {
      await api.deleteAttachmentFile(a.path);
      setAttachments(list => list.filter(x => x.path !== a.path));
    } catch (e) { setErr(friendlyError(e)); }
  };

  const cancel = async () => {
    // Files uploaded in this session but not saved would be orphaned
    for (const p of uploadedNow.current) { try { await api.deleteAttachmentFile(p); } catch {} }
    onClose();
  };

  const detailsProblem = () => {
    if (!mfr.trim() || !model.trim()) return "Enter the manufacturer and model.";
    if (hadDetails && !detailsOk) return "Confirm that the manufacturer and model are correct.";
    return "";
  };

  const validateReport = () => {
    const d = detailsProblem(); if (d) return d;
    if (!chosenIssues.length) return "Tick at least one issue found, or add one under Other issue.";
    return "";
  };

  const saveRepair = async () => {
    setErr("");
    if (!mfr.trim() || !model.trim()) { setErr("Enter the manufacturer and model."); return; }
    if (!reported.trim()) { setErr("Problem reported is required."); return; }
    if (!found.trim())    { setErr("Problem found is required."); return; }
    if (!details.trim())  { setErr("Inspection & repair details are required."); return; }
    const usedParts = parts.filter(p => p.partNo.trim() || p.description.trim() || String(p.qty).trim());
    if (usedParts.some(p => !p.partNo.trim() || !p.description.trim() || !String(p.qty).trim())) {
      setErr("Every parts row must have a part number, description and quantity — or be left completely empty.");
      return;
    }
    const at = ts();
    const cm = {
      id: uid(), module: "CM",
      htmSn: device.htmSn,
      deviceType: device.deviceType, model: model.trim(), manufacturer: mfr.trim(),
      location: record.ward || "Home Care",
      reportedProblem: reported.trim(),
      foundProblem: found.trim(),
      inspectionDetails: details.trim(),
      actionTaken: action,
      parts: usedParts.map(p => ({ ...p, qty: String(p.qty).trim() })),
      performedBy: session.username,
      performedAt: at,
    };
    // Back to In Process for a new inspection; the earlier checklist is kept
    // and becomes a revision when the checklist is run again.
    const patch = {
      manufacturer: mfr.trim(), model: model.trim(),
      stage: "in_process", condition: "", outgoingAt: "",
      correctiveActions: [...(device.correctiveActions || []), {
        cmId: cm.id, at, by: session.username, byName: session.name,
        foundProblem: cm.foundProblem, actionTaken: cm.actionTaken,
      }],
    };
    setSaving(true);
    try { await onCorrective(cm, patch); onClose(); }
    catch (e) { setErr(friendlyError(e)); }
    finally { setSaving(false); }
  };

  const save = async () => {
    setErr("");
    if (repair) return saveRepair();
    if (owned === null || owned === undefined) { setErr("Answer whether the device is owned by the hospital."); return; }
    let patch;
    if (owned) {
      patch = { ownedByHospital: true, attachments, report: null };
    } else {
      const problem = validateReport();
      if (problem) { setErr(problem); setStep("form"); return; }
      patch = { ownedByHospital: false, report: draft, reportChecked: true,
                manufacturer: mfr.trim(), model: model.trim() };
      // The device keeps the complaint as recorded at Incoming; the edited
      // wording lives in the report only.
    }
    if (mode === "review") patch = { ...patch, stage: "outgoing", outgoingAt: ts() };
    setSaving(true);
    try { await onSave(patch); onClose(); }
    catch (e) { setErr(friendlyError(e)); }
    finally { setSaving(false); }
  };

  const previewDevice = { ...dev, report: draft };
  const title = `${mode === "edit" ? "Edit" : "Review"} — ${device.deviceNo || device.htmSn} · ${device.deviceType}`;

  return (
    <Modal title={title} onClose={cancel} wide
      footer={<>
        <button className="btn-ghost" onClick={cancel} disabled={saving}>Cancel</button>
        {owned === false && step === "form" && (
          <button className="btn-blue" onClick={() => { const p = validateReport(); if (p) setErr(p); else { setErr(""); setStep("preview"); } }}>
            <Ic d={D.list} size={13} stroke="#fff" /> Preview report
          </button>
        )}
        {owned === false && step === "preview" && (
          <button className="btn-ghost" onClick={() => setStep("form")}><Ic d={D.arrowL} size={13} /> Back to edit</button>
        )}
        {repair && (
          <button className="btn-primary" onClick={save} disabled={saving}>
            <Ic d={D.check} size={13} stroke="#fff" />
            {saving ? "Saving…" : "Save & send to In Process"}
          </button>
        )}
        {(owned === true || (owned === false && step === "preview")) && (
          <button className="btn-primary" onClick={save} disabled={saving || uploading}>
            <Ic d={D.check} size={13} stroke="#fff" />
            {saving ? "Saving…" : mode === "review" ? "Save & move to Outgoing" : "Save changes"}
          </button>
        )}
      </>}>

      {err && <div className="alert alert-error"><Ic d={D.close} size={13} />{err}</div>}

      {/* Device summary */}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 14 }}>
        <span className="info-pill">MRN {record.mrn}</span>
        <span className="info-pill">{device.deviceType}{model.trim() ? " · " + model.trim() : ""}</span>
        <span className="info-pill" style={{ fontFamily: "var(--mono)" }}>{device.htmSn}</span>
        <span className="badge badge-red">✗ Defective</span>
      </div>

      {step === "form" && (<>
        {mode === "review" && onCorrective && (<>
          <SL>Repair the device first?</SL>
          <div style={{ display: "flex", gap: 10, margin: "10px 0 6px" }}>
            <button onClick={() => { setOwned(repair ? null : "repair"); setErr(""); }}
                    className={repair ? "btn-primary" : "btn-ghost"} style={{ flex: 1, justifyContent: "center" }}>
              {repair ? <Ic d={D.check} size={13} stroke="#fff" /> : <Ic d={D.wrench} size={13} />} Corrective action — repair, then inspect again
            </button>
          </div>
          <div style={{ fontSize: 11.5, color: "var(--text3)", marginBottom: 16 }}>
            Recorded as a CM work order (Awaiting Transfer). The device goes back to In Process for a new checklist.
          </div>
        </>)}

        {!repair && (<>
        <SL>Is this device owned by the hospital (MNGHA Health Affairs)?</SL>
        <div style={{ display: "flex", gap: 10, margin: "10px 0 18px" }}>
          {[[true, "Yes — hospital owned"], [false, "No — not owned by the hospital"]].map(([v, l]) => (
            <button key={String(v)} onClick={() => { setOwned(v); setErr(""); }}
                    className={owned === v ? "btn-primary" : "btn-ghost"} style={{ flex: 1, justifyContent: "center" }}>
              {owned === v && <Ic d={D.check} size={13} stroke="#fff" />} {l}
            </button>
          ))}
        </div>

        {owned === true && (<>
          <SL>Attachments (optional) — PDF, JPG, PNG or WEBP, up to 5 MB each</SL>
          <div style={{ margin: "10px 0" }}>
            <AttachmentList items={attachments} onRemove={removeAttachment} />
          </div>
          <label className="btn-ghost btn-sm" style={{ display: "inline-flex", cursor: "pointer" }}>
            <Ic d={D.plus} size={12} /> {uploading ? "Uploading…" : "Attach files"}
            <input type="file" multiple accept=".pdf,.jpg,.jpeg,.png,.webp" style={{ display: "none" }}
                   disabled={uploading}
                   onChange={e => { const f = [...e.target.files]; e.target.value = ""; if (f.length) upload(f); }} />
          </label>
        </>)}

        {owned === false && (<>
        <SL>Device details {hadDetails ? "— confirm" : "— required"}</SL>
        <div className="grid-2" style={{ margin: "10px 0 6px" }}>
          <div className="field"><label>Manufacturer *</label>
            <input value={mfr} maxLength={80} onChange={e => { setMfr(e.target.value); setErr(""); }}
                   style={!mfr.trim() ? { borderColor: "var(--red)" } : undefined} /></div>
          <div className="field"><label>Model *</label>
            <input value={model} maxLength={80} onChange={e => { setModel(e.target.value); setErr(""); }}
                   style={!model.trim() ? { borderColor: "var(--red)" } : undefined} /></div>
        </div>
        {hadDetails && (
          <label className="checkbox-custom" style={{ fontSize: 13, textTransform: "none", letterSpacing: 0, marginBottom: 18 }}>
            <input type="checkbox" checked={detailsOk} onChange={e => { setDetailsOk(e.target.checked); setErr(""); }} />
            I confirm the manufacturer and model are correct
          </label>
        )}
        {!hadDetails && <div style={{ marginBottom: 18 }} />}

          <SL>Patient complaint</SL>
          <div className="field" style={{ margin: "8px 0 18px" }}>
            <textarea value={complaint} rows={2} maxLength={500} dir="auto"
                      onChange={e => setComplaint(e.target.value)}
                      placeholder="No complaint was recorded at Incoming — leave empty for N/A" />
            {device.complaint && complaint.trim() !== device.complaint.trim() && (
              <div style={{ fontSize: 11.5, color: "var(--text3)", marginTop: 4 }}>
                Edited. As written at Incoming: <span dir="auto">{device.complaint}</span>
                {" · "}<button className="btn-ghost btn-sm" style={{ padding: "1px 7px" }} onClick={() => setComplaint(device.complaint)}>Restore</button>
              </div>
            )}
          </div>

          <SL>Issues found — {device.deviceType}</SL>
          {listed.length === 0 && (
            <div className="alert alert-warn" style={{ marginTop: 8 }}>
              <Ic d={D.warn} size={13} /> No issues are listed for {device.deviceType}. Add them in Report Issues, or use "Other issue" below.
            </div>
          )}
          <div style={{ display: "flex", flexDirection: "column", gap: 6, margin: "10px 0" }}>
            {listed.map((n, i) => (
              <React.Fragment key={n}>
                {i === typeIssues.length && commonIssues.length > 0 && (
                  <div style={{ fontSize: 10.5, fontWeight: 700, color: "var(--text3)", textTransform: "uppercase", letterSpacing: ".05em", marginTop: 4 }}>Common — all devices</div>
                )}
                <label className="checkbox-custom" style={{
                  fontSize: 13, textTransform: "none", letterSpacing: 0, padding: "8px 11px", borderRadius: 8,
                  background: picked.has(n) ? "var(--red-lt)" : "var(--surface2)",
                  border: "1px solid " + (picked.has(n) ? "#f0c0bb" : "var(--border)"),
                }}>
                  <input type="checkbox" checked={picked.has(n)} onChange={() => toggleIssue(n)} /> {n}
                </label>
              </React.Fragment>
            ))}
            {others.map((o, i) => (
              <div key={i} style={{ display: "flex", gap: 6 }}>
                <input value={o} maxLength={120} placeholder="Other issue" dir="auto"
                       onChange={e => { setErr(""); setOthers(x => x.map((y, j) => j === i ? e.target.value : y)); }} />
                <button className="btn-danger btn-sm" onClick={() => setOthers(x => x.filter((_, j) => j !== i))}>
                  <Ic d={D.trash} size={11} />
                </button>
              </div>
            ))}
            <button className="btn-ghost btn-sm" style={{ alignSelf: "flex-start" }} onClick={() => setOthers(x => [...x, ""])}>
              <Ic d={D.plus} size={12} /> Other issue
            </button>
          </div>

          <div className="field" style={{ marginTop: 14 }}>
            <label>Error Code / Message <span style={{ textTransform: "none", fontWeight: 500, color: "var(--text3)" }}>(from the inspection — leave empty for N/A)</span></label>
            <input value={errorCode} maxLength={200} dir="auto" style={{ fontFamily: "var(--mono)" }}
                   onChange={e => setErrorCode(e.target.value)} placeholder="N/A" />
          </div>

          <label className="checkbox-custom" style={{ fontSize: 13, textTransform: "none", letterSpacing: 0, marginBottom: 14, opacity: hasChecklist ? 1 : .5 }}>
            <input type="checkbox" checked={hasChecklist && includeChecklist} disabled={!hasChecklist}
                   onChange={e => setIncludeChecklist(e.target.checked)} />
            Include the checklist results in the report{!hasChecklist && " (no checklist on this device)"}
          </label>

          <p style={{ fontSize: 11.5, color: "var(--text3)" }}>
            Issued by <strong>{session.name}</strong>. Only the report details are saved — the PDF is produced when you print it.
          </p>
        </>)}
        </>)}

        {repair && (<>
          <SL>Device details</SL>
          <div className="grid-2" style={{ margin: "10px 0 14px" }}>
            <div className="field"><label>Manufacturer *</label>
              <input value={mfr} maxLength={80} onChange={e => { setMfr(e.target.value); setErr(""); }} /></div>
            <div className="field"><label>Model *</label>
              <input value={model} maxLength={80} onChange={e => { setModel(e.target.value); setErr(""); }} /></div>
          </div>

          <SL>Problem description</SL>
          <div className="grid-2" style={{ marginTop: 10 }}>
            <div className="field">
              <label>Problem reported by user *</label>
              <textarea value={reported} maxLength={4000} dir="auto" onChange={e => setReported(e.target.value)}
                        placeholder="What the patient or department reported…" style={{ minHeight: 90 }} />
            </div>
            <div className="field">
              <label>Problem found by engineer *</label>
              <textarea value={found} maxLength={4000} dir="auto" onChange={e => setFound(e.target.value)}
                        placeholder="The actual fault identified…" style={{ minHeight: 90 }} />
            </div>
          </div>

          <SL>Inspection & repair details</SL>
          <div className="field" style={{ marginTop: 10 }}>
            <label>Full details *</label>
            <textarea value={details} maxLength={8000} dir="auto" onChange={e => setDetails(e.target.value)}
                      placeholder="The inspection performed, tests carried out, root cause, corrective action taken, results and recommendations…"
                      style={{ minHeight: 150, lineHeight: 1.6 }} />
          </div>
          <div className="field" style={{ maxWidth: 320 }}>
            <label>Action taken</label>
            <select value={action} onChange={e => setAction(e.target.value)}>
              {cmActions.length === 0 && <option value="">—</option>}
              {cmActions.map(a => <option key={a} value={a}>{a}</option>)}
            </select>
          </div>

          <SL>Parts replaced</SL>
          <div style={{ display: "flex", flexDirection: "column", gap: 6, margin: "10px 0 6px" }}>
            {parts.map(p => (
              <div key={p.id} style={{ display: "grid", gridTemplateColumns: "1fr 2fr 70px auto", gap: 6 }}>
                <input value={p.partNo} maxLength={80} placeholder="Part No." onChange={e => updPart(p.id, "partNo", e.target.value)} />
                <input value={p.description} maxLength={200} placeholder="Description" dir="auto" onChange={e => updPart(p.id, "description", e.target.value)} />
                <input value={p.qty} maxLength={6} placeholder="Qty" inputMode="numeric" onChange={e => updPart(p.id, "qty", e.target.value)} />
                <button className="btn-danger btn-sm" onClick={() => removePart(p.id)} title="Remove row"><Ic d={D.trash} size={11} /></button>
              </div>
            ))}
          </div>
          <p style={{ fontSize: 11.5, color: "var(--text3)" }}>Leave the parts empty if none were used.</p>
        </>)}
      </>)}

      {step === "preview" && owned === false && (
        <ReportPreview record={record} device={previewDevice} template={config?.template} report={draft} />
      )}
    </Modal>
  );
}

// ── Admin: the issue lists used by the report ──────────
function ItemRow({ name, sub, first, last, onUp, onDown, onRename, onDelete, onToggle, open, children }) {
  return (
    <div style={{ background: "var(--surface2)", border: "1px solid var(--border)", borderRadius: 8 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 6, padding: "7px 9px" }}>
        {onToggle ? (
          <button className="btn-ghost btn-sm" onClick={onToggle} title={open ? "Hide failure types" : "Show failure types"}
                  style={{ flex: 1, justifyContent: "flex-start", border: "none", background: "transparent", padding: "4px 2px", minWidth: 0 }}>
            <span style={{ display: "inline-block", width: 12, transform: open ? "rotate(90deg)" : "none", transition: "transform .15s" }}>▸</span>
            <span style={{ fontSize: 13, fontWeight: 600, color: "var(--text)", textAlign: "left", overflow: "hidden", textOverflow: "ellipsis" }}>{name}</span>
            {sub && <span className="count-dot">{sub}</span>}
          </button>
        ) : (
          <span style={{ flex: 1, fontSize: 13, minWidth: 0 }}>{name}</span>
        )}
        <button className="btn-ghost btn-sm" disabled={first} style={{ opacity: first ? .3 : 1 }} onClick={onUp} title="Move up">↑</button>
        <button className="btn-ghost btn-sm" disabled={last} style={{ opacity: last ? .3 : 1 }} onClick={onDown} title="Move down">↓</button>
        <button className="btn-ghost btn-sm" onClick={onRename} title="Rename"><Ic d={D.pencil} size={11} /></button>
        <button className="btn-danger btn-sm" onClick={onDelete} title="Delete"><Ic d={D.trash} size={11} /></button>
      </div>
      {open && children}
    </div>
  );
}

function AddBox({ placeholder, onAdd }) {
  const [v, setV] = useState("");
  const go = async () => { if (!v.trim()) return; if (await onAdd(v.trim())) setV(""); };
  return (
    <div style={{ display: "flex", gap: 8 }}>
      <input value={v} maxLength={120} placeholder={placeholder}
             onKeyDown={e => { if (e.key === "Enter") go(); }} onChange={e => setV(e.target.value)} />
      <button className="btn-primary btn-sm" disabled={!v.trim()} onClick={go}>
        <Ic d={D.plus} size={12} stroke="#fff" /> Add
      </button>
    </div>
  );
}

export function FaultyPartsModal({ config, deviceTypes = [], onChanged, onClose }) {
  const types = [...new Set([...deviceTypes, ...Object.keys(config?.issues?.byType || {})])].filter(Boolean);
  const COMMON = "__common__";                           // the list shown for every device type
  const [type, setType] = useState(types[0] || COMMON);
  const [err, setErr] = useState("");

  const run = async (fn) => {
    setErr("");
    try { await fn(); await onChanged(); return true; }
    catch (e) { setErr(friendlyError(e)); return false; }
  };
  const move = (list, i, dir) => run(() => api.reorderHccOptions(
    list.map(x => x.id).map((id, k, a) => k === i ? a[i + dir] : k === i + dir ? a[i] : id)));
  const rename = (it) => {
    const n = window.prompt("Rename", it.name);
    if (n && n.trim() && n.trim() !== it.name) run(() => api.renameHccOption(it.id, n));
  };
  const remove = (it) => {
    if (window.confirm(`Delete "${it.name}"? Reports already issued keep their text.`)) run(() => api.deleteHccOption(it.id));
  };

  const list = type === COMMON ? (config?.issues?.common || []) : (config?.issues?.byType?.[type] || []);
  const count = (t) => (t === COMMON ? config?.issues?.common : config?.issues?.byType?.[t])?.length || 0;

  return (
    <Modal title="Report Issues" onClose={onClose} wide
      footer={<button className="btn-primary" onClick={onClose}>Done</button>}>
      <p style={{ fontSize: 12.5, color: "var(--text3)", marginTop: 0, marginBottom: 14 }}>
        The issues the defective-device report can list. Each device type has its own list;
        the Common list is offered for every device type.
      </p>

      {config?.needsUpgrade && (
        <div className="alert alert-warn"><Ic d={D.warn} size={13} />
          Run schema_hcc_v6.sql in the database first — the issue lists are not set up yet.</div>
      )}
      {err && <div className="alert alert-error"><Ic d={D.close} size={13} />{err}</div>}

      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 14 }}>
        {[...types, COMMON].map(t => (
          <button key={t} className={"btn-sm " + (t === type ? "btn-primary" : "btn-ghost")} onClick={() => setType(t)}>
            {t === COMMON ? "Common — all devices" : t} <span style={{ opacity: .75, marginLeft: 4 }}>({count(t)})</span>
          </button>
        ))}
      </div>

      <div style={{ marginBottom: 12 }}>
        <AddBox placeholder={type === COMMON ? "New common issue" : `New issue for ${type}`}
                onAdd={n => run(() => api.addHccOption("issue", type === COMMON ? null : type, n))} />
      </div>
      {list.length === 0 && <Empty label="The list is empty" />}
      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        {list.map((it, i) => (
          <ItemRow key={it.id} name={it.name} first={i === 0} last={i === list.length - 1}
                   onUp={() => move(list, i, -1)} onDown={() => move(list, i, 1)}
                   onRename={() => rename(it)} onDelete={() => remove(it)} />
        ))}
      </div>
    </Modal>
  );
}

/** Stand-alone version for the header button (loads its own lists). */
export function FaultyPartsAdmin({ deviceTypes, onClose }) {
  const { config, reload } = useHccConfig();
  if (config?.missing) return (
    <Modal title="Report Issues" onClose={onClose} footer={<button className="btn-primary" onClick={onClose}>Close</button>}>
      <div className="alert alert-warn"><Ic d={D.warn} size={13} /> Run schema_hcc_v6.sql in the database first.</div>
    </Modal>
  );
  return <FaultyPartsModal config={config} deviceTypes={deviceTypes} onChanged={reload} onClose={onClose} />;
}

// ── Admin: report template ─────────────────────────────────────────────
const SAMPLE_RECORD = {
  mrn: "123456", patientName: "Sample Patient", patientType: "outpatient", ward: "", phone: "05XXXXXXXX",
  entryDate: new Date().toISOString(),
};
const SAMPLE_DEVICE = {
  deviceNo: "HCC-2026-0001", deviceType: "CPAP & BIPAP", manufacturer: "ResMed", model: "AirSense 10",
  htmSn: "SN-0000000", inspectionDate: new Date().toISOString(), checklist: null,
};

export function TemplateModal({ config, session, users = [], onSaved, onClose }) {
  const [t, setT] = useState(() => withDefaults(config?.template));
  const [view, setView] = useState("edit");
  const [sample, setSample] = useState("defective");
  const admins = users.filter(u => u.role === "admin" && u.isActive !== false);
  const [err, setErr] = useState("");
  const [saving, setSaving] = useState(false);
  const set = (k, v) => setT(x => ({ ...x, [k]: v }));

  const sampleReport = {
    issues: ["Pressure out of range", "Humidifier not heating"],
    complaint: "Device turns off suddenly", errorCode: "", includeChecklist: false,
    issuedBy: session.name, issuedAt: new Date().toISOString(),
  };

  const save = async () => {
    setErr(""); setSaving(true);
    try { await api.saveReportTemplate(t, session.id); await onSaved(); onClose(); }
    catch (e) { setErr(friendlyError(e)); }
    finally { setSaving(false); }
  };

  const text = (k, label, area) => (
    <div className="field"><label>{label}</label>
      {area
        ? <textarea value={t[k]} maxLength={1000} onChange={e => set(k, e.target.value)} style={{ minHeight: 80, lineHeight: 1.5 }} />
        : <input value={t[k]} maxLength={200} onChange={e => set(k, e.target.value)} />}
    </div>
  );

  return (
    <Modal title="Report Template" onClose={onClose} wide
      footer={<>
        <button className="btn-ghost" onClick={() => { if (window.confirm("Reset every field to the default wording?")) setT({ ...DEFAULT_TEMPLATE, workingSignatory: t.workingSignatory }); }}>Reset to default</button>
        <button className="btn-ghost" onClick={onClose}>Cancel</button>
        <button className="btn-primary" onClick={save} disabled={saving}><Ic d={D.save} size={13} stroke="#fff" /> {saving ? "Saving…" : "Save template"}</button>
      </>}>
      {err && <div className="alert alert-error"><Ic d={D.close} size={13} />{err}</div>}
      <div className="tab-bar" style={{ marginBottom: 14 }}>
        <button className={"tab-btn" + (view === "edit" ? " active" : "")} onClick={() => setView("edit")}>Wording</button>
        <button className={"tab-btn" + (view === "preview" ? " active" : "")} onClick={() => setView("preview")}>Preview</button>
      </div>

      {view === "edit" && (<>
        {text("title", "Report title")}
        <div className="grid-2">{text("headerAr", "Header — Arabic line")}{text("headerEn", "Header — English line")}</div>
        {text("headerSub", "Header — third line")}
        {text("ownershipNote", "Ownership note (next to DEFECTIVE)")}
        {text("findingsIntro", "Findings — line before the list of issues")}
        {text("footerNote", "Footer note")}
        <SL>Sections</SL>
        <div style={{ display: "flex", gap: 16, flexWrap: "wrap", marginTop: 8 }}>
          {[["showPatient", "Patient information"]].map(([k, l]) => (
            <label key={k} className="checkbox-custom" style={{ fontSize: 12.5 }}>
              <input type="checkbox" checked={!!t[k]} onChange={e => set(k, e.target.checked)} /> {l}
            </label>
          ))}
        </div>
        <p style={{ fontSize: 11.5, color: "var(--text3)", marginTop: 12 }}>
          Changes apply to every report printed from now on, including reports issued earlier.
          Whether the checklist results appear is chosen for each report when it is written.
        </p>

        <div style={{ borderTop: "1px solid var(--border)", margin: "16px 0 12px" }} />
        <SL>Working-device report</SL>
        <p style={{ fontSize: 11.5, color: "var(--text3)", margin: "6px 0 10px" }}>
          Issued automatically for every device whose result is WORKING, with the patient complaint and the checklist results.
        </p>
        {text("workingTitle", "Report title")}
        {text("workingStatement", "Statement under the complaint", true)}
        <div className="field">
          <label>Issued by (administrator)</label>
          <select value={t.workingSignatory?.username || ""}
                  onChange={e => {
                    const u = admins.find(a => a.username === e.target.value);
                    set("workingSignatory", u ? { username: u.username, name: u.name } : null);
                  }}
                  style={!t.workingSignatory ? { borderColor: "var(--orange)" } : undefined}>
            <option value="">Choose an administrator…</option>
            {admins.map(a => <option key={a.username} value={a.username}>{a.name || a.username}</option>)}
          </select>
          <div style={{ fontSize: 11.5, color: "var(--text3)", marginTop: 4 }}>
            Fixed on each report when it is issued. Changing it affects new reports only — earlier reports keep the name they were issued with.
          </div>
        </div>
      </>)}

      {view === "preview" && (<>
        <div style={{ display: "flex", gap: 6, marginBottom: 10 }}>
          {[["defective", "Defective report"], ["working", "Working report"]].map(([k, l]) => (
            <button key={k} className={sample === k ? "btn-primary btn-sm" : "btn-ghost btn-sm"} onClick={() => setSample(k)}>{l}</button>
          ))}
        </div>
        {sample === "defective"
          ? <ReportPreview record={SAMPLE_RECORD} device={{ ...SAMPLE_DEVICE, report: sampleReport }} template={t} report={sampleReport} />
          : <ReportPreview record={SAMPLE_RECORD} device={SAMPLE_DEVICE} template={t}
                           report={{ kind: "working", issuedBy: t.workingSignatory?.name || "—", issuedAt: new Date().toISOString() }} />}
      </>)}
    </Modal>
  );
}

// ── The Defective Review tab ───────────────────────────────────────────
export default function DefectiveSection({ records, stageOf, session, config, reloadConfig, deviceTypes, updateDevice,
                                          users = [], cmActions = [], correctiveAction }) {
  const isAdmin = session.role === "admin";
  const [q, setQ] = useState("");
  const [viewCl, setViewCl] = useState(null);
  const [review, setReview] = useState(null);            // { record, device }
  const [lists, setLists] = useState(false);
  const [tpl, setTpl] = useState(false);

  const list = records.filter(r => {
    if (!q) return true;
    const s = q.toLowerCase();
    return (r.mrn || "").toLowerCase().includes(s) || (r.patientName || "").toLowerCase().includes(s)
        || r.devices.some(d => (d.htmSn || "").toLowerCase().includes(s) || (d.deviceNo || "").toLowerCase().includes(s));
  });

  return (
    <div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, flexWrap: "wrap" }}>
        <SH title="Defective Review" sub={isAdmin
          ? "Repair a defective device (corrective action), or decide: hospital-owned (attach files) or not (issue a report)"
          : "Defective devices waiting for the administrator's decision"} />
        {isAdmin && (
          <div style={{ display: "flex", gap: 8 }}>
            <button className="btn-ghost btn-sm" onClick={() => setLists(true)} disabled={!config || config.missing}>
              <Ic d={D.wrench} size={13} /> Report Issues
            </button>
            <button className="btn-ghost btn-sm" onClick={() => setTpl(true)} disabled={!config || config.missing}>
              <Ic d={D.text} size={13} /> Report Template
            </button>
          </div>
        )}
      </div>

      {isAdmin && config && !config.missing && !config.template?.workingSignatory && (
        <div className="alert alert-warn"><Ic d={D.warn} size={14} />
          Working-device reports have no administrator name yet. Choose one in Report Template → Working-device report.
        </div>
      )}

      {config?.missing && (
        <div className="alert alert-warn"><Ic d={D.warn} size={14} />
          Run schema_hcc_v2.sql in Supabase → SQL Editor to enable reports and attachments.
        </div>
      )}

      <div style={{ marginBottom: 16 }}>
        <SearchBar value={q} onChange={setQ} placeholder="Search by MRN, name, HTM/SN or device no…" />
      </div>

      {list.length === 0 && <Empty label="No defective devices waiting" />}

      {list.map(r => (
        <div key={r.id} className="card">
          <div className="cardhead" style={{ display: "flex", gap: 9, alignItems: "center", flexWrap: "wrap", marginBottom: 6 }}>
            <span style={{ fontFamily: "var(--mono)", fontWeight: 700, color: "var(--green)", fontSize: 14 }}>{r.mrn}</span>
            <span style={{ fontWeight: 600, fontSize: 14 }}>{r.patientName || "—"}</span>
            <span className="info-pill">📅 {fmt(r.entryDate)}</span>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 8 }}>
            {r.devices.filter(d => stageOf(r, d) === "defective_review").map(d => (
              <div key={d.id} className="device-row">
                <div style={{ flex: 1, minWidth: 140 }}>
                  <div style={{ fontFamily: "var(--mono)", fontSize: 13, fontWeight: 600 }}>
                    {d.htmSn} {d.deviceNo && <span className="badge badge-gray" style={{ marginLeft: 4 }}>{d.deviceNo}</span>}
                  </div>
                  <div style={{ fontSize: 12, color: "var(--text3)" }}>{d.deviceType}{d.model ? " · " + d.model : ""}</div>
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
                <span className="badge badge-red">✗ Defective</span>
                {d.checklist && (
                  <button className="btn-ghost btn-sm" onClick={() => setViewCl(d)}><Ic d={D.list} size={12} /> Checklist</button>
                )}
                <span className="info-pill">{fmt(d.inspectionDate)} · {d.inspectedBy}</span>
                {isAdmin ? (
                  <button className="btn-primary btn-sm" disabled={!config || config.missing}
                          onClick={() => setReview({ record: r, device: d })}>
                    <Ic d={D.pencil} size={12} stroke="#fff" /> Review
                  </button>
                ) : (
                  <span className="badge badge-gold">Awaiting admin</span>
                )}
              </div>
            ))}
          </div>
        </div>
      ))}

      {viewCl && <ChecklistViewer record={viewCl} onClose={() => setViewCl(null)} />}
      {review && (
        <DefectiveReviewModal record={review.record} device={review.device} session={session} config={config}
                              cmActions={cmActions}
                              onSave={(patch) => updateDevice(review.record.id, review.device.id, patch)}
                              onCorrective={correctiveAction ? (cm, patch) => correctiveAction(review.record.id, review.device.id, cm, patch) : undefined}
                              onClose={() => setReview(null)} />
      )}
      {lists && <FaultyPartsModal config={config} deviceTypes={deviceTypes} onChanged={reloadConfig} onClose={() => setLists(false)} />}
      {tpl && <TemplateModal config={config} session={session} users={users} onSaved={reloadConfig} onClose={() => setTpl(false)} />}
    </div>
  );
}
