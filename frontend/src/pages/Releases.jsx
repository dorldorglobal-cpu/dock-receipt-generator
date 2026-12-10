import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import ReleasedOwedBanner from "../components/ReleasedOwed";

const API = import.meta.env.VITE_API_URL || "http://localhost:4000";
const fmt$ = (n) => "$" + Number(n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtDate = (d) => d ? new Date(d).toLocaleDateString("en-US", { timeZone: "America/New_York" }) : "";
// "11/17/2026 3:42 PM ET" — release request time, in Eastern
const fmtDateTime = (d) => d ? new Date(d).toLocaleString("en-US", { timeZone: "America/New_York", month: "numeric", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }).replace(",", "") + " ET" : "";

// Paid orders waiting on their shipping-line release. Sallaum: request it here (replies on the
// voyage's RELEASES thread). ACL: requested by the PAYMENT FOR RELEASE email. When the line's
// release email comes in, the server forwards it to the customer and the order goes Completed.
export default function Releases() {
  const [rows, setRows]       = useState(null);
  const [sentNotPaid, setSentNotPaid] = useState([]);
  const [error, setError]     = useState("");
  const [search, setSearch]   = useState("");
  const [sel, setSel]         = useState({});         // orderId -> true
  const [preview, setPreview] = useState(null);       // { voyage, ids, to, cc, subject, vins }
  const [busy, setBusy]       = useState("");
  const [msg, setMsg]         = useState("");
  const [scan, setScan]       = useState(null);
  const [resendVin, setResendVin] = useState("");

  const load = () => {
    setError("");
    fetch(`${API}/api/releases/pending`).then(r => r.json())
      .then(d => { if (d.error) setError(d.error); else { setRows(d.rows || []); setSentNotPaid(d.sentNotPaid || []); } })
      .catch(e => setError(e.message));
  };
  useEffect(() => { document.title = "Releases"; load(); }, []);

  const groups = useMemo(() => {
    const q = search.trim().toLowerCase();
    const map = new Map();
    for (const r of rows || []) {
      if (q && !`${r.refNumber} ${r.customerName} ${r.vehicle} ${r.vin} ${r.voyage} ${r.booking}`.toLowerCase().includes(q)) continue;
      const k = `${r.line}|${r.voyage}`;
      if (!map.has(k)) map.set(k, { line: r.line, voyage: r.voyage, rows: [] });
      map.get(k).rows.push(r);
    }
    const rank = (l) => l === "SALLAUM" ? 0 : l === "ACL" ? 1 : 2;
    return [...map.values()].sort((a, b) => rank(a.line) - rank(b.line) || a.voyage.localeCompare(b.voyage));
  }, [rows, search]);

  const askPreview = async (g) => {
    // Only ticked cars not already requested (ticks are shared with Send releases)
    const ids = g.rows.filter(r => sel[r._id] && !r.held).map(r => r._id);
    if (!ids.length) return;
    setBusy(g.voyage); setMsg("");
    try {
      const r = await fetch(`${API}/api/releases/sallaum-request`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ voyage: g.voyage, orderIds: ids, dryRun: true }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error);
      setPreview({ ...d, voyage: g.voyage, ids });
    } catch (e) { setMsg("❌ " + e.message); }
    setBusy("");
  };

  const send = async () => {
    setBusy("send");
    try {
      const r = await fetch(`${API}/api/releases/sallaum-request`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ voyage: preview.voyage, orderIds: preview.ids }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error);
      setMsg(`✅ Release request sent on "${preview.voyage} RELEASES" for ${d.vins.length} car${d.vins.length === 1 ? "" : "s"}`);
      setPreview(null); setSel({}); load();
    } catch (e) { setMsg("❌ " + e.message); }
    setBusy("");
  };

  const markSent = async (r) => {
    if (!window.confirm(`Mark #${r.refNumber}'s release as already sent to the customer? The order will be Completed.`)) return;
    await fetch(`${API}/api/releases/${r._id}/mark-sent`, { method: "POST" });
    load();
  };

  // Requested column: tick "Already requested" (asked the line another way), or untick it
  const setRequested = async (r, on) => {
    if (!on && !window.confirm(`Remove the "requested" mark from #${r.refNumber}?`)) return;
    try {
      const res = await fetch(`${API}/api/releases/${r._id}/requested`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ requested: on }),
      });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error || "Failed");
      setMsg(on ? `✅ #${r.refNumber} marked as already requested` : `#${r.refNumber} request mark removed`);
      load();
    } catch (e) { setMsg("❌ " + e.message); }
  };

  // Send the releases for every ticked car in a voyage group — one confirm, then one by one
  const sendMany = async (g) => {
    const rows = g.rows.filter(r => sel[r._id]);
    if (!rows.length) return;
    const unpaid = rows.filter(r => !r.invoicePaid);
    const lines = rows.map(r => `#${r.refNumber} ${r.customerName}${!r.invoicePaid ? `  ⚠ NOT PAID${r.balance ? ` (${fmt$(r.balance)} due)` : ""}` : ""}${!r.customerEmail ? "  ⚠ no email" : ""}`);
    if (!window.confirm(`Send ${rows.length} release(s) to the customers?\n\n${lines.join("\n")}${unpaid.length ? `\n\n${unpaid.length} not paid — they'll be sent anyway.` : ""}`)) return;
    setBusy(`send-${g.voyage}`); setMsg("");
    const ok = [], bad = [];
    for (const r of rows) {
      if (!r.customerEmail) { bad.push(`#${r.refNumber}: no customer email`); continue; }
      try {
        const res = await fetch(`${API}/api/releases/resend`, {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ vin: r.vin }),
        });
        const d = await res.json();
        if (!res.ok) throw new Error(d.error || "failed");
        ok.push(`#${d.orderRef || r.refNumber}`);
      } catch (e) { bad.push(`#${r.refNumber}: ${e.message}`); }
    }
    setMsg(`${ok.length ? `✅ Release sent for ${ok.join(", ")}` : ""}${bad.length ? `${ok.length ? " · " : ""}❌ ${bad.join("; ")}` : ""}`);
    setSel(s => { const n = { ...s }; rows.forEach(r => { delete n[r._id]; }); return n; });
    setBusy(""); load();
  };

  const resend = async (vinArg, row) => {
    const vin = String(typeof vinArg === "string" ? vinArg : resendVin).trim();
    const unpaidNote = row && !row.invoicePaid
      ? `#${row.refNumber}: invoice ${row.invoiceNumber || ""} is NOT paid${row.balance ? ` (${fmt$(row.balance)} due)` : ""}.\n\nSend the release to ${row.customerName} anyway?`
      : `Send the release for ${vin} to the customer now?`;
    if (typeof vinArg === "string" && !window.confirm(unpaidNote)) return;
    setBusy("resend"); setMsg("");
    try {
      const r = await fetch(`${API}/api/releases/resend`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ vin }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error);
      setMsg(`✅ #${d.orderRef}: release sent to ${d.to}${d.completed ? " · order Completed" : ""}`); load();
      setResendVin("");
    } catch (e) { setMsg("❌ " + e.message); }
    setBusy("");
  };

  const runScan = async () => {
    setBusy("scan"); setScan(null);
    try {
      const r = await fetch(`${API}/api/releases/scan`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ days: 3 }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error);
      setScan(d); load();
    } catch (e) { setScan([{ result: "error: " + e.message }]); }
    setBusy("");
  };

  // Catch-up: archive the release emails of everything already forwarded
  const archiveSent = async () => {
    setBusy("archive"); setMsg("");
    try {
      const r = await fetch(`${API}/api/releases/archive-sent`, { method: "POST" });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "Failed");
      setMsg(`✅ Archived ${d.archived} release email(s)${d.already ? ` · ${d.already} were already archived` : ""}${d.missing ? ` · ${d.missing} not found in Gmail` : ""}`);
    } catch (e) { setMsg("❌ " + e.message); }
    setBusy("");
  };

  const th = { textAlign: "left", padding: "8px 10px", fontSize: 11, fontWeight: 600, color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: "0.05em", borderBottom: "1px solid var(--border)" };
  const td = { padding: "9px 10px", fontSize: 13, borderBottom: "1px solid var(--border)", verticalAlign: "top" };
  const btn = (bg) => ({ background: bg, color: "#fff", border: "none", borderRadius: 6, padding: "6px 12px", fontSize: 13, fontWeight: 600, cursor: "pointer" });

  return (
    <div style={{ padding: "24px 28px", maxWidth: 1300 }}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 14, flexWrap: "wrap", marginBottom: 6 }}>
        <h1 style={{ margin: 0 }}>Releases</h1>
        <span style={{ color: "var(--text-secondary)", fontSize: 14 }}>
          {rows ? (rows.length ? `${rows.length} car${rows.length === 1 ? "" : "s"} waiting on a release` : "All caught up") : ""}
        </span>
      </div>
      <p style={{ margin: "0 0 16px", color: "var(--text-secondary)", fontSize: 13, maxWidth: 900 }}>
        Paid orders whose release hasn't gone to the customer yet, plus any added with a balance still owed. <strong>Sallaum:</strong> tick the cars and click
        Request releases. It replies on that voyage's RELEASES thread with "PLEASE RELEASE" and the last 6 of each VIN.
        {" "}<strong>ACL:</strong> the PAYMENT FOR RELEASE email is the request.
        When Sallaum's TELEX RELEASE or ACL's PRINT AT DESTINATION email arrives, the app forwards it to the
        customer's email on the order (checked every 15 minutes), and the order goes to <strong>Completed</strong>.
        {" "}If the invoice isn't paid yet, the release is <strong>held</strong> here and goes out by itself once the payment is recorded.
        To release early for a good customer, click <strong>Send release</strong>: it moves to <em>Sent, not paid yet</em> at the top.
        Dor Ldor Global Ghana releases always go out right away.
      </p>

      <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap", marginBottom: 16 }}>
        <input placeholder="Search order, customer, VIN, voyage…" value={search} onChange={e => setSearch(e.target.value)}
          style={{ fontSize: 13, padding: "6px 10px", minWidth: 280 }} />
        <button onClick={runScan} disabled={busy === "scan"} style={btn("#2563eb")}>
          {busy === "scan" ? "Checking inbox…" : "Check inbox for releases now"}
        </button>
        <button onClick={archiveSent} disabled={busy === "archive"} title="Mark read + archive the shipping line's release email for every release already sent to a customer"
          style={btn("#475569")}>
          {busy === "archive" ? "Archiving…" : "🗂 Archive sent releases"}
        </button>
        <span style={{ flex: 1 }} />
        <input placeholder="Full VIN to resend its release" value={resendVin} onChange={e => setResendVin(e.target.value.toUpperCase())}
          style={{ fontSize: 13, padding: "6px 10px", width: 230, fontFamily: "monospace" }} />
        <button onClick={() => resend()} disabled={busy === "resend" || resendVin.trim().length !== 17} style={{ ...btn("#6b7280"), opacity: resendVin.trim().length === 17 ? 1 : 0.5 }}>
          {busy === "resend" ? "Sending…" : "Resend release"}
        </button>
      </div>

      {msg && <div style={{ marginBottom: 12, fontSize: 13 }}>{msg}</div>}

      {scan && (
        <div style={{ border: "1px solid var(--border)", borderRadius: 8, padding: 12, marginBottom: 16, fontSize: 13 }}>
          <strong>Inbox check (last 3 days):</strong>{" "}
          {scan.length ? "" : "no release emails found."}
          {scan.map((s, i) => (
            <div key={i} style={{ marginTop: 4 }}>
              {s.orderRef ? `#${s.orderRef}` : s.vin || ""} {s.line ? `(${s.line})` : ""} — {s.result}{s.to ? ` → ${s.to}` : ""}{s.completed ? " · Completed" : ""}
            </div>
          ))}
        </div>
      )}

      {preview && (
        <div style={{ border: "2px solid #2563eb", borderRadius: 8, padding: 14, marginBottom: 16, fontSize: 13, background: "var(--bg-card, transparent)" }}>
          <div style={{ fontWeight: 700, marginBottom: 6 }}>Send this release request?</div>
          <div><strong>To:</strong> {preview.to}{preview.cc ? <> &nbsp; <strong>Cc:</strong> {preview.cc}</> : null}</div>
          <div><strong>Subject:</strong> {preview.subject}</div>
          <pre style={{ margin: "8px 0", fontFamily: "inherit", whiteSpace: "pre-wrap" }}>{"PLEASE RELEASE\n\n" + preview.vins.join("\n")}</pre>
          <div style={{ display: "flex", gap: 8 }}>
            <button onClick={send} disabled={busy === "send"} style={btn("#16a34a")}>{busy === "send" ? "Sending…" : "Send"}</button>
            <button onClick={() => setPreview(null)} style={btn("#6b7280")}>Cancel</button>
          </div>
        </div>
      )}

      {error && <div style={{ color: "#dc2626" }}>{error}</div>}
      {!rows && !error && <div>Loading…</div>}

      <ReleasedOwedBanner rows={sentNotPaid} link={false} />

      {sentNotPaid.length > 0 && (
        <div style={{ border: "3px solid #dc2626", borderRadius: 8, marginBottom: 24, overflow: "hidden" }}>
          <div style={{ padding: "10px 12px", background: "rgba(239,68,68,0.08)" }}>
            <strong style={{ color: "#dc2626", fontSize: 16 }}>Sent, not paid yet</strong>
            <span style={{ color: "var(--text-secondary)", fontSize: 13, marginLeft: 10 }}>
              Release already with the customer, invoice still open. Completed once the payment is recorded.
            </span>
          </div>
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead><tr>
              <th style={th}>Order</th><th style={th}>Customer</th><th style={th}>Vehicle</th>
              <th style={th}>Invoice</th><th style={th}>Due</th><th style={th}>Release sent</th>
            </tr></thead>
            <tbody>
              {sentNotPaid.map(r => (
                <tr key={r._id}>
                  <td style={td}><Link to={`/orders/${r._id}`}>#{r.refNumber}</Link></td>
                  <td style={td}>{r.customerName}</td>
                  <td style={td}>{r.vehicle}<div style={{ fontSize: 12, color: "var(--text-muted)", fontFamily: "monospace" }}>{r.last6}</div></td>
                  <td style={td}>{r.invoiceNumber || <span style={{ color: "var(--text-muted)" }}>no invoice</span>}</td>
                  <td style={{ ...td, color: "#dc2626", fontWeight: 600 }}>{r.balance != null ? fmt$(r.balance) : "—"}</td>
                  <td style={td}>{fmtDate(r.forwardedAt)}<div style={{ fontSize: 12, color: "var(--text-muted)" }}>{r.forwardedTo}</div></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {groups.map(g => {
        const key = `${g.line}|${g.voyage}`;
        const canRequest = g.line === "SALLAUM" && g.voyage;
        const selectable = true;   // every group can tick cars to Send releases together
        const picked = g.rows.filter(r => sel[r._id]).length;
        const toRequest = g.rows.filter(r => sel[r._id] && !r.held).length;
        return (
          <div key={key} style={{ border: "1px solid var(--border)", borderRadius: 8, marginBottom: 18, overflow: "hidden" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 12, padding: "10px 12px", background: "var(--bg-secondary, rgba(0,0,0,0.03))", flexWrap: "wrap" }}>
              <strong>{g.line || "No line"} · {g.voyage || "no voyage"}</strong>
              <span style={{ color: "var(--text-secondary)", fontSize: 13 }}>{g.rows.length} car{g.rows.length === 1 ? "" : "s"}</span>
              {canRequest && (
                <button onClick={() => askPreview(g)} disabled={!toRequest || busy === g.voyage} style={{ ...btn("#2563eb"), opacity: toRequest ? 1 : 0.5 }}
                  title="Asks Sallaum for the ticked cars whose release isn't in yet — cars already requested get asked again">
                  {busy === g.voyage ? "…" : `Request releases (${toRequest})`}
                </button>
              )}
              <button onClick={() => sendMany(g)} disabled={!picked || busy === `send-${g.voyage}`}
                title="Forward the line's release email to each ticked car's customer"
                style={{ ...btn("#16a34a"), opacity: picked ? 1 : 0.5 }}>
                {busy === `send-${g.voyage}` ? "Sending…" : `Send releases (${picked})`}
              </button>
              {g.line === "ACL" && <span style={{ fontSize: 12, color: "var(--text-muted)" }}>Requested with the ACL payment email</span>}
              {g.line !== "SALLAUM" && g.line !== "ACL" && <span style={{ fontSize: 12, color: "var(--text-muted)" }}>Container / other line: forward the release yourself, then mark it sent</span>}
            </div>
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead><tr>
                {selectable && <th style={{ ...th, width: 30 }}>
                  <input type="checkbox" checked={picked === g.rows.length}
                    onChange={e => setSel(s => { const n = { ...s }; g.rows.forEach(r => { n[r._id] = e.target.checked; }); return n; })} />
                </th>}
                <th style={th}>Order</th><th style={th}>Customer</th><th style={th}>Vehicle</th><th style={th}>Last 6</th>
                <th style={th}>Invoice</th><th style={th}>Requested</th><th style={th}></th>
              </tr></thead>
              <tbody>
                {g.rows.map(r => (
                  <tr key={r._id}>
                    {selectable && <td style={td}><input type="checkbox" checked={!!sel[r._id]} onChange={e => setSel(s => ({ ...s, [r._id]: e.target.checked }))} /></td>}
                    <td style={td}><Link to={`/orders/${r._id}`}>#{r.refNumber}</Link></td>
                    <td style={td}>{r.customerName}<div style={{ fontSize: 12, color: r.customerEmail ? "var(--text-muted)" : "#dc2626" }}>{r.customerEmail || "no email: the release can't be forwarded"}</div></td>
                    <td style={td}>{r.vehicle}</td>
                    <td style={{ ...td, fontFamily: "monospace" }}>{r.last6}</td>
                    <td style={td}>{r.invoiceNumber || <span style={{ color: "var(--text-muted)" }}>no invoice</span>}{r.invoicePaid
                      ? <div style={{ fontSize: 12, color: "#16a34a" }}>paid {fmtDate(r.paidAt)}</div>
                      : <div style={{ fontSize: 12, color: "#dc2626", fontWeight: 600 }}>not paid{r.balance ? ` · ${fmt$(r.balance)} due` : ""}</div>}</td>
                    <td style={td}>{r.held
                      ? <span style={{ fontSize: 12, fontWeight: 600, color: "#b45309", background: "rgba(245,158,11,0.15)", padding: "2px 7px", borderRadius: 5 }}>Release in · held: {r.heldReason}</span>
                      : r.requestedAt
                        ? <label title="Requested from the shipping line — untick to remove" style={{ cursor: "pointer", display: "inline-flex", gap: 6, alignItems: "flex-start" }}>
                            <input type="checkbox" checked onChange={() => setRequested(r, false)} style={{ marginTop: 2 }} />
                            <span><span style={{ fontSize: 12, fontWeight: 600, color: "#16a34a" }}>✓ Requested</span><div style={{ fontSize: 12 }}>{fmtDateTime(r.requestedAt)}</div>
                              {/* Requested but the line's release email isn't in the inbox yet */}
                              {(() => {
                                const days = Math.floor((Date.now() - new Date(r.requestedAt)) / 864e5);
                                const late = days >= 2;
                                return (
                                  <div title={r.missingAt ? `Send release found no release email on ${fmtDateTime(r.missingAt)}` : "The app checks the inbox every 15 minutes and sends it when it arrives"}
                                    style={{ marginTop: 3, fontSize: 11, fontWeight: 600, padding: "1px 6px", borderRadius: 4, display: "inline-block",
                                      color: late ? "#dc2626" : "#b45309", background: late ? "rgba(220,38,38,0.1)" : "rgba(245,158,11,0.14)" }}>
                                    ⏳ Release not in yet{days >= 1 ? ` · ${days} day${days === 1 ? "" : "s"}` : ""}{late ? " — follow up" : ""}
                                    {r.missingAt && <div style={{ fontWeight: 400 }}>not found when sent {fmtDateTime(r.missingAt)}</div>}
                                    {r.remindedAt && <div style={{ fontWeight: 400 }}>asked again {fmtDateTime(r.remindedAt)}</div>}
                                  </div>
                                );
                              })()}
                            </span>
                          </label>
                        : <label title="Tick if you already asked the shipping line for this release (email, portal, phone)" style={{ cursor: "pointer", display: "inline-flex", gap: 6, alignItems: "center", fontSize: 12, color: "var(--text-secondary)" }}>
                            <input type="checkbox" checked={false} onChange={() => setRequested(r, true)} />
                            Already requested
                          </label>}</td>
                    <td style={{ ...td, whiteSpace: "nowrap" }}>
                      <button onClick={() => resend(r.vin, r)} disabled={busy === "resend"} title="Forward the line's release email (if it has come in) to the customer" style={{ ...btn("#16a34a"), padding: "4px 10px", fontSize: 12, marginRight: 6 }}>Send release</button>
                      <button onClick={() => markSent(r)} style={{ ...btn("#6b7280"), padding: "4px 10px", fontSize: 12 }}>Already sent</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      })}

    </div>
  );
}
