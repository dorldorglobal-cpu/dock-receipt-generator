// Plain-text email with optional PDF attachments, sent through the Gmail API.
const { getGmailAccessToken } = require("./gmail");
const { b64lines } = require("./mime");

/** attachments: [{ filename, content }] — content is base64 */
async function sendEmail({ to, subject, body, attachments = [] }) {
  const boundary = "DDG_MAIL_" + Date.now();
  const lines = [
    `From: Dor Ldor Global <${process.env.GMAIL_USER}>`,
    `To: ${to}`,
    `Subject: =?UTF-8?B?${Buffer.from(subject).toString("base64")}?=`,
    `MIME-Version: 1.0`,
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    ``,
    `--${boundary}`,
    `Content-Type: text/plain; charset="UTF-8"`,
    ``,
    body,
    ``,
  ];
  for (const a of attachments) {
    const name = String(a.filename).replace(/["\r\n]/g, "");
    lines.push(`--${boundary}`, `Content-Type: application/pdf; name="${name}"`, `Content-Transfer-Encoding: base64`,
      `Content-Disposition: attachment; filename="${name}"`, ``, b64lines(a.content), ``);
  }
  lines.push(`--${boundary}--`);

  const resp = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
    method: "POST",
    headers: { Authorization: `Bearer ${await getGmailAccessToken()}`, "Content-Type": "application/json" },
    body: JSON.stringify({ raw: Buffer.from(lines.join("\r\n")).toString("base64url") }),
  });
  if (!resp.ok) throw new Error((await resp.json().catch(() => ({}))).error?.message || `Gmail error ${resp.status}`);
}

module.exports = { sendEmail };
