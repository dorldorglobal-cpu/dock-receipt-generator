const express = require("express");
const router  = express.Router();
const Vendor  = require("../models/Vendor");
const Expense = require("../models/Expense");
const Order   = require("../models/Order");
const { applyBankFields, decrypt } = require("../utils/bankCrypt");

const esc = (s) => (s || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// ── Wave paste parser ─────────────────────────────────────────────────────────
function parseWavePaste(text) {
  // Wave copies as a tab-separated table — normalise "Vendor\tName" → "Vendor\nName"
  const normalised = text.replace(/^vendor\t/gim, "Vendor\n");

  const lines = normalised.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const vendors = [];
  const SKIP = /^(vendor|type|name|email|direct deposit|actions|import from|add a vendor|not available|create bill|vendors|loading|\d+)$/i;

  let i = 0;
  while (i < lines.length) {
    if (/^vendor$/i.test(lines[i])) {
      const nameLine    = lines[i + 1] || "";
      const contactLine = lines[i + 2] || "";

      if (nameLine && !SKIP.test(nameLine)) {
        const isContact = contactLine &&
          !SKIP.test(contactLine) &&
          !/^vendor$/i.test(contactLine) &&
          !/\d{4,}/.test(contactLine) &&
          !/@/.test(contactLine) &&   // skip raw email addresses
          contactLine.length < 60;

        vendors.push({
          name:        nameLine,
          contactName: isContact ? contactLine : "",
          category:    "Towing / Transport",
        });
        i += isContact ? 3 : 2;
        continue;
      }
    }
    i++;
  }
  return vendors;
}

// ── Document parser (invoice / dispatch / bill paste) ────────────────────────
function parseDocument(text) {
  const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const full  = text;

  // ── Vendor name ────────────────────────────────────────────────────────────
  let vendor = "";

  // Central Dispatch carrier block
  const cdCarrier = lines.findIndex(l => /^carrier info$/i.test(l));
  if (cdCarrier !== -1 && lines[cdCarrier + 1]) {
    vendor = lines[cdCarrier + 1];
  }

  // "From:" or "Bill From:" or "Vendor:" patterns
  if (!vendor) {
    const fromLine = lines.find(l => /^(from|bill from|vendor|billed by|company)\s*:/i.test(l));
    if (fromLine) vendor = fromLine.replace(/^[^:]+:\s*/i, "").trim();
  }

  // Invoice header — first all-caps line that looks like a company
  if (!vendor) {
    const caps = lines.find(l => /^[A-Z][A-Z\s,\.]{5,}$/.test(l) && !/^(INVOICE|BILL|RECEIPT|STATEMENT|DATE|TOTAL|AMOUNT|DUE|FROM|TO|NOTE)/i.test(l));
    if (caps) vendor = caps;
  }

  // ── Contact name ───────────────────────────────────────────────────────────
  let contactName = "";
  if (cdCarrier !== -1) {
    const cLine = lines[cdCarrier + 2] || "";
    if (cLine && !/^[\d\(\-\+]/.test(cLine) && cLine.length < 50) contactName = cLine;
  }

  // ── Phone ──────────────────────────────────────────────────────────────────
  const phoneMatch = full.match(/\(?\d{3}\)?[\s\-\.]?\d{3}[\s\-\.]?\d{4}/);
  const phone = phoneMatch ? phoneMatch[0] : "";

  // ── Amount ─────────────────────────────────────────────────────────────────
  // Look for Load Info / Total / Amount Due / Invoice Total
  let amount = "";

  const loadInfo = lines.findIndex(l => /^load info$/i.test(l));
  if (loadInfo !== -1) {
    const next = lines[loadInfo + 1] || "";
    const m = next.match(/^\$?(\d+(?:\.\d{2})?)$/);
    if (m) amount = m[1];
  }

  if (!amount) {
    const totalLine = lines.find(l => /^(total|amount due|invoice total|balance due|subtotal)\s*:?\s*\$?([\d,]+(?:\.\d{2})?)/i.test(l));
    if (totalLine) {
      const m = totalLine.match(/\$?([\d,]+(?:\.\d{2})?)\s*$/);
      if (m) amount = m[1].replace(/,/g, "");
    }
  }

  if (!amount) {
    const dollarAmounts = full.match(/\$\s*([\d,]+(?:\.\d{2})?)/g) || [];
    if (dollarAmounts.length === 1) {
      amount = dollarAmounts[0].replace(/[$,\s]/g, "");
    } else if (dollarAmounts.length > 1) {
      // Take the largest amount (likely the total)
      const nums = dollarAmounts.map(s => parseFloat(s.replace(/[$,\s]/g, "")));
      amount = String(Math.max(...nums));
    }
  }

  // ── Date ───────────────────────────────────────────────────────────────────
  let date = "";
  const dateMatch = full.match(/\b(\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4})\b/);
  if (dateMatch) {
    try { date = new Date(dateMatch[1]).toISOString().slice(0, 10); } catch {}
  }
  if (!date) {
    const isoMatch = full.match(/\b(\d{4}-\d{2}-\d{2})\b/);
    if (isoMatch) date = isoMatch[1];
  }
  if (!date) date = new Date().toISOString().slice(0, 10);

  // ── Invoice number ─────────────────────────────────────────────────────────
  let invoiceNumber = "";
  const invLine = lines.find(l => /invoice\s*(?:no\.?|num(?:ber)?|#)?\s*:?\s*[\w\-]+/i.test(l));
  if (invLine) {
    const im = invLine.match(/invoice\s*(?:no\.?|num(?:ber)?|#)?\s*:?\s*([\w\-]+)/i);
    if (im) invoiceNumber = im[1];
  }
  // Also check standalone patterns like "#12345" or "INV-0042"
  if (!invoiceNumber) {
    const standalone = full.match(/\b(INV[-#]?\d+|\d{4,})\b/);
    if (standalone) invoiceNumber = standalone[1];
  }

  // ── Description ────────────────────────────────────────────────────────────
  let description = "";
  // Central Dispatch — vehicle info
  const vehicleLine = lines.find(l => /\b(VIN|vin)\b/.test(l) || /\b(20\d{2}|19\d{2})\s+[A-Z]/.test(l));
  if (vehicleLine) description = vehicleLine.trim();

  // Fall back to invoice line for description if nothing else found
  if (!description && invLine) description = invLine.trim();

  // ── Category guess ─────────────────────────────────────────────────────────
  let category = "General Overhead";
  if (/dispatch|carrier|pickup|delivery|tow|transport/i.test(full)) category = "Towing / Transport";
  else if (/ocean|vessel|sailing|booking|container|freight/i.test(full)) category = "Ocean Freight";
  else if (/port|terminal|storage|handling|dockage/i.test(full)) category = "Port / Terminal Fees";
  else if (/warehouse|loader|loading|lashing/i.test(full)) category = "Loaders & Warehouses";
  else if (/software|subscription|saas|license/i.test(full)) category = "Software";
  else if (/attorney|legal|law|counsel|notary/i.test(full)) category = "Legal Fees";
  else if (/fedex|usps|ups|dhl|postage|stamp|office supply|supplies|stationery|internet|phone|mobile|utility|bank fee|wire fee/i.test(full)) category = "Office & Admin";

  // ── Order ref ──────────────────────────────────────────────────────────────
  let orderRef = "";
  const refMatch = full.match(/ref(?:erence)?\s*#?\s*:?\s*([A-Z0-9\-]+)/i);
  if (refMatch) orderRef = refMatch[1];

  return { vendor, contactName, phone, amount, date, description, category, orderRef, invoiceNumber };
}

// ── GET /api/vendors ──────────────────────────────────────────────────────────
router.get("/", async (req, res) => {
  try {
    const { search, category } = req.query;
    // ?names=1 — just the names (dropdowns); skips the per-vendor bill totals
    if (req.query.names) {
      const [recs, expNames] = await Promise.all([
        Vendor.find({}).select("name").lean(),
        Expense.distinct("vendor", { vendor: { $nin: ["", null] } }),
      ]);
      const seen = new Map();
      for (const n of [...recs.map(r => r.name), ...expNames]) { const k = (n || "").toLowerCase().trim(); if (k && !seen.has(k)) seen.set(k, n.trim()); }
      return res.json([...seen.values()].sort((a, b) => a.localeCompare(b)).map(name => ({ name })));
    }
    const q = {};
    if (category) q.category = category;
    if (search) {
      const v = esc(search);
      q.$or = [
        { name:        { $regex: v, $options: "i" } },
        { contactName: { $regex: v, $options: "i" } },
        { email:       { $regex: v, $options: "i" } },
        { phone:       { $regex: v, $options: "i" } },
        { category:    { $regex: v, $options: "i" } },
      ];
    }

    const vendors = await Vendor.find(q).sort({ name: 1 }).lean();

    // Also pull every distinct vendor name from expense history and merge in
    // any that don't already have a Vendor record. These have no category, so
    // a category filter excludes them; the search applies to their name.
    const expVendorNames = category ? [] : await Expense.distinct("vendor", {
      vendor: search ? { $regex: esc(search), $options: "i" } : { $nin: ["", null] },
    });
    const knownNames = new Set(vendors.map(v => v.name.toLowerCase().trim()));
    for (const name of expVendorNames) {
      const key = (name || "").toLowerCase().trim();
      if (key && !knownNames.has(key)) {
        vendors.push({ _id: null, name, category: "", fromExpenses: true });
        knownNames.add(key);
      }
    }
    vendors.sort((a, b) => a.name.localeCompare(b.name));

    // Attach expense summary per vendor
    const allExpenses = await Expense.find({ vendor: { $nin: ["", null] } })
      .select("vendor amount status").lean();

    const expMap = {};
    for (const e of allExpenses) {
      const key = (e.vendor || "").toLowerCase().trim();
      if (!expMap[key]) expMap[key] = { total: 0, unpaid: 0, count: 0 };
      expMap[key].total  += e.amount || 0;
      expMap[key].count++;
      if (e.status === "unpaid") expMap[key].unpaid += e.amount || 0;
    }

    const result = vendors.map(v => {
      const key = v.name.toLowerCase().trim();
      const stats = expMap[key] || { total: 0, unpaid: 0, count: 0 };
      return { ...v, totalPaid: stats.total, unpaidAmount: stats.unpaid, expenseCount: stats.count };
    });

    res.json(result);
  } catch (err) {
    console.error("Vendors fetch error:", err);
    res.status(500).json({ error: "Failed to fetch vendors" });
  }
});

// ── GET /api/vendors/:id/expenses ─────────────────────────────────────────────
router.get("/:id/expenses", async (req, res) => {
  try {
    const vendor = await Vendor.findById(req.params.id).lean();
    if (!vendor) return res.status(404).json({ error: "Not found" });
    const expenses = await Expense.find({
      vendor: { $regex: `^${esc(vendor.name)}$`, $options: "i" }
    }).sort({ date: -1 }).lean();
    res.json(expenses);
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch vendor expenses" });
  }
});

// ── GET /api/vendors/bank-last4?names=A|B — account last 4 per vendor name ────
// For bill-entry screens (dispatch / bills): "acc# ••1234" under the carrier, or
// "acc# —" when none is on file. Names are matched loosely like bill imports.
let bankLookupCache = null;
// Any vendor change (save, bank import, merge …) refreshes it so a new acc# shows at once
router.use((req, res, next) => { if (req.method !== "GET") bankLookupCache = null; next(); });
router.get("/bank-last4", async (req, res) => {
  try {
    const names = String(req.query.names || "").split("|").map(s => s.trim()).filter(Boolean).slice(0, 200);
    if (!names.length) return res.json({});
    // Quick name match against the vendor list (case, punctuation, LLC/INC ignored;
    // "Castle Auto" also finds "Castle Auto Transportation"). Kept for 60 s.
    const { normVendorName, sameVendor } = require("../utils/vendorMatch");
    const now = Date.now();
    if (!bankLookupCache || now - bankLookupCache.at > 60000) {
      const recs = await Vendor.find({}).select("name bankAccountLast4 bankName").lean();
      bankLookupCache = { at: now, recs, byNorm: new Map(recs.map(r => [normVendorName(r.name), r])) };
    }
    const { recs, byNorm } = bankLookupCache;
    const out = {};
    for (const n of names) {
      const r = byNorm.get(normVendorName(n))
        || recs.filter(x => sameVendor(x.name, n)).sort((a, b) => (b.bankAccountLast4 ? 1 : 0) - (a.bankAccountLast4 ? 1 : 0))[0];
      out[n] = { vendor: r?.name || "", last4: r?.bankAccountLast4 || "", bankName: r?.bankName || "" };
    }
    res.json(out);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── GET /api/vendors/:id/bank — full account + routing numbers (decrypted) ────
// Only on request (the Show button); lists carry just the last 4.
router.get("/:id/bank", async (req, res) => {
  try {
    const v = await Vendor.findById(req.params.id).select("+bankAccountEnc +bankRoutingEnc name").lean();
    if (!v) return res.status(404).json({ error: "Not found" });
    console.log(`[vendors] bank details viewed: ${v.name}`);
    res.json({ account: decrypt(v.bankAccountEnc), routing: decrypt(v.bankRoutingEnc) });
  } catch (err) {
    res.status(500).json({ error: `Couldn't read bank details: ${err.message}` });
  }
});

// ── Bank details import from Excel / CSV ──────────────────────────────────────
// preview: read the sheet, find the vendor / account / routing / bank / name-on-
// account columns by their headers, match each row to a vendor (same loose
// matching as bill imports), validate. Nothing is saved. apply: save the rows
// the user kept (numbers encrypted with the server's key).
const bankUpload = require("multer")({ storage: require("multer").memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });
const HDR = {
  holder:  /name\s*on\s*(the\s*)?acc|acc(ount|t)?\.?\s*(holder|name)|beneficiary\s*name|holder/i,
  routing: /rout|\brtn\b|\baba\b|transit/i,
  account: /acc(oun)?t?\.?\s*(#|no\b|num|number)?|\bacct\b|account/i,
  bank:    /^\s*bank(\s*name)?\s*$|bank\s*name|financial\s*inst/i,
  type:    /type/i,
  name:    /vendor|company|payee|beneficiary|supplier|business|trucker|carrier|^\s*name\s*$/i,
};
function bankColumns(header) {
  const cols = {};
  header.forEach((h, i) => {
    const s = String(h || "").trim();
    if (!s) return;
    for (const k of ["holder", "routing", "bank", "type", "account", "name"]) {
      if (cols[k] === undefined && HDR[k].test(s)) {
        if (k === "account" && (HDR.holder.test(s) || HDR.routing.test(s) || HDR.type.test(s))) continue;
        if (k === "name" && HDR.holder.test(s)) continue;
        if (k === "type" && !/acc/i.test(s) && !/^\s*type\s*$/i.test(s)) continue;
        cols[k] = i; break;
      }
    }
  });
  return cols;
}

router.post("/bank-import/preview", bankUpload.single("file"), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: "No file uploaded" });
    const XLSX = require("xlsx");
    const wb = XLSX.read(req.file.buffer, { type: "buffer", raw: false });
    const { makeCanonicalizer, normVendorName } = require("../utils/vendorMatch");
    const canon = await makeCanonicalizer();
    const recs = await Vendor.find({}).select("name bankAccountLast4").lean();
    const recByName = new Map(recs.map(r => [r.name.toLowerCase().trim(), r]));
    const expNames = new Set((await Expense.distinct("vendor", { vendor: { $nin: ["", null] } })).map(n => n.toLowerCase().trim()));
    const digits = v => String(v ?? "").replace(/[\s-]/g, "").replace(/\.0+$/, "");

    const rows = [], sheets = [];
    for (const sn of wb.SheetNames) {
      const grid = XLSX.utils.sheet_to_json(wb.Sheets[sn], { header: 1, defval: "", raw: false });
      // Header row: first row (within the top 15) that has a name column and an account column
      let hi = -1, cols = {};
      for (let i = 0; i < Math.min(grid.length, 15); i++) {
        const c = bankColumns(grid[i]);
        if (c.name !== undefined && c.account !== undefined) { hi = i; cols = c; break; }
      }
      if (hi < 0) { sheets.push({ sheet: sn, skipped: "no vendor + account columns found" }); continue; }
      sheets.push({ sheet: sn, columns: Object.fromEntries(Object.entries(cols).map(([k, i]) => [k, String(grid[hi][i])])) });
      for (let r = hi + 1; r < grid.length; r++) {
        const line = grid[r];
        const name = String(line[cols.name] ?? "").trim();
        const account = digits(line[cols.account]);
        const routing = cols.routing !== undefined ? digits(line[cols.routing]) : "";
        if (!name && !account) continue;
        const row = {
          sheet: sn, line: r + 1, name, account, routing,
          bankName: cols.bank   !== undefined ? String(line[cols.bank]   ?? "").trim() : "",
          holder:   cols.holder !== undefined ? String(line[cols.holder] ?? "").trim() : "",
          accountType: cols.type !== undefined ? (/sav/i.test(line[cols.type]) ? "Savings" : /check|chk/i.test(line[cols.type]) ? "Checking" : "") : "",
        };
        // Match to a vendor
        const c = name ? canon(name) : "";
        const rec = c ? recByName.get(c.toLowerCase().trim()) : null;
        row.vendorName = rec ? rec.name : (c && expNames.has(c.toLowerCase().trim()) ? c : "");
        row.vendorId = rec?._id || null;
        row.existingLast4 = rec?.bankAccountLast4 || "";
        row.status = rec ? "match" : row.vendorName ? "match-bills" : "not found";
        // Validate
        try { applyBankFields({ bankAccount: account, bankRouting: routing }); }
        catch (e) { row.status = "bad"; row.error = e.message; }
        if (!account) { row.status = "bad"; row.error = "No account number"; }
        row.accountLast4 = account.slice(-4);
        row.routingLast4 = routing.slice(-4);
        row.keep = row.status === "match" || row.status === "match-bills";
        rows.push(row);
      }
    }
    // Same vendor twice in the file — keep the first, flag the rest
    const seen = new Set();
    for (const r of rows) {
      if (!r.vendorName) continue;
      const k = normVendorName(r.vendorName);
      if (seen.has(k)) { r.status = "duplicate"; r.keep = false; r.error = "Same vendor appears earlier in the file"; }
      seen.add(k);
    }
    res.json({ sheets, rows });
  } catch (err) {
    console.error("bank-import preview error:", err);
    res.status(500).json({ error: `Couldn't read the file: ${err.message}` });
  }
});

router.post("/bank-import/apply", async (req, res) => {
  try {
    const rows = (req.body?.rows || []).filter(r => r && r.vendorName && r.account);
    let saved = 0;
    const errors = [];
    for (const r of rows) {
      try {
        const set = applyBankFields({
          bankAccount: r.account, bankRouting: r.routing || "",
          ...(r.bankName ? { bankName: r.bankName } : {}),
          ...(r.holder ? { bankAccountName: r.holder } : {}),
          ...(r.accountType ? { bankAccountType: r.accountType } : {}),
        });
        const existing = r.vendorId ? await Vendor.findById(r.vendorId).select("_id").lean()
          : await Vendor.findOne({ name: { $regex: `^${esc(r.vendorName.trim())}$`, $options: "i" } }).select("_id").lean();
        if (existing) await Vendor.updateOne({ _id: existing._id }, { $set: set });
        else await Vendor.create({ name: r.vendorName.trim(), ...set });   // vendor that only existed on bills
        saved++;
      } catch (e) { errors.push(`${r.vendorName}: ${e.message}`); }
    }
    console.log(`[vendors] bank import: ${saved} saved, ${errors.length} errors`);
    res.json({ saved, errors });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── POST /api/vendors ─────────────────────────────────────────────────────────
router.post("/", async (req, res) => {
  try {
    const { name } = req.body;
    if (!name?.trim()) return res.status(400).json({ error: "Vendor name is required." });
    const vendor = await Vendor.create(applyBankFields(req.body));
    const { bankAccountEnc, bankRoutingEnc, ...safe } = vendor.toObject();
    res.status(201).json(safe);
  } catch (err) {
    if (err.status === 400) return res.status(400).json({ error: err.message });
    console.error("Vendor create error:", err);
    res.status(500).json({ error: "Failed to create vendor" });
  }
});

// ── GET /api/vendors/email-suggestions — trucker emails recoverable from DRs
// already sent ("DR Sent — Driver: x@y" on the order timeline), for truckers
// with no email on file. Each comes with flags so doubtful ones get a look:
// shared (same email turned up for another trucker), multiple (more than one
// address), odd (doesn't end like a normal address, e.g. "gmail.comg").
router.get("/email-suggestions", async (req, res) => {
  try {
    const { makeCanonicalizer, emailList } = require("../utils/vendorMatch");
    const canon = await makeCanonicalizer();
    const [orders, towing, vendors] = await Promise.all([
      Order.find({ "timeline.action": "DR Sent" }).select("refNumber dispatchCarrier timeline").lean(),
      Expense.find({ category: "Towing / Transport", orderRef: { $nin: ["", null] } }).select("orderRef vendor").lean(),
      Vendor.find({}).select("name email").lean(),
    ]);
    const towByRef = Object.fromEntries(towing.map(e => [e.orderRef, e.vendor]));
    const hasEmail = new Set(vendors.filter(v => emailList(v.email).length).map(v => v.name.toLowerCase().trim()));

    const byVendor = new Map();   // trucker → { emails: Map(email → count), orders: Set }
    const byEmail  = new Map();   // email → Set(trucker)
    for (const o of orders) {
      const emails = o.timeline.filter(t => t.action === "DR Sent")
        .flatMap(t => emailList((t.details || "").match(/Driver:\s*([^|]+)/i)?.[1] || ""));
      if (!emails.length) continue;
      const name = canon(o.dispatchCarrier || towByRef[o.refNumber] || "");
      if (!name || hasEmail.has(name.toLowerCase().trim())) continue;
      if (!byVendor.has(name)) byVendor.set(name, { emails: new Map(), orders: new Set() });
      const v = byVendor.get(name);
      v.orders.add(o.refNumber);
      for (const e of emails) {
        v.emails.set(e, (v.emails.get(e) || 0) + 1);
        (byEmail.get(e) || byEmail.set(e, new Set()).get(e)).add(name);
      }
    }

    const okEnding = /\.(com|net|org|us|biz|info|co|io|me|edu|gov|ca|mx)$/i;
    const out = [...byVendor.entries()].map(([vendor, v]) => {
      const ranked = [...v.emails.entries()].sort((a, b) => b[1] - a[1]);
      const email = ranked[0][0];
      const sharedWith = [...(byEmail.get(email) || [])].filter(n => n !== vendor);
      const flags = [];
      if (sharedWith.length) flags.push(`also used for ${sharedWith.slice(0, 2).join(", ")}${sharedWith.length > 2 ? "…" : ""}`);
      if (ranked.length > 1) flags.push(`${ranked.length} different addresses`);
      if (!okEnding.test(email)) flags.push("address looks mistyped");
      return { vendor, email, others: ranked.slice(1).map(r => r[0]), drCount: v.orders.size, orders: [...v.orders].slice(-3), flags };
    }).sort((a, b) => a.flags.length - b.flags.length || a.vendor.localeCompare(b.vendor));
    res.json(out);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── POST /api/vendors/save-emails — body { items: [{ vendor, email }] }
router.post("/save-emails", async (req, res) => {
  try {
    const { saveVendorEmail, makeCanonicalizer } = require("../utils/vendorMatch");
    const canon = await makeCanonicalizer(); // one vendor-list load for the whole batch
    let saved = 0;
    for (const { vendor, email } of (req.body?.items || [])) {
      if (vendor && email && await saveVendorEmail(vendor, email, "Towing / Transport", canon)) saved++;
    }
    res.json({ saved });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── POST /api/vendors/merge — fold one vendor name (and its bills) into another
// Body: { keepName, mergeName }. Every bill under mergeName is renamed to the
// kept vendor; contact details the kept record lacks are copied over; the
// merged Vendor record is removed.
router.post("/merge", async (req, res) => {
  try {
    const keepName  = (req.body.keepName  || "").trim();
    const mergeName = (req.body.mergeName || "").trim();
    if (!keepName || !mergeName) return res.status(400).json({ error: "Both vendor names are required." });
    if (keepName.toLowerCase() === mergeName.toLowerCase()) return res.status(400).json({ error: "Pick two different vendors." });

    const exact = (n) => ({ $regex: `^${esc(n)}$`, $options: "i" });
    // +bank fields: they're hidden by default and would otherwise be lost in a merge
    const keep = await Vendor.findOne({ name: exact(keepName) }).select("+bankAccountEnc +bankRoutingEnc");
    const gone = await Vendor.findOne({ name: exact(mergeName) }).select("+bankAccountEnc +bankRoutingEnc").lean();
    const finalName = keep?.name || keepName;

    const { modifiedCount } = await Expense.updateMany({ vendor: exact(mergeName) }, { $set: { vendor: finalName } });

    if (gone && keep) {
      for (const f of ["contactName", "phone", "email", "address", "city", "state", "zip", "category", "notes", "releaseEmails", "bankName", "bankAccountName", "bankAccountType"]) {
        if (!keep[f] && gone[f]) keep[f] = gone[f];
      }
      // Bank account + routing travel together (encrypted values and their last 4)
      if (!keep.bankAccountEnc && gone.bankAccountEnc) {
        keep.bankAccountEnc = gone.bankAccountEnc; keep.bankAccountLast4 = gone.bankAccountLast4 || "";
        keep.bankUpdatedAt = gone.bankUpdatedAt || new Date();
      }
      if (!keep.bankRoutingEnc && gone.bankRoutingEnc) {
        keep.bankRoutingEnc = gone.bankRoutingEnc; keep.bankRoutingLast4 = gone.bankRoutingLast4 || "";
      }
      await keep.save();
      await Vendor.deleteOne({ _id: gone._id });
    } else if (gone) {
      // Only the merged name had a Vendor record — it becomes the kept vendor
      await Vendor.updateOne({ _id: gone._id }, { $set: { name: finalName } });
    }

    res.json({ success: true, name: finalName, billsMoved: modifiedCount });
  } catch (err) {
    console.error("Vendor merge error:", err);
    res.status(500).json({ error: "Failed to merge vendors" });
  }
});

// ── POST /api/vendors/import-wave — bulk import from Wave paste ───────────────
router.post("/import-wave", async (req, res) => {
  try {
    const { text } = req.body;
    if (!text) return res.status(400).json({ error: "No text provided" });

    const parsed = parseWavePaste(text);
    let created = 0, skipped = 0;
    const newVendors = [];

    for (const v of parsed) {
      const exists = await Vendor.findOne({
        name: { $regex: `^${esc(v.name)}$`, $options: "i" }
      }).lean();
      if (exists) { skipped++; continue; }
      const vendor = await Vendor.create(v);
      newVendors.push(vendor);
      created++;
    }

    res.json({ created, skipped, total: parsed.length, vendors: newVendors });
  } catch (err) {
    console.error("Wave import error:", err);
    res.status(500).json({ error: "Import failed" });
  }
});

// ── POST /api/vendors/parse-document — parse invoice / dispatch text ──────────
router.post("/parse-document", (req, res) => {
  try {
    const { text } = req.body;
    if (!text) return res.status(400).json({ error: "No text provided" });
    const result = parseDocument(text);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: "Parse failed" });
  }
});

// ── PUT /api/vendors/:id ──────────────────────────────────────────────────────
router.put("/:id", async (req, res) => {
  try {
    const { _id, createdAt, updatedAt, __v, ...raw } = req.body || {};
    const body = applyBankFields(raw);
    // A vendor that only exists on bills has no record yet (the list sends id "null") —
    // save it as a new record, or onto an existing one with the same name
    if (!require("mongoose").isValidObjectId(req.params.id)) {
      if (!body.name?.trim()) return res.status(400).json({ error: "Vendor name is required." });
      const existing = await Vendor.findOne({ name: { $regex: `^${esc(body.name.trim())}$`, $options: "i" } });
      const saved = existing
        ? await Vendor.findByIdAndUpdate(existing._id, { $set: body }, { new: true, runValidators: true })
        : await Vendor.create(body);
      return res.json(saved);
    }
    const updated = await Vendor.findByIdAndUpdate(
      req.params.id, { $set: body }, { new: true, runValidators: true }
    );
    if (!updated) return res.status(404).json({ error: "Not found" });
    res.json(updated);
  } catch (err) {
    if (err.status === 400) return res.status(400).json({ error: err.message });
    console.error("Vendor update error:", err);
    res.status(500).json({ error: `Failed to update vendor: ${err.message}` });
  }
});

// ── DELETE /api/vendors/:id ───────────────────────────────────────────────────
router.delete("/:id", async (req, res) => {
  try {
    const vendor = await Vendor.findById(req.params.id).lean();
    if (!vendor) return res.status(404).json({ error: "Not found" });

    const expCount = await Expense.countDocuments({
      vendor: { $regex: `^${esc(vendor.name)}$`, $options: "i" }
    });
    if (expCount > 0) {
      return res.status(400).json({
        error: `Cannot delete — this vendor has ${expCount} expense${expCount !== 1 ? "s" : ""} on record.`
      });
    }

    await Vendor.findByIdAndDelete(req.params.id);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: "Failed to delete vendor" });
  }
});

module.exports = router;
