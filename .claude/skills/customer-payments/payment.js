// Apply a customer's payment (wire, Zelle, etc.) across invoices in the DDG app.
// Talks to the app's own API on the local backend (start it with preview_start "backend-dev").
//
//   node payment.js check  plan.json   → looks up every line, prints balance / paid / short. Changes nothing.
//   node payment.js apply  plan.json   → for each line: adds a "Discount" line for the short (if any),
//                                         then records the payment. Skips a line whose balance changed
//                                         since `check`, or whose key doesn't match exactly one invoice.
//
// plan.json:
// {
//   "total": 23237,                       // what the customer actually sent
//   "method": "Wire",                     // Wire | Zelle | ACH | Check ...
//   "date": "2026-12-03",
//   "note": "MNM (Musa) wire $23,237",   // who/what — goes on each payment and in the discount line
//   "writeOffShorts": true,               // true = short becomes a Discount line so the invoice is paid
//   "lines": [ { "key": "E94912", "amount": 2500 },      // key = VIN last 6 OR order ref #
//              { "key": "14334",  "amount": 1867 } ]
// }
const fs = require("fs");
const API = process.env.API || "http://localhost:4000/api/invoices";
const [mode, file] = process.argv.slice(2);
if (!["check", "apply"].includes(mode) || !file) { console.log("usage: node payment.js check|apply plan.json"); process.exit(1); }
const plan = JSON.parse(fs.readFileSync(file, "utf8"));
const r2 = (n) => Math.round(n * 100) / 100;
const paidOn = (i) => (i.payments || []).reduce((s, p) => s + (p.amount || 0), 0);
const money = (n) => "$" + Number(n).toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 2 });

async function find(key) {
  const k = String(key).trim().toUpperCase();
  const list = await (await fetch(API + "?search=" + encodeURIComponent(k))).json();
  const exact = list.filter((i) => String(i.vin || "").toUpperCase().endsWith(k) || String(i.orderRef || "") === k);
  return exact.length ? exact : list;
}

(async () => {
  let sumPaid = 0, sumBal = 0, problems = 0;
  const rows = [];
  for (const { key, amount } of plan.lines) {
    sumPaid += amount;
    const hits = await find(key);
    if (hits.length !== 1) {
      problems++;
      rows.push({ key, amount, problem: hits.length ? `${hits.length} invoices match: ` + hits.map((i) => `${i.invoiceNumber} ref ${i.orderRef} ${i.customerName}`).join("; ") : "no invoice found" });
      continue;
    }
    const inv = hits[0], bal = r2(Math.max(0, (inv.total || 0) - paidOn(inv)));
    if (String(inv.status).toLowerCase() === "paid") {
      problems++;
      rows.push({ key, amount, problem: `${inv.invoiceNumber} (ref ${inv.orderRef}) is ALREADY PAID. Posted before?` });
      continue;
    }
    sumBal += bal;
    rows.push({ key, amount, inv, bal, short: r2(bal - amount) });
  }

  console.log("key | invoice | ref | customer | vehicle | status | balance | paid | short");
  for (const r of rows) {
    if (r.problem) { console.log(`${r.key} | PROBLEM: ${r.problem} | paid ${money(r.amount)}`); continue; }
    const s = r.short > 0 ? money(r.short) : r.short < 0 ? `OVERPAID ${money(-r.short)}` : "0";
    console.log(`${r.key} | ${r.inv.invoiceNumber} | ${r.inv.orderRef} | ${r.inv.customerName} | ${r.inv.vehicle} | ${r.inv.status} | ${money(r.bal)} | ${money(r.amount)} | ${s}`);
  }
  console.log(`\nLines add up to ${money(r2(sumPaid))}; customer sent ${money(plan.total)} → ${Math.abs(r2(sumPaid) - plan.total) < 0.005 ? "MATCHES" : "DOES NOT MATCH (off by " + money(r2(plan.total - sumPaid)) + ")"}`);
  console.log(`Balances total ${money(r2(sumBal))}; total short ${money(r2(sumBal - sumPaid))}`);
  if (mode === "check") return;

  if (problems) { console.log("\nNot applying: fix the PROBLEM lines first."); process.exit(2); }
  if (Math.abs(r2(sumPaid) - plan.total) >= 0.005) { console.log("\nNot applying: lines don't add up to the payment total."); process.exit(2); }

  console.log("\nApplying…");
  for (const r of rows) {
    const id = r.inv._id;
    // re-read right before writing; skip if anything changed since the check
    const fresh = (await find(r.key)).find((i) => i._id === id);
    const bal = fresh ? r2(Math.max(0, (fresh.total || 0) - paidOn(fresh))) : null;
    if (bal == null || Math.abs(bal - r.bal) > 0.005) { console.log(`${r.key} SKIPPED: balance changed (${bal} vs ${r.bal})`); continue; }

    if (plan.writeOffShorts && r.short > 0.005) {
      const items = [...(fresh.items || []).map(({ description, amount }) => ({ description, amount })),
        { description: `Discount (taken on ${plan.note})`, amount: -r.short }];
      const res = await fetch(`${API}/${id}`, { method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items, notes: fresh.notes, dueDate: fresh.dueDate }) });
      if (!res.ok) { console.log(`${r.key} DISCOUNT FAILED: ${await res.text()}`); continue; }
      console.log(`${r.key} ${fresh.invoiceNumber}: discount -${money(r.short)} (also saved on the order)`);
    }
    const res2 = await fetch(`${API}/${id}/payments`, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ amount: r.amount, method: plan.method || "Wire", date: plan.date, notes: plan.note }) });
    const body = await res2.json().catch(() => ({}));
    if (!res2.ok) { console.log(`${r.key} PAYMENT FAILED: ${JSON.stringify(body)}`); continue; }
    const st = body.invoice?.status || body.status;
    console.log(`${r.key} ${fresh.invoiceNumber}: paid ${money(r.amount)} → ${st}${body.creditBalance != null ? `, customer credit now ${money(body.creditBalance)}` : ""}`);
  }
})();
