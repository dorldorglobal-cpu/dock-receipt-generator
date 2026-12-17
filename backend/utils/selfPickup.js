// Pickups that arrive by WhatsApp: the owner emails them to himself as
// "<customer> <port> [roro]" with the PIN in the body and the auction invoice attached.
const { readPin } = require("./readPin");

const PORTS = /\b(TEMA|TAKORADI|LAGOS|APAPA|TINCAN|LOME|COTONOU|DAKAR|ABIDJAN|DURBAN)\b/i;
const NOT_PICKUPS = /^\s*re\s*:|DOCK\s*RECEIPT|PAYMENT|INVOICE\s*#|RELEASE|BILL\s+OF\s+LADING|LOAD\s*LIST/i;
const barePin = (body) => {
  const t = String(body || "").trim();
  return /^[A-Z0-9]{4,6}$/i.test(t) && /\d/.test(t) ? t.toUpperCase() : "";
};

// Which warehouse: a state anywhere in the subject, or next to "warehouse" in the body
// (a bare "CA" or "GA" elsewhere in a body is too easy to misread)
const STATE_CODES = { "NEW JERSEY": "NJ", GEORGIA: "GA", SAVANNAH: "GA", TEXAS: "TX", HOUSTON: "TX", CALIFORNIA: "CA" };
const PLACE = `NJ|GA|TX|CA|${Object.keys(STATE_CODES).join("|")}`;
function namedWarehouse(subject, body) {
  const m = String(subject).match(new RegExp(`\\b(${PLACE})\\b`, "i"))
    || String(body).match(new RegExp(`\\b(${PLACE})\\s+WAREHOUSE\\b`, "i"))
    || String(body).match(new RegExp(`\\bWAREHOUSE\\s*(?:IN|:|-)?\\s*(${PLACE})\\b`, "i"));
  const found = (m?.[1] || "").toUpperCase();
  return STATE_CODES[found] || found;
}

// What the subject and body say; null when the email isn't a pickup
function readNote(subject, body) {
  if (NOT_PICKUPS.test(subject || "")) return null;
  const words = `${subject}\n${body}`;
  // A forward's content sits under a "From:" header, which readPin treats as quoted; the
  // subject doesn't always keep its "Fwd:" (it gets retyped to add the warehouse)
  const isForward = /^\s*fwd?\s*:/i.test(subject || "") || /-{5,}\s*Forwarded message/i.test(body || "");
  const forwarded = isForward ? readPin(String(body).replace(/^.*(Forwarded message|From:).*$/gim, "")) : "";
  const pin = readPin(words) || barePin(body) || forwarded;
  const pod = ((words.match(PORTS) || [])[1] || "").toUpperCase().replace(/APAPA|TINCAN/, "LAGOS");
  const shippingLine = /\b(SALLAUM|SALLUAM|SALAUM|SALUM)\b/i.test(words) ? "SALLAUM" : /\b(ACL|GRIMALDI)\b/i.test(words) ? "ACL" : "";
  const requestType = /\b(CONTAINER|WAREHOUSE)\b/i.test(words) ? "Container" : shippingLine || /\bRO[\s-]?RO\b/i.test(words) ? "RORO" : "";
  if (!pod && !requestType && !pin && !/PICK\s?-?UP/i.test(words)) return null;
  const warehouse = requestType === "Container" ? namedWarehouse(subject, body) : "";
  const condition = /\bFORK\s?LIFT\b/i.test(words) ? "Forklift" : /\bNON[\s-]?RUN(NER)?\b|\bINOP\b|DOES\s?N[O']?T\s+(RUN|START)/i.test(words) ? "Nonrunner" : "";
  const towing = (words.match(/\bTOW(?:ING)?(?:\s*CHARGE)?\s*[:=]?\s*\$?\s*(\d{2,5})\b/i) || [])[1] || "";
  // The subject without the port, shipping type and counter is the customer's name
  const customer = String(subject || "").replace(/^\s*fwd?\s*:/i, "")
    .replace(new RegExp(PORTS.source, "gi"), " ")
    .replace(/\b(RO[\s-]?RO|CONTAINER|WAREHOUSE|NJ|GA|TX|CA|NON[\s-]?RUN(NER)?|FORK\s?LIFT|INOP|TOW(ING)?|PICK\s?-?UP|SALLAUM|SALLUAM|ACL|GRIMALDI|PIN|\d+)\b/gi, " ")
    .replace(/\s+/g, " ").trim();
  return { customer, pod, shippingLine, requestType, pin, warehouse, condition, towing };
}

const squash = (s) => String(s || "").toUpperCase().replace(/[^A-Z0-9]/g, "");

// Match the short name to one we already bill: "al hakim" → "AL HAKIM DYNAMIC VENTURES".
// Names are newest first; the invoice's buyer name is the second try.
function matchCustomer(hint, buyerName, names) {
  for (const wanted of [squash(hint), squash(buyerName)]) {
    if (wanted.length < 3) continue;
    const hit = names.find((n) => squash(n) === wanted)
      || names.find((n) => squash(n).startsWith(wanted) || (squash(n).length > 5 && wanted.startsWith(squash(n))));
    if (hit) return hit;
  }
  return "";
}

module.exports = { readNote, matchCustomer };
