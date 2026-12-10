// Reads the office's "ORDER DETAILS" request form. Its PDF text runs labels straight
// into values ("DESTINATIONTEMA", "CONSIGNEE DETAILSName: …").
const pdfParse = require("pdf-parse");

function readForm(text) {
  if (!/ORDER\s+DETAILS/i.test(text) || !/MODE\s+OF\s+SHIPPING/i.test(text)) return null;
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const field = (label) => {
    const rx = new RegExp(`^${label}\\s*:?\\s*(.*)$`, "i");
    const i = lines.findIndex((l) => rx.test(l));
    return i < 0 ? "" : lines[i].match(rx)[1].trim();
  };

  // A party block runs from its heading to the next one; the first line shares the heading
  const HEADINGS = /^(IMPORTER\s*\/\s*CUSTOMER|CONSIGNEE\s+DETAILS|NOTIFY\s+PARTY|TOWING\s+QUOTE)/i;
  const party = (heading) => {
    const out = {};
    let i = lines.findIndex((l) => heading.test(l));
    if (i < 0) return out;
    for (let first = true; i < lines.length; i++, first = false) {
      if (!first && HEADINGS.test(lines[i])) break;
      const m = lines[i].replace(heading, "").match(/^\s*(Name|Contact|Country|Postal|Residential|Email)\s*:\s*(.*)$/i);
      if (m) out[m[1].toLowerCase()] = m[2].trim();
    }
    return out;
  };
  const importer = party(/^IMPORTER\s*\/\s*CUSTOMER/i);
  const consignee = party(/^CONSIGNEE\s+DETAILS/i);
  // An empty consignee block falls back to the importer (flagged for a person to check)
  const receiver = consignee.name ? consignee : importer;
  const parts = (receiver.postal || receiver.residential || "").split(",").map((s) => s.trim()).filter(Boolean);
  const city = parts.length > 1 ? parts.pop() : "";

  const quoteAt = lines.findIndex((l) => /^TOWING\s+QUOTE/i.test(l));
  const quote = quoteAt < 0 ? "" : ((lines.slice(quoteAt, quoteAt + 2).join(" ").match(/\d[\d,]*(\.\d+)?/) || [""])[0]).replace(/,/g, "");

  const mode = field("MODE OF SHIPPING");
  const line = field("PREFERRED SHIPPING LINE").toUpperCase();
  return {
    vin: ((field("VIN").match(/[A-HJ-NPR-Z0-9]{17}/i) || [""])[0]).toUpperCase(),
    requestType: /container/i.test(mode) ? "Container" : /ro\s*-?\s*ro/i.test(mode) ? "RORO" : "",
    lotNumber: (field("BUYER LOT").match(/^\d+$/) || [""])[0],
    pod: field("DESTINATION").toUpperCase(),
    shippingLine: /GRIMALDI|\bACL\b/.test(line) ? "ACL" : /SALLAUM/.test(line) ? "SALLAUM" : "",
    selfDispatch: /SELF[\s_-]*(DISPATCH|TOW|DELIVER)/i.test(`${field("LOCATION")} ${field("BUYER LOT")}`),
    consigneeName: (receiver.name || "").toUpperCase(),
    fromImporter: !consignee.name,
    consigneeAddress: parts.join(", ").toUpperCase(),
    consigneeCity: city.toUpperCase(),
    consigneeCountry: (receiver.country || "GHANA").toUpperCase(),
    towingQuote: Number(quote) > 0 ? String(Number(quote)) : "",
  };
}

async function readFormPdf(buffer) {
  try { return readForm((await pdfParse(buffer)).text); }
  catch { return null; }
}

module.exports = { readForm, readFormPdf };
