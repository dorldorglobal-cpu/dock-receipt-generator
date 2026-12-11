// "Received with thanks" on the customer's own email once the pickup bot has added
// their car. Never to Copart, a no-reply address or ourselves. PICKUP_BOT_REPLY=off stops it.
const { getGmailAccessToken } = require("./gmail");

const NO_REPLY = /(^|[._+-])(no|do[._-]?not)[._-]?reply|mailer-daemon|postmaster|@([\w-]+\.)*copart\.com$/i;
const oneLine = (s) => String(s || "").replace(/[\r\n]+/g, " ").trim();
const addressOf = (s) => ((String(s).match(/<([^<>]+)>/) || [, String(s)])[1]).trim().toLowerCase();

/** → who to answer, or "" when no reply should go. email: { headers, from } */
function replyTo(email, self = process.env.GMAIL_USER || "dorldorglobal@gmail.com") {
  const header = (n) => (email.headers.find((h) => h.name.toLowerCase() === n) || {}).value || "";
  const from = addressOf(email.from);
  const to = addressOf(header("reply-to") || email.from);
  if (!to.includes("@") || from === self.toLowerCase() || [from, to].some((a) => NO_REPLY.test(a))) return "";
  return to;
}

/** Sends the reply in the same thread. → the address it went to, or "" if none was due */
async function sendReceived(email) {
  const to = replyTo(email);
  if (!to || process.env.PICKUP_BOT_REPLY === "off") return "";
  const header = (n) => oneLine((email.headers.find((h) => h.name.toLowerCase() === n) || {}).value);
  const subject = `Re: ${oneLine(email.subject).replace(/^(re\s*:\s*)+/i, "")}`;
  const messageId = header("message-id");
  const raw = Buffer.from([
    `From: Dor Ldor Global <${process.env.GMAIL_USER}>`,
    `To: ${oneLine(to)}`,
    `Subject: =?UTF-8?B?${Buffer.from(subject).toString("base64")}?=`,
    ...(messageId ? [`In-Reply-To: ${messageId}`, `References: ${[header("references"), messageId].filter(Boolean).join(" ")}`] : []),
    "MIME-Version: 1.0",
    'Content-Type: text/plain; charset="UTF-8"',
    "",
    "Received with thanks.\r\n\r\nDor Ldor Global",
  ].join("\r\n")).toString("base64url");
  const resp = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
    method: "POST",
    headers: { Authorization: `Bearer ${await getGmailAccessToken()}`, "Content-Type": "application/json" },
    body: JSON.stringify({ raw, ...(email.threadId ? { threadId: email.threadId } : {}) }),
  });
  if (!resp.ok) throw new Error((await resp.json().catch(() => ({}))).error?.message || `Gmail error ${resp.status}`);
  return to;
}

module.exports = { replyTo, sendReceived };
