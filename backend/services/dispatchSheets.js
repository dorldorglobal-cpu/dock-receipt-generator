// When a carrier accepts a load, Central Dispatch emails "Load ID: <ref>… has been
// ACCEPTED by <carrier>". This fetches the signed dispatch sheet through CD's Dispatch
// Document API and files it on the order exactly as an upload would. The bill is still
// made from the sheet by hand. Needs live CD keys (test keys are refused for real loads).
// Turn off with DISPATCH_SHEETS=off.
const fs = require("fs");
const os = require("os");
const path = require("path");
const Order = require("../models/Order");
const cd = require("../utils/centralDispatch");
const { parseDispatch } = require("../utils/parseOrderDocs");
const { applyDispatchToOrder } = require("../utils/applyDispatch");
const { readClient } = require("../utils/releaseWatch");
const drive = require("../googleDrive");
const { sendEmail } = require("../utils/sendEmail");
const { liveListings, removeListing } = require("../routes/cdListing");

const DOCUMENT_API = "https://document-api.centraldispatch.com/dispatch-documents/id/dispatch";
// Drive: Website > New Orders, for an order that has no folder yet
const NEW_ORDERS_FOLDER = "1H1z3qz7Q9evi0RI3Bp2LHcVbIi72oAuj";

const addTimeline = (order, action, details) => order.timeline.push({ action, details, createdAt: new Date() });

function readAccepted(subject, body) {
  const m = String(subject).match(/Load ID:\s*(\d{4,6})\b.*?has been ACCEPTED by\s+(.+?)\s*$/i);
  const id = (String(body).match(/dispatch-sheet\/id\/([0-9a-f]{8}-[0-9a-f-]{27})/i) || [])[1];
  if (!m || !id) return null;
  const vin = ((String(body).match(/\bVIN\W+([A-HJ-NPR-Z0-9]{17})\b/i) || [])[1] || "").toUpperCase();
  return { ref: m[1], carrier: m[2], dispatchId: id.toLowerCase(), vin };
}

const tellOffice = (subject, body) =>
  sendEmail({ to: process.env.ALERT_EMAIL || process.env.GMAIL_USER, subject, body })
    .catch((e) => console.warn("[Dispatch sheets] alert email failed:", e.message));

const cityKey = (s) => String(s || "").toUpperCase().replace(/[^A-Z]/g, "");

// Posted to more than one destination: once a carrier takes one, the others come down.
// The one kept is the one going where the signed sheet goes; if that isn't clear, nothing is removed.
async function removeOtherListings(order, sheetCity, remove = removeListing, tell = tellOffice) {
  const up = liveListings(order);
  if (up.length < 2) return 0;
  const keep = up.filter((l) => cityKey(l.city) === cityKey(sheetCity));
  if (keep.length !== 1) {
    await tell(`CHECK LISTINGS – #${order.refNumber}`,
      `A carrier accepted #${order.refNumber}, and ${up.length} Central Dispatch listings are still up (${up.map((l) => l.city).join(", ")}).\n` +
      `I couldn't tell which one was accepted from the sheet, so I removed nothing. Please remove the extra one from the order page.`);
    return 0;
  }
  let removed = 0;
  for (const l of up.filter((x) => x !== keep[0])) {
    try {
      await remove(order, l.listingId, `Removed the extra listing to ${l.city}: the load was accepted for ${keep[0].city}.`);
      removed++;
    } catch (e) {
      await tell(`CHECK LISTINGS – #${order.refNumber}`, `The extra listing to ${l.city} for #${order.refNumber} couldn't be removed: ${e.message}`);
    }
  }
  return removed;
}

// null = not signed yet, try again later
async function fetchSheet(dispatchId) {
  const res = await fetch(`${DOCUMENT_API}/${dispatchId}/dispatch-sheet`, {
    headers: { Authorization: `Bearer ${await cd.getToken()}`, Accept: "application/pdf" },
  });
  if (res.status === 409) return null;
  if (!res.ok) throw Object.assign(new Error(`Central Dispatch ${res.status}: ${(await res.text()).slice(0, 200)}`), { status: res.status });
  return Buffer.from(await res.arrayBuffer());
}

