// The buyer printed on an auction receipt, and whether their address is outside the US.
// foreign: true (name/address returned) | false (US buyer) | null (couldn't tell)
const pdfParse = require("pdf-parse");

const COUNTRIES = { GH: "GHANA", NG: "NIGERIA", BJ: "BENIN", TG: "TOGO", CI: "IVORY COAST", SN: "SENEGAL", CM: "CAMEROON", LR: "LIBERIA", GM: "GAMBIA" };
const US_END = /[A-Z]{2}\.?\s*\d{5}(-\d{4})?$/;
const FOREIGN_END = new RegExp(`^,\\s*(.+?)\\s*(${Object.keys(COUNTRIES).join("|")})\\s*([A-Z]{0,3}\\d{0,6})$`);
const ADDRESS_START = /\d|^(HNO|H\/NO|HOUSE|NO\.|PLOT|P\.?\s?O\.?\b|BOX|D\.?T\.?D|C\/O)/i;
const unknown = { foreign: null };
// IAA prints "XX" for every foreign country; "" when the city doesn't say which
const countryOf = (s) => /ABUJA|LAGOS|IBADAN|KANO|PORT\s?HARCOURT|LUGBE|BENIN CITY|NIGERIA/i.test(s) ? "NIGERIA"
  : /ACCRA|TEMA|KUMASI|TAKORADI|GHANA/i.test(s) ? "GHANA" : "";

function readBuyer(text) {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

  // Copart: MEMBER: … SELLER:, then the member's name and address, ending ", CITY<state/country>"
  const member = lines.findIndex((l) => /^MEMBER:\s*\d+/i.test(l));
  if (member >= 0) {
    const labels = lines.findIndex((l, i) => i >= member && /SELLER:/i.test(l));
    const end = lines.findIndex((l, i) => i > labels && l.startsWith(","));
    if (labels < 0 || end < 0 || end - labels > 8) return unknown;
    if (US_END.test(lines[end])) return { foreign: false };
    const m = lines[end].match(FOREIGN_END);
    if (!m) return unknown;
    const block = lines.slice(labels + 1, end);
    let split = block.findIndex((l, i) => i > 0 && ADDRESS_START.test(l));
    const sure = split > 0;
    if (!sure) split = 1;
    return {
      foreign: true, sure,
      name: block.slice(0, split).join(" ").replace(/_/g, " ").toUpperCase(),
      address: block.slice(split).join(" ").toUpperCase(),
      city: m[1].replace(/,$/, "").trim().toUpperCase(),
      country: COUNTRIES[m[2]],
    };
  }

  // IAA: "Invoice To:" block. A foreign buyer's last line reads "CBD ABUJA, XX. 234001"
  const to = lines.findIndex((l) => /^Invoice To:/i.test(l));
  if (to >= 0) {
    const block = lines.slice(to + 1, to + 14);
    // The charges column is mixed into the block; its lines all carry a "$"
    const stop = lines.findIndex((l, i) => i > to && /^Check #/i.test(l));
    const own = lines.slice(to + 1, stop > to ? stop : to + 14).filter((l) => !l.includes("$"));
    const end = own.findIndex((l) => /,\s*XX\.?(\s*[A-Z]{0,3}\d{0,6})?$/.test(l));
    if (end >= 2) {
      const city = own[end].replace(/,\s*XX\b.*$/, "").replace(/^CBD\s+/i, "").trim().toUpperCase();
      const address = own.slice(1, end).join(" ").toUpperCase();
      const country = countryOf(`${address} ${city}`);
      return { foreign: true, sure: true, name: own[0].toUpperCase(), address, city, country };
    }
    if (block.some((l) => /,\s*[A-Z]{2}\.?\s+\d{5}(-\d{4})?$/.test(l))) return { foreign: false };
  }
  return unknown;
}

async function readBuyerPdf(buffer) {
  try { return readBuyer((await pdfParse(buffer)).text); }
  catch { return unknown; }
}

module.exports = { readBuyer, readBuyerPdf };
