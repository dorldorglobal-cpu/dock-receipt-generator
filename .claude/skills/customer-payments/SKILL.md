---
name: customer-payments
description: Apply any customer's payment (wire, Zelle, ACH, check) across their cars' invoices. Use it when Eli pastes a payment, e.g. "Musa/MNM sent $23,237, here are the VINs and amounts" or "Zayyad wired $21,685 for these VINs, wants releases". Matches each VIN or ref # to its invoice and checks the lines add up to what was sent. Shows the short on each line, then, after Eli's OK, writes off shorts as discounts (saved on the invoice AND the order) and records the payments, so the cars land on the Releases tab. Overpayments become customer credit (green CREDIT badge).
---

# Customer payments

Eli pastes a payment from a customer. It has the total sent and usually a list of
`VIN last 6 (or ref #) + amount paid` per car. It can also cover cars belonging to
other customers ("$1,867 from X for 14334"). Some customers take a discount on each
car (MNM/Musa usually takes $60–$135), so lines can be a little short. Others send
one total for a list of VINs and expect it to match the balances exactly.

## Steps

1. **Start the backend** with preview_start `backend-dev` (port 4000). Stop it with preview_stop when done.

2. **Write the plan** to the scratchpad as `plan.json` (format in the header of `payment.js`):
   - `total`: what the customer sent. `method`: Wire/Zelle/ACH/Check. `date`: the day it came in (today unless told).
   - `note`: who and what, e.g. `"MNM (Musa) wire $23,237 rec'd 12/3/2026"`.
   - `lines`: one per car, with `key` = VIN last 6 or order ref #, and `amount` = what they paid on it.
   - If there's only a list of VINs and a total (no per-car amounts), run `check` with each line's amount
     set to its balance and compare the sum to the total. **If it isn't exact, stop and report the gap. Don't apply.**
   - "$X from <name> for <ref>" lines: use the ref # as the key.

3. **Check, which changes nothing:**
   `node .claude/skills/customer-payments/payment.js check <plan.json>`
   Show Eli a table with VIN/ref, invoice, ref #, vehicle, balance, paid, and **short on each line**, plus totals.
   Flag:
   - lines that don't add up to the total sent
   - a key matching 0 or several invoices
   - an invoice that's **already paid**, which means the payment may have been posted before (the script refuses these)
   - an **overpaid** line (the extra becomes customer credit)
   - a line whose invoice customer isn't the person named in the payment
   - a short that's unusually large for that customer

4. **Ask before writing.** Ask whether to write off the shorts as discounts (usually yes) and get a clear OK.

5. **Apply** with `writeOffShorts: true`:
   `node .claude/skills/customer-payments/payment.js apply <plan.json>`
   For each line it adds a `Discount (taken on <note>)` line to the invoice. The app copies that to the
   order's `charges.discount` and regenerates the invoice PDF on the order. Then it records the payment.
   An overpayment goes to that customer's credit automatically.

6. **Verify** with `GET /api/releases/pending`: each paid car should be listed with balance 0. A car whose
   release already went out shows **Completed** instead, which is normal. Report the per-line discounts,
   statuses, any credit created, and which cars are now waiting on Releases.

## Rules
- Never apply when the lines don't add up to what the customer sent. Report the difference instead.
- Never mark something paid without Eli's OK on the table from step 3.
- Use the app API (the script does), never the database directly, so the order timeline, PDFs and Releases stay in sync.
