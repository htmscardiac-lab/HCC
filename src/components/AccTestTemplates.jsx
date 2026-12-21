import React, { useState, useMemo, useRef } from "react";
import * as XLSX from "xlsx";
import { Ic, D, uid, Modal, Empty, SH, SL } from "../lib/utils.jsx";
import { friendlyError } from "../lib/supabase.js";
import { saveTestTemplates, limitText } from "../lib/acceptance.js";

/**
 * Electrical-safety test templates for Acceptance, one list per device type.
 * A new procedure copies the list of each model's type; the copy can be
 * changed for that procedure only, so editing a template never changes
 * procedures already opened.
 *
 * Excel import: one sheet, columns Device Type | Test | Unit | Min | Max.
 * Several device types can be in the same file; each type found replaces
 * that type's list after a preview.
 */
export default function AccTestTemplates({ tests, deviceTypes, setDeviceTypes, reload }) {
  const types = useMemo(() => [...new Set([...deviceTypes, ...tests.map(t => t.deviceType)])].sort(), [deviceTypes, tests]);
  const [sel, setSel] = useState(types[0] || "");
  const [editing, setEditing] = useState(null);       // { type, rows }
  const [importing, setImporting] = useState(null);   // { [type]: rows }
  const [newType, setNewType] = useState("");
  const [err, setErr] = useState("");
  const file = useRef(null);

  const rowsOf = (type) => tests.filter(t => t.deviceType === type)
    .map(t => ({ id: t.id, name: t.name, unit: t.unit, min: t.min ?? "", max: t.max ?? "" }));

  const addType = () => {
    const n = newType.trim();
    if (!n) return;
    if (!types.some(t => t.toUpperCase() === n.toUpperCase())) setDeviceTypes?.(d => ({ ...d, ACC: [...(d.ACC || []), n] }));
    setSel(n); setNewType(""); setEditing({ type: n, rows: rowsOf(n) });
  };

  const readExcel = async (f) => {
    setErr("");
    try {
      const wb = XLSX.read(await f.arrayBuffer());
      const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: "" });
      const key = (r, names) => { const k = Object.keys(r).find(k => names.includes(k.trim().toLowerCase())); return k ? r[k] : ""; };
      const byType = {};
      const bad = [];
      rows.forEach((r, i) => {
        const type = String(key(r, ["device type", "type", "device"])).trim();
        const name = String(key(r, ["test", "test name", "name"])).trim();
        if (!type && !name) return;
        if (!type || !name) { bad.push(i + 2); return; }
        const n = (v) => (v === "" || v === null ? "" : Number(v));
        const min = n(key(r, ["min", "minimum", "lower"])), max = n(key(r, ["max", "maximum", "upper"]));
        if (Number.isNaN(min) || Number.isNaN(max)) { bad.push(i + 2); return; }
        (byType[type] ||= []).push({ id: uid(), name, unit: String(key(r, ["unit", "units"])).trim(), min, max });
      });
      if (bad.length) { setErr(`Rows ${bad.join(", ")} are missing the device type or test name, or have a limit that is not a number.`); return; }
      if (!Object.keys(byType).length) { setErr("No tests found. Use the columns Device Type, Test, Unit, Min, Max."); return; }
      setImporting(byType);
    } catch (e) { setErr("Could not read the file: " + (e.message || e)); }
  };

  const downloadTemplate = () => {
    const ws = XLSX.utils.aoa_to_sheet([
      ["Device Type", "Test", "Unit", "Min", "Max"],
      ["ECG", "Protective earth resistance", "Ω", "", 0.2],
      ["ECG", "Earth leakage current", "µA", "", 500],
      ["ECG", "Patient leakage current", "µA", "", 10],
      ["Patient Monitor", "Protective earth resistance", "Ω", "", 0.2],
      ["Patient Monitor", "Enclosure leakage current", "µA", "", 100],
    ]);
    ws["!cols"] = [{ wch: 20 }, { wch: 32 }, { wch: 8 }, { wch: 8 }, { wch: 8 }];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Tests");
    XLSX.writeFile(wb, "Acceptance_Test_Templates.xlsx");
  };

  const list = rowsOf(sel);
  return (
    <div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 10, flexWrap: "wrap" }}>
        <SH title="Electrical Safety Test Templates" sub="The tests and limits for each device type — new procedures copy them" />
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          <button className="btn-ghost btn-sm" onClick={downloadTemplate}><Ic d={D.excel} size={12} /> Download Excel template</button>
          <button className="btn-gold btn-sm" onClick={() => file.current?.click()}><Ic d={D.excel} size={12} stroke="#fff" /> Import from Excel</button>
          <input ref={file} type="file" accept=".xlsx,.xls,.csv" style={{ display: "none" }}
                 onChange={e => { const f = e.target.files?.[0]; e.target.value = ""; if (f) readExcel(f); }} />
        </div>
      </div>
      {err && <div className="alert alert-error"><Ic d={D.warn} size={14} />{err}</div>}

      <div style={{ display: "grid", gridTemplateColumns: "minmax(200px, 260px) 1fr", gap: 14, alignItems: "start" }}>
        <div className="card" style={{ padding: 10 }}>
          {types.map(t => {
            const n = tests.filter(x => x.deviceType === t).length;
            return (
              <button key={t} onClick={() => setSel(t)} className={t === sel ? "btn-primary btn-sm" : "btn-ghost btn-sm"}
                      style={{ width: "100%", justifyContent: "space-between", marginBottom: 4 }}>
                <span>{t}</span><span style={{ opacity: .8 }}>{n || "—"}</span>
              </button>
            );
          })}
          <div style={{ display: "flex", gap: 4, marginTop: 8 }}>
            <input value={newType} maxLength={100} placeholder="New device type" onChange={e => setNewType(e.target.value)}
                   onKeyDown={e => { if (e.key === "Enter") addType(); }} />
            <button className="btn-ghost btn-sm" onClick={addType}><Ic d={D.plus} size={12} /></button>
          </div>
        </div>

        <div className="card" style={{ padding: 14 }}>
          {!sel ? <Empty label="Add a device type to start" /> : (<>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
              <SL>{sel}</SL>
              <button className="btn-primary btn-sm" onClick={() => setEditing({ type: sel, rows: list })}><Ic d={D.pencil} size={12} stroke="#fff" /> Edit tests</button>
            </div>
            {!list.length ? <Empty label="No tests for this type yet" /> : (
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
                <thead><tr>{["#", "Test", "Limit"].map(h => <th key={h} style={{ textAlign: "left", padding: "6px 8px", fontSize: 11.5, color: "var(--text3)", borderBottom: "1px solid var(--border)" }}>{h}</th>)}</tr></thead>
                <tbody>{list.map((t, i) => (
                  <tr key={t.id}><td style={{ padding: "6px 8px" }}>{i + 1}</td><td style={{ padding: "6px 8px", fontWeight: 600 }}>{t.name}</td>
                    <td style={{ padding: "6px 8px", fontFamily: "var(--mono)" }}>{limitText(t)}</td></tr>
                ))}</tbody>
              </table>
            )}
          </>)}
        </div>
      </div>

      {editing && <EditTests {...editing} onClose={() => setEditing(null)}
                             onSaved={async () => { setEditing(null); await reload(); }} />}
      {importing && <ImportPreview byType={importing} existing={tests} onClose={() => setImporting(null)}
                                   onSaved={async (typesSaved) => {
                                     const missing = typesSaved.filter(t => !deviceTypes.some(d => d.toUpperCase() === t.toUpperCase()));
                                     if (missing.length) setDeviceTypes?.(d => ({ ...d, ACC: [...(d.ACC || []), ...missing] }));
                                     setImporting(null); await reload();
                                   }} />}
    </div>
  );
}

