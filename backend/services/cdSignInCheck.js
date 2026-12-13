// Signs in to Central Dispatch once when the live server starts, so bad or missing
// keys show up before anything is posted. Sends nothing else to them. The result is
// saved in the database (collection "appchecks") and written to the log.
const mongoose = require("mongoose");
const cd = require("../utils/centralDispatch");

async function checkCdSignIn() {
  const m = cd.marketplace();
  const result = { ok: false, error: "", configured: cd.isConfigured(), marketplaceId: m.id, checkedAt: new Date() };
  try {
    if (!result.configured) throw new Error("CD_CLIENT_ID, CD_CLIENT_SECRET or CD_MARKETPLACE_ID is missing");
    await cd.getToken();
    result.ok = true;
  } catch (e) {
    result.error = String(e.message).slice(0, 300);
  }
  console.log(`[Central Dispatch] sign-in ${result.ok ? "OK" : `FAILED: ${result.error}`} (marketplace ${m.id})`);
  try {
    await mongoose.connection.collection("appchecks").updateOne({ _id: "cdSignIn" }, { $set: result }, { upsert: true });
  } catch (e) {
    console.error("[Central Dispatch] couldn't save the sign-in result:", e.message);
  }
  return result;
}

module.exports = { checkCdSignIn };
