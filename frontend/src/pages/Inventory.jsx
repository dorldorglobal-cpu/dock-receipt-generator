import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";

const API = import.meta.env.VITE_API_URL || "http://localhost:4000";

// Every car that hasn't sailed, grouped by location (warehouse / port terminal) → customer.
const STAGES = ["Not picked up", "On the way", "At location", "Problem / Hold"];
const STAGE_COLOR = {
  "Not picked up": "#b45309", "On the way": "#2563eb", "At location": "#16a34a", "Problem / Hold": "#dc2626",
};
// Ghana office — who gets the "send load lists" request (same list as the Containers page)
const GHANA_EMAILS = ["Israel@dorldorgh.com", "dominic@dorldorgh.com", "charlotte@dorldorgh.com", "kweku.atia@dorldorgh.com",
  "richard@dorldorgh.com", "henrietta.larkyne@dorldorgh.com", "Godwin@dorldorgh.com"];

function loadListEmail(cars) {
  const byLoc = {};
  for (const c of cars) (byLoc[c.location] ||= []).push(c);
  const blocks = Object.entries(byLoc).sort(([a], [b]) => a.localeCompare(b)).map(([loc, list]) => [
    `${loc} (${list.length})`,
    ...list.map(c => `#${c.refNumber}  ${c.vehicle || ""}  ${c.vin || ""}  — ${c.customer}${/no title/i.test(c.title) ? "  (NO TITLE)" : ""}${c.pod ? `  → ${c.pod}` : ""}`.replace(/\s+$/, "")),
  ].join("\n"));
  const n = cars.length;
  return {
    subject: `LOAD LISTS NEEDED ASAP — ${n} UNIT${n === 1 ? "" : "S"}${Object.keys(byLoc).length === 1 ? ` AT ${Object.keys(byLoc)[0]}` : ""}`,
    body: [
      "Hi team,",
      "",
      `Please send the load list${n === 1 ? "" : "s"} for the unit${n === 1 ? "" : "s"} below as soon as possible.`,
      "",
      ...blocks.flatMap(b => [b, ""]),
      "Thank you,",
      "Dor Ldor Global",
    ].join("\n"),
  };
}

// Two inventories: containers go through a warehouse (EZ Cargo, Savannah …), RoRo goes to the port terminal
const isRoro = (r) => /^RO-?RO$/i.test(r.type || "");
// A container car is "booked" once its load (or the car) has a booking # or it's waiting to sail —
// it's handled, so it's hidden by default
const isBooked = (r) => !!(r.load?.booking || r.booking || r.status === "Waiting to Sail");

const stageLabel = (r) => r.stage === "At location"
  ? (r.status === "Waiting to Sail" ? "At port — waiting to sail" : "In warehouse")
  : r.stage;

