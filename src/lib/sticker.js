/**
 * Device status stickers for HCC Outgoing (51 × 32 mm, 2 × 1.25 in).
 *
 * Built for a Honeywell RP-series mobile thermal printer, which prints in
 * BLACK ONLY at 203 dpi. So the design never relies on colour to carry meaning:
 *
 *   WORKING    → white label, heavy black outline, large ✓
 *   DEFECTIVE  → solid black block, reversed white text, large ✗
 *
 * That reads instantly from across the room on thermal media, and still looks
 * right on an ordinary office printer. Output goes through the browser's own
 * print dialog, so any printer installed on the workstation works with no
 * extra software.
 */

/** The one label size in use: 51 × 32 mm (2 × 1.25 in) on the RP2f. */
export const STICKER = { w: 51, h: 32, label: "51 × 32 mm" };

const esc = (s) => String(s ?? "")
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;");

/**
 * One sticker: device status on top, MRN underneath.
 *   WORKING    → white box, heavy outline, ✓
 *   DEFECTIVE  → solid black box, white text, ✗
 */
function stickerHtml(record, device) {
  const working = device.condition === "working";
  return `
  <div class="sticker">
    <div class="status ${working ? "ok" : "bad"}">
      <span class="mark">${working ? "✓" : "✗"}</span>
      <span class="word">${working ? "WORKING" : "DEFECTIVE"}</span>
    </div>
    <div class="mrn"><span class="k">MRN</span><span class="v">${esc(record.mrn || "—")}</span></div>
  </div>`;
}

/**
 * Open the print dialog for one or more device stickers (one per device).
 */
export function printStickers(record, devices, opts = {}) {
  const list = (devices || []).filter(Boolean);
  if (!list.length) return;

  // Inside the Android app: straight to the paired RP2 over Bluetooth.
  if (hasDirectPrint()) {
    const mac = getPrinter();
    if (!mac) { opts.onNeedPrinter?.(); return; }
    directPrint(mac, list.map(d => stickerZpl(record, d)).join(""), opts);
    return;
  }

  const html = `<!doctype html>
<html><head><meta charset="utf-8"><title>Device sticker</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0;
      -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  body { font-family: Arial, Helvetica, sans-serif; color: #000; }
  @page { size: ${STICKER.w}mm ${STICKER.h}mm; margin: 0; }

  .sticker { width: ${STICKER.w}mm; height: ${STICKER.h}mm; padding: 2mm 2.5mm;
             display: flex; flex-direction: column; gap: 1.5mm;
             overflow: hidden; page-break-after: always; }
  .sticker:last-child { page-break-after: auto; }

  /* Meaning carried by shape and contrast, never colour — the printer is
     black only. */
  .status { flex: 0 0 14mm; display: flex; align-items: center; justify-content: center;
            gap: 2mm; border: 0.8mm solid #000; border-radius: 1mm; }
  .status.ok  { background: #fff; color: #000; }
  .status.bad { background: #000; color: #fff; }
  .mark { font-size: 8mm; font-weight: 700; line-height: 1; }
  .word { font-size: 6mm; font-weight: 800; letter-spacing: .2mm; line-height: 1; }
  .status.bad .word { font-size: 5.2mm; letter-spacing: 0; }

  .mrn { flex: 1; min-width: 0; display: flex; flex-direction: column; justify-content: center; }
  .k   { font-size: 3mm; font-weight: 700; letter-spacing: .3mm; line-height: 1.1; }
  .v   { font-size: 7mm; font-weight: 800; font-family: "Courier New", monospace;
         line-height: 1.1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

  @media screen {
    body { background: #ddd; padding: 8mm; }
    .sticker { background: #fff; margin: 0 auto 5mm; box-shadow: 0 1px 6px rgba(0,0,0,.3); }
  }
</style></head>
<body>${list.map(d => stickerHtml(record, d)).join("")}</body></html>`;

  sendToPrinter(html);
}

/**
 * Hand a document to the printer from a phone.
 *
 * Printing happens through a hidden iframe rather than a pop-up window:
 * mobile browsers block pop-ups aggressively, while an iframe always belongs
 * to the page the user just tapped in. On Android the print dialog lists the
 * RP2 once "Print Service by Honeywell" is installed and the printer paired.
 *
 * If a browser refuses to print the frame, the sticker is opened as a normal
 * page instead so it can be printed from the browser menu.
 */
export function sendToPrinter(html) {
  let frame = null;
  const cleanUp = () => {
    setTimeout(() => { try { frame && frame.remove(); } catch {} }, 1500);
  };

  try {
    frame = document.createElement("iframe");
    frame.setAttribute("aria-hidden", "true");
    // Kept in the layout but invisible — display:none stops some browsers printing it
    frame.style.cssText =
      "position:fixed;right:0;bottom:0;width:1px;height:1px;opacity:0;border:0;";
    document.body.appendChild(frame);

    const doc = frame.contentWindow.document;
    doc.open();
    doc.write(html);
    doc.close();

    const go = () => {
      try {
        frame.contentWindow.focus();
        frame.contentWindow.print();
        cleanUp();
      } catch {
        cleanUp();
        openFallback(html);
      }
    };

    // Give the label CSS a moment to lay out before the dialog opens
    if (doc.readyState === "complete") setTimeout(go, 250);
    else frame.onload = () => setTimeout(go, 250);
  } catch {
    cleanUp();
    openFallback(html);
  }
}

