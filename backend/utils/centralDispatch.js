// Central Dispatch Listings API (v2) — builds a load listing from an order and posts it.
// Docs: https://api-docs.centraldispatch.com
// Credentials come from .env: CD_CLIENT_ID, CD_CLIENT_SECRET, CD_MARKETPLACE_ID.
// CD_MARKETPLACE_ID has no default on purpose: 10000 is the public board, so a
// listing only goes out publicly when someone sets that number deliberately.

const { normState } = require("./towRate");

const API_BASE = () => process.env.CD_API_BASE || "https://marketplace-api.centraldispatch.com";
const TOKEN_URL = () => process.env.CD_TOKEN_URL || "https://id.centraldispatch.com/connect/token";
const MEDIA_TYPE = "application/vnd.coxauto.v2+json";
const PUBLIC_MARKETPLACE = 10000;

const PAYMENT_TIMES = ["IMMEDIATELY", "TWO_BUSINESS_DAYS", "FIVE_BUSINESS_DAYS", "TEN_BUSINESS_DAYS", "FIFTEEN_BUSINESS_DAYS", "THIRTY_BUSINESS_DAYS"];

const clean = (v, max) => String(v || "").trim().slice(0, max);

function marketplace() {
  const id = Number(process.env.CD_MARKETPLACE_ID) || 0;
  return { id, isPublic: id === PUBLIC_MARKETPLACE };
}

function isConfigured() {
  return !!(process.env.CD_CLIENT_ID && process.env.CD_CLIENT_SECRET && marketplace().id);
}

function stop(stopNumber, f) {
  const out = {
    stopNumber,
    locationName: clean(f.name, 200) || null,
    address: clean(f.address, 100) || null,
    city: clean(f.city, 50),
    state: clean(normState(f.state), 2),
    postalCode: clean(f.zip, 20),
    country: "US",
  };
  if (/COPART|\bIAAI?\b|INSURANCE AUTO/i.test(f.name || "")) out.locationType = "Auction";
  return out;
}

// Starting carrier pay: $25 under the lowest we've paid on the same run; with no past
// loads, $25 under our towing cost. The towing charge is what the customer pays, never
// a carrier price.
const START_UNDER_COST = 25;
function suggestPrice(order, history) {
  const cost = parseFloat((order.charges || {}).towingCost) || 0;
  const base = { cost, under: START_UNDER_COST, history: history || null };
  if (history?.count) {
    const price = history.low > START_UNDER_COST ? history.low - START_UNDER_COST : history.low;
    return { ...base, price, from: "history" };
  }
  return { ...base, price: cost > START_UNDER_COST ? cost - START_UNDER_COST : 0, from: "cost" };
}

/**
 * opts: { price, paymentTime, fallbackDelivery: {name, city, state, zip}, now }
 * Returns { listing, problems, warnings }. Post only when problems is empty.
 */
