// What we've actually paid truckers on the same run (same pickup city/state and
// delivery city, same runner / non-runner) over the past year, from the
// Towing / Transport bills linked to those orders.
const Order = require("../models/Order");
const Expense = require("../models/Expense");
const { normCity, normState } = require("./towRate");
const { polFromText } = require("./ports");

const flat = (s) => normCity(s).replace(/ /g, "");
const isInop = (o) => o.condition === "Nonrunner" || o.condition === "Forklift";

// The port a car was delivered to or around: from the terminal / city name, else the
// order's loading port (warehouses don't name it). Newark and New York are one area.
const portArea = (o) => {
  const p = polFromText(`${o.deliveryName || ""} ${o.deliveryCity || ""}`) || polFromText(o.pol);
  return p === "NEW YORK" ? "NEWARK" : p;
};

const none = () => ({ count: 0, low: 0, high: 0, loads: [], near: "" });

// Same pickup yard and delivery city first; if nothing was paid on that, the same
// yard to anywhere around the same port (`near` names it).
async function pastTows(order, deliveryCity) {
  const city = flat(order.pickupCity);
  const state = normState(order.pickupState);
  const to = flat(deliveryCity);
  if (!city || !state || !to) return none();

  const candidates = await Order.find({ _id: { $ne: order._id }, pickupCity: { $nin: ["", null] } })
    .select("refNumber pickupCity pickupState deliveryCity deliveryName pol condition")
    .lean();
  const sameYard = candidates.filter((o) =>
    flat(o.pickupCity) === city && normState(o.pickupState) === state && isInop(o) === isInop(order));

  const strip = ({ latest, ...h }) => h;
  const exact = await paidOn(sameYard.filter((o) => flat(o.deliveryCity) === to));
  if (exact.count) return strip(exact);

  const area = portArea({ ...order, deliveryCity });
  if (!area) return none();
  const near = await paidOn(sameYard.filter((o) => portArea(o) === area));
  return near.count ? { ...strip(near), near: area } : none();
}

async function paidOn(same) {
  if (!same.length) return none();

  const byId = new Map(same.map((o) => [String(o._id), o]));
  const byRef = new Map(same.map((o) => [o.refNumber, o]));
  const bills = await Expense.find({
    category: "Towing / Transport",
    amount: { $gt: 0 },
    date: { $gte: new Date(Date.now() - 365 * 86400000) },
    $or: [{ orderId: { $in: same.map((o) => o._id) } }, { orderRef: { $in: [...byRef.keys()] } }],
  }).select("orderId orderRef amount date vendor").lean();

  // One figure per car: its towing bills added together
  const perCar = new Map();
  for (const b of bills) {
    const o = byId.get(String(b.orderId)) || byRef.get(b.orderRef);
    if (!o) continue;
    const row = perCar.get(o.refNumber) || { ref: o.refNumber, to: o.deliveryCity, inop: isInop(o), order: o, amount: 0, date: b.date, carrier: b.vendor };
    row.amount += b.amount;
    if (b.date > row.date) Object.assign(row, { date: b.date, carrier: b.vendor });
    perCar.set(o.refNumber, row);
  }
  const loads = [...perCar.values()].sort((a, b) => b.date - a.date);
  if (!loads.length) return none();
  const amounts = loads.map((l) => l.amount);
  return {
    count: loads.length, low: Math.min(...amounts), high: Math.max(...amounts), near: "",
    loads: loads.slice(0, 5).map(({ order, ...row }) => row),
    latest: loads[0],
  };
}

// Other ports we've delivered to from this yard (runners and non-runners), each with
// the address used on the newest load, so the car can be listed there too.
async function otherRuns(order, deliveryCity) {
  const city = flat(order.pickupCity);
  const state = normState(order.pickupState);
  if (!city || !state) return [];
  const mine = portArea({ ...order, deliveryCity });

  const candidates = await Order.find({ _id: { $ne: order._id }, pickupCity: { $nin: ["", null] } })
    .select("refNumber pickupCity pickupState deliveryName deliveryAddress deliveryCity deliveryState deliveryZip pol condition")
    .lean();
  const byArea = new Map();
  for (const o of candidates) {
    if (flat(o.pickupCity) !== city || normState(o.pickupState) !== state) continue;
    if (!(o.deliveryCity && o.deliveryState && o.deliveryZip)) continue;
    const area = portArea(o);
    if (!area || area === mine) continue;
    byArea.set(area, [...(byArea.get(area) || []), o]);
  }

  const runs = [];
  for (const [area, orders] of byArea) {
    const paid = await paidOn(orders);
    if (!paid.count) continue;
    const { order: o, ...last } = paid.latest;
    runs.push({
      area, count: paid.count, low: paid.low, high: paid.high, last,
      delivery: {
        deliveryName: o.deliveryName, deliveryAddress: o.deliveryAddress,
        deliveryCity: o.deliveryCity, deliveryState: o.deliveryState, deliveryZip: o.deliveryZip,
      },
    });
  }
  return runs;
}

module.exports = { pastTows, otherRuns };
