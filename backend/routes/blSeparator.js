const express = require("express");
const router = express.Router();
const multer = require("multer");
const pdfParse = require("pdf-parse");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");
const Order = require("../models/Order");
const Expense = require("../models/Expense");
const { uploadBufferToDrive } = require("../googleDrive");
const { upsertAclRow, setAclAmount } = require("../utils/aclSheet");

const upload = multer({ storage: multer.memoryStorage() });
const TEMP_DIR = path.join(__dirname, "..", "temp");
const SPLIT_PY = path.join(__dirname, "..", "split_pdf.py");

// Split pages from a PDF using Python/pypdf (handles encrypted PDFs correctly)
function splitPdf(inputPath, startPage, endPage, outputPath) {
  return new Promise((resolve, reject) => {
    execFile("python3", [SPLIT_PY, inputPath, String(startPage), String(endPage), outputPath], (err, stdout, stderr) => {
      if (err) return reject(new Error(stderr || err.message));
      resolve(outputPath);
    });
  });
}

// ── Sallaum: 1 page per BL ───────────────────────────────────────────────────
function parseSallaum(pageTexts) {
  return pageTexts.map((text, i) => {
    const bookingMatch = text.match(/SLSE-\d+/);
    const blMatch = text.match(/\bUS\d{8,}\b/);
    const refMatch = text.match(/Reference number\s+(\d+)/i);
    const vinMatch = text.match(/\b[A-HJ-NPR-Z0-9]{17}\b/);

    let vehicle = "";
    if (vinMatch) {
      const afterVin = text.substring(text.indexOf(vinMatch[0]) + 17);
      const vm = afterVin.match(/\d+\s+(.+?)\s+Model Year[:\s]+(\d{4})/i);
      if (vm) vehicle = vm[1].trim() + " " + vm[2];
    }

    // Vessel: "substitute Liberty Peace (26LE01)" → vessel="Liberty Peace", voyage="26LE01"
    const vesselMatch = text.match(/substitute\s+(.+?)\s+\(([A-Z0-9]{4,})\)/i);
    const vessel  = vesselMatch ? vesselMatch[1].trim() : "";
    const voyage  = vesselMatch ? vesselMatch[2].trim() : "";

    return {
      carrier: "SALLAUM",
      blNumber: blMatch ? blMatch[0] : "",
      bookingNumber: bookingMatch ? bookingMatch[0] : "",
      refNumber: refMatch ? refMatch[1] : "",
      vin: vinMatch ? vinMatch[0] : "",
      vehicle: vehicle.trim(),
      vessel,
      voyage,
      type: "draft",
      charges: null,
      pages: [i, i],
    };
  });
}

