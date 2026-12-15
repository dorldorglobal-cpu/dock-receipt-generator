// Preview, post and remove an order's Central Dispatch listings (Listings API).
const router = require("express").Router();
const Order = require("../models/Order");
const cd = require("../utils/centralDispatch");
const { nearestPortFor } = require("../utils/nearestPort");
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

// GET /api/orders/:id/cd-listing  — what would be posted (sends nothing)
router.get("/:id/cd-listing", async (req, res) => {
  try {
    const order = await Order.findById(req.params.id).lean();
    if (!order) return res.status(404).json({ error: "Order not found" });
    const m = cd.marketplace();
    res.json({
      ...await build(order, {}),
      others: await others(order),
      configured: cd.isConfigured(),
      isPublic: m.isPublic,
      marketplaceId: m.id,
      live: liveListings(order),
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// GET /api/orders/:id/cd-listing/live  — just the posts that are up, for the order page
router.get("/:id/cd-listing/live", async (req, res) => {
  try {
    const order = await Order.findById(req.params.id).select("cdListing cdListings").lean();
    if (!order) return res.status(404).json({ error: "Order not found" });
    res.json({ live: liveListings(order) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// POST /api/orders/:id/cd-listing
//   { postMain, price, extras: [{ area, price }], paymentTime, marketLow, marketHigh }
router.post("/:id/cd-listing", async (req, res) => {
  try {
    if (!cd.isConfigured()) {
      return res.status(400).json({ error: "Central Dispatch isn't set up yet: add CD_CLIENT_ID, CD_CLIENT_SECRET and CD_MARKETPLACE_ID." });
    }
    const order = await Order.findById(req.params.id).lean();
    if (!order) return res.status(404).json({ error: "Order not found" });
    const input = req.body || {};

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
