import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";

const API = import.meta.env.VITE_API_URL || "http://localhost:4000";

const ACTIVE_EXCLUDED = ["Completed", "Canceled", "Waiting to Sail", "Sailed", "Delivered", "Arrived"];

const TABS = [
  { label: "All",              value: "all",              color: "var(--text-secondary)" },
  { label: "Active",           value: "active",           color: "#34d399" },
  { label: "New Order",        value: "New Order",        color: "#60a5fa" },
  { label: "Awaiting Pickup",  value: "Awaiting Pickup",  color: "#f97316" },
  { label: "Picked Up",        value: "Picked Up",        color: "#60a5fa" },
  { label: "Delivered",        value: "Delivered",        color: "#a78bfa" },
  { label: "Waiting to Sail",  value: "Waiting to Sail",  color: "#fbbf24" },
  { label: "Sailed",           value: "Sailed",           color: "#34d399" },
  { label: "Arrived",          value: "Arrived",          color: "#4ade80" },
  { label: "Paid",             value: "Paid",             color: "#86efac" },
  { label: "Completed",        value: "Completed",        color: "#94a3b8" },
  { label: "Problem / Hold",   value: "Problem / Hold",   color: "#f87171" },
  { label: "Canceled",         value: "Canceled",         color: "var(--text-secondary)" },
];

const STATUS_COLORS = {
  "New Order":       { bg: "rgba(107,114,128,0.12)", border: "rgba(107,114,128,0.35)", text: "var(--text-secondary)" },
  "Awaiting Pickup": { bg: "rgba(249,115,22,0.12)",  border: "rgba(249,115,22,0.35)",  text: "#f97316" },
  "Picked Up":       { bg: "rgba(96,165,250,0.12)",  border: "rgba(96,165,250,0.35)",  text: "#60a5fa" },
  "Delivered":       { bg: "rgba(167,139,250,0.12)", border: "rgba(167,139,250,0.35)", text: "#a78bfa" },
  "Dispatched":      { bg: "rgba(167,139,250,0.12)", border: "rgba(167,139,250,0.35)", text: "#a78bfa" },
  "Waiting to Sail": { bg: "rgba(251,191,36,0.12)",  border: "rgba(251,191,36,0.35)",  text: "#fbbf24" },
  "Sailed":          { bg: "rgba(52,211,153,0.12)",  border: "rgba(52,211,153,0.35)",  text: "#34d399" },
  "Arrived":         { bg: "rgba(74,222,128,0.12)",  border: "rgba(74,222,128,0.35)",  text: "#4ade80" },
  "Paid":            { bg: "rgba(22,163,74,0.12)",   border: "rgba(22,163,74,0.35)",   text: "#4ade80" },
  "Completed":       { bg: "rgba(148,163,184,0.12)", border: "rgba(148,163,184,0.35)", text: "#94a3b8" },
  "Problem / Hold":  { bg: "rgba(239,68,68,0.12)",   border: "rgba(239,68,68,0.35)",   text: "#f87171" },
  "Canceled":        { bg: "rgba(156,163,175,0.12)", border: "rgba(156,163,175,0.35)", text: "var(--text-secondary)" },
};

// Keeps a filter in sessionStorage so it is still there after opening an order and coming back.
function useSticky(key, initial) {
  const k = "orders:" + key;
  const [val, setVal] = useState(() => {
    try { const v = sessionStorage.getItem(k); return v === null ? initial : JSON.parse(v); } catch { return initial; }
  });
  useEffect(() => { try { sessionStorage.setItem(k, JSON.stringify(val)); } catch {} }, [k, val]);
  return [val, setVal];
}

