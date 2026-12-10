import { useEffect, useState } from "react";
import { Link } from "react-router-dom";

const API = import.meta.env.VITE_API_URL || "http://localhost:4000";

// { customerName: amount } for every customer with a billed balance.
export function useCustomerOwed(refreshKey) {
  const [owed, setOwed] = useState({});
  useEffect(() => {
    let live = true;
    fetch(`${API}/api/invoices/owed`)
      .then((r) => (r.ok ? r.json() : {}))
      .then((d) => { if (live) setOwed(d || {}); })
      .catch(() => {});
    return () => { live = false; };
  }, [refreshKey]);
  return owed;
}

// "TOTAL OWED $16,360.00" pill; click to see those invoices. When some of it is on
// cars already released, a solid red pill says how much. Renders nothing at zero.
export default function OwedBadge({ amount, released, name, style }) {
  const fmt = (n) => Number(n).toLocaleString("en-US", { style: "currency", currency: "USD" });
  const alarm = released > 0.005 && (
    <Link
      to="/releases"
      onClick={(e) => e.stopPropagation()}
      title={`${name} has ${fmt(released)} unpaid on cars already released.`}
      style={{
        display: "inline-block", marginLeft: 8, padding: "4px 10px", borderRadius: 6,
        background: "#dc2626", border: "2px solid #7f1d1d", color: "#fff", fontSize: 13,
        fontWeight: 800, textDecoration: "none", whiteSpace: "nowrap", verticalAlign: "middle",
      }}
    >
      🚨 RELEASED, NOT PAID {fmt(released)}
    </Link>
  );
  if (!amount || amount <= 0.005) return alarm || null;
  const f = fmt(amount);
  return (
    <>
    <Link
      to={`/invoices?owed=${encodeURIComponent(name)}`}
      onClick={(e) => e.stopPropagation()}
      title={`${name} owes ${f}. Click to see the open invoices.`}
      style={{
        display: "inline-block", marginLeft: 8, padding: "2px 8px", borderRadius: 999,
        background: "rgba(220,38,38,0.1)", border: "1px solid rgba(220,38,38,0.45)",
        color: "#dc2626", fontSize: 11, fontWeight: 700, letterSpacing: "0.03em",
        textDecoration: "none", whiteSpace: "nowrap", verticalAlign: "middle", ...style,
      }}
    >
      TOTAL OWED {f}
    </Link>
    {alarm}
    </>
  );
}
