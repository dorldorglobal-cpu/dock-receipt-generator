/**
 * Once a customer pays for a car, the vendors holding that car get paid next:
 * the ACL ocean freight bill (ACL won't release until paid) and the container
 * loader's bill (E-Z Cargo, Savannah, iShip, Cedars …). Their unpaid bills get
 * ticked onto the "Vendors to Pay" list. A bill added after the payment is
 * ticked when it's created (models/Expense.js).
 *
 * Loader bills cover a whole container, so they're ticked only once EVERY car
 * in the container is paid — then all the container's loader bills at once.
 * (Sallaum is paid by check, so it's left out.)
 */
const mongoose = require("mongoose");

const ACL = /\bACL\b|grimaldi/i;
const OPEN = { status: { $in: ["unpaid", "partial"] } };

const isLoader = (b) => b.category === "Loaders & Warehouses";
const isAcl    = (b) => b.category === "Ocean Freight" && ACL.test(b.vendor || "");
const paysAfterCustomer = (b) => isLoader(b) || isAcl(b);

async function findOrder({ orderId, orderRef }) {
  const Order = mongoose.model("Order");
  if (orderId) return Order.findById(orderId).select("_id refNumber").lean();
  if (orderRef) return Order.findOne({ refNumber: String(orderRef) }).select("_id refNumber").lean();
  return null;
}

const orderMatch = (orders) => ({ $or: [
  { orderId: { $in: orders.map(o => o._id) } },
  { orderRef: { $in: orders.map(o => o.refNumber).filter(Boolean) } },
] });

/** Is every car's invoice paid? (a car with no invoice counts as not paid) */
async function allPaid(orders) {
  const Invoice = mongoose.model("Invoice");
  const invs = await Invoice.find(orderMatch(orders)).select("orderId orderRef status").lean();
  return orders.every(o => {
    const mine = invs.filter(i => String(i.orderId) === String(o._id) || (i.orderRef && i.orderRef === o.refNumber));
    return mine.length > 0 && mine.every(i => i.status === "paid");
  });
}

/** The cars whose payment frees a loader bill: the whole container, or just the car if it's not in one. */
async function loaderGroup(order) {
  const ContainerLoad = mongoose.model("ContainerLoad");
  const load = await ContainerLoad.findOne({ orderIds: order._id }).select("orderIds").lean();
  if (!load?.orderIds?.length) return [order];
  return mongoose.model("Order").find({ _id: { $in: load.orderIds } }).select("_id refNumber").lean();
}

/** Tick what this order's payment frees up. → number of bills ticked */
async function queueVendorBills({ orderId, orderRef } = {}) {
  const Expense = mongoose.model("Expense");
  const order = await findOrder({ orderId, orderRef });
  if (!order) return 0;
  let n = 0;
  if (await allPaid([order])) {
    const r = await Expense.updateMany({ ...OPEN, toPay: { $ne: true }, category: "Ocean Freight", vendor: { $regex: ACL }, ...orderMatch([order]) },
      { $set: { toPay: true } });
    n += r.modifiedCount || 0;
  }
  const group = await loaderGroup(order);
  if (await allPaid(group)) {
    const r = await Expense.updateMany({ ...OPEN, toPay: { $ne: true }, category: "Loaders & Warehouses", ...orderMatch(group) },
      { $set: { toPay: true } });
    n += r.modifiedCount || 0;
  }
  return n;
}

/** Should a new ACL / loader bill start ticked? */
async function readyToPay(bill) {
  if (!paysAfterCustomer(bill)) return false;
  const order = await findOrder(bill);
  if (!order) return false;
  return allPaid(isLoader(bill) ? await loaderGroup(order) : [order]);
}

module.exports = { queueVendorBills, readyToPay, paysAfterCustomer };
