const mongoose = require("mongoose");

const emailOrderSchema = new mongoose.Schema({
  // One Gmail message can carry several buyer receipts (customer forwards a
  // batch), so this is NOT unique — there's one EmailOrder row per attachment.
  // The poller's own "already processed" check + per-VIN dedup prevent repeats.
  gmailMessageId: { type: String, index: true },
  status: { type: String, default: "pending" }, // pending | approved | rejected | no-pdf

  // Extracted fields
  customerName:  String,
  requestType:   String,
  lot:           String,
  vin:           String,
  year:          String,
  make:          String,
  model:         String,
  color:         String,
  pickupAddress: String,
  pickupCity:    String,
  pickupState:   String,
  pickupZip:     String,
  pin:           String,
  buyerNumber:   String,
  saleDate:      String,

  // From the email subject line the user writes
  pod:           String,
  shippingLine:  String,
  deliveryName:  String, // warehouse (Container) named in the subject
  charges:       mongoose.Schema.Types.Mixed,

  // Raw data kept for upload and audit
  pdfBuffer:  Buffer,
  pdfFilename: String,
  bodyText:   String,

  // Pickup bot (services/pickupBot.js) — from the office's Order Request Form
  pickupName:       String,
  consigneeName:    String,
  consigneeAddress: String,
  consigneeCity:    String,
  consigneeCountry: String,
  towingQuote:      String,
  source:           String,
  condition:        String,
  dispatchMethod:   String,
  deliveryAddress:  String,
  deliveryCity:     String,
  deliveryState:    String,
  deliveryZip:      String,
  pol:              String,

  // Pickup bot
  auto:         { type: Boolean, default: false }, // order created without review
  reviewReason: { type: String, default: "" },     // why it was left for review
  notifiedAt:   { type: Date },                    // when the office was emailed about it
  waitingPin:   { type: Boolean },                 // emailed without a PIN; email again when it comes

  // Set after approval
  orderId:    { type: mongoose.Schema.Types.ObjectId, ref: "Order" },
  orderRef:   String,
}, { timestamps: true });

module.exports = mongoose.model("EmailOrder", emailOrderSchema);
