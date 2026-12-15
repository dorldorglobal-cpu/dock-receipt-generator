import React, { useCallback, useEffect, useRef, useState } from "react";

const TERMS = [
  ["IMMEDIATELY", "Immediately"], ["TWO_BUSINESS_DAYS", "2 business days"], ["FIVE_BUSINESS_DAYS", "5 business days"],
  ["TEN_BUSINESS_DAYS", "10 business days"], ["FIFTEEN_BUSINESS_DAYS", "15 business days"], ["THIRTY_BUSINESS_DAYS", "30 business days"],
];

const field = { width: "100%", padding: "8px 10px", borderRadius: 8, border: "1px solid #475569", background: "#0f172a", color: "white", fontSize: 14, boxSizing: "border-box" };
const text = { color: "#e2e8f0" };
const grid = { display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6, margin: "6px 0 10px" };
const btn = { padding: "10px 14px", borderRadius: 10, border: "none", color: "white", cursor: "pointer", fontSize: 13 };

function StopFields({ group, edit, setPart }) {
  const s = edit[group];
  return (
    <div style={grid}>
      <input placeholder="Name (terminal / yard)" value={s.name} onChange={(e) => setPart(group, "name", e.target.value)} style={{ ...field, gridColumn: "1 / -1" }} />
      <input placeholder="Street address" value={s.address} onChange={(e) => setPart(group, "address", e.target.value)} style={{ ...field, gridColumn: "1 / -1" }} />
      <input placeholder="City" value={s.city} onChange={(e) => setPart(group, "city", e.target.value)} style={field} />
      <div style={{ display: "flex", gap: 6 }}>
        <input placeholder="State" maxLength={2} value={s.state} onChange={(e) => setPart(group, "state", e.target.value.toUpperCase())} style={{ ...field, width: "40%" }} />
        <input placeholder="ZIP" value={s.zip} onChange={(e) => setPart(group, "zip", e.target.value)} style={field} />
      </div>
    </div>
  );
}

