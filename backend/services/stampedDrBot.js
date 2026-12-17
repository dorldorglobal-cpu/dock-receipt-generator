// Stamped DR bot: every 5 minutes, reads new emails (truckers' emails, texts that arrive as email,
// and ones you send to yourself) for a dock receipt the port terminal has stamped. When it finds one:
//   1. files it on the order's Drive folder as "Stamped DR" (the order moves to Waiting to Sail),
//   2. makes the trucker's bill from the order's Dispatch sheet, same as "Create Bill from Dispatch",
//   3. emails you what it did.
// The bill is only made when the sender looks like the order's carrier (or you sent it yourself);
// otherwise the DR is filed and you're told to make the bill. Nothing is filed when the car can't be
// matched for sure (VIN and order must agree). Turn off with STAMPED_DR_BOT=off.
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const Order = require("../models/Order");
const Expense = require("../models/Expense");
const StampedDrEmail = require("../models/StampedDrEmail");
const { drive, uploadBufferToDrive, getOrCreateFolder, downloadDriveFile, moveDriveFolder } = require("../googleDrive");
const { readClient, sendRaw, fromHeader } = require("../utils/releaseWatch");
const { readStampedDr } = require("../utils/readStampedDr");
const { fromCarrier } = require("../utils/carrierSignal");
const { applyDispatchRows, parseDispatchSheet } = require("../utils/dispatchBill");
const { compareVin } = require("./titlePhotoBot");

// Only emails that arrive after the switch-on point; nothing older is ever looked at
const START = Date.parse("2026-12-15T16:00:00Z"); // 11 AM Eastern, Dec 15: nothing older is looked at
const MAX_ATTEMPTS = 3;
const SELF = () => (process.env.GMAIL_USER || "dorldorglobal@gmail.com").toLowerCase();

// Ours or automated: never a trucker's stamped DR
const SKIP_SENDERS = "-from:me -from:dorldorgh.com -from:centraldispatch.com -from:copart.com -from:aclcargo.com -from:sallaumlines.us -from:nortonlilly.com";
const AUTOMATED = /no-?reply|do-?not-?reply|notification|@carshipio\.com|@superdispatch\.com|mailer-daemon/i;
const queries = () => [
  `has:attachment newer_than:3d ${SKIP_SENDERS}`,
  `from:me to:me has:attachment newer_than:3d`,
];

const hdr = (headers, name) => (headers.find((h) => h.name.toLowerCase() === name) || {}).value || "";
const encSubject = (s) => `=?UTF-8?B?${Buffer.from(s).toString("base64")}?=`;
const decode = (d) => Buffer.from(d.replace(/-/g, "+").replace(/_/g, "/"), "base64");
const md5 = (buf) => crypto.createHash("md5").update(buf).digest("hex");

/** Photos and PDFs on the message (signature logos are too small to count). */
function attachmentsOf(payload) {
  const out = [];
  const walk = (p) => {
    if (!p) return;
    const name = p.filename || "";
    const isDoc = /^(image\/|application\/pdf)/i.test(p.mimeType || "") || /\.(jpe?g|png|heic|heif|pdf)$/i.test(name);
    if (name && isDoc && p.body?.attachmentId && p.body.size > 30 * 1024)
      out.push({ name, mime: p.mimeType, attachmentId: p.body.attachmentId });
    (p.parts || []).forEach(walk);
  };
  walk(payload);
  return out;
}

function textOf(payload) {
  const plain = [], html = [];
  const walk = (p) => {
    if (p.body?.data && !p.filename) (p.mimeType === "text/html" ? html : plain).push(decode(p.body.data).toString("utf8"));
    (p.parts || []).forEach(walk);
  };
  walk(payload);
  return (plain.join("\n") || html.join("\n").replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, " ").replace(/<br\s*\/?>|<\/(p|div|tr)>/gi, "\n").replace(/<[^>]+>|&nbsp;/gi, " "));
}

/**
 * Which order a stamped DR belongs to, or why we can't say.
 * Evidence: the VIN printed on the DR, our ref printed on it, and a "Load ID: <ref>/<lot>" the trucker
 * quoted. All of it has to agree, and at least one has to be a VIN or a printed/quoted ref.
 */
