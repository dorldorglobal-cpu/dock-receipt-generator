import { Fragment, useEffect, useState } from "react";
import { useNavigate, useLocation } from "react-router-dom";
import { authUrl } from "../lib/auth";

const API = import.meta.env.VITE_API_URL || "http://localhost:4000";

const LOAD_STATUS_COLORS = {
  "Pending":  { bg:"rgba(251,191,36,0.12)",  border:"rgba(251,191,36,0.35)",  text:"#fbbf24" },
  "Booked":   { bg:"rgba(37,99,235,0.12)",   border:"rgba(37,99,235,0.35)",   text:"#60a5fa" },
  "Loaded":   { bg:"rgba(124,58,237,0.12)",  border:"rgba(124,58,237,0.35)",  text:"#a78bfa" },
  "Sailed":   { bg:"rgba(52,211,153,0.12)",  border:"rgba(52,211,153,0.35)",  text:"#34d399" },
  "Arrived":  { bg:"rgba(74,222,128,0.12)",  border:"rgba(74,222,128,0.35)",  text:"#4ade80" },
  "Released": { bg:"rgba(16,185,129,0.18)",  border:"rgba(16,185,129,0.5)",   text:"#10b981" },
};
const ORDER_STATUS_COLORS = {
  "New Order":       { bg:"rgba(96,165,250,0.12)",  border:"rgba(96,165,250,0.35)",  text:"#60a5fa" },
  "Waiting to Sail": { bg:"rgba(251,191,36,0.12)",  border:"rgba(251,191,36,0.35)",  text:"#fbbf24" },
  "Sailed":          { bg:"rgba(52,211,153,0.12)",  border:"rgba(52,211,153,0.35)",  text:"#34d399" },
  "Arrived":         { bg:"rgba(74,222,128,0.12)",  border:"rgba(74,222,128,0.35)",  text:"#4ade80" },
  "Completed":       { bg:"rgba(148,163,184,0.12)", border:"rgba(148,163,184,0.35)", text:"#94a3b8" },
};
function loadSC(s) { return LOAD_STATUS_COLORS[s] || LOAD_STATUS_COLORS["Pending"]; }
function orderSC(s) { return ORDER_STATUS_COLORS[s] || { bg:"rgba(99,102,241,0.1)", border:"rgba(99,102,241,0.3)", text:"#818cf8" }; }

// Styles
const inp  = { padding:"8px 12px", borderRadius:8, border:"1px solid var(--border)",
  background:"var(--bg-input)", color:"var(--text-primary)", fontSize:13, width:"100%", boxSizing:"border-box" };
const lbl  = { fontSize:11, color:"var(--text-muted)", display:"block", marginBottom:4, fontWeight:600, letterSpacing:"0.04em" };
const sec  = (color="#a78bfa") => ({
  fontSize:11, fontWeight:700, color, margin:"18px 0 10px",
  textTransform:"uppercase", letterSpacing:"0.07em", borderBottom:`1px solid var(--border)`, paddingBottom:6,
});

function F({ label, value, onChange, placeholder, type="text", full }) {
  return (
    <div style={full ? { gridColumn:"1/-1" } : {}}>
      <label style={lbl}>{label}</label>
      <input type={type} value={value||""} onChange={e=>onChange(e.target.value)}
        placeholder={placeholder||""} style={inp} />
    </div>
  );
}

// Defined at module level (not inside the component) so React never recreates it
// as a new component type on re-render — that was causing inputs to lose focus
// after every keystroke.
function ConsigneeSection({ vals, set, setAll, book = [], onPick }) {
  const copyConsigneeToNotify = () => setAll(f => ({
    ...f,
    notifyName:    f.consigneeName,
    notifyAddress: f.consigneeAddress,
    notifyPhone:   f.consigneePhone,
    notifyEmail:   f.consigneeEmail,
    notifyTin:     f.consigneeTin,
  }));
  const notifyMatchesConsignee =
    (vals.notifyName || "")    === (vals.consigneeName || "") &&
    (vals.notifyAddress || "") === (vals.consigneeAddress || "") &&
    (vals.notifyPhone || "")   === (vals.consigneePhone || "") &&
    (vals.notifyEmail || "")   === (vals.consigneeEmail || "") &&
    (vals.notifyTin || "")     === (vals.consigneeTin || "");
  return (
    <>
      <div style={{ ...sec(), display:"flex", alignItems:"center", justifyContent:"space-between", gap:12 }}>
        <span>Consignee Info</span>
        {onPick && (
          <select value="" onChange={e=>{ const b = book.find(x=>x._id===e.target.value); if (b) onPick(b); }}
            style={{ ...inp, width:"auto", maxWidth:260, fontSize:11, padding:"4px 8px", textTransform:"none", letterSpacing:0 }}>
            <option value="">📖 Pick from saved consignees…</option>
            {book.map(b => <option key={b._id} value={b._id}>{b.companyName}</option>)}
          </select>
        )}
      </div>
      <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:12 }}>
        <F label="NAME" value={vals.consigneeName} onChange={set("consigneeName")} full />
        <F label="ADDRESS / CITY / COUNTRY" value={vals.consigneeAddress} onChange={set("consigneeAddress")} placeholder="Street, City, Country" full />
        <F label="PHONE" value={vals.consigneePhone} onChange={set("consigneePhone")} placeholder="+1 000 000 0000" />
        <F label="EMAIL" value={vals.consigneeEmail} onChange={set("consigneeEmail")} type="email" />
        <F label="TIN #" value={vals.consigneeTin} onChange={set("consigneeTin")} full />
      </div>
      <div style={{ ...sec(), display:"flex", alignItems:"center", justifyContent:"space-between", gap:12 }}>
        <span>Notify Party Info</span>
        <button type="button" onClick={copyConsigneeToNotify} disabled={notifyMatchesConsignee}
          style={{ fontSize:10, fontWeight:700, letterSpacing:"0.04em", textTransform:"none",
            padding:"4px 10px", borderRadius:6, border:"1px solid var(--border)",
            background: notifyMatchesConsignee ? "var(--bg-panel)" : "rgba(37,99,235,0.15)",
            color: notifyMatchesConsignee ? "var(--text-muted)" : "#60a5fa",
            cursor: notifyMatchesConsignee ? "default" : "pointer" }}>
          {notifyMatchesConsignee ? "✓ Same as Consignee" : "⧉ Same as Consignee"}
        </button>
      </div>
      <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:12 }}>
        <F label="NAME" value={vals.notifyName} onChange={set("notifyName")} full />
        <F label="ADDRESS / CITY / COUNTRY" value={vals.notifyAddress} onChange={set("notifyAddress")} placeholder="Street, City, Country" full />
        <F label="PHONE" value={vals.notifyPhone} onChange={set("notifyPhone")} placeholder="+1 000 000 0000" />
        <F label="EMAIL" value={vals.notifyEmail} onChange={set("notifyEmail")} type="email" />
        <F label="TIN #" value={vals.notifyTin} onChange={set("notifyTin")} full />
      </div>
    </>
  );
}

const BLANK = {
  name:"", vessel:"", pol:"EZ CARGO", pod:"", loaderEmail:"", loaderCc:"", notes:"",
  consigneeName:"FIRST OPTION LOGISTICS LTD", consigneeAddress:"P.O.BOX BT 429, COMMUNITY 2, TEMA", consigneePhone:"+233540127767", consigneeEmail:"godwin.dorldorglobal@gmail.com", consigneeTin:"C0057412421",
  notifyName:"FIRST OPTION LOGISTICS LTD", notifyAddress:"P.O.BOX BT 429, COMMUNITY 2, TEMA", notifyPhone:"+233540127767", notifyEmail:"godwin.dorldorglobal@gmail.com", notifyTin:"C0057412421",
};

// Loader recipients for a POL — the form's own loader email wins, otherwise
// fall back to the warehouse defaults from /config, otherwise EZ Cargo.
// E-Z Cargo's addresses are only for E-Z Cargo (NJ) loads — a warehouse with no CC
// (Savannah, iShip …) gets no CC, and E-Z Cargo's CC never carries over to it.
const isEzCargo = (pol) => /E\s*-?\s*Z\s*CARGO|^NJ$|NEW\s*JERSEY|NEW\s*YORK|NEWARK|ELIZABETH/i.test(pol || "");
const stripEz = (list) => (list || "").split(",").map(s => s.trim()).filter(s => s && !/@e-?zcargo\.com/i.test(s)).join(", ");
function loaderRecipients(form, config) {
  const wh = (config?.warehouses || []).find(w => w.key === form.pol || w.name === form.pol);
  const ez = isEzCargo(form.pol);
  const to = (form.loaderEmail || "").trim() || (wh ? wh.loaderTo : (ez ? "info@e-zcargo.com" : ""));
  let cc   = (form.loaderCc    || "").trim() || (wh ? (wh.loaderCc || "") : (ez ? "shipping@e-zcargo.com" : ""));
  if (!ez) cc = stripEz(cc);
  return { to, cc };
}

// "PARTS / BOXES" block for the loader email (mirrors backend partsBlock)
function partsBlock(parts) {
  const list = (parts || []).filter(p => p.tracking || p.description);
  if (!list.length) return "";
  return [`PARTS / BOXES (${list.length}) — PLEASE LOAD IN THIS CONTAINER`,
    ...list.map(p => [p.owner, p.description, [p.carrier, p.tracking].filter(Boolean).join(" ")].filter(Boolean).join(" — ").toUpperCase())].join("\n");
}

