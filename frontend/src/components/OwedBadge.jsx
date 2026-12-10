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

// Red "OWES $1,255.00" pill; click to see those invoices. Renders nothing at zero.
export default function OwedBadge({ amount, name, style }) {
  if (!amount || amount <= 0.005) return null;
  const f = Number(amount).toLocaleString("en-US", { style: "currency", currency: "USD" });
  return (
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
      OWES {f}
    </Link>
  );
}
