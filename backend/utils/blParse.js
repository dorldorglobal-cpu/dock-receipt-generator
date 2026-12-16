// Read a Bill of Lading / booking confirmation with Claude. Every carrier lays these out
// differently, so text patterns miss vessel, voyage and ports; Claude reads the PDF itself
// (scans included). Needs ANTHROPIC_API_KEY (same key as title OCR).

const Anthropic = require("@anthropic-ai/sdk");

const MODEL = "claude-opus-5-5";
let _client = null;
const client = () => (_client ||= new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY, timeout: 60000, maxRetries: 1 }));

const SHIPPING_LINES = ["ARKAS", "OOCL", "CMA CGM", "MAERSK", "HAPAG LLOYD", ""];
const TEXT_FIELDS = ["bookingNumber", "containerNumber", "sealNumber", "vessel", "voyage", "pol", "pod", "aesItn"];

const SCHEMA = {
  type: "object",
  properties: {
    ...Object.fromEntries(TEXT_FIELDS.map(f => [f, { type: "string" }])),
    shippingLine: { type: "string", enum: SHIPPING_LINES },
    vins: { type: "array", items: { type: "string" } },
  },
  required: [...TEXT_FIELDS, "shippingLine", "vins"],
  additionalProperties: false,
};

const PROMPT =
  "This is an ocean shipping document for a container of vehicles (bill of lading, draft BL or booking confirmation). Extract:\n" +
  "- bookingNumber: the carrier's booking number. Use the B/L number only if no booking number is printed.\n" +
  "- containerNumber: 4 letters + 7 digits, no spaces.\n" +
  "- sealNumber\n" +
  "- vessel: the ocean vessel name only, without the voyage number.\n" +
  "- voyage: the voyage number/code.\n" +
  "- pol: port of loading, city name only (no state or country).\n" +
  "- pod: port of discharge, city/port name only (no country or terminal).\n" +
  "- aesItn: the AES ITN, X followed by 14 digits.\n" +
  "- shippingLine: the ocean carrier, if it is one of the listed values.\n" +
  "- vins: every 17-character vehicle VIN.\n" +
  "Copy values character for character. Use an empty string for anything not printed in the document; never guess.";

/** @param {Buffer} buffer PDF bytes  @returns {Promise<object>} fields, with vessel and voyage combined in `vessel` */
async function readBL(buffer) {
  const response = await client().beta.messages.create({
    model: MODEL,
    max_tokens: 8000,
    output_config: { effort: "low", format: { type: "json_schema", schema: SCHEMA } },
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    messages: [{
      role: "user",
      content: [
        { type: "document", source: { type: "base64", media_type: "application/pdf", data: buffer.toString("base64") } },
        { type: "text", text: PROMPT },
      ],
    }],
  });
  if (response.stop_reason !== "end_turn") throw new Error(`Claude BL read stopped early (${response.stop_reason})`);
  const out = JSON.parse(response.content.filter(b => b.type === "text").map(b => b.text).join(""));
  for (const f of TEXT_FIELDS) out[f] = String(out[f] || "").trim();
  // The load has one Vessel field: "NAME VOYAGE"
  if (out.vessel && out.voyage && !out.vessel.endsWith(out.voyage)) out.vessel = `${out.vessel} ${out.voyage}`;
  delete out.voyage;
  return out;
}

/** Claude's reading on top of the pattern-based one; falls back to `basic` if Claude can't be used. */
async function parseWithClaude(buffer, basic) {
  if (!process.env.ANTHROPIC_API_KEY) return { ...basic, aiError: "ANTHROPIC_API_KEY is not set on the server" };
  try {
    const ai = await readBL(buffer);
    const merged = { ...basic };
    for (const [key, value] of Object.entries(ai)) {
      if (value.length) merged[key] = value;
      // Pattern guesses for these are often form labels — trust Claude's blank over them
      else if (key === "vessel" || key === "pol" || key === "pod") merged[key] = "";
    }
    return merged;
  } catch (e) {
    console.warn("[blParse] Claude read failed, using pattern parse:", e.message);
    return { ...basic, aiError: String(e.message).slice(0, 200) };
  }
}

module.exports = { parseWithClaude };
