// Preview and post an order to Central Dispatch through their Listings API.
const router = require("express").Router();
const Order = require("../models/Order");
const cd = require("../utils/centralDispatch");
const { nearestPortFor } = require("../utils/nearestPort");
const { pastTows } = require("../utils/towHistory");

const build = async (order, input) => {
  const fallbackDelivery = ["RORO", "Container"].includes(order.requestType)
    ? nearestPortFor(order.pickupState) : null;
  const history = await pastTows(order, order.deliveryCity || fallbackDelivery?.city);
  return cd.buildListing(order, { price: input.price, paymentTime: input.paymentTime, fallbackDelivery, history });
};

// GET /api/orders/:id/cd-listing?price=&paymentTime=  — what would be posted (sends nothing)
router.get("/:id/cd-listing", async (req, res) => {
  try {
    const order = await Order.findById(req.params.id).lean();
    if (!order) return res.status(404).json({ error: "Order not found" });
    const m = cd.marketplace();
    res.json({
      ...await build(order, req.query),
      configured: cd.isConfigured(),
      isPublic: m.isPublic,
      marketplaceId: m.id,
      posted: order.cdListing?.postedAt ? order.cdListing : null,
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// POST /api/orders/:id/cd-listing  { price, paymentTime }
router.post("/:id/cd-listing", async (req, res) => {
  try {
    if (!cd.isConfigured()) {
      return res.status(400).json({ error: "Central Dispatch isn't set up yet: add CD_CLIENT_ID, CD_CLIENT_SECRET and CD_MARKETPLACE_ID." });
    }
    const order = await Order.findById(req.params.id).lean();
    if (!order) return res.status(404).json({ error: "Order not found" });

    const { listing, problems, suggested } = await build(order, req.body || {});
    if (problems.length) return res.status(400).json({ error: problems.join(" ") });

    // Claim the order first so a double click can't post two listings. A listing
    // already on another marketplace (the test one) doesn't block a new post.
    const marketplaceId = cd.marketplace().id;
    const claimed = await Order.updateOne(
      {
        _id: order._id,
        $and: [
          { $or: [{ "cdListing.postedAt": null }, { "cdListing.marketplaceId": { $ne: marketplaceId } }] },
          { $or: [{ "cdListing.postingAt": null }, { "cdListing.postingAt": { $lt: new Date(Date.now() - 120000) } }] },
        ],
      },
      { $set: { "cdListing.postingAt": new Date() } }
    );
    if (!claimed.modifiedCount) return res.status(409).json({ error: "This order is already posted (or being posted)." });

    let listingId;
    try {
      listingId = await cd.createListing(listing);
    } catch (e) {
      await Order.updateOne({ _id: order._id }, { $set: { "cdListing.postingAt": null } });
      throw e;
    }

    const where = cd.marketplace().isPublic ? "public board" : `test marketplace ${marketplaceId}`;
    await Order.updateOne({ _id: order._id }, {
      $set: { cdListing: {
        listingId, marketplaceId, price: listing.price.total,
        towingCost: suggested.cost, suggestedPrice: suggested.price, // price history, to learn what to post at
        marketLow: Number(req.body?.marketLow) || 0, marketHigh: Number(req.body?.marketHigh) || 0,
        postedAt: new Date(), postingAt: null,
      } },
      $push: { timeline: { action: "Central Dispatch", details: `Posted listing ${listingId} at $${listing.price.total} (${where}).`, createdAt: new Date() } },
    });
    res.json({ success: true, listingId });
  } catch (e) {
    console.error("[cdListing]", e.message);
    res.status(500).json({ error: e.message });
  }
});

module.exports = router;
