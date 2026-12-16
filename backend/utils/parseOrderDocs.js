const fs = require("fs");
const pdfParse = require("pdf-parse");
const { extractAESFields } = require("./llmExtract");

function clean(v) {
  return (v || "").toString().replace(/\s+/g, " ").trim();
}

function cleanUpper(v) {
  return clean(v).toUpperCase();
}

function lineAfter(lines, label) {
  const i = lines.findIndex((l) => cleanUpper(l).includes(cleanUpper(label)));
  return i !== -1 ? clean(lines[i + 1]) : "";
}

function extractPhoneEmail(text) {
  const phoneMatch = text.match(/(?:Phone|Tel|Cell)[:\s]*([\d()\s\-+]{7,20})/i);
  const emailMatch = text.match(/[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}/);
  return {
    phone: phoneMatch ? clean(phoneMatch[1]) : "",
    email: emailMatch ? emailMatch[0] : "",
  };
}

function parseAddressParts(t) {
  const p = clean(t).split(",").map(clean).filter(Boolean);
  let address = p[0] || "";
  let city = "";
  let state = "";
  let zip = "";

  if (p[1] && /^(STE|SUITE|UNIT|APT|#)/i.test(p[1])) {
    address = `${p[0]} ${p[1]}`;
    city = p[2] || "";
    state = (p[3] || "").split(" ")[0] || "";
    zip = (p[3] || "").split(" ")[1] || "";
  } else {
    city = p[1] || "";
    state = (p[2] || "").split(" ")[0] || "";
    zip = (p[2] || "").split(" ")[1] || "";
  }

  return {
    address: cleanUpper(address.replace(/,\s*US$/i, "")),
    city: cleanUpper(city),
    state: cleanUpper(state),
    zip,
  };
}

// ISO 3779 / NHTSA VIN check-digit validation — real math, not just "is a digit".
// Without this, any incidental 17-char alphanumeric run (a resale certificate #,
// a concatenated ID field, etc.) can masquerade as a VIN. See findVin() below.
const VIN_TRANSLIT = {
  A: 1, B: 2, C: 3, D: 4, E: 5, F: 6, G: 7, H: 8,
  J: 1, K: 2, L: 3, M: 4, N: 5, P: 7, R: 9,
  S: 2, T: 3, U: 4, V: 5, W: 6, X: 7, Y: 8, Z: 9,
};
const VIN_WEIGHTS = [8, 7, 6, 5, 4, 3, 2, 10, 0, 9, 8, 7, 6, 5, 4, 3, 2];
function isValidVinChecksum(vin) {
  if (!/^[A-HJ-NPR-Z0-9]{17}$/.test(vin)) return false;
  let sum = 0;
  for (let i = 0; i < 17; i++) {
    const ch = vin[i];
    const val = /\d/.test(ch) ? Number(ch) : VIN_TRANSLIT[ch];
    if (val === undefined) return false;
    sum += val * VIN_WEIGHTS[i];
  }
  const check = sum % 11;
  return vin[8] === (check === 10 ? "X" : String(check));
}

function findVin(text) {
  const upper = text.toUpperCase();
  const candidates = [];

  // Pattern 1: ACE/AESDirect concatenated format: "NO14204T1C11AK7NU678515"
  // (unit + weight + VIN jammed together — no spaces, no word boundaries between them)
  const noConcat = upper.match(/NO\d{3,5}([A-HJ-NPR-Z0-9]{17})/);
  if (noConcat) candidates.push(noConcat[1]);
  // Pattern 2: Standard — weight then whitespace then VIN
  const afterWeight = upper.match(/\b\d{3,5}\s+([A-HJ-NPR-Z0-9]{17})\b/);
  if (afterWeight) candidates.push(afterWeight[1]);
  // Pattern 3: Comma-formatted mileage directly followed by VIN (IAA table rows)
  // e.g. "227,0555UXWZ7C55G0R32171" → mileage = 227,055  VIN = 5UXWZ7C55G0R32171
  const afterComma = upper.match(/\d{1,3},\d{3}([A-HJ-NPR-Z0-9]{17})/);
  if (afterComma) candidates.push(afterComma[1]);
  // Pattern 4: Generic — every standalone 17-char alphanumeric run with clean word
  // boundaries on both sides (there can be several on a page; a resale cert #,
  // account #, etc. can incidentally be 17 chars too — checksum picks the real one).
  const normalMatches = [...upper.matchAll(/\b[A-HJ-NPR-Z0-9]{17}\b/g)];
  for (const m of normalMatches) candidates.push(m[0]);
  // Pattern 5: VIN concatenated with a trailing code (no comma prefix)
  // e.g. "5UXWZ7C55G0R32171HYM1024" — space between VIN and title code was dropped.
  const embedded = [...upper.matchAll(/\b([A-HJ-NPR-Z0-9]{17})[A-HJ-NPR-Z0-9]+\b/g)];
  for (const m of embedded) candidates.push(m[1]);
  // Pattern 6: VIN glued to LEADING junk with no separator at all, e.g. an IAA
  // dense row where a leftover mileage digit sticks directly to the VIN's front:
  // "...Silver14T1BF1FKXDU212078" — the real VIN is 1 character in, so it has
  // no boundary of its own and patterns 1-5 (which all anchor to a boundary)
  // never generate it as a candidate. Slide a 17-char window across every long
  // bounded run and let checksum validation (below) pick the real one out.
  // Uses the full A-Z0-9 alphabet (not the VIN-safe subset) to find the run's
  // true boundaries — \b doesn't know I/O/Q are VIN-illegal, so a restricted
  // class here would falsely split the run right at a word-internal I/O/Q
  // (e.g. "Silver" or "Toyota") and hide the real VIN inside a fragment.
  // isValidVinChecksum() below rejects any window that still contains one.
  const longRuns = [...upper.matchAll(/\b[A-Z0-9]{18,80}\b/g)];
  const longRunFallbacks = [];
  for (const m of longRuns) {
    const run = m[0];
    for (let i = 0; i + 17 <= run.length; i++) {
      const window = run.slice(i, i + 17);
      // A VIN's start is either the very beginning of the glued run or right
      // after a mileage digit — never mid-word inside a make/color name (e.g.
      // "Silver" or "Toyota"). Try those plausible offsets first; the mod-11
      // checksum alone is weak enough (~1-in-11) that a long run can produce
      // an unrelated window that coincidentally also validates, so offsets
      // that could only be a coincidence go in a separate, lower-priority list.
      if (i === 0 || /\d/.test(run[i - 1])) candidates.push(window);
      else longRunFallbacks.push(window);
    }
  }

  // Prefer whichever candidate actually passes real VIN checksum validation,
  // regardless of which pattern found it first.
  for (const c of candidates) {
    if (isValidVinChecksum(c)) return c;
  }
  // Structurally-implausible long-run offsets — only reached if nothing above
  // validated. Still real checksum matches, just less likely to be genuine.
  for (const c of longRunFallbacks) {
    if (isValidVinChecksum(c)) return c;
  }
  // Font-rendering glitches occasionally turn a "0" into a stray "O" (or "1"
  // into "I") in the extracted text — both are illegal VIN characters, so a
  // 17-char run containing one is never a real match under the strict regex
  // classes above. Try a relaxed scan that allows them, then correct and
  // re-check the checksum before trusting it.
  const relaxedMatches = [...upper.matchAll(/\b[A-Z0-9]{17}\b/g)].map(m => m[0]);
  for (const c of relaxedMatches) {
    if (!/[IOQ]/.test(c)) continue; // already covered by the strict patterns above
    const fixed = c.replace(/O/g, "0").replace(/I/g, "1");
    if (isValidVinChecksum(fixed)) return fixed;
  }
  // Nothing passed checksum (foreign/non-standard VIN, OCR noise, etc.) —
  // fall back to the old weak heuristic so we still extract *something*.
  for (const c of candidates) {
    if (/[\dX]/.test(c[8])) return c;
  }
  return "";
}

function findITN(text) {
  const match = text.match(/\bX\d{14,}\b/i);
  return match ? match[0].toUpperCase() : "";
}

// USPPI EIN — deterministic, unambiguous label ("b. USPPI EIN (IRS) or ID Number"),
// so extract it the same way regardless of LLM vs regex path (like findITN above).
function findUsppiEin(text) {
  const m = text.match(/USPPI EIN[^\n]*\n\s*(\d{7,})/i) || text.match(/b\.\s*USPPI EIN[\s\S]{0,40}?(\d{7,})/i);
  return m ? m[1] : "";
}

// Vehicle title number + state — the EEI prints them right after the VIN as
// "VIN / TITLE NUMBER / STATE" (field 20f). Deterministic given the VIN.
function findVehicleTitle(text, vin) {
  if (!vin) return { titleNumber: "", titleState: "" };
  const esc = vin.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = text.match(new RegExp(`${esc}\\s*/\\s*([A-Za-z0-9-]{3,})\\s*/\\s*([A-Za-z]{2})\\b`, "i"));
  return m ? { titleNumber: m[1], titleState: m[2].toUpperCase() } : { titleNumber: "", titleState: "" };
}

// ── Port reference data (single source of truth for port matching/normalizing) ──
const PORT_DEFS = [
  { name: "JACKSONVILLE", aliases: ["JACKSONVILLE"],             group: "POL" },
  { name: "BALTIMORE",    aliases: ["BALTIMORE"],                group: "POL" },
  { name: "PROVIDENCE",   aliases: ["PROVIDENCE", "DAVISVILLE"], group: "POL" },
  { name: "FREEPORT",     aliases: ["FREEPORT"],                 group: "POL" },
  { name: "WILMINGTON",   aliases: ["WILMINGTON"],               group: "POL" },
  { name: "BRUNSWICK",    aliases: ["BRUNSWICK"],                group: "POL" },
  { name: "NEWARK",       aliases: ["NEWARK"],                   group: "POL" },
  { name: "TEMA",         aliases: ["TEMA"],       group: "POD", country: "GHANA" },
  { name: "LAGOS",        aliases: ["LAGOS"],      group: "POD", country: "NIGERIA" },
  { name: "COTONOU",      aliases: ["COTONOU"],    group: "POD", country: "BENIN" },
  { name: "LOME",         aliases: ["LOME"],       group: "POD", country: "TOGO" },
  { name: "DAKAR",        aliases: ["DAKAR"],      group: "POD", country: "SENEGAL" },
  { name: "DURBAN",       aliases: ["DURBAN"],     group: "POD", country: "SOUTH AFRICA" },
  { name: "ABIDJAN",      aliases: ["ABIDJAN"],    group: "POD", country: "IVORY COAST" },
];

// Regex matching any port alias, optionally restricted to one group ("POL" | "POD")
function portAliasRegex(group) {
  const aliases = PORT_DEFS.filter(p => !group || p.group === group).flatMap(p => p.aliases);
  return new RegExp(`\\b(${aliases.join("|")})\\b`, "i");
}

function normalizePort(raw) {
  const u = cleanUpper(raw || "");
  const hit = PORT_DEFS.find(p => p.aliases.some(a => u.includes(a)));
  return hit ? hit.name : clean(raw);
}

function countryFromPod(pod) {
  const hit = PORT_DEFS.find(p => p.name === cleanUpper(pod));
  return hit?.country || "";
}

function extractVehicleData(text) {
  const upper = text.toUpperCase();
  const compact = upper.replace(/\s+/g, " ");

  const vin = findVin(compact);
  let weightKgs = "";
  let value = "";

  const verifyWeight = compact.match(/\b1\s+NO\s+(\d{3,6})\s+VERIFY:/i);
  if (verifyWeight) {
    weightKgs = verifyWeight[1];
  }
  if (!weightKgs) {
    const commodityStart = compact.indexOf("20. SCH B/HTS DESCRIPTION");
    const verifyIndex = compact.indexOf("VERIFY:");
    if (commodityStart !== -1 && verifyIndex !== -1 && verifyIndex > commodityStart) {
      const beforeVerify = compact.slice(commodityStart, verifyIndex);
      const nums = beforeVerify.match(/\b\d{3,6}\b/g) || [];
      if (nums.length) weightKgs = nums[nums.length - 1];
    }
  }

  if (vin) {
    const vinIndex = compact.indexOf(vin);
    if (vinIndex !== -1) {
      const afterVin = compact.slice(vinIndex + vin.length, vinIndex + vin.length + 200);
      const stateValueMatch = afterVin.match(/\/\s*[A-Z]{2}\s+(\d{3,8})\b/);
      if (stateValueMatch) {
        value = stateValueMatch[1];
      } else {
        const nums = afterVin.match(/\b\d{3,8}\b/g) || [];
        value = nums.length ? nums[nums.length - 1] : "";
      }
    }
  }

  // vehicle year/make/model
  let year = "", make = "", model = "";
  const NOT_A_MAKE = /^(MEMBER|PAID|DATE|SALE|SOLD|BUYER|GATE|TITLE|ITEM|YARD|KEYS?|ROW|THROUGH|AGREES|THAT|THE|VEHICLE|HAS|BEEN|WITH|NO)$/i;
  const vehiclePatterns = [
    /(\d{4})\s+([A-Z]+)\s+([A-Z0-9 \-]+)/i,
    /Vehicle Description[:\s]+(\d{4})\s+([A-Z]+)\s+([A-Z0-9 \-]+)/i,
  ];
  for (const p of vehiclePatterns) {
    const m = text.match(p);
    if (m && !NOT_A_MAKE.test(m[2])) {
      year = clean(m[1]);
      make = clean(m[2]);
      model = clean(m[3]).split(vin)[0].trim();
      break;
    }
  }

  // Fuel type from model name or dedicated field
  let fuelType = "";
  if (/\b(ELECTRIC|FULL.?ELECTRIC|EV\b|BEV\b|BATTERY.?ELECTRIC)\b/.test(upper)) fuelType = "Electric";
  else if (/\b(HYBRID|HEV\b|PHEV\b|PLUG.?IN)\b/.test(upper)) fuelType = "Hybrid";
  else if (/\b(DIESEL|TDI\b|HDI\b)\b/.test(upper)) fuelType = "Diesel";
  const modelUp = (model || "").toUpperCase();
  if (!fuelType) {
    if (/HYBRID|HEV|PHEV/.test(modelUp)) fuelType = "Hybrid";
    else if (/ELECTRIC|EV\b|BEV/.test(modelUp)) fuelType = "Electric";
  }

  // Strip fuel type keywords and trim levels from model name
  model = model
    .replace(/\b(HYBRID|PLUG.?IN|PHEV|HEV|ELECTRIC|BEV|EV|DIESEL|TDI|HDI)\b/gi, "")
    .replace(/\b(EXL|EX-L|EX|LX|SE|LE|XLE|XSE|XLT|SXT|GT|SV|SR|TRD|LIMITED|SPORT|PREMIUM|PLUS|ULTRA|AWD|FWD|4WD|4X4|2WD)\b/gi, "")
    .replace(/\s{2,}/g, " ").trim();

  return { vin, weightKgs, value, year, make, model, fuelType };
}

function findWeight(text) {
  const match = text.match(/(?:Weight|Shipping Weight|Gross Weight)[:\s]+([\d,]+)/i);
  return match ? clean(match[1]).replace(/,/g, "") : "";
}

function findCondition(text) {
  const upper = text.toUpperCase();
  if (upper.includes("FORKLIFT")) return "Forklift";
  if (upper.includes("NON RUNNER") || upper.includes("NONRUNNER") || upper.includes("INOPERABLE")) {
    return "Nonrunner";
  }
  return "";
}

async function parsePdfFile(filePath) {
  const buffer = fs.readFileSync(filePath);
  const data = await pdfParse(buffer);
  return data.text || "";
}

// ── Full AES parsing — regex implementation (extracts consignee, exporter, ──
// vessel, all DR fields). Kept intact and still used by
// backend/scripts/try-llm-extraction.js for comparison, even though parseAES
// below now calls the LLM version by default. To revert, make parseAES below
// call this function instead — no other code changes needed since every
// caller uses parseAES's name/shape, not this one directly.
async function parseAESRegex(filePath) {
  const text = await parsePdfFile(filePath);
  const lines = text.split(/\r?\n/).map(clean).filter(Boolean);

  // ── ACE/AESDirect two-column PDF helpers ──────────────────────────────
  // ACE/AESDirect (trade.cbp.dhs.gov) renders as a two-column HTML table.
  // pdf-parse interleaves rows: right-column field labels appear BETWEEN a
  // left-column label and its value:
  //   "1a. U.S. PRINCIPAL PARTY"   ← left col header
  //   "b. USPPI EIN (IRS)..."      ← right col header (interleaved)
  //   "STATE FARM MUTUAL"           ← actual value we want
  // valueAfterLabel skips those interleaved AES labels to reach the true value.
  function valueAfterLabel(label, maxSkip = 8) {
    const i = lines.findIndex(l => cleanUpper(l).includes(cleanUpper(label)));
    if (i === -1) return "";
    for (let j = i + 1; j <= Math.min(i + maxSkip, lines.length - 1); j++) {
      const l = lines[j];
      // Skip AES field labels like "b. USPPI EIN...", "10. PORT OF EXPORT", "5a. ..."
      if (/^(\d{1,2}[a-z]?|[a-z])\.\s/i.test(l)) continue;
      if (l.length < 2) continue;
      return clean(l);
    }
    return "";
  }

  // Scan up to 15 lines after label for a line matching the given port pattern
  function portNearLabel(label, rx) {
    const pat = rx || portAliasRegex();
    const i = lines.findIndex(l => cleanUpper(l).includes(cleanUpper(label)));
    if (i === -1) return "";
    for (let j = i + 1; j <= Math.min(i + 15, lines.length - 1); j++) {
      if (pat.test(lines[j])) return normalizePort(lines[j]);
    }
    return "";
  }
  // ───────────────────────────────────────────────────────────────────────

  const bookingNumber =
    clean(text.match(/S3-\d+/i)?.[0] || "") ||
    valueAfterLabel("3. TRANSPORTATION REFERENCE NO.");

  const referenceNumber = valueAfterLabel("14. SHIPMENT REFERENCE NO.");

  // Exporter (USPPI — the vehicle's seller of record, NOT DDG; see aesWeblink.js)
  const exporterName = valueAfterLabel("1a. U.S. PRINCIPAL PARTY");
  // After exporter name comes the EIN (all digits) then the street address.
  let usppiEin = "";
  const exporterAddressLine = (() => {
    const ni = lines.findIndex(l => cleanUpper(l) === cleanUpper(exporterName));
    if (ni === -1) return "";
    for (let j = ni + 1; j <= Math.min(ni + 5, lines.length - 1); j++) {
      const l = lines[j];
      if (/^(\d{1,2}[a-z]?|[a-z])\.\s/i.test(l)) break; // hit next AES field, stop
      if (/^\d{7,}$/.test(clean(l))) { usppiEin = clean(l); continue; } // capture EIN, keep scanning for the address
      if (l.length >= 6 && /[A-Z]/i.test(l)) return clean(l);
    }
    return "";
  })();
  const exporter = parseAddressParts(exporterAddressLine);

  // Consignee — find the 4a label first, then read name + address from there
  // (can't use findIndex on the name because USPPI may share the same company name)
  const consignee4aIdx = lines.findIndex(l => cleanUpper(l).includes("4A. ULTIMATE CONSIGNEE"));
  const consigneeName = consignee4aIdx !== -1
    ? (() => {
        for (let j = consignee4aIdx + 1; j <= Math.min(consignee4aIdx + 8, lines.length - 1); j++) {
          const l = lines[j];
          if (/^(\d{1,2}[a-z]?|[a-z])\.\s/i.test(l)) continue;
          if (l.length < 2) continue;
          return clean(l);
        }
        return "";
      })()
    : valueAfterLabel("4a. ULTIMATE CONSIGNEE");

  // Address lines are immediately after the name within the 4a block
  const consigneeNameIdx = consignee4aIdx !== -1
    ? (() => {
        for (let j = consignee4aIdx + 1; j <= Math.min(consignee4aIdx + 8, lines.length - 1); j++) {
          if (cleanUpper(lines[j]) === cleanUpper(consigneeName)) return j;
        }
        return -1;
      })()
    : lines.findIndex(l => cleanUpper(l) === cleanUpper(consigneeName));

  // Read up to 5 lines after name, skipping AES field labels AND US domestic addresses
  // (US addresses bleed in from the right-column USPPI block due to two-column interleaving)
  const US_STATE_ZIP = /\b(?:AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY)\s+\d{5}/i;
  const isAesLabel = l =>
    /^(\d{1,2}[a-z]?|[a-z])\.\s/i.test(l) ||
    /USPPI|EIN.*IRS|IRS.*EIN|ULTIMATE CONSIGNEE TYPE/i.test(l) ||
    US_STATE_ZIP.test(l);   // skip USPPI US address lines bleeding in from right column
  // Collect only the FIRST valid address line — AES consignee addresses are typically
  // one line (e.g. "NO 330 KOFAR NASSARAWA, KANO"). A second line risks picking up
  // the notify party or USPPI fields that bleed in from the two-column layout.
  let consigneeLine1 = "";
  if (consigneeNameIdx !== -1) {
    for (let j = consigneeNameIdx + 1; j <= Math.min(consigneeNameIdx + 6, lines.length - 1); j++) {
      const l = lines[j];
      if (!l || isAesLabel(l)) continue;
      consigneeLine1 = l;
      break;
    }
  }
  let combined = consigneeLine1.trim();
  combined = combined
    .replace(/ULTIMATE CONSIGNEE TYPE:.*$/i, "")
    .replace(/\s+[A-Z]{2}\s*$/i, ", $&")
    .trim();
  const consigneeParts = combined.split(",").map(clean).filter(Boolean);
  let consigneeAddress = "";
  let consigneeCity = "";
  if (consigneeParts.length >= 2) {
    const lastPart = consigneeParts[consigneeParts.length - 1];
    if (/^[A-Z]{2}$/.test(lastPart)) {
      consigneeCity = consigneeParts[consigneeParts.length - 2];
      consigneeAddress = consigneeParts.slice(0, -2).join(", ");
    } else {
      consigneeCity = lastPart;
      consigneeAddress = consigneeParts.slice(0, -1).join(", ");
    }
  } else {
    consigneeAddress = combined;
  }

  // Vessel and ports — use pattern-specific scan to avoid POL/POD mix-up
  const vessel = valueAfterLabel("9. EXPORTING CARRIER");
  const pol = portNearLabel("10. PORT OF EXPORT", portAliasRegex("POL"));
  const pod = portNearLabel("11. PORT OF UNLADING", portAliasRegex("POD"));

  // Year/make/model from commodity line
  const commodity = lines.join(" ");
  const vehicleMatch = commodity.match(/\b\d{4}\s+[A-Z]{2,}[A-Z0-9 \-]+?(?=\s+EXPORT INFO CODE)/i);
  const vehicleYearMakeModel = cleanUpper((vehicleMatch?.[0] || "").replace("EXPORT INFO CODE", ""));

  const vehicleData = extractVehicleData(text);

  // Weight extraction — try formats in priority order
  const up = text.toUpperCase();
  let aesWeightKgs = "";

  // Pattern 0: ACE/AESDirect concatenated "1 NO14204T1C11AK7NU678515"
  // Unit(NO) + weight(digits) + VIN all jammed together — no spaces, no word boundary
  if (!aesWeightKgs) {
    const w0 = up.match(/\bNO(\d{3,5})[A-HJ-NPR-Z0-9]{17}/);
    if (w0) aesWeightKgs = w0[1];
  }
  // Pattern 1: ACE/AESDirect — "1 NO 1,420 {VIN}" — comma-tolerant
  if (!aesWeightKgs) {
    const w1 = up.match(/\b1\s+NO\s+([\d,]{3,7})\s+[A-HJ-NPR-Z0-9]{17}/);
    if (w1) aesWeightKgs = w1[1].replace(/,/g, "");
  }
  // Pattern 2: "1 NO 1,420" — VIN on next line — comma-tolerant
  if (!aesWeightKgs) {
    const w2 = up.match(/\b1\s+NO\s+([\d,]{3,7})\b/);
    if (w2) aesWeightKgs = w2[1].replace(/,/g, "");
  }
  // Pattern 3: Older paper AES — "1 NO 1234 VERIFY:"
  if (!aesWeightKgs) {
    const w3 = up.match(/\b1\s+NO\s+(\d{3,6})\s+VERIFY:/);
    if (w3) aesWeightKgs = w3[1];
  }
  // Pattern 4: Inline label + value — "SHIPPING WEIGHT (KG) 1,234"
  if (!aesWeightKgs) {
    const w4 = up.match(/SHIPPING\s+WEIGHT\s*\([^)]*\)\s*([\d,]+)/);
    if (w4) aesWeightKgs = w4[1].replace(/,/g, "");
  }
  // Pattern 4b: ACE/AESDirect "d. SHIPPING WEIGHT (KGS)" label → first numeric line after it
  // Uses valueAfterLabel (defined above) to skip interleaved column headers
  if (!aesWeightKgs) {
    const wLabel = valueAfterLabel("SHIPPING WEIGHT", 12);
    if (wLabel) {
      const wn = wLabel.replace(/,/g, "");
      if (/^\d{3,6}$/.test(wn)) aesWeightKgs = wn;
    }
  }
  // Pattern 5: "GROSS WEIGHT: 1,234 KGS"
  if (!aesWeightKgs) {
    const w5 = up.match(/GROSS\s+WEIGHT[:\s]+([\d,]+)\s*(?:KG|KGS)?/);
    if (w5) aesWeightKgs = w5[1].replace(/,/g, "");
  }
  // Pattern 6: Any number followed by KGS in commodity section
  if (!aesWeightKgs) {
    const idx20 = up.indexOf("20.");
    if (idx20 !== -1) {
      const commodityArea = up.slice(idx20, idx20 + 600);
      const w6 = commodityArea.match(/\b(\d{3,5})\s*KGS?\b/);
      if (w6) aesWeightKgs = w6[1];
    }
  }
  // Pattern 7: Standalone number on line immediately before VIN (ACE interleaved format)
  // e.g.  ...  "1,420"  ← weight line  "4T1C11AK7NU678515"  ← VIN line
  if (!aesWeightKgs && vehicleData.vin) {
    const vinLineIdx = lines.findIndex(l => cleanUpper(l).includes(vehicleData.vin));
    if (vinLineIdx > 0) {
      for (let j = vinLineIdx - 1; j >= Math.max(vinLineIdx - 5, 0); j--) {
        const wm = clean(lines[j]).match(/^([\d,]{3,7})$/);
        if (wm) { aesWeightKgs = wm[1].replace(/,/g, ""); break; }
      }
    }
  }
  // Pattern 8: fallback from extractVehicleData
  if (!aesWeightKgs) aesWeightKgs = vehicleData.weightKgs || "";

  return {
    bookingNumber: clean(bookingNumber),
    referenceNumber: clean(referenceNumber),

    exporterName: cleanUpper(exporterName),
    exporterAddress: exporter.address,
    exporterCity: exporter.city,
    exporterState: exporter.state,
    exporterZip: exporter.zip,
    exporterCountry: "UNITED STATES",
    usppiEin: findUsppiEin(text) || clean(usppiEin),

    consigneeName: cleanUpper(consigneeName),
    consigneeAddress: cleanUpper(consigneeAddress),
    consigneeCity: cleanUpper(consigneeCity),
    consigneeCountry: countryFromPod(pod),

    vessel: cleanUpper(vessel),
    portOfLoading: pol,
    portOfDischarge: pod,
    pol,
    pod,

    vehicleYearMakeModel,
    vin: vehicleData.vin,
    year: vehicleData.year,
    make: vehicleData.make,
    model: vehicleData.model,
    weightKgs: aesWeightKgs || vehicleData.weightKgs,
    value: vehicleData.value ||
      clean(text.match(/\/\s*[A-Z]{2}\s+(\d{3,8})\s*(?:Sensitive Information|Do not submit|$)/i)?.[1] || ""),
    aesItn: findITN(text),
    ...findVehicleTitle(text, vehicleData.vin),
  };
}

