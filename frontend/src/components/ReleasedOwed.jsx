import { useEffect, useState } from "react";
import { Link } from "react-router-dom";

const API = import.meta.env.VITE_API_URL || "http://localhost:4000";
const money = (n) => Number(n || 0).toLocaleString("en-US", { style: "currency", currency: "USD" });

// Cars whose release is already with the customer but the invoice isn't paid.
export function useReleasedUnpaid(refreshKey) {
  const [rows, setRows] = useState([]);
  useEffect(() => {
    let live = true;
    fetch(`${API}/api/releases/released-unpaid`)
      .then((r) => (r.ok ? r.json() : {}))
      .then((d) => { if (live) setRows(d.rows || []); })
      .catch(() => {});
    return () => { live = false; };
  }, [refreshKey]);
  return rows;
}

// { customerName: amount } from those rows, for the badges
export const releasedByCustomer = (rows) => rows.reduce((m, r) => {
  m[r.customerName] = (m[r.customerName] || 0) + (r.balance || 0);
  return m;
}, {});

// Solid red banner with the total and who owes it. Renders nothing when all is paid.
export default function ReleasedOwedBanner({ rows, link = true }) {
  if (!rows?.length) return null;
  const total = rows.reduce((s, r) => s + (r.balance || 0), 0);
  const noInvoice = rows.filter((r) => r.balance == null).length;
  const who = Object.entries(releasedByCustomer(rows)).sort((a, b) => b[1] - a[1]);
  const body = (
    <div role="alert" style={{
      background: "#dc2626", color: "#fff", border: "3px solid #7f1d1d", borderRadius: 10,
      padding: "16px 20px", marginBottom: 18, boxShadow: "0 4px 18px rgba(220,38,38,0.45)",
    }}>
      <div style={{ fontSize: 26, fontWeight: 800, lineHeight: 1.2 }}>
        🚨 {money(total)} OWED ON RELEASED CARS
      </div>
      <div style={{ fontSize: 15, fontWeight: 600, marginTop: 4 }}>
        {rows.length} car{rows.length === 1 ? "" : "s"} released and not paid
        {noInvoice ? ` · ${noInvoice} with NO INVOICE` : ""}
      </div>
      <div style={{ fontSize: 14, marginTop: 8, display: "flex", gap: 18, flexWrap: "wrap" }}>
        {who.map(([name, amt]) => <span key={name}>{name}: <strong>{money(amt)}</strong></span>)}
      </div>
    </div>
  );
  return link ? <Link to="/releases" style={{ display: "block", textDecoration: "none" }}>{body}</Link> : body;
}
