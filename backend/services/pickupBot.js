// Pickup bot: every 5 minutes, reads the office's new "PICK UP FOR …" emails and
// creates the order. Anything it isn't sure of waits on Email Pickups for review.
// It never posts to Central Dispatch — that stays a click on the order.
// Turn off with PICKUP_BOT=off.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { google } = require("googleapis");
const Order = require("../models/Order");
const EmailOrder = require("../models/EmailOrder");
const { parseBuyerReceipt } = require("../utils/parseOrderDocs");
const { decodeVin } = require("../utils/vinDecode");
const { podToShippingLine } = require("../utils/warehouses");
const Pricing = require("../models/Pricing");
const AddressBook = require("../models/AddressBook");
const { findTowRate } = require("../utils/towRate");
const { createEmailOrder, attachEmailPdf, containerWarehouse } = require("../utils/createEmailOrder");
const { readFormPdf } = require("../utils/orderRequestForm");
const { readBuyerPdf } = require("../utils/receiptBuyer");
const { uploadBufferToDrive } = require("../googleDrive");
const { parseSubject } = require("./copartPoller");
const { readPin } = require("../utils/readPin");
const { readNote, matchCustomer } = require("../utils/selfPickup");
const { CUSTOMER_SENDERS, readCustomerNote } = require("../utils/customerPickup");
const { sendDigest, markRead } = require("../utils/pickupDigest");
const { sendReceived } = require("../utils/pickupReply");
const { emailPdf } = require("../utils/emailPdf");

const SENDER = process.env.PICKUP_BOT_FROM || "info@dorldorgh.com";
// Our own inbox: pickups that came by WhatsApp are emailed here from it
const SELF = (process.env.GMAIL_USER || "dorldorglobal@gmail.com").toLowerCase();
// Copart emails us when a member assigns us a lot
const COPART = "member_pickup@copart.com";
// Only emails after the bot was switched on; older ones were entered by hand
const START = Date.parse("2026-12-10T01:45:00Z");

const decode = (d) => Buffer.from(d.replace(/-/g, "+").replace(/_/g, "/"), "base64");
const escapeRx = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function gmailClient() {
  const auth = new google.auth.OAuth2(process.env.GMAIL_CLIENT_ID, process.env.GMAIL_CLIENT_SECRET);
  auth.setCredentials({ refresh_token: process.env.GMAIL_READ_REFRESH_TOKEN || process.env.GMAIL_OAUTH_REFRESH_TOKEN });
  return google.gmail({ version: "v1", auth });
}

// Original request only: replies and forwards of the same car are ignored
const isRequest = (subject) => /^\s*PICK ?UP FOR/i.test(subject);
const subjectVin = (subject) => ((subject.match(/\b([A-HJ-NPR-Z0-9]{17})\b/i) || [])[1] || "").toUpperCase();

// These requests come from the Ghana office: the order's customer is the office, and
// the client is the consignee on its Order Request Form.
async function office() {
  const last = await Order.findOne({ source: "GHANA OFFICE" }).sort({ _id: -1 }).select("customerName").lean();
  return last?.customerName || "";
}

// RORO: the port the towing price list uses for this yard, and the terminal address we
// last used there on the same line
async function roroTerminal({ pickupCity, pickupState, pickupName, shippingLine }) {
  const rates = await Pricing.find({ type: "towing" }).lean();
  const port = findTowRate(rates, { city: pickupCity, state: pickupState, pickupName, requirePort: true })?.port;
  if (!port) return null;
  const last = await Order.findOne({
    requestType: "RORO", pol: new RegExp(`^${escapeRx(port)}$`, "i"),
    ...(shippingLine ? { shippingLine: new RegExp(escapeRx(shippingLine), "i") } : {}),
    deliveryAddress: { $nin: ["", null] }, deliveryZip: { $nin: ["", null] },
  }).sort({ _id: -1 }).select("deliveryName deliveryAddress deliveryCity deliveryState deliveryZip pol shippingLine").lean();
  if (!last) return null;
  const { _id, ...terminal } = last;
  return terminal;
}