/** Last resort: show the sticker as its own page to print from the menu. */
function openFallback(html) {
  try {
    const url = URL.createObjectURL(new Blob([html], { type: "text/html" }));
    const a = document.createElement("a");
    a.href = url;
    a.target = "_blank";
    a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  } catch {
    window.alert("Could not open the print view. Check that the browser allows pop-ups for this site.");
  }
}

/* ── Direct Bluetooth printing (Android app only) ──────────────────────────
 * The app exposes AndroidBridge.btPrint(mac, data, callbackId). The printer
 * is chosen once by scanning the QR on its lid ("##84253FE2A0BB"), kept on
 * this phone only. Labels are sent as ZPL, which the RP2f understands.
 */

const PRINTER_KEY = "hcc_printer_mac";

/** True only inside the Android app version that can print over Bluetooth. */
export function hasDirectPrint() {
  try { return typeof window.AndroidBridge?.btPrint === "function"; } catch { return false; }
}

export function getPrinter() {
  try { return localStorage.getItem(PRINTER_KEY) || ""; } catch { return ""; }
}

export function forgetPrinter() {
  try { localStorage.removeItem(PRINTER_KEY); } catch {}
}

/**
 * Read a printer QR or a typed address and keep it.
 * Accepts "##84253FE2A0BB", "84253FE2A0BB" or "84:25:3F:E2:A0:BB".
 * Returns the address as AA:BB:CC:DD:EE:FF, or "" when it is not one.
 */
export function setPrinter(raw) {
  const hex = String(raw || "").toUpperCase().replace(/[^0-9A-F]/g, "");
  if (hex.length !== 12) return "";
  const mac = hex.match(/.{2}/g).join(":");
  try { localStorage.setItem(PRINTER_KEY, mac); } catch {}
  return mac;
}

let cbSeq = 0;
function directPrint(mac, zpl, opts) {
  const id = "p" + (++cbSeq) + "_" + Date.now();
  window.__hccPrintDone = window.__hccPrintDone || ((cid, ok, msg) => {
    const fn = (window.__hccPrintCbs || {})[cid];
    if (fn) { delete window.__hccPrintCbs[cid]; fn(ok, msg); }
  });
  window.__hccPrintCbs = window.__hccPrintCbs || {};
  window.__hccPrintCbs[id] = (ok, msg) => {
    if (ok) opts.onDone?.();
    else if (opts.onError) opts.onError(msg);
    else window.alert("Could not print: " + (msg || "printer not reachable") +
      "\nCheck the printer is on and near the phone.");
  };
  try { window.AndroidBridge.btPrint(mac, zpl, id); }
  catch (e) { window.__hccPrintCbs[id](false, String(e?.message || e)); }
}

/** ZPL text is plain; ^ and ~ would start a command, so they are dropped. */
const zText = (s) => String(s ?? "").replace(/[\^~]/g, "").slice(0, 24);

/**
 * One label in ZPL, 8 dots/mm, 384 dots wide (48 mm print width) × 256 long
 * (32 mm). Same content as the printed page: status block, then the MRN.
 *   WORKING    → outlined box with a tick
 *   DEFECTIVE  → solid black box, white text and mark
 */
function stickerZpl(record, device) {
  const working = device.condition === "working";
  const X = 16, Y = 16, W = 352, H = 112;          // status box
  const c = working ? "B" : "W";                   // mark colour
  const box = working
    ? `^FO${X},${Y}^GB${W},${H},6,B,1^FS`
    : `^FO${X},${Y}^GB${W},${H},${H},B,1^FS`;
  const mark = working
    // tick: short stroke down, long stroke up
    ? `^FO40,74^GD22,26,9,${c},L^FS^FO60,42^GD36,58,9,${c},R^FS`
    : `^FO42,48^GD48,48,9,${c},L^FS^FO42,48^GD48,48,9,${c},R^FS`;
  const word = working
    ? `^FO104,48^FB250,1,0,C^A0N,58,52^FDWORKING^FS`
    : `^FO104,50^FB250,1,0,C^A0N,52,40^FR^FDDEFECTIVE^FS`;
  return [
    "^XA^CI28^PW384^LL256^LH0,0",
    box, mark, word,
    `^FO${X},146^A0N,26,26^FDMRN^FS`,
    `^FO${X},176^FB${W},1,0,L^A0N,64,56^FD${zText(record.mrn || "-")}^FS`,
    "^PQ1^XZ",
  ].join("");
}
