import React, { useState, useMemo, useRef, useEffect } from "react";
import * as XLSX from "xlsx";
import { Ic, D, uid, Modal, Empty, SH, SL } from "../lib/utils.jsx";
import { friendlyError } from "../lib/supabase.js";
import { saveTestTemplates, limitText } from "../lib/acceptance.js";

/**
 * Acceptance test templates, one list per device type. Each test is either
 * a measured value with limits (Range) or Pass / Fail — as in the checklists
 * of the other modules. A new procedure copies the list of each model's type;
 * the copy can be changed for that procedure only, so editing a template
 * never changes procedures already opened.
 *
 * Excel import: one sheet, columns Device Type | Test | Type | Unit | Min | Max.
 * Type is "Range" or "Pass/Fail"; when it is missing, a row without limits
 * is Pass / Fail. Several device types can be in one file; each type found
 * replaces that type's list after a preview.
 */

/** Phone-size screen (iPhone, Honeywell CT30P). */
export function useNarrow(px = 720) {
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

export const blankTest = () => ({ id: uid(), name: "", kind: "range", unit: "", min: "", max: "" });

/**
 * Rows of tests to edit: name, type, unit and limits. On a phone each test
 * becomes a small card so nothing is squeezed.
 */
export function TestRowsEditor({ rows, onChange, reorder = true }) {
  const narrow = useNarrow();
  const set = (i, k, v) => onChange(rows.map((r, j) => j === i ? { ...r, [k]: v } : r));
  const move = (i, d) => { const n = [...rows]; const [x] = n.splice(i, 1); n.splice(i + d, 0, x); onChange(n); };
  const actions = (i) => (
    <div style={{ display: "flex", gap: 4, justifyContent: "flex-end" }}>
      {reorder && <button className="btn-ghost btn-sm" disabled={i === 0} onClick={() => move(i, -1)} title="Move up">↑</button>}
      {reorder && <button className="btn-ghost btn-sm" disabled={i === rows.length - 1} onClick={() => move(i, 1)} title="Move down">↓</button>}
      <button className="btn-danger btn-sm" onClick={() => onChange(rows.filter((_, j) => j !== i))} title="Remove"><Ic d={D.trash} size={11} /></button>
    </div>
  );
  const kindSel = (r, i) => (
    <select value={r.kind || "range"} onChange={e => set(i, "kind", e.target.value)}>
      <option value="range">Range</option>
      <option value="pass_fail">Pass / Fail</option>
    </select>
  );
  const pf = (r) => r.kind === "pass_fail";

  if (narrow) {
    return (
      <div>
        {rows.map((r, i) => (
          <div key={r.id} style={{ border: "1px solid var(--border)", borderRadius: 10, padding: 10, marginBottom: 8, background: "var(--surface)" }}>
            <div style={{ display: "flex", gap: 6, alignItems: "center", marginBottom: 6 }}>
              <span style={{ fontSize: 12, fontWeight: 700, color: "var(--text3)", minWidth: 18 }}>{i + 1}</span>
              <input value={r.name} maxLength={120} placeholder="Test name" onChange={e => set(i, "name", e.target.value)} style={{ flex: 1 }} />
            </div>
            <div style={{ display: "grid", gridTemplateColumns: pf(r) ? "1fr" : "1.3fr 1fr 1fr 1fr", gap: 6 }}>
              {kindSel(r, i)}
              {!pf(r) && <input value={r.unit} maxLength={20} placeholder="Unit" onChange={e => set(i, "unit", e.target.value)} />}
              {!pf(r) && <input value={r.min ?? ""} inputMode="decimal" placeholder="Min" onChange={e => set(i, "min", e.target.value)} />}
              {!pf(r) && <input value={r.max ?? ""} inputMode="decimal" placeholder="Max" onChange={e => set(i, "max", e.target.value)} />}
            </div>
            <div style={{ marginTop: 6 }}>{actions(i)}</div>
          </div>
        ))}
        <button className="btn-ghost btn-sm" onClick={() => onChange([...rows, blankTest()])}><Ic d={D.plus} size={11} /> Add test</button>
      </div>
    );
  }

  const cols = "2.4fr 1.1fr 0.9fr 0.9fr 0.9fr auto";
  return (
    <div>
      <div style={{ display: "grid", gridTemplateColumns: cols, gap: 6, fontSize: 11.5, color: "var(--text3)", fontWeight: 700 }}>
        <span>Test</span><span>Type</span><span>Unit</span><span>Min</span><span>Max</span><span />
      </div>
      {rows.map((r, i) => (
        <div key={r.id} style={{ display: "grid", gridTemplateColumns: cols, gap: 6, marginTop: 6, alignItems: "center" }}>
          <input value={r.name} maxLength={120} placeholder="e.g. Protective earth resistance" onChange={e => set(i, "name", e.target.value)} />
          {kindSel(r, i)}
          {pf(r) ? <span style={{ gridColumn: "span 3", fontSize: 12, color: "var(--text3)" }}>The engineer chooses Pass or Fail</span> : (<>
            <input value={r.unit} maxLength={20} placeholder="Ω, µA, %…" onChange={e => set(i, "unit", e.target.value)} />
            <input value={r.min ?? ""} inputMode="decimal" onChange={e => set(i, "min", e.target.value)} />
            <input value={r.max ?? ""} inputMode="decimal" onChange={e => set(i, "max", e.target.value)} />
          </>)}
          {actions(i)}
        </div>
      ))}
      <button className="btn-ghost btn-sm" style={{ marginTop: 10 }} onClick={() => onChange([...rows, blankTest()])}>
        <Ic d={D.plus} size={11} /> Add test
      </button>
    </div>
  );
}

/** Problems with a list of tests, or "". */
export function testsProblem(rows) {
  if (rows.some(r => !String(r.name || "").trim())) return "Every test needs a name.";
  if (rows.some(r => r.kind !== "pass_fail" && [r.min, r.max].some(v => String(v ?? "").trim() !== "" && Number.isNaN(Number(v)))))
    return "Limits must be numbers.";
  return "";
}

export default function AccTestTemplates({ tests, deviceTypes, setDeviceTypes, reload }) {
  const narrow = useNarrow();
  const types = useMemo(() => [...new Set([...deviceTypes, ...tests.map(t => t.deviceType)])].sort(), [deviceTypes, tests]);
  const [sel, setSel] = useState(types[0] || "");
  const [editing, setEditing] = useState(null);       // { type, rows }
  const [importing, setImporting] = useState(null);   // { [type]: rows }
  const [newType, setNewType] = useState("");
  const [err, setErr] = useState("");
  const file = useRef(null);

  const rowsOf = (type) => tests.filter(t => t.deviceType === type)
    .map(t => ({ id: t.id, name: t.name, kind: t.kind || "range", unit: t.unit, min: t.min ?? "", max: t.max ?? "" }));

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
        const type = String(key(r, ["device type", "device"])).trim();
        const name = String(key(r, ["test", "test name", "name"])).trim();
        if (!type && !name) return;
        if (!type || !name) { bad.push(i + 2); return; }
        const n = (v) => (v === "" || v === null ? "" : Number(v));
        const min = n(key(r, ["min", "minimum", "lower"])), max = n(key(r, ["max", "maximum", "upper"]));
        const kindRaw = String(key(r, ["type", "kind", "test type"])).trim().toLowerCase().replace(/[\s/_-]/g, "");
        const kind = kindRaw === "passfail" || kindRaw === "pf" ? "pass_fail"
          : kindRaw === "range" || kindRaw === "value" || kindRaw === "number" ? "range"
          : (min === "" && max === "" ? "pass_fail" : "range");
        if (kind === "range" && (Number.isNaN(min) || Number.isNaN(max))) { bad.push(i + 2); return; }
        (byType[type] ||= []).push({ id: uid(), name, kind, unit: kind === "range" ? String(key(r, ["unit", "units"])).trim() : "",
          min: kind === "range" ? min : "", max: kind === "range" ? max : "" });
      });
      if (bad.length) { setErr(`Rows ${bad.join(", ")} are missing the device type or test name, or have a limit that is not a number.`); return; }
      if (!Object.keys(byType).length) { setErr("No tests found. Use the columns Device Type, Test, Type, Unit, Min, Max."); return; }
      setImporting(byType);
    } catch (e) { setErr("Could not read the file: " + (e.message || e)); }
  };

  const downloadTemplate = () => {
    const ws = XLSX.utils.aoa_to_sheet([
      ["Device Type", "Test", "Type", "Unit", "Min", "Max"],
      ["ECG", "Protective earth resistance", "Range", "Ω", "", 0.2],
      ["ECG", "Earth leakage current", "Range", "µA", "", 500],
      ["ECG", "Visual inspection", "Pass/Fail", "", "", ""],
      ["Oxygen Concentrator", "O2 concentration", "Range", "%", 90, ""],
      ["Oxygen Concentrator", "Alarm test", "Pass/Fail", "", "", ""],
    ]);
    ws["!cols"] = [{ wch: 22 }, { wch: 32 }, { wch: 11 }, { wch: 8 }, { wch: 8 }, { wch: 8 }];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Tests");
    XLSX.writeFile(wb, "Acceptance_Test_Templates.xlsx");
  };

  const list = rowsOf(sel);
  const typeButtons = types.map(t => {
    const n = tests.filter(x => x.deviceType === t).length;
    return (
      <button key={t} onClick={() => setSel(t)} className={t === sel ? "btn-primary btn-sm" : "btn-ghost btn-sm"}
              style={narrow ? { flex: "0 0 auto" } : { width: "100%", justifyContent: "space-between", marginBottom: 4 }}>
        <span>{t}</span><span style={{ opacity: .8, marginLeft: 8 }}>{n || "—"}</span>
      </button>
    );
  });
  const newTypeBox = (
    <div style={{ display: "flex", gap: 4, marginTop: narrow ? 8 : 8 }}>
      <input value={newType} maxLength={100} placeholder="New device type" onChange={e => setNewType(e.target.value)}
             onKeyDown={e => { if (e.key === "Enter") addType(); }} style={{ flex: 1, minWidth: 0 }} />
      <button className="btn-ghost btn-sm" onClick={addType} title="Add device type"><Ic d={D.plus} size={12} /></button>
    </div>
  );

  return (
    <div>
      <SH title="Test Templates" sub="The acceptance tests for each device type — a measured value with limits, or Pass / Fail. New procedures copy them." />
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 12 }}>
        <button className="btn-ghost btn-sm" onClick={downloadTemplate} style={narrow ? { flex: 1, justifyContent: "center" } : undefined}>
          <Ic d={D.excel} size={12} /> Excel template</button>
        <button className="btn-gold btn-sm" onClick={() => file.current?.click()} style={narrow ? { flex: 1, justifyContent: "center" } : undefined}>
          <Ic d={D.excel} size={12} stroke="#fff" /> Import from Excel</button>
        <input ref={file} type="file" accept=".xlsx,.xls,.csv" style={{ display: "none" }}
               onChange={e => { const f = e.target.files?.[0]; e.target.value = ""; if (f) readExcel(f); }} />
      </div>
      {err && <div className="alert alert-error"><Ic d={D.warn} size={14} />{err}</div>}

      <div style={narrow ? {} : { display: "grid", gridTemplateColumns: "minmax(200px, 260px) 1fr", gap: 14, alignItems: "start" }}>
        <div className="card" style={{ padding: 10, marginBottom: narrow ? 12 : 0 }}>
          <div style={narrow ? { display: "flex", gap: 6, overflowX: "auto", paddingBottom: 2 } : undefined}>{typeButtons}</div>
          {newTypeBox}
        </div>

        <div className="card" style={{ padding: 14 }}>
          {!sel ? <Empty label="Add a device type to start" /> : (<>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, marginBottom: 8 }}>
              <div style={{ fontWeight: 800, fontSize: 15, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" }}>{sel}</div>
              <button className="btn-primary btn-sm" onClick={() => setEditing({ type: sel, rows: list })} style={{ flex: "0 0 auto" }}>
                <Ic d={D.pencil} size={12} stroke="#fff" /> Edit tests</button>
            </div>
            {!list.length ? <Empty label="No tests for this type yet" /> : (
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
                <thead><tr>{["#", "Test", "Limit"].map(h => <th key={h} style={{ textAlign: "left", padding: "6px 8px", fontSize: 11.5, color: "var(--text3)", borderBottom: "1px solid var(--border)" }}>{h}</th>)}</tr></thead>
                <tbody>{list.map((t, i) => (
                  <tr key={t.id}><td style={{ padding: "6px 8px", width: 24 }}>{i + 1}</td><td style={{ padding: "6px 8px", fontWeight: 600 }}>{t.name}</td>
                    <td style={{ padding: "6px 8px", fontFamily: "var(--mono)", whiteSpace: "nowrap" }}>{limitText(t)}</td></tr>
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
  const [rows, setRows] = useState(initial.length ? initial : [blankTest()]);
  const [err, setErr] = useState("");
  const [saving, setSaving] = useState(false);
  const save = async () => {
    setErr("");
    const used = rows.filter(r => r.name.trim() || String(r.min ?? "").trim() || String(r.max ?? "").trim() || (r.unit || "").trim());
    const p = testsProblem(used);
    if (p) return setErr(p);
    setSaving(true);
    try { await saveTestTemplates(type, used); await onSaved(); }
    catch (e) { setErr(friendlyError(e)); }
    finally { setSaving(false); }
  };
  return (
    <Modal wide title={`Tests — ${type}`} onClose={onClose}
      footer={<><button className="btn-ghost" onClick={onClose}>Cancel</button>
        <button className="btn-primary" onClick={save} disabled={saving}>{saving ? "Saving…" : "Save template"}</button></>}>
      <p style={{ fontSize: 12.5, color: "var(--text3)", marginTop: 0 }}>
        Range: the engineer types the value — leave Min or Max empty when there is only one limit. Pass / Fail: the engineer chooses.
        Changes apply to procedures opened from now on.
      </p>
      {err && <div className="alert alert-error"><Ic d={D.close} size={13} />{err}</div>}
      <TestRowsEditor rows={rows} onChange={setRows} />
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