// ── ACL: group pages by "Page X of Y" pattern ────────────────────────────────
function parseACL(pageTexts) {
  const bls = [];
  let current = null;

  for (let i = 0; i < pageTexts.length; i++) {
    const text = pageTexts[i];
    const pageMatch = text.match(/Page (\d+) of (\d+)/i);
    if (!pageMatch) continue;

    const pageNum = parseInt(pageMatch[1], 10);

    if (pageNum === 1) {
      if (current) bls.push(current);

      const bookingMatch = text.match(/S3[23]\d{7,}/);
      const booking = bookingMatch ? bookingMatch[0] : "";

      // On data pages: "GRANDE VESSEL RefNo"; on 1-page BLs: "BookingNo RefNo BookingNo" or "Ref. No.XXXXX"
      const refMatch =
        text.match(/GRANDE\s+\S+\s+(\d{4,6})/i) ||
        text.match(/S3[23]\d+\s+(\d{4,6})\s+S3[23]\d+/i) ||
        text.match(/Ref\.?\s*No\.?\s*(\d{4,6})/i);
      const ref = refMatch ? refMatch[1] : "";

      const vinMatch = text.match(/\b[A-HJ-NPR-Z0-9]{17}\b/);
      const vin = vinMatch ? vinMatch[0] : "";

      let vehicle = "";
      if (vin) {
        const afterVin = text.substring(text.indexOf(vin) + 17);
        const vm = afterVin.match(/([A-Z][A-Z0-9 \-]+?)\s+Model Year\s+(\d{4})/i);
        if (vm) vehicle = vm[1].trim() + " " + vm[2];
      }

      const chargeMatch =
        text.match(/TOTAL CHARGES PAYABLE AT ORIGIN IN USD\s+([\d,]+\.?\d*)/i) ||
        text.match(/TOTAL CHARGES PAYABLE AT\s+[\w ]+\s+USD\s+([\d,]+\.?\d*)/i) ||
        text.match(/TOTAL CHARGES\s+(?:USD\s*)?([\d,]+\.?\d*)/i) ||
        text.match(/FREIGHT CHARGES?\s+(?:USD\s*)?([\d,]+\.?\d*)/i) ||
        text.match(/OCEAN FREIGHT\s+(?:USD\s*)?([\d,]+\.?\d*)/i);
      const charges = chargeMatch ? parseFloat(chargeMatch[1].replace(/,/g, "")) : null;

      // Voyage: "GSI0526" (3 letters + 4 digits); vessel: "GRANDE SICILIA"
      const voyageCodeMatch = text.match(/\b([A-Z]{3}\d{4})\b/);
      const grandeMatch = text.match(/GRANDE\s+(\S+)/i);
      const voyage = voyageCodeMatch ? voyageCodeMatch[1] : "";
      const vessel = grandeMatch ? ("GRANDE " + grandeMatch[1]).toUpperCase() : "";

      current = {
        carrier: "ACL",
        blNumber: booking,
        bookingNumber: booking,
        refNumber: ref,
        vin,
        vehicle: vehicle.trim(),
        vessel,
        voyage,
        type: charges != null ? "rated" : "draft",
        charges,
        pages: [i, i],
      };
    } else {
      if (current) {
        current.pages[1] = i;
        // Ref# and vessel/voyage may appear on the data page (page 2 of 2)
        if (!current.refNumber) {
          const refMatch =
            text.match(/GRANDE\s+\S+\s+(\d{4,6})/i) ||
            text.match(/Ref\.?\s*No\.?\s*(\d{4,6})/i);
          if (refMatch) current.refNumber = refMatch[1];
        }
        if (!current.vessel) {
          const vc = text.match(/\b([A-Z]{3}\d{4})\b/);
          const gm = text.match(/GRANDE\s+(\S+)/i);
          if (vc) current.voyage = vc[1];
          if (gm) current.vessel = ("GRANDE " + gm[1]).toUpperCase();
        }
        const chargeMatch =
          text.match(/TOTAL CHARGES PAYABLE AT ORIGIN IN USD\s+([\d,]+\.?\d*)/i) ||
          text.match(/TOTAL CHARGES PAYABLE AT\s+[\w ]+\s+USD\s+([\d,]+\.?\d*)/i) ||
          text.match(/TOTAL CHARGES\s+(?:USD\s*)?([\d,]+\.?\d*)/i) ||
          text.match(/FREIGHT CHARGES?\s+(?:USD\s*)?([\d,]+\.?\d*)/i) ||
          text.match(/OCEAN FREIGHT\s+(?:USD\s*)?([\d,]+\.?\d*)/i);
        if (chargeMatch) {
          current.type = "rated";
          current.charges = parseFloat(chargeMatch[1].replace(/,/g, ""));
        }
      }
    }
  }

  if (current) bls.push(current);
  return bls;
}

