require("dns").setDefaultResultOrder("ipv4first");
// Python helpers (PDF redaction / splitting) load packages installed into ./.pydeps at build time
// (scripts/install-pydeps.js) — every child python process inherits this
process.env.PYTHONPATH = [require("path").join(__dirname, ".pydeps"), process.env.PYTHONPATH]
  .filter(Boolean).join(require("path").delimiter);
const express = require("express");
const mongoose = require("mongoose");
const multer = require("multer");
const cors = require("cors");
const pdfParse = require("pdf-parse");
const XLSX = require("xlsx");
const fs = require("fs");
const path = require("path");
const os = require("os");
const { PDFDocument: PDFLibDocument, StandardFonts, rgb } = require("pdf-lib");
const nodemailer = require("nodemailer");
const pricingRoutes = require("./routes/pricing");
const scheduleRoutes = require("./routes/scheduleRoutes");
const ScheduleRow = require("./models/Schedule");
const { findVin } = require("./utils/parseOrderDocs");

require("dotenv").config();

const orderRoutes = require("./routes/orders");
const addressBookRoutes = require("./routes/addressBook");

const app = express();
const upload = multer({ storage: multer.memoryStorage() });

// CORS — if FRONTEND_ORIGIN is set (comma-separated allowed), lock to it and
// allow credentials; otherwise stay open (so a deploy without the env var set
// still works). Set FRONTEND_ORIGIN to your Vercel URL in production.
const allowedOrigins = (process.env.FRONTEND_ORIGIN || "")
  .split(",").map((s) => s.trim()).filter(Boolean);
app.use(cors(allowedOrigins.length
  ? { origin: allowedOrigins, credentials: true }
  : {}));

// Gzip API responses — the expense list is ~2 MB of JSON, ~250 KB compressed.
// PDFs / images are skipped by the library's default filter (already compressed).
app.use(require("compression")());

app.use(express.json({ limit: "50mb" }));
app.use(express.urlencoded({ extended: true, limit: "50mb" }));

// ── Health check (used by keep-alive self-ping) ──
app.get("/api/health", (req, res) => res.json({ status: "ok" }));
// Are the PDF tools the server shells out to installed? (payment-proof redaction, PDF splits)
app.get("/api/health/pdf-tools", (req, res) => {
  const py = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
  require("child_process").execFile(py, ["-c",
    "import json\nout={}\nfor m in ('pymupdf','pypdf','pdfplumber'):\n  try:\n    mod=__import__(m); out[m]=getattr(mod,'__version__',None) or getattr(mod,'VersionBind','ok')\n  except Exception as e:\n    out[m]=None\nprint(json.dumps(out))"],
    { timeout: 20000 }, (err, stdout, stderr) => {
      if (err) return res.status(500).json({ ok: false, python: py, error: (stderr || err.message).trim().split("\n").pop() });
      let mods = {};
      try { mods = JSON.parse(String(stdout).trim()); } catch {}
      res.json({ ok: !!mods.pymupdf, python: py, modules: mods });
    });
});

// ── Admin Gmail read-auth URL (open — no token needed to start the OAuth flow) ──
app.get("/api/admin/gmail-read-auth-url", (req, res) => {
  const { google } = require("googleapis");
  const client = new google.auth.OAuth2(
    process.env.GMAIL_CLIENT_ID,
    process.env.GMAIL_CLIENT_SECRET,
    "https://dock-receipt-backend.onrender.com/oauth2callback"
  );
  const url = client.generateAuthUrl({
    access_type: "offline",
    prompt:      "consent",
    state:       "purpose=read",
    // modify = read + mark read / archive (release emails get archived once forwarded)
    scope:       ["https://www.googleapis.com/auth/gmail.modify"],
  });
  res.json({ url });
});

// ── Auth: login route is open; the guard protects everything else ────────────
app.use("/api/auth", require("./routes/auth"));
app.use(require("./middleware/requireAuth"));

