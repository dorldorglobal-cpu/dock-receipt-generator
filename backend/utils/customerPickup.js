// Pickups a customer emails us directly: the auction invoice plus a line such as
// "Take this Unit to SALLAUM Line and Lagos as POD GATE PASS PIN:12345".
// Only listed senders count. Add an address here to take another customer's.
const { readNote } = require("./selfPickup");

const CUSTOMER_SENDERS = {
  "silentzone85@gmail.com": "NUSAIB AUTOMOBILE VENTURES", // Umar Muhammad
  "jim.oladayo@gmail.com": "Success energy autos", // Oladayo Jimoh, IAA pickups
  "nuraty@gmail.com": "NURUDEEN TUNDE YAHAYA",
};

// What they wrote this time, without the earlier messages quoted under a reply
function ownWords(body) {
  const text = String(body || "");
  const quoted = text.search(/^\s*>|\bOn (Mon|Tue|Wed|Thu|Fri|Sat|Sun)\b[\s\S]{0,200}?wrote:|-{5,}\s*Forwarded message/m);
  return (quoted >= 0 ? text.slice(0, quoted) : text).replace(/\s+/g, " ").trim();
}

// null when it isn't a listed customer asking for a pickup. Their subjects start with
// "RE:" and can be left over from an earlier car, so the message itself comes first.
function readCustomerNote(from, subject, body) {
  const address = (String(from).match(/<([^>]+)>/) || [, String(from)])[1].trim().toLowerCase();
  const customer = CUSTOMER_SENDERS[address];
  const words = ownWords(body);
  if (!customer || !/take this unit|gate\s?pass|pick\s?-?up/i.test(words)) return null;

  const note = readNote("", words);
  if (!note) return null;
  const heading = readNote("", String(subject).replace(/^\s*(re|fwd?)\s*[:;]\s*/i, "")) || {};
  // Whatever follows the standard line and the PIN is a request of its own
  // (only for the "...as POD" wording; a plain "find the receipt and gate pass" note has none)
  const request = !/\bas\s+POD\b/i.test(words) ? "" : words
    .replace(/^.*?\bas\s+POD\b/i, "")
    .replace(/GATE\s?PASS\s*(PIN)?\s*[:#]?\s*[A-Z0-9]{4,6}\b/i, "")
    .replace(/^[\s.,;-]+|[\s.,;-]+$/g, "");

  return {
    ...note,
    customer,
    pod: note.pod || heading.pod || "",
    shippingLine: note.shippingLine || heading.shippingLine || "",
    // "change the tire to avoid forklift" doesn't make it a forklift unit
    condition: /avoid[\s\S]{0,40}fork\s?lift/i.test(words) ? "" : note.condition,
    request: request.length > 3 ? request.slice(0, 200) : "",
  };
}

module.exports = { CUSTOMER_SENDERS, readCustomerNote };
