// Missing docs bot: every 5 minutes, reads the lines' "missing documents" spreadsheets (Sallaum's
// "Rejected/Missing Documents", ACL's "Shipper Notifications") and emails you which cars are fixed
// or sent already and which are still waiting on us. Reads only; the one email goes to you.
// Turn off with MISSING_DOCS_BOT=off.
const XLSX = require("xlsx");
const Order = require("../models/Order");
const MissingDocsReport = require("../models/MissingDocsReport");
const { readClient, sendRaw, fromHeader } = require("../utils/releaseWatch");
const { b64lines } = require("../utils/mime");

const SOURCES = [
  { line: "Sallaum", query: 'from:sallaumlines.us subject:"Rejected/Missing Documents" has:attachment newer_than:3d' },
  { line: "ACL", query: 'from:grimaldi-titles@nortonlilly.com subject:"Shipper Notifications" has:attachment newer_than:3d' },
];
// Only lists from the switch-on day on
const START = Date.parse("2026-12-14T00:00:00Z");
// Who a title or a fix gets sent to
const TITLE_DESKS = "{to:nortonlilly.com to:sallaumlines.us to:apsstevedoring.com to:logistec.com}";

const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const encSubject = (s) => `=?UTF-8?B?${Buffer.from(s).toString("base64")}?=`;
const hdr = (headers, name) => (headers.find((h) => h.name.toLowerCase() === name) || {}).value || "";
const day = (d) => (d ? new Date(d).toLocaleDateString("en-US", { month: "numeric", day: "numeric", timeZone: "America/New_York" }) : "");

/**
 * The cars on a line's spreadsheet. state: "cleared" (done), "customs" (sent, awaiting
 * approval) or "open" (the line says it's still missing something).
 */
