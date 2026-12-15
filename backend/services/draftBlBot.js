// Draft BL bot: every 5 minutes, looks for Sallaum / ACL "Draft BL" emails (a PDF with every BL for a
// voyage), runs it through the BL separator (routes/blSeparator.js) — each BL is split out, filed in its
// order's Drive folder as a Draft, the order goes to Sailed and the customer is emailed a copy — then
// marks the email read and archives it.
// Anything the separator can't place (no order for that ref, no Drive folder)
// is left alone and listed in one note to you; the rest of that email still goes through.
// ACL rated BLs are filed too, with the ACL ocean-freight bill entered, same as ticking it in the separator.
// Turn off with DRAFT_BL_BOT=off.
const Order = require("../models/Order");
const DraftBlEmail = require("../models/DraftBlEmail");
const { readClient, sendRaw, fromHeader } = require("../utils/releaseWatch");

// Only emails from the switch-on point; earlier drafts were done by hand
const START = Date.parse("2026-12-15T00:00:00Z");
const MAX_ATTEMPTS = 3;

// Sallaum sends from sallaumlines.us; ACL's automated system ("External External") is found by its body text,
// subject "DRAFT S33… // GRANDE TEMA/GTE0526 // USBWI/NGLOS // … // Ref 14410" (rated ones come the same way)
const FROM = '(from:sallaumlines.us OR from:sallaumlines.com OR from:aclcargo.com OR "Atlantic Container Line")';
const query = () => `${FROM} has:attachment filename:pdf subject:(draft OR drafts OR rated OR bol OR bols OR "bill of lading") -subject:"Rejected/Missing" -subject:RELEASE newer_than:7d -in:sent`;

const hdr = (headers, name) => (headers.find((h) => h.name.toLowerCase() === name) || {}).value || "";
const encSubject = (s) => `=?UTF-8?B?${Buffer.from(s).toString("base64")}?=`;

function pdfAttachments(payload) {
  const out = [];
  const walk = (p) => {
    if (!p) return;
    const name = p.filename || "";
    if (name && (/pdf/i.test(p.mimeType || "") || /\.pdf$/i.test(name)) && p.body?.attachmentId)
      out.push({ name, attachmentId: p.body.attachmentId });
    (p.parts || []).forEach(walk);
  };
  walk(payload);
  return out;
}

/** One email to you per carrier email: what was filed, who got the customer copy, and what needs you. */
async function report(subject, rows, problems) {
  const lines = [`Carrier email: ${subject}`, ""];
  if (rows.length) {
    lines.push("FILED ON THE ORDER:");
    for (const r of rows) lines.push(`• Ref ${r.ref} — ${r.customer || "?"} — ${r.bl} (${r.type}): ${r.filed}`, `    Customer email: ${r.sent}`);
    lines.push("");
  }
  if (problems.length) {
    lines.push("NEEDS YOU (not filed — do these by hand in the BL separator):", ...problems.map((p) => "• " + p), "");
  }
  const sentN = rows.filter((r) => r.sent.startsWith("SENT")).length;
  lines.push(`${rows.filter((r) => r.filed.startsWith("filed")).length} filed, ${sentN} emailed to customers, ${problems.length} need you.`);
  const tag = problems.length ? "NEEDS YOU: Draft BLs" : "Draft BLs filed";
  await sendRaw([
    `From: ${fromHeader()}`, `To: ${process.env.GMAIL_USER}`,
    `Subject: ${encSubject(`${tag} — ${subject}`)}`,
    "MIME-Version: 1.0", 'Content-Type: text/plain; charset="UTF-8"', "",
    lines.join("\r\n"),
  ]);
}

/** Claim an email so a restart or a second server can't file it twice; retries failed ones. */
async function claim(gmailId, subject) {
  try { return await DraftBlEmail.create({ gmailId, subject, result: "working" }); }
  catch (e) { if (e.code !== 11000) throw e; }
  return DraftBlEmail.findOneAndUpdate(
    {
      gmailId, attempts: { $lt: MAX_ATTEMPTS },
      $or: [{ result: "error" }, { result: "working", updatedAt: { $lt: new Date(Date.now() - 15 * 60 * 1000) } }],
    },
    { result: "working", $inc: { attempts: 1 } },
    { new: true },
  );
}