async function readEmail(gmail, id) {
  const { data } = await gmail.users.messages.get({ userId: "me", id, format: "full" });
  const headers = data.payload.headers || [];
  const header = (n) => (headers.find((h) => h.name.toLowerCase() === n) || {}).value || "";
  let body = "";
  const pdfs = [];
  const walk = async (part) => {
    if (part.mimeType === "text/plain" && part.body?.data && !body) body = decode(part.body.data).toString("utf8");
    if (/\.pdf$/i.test(part.filename || "") || part.mimeType === "application/pdf") {
      let raw = part.body?.data;
      if (!raw && part.body?.attachmentId) {
        raw = (await gmail.users.messages.attachments.get({ userId: "me", messageId: id, id: part.body.attachmentId })).data.data;
      }
      if (raw) pdfs.push({ filename: part.filename || "receipt.pdf", data: decode(raw) });
    }
    for (const p of part.parts || []) await walk(p);
  };
  await walk(data.payload);
  return { id, threadId: data.threadId, headers, subject: header("subject"), from: header("from"), received: Number(data.internalDate), body, pdfs };
}

async function parsePdf(pdf) {
  const tmp = path.join(os.tmpdir(), `pickup_${Date.now()}_${Math.random().toString(36).slice(2)}.pdf`);
  fs.writeFileSync(tmp, pdf);
  try { return await parseBuyerReceipt(tmp); }
  catch { return {}; }
  finally { try { fs.unlinkSync(tmp); } catch {} }
}

const portCountry = (pod) => ({ LAGOS: "NIGERIA", APAPA: "NIGERIA", TEMA: "GHANA" })[pod] || "";

// The receipt's "RX 350" says more than the VIN's "RX"; otherwise the VIN is trusted,
// since receipt descriptions can come out jammed
function pickModel(decoded, parsed) {
  const d = String(decoded || "").toUpperCase(), p = String(parsed || "").trim().toUpperCase();
  return p && (!d || (p.startsWith(`${d} `) && p.length <= d.length + 8)) ? p : d;
}

