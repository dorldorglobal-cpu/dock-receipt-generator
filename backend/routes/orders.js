const express = require("express");
const Order = require("../models/Order");
const Expense = require("../models/Expense");
const Pricing = require("../models/Pricing");
const Counter = require("../models/Counter");
const multer = require("multer");
const { parseAES, parseDispatch, parseBuyerReceipt } = require("../utils/parseOrderDocs");
const AddressBook = require("../models/AddressBook");
const Invoice = require("../models/Invoice");
const { isGhanaCustomer } = require("../utils/ghana");
const path = require("path");
const PDFDocument = require("pdfkit");
const fs = require("fs");

const {
  drive,
  createDriveFolder,
  uploadFileToDrive,
  listFilesInFolder,
  listFoldersInFolder,
  downloadDriveFile,
  moveDriveFolder,
  deleteDriveFolder,
} = require("../googleDrive");

const router = express.Router();

// ── Auto-link unlinked expenses that contain this order's VIN ─────────────────
async function autoLinkExpenses(order) {
  if (!order?.vin) return;
  try {
    const result = await Expense.updateMany(
      {
        orderId:  null,
        orderRef: "",
        description: { $regex: order.vin, $options: "i" },
      },
      {
        $set: {
          orderId:  order._id,
          orderRef: order.refNumber || "",
        },
      }
    );
    if (result.modifiedCount > 0) {
      console.log(`Auto-linked ${result.modifiedCount} expense(s) to order ${order.refNumber} (VIN: ${order.vin})`);
    }
  } catch (e) {
    console.warn("autoLinkExpenses error:", e.message);
  }
}
const upload = multer({ dest: "temp/" });
const titleUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } });

// ── Local file storage helpers ────────────────────────────────────────────────
const UPLOADS_BASE = path.join(__dirname, "..", "uploads");

