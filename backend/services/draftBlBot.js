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

async function notifyMe(subject, lines) {
  await sendRaw([
    `From: ${fromHeader()}`, `To: ${process.env.GMAIL_USER}`,
    `Subject: ${encSubject("NEEDS YOU: Draft BLs not filed — " + subject)}`,
    "MIME-Version: 1.0", 'Content-Type: text/plain; charset="UTF-8"', "",
    `The Draft BL bot handled this email but could not file everything:\r\n\r\n${subject}\r\n\r\n${lines.join("\r\n")}\r\n\r\nThe rest of the email's BLs were filed. File these by hand in the BL separator.`,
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
    const problems = [];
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
        if ((order.files || []).some((f) => f.originalName === fileName)) continue;
        // A rated BL (ACL's charges) never goes to the customer: not by type, not if the subject says rated
        if (bl.type === "rated" || bl.charges != null || /\brated\b/i.test(subject)) bl.noCustomerEmail = true;
        if (bl.type === "rated") bl.createExpense = true; // the separator enters the ACL ocean-freight bill (skips a duplicate)
        todo.push(bl);
      }
      if (!todo.length) continue;

      // The separator files each BL, moves the order to Sailed and emails the customer
      const results = await attachBls(parsed.sessionId, todo);
      for (const res of results) {
        if (res.success) filed++;
        else problems.push(`BL ${res.blNumber || "?"} (ref ${res.refNumber || "?"}): ${res.error}`);
      }
      for (const bl of todo) {
        const o = await Order.findById(bl.orderId).select("timeline customerEmail refNumber").lean();
        if ((o.timeline || []).some((t) => t.action === "Draft BL Emailed" && Date.now() - new Date(t.createdAt) < 10 * 60 * 1000)) emailed++;
        else if (!o.customerEmail) problems.push(`Ref ${o.refNumber}: filed, but the order has no customer email so nothing was sent`);
      }
    }

    if (!sawBl) return await done("held", "no Sallaum/ACL BL pdf found in the email");

    if (problems.length) await notifyMe(subject, problems.map((p) => "• " + p));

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
    if (record.attempts >= MAX_ATTEMPTS) await notifyMe(subject, [`It failed ${MAX_ATTEMPTS} times (${e.message})`]).catch(() => {});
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
