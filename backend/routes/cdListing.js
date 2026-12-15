// Preview, post and remove an order's Central Dispatch listings (Listings API).
const router = require("express").Router();
const Order = require("../models/Order");
const cd = require("../utils/centralDispatch");
const { nearestPortFor, NEAREST_PORT_BY_STATE } = require("../utils/nearestPort");
const { pastTows, otherRuns } = require("../utils/towHistory");

const fallbackFor = (order) => ["RORO", "Container"].includes(order.requestType)
  ? nearestPortFor(order.pickupState) : null;

const build = async (order, input) => {
  const fallbackDelivery = fallbackFor(order);
  const history = await pastTows(order, order.deliveryCity || fallbackDelivery?.city);
  return cd.buildListing(order, { price: input.price, paymentTime: input.paymentTime, fallbackDelivery, history });
};

// Takes one listing off the board and notes it on the order
async function removeListing(order, listingId, details) {
  await cd.deleteListing(listingId);
  const now = new Date();
  if (order.cdListing?.listingId === listingId) {
    await Order.updateOne({ _id: order._id }, { $set: { "cdListing.removedAt": now } });
  }
  await Order.updateOne({ _id: order._id, "cdListings.listingId": listingId }, { $set: { "cdListings.$.removedAt": now } });
  await Order.updateOne({ _id: order._id }, {
    $push: { timeline: { action: "Central Dispatch", details, createdAt: now } },
  });
}

const others = (order) => otherRuns(order, order.deliveryCity || fallbackFor(order)?.city);

// Listings still up on the current marketplace, including one posted by the first version
function liveListings(order) {
  const marketplaceId = cd.marketplace().id;
  const old = order.cdListing?.postedAt ? [{ ...order.cdListing, area: "" }] : [];
  return [...old, ...(order.cdListings || [])]
    .filter((l) => l.marketplaceId === marketplaceId && !l.removedAt);
}

// Changes typed into the listing window (vehicle, pickup, delivery). They shape this
// post only; the order itself is left as it is.
const OVERRIDE_FIELDS = {
  vehicle: { year: "year", make: "make", model: "model", color: "color", vin: "vin" },
  pickup: { name: "pickupName", address: "pickupAddress", city: "pickupCity", state: "pickupState", zip: "pickupZip" },
  delivery: { name: "deliveryName", address: "deliveryAddress", city: "deliveryCity", state: "deliveryState", zip: "deliveryZip" },
};
function withOverrides(order, ov) {
  const out = { ...order };
  for (const [group, map] of Object.entries(OVERRIDE_FIELDS)) {
    for (const [key, field] of Object.entries(map)) {
      const v = ov?.[group]?.[key];
      if (typeof v === "string" || typeof v === "number") out[field] = String(v).trim();
    }
  }
  return out;
}

// Places a delivery can be switched to: this order's own, past ones from the same yard,
// and the standard port for each pickup state
function portChoices(order, runs) {
  const seen = new Set();
  const list = [];
  const add = (label, p) => {
    const key = `${p.city}|${p.state}`.toUpperCase();
    if (!p.city || !p.state || seen.has(key)) return;
    seen.add(key);
    list.push({ label, name: p.name || "", address: p.address || "", city: p.city, state: p.state, zip: p.zip || "" });
  };
  add(`This order: ${[order.deliveryName, order.deliveryCity].filter(Boolean).join(", ")}`,
    { name: order.deliveryName, address: order.deliveryAddress, city: order.deliveryCity, state: order.deliveryState, zip: order.deliveryZip });
  for (const r of runs) {
    const d = r.delivery;
    add(`${r.area}: ${[d.deliveryName, d.deliveryCity].filter(Boolean).join(", ")} (used before)`,
      { name: d.deliveryName, address: d.deliveryAddress, city: d.deliveryCity, state: d.deliveryState, zip: d.deliveryZip });
  }
  for (const p of Object.values(NEAREST_PORT_BY_STATE)) add(`${p.city}, ${p.state}`, p);
  return list;
}