async function matchOrder(read, subject, body) {
  const loadRefs = [...new Set([...`${subject}\n${body}`.matchAll(/\b(\d{5})\/\d{5,}/g)].map((m) => m[1]))];
  const found = new Map(); // _id → { order, via: [] }
  const add = (order, via) => { if (order) { const e = found.get(String(order._id)) || { order, via: [] }; e.via.push(via); found.set(String(order._id), e); } };

  if (read.vin.length === 17) add(await Order.findOne({ vin: read.vin, status: { $ne: "Canceled" } }).sort({ _id: -1 }), "VIN");
  if (/^\d{5}$/.test(read.refNumber)) add(await Order.findOne({ refNumber: read.refNumber }), "ref on the DR");
  for (const r of loadRefs) add(await Order.findOne({ refNumber: r }), `load ID ${r}`);

  if (!found.size) return { why: `no order matches VIN ${read.vin || "(unread)"}${read.refNumber ? `, ref ${read.refNumber}` : ""}${loadRefs.length ? `, load ${loadRefs.join("/")}` : ""}` };
  if (found.size > 1) return { why: `it points at more than one order (${[...found.values()].map((e) => `${e.order.refNumber} by ${e.via.join(" + ")}`).join("; ")})` };
  const { order, via } = [...found.values()][0];
  if (order.status === "Canceled") return { why: `order ${order.refNumber} is canceled` };

  // A VIN read off a photo that disagrees with the order means a different car
  if (read.vin.length === 17 && compareVin(read.vin, order.vin) === "mismatch")
    return { why: `the DR shows VIN ${read.vin} but order ${order.refNumber} is VIN ${order.vin}` };
  if (read.vin.length >= 6 && read.vin.length < 17 && !String(order.vin || "").toUpperCase().endsWith(read.vin.slice(-6)))
    return { why: `the DR shows VIN …${read.vin.slice(-6)} but order ${order.refNumber} is VIN ${order.vin}` };
  return { order, via };
}

async function notifyMe(subject, text) {
  await sendRaw([
    `From: ${fromHeader()}`, `To: ${process.env.GMAIL_USER}`,
    `Subject: ${encSubject(subject)}`,
    "MIME-Version: 1.0", 'Content-Type: text/plain; charset="UTF-8"', "", text.replace(/\n/g, "\r\n"),
  ]);
}

/** Put the stamped DR in the order's Drive folder (once) and on the order; move the status on. */
async function fileDr(order, file, read) {
  if (!order.driveFolderId) throw new Error(`order ${order.refNumber} has no Drive folder`);
  const list = await drive.files.list({ q: `'${order.driveFolderId}' in parents and trashed = false`, fields: "files(md5Checksum)", pageSize: 1000, supportsAllDrives: true, includeItemsFromAllDrives: true });
  if ((list.data.files || []).some((f) => f.md5Checksum === md5(file.data))) return { added: false };

  const ext = (path.extname(file.name) || (/pdf/i.test(file.mime) ? ".pdf" : ".jpg")).toLowerCase();
  const name = `${order.refNumber} Stamped DR${ext}`;
  const up = await uploadBufferToDrive(file.data, name, file.mime || "application/octet-stream", order.driveFolderId);

  const fresh = await Order.findById(order._id);
  const before = fresh.status;
  fresh.files.push({ label: "Stamped DR", originalName: file.name, filename: up.name || name, driveFileId: up.id, path: up.webViewLink, mimetype: file.mime, uploadedAt: new Date() });
  fresh.timeline.push({ action: "Stamped DR Filed", details: `Stamped dock receipt found in an email${read.stampText ? ` ("${read.stampText}")` : ""} and filed automatically.`, createdAt: new Date() });
  // Same rule as uploading a "Stamped DR" by hand (routes/orders.js STATUS_FLOW)
  if (["New Order", "Awaiting Pickup", "Picked Up", "Delivered"].includes(fresh.status)) {
    fresh.status = "Waiting to Sail";
    fresh.timeline.push({ action: "Status Changed", details: `Auto-updated from "${before}" to "Waiting to Sail" on Stamped DR upload.`, createdAt: new Date() });
  }
  await fresh.save();
  if (fresh.status !== before) {
    if (fresh.driveFolderId) {
      const { folderForStatus } = require("../routes/orders");
      if (folderForStatus) moveDriveFolder(fresh.driveFolderId, folderForStatus(fresh.status)).catch((e) => console.warn("[stamped-dr] Drive move failed:", e.message));
    }
    require("../utils/customerNotices").notifyStatus(fresh, before);
  }
  return { added: true, movedTo: fresh.status !== before ? fresh.status : "" };
}