export default function Inventory() {
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");
  const [loc, setLoc] = useState("");
  const [cust, setCust] = useState("");
  const [stage, setStage] = useState("");
  const [tab, setTab] = useState(() => { try { return localStorage.getItem("inventoryTab") || "warehouse"; } catch { return "warehouse"; } });
  const [showBooked, setShowBooked] = useState(false);
  const pickTab = (t) => { setTab(t); setLoc(""); try { localStorage.setItem("inventoryTab", t); } catch {} };
  const tabRows = useMemo(() => rows.filter(r => (tab === "roro") === isRoro(r)), [rows, tab]);
  const bookedCount = useMemo(() => tab === "warehouse" ? tabRows.filter(isBooked).length : 0, [tabRows, tab]);
  const [open, setOpen] = useState({});      // "loc|customer" → expanded
  const [copied, setCopied] = useState("");
  const navigate = useNavigate();
  const [picked, setPicked] = useState({});   // order _id → true (ticked for a load-list request)
  const [mail, setMail] = useState(null);     // { to, subject, body } while the email preview is open
  const [sending, setSending] = useState(false);
  const [sentMsg, setSentMsg] = useState("");
  const pickedCars = rows.filter(r => picked[r._id]);
  const togglePick = (ids, on) => setPicked(p => { const n = { ...p }; for (const id of ids) { if (on) n[id] = true; else delete n[id]; } return n; });
  const sendRequest = async () => {
    setSending(true);
    try {
      const r = await fetch(`${API}/api/container-loads/request-load-list`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...mail, orderIds: pickedCars.map(c => c._id) }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || "Send failed");
      setSentMsg(`✅ Load list request sent to the Ghana office for ${pickedCars.length} unit${pickedCars.length === 1 ? "" : "s"}`);
      setMail(null); setPicked({});
      setTimeout(() => setSentMsg(""), 6000);
    } catch (e) { setSentMsg("❌ " + e.message); }
    setSending(false);
  };

  useEffect(() => {
    fetch(`${API}/api/orders/inventory`).then(r => r.json())
      .then(d => { if (Array.isArray(d)) setRows(d); else setErr(d.error || "Couldn't load"); })
      .catch(e => setErr(e.message)).finally(() => setLoading(false));
  }, []);

  const locations = useMemo(() => [...new Set(tabRows.map(r => r.location))].sort(), [tabRows]);
  const shown = useMemo(() => tabRows.filter(r =>
    (tab !== "warehouse" || showBooked || !isBooked(r)) &&
    (!loc || r.location === loc) &&
    (!stage || r.stage === stage) &&
    (!cust || r.customer.toLowerCase().includes(cust.toLowerCase()))), [tabRows, tab, showBooked, loc, cust, stage]);

  // location → customer → cars
  const groups = useMemo(() => {
    const g = {};
    for (const r of shown) ((g[r.location] ||= {})[r.customer] ||= []).push(r);
    return Object.entries(g).sort(([a], [b]) => a.localeCompare(b)).map(([l, byCust]) => ({
      location: l,
      customers: Object.entries(byCust).sort(([a], [b]) => a.localeCompare(b)).map(([c, cars]) => ({
        customer: c,
        cars: cars.sort((a, b) => STAGES.indexOf(a.stage) - STAGES.indexOf(b.stage) || String(a.refNumber).localeCompare(String(b.refNumber))),
      })),
    }));
  }, [shown]);

  const counts = (cars) => STAGES.map(s => [s, cars.filter(c => c.stage === s).length]).filter(([, n]) => n);

  const copyFor = async (location, customer, cars) => {
    const lines = [
      `${customer} — ${location}`,
      `${cars.length} vehicle${cars.length === 1 ? "" : "s"} not yet sailed (as of ${new Date().toLocaleDateString("en-US", { timeZone: "America/New_York" })}):`,
      "",
      ...STAGES.flatMap(s => {
        const list = cars.filter(c => c.stage === s);
        if (!list.length) return [];
        const head = s === "At location" ? (location.includes("–") || /SALLAUM|ACL/.test(location) ? "AT PORT" : "IN WAREHOUSE") : s.toUpperCase();
        return [`${head} (${list.length})`, ...list.map(c =>
          `  #${c.refNumber}  ${c.vehicle}  VIN ${c.vin.slice(-6)}  ${c.title ? `· ${c.title}` : ""}${c.load ? ` · Load ${c.load.name}` : ""}${c.booking ? ` · Booking ${c.booking}` : ""}`.replace(/\s+$/, "")), ""];
      }),
    ];
    try { await navigator.clipboard.writeText(lines.join("\n").trim()); setCopied(`${location}|${customer}`); setTimeout(() => setCopied(""), 2000); }
    catch { window.prompt("Copy this:", lines.join("\n")); }
  };

  const th = { padding: "6px 8px", textAlign: "left", fontSize: 11, color: "var(--text-muted)", fontWeight: 600, borderBottom: "1px solid var(--border)", whiteSpace: "nowrap" };
  const td = { padding: "6px 8px", fontSize: 13, borderBottom: "1px solid var(--border-muted, var(--border))", verticalAlign: "top" };
  const input = { background: "var(--bg-panel)", border: "1px solid var(--border)", borderRadius: 8, padding: "8px 10px", fontSize: 13, color: "var(--text-primary)" };

  return (
    <div style={{ padding: 24, maxWidth: 1300, margin: "0 auto" }}>
      <h1 style={{ margin: "0 0 4px" }}>📦 Inventory</h1>
      <p style={{ margin: "0 0 16px", color: "var(--text-secondary)", fontSize: 13 }}>
        Every vehicle that hasn't sailed yet, by location and customer. Click a customer to see the cars; <b>Copy</b> gives a list you can paste to the customer.
      </p>

      <div style={{ display: "flex", gap: 4, marginBottom: 14, borderBottom: "1px solid var(--border)", alignItems: "center", flexWrap: "wrap",
        position: "sticky", top: 0, zIndex: 20, background: "var(--bg-base, var(--bg-page, #f4f6fa))", paddingTop: 4 }}>
        {[["warehouse", "🏭 Warehouse inventory (containers)"], ["roro", "🚢 RoRo inventory"]].map(([k, label]) => {
          const n = rows.filter(r => (k === "roro") === isRoro(r) && (k !== "warehouse" || !isBooked(r))).length;
          return (
            <button key={k} onClick={() => pickTab(k)}
              style={{ padding: "8px 16px", border: "none", borderRadius: "8px 8px 0 0", cursor: "pointer", fontSize: 14,
                background: tab === k ? "var(--bg-panel)" : "transparent", color: tab === k ? "var(--text-primary)" : "var(--text-secondary)",
                fontWeight: tab === k ? 700 : 400, borderBottom: tab === k ? "2px solid #2563eb" : "2px solid transparent" }}>
              {label} <span style={{ fontSize: 12, color: "var(--text-muted)" }}>({n})</span>
            </button>
          );
        })}
        {/* Ticked units: start a load / ask the Ghana office for load lists — up here so it's always in reach */}
        {(pickedCars.length > 0 || sentMsg) && (
          <div style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", padding: "4px 0" }}>
            {pickedCars.length > 0 ? <>
              <strong style={{ fontSize: 13 }}>{pickedCars.length} unit{pickedCars.length === 1 ? "" : "s"} ticked</strong>
              <button onClick={() => setPicked({})} style={{ ...input, padding: "4px 10px", cursor: "pointer" }}>Clear</button>
              {(() => {
                // Container cars not already on a load can go straight into a new load
                const free = pickedCars.filter(c => /container/i.test(c.type || "") && !c.load);
                return (
                  <button onClick={() => navigate(`/containers?newload=${free.map(c => c._id).join(",")}`)} disabled={!free.length}
                    title={free.length ? "Open New Load on Containers with these cars ticked" : "Only container cars that aren't on a load yet"}
                    style={{ padding: "7px 14px", borderRadius: 8, border: "none", background: "#7c3aed", color: "#fff", fontWeight: 700, cursor: free.length ? "pointer" : "default", opacity: free.length ? 1 : 0.5 }}>
                    📦 Start a load ({free.length})
                  </button>
                );
              })()}
              <button onClick={() => setMail({ to: GHANA_EMAILS.join(", "), ...loadListEmail(pickedCars) })}
                style={{ padding: "7px 14px", borderRadius: 8, border: "none", background: "#2563eb", color: "#fff", fontWeight: 700, cursor: "pointer" }}>
                📧 Ask Ghana for load lists
              </button>
            </> : <span style={{ fontSize: 13 }}>{sentMsg}</span>}
          </div>
        )}
      </div>
      {pickedCars.length > 0 && sentMsg && <div style={{ fontSize: 12, marginBottom: 10 }}>{sentMsg}</div>}

      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginBottom: 16 }}>
        <select value={loc} onChange={e => setLoc(e.target.value)} style={{ ...input, minWidth: 240 }}>
          <option value="">All locations</option>
          {locations.map(l => <option key={l} value={l}>{l}</option>)}
        </select>
        <input value={cust} onChange={e => setCust(e.target.value)} placeholder="Customer…" style={{ ...input, minWidth: 220 }} />
        <select value={stage} onChange={e => setStage(e.target.value)} style={input}>
          <option value="">All stages</option>
          {STAGES.map(s => <option key={s} value={s}>{s === "At location" ? "In warehouse / at port" : s}</option>)}
        </select>
        {tab === "warehouse" && bookedCount > 0 && (
          <label style={{ alignSelf: "center", fontSize: 13, display: "flex", alignItems: "center", gap: 6, cursor: "pointer" }}
            title="Cars whose container (or the car) already has a booking #, or that are waiting to sail">
            <input type="checkbox" checked={showBooked} onChange={e => setShowBooked(e.target.checked)} />
            Show booked ({bookedCount})
          </label>
        )}
        <span style={{ alignSelf: "center", fontSize: 13, color: "var(--text-secondary)" }}>{shown.length} vehicle(s)</span>
      </div>

      {loading && <div>Loading…</div>}
      {err && <div style={{ color: "#dc2626" }}>❌ {err}</div>}

      {groups.map(g => {
        const all = g.customers.flatMap(c => c.cars);
        return (
          <section key={g.location} style={{ marginBottom: 18, border: "1px solid var(--border)", borderRadius: 10, overflow: "hidden", background: "var(--bg-panel)" }}>
            <div style={{ padding: "10px 14px", background: "var(--bg-elevated)", display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
              <strong style={{ fontSize: 15 }}>{g.location}</strong>
              <span style={{ fontSize: 12, color: "var(--text-secondary)" }}>{all.length} vehicle(s) · {g.customers.length} customer(s)</span>
              <span style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                {counts(all).map(([s, n]) => <span key={s} style={{ fontSize: 11, fontWeight: 600, color: STAGE_COLOR[s] }}>{n} {s === "At location" ? "here" : s.toLowerCase()}</span>)}
              </span>
            </div>
            {g.customers.map(c => {
              const key = `${g.location}|${c.customer}`;
              const isOpen = !!open[key];
              return (
                <div key={key} style={{ borderTop: "1px solid var(--border)" }}>
                  <div onClick={() => setOpen(o => ({ ...o, [key]: !o[key] }))}
                    style={{ padding: "8px 14px", display: "flex", gap: 12, alignItems: "center", cursor: "pointer", flexWrap: "wrap" }}>
                    <span style={{ width: 14, color: "var(--text-muted)" }}>{isOpen ? "▾" : "▸"}</span>
                    <input type="checkbox" title="Tick all of this customer's cars here"
                      checked={c.cars.every(x => picked[x._id])} onClick={e => e.stopPropagation()}
                      onChange={e => togglePick(c.cars.map(x => x._id), e.target.checked)} />
                    <strong style={{ minWidth: 220 }}>{c.customer}</strong>
                    <span style={{ fontSize: 13 }}>{c.cars.length} car(s)</span>
                    <span style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
                      {counts(c.cars).map(([s, n]) => (
                        <span key={s} style={{ fontSize: 12, fontWeight: 600, color: STAGE_COLOR[s] }}>
                          {n} {s === "At location" ? (c.cars.some(x => x.status === "Waiting to Sail") ? "at port" : "in warehouse") : s.toLowerCase()}
                        </span>
                      ))}
                      {c.cars.some(x => x.load) && <span style={{ fontSize: 12, color: "#7c3aed", fontWeight: 600 }}>{c.cars.filter(x => x.load).length} on a load</span>}
                    </span>
                    <button onClick={e => { e.stopPropagation(); copyFor(g.location, c.customer, c.cars); }}
                      style={{ marginLeft: "auto", fontSize: 12, padding: "4px 10px", borderRadius: 6, border: "1px solid var(--border)", background: "var(--bg-elevated)", cursor: "pointer", color: "var(--text-primary)" }}>
                      {copied === key ? "✓ Copied" : "📋 Copy for customer"}
                    </button>
                  </div>
                  {isOpen && (
                    <div style={{ overflowX: "auto", padding: "0 14px 10px 40px" }}>
                      <table style={{ width: "100%", borderCollapse: "collapse" }}>
                        <thead><tr>{["", "Order", "Vehicle", "VIN", "Where it is", "Title", "Container load / booking", "Going to"].map(h => <th key={h} style={th}>{h}</th>)}</tr></thead>
                        <tbody>
                          {c.cars.map(r => (
                            <tr key={r._id} style={{ background: picked[r._id] ? "rgba(37,99,235,0.07)" : "transparent" }}>
                              <td style={{ ...td, width: 24 }}><input type="checkbox" checked={!!picked[r._id]} onChange={e => togglePick([r._id], e.target.checked)} /></td>
                              <td style={td}><Link to={`/orders/${r._id}`}>#{r.refNumber}</Link></td>
                              <td style={td}>{r.vehicle || "—"}{r.fuel && /hybrid|electric/i.test(r.fuel) ? <span style={{ marginLeft: 6, fontSize: 11, color: "#b45309" }}>🔋 {r.fuel}</span> : null}</td>
                              <td style={{ ...td, fontFamily: "monospace", fontSize: 12 }}>{r.vin || "—"}</td>
                              <td style={{ ...td, color: STAGE_COLOR[r.stage] || "inherit", fontWeight: 600 }}>{stageLabel(r)}<div style={{ fontWeight: 400, fontSize: 11, color: "var(--text-muted)" }}>{r.status}</div></td>
                              <td style={{ ...td, color: /no title/i.test(r.title) ? "#dc2626" : "inherit" }}>{r.title || "—"}</td>
                              <td style={td}>{r.load ? <span style={{ color: "#7c3aed", fontWeight: 600 }}>{r.load.name}</span> : (r.booking || <span style={{ color: "var(--text-muted)" }}>—</span>)}</td>
                              <td style={td}>{r.pod || "—"}{r.line ? <div style={{ fontSize: 11, color: "var(--text-muted)" }}>{r.line} · {r.type}</div> : null}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              );
            })}
          </section>
        );
      })}
      {!loading && !err && !groups.length && <div style={{ color: "var(--text-muted)" }}>Nothing matches.</div>}


      {mail && (
        <div onClick={() => !sending && setMail(null)} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.55)", zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
          <div onClick={e => e.stopPropagation()} style={{ background: "var(--bg-panel)", border: "1px solid var(--border)", borderRadius: 12, width: "100%", maxWidth: 720, maxHeight: "90vh", display: "flex", flexDirection: "column" }}>
            <div style={{ padding: "14px 18px", borderBottom: "1px solid var(--border)", display: "flex", alignItems: "center" }}>
              <strong style={{ flex: 1 }}>📧 Ask the Ghana office for load lists</strong>
              <button onClick={() => setMail(null)} style={{ background: "none", border: "none", fontSize: 18, cursor: "pointer", color: "var(--text-secondary)" }}>✕</button>
            </div>
            <div style={{ padding: 18, overflowY: "auto", display: "flex", flexDirection: "column", gap: 10 }}>
              <label style={{ fontSize: 12, color: "var(--text-secondary)" }}>To
                <input value={mail.to} onChange={e => setMail(m => ({ ...m, to: e.target.value }))} style={{ ...input, width: "100%", boxSizing: "border-box", marginTop: 4 }} />
              </label>
              <label style={{ fontSize: 12, color: "var(--text-secondary)" }}>Subject
                <input value={mail.subject} onChange={e => setMail(m => ({ ...m, subject: e.target.value }))} style={{ ...input, width: "100%", boxSizing: "border-box", marginTop: 4 }} />
              </label>
              <label style={{ fontSize: 12, color: "var(--text-secondary)" }}>Message
                <textarea value={mail.body} onChange={e => setMail(m => ({ ...m, body: e.target.value }))} rows={14}
                  style={{ ...input, width: "100%", boxSizing: "border-box", marginTop: 4, fontFamily: "monospace", fontSize: 12 }} />
              </label>
            </div>
            <div style={{ padding: "12px 18px", borderTop: "1px solid var(--border)", display: "flex", justifyContent: "flex-end", gap: 8 }}>
              <button onClick={() => setMail(null)} style={{ ...input, cursor: "pointer" }}>Cancel</button>
              <button onClick={sendRequest} disabled={sending || !mail.to.includes("@")}
                style={{ padding: "8px 18px", borderRadius: 8, border: "none", background: "#059669", color: "#fff", fontWeight: 700, cursor: "pointer", opacity: sending ? 0.6 : 1 }}>
                {sending ? "Sending…" : "Send"}
              </button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}
