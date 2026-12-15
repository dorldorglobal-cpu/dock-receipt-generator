// Central Dispatch emails "Load ID: <ref>… has been PICKED UP by <carrier>" and "… DELIVERED by …".
// This moves the order to Picked Up / Delivered, which sends the customer the usual status email.
// Truckers who don't mark it but send the title or ask for the dock receipt count too (utils/carrierSignal.js).
// Statuses only move forward; Canceled and Problem / Hold orders are left alone.
// Turn off with CD_STATUS=off.
const fs = require("fs");
const os = require("os");
const path = require("path");
const Order = require("../models/Order");
const { FLOW } = require("../utils/loadStatus");
const { readClient } = require("../utils/releaseWatch");
const { pickupSignal, mentions, fromCarrier } = require("../utils/carrierSignal");
const health = require("./botHealth");

// Older emails are ignored, so switching this on doesn't email customers about old pickups
const SINCE = Date.parse("2026-12-14T20:55:00Z");
const MESSAGES_SINCE = Date.parse("2026-12-15T04:03:52Z");

// The emails carry no VIN, only the load ID and "YMM 2016 Mercedes-Benz GLE"
function readStatus(subject, body) {
  const m = String(subject).match(/Load ID:\s*(\d{4,6})\b.*?has been (PICKED UP|DELIVERED) by\s+(.+?)\s*$/i);
  if (!m) return null;
  const year = (String(body).replace(/<[^>]+>|&nbsp;/g, " ").match(/\bYMM\s+((?:19|20)\d\d)\b/) || [])[1] || "";
  return { ref: m[1], status: m[2].toUpperCase() === "DELIVERED" ? "Delivered" : "Picked Up", carrier: m[3], year };
}

/** Changes the order in memory; the caller saves it. Returns false when there's nothing to do. */
function applyStatus(order, event) {
  const before = order.status || "New Order";
  const rank = FLOW.indexOf(before);
  if (rank < 0 || rank >= FLOW.indexOf(event.status)) return false;
  // A load ID typed wrong would point at someone else's car
  if (event.year && order.year && String(order.year) !== event.year) return false;
  const action = `Carrier ${event.status}`;
  // Said once already: if the status was changed back by hand since, leave it that way
  if ((order.timeline || []).some((t) => t.action === action)) return false;
  order.status = event.status;
  order.timeline.push({ action, details: `${event.carrier} ${event.note || `marked the load ${event.status.toLowerCase()} on Central Dispatch`}. Status "${before}" → "${event.status}".`, createdAt: new Date() });
  return true;
}

async function sheetText(order) {
  const file = (order.files || []).filter((f) => f.label === "Dispatch" && f.driveFileId).pop();
  if (!file) return "";
  const tmp = path.join(os.tmpdir(), `carrier-${file.driveFileId}.pdf`);
  try {
    await require("../googleDrive").downloadDriveFile(file.driveFileId, tmp);
    return (await require("pdf-parse")(fs.readFileSync(tmp))).text;
  } finally { try { fs.unlinkSync(tmp); } catch {} }
}

/** An email or text from a trucker: which dispatched cars it shows as picked up */
async function carrierEvents(message) {
  const note = pickupSignal(message);
  if (!note) return [];
  const all = `${message.subject}\n${message.body}`;
  const waiting = await Order.find({ status: "Awaiting Pickup" }).select("refNumber vin lotNumber customerEmail dispatchCarrier files").lean();
  const events = [];
  for (const o of waiting.filter((w) => mentions(w, all))) {
    if (fromCarrier(message, o, await sheetText(o))) {
      events.push({ ref: o.refNumber, status: "Picked Up", carrier: o.dispatchCarrier || "The carrier", note, year: "" });
    }
  }
  return events;
}

async function handle(event) {
  const order = await Order.findOne({ refNumber: event.ref });
  if (!order) return;
  const before = order.status;
  if (!applyStatus(order, event)) return;
  await order.save();
  if (order.driveFolderId) {
    const { moveDriveFolder } = require("../googleDrive");
    const { folderForStatus } = require("../routes/orders");
    if (folderForStatus) moveDriveFolder(order.driveFolderId, folderForStatus(order.status)).catch((e) => console.warn("[cd-status] Drive move failed:", e.message));
  }
  require("../utils/customerNotices").notifyStatus(order, before);
  console.log(`[cd-status] ${event.ref} → ${event.status} (${event.carrier})`);
}

async function readMessage(gmail, id) {
  const { data } = await gmail.users.messages.get({ userId: "me", id, format: "full" });
  const header = (n) => (data.payload.headers.find((h) => h.name.toLowerCase() === n) || {}).value || "";
  const plain = [], html = [];
  let hasAttachment = false;
  const walk = (p) => {
    if (p.filename && p.body?.attachmentId) hasAttachment = true;
    else if (p.body?.data) (p.mimeType === "text/html" ? html : plain).push(Buffer.from(p.body.data, "base64").toString("utf8"));
    (p.parts || []).forEach(walk);
  };
  walk(data.payload);
  // Some senders put HTML in the plain-text part too
  const body = (plain.join("\n") || html.join("\n")).replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>|<\/(p|div|tr)>/gi, "\n").replace(/<![^>]*>|<\/?[a-z][^>]*>|&nbsp;/gi, " ");
  return { from: header("from"), subject: header("subject"), body, html: html.join("\n"), hasAttachment, at: Number(data.internalDate) };
}

const finished = new Set();
let running = false;

async function runPickupDelivery() {
  if (running) return;
  running = true;
  try {
    const gmail = readClient();
    const search = async (q) => ((await gmail.users.messages.list({ userId: "me", maxResults: 100, q })).data.messages || []).reverse();
    const notices = await search('from:do-not-reply@centraldispatch.com {subject:"PICKED UP by" subject:"DELIVERED by"} newer_than:3d');
    const messages = await search('-from:me -from:centraldispatch.com {"dock receipt" "dock recipt" "bill of lading" DR title picked} newer_than:2d');
    // Oldest first, so a pickup is recorded before its delivery
    for (const [list, fromCd] of [[notices, true], [messages, false]]) {
      for (const { id } of list) {
        if (finished.has(id)) continue;
        try {
          const m = await readMessage(gmail, id);
          if (fromCd) {
            const event = m.at >= SINCE && readStatus(m.subject, `${m.body}\n${m.html}`);
            if (event) await handle(event);
          } else if (m.at >= MESSAGES_SINCE) {
            for (const event of await carrierEvents(m)) await handle(event);
          }
          finished.add(id);
        } catch (e) {
          console.error(`[cd-status] message ${id}: ${e.message}`);
        }
      }
    }
    health.ok("cd-status");
  } catch (e) {
    health.fail("cd-status", e);
    console.error("[cd-status]", e.message);
  } finally {
    running = false;
  }
}

function startPickupDelivery() {
  console.log("[cd-status] Started — checking every 5 minutes");
  health.watch("cd-status", "Pickup and delivery updates", 5 * 60 * 1000);
  runPickupDelivery();
  setInterval(runPickupDelivery, 5 * 60 * 1000);
}

module.exports = { startPickupDelivery, runPickupDelivery, readStatus, applyStatus, carrierEvents, readMessage, SINCE };