async function dispatchText(file) {
  const tmp = path.join(os.tmpdir(), `stampeddr-${file.driveFileId}.pdf`);
  try {
    await downloadDriveFile(file.driveFileId, tmp);
    return { buffer: fs.readFileSync(tmp) };
  } finally { try { fs.unlinkSync(tmp); } catch {} }
}

/**
 * The trucker's bill, made from the order's latest Dispatch sheet like the order page's button does.
 * Returns a sentence saying what happened.
 */
// Baltimore terminals charge a no-title delivery fee, which the driver usually pays: it goes on the bill
const NO_TITLE_FEE = { APS: 47.5, TARTAN: 75 };

async function makeBill(order, message, read = {}) {
  const sheets = (order.files || []).filter((f) => f.label === "Dispatch" && f.driveFileId);
  const sheet = sheets[sheets.length - 1];
  if (!sheet) return "No bill: the order has no Dispatch sheet.";
  // Any towing bill on the order (made by hand or from this sheet) means the trucker is already billed
  if (await Expense.exists({ $or: [{ sourceFileId: sheet.driveFileId }, { orderId: order._id, category: "Towing / Transport" }, { orderRef: order.refNumber, category: "Towing / Transport" }] })) return "Bill not created: the order already has a trucker bill.";

  const { buffer } = await dispatchText(sheet);
  const sheetText = (await require("pdf-parse")(buffer)).text;
  const fromSelf = message.fromAddress === SELF();
  if (!fromSelf && !fromCarrier({ from: message.from, subject: message.subject, body: message.body }, order, sheetText))
    return `No bill: the sender (${message.fromAddress}) doesn't look like the carrier on the dispatch sheet${order.dispatchCarrier ? ` (${order.dispatchCarrier})` : ""}. Create it from the Dispatch file if it's right.`;

  const row = await parseDispatchSheet(buffer, { orderRef: order.refNumber, orderId: order._id, sourceFileId: sheet.driveFileId });
  if (!row.total) return "No bill: couldn't read the price on the dispatch sheet.";
  if (row.vin && order.vin && compareVin(row.vin, order.vin) === "mismatch") return `No bill: the dispatch sheet VIN ${row.vin} isn't this order's VIN.`;
  // The same extra driver fees the button adds
  const fees = order.charges?.driverFees || [];
  // cost = what the driver charges; older fees only have amount
  row.lineItems = fees.map((f) => ({ description: f.description, amount: f.cost ?? f.amount })).filter((l) => Number(l.amount) > 0);
  // No-title car delivered to a Baltimore terminal: add that terminal's fee (APS $47.50, Tartan $75)
  let feeNote = "";
  const noTitle = order.titleStatus === "No Title" || /NO TITLE/i.test(read.stampText || "");
  if (noTitle && /baltimore/i.test(order.pol || "") && !row.lineItems.some((l) => /title/i.test(l.description || ""))) {
    // What the stamped form says was paid beats the usual price list
    const fee = read.paid >= 20 && read.paid <= 200 ? read.paid : NO_TITLE_FEE[read.terminal];
    if (fee) { row.lineItems.push({ description: "NO TITLE", amount: fee }); feeNote = ` Includes the ${read.terminal || "terminal"} no-title fee of $${fee.toFixed(2)}.`; }
    else feeNote = " This is a no-title car at Baltimore but the stamp doesn't say APS or Tartan, so no no-title fee was added (APS $47.50, Tartan $75): add it by hand.";
  }
  // A copy of the sheet goes with the bill, as the button's parse step does
  try {
    const folderId = await getOrCreateFolder("DDG Expenses", "root");
    const up = await uploadBufferToDrive(buffer, `${Date.now()}-dispatch.pdf`, "application/pdf", folderId);
    row.billFileName = up.name; row.billDriveId = up.id; row.billDriveUrl = up.webViewLink;
  } catch (e) { console.warn("[stamped-dr] couldn't save a copy of the dispatch sheet:", e.message); }

  const r = await applyDispatchRows([row]);
  if (!r.created) return `No bill: ${r.skipped.join("; ") || "nothing to create"}.`;
  const total = row.total + (row.lineItems || []).reduce((s, l) => s + Number(l.amount || 0), 0);
  await Order.updateOne({ _id: order._id }, { $push: { timeline: { action: "Trucker Bill Created", details: `$${total.toFixed(2)} bill for ${row.carrier || order.dispatchCarrier || "the carrier"} created automatically from the dispatch sheet when the stamped DR arrived.`, createdAt: new Date() } } });
  return `Trucker bill created: $${total.toFixed(2)} for ${row.carrier || order.dispatchCarrier || "the carrier"} (unpaid, queued to pay).${feeNote}`;
}

