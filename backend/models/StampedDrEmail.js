const mongoose = require("mongoose");

// One per email the stamped-DR bot has looked at, so none is read or filed twice
const schema = new mongoose.Schema({
  gmailId:  { type: String, required: true, unique: true },
  subject:  String,
  ref:      String,
  result:   String, // "working" | "none" (no stamped DR in it) | "filed" | "held" | "error"
  detail:   String,
  attempts: { type: Number, default: 1 },
}, { timestamps: true });

module.exports = mongoose.model("StampedDrEmail", schema);
