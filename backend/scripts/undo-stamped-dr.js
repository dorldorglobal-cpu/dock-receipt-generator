// Undo what the stamped DR bot did by mistake on Dec 15 2026 (it mistook our own unstamped dock
// receipt emails for stamped ones) on orders 14483, 14672, 14659, 14649, 14644, 14627.
//
//   node scripts/undo-stamped-dr.js            → DRY RUN: only prints what it would do
//   node scripts/undo-stamped-dr.js --apply    → does it
//
// For each order it undoes ONLY what the bot did after SINCE:
//   · the "Stamped DR" file(s) it added  → removed from the order, the Drive copy goes to Drive's trash
//   · the status move to "Waiting to Sail" it made → put back to what it was, Drive folder moved back
//   · the trucker bill(s) it made from the dispatch sheet → deleted, but only if still unpaid
// A note is added to the order's timeline. Customer status emails it already sent can't be unsent.
// 14664 and 14651 (real stamped DRs) are not touched, and neither is any order whose Stamped DR was uploaded by hand.
require("dotenv").config();
const mongoose = require("mongoose");
const Order = require("../models/Order");
const Expense = require("../models/Expense");

const REFS = ["14483", "14672", "14659", "14649", "14644", "14627"];
const SINCE = new Date("2026-12-15T15:10:00Z");
const APPLY = process.argv.includes("--apply");

async function main() {
  await mongoose.connect(process.env.MONGODB_URI || process.env.MONGO_URI || process.env.MONGO_URL);
  const { drive, moveDriveFolder } = require("../googleDrive");
  const { folderForStatus } = require("../routes/orders");
  console.log(APPLY ? "== APPLYING ==" : "== DRY RUN (nothing is changed; add --apply to do it) ==");

  for (const ref of REFS) {
    const order = await Order.findOne({ refNumber: ref });
    if (!order) { console.log(`\n${ref}: no such order`); continue; }
    console.log(`\n${ref} — status "${order.status}"`);

    // 1. Stamped DR files the bot added
    // The bot names its files "<ref> Stamped DR.<ext>"; anything else under that label was uploaded by hand
    const botNamed = (f) => new RegExp(`^${ref} Stamped DR\\.`, "i").test(f.filename || f.originalName || "");
    const stamped = (order.files || []).filter((f) => f.label === "Stamped DR");
    const byHand = stamped.filter((f) => !botNamed(f));
    if (byHand.length) { console.log(`  has a Stamped DR uploaded by hand (${byHand.map((f) => f.filename).join(", ")}) — left completely alone`); continue; }
    const botFiles = stamped.filter((f) => botNamed(f) && f.uploadedAt && new Date(f.uploadedAt) >= SINCE);
    // 2. The status move it made
    const move = [...(order.timeline || [])].reverse().find((t) => t.action === "Status Changed" && new Date(t.createdAt) >= SINCE && /on Stamped DR upload/.test(t.details || ""));
    const was = move && (move.details.match(/from "([^"]+)" to "Waiting to Sail"/) || [])[1];
    // 3. Bills it made
    const bills = (await Expense.find({ category: "Towing / Transport", $or: [{ orderId: order._id }, { orderRef: ref }], sourceFileId: { $nin: ["", null] } }))
      .filter((e) => e._id.getTimestamp() >= SINCE);

    console.log(`  Stamped DR files by the bot: ${botFiles.length ? botFiles.map((f) => f.filename).join(", ") : "none"}`);
    console.log(`  Status move by the bot: ${was ? `"${was}" → "Waiting to Sail" (will go back to "${was}")` : "none"}`);
    console.log(`  Bills by the bot: ${bills.length ? bills.map((e) => `$${e.amount} ${e.vendor} [${e.status}${e.paidAmount ? `, $${e.paidAmount} paid` : ""}]`).join("; ") : "none"}`);
    if (!botFiles.length && !was && !bills.length) continue;

    const notes = [];
    if (APPLY) {
      for (const f of botFiles) {
        if (f.driveFileId) {
          try { await drive.files.update({ fileId: f.driveFileId, requestBody: { trashed: true }, supportsAllDrives: true }); notes.push(`trashed ${f.filename}`); }
          catch (e) { console.log(`  ! couldn't trash ${f.filename} in Drive: ${e.message}`); }
        }
      }
      for (const e of bills) {
        if (e.status !== "unpaid" || Number(e.paidAmount) > 0) { console.log(`  ! bill $${e.amount} is already ${e.status}/paid — left alone, check it by hand`); continue; }
        await Expense.deleteOne({ _id: e._id });
        notes.push(`deleted $${e.amount} bill`);
      }
      const update = {
        $pull: { files: { _id: { $in: botFiles.map((f) => f._id) } } },
        $push: { timeline: { action: "Stamped DR Undone", details: `The stamped DR bot filed this by mistake (our own unstamped DR email). ${notes.join("; ")}${was ? `; status back to "${was}"` : ""}.`, createdAt: new Date() } },
      };
      if (was && order.status === "Waiting to Sail") update.$set = { status: was };
      await Order.updateOne({ _id: order._id }, update);
      if (was && order.status === "Waiting to Sail" && order.driveFolderId) {
        try { await moveDriveFolder(order.driveFolderId, folderForStatus(was)); } catch (e) { console.log(`  ! couldn't move the Drive folder back: ${e.message}`); }
      }
      console.log(`  done: ${notes.join("; ") || "file removed"}${was ? `; status back to "${was}"` : ""}`);
    }
  }
  await mongoose.disconnect();
  console.log(APPLY ? "\nFinished." : "\nDry run finished. If this looks right, run it again with --apply.");
}

main().catch((e) => { console.error("FAILED:", e.message); process.exit(1); });
