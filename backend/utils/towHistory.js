// What we've actually paid truckers on the same run (same pickup city/state and
// delivery city, same runner / non-runner) over the past year, from the
// Towing / Transport bills linked to those orders.
const Order = require("../models/Order");
const Expense = require("../models/Expense");
const { normCity, normState } = require("./towRate");

const flat = (s) => normCity(s).replace(/ /g, "");
const isInop = (o) => o.condition === "Nonrunner" || o.condition === "Forklift";

async function pastTows(order, deliveryCity) {
  const none = { count: 0, low: 0, high: 0, loads: [] };
  const city = flat(order.pickupCity);
  const state = normState(order.pickupState);
  const to = flat(deliveryCity);
  if (!city || !state || !to) return none;

  const candidates = await Order.find({ _id: { $ne: order._id }, pickupCity: { $nin: ["", null] } })
    .select("refNumber pickupCity pickupState deliveryCity condition")
    .lean();
  const same = candidates.filter((o) =>
    flat(o.pickupCity) === city && normState(o.pickupState) === state &&
    flat(o.deliveryCity) === to && isInop(o) === isInop(order));
  if (!same.length) return none;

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
    const row = perCar.get(o.refNumber) || { ref: o.refNumber, amount: 0, date: b.date, carrier: b.vendor };
    row.amount += b.amount;
    if (b.date > row.date) Object.assign(row, { date: b.date, carrier: b.vendor });
    perCar.set(o.refNumber, row);
  }
  const loads = [...perCar.values()].sort((a, b) => b.date - a.date);
  if (!loads.length) return none;
  const amounts = loads.map((l) => l.amount);
  return { count: loads.length, low: Math.min(...amounts), high: Math.max(...amounts), loads: loads.slice(0, 5) };
}

module.exports = { pastTows };
