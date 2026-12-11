/**
 * Overdue invoice reminder emails.
 *
 * Schedule (anchored to the invoice's due date — due date is normally set
 * from the vehicle's arrival date at invoice-creation time anyway, and is
 * far more reliably populated on older records, so it's the primary anchor;
 * arrivalDate is still used as a fallback for the few invoices missing a
 * due date but not an arrival date):
 *   day 0   (due date)      -> stage 1, first notice
 *   day 3+  (still unpaid)  -> stage 2, reminder
 *   day 7+  (still unpaid)  -> stage 3, overdue notice
 *   day 7+  thereafter      -> every 3 days, until paid
 *
 * Only invoices with status "sent" (not draft, not already paid) and a real
 * customer email are eligible. If the invoice's own customerEmail/arrivalDate
 * is blank, the linked Order's is used instead (many older invoices weren't
 * copied over at creation time, even though the order has it).
 *
 * Customer "Dor Ldor Global Ghana" (an internal entity, not an external
 * customer) is excluded for now per explicit request — handled separately.
 *
 * Runs once daily; wired up from server.js via startInvoiceReminderScheduler().
 */
const Invoice = require("../models/Invoice");
const Order   = require("../models/Order");
const { getGmailAccessToken } = require("../utils/gmail");
const { b64lines } = require("../utils/mime");

// ── Excluded customers (handled separately — see file header) ────────────────
function isExcludedCustomer(name) {
  const norm = (name || "").toUpperCase().replace(/[^A-Z]/g, "");
  return norm === "DORLDORGLOBALGHANA" || norm === "DORLDORGHANA";
}

// ── Anchor date: due date first, then arrival date; either can come from the
// invoice itself or (as a fallback) its linked order ──────────────────────────
function getAnchorDate(inv, order) {
  for (const raw of [inv.dueDate, inv.arrivalDate, order?.arrivalDate]) {
    if (!raw) continue;
    const d = new Date(raw);
    if (!isNaN(d)) return d;
  }
  return null;
}

// ── Customer email: invoice's own, falling back to its linked order's ────────
function resolveEmail(inv, order) {
  const invEmail = (inv.customerEmail || "").trim();
  if (invEmail) return invEmail;
  return (order?.customerEmail || "").trim();
}

function daysBetween(a, b) {
  const MS_DAY = 24 * 60 * 60 * 1000;
  const aMid = new Date(a); aMid.setHours(0, 0, 0, 0);
  const bMid = new Date(b); bMid.setHours(0, 0, 0, 0);
  return Math.round((bMid - aMid) / MS_DAY);
}

function isSameCalendarDay(a, b) {
  if (!a || !b) return false;
  return new Date(a).toDateString() === new Date(b).toDateString();
}

// ── Email content per stage ───────────────────────────────────────────────────
const fmt$ = (n) => `$${Number(n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

// Part payments leave an invoice "sent", so reminders quote what's left, not the total
function amountsOf(inv) {
  const cents = (n) => Math.round(Number(n || 0) * 100);
  const paid = (inv.payments || []).reduce((s, p) => s + cents(p.amount), 0);
  return { paid: paid / 100, owed: Math.max(0, cents(inv.total) - paid) / 100 };
}

function emailContent(inv, stage, daysSince) {
  const ref = inv.orderRef ? ` (Order #${inv.orderRef})` : "";
  const vehicle = inv.vehicle ? ` for your ${inv.vehicle}${inv.vin ? ` (VIN: ${inv.vin})` : ""}` : "";
  const { paid, owed } = amountsOf(inv);
  const amount = paid > 0
    ? `${fmt$(inv.total)}, with a remaining balance of ${fmt$(owed)} after ${fmt$(paid)} received,`
    : fmt$(inv.total);

  if (stage === 1) {
    return {
      subject: `Invoice ${inv.invoiceNumber} — Payment Due${ref}`,
      body: `Hello,\n\nThis is a reminder that Invoice ${inv.invoiceNumber}${vehicle} in the amount of ${amount} is now due.\n\nPlease arrange payment at your earliest convenience. Let us know if you have any questions.\n\nThank you,\nDor Ldor Global`,
    };
  }
  if (stage === 2) {
    return {
      subject: `Reminder: Invoice ${inv.invoiceNumber} — 3 Days Past Due${ref}`,
      body: `Hello,\n\nInvoice ${inv.invoiceNumber}${vehicle} in the amount of ${amount} is now 3 days past due.\n\nPlease arrange payment as soon as possible. Let us know if you have any questions.\n\nThank you,\nDor Ldor Global`,
    };
  }
  if (stage === 3) {
    return {
      subject: `Overdue Notice: Invoice ${inv.invoiceNumber} — 1 Week Past Due${ref}`,
      body: `Hello,\n\nInvoice ${inv.invoiceNumber}${vehicle} in the amount of ${amount} is now one week past due.\n\nPlease arrange payment immediately. Contact us if there is an issue with this invoice.\n\nThank you,\nDor Ldor Global`,
    };
  }
  // Daily notices after the 1-week mark
  return {
    subject: `URGENT: Invoice ${inv.invoiceNumber} — ${daysSince} Days Past Due${ref}`,
    body: `Hello,\n\nInvoice ${inv.invoiceNumber}${vehicle} in the amount of ${amount} remains unpaid, ${daysSince} days past due.\n\nPlease arrange payment right away to avoid further action. Contact us immediately if there is an issue with this invoice.\n\nThank you,\nDor Ldor Global`,
  };
}