// Returns true once there's nothing more to do for this email
async function fileSheet(accepted, received) {
  const order = await Order.findOne({ refNumber: accepted.ref });
  if (!order) return false;
  // The load ID is typed by hand on some posts, so the VIN has to agree
  if (accepted.vin && order.vin && accepted.vin !== order.vin.toUpperCase()) {
    console.warn(`[Dispatch sheets] ${accepted.ref}: VIN on the accepted email doesn't match the order`);
    return true;
  }
  if ((order.cdDispatchIds || []).includes(accepted.dispatchId)) return true;
  // Already uploaded by hand after the carrier accepted
  if ((order.files || []).some((f) => f.label === "Dispatch" && new Date(f.uploadedAt || 0).getTime() > received)) return true;

  const pdf = await fetchSheet(accepted.dispatchId);
  if (!pdf) return false;

  if (!order.driveFolderId) {
    const folder = await drive.createDriveFolder(`${order.refNumber} - ${[order.year, order.make, order.model].filter(Boolean).join(" ")} ${(order.vin || "").slice(-6)} : ${order.customerName || ""}`.trim(), NEW_ORDERS_FOLDER);
    order.driveFolderId = folder.id;
    order.driveFolderLink = folder.webViewLink;
  }
  const filename = `Dispatch Sheet ${order.refNumber} ${accepted.carrier.replace(/[^\w &.-]+/g, " ").trim()}.pdf`;
  const uploaded = await drive.uploadBufferToDrive(pdf, filename, "application/pdf", order.driveFolderId);
  order.files.push({ label: "Dispatch", originalName: filename, filename: uploaded.name || filename, driveFileId: uploaded.id, path: uploaded.webViewLink, mimetype: "application/pdf" });
  order.cdDispatchIds = [...(order.cdDispatchIds || []), accepted.dispatchId];
  addTimeline(order, "Dispatch Sheet Filed", `${accepted.carrier} accepted the load; the signed sheet was saved automatically.`);

  const tmp = path.join(os.tmpdir(), `dispatch_${accepted.dispatchId}.pdf`);
  let wrong = [], sheetCity = "";
  try {
    fs.writeFileSync(tmp, pdf);
    const parsed = await parseDispatch(tmp);
    sheetCity = parsed.deliveryCity;
    const r = applyDispatchToOrder(order, parsed, addTimeline);
    wrong = r.warnings.filter((w) => ["VIN", "Delivery destination"].includes(w.field));
    for (const w of r.warnings) addTimeline(order, "Dispatch Check", w.message);
    const cost = r.towingCostVerification;
    if (cost) addTimeline(order, "Dispatch Check", `Dispatch sheet price is $${cost.dispatchCost}; the order has $${cost.currentCost || 0}.`);
  } catch (e) {
    addTimeline(order, "Parse Failed", "Dispatch sheet saved, but it couldn't be read.");
    console.error(`[Dispatch sheets] ${accepted.ref}:`, e.message);
  } finally {
    try { fs.unlinkSync(tmp); } catch {}
  }

  const statusBefore = order.status;
  if (order.status === "New Order") {
    order.status = "Awaiting Pickup";
    addTimeline(order, "Status Changed", `Auto-updated from "New Order" to "Awaiting Pickup" on Dispatch upload.`);
  }
  await order.save();
  require("../utils/customerNotices").notifyStatus(order, statusBefore);
  console.log(`[Dispatch sheets] Filed ${accepted.ref} (${accepted.carrier})`);
  if (wrong.length) {
    await tellOffice(`CHECK ${wrong.map((w) => w.field.toUpperCase()).join(" + ")} – #${order.refNumber} (${accepted.carrier})`,
      `The signed dispatch sheet for #${order.refNumber}, VIN ${order.vin || "—"}, doesn't match the order:\n\n` +
      `${wrong.map((w) => w.message).join("\n")}\n\nCheck it before the carrier delivers. The sheet is on the order.`);
  }
  await removeOtherListings(order.toObject(), sheetCity)
    .catch((e) => console.warn(`[Dispatch sheets] ${accepted.ref} listings:`, e.message));
  return true;
}

const health = require("./botHealth");
const finished = new Set(); // message ids with nothing left to do
let running = false;
let refused = false;

async function runDispatchSheets() {
  if (running) return;
  running = true;
  try {
    const gmail = readClient();
    const list = await gmail.users.messages.list({ userId: "me", q: "from:do-not-reply@centraldispatch.com subject:ACCEPTED newer_than:3d", maxResults: 50 });
    for (const { id } of (list.data.messages || []).reverse()) {
      if (finished.has(id)) continue;
      try {
        const { data } = await gmail.users.messages.get({ userId: "me", id, format: "full" });
        const subject = (data.payload.headers.find((h) => h.name.toLowerCase() === "subject") || {}).value || "";
        const texts = [];
        const walk = (p) => (p.parts ? p.parts.forEach(walk) : texts.push(Buffer.from(p.body?.data || "", "base64").toString("utf8")));
        walk(data.payload);
        const accepted = readAccepted(subject, texts.join("\n"));
        if (!accepted || (await fileSheet(accepted, Number(data.internalDate)))) finished.add(id);
      } catch (e) {
        // Refused = the keys can't see this account's loads; say it once, not every 5 minutes
        if (e.status === 401 || e.status === 403) {
          finished.add(id);
          if (!refused) console.warn("[Dispatch sheets] Central Dispatch refused these keys. Live credentials are needed.");
          refused = true;
        } else console.error(`[Dispatch sheets] message ${id}: ${e.message}`);
      }
    }
    health.ok("dispatch");
  } catch (e) {
    health.fail("dispatch", e);
    console.error("[Dispatch sheets]", e.message);
  } finally {
    running = false;
  }
}

function startDispatchSheets() {
  console.log("[Dispatch sheets] Started — checking every 5 minutes");
  health.watch("dispatch", "Dispatch sheets", 5 * 60 * 1000);
  runDispatchSheets();
  setInterval(runDispatchSheets, 5 * 60 * 1000);
}

module.exports = { startDispatchSheets, runDispatchSheets, readAccepted, fileSheet, removeOtherListings };
