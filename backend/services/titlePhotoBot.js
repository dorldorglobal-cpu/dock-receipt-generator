// Title photo bot: every 5 minutes, reads "<ref> title" emails (Lauren's, or ones you send
// yourself), uploads the photos to that order's Drive folder as Title files, then marks the
// email read and archives it. If the VIN on the title belongs to a different car, or there's
// no such order, nothing is uploaded, the email stays put and you get a note saying why.
// Turn off with TITLE_PHOTO_BOT=off.
const crypto = require("crypto");
const Order = require("../models/Order");
const TitleEmail = require("../models/TitleEmail");
const { drive, createDriveFolder, uploadBufferToDrive } = require("../googleDrive");
const { readClient, sendRaw, fromHeader } = require("../utils/releaseWatch");

const NEW_ORDERS_FOLDER = "1H1z3qz7Q9evi0RI3Bp2LHcVbIi72oAuj"; // same as routes/orders.js OUTSTANDING
// Only emails from the switch-on point; earlier titles were uploaded by hand
const START = Date.parse("2026-12-09T18:00:00Z");
const MAX_ATTEMPTS = 3;

const senders = () => (process.env.TITLE_PHOTO_SENDERS || `lauren.levy@ymail.com,${process.env.GMAIL_USER || ""}`)
  .toLowerCase().split(",").map((s) => s.trim()).filter(Boolean);
const query = () => `from:(${senders().join(" OR ")}) subject:title has:attachment newer_than:7d`;

const hdr = (headers, name) => (headers.find((h) => h.name.toLowerCase() === name) || {}).value || "";
const encSubject = (s) => `=?UTF-8?B?${Buffer.from(s).toString("base64")}?=`;

/**
 * The order number, only from a subject that is just "<ref> title" ("14603 back of title",
 * "Fwd: 14572 titles"). "14576 no title fee" and anything else wordier is left alone.
 */
