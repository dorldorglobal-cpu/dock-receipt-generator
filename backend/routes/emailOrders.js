const express  = require("express");
const router   = express.Router();
const { google } = require("googleapis");
const EmailOrder = require("../models/EmailOrder");
const Order      = require("../models/Order");
const { createEmailOrder } = require("../utils/createEmailOrder");

const REDIRECT_URI = "https://dock-receipt-backend.onrender.com/oauth2callback";
const oauth2Client = new google.auth.OAuth2(
  process.env.GMAIL_CLIENT_ID,
  process.env.GMAIL_CLIENT_SECRET,
  REDIRECT_URI
);
// Note: oauth2Client here is only used to generate the auth URL, not to call Gmail directly

// ── GET /api/email-orders — list pending email orders ────────────────────────
router.get("/", async (req, res) => {
  try {
    const status = req.query.status || "pending";
    const items  = await EmailOrder.find({ status }).sort({ createdAt: -1 }).select("-pdfBuffer -bodyText");
    res.json(items);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── GET /api/email-orders/count — how many pending ───────────────────────────
router.get("/count", async (req, res) => {
  try {
    const count = await EmailOrder.countDocuments({ status: "pending" });
    res.json({ count });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── POST /api/email-orders/:id/approve — create a real order ─────────────────
router.post("/:id/approve", express.json(), async (req, res) => {
  try {
    const eo = await EmailOrder.findById(req.params.id);
    if (!eo) return res.status(404).json({ error: "Not found" });
    if (eo.status !== "pending") return res.status(400).json({ error: "Already processed" });

    const order = await createEmailOrder(eo, req.body);
    res.json({ order, emailOrder: eo });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── POST /api/email-orders/:id/reject ────────────────────────────────────────
router.post("/:id/reject", async (req, res) => {
  try {
    const eo = await EmailOrder.findById(req.params.id);
    if (!eo) return res.status(404).json({ error: "Not found" });
    eo.status = "rejected";
    await eo.save();
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── POST /api/email-orders/sync — manual trigger ──────────────────────────────
router.post("/sync", async (req, res) => {
  try {
    const { pollCopart } = require("../services/copartPoller");
    await pollCopart();
    const pending  = await EmailOrder.countDocuments({ status: "pending" });
    const approved = await EmailOrder.countDocuments({ status: "approved" });
    const noPdf    = await EmailOrder.countDocuments({ status: "no-pdf" });
    res.json({ ok: true, pending, approved, noPdf });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── POST /api/email-orders/cleanup — mark pending items as approved if order already exists ──
router.post("/cleanup", async (req, res) => {
  try {
    const pending = await EmailOrder.find({ status: "pending" }).select("vin");
    let cleaned = 0;
    for (const eo of pending) {
      if (!eo.vin) continue;
      const existing = await Order.findOne({ vin: eo.vin });
      if (existing) {
        eo.status = "approved";
        eo.orderId = existing._id;
        eo.orderRef = existing.refNumber;
        await eo.save();
        cleaned++;
      }
    }
    const remaining = await EmailOrder.countDocuments({ status: "pending" });
    res.json({ ok: true, cleaned, remaining });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── GET /api/email-orders/gmail-auth-url — generate OAuth URL with gmail.readonly ──
router.get("/gmail-auth-url", (req, res) => {
  const url = oauth2Client.generateAuthUrl({
    access_type: "offline",
    prompt: "consent",
    state: "purpose=read",
    scope: [
      "https://www.googleapis.com/auth/gmail.readonly",
    ],
  });
  res.json({ url });
});

module.exports = router;