// ── Manual trigger: GET /api/test-new-order-alert ─────────────────────────
// Hit this URL to immediately send the undispatched-orders alert email.
// Remove or password-protect this route once you've confirmed it works.
app.get("/api/test-new-order-alert", async (req, res) => {
  try {
    const Order = require("./models/Order");
    const nodemailer = require("nodemailer");
    const orders = await Order.find({ status: "New Order" }).sort({ createdAt: 1 }).lean();
    if (!orders.length) {
      return res.json({ sent: false, message: "No New Order vehicles found — nothing to send." });
    }
    const testMailer = nodemailer.createTransport({
      host: "smtp.gmail.com",
      port: 587,
      family: 4,
      secure: false,
      auth: { user: process.env.GMAIL_USER, pass: process.env.GMAIL_PASS },
    });
    const rows = orders.map(o => {
      const ymm  = [o.year, o.make, o.model].filter(Boolean).join(" ") || "—";
      const vin  = o.vin || "—";
      const ref  = o.refNumber || "—";
      const days = Math.floor((Date.now() - new Date(o.createdAt)) / 86400000);
      return `<tr>
        <td style="padding:6px 10px;border-bottom:1px solid #eee">${ref}</td>
        <td style="padding:6px 10px;border-bottom:1px solid #eee">${o.customerName || "—"}</td>
        <td style="padding:6px 10px;border-bottom:1px solid #eee">${ymm}</td>
        <td style="padding:6px 10px;border-bottom:1px solid #eee">${vin}</td>
        <td style="padding:6px 10px;border-bottom:1px solid #eee;text-align:center">${days}d</td>
      </tr>`;
    }).join("");
    const html = `
      <h2 style="font-family:sans-serif;color:#c0392b">⚠️ ${orders.length} Vehicle(s) Not Yet Dispatched</h2>
      <p style="font-family:sans-serif"><em>(TEST EMAIL — sent manually)</em></p>
      <table style="border-collapse:collapse;font-family:sans-serif;font-size:14px;width:100%">
        <thead>
          <tr style="background:#f4f4f4">
            <th style="padding:8px 10px;text-align:left">Ref #</th>
            <th style="padding:8px 10px;text-align:left">Customer</th>
            <th style="padding:8px 10px;text-align:left">Vehicle</th>
            <th style="padding:8px 10px;text-align:left">VIN</th>
            <th style="padding:8px 10px;text-align:center">Age</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    `;
    await testMailer.sendMail({
      from: process.env.GMAIL_USER,
      to:   process.env.ALERT_EMAIL || process.env.GMAIL_USER,
      subject: `[TEST] ${orders.length} Undispatched Order(s) — ${new Date().toLocaleDateString()}`,
      html,
    });
    res.json({ sent: true, count: orders.length, to: process.env.ALERT_EMAIL || process.env.GMAIL_USER });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ── Google Drive file proxy — streams file directly to browser (enables copy/paste in PDF viewer) ──
app.get("/api/drive-proxy/:fileId", async (req, res) => {
  try {
    const { drive } = require("./googleDrive");
    const { fileId } = req.params;
    // Get file metadata for mime type + name
    const meta = await drive.files.get({ fileId, fields: "name,mimeType" });
    const mime = meta.data.mimeType || "application/pdf";
    const name = meta.data.name || "document";
    // Stream file content
    const file = await drive.files.get({ fileId, alt: "media" }, { responseType: "stream" });
    res.setHeader("Content-Type", mime);
    res.setHeader("Content-Disposition", `inline; filename="${name}"`);
    res.setHeader("Cache-Control", "private, max-age=300");
    file.data.pipe(res);
  } catch (err) {
    console.error("[drive-proxy] error:", err.message);
    res.status(500).json({ error: "Failed to proxy Drive file" });
  }
});
// ── Morning ops digest: preview it in the browser, or send it now ──
app.get("/api/digest", async (req, res) => {
  try {
    const { buildDigest, digestHtml, digestSubject, appUrl } = require("./services/opsDigest");
    const d = await buildDigest();
    if (req.query.format === "json") return res.json({ subject: digestSubject(d), ...d });
    res.type("html").send(`<!doctype html><meta charset="utf-8"><title>${digestSubject(d)}</title><body style="margin:24px">${digestHtml(d, appUrl())}</body>`);
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post("/api/digest/send", async (req, res) => {
  try { res.json(await require("./services/opsDigest").sendDigest()); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
app.use("/api/pricing", pricingRoutes);
app.use("/api/schedule", scheduleRoutes);

// API ROUTES
app.use("/api/orders", orderRoutes);
app.use("/api/orders", require("./routes/cdListing"));
app.use("/api/address-book", addressBookRoutes);
app.use("/api/aes-config", require("./routes/aesConfig"));
app.use("/api/aes", require("./routes/aesReturn"));
app.use("/api/customers", require("./routes/customers"));
app.use("/api/reports",   require("./routes/reports"));
// ── Parse dispatch PDF from order docs (must be before the expenses router) ──
app.post("/api/expenses/parse-dispatch-url", async (req, res) => {
  try {
    const { url, filename, orderRef, orderId } = req.body;
    if (!url) return res.status(400).json({ error: "url required" });

    let buffer;
    const parsedUrl = new URL(url);
    if (parsedUrl.hostname === "localhost" || parsedUrl.hostname === "127.0.0.1") {
      // Local file
      const baseUploads = path.join(__dirname, "uploads");
      const parts = parsedUrl.pathname.replace(/^\/uploads\//, "").split("/").map(decodeURIComponent);
      const filePath = path.join(baseUploads, ...parts);
      if (!fs.existsSync(filePath)) return res.status(404).json({ error: "File not found: " + filePath });
      buffer = fs.readFileSync(filePath);
    } else {
      // Google Drive file — extract fileId from URL
      const driveMatch = url.match(/\/d\/([a-zA-Z0-9_-]+)/);
      if (!driveMatch) return res.status(400).json({ error: "Could not parse Drive file ID from URL" });
      const fileId = driveMatch[1];
      const { downloadDriveFile } = require("./googleDrive");
      const tmpPath = path.join(__dirname, "uploads/receipts", `tmp-${Date.now()}.pdf`);
      if (!fs.existsSync(path.join(__dirname, "uploads/receipts"))) fs.mkdirSync(path.join(__dirname, "uploads/receipts"), { recursive: true });
      await downloadDriveFile(fileId, tmpPath);
      buffer = fs.readFileSync(tmpPath);
      fs.unlinkSync(tmpPath);
    }
    const data = await pdfParse(buffer);
    const text = data.text;

    // Regex-based extraction from dispatch sheet text
    const vin          = findVin(text);

    // YMM — labeled field; strip VIN and everything after it
    const ymmRaw       = text.match(/Vehicle Year\/Make\/Model\s*\n([^\n]+)/i);
    const ymm          = ymmRaw ? ymmRaw[1].replace(/\s+[A-HJ-NPR-Z0-9]{17}.*/, "").trim() : "";

    // Total Price
    const totalMatch   = text.match(/Total Price[\s\S]{0,30}?\$\s*([\d,]+(?:\.\d{2})?)/i)
                      || text.match(/\$\s*([\d,]+(?:\.\d{2})?)/);
    const total        = totalMatch ? parseFloat(totalMatch[1].replace(/,/g, "")) : 0;

    // Load ID — full string e.g. "14086/61646876 PORT"
    const loadIdMatch  = text.match(/Load ID\s*\n([^\n]+)/i)
                      || text.match(/Dispatch Sheet Load ([^\n]+?)(?:\s+Page)/i);
    const loadId       = loadIdMatch ? loadIdMatch[1].trim() : "";

    // Dispatch date
    const dateMatch    = text.match(/Dispatch Date\s*\n(\d{2}\/\d{2}\/\d{4})/i)
                      || text.match(/(\d{2}\/\d{2}\/\d{4})/);
    const dispatchDate = dateMatch ? dateMatch[1].trim() : "";

    // Carrier — Central Dispatch merges shipper+carrier on one line:
    // "Dor L'Dor Global LLC [Our Contact] [Carrier Company] [Carrier Contact]"
    // After our company + 1–3 word contact name, capture carrier name up to LLC/Inc/etc.
    // pdf-parse puts each label on its own line, value on the next line
    const carrierM = text.match(/^Carrier\s*\n([^\n]+)/m);
    const carrier  = carrierM ? carrierM[1].trim() : "";

    // Origin — "Origin" line, then city line, then auction name line
    const originM  = text.match(/^Origin\s*\n([^\n]+)\n([^\n]+)/m);
    const origin   = originM ? (originM[1].replace(/-\s*$/, "").trim() + " " + originM[2].trim()).trim() : "";
    // Upload dispatch PDF to Google Drive instead of local disk
    const { uploadBufferToDrive, getOrCreateFolder } = require("./googleDrive");
    let billFileName = "", billDriveId = "", billDriveUrl = "";
    try {
      const folderId = await getOrCreateFolder("DDG Expenses", "root");
      const savedName = `${Date.now()}-dispatch.pdf`;
      const driveFile = await uploadBufferToDrive(buffer, savedName, "application/pdf", folderId);
      billFileName = driveFile.name;
      billDriveId  = driveFile.id;
      billDriveUrl = driveFile.webViewLink;
    } catch (e) { console.warn("Drive upload failed:", e.message); }

    const Order = require("./models/Order");
    let matchedOrder = null;
    if (orderId) matchedOrder = await Order.findById(orderId).select("refNumber _id").lean().catch(() => null);
    const row = { vin, ymm, total, loadId, dispatchDate, origin, carrier,
      vendor: carrier,
      billFileName, billDriveId, billDriveUrl, billMime: "application/pdf",
      orderId: matchedOrder?._id || orderId || null,
      orderRef: matchedOrder?.refNumber || orderRef || "",
      matched: !!(matchedOrder || orderId),
      notes: loadId ? `Load ID: ${loadId}` : "" };
    res.json([row]);
  } catch (err) {
    console.error("parse-dispatch-url error:", err);
    res.status(500).json({ error: err.message });
  }
});

app.use("/api/expenses", require("./routes/expenses"));
app.use("/api/vendors",  require("./routes/vendors"));
app.use("/api/invoices", require("./routes/invoices"));
app.use("/api/releases", require("./routes/releases"));
app.use("/api/claude",   require("./routes/claude"));
app.use("/api/bl-separator", require("./routes/blSeparator"));
app.use("/api/container-loads", require("./routes/containerLoads"));
app.use("/api/email-orders",   require("./routes/emailOrders"));

// ── OAuth2 callback — exchanges code for refresh token with Gmail scope ───────
app.get("/oauth2callback", async (req, res) => {
  const { code } = req.query;
  if (!code) return res.status(400).send("Missing code");
  try {
    const { google } = require("googleapis");
    const REDIRECT_URI = "https://dock-receipt-backend.onrender.com/oauth2callback";
    const client = new google.auth.OAuth2(
      process.env.GMAIL_CLIENT_ID,
      process.env.GMAIL_CLIENT_SECRET,
      REDIRECT_URI
    );
    const { tokens } = await client.getToken(code);
    const state   = req.query.state || "";
    const purpose = state.includes("purpose=read") ? "read" : "send";
    const envKey  = purpose === "read" ? "GMAIL_READ_REFRESH_TOKEN" : "GMAIL_OAUTH_REFRESH_TOKEN";
    console.log(`=== NEW REFRESH TOKEN — add as ${envKey} in Render ===`);
    console.log(tokens.refresh_token || "(no new refresh token — reuse existing)");
    console.log("=== END TOKEN ===");
    res.send(`
      <h2>✅ Authorization successful!</h2>
      <p>Gmail access granted. Copy the refresh token from your Render logs and add it as <code>${envKey}</code> in Render environment variables.</p>
      ${tokens.refresh_token ? `<p><strong>New refresh token (also in Render logs):</strong><br><code style="word-break:break-all">${tokens.refresh_token}</code></p>` : "<p>No new refresh token returned — your existing token may already work.</p>"}
      <p>You can close this tab.</p>
    `);
  } catch (e) {
    res.status(500).send(`Error: ${e.message}`);
  }
});

// ── Start Copart email poller ──────────────────────────────────────────────────
// Set COPART_POLLER=off in the environment to disable (e.g. while not using
// the Email Pickups feature yet) without a code change.
if (process.env.GMAIL_OAUTH_REFRESH_TOKEN && process.env.COPART_POLLER !== "off") {
  const { startPoller } = require("./services/copartPoller");
  startPoller();
}

// ── Pickup bot: creates orders from the office's pickup requests (live server only) ──
if (process.env.RENDER && process.env.PICKUP_BOT !== "off" &&
    (process.env.GMAIL_READ_REFRESH_TOKEN || process.env.GMAIL_OAUTH_REFRESH_TOKEN)) {
  require("./services/pickupBot").startPickupBot();
}

// ── Central Dispatch: confirm the keys sign in (live server only) ──
if (process.env.RENDER && process.env.CD_CLIENT_ID) {
  require("./services/cdSignInCheck").checkCdSignIn();
}

// ── Dispatch sheets: file the signed sheet when a carrier accepts a load (live server only) ──
if (process.env.RENDER && process.env.DISPATCH_SHEETS !== "off" &&
    process.env.GMAIL_READ_REFRESH_TOKEN && process.env.CD_CLIENT_ID) {
  require("./services/dispatchSheets").startDispatchSheets();
}

// ── Carrier "picked up" / "delivered" emails → order status (live server only) ──
if (process.env.RENDER && process.env.CD_STATUS !== "off" && process.env.GMAIL_READ_REFRESH_TOKEN) {
  require("./services/pickupDelivery").startPickupDelivery();
}

// ── Title rejection bot: "SHIPPER NOT LAST USPPI" → reply with the exporter's POA (live server only) ──
if (process.env.RENDER && process.env.TITLE_REJECTION_BOT !== "off" && process.env.GMAIL_READ_REFRESH_TOKEN) {
  require("./services/titleRejectionBot").startTitleRejectionBot();
}

// ── Title photo bot: "<ref> title" emails → files go on the order, email archived (live server only) ──
if (process.env.RENDER && process.env.TITLE_PHOTO_BOT !== "off" && process.env.GMAIL_READ_REFRESH_TOKEN) {
  require("./services/titlePhotoBot").startTitlePhotoBot();
}

// ── Stamped DR bot: truckers' stamped dock receipts → filed on the order + trucker bill made (live server only) ──
if (process.env.RENDER && process.env.STAMPED_DR_BOT === "on" && process.env.GMAIL_READ_REFRESH_TOKEN) {
  require("./services/stampedDrBot").startStampedDrBot();
}

// ── Draft BL bot: Sallaum/ACL draft BL emails → BL separator files each one on its order + emails the customer (live server only) ──
if (process.env.RENDER && process.env.DRAFT_BL_BOT !== "off" && process.env.GMAIL_READ_REFRESH_TOKEN) {
  require("./services/draftBlBot").startDraftBlBot();
}

// ── Missing docs bot: the lines' missing-title lists → email of what's sent vs waiting (live server only) ──
if (process.env.RENDER && process.env.MISSING_DOCS_BOT !== "off" && process.env.GMAIL_READ_REFRESH_TOKEN) {
  require("./services/missingDocsBot").startMissingDocsBot();
}

// ── Start AES ITN poller (pulls ITNs back via the WebLink Inquiry API) ─────────
if (process.env.AES_ITN_POLLER === "on") {
  const { startAesItnPoller } = require("./services/aesItnPoller");
  startAesItnPoller();
}

// ── Start AES confirmation-email poller (reads the ITN out of CBP's email) ─────
if (process.env.GMAIL_OAUTH_REFRESH_TOKEN && process.env.AES_EMAIL_POLLER !== "off") {
  const { startAesEmailPoller } = require("./services/aesEmailPoller");
  startAesEmailPoller();
}

// ── POST /api/customer-statement  — generate a customer statement PDF ─────────
app.post("/api/customer-statement", async (req, res) => {
  try {
    const { customerName } = req.body;
    if (!customerName) return res.status(400).json({ error: "customerName required" });

    const Order   = require("./models/Order");
    const Invoice = require("./models/Invoice");
    const orders = await Order.find({
      customerName: { $regex: `^${customerName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, $options: "i" }
    }).sort({ createdAt: -1 }).lean();

    // Fetch invoices for this customer's orders — only invoiced amounts count as "owed"
    const orderIds = orders.map(o => String(o._id));
    const invoices = await Invoice.find({ orderId: { $in: orderIds } }).lean();
    const invoiceByOrder = {};
    for (const inv of invoices) {
      const oid = String(inv.orderId);
      if (!invoiceByOrder[oid]) invoiceByOrder[oid] = [];
      invoiceByOrder[oid].push(inv);
    }

    const { PDFDocument: PDFLib, StandardFonts, rgb } = require("pdf-lib");
    const pdfDoc = await PDFLib.create();
    const fontB  = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
    const fontR  = await pdfDoc.embedFont(StandardFonts.Helvetica);

    const W = 612, H = 792;
    const margin = 48;
    let page = pdfDoc.addPage([W, H]);
    let y = H - margin;

    // pdf-lib standard fonts only support WinAnsi — strip anything outside that range
    const safe  = (txt) => String(txt).replace(/[^\x00-\xFF]/g, "?");
    const line  = (txt, x, yy, size, font, color) =>
      page.drawText(safe(txt), { x, y: yy, size, font: font || fontR, color: color || rgb(0.1,0.1,0.1) });
    const rule  = (yy, thick) =>
      page.drawLine({ start:{x:margin,y:yy}, end:{x:W-margin,y:yy}, thickness: thick||0.5, color: rgb(0.7,0.7,0.7) });
    const newPageIfNeeded = (needed) => {
      if (y - needed < margin) {
        page = pdfDoc.addPage([W, H]);
        y = H - margin;
        return true;
      }
      return false;
    };

    // ── Header ────────────────────────────────────────────────────────────────
    line("DDG GLOBAL LOGISTICS", margin, y, 18, fontB, rgb(0.08,0.38,0.72));
    y -= 22;
    line("CUSTOMER STATEMENT", margin, y, 13, fontR, rgb(0.4,0.4,0.4));
    y -= 14;
    line(`Generated: ${new Date().toLocaleDateString("en-US",{month:"long",day:"numeric",year:"numeric"})}`, margin, y, 10, fontR, rgb(0.5,0.5,0.5));
    y -= 24;
    rule(y, 1.5);
    y -= 18;

    // ── Customer ──────────────────────────────────────────────────────────────
    line("CUSTOMER", margin, y, 9, fontB, rgb(0.4,0.4,0.4));
    y -= 14;
    line(customerName, margin, y, 14, fontB);
    y -= 30;

    // ── Summary totals ────────────────────────────────────────────────────────
    const fmt = (n) => `$${Number(n).toLocaleString("en-US",{minimumFractionDigits:2,maximumFractionDigits:2})}`;
    // Only count invoiced amounts — orders without an invoice show $0
    const invoicedTotal = (o) => {
      const invs = invoiceByOrder[String(o._id)] || [];
      return invs.reduce((s, inv) => s + Number(inv.total || 0), 0);
    };
    const isPaid = (o) => {
      const invs = invoiceByOrder[String(o._id)] || [];
      return invs.length > 0 && invs.every(inv => inv.status === "paid");
    };

    const totalBilled = orders.reduce((s, o) => s + invoicedTotal(o), 0);
    const totalPaid   = orders.filter(o => isPaid(o)).reduce((s, o) => s + invoicedTotal(o), 0);
    const stillOwed   = totalBilled - totalPaid;

    // Four summary boxes across the page
    const boxW = 120, boxH = 36, boxY = y - boxH;
    const boxes = [
      { label: "Total Orders",  value: String(orders.length),  col: margin },
      { label: "Total Billed",  value: fmt(totalBilled),        col: margin + 130 },
      { label: "Total Paid",    value: fmt(totalPaid),          col: margin + 280 },
      { label: "Still Owed",    value: fmt(stillOwed),          col: margin + 420 },
    ];
    boxes.forEach(b => {
      page.drawRectangle({ x: b.col, y: boxY, width: boxW, height: boxH,
        borderColor: rgb(0.8,0.8,0.8), borderWidth: 0.5, color: rgb(0.96,0.97,0.99) });
      line(b.label, b.col + 6, boxY + boxH - 11, 7, fontR, rgb(0.45,0.45,0.45));
      const valColor = b.label === "Still Owed" && stillOwed > 0 ? rgb(0.85,0.2,0.2)
                     : b.label === "Total Paid"  && totalPaid > 0 ? rgb(0.1,0.6,0.3)
                     : rgb(0.08,0.15,0.35);
      line(b.value, b.col + 6, boxY + 7, 10, fontB, valColor);
    });
    y = boxY - 18;
    rule(y);
    y -= 16;

    // ── Column headers ────────────────────────────────────────────────────────
    // cols: Ref | Vehicle + VIN | Route | Status | Age | Total
    const cols = [48, 100, 255, 355, 450, 495];
    const hdr  = ["Ref", "Vehicle / VIN", "Route", "Status", "Age", "Total"];
    hdr.forEach((h, i) => line(h, cols[i], y, 9, fontB, rgb(0.4,0.4,0.4)));
    y -= 6;
    rule(y, 0.5);
    y -= 16;

    // ── Rows ──────────────────────────────────────────────────────────────────
    for (const o of orders) {
      newPageIfNeeded(18);
      const ymm      = [o.year, o.make, o.model].filter(Boolean).join(" ").slice(0, 18) || "-";
      const vin6     = o.vin ? `  ...${o.vin.slice(-6).toUpperCase()}` : "";
      const vehicle  = safe(`${ymm}${vin6}`).slice(0, 28);
      const pol      = safe((o.pol || "?").slice(0, 9));
      const pod      = safe((o.pod || "?").slice(0, 9));
      const route    = `${pol} > ${pod}`;
      const rowAmt   = invoicedTotal(o);
      const ageDays  = Math.floor((Date.now() - new Date(o.createdAt)) / 86400000);
      const ageLabel = ageDays === 0 ? "Today" : `${ageDays}d`;
      const ageClr   = ageDays <= 30 ? rgb(0.15,0.7,0.4) : ageDays <= 60 ? rgb(0.9,0.55,0.1) : rgb(0.85,0.2,0.2);

      line(safe(o.refNumber || "-"),   cols[0], y, 10, fontR, rgb(0.08,0.38,0.72));
      line(vehicle,                    cols[1], y, 8.5, fontR);
      line(route,                      cols[2], y, 9,  fontR);
      line(safe(o.status || "-"),      cols[3], y, 9,  fontR, rgb(0.3,0.3,0.3));
      line(ageLabel,                   cols[4], y, 9,  fontR, ageClr);
      line(rowAmt ? fmt(rowAmt) : "-", cols[5], y, 9,  fontB);

      y -= 18;
      if (y < margin + 30) {
        page = pdfDoc.addPage([W, H]);
        y = H - margin;
      }
    }

    y -= 8;
    rule(y);
    y -= 14;
    line("DDG Global Logistics  |  This statement is for reference only.",
      margin, y, 8, fontR, rgb(0.55,0.55,0.55));

    const pdfBytes = await pdfDoc.save();
    const safeName = customerName.replace(/[^a-zA-Z0-9\s]/g, "").trim().replace(/\s+/g, "-");
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="Statement-${safeName}.pdf"`);
    res.send(Buffer.from(pdfBytes));
  } catch (err) {
    console.error("Statement error:", err);
    res.status(500).json({ error: "Failed to generate statement" });
  }
});

app.get("/api/address-book-test", (req, res) => {
  res.json({ success: true, message: "Address book test works" });
});

app.get("/", (req, res) => {
  res.send("DDG OPS Backend Running");
});

// ================= EXISTING DR GENERATOR / SCHEDULE SETUP =================

const schedulesDir = path.join(__dirname, "saved-schedules");
const masterSchedulePath = path.join(schedulesDir, "master-schedule.xlsx");

const shipmentSchema = new mongoose.Schema({}, { strict: false, timestamps: true });
const Shipment = mongoose.model("Shipment", shipmentSchema);

if (!fs.existsSync(schedulesDir)) fs.mkdirSync(schedulesDir);

// ── Local uploads directory (replaces Google Drive file storage) ──────────────
const uploadsDir = path.join(__dirname, "uploads");
if (!fs.existsSync(uploadsDir)) fs.mkdirSync(uploadsDir);
app.use("/uploads", express.static(uploadsDir));

// ================= HELPERS =================

function clean(v) {
  return (v || "").toString().replace(/\s+/g, " ").trim();
}

function cleanUpper(v) {
  return clean(v).toUpperCase();
}

function normalizePort(v) {
  const u = cleanUpper(v);

  if (u.includes("BALTIMORE")) return "BALTIMORE";
  if (u.includes("TRADEPOINT")) return "BALTIMORE";
  if (u.includes("SOUTH LOCUST")) return "BALTIMORE";
  if (u.includes("JACKSONVILLE") || u.includes("JAX")) return "JACKSONVILLE";
  if (u.includes("FREEPORT")) return "FREEPORT";
  if (u.includes("WILMINGTON")) return "WILMINGTON";
  if (u.includes("PROVIDENCE") || u.includes("DAVISVILLE") || u.includes("NORAD")) return "PROVIDENCE";
  if (u.includes("BRUNSWICK")) return "BRUNSWICK";

  if (u.includes("LAGOS")) return "LAGOS";
  if (u.includes("TEMA")) return "TEMA";
  if (u.includes("COTONOU")) return "COTONOU";
  if (u.includes("LOME")) return "LOME";

  return u;
}

async function saveShipment(data) {
  const referenceNumber = clean(data.referenceNumber);
  const vin = cleanUpper(data.vin);

  if (!referenceNumber && !vin) return;

  const filter = referenceNumber ? { referenceNumber } : { vin };

  await Shipment.findOneAndUpdate(
    filter,
    {
      $set: {
        ...data,
        referenceNumber,
        vin,
        updatedAt: new Date(),
      },
      $setOnInsert: {
        createdAt: new Date(),
      },
    },
    {
      upsert: true,
      new: true,
    }
  );
}

// ================= SCHEDULE =================

function readScheduleExcel(buffer) {
  const wb = XLSX.read(buffer, { type: "buffer" });
  let rows = [];

  wb.SheetNames.forEach((name) => {
    rows.push(...XLSX.utils.sheet_to_json(wb.Sheets[name]));
  });

  return rows;
}


// ================= ROUTES =================

app.get("/schedule-status", (req, res) => {
  try {
    if (!fs.existsSync(masterSchedulePath)) {
      return res.json({
        saved: false,
      });
    }

    const stats = fs.statSync(masterSchedulePath);

    const workbook = XLSX.readFile(masterSchedulePath);
    const sheet = workbook.Sheets[workbook.SheetNames[0]];
    const rows = XLSX.utils.sheet_to_json(sheet);

    res.json({
      saved: true,
      fileName: path.basename(masterSchedulePath),
      updatedAt: stats.mtime,
      rows: rows.length,
    });
  } catch (err) {
    console.error(err);

    res.json({
      saved: false,
    });
  }
});   

app.post("/save-schedule", upload.single("schedule"), (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: "No schedule uploaded" });

    fs.writeFileSync(masterSchedulePath, req.file.buffer);
    const rows = readScheduleExcel(req.file.buffer);

    res.json({
      message: "Vessel schedule saved successfully",
      rows: rows.length,
    });
  } catch (err) {
    console.error("SAVE SCHEDULE ERROR:", err);
    res.status(500).json({ error: err.message });
  }
});

app.post("/upload", upload.any(), async (req, res) => {
  try {
    const aesFile = req.files.find((f) => f.fieldname === "aes");
    const dispatchFile = req.files.find((f) => f.fieldname === "dispatch");

    if (!aesFile) return res.status(400).json({ error: "No AES file uploaded" });

    const aesText = (await pdfParse(aesFile.buffer)).text;
    const dispatchText = dispatchFile ? (await pdfParse(dispatchFile.buffer)).text : "";

    // Use the same improved parser as the Orders upload flow
    const { parseAES: parseAESFromDocs, parseDispatch: parseDispatchFromDocs } = require("./utils/parseOrderDocs");
    const aesTmp  = path.join(os.tmpdir(), `aes-dr-${Date.now()}.pdf`);
    fs.writeFileSync(aesTmp, aesFile.buffer);
    const aesData = await parseAESFromDocs(aesTmp).finally(() => fs.unlink(aesTmp, () => {}));

    let dispatchData = {};
    if (dispatchFile) {
      const dispTmp = path.join(os.tmpdir(), `dis-dr-${Date.now()}.pdf`);
      fs.writeFileSync(dispTmp, dispatchFile.buffer);
      dispatchData = await parseDispatchFromDocs(dispTmp).finally(() => fs.unlink(dispTmp, () => {}));
    }

    const forcedAesWeightMatch = aesText
      .toUpperCase()
      .replace(/\s+/g, " ")
      .match(/\b1\s+NO\s+(\d{3,6})\s+VERIFY:/);

    const forcedAesWeightKgs = forcedAesWeightMatch ? forcedAesWeightMatch[1] : "";

    // Look up schedule from MongoDB ScheduleRow — same source as Orders page
    let match = null;
    let matchReason = "";       // human-readable "why" for the DR page
    let scheduleUpdatedAt = null;
    {
      const vUpper = cleanUpper(aesData.vessel).split(" V:")[0].trim();
      const polNorm = normalizePort(aesData.portOfLoading);
      const podNorm = normalizePort(aesData.portOfDischarge);
      const vClean = vUpper.replace(/^(M\/V|MV|SS|MS)\s+/i, "").split(" V:")[0].trim();
      const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const vesselWords = vClean.split(/\s+/).filter(w => w.length > 3);
      const vesselSearchWord = vesselWords[vesselWords.length - 1] || vClean;

      // PROVIDENCE and DAVISVILLE are the same port — search both
      const polAliases = polNorm === "PROVIDENCE"
        ? { $in: ["PROVIDENCE", "DAVISVILLE"] }
        : polNorm;

      // Carrier expected from the booking prefix — so route-only fallback
      // can't grab a row from the wrong carrier.
      const bk = cleanUpper(aesData.bookingNumber);
      const expectedCarrier = bk.startsWith("SLSE") || bk.startsWith("SLS") ? "SALLAUM"
        : bk.startsWith("ACL") || bk.startsWith("GLL") ? "ACL" : null;
      const carrierFilter = expectedCarrier ? { carrier: expectedCarrier } : {};

      // How fresh is the schedule for that carrier?
      const freshRow = await ScheduleRow.findOne(expectedCarrier ? { carrier: expectedCarrier } : {}).sort({ updatedAt: -1 });
      scheduleUpdatedAt = freshRow?.updatedAt || null;

      // 1. Exact vessel name
      let dbMatch = await ScheduleRow.findOne({
        ...carrierFilter,
        vessel: { $regex: `^${esc(vClean)}$`, $options: "i" },
        pol: polAliases, pod: podNorm,
      });
      if (dbMatch) matchReason = "matched vessel name exactly";
      // 2. Last-word vessel match (e.g. "AMSTERDAM" finds "RCC AMSTERDAM")
      if (!dbMatch) {
        dbMatch = await ScheduleRow.findOne({
          ...carrierFilter,
          vessel: { $regex: esc(vesselSearchWord), $options: "i" },
          pol: polAliases, pod: podNorm,
        });
        if (dbMatch) matchReason = `matched on "${vesselSearchWord}"`;
      }
      // 3. Route-only fallback (vessel stored as a voyage code, or a slight
      //    name mismatch) — same carrier + POL + POD, most recent. Only when
      //    exactly ONE such route exists, so it can't silently pick a wrong
      //    voyage from several options.
      if (!dbMatch) {
        const routeRows = await ScheduleRow.find({ ...carrierFilter, pol: polAliases, pod: podNorm }).sort({ updatedAt: -1 });
        if (routeRows.length === 1) {
          dbMatch = routeRows[0];
          matchReason = `matched on route only (${polNorm}→${podNorm}) — vessel name "${vClean}" not found`;
        }
      }

      if (dbMatch) {
        match = {
          voyage:      dbMatch.voyage,
          cutoffDate:  dbMatch.cutoffDate,
          sailDate:    dbMatch.sailDate,
          arrivalDate: dbMatch.arrivalDate,
          carrier:     dbMatch.carrier,
        };
        console.log(`[schedule] ${matchReason}: ${dbMatch.carrier} ${dbMatch.vessel} ${dbMatch.voyage} for ${vClean} ${polNorm}→${podNorm}`);
      } else {
        // Explain the miss for the DR page
        const anyForCarrier = expectedCarrier
          ? await ScheduleRow.countDocuments({ carrier: expectedCarrier })
          : await ScheduleRow.estimatedDocumentCount();
        const anyForRoute = await ScheduleRow.countDocuments({ ...carrierFilter, pol: polAliases, pod: podNorm });
        if (!anyForCarrier) {
          matchReason = expectedCarrier
            ? `${expectedCarrier} schedule is not loaded — upload it on the Vessel Schedule page`
            : `no vessel schedule is loaded`;
        } else if (!anyForRoute) {
          matchReason = `no ${expectedCarrier || ""} sailing on file for ${polNorm}→${podNorm}${scheduleUpdatedAt ? ` (schedule last updated ${new Date(scheduleUpdatedAt).toLocaleDateString("en-US")})` : ""}`;
        } else {
          matchReason = `"${vClean}" not found in the ${expectedCarrier || ""} schedule for ${polNorm}→${podNorm} — check the vessel name or re-upload the schedule${scheduleUpdatedAt ? ` (last updated ${new Date(scheduleUpdatedAt).toLocaleDateString("en-US")})` : ""}`;
        }
        console.log(`[schedule] NO MATCH — ${matchReason}`);
      }
    }

    // Known terminal addresses keyed by carrier+POL
    const TERMINAL_ADDRESSES = {
      "SALLAUM|PROVIDENCE": { deliveryName: "SALLAUM – PROVIDENCE (DAVISVILLE)", deliveryAddress: "1 DAVISVILLE ROAD", deliveryCity: "NORTH KINGSTOWN", deliveryState: "RI", deliveryZip: "02852" },
      "SALLAUM|DAVISVILLE": { deliveryName: "SALLAUM – PROVIDENCE (DAVISVILLE)", deliveryAddress: "1 DAVISVILLE ROAD", deliveryCity: "NORTH KINGSTOWN", deliveryState: "RI", deliveryZip: "02852" },
      "ACL|PROVIDENCE":     { deliveryName: "ACL PROVIDENCE",  deliveryAddress: "35 TERMINAL ROAD", deliveryCity: "PROVIDENCE", deliveryState: "RI", deliveryZip: "02905" },
      "ACL|DAVISVILLE":     { deliveryName: "ACL PROVIDENCE",  deliveryAddress: "35 TERMINAL ROAD", deliveryCity: "PROVIDENCE", deliveryState: "RI", deliveryZip: "02905" },
      "SALLAUM|BALTIMORE":  { deliveryName: "SALLAUM – BALTIMORE (VEHICLES)", deliveryAddress: "2001 BROENING HWY", deliveryCity: "BALTIMORE", deliveryState: "MD", deliveryZip: "21224" },
      "ACL|BALTIMORE":      { deliveryName: "ACL – BALTIMORE", deliveryAddress: "2001 BROENING HWY", deliveryCity: "BALTIMORE", deliveryState: "MD", deliveryZip: "21224" },
    };

    let polDisplay = aesData.portOfLoading;

    if (
      aesData.bookingNumber.startsWith("SLSE") &&
      normalizePort(aesData.portOfLoading) === "PROVIDENCE"
    ) {
      polDisplay = "DAVISVILLE";
    }

    // Determine shipping line — prefer schedule match carrier, fall back to booking prefix
    const bookingUpper = cleanUpper(aesData.bookingNumber);
    let shippingLine = "";
    if (match && match.carrier) {
      shippingLine = match.carrier === "ACL" ? "ACL" : "SALLAUM LINES";
    } else if (bookingUpper.startsWith("SLSE") || bookingUpper.startsWith("SLS")) {
      shippingLine = "SALLAUM LINES";
    } else if (bookingUpper.startsWith("ACL") || bookingUpper.startsWith("GLL")) {
      shippingLine = "ACL";
    }

    // Override delivery (RETURN) address with the correct terminal based on carrier + POL
    const carrierKey = match?.carrier || (shippingLine === "ACL" ? "ACL" : shippingLine === "SALLAUM LINES" ? "SALLAUM" : "");
    const polKey = normalizePort(aesData.portOfLoading);
    const terminalOverride = carrierKey ? TERMINAL_ADDRESSES[`${carrierKey}|${polKey}`] : null;

    const output = {
      ...aesData,
      portOfLoading: polDisplay,
      ...dispatchData,
      ...(terminalOverride || {}), // correct terminal address overrides dispatch-parsed delivery
      vin: aesData.vin || dispatchData.dispatchVin || "",
      weightKgs: forcedAesWeightKgs || aesData.weightKgs || dispatchData.dispatchWeightKgs || "",
      voyage:      match ? (match.voyage      || "") : "",
      cutoffDate:  match ? (match.cutoffDate  || "") : "",
      sailDate:    match ? (match.sailDate    || "") : "",
      arrivalDate: match ? (match.arrivalDate || "") : "",
      shippingLine,
      scheduleMatchFound: match ? "YES" : "NO",
      scheduleMatchReason: matchReason,
      scheduleUpdatedAt,
    };

    await saveShipment(output);

    res.json(output);
  } catch (err) {
    console.error("UPLOAD ERROR:", err);
    res.status(500).json({ error: err.message });
  }
});

// ================= SEARCH SHIPMENTS =================

app.get("/search", async (req, res) => {
  try {
    const q = cleanUpper(req.query.q || "");

    const results = await Shipment.find({
      $or: [
        { vin: { $regex: q, $options: "i" } },
        { referenceNumber: { $regex: q, $options: "i" } },
      ],
    })
      .sort({ updatedAt: -1, createdAt: -1 })
      .limit(20);

    res.json(results);
  } catch (err) {
    console.error("SEARCH ERROR:", err);
    res.status(500).json({ error: err.message });
  }
});

app.get("/db-test", async (req, res) => {
  res.json({
    mongoState: mongoose.connection.readyState,
    states: {
      0: "disconnected",
      1: "connected",
      2: "connecting",
      3: "disconnecting",
    },
  });
});

// ================= PDF GENERATOR =================

app.post("/generate-pdf", async (req, res) => {
  try {
    const d = req.body || {};

    const templatePath = path.join(__dirname, "template.pdf");
    const templateBytes = fs.readFileSync(templatePath);

    const pdfDoc = await PDFLibDocument.load(templateBytes);
    const page = pdfDoc.getPages()[0];
    const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
    const bold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

    const { height } = page.getSize();


    function y(topY) {
      return height - topY;
    }

    function text(value, x, topY, size = 8.5, useBold = false) {
      page.drawText((value || "").toString(), {
        x,
        y: y(topY),
        size,
        font: useBold ? bold : font,
      });
    }

    const kg = Number(d.weightKgs || 0);
    const lbs = kg ? Math.round(kg * 2.20462) : "";

    const conditionText = cleanUpper(d.condition) === "RUNNER" ? "" : cleanUpper(d.condition);
    const titleText = cleanUpper(d.titleStatus) === "TITLE" ? "" : cleanUpper(d.titleStatus);

    const valueText =
      "VALUE - $" +
      Number(d.value || 0).toLocaleString(undefined, {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      });

    // Helper: only join parts that are non-empty / non-"undefined"
    function safeVal(v) {
      if (v === undefined || v === null || v === "undefined" || v === "null") return "";
      return String(v).trim();
    }
    function safeLine(...parts) {
      return parts.map(safeVal).filter(Boolean).join(", ");
    }
    function safePair(a, b) {
      const A = safeVal(a), B = safeVal(b);
      if (!A && !B) return "";
      if (!A) return B;
      if (!B) return A;
      return `${A} ${B}`;
    }

    // Left-column box is roughly x=25 to x=275 (~250pt wide)
    const CONSIGNEE_MAX_W = 245;
    function shrinkText(value, x, topY, maxW) {
      const str = safeVal(value);
      if (!str) return;
      let sz = 8.5;
      while (sz > 5.0 && font.widthOfTextAtSize(str, sz) > maxW) sz -= 0.25;
      text(str, x, topY, sz);
    }

    text(safeVal(d.exporterName), 25, 62);
    shrinkText(d.exporterAddress, 25, 72, CONSIGNEE_MAX_W);
    shrinkText(safeLine(d.exporterCity, safePair(d.exporterState, d.exporterZip)), 25, 82, CONSIGNEE_MAX_W);
    text(safeVal(d.exporterCountry), 25, 92);

    text(safeVal(d.bookingNumber), 305, 69);
    text(safeVal(d.referenceNumber), 510, 69);
    text(safeVal(d.cutoffDate), 510, 92);

    shrinkText(d.consigneeName,    25, 132, CONSIGNEE_MAX_W);
    shrinkText(d.consigneeAddress, 25, 142, CONSIGNEE_MAX_W);
    shrinkText(d.consigneeCity,    25, 152, CONSIGNEE_MAX_W);
    shrinkText(d.consigneeCountry, 25, 162, CONSIGNEE_MAX_W);

    text(safeVal(d.sailDate), 510, 112);
    text(safeVal(d.arrivalDate), 510, 142);

    text(safeVal(d.pickupName || d.pickupLocation), 310, 200);
    text(safeVal(d.pickupAddress), 310, 210);
    text(safeLine(d.pickupCity, safePair(d.pickupState, d.pickupZip)), 310, 220);

    text(safeVal(d.deliveryName || d.deliveryLocation), 310, 247);
    text(safeVal(d.deliveryAddress), 310, 257);
    text(safeLine(d.deliveryCity, safePair(d.deliveryState, d.deliveryZip)), 310, 267);

    text(safeVal(d.sailDate), 30, 270);
    const vesselLine = safeVal(d.vessel) && safeVal(d.voyage)
      ? `${safeVal(d.vessel)} V: ${safeVal(d.voyage)}`
      : safeVal(d.vessel) || "";
    // Shrink vessel name to fit column 14 (x=30 to x=178, ~148pt wide)
    // Use a conservative max of 130pt to ensure no bleed into Port of Loading
    const VESSEL_MAX_W = 130;
    let vesselSize = 8.5;
    while (vesselSize > 5.0 && font.widthOfTextAtSize(vesselLine, vesselSize) > VESSEL_MAX_W) vesselSize -= 0.25;
    text(vesselLine, 30, 292, vesselSize);
    text(safeVal(d.portOfLoading || d.pol), 180, 292);
    text(safeVal(d.portOfDischarge || d.pod), 30, 313);

    const ymm = safeVal(d.vehicleYearMakeModel) ||
      [safeVal(d.year), safeVal(d.make), safeVal(d.model)].filter(Boolean).join(" ");
    const ymmVin = `${ymm}  VIN: ${safeVal(d.vin)}`;

    // Auto-shrink YMM+VIN if too long for the delivery order column
    const COL_X = 200, COL_MAX = 499, COL_W = COL_MAX - COL_X;
    let ymmSize = 8.5;
    while (ymmSize > 5.5 && font.widthOfTextAtSize(ymmVin, ymmSize) > COL_W) ymmSize -= 0.25;

    text("1 X RORO", 250, 347, 12);
    text(ymmVin, COL_X, 370, ymmSize);

    text(String(kg || ""), 503, 370, 8);
    text("KGS", 525, 370, 7);
    text(String(lbs || ""), 503, 380, 8);
    text("LBS", 525, 380, 7);

    let cargoY = 400;

    if (conditionText) {
      text(conditionText, 315, cargoY);
      cargoY += 18;
    }

    if (titleText) {
      text(titleText, 315, cargoY);
      cargoY += 18;
    }

    text(valueText, 250, 512);
    const itn = safeVal(d.aesItn);
    if (itn) text(`AES ITN: ${itn}`, 250, 532);

    const pdfBytes = await pdfDoc.save();

    res.setHeader("Content-Type", "application/pdf");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="${d.referenceNumber || "DR"}.pdf"`
    );

    res.send(Buffer.from(pdfBytes));

    // Remember what this DR said on its order, so the order page can check the
    // order's port / line against the DR that was actually issued (non-fatal).
    try {
      const Order = require("./models/Order");
      const { lineFromText, polFromText } = require("./utils/ports");
      const terminal = safeVal(d.deliveryName || d.deliveryLocation);
      const booking  = safeVal(d.bookingNumber).toUpperCase();
      const line = lineFromText(terminal)
        || (/^SLS/.test(booking) ? "SALLAUM" : /^S3/.test(booking) ? "ACL" : "")
        || cleanUpper(d.shippingLine);
      const drIssued = {
        pol: cleanUpper(d.portOfLoading || d.pol) || polFromText(terminal) || polFromText(d.deliveryCity),
        line, terminal, terminalCity: safeVal(d.deliveryCity), booking, at: new Date(),
      };
      const q = d._id && /^[a-f0-9]{24}$/i.test(String(d._id)) ? { _id: d._id }
              : safeVal(d.referenceNumber || d.refNumber) ? { refNumber: safeVal(d.referenceNumber || d.refNumber) } : null;
      if (q) {
        // A DR made with a different booking # is the newer booking (e.g. moved from
        // Sallaum to ACL) — the order takes it, so the two don't disagree afterwards
        const ord = await Order.findOne(q).select("bookingNumber").lean();
        const set = { drIssued };
        const push = {};
        if (ord && booking && booking !== String(ord.bookingNumber || "").toUpperCase()) {
          set.bookingNumber = safeVal(d.bookingNumber);
          if (line) set.shippingLine = line;
          push.timeline = { action: "Booking Updated",
            details: `Booking ${ord.bookingNumber || "—"} → ${safeVal(d.bookingNumber)} (from the new dock receipt${line ? `, ${line}` : ""})`,
            createdAt: new Date() };
        }
        await Order.updateOne(q, { $set: set, ...(push.timeline ? { $push: push } : {}) });
      }
    } catch (e) { console.warn("[generate-pdf] drIssued save failed:", e.message); }
  } catch (err) {
    console.error("PDF TEMPLATE ERROR:", err);
    res.status(500).json({ error: err.message });
  }
});

// ================= GRID TEMPLATE =================

app.get("/grid-template", async (req, res) => {
  try {
    const templatePath = path.join(__dirname, "template.pdf");
    const templateBytes = fs.readFileSync(templatePath);

    const pdfDoc = await PDFLibDocument.load(templateBytes);
    const page = pdfDoc.getPages()[0];

    const { width, height } = page.getSize();

    for (let x = 0; x < width; x += 10) {
      page.drawLine({
        start: { x, y: 0 },
        end: { x, y: height },
        thickness: x % 50 === 0 ? 1 : 0.2,
        color: x % 50 === 0 ? rgb(1, 0, 0) : rgb(0, 0, 1),
      });

      if (x % 50 === 0) {
        page.drawText(String(x), {
          x: x + 2,
          y: height - 12,
          size: 6,
        });
      }
    }

    for (let gy = 0; gy < height; gy += 10) {
      page.drawLine({
        start: { x: 0, y: gy },
        end: { x: width, y: gy },
        thickness: gy % 50 === 0 ? 1 : 0.2,
        color: gy % 50 === 0 ? rgb(1, 0, 0) : rgb(0, 0, 1),
      });

      if (gy % 50 === 0) {
        page.drawText(String(gy), {
          x: 2,
          y: gy + 2,
          size: 6,
        });
      }
    }

    const pdfBytes = await pdfDoc.save();

    res.setHeader("Content-Type", "application/pdf");
    res.send(Buffer.from(pdfBytes));
  } catch (err) {
    console.error("GRID TEMPLATE ERROR:", err);
    res.status(500).json({ error: err.message });
  }
});

// ================= EMAIL =================

const mailer = nodemailer.createTransport({
  host: "smtp.gmail.com",
  port: 587,
  family: 4,
  secure: false,
  auth: { user: process.env.GMAIL_USER, pass: process.env.GMAIL_PASS },
  pool: true,          // keep connection alive
  maxConnections: 3,   // allow parallel sends
  rateLimit: 10,       // max 10 msgs/sec
});
mailer.verify(err => {
  if (err) console.warn("[Email] SMTP verify failed:", err.message);
  else console.log("[Email] SMTP ready");
});

// ── Gmail REST API helper ─────────────────────────────────────────────────────
const { getGmailAccessToken } = require("./utils/gmail");
const { b64lines } = require("./utils/mime");

// GET /api/google-access-token — returns a short-lived access token for client-side API calls
app.get("/api/google-access-token", async (req, res) => {
  try {
    const accessToken = await getGmailAccessToken();
    res.json({ accessToken });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── GET /api/admin/gmail-read-auth-url — get URL to authorize gmail.readonly ──
app.get("/api/admin/gmail-read-auth-url", (req, res) => {
  const { google } = require("googleapis");
  const client = new google.auth.OAuth2(
    process.env.GMAIL_CLIENT_ID,
    process.env.GMAIL_CLIENT_SECRET,
    "https://dock-receipt-backend.onrender.com/oauth2callback"
  );
  const url = client.generateAuthUrl({
    access_type: "offline",
    prompt:      "consent",
    state:       "purpose=read",
    // modify = read + mark read / archive (release emails get archived once forwarded)
    scope:       ["https://www.googleapis.com/auth/gmail.modify"],
  });
  res.json({ url });
});

// ── POST /api/admin/scan-trucker-emails — one-time Gmail scan ─────────────────
app.post("/api/admin/scan-trucker-emails", express.json(), async (req, res) => {
  try {
    const { runTruckerEmailScan } = require("./utils/gmailTruckerScan");
    const stats = await runTruckerEmailScan();
    res.json(stats);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// POST /api/send-email  { to, subject, body, pdfBase64, pdfName }
app.post("/api/send-email", express.json({ limit: "20mb" }), async (req, res) => {
  try {
    const { to, subject, body, pdfBase64, pdfName, pdfMime, cc, bcc, truckerEmail, truckerVendor } = req.body;
    if (!to || !subject) return res.status(400).json({ error: "to and subject are required" });

    const accessToken = await getGmailAccessToken();
    const from = `Dor Ldor Global <${process.env.GMAIL_USER}>`;
    const fmtList = v => Array.isArray(v) ? v.join(", ") : v;

    let mimeLines;
    if (pdfBase64) {
      const boundary = "DDG_BOUNDARY_" + Date.now();
      mimeLines = [
        `From: ${from}`,
        `To: ${fmtList(to)}`,
        ...(cc  ? [`Cc: ${fmtList(cc)}`]  : []),
        ...(bcc ? [`Bcc: ${fmtList(bcc)}`] : []),
        `Subject: =?UTF-8?B?${Buffer.from(subject).toString("base64")}?=`,
        `MIME-Version: 1.0`,
        `Content-Type: multipart/mixed; boundary="${boundary}"`,
        ``,
        `--${boundary}`,
        `Content-Type: text/plain; charset="UTF-8"`,
        ``,
        body || "",
        `--${boundary}`,
        `Content-Type: ${pdfMime || "application/pdf"}; name="${pdfName || "document.pdf"}"`,
        `Content-Transfer-Encoding: base64`,
        `Content-Disposition: attachment; filename="${pdfName || "document.pdf"}"`,
        ``,
        b64lines(pdfBase64),
        `--${boundary}--`,
      ];
    } else {
      mimeLines = [
        `From: ${from}`,
        `To: ${fmtList(to)}`,
        ...(cc  ? [`Cc: ${fmtList(cc)}`]  : []),
        ...(bcc ? [`Bcc: ${fmtList(bcc)}`] : []),
        `Subject: ${subject}`,
        `MIME-Version: 1.0`,
        `Content-Type: text/plain; charset="UTF-8"`,
        `Content-Transfer-Encoding: 7bit`,
        ``,
        body || "",
      ];
    }

    const raw = Buffer.from(mimeLines.join("\r\n")).toString("base64url");

    const gmailResp = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ raw }),
    });

    const result = await gmailResp.json();
    if (!gmailResp.ok) throw new Error(result.error?.message || `Gmail API error ${gmailResp.status}`);

    console.log(`[Email] Sent to ${to}`);

    // Save the trucker's email on their vendor record when a DR goes to them —
    // matched loosely ("Castle Auto" → Castle Auto Transportation) and the record
    // created if the trucker only exists on bills
    if (truckerEmail && truckerVendor) {
      require("./utils/vendorMatch").saveVendorEmail(truckerVendor, truckerEmail, "Towing / Transport")
        .catch(e => console.warn("[Email] Could not save trucker email:", e.message));
    }

    res.json({ success: true });
  } catch (err) {
    console.error("[Email] Error sending to", to, ":", err.message);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/send-sms  { body }  — sends via Google Voice gateway using Gmail REST API
// ── POST /api/orders/:id/post-to-central-dispatch ────────────────────────────
const { NEAREST_PORT_BY_STATE } = require("./utils/nearestPort");

app.post("/api/orders/:id/post-to-central-dispatch", express.json(), async (req, res) => {
  try {
    const Order = require("./models/Order");
    const order = await Order.findById(req.params.id).lean();
    if (!order) return res.status(404).json({ error: "Order not found" });

    const charges = order.charges || {};
    const carrierPay = parseFloat(charges.towingCharge || 0).toFixed(2);
    if (parseFloat(carrierPay) <= 0) return res.status(400).json({ error: "Towing charge is $0 — set a towing charge before posting to Central Dispatch." });

    const pickupCity  = (order.pickupCity  || "").trim();
    const pickupState = (order.pickupState || "").trim().toUpperCase().slice(0, 2);
    const pickupZip   = (order.pickupZip   || "").trim();

    // For port orders, route to nearest port based on pickup state
    const isPort = ["RORO", "Container"].includes(order.requestType);
    const nearestPort = NEAREST_PORT_BY_STATE[pickupState];
    const delivCity  = isPort && nearestPort ? nearestPort.city  : (order.deliveryCity  || "").trim();
    const delivState = isPort && nearestPort ? nearestPort.state : (order.deliveryState || "").trim().toUpperCase().slice(0, 2);
    const delivZip   = isPort && nearestPort ? nearestPort.zip   : (order.deliveryZip   || "").trim();

    if (!pickupCity || !pickupState || !delivCity || !delivState) {
      return res.status(400).json({ error: "Missing pickup or delivery city/state. Fill those in on the order first." });
    }

    const today    = new Date();
    const fmtDate  = (d) => d.toISOString().slice(0, 10);
    const dispUntil = new Date(today); dispUntil.setDate(dispUntil.getDate() + 30);

    // Build vehicle string — VIN only since full VIN makes year|make|model|type optional
    const vin = (order.vin || "").trim();
    const vehicleStr = vin
      ? `${order.year || ""}|${order.make || ""}|${order.model || ""}||${vin}`
      : `${order.year || ""}|${order.make || ""}|${order.model || ""}|Car`;

    const orderId = (String(order.refNumber || order._id) + (isPort ? "PORT" : "")).slice(0, 10);

    // 18-field comma-delimited record
    const record = [
      orderId,
      pickupCity,
      pickupState,
      pickupZip,
      delivCity,
      delivState,
      delivZip,
      carrierPay,
      "0.00",                  // COD/COP amount
      "check",                 // COD method
      "delivery",              // COD timing (required even when 0)
      "quickpay",              // remaining balance — closest to ACH/electronic
      "open",                  // ship method
      "operable",
      fmtDate(today),          // first available
      fmtDate(dispUntil),      // display until
      "",                      // additional info
      vehicleStr,
    ].join(",");

    const emailBody = `UID(9Wc66ajD)*\n${record}*`;

    await mailer.sendMail({
      from:    process.env.GMAIL_USER,
      to:      "cdupd-v4@centraldispatch.com",
      subject: "",
      text:    emailBody,
    });

    console.log(`[CentralDispatch] Posted order ${orderId}: ${emailBody}`);
    res.json({ success: true, record: emailBody });
  } catch (err) {
    console.error("[CentralDispatch] Error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/send-sms", express.json(), async (req, res) => {
  const { body } = req.body;
  if (!body) return res.status(400).json({ error: "body required" });
  const officeNumbers = ["+19172003998", "+19176811442"];

  // SignalWire (preferred): texts come from our own number. Needs SIGNALWIRE_PROJECT_ID,
  // SIGNALWIRE_API_TOKEN and SIGNALWIRE_SPACE_URL (e.g. yourspace.signalwire.com).
  const swProject = process.env.SIGNALWIRE_PROJECT_ID;
  const swToken   = process.env.SIGNALWIRE_API_TOKEN;
  const swSpace   = (process.env.SIGNALWIRE_SPACE_URL || "").replace(/^https?:\/\//, "").replace(/\/+$/, "");
  const swFrom    = process.env.SIGNALWIRE_FROM_NUMBER || "+17329606247";
  if (swProject && swToken && swSpace) {
    try {
      const auth = Buffer.from(`${swProject}:${swToken}`).toString("base64");
      const url  = `https://${swSpace}/api/laml/2010-04-01/Accounts/${swProject}/Messages.json`;
      await Promise.all(officeNumbers.map(async to => {
        const r = await fetch(url, {
          method: "POST",
          headers: { "Authorization": `Basic ${auth}`, "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ From: swFrom, To: to, Body: body }).toString(),
        });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(d.message || `SignalWire HTTP ${r.status}`);
      }));
      console.log("[SMS] Sent via SignalWire:", body.slice(0, 80));
      return res.json({ success: true, via: "signalwire" });
    } catch (err) {
      console.error("[SMS] SignalWire error:", err.message);
      return res.status(500).json({ error: "SignalWire: " + err.message });
    }
  }

  // Fallback: carrier email-to-SMS gateway via Gmail
  const numbers = officeNumbers.map(n => `${n.slice(2)}@tmomail.net`);
  try {
    const accessToken = await getGmailAccessToken();
    await Promise.all(numbers.map(to => {
      const mimeLines = [
        `From: ${process.env.GMAIL_USER}`,
        `To: ${to}`,
        `Subject: `,
        `MIME-Version: 1.0`,
        `Content-Type: text/plain; charset="UTF-8"`,
        ``,
        body,
      ];
      const raw = Buffer.from(mimeLines.join("\r\n")).toString("base64url");
      return fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
        method: "POST",
        headers: { "Authorization": `Bearer ${accessToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ raw }),
      }).then(r => r.json()).then(r => {
        if (r.error) throw new Error(r.error.message);
      });
    }));
    console.log("[SMS] Sent via Google Voice:", body.slice(0, 80));
    res.json({ success: true });
  } catch (err) {
    console.error("[SMS] Error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

mongoose
  .connect(process.env.MONGODB_URI || process.env.MONGO_URI)
  .then(() => {
    console.log("MongoDB Connected");

    // ── Ensure order counter is at least 13793 (next order = 13794) ──
    const Counter = require("./models/Counter");
    Counter.findById("orderRef").then(c => {
      if (!c || c.seq < 13793) {
        return Counter.findByIdAndUpdate("orderRef", { $set: { seq: 13793 } }, { upsert: true });
      }
    }).then(() => console.log("[counter] orderRef counter ready"))
      .catch(e => console.warn("[counter] counter init failed:", e.message));

    // Remove junk address book entries that cause wrong customer matches
    const AddressBook = require("./models/AddressBook");
    AddressBook.deleteMany({ companyName: { $in: ["PHYSICAL", "ADDRESS OF LOT", "SELLER"] } })
      .then(r => { if (r.deletedCount) console.log(`[cleanup] Removed ${r.deletedCount} junk address book entries`); })
      .catch(() => {});

    app.listen(4000, () => {
      console.log("Server running on port 4000");

      // Auto-refresh disabled — website dates differ from uploaded PDF.
      // Schedule is updated manually by uploading the PDF from the Vessel Schedule page.
      // setTimeout(autoRefreshSallaumSchedule, 5000);
      // setInterval(autoRefreshSallaumSchedule, 24 * 60 * 60 * 1000);

      // ── Keep-alive ping (prevents Render free tier from sleeping) ──
      // Pings every 10 minutes — Render spins down after 15 min of inactivity,
      // so 10 min gives a comfortable buffer even if one ping is slow to send.
      const SELF_URL = process.env.RENDER_EXTERNAL_URL || "http://localhost:4000";
      setInterval(() => {
        fetch(`${SELF_URL}/api/health`)
          .then(() => console.log("[keep-alive] ping ok"))
          .catch(err => console.warn("[keep-alive] ping failed:", err.message));
      }, 10 * 60 * 1000);

      // ── Arrival date checker — runs every hour ────────────────────────
      // When an order's arrivalDate has passed and status is Sailed → Arrived.
      // Must already be Sailed — an order still Waiting to Sail hasn't actually
      // shipped yet, so a stale/preliminary arrival date should never skip it
      // straight to Arrived without a real Draft BL confirming it sailed.
      const checkArrivals = async () => {
        try {
          const Order = require("./models/Order");
          const today = new Date();
          today.setHours(0, 0, 0, 0);
          const candidates = await Order.find({
            status: "Sailed",
            arrivalDate: { $exists: true, $ne: "" },
          });
          let updated = 0;
          for (const o of candidates) {
            const d = new Date(o.arrivalDate);
            if (!isNaN(d) && d <= today) {
              o.status = "Arrived";
              o.timeline = o.timeline || [];
              o.timeline.push({ action: "Status Changed", details: `Auto-updated to "Arrived" — arrival date ${o.arrivalDate} reached.`, createdAt: new Date() });
              await o.save();
              updated++;
            }
          }
          if (updated) console.log(`[arrivals] Auto-marked ${updated} order(s) as Arrived`);
        } catch (e) {
          console.warn("[arrivals] check failed:", e.message);
        }
      };
      checkArrivals(); // run once on startup
      setInterval(checkArrivals, 60 * 60 * 1000); // then every hour

      // ── Cars follow their container: in a container → Delivered, booked → Waiting
      // to Sail, sailed (or cutoff passed) → Sailed. Hourly so cutoffs are caught.
      const { syncAllLoads } = require("./utils/loadStatus");
      const runLoadSync = () => syncAllLoads()
        .then(n => { if (n) console.log(`[loadStatus] ${n} order(s) advanced to match their container`); })
        .catch(e => console.warn("[loadStatus] sync failed:", e.message));
      runLoadSync();
      setInterval(runLoadSync, 60 * 60 * 1000);

      // ── Title status: Sailed or later, or No Title hold resolved → "Title". Hourly.
      const { fixTitleStatuses } = require("./utils/titleAuto");
      const runTitleFix = () => fixTitleStatuses()
        .then(n => { if (n) console.log(`[titles] ${n} order(s) set to Title`); })
        .catch(e => console.warn("[titles] fix failed:", e.message));
      setTimeout(runTitleFix, 2 * 60 * 1000);
      setInterval(runTitleFix, 60 * 60 * 1000);

      // ── Ghana container orders: default shipping line by warehouse. Hourly.
      const { fixGhanaLines } = require("./utils/ghanaLines");
      const runGhanaLines = () => fixGhanaLines()
        .then(n => { if (n) console.log(`[ghana-lines] ${n} order(s) given their warehouse's line`); })
        .catch(e => console.warn("[ghana-lines] failed:", e.message));
      setTimeout(runGhanaLines, 3 * 60 * 1000);
      setInterval(runGhanaLines, 60 * 60 * 1000);

      // ── Shipping-line releases: forward Sallaum TELEX / ACL PRINT AT DESTINATION
      // emails to the customer and complete paid orders. Every 15 min.
      // RELEASE_WATCH=off disables it without a code change.
      if (process.env.GMAIL_READ_REFRESH_TOKEN && process.env.RELEASE_WATCH !== "off") {
        const { scanReleases } = require("./utils/releaseWatch");
        const health = require("./services/botHealth");
        health.watch("releases", "Release watcher", 15 * 60 * 1000);
        const runReleaseScan = () => scanReleases({ days: 2 })
          .then(rs => {
            health.ok("releases");
            const done = rs.filter(r => r.result === "forwarded" || /already forwarded/.test(r.result || ""));
            if (done.length) console.log(`[releases] ${done.map(r => `#${r.orderRef} ${r.result}`).join(" | ")}`);
          })
          .catch(e => { health.fail("releases", e); console.warn("[releases] scan failed:", e.message); });
        setTimeout(runReleaseScan, 60 * 1000);
        setInterval(runReleaseScan, 15 * 60 * 1000);
      }

      // ── Ghana office load lists ("<ref> CONTAINER TO TEMA – NJ") → draft container
      // loads waiting for approval. Every 15 min. LOAD_WATCH=off disables it.
      if (process.env.GMAIL_READ_REFRESH_TOKEN && process.env.LOAD_WATCH !== "off") {
        const { scanLoadEmails } = require("./utils/ghanaLoadWatch");
        const health = require("./services/botHealth");
        health.watch("ghana-loads", "Container load watcher", 15 * 60 * 1000);
        const runLoadScan = () => scanLoadEmails({ days: 3 })
          .then(rs => {
            health.ok("ghana-loads");
            const news = rs.filter(r => ["created", "changed"].includes(r.result));
            if (news.length) console.log(`[ghana-loads] ${news.map(r => `${r.loadName} ${r.result}`).join(" | ")}`);
            // New draft → tell the office right away so the loader email gets sent
            const { sendEmail } = require("./utils/sendEmail");
            for (const r of rs.filter(r => r.result === "created")) {
              sendEmail({
                to: process.env.ALERT_EMAIL || process.env.GMAIL_USER,
                subject: `SEND LOAD LIST – ${r.loadName}`,
                body: `The Ghana office sent a load list ("${r.subject}"). The bot built a draft load: ${r.loadName}.\n\n` +
                  `Cars:\n${(r.added || []).map(a => "  • " + a).join("\n") || "  (none)"}\n\n` +
                  `Open the Containers page, check the draft, approve it, and send the load list to the loader.`,
              }).catch(e => console.warn("[ghana-loads] alert email failed:", e.message));
            }
          })
          .catch(e => { health.fail("ghana-loads", e); console.warn("[ghana-loads] scan failed:", e.message); });
        setTimeout(runLoadScan, 90 * 1000);
        setInterval(runLoadScan, 15 * 60 * 1000);
      }

      // ── Morning ops digest — 8:00 AM Eastern (replaces the old "Undispatched Order(s)" alert;
      // that list is its "Not dispatched" section). See services/opsDigest.js.
      require("./services/opsDigest").startOpsDigestScheduler();

      // ── Overdue invoice reminder emails (arrival-date based escalation) ──
      const { startInvoiceReminderScheduler } = require("./services/invoiceReminders");
      startInvoiceReminderScheduler();

      // ── Email the office when any of the jobs above stops working (live server only) ──
      require("./services/botHealth").startBotHealth();
    });
  })
  .catch((err) => {
    console.error("MongoDB Error:", err);
  });