// AES field 9 ("EXPORTING CARRIER/CONVEYANCE NAME") is the vessel. It's an
// unambiguous label, so a deterministic scan beats the LLM here (which has
// been seen to return "" for ACL/Grimaldi filings, blanking the DR's vessel
// and therefore its schedule lookup / cutoff / sail / arrival dates).
function findAesVessel(text) {
  const lines = (text || "").split(/\r?\n/).map(l => l.trim());
  const i = lines.findIndex(l => /9\.\s*EXPORTING CARRIER\s*\/?\s*CONVEYANCE NAME/i.test(l));
  if (i === -1) return "";
  for (let j = i + 1; j < Math.min(i + 6, lines.length); j++) {
    const l = lines[j];
    if (!l) continue;
    if (/^\d{1,2}[a-z]?\.\s/i.test(l)) return "";           // hit next field label → no value
    if (/EQUIPMENT NUMBER|SEAL NUMBER/i.test(l)) continue;
    return l.replace(/\s+/g, " ").trim().toUpperCase();
  }
  return "";
}

// ── Full AES parsing — LLM implementation (Groq/Llama) ────────────────────────
// Prompt validated against real production AES filings; see
// backend/utils/llmExtract.js and backend/scripts/try-llm-extraction.js.
async function parseAESWithLLM(filePath) {
  let text = await parsePdfFile(filePath);
  // A picture-only PDF (AES page printed from the CBP site) has no text — read it with Claude first
  let ocr = false;
  if (text.replace(/\s/g, "").length < 40) {
    const { ocrPdfText } = require("./pdfOcr");
    text = await ocrPdfText(fs.readFileSync(filePath));
    ocr = true;
  }
  const r = await extractAESFields(text);

  const pol = normalizePort(r.portOfLoading || "");
  const pod = normalizePort(r.portOfDischarge || "");
  // ITN is a fixed, unambiguous pattern (X + 14+ digits) — deterministic regex is
  // strictly more reliable here than asking the LLM, same as the regex parser does.
  const aesItn = findITN(text);
  const usppiEin = findUsppiEin(text);

  return {
    bookingNumber: clean(r.bookingNumber || ""),
    referenceNumber: clean(r.referenceNumber || ""),

    exporterName: cleanUpper(r.exporterName || ""),
    exporterAddress: cleanUpper(r.exporterAddress || ""),
    exporterCity: cleanUpper(r.exporterCity || ""),
    exporterState: (r.exporterState || "").toUpperCase(),
    exporterZip: r.exporterZip || "",
    exporterCountry: "UNITED STATES",
    usppiEin,

    consigneeName: cleanUpper(r.consigneeName || ""),
    consigneeAddress: cleanUpper(r.consigneeAddress || ""),
    consigneeCity: cleanUpper(r.consigneeCity || ""),
    consigneeCountry: countryFromPod(pod),

    vessel: cleanUpper(r.vessel || "") || findAesVessel(text),
    portOfLoading: pol,
    portOfDischarge: pod,
    pol,
    pod,

    vehicleYearMakeModel: cleanUpper(`${r.year || ""} ${r.make || ""} ${r.model || ""}`),
    vin: (r.vin || "").toUpperCase(),
    year: clean(r.year || ""),
    make: cleanUpper(r.make || ""),
    model: cleanUpper(r.model || ""),
    weightKgs: (r.weightKgs || "").toString().replace(/,/g, ""),
    value: (r.value || "").toString().replace(/,/g, ""),
    aesItn,
    ...findVehicleTitle(text, (r.vin || "").toUpperCase()),
    ...(ocr ? { readFromImage: true } : {}),
  };
}

