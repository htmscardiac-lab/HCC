// @ts-nocheck
// HCC scheduled reports (daily / weekly on Thursday / monthly on the last
// workday). Called by pg_cron at 14:30 Riyadh, Sun–Thu. Sends one email per
// report to REPORT_TO with a PDF attached. No patient data is read.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { PDFDocument, rgb, StandardFonts } from "npm:pdf-lib@1.17.1";
import fontkit from "npm:@pdf-lib/fontkit@1.1.1";
import nodemailer from "npm:nodemailer@6.9.16";
import { Buffer } from "node:buffer";
import { computeReport, buildPdf, emailHtml, subjectOf, isWorkdayNow, isThursday, isLastWorkdayOfMonth } from "./report.ts";

const SITE = "https://htmscardiac-lab.github.io/HCC";
const FONT = "https://cdn.jsdelivr.net/npm/@expo-google-fonts/noto-sans-arabic@0.4.3/400Regular/NotoSansArabic_400Regular.ttf";
const SENDER = Deno.env.get("REPORT_FROM") || "htmscardiac@gmail.com";
const TO = Deno.env.get("REPORT_TO") || "htmscardiac@gmail.com";

// fontkit reverses right-to-left runs; pre-reverse Latin/number runs inside
// Arabic text so they come out in reading order.
const shapeArabic = (s) => s.replace(/[A-Za-z0-9][A-Za-z0-9.,:\/-]*[A-Za-z0-9]|[A-Za-z0-9]/g, (m) => [...m].reverse().join(""));
const bytes = async (url) => { const r = await fetch(url); if (!r.ok) throw new Error(`fetch ${url}: ${r.status}`); return new Uint8Array(await r.arrayBuffer()); };

Deno.serve(async (req) => {
  try {
    const db = createClient(Deno.env.get("SUPABASE_URL"), Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"), { auth: { persistSession: false } });
    // Only the scheduler knows the key (stored in Vault).
    const { data: ok } = await db.rpc("hcc_report_key_ok", { p_key: req.headers.get("x-report-key") || "" });
    if (!ok) return new Response("forbidden", { status: 403 });
    const pass = Deno.env.get("GMAIL_APP_PASSWORD");
    if (!pass) throw new Error("GMAIL_APP_PASSWORD is not set");

    const body = await req.json().catch(() => ({}));
    const now = new Date();
    let kinds = Array.isArray(body.kinds) ? body.kinds.filter(k => ["daily", "weekly", "monthly"].includes(k)) : [];
    if (!kinds.length) {
      if (!isWorkdayNow(now)) return Response.json({ skipped: "not a workday" });
      kinds = ["daily"];
      if (isThursday(now)) kinds.push("weekly");
      if (isLastWorkdayOfMonth(now)) kinds.push("monthly");
    }

    // Device details and ward only — no MRN, name or phone.
    const { data: records, error } = await db.from("records")
      .select("id, ward, status, entry_date, exit_date, outgoing_at, devices(device_no, device_type, htm_sn, model, stage, condition, owned_by_hospital, created_at, inspection_date, outgoing_at, complaint)")
      .eq("module", "HCC");
    if (error) throw error;

    const [arabicFont, mnghaPng, htmsPng] = await Promise.all([bytes(FONT), bytes(`${SITE}/email/mngha.png`), bytes(`${SITE}/email/htms.png`)]);
    const mail = nodemailer.createTransport({ host: "smtp.gmail.com", port: 465, secure: true, auth: { user: SENDER, pass } });

    const sent = [];
    for (const kind of kinds) {
      const rep = computeReport(kind, records, now);
      const pdf = await buildPdf(rep, { PDFDocument, rgb, StandardFonts, fontkit, shapeArabic, arabicFont, mnghaPng, htmsPng });
      const subject = subjectOf(rep);
      await mail.sendMail({
        from: `"Cardiac Lab Platform" <${SENDER}>`, to: TO, subject,
        html: emailHtml(rep, `${SITE}/email`),
        attachments: [{ filename: subject.replace(/[^A-Za-z0-9 _-]+/g, "").replace(/\s+/g, "_") + ".pdf", content: Buffer.from(pdf), contentType: "application/pdf" }],
      });
      sent.push(subject);
    }
    return Response.json({ sent });
  } catch (e) {
    console.error(e);
    return Response.json({ error: String(e?.message || e) }, { status: 500 });
  }
});
