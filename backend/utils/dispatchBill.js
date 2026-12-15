// Trucker bills from a signed dispatch sheet. One copy of the logic behind the order page's
// "Create Bill from Dispatch" button (POST /api/expenses/apply-dispatch) and the stamped-DR bot.
const Expense = require("../models/Expense");
const Order = require("../models/Order");
const { canonicalVendor } = require("./vendorMatch");

/**
 * Create the "Towing / Transport" bills for dispatch rows (see parseDispatchSheet for a row).
 * Returns { created: n, skipped: [reason, …], ids: [expenseId, …] }. Duplicates are skipped, never doubled.
 */
async function applyDispatchRows(rows) {
  const created = [];
  const skipped = []; // why a row didn't become a bill (shown to the user)
  for (const row of rows) {
    if (row.skip || !row.total) continue;

    // Re-lookup orderId if only orderRef was provided (manual entry)
    let orderId = row.orderId || null;
    let orderRef = row.orderRef || "";
    if (!orderId && orderRef) {
      const o = await Order.findOne({ refNumber: { $regex: `^${orderRef}$`, $options: "i" } })
        .select("_id refNumber").lean();
      if (o) { orderId = o._id; orderRef = o.refNumber; }
    }

    // Parse dispatch date — fall back to today if missing or unparseable
    let dateObj = new Date();
    if (row.dispatchDate) {
      const parts = row.dispatchDate.split("/");
      if (parts.length === 3) {
        const [m, d, y] = parts;
        const attempt = new Date(`${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`);
        if (!isNaN(attempt)) dateObj = attempt;
      } else {
        const attempt = new Date(row.dispatchDate);
        if (!isNaN(attempt)) dateObj = attempt;
      }
    }

    let validExtras = (row.lineItems || []).filter(l => l.description?.trim() && Number(l.amount) > 0);

    // A storage-type extra the trucker already has an open Storage bill for (same order) is
    // owed once — adding it here too doubles it (order 14635: $11.25). Drop it and say so.
    if (orderId && validExtras.some(l => /stor/i.test(l.description))) {
      const vendorName = ((await canonicalVendor(row.carrier)) || "").toLowerCase().trim();
      const openStorage = (await Expense.find({
        orderId, category: "Storage", status: { $in: ["unpaid", "partial"] },
      }).select("vendor amount paidAmount").lean()).filter(s => (s.vendor || "").toLowerCase().trim() === vendorName);
      validExtras = validExtras.filter(l => {
        if (!/stor/i.test(l.description) || !openStorage.length) return true;
        const owedAmts = openStorage.flatMap(s => [Number(s.amount), Math.max(Number(s.amount) - Number(s.paidAmount || 0), 0)]);
        const same = owedAmts.some(a => Math.abs(a - Number(l.amount)) < 0.005);
        if (same) skipped.push(`${orderRef}: left the $${Number(l.amount).toFixed(2)} "${l.description}" off the transport bill — ${row.carrier} already has an open Storage bill for it`);
        return !same;
      });
    }
    const extrasTotal = validExtras.reduce((s, l) => s + Number(l.amount), 0);

    // Duplicate check: same order + load ID + same amount (a dispatcher can reuse the
    // load ID for a second move on the same car, e.g. auction → warehouse, then → port)
    if (orderId && row.loadId) {
      const dup = await Expense.findOne({ orderId, invoiceNumber: row.loadId, amount: row.total + extrasTotal }).lean();
      if (dup) { skipped.push(`${orderRef || row.vin}: bill for load ${row.loadId} at $${(row.total + extrasTotal).toFixed(2)} already exists`); continue; }
    }
    // This exact dispatch file already made a bill
    if (row.sourceFileId) {
      const dup = await Expense.findOne({ sourceFileId: row.sourceFileId }).lean();
      if (dup) { skipped.push(`${orderRef}: this dispatch file already has a bill`); continue; }
    }
    if (orderId && row.total) {
      // Check by VIN + amount (catches same bill regardless of vendor name spelling)
      if (row.vin) {
        const dupVin = await Expense.findOne({
          orderId,
          vin:    row.vin,
          amount: row.total + extrasTotal,
        }).lean();
        if (dupVin) { skipped.push(`${orderRef}: a $${(row.total + extrasTotal).toFixed(2)} bill for this VIN already exists`); continue; }
      }
      // Fallback: same order + same amount within 30 days (any vendor)
      const dup = await Expense.findOne({
        orderId,
        amount: row.total + extrasTotal,
        date:   { $gte: new Date(dateObj - 30 * 24 * 60 * 60 * 1000), $lte: new Date(+dateObj + 30 * 24 * 60 * 60 * 1000) },
        category: "Towing / Transport",
      }).lean();
      if (dup) { skipped.push(`${orderRef}: a $${(row.total + extrasTotal).toFixed(2)} towing bill within 30 days already exists`); continue; }
    }

    const expense = await Expense.create({
      category:      "Towing / Transport",
      taxCategory:   "Cost of Goods Sold (COGS)",
      description:   `Transport — ${row.ymm || ""} — VIN: ${row.vin || ""} — ${row.origin || ""}`.trim().replace(/\s*—\s*$/, ""),
      vendor:        (await canonicalVendor(row.carrier)) || "Unknown Carrier",
      amount:        row.total + extrasTotal,
      date:          dateObj,
      orderId,
      orderRef,
      invoiceNumber: row.loadId || "",
      status:        "unpaid",
      toPay:         row.toPay !== false, // dispatch bills are queued to pay unless unticked
      notes:         row.notes || "",
      billFileName:  row.billFileName || "",
      billMime:      row.billMime     || "",
      lineItems:     validExtras,
      sourceFileId:  row.sourceFileId || "",
    });
    created.push(expense._id);
  }
  return { created: created.length, skipped, ids: created };
}

