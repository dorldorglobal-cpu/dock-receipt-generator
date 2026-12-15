import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";

const API = import.meta.env.VITE_API_URL || "http://localhost:4000";
const PAY_METHODS = ["Zelle", "Bank ACH", "Wire", "Check", "Cash", "Other"];

const fmt$ = (n) => "$" + Number(n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtDate = (d) => d ? new Date(d).toLocaleDateString("en-US", { month: "short", day: "numeric" }) : "—";
const daysSince = (d) => d ? Math.max(0, Math.floor((Date.now() - new Date(d)) / 86400000)) : null;
const todayISO = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

/**
 * "Truckers to Pay" — every unpaid / partly paid Towing / Transport bill,
 * grouped by trucker, with tick-to-pay. Replaces the hand-written list of
 * units owed to each transporter.
 */
export default function TruckersToPay({ onClose, onPaid }) {
  const [rows, setRows]         = useState([]);
  const [loading, setLoading]   = useState(true);
  const [filter, setFilter]     = useState("");
  const [picked, setPicked]     = useState({});   // bill _id → true
  const [payDate, setPayDate]   = useState(todayISO());
  const [method, setMethod]     = useState("Zelle");
  const [proof, setProof]       = useState(null);
  const [proofDrag, setProofDrag] = useState(false);
  const [paying, setPaying]     = useState(false);
  const [msg, setMsg]           = useState("");
  const [emailOn, setEmailOn]   = useState(true);  // email each paid trucker a receipt
  const [emails, setEmails]     = useState({});    // trucker name → email (from their vendor record, editable)

  // Payment note on one bill (e.g. "pay to driver's personal account …"); blank clears it
  const editPayNote = async (b) => {
    const v = window.prompt(`Payment note for #${b.orderRef || ""} (${b.vendor}) — blank to clear:`, b.payNote || "");
    if (v === null) return;
    try {
      const r = await fetch(`${API}/api/expenses/${b._id}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ payNote: v }),
      });
      if (!r.ok) throw new Error((await r.json()).error || "Failed");
      setRows(rs => rs.map(x => x._id === b._id ? { ...x, payNote: v.trim() } : x));
    } catch (e) { window.alert("Couldn't save the note: " + e.message); }
  };

  const load = async () => {
    setLoading(true);
    try {
      const data = await (await fetch(`${API}/api/expenses/to-pay`)).json();
      const list = Array.isArray(data) ? data : [];
      setRows(list);
      // Ticks are saved on the bill (set when the dispatch bill is created), so they stick until paid
      setPicked(Object.fromEntries(list.filter(r => r.toPay).map(r => [r._id, true])));
    } catch { setRows([]); }
    setLoading(false);
  };
  useEffect(() => { load(); }, []);

  // Add an ACL / loader bill to the list by hand (otherwise it's added once the customer pays)
  const [addOpen, setAddOpen] = useState(false);
  const [avail, setAvail]     = useState([]);
  const [addQ, setAddQ]       = useState("");
  const openAdd = async () => {
    const next = !addOpen;
    setAddOpen(next);
    if (!next) return;
    try { const d = await (await fetch(`${API}/api/expenses/to-pay/available`)).json(); setAvail(Array.isArray(d) ? d : []); }
    catch { setAvail([]); }
  };
  const addBill = async (b) => {
    try {
      const r = await fetch(`${API}/api/expenses/to-pay`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids: [b._id], toPay: true }),
      });
      if (!r.ok) throw new Error("Failed");
      setAvail(a => a.filter(x => x._id !== b._id));
      await load();
    } catch (e) { setMsg("❌ Couldn't add that bill: " + e.message); }
  };

  useEffect(() => {
    const h = (e) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [onClose]);

  // Group by trucker (case/space-insensitive), longest-waiting trucker first
  const groups = useMemo(() => {
    const f = filter.trim().toLowerCase();
    const shown = !f ? rows : rows.filter(r =>
      [r.vendor, r.orderRef, r.vin, r.vehicle, r.pickup, r.invoiceNumber].some(v => (v || "").toLowerCase().includes(f)));
    const map = new Map();
    for (const r of shown) {
      const key = r.vendor.toLowerCase().replace(/\s+/g, " ").trim();
      if (!map.has(key)) map.set(key, { vendor: r.vendor, bills: [] });
      map.get(key).bills.push(r);
    }
    return [...map.values()]
      .map(g => ({ ...g, owed: g.bills.reduce((s, b) => s + b.owed, 0), oldest: g.bills[0]?.date }))
      .sort((a, b) => new Date(a.oldest || 0) - new Date(b.oldest || 0));
  }, [rows, filter]);

  const flaggedCount = rows.filter(r => (r.flags || []).length).length;
  const totalOwed  = groups.reduce((s, g) => s + g.owed, 0);
  const unitCount  = groups.reduce((s, g) => s + g.bills.length, 0);
  const pickedRows = rows.filter(r => picked[r._id]);
  const pickedSum  = pickedRows.reduce((s, r) => s + r.owed, 0);
  const pickedVendors = new Set(pickedRows.map(r => r.vendor.toLowerCase().trim()));

  // Truckers being paid, one entry each (name as on the bills)
  const pickedTruckers = [...new Map(pickedRows.map(r => [r.vendor.toLowerCase().trim(), r.vendor])).values()];
  useEffect(() => {
    const missing = pickedTruckers.filter(n => !(n in emails));
    if (!missing.length) return;
    fetch(`${API}/api/expenses/vendor-emails?names=${encodeURIComponent(missing.join("|"))}`)
      .then(r => r.json()).then(d => setEmails(e => ({ ...Object.fromEntries(missing.map(n => [n, ""])), ...d, ...e })))
      .catch(() => {});
  }, [pickedTruckers.join("|")]);
  const toEmail = pickedTruckers.filter(n => (emails[n] || "").includes("@"));

  const setTicks = (ids, on) => {
    setPicked(p => { const n = { ...p }; for (const id of ids) n[id] = on; return n; });
    fetch(`${API}/api/expenses/to-pay`, {
      method: "PATCH", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids, toPay: on }),
    }).catch(() => setMsg("❌ Couldn't save that tick — refresh and try again"));
  };
  const toggle      = (id) => setTicks([id], !picked[id]);
  const toggleGroup = (g) => setTicks(g.bills.map(b => b._id), !g.bills.every(b => picked[b._id]));

  const paySelected = async () => {
    if (!pickedRows.length) return;
    const risky = pickedRows.filter(r => (r.flags || []).some(f => f.level === "stop"));
    const riskNote = risky.length ? `⚠️ ${risky.length} ticked bill${risky.length === 1 ? " looks" : "s look"} wrong:\n` +
      risky.map(r => `• ${r.vendor} #${r.orderRef || "—"} ${fmt$(r.owed)} — ${r.flags.filter(f => f.level === "stop").map(f => f.text).join("; ")}`).join("\n") + "\n\n" : "";
    const emailNote = emailOn && toEmail.length ? `\n\nAnd email a receipt to ${toEmail.length} vendor${toEmail.length === 1 ? "" : "s"}: ${toEmail.join(", ")}.` : "";
    if (!window.confirm(`${riskNote}Mark ${pickedRows.length} unit${pickedRows.length === 1 ? "" : "s"} paid — ${fmt$(pickedSum)} by ${method} on ${payDate}?${emailNote}`)) return;
    setPaying(true); setMsg("");
    try {
      const fd = new FormData();
      fd.append("ids", JSON.stringify(pickedRows.map(r => r._id)));
      fd.append("paidDate", payDate);
      fd.append("paymentMethod", method);
      fd.append("action", "pay");
      // Pay what's still owed on each — a partly paid bill only gets its balance
      fd.append("amountOverrides", JSON.stringify(Object.fromEntries(pickedRows.map(r => [r._id, r.owed]))));
      if (proof) fd.append("proof", proof);
      const res = await fetch(`${API}/api/expenses/bulk-pay`, { method: "POST", body: fd });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Payment failed");
      let emailed = "";
      if (emailOn && toEmail.length) {
        // The server gives each trucker their own copy of the bank proof, redacted to just their payment
        const attachProof = !!proof;
        const rfd = new FormData();
        rfd.append("payload", JSON.stringify({
          paidDate: payDate, method, attachProof,
          vendors: toEmail.map(n => ({ vendor: n, email: emails[n],
            lines: pickedRows.filter(r => r.vendor.toLowerCase().trim() === n.toLowerCase().trim())
              .map(r => ({ orderRef: r.orderRef, vehicle: r.vehicle, vin: r.vin, amount: r.owed })) })),
        }));
        if (attachProof) rfd.append("proof", proof);
        try {
          const rr = await (await fetch(`${API}/api/expenses/send-payment-receipts`, { method: "POST", body: rfd })).json();
          const ok = (rr.results || []).filter(x => x.sent).length;
          const bad = (rr.results || []).filter(x => !x.sent);
          emailed = ` · ✉️ receipt emailed to ${ok} vendor${ok === 1 ? "" : "s"}${bad.length ? ` (failed: ${bad.map(x => x.vendor).join(", ")})` : ""}`;
        } catch { emailed = " · ⚠️ receipts couldn't be emailed"; }
      }
      const noEmail = emailOn ? pickedTruckers.length - toEmail.length : 0;
      setMsg(`✅ Paid ${pickedRows.length} unit${pickedRows.length === 1 ? "" : "s"} — ${fmt$(pickedSum)} by ${method}${emailed}${noEmail ? ` · ${noEmail} with no email` : ""}`);
      setPicked({}); setProof(null);
      await load();
      onPaid?.();
    } catch (e) { setMsg("❌ " + e.message); }
    setPaying(false);
  };

  const printList = () => {
    const w = window.open("", "_blank");
    if (!w) return;
    // Only the ticked units — the printout is the payment run, not the whole list
    // (all ticked units, even ones a search is currently hiding)
    const byVendor = new Map();
    for (const r of pickedRows) {
      const key = r.vendor.toLowerCase().replace(/\s+/g, " ").trim();
      if (!byVendor.has(key)) byVendor.set(key, { vendor: r.vendor, accountName: /[a-z0-9]/i.test(r.accountName || "") ? r.accountName : "", bills: [] });
      byVendor.get(key).bills.push(r);
    }
    const ticked = [...byVendor.values()].map(g => ({ ...g, owed: g.bills.reduce((s, b) => s + b.owed, 0) }));
    const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
    // Name on the bank account next to the vendor — highlighted when it's not the same name
    const acct = (g) => !g.accountName ? ` <span class="acct none">(no account name on file)</span>`
      : ` <span class="acct${norm(g.accountName) === norm(g.vendor) ? "" : " diff"}">· Acct: ${esc(g.accountName)}</span>`;
    const body = ticked.map(g => `
      <h3>${esc(g.vendor)}${acct(g)} — ${esc(fmt$(g.owed))} <span>(${g.bills.length} unit${g.bills.length === 1 ? "" : "s"})</span>${
        g.bills.filter(b => b.payNote).map(b => ` <em class="pn">📝 ${g.bills.length > 1 ? `#${esc(b.orderRef)}: ` : ""}${esc(b.payNote)}</em>`).join("")}</h3>
      <table><tr><th></th><th>Order</th><th>Vehicle</th><th>VIN</th><th>${g.bills.every(b => b.category !== "Towing / Transport") ? "Booking" : "Pickup"}</th><th>Billed</th><th>Owed</th></tr>
      ${g.bills.map(b => `<tr><td>☐</td><td>${esc(b.orderRef)}</td><td>${esc(b.vehicle)}</td><td>${esc(b.vin.slice(-6))}</td>
        <td>${esc(b.category !== "Towing / Transport" ? (b.booking || "—") : b.pickup)}</td><td>${esc(fmtDate(b.date))}</td><td>${esc(fmt$(b.owed))}${b.status === "partial" ? " (bal.)" : ""}</td></tr>`).join("")}
      </table>`).join("");
    const units = ticked.reduce((s, g) => s + g.bills.length, 0);
    const total = ticked.reduce((s, g) => s + g.owed, 0);
    w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Vendors to Pay</title><style>
      body{font-family:Arial,sans-serif;font-size:12px;margin:24px;color:#111}h1{font-size:18px;margin:0 0 4px}
      h3{font-size:14px;margin:18px 0 4px}h3 span{font-weight:normal;color:#555}h3 span.acct{color:#111}h3 span.acct.diff{color:#b91c1c;font-weight:bold}h3 span.acct.none{color:#999;font-size:11px}h3 em.pn{font-style:normal;color:#b45309;margin-left:10px;background:#fef3c7;padding:1px 6px;border-radius:4px}table{border-collapse:collapse;width:100%}
      th,td{border-bottom:1px solid #ddd;padding:4px 6px;text-align:left}th{font-size:11px;color:#555}</style></head><body>
      <h1>Vendors to Pay</h1><div>${esc(new Date().toLocaleDateString())} · ${units} unit${units === 1 ? "" : "s"} · ${ticked.length} vendor${ticked.length === 1 ? "" : "s"} · <strong>${esc(fmt$(total))}</strong></div>${body}
      <script>window.onload=()=>window.print()</script></body></html>`);
    w.document.close();
  };

  const inp = { background: "var(--bg-base)", border: "1px solid var(--border)", borderRadius: 7, padding: "7px 10px", color: "var(--text-primary)", fontSize: 13 };
  const th  = { padding: "6px 8px", fontSize: 11, color: "var(--text-muted)", fontWeight: 600, textAlign: "left", whiteSpace: "nowrap" };
  const td  = { padding: "7px 8px", fontSize: 13, color: "var(--text-primary)", borderTop: "1px solid var(--border-muted)" };

  return (
    <div onClick={onClose} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.6)", zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
      <div onClick={e => e.stopPropagation()}
        // A file dropped anywhere on the list is the payment proof (and never opens in the tab)
        onDragOver={e => e.preventDefault()}
        onDrop={e => { e.preventDefault(); setProofDrag(false); const f = e.dataTransfer.files[0]; if (f) setProof(f); }}
        style={{ background: "var(--bg-panel)", border: "1px solid var(--border)", borderRadius: 14, width: "100%", maxWidth: 980, maxHeight: "92vh", display: "flex", flexDirection: "column" }}>

        {/* Header */}
        <div style={{ padding: "18px 22px", borderBottom: "1px solid var(--border)", display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
          <div style={{ flex: 1, minWidth: 200 }}>
            <h2 style={{ margin: 0, fontSize: 18 }}>🚚 Vendors to Pay</h2>
            <div style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 2 }}>
              {loading ? "Loading…" : `${unitCount} unit${unitCount === 1 ? "" : "s"} · ${groups.length} vendor${groups.length === 1 ? "" : "s"} · `}
              {!loading && <strong style={{ color: "#f87171" }}>{fmt$(totalOwed)} owed</strong>}
              {!loading && flaggedCount > 0 && <span style={{ marginLeft: 8, color: "#b45309", fontWeight: 600 }}>· ⚠️ {flaggedCount} bill{flaggedCount === 1 ? "" : "s"} to check before paying</span>}
            </div>
          </div>
          <input value={filter} onChange={e => setFilter(e.target.value)} placeholder="Search vendor, order #, VIN…" style={{ ...inp, width: 220 }} />
          <button onClick={printList} disabled={!pickedRows.length} title={pickedRows.length ? "Print the ticked units" : "Tick the units to print"}
            style={{ ...inp, cursor: pickedRows.length ? "pointer" : "not-allowed", fontWeight: 600, opacity: pickedRows.length ? 1 : 0.5 }}>
            🖨 Print{pickedRows.length ? ` ${pickedRows.length} ticked` : ""}
          </button>
          <button onClick={openAdd} title="Put an unpaid ACL or loader bill on this list now, before the customer pays"
            style={{ ...inp, cursor: "pointer", fontWeight: 600 }}>➕ Add ACL bill</button>
          <button onClick={onClose} style={{ background: "none", border: "none", color: "var(--text-secondary)", fontSize: 20, cursor: "pointer" }}>✕</button>
        </div>

        {addOpen && (
          <div style={{ padding: "10px 22px", borderBottom: "1px solid var(--border)", background: "var(--bg-elevated)" }}>
            <input value={addQ} onChange={e => setAddQ(e.target.value)} placeholder="Search order #, vendor, invoice #…" style={{ ...inp, width: 260, marginBottom: 6 }} />
            <div style={{ maxHeight: 180, overflowY: "auto" }}>
              {avail.filter(b => !addQ.trim() || [b.vendor, b.orderRef, b.invoiceNumber].some(v => (v || "").toLowerCase().includes(addQ.trim().toLowerCase()))).map(b => (
                <div key={b._id} onClick={() => addBill(b)} style={{ display: "flex", gap: 12, padding: "5px 6px", cursor: "pointer", fontSize: 13, borderTop: "1px solid var(--border-muted)" }}>
                  <strong style={{ minWidth: 70 }}>{b.orderRef || "—"}</strong>
                  <span style={{ flex: 1 }}>{b.vendor} <span style={{ color: "var(--text-muted)", fontSize: 11 }}>{b.category}{b.invoiceNumber ? ` · ${b.invoiceNumber}` : ""}</span></span>
                  <span style={{ fontWeight: 600 }}>{fmt$(b.owed)}</span>
                  <span style={{ color: "#059669", fontWeight: 600 }}>+ add</span>
                </div>
              ))}
              {!avail.length && <div style={{ fontSize: 12, color: "var(--text-muted)" }}>No unpaid ACL or loader bills waiting to be added. Enter the bill first (Expenses → ⚓ ACL / Grimaldi), then it shows here.</div>}
            </div>
          </div>
        )}

        {/* List */}
        <div style={{ overflowY: "auto", padding: "8px 22px 16px", flex: 1 }}>
          {!loading && !groups.length && (
            <div style={{ padding: 40, textAlign: "center", color: "var(--text-muted)" }}>
              {filter ? "No units match that search." : "Nothing owed to vendors right now. 🎉"}
            </div>
          )}
          {groups.map(g => {
            const allPicked = g.bills.every(b => picked[b._id]);
            return (
              <div key={g.vendor} style={{ marginTop: 14, border: "1px solid var(--border)", borderRadius: 10, overflow: "hidden" }}>
                <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "9px 12px", background: "var(--bg-elevated)" }}>
                  <input type="checkbox" checked={allPicked} onChange={() => toggleGroup(g)} title="Select all units for this vendor" />
                  <span style={{ flex: 1, display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <strong style={{ fontSize: 14 }}>{g.vendor}</strong>
                    {(() => {
                      const an = g.bills.map(b => b.accountName).find(a => /[a-z0-9]/i.test(a || ""));
                      if (!an) return null;
                      const n = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
                      const diff = n(an) !== n(g.vendor);
                      return (
                        <span title="Name on their bank account" style={{ fontSize: 12, fontWeight: diff ? 700 : 500, padding: "2px 8px", borderRadius: 4,
                          background: diff ? "rgba(220,38,38,0.12)" : "transparent", color: diff ? "#dc2626" : "var(--text-muted)" }}>
                          🏦 Acct: {an}
                        </span>
                      );
                    })()}
                    {g.bills.filter(b => b.payNote).map(b => (
                      <span key={b._id} style={{ fontSize: 12, fontWeight: 600, padding: "2px 8px", borderRadius: 4, background: "rgba(245,158,11,0.16)", color: "#b45309" }}>
                        📝 {g.bills.length > 1 ? `#${b.orderRef}: ` : ""}{b.payNote}
                      </span>
                    ))}
                  </span>
                  <span style={{ fontSize: 12, color: "var(--text-muted)" }}>{g.bills.length} unit{g.bills.length === 1 ? "" : "s"}</span>
                  <strong style={{ color: "#f87171", minWidth: 90, textAlign: "right" }}>{fmt$(g.owed)}</strong>
                </div>
                <table style={{ width: "100%", borderCollapse: "collapse" }}>
                  <thead>
                    <tr><th style={{ ...th, width: 28 }}></th><th style={th}>Order</th><th style={th}>Vehicle</th><th style={th}>VIN</th>
                      <th style={th}>{g.bills.every(b => b.category !== "Towing / Transport") ? "Booking" : "Pickup"}</th><th style={th}>Billed</th><th style={{ ...th, textAlign: "right" }}>Owed</th></tr>
                  </thead>
                  <tbody>
                    {g.bills.map(b => {
                      const days = daysSince(b.date);
                      return (
                        <tr key={b._id} onClick={() => toggle(b._id)} style={{ cursor: "pointer", background: picked[b._id] ? "rgba(52,211,153,0.07)" : "transparent" }}>
                          <td style={td}><input type="checkbox" checked={!!picked[b._id]} onChange={() => toggle(b._id)} onClick={e => e.stopPropagation()} /></td>
                          <td style={td} onClick={e => e.stopPropagation()}>
                            {b.orderId ? <Link to={`/orders/${b.orderId}`} style={{ fontWeight: 600 }}>{b.orderRef || "—"}</Link> : (b.orderRef || "—")}
                          </td>
                          <td style={td}>{b.vehicle || <span style={{ color: "var(--text-muted)" }}>{b.description.slice(0, 40) || "—"}</span>}
                            {b.category && b.category !== "Towing / Transport" && (
                              <span title="Not a towing bill — listed so this vendor's whole balance shows"
                                style={{ marginLeft: 6, fontSize: 10, fontWeight: 600, padding: "1px 6px", borderRadius: 4, background: "rgba(124,58,237,0.12)", color: "#7c3aed", whiteSpace: "nowrap" }}>
                                {b.category}
                              </span>
                            )}
                            <button onClick={e => { e.stopPropagation(); editPayNote(b); }}
                              title="Payment note — e.g. pay the driver's personal account (shows next to the trucker's name)"
                              style={{ marginLeft: 6, fontSize: 11, padding: "1px 7px", borderRadius: 4, border: "1px solid var(--border)", background: "transparent", color: "var(--text-secondary)", cursor: "pointer" }}>
                              {b.payNote ? "✏️ edit note" : "📝 note"}
                            </button>
                            {(b.flags || []).map((f, i) => (
                              <div key={i} style={{ marginTop: 3, fontSize: 11, fontWeight: 600, padding: "2px 6px", borderRadius: 4, display: "inline-block", marginRight: 4,
                                background: f.level === "stop" ? "rgba(239,68,68,0.14)" : "rgba(245,158,11,0.14)", color: f.level === "stop" ? "#dc2626" : "#b45309" }}>
                                {f.level === "stop" ? "⛔" : "⚠️"} {f.text}
                              </div>
                            ))}</td>
                          <td style={{ ...td, fontFamily: "monospace", fontSize: 12 }}>{b.vin ? b.vin.slice(-6) : "—"}</td>
                          <td style={{ ...td, color: "var(--text-secondary)", fontSize: 12 }}>{(b.category !== "Towing / Transport" ? b.booking : b.pickup) || "—"}</td>
                          <td style={{ ...td, fontSize: 12, whiteSpace: "nowrap" }}>
                            {fmtDate(b.date)}
                            {days != null && <span style={{ marginLeft: 6, color: days > 14 ? "#f87171" : days > 7 ? "#fbbf24" : "var(--text-muted)" }}>{days}d</span>}
                          </td>
                          <td style={{ ...td, textAlign: "right", fontWeight: 600, whiteSpace: "nowrap" }}>
                            {fmt$(b.owed)}
                            {b.status === "partial" && <div style={{ fontSize: 10, color: "#f97316", fontWeight: 500 }}>left of {fmt$(b.amount)} bill</div>}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            );
          })}
        </div>

        {/* Email receipts to the truckers being paid */}
        {pickedTruckers.length > 0 && (
          <div style={{ padding: "8px 22px", borderTop: "1px solid var(--border)", fontSize: 12 }}>
            <label style={{ display: "flex", alignItems: "center", gap: 6, fontWeight: 600, cursor: "pointer", marginBottom: emailOn ? 6 : 0 }}>
              <input type="checkbox" checked={emailOn} onChange={e => setEmailOn(e.target.checked)} />
              ✉️ Email each vendor a payment receipt
              {emailOn && proof && <span style={{ fontWeight: 400, color: "var(--text-muted)" }}> — each gets the proof showing only their payment</span>}
              {emailOn && proof && pickedTruckers.length > 1 && <span style={{ fontWeight: 400, color: "#b45309" }}> — proof not attached (it covers several vendors)</span>}
            </label>
            {emailOn && (
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(320px, 1fr))", gap: "4px 14px" }}>
                {pickedTruckers.map(n => (
                  <div key={n} style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <span style={{ flex: "0 0 140px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={n}>{n}</span>
                    <input value={emails[n] ?? ""} onChange={e => setEmails(m => ({ ...m, [n]: e.target.value }))}
                      placeholder={n in emails ? "no email — type one to send" : "looking up…"}
                      style={{ ...inp, flex: 1, padding: "4px 8px", fontSize: 12, borderColor: (emails[n] || "").includes("@") ? "var(--border)" : "#f59e0b" }} />
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Pay bar */}
        <div style={{ padding: "12px 22px", borderTop: "1px solid var(--border)", display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <div style={{ flex: 1, minWidth: 180, fontSize: 13 }}>
            {pickedRows.length
              ? <>Selected <strong>{pickedRows.length}</strong> unit{pickedRows.length === 1 ? "" : "s"} · <strong style={{ color: "#34d399" }}>{fmt$(pickedSum)}</strong>
                  {pickedVendors.size > 1 && <span style={{ color: "#fbbf24" }}> · {pickedVendors.size} vendors</span>}</>
              : <span style={{ color: "var(--text-muted)" }}>Tick the units you're paying</span>}
            {msg && <div style={{ fontSize: 12, marginTop: 2 }}>{msg}</div>}
          </div>
          <input type="date" value={payDate} onChange={e => setPayDate(e.target.value)} style={inp} />
          <select value={method} onChange={e => setMethod(e.target.value)} style={inp}>
            {PAY_METHODS.map(m => <option key={m}>{m}</option>)}
          </select>
          <label title={proof ? proof.name : "Drop the payment proof here, or click to pick a file"}
            onDragOver={e => { e.preventDefault(); setProofDrag(true); }}
            onDragLeave={() => setProofDrag(false)}
            onDrop={e => { e.preventDefault(); setProofDrag(false); const f = e.dataTransfer.files[0]; if (f) setProof(f); }}
            style={{ ...inp, cursor: "pointer", borderStyle: "dashed", borderWidth: 2, display: "flex", alignItems: "center", gap: 6,
              borderColor: proofDrag || proof ? "#34d399" : "var(--border)", background: proofDrag ? "rgba(52,211,153,0.12)" : inp.background,
              color: proof ? "var(--text-primary)" : "var(--text-secondary)", minWidth: 170, maxWidth: 220 }}>
            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", flex: 1 }}>
              {proofDrag ? "📥 Drop it here" : proof ? `📎 ${proof.name}` : "📎 Drop proof or click"}
            </span>
            {proof && <span onClick={e => { e.preventDefault(); setProof(null); }} title="Remove" style={{ color: "#f87171", fontWeight: 700 }}>✕</span>}
            <input type="file" accept="image/*,application/pdf" style={{ display: "none" }} onChange={e => { setProof(e.target.files[0] || null); e.target.value = ""; }} />
          </label>
          <button onClick={paySelected} disabled={!pickedRows.length || paying}
            style={{ background: "#059669", color: "#fff", border: "none", borderRadius: 8, padding: "9px 20px", fontSize: 14, fontWeight: 700, cursor: "pointer", opacity: (!pickedRows.length || paying) ? 0.5 : 1 }}>
            {paying ? "Saving…" : `✅ Mark ${pickedRows.length || ""} Paid`}
          </button>
        </div>
      </div>
    </div>
  );
}
