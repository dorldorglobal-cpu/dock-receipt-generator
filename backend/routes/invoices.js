const express = require("express");
const router  = express.Router();
const path    = require("path");
const multer  = require("multer");
const Invoice        = require("../models/Invoice");
const Order          = require("../models/Order");
const CustomerCredit = require("../models/CustomerCredit");
const PDFDocument = require("pdfkit");
const { uploadBufferToDrive, deleteDriveFile, downloadDriveFile } = require("../googleDrive");
const { b64lines } = require("../utils/mime");
const { isGhanaOrder, isNoSplitItem } = require("../utils/ghana");

const memUploadInv = multer({ storage: multer.memoryStorage() });

// ── Auto-generate next invoice number ─────────────────────────────────────────
async function nextInvoiceNumber() {
  const year = new Date().getFullYear();
  const last = await Invoice.findOne(
    { invoiceNumber: new RegExp(`^INV-${year}-`) },
    { invoiceNumber: 1 },
    { sort: { invoiceNumber: -1 } }
  ).lean();
  if (!last) return `INV-${year}-0001`;
  const seq = parseInt((last.invoiceNumber || "").split("-")[2] || "0", 10);
  return `INV-${year}-${String(seq + 1).padStart(4, "0")}`;
}

// ── Format helper ──────────────────────────────────────────────────────────────
const fmt = (n) => {
  const num = Number(n || 0);
  return (num < 0 ? "-$" : "$") +
    Math.abs(num).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
};

// ── Replace the "Invoice"-labeled Drive file on an order with a fresh PDF ─────
// Deletes any existing Invoice file(s) from Drive + order.files, uploads the
// newly generated PDF, and logs a timeline entry. Saves the order. Returns
// true if the file was replaced, false if there was nothing to attach to
// (no Drive folder on the order) or the upload failed.
async function replaceInvoiceFileOnOrder(order, pdfBuffer, invoiceNumber) {
  if (!order?.driveFolderId) return false;
  try {
    const oldInvoiceFiles = (order.files || []).filter(
      (f) => (f.label || "").toLowerCase() === "invoice" ||
             /^Invoice-/i.test(f.originalName || f.filename || "")
    );
    for (const f of oldInvoiceFiles) {
      if (f.driveFileId) await deleteDriveFile(f.driveFileId).catch(() => {});
    }
    const oldIds = new Set(oldInvoiceFiles.map(f => f.driveFileId).filter(Boolean));
    order.files = (order.files || []).filter(
      (f) => (f.label || "").toLowerCase() !== "invoice" &&
             !/^Invoice-/i.test(f.originalName || f.filename || "") &&
             !oldIds.has(f.driveFileId)
    );

    const fileName = `Invoice-${invoiceNumber}.pdf`;
    const uploaded  = await uploadBufferToDrive(pdfBuffer, fileName, "application/pdf", order.driveFolderId);

    order.files.push({
      label:        "Invoice",
      originalName: fileName,
      filename:     uploaded.name,
      driveFileId:  uploaded.id,
      path:         uploaded.webViewLink,
      mimetype:     "application/pdf",
    });

    order.timeline.push({
      action:    "Invoice Updated",
      details:   `Invoice ${invoiceNumber} edited — old invoice file replaced with updated PDF.`,
      createdAt: new Date(),
    });

    await order.save();
    return true;
  } catch (e) {
    console.error("replaceInvoiceFileOnOrder error:", e.message);
    return false;
  }
}

// Arrival date for an order: its own, else the container load it's in
async function arrivalFor(order) {
  if (!order) return "";
  if (order.arrivalDate) return order.arrivalDate;
  try {
    const ContainerLoad = require("../models/ContainerLoad");
    const cl = await ContainerLoad.findOne({ orderIds: order._id }).select("arrivalDate").lean();
    return cl?.arrivalDate || "";
  } catch (_) { return ""; }
}

// ── POST /api/invoices — create invoice + log to order timeline ───────────────
router.post("/", async (req, res) => {
  try {
    const { orderId, items, notes, dueDate } = req.body;

    const order = await Order.findById(orderId);
    if (!order) return res.status(404).json({ error: "Order not found" });

    // Generating an invoice is a reliable signal the vehicle has shipped —
    // auto-advance to Sailed, same "from" set as the Draft-BL-upload trigger
    // in orders.js. Never regresses a later status (Arrived/Paid/Completed/etc).
    const PRE_SAIL_STATUSES = ["New Order", "Awaiting Pickup", "Picked Up", "Delivered", "Waiting to Sail"];
    const advanceToSailed = async () => {
      if (!PRE_SAIL_STATUSES.includes(order.status)) return;
      await Order.findByIdAndUpdate(orderId, {
        $set: { status: "Sailed" },
        $push: { timeline: { action: "Status Changed", details: `Auto-updated from "${order.status}" to "Sailed" on invoice generated.`, createdAt: new Date() } },
      });
    };

    // Never duplicate — if an invoice already exists for this order, update it
    const existing = await Invoice.findOne({ orderId }).sort({ createdAt: 1 });
    if (existing) {
      const total = (items || []).reduce((s, i) => s + Number(i.amount || 0), 0);
      const updated = await Invoice.findByIdAndUpdate(existing._id, {
        items: items || [],
        subtotal: total,
        total,
        notes: notes || existing.notes,
        ...(dueDate ? { dueDate: new Date(dueDate) } : {}),
      }, { new: true });
      await advanceToSailed();
      return res.json(updated);
    }

    const invoiceNumber = await nextInvoiceNumber();
    const total = (items || []).reduce((s, i) => s + Number(i.amount || 0), 0);
    const arrival = await arrivalFor(order);

    // Derive shipping line from booking number prefix or container load vessel
    const bn = (order.bookingNumber || "").toUpperCase();
    let shippingLine = bn.startsWith("SLSE") || bn.startsWith("SLS")
      ? "SALLAUM LINES"
      : bn.startsWith("ACL") || bn.startsWith("GLL")
      ? "ACL / Grimaldi"
      : order.shippingLine || "";
    // If order is in a container load, use the load's vessel as shipping line
    if (!shippingLine || shippingLine === order.shippingLine) {
      try {
        const ContainerLoad = require("../models/ContainerLoad");
        const cl = await ContainerLoad.findOne({ orderIds: order._id }).select("vessel").lean();
        if (cl?.vessel) shippingLine = cl.vessel;
      } catch (_) {}
    }

    const invoice = await Invoice.create({
      invoiceNumber,
      orderId,
      orderRef:         order.refNumber,
      customerName:     order.customerName,
      customerEmail:    order.customerEmail,
      customerPhone:    order.customerPhone,
      vehicle:          [order.year, order.make, order.model].filter(Boolean).join(" ") || "",
      vin:              order.vin,
      pol:              order.pol,
      pod:              order.pod,
      requestType:      order.requestType      || "RORO",
      pickupLocation:   order.pickupLocation   || "",
      deliveryLocation: order.deliveryLocation || "",
      bookingNumber:    order.bookingNumber    || "",
      voyage:           order.voyage           || "",
      arrivalDate:      arrival,
      shippingLine,
      items:         items || [],
      subtotal:      total,
      total,
      notes:         notes || "",
      dueDate:       (() => {
        if (dueDate) return new Date(dueDate);
        if (arrival) {
          const arr = new Date(arrival);
          if (!isNaN(arr)) return arr;
        }
        return null;
      })(),
      status:        "draft",
    });

    // Log to order timeline
    await Order.findByIdAndUpdate(orderId, {
      $push: {
        timeline: {
          action:    "Invoice Generated",
          details:   `Invoice ${invoiceNumber} generated — Total: ${fmt(total)}`,
          createdAt: new Date(),
        },
      },
    });
    await advanceToSailed();

    res.json(invoice);
  } catch (e) {
    console.error("Create invoice error:", e);
    res.status(500).json({ error: e.message });
  }
});

