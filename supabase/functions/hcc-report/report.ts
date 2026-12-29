// @ts-nocheck
// HCC activity report — shared by the Edge Function (Deno) and local tests (Node).
// Builds the numbers, the email body (HTML) and the PDF. No patient data:
// only device details, ward and the device complaint.

export const TZ_OFFSET_H = 3;                 // Riyadh, no DST
export const SEND_H = 14, SEND_M = 30;        // 2:30 pm Riyadh
export const OVERDUE_IN_PROCESS_H = 2;        // same as the app
export const OVERDUE_OUTGOING_H = 24;
const WORKDAYS = [0, 1, 2, 3, 4];             // Sun–Thu (holidays count: an engineer is on duty)

// ── time helpers (all in Riyadh time) ──────────────────────────────────────
const riyadh = (d) => new Date(d.getTime() + TZ_OFFSET_H * 3600e3);          // shift: use getUTC* for Riyadh fields
const fromRiyadh = (y, m, day, h = 0, mi = 0) => new Date(Date.UTC(y, m, day, h - TZ_OFFSET_H, mi));
const sendTime = (y, m, d) => fromRiyadh(y, m, d, SEND_H, SEND_M);
const isWorkday = (y, m, d) => WORKDAYS.includes(new Date(Date.UTC(y, m, d)).getUTCDay());

export function isLastWorkdayOfMonth(now) {
  const r = riyadh(now); const y = r.getUTCFullYear(), m = r.getUTCMonth(), d = r.getUTCDate();
  if (!isWorkday(y, m, d)) return false;
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  for (let x = d + 1; x <= last; x++) if (isWorkday(y, m, x)) return false;
  return true;
}
export const isThursday = (now) => riyadh(now).getUTCDay() === 4;
export const isWorkdayNow = (now) => { const r = riyadh(now); return isWorkday(r.getUTCFullYear(), r.getUTCMonth(), r.getUTCDate()); };

/** Start of each report's window = the previous send of the same kind. */
export function windowStart(kind, now) {
  const r = riyadh(now); let y = r.getUTCFullYear(), m = r.getUTCMonth(), d = r.getUTCDate();
  if (kind === "daily") {                                  // previous workday 2:30 pm
    do { const t = new Date(Date.UTC(y, m, d - 1)); y = t.getUTCFullYear(); m = t.getUTCMonth(); d = t.getUTCDate(); } while (!isWorkday(y, m, d));
    return sendTime(y, m, d);
  }
  if (kind === "weekly") {                                 // previous Thursday 2:30 pm
    const t = new Date(Date.UTC(y, m, d - 7)); return sendTime(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate());
  }
  // monthly: last workday of the previous month, 2:30 pm
  let pd = new Date(Date.UTC(y, m, 0));
  while (!isWorkday(pd.getUTCFullYear(), pd.getUTCMonth(), pd.getUTCDate())) pd = new Date(pd.getTime() - 864e5);
  return sendTime(pd.getUTCFullYear(), pd.getUTCMonth(), pd.getUTCDate());
}

export const fmtDate = (d) => { const r = riyadh(new Date(d)); return `${String(r.getUTCDate()).padStart(2, "0")} ${["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"][r.getUTCMonth()]} ${r.getUTCFullYear()}`; };
export const fmtDateTime = (d) => { const r = riyadh(new Date(d)); return `${fmtDate(d)}, ${String(r.getUTCHours()).padStart(2, "0")}:${String(r.getUTCMinutes()).padStart(2, "0")}`; };
const hoursSince = (t, now) => (now - new Date(t)) / 3600e3;
const dur = (h) => h >= 48 ? `${Math.floor(h / 24)} days` : h >= 24 ? `1 day ${Math.floor(h - 24)}h` : `${Math.floor(h)}h ${Math.round((h % 1) * 60)}m`;

// ── numbers ────────────────────────────────────────────────────────────────
/**
 * records: [{ id, ward, status, entry_date, exit_date, outgoing_at,
 *             devices: [{ device_no, device_type, htm_sn, model, stage, condition,
 *                         owned_by_hospital, created_at, inspection_date, outgoing_at, complaint }] }]
 */
