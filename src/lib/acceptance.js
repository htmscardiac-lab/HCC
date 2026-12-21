/**
 * Acceptance module — data layer (schema v13).
 *
 * Kept apart from api.js: Acceptance has its own tables and loads only while
 * its page is open.
 *   acc_procedures → acc_models (+ acc_model_prices, admins only) → acc_devices
 *   acc_test_templates: electrical-safety tests per ACC device type
 *   acc_suppliers: supplier names, added automatically
 */
import { supabase } from "./supabase.js";
import { nameOf } from "./api.js";

const fail = (error) => { if (error) throw error; };
const num = (v) => (v === null || v === undefined || v === "" ? null : Number(v));

// ── mapping ─────────────────────────────────────────────────────────────
const procFrom = (p) => ({
  id: p.id, refNo: p.ref_no || "", supplier: p.supplier,
  knRequired: !!p.kn_required, esaRequired: !!p.esa_required,
  warrantyYears: p.warranty_years, notes: p.notes || "", status: p.status,
  createdBy: nameOf(p.created_by), createdAt: p.created_at,
  closedBy: p.closed_by ? nameOf(p.closed_by) : "", closedAt: p.closed_at,
});
const modelFrom = (m, price) => ({
  id: m.id, procedureId: m.procedure_id, deviceType: m.device_type,
  manufacturer: m.manufacturer, model: m.model, quantity: m.quantity,
  warrantyYears: m.warranty_years, htmFrom: m.htm_from || "", htmTo: m.htm_to || "",
  tests: m.tests || [], sortOrder: m.sort_order,
  unitPrice: price ? price.unit_price : null, totalPrice: price ? price.total_price : null,
  priceBasis: price ? price.price_basis : null,
});
const deviceFrom = (d) => ({
  id: d.id, procedureId: d.procedure_id, modelId: d.model_id,
  htm: d.htm, kn: d.kn || "", serial: d.serial, results: d.results || {},
  note: d.note || "", status: d.status, decisionNote: d.decision_note || "",
  decidedBy: d.decided_by ? nameOf(d.decided_by) : "", decidedAt: d.decided_at,
  createdById: d.created_by, createdBy: nameOf(d.created_by), createdAt: d.created_at,
});

/** Everything the Acceptance page shows. Prices come back only for admins. */
export async function loadAcceptance(isAdmin) {
  const [procs, models, devices, tests, sups, prices] = await Promise.all([
    supabase.from("acc_procedures").select("*").order("created_at", { ascending: false }),
    supabase.from("acc_models").select("*").order("sort_order"),
    supabase.from("acc_devices").select("*").order("created_at"),
    supabase.from("acc_test_templates").select("*").order("sort_order"),
    supabase.from("acc_suppliers").select("*").order("name"),
    isAdmin ? supabase.from("acc_model_prices").select("*") : Promise.resolve({ data: [] }),
  ]);
  [procs, models, devices, tests, sups].forEach(r => fail(r.error));
  const priceBy = new Map((prices.data || []).map(p => [p.model_id, p]));
  const allModels = (models.data || []).map(m => modelFrom(m, priceBy.get(m.id)));
  const allDevices = (devices.data || []).map(deviceFrom);
  const procedures = (procs.data || []).map(p => ({
    ...procFrom(p),
    models: allModels.filter(m => m.procedureId === p.id),
    devices: allDevices.filter(d => d.procedureId === p.id),
  }));
  return {
    procedures,
    tests: (tests.data || []).map(t => ({
      id: t.id, deviceType: t.device_type, name: t.name, kind: t.kind || "range", unit: t.unit || "",
      min: t.min_value, max: t.max_value, sortOrder: t.sort_order,
    })),
    suppliers: (sups.data || []).map(s => s.name),
  };
}

// ── suppliers ───────────────────────────────────────────────────────────
export async function ensureSupplier(name, known) {
  const n = String(name || "").trim();
  if (!n || known.some(k => k.trim().toUpperCase() === n.toUpperCase())) return;
  const { error } = await supabase.from("acc_suppliers").insert({ name: n });
  if (error && error.code !== "23505") throw error;     // someone else just added it
}

// ── procedures ──────────────────────────────────────────────────────────
const modelRow = (procedureId, m, i) => ({
  id: m.id, procedure_id: procedureId, device_type: m.deviceType.trim(),
  manufacturer: m.manufacturer.trim(), model: m.model.trim(), quantity: Number(m.quantity),
  warranty_years: num(m.warrantyYears), htm_from: m.htmFrom.trim() || null, htm_to: m.htmTo.trim() || null,
  tests: m.tests || [], sort_order: i,
});
const priceRow = (m) => ({
  model_id: m.id, unit_price: num(m.unitPrice), total_price: num(m.totalPrice),
  price_basis: m.priceBasis || null,
});

