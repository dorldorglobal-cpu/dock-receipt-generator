// Is this attachment a dock receipt the port terminal has stamped? Claude reads the picture or PDF,
// because truckers send photos (often as a text message) with nothing in the subject to go by.
// Needs ANTHROPIC_API_KEY (same key as title OCR).
const Anthropic = require("@anthropic-ai/sdk");

const MODEL = process.env.STAMPED_DR_MODEL || "claude-sonnet-5-5";
let _client = null;
const client = () => (_client ||= new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY }));

const PROMPT = `You are checking a document a trucker sent us after delivering a car to a port terminal. Return ONLY a JSON object, no prose:

{
  "isDockReceipt": false,
  "stamped": false,
  "stampText": "",
  "vin": "",
  "refNumber": ""
}

- isDockReceipt: true if this is a DOCK RECEIPT (a shipping form headed "Dock Receipt" with shipper, consignee, vessel/port and a vehicle description). A bill of lading, dispatch sheet, invoice, auction receipt, title, ACH form or ordinary photo is NOT one.
- stamped: true if someone at the terminal or port has marked the form after printing: any rubber-stamp or digital stamp impression (RECEIVED, a date or gate stamp, a terminal name, a red "NO TITLE" / "NO BOS" / "ACCEPTED" style stamp), or a clerk's signature or initials receiving the cargo. The form's own printed or typed fields and our logo do not count, and neither do the trucker's own handwritten notes without a stamp. A clean, unmarked dock receipt is stamped=false. If you are not sure, say false.
- stampText: what the stamp says (e.g. "RECEIVED DEC 14 2026 – BALTIMORE"), or "".
- vin: the vehicle's VIN as printed on the dock receipt (17 characters if fully visible), or "". Copy it exactly; never guess characters.
- refNumber: our reference number if printed on the form (a 5-digit order number such as 14639, often next to "Ref" / "Our Ref" / "File No" or in the header), or "".
- If the file has several pages, judge the dock receipt page(s).`;

function parse(text) {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1] : text;
  try { return JSON.parse(candidate); } catch { /* fall through */ }
  const m = candidate.match(/\{[\s\S]*\}/);
  if (m) try { return JSON.parse(m[0]); } catch { /* fall through */ }
  throw new Error("Claude returned invalid JSON");
}

/**
 * @param {{ buffer: Buffer, mime: string, name: string }} file  a photo (any common kind) or a PDF
 * @returns {Promise<{isDockReceipt:boolean, stamped:boolean, stampText:string, vin:string, refNumber:string}>}
 */
async function readStampedDr({ buffer, mime, name }) {
  if (!process.env.ANTHROPIC_API_KEY) throw new Error("ANTHROPIC_API_KEY is not set — can't read dock receipts.");
  const isPdf = /pdf/i.test(`${mime} ${name}`);
  let block;
  if (isPdf) {
    block = { type: "document", source: { type: "base64", media_type: "application/pdf", data: buffer.toString("base64") } };
  } else {
    let data = buffer;
    // iPhone photos are HEIC; everything is shrunk and uprighted, as the title photo bot does
    if (/hei[cf]/i.test(`${mime} ${name}`)) data = Buffer.from(await require("heic-convert")({ buffer: data, format: "JPEG", quality: 0.85 }));
    data = await require("../services/titlePhotoBot").shrinkPhoto(data);
    block = { type: "image", source: { type: "base64", media_type: "image/jpeg", data: data.toString("base64") } };
  }
  let response;
  try {
    response = await client().messages.create({
      model: MODEL,
      max_tokens: 1000,
      messages: [{ role: "user", content: [block, { type: "text", text: PROMPT }] }],
    });
  } catch (err) {
    if (err instanceof Anthropic.AuthenticationError) throw new Error("Claude API key is invalid — check ANTHROPIC_API_KEY.");
    if (err instanceof Anthropic.APIError) throw new Error(`Claude read failed (${err.status}): ${err.message}`);
    throw err;
  }
  const out = parse(response.content.filter((b) => b.type === "text").map((b) => b.text).join("\n"));
  return {
    isDockReceipt: out.isDockReceipt === true,
    stamped: out.stamped === true,
    stampText: String(out.stampText || "").slice(0, 120),
    vin: String(out.vin || "").toUpperCase().replace(/[^A-Z0-9]/g, ""),
    refNumber: String(out.refNumber || "").replace(/\D/g, ""),
  };
}

module.exports = { readStampedDr };