export function computeReport(kind, records, now, start = windowStart(kind, now)) {
  const inWin = (t) => t && new Date(t) >= start && new Date(t) <= now;
  const all = records.flatMap(r => (r.devices || []).map(d => ({ ...d, _r: r })));
  const typeOf = (d) => d.device_type || "Unspecified";

  const received = all.filter(d => inWin(d.created_at || d._r.entry_date));
  const released = all.filter(d => d._r.status === "archived" && inWin(d._r.exit_date));
  const inspected = all.filter(d => inWin(d.inspection_date) && d.condition);
  const working = inspected.filter(d => d.condition === "working");
  const defective = inspected.filter(d => d.condition === "defective");
  const owned = defective.filter(d => d.owned_by_hospital === true);
  const notOwned = defective.filter(d => d.owned_by_hospital === false);
  const pendingOwner = defective.filter(d => d.owned_by_hospital == null);

  const active = records.filter(r => r.status !== "archived");
  const at = (r, s) => (r.devices || []).filter(d => d.stage === s);
  const now_ = {
    inProcess: active.flatMap(r => at(r, "in_process")).length,
    defectiveReview: active.flatMap(r => at(r, "defective_review")).length,
    outgoing: active.flatMap(r => at(r, "outgoing")).length,
  };
  now_.total = now_.inProcess + now_.defectiveReview + now_.outgoing;

  const overdueIn = active.filter(r => at(r, "in_process").length && hoursSince(r.entry_date, now) > OVERDUE_IN_PROCESS_H)
    .flatMap(r => at(r, "in_process").map(d => ({ d, r, h: hoursSince(r.entry_date, now) })));
  const outSince = (r) => at(r, "outgoing").map(d => d.outgoing_at).filter(Boolean).sort()[0] || r.outgoing_at || r.entry_date;
  const overdueOut = active.filter(r => at(r, "outgoing").length && hoursSince(outSince(r), now) > OVERDUE_OUTGOING_H)
    .flatMap(r => at(r, "outgoing").map(d => ({ d, r, h: hoursSince(outSince(r), now) })));
  overdueIn.sort((a, b) => b.h - a.h); overdueOut.sort((a, b) => b.h - a.h);

  // Delays that ended in this period: inspected after more than 2 h in In Process,
  // or collected after more than 24 h in Outgoing.
  const lateIn = inspected.map(d => ({ d, r: d._r, h: (new Date(d.inspection_date) - new Date(d._r.entry_date)) / 3600e3 }))
    .filter(x => x.h > OVERDUE_IN_PROCESS_H).sort((a, b) => b.h - a.h);
  const lateOut = released.filter(d => d.outgoing_at || d._r.outgoing_at)
    .map(d => ({ d, r: d._r, h: (new Date(d._r.exit_date) - new Date(d.outgoing_at || d._r.outgoing_at)) / 3600e3 }))
    .filter(x => x.h > OVERDUE_OUTGOING_H).sort((a, b) => b.h - a.h);

  const types = {};
  const bump = (list, k) => list.forEach(d => { const t = typeOf(d); (types[t] ||= { received: 0, working: 0, defective: 0, released: 0 })[k]++; });
  bump(received, "received"); bump(working, "working"); bump(defective, "defective"); bump(released, "released");
  const byType = Object.entries(types).map(([type, v]) => ({ type, ...v })).sort((a, b) => b.received - a.received || a.type.localeCompare(b.type));

  const complaints = received.filter(d => (d.complaint || "").trim())
    .map(d => ({ no: d.device_no || "", type: typeOf(d), htm: d.htm_sn || "", ward: d._r.ward || "", complaint: d.complaint.trim(),
                 result: d.condition ? (d.condition === "working" ? "Working" : "Defective") : "Not inspected yet", at: d.created_at || d._r.entry_date }));

  return {
    kind, start, end: now,
    counts: { received: received.length, released: released.length, inspected: inspected.length, working: working.length,
              defective: defective.length, owned: owned.length, notOwned: notOwned.length, pendingOwner: pendingOwner.length },
    now: now_, overdueIn, overdueOut, lateIn, lateOut, byType, complaints,
  };
}

const TITLES = { daily: "Daily Report", weekly: "Weekly Report", monthly: "Monthly Report" };
export const subjectOf = (rep) => `HCC ${TITLES[rep.kind]} — ${rep.kind === "monthly"
  ? ["January","February","March","April","May","June","July","August","September","October","November","December"][riyadh(rep.end).getUTCMonth()] + " " + riyadh(rep.end).getUTCFullYear()
  : fmtDate(rep.end)}`;

