import { useEffect, useState } from "react";

const API = import.meta.env.VITE_API_URL || "http://localhost:4000";

// { customerName: balance } for every customer with credit on account.
// Pass anything that changes after a payment (e.g. the invoice list) as `refreshKey`.
export function useCustomerCredits(refreshKey) {
  const [credits, setCredits] = useState({});
  useEffect(() => {
    let live = true;
    fetch(`${API}/api/invoices/credits`)
      .then((r) => (r.ok ? r.json() : {}))
      .then((d) => { if (live) setCredits(d || {}); })
      .catch(() => {});
    return () => { live = false; };
  }, [refreshKey]);
  return credits;
}

// Look up a customer's credit, ignoring case and extra spaces in the name.
const norm = (s) => String(s || "").trim().replace(/\s+/g, " ").toUpperCase();
export function creditFor(credits, name) {
  const n = norm(name);
  if (!n) return 0;
  let sum = 0;
  for (const [k, v] of Object.entries(credits || {})) if (norm(k) === n) sum += v;
  return sum;
}

// Green "CREDIT $160.00" pill. Renders nothing when there's no credit.
export default function CreditBadge({ amount, style }) {
  if (!amount || amount <= 0.005) return null;
  const f = Number(amount).toLocaleString("en-US", { style: "currency", currency: "USD" });
  return (
    <span
      title={`Customer has ${f} credit on account. Apply it from Record Payment.`}
      style={{
        display: "inline-block", marginLeft: 8, padding: "2px 8px", borderRadius: 999,
        background: "rgba(16,185,129,0.12)", border: "1px solid rgba(16,185,129,0.45)",
        color: "#10b981", fontSize: 11, fontWeight: 700, letterSpacing: "0.03em",
        whiteSpace: "nowrap", verticalAlign: "middle", ...style,
      }}
    >
      CREDIT {f}
    </span>
  );
}