function readList(buffer) {
  const wb = XLSX.read(buffer, { type: "buffer" });
  const out = [];
  for (const name of wb.SheetNames) {
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, defval: "", raw: false });
    const head = rows.findIndex((r) => r.some((c) => /^(vin#?|serial number)$/i.test(String(c).trim())));
    if (head < 0) continue;
    const cols = rows[head].map((c) => String(c).trim().toLowerCase());
    for (const r of rows.slice(head + 1)) {
      const get = (...names) => {
        const i = names.map((n) => cols.indexOf(n)).find((x) => x >= 0);
        return i === undefined ? "" : String(r[i] ?? "").trim();
      };
      const vin = get("vin#", "vin", "serial number").toUpperCase();
      if (!vin) continue;
      const status = get("status", "clearance status");
      const state = /cleared/i.test(status) && !/not/i.test(status) ? "cleared"
        : /^sent|submitted/i.test(status) || /^y/i.test(get("title sent to customs")) ? "customs"
        : "open";
      out.push({
        vin, state,
        status: status || "None",
        car: get("commodity description", "description"),
        booking: get("shipment no", "booking"),
        port: get("pol", "pol/terminal"),
        reason: get("hold reason"),
        days: get("days on ground"),
      });
    }
  }
  return out;
}

/** When the newest matching email arrived (0 if there isn't one). */
async function lastMail(gmail, q) {
  const id = (await gmail.users.messages.list({ userId: "me", q, maxResults: 1 })).data.messages?.[0]?.id;
  if (!id) return 0;
  return Number((await gmail.users.messages.get({ userId: "me", id, format: "minimal" })).data.internalDate);
}

/** Where one of the line's "open" cars really stands on our side. */
async function check(gmail, car) {
  const order = await Order.findOne({ vin: car.vin, status: { $ne: "Canceled" } }).sort({ createdAt: -1 })
    .select("refNumber customerName titleStatus holds files timeline").lean();
  const sent = await lastMail(gmail, `in:sent ${TITLE_DESKS} -subject:"NO TITLE" ${car.vin}`);
  const rejected = await lastMail(gmail, `from:nortonlilly.com {subject:"REJECTED TITLE" subject:"Title Rejections"} -subject:RE ${car.vin}`);
  return { ...car, order, ...judge(order, sent, rejected) };
}

function judge(order, sent, rejected) {
  const holds = (order?.holds || []).filter((h) => !h.resolvedAt);
  const noTitleHold = holds.some((h) => h.holdType === "No Title");
  const inHand = !!order && order.titleStatus === "Title" && !noTitleHold;
  const titleDate = [...(order?.timeline || [])].reverse()
    .find((t) => /title uploaded|→ Title|title received/i.test(t.details || ""))?.createdAt;
  const notes = holds.map((h) => h.note).filter((n) => n && n !== "No Title");

  if (rejected && rejected > sent)
    return { group: "rejected", note: `rejected ${day(rejected)}, nothing sent since` };
  if (sent) return { group: "done", note: `sent to them ${day(sent)}` };
  if (inHand) return { group: "done", note: titleDate ? `we have the title (${day(titleDate)})` : "we have the title" };
  if (!order) return { group: "unknown", note: "not in our orders" };
  if ((order.files || []).some((f) => f.label === "Title"))
    notes.push("a Title file is on the order but it's still marked no title, please check");
  return { group: "waiting", note: notes.join("; ") };
}

const GROUPS = [
  ["rejected", "Rejected, needs a fix"],
  ["waiting", "Still waiting on the title"],
  ["done", "Fixed / sent, the line doesn't show it yet"],
  ["customs", "Sent to customs, awaiting approval"],
  ["unknown", "Not found in our orders"],
];

/** Build the email from the line's cars. Sends and saves nothing. */
async function buildReport(gmail, line, subject, list) {
  const cars = [];
  for (const car of list) {
    if (car.state === "cleared") continue;
    if (car.state === "customs") {
      const order = await Order.findOne({ vin: car.vin, status: { $ne: "Canceled" } }).sort({ createdAt: -1 })
        .select("refNumber customerName").lean();
      cars.push({ ...car, order, group: "customs", note: "" });
    } else cars.push(await check(gmail, car));
  }
  const count = (g) => cars.filter((c) => c.group === g).length;
  const cleared = list.length - cars.length;
  const where = /JAX|Jacksonville/i.test(subject) ? " JAX" : /FPO|Freeport/i.test(subject) ? " FPO" : "";
  const title = `${line}${where} titles: ${count("waiting")} waiting, ${count("done")} fixed/sent` +
    (count("rejected") ? `, ${count("rejected")} rejected` : "");

  const row = (c) => ({
    ref: c.order?.refNumber || "",
    car: c.car,
    vin: c.vin.slice(-6),
    customer: c.order?.customerName || "",
    port: c.port.split("/")[0],
    note: [c.note, c.reason && c.group !== "done" ? `line says: ${c.reason}` : "", c.days ? `${c.days} days on ground` : ""]
      .filter(Boolean).join("; "),
  });
  const text = [], html = [`<div style="font-family:Arial,sans-serif;font-size:14px">`];
  for (const [key, label] of GROUPS) {
    const rows = cars.filter((c) => c.group === key).map(row);
    if (!rows.length) continue;
    text.push(`${label.toUpperCase()} (${rows.length})`,
      ...rows.map((r) => [r.ref, r.car, r.vin, r.customer, r.port, r.note].filter(Boolean).join(" | ")), "");
    html.push(`<h3 style="margin:18px 0 6px">${esc(label)} (${rows.length})</h3>`,
      `<table cellpadding="5" cellspacing="0" border="1" style="border-collapse:collapse;border-color:#ddd">`,
      `<tr style="background:#f3f3f3" align="left"><th>Order</th><th>Car</th><th>VIN</th><th>Customer</th><th>Port</th><th>Notes</th></tr>`,
      ...rows.map((r) => `<tr><td>${esc(r.ref)}</td><td>${esc(r.car)}</td><td>${esc(r.vin)}</td><td>${esc(r.customer)}</td><td>${esc(r.port)}</td><td>${esc(r.note)}</td></tr>`),
      `</table>`);
  }
  const foot = [cleared ? `${cleared} more already cleared customs.` : "", `From: ${subject}`].filter(Boolean);
  text.push(...foot);
  html.push(`<p style="color:#666">${foot.map(esc).join("<br>")}</p></div>`);
  return { title, text: text.join("\r\n"), html: html.join(""), cars };
}

/** The spreadsheet rows from every Excel file on the email. */
async function listFrom(gmail, msg) {
  const parts = [];
  const walk = (p) => { if (/\.xlsx?$/i.test(p?.filename || "")) parts.push(p); (p?.parts || []).forEach(walk); };
  walk(msg.payload);
  const list = [];
  for (const p of parts) {
    const data = p.body.data || (await gmail.users.messages.attachments.get({ userId: "me", messageId: msg.id, id: p.body.attachmentId })).data.data;
    list.push(...readList(Buffer.from(data, "base64url")));
  }
  return list;
}

async function sendReport(r) {
  const A = "ALT_" + Date.now();
  await sendRaw([
    `From: ${fromHeader()}`, `To: ${process.env.GMAIL_USER}`, `Subject: ${encSubject(r.title)}`,
    "MIME-Version: 1.0", `Content-Type: multipart/alternative; boundary="${A}"`, "",
    `--${A}`, 'Content-Type: text/plain; charset="UTF-8"', "Content-Transfer-Encoding: base64", "", b64lines(Buffer.from(r.text)),
    `--${A}`, 'Content-Type: text/html; charset="UTF-8"', "Content-Transfer-Encoding: base64", "", b64lines(Buffer.from(r.html)),
    `--${A}--`,
  ]);
}

async function handle(gmail, line, id) {
  const msg = (await gmail.users.messages.get({ userId: "me", id, format: "full" })).data;
  if (Number(msg.internalDate) < START || (msg.labelIds || []).includes("SENT")) return null;
  const subject = hdr(msg.payload.headers, "subject");

  // Claim it before sending, so a restart or a second server can't send twice
  let record;
  try { record = await MissingDocsReport.create({ gmailId: id, subject, result: "working" }); }
  catch (e) { if (e.code === 11000) return null; throw e; }

  try {
    const list = await listFrom(gmail, msg);
    if (!list.length) throw new Error("no cars found in the spreadsheet");
    const report = await buildReport(gmail, line, subject, list);
    await sendReport(report);
    await MissingDocsReport.updateOne({ _id: record._id }, { result: "sent", detail: report.title });
    return report.title;
  } catch (e) {
    await MissingDocsReport.updateOne({ _id: record._id }, { result: "error", detail: e.message });
    await sendReport({
      title: `NEEDS YOU: couldn't check the ${line} missing documents list`,
      text: `${subject}\r\n\r\nWhy: ${e.message}`,
      html: `<p>${esc(subject)}</p><p>Why: ${esc(e.message)}</p>`,
    }).catch(() => {});
    throw e;
  }
}

const health = require("./botHealth");
let running = false;
async function runMissingDocsBot() {
  if (running) return;
  running = true;
  try {
    const gmail = readClient();
    for (const { line, query } of SOURCES) {
      const list = await gmail.users.messages.list({ userId: "me", q: query, maxResults: 20 });
      const ids = (list.data.messages || []).map((m) => m.id);
      const known = new Set((await MissingDocsReport.find({ gmailId: { $in: ids } }).select("gmailId").lean()).map((r) => r.gmailId));
      for (const id of ids.filter((x) => !known.has(x)).reverse()) {
        try {
          const sent = await handle(gmail, line, id);
          if (sent) console.log(`[missing-docs] sent: ${sent}`);
        } catch (e) { console.warn("[missing-docs] failed:", e.message); }
      }
    }
    health.ok("missing-docs");
  } catch (e) {
    health.fail("missing-docs", e);
    console.warn("[missing-docs] scan failed:", e.message);
  } finally {
    running = false;
  }
}

function startMissingDocsBot() {
  health.watch("missing-docs", "Missing documents bot", 5 * 60 * 1000);
  setTimeout(runMissingDocsBot, 3 * 60 * 1000);
  setInterval(runMissingDocsBot, 5 * 60 * 1000);
}

module.exports = { startMissingDocsBot, runMissingDocsBot, readList, judge, buildReport, listFrom, SOURCES };