// ── POST /api/bl-separator/parse ──────────────────────────────────────────────
// Shared with the Draft BL bot (services/draftBlBot.js): read a carrier BL PDF, match each BL to an order
async function parseBlPdf(buffer) {
    const pageTexts = [];

    await pdfParse(buffer, {
      pagerender: (pd) =>
        pd.getTextContent().then((tc) => {
          const t = tc.items.map((i) => i.str).join(" ");
          pageTexts.push(t);
          return t;
        }),
    });

    const allText = pageTexts.join(" ");
    const isSallaum = /Sallaum|SLSE-/i.test(allText);
    const isACL = /Grimaldi|S329\d/i.test(allText);

    if (!isSallaum && !isACL) {
      throw Object.assign(new Error("Could not detect carrier (Sallaum or ACL/Grimaldi)"), { status: 400 });
    }

    let bls = isSallaum ? parseSallaum(pageTexts) : parseACL(pageTexts);

    // Deduplicate: remove identical copies (same booking + same type).
    // Keep draft + rated as separate entries — both get uploaded to the order.
    const seen = new Map();
    const deduped = [];
    for (const bl of bls) {
      const key = (bl.blNumber || bl.bookingNumber || bl.vin || JSON.stringify(bl.pages)) + "|" + bl.type;
      if (!seen.has(key)) {
        seen.set(key, bl);
        deduped.push(bl);
      }
    }
    bls = deduped;

    // Match ref numbers to orders
    const refNumbers = [...new Set(bls.map((b) => b.refNumber).filter(Boolean))];
    const orders = await Order.find({ refNumber: { $in: refNumbers } })
      .select("_id refNumber customerName vin year make model driveFolderId")
      .lean();
    const orderByRef = {};
    orders.forEach((o) => {
      orderByRef[o.refNumber] = o;
    });

    bls.forEach((bl) => {
      const order = orderByRef[bl.refNumber];
      if (order) {
        bl.orderId = String(order._id);
        bl.orderCustomer = order.customerName;
        bl.orderVin = order.vin;
        bl.orderHasDrive = !!order.driveFolderId;
      }
    });

    // Store PDF in temp for the attach call
    const sessionId = crypto.randomUUID();
    fs.mkdirSync(TEMP_DIR, { recursive: true });
    fs.writeFileSync(path.join(TEMP_DIR, `bl-${sessionId}.pdf`), buffer);

    return { carrier: isSallaum ? "SALLAUM" : "ACL", bls, sessionId };
}

router.post("/parse", upload.single("pdf"), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: "No PDF uploaded" });
    res.json(await parseBlPdf(req.file.buffer));
  } catch (err) {
    console.error("BL parse error:", err);
    res.status(err.status || 500).json({ error: err.message });
  }
});