// ── Full AES parsing — public entry point used everywhere in the app ─────────
// Tries the LLM extraction first; falls back to the regex parser (parseAESRegex,
// above) if the LLM call fails for any reason (API error, rate limit, etc.) so a
// Groq outage can't take down AES parsing entirely.
async function parseAES(filePath) {
  try {
    return await parseAESWithLLM(filePath);
  } catch (e) {
    console.warn("[parseAES] LLM extraction failed, falling back to regex:", e.message);
    const r = await parseAESRegex(filePath);
    // Nothing readable at all (picture-only PDF and it couldn't be read) → say so
    if (!r.vin && !r.aesItn && !r.bookingNumber) r.unreadable = e.message;
    return r;
  }
}

// ── Extract towing cost from a dispatch/invoice PDF ──────────────────────
function extractTowingCost(text) {
  // Priority 1: labeled dollar amount (most reliable)
  const labeled = text.match(
    /(?:total\s*(?:due|amount|charge)?|amount\s*due|invoice\s*total|carrier\s*pay|driver\s*pay|quoted?\s*(?:price|rate|amount)|transport(?:ation)?\s*(?:total|amount|charge|fee|cost)|flat\s*rate|base\s*rate|service\s*(?:fee|charge|cost)|rate)[:\s]*\$?\s*([\d,]+(?:\.\d{1,2})?)/i
  );
  if (labeled) {
    const n = parseFloat(labeled[1].replace(/,/g, ""));
    if (n >= 50 && n <= 9999) return Math.round(n);
  }

  // Priority 2: find all $ amounts in towing range and pick the last one (usually the total)
  const amounts = [];
  const rx = /\$\s*([\d,]+(?:\.\d{1,2})?)/g;
  let m;
  while ((m = rx.exec(text)) !== null) {
    const n = parseFloat(m[1].replace(/,/g, ""));
    if (n >= 50 && n <= 9999) amounts.push(n);
  }
  if (amounts.length === 1) return Math.round(amounts[0]);
  if (amounts.length > 1)   return Math.round(amounts[amounts.length - 1]);

  return null;
}

