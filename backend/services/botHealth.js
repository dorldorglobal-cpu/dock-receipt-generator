/**
 * Bot health alert: emails the office when a background job keeps failing or has
 * stopped running, and again when it recovers. Each job calls watch() when it
 * starts and ok() / fail() after each run.
 *
 * It can't see a job that was never started (switched off) or the whole server
 * being down. Runs on the live server only; BOT_HEALTH=off disables it,
 * ALERT_EMAIL changes who gets it.
 */
const { sendEmail } = require("../utils/sendEmail");

const MINUTE = 60000, HOUR = 60 * MINUTE;
const jobs = new Map();

function watch(key, label, everyMs, now = Date.now()) {
  // Daily jobs: one failed run matters, and a miss shows a couple of hours late
  const daily = everyMs >= 24 * HOUR;
  jobs.set(key, {
    label, fails: 0, lastError: "", lastOk: 0, since: now, alertedAt: 0,
    maxFails: daily ? 1 : 3,
    maxQuiet: daily ? everyMs + 2 * HOUR : Math.max(everyMs * 4, HOUR),
  });
}

function ok(key, now = Date.now()) {
  const j = jobs.get(key);
  if (j) Object.assign(j, { fails: 0, lastError: "", lastOk: now });
}

function fail(key, err) {
  const j = jobs.get(key);
  if (!j) return;
  j.fails++;
  j.lastError = String(err?.message || err).slice(0, 300);
}

const when = (t) => t ? new Date(t).toLocaleString("en-US", { timeZone: "America/New_York" }) + " ET" : "not since the server started";

function problemOf(j, now) {
  if (j.fails >= j.maxFails) return `failed ${j.fails} time(s) in a row: ${j.lastError}`;
  if (now - (j.lastOk || j.since) > j.maxQuiet) return `has stopped running${j.lastError ? ` (last error: ${j.lastError})` : ""}`;
  return "";
}

// SMTP uses a different sign-in, so it can still get the alert out when Gmail's token is the problem
async function alertOffice(subject, body) {
  const to = process.env.ALERT_EMAIL || process.env.GMAIL_USER;
  try { await sendEmail({ to, subject, body }); }
  catch (e) {
    const smtp = require("nodemailer").createTransport({ host: "smtp.gmail.com", port: 587, family: 4, secure: false,
      auth: { user: process.env.GMAIL_USER, pass: process.env.GMAIL_PASS } });
    await smtp.sendMail({ from: process.env.GMAIL_USER, to, subject, text: `${body}\n\n(Gmail sending also failed: ${e.message})` });
  }
}

async function check(send = alertOffice, now = Date.now()) {
  const bad = [], fixed = [];
  for (const j of jobs.values()) {
    const problem = problemOf(j, now);
    if (problem) {
      if (now - j.alertedAt >= 24 * HOUR) bad.push({ j, line: `- ${j.label} ${problem}\n  Last good run: ${when(j.lastOk)}` });
    }
    // "Recovered" needs a good run after the alert, not just a broken failure streak
    else if (j.alertedAt && j.lastOk > j.alertedAt) fixed.push(j);
  }
  if (bad.length) {
    await send(`[BOT ALERT] ${bad.map(b => b.j.label).join(", ")} not working`,
      `These need attention:\n\n${bad.map(b => b.line).join("\n\n")}\n\nYou'll get this again in 24 hours if it's still broken.`);
    for (const b of bad) b.j.alertedAt = now;
  }
  if (fixed.length) {
    await send(`[BOT OK] ${fixed.map(j => j.label).join(", ")} working again`, fixed.map(j => `- ${j.label} is running normally again.`).join("\n"));
    for (const j of fixed) j.alertedAt = 0;
  }
  return { bad: bad.length, fixed: fixed.length };
}

function startBotHealth() {
  if (!process.env.RENDER || process.env.BOT_HEALTH === "off") return;
  setInterval(() => check().catch(e => console.error("[bot-health] could not send the alert:", e.message)), 10 * MINUTE);
  console.log(`[bot-health] Watching ${jobs.size} job(s)`);
}

module.exports = { watch, ok, fail, check, startBotHealth };
