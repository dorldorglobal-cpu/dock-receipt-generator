const mongoose = require("mongoose");

const orderSchema = new mongoose.Schema(
  {
    refNumber: { type: String, required: true, unique: true },

    customerName: String,
    contactName:  String,
    customerPhone: String,
    customerEmail: String,
    buyerName:   { type: String, default: "" }, // auction account name (may differ from customerName)
    buyerNumber: { type: String, default: "" }, // auction buyer/member number (e.g. IAA 690717, Copart 964631)

    requestType: {
      type: String,
      enum: ["RORO", "Container", "Inland Only"],
      required: true,
    },
    dispatchMethod: { type: String, enum: ["Post", "Self Dispatch"], default: "Post" },

    year: String,
    make: String,
    model: String,
    vin: { type: String, index: true },

    pickupLocation: String,
    pickupName: String,
    pickupAddress: String,
    pickupCity: String,
    pickupState: String,
    pickupZip: String,

    deliveryLocation: String,
    deliveryName: String,
    deliveryAddress: String,
    deliveryCity: String,
    deliveryState: String,
    deliveryZip: String,

    consigneeName: String,
    consigneeAddress: String,
    consigneeCity: String,
    consigneeState: String,
    consigneeZip: String,
    consigneeCountry: String,

    // The USPPI on the AES filing — confirmed from a real accepted filing that
    // this is the vehicle's seller of record (insurance co., bank, individual…),
    // NOT DDG. DDG files as the authorized/forwarding agent — see AesConfig.
    exporterName: String,
    exporterAddress: String,
    exporterCity: String,
    exporterState: String,
    exporterZip: String,
    exporterCountry: String,
    usppiEin: { type: String, default: "" }, // IT1/AD0_2 — not on older parsed AES PDFs (was skipped)

    color: String,
    processedBy: String,
    requestDate: String,

    vessel: String,
    voyage: String,
    cutoffDate:  String,
    sailDate:    String,
    arrivalDate: String,
    aesItn: String,
    // What the last dock receipt generated for this order actually said — the
    // order page checks the order's port/line against it.
    drIssued: {
      pol:      { type: String, default: "" },
      line:     { type: String, default: "" },
      terminal: { type: String, default: "" },
      terminalCity: { type: String, default: "" },
      booking:  { type: String, default: "" },
      at:       { type: Date },
    },
    weightKgs: String,
    value: String,
    vehicleYearMakeModel: String,

    // ── AES / EEI filing ────────────────────────────────────────────────────
    // aesItn (above) stays the canonical ITN consumed by the DR / BL pipeline.
    // These support building + tracking the WebLink filing that produces it.
    titleNumber:     { type: String, default: "" },  // IT1_18
    titleState:      { type: String, default: "" },  // IT1_19 (2-letter)
    scheduleB:       { type: String, default: "" },  // IT1_13 override (else AesConfig default)
    exportInfoCode:  { type: String, default: "" },  // IT1_1 override (else "OS")
    originIndicator: { type: String, default: "" },  // IT1_21 override ("D" domestic / "F" foreign)
    aesScac:         { type: String, default: "" },  // SCAC override (else port-based default — varies per sailing)

    // USPPI's own contact (AD0_9/AD0_11/AD0_12) — confirmed from a live ACE
    // filing screen (order 14217) that this is a person AT the USPPI (e.g.
    // "Pablo Cejas" at State Farm Mutual), not DDG's own contact — it varies
    // per order same as the USPPI itself. Falls back to AesConfig's
    // usppiContact* (DDG's own contact) when an order doesn't have one.
    usppiContactFirst: { type: String, default: "" },
    usppiContactLast:  { type: String, default: "" },
    usppiContactPhone: { type: String, default: "" },

    // Full title assignment chain, as read off the uploaded title photo(s) by
    // the Title OCR feature — one entry for the registered owner ("seller")
    // and one per reassignment block filled in on the back ("buyer1",
    // "buyer2", ...), in chronological order. Kept as an audit trail for how
    // the USPPI (exporterName/exporterAddress) suggestion was derived — see
    // utils/titleOcr.js#pickUsppi for the selection rule.
    titleChain: [{
      role:    { type: String, default: "" }, // "seller" | "buyer1" | "buyer2" | ...
      name:    { type: String, default: "" },
      address: { type: String, default: "" },
      city:    { type: String, default: "" },
      state:   { type: String, default: "" },
      zip:     { type: String, default: "" },
      country: { type: String, default: "" },
    }],

    aesFiling: {
      // No default: the sparse unique index below only excludes documents
      // where this field is genuinely missing, not "". A default of ""
      // made every order collide on that empty string (E11000).
      srn:           String,
      returnToken:   { type: String, default: "" },  // guards the public wl_success_url callback
      status: {
        type: String,
        enum: ["", "built", "handed_off", "accepted", "rejected", "itn_received", "abandoned"],
        default: "",
      },
      itn:           { type: String, default: "" },  // provenance copy of the captured ITN
      handedOffAt:   Date,
      itnReceivedAt: Date,
      lastPolledAt:  Date,
      pollAttempts:  { type: Number, default: 0 },
      lastError:     { type: String, default: "" },
      env:           { type: String, default: "" },  // "test" | "prod" the filing was built for
    },

    lotNumber:      { type: String, default: "" },
    pin:            { type: String, default: "" },
    pinEmailAt:     { type: Date }, // when the last PIN email handled by the pickup bot arrived
    isSubLot:       { type: Boolean, default: false },
    subLotMainYard: { type: String, default: "" },

    // Listings posted through the Central Dispatch Listings API (routes/cdListing.js).
    // A car can be listed to more than one port; removedAt marks the ones pulled.
    cdListings: [{
      listingId:     String,
      marketplaceId: Number,
      area:          String, // "" = the order's own delivery, else the other port
      city:          String, // delivery city on the listing
      price:         Number,
      towingCost:    Number, // our cost when posted
      suggestedPrice: Number, // starting price offered in the window
      marketLow:     Number, // Check Price range typed in at posting
      marketHigh:    Number,
      postedAt:      Date,
      removedAt:     { type: Date, default: null },
    }],
    cdPostingAt: { type: Date, default: null }, // lock against double posting
    cdDispatchIds: [String], // dispatch sheets already filed from "accepted" emails

    // The first version's single listing — still read for orders posted with it
    cdListing: {
      removedAt:     { type: Date, default: null },
      listingId:     { type: String, default: "" },
      marketplaceId: { type: Number },
      price:         { type: Number },
      towingCost:    { type: Number }, // our cost when posted
      suggestedPrice: { type: Number }, // starting price offered in the window
      marketLow:     { type: Number }, // Check Price range typed in at posting
      marketHigh:    { type: Number },
      postedAt:      { type: Date, default: null },
      postingAt:     { type: Date, default: null }, // lock against double posting
    },

    // From the Central Dispatch sheet
    dispatchCarrier:      { type: String, default: "" }, // hauling company
    dispatchPickupDate:   { type: String, default: "" }, // ISO yyyy-mm-dd
    dispatchDeliveryDate: { type: String, default: "" }, // ISO yyyy-mm-dd (est. warehouse delivery)

    shippingLine: String,
    pol: String,
    pod: String,
    bookingNumber: String,
    containerNumber: { type: String, default: "" },
    sealNumber:      { type: String, default: "" },

    condition: {
      type: String,
      enum: ["Runner", "Nonrunner", "Forklift"],
      default: "Runner",
    },

    fuelType: { type: String, default: "" },

    titleStatus: {
      type: String,
      enum: ["Title", "No Title", "Pending"],
      default: "Pending",
    },

    // Where the physical title is: "" = not sent yet · "Shipped to us" (auction → us, with tracking) ·
    // "Received" (in our hands) · "Sent to customs" (we mailed it on). Separate from titleStatus on purpose.
    titleFlow: {
      step:     { type: String, enum: ["", "Shipped to us", "Received", "Sent to customs"], default: "" },
      date:     { type: String, default: "" },   // YYYY-MM-DD the step happened
      tracking: { type: String, default: "" },
      note:     { type: String, default: "" },   // free text, e.g. what Copart says while nothing is shipped yet
      updatedAt: { type: Date },
    },

    status: {
      type: String,
      default: "New Order",
    },

    // When the order page was first opened: clears the "Post to Central" tag on the Orders list
    postFlagClearedAt: { type: Date, default: null },

    // Posted on Central Dispatch by hand, or handed straight to a carrier without posting
    // (the CD Listing buttons). Either one clears the "Post to Central" tag.
    cdManual: {
      kind: { type: String, enum: ["posted", "assigned"] },
      carrier: { type: String, default: "" },
      at: { type: Date },
    },

    // When each automatic customer email went out (utils/customerNotices.js)
    customerNotices: {
      scheduledAt: Date,
      pickedUpAt:  Date,
      deliveredAt: Date,
    },

    voyageFolderId: String,
    voyageFolderName: String,

    notes: String,
    holdNote: { type: String, default: "" },  // problem/hold issue description

    // Problem/Hold overlay — independent of `status`, so a real pipeline stage
    // (e.g. "Waiting to Sail") and an open issue (e.g. no title yet) can both be
    // true and both visible at once. Resolved entries are kept, never deleted,
    // as the record of what happened and when it got fixed.
    holds: [{
      holdType:   { type: String, enum: ["No Title", "Custom"], required: true },
      note:       { type: String, default: "" },
      createdAt:  { type: Date, default: Date.now },
      resolvedAt: { type: Date, default: null },
    }],
    // Shipping-line release: requested from the line after payment, then the line's
    // release email (Sallaum TELEX RELEASE / ACL PRINT AT DESTINATION) is forwarded to the customer.
    release: {
      requestedAt:  { type: Date, default: null },
      forwardedAt:  { type: Date, default: null },
      forwardedTo:  { type: String, default: "" },
      gmailId:      { type: String, default: "" },   // the line's release email
      how:          { type: String, default: "" },   // "auto" | "manual" (you forwarded it yourself) | "marked" | "manual-send" | "on-payment"
      heldGmailId:  { type: String, default: "" },   // release came in but held (invoice not paid / no email)
      heldReason:   { type: String, default: "" },
      missingAt:    { type: Date, default: null },   // last time Send release found no release email in the inbox
      listedAt:     { type: Date, default: null },   // put on the Releases list with a balance still owed
      remindedAt:   { type: Date, default: null },   // last reminder sent to the line (requested again)
    },
    emailNote: { type: String, default: "" }, // copy of buyer receipt email
    source: { type: String, default: "" }, // e.g. "GHANA OFFICE", "DIRECT"

    charges: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },

    driveFolderId: String,
    driveFolderLink: String,

    files: [
      {
        label:       String,
        originalName: String,
        filename:    String,
        driveFileId: String,
        path:        String,
        mimetype:    String,
        uploadedAt:  { type: Date, default: Date.now },
      },
    ],

    additionalCosts: [
      {
        description: String,
        sell:        Number,
        cost:        Number,
      },
    ],

    pendingInvoiceItems: [
      {
        description: { type: String, required: true },
        amount:      { type: Number, required: true },
        addedAt:     { type: Date, default: Date.now },
      },
    ],

    timeline: [
      {
        action: String,
        details: String,
        createdAt: {
          type: Date,
          default: Date.now,
        },
      },
    ],
  },
  { timestamps: true }
);

