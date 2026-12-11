/**
 * Automatic customer emails:
 *   - car scheduled for pickup (with the dispatch sheet's estimated dates)
 *   - car marked Picked Up
 *   - car delivered to the port / warehouse
 *   - container loader email → a copy to the customer
 *   - container has a booking # and a Draft BL → the draft to the customer
 * With several customers in one container, each only sees their own cars, parts
 * and buyer receipts. CUSTOMER_UPDATES=off disables all of it.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const Order = require("../models/Order");
const ContainerLoad = require("../models/ContainerLoad");
const { sendEmail } = require("./sendEmail");
const { FLOW } = require("./loadStatus");

const off = () => process.env.CUSTOMER_UPDATES === "off";
const emailsOf = (s) => String(s || "").split(/[,;]/).map(x => x.trim()).filter(x => x.includes("@"));
const rank = (s) => FLOW.indexOf(s || "New Order");

// ── One car: scheduled / picked up / delivered ───────────────────────────────
/** Which notice an order calls for after a change: "scheduled", "pickedUp", "delivered" or null */
function stageFor(order, oldStatus) {
  const before = rank(oldStatus); // -1 for Problem / Hold, Canceled
  // Self dispatch: we don't know when it was dispatched or picked up, only when it's delivered
  const self = order.dispatchMethod === "Self Dispatch";
  // Waits for the dispatch sheet's dates, which may land after the status does
  if (order.status === "Awaiting Pickup")
    return !self && (order.dispatchPickupDate || order.dispatchDeliveryDate) ? "scheduled" : null;
  if (order.status === "Picked Up" && before < rank("Picked Up")) return self ? null : "pickedUp";
  if (["Delivered", "Waiting to Sail"].includes(order.status) && before < rank("Delivered")) return "delivered";
  return null;
}

// Dates are stored as "yyyy-mm-dd" or text; read as a calendar day, never shifted by time zone
function longDate(d) {
  if (!d) return "";
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(d));
  const t = iso ? new Date(Date.UTC(+iso[1], iso[2] - 1, +iso[3], 12)) : new Date(d);
  return isNaN(t) ? String(d) : t.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "America/New_York" });
}

/** Same shape as the invoice email, with the status in place of the invoice */
function statusEmail(order, stage) {
  const ymm = [order.year, order.make, order.model].filter(Boolean).join(" ") || order.vehicleYearMakeModel || "";
  const last6 = String(order.vin || "").slice(-6);
  const place = order.requestType === "Container" ? "warehouse" : order.requestType === "RORO" ? "port" : "";
  const from = [order.pickupCity, order.pickupState].filter(Boolean).join(", ");
  const [status, sentence] = {
    scheduled: ["Scheduled for Pick Up", "Your vehicle is scheduled for pick up and is awaiting the driver."],
    pickedUp:  ["Picked Up", `Your vehicle has been picked up${from ? ` from ${from}` : ""}.`],
    delivered: [`Delivered${place ? ` to ${place[0].toUpperCase()}${place.slice(1)}` : ""}`,
                `Your vehicle has been delivered${place ? ` to the ${place}` : ""}.`],
  }[stage];
  const dates = stage !== "scheduled" ? [] : [
    order.dispatchPickupDate && `Estimated Pick Up: ${longDate(order.dispatchPickupDate)}`,
    order.dispatchDeliveryDate && `Estimated Delivery: ${longDate(order.dispatchDeliveryDate)}`,
  ].filter(Boolean);

  return {
    subject: `Status: ${status} — ${ymm}${last6 ? ` ${last6}` : ""}${order.refNumber ? ` | Ref #${order.refNumber}` : ""}`,
    body: [
      `Dear ${order.customerName || "Customer"},`, "",
      sentence, "",
      `Vehicle: ${ymm || "—"}`,
      `VIN: ${order.vin || "—"}`,
      `Status: ${status}`,
      ...dates,
      `Booking #: ${order.bookingNumber || "—"}`,
      `Vessel / Voyage: ${[order.vessel, order.voyage].filter(Boolean).join(" / ") || "—"}`,
      `ETA: ${longDate(order.arrivalDate) || "—"}`, "",
      "Thank you for your business.", "", "Regards,", "DDG Global Operations",
    ].join("\n"),
  };
}

/** Call after a change is saved. Each car gets each notice once. */
async function statusNotice(order, oldStatus) {
  const stage = stageFor(order, oldStatus);
  const to = emailsOf(order.customerEmail).join(", ");
  if (off() || !stage || !to) return null;
  const field = `customerNotices.${stage}At`;
  const claim = await Order.updateOne({ _id: order._id, [field]: null }, { $set: { [field]: new Date() } });
  if (!claim.modifiedCount) return null;
  const mail = statusEmail(order, stage);
  const log = (action, details) => Order.updateOne({ _id: order._id }, { $push: { timeline: { action, details, createdAt: new Date() } } });
  try {
    await sendEmail({ to, ...mail });
  } catch (e) {
    await Order.updateOne({ _id: order._id }, { $unset: { [field]: 1 } });
    await log("Customer Email Failed", `${mail.subject} → ${to}: ${e.message}`);
    throw e;
  }
  await log("Customer Emailed", `${mail.subject} → ${to}`);
  return stage;
}

