import * as XLSX from "xlsx";
import { prices, warrantyEnd, deviceFlags, limitText } from "./acceptance.js";

/**
 * One acceptance procedure → Excel:
 *   Summary          procedure details and one line per model (qty, accepted,
 *                    rejected, unit price, total, warranty)
 *   <one per model>  accepted devices: #, HTM, KN, Serial, test readings,
 *                    warranty end, note, entered by / at
 *   Rejected         rejected devices with the reason (when there are any)
 */
const d10 = (iso) => (iso ? new Date(iso).toLocaleDateString("en-GB") : "");
const money = (v) => (v === null || v === undefined ? "" : Math.round(Number(v) * 100) / 100);
const width = (rows) => {
  const w = [];
  rows.forEach(r => r.forEach((c, i) => { w[i] = Math.max(w[i] || 8, Math.min(50, String(c ?? "").length + 2)); }));
  return w.map(wch => ({ wch }));
};
const sheetName = (s, used) => {
  let base = String(s).replace(/[\\/?*[\]:]/g, " ").slice(0, 28).trim() || "Model";
  let n = base, i = 2;
  while (used.has(n.toUpperCase())) n = `${base.slice(0, 25)} ${i++}`;
  used.add(n.toUpperCase());
  return n;
};

export function exportAcceptance(proc) {
  const wb = XLSX.utils.book_new();
  const used = new Set(["SUMMARY", "REJECTED"]);
  const live = (m) => proc.devices.filter(d => d.modelId === m.id && d.status !== "rejected");

  const summary = [
    ["Acceptance procedure", proc.refNo],
    ["Supplier", proc.supplier],
    ["Status", proc.status === "closed" ? `Closed ${d10(proc.closedAt)} by ${proc.closedBy}` : "Open"],
    ["Opened", `${d10(proc.createdAt)} by ${proc.createdBy}`],
    ["KN required", proc.knRequired ? "Yes" : "No"],
    ["Electrical safety tests", proc.esaRequired ? "Yes" : "No"],
    ["Warranty (years)", proc.warrantyYears ?? ""],
    ["Notes", proc.notes || ""],
    [],
    ["Device type", "Manufacturer", "Model", "Expected qty", "Received", "Rejected", "Unit price (SAR)", "Total price (SAR)", "Warranty (years)", "HTM range"],
  ];
  let totQ = 0, totA = 0, totR = 0, totP = 0, anyPrice = false;
  proc.models.forEach(m => {
    const p = prices(m);
    const a = live(m).length, r = proc.devices.filter(d => d.modelId === m.id && d.status === "rejected").length;
    totQ += Number(m.quantity) || 0; totA += a; totR += r;
    if (p.total !== null) { totP += p.total; anyPrice = true; }
    summary.push([m.deviceType, m.manufacturer, m.model, Number(m.quantity), a, r, money(p.unit), money(p.total),
      m.warrantyYears ?? proc.warrantyYears ?? "", (m.htmFrom || m.htmTo) ? `${m.htmFrom || "…"} – ${m.htmTo || "…"}` : ""]);
  });
  summary.push(["Total", "", "", totQ, totA, totR, "", anyPrice ? money(totP) : "", "", ""]);
  const ws = XLSX.utils.aoa_to_sheet(summary);
  ws["!cols"] = width(summary);
  XLSX.utils.book_append_sheet(wb, ws, "Summary");

  proc.models.forEach(m => {
    const tests = proc.esaRequired ? m.tests : [];
    const head = ["#", "HTM Number", ...(proc.knRequired ? ["KN Number"] : []), "Serial Number",
      ...tests.map(t => `${t.name}${t.unit ? ` (${t.unit})` : ""} [${limitText(t)}]`),
      "Warranty ends", "Status", "Note", "Entered by", "Entered on"];
    const rows = [[`${m.deviceType} — ${m.manufacturer} ${m.model}`], [], head];
    live(m).forEach((d, i) => {
      const flags = deviceFlags(proc, m, d);
      rows.push([i + 1, d.htm, ...(proc.knRequired ? [d.kn] : []), d.serial,
        ...tests.map(t => d.results?.[t.id] ?? ""),
        d10(warrantyEnd(proc, m, d.createdAt)),
        d.status === "accepted" ? `Accepted by ${d.decidedBy}${d.decisionNote ? " — " + d.decisionNote : ""}` : flags.length ? "Needs decision: " + flags.join("; ") : "OK",
        d.note, d.createdBy, d10(d.createdAt)]);
    });
    const s = XLSX.utils.aoa_to_sheet(rows);
    s["!cols"] = width(rows.slice(2));
    XLSX.utils.book_append_sheet(wb, s, sheetName(`${m.manufacturer} ${m.model}`, used));
  });

  const rejected = proc.devices.filter(d => d.status === "rejected");
  if (rejected.length) {
    const rows = [["#", "Model", "HTM Number", ...(proc.knRequired ? ["KN Number"] : []), "Serial Number", "Reason", "Rejected by", "Rejected on", "Readings", "Note"]];
    rejected.forEach((d, i) => {
      const m = proc.models.find(x => x.id === d.modelId) || { tests: [] };
      const readings = (proc.esaRequired ? m.tests : []).map(t => `${t.name}: ${d.results?.[t.id] ?? ""}${t.unit ? " " + t.unit : ""}`).join("; ");
      rows.push([i + 1, `${m.manufacturer || ""} ${m.model || ""}`.trim(), d.htm, ...(proc.knRequired ? [d.kn] : []), d.serial,
        d.decisionNote, d.decidedBy, d10(d.decidedAt), readings, d.note]);
    });
    const s = XLSX.utils.aoa_to_sheet(rows);
    s["!cols"] = width(rows);
    XLSX.utils.book_append_sheet(wb, s, "Rejected");
  }

  XLSX.writeFile(wb, `${proc.refNo || "Acceptance"}_${String(proc.supplier).replace(/[^\w.-]+/g, "_").slice(0, 40)}.xlsx`);
}