async function handle(gmail, id) {
  const msg = (await gmail.users.messages.get({ userId: "me", id, format: "full" })).data;
  if (Number(msg.internalDate) < START) return null;
  const subject = hdr(msg.payload.headers, "subject");
  const pdfs = pdfAttachments(msg.payload);
  if (!pdfs.length) return null;

  const record = await claim(id, subject);
  if (!record) return null;
  const done = (result, detail) => DraftBlEmail.updateOne({ _id: record._id }, { result, detail }).then(() => ({ subject, result, detail }));

  const { parseBlPdf, attachBls } = require("../routes/blSeparator");
  try {
    const problems = [], rows = [];
    let filed = 0, emailed = 0, sawBl = false;

    for (const a of pdfs) {
      const r = await gmail.users.messages.attachments.get({ userId: "me", messageId: id, id: a.attachmentId });
      let parsed;
      try { parsed = await parseBlPdf(Buffer.from(r.data.data, "base64url")); }
      catch (e) {
        if (e.status === 400) continue; // not a Sallaum/ACL BL pdf
        throw e;
      }
      if (!parsed.bls.length) continue;
      sawBl = true;

      // ACL puts the order number in the subject ("… // Ref 14410 // EXTERNAL") — use it if the PDF had none
      const subjRef = (subject.match(/\bRef\.?\s*#?\s*(\d{4,6})\b/i) || [])[1];
      if (subjRef && parsed.bls.length === 1 && !parsed.bls[0].orderId) {
        const o = await Order.findOne({ refNumber: subjRef }).select("_id refNumber customerName vin driveFolderId").lean();
        if (o) Object.assign(parsed.bls[0], { refNumber: subjRef, orderId: String(o._id), orderCustomer: o.customerName, orderVin: o.vin, orderHasDrive: !!o.driveFolderId });
      }

      const todo = [];
      for (const bl of parsed.bls) {
        const label = `${bl.carrier} BL ${bl.blNumber || bl.bookingNumber || "?"} (ref ${bl.refNumber || "?"}, VIN ${bl.vin || "?"})`;
        if (!bl.orderId) { problems.push(`${label}: no order found for that ref number`); continue; }
        if (!bl.orderHasDrive) { problems.push(`${label}: order ${bl.refNumber} has no Drive folder`); continue; }
        // Already filed (this or an earlier run): same file name on the order
        const fileName = `BL_${bl.blNumber || bl.refNumber}_${bl.type === "rated" ? "Rated" : "Draft"}.pdf`;
        const order = await Order.findById(bl.orderId).select("files").lean();
        if ((order.files || []).some((f) => f.originalName === fileName)) { console.log(`[draft-bl] ${fileName} already on ${bl.refNumber}, skipped`); continue; }
        // A rated BL (ACL's charges) never goes to the customer: not by type, not if the subject says rated
        if (bl.type === "rated" || bl.charges != null || /\brated\b/i.test(subject)) bl.noCustomerEmail = true;
        if (bl.type === "rated") bl.createExpense = true; // the separator enters the ACL ocean-freight bill (skips a duplicate)
        todo.push(bl);
      }
      if (!todo.length) continue;

      // The separator files each BL, moves the order to Sailed and emails the customer
      const results = await attachBls(parsed.sessionId, todo);
      for (let k = 0; k < todo.length; k++) {
        const bl = todo[k], res = results[k] || {};
        if (!res.success) { problems.push(`BL ${bl.blNumber || "?"} (ref ${bl.refNumber || "?"}): ${res.error || "not filed"}`); continue; }
        filed++;
        const o = await Order.findById(bl.orderId).select("timeline customerEmail customerName refNumber").lean();
        let sent;
        if (bl.noCustomerEmail) sent = "not sent (rated BL — never goes to the customer)";
        else if ((o.timeline || []).some((t) => t.action === "Draft BL Emailed" && Date.now() - new Date(t.createdAt) < 10 * 60 * 1000)) { emailed++; sent = `SENT to ${o.customerEmail}`; }
        else if (!o.customerEmail) sent = "NOT SENT — the order has no customer email";
        else sent = `NOT SENT — the email to ${o.customerEmail} failed`;
        rows.push({ ref: o.refNumber, customer: o.customerName, bl: `BL ${bl.blNumber || bl.bookingNumber || "?"}`, type: bl.type === "rated" ? "rated" : "draft", filed: bl.type === "rated" ? "filed in Drive, ACL bill entered" : "filed in Drive, order set to Sailed", sent });
      }
    }

    if (!sawBl) return await done("held", "no Sallaum/ACL BL pdf found in the email");

    if (rows.length || problems.length) await report(subject, rows, problems);

    let archived = true;
    if (!problems.length) {
      try { await gmail.users.messages.modify({ userId: "me", id, requestBody: { removeLabelIds: ["UNREAD", "INBOX"] } }); }
      catch (e) { archived = false; console.warn("[draft-bl] couldn't archive the email:", e.message); }
    }

    return done(problems.length ? "held" : "done", [
      `${filed} BL(s) filed, ${emailed} emailed to customers`,
      problems.length ? `${problems.length} need you` : (archived ? "email archived" : "email NOT archived"),
    ].join(", "));
  } catch (e) {
    await done("error", e.message);
    if (record.attempts >= MAX_ATTEMPTS) await report(subject, [], [`It failed ${MAX_ATTEMPTS} times (${e.message})`]).catch(() => {});
    throw e;
  }
}

const health = require("./botHealth");
let running = false;
async function runDraftBlBot() {
  if (running) return;
  running = true;
  try {
    const gmail = readClient();
    const list = await gmail.users.messages.list({ userId: "me", q: query(), maxResults: 25 });
    const ids = (list.data.messages || []).map((m) => m.id);
    const finished = new Set((await DraftBlEmail.find({ gmailId: { $in: ids }, result: { $in: ["done", "held"] } })
      .select("gmailId").lean()).map((r) => r.gmailId));
    for (const id of ids.filter((x) => !finished.has(x)).reverse()) {
      try {
        const r = await handle(gmail, id);
        if (r) console.log(`[draft-bl] ${r.result}: ${r.subject} — ${r.detail}`);
      } catch (e) { console.warn("[draft-bl] failed:", e.message); }
    }
    health.ok("draft-bl");
  } catch (e) {
    health.fail("draft-bl", e);
    console.warn("[draft-bl] scan failed:", e.message);
  } finally {
    running = false;
  }
}

function startDraftBlBot() {
  health.watch("draft-bl", "Draft BL bot", 5 * 60 * 1000);
  setTimeout(runDraftBlBot, 90 * 1000);
  setInterval(runDraftBlBot, 5 * 60 * 1000);
}

module.exports = { startDraftBlBot, runDraftBlBot, pdfAttachments };
