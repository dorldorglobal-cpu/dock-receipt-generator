// Title rejection bot: every 5 minutes, reads new Norton Lilly "REJECTED TITLE" emails.
// When the only reason is SHIPPER NOT LAST USPPI, it replies-all "PLEASE RESUBMIT" with the
// exporter's POA from the Drive POA folder. Anything else, or anything it isn't sure of,
// is not answered — you get an email saying why. Turn off with TITLE_REJECTION_BOT=off.
const Order = require("../models/Order");
const TitleRejection = require("../models/TitleRejection");
const { drive } = require("../googleDrive");
const { readClient, sendRaw, fromHeader } = require("../utils/releaseWatch");
const { normCustomerName } = require("../utils/customerMatch");
const { b64lines } = require("../utils/mime");

const POA_FOLDER = process.env.POA_FOLDER_ID || "1FdNiluBKZXY0PLTc5-oFvrg7CV8QRs3t";
// Sallaum rejections: "NLI REJECTED TITLE - …"; Grimaldi (ACL) rejections: "Title Rejections - POL Freeport / <VIN>"
const QUERY = 'from:nortonlilly.com (subject:"REJECTED TITLE" OR subject:"Title Rejections") -in:sent newer_than:3d';
// Only emails after the bot was switched on; older ones were answered by hand
const START = Date.parse("2026-12-10T02:30:00Z");
// The POA only ever goes to these domains
const OK_DOMAINS = /@(nortonlilly\.com|sallaumlines\.us|sallaumlines\.com|aclcargo\.com)$/i;

