const express = require("express");
const router  = express.Router();
const multer  = require("multer");
const fs      = require("fs");
const path    = require("path");
const ContainerLoad = require("../models/ContainerLoad");
const Order         = require("../models/Order");
const AddressBook   = require("../models/AddressBook");
const { getGmailAccessToken } = require("../utils/gmail");
const { WAREHOUSES, findWarehouse } = require("../utils/warehouses");
const { b64lines } = require("../utils/mime");
const { parseWithClaude } = require("../utils/blParse");
const { syncLoadOrders } = require("../utils/loadStatus");
const {
  drive,
  createDriveFolder,
  uploadFileToDrive,
  uploadBufferToDrive,
  listFilesInFolder,
} = require("../googleDrive");

const upload = multer({ dest: "temp/" });

// Lazily resolved parent folder: My Drive → Dor L'Dor Global → Container Loads
let _containerParentFolderId = null;
async function getContainerParentFolder() {
  if (_containerParentFolderId) return _containerParentFolderId;
  const { getOrCreateFolder } = require("../googleDrive");
  const rootId  = process.env.DDG_ROOT_FOLDER_ID || "root";
  const ddgId   = await getOrCreateFolder("Dor L'Dor Global", rootId);
  const clId    = await getOrCreateFolder("Container Loads", ddgId.id || ddgId);
  _containerParentFolderId = clId.id || clId;
  return _containerParentFolderId;
}

const LOADER_TO = "info@e-zcargo.com";
const LOADER_CC = "shipping@e-zcargo.com";

// Fill in loaderEmail / loaderCc from the POL's warehouse when the caller
// didn't set them explicitly. A blank string counts as "not set".
function deriveLoader({ pol, loaderEmail, loaderCc }) {
  const wh = findWarehouse(pol);
  return {
    loaderEmail: (loaderEmail && loaderEmail.trim()) || (wh ? wh.loaderTo : "") || "",
    loaderCc:    (loaderCc && loaderCc.trim())       || (wh ? wh.loaderCc : "") || "",
  };
}

// Save the consignee + notify party as a reusable "consignee" address-book
// entry, so it shows up in the dropdown next time. Matches on name (loosely)
// and updates the stored details if they've changed.
async function upsertConsignee(load) {
  const name = (load.consigneeName || "").trim();
  if (!name) return;
  try {
    const norm = name.toUpperCase().replace(/[^A-Z0-9]/g, "");
    const existing = (await AddressBook.find({ type: "consignee" }).lean())
      .find(e => (e.companyName || "").toUpperCase().replace(/[^A-Z0-9]/g, "") === norm);
    const doc = {
      companyName: name,
      address: load.consigneeAddress || "",
      phone:   load.consigneePhone   || "",
      email:   load.consigneeEmail   || "",
      notes:   [
        load.consigneeTin ? `TIN#: ${load.consigneeTin}` : "",
        load.notifyName   ? `NOTIFY: ${load.notifyName} | ${load.notifyAddress || ""} | ${load.notifyPhone || ""} | ${load.notifyEmail || ""} | ${load.notifyTin || ""}` : "",
      ].filter(Boolean).join("\n"),
      type: "consignee",
    };
    if (existing) await AddressBook.findByIdAndUpdate(existing._id, doc);
    else          await AddressBook.create(doc);
  } catch (e) {
    console.warn("[ContainerLoad] consignee upsert failed:", e.message);
  }
}

const sendDraftToCustomers = (loadId) => require("../utils/customerNotices").draftNotice(loadId)
  .catch(e => console.warn("[ContainerLoad] draft to customers:", e.message));

// GET /api/container-loads/config — POL warehouse list for the new-load form
router.get("/config", (_req, res) => {
  res.json({
    warehouses: WAREHOUSES.map(w => ({ key: w.key, name: w.name, city: w.city, state: w.state, loaderTo: w.loaderTo, loaderCc: w.loaderCc })),
    pods: ["TEMA", "LAGOS", "LOME", "COTONOU"],
  });
});

