import React, { useState, useEffect } from "react";

const STEPS = ["", "Shipped to us", "Received", "Sent to customs"];
const LABEL = { "": "Not sent yet", "Shipped to us": "Shipped to us", Received: "Received", "Sent to customs": "Sent to customs" };
const inp = { padding: "6px 8px", borderRadius: 6, border: "1px solid var(--border)", background: "var(--bg-panel)", color: "var(--text-primary)", fontSize: 13 };

/** Where the physical title is: shipped to us → received → sent to customs (date + tracking #). */
export default function TitleFlow({ order, api, onSaved }) {
  const f = order.titleFlow || {};
  const [step, setStep] = useState(f.step || "");
  const [date, setDate] = useState(f.date || "");
  const [tracking, setTracking] = useState(f.tracking || "");
  const [busy, setBusy] = useState(false);
  useEffect(() => { setStep(f.step || ""); setDate(f.date || ""); setTracking(f.tracking || ""); }, [f.step, f.date, f.tracking]);
  const dirty = step !== (f.step || "") || date !== (f.date || "") || tracking !== (f.tracking || "");

  const save = async () => {
    setBusy(true);
    try {
      await fetch(`${api}/api/orders/${order._id}`, {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ titleFlow: { step, date: step ? (date || new Date().toISOString().slice(0, 10)) : "", tracking: step ? tracking.trim() : "" } }),
      });
      onSaved && onSaved();
    } finally { setBusy(false); }
  };

  return (
    <div style={{ marginTop: 10, display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
      <span style={{ fontSize: 12, color: "var(--text-secondary)" }}>Title journey</span>
      <select value={step} onChange={e => setStep(e.target.value)} style={inp}>
        {STEPS.map(s => <option key={s} value={s}>{LABEL[s]}</option>)}
      </select>
      {step && <input type="date" value={date} onChange={e => setDate(e.target.value)} style={inp} />}
      {step && step !== "Received" && <input placeholder="Tracking #" value={tracking} onChange={e => setTracking(e.target.value)} style={{ ...inp, width: 170 }} />}
      {dirty && <button onClick={save} disabled={busy} style={{ ...inp, cursor: "pointer", fontWeight: 600 }}>{busy ? "Saving…" : "Save"}</button>}
    </div>
  );
}
