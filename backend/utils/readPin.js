// The gate / pickup PIN as the office writes it: "Gate pass pin: 28802", "PICK UP PIN: A23F".
// Only the new text of a reply is read, not the quoted email under it.
function readPin(text) {
  const top = String(text || "").split(/\n\s*(?:From:|-{2,}\s*On |On [^\n]+wrote:|>)/i)[0];
  for (const m of top.matchAll(/\bPIN\b\s*(?:NUMBER|NO\.?|#|IS)?\s*[:#=\-]*\s*([A-Z0-9]{4,6})\b/gi)) {
    if (/\d/.test(m[1]) || /^[A-F]{4}$/i.test(m[1])) return m[1].toUpperCase();
  }
  // "Gate pass ::: 9AD6": letters allowed as long as there's a digit
  const pass = top.match(/\bGATE\s*PASS\s*(?:NUMBER|NO\.?|#)?\s*[:#=\-]*\s*([A-Z0-9]{4,6})\b/i);
  return pass && /\d/.test(pass[1]) ? pass[1].toUpperCase() : "";
}
module.exports = { readPin };
