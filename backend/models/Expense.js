const mongoose = require("mongoose");

const CATEGORIES = [
  "Towing / Transport",
  "Ocean Freight",
  "Storage",
  "Port / Terminal Fees",
  "Loaders & Warehouses",
  "Software",
  "Mailing Fees",
  "Legal Fees",
  "Office & Admin",
  "General Overhead",
  "Ghana Office",
  "No Title Fee",
];

const expenseSchema = new mongoose.Schema(
  {
    category:    { type: String, required: true, enum: CATEGORIES },
    description: { type: String, required: true, trim: true },
    vendor:      { type: String, default: "", trim: true },
    amount:      { type: Number, required: true, min: 0 },
    date:        { type: Date,   required: true, default: Date.now },

    // Optional order link
    orderId:  { type: mongoose.Schema.Types.ObjectId, ref: "Order", default: null },
    orderRef: { type: String, default: "", index: true },

    // Payment status: unpaid → partial → paid
    status:        { type: String, enum: ["unpaid", "partial", "paid"], default: "unpaid" },
    paidDate:      { type: Date, default: null },   // date of most recent payment
    paidAmount:    { type: Number, default: null }, // cumulative total paid so far
    paymentMethod: { type: String, default: "" },
    // Ticked on the "Truckers to Pay" list — queued for the next payment run
    toPay:         { type: Boolean, default: false },   // new unpaid Towing / Transport bills start ticked (see pre-save)

    // Full payment history
    payments: [{
      amount: { type: Number, required: true },
      date:   { type: Date, default: Date.now },
      method: { type: String, default: "" },
      notes:  { type: String, default: "" },
      receiptFileName: { type: String, default: "" },
      receiptDriveId:  { type: String, default: "" },
      receiptDriveUrl: { type: String, default: "" },
      receiptMime:     { type: String, default: "" },
    }],

    vin:                 { type: String, default: "" },
    // Drive id of the order document this bill was created from (e.g. which dispatch sheet)
    sourceFileId:        { type: String, default: "" },
    // Payment instructions shown on Truckers to Pay (e.g. "pay driver's personal acct")
    payNote:             { type: String, default: "" },
    invoiceNumber:       { type: String, default: "" },
    receiptTotal:        { type: Number, default: null }, // full amount on Copart receipt before account funds
    copartFundsApplied:  { type: Number, default: null }, // Copart account credit used; amount = receiptTotal - this

    // Bill document (vendor's invoice / dispatch sheet)
    billFileName:   { type: String, default: "" },
    billMime:       { type: String, default: "" },
    billDriveId:    { type: String, default: "" },
    billDriveUrl:   { type: String, default: "" },

    // Receipt proof (payment confirmation)
    receiptFileName:   { type: String, default: "" },
    receiptMime:       { type: String, default: "" },
    receiptDriveId:    { type: String, default: "" },
    receiptDriveUrl:   { type: String, default: "" },

    notes: { type: String, default: "" },

    bankAccount: { type: String, default: "Metropolitan Bank 8042 (Business)" },
    taxCategory: { type: String, default: "" },

    // General attachments (extra docs, photos, etc.)
    attachments: [{
      name:       { type: String, default: "" },
      driveId:    { type: String, default: "" },
      driveUrl:   { type: String, default: "" },
      mime:       { type: String, default: "" },
      uploadedAt: { type: Date, default: Date.now },
    }],

    // Extra charge lines attached to this bill
    lineItems: [{
      description: { type: String, default: "" },
      amount:      { type: Number, default: 0 },
    }],
  },
  { timestamps: true }
);

// A new unpaid Towing / Transport bill goes on the Truckers to Pay list ticked,
// however it was added (dispatch, Add Bill, imports) — unless toPay was set explicitly.
expenseSchema.pre("save", async function () {
  if (!this.isNew || !this.$isDefault("toPay") || this.status === "paid") return;
  if (this.category === "Towing / Transport") { this.toPay = true; return; }
  // An ACL ocean freight / loader bill for a car the customer already paid for
  // goes straight on the Vendors to Pay list (utils/vendorsToPay.js)
  const { paysAfterCustomer, orderInvoicePaid } = require("../utils/vendorsToPay");
  if (paysAfterCustomer(this) && await orderInvoicePaid({ orderId: this.orderId, orderRef: this.orderRef }).catch(() => false)) {
    this.toPay = true;
  }
});

const Expense = mongoose.model("Expense", expenseSchema);
Expense.CATEGORIES = CATEGORIES;
module.exports = Expense;