/** Create or update a procedure with its models and prices (admin). */
export async function saveProcedure(p, models, removedModelIds = []) {
  const row = {
    supplier: p.supplier.trim(), kn_required: !!p.knRequired, esa_required: false,
    warranty_years: num(p.warrantyYears), notes: p.notes.trim() || null,
  };
  let id = p.id;
  if (id) {
    const { error } = await supabase.from("acc_procedures").update(row).eq("id", id);
    fail(error);
  } else {
    const { data, error } = await supabase.from("acc_procedures").insert(row).select("id").single();
    fail(error); id = data.id;
  }
  if (removedModelIds.length) {
    const { error } = await supabase.from("acc_models").delete().in("id", removedModelIds);
    fail(error);
  }
  const { error: e1 } = await supabase.from("acc_models").upsert(models.map((m, i) => modelRow(id, m, i)));
  fail(e1);
  const { error: e2 } = await supabase.from("acc_model_prices").upsert(models.map(priceRow));
  fail(e2);
  return id;
}

export async function setProcedureStatus(id, status, userId) {
  const { error } = await supabase.from("acc_procedures").update(status === "closed"
    ? { status, closed_by: userId, closed_at: new Date().toISOString() }
    : { status, closed_by: null, closed_at: null }).eq("id", id);
  fail(error);
}

export async function saveProcedureNotes(id, notes) {
  const { error } = await supabase.from("acc_procedures").update({ notes: notes.trim() || null }).eq("id", id);
  fail(error);
}

export async function deleteProcedure(id) {
  const { error } = await supabase.from("acc_procedures").delete().eq("id", id);
  fail(error);
}

// ── devices ─────────────────────────────────────────────────────────────
const dupMessage = (error) => {
  const m = String(error?.message || "");
  if (error?.code !== "23505") return null;
  if (m.includes("acc_devices_htm_uq")) return "This HTM number is already entered.";
  if (m.includes("acc_devices_sn_uq"))  return "This serial number is already entered.";
  if (m.includes("acc_devices_kn_uq"))  return "This KN number is already entered.";
  return "This device is already entered.";
};
const wrap = (error) => {
  const d = dupMessage(error);
  return d ? new Error(d) : error;
};

export async function addDevice(d) {
  const { error } = await supabase.from("acc_devices").insert({
    id: d.id, procedure_id: d.procedureId, model_id: d.modelId,
    htm: d.htm.trim(), kn: d.kn.trim() || null, serial: d.serial.trim(),
    results: d.results || {}, note: d.note.trim() || null,
  });
  if (error) throw wrap(error);
}

export async function updateDevice(id, patch) {
  const row = {};
  if ("htm" in patch) row.htm = patch.htm.trim();
  if ("kn" in patch) row.kn = patch.kn.trim() || null;
  if ("serial" in patch) row.serial = patch.serial.trim();
  if ("results" in patch) row.results = patch.results;
  if ("note" in patch) row.note = patch.note.trim() || null;
  if ("status" in patch) row.status = patch.status;
  if ("decisionNote" in patch) row.decision_note = patch.decisionNote.trim() || null;
  if ("decidedBy" in patch) { row.decided_by = patch.decidedBy; row.decided_at = patch.decidedBy ? new Date().toISOString() : null; }
  const { error } = await supabase.from("acc_devices").update(row).eq("id", id);
  if (error) throw wrap(error);
}

export async function deleteDevice(id) {
  const { error } = await supabase.from("acc_devices").delete().eq("id", id);
  fail(error);
}

/**
 * Other procedures may already hold a number: the database refuses those too,
 * but checking first gives the engineer the reason straight away.
 */
export async function numberTaken(field, value, exceptId) {
  const v = String(value || "").trim();
  if (!v) return false;
  const col = { htm: "htm", kn: "kn", serial: "serial" }[field];
  const { data, error } = await supabase.from("acc_devices").select("id, status, " + col).ilike(col, v).neq("status", "rejected");
  fail(error);
  return (data || []).some(r => r.id !== exceptId && String(r[col]).trim().toUpperCase() === v.toUpperCase());
}

