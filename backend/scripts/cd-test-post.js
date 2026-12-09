// Posts one made-up listing to the Central Dispatch TEST marketplace using the
// credentials in backend/.env. Touches no database and refuses the public board.
//   node backend/scripts/cd-test-post.js
require("dotenv").config({ path: require("path").join(__dirname, "..", ".env") });
const cd = require("../utils/centralDispatch");

(async () => {
  if (!cd.isConfigured()) {
    throw new Error("Add CD_CLIENT_ID, CD_CLIENT_SECRET and CD_MARKETPLACE_ID to backend/.env first.");
  }
  if (cd.marketplace().isPublic) {
    throw new Error("CD_MARKETPLACE_ID is the public board. Use the test marketplace ID from the CD file.");
  }
  const { listing, problems } = cd.buildListing({
    refNumber: "TEST1", requestType: "RORO",
    vin: "1HGCM82633A004352", year: "2003", make: "Honda", model: "Accord",
    pickupAddress: "345 W Elm St", pickupCity: "Anaheim", pickupState: "CA", pickupZip: "92802",
    deliveryCity: "Long Beach", deliveryState: "CA", deliveryZip: "90802",
  }, { price: 100 });
  if (problems.length) throw new Error(problems.join(" "));
  const id = await cd.createListing(listing);
  console.log(`OK: test listing ${id} created on marketplace ${cd.marketplace().id}.`);
})().catch((e) => { console.error("FAILED:", e.message); process.exit(1); });