// ── Full Dispatch parsing (extracts pickup + delivery addresses) ──
async function parseDispatch(filePath) {
  const text = await parsePdfFile(filePath);
  const lines = text.split(/\r?\n/).map(clean).filter(Boolean);

  const originIndex = lines.findIndex((l) => cleanUpper(l) === "ORIGIN");
  const destinationIndex = lines.findIndex((l) => cleanUpper(l) === "DESTINATION");

  let pickup = {};
  let delivery = {};

  const dispatchVin = findVin(text);
  const lbsMatch = text.match(/Max Weight\s*([\d,]+)\s*lbs/i) || text.match(/([\d,]+)\s*lbs/i);
  const dispatchWeightKgs = lbsMatch
    ? Math.round(parseInt(lbsMatch[1].replace(/,/g, ""), 10) * 0.453592).toString()
    : "";

  if (originIndex !== -1) {
    const block = lines.slice(originIndex + 1, originIndex + 15);
    const cityStateLine = block.find((l) => /,\s*[A-Z]{2}\s*-?/i.test(l)) || "";
    const auctionLine = block.find((l) => /COPART|IAAI/i.test(l)) || "";
    const cleanCityState = cityStateLine.replace(/\s*-\s*.*$/i, "");
    const city = clean(cleanCityState.split(",")[0]);
    const state = clean((cleanCityState.split(",")[1] || "").replace("-", ""));
    const auction = auctionLine.match(/COPART|IAAI/i)?.[0]?.toUpperCase() || "";
    const extraName = auctionLine.replace(/COPART|IAAI/i, "").trim();
    const addressLine =
      block.find((l) =>
        /\d+/.test(l) &&
        !/\(\d{3}\)/.test(l) &&
        !/,\s*[A-Z]{2}\s+\d{5}/i.test(l) &&
        !cleanUpper(l).includes("CONTACT")
      ) || "";
    const cityZipLine = block.find((l) => /,\s*[A-Z]{2}\s+\d{5}/i.test(l)) || "";
    const zip = cityZipLine.match(/\b\d{5}\b/)?.[0] || "";
    pickup = {
      pickupName: cleanUpper(`${auction} ${city} ${state} ${extraName}`),
      pickupAddress: cleanUpper(addressLine),
      pickupCity: cleanUpper(city),
      pickupState: cleanUpper(state),
      pickupZip: zip,
      pickupLocation: cleanUpper(`${auction} ${city} ${state} ${extraName}`),
    };
  }

  if (destinationIndex !== -1) {
    const block = lines.slice(destinationIndex + 1, destinationIndex + 15);
    const nameLines = [];
    if (block[0]) nameLines.push(block[0]);
    if (block[1] && !/\d/.test(block[1]) && !/CONTACT/i.test(block[1]) && !/,\s*[A-Z]{2}/i.test(block[1])) {
      nameLines.push(block[1]);
    }
    const addressLine =
      block.find((l) =>
        /\d+/.test(l) &&
        !/\(\d{3}\)/.test(l) &&
        !/,\s*[A-Z]{2}\s+\d{5}/i.test(l) &&
        !/^\d{5}$/.test(l) &&
        !cleanUpper(l).includes("CONTACT")
      ) || "";
    const cityStateZipLine = block.find((l) => /,\s*[A-Z]{2}(\s+\d{5})?$/i.test(l)) || "";
    const cityMatch = cityStateZipLine.match(/^(.*),\s*([A-Z]{2})(?:\s+(\d{5}))?$/i);
    let zip = cityMatch?.[3] || "";
    if (!zip) {
      const zipLine = block.find((l) => /^\d{5}$/.test(l) || /\b\d{5}\b/.test(l)) || "";
      zip = zipLine.match(/\b\d{5}\b/)?.[0] || "";
    }
    delivery = {
      deliveryName: cleanUpper(nameLines.join(" ")),
      deliveryAddress: cleanUpper(addressLine),
      deliveryCity: cleanUpper(cityMatch?.[1] || ""),
      deliveryState: cleanUpper(cityMatch?.[2] || ""),
      deliveryZip: zip,
      deliveryLocation: cleanUpper(nameLines.join(" ")),
    };
  }

  const vehicle = {
    vin: dispatchVin,
  };

  const condition = findCondition(text);

  const dispatchTowingCost = extractTowingCost(text);

  // Carrier company name — the line right after a standalone "Carrier" label
  // (Central Dispatch "Shipper Info / Carrier Info" block). Guard against the
  // "Carrier will receive $X…" payment-terms sentence.
  let dispatchCarrier = "";
  const carrierIdx = lines.findIndex(l => cleanUpper(l) === "CARRIER");
  if (carrierIdx !== -1 && lines[carrierIdx + 1] && !/^carrier will/i.test(lines[carrierIdx + 1])) {
    dispatchCarrier = clean(lines[carrierIdx + 1]);
  }

  // Requested pick-up / delivery dates → ISO yyyy-mm-dd
  const toIso = (m) => m ? `${m[3]}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}` : "";
  const dateAfter = (label) => {
    const i = lines.findIndex(l => cleanUpper(l) === label);
    if (i === -1) return "";
    for (let j = i + 1; j < Math.min(i + 4, lines.length); j++) {
      const m = lines[j].match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
      if (m) return toIso(m);
    }
    return "";
  };
  const dispatchPickupDate   = dateAfter("REQUESTED PICK UP");
  const dispatchDeliveryDate = dateAfter("REQUESTED DELIVERY");

  return {
    ...pickup,
    ...delivery,
    ...vehicle,
    dispatchVin,
    dispatchWeightKgs,
    dispatchTowingCost,
    dispatchCarrier,
    dispatchPickupDate,
    dispatchDeliveryDate,
    condition: condition || undefined,
  };
}

// ── US state reference data (single source of truth for name/abbrev/regex) ──
const US_STATE_NAME_TO_ABBREV = {
  'ALABAMA':'AL','ALASKA':'AK','ARIZONA':'AZ','ARKANSAS':'AR','CALIFORNIA':'CA',
  'COLORADO':'CO','CONNECTICUT':'CT','DELAWARE':'DE','FLORIDA':'FL','GEORGIA':'GA',
  'HAWAII':'HI','IDAHO':'ID','ILLINOIS':'IL','INDIANA':'IN','IOWA':'IA',
  'KANSAS':'KS','KENTUCKY':'KY','LOUISIANA':'LA','MAINE':'ME','MARYLAND':'MD',
  'MASSACHUSETTS':'MA','MICHIGAN':'MI','MINNESOTA':'MN','MISSISSIPPI':'MS','MISSOURI':'MO',
  'MONTANA':'MT','NEBRASKA':'NE','NEVADA':'NV','NEW HAMPSHIRE':'NH','NEW JERSEY':'NJ',
  'NEW MEXICO':'NM','NEW YORK':'NY','NORTH CAROLINA':'NC','NORTH DAKOTA':'ND','OHIO':'OH',
  'OKLAHOMA':'OK','OREGON':'OR','PENNSYLVANIA':'PA','RHODE ISLAND':'RI','SOUTH CAROLINA':'SC',
  'SOUTH DAKOTA':'SD','TENNESSEE':'TN','TEXAS':'TX','UTAH':'UT','VERMONT':'VT',
  'VIRGINIA':'VA','WASHINGTON':'WA','WEST VIRGINIA':'WV','WISCONSIN':'WI','WYOMING':'WY',
};
const US_STATES = new Set(Object.values(US_STATE_NAME_TO_ABBREV));
const STATE_CODES_RX = [...US_STATES].join('|');

function stateNameToAbbrev(name) {
  return US_STATE_NAME_TO_ABBREV[(name || "").toUpperCase().trim()] || "";
}

// "New Philadelphia Ohio 44663" → city, state, zip. The state is found from the end of the
// line (longest name first, so "West Virginia" isn't read as "Virginia"), because cities
// are often two words. Returns the same shape as a regex match: [line, city, state, zip].
function splitCityStateZip(line) {
  const m = String(line || "").match(/^(.+?)[,\s]+(\d{5})(?:-\d{4})?\s*$/);
  if (!m) return null;
  const head = m[1].replace(/[.,\s]+$/, "");
  const names = Object.keys(US_STATE_NAME_TO_ABBREV).sort((a, b) => b.length - a.length);
  const state = names.find((n) => head.toUpperCase().endsWith(` ${n}`) || head.toUpperCase().endsWith(`,${n}`))
    || (head.match(/[,\s]([A-Z]{2})$/i) || [])[1];
  if (!state) return null;
  const city = head.slice(0, head.length - state.length).replace(/[,\s]+$/, "");
  return city ? [line, city, head.slice(-state.length), m[2]] : null;
}

