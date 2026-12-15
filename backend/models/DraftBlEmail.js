const mongoose = require("mongoose");

// One per carrier "Draft BL" email the bot has handled, so none is filed (or emailed to a customer) twice
const schema = new mongoose.Schema({
  gmailId:  { type: String, required: true, unique: true },
  subject:  String,
  result:   String, // "working" | "done" | "held" | "error"
  detail:   String,
  attempts: { type: Number, default: 1 },
}, { timestamps: true });

module.exports = mongoose.model("DraftBlEmail", schema);