function refFromSubject(subject) {
  const s = String(subject || "").replace(/^\s*((re|fw|fwd)\s*:\s*)+/i, "").trim();
  const m = s.match(/^#?\s*(\d{4,6})\s*[-:,]?\s*((front|back)(\s*(and|&|\/)\s*(front|back))?(\s+of)?\s+)?titles?(\s*[-,]?\s*(front|back)(\s*(and|&|\/)\s*(front|back))?)?(\s+(pics?|photos?|\d))?\s*[.!]?$/i);
  return m ? m[1] : null;
}

/** Photos and PDFs attached to the message (signature logos are too small to count). */
function titleAttachments(payload) {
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

// Claude won't take very large photos, so send a smaller copy (the original is what gets filed).
// sharp resizes without unpacking the whole photo in memory; doing that in JS crashed the server.
async function shrinkPhoto(buffer) {
  if (buffer.length <= 3.5 * 1024 * 1024) return buffer;
  const sharp = require("sharp");
  sharp.cache(false);
  sharp.concurrency(1);
  return sharp(buffer).rotate().resize(2600, 2600, { fit: "inside", withoutEnlargement: true }).jpeg({ quality: 85 }).toBuffer();
}

/** The VIN printed on the title, or "" plus why there isn't one. */
async function readVin(files) {
  try {
    const { extractTitleFields } = require("../utils/titleOcr");
    const images = files.filter((f) => !/pdf/i.test(f.mime));
    if (!images.length) return { vin: "", why: "no photos, only PDF" };
    const photos = [];
    for (const f of images) { // one at a time, to keep memory down
      const jpeg = /jpe?g/i.test(f.mime);
      photos.push({ buffer: jpeg ? await shrinkPhoto(f.data) : f.data, mimetype: f.mime, filename: f.name });
    }
    const { vin } = await extractTitleFields(photos);
    const clean = vin.replace(/[^A-Z0-9]/g, "");
    return { vin: clean, why: clean.length === 17 ? "" : `read "${clean}"` };
  } catch (e) {
    console.warn("[title-photo] couldn't read the VIN:", e.message);
    return { vin: "", why: e.message.slice(0, 200) };
  }
}

/** "match" (one misread character allowed), "mismatch", or "unread". */
function compareVin(read, orderVin) {
  const a = String(read || "").toUpperCase(), b = String(orderVin || "").toUpperCase().trim();
  if (a.length !== 17 || b.length !== 17) return "unread";
  let diff = 0;
  for (let i = 0; i < 17; i++) if (a[i] !== b[i]) diff++;
  return diff <= 1 ? "match" : "mismatch";
}

async function ensureFolder(order) {
  if (order.driveFolderId) return order.driveFolderId;
  const folderName = [
    `${order.refNumber} -`,
    [order.year, order.make].filter(Boolean).join(" "),
    (order.vin || "").slice(-6),
    order.customerName ? `: ${order.customerName}` : "",
  ].filter(Boolean).join(" ").trim();
  const folder = await createDriveFolder(folderName, NEW_ORDERS_FOLDER);
  await Order.updateOne({ _id: order._id }, { driveFolderId: folder.id, driveFolderLink: folder.webViewLink });
  return folder.id;
}

/** Upload what isn't already in the folder (same bytes = same photo) and list it on the order. */
async function fileOnOrder(order, files) {
  const folderId = await ensureFolder(order);
  const list = await drive.files.list({ q: `'${folderId}' in parents and trashed = false`, fields: "files(md5Checksum)", pageSize: 1000 });
  const have = new Set((list.data.files || []).map((f) => f.md5Checksum).filter(Boolean));
  const added = [];
  for (const f of files) {
    const md5 = crypto.createHash("md5").update(f.data).digest("hex");
    if (have.has(md5)) continue;
    have.add(md5);
    const name = `${order.refNumber} title - ${f.name}`;
    const up = await uploadBufferToDrive(f.data, name, f.mime, folderId);
    await Order.updateOne({ _id: order._id }, {
      $push: {
        files: { label: "Title", originalName: f.name, filename: up.name, driveFileId: up.id, path: up.webViewLink, mimetype: f.mime },
        timeline: { action: "File Uploaded", details: `Title uploaded from email: ${f.name}.`, createdAt: new Date() },
      },
    });
    added.push(name);
  }
  return added;
}

/** The title is in hand and it's this car's: say so on the order. */
async function markTitleReceived(orderId) {
  const order = await Order.findById(orderId);
  const open = (order.holds || []).filter((h) => h.holdType === "No Title" && !h.resolvedAt);
  if (order.titleStatus === "Title" && !open.length) return false;
  const was = order.titleStatus || "Pending";
  order.titleStatus = "Title";
  open.forEach((h) => { h.resolvedAt = new Date(); });
  order.timeline.push({ action: "Title Status", details: `Title status ${was} → Title (title photo received, VIN matches).`, createdAt: new Date() });
  await order.save();
  return true;
}

async function notifyMe(subject, why) {
  await sendRaw([
    `From: ${fromHeader()}`, `To: ${process.env.GMAIL_USER}`,
    `Subject: ${encSubject("NEEDS YOU: title photos not uploaded — " + subject)}`,
    "MIME-Version: 1.0", 'Content-Type: text/plain; charset="UTF-8"', "",
    `The title photos from this email were not uploaded:\r\n\r\n${subject}\r\n\r\nWhy: ${why}\r\n\r\nThe email is still where it was.`,
  ]);
}

/** Claim an email so a restart or a second server can't file it twice; retries failed ones. */
async function claim(gmailId, subject, ref) {
  try { return await TitleEmail.create({ gmailId, subject, ref, result: "working" }); }
  catch (e) { if (e.code !== 11000) throw e; }
  return TitleEmail.findOneAndUpdate(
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
  const ref = refFromSubject(subject);
  const from = (hdr(msg.payload.headers, "from").match(/[^\s<>"]+@[^\s<>"]+/) || [""])[0].toLowerCase();
  const attachments = titleAttachments(msg.payload);
  if (!ref || !senders().includes(from) || !attachments.length) return null;

  const record = await claim(id, subject, ref);
  if (!record) return null;
  const done = (result, detail) => TitleEmail.updateOne({ _id: record._id }, { result, detail }).then(() => ({ subject, result, detail }));
  const hold = async (why) => { await notifyMe(subject, why); return done("held", why); };

  try {
    const order = await Order.findOne({ refNumber: ref });
    if (!order) return await hold(`there is no order ${ref}`);
    if (order.status === "Canceled") return await hold(`order ${ref} is canceled`);

    const files = [];
    for (const a of attachments) {
      const r = await gmail.users.messages.attachments.get({ userId: "me", messageId: id, id: a.attachmentId });
      files.push({ name: a.name, mime: a.mime, data: Buffer.from(r.data.data, "base64url") });
    }

    const { vin, why } = await readVin(files);
    const check = compareVin(vin, order.vin);
    if (check === "mismatch")
      return await hold(`the title shows VIN ${vin} but order ${ref} is VIN ${order.vin}`);

    const added = await fileOnOrder(order, files);
    const received = check === "match" && await markTitleReceived(order._id);

    let archived = true;
    try { await gmail.users.messages.modify({ userId: "me", id, requestBody: { removeLabelIds: ["UNREAD", "INBOX"] } }); }
    catch (e) { archived = false; console.warn("[title-photo] couldn't archive the email:", e.message); }

    return done("uploaded", [
      added.length ? `${added.length} file(s) added to ${ref}` : `already in ${ref}`,
      check === "match" ? "VIN matches" : `VIN not checked (${why || "order has no 17-character VIN"})`,
      received ? "marked Title received" : "",
      archived ? "email archived" : "email NOT archived",
    ].filter(Boolean).join(", "));
  } catch (e) {
    await done("error", e.message);
    if (record.attempts >= MAX_ATTEMPTS) await notifyMe(subject, `it failed ${MAX_ATTEMPTS} times (${e.message})`).catch(() => {});
    throw e;
  }
}

let running = false;
async function runTitlePhotoBot() {
  if (running) return;
  running = true;
  try {
    const gmail = readClient();
    const list = await gmail.users.messages.list({ userId: "me", q: query(), maxResults: 50 });
    const ids = (list.data.messages || []).map((m) => m.id);
    const finished = new Set((await TitleEmail.find({ gmailId: { $in: ids }, result: { $in: ["uploaded", "held"] } })
      .select("gmailId").lean()).map((r) => r.gmailId));
    // Oldest first, one at a time (title photos are big)
    for (const id of ids.filter((x) => !finished.has(x)).reverse()) {
      try {
        const r = await handle(gmail, id);
        if (r) console.log(`[title-photo] ${r.result}: ${r.subject} — ${r.detail}`);
      } catch (e) { console.warn("[title-photo] failed:", e.message); }
    }
  } catch (e) {
    console.warn("[title-photo] scan failed:", e.message);
  } finally {
    running = false;
  }
}

function startTitlePhotoBot() {
  setTimeout(runTitlePhotoBot, 60 * 1000);
  setInterval(runTitlePhotoBot, 5 * 60 * 1000);
}

module.exports = { startTitlePhotoBot, runTitlePhotoBot, refFromSubject, titleAttachments, compareVin, shrinkPhoto };