// SRN must be unique per filer; sparse so orders without a filing don't collide.
orderSchema.index({ "aesFiling.srn": 1 }, { unique: true, sparse: true });

// Ghana container orders get their warehouse's default shipping line (utils/ghanaLines.js)
orderSchema.pre("save", function () {
  require("../utils/ghanaLines").applyGhanaLine(this);
});

// Copart no longer hands titles over at the yard — they mail / FedEx them. Every new
// Copart order starts as No Title (with its No Title hold) and carries the FedEx/Mailing
// fee ($35 sell / $11.80 cost). And any time the FedEx/Mailing fee is on the invoice
// without a cost, its cost is $11.80.
const FEDEX_SELL = "35", FEDEX_COST = "11.80";
orderSchema.pre("save", function () {
  const ch = { ...(this.charges || {}) };
  let chChanged = false;

  if (this.isNew && /COPART/i.test(`${this.pickupLocation || ""} ${this.pickupName || ""}`)) {
    if (this.titleStatus !== "No Title") {
      this.titleStatus = "No Title";
      this.timeline = this.timeline || [];
      this.timeline.push({ action: "Title Status", details: "Copart order → No Title automatically (Copart mails/FedExes titles).", createdAt: new Date() });
    }
    if (!(this.holds || []).some(h => h.holdType === "No Title" && !h.resolvedAt)) {
      this.holds.push({ holdType: "No Title", note: "No Title" });
    }
    if (!(Number(ch.blFedexFee) > 0)) { ch.blFedexFee = FEDEX_SELL; chChanged = true; }
  }

  // Self Tow (Self Dispatch): towing is always $100 sell / $0 cost, not the towing list
  // price — set when the order is created that way or switched to it
  if (this.dispatchMethod === "Self Dispatch" && (this.isNew || this.isModified("dispatchMethod"))) {
    if (ch.towingCharge !== "100" || ch.towingCost !== "0") { ch.towingCharge = "100"; ch.towingCost = "0"; chChanged = true; }
  }

  if (Number(ch.blFedexFee) > 0 && !(Number(ch.blFedexFeeCost) > 0)) {
    ch.blFedexFeeCost = FEDEX_COST; chChanged = true;
  }
  if (chChanged) { this.charges = ch; this.markModified("charges"); }
});

module.exports = mongoose.model("Order", orderSchema);