export default function Orders() {
  const [orders, setOrders]           = useState([]);
  const [search, setSearch]           = useSticky("search", "");
  const [activeTab, setActiveTab]     = useSticky("tab", "all");
  const [sourceFilter, setSourceFilter] = useSticky("source", "");
  const [typeFilter, setTypeFilter]   = useSticky("type", "all");
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deleting, setDeleting]       = useState(false);
  const [refSort, setRefSort]         = useSticky("sort", "desc"); // "desc" = newest first
  const [updatingStatus, setUpdatingStatus] = useState(null); // orderId being updated
  const [dispatchUploading, setDispatchUploading] = useState(null); // orderId being parsed
  const [dispatchDragOver, setDispatchDragOver] = useState(null); // orderId being dragged over
  const [fuelFilter, setFuelFilter] = useSticky("fuel", "");
  const [holdFilter, setHoldFilter] = useSticky("hold", false);
  const navigate = useNavigate();

  const handleDispatchUpload = async (file, order) => {
    if (!file) return;
    setDispatchUploading(order._id);
    try {
      const fd = new FormData();
      fd.append("file", file);
      fd.append("label", "Dispatch");
      const res = await fetch(`${API}/api/orders/${order._id}/upload-drive`, { method: "POST", body: fd });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Upload failed");
      // Refresh the orders list so status change is visible
      fetchOrders();
    } catch (e) {
      alert("Dispatch upload failed: " + e.message);
    } finally {
      setDispatchUploading(null);
    }
  };

  // Business name → the people on that customer's record (contact name, consignee,
  // auction buyer accounts), so searching a person's name finds their orders too.
  const [customerPeople, setCustomerPeople] = useState({});
  const custKey = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

  useEffect(() => {
    fetch(`${API}/api/orders/auto-advance-arrived`, { method: "POST" }).catch(() => {});
    fetchOrders();
    fetch(`${API}/api/customers`).then(r => r.json()).then(list => {
      if (!Array.isArray(list)) return;
      const map = {};
      for (const c of list) {
        const k = custKey(c.companyName);
        if (!k) continue;
        map[k] = [map[k], c.contactName, c.consignee, ...(c.buyerAccounts || [])].filter(Boolean).join(" ");
      }
      setCustomerPeople(map);
    }).catch(() => {});
  }, []);

  const fetchOrders = async () => {
    const res  = await fetch(`${API}/api/orders`);
    const data = await res.json();
    setOrders(data);
  };

  const deleteOrder = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await fetch(`${API}/api/orders/${deleteTarget.id}`, { method: "DELETE" });
      setOrders(prev => prev.filter(o => o._id !== deleteTarget.id));
    } catch (err) { console.error("Delete failed:", err); }
    finally { setDeleting(false); setDeleteTarget(null); }
  };

  // Count per tab
  const counts = {};
  for (const t of TABS) {
    counts[t.value] = t.value === "all"
      ? orders.length
      : t.value === "active"
      ? orders.filter(o => !ACTIVE_EXCLUDED.includes(o.status) && !o.invoicePaid).length
      : t.value === "Paid"
      ? orders.filter(o => o.invoicePaid).length
      : t.value === "Problem / Hold"
      ? orders.filter(o => (o.holds || []).some(h => !h.resolvedAt)).length
      : orders.filter(o => o.status === t.value).length;
  }

  const filtered = orders.filter(o => {
    const text = [
      o.refNumber, o.customerName, o.vin, o.make, o.model, o.lotNumber,
      o.buyerName, o.consigneeName, customerPeople[custKey(o.customerName)],
      o.bookingNumber, o.containerNumber, o.loadBooking, o.loadContainer,
    ].filter(Boolean).join(" ").toLowerCase();
    // Booking / container # typed with or without dashes ("S3-30324690" / "S330324690", "SLSE-326194" / "326194")
    const booking = [o.bookingNumber, o.loadBooking, o.containerNumber, o.loadContainer]
      .map(v => String(v || "").toLowerCase().replace(/[^a-z0-9]/g, "")).filter(Boolean).join(" ");
    // Every word typed must appear somewhere (so "john mensah" or "mensah john" both work)
    const words = search.toLowerCase().split(/\s+/).filter(Boolean);
    const matchSearch  = words.every(w => text.includes(w) ||
      (booking && w.replace(/[^a-z0-9]/g, "").length >= 5 && booking.includes(w.replace(/[^a-z0-9]/g, ""))));
    const matchTab     = activeTab === "all"
      ? true
      : activeTab === "active"
      ? !ACTIVE_EXCLUDED.includes(o.status) && !o.invoicePaid
      : activeTab === "Paid"
      ? o.invoicePaid
      : activeTab === "Problem / Hold"
      ? (o.holds || []).some(h => !h.resolvedAt)
      : o.status === activeTab;
    const matchSource  = sourceFilter ? (o.source || "") === sourceFilter : true;
    const matchType    = typeFilter === "all" || (o.requestType || "").toLowerCase() === typeFilter.toLowerCase();
    const matchFuel    = !fuelFilter || (o.fuelType || "") === fuelFilter;
    const matchHold    = !holdFilter || ((o.holds || []).some(h => !h.resolvedAt));
    return matchSearch && matchTab && matchSource && matchType && matchFuel && matchHold;
  }).sort((a, b) => {
    const n = v => Number(String(v.refNumber || "0").replace(/\D/g, "")) || 0;
    return refSort === "asc" ? n(a) - n(b) : n(b) - n(a);
  });

  const shippingLine = (o) => {
    const bn = (o.bookingNumber || "").toUpperCase();
    if (bn.startsWith("SLSE") || bn.startsWith("SLS")) return "SALLAUM";
    if (bn.startsWith("ACL") || bn.startsWith("GLL")) return "ACL";
    return o.shippingLine || "";
  };

  const statusStyle = (s) => STATUS_COLORS[s] || { bg: "rgba(99,102,241,0.1)", border: "rgba(99,102,241,0.3)", text: "#818cf8" };

  return (
    <div>
      {/* Header */}
      <div className="page-header">
        <div>
          <h1>Orders</h1>
          <p>Manage all DDG shipments and operations.</p>
        </div>
        <button onClick={() => navigate("/orders/new")}
          style={{ padding: "10px 18px", borderRadius: 10, border: "none",
            background: "linear-gradient(135deg,#2563eb,#0e4db5)", color: "#fff",
            cursor: "pointer", fontWeight: 600, fontSize: 14 }}>
          + New Order
        </button>
      </div>

      {/* Tabs */}
      <div style={{ display: "flex", gap: 4, marginBottom: 16, borderBottom: "1px solid var(--border)", paddingBottom: 0, flexWrap: "wrap" }}>
        {TABS.map(t => {
          const isHoldTab = t.value === "Problem / Hold";
          const holdCount = isHoldTab ? counts[t.value] : 0;
          const holdAlert = isHoldTab && holdCount > 0;
          const isActive  = activeTab === t.value;
          return (
            <button key={t.value} onClick={() => setActiveTab(t.value)}
              style={{
                padding: holdAlert ? "8px 18px" : "8px 16px",
                borderRadius: holdAlert ? 8 : "8px 8px 0 0",
                border: holdAlert ? `2px solid #ef4444` : "none",
                background: holdAlert
                  ? (isActive ? "#ef4444" : "rgba(239,68,68,0.15)")
                  : isActive ? "var(--bg-panel)" : "transparent",
                color: holdAlert ? (isActive ? "#fff" : "#ef4444") : isActive ? t.color : "var(--text-secondary)",
                cursor: "pointer", fontSize: holdAlert ? 14 : 13,
                fontWeight: holdAlert || isActive ? 700 : 400,
                borderBottom: !holdAlert && isActive ? `2px solid ${t.color}` : holdAlert ? undefined : "2px solid transparent",
                transition: "all 0.15s",
                alignSelf: "center",
              }}>
              {holdAlert ? "⚠ " : ""}{t.label}
              <span style={{
                marginLeft: 6, fontSize: 11, padding: "1px 6px", borderRadius: 10,
                background: holdAlert ? (isActive ? "rgba(255,255,255,0.25)" : "rgba(239,68,68,0.2)") : isActive ? `${t.color}22` : "var(--bg-elevated)",
                color: holdAlert ? (isActive ? "#fff" : "#ef4444") : isActive ? t.color : "var(--text-secondary)",
              }}>{counts[t.value] || 0}</span>
            </button>
          );
        })}
      </div>

      {/* Toolbar */}
      <div className="orders-toolbar">
        <input placeholder="Search ref, VIN, booking, container, business or contact name, lot#…" value={search}
          onChange={e => setSearch(e.target.value)} />

        {/* Shipment type filter */}
        <div style={{ display: "flex", gap: 4, background: "var(--bg-elevated)", borderRadius: 8, padding: 3, border: "1px solid var(--border)" }}>
          {[
            { label: "All", value: "all" },
            { label: "⚓ RoRo", value: "RORO" },
            { label: "📦 Container", value: "Container" },
          ].map(opt => (
            <button key={opt.value} onClick={() => setTypeFilter(opt.value)}
              style={{
                padding: "4px 12px", borderRadius: 6, border: "none", cursor: "pointer", fontSize: 12, fontWeight: 600,
                background: typeFilter === opt.value ? "var(--bg-panel)" : "transparent",
                color: typeFilter === opt.value
                  ? (opt.value === "Container" ? "#fbbf24" : opt.value === "RORO" ? "#60a5fa" : "var(--text-primary)")
                  : "var(--text-secondary)",
                boxShadow: typeFilter === opt.value ? "0 1px 3px rgba(0,0,0,0.2)" : "none",
                transition: "all 0.15s",
              }}>
              {opt.label}
              <span style={{ marginLeft: 5, fontSize: 10, opacity: 0.75 }}>
                {opt.value === "all" ? orders.length
                  : orders.filter(o => (o.requestType || "").toLowerCase() === opt.value.toLowerCase()).length}
              </span>
            </button>
          ))}
        </div>

        <select value={sourceFilter} onChange={e => setSourceFilter(e.target.value)}
          style={{ padding:"6px 10px", borderRadius:6, border:"1px solid var(--border)",
            background:"var(--bg-input)", color:"var(--text-primary)", fontSize:13 }}>
          <option value="">All Sources</option>
          <option value="USA OFFICE">🇺🇸 USA Office</option>
          <option value="GHANA OFFICE">🇬🇭 Ghana Office</option>
        </select>

        <select value={fuelFilter} onChange={e => setFuelFilter(e.target.value)}
          style={{ padding:"6px 10px", borderRadius:6, border:"1px solid var(--border)",
            background:"var(--bg-input)", color:"var(--text-primary)", fontSize:13 }}>
          <option value="">All Fuel Types</option>
          <option value="Electric">⚡ Electric</option>
          <option value="Hybrid">🔋 Hybrid</option>
          <option value="Gas">Gas</option>
          <option value="Diesel">Diesel</option>
        </select>

      </div>

      {/* Table */}
      <table className="orders-table">
        <thead>
          <tr>
            <th style={{ cursor:"pointer", userSelect:"none", whiteSpace:"nowrap" }}
                onClick={() => setRefSort(s => s === "desc" ? "asc" : "desc")}>
              Ref # <span style={{ fontSize:12 }}>{refSort === "desc" ? "↓" : "↑"}</span>
            </th>
            <th>Customer</th>
            <th style={{ whiteSpace:"nowrap" }}>Req. Date</th>
            <th>Vehicle</th>
            <th>P/U</th>
            <th>Route</th>
            <th>Vessel</th>
            <th>Status</th>
            <th style={{ width: 100, textAlign: "center" }}>Actions</th>
          </tr>
        </thead>
        <tbody>
          {filtered.map(o => {
            const sc = statusStyle(o.status);
            return (
              <tr key={o._id} onClick={() => navigate(`/orders/${o._id}`)}
                style={{ cursor: "pointer", ...(o.needsPost ? { background: "rgba(245,158,11,0.10)", boxShadow: "inset 4px 0 0 #f59e0b" } : {}) }}>
                <td>
                  <strong>{o.refNumber}</strong>
                  {o.requestType && (
                    <div style={{ marginTop: 3 }}>
                      <span style={{
                        display: "inline-block", fontSize: 12, fontWeight: 800, padding: "3px 9px", borderRadius: 8, letterSpacing: "0.04em",
                        background: o.requestType === "Container" ? "rgba(251,191,36,0.12)" : o.requestType === "Self Dispatch" ? "rgba(217,119,6,0.12)" : o.requestType === "Inland Only" ? "rgba(124,58,237,0.12)" : "rgba(96,165,250,0.12)",
                        color: o.requestType === "Container" ? "#fbbf24" : o.requestType === "Self Dispatch" ? "#d97706" : o.requestType === "Inland Only" ? "#a78bfa" : "#60a5fa",
                        border: `1px solid ${o.requestType === "Container" ? "rgba(251,191,36,0.3)" : o.requestType === "Self Dispatch" ? "rgba(217,119,6,0.3)" : o.requestType === "Inland Only" ? "rgba(124,58,237,0.3)" : "rgba(96,165,250,0.3)"}`,
                      }}>
                        {o.requestType === "Container" ? "📦 CNTR" : o.requestType === "Self Dispatch" ? "🚛 SELF" : o.requestType === "Inland Only" ? "🏠 INLAND" : "⚓ RORO"}
                      </span>
                    </div>
                  )}
                  {o.dispatchMethod === "Self Dispatch" && (
                    <div style={{ marginTop: 3 }}>
                      <span style={{
                        display: "inline-block", fontSize: 9, fontWeight: 800, padding: "2px 5px",
                        borderRadius: 4, letterSpacing: "0.04em", textTransform: "uppercase",
                        background: "#d97706", color: "#fff", border: "1px solid #b45309",
                      }}>
                        🚛 Self Dispatch
                      </span>
                    </div>
                  )}
                </td>
                <td>
                  <div style={{ fontWeight: 600 }}>{o.customerName}</div>
                  {o.customerPhone && (
                    <div style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 2 }}>📞 {o.customerPhone}</div>
                  )}
                  {o.customerEmail && (
                    <div style={{ fontSize: 11, color: "var(--text-muted)" }}>✉️ {o.customerEmail}</div>
                  )}
                  {o.source && (
                    <div style={{ marginTop: 3 }}>
                      <span style={{ fontSize: 10, fontWeight: 700, padding: "1px 6px", borderRadius: 10,
                        background: o.source === "GHANA OFFICE" ? "rgba(34,197,94,0.15)" : "rgba(99,102,241,0.15)",
                        color: o.source === "GHANA OFFICE" ? "#4ade80" : "#a78bfa",
                        border: `1px solid ${o.source === "GHANA OFFICE" ? "rgba(74,222,128,0.3)" : "rgba(167,139,250,0.3)"}` }}>
                        {o.source}
                      </span>
                    </div>
                  )}
                </td>
                <td style={{ fontSize: 11, color: "var(--text-muted)", whiteSpace: "nowrap" }}>
                  {o.requestDate ? new Date(o.requestDate).toLocaleDateString("en-US", { month:"numeric", day:"numeric", year:"numeric" }) : "—"}
                </td>
                <td>
                  <div style={{ color: "var(--text-primary)", display:"flex", alignItems:"center", gap:5 }}>
                    {o.year} {o.make} {o.model}
                    {o.fuelType === "Electric" && (
                      <span style={{ fontSize:11, padding:"1px 6px", borderRadius:5, background:"rgba(52,211,153,0.15)", color:"#34d399", border:"1px solid rgba(52,211,153,0.3)", fontWeight:700 }}>⚡ Electric</span>
                    )}
                    {o.fuelType === "Hybrid" && (
                      <span style={{ fontSize:11, padding:"1px 6px", borderRadius:5, background:"rgba(251,191,36,0.15)", color:"#fbbf24", border:"1px solid rgba(251,191,36,0.3)", fontWeight:700 }}>🔋 Hybrid</span>
                    )}
                  </div>
                  <small style={{ color: "var(--text-primary)", opacity: 0.7 }}>{o.vin}</small>
                </td>
                <td style={{ fontSize: 11, color: "var(--text-muted)" }}>
                  {o.pickupLocation || o.pickupCity || "—"}
                </td>
                <td>{o.pol} → {o.pod}</td>
                <td>
                  <div style={{ fontSize: 13 }}>{o.vessel || "—"}</div>
                  {o.voyage && <small style={{ color: "var(--text-secondary)" }}>{o.voyage}</small>}
                  {shippingLine(o) && <div style={{ fontSize: 11, color: "var(--text-secondary)", marginTop: 2 }}>{shippingLine(o)}</div>}
                </td>
                <td onClick={e => e.stopPropagation()}>
                  <select
                    value={o.status || "New Order"}
                    disabled={updatingStatus === o._id}
                    onChange={async e => {
                      const newStatus = e.target.value;
                      setUpdatingStatus(o._id);
                      try {
                        await fetch(`${API}/api/orders/${o._id}`, {
                          method: "PUT",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify({ status: newStatus }),
                        });
                        setOrders(prev => prev.map(x => x._id === o._id ? { ...x, status: newStatus } : x));
                      } catch {}
                      setUpdatingStatus(null);
                    }}
                    style={{
                      fontSize: 11, fontWeight: 600, padding: "3px 8px", borderRadius: 20,
                      background: sc.bg, border: `1px solid ${sc.border}`, color: sc.text,
                      cursor: "pointer", appearance: "none", WebkitAppearance: "none",
                      paddingRight: 20, backgroundImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='6'%3E%3Cpath d='M0 0l5 6 5-6z' fill='%23888'/%3E%3C/svg%3E")`,
                      backgroundRepeat: "no-repeat", backgroundPosition: "right 6px center",
                    }}>
                    {["New Order","Awaiting Pickup","Picked Up","Delivered","Waiting to Sail","Sailed","Arrived","Paid","Completed","Problem / Hold","Canceled"].map(s => (
                      <option key={s} value={s}>{s}</option>
                    ))}
                  </select>
                  {o.needsPost && (
                    <div style={{ marginTop: 5 }}>
                      <span title={o.waitingPin ? "Added, but an auction car needs its PIN before it can be posted" : "Open the order and click CD Listing"}
                        style={{ display: "inline-block", fontSize: 10, fontWeight: 800, padding: "2px 7px", borderRadius: 4,
                          letterSpacing: "0.04em", textTransform: "uppercase", whiteSpace: "nowrap",
                          background: o.waitingPin ? "rgba(148,163,184,0.2)" : "#f59e0b",
                          color: o.waitingPin ? "#94a3b8" : "#1f1300",
                          border: `1px solid ${o.waitingPin ? "rgba(148,163,184,0.4)" : "#d97706"}` }}>
                        {o.waitingPin ? "⏳ Waiting for PIN" : "📮 Post to Central"}
                      </span>
                    </div>
                  )}
                </td>
                <td style={{ textAlign: "center", whiteSpace: "nowrap" }} onClick={e => e.stopPropagation()}>
                  <button title="Edit" onClick={() => navigate(`/orders/${o._id}`)}
                    style={{ padding:"4px 10px", marginRight:5, borderRadius:6,
                      border:"1px solid var(--border)", background:"var(--bg-panel)",
                      color:"var(--text-secondary)", cursor:"pointer", fontSize:13 }}>✏️</button>
                  <label title="Upload or drop Dispatch Sheet"
                    onDragOver={e => { e.preventDefault(); setDispatchDragOver(o._id); }}
                    onDragLeave={() => setDispatchDragOver(null)}
                    onDrop={e => { e.preventDefault(); setDispatchDragOver(null); const f = e.dataTransfer.files[0]; if (f) handleDispatchUpload(f, o); }}
                    style={{ padding:"6px 14px", marginRight:5, borderRadius:6, cursor:"pointer",
                      border: dispatchDragOver === o._id ? "1px solid #60a5fa" : "1px dashed rgba(96,165,250,0.5)",
                      background: dispatchDragOver === o._id ? "rgba(96,165,250,0.2)" : "rgba(96,165,250,0.06)",
                      color: dispatchUploading === o._id ? "#94a3b8" : "#60a5fa",
                      display:"inline-flex", alignItems:"center", gap:5,
                      pointerEvents: dispatchUploading === o._id ? "none" : "auto",
                      transition:"background 0.15s, border 0.15s" }}>
                    <span style={{ fontSize:14 }}>{dispatchUploading === o._id ? "⏳" : "🚛"}</span>
                    <span style={{ fontSize:11, fontWeight:600, whiteSpace:"nowrap" }}>
                      {dispatchUploading === o._id ? "Uploading…" : "Upload Dispatch"}
                    </span>
                    <input type="file" accept=".pdf" hidden
                      onChange={e => { handleDispatchUpload(e.target.files[0], o); e.target.value = ""; }} />
                  </label>
                  <button title="Delete" onClick={() => setDeleteTarget({ id: o._id, refNumber: o.refNumber })}
                    style={{ padding:"4px 10px", borderRadius:6,
                      border:"1px solid rgba(239,68,68,0.35)", background:"rgba(239,68,68,0.1)",
                      color:"#fca5a5", cursor:"pointer", fontSize:13 }}>🗑️</button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>

      {filtered.length === 0 && (
        <p style={{ marginTop: 20, color: "var(--text-muted)", textAlign: "center" }}>
          No orders found{activeTab !== "all" ? ` in "${activeTab}"` : ""}.
        </p>
      )}

      {/* Delete Modal */}
      {deleteTarget && (
        <div style={{ position:"fixed", inset:0, background:"rgba(0,0,0,0.65)",
          display:"flex", alignItems:"center", justifyContent:"center", zIndex:1000 }}>
          <div style={{ background:"var(--bg-elevated)", border:"1px solid var(--border)",
            borderRadius:14, padding:"28px 32px", maxWidth:420, width:"90%", textAlign:"center" }}>
            <div style={{ fontSize:36, marginBottom:12 }}>🗑️</div>
            <h3 style={{ margin:"0 0 8px", fontSize:18 }}>Delete Order?</h3>
            <p style={{ color:"var(--text-secondary)", marginBottom:22, fontSize:14 }}>
              This will permanently delete order <strong>Ref #{deleteTarget.refNumber}</strong>. This cannot be undone.
            </p>
            <div style={{ display:"flex", gap:12, justifyContent:"center" }}>
              <button onClick={() => setDeleteTarget(null)} disabled={deleting}
                style={{ padding:"9px 22px", borderRadius:8, border:"1px solid var(--border)",
                  background:"var(--bg-panel)", color:"var(--text-primary)", cursor:"pointer", fontSize:14 }}>
                Cancel
              </button>
              <button onClick={deleteOrder} disabled={deleting}
                style={{ padding:"9px 22px", borderRadius:8, border:"none",
                  background:"#dc2626", color:"#fff", cursor: deleting ? "not-allowed" : "pointer",
                  fontSize:14, fontWeight:600 }}>
                {deleting ? "Deleting…" : "Yes, Delete"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
