// Test stage: tell the office which orders the pickup bot added, so someone posts them.
// One email per batch; a car still waiting for its PIN is mentioned again once it has it.
// PICKUP_BOT_NOTIFY changes who gets it ("off" stops it).
const { google } = require("googleapis");
const Order = require("../models/Order");
const EmailOrder = require("../models/EmailOrder");
const { getGmailAccessToken } = require("./gmail");

const car = (o) => [o.year, o.make, o.model].filter(Boolean).join(" ");
const posted = (o) => (o.cdListings || []).some((l) => !l.removedAt) || (o.cdListing?.listingId && !o.cdListing.removedAt) || !!o.cdManual?.kind;
const checks = (o) => (o.holds || []).filter((h) => !h.resolvedAt && /^Check /.test(h.note || "")).map((h) => `\n        ${h.note}`).join("");
const line = (o) => `  #${o.refNumber}  ${car(o)} (…${String(o.vin || "").slice(-6)})  ${o.customerName || ""}  ${o.pickupName || ""}`.trimEnd() + checks(o);

// What there is to tell; null when nothing is new
async function buildDigest(since) {
  const records = await EmailOrder.find({
    createdAt: { $gte: since },
    $or: [
      { auto: true, $or: [{ notifiedAt: null }, { waitingPin: true }] },
      { status: "pending", reviewReason: { $nin: ["", null] }, notifiedAt: null },
    ],
  }).select("auto status gmailMessageId orderId vin year make model customerName reviewReason notifiedAt waitingPin").sort({ createdAt: 1 }).lean();

  const ready = [], waiting = [], review = [], marks = [];
  for (const r of records) {
    if (!r.auto) {
      review.push(`  ${car(r)} ${r.vin}  —  ${r.reviewReason}`.trim());
      marks.push({ id: r._id });
      continue;
    }
    const o = await Order.findById(r.orderId).select("refNumber year make model vin customerName pickupName pin cdListings cdListing cdManual status holds").lean();
    if (!o || o.status === "Canceled" || posted(o)) {
      marks.push({ id: r._id });
    } else if (o.pin) {
      ready.push(line(o));
      marks.push({ id: r._id, gmailId: r.gmailMessageId });
    } else if (!r.notifiedAt) {
      waiting.push(line(o));
      marks.push({ id: r._id, gmailId: r.gmailMessageId, waitingPin: true });
    }
  }
  if (!ready.length && !waiting.length && !review.length) return { marks, email: null };

  const numbers = [...ready, ...waiting].map((l) => l.trim().split(" ")[0]);
  const sections = [
    ready.length && `PLEASE POST THESE TO CENTRAL DISPATCH:\n${ready.join("\n")}`,
    waiting.length && `ADDED, WAITING FOR THE PIN (post once it arrives):\n${waiting.join("\n")}`,
    review.length && `NOT ADDED, PLEASE CHECK (Email Pickups, Pending tab):\n${review.join("\n")}`,
  ].filter(Boolean);
  return {
    marks,
    email: {
      subject: ready.length ? `Pickup bot: please post ${numbers.slice(0, ready.length).join(", ")}`
        : waiting.length ? `Pickup bot: added ${numbers.join(", ")}, waiting for PIN`
        : "Pickup bot: a pickup needs checking",
      body: `${sections.join("\n\n")}\n\nTo post: open the order and click "CD Listing".`,
    },
  };
}

async function markRead(ids) {
  if (!ids.length) return;
  const auth = new google.auth.OAuth2(process.env.GMAIL_CLIENT_ID, process.env.GMAIL_CLIENT_SECRET);
  auth.setCredentials({ refresh_token: process.env.GMAIL_READ_REFRESH_TOKEN || process.env.GMAIL_OAUTH_REFRESH_TOKEN });
  const gmail = google.gmail({ version: "v1", auth });
  for (const id of ids) {
    try { await gmail.users.messages.modify({ userId: "me", id, requestBody: { removeLabelIds: ["UNREAD"] } }); }
    catch (e) { console.warn("[Pickup Bot] couldn't mark an email read:", e.message); }
  }
}

async function sendDigest(since) {
  const to = process.env.PICKUP_BOT_NOTIFY || process.env.GMAIL_USER;
  if (!to || to === "off") return;
  const { marks, email } = await buildDigest(since);
  if (email) {
    const raw = Buffer.from([
      `From: Dor Ldor Global <${process.env.GMAIL_USER}>`,
      `To: ${to}`,
      `Subject: =?UTF-8?B?${Buffer.from(email.subject).toString("base64")}?=`,
      "MIME-Version: 1.0",
      'Content-Type: text/plain; charset="UTF-8"',
      "",
      email.body,
    ].join("\r\n")).toString("base64url");
    const resp = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
      method: "POST",
      headers: { Authorization: `Bearer ${await getGmailAccessToken()}`, "Content-Type": "application/json" },
      body: JSON.stringify({ raw }),
    });
    if (!resp.ok) throw new Error(`notify email: ${(await resp.json()).error?.message || resp.status}`);
    console.log(`[Pickup Bot] Emailed: ${email.subject}`);
  }
  // The office now has the order number, so the pickup email needn't stay unread.
  // Ones needing a check are left as they are.
  await markRead(marks.map((m) => m.gmailId).filter(Boolean));
  // Only marked once the email has gone, so a failed send is retried
  for (const m of marks) {
    await EmailOrder.updateOne({ _id: m.id }, { $set: { notifiedAt: new Date(), waitingPin: !!m.waitingPin } });
  }
}

module.exports = { buildDigest, sendDigest, markRead };
