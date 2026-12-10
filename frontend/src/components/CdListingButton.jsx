import React, { useState } from "react";

const TERMS = [
  ["IMMEDIATELY", "Immediately"], ["TWO_BUSINESS_DAYS", "2 business days"], ["FIVE_BUSINESS_DAYS", "5 business days"],
  ["TEN_BUSINESS_DAYS", "10 business days"], ["FIFTEEN_BUSINESS_DAYS", "15 business days"], ["THIRTY_BUSINESS_DAYS", "30 business days"],
];

const field = { width: "100%", padding: "8px 10px", borderRadius: 8, border: "1px solid #475569", background: "#0f172a", color: "white", fontSize: 14, boxSizing: "border-box" };
const text = { color: "#e2e8f0" };
const btn = { padding: "10px 14px", borderRadius: 10, border: "none", color: "white", cursor: "pointer", fontSize: 13 };

// Preview of the Central Dispatch listing; nothing is sent until "Post" is clicked.
export default function CdListingButton({ api, orderId, onMessage }) {
  const [data, setData] = useState(null);
  const [price, setPrice] = useState("");
  const [paymentTime, setPaymentTime] = useState("TWO_BUSINESS_DAYS");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [low, setLow] = useState("");
  const [high, setHigh] = useState("");

  // Lower-to-mid of the Check Price range: a quarter of the way up, to the nearest $5
  const useRange = (lo, hi) => {
    setLow(lo); setHigh(hi);
    const a = Number(lo), b = Number(hi);
    if (a > 0 && b >= a) setPrice(String(Math.round((a + (b - a) / 4) / 5) * 5));
  };

  const open = async () => {
    setError(""); setLow(""); setHigh("");
    try {
      const res = await fetch(`${api}/api/orders/${orderId}/cd-listing`);
      const d = await res.json();
      if (!res.ok) throw new Error(d.error || "Failed");
      setData(d);
      setPrice(d.listing.price.total > 0 ? String(d.listing.price.total) : "");
      setPaymentTime(d.listing.price.balance.paymentTime);
    } catch (e) { onMessage("❌ Central Dispatch: " + e.message); }
  };

  const post = async () => {
    setBusy(true); setError("");
    try {
      const res = await fetch(`${api}/api/orders/${orderId}/cd-listing`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ price, paymentTime, marketLow: low, marketHigh: high }),
      });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error || "Failed");
      setData(null);
      onMessage(`✅ Posted to Central Dispatch (listing ${d.listingId})`);
    } catch (e) { setError(e.message); }
    setBusy(false);
  };

  const l = data?.listing;
  const place = (s) => [s.locationName, s.address, s.city, s.state, s.postalCode].filter(Boolean).join(", ");
  const v = l?.vehicles[0];
  // The price problem is judged from what is typed, the rest from the order
  const problems = (data?.problems || []).filter((p) => p !== "Enter the carrier pay.");
  const alreadyPosted = data?.posted && data.posted.marketplaceId === data.marketplaceId;
  const canPost = data?.configured && !problems.length && Number(price) > 0 && !alreadyPosted && !busy;

  return (
    <>
      <button onClick={open} style={{ ...btn, background: "#b45309" }}>🚚 CD Listing</button>
      {data && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.6)", zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
          <div style={{ background: "#1e293b", color: "white", borderRadius: 14, padding: 20, width: "100%", maxWidth: 480, maxHeight: "90vh", overflowY: "auto", fontSize: 14 }}>
            <h3 style={{ marginTop: 0, color: "white" }}>Central Dispatch listing {l.externalId}</h3>
            <div style={{ marginBottom: 10, color: data.isPublic ? "#fbbf24" : "#60a5fa", fontWeight: 600 }}>
              {!data.configured ? "Not set up yet — preview only" : data.isPublic ? "PUBLIC board — carriers will see this" : `Test marketplace ${data.marketplaceId}`}
            </div>
            <p style={text}><b>Vehicle:</b> {[v.year, v.make, v.model, v.color].filter(Boolean).join(" ")} {v.vin} {v.isInoperable ? "(inoperable)" : ""}</p>
            <p style={text}><b>Pickup:</b> {place(l.stops[0])}</p>
            <p style={text}><b>Delivery:</b> {place(l.stops[1])}</p>
            {l.transportationReleaseNotes && <p style={text}><b>Carrier-only notes:</b> {l.transportationReleaseNotes}</p>}
            <div style={{ ...text, marginBottom: 4 }}>Check Price on Central Dispatch (optional):</div>
            <div style={{ display: "flex", gap: 10, marginBottom: 10 }}>
              <input type="number" placeholder="Lowest $" value={low} onChange={(e) => useRange(e.target.value, high)} style={field} />
              <input type="number" placeholder="Highest $" value={high} onChange={(e) => useRange(low, e.target.value)} style={field} />
            </div>
            <label>Carrier pay ($)
              <input type="number" value={price} onChange={(e) => setPrice(e.target.value)} style={field} />
            </label>
            <div style={{ color: "#fbbf24", marginTop: 4 }}>
              {data.suggested.from === "history"
                ? `Starting at $${data.suggested.price}, lower-to-mid of what we've paid. Confirm or change it before posting.`
                : data.suggested.price > 0
                  ? `No past loads on this run. Your cost $${data.suggested.cost} − $${data.suggested.under} = $${data.suggested.price}. Confirm or change it.`
                  : "No past loads or towing cost to start from. Type the carrier pay."}
            </div>
            {data.suggested.history?.count > 0 && (
              <div style={{ ...text, marginTop: 8, fontSize: 13 }}>
                <b>We've paid ${data.suggested.history.low} – ${data.suggested.history.high}</b>{" "}
                {data.suggested.history.near
                  ? `from this yard to the ${data.suggested.history.near} port area (nearby delivery, not the exact one) `
                  : "on this run "}
                ({data.suggested.history.count} load{data.suggested.history.count > 1 ? "s" : ""}, past year)
                {data.suggested.history.loads.map((h) => (
                  <div key={h.ref}>#{h.ref} · ${h.amount} · {new Date(h.date).toLocaleDateString("en-US")} {h.carrier}{data.suggested.history.near ? ` → ${h.to}` : ""}</div>
                ))}
              </div>
            )}
            <label style={{ display: "block", marginTop: 10 }}>Pay by ACH after delivery
              <select value={paymentTime} onChange={(e) => setPaymentTime(e.target.value)} style={field}>
                {TERMS.map(([val, text]) => <option key={val} value={val}>{text}</option>)}
              </select>
            </label>
            {data.warnings.map((w) => <p key={w} style={{ color: "#fbbf24" }}>⚠ {w}</p>)}
            {problems.map((p) => <p key={p} style={{ color: "#f87171" }}>✖ {p}</p>)}
            {alreadyPosted && <p style={{ color: "#34d399" }}>Already posted: listing {data.posted.listingId} at ${data.posted.price}.</p>}
            {error && <p style={{ color: "#f87171", wordBreak: "break-word" }}>{error}</p>}
            <div style={{ display: "flex", gap: 10, justifyContent: "flex-end", marginTop: 14 }}>
              <button onClick={() => setData(null)} style={{ ...btn, background: "#475569" }}>Close</button>
              <button onClick={post} disabled={!canPost} style={{ ...btn, background: "#059669", opacity: canPost ? 1 : 0.4 }}>
                {busy ? "Posting…" : "Post to Central Dispatch"}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
