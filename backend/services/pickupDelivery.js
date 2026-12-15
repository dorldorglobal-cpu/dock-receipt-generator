// Central Dispatch emails "Load ID: <ref>… has been PICKED UP by <carrier>" and "… DELIVERED by …".
// This moves the order to Picked Up / Delivered, which sends the customer the usual status email.
// Statuses only move forward; Canceled and Problem / Hold orders are left alone.
// Turn off with CD_STATUS=off.
const Order = require("../models/Order");
const { FLOW } = require("../utils/loadStatus");
const { readClient } = require("../utils/releaseWatch");
const health = require("./botHealth");

// Older emails are ignored, so switching this on doesn't email customers about old pickups
const SINCE = Date.parse("2026-12-14T20:55:00Z");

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
  order.timeline.push({ action, details: `${event.carrier} marked the load ${event.status.toLowerCase()} on Central Dispatch. Status "${before}" → "${event.status}".`, createdAt: new Date() });
  return true;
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

const finished = new Set();
let running = false;

async function runPickupDelivery() {
  if (running) return;
  running = true;
  try {
    const gmail = readClient();
    const list = await gmail.users.messages.list({ userId: "me", maxResults: 100,
      q: 'from:do-not-reply@centraldispatch.com {subject:"PICKED UP by" subject:"DELIVERED by"} newer_than:3d' });
    // Oldest first, so a pickup is recorded before its delivery
    for (const { id } of (list.data.messages || []).reverse()) {
      if (finished.has(id)) continue;
      try {
        const { data } = await gmail.users.messages.get({ userId: "me", id, format: "full" });
        const subject = (data.payload.headers.find((h) => h.name.toLowerCase() === "subject") || {}).value || "";
        const texts = [];
        const walk = (p) => (p.parts ? p.parts.forEach(walk) : texts.push(Buffer.from(p.body?.data || "", "base64").toString("utf8")));
        walk(data.payload);
        const event = Number(data.internalDate) >= SINCE && readStatus(subject, texts.join("\n"));
        if (event) await handle(event);
        finished.add(id);
      } catch (e) {
        console.error(`[cd-status] message ${id}: ${e.message}`);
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

module.exports = { startPickupDelivery, runPickupDelivery, readStatus, applyStatus, SINCE };
