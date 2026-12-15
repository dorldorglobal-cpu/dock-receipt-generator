// Is this attachment a dock receipt the port terminal has stamped? No paid AI: Google Drive reads the
// text off the photo or PDF (the same free reader the title photo bot uses) and plain rules decide.
//
// A dock receipt always prints "RECEIVED THE ABOVE DESCRIBED GOODS…" and numeric dates (12/22/2026), so
// those don't count. A terminal's stamp adds things the form never prints: "RECEIVED" on its own line,
// a date written with a month name (DEC 14 2026), the terminal's name (APS STEVEDORING), "NO TITLE", etc.
const { Readable } = require("stream");

const MONTH = "(?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|SEPT|OCT|NOV|DEC)[A-Z]*";

/** The text on a photo or PDF, read by Google Drive. */
async function driveText(buffer, mimeType) {
  const { drive } = require("../googleDrive");
  let id;
  try {
    id = (await drive.files.create({
      requestBody: { name: "temp stamped dr read", mimeType: "application/vnd.google-apps.document" },
      media: { mimeType, body: Readable.from(buffer) },
      ocrLanguage: "en", fields: "id", supportsAllDrives: true,
    })).data.id;
    return String((await drive.files.export({ fileId: id, mimeType: "text/plain" }, { responseType: "text" })).data);
  } finally {
    if (id) await drive.files.delete({ fileId: id, supportsAllDrives: true })
      .catch((e) => console.warn("[stamped-dr] couldn't remove the temporary read file:", e.message));
  }
}

/** Pure part: what the OCR text says. */
function analyse(text) {
  const t = String(text || "").toUpperCase().replace(/[ \t]+/g, " ");
  const formWords = ["BOOKING NUMBER", "CONSIGNEE", "FORWARDING AGENT", "DELIVERY ORDER", "EXPORTER", "PORT OF LOADING", "FOREIGN PORT OF UNLOADING"].filter((w) => t.includes(w)).length;
  // The heading is big and often split or blurred in photos, so the form's own fields count too
  const isDockReceipt = (/DOCK\s*RE[CG]E?I?PT/.test(t) && formWords >= 1) || (/\bDOCK\b/.test(t) && /\bRECEIPT\b/.test(t) && formWords >= 2) || formWords >= 4;

  const vins = (t.match(/\b[A-HJ-NPR-Z0-9]{17}\b/g) || []).filter((v) => /[A-Z]/.test(v) && /\d{4}$/.test(v));
  const vin = vins[0] || "";
  const refNumber = (t.match(/REFERENCE\s*NO\.?\W{0,40}?\b(\d{5})\b/) || [])[1] || "";

  // The form's own boilerplate and numeric dates are removed before looking for stamp marks
  // The form prints "RECEIVED THE ABOVE DESCRIBED GOODS…" and "…GOODS ARE RECEIVED, COPIES OF WHICH…": drop those lines
  const stripped = t.split("\n").filter((l) => !/RECEIVED\s+THE\s+ABOVE|ARE\s+RECEIVED|COPIES\s+OF|SUBJECT\s+TO\s*ALL|RECEIPT\s+AND\s+BILL|CONSTITUTE|INSPECTED\s+AT/.test(l)).join("\n");
  const marks = [];
  const dated = stripped.match(new RegExp(`\\b${MONTH}\\.?\\s*\\d{1,2}\\s*,?\\s*(?:20)?\\d{2}\\b`)); // DEC 14 2026
  if (dated) marks.push(dated[0].replace(/\s+/g, " "));
  const received = stripped.match(/\bRECEIVED\b[^\n]{0,40}/);
  if (received) marks.push(received[0].trim());
  const terminal = stripped.match(/\b[A-Z&' .-]{2,30}(?:STEVEDORING|TERMINALS?|WAREHOUSE|GATE\s*(?:IN|OUT)|PORT\s+AUTHORITY)\b/);
  if (terminal) marks.push(terminal[0].trim());
  // A rubber stamp the form doesn't print itself: NO TITLE (our own typed line is only one occurrence)
  const noTitleStamp = (stripped.match(/\bNO\s+TITLE\b/g) || []).length >= 2;
  if (noTitleStamp) marks.push("NO TITLE stamp");

  // A month-name date or NO TITLE stamp is enough; RECEIVED or a terminal name alone needs a second sign
  const strong = !!dated || noTitleStamp; // a lone RECEIVED needs a date or terminal mark beside it
  const stamped = isDockReceipt && (strong || marks.length >= 2);
  // Which Baltimore terminal stamped it (they charge different no-title fees)
  // Tartan's stamp reads "LOGISTEC" (its operator name) and the form is printed "*** PAID $75 ***"
  const terminalName = /\bAPS\b/.test(stripped) ? "APS" : /\bTARTAN\b|\bLOGISTEC\b/.test(stripped) ? "TARTAN" : "";
  const paid = parseFloat(((stripped.match(/\bPAID\s*\$\s*(\d{2,3}(?:\.\d{2})?)\b/) || [])[1]) || "") || 0;
  return { isDockReceipt, stamped, stampText: marks.join(" | ").slice(0, 120), vin, refNumber, terminal: terminalName, paid, text: t };
}

/**
 * @param {{ buffer: Buffer, mime: string, name: string }} file  a photo (any common kind) or a PDF
 * @returns {Promise<{isDockReceipt:boolean, stamped:boolean, stampText:string, vin:string, refNumber:string}>}
 */
async function readStampedDr({ buffer, mime, name }) {
  let data = buffer, type = mime;
  if (/pdf/i.test(`${mime} ${name}`)) type = "application/pdf";
  else {
    // iPhone photos are HEIC; everything is shrunk and uprighted so Drive will read it
    if (/hei[cf]/i.test(`${mime} ${name}`)) data = Buffer.from(await require("heic-convert")({ buffer: data, format: "JPEG", quality: 0.85 }));
    try { data = await require("../services/titlePhotoBot").shrinkPhoto(data); type = "image/jpeg"; }
    catch (e) { console.warn(`[stamped-dr] couldn't resize ${name}:`, e.message); type = /^image\//.test(mime || "") ? mime : "image/jpeg"; }
  }
  const { text, ...out } = analyse(await driveText(data, type));
  return out;
}

module.exports = { readStampedDr, analyse, driveText };
