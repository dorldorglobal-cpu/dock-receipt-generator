/**
 * Parses a raw copy-paste out of ACE AESDirect's Template Manager grid into
 * structured party records.
 *
 * The grid is 10 columns (Profile Name, Party Type, Party ID, Party ID Type,
 * Company Name, Contact Info, Address, Created By, Last Modified, Actions),
 * but the browser's table copy only puts a real \t between columns and \n
 * inside a multi-line cell (Contact Info: "LAST, FIRST\nPHONE"; Address: 1-3
 * street/city lines) — AND doesn't put anything between one row's Actions
 * text and the next row's Profile Name, so rows run together if you split on
 * \n alone. Party ID / Party ID Type are also often blank (every "Ultimate
 * Consignee" row), which makes a fixed column-index split unreliable.
 *
 * Strategy: split the whole blob on "Edit | Delete" (the Actions column,
 * always literally that text) to get one chunk per row, then within each
 * chunk find "Created By" by its value — every row in this account is
 * "LEVY, ELI" — and work outward from that anchor, since Company Name /
 * Contact Info / Address always sit immediately before it in a fixed order,
 * regardless of how many (0, 1, or 2) blank cells came before Company Name
 * for Party ID / Party ID Type.
 */
const CREATED_BY = "LEVY, ELI"; // the one ACE user account this business files under

function splitRows(raw) {
  return String(raw || "")
    .replace(/\r\n/g, "\n")
    .split(/Edit\s*\|\s*Delete\n?/)
    .map((c) => c.trim())
    .filter(Boolean)
    // drop a leading header row if the paste included one
    .filter((c) => !/^Profile Name\tParty Type/.test(c));
}

function parseContact(contactInfo) {
  const lines = String(contactInfo || "").split("\n").map((s) => s.trim()).filter(Boolean);
  const [nameLine, phoneLine] = lines;
  const [last, first] = (nameLine || "").split(",").map((s) => (s || "").trim());
  const phone = (phoneLine || "").replace(/\D/g, "");
  return { contactFirst: first || "", contactLast: last || "", phone };
}

function parseRow(chunk, createdByValue) {
  const cells = chunk.split("\t").map((c) => c.trim());
  const anchor = cells.findIndex((c) => c === createdByValue);
  if (anchor < 4) return null; // malformed / not enough cells before the anchor

  const profileName = cells[0];
  const partyType = cells[1];
  if (partyType !== "USPPI" && partyType !== "Ultimate Consignee") return null;

  const companyName = cells[anchor - 3];
  const contactInfo = cells[anchor - 2];
  const address = cells[anchor - 1];
  const aceLastModifiedRaw = cells[anchor + 1] || "";

  // Whatever sits between PartyType (index 1) and CompanyName (index anchor-3)
  // is Party ID + Party ID Type — 0 cells (blank/blank), or 2 (id, type).
  const between = cells.slice(2, anchor - 3);
  const partyId = between[0] || "";
  const partyIdType = between[1] || "";

  const { contactFirst, contactLast, phone } = parseContact(contactInfo);

  let aceLastModified = null;
  const m = aceLastModifiedRaw.match(/(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2}):(\d{2})/);
  if (m) aceLastModified = new Date(Number(m[3]), Number(m[1]) - 1, Number(m[2]), Number(m[4]), Number(m[5]), Number(m[6]));

  return {
    profileName,
    partyType,
    partyId,
    partyIdType,
    companyName,
    contactFirst,
    contactLast,
    phone,
    addressRaw: address,
    aceLastModified,
  };
}

/**
 * @param {string} raw - a raw copy-paste from the Template Manager grid (any number of rows)
 * @returns {{ records: object[], errors: {chunk: string, reason: string}[] }}
 */
function parseTemplateManagerExport(raw) {
  const chunks = splitRows(raw);
  const records = [];
  const errors = [];
  for (const chunk of chunks) {
    try {
      const row = parseRow(chunk, CREATED_BY);
      if (!row || !row.companyName) { errors.push({ chunk: chunk.slice(0, 80), reason: "couldn't find Created By anchor / company name" }); continue; }
      records.push(row);
    } catch (e) {
      errors.push({ chunk: chunk.slice(0, 80), reason: e.message });
    }
  }
  return { records, errors };
}

module.exports = { parseTemplateManagerExport, CREATED_BY };