const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const encSubject = (s) => `=?UTF-8?B?${Buffer.from(s).toString("base64")}?=`;
const hdr = (headers, name) => (headers.find((h) => h.name.toLowerCase() === name) || {}).value || "";
const addresses = (s) => (String(s || "").match(/[^\s<>,;"']+@[^\s<>,;"']+\.[a-z]{2,}/gi) || []).map((a) => a.toLowerCase());

const subjectVins = (subject) => [...new Set(String(subject || "").toUpperCase().match(/\b[A-HJ-NPR-Z0-9]{17}\b/g) || [])];
// Replies on the thread ("received and will submit") are not new rejections
const isRejection = (subject) => /^\s*(NLI REJECTED TITLE|TITLE REJECTIONS)\b/i.test(subject);

// Norton Lilly's standard wording; whatever is left over is the rejection reason
const BOILERPLATE = [
  /\*{2,}[^*]*\*{2,}/g, // **PLEASE ENSURE YOUR AES…**, ***SEND CORRECTION BY NOON…***
  /good (day|morning|afternoon|evening)[-,.!]?/gi,
  // Grimaldi's wording
  /in order to expedite the submission process, please note:/gi,
  /rejections only requiring a change to the dock receipt can be fixed via email\./gi,
  /please make sure to update all dock receipts to the latest vessel and sailing date\./gi,
  /all other rejections will require a waybill sent to us\./gi,
  /for your convenience, a copy of all rejected title\/?s has been attached\./gi,
  /please note the below title\/?s have been rejected\./gi,
  /rejections only require a change on the dock receipt that can be fixed via email\./gi,
  /all other rejections will require an awb\./gi,
  /a copy of rejected title\/?s has been attached for your convenience\./gi,
  /["“]?if you have not received an email reply from us please contact our office\.["”]?/gi,
];

/** True only when the one reason given is SHIPPER NOT LAST USPPI. */
function onlyUsppiReason(text) {
  let rest = String(text || "").replace(/\r/g, "").split(/^\s*(thank you|thanks|best regards|regards)\b/im)[0];
  for (const rx of BOILERPLATE) rest = rest.replace(rx, " ");
  rest = rest.replace(/[*\s]+/g, " ").trim();
  return /^SHIPPER (IS )?NOT (THE )?LAST USPPI\.?$/i.test(rest);
}

const compact = (s) => s.replace(/ /g, "");

// Spellings that differ between the POA file names and the orders
const WORDS = { INTL: "INTERNATIONAL", GEN: "GENERAL", ENT: "ENTERPRISE", MUTLINATIONAL: "MULTINATIONAL" };
const poaKey = (s) => normCustomerName(s).split(" ")
  .map((w) => WORDS[w] || (w.length > 3 ? w.replace(/(?<!S)S$/, "") : w)).join(" ");

/**
 * The POA file for an exporter. "POA - ZAYYAD.pdf" matches "ZAYYAD AUTOMOBILE LTD":
 * the file's name must be the exporter's name or its opening words. Longest name wins,
 * then the newest file.
 */
function matchPoa(exporter, files) {
  const want = poaKey(exporter);
  if (!want) return null;
  const hits = [];
  for (const f of files) {
    const m = f.name.match(/^\s*POA\s*-\s*(.+?)\s*\.pdf$/i);
    if (!m) continue;
    const key = poaKey(m[1]);
    if (!key) continue;
    if (want === key || want.startsWith(key + " ") || compact(want) === compact(key)) hits.push({ ...f, key });
  }
  hits.sort((a, b) => b.key.length - a.key.length || String(b.modifiedTime).localeCompare(String(a.modifiedTime)));
  return hits[0] || null;
}

async function listPoas() {
  const files = [];
  let pageToken;
  do {
    const r = await drive.files.list({
      q: `'${POA_FOLDER}' in parents and trashed = false and mimeType = 'application/pdf'`,
      fields: "nextPageToken, files(id, name, modifiedTime)", pageSize: 200, pageToken,
    });
    files.push(...(r.data.files || []));
    pageToken = r.data.nextPageToken;
  } while (pageToken);
  return files;
}

const downloadPoa = async (id) =>
  Buffer.from((await drive.files.get({ fileId: id, alt: "media" }, { responseType: "arraybuffer" })).data);

function plainText(payload) {
  let text = "", html = "";
  const walk = (p) => {
    if (p?.body?.data && p.mimeType === "text/plain" && !text) text = Buffer.from(p.body.data, "base64url").toString("utf8");
    if (p?.body?.data && p.mimeType === "text/html" && !html) html = Buffer.from(p.body.data, "base64url").toString("utf8");
    (p?.parts || []).forEach(walk);
  };
  walk(payload);
  return text || html.replace(/<br\s*\/?>|<\/(p|div)>/gi, "\n").replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ");
}

/** Decide what to do with one rejection. Reads only — sends and saves nothing. */
async function plan(msg, poaFiles) {
  const h = msg.payload.headers;
  const subject = hdr(h, "subject");
  const vins = subjectVins(subject);
  const body = plainText(msg.payload);
  const hold = (why) => ({ subject, vins, hold: why });

  const from = addresses(hdr(h, "from"))[0] || "";
  if (!/@nortonlilly\.com$/i.test(from)) return hold(`sender ${from || "unknown"} is not Norton Lilly`);
  if (!onlyUsppiReason(body)) return hold("the reason is not just SHIPPER NOT LAST USPPI");
  if (!vins.length) return hold("no VIN in the subject");

  const orders = [], poas = [];
  for (const vin of vins) {
    const order = await Order.findOne({ vin, status: { $ne: "Canceled" } }).sort({ createdAt: -1 })
      .select("refNumber vin exporterName").lean();
    if (!order) return hold(`no order found for VIN ${vin}`);
    const poa = matchPoa(order.exporterName, poaFiles);
    if (!poa) return hold(`no POA in Drive for exporter "${order.exporterName || "(blank)"}" (order ${order.refNumber})`);
    orders.push(order);
    if (!poas.some((p) => p.id === poa.id)) poas.push(poa);
  }

  const mine = String(process.env.GMAIL_USER || "").toLowerCase();
  const to = [...new Set([from, ...addresses(hdr(h, "to")), ...addresses(hdr(h, "cc"))])]
    .filter((a) => a !== mine && OK_DOMAINS.test(a));
  return { subject, vins, orders, poas, to, body };
}

async function sendResubmit(msg, p) {
  const h = msg.payload.headers;
  const msgId = hdr(h, "message-id");
  const intro = `On ${hdr(h, "date")} ${hdr(h, "from")} wrote:`;
  const quoted = p.body.replace(/\r/g, "").split("\n").map((l) => `> ${l}`).join("\r\n");
  const text = ["PLEASE RESUBMIT", "", intro, quoted].join("\r\n");
  const html = `<div dir="ltr">PLEASE RESUBMIT</div><br><div class="gmail_quote"><div dir="ltr" class="gmail_attr">${esc(intro)}<br></div>` +
    `<blockquote class="gmail_quote" style="margin:0 0 0 .8ex;border-left:1px solid #ccc;padding-left:1ex">${esc(p.body).replace(/\r?\n/g, "<br>")}</blockquote></div>`;
  const B = "POA_" + Date.now(), A = "ALT_" + Date.now();
  const lines = [
    `From: ${fromHeader()}`, `To: ${p.to.join(", ")}`, `Subject: ${encSubject("Re: " + p.subject)}`,
    ...(msgId ? [`In-Reply-To: ${msgId}`, `References: ${msgId}`] : []),
    "MIME-Version: 1.0", `Content-Type: multipart/mixed; boundary="${B}"`, "",
    `--${B}`, `Content-Type: multipart/alternative; boundary="${A}"`, "",
    `--${A}`, 'Content-Type: text/plain; charset="UTF-8"', "", text,
    `--${A}`, 'Content-Type: text/html; charset="UTF-8"', "", html,
    `--${A}--`,
  ];
  for (const poa of p.poas) {
    const name = poa.name.trim().replace(/["\r\n]/g, "");
    lines.push(`--${B}`, `Content-Type: application/pdf; name="${name}"`, "Content-Transfer-Encoding: base64",
      `Content-Disposition: attachment; filename="${name}"`, "", b64lines(await downloadPoa(poa.id)));
  }
  lines.push(`--${B}--`);
  await sendRaw(lines, msg.threadId);
}

/** Tell yourself a rejection needs you. */
async function notifyMe(subject, why) {
  await sendRaw([
    `From: ${fromHeader()}`, `To: ${process.env.GMAIL_USER}`,
    `Subject: ${encSubject("NEEDS YOU: title rejection not answered — " + subjectVins(subject).join(" / "))}`,
    "MIME-Version: 1.0", 'Content-Type: text/plain; charset="UTF-8"', "",
    `The bot did not reply to this rejection:\r\n\r\n${subject}\r\n\r\nWhy: ${why}\r\n\r\nPlease answer it yourself.`,
  ]);
}

async function handle(gmail, id, poaFiles) {
  const msg = (await gmail.users.messages.get({ userId: "me", id, format: "full" })).data;
  const subject = hdr(msg.payload.headers, "subject");
  if (Number(msg.internalDate) < START || !isRejection(subject)) return null;

  const p = await plan(msg, poaFiles);

  // Claim it before sending, so a restart or a second server can't send twice
  let record;
  try { record = await TitleRejection.create({ gmailId: id, subject, vins: p.vins, result: "working" }); }
  catch (e) { if (e.code === 11000) return null; throw e; }
  const done = (result, detail) => TitleRejection.updateOne({ _id: record._id }, { result, detail }).then(() => ({ subject, result, detail }));

  try {
    const thread = (await gmail.users.threads.get({ userId: "me", id: msg.threadId, format: "minimal" })).data;
    if ((thread.messages || []).some((m) => (m.labelIds || []).includes("SENT") && Number(m.internalDate) > Number(msg.internalDate)))
      return done("already replied", "you answered it yourself");

    let why = p.hold;
    // Rejected again after a POA already went out: another reply won't fix it
    if (!why && await TitleRejection.exists({ _id: { $ne: record._id }, result: "sent", vins: { $in: p.vins } }))
      why = "the POA was already sent for this VIN and it was rejected again";
    if (why) {
      await notifyMe(subject, why);
      return done("held", why);
    }

    await sendResubmit(msg, p);
    const names = p.poas.map((f) => f.name.trim()).join(", ");
    await Order.updateMany({ _id: { $in: p.orders.map((o) => o._id) } }, {
      $push: { timeline: { action: "Title Rejection Answered", details: `Shipper not last USPPI — replied PLEASE RESUBMIT with ${names} to ${p.to.join(", ")}`, createdAt: new Date() } },
    });
    return done("sent", `${names} → ${p.to.join(", ")}`);
  } catch (e) {
    await done("error", e.message);
    await notifyMe(subject, `something failed (${e.message}) — check Sent before replying`).catch(() => {});
    throw e;
  }
}

const health = require("./botHealth");
let running = false;
async function runTitleRejectionBot() {
  if (running) return;
  running = true;
  try {
    const gmail = readClient();
    const list = await gmail.users.messages.list({ userId: "me", q: QUERY, maxResults: 50 });
    const ids = (list.data.messages || []).map((m) => m.id);
    const known = new Set((await TitleRejection.find({ gmailId: { $in: ids } }).select("gmailId").lean()).map((r) => r.gmailId));
    const fresh = ids.filter((id) => !known.has(id));
    if (!fresh.length) return health.ok("title-rejection");
    const poaFiles = await listPoas();
    for (const id of fresh) {
      try {
        const r = await handle(gmail, id, poaFiles);
        if (r) console.log(`[title-rejection] ${r.result}: ${r.subject} — ${r.detail}`);
      } catch (e) { console.warn("[title-rejection] failed:", e.message); }
    }
    health.ok("title-rejection");
  } catch (e) {
    health.fail("title-rejection", e);
    console.warn("[title-rejection] scan failed:", e.message);
  } finally {
    running = false;
  }
}

function startTitleRejectionBot() {
  health.watch("title-rejection", "Title rejection bot", 5 * 60 * 1000);
  setTimeout(runTitleRejectionBot, 2 * 60 * 1000);
  setInterval(runTitleRejectionBot, 5 * 60 * 1000);
}

module.exports = { startTitleRejectionBot, runTitleRejectionBot, plan, matchPoa, listPoas, onlyUsppiReason, isRejection };