// ── test templates (admin) ──────────────────────────────────────────────
export async function saveTestTemplates(deviceType, tests) {
  const { error: e1 } = await supabase.from("acc_test_templates").delete().eq("device_type", deviceType);
  fail(e1);
  if (!tests.length) return;
  const { error } = await supabase.from("acc_test_templates").insert(tests.map((t, i) => ({
    device_type: deviceType, name: t.name.trim(), kind: t.kind === "pass_fail" ? "pass_fail" : "range",
    unit: t.kind === "pass_fail" ? null : (t.unit || "").trim() || null,
    min_value: t.kind === "pass_fail" ? null : num(t.min), max_value: t.kind === "pass_fail" ? null : num(t.max), sort_order: i,
  })));
  fail(error);
}

// ── rules shared by the screens ─────────────────────────────────────────
/** Two kinds of test, as in the checklists: a measured value with limits, or Pass / Fail. */
export const isPassFail = (t) => t?.kind === "pass_fail";
export const showValue = (t, v) => (isPassFail(t) ? (v === "pass" ? "Pass" : v === "fail" ? "Fail" : "") : (v ?? ""));

/** A reading outside its limits, or a Fail. Empty readings are not judged here. */
export const outOfRange = (test, value) => {
  if (value === "" || value === null || value === undefined) return false;
  if (isPassFail(test)) return value === "fail";
  const v = Number(value);
  if (Number.isNaN(v)) return true;
  if (test.min !== null && test.min !== undefined && test.min !== "" && v < Number(test.min)) return true;
  if (test.max !== null && test.max !== undefined && test.max !== "" && v > Number(test.max)) return true;
  return false;
};

/** HTM outside the model's range. Compares numerically when both ends and the value are numbers. */
export const htmOutOfRange = (model, htm) => {
  const lo = (model.htmFrom || "").trim(), hi = (model.htmTo || "").trim(), v = String(htm || "").trim();
  if (!v || (!lo && !hi)) return false;
  const digits = (s) => (/^\d+$/.test(s) ? Number(s) : null);
  const [nl, nh, nv] = [digits(lo), digits(hi), digits(v)];
  if (nv !== null && (lo === "" || nl !== null) && (hi === "" || nh !== null)) {
    return (nl !== null && nv < nl) || (nh !== null && nv > nh);
  }
  const cmp = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
  return (lo && cmp(v, lo) < 0) || (hi && cmp(v, hi) > 0);
};

/** What is wrong with a device, for the red marks and the admin alert. */
export const deviceFlags = (proc, model, d) => {
  const f = [];
  if (htmOutOfRange(model, d.htm)) f.push(`HTM outside ${model.htmFrom || "…"}–${model.htmTo || "…"}`);
  for (const t of model.tests || []) {
    const v = d.results?.[t.id];
    if (v === "" || v === undefined || v === null) f.push(`${t.name}: no result`);
    else if (isPassFail(t) && v === "fail") f.push(`${t.name}: Fail`);
    else if (outOfRange(t, v)) f.push(`${t.name}: ${v}${t.unit ? " " + t.unit : ""} (limit ${limitText(t)})`);
  }
  return f;
};

export const limitText = (t) => {
  if (isPassFail(t)) return "Pass / Fail";
  const u = t.unit ? " " + t.unit : "";
  const has = (x) => x !== null && x !== undefined && x !== "";
  if (has(t.min) && has(t.max)) return `${t.min}–${t.max}${u}`;
  if (has(t.max)) return `≤ ${t.max}${u}`;
  if (has(t.min)) return `≥ ${t.min}${u}`;
  return "no limit";
};

/** Price of one unit and of the model's whole quantity, from whichever was entered. */
export const prices = (m) => {
  const q = Number(m.quantity) || 0;
  const u = num(m.unitPrice), t = num(m.totalPrice);
  if (m.priceBasis === "total" && t !== null) return { unit: q ? t / q : null, total: t };
  if (u !== null) return { unit: u, total: q ? u * q : null };
  if (t !== null) return { unit: q ? t / q : null, total: t };
  return { unit: null, total: null };
};

/** Warranty end date: acceptance date + the model's (or procedure's) years. */
export const warrantyEnd = (proc, model, acceptedAt) => {
  const y = num(model.warrantyYears ?? null) ?? num(proc.warrantyYears ?? null);
  if (y === null || !acceptedAt) return null;
  const d = new Date(acceptedAt);
  const whole = Math.floor(y), months = Math.round((y - whole) * 12);
  d.setFullYear(d.getFullYear() + whole);
  d.setMonth(d.getMonth() + months);
  return d.toISOString();
};