/** Claim an email so a restart or a second server can't handle it twice; retries failed ones. */
async function claim(gmailId, subject) {
  try { return await StampedDrEmail.create({ gmailId, subject, result: "working" }); }
  catch (e) { if (e.code !== 11000) throw e; }
  return StampedDrEmail.findOneAndUpdate(
    { gmailId, attempts: { $lt: MAX_ATTEMPTS }, $or: [{ result: "error" }, { result: "working", updatedAt: { $lt: new Date(Date.now() - 15 * 60 * 1000) } }] },
    { result: "working", $inc: { attempts: 1 } },
    { new: true },
  );
}

async function handle(gmail, id) {
  const msg = (await gmail.users.messages.get({ userId: "me", id, format: "full" })).data;
  if (Number(msg.internalDate) < START) return null;
  const headers = msg.payload.headers || [];
  const subject = hdr(headers, "subject");
  const from = hdr(headers, "from");
  const fromAddress = (from.match(/[^\s<>"]+@[^\s<>"]+/) || [""])[0].toLowerCase();
  if (AUTOMATED.test(fromAddress)) return null;
  // The dock receipts we email out ("14664 Dock Receipt 2023 LEXUS…", usually Bcc'd to the trucker) are never stamped ones
  if (fromAddress === SELF() && (hdr(headers, "bcc") || /^\s*(re:\s*|fwd?:\s*)*\d{5}\s+dock\s*rec/i.test(subject))) return null;
  const attachments = attachmentsOf(msg.payload).slice(0, 5);
  if (!attachments.length) return null;

  const record = await claim(id, subject);
  if (!record) return null;
  const done = (result, detail, ref) => StampedDrEmail.updateOne({ _id: record._id }, { result, detail, ...(ref ? { ref } : {}) }).then(() => ({ subject, result, detail }));
  const message = { from, fromAddress, subject, body: textOf(msg.payload) };

  try {
    // Read each attachment; the first stamped dock receipt wins
    let hit = null, sawDr = false;
    for (const a of attachments) {
      const r = await gmail.users.messages.attachments.get({ userId: "me", messageId: id, id: a.attachmentId });
      const file = { name: a.name, mime: a.mime, data: Buffer.from(r.data.data, "base64url") };
      const read = await readStampedDr({ buffer: file.data, mime: file.mime, name: file.name });
      if (read.isDockReceipt) sawDr = true;
      // A DR the sender calls "stamped" counts even when the photo's stamp couldn't be read
      const says = /\bstamped\b|\bsdr\b|\bstamp\b/i.test(`${subject}\n${require("../utils/carrierSignal").newText(message.body)}`);
      if (read.isDockReceipt && (read.stamped || says)) { hit = { file, read: read.stamped ? read : { ...read, stampText: "the email says it is stamped" } }; break; }
    }
    if (!hit) return await done("none", sawDr ? "dock receipt without a terminal stamp" : "no dock receipt");

    const m = await matchOrder(hit.read, subject, message.body);
    if (!m.order) {
      await notifyMe(`NEEDS YOU: stamped DR not filed — ${subject}`,
        `A stamped dock receipt came in but I didn't file it:\n\n${subject}\nFrom: ${from}\n\nWhy: ${m.why}\n\nThe email is still in your inbox.`);
      return await done("held", m.why);
    }
    const order = m.order;
    // Already has its stamped DR (filed by hand or earlier): nothing to do, no bill either
    if ((order.files || []).some((f) => f.label === "Stamped DR")) return await done("none", `order ${order.refNumber} already has a Stamped DR`, order.refNumber);
    const filed = await fileDr(order, hit.file, hit.read);
    const fresh = await Order.findById(order._id);
    const bill = await makeBill(fresh, message, hit.read);
    await notifyMe(`STAMPED DR FILED – #${order.refNumber}${bill.startsWith("Trucker bill created") ? " + BILL" : ""}`,
      [`Order ${order.refNumber} (${[order.year, order.make, order.model].filter(Boolean).join(" ")}, VIN ${order.vin || "—"})`,
        `From: ${from}  —  "${subject}"`,
        `Stamp: ${hit.read.stampText || "found on the DR"}  (matched by ${m.via.join(" + ")})`, "",
        filed.added ? `Filed as Stamped DR${filed.movedTo ? `; status is now ${filed.movedTo}` : ""}.` : "That exact file was already on the order.",
        bill].join("\n"));
    return await done("filed", `${filed.added ? "filed" : "already filed"}; ${bill}`, order.refNumber);
  } catch (e) {
    // Gmail's per-minute quota (other bots share it): not this email's fault, so try it again next run
    if (isQuota(e)) { await StampedDrEmail.deleteOne({ _id: record._id }); throw e; }
    await done("error", e.message);
    if (record.attempts >= MAX_ATTEMPTS) await notifyMe(`NEEDS YOU: stamped DR bot failed — ${subject}`, `It failed ${MAX_ATTEMPTS} times: ${e.message}`).catch(() => {});
    throw e;
  }
}