function orderUploadsDir(orderId) {
  const dir = path.join(UPLOADS_BASE, String(orderId));
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function getMimeType(filename) {
  const ext = path.extname(filename).toLowerCase();
  const map = {
    ".pdf":  "application/pdf",
    ".png":  "image/png",
    ".jpg":  "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif":  "image/gif",
    ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ".xls":  "application/vnd.ms-excel",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".doc":  "application/msword",
    ".txt":  "text/plain",
  };
  return map[ext] || "application/octet-stream";
}

function listLocalFiles(orderId) {
  const dir = path.join(UPLOADS_BASE, String(orderId));
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter(name => !name.startsWith("."))
    .map(name => {
      const stats = fs.statSync(path.join(dir, name));
      return {
        id:           name,
        name,
        webViewLink:  `http://localhost:4000/uploads/${orderId}/${encodeURIComponent(name)}`,
        mimeType:     getMimeType(name),
        modifiedTime: stats.mtime.toISOString(),
        createdTime:  stats.birthtime.toISOString(),
        isLocal:      true,
      };
    })
    .sort((a, b) => new Date(b.modifiedTime) - new Date(a.modifiedTime));
}

// ── RORO delivery logic (shared with claude.js) ──────────────────────────────
const DELIVERY_BY_REGION = [
  { states:["tx","texas","la","louisiana","ms","mississippi","al","alabama","ga","georgia","fl","florida","ar","arkansas","ok","oklahoma","tn","tennessee","sc","south carolina","nc","north carolina","mo","missouri"],
    delivery:{ deliveryName:"ACL Freeport", deliveryAddress:"1 Port Road", deliveryCity:"Freeport", deliveryState:"TX", deliveryZip:"77541" } },
  { states:["nj","new jersey","ny","new york","ct","connecticut","ma","massachusetts","ri","rhode island","pa","pennsylvania","de","delaware","nh","new hampshire","me","maine","vt","vermont"],
    delivery:{ deliveryName:"Sallaum Providence", deliveryAddress:"Davisville Marine Terminal", deliveryCity:"Providence", deliveryState:"RI", deliveryZip:"02905" } },
  { states:["md","maryland","va","virginia"],
    delivery:{ deliveryName:"ACL Baltimore", deliveryAddress:"2001 E McComas St", deliveryCity:"Baltimore", deliveryState:"MD", deliveryZip:"21230" } },
  { states:["ca","california","az","arizona","nv","nevada","nm","new mexico","ut","utah","co","colorado","or","oregon","wa","washington","id","idaho"],
    delivery:{ deliveryName:"Sallaum Providence", deliveryAddress:"Davisville Marine Terminal", deliveryCity:"Providence", deliveryState:"RI", deliveryZip:"02905" } },
];
const AFRICA_PODS = ["TEMA","LAGOS","COTONOU","LOME","DAKAR","ABIDJAN","DURBAN","DOUALA"];
function applyRoroDelivery(result) {
  if (result.deliveryName) return;
  const pod = (result.pod || "").toUpperCase();
  if (!AFRICA_PODS.includes(pod)) return;
  const state = (result.pickupState || "").toLowerCase();
  if (!state) return;
  for (const region of DELIVERY_BY_REGION) {
    if (region.states.some(s => state.includes(s))) { Object.assign(result, region.delivery); return; }
  }
}

const FOLDERS = {
  // ── Dor L'dor Global > Website ───────────────────────────────────────────
  OUTSTANDING:     "1H1z3qz7Q9evi0RI3Bp2LHcVbIi72oAuj", // New Orders
  DISPATCHED:      "16p_LdTlIAa_Je8VHwKsatVjJuI_mpQPy", // Dispatched
  WAITING_TO_SAIL: "1l2UlM3T8CMWzA0koiRWUuexxHI7U694X", // Waiting to Sail
  SAILED:          "1GBMhn6FMLSWUVGrt4GVDD8mEqHpEcuJd", // Sailed
  ARRIVED:         "1vKMq92Xg3Fgel7m2eNqLtLM-WdCb8RbD", // Arrived
  COMPLETED:       "19cOmHNa0s7BewQ7wqdXPtLcGwx1pjklC", // Completed

  ACL:     "12d_VzDnu63UjNIUoX01EwLCrbKwa_QtK", // Waiting to Sail > ACL
  SALLAUM: "1ieF0GqNCjWo-nuiVEY3Ot69_dP7gQm6i", // Waiting to Sail > SALLAUM
};

async function generateRefNumber() {
  const counter = await Counter.findByIdAndUpdate(
    "orderRef",
    { $inc: { seq: 1 } },
    { new: true, upsert: true }
  );
  return counter.seq.toString();
}

// ── GET /api/orders/by-vin/:vin — look up an order by VIN ────────────────────
router.get("/by-vin/:vin", async (req, res) => {
  try {
    const vin = (req.params.vin || "").trim().toUpperCase();
    if (!vin) return res.status(400).json({ error: "VIN required" });
    const order = await Order.findOne({ vin: { $regex: `^${vin}$`, $options: "i" } }).sort({ createdAt: -1 });
    if (!order) return res.json({ found: false });
    res.json({ found: true, orderId: order._id, refNumber: order.refNumber, status: order.status });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── GET /api/orders/next-ref — peek at next order number without reserving it ──
router.get("/next-ref", async (req, res) => {
  try {
    const counter = await Counter.findById("orderRef");
    const next = counter ? counter.seq + 1 : 13782;
    res.json({ nextRef: next.toString() });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

function folderForStatus(status) {
  if (status === "New Order")        return FOLDERS.OUTSTANDING;
  if (status === "Dispatched")       return FOLDERS.DISPATCHED;
  if (status === "Waiting to Sail")  return FOLDERS.WAITING_TO_SAIL;
  if (status === "Sailed")           return FOLDERS.SAILED;
  if (status === "Arrived")          return FOLDERS.ARRIVED;
  if (status === "Completed")        return FOLDERS.COMPLETED;
  if (status === "Paid")             return FOLDERS.COMPLETED;
  return FOLDERS.OUTSTANDING;
}

function parentForLine(line) {
  return line === "SALLAUM" ? FOLDERS.SALLAUM : FOLDERS.ACL;
}

function addTimeline(order, action, details) {
  order.timeline.push({
    action,
    details,
    createdAt: new Date(),
  });
}

// Strip undefined/null/"" values so spread never overrides existing fields with nothing
function cleanSpread(obj) {
  const result = {};
  for (const [k, v] of Object.entries(obj || {})) {
    if (v !== undefined && v !== null && v !== "") result[k] = v;
  }
  return result;
}

// PARSE BUYER RECEIPT
router.post("/parse-buyer-receipt", upload.single("file"), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: "No file uploaded" });

    // ── JS parser (Copart + IAA regex) ────────────────────────────────────
    let parsed = await parseBuyerReceipt(req.file.path);
    const fileBuffer = fs.readFileSync(req.file.path);
    fs.unlink(req.file.path, () => {});

    // ── Consignee address: LLM extraction (Copart + IAA) ─────────────────
    const pdfParse2 = require("pdf-parse");
    const rawText   = (await pdfParse2(fileBuffer)).text;

    if (/copart|iaa|insurance auto/i.test(rawText)) {
      try {
        const { extractBuyerReceiptConsignee } = require("../utils/llmExtract");
        const llm = await extractBuyerReceiptConsignee(rawText);
        if (llm.consigneeName)    parsed.consigneeName    = llm.consigneeName.toUpperCase();
        if (llm.consigneeAddress) parsed.consigneeAddress = llm.consigneeAddress.toUpperCase();
        if (llm.consigneeCity)    parsed.consigneeCity    = llm.consigneeCity.toUpperCase();
        if (llm.consigneeCountry) parsed.consigneeCountry = llm.consigneeCountry.toUpperCase();
        if (llm.customerPhone && !parsed.customerPhone)   parsed.customerPhone = llm.customerPhone;
        if (llm.customerEmail && !parsed.customerEmail)   parsed.customerEmail = llm.customerEmail;
      } catch (llmErr) {
        console.warn("[parse-buyer-receipt] LLM consignee extraction failed, skipping:", llmErr.message);
      }
    }

    // ── Customer lookup — exact match only ─────────────────────────────────
    let customerFound = null;
    if (parsed.customerName) {
      const esc  = s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const name = parsed.customerName.trim();
      const norm = s => s.replace(/[-_,.']/g, " ").replace(/\s+/g, " ").trim();
      customerFound = await AddressBook.findOne({
        companyName: { $regex: `^${esc(name)}$`, $options: "i" },
      });
      if (!customerFound) {
        customerFound = await AddressBook.findOne({
          companyName: { $regex: `^${esc(norm(name))}$`, $options: "i" },
        });
      }
    }

    const result = { ...parsed, customerFound: !!customerFound, customerRecord: customerFound || null };
    if (customerFound?.defaultPod) result.pod = result.pod || customerFound.defaultPod;
    applyRoroDelivery(result);
    res.json(result);
  } catch (err) {
    console.error("Parse buyer receipt error:", err);
    res.status(500).json({ error: "Failed to parse buyer receipt" });
  }
});

// ── POST /api/orders/:id/parse-title — OCR a vehicle title photo (or photos:
// front + back) via OpenAI vision, and suggest the AES USPPI per Eli's rule.
// Nothing is saved here — the frontend shows a review modal first. ───────────
router.post("/:id/parse-title", titleUpload.array("files", 6), async (req, res) => {
  try {
    const order = await Order.findById(req.params.id).select("pol vin customerName").lean();
    if (!order) return res.status(404).json({ error: "Order not found" });
    if (!req.files?.length) return res.status(400).json({ error: "No title image(s) uploaded" });

    const { extractTitleFields, pickUsppi } = require("../utils/titleOcr");
    const AesConfig = require("../models/AesConfig");

    const extracted = await extractTitleFields(
      req.files.map(f => ({ buffer: f.buffer, mimetype: f.mimetype, filename: f.originalname }))
    );

    const isFreeport = (order.pol || "").toUpperCase().includes("FREEPORT");
    const cfg = await AesConfig.getSingleton();
    const usppiSuggestion = pickUsppi(extracted, {
      isFreeport, ddgAgent: cfg.forwardingAgent, orderCustomerName: order.customerName || "",
    });

    const vinMismatch = !!(extracted.vin && order.vin && extracted.vin !== order.vin.toUpperCase());

    res.json({ ...extracted, usppiSuggestion, vinMismatch, orderVin: order.vin || "" });
  } catch (err) {
    console.error("Parse title error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// CREATE ORDER
router.post("/", async (req, res) => {
  try {
    // ── VIN duplicate check ──────────────────────────────────────────
    const vinInput = (req.body.vin || "").trim().toUpperCase();
    if (vinInput) {
      const existing = await Order.findOne({ vin: vinInput });
      if (existing) {
        return res.status(409).json({
          error: `An order already exists for VIN ${vinInput} (Ref #${existing.refNumber}). Duplicate orders are not allowed.`,
          existingRefNumber: existing.refNumber,
          existingId: existing._id,
        });
      }
    }

    // Use manually provided ref number, or generate the next sequential one
    let refNumber;
    if (req.body.refNumber && req.body.refNumber.trim()) {
      refNumber = req.body.refNumber.trim();
      const exists = await Order.findOne({ refNumber });
      if (exists) {
        return res.status(409).json({ error: `Order #${refNumber} already exists.` });
      }
      // Keep counter in sync if manual number is higher
      const num = parseInt(refNumber);
      if (!isNaN(num)) {
        const current = await Counter.findById("orderRef");
        if (!current || current.seq < num) {
          await Counter.findByIdAndUpdate("orderRef", { $set: { seq: num } }, { upsert: true });
        }
      }
    } else {
      refNumber = await generateRefNumber();
      let exists = await Order.findOne({ refNumber });
      while (exists) {
        refNumber = await generateRefNumber();
        exists = await Order.findOne({ refNumber });
      }
    }

    // ── Drive folder name: REF - YEAR MAKE LAST6VIN: CUSTOMER ───────
    const lastSix       = vinInput.slice(-6) || req.body.vin?.slice(-6) || "";
    const yearMakeModel = [req.body.year, req.body.make, req.body.model].filter(Boolean).join(" ");
    const folderName    = [
      `${refNumber} -`,
      yearMakeModel,
      lastSix,
      req.body.customerName ? `: ${req.body.customerName}` : "",
    ].filter(Boolean).join(" ").trim();

    let driveFolder = { id: null, webViewLink: null };
    try {
      driveFolder = await createDriveFolder(folderName, FOLDERS.OUTSTANDING);
    } catch (driveErr) {
      console.warn("Drive folder creation failed (non-fatal):", driveErr.message);
    }

    // Dor L'Dor Global Ghana as the customer ⇒ always the Ghana office
    const sourceOverride = isGhanaCustomer(req.body.customerName)
      ? { source: "GHANA OFFICE" } : {};

    const order = await Order.create({
      ...req.body,
      ...sourceOverride,
      vin: vinInput || req.body.vin,
      refNumber,
      driveFolderId:   driveFolder.id   || null,
      driveFolderLink: driveFolder.webViewLink || null,
      timeline: [
        {
          action: "Order Created",
          details: `Order #${refNumber} created. Drive folder: "${folderName}".`,
          createdAt: new Date(),
        },
      ],
    });

    // ── Auto-add or update customer in address book ──────────────────
    if (req.body.customerName) {
      const nameClean = req.body.customerName.trim();
      const needle = nameClean.toLowerCase().replace(/[^a-z0-9]/g, "");

      // Fuzzy match: load all customers and find best overlap
      const allCustomers = await AddressBook.find({ type: "customer" })
        .select("_id companyName phone email defaultPod").lean();

      let bestMatch = null, bestScore = 0;
      for (const c of allCustomers) {
        const hay = (c.companyName || "").toLowerCase().replace(/[^a-z0-9]/g, "");
        if (!hay || !needle) continue;
        // Score: longest common prefix length / max length
        let common = 0;
        const minLen = Math.min(needle.length, hay.length);
        for (let i = 0; i < minLen; i++) {
          if (needle[i] === hay[i]) common++; else break;
        }
        // Also check if one contains the other
        const overlap = hay.includes(needle) || needle.includes(hay) ? 0.95 : common / Math.max(needle.length, hay.length);
        if (overlap > bestScore) { bestScore = overlap; bestMatch = c; }
      }

      if (bestMatch && bestScore >= 0.75) {
        // Good match — update missing fields on existing record
        const updates = {};
        if (req.body.customerPhone && !bestMatch.phone) updates.phone = req.body.customerPhone;
        if (req.body.customerEmail && !bestMatch.email) updates.email = req.body.customerEmail;
        if (req.body.pod && !bestMatch.defaultPod)      updates.defaultPod = req.body.pod;
        if (Object.keys(updates).length > 0) {
          await AddressBook.findByIdAndUpdate(bestMatch._id, updates);
        }
      } else {
        // No close match — create new customer
        await AddressBook.create({
          companyName: nameClean,
          phone:      req.body.customerPhone || "",
          email:      req.body.customerEmail || "",
          defaultPod: req.body.pod           || "",
          type:       "customer",
        });
      }
    }

    // ── Auto-add title-check flag for sublot orders ───────────────────
    if (req.body.isSubLot) {
      const holdNote = req.body.subLotMainYard
        ? `Sublot — confirm title status (main yard: ${req.body.subLotMainYard})`
        : "Sublot — confirm title status";
      await Order.findByIdAndUpdate(order._id, {
        $push: { holds: { holdType: "Custom", note: holdNote } },
      });
    }

    autoLinkExpenses(order); // non-blocking
    res.status(201).json(order);
  } catch (err) {
    console.error("Create order error:", err);
    res.status(500).json({ error: "Failed to create order" });
  }
});

// GET ALL VOYAGE FOLDERS
// ── GET /api/orders/inventory — every car that hasn't sailed yet, with where it
// is (warehouse or port terminal), how far it's got, and its container load.
// The Inventory page groups these by location → customer.
router.get("/inventory", async (req, res) => {
  try {
    const ContainerLoad = require("../models/ContainerLoad");
    const DONE = ["Sailed", "Arrived", "Completed", "Canceled", "Cancelled", "Paid"];
    const [orders, loads] = await Promise.all([
      Order.find({ status: { $nin: DONE } })
        .select("refNumber customerName status deliveryLocation pol pod requestType shippingLine bookingNumber containerNumber year make model vin titleStatus fuelType createdAt dispatchPickupDate dispatchDeliveryDate cutoffDate sailDate")
        .lean(),
      // Every load (newest last wins) — a car in a load that already sailed still shows which one
      ContainerLoad.find({}).select("name orderIds status bookingNumber createdAt").sort({ createdAt: 1 }).lean(),
    ]);
    const loadByOrder = {};
    for (const l of loads) for (const id of l.orderIds || []) loadByOrder[String(id)] = { name: l.name, status: l.status, booking: l.bookingNumber || "" };
    // Where the car is headed / sitting: the delivery location (warehouse or terminal)
    const STAGE = {
      "New Order": "Not picked up", "Awaiting Pickup": "Not picked up",
      "Dispatched": "On the way", "Picked Up": "On the way",
      "Delivered": "At location", "Waiting to Sail": "At location",
      "Problem / Hold": "Problem / Hold",
    };
    res.json(orders.map(o => ({
      _id: o._id,
      refNumber: o.refNumber,
      customer: (o.customerName || "—").trim(),
      // "DOR L'DOR GLOBAL C/O EZCARGO" etc. → the warehouse's own name
      location: (() => {
        const l = (o.deliveryLocation || o.pol || "Unknown").trim().toUpperCase();
        if (/E\s*-?\s*Z\s*CARGO/.test(l)) return "EZ CARGO";
        if (/SAVANNAH\s+AUTO\s+EXPORT/.test(l)) return "SAVANNAH AUTO EXPORT";
        if (/\bI-?SHIP\b/.test(l)) return "ISHIP";
        if (/CEDARS/.test(l)) return "CEDARS EXPRESS";
        return l;
      })(),
      type: o.requestType || "",
      line: o.shippingLine || "",
      pod: o.pod || "",
      status: o.status,
      stage: STAGE[o.status] || o.status,
      vehicle: [o.year, o.make, o.model].filter(Boolean).join(" "),
      vin: o.vin || "",
      title: o.titleStatus || "",
      fuel: o.fuelType || "",
      booking: o.bookingNumber || "",
      load: loadByOrder[String(o._id)] || null,
      created: o.createdAt,
    })));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/voyages/all", async (req, res) => {
  try {
    let aclFolders = [], sallaumFolders = [];
    try { aclFolders     = await listFoldersInFolder(FOLDERS.ACL); }     catch (e) { console.error("ACL folders error:", e.message); }
    try { sallaumFolders = await listFoldersInFolder(FOLDERS.SALLAUM); } catch (e) { console.error("SALLAUM folders error:", e.message); }

    const voyages = [
      ...aclFolders.map((v) => ({ ...v, shippingLine: "ACL" })),
      ...sallaumFolders.map((v) => ({ ...v, shippingLine: "SALLAUM" })),
    ].sort((a, b) => a.name.localeCompare(b.name));

    res.json(voyages);
  } catch (err) {
    console.error("Voyage folders error:", err);
    res.status(500).json({ error: "Failed to fetch voyage folders" });
  }
});

// CREATE VOYAGE
router.post("/voyages/create", async (req, res) => {
  try {
    const { shippingLine, voyageName } = req.body;

    const cleanLine = (shippingLine || "ACL").toUpperCase();
    const parentId = parentForLine(cleanLine);

    const folder = await createDriveFolder(voyageName, parentId);

    res.json({
      ...folder,
      shippingLine: cleanLine,
    });
  } catch (err) {
    console.error("Create voyage error:", err);
    res.status(500).json({ error: "Failed to create voyage" });
  }
});

// BULK POPULATE OCEAN FREIGHT
router.post("/bulk-populate-ocean", async (req, res) => {
  try {
    const rates = await Pricing.find({ type: "ocean", portPrice: { $gt: 0 } });
    const orders = await Order.find({});
    let updated = 0;
    let skipped = 0;

    for (const order of orders) {
      const pol          = (order.pol          || "").toUpperCase();
      const pod          = (order.pod          || "").toUpperCase();
      const shippingLine = (order.shippingLine || "").toUpperCase();

      if (!pol || !pod) { skipped++; continue; }

      const currentFreight = Number((order.charges || {}).oceanFreight || 0);
      const currentCost    = Number((order.charges || {}).oceanCost    || 0);
      // Skip only if both sell price AND cost are already set
      if (currentFreight > 0 && currentCost > 0) { skipped++; continue; }

      const match =
        rates.find(r =>
          (r.pol          || "").toUpperCase() === pol &&
          (r.pod          || "").toUpperCase() === pod &&
          (r.shippingLine || "").toUpperCase() === shippingLine
        ) ||
        rates.find(r =>
          (r.pol || "").toUpperCase() === pol &&
          (r.pod || "").toUpperCase() === pod
        );

      if (match?.portPrice) {
        const patch = {};
        if (currentFreight === 0 && match.portPrice) patch.oceanFreight = String(match.portPrice);
        if (currentCost    === 0 && match.cost)      patch.oceanCost    = String(match.cost);
        if (!Object.keys(patch).length) { skipped++; continue; }
        order.charges = { ...(order.charges || {}), ...patch };
        order.markModified("charges");
        await order.save();
        updated++;
      } else {
        skipped++;
      }
    }

    res.json({ updated, skipped, total: orders.length });
  } catch (err) {
    console.error("Bulk populate ocean error:", err);
    res.status(500).json({ error: "Failed to bulk populate ocean freight" });
  }
});

// GET ALL ORDERS
// Fields returned in the list endpoint — only what Dashboard/AllOrders/Containers actually read.
// Exclusion projections leave every future field in by default (growing the payload);
// inclusion projections stay lean automatically. Full detail via GET /:id.
const ORDER_LIST_SELECT =
  "refNumber customerName customerEmail customerPhone " +
  "year make model vin color requestType dispatchMethod " +
  "status titleStatus source requestDate " +
  "pickupLocation pickupCity pol pod vessel voyage shippingLine bookingNumber containerNumber " +
  "lotNumber condition fuelType " +
  "consigneeName consigneeAddress consigneeCity consigneeCountry " +
  "charges holds createdAt updatedAt";

router.get("/", async (req, res) => {
  try {
    const Invoice = require("../models/Invoice");
    const ContainerLoad = require("../models/ContainerLoad");
    const [orders, paidInvoices, loads] = await Promise.all([
      Order.find().select(ORDER_LIST_SELECT).sort({ createdAt: -1 }).lean(),
      Invoice.find({ status: "paid" }).select("orderId").lean(),
      ContainerLoad.find({}).select("orderIds bookingNumber containerNumber").lean(),
    ]);
    const paidIds = new Set(paidInvoices.map(inv => String(inv.orderId)));
    // Container cars: the load's booking / container # so the list search finds them
    const loadBy = new Map();
    for (const l of loads) for (const id of l.orderIds || []) loadBy.set(String(id), l);
    // Pre-compute revenue (towingCharge + oceanFreight) so the caller doesn't
    // need the full charges object — omitting it saves ~300 KB from the payload.
    const result = orders.map(o => {
      const c = o.charges || {};
      const revenue = Number(c.towingCharge || 0) + Number(c.oceanFreight || 0);
      const { charges: _c, ...rest } = o;
      const l = loadBy.get(String(o._id));
      return { ...rest, revenue, invoicePaid: paidIds.has(String(o._id)),
        loadBooking: (l?.bookingNumber || "").trim(), loadContainer: (l?.containerNumber || "").trim() };
    });
    res.json(result);
  } catch (err) {
    console.error("Get orders error:", err);
    res.status(500).json({ error: "Failed to fetch orders" });
  }
});

// GET SINGLE ORDER
router.get("/:id", async (req, res) => {
  try {
    const order = await Order.findById(req.params.id);

    if (!order) {
      return res.status(404).json({ error: "Order not found" });
    }

    res.json(order);
  } catch (err) {
    console.error("Get single order error:", err);
    res.status(500).json({ error: "Failed to fetch order" });
  }
});

// GET DRIVE FILES
router.get("/:id/drive-files", async (req, res) => {
  try {
    const order = await Order.findById(req.params.id);
    if (!order) return res.status(404).json({ error: "Order not found" });
    if (!order.driveFolderId) return res.json([]);
    const files = await listFilesInFolder(order.driveFolderId);
    res.json(files);
  } catch (err) {
    console.error("Drive list files error:", err);
    res.status(500).json({ error: "Failed to list Drive files" });
  }
});

// MOVE ORDER TO VOYAGE
router.post("/:id/move-to-voyage", async (req, res) => {
  try {
    const { voyageFolderId, voyageFolderName, shippingLine } = req.body;

    const order = await Order.findById(req.params.id);

    if (!order) {
      return res.status(404).json({ error: "Order not found" });
    }

    if (order.driveFolderId) {
      try { await moveDriveFolder(order.driveFolderId, voyageFolderId); } catch (e) {
        console.warn("Drive move failed (non-fatal):", e.message);
      }
    }

    order.status = "Sailed";
    order.voyageFolderId = voyageFolderId;
    order.voyageFolderName = voyageFolderName || "";
    order.shippingLine = shippingLine || order.shippingLine;

    addTimeline(
      order,
      "Moved to Voyage",
      `Shipment folder moved to ${shippingLine} / ${voyageFolderName}. Status changed to Sailed.`
    );

    await order.save();

    res.json(order);
  } catch (err) {
    console.error("Move to voyage error:", err);
    res.status(500).json({ error: "Failed moving order to voyage" });
  }
});

// UPDATE ORDER
router.put("/:id", async (req, res) => {
  try {
    const order = await Order.findById(req.params.id);

    if (!order) {
      return res.status(404).json({ error: "Order not found" });
    }

    const oldStatus      = order.status;
    const oldTitleStatus = order.titleStatus;
    const oldArrival     = order.arrivalDate;
    const oldSail        = { vessel: order.vessel, voyage: order.voyage, pol: order.pol, pod: order.pod };

    // Never let an empty string from the frontend clobber a value already in the DB.
    // Fields that are set by automated processes (AES upload, DR generation) and are
    // unlikely to be intentionally cleared through the edit form are protected here.
    const NEVER_BLANK = ["bookingNumber", "aesItn", "vessel", "voyage", "vin", "usppiEin"];
    const safeBody = { ...req.body };
    for (const f of NEVER_BLANK) {
      if (f in safeBody && !safeBody[f] && order[f]) delete safeBody[f];
    }
    Object.assign(order, safeBody);
    if (req.body.charges) order.markModified("charges");

    // Delivery location changed but the name/address still describe the old place →
    // take the address that goes with the new location
    try {
      const { refreshDeliveryAddress } = require("../utils/deliveryAddress");
      if (await refreshDeliveryAddress(order)) {
        order.timeline.push({ action: "Delivery Address Updated", details: `Delivery address set to match ${order.deliveryLocation}: ${order.deliveryName}, ${order.deliveryAddress}, ${order.deliveryCity} ${order.deliveryState}`, createdAt: new Date() });
      }
    } catch (e) { console.warn("[order update] delivery address refresh:", e.message); }

    // Dor L'Dor Global Ghana as the customer ⇒ always the Ghana office
    if (isGhanaCustomer(order.customerName)) order.source = "GHANA OFFICE";

    // Title status flipping to/from "No Title" opens/resolves a Problem/Hold
    // entry automatically — independent of `status`, so this never hides
    // (or gets hidden by) whatever pipeline stage the order is actually at.
    if (req.body.titleStatus && req.body.titleStatus !== oldTitleStatus) {
      if (req.body.titleStatus === "No Title") {
        const alreadyOpen = order.holds.some(h => h.holdType === "No Title" && !h.resolvedAt);
        if (!alreadyOpen) {
          order.holds.push({ holdType: "No Title", note: "No Title" });
          addTimeline(order, "Hold Opened", "No Title — Problem/Hold opened automatically.");
        }
      } else if (oldTitleStatus === "No Title") {
        const openHolds = order.holds.filter(h => h.holdType === "No Title" && !h.resolvedAt);
        if (openHolds.length) {
          openHolds.forEach(h => { h.resolvedAt = new Date(); });
          addTimeline(order, "Hold Resolved", `Title received — No Title hold resolved.`);
        }
      }
    }

    if (req.body.status && req.body.status !== oldStatus) {
      if (order.driveFolderId) {
        const newParentId = folderForStatus(req.body.status);
        try { await moveDriveFolder(order.driveFolderId, newParentId); } catch (e) {
          console.warn("Drive move failed (non-fatal):", e.message);
        }
      }
      addTimeline(
        order,
        "Status Changed",
        `Status changed from ${oldStatus} to ${req.body.status}.`
      );
    }

    // Vessel / voyage / ports changed and no dates were sent with it → fill cutoff,
    // sail and arrival from the master schedule (no need to click Lookup)
    const sailChanged = ["vessel", "voyage", "pol", "pod"].some(f =>
      f in safeBody && String(order[f] || "").toUpperCase() !== String(oldSail[f] || "").toUpperCase());
    const datesSent = ["cutoffDate", "sailDate", "arrivalDate"].some(f => f in req.body);
    if (sailChanged && !datesSent && order.vessel && order.pol && order.pod && order.requestType !== "Container") {
      try {
        const { lookupSchedule } = require("./scheduleRoutes");
        const vesselChanged = String(order.vessel || "").toUpperCase() !== String(oldSail.vessel || "").toUpperCase();
        const s = await lookupSchedule({
          voyageName: vesselChanged && !("voyage" in safeBody) ? "" : (order.voyage || ""),
          vessel: order.vessel, pol: order.pol, pod: order.pod,
        });
        if (s.found) {
          if (s.voyage && (vesselChanged || !order.voyage)) order.voyage = s.voyage;
          order.cutoffDate  = s.cutoffDate  || order.cutoffDate;
          order.sailDate    = s.sailDate    || order.sailDate;
          order.arrivalDate = s.arrivalDate || order.arrivalDate;
          addTimeline(order, "Schedule Updated",
            `${order.vessel} V:${order.voyage || "—"} — cutoff ${order.cutoffDate || "—"}, sail ${order.sailDate || "—"}, arrival ${order.arrivalDate || "—"} (auto, from the vessel schedule)`);
        }
      } catch (e) { console.warn("[PUT order] schedule auto-lookup failed:", e.message); }
    }

    // If arrivalDate is being pushed to a future date on an already-"Arrived" order,
    // the vessel hasn't actually arrived yet — revert to Sailed automatically.
    if (order.arrivalDate && String(order.arrivalDate) !== String(oldArrival || "") && order.status === "Arrived") {
      const newArrival = new Date(order.arrivalDate);
      const todayMidnight = new Date(); todayMidnight.setHours(0,0,0,0);
      if (!isNaN(newArrival.getTime())) {
        newArrival.setHours(0,0,0,0);
        if (newArrival > todayMidnight) {
          order.status = "Sailed";
          if (order.driveFolderId) {
            try { await moveDriveFolder(order.driveFolderId, folderForStatus("Sailed")); } catch {}
          }
          addTimeline(order, "Status Changed", `Reverted from Arrived to Sailed — arrival date updated to ${order.arrivalDate} (still in the future).`);
          await order.save();
        }
      }
    }

    await order.save();

    // Arrival date changed → the invoice's due date follows it (unless set by hand / paid)
    if (String(order.arrivalDate || "") !== String(oldArrival || "")) {
      try {
        const { syncInvoiceDueToArrival } = require("../utils/invoiceDue");
        await syncInvoiceDueToArrival(order, oldArrival);
      } catch (e) { console.warn("[PUT order] invoice due sync failed:", e.message); }
    }

    autoLinkExpenses(order); // non-blocking
    // Sync customerName to any invoices on this order
    if (req.body.customerName) {
      Invoice.updateMany({ orderId: order._id }, { customerName: req.body.customerName }).catch(() => {});
    }
    res.json(order);
  } catch (err) {
    console.error("Update order error:", err);
    res.status(500).json({ error: "Failed to update order" });
  }
});

// ADD PROBLEM/HOLD — manual entry, independent of status/titleStatus
router.post("/:id/holds", async (req, res) => {
  try {
    const { note } = req.body;
    if (!note || !note.trim()) return res.status(400).json({ error: "note is required" });

    const order = await Order.findById(req.params.id);
    if (!order) return res.status(404).json({ error: "Order not found" });

    order.holds.push({ holdType: "Custom", note: note.trim() });
    addTimeline(order, "Hold Opened", `Problem/Hold added: ${note.trim()}`);
    await order.save();
    res.json(order);
  } catch (err) {
    console.error("Add hold error:", err);
    res.status(500).json({ error: "Failed to add hold" });
  }
});

// RESOLVE PROBLEM/HOLD
router.patch("/:id/holds/:holdId/resolve", express.json(), async (req, res) => {
  try {
    const order = await Order.findById(req.params.id);
    if (!order) return res.status(404).json({ error: "Order not found" });

    const hold = order.holds.id(req.params.holdId);
    if (!hold) return res.status(404).json({ error: "Hold not found" });
    if (hold.resolvedAt) return res.json(order); // already resolved — no-op

    hold.resolvedAt = new Date();
    const resolutionNote = req.body.resolutionNote ? ` — ${req.body.resolutionNote}` : "";
    addTimeline(order, "Hold Resolved", `Problem/Hold resolved: ${hold.note}${resolutionNote}`);
    // No Title hold resolved = title received
    require("../utils/titleAuto").applyTitleRule(order);
    await order.save();
    res.json(order);
  } catch (err) {
    console.error("Resolve hold error:", err);
    res.status(500).json({ error: "Failed to resolve hold" });
  }
});

// REOPEN PROBLEM/HOLD — undo a Resolve clicked by accident
router.patch("/:id/holds/:holdId/reopen", async (req, res) => {
  try {
    const order = await Order.findById(req.params.id);
    if (!order) return res.status(404).json({ error: "Order not found" });
    const hold = order.holds.id(req.params.holdId);
    if (!hold) return res.status(404).json({ error: "Hold not found" });
    if (!hold.resolvedAt) return res.json(order);

    hold.resolvedAt = null;
    addTimeline(order, "Hold Reopened", `Problem/Hold reopened: ${hold.note}`);
    // Reopened No Title hold = still no title
    const { isNoTitleHold } = require("../utils/titleAuto");
    if (isNoTitleHold(hold) && order.titleStatus !== "No Title") {
      addTimeline(order, "Title Status", `Title status ${order.titleStatus || "Pending"} → No Title (No Title hold reopened).`);
      order.titleStatus = "No Title";
    }
    await order.save();
    res.json(order);
  } catch (err) {
    console.error("Reopen hold error:", err);
    res.status(500).json({ error: "Failed to reopen hold" });
  }
});

// DELETE PROBLEM/HOLD — remove an entry entirely (duplicates, mistakes)
router.delete("/:id/holds/:holdId", async (req, res) => {
  try {
    const order = await Order.findById(req.params.id);
    if (!order) return res.status(404).json({ error: "Order not found" });
    const hold = order.holds.id(req.params.holdId);
    if (!hold) return res.status(404).json({ error: "Hold not found" });

    const note = hold.note;
    hold.deleteOne();
    addTimeline(order, "Hold Deleted", `Problem/Hold deleted: ${note}`);
    await order.save();
    res.json(order);
  } catch (err) {
    console.error("Delete hold error:", err);
    res.status(500).json({ error: "Failed to delete hold" });
  }
});

// UPLOAD FILE (to Google Drive)
router.post(
  "/:id/upload-drive",
  upload.single("file"),
  async (req, res) => {
    try {
      const order = await Order.findById(req.params.id);

      if (!order) {
        return res.status(404).json({ error: "Order not found" });
      }

      // ── Ensure Drive folder exists (create if missing) ────────────────
      if (!order.driveFolderId) {
        const lastSix    = (order.vin || "").slice(-6);
        const yearMake   = [order.year, order.make].filter(Boolean).join(" ");
        const folderName = [
          `${order.refNumber} -`,
          yearMake,
          lastSix,
          order.customerName ? `: ${order.customerName}` : "",
        ].filter(Boolean).join(" ").trim();
        try {
          const folder = await createDriveFolder(folderName, FOLDERS.OUTSTANDING);
          order.driveFolderId   = folder.id;
          order.driveFolderLink = folder.webViewLink;
        } catch (folderErr) {
          console.error("Drive folder creation failed:", folderErr.message);
          if (req.file?.path) try { fs.unlinkSync(req.file.path); } catch (_) {}
          return res.status(500).json({ error: "Could not create Drive folder. Check GOOGLE_REFRESH_TOKEN in .env." });
        }
      }

      // ── Upload file to Drive folder ───────────────────────────────────
      const uploaded = await uploadFileToDrive(
        req.file.path,
        req.file.originalname,
        req.file.mimetype,
        order.driveFolderId
      );

      if (!order.files) {
        order.files = [];
      }

      order.files.push({
        label:        req.body.label || "Document",
        originalName: req.file.originalname,
        filename:     uploaded.name,
        driveFileId:  uploaded.id,
        path:         uploaded.webViewLink,
        mimetype:     req.file.mimetype,
      });

      const label = req.body.label || "Document";

      addTimeline(
        order,
        "File Uploaded",
        `${label} uploaded: ${req.file.originalname}.`
      );

      try {
        if (label === "AES") {
          const parsed = await parseAES(req.file.path);
          if (parsed.unreadable) {
            const msg = `Couldn't read anything from ${req.file.originalname} — it looks like a picture-only PDF (${parsed.unreadable}). Upload the AES PDF downloaded from ACE, or fill the fields by hand.`;
            req._dispatchWarnings = [...(req._dispatchWarnings || []),
              { field: "AES", severity: "error", dispatch: "", order: "", message: msg }];
            addTimeline(order, "AES Unreadable", msg);
          }
          const { applyAesToOrder } = require("../utils/applyAes");
          const r = applyAesToOrder(order, parsed, { source: parsed.readFromImage ? "AES PDF (read from image)" : "AES PDF upload", fileName: req.file.originalname });
          if (r.rejected) {
            req._dispatchWarnings = [...(req._dispatchWarnings || []),
              { field: "AES VIN", severity: "error", dispatch: String(parsed.vin || ""), order: order.vin || "", message: r.warning }];
          } else {
            const updates = r.updates;
            // Voyage / cutoff / sail / arrival from the master schedule — refreshed whenever
            // the AES changed the vessel, otherwise only filled when missing
            if (order.vessel && order.pol && order.pod &&
                (r.vesselChanged || !order.cutoffDate || !order.sailDate || !order.arrivalDate)) {
              try {
                const { lookupSchedule } = require("./scheduleRoutes");
                const s = await lookupSchedule({
                  voyageName: r.vesselChanged ? "" : (order.voyage || order.voyageFolderName || ""),
                  vessel: order.vessel, pol: order.pol, pod: order.pod,
                });
                if (s.found) {
                  if (r.vesselChanged) req._oldArrival = order.arrivalDate;
                  if (r.vesselChanged || !order.voyage)      order.voyage      = s.voyage;
                  if (r.vesselChanged || !order.cutoffDate)  order.cutoffDate  = s.cutoffDate;
                  if (r.vesselChanged || !order.sailDate)    order.sailDate    = s.sailDate;
                  if (r.vesselChanged || !order.arrivalDate) order.arrivalDate = s.arrivalDate;
                  updates.push("schedule");
                }
              } catch (schErr) {
                console.warn("[AES upload] schedule lookup failed:", schErr.message);
              }
            }
            addTimeline(order, "AES Parsed",
              updates.length ? `AES parsed and updated: ${updates.join(", ")}.` : "AES parsed — nothing on the order needed changing.");
          }
        }

        if (label === "Dispatch") {
          const parsed = await parseDispatch(req.file.path);
          const updates = [];

          // ── Cross-check parsed dispatch vs. stored order ──────────────────
          const dispatchWarnings = [];

          const normStr = s => (s || "").toString().toUpperCase().replace(/\s+/g, " ").trim();

          // VIN mismatch — hard check
          const parsedVin = normStr(parsed.dispatchVin || parsed.vin);
          const orderVin  = normStr(order.vin);
          if (parsedVin && orderVin && parsedVin !== orderVin) {
            dispatchWarnings.push({
              field: "VIN",
              severity: "error",
              dispatch: parsedVin,
              order: orderVin,
              message: `Dispatch VIN (${parsedVin}) does not match order VIN (${orderVin})`,
            });
          }

          // Year / Make / Model mismatch
          const parsedYMM = normStr(`${parsed.year || ""} ${parsed.make || ""} ${parsed.model || ""}`.trim());
          const orderYMM  = normStr(`${order.year  || ""} ${order.make  || ""} ${order.model  || ""}`.trim());
          if (parsedYMM && orderYMM && parsedYMM !== orderYMM) {
            dispatchWarnings.push({
              field: "Vehicle",
              severity: "warning",
              dispatch: parsedYMM,
              order: orderYMM,
              message: `Vehicle mismatch — dispatch says "${parsedYMM}", order has "${orderYMM}"`,
            });
          }

          // Delivery destination mismatch — catch RORO vs. warehouse routing errors
          const parsedDelivery = normStr(parsed.deliveryName || parsed.deliveryLocation || "");
          // The order's delivery LOCATION is what it's going to; the saved name can be
          // left over from an earlier location
          const orderDelivery  = normStr(order.deliveryLocation || order.deliveryName || "");
          if (parsedDelivery && orderDelivery) {
            // Strip "DOR LDOR C/O", "C/O <word>", and noise words before comparing
            const stripNoise = s => s
              .replace(/\bDOR\s+LDOR\b/g, "")
              .replace(/\bC\/O\s+\S+/g, "")
              .replace(/\b(TERMINAL|PORT|RORO|LLC|INC|CO\b|CORP|EXPORT|AUTO|LINES|SHIPPING)\b/g, "")
              .replace(/\s+/g, " ").trim();
            const pClean = stripNoise(parsedDelivery);
            const oClean = stripNoise(orderDelivery);
            const pKey = pClean.split(/\s+/)[0];
            const oKey = oClean.split(/\s+/)[0];
            // Only warn if neither string contains the other's key word
            const match = pKey && oKey && (
              pKey === oKey ||
              parsedDelivery.includes(oKey) ||
              orderDelivery.includes(pKey)
            );
            if (!match && pKey && oKey) {
              dispatchWarnings.push({
                field: "Delivery destination",
                severity: "warning",
                dispatch: parsedDelivery,
                order: orderDelivery,
                message: `Dispatch delivers to "${parsedDelivery}" but order expects "${orderDelivery}"`,
              });
            }
          }

          // Pickup city mismatch — wrong auction branch
          const parsedPickupCity = normStr(parsed.pickupCity || "");
          const orderPickupCity  = normStr(order.pickupCity  || "");
          if (parsedPickupCity && orderPickupCity && parsedPickupCity !== orderPickupCity) {
            dispatchWarnings.push({
              field: "Pickup city",
              severity: "warning",
              dispatch: parsedPickupCity,
              order: orderPickupCity,
              message: `Dispatch pickup city is "${parsedPickupCity}" but order has "${orderPickupCity}"`,
            });
          }

          if (dispatchWarnings.length) req._dispatchWarnings = dispatchWarnings;

          // ── Apply fields ──────────────────────────────────────────────────
          const dispatchFields = [
            "vin","year","make","model","condition",
            "pickupLocation","pickupName","pickupAddress","pickupCity","pickupState","pickupZip",
            "deliveryLocation","deliveryName","deliveryAddress","deliveryCity","deliveryState","deliveryZip",
            "weightKgs",
          ];
          for (const field of dispatchFields) {
            const val = parsed[field] || parsed.dispatchVin && field === "vin" ? (parsed[field] || parsed.dispatchVin) : null;
            if (val && !order[field]) {
              if (field === "condition" && order.condition && order.condition !== "Runner") continue;
              order[field] = val;
              updates.push(field);
            }
          }
          if (parsed.dispatchWeightKgs && !order.weightKgs) {
            order.weightKgs = parsed.dispatchWeightKgs;
          }

          // Carrier + delivery date — latest dispatch sheet wins
          if (parsed.dispatchCarrier && parsed.dispatchCarrier !== order.dispatchCarrier) {
            order.dispatchCarrier = parsed.dispatchCarrier; updates.push("dispatchCarrier");
          }
          if (parsed.dispatchPickupDate && parsed.dispatchPickupDate !== order.dispatchPickupDate) {
            order.dispatchPickupDate = parsed.dispatchPickupDate; updates.push("dispatchPickupDate");
          }
          if (parsed.dispatchDeliveryDate && parsed.dispatchDeliveryDate !== order.dispatchDeliveryDate) {
            order.dispatchDeliveryDate = parsed.dispatchDeliveryDate; updates.push("dispatchDeliveryDate");
          }

          // Towing cost verification — attach to response but don't auto-save
          if (parsed.dispatchTowingCost) {
            const storedCost   = Number((order.charges || {}).towingCost   || 0);
            const storedCharge = Number((order.charges || {}).towingCharge || 0);
            const alreadyMatches = parsed.dispatchTowingCost === storedCharge ||
                                   parsed.dispatchTowingCost === storedCost;
            if (!alreadyMatches) {
              req._towingCostVerification = {
                dispatchCost: parsed.dispatchTowingCost,
                currentCost:  storedCost || storedCharge,
                pickupCity:   order.pickupCity || (order.pickupLocation || "").replace(/^COPART[\s\-–,]+/i,"").split(/[\s,]+/)[0] || "",
                pickupState:  order.pickupState || "",
                pickupName:   order.pickupName || order.pickupLocation || "",
                pol:          order.pol || "",
              };
            }
          }

          addTimeline(
            order,
            "Dispatch Parsed",
            updates.length
              ? `Dispatch parsed and updated: ${updates.join(", ")}.`
              : "Dispatch parsed but no empty order fields needed updating."
          );
        }
      } catch (parseErr) {
        console.error("Parse error:", parseErr);

        addTimeline(
          order,
          "Parse Failed",
          `${label} uploaded, but automatic parsing failed.`
        );
      }

      // ── Auto status update based on label ───────────────────────────────
      const STATUS_FLOW = {
        "Dispatch":    { from: ["New Order"],                                                              to: "Awaiting Pickup" },
        "AES":         { from: ["Awaiting Pickup"],                                                        to: "Picked Up"       },
        "Dock Receipt":{ from: ["New Order","Awaiting Pickup","Picked Up"],                                to: "Picked Up"       },
        "Stamped DR":  { from: ["New Order","Awaiting Pickup","Picked Up","Delivered"],                    to: "Waiting to Sail" },
        "Draft":       { from: ["New Order","Awaiting Pickup","Picked Up","Delivered","Waiting to Sail","Arrived"], to: "Sailed" },
      };
      const autoStatus = STATUS_FLOW[label];
      if (autoStatus && (autoStatus.from.includes(order.status) || autoStatus.from.length === 0)) {
        const prevStatus = order.status;
        order.status = autoStatus.to;
        addTimeline(order, "Status Changed",
          `Auto-updated from "${prevStatus}" to "${autoStatus.to}" on ${label} upload.`);
      }

      // ── When Draft is uploaded → auto-lookup schedule to populate sail/arrival dates ──
      // The Draft BL is the authoritative confirmation of what it actually shipped
      // on, so this overwrites cutoff/sail/arrival/voyage rather than only filling
      // blanks — a stale pre-Draft guess should never be left standing.
      if (label === "Draft" && order.vessel && order.pol && order.pod) {
        try {
          const { lookupSchedule } = require("./scheduleRoutes");
          const s = await lookupSchedule({ voyageName: order.voyage || "", vessel: order.vessel, pol: order.pol, pod: order.pod });
          if (s.found) {
            if (!order.voyage) order.voyage = s.voyage;
            req._oldArrival   = order.arrivalDate;
            order.cutoffDate  = s.cutoffDate;
            order.sailDate    = s.sailDate;
            order.arrivalDate = s.arrivalDate;
            addTimeline(order, "Schedule Populated",
              `Auto-filled from schedule on Draft upload — Sail: ${s.sailDate}, Arrival: ${s.arrivalDate}`);
          }
        } catch (schedErr) {
          console.warn("[Draft upload] schedule lookup failed:", schedErr.message);
        }
      }

      // Rated BL → read its charge lines before the temp file goes away
      let ratedLines = [];
      if (label === "Rated Draft" && /\.pdf$/i.test(req.file.originalname || req.file.path || "")) {
        try {
          const { parseRatedChargeLines } = require("../utils/ratedBl");
          ratedLines = parseRatedChargeLines((await require("pdf-parse")(fs.readFileSync(req.file.path))).text,
            { vin: order.vin, pol: order.pol });
        } catch (e) { console.warn("[Rated Draft upload] parse failed:", e.message); }
      }

      // Clean up temp file
      try { fs.unlinkSync(req.file.path); } catch (_) {}

      await order.save();

      // Draft BL refreshed the arrival date → the invoice due date follows it
      if (req._oldArrival !== undefined && String(req._oldArrival || "") !== String(order.arrivalDate || "")) {
        try {
          const { syncInvoiceDueToArrival } = require("../utils/invoiceDue");
          await syncInvoiceDueToArrival(order, req._oldArrival);
        } catch (e) { console.warn("[Draft upload] invoice due sync failed:", e.message); }
      }

      // Cross-check the rated BL's charges (storage, forklift, non-runner…) against
      // the order's charges + invoice and fill in what's missing.
      let ratedCheck = null;
      let fresh = order;
      if (ratedLines.length) {
        try {
          const { applyRatedBl } = require("../utils/ratedBl");
          const r = await applyRatedBl(order._id, ratedLines, { source: "Rated BL" });
          if (r.changed) { ratedCheck = r; fresh = (await Order.findById(order._id)) || order; }
        } catch (e) { console.warn("[Rated Draft upload] rated BL check failed:", e.message); }
      }

      res.json({
        ...fresh.toObject(),
        ratedCheck,
        towingCostVerification: req._towingCostVerification || null,
        dispatchWarnings: req._dispatchWarnings || null,
      });
    } catch (err) {
      console.error("Drive upload error:", err);
      if (req.file?.path) try { fs.unlinkSync(req.file.path); } catch (_) {}
      res.status(500).json({
        error: "Drive upload failed: " + err.message,
      });
    }
  }
);

// PARSE EXISTING DRIVE FILES
router.post("/:id/parse-drive-files", async (req, res) => {
  try {
    const order = await Order.findById(req.params.id);
    if (!order) return res.status(404).json({ error: "Order not found" });

    if (!order.driveFolderId) {
      return res.status(400).json({ error: "Order has no Drive folder" });
    }

    const files = await listFilesInFolder(order.driveFolderId);
    const pdfs  = files.filter(f => (f.name || "").toLowerCase().endsWith(".pdf"));

    let parsedSomething = false;

    for (const file of pdfs) {
      const name     = file.name.toLowerCase();
      const tempPath = path.join(__dirname, "..", "temp", `${file.id}.pdf`);

      await downloadDriveFile(file.id, tempPath);

      if (name.includes("aes")) {
        const parsed  = await parseAES(tempPath);
        const { applyAesToOrder } = require("../utils/applyAes");
        const r = applyAesToOrder(order, parsed, { source: "AES PDF (Drive)", fileName: file.name });
        if (!r.rejected) {
          addTimeline(order, "AES Parsed",
            r.updates.length
              ? `Drive AES parsed and updated: ${r.updates.join(", ")}.`
              : `Drive AES parsed from ${file.name} — nothing on the order needed changing.`
          );
        }
        parsedSomething = true;
      }

      if (name.includes("dispatch") || name.includes("pickup") || name.includes("sheet")) {
        const parsed  = await parseDispatch(tempPath);
        const updates = [];
        const dispatchFields = [
          "vin","year","make","model","condition",
          "pickupLocation","pickupName","pickupAddress","pickupCity","pickupState","pickupZip",
          "deliveryLocation","deliveryName","deliveryAddress","deliveryCity","deliveryState","deliveryZip",
        ];
        for (const field of dispatchFields) {
          const val = parsed[field] || (field === "vin" ? parsed.dispatchVin : null);
          if (val && !order[field]) {
            if (field === "condition" && order.condition && order.condition !== "Runner") continue;
            order[field] = val; updates.push(field);
          }
        }
        if (parsed.dispatchWeightKgs && !order.weightKgs) order.weightKgs = parsed.dispatchWeightKgs;
        if (parsed.dispatchCarrier && parsed.dispatchCarrier !== order.dispatchCarrier) {
          order.dispatchCarrier = parsed.dispatchCarrier; updates.push("dispatchCarrier");
        }
        if (parsed.dispatchPickupDate && parsed.dispatchPickupDate !== order.dispatchPickupDate) {
          order.dispatchPickupDate = parsed.dispatchPickupDate; updates.push("dispatchPickupDate");
        }
        if (parsed.dispatchDeliveryDate && parsed.dispatchDeliveryDate !== order.dispatchDeliveryDate) {
          order.dispatchDeliveryDate = parsed.dispatchDeliveryDate; updates.push("dispatchDeliveryDate");
        }

        let towingCostVerification = null;
        if (parsed.dispatchTowingCost) {
          const storedCost   = Number((order.charges || {}).towingCost   || 0);
          const storedCharge = Number((order.charges || {}).towingCharge || 0);
          const alreadyMatches = parsed.dispatchTowingCost === storedCharge ||
                                 parsed.dispatchTowingCost === storedCost;
          if (!alreadyMatches) {
            towingCostVerification = {
              dispatchCost: parsed.dispatchTowingCost,
              currentCost:  storedCost || storedCharge,
              pickupCity:   order.pickupCity || (order.pickupLocation || "").replace(/^COPART[\s\-–,]+/i,"").split(/[\s,]+/)[0] || "",
              pol:          order.pol || "",
            };
          }
        }
        addTimeline(order, "Dispatch Parsed",
          updates.length
            ? `Drive dispatch parsed and updated: ${updates.join(", ")}.`
            : `Drive dispatch parsed from ${file.name} — no empty fields needed updating.`
        );
        parsedSomething = true;

        try { fs.unlinkSync(tempPath); } catch (_) {}

        if (towingCostVerification) {
          await order.save();
          return res.json({ ...order.toObject(), towingCostVerification });
        }
        continue;
      }

      // DR PDF — extract booking number from box 5 if the order doesn't have one
      if (!order.bookingNumber && (name.includes(" dr") || name.endsWith(" dr.pdf") || name.includes("dock receipt"))) {
        try {
          const drText = (await pdfParse(fs.readFileSync(tempPath))).text || "";
          const bkMatch = drText.match(/(?:booking\s*(?:number|#)[:\s]*|5\.\s*BOOKING\s*NUMBER[:\s]*)\s*(S3-\d+|\d{6,})/i);
          if (bkMatch) {
            order.bookingNumber = bkMatch[1];
            addTimeline(order, "Booking # Restored", `Booking number ${bkMatch[1]} recovered from ${file.name}`);
            parsedSomething = true;
          }
        } catch (_) {}
      }

      try { fs.unlinkSync(tempPath); } catch (_) {}
    }

    if (!parsedSomething) {
      addTimeline(order, "Parse Attempted", "No AES or dispatch PDF was found in the Drive folder.");
    }

    await order.save();
    res.json({ ...order.toObject(), towingCostVerification: null });
  } catch (err) {
    console.error("Parse existing Drive files error:", err);
    res.status(500).json({ error: "Failed to parse existing Drive files" });
  }
});

// UPDATE TOWING COST ON ORDER + OPTIONALLY SYNC PRICING TABLE
router.post("/:id/confirm-towing-cost", async (req, res) => {
  try {
    const { towingCost, updatePricingTable, pickupCity, pol } = req.body;
    const order = await Order.findById(req.params.id);
    if (!order) return res.status(404).json({ error: "Order not found" });

    // Update this order's towing cost only — never touch the sell price (towingCharge)
    order.charges = {
      ...(order.charges || {}),
      towingCost: String(towingCost),
    };
    order.markModified("charges");
    addTimeline(order, "Towing Cost Updated", `Towing cost set to $${towingCost} from dispatch sheet.`);
    await order.save();

    // Optionally update pricing table
    if (updatePricingTable && pickupCity) {
      const all = await Pricing.find({ type: "towing" });
      // City + state (+ Copart/IAAI, + port) — never write a cost onto a same-named
      // city in another state (Lexington SC vs KY).
      const { findTowRate } = require("../utils/towRate");
      const rate = findTowRate(all, {
        city: pickupCity, state: order.pickupState,
        pickupName: order.pickupName || order.pickupLocation, pol,
      });

      if (rate) {
        // Same lane check used when pulling a rate INTO an order (see
        // OrderDetails.jsx's pricing auto-fill): a delivery location that
        // mentions "warehouse" (or matches this row's own warehouse name)
        // means the dispatch cost belongs in the warehouse-route cost, not
        // the RORO port-route cost — they're separate fields on the same row.
        const deliv = (order.deliveryLocation || "").toUpperCase();
        const isWarehouse = /WAREHOUSE/i.test(deliv) ||
          (rate.warehouse && deliv.includes((rate.warehouse || "").toUpperCase()));
        if (isWarehouse) rate.warehouseCost = towingCost;
        else             rate.cost          = towingCost;
        await rate.save();
      }
    }

    res.json({ success: true });
  } catch (err) {
    console.error("Confirm towing cost error:", err);
    res.status(500).json({ error: "Failed to update towing cost" });
  }
});

// CLEAR VOYAGE / MOVE BACK TO WAITING TO SAIL
router.post("/:id/clear-voyage", async (req, res) => {
  try {
    const order = await Order.findById(req.params.id);

    if (!order) {
      return res.status(404).json({
        error: "Order not found",
      });
    }

    if (order.driveFolderId) {
      try {
        await moveDriveFolder(order.driveFolderId, FOLDERS.WAITING_TO_SAIL);
      } catch (e) {
        console.warn("Drive move failed (non-fatal):", e.message);
      }
    }

    order.status = "Waiting to Sail";
    order.voyageFolderId = "";
    order.voyageFolderName = "";
    order.vessel = "";
    order.voyage = "";
    order.cutoffDate = "";
    order.sailDate = "";
    order.arrivalDate = "";

    addTimeline(
      order,
      "Voyage Cleared",
      "Voyage assignment removed. Shipment moved back to Waiting to Sail."
    );

    await order.save();

    res.json(order);
  } catch (err) {
    console.error("Clear voyage error:", err);

    res.status(500).json({
      error: "Failed to clear voyage",
    });
  }
});

// GENERATE INVOICE PDF
router.post("/:id/generate-invoice", async (req, res) => {
  try {
    const order = await Order.findById(req.params.id);

    if (!order) {
      return res.status(404).json({
        error: "Order not found",
      });
    }

    const { invoiceItems } = req.body;

    const doc = new PDFDocument({
      margin: 50,
      size: "A4",
    });

    const fileName = `Invoice-${order.refNumber || order._id}.pdf`;

    res.setHeader(
      "Content-Disposition",
      `attachment; filename="${fileName}"`
    );

    res.setHeader(
      "Content-Type",
      "application/pdf"
    );

    doc.pipe(res);

    // =========================
    // HEADER
    // =========================

    doc
      .fontSize(24)
      .font("Helvetica-Bold")
      .text("INVOICE", 400, 50);

    doc
      .fontSize(11)
      .font("Helvetica");

    // LEFT COMPANY INFO

    // LEFT COMPANY INFO

const fs = require("fs");

const logoPath = path.join(__dirname, "../logo.png");

if (fs.existsSync(logoPath)) {
  doc.image(logoPath, 50, 40, {
    width: 95,
  });
}

doc.text("Dor L'Dor Global LLC", 50, 125);

    doc.text("23 GALAHAD DR");

    doc.text("Manalapan, New Jersey 07726");

    doc.text("United States");

    doc.text("9172003998");

    // =========================
    // BILL TO
    // =========================

    doc
      .moveDown(3)
      .font("Helvetica-Bold")
      .fontSize(12)
      .text("BILL TO", 50);

    doc.moveDown(0.5);

    doc
      .font("Helvetica")
      .fontSize(11);

    doc.text(order.customerName || "");

    if (order.customerAddress) {
      doc.text(order.customerAddress);
    }

    if (order.customerCity) {
      doc.text(order.customerCity);
    }

    if (order.customerCountry) {
      doc.text(order.customerCountry);
    }

    if (order.customerEmail) {
      doc.text(order.customerEmail);
    }

    // =========================
    // INVOICE DETAILS RIGHT
    // =========================

    const rightX = 360;

    doc
      .font("Helvetica-Bold")
      .text("Invoice Number:", rightX, 145);

    doc
      .font("Helvetica")
      .text(order.refNumber || "", 470, 145);

    doc
      .font("Helvetica-Bold")
      .text("Invoice Date:", rightX, 165);

    doc
      .font("Helvetica")
      .text(
        new Date().toLocaleDateString(),
        470,
        165
      );

    doc
      .font("Helvetica-Bold")
      .text("Amount Due (USD):", rightX, 185);

    // =========================
    // TOTAL CALC
    // =========================

    let total = 0;

    invoiceItems.forEach((item) => {
      total += Number(item.amount || 0);
    });

    doc
      .font("Helvetica-Bold")
      .text(
        `$${total.toLocaleString(undefined, {
          minimumFractionDigits: 2,
        })}`,
        470,
        185
      );

    // =========================
    // VEHICLE INFO
    // =========================

    doc.moveDown(4);

    doc
  .font("Helvetica-Bold")
  .fontSize(10)
  .text(
    `Vehicle: ${order.year || ""} ${order.make || ""} ${order.model || ""}`,
    rightX,
    215
  );

doc
  .font("Helvetica")
  .fontSize(10)
  .text(
    `VIN: ${order.vin || ""}`,
    rightX,
    233
  );

doc
  .font("Helvetica")
  .fontSize(10)
  .text(
    `Booking #: ${order.bookingNumber || ""}`,
    rightX,
    251
  );

    // =========================
    // TABLE HEADER
    // =========================

    const tableTop = 340;

    doc
      .font("Helvetica-Bold")
      .fontSize(11);

    doc.text("Description", 50, tableTop);

    doc.text("Quantity", 360, tableTop);

    doc.text("Price", 430, tableTop);

    doc.text("Amount", 500, tableTop);

    doc.moveTo(50, tableTop + 18)
      .lineTo(560, tableTop + 18)
      .stroke();

    // =========================
    // ITEMS
    // =========================

    let y = tableTop + 35;

    doc.font("Helvetica");

    invoiceItems.forEach((item) => {
      const amount = Number(item.amount || 0);

      doc.text(item.description || "", 50, y, {
        width: 280,
      });

      doc.text("1", 370, y);

      doc.text(
        `$${amount.toLocaleString(undefined, {
          minimumFractionDigits: 2,
        })}`,
        425,
        y
      );

      doc.text(
        `$${amount.toLocaleString(undefined, {
          minimumFractionDigits: 2,
        })}`,
        495,
        y
      );

      y += 28;
    });

    // =========================
    // TOTAL
    // =========================

    y += 20;

    doc.moveTo(380, y)
      .lineTo(560, y)
      .stroke();

    y += 12;

    doc
      .font("Helvetica-Bold")
      .fontSize(14);

    doc.text(
      `Total: $${total.toLocaleString(undefined, {
        minimumFractionDigits: 2,
      })}`,
      400,
      y
    );

    y += 30;

    doc.text(
      `Amount Due (USD): $${total.toLocaleString(undefined, {
        minimumFractionDigits: 2,
      })}`,
      320,
      y
    );

    doc.end();
  } catch (err) {
    console.error(err);

    res.status(500).json({
      error: "Failed to generate invoice",
    });
  }
});

// GENERATE INVOICE PDF AND SAVE LOCALLY
router.post("/:id/generate-invoice-drive", async (req, res) => {
  try {
    const order = await Order.findById(req.params.id);

    if (!order) {
      return res.status(404).json({ error: "Order not found" });
    }

    const { invoiceItems } = req.body;

    const fileName = `Invoice-${order.refNumber || order._id}.pdf`;
    const tempPath = path.join(__dirname, "..", "temp", fileName);

    const doc = new PDFDocument({
      margin: 50,
      size: "A4",
    });

    const stream = fs.createWriteStream(tempPath);
    doc.pipe(stream);

    // HEADER
    doc
      .fontSize(24)
      .font("Helvetica-Bold")
      .text("INVOICE", 400, 50);

    doc.fontSize(11).font("Helvetica");

    // LOGO + COMPANY INFO
    const logoPath = path.join(__dirname, "../logo.png");

    if (fs.existsSync(logoPath)) {
      doc.image(logoPath, 50, 40, {
        width: 95,
      });

      doc.text("Dor L'Dor Global LLC", 50, 125);
    } else {
      doc.text("Dor L'Dor Global LLC", 50, 55);
    }

    doc.text("23 GALAHAD DR");
    doc.text("Manalapan, New Jersey 07726");
    doc.text("United States");
    doc.text("9172003998");

    // BILL TO
    doc
      .moveDown(3)
      .font("Helvetica-Bold")
      .fontSize(12)
      .text("BILL TO", 50);

    doc.moveDown(0.5);
    doc.font("Helvetica").fontSize(11);

    doc.text(order.customerName || "");

    if (order.customerEmail) {
      doc.text(order.customerEmail);
    }

    // INVOICE DETAILS RIGHT
    const rightX = 360;

    let total = 0;

    invoiceItems.forEach((item) => {
      total += Number(item.amount || 0);
    });

    doc.font("Helvetica-Bold").text("Invoice Number:", rightX, 145);
    doc.font("Helvetica").text(order.refNumber || "", 470, 145);

    doc.font("Helvetica-Bold").text("Invoice Date:", rightX, 165);
    doc.font("Helvetica").text(new Date().toLocaleDateString(), 470, 165);

    doc.font("Helvetica-Bold").text("Amount Due (USD):", rightX, 185);
    doc.font("Helvetica-Bold").text(
      `$${total.toLocaleString(undefined, {
        minimumFractionDigits: 2,
      })}`,
      470,
      185
    );

    doc
      .font("Helvetica-Bold")
      .fontSize(10)
      .text(
        `Vehicle: ${order.year || ""} ${order.make || ""} ${order.model || ""}`,
        rightX,
        215
      );

    doc
      .font("Helvetica")
      .fontSize(10)
      .text(`VIN: ${order.vin || ""}`, rightX, 233);

    doc
      .font("Helvetica")
      .fontSize(10)
      .text(`Booking #: ${order.bookingNumber || ""}`, rightX, 251);

    // TABLE
    const tableTop = 340;

    doc.font("Helvetica-Bold").fontSize(11);

    doc.text("Description", 50, tableTop);
    doc.text("Quantity", 360, tableTop);
    doc.text("Price", 430, tableTop);
    doc.text("Amount", 500, tableTop);

    doc.moveTo(50, tableTop + 18).lineTo(560, tableTop + 18).stroke();

    let y = tableTop + 35;

    doc.font("Helvetica");

    invoiceItems.forEach((item) => {
      const amount = Number(item.amount || 0);

      doc.text(item.description || "", 50, y, {
        width: 280,
      });

      doc.text("1", 370, y);

      doc.text(
        `$${amount.toLocaleString(undefined, {
          minimumFractionDigits: 2,
        })}`,
        425,
        y
      );

      doc.text(
        `$${amount.toLocaleString(undefined, {
          minimumFractionDigits: 2,
        })}`,
        495,
        y
      );

      y += 28;
    });

    y += 20;

    doc.moveTo(380, y).lineTo(560, y).stroke();

    y += 12;

    doc.font("Helvetica-Bold").fontSize(14);

    doc.text(
      `Total: $${total.toLocaleString(undefined, {
        minimumFractionDigits: 2,
      })}`,
      400,
      y
    );

    y += 30;

    doc.text(
      `Amount Due (USD): $${total.toLocaleString(undefined, {
        minimumFractionDigits: 2,
      })}`,
      320,
      y
    );

    doc.end();

    stream.on("finish", async () => {
      // Copy PDF from temp to local uploads dir
      const dir      = orderUploadsDir(req.params.id);
      const destPath = path.join(dir, fileName);
      fs.copyFileSync(tempPath, destPath);
      try { fs.unlinkSync(tempPath); } catch (_) {}

      const fileUrl = `http://localhost:4000/uploads/${req.params.id}/${encodeURIComponent(fileName)}`;

      if (!order.files) order.files = [];
      order.files.push({
        label:        "Invoice",
        originalName: fileName,
        filename:     fileName,
        path:         fileUrl,
        mimetype:     "application/pdf",
      });

      addTimeline(order, "Invoice Generated", `${fileName} generated and saved.`);
      await order.save();

      res.json({
        success:  true,
        fileName,
        fileUrl,
        order,
      });
    });
  } catch (err) {
    console.error("Generate invoice Drive error:", err);

    res.status(500).json({
      error: "Failed to generate invoice and save to Drive",
    });
  }
});

// DELETE ORDER
router.delete("/:id", async (req, res) => {
  try {
    const order = await Order.findById(req.params.id);
    if (!order) return res.status(404).json({ error: "Order not found" });

    // Delete the Drive folder (and all its contents) if one was created
    if (order.driveFolderId) {
      try {
        await deleteDriveFolder(order.driveFolderId);
      } catch (driveErr) {
        // Log but don't block the DB delete — folder may already be gone
        console.warn(`Drive folder delete failed for order ${order.refNumber}:`, driveErr.message);
      }
    }

    await Order.findByIdAndDelete(req.params.id);
    res.json({ success: true, refNumber: order.refNumber });
  } catch (err) {
    console.error("Delete order error:", err);
    res.status(500).json({ error: "Failed to delete order" });
  }
});

// ── DEBUG: inspect raw AES text + parsed output ──
router.get("/:id/debug-aes", async (req, res) => {
  try {
    const order = await Order.findById(req.params.id);
    if (!order || !order.driveFolderId) return res.status(404).json({ error: "No order/folder" });

    const files  = await listFilesInFolder(order.driveFolderId);
    const aesPdf = files.find(f =>
      (f.name || "").toLowerCase().includes("aes") &&
      (f.name || "").toLowerCase().endsWith(".pdf")
    );
    if (!aesPdf) return res.status(404).json({ error: "No AES PDF found", files: files.map(f => f.name) });

    const tempPath = path.join(__dirname, "..", "temp", `debug_${aesPdf.id}.pdf`);
    await downloadDriveFile(aesPdf.id, tempPath);

    const pdfParse = require("pdf-parse");
    const buf      = fs.readFileSync(tempPath);
    const data     = await pdfParse(buf);
    const rawText  = data.text || "";
    fs.unlinkSync(tempPath);

    const tempPath2 = path.join(__dirname, "..", "temp", `debug2_${aesPdf.id}.pdf`);
    await downloadDriveFile(aesPdf.id, tempPath2);
    const parsed = await parseAES(tempPath2);
    try { fs.unlinkSync(tempPath2); } catch (_) {}

    res.json({
      fileName:         aesPdf.name,
      rawTextFirst3000: rawText.slice(0, 3000),
      lines:            rawText.split(/\r?\n/).filter(l => l.trim()).slice(0, 80),
      parsed,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── DR PAYLOAD — parse fresh from local uploads + schedule DB ──
router.get("/:id/dr-payload", async (req, res) => {
  try {
    const order = await Order.findById(req.params.id);
    if (!order) return res.status(404).json({ error: "Order not found" });

    const ScheduleRow = require("../models/Schedule");
    const o = order.toObject ? order.toObject() : { ...order };

    // ── Step 1: Parse AES + Dispatch fresh from Drive ──────────────────
    let aesData = {};
    let dispatchData = {};

    if (order.driveFolderId) {
      try {
        const files = await listFilesInFolder(order.driveFolderId);
        const pdfs  = files.filter(f => (f.name || "").toLowerCase().endsWith(".pdf"));

        // Ensure temp dir exists (gitignored, may not exist on fresh Render deploy)
        const tempDir = path.join(__dirname, "..", "temp");
        if (!fs.existsSync(tempDir)) fs.mkdirSync(tempDir, { recursive: true });

        for (const file of pdfs) {
          const name     = file.name.toLowerCase();
          const tempPath = path.join(tempDir, `dr_${file.id}.pdf`);
          try {
            await downloadDriveFile(file.id, tempPath);
            if (name.includes("aes")) {
              aesData = await parseAES(tempPath);
            }
            if (name.includes("dispatch") || name.includes("sheet") || name.includes("pickup")) {
              dispatchData = await parseDispatch(tempPath);
            }
          } catch (e) {
            console.error(`Failed to parse ${file.name}:`, e.message);
          } finally {
            try { fs.unlinkSync(tempPath); } catch (_) {}
          }
        }
      } catch (e) {
        console.error("Drive file listing failed:", e.message);
      }
    }

    // ── Step 2: Schedule lookup — call the shared function in-process.
    // (Was an HTTP self-fetch to /api/schedule/lookup, which started 401ing
    // once the login/auth middleware was added — silently blanking the dates.)
    const vessel = aesData.vessel || o.vessel || "";
    const polNorm = (aesData.portOfLoading || aesData.pol || o.pol || "").toUpperCase();
    const podNorm = (aesData.portOfDischarge || aesData.pod || o.pod || "").toUpperCase();
    let scheduleData = {};

    if (vessel && polNorm && podNorm) {
      try {
        const { lookupSchedule } = require("./scheduleRoutes");
        const lookupData = await lookupSchedule({ vessel, pol: polNorm, pod: podNorm });
        if (lookupData.found) {
          scheduleData = {
            voyage:      lookupData.voyage      || "",
            cutoffDate:  lookupData.cutoffDate  || "",
            sailDate:    lookupData.sailDate    || "",
            arrivalDate: lookupData.arrivalDate || "",
          };
        }
      } catch (e) {
        console.error("Schedule lookup failed in dr-payload:", e.message);
      }
    }

    // ── Step 3: Merge — AES/Dispatch win over stale order fields ──────
    // cleanSpread filters undefined/null/"" so we never override real values with nothing
    const cleanAes      = cleanSpread(aesData);
    const cleanDispatch = cleanSpread(dispatchData);

    // Delivery fields on the order are the source of truth — never let a
    // re-parsed AES/dispatch PDF overwrite them (old dispatch sheets may have
    // a different terminal address than what was manually set on the order).
    const deliveryOverrideGuard = {};
    for (const k of ["deliveryName","deliveryAddress","deliveryCity","deliveryState","deliveryZip","deliveryLocation"]) {
      if (o[k]) deliveryOverrideGuard[k] = o[k];
    }

    // Consignee fields on the order are also protected — the AES parser can
    // pick up garbled/concatenated text from the AES form and corrupt the
    // clean address the user entered on the order.
    const consigneeOverrideGuard = {};
    for (const k of ["consigneeName","consigneeAddress","consigneeCity","consigneeState","consigneeZip","consigneeCountry"]) {
      if (o[k]) consigneeOverrideGuard[k] = o[k];
    }

    const payload = {
      // order base
      ...o,
      referenceNumber: o.refNumber || o.referenceNumber,
      // AES data (overwrites order fields where AES has real values)
      ...cleanAes,
      // Dispatch data (overwrites where dispatch has real values)
      ...cleanDispatch,
      // Delivery address: order wins over parsed PDFs
      ...deliveryOverrideGuard,
      // Consignee address: order wins over AES/dispatch re-parse
      ...consigneeOverrideGuard,
      // Schedule
      ...cleanSpread(scheduleData),
      // VIN is already validated on the order (checked for duplicates at
      // creation, backed by the title). A fresh OCR/regex re-parse of the
      // AES PDF on every DR generation must never be allowed to silently
      // override it — only fall back to a parsed value if the order has none.
      vin: o.vin || cleanAes.vin || cleanDispatch.vin || "",
      // Explicitly preserve condition + titleStatus from order if dispatch didn't supply them
      condition:   cleanDispatch.condition   || o.condition   || "Runner",
      titleStatus: cleanDispatch.titleStatus || o.titleStatus || "Pending",
      // Normalised port aliases
      portOfLoading:   cleanAes.pol || o.pol || "",
      portOfDischarge: cleanAes.pod || o.pod || "",
      pol: cleanAes.pol || o.pol || "",
      pod: cleanAes.pod || o.pod || "",
      // vehicleYearMakeModel fallback
      vehicleYearMakeModel:
        cleanAes.vehicleYearMakeModel ||
        o.vehicleYearMakeModel ||
        [cleanAes.year || o.year, cleanAes.make || o.make, cleanAes.model || o.model]
          .filter(Boolean).join(" "),
    };

    res.json(payload);
  } catch (err) {
    console.error("DR payload error:", err);
    res.status(500).json({ error: err.message });
  }
});

// DELETE FILE — removes from Google Drive and from order.files
router.delete("/:id/files/:driveFileId", async (req, res) => {
  try {
    const order = await Order.findById(req.params.id);
    if (!order) return res.status(404).json({ error: "Order not found" });

    const fileId   = req.params.driveFileId;
    const fileName = req.query.name || fileId;

    // Delete from Drive
    try {
      await drive.files.delete({ fileId });
    } catch (e) {
      console.warn("Drive delete failed (non-fatal):", e.message);
    }

    // Remove from order.files — match by stored driveFileId or by webViewLink containing the ID
    order.files = (order.files || []).filter(f => {
      if (f.driveFileId === fileId) return false;
      if ((f.path || "").includes(fileId)) return false;
      return true;
    });

    addTimeline(order, "File Deleted", `File deleted: ${fileName}`);
    await order.save();
    res.json({ success: true });
  } catch (err) {
    console.error("Delete file error:", err);
    res.status(500).json({ error: "Failed to delete file" });
  }
});

// POST /:id/timeline — add a timeline entry
router.post("/:id/timeline", express.json(), async (req, res) => {
  try {
    const order = await Order.findById(req.params.id);
    if (!order) return res.status(404).json({ error: "Not found" });
    const { action, details } = req.body;
    order.timeline.push({ action, details, createdAt: new Date() });
    await order.save();
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /:id/drive-image/:fileId[?thumb=1] — an image from the order's Drive
// folder (vehicle pics). thumb=1 returns Drive's ~400px thumbnail so the
// gallery doesn't download full-size phone photos.
router.get("/:id/drive-image/:fileId", async (req, res) => {
  try {
    const { drive, oauth2Client } = require("../googleDrive");
    const order = await Order.findById(req.params.id).select("driveFolderId files").lean();
    if (!order) return res.status(404).json({ error: "Not found" });
    const meta = (await drive.files.get({ fileId: req.params.fileId, fields: "id, mimeType, parents, thumbnailLink" })).data;
    const ours = (meta.parents || []).includes(order.driveFolderId)
      || (order.files || []).some(f => f.driveFileId === meta.id);
    if (!ours) return res.status(403).json({ error: "Not this order's file" });
    if (!/^image\//.test(meta.mimeType || "")) return res.status(415).json({ error: "Not an image" });
    res.setHeader("Cache-Control", "private, max-age=86400");

    if (req.query.thumb && meta.thumbnailLink) {
      const { token } = await oauth2Client.getAccessToken();
      const r = await fetch(meta.thumbnailLink.replace(/=s\d+$/, "=s400"), { headers: { Authorization: `Bearer ${token}` } });
      if (r.ok) {
        res.setHeader("Content-Type", r.headers.get("content-type") || "image/jpeg");
        return res.send(Buffer.from(await r.arrayBuffer()));
      }
    }
    const stream = await drive.files.get({ fileId: meta.id, alt: "media" }, { responseType: "stream" });
    res.setHeader("Content-Type", meta.mimeType);
    stream.data.on("error", () => res.end()).pipe(res);
  } catch (err) {
    res.status(err.code === 404 ? 404 : 500).json({ error: err.message });
  }
});

// GET /:id/buyer-receipt — the order's Buyer Receipt file, fetched from Drive
// (attached to the warehouse delivery-appointment email)
router.get("/:id/buyer-receipt", async (req, res) => {
  try {
    const order = await Order.findById(req.params.id).select("refNumber files").lean();
    if (!order) return res.status(404).json({ error: "Not found" });
    const file = (order.files || []).find(f => f.label === "Buyer Receipt" && f.driveFileId);
    if (!file) return res.status(404).json({ error: "No buyer receipt on this order" });
    const tmpPath = path.join(require("os").tmpdir(), `br-${order.refNumber}-${Date.now()}`);
    await downloadDriveFile(file.driveFileId, tmpPath);
    const buf = fs.readFileSync(tmpPath);
    fs.unlink(tmpPath, () => {});
    const name = file.originalName || `BuyerReceipt-${order.refNumber}.pdf`;
    res.setHeader("Content-Type", file.mimetype || "application/pdf");
    res.setHeader("Content-Disposition", `inline; filename="${name.replace(/"/g, "")}"`);
    res.send(buf);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /:id/acl-no-title-pdf?expected=YYYY-MM-DD — ACL's port-specific
// "Cargo Received without Title" form, filled in for this order
router.get("/:id/acl-no-title-pdf", async (req, res) => {
  try {
    const order = await Order.findById(req.params.id).lean();
    if (!order) return res.status(404).json({ error: "Not found" });
    const { buildAclNoTitlePdf } = require("../utils/aclNoTitle");
    const { bytes } = await buildAclNoTitlePdf(order, { expectedDate: req.query.expected });
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `inline; filename="${order.refNumber || "order"} NO TITLE.pdf"`);
    res.send(Buffer.from(bytes));
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

// ── POST /api/orders/:id/pending-invoice-items — add a pending charge ────────
router.patch("/:id/file-label", express.json(), async (req, res) => {
  try {
    const { filename, label, driveFileId } = req.body;
    if (!filename || !label) return res.status(400).json({ error: "filename and label required" });
    const order = await Order.findById(req.params.id);
    if (!order) return res.status(404).json({ error: "Not found" });
    // Prefer matching by Drive file ID to handle duplicate filenames
    const existing = driveFileId
      ? (order.files || []).find(f => f.driveFileId === driveFileId)
      : null
      || (order.files || []).find(f => f.filename === filename || f.originalName === filename);
    if (existing) {
      existing.label = label;
    } else {
      order.files = order.files || [];
      order.files.push({ filename, originalName: filename, driveFileId: driveFileId || null, label, uploadedAt: new Date() });
    }
    await order.save();
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/:id/pending-invoice-items", express.json(), async (req, res) => {
  try {
    const order = await Order.findById(req.params.id);
    if (!order) return res.status(404).json({ error: "Not found" });
    const { description, amount } = req.body;
    if (!description || amount == null) return res.status(400).json({ error: "description and amount required" });
    order.pendingInvoiceItems.push({ description, amount: Number(amount) });
    await order.save();
    res.json({ pendingInvoiceItems: order.pendingInvoiceItems });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── DELETE /api/orders/:id/pending-invoice-items — clear after invoice created
router.delete("/:id/pending-invoice-items", async (req, res) => {
  try {
    await Order.findByIdAndUpdate(req.params.id, { $set: { pendingInvoiceItems: [] } });
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── POST /api/orders/auto-advance-arrived — Sailed → Arrived when past arrival date ──
router.post("/auto-advance-arrived", async (req, res) => {
  try {
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    // Fetch all Sailed orders that have an arrivalDate set.
    // arrivalDate is stored as a String in various formats (YYYY-MM-DD, MM/DD/YYYY, etc.)
    // so we cannot rely on a MongoDB string $lte comparison — parse in JS instead.
    const candidates = await Order.find({
      status: "Sailed",
      arrivalDate: { $exists: true, $nin: ["", null] },
    }).select("_id refNumber arrivalDate customerName timeline.action timeline.details timeline.createdAt").lean();

    const updated = [];
    for (const o of candidates) {
      const parsed = new Date(o.arrivalDate);
      if (isNaN(parsed.getTime())) continue; // unparseable — skip
      parsed.setHours(0, 0, 0, 0);
      if (parsed > today) continue; // arrival date is still in the future — leave as Sailed
      // A unit never arrives on/before the day its Draft BL came in — that arrival date is
      // stale (from before the real sailing), so don't call it Arrived; it needs a schedule check
      const draftAt = (o.timeline || [])
        .filter(t => /Draft/i.test(t.details || "") && /BL Attached|File Uploaded|Status Changed/.test(t.action || ""))
        .map(t => new Date(t.createdAt)).sort((a, b) => b - a)[0];
      if (draftAt) { const dd = new Date(draftAt); dd.setHours(0, 0, 0, 0); if (parsed <= dd) continue; }
      await Order.findByIdAndUpdate(o._id, {
        $set:  { status: "Arrived" },
        $push: { timeline: { action: "Status Changed", details: `Auto-advanced to Arrived (arrival date: ${o.arrivalDate})`, createdAt: new Date() } },
      });
      updated.push(o.refNumber);
    }
    res.json({ advanced: updated.length, orders: updated });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ═══════════════════════════════════════════════════════════════════════════
//  AES / EEI filing (CBP AES WebLink)
// ═══════════════════════════════════════════════════════════════════════════
const crypto = require("crypto");
const AesConfig = require("../models/AesConfig");
const { buildWeblinkFiling, applyItn, effectiveEnv } = require("../utils/aesWeblink");
const { inquireWeblink } = require("../utils/aesInquiry");
const { pollAesEmails } = require("../services/aesEmailPoller");

// Ensure the order has a stable SRN + return token before hand-off.
async function ensureAesFiling(order, config) {
  order.aesFiling = order.aesFiling || {};
  if (order.aesFiling.srn && order.aesFiling.returnToken) return;

  if (!order.aesFiling.returnToken) order.aesFiling.returnToken = crypto.randomBytes(16).toString("hex");

  if (!order.aesFiling.srn) {
    const prefix = (config.srnPrefix || "").trim(); // default "" — see AesConfig.srnPrefix comment
    let base = `${prefix}${(order.refNumber || "").trim()}`.slice(0, 17);
    let srn = base;
    for (let n = 2; n <= 20; n++) {
      const clash = await Order.exists({ "aesFiling.srn": srn, _id: { $ne: order._id } });
      if (!clash) break;
      const suffix = `-${n}`;
      srn = base.slice(0, 17 - suffix.length) + suffix;
    }
    order.aesFiling.srn = srn;
  }
  if (!order.aesFiling.status) order.aesFiling.status = "built";
  order.aesFiling.env = process.env.AES_ENV || config.aesEnv || "test";
  await order.save();
}

// GET /api/orders/:id/aes-weblink — the built filing for the review screen
router.get("/:id/aes-weblink", async (req, res) => {
  try {
    const order = await Order.findById(req.params.id);
    if (!order) return res.status(404).json({ error: "Order not found" });
    const config = await AesConfig.getSingleton();
    await ensureAesFiling(order, config);

    const built = buildWeblinkFiling(order, config, {
      srn: order.aesFiling.srn,
      returnToken: order.aesFiling.returnToken,
    });

    if (req.query.dryRun) {
      console.log(`[aes-weblink] ${order.refNumber} SRN=${built.meta.srn} env=${built.meta.env}`);
      console.log("  fields:", JSON.stringify(built.fields, null, 2));
      console.log("  missing:", built.missing.map((m) => m.field).join(", ") || "(none)");
    }

    res.json({
      ...built,
      filingStatus: order.aesFiling.status,
      aesItn: order.aesItn || "",
      order: {
        _id: order._id, refNumber: order.refNumber, vin: order.vin,
        vehicleYearMakeModel: order.vehicleYearMakeModel, requestType: order.requestType,
        pol: order.pol, pod: order.pod, consigneeCountry: order.consigneeCountry,
      },
    });
  } catch (err) {
    console.error("aes-weblink error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/orders/:id/aes-mark-handoff — called right before the browser POSTs to CBP
router.post("/:id/aes-mark-handoff", async (req, res) => {
  try {
    const order = await Order.findById(req.params.id);
    if (!order) return res.status(404).json({ error: "Order not found" });
    order.aesFiling = order.aesFiling || {};
    order.aesFiling.status = "handed_off";
    order.aesFiling.handedOffAt = new Date();
    order.aesFiling.lastError = "";
    addTimeline(order, "AES Handed Off", `Filing ${order.aesFiling.srn} sent to ACE AESDirect (${order.aesFiling.env || "test"}).`);
    await order.save();
    res.json(order);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/orders/:id/aes-inquiry — manual ITN re-check.
// Scans the AES confirmation email (works today) and, if the Inquiry API cert is
// configured, also queries the WebLink Inquiry API.
router.post("/:id/aes-inquiry", async (req, res) => {
  try {
    let order = await Order.findById(req.params.id);
    if (!order) return res.status(404).json({ error: "Order not found" });
    const config = await AesConfig.getSingleton();

    // 1) Email scan (no CBP credentials needed — also matches filings that were
    //    never built through this app, by falling back to the bare order number)
    let emailResult = null;
    try { emailResult = await pollAesEmails(); } catch (e) { emailResult = { error: e.message }; }
    order = await Order.findById(req.params.id); // reload — the email poller may have written the ITN / SRN

    // 2) WebLink Inquiry API — only possible once we have an SRN, and only if the client cert is configured
    let status = "", itn = order.aesItn || "";
    const srn = order.aesFiling && order.aesFiling.srn;
    if (config.filerId && srn) {
      try {
        const r = await inquireWeblink({ fid: config.filerId, srn, env: effectiveEnv(config) });
        status = r.status || "";
        order.aesFiling.lastPolledAt = new Date();
        order.aesFiling.pollAttempts = (order.aesFiling.pollAttempts || 0) + 1;
        if (r.itn) { applyItn(order, r.itn, "manual-inquiry"); itn = r.itn; }
        else if (/reject/i.test(status)) {
          order.aesFiling.status = "rejected";
          order.aesFiling.lastError = status;
          addTimeline(order, "AES Rejected", `Inquiry: ${status} (SRN ${srn})`);
        }
        await order.save();
      } catch (e) {
        if (!/not configured/i.test(e.message)) status = `inquiry error: ${e.message}`;
      }
    }

    res.json({
      status: status || (order.aesItn ? "ITN on file" : "no ITN yet"),
      itn: order.aesItn || itn || "",
      emailScan: emailResult,
      order,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── POST /api/orders/set-counter — one-time counter reset ────────────────────
router.post("/set-counter", async (req, res) => {
  try {
    const { seq } = req.body;
    if (!seq || isNaN(Number(seq))) return res.status(400).json({ error: "seq required" });
    await Counter.findByIdAndUpdate("orderRef", { $set: { seq: Number(seq) } }, { upsert: true });
    res.json({ ok: true, seq: Number(seq), nextOrder: Number(seq) + 1 });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── POST /:id/acl-sheet-upsert — update ACL Google Sheet from DR or BL attach ──
// Called from frontend after DR generation (statusOverride = "BOOKED") or
// from blSeparator after BL attach (statusOverride = "SAILED GTE0426").
router.post("/:id/acl-sheet-upsert", express.json(), async (req, res) => {
  try {
    const { upsertAclRow } = require("../utils/aclSheet");
    const order = await Order.findById(req.params.id).lean();
    if (!order) return res.status(404).json({ error: "Order not found" });

    const { bookingNumber, vin, consignee, pol, pod, vessel, sailDate, statusOverride } = req.body;

    if ((order.shippingLine || "").toUpperCase() === "SALLAUM") {
      return res.json({ ok: true, skipped: "Sallaum orders are not tracked in the ACL sheet" });
    }

    upsertAclRow({
      bookingNumber: bookingNumber || order.bookingNumber || "",
      vin:           vin          || order.vin           || "",
      consignee:     consignee    || order.customerName  || "",
      pol:           pol          || order.pol           || "",
      pod:           pod          || order.pod           || "",
      refNumber:     order.refNumber || "",
      statusOverride: statusOverride || null,
      order: { vessel: vessel || order.vessel, voyage: req.body.voyage || order.voyage, sailDate: sailDate || order.sailDate },
    }).catch(e => console.warn("[acl-sheet-upsert]", e.message));

    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── POST /api/orders/:id/send-draft-bl — email Draft BL from Drive ────────────
router.post("/:id/send-draft-bl", express.json(), async (req, res) => {
  try {
    const { to, subject, body, driveFileId, filename } = req.body;
    if (!to || !driveFileId) return res.status(400).json({ error: "to and driveFileId are required" });

    const { downloadDriveFile } = require("../googleDrive");
    const { getGmailAccessToken } = require("../utils/gmail");
    const { google } = require("googleapis");
    const fs = require("fs");
    const os = require("os");
    const path = require("path");

    const tmpPath = path.join(os.tmpdir(), `draft-bl-send-${Date.now()}.pdf`);
    await downloadDriveFile(driveFileId, tmpPath);
    const buf = fs.readFileSync(tmpPath);
    fs.unlinkSync(tmpPath);

    const b64 = buf.toString("base64");
    const wrappedB64 = b64.match(/.{1,76}/g).join("\r\n");
    const fname = filename || "Draft-BL.pdf";
    const from = `Dor Ldor Global <${process.env.GMAIL_USER}>`;
    const boundary = "DDG_DRAFT_" + Date.now();
    const mimeLines = [
      `From: ${from}`, `To: ${to}`,
      `Subject: =?UTF-8?B?${Buffer.from(subject || fname).toString("base64")}?=`,
      `MIME-Version: 1.0`, `Content-Type: multipart/mixed; boundary="${boundary}"`,
      ``, `--${boundary}`, `Content-Type: text/plain; charset="UTF-8"`, ``,
      body || "",
      `--${boundary}`,
      `Content-Type: application/pdf; name="${fname}"`,
      `Content-Transfer-Encoding: base64`,
      `Content-Disposition: attachment; filename="${fname}"`,
      ``, wrappedB64, ``,
    ];
    // Cotonou units: the CTN goes with the Draft BL
    const order = await Order.findById(req.params.id).select("refNumber pod files").lean();
    for (const att of await require("../utils/ctnAttach").ctnAttachments(order)) {
      mimeLines.push(`--${boundary}`, `Content-Type: application/pdf; name="${att.filename}"`, `Content-Transfer-Encoding: base64`,
        `Content-Disposition: attachment; filename="${att.filename}"`, ``, att.content.match(/.{1,76}/g).join("\r\n"), ``);
    }
    mimeLines.push(`--${boundary}--`);

    const raw = Buffer.from(mimeLines.join("\r\n")).toString("base64url");
    const accessToken = await getGmailAccessToken();
    const gmail = google.gmail("v1");
    const auth = new google.auth.OAuth2();
    auth.setCredentials({ access_token: accessToken });
    await gmail.users.messages.send({ userId: "me", requestBody: { raw }, auth });

    res.json({ ok: true });
  } catch (err) {
    console.error("[send-draft-bl]", err.message);
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
module.exports.folderForStatus = folderForStatus;