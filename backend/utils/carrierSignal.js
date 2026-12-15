// Truckers often don't mark "picked up" on Central Dispatch, but they send the title or ask for
// the dock receipt, which they only do once they have the car. These read such a message.

const OURS = /dorldor|@dorldorgh\.com/i;
const GENERIC = new Set(["auto", "autos", "transport", "transportation", "llc", "inc", "corp", "trucking", "truck", "logistics",
  "express", "towing", "tow", "services", "service", "carrier", "carriers", "group", "the", "and", "car", "cars", "haul", "hauling", "company"]);

// The words the sender wrote: no quoted thread, no Google Voice footer
function newText(body) {
  return String(body || "")
    .split(/\n\s*(?:On .{5,200}wrote:|-{2,}\s*(?:Original|Forwarded) message|_{5,}|From:\s)|To respond to this text message|YOUR ACCOUNT\s/i)[0]
    .split("\n").filter((l) => !/^\s*>/.test(l)).join("\n");
}

/** Why this message shows the car is picked up, or "" if it doesn't */
function pickupSignal({ subject = "", body = "", hasAttachment = false }) {
  const text = `${subject}\n${newText(body)}`;
  if (/\bnot (yet |been )?pick|(haven'?t|have not|not yet|couldn'?t|could not|can'?t|cannot|unable to|will|going to|gonna|before (i|we))\b[^.\n]{0,25}\bpick/i.test(text)) return "";
  if (/\bpicked\b[^.\n]{0,20}\bup\b/i.test(text)) return "said they picked it up";
  if (hasAttachment && /\bbill of lading\b/i.test(text)) return "sent the bill of lading";
  if (/dock\s*rec\w*pt|\bdr\b(?!\.)/i.test(text)) return "asked for the dock receipt";
  if (hasAttachment && /\btitle\b/i.test(text) && !/\b(no|without|missing|not have|don'?t have|do not have)\s+(a |the )?title|title\b[^.\n]{0,20}\bnot\b/i.test(text)) return "sent the title";
  return "";
}

const mentions = (order, text) => {
  const vin = String(order.vin || "").toUpperCase();
  const up = String(text).toUpperCase();
  return new RegExp(`\\b${order.refNumber}\\b`).test(up) || (vin.length === 17 && (up.includes(vin) || new RegExp(`\\b${vin.slice(-6)}\\b`).test(up)));
};

const digits = (s) => (String(s).match(/(?:\+?1[ .-]?)?\(?\d{3}\)?[ .-]?\d{3}[ .-]?\d{4}/g) || []).map((p) => p.replace(/\D/g, "").slice(-10));

// The carrier's block on the signed dispatch sheet: their phones and any email
function carrierContacts(sheetText) {
  const block = (String(sheetText).match(/Carrier Info[\s\S]*?Origin Info/i) || [""])[0].replace(/^[\s\S]*?\nCarrier\s*\n/i, "");
  return {
    phones: digits(block).filter((p) => p !== "7325039191"),
    emails: (block.match(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g) || []).map((e) => e.toLowerCase()).filter((e) => !OURS.test(e)),
  };
}

/** Is this sender the carrier assigned to this order? */
function fromCarrier({ from = "", subject = "", body = "" }, order, sheetText = "") {
  const address = ((String(from).match(/<([^>]+)>/) || [])[1] || String(from)).toLowerCase();
  if (OURS.test(address)) return false;
  if (String(order.customerEmail || "").toLowerCase().includes(address)) return false;
  const { phones, emails } = carrierContacts(sheetText);
  if (emails.includes(address)) return true;
  // A text through Google Voice: <our number>.<their number>.<id>@txt.voice.google.com
  const texted = (address.match(/^1?\d{10}\.1?(\d{10})\./) || [])[1];
  if (texted) return phones.includes(texted);
  if (digits(newText(body)).some((p) => phones.includes(p))) return true;
  // dispatchfts@… for "FTS Inc", …@flashkingtransport.com for "Flashking Transport"
  const squashed = address.replace(/@(gmail|yahoo|hotmail|outlook|icloud|aol)\.com$/, "").replace(/[^a-z]/g, "");
  const words = String(order.dispatchCarrier || "").toLowerCase().split(/[^a-z]+/).filter((w) => w.length >= 3 && !GENERIC.has(w));
  if (words.some((w) => squashed.includes(w))) return true;
  // Quoting the load ID ("14626/77543436") is something only the carrier sees
  return !!order.lotNumber && `${subject}\n${newText(body)}`.includes(`${order.refNumber}/${order.lotNumber}`);
}

module.exports = { newText, pickupSignal, mentions, carrierContacts, fromCarrier };