function EditTests({ type, rows: initial, onClose, onSaved }) {
  const [rows, setRows] = useState(initial.length ? initial : [{ id: uid(), name: "", unit: "", min: "", max: "" }]);
  const [err, setErr] = useState("");
  const [saving, setSaving] = useState(false);
  const set = (i, k, v) => setRows(rs => rs.map((r, j) => j === i ? { ...r, [k]: v } : r));
  const move = (i, d) => setRows(rs => { const n = [...rs]; const [x] = n.splice(i, 1); n.splice(i + d, 0, x); return n; });
  const save = async () => {
    setErr("");
    const used = rows.filter(r => r.name.trim() || String(r.min).trim() || String(r.max).trim() || r.unit.trim());
    if (used.some(r => !r.name.trim())) return setErr("Every test needs a name.");
    if (used.some(r => [r.min, r.max].some(v => String(v).trim() !== "" && Number.isNaN(Number(v))))) return setErr("Limits must be numbers.");
    setSaving(true);
    try { await saveTestTemplates(type, used); await onSaved(); }
    catch (e) { setErr(friendlyError(e)); }
    finally { setSaving(false); }
  };
  return (
    <Modal wide title={`Tests — ${type}`} onClose={onClose}
      footer={<><button className="btn-ghost" onClick={onClose}>Cancel</button>
        <button className="btn-primary" onClick={save} disabled={saving}>{saving ? "Saving…" : "Save template"}</button></>}>
      <p style={{ fontSize: 12.5, color: "var(--text3)", marginTop: 0 }}>Leave Min or Max empty when the test has only one limit. Changes apply to procedures opened from now on.</p>
      {err && <div className="alert alert-error"><Ic d={D.close} size={13} />{err}</div>}
      <div style={{ display: "grid", gridTemplateColumns: "2.4fr 1fr 1fr 1fr auto", gap: 6, fontSize: 11.5, color: "var(--text3)", fontWeight: 700 }}>
        <span>Test</span><span>Unit</span><span>Min</span><span>Max</span><span />
      </div>
      {rows.map((r, i) => (
        <div key={r.id} style={{ display: "grid", gridTemplateColumns: "2.4fr 1fr 1fr 1fr auto", gap: 6, marginTop: 6 }}>
          <input value={r.name} maxLength={120} placeholder="e.g. Protective earth resistance" onChange={e => set(i, "name", e.target.value)} />
          <input value={r.unit} maxLength={20} placeholder="Ω, µA…" onChange={e => set(i, "unit", e.target.value)} />
          <input value={r.min} inputMode="decimal" onChange={e => set(i, "min", e.target.value)} />
          <input value={r.max} inputMode="decimal" onChange={e => set(i, "max", e.target.value)} />
          <div style={{ display: "flex", gap: 3 }}>
            <button className="btn-ghost btn-sm" disabled={i === 0} onClick={() => move(i, -1)}>↑</button>
            <button className="btn-ghost btn-sm" disabled={i === rows.length - 1} onClick={() => move(i, 1)}>↓</button>
            <button className="btn-danger btn-sm" onClick={() => setRows(rs => rs.filter((_, j) => j !== i))}><Ic d={D.trash} size={11} /></button>
          </div>
        </div>
      ))}
      <button className="btn-ghost btn-sm" style={{ marginTop: 10 }} onClick={() => setRows(rs => [...rs, { id: uid(), name: "", unit: "", min: "", max: "" }])}>
        <Ic d={D.plus} size={11} /> Add test
      </button>
    </Modal>
  );
}

