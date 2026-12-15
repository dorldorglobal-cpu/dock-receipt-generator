const mongoose = require("mongoose");

// One per line "missing documents" email already reported, so none is reported twice
const schema = new mongoose.Schema({
  gmailId: { type: String, required: true, unique: true },
  subject: String,
  result:  String, // "working" | "sent" | "error"
  detail:  String,
}, { timestamps: true });

module.exports = mongoose.model("MissingDocsReport", schema);