async function preview(order, ov) {
  const o = withOverrides(order, ov);
  const m = cd.marketplace();
  const runs = await others(o);
  return {
    ...await build(o, {}),
    others: runs,
    ports: portChoices(o, runs),
    configured: cd.isConfigured(),
    isPublic: m.isPublic,
    marketplaceId: m.id,
    live: liveListings(order),
  };
}

// GET /api/orders/:id/cd-listing  — what would be posted (sends nothing)
router.get("/:id/cd-listing", async (req, res) => {
  try {
    const order = await Order.findById(req.params.id).lean();
    if (!order) return res.status(404).json({ error: "Order not found" });
    res.json(await preview(order));
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// POST /api/orders/:id/cd-listing/preview  { overrides }  — the same, with edits applied (sends nothing)
router.post("/:id/cd-listing/preview", async (req, res) => {
  try {
    const order = await Order.findById(req.params.id).lean();
    if (!order) return res.status(404).json({ error: "Order not found" });
    res.json(await preview(order, req.body?.overrides));
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// GET /api/orders/:id/cd-listing/live  — just the posts that are up, for the order page
router.get("/:id/cd-listing/live", async (req, res) => {
  try {
    const order = await Order.findById(req.params.id).select("cdListing cdListings cdManual").lean();
    if (!order) return res.status(404).json({ error: "Order not found" });
    res.json({ live: liveListings(order), manual: order.cdManual?.kind ? order.cdManual : null });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// POST /api/orders/:id/cd-listing/manual  { kind: "posted" | "assigned", carrier }
// For a load posted on Central Dispatch's own site, or handed straight to a carrier.
// Sends nothing to Central Dispatch; it only clears the "Post to Central" tag and notes it.
router.post("/:id/cd-listing/manual", async (req, res) => {
  try {
    const kind = req.body?.kind;
    const carrier = String(req.body?.carrier || "").trim().slice(0, 100);
    if (!["posted", "assigned"].includes(kind)) return res.status(400).json({ error: "kind must be posted or assigned" });
    if (kind === "assigned" && !carrier) return res.status(400).json({ error: "Which carrier?" });
    const now = new Date();
    const r = await Order.updateOne({ _id: req.params.id }, {
      $set: { cdManual: { kind, carrier: kind === "assigned" ? carrier : "", at: now } },
      $push: { timeline: { action: "Central Dispatch", details: kind === "assigned" ? `Marked as assigned straight to ${carrier} (not posted to the load board).` : "Marked as posted on Central Dispatch by hand.", createdAt: now } },
    });
    if (!r.matchedCount) return res.status(404).json({ error: "Order not found" });
    res.json({ success: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// DELETE /api/orders/:id/cd-listing/manual  — undo the mark (the tag comes back if nothing else is up)
router.delete("/:id/cd-listing/manual", async (req, res) => {
  try {
    const r = await Order.updateOne({ _id: req.params.id }, {
      $unset: { cdManual: "" },
      $push: { timeline: { action: "Central Dispatch", details: "Manual posted/assigned mark removed.", createdAt: new Date() } },
    });
    if (!r.matchedCount) return res.status(404).json({ error: "Order not found" });
    res.json({ success: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// POST /api/orders/:id/cd-listing
//   { postMain, price, extras: [{ area, price }], paymentTime, marketLow, marketHigh }
router.post("/:id/cd-listing", async (req, res) => {
  try {
    if (!cd.isConfigured()) {
      return res.status(400).json({ error: "Central Dispatch isn't set up yet: add CD_CLIENT_ID, CD_CLIENT_SECRET and CD_MARKETPLACE_ID." });
    }
    const stored = await Order.findById(req.params.id).lean();
    if (!stored) return res.status(404).json({ error: "Order not found" });
    const input = req.body || {};
    const order = withOverrides(stored, input.overrides);

    // Build and check every listing before sending any of them
    const jobs = [];
    if (input.postMain !== false) {
      const { listing, problems, suggested } = await build(order, input);
      if (problems.length) return res.status(400).json({ error: problems.join(" ") });
      jobs.push({
        area: "", listing,
        extra: {
          towingCost: suggested.cost, suggestedPrice: suggested.price, // price history, to learn what to post at
          marketLow: Number(input.marketLow) || 0, marketHigh: Number(input.marketHigh) || 0,
        },
      });
    }
    const runs = input.extras?.length ? await others(order) : [];
    for (const want of input.extras || []) {
      const run = runs.find((r) => r.area === want.area);
      if (!run) return res.status(400).json({ error: `No past delivery to ${want.area} from this yard.` });
      const { listing, problems } = cd.buildListing({ ...order, ...run.delivery }, { price: want.price, paymentTime: input.paymentTime });
      if (problems.length) return res.status(400).json({ error: `${run.area}: ${problems.join(" ")}` });
      jobs.push({ area: run.area, listing, extra: {} });
    }
    if (!jobs.length) return res.status(400).json({ error: "Tick at least one destination." });

    // Claim the order first so a double click can't post the same listing twice
    const claimed = await Order.updateOne(
      { _id: order._id, $or: [{ cdPostingAt: null }, { cdPostingAt: { $lt: new Date(Date.now() - 120000) } }] },
      { $set: { cdPostingAt: new Date() } }
    );
    if (!claimed.modifiedCount) return res.status(409).json({ error: "This order is being posted right now." });

    const posted = [];
    try {
      const fresh = await Order.findById(order._id).lean();
      const up = new Set(liveListings(fresh).map((l) => l.area || ""));
      if (jobs.some((j) => up.has(j.area))) return res.status(409).json({ error: "Already posted to that destination. Remove it first." });

      const marketplaceId = cd.marketplace().id;
      const where = cd.marketplace().isPublic ? "public board" : `test marketplace ${marketplaceId}`;
      for (const job of jobs) {
        const listingId = await cd.createListing(job.listing);
        const city = job.listing.stops[1].city;
        const price = job.listing.price.total;
        await Order.updateOne({ _id: order._id }, {
          $push: {
            cdListings: { listingId, marketplaceId, area: job.area, city, price, ...job.extra, postedAt: new Date() },
            timeline: { action: "Central Dispatch", details: `Posted listing ${listingId} to ${city} at $${price} (${where}).`, createdAt: new Date() },
          },
        });
        posted.push({ listingId, city, price });
      }
    } catch (e) {
      if (posted.length) e.message = `Posted to ${posted.map((p) => p.city).join(", ")}, then failed: ${e.message}`;
      throw e;
    } finally {
      await Order.updateOne({ _id: order._id }, { $set: { cdPostingAt: null } });
    }
    res.json({ success: true, posted });
  } catch (e) {
    console.error("[cdListing]", e.message);
    res.status(500).json({ error: e.message });
  }
});

// DELETE /api/orders/:id/cd-listing/:listingId  — take one listing off the board
router.delete("/:id/cd-listing/:listingId", async (req, res) => {
  try {
    const order = await Order.findById(req.params.id).lean();
    if (!order) return res.status(404).json({ error: "Order not found" });
    const { listingId } = req.params;
    const listing = liveListings(order).find((l) => l.listingId === listingId);
    if (!listing) return res.status(404).json({ error: "That listing isn't up for this order." });

    await removeListing(order, listingId, `Removed listing ${listingId}.`);
    res.json({ success: true });
  } catch (e) {
    console.error("[cdListing]", e.message);
    res.status(500).json({ error: e.message });
  }
});

module.exports = router;
module.exports.liveListings = liveListings;
module.exports.removeListing = removeListing;