// Parts / boxes on a load + (for a load built from a Ghana email) the approval bar
function LoadPartsBar({ l, onChanged, flash, onApproved }) {
  const [adding, setAdding] = useState(null);   // { owner, carrier, tracking, description }
  const [showEmail, setShowEmail] = useState(false);
  const [busy, setBusy] = useState(false);
  const parts = l.parts || [];
  const saveParts = async (next) => {
    setBusy(true);
    try {
      const r = await fetch(`${API}/api/container-loads/${l._id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ parts: next }) });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || "Save failed");
      onChanged();
    } catch (e) { flash("❌ " + e.message); }
    setBusy(false);
  };
  const approve = async () => {
    if (!window.confirm(`Approve ${l.name}? Its ${(l.orderIds || []).length} car(s) move to the container's status, then the loader email opens for you to review and send.`)) return;
    setBusy(true);
    try {
      const r = await fetch(`${API}/api/container-loads/${l._id}/approve`, { method: "POST" });
      const approved = await r.json().catch(() => null);
      if (!r.ok) throw new Error(approved?.error || "Approve failed");
      flash(`✅ ${l.name} approved`);
      onChanged();
      onApproved?.(approved && approved._id ? approved : l);   // open the loader email
    } catch (e) { flash("❌ " + e.message); }
    setBusy(false);
  };
  const chip = { fontSize: 12, padding: "3px 8px", borderRadius: 6, background: "var(--bg-elevated)", border: "1px solid var(--border)", display: "inline-flex", alignItems: "center", gap: 6 };
  const inpS = { background: "var(--bg-base)", border: "1px solid var(--border)", borderRadius: 6, padding: "4px 8px", color: "var(--text-primary)", fontSize: 12 };
  return (
    <div style={{ padding: "10px 20px", borderTop: "1px solid var(--border)", background: l.needsApproval ? "rgba(245,158,11,0.08)" : "transparent", fontSize: 12 }}>
      {l.needsApproval && (
        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", marginBottom: 8 }}>
          <strong style={{ color: "#d97706" }}>📥 Built from Ghana email — needs approval</strong>
          <span style={{ color: "var(--text-secondary)" }}>
            "{l.fromEmail?.subject}"{l.fromEmail?.receivedAt ? ` · ${new Date(l.fromEmail.receivedAt).toLocaleString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })} ET` : ""}
          </span>
          <button onClick={() => setShowEmail(v => !v)} style={{ ...inpS, cursor: "pointer" }}>{showEmail ? "Hide email" : "View email"}</button>
          <span style={{ flex: 1 }} />
          <button onClick={approve} disabled={busy}
            style={{ padding: "6px 14px", fontSize: 12, fontWeight: 700, borderRadius: 8, background: "#059669", color: "#fff", border: "none", cursor: "pointer", opacity: busy ? 0.6 : 1 }}>
            ✅ Approve load
          </button>
        </div>
      )}
      {l.needsApproval && (l.emailWarnings || []).map((w, i) => (
        <div key={i} style={{ color: "#dc2626", fontWeight: 600, marginBottom: 4 }}>⚠️ {w}</div>
      ))}
      {showEmail && (
        <pre style={{ whiteSpace: "pre-wrap", fontFamily: "inherit", fontSize: 12, maxHeight: 260, overflowY: "auto", background: "var(--bg-base)", border: "1px solid var(--border)", borderRadius: 8, padding: 10, margin: "6px 0" }}>
          {(l.fromEmail?.body || "").replace(/\n\s*\n\s*\n+/g, "\n\n")}
        </pre>
      )}
      <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
        <span style={{ color: "var(--text-secondary)", fontWeight: 600 }}>📦 Parts / boxes:</span>
        {!parts.length && <span style={{ color: "var(--text-muted)" }}>none</span>}
        {parts.map((p, i) => (
          <span key={i} style={chip} title="Goes on the loader email">
            {[p.owner, p.description, [p.carrier, p.tracking].filter(Boolean).join(" ")].filter(Boolean).join(" — ")}
            <span onClick={() => !busy && saveParts(parts.filter((_, j) => j !== i))} style={{ color: "#f87171", cursor: "pointer", fontWeight: 700 }} title="Remove">✕</span>
          </span>
        ))}
        {adding ? (
          <span style={{ display: "inline-flex", gap: 4, flexWrap: "wrap" }}>
            <input placeholder="Owner" value={adding.owner} onChange={e => setAdding(a => ({ ...a, owner: e.target.value }))} style={{ ...inpS, width: 120 }} />
            <input placeholder="What (e.g. 2 boxes)" value={adding.description} onChange={e => setAdding(a => ({ ...a, description: e.target.value }))} style={{ ...inpS, width: 120 }} />
            <input placeholder="Carrier" value={adding.carrier} onChange={e => setAdding(a => ({ ...a, carrier: e.target.value }))} style={{ ...inpS, width: 80 }} />
            <input placeholder="Tracking #" value={adding.tracking} onChange={e => setAdding(a => ({ ...a, tracking: e.target.value }))} style={{ ...inpS, width: 150 }} />
            <button disabled={busy || !(adding.tracking || adding.description)} onClick={async () => { await saveParts([...parts, adding]); setAdding(null); }} style={{ ...inpS, cursor: "pointer", fontWeight: 600 }}>Add</button>
            <button onClick={() => setAdding(null)} style={{ ...inpS, cursor: "pointer" }}>Cancel</button>
          </span>
        ) : (
          <button onClick={() => setAdding({ owner: "", carrier: "", tracking: "", description: "" })} style={{ ...inpS, cursor: "pointer" }}>+ Add part</button>
        )}
      </div>
    </div>
  );
}

// Build email draft on frontend (mirrors backend logic)
function buildDraft(form, orders, config) {
  const dest    = (form.pod || "DESTINATION").toUpperCase();
  const cust    = orders[0]?.customerName || "";
  const subject = `${form.name} CONTAINER TO ${dest} - ${cust}`.trim();

  const cBlock = [
    "CONSIGNEE INFO",
    form.consigneeName    || "—",
    form.consigneeAddress || "—",
    form.consigneePhone   ? `TEL: ${form.consigneePhone}`   : null,
    form.consigneeEmail   ? `EMAIL: ${form.consigneeEmail}` : null,
    form.consigneeTin     ? `TIN#: ${form.consigneeTin}`    : null,
  ].filter(Boolean).join("\n");

  const nBlock = [
    "NOTIFY PARTY INFO",
    form.notifyName    || "—",
    form.notifyAddress || "—",
    form.notifyPhone   ? `TEL: ${form.notifyPhone}`   : null,
    form.notifyEmail   ? `EMAIL: ${form.notifyEmail}` : null,
    form.notifyTin     ? `TIN#: ${form.notifyTin}`    : null,
  ].filter(Boolean).join("\n");

  const unitLines = orders.map(o => {
    const ymm = [o.year, o.make, o.model].filter(Boolean).join(" ") || "—";
    return `${ymm}   ${o.vin || "—"}`;
  }).join("\n");

  const partLines = partsBlock(form.parts);

  const body = [
    `SEE ATTACHED LOAD LIST FOR CONTAINER TO ${dest}`,
    `PLEASE CONFIRM THIS UNIT AND ITS TITLE`,
    ``,
    cBlock,
    ``,
    nBlock,
    ``,
    unitLines,
    ``,
    ...(partLines ? [partLines, ``] : []),
    `Thank you,`,
    `Dor Ldor Global`,
  ].join("\n");

  return { ...loaderRecipients(form, config), subject, body };
}

export default function Containers() {
  const navigate = useNavigate();
  const location = useLocation();
  const [loads,     setLoads]     = useState([]);
  const [allOrders, setAllOrders] = useState([]);
  const [search,    setSearch]    = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [expanded,  setExpanded]  = useState({});
  const [msg,       setMsg]       = useState("");

  // New load modal
  const [showNew,     setShowNew]     = useState(false);
  const [form,        setForm]        = useState(BLANK);
  const [orderSearch, setOrderSearch] = useState("");
  const [warehouseFilter, setWarehouseFilter] = useState("all");
  const [picked,      setPicked]      = useState([]);
  const [creating,    setCreating]    = useState(false);
  const [config,      setConfig]      = useState({ warehouses: [], pods: ["TEMA","LAGOS","LOME","COTONOU"] });
  const [consigneeBook, setConsigneeBook] = useState([]);
  const loadConsigneeBook = () =>
    fetch(`${API}/api/address-book?type=consignee`).then(r=>r.json())
      .then(d => setConsigneeBook(Array.isArray(d) ? d : [])).catch(()=>{});

  // Email preview modal
  const [emailModal,  setEmailModal]  = useState(null); // { loadId, to, cc, subject, body }
  const [sendingEmail,setSendingEmail]= useState(false);

  // Billing summary modal
  const [billingLoad,   setBillingLoad]   = useState(null);
  const [billingRows,   setBillingRows]   = useState([]);
  const [billingLoading,setBillingLoading]= useState(false);
  const [extraLines,    setExtraLines]    = useState([]); // [{ label, amount, mode }]
  const [discountLines, setDiscountLines] = useState([]); // [{ label, amount }] — typed but not applied yet
  const [appliedDiscounts, setAppliedDiscounts] = useState([]); // load.discounts — saved on each invoice
  const [discountBusy, setDiscountBusy] = useState(false);
  const [rowAdj, setRowAdj] = useState(null); // { orderId, invoiceId, refNumber, kind, label, amount } — + line / + discount on one order
  const [sendingAll,    setSendingAll]    = useState(false);
  const [sendResults,   setSendResults]   = useState(null);
  const [sendPreview,   setSendPreview]   = useState(null); // { to, subject, body }
  const [draftBl,       setDraftBl]       = useState(null); // { found, name, orderRef } | null while checking

  // Edit modal
  const [editLoad,    setEditLoad]    = useState(null);
  const [editForm,    setEditForm]    = useState({});
  const [editTab,     setEditTab]     = useState("details"); // details | consignee | orders | docs
  const [savingEdit,  setSavingEdit]  = useState(false);
  const [addOrderSearch, setAddOrderSearch] = useState("");
  const [addOrderResults, setAddOrderResults] = useState([]);
  const [addingOrder, setAddingOrder] = useState(false);
  const [loadFiles,   setLoadFiles]   = useState([]);
  const [uploadingDoc, setUploadingDoc] = useState(false);
  const [parsedBL,    setParsedBL]    = useState(null);
  const [dragOver,    setDragOver]    = useState(false);
  const [renamingFile, setRenamingFile] = useState(null); // { id, name }
  const [draftBlEmail, setDraftBlEmail] = useState(null); // { to, subject, body }
  const [sendingDraftBl, setSendingDraftBl] = useState(false);
  const [editingLoadName, setEditingLoadName] = useState(null); // { id, value }

  const saveLoadName = async (id, name) => {
    const trimmed = name.trim();
    if (!trimmed) return setEditingLoadName(null);
    await fetch(`${API}/api/container-loads/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: trimmed }),
    });
    setEditingLoadName(null);
    refresh();
  };

  const [loadChanges, setLoadChanges] = useState([]);   // changed lists Ghana sent for existing loads
  const [scanningGhana, setScanningGhana] = useState(false);
  const refresh = () => {
    fetch(`${API}/api/container-loads`).then(r=>r.json()).then(d=>setLoads(Array.isArray(d)?d:[])).catch(()=>{});
    fetch(`${API}/api/container-loads/approvals`).then(r=>r.json()).then(d=>setLoadChanges(d.changes || [])).catch(()=>{});
    window.dispatchEvent(new Event("badges-changed"));   // sidebar Containers count
    fetch(`${API}/api/orders`).then(r=>r.json())
      .then(d => setAllOrders(Array.isArray(d)?d:[]))
      .catch(()=>{});
  };
  useEffect(refresh, []);
  useEffect(() => {
    fetch(`${API}/api/container-loads/config`).then(r=>r.json())
      .then(d => d && setConfig(c => ({ warehouses: d.warehouses || [], pods: d.pods || c.pods })))
      .catch(()=>{});
    loadConsigneeBook();
  }, []);

  // Auto-open billing modal when returning from OrderDetails (e.g. after invoice generation)
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const billingId = params.get("billing");
    if (!billingId || loads.length === 0) return;
    const load = loads.find(l => l._id === billingId);
    if (!load) return;
    // Clear the param from URL without re-rendering
    navigate(location.pathname, { replace: true });
    setBillingLoad(load);
    setBillingRows([]);
    setSendResults(null);
    setExtraLines([]);
    setDiscountLines([]);
    setBillingLoading(true);
    fetch(`${API}/api/container-loads/${load._id}/billing-summary`)
      .then(r => r.json())
      .then(d => { setBillingRows(d.rows || []); setAppliedDiscounts(d.load?.discounts || []); })
      .catch(() => {})
      .finally(() => setBillingLoading(false));
  }, [location.search, loads]); // eslint-disable-line

  // Container shipping lines already in the system (rate table + earlier loads) for the dropdown
  const [rateLines, setRateLines] = useState([]);
  useEffect(() => {
    fetch(`${API}/api/pricing?type=ocean`).then(r => r.json())
      .then(d => Array.isArray(d) && setRateLines(d.filter(r => String(r.requestType || "").toUpperCase() === "CONTAINER").map(r => r.shippingLine)))
      .catch(() => {});
  }, []);
  const containerLines = [...new Set([...rateLines, ...loads.map(l => l.shippingLine)]
    .map(s => String(s || "").trim().toUpperCase()).filter(Boolean))].sort();

  // ?newload=<orderId,orderId…> (from Inventory → Start a load): open New Load with those
  // cars ticked, the warehouse / destination / consignee taken from the first car
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const ids = (params.get("newload") || "").split(",").filter(Boolean);
    if (!ids.length || !allOrders.length) return;
    navigate(location.pathname, { replace: true });
    const avail = allOrders.filter(o => ids.includes(o._id) && !loadedIds.has(o._id));
    if (!avail.length) { flash("⚠️ Those cars are already on a load"); return; }
    const first = avail[0];
    const loc = String(first.deliveryLocation || "").toUpperCase();
    const wh = (config.warehouses || []).find(w => loc.includes(w.key) || loc.includes(String(w.name || "").toUpperCase()))
      || (/E\s*-?\s*Z\s*CARGO/.test(loc) ? (config.warehouses || []).find(w => w.key === "EZ CARGO") : null);
    const d = new Date();
    const name = `${first.refNumber} LOAD-${d.toLocaleString("en-US", { month: "short" }).toUpperCase()}${d.getDate()}`;
    const addr = [first.consigneeAddress, first.consigneeCity, first.consigneeCountry].filter(Boolean).join(", ");
    setForm({ ...BLANK, name,
      pol: wh ? wh.key : BLANK.pol,
      loaderEmail: wh ? wh.loaderTo : "", loaderCc: wh ? (wh.loaderCc || "") : "",
      pod: first.pod || "", vessel: first.vessel || "",
      ...(first.consigneeName ? { consigneeName: first.consigneeName, consigneeAddress: addr || BLANK.consigneeAddress } : {}),
    });
    setOrderSearch(""); setWarehouseFilter("all");
    setPicked(avail.map(o => o._id));
    setShowNew(true);
    if (avail.length < ids.length) flash(`⚠️ ${ids.length - avail.length} of the ticked cars are already on a load — left out`);
  }, [location.search, allOrders, config.warehouses]); // eslint-disable-line

  // Auto-expand + scroll to a specific load when ?load=<id> is in the URL
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const loadId = params.get("load");
    if (!loadId || loads.length === 0) return;
    const found = loads.find(l => l._id === loadId);
    if (!found) return;
    navigate(location.pathname, { replace: true });
    setExpanded(p => ({ ...p, [loadId]: true }));
    setTimeout(() => {
      const el = document.getElementById(`load-${loadId}`);
      if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 100);
  }, [location.search, loads]); // eslint-disable-line

  const flash = (m) => { setMsg(m); setTimeout(()=>setMsg(""),4000); };
  const setF  = k => v => setForm(f=>({...f,[k]:v}));
  const setEF = k => v => setEditForm(f=>({...f,[k]:v}));

  // Pick a POL warehouse → also drop in that warehouse's loader email/cc
  const pickPol = (pol) => {
    const wh = (config.warehouses || []).find(w => w.key === pol);
    setForm(f => ({ ...f, pol,
      loaderEmail: wh ? wh.loaderTo : f.loaderEmail,
      loaderCc:    wh ? wh.loaderCc : f.loaderCc,
    }));
  };
  const setEditPol = (pol) => {
    const wh = (config.warehouses || []).find(w => w.key === pol);
    setEditForm(f => ({ ...f, pol,
      loaderEmail: wh ? wh.loaderTo : f.loaderEmail,
      loaderCc:    wh ? wh.loaderCc : f.loaderCc,
    }));
  };

  // Apply a saved consignee-book entry to the form (consignee + notify fields).
  const applyConsignee = (entry, setter) => {
    if (!entry) return;
    const notifyLine = (entry.notes || "").split("\n").find(l => /^NOTIFY:/i.test(l));
    const [nName, nAddr, nPhone, nEmail, nTin] = notifyLine
      ? notifyLine.replace(/^NOTIFY:\s*/i, "").split("|").map(s => s.trim())
      : [];
    const tinLine = (entry.notes || "").match(/TIN#:\s*(.+)/i);
    setter(f => ({
      ...f,
      consigneeName:    entry.companyName || "",
      consigneeAddress: entry.address || "",
      consigneePhone:   entry.phone || "",
      consigneeEmail:   entry.email || "",
      consigneeTin:     tinLine ? tinLine[1].trim() : (f.consigneeTin || ""),
      notifyName:    nName  || entry.companyName || "",
      notifyAddress: nAddr  || entry.address || "",
      notifyPhone:   nPhone || entry.phone || "",
      notifyEmail:   nEmail || entry.email || "",
      notifyTin:     nTin   || "",
    }));
  };

  // Split a flat per-container BAF amount evenly across the cars in the load
  // and write it to each order's charges. Prompts for the amount ($400 default).
  // Container discounts — Apply splits it across each car's invoice (saved);
  // the load keeps the record so an applied discount shows and isn't added twice.
  const refreshBilling = async (load) => {
    const ds = await (await fetch(`${API}/api/container-loads/${load._id}/billing-summary`)).json();
    setBillingRows(ds.rows || []);
    setAppliedDiscounts(ds.load?.discounts || []);
  };
  const applyDiscount = async (i) => {
    const line = discountLines[i];
    const already = appliedDiscounts.reduce((s, d) => s + Number(d.amount || 0), 0);
    if (appliedDiscounts.length && !window.confirm(
      `This load already has $${already.toFixed(2)} in discounts applied (${appliedDiscounts.map(d => d.label).join(", ")}).\n\nAdd another $${Number(line.amount).toFixed(2)} discount?`)) return;
    setDiscountBusy(true);
    try {
      const r = await fetch(`${API}/api/container-loads/${billingLoad._id}/discounts`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label: line.label, amount: line.amount }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "Couldn't apply the discount");
      setDiscountLines(p => p.filter((_, j) => j !== i));
      await refreshBilling(billingLoad);
      flash(`✅ Discount of $${Number(line.amount).toFixed(2)} split across the invoices`);
    } catch (e) { flash("❌ " + e.message); }
    setDiscountBusy(false);
  };
  // Save a typed "+ Add line" — same as a discount's Apply: it goes on the invoices and
  // stays on the load, so it's still there after Billing is closed
  const saveExtraLine = async (i) => {
    const { label, amount, mode } = extraLines[i];
    const same = appliedDiscounts.filter(d => d.kind === "charge" && d.label.trim().toLowerCase() === label.trim().toLowerCase());
    if (same.length && !window.confirm(
      `This load already has ${same.map(d => `"${d.label}" $${Number(d.amount).toFixed(2)}`).join(", ")}.\n\nAdd another $${Number(amount).toFixed(2)}?`)) return;
    setDiscountBusy(true);
    try {
      const r = await fetch(`${API}/api/container-loads/${billingLoad._id}/discounts`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "charge", label, amount, mode }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "Couldn't save the line");
      setExtraLines(p => p.filter((_, j) => j !== i));
      await refreshBilling(billingLoad);
      flash(`✅ "${label}" $${Number(amount).toFixed(2)} saved`);
    } catch (e) { flash("❌ " + e.message); }
    setDiscountBusy(false);
  };
  // Discount on one billing row = the minus lines on its invoice (container or per-order)
  const rowDiscount = (row) => (row.invoice?.items || []).reduce((s, i) => s + (Number(i.amount) < 0 ? -Number(i.amount) : 0), 0);
  const applyRowAdj = async () => {
    const { invoiceId, refNumber, kind, label, amount } = rowAdj;
    // Only this order's own adjustments count here — a container-wide split is separate
    const existing = appliedDiscounts.filter(d => (d.kind || "discount") === kind && (d.perInvoice || []).length === 1
      && String(d.perInvoice[0].invoiceId) === String(invoiceId));
    const what = kind === "charge" ? "line" : "discount";
    if (existing.length && !window.confirm(
      `#${refNumber} already has its own ${what}: ${existing.map(d => `${d.label} $${Number(d.amount).toFixed(2)}`).join(", ")}.\n\n` +
      `Add another $${Number(amount).toFixed(2)} ${what} to #${refNumber} only?`)) return;
    setDiscountBusy(true);
    try {
      const r = await fetch(`${API}/api/container-loads/${billingLoad._id}/discounts`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind, label, amount, invoiceId }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "Couldn't save it");
      // Safety: while a deploy is rolling out, an older server can ignore invoiceId
      // and split across every order — undo that right away instead of keeping it
      const saved = (d.discounts || [])[(d.discounts || []).length - 1];
      if (saved && ((saved.perInvoice || []).length !== 1 || String(saved.perInvoice[0].invoiceId) !== String(invoiceId))) {
        await fetch(`${API}/api/container-loads/${billingLoad._id}/discounts/${saved._id}`, { method: "DELETE" });
        await refreshBilling(billingLoad);
        throw new Error("The server is still updating and spread it across all orders — it was undone. Try again in a minute.");
      }
      setRowAdj(null);
      await refreshBilling(billingLoad);
      flash(`✅ ${kind === "charge" ? "Line" : "Discount"} of $${Number(amount).toFixed(2)} added to #${refNumber}`);
    } catch (e) { flash("❌ " + e.message); }
    setDiscountBusy(false);
  };
  const removeDiscount = async (disc) => {
    if (!window.confirm(`Remove "${disc.label}" ($${Number(disc.amount).toFixed(2)}) from ${(disc.perInvoice || []).length > 1 ? "every invoice" : "the invoice"}?`)) return;
    setDiscountBusy(true);
    try {
      const r = await fetch(`${API}/api/container-loads/${billingLoad._id}/discounts/${disc._id}`, { method: "DELETE" });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "Couldn't remove the discount");
      await refreshBilling(billingLoad);
      flash("✅ Removed");
    } catch (e) { flash("❌ " + e.message); }
    setDiscountBusy(false);
  };
  // Edit a saved line: name, amount, and which order it's on ("all" = split across the open invoices)
  const [editLine, setEditLine] = useState(null);   // { id, label, amount, target }
  const saveEditLine = async () => {
    const amount = parseFloat(editLine.amount);
    if (!(amount > 0)) { flash("❌ Enter an amount"); return; }
    setDiscountBusy(true);
    try {
      const r = await fetch(`${API}/api/container-loads/${billingLoad._id}/discounts/${editLine.id}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label: editLine.label, amount, invoiceId: editLine.target }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "Couldn't save it");
      setEditLine(null);
      await refreshBilling(billingLoad);
      flash("✅ Line updated on the invoice(s)");
    } catch (e) { flash("❌ " + e.message); }
    setDiscountBusy(false);
  };
  // Split between orders / New line — how a saved container-wide line shows on the Combined invoice
  const setLineMode = async (disc, mode) => {
    setDiscountBusy(true);
    try {
      const r = await fetch(`${API}/api/container-loads/${billingLoad._id}/discounts/${disc._id}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mode }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "Couldn't change it");
      setAppliedDiscounts(d.discounts || []);
      flash(`✅ "${disc.label}" will show as ${mode === "split" ? "split between orders" : "a new line"} on the combined invoice`);
    } catch (e) { flash("❌ " + e.message); }
    setDiscountBusy(false);
  };

  const [bafBusy, setBafBusy] = useState(false);
  // fee: "baf" (container BAF, $400) or "hybrid" (Hybrid/Electric surcharge, $750 per container)
  const splitBaf = async (load, fee = "baf") => {
    const name = fee === "hybrid" ? "Hybrid/Electric surcharge" : "BAF";
    const hybrids = billingRows.filter(r => /^(hybrid|electric)$/i.test(r.fuelType || ""));
    if (fee === "hybrid" && !hybrids.length) {
      flash("❌ No cars in this load are marked Hybrid or Electric — set the fuel type on the order first");
      return;
    }
    const carCount = fee === "hybrid" ? hybrids.length : (billingRows.length || (load.orderIds || []).length);
    const which = fee === "hybrid" ? ` (${hybrids.map(r => "#" + r.refNumber).join(", ")})` : "";
    const input = window.prompt(
      `Split the container ${name} across ${carCount} car(s)${which}.\n\nTotal ${name} for the full container:`, fee === "hybrid" ? "750" : "400");
    if (input === null) return;
    const amount = parseFloat(input);
    if (!(amount > 0)) { flash("❌ Enter a valid amount"); return; }
    setBafBusy(true);
    try {
      const r = await fetch(`${API}/api/container-loads/${load._id}/split-baf`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ amount, fee }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "Failed");
      const per = d.results.map(x => `$${x.perCar}`).join(" / ");
      let msg = `✅ ${name} split: ${per} across ${d.count} car(s)`;
      if (d.invoicedCount) msg += ` — ⚠️ ${d.invoicedCount} order(s) already invoiced; regenerate those invoices to apply the new ${name}`;
      flash(msg);
      // refresh billing summary
      const rs = await fetch(`${API}/api/container-loads/${load._id}/billing-summary`);
      const ds = await rs.json();
      setBillingRows(ds.rows || []);
      setAppliedDiscounts(ds.load?.discounts || []);
    } catch (e) {
      flash("❌ " + e.message);
    } finally {
      setBafBusy(false);
    }
  };

  // Record one container-wide payment: marks every unpaid invoice in the load
  // as paid for its own remaining balance. For when a customer pays for the
  // whole container at once and you don't want to open each invoice by VIN.
  const [paidBusy, setPaidBusy] = useState(false);
  const [payForm, setPayForm]   = useState(null); // { method, date, reference }
  const todayStr = () => new Date().toISOString().slice(0, 10);
  // partial = Record Payment (an amount, applied to the invoices in order); else Mark All Paid
  const openPayForm = (partial = false) => {
    const unpaid = billingRows.filter(r => r.invoice && r.invoice.status !== "paid");
    if (!unpaid.length) { flash("Nothing to mark — every invoice in this load is already paid or not generated"); return; }
    setPayForm({ method: "Wire", date: todayStr(), reference: "", partial, amount: "" });
  };
  // What each open invoice still owes, oldest invoice # first (same order the server uses)
  const owedRows = () => billingRows
    .filter(r => r.invoice && r.invoice.status !== "paid")
    .map(r => ({ ref: r.refNumber, num: r.invoice.invoiceNumber,
      owed: Math.max(0, Number(r.invoice.total || 0) - (r.invoice.payments || []).reduce((s, p) => s + Number(p.amount || 0), 0)) }))
    .filter(x => x.owed > 0.005)
    .sort((a, b) => String(a.num).localeCompare(String(b.num)));
  const submitPayForm = async () => {
    const load = billingLoad;
    const { method, date, reference, partial } = payForm;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || isNaN(new Date(date).getTime())) {
      flash("❌ Enter the date as YYYY-MM-DD"); return;
    }
    const amount = parseFloat(payForm.amount);
    if (partial && !(amount > 0)) { flash("❌ Enter the amount received"); return; }
    setPaidBusy(true);
    try {
      const r = await fetch(`${API}/api/container-loads/${load._id}/${partial ? "record-payment" : "mark-all-paid"}`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ method, date, reference, ...(partial ? { amount } : {}) }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "Failed");
      let msg = partial
        ? `✅ $${d.totalRecorded.toLocaleString()} recorded — ${d.paidCount} invoice(s) paid in full${d.partCount ? `, ${d.partCount} part-paid` : ""}${d.unapplied > 0 ? ` · ⚠️ $${d.unapplied.toLocaleString()} more than the load owed — not applied` : ""}`
        : `✅ Marked ${d.paidCount} invoice(s) paid — $${d.totalRecorded.toLocaleString()} recorded`;
      if (d.ordersWithoutInvoice?.length) msg += ` · ⚠️ no invoice yet for ${d.ordersWithoutInvoice.join(", ")}`;
      flash(msg);
      setPayForm(null);
      const rs = await fetch(`${API}/api/container-loads/${load._id}/billing-summary`);
      const ds = await rs.json();
      setBillingRows(ds.rows || []);
      setAppliedDiscounts(ds.load?.discounts || []);
    } catch (e) {
      flash("❌ " + e.message);
    } finally {
      setPaidBusy(false);
    }
  };

  // Available orders: Container type, NOT Canceled, NO existing booking number, NOT already in a load
  const loadedIds = new Set(loads.flatMap(l=>(l.orderIds||[]).map(o=>o._id||o)));
  const availableOrders = allOrders.filter(o =>
    o.requestType === "Container" &&
    o.status !== "Canceled" &&
    !o.bookingNumber &&
    !loadedIds.has(o._id)
  );
  // Normalize warehouse names to short labels for filter buttons
  const whLabel = (loc) => {
    const l = (loc || "").toUpperCase();
    if (/cedars/i.test(l))   return "CEDARS";
    if (/iship/i.test(l))    return "iSHIP";
    if (/savannah/i.test(l)) return "SAVANNAH";
    if (/ezcargo|ez cargo/i.test(l)) return "EZ CARGO";
    return loc || "—";
  };
  const availWarehouses = [...new Set(availableOrders.map(o => whLabel(o.deliveryLocation)).filter(w => w && w !== "—"))].sort();

  const filteredAvail = availableOrders.filter(o => {
    const s = orderSearch.toLowerCase();
    const matchSearch = !s || `${o.refNumber} ${o.vin} ${o.customerName} ${o.make} ${o.model}`.toLowerCase().includes(s);
    const matchWh = warehouseFilter === "all" || whLabel(o.deliveryLocation) === warehouseFilter;
    return matchSearch && matchWh;
  });

  const togglePick = id => {
    setPicked(p => {
      const isAdding = !p.includes(id);
      const next = isAdding ? [...p, id] : p.filter(x=>x!==id);
      if (isAdding && p.length === 0) {
        const o = availableOrders.find(x=>x._id===id);
        if (o) {
          const addr = [o.consigneeAddress, o.consigneeCity, o.consigneeCountry].filter(Boolean).join(", ");
          setForm(f=>({
            ...f,
            consigneeName:    f.consigneeName    || o.consigneeName || "",
            consigneeAddress: f.consigneeAddress || addr            || "",
            pod:              f.pod              || o.pod           || "",
            vessel:           f.vessel           || o.vessel        || "",
          }));
        }
      }
      return next;
    });
  };

  const openNew = () => {
    const d = new Date();
    const name = `LOAD-${d.toLocaleString("en-US",{month:"short"}).toUpperCase()}${d.getDate()}`;
    const wh = (config.warehouses || []).find(w => w.key === BLANK.pol);
    setForm({ ...BLANK, name,
      loaderEmail: wh ? wh.loaderTo : "",
      loaderCc:    wh ? wh.loaderCc : "" });
    setPicked([]); setOrderSearch(""); setWarehouseFilter("all"); setShowNew(true);
  };

  const createLoad = async () => {
    if (!picked.length) return alert("Select at least one order");
    setCreating(true);
    try {
      const res  = await fetch(`${API}/api/container-loads`, {
        method:"POST", headers:{"Content-Type":"application/json"},
        body: JSON.stringify({ ...form, orderIds: picked }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error||"Failed");

      setShowNew(false);
      refresh();
      loadConsigneeBook(); // backend auto-saved this consignee — pull it in

      // Build email draft and open preview modal
      const pickedOrders = availableOrders.filter(o=>picked.includes(o._id));
      const draft = buildDraft(form, pickedOrders, config);
      setEmailModal({ loadId: data._id, ...draft });
    } catch(e) { flash("❌ "+e.message); }
    setCreating(false);
  };

  const sendEmail = async () => {
    setSendingEmail(true);
    try {
      const { loadId, to, cc, subject, body } = emailModal;
      const res = await fetch(`${API}/api/container-loads/${loadId}/send-email`, {
        method:"POST", headers:{"Content-Type":"application/json"},
        body: JSON.stringify({ to, cc, subject, body }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error||"Failed");
      const c = data.customers;
      flash("✅ Email sent to "+to
        + (c?.sent.length ? ` · copy sent to ${c.sent.join(", ")}` : "")
        + (c?.failed.length ? " · ⚠️ customer copy failed" : "")
        + (c?.noEmail.length ? ` · ⚠️ no customer email on ${c.noEmail.join(", ")}` : ""));
      setEmailModal(null);
      refresh();
    } catch(e) { flash("❌ "+e.message); }
    setSendingEmail(false);
  };

  const openEdit = l => {
    setEditLoad(l);
    setEditForm({
      bookingNumber:    l.bookingNumber    || "",
      containerNumber:  l.containerNumber  || "",
      sealNumber:       l.sealNumber       || "",
      sailCutoff:       l.sailCutoff       || "",
      arrivalDate:      l.arrivalDate      || "",
      status:           l.status           || "Pending",
      vessel:           l.vessel           || "",
      shippingLine:     l.shippingLine     || "",
      pol:              l.pol              || "",
      pod:              l.pod              || "",
      loaderEmail:      l.loaderEmail      || "",
      loaderCc:         l.loaderCc         || "",
      notes:            l.notes            || "",
      consigneeName:    l.consigneeName    || "",
      consigneeAddress: l.consigneeAddress || "",
      consigneePhone:   l.consigneePhone   || "",
      consigneeEmail:   l.consigneeEmail   || "",
      consigneeTin:     l.consigneeTin     || "",
      notifyName:       l.notifyName       || "",
      notifyAddress:    l.notifyAddress    || "",
      notifyPhone:      l.notifyPhone      || "",
      notifyEmail:      l.notifyEmail      || "",
      notifyTin:        l.notifyTin        || "",
    });
    setEditTab("details");
    setLoadFiles([]);
    setParsedBL(null);
    fetchLoadFiles(l._id);
  };

  const saveEdit = async () => {
    setSavingEdit(true);
    try {
      const res = await fetch(`${API}/api/container-loads/${editLoad._id}`, {
        method:"PATCH", headers:{"Content-Type":"application/json"},
        body: JSON.stringify(editForm),
      });
      if (!res.ok) { const d=await res.json(); throw new Error(d.error||"Failed"); }
      loadConsigneeBook();
      flash("✅ Load updated");
      setEditLoad(null);
      refresh();
    } catch(e) { flash("❌ "+e.message); }
    setSavingEdit(false);
  };

  const openEmailFromLoad = l => {
    const orders = l.orderIds || [];
    const draft  = buildDraft(l, orders);
    setEmailModal({ loadId: l._id, ...draft });
  };

  const deleteLoad = async l => {
    if (!window.confirm(`Delete load "${l.name}"?`)) return;
    await fetch(`${API}/api/container-loads/${l._id}`, { method:"DELETE" });
    refresh();
  };

  // Collapse a single order's own status into the 3 buckets the top tabs use.
  const orderBucket = (status) => {
    if (status === "Completed") return "completed";
    if (status === "Sailed" || status === "Arrived" || status === "Paid") return "sailed";
    return "pending"; // New Order, Awaiting Pickup, Picked Up, Delivered, Waiting to Sail, Problem/Hold
  };
  // Bucket from the load's own status field — this is a direct, explicit
  // action (Draft BL upload, or the Released button) and should always be
  // reflected even if the individual orders haven't all caught up yet.
  const loadOwnBucket = (status) => {
    if (status === "Released") return "completed";
    if (status === "Sailed" || status === "Arrived") return "sailed";
    return "pending";
  };
  // The container page should coincide with the individual orders' statuses,
  // bucketed by the weakest-link (least advanced) order (ignoring Canceled
  // orders, which shouldn't hold the whole container back) — but a load's
  // own explicit status (e.g. manually marked Sailed or Released) wins if
  // it's further along than what the orders show.
  // A "pending" load with a booking number on file gets its own "booked" bucket.
  const BUCKET_RANK = { pending:0, booked:0, sailed:1, completed:2 };
  const loadBucket = (l) => {
    const orders = (l.orderIds||[]).filter(o => o.status !== "Canceled");
    const fromOrders = orders.length ? orders.reduce((worst, o) => {
      const b = orderBucket(o.status);
      return BUCKET_RANK[b] < BUCKET_RANK[worst] ? b : worst;
    }, "completed") : "pending";
    const fromLoad = loadOwnBucket(l.status);
    const base = BUCKET_RANK[fromLoad] > BUCKET_RANK[fromOrders] ? fromLoad : fromOrders;
    if (base === "pending" && l.bookingNumber) return "booked";
    return base;
  };
  const STATUS_TABS = [
    { value:"all",       label:"All",           color:"var(--text-secondary)" },
    { value:"hold",      label:"🚨 Customs Hold", color:"#fb7185" },
    { value:"pending",   label:"New / Pending",  color:"#fbbf24" },
    { value:"booked",    label:"Booked",         color:"#60a5fa" },
    { value:"sailed",    label:"Sailed",         color:"#34d399" },
    { value:"completed", label:"Completed",      color:"#94a3b8" },
  ];
  const statusCounts = { all: loads.length, hold:0, pending:0, booked:0, sailed:0, completed:0 };
  loads.forEach(l => {
    statusCounts[loadBucket(l)]++;
    if (l.customsHold) statusCounts.hold++;
  });

  const filtered = loads.filter(l => {
    if (statusFilter === "hold") return l.customsHold;
    if (statusFilter !== "all" && loadBucket(l) !== statusFilter) return false;
    const s = search.toLowerCase();
    if (!s) return true;
    return `${l.name} ${l.bookingNumber} ${l.vessel} ${l.containerNumber}`
      .toLowerCase().includes(s)
      || (l.orderIds||[]).some(o=>
          `${o.vin||""} ${o.customerName||""} ${o.refNumber||""}`.toLowerCase().includes(s));
  });

  const TABS = [
    { id:"details",   label:"📋 Details" },
    { id:"consignee", label:"👤 Consignee & Notify" },
    { id:"orders",    label:`📦 Orders (${editLoad ? (editLoad.orderIds||[]).length : 0})` },
    { id:"docs",      label:`📄 Docs${loadFiles.length ? ` (${loadFiles.length})` : ""}` },
  ];

  const fetchLoadFiles = async (loadId) => {
    try {
      const r = await fetch(`${API}/api/container-loads/${loadId}/files`);
      const d = await r.json();
      setLoadFiles(Array.isArray(d) ? d : []);
    } catch (_) { setLoadFiles([]); }
  };

  const uploadDocFile = async (file, label = "Document") => {
    if (!editLoad) return;
    setUploadingDoc(true);
    try {
      const fd = new FormData();
      fd.append("file", file);
      fd.append("label", label);
      const r = await fetch(`${API}/api/container-loads/${editLoad._id}/upload`, { method: "POST", body: fd });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "Upload failed");
      setEditLoad(d);
      await fetchLoadFiles(editLoad._id);
      if (d.parsed && Object.values(d.parsed).some(v => v && (typeof v === "string" ? v.length : v.length))) {
        setParsedBL(d.parsed);
        flash("✅ Uploaded and parsed — review fields below");
      } else {
        flash("✅ File uploaded");
      }
    } catch (e) {
      flash("❌ " + e.message);
    } finally {
      setUploadingDoc(false);
    }
  };

  const openDraftBlEmail = (load) => {
    const orders = (load.orderIds || []);
    const booking = load.bookingNumber || "";
    const vessel  = load.vessel || "";
    const pol     = load.pol || "";
    const pod     = load.pod || "";
    const customerEmail = orders[0]?.customerEmail || "";
    const to = customerEmail ? customerEmail.split(",")[0].trim() : "";
    const subject = `Draft BL — ${load.name}${booking ? " / Booking " + booking : ""}${vessel ? " / " + vessel : ""}`;
    const vehicleLines = orders.map(o => {
      const ymm = [o.year, o.make, o.model].filter(Boolean).join(" ") || "—";
      return `  • ${ymm}${o.vin ? " | VIN: " + o.vin : ""}${o.refNumber ? " (Ref #" + o.refNumber + ")" : ""}`;
    }).join("\n");
    const body = `Dear Customer,\n\nPlease see attached Draft Bill of Lading for the following vehicles:\n\n${vehicleLines}\n\nVessel: ${vessel || "—"}\nBooking #: ${booking || "—"}\nPOL: ${pol || "—"}\nPOD: ${pod || "—"}\n\nPlease review and confirm all details. Let us know if any corrections are needed before the final BL is issued.\n\nThank you,\nEli Levy\nDor Ldor Global\n9172003998\nDorLdorGlobal@gmail.com`;
    setDraftBlEmail({ to, subject, body, loadId: load._id });
  };

  const parseBLFile = async (file) => {
    if (!editLoad) return;
    setUploadingDoc(true);
    setParsedBL(null);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const r = await fetch(`${API}/api/container-loads/${editLoad._id}/parse-bl-file`, { method: "POST", body: fd });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "Parse failed");
      setParsedBL(d);
    } catch (e) {
      flash("❌ Parse failed: " + e.message);
    } finally {
      setUploadingDoc(false);
    }
  };

  const applyParsedBL = () => {
    if (!parsedBL) return;
    const updates = {};
    // BL data is authoritative — overwrite whatever is already in the form
    if (parsedBL.bookingNumber)   updates.bookingNumber   = parsedBL.bookingNumber;
    if (parsedBL.containerNumber) updates.containerNumber = parsedBL.containerNumber;
    if (parsedBL.sealNumber)      updates.sealNumber      = parsedBL.sealNumber;
    if (parsedBL.vessel)          updates.vessel          = parsedBL.vessel;
    if (parsedBL.pol)             updates.pol             = parsedBL.pol;
    if (parsedBL.pod)             updates.pod             = parsedBL.pod;
    if (parsedBL.shippingLine)    updates.shippingLine    = parsedBL.shippingLine;
    if (parsedBL.arrivalDate)     updates.arrivalDate     = parsedBL.arrivalDate;
    setEditForm(f => ({ ...f, ...updates }));
    setParsedBL(null);
    flash("✅ Fields updated from BL — save to confirm");
  };

  return (
    <div>
      {msg && (
        <div style={{ position:"fixed", top:20, right:24, zIndex:9999, padding:"10px 20px",
          borderRadius:10, background: msg.startsWith("✅") ? "var(--success)" : "var(--danger)",
          color:"#fff", fontWeight:600, fontSize:14, boxShadow:"0 4px 16px rgba(0,0,0,0.3)" }}>
          {msg}
        </div>
      )}

      <div className="page-header">
        <div>
          <h1>📦 Container Loads</h1>
          <p>Group orders into container loads, send loader emails, and track booking numbers.</p>
        </div>
        <button onClick={openNew}
          style={{ padding:"10px 18px", borderRadius:10, border:"none",
            background:"linear-gradient(135deg,#7c3aed,#5b21b6)", color:"#fff",
            cursor:"pointer", fontWeight:600, fontSize:14 }}>
          + New Container Load
        </button>
      </div>

      {/* ── Ghana load emails: drafts to approve, changed lists for loads that already exist ── */}
      <div style={{ display:"flex", alignItems:"center", gap:10, marginBottom:10, flexWrap:"wrap" }}>
        {loads.some(l => l.needsApproval) && (
          <span style={{ fontSize:13, fontWeight:700, color:"#d97706" }}>
            📥 {loads.filter(l => l.needsApproval).length} load{loads.filter(l => l.needsApproval).length === 1 ? "" : "s"} from Ghana emails need approval (highlighted below)
          </span>
        )}
        <span style={{ flex:1 }} />
        <button disabled={scanningGhana} onClick={async () => {
            setScanningGhana(true);
            try {
              const rs = await (await fetch(`${API}/api/container-loads/scan-ghana`, { method:"POST", headers:{ "Content-Type":"application/json" }, body: JSON.stringify({ days: 3 }) })).json();
              const news = (Array.isArray(rs) ? rs : []).filter(r => ["created","changed"].includes(r.result));
              flash(news.length ? `📥 ${news.map(r => `${r.loadName} ${r.result === "created" ? "built" : "changed"}`).join(" · ")}` : "No new Ghana load emails");
              refresh();
            } catch (e) { flash("❌ " + e.message); }
            setScanningGhana(false);
          }}
          style={{ padding:"6px 12px", fontSize:12, borderRadius:8, border:"1px solid var(--border)", background:"var(--bg-panel)", color:"var(--text-secondary)", cursor:"pointer" }}>
          {scanningGhana ? "Checking…" : "📥 Check Ghana emails now"}
        </button>
      </div>
      {loadChanges.map(c => (
        <div key={c._id} style={{ marginBottom:10, padding:"10px 14px", borderRadius:10, background:"rgba(245,158,11,0.1)", border:"1px solid rgba(245,158,11,0.45)", fontSize:13 }}>
          <div style={{ display:"flex", alignItems:"center", gap:10, flexWrap:"wrap" }}>
            <strong style={{ color:"#d97706" }}>✏️ Ghana sent a changed list for {c.loadName}</strong>
            <span style={{ color:"var(--text-secondary)", fontSize:12 }}>"{c.subject}" · {new Date(c.receivedAt).toLocaleString("en-US", { timeZone:"America/New_York", month:"short", day:"numeric", hour:"numeric", minute:"2-digit" })} ET</span>
            <span style={{ flex:1 }} />
            {c.loadId && <button onClick={() => navigate(`/containers?load=${c.loadId}`)} style={{ padding:"4px 10px", fontSize:12, borderRadius:6, border:"1px solid var(--border)", background:"var(--bg-panel)", color:"var(--text-primary)", cursor:"pointer" }}>Open load</button>}
            <button onClick={async () => { await fetch(`${API}/api/container-loads/load-emails/${c._id}/dismiss`, { method:"POST" }); refresh(); }}
              style={{ padding:"4px 10px", fontSize:12, borderRadius:6, border:"1px solid var(--border)", background:"var(--bg-panel)", color:"var(--text-primary)", cursor:"pointer" }}>Done — dismiss</button>
          </div>
          <div style={{ marginTop:4, fontSize:12 }}>
            {(c.added || []).map((a,i) => <div key={"a"+i} style={{ color:"#059669" }}>+ add {a}</div>)}
            {(c.removed || []).map((r,i) => <div key={"r"+i} style={{ color:"#dc2626" }}>− remove {r}</div>)}
            {(c.partsAdded || []).map((p,i) => <div key={"p"+i} style={{ color:"#2563eb" }}>+ part {p}</div>)}
          </div>
        </div>
      ))}

      {/* ── Status tabs ── */}
      <div style={{ display:"flex", gap:4, marginBottom:16, borderBottom:"1px solid var(--border)", flexWrap:"wrap" }}>
        {STATUS_TABS.map(t => (
          <button key={t.value} onClick={() => setStatusFilter(t.value)}
            style={{
              padding:"8px 16px", borderRadius:"8px 8px 0 0", border:"none",
              background: statusFilter === t.value ? "var(--bg-panel)" : "transparent",
              color: statusFilter === t.value ? t.color : "var(--text-secondary)",
              cursor:"pointer", fontSize:13, fontWeight: statusFilter === t.value ? 600 : 400,
              borderBottom: statusFilter === t.value ? `2px solid ${t.color}` : "2px solid transparent",
              transition:"all 0.15s",
            }}>
            {t.label}
            <span style={{
              marginLeft:6, fontSize:11, padding:"1px 6px", borderRadius:10,
              background: statusFilter === t.value ? `${t.color}22` : "var(--bg-elevated)",
              color: statusFilter === t.value ? t.color : "var(--text-secondary)",
            }}>{statusCounts[t.value] || 0}</span>
          </button>
        ))}
      </div>

      <div style={{ marginBottom:18, display:"flex", alignItems:"center", gap:12 }}>
        <input placeholder="Search load name, booking #, VIN, customer…"
          value={search} onChange={e=>setSearch(e.target.value)}
          style={{ ...inp, maxWidth:420 }} />
        <span style={{ fontSize:13, color:"var(--text-secondary)" }}>
          {filtered.length} load{filtered.length!==1?"s":""}
        </span>
      </div>

      {/* ── Load cards ── */}
      <div style={{ display:"flex", flexDirection:"column", gap:14 }}>
        {filtered.length === 0 && (
          <div style={{ textAlign:"center", padding:"60px 0", color:"var(--text-muted)" }}>
            <div style={{ fontSize:40, marginBottom:12 }}>📦</div>
            <p style={{ fontSize:15 }}>No container loads yet.</p>
          </div>
        )}

        {filtered.map(l => {
          const sc    = loadSC(l.status);
          const open  = !!expanded[l._id];
          const orders = l.orderIds || [];
          return (
            <div key={l._id} id={`load-${l._id}`} style={{ background: l.customsHold ? "rgba(251,113,133,0.08)" : "var(--bg-panel)",
              border: l.customsHold ? "2px solid rgba(251,113,133,0.6)" : l.needsApproval ? "2px solid rgba(245,158,11,0.7)" : "1px solid var(--border)",
              borderRadius:12, overflow:"hidden" }}>

              {/* Header row */}
              <div style={{ display:"flex", alignItems:"center", gap:14, padding:"14px 20px",
                background: l.customsHold ? "rgba(251,113,133,0.12)" : "transparent",
                borderBottom: open ? `1px solid ${l.customsHold ? "rgba(251,113,133,0.3)" : "var(--border)"}` : "none" }}>

                <div onClick={()=>setExpanded(p=>({...p,[l._id]:!p[l._id]}))}
                  style={{ cursor:"pointer", color:"var(--text-secondary)", fontSize:15, minWidth:18 }}>
                  {open ? "▲" : "▼"}
                </div>

                <div style={{ minWidth:150 }}>
                  {editingLoadName?.id === l._id ? (
                    <input
                      autoFocus
                      value={editingLoadName.value}
                      onChange={e => setEditingLoadName(p => ({ ...p, value: e.target.value }))}
                      onBlur={() => saveLoadName(l._id, editingLoadName.value)}
                      onKeyDown={e => {
                        if (e.key === "Enter") saveLoadName(l._id, editingLoadName.value);
                        if (e.key === "Escape") setEditingLoadName(null);
                      }}
                      onClick={e => e.stopPropagation()}
                      style={{ fontWeight:700, fontSize:15, background:"var(--bg-panel)", border:"1px solid var(--accent)",
                        borderRadius:4, padding:"2px 6px", width:160, color:"var(--text-primary)" }}
                    />
                  ) : (
                    <div
                      title="Click to rename"
                      onClick={e => { e.stopPropagation(); setEditingLoadName({ id: l._id, value: l.name }); }}
                      style={{ fontWeight:700, fontSize:15, cursor:"text", display:"inline-flex", alignItems:"center", gap:5 }}>
                      {l.name}
                      <span style={{ fontSize:11, opacity:0.4 }}>✏️</span>
                    </div>
                  )}
                  <span style={{ fontSize:11, fontWeight:600, padding:"2px 8px", borderRadius:20,
                    background:sc.bg, border:`1px solid ${sc.border}`, color:sc.text }}>
                    {l.status}
                  </span>
                  {l.customsHold && (
                    <span style={{ fontSize:11, fontWeight:700, padding:"2px 8px", borderRadius:20,
                      background:"rgba(251,113,133,0.15)", border:"1px solid rgba(251,113,133,0.5)", color:"#fb7185" }}>
                      🚨 CUSTOMS HOLD
                    </span>
                  )}
                  {!l.customsHold && l.customsHoldCleared && l.customsHoldClearedDate && (
                    <span title={`Was on customs hold — cleared ${new Date(l.customsHoldClearedDate).toLocaleDateString("en-US")}`}
                      style={{ fontSize:11, fontWeight:600, padding:"2px 8px", borderRadius:20,
                        background:"rgba(148,163,184,0.1)", border:"1px solid rgba(148,163,184,0.3)", color:"#94a3b8", cursor:"default" }}>
                      ✅ Customs Cleared {new Date(l.customsHoldClearedDate).toLocaleDateString("en-US")}
                    </span>
                  )}
                </div>

                <div style={{ flex:1, display:"flex", gap:24, minWidth:0 }}>
                  {/* Booking + Container */}
                  <div style={{ minWidth:170 }}>
                    {l.bookingNumber
                      ? <div style={{ fontWeight:600, color:"#60a5fa", fontSize:13 }}>📋 {l.bookingNumber}</div>
                      : <div style={{ color:"var(--text-muted)", fontSize:12, fontStyle:"italic" }}>No booking # yet</div>}
                    {l.containerNumber && (
                      <div style={{ fontSize:11, color:"var(--text-secondary)" }}>
                        CTR: <strong>{l.containerNumber}</strong>
                        {l.sealNumber && <> · Seal: <strong>{l.sealNumber}</strong></>}
                      </div>
                    )}
                    {(l.sailCutoff || l.arrivalDate) && (
                      <div style={{ fontSize:11, color:"var(--text-secondary)", marginTop:2 }}>
                        {l.sailCutoff && <>✂️ Cutoff: <strong>{new Date(l.sailCutoff).toLocaleDateString("en-US")}</strong></>}
                        {l.sailCutoff && l.arrivalDate && <> · </>}
                        {l.arrivalDate && <>🛬 Arrival: <strong>{new Date(l.arrivalDate).toLocaleDateString("en-US")}</strong></>}
                      </div>
                    )}
                  </div>

                  {/* Consignee / loader */}
                  <div style={{ flex:1, minWidth:0 }}>
                    {l.consigneeName
                      ? <div style={{ fontWeight:600, fontSize:13, color:"var(--text-primary)", whiteSpace:"nowrap", overflow:"hidden", textOverflow:"ellipsis" }}>
                          👤 {l.consigneeName}
                        </div>
                      : <div style={{ color:"var(--text-muted)", fontSize:12, fontStyle:"italic" }}>No consignee</div>}
                    {l.loaderEmail
                      ? <div style={{ fontSize:11, color:"var(--text-secondary)", whiteSpace:"nowrap", overflow:"hidden", textOverflow:"ellipsis" }}>
                          ✉ {l.loaderEmail}
                        </div>
                      : null}
                    {!l.loaderEmail && l.notes
                      ? <div style={{ fontSize:11, color:"var(--text-muted)", whiteSpace:"nowrap", overflow:"hidden", textOverflow:"ellipsis" }}>
                          {l.notes}
                        </div>
                      : null}
                  </div>
                </div>

                <div style={{ minWidth:150, fontSize:12 }}>
                  <div style={{ color:"var(--text-primary)" }}>{l.vessel || "—"}</div>
                  <div style={{ color:"var(--text-secondary)", fontSize:11 }}>
                    {[l.pol, l.pod].filter(Boolean).join(" → ") || "—"}
                  </div>
                </div>

                <div style={{ textAlign:"center", minWidth:44 }}>
                  <div style={{ fontSize:20, fontWeight:700, color:"#a78bfa" }}>{orders.length}</div>
                  <div style={{ fontSize:9, color:"var(--text-secondary)" }}>UNIT{orders.length!==1?"S":""}</div>
                </div>

                <div style={{ fontSize:11, color:"var(--text-muted)", minWidth:110, textAlign:"center" }}>
                  {l.emailSentAt
                    ? <><span style={{ color:"#34d399" }}>✉️ Sent</span><br/>{new Date(l.emailSentAt).toLocaleDateString()}</>
                    : <span style={{ color:"#fbbf24" }}>Not sent</span>}
                </div>

                <div style={{ display:"flex", gap:6, flexShrink:0 }}>
                  <button onClick={()=>openEdit(l)}
                    style={{ padding:"6px 12px", fontSize:12, fontWeight:600, borderRadius:8,
                      background:"rgba(37,99,235,0.15)", border:"1px solid rgba(37,99,235,0.4)",
                      color:"#60a5fa", cursor:"pointer", whiteSpace:"nowrap" }}>
                    ✏️ Edit
                  </button>
                  <button onClick={async()=>{
                      setBillingLoad(l); setBillingRows([]); setSendResults(null); setBillingLoading(true);
                      setExtraLines([]); setDiscountLines([]); setAppliedDiscounts([]);
                      try {
                        const r = await fetch(`${API}/api/container-loads/${l._id}/billing-summary`);
                        const d = await r.json();
                        setBillingRows(d.rows || []);
                        setAppliedDiscounts(d.load?.discounts || []);
                      } catch(e) { flash("❌ "+e.message); setBillingLoad(null); }
                      setBillingLoading(false);
                    }}
                    style={{ padding:"6px 12px", fontSize:12, fontWeight:600, borderRadius:8,
                      background:"rgba(124,58,237,0.15)", border:"1px solid rgba(124,58,237,0.4)",
                      color:"#a78bfa", cursor:"pointer", whiteSpace:"nowrap" }}>
                    💰 Billing
                  </button>
                  <button onClick={()=>openEmailFromLoad(l)}
                    style={{ padding:"6px 12px", fontSize:12, fontWeight:600, borderRadius:8,
                      background:"rgba(5,150,105,0.15)", border:"1px solid rgba(5,150,105,0.4)",
                      color:"#34d399", cursor:"pointer", whiteSpace:"nowrap" }}>
                    ✉️ Email
                  </button>
                  {l.status !== "Released" ? (
                    <button onClick={async () => {
                        if (!window.confirm(`Mark "${l.name}" as Released to Customer?`)) return;
                        await fetch(`${API}/api/container-loads/${l._id}`, {
                          method: "PATCH",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify({ status: "Released" }),
                        });
                        refresh();
                      }}
                      style={{ padding:"6px 12px", fontSize:12, fontWeight:700, borderRadius:8,
                        background:"rgba(16,185,129,0.15)", border:"1px solid rgba(16,185,129,0.45)",
                        color:"#10b981", cursor:"pointer", whiteSpace:"nowrap" }}>
                      ✅ Released
                    </button>
                  ) : (
                    <button onClick={async () => {
                        await fetch(`${API}/api/container-loads/${l._id}`, {
                          method: "PATCH",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify({ status: "Arrived" }),
                        });
                        refresh();
                      }}
                      style={{ padding:"6px 12px", fontSize:12, fontWeight:700, borderRadius:8,
                        background:"rgba(16,185,129,0.3)", border:"2px solid #10b981",
                        color:"#10b981", cursor:"pointer", whiteSpace:"nowrap" }}>
                      ✅ Released
                    </button>
                  )}
                  {l.customsHold ? (
                    <button onClick={async () => {
                        if (!window.confirm(`Mark customs hold on "${l.name}" as CLEARED?`)) return;
                        await fetch(`${API}/api/container-loads/${l._id}/customs-hold`, {
                          method: "POST",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify({ action: "clear" }),
                        });
                        refresh();
                      }}
                      style={{ padding:"6px 12px", fontSize:12, fontWeight:700, borderRadius:8,
                        background:"rgba(251,113,133,0.2)", border:"2px solid #fb7185",
                        color:"#fb7185", cursor:"pointer", whiteSpace:"nowrap" }}>
                      ✅ Clear Hold
                    </button>
                  ) : (
                    <button onClick={async () => {
                        const note = window.prompt(`Customs hold note for "${l.name}" (optional):`);
                        if (note === null) return; // cancelled
                        await fetch(`${API}/api/container-loads/${l._id}/customs-hold`, {
                          method: "POST",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify({ action: "hold", note }),
                        });
                        refresh();
                      }}
                      style={{ padding:"6px 12px", fontSize:12, fontWeight:600, borderRadius:8,
                        background:"rgba(251,113,133,0.1)", border:"1px solid rgba(251,113,133,0.35)",
                        color:"#fb7185", cursor:"pointer", whiteSpace:"nowrap" }}>
                      🚨 Hold
                    </button>
                  )}
                  <button onClick={()=>deleteLoad(l)}
                    style={{ padding:"6px 10px", fontSize:12, borderRadius:8,
                      background:"rgba(220,38,38,0.12)", border:"1px solid rgba(220,38,38,0.3)",
                      color:"#f87171", cursor:"pointer" }}>
                    🗑
                  </button>
                </div>
              </div>

              {/* Parts / boxes, and the approval bar for loads built from a Ghana email */}
              {(l.needsApproval || (l.parts || []).length > 0 || open) && <LoadPartsBar l={l} onChanged={refresh} flash={flash} onApproved={openEmailFromLoad} />}

              {/* Collapsed: VIN chips */}
              {!open && (
                <div style={{ padding:"8px 20px 12px", display:"flex", gap:6, flexWrap:"wrap" }}>
                  {orders.map(o=>(
                    <span key={o._id} onClick={()=>navigate(`/orders/${o._id}`)}
                      style={{ fontSize:11, padding:"3px 10px", borderRadius:20, cursor:"pointer",
                        background:"var(--bg-elevated)", border:"1px solid var(--border)",
                        color:"var(--text-secondary)", fontFamily:"monospace" }}>
                      {o.vin ? o.vin.slice(-6) : o.refNumber}
                    </span>
                  ))}
                </div>
              )}

              {/* Expanded: order rows */}
              {open && (
                <div>
                  {orders.map((o,idx) => {
                    const osc = orderSC(o.status);
                    return (
                      <div key={o._id} onClick={()=>navigate(`/orders/${o._id}`)}
                        style={{ display:"grid", gridTemplateColumns:"1fr 2fr 1.5fr 1.2fr 1fr",
                          gap:16, padding:"12px 20px", cursor:"pointer", alignItems:"center",
                          background:idx%2===0?"var(--bg-elevated)":"transparent",
                          borderBottom:idx<orders.length-1?"1px solid var(--border)":"none" }}
                        onMouseEnter={e=>e.currentTarget.style.background="rgba(99,102,241,0.06)"}
                        onMouseLeave={e=>e.currentTarget.style.background=idx%2===0?"var(--bg-elevated)":"transparent"}>
                        <div>
                          <div style={{ fontWeight:600, fontSize:13 }}>{o.refNumber}</div>
                          <div style={{ fontSize:11, color:"var(--text-secondary)" }}>{o.customerName}</div>
                        </div>
                        <div>
                          <div style={{ fontSize:13 }}>{o.year} {o.make} {o.model}</div>
                          <div style={{ fontSize:11, color:"var(--text-secondary)", fontFamily:"monospace" }}>{o.vin||"—"}</div>
                        </div>
                        <div style={{ fontSize:12, color:"var(--text-secondary)" }}>
                          {o.consigneeName && <div>{o.consigneeName}</div>}
                          {o.pod && <div>→ {o.pod}</div>}
                        </div>
                        <div style={{ fontSize:11, color:"var(--text-secondary)" }}>
                          <div>{o.condition||"—"}</div>
                          <div>{o.titleStatus||"—"}</div>
                        </div>
                        <div>
                          <span style={{ fontSize:11, fontWeight:600, padding:"3px 10px", borderRadius:20,
                            background:osc.bg, border:`1px solid ${osc.border}`, color:osc.text }}>
                            {o.status}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* ══════════════════════════════════════════
          NEW LOAD MODAL
      ══════════════════════════════════════════ */}
      {showNew && (
        <div style={{ position:"fixed", inset:0, background:"rgba(0,0,0,0.65)", zIndex:1000,
          display:"flex", alignItems:"flex-start", justifyContent:"center", padding:20, overflowY:"auto" }}>
          <div style={{ background:"var(--bg-panel)", borderRadius:16, padding:28, width:"100%",
            maxWidth:860, margin:"20px auto", boxShadow:"0 20px 60px rgba(0,0,0,0.5)" }}>

            <h3 style={{ margin:"0 0 4px", fontSize:17 }}>📦 New Container Load</h3>
            <p style={{ fontSize:12, color:"var(--text-muted)", margin:"0 0 16px" }}>
              After creating, you'll review the email before it's sent.
            </p>

            {/* Load info */}
            <div style={sec("#60a5fa")}>Load Details</div>
            <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:12, marginBottom:4 }}>
              <F label="LOAD NAME / REFERENCE" value={form.name} onChange={setF("name")} placeholder="LOAD-JUN29" />
              <F label="VESSEL (optional)" value={form.vessel} onChange={setF("vessel")} />
              <div>
                <label style={lbl}>SHIPPING LINE (optional)</label>
                <select value={form.shippingLine || ""} onChange={e => setF("shippingLine")(e.target.value)} style={inp}>
                  <option value="">— Select —</option>
                  {containerLines.map(l => <option key={l} value={l}>{l}</option>)}
                </select>
              </div>
              <div>
                <label style={lbl}>PORT OF LOADING (WAREHOUSE)</label>
                <select value={form.pol} onChange={e=>pickPol(e.target.value)} style={inp}>
                  {!(config.warehouses||[]).some(w=>w.key===form.pol) && form.pol && <option value={form.pol}>{form.pol}</option>}
                  {(config.warehouses||[]).map(w => (
                    <option key={w.key} value={w.key}>{w.name} — {w.city}, {w.state}</option>
                  ))}
                </select>
              </div>
              <div>
                <label style={lbl}>PORT OF DISCHARGE</label>
                <input list="pod-options" value={form.pod} onChange={e=>setF("pod")(e.target.value.toUpperCase())}
                  placeholder="TEMA, LAGOS…" style={inp} />
                <datalist id="pod-options">
                  {(config.pods||[]).map(p => <option key={p} value={p} />)}
                </datalist>
              </div>
              <F label="LOADER EMAIL — TO" value={form.loaderEmail} onChange={setF("loaderEmail")} placeholder="auto-filled from warehouse" />
              <F label="LOADER EMAIL — CC" value={form.loaderCc} onChange={setF("loaderCc")} placeholder="auto-filled from warehouse" />
              <div style={{ gridColumn:"1/-1" }}>
                <label style={lbl}>NOTES (optional)</label>
                <textarea value={form.notes||""} onChange={e=>setF("notes")(e.target.value)} rows={2}
                  style={{ ...inp, resize:"vertical" }} />
              </div>
            </div>

            {/* Consignee + Notify */}
            <ConsigneeSection vals={form} set={setF} setAll={setForm}
              book={consigneeBook} onPick={(b)=>applyConsignee(b, setForm)} />

            {/* Order picker */}
            <div style={sec("#fbbf24")}>
              Select Orders to Include
              {picked.length > 0 && <span style={{ marginLeft:10, color:"#a78bfa" }}>({picked.length} selected)</span>}
            </div>

            {/* Pinned strip of what's in the load — always visible, no scrolling */}
            {picked.length > 0 && (
              <div style={{ display:"flex", flexWrap:"wrap", gap:6, marginBottom:10,
                padding:"8px 10px", background:"rgba(124,58,237,0.08)",
                border:"1px solid rgba(124,58,237,0.25)", borderRadius:8 }}>
                {picked.map(id => {
                  const o = allOrders.find(x=>x._id===id) || availableOrders.find(x=>x._id===id);
                  if (!o) return null;
                  return (
                    <span key={id} style={{ display:"inline-flex", alignItems:"center", gap:6, fontSize:11,
                      background:"var(--bg-panel)", border:"1px solid var(--border)", borderRadius:14, padding:"3px 6px 3px 10px" }}>
                      <strong>{o.refNumber}</strong>
                      <span style={{ color:"var(--text-secondary)" }}>{[o.year,o.make,o.model].filter(Boolean).join(" ")}</span>
                      <button type="button" onClick={()=>togglePick(id)} title="Remove from load"
                        style={{ border:"none", background:"none", cursor:"pointer", color:"var(--text-muted)",
                          fontSize:13, lineHeight:1, padding:"0 2px" }}>✕</button>
                    </span>
                  );
                })}
              </div>
            )}

            <input placeholder="Search by ref #, VIN, customer, make…"
              value={orderSearch} onChange={e=>setOrderSearch(e.target.value)}
              style={{ ...inp, marginBottom:8 }} />

            {/* Warehouse filter */}
            {availWarehouses.length > 1 && (
              <div style={{ display:"flex", gap:6, flexWrap:"wrap", marginBottom:10 }}>
                {["all", ...availWarehouses].map(w => (
                  <button key={w} type="button" onClick={() => setWarehouseFilter(w)}
                    style={{ fontSize:11, padding:"3px 10px", borderRadius:12, cursor:"pointer", fontWeight:600,
                      border: warehouseFilter===w ? "none" : "1px solid var(--border)",
                      background: warehouseFilter===w ? "#7c3aed" : "var(--bg-panel)",
                      color: warehouseFilter===w ? "#fff" : "var(--text-secondary)" }}>
                    {w === "all" ? `All (${availableOrders.length})` : `${w} (${availableOrders.filter(o=>whLabel(o.deliveryLocation)===w).length})`}
                  </button>
                ))}
              </div>
            )}

            <div style={{ maxHeight:260, overflowY:"auto", border:"1px solid var(--border)", borderRadius:8, marginBottom:20 }}>
              {filteredAvail.length === 0 && (
                <div style={{ padding:16, color:"var(--text-muted)", fontSize:13, textAlign:"center" }}>
                  No eligible container orders — Canceled orders and orders with booking numbers are excluded.
                </div>
              )}
              {filteredAvail.map((o,idx) => {
                const sel = picked.includes(o._id);
                return (
                  <div key={o._id} onClick={()=>togglePick(o._id)}
                    style={{ display:"grid", gridTemplateColumns:"32px 1fr 2fr 1.2fr 0.8fr 0.8fr",
                      gap:10, padding:"10px 14px", cursor:"pointer", alignItems:"center",
                      background:sel?"rgba(124,58,237,0.12)":idx%2===0?"var(--bg-elevated)":"transparent",
                      borderBottom:"1px solid var(--border)" }}>
                    <div style={{ width:18, height:18, borderRadius:4,
                      border:`2px solid ${sel?"#a78bfa":"var(--border)"}`,
                      background:sel?"#7c3aed":"transparent",
                      display:"flex", alignItems:"center", justifyContent:"center" }}>
                      {sel && <span style={{ color:"#fff", fontSize:11, fontWeight:700 }}>✓</span>}
                    </div>
                    <div>
                      <div style={{ fontWeight:600, fontSize:12 }}>{o.refNumber}</div>
                      <div style={{ fontSize:11, color:"var(--text-secondary)" }}>{o.customerName}</div>
                    </div>
                    <div>
                      <div style={{ fontSize:12 }}>{o.year} {o.make} {o.model}</div>
                      <div style={{ fontSize:11, color:"var(--text-secondary)", fontFamily:"monospace" }}>{o.vin||"—"}</div>
                    </div>
                    <div style={{ fontSize:11, color:"var(--text-secondary)" }}>{o.consigneeName||"—"}</div>
                    <div style={{ fontSize:11 }}>
                      {o.deliveryLocation ? (
                        <span style={{ background:"rgba(124,58,237,0.12)", color:"#a78bfa",
                          border:"1px solid rgba(124,58,237,0.25)", borderRadius:5,
                          padding:"1px 6px", fontWeight:600, whiteSpace:"nowrap" }}>
                          {whLabel(o.deliveryLocation)}
                        </span>
                      ) : o.pol ? (
                        <span style={{ background:"rgba(6,182,212,0.1)", color:"#22d3ee",
                          border:"1px solid rgba(6,182,212,0.25)", borderRadius:5,
                          padding:"1px 6px", fontWeight:600, whiteSpace:"nowrap" }}>
                          {o.pol}
                        </span>
                      ) : <span style={{ color:"var(--text-muted)" }}>—</span>}
                    </div>
                    <div style={{ fontSize:11, color:"var(--text-secondary)" }}>→ {o.pod||"—"}</div>
                  </div>
                );
              })}
            </div>

            <div style={{ display:"flex", gap:10, justifyContent:"flex-end" }}>
              <button onClick={()=>setShowNew(false)}
                style={{ padding:"8px 20px", background:"none", border:"1px solid var(--border)",
                  borderRadius:8, color:"var(--text-secondary)", cursor:"pointer" }}>
                Cancel
              </button>
              <button onClick={createLoad} disabled={creating||!picked.length}
                style={{ padding:"8px 24px",
                  background:picked.length?"linear-gradient(135deg,#7c3aed,#5b21b6)":"var(--bg-elevated)",
                  color:picked.length?"#fff":"var(--text-muted)",
                  border:"none", borderRadius:8, fontWeight:600,
                  cursor:picked.length?"pointer":"not-allowed" }}>
                {creating ? "Creating…" : `Create Load (${picked.length} unit${picked.length!==1?"s":""})`}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ══════════════════════════════════════════
          EMAIL PREVIEW MODAL
      ══════════════════════════════════════════ */}
      {emailModal && (
        <div style={{ position:"fixed", inset:0, background:"rgba(0,0,0,0.7)", zIndex:1100,
          display:"flex", alignItems:"flex-start", justifyContent:"center", padding:20, overflowY:"auto" }}>
          <div style={{ background:"var(--bg-panel)", borderRadius:16, padding:28, width:"100%",
            maxWidth:680, margin:"20px auto", boxShadow:"0 20px 60px rgba(0,0,0,0.6)" }}>

            <h3 style={{ margin:"0 0 4px", fontSize:17 }}>✉️ Review Email Before Sending</h3>
            <p style={{ fontSize:12, color:"var(--text-muted)", margin:"0 0 20px" }}>
              Edit any field below, then click Send.
            </p>

            <div style={{ display:"flex", flexDirection:"column", gap:12 }}>
              <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:12 }}>
                <div>
                  <label style={lbl}>TO</label>
                  <input value={emailModal.to} onChange={e=>setEmailModal(m=>({...m,to:e.target.value}))} style={inp} />
                </div>
                <div>
                  <label style={lbl}>CC</label>
                  <input value={emailModal.cc} onChange={e=>setEmailModal(m=>({...m,cc:e.target.value}))} style={inp} />
                </div>
              </div>
              <div>
                <label style={lbl}>SUBJECT</label>
                <input value={emailModal.subject} onChange={e=>setEmailModal(m=>({...m,subject:e.target.value}))} style={inp} />
              </div>
              <div>
                <label style={lbl}>BODY</label>
                <textarea value={emailModal.body}
                  onChange={e=>setEmailModal(m=>({...m,body:e.target.value}))}
                  rows={18}
                  style={{ ...inp, resize:"vertical", fontFamily:"monospace", fontSize:12, lineHeight:1.6 }} />
              </div>
            </div>

            <div style={{ display:"flex", gap:10, justifyContent:"flex-end", marginTop:20 }}>
              <button onClick={()=>setEmailModal(null)}
                style={{ padding:"8px 20px", background:"none", border:"1px solid var(--border)",
                  borderRadius:8, color:"var(--text-secondary)", cursor:"pointer" }}>
                Skip — Don't Send
              </button>
              <button onClick={sendEmail} disabled={sendingEmail}
                style={{ padding:"8px 28px", background:"linear-gradient(135deg,#059669,#047857)",
                  color:"#fff", border:"none", borderRadius:8, fontWeight:600, cursor:"pointer" }}>
                {sendingEmail ? "Sending…" : "Send Email"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ══════════════════════════════════════════
          EDIT LOAD MODAL (tabbed)
      ══════════════════════════════════════════ */}
      {editLoad && (
        <div style={{ position:"fixed", inset:0, background:"rgba(0,0,0,0.65)", zIndex:1000,
          display:"flex", alignItems:"flex-start", justifyContent:"center", padding:20, overflowY:"auto" }}>
          <div style={{ background:"var(--bg-panel)", borderRadius:16, padding:0, width:"100%",
            maxWidth:760, margin:"20px auto", boxShadow:"0 20px 60px rgba(0,0,0,0.5)", overflow:"hidden" }}>

            {/* Header */}
            <div style={{ padding:"20px 24px 0", borderBottom:"1px solid var(--border)" }}>
              <h3 style={{ margin:"0 0 14px", fontSize:17 }}>✏️ Edit Load — {editLoad.name}</h3>
              <div style={{ display:"flex", gap:0 }}>
                {TABS.map(t=>(
                  <button key={t.id} onClick={()=>setEditTab(t.id)}
                    style={{ padding:"8px 16px", fontSize:12, fontWeight:600, border:"none", cursor:"pointer",
                      background: editTab===t.id ? "var(--bg-panel)" : "transparent",
                      color: editTab===t.id ? "var(--text-primary)" : "var(--text-muted)",
                      borderBottom: editTab===t.id ? "2px solid #7c3aed" : "2px solid transparent",
                      marginBottom:-1 }}>
                    {t.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Tab content */}
            <div style={{ padding:"20px 24px" }}>

              {/* ─ Details tab ─ */}
              {editTab === "details" && (
                <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:12 }}>
                  <F label="BOOKING NUMBER" value={editForm.bookingNumber} onChange={setEF("bookingNumber")} placeholder="From loader" full />
                  <F label="CONTAINER NUMBER" value={editForm.containerNumber} onChange={setEF("containerNumber")} placeholder="XXXX0000000" />
                  <F label="SEAL NUMBER" value={editForm.sealNumber} onChange={setEF("sealNumber")} />
                  <F label="SAIL CUTOFF DATE" value={editForm.sailCutoff} onChange={setEF("sailCutoff")} type="date" />
                  <F label="ARRIVAL DATE" value={editForm.arrivalDate} onChange={setEF("arrivalDate")} type="date" />
                  <div style={{ gridColumn:"1/-1" }}>
                    <label style={lbl}>STATUS</label>
                    <select value={editForm.status} onChange={e=>setEF("status")(e.target.value)} style={inp}>
                      {["Pending","Booked","Loaded","Sailed","Arrived","Released"].map(s=><option key={s}>{s}</option>)}
                    </select>
                  </div>
                  <F label="VESSEL" value={editForm.vessel} onChange={setEF("vessel")} />
                  <div>
                    <label style={lbl}>SHIPPING LINE</label>
                    <select value={editForm.shippingLine || ""} onChange={e => setEF("shippingLine")(e.target.value)} style={inp}>
                      <option value="">— Select —</option>
                      {editForm.shippingLine && !containerLines.includes(String(editForm.shippingLine).toUpperCase()) && <option value={editForm.shippingLine}>{editForm.shippingLine}</option>}
                      {containerLines.map(l => <option key={l} value={l}>{l}</option>)}
                    </select>
                  </div>
                  <div>
                    <label style={lbl}>PORT OF LOADING (WAREHOUSE)</label>
                    <select value={editForm.pol || ""} onChange={e=>setEditPol(e.target.value)} style={inp}>
                      {!(config.warehouses||[]).some(w=>w.key===editForm.pol) && editForm.pol && <option value={editForm.pol}>{editForm.pol}</option>}
                      {(config.warehouses||[]).map(w => <option key={w.key} value={w.key}>{w.name} — {w.city}, {w.state}</option>)}
                    </select>
                  </div>
                  <div>
                    <label style={lbl}>PORT OF DISCHARGE</label>
                    <input list="pod-options-edit" value={editForm.pod || ""} onChange={e=>setEF("pod")(e.target.value.toUpperCase())} style={inp} />
                    <datalist id="pod-options-edit">{(config.pods||[]).map(p => <option key={p} value={p} />)}</datalist>
                  </div>
                  <F label="LOADER EMAIL — TO" value={editForm.loaderEmail} onChange={setEF("loaderEmail")} />
                  <F label="LOADER EMAIL — CC" value={editForm.loaderCc} onChange={setEF("loaderCc")} />
                  <div style={{ gridColumn:"1/-1" }}>
                    <label style={lbl}>NOTES</label>
                    <textarea value={editForm.notes||""} onChange={e=>setEF("notes")(e.target.value)} rows={3}
                      style={{ ...inp, resize:"vertical" }} />
                  </div>
                  <div style={{ gridColumn:"1/-1", fontSize:12, color:"var(--text-muted)", padding:"8px 12px",
                    background:"rgba(96,165,250,0.08)", borderRadius:8, border:"1px solid rgba(96,165,250,0.2)" }}>
                    💡 Saving a booking number will automatically update all {(editLoad.orderIds||[]).length} linked orders.
                  </div>
                </div>
              )}

              {/* ─ Consignee tab ─ */}
              {editTab === "consignee" && (
                <ConsigneeSection vals={editForm} set={setEF} setAll={setEditForm}
                  book={consigneeBook} onPick={(b)=>applyConsignee(b, setEditForm)} />
              )}

              {/* ─ Orders tab ─ */}
              {editTab === "orders" && (
                <div>
                  {(editLoad.orderIds||[]).length === 0 && (
                    <div style={{ textAlign:"center", padding:32, color:"var(--text-muted)" }}>No orders in this load</div>
                  )}
                  {(editLoad.orderIds||[]).map((o,idx)=>{
                    const osc = orderSC(o.status);
                    return (
                      <div key={o._id}
                        style={{ display:"grid", gridTemplateColumns:"auto 1fr 2fr 1.2fr 1fr auto",
                          gap:14, padding:"10px 4px", alignItems:"center",
                          borderBottom: "1px solid var(--border)" }}>
                        <span style={{ fontSize:13, color:"var(--text-muted)", fontWeight:600, minWidth:20 }}>{idx+1}.</span>
                        <div>
                          <div style={{ fontWeight:700, fontSize:13 }}>{o.refNumber}</div>
                          <div style={{ fontSize:11, color:"var(--text-secondary)" }}>{o.customerName}</div>
                        </div>
                        <div>
                          <div style={{ fontSize:13 }}>{o.year} {o.make} {o.model}</div>
                          <div style={{ fontSize:11, color:"var(--text-secondary)", fontFamily:"monospace" }}>{o.vin||"—"}</div>
                        </div>
                        <div style={{ fontSize:11, color:"var(--text-secondary)" }}>
                          <div>{o.condition||"—"} · {o.titleStatus||"—"}</div>
                          <div>→ {o.pod||"—"}</div>
                        </div>
                        <span style={{ fontSize:11, fontWeight:600, padding:"3px 8px", borderRadius:20,
                          background:osc.bg, border:`1px solid ${osc.border}`, color:osc.text }}>
                          {o.status}
                        </span>
                        <div style={{ display:"flex", gap:6, alignItems:"center" }}>
                          <button onClick={()=>navigate(`/orders/${o._id}`)}
                            style={{ fontSize:11, padding:"4px 10px", borderRadius:6,
                              background:"rgba(99,102,241,0.12)", border:"1px solid rgba(99,102,241,0.3)",
                              color:"#818cf8", cursor:"pointer", whiteSpace:"nowrap" }}>
                            Open →
                          </button>
                          <button
                            title="Remove from load"
                            onClick={async()=>{
                              if (!window.confirm(`Remove #${o.refNumber} from this load?`)) return;
                              const r = await fetch(`${API}/api/container-loads/${editLoad._id}/remove-order/${o._id}`, { method:"DELETE" });
                              if (r.ok) { const updated = await r.json(); setEditLoad(updated); refresh(); }
                              else flash("❌ Failed to remove order");
                            }}
                            style={{ fontSize:13, padding:"3px 7px", borderRadius:6,
                              background:"rgba(248,113,113,0.12)", border:"1px solid rgba(248,113,113,0.3)",
                              color:"#f87171", cursor:"pointer", lineHeight:1 }}>
                            ✕
                          </button>
                        </div>
                      </div>
                    );
                  })}

                  {/* ── Add order search ─────────────────────────────── */}
                  <div style={{ marginTop:16, padding:"14px", background:"var(--bg-panel)",
                    borderRadius:10, border:"1px dashed var(--border)" }}>
                    <div style={{ fontSize:12, fontWeight:600, color:"var(--text-secondary)", marginBottom:8 }}>
                      + Add order to load
                    </div>
                    <input
                      value={addOrderSearch}
                      onChange={e => {
                        const q = e.target.value.toLowerCase();
                        setAddOrderSearch(e.target.value);
                        if (q.length < 2) { setAddOrderResults([]); return; }
                        const existing = new Set((editLoad.orderIds||[]).map(o=>String(o._id||o)));
                        const results = allOrders.filter(o =>
                          !existing.has(String(o._id)) && (
                            String(o.refNumber||"").toLowerCase().includes(q) ||
                            (o.vin||"").toLowerCase().includes(q) ||
                            (o.customerName||"").toLowerCase().includes(q) ||
                            `${o.year||""} ${o.make||""} ${o.model||""}`.toLowerCase().includes(q)
                          )
                        ).slice(0, 8);
                        setAddOrderResults(results);
                      }}
                      placeholder="Search by ref #, VIN, customer…"
                      style={{ width:"100%", boxSizing:"border-box", padding:"7px 10px", fontSize:13,
                        border:"1px solid var(--border)", borderRadius:7, background:"var(--bg-elevated)",
                        color:"var(--text-primary)" }}
                    />
                    {addOrderResults.length > 0 && (
                      <div style={{ marginTop:8, display:"flex", flexDirection:"column", gap:4 }}>
                        {addOrderResults.map(o => (
                          <div key={o._id} style={{ display:"flex", alignItems:"center", justifyContent:"space-between",
                            padding:"7px 10px", background:"var(--bg-elevated)", borderRadius:7,
                            border:"1px solid var(--border)", fontSize:12 }}>
                            <div>
                              <span style={{ fontWeight:700, color:"var(--accent)" }}>#{o.refNumber}</span>
                              {" "}{o.year} {o.make} {o.model}
                              <span style={{ color:"var(--text-muted)", marginLeft:8 }}>{o.customerName}</span>
                              {o.deliveryLocation && (
                                <span style={{ marginLeft:8, fontSize:10, fontWeight:600, padding:"1px 5px",
                                  borderRadius:4, background:"rgba(124,58,237,0.12)",
                                  color:"#a78bfa", border:"1px solid rgba(124,58,237,0.25)" }}>
                                  {whLabel(o.deliveryLocation)}
                                </span>
                              )}
                            </div>
                            <button
                              disabled={addingOrder}
                              onClick={async()=>{
                                setAddingOrder(true);
                                const r = await fetch(`${API}/api/container-loads/${editLoad._id}/add-order`, {
                                  method:"POST", headers:{"Content-Type":"application/json"},
                                  body: JSON.stringify({ orderId: o._id }),
                                });
                                if (r.ok) {
                                  const updated = await r.json();
                                  setEditLoad(updated);
                                  setAddOrderSearch("");
                                  setAddOrderResults([]);
                                  refresh();
                                } else flash("❌ Failed to add order");
                                setAddingOrder(false);
                              }}
                              style={{ padding:"4px 12px", fontSize:12, borderRadius:6, cursor:"pointer",
                                background:"rgba(52,211,153,0.15)", border:"1px solid rgba(52,211,153,0.35)",
                                color:"#34d399", fontWeight:600 }}>
                              + Add
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}
              {/* ─ Docs tab ─ */}
              {editTab === "docs" && (
                <div>
                  {/* Parsed BL results banner */}
                  {parsedBL && (
                    <div style={{ background:"rgba(124,58,237,0.12)", border:"1px solid rgba(124,58,237,0.35)",
                      borderRadius:10, padding:16, marginBottom:16 }}>
                      <div style={{ fontWeight:700, fontSize:13, color:"#a78bfa", marginBottom:10 }}>📋 Parsed from document — edit if needed, then Apply</div>
                      {parsedBL.aiError && (
                        <div style={{ fontSize:11, color:"#f59e0b", marginBottom:10 }}>⚠️ Claude couldn't read it, showing the basic parse: {parsedBL.aiError}</div>
                      )}
                      <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:"8px 16px", fontSize:12 }}>
                        {[
                          ["bookingNumber",   "Booking #"],
                          ["containerNumber", "Container #"],
                          ["sealNumber",      "Seal #"],
                          ["vessel",          "Vessel"],
                          ["pol",             "POL"],
                          ["pod",             "POD"],
                          ["aesItn",          "AES ITN"],
                        ].map(([field, label]) => (
                          <div key={field} style={{ display:"flex", flexDirection:"column", gap:2 }}>
                            <span style={{ color:"var(--text-muted)", fontSize:11 }}>{label}</span>
                            <input
                              value={parsedBL[field] || ""}
                              onChange={e => setParsedBL(prev => ({ ...prev, [field]: e.target.value }))}
                              style={{ padding:"4px 8px", border:"1px solid rgba(124,58,237,0.4)",
                                borderRadius:5, background:"rgba(124,58,237,0.08)", color:"var(--text-primary)",
                                fontSize:12, outline:"none", width:"100%", boxSizing:"border-box" }}
                            />
                          </div>
                        ))}
                        {parsedBL.vins?.length > 0 && (
                          <div style={{ gridColumn:"1/-1" }}>
                            <span style={{ color:"var(--text-muted)" }}>VINs: </span>
                            <span style={{ fontFamily:"monospace", fontSize:11, color:"var(--text-primary)" }}>
                              {parsedBL.vins.join(" · ")}
                            </span>
                          </div>
                        )}
                      </div>
                      {parsedBL._rawLines && (
                        <details style={{ marginTop:8, fontSize:10, color:"var(--text-muted)" }}>
                          <summary style={{ cursor:"pointer" }}>🔍 Raw extracted lines (debug)</summary>
                          <pre style={{ whiteSpace:"pre-wrap", maxHeight:200, overflowY:"auto", background:"rgba(0,0,0,0.2)", padding:8, borderRadius:4, marginTop:4 }}>
                            {parsedBL._rawLines.join("\n")}
                          </pre>
                        </details>
                      )}
                      <div style={{ display:"flex", gap:8, marginTop:12 }}>
                        <button onClick={applyParsedBL}
                          style={{ padding:"7px 20px", background:"#7c3aed", color:"#fff",
                            border:"none", borderRadius:7, fontWeight:600, cursor:"pointer", fontSize:13 }}>
                          ✅ Apply to Load
                        </button>
                        <button onClick={() => setParsedBL(null)}
                          style={{ padding:"7px 14px", background:"none", border:"1px solid var(--border)",
                            borderRadius:7, color:"var(--text-secondary)", cursor:"pointer", fontSize:13 }}>
                          Dismiss
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Doc type drop zones — drag or click to upload */}
                  {uploadingDoc && <div style={{ textAlign:"center", color:"var(--text-muted)", fontSize:13, marginBottom:12 }}>⏳ Uploading…</div>}
                  <div style={{ display:"grid", gridTemplateColumns:"repeat(auto-fill, minmax(120px, 1fr))", gap:8, marginBottom:16 }}>
                    {[
                      { label:"Draft BL",            icon:"📝" },
                      { label:"Stamped BL",          icon:"📌" },
                      { label:"HBL",                 icon:"🚢" },
                      { label:"Booking Confirmation",icon:"📋" },
                      { label:"Title",               icon:"📃" },
                      { label:"Invoice",             icon:"🧾" },
                      { label:"Other",               icon:"📎" },
                    ].map(({ label, icon }) => (
                      <label key={label} style={{ display:"flex", flexDirection:"column", alignItems:"center",
                        gap:5, padding:"14px 8px", borderRadius:10, border:"2px dashed var(--border)",
                        cursor:"pointer", fontSize:11, color:"var(--text-muted)", textAlign:"center",
                        background:"var(--bg-base)", transition:"border-color .15s, background .15s",
                        userSelect:"none" }}
                        onMouseEnter={e=>{ e.currentTarget.style.borderColor="#60a5fa"; e.currentTarget.style.background="rgba(96,165,250,0.07)"; }}
                        onMouseLeave={e=>{ e.currentTarget.style.borderColor=""; e.currentTarget.style.background=""; }}
                        onDragOver={e=>{ e.preventDefault(); e.stopPropagation(); e.currentTarget.style.borderColor="#7c3aed"; e.currentTarget.style.background="rgba(124,58,237,0.10)"; }}
                        onDragLeave={e=>{ e.currentTarget.style.borderColor=""; e.currentTarget.style.background=""; }}
                        onDrop={e=>{ e.preventDefault(); e.stopPropagation(); e.currentTarget.style.borderColor=""; e.currentTarget.style.background=""; Array.from(e.dataTransfer.files).forEach(f => uploadDocFile(f, label)); }}>
                        <span style={{ fontSize:22 }}>{icon}</span>
                        <span style={{ fontWeight:600 }}>{label}</span>
                        <span style={{ fontSize:10, opacity:0.6 }}>drop or click</span>
                        <input type="file" hidden multiple onChange={e => {
                          Array.from(e.target.files).forEach(f => uploadDocFile(f, label));
                          e.target.value = "";
                        }} />
                      </label>
                    ))}
                  </div>

                  {/* File list */}
                  {loadFiles.length === 0 && !uploadingDoc && (
                    <div style={{ textAlign:"center", padding:24, color:"var(--text-muted)", fontSize:13 }}>
                      No documents uploaded yet
                    </div>
                  )}
                  {loadFiles.map((f, idx) => {
                    const isDraftBL = /^draft/i.test(f.label || "");
                    return (
                    <div key={f.id || idx} style={{ display:"flex", alignItems:"center", gap:8,
                      padding:"10px 12px", borderRadius:8, border:"1px solid var(--border)",
                      marginBottom:8, background:"var(--bg-base)" }}>
                      <span style={{ fontSize:20 }}>
                        {/pdf/i.test(f.mimeType) ? "📄" : /image/i.test(f.mimeType) ? "🖼" : "📎"}
                      </span>
                      <div style={{ flex:1, minWidth:0 }}>
                        {renamingFile?.id === f.id ? (
                          <div style={{ display:"flex", gap:6, alignItems:"center" }}>
                            <input
                              autoFocus
                              value={renamingFile.name}
                              onChange={e => setRenamingFile(r => ({ ...r, name: e.target.value }))}
                              onKeyDown={async e => {
                                if (e.key === "Enter") {
                                  await fetch(`${API}/api/container-loads/${editLoad._id}/files/${f.id}/rename`, {
                                    method: "PATCH",
                                    headers: { "Content-Type": "application/json" },
                                    body: JSON.stringify({ name: renamingFile.name }),
                                  }).catch(() => {});
                                  setLoadFiles(prev => prev.map(x => x.id === f.id ? { ...x, name: renamingFile.name } : x));
                                  setRenamingFile(null);
                                }
                                if (e.key === "Escape") setRenamingFile(null);
                              }}
                              style={{ ...inp, fontSize:12, padding:"4px 8px", flex:1 }}
                            />
                            <button onClick={async () => {
                              await fetch(`${API}/api/container-loads/${editLoad._id}/files/${f.id}/rename`, {
                                method: "PATCH",
                                headers: { "Content-Type": "application/json" },
                                body: JSON.stringify({ name: renamingFile.name }),
                              }).catch(() => {});
                              setLoadFiles(prev => prev.map(x => x.id === f.id ? { ...x, name: renamingFile.name } : x));
                              setRenamingFile(null);
                            }} style={{ padding:"4px 10px", fontSize:11, background:"#2563eb", color:"#fff",
                              border:"none", borderRadius:6, cursor:"pointer" }}>Save</button>
                            <button onClick={() => setRenamingFile(null)}
                              style={{ padding:"4px 8px", fontSize:11, background:"none",
                                border:"1px solid var(--border)", borderRadius:6, color:"var(--text-muted)", cursor:"pointer" }}>✕</button>
                          </div>
                        ) : (
                          <>
                            <div style={{ fontSize:13, fontWeight:600, overflow:"hidden", textOverflow:"ellipsis", whiteSpace:"nowrap" }}>
                              {f.name}
                            </div>
                            <div style={{ display:"flex", alignItems:"center", gap:6, marginTop:2 }}>
                              {/* Label badge + dropdown */}
                              <select
                                value={f.label || "Document"}
                                onChange={async e => {
                                  const newLabel = e.target.value;
                                  await fetch(`${API}/api/container-loads/${editLoad._id}/files/${f.id}/label`, {
                                    method: "PATCH",
                                    headers: { "Content-Type": "application/json" },
                                    body: JSON.stringify({ label: newLabel }),
                                  }).catch(() => {});
                                  setLoadFiles(prev => prev.map(x => x.id === f.id ? { ...x, label: newLabel } : x));
                                }}
                                style={{ fontSize:10, padding:"2px 4px", borderRadius:4, border:"1px solid var(--border)",
                                  background:"var(--bg-panel)", color:"var(--text-secondary)", cursor:"pointer" }}>
                                {["Draft BL","Stamped BL","HBL","Booking Confirmation","Title","Invoice","Other","Document"]
                                  .map(o => <option key={o} value={o}>{o}</option>)}
                              </select>
                              <span style={{ fontSize:10, color:"var(--text-muted)" }}>
                                {f.modifiedTime ? new Date(f.modifiedTime).toLocaleDateString() : ""}
                              </span>
                            </div>
                          </>
                        )}
                      </div>
                      {/* Email Draft BL */}
                      {isDraftBL && (
                        <button
                          onClick={() => openDraftBlEmail(editLoad)}
                          title="Email Draft BL to customer"
                          style={{ padding:"5px 10px", fontSize:11, background:"rgba(52,211,153,0.12)",
                            border:"1px solid rgba(52,211,153,0.3)", borderRadius:6,
                            color:"#34d399", cursor:"pointer", whiteSpace:"nowrap" }}>
                          📧 Email
                        </button>
                      )}
                      {/* Parse */}
                      <button
                        onClick={async () => {
                          setUploadingDoc(true);
                          try {
                            const proxyUrl = `${API}/api/drive-proxy/${f.id}`;
                            const blob = await fetch(proxyUrl).then(r => r.blob());
                            const file = new File([blob], f.name, { type: f.mimeType });
                            await parseBLFile(file);
                          } catch (e) {
                            flash("❌ Could not parse: " + e.message);
                          } finally {
                            setUploadingDoc(false);
                          }
                        }}
                        title="Parse for BL info"
                        style={{ padding:"5px 10px", fontSize:11, background:"rgba(124,58,237,0.12)",
                          border:"1px solid rgba(124,58,237,0.3)", borderRadius:6,
                          color:"#a78bfa", cursor:"pointer", whiteSpace:"nowrap" }}>
                        🔍 Parse
                      </button>
                      {/* Open */}
                      <a href={f.webViewLink} target="_blank" rel="noreferrer"
                        style={{ padding:"5px 10px", fontSize:11, background:"var(--bg-panel)",
                          border:"1px solid var(--border)", borderRadius:6,
                          color:"var(--text-secondary)", cursor:"pointer", textDecoration:"none", whiteSpace:"nowrap" }}>
                        ↗ Open
                      </a>
                      {/* Rename */}
                      <button
                        onClick={() => setRenamingFile({ id: f.id, name: f.name })}
                        title="Rename file"
                        style={{ padding:"5px 10px", fontSize:11, background:"rgba(251,191,36,0.12)",
                          border:"1px solid rgba(251,191,36,0.3)", borderRadius:6,
                          color:"#fbbf24", cursor:"pointer", whiteSpace:"nowrap" }}>
                        ✏️ Edit
                      </button>
                      {/* Delete */}
                      <button
                        onClick={async () => {
                          if (!window.confirm(`Delete "${f.name}"?`)) return;
                          try {
                            const r = await fetch(`${API}/api/container-loads/${editLoad._id}/files/${f.id}`, { method: "DELETE" });
                            const d = await r.json();
                            if (!r.ok) throw new Error(d.error);
                            setEditLoad(d);
                            setLoadFiles(prev => prev.filter(x => x.id !== f.id));
                            flash("🗑 File removed");
                          } catch (e) { flash("❌ " + e.message); }
                        }}
                        title="Delete file"
                        style={{ padding:"5px 10px", fontSize:11, background:"rgba(248,113,113,0.12)",
                          border:"1px solid rgba(248,113,113,0.3)", borderRadius:6,
                          color:"#f87171", cursor:"pointer", whiteSpace:"nowrap" }}>
                        🗑 Delete
                      </button>
                    </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Footer */}
            {editTab !== "orders" && editTab !== "docs" && (
              <div style={{ display:"flex", gap:10, justifyContent:"flex-end",
                padding:"14px 24px", borderTop:"1px solid var(--border)" }}>
                <button onClick={()=>setEditLoad(null)}
                  style={{ padding:"8px 20px", background:"none", border:"1px solid var(--border)",
                    borderRadius:8, color:"var(--text-secondary)", cursor:"pointer" }}>
                  Cancel
                </button>
                <button onClick={saveEdit} disabled={savingEdit}
                  style={{ padding:"8px 28px", background:"#2563eb", color:"#fff",
                    border:"none", borderRadius:8, fontWeight:600, cursor:"pointer" }}>
                  {savingEdit ? "Saving…" : "Save Changes"}
                </button>
              </div>
            )}
            {(editTab === "orders" || editTab === "docs") && (
              <div style={{ display:"flex", justifyContent:"flex-end",
                padding:"14px 24px", borderTop:"1px solid var(--border)" }}>
                <button onClick={()=>setEditLoad(null)}
                  style={{ padding:"8px 20px", background:"none", border:"1px solid var(--border)",
                    borderRadius:8, color:"var(--text-secondary)", cursor:"pointer" }}>
                  Close
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ── Billing Summary Modal ─────────────────────────────────────────── */}
      {billingLoad && (
        <div style={{ position:"fixed", inset:0, background:"rgba(0,0,0,0.85)", zIndex:1000,
          display:"flex", alignItems:"center", justifyContent:"center", padding:16 }}>
          <div style={{ background:"var(--bg-card)", borderRadius:14, width:"100%", maxWidth:920,
            maxHeight:"90vh", display:"flex", flexDirection:"column", border:"1px solid var(--border)", position:"relative" }}>

            <div style={{ padding:"18px 24px", borderBottom:"1px solid var(--border)",
              display:"flex", alignItems:"center", justifyContent:"space-between" }}>
              <div>
                <h3 style={{ margin:0, fontSize:16 }}>💰 Billing — {billingLoad.name}</h3>
                <div style={{ fontSize:12, color:"var(--text-muted)", marginTop:2 }}>
                  {billingLoad.vessel}{billingLoad.pol ? ` · ${billingLoad.pol} → ${billingLoad.pod}` : ""}
                </div>
              </div>
              <div style={{ display:"flex", alignItems:"center", gap:10 }}>
                {!sendResults && !billingLoading && billingRows.length > 0 && (
                  <button onClick={()=>splitBaf(billingLoad)} disabled={bafBusy}
                    title="Divide the flat per-container BAF fee across the cars in this load and write it to each order's charges"
                    style={{ padding:"6px 12px", fontSize:12, fontWeight:600, borderRadius:8,
                      background:"rgba(180,83,9,0.18)", border:"1px solid rgba(180,83,9,0.45)",
                      color:"var(--warning)", cursor:bafBusy?"default":"pointer", opacity:bafBusy?0.6:1, whiteSpace:"nowrap" }}>
                    {bafBusy ? "Splitting…" : "⚖️ Split Container BAF"}
                  </button>
                )}
                {!sendResults && !billingLoading && billingRows.length > 0 && (
                  <button onClick={()=>splitBaf(billingLoad, "hybrid")} disabled={bafBusy}
                    title="Divide the $750 per-container Hybrid/Electric surcharge across only the Hybrid/Electric cars in this load (order fuel type)"
                    style={{ padding:"6px 12px", fontSize:12, fontWeight:600, borderRadius:8,
                      background:"rgba(16,185,129,0.15)", border:"1px solid rgba(16,185,129,0.45)",
                      color:"var(--success, #10b981)", cursor:bafBusy?"default":"pointer", opacity:bafBusy?0.6:1, whiteSpace:"nowrap" }}>
                    {bafBusy ? "Splitting…" : "🔋 Split Hybrid/EV Surcharge"}
                  </button>
                )}
                {!sendResults && !billingLoading && billingRows.some(r=>r.invoice && r.invoice.status!=="paid") && (
                  <button onClick={() => openPayForm(true)} disabled={paidBusy}
                    title="Record a partial payment — applied to the invoices in order (oldest first) until it runs out"
                    style={{ padding:"6px 12px", fontSize:12, fontWeight:600, borderRadius:8, marginRight:6,
                      background:"rgba(37,99,235,0.12)", border:"1px solid rgba(37,99,235,0.45)",
                      color:"#2563eb", cursor:paidBusy?"default":"pointer", opacity:paidBusy?0.6:1, whiteSpace:"nowrap" }}>
                    💵 Record Payment
                  </button>
                )}
                {!sendResults && !billingLoading && billingRows.some(r=>r.invoice && r.invoice.status!=="paid") && (
                  <button onClick={() => openPayForm(false)} disabled={paidBusy}
                    title="Record a container-wide payment — marks every unpaid invoice in this load as paid for its remaining balance"
                    style={{ padding:"6px 12px", fontSize:12, fontWeight:600, borderRadius:8,
                      background:"rgba(22,101,52,0.18)", border:"1px solid rgba(22,101,52,0.5)",
                      color:"var(--success, #15803d)", cursor:paidBusy?"default":"pointer", opacity:paidBusy?0.6:1, whiteSpace:"nowrap" }}>
                    {paidBusy ? "Marking…" : "💰 Mark All Paid"}
                  </button>
                )}
                <button onClick={()=>{ setBillingLoad(null); setSendResults(null); setPayForm(null); }}
                  style={{ background:"none", border:"none", fontSize:20, cursor:"pointer", color:"var(--text-muted)" }}>✕</button>
              </div>
            </div>

            {payForm && (
              <div style={{ position:"absolute", inset:0, background:"rgba(0,0,0,0.6)", zIndex:1100,
                display:"flex", alignItems:"center", justifyContent:"center", padding:16, borderRadius:14 }}>
                <div style={{ background:"var(--bg-card)", borderRadius:12, padding:20, width:"100%", maxWidth:380,
                  border:"1px solid var(--border)" }}>
                  <h3 style={{ margin:"0 0 4px", fontSize:15 }}>{payForm.partial ? "💵 Record Payment" : "💰 Mark All Paid"}</h3>
                  {payForm.partial ? (() => {
                    const rows = owedRows();
                    const due = rows.reduce((s, x) => s + x.owed, 0);
                    let left = Math.round((parseFloat(payForm.amount) || 0) * 100);
                    const plan = rows.map(x => { const o = Math.round(x.owed * 100); const p = Math.min(o, Math.max(left, 0)); left -= p; return { ...x, pay: p / 100, rest: (o - p) / 100 }; });
                    return (
                      <>
                        <div style={{ fontSize:12, color:"var(--text-muted)", marginBottom:10 }}>
                          Applied to the invoices in order, oldest first, until it runs out. "{billingLoad.name}" owes ${due.toLocaleString(undefined,{minimumFractionDigits:2})}.
                        </div>
                        <label style={{ fontSize:12, fontWeight:600, display:"block", marginBottom:4 }}>Amount received</label>
                        <input type="number" step="0.01" autoFocus value={payForm.amount} onChange={e=>setPayForm(f=>({...f, amount:e.target.value}))}
                          placeholder="e.g. 3600"
                          style={{ width:"100%", padding:"7px 10px", borderRadius:7, border:"1px solid var(--border)",
                            background:"var(--bg-input, var(--bg-card))", color:"var(--text)", marginBottom:8, fontSize:14, fontWeight:600 }} />
                        {parseFloat(payForm.amount) > 0 && (
                          <div style={{ fontSize:12, marginBottom:12, border:"1px solid var(--border)", borderRadius:7, padding:"6px 8px" }}>
                            {plan.map(x => (
                              <div key={x.num} style={{ display:"flex", justifyContent:"space-between", gap:8, color: x.pay ? "var(--text)" : "var(--text-muted)" }}>
                                <span>#{x.ref} {x.num}</span>
                                <span>{x.pay ? `$${x.pay.toLocaleString(undefined,{minimumFractionDigits:2})}` : "—"}{x.pay ? (x.rest > 0.005 ? <b style={{ color:"#b45309" }}> · ${x.rest.toLocaleString(undefined,{minimumFractionDigits:2})} left</b> : <b style={{ color:"#16a34a" }}> · paid</b>) : ""}</span>
                              </div>
                            ))}
                            {left > 0 && <div style={{ color:"#dc2626", marginTop:4 }}>⚠️ ${(left/100).toLocaleString()} more than the load owes — won't be applied</div>}
                          </div>
                        )}
                      </>
                    );
                  })() : (
                    <div style={{ fontSize:12, color:"var(--text-muted)", marginBottom:14 }}>
                      Marks {billingRows.filter(r=>r.invoice && r.invoice.status!=="paid").length} unpaid invoice(s) in
                      {" "}"{billingLoad.name}" as paid, each for its remaining balance.
                    </div>
                  )}
                  <label style={{ fontSize:12, fontWeight:600, display:"block", marginBottom:4 }}>Payment method</label>
                  <input value={payForm.method} onChange={e=>setPayForm(f=>({...f, method:e.target.value}))}
                    placeholder="Wire, Zelle, Cash…"
                    style={{ width:"100%", padding:"7px 10px", borderRadius:7, border:"1px solid var(--border)",
                      background:"var(--bg-input, var(--bg-card))", color:"var(--text)", marginBottom:12, fontSize:13 }} />
                  <label style={{ fontSize:12, fontWeight:600, display:"block", marginBottom:4 }}>Payment date</label>
                  <input type="date" value={payForm.date} onChange={e=>setPayForm(f=>({...f, date:e.target.value}))}
                    style={{ width:"100%", padding:"7px 10px", borderRadius:7, border:"1px solid var(--border)",
                      background:"var(--bg-input, var(--bg-card))", color:"var(--text)", marginBottom:12, fontSize:13 }} />
                  <label style={{ fontSize:12, fontWeight:600, display:"block", marginBottom:4 }}>Reference / confirmation # <span style={{ color:"var(--text-muted)", fontWeight:400 }}>(optional)</span></label>
                  <input value={payForm.reference} onChange={e=>setPayForm(f=>({...f, reference:e.target.value}))}
                    style={{ width:"100%", padding:"7px 10px", borderRadius:7, border:"1px solid var(--border)",
                      background:"var(--bg-input, var(--bg-card))", color:"var(--text)", marginBottom:18, fontSize:13 }} />
                  <div style={{ display:"flex", gap:8, justifyContent:"flex-end" }}>
                    <button onClick={()=>setPayForm(null)} disabled={paidBusy}
                      style={{ padding:"7px 14px", fontSize:13, borderRadius:7, border:"1px solid var(--border)",
                        background:"none", color:"var(--text-muted)", cursor:"pointer" }}>Cancel</button>
                    <button onClick={submitPayForm} disabled={paidBusy}
                      style={{ padding:"7px 14px", fontSize:13, fontWeight:600, borderRadius:7, border:"none",
                        background:"var(--success, #15803d)", color:"#fff", cursor:paidBusy?"default":"pointer", opacity:paidBusy?0.6:1 }}>
                      {paidBusy ? "Saving…" : payForm.partial ? "Record Payment" : "Mark All Paid"}
                    </button>
                  </div>
                </div>
              </div>
            )}

            <div style={{ overflowY:"auto", flex:1, padding:"16px 24px" }}>
              {billingLoading ? (
                <div style={{ textAlign:"center", padding:40, color:"var(--text-muted)" }}>Loading…</div>
              ) : sendResults ? (
                <div>
                  <div style={{ fontSize:14, fontWeight:600, marginBottom:12 }}>Send Results:</div>
                  {sendResults.map((r,i) => (
                    <div key={i} style={{ padding:"8px 12px", borderRadius:8, marginBottom:6,
                      background: r.sent ? "rgba(52,211,153,0.1)" : "rgba(251,191,36,0.1)",
                      border:`1px solid ${r.sent ? "rgba(52,211,153,0.3)" : "rgba(251,191,36,0.3)"}`, fontSize:13 }}>
                      {r.sent ? "✅" : "⚠️"} Invoice {r.invoiceNumber}
                      {r.sent && <span style={{ color:"var(--text-muted)" }}> → {r.to}</span>}
                      {r.skipped && <span style={{ color:"#fbbf24" }}> — Skipped: {r.reason}</span>}
                      {r.error && <span style={{ color:"#f87171" }}> — Error: {r.error}</span>}
                    </div>
                  ))}
                </div>
              ) : (
                <div style={{ overflowX:"auto" }}>
                  <table style={{ width:"100%", borderCollapse:"collapse", fontSize:13 }}>
                    <thead>
                      <tr style={{ borderBottom:"2px solid var(--border)", color:"var(--text-muted)", fontSize:11, textAlign:"left" }}>
                        <th style={{ padding:"6px 8px" }}>Order</th>
                        <th style={{ padding:"6px 8px" }}>Vehicle</th>
                        <th style={{ padding:"6px 8px" }}>Customer</th>
                        <th style={{ padding:"6px 8px", textAlign:"right" }}>Expenses</th>
                        <th style={{ padding:"6px 8px", textAlign:"right" }}>Invoice</th>
                        <th style={{ padding:"6px 8px", textAlign:"right" }}>Discount</th>
                        <th style={{ padding:"6px 8px", textAlign:"right" }}>Profit</th>
                        <th style={{ padding:"6px 8px", textAlign:"center" }}>Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {billingRows.map(row => {
                        const hasInvoice = !!row.invoice;
                        const returnUrl = `/orders/${row.orderId}?returnTo=billing&loadId=${billingLoad._id}`;
                        const rowAdjs = hasInvoice ? appliedDiscounts.flatMap(d => (d.perInvoice || [])
                          .filter(x => String(x.invoiceId) === String(row.invoice._id))
                          .map(x => ({ ...x, label: d.label, kind: d.kind || "discount" }))) : [];
                        const openAdj = rowAdj?.orderId === row.orderId;
                        return (
                        <Fragment key={row.refNumber}>
                        <tr style={{ borderBottom: openAdj ? "none" : "1px solid var(--border)",
                          background: hasInvoice ? "rgba(52,211,153,0.07)" : "rgba(251,191,36,0.06)" }}>
                          <td style={{ padding:"10px 8px", fontWeight:600 }}>
                            <a href={returnUrl}
                              style={{ color:"#60a5fa", textDecoration:"none" }}>#{row.refNumber}</a>
                            {rowAdjs.map((x, i) => (
                              <div key={i} style={{ fontSize:10, fontWeight:500, color: x.kind === "charge" ? "#15803d" : "#dc2626", marginTop:2 }}>
                                {x.kind === "charge" ? "+" : "−"}${Number(x.amount).toFixed(2)} {x.label}
                              </div>
                            ))}
                            {hasInvoice && row.invoice.status !== "paid" && (
                              <div style={{ display:"flex", gap:4, marginTop:4 }}>
                                {[["charge", "+ line"], ["discount", "+ discount"]].map(([kind, txt]) => (
                                  <button key={kind} title={kind === "charge" ? "Add a charge to this order's invoice only" : "Discount this order's invoice only"}
                                    onClick={() => setRowAdj({ orderId: row.orderId, invoiceId: row.invoice._id, refNumber: row.refNumber, kind, label: kind === "charge" ? "" : "Discount", amount: "" })}
                                    style={{ background:"none", border:`1px dashed ${kind === "charge" ? "var(--border)" : "#f87171"}`, borderRadius:4,
                                      color: kind === "charge" ? "var(--text-muted)" : "#f87171", fontSize:10, cursor:"pointer", padding:"1px 5px", whiteSpace:"nowrap" }}>
                                    {txt}
                                  </button>
                                ))}
                              </div>
                            )}
                          </td>
                          <td style={{ padding:"10px 8px" }}>
                            <div style={{ fontWeight:600 }}>{row.vehicle}</div>
                            <div style={{ fontSize:11, color:"var(--text-muted)" }}>{row.vin}</div>
                          </td>
                          <td style={{ padding:"10px 8px", maxWidth:160 }}>
                            <div style={{ whiteSpace:"nowrap", overflow:"hidden", textOverflow:"ellipsis" }}>{row.customerName}</div>
                            <div style={{ fontSize:11, color:"var(--text-muted)", whiteSpace:"nowrap", overflow:"hidden", textOverflow:"ellipsis" }}>
                              {row.customerEmail || <span style={{color:"#f87171"}}>No email</span>}
                            </div>
                          </td>
                          <td style={{ padding:"10px 8px", textAlign:"right" }}>
                            <div style={{ fontWeight:600, color:"#f87171" }}>${row.totalExpenses.toFixed(2)}</div>
                            {row.expenses.map((e,i) => (
                              <div key={i} style={{ fontSize:10, color:"var(--text-muted)" }}>{e.vendor}: ${e.amount.toFixed(2)}</div>
                            ))}
                          </td>
                          <td style={{ padding:"10px 8px", textAlign:"right", fontWeight:600, color:"#34d399" }}>
                            {hasInvoice ? (() => {
                              const paid = (row.invoice.payments || []).reduce((s, p) => s + Number(p.amount || 0), 0);
                              const due = Math.max(0, row.invoiceTotal - paid);
                              return (<>
                                ${row.invoiceTotal.toFixed(2)}
                                {paid > 0.005 && (
                                  <div style={{ fontSize:11, fontWeight:600, marginTop:2, whiteSpace:"nowrap", color: due > 0.005 ? "#b45309" : "#16a34a" }}>
                                    {due > 0.005 ? `paid $${paid.toFixed(2)} · $${due.toFixed(2)} due` : "✓ paid"}
                                  </div>
                                )}
                              </>);
                            })() : (
                              <a href={returnUrl}
                                style={{ fontSize:11, padding:"4px 10px", borderRadius:6, background:"#2563eb",
                                  color:"#fff", fontWeight:700, textDecoration:"none", whiteSpace:"nowrap" }}>
                                + Generate
                              </a>
                            )}
                          </td>
                          <td style={{ padding:"10px 8px", textAlign:"right", fontWeight:600,
                            color: rowDiscount(row) > 0 ? "#dc2626" : "var(--text-muted)" }}>
                            {hasInvoice ? `$${rowDiscount(row).toFixed(2)}` : "—"}
                          </td>
                          <td style={{ padding:"10px 8px", textAlign:"right", fontWeight:700,
                            color: row.profit > 0 ? "#34d399" : row.profit < 0 ? "#f87171" : "var(--text-muted)" }}>
                            {hasInvoice ? `$${row.profit.toFixed(2)}` : "—"}
                            {row.ghana && (
                              <div style={{ fontSize:11, fontWeight:700, color: row.ghana.split >= 0 ? "#fb923c" : "#f87171", whiteSpace:"nowrap", marginTop:3 }}
                                title={`Order charges: sell $${row.ghana.sell.toFixed(2)} − Ghana Cost $${row.ghana.ghanaCost.toFixed(2)}`}>
                                Ghana split ${row.ghana.split.toFixed(2)}
                                {row.ghana.sell > 0 && <span style={{ fontWeight:600, opacity:0.85 }}> ({(row.ghana.split / row.ghana.sell * 100).toFixed(1)}%)</span>}
                              </div>
                            )}
                          </td>
                          <td style={{ padding:"10px 8px", textAlign:"center" }}>
                            {hasInvoice ? (
                              <span style={{ padding:"4px 10px", borderRadius:6, fontSize:11, fontWeight:700,
                                background: row.invoice.status==="paid" ? "#16a34a" : row.invoice.status==="sent" ? "#1d4ed8" : "#b45309",
                                color: "#fff" }}>
                                {row.invoice.status.toUpperCase()}
                              </span>
                            ) : (
                              <span style={{ padding:"4px 10px", borderRadius:6, fontSize:11, fontWeight:700,
                                background:"rgba(251,191,36,0.2)", color:"#fbbf24", border:"1px solid rgba(251,191,36,0.4)" }}>
                                PENDING
                              </span>
                            )}
                          </td>
                        </tr>
                        {openAdj && (
                          <tr style={{ borderBottom:"1px solid var(--border)", background: rowAdj.kind === "charge" ? "rgba(251,191,36,0.06)" : "rgba(248,113,113,0.06)" }}>
                            <td colSpan={8} style={{ padding:"6px 8px" }}>
                              <div style={{ display:"flex", alignItems:"center", gap:8, flexWrap:"wrap", fontSize:12 }}>
                                <strong style={{ color: rowAdj.kind === "charge" ? "var(--text-primary)" : "#dc2626" }}>
                                  {rowAdj.kind === "charge" ? "+ Line" : "+ Discount"} on #{row.refNumber} only:
                                </strong>
                                <input value={rowAdj.label} autoFocus onChange={e => setRowAdj(a => ({ ...a, label: e.target.value }))}
                                  placeholder={rowAdj.kind === "charge" ? "e.g. Storage, Amendment Fee" : "e.g. Loyalty Discount"}
                                  style={{ background:"var(--bg-panel)", border:"1px solid var(--border)", borderRadius:4, padding:"3px 7px", fontSize:12, color:"var(--text-primary)", width:200 }} />
                                <span style={{ color: rowAdj.kind === "charge" ? "var(--text-muted)" : "#f87171" }}>{rowAdj.kind === "charge" ? "$" : "-$"}</span>
                                <input type="number" min="0" step="0.01" value={rowAdj.amount} onChange={e => setRowAdj(a => ({ ...a, amount: e.target.value }))}
                                  style={{ background:"var(--bg-panel)", border:"1px solid var(--border)", borderRadius:4, padding:"3px 7px", fontSize:12, width:90, textAlign:"right",
                                    color: rowAdj.kind === "charge" ? "#15803d" : "#dc2626" }} />
                                <button onClick={applyRowAdj} disabled={discountBusy || !(Number(rowAdj.amount) > 0) || !rowAdj.label.trim()}
                                  style={{ background: rowAdj.kind === "charge" ? "#059669" : "#dc2626", color:"#fff", border:"none", borderRadius:5, fontSize:11, fontWeight:700, padding:"4px 12px", cursor:"pointer",
                                    opacity: (discountBusy || !(Number(rowAdj.amount) > 0) || !rowAdj.label.trim()) ? 0.5 : 1 }}>
                                  {discountBusy ? "…" : "Apply"}
                                </button>
                                <button onClick={() => setRowAdj(null)} style={{ background:"none", border:"none", color:"var(--text-muted)", cursor:"pointer", fontSize:13 }}>✕</button>
                              </div>
                            </td>
                          </tr>
                        )}
                        </Fragment>
                        );
                      })}
                    </tbody>
                    {billingRows.length > 0 && (
                      <tfoot>
                        {extraLines.map((line, i) => (
                          <tr key={i} style={{ borderTop:"1px solid var(--border)", background:"rgba(251,191,36,0.05)" }}>
                            <td colSpan={3} style={{ padding:"7px 8px" }}>
                              <input
                                value={line.label}
                                onChange={e => setExtraLines(p => p.map((l,j) => j===i ? {...l, label:e.target.value} : l))}
                                placeholder="e.g. Amendment Fee"
                                style={{ background:"var(--bg-panel)", border:"1px solid var(--border)", borderRadius:4,
                                  padding:"3px 7px", fontSize:12, color:"var(--text-primary)", width:"100%" }}
                              />
                            </td>
                            <td style={{ padding:"7px 8px", textAlign:"right" }}>
                              <select
                                value={line.mode || "newLine"}
                                onChange={e => setExtraLines(p => p.map((l,j) => j===i ? {...l, mode:e.target.value} : l))}
                                title="Split: divided evenly across each vehicle's own invoice. New Line: not tied to any vehicle — shown as its own line only on the Combined invoice, and left off individual invoices."
                                style={{ background:"var(--bg-panel)", border:"1px solid var(--border)", borderRadius:4,
                                  padding:"3px 5px", fontSize:11, color:"var(--text-primary)" }}>
                                <option value="split">Split / unit</option>
                                <option value="newLine">New Line</option>
                              </select>
                            </td>
                            <td style={{ padding:"7px 8px", textAlign:"right" }}>
                              <div style={{ display:"flex", alignItems:"center", gap:4, justifyContent:"flex-end" }}>
                                <span style={{ color:"var(--text-muted)", fontSize:12 }}>$</span>
                                <input
                                  type="number" value={line.amount}
                                  onChange={e => setExtraLines(p => p.map((l,j) => j===i ? {...l, amount:parseFloat(e.target.value)||0} : l))}
                                  style={{ background:"var(--bg-panel)", border:"1px solid var(--border)", borderRadius:4,
                                    padding:"3px 7px", fontSize:12, color:"#34d399", width:80, textAlign:"right" }}
                                />
                              </div>
                            </td>
                            <td style={{ padding:"7px 8px", textAlign:"right" }}>
                              <button onClick={() => saveExtraLine(i)} disabled={discountBusy || !(line.amount > 0) || !line.label.trim()}
                                title="Save this line on the load and its invoices"
                                style={{ background:"#059669", color:"#fff", border:"none", borderRadius:5, fontSize:11, fontWeight:700, padding:"3px 10px", cursor:"pointer",
                                  opacity:(discountBusy || !(line.amount > 0) || !line.label.trim()) ? 0.5 : 1 }}>
                                {discountBusy ? "…" : "Save"}
                              </button>
                            </td>
                            <td style={{ padding:"7px 8px", textAlign:"right", color:"var(--text-muted)", fontSize:12 }}>—</td>
                            <td style={{ padding:"7px 8px", textAlign:"center" }}>
                              <button onClick={() => setExtraLines(p => p.filter((_,j) => j!==i))} disabled={discountBusy}
                                style={{ background:"none", border:"none", color:"#f87171", cursor:"pointer", fontSize:14 }}>✕</button>
                            </td>
                          </tr>
                        ))}
                        {appliedDiscounts.map(d => editLine?.id === d._id ? (
                          <tr key={d._id} style={{ borderTop:"1px solid var(--border)", background:"rgba(37,99,235,0.07)" }}>
                            <td colSpan={8} style={{ padding:"8px" }}>
                              <div style={{ display:"flex", gap:8, alignItems:"center", flexWrap:"wrap", fontSize:12 }}>
                                <strong>Edit {d.kind === "charge" ? "line" : "discount"}:</strong>
                                <input value={editLine.label} onChange={e => setEditLine(x => ({ ...x, label: e.target.value }))}
                                  style={{ flex:"1 1 220px", background:"var(--bg-panel)", border:"1px solid var(--border)", borderRadius:4, padding:"4px 7px", fontSize:12, color:"var(--text-primary)" }} />
                                <span>$</span>
                                <input type="number" step="0.01" value={editLine.amount} onChange={e => setEditLine(x => ({ ...x, amount: e.target.value }))}
                                  style={{ width:90, background:"var(--bg-panel)", border:"1px solid var(--border)", borderRadius:4, padding:"4px 7px", fontSize:12, color:"var(--text-primary)", textAlign:"right" }} />
                                <select value={editLine.target} onChange={e => setEditLine(x => ({ ...x, target: e.target.value }))}
                                  title="Split across all the open invoices, or put it on one order only"
                                  style={{ background:"var(--bg-panel)", border:"1px solid var(--border)", borderRadius:4, padding:"4px 6px", fontSize:12, color:"var(--text-primary)" }}>
                                  <option value="all">Split between all orders</option>
                                  {billingRows.filter(r => r.invoice).map(r => (
                                    <option key={r.invoice._id} value={r.invoice._id}>Only #{r.refNumber} {r.vehicle}</option>
                                  ))}
                                </select>
                                <button onClick={saveEditLine} disabled={discountBusy}
                                  style={{ background:"#2563eb", color:"#fff", border:"none", borderRadius:5, padding:"4px 12px", fontSize:12, fontWeight:700, cursor:"pointer" }}>
                                  {discountBusy ? "Saving…" : "Save"}
                                </button>
                                <button onClick={() => setEditLine(null)}
                                  style={{ background:"none", border:"1px solid var(--border)", borderRadius:5, padding:"4px 10px", fontSize:12, cursor:"pointer", color:"var(--text-secondary)" }}>Cancel</button>
                              </div>
                            </td>
                          </tr>
                        ) : (
                          <tr key={d._id} style={{ borderTop:"1px solid var(--border)", background:"rgba(248,113,113,0.08)" }}>
                            <td colSpan={4} style={{ padding:"7px 8px", fontSize:12 }}>
                              <strong style={{ color: d.kind === "charge" ? "#15803d" : "#dc2626" }}>✓ {d.kind === "charge" ? "Line added" : "Discount applied"}:</strong> {d.label}
                              <span style={{ color:"var(--text-muted)" }}> — {(d.perInvoice || []).length > 1 ? "split " : ""}{(d.perInvoice || []).map(x => `#${x.orderRef} ${d.kind === "charge" ? "+" : "-"}$${Number(x.amount).toFixed(2)}`).join(", ")}{(d.perInvoice || []).length === 1 ? " only" : ""} · {new Date(d.appliedAt).toLocaleDateString()}</span>
                            </td>
                            <td style={{ padding:"7px 8px", textAlign:"right", color: d.kind === "charge" ? "#15803d" : "#dc2626", fontWeight:700, fontSize:12 }}>{d.kind === "charge" ? "+" : "-"}${Number(d.amount).toFixed(2)}</td>
                            <td colSpan={3} style={{ padding:"7px 8px", textAlign:"center", whiteSpace:"nowrap" }}>
                              {(d.perInvoice || []).length > 1 && (
                                <span style={{ display:"inline-flex", marginRight:8, borderRadius:6, overflow:"hidden", border:"1px solid var(--border)", verticalAlign:"middle" }}
                                  title="How it shows on the Combined invoice. The amounts on each car's invoice are the same either way.">
                                  {[["split", "Split between orders"], ["newLine", "New line"]].map(([m, lbl]) => {
                                    const on = (d.mode || "newLine") === m;
                                    return (
                                      <button key={m} onClick={() => !on && setLineMode(d, m)} disabled={discountBusy}
                                        style={{ border:"none", padding:"3px 9px", fontSize:11, fontWeight: on ? 700 : 500, cursor: on ? "default" : "pointer",
                                          background: on ? "#2563eb" : "var(--bg-panel)", color: on ? "#fff" : "var(--text-secondary)" }}>
                                        {on ? "✓ " : ""}{lbl}
                                      </button>
                                    );
                                  })}
                                </span>
                              )}
                              <button onClick={() => setEditLine({ id: d._id, label: d.label, amount: String(d.amount),
                                  target: (d.perInvoice || []).length === 1 ? String(d.perInvoice[0].invoiceId) : "all" })}
                                disabled={discountBusy} title="Change the name, amount, or which order it's on"
                                style={{ background:"none", border:"1px solid var(--border)", borderRadius:5, color:"#2563eb", cursor:"pointer", fontSize:11, padding:"2px 8px", marginRight:6 }}>Edit</button>
                              <button onClick={() => removeDiscount(d)} disabled={discountBusy} title="Take it back off the invoice(s)"
                                style={{ background:"none", border:"1px solid var(--border)", borderRadius:5, color:"var(--text-secondary)", cursor:"pointer", fontSize:11, padding:"2px 8px" }}>Remove</button>
                            </td>
                          </tr>
                        ))}
                        {discountLines.map((line, i) => (
                          <tr key={`disc-${i}`} style={{ borderTop:"1px solid var(--border)", background:"rgba(248,113,113,0.05)" }}>
                            <td colSpan={3} style={{ padding:"7px 8px" }}>
                              <input
                                value={line.label}
                                onChange={e => setDiscountLines(p => p.map((l,j) => j===i ? {...l, label:e.target.value} : l))}
                                placeholder="e.g. Loyalty Discount"
                                style={{ background:"var(--bg-panel)", border:"1px solid var(--border)", borderRadius:4,
                                  padding:"3px 7px", fontSize:12, color:"var(--text-primary)", width:"100%" }}
                              />
                            </td>
                            <td style={{ padding:"7px 8px" }} />
                            <td style={{ padding:"7px 8px", textAlign:"right" }}>
                              <div style={{ display:"flex", alignItems:"center", gap:4, justifyContent:"flex-end" }}>
                                <span style={{ color:"#f87171", fontSize:12 }}>-$</span>
                                <input
                                  type="number" value={line.amount}
                                  onChange={e => setDiscountLines(p => p.map((l,j) => j===i ? {...l, amount:parseFloat(e.target.value)||0} : l))}
                                  style={{ background:"var(--bg-panel)", border:"1px solid var(--border)", borderRadius:4,
                                    padding:"3px 7px", fontSize:12, color:"#f87171", width:80, textAlign:"right" }}
                                />
                              </div>
                            </td>
                            <td style={{ padding:"7px 8px", textAlign:"right" }}>
                              <button onClick={() => applyDiscount(i)} disabled={discountBusy || !(line.amount > 0)}
                                title="Split this discount across each car's invoice and save it"
                                style={{ background:"#dc2626", color:"#fff", border:"none", borderRadius:5, fontSize:11, fontWeight:700, padding:"3px 10px", cursor:"pointer", opacity:(discountBusy || !(line.amount > 0)) ? 0.5 : 1 }}>
                                {discountBusy ? "…" : "Apply"}
                              </button>
                            </td>
                            <td style={{ padding:"7px 8px", textAlign:"center" }}>
                              <button onClick={() => setDiscountLines(p => p.filter((_,j) => j!==i))}
                                style={{ background:"none", border:"none", color:"#f87171", cursor:"pointer", fontSize:14 }}>✕</button>
                            </td>
                            <td />
                          </tr>
                        ))}
                        <tr>
                          <td colSpan={8} style={{ padding:"6px 8px", display:"flex", gap:8 }}>
                            <button onClick={() => setExtraLines(p => [...p, { label:"Amendment Fee", amount:0, mode:"newLine" }])}
                              title="Starts as a New line; after it's saved you can switch it to Split between orders"
                              style={{ background:"none", border:"1px dashed var(--border)", borderRadius:6,
                                color:"var(--text-muted)", fontSize:12, cursor:"pointer", padding:"4px 12px" }}>
                              + Add line
                            </button>
                            <button onClick={() => setDiscountLines(p => [...p, { label:"Discount", amount:0 }])}
                              style={{ background:"none", border:"1px dashed #f87171", borderRadius:6,
                                color:"#f87171", fontSize:12, cursor:"pointer", padding:"4px 12px" }}>
                              + Add Discount
                            </button>
                          </td>
                        </tr>
                        <tr style={{ borderTop:"2px solid var(--border)", fontWeight:700 }}>
                          <td colSpan={3} style={{ padding:"10px 8px", color:"var(--text-muted)", fontSize:12 }}>TOTALS</td>
                          <td style={{ padding:"10px 8px", textAlign:"right", color:"#f87171" }}>
                            ${billingRows.reduce((s,r)=>s+r.totalExpenses,0).toFixed(2)}
                          </td>
                          <td style={{ padding:"10px 8px", textAlign:"right", color:"#34d399" }}>
                            ${(billingRows.reduce((s,r)=>s+r.invoiceTotal,0) + extraLines.reduce((s,l)=>s+(l.amount||0),0)).toFixed(2)}
                          </td>
                          <td style={{ padding:"10px 8px", textAlign:"right", color: billingRows.some(r => rowDiscount(r) > 0) ? "#dc2626" : "var(--text-muted)" }}>
                            ${billingRows.reduce((s,r)=>s+rowDiscount(r),0).toFixed(2)}
                          </td>
                          <td style={{ padding:"10px 8px", textAlign:"right",
                            color: (billingRows.reduce((s,r)=>s+r.profit,0) + extraLines.reduce((s,l)=>s+(l.amount||0),0))>=0 ? "#34d399" : "#f87171" }}>
                            ${(billingRows.reduce((s,r)=>s+r.profit,0) + extraLines.reduce((s,l)=>s+(l.amount||0),0)).toFixed(2)}
                            {billingRows.some(r => r.ghana) && (() => {
                              const gr = billingRows.filter(r => r.ghana);
                              const sp = gr.reduce((s,r)=>s+r.ghana.split,0), sl = gr.reduce((s,r)=>s+r.ghana.sell,0);
                              return (
                                <div style={{ fontSize:11, color: sp >= 0 ? "#fb923c" : "#f87171", whiteSpace:"nowrap", marginTop:3 }}>
                                  Ghana split ${sp.toFixed(2)}{sl > 0 && ` (${(sp / sl * 100).toFixed(1)}%)`}
                                </div>);
                            })()}
                          </td>
                          <td />
                        </tr>
                        {/* Payments on this load: billed / received / still due, and what each payment covered */}
                        {billingRows.some(r => r.invoice) && (() => {
                          const inv = billingRows.filter(r => r.invoice);
                          const billed = inv.reduce((s, r) => s + r.invoiceTotal, 0);
                          const pays = inv.flatMap(r => (r.invoice.payments || []).map(p => ({ ...p, ref: r.refNumber, num: r.invoice.invoiceNumber })));
                          const received = pays.reduce((s, p) => s + Number(p.amount || 0), 0);
                          const due = Math.max(0, billed - received);
                          const fullyPaid = inv.filter(r => (r.invoice.payments || []).reduce((s, p) => s + Number(p.amount || 0), 0) >= r.invoiceTotal - 0.005).length;
                          // group payments by date + method + note (one container payment = one group)
                          const groups = {};
                          for (const p of pays) {
                            const k = `${String(p.date || "").slice(0, 10)}|${p.method || ""}|${p.notes || ""}`;
                            (groups[k] ||= { date: p.date, method: p.method, notes: p.notes, total: 0, parts: [] });
                            groups[k].total += Number(p.amount || 0); groups[k].parts.push(p);
                          }
                          const money = n => `$${n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
                          return (
                            <tr>
                              <td colSpan={9} style={{ padding:"10px 8px" }}>
                                <div style={{ display:"flex", gap:18, flexWrap:"wrap", alignItems:"center", fontSize:13, padding:"10px 12px", borderRadius:8, background:"var(--bg-elevated)", border:"1px solid var(--border)" }}>
                                  <strong style={{ fontSize:12, color:"var(--text-muted)" }}>PAYMENTS</strong>
                                  <span>Billed <b>{money(billed)}</b></span>
                                  <span style={{ color:"#16a34a" }}>Received <b>{money(received)}</b></span>
                                  <span style={{ color: due > 0.005 ? "#dc2626" : "#16a34a" }}>{due > 0.005 ? <>Still due <b>{money(due)}</b></> : <b>✓ Paid in full</b>}</span>
                                  <span style={{ color:"var(--text-muted)" }}>{fullyPaid} of {inv.length} invoice(s) paid</span>
                                </div>
                                {Object.values(groups).map((g, i) => (
                                  <div key={i} style={{ fontSize:12, color:"var(--text-secondary)", marginTop:6, paddingLeft:12 }}>
                                    💵 {g.date ? new Date(g.date).toLocaleDateString("en-US", { timeZone: "UTC" }) : ""} · {g.method || "—"} · <b>{money(g.total)}</b>
                                    {g.notes ? <span style={{ color:"var(--text-muted)" }}> · {g.notes}</span> : null}
                                    <span style={{ color:"var(--text-muted)" }}> → {g.parts.map(p => `#${p.ref} ${money(Number(p.amount))}`).join(", ")}</span>
                                  </div>
                                ))}
                              </td>
                            </tr>
                          );
                        })()}
                      </tfoot>
                    )}
                  </table>
                </div>
              )}
            </div>

            {/* Email preview panel */}
            {sendPreview && !sendResults && (
              <div style={{ padding:"16px 24px", borderTop:"2px solid var(--border)", background:"rgba(124,58,237,0.06)" }}>
                <div style={{ fontSize:12, fontWeight:700, color:"#a78bfa", marginBottom:10, textTransform:"uppercase", letterSpacing:"0.05em" }}>
                  📧 Preview — confirm before sending
                </div>
                <div style={{ display:"grid", gap:8 }}>
                  <div>
                    <label style={lbl}>TO</label>
                    <input value={sendPreview.to} onChange={e=>setSendPreview(p=>({...p,to:e.target.value}))} style={inp} />
                  </div>
                  <div>
                    <label style={lbl}>SUBJECT</label>
                    <input value={sendPreview.subject} onChange={e=>setSendPreview(p=>({...p,subject:e.target.value}))} style={inp} />
                  </div>
                  <div>
                    <label style={lbl}>BODY</label>
                    <textarea value={sendPreview.body} onChange={e=>setSendPreview(p=>({...p,body:e.target.value}))}
                      rows={6} style={{...inp, resize:"vertical", fontFamily:"inherit"}} />
                  </div>
                  {(() => {
                    const invoiceCount = billingRows.filter(r=>r.invoice&&r.invoice.status!=="paid").length;
                    return (
                      <div style={{ fontSize:11, color:"var(--text-muted)", display:"flex", flexDirection:"column", gap:3 }}>
                        <span>📄 {invoiceCount} invoice PDF(s) will be attached</span>
                        {!draftBl ? (
                          <span>🔎 Checking for a Draft BL…</span>
                        ) : draftBl.found ? (
                          <span style={{ color:"#34d399", fontWeight:600 }}>
                            📝 Draft BL will be attached: {draftBl.name}{draftBl.orderRef ? ` (from order #${draftBl.orderRef})` : ""}
                          </span>
                        ) : (
                          <span style={{ color:"#f87171", fontWeight:600 }}>
                            {draftBl.error ? "⚠️ Couldn't check for a Draft BL" : "⚠️ No Draft BL will be attached — none found in this load's or its orders' docs"}
                          </span>
                        )}
                      </div>
                    );
                  })()}
                  {sendPreview.combined && (
                    <button type="button" onClick={()=>{
                        const validLines = extraLines.filter(l => l.label && l.amount);
                        const qsParams = [...(validLines.length?[`extraLines=${encodeURIComponent(JSON.stringify(validLines))}`]:[])];
                        const qs = qsParams.length ? `?${qsParams.join("&")}` : "";
                        const a = document.createElement("a");
                        a.href = authUrl(`/api/container-loads/${billingLoad._id}/combined-invoice-pdf${qs}`);
                        a.download = `Combined-Invoice-${billingLoad.name}.pdf`;
                        document.body.appendChild(a); a.click(); document.body.removeChild(a);
                      }}
                      style={{ alignSelf:"flex-start", padding:"5px 12px", background:"none", border:"1px solid var(--border)",
                        borderRadius:6, color:"var(--text-secondary)", fontSize:11, cursor:"pointer" }}>
                      ⬇ Download preview PDF (includes lines below)
                    </button>
                  )}
                </div>
              </div>
            )}

            {!sendResults && !billingLoading && (
              <div style={{ padding:"14px 24px", borderTop:"1px solid var(--border)",
                display:"flex", gap:10, justifyContent:"flex-end" }}>
                <button onClick={()=>{ setBillingLoad(null); setSendPreview(null); setSendResults(null); }}
                  style={{ padding:"8px 20px", background:"none", border:"1px solid var(--border)",
                    borderRadius:8, color:"var(--text-secondary)", cursor:"pointer" }}>Close</button>
                {!sendPreview ? (
                  <div style={{ display:"flex", gap:8 }}>
                    {(() => {
                      const disabled = billingRows.every(r=>!r.invoice||r.invoice.status==="paid");
                      const buildPreview = (combined) => {
                        const TEMA_EMAILS = ["Israel@dorldorgh.com","dominic@dorldorgh.com","charlotte@dorldorgh.com","kweku.atia@dorldorgh.com","richard@dorldorgh.com","henrietta.larkyne@dorldorgh.com","Godwin@dorldorgh.com"];
                        const isTema = /tema/i.test(billingLoad.pod || "");
                        const customerEmail = billingRows.find(r=>r.customerEmail)?.customerEmail || "";
                        const to = isTema ? [...TEMA_EMAILS,...(customerEmail?[customerEmail]:[])].join(", ") : customerEmail;
                        const vessel = billingLoad.vessel || "";
                        const booking = billingLoad.bookingNumber || "";
                        const subject = `Invoice${combined?" (Combined)":"s"} — Load ${billingLoad.name}${booking?" / Booking "+booking:""}${vessel?" / "+vessel:""}`;
                        const openRows = billingRows.filter(r=>r.invoice&&r.invoice.status!=="paid");
                        // Container-wide lines already saved on the load (split over 2+ invoices):
                        // listed once below the cars, and each car shows its amount without its share
                        const openIds = new Set(openRows.map(r => String(r.invoice._id)));
                        const wide = (appliedDiscounts || []).filter(d => (d.perInvoice || []).length > 1 && (d.mode || "newLine") === "newLine");
                        const sgn = d => d.kind === "charge" ? 1 : -1;
                        const wideShare = (r) => wide.reduce((s, d) => s + sgn(d) * (d.perInvoice.find(p => String(p.invoiceId) === String(r.invoice._id))?.amount || 0), 0);
                        const wideOnOpen = d => d.perInvoice.filter(p => openIds.has(String(p.invoiceId))).reduce((s, p) => s + p.amount, 0);
                        const wideDisc = (r) => wide.filter(d => d.kind !== "charge").reduce((s, d) => s + (d.perInvoice.find(p => String(p.invoiceId) === String(r.invoice._id))?.amount || 0), 0);
                        // A discounted car (its own discount) shows its price, the discount, and what's due
                        const vehicleNames = openRows.map(r => {
                          const base = r.invoiceTotal - wideShare(r);
                          const disc = rowDiscount(r) - wideDisc(r);
                          const amt  = disc > 0.005
                            ? `$${(base + disc).toFixed(2)} − $${disc.toFixed(2)} discount = $${base.toFixed(2)}`
                            : `$${base.toFixed(2)}`;
                          return `  • ${r.vehicle}${r.vin?` | VIN: ${r.vin}`:""} (Ref #${r.refNumber}) — ${amt}`;
                        }).join("\n");
                        const savedNames = wide.filter(d => wideOnOpen(d) > 0)
                          .map(d => `  • ${d.label}${d.kind === "charge" ? "" : " (discount)"} — ${d.kind === "charge" ? "" : "−"}$${wideOnOpen(d).toFixed(2)}`).join("\n");
                        // "New Line" extras only ever land on the Combined PDF (see the
                        // Split/New Line choice on "+ Add line"), so only list them here
                        // too when sending combined — otherwise they'd reference a charge
                        // that isn't actually on any of the individual invoices being sent.
                        const extraNames = extraLines.filter(l => l.label && l.amount && (combined || l.mode !== "newLine"))
                          .map(l => `  • ${l.label} — $${Number(l.amount).toFixed(2)}`).join("\n");
                        const grandTotal = openRows.reduce((s, r) => s + r.invoiceTotal, 0)
                          + extraLines.filter(l => l.label && l.amount && (combined || l.mode !== "newLine")).reduce((s, l) => s + Number(l.amount), 0);
                        const carDisc = openRows.reduce((s, r) => s + rowDiscount(r) - wideDisc(r), 0);
                        const totalLine = `\nTotal due: $${grandTotal.toFixed(2)}${carDisc > 0.005 ? ` (includes $${carDisc.toFixed(2)} discount)` : ""}`;
                        const names = [vehicleNames, savedNames, extraNames, totalLine].filter(Boolean).join("\n");
                        const body = `Dear Customer,\n\nPlease find ${combined?"the combined invoice":"your invoices"} attached for the following vehicles:\n\n${names}\n\nVessel: ${vessel}\nBooking #: ${booking}\n\nThank you,\nEli Levy\nDor Ldor Global\n9172003998\nDorLdorGlobal@gmail.com`;
                        setSendPreview({ to, subject, body, combined });
                        setDraftBl(null);
                        fetch(`${API}/api/container-loads/${billingLoad._id}/draft-bl`)
                          .then(r => r.json()).then(setDraftBl)
                          .catch(() => setDraftBl({ found: false, error: true }));
                      };
                      return (<>
                        <button disabled={disabled} onClick={()=>buildPreview(false)}
                          style={{ padding:"8px 16px", background:"rgba(124,58,237,0.85)", border:"none", borderRadius:8, color:"#fff", fontWeight:600, cursor:"pointer", opacity:disabled?0.4:1 }}>
                          📧 Send All Invoices
                        </button>
                        <button disabled={disabled} onClick={()=>buildPreview(true)}
                          style={{ padding:"8px 16px", background:"rgba(236,72,153,0.85)", border:"none", borderRadius:8, color:"#fff", fontWeight:600, cursor:"pointer", opacity:disabled?0.4:1 }}>
                          📄 Send Combined
                        </button>
                      </>);
                    })()}
                  </div>
                ) : (
                  <button disabled={sendingAll || !sendPreview.to}
                    onClick={async()=>{
                      setSendingAll(true);
                      try {
                        const endpoint = sendPreview.combined ? "send-combined-invoice" : "send-all-invoices";
                        const r = await fetch(`${API}/api/container-loads/${billingLoad._id}/${endpoint}`, {
                          method:"POST", headers:{"Content-Type":"application/json"},
                          body: JSON.stringify({ to: sendPreview.to, subject: sendPreview.subject, body: sendPreview.body,
                            extraLines: extraLines.filter(l => l.label && l.amount) }),
                        });
                        const d = await r.json();
                        if (!r.ok) throw new Error(d.error);
                        setSendResults([{ sent: true, to: sendPreview.to, count: d.sent, attachments: d.attachments || [d.filename] }]);
                        // Lines that were just saved onto the invoices — clear them so a
                        // second send can't add them again (combined saves all; send-all
                        // saves the Split ones, New Line ones stay for a combined send)
                        setExtraLines(p => sendPreview.combined ? [] : p.filter(l => l.mode === "newLine"));
                        await refreshBilling(billingLoad);
                        setSendPreview(null);
                      } catch(e) { flash("❌ "+e.message); }
                      setSendingAll(false);
                    }}
                    style={{ padding:"8px 20px", background:"rgba(52,211,153,0.85)", border:"none",
                      borderRadius:8, color:"#fff", fontWeight:600, cursor:"pointer", opacity:sendingAll?0.6:1 }}>
                    {sendingAll ? "Sending…" : `✅ Confirm & Send${sendPreview.combined?" Combined":""}`}
                  </button>
                )}
              </div>
            )}
            {sendResults && (
              <div style={{ padding:"14px 24px", borderTop:"1px solid var(--border)" }}>
                {sendResults.map((r,i) => (
                  <div key={i} style={{ fontSize:13, color:"#34d399", marginBottom:4 }}>
                    ✅ {r.count} invoice(s) sent to {r.to}
                    {r.attachments && <div style={{ fontSize:11, color:"var(--text-muted)" }}>{r.attachments.join(", ")}</div>}
                  </div>
                ))}
                <div style={{ display:"flex", justifyContent:"flex-end", marginTop:10 }}>
                  <button onClick={()=>{ setBillingLoad(null); setSendResults(null); setSendPreview(null); }}
                    style={{ padding:"8px 20px", background:"rgba(52,211,153,0.15)", border:"1px solid rgba(52,211,153,0.3)",
                      borderRadius:8, color:"#34d399", fontWeight:600, cursor:"pointer" }}>Done</button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ── Draft BL Email Modal ──────────────────────────────────────────── */}
      {draftBlEmail && (
        <div style={{ position:"fixed", inset:0, background:"rgba(0,0,0,0.85)", zIndex:1200,
          display:"flex", alignItems:"center", justifyContent:"center", padding:16 }}>
          <div style={{ background:"var(--bg-panel)", borderRadius:14, width:"100%", maxWidth:560,
            border:"1px solid var(--border)", boxShadow:"0 25px 60px rgba(0,0,0,0.5)" }}>
            <div style={{ padding:"18px 24px", borderBottom:"1px solid var(--border)", display:"flex", justifyContent:"space-between", alignItems:"center" }}>
              <div style={{ fontWeight:700, fontSize:15 }}>📧 Email Draft BL</div>
              <button onClick={() => setDraftBlEmail(null)}
                style={{ background:"none", border:"none", color:"var(--text-muted)", fontSize:18, cursor:"pointer" }}>✕</button>
            </div>
            <div style={{ padding:"20px 24px", display:"grid", gap:12 }}>
              <div>
                <label style={lbl}>TO</label>
                <input value={draftBlEmail.to} onChange={e => setDraftBlEmail(p=>({...p,to:e.target.value}))} style={inp} />
              </div>
              <div>
                <label style={lbl}>SUBJECT</label>
                <input value={draftBlEmail.subject} onChange={e => setDraftBlEmail(p=>({...p,subject:e.target.value}))} style={inp} />
              </div>
              <div>
                <label style={lbl}>BODY</label>
                <textarea value={draftBlEmail.body} onChange={e => setDraftBlEmail(p=>({...p,body:e.target.value}))}
                  rows={10} style={{...inp, resize:"vertical", fontFamily:"inherit", fontSize:12}} />
              </div>
              <div style={{ fontSize:11, color:"var(--text-muted)" }}>
                The Draft BL PDF will be attached automatically.
              </div>
            </div>
            <div style={{ padding:"14px 24px", borderTop:"1px solid var(--border)", display:"flex", gap:10, justifyContent:"flex-end" }}>
              <button onClick={() => setDraftBlEmail(null)}
                style={{ padding:"8px 20px", background:"none", border:"1px solid var(--border)",
                  borderRadius:8, color:"var(--text-secondary)", cursor:"pointer" }}>Cancel</button>
              <button disabled={sendingDraftBl || !draftBlEmail.to} onClick={async () => {
                setSendingDraftBl(true);
                try {
                  const r = await fetch(`${API}/api/container-loads/${draftBlEmail.loadId}/email-draft-bl`, {
                    method:"POST", headers:{"Content-Type":"application/json"},
                    body: JSON.stringify({ to: draftBlEmail.to, subject: draftBlEmail.subject, body: draftBlEmail.body }),
                  });
                  const d = await r.json();
                  if (!r.ok) throw new Error(d.error);
                  setDraftBlEmail(null);
                  flash("✅ Draft BL sent to " + draftBlEmail.to);
                } catch(e) { flash("❌ " + e.message); }
                setSendingDraftBl(false);
              }} style={{ padding:"8px 20px", background:"rgba(52,211,153,0.85)", border:"none",
                borderRadius:8, color:"#fff", fontWeight:600, cursor:"pointer", opacity: sendingDraftBl ? 0.6 : 1 }}>
                {sendingDraftBl ? "Sending…" : "✉️ Send Draft BL"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