// ── Loads built from Ghana office emails (utils/ghanaLoadWatch.js) ───────────
// GET /api/container-loads/approvals — draft loads waiting for approval, plus
// changed lists Ghana sent for loads that already exist (not dismissed)
router.get("/approvals", async (req, res) => {
  try {
    const LoadEmail = require("../models/LoadEmail");
    const [loads, changes] = await Promise.all([
      ContainerLoad.find({ needsApproval: true }).select("name pol pod orderIds parts emailWarnings fromEmail.subject fromEmail.receivedAt createdAt").sort({ createdAt: 1 }).lean(),
      LoadEmail.find({ result: "changed", dismissed: { $ne: true } }).sort({ receivedAt: -1 }).lean(),
    ]);
    res.json({
      loads: loads.map(l => ({ _id: l._id, name: l.name, pol: l.pol, pod: l.pod, units: (l.orderIds || []).length, parts: (l.parts || []).length,
        warnings: l.emailWarnings || [], subject: l.fromEmail?.subject || "", receivedAt: l.fromEmail?.receivedAt || l.createdAt })),
      changes,
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// POST /api/container-loads/scan-ghana { days, dryRun } — check the inbox for Ghana load lists now
router.post("/scan-ghana", express.json(), async (req, res) => {
  try {
    const { scanLoadEmails } = require("../utils/ghanaLoadWatch");
    const { days, dryRun } = req.body || {};
    res.json(await scanLoadEmails({ days: Math.min(Number(days) || 3, 30), dryRun: !!dryRun }));
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// POST /api/container-loads/load-emails/:id/dismiss — hide a "changed list" notice
router.post("/load-emails/:id/dismiss", async (req, res) => {
  try {
    const LoadEmail = require("../models/LoadEmail");
    await LoadEmail.updateOne({ _id: req.params.id }, { $set: { dismissed: true } });
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// POST /api/container-loads/:id/approve — a draft from a Ghana email becomes a real
// load: cars move to the container's status, consignee saved to the address book
async function approveLoad(load) {
  if (!load.needsApproval) return;
  load.needsApproval = false;
  load.approvedAt = new Date();
  await load.save();
  await upsertConsignee(load);
  await require("../utils/ghanaLoadWatch").applyLoadConsignees(load).catch(e => console.warn("[ContainerLoad] car consignees:", e.message));
  await syncLoadOrders(load).catch(e => console.warn("[ContainerLoad] status sync:", e.message));
}
router.post("/:id/approve", async (req, res) => {
  try {
    const load = await ContainerLoad.findById(req.params.id);
    if (!load) return res.status(404).json({ error: "Not found" });
    await approveLoad(load);
    res.json(await ContainerLoad.findById(load._id).populate("orderIds").lean());
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// POST /api/container-loads/request-load-list { orderIds, to, cc, subject, body }
// Inventory page: ask the Ghana office for load lists for the ticked units.
// The email is written/reviewed on the page; each order gets a timeline note.
router.post("/request-load-list", express.json(), async (req, res) => {
  try {
    const { orderIds = [], to, cc, subject, body } = req.body || {};
    if (!to || !subject || !body) return res.status(400).json({ error: "To, subject and body are required" });
    await sendRawEmail({ to, cc, subject, body });
    if (orderIds.length) {
      await Order.updateMany({ _id: { $in: orderIds } }, { $push: { timeline: {
        action: "Load List Requested", details: `Asked the Ghana office for a load list (${to}).`, createdAt: new Date() } } });
    }
    res.json({ sent: true, to, units: orderIds.length });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// GET /api/container-loads
router.get("/", async (req, res) => {
  try {
    // Self-heal: once the sail cutoff date has actually passed, the load has
    // sailed — advance it. Entering the schedule ahead of time (booking
    // confirmed, cutoff/arrival dates known) should NOT flip it early; it
    // must sit in Booked until that date arrives. sailCutoff is stored as
    // "YYYY-MM-DD", which sorts correctly as a plain string.
    const today = new Date().toISOString().slice(0, 10);
    const PRE_SAIL_LOAD_STATUSES = ["Pending", "Booked", "Loaded"];
    await ContainerLoad.updateMany(
      { status: { $in: PRE_SAIL_LOAD_STATUSES }, sailCutoff: { $ne: "", $lte: today } },
      { $set: { status: "Sailed" } }
    );

    const loads = await ContainerLoad.find().sort({ createdAt: -1 })
      .populate({ path: "orderIds", select: "refNumber customerName vin year make model color status requestType bookingNumber pickupCity pickupState deliveryCity deliveryState" })
      .lean();
    res.json(loads);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// POST /api/container-loads  — create load (no auto-email; frontend shows preview modal)
router.post("/", express.json(), async (req, res) => {
  try {
    const {
      name, orderIds, vessel, shippingLine, pol, pod, loaderEmail, loaderCc, notes,
      consigneeName, consigneeAddress, consigneePhone, consigneeEmail, consigneeTin,
      notifyName, notifyAddress, notifyPhone, notifyEmail, notifyTin,
    } = req.body;
    if (!orderIds?.length) return res.status(400).json({ error: "Select at least one order" });

    const load = await ContainerLoad.create({
      name, orderIds, vessel, shippingLine, pol, pod, notes,
      ...deriveLoader({ pol, loaderEmail, loaderCc }),
      consigneeName, consigneeAddress, consigneePhone, consigneeEmail, consigneeTin,
      notifyName, notifyAddress, notifyPhone, notifyEmail, notifyTin,
    });

    await upsertConsignee(load);
    await syncLoadOrders(load).catch(e => console.warn("[ContainerLoad] status sync:", e.message));

    const populated = await ContainerLoad.findById(load._id).populate("orderIds").lean();
    res.json(populated);
  } catch (e) {
    console.error("[ContainerLoad] create error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// PATCH /api/container-loads/:id
router.patch("/:id", express.json(), async (req, res) => {
  try {
    const fields = [
      "name","bookingNumber","containerNumber","sealNumber","sailCutoff","arrivalDate","status",
      "vessel","shippingLine","pol","pod","loaderEmail","loaderCc","notes",
      "consigneeName","consigneeAddress","consigneePhone","consigneeEmail","consigneeTin",
      "notifyName","notifyAddress","notifyPhone","notifyEmail","notifyTin","parts",
    ];
    const load = await ContainerLoad.findById(req.params.id);
    if (!load) return res.status(404).json({ error: "Not found" });

    const hadBooking = !!load.bookingNumber;
    const polChanged = req.body.pol !== undefined && req.body.pol !== load.pol;
    for (const f of fields) {
      if (req.body[f] !== undefined) load[f] = req.body[f];
    }
    // POL changed and the caller didn't hand us a fresh loader email → refill it
    if (polChanged && req.body.loaderEmail === undefined) {
      const d = deriveLoader({ pol: load.pol, loaderEmail: "", loaderCc: "" });
      load.loaderEmail = d.loaderEmail;
      load.loaderCc    = d.loaderCc;
    }
    // Auto-infer shipping line from booking number if not already set
    if (!load.shippingLine && load.bookingNumber) {
      const bn = load.bookingNumber.trim();
      if      (/^NYC/i.test(bn))                                           load.shippingLine = "ARKAS";
      else if (/^233/.test(bn))                                            load.shippingLine = "OOCL";
      else if (/^(NAM|CMAU)/i.test(bn))                                   load.shippingLine = "CMA CGM";
      else if (/^(274096070|272951625)$/.test(bn) || /^27[24]/.test(bn))  load.shippingLine = "MAERSK";
      else if (/^(HLCU|HLCB)/i.test(bn))                                  load.shippingLine = "HAPAG LLOYD";
    }


    await load.save();
    if (!load.needsApproval) await upsertConsignee(load);
    await syncLoadOrders(load).catch(e => console.warn("[ContainerLoad] status sync:", e.message));

    if (req.body.bookingNumber || req.body.shippingLine || req.body.pol || req.body.pod || load.shippingLine) {
      const orderFields = {};
      if (load.bookingNumber) orderFields.bookingNumber = load.bookingNumber;
      if (load.vessel)        orderFields.vessel        = load.vessel;
      if (load.shippingLine)  orderFields.shippingLine  = load.shippingLine;
      if (load.pol)           orderFields.pol           = load.pol;
      if (load.pod)           orderFields.pod           = load.pod;
      if (Object.keys(orderFields).length) {
        await Order.updateMany({ _id: { $in: load.orderIds } }, { $set: orderFields });
      }
    }

    // Booking just came in and the Draft BL is already here → send it to the customers
    if (!hadBooking && load.bookingNumber) sendDraftToCustomers(load._id);

    const populated = await ContainerLoad.findById(load._id).populate("orderIds").lean();
    res.json(populated);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// POST /api/container-loads/:id/customs-hold — set or clear a customs hold
router.post("/:id/customs-hold", express.json(), async (req, res) => {
  try {
    const { action, note } = req.body; // action: "hold" | "clear"
    const load = await ContainerLoad.findById(req.params.id);
    if (!load) return res.status(404).json({ error: "Not found" });
    if (action === "hold") {
      load.customsHold        = true;
      load.customsHoldDate    = new Date();
      load.customsHoldNote    = note || "";
      load.customsHoldCleared = false;
      load.customsHoldClearedDate = undefined;
    } else if (action === "clear") {
      load.customsHold            = false;
      load.customsHoldCleared     = true;
      load.customsHoldClearedDate = new Date();
    }
    await load.save();
    res.json({ ok: true, load });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// POST /api/container-loads/:id/add-order — add an order to the load
router.post("/:id/add-order", express.json(), async (req, res) => {
  try {
    const { orderId } = req.body;
    if (!orderId) return res.status(400).json({ error: "orderId required" });
    const load = await ContainerLoad.findById(req.params.id);
    if (!load) return res.status(404).json({ error: "Not found" });
    if (!load.orderIds.map(String).includes(String(orderId))) {
      load.orderIds.push(orderId);
      await load.save();
    }
    await syncLoadOrders(load).catch(e => console.warn("[ContainerLoad] status sync:", e.message));
    const populated = await ContainerLoad.findById(load._id).populate("orderIds").lean();
    res.json(populated);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// DELETE /api/container-loads/:id/remove-order/:orderId — remove an order from the load
router.delete("/:id/remove-order/:orderId", async (req, res) => {
  try {
    const load = await ContainerLoad.findById(req.params.id);
    if (!load) return res.status(404).json({ error: "Not found" });
    load.orderIds = load.orderIds.filter(id => String(id) !== String(req.params.orderId));
    await load.save();
    const populated = await ContainerLoad.findById(load._id).populate("orderIds").lean();
    res.json(populated);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// POST /api/container-loads/:id/send-email  — send custom email (frontend provides to/cc/subject/body)
router.post("/:id/send-email", express.json(), async (req, res) => {
  try {
    const { to, cc, subject, body } = req.body;
    if (!to) return res.status(400).json({ error: "Recipient required" });

    const load = await ContainerLoad.findById(req.params.id);
    if (!load) return res.status(404).json({ error: "Not found" });

    // Attach buyer receipts for each order in the load
    const attachments = [];
    if (load.orderIds && load.orderIds.length) {
      const { downloadDriveFile } = require("../googleDrive");
      const os = require("os");
      const orders = await Order.find({ _id: { $in: load.orderIds } }).select("refNumber files").lean();
      for (const order of orders) {
        const receipt = (order.files || []).find(f => f.label === "Buyer Receipt" && f.driveFileId);
        if (!receipt) continue;
        try {
          const tmpPath = path.join(os.tmpdir(), `br-${order.refNumber}-${Date.now()}.pdf`);
          await downloadDriveFile(receipt.driveFileId, tmpPath);
          const buf = fs.readFileSync(tmpPath);
          fs.unlinkSync(tmpPath);
          const filename = receipt.originalName || `BuyerReceipt-${order.refNumber}.pdf`;
          attachments.push({ orderId: order._id, filename, content: buf.toString("base64") });
        } catch (err) {
          console.warn(`[send-email] Could not attach buyer receipt for order ${order.refNumber}:`, err.message);
        }
      }
    }

    if (attachments.length === 0) {
      // No attachments — use simple plain-text sender
      await sendRawEmail({ to, cc, subject, body });
    } else {
      // Build multipart/mixed email with buyer receipt attachments
      const { google } = require("googleapis");
      const from = `Dor Ldor Global <${process.env.GMAIL_USER}>`;
      const boundary = "DDG_LOADER_" + Date.now();
      const mimeLines = [
        `From: ${from}`,
        `To: ${to}`,
        ...(cc ? [`Cc: ${cc}`] : []),
        `Subject: =?UTF-8?B?${Buffer.from(subject).toString("base64")}?=`,
        `MIME-Version: 1.0`,
        `Content-Type: multipart/mixed; boundary="${boundary}"`,
        ``,
        `--${boundary}`,
        `Content-Type: text/plain; charset="UTF-8"`,
        ``,
        body || "",
        ``,
      ];
      for (const att of attachments) {
        mimeLines.push(
          `--${boundary}`,
          `Content-Type: application/pdf; name="${att.filename}"`,
          `Content-Transfer-Encoding: base64`,
          `Content-Disposition: attachment; filename="${att.filename}"`,
          ``,
          b64lines(att.content),
          ``
        );
      }
      mimeLines.push(`--${boundary}--`);
      const raw = Buffer.from(mimeLines.join("\r\n")).toString("base64url");
      const accessToken = await getGmailAccessToken();
      const gmail = google.gmail("v1");
      const auth  = new google.auth.OAuth2();
      auth.setCredentials({ access_token: accessToken });
      await gmail.users.messages.send({ userId: "me", requestBody: { raw }, auth });
      console.log(`[ContainerLoad] Loader email sent → ${to} with ${attachments.length} buyer receipt(s)`);
    }

    // Sending the loader email is approval enough for a draft load
    if (load.needsApproval) await approveLoad(load);
    load.emailSentAt = new Date();
    load.loaderEmail = to;
    if (cc !== undefined) load.loaderCc = cc;
    await load.save();

    // The customers get the same email. The loader already has it, so a problem
    // here is reported, not treated as a failed send.
    let customers = null;
    try {
      const loadOrders = await Order.find({ _id: { $in: load.orderIds } }).lean();
      customers = await require("../utils/customerNotices").loaderCopy(load.toObject(), loadOrders, body, attachments);
    } catch (e) {
      console.warn("[ContainerLoad] customer copy:", e.message);
      customers = { sent: [], failed: [e.message], noEmail: [] };
    }

    res.json({ success: true, attachments: attachments.map(a => a.filename), customers });
  } catch (e) {
    console.error("[ContainerLoad] send-email error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// GET /api/container-loads/:id/billing-summary — expenses + invoice per order in load
router.get("/:id/billing-summary", async (req, res) => {
  try {
    const Expense = require("../models/Expense");
    const Invoice = require("../models/Invoice");

    const load = await ContainerLoad.findById(req.params.id).lean();
    if (!load) return res.status(404).json({ error: "Not found" });

    const orders = await Order.find({ _id: { $in: load.orderIds } })
      .select("_id refNumber customerName customerEmail year make model vin status charges pod source fuelType").lean();

    const orderIds = orders.map(o => o._id);

    const [expenses, invoices] = await Promise.all([
      Expense.find({ orderId: { $in: orderIds } }).select("orderId category vendor amount status description").lean(),
      Invoice.find({ orderId: { $in: orderIds } }).select("orderId invoiceNumber total status paidAt items customerEmail payments").lean(),
    ]);

    const expByOrder = {};
    for (const e of expenses) {
      const key = String(e.orderId);
      if (!expByOrder[key]) expByOrder[key] = [];
      expByOrder[key].push(e);
    }
    const invByOrder = {};
    for (const i of invoices) {
      invByOrder[String(i.orderId)] = i;
    }

    const rows = orders.map(o => {
      const key = String(o._id);
      const exps = expByOrder[key] || [];
      const inv  = invByOrder[key] || null;

      // Include ocean freight cost from order.charges if set and no matching Expense record
      const syntheticExps = [...exps];
      const oceanCost = Number((o.charges || {}).oceanCost || 0);
      if (oceanCost > 0) {
        const alreadyHasOcean = exps.some(e =>
          /ocean\s*freight/i.test(e.category || "") ||
          /loaders.*warehouses/i.test(e.category || "") ||
          Math.abs((e.amount || 0) - oceanCost) < 0.01
        );
        if (!alreadyHasOcean) {
          syntheticExps.push({
            _id: null,
            vendor: "Ocean Freight (est.)",
            category: "Ocean Freight",
            amount: oceanCost,
            status: "unpaid",
            description: "Ocean freight cost from order charges",
            _synthetic: true,
          });
        }
      }

      const totalExpenses = syntheticExps.reduce((s, e) => s + (e.amount || 0), 0);
      const invoiceTotal  = inv?.total || 0;
      // Ghana orders: split profit (sell − Ghana Cost), same as the order page
      const { isGhanaOrder, ghanaSplit } = require("../utils/ghana");
      const gs = isGhanaOrder(o) ? ghanaSplit(o.charges || {}) : null;
      return {
        ghana:         gs ? { sell: gs.sell, ghanaCost: gs.ghanaCost, split: gs.split } : null,
        orderId:       o._id,
        refNumber:     o.refNumber,
        customerName:  o.customerName,
        customerEmail: (inv?.customerEmail || o.customerEmail || "").split(",")[0].trim(),
        vehicle:       [o.year, o.make, o.model].filter(Boolean).join(" "),
        vin:           o.vin,
        fuelType:      o.fuelType || "",
        orderStatus:   o.status,
        expenses:      syntheticExps,
        totalExpenses,
        invoice:       inv,
        invoiceTotal,
        profit:        invoiceTotal - totalExpenses,
      };
    });

    res.json({ load, rows });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Container discounts & extra charges ───────────────────────────────────────
// A discount (minus line) or extra charge is either split evenly (to the cent,
// leftover cents on the first invoices) across every open invoice, or put on
// one car's invoice. Either way it's a real invoice line, so it shows on each
// car's invoice and on the combined invoice, and balances/profit match what
// the customer is billed. The load keeps a record of each one (load.discounts).
const adjItemLabel = (rec) => rec.kind === "charge" ? rec.label : `${rec.label} (container discount)`;
const adjSign      = (rec) => rec.kind === "charge" ? 1 : -1;
const invoiceTotalOf = (items) => Math.round(items.reduce((s, i) => s + Number(i.amount || 0), 0) * 100) / 100;
const invoiceStatusOf = (inv) => {
  const paid = (inv.payments || []).reduce((s, p) => s + (p.amount || 0), 0);
  if (paid >= (inv.total || 0) && inv.total > 0) return "paid";
  return inv.sentAt ? "sent" : "draft";
};

// POST /api/container-loads/:id/discounts — body { label, amount, kind?, invoiceId? }
// kind "discount" (default) or "charge"; invoiceId = just that car's invoice.
router.post("/:id/discounts", express.json(), async (req, res) => {
  try {
    const Invoice = require("../models/Invoice");
    const kind   = req.body?.kind === "charge" ? "charge" : "discount";
    const label  = (req.body?.label || (kind === "charge" ? "Extra charge" : "Discount")).trim() || "Discount";
    const amount = Math.round(Number(req.body?.amount) * 100) / 100;
    if (!(amount > 0)) return res.status(400).json({ error: "Enter an amount." });

    const load = await ContainerLoad.findById(req.params.id);
    if (!load) return res.status(404).json({ error: "Not found" });
    const r = await applyLoadAdjustment(load, { kind, label, amount, invoiceId: req.body?.invoiceId, mode: req.body?.mode });
    if (r.error) return res.status(400).json({ error: r.error });
    await load.save();
    res.json({ discounts: load.discounts });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Combined invoice view: container-wide lines saved on the load (split across 2+
// invoices) are taken out of each car's row and returned as single lines, so the
// combined invoice lists them once (as when they were first typed in). One-car
// adjustments stay on that car's row.
function combinedView(load, invoices) {
  const wide = (load.discounts || []).filter(d => (d.perInvoice || []).length > 1 && (d.mode || "newLine") === "newLine");
  const strip = new Map();  // invoiceId → [{ desc, amount }]
  for (const d of wide) {
    for (const p of d.perInvoice) {
      const k = String(p.invoiceId);
      if (!strip.has(k)) strip.set(k, []);
      strip.get(k).push({ desc: adjItemLabel(d), amount: adjSign(d) * p.amount });
    }
  }
  const open = new Set(invoices.map(i => String(i._id)));
  const out = invoices.map(inv => {
    const rm = strip.get(String(inv._id));
    if (!rm) return inv;
    const items = [...(inv.items || [])];
    for (const s of rm) {
      const k = items.findIndex(i => i.description === s.desc && Math.abs(Number(i.amount) - s.amount) < 0.005);
      if (k >= 0) items.splice(k, 1);
    }
    const total = invoiceTotalOf(items);
    return { ...inv, items, subtotal: total, total };
  });
  // A line's amount on this combined invoice = its shares on the invoices being sent
  const onThese = d => Math.round(d.perInvoice.filter(p => open.has(String(p.invoiceId))).reduce((s, p) => s + p.amount, 0) * 100) / 100;
  const extraLines    = wide.filter(d => d.kind === "charge"   && onThese(d) > 0).map(d => ({ label: d.label, amount: onThese(d) }));
  const discountLines = wide.filter(d => d.kind !== "charge"   && onThese(d) > 0).map(d => ({ label: d.label, amount: onThese(d) }));
  return { invoices: out, extraLines, discountLines };
}

// Split a discount / extra charge across the load's open invoices (or one invoice)
// as real invoice lines, and record it on load.discounts (caller saves the load).
// Put a line's shares on the invoices (all open ones, split to the cent, or just one)
async function shareOut(load, { kind, label, amount, invoiceId }) {
  const Invoice = require("../models/Invoice");
  const scope = { orderId: { $in: load.orderIds } };
  if (invoiceId) scope._id = invoiceId;
  else scope.status = { $ne: "paid" };
  const invoices = await Invoice.find(scope).sort({ invoiceNumber: 1 });
  if (!invoices.length) return { error: invoiceId ? "That invoice isn't on this load." : "No open invoices on this load." };
  const rec = { kind, label };
  const cents = Math.round(amount * 100), n = invoices.length;
  const perInvoice = [];
  for (let i = 0; i < n; i++) {
    const inv   = invoices[i];
    const share = (Math.floor(cents / n) + (i < cents % n ? 1 : 0)) / 100;
    inv.items.push({ description: adjItemLabel(rec), amount: adjSign(rec) * share });
    inv.subtotal = inv.total = invoiceTotalOf(inv.items);
    inv.status = invoiceStatusOf(inv);
    await inv.save();
    perInvoice.push({ invoiceId: inv._id, invoiceNumber: inv.invoiceNumber, orderRef: inv.orderRef, amount: share });
  }
  return { perInvoice };
}

// Take a line's shares back off the invoices
async function unshare(disc) {
  const Invoice = require("../models/Invoice");
  for (const p of disc.perInvoice || []) {
    const inv = await Invoice.findById(p.invoiceId);
    if (!inv) continue;
    const idx = inv.items.findIndex(i => i.description === adjItemLabel(disc) && Math.abs(Number(i.amount) - adjSign(disc) * p.amount) < 0.005);
    if (idx < 0) continue;
    inv.items.splice(idx, 1);
    inv.subtotal = inv.total = invoiceTotalOf(inv.items);
    inv.status = invoiceStatusOf(inv);
    await inv.save();
  }
}

async function applyLoadAdjustment(load, { kind, label, amount, invoiceId, mode }) {
  const r = await shareOut(load, { kind, label, amount, invoiceId });
  if (r.error) return r;
  load.discounts.push({ kind, label, amount, perInvoice: r.perInvoice, mode: mode === "split" ? "split" : "newLine" });
  return r;
}

// PATCH /api/container-loads/:id/discounts/:discountId
//   { mode: "split" | "newLine" } — how it shows on the Combined invoice (amounts unchanged)
//   { label?, amount?, invoiceId? } — edit it: new name / amount, and which order it's on
//     (invoiceId = one car's invoice, "all" = split across all open invoices). The old
//     shares come off the invoices and the new ones go on.
router.patch("/:id/discounts/:discountId", express.json(), async (req, res) => {
  try {
    const load = await ContainerLoad.findById(req.params.id);
    if (!load) return res.status(404).json({ error: "Not found" });
    const d = load.discounts.id(req.params.discountId);
    if (!d) return res.status(404).json({ error: "Line not found" });
    const b = req.body || {};
    if (b.mode !== undefined) d.mode = b.mode === "split" ? "split" : "newLine";
    if (b.label !== undefined || b.amount !== undefined || b.invoiceId !== undefined) {
      const label  = String(b.label ?? d.label).trim() || d.label;
      const amount = b.amount !== undefined ? Math.round(Number(b.amount) * 100) / 100 : d.amount;
      if (!(amount > 0)) return res.status(400).json({ error: "Enter an amount." });
      const target = b.invoiceId === undefined
        ? ((d.perInvoice || []).length === 1 ? d.perInvoice[0].invoiceId : null)
        : (b.invoiceId && b.invoiceId !== "all" ? b.invoiceId : null);
      await unshare(d);
      const r = await shareOut(load, { kind: d.kind, label, amount, invoiceId: target });
      if (r.error) {   // put the old shares back so nothing is lost
        await shareOut(load, { kind: d.kind, label: d.label, amount: d.amount, invoiceId: (d.perInvoice || []).length === 1 ? d.perInvoice[0].invoiceId : null });
        return res.status(400).json({ error: r.error });
      }
      d.label = label; d.amount = amount; d.perInvoice = r.perInvoice;
    }
    await load.save();
    res.json({ discounts: load.discounts });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// DELETE /api/container-loads/:id/discounts/:discountId — undo an applied discount
router.delete("/:id/discounts/:discountId", async (req, res) => {
  try {
    const Invoice = require("../models/Invoice");
    const load = await ContainerLoad.findById(req.params.id);
    if (!load) return res.status(404).json({ error: "Not found" });
    const disc = load.discounts.id(req.params.discountId);
    if (!disc) return res.status(404).json({ error: "Discount not found" });

    await unshare(disc);
    disc.deleteOne();
    await load.save();
    res.json({ discounts: load.discounts });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// POST /api/container-loads/:id/split-baf — divide a per-container BAF amount
// evenly across the cars actually in the load and write it to each order's
// charges (both the sell price and the cost). BAF is a flat per-container fee
// from the shipping line, but it's billed per car, so a 3-car container was
// under-recovering ($100 x 3 = $300 vs a $400 cost). Body: { amount } (default
// 400). Split to whole cents; any leftover cents land on the first orders so
// the parts sum back to exactly `amount`.
// Body { fee: "hybrid" } splits the Hybrid/Electric surcharge (default $750 per
// container) the same way into hybridElectricFee instead.
const SPLIT_FEES = {
  baf:    { key: "emergencyBafFee",   label: "BAF",                       def: 400 },
  hybrid: { key: "hybridElectricFee", label: "Hybrid/Electric surcharge", def: 750 },
};
router.post("/:id/split-baf", express.json(), async (req, res) => {
  try {
    const Invoice = require("../models/Invoice");
    const fee = SPLIT_FEES[req.body?.fee] || SPLIT_FEES.baf;
    const amount = Number(req.body?.amount) > 0 ? Number(req.body.amount) : fee.def;

    const load = await ContainerLoad.findById(req.params.id).lean();
    if (!load) return res.status(404).json({ error: "Not found" });

    const all = await Order.find({ _id: { $in: load.orderIds } });
    if (!all.length) return res.status(400).json({ error: "This load has no orders" });

    // Hybrid/Electric surcharge is charged only to the hybrid/electric cars
    // (order fuel type); any other car in the load is cleared of it.
    const isHybrid = o => /^(hybrid|electric)$/i.test(String(o.fuelType || "").trim());
    const orders = fee.key === "hybridElectricFee" ? all.filter(isHybrid) : all;
    if (!orders.length) return res.status(400).json({ error: "No cars in this load are marked Hybrid or Electric (set the fuel type on the order first)" });
    if (fee.key === "hybridElectricFee") {
      for (const o of all.filter(o => !isHybrid(o) && (Number(o.charges?.hybridElectricFee) || Number(o.charges?.hybridElectricFeeCost)))) {
        o.charges = { ...(o.charges || {}), hybridElectricFee: "0.00", hybridElectricFeeCost: "0.00" };
        o.markModified("charges");
        await o.save();
      }
    }

    const n = orders.length;
    const cents = Math.round(amount * 100);
    const base = Math.floor(cents / n);
    const remainder = cents - base * n;

    const results = [];
    for (let i = 0; i < orders.length; i++) {
      const o = orders[i];
      const per = ((base + (i < remainder ? 1 : 0)) / 100).toFixed(2);
      o.charges = { ...(o.charges || {}), [fee.key]: per, [fee.key + "Cost"]: per };
      o.markModified("charges");
      o.timeline = o.timeline || [];
      o.timeline.push({ action: `${fee.label} Split`, details: `Container ${fee.label} split — $${per} of $${amount.toFixed(2)} across ${n} car(s) in load "${load.name}".`, createdAt: new Date() });
      await o.save();
      const invoiced = await Invoice.exists({ orderId: o._id });
      results.push({ refNumber: o.refNumber, perCar: per, alreadyInvoiced: !!invoiced });
    }

    res.json({ amount, count: n, perCar: (base / 100).toFixed(2), results,
      invoicedCount: results.filter(r => r.alreadyInvoiced).length });
  } catch (e) {
    console.error("[ContainerLoad] split-baf error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// POST /api/container-loads/:id/mark-all-paid — record one container payment
// against every unpaid invoice in the load, each for its own remaining
// balance. Body: { method, date, reference }. For when a customer pays for a
// whole container at once and you don't want to open each invoice.
// One container payment applied to the load's invoices in order (oldest invoice #
// first): each gets what it still owes until the money runs out — the last one
// may be part-paid. amount = null pays everything (Mark All Paid). Uses the
// invoice page's own rules: paid only when fully covered, the order goes to
// Paid/Completed (release-aware) and a release held for payment goes out.
async function applyContainerPayment(loadId, { amount = null, method = "", date, reference = "" }) {
  const Invoice = require("../models/Invoice");
  const { recalcStatus, syncOrderStatus } = require("./invoices");
  const when = date ? new Date(date) : new Date();
  const load = await ContainerLoad.findById(loadId).lean();
  if (!load) return { status: 404, error: "Not found" };

  const invoices = await Invoice.find({ orderId: { $in: load.orderIds } }).sort({ invoiceNumber: 1 });
  const orders   = await Order.find({ _id: { $in: load.orderIds } }).select("refNumber").lean();
  const refByOrder = Object.fromEntries(orders.map(o => [String(o._id), o.refNumber]));
  const noInvoice = orders.filter(o => !invoices.some(i => String(i.orderId) === String(o._id)));
  const note = `Container payment — Load "${load.name}"${reference ? ` (ref: ${reference})` : ""}`;

  let left = amount === null ? Infinity : Math.round(Number(amount) * 100);   // in cents
  const results = [];
  let paidCount = 0, partCount = 0, totalCents = 0;
  for (const inv of invoices) {
    const prev = Math.round((inv.payments || []).reduce((s, p) => s + (p.amount || 0), 0) * 100);
    const owed = Math.max(0, Math.round((inv.total || 0) * 100) - prev);
    if (inv.status === "paid" || owed <= 0) { results.push({ invoiceNumber: inv.invoiceNumber, refNumber: refByOrder[String(inv.orderId)], skipped: "already paid" }); continue; }
    if (left <= 0) { results.push({ invoiceNumber: inv.invoiceNumber, refNumber: refByOrder[String(inv.orderId)], applied: 0, stillDue: owed / 100 }); continue; }
    const pay = Math.min(owed, left);
    left -= pay; totalCents += pay;
    inv.payments.push({ amount: pay / 100, method, date: when, notes: note });
    inv.status = recalcStatus(inv);
    inv.paidAt = inv.status === "paid" ? when : null;
    await inv.save();
    await syncOrderStatus(inv);
    if (inv.orderId) {
      await Order.findByIdAndUpdate(inv.orderId, { $push: { timeline: { action: "Payment Recorded",
        details: `$${(pay / 100).toFixed(2)} of a container payment (load "${load.name}") applied to ${inv.invoiceNumber}${inv.status === "paid" ? " — paid in full" : ` — $${((owed - pay) / 100).toFixed(2)} still due`}`, createdAt: new Date() } } });
    }
    if (inv.status === "paid") paidCount++; else partCount++;
    results.push({ invoiceNumber: inv.invoiceNumber, refNumber: refByOrder[String(inv.orderId)], applied: pay / 100, stillDue: (owed - pay) / 100 });
  }
  return {
    paidCount, partCount,
    totalRecorded: totalCents / 100,
    unapplied: amount === null || left === Infinity ? 0 : left / 100,   // more than the load owed
    ordersWithoutInvoice: noInvoice.map(o => o.refNumber),
    results,
  };
}

router.post("/:id/mark-all-paid", express.json(), async (req, res) => {
  try {
    const r = await applyContainerPayment(req.params.id, { ...(req.body || {}), amount: null });
    if (r.error) return res.status(r.status || 400).json({ error: r.error });
    res.json(r);
  } catch (e) {
    console.error("[ContainerLoad] mark-all-paid error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// POST /api/container-loads/:id/record-payment — { amount, method, date, reference }
// A partial container payment, applied to the invoices in order.
router.post("/:id/record-payment", express.json(), async (req, res) => {
  try {
    const amount = Number(req.body?.amount);
    if (!(amount > 0)) return res.status(400).json({ error: "Enter the amount received." });
    const r = await applyContainerPayment(req.params.id, { ...(req.body || {}), amount });
    if (r.error) return res.status(r.status || 400).json({ error: r.error });
    res.json(r);
  } catch (e) {
    console.error("[ContainerLoad] record-payment error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// Draft BL attached to invoice emails — the load's own docs first, then any
// order's docs (matched by label or filename containing "draft").
const isDraftBl = f => /^draft/i.test(f.label || "") || /draft/i.test(f.originalName || "") || /draft/i.test(f.filename || "");
function findDraftBl(load, orders) {
  const own = (load.files || []).find(isDraftBl);
  if (own) return { file: own, orderRef: null };
  for (const o of orders) {
    const f = (o.files || []).find(isDraftBl);
    if (f) return { file: f, orderRef: o.refNumber || null };
  }
  return { file: null, orderRef: null };
}

// GET /api/container-loads/:id/draft-bl — which Draft BL the invoice emails will attach
router.get("/:id/draft-bl", async (req, res) => {
  try {
    const load = await ContainerLoad.findById(req.params.id).lean();
    if (!load) return res.status(404).json({ error: "Not found" });
    const orders = await Order.find({ _id: { $in: load.orderIds } }).select("refNumber files").lean();
    const { file, orderRef } = findDraftBl(load, orders);
    res.json(file?.driveFileId
      ? { found: true, name: file.originalName || file.filename || "Draft-BL.pdf", orderRef }
      : { found: false });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// POST /api/container-loads/:id/send-all-invoices — send invoices for all orders in load
router.post("/:id/send-all-invoices", express.json(), async (req, res) => {
  try {
    const Invoice = require("../models/Invoice");
    const { getGmailAccessToken } = require("../utils/gmail");
    const { generateInvoicePdf } = require("./invoices");
    const { google } = require("googleapis");

    const { to, subject, body, extraLines, discountLines } = req.body || {};
    if (!to) return res.status(400).json({ error: "to is required" });

    const load = await ContainerLoad.findById(req.params.id).lean();
    if (!load) return res.status(404).json({ error: "Not found" });

    let invoices = await Invoice.find({ orderId: { $in: load.orderIds }, status: { $ne: "paid" } }).lean();
    const orders   = await Order.find({ _id: { $in: load.orderIds } }).lean();
    const orderMap = {};
    for (const o of orders) orderMap[String(o._id)] = o;

    // Split each "split"-mode extra line (e.g. a container-wide BAF) evenly across
    // every invoice being sent, and persist it so the invoice's own total (used
    // elsewhere for profit tracking) matches what the customer was actually billed.
    // "newLine"-mode lines aren't tied to any one vehicle — those stay combined-only
    // (see generateCombinedInvoicePdf) and are intentionally skipped here.
    const validExtraLines = (extraLines || []).filter(l => l.label && l.amount && l.mode !== "newLine");
    if (validExtraLines.length && invoices.length) {
      // Split to the cent: leftover cents go on the first invoices so the parts add up
      // to exactly the line amount (e.g. $100 / 3 = 33.34 + 33.33 + 33.33)
      const n = invoices.length;
      const shareOf = (amount, k) => { const c = Math.round(Number(amount) * 100); return (Math.floor(c / n) + (k < c % n ? 1 : 0)) / 100; };
      invoices = await Promise.all(invoices.map(async (inv, k) => {
        const newItems = [
          ...(inv.items || []),
          ...validExtraLines.map(l => ({ description: l.label, amount: shareOf(l.amount, k) })),
        ];
        const newTotal = Math.round(newItems.reduce((s, i) => s + Number(i.amount || 0), 0) * 100) / 100;
        return Invoice.findByIdAndUpdate(
          inv._id,
          { items: newItems, subtotal: newTotal, total: newTotal },
          { new: true }
        ).lean();
      }));
    }

    // Generate all invoice PDFs
    const attachments = [];
    for (const inv of invoices) {
      try {
        const order = orderMap[String(inv.orderId)] || null;
        const pdfBuf = await generateInvoicePdf(inv, order);
        attachments.push({ filename: `Invoice-${inv.invoiceNumber}.pdf`, content: pdfBuf.toString("base64") });
      } catch (err) {
        console.warn(`PDF gen failed for ${inv.invoiceNumber}:`, err.message);
      }
    }

    if (!attachments.length) return res.status(400).json({ error: "No invoices to send" });

    // Attach Draft BL — check load files first, then fall back to any order's files
    try {
      const { downloadDriveFile } = require("../googleDrive");
      const fs = require("fs");
      const os = require("os");

      const { file: draftFile } = findDraftBl(load, orders);
      if (draftFile?.driveFileId) {
        const tmpPath = require("path").join(os.tmpdir(), `draft-bl-${Date.now()}.pdf`);
        await downloadDriveFile(draftFile.driveFileId, tmpPath);
        const buf = fs.readFileSync(tmpPath);
        fs.unlinkSync(tmpPath);
        attachments.push({ filename: draftFile.originalName || "Draft-BL.pdf", content: buf.toString("base64") });
      }
    } catch (draftErr) {
      console.warn("[send-all-invoices] Could not attach Draft BL:", draftErr.message);
    }
    // Cotonou units: each one's CTN goes with the invoices + Draft BL
    for (const o of orders) {
      for (const a of await require("../utils/ctnAttach").ctnAttachments(o)) attachments.push({ filename: a.filename, content: a.content });
    }

    // Build one MIME email with all PDFs attached
    const from     = `Dor Ldor Global <${process.env.GMAIL_USER}>`;
    const boundary = "DDG_LOAD_" + Date.now();

    const mimeLines = [
      `From: ${from}`,
      `To: ${to}`,
      `Subject: =?UTF-8?B?${Buffer.from(subject).toString("base64")}?=`,
      `MIME-Version: 1.0`,
      `Content-Type: multipart/mixed; boundary="${boundary}"`,
      ``,
      `--${boundary}`,
      `Content-Type: text/plain; charset="UTF-8"`,
      ``,
      body || "",
      ``,
    ];

    for (const att of attachments) {
      mimeLines.push(
        `--${boundary}`,
        `Content-Type: application/pdf; name="${att.filename}"`,
        `Content-Transfer-Encoding: base64`,
        `Content-Disposition: attachment; filename="${att.filename}"`,
        ``,
        b64lines(att.content),
        ``
      );
    }
    mimeLines.push(`--${boundary}--`);

    const raw = Buffer.from(mimeLines.join("\r\n")).toString("base64url");
    const accessToken = await getGmailAccessToken();
    const gmail = google.gmail("v1");
    const auth  = new google.auth.OAuth2();
    auth.setCredentials({ access_token: accessToken });
    await gmail.users.messages.send({ userId: "me", requestBody: { raw }, auth });

    // Mark all sent invoices
    for (const inv of invoices) {
      await Invoice.findByIdAndUpdate(inv._id, {
        $set: { status: "sent", sentAt: new Date() },
        $push: { timeline: { action: "Invoice Sent", details: `Sent in bulk email for container load ${load.name}`, createdAt: new Date() } },
      });
    }

    const draftAttached = attachments.some(a => /draft/i.test(a.filename));
    res.json({ sent: invoices.length, to, attachments: attachments.map(a => a.filename), draftAttached });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// GET /api/container-loads/:id/combined-invoice-pdf — download combined invoice for preview
router.get("/:id/combined-invoice-pdf", async (req, res) => {
  try {
    const Invoice = require("../models/Invoice");
    const { generateCombinedInvoicePdf } = require("./invoices");

    const load = await ContainerLoad.findById(req.params.id).lean();
    if (!load) return res.status(404).json({ error: "Not found" });

    const invoices = await Invoice.find({ orderId: { $in: load.orderIds }, status: { $ne: "paid" } }).lean();
    const orders   = await Order.find({ _id: { $in: load.orderIds } }).lean();
    if (!invoices.length) return res.status(400).json({ error: "No invoices found" });

    // Optional ?extraLines=<JSON> and ?discountLines=<JSON> so a preview download reflects lines not yet sent
    let extraLines = [], discountLines = [];
    if (req.query.extraLines) {
      try { extraLines = JSON.parse(req.query.extraLines); } catch { /* ignore malformed param */ }
    }
    if (req.query.discountLines) {
      try { discountLines = JSON.parse(req.query.discountLines); } catch { /* ignore malformed param */ }
    }

    // Saved container-wide lines show once under the cars; preview-only lines add on
    const view = combinedView(load, invoices);
    const buf = await generateCombinedInvoicePdf(view.invoices, orders, load,
      { extraLines: [...view.extraLines, ...extraLines], discountLines: [...view.discountLines, ...discountLines] });
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="Combined-Invoice-${load.name}.pdf"`);
    res.send(buf);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// POST /api/container-loads/:id/send-combined-invoice — generate single combined invoice and send
router.post("/:id/send-combined-invoice", express.json(), async (req, res) => {
  try {
    const Invoice = require("../models/Invoice");
    const { getGmailAccessToken } = require("../utils/gmail");
    const { generateCombinedInvoicePdf } = require("./invoices");
    const { google } = require("googleapis");

    const { to, subject, body, extraLines, discountLines } = req.body || {};
    if (!to) return res.status(400).json({ error: "to is required" });

    const load = await ContainerLoad.findById(req.params.id).lean();
    if (!load) return res.status(404).json({ error: "Not found" });

    let invoices = await Invoice.find({ orderId: { $in: load.orderIds }, status: { $ne: "paid" } }).lean();
    const orders   = await Order.find({ _id: { $in: load.orderIds } }).lean();
    if (!invoices.length) return res.status(400).json({ error: "No invoices to send" });

    // Extra lines typed in the send window (COAT inspection, amendment fee …) are saved
    // like "+ line": split across the open invoices and recorded on the load, so the
    // system's invoice totals / balances / profit match what the customer was billed.
    // The PDF still shows them in their own section, so the split copies are left out
    // of the per-car rows below (no double counting).
    const savedLines = (extraLines || []).filter(l => l.label && Number(l.amount) > 0);
    let loadNow = load;
    if (savedLines.length) {
      const loadDoc = await ContainerLoad.findById(req.params.id);
      for (const l of savedLines) {
        await applyLoadAdjustment(loadDoc, { kind: "charge", label: String(l.label).trim(), amount: Math.round(Number(l.amount) * 100) / 100, mode: l.mode });
      }
      await loadDoc.save();
      loadNow = loadDoc.toObject();
      invoices = await Invoice.find({ orderId: { $in: load.orderIds }, status: { $ne: "paid" } }).lean();
    }
    // Every container-wide line saved on the load (this send's + earlier ones) shows
    // once under the cars, not split inside each car's row
    const view = combinedView(loadNow, invoices);
    const pdfBuf = await generateCombinedInvoicePdf(view.invoices, orders, load,
      { extraLines: view.extraLines, discountLines: [...view.discountLines, ...(discountLines || [])] });
    const filename = `Combined-Invoice-${load.name}.pdf`;
    const b64 = pdfBuf.toString("base64");

    // Save a copy of the invoice PDF into the load's docs
    try {
      const loadDoc = await ContainerLoad.findById(req.params.id);
      if (loadDoc) {
        if (!loadDoc.driveFolderId) {
          const { createDriveFolder: mkFolder } = require("../googleDrive");
          const folder = await mkFolder(loadDoc.name || "Container Load", "root");
          loadDoc.driveFolderId = folder.id;
          loadDoc.driveFolderLink = folder.webViewLink;
        }
        const uploaded = await uploadBufferToDrive(pdfBuf, filename, "application/pdf", loadDoc.driveFolderId);
        // Replace any existing combined invoice doc so we don't accumulate duplicates
        loadDoc.files = (loadDoc.files || []).filter(f => !/^Combined-Invoice-/i.test(f.originalName));
        loadDoc.files.push({
          label: "Invoice",
          originalName: filename,
          filename: uploaded.name,
          driveFileId: uploaded.id,
          path: uploaded.webViewLink,
          mimetype: "application/pdf",
          uploadedAt: new Date(),
        });
        await loadDoc.save();
      }
    } catch (uploadErr) { console.warn("Could not save invoice to load docs:", uploadErr.message); }

    // Collect attachments: combined invoice + Draft BL if found
    const combinedAttachments = [{ filename, b64 }];
    try {
      const { downloadDriveFile } = require("../googleDrive");
      const fs = require("fs");
      const os = require("os");
      const { file: draftFile } = findDraftBl(load, orders);
      if (draftFile?.driveFileId) {
        const tmpPath = require("path").join(os.tmpdir(), `draft-bl-${Date.now()}.pdf`);
        await downloadDriveFile(draftFile.driveFileId, tmpPath);
        const buf = fs.readFileSync(tmpPath);
        fs.unlinkSync(tmpPath);
        combinedAttachments.push({ filename: draftFile.originalName || "Draft-BL.pdf", b64: buf.toString("base64") });
      }
    } catch (draftErr) {
      console.warn("[send-combined-invoice] Could not attach Draft BL:", draftErr.message);
    }
    // Cotonou units: each one's CTN goes with the combined invoice + Draft BL
    for (const o of orders) {
      for (const a of await require("../utils/ctnAttach").ctnAttachments(o)) combinedAttachments.push({ filename: a.filename, b64: a.content });
    }

    const from     = `Dor Ldor Global <${process.env.GMAIL_USER}>`;
    const boundary = "DDG_COMB_" + Date.now();
    const attachmentParts = combinedAttachments.map(a => [
      `--${boundary}`,
      `Content-Type: application/pdf; name="${a.filename}"`,
      `Content-Transfer-Encoding: base64`,
      `Content-Disposition: attachment; filename="${a.filename}"`,
      ``, b64lines(a.b64), ``,
    ].join("\r\n")).join("\r\n");
    const mimeLines = [
      `From: ${from}`, `To: ${to}`,
      `Subject: =?UTF-8?B?${Buffer.from(subject).toString("base64")}?=`,
      `MIME-Version: 1.0`, `Content-Type: multipart/mixed; boundary="${boundary}"`,
      ``, `--${boundary}`, `Content-Type: text/plain; charset="UTF-8"`, ``,
      body || "", ``,
      attachmentParts,
      `--${boundary}--`,
    ];

    const raw = Buffer.from(mimeLines.join("\r\n")).toString("base64url");
    const accessToken = await getGmailAccessToken();
    const gmail = google.gmail("v1");
    const auth  = new google.auth.OAuth2();
    auth.setCredentials({ access_token: accessToken });
    await gmail.users.messages.send({ userId: "me", requestBody: { raw }, auth });

    for (const inv of invoices) {
      await Invoice.findByIdAndUpdate(inv._id, {
        $set: { status: "sent", sentAt: new Date() },
        $push: { timeline: { action: "Invoice Sent", details: `Sent as combined invoice PDF for load ${load.name}`, createdAt: new Date() } },
      });
    }

    res.json({ sent: invoices.length, to, filename });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// GET /api/container-loads/by-order/:orderId — find which load contains this order
router.get("/by-order/:orderId", async (req, res) => {
  try {
    const load = await ContainerLoad.findOne({ orderIds: req.params.orderId }).lean();
    if (!load) return res.json(null);
    res.json({ _id: load._id, name: load.name, vessel: load.vessel, pol: load.pol, pod: load.pod,
      containerNumber: load.containerNumber, bookingNumber: load.bookingNumber, status: load.status });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// GET /api/container-loads/:id/files — list Drive files merged with stored labels
router.get("/:id/files", async (req, res) => {
  try {
    const load = await ContainerLoad.findById(req.params.id).lean();
    if (!load) return res.status(404).json({ error: "Not found" });
    if (!load.driveFolderId) return res.json([]);
    const driveFiles = await listFilesInFolder(load.driveFolderId);
    // Merge Drive metadata with stored labels from MongoDB
    const labelMap = {};
    for (const f of (load.files || [])) {
      if (f.driveFileId) labelMap[f.driveFileId] = f.label || "Document";
    }
    const merged = driveFiles.map(f => ({ ...f, label: labelMap[f.id] || "Document" }));
    res.json(merged);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// PATCH /api/container-loads/:id/files/:fileId/label — update a file's label
router.patch("/:id/files/:fileId/label", express.json(), async (req, res) => {
  try {
    const { label } = req.body;
    if (!label) return res.status(400).json({ error: "label required" });
    const load = await ContainerLoad.findById(req.params.id);
    if (!load) return res.status(404).json({ error: "Not found" });
    const f = (load.files || []).find(f => f.driveFileId === req.params.fileId);
    if (f) { f.label = label; await load.save(); }
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// POST /api/container-loads/:id/email-draft-bl — email Draft BL to customers
router.post("/:id/email-draft-bl", express.json(), async (req, res) => {
  try {
    const { to, subject, body } = req.body || {};
    if (!to) return res.status(400).json({ error: "to is required" });

    const load = await ContainerLoad.findById(req.params.id).lean();
    if (!load) return res.status(404).json({ error: "Not found" });

    // Find Draft BL file
    const isDraft = f => /^draft/i.test(f.label || "");
    const draftFile = (load.files || []).find(isDraft);
    if (!draftFile?.driveFileId) return res.status(400).json({ error: "No Draft BL found in this load's docs" });

    // Download Draft BL from Drive
    const { downloadDriveFile } = require("../googleDrive");
    const fsNode = require("fs");
    const os     = require("os");
    const tmpPath = require("path").join(os.tmpdir(), `draft-bl-${Date.now()}.pdf`);
    await downloadDriveFile(draftFile.driveFileId, tmpPath);
    const draftBuf = fsNode.readFileSync(tmpPath);
    fsNode.unlinkSync(tmpPath);

    // Send via Gmail
    const { getGmailAccessToken } = require("../utils/gmail");
    const { google } = require("googleapis");
    const from     = `Dor Ldor Global <${process.env.GMAIL_USER}>`;
    const boundary = "DDG_DRAFTBL_" + Date.now();
    const mimeLines = [
      `From: ${from}`,
      `To: ${to}`,
      `Subject: =?UTF-8?B?${Buffer.from(subject || "Draft BL").toString("base64")}?=`,
      `MIME-Version: 1.0`,
      `Content-Type: multipart/mixed; boundary="${boundary}"`,
      ``,
      `--${boundary}`,
      `Content-Type: text/plain; charset="UTF-8"`,
      ``,
      body || "",
      ``,
      `--${boundary}`,
      `Content-Type: application/pdf; name="${draftFile.originalName || "Draft-BL.pdf"}"`,
      `Content-Transfer-Encoding: base64`,
      `Content-Disposition: attachment; filename="${draftFile.originalName || "Draft-BL.pdf"}"`,
      ``,
      b64lines(draftBuf),
      ``,
      `--${boundary}--`,
    ];
    const raw = Buffer.from(mimeLines.join("\r\n")).toString("base64url");
    const accessToken = await getGmailAccessToken();
    const gmail = google.gmail("v1");
    const auth  = new google.auth.OAuth2();
    auth.setCredentials({ access_token: accessToken });
    await gmail.users.messages.send({ userId: "me", requestBody: { raw }, auth });

    res.json({ ok: true, to });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// POST /api/container-loads/:id/upload — upload a file to Drive
router.post("/:id/upload", upload.single("file"), async (req, res) => {
  try {
    const load = await ContainerLoad.findById(req.params.id);
    if (!load) return res.status(404).json({ error: "Not found" });

    // Create Drive folder if missing — nested under Dor L'Dor Global → Container Loads
    if (!load.driveFolderId) {
      const parentId = await getContainerParentFolder();
      const folderName = `Container ${load.name}`;
      const folder = await createDriveFolder(folderName, parentId);
      load.driveFolderId   = folder.id;
      load.driveFolderLink = folder.webViewLink;
    }

    // Auto-parse PDFs before uploading (read file while still on disk)
    let parsed = null;
    if (/pdf/i.test(req.file.mimetype)) {
      try {
        const pdfParse = require("pdf-parse");
        const buf  = fs.readFileSync(req.file.path);
        const rawText = (await pdfParse(buf).catch(() => ({}))).text || "";
        parsed = { ...parseBLText(rawText, req.file.originalname), _rawLines: rawText.split(/\r?\n/).map(l=>l.trim()).filter(Boolean).slice(0,80) };
        if (!/^(Title|Invoice)$/.test(req.body.label || "")) parsed = await parseWithClaude(buf, parsed);
      } catch (_) { /* non-fatal */ }
    }

    const uploaded = await uploadFileToDrive(
      req.file.path,
      req.file.originalname,
      req.file.mimetype,
      load.driveFolderId
    );
    try { fs.unlinkSync(req.file.path); } catch (_) {}

    const label = req.body.label || "Document";
    load.files.push({
      label,
      originalName: req.file.originalname,
      filename:     uploaded.name,
      driveFileId:  uploaded.id,
      driveUrl:     uploaded.webViewLink,
      mimetype:     req.file.mimetype,
    });

    // Auto-advance load status to Sailed once the Draft BL is in — mirrors
    // the order-level Draft-upload → Sailed automation in orders.js
    const PRE_SAIL_LOAD_STATUSES = ["Pending", "Booked", "Loaded"];
    if (label === "Draft BL" && PRE_SAIL_LOAD_STATUSES.includes(load.status)) {
      load.status = "Sailed";
    }

    await load.save();
    await syncLoadOrders(load).catch(e => console.warn("[ContainerLoad] status sync:", e.message));
    if (label === "Draft BL") sendDraftToCustomers(load._id);

    const populated = await ContainerLoad.findById(load._id).populate("orderIds").lean();
    res.json({ ...populated, parsed });
  } catch (e) {
    if (req.file?.path) try { fs.unlinkSync(req.file.path); } catch (_) {}
    console.error("[ContainerLoad] upload error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// DELETE /api/container-loads/:id/files/:fileId
router.delete("/:id/files/:fileId", async (req, res) => {
  try {
    const load = await ContainerLoad.findById(req.params.id);
    if (!load) return res.status(404).json({ error: "Not found" });
    // Delete from Google Drive
    try { await drive.files.delete({ fileId: req.params.fileId }); } catch (_) {}
    load.files = (load.files || []).filter(f => f.driveFileId !== req.params.fileId);
    await load.save();
    const populated = await ContainerLoad.findById(load._id).populate("orderIds").lean();
    res.json(populated);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// PATCH /api/container-loads/:id/files/:fileId/rename
router.patch("/:id/files/:fileId/rename", express.json(), async (req, res) => {
  try {
    const { name } = req.body;
    if (!name) return res.status(400).json({ error: "name required" });
    await drive.files.update({ fileId: req.params.fileId, requestBody: { name } });
    // Update name in load.files array too
    const load = await ContainerLoad.findById(req.params.id);
    if (load) {
      const f = (load.files || []).find(f => f.driveFileId === req.params.fileId);
      if (f) { f.filename = name; f.originalName = name; await load.save(); }
    }
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// POST /api/container-loads/:id/parse-bl — parse BL/draft PDF and extract fields
router.post("/:id/parse-bl", express.json(), async (req, res) => {
  try {
    const { url, filename } = req.body;
    if (!url) return res.status(400).json({ error: "url required" });

    // Fetch the file content from Drive
    const fileRes = await fetch(url.replace("/view", "/export?format=txt&").replace("open?id=", "export?id=").replace(/\/view.*/, "/export?format=txt"));
    let text = "";
    if (fileRes.ok) {
      text = await fileRes.text();
    }

    // If we couldn't get text via export, try the proxy
    if (!text || text.length < 50) {
      const proxyRes = await fetch(`https://drive.google.com/uc?export=download&id=${extractDriveId(url)}`);
      if (proxyRes.ok) text = await proxyRes.text();
    }

    // Parse key fields from the text
    const parsed = parseBLText(text, filename);
    res.json(parsed);
  } catch (e) {
    console.error("[ContainerLoad] parse-bl error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// POST /api/container-loads/:id/parse-bl-file — parse uploaded file directly
router.post("/:id/parse-bl-file", upload.single("file"), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: "No file" });

    // Use pdf-parse if PDF, otherwise read as text
    let text = "", pdf = null;
    try {
      if (req.file.mimetype === "application/pdf") {
        const pdfParse = require("pdf-parse");
        const buf  = fs.readFileSync(req.file.path);
        pdf = buf;
        text = (await pdfParse(buf).catch(() => ({}))).text || "";
      } else {
        text = fs.readFileSync(req.file.path, "utf8");
      }
    } finally {
      try { fs.unlinkSync(req.file.path); } catch (_) {}
    }

    const basic = { ...parseBLText(text, req.file.originalname), _rawLines: text.split(/\r?\n/).map(l=>l.trim()).filter(Boolean).slice(0,80) };
    res.json(pdf ? await parseWithClaude(pdf, basic) : basic);
  } catch (e) {
    console.error("[ContainerLoad] parse-bl-file error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

function extractDriveId(url) {
  const m = url.match(/[-\w]{25,}/);
  return m ? m[0] : "";
}

function parseBLText(text, filename = "") {
  const t = text || "";
  const lines = t.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const clean = (s, max = 60) => (s || "").replace(/\s+/g, " ").trim().slice(0, max);

  const inline = (...patterns) => {
    for (const pat of patterns) {
      for (const line of lines) {
        const m = line.match(pat);
        if (m?.[1]) return m[1].trim();
      }
    }
    return "";
  };

  // ── Container number: 4 uppercase letters + 7 digits (ISO 6346) ──────────────
  let containerNumber =
    inline(/(?:CNTR?|CONTAINER)\s*(?:NO|NUMBER|#)[.:\s]+([A-Z]{4}\d{7})/i) ||
    (t.match(/\b([A-Z]{4}\d{7})\b/)?.[1] || "");
  // Hapag-Lloyd: "FANU  3598398" has double space — scan lines explicitly
  if (!containerNumber) {
    for (const line of lines) {
      const m = line.match(/\b([A-Z]{4})\s+(\d{7})\b/);
      if (m) { containerNumber = m[1] + m[2]; break; }
    }
  }

  // ── Seal: "SEAL: XXXXXXX" or after container on same line "SEKU4051437 /46048962/" ──
  let sealNumber = inline(/SEAL\s*(?:NO|NUMBER|#)?[.:\s]+(\d{5,})/i);
  if (!sealNumber && containerNumber) {
    for (const line of lines) {
      if (line.includes(containerNumber)) {
        const after = line.slice(line.indexOf(containerNumber) + containerNumber.length);
        const m = after.match(/[\/\s]+(\d{6,})/);
        if (m) { sealNumber = m[1]; break; }
      }
    }
  }
  // Hapag-Lloyd: "SEAL:\n120182" — label on one line, number on next
  if (!sealNumber) {
    for (let i = 0; i < lines.length - 1; i++) {
      if (/^SEAL:?\s*$/i.test(lines[i])) {
        const m = lines[i + 1].match(/^(\d{5,})$/);
        if (m) { sealNumber = m[1]; break; }
      }
    }
  }

  // ── Booking number ────────────────────────────────────────────────────────────
  // Format A (OOCL): "BOOKING NO." header, numeric value on next line
  // Format B: "BOOKING NO: 2331483910" inline
  // Format C (Sallaum): "5. DOCUMENT NUMBER: XXXXX"
  // Format D (Hapag-Lloyd): "B/L-No. HLCUBSC2607BEAK3" alphanumeric
  let bookingNumber = inline(/BOOKING\s*(?:NO|NUMBER|#)[.:\s]+(\d{7,12})/i);
  // Hapag-Lloyd: the booking no. is the "Carrier's Reference" (8 digits), which
  // pdf-parse glues onto the B/L no.: "98667584HLCUBSC261271085". Take the booking
  // no., not the B/L no.
  const isHapag = /HAPAG|\bHLC[A-Z]{1,3}[A-Z0-9]{6,}/i.test(t);
  if (!bookingNumber && isHapag) {
    const glued = t.match(/(?<!\d)(\d{8})\s*HLC[A-Z0-9]{8,20}/);
    if (glued) bookingNumber = glued[1];
    else {
      for (let i = 0; i < lines.length - 1; i++) {
        if (/Carrier.s\s+Reference/i.test(lines[i])) {
          const m = (lines[i].replace(/.*Reference:?/i, "") + " " + lines[i + 1]).match(/(?<!\d)(\d{8})(?!\d)/);
          if (m) { bookingNumber = m[1]; break; }
        }
      }
    }
  }
  if (!bookingNumber) {
    for (let i = 0; i < lines.length - 1; i++) {
      if (/BOOKING\s*NO/i.test(lines[i])) {
        const m = lines[i + 1].match(/(?<![A-Z])(\d{7,12})(?!\d)/);
        if (m) { bookingNumber = m[1]; break; }
      }
    }
  }
  // Alphanumeric B/L number (Hapag-Lloyd, MSC, etc.)
  if (!bookingNumber) bookingNumber =
    inline(/B\/L[-\s]*No\.?\s+([A-Z0-9]{8,25})/i) ||
    inline(/B\/L\s*(?:NUMBER|NO|#)[.:\s]+([A-Z0-9]{6,25})/i) ||
    inline(/(?:5\.\s*DOCUMENT\s+NUMBER|DOCUMENT\s+NUMBER)[:\s]*(\S+)/i) ||
    inline(/B\/?L\s*(?:NUMBER|NO)[:\s]*(\S+)/i) ||
    (t.match(/\b(\d{10})\b/)?.[1] || "");
  // Hapag-Lloyd: "B/L-No." label alone on line, value appears many lines later as "HLCxxxPage"
  if (!bookingNumber) {
    for (let i = 0; i < lines.length - 1; i++) {
      if (/^B\/L[-\s]*No\.?$/i.test(lines[i])) {
        for (let j = i + 1; j < Math.min(i + 50, lines.length); j++) {
          const m = lines[j].match(/^([A-Z0-9]{12,20}?)(?:Page\d*)?$/);
          if (m) { bookingNumber = m[1]; break; }
        }
        break;
      }
    }
  }

  // ── Vessel + Voyage ───────────────────────────────────────────────────────────
  // Format A (OOCL page 2): "VESSEL: CMA CGM AMBITION VOYAGE: 013E B/L NO.: OOLU..."
  // Format B (OOCL page 1): line after "VESSEL/VOYAGE/FLAG..." header:
  //   "CMA CGM AMBITION 013E NEW YORK NEW YORK"  (vessel voyageCode POL POL)
  // Format C (slash style): "OOCL SEOUL / 120E New York"

  let vessel = "", voyage = "", pol = "";

  // Format A — "VESSEL [NAME]: X VOYAGE: Y" on same line (must have actual value after VESSEL keyword)
  const inlineVV = lines.find(l =>
    /VESSEL[:\s]/i.test(l) && /VOYAGE[:\s]/i.test(l) &&
    /VESSEL(?:\s+\w+)?[:\s]+[A-Z]/i.test(l)  // guard: must have a capital letter value after VESSEL
  );
  if (inlineVV) {
    // handles both "VESSEL: X VOYAGE: Y" and "VESSEL NAME: X VOYAGE: Y"
    const m = inlineVV.match(/VESSEL(?:\s+\w+)?[:\s]+([A-Z][A-Z0-9 \-]+?)\s+VOYAGE[:\s]+(\S+)/i);
    if (m) { vessel = m[1].trim(); voyage = m[2].trim(); }
  }

  // Format B — line immediately after a header row containing both VESSEL and VOYAGE
  // handles: "VESSEL/VOYAGE/FLAG", "Vessel(s): Voyage-No.:", etc.
  if (!vessel) {
    for (let i = 0; i < lines.length - 1; i++) {
      if (/VESSEL/i.test(lines[i]) && /VOYAGE/i.test(lines[i]) && !/JAMAICA|EXPRESS|CMA|OOCL/i.test(lines[i])) {
        const val = lines[i + 1];
        // Skip if next line is clearly a form field label (has lowercase letters or colons), not a vessel name
        if (/[a-z]|:/.test(val)) continue;
        // Voyage code pattern: e.g. 013E, 629E, 120W, 526S
        const m = val.match(/^((?:[A-Z][A-Z0-9 \-]*?)+?)\s+(\d{3}[A-Z]\d*|[A-Z]{0,2}\d{3,4}[A-Z]?)\s*(.*)?$/);
        if (m) {
          vessel = m[1].trim();
          voyage = m[2].trim();
          pol    = (m[3] || "").trim();
        } else {
          vessel = val.trim();
        }
        break;
      }
    }
  }

  // Format C — slash-separated "VESSEL / VOYAGE [POL]"
  if (!vessel) {
    for (const line of lines) {
      const m = line.match(/^([A-Z][A-Z0-9 \-]{2,}?)\s*\/\s*([A-Z0-9]*\d[A-Z0-9]*)(?:\s+(.+))?$/);
      if (m) {
        vessel = m[1].trim();
        voyage = m[2].trim();
        pol    = (m[3] || "").trim();
        break;
      }
    }
  }

  // If pol looks like "NEW YORK NEW YORK" (doubled two-column merge), de-dup it
  if (pol) {
    const words = pol.trim().split(/\s+/);
    const h = words.length / 2;
    if (Number.isInteger(h) && h > 0 && words.slice(0, h).join(" ") === words.slice(h).join(" "))
      pol = words.slice(0, h).join(" ");
  }

  // ── POL fallback ──────────────────────────────────────────────────────────────
  if (!pol && vessel) {
    // The vessel line often contains: "VESSEL VOYAGE POL [POL]"
    // Find that line and strip out the known vessel+voyage to get the city
    const vesselBase = vessel.replace(` ${voyage}`, "").trim();
    for (const line of lines) {
      if (line.startsWith(vesselBase) && line.includes(voyage)) {
        const rest = line.slice(line.indexOf(voyage) + voyage.length).trim();
        if (rest) {
          // "NEW YORK NEW YORK" → de-dup → "NEW YORK"
          const words = rest.split(/\s+/);
          const h = Math.floor(words.length / 2);
          pol = (h > 0 && words.slice(0, h).join(" ") === words.slice(h).join(" "))
            ? words.slice(0, h).join(" ")
            : words.slice(0, Math.min(words.length, 3)).join(" "); // first 1-3 words
        }
        break;
      }
    }
  }
  if (!pol) {
    for (let i = 0; i < lines.length - 1; i++) {
      if (/PORT\s+OF\s+LOADING/i.test(lines[i]) && !/DISCHARGE/i.test(lines[i])) {
        // Same-line: "PORT OF LOADING: HOUSTON, TX"
        const same = lines[i].match(/PORT\s+OF\s+LOADING[:\s]+([A-Z][A-Z0-9 ,]+)/i);
        if (same) { pol = same[1].trim().replace(/,\s*$/, ""); break; }
        // Next line: "Port of Loading:\nHOUSTON, TX"
        const next = lines[i + 1];
        if (next && /^[A-Z]/.test(next) && next.length < 60 && !/DISCHARGE|DELIVERY|NUMBER/i.test(next)) {
          pol = next.trim(); break;
        }
      }
    }
  }

  // ── POD: "PORT OF DISCHARGE" section ─────────────────────────────────────────
  let pod = "";
  for (let i = 0; i < lines.length; i++) {
    if (/PORT\s+OF\s+DISCHARGE/i.test(lines[i])) {
      // Same-line: "PORT OF DISCHARGE: TINCAN/LAGOS"
      const same = lines[i].match(/PORT\s+OF\s+DISCHARGE[:\s]+([A-Z][A-Z0-9\/\- ]+)/i);
      const raw = same ? same[1].trim() : (lines[i + 1] || "").trim();
      if (!raw) continue;
      // Skip if raw looks like a form field label (has lowercase or colons)
      if (/[a-z]|:/.test(raw)) continue;
      // "TINCAN/LAGOS" → take last segment after slash (actual port city)
      let candidate = raw.includes("/") ? raw.split("/").pop().trim() : raw;
      const words = candidate.split(/\s+/);
      // "TEMA TEMA FCL/FCL" → de-dup; strip FCL/CY suffixes
      if (words[0] === words[1]) candidate = words[0];
      candidate = candidate.replace(/\s*(FCL|CY\/CY|DCL|CY).*/i, "").trim();
      if (candidate && candidate.length > 1) { pod = candidate; break; }
    }
  }
  // Fallback for numbered-field formats
  if (!pod) {
    for (let i = 0; i < lines.length - 1; i++) {
      if (/16\.\s*FOREIGN\s*PORT/i.test(lines[i])) {
        for (let j = i + 1; j < Math.min(i + 6, lines.length); j++) {
          if (!/^\d+\.\s+[A-Z]/.test(lines[j]) && lines[j].length > 1 && lines[j].length < 60) {
            pod = lines[j]; break;
          }
        }
        break;
      }
    }
  }
  // Hapag-Lloyd fallback: "TINCAN/LAGOS" standalone line — take last segment after slash
  if (!pod) {
    for (const line of lines) {
      if (/^[A-Z]{2,}\/[A-Z]{2,}$/.test(line) && !/FCL|DCL|CY|CFS/i.test(line)) {
        pod = line.split("/").pop().trim();
        break;
      }
    }
  }

  // ── Maersk waybill: each label on its own line, value on the next ────────────
  const isMaersk = /\bMAEU\b|MAERSK\s+(?:BILL OF LADING|A\/S)/i.test(t);
  if (isMaersk) {
    const below = (label) => {
      const i = lines.findIndex(l => label.test(l));
      return i >= 0 ? (lines[i + 1] || "") : "";
    };
    vessel = below(/^Vessel$/i) || vessel;
    voyage = below(/^Voyage\s+No\.?$/i) || voyage;
    pol    = below(/^Port of Loading$/i) || pol;
    pod    = below(/^Port of Discharge$/i) || pod;
  }

  // ── Combine vessel + voyage for display ──────────────────────────────────────
  const vesselFull = vessel && voyage ? `${vessel} ${voyage}` : vessel;

  // ── AES ITN ───────────────────────────────────────────────────────────────────
  const aesItn = inline(/AES\s+ITN[:\s]+(\S+)/i) || inline(/ITN[:\s]+(X\d{14})/i);

  // ── VINs — 17-char ────────────────────────────────────────────────────────────
  const vins = [...new Set((t.match(/\bVIN[:\s]*([A-HJ-NPR-Z0-9]{17})\b/gi) || [])
    .map(v => v.replace(/VIN[:\s]*/i, "").trim()))];

  // Infer shipping line from booking number
  const bn = clean(bookingNumber, 30);
  let shippingLine = "";
  if      (/^NYC/i.test(bn))              shippingLine = "ARKAS";
  else if (/^233/.test(bn))               shippingLine = "OOCL";
  else if (/^(NAM|CMAU)/i.test(bn))       shippingLine = "CMA CGM";
  else if (/^27[24]/.test(bn) || isMaersk) shippingLine = "MAERSK";
  else if (/^(HLCU|HLCB)/i.test(bn) || isHapag) shippingLine = "HAPAG LLOYD";

  return {
    containerNumber: clean(containerNumber, 20),
    sealNumber:      clean(sealNumber, 20),
    bookingNumber:   bn,
    vessel:          clean(vesselFull, 60),
    pol:             clean(pol, 40),
    pod:             clean(pod, 40),
    aesItn:          clean(aesItn, 20),
    shippingLine,
    vins,
  };
}

// DELETE /api/container-loads/:id
router.delete("/:id", async (req, res) => {
  try {
    await ContainerLoad.findByIdAndDelete(req.params.id);
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ── Email sender ──────────────────────────────────────────────────────────────
async function sendRawEmail({ to, cc, subject, body }) {
  const from = `Dor Ldor Global <${process.env.GMAIL_USER}>`;
  const mimeLines = [
    `From: ${from}`,
    `To: ${to}`,
    ...(cc ? [`Cc: ${cc}`] : []),
    `Subject: =?UTF-8?B?${Buffer.from(subject).toString("base64")}?=`,
    `MIME-Version: 1.0`,
    `Content-Type: text/plain; charset="UTF-8"`,
    ``,
    body,
  ];
  const raw = Buffer.from(mimeLines.join("\r\n")).toString("base64url");
  const accessToken = await getGmailAccessToken();
  const resp = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
    method: "POST",
    headers: { "Authorization": `Bearer ${accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ raw }),
  });
  const result = await resp.json();
  if (!resp.ok) throw new Error(result.error?.message || "Gmail error");
  console.log(`[ContainerLoad] Email sent → ${to}${cc ? " (cc: "+cc+")" : ""}`);
}

module.exports = router;
module.exports.buildEmailDraft = buildEmailDraft;

// ── Draft builder (exported so frontend can also call GET /draft) ─────────────
// "PARTS / BOXES" block for the loader email — one line per part with its tracking #
function partsBlock(parts) {
  const list = (parts || []).filter(p => p.tracking || p.description);
  if (!list.length) return "";
  return [`PARTS / BOXES (${list.length}) — PLEASE LOAD IN THIS CONTAINER`,
    ...list.map(p => [p.owner, p.description, [p.carrier, p.tracking].filter(Boolean).join(" ")].filter(Boolean).join(" — ").toUpperCase())].join("\n");
}

function buildEmailDraft(load, orders) {
  const destination = (load.pod || "DESTINATION").toUpperCase();
  const pol         = (load.pol || "NJ").toUpperCase();
  const custName    = orders[0]?.customerName || "";
  const subject     = `${load.name} CONTAINER TO ${destination} - ${custName}`.trim();

  const cBlock = [
    "CONSIGNEE INFO",
    load.consigneeName    || "—",
    load.consigneeAddress || "—",
    load.consigneePhone   ? `TEL: ${load.consigneePhone}`   : null,
    load.consigneeEmail   ? `EMAIL: ${load.consigneeEmail}` : null,
    load.consigneeTin     ? `TIN#: ${load.consigneeTin}`    : null,
  ].filter(Boolean).join("\n");

  const nBlock = [
    "NOTIFY PARTY INFO",
    load.notifyName    || "—",
    load.notifyAddress || "—",
    load.notifyPhone   ? `TEL: ${load.notifyPhone}`   : null,
    load.notifyEmail   ? `EMAIL: ${load.notifyEmail}` : null,
    load.notifyTin     ? `TIN#: ${load.notifyTin}`    : null,
  ].filter(Boolean).join("\n");

  const unitLines = orders.map(o => {
    const ymm = [o.year, o.make, o.model].filter(Boolean).join(" ") || "—";
    return `${ymm}   ${o.vin || "—"}`;
  }).join("\n");

  const partLines = partsBlock(load.parts);

  const body = [
    `SEE ATTACHED LOAD LIST FOR CONTAINER TO ${destination}`,
    `PLEASE CONFIRM THIS UNIT AND ITS TITLE`,
    ``,
    cBlock,
    ``,
    nBlock,
    ``,
    unitLines,
    ``,
    ...(partLines ? [partLines, ``] : []),
    `Thank you,`,
    `Dor Ldor Global`,
  ].join("\n");

  const wh = findWarehouse(load.pol);
  // E-Z Cargo's addresses only go on E-Z Cargo (NJ) loads
  const ez = /E\s*-?\s*Z\s*CARGO|^NJ$|NEW\s*JERSEY|NEW\s*YORK|NEWARK|ELIZABETH/i.test(load.pol || "") || (wh && /e-?zcargo/i.test(wh.loaderTo || ""));
  const noEz = (list) => ez ? (list || "") : (list || "").split(",").map(s => s.trim()).filter(s => s && !/@e-?zcargo\.com/i.test(s)).join(", ");
  return {
    to: load.loaderEmail || (wh ? wh.loaderTo : (ez ? LOADER_TO : "")),
    cc: noEz(load.loaderCc || (wh ? wh.loaderCc : (ez ? LOADER_CC : ""))),
    subject, body,
  };
}

// GET /api/container-loads/:id/email-draft
router.get("/:id/email-draft", async (req, res) => {
  try {
    const load = await ContainerLoad.findById(req.params.id).populate("orderIds").lean();
    if (!load) return res.status(404).json({ error: "Not found" });
    res.json(buildEmailDraft(load, load.orderIds));
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});