function ImportPreview({ byType, existing, onClose, onSaved }) {
  const [err, setErr] = useState("");
  const [saving, setSaving] = useState(false);
  const types = Object.keys(byType);
  const save = async () => {
    setSaving(true); setErr("");
    try { for (const t of types) await saveTestTemplates(t, byType[t]); await onSaved(types); }
    catch (e) { setErr(friendlyError(e)); }
    finally { setSaving(false); }
  };
  return (
    <Modal wide title="Import test templates" onClose={onClose}
      footer={<><button className="btn-ghost" onClick={onClose}>Cancel</button>
        <button className="btn-primary" onClick={save} disabled={saving}>{saving ? "Importing…" : `Import ${types.length} device type${types.length === 1 ? "" : "s"}`}</button></>}>
      {err && <div className="alert alert-error"><Ic d={D.close} size={13} />{err}</div>}
      <p style={{ fontSize: 12.5, color: "var(--text3)", marginTop: 0 }}>Each type below replaces its current list. Types not in the file are not changed.</p>
      {types.map(t => {
        const had = existing.filter(x => x.deviceType === t).length;
        return (
          <div key={t} style={{ marginBottom: 12 }}>
            <div style={{ fontWeight: 700, fontSize: 13.5 }}>{t} <span style={{ fontWeight: 400, color: had ? "var(--orange)" : "var(--green)", fontSize: 12 }}>
              {had ? `replaces ${had} existing test${had === 1 ? "" : "s"}` : "new"}</span></div>
            {byType[t].map((r, i) => (
              <div key={r.id} style={{ fontSize: 12.5, color: "var(--text2)", paddingLeft: 10 }}>{i + 1}. {r.name} — {limitText(r)}</div>
            ))}
          </div>
        );
      })}
    </Modal>
  );
}
