// Signs in to Central Dispatch once when the live server starts, so bad or missing
// keys show up before anything is posted. Sends nothing else to them. The result is
// saved in the database (collection "appchecks") and written to the log.
const mongoose = require("mongoose");
const cd = require("../utils/centralDispatch");

// Reads (only reads) our newest live listing back from Central Dispatch, to see which of
// the PIN fields it kept: Buyer Reference Number, License Plate, Transport Special Instructions.
async function sampleListing(token) {
  const Order = require("../models/Order");
  const orders = await Order.find({ "cdListings.0": { $exists: true } }).select("refNumber cdListings").sort({ refNumber: -1 }).limit(5).lean();
  for (const o of orders) {
    const l = (o.cdListings || []).filter((x) => !x.removedAt && x.listingId).pop();
    if (!l) continue;
    const res = await fetch(`${process.env.CD_API_BASE || "https://marketplace-api.centraldispatch.com"}/listings/id/${encodeURIComponent(l.listingId)}`, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.coxauto.v2+json" },
    });
    if (!res.ok) return { ref: o.refNumber, status: res.status };
    const d = await res.json();
    const pickup = (d.stops || []).find((s) => s.stopNumber === 1) || {};
    return {
      ref: o.refNumber, listingId: l.listingId, status: res.status,
      buyerNumber: pickup.buyerNumber ?? null,
      licensePlate: d.vehicles?.[0]?.licensePlate ?? null,
      releaseNotes: d.transportationReleaseNotes ?? null,
      pickup: [pickup.address, pickup.city, pickup.state, pickup.postalCode].filter(Boolean).join(", "),
    };
  }
  return null;
}

async function checkCdSignIn() {
  const m = cd.marketplace();
  const result = { ok: false, error: "", configured: cd.isConfigured(), marketplaceId: m.id, checkedAt: new Date() };
  try {
    if (!result.configured) throw new Error("CD_CLIENT_ID, CD_CLIENT_SECRET or CD_MARKETPLACE_ID is missing");
    const token = await cd.getToken();
    result.ok = true;
    result.sample = await sampleListing(token).catch((e) => ({ error: String(e.message).slice(0, 200) }));
  } catch (e) {
    result.error = String(e.message).slice(0, 300);
  }
  console.log(`[Central Dispatch] sign-in ${result.ok ? "OK" : `FAILED: ${result.error}`} (marketplace ${m.id})`);
  try {
    await mongoose.connection.collection("appchecks").updateOne({ _id: "cdSignIn" }, { $set: result }, { upsert: true });
  } catch (e) {
    console.error("[Central Dispatch] couldn't save the sign-in result:", e.message);
  }
  return result;
}

module.exports = { checkCdSignIn };