// Preview of the Central Dispatch listing; nothing is sent until "Post" is clicked.
export default function CdListingButton({ api, orderId, onMessage }) {
  const [data, setData] = useState(null);
  const [price, setPrice] = useState("");
  const [paymentTime, setPaymentTime] = useState("TWO_BUSINESS_DAYS");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [low, setLow] = useState("");
  const [high, setHigh] = useState("");

  const [postMain, setPostMain] = useState(true);
  const [extras, setExtras] = useState({}); // other port → { on, price }
  const [live, setLive] = useState([]); // posts that are up, shown on the order page
  const [manual, setManual] = useState(null); // marked posted by hand / assigned straight to a carrier
  const [edit, setEdit] = useState(null); // typed changes to vehicle / pickup / delivery, for this post only
  const [editing, setEditing] = useState(false);
  const [priceTouched, setPriceTouched] = useState(false);

  const timer = useRef(null);
  const priceTouchedRef = useRef(false);
  priceTouchedRef.current = priceTouched;

  const loadLive = useCallback(async () => {
    try {
      const res = await fetch(`${api}/api/orders/${orderId}/cd-listing/live`);
      if (res.ok) { const d = await res.json(); setLive(d.live); setManual(d.manual || null); }
    } catch { /* the button still works without this */ }
  }, [api, orderId]);
  useEffect(() => { setLive([]); setManual(null); loadLive(); }, [loadLive]);

  // Lower-to-mid of the Check Price range: a quarter of the way up, to the nearest $5
  const useRange = (lo, hi) => {
    setLow(lo); setHigh(hi); setPriceTouched(true);
    const a = Number(lo), b = Number(hi);
    if (a > 0 && b >= a) setPrice(String(Math.round((a + (b - a) / 4) / 5) * 5));
  };

  const open = async () => {
    setError(""); setLow(""); setHigh(""); setExtras({}); setEdit(null); setEditing(false); setPriceTouched(false);
    try {
      const res = await fetch(`${api}/api/orders/${orderId}/cd-listing`);
      const d = await res.json();
      if (!res.ok) throw new Error(d.error || "Failed");
      setData(d);
      setPostMain(!d.live.some((x) => !x.area));
      setPrice(d.listing.price.total > 0 ? String(d.listing.price.total) : "");
      setPaymentTime(d.listing.price.balance.paymentTime);
    } catch (e) { onMessage("❌ Central Dispatch: " + e.message); }
  };

  const startEdit = () => {
    const [p, d] = data.listing.stops, v = data.listing.vehicles[0];
    const stop = (s) => ({ name: s.locationName || "", address: s.address || "", city: s.city || "", state: s.state || "", zip: s.postalCode || "" });
    setEdit({ vehicle: { year: v.year || "", make: v.make || "", model: v.model || "", color: v.color || "", vin: v.vin || "" }, pickup: stop(p), delivery: stop(d) });
    setEditing(true);
  };

  // Typed changes: re-check the listing with them (still sends nothing)
  const change = (next) => {
    setEdit(next);
    clearTimeout(timer.current);
    timer.current = setTimeout(async () => {
      try {
        const res = await fetch(`${api}/api/orders/${orderId}/cd-listing/preview`, {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ overrides: next }),
        });
        const d = await res.json();
        if (!res.ok) throw new Error(d.error || "Failed");
        setData(d);
        if (!priceTouchedRef.current) setPrice(d.listing.price.total > 0 ? String(d.listing.price.total) : "");
      } catch (e) { setError(e.message); }
    }, 500);
  };
  const setPart = (group, key, value) => change({ ...edit, [group]: { ...edit[group], [key]: value } });
  const pickPort = (i) => {
    const p = data.ports[Number(i)];
    if (p) change({ ...edit, delivery: { name: p.name, address: p.address, city: p.city, state: p.state, zip: p.zip } });
  };

  const post = async () => {
    setBusy(true); setError("");
    try {
      const res = await fetch(`${api}/api/orders/${orderId}/cd-listing`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          postMain, price, paymentTime, marketLow: low, marketHigh: high, overrides: edit || undefined,
          extras: picked.map((r) => ({ area: r.area, price: extras[r.area].price })),
        }),
      });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error || "Failed");
      setData(null);
      onMessage(`✅ Posted to Central Dispatch: ${d.posted.map((p) => `${p.city} $${p.price} (${p.listingId})`).join(", ")}`);
    } catch (e) { setError(e.message); }
    await loadLive();
    setBusy(false);
  };

  const remove = async (listing) => {
    if (!window.confirm(`Delete the ${listing.city || ""} post (listing ${listing.listingId}) from Central Dispatch?`)) return;
    setBusy(true); setError("");
    try {
      const res = await fetch(`${api}/api/orders/${orderId}/cd-listing/${listing.listingId}`, { method: "DELETE" });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error || "Failed");
      onMessage(`✅ Deleted Central Dispatch listing ${listing.listingId}`);
      await loadLive();
      if (data) await open();
    } catch (e) { setError(e.message); onMessage("❌ Central Dispatch: " + e.message); }
    setBusy(false);
  };

  // Posted on CD's own site, or given straight to a carrier: clears the yellow tag, sends nothing
  const mark = async (kind) => {
    let carrier = "";
    if (kind === "assigned") {
      carrier = (window.prompt("Which carrier did you assign it to?", "Castle Auto Transportation") || "").trim();
      if (!carrier) return;
    }
    setBusy(true);
    try {
      const res = await fetch(`${api}/api/orders/${orderId}/cd-listing/manual`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind, carrier }),
      });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error || "Failed");
      onMessage(kind === "assigned" ? `✅ Marked as assigned to ${carrier}` : "✅ Marked as posted on Central Dispatch");
      await loadLive();
    } catch (e) { onMessage("❌ " + e.message); }
    setBusy(false);
  };
  const unmark = async () => {
    setBusy(true);
    try {
      const res = await fetch(`${api}/api/orders/${orderId}/cd-listing/manual`, { method: "DELETE" });
      if (!res.ok) throw new Error((await res.json()).error || "Failed");
      await loadLive();
    } catch (e) { onMessage("❌ " + e.message); }
    setBusy(false);
  };

  const setExtra = (area, change) => setExtras((x) => ({ ...x, [area]: { price: "", ...x[area], ...change } }));

  const l = data?.listing;
  const place = (s) => [s.locationName, s.address, s.city, s.state, s.postalCode].filter(Boolean).join(", ");
  const v = l?.vehicles[0];
  // The price problem is judged from what is typed, the rest from the order
  const problems = (data?.problems || []).filter((p) => p !== "Enter the carrier pay.");
  const isUp = (area) => (data?.live || []).some((x) => (x.area || "") === area);
  const picked = (data?.others || []).filter((r) => extras[r.area]?.on && !isUp(r.area));
  const mainReady = !postMain || (!problems.length && Number(price) > 0 && !isUp(""));
  const canPost = data?.configured && !busy && (postMain || picked.length > 0) && mainReady &&
    picked.every((r) => Number(extras[r.area].price) > 0);

  return (
    <>
      <button onClick={open} style={{ ...btn, background: "#b45309" }}>🚚 CD Listing</button>
      {manual ? (
        <button onClick={unmark} disabled={busy} title="Click to undo" style={{ ...btn, background: "#047857" }}>
          {manual.kind === "assigned" ? `🚛 Assigned to ${manual.carrier}` : "✅ Posted by hand"} · undo
        </button>
      ) : live.length === 0 && (
        <>
          <button onClick={() => mark("posted")} disabled={busy} title="Posted on Central Dispatch's own site" style={{ ...btn, background: "#047857" }}>✅ Mark posted</button>
          <button onClick={() => mark("assigned")} disabled={busy} title="Given straight to a carrier, not posted to the load board" style={{ ...btn, background: "#0f766e" }}>🚛 Assigned to carrier</button>
        </>
      )}
      {live.map((x) => (
        <button key={x.listingId} onClick={() => remove(x)} disabled={busy} title={`Central Dispatch listing ${x.listingId}`} style={{ ...btn, background: "#b91c1c" }}>
          🗑 Delete CD post{x.city ? ` · ${x.city}` : ""} ${x.price}
        </button>
      ))}
      {data && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.6)", zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
          <div style={{ background: "#1e293b", color: "white", borderRadius: 14, padding: 20, width: "100%", maxWidth: 480, maxHeight: "90vh", overflowY: "auto", fontSize: 14 }}>
            <h3 style={{ marginTop: 0, color: "white" }}>Central Dispatch listing {l.externalId}</h3>
            <div style={{ marginBottom: 10, color: data.isPublic ? "#fbbf24" : "#60a5fa", fontWeight: 600 }}>
              {!data.configured ? "Not set up yet — preview only" : data.isPublic ? "PUBLIC board — carriers will see this" : `Test marketplace ${data.marketplaceId}`}
            </div>
            {!editing ? (
              <>
                <p style={text}><b>Vehicle:</b> {[v.year, v.make, v.model, v.color].filter(Boolean).join(" ")} {v.vin} {v.isInoperable ? "(inoperable)" : ""}</p>
                <p style={text}><b>Pickup:</b> {place(l.stops[0])}</p>
                <p style={text}><b>Delivery:</b> {place(l.stops[1])}</p>
                <button onClick={startEdit} style={{ ...btn, background: "#2563eb", padding: "6px 12px", marginBottom: 8 }}>✏️ Edit vehicle / pickup / delivery</button>
              </>
            ) : (
              <div style={{ border: "1px solid #475569", borderRadius: 8, padding: 10, marginBottom: 10 }}>
                <div style={{ ...text, fontSize: 12, marginBottom: 6 }}>Changes here are for this post only. The order itself isn't changed.</div>
                <b>Vehicle</b>
                <div style={grid}>
                  {[["year", "Year"], ["make", "Make"], ["model", "Model"], ["color", "Color"]].map(([k, label]) => (
                    <input key={k} placeholder={label} value={edit.vehicle[k]} onChange={(e) => setPart("vehicle", k, e.target.value)} style={field} />
                  ))}
                  <input placeholder="VIN" value={edit.vehicle.vin} onChange={(e) => setPart("vehicle", "vin", e.target.value.toUpperCase())} style={{ ...field, gridColumn: "1 / -1" }} />
                </div>
                <b>Pickup</b>
                <StopFields group="pickup" edit={edit} setPart={setPart} />
                <b>Delivery</b>
                <select value="" onChange={(e) => pickPort(e.target.value)} style={{ ...field, margin: "6px 0" }}>
                  <option value="">Switch to another port…</option>
                  {data.ports.map((p, i) => <option key={i} value={i}>{p.label}</option>)}
                </select>
                <StopFields group="delivery" edit={edit} setPart={setPart} />
              </div>
            )}
            <label style={{ display: "block", ...text, fontWeight: 600, marginBottom: 8 }}>
              <input type="checkbox" checked={postMain && !isUp("")} disabled={isUp("")} onChange={(e) => setPostMain(e.target.checked)} />{" "}
              Post to {l.stops[1].city} (this order's delivery)
            </label>
            {l.transportationReleaseNotes && <p style={text}><b>Carrier-only notes:</b> {l.transportationReleaseNotes}</p>}
            <div style={{ ...text, marginBottom: 4 }}>Check Price on Central Dispatch (optional):</div>
            <div style={{ display: "flex", gap: 10, marginBottom: 10 }}>
              <input type="number" placeholder="Lowest $" value={low} onChange={(e) => useRange(e.target.value, high)} style={field} />
              <input type="number" placeholder="Highest $" value={high} onChange={(e) => useRange(low, e.target.value)} style={field} />
            </div>
            <label>Carrier pay ($)
              <input type="number" value={price} onChange={(e) => { setPrice(e.target.value); setPriceTouched(true); }} style={field} />
            </label>
            <div style={{ color: "#fbbf24", marginTop: 4 }}>
              {data.suggested.from === "history"
                ? `Starting at $${data.suggested.price}: $${data.suggested.under} under the lowest we've paid ($${data.suggested.history.low}). Confirm or change it before posting.`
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
            {data.others.map((r) => (
              <div key={r.area} style={{ border: "1px solid #475569", borderRadius: 8, padding: 10, marginTop: 10 }}>
                <div style={{ ...text, fontSize: 13 }}>
                  We've had {r.count > 1 ? `${r.count} orders` : "an order"} from this yard to <b>{r.delivery.deliveryCity}</b> instead:
                  paid {r.low === r.high ? `$${r.low}` : `$${r.low} – $${r.high}`}, last #{r.last.ref} ${r.last.amount} on{" "}
                  {new Date(r.last.date).toLocaleDateString("en-US")} {r.last.carrier}{r.last.inop ? " (non-runner)" : ""}.
                </div>
                <label style={{ display: "block", ...text, fontWeight: 600, margin: "6px 0" }}>
                  <input type="checkbox" checked={!!extras[r.area]?.on && !isUp(r.area)} disabled={isUp(r.area)} onChange={(e) => setExtra(r.area, { on: e.target.checked })} />{" "}
                  Post to {r.delivery.deliveryCity} too
                </label>
                {extras[r.area]?.on && !isUp(r.area) && (
                  <input type="number" placeholder={`Carrier pay to ${r.delivery.deliveryCity} $`} value={extras[r.area].price} onChange={(e) => setExtra(r.area, { price: e.target.value })} style={field} />
                )}
              </div>
            ))}
            {picked.length > 0 && (postMain || picked.length > 1 || data.live.length > 0) && (
              <p style={{ color: "#fbbf24" }}>⚠ The same car will be listed twice. When a carrier accepts one, delete the other.</p>
            )}
            {picked.length > 0 && (
              <p style={{ color: "#fbbf24" }}>⚠ If the other port wins, change the order's delivery and redo the dock receipt.</p>
            )}
            <label style={{ display: "block", marginTop: 10 }}>Pay by ACH after delivery
              <select value={paymentTime} onChange={(e) => setPaymentTime(e.target.value)} style={field}>
                {TERMS.map(([val, text]) => <option key={val} value={val}>{text}</option>)}
              </select>
            </label>
            {data.warnings.map((w) => <p key={w} style={{ color: "#fbbf24" }}>⚠ {w}</p>)}
            {problems.map((p) => <p key={p} style={{ color: "#f87171" }}>✖ {p}</p>)}
            {data.live.map((x) => (
              <div key={x.listingId} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, marginTop: 8, color: "#34d399" }}>
                <span>Posted: {x.city || l.stops[1].city} at ${x.price} (listing {x.listingId})</span>
                <button onClick={() => remove(x)} disabled={busy} style={{ ...btn, padding: "6px 10px", background: "#b91c1c" }}>Delete</button>
              </div>
            ))}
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