/**
 * Read a dispatch sheet PDF into the row the bill is made from. Same fields and patterns as the
 * order page's parse-dispatch-url (server.js), minus the copy saved to Drive.
 */
async function parseDispatchSheet(buffer, { orderRef, orderId, sourceFileId } = {}) {
  const text = (await require("pdf-parse")(buffer)).text;
  const vin = ((text.match(/\bVIN\b[\s\S]{0,30}?([A-HJ-NPR-Z0-9]{17})/i) || text.match(/([A-HJ-NPR-Z0-9]{17})/) || [])[1]) || "";
  const ymmRaw = text.match(/Vehicle Year\/Make\/Model\s*\n([^\n]+)/i);
  const ymm = ymmRaw ? ymmRaw[1].replace(/\s+[A-HJ-NPR-Z0-9]{17}.*/, "").trim() : "";
  const totalMatch = text.match(/Total Price[\s\S]{0,30}?\$\s*([\d,]+(?:\.\d{2})?)/i) || text.match(/\$\s*([\d,]+(?:\.\d{2})?)/);
  const total = totalMatch ? parseFloat(totalMatch[1].replace(/,/g, "")) : 0;
  const loadIdMatch = text.match(/Load ID\s*\n([^\n]+)/i) || text.match(/Dispatch Sheet Load ([^\n]+?)(?:\s+Page)/i);
  const loadId = loadIdMatch ? loadIdMatch[1].trim() : "";
  const dateMatch = text.match(/Dispatch Date\s*\n(\d{2}\/\d{2}\/\d{4})/i) || text.match(/(\d{2}\/\d{2}\/\d{4})/);
  const dispatchDate = dateMatch ? dateMatch[1].trim() : "";
  const carrierM = text.match(/^Carrier\s*\n([^\n]+)/m);
  const carrier = carrierM ? carrierM[1].trim() : "";
  const originM = text.match(/^Origin\s*\n([^\n]+)\n([^\n]+)/m);
  const origin = originM ? (originM[1].replace(/-\s*$/, "").trim() + " " + originM[2].trim()).trim() : "";
  return {
    vin, ymm, total, loadId, dispatchDate, origin, carrier, vendor: carrier,
    billMime: "application/pdf",
    orderId: orderId || null, orderRef: orderRef || "", matched: !!orderId,
    notes: loadId ? `Load ID: ${loadId}` : "",
    sourceFileId: sourceFileId || "",
  };
}

module.exports = { applyDispatchRows, parseDispatchSheet };