// ── POST /api/bl-separator/attach ─────────────────────────────────────────────
// Splits individual BL PDFs and uploads them to each order's Drive folder.
// Body: { sessionId, bls: [{ pages:[start,end], orderId, blNumber, refNumber, type, vin, vehicle, charges, createExpense }] }
async function attachBls(sessionId, bls) {
    const tempPath = path.join(TEMP_DIR, `bl-${sessionId}.pdf`);
    if (!fs.existsSync(tempPath)) {
      throw Object.assign(new Error("Session expired — please re-upload the PDF"), { status: 400 });
    }

    const results = [];
    const aclSheetUpdated = new Set(); // deduplicate per order

    for (const bl of bls) {
      try {
        const order = await Order.findById(bl.orderId);
        if (!order) {
          results.push({ blNumber: bl.blNumber, refNumber: bl.refNumber, error: "Order not found" });
          continue;
        }

        if (!order.driveFolderId) {
          results.push({ blNumber: bl.blNumber, refNumber: bl.refNumber, error: "Order has no Drive folder" });
          continue;
        }

        // Extract pages for this BL using Python (handles encrypted PDFs)
        const [startPage, endPage] = bl.pages;
        const splitPath = path.join(TEMP_DIR, `bl-split-${crypto.randomUUID()}.pdf`);
        await splitPdf(tempPath, startPage, endPage, splitPath);
        const blBytes = fs.readFileSync(splitPath);
        try { fs.unlinkSync(splitPath); } catch {}

        // Build filename: BL_[blNumber]_[type].pdf
        const typeLabel = bl.type === "rated" ? "Rated" : "Draft";
        const fileName = `BL_${bl.blNumber || bl.refNumber}_${typeLabel}.pdf`;
        const docLabel = bl.type === "rated" ? "Rated Draft" : "Draft";

        const uploaded = await uploadBufferToDrive(
          blBytes,
          fileName,
          "application/pdf",
          order.driveFolderId
        );

        order.files.push({
          label: docLabel,
          originalName: fileName,
          filename: uploaded.name,
          driveFileId: uploaded.id,
          path: uploaded.webViewLink,
          mimetype: "application/pdf",
        });

        // An ACL BL number is the booking (S3-…) — fill the order's booking if it's blank
        if (/^S3-?\d{8}$/i.test(String(bl.bookingNumber || bl.blNumber || "").trim())) {
          await require("../utils/bookingFill").fillBookingIfBlank(order, bl.bookingNumber || bl.blNumber, `the ${docLabel}`);
        }

        // Always update vessel/voyage from BL
        if (bl.vessel) { order.vessel = bl.vessel; order.markModified("vessel"); }
        if (bl.voyage) { order.voyage = bl.voyage; order.markModified("voyage"); }

        // Pull cutoff/sail/arrival straight from the master schedule for this
        // vessel/voyage so they reflect the real sailing, not a stale guess
        // from before the Draft BL confirmed which vessel it actually shipped on.
        let scheduleSailDate = null;
        let oldArrival; // set when the Draft refreshed a stale arrival date
        if (order.vessel && order.pol && order.pod) {
          try {
            const { lookupSchedule } = require("./scheduleRoutes");
            const s = await lookupSchedule({ voyageName: order.voyage || "", vessel: order.vessel, pol: order.pol, pod: order.pod });
            if (s.found) {
              scheduleSailDate = s.sailDate; // authoritative date for the sheet
              if (!order.voyage)      order.voyage      = s.voyage;
              if (!order.cutoffDate)  order.cutoffDate  = s.cutoffDate;
              // A unit never arrives on/before the day its Draft comes in — a missing or
              // already-past arrival date is stale, so take the schedule's sail/arrival
              const { parseDay } = require("../utils/invoiceDue");
              const arr = parseDay(order.arrivalDate);
              const today = parseDay(new Date().toISOString().slice(0, 10));
              const stale = !arr || arr <= today;
              if (bl.type === "draft" && stale && s.arrivalDate) {
                oldArrival = order.arrivalDate;
                order.sailDate    = s.sailDate || order.sailDate;
                order.arrivalDate = s.arrivalDate;
              } else {
                if (!order.sailDate)    order.sailDate    = s.sailDate;
                if (!order.arrivalDate) order.arrivalDate = s.arrivalDate;
              }
            }
          } catch (schErr) {
            console.warn("[BL attach] schedule lookup failed:", schErr.message);
          }
        }

        // Auto-update status to Sailed on Draft upload (same logic as manual file
        // upload) — also corrects a status that was wrongly skip-promoted to
        // Arrived off a stale arrival-date guess before the real Draft BL landed.
        const SAILED_STATUSES = ["New Order","Awaiting Pickup","Picked Up","Delivered","Waiting to Sail","Arrived"];
        if (bl.type === "draft" && SAILED_STATUSES.includes(order.status)) {
          const prev = order.status;
          order.status = "Sailed";
          order.timeline.push({
            action: "Status Changed",
            details: `Auto-updated from "${prev}" to "Sailed" on Draft BL upload.`,
            createdAt: new Date(),
          });
        }

        order.timeline.push({
          action: "BL Attached",
          details: `${docLabel} uploaded: ${fileName}`,
          createdAt: new Date(),
        });

        let expenseId = null;
        // Re-uploading the same rated BL must not add a second ACL bill for the order
        const existingOcean = bl.type === "rated" && bl.createExpense && bl.charges
          ? await Expense.findOne({
              orderRef: order.refNumber, category: "Ocean Freight",
              amount: bl.charges, vendor: /^\s*acl/i,
            }).select("_id").lean()
          : null;
        if (existingOcean) expenseId = String(existingOcean._id);
        else if (bl.type === "rated" && bl.createExpense && bl.charges) {
          const expense = await Expense.create({
            category: "Ocean Freight",
            description: `ACL Ocean Freight - BL ${bl.blNumber} (${bl.vehicle || bl.vin || ""})`,
            vendor: "ACL / Grimaldi",
            amount: bl.charges,
            date: new Date(),
            orderId: order._id,
            orderRef: order.refNumber,
            vin: bl.vin || order.vin || "",
            status: "unpaid",
          });
          expenseId = String(expense._id);
        }

        await order.save();

        // Arrival date refreshed → the invoice due date follows it
        if (oldArrival !== undefined && String(oldArrival || "") !== String(order.arrivalDate || "")) {
          try {
            const { syncInvoiceDueToArrival } = require("../utils/invoiceDue");
            await syncInvoiceDueToArrival(order, oldArrival);
          } catch (e) { console.warn("[BL attach] invoice due sync failed:", e.message); }
        }

        // Rated BL → cross-check its charge lines (storage, forklift, non-runner…)
        // against the order's charges + invoice, and fill in what's missing.
        let ratedCheck = null;
        if (bl.type === "rated") {
          try {
            const { parseAclChargeLines, applyRatedBl } = require("../utils/ratedBl");
            const lines = parseAclChargeLines((await pdfParse(blBytes)).text);
            const r = await applyRatedBl(order._id, lines, { source: `Rated BL ${bl.blNumber || ""}`.trim() });
            if (r.changed) ratedCheck = r;
          } catch (e) { console.warn("[BL attach] rated BL check failed:", e.message); }
        }

        // Auto-send Draft BL email to customer (non-fatal)
        if (bl.type === "draft" && !bl.noCustomerEmail && order.customerEmail) {
          try {
            const { downloadDriveFile } = require("../googleDrive");
            const { getGmailAccessToken } = require("../utils/gmail");
            const { google } = require("googleapis");
            const os = require("os");
            const tmpPath = require("path").join(os.tmpdir(), `draft-bl-auto-${Date.now()}.pdf`);
            await downloadDriveFile(uploaded.id, tmpPath);
            const buf = fs.readFileSync(tmpPath);
            try { fs.unlinkSync(tmpPath); } catch {}
            const b64 = buf.toString("base64");
            const wrappedB64 = b64.match(/.{1,76}/g).join("\r\n");
            const ref = order.refNumber || bl.refNumber || "";
            const ymm = bl.vehicle || [order.year, order.make, order.model].filter(Boolean).join(" ");
            const vin6 = (bl.vin || order.vin || "").slice(-6);
            const subjectLine = `${ref} Draft BL${ymm ? ` — ${ymm}` : ""}${vin6 ? ` VIN: ${vin6}` : ""}`;
            const bodyText = `Please find your Draft Bill of Lading attached.\n\nVIN: ${bl.vin || order.vin || ""}\nVessel: ${order.vessel || ""} | Voyage: ${order.voyage || ""}\n\nRegards,\nDDG OPS`;
            const boundary = "DDG_DRAFT_AUTO_" + Date.now();
            const from = `Dor Ldor Global <${process.env.GMAIL_USER}>`;
            const mimeLines = [
              `From: ${from}`, `To: ${order.customerEmail}`,
              `Subject: =?UTF-8?B?${Buffer.from(subjectLine).toString("base64")}?=`,
              `MIME-Version: 1.0`, `Content-Type: multipart/mixed; boundary="${boundary}"`,
              ``, `--${boundary}`, `Content-Type: text/plain; charset="UTF-8"`, ``,
              bodyText,
              `--${boundary}`,
              `Content-Type: application/pdf; name="${fileName}"`,
              `Content-Transfer-Encoding: base64`,
              `Content-Disposition: attachment; filename="${fileName}"`,
              ``, wrappedB64, ``,
            ];
            // Cotonou units: the CTN goes with the Draft BL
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
            order.timeline.push({ action: "Draft BL Emailed", details: `Auto-sent Draft BL to ${order.customerEmail}`, createdAt: new Date() });
            await order.save();
          } catch (emailErr) {
            console.warn("[BL attach] auto draft email failed:", emailErr.message);
          }
        }

        // Update ACL master sheet (non-fatal) — only once per order per batch, ACL only
        const isAcl = (order.shippingLine || "").toUpperCase() !== "SALLAUM";
        if (isAcl && !aclSheetUpdated.has(String(order._id))) {
          aclSheetUpdated.add(String(order._id));
          await upsertAclRow({
            bookingNumber: bl.blNumber || "",
            vin:           bl.vin || order.vin || "",
            consignee:     order.customerName || "",
            pol:           order.pol || "",
            pod:           order.pod || "",
            refNumber:     order.refNumber || "",
            order: {
              vessel:   order.vessel,
              voyage:   bl.voyage || order.voyage,
              sailDate: scheduleSailDate || order.sailDate,
            },
          });
        }
        // Rated BL → ACL's charge for this booking goes in the sheet's AMOUNT column
        if (isAcl && bl.type === "rated" && Number(bl.charges) > 0) {
          await setAclAmount({ bookingNumber: bl.blNumber || order.bookingNumber, refNumber: order.refNumber, amount: bl.charges });
        }

        results.push({
          blNumber: bl.blNumber,
          refNumber: bl.refNumber,
          success: true,
          driveLink: uploaded.webViewLink,
          expenseId,
          ratedCheck,
        });
      } catch (err) {
        results.push({ blNumber: bl.blNumber, refNumber: bl.refNumber, error: err.message });
      }
    }

    // Clean up temp file
    try { fs.unlinkSync(tempPath); } catch {}

    return results;
}