// ── Send one reminder email via Gmail, with the invoice PDF attached ─────────
async function sendReminderEmail(inv, stage, daysSince, toEmail) {
  const { subject, body } = emailContent(inv, stage, daysSince);
  const accessToken = await getGmailAccessToken();
  const from = `Dor Ldor Global <${process.env.GMAIL_USER}>`;
  const to = String(toEmail).split(",").map(s => s.trim()).filter(Boolean).join(", ");

  // Same PDF the "Send Invoice" button generates. Best-effort: a PDF-generation
  // failure shouldn't block the reminder itself from going out.
  let pdfBase64 = null;
  try {
    const { generateInvoicePdf } = require("../routes/invoices");
    const order = inv.orderId ? await Order.findById(inv.orderId).lean() : null;
    const pdfBuffer = await generateInvoicePdf(inv, order, { showBalance: true });
    pdfBase64 = pdfBuffer.toString("base64");
  } catch (err) {
    console.warn(`[invoice-reminders] Could not generate PDF for ${inv.invoiceNumber}:`, err.message);
  }

  const boundary = "DDG_REMIND_" + Date.now();
  const mimeLines = pdfBase64
    ? [
        `From: ${from}`,
        `To: ${to}`,
        `Subject: =?UTF-8?B?${Buffer.from(subject).toString("base64")}?=`,
        `MIME-Version: 1.0`,
        `Content-Type: multipart/mixed; boundary="${boundary}"`,
        ``,
        `--${boundary}`,
        `Content-Type: text/plain; charset="UTF-8"`,
        ``,
        body,
        `--${boundary}`,
        `Content-Type: application/pdf; name="Invoice-${inv.invoiceNumber}.pdf"`,
        `Content-Transfer-Encoding: base64`,
        `Content-Disposition: attachment; filename="Invoice-${inv.invoiceNumber}.pdf"`,
        ``,
        b64lines(pdfBase64),
        `--${boundary}--`,
      ]
    : [
        `From: ${from}`,
        `To: ${to}`,
        `Subject: =?UTF-8?B?${Buffer.from(subject).toString("base64")}?=`,
        `MIME-Version: 1.0`,
        `Content-Type: text/plain; charset="UTF-8"`,
        `Content-Transfer-Encoding: 7bit`,
        ``,
        body,
      ];
  const raw = Buffer.from(mimeLines.join("\r\n")).toString("base64url");

  const resp = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
    method: "POST",
    headers: { "Authorization": `Bearer ${accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ raw }),
  });
  const result = await resp.json();
  if (!resp.ok) throw new Error(result.error?.message || `Gmail API error ${resp.status}`);
}

// ── Main job — call once per day, or on-demand for one invoice ───────────────
// dryRun:true computes exactly what would happen (same eligibility/stage
// logic) without sending any email or writing to the database — for testing.
// invoiceId scopes the run to a single invoice (e.g. a per-row "Send Reminder
// Now" button). force:true (only meaningful with invoiceId) sends the
// current urgency-level message right away even if one already went out
// today or this exact stage was already sent before — for a deliberate
// single click, not the daily batch.
async function runInvoiceReminders({ dryRun = false, invoiceId = null, force = false } = {}) {
  const today = new Date();
  const summary = { sent: 0, skippedNoEmail: 0, skippedExcluded: 0, skippedNoAnchor: 0, skippedNotDue: 0, skippedNothingOwed: 0, errors: [], details: [] };

  const query = { status: "sent" };
  if (invoiceId) query._id = invoiceId;
  const invoices = await Invoice.find(query);

  for (const inv of invoices) {
    if (isExcludedCustomer(inv.customerName)) { summary.skippedExcluded++; continue; }

    if (amountsOf(inv).owed <= 0) { summary.skippedNothingOwed++; continue; }

    // Only bother fetching the linked order if the invoice itself is
    // missing something we might need from it.
    const invHasEmail  = !!(inv.customerEmail && inv.customerEmail.trim());
    const invHasAnchor = getAnchorDate(inv) !== null;
    let order = null;
    if ((!invHasEmail || !invHasAnchor) && inv.orderId) {
      order = await Order.findById(inv.orderId).select("customerEmail arrivalDate").lean();
    }

    const email = resolveEmail(inv, order);
    if (!email) { summary.skippedNoEmail++; continue; }

    const anchor = getAnchorDate(inv, order);
    if (!anchor) { summary.skippedNoAnchor++; continue; }

    const daysSince = daysBetween(anchor, today);
    if (daysSince < 0) { summary.skippedNotDue++; continue; } // hasn't arrived / isn't due yet

    // Target stage based on how overdue it actually is right now — not just
    // "one stage past whatever we last sent". An invoice that's already 61
    // days overdue the first time this job ever runs should get an urgent
    // notice immediately, not a friendly "just due today" one that slowly
    // catches up one stage per day over the next week.
    const targetStage = daysSince >= 7 ? 3 : daysSince >= 3 ? 2 : 1;

    let stageToSend = null;
    if (targetStage > inv.reminderStage) {
      stageToSend = targetStage; // first time reaching this urgency level
    } else if (inv.reminderStage >= 3 && daysSince >= 7) {
      // Already past the 1-week notice — repeat every 3 days.
      const lastSent = inv.lastReminderSentAt ? new Date(inv.lastReminderSentAt) : null;
      const daysSinceLast = lastSent ? daysBetween(lastSent, today) : 999;
      if (daysSinceLast >= 3) {
        // Stage 4 tells emailContent() to use escalating "URGENT: N days past due" wording.
        stageToSend = 4;
      }
    } else if (force) {
      // Explicit single-invoice resend — ignore the "already sent today" /
      // "already at this stage" gates and just resend the current level.
      stageToSend = inv.reminderStage >= 3 ? 4 : targetStage;
    }

    if (stageToSend === null) continue;

    if (dryRun) {
      summary.sent++;
      summary.details.push({
        invoiceNumber: inv.invoiceNumber, customerEmail: email,
        emailFromOrder: !inv.customerEmail?.trim() && !!email,
        daysSince, stageToSend, anchor: anchor.toISOString().slice(0, 10),
        subject: emailContent(inv, stageToSend, daysSince).subject,
      });
      continue;
    }

    try {
      await sendReminderEmail(inv, stageToSend, daysSince, email);
      inv.reminderStage      = Math.max(inv.reminderStage, stageToSend);
      inv.lastReminderSentAt = today;
      await inv.save();
      summary.sent++;
      console.log(`[invoice-reminders] Sent stage ${stageToSend} reminder for ${inv.invoiceNumber} (${daysSince}d) to ${email}`);
    } catch (err) {
      summary.errors.push({ invoiceNumber: inv.invoiceNumber, error: err.message });
      console.error(`[invoice-reminders] Failed to send for ${inv.invoiceNumber}:`, err.message);
    }
  }

  console.log(`[invoice-reminders] Run complete${dryRun ? " (dry run)" : ""}:`, summary);
  return summary;
}

// ── Daily scheduler — 9:00 AM Eastern, DST-aware ──────────────────────────────
function easternUtcOffsetHours(date) {
  const tzPart = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    timeZoneName: "shortOffset",
  }).formatToParts(date).find(p => p.type === "timeZoneName")?.value || "GMT-5";
  const m = tzPart.match(/GMT([+-]\d+)/);
  return m ? -parseInt(m[1], 10) : 5;
}
function msUntil9amEastern() {
  const now    = new Date();
  const offset = easternUtcOffsetHours(now);
  const next   = new Date(now);
  next.setUTCHours(9 + offset, 0, 0, 0);
  if (next <= now) next.setUTCDate(next.getUTCDate() + 1);
  return next - now;
}

function startInvoiceReminderScheduler() {
  const delay = msUntil9amEastern();
  console.log(`[invoice-reminders] Scheduled — first run in ${Math.round(delay / 60000)} min (9 AM Eastern)`);
  const health = require("./botHealth");
  health.watch("invoice-reminders", "Invoice reminders", 24 * 60 * 60 * 1000);
  const run = () => runInvoiceReminders()
    .then(s => s.errors.length && !s.sent ? health.fail("invoice-reminders", s.errors[0].error) : health.ok("invoice-reminders"))
    .catch(e => { health.fail("invoice-reminders", e); console.error("[invoice-reminders] Run failed:", e.message); });
  setTimeout(() => {
    run();
    setInterval(run, 24 * 60 * 60 * 1000);
  }, delay);
}

module.exports = { runInvoiceReminders, startInvoiceReminderScheduler, isExcludedCustomer, getAnchorDate, resolveEmail };