const isQuota = (e) => e?.code === 429 || /quota|rate.?limit|userRateLimitExceeded/i.test(String(e?.message || ""));

const health = require("./botHealth");
let running = false;
async function runStampedDrBot() {
  if (running) return;
  running = true;
  try {
    const gmail = readClient();
    const ids = new Set();
    for (const q of queries()) for (const m of (await gmail.users.messages.list({ userId: "me", q, maxResults: 50 })).data.messages || []) ids.add(m.id);
    const finished = new Set((await StampedDrEmail.find({ gmailId: { $in: [...ids] }, result: { $in: ["none", "filed", "held"] } }).select("gmailId").lean()).map((r) => r.gmailId));
    // Oldest first, one at a time
    for (const id of [...ids].filter((x) => !finished.has(x)).sort((a, b) => a.localeCompare(b))) {
      try {
        const r = await handle(gmail, id);
        if (r && r.result !== "none") console.log(`[stamped-dr] ${r.result}: ${r.subject} — ${r.detail}`);
      } catch (e) {
        console.warn("[stamped-dr] failed:", e.message);
        if (isQuota(e)) break; // wait for the next run instead of hammering a limited Gmail
      }
    }
    health.ok("stamped-dr");
  } catch (e) {
    health.fail("stamped-dr", e);
    console.warn("[stamped-dr] scan failed:", e.message);
  } finally {
    running = false;
  }
}

function startStampedDrBot() {
  console.log("[stamped-dr] Started — checking every 5 minutes");
  health.watch("stamped-dr", "Stamped DR bot", 5 * 60 * 1000);
  setTimeout(runStampedDrBot, 90 * 1000);
  setInterval(runStampedDrBot, 5 * 60 * 1000);
}

module.exports = { startStampedDrBot, runStampedDrBot, matchOrder, attachmentsOf, makeBill };
