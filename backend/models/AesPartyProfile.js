const mongoose = require("mongoose");

/**
 * A directory of AES filing parties — mirrors CBP ACE AESDirect's own
 * "Template Manager" (Eli has ~1,222 saved there). Used to auto-fill the
 * contact name + phone on the AES filing review screen when an order's
 * USPPI (or consignee) matches a company already on file, instead of
 * re-typing it every time.
 *
 * Separate from AddressBook on purpose — AddressBook is DDG's own customer/
 * consignee directory for the dock-receipt workflow (buyerAccounts, balance,
 * overdue, etc.); this is purely "who's the contact at company X for an AES
 * filing", sourced from CBP's own party types (USPPI / Ultimate Consignee).
 */
const aesPartyProfileSchema = new mongoose.Schema(
  {
    partyType: { type: String, enum: ["USPPI", "Ultimate Consignee"], required: true, index: true },
    companyName: { type: String, required: true }, // matched against order.exporterName / consigneeName, case-insensitive
    profileName: { type: String, default: "" },    // ACE's own template label, if it differs from companyName
    partyId: { type: String, default: "" },         // EIN / foreign ID — USPPI only, informational (order.usppiEin still wins)
    partyIdType: { type: String, default: "" },      // "EIN" | "Foreign Entity" | ""
    contactFirst: { type: String, default: "" },
    contactLast: { type: String, default: "" },
    phone: { type: String, default: "" },
    addressRaw: { type: String, default: "" },       // best-effort — kept as ACE printed it, not split into parts
    aceLastModified: Date,
    source: { type: String, default: "ace-template-manager" },
  },
  { timestamps: true }
);

// One profile per company name + party type (re-import updates in place).
aesPartyProfileSchema.index({ companyName: 1, partyType: 1 }, { unique: true });

module.exports = mongoose.model("AesPartyProfile", aesPartyProfileSchema);