function buildListing(order, opts = {}) {
  const problems = [];
  const warnings = [];
  const suggested = suggestPrice(order, opts.history);
  const price = opts.price !== undefined && opts.price !== "" ? Number(opts.price) : suggested.price;
  const paymentTime = PAYMENT_TIMES.includes(opts.paymentTime) ? opts.paymentTime : "TWO_BUSINESS_DAYS";

  const pickup = stop(1, {
    name: order.pickupName || order.pickupLocation && String(order.pickupLocation).split(",")[0],
    address: order.pickupAddress, city: order.pickupCity, state: order.pickupState, zip: order.pickupZip,
  });
  // CD's "Buyer Reference Number" box, filled the way Eli types it: "706843 pin 9AD6"
  const buyerRef = [order.buyerNumber, order.pin && `pin ${order.pin}`].filter(Boolean).join(" ");
  if (buyerRef) pickup.buyerNumber = clean(buyerRef, 70);

  const fb = opts.fallbackDelivery;
  const useFallback = !(order.deliveryCity && order.deliveryState && order.deliveryZip) && !!fb;
  const delivery = stop(2, useFallback ? fb : {
    name: order.deliveryName, address: order.deliveryAddress,
    city: order.deliveryCity, state: order.deliveryState, zip: order.deliveryZip,
  });
  if (useFallback) warnings.push(`The order has no full delivery address, so the nearest port is used: ${fb.city}, ${fb.state}.`);

  for (const [label, s] of [["Pickup", pickup], ["Delivery", delivery]]) {
    const missing = [!s.city && "city", s.state.length !== 2 && "state", !s.postalCode && "ZIP"].filter(Boolean);
    if (missing.length) problems.push(`${label} ${missing.join(", ")} missing on the order.`);
  }

  const vin = clean(order.vin, 50).toUpperCase();
  const goodVin = vin.length >= 10 && vin.length <= 17;
  const year = parseInt(order.year, 10) || null;
  if (!goodVin && !(year && order.make && order.model)) problems.push("Needs a VIN, or year, make and model.");

  const inop = order.condition === "Nonrunner" || order.condition === "Forklift";
  const vehicle = {
    pickupStopNumber: 1,
    dropoffStopNumber: 2,
    vin: goodVin ? vin : null,
    year,
    make: clean(order.make, 50) || null,
    model: clean(order.model, 50) || null,
    color: clean(order.color, 100) || null,
    lotNumber: clean(order.lotNumber, 50) || null,
    // Eli also puts the PIN in the License Plate box, where carriers see it on the vehicle
    licensePlate: order.pin ? clean(`PIN ${order.pin}`, 50) : null,
    isInoperable: inop,
    doesNotRun: inop,
  };

  if (!(price > 0)) problems.push("Enter the carrier pay.");

  // A carrier can't collect an auction car without its PIN
  const auction = order.lotNumber || order.buyerNumber || /copart|iaa|insurance auto/i.test(`${order.pickupName || ""} ${order.pickupLocation || ""}`);
  if (auction && !order.pin) problems.push("No PIN yet. It usually comes in the office's second email, or type it on the order.");

  const now = opts.now || new Date();
  const expires = new Date(now.getTime() + 29 * 86400000);

  // Gate details also go in the notes only the assigned carrier sees.
  const releaseNotes = [
    order.lotNumber && `Lot # ${order.lotNumber}`,
    order.buyerNumber && `Buyer # ${order.buyerNumber}`,
    order.pin && `PIN ${order.pin}`,
  ].filter(Boolean).join(" | ");

  const ref = String(order.refNumber || order._id);
  // RORO cars go to the port; container cars go to a warehouse (unless the port fallback is used)
  const isPort = order.requestType === "RORO" || useFallback;

  const loadId = clean(isPort ? `${ref} PORT` : ref, 50);

  const listing = {
    // CD's screen shows shipperOrderId as the Load ID, so both carry the same value
    externalId: loadId,
    shipperOrderId: loadId,
    trailerType: "OPEN",
    availableDate: now.toISOString(),
    expirationDate: expires.toISOString(),
    transportationReleaseNotes: releaseNotes || null,
    price: {
      total: price,
      totalCurrency: "USD",
      cod: null,
      balance: {
        amount: price,
        paymentTime,
        balancePaymentTermsBeginOn: "DELIVERY",
        balancePaymentMethod: "ACH_TRANSFER",
      },
    },
    stops: [pickup, delivery],
    vehicles: [vehicle],
    marketplaces: [{ marketplaceId: marketplace().id, searchable: true, digitalOffersEnabled: false }],
  };

  return { listing, problems, warnings, suggested };
}

async function getToken() {
  const resp = await fetch(TOKEN_URL(), {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "client_credentials",
      client_id: process.env.CD_CLIENT_ID,
      client_secret: process.env.CD_CLIENT_SECRET,
    }),
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok || !data.access_token) {
    throw new Error(`Central Dispatch sign-in failed (${resp.status}${data.error ? `: ${data.error}` : ""})`);
  }
  return data.access_token;
}

// Returns the new listing id.
async function createListing(listing) {
  const token = await getToken();
  const resp = await fetch(`${API_BASE()}/listings`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": MEDIA_TYPE },
    body: JSON.stringify(listing),
  });
  if (resp.status !== 201) {
    const text = (await resp.text().catch(() => "")).slice(0, 600);
    throw new Error(`Central Dispatch refused the listing (${resp.status}) ${text}`);
  }
  return String(resp.headers.get("location") || "").split("/").filter(Boolean).pop() || "";
}

// Takes a listing off the board. Already gone counts as removed.
async function deleteListing(listingId) {
  const token = await getToken();
  const resp = await fetch(`${API_BASE()}/listings/id/${encodeURIComponent(listingId)}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${token}`, Accept: MEDIA_TYPE },
  });
  if (resp.status !== 204 && resp.status !== 404) {
    const text = (await resp.text().catch(() => "")).slice(0, 600);
    throw new Error(`Central Dispatch didn't remove the listing (${resp.status}) ${text}`);
  }
}

module.exports = { deleteListing, buildListing, createListing, getToken, isConfigured, marketplace, suggestPrice, PAYMENT_TIMES };