/** statusNotice for request handlers and bots: never holds them up or breaks them */
function notifyStatus(order, oldStatus) {
  statusNotice(order, oldStatus).catch(e => console.warn(`[customer-notices] order ${order.refNumber}: ${e.message}`));
}

// ── Containers ───────────────────────────────────────────────────────────────
/** → { groups: [{ to, orders }], noEmail: [refs] } — one group per customer address */
function byCustomer(orders) {
  const groups = new Map(), noEmail = [];
  for (const o of orders) {
    const emails = emailsOf(o.customerEmail);
    if (!emails.length) { noEmail.push(o.refNumber); continue; }
    const key = emails.map(e => e.toLowerCase()).sort().join(",");
    if (!groups.has(key)) groups.set(key, { to: emails.join(", "), orders: [] });
    groups.get(key).orders.push(o);
  }
  return { groups: [...groups.values()], noEmail };
}

const norm = (s) => String(s || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
// The loader email's body, cut down to one customer's cars and parts
function bodyFor(load, orders) {
  const names = orders.map(o => norm(o.customerName)).filter(Boolean);
  const parts = (load.parts || []).filter(p => names.includes(norm(p.owner)));
  return require("../routes/containerLoads").buildEmailDraft({ ...load, parts }, orders).body;
}

async function sendToCustomers(load, orders, build, log) {
  const { groups, noEmail } = byCustomer(orders);
  const sent = [], failed = [];
  for (const g of groups) {
    try {
      await sendEmail({ to: g.to, ...(await build(g, groups.length === 1 && !noEmail.length)) });
      sent.push(g.to);
      await Order.updateMany({ _id: { $in: g.orders.map(o => o._id) } },
        { $push: { timeline: { action: "Customer Emailed", details: `${log} → ${g.to}`, createdAt: new Date() } } });
    } catch (e) {
      console.warn(`[customer-notices] ${load.name} → ${g.to}: ${e.message}`);
      failed.push(g.to);
    }
  }
  return { sent, failed, noEmail };
}

/** After the loader email went out. attachments: [{ orderId, filename, content }] */
async function loaderCopy(load, orders, loaderBody, attachments) {
  if (off()) return null;
  const subject = `CONTAINER ${load.name} - APPROVED AND SENT TO LOADER`;
  return sendToCustomers(load, orders, (g, onlyCustomer) => {
    const ids = new Set(g.orders.map(o => String(o._id)));
    // The Ghana office is on the whole container (they sent the load list), so they get all of it
    const ghanaOffice = /@dorldorgh\.com/i.test(g.to);
    return {
      subject,
      body: (onlyCustomer || ghanaOffice) && loaderBody ? loaderBody : bodyFor(load, g.orders),
      attachments: ghanaOffice ? attachments : attachments.filter(a => ids.has(String(a.orderId))),
    };
  }, subject);
}

async function driveBase64(fileId) {
  const tmp = path.join(os.tmpdir(), `notice-${Date.now()}.pdf`);
  await require("../googleDrive").downloadDriveFile(fileId, tmp);
  try { return fs.readFileSync(tmp).toString("base64"); }
  finally { try { fs.unlinkSync(tmp); } catch (_) {} }
}

/** Sends the container's newest Draft BL once it has a booking #; each draft file goes once. */
async function draftNotice(loadId) {
  if (off()) return null;
  const load = await ContainerLoad.findById(loadId).lean();
  if (!load || !load.bookingNumber) return null;
  const draft = (load.files || []).filter(f => /^draft/i.test(f.label || "") && f.driveFileId).pop();
  if (!draft) return null;
  const claim = await ContainerLoad.updateOne({ _id: load._id, "customerDraft.fileId": { $ne: draft.driveFileId } },
    { $set: { customerDraft: { fileId: draft.driveFileId, sentAt: new Date() } } });
  if (!claim.modifiedCount) return null;

  let result;
  try {
    const orders = await Order.find({ _id: { $in: load.orderIds } }).lean();
    const content = await driveBase64(draft.driveFileId);
    const subject = `${load.name} ORDER BOOKING DRAFT - BOOKING ${load.bookingNumber}`;
    result = await sendToCustomers(load, orders, async (g) => {
      const attachments = [{ filename: draft.originalName || "Draft-BL.pdf", content }];
      // Cotonou units: the CTN goes with the Draft BL
      for (const o of g.orders) attachments.push(...await require("./ctnAttach").ctnAttachments(o));
      return {
        subject,
        body: ["BOOKING DRAFT ATTACHED - PLEASE REVIEW", `BOOKING #: ${load.bookingNumber}`,
          ...(load.containerNumber ? [`CONTAINER #: ${load.containerNumber}`] : []), "", bodyFor(load, g.orders)].join("\n"),
        attachments,
      };
    }, subject);
  } finally {
    // Nothing went out → let the next upload or booking save try again
    if (!result?.sent.length) await ContainerLoad.updateOne({ _id: load._id }, { $unset: { customerDraft: 1 } });
  }
  return result;
}

module.exports = { statusNotice, notifyStatus, stageFor, statusEmail, byCustomer, loaderCopy, draftNotice };