// ── email body ─────────────────────────────────────────────────────────────
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
export function emailHtml(rep, logoBase) {
  const c = rep.counts, n = rep.now;
  const tile = (label, v, color = "#0f3d22") => `<td width="25%" style="padding:6px;"><div style="background:#f7f9f8;border:1px solid #e3ebe6;border-radius:10px;padding:12px 6px;text-align:center;">
    <div style="font-size:22px;font-weight:700;color:${color};">${v}</div><div style="font-size:11px;color:#6b7a72;text-transform:uppercase;letter-spacing:.4px;">${label}</div></div></td>`;
  const late = rep.overdueIn.length + rep.overdueOut.length;
  return `<!DOCTYPE html><html><body style="margin:0;padding:0;background:#f0f4f2;font-family:Segoe UI,Tahoma,Arial,sans-serif;color:#1f2a24;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f0f4f2;"><tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#fff;border:1px solid #dbe6df;border-radius:14px;overflow:hidden;">
<tr><td style="background:#0f3d22;padding:20px 22px;border-bottom:4px solid #b8860b;"><table role="presentation" cellpadding="0" cellspacing="0" width="100%"><tr>
<td width="62"><img src="${logoBase}/mngha.png" width="52" height="52" alt="MNGHA" style="display:block;border-radius:50%;border:2px solid #f5d88a;background:#fff;"></td>
<td width="62"><img src="${logoBase}/htms.png" width="52" height="52" alt="HTMS" style="display:block;border-radius:9px;background:#fff;"></td>
<td style="padding-left:6px;"><div style="font-size:17px;font-weight:700;color:#fff;">HCC ${TITLES[rep.kind]}</div>
<div style="font-size:12px;color:#c3dfc9;">${esc(fmtDateTime(rep.start))} → ${esc(fmtDateTime(rep.end))}</div></td></tr></table></td></tr>
<tr><td style="padding:18px 16px 4px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
${tile("Received", c.received)}${tile("Collected", c.released)}${tile("Working", c.working, "#1a6b3c")}${tile("Defective", c.defective, "#b3261e")}
</tr><tr>${tile("In process", n.inProcess)}${tile("Def. review", n.defectiveReview)}${tile("Outgoing", n.outgoing)}${tile("Overdue", late, late ? "#c2410c" : "#0f3d22")}</tr></table></td></tr>
<tr><td style="padding:10px 24px 22px;font-size:13.5px;line-height:1.65;color:#3d4a43;">
${late ? `<p style="margin:0 0 10px;color:#c2410c;font-weight:600;">${rep.overdueIn.length} overdue in In Process (over ${OVERDUE_IN_PROCESS_H}h) · ${rep.overdueOut.length} overdue in Outgoing (over ${OVERDUE_OUTGOING_H}h)</p>` : ""}
${rep.lateIn.length + rep.lateOut.length ? `<p style="margin:0 0 10px;">Delayed and closed in this period: <b>${rep.lateIn.length}</b> late inspection(s) · <b>${rep.lateOut.length}</b> late collection(s)</p>` : ""}
<p style="margin:0 0 10px;">Hospital-owned defective: <b>${c.owned}</b> · Not owned: <b>${c.notOwned}</b>${c.pendingOwner ? ` · Awaiting decision: <b>${c.pendingOwner}</b>` : ""} · Complaints received: <b>${rep.complaints.length}</b></p>
<p style="margin:0;">The full report — device types, overdue and delayed devices, and complaint details — is in the attached PDF.</p></td></tr>
<tr><td style="background:#f7f9f8;border-top:1px solid #e3ebe6;padding:14px 24px;text-align:center;font-size:11.5px;color:#6b7a72;">
Cardiac Lab Platform · HTMS-Cardiac · MNGHA<br>Automated report — please do not reply.</td></tr>
</table></td></tr></table></body></html>`;
}

// ── PDF ────────────────────────────────────────────────────────────────────
/**
 * libs: { PDFDocument, rgb, StandardFonts, fontkit, arabicFont (bytes), arabicFontBold (bytes),
 *         shapeArabic(str) -> visual-order string, mnghaPng (bytes), htmsPng (bytes) }
 */