// What the email says, and why it can't be created on its own (empty = safe to create).
// Two PDFs come with a request: the office's Order Request Form and the buyer receipt.
async function readRequest(email) {
  const vin = subjectVin(email.subject);
  const subj = parseSubject(email.headers);

  let form = null, formPdf = null, receipt = null, receiptPdf = null;
  for (const p of email.pdfs) {
    const asForm = await readFormPdf(p.data);
    if (asForm) {
      if (asForm.vin === vin) { form = asForm; formPdf = p; }
      continue;
    }
    const r = await parsePdf(p.data);
    if ((r.vin || "").toUpperCase() !== vin) continue;
    if (!receipt || (r.pickupZip && !receipt.pickupZip)) { receipt = r; receiptPdf = p; }
  }
  const f = form || {}, r = receipt || {};

  const requestType = /\bWAREHOUSE\b/i.test(email.subject) ? "Container" : subj.requestType || f.requestType || "";
  const pod = subj.pod || ((f.pod || "").match(/TEMA|LAGOS|APAPA|LOME|COTONOU|DAKAR|ABIDJAN|DURBAN/) || [])[0] || "";
  const shippingLine = subj.shippingLine || (requestType === "Container" ? "" : f.shippingLine || podToShippingLine(pod)) || "";
  const decoded = vin ? await decodeVin(vin) : null;
  const words = `${email.subject}\n${email.body}\n${email.pdfs.map((p) => p.filename).join("\n")}`;
  const pin = r.pin || readPin(words);

  // Consignee (dock receipt): a buyer with a foreign address on the auction receipt is the
  // consignee; for a US buyer it's the consignee on the Order Request Form
  const buyer = receiptPdf ? await readBuyerPdf(receiptPdf.data) : { foreign: null };
  const consignee = buyer.foreign
    ? { consigneeName: buyer.name, consigneeAddress: buyer.address, consigneeCity: buyer.city, consigneeCountry: buyer.country || portCountry(pod) }
    : { consigneeName: f.consigneeName || "", consigneeAddress: f.consigneeAddress || "", consigneeCity: f.consigneeCity || "", consigneeCountry: f.consigneeCountry || "" };
  const check = buyer.foreign ? (buyer.sure ? "" : "check the buyer name and address split")
    : buyer.foreign === null ? "couldn't read the buyer's address on the receipt, so the form's name is used"
    : f.fromImporter ? "the form has no consignee, so the importer is used" : "";

  const data = {
    gmailMessageId: email.id,
    customerName: await office(),
    source: "GHANA OFFICE",
    requestType,
    vin,
    lot: r.lotNumber || f.lotNumber || "",
    year: decoded?.year || r.year || "",
    make: decoded?.make || r.make || "",
    model: pickModel(decoded?.model, r.model),
    color: r.color || "",
    pickupName: r.pickupName || "",
    pickupAddress: r.pickupAddress || "",
    pickupCity: r.pickupCity || "",
    pickupState: (r.pickupState || "").slice(0, 2),
    pickupZip: r.pickupZip || "",
    buyerNumber: r.buyerNumber || "",
    pin,
    pod,
    shippingLine,
    deliveryName: requestType === "Container" ? subj.deliveryName : "",
    ...consignee,
    towingQuote: f.towingQuote || "",
    dispatchMethod: f.selfDispatch || /SELF[\s_-]*(DISPATCH|TOW|DELIVER)/i.test(words) ? "Self Dispatch" : "Post",
    pdfBuffer: receiptPdf?.data,
    pdfFilename: receiptPdf?.filename,
    bodyText: email.body,
  };

  const why = [];
  if (!requestType) why.push("RORO or Container not stated");
  if (!form) why.push("no Order Request Form for this VIN");
  if (!data.consigneeName) why.push("consignee not read");
  // A container the client brings in themselves needs no pickup yard
  const noPickupNeeded = requestType === "Container" && data.dispatchMethod === "Self Dispatch";
  if (!noPickupNeeded) {
    if (!receipt) why.push("no buyer receipt for this VIN");
    else if (!data.pickupCity || data.pickupState.length !== 2 || !data.pickupZip) why.push("pickup address not read");
  }
  if (!pod) why.push("destination port not stated");
  if (requestType === "RORO" && !why.length) {
    const terminal = await roroTerminal(data);
    if (terminal) Object.assign(data, terminal, { shippingLine: shippingLine || terminal.shippingLine });
    else why.push("loading port for this yard not in the towing list");
  }
  if (/NON[\s-]?RUN|FORK\s?LIFT|DOES\s?N[O']?T\s+(RUN|START)|INOP/i.test(words)) why.push("may not run");
  return { data, why, formPdf, check };
}

// A buyer account saved against another customer in the address book ("SMART MOTORS" is
// billed as its owner). Same matching as GET /api/address-book/lookup-buyer.
async function buyerAccountCustomer(buyerName) {
  const needle = String(buyerName || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  if (needle.length < 6) return "";
  const customers = await AddressBook.find({ type: "customer", buyerAccounts: { $exists: true, $not: { $size: 0 } } })
    .select("companyName buyerAccounts").lean();
  const hit = customers.find((c) => (c.buyerAccounts || []).some((account) => {
    const hay = String(account).toLowerCase().replace(/[^a-z0-9]/g, "");
    return hay.length >= 6 && (hay.includes(needle) || needle.includes(hay));
  }));
  return hit?.companyName || "";
}

// Pickups that are only an auction invoice plus a short note: emailed to ourselves, or sent
// by Copart when a member assigns us a lot (note.usual: nothing is stated, so follow the customer)
async function readSelfRequest(email, note) {
  const receipts = new Map(); // VIN → parsed invoice
  for (const p of email.pdfs) {
    const r = await parsePdf(p.data);
    const vin = (r.vin || "").toUpperCase();
    if (vin.length === 17 && r.lotNumber && !receipts.has(vin)) receipts.set(vin, { r, pdf: p });
  }
  if (!receipts.size) return null; // not an auction invoice, so not a pickup
  const [vin, { r, pdf }] = receipts.entries().next().value;

  const recent = await Order.aggregate([
    { $match: { customerName: { $nin: ["", null] } } },
    { $group: { _id: "$customerName", last: { $max: "$_id" } } },
    { $sort: { last: -1 } },
  ]);
  const names = recent.map((c) => c._id);
  const account = await buyerAccountCustomer(r.customerName);
  const customerName = matchCustomer(note.customer, "", names)
    || (account && (matchCustomer(account, "", names) || account))
    || matchCustomer("", r.customerName, names);
  // RORO unless the email says otherwise; port and shipping line follow the customer's last cars
  const past = customerName ? await Order.find({ customerName }).sort({ _id: -1 }).limit(8).select("requestType pod shippingLine").lean() : [];
  const requestType = note.requestType || "RORO";
  const pod = note.pod || (past[0]?.pod || "").toUpperCase();
  const lastRoro = past.find((o) => o.requestType === "RORO" && (o.pod || "").toUpperCase() === pod && o.shippingLine);
  const shippingLine = note.shippingLine || (requestType === "Container" ? "" : lastRoro?.shippingLine || podToShippingLine(pod)) || "";

  const buyer = await readBuyerPdf(pdf.data);
  const decoded = await decodeVin(vin);
  const data = {
    gmailMessageId: email.id,
    customerName,
    requestType,
    vin,
    lot: r.lotNumber,
    year: decoded?.year || r.year || "",
    make: decoded?.make || r.make || "",
    model: pickModel(decoded?.model, r.model),
    color: r.color || "",
    pickupName: r.pickupName || "",
    pickupAddress: r.pickupAddress || "",
    pickupCity: r.pickupCity || "",
    pickupState: (r.pickupState || "").slice(0, 2),
    pickupZip: r.pickupZip || "",
    buyerNumber: r.buyerNumber || "",
    pin: r.pin || note.pin,
    deliveryName: note.warehouse,
    condition: note.condition,
    towingQuote: note.towing,
    pod,
    shippingLine,
    // A foreign buyer is the consignee; otherwise the customer's usual one is copied
    ...(buyer.foreign ? { consigneeName: buyer.name, consigneeAddress: buyer.address, consigneeCity: buyer.city, consigneeCountry: buyer.country || portCountry(pod) } : {}),
    dispatchMethod: "Post",
    pdfBuffer: pdf.data,
    pdfFilename: pdf.filename,
    bodyText: email.body,
  };
  const check = buyer.foreign ? (buyer.sure ? "" : "check the buyer name and address split") : "no foreign buyer on the invoice, so the customer's usual consignee was copied";

  const why = [];
  if (receipts.size > 1) why.push("more than one car in the email");
  if (!customerName) why.push(`customer "${note.customer || r.customerName}" not found`);
  if (!pod) why.push("destination port not stated");
  if (!data.pickupCity || data.pickupState.length !== 2 || !data.pickupZip) why.push("pickup address not read");
  if (requestType === "RORO" && !why.length) {
    const terminal = await roroTerminal(data);
    if (terminal) Object.assign(data, terminal, { shippingLine: shippingLine || terminal.shippingLine });
    else why.push("loading port for this yard not in the towing list");
  }
  return { data, why, check };
}

// Only while nothing has been arranged around the old delivery; otherwise it's flagged
async function switchToContainer(order, named, subject) {
  if (order.requestType === "Container") return;
  const wh = containerWarehouse(named, order.pickupState);
  const arranged = order.status !== "New Order" || (order.cdListings || []).some((l) => !l.removedAt);
  if (!wh || arranged) {
    order.holds.push({ holdType: "Custom", note: `Check RORO or Container: the email "${subject}" says container, but this car is already posted or dispatched`, createdAt: new Date() });
  } else {
    const was = `${order.requestType} to ${order.deliveryName || "-"}`;
    Object.assign(order, {
      requestType: "Container", deliveryName: wh.name, deliveryLocation: wh.name, deliveryAddress: wh.address,
      deliveryCity: wh.city, deliveryState: wh.state, deliveryZip: wh.zip, pol: wh.pol, shippingLine: "",
    });
    order.timeline.push({ action: "Changed to Container", details: `From the email "${subject}": ${wh.name} (was ${was}).`, createdAt: new Date() });
  }
  await order.save();
}

const ignored = new Set(); // not requests: don't download them again every 5 minutes
const copartMail = new Set(); // Copart assignment emails the bot has looked at
const markedRead = new Set();

// Copart's emails are only notices; once the bot has dealt with one it needn't stay unread
async function handle(gmail, id) {
  await handleEmail(gmail, id);
  if (copartMail.has(id) && !markedRead.has(id)) {
    markedRead.add(id);
    await markRead([id]);
  }
}

async function handleEmail(gmail, id) {
  // Text first, so attachments are only downloaded for emails that look like pickups
  const head = await readText(gmail, id);
  const from = head.from.toLowerCase();
  const fromOffice = from.includes(SENDER) && isRequest(head.subject) && !!subjectVin(head.subject);
  const fromCopart = from.includes(COPART) && /assigned to you for pickup/i.test(head.subject);
  const note = fromCopart ? { customer: "", pod: "", shippingLine: "", requestType: "", pin: readPin(head.body), usual: true }
    : from.includes(SELF) ? readNote(head.subject, head.body) : readCustomerNote(head.from, head.subject, head.body);
  if (head.received < START || !(fromOffice || note)) {
    ignored.add(id);
    return;
  }
  const email = await readEmail(gmail, id);
  const own = note ? await readSelfRequest(email, note) : null;
  if (note && !own) {
    ignored.add(id);
    return;
  }
  if (fromCopart) copartMail.add(id);

  const vin = own ? own.data.vin : subjectVin(email.subject);
  const existing = await Order.findOne({ vin });
  if (existing) {
    // A second note about the same car is usually the PIN
    if (own?.data.pin && !existing.pin) {
      await Order.updateOne({ _id: existing._id }, { $set: { pin: own.data.pin } });
      existing.pin = own.data.pin;
    }
    // Forwarding a pickup with "TO NJ WAREHOUSE" switches that order to a container
    if (note?.requestType === "Container") await switchToContainer(existing, note.warehouse, email.subject.trim());
    await EmailOrder.create({ gmailMessageId: id, status: "approved", vin, orderId: existing._id, orderRef: existing.refNumber });
    return;
  }
  // A car still waiting for review is left alone, unless we've since said something about it
  // ourselves ("for NJ warehouse"): the newer email then takes its place
  const waiting = await EmailOrder.findOne({ vin, status: "pending" }).select("_id");
  const instructs = from.includes(SELF) && (note?.requestType || note?.pod || note?.pin);
  if (waiting && !instructs) return;
  if (waiting) await EmailOrder.updateOne({ _id: waiting._id }, { $set: { status: "rejected" } });

  const { data, why, formPdf, check } = own || await readRequest(email);
  const eo = await EmailOrder.create({ ...data, status: "pending", reviewReason: why.join(", ") });
  if (why.length) {
    console.log(`[Pickup Bot] ${vin} needs review: ${why.join(", ")}`);
    return;
  }
  // Checked again right before creating, in case someone just typed it in
  if (await Order.exists({ vin })) return;
  const order = await createEmailOrder(eo);
  await EmailOrder.updateOne({ _id: eo._id }, { $set: { auto: true } });
  // A hold when the consignee rule couldn't be applied cleanly
  // Anything else the customer asked for is held up where it gets seen
  const holds = [
    check && data.requestType !== "Container" && `Check consignee "${order.consigneeName || data.consigneeName || ""}" — ${check}`,
    note?.request && `Check customer request: "${note.request}"`,
  ].filter(Boolean).map((text) => ({ holdType: "Custom", note: text, createdAt: new Date() }));
  const push = {
    ...(holds.length ? { holds: { $each: holds } } : {}),
    timeline: { action: "Pickup Bot", details: `Created automatically from the email "${email.subject.trim()}".`, createdAt: new Date() },
  };
  if (formPdf && order.driveFolderId) {
    try {
      const file = await uploadBufferToDrive(formPdf.data, formPdf.filename, "application/pdf", order.driveFolderId);
      push.files = { $each: [{ label: "Order Request Form", originalName: formPdf.filename, filename: formPdf.filename, driveFileId: file.id, mimetype: "application/pdf" }] };
    } catch (e) { console.error("[Pickup Bot] form upload:", e.message); }
  }
  // A copy of the email goes under the order's Email document, like a hand-made print to PDF
  if (order.driveFolderId) {
    try {
      const name = `Email - ${(email.subject || "pickup").replace(/[\\/:*?"<>|\r\n]+/g, " ").trim().slice(0, 80)}.pdf`;
      const file = await uploadBufferToDrive(await emailPdf(email), name, "application/pdf", order.driveFolderId);
      push.files = { $each: [...(push.files?.$each || []), { label: "Email", originalName: name, filename: name, driveFileId: file.id, mimetype: "application/pdf" }] };
    } catch (e) { console.error("[Pickup Bot] email copy:", e.message); }
  }
  await Order.updateOne({ _id: order._id }, { $push: push });
  console.log(`[Pickup Bot] Created order ${order.refNumber} (${vin})`);
  // The order is in, so a reply that fails is only logged
  try {
    const to = await sendReceived(email);
    if (to) await Order.updateOne({ _id: order._id }, { $push: { timeline: { action: "Pickup Reply Sent", details: `"Received with thanks" → ${to}`, createdAt: new Date() } } });
  } catch (e) { console.error(`[Pickup Bot] reply for ${order.refNumber}:`, e.message); }
}

// The PIN usually follows in a reply to the request ("Re: PICK UP FOR … #VIN")
const replies = new Map(); // message id → { vin, pin, received }, so each is downloaded once

// Headers and text only: replies carry screenshots there's no need to download
async function readText(gmail, id) {
  const { data } = await gmail.users.messages.get({ userId: "me", id, format: "full" });
  const header = (n) => ((data.payload.headers || []).find((h) => h.name.toLowerCase() === n) || {}).value || "";
  const find = (part, type) => (part.mimeType === type && part.body?.data ? decode(part.body.data).toString("utf8")
    : (part.parts || []).reduce((found, p) => found || find(p, type), ""));
  // Copart's emails are HTML only
  const body = find(data.payload, "text/plain") || find(data.payload, "text/html")
    .replace(/<style[\s\S]*?<\/style>/gi, "").replace(/<br\s*\/?>|<\/(p|div|tr|li|h\d)>/gi, "\n").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&");
  return { subject: header("subject"), from: header("from"), received: Number(data.internalDate), body };
}

async function readReply(gmail, id) {
  if (!replies.has(id)) {
    const email = await readText(gmail, id);
    const fromOffice = /@dorldorgh\.com/i.test(email.from) && !isRequest(email.subject);
    replies.set(id, { vin: subjectVin(email.subject), pin: fromOffice ? readPin(email.body) : "", received: email.received });
  }
  return replies.get(id);
}

async function applyPin({ vin, pin, received }) {
  const order = await Order.findOne({ vin, status: { $nin: ["Completed", "Canceled"] } })
    .sort({ _id: -1 }).select("pin pinEmailAt refNumber").lean();
  if (!order) {
    // Still waiting for review: approving it will carry the PIN across
    await EmailOrder.updateMany({ vin, status: "pending" }, { $set: { pin } });
    return;
  }
  // Each PIN email counts once, so a PIN corrected on the order stays corrected
  if (order.pinEmailAt && received <= order.pinEmailAt.getTime()) return;
  const update = { $set: { pinEmailAt: new Date(received) } };
  // Older emails only fill a blank; a newer "new pin" replaces what's there
  if (order.pin !== pin && (!order.pin || received >= START)) {
    update.$set.pin = pin;
    update.$push = { timeline: { action: "PIN Received", details: `PIN ${pin} from the office's email${order.pin ? ` (was ${order.pin})` : ""}.`, createdAt: new Date() } };
    await EmailOrder.updateMany({ orderId: order._id }, { $set: { pin } });
    console.log(`[Pickup Bot] PIN added to order ${order.refNumber}`);
  }
  await Order.updateOne({ _id: order._id }, update);
}

// A Drive hiccup (or an order made before the folder fix) leaves the receipt unattached
async function attachMissingReceipts() {
  const made = await EmailOrder.find({ auto: true, createdAt: { $gte: new Date(START) }, pdfBuffer: { $exists: true } }).select("orderId").lean();
  const bare = await Order.find({ _id: { $in: made.map((e) => e.orderId) }, "files.label": { $ne: "Buyer Receipt" } });
  for (const order of bare) {
    const eo = await EmailOrder.findOne({ orderId: order._id, auto: true });
    if (eo?.pdfBuffer) await attachEmailPdf(order, eo);
  }
}

async function collectPins(gmail) {
  const list = await gmail.users.messages.list({ userId: "me", q: "from:dorldorgh.com subject:(PICK UP FOR) newer_than:4d", maxResults: 100 });
  const done = new Set(); // newest first: only the latest PIN for each car counts
  for (const msg of list.data.messages || []) {
    try {
      const reply = await readReply(gmail, msg.id);
      if (!reply.vin || !reply.pin || done.has(reply.vin)) continue;
      done.add(reply.vin);
      await applyPin(reply);
    } catch (e) { console.error(`[Pickup Bot] PIN message ${msg.id}: ${e.message}`); }
  }
}

const health = require("./botHealth");
let running = false;
async function runPickupBot() {
  if (running) return;
  running = true;
  try {
    const gmail = gmailClient();
    const since = `has:attachment newer_than:3d after:${Math.floor(START / 1000)}`;
    const found = [];
    for (const q of [`from:${SENDER} subject:(PICK UP FOR) ${since}`, `from:${SELF} to:${SELF} filename:pdf ${since}`, `from:${COPART} ${since}`,
      ...Object.keys(CUSTOMER_SENDERS).map((address) => `from:${address} filename:pdf ${since}`)]) {
      found.push(...((await gmail.users.messages.list({ userId: "me", q, maxResults: 100 })).data.messages || []));
    }
    const done = new Set(await EmailOrder.distinct("gmailMessageId"));
    // Oldest first, so order numbers follow the order the emails came in
    // Gmail ids grow with time
    for (const msg of found.sort((a, b) => a.id.localeCompare(b.id))) {
      if (done.has(msg.id) || ignored.has(msg.id)) continue;
      try { await handle(gmail, msg.id); }
      catch (e) { console.error(`[Pickup Bot] message ${msg.id}: ${e.message}`); }
    }
    await collectPins(gmail);
    await attachMissingReceipts();
    await sendDigest(new Date(START));
    health.ok("pickup");
  } catch (e) {
    health.fail("pickup", e);
    console.error("[Pickup Bot]", e.message);
  } finally {
    running = false;
  }
}

function startPickupBot() {
  console.log("[Pickup Bot] Started — checking every 5 minutes");
  health.watch("pickup", "Pickup bot", 5 * 60 * 1000);
  runPickupBot();
  setInterval(runPickupBot, 5 * 60 * 1000);
}

module.exports = { startPickupBot, runPickupBot, handle, collectPins, readText, readSelfRequest, switchToContainer, readEmail, readRequest, isRequest, subjectVin };
