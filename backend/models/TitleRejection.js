const mongoose = require("mongoose");

// One per Norton Lilly "REJECTED TITLE" email the bot has handled, so none is answered twice
const schema = new mongoose.Schema({
  gmailId: { type: String, required: true, unique: true },
  subject: String,
  vins:    [String],
  result:  String, // "working" | "sent" | "held" | "already replied" | "error"
  detail:  String,
}, { timestamps: true });

module.exports = mongoose.model("TitleRejection", schema);