export async function buildPdf(rep, libs) {
  const { PDFDocument, rgb, StandardFonts, fontkit } = libs;
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  doc.setTitle(subjectOf(rep)); doc.setAuthor("Cardiac Lab Platform");
  const F = await doc.embedFont(StandardFonts.Helvetica);
  const FB = await doc.embedFont(StandardFonts.HelveticaBold);
  const FA = await doc.embedFont(libs.arabicFont, { subset: true });
  const logos = [await doc.embedPng(libs.mnghaPng), await doc.embedPng(libs.htmsPng)];

  const C = { green3: rgb(.059, .239, .133), green: rgb(.102, .42, .235), gold: rgb(.722, .525, .043), text: rgb(.12, .16, .14),
              muted: rgb(.42, .48, .45), line: rgb(.86, .9, .88), soft: rgb(.97, .976, .973), red: rgb(.7, .15, .12), orange: rgb(.76, .25, .05), white: rgb(1, 1, 1) };
  const W = 595.28, H = 841.89, M = 40;
  let page, y;
  const hasAr = (s) => /[\u0600-\u06FF]/.test(s);
  // Draw text; Arabic runs use the Arabic font in visual order.
  const text = (s, x, yy, { size = 9.5, font = F, color = C.text, maxW } = {}) => {
    s = String(s ?? "");
    if (hasAr(s)) { const v = libs.shapeArabic(s); page.drawText(v, { x, y: yy, size, font: FA, color }); return; }
    if (maxW) while (s.length > 1 && font.widthOfTextAtSize(s, size) > maxW) s = s.slice(0, -2) + "…";
    page.drawText(s, { x, y: yy, size, font, color });
  };
  const widthOf = (s, size, font = F) => hasAr(s) ? FA.widthOfTextAtSize(libs.shapeArabic(s), size) : font.widthOfTextAtSize(s, size);
  // Wrap plain or Arabic text into lines that fit maxW.
  const wrap = (s, size, maxW, font = F) => {
    const words = String(s).split(/\s+/); const lines = []; let cur = "";
    for (const w of words) { const t = cur ? cur + " " + w : w; if (widthOf(t, size, font) > maxW && cur) { lines.push(cur); cur = w; } else cur = t; }
    if (cur) lines.push(cur); return lines;
  };

  let pageNo = 0;
  const newPage = () => {
    page = doc.addPage([W, H]); pageNo++;
    page.drawRectangle({ x: 0, y: H - 74, width: W, height: 74, color: C.green3 });
    page.drawRectangle({ x: 0, y: H - 78, width: W, height: 4, color: C.gold });
    page.drawImage(logos[0], { x: M, y: H - 64, width: 52, height: 52 });
    page.drawImage(logos[1], { x: M + 60, y: H - 64, width: 52, height: 52 });
    text(`HCC ${TITLES[rep.kind]}`, M + 124, H - 36, { size: 16, font: FB, color: C.white });
    text(`${fmtDateTime(rep.start)}  to  ${fmtDateTime(rep.end)}`, M + 124, H - 54, { size: 9.5, color: rgb(.76, .87, .79) });
    text(`Cardiac Lab Platform · HTMS-Cardiac · MNGHA`, M, 22, { size: 8, color: C.muted });
    text(`Page ${pageNo}`, W - M - 30, 22, { size: 8, color: C.muted });
    y = H - 104;
  };
  const need = (h) => { if (y - h < 44) newPage(); };
  const heading = (s) => { need(80); text(s, M, y, { size: 12.5, font: FB, color: C.green3 }); y -= 8;
    page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 1, color: C.line }); y -= 16; };

  newPage();
  // Summary tiles
  const c = rep.counts, n = rep.now;
  const late = rep.overdueIn.length + rep.overdueOut.length;
  const tiles = [["Received", c.received, C.green3], ["Collected", c.released, C.green3], ["Working", c.working, C.green], ["Defective", c.defective, C.red],
                 ["In process now", n.inProcess, C.green3], ["Defective review", n.defectiveReview, C.green3], ["Outgoing now", n.outgoing, C.green3], ["Overdue now", late, late ? C.orange : C.green3]];
  heading("Summary");
  const tw = (W - 2 * M - 3 * 8) / 4;
  tiles.forEach(([label, v, col], i) => {
    const x = M + (i % 4) * (tw + 8), ty = y - Math.floor(i / 4) * 56 - 46;
    page.drawRectangle({ x, y: ty, width: tw, height: 48, color: C.soft, borderColor: C.line, borderWidth: 1 });
    const vs = String(v); text(vs, x + tw / 2 - FB.widthOfTextAtSize(vs, 18) / 2, ty + 24, { size: 18, font: FB, color: col });
    text(label.toUpperCase(), x + tw / 2 - F.widthOfTextAtSize(label.toUpperCase(), 7.5) / 2, ty + 10, { size: 7.5, color: C.muted });
  });
  y -= 2 * 56 + 4;
  text(`Ownership of defective devices — hospital-owned: ${c.owned}   ·   not owned: ${c.notOwned}${c.pendingOwner ? `   ·   awaiting decision: ${c.pendingOwner}` : ""}`, M, y, { size: 9.5 });
  y -= 14;
  text(`Devices inspected in this period: ${c.inspected}   ·   Complaints received: ${rep.complaints.length}`, M, y, { size: 9.5 });
  y -= 24;

  // Table helper
  const table = (cols, rows, empty) => {
    if (!rows.length) { need(20); text(empty, M, y, { size: 9.5, color: C.muted }); y -= 22; return; }
    const head = () => { need(40); page.drawRectangle({ x: M, y: y - 6, width: W - 2 * M, height: 20, color: C.green3 });
      let x = M + 6; cols.forEach(cl => { text(cl.h, x, y, { size: 8.5, font: FB, color: C.white }); x += cl.w; }); y -= 20; };
    head();
    rows.forEach((row, ri) => {
      const cells = cols.map((cl, i) => cl.wrap ? wrap(row[i], 8.5, cl.w - 8) : [String(row[i] ?? "")]);
      const lines = Math.max(...cells.map(l => l.length)); const rh = 13 * lines + 5;
      if (y - rh < 44) { newPage(); head(); }
      if (ri % 2) page.drawRectangle({ x: M, y: y - rh + 9, width: W - 2 * M, height: rh, color: C.soft });
      let x = M + 6;
      cols.forEach((cl, i) => {
        cells[i].forEach((ln, li) => {
          const yy = y - li * 13;
          if (hasAr(ln)) text(ln, x + cl.w - 8 - widthOf(ln, 8.5), yy, { size: 8.5 });   // right-align Arabic in its cell
          else text(ln, x, yy, { size: 8.5, color: cl.color?.(row) || C.text, font: cl.bold ? FB : F, maxW: cl.w - 8 });
        });
        x += cl.w;
      });
      y -= rh;
    });
    y -= 12;
  };

  heading("By device type");
  table([{ h: "Device type", w: 215 }, { h: "Received", w: 70 }, { h: "Working", w: 70 }, { h: "Defective", w: 70 }, { h: "Collected", w: 70 }],
        rep.byType.map(t => [t.type, t.received, t.working, t.defective, t.released]), "No device activity in this period.");

  heading(`Overdue in In Process (over ${OVERDUE_IN_PROCESS_H} hours)`);
  table([{ h: "Device no.", w: 80 }, { h: "Type", w: 150 }, { h: "HTM / SN", w: 110 }, { h: "Ward", w: 85 }, { h: "Waiting", w: 90, color: () => C.orange, bold: true }],
        rep.overdueIn.map(o => [o.d.device_no, o.d.device_type, o.d.htm_sn, o.r.ward, dur(o.h)]), "Nothing overdue.");

  heading(`Overdue in Outgoing (over ${OVERDUE_OUTGOING_H} hours)`);
  table([{ h: "Device no.", w: 80 }, { h: "Type", w: 150 }, { h: "HTM / SN", w: 110 }, { h: "Ward", w: 85 }, { h: "Waiting", w: 90, color: () => C.orange, bold: true }],
        rep.overdueOut.map(o => [o.d.device_no, o.d.device_type, o.d.htm_sn, o.r.ward, dur(o.h)]), "Nothing overdue.");

  heading(`Delayed and closed — inspected after more than ${OVERDUE_IN_PROCESS_H} hours`);
  table([{ h: "Device no.", w: 75 }, { h: "Type", w: 135 }, { h: "HTM / SN", w: 100 }, { h: "Inspected", w: 115 }, { h: "Took", w: 90, color: () => C.orange, bold: true }],
        rep.lateIn.map(o => [o.d.device_no, o.d.device_type, o.d.htm_sn, fmtDateTime(o.d.inspection_date), dur(o.h)]), "No late inspections in this period.");

  heading(`Delayed and closed — collected after more than ${OVERDUE_OUTGOING_H} hours in Outgoing`);
  table([{ h: "Device no.", w: 75 }, { h: "Type", w: 135 }, { h: "HTM / SN", w: 100 }, { h: "Collected", w: 115 }, { h: "Waited", w: 90, color: () => C.orange, bold: true }],
        rep.lateOut.map(o => [o.d.device_no, o.d.device_type, o.d.htm_sn, fmtDateTime(o.r.exit_date), dur(o.h)]), "No late collections in this period.");

  heading("Complaints received");
  table([{ h: "Device no.", w: 70 }, { h: "Type", w: 105 }, { h: "HTM / SN", w: 85 }, { h: "Complaint", w: 175, wrap: true },
         { h: "Result", w: 80, color: (r) => r[4] === "Defective" ? C.red : r[4] === "Working" ? C.green : C.muted, bold: true }],
        rep.complaints.map(x => [x.no, x.type, x.htm, x.complaint, x.result]), "No complaints in this period.");

  return await doc.save();
}
