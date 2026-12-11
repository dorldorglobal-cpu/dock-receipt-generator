// A one-page-or-more PDF copy of a pickup email (what Eli does by hand with "print to PDF"),
// filed on the order under the Email document slot.
const PDFDocument = require("pdfkit");

function emailPdf(email) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "LETTER", margin: 54 });
    const chunks = [];
    doc.on("data", (c) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    const header = (name) => ((email.headers || []).find((h) => h.name.toLowerCase() === name) || {}).value || "";
    doc.font("Helvetica-Bold").fontSize(15).text(email.subject || "(no subject)").moveDown(0.6);
    const rows = [
      ["From", email.from], ["To", header("to")], ["Cc", header("cc")],
      ["Date", email.received ? new Date(email.received).toLocaleString("en-US", { timeZone: "America/New_York", dateStyle: "full", timeStyle: "short" }) + " ET" : header("date")],
      ["Attachments", (email.pdfs || []).map((p) => p.filename).join(", ")],
    ].filter(([, v]) => v);
    for (const [k, v] of rows) doc.font("Helvetica-Bold").fontSize(10).text(`${k}: `, { continued: true }).font("Helvetica").text(v);
    doc.moveDown(0.5).moveTo(54, doc.y).lineTo(558, doc.y).strokeColor("#999").stroke().moveDown(0.8);
    doc.font("Helvetica").fontSize(10.5).text(String(email.body || "").replace(/\r/g, "").trim() || "(no text)");
    doc.end();
  });
}

module.exports = { emailPdf };
