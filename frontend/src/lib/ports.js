// Read the shipping line and port of loading out of a terminal / delivery name,
// e.g. "SALLAUM – BALTIMORE (SOUTH LOCUST POINT)" → { line: "SALLAUM", pol: "BALTIMORE" },
//      "ACL – JACKSONVILLE (HORIZON)"            → { line: "ACL",     pol: "JACKSONVILLE" }.
// Either part is "" when the text doesn't say. `city` (the terminal's address city)
// is used for the port when the name doesn't name one.

export function lineFromText(text) {
  const u = String(text || "").toUpperCase();
  if (/SALLAUM/.test(u)) return "SALLAUM";
  if (/\bACL\b|GRIMALDI|ATLANTIC CONTAINER/.test(u)) return "ACL";
  return "";
}

export function polFromText(text) {
  const u = String(text || "").toUpperCase();
  if (/PROVIDENCE|DAVISVILLE|QUONSET/.test(u)) return "PROVIDENCE";
  if (/BALTIMORE|LOCUST|TRADEPOINT|DUNDALK|SPARROWS/.test(u)) return "BALTIMORE";
  if (/JACKSONVILLE|\bJAX\b|BLOUNT|TALLEYRAND|DAMES POINT/.test(u)) return "JACKSONVILLE";
  if (/FREEPORT/.test(u)) return "FREEPORT";
  if (/WILMINGTON/.test(u)) return "WILMINGTON";
  if (/BRUNSWICK/.test(u)) return "BRUNSWICK";
  if (/NEWARK|PORT ELIZABETH|BAYONNE/.test(u)) return "NEWARK";
  if (/SAVANNAH/.test(u)) return "SAVANNAH";
  if (/HOUSTON/.test(u)) return "HOUSTON";
  if (/LONG BEACH/.test(u)) return "LONG BEACH";
  if (/NEW YORK/.test(u)) return "NEW YORK";
  return "";
}

export function portLineFromDelivery(name, city = "") {
  return { line: lineFromText(name), pol: polFromText(name) || polFromText(city) };
}

// Pick which of several same-line, same-port address-book terminals an order means,
// from the delivery terminal saved on it. A full-name match wins; only then single
// words, and never generic ones: "TRADEPOINT" contains "POINT", which used to
// send Trade Point orders to "SOUTH LOCUST POINT" (#14657).
export function pickTerminal(candidates, saved) {
  const squash = s => String(s || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  const nickname = p => String(p.companyName || "").toUpperCase().split("(")[1]?.split(")")[0] || "";
  const words = s => String(s || "").toUpperCase().split(/[^A-Z0-9]+/);
  const want = squash(saved);
  if (!want) return candidates[0] || null;
  const savedWords = new Set(words(saved));
  return candidates.find(p => squash(p.companyName) === want)
    || candidates.find(p => want.includes(squash(p.companyName)))
    || candidates.find(p => squash(nickname(p)) && want.includes(squash(nickname(p))))
    || candidates.find(p => words(nickname(p)).some(w => w.length > 3 && !["POINT", "PORT", "TERMINAL"].includes(w) && savedWords.has(w)))
    || candidates[0] || null;
}