// ── IAA Buyer Receipt parser ───────────────────────────────────────────────
// IAA PDFs lay out as:
//   Left block:  Pick-Up Location block (branch name, street, city/state/zip, phone)
//   Right table: Receipt #, Buyer Name, Dealer, etc.
//   Vehicle row: StockNo | Sale Item # | Year | Make | Model | Color | Mileage | VIN
//   Invoice To:  customer name (may be split across rows) + "Buyer Name" field (reliable)
//   Bottom note: "Sold At (USPPI): 465 - Fort Worth North 3748 McPherson Dr., Justin, TX , 76247."
function parseIAAReceipt(text, lines, vin, vehicle) {
  // ── Buyer # (member number) ─────────────────────────────────────────────
  // Usually "Buyer # 690717", but pdf-parse sometimes flattens the table so
  // the number comes BEFORE the label instead: "690717Buyer #".
  let buyerNumber = "";
  const buyerNumMatch = text.match(/Buyer\s*#\s*(\d{4,9})|(\d{4,9})\s*Buyer\s*#/i);
  if (buyerNumMatch) buyerNumber = buyerNumMatch[1] || buyerNumMatch[2];

  // ── Customer Name ──────────────────────────────────────────────────────
  // Primary: explicit "Buyer Name XXXX" cell in the right-side table
  let customerName = "";
  const buyerNameLine = lines.find(l => /^Buyer\s+Name\s+\S/i.test(l));
  if (buyerNameLine) {
    customerName = clean(buyerNameLine.replace(/^Buyer\s+Name\s*/i, ""));
  }
  // Fallback: regex across full text (handles line-break between label and value)
  if (!customerName) {
    const m = text.match(/Buyer\s+Name\s+([A-Z][A-Z0-9 &.,\-']{2,80}?)(?:\r?\n|Dealer|Resale|Receipt\s+Ack)/i);
    if (m) customerName = clean(m[1]);
  }
  // Last resort: first substantive line after "Invoice To:" header (which pdf-parse
  // merges with column headers: "Invoice To: Description Charges Payments Balance")
  if (!customerName) {
    const invIdx = lines.findIndex(l => /Invoice\s+To:/i.test(l));
    if (invIdx >= 0) {
      for (let i = invIdx + 1; i < Math.min(invIdx + 6, lines.length); i++) {
        const l = lines[i];
        if (/Description|Charges|Payments|Balance|Bid Amount|\$\d/i.test(l)) continue;
        if (l.length < 3) continue;
        customerName = clean(l);
        break;
      }
    }
  }

  // ── Pickup Location ────────────────────────────────────────────────────
  // Strategy A: "Sold At (USPPI):" line — most reliable, full address on one line.
  // Format: "465 - Fort Worth North 3748 McPherson Dr., Justin, TX , 76247. (940) 648-5541"
  let pickupBranchName = "";
  let pickupAddress = "";
  let pickupCity = "";
  let pickupState = "";
  let pickupZip = "";

  const usppiLine = lines.find(l => /Sold\s+At\s+\(USPPI\)/i.test(l));
  if (usppiLine) {
    const content = usppiLine.replace(/^Sold\s+At\s+\(USPPI\)\s*:\s*/i, "").trim();
    // Strip leading branch number+name: "465 - Fort Worth North " up to the street number
    // Then match: street address, city, state-abbrev, zip
    const m = content.match(/(?:\d+\s*-\s*[^,\d]+?)\s*(\d{1,5}\s+[^,]+?),\s*([^,]+?),\s*([A-Z]{2})\s*,?\s*(\d{5})/i);
    if (m) {
      pickupAddress = cleanUpper(m[1].replace(/\.$/, "").trim());
      pickupCity    = cleanUpper(m[2].trim());
      pickupState   = m[3].toUpperCase();
      pickupZip     = m[4];
      // Extract branch name (between the number prefix and the street)
      const branchM = content.match(/^\d+\s*-\s*(.+?)\s+\d{1,5}\s+/);
      if (branchM) pickupBranchName = cleanUpper(branchM[1].trim());
    }
  }

  // Strategy B: "Pick-Up Location:" block scan
  // pdf-parse merges the column headers, so the Pick-Up Location row appears as:
  //   "Pick-Up Location: Sale Date 5/19/2026"   ← col merge
  //   "Fort Worth North"                          ← branch name
  //   "3748 McPherson Dr"                         ← street
  //   "Justin Texas 76247"                        ← city + FULL STATE NAME + zip
  //   "(940) 648-5541"                            ← phone (skip)
  if (!pickupCity) {
    const pickupLocIdx = lines.findIndex(l => /Pick[-\s]*Up\s+Location/i.test(l));
    if (pickupLocIdx >= 0) {
      const block = [];
      for (let i = pickupLocIdx + 1; i < Math.min(pickupLocIdx + 10, lines.length); i++) {
        const l = lines[i];
        if (/\(\d{3}\)/.test(l)) continue;              // phone number
        if (/Sale\s+Date|\d{1,2}\/\d{1,2}\/\d{4}/i.test(l)) continue; // date fields
        if (/StockNo|Sale\s+Item|Year\s+Make/i.test(l)) break;        // hit vehicle table
        block.push(l);
        if (block.length >= 4) break;
      }
      // block[0] = branch name, block[1] = street address, block[2] = "City StateName Zip"
      if (block.length >= 1) pickupBranchName = pickupBranchName || cleanUpper(block[0]);
      if (block.length >= 2) pickupAddress    = pickupAddress    || cleanUpper(block[1]);
      if (block.length >= 3 && !pickupCity) {
        // "Justin Texas 76247" — state may be full name or abbreviation
        const cszLine = block[2];
        const m = splitCityStateZip(cszLine);
        if (m) {
          pickupCity  = cleanUpper(m[1].trim());
          const rawState = m[2].trim();
          pickupState = stateNameToAbbrev(rawState) || cleanUpper(rawState);
          pickupZip   = m[3];
        }
      }
    }
  }

  // Build pickup name: "IAAI [BranchName] [City] [State]" or just "IAAI [City] [State]"
  let pickupName = "";
  if (pickupBranchName) {
    pickupName = `IAAI ${pickupBranchName}`;
  } else if (pickupCity) {
    pickupName = `IAAI ${pickupCity} ${pickupState}`.trim();
  }
  const pickupLocation = pickupName || pickupAddress || "";

  // ── Vehicle Year / Make / Model ───────────────────────────────────────
  // IAA vehicle row format: "[StockNo] [SaleItem] [Year] [Make] [Model] [Color] [Mileage] [VIN]"
  // e.g.: "000-44674966 D-0034 2016 BMW X3 Black 227,055 5UXWZ7C55G0R32171 HYM1024"
  //
  // pdf-parse concatenates all columns with no separators, producing a dense row like:
  //   "000-44617495B-00802014MERCEDESC 300Gray147,626WDDGF8AB6EA927815"
  // extractVehicleData() false-matches receipt numbers/dates before it reaches the vehicle row.
  // Instead we search for the line containing the VIN and parse it directly.
  const COLORS = 'White|Black|Silver|Grey|Gray|Blue|Red|Green|Gold|Brown|Beige|Yellow|Orange|Purple|Pink|Maroon|Tan|Cream|Burgundy|Charcoal|Copper|Bronze|Dk|Dark|Lt|Light';

  // Known makes list for splitting dense-packed "MERCEDESC 300" → make="MERCEDES", model="C 300"
  const KNOWN_MAKES = [
    'MERCEDES-BENZ','MERCEDES','LAND ROVER','ALFA ROMEO','ROLLS-ROYCE',
    'CHEVROLET','VOLKSWAGEN','MITSUBISHI','CHRYSLER','INFINITI',
    'TOYOTA','NISSAN','HONDA','HYUNDAI','SUBARU','GENESIS','LINCOLN',
    'FORD','JEEP','DODGE','BUICK','CADILLAC','ACURA','LEXUS','MAZDA',
    'VOLVO','PORSCHE','JAGUAR','MASERATI','FERRARI','BENTLEY','LAMBORGHINI',
    'TESLA','AUDI','MINI','FIAT','KIA','BMW','GMC','RAM',
  ];

  function splitMakeModel(combined) {
    const upper = combined.toUpperCase();
    for (const mk of KNOWN_MAKES) {
      if (upper.startsWith(mk)) {
        return { make: mk, model: combined.slice(mk.length).trim() };
      }
    }
    const sp = combined.indexOf(" ");
    return sp > 0 ? { make: combined.slice(0, sp).toUpperCase(), model: combined.slice(sp + 1).trim() }
                  : { make: combined.toUpperCase(), model: "" };
  }

  let year = "";
  let make = "";
  let model = "";
  let color = "";

  if (vin) {
    // Strategy A: find the line containing the VIN and parse the dense IAA row
    // "000-44617495B-00802014MERCEDESC 300Gray147,626WDDGF8AB6EA927815"
    // After sale-item suffix ([A-Z]-\d{4}) comes year (4 digits), then make+model+color+mileage
    const vinLine = lines.find(l => l.includes(vin));
    if (vinLine) {
      const m = vinLine.match(/[A-Z]-\d{4}((?:19|20)\d{2})(.+?)([\d,]+)\s*[A-HJ-NPR-Z0-9]{17}/);
      if (m) {
        year = m[1];
        // m[2] = "MERCEDESC 300Gray"  (make + model + color, no space between some parts)
        const makeModelColor = m[2].trim();
        // Strip color from end
        const colorRx = new RegExp(`^(.+?)\\s*(${COLORS})\\s*$`, 'i');
        const cm = makeModelColor.match(colorRx);
        const makeModel = cm ? cm[1].trim() : makeModelColor;
        color = cm ? cm[2] : "";
        const split = splitMakeModel(makeModel);
        make  = split.make;
        model = split.model;
      }
    }

    // Strategy B: look backwards from VIN — handles rows with proper spacing
    if (!year) {
      const vinIdx = text.indexOf(vin);
      if (vinIdx > 0) {
        const beforeVin = text.slice(Math.max(0, vinIdx - 300), vinIdx);
        const withColor = beforeVin.match(
          new RegExp(
            `\\b(\\d{4})\\s+([A-Z]{2,})\\s+([A-Z0-9][A-Z0-9 \\-]*?)\\s+(?:${COLORS})\\s+[\\d,]+\\s*$`,
            'i'
          )
        );
        if (withColor) {
          year  = clean(withColor[1]);
          make  = cleanUpper(withColor[2]);
          model = cleanUpper(withColor[3].trim());
        } else {
          const noColor = beforeVin.match(/\b(\d{4})\s+([A-Z]{2,})\s+([A-Z0-9][A-Z0-9 \-]*?)\s+[\d,]+\s*$/i);
          if (noColor) {
            year  = clean(noColor[1]);
            make  = cleanUpper(noColor[2]);
            model = cleanUpper(noColor[3].trim());
          }
        }
      }
    }

    // Strategy C: fully concatenated dense row, no whitespace or dashes at all —
    // e.g. "000-453119862016NISSANSENTRAGray68,6983N1AB7AP3GL642862"
    // Neither A nor B can anchor on anything here, so peel the row apart from
    // both known ends: strip the "000-########" stock prefix we already parsed
    // off the front, then the trailing mileage and color off the back, leaving
    // just YEARMAKEMODEL glued together.
    if (!year) {
      const vinLine2 = lines.find(l => l.includes(vin));
      const stockMatch = text.match(/\b000-(\d{8})/);
      if (vinLine2 && stockMatch) {
        const beforeVin2 = vinLine2.slice(0, vinLine2.indexOf(vin));
        const stockPrefix = `000-${stockMatch[1]}`;
        const afterStock = beforeVin2.includes(stockPrefix)
          ? beforeVin2.slice(beforeVin2.indexOf(stockPrefix) + stockPrefix.length)
          : beforeVin2;
        const mileageM = afterStock.match(/([\d,]+)\s*$/);
        const afterMileage = mileageM ? afterStock.slice(0, afterStock.length - mileageM[1].length) : afterStock;
        const colorM = afterMileage.match(new RegExp(`(${COLORS})\\s*$`, 'i'));
        const beforeColor = colorM ? afterMileage.slice(0, afterMileage.length - colorM[1].length) : afterMileage;
        const ymM = beforeColor.match(/^\s*((?:19|20)\d{2})(.+)$/);
        if (ymM) {
          year = ymM[1];
          const split2 = splitMakeModel(ymM[2].trim());
          make  = split2.make;
          model = split2.model;
          if (colorM) color = colorM[1];
        }
      }
    }
  }

  // Final fallback: use extractVehicleData result (better than nothing)
  if (!year)  year  = vehicle.year  || "";
  if (!make)  make  = vehicle.make  || "";
  if (!model) model = vehicle.model || "";

  // Strip any residual Color / Mileage, fuel type keywords, and trim levels from model string
  const cleanModel = model
    .replace(new RegExp(`\\s+(?:${COLORS})\\b.*`, 'i'), "")
    .replace(/\b(HYBRID|PLUG.?IN|PHEV|HEV|ELECTRIC|BEV|EV|DIESEL|TDI|HDI)\b/gi, "")
    .replace(/\b(EXL|EX-L|EX|LX|SE|LE|XLE|XSE|XLT|SXT|GT|SV|SR|TRD|LIMITED|SPORT|PREMIUM|PLUS|ULTRA|AWD|FWD|4WD|4X4|2WD)\b/gi, "")
    .replace(/\s{2,}/g, " ").trim();

  // ── Phone / email ──────────────────────────────────────────────────────
  const { phone, email } = extractPhoneEmail(text);

  // ── Lot number — IAA StockNo "000-XXXXXXXX" → strip prefix, keep 8 digits ──
  // "000-44707958" may be concatenated with year: "000-447079582012..." — no trailing \b
  const iaaStockMatch = text.match(/\b000-(\d{8})/);
  const lotNumber = iaaStockMatch ? iaaStockMatch[1] : "";

  return {
    customerName,
    customerPhone: phone,
    customerEmail: email,
    vin,
    year,
    make,
    model: cleanModel,
    fuelType: vehicle.fuelType || "",
    color,
    lotNumber,
    buyerNumber,
    pickupLocation,
    pickupName,
    pickupAddress,
    pickupCity,
    pickupState,
    pickupZip,
  };
}

// ── AutoBidMaster invoice (Copart cars bought through them) ────────────────
// The only addresses printed are their bank's, their office's and the buyer's: the car
// is at the "PhyYard: 385 MI - Wayland" yard, whose street and ZIP come from the address book.
async function parseAbmInvoice(text, vin, vehicle) {
  const get = (rx) => clean((text.match(rx) || [])[1]);
  const yard = text.match(/PhyYard:\s*\d+\s+([A-Z]{2})\s*-\s*([^\n]+)/i)
    || text.match(/SalYard:\s*\d+\s+([A-Z]{2})\s*-\s*([^\n]+)/i);
  const pickupState = cleanUpper(yard?.[1]);
  const pickupCity = cleanUpper(yard?.[2]);
  const onFile = pickupCity ? await yardAddress(pickupCity, pickupState) : null;
  const car = text.match(/Vehicle:\s*(\d{4})\s+(\S+)\s+([^\n]+)/i);
  const pickupName = pickupCity ? `COPART ${pickupCity} ${pickupState}` : "COPART";
  return {
    customerName: get(/Member:[ \t]*([^\n]+)/),
    customerPhone: "",
    customerEmail: "",
    vin,
    year: car?.[1] || vehicle.year,
    make: cleanUpper(car?.[2]) || vehicle.make,
    model: cleanUpper(car?.[3]) || vehicle.model,
    color: get(/Color:[ \t]*([^\n]+)/i),
    fuelType: vehicle.fuelType || "",
    lotNumber: get(/Lot\s*#\s*(\d{5,12})/i),
    buyerNumber: "",
    pickupLocation: pickupName,
    pickupName,
    pickupAddress: cleanUpper(onFile?.address),
    pickupCity,
    pickupState,
    pickupZip: clean(onFile?.postalCode),
  };
}

// The Copart yard saved in the address book for that city; null if there's none
async function yardAddress(city, state) {
  const exact = (s) => new RegExp(`^${s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i");
  try {
    return await require("../models/AddressBook")
      .findOne({ type: "auction", companyName: /copart/i, city: exact(city), state: exact(state) })
      .select("address postalCode").lean();
  } catch { return null; }
}

// ── Buyer Receipt parser (Copart / IAAI) ──────────────────────────────────
// Copart PDFs have 3 columns: [MEMBER/Customer] [PHYSICAL ADDRESS OF LOT] [SELLER]
// pdf-parse merges them left-to-right, producing lines like:
//   "MEMBER: 579911 PHYSICAL ADDRESS OF"
//   "LOT: SELLER:"
//   "SAAD AS AND TECH LTD"           ← customer name (LEFT col starts)
//   "NO. 03, AHMADU BELLO WAY,"      ← customer foreign address
//   "KADUNA"
//   "KADUNA, NG"
//   "4007 ADMIRAL PEARY HWY"         ← pickup address (MIDDLE col)
//   "EBENSBURG PA 15931"             ← pickup city/state/zip
//   "NATIONWIDE INSURANCE"           ← seller (RIGHT col, ignore)
// ── DOR L'DOR Order Request Form parser ───────────────────────────────────────
// Handles the internal "ORDER DETAILS" PDF format with labelled fields:
// MODE OF SHIPPING, VEHICLE INFO, VIN, LOCATION, BUYER LOT, DESTINATION,
// PREFERRED SHIPPING LINE, IMPORTER/CUSTOMER, CONSIGNEE DETAILS, TOWING QUOTE
function parseOrderRequestForm(text) {
  const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);

  const field = (label) => {
    // Match "LABEL    value" on same line, or value on next non-empty line
    const re = new RegExp(label + "[:\\s]+(.+)", "i");
    for (const l of lines) {
      const m = l.match(re);
      if (m) return m[1].trim();
    }
    // Try next-line style
    const idx = lines.findIndex(l => new RegExp("^" + label + "\\s*$", "i").test(l));
    if (idx >= 0 && lines[idx + 1]) return lines[idx + 1].trim();
    return "";
  };

  // Vehicle: "2016 HYUNDAI SONATA SE"
  const vehicleRaw = field("VEHICLE INFO");
  let year = "", make = "", model = "";
  if (vehicleRaw) {
    const vm = vehicleRaw.match(/^(\d{4})\s+(\S+)\s+(.+)$/);
    if (vm) { year = vm[1]; make = vm[2]; model = vm[3]; }
  }

  // VIN
  const vin = findVin(text) || field("VIN");

  // Location → pickup address  e.g. "6089 HIGHWAY 20 LOGANVILLE GA 30052"
  const locationRaw = field("LOCATION");
  let pickupAddress = "", pickupCity = "", pickupState = "", pickupZip = "";
  if (locationRaw) {
    // Try "CITY STATE ZIP" at end
    const addrM = locationRaw.match(/^(.+?)\s+([A-Z]{2})\s*(\d{5}(?:-\d{4})?)$/i);
    if (addrM) {
      // Walk backwards to find city — last all-alpha word group before state
      const withoutStatZip = addrM[1].trim();
      const cityM = withoutStatZip.match(/^(.+)\s+([A-Z][a-zA-Z\s]+)$/);
      pickupAddress   = withoutStatZip;
      pickupState     = addrM[2].toUpperCase();
      pickupZip       = addrM[3];
      // Extract city as last word(s) before state
      const parts = withoutStatZip.split(/\s+/);
      // Find where numeric street address ends — city is usually last 1-2 caps words
      const numEnd = parts.findIndex((p, i) => i > 0 && /^[A-Z][a-z]/.test(p));
      pickupCity = parts.slice(numEnd >= 0 ? numEnd : -1).join(" ").toUpperCase();
    } else {
      pickupAddress = locationRaw;
    }
  }

  // Lot number
  const lotNumber = field("BUYER LOT") || field("LOT");

  // Destination → POD
  const pod = (field("DESTINATION") || "").toUpperCase();

  // Preferred shipping line
  const shippingLine = (field("PREFERRED SHIPPING LINE") || "").toUpperCase();

  // Mode of shipping → requestType
  const modeRaw = field("MODE OF SHIPPING");
  const requestType = /container/i.test(modeRaw) ? "Container" : /roro/i.test(modeRaw) ? "RORO" : "";

  // Importer / Customer block
  // Lines after "IMPORTER / CUSTOMER" until "CONSIGNEE DETAILS"
  let customerName = "", customerPhone = "", customerEmail = "", customerCountry = "";
  const importerIdx = lines.findIndex(l => /IMPORTER\s*[\/|]\s*CUSTOMER/i.test(l));
  const consigneeIdx = lines.findIndex(l => /CONSIGNEE\s+DETAILS/i.test(l));
  if (importerIdx >= 0) {
    const block = lines.slice(importerIdx + 1, consigneeIdx > importerIdx ? consigneeIdx : importerIdx + 10);
    for (const l of block) {
      const nm = l.match(/^Name:\s*(.+)/i);        if (nm) customerName    = nm[1].trim();
      const ph = l.match(/^Contact:\s*(.+)/i);     if (ph) customerPhone   = ph[1].trim();
      const em = l.match(/^Email:\s*(.+)/i);       if (em) customerEmail   = em[1].trim();
      const co = l.match(/^Country:\s*(.+)/i);     if (co) customerCountry = co[1].trim().toUpperCase();
    }
  }

  // Consignee block
  let consigneeName = "", consigneeAddress = "", consigneeCity = "";
  const notifyIdx = lines.findIndex(l => /NOTIFY\s+PARTY/i.test(l));
  if (consigneeIdx >= 0) {
    const block = lines.slice(consigneeIdx + 1, notifyIdx > consigneeIdx ? notifyIdx : consigneeIdx + 10);
    for (const l of block) {
      const nm = l.match(/^Name:\s*(.+)/i);        if (nm) consigneeName    = nm[1].trim();
      const ad = l.match(/^Residential:\s*(.+)/i); if (ad) consigneeAddress = ad[1].trim();
      const ci = l.match(/^Postal:\s*(.+)/i);      if (ci) consigneeCity    = ci[1].trim();
    }
  }

  // Towing quote
  const towingRaw = field("TOWING QUOTE");
  const towingM   = towingRaw.match(/[\d,]+(?:\.\d+)?/);
  const towingQuote = towingM ? towingM[0].replace(/,/g, "") : "";

  return {
    requestType,
    year, make, model, vin,
    lotNumber,
    pickupLocation: locationRaw,
    pickupAddress, pickupCity, pickupState, pickupZip,
    pod,
    shippingLine,
    customerName,
    customerPhone,
    customerEmail,
    consigneeName,
    consigneeAddress,
    consigneeCity,
    consigneeCountry: customerCountry || "GHANA",
    towingQuote,   // caller can use this to pre-fill towing charge
    _source: "order-request-form",
  };
}

async function parseBuyerReceipt(filePath) {
  const text = await parsePdfFile(filePath);
  const lines = text.split(/\r?\n/).map(clean).filter(Boolean);

  // ── Route to Order Request Form parser if this is a DOR L'DOR internal form ──
  if (/ORDER\s+DETAILS/i.test(text) && /MODE\s+OF\s+SHIPPING/i.test(text) && /IMPORTER/i.test(text)) {
    return parseOrderRequestForm(text);
  }

  const vin = findVin(text);
  const vehicle = extractVehicleData(text);

  if (/AutoBidMaster/i.test(text) && /(Phy|Sal)Yard:/i.test(text)) return parseAbmInvoice(text, vin, vehicle);

  // ── Route to IAA parser if this is an IAA / Insurance Auto Auctions receipt ──
  // Use multiple signals because some PDFs render the header logo as an image
  // so "Insurance Auto Auctions Corp" may not appear as extractable text.
  const isIAA =
    /insurance\s+auto\s+auction/i.test(text) ||  // header text (when extractable)
    /\biaa\s*doc\b/i.test(text)               ||  // "IAA Doc: RP018.00" footer
    /<IAAI\b/i.test(text)                     ||  // barcode: "<IAAI FFR …>"
    /\bSold\s+At\s+Branch\b/i.test(text)      ||  // "Sold At Branch 465 - …" (IAA-only field)
    /\bSold\s+At\s+\(USPPI\)/i.test(text);        // "Sold At (USPPI):" note
  if (isIAA) return parseIAAReceipt(text, lines, vin, vehicle);

  // ── Customer Name ──────────────────────────────────────────────────────
  // Find "MEMBER: XXXXXX ..." header line, then "LOT: ... SELLER:" sub-header
  // The customer name is the first substantive non-header line after those headers.
  let customerName = "";
  let customerNameLineIdx = -1;

  // Extract buyer/member number — Copart: "MEMBER: 964631", IAA: "Buyer # 690717"
  let buyerNumber = "";
  const memberNumLine = lines.find(l => /MEMBER:\s*\d+/i.test(l));
  if (memberNumLine) {
    const mn = memberNumLine.match(/MEMBER:\s*(\d+)/i);
    if (mn) buyerNumber = mn[1];
  }
  if (!buyerNumber) {
    const buyerNumLine = lines.find(l => /Buyer\s*#\s*\d+/i.test(l));
    if (buyerNumLine) {
      const bn = buyerNumLine.match(/Buyer\s*#\s*(\d+)/i);
      if (bn) buyerNumber = bn[1];
    }
  }

  const memberHeaderIdx = lines.findIndex(l => /MEMBER:\s*\d+/i.test(l));
  // Sub-header: "LOT: SELLER:", "ADDRESS OF LOT:", "ADDRESS OF LOT: SELLER:" etc.
  // Also catches when the PDF splits "PHYSICAL" and "ADDRESS OF LOT:" onto separate lines
  const lotSellerIdx = lines.findIndex(
    (l, i) => i > (memberHeaderIdx >= 0 ? memberHeaderIdx : 0) &&
              (/LOT.*SELLER/i.test(l) || /^LOT:/i.test(l) || /ADDRESS\s+OF\s+LOT/i.test(l))
  );
  const searchFrom = lotSellerIdx >= 0 ? lotSellerIdx + 1
                   : memberHeaderIdx >= 0 ? memberHeaderIdx + 1
                   : 0;

  // Skip lines that are headers/junk, digits-only, or look like auction/insurance names
  // NOTE: \bPHYSICAL\b catches "PHYSICAL" alone (when PDF splits it from "ADDRESS OF LOT:")
  const skipNamePat = /\bPHYSICAL\b|ADDRESS\s+OF\s+LOT|LOT[:#]?|SELLER:|COPART|IAAI|INSURANCE|NATIONWIDE|STATE FARM|GEICO|PROGRESSIVE|ALLSTATE|Sales Receipt|Bill of Sale|^\d+$/i;

  for (let i = searchFrom; i < Math.min(searchFrom + 12, lines.length); i++) {
    const l = lines[i];
    if (skipNamePat.test(l)) continue;
    if (l.length < 3) continue;
    // Skip lines that look like a US street address (starts with number + word)
    if (/^\d+\s+[A-Z]/i.test(l) && l.length < 60) continue;
    customerName = clean(l);
    customerNameLineIdx = i;
    break;
  }

  // Fallback: "123456 – SOME NAME" member pattern
  if (!customerName) {
    const memberLine = lines.find(l => /^\d{6,}\s+[-–]\s+/i.test(l));
    if (memberLine) customerName = clean(memberLine.replace(/^\d+\s*[-–]\s*/, ""));
  }

  // ── Pickup (Physical Address of Lot) ──────────────────────────────────
  // Strategy: scan forward from customer name, past the foreign address block,
  // and find the first US-style street address (starts with digits + street name).
  let pickupName = "";
  let pickupAddress = "";
  let pickupCity = "";
  let pickupState = "";
  let pickupZip = "";

  const scanFrom = customerNameLineIdx >= 0 ? customerNameLineIdx + 1 : searchFrom + 1;

  const junkLinePat = /INSURANCE|SOLD THROUGH|COPART|IAAI/i;
  // Street suffix words that Copart PDFs sometimes wrap onto the next line
  const streetSuffixPat = /^(ROAD|RD|DRIVE|DR|AVENUE|AVE|BOULEVARD|BLVD|STREET|ST|LANE|LN|WAY|HIGHWAY|HWY|COURT|CT|CIRCLE|CIR|PLACE|PL|TRAIL|TERRACE|TER|PIKE|PKWY|PARKWAY)\s*$/i;

  // US street suffix — required to distinguish US addresses from foreign ones.
  // Foreign customer addresses (e.g. "100 KWAKWACI KANOKANO") have no standard suffix.
  const US_STREET_SUFFIX_RX = /\b(STREET|ST|AVENUE|AVE|BOULEVARD|BLVD|ROAD|RD|DRIVE|DR|LANE|LN|WAY|HIGHWAY|HWY|COURT|CT|PLACE|PL|CIRCLE|CIR|TRAIL|TERRACE|TER|PKWY|PARKWAY|PIKE|INTERSTATE|ROUTE|RTE|NE|NW|SE|SW)\b/i;

  // Copart PDFs sometimes jam city+state+zip with no spaces: "WINDSORNJ08561"
  // Build a regex that can peel apart: ([city letters])([2-letter state])(\d{5})
  // (US_STATES / STATE_CODES_RX come from the module-level state reference data above)
  const concatCSZRx = new RegExp(`^([A-Z]{2,28})(${STATE_CODES_RX})(\\d{5})$`, 'i');
  function parseConcatCSZ(line) {
    const m = clean(line).toUpperCase().match(concatCSZRx);
    if (m && US_STATES.has(m[2].toUpperCase())) return { city: m[1], state: m[2].toUpperCase(), zip: m[3] };
    return null;
  }
  // Try spaced, fully-concatenated, and glued (state+zip jammed onto city end) formats
  function tryParseCSZ(line) {
    // Strip leading commas/spaces that appear in some column-extracted PDFs (e.g. ", FORT PIERCEFL34946")
    const stripped = clean(line).replace(/^[,\s]+/, "").trim();

    // 1. Standard spaced: "FORT PIERCE, FL 34946" or "FORT PIERCE FL 34946"
    const csz = stripped.match(/^(.*?),?\s+([A-Z]{2})\s+(\d{5})\s*$/i);
    if (csz && US_STATES.has(csz[2].toUpperCase())) {
      return { city: cleanUpper(csz[1].trim()), state: csz[2].toUpperCase(), zip: csz[3] };
    }

    // 2. Fully concatenated: "WINDSORNJ08561"
    const concat = parseConcatCSZ(stripped);
    if (concat) return concat;

    // 3. State+zip glued to city: "FORT PIERCEFL34946"
    //    (city may contain spaces but state and zip have no separating whitespace)
    const gluedRx = new RegExp(`^(.{3,}?)(${STATE_CODES_RX})(\\d{5})\\s*$`, 'i');
    const glued = stripped.match(gluedRx);
    if (glued && US_STATES.has(glued[2].toUpperCase())) {
      const city = cleanUpper(glued[1].trim());
      if (city.length >= 2) return { city, state: glued[2].toUpperCase(), zip: glued[3] };
    }

    return null;
  }

  // A street wrapped before its suffix ("8418 SOUTHWESTERN" / "BLVD.") is made one line
  // again. The emptied line stays so the line numbers above don't move.
  // A sublot's address is flagged with asterisks ("** 3398 SOUTH BLACK"), and its ZIP can
  // wrap onto the next line after a glued city+state ("WILLIAMSTOWNNJ" / "08094").
  for (let i = 0; i < lines.length; i++) {
    lines[i] = lines[i].replace(/^\*+\s*/, "");
    if (i + 1 < lines.length && /^\d{5}$/.test(lines[i + 1].trim()) &&
        new RegExp(`^[,\\s]*[A-Z]{3,}(${STATE_CODES_RX})$`, "i").test(lines[i].trim()) && parseConcatCSZ(lines[i].trim().replace(/^[,\s]+/, "") + lines[i + 1].trim())) {
      lines[i] = lines[i].trim() + lines[i + 1].trim();
      lines[i + 1] = "";
    }
  }
  for (let i = 0; i + 1 < lines.length; i++) {
    // The suffix may come with one more word of the street name ("HORSE PIKE")
    const next = lines[i + 1].replace(/\.$/, "").trim();
    const suffix = next.replace(/^[A-Z]+\s+(?=\S+$)/i, "");
    if (/^\d{1,5}[A-Z]?\s+[A-Z]/i.test(lines[i]) && !US_STREET_SUFFIX_RX.test(lines[i]) && streetSuffixPat.test(suffix)) {
      lines[i] = `${lines[i]} ${next}`;
      lines[i + 1] = "";
    }
  }

  // ── Pass 1: Forward line scan from customer name ───────────────────────
  // Handles normal case where address is on its own line after customer block.
  // KEY: requires a US street suffix in the address line so foreign customer
  // addresses (e.g. "100 KWAKWACI KANOKANO") are skipped.
  let memberAddrFallback = null;
  for (let i = scanFrom; i < Math.min(scanFrom + 30, lines.length); i++) {
    const l = lines[i];
    // Check for fully-inline "108 NORTH MAIN STREET WINDSOR NJ 08561"
    const inlineMatch = l.match(
      /^(\d{1,5}[A-Z]?\s+[A-Z].+?)\s+([A-Z][A-Z ]{1,20}?)\s+([A-Z]{2})\s+(\d{5})\s*$/i
    );
    if (inlineMatch && US_STATES.has(inlineMatch[3].toUpperCase())) {
      pickupAddress = cleanUpper(inlineMatch[1].trim());
      pickupCity    = cleanUpper(inlineMatch[2].trim());
      pickupState   = inlineMatch[3].toUpperCase();
      pickupZip     = inlineMatch[4];
      break;
    }
    // Standard: starts with number + letter, no phone, AND has a recognised US street suffix.
    // Right after a US member's own address (skipped below) the next street line is the
    // Physical Address of Lot even with no suffix ("1255 EAST CENTRAL" / "FRESNOCA93725"),
    // as long as its city/state/zip is on the very next line.
    const lotAfterMember = memberAddrFallback && /^\d{1,5}[A-Z]?\s+[A-Z]/i.test(l) && !/\(\d{3}\)/.test(l) &&
      i + 1 < lines.length && !!tryParseCSZ(lines[i + 1]);
    if (lotAfterMember || (/^\d{1,5}[A-Z]?\s+[A-Z]/i.test(l) && !/\(\d{3}\)/.test(l) && US_STREET_SUFFIX_RX.test(l))) {
      let tempAddress = cleanUpper(l);
      let tempCity = "", tempState = "", tempZip = "";
      // Append word-wrapped street suffix (e.g. "ROAD" on its own next line)
      for (let k = i + 1; k < Math.min(i + 4, lines.length); k++) {
        const kl = lines[k];
        if (junkLinePat.test(kl)) continue;
        if (streetSuffixPat.test(kl.trim())) tempAddress += " " + cleanUpper(kl.trim());
        break;
      }
      // Scan ahead for city/state/zip — handles both spaced and concatenated formats
      for (let j = i + 1; j < Math.min(i + 10, lines.length); j++) {
        const cszLine = lines[j];
        if (junkLinePat.test(cszLine)) continue;
        const parsed = tryParseCSZ(cszLine);
        if (parsed) {
          tempCity  = parsed.city;
          tempState = parsed.state;
          tempZip   = parsed.zip;
          break;
        }
      }
      // Only commit this address if we found a valid US city — otherwise
      // continue scanning (avoids locking onto a foreign customer address
      // like "596 B RASAKI SALAWU STREET" when the real lot address comes later)
      if (tempCity) {
        // A US member (e.g. "AUTO ZENITH LLC / 613 E GENEVA ST / ELKHORN WI") has its
        // own address printed right under its name, before the Physical Address of
        // Lot — that's the buyer, not the pickup. Keep it only as a fallback.
        if (customerNameLineIdx >= 0 && i === customerNameLineIdx + 1 && !memberAddrFallback) {
          memberAddrFallback = { pickupAddress: tempAddress, pickupCity: tempCity, pickupState: tempState, pickupZip: tempZip };
          continue;
        }
        pickupAddress = tempAddress;
        pickupCity    = tempCity;
        pickupState   = tempState;
        pickupZip     = tempZip;
        break;
      }
    }
  }
  if (!pickupCity && memberAddrFallback) ({ pickupAddress, pickupCity, pickupState, pickupZip } = memberAddrFallback);

  // ── Pass 2: Raw-text regex — handles address embedded mid-line ─────────
  // PDFs that concatenate table rows produce lines like:
  //   "SAAD AS AND TECH LTD  108 NORTH MAIN STREET  NATIONWIDE INSURANCE"
  // The street address doesn't start the line, so Pass 1 misses it.
  if (!pickupCity) {
    const stTypes = '(?:STREET|ST|ROAD|RD|DRIVE|DR|AVENUE|AVE|BOULEVARD|BLVD|LANE|LN|WAY|HIGHWAY|HWY|COURT|CT|CIRCLE|CIR|PLACE|PL|TERRACE|TER|TRAIL|PKWY|PARKWAY|PIKE|NE|NW|SE|SW)';
    // Spaced CSZ: "WINDSOR NJ 08561"
    const addrRx = new RegExp(
      '\\b(\\d{1,5}[A-Z]?\\s+[A-Z][A-Z0-9 ]+?\\s+' + stTypes + ')' +
      '[,\\s\\n\\r]+([A-Z][A-Z ]{1,25}?)[,\\s]+([A-Z]{2})\\s+(\\d{5})\\b', 'i'
    );
    const m = text.match(addrRx);
    if (m && US_STATES.has(m[3].toUpperCase())) {
      pickupAddress = cleanUpper(m[1].trim());
      pickupCity    = cleanUpper(m[2].trim());
      pickupState   = m[3].toUpperCase();
      pickupZip     = m[4];
    }
    // Concatenated CSZ: "WINDSORNJ08561" on the line after the street
    if (!pickupCity) {
      const addrConcatRx = new RegExp(
        '\\b(\\d{1,5}[A-Z]?\\s+[A-Z][A-Z0-9 ]+?\\s+' + stTypes + ')[\\s\\n\\r]+' +
        '([A-Z]{2,28})(' + STATE_CODES_RX + ')(\\d{5})\\b', 'i'
      );
      const mc = text.match(addrConcatRx);
      if (mc && US_STATES.has(mc[3].toUpperCase())) {
        pickupAddress = cleanUpper(mc[1].trim());
        pickupCity    = cleanUpper(mc[2].trim());
        pickupState   = mc[3].toUpperCase();
        pickupZip     = mc[4];
      }
    }
  }

  // ── Pass 3: CSZ-anchor backward scan — whole document ─────────────────
  // Handles PDFs where columns are printed sequentially so the city/state/zip
  // line appears after the street address line with no other text in between.
  // Also handles concatenated CSZ lines like "WINDSORNJ08561".
  if (!pickupCity) {
    for (let j = 0; j < lines.length; j++) {
      const cszParsed = tryParseCSZ(lines[j]);
      if (!cszParsed) continue;
      for (let k = j - 1; k >= Math.max(j - 12, 0); k--) {
        if (/^\d{1,5}[A-Z]?\s+[A-Z]/i.test(lines[k]) && !/\(\d{3}\)/.test(lines[k]) && US_STREET_SUFFIX_RX.test(lines[k])) {
          pickupAddress = cleanUpper(lines[k]);
          pickupCity    = cszParsed.city;
          pickupState   = cszParsed.state;
          pickupZip     = cszParsed.zip;
          break;
        }
      }
      if (pickupCity) break;
    }
  }

  // ── Pass 4: Copart "SOLD THROUGH COPART" anchor ──────────────────────────
  // The Seller column in Copart PDFs always re-prints the physical lot address
  // directly after "SOLD THROUGH COPART". Handles split "SOLD THROUGH" / "COPART"
  // and word-wrapped addresses like "21595 GREENWELL" / "SPRINGS ROAD".
  if (!pickupCity) {
    const soldIdx = lines.findIndex((l, i) =>
      /SOLD\s+THROUGH\s+COPART/i.test(l) ||
      (/SOLD\s+THROUGH/i.test(l) && /^\s*COPART\s*$/i.test(lines[i + 1] || ""))
    );
    if (soldIdx >= 0) {
      // Collect up to 8 lines after anchor, skipping bare "COPART" line
      const chunk = lines.slice(soldIdx + 1, soldIdx + 10)
        .filter(l => !/^\s*COPART\s*$/i.test(l));

      // Join adjacent lines to re-assemble word-wrapped address + CSZ
      // "21595 GREENWELL" + "SPRINGS ROAD" + ", GREENWELL SPRINGS" + "LA70739"
      // → "21595 GREENWELL SPRINGS ROAD , GREENWELL SPRINGS LA70739"
      const joined = chunk.join(" ").replace(/\s+/g, " ");

      // Regex: number + street name (possibly wrapped) + street type, then city, then state+zip
      // Handles both "LA 70739" (space) and "LA70739" (no space)
      const ST = '(?:ROAD|RD|STREET|ST|AVENUE|AVE|BOULEVARD|BLVD|DRIVE|DR|LANE|LN|WAY|HIGHWAY|HWY|COURT|CT|PLACE|PL|PKWY|PARKWAY)';
      const m = joined.match(new RegExp(
        `(\\d{1,5}[A-Z]?\\s+[A-Z][A-Z0-9 ]+?\\s+${ST})[,\\s]+([A-Z][A-Z .]{1,30}?)\\s*,?\\s*([A-Z]{2})\\s*(\\d{5})`, 'i'
      ));
      if (m && US_STATES.has(m[3].toUpperCase())) {
        pickupAddress = cleanUpper(m[1].trim());
        pickupCity    = cleanUpper(m[2].replace(/[,\s]+$/, "").trim());
        pickupState   = m[3].toUpperCase();
        pickupZip     = m[4];
      }
    }
  }

  // ── Sublot detection ──────────────────────────────────────────────────────
  // Copart marks sublots with "** This is a sub lot" in the receipt text.
  // For sublots, the physical address (already captured above) is the real pickup.
  // The selling yard name comes from the "SOLD THROUGH COPART <YARDNAME>" section.
  let isSubLot = false;
  let subLotMainYard = "";
  if (/this\s+is\s+a\s+sub\s+lot/i.test(text)) {
    isSubLot = true;
    // Capture the selling yard: "SOLD THROUGH COPART HILLSBOROUGH NJ" → "COPART HILLSBOROUGH NJ"
    const soldThroughMatch = text.match(/SOLD\s+THROUGH\s+(COPART\s+[A-Z][A-Z0-9 ,\-]+?)(?:\s*\n|\s{2,}|$)/i);
    if (soldThroughMatch) {
      subLotMainYard = clean(soldThroughMatch[1]).toUpperCase();
    }
  }

  // Build pickup name
  if (pickupCity) {
    pickupName = `COPART ${pickupCity} ${pickupState}`.trim();
  } else if (pickupAddress) {
    // Found address but couldn't parse city — still label it COPART
    pickupName = "COPART";
  } else {
    // Last-resort: search for COPART/IAAI line, but ONLY short lines (not legal text)
    // and only after the MEMBER section so we don't grab boilerplate
    const sectionStart = memberHeaderIdx >= 0 ? memberHeaderIdx : searchFrom;
    const copartLine = lines.slice(sectionStart).find(l =>
      /\bCOPART\b|\bIAAI\b/i.test(l) &&
      l.length < 60 &&                        // legal lines are very long
      !/INDEMNIFY|LOADING AND|FROM ANY CLAIM|TRANSPORT|EXPORT FROM|LISTED AS/i.test(l)
    );
    if (copartLine) pickupName = cleanUpper(copartLine);
  }
  const pickupLocation = pickupName || pickupAddress || "";

  // ── Phone / email ──────────────────────────────────────────────────────
  const { phone, email } = extractPhoneEmail(text);

  // Lot number — IAA StockNo "000-44707958" → "44707958", Copart "LOT# 12345678"
  let lotNumber = "";
  const iaaStockMatch = text.match(/\b000-(\d{8})/);   // IAA: strip "000-" prefix, no trailing \b (digits may be concatenated)
  const lotNumMatch   = text.match(/LOT[#:\s]+(\d{5,12})/i);
  if (iaaStockMatch) {
    lotNumber = iaaStockMatch[1];
  } else if (lotNumMatch) {
    lotNumber = lotNumMatch[1];
  } else {
    // Try to find it near the lot/seller header line
    if (lotSellerIdx >= 0) {
      const lotLine = lines[lotSellerIdx];
      const m = lotLine.match(/(\d{5,12})/);
      if (m) lotNumber = m[1];
    }
  }

  // ── Vehicle year/make/model ───────────────────────────────────────────────
  // Copart receipts have a dedicated "VEHICLE: YEAR MAKE MODEL COLOR" line.
  // Try that first — much more reliable than the generic extractVehicleData pattern
  // which false-matches years embedded in dates (e.g. "06/22/2026 MEMBER AGREES…").
  let year = vehicle.year, make = vehicle.make, model = vehicle.model;
  // Primary: match up to a known color or field label
  const copartVehicleLine = text.match(/VEHICLE:\s*(\d{4})\s+([A-Z0-9][A-Z0-9\-]+)\s+([A-Z0-9 \-/]+?)(?:\s+(?:PHY\s+YARD|PHY:|KEYS?:|SALE\s+YARD|ROW:|ITEM#|LOT#|BLACK|WHITE|SILVER|RED|BLUE|GREEN|GREY|GRAY|BROWN|YELLOW|ORANGE|GOLD|BURGUNDY|PURPLE|TAN|MAROON|BEIGE|CHAMPAGNE))/i);
  // Fallback: match to end of line (handles PDFs where color/field isn't on same line)
  const copartVehicleFallback = !copartVehicleLine
    ? text.match(/VEHICLE:\s*(\d{4})\s+([A-Z0-9][A-Z0-9\-]+)\s+([A-Z0-9 \-/]{2,40})/i)
    : null;
  const cvl = copartVehicleLine || copartVehicleFallback;
  if (cvl) {
    year  = clean(cvl[1]);
    make  = clean(cvl[2]);
    // Strip trailing color words or junk from fallback match
    model = clean(cvl[3])
      .replace(/\s+(BLACK|WHITE|SILVER|RED|BLUE|GREEN|GREY|GRAY|BROWN|YELLOW|ORANGE|GOLD|BURGUNDY|PURPLE|TAN|MAROON|BEIGE|CHAMPAGNE|PHY|ROW|KEYS?|ITEM|LOT)\b.*/i, "")
      .replace(/\b(HYBRID|PLUG.?IN|PHEV|HEV|ELECTRIC|BEV|EV|DIESEL|TDI|HDI)\b/gi, "")
      .replace(/\b(EXL|EX-L|EX|LX|SE|LE|XLE|XSE|XLT|SXT|GT|SV|SR|TRD|LIMITED|SPORT|PREMIUM|PLUS|ULTRA|AWD|FWD|4WD|4X4|2WD)\b/gi, "")
      .replace(/\s{2,}/g, " ").trim();
  }

  return {
    customerName,
    customerPhone: phone,
    customerEmail: email,
    vin,
    year,
    make,
    model,
    fuelType: vehicle.fuelType || "",
    lotNumber,
    buyerNumber,
    pickupLocation,
    pickupName,
    pickupAddress,
    pickupCity,
    pickupState,
    pickupZip,
    isSubLot,
    subLotMainYard,
  };
}

module.exports = {
  parseAES,
  parseAESRegex,
  parseDispatch,
  parseBuyerReceipt,
  findVin,
  normalizePort,
  countryFromPod,
  PORT_DEFS,
  findUsppiEin,
  findVehicleTitle,
};