// ── GET /api/invoices — list invoices (search / filter) ───────────────────────
router.get("/", async (req, res) => {
  try {
    const { status, search, from, to } = req.query;
    const q = {};

    if (status && status !== "all") q.status = { $regex: `^${status}$`, $options: "i" };

    if (from || to) {
      q.createdAt = {};
      if (from) q.createdAt.$gte = new Date(from);
      if (to)   q.createdAt.$lte = new Date(new Date(to).setHours(23, 59, 59, 999));
    }

    if (search) {
      const re = new RegExp(search.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
      // Anything printed on the invoice: booking, voyage, line, ports, contact, line items, notes…
      q.$or = [
        "customerName", "invoiceNumber", "orderRef", "vehicle", "vin", "bookingNumber", "voyage",
        "shippingLine", "pol", "pod", "customerEmail", "customerPhone", "notes", "items.description",
      ].map(f => ({ [f]: re }));
    }

    let invoices = await Invoice.find(q).sort({ createdAt: -1 }).lean();

    // Also search orders by customerName/customerPhone/customerEmail so invoices
    // remain findable even if the order's customer was edited after invoice creation
    if (search) {
      const re = new RegExp(search.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
      const Order = require("../models/Order");
      // …anything on the order (booking, lot #, vessel, voyage, carrier, consignee…)
      const matchingOrders = await Order.find({
        $or: [
          "customerName", "customerPhone", "customerEmail", "consigneeName", "buyerName", "vin",
          "bookingNumber", "lotNumber", "vessel", "voyage", "dispatchCarrier", "refNumber",
          "pickupLocation", "deliveryLocation", "aesItn", "titleNumber",
        ].map(f => ({ [f]: re })),
      }).select("_id").lean();
      // …or on its container load (booking, container #, seal, name, vessel)
      const ContainerLoad = require("../models/ContainerLoad");
      const loads = await ContainerLoad.find({
        $or: ["bookingNumber", "containerNumber", "sealNumber", "name", "vessel"].map(f => ({ [f]: re })),
      }).select("orderIds").lean();
      const loadOrderIds = loads.flatMap(l => l.orderIds || []);

      if (matchingOrders.length || loadOrderIds.length) {
        const orderIds = [...matchingOrders.map(o => o._id), ...loadOrderIds];
        const existingIds = new Set(invoices.map(i => String(i._id)));
        const extra = await Invoice.find({ orderId: { $in: orderIds } })
          .sort({ createdAt: -1 }).lean();
        for (const inv of extra) {
          if (!existingIds.has(String(inv._id))) invoices.push(inv);
        }
        invoices.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
      }
    }

    // Vessel / voyage / sail date from each invoice's order, for the "Sailed" column
    const OrderM = require("../models/Order");
    const oIds = [...new Set(invoices.map(i => i.orderId).filter(Boolean).map(String))];
    if (oIds.length) {
      const os = await OrderM.find({ _id: { $in: oIds } }).select("vessel voyage sailDate status").lean();
      const byId = new Map(os.map(o => [String(o._id), o]));
      // Container cars keep the vessel on their container load, not on the order
      const noVessel = os.filter(o => !o.vessel).map(o => o._id);
      const loadByOrder = new Map();
      if (noVessel.length) {
        const ContainerLoad = require("../models/ContainerLoad");
        const loads = await ContainerLoad.find({ orderIds: { $in: noVessel } }).select("orderIds vessel voyage sailDate").lean();
        for (const l of loads) for (const id of (l.orderIds || [])) loadByOrder.set(String(id), l);
      }
      for (const inv of invoices) {
        const o = inv.orderId && byId.get(String(inv.orderId));
        if (!o) continue;
        const l = !o.vessel ? loadByOrder.get(String(o._id)) : null;
        inv.sail = {
          vessel:   o.vessel   || l?.vessel   || "",
          voyage:   o.voyage   || l?.voyage   || "",
          sailDate: o.sailDate || l?.sailDate || "",
          status:   o.status   || "",
        };
      }
    }

    res.json(invoices);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ── GET /api/invoices/by-order/:orderId — invoices for a specific order ───────
router.get("/by-order/:orderId", async (req, res) => {
  try {
    const invoices = await Invoice.find({ orderId: req.params.orderId })
      .sort({ createdAt: -1 }).lean();
    res.json(invoices);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ── GET /api/invoices/overdue — list unpaid invoices past due date ────────────
// Must be registered before GET /:id — otherwise Express matches "overdue" as
// the :id param and this route is never reached.
router.get("/overdue", async (req, res) => {
  try {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const overdue = await Invoice.find({
      status:  { $ne: "paid" },
      dueDate: { $lt: today },
    }).select("invoiceNumber customerName total payments dueDate status orderId orderRef vehicle vin sentAt").sort({ dueDate: 1 }).lean();
    res.json(overdue);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── POST /api/invoices/run-reminders — manually trigger the overdue-invoice ──
// reminder job (normally runs automatically once a day). With no body, runs
// the full batch. Pass { invoiceId, force: true } to send just one invoice's
// reminder right now (e.g. a per-row "Send Reminder Now" button).
router.post("/run-reminders", express.json(), async (req, res) => {
  try {
    const { runInvoiceReminders } = require("../services/invoiceReminders");
    const { invoiceId, force } = req.body || {};
    const summary = await runInvoiceReminders({ invoiceId, force: !!force });
    res.json(summary);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── GET /api/invoices/to-invoice — carrier-billed cars and their invoice status ──
// Built from the carrier bills themselves, so no car is left off: every RORO order
// with a Sallaum bill (Expenses import) or an ACL rated BL / ocean-freight bill
// (BL Separator / ACL import). Grouped by the bill it came in on — Sallaum invoice #,
// or ACL vessel + voyage — newest first. ?days=60 limits to recent bills.
router.get("/to-invoice", async (req, res) => {
  try {
    const Expense = require("../models/Expense");
    const days  = Math.min(Math.max(parseInt(req.query.days, 10) || 60, 1), 3650);
    const since = new Date(Date.now() - days * 86400000);

    const bills = await Expense.find({
      category: "Ocean Freight", orderId: { $ne: null }, createdAt: { $gte: since },
      vendor: { $regex: /sallaum|acl|grimaldi/i },
    }).select("orderId vendor amount invoiceNumber notes createdAt").sort({ createdAt: -1 }).lean();
    const rated = await Order.find({
      requestType: { $ne: "Container" }, status: { $ne: "Canceled" },
      files: { $elemMatch: { label: "Rated Draft", uploadedAt: { $gte: since } } },
    }).select("_id").lean();

    const billByOrder = new Map();
    for (const b of bills) if (!billByOrder.has(String(b.orderId))) billByOrder.set(String(b.orderId), b);
    const ids = [...new Set([...billByOrder.keys(), ...rated.map(r => String(r._id))])];
    const orders = await Order.find({ _id: { $in: ids }, requestType: { $ne: "Container" }, status: { $ne: "Canceled" } })
      .select("refNumber customerName year make model vin bookingNumber shippingLine vessel voyage pol pod status arrivalDate holds files charges")
      .lean();
    const invs = await Invoice.find({ orderId: { $in: orders.map(o => o._id) } })
      .select("orderId invoiceNumber status total sentAt createdAt").sort({ createdAt: 1 }).lean();
    const invByOrder = new Map();
    for (const i of invs) if (!invByOrder.has(String(i.orderId))) invByOrder.set(String(i.orderId), i);

    // "Freight: $900.00, BAF: $350.00, Other/NR/FK: $450.00" → [{ label, amount }]
    const breakdown = (notes) => [...String(notes || "").matchAll(/([A-Za-z][A-Za-z ./()-]*?):\s*\$([\d,]+\.\d{2})/g)]
      .map(m => ({ label: m[1].trim(), amount: parseFloat(m[2].replace(/,/g, "")) }))
      .filter(x => !/^(voyage|pol|pod|booking)$/i.test(x.label));

    const groups = new Map();
    for (const o of orders) {
      const bill = billByOrder.get(String(o._id));
      const isSallaum = /sallaum/i.test(bill?.vendor || o.shippingLine || "");
      const ratedFile = (o.files || []).filter(f => f.label === "Rated Draft").sort((a, b) => new Date(b.uploadedAt) - new Date(a.uploadedAt))[0];
      const when = new Date(Math.max(+(bill ? new Date(bill.createdAt) : 0), +(ratedFile ? new Date(ratedFile.uploadedAt) : 0)));
      const key = isSallaum && /^SLSE-SL/i.test(bill?.invoiceNumber || "")
        ? `SAL:${bill.invoiceNumber}`
        : `${isSallaum ? "SAL" : "ACL"}:${o.vessel || "?"}|${o.voyage || ""}`;
      const label = key.startsWith("SAL:SLSE")
        ? `Sallaum invoice ${bill.invoiceNumber}`
        : `${isSallaum ? "Sallaum" : "ACL / Grimaldi"} · ${o.vessel || "vessel ?"}${o.voyage ? ` ${o.voyage}` : ""}`;
      if (!groups.has(key)) groups.set(key, { key, label, line: isSallaum ? "SALLAUM" : "ACL", date: when, rows: [] });
      const g = groups.get(key);
      if (when > g.date) g.date = when;

      const inv = invByOrder.get(String(o._id));
      const st  = String(inv?.status || "").toLowerCase();
      // Bill notes carry the split for Sallaum; otherwise show the order's recorded costs
      let parts = breakdown(bill?.notes);
      if (!parts.length) {
        const c = o.charges || {};
        const COSTS = [["oceanCost", "Ocean"], ["emergencyBafFeeCost", "EBAF"], ["nonRunnerFeeCost", "Non-runner"],
                       ["forkliftFeeCost", "Forklift"], ["storagePortFeeCost", "Port storage"]];
        parts = COSTS.map(([k, label]) => ({ label, amount: parseFloat(c[k]) || 0 })).filter(p => p.amount > 0);
      }
      const carrierCost = bill?.amount || parts.reduce((s, p) => s + p.amount, 0);
      g.rows.push({
        orderId: o._id, refNumber: o.refNumber, customerName: o.customerName,
        vehicle: [o.year, o.make, o.model].filter(Boolean).join(" "), vin: o.vin || "",
        booking: o.bookingNumber || "", pol: o.pol || "", pod: o.pod || "", arrivalDate: o.arrivalDate || "",
        carrierCost, breakdown: parts,
        flags: (o.holds || []).filter(h => !h.resolvedAt).map(h => h.note || h.holdType),
        invoice: inv ? { id: inv._id, number: inv.invoiceNumber, total: inv.total, sentAt: inv.sentAt || null } : null,
        invoiceStatus: !inv ? "none" : st === "paid" ? "paid" : st === "sent" ? "sent" : "draft",
      });
    }

    const out = [...groups.values()]
      .map(g => ({ ...g, rows: g.rows.sort((a, b) => String(a.refNumber).localeCompare(String(b.refNumber))),
        counts: g.rows.reduce((c, r) => { c[r.invoiceStatus] = (c[r.invoiceStatus] || 0) + 1; return c; }, {}) }))
      .sort((a, b) => b.date - a.date);
    res.json({ days, groups: out });
  } catch (e) {
    console.error("to-invoice error:", e);
    res.status(500).json({ error: e.message });
  }
});

// ── GET /api/invoices/credits — every customer with credit on account ────────
// { "<customerName>": balance } for balances above a cent; drives the CREDIT badges.
// Registered before GET /:id so "credits" isn't taken as an invoice id.
router.get("/credits", async (req, res) => {
  try {
    const all = await CustomerCredit.find({ balance: { $gt: 0.005 } }).select("customerName balance").lean();
    res.json(Object.fromEntries(all.map((c) => [c.customerName, Math.round(c.balance * 100) / 100])));
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── GET /api/invoices/owed — what each customer still owes ───────────────────
// { "<customerName>": amount } over billed invoices (sent, or part-paid); drives
// the OWES badges. Also registered before GET /:id.
router.get("/owed", async (req, res) => {
  try {
    const open = await Invoice.find({ status: { $ne: "paid" } }).select("customerName total payments status").lean();
    const owed = {};
    for (const i of open) {
      const paid = (i.payments || []).reduce((s, p) => s + (p.amount || 0), 0);
      if (i.status === "draft" && !paid) continue;
      const due = (i.total || 0) - paid;
      if (due > 0.005 && i.customerName) owed[i.customerName] = Math.round(((owed[i.customerName] || 0) + due) * 100) / 100;
    }
    res.json(owed);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── GET /api/invoices/:id — single invoice ────────────────────────────────────
router.get("/:id", async (req, res) => {
  try {
    const inv = await Invoice.findById(req.params.id).lean();
    if (!inv) return res.status(404).json({ error: "Invoice not found" });
    res.json(inv);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ── PUT /api/invoices/:id — update items / amounts of an existing invoice ────
// Regenerates the PDF and, if the order has a Drive file for it, replaces the
// old "Invoice" attachment on the order with the freshly generated one so
// opening the order reflects the edit (e.g. a discount applied after billing).
router.put("/:id", async (req, res) => {
  try {
    const { notes, dueDate } = req.body;
    let items = req.body.items;

    const existingInv = await Invoice.findById(req.params.id).lean();
    if (!existingInv) return res.status(404).json({ error: "Invoice not found" });

    // Container lines (+ line / + discount / combined-invoice extras) are saved as this
    // car's share on its invoice. The order page rebuilds the invoice from the order's
    // charges, which doesn't know about them — so put any missing share back. To take a
    // container line off, use Remove on the load's billing screen.
    try {
      const ContainerLoad = require("../models/ContainerLoad");
      const loads = await ContainerLoad.find({ "discounts.perInvoice.invoiceId": existingInv._id }).select("discounts").lean();
      const have = [...(items || [])];
      for (const l of loads) for (const d of l.discounts || []) {
        const p = (d.perInvoice || []).find(x => String(x.invoiceId) === String(existingInv._id));
        if (!p) continue;
        const desc = d.kind === "charge" ? d.label : `${d.label} (container discount)`;
        const amt  = (d.kind === "charge" ? 1 : -1) * p.amount;
        const k = have.findIndex(i => i.description === desc && Math.abs(Number(i.amount) - amt) < 0.005);
        if (k >= 0) have.splice(k, 1);                         // already on the invoice
        else (items = [...(items || [])]).push({ description: desc, amount: amt });
      }
    } catch (e) { console.warn("[invoice update] container lines check failed:", e.message); }

    const total = Math.round((items || []).reduce((s, i) => s + Number(i.amount || 0), 0) * 100) / 100;

    // Load the full order doc (not lean) so we can mutate + save it below
    const order = existingInv.orderId ? await Order.findById(existingInv.orderId) : null;

    // Use user-passed dueDate; fall back to order arrivalDate
    let computedDueDate = dueDate ? new Date(dueDate) : null;
    const arrival = await arrivalFor(order);
    if (!computedDueDate && arrival) {
      const arr = new Date(arrival);
      if (!isNaN(arr)) computedDueDate = arr;
    }

    // Sync any "Discount" line item(s) onto order.charges.discount so the
    // order's internal Sell/Cost/Profit breakdown reflects it too, and so a
    // later "Generate Invoice" from the order page doesn't silently drop it.
    if (order) {
      // (container discounts live on the load, not the order's own charges)
      const discountItems = (items || []).filter((i) => /discount/i.test(i.description || "") && !/\(container discount\)/i.test(i.description || ""));
      const discountTotal = discountItems.reduce((s, i) => s + Number(i.amount || 0), 0);
      const discountDesc  = discountItems.map((i) => i.description).filter(Boolean).join(", ");
      if (!order.charges) order.charges = {};
      order.charges.discount     = discountTotal;
      order.charges.discountDesc = discountDesc;
      order.markModified("charges");
    }

    const inv = await Invoice.findByIdAndUpdate(
      req.params.id,
      {
        items:    items || [],
        subtotal: total,
        total,
        notes:    notes ?? undefined,
        dueDate:  computedDueDate,
        updatedAt: new Date(),
        // Always keep customerName in sync with the order
        ...(order?.customerName ? { customerName: order.customerName } : {}),
      },
      { new: true }
    ).lean();

    if (!inv) return res.status(404).json({ error: "Invoice not found" });

    // Regenerate the PDF and swap it in on the order (if one is attached there)
    // — replaceInvoiceFileOnOrder saves the order, so the charges.discount
    // change above rides along with it.
    let fileReplaced = false;
    if (order) {
      try {
        const pdfBuffer = await generateInvoicePdf(inv, order);
        fileReplaced = await replaceInvoiceFileOnOrder(order, pdfBuffer, inv.invoiceNumber);
      } catch (fileErr) {
        console.error("Invoice PDF regeneration/upload failed:", fileErr.message);
      }
    }

    // Log to order timeline (replaceInvoiceFileOnOrder already logged + saved when it ran).
    // Push onto the same in-memory `order` doc and save once — mixing this with a
    // separate findByIdAndUpdate would race with the charges.discount save above
    // and silently drop whichever write lost.
    if (!fileReplaced && order) {
      order.timeline.push({
        action:    "Invoice Updated",
        details:   `Invoice ${inv.invoiceNumber} updated — Total: ${fmt(total)}`,
        createdAt: new Date(),
      });
      await order.save();
    }

    res.json({ ...inv, _fileReplaced: fileReplaced });
  } catch (e) {
    console.error("Update invoice error:", e);
    res.status(500).json({ error: e.message });
  }
});

// ── DELETE /api/invoices/:id — remove invoice ────────────────────────────────
router.delete("/:id", async (req, res) => {
  try {
    const inv = await Invoice.findByIdAndDelete(req.params.id).lean();
    if (!inv) return res.status(404).json({ error: "Invoice not found" });

    // Log to order timeline
    if (inv.orderId) {
      await Order.findByIdAndUpdate(inv.orderId, {
        $push: {
          timeline: {
            action:    "Invoice Deleted",
            details:   `Invoice ${inv.invoiceNumber} deleted`,
            createdAt: new Date(),
          },
        },
      });
    }

    res.json({ success: true });
  } catch (e) {
    console.error("Delete invoice error:", e);
    res.status(500).json({ error: e.message });
  }
});

// ── PATCH /api/invoices/:id/status — mark sent / paid / draft ─────────────────
router.patch("/:id/status", async (req, res) => {
  try {
    const { status } = req.body;
    if (!["draft", "sent", "paid"].includes(status)) {
      return res.status(400).json({ error: "Invalid status" });
    }

    const updates = { status };
    if (status === "sent") updates.sentAt = new Date();
    if (status === "paid") updates.paidAt = new Date();

    const inv = await Invoice.findByIdAndUpdate(req.params.id, updates, { new: true }).lean();
    if (!inv) return res.status(404).json({ error: "Invoice not found" });

    // Log to order timeline
    if (inv.orderId) {
      const verb =
        status === "sent" ? "sent to customer" :
        status === "paid" ? "marked as Paid"   :
        "reverted to Draft";
      const orderUpdate = {
        $push: {
          timeline: {
            action:    status === "sent" ? "Invoice Sent" : status === "paid" ? "Invoice Paid" : "Invoice Updated",
            details:   `Invoice ${inv.invoiceNumber} — ${verb}`,
            createdAt: new Date(),
          },
        },
      };
      if (status === "paid") orderUpdate.$set = { status: "Paid" };
      await Order.findByIdAndUpdate(inv.orderId, orderUpdate);
      if (status === "paid") {
        // The car's ACL / loader bills go on the Vendors to Pay list
        require("../utils/vendorsToPay").queueVendorBills({ orderId: inv.orderId, orderRef: inv.orderRef })
          .catch((e) => console.warn("[vendors to pay]", e.message));
        // A release held for payment goes out now, then the order completes
        const { releaseOnPayment } = require("../utils/releaseWatch");
        releaseOnPayment(inv.orderId).catch((e) => console.warn("[releases] on payment:", e.message));
      }
    }

    res.json(inv);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ── Helper: recalculate invoice status from payments ─────────────────────────
function recalcStatus(inv) {
  const paid = (inv.payments || []).reduce((s, p) => s + (p.amount || 0), 0);
  if (paid >= (inv.total || 0) && inv.total > 0) return "paid";
  if (inv.sentAt) return "sent";
  return "draft";
}

// ── Helper: sync order status when invoice paid/unpaid ───────────────────────
async function syncOrderStatus(inv) {
  if (!inv.orderId) return;
  if (inv.status === "paid") {
    // The car's ACL / loader bills go on the Vendors to Pay list
    await require("../utils/vendorsToPay").queueVendorBills({ orderId: inv.orderId, orderRef: inv.orderRef })
      .catch((e) => console.warn("[vendors to pay]", e.message));
    // Completed only once the shipping line's release has also gone to the customer
    // (utils/releaseWatch.js); until then the order waits at Paid.
    const order = await Order.findById(inv.orderId).select("status release").lean();
    if (!order || order.status === "Completed") return;
    const released = !!order.release?.forwardedAt;
    await Order.findByIdAndUpdate(inv.orderId, {
      $set: { status: released ? "Completed" : "Paid" },
      $push: { timeline: { action: "Invoice Paid", details: `Invoice ${inv.invoiceNumber} fully paid — order marked ${released ? "Completed (release already sent)" : "Paid, waiting on the release"}`, createdAt: new Date() } },
    });
    // A release held for payment goes out now, then the order completes
    if (!released && order.release?.heldGmailId) {
      const { releaseOnPayment } = require("../utils/releaseWatch");
      releaseOnPayment(inv.orderId).catch((e) => console.warn("[releases] on payment:", e.message));
    }
  }
}

// ── POST /api/invoices/:id/payments — add a payment ──────────────────────────
router.post("/:id/payments", express.json(), async (req, res) => {
  try {
    const inv = await Invoice.findById(req.params.id);
    if (!inv) return res.status(404).json({ error: "Invoice not found" });
    const { amount, method, date, notes, applyCredit } = req.body;
    if (!amount || isNaN(Number(amount))) return res.status(400).json({ error: "amount required" });

    const payAmt = Number(amount);
    const prevPaid = (inv.payments || []).reduce((s, p) => s + p.amount, 0);
    const remaining = Math.max(0, (inv.total || 0) - prevPaid);

    inv.payments.push({ amount: payAmt, method: method || "", date: date ? new Date(date) : new Date(), notes: notes || "" });
    inv.status = recalcStatus(inv);
    if (inv.status === "paid" && !inv.paidAt) inv.paidAt = new Date();
    if (inv.status !== "paid") inv.paidAt = null;
    await inv.save();
    await syncOrderStatus(inv);

    // Handle overpayment → add excess to customer credit
    const excess = payAmt - remaining;
    let creditBalance = null;
    if (excess > 0.005 && inv.customerName) {
      const cc = await CustomerCredit.findOneAndUpdate(
        { customerName: inv.customerName },
        {
          $inc: { balance: excess },
          $push: { transactions: { amount: excess, date: date ? new Date(date) : new Date(), notes: `Overpayment on ${inv.invoiceNumber}`, invoiceId: inv._id, invoiceNumber: inv.invoiceNumber } },
        },
        { upsert: true, new: true }
      );
      creditBalance = cc.balance;
    }

    // Handle applying existing credit toward this invoice
    if (applyCredit && applyCredit > 0 && inv.customerName) {
      const cc = await CustomerCredit.findOneAndUpdate(
        { customerName: inv.customerName },
        {
          $inc: { balance: -Number(applyCredit) },
          $push: { transactions: { amount: -Number(applyCredit), date: date ? new Date(date) : new Date(), notes: `Applied to ${inv.invoiceNumber}`, invoiceId: inv._id, invoiceNumber: inv.invoiceNumber } },
        },
        { new: true }
      );
      creditBalance = cc ? cc.balance : null;
    }

    res.json({ invoice: inv, creditBalance, overpayment: excess > 0.005 ? excess : 0 });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── GET /api/invoices/credits/:customerName — get customer credit balance ────
router.get("/credits/:customerName", async (req, res) => {
  try {
    const cc = await CustomerCredit.findOne({ customerName: req.params.customerName });
    res.json({ balance: cc ? cc.balance : 0, transactions: cc ? cc.transactions : [] });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── PUT /api/invoices/:id/payments/:pid — edit a payment ─────────────────────
router.put("/:id/payments/:pid", express.json(), async (req, res) => {
  try {
    const inv = await Invoice.findById(req.params.id);
    if (!inv) return res.status(404).json({ error: "Invoice not found" });
    const payment = inv.payments.id(req.params.pid);
    if (!payment) return res.status(404).json({ error: "Payment not found" });
    const { amount, method, date, notes } = req.body;
    if (amount != null) payment.amount = Number(amount);
    if (method != null) payment.method = method;
    if (date   != null) payment.date   = new Date(date);
    if (notes  != null) payment.notes  = notes;
    inv.status = recalcStatus(inv);
    if (inv.status === "paid" && !inv.paidAt) inv.paidAt = new Date();
    if (inv.status !== "paid") inv.paidAt = null;
    await inv.save();
    await syncOrderStatus(inv);
    res.json(inv);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── DELETE /api/invoices/:id/payments/:pid — delete a payment ────────────────
router.delete("/:id/payments/:pid", async (req, res) => {
  try {
    const inv = await Invoice.findById(req.params.id);
    if (!inv) return res.status(404).json({ error: "Invoice not found" });
    inv.payments.pull({ _id: req.params.pid });
    inv.status = recalcStatus(inv);
    if (inv.status === "paid" && !inv.paidAt) inv.paidAt = new Date();
    if (inv.status !== "paid") inv.paidAt = null;
    await inv.save();
    res.json(inv);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Shared: generate invoice PDF → Buffer ─────────────────────────────────────
// opts.showBalance (overdue reminders): after part payments, show what's still owed
async function generateInvoicePdf(inv, order, opts = {}) {
    const bookingNumber = order?.bookingNumber || "";

    // ── Sanitize text — replace unicode arrows/dashes PDFKit can't render ──
    const txt = (s) => (s || "")
      .replace(/→/g, ">")   // →
      .replace(/—/g, "-")   // —
      .replace(/–/g, "-")   // –
      .replace(/’/g, "'");  // '

    const doc    = new PDFDocument({ margin: 0, size: "LETTER", autoFirstPage: true });
    const chunks = [];
    doc.on("data", (c) => chunks.push(c));
    const pdfReady = new Promise((resolve, reject) => {
      doc.on("end",   () => resolve(Buffer.concat(chunks)));
      doc.on("error", reject);
    });

    const PW    = 612;
    const PH    = 792;
    const ML    = 50;  // margin left
    const MR    = 50;  // margin right
    const W     = PW - ML - MR;   // 512 usable
    const navy  = "#1a3567";
    const steel = "#2d5fa6";
    const dark  = "#1a1a2e";
    const muted = "#6b7280";
    const light = "#f1f5f9";
    const white = "#ffffff";

    const fmtDate = (d) => d ? new Date(d).toLocaleDateString("en-US",
      { month: "short", day: "numeric", year: "numeric" }) : "—";

    // ── HEADER BAR ────────────────────────────────────────────────────────────
    const HDR_H = 108;
    const hdrBg     = "#f1f5f9";   // light gray
    const hdrAccent = navy;         // navy left bar
    const hdrTitle  = navy;         // navy text for INVOICE
    const hdrText   = "#1a1a2e";   // dark for company name
    const hdrMuted  = "#4b5563";   // gray for address lines

    // Light gray background + bottom border
    doc.rect(0, 0, PW, HDR_H).fill(hdrBg);
    doc.rect(0, HDR_H - 1, PW, 1).fill("#c7d2e0");

    // Logo — left, vertically centered
    const logoPath = path.join(__dirname, "..", "logo.png");
    try {
      doc.image(logoPath, ML, 14, { height: 80 });
    } catch (_) { /* logo missing — skip */ }

    // Company name + address block — sits to the right of logo
    const TX = ML + 90;   // text X start
    doc.fill(hdrText).font("Helvetica-Bold").fontSize(13)
       .text("Dor L'Dor Global LLC", TX, 20, { lineBreak: false });
    doc.fill(hdrMuted).font("Helvetica").fontSize(8)
       .text("23 GALAHAD DR  |  Manalapan, New Jersey 07726  |  United States", TX, 37, { lineBreak: false });
    doc.fill(hdrMuted).font("Helvetica").fontSize(8)
       .text("Tel: 9172003998", TX, 49, { lineBreak: false });

    // "INVOICE" — right side, vertically centered
    doc.fill(hdrTitle).font("Helvetica-Bold").fontSize(32)
       .text("INVOICE", 0, 38, { align: "right", width: PW - MR - 2, lineBreak: false });

    // ── INVOICE META BOX (right column) ──────────────────────────────────────
    const META_X = 390;
    const META_Y = HDR_H + 14;
    const META_W = 172;

    doc.rect(META_X, META_Y, META_W, 80).fill(light)
       .rect(META_X, META_Y, META_W, 80).lineWidth(0.5).strokeColor("#d1d5db").stroke();

    // Invoice #
    doc.fill(muted).font("Helvetica-Bold").fontSize(7.5)
       .text("INVOICE #", META_X + 10, META_Y + 10, { lineBreak: false });
    doc.fill(steel).font("Helvetica-Bold").fontSize(11)
       .text(inv.invoiceNumber, META_X + 10, META_Y + 22, { lineBreak: false });

    // Date
    doc.fill(muted).font("Helvetica").fontSize(8)
       .text("Date:", META_X + 10, META_Y + 42, { lineBreak: false });
    doc.fill(dark).font("Helvetica-Bold").fontSize(8)
       .text(fmtDate(inv.createdAt), META_X + 42, META_Y + 42, { lineBreak: false });

    // Due
    doc.fill(muted).font("Helvetica").fontSize(8)
       .text("Due:", META_X + 10, META_Y + 58, { lineBreak: false });
    if (inv.dueDate) {
      doc.fill("#dc2626").font("Helvetica-Bold").fontSize(8)
         .text(fmtDate(inv.dueDate), META_X + 42, META_Y + 58, { lineBreak: false });
    } else {
      doc.fill(muted).font("Helvetica").fontSize(8)
         .text("On receipt", META_X + 42, META_Y + 58, { lineBreak: false });
    }

    // ── BILL TO (left column) ────────────────────────────────────────────────
    let y = META_Y;
    doc.fill(muted).font("Helvetica-Bold").fontSize(7.5)
       .text("BILL TO", ML, y, { lineBreak: false });
    y += 14;
    doc.fill(dark).font("Helvetica-Bold").fontSize(13)
       .text(txt(inv.customerName || "—"), ML, y, { lineBreak: false });
    y += 18;
    if (inv.customerPhone) {
      doc.fill(dark).font("Helvetica").fontSize(9)
         .text(inv.customerPhone, ML, y, { lineBreak: false });
      y += 13;
    }
    if (inv.customerEmail) {
      doc.fill(muted).font("Helvetica").fontSize(9)
         .text(inv.customerEmail, ML, y, { lineBreak: false, width: META_X - ML - 20, ellipsis: true });
      y += 13;
    }

    // ── ORDER DETAILS BAR ────────────────────────────────────────────────────
    y = META_Y + 108;  // below meta box (4 detail rows)
    doc.rect(ML, y, W, 1).fill("#d1d5db");
    y += 8;

    doc.fill(muted).font("Helvetica-Bold").fontSize(7.5)
       .text("ORDER DETAILS", ML, y, { lineBreak: false });
    y += 13;

    // Two-column order info — paired rows so both columns stay in sync
    const col1x = ML;
    const col2x = ML + W / 2 + 10;

    // Resolve shipping line — ContainerLoad vessel takes priority, then booking prefix, then stored value
    let invShippingLine = "";
    if (order?._id) {
      try {
        const ContainerLoad = require("../models/ContainerLoad");
        const cl = await ContainerLoad.findOne({ orderIds: order._id }).select("vessel").lean();
        if (cl?.vessel) invShippingLine = cl.vessel;
      } catch (_) {}
    }
    if (!invShippingLine) {
      const bn = bookingNumber.toUpperCase();
      invShippingLine = bn.startsWith("SLSE") || bn.startsWith("SLS")
        ? "SALLAUM LINES"
        : bn.startsWith("ACL") || bn.startsWith("GLL")
        ? "ACL / Grimaldi"
        : inv.shippingLine || "";
    }

    // Always prefer live order data so invoice reflects latest voyage/schedule
    const voyage      = order?.voyage      || inv.voyage      || "";
    const arrivalDate = order?.arrivalDate || inv.arrivalDate || (await arrivalFor(order)) || "";

    // Each entry: [leftLabel, leftValue, rightLabel, rightValue]
    const shippingLineValue = [
      invShippingLine || "—",
      voyage ? `Voyage: ${voyage}` : "",
    ].filter(Boolean).join("  |  ");

    const isInland = (inv.requestType || order?.requestType || "").toLowerCase().includes("inland");

    const detailPairs = isInland ? [
      ["Ref:",      inv.orderRef    || "—",  "Vehicle:", txt(inv.vehicle || "—")],
      ["Pickup:",   txt(inv.pickupLocation   || order?.pickupLocation   || "—"), "", ""],
      ["Delivery:", txt(inv.deliveryLocation || order?.deliveryLocation || "—"), "", ""],
      ["VIN:",      inv.vin         || "—",  "",         ""],
    ] : [
      ["Ref:",     inv.orderRef    || "—",  "Route:",         (inv.pol && inv.pod) ? `${inv.pol} > ${inv.pod}` : "—"],
      ["Vehicle:", txt(inv.vehicle || "—"), "Shipping Line:", shippingLineValue],
      ["Booking #:", bookingNumber || "—",  "ETA:",           arrivalDate || ""],
      ["VIN:",     inv.vin         || "—",  "",               ""],
    ];

    // Fixed label column widths (px at 8.5pt Helvetica)
    // LBL1: widest left label is "Booking #:" ~60px → 68 gives a small gap
    // LBL2: widest right label is "Shipping Line:" ~82px → 90 gives a small gap
    const LBL1_W = isInland ? 58 : 68;
    const LBL2_W = 90;
    const COL_W  = Math.floor(W / 2) - 10;

    detailPairs.forEach(([l1, v1, l2, v2]) => {
      const rowY = y;

      // Left label — absolute position, no continued
      doc.fill(muted).font("Helvetica").fontSize(8.5)
         .text(l1, col1x, rowY, { lineBreak: false });
      // Left value — offset right of label
      doc.fill(dark).font("Helvetica-Bold").fontSize(8.5)
         .text(txt(v1) || "-", col1x + LBL1_W, rowY,
               { width: COL_W - LBL1_W, lineBreak: false });

      // Right label + value — only render if value is present
      if (v2) {
        doc.fill(muted).font("Helvetica").fontSize(8.5)
           .text(l2, col2x, rowY, { lineBreak: false });
        doc.fill(dark).font("Helvetica-Bold").fontSize(8.5)
           .text(txt(v2), col2x + LBL2_W, rowY,
                 { width: PW - MR - col2x - LBL2_W, lineBreak: false });
      }

      y += 14;
    });

    y += 10;

    // ── ITEMS TABLE ───────────────────────────────────────────────────────────
    doc.rect(ML, y, W, 1).fill("#d1d5db");
    y += 8;

    // Table header
    const TBL_HDR_H = 24;
    doc.rect(ML, y, W, TBL_HDR_H).fill(navy);
    doc.fill(white).font("Helvetica-Bold").fontSize(9)
       .text("DESCRIPTION", ML + 10, y + 8, { lineBreak: false });
    doc.fill(white).font("Helvetica-Bold").fontSize(9)
       .text("AMOUNT", ML, y + 8, { align: "right", width: W - 10, lineBreak: false });
    y += TBL_HDR_H;

    // Item rows. Ghana orders (Ghana office or a Ghana port): additional fees are
    // charged 100% and are not part of the freight split, so they get their own section.
    const ghanaInv  = isGhanaOrder({ customerName: inv.customerName, source: order?.source, pod: inv.pod || order?.pod });
    const allItems  = inv.items || [];
    const mainItems = ghanaInv ? allItems.filter(it => !isNoSplitItem(it.description)) : allItems;
    const feeItems  = ghanaInv ? allItems.filter(it =>  isNoSplitItem(it.description)) : [];
    const drawItem = (item, i) => {
      const descText = txt(item.description || "—");
      const textH    = doc.heightOfString(descText, { width: W - 110, font: "Helvetica", fontSize: 9 });
      const rowH     = Math.max(24, textH + 12);

      if (i % 2 === 0) doc.rect(ML, y, W, rowH).fill("#f8fafc");
      else              doc.rect(ML, y, W, rowH).fill(white);

      // Subtle row border
      doc.rect(ML, y, W, rowH).lineWidth(0.3).strokeColor("#e2e8f0").stroke();

      doc.fill(dark).font("Helvetica").fontSize(9)
         .text(descText, ML + 10, y + 8, { width: W - 110, lineBreak: false });
      doc.fill(dark).font("Helvetica-Bold").fontSize(9)
         .text(fmt(Number(item.amount || 0)), ML, y + 8,
               { align: "right", width: W - 10, lineBreak: false });
      y += rowH;
    };
    mainItems.forEach(drawItem);
    if (feeItems.length) {
      const SUB_H = 20;
      doc.rect(ML, y, W, SUB_H).fill("#e2e8f0");
      doc.fill(navy).font("Helvetica-Bold").fontSize(8.5)
         .text("ADDITIONAL CHARGES - NOT INCLUDED IN FREIGHT", ML + 10, y + 6, { lineBreak: false });
      y += SUB_H;
      feeItems.forEach(drawItem);
    }

    // ── SUBTOTAL / TOTAL ─────────────────────────────────────────────────────
    y += 4;
    doc.moveTo(ML, y).lineTo(ML + W, y).lineWidth(0.5).strokeColor("#d1d5db").stroke();
    y += 10;

    // Total due box — right-aligned
    const TOT_W = 220;
    const TOT_H = 36;
    const TOT_X = ML + W - TOT_W;
    const paid = opts.showBalance
      ? (inv.payments || []).reduce((s, p) => s + Number(p.amount || 0), 0) : 0;
    if (paid > 0) {
      for (const [label, value] of [["Invoice total", fmt(inv.total)], ["Payments received", `-${fmt(paid)}`]]) {
        doc.fill(muted).font("Helvetica").fontSize(9)
           .text(label, TOT_X + 14, y, { lineBreak: false });
        doc.fill(dark).font("Helvetica-Bold").fontSize(9)
           .text(value, TOT_X, y, { align: "right", width: TOT_W - 14, lineBreak: false });
        y += 15;
      }
      y += 3;
    }
    doc.rect(TOT_X, y, TOT_W, TOT_H).fill(navy);
    doc.fill("rgba(255,255,255,0.6)").font("Helvetica-Bold").fontSize(8)
       .text(paid > 0 ? "BALANCE DUE" : "TOTAL DUE", TOT_X + 14, y + 8, { lineBreak: false });
    doc.fill(white).font("Helvetica-Bold").fontSize(18)
       .text(fmt(paid > 0 ? Math.max(0, inv.total - paid) : inv.total), TOT_X, y + 7,
             { align: "right", width: TOT_W - 14, lineBreak: false });
    y += TOT_H + 16;

    // ── NOTES ─────────────────────────────────────────────────────────────────
    if (inv.notes) {
      doc.rect(ML, y, W, 1).fill("#e2e8f0");
      y += 8;
      doc.fill(muted).font("Helvetica-Bold").fontSize(7.5)
         .text("NOTES", ML, y, { lineBreak: false });
      y += 12;
      doc.fill(dark).font("Helvetica").fontSize(9)
         .text(txt(inv.notes), ML, y, { width: W });
      y += doc.heightOfString(txt(inv.notes), { width: W }) + 10;
    }

    // ── FOOTER — always on same page, after content ───────────────────────────
    // Use the greater of: where content ended + 20px gap, or bottom margin area.
    // If content ran long enough that even the footer itself wouldn't fit here,
    // start one clean new page for it instead of letting PDFKit's own
    // auto-pagination silently split the two footer lines across near-empty
    // trailing pages (was producing a 3-page PDF with 2 almost-blank pages).
    let footerY = Math.max(y + 20, PH - 52);
    if (footerY + 22 + 10 > PH) { doc.addPage(); footerY = PH - 52; }
    doc.rect(ML, footerY, W, 0.5).fill("#d1d5db");
    doc.fill(muted).font("Helvetica").fontSize(8)
       .text("Thank you for your business! — Dor L'Dor Global", ML, footerY + 8,
             { align: "center", width: W, lineBreak: false });
    doc.fill(muted).font("Helvetica").fontSize(7)
       .text("Payment due on receipt unless a due date is stated above.", ML, footerY + 22,
             { align: "center", width: W, lineBreak: false });

    doc.end();
    return pdfReady;
}

// ── Shared: generate COMBINED invoice PDF (multi-vehicle, one document) ───────
async function generateCombinedInvoicePdf(invoices, orders, load, opts = {}) {
  const orderMap = {};
  for (const o of orders) orderMap[String(o._id)] = o;

  const txt = (s) => (s || "").replace(/→/g,">").replace(/—/g,"-").replace(/–/g,"-").replace(/'/g,"'");
  const doc    = new PDFDocument({ margin: 0, size: "LETTER", autoFirstPage: true });
  const chunks = [];
  doc.on("data", c => chunks.push(c));
  const pdfReady = new Promise((resolve, reject) => {
    doc.on("end",   () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });

  const PW = 612, PH = 792, ML = 50, MR = 50, W = PW - ML - MR;
  const navy = "#1a3567", steel = "#2d5fa6", dark = "#1a1a2e", muted = "#6b7280", light = "#f1f5f9", white = "#ffffff";
  const fmtDate = (d) => d ? new Date(d).toLocaleDateString("en-US", { month:"short", day:"numeric", year:"numeric" }) : "—";
  const logoPath = path.join(__dirname, "..", "logo.png");

  // Use first invoice for customer/header info
  const first = invoices[0];
  const extraLines    = (opts.extraLines    || []).filter(l => l.label && l.amount);
  const discountLines = (opts.discountLines || []).filter(l => l.label && l.amount);
  const grandTotal = invoices.reduce((s, inv) => s + Number(inv.total || 0), 0)
                   + extraLines.reduce((s, l) => s + Number(l.amount || 0), 0)
                   - discountLines.reduce((s, l) => s + Number(l.amount || 0), 0);
  const combinedNumber = load?.name ? `LOAD-${load.name}` : `CMB-${invoices.map(i => i.invoiceNumber).join("+")}`;

  // ── HEADER ──────────────────────────────────────────────────────────────────
  const HDR_H = 108;
  doc.rect(0, 0, PW, HDR_H).fill(light);
  doc.rect(0, HDR_H - 1, PW, 1).fill("#c7d2e0");
  try { doc.image(logoPath, ML, 14, { height: 80 }); } catch (_) {}
  const TX = ML + 90;
  doc.fill(dark).font("Helvetica-Bold").fontSize(13).text("Dor L'Dor Global LLC", TX, 20, { lineBreak: false });
  doc.fill(muted).font("Helvetica").fontSize(8).text("23 GALAHAD DR  |  Manalapan, New Jersey 07726  |  United States", TX, 37, { lineBreak: false });
  doc.fill(muted).font("Helvetica").fontSize(8).text("Tel: 9172003998", TX, 49, { lineBreak: false });
  doc.fill(navy).font("Helvetica-Bold").fontSize(32).text("INVOICE", 0, 38, { align:"right", width: PW - MR - 2, lineBreak: false });

  // ── META BOX ────────────────────────────────────────────────────────────────
  const META_X = 390, META_Y = HDR_H + 14, META_W = 172;
  doc.rect(META_X, META_Y, META_W, 80).fill(light).rect(META_X, META_Y, META_W, 80).lineWidth(0.5).strokeColor("#d1d5db").stroke();
  doc.fill(muted).font("Helvetica-Bold").fontSize(7.5).text("INVOICE #", META_X + 10, META_Y + 10, { lineBreak: false });
  doc.fill(steel).font("Helvetica-Bold").fontSize(9).text(combinedNumber, META_X + 10, META_Y + 22, { width: META_W - 20, lineBreak: false });
  doc.fill(muted).font("Helvetica").fontSize(8).text("Date:", META_X + 10, META_Y + 50, { lineBreak: false });
  doc.fill(dark).font("Helvetica-Bold").fontSize(8).text(fmtDate(new Date()), META_X + 42, META_Y + 50, { lineBreak: false });
  // Due = the load's arrival date (else the first order's / invoice's)
  const loadArrival = load?.arrivalDate || orders.find(o => o.arrivalDate)?.arrivalDate
                   || invoices.find(i => i.dueDate)?.dueDate || "";
  const dueD = loadArrival ? new Date(loadArrival) : null;
  doc.fill(muted).font("Helvetica").fontSize(8).text("Due:", META_X + 10, META_Y + 62, { lineBreak: false });
  if (dueD && !isNaN(dueD)) doc.fill("#dc2626").font("Helvetica-Bold").fontSize(8).text(fmtDate(dueD), META_X + 42, META_Y + 62, { lineBreak: false });
  else doc.fill(muted).font("Helvetica").fontSize(8).text("On receipt", META_X + 42, META_Y + 62, { lineBreak: false });

  // ── BILL TO ──────────────────────────────────────────────────────────────────
  let y = META_Y;
  doc.fill(muted).font("Helvetica-Bold").fontSize(7.5).text("BILL TO", ML, y, { lineBreak: false });
  y += 14;
  doc.fill(dark).font("Helvetica-Bold").fontSize(13).text(txt(first.customerName || "—"), ML, y, { lineBreak: false });
  y += 18;
  if (first.customerPhone) { doc.fill(dark).font("Helvetica").fontSize(9).text(first.customerPhone, ML, y, { lineBreak: false }); y += 13; }
  if (first.customerEmail) { doc.fill(muted).font("Helvetica").fontSize(9).text(first.customerEmail, ML, y, { lineBreak: false, width: META_X - ML - 20, ellipsis: true }); y += 13; }

  // ── LOAD DETAILS BAR ─────────────────────────────────────────────────────────
  y = META_Y + 108;
  doc.rect(ML, y, W, 1).fill("#d1d5db"); y += 8;
  doc.fill(muted).font("Helvetica-Bold").fontSize(7.5).text("SHIPMENT DETAILS", ML, y, { lineBreak: false }); y += 13;
  const col2x = ML + W / 2 + 10, LBL1_W = 68, LBL2_W = 90, COL_W = Math.floor(W / 2) - 10;
  const vessel = load?.vessel || first.shippingLine || "";
  const booking = load?.bookingNumber || first.bookingNumber || "";
  const pol = load?.pol || first.pol || "";
  const pod = load?.pod || first.pod || "";
  const details = [
    ["Route:", pol && pod ? `${pol} > ${pod}` : "—", "Vessel:", vessel || "—"],
    ["Booking #:", booking || "—", "Load:", load?.name || "—"],
    ["ETA:", dueD && !isNaN(dueD) ? fmtDate(dueD) : "—", "", ""],
  ];
  details.forEach(([l1,v1,l2,v2]) => {
    doc.fill(muted).font("Helvetica").fontSize(8.5).text(l1, ML, y, { lineBreak:false });
    doc.fill(dark).font("Helvetica-Bold").fontSize(8.5).text(txt(v1), ML + LBL1_W, y, { width: COL_W - LBL1_W, lineBreak:false });
    if (v2) {
      doc.fill(muted).font("Helvetica").fontSize(8.5).text(l2, col2x, y, { lineBreak:false });
      doc.fill(dark).font("Helvetica-Bold").fontSize(8.5).text(txt(v2), col2x + LBL2_W, y, { width: PW - MR - col2x - LBL2_W, lineBreak:false });
    }
    y += 14;
  });
  y += 10;

  // ── ITEMS TABLE ───────────────────────────────────────────────────────────────
  doc.rect(ML, y, W, 1).fill("#d1d5db"); y += 8;
  const TBL_HDR_H = 24;
  doc.rect(ML, y, W, TBL_HDR_H).fill(navy);
  doc.fill(white).font("Helvetica-Bold").fontSize(9).text("VEHICLE / DESCRIPTION", ML + 10, y + 8, { lineBreak:false });
  doc.fill(white).font("Helvetica-Bold").fontSize(9).text("REF #", ML + 310, y + 8, { lineBreak:false });
  doc.fill(white).font("Helvetica-Bold").fontSize(9).text("AMOUNT", ML, y + 8, { align:"right", width: W - 10, lineBreak:false });
  y += TBL_HDR_H;

  const ITEM_X = ML + 20; // indent for charge line items
  const REF_X  = ML + 310;
  const AMT_W  = W - 10;

  // Page breaks: anything that won't fit above the bottom margin starts a new
  // page (with the column header repeated for car rows). Without this, PDFKit
  // pushed each overflowing line onto its own page and drew the total off-page.
  const BOTTOM = PH - 56;
  const fit = (h, withHeader) => {
    if (y + h <= BOTTOM) return;
    doc.addPage();
    y = 40;
    if (withHeader) {
      doc.rect(ML, y, W, TBL_HDR_H).fill(navy);
      doc.fill(white).font("Helvetica-Bold").fontSize(9).text("VEHICLE / DESCRIPTION (cont.)", ML + 10, y + 8, { lineBreak:false });
      doc.fill(white).font("Helvetica-Bold").fontSize(9).text("REF #", ML + 310, y + 8, { lineBreak:false });
      doc.fill(white).font("Helvetica-Bold").fontSize(9).text("AMOUNT", ML, y + 8, { align:"right", width: W - 10, lineBreak:false });
      y += TBL_HDR_H;
    }
  };

  invoices.forEach((inv, idx) => {
    const order   = orderMap[String(inv.orderId)] || null;
    const vehicle = txt(inv.vehicle || [order?.year, order?.make, order?.model].filter(Boolean).join(" ") || "—");
    const vin     = inv.vin || order?.vin || "";
    const items   = (inv.items || []).filter(i => i.description && Number(i.amount || 0) !== 0);

    // Row height: vehicle header (+VIN) + item lines (14px each) + subtotal + padding
    const rowH = (vin ? 33 : 22) + items.length * 14 + (items.length > 0 ? 22 : 6);
    fit(rowH, true);

    const bg = idx % 2 === 0 ? "#f8fafc" : white;
    doc.rect(ML, y, W, rowH).fill(bg);
    doc.rect(ML, y, W, rowH).lineWidth(0.3).strokeColor("#e2e8f0").stroke();

    // Vehicle header line
    doc.fill(dark).font("Helvetica-Bold").fontSize(9.5).text(vehicle, ML + 10, y + 7, { width: 290, lineBreak:false });
    doc.fill(steel).font("Helvetica").fontSize(9).text(inv.orderRef || "—", REF_X, y + 7, { lineBreak:false });
    if (vin) doc.fill(muted).font("Helvetica").fontSize(8).text(`VIN: ${vin}`, ML + 10, y + 19, { width: 290, lineBreak:false });

    // Charge line items
    let iy = y + (vin ? 33 : 22);
    if (items.length > 0) {
      items.forEach(item => {
        doc.fill(muted).font("Helvetica").fontSize(8.5).text(txt(item.description || ""), ITEM_X, iy, { width: 270, lineBreak:false });
        doc.fill(dark).font("Helvetica").fontSize(8.5).text(fmt(Number(item.amount || 0)), ML, iy, { align:"right", width: AMT_W, lineBreak:false });
        iy += 14;
      });
      // Subtotal line for this vehicle
      iy += 2;
      doc.moveTo(REF_X, iy).lineTo(ML + W, iy).lineWidth(0.3).strokeColor("#d1d5db").stroke();
      iy += 4;
      doc.fill(dark).font("Helvetica-Bold").fontSize(9).text("Subtotal", ITEM_X, iy, { lineBreak:false });
      doc.fill(dark).font("Helvetica-Bold").fontSize(9).text(fmt(Number(inv.total||0)), ML, iy, { align:"right", width: AMT_W, lineBreak:false });
    } else {
      // No items — just show total on header line
      doc.fill(dark).font("Helvetica-Bold").fontSize(9).text(fmt(Number(inv.total||0)), ML, y + 7, { align:"right", width: AMT_W, lineBreak:false });
    }

    y += rowH;
  });

  // ── EXTRA LINES (amendment fees, etc.) ───────────────────────────────────────
  if (extraLines.length) {
    extraLines.forEach((line, idx) => {
      const rowH = 24;
      fit(rowH);
      if (idx % 2 === 0) doc.rect(ML, y, W, rowH).fill("#fff8e7");
      else               doc.rect(ML, y, W, rowH).fill(white);
      doc.rect(ML, y, W, rowH).lineWidth(0.3).strokeColor("#e2e8f0").stroke();
      doc.fill(dark).font("Helvetica").fontSize(9).text(txt(line.label), ML + 10, y + 7, { width: 320, lineBreak:false });
      doc.fill(dark).font("Helvetica-Bold").fontSize(9).text(fmt(Number(line.amount || 0)), ML, y + 7, { align:"right", width: W - 10, lineBreak:false });
      y += rowH;
    });
  }

  // ── DISCOUNT LINES ──────────────────────────────────────────────────────────
  if (discountLines.length) {
    discountLines.forEach((line, idx) => {
      const rowH = 24;
      fit(rowH);
      doc.rect(ML, y, W, rowH).fill("#fff0f0");
      doc.rect(ML, y, W, rowH).lineWidth(0.3).strokeColor("#e2e8f0").stroke();
      doc.fill(dark).font("Helvetica").fontSize(9).text(txt(line.label) + " (Discount)", ML + 10, y + 7, { width: 320, lineBreak:false });
      doc.fill("#e53e3e").font("Helvetica-Bold").fontSize(9).text(`-${fmt(Number(line.amount || 0))}`, ML, y + 7, { align:"right", width: W - 10, lineBreak:false });
      y += rowH;
    });
  }

  // ── TOTAL ─────────────────────────────────────────────────────────────────────
  fit(6 + 10 + 36);
  y += 6;
  doc.moveTo(ML, y).lineTo(ML + W, y).lineWidth(0.5).strokeColor("#d1d5db").stroke(); y += 10;
  const TOT_W = 220, TOT_H = 36, TOT_X = ML + W - TOT_W;
  doc.rect(TOT_X, y, TOT_W, TOT_H).fill(navy);
  doc.fill("rgba(255,255,255,0.6)").font("Helvetica-Bold").fontSize(8).text("TOTAL DUE", TOT_X + 14, y + 8, { lineBreak:false });
  doc.fill(white).font("Helvetica-Bold").fontSize(18).text(fmt(grandTotal), TOT_X, y + 7, { align:"right", width: TOT_W - 14, lineBreak:false });
  y += TOT_H + 16;

  // ── FOOTER ────────────────────────────────────────────────────────────────────
  // Same guard as the single-invoice generator: don't let PDFKit's own
  // auto-pagination silently split these two lines across near-empty
  // trailing pages when the vehicle list ran long enough to fill the page —
  // just start one clean new page for the footer in that case.
  let footerY = Math.max(y + 20, PH - 52);
  if (footerY + 22 + 10 > PH) { doc.addPage(); footerY = PH - 52; }
  doc.rect(ML, footerY, W, 0.5).fill("#d1d5db");
  doc.fill(muted).font("Helvetica").fontSize(8).text("Thank you for your business! — Dor L'Dor Global", ML, footerY + 8, { align:"center", width:W, lineBreak:false });
  doc.fill(muted).font("Helvetica").fontSize(7).text("Payment due on receipt unless a due date is stated above.", ML, footerY + 22, { align:"center", width:W, lineBreak:false });

  doc.end();
  return pdfReady;
}

// ── GET /api/invoices/:id/pdf — stream PDF ────────────────────────────────────
router.get("/:id/pdf", async (req, res) => {
  try {
    const inv   = await Invoice.findById(req.params.id).lean();
    if (!inv) return res.status(404).json({ error: "Invoice not found" });
    const order = inv.orderId ? await Order.findById(inv.orderId).lean() : null;
    const buf   = await generateInvoicePdf(inv, order);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="Invoice-${inv.invoiceNumber}.pdf"`);
    res.send(buf);
  } catch (e) {
    console.error("Invoice PDF error:", e);
    res.status(500).json({ error: "PDF generation failed" });
  }
});

// ── POST /api/invoices/:id/send — email invoice + draft attachment ────────────
router.post("/:id/send", memUploadInv.array("extraFiles"), async (req, res) => {
  try {
    const { to, subject, body, extraDriveIds } = req.body;
    if (!to) return res.status(400).json({ error: "to is required" });

    const inv = await Invoice.findById(req.params.id).lean();
    if (!inv) return res.status(404).json({ error: "Invoice not found" });

    const order = inv.orderId ? await Order.findById(inv.orderId).lean() : null;

    // ── 1. Generate invoice PDF directly (no internal HTTP) ──────────────────
    const invoicePdfBuffer = await generateInvoicePdf(inv, order);

    // ── 2. Find the Draft file in order docs ──────────────────────────────────
    const attachments = [
      { filename: `Invoice-${inv.invoiceNumber}.pdf`, content: invoicePdfBuffer.toString("base64"), encoding: "base64" },
    ];

    if (order?.files?.length) {
      console.log("[Invoice Send] order files:", order.files.map(f => ({ label: f.label, driveFileId: f.driveFileId })));
      const draftFile = order.files.find(f => (f.label || "").toLowerCase() === "draft");
      console.log("[Invoice Send] draftFile:", draftFile ? draftFile.label : "NOT FOUND");
      if (draftFile?.driveFileId) {
        try {
          const fs = require("fs");
          const os = require("os");
          const tmpPath = path.join(os.tmpdir(), `draft-${Date.now()}.pdf`);
          await downloadDriveFile(draftFile.driveFileId, tmpPath);
          const draftBuffer = fs.readFileSync(tmpPath);
          fs.unlinkSync(tmpPath);
          attachments.push({
            filename: draftFile.originalName || "Draft.pdf",
            content: draftBuffer.toString("base64"),
            encoding: "base64",
          });
        } catch (draftErr) {
          console.warn("[Invoice Send] Could not attach draft:", draftErr.message);
        }
      }
    }

    // ── 3. Extra attachments — Drive files picked from order ─────────────────
    const extraIds = extraDriveIds ? JSON.parse(extraDriveIds) : [];

    // Cotonou units: their CTN goes with the invoice + draft (unless picked by hand below)
    attachments.push(...await require("../utils/ctnAttach").ctnAttachments(order, extraIds));
    for (const driveId of extraIds) {
      try {
        const os = require("os");
        const fs = require("fs");
        const tmpPath = path.join(os.tmpdir(), `inv-extra-${Date.now()}-${driveId}.pdf`);
        await downloadDriveFile(driveId, tmpPath);
        const buf = fs.readFileSync(tmpPath);
        fs.unlinkSync(tmpPath);
        const orderFile = (order?.files || []).find(f => f.driveFileId === driveId);
        attachments.push({ filename: orderFile?.originalName || orderFile?.filename || `${driveId}.pdf`, content: buf.toString("base64"), encoding: "base64" });
      } catch (e) { console.warn("[Invoice Send] extra drive attach failed:", e.message); }
    }

    // Extra attachments — uploaded from computer
    for (const f of (req.files || [])) {
      attachments.push({ filename: f.originalname, content: f.buffer.toString("base64"), encoding: "base64" });
    }

    // ── 4. Send via Gmail API (same path as DR send) ─────────────────────────
    const { getGmailAccessToken } = require("../utils/gmail");
    const accessToken = await getGmailAccessToken();
    const from = `Dor Ldor Global <${process.env.GMAIL_USER}>`;
    const boundary = "DDG_INV_" + Date.now();

    const mimeLines = [
      `From: ${from}`,
      `To: ${to}`,
      `Subject: =?UTF-8?B?${Buffer.from(subject || `Invoice ${inv.invoiceNumber}`).toString("base64")}?=`,
      `MIME-Version: 1.0`,
      `Content-Type: multipart/mixed; boundary="${boundary}"`,
      ``,
      `--${boundary}`,
      `Content-Type: text/plain; charset="UTF-8"`,
      ``,
      body || "",
    ];

    for (const att of attachments) {
      mimeLines.push(
        `--${boundary}`,
        `Content-Type: application/pdf; name="${att.filename}"`,
        `Content-Transfer-Encoding: base64`,
        `Content-Disposition: attachment; filename="${att.filename}"`,
        ``,
        b64lines(att.content),
      );
    }
    mimeLines.push(`--${boundary}--`);

    const raw = Buffer.from(mimeLines.join("\r\n")).toString("base64url");
    const gmailResp = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
      method: "POST",
      headers: { "Authorization": `Bearer ${accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ raw }),
    });
    const gmailResult = await gmailResp.json();
    if (!gmailResp.ok) throw new Error(gmailResult.error?.message || `Gmail API error ${gmailResp.status}`);

    // Mark invoice as sent
    await Invoice.findByIdAndUpdate(req.params.id, { status: "sent", sentAt: new Date() });

    res.json({ success: true, attachments: attachments.map(a => a.filename) });
  } catch (err) {
    console.error("Invoice send error:", err);
    res.status(500).json({ error: err.message });
  }
});


module.exports = router;
module.exports.generateInvoicePdf = generateInvoicePdf;
module.exports.generateCombinedInvoicePdf = generateCombinedInvoicePdf;module.exports.replaceInvoiceFileOnOrder = replaceInvoiceFileOnOrder;
module.exports.recalcStatus = recalcStatus;
module.exports.syncOrderStatus = syncOrderStatus;