router.post("/attach", async (req, res) => {
  try {
    const { sessionId, bls } = req.body;
    if (!sessionId || !Array.isArray(bls)) {
      return res.status(400).json({ error: "Missing sessionId or bls" });
    }
    res.json({ results: await attachBls(sessionId, bls) });
  } catch (err) {
    console.error("BL attach error:", err);
    res.status(err.status || 500).json({ error: err.message });
  }
});

// ── POST /api/bl-separator/download-bl ───────────────────────────────────────
// Returns a single BL's pages as a PDF stream.
// Body: { sessionId, pages: [start, end], filename }
router.post("/download-bl", async (req, res) => {
  try {
    const { sessionId, pages, filename } = req.body;
    const tempPath = path.join(TEMP_DIR, `bl-${sessionId}.pdf`);
    if (!fs.existsSync(tempPath)) {
      return res.status(400).json({ error: "Session expired — please re-upload the PDF" });
    }

    const [startPage, endPage] = pages;
    const splitPath = path.join(TEMP_DIR, `bl-dl-${crypto.randomUUID()}.pdf`);
    await splitPdf(tempPath, startPage, endPage, splitPath);
    const blBytes = fs.readFileSync(splitPath);
    try { fs.unlinkSync(splitPath); } catch {}

    const safeName = (filename || "BL.pdf").replace(/[^a-zA-Z0-9._\- ]/g, "_");
    res.set("Content-Type", "application/pdf");
    res.set("Content-Disposition", `attachment; filename="${safeName}"`);
    res.send(blBytes);
  } catch (err) {
    console.error("BL download error:", err);
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
module.exports.parseBlPdf = parseBlPdf;
module.exports.attachBls = attachBls;
