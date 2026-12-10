const mongoose = require("mongoose");

// One per "<ref> title" photo email the bot has handled, so none is filed twice
const schema = new mongoose.Schema({
  gmailId:  { type: String, required: true, unique: true },
  subject:  String,
  ref:      String,
  result:   String, // "working" | "uploaded" | "held" | "error"
  detail:   String,
  attempts: { type: Number, default: 1 },
}, { timestamps: true });

module.exports = mongoose.model("TitleEmail", schema);
