/**
 * Once a customer pays for a car, the vendors holding that car get paid next:
 * the ACL ocean freight bill (ACL won't release until paid) and the container
 * loader's bill (E-Z Cargo, Savannah, iShip, Cedars …). Their unpaid bills for
 * the order get ticked onto the "Vendors to Pay" list. A bill added after the
 * invoice was already paid is ticked when it's created (models/Expense.js).
 */
const mongoose = require("mongoose");

const ACL = /\bACL\b|grimaldi/i;

// Bills of this kind wait for the customer's payment
const paysAfterCustomer = (b) =>
  b.category === "Loaders & Warehouses" || (b.category === "Ocean Freight" && ACL.test(b.vendor || ""));

const billFilter = {
  status: { $in: ["unpaid", "partial"] },
  $or: [{ category: "Loaders & Warehouses" }, { category: "Ocean Freight", vendor: { $regex: ACL } }],
};

/** Tick the order's unpaid ACL / loader bills. → number ticked */
async function queueVendorBills({ orderId, orderRef } = {}) {
  const Expense = mongoose.model("Expense");
  const or = [];
  if (orderId) or.push({ orderId });
  if (orderRef) or.push({ orderRef: String(orderRef) });
  if (!or.length) return 0;
  const r = await Expense.updateMany({ ...billFilter, toPay: { $ne: true }, $and: [{ $or: or }] }, { $set: { toPay: true } });
  return r.modifiedCount || 0;
}

/** Is the customer's invoice for this order already paid? */
async function orderInvoicePaid({ orderId, orderRef } = {}) {
  const Invoice = mongoose.model("Invoice");
  const or = [];
  if (orderId) or.push({ orderId });
  if (orderRef) or.push({ orderRef: String(orderRef) });
  if (!or.length) return false;
  return !!(await Invoice.exists({ status: "paid", $or: or }));
}

module.exports = { queueVendorBills, orderInvoicePaid, paysAfterCustomer };
