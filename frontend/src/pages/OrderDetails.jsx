import React, { useEffect, useRef, useState } from "react";
import { useParams, useNavigate, useLocation } from "react-router-dom";
import { authUrl } from "../lib/auth";
import { findTowRate } from "../lib/towRates";
import { portLineFromDelivery, lineFromText, polFromText, pickTerminal } from "../lib/ports";
import { VendorAcct } from "../components/VendorAcct";
import CdListingButton from "../components/CdListingButton";
import TitleFlow from "../components/TitleFlow";

// Order dates are stored as "11/30/2026" (M/D/YYYY); date inputs need "2026-11-30".
const toISODate = (s) => {
  const v = String(s || "").trim();
  if (!v) return "";
  if (/^\d{4}-\d{2}-\d{2}/.test(v)) return v.slice(0, 10);
  const m = v.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (m) return `${m[3]}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}`;
  const d = new Date(v);
  return isNaN(d) ? "" : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

// …and back: "2026-11-30" → "11/30/2026" (the format orders store)
const fromISODate = (iso) => {
  const m = String(iso || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? `${+m[2]}/${+m[3]}/${m[1]}` : "";
};

// Today as YYYY-MM-DD in the user's own time zone (for comparing date-only values)
const todayLocalISO = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

const API = import.meta.env.VITE_API_URL || "http://localhost:4000";

// ── DR field option lists ─────────────────────────────────────────────────────
const POL_OPTIONS = ["JACKSONVILLE","BALTIMORE","BRUNSWICK","FREEPORT","DAVISVILLE","WILMINGTON","NEWARK","PROVIDENCE"];
const POD_OPTIONS = ["LAGOS","TEMA","COTONOU","LOME","DAKAR","ABIDJAN","ACCRA","BANJUL","CONAKRY","FREETOWN","MONROVIA","NOUAKCHOTT"];
// TERMINAL_MAP is built dynamically from address book — see drPortEntries state
const TERMINAL_MAP = {}; // fallback empty — real data comes from address book

// defaultSell = fixed sell price pre-fill; hasDesc = show description sub-input
const feeRows = [
  ["emergencyBafFee",     "Emergency BAF",                 { defaultSell: 100, defaultCost: 100 }],
  ["hybridElectricFee",   "Hybrid/Electric Surcharge",     {}],
  ["nonRunnerFee",        "Non-runner Fee",                { defaultSell: 400  }],
  ["forkliftFee",         "Forklift Fee",                  { defaultSell: 500  }],
  ["storageAuctionFee",   "Storage Fee – Auction",         {}],
  ["storageWarehouseFee", "Storage Fee – Warehouse",       {}],
  ["storagePortFee",      "Storage Fee – Port",            {}],
  ["redeliveryFee",       "Re-delivery Fee",               {}],
  ["titleProcessingFee",  "Title Processing Fee",          {}],
  ["mechanicalCharges",   "Mechanical Charges",            { hasDesc: true }],
  ["warehouseInOutFee",   "Warehouse In/Out Fee",          { defaultSell: 150  }],
  ["customsDemurrageFee", "Customs Demurrage Fee",         {}],
  ["customsHoldingFee",   "Customs Holding Fee",           {}],
  ["vesselRolloverFee",   "Vessel Rollover Fee",           {}],
  ["blFedexFee",          "FedEx/Mailing Fee",             { defaultSell: 35, defaultCost: 11.80 }],
  ["noTitleDeliveryFee",  "No Title Delivery at Port Fee", { defaultSell: 75   }],
  ["ctnFee",              "CTN Fee",                       { defaultSell: 75   }],
  ["dryRunFee",           "Dry Run Fee",                   { defaultSell: 75   }],
  ["inOutFee",            "In & Out Fee",                  { category: "Loaders & Warehouses" }],
  ["miscellaneousFee",    "Miscellaneous Fee",             { hasDesc: true }],
];

// Fees Dor Ldor Global Ghana pays 100% of — every additional fee except non-runner
// and forklift (those are part of the freight). Kept out of the freight profit split;
// Ghana's cost for them is the sell price (or the real cost if higher). Same rule as backend/utils/ghana.js.
const SPLIT_FEES    = ["nonRunnerFee", "forkliftFee"];
const NO_SPLIT_FEES = feeRows.map(([k]) => k).filter(k => !SPLIT_FEES.includes(k));
// Towing sold for $500 or less: Ghana's profit on the tow is $150 (Ghana Cost = sell − 150),
// unless our real profit is already under $150 — then real cost. Same as backend ghanaTowAuto.
const ghanaTowAuto = (sell, cost) => (sell > 0 && sell <= 500 ? Math.max(cost, sell - 150) : cost);

// Driver fees are { description, amount: sell, cost }. Older ones have no cost
// key: their amount is what the driver charged, with no sell price yet.
const driverFeeCost = f => Number((f.cost === undefined ? f.amount : f.cost) || 0);
const driverFeeSell = f => Number((f.cost === undefined ? 0 : f.amount) || 0);
const driverFeeInvoiceItems = charges => (charges.driverFees || [])
  .filter(f => driverFeeSell(f) > 0)
  .map(f => ({ description: f.description, amount: String(driverFeeSell(f)) }));
// Bill lines for the trucker: what the driver charges us
const driverFeeBillItems = fees => (fees || [])
  .filter(f => driverFeeCost(f) > 0)
  .map(f => ({ description: f.description, amount: driverFeeCost(f) }));

// No Title delivery at the port — sell $75 everywhere. Cost: Sallaum $25 (Baltimore:
// Tartan $75, APS/Tradepoint $47.50), ACL $30. Providence (Sallaum & ACL) takes no
// units without a title → { providence: true }.
function noTitleDeliveryRate({ line, pol, terminal }) {
  const isAcl = /\b(ACL|GRIMALDI)\b/i.test(line || "");
  const isSallaum = /SALLAUM/i.test(line || "");
  const where = `${pol || ""} ${terminal || ""}`;
  if (/PROVIDENCE/i.test(where) && (isAcl || isSallaum)) return { providence: true };
  if (isAcl) return { sell: 75, cost: 30 };
  if (isSallaum) {
    if (/BALTIMORE/i.test(where)) return { sell: 75, cost: /\bAPS\b|TRADEPOINT|ATLANTIC/i.test(terminal || "") ? 47.5 : 75 };
    return { sell: 75, cost: 25 };
  }
  return null;
}

const defaultCharges = {
  towingCharge: "0.00",
  oceanFreight: "0.00",
  nonRunnerFee: "0.00",
  forkliftFee: "0.00",
  storageAuctionFee:   "0.00",
  storageWarehouseFee: "0.00",
  storagePortFee:      "0.00",
  redeliveryFee: "0.00",
  titleProcessingFee: "0.00",
  mechanicalCharges: "0.00",
  warehouseInOutFee: "0.00",
  customsDemurrageFee: "0.00",
  customsHoldingFee: "0.00",
  vesselRolloverFee: "0.00",
  blFedexFee: "0.00",
  noTitleDeliveryFee: "0.00",
  emergencyBafFee: "100",
  emergencyBafFeeCost: "100",
  ctnFee: "0.00",
  dryRunFee: "0.00",
  inOutFee: "0.00",
  miscellaneousFee: "0.00",
  extraTows: [], // [{ description, amount, cost }]
};

function TowingVerifyForm({ verify, orderId, deliveryLocation, onDone }) {
  const [updateTable, setUpdateTable] = useState(false);
  const [saving, setSaving] = useState(false);
  // Mirrors the server's own lane check (see confirm-towing-cost) so the
  // checkbox label tells the truth about which field will actually change —
  // a delivery like "EZ CARGO" only reads as a warehouse via the matched
  // pricing row's own warehouse name, not the literal word "warehouse".
  const [isWarehouse, setIsWarehouse] = useState(/WAREHOUSE/i.test(deliveryLocation || ""));
  useEffect(() => {
    if (!verify.pickupCity) return;
    fetch(`${API}/api/pricing?type=towing`).then(r => r.json()).then(rates => {
      if (!Array.isArray(rates)) return;
      const rate = findTowRate(rates, { city: verify.pickupCity, state: verify.pickupState, pickupName: verify.pickupName || verify.pickupLocation, pol: verify.pol });
      if (!rate) return;
      const deliv = (deliveryLocation || "").toUpperCase();
      setIsWarehouse(/WAREHOUSE/i.test(deliv) || (rate.warehouse && deliv.includes((rate.warehouse || "").toUpperCase())));
    }).catch(() => {});
  }, [verify.pickupCity, verify.pol, deliveryLocation]);

  const confirm = async () => {
    setSaving(true);
    try {
      const res = await fetch(`${API}/api/orders/${orderId}/confirm-towing-cost`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          towingCost:         verify.dispatchCost,
          updatePricingTable: updateTable,
          pickupCity:         verify.pickupCity,
          pol:                verify.pol,
        }),
      });
      if (!res.ok) throw new Error("Server error " + res.status);
      onDone(true);
    } catch (e) {
      alert("Update failed: " + e.message);
    }
    setSaving(false);
  };

  return (
    <div>
      <label style={{ display:"flex", alignItems:"center", gap:10, fontSize:13,
        padding:"10px 14px", borderRadius:8, background:"var(--bg-panel)",
        border:"1px solid var(--border)", cursor:"pointer", marginBottom:16 }}>
        <input type="checkbox" checked={updateTable} onChange={e => setUpdateTable(e.target.checked)}
          style={{ width:16, height:16, cursor:"pointer" }} />
        <span>
          Also update <strong>Towing Charges table</strong> for{" "}
          <span style={{ color:"var(--accent)" }}>{verify.pickupCity || "this city"}</span>
          {verify.pol ? <> → <span style={{ color:"var(--accent)" }}>{verify.pol}</span></> : ""}
          {" "}to <strong style={{ color:"#fbbf24" }}>${verify.dispatchCost.toLocaleString()}</strong>
          {" "}
          <span style={{ padding:"1px 7px", borderRadius:5, fontSize:11, fontWeight:700,
            background: isWarehouse ? "rgba(251,146,60,0.15)" : "rgba(96,165,250,0.15)",
            color: isWarehouse ? "#fb923c" : "#60a5fa" }}>
            {isWarehouse ? "Warehouse rate" : "RORO / Port rate"}
          </span>
        </span>
      </label>
      <div style={{ display:"flex", gap:10 }}>
        <button onClick={confirm} disabled={saving}
          style={{ padding:"10px 20px", borderRadius:8, border:"none",
            background:"#059669", color:"white", cursor:"pointer", fontWeight:700 }}>
          {saving ? "Saving…" : "✓ Update This Order"}
        </button>
        <button onClick={() => onDone(false)}
          style={{ padding:"10px 16px", borderRadius:8, border:"1px solid var(--border)",
            background:"var(--bg-panel)", color:"var(--text-secondary)", cursor:"pointer" }}>
          Ignore
        </button>
      </div>
    </div>
  );
}

// ── DropZone ──────────────────────────────────────────────────────────────────
function DropZone({ label, file, setFile, existingUrl, existingName, onRemoveExisting, accept = "image/*,.pdf", hint }) {
  const [drag, setDrag] = useState(false);
  const ref = useRef(null);
  const hasNew = !!file;
  const hasOld = !hasNew && !!existingUrl;
  return (
    <div>
      {label && <div style={{ fontSize:12, color:"var(--text-muted)", marginBottom:5 }}>{label}</div>}
      <div
        onClick={() => ref.current?.click()}
        onDragOver={e => { e.preventDefault(); setDrag(true); }}
        onDragLeave={() => setDrag(false)}
        onDrop={e => { e.preventDefault(); setDrag(false); const f = e.dataTransfer.files[0]; if (f) setFile(f); }}
        style={{
          border: `2px dashed ${drag ? "var(--accent)" : (hasNew||hasOld) ? "#34d399" : "var(--border)"}`,
          borderRadius: 8, padding: "12px 14px", textAlign: "center",
          cursor: "pointer", transition: "all 0.15s", minHeight: 68,
          display: "flex", alignItems: "center", justifyContent: "center",
          flexDirection: "column", gap: 4,
          background: drag ? "rgba(96,165,250,0.06)" : (hasNew||hasOld) ? "rgba(52,211,153,0.04)" : "var(--bg-panel)",
        }}
      >
        <input ref={ref} type="file" accept={accept} style={{ display:"none" }}
          onChange={e => setFile(e.target.files[0] || null)} />
        {hasNew ? (
          <>
            <span style={{ fontSize:13, color:"#34d399" }}>📎 {file.name}</span>
            <span style={{ fontSize:11, color:"var(--text-muted)" }}>{(file.size/1024).toFixed(0)} KB</span>
            <button type="button" onClick={e => { e.stopPropagation(); setFile(null); }}
              style={{ fontSize:11, color:"#f87171", background:"none", border:"none", cursor:"pointer", padding:0, marginTop:2 }}>Remove</button>
          </>
        ) : hasOld ? (
          <>
            <a href={existingUrl} target="_blank" rel="noreferrer" onClick={e => e.stopPropagation()}
              style={{ fontSize:13, color:"var(--accent)", textDecoration:"none" }}>
              📎 {existingName || "View file"}
            </a>
            <div style={{ display:"flex", gap:12, marginTop:4 }}>
              <button type="button" onClick={e => { e.stopPropagation(); ref.current?.click(); }}
                style={{ fontSize:11, color:"var(--text-muted)", background:"none", border:"none", cursor:"pointer", padding:0 }}>Replace</button>
              {onRemoveExisting && (
                <button type="button" onClick={e => { e.stopPropagation(); onRemoveExisting(); }}
                  style={{ fontSize:11, color:"#f87171", background:"none", border:"none", cursor:"pointer", padding:0 }}>Remove</button>
              )}
            </div>
          </>
        ) : (
          <>
            <span style={{ fontSize:22 }}>📂</span>
            <span style={{ fontSize:12, color:"var(--text-muted)" }}>{hint || "Drop file or click to browse"}</span>
            <span style={{ fontSize:11, color:"var(--text-muted)", opacity:0.6 }}>PDF · JPG · PNG up to 20 MB</span>
          </>
        )}
      </div>
    </div>
  );
}

// ── Inline address search for edit modal ─────────────────────────────────────
function LocationSearch({ label, value, onChange, onSelect }) {
  const [results, setResults] = useState([]);
  const [open, setOpen] = useState(false);
  const ref = useRef(null);

  useEffect(() => {
    const handler = e => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  const search = async (q) => {
    onChange(q);
    if (q.length < 2) { setResults([]); setOpen(false); return; }
    try {
      const res = await fetch(`${API}/api/address-book?search=${encodeURIComponent(q)}`);
      const data = await res.json();
      setResults(Array.isArray(data) ? data.slice(0, 8) : []);
      setOpen(true);
    } catch { setResults([]); }
  };

  return (
    <div ref={ref} style={{ position:"relative" }}>
      <label style={{ fontSize: 12, color: "var(--text-secondary)" }}>
        {label}
        <input
          value={value}
          onChange={e => search(e.target.value)}
          onFocus={() => value.length >= 2 && open && results.length && setOpen(true)}
          placeholder="Type to search address book…"
          style={{ display:"block", width:"100%", marginTop:4, boxSizing:"border-box" }}
        />
      </label>
      {open && results.length > 0 && (
        <div style={{
          position:"absolute", zIndex:50, top:"100%", left:0, right:0,
          background:"var(--bg-elevated)", border:"1px solid var(--border)",
          borderRadius:10, boxShadow:"0 8px 24px rgba(0,0,0,0.3)",
          maxHeight:220, overflowY:"auto",
        }}>
          {results.map(item => (
            <div key={item._id}
              onMouseDown={() => { onSelect(item); setOpen(false); setResults([]); }}
              style={{ padding:"9px 12px", cursor:"pointer", borderBottom:"1px solid var(--border-muted)" }}
              onMouseEnter={e=>e.currentTarget.style.background="var(--bg-hover)"}
              onMouseLeave={e=>e.currentTarget.style.background="transparent"}
            >
              <div style={{ fontWeight:600, fontSize:13, color:"var(--text-primary)" }}>{item.companyName}</div>
              {(item.address||item.city) && (
                <div style={{ fontSize:11, color:"var(--text-muted)", marginTop:2 }}>
                  {[item.address, item.city, item.state].filter(Boolean).join(", ")}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export default function OrderDetails() {
  const { id } = useParams();
  const navigate = useNavigate();
  const location = useLocation();

  const [order, setOrder] = useState(null);
  const [containerLoad, setContainerLoad] = useState(null);
  const [customerRecord, setCustomerRecord] = useState(null); // address-book entry for order.customerName
  const [message, setMessage] = useState("");
  const [stickyVisible, setStickyVisible] = useState(false);
  const dashGridRef = useRef(null);

  const [driveFiles,        setDriveFiles]        = useState([]);
  const [uploadingLabels,   setUploadingLabels]   = useState({});   // { AES: 1, Dispatch: 0, ... }
  const [draggingLabel,     setDraggingLabel]     = useState(null);
  const [docPreview,        setDocPreview]        = useState(null); // { name, url }
  const [picIndex,          setPicIndex]          = useState(null); // open photo in the Vehicle Pics viewer
  const [previewZoom,       setPreviewZoom]       = useState(1);
  const [previewPan,        setPreviewPan]        = useState({ x: 0, y: 0 });
  const previewDragRef = useRef(null); // { startX, startY, panX, panY } while dragging
  const [editingFeeKey,     setEditingFeeKey]     = useState(null); // key of fee row being inline-edited
  const [editingInternalRow, setEditingInternalRow] = useState(null); // "towing" | "ocean" | null
  const [oceanEditForm,     setOceanEditForm]     = useState({ pol:"", pod:"", shippingLine:"", sell:"", cost:"", category:"1" });
  const [oceanLooking,      setOceanLooking]      = useState(false);
  const [oceanRates,        setOceanRates]        = useState([]);
  const [customerList,      setCustomerList]      = useState([]);
  const [customerSearch,    setCustomerSearch]    = useState("");
  const [drPortEntries,     setDrPortEntries]     = useState([]); // address book ports for DR dropdowns

  const [voyages, setVoyages] = useState([]);
  const [voyageSearch, setVoyageSearch] = useState("");
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const [showVoyageList, setShowVoyageList] = useState(false);

  const [showFullTimeline, setShowFullTimeline] = useState(false);
  const voyageContainerRef = useRef(null);

  const [showCosts, setShowCosts] = useState(false);
  const [showPnl, setShowPnl] = useState(false);
  const [feeForm, setFeeForm] = useState(null); // driver fee modal: { index, description, cost, sell }
  const [editingGhana, setEditingGhana] = useState(null); // charges key base whose Ghana Cost is being edited
  const [charges, setCharges] = useState(defaultCharges);

  const [emailNote, setEmailNote]           = useState("");
  const [emailNoteSaving, setEmailNoteSaving] = useState(false);
  const [emailNoteSaved,  setEmailNoteSaved]  = useState(false);

  const saveEmailNote = async () => {
    setEmailNoteSaving(true);
    await fetch(`${API}/api/orders/${id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ emailNote }),
    });
    setEmailNoteSaving(false);
    setEmailNoteSaved(true);
    setTimeout(() => setEmailNoteSaved(false), 2000);
  };

  const [showEdit, setShowEdit] = useState(false);
  const [editForm, setEditForm] = useState({});
  const [cardPopup, setCardPopup] = useState(null); // { card: 'customer'|'vin'|'orderType', form: {} }
  const [cardSaving, setCardSaving] = useState(false);
  const [cardCustSuggestions, setCardCustSuggestions] = useState([]);

  const [invStatusPopup, setInvStatusPopup] = useState(null); // { inv }
  const [showDrPreview, setShowDrPreview] = useState(false);
  const [drPayload, setDrPayload] = useState(null);
  const [drLoading, setDrLoading] = useState(false);
  const [drWeightOverride, setDrWeightOverride] = useState("");
  const [showDrEdit, setShowDrEdit] = useState(false);
  const [drEditForm, setDrEditForm] = useState({});
  // Once the user Applies changes in the DR Edit Fields modal, their Return /
  // Delivery values must win over the auto address-book terminal lookup in
  // generateDockReceipt (which otherwise exists to fix STALE stored delivery
  // fields — but was silently overwriting a fresh manual edit too).
  const [drDeliveryEdited, setDrDeliveryEdited] = useState(false);
  const [scheduleVessels, setScheduleVessels] = useState([]);
  const [scheduleLooking, setScheduleLooking] = useState(false);

  // Load vessel list once
  useEffect(() => {
    fetch(`${API}/api/schedule/vessels`)
      .then(r => r.json()).then(setScheduleVessels).catch(() => {});
  }, []);

  useEffect(() => {
    const onScroll = () => {
      if (!dashGridRef.current) return;
      const { bottom } = dashGridRef.current.getBoundingClientRect();
      setStickyVisible(bottom < 0);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  // Core: hit the schedule API with any combo of voyageName / vessel params
  // ── To Invoice list: queue of cars on the same bill, walked in order ──
  const fromToInvoice = new URLSearchParams(location.search).get("returnTo") === "to-invoice";
  const readQueue = () => { try { return JSON.parse(sessionStorage.getItem("toInvoiceQueue") || "null"); } catch { return null; } };
  // Drop this order from the queue and return the next one (or null)
  const toInvoiceNext = () => {
    const q = readQueue();
    if (!q?.ids) return null;
    const ids = q.ids.filter(x => String(x) !== String(id));
    try { sessionStorage.setItem("toInvoiceQueue", JSON.stringify({ ...q, ids })); } catch {}
    return ids[0] || null;
  };
  // Opened from the list with ?invoice=1 → open Generate Invoice once the order has loaded
  const autoInvoiceOpened = useRef(false);

  // Confirm-sailing popup shown after a Draft / Rated Draft upload
  const [sailConfirm, setSailConfirm] = useState(null);
  // Vessel schedule lookup → { vessel, voyage, sailDate, arrivalDate (YYYY-MM-DD), cutoffDate } or null
  const lookupSailing = async ({ vessel, voyage, pol, pod } = {}) => {
    const P = pol || order?.pol, D = pod || order?.pod;
    if (!vessel || !P || !D) return null;
    try {
      const qs = new URLSearchParams({ vessel, pol: P, pod: D, ...(voyage ? { voyageName: voyage } : {}) });
      const s = await fetch(`${API}/api/schedule/lookup?${qs}`).then(r => r.json());
      if (!s?.found) return null;
      return { vessel: s.vessel || vessel, voyage: s.voyage || voyage || "", sailDate: toISODate(s.sailDate),
               arrivalDate: toISODate(s.arrivalDate), cutoffDate: s.cutoffDate || "" };
    } catch { return null; }
  };

  const applyScheduleResult = async (params, { silent = false } = {}) => {
    const qs = new URLSearchParams(params).toString();
    const res  = await fetch(`${API}/api/schedule/lookup?${qs}`);
    const data = await res.json();
    if (data.found) {
      await fetch(`${API}/api/orders/${id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          vessel:      data.vessel,
          voyage:      data.voyage,
          cutoffDate:  data.cutoffDate,
          sailDate:    data.sailDate,
          arrivalDate: data.arrivalDate,
        }),
      });
      fetchOrder();
      setMessage(`✅ Schedule: ${data.vessel} V:${data.voyage} — Sail ${data.sailDate}`);
    } else if (!silent) {
      setMessage("⚠️ No schedule match found.");
    }
    return data.found;
  };

  // Auto-fill schedule dates on load when we have vessel + POL + POD but the
  // dates are still blank (e.g. AES was added before the schedule was up).
  const autoSchedRef = useRef("");
  useEffect(() => {
    if (!order?._id) return;
    if (autoSchedRef.current === order._id) return;
    if (!order.vessel || !order.pol || !order.pod) return;
    if (order.cutoffDate || order.sailDate || order.arrivalDate) return;
    autoSchedRef.current = order._id;
    applyScheduleResult({ vessel: order.vessel, pol: order.pol, pod: order.pod }, { silent: true }).catch(() => {});
  }, [order?._id, order?.vessel, order?.pol, order?.pod, order?.sailDate]); // eslint-disable-line

  // Called from the manual Lookup button — uses AES vessel
  const lookupAndApplySchedule = async (vessel, pol, pod, voyageName) => {
    if (!pol || !pod) return;
    setScheduleLooking(true);
    try {
      await applyScheduleResult({ vessel: vessel || "", pol, pod, ...(voyageName ? { voyageName } : {}) });
    } catch (e) {
      setMessage("Schedule lookup failed: " + e.message);
    }
    setScheduleLooking(false);
  };
  const [showNoteEdit, setShowNoteEdit] = useState(false);
  const [noteText, setNoteText] = useState("");
  const [holdNote, setHoldNote] = useState("");

  // Problem/Hold overlay (independent of order.status)
  const [addingHold,    setAddingHold]    = useState(false);
  const [newHoldNote,   setNewHoldNote]   = useState("");
  const [holdSaving,    setHoldSaving]    = useState(false);
  const [resolvingHold, setResolvingHold] = useState(null); // hold _id being resolved

  const addHold = async () => {
    if (!newHoldNote.trim()) return;
    setHoldSaving(true);
    try {
      const res = await fetch(`${API}/api/orders/${id}/holds`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ note: newHoldNote.trim() }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to add hold");
      setOrder(data);
      setNewHoldNote("");
      setAddingHold(false);
    } catch (e) {
      setMessage("❌ " + e.message);
    }
    setHoldSaving(false);
  };

  const resolveHold = async (holdId, resolutionNote) => {
    setResolvingHold(holdId);
    try {
      const res = await fetch(`${API}/api/orders/${id}/holds/${holdId}/resolve`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ resolutionNote: resolutionNote || "" }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to resolve hold");
      setOrder(data);
    } catch (e) {
      setMessage("❌ " + e.message);
    }
    setResolvingHold(null);
  };

  // Undo a resolve clicked by accident, or delete an entry outright
  const changeHold = async (holdId, action) => {
    if (action === "delete" && !window.confirm("Delete this Problem/Hold entry?")) return;
    setResolvingHold(holdId);
    try {
      const res = await fetch(`${API}/api/orders/${id}/holds/${holdId}${action === "reopen" ? "/reopen" : ""}`,
        { method: action === "reopen" ? "PATCH" : "DELETE" });
      const data = await res.json().catch(() => ({ error: `Server error ${res.status} — try again in a minute` }));
      if (!res.ok) throw new Error(data.error || `Failed to ${action} hold`);
      setOrder(data);
    } catch (e) {
      setMessage("❌ " + e.message);
    }
    setResolvingHold(null);
  };

  const [towingVerify, setTowingVerify] = useState(null);
  const [dispatchWarnings, setDispatchWarnings] = useState(null);
  // { dispatchCost, currentCost, pickupCity, pol }

  const [showInvoice,   setShowInvoice]   = useState(false);
  const [invoiceItems,  setInvoiceItems]  = useState([
    { description: "Towing Charge", amount: "0.00" },
    { description: "Ocean Freight", amount: "0.00" },
  ]);
  const [invoiceDueDate, setInvoiceDueDate] = useState("");
  const [invoiceDueSource, setInvoiceDueSource] = useState(""); // "arrival" | "schedule" | "manual" | ""
  const [invoiceNotes,   setInvoiceNotes]   = useState("");
  const [invoiceSaving,  setInvoiceSaving]  = useState(false);
  const [orderInvoices,  setOrderInvoices]  = useState([]);  // invoices created for this order
  // When an invoice was paid: its latest payment date, else when it was marked paid
  const invPaidDate = (inv) => {
    const dates = (inv.payments || []).map(p => p.date && new Date(p.date)).filter(d => d && !isNaN(d));
    if (dates.length) return new Date(Math.max(...dates));
    return inv.paidAt ? new Date(inv.paidAt) : null;
  };

  // ── Bills ────────────────────────────────────────────────────────────────────
  const [bills, setBills]                     = useState([]);

  const [billsLoading, setBillsLoading]       = useState(false);
  const [showAddBill, setShowAddBill]         = useState(false);
  const [editingBill, setEditingBill]         = useState(null); // null = new, else bill object
  const [billMode, setBillMode]               = useState("manual");
  const [billForm, setBillForm]               = useState({});
  const [billExtraLines, setBillExtraLines]   = useState([]); // [{ description, amount }]
  const [billSaving, setBillSaving]           = useState(false);
  const [billError, setBillError]             = useState("");
  const [billDocPaste, setBillDocPaste]       = useState("");
  const [billParsing, setBillParsing]         = useState(false);
  const [billParseResult, setBillParseResult] = useState(null);
  const [billVendors, setBillVendors]         = useState([]);
  const [billReceiptFile, setBillReceiptFile] = useState(null);
  const [billDocFile,    setBillDocFile]      = useState(null);
  const [invoiceSendModal, setInvoiceSendModal] = useState(null); // { pdfBase64, pdfName, invoiceNumber }
  const [invSendTo,        setInvSendTo]        = useState("");
  const [invSubject,       setInvSubject]       = useState("");
  const [invBody,          setInvBody]          = useState("");
  const [invSending,       setInvSending]       = useState(false);
  const [invExtraDriveIds, setInvExtraDriveIds] = useState([]); // driveFileId strings from order files
  const [invExtraFiles,    setInvExtraFiles]    = useState([]); // local File objects

  const [draftSendModal,  setDraftSendModal]  = useState(null); // { driveFileId, filename }
  const [draftSendTo,     setDraftSendTo]     = useState("");
  const [draftSendSubject,setDraftSendSubject]= useState("");
  const [draftSendBody,   setDraftSendBody]   = useState("");
  const [draftSending,    setDraftSending]    = useState(false);

  const [drSendModal,  setDrSendModal]  = useState(null); // { pdfBase64, pdfName }
  const [drSendTo,     setDrSendTo]     = useState("");
  const [drSendTrucker,setDrSendTrucker]= useState("");
  const [drTruckerFrom, setDrTruckerFrom] = useState(null); // { vendor, email } the trucker email was filled from
  // Fill the trucker email from the trucker's vendor record (dispatch carrier, else the towing bill's vendor)
  const prefillDrTrucker = async () => {
    setDrTruckerFrom(null);
    const trucker = order.dispatchCarrier || bills.find(b => /towing|transport/i.test(b.category || ""))?.vendor || "";
    if (!trucker) return;
    try {
      const d = await (await fetch(`${API}/api/expenses/vendor-emails?names=${encodeURIComponent(trucker)}`)).json();
      const email = d?.[trucker] || "";
      if (!email) return;
      setDrSendTrucker(cur => cur || email);
      setDrTruckerFrom({ vendor: trucker, email });
    } catch {}
  };
  const [drSendSubject,setDrSendSubject]= useState("");
  const [drSendBody,   setDrSendBody]   = useState("");
  const [drSending,    setDrSending]    = useState(false);
  const [lastDrBase64, setLastDrBase64] = useState(null); // cached after last generation

  const [googleContacts, setGoogleContacts] = useState([]);
  const [storageConfirm, setStorageConfirm] = useState(null); // { parsed, file }
  const [storageSellPrice, setStorageSellPrice] = useState("");
  const [storageCopartFunds, setStorageCopartFunds] = useState("");
  const [payConfirm, setPayConfirm] = useState(null); // { billId, amount } — partial-pay modal
  const [payConfirmAmt, setPayConfirmAmt] = useState("");

  // Office text modal
  const [textOfficeModal, setTextOfficeModal] = useState(false);
  const [textOfficeMsg,   setTextOfficeMsg]   = useState("");
  const [textOfficeSending, setTextOfficeSending] = useState(false);

  // Sallaum nonrunner/forklift notify popup
  const [sallaumNotify,        setSallaumNotify]        = useState(false);
  const [sallaumNotifySubject, setSallaumNotifySubject] = useState("");
  const [sallaumNotifyBody,    setSallaumNotifyBody]    = useState("");
  const [sallaumSending,       setSallaumSending]       = useState(false);
  const [sallaumPendingNoTitle, setSallaumPendingNoTitle] = useState(null); // queued no-title modal
  const [tartanNoTitle,        setTartanNoTitle]        = useState(false);
  const [tartanSubject,        setTartanSubject]        = useState("");
  const [tartanBody,           setTartanBody]           = useState("");
  const [tartanSending,        setTartanSending]        = useState(false);
  // ACL (Grimaldi) no-title email — attaches ACL's port-specific no-title form
  const [aclNoTitle,           setAclNoTitle]           = useState(false);
  const [aclSubject,           setAclSubject]           = useState("");
  const [aclBody,              setAclBody]              = useState("");
  const [aclExpected,          setAclExpected]          = useState(""); // YYYY-MM-DD title expected at the port agent
  const [aclSending,           setAclSending]           = useState(false);

  // Warehouse delivery-appointment email (Container orders)
  const [warehouses,          setWarehouses]           = useState([]);
  const [whEmail,             setWhEmail]              = useState(null); // { to, cc, subject, carrier, date }
  const [whSending,           setWhSending]            = useState(false);

  useEffect(() => {
    fetchOrder();
    fetchVoyages();
    fetchBillVendors();
    fetchOrderInvoices();
    // Load port/terminal entries from address book on mount so DR generation always has them
    fetch(`${API}/api/address-book?type=port`)
      .then(r => r.json()).then(d => setDrPortEntries(Array.isArray(d) ? d : []))
      .catch(() => {});
    fetch(`${API}/api/container-loads/config`)
      .then(r => r.json()).then(d => setWarehouses(d?.warehouses || []))
      .catch(() => {});
    // Load Google contacts for email autocomplete (fetched client-side to avoid server network restrictions)
    fetch(`${API}/api/google-access-token`)
      .then(r => r.json())
      .then(async ({ accessToken }) => {
        if (!accessToken) return;
        const headers = { Authorization: `Bearer ${accessToken}` };
        const toContacts = (list) => (list || [])
          .filter(p => p.emailAddresses?.length)
          .map(p => ({ name: p.names?.[0]?.displayName || "", emails: p.emailAddresses.map(e => e.value) }))
          .filter(c => c.emails.length);

        // Fetch all pages of saved contacts
        const fetchAllPages = async (baseUrl, listKey) => {
          let all = [], pageToken = null;
          do {
            const url = baseUrl + (pageToken ? `&pageToken=${pageToken}` : "");
            const data = await fetch(url, { headers }).then(r => r.json());
            all = all.concat(toContacts(data[listKey]));
            pageToken = data.nextPageToken || null;
          } while (pageToken);
          return all;
        };

        const [saved, other] = await Promise.all([
          fetchAllPages("https://people.googleapis.com/v1/people/me/connections?personFields=names,emailAddresses&pageSize=1000", "connections"),
          fetchAllPages("https://people.googleapis.com/v1/otherContacts?readMask=names,emailAddresses&pageSize=1000", "otherContacts"),
        ]);
        const all = [...saved, ...other];
        console.log("[Contacts] saved:", saved.length, "other:", other.length, "total:", all.length);
        setGoogleContacts(all);
      })
      .catch(err => console.error("[Contacts error]", err));
    return () => { document.title = "DOR LDOR GLOBAL OPS"; };
  }, []);

  const fetchOrderInvoices = async () => {
    try {
      const res  = await fetch(`${API}/api/invoices/by-order/${id}`);
      const data = await res.json();
      setOrderInvoices(Array.isArray(data) ? data : []);
    } catch {}
  };

  useEffect(() => {
    const handler = (e) => {
      if (voyageContainerRef.current && !voyageContainerRef.current.contains(e.target)) {
        setShowVoyageList(false);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  const fetchOrder = async () => {
    const res = await fetch(`${API}/api/orders/${id}`);
    const data = await res.json();

    setOrder(data);
    document.title = `${data.refNumber || "Order"} | DOR LDOR GLOBAL OPS`;
    fetchBills(data.refNumber);
    // Check if this order is in a container load
    fetch(`${API}/api/container-loads/by-order/${data._id}`)
      .then(r => r.json()).then(cl => setContainerLoad(cl || null)).catch(() => {});
    // Customer's address/phone/email from the address book, for the Customer card
    if (data.customerName) {
      fetch(`${API}/api/customers/by-name?name=${encodeURIComponent(data.customerName)}`)
        .then(r => r.json()).then(c => setCustomerRecord(c && !c.error ? c : null)).catch(() => {});
    } else setCustomerRecord(null);
    setNoteText(data.notes || "");
    setHoldNote(data.holdNote || "");
    setEmailNote(data.emailNote || "");
    const currentCharges = { ...defaultCharges, ...(data.charges || {}) };
    // Auto-apply Emergency BAF ($100 sell / $100 cost) if not yet set
    if (!parseFloat(currentCharges.emergencyBafFee))    currentCharges.emergencyBafFee     = "100";
    if (!parseFloat(currentCharges.emergencyBafFeeCost)) currentCharges.emergencyBafFeeCost = "100";
    setCharges(currentCharges);

    fetchDriveFiles();

    // ── Auto-populate towing / ocean freight from pricing table ──────────
    // Fills in sell prices AND costs wherever they are still $0.
    // Saves silently so the values persist on refresh.
    if (data.requestType === "Inland Only") return; // no ocean freight for inland orders

    // "" means user explicitly cleared — don't refill. null/undefined/"0" means never set.
    // Self Tow: towing stays $100 sell / $0 cost (set by the server) — never the towing list price
    const selfTow         = (data.dispatchMethod || "") === "Self Dispatch";
    const needsTowing     = !selfTow && currentCharges.towingCharge !== "" && (!currentCharges.towingCharge || Number(currentCharges.towingCharge) === 0);
    const needsOcean      = currentCharges.oceanFreight !== "" && (!currentCharges.oceanFreight || Number(currentCharges.oceanFreight) === 0);
    const needsTowingCost = !selfTow && currentCharges.towingCost   !== "" && (!currentCharges.towingCost   || Number(currentCharges.towingCost)   === 0);
    const needsOceanCost  = currentCharges.oceanCost    !== "" && (!currentCharges.oceanCost    || Number(currentCharges.oceanCost)    === 0);
    if (!needsTowing && !needsOcean && !needsTowingCost && !needsOceanCost) return;

    // Derive pickup city: use stored pickupCity, or extract first word from pickupLocation.
    // pickupLocation formats: "COPART SPARTANBURG SC" or "COPART - SPARTANBURG, SC"
    // Strip "COPART" + any trailing spaces/dashes, then take first word.
    const pickupCity   = (
      data.pickupCity ||
      (data.pickupLocation || "").replace(/^COPART[\s\-–,]+/i, "").split(/[\s,]+/)[0] ||
      ""
    ).toUpperCase();
    const pol          = (data.pol || "").toUpperCase();
    const pod          = (data.pod || "").toUpperCase();
    const shippingLine = (data.shippingLine || "").toUpperCase();
    // Loose carrier match: "SALLAUM LINES" matches a pricing record stored as "SALLAUM"
    const carrierMatch = (r) => {
      const rl = (r.shippingLine || "").toUpperCase();
      return rl && shippingLine && (shippingLine.includes(rl) || rl.includes(shippingLine));
    };

    try {
      let [towingRates, oceanRates] = await Promise.all([
        ((needsTowing || needsTowingCost) && pickupCity && pol)
          ? fetch(`${API}/api/pricing?type=towing`).then(r => r.json())
          : Promise.resolve([]),
        ((needsOcean || needsOceanCost) && pol && pod)
          ? fetch(`${API}/api/pricing?type=ocean`).then(r => r.json())
          : Promise.resolve([]),
      ]);

      const updates = {};

      if ((needsTowing || needsTowingCost) && towingRates.length) {
        // City + state (+ Copart/IAAI, + this order's port) — city names repeat
        // across states, so a city-only match can price the wrong yard.
        const match = findTowRate(towingRates, {
          city: pickupCity, state: data.pickupState,
          pickupName: data.pickupName || data.pickupLocation, pol,
        });
        if (match) {
          const deliv = (data.deliveryLocation || "").toUpperCase();
          const isWarehouse = /WAREHOUSE/i.test(deliv) ||
            (match.warehouse && deliv.includes((match.warehouse || "").toUpperCase()));
          if (isWarehouse) {
            if (needsTowing     && match.warehousePrice) updates.towingCharge = String(match.warehousePrice);
            if (needsTowingCost && match.warehouseCost)  updates.towingCost   = String(match.warehouseCost);
          } else {
            if (needsTowing     && match.portPrice) updates.towingCharge = String(match.portPrice);
            if (needsTowingCost && match.cost)      updates.towingCost   = String(match.cost);
          }
        }
      }

      // Only rates of this order's own kind — a RoRo car once got the Savannah→Lagos
      // CONTAINER per-car rate ($1,650) instead of Sallaum RoRo ($1,360)
      const isContainer = /container/i.test(data.requestType || "");
      const oceanRatesAll = oceanRates;
      oceanRates = oceanRatesAll.filter(r => isContainer
        ? String(r.requestType || "").toUpperCase() === "CONTAINER"
        : String(r.requestType || "").toUpperCase() !== "CONTAINER");
      if ((needsOcean || needsOceanCost) && oceanRates.length) {
        // Always prefer Category 1 pricing for customer sell price
        const match =
          // 1. Exact pol+pod+carrier+cat1
          oceanRates.find(r =>
            (r.pol || "").toUpperCase() === pol &&
            (r.pod || "").toUpperCase() === pod &&
            carrierMatch(r) && r.category === "1"
          ) ||
          // 2. Exact pol+pod+carrier (any category)
          oceanRates.find(r =>
            (r.pol || "").toUpperCase() === pol &&
            (r.pod || "").toUpperCase() === pod &&
            carrierMatch(r)
          ) ||
          // 3. POL differs per carrier (SALLAUM=DAVISVILLE, ACL=PROVIDENCE):
          //    match pod+carrier before falling back to no-carrier pol+pod
          oceanRates.find(r =>
            (r.pod || "").toUpperCase() === pod &&
            carrierMatch(r) && r.category === "1"
          ) ||
          oceanRates.find(r =>
            (r.pod || "").toUpperCase() === pod &&
            carrierMatch(r)
          ) ||
          // 4. Last resort: pol+pod with no carrier filter
          oceanRates.find(r =>
            (r.pol || "").toUpperCase() === pol &&
            (r.pod || "").toUpperCase() === pod &&
            r.category === "1"
          ) ||
          oceanRates.find(r =>
            (r.pol || "").toUpperCase() === pol &&
            (r.pod || "").toUpperCase() === pod
          );
        if (match) {
          if (needsOcean     && match.portPrice) updates.oceanFreight = String(match.portPrice);
          if (needsOceanCost && match.cost)      updates.oceanCost    = String(match.cost);
        }
      }

      if (!Object.keys(updates).length) return;

      const newCharges = { ...currentCharges, ...updates };
      setCharges(newCharges);
      // Persist silently so the values survive page refreshes
      fetch(`${API}/api/orders/${id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ charges: newCharges }),
      });
    } catch (_) {
      // Pricing lookup failure is non-critical — silently ignore
    }
    return data; // allow callers to use the freshly-fetched order
  };

  const fetchDriveFiles = async () => {
    try {
      const res  = await fetch(`${API}/api/orders/${id}/drive-files`);
      const data = await res.json();
      setDriveFiles(Array.isArray(data) ? data : []);
    } catch {
      setDriveFiles([]);
    }
  };

  const fetchVoyages = async () => {
    const res = await fetch(`${API}/api/orders/voyages/all`);
    const data = await res.json();
    setVoyages(data);
  };

  const fetchBillVendors = async () => {
    try {
      const res  = await fetch(`${API}/api/vendors`);
      const data = await res.json();
      setBillVendors(Array.isArray(data) ? data : []);
    } catch {}
  };

  const fetchBills = async (refNumber) => {
    const ref = refNumber || order?.refNumber;
    if (!ref) return;
    setBillsLoading(true);
    try {
      const res  = await fetch(`${API}/api/expenses?orderRef=${encodeURIComponent(ref)}`);
      const data = await res.json();
      setBills(Array.isArray(data) ? data : []);
    } catch {}
    setBillsLoading(false);
  };

  const BILL_CATEGORIES = [
    "Towing / Transport", "Ocean Freight", "Storage", "Port / Terminal Fees",
    "Loaders & Warehouses", "Software", "Mailing Fees", "Legal Fees", "Office & Admin", "General Overhead", "Ghana Office", "No Title Fee",
  ];

  const BILL_CAT_COLORS = {
    "Towing / Transport":   "#60a5fa",
    "Ocean Freight":        "#34d399",
    "Storage":              "#fb923c",
    "Port / Terminal Fees": "#a78bfa",
    "Loaders & Warehouses": "#f97316",
    "Software":             "#22d3ee",
    "Mailing Fees":         "#e879f9",
    "Legal Fees":           "#f43f5e",
    "Office & Admin":       "#fbbf24",
    "General Overhead":     "var(--text-secondary)",
    "Ghana Office":         "#22c55e",
    "No Title Fee":         "#e11d48",
  };

  const openAddBill = (mode = "manual") => {
    const desc = [order.year, order.make, order.model].filter(Boolean).join(" ")
      + (order.vin ? " — VIN: " + order.vin : "");
    setEditingBill(null);
    setBillForm({
      category:      "Towing / Transport",
      description:   desc,
      vendor:        "",
      amount:        "",
      date:          new Date().toISOString().slice(0, 10),
      orderRef:      order.refNumber || "",
      orderId:       id,
      invoiceNumber: "",
      status:        "unpaid",
      paidDate:      "",
      notes:         "",
    });
    setBillMode(mode);
    setBillDocPaste("");
    setBillParseResult(null);
    setBillReceiptFile(null);
    setBillDocFile(null);
    setBillExtraLines([]);
    setShowAddBill(true);
  };

  const openEditBill = (bill) => {
    setEditingBill(bill);
    setBillForm({
      category:      bill.category      || "Towing / Transport",
      description:   bill.description   || "",
      vendor:        bill.vendor        || "",
      amount:        bill.amount != null ? String(bill.amount - (bill.lineItems||[]).reduce((s,l)=>s+Number(l.amount||0),0)) : "",
      date:          bill.date ? bill.date.slice(0, 10) : new Date().toISOString().slice(0, 10),
      orderRef:      bill.orderRef      || order.refNumber || "",
      orderId:       id,
      invoiceNumber: bill.invoiceNumber || "",
      status:        bill.status        || "unpaid",
      paidDate:      bill.paidDate ? bill.paidDate.slice(0, 10) : "",
      notes:         bill.notes         || "",
    });
    setBillExtraLines(bill.lineItems?.length ? bill.lineItems.map(l => ({ description: l.description, amount: String(l.amount) })) : []);
    setBillMode("manual");
    setBillDocPaste("");
    setBillParseResult(null);
    setBillReceiptFile(null);
    setBillDocFile(null);
    setShowAddBill(true);
  };

  const saveBill = async (force = false) => {
    if (!billForm.category || !billForm.description || !billForm.amount) {
      setBillError("Category, description, and amount are required.");
      return;
    }
    setBillError("");
    setBillSaving(true);
    try {
      const fd = new FormData();
      Object.entries(billForm).forEach(([k, v]) => v != null && fd.append(k, v));
      const validExtras = billExtraLines.filter(l => l.description.trim() && Number(l.amount) > 0);
      if (validExtras.length) fd.append("lineItems", JSON.stringify(validExtras));
      if (billReceiptFile) fd.append("receipt", billReceiptFile);
      if (billDocFile)     fd.append("bill",    billDocFile);

      const url    = editingBill ? `${API}/api/expenses/${editingBill._id}` : `${API}/api/expenses${force ? "?force=true" : ""}`;
      const method = editingBill ? "PUT" : "POST";
      const res    = await fetch(url, { method, body: fd });
      const data   = await res.json();
      if (!res.ok) {
        if (res.status === 409) {
          setBillError(`⚠️ Possible duplicate: ${data.existing?.description || "similar bill"} ($${data.existing?.amount}) already exists. Click "Save Anyway" to create it.`);
        } else {
          setBillError(data.error || "Failed to save bill");
        }
        setBillSaving(false);
        return;
      }

      setShowAddBill(false);
      setBillExtraLines([]);
      setBillError("");
      fetchBills();
      setMessage(editingBill ? "Bill updated ✓" : `Bill added ✓${validExtras.length ? ` + ${validExtras.length} extra charge${validExtras.length > 1 ? "s" : ""}` : ""}`);
    } catch (err) { setBillError("Save failed: " + (err.message || "network error")); }
    setBillSaving(false);
  };

  const removeBillFile = async (type) => {
    if (!editingBill) return;
    if (!window.confirm(`Remove the ${type === "bill" ? "bill document" : "receipt"}?`)) return;
    await fetch(`${API}/api/expenses/${editingBill._id}/${type}`, { method: "DELETE" });
    setEditingBill(b => ({ ...b, [`${type}FileName`]: "" }));
  };

  const markBillPaid = (billId, billAmount) => {
    setPayConfirm({ billId, amount: billAmount });
    setPayConfirmAmt(billAmount != null ? String(billAmount) : "");
  };

  const submitMarkPaid = async () => {
    const { billId, amount, addTo } = payConfirm;
    const entered = parseFloat(payConfirmAmt);
    const paidAmount = isNaN(entered) ? undefined : (addTo != null ? Math.min(addTo + entered, amount) : entered);
    const res = await fetch(`${API}/api/expenses/${billId}/pay`, {
      method:  "PATCH",
      headers: { "Content-Type": "application/json" },
      body:    JSON.stringify({
        paidDate: new Date().toISOString().slice(0, 10),
        paidAmount,
      }),
    });
    if (res.ok) { setPayConfirm(null); fetchBills(); }
  };

  const deleteBill = async (billId) => {
    if (!window.confirm("Remove this bill from the order?")) return;
    const res = await fetch(`${API}/api/expenses/${billId}`, { method: "DELETE" });
    if (res.ok) fetchBills();
  };

  const updateStatus = async (newStatus) => {
    setMessage("Updating status...");

    const res = await fetch(`${API}/api/orders/${id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: newStatus }),
    });

    const data = await res.json();

    if (!res.ok) {
      setMessage(data.error || "Failed to update status");
      return;
    }

    setOrder(data);
    setMessage("Status updated");
  };

  const updateCharge = (key, value) => {
    setCharges((prev) => ({
      ...prev,
      [key]: value,
    }));
  };

  const saveCharges = async () => {
    setMessage("Saving charges...");

    const res = await fetch(`${API}/api/orders/${id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ charges }),
    });

    const data = await res.json();

    if (!res.ok) {
      setMessage(data.error || "Failed to save charges");
      return;
    }

    setOrder(data);
    setShowCosts(false);
    setMessage("Additional costs saved");
  };

  const saveDriverFees = async (driverFees) => {
    const res = await fetch(`${API}/api/orders/${id}`, {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ charges: { ...charges, driverFees } }),
    });
    if (!res.ok) { setMessage("❌ Failed to save the fee"); return false; }
    await fetchOrder();
    return true;
  };

  const submitDriverFee = async (e) => {
    e.preventDefault();
    const { index, description, cost, sell } = feeForm;
    if (!description.trim() || !(Number(cost) > 0 || Number(sell) > 0)) {
      alert("Enter a description and a cost or sell price.");
      return;
    }
    const fee = { description: description.trim(), amount: Number(sell) || 0, cost: Number(cost) || 0 };
    const list = [...(charges.driverFees || [])];
    if (index === null) list.push(fee); else list[index] = fee;
    if (await saveDriverFees(list)) setFeeForm(null);
  };

  const openInvoiceModal = () => {
    const items = [];

    if (charges.towingCharge && Number(charges.towingCharge) > 0) {
      const isSelfDispatch = (order.dispatchMethod || "") === "Self Dispatch";
      const towRoute = isSelfDispatch
        ? "Self Dispatch"
        : order.pickupLocation && order.deliveryLocation
          ? `${order.pickupLocation} → ${order.deliveryLocation}`
          : order.pickupLocation || order.deliveryLocation || "";
      const towDesc = ["Towing", towRoute].filter(Boolean).join(" — ");
      items.push({ description: towDesc, amount: charges.towingCharge });
    }
    (charges.extraTows || []).forEach(t => {
      if (t.amount && Number(t.amount) > 0) {
        items.push({ description: t.description ? `Towing — ${t.description}` : "Towing", amount: String(t.amount) });
      }
    });

    if (charges.oceanFreight && Number(charges.oceanFreight) > 0) {
      const ocnCat  = charges.oceanCategory ? `Cat. ${charges.oceanCategory}` : "Cat. 1";
      const ocnDesc = [
        "Ocean Freight",
        order.pol && order.pod ? `${order.pol} → ${order.pod}` : "",
        ocnCat,
      ].filter(Boolean).join(" — ");
      items.push({ description: ocnDesc, amount: charges.oceanFreight });
    }

    feeRows.forEach(([key, label]) => {
      if (charges[key] && Number(charges[key]) > 0) {
        const desc = charges[key + "Desc"]
          ? `${label} — ${charges[key + "Desc"]}`
          : label;
        items.push({ description: desc, amount: charges[key] });
      }
    });

    items.push(...driverFeeInvoiceItems(charges));

    if (charges.discount && Number(charges.discount) !== 0) {
      items.push({ description: charges.discountDesc || "Discount", amount: charges.discount });
    }

    // Merge any pending invoice items saved from storage scans
    (order.pendingInvoiceItems || []).forEach(p => {
      items.push({ description: p.description, amount: String(p.amount) });
    });

    setInvoiceItems(
      items.length ? items : [{ description: "", amount: "0.00" }]
    );

    // Due date the invoice will be saved with: the order's arrival date, else the
    // vessel schedule's arrival (same fallback the invoice email uses)
    // Orders in a container load take the load's arrival date
    const ownArr  = toISODate(order?.arrivalDate);
    const loadArr = toISODate(containerLoad?.arrivalDate);
    const arr = ownArr || loadArr;
    setInvoiceDueDate(arr);
    setInvoiceDueSource(ownArr ? "arrival" : loadArr ? "load" : "");
    const vsl = order?.vessel || containerLoad?.vessel;
    if (!arr && vsl) {
      const qs = new URLSearchParams({ vessel: vsl, ...(order.voyage ? { voyageName: order.voyage } : {}),
        ...((order.pol || containerLoad?.pol) ? { pol: order.pol || containerLoad.pol } : {}),
        ...((order.pod || containerLoad?.pod) ? { pod: order.pod || containerLoad.pod } : {}) });
      fetch(`${API}/api/schedule/lookup?${qs}`).then(r => r.json()).then(s => {
        if (s.found && s.arrivalDate) {
          const d = toISODate(s.arrivalDate);
          if (d) setInvoiceDueDate(cur => cur || d);
          setInvoiceDueSource(cur => cur || "schedule");
        }
      }).catch(() => {});
    }
    setInvoiceNotes("");
    setShowInvoice(true);
  };

  // Arrived from the To Invoice list with ?invoice=1 → scroll to the Internal (sell / cost)
  // section and flash it, so every charge can be checked before clicking Generate Invoice
  useEffect(() => {
    if (autoInvoiceOpened.current || !order?._id) return;
    if (new URLSearchParams(location.search).get("invoice") !== "1") return;
    autoInvoiceOpened.current = true;
    setTimeout(() => {
      const el = document.getElementById("internal-charges");
      if (!el) return;
      el.scrollIntoView({ behavior: "smooth", block: "start" });
      el.style.transition = "box-shadow 0.4s";
      el.style.boxShadow = "0 0 0 3px rgba(37,99,235,0.55)";
      setTimeout(() => { el.style.boxShadow = ""; }, 2200);
    }, 350);
  }, [order?._id, charges]);

  const updateInvoiceItem = (index, key, value) => {
    setInvoiceItems((prev) =>
      prev.map((item, i) =>
        i === index ? { ...item, [key]: value } : item
      )
    );
  };

  const addInvoiceItem = () => {
    setInvoiceItems((prev) => [
      ...prev,
      { description: "", amount: "0.00" },
    ]);
  };

  const removeInvoiceItem = (index) => {
    setInvoiceItems((prev) => prev.filter((_, i) => i !== index));
  };

  const moveToVoyage = async (voyage) => {
    setMessage("Moving shipment folder to voyage...");

    const res = await fetch(`${API}/api/orders/${id}/move-to-voyage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        voyageFolderId: voyage.id,
        voyageFolderName: voyage.name,
        shippingLine: voyage.shippingLine,
      }),
    });

    const data = await res.json();

    if (!res.ok) {
      setMessage(data.error || "Move failed");
      return;
    }

    setOrder(data);
    setVoyageSearch(voyage.name);
    setShowVoyageList(false);
    setMessage(`Moved to ${voyage.shippingLine} / ${voyage.name} — looking up schedule…`);

    // Parse vessel + voyage code directly from folder name: "26LA01 LIBERTY PASSION" → voyage=26LA01, vessel=LIBERTY PASSION
    const folderUpper = voyage.name.toUpperCase().trim();
    const codeMatch   = folderUpper.match(/^(\d+[A-Z]+\d+[A-Z]*)\s+(.*)/);
    const voyageCode  = codeMatch ? codeMatch[1] : "";
    const vesselName  = codeMatch ? codeMatch[2].trim() : folderUpper;

    // Always save vessel + voyage from folder name immediately — schedule fills in dates
    await fetch(`${API}/api/orders/${id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ vessel: vesselName, voyage: voyageCode }),
    });
    fetchOrder();

    // Then try schedule lookup for dates (cutoff, sail, arrival)
    setScheduleLooking(true);
    try {
      const found = await applyScheduleResult({ voyageName: voyage.name, pol: data.pol, pod: data.pod });
      if (!found) setMessage(`✅ Moved — vessel & voyage set. Load the schedule to get dates.`);
    } catch (e) {
      setMessage("Schedule lookup failed: " + e.message);
    }
    setScheduleLooking(false);
  };

  const guessShippingLine = (name) => {
    const upper = name.toUpperCase();

    if (
      upper.includes("SALLAUM") ||
      upper.includes("SALL") ||
      upper.startsWith("S")
    ) {
      return "SALLAUM";
    }

    return "ACL";
  };

  const createVoyageAndMove = async () => {
    const name = voyageSearch.trim();

    if (!name) {
      alert("Type a voyage folder name first");
      return;
    }

    const shippingLine = guessShippingLine(name);

    setMessage(`Creating ${shippingLine} voyage folder...`);

    const res = await fetch(`${API}/api/orders/voyages/create`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        shippingLine,
        voyageName: name,
      }),
    });

    const data = await res.json();

    if (!res.ok) {
      setMessage(data.error || "Could not create voyage");
      return;
    }

    await fetchVoyages();
    await moveToVoyage(data);
  };

  const clearVoyage = async () => {
    const confirmClear = window.confirm(
      "Clear voyage and move shipment back to Waiting to Sail?"
    );

    if (!confirmClear) return;

    setMessage("Clearing voyage...");

    const res = await fetch(`${API}/api/orders/${id}/clear-voyage`, {
      method: "POST",
    });

    const data = await res.json();

    if (!res.ok) {
      setMessage(data.error || "Failed to clear voyage");
      return;
    }

    setOrder(data);
    setVoyageSearch("");
    setMessage("Voyage cleared and shipment moved back to Waiting to Sail.");
  };

  // Auto-upload a single file under a given label
  const uploadFile = async (file, label) => {
    setUploadingLabels(prev => ({ ...prev, [label]: (prev[label] || 0) + 1 }));
    try {
      const fd = new FormData();
      fd.append("file",  file);
      fd.append("label", label);
      const res  = await fetch(`${API}/api/orders/${id}/upload-drive`, {
        method: "POST",
        body:   fd,
      });
      const data = await res.json();
      if (!res.ok) {
        setMessage(`❌ ${file.name}: ${data.error || "Upload failed"}`);
        return;
      }
      if (data.towingCostVerification) setTowingVerify(data.towingCostVerification);
      if (data.dispatchWarnings?.length) setDispatchWarnings(data.dispatchWarnings);
      try { await fetchDriveFiles(); } catch {}
      const refreshed = await fetchOrder();
      if (data.ratedCheck?.log?.length) {
        try { fetchOrderInvoices(); } catch {}
        setMessage(`✅ ${file.name} uploaded — 🧮 Rated BL checked: ${data.ratedCheck.log.join(" · ")}${data.ratedCheck.invoice?.status === "sent" ? " — the invoice was already sent, resend it" : ""}`);
      } else {
        setMessage(`✅ ${file.name} uploaded`);
      }

      // ── If Draft uploaded, auto-fire schedule lookup to populate sail/arrival dates ──
      // ── Draft / Rated Draft: confirm vessel, voyage and dates (the arrival is the invoice due date) ──
      if (label === "Draft" || label === "Rated Draft") {
        const o = refreshed || order || {};
        const s = await lookupSailing({ vessel: o.vessel, voyage: o.voyage, pol: o.pol, pod: o.pod });
        setSailConfirm({
          docLabel: label,
          vessel:      s?.vessel      || o.vessel  || "",
          voyage:      s?.voyage      || o.voyage  || "",
          sailDate:    s?.sailDate    || toISODate(o.sailDate),
          arrivalDate: s?.arrivalDate || toISODate(o.arrivalDate),
          cutoffDate:  s?.cutoffDate  || "",
          source: s ? "schedule" : "order",
        });
      }

      // ── If Email doc, parse for PIN and auto-update order ────────────
      if (label === "Email") {
        try {
          const parseFd = new FormData();
          parseFd.append("file", file);
          parseFd.append("message", "Extract the gate release PIN or pickup PIN number from this email. Return only the PIN number, nothing else. If not found return empty string.");
          parseFd.append("history", "[]");
          const parseRes = await fetch(`${API}/api/claude/upload-chat`, { method: "POST", body: parseFd });
          const parseData = await parseRes.json();
          const pin = parseData.reply?.trim().replace(/[^0-9A-Za-z]/g, "");
          if (pin && pin.length >= 4 && pin.length <= 20) {
            await fetch(`${API}/api/orders/${id}`, {
              method: "PUT",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ pin }),
            });
            await fetchOrder();
            setMessage(`✅ ${file.name} uploaded · PIN extracted: ${pin}`);
          }
        } catch {}
      }
    } catch (e) {
      setMessage(`❌ Upload error: ${file.name}`);
    } finally {
      setUploadingLabels(prev => ({ ...prev, [label]: Math.max(0, (prev[label] || 1) - 1) }));
    }
  };

  // Handles a batch of files dropped/picked onto one labeled zone: uploads
  // each individually (existing behavior), and — for "Title" — also sends the
  // whole batch to the title-OCR endpoint in one call, so a front+back pair
  // gets read together (reassignments are usually on the back).
  const [titleOcrLoading, setTitleOcrLoading] = useState(false);
  const [titleOcrResult,  setTitleOcrResult]  = useState(null); // { ...extracted, usppiSuggestion, vinMismatch }
  const [titleOcrForm,    setTitleOcrForm]    = useState(null); // editable USPPI fields the user confirms

  const runTitleOcr = async (files) => {
    setTitleOcrLoading(true);
    try {
      const fd = new FormData();
      files.forEach(f => fd.append("files", f));
      const res = await fetch(`${API}/api/orders/${id}/parse-title`, { method: "POST", body: fd });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Title OCR failed");
      setTitleOcrResult(data);
      const u = data.usppiSuggestion || {};
      setTitleOcrForm({
        titleNumber: data.titleNumber || order?.titleNumber || "",
        titleState:  data.titleState  || order?.titleState  || "",
        exporterName:    u.name    || "",
        exporterAddress: u.address || "",
        exporterCity:    u.city    || "",
        exporterState:   u.state   || "",
        exporterZip:     u.zip     || "",
        exporterCountry: u.country || "UNITED STATES",
      });
    } catch (e) {
      setMessage("❌ Title OCR failed: " + e.message);
    } finally {
      setTitleOcrLoading(false);
    }
  };

  const handleLabelFiles = (fileList, label) => {
    const files = Array.from(fileList);
    files.forEach(f => uploadFile(f, label));
    if (label === "Title" && files.length) runTitleOcr(files);
  };

  const saveTitleOcr = async () => {
    if (!titleOcrForm) return;
    const chain = [];
    if (titleOcrResult?.registeredOwner?.name) chain.push({ role: "seller", ...titleOcrResult.registeredOwner });
    (titleOcrResult?.buyers || []).forEach((b, i) => chain.push({ role: `buyer${i + 1}`, ...b }));
    await fetch(`${API}/api/orders/${id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...titleOcrForm, titleChain: chain }),
    });
    await fetchOrder();
    setMessage("✅ Title info saved — Exporter (USPPI) updated");
    setTitleOcrResult(null);
    setTitleOcrForm(null);
  };

  // Delete a file from Drive and the order. Pass silent=true to skip confirm + toast.
  const deleteFile = async (driveFileId, fileName, silent = false) => {
    if (!silent && !window.confirm(`Delete "${fileName}"?`)) return;
    try {
      const res = await fetch(
        `${API}/api/orders/${id}/files/${driveFileId}?name=${encodeURIComponent(fileName)}`,
        { method: "DELETE" }
      );
      if (!res.ok) { if (!silent) setMessage("❌ Delete failed"); return; }
      await fetchDriveFiles();
      if (!silent) setMessage(`✓ ${fileName} deleted`);
    } catch (e) {
      if (!silent) setMessage("❌ Delete failed");
    }
  };

  // Save a single internal cost/sell field on blur
  const saveInternalField = async (key, value) => {
    try {
      const res = await fetch(`${API}/api/orders/${id}`, {
        method:  "PUT",
        headers: { "Content-Type": "application/json" },
        body:    JSON.stringify({ charges: { ...charges, [key]: value } }),
      });
      const data = await res.json();
      if (res.ok) { setOrder(data); setCharges(data.charges || {}); }
    } catch (e) { console.error("Save internal field failed:", e); }
  };

  const parseExistingDriveFiles = async () => {
    setMessage("Parsing Drive files...");

    const res = await fetch(`${API}/api/orders/${id}/parse-drive-files`, {
      method: "POST",
    });

    const data = await res.json();

    if (!res.ok) {
      setMessage(data.error || "Failed to parse Drive files");
      return;
    }

    setOrder(data);
    await fetchDriveFiles();
    setMessage("Drive files parsed");

    if (data.towingCostVerification) setTowingVerify(data.towingCostVerification);
    if (data.dispatchWarnings?.length) setDispatchWarnings(data.dispatchWarnings);
  };

  const openEdit = () => {
    setEditForm({
      customerName:    order.customerName    || "",
      customerPhone:   order.customerPhone   || "",
      customerEmail:   order.customerEmail   || "",
      year:            order.year            || "",
      make:            order.make            || "",
      model:           order.model           || "",
      color:           order.color           || "",
      vin:             order.vin             || "",
      lotNumber:       order.lotNumber       || "",
      pin:             order.pin             || "",
      condition:       order.condition       || "Runner",
      fuelType:        order.fuelType        || "",
      titleStatus:     order.titleStatus     || "Pending",
      pickupLocation:  order.pickupLocation  || "",
      deliveryLocation:order.deliveryLocation|| "",
      requestType:     order.requestType     || "RORO",
      dispatchMethod:  order.dispatchMethod  || "Post",
      containerSize:   order.containerSize   || "",
      shippingLine:    order.shippingLine    || "",
      pol:             order.pol             || "",
      pod:             order.pod             || "",
      bookingNumber:   order.bookingNumber   || "",
      containerNumber: order.containerNumber || "",
      sealNumber:      order.sealNumber      || "",
      notes:           order.notes           || "",
      sailDate:        order.sailDate        ? order.sailDate.slice(0,10)    : "",
      arrivalDate:     order.arrivalDate     ? order.arrivalDate.slice(0,10) : "",
      cutoffDate:      order.cutoffDate      ? order.cutoffDate.slice(0,10)  : "",
    });
    // Pre-load ocean rates for Container auto-price lookup
    fetch(`${API}/api/pricing?type=ocean`)
      .then(r => r.json()).then(setOceanRates).catch(() => {});
    // Load customer list for dropdown
    fetch(`${API}/api/customers?limit=500`)
      .then(r => r.json()).then(d => setCustomerList(Array.isArray(d) ? d : (d.customers || [])))
      .catch(() => {});
    // Load port/terminal entries from address book for DR dropdowns
    fetch(`${API}/api/address-book?type=port`)
      .then(r => r.json()).then(d => setDrPortEntries(Array.isArray(d) ? d : []))
      .catch(() => {});
    setCustomerSearch("");
    setShowEdit(true);
  };

  const saveEdit = async () => {
    setMessage("Saving changes...");
    const res = await fetch(`${API}/api/orders/${id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(editForm),
    });
    const data = await res.json();
    if (!res.ok) { setMessage(data.error || "Failed to save"); return; }

    // If Container + containerSize + pol set, auto-apply ocean freight from pricing table
    if (editForm.requestType === "Container" && editForm.containerSize && editForm.pol) {
      const pol  = editForm.pol.toUpperCase();
      const pod  = (editForm.pod || "").toUpperCase();
      const size = editForm.containerSize;
      const line = (editForm.shippingLine || "").toUpperCase();
      const match =
        oceanRates.find(r => r.requestType === "CONTAINER" && r.pol === pol && r.containerSize === size && r.shippingLine === line) ||
        oceanRates.find(r => r.requestType === "CONTAINER" && r.pol === pol && r.containerSize === size) ||
        oceanRates.find(r => r.requestType === "CONTAINER" && r.pol === pol && r.shippingLine === line);
      if (match && match.portPrice) {
        const newCharges = { ...charges, oceanFreight: String(match.portPrice), ...(match.cost ? { oceanCost: String(match.cost) } : {}) };
        setCharges(newCharges);
        await fetch(`${API}/api/orders/${id}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ charges: newCharges }),
        });
      }
    }

    // If customer changed AND buyer name exists → add buyerName to that customer's buyerAccounts
    const buyerName = (editForm.buyerName || order.buyerName || "").trim();
    const newCustomerName = (editForm.customerName || "").trim();
    const oldCustomerName = (order.customerName || "").trim();
    if (buyerName && newCustomerName && newCustomerName !== oldCustomerName) {
      const matchedCustomer = customerList.find(c =>
        (c.companyName || "").trim().toLowerCase() === newCustomerName.toLowerCase()
      );
      if (matchedCustomer) {
        const existing = matchedCustomer.buyerAccounts || [];
        if (!existing.map(b => b.toLowerCase()).includes(buyerName.toLowerCase())) {
          fetch(`${API}/api/customers/${matchedCustomer._id}`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ buyerAccounts: [...existing, buyerName] }),
          }).catch(() => {});
        }
      }
    }

    setOrder(data);
    setShowEdit(false);
    setMessage("Order updated");
  };

  const saveNote = async () => {
    const res = await fetch(`${API}/api/orders/${id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ notes: noteText }),
    });
    const data = await res.json();
    if (!res.ok) { setMessage(data.error || "Failed to save note"); return; }
    setOrder(data);
    setShowNoteEdit(false);
    setMessage("Note saved");
  };

  const openDrPreview = async (forceRefresh = false) => {
    setShowDrPreview(true);
    // If we already have DR data (possibly with edits), show it as-is — don't overwrite.
    // Only fetch from backend on first open or when forceRefresh is true.
    if (drPayload && !forceRefresh) return;
    setDrLoading(true);
    try {
      const res  = await fetch(`${API}/api/orders/${id}/dr-payload`);
      const data = await res.json();
      setDrPayload(data);
      setDrWeightOverride(data.weightKgs || "");
      setDrDeliveryEdited(false); // fresh fetch — auto terminal lookup is safe to apply again
    } catch (err) {
      console.error("DR payload fetch failed", err);
      setDrPayload(null);
    }
    setDrLoading(false);
  };

  const generateDockReceipt = async (overridePayload) => {
    setMessage("Generating Dock Receipt...");
    try {
    // Delete any existing Dock Receipt files first to avoid duplicates
    const oldDrs = driveFiles.filter(f => {
      const match = (order.files || []).find(of => of.filename === f.name || of.originalName === f.name);
      return (match?.label || "") === "Dock Receipt";
    });
    for (const old of oldDrs) {
      await deleteFile(old.id, old.name, true).catch(() => {});
    }

    const base = overridePayload || drPayload || order;
    const polKey  = (base.pol || base.portOfLoading || "").toUpperCase();

    // Derive shipping line from booking number prefix first — this is the ground truth.
    // If booking starts with ACL/GLL → ACL. SLSE/SLS → Sallaum.
    // Falls back to shippingLine field if no booking prefix match.
    const bookingUp = (base.bookingNumber || "").toUpperCase().trim();
    const lineFromBooking =
      bookingUp.startsWith("ACL") || bookingUp.startsWith("GLL") ? "ACL" :
      bookingUp.startsWith("SLSE") || bookingUp.startsWith("SLS") ? "SALLAUM" : "";
    const lineRaw = lineFromBooking || (base.shippingLine || "").toUpperCase();
    const lineKey = lineRaw.includes("ACL") ? "ACL" : lineRaw.includes("SALLAUM") ? "SALLAUM" : "";

    // Look up the correct terminal from the address book by shippingLine + POL —
    // this catches STALE stored delivery fields showing the wrong carrier
    // terminal. But skip it once the user has explicitly edited Return /
    // Delivery in the Edit Fields modal — their typed values must win, not get
    // silently replaced by this lookup.
    const savedDelivery = (base.deliveryLocation || base.deliveryName || "").toUpperCase();
    const termEntry = (!drDeliveryEdited && lineKey && polKey) ? (() => {
      const candidates = drPortEntries.filter(p => {
        const name = (p.companyName || "").toUpperCase();
        const city = (p.city        || "").toUpperCase();
        return name.includes(lineKey) && (name.includes(polKey) || city.includes(polKey));
      });
      return pickTerminal(candidates, savedDelivery);
    })() : null;

    const payload = {
      ...base,
      referenceNumber: base.refNumber || base.referenceNumber,
      vehicleYearMakeModel:
        base.vehicleYearMakeModel ||
        `${base.year || ""} ${base.make || ""} ${base.model || ""}`.trim(),
      portOfLoading:   base.pol || base.portOfLoading || "",
      portOfDischarge: base.pod || base.portOfDischarge || "",
      weightKgs:       drWeightOverride || base.weightKgs || "",
      // Keep shippingLine consistent with booking number
      shippingLine:    lineFromBooking || base.shippingLine || "",
      // Terminal: address book match by line+POL wins over anything stored
      ...(termEntry ? {
        deliveryName:    termEntry.companyName || "",
        deliveryAddress: termEntry.address     || "",
        deliveryCity:    termEntry.city        || "",
        deliveryState:   termEntry.state       || "",
        deliveryZip:     termEntry.postalCode  || "",
      } : {
        deliveryName:    base.deliveryName    || base.deliveryLocation || "",
        deliveryAddress: base.deliveryAddress || "",
        deliveryCity:    base.deliveryCity    || "",
        deliveryState:   base.deliveryState   || "",
        deliveryZip:     base.deliveryZip     || "",
      }),
    };

    // ── Pre-generate validation: missing fields + mismatches ──────────────
    const drWarnings = [];

    // Missing required fields
    if (!payload.bookingNumber) drWarnings.push("❌ Missing: Booking Number");
    if (!payload.vin)           drWarnings.push("❌ Missing: VIN");
    if (!payload.vessel)        drWarnings.push("❌ Missing: Vessel");

    // POL / POD mismatch
    const drPol  = (payload.portOfLoading    || "").toUpperCase().trim();
    const drPod  = (payload.portOfDischarge  || "").toUpperCase().trim();
    const ordPol = (order.pol || "").toUpperCase().trim();
    const ordPod = (order.pod || "").toUpperCase().trim();
    if (drPol && ordPol && drPol !== ordPol)
      drWarnings.push(`⚠️ Port of Loading mismatch: DR="${drPol}" vs Order="${ordPol}"`);
    if (drPod && ordPod && drPod !== ordPod)
      drWarnings.push(`⚠️ Port of Discharge mismatch: DR="${drPod}" vs Order="${ordPod}"`);

    // The delivery terminal printed on the DR must be at the same port, and on the
    // same line as the booking (e.g. "SALLAUM – BALTIMORE" terminal with a PROVIDENCE POL)
    const termName = payload.deliveryName || payload.deliveryLocation || "";
    const termPol  = polFromText(termName) || polFromText(payload.deliveryCity);
    const termLine = lineFromText(termName);
    const bkUp     = String(payload.bookingNumber || "").toUpperCase();
    const bkLine   = /^SLS/.test(bkUp) ? "SALLAUM" : /^S3/.test(bkUp) ? "ACL" : "";
    if (termPol && drPol && termPol !== drPol)
      drWarnings.push(`⚠️ Terminal / port mismatch: delivery terminal "${termName}" is in ${termPol}, but Port of Loading is ${drPol}`);
    if (termLine && bkLine && termLine !== bkLine)
      drWarnings.push(`⚠️ Shipping line mismatch: delivery terminal is ${termLine}, booking ${payload.bookingNumber} is ${bkLine}`);
    // The order's own line must match the booking too (#14608: order ACL, booking SLSE = Sallaum)
    const ordLine = lineFromText(order.shippingLine) || String(order.shippingLine || "").toUpperCase().trim();
    if (ordLine && bkLine && ordLine !== bkLine)
      drWarnings.push(`⚠️ Shipping line mismatch: the order is ${ordLine}, booking ${payload.bookingNumber} is ${bkLine}`);
    if (ordLine && termLine && ordLine !== termLine)
      drWarnings.push(`⚠️ Shipping line mismatch: the order is ${ordLine}, delivery terminal is ${termLine}`);

    // No-title unit at Providence — neither Sallaum nor ACL accepts it there
    const ntRate = /^no title$/i.test(payload.titleStatus || order.titleStatus || "")
      ? noTitleDeliveryRate({ line: payload.shippingLine || order.shippingLine, pol: payload.portOfLoading || order.pol, terminal: payload.deliveryName || order.deliveryLocation })
      : null;
    if (ntRate?.providence)
      drWarnings.push("⛔ NO TITLE at Providence — Sallaum and ACL do not accept units without the title there.");

    // Consignee mismatch between DR payload and order
    const drConsignee  = (payload.consigneeName || "").toUpperCase().trim();
    const ordConsignee = (order.consigneeName   || "").toUpperCase().trim();
    if (drConsignee && ordConsignee && drConsignee !== ordConsignee)
      drWarnings.push(`⚠️ Consignee mismatch: DR="${drConsignee}" vs Order="${ordConsignee}"`);

    if (drWarnings.length) {
      const ok = window.confirm(
        `⚠️ Issues detected — please review before generating:\n\n${drWarnings.join("\n")}\n\nPress OK to generate anyway, or Cancel to go back and fix.`
      );
      if (!ok) { setMessage(""); return; }
    }

    const res = await fetch(`${API}/generate-pdf`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      setMessage("Failed to generate Dock Receipt");
      return;
    }

    const arrayBuffer = await res.arrayBuffer();
    const pdfName = `${order.refNumber || "dock-receipt"} DR.pdf`;

    // Convert to base64
    const uint8 = new Uint8Array(arrayBuffer);
    let binary = "";
    uint8.forEach(b => binary += String.fromCharCode(b));
    const base64 = btoa(binary);

    // Trigger download
    const blob = new Blob([arrayBuffer], { type: "application/pdf" });
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = pdfName;
    a.click();
    window.URL.revokeObjectURL(url);

    // Auto-upload to Drive under "Dock Receipt" label
    try {
      const drFile = new File([arrayBuffer], pdfName, { type: "application/pdf" });
      await uploadFile(drFile, "Dock Receipt");
    } catch (_) {}

    // Update ACL Google Sheet with booking info when DR is generated
    if ((payload.bookingNumber || order.bookingNumber || "").toUpperCase().startsWith("S3-") ||
        (payload.bookingNumber || order.bookingNumber || "").toUpperCase().startsWith("S3")) {
      fetch(`${API}/api/orders/${id}/acl-sheet-upsert`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          bookingNumber: payload.bookingNumber || order.bookingNumber || "",
          vin:           payload.vin           || order.vin           || "",
          consignee:     order.customerName    || "",
          pol:           payload.portOfLoading || order.pol           || "",
          pod:           payload.portOfDischarge || order.pod         || "",
          vessel:        payload.vessel        || order.vessel        || "",
          statusOverride: "BOOKED",
        }),
      }).catch(() => {});
    }

    // Cache base64 for Send DR button
    setLastDrBase64(base64);

    // Open send modal — look up customer's current email fresh so any updates to the
    // customer record are reflected (e.g. multiple recipients stored on customer)
    setDrSendModal({ pdfBase64: base64, pdfName });
    let freshEmail = order.customerEmail || "";
    if (order.customerName) {
      try {
        const cRes = await fetch(`${API}/api/customers?search=${encodeURIComponent(order.customerName)}`);
        const cData = await cRes.json();
        const match = (Array.isArray(cData) ? cData : (cData.customers || []))
          .find(c => (c.companyName||"").toLowerCase() === (order.customerName||"").toLowerCase());
        if (match?.email) freshEmail = match.email;
      } catch {}
    }
    setDrSendTo(freshEmail);
    setDrSendTrucker("");
    prefillDrTrucker();
    setDrSendSubject(`${(order.refNumber || "").replace(/^DDG-/i, "")} Dock Receipt ${payload.vehicleYearMakeModel || ""} VIN: ${(payload.vin || order.vin || "").slice(-6)}`);
    setDrSendBody(`Please find your Dock Receipt attached.\n\nVIN: ${payload.vin || order.vin || ""}\nVessel: ${payload.vessel || ""} | Voyage: ${payload.voyage || ""}\nPort of Loading: ${payload.portOfLoading || ""}\n\nRegards,\nDDG OPS`);

    // If Sallaum + Nonrunner/Forklift/No Title → open Sallaum notify popup at the same time
    const condition  = (payload.condition  || order.condition  || "").toLowerCase();
    const titleStat   = (payload.titleStatus || order.titleStatus || "").toLowerCase();
    const isSallaum  = (order.shippingLine || payload.shippingLine || "").toUpperCase().includes("SALLAUM");
    const isNoTitle  = titleStat === "no title";
    // Baltimore/Tartan: Sallaum orders whose POD or delivery contains "baltimore"
    const isTartan   = isSallaum && /baltimore/i.test(`${order.pol || ""} ${order.deliveryLocation || ""}`);
    const needsNotify = isSallaum && (condition === "nonrunner" || condition === "forklift" || isNoTitle);
    if (needsNotify) {
      const booking = payload.bookingNumber || order.bookingNumber || "";
      const ymm  = payload.vehicleYearMakeModel || [order.year, order.make, order.model].filter(Boolean).join(" ");
      const vin  = payload.vin || order.vin || "";
      const isForklift = condition === "forklift";
      const isNonrunner = condition === "nonrunner";

      if (isNoTitle && isTartan) {
        // Baltimore/Tartan no-title email
        setTartanSubject(`NO TITLE - ${vin.slice(-6)}`);
        setTartanBody(`Please allow the driver to drop off the ${ymm} ${vin}\nwithout the title. \nWe acknowledge the driver is responsible for the fee.\n\n--\nRegards,\n\nEli Levy\n9172003998\nDorLdorGlobal@gmail.com`);
        setTartanNoTitle(true);
        if (isForklift || isNonrunner) {
          const condLabel = isForklift ? "Forklift" : "Nonrunner";
          setSallaumNotifySubject(`${booking} ${ymm} ${vin.slice(-6)} ${condLabel.toUpperCase()}`);
          setSallaumNotifyBody(`Please update to ${condLabel}.`);
          setSallaumNotify(true);
        }
      } else if ((isForklift || isNonrunner) && isNoTitle) {
        // Both conditions — open forklift/nonrunner modal first, queue no-title after
        const condLabel = isForklift ? "Forklift" : "Nonrunner";
        setSallaumNotifySubject(`${booking} ${ymm} ${vin.slice(-6)} ${condLabel.toUpperCase()}`);
        setSallaumNotifyBody(`Please update to ${condLabel}.`);
        setSallaumNotify(true);
        setSallaumPendingNoTitle({ booking, ymm, vin });
      } else if (isNoTitle) {
        setSallaumNotifySubject(`${booking} ${ymm} VIN: ${vin.slice(-6)} NO TITLE`);
        setSallaumNotifyBody(`Please approve no title delivery for this unit.`);
        setSallaumNotify(true);
      } else {
        const condLabel = isForklift ? "Forklift" : "Nonrunner";
        setSallaumNotifySubject(`${booking} ${ymm} ${vin.slice(-6)} ${condLabel.toUpperCase()}`);
        setSallaumNotifyBody(`Please update to ${condLabel}.`);
        setSallaumNotify(true);
      }
    }

    // ACL + No Title → Grimaldi email with ACL's port-specific no-title form
    if (isNoTitle && /\b(ACL|GRIMALDI)\b/i.test(order.shippingLine || payload.shippingLine || "")) {
      openAclNoTitle({
        booking: payload.bookingNumber || order.bookingNumber || "",
        ymm:     payload.vehicleYearMakeModel || [order.year, order.make, order.model].filter(Boolean).join(" "),
        vin:     payload.vin || order.vin || "",
      });
    }

    // No-title DR → No Title Delivery at Port fee on the invoice (sell $75, cost by line/port)
    let feeCharges = charges;
    if (ntRate && !ntRate.providence && !(Number(charges.noTitleDeliveryFee) > 0)) {
      feeCharges = { ...charges, noTitleDeliveryFee: String(ntRate.sell), noTitleDeliveryFeeCost: ntRate.cost.toFixed(2) };
      setCharges(feeCharges);
      fetch(`${API}/api/orders/${id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ charges: feeCharges }),
      });
    }

    // Auto-add Non-runner Fee or Forklift Fee to charges if condition is set and fee not yet applied
    if (condition === "nonrunner" && (!charges.nonRunnerFee || Number(charges.nonRunnerFee) === 0)) {
      const newCharges = { ...feeCharges, nonRunnerFee: "400" };
      setCharges(newCharges);
      fetch(`${API}/api/orders/${id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ charges: newCharges }),
      });
    } else if (condition === "forklift" && (!charges.forkliftFee || Number(charges.forkliftFee) === 0)) {
      const newCharges = { ...feeCharges, forkliftFee: "500" };
      setCharges(newCharges);
      fetch(`${API}/api/orders/${id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ charges: newCharges }),
      });
    }

    setMessage("Dock Receipt generated & uploaded");
    } catch (err) {
      console.error("generateDockReceipt error:", err);
      setMessage("❌ DR generation error: " + err.message);
    }
  };

  // Parse one or more emails from a string — handles:
  //   "a@b.com, c@d.com"
  //   "Name <a@b.com>, Other Name <c@d.com>"
  const parseEmails = (str) => {
    if (!str) return [];
    return str.split(/[,;]+/).map(s => {
      const angle = s.match(/<([^>]+)>/);
      return (angle ? angle[1] : s).trim();
    }).filter(e => e.includes("@"));
  };

  // Same check as the yellow "Port / shipping line mismatch" box: order vs delivery
  // terminal vs dock receipt vs booking #. Returns lines describing any disagreement.
  const portLineIssues = (o = order) => {
    if (!o || o.requestType === "Container") return [];
    const normLine = (s) => lineFromText(s) || String(s || "").toUpperCase().trim();
    const bk = String(o.bookingNumber || "").toUpperCase();
    const dlvName = o.deliveryName || o.deliveryLocation || "";
    const dlv = portLineFromDelivery(dlvName, o.deliveryCity);
    const dr = o.drIssued?.at ? o.drIssued : null;
    const src = [
      { label: "Order",             pol: String(o.pol || "").toUpperCase(), line: normLine(o.shippingLine) },
      { label: "Delivery terminal", pol: dlv.pol, line: dlv.line },
      ...(dr ? [{ label: "Dock receipt", pol: String(dr.pol || "").toUpperCase(), line: normLine(dr.line) }] : []),
      { label: `Booking ${o.bookingNumber || ""}`.trim(), pol: "", line: /^SLS/.test(bk) ? "SALLAUM" : /^S3/.test(bk) ? "ACL" : "" },
    ];
    const pols  = [...new Set(src.map(s => s.pol).filter(Boolean))];
    const lines = [...new Set(src.map(s => s.line).filter(Boolean))];
    const out = [];
    if (lines.length > 1) out.push(`Shipping line: ${src.filter(s => s.line).map(s => `${s.label} = ${s.line}`).join(" · ")}`);
    if (pols.length > 1)  out.push(`Port: ${src.filter(s => s.pol).map(s => `${s.label} = ${s.pol}`).join(" · ")}`);
    return out;
  };

  const sendDrEmail = async () => {
    if (!drSendModal) return;
    const toList      = parseEmails(drSendTo);
    const truckerList = parseEmails(drSendTrucker);
    if (!toList.length && !truckerList.length) return alert("Enter at least one email address.");
    // Don't let a DR go out on the wrong line/port without an explicit yes (#14608: ACL order, Sallaum booking + DR)
    const issues = portLineIssues();
    if (issues.length && !window.confirm(
      `⚠️ STOP — this order doesn't agree with its booking / DR:\n\n${issues.join("\n")}\n\n` +
      `Sending will give the customer and driver a DR for the wrong line or port.\n\nSend the DR anyway?`)) return;
    setDrSending(true);
    try {
      const b64 = drSendModal.pdfBase64;

      // All recipients BCC so customer and trucker cannot see each other
      const allBcc = [...toList, ...truckerList];

      const fetchWithTimeout = (url, opts, ms = 30000) => {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), ms);
        return fetch(url, { ...opts, signal: ctrl.signal }).finally(() => clearTimeout(timer));
      };

      const results = [await fetchWithTimeout(`${API}/api/send-email`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          to:      "dorldorglobal@gmail.com",
          bcc:     allBcc.join(", "),
          subject: drSendSubject,
          body:    drSendBody,
          pdfBase64: b64,
          pdfName: drSendModal.pdfName,
          truckerEmail:  truckerList[0] || "",
          // Trucker = the dispatch carrier, else whoever the order's towing bill is from
          truckerVendor: order.dispatchCarrier || bills.find(b => /towing|transport/i.test(b.category || ""))?.vendor || "",
        }),
      })];

      // Check for server-side errors
      for (const r of results) {
        if (!r.ok) {
          const err = await r.json().catch(() => ({}));
          throw new Error(err.error || `Server error ${r.status}`);
        }
      }

      // Log to timeline
      const sentTo = [drSendTo.trim(), drSendTrucker.trim()].filter(Boolean);
      const details = sentTo.map((e, i) => i === 0 ? `Customer: ${e}` : `Driver: ${e}`).join(" | ");
      await fetch(`${API}/api/orders/${id}/timeline`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "DR Sent", details }),
      });
      fetchOrder();
      setDrSendModal(null);
      setMessage("✅ DR sent successfully");
    } catch(e) {
      const msg = e.name === "AbortError" ? "Request timed out — check server logs" : e.message;
      setMessage("❌ Failed to send DR: " + msg);
    } finally {
      setDrSending(false);
    }
  };

  const openDraftSendModal = (driveFileId, filename) => {
    const custEmail = order.customerEmail || "";
    const ref = order.refNumber || "";
    const ymm = [order.year, order.make, order.model].filter(Boolean).join(" ");
    setDraftSendTo(custEmail);
    const vin6 = (order.vin || "").slice(-6);
    setDraftSendSubject(`${ref} Draft BL${ymm ? ` — ${ymm}` : ""}${vin6 ? ` VIN: ${vin6}` : ""}`);
    setDraftSendBody(`Dear Customer,\n\nPlease find your Draft Bill of Lading attached for review.\n\nRef: ${ref}${ymm ? `\nVehicle: ${ymm}` : ""}${order.vin ? `\nVIN: ${order.vin}` : ""}\n\nPlease review and confirm all details are correct.\n\nRegards,\nDDG OPS`);
    setDraftSendModal({ driveFileId, filename });
  };

  const sendDraftEmail = async () => {
    if (!draftSendModal) return;
    if (!draftSendTo.trim()) return alert("Enter a recipient email address.");
    setDraftSending(true);
    try {
      const res = await fetch(`${API}/api/orders/${id}/send-draft-bl`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          to:       draftSendTo.trim(),
          subject:  draftSendSubject,
          body:     draftSendBody,
          driveFileId: draftSendModal.driveFileId,
          filename:    draftSendModal.filename,
        }),
      });
      if (!res.ok) { const e = await res.json().catch(() => ({})); throw new Error(e.error || `Server error ${res.status}`); }
      await fetch(`${API}/api/orders/${id}/timeline`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "Draft BL Sent", details: `Sent to ${draftSendTo.trim()}` }),
      });
      fetchOrder();
      setDraftSendModal(null);
      setMessage("✅ Draft BL sent to customer");
    } catch(e) {
      setMessage("❌ Failed to send Draft BL: " + e.message);
    } finally {
      setDraftSending(false);
    }
  };

  const openAclNoTitle = ({ booking, ymm, vin }) => {
    // ACL Baltimore and Providence refuse no-title delivery (JAX/WILM/FPO terminals take priority over POL)
    const portText = `${order.deliveryLocation || ""} ${order.pol || ""}`;
    const refused  = !/JACKSONVILLE|\bJAX\b|DELAWARE|WILMINGTON|FREEPORT/i.test(portText)
      && (/BALTIMORE|DUNDALK/i.test(portText) ? "Baltimore" : /PROVIDENCE/i.test(portText) ? "Providence" : null);
    if (refused) {
      setMessage(`⚠️ ACL ${refused} does not allow no-title delivery — the title must be delivered with the unit.`);
      return;
    }
    const d = new Date();
    d.setDate(d.getDate() + 7);
    setAclExpected(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`);
    setAclSubject(`${booking} ${ymm} VIN: ${vin.slice(-6)} NO TITLE`);
    setAclBody(`Please approve no title delivery for this unit.\n\n--\nRegards,\n\nEli Levy\n9172003998\nDorLdorGlobal@gmail.com`);
    setAclNoTitle(true);
  };

  const sendAclNoTitle = async () => {
    setAclSending(true);
    try {
      const formRes = await fetch(`${API}/api/orders/${id}/acl-no-title-pdf?expected=${aclExpected}`);
      if (!formRes.ok) { const d = await formRes.json().catch(() => ({})); throw new Error(d.error || "Couldn't build the ACL form"); }
      const bytes = new Uint8Array(await formRes.arrayBuffer());
      let binary = "";
      bytes.forEach(b => binary += String.fromCharCode(b));
      const res = await fetch(`${API}/api/send-email`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          to:        ["Grimaldi Docs NA <GRIMALDIDOCSNA@aclcargo.com>", "Grimaldi Bookings NA <GrimaldiBookingsNA@aclcargo.com>"],
          subject:   aclSubject,
          body:      aclBody,
          pdfBase64: btoa(binary),
          pdfName:   `${order.refNumber || "order"} NO TITLE.pdf`,
        }),
      });
      if (!res.ok) { const d = await res.json(); throw new Error(d.error || "Failed"); }
      await fetch(`${API}/api/orders/${id}/timeline`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "ACL No-Title Email Sent", details: aclSubject }),
      });
      fetchOrder();
      setAclNoTitle(false);
      setMessage("✅ ACL no-title email sent");
    } catch (err) {
      setMessage("❌ ACL no-title email failed: " + err.message);
    } finally {
      setAclSending(false);
    }
  };

  const sendTartanNoTitle = async () => {
    setTartanSending(true);
    try {
      const res = await fetch(`${API}/api/send-email`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          to:      "dorldorglobal@gmail.com",
          bcc:     "info@tartanterminals.com, sbrzezenski@balterm.com, sholloway@tartanterminals.com, aps.clerks@apsstevedoring.com",
          subject: tartanSubject,
          body:    tartanBody,
        }),
      });
      if (!res.ok) { const d = await res.json(); throw new Error(d.error || "Failed"); }
      await fetch(`${API}/api/orders/${id}/timeline`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "Tartan No-Title Email Sent", details: tartanSubject }),
      });
      fetchOrder();
      setTartanNoTitle(false);
      setMessage("✅ Tartan no-title email sent");
    } catch (err) {
      setMessage("❌ Tartan email failed: " + err.message);
    } finally {
      setTartanSending(false);
    }
  };

  // ── Warehouse delivery-appointment email ──────────────────────────────────
  // Mirrors backend/utils/warehouses.js aliases so POL values like "NEW YORK"
  // or "HOUSTON" resolve to the right loading warehouse.
  const WH_ALIASES = {
    "NJ":"EZ CARGO","NEW YORK":"EZ CARGO","NEW JERSEY":"EZ CARGO","EZCARGO":"EZ CARGO","OLD BRIDGE":"EZ CARGO",
    "SAVANNAH":"SAVANNAH AUTO EXPORT","GA":"SAVANNAH AUTO EXPORT","POOLER":"SAVANNAH AUTO EXPORT","BRUNSWICK":"SAVANNAH AUTO EXPORT",
    "HOUSTON":"ISHIP","TX":"ISHIP","FREEPORT":"ISHIP",
    "CA":"CEDARS EXPRESS","COMPTON":"CEDARS EXPRESS","LOS ANGELES":"CEDARS EXPRESS","LONG BEACH":"CEDARS EXPRESS","CEDARS":"CEDARS EXPRESS",
  };
  const findWarehouse = (o) => {
    const hay = `${o.pol || ""} ${o.deliveryName || ""} ${o.deliveryLocation || ""}`.toUpperCase();
    const direct = warehouses.find(w => hay.includes(w.key) || hay.includes(w.name.toUpperCase()));
    if (direct) return direct;
    for (const [tok, key] of Object.entries(WH_ALIASES)) {
      if (new RegExp(`\\b${tok}\\b`).test(hay)) {
        const w = warehouses.find(x => x.key === key);
        if (w) return w;
      }
    }
    return null;
  };
  const nextMonday = () => {
    const d = new Date();
    d.setDate(d.getDate() + ((8 - d.getDay()) % 7 || 7));
    return d.toISOString().slice(0, 10);
  };
  const whDateLabel = (iso) => {
    if (!iso) return "MONDAY";
    const d = new Date(iso + "T00:00:00");
    return d.toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric" }).toUpperCase();
  };
  const whBody = (carrier, iso) =>
    `${(carrier || "[CARRIER]").toUpperCase()} WOULD LIKE TO DELIVER THIS UNIT ON ${whDateLabel(iso)}. PLEASE MAKE AN APPOINTMENT\n\n\n` +
    `-- \nRegards,\nEli Levy\n9172003998\nDorLdorGlobal@gmail.com`;

  const openWarehouseEmail = () => {
    const wh = findWarehouse(order);
    // Carrier + delivery date come straight from the parsed dispatch sheet
    // when it's on file; otherwise fall back to a blank carrier + next Monday.
    const carrierGuess = order.dispatchCarrier || "";
    const date = order.dispatchDeliveryDate || nextMonday();
    setWhEmail({
      to:      wh?.loaderTo || "",
      cc:      wh?.loaderCc || "",
      subject: `${[order.year, order.make, order.model].filter(Boolean).join(" ")} ${order.vin || ""}`.trim(),
      carrier: carrierGuess,
      date,
      body:    whBody(carrierGuess, date),
      bodyEdited: false,
      warehouseName: wh?.name || "",
      // Buyer receipt goes along so the warehouse has it on file
      ...(() => {
        const br = (order.files || []).find(f => f.label === "Buyer Receipt" && f.driveFileId);
        return { receiptName: br ? (br.originalName || br.filename || `BuyerReceipt-${order.refNumber}.pdf`) : "", attachReceipt: !!br };
      })(),
    });
  };
  const setWhField = (patch) => setWhEmail(m => {
    const next = { ...m, ...patch };
    // keep the body in sync with carrier/date unless the user hand-edited it
    if (("carrier" in patch || "date" in patch) && !next.bodyEdited) {
      next.body = whBody(next.carrier, next.date);
    }
    return next;
  });
  const sendWarehouseEmail = async () => {
    if (!whEmail?.to) { setMessage("❌ No warehouse email — set the order's Port of Loading first"); return; }
    setWhSending(true);
    try {
      let attachment = {};
      if (whEmail.attachReceipt) {
        const rRes = await fetch(`${API}/api/orders/${id}/buyer-receipt`);
        if (!rRes.ok) { const d = await rRes.json().catch(() => ({})); throw new Error(d.error || "Couldn't load the buyer receipt"); }
        const bytes = new Uint8Array(await rRes.arrayBuffer());
        let binary = "";
        bytes.forEach(b => binary += String.fromCharCode(b));
        attachment = {
          pdfBase64: btoa(binary),
          pdfName:   whEmail.receiptName || `BuyerReceipt-${order.refNumber}.pdf`,
          pdfMime:   rRes.headers.get("Content-Type") || "application/pdf",
        };
      }
      const res = await fetch(`${API}/api/send-email`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ to: whEmail.to, cc: whEmail.cc, subject: whEmail.subject, body: whEmail.body, ...attachment }),
      });
      if (!res.ok) { const d = await res.json(); throw new Error(d.error || "Failed"); }
      await fetch(`${API}/api/orders/${id}/timeline`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "Warehouse Delivery Email Sent", details: `${whEmail.subject} → ${whEmail.to}${attachment.pdfBase64 ? " (with buyer receipt)" : ""}` }),
      });
      fetchOrder();
      setWhEmail(null);
      setMessage("✅ Warehouse delivery email sent");
    } catch (err) {
      setMessage("❌ Warehouse email failed: " + err.message);
    } finally {
      setWhSending(false);
    }
  };

  // Generate DR PDF and return { pdfBase64, pdfName } without downloading
  const buildDrPdfBase64 = async () => {
    const payloadRes = await fetch(`${API}/api/orders/${id}/dr-payload`);
    const base = await payloadRes.json();
    const polKey  = (base.pol || base.portOfLoading || "").toUpperCase();
    const bookingUp = (base.bookingNumber || "").toUpperCase().trim();
    const lineFromBooking =
      bookingUp.startsWith("ACL") || bookingUp.startsWith("GLL") ? "ACL" :
      bookingUp.startsWith("SLSE") || bookingUp.startsWith("SLS") ? "SALLAUM" : "";
    const lineKey = lineFromBooking
      ? (lineFromBooking.includes("ACL") ? "ACL" : "SALLAUM")
      : (base.shippingLine || "").toUpperCase().includes("ACL") ? "ACL"
      : (base.shippingLine || "").toUpperCase().includes("SALLAUM") ? "SALLAUM" : "";
    const savedDelivery2 = (base.deliveryLocation || base.deliveryName || "").toUpperCase();
    const termEntry = (lineKey && polKey) ? (() => {
      const candidates = drPortEntries.filter(p => {
        const name = (p.companyName || "").toUpperCase();
        const city = (p.city        || "").toUpperCase();
        return name.includes(lineKey) && (name.includes(polKey) || city.includes(polKey));
      });
      return pickTerminal(candidates, savedDelivery2);
    })() : null;
    const payload = {
      ...base,
      referenceNumber: base.refNumber || base.referenceNumber,
      vehicleYearMakeModel: base.vehicleYearMakeModel || `${base.year||""} ${base.make||""} ${base.model||""}`.trim(),
      portOfLoading:   base.pol || base.portOfLoading || "",
      portOfDischarge: base.pod || base.portOfDischarge || "",
      shippingLine:    lineFromBooking || base.shippingLine || "",
      ...(termEntry ? {
        deliveryName:    termEntry.companyName || "",
        deliveryAddress: termEntry.address     || "",
        deliveryCity:    termEntry.city        || "",
        deliveryState:   termEntry.state       || "",
        deliveryZip:     termEntry.postalCode  || "",
      } : {}),
    };
    const pdfRes = await fetch(`${API}/generate-pdf`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!pdfRes.ok) throw new Error("DR generation failed");
    const arrayBuffer = await pdfRes.arrayBuffer();
    const uint8 = new Uint8Array(arrayBuffer);
    let binary = "";
    uint8.forEach(b => binary += String.fromCharCode(b));
    return { pdfBase64: btoa(binary), pdfName: `${order.refNumber || "dock-receipt"} DR.pdf` };
  };

  const sendSallaumNotify = async () => {
    setSallaumSending(true);
    try {
      const isNoTitle = /no.title/i.test(sallaumNotifySubject);
      let pdfBase64, pdfName;
      if (isNoTitle) {
        try {
          ({ pdfBase64, pdfName } = await buildDrPdfBase64());
        } catch (drErr) {
          console.warn("[sendSallaumNotify] DR generation failed, sending without attachment:", drErr.message);
        }
      }
      const res = await fetch(`${API}/api/send-email`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          to:      "Frontdesk@sallaumlines.us",
          cc:      "Office@sallaumlines.us",
          subject: sallaumNotifySubject,
          body:    sallaumNotifyBody,
          ...(pdfBase64 ? { pdfBase64, pdfName } : {}),
        }),
      });
      if (!res.ok) { const d = await res.json(); throw new Error(d.error || "Failed"); }
      await fetch(`${API}/api/orders/${id}/timeline`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "Sallaum Notified", details: `Non-Runner/Forklift request sent to Sallaum` }),
      });
      fetchOrder();
      setSallaumNotify(false);
      setMessage("✅ Sallaum notified successfully");
      // If a no-title email is queued, open it now
      if (sallaumPendingNoTitle) {
        const { booking, ymm, vin } = sallaumPendingNoTitle;
        setSallaumNotifySubject(`${booking} ${ymm} VIN: ${vin.slice(-6)} NO TITLE`);
        setSallaumNotifyBody(`Please approve no title delivery for this unit.`);
        setSallaumNotify(true);
        setSallaumPendingNoTitle(null);
      }
    } catch (e) {
      setMessage("❌ Failed to notify Sallaum: " + e.message);
    } finally {
      setSallaumSending(false);
    }
  };

  const openTextOfficeModal = () => {
    const ref       = order.refNumber || "";
    const condition = (drPayload?.condition || order.condition || "").trim();
    const line      = (order.shippingLine || drPayload?.shippingLine || "").trim();
    setTextOfficeMsg(`DR: ${ref} | ${condition} | ${line}`);
    setTextOfficeModal(true);
  };

  const sendOfficeText = async () => {
    setTextOfficeSending(true);
    try {
      const res = await fetch(`${API}/api/send-sms`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ body: textOfficeMsg }),
      });
      if (!res.ok) { const d = await res.json(); throw new Error(d.error || "Send failed"); }
      await fetch(`${API}/api/orders/${id}/timeline`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "Text Sent to Office", details: textOfficeMsg }),
      });
      fetchOrder();
      setTextOfficeModal(false);
      setMessage("✅ Text sent to office");
    } catch (e) {
      setMessage("❌ Failed to send text: " + e.message);
    } finally {
      setTextOfficeSending(false);
    }
  };

  const generateInvoicePdf = async () => {
    setInvoiceSaving(true);
    setMessage("Saving invoice…");
    try {
      const payload = {
        items:   invoiceItems.map(i => ({ description: i.description, amount: Number(i.amount || 0) })),
        notes:   invoiceNotes,
        dueDate: invoiceDueDate || null,
      };

      let inv;
      const isUpdate = orderInvoices.length > 0;

      // If an invoice already exists for this order, update it — never duplicate
      if (isUpdate) {
        const existingId = orderInvoices[0]._id;
        const updateRes  = await fetch(`${API}/api/invoices/${existingId}`, {
          method:  "PUT",
          headers: { "Content-Type": "application/json" },
          body:    JSON.stringify(payload),
        });
        inv = await updateRes.json();
        if (!updateRes.ok) { setMessage(inv.error || "Failed to update invoice"); setInvoiceSaving(false); return; }
      } else {
        // First time — create a new invoice
        const createRes = await fetch(`${API}/api/invoices`, {
          method:  "POST",
          headers: { "Content-Type": "application/json" },
          body:    JSON.stringify({ orderId: id, ...payload }),
        });
        inv = await createRes.json();
        if (!createRes.ok) { setMessage(inv.error || "Failed to create invoice"); setInvoiceSaving(false); return; }
      }

      // Download the PDF
      const a = document.createElement("a");
      a.href     = authUrl(`/api/invoices/${inv._id}/pdf`);
      a.download = `Invoice-${inv.invoiceNumber}.pdf`;
      a.target   = "_blank";
      a.click();

      setShowInvoice(false);
      setMessage(`✅ Invoice ${inv.invoiceNumber} saved & downloaded`);
      fetchOrderInvoices();
      // Clear pending items now that they've been included in the invoice
      if ((order.pendingInvoiceItems || []).length > 0) {
        fetch(`${API}/api/orders/${order._id}/pending-invoice-items`, { method: "DELETE" }).catch(() => {});
      }
      fetchOrder();

      // Fetch PDF once — use for both Drive upload and send modal
      const pdfRes = await fetch(`${API}/api/invoices/${inv._id}/pdf`);
      const ab = await pdfRes.arrayBuffer();
      const uint8 = new Uint8Array(ab);
      let bin = ""; uint8.forEach(b => bin += String.fromCharCode(b));
      const base64 = btoa(bin);

      // Upload copy to order's Drive folder — new invoices only. An update already
      // swaps the old PDF for the new one on the server (no second copy).
      const pdfName = `Invoice-${inv.invoiceNumber}.pdf`;
      if (!isUpdate) {
        const pdfBlob = new Blob([uint8], { type: "application/pdf" });
        const pdfFile = new File([pdfBlob], pdfName, { type: "application/pdf" });
        uploadFile(pdfFile, "Invoice").catch(() => {});
      }

      setInvoiceSendModal({ invoiceId: inv._id, pdfBase64: base64, pdfName, invoiceNumber: inv.invoiceNumber });
      setInvSendTo(order?.customerEmail || "");

      const ymm = [order?.year, order?.make, order?.model].filter(Boolean).join(" ");
      const last6 = (order?.vin || "").slice(-6);

      // Use order arrivalDate, or fall back to schedule lookup
      let etaRaw = order?.arrivalDate || "";
      if (!etaRaw && order?.vessel) {
        try {
          const qs = new URLSearchParams({ vessel: order.vessel, ...(order.pol ? { pol: order.pol } : {}), ...(order.pod ? { pod: order.pod } : {}) });
          const sched = await fetch(`${API}/api/schedule/lookup?${qs}`).then(r => r.json());
          if (sched.found && sched.arrivalDate) etaRaw = sched.arrivalDate;
        } catch {}
      }
      const fmtEta = (d) => d ? new Date(d).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" }) : "";
      const etaDisplay = fmtEta(etaRaw);

      setInvSubject(`Invoice #${inv.invoiceNumber} — ${ymm}${last6 ? ` ${last6}` : ""}${order?.refNumber ? ` | Ref #${order.refNumber}` : ""}`);
      setInvBody(
        `Dear ${order?.customerName || "Customer"},\n\n` +
        `Please find your invoice attached for the following vehicle:\n\n` +
        `Vehicle: ${ymm || "—"}\n` +
        `VIN: ${order?.vin || "—"}\n` +
        `Booking #: ${order?.bookingNumber || "—"}\n` +
        `Vessel / Voyage: ${[order?.vessel, order?.voyage].filter(Boolean).join(" / ") || "—"}\n` +
        `ETA: ${etaDisplay || "—"}\n\n` +
        `Payment Due: ${etaDisplay || "Upon receipt"}\n\n` +
        `Thank you for your business.\n\nRegards,\nDDG Global Operations`
      );
    } catch (e) {
      setMessage("Invoice generation failed");
    }
    setInvoiceSaving(false);
  };

  const sendInvoiceEmail = async () => {
    if (!invoiceSendModal) return;
    const to = invSendTo.trim();
    if (!to) return alert("Enter customer email.");
    setInvSending(true);
    try {
      const fd = new FormData();
      fd.append("to", to);
      fd.append("subject", invSubject);
      fd.append("body", invBody);
      if (invExtraDriveIds.length) fd.append("extraDriveIds", JSON.stringify(invExtraDriveIds));
      invExtraFiles.forEach(f => fd.append("extraFiles", f));
      const res = await fetch(`${API}/api/invoices/${invoiceSendModal.invoiceId}/send`, {
        method: "POST",
        body: fd,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Send failed");

      await fetch(`${API}/api/orders/${id}/timeline`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "Invoice Sent", details: `Customer: ${to} | Invoice #${invoiceSendModal.invoiceNumber} | Attachments: ${data.attachments?.join(", ")}` }),
      });
      fetchOrder();
      fetchOrderInvoices();
      setInvoiceSendModal(null);
      setInvExtraDriveIds([]); setInvExtraFiles([]);
      setMessage(`✅ Invoice sent to ${to}${data.attachments?.length > 1 ? ` with ${data.attachments.length} attachments` : ""}`);
      const params = new URLSearchParams(location.search);
      const loadId = params.get("loadId");
      if (params.get("returnTo") === "billing" && loadId) {
        setTimeout(() => navigate(`/containers?billing=${loadId}`), 1200);
      }
      // From the To Invoice list → straight on to the next car on the same bill
      if (params.get("returnTo") === "to-invoice") {
        const next = toInvoiceNext();
        setMessage(`✅ Invoice sent to ${to}${next ? " — opening the next car…" : " — that was the last one on this bill"}`);
        setTimeout(() => navigate(next ? `/orders/${next}?invoice=1&returnTo=to-invoice` : "/to-invoice"), 1200);
      }
    } catch (e) {
      setMessage(`❌ Failed to send invoice: ${e.message}`);
    }
    setInvSending(false);
  };

  if (!order) return <p>Loading order...</p>;

  const statusStyle = (s) => {
    const map = {
      "New Order":         { bg:"rgba(107,114,128,0.18)", color:"var(--text-secondary)", border:"rgba(107,114,128,0.35)" },
      "Awaiting Pickup":   { bg:"rgba(217,119,6,0.18)",   color:"#fbbf24", border:"rgba(251,191,36,0.35)" },
      "Picked Up":         { bg:"rgba(37,99,235,0.18)",   color:"#60a5fa", border:"rgba(96,165,250,0.35)" },
      "Delivered": { bg:"rgba(124,58,237,0.18)",  color:"#a78bfa", border:"rgba(167,139,250,0.35)" },
      "Waiting to Sail":   { bg:"rgba(234,88,12,0.18)",   color:"#fb923c", border:"rgba(251,146,60,0.35)" },
      "Sailed":            { bg:"rgba(5,150,105,0.18)",   color:"#34d399", border:"rgba(52,211,153,0.35)" },
      "Arrived":           { bg:"rgba(8,145,178,0.18)",   color:"#22d3ee", border:"rgba(34,211,238,0.35)" },
      "Paid":              { bg:"rgba(22,163,74,0.18)",   color:"#4ade80", border:"rgba(74,222,128,0.35)" },
      "Completed":         { bg:"rgba(21,128,61,0.22)",   color:"#86efac", border:"rgba(134,239,172,0.35)" },
      "Problem / Hold":    { bg:"rgba(220,38,38,0.18)",   color:"#f87171", border:"rgba(248,113,113,0.35)" },
      "Canceled":          { bg:"rgba(75,85,99,0.25)",    color:"var(--text-secondary)", border:"rgba(156,163,175,0.4)" },
    };
    return map[s] || map["New Order"];
  };

  const invoiceTotal = invoiceItems.reduce(
    (sum, item) => sum + Number(item.amount || 0),
    0
  );

  const filteredVoyages = voyages.filter((v) => {
    const search = voyageSearch.toLowerCase();

    if (!search) return true;

    return (
      v.name.toLowerCase().includes(search) ||
      v.shippingLine.toLowerCase().includes(search)
    );
  });

  const sortedTimeline = [...(order.timeline || [])].sort(
    (a, b) => new Date(b.createdAt) - new Date(a.createdAt)
  );

  const timelineToShow = showFullTimeline
    ? sortedTimeline
    : sortedTimeline.slice(0, 3);

  const handleVoyageKeyDown = async (e) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setShowVoyageList(true);

      setHighlightedIndex((prev) =>
        Math.min(prev + 1, filteredVoyages.length - 1)
      );
    }

    if (e.key === "ArrowUp") {
      e.preventDefault();

      setHighlightedIndex((prev) =>
        Math.max(prev - 1, 0)
      );
    }

    if (e.key === "Enter") {
      e.preventDefault();

      if (filteredVoyages.length > 0) {
        await moveToVoyage(filteredVoyages[highlightedIndex]);
      } else {
        await createVoyageAndMove();
      }
    }
  };

  return (
    <div>
      {/* ── To Invoice list bar: where this car sits on its bill, and a way to move on ── */}
      {fromToInvoice && (() => {
        const q = readQueue();
        const left = (q?.ids || []).filter(x => String(x) !== String(id)).length;
        return (
          <div style={{ display:"flex", alignItems:"center", gap:12, flexWrap:"wrap", marginBottom:12, padding:"8px 14px",
            borderRadius:10, background:"rgba(37,99,235,0.08)", border:"1px solid rgba(37,99,235,0.3)", fontSize:13 }}>
            <button onClick={() => navigate("/to-invoice")}
              style={{ background:"none", border:"none", color:"#2563eb", fontWeight:700, cursor:"pointer", padding:0, fontSize:13 }}>
              ← To Invoice
            </button>
            <span style={{ color:"var(--text-secondary)" }}>
              {q?.label || "Invoicing"} · {left ? `${left} more after this one` : "last one on this bill"}
            </span>
            {left > 0 && (
              <button onClick={() => { const n = toInvoiceNext(); navigate(n ? `/orders/${n}?invoice=1&returnTo=to-invoice` : "/to-invoice"); }}
                style={{ marginLeft:"auto", padding:"4px 12px", borderRadius:7, border:"1px solid var(--border)", background:"transparent", color:"var(--text-primary)", cursor:"pointer", fontSize:12 }}>
                Skip to next →
              </button>
            )}
          </div>
        );
      })()}

      {/* ── Page Header ─────────────────────────────── */}
      <div className="page-header">
        <div>
          {order.notes && (
            <div style={{ display:"inline-flex", alignItems:"flex-start", gap:6, background:"#fefce8",
              border:"1px solid #fbbf24", borderRadius:8, padding:"6px 12px", marginBottom:8, maxWidth:520 }}>
              <span style={{ fontSize:15, flexShrink:0 }}>📝</span>
              <span style={{ fontSize:13, color:"#92400e", fontWeight:600, lineHeight:1.4, whiteSpace:"pre-wrap" }}>{order.notes}</span>
            </div>
          )}
          <h1 style={{ fontSize: 32, fontWeight: 800 }}>Order #{order.refNumber}</h1>
          <div style={{ display:"flex", alignItems:"center", gap:14, flexWrap:"wrap" }}>
            <p style={{ color: "var(--text-primary)", fontWeight: 500, margin:0, display:"flex", alignItems:"center", gap:8, flexWrap:"wrap" }}>
              {order.year} {order.make} {order.model} — {order.vin}
              {order.fuelType === "Electric" && <span style={{ fontSize:11, padding:"2px 7px", borderRadius:5, background:"rgba(52,211,153,0.15)", color:"#34d399", border:"1px solid rgba(52,211,153,0.3)", fontWeight:700 }}>⚡ Electric</span>}
              {order.fuelType === "Hybrid"   && <span style={{ fontSize:11, padding:"2px 7px", borderRadius:5, background:"rgba(251,191,36,0.15)", color:"#fbbf24", border:"1px solid rgba(251,191,36,0.3)", fontWeight:700 }}>🔋 Hybrid</span>}
            </p>
            {(order.holds || []).filter(h => !h.resolvedAt).map(h => (
              <span key={h._id} title={h.note} style={{
                display:"inline-flex", alignItems:"center", gap:6,
                background:"rgba(248,113,113,0.15)", color:"#f87171",
                border:"2px solid rgba(248,113,113,0.5)",
                fontWeight:900, fontSize:16, letterSpacing:"0.05em", textTransform:"uppercase",
                padding:"7px 16px", borderRadius:8, whiteSpace:"nowrap",
              }}>⚠ {h.holdType === "No Title" ? "No Title" : h.note}</span>
            ))}
            {order.dispatchMethod === "Self Dispatch" && (
              <span style={{
                display:"inline-flex", alignItems:"center", gap:6,
                background:"#d97706", color:"#fff", fontWeight:900,
                fontSize:15, letterSpacing:"0.08em", textTransform:"uppercase",
                padding:"7px 16px", borderRadius:8, border:"2px solid #b45309",
                whiteSpace:"nowrap",
              }}>🚛 Self Dispatch</span>
            )}
          </div>
          {order.voyageFolderName && (
            <div style={{ marginTop: "8px", display: "flex", alignItems: "center", gap: 10 }}>
              <p style={{ margin: 0 }}>
                <strong>Voyage:</strong> {order.shippingLine} / {order.voyageFolderName}
              </p>
              <button onClick={clearVoyage} style={{ padding: "5px 10px", borderRadius: 7, border: "none",
                background: "#991b1b", color: "white", cursor: "pointer", fontSize: 12 }}>
                Clear Voyage
              </button>
            </div>
          )}
        </div>
        <div style={{ display:"flex", flexDirection:"column", alignItems:"flex-end", gap:8 }}>
          {message && <span style={{ fontSize:12, color:"var(--text-muted)" }}>{message}</span>}
          {/* Big status badge — click to change */}
          <div style={{ position:"relative" }}>
            <select
              value={order.status}
              onChange={(e) => updateStatus(e.target.value)}
              style={{
                appearance:"none", WebkitAppearance:"none",
                padding:"12px 48px 12px 20px",
                borderRadius:14,
                fontWeight:900,
                fontSize:22,
                letterSpacing:"0.06em",
                textTransform:"uppercase",
                border:`2px solid ${statusStyle(order.status).border}`,
                background:statusStyle(order.status).bg,
                color:statusStyle(order.status).color,
                cursor:"pointer",
                minWidth:200,
              }}>
              <option>New Order</option>
              <option>Awaiting Pickup</option>
              <option>Picked Up</option>
              <option>Delivered</option>
              <option>Waiting to Sail</option>
              <option>Sailed</option>
              <option>Arrived</option>
              <option>Paid</option>
              <option>Completed</option>
              <option>Problem / Hold</option>
              <option>Canceled</option>
            </select>
            <span style={{ position:"absolute", right:14, top:"50%", transform:"translateY(-50%)",
              pointerEvents:"none", color:statusStyle(order.status).color, fontSize:14 }}>▼</span>
          </div>
          {(order.status === "Problem / Hold" || order.status === "Canceled") && (
            <textarea
              value={holdNote}
              onChange={e => setHoldNote(e.target.value)}
              onBlur={async e => {
                await fetch(`${API}/api/orders/${id}`, {
                  method: "PUT",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ holdNote: e.target.value }),
                });
                fetchOrder();
              }}
              placeholder={order.status === "Canceled" ? "Why was this canceled, and by whom?" : "Describe the issue…"}
              rows={2}
              style={{
                width: "100%", boxSizing: "border-box", marginTop: 6,
                padding: "8px 12px", borderRadius: 8, fontSize: 12,
                border: "1px solid rgba(248,113,113,0.4)",
                background: "rgba(220,38,38,0.08)", color: "#fca5a5",
                resize: "vertical", outline: "none",
              }}
            />
          )}
        </div>
      </div>

      {/* ── Port / shipping line check: order vs delivery terminal vs dock receipt vs booking ── */}
      {order.requestType !== "Container" && (() => {
        const normLine = (s) => lineFromText(s) || String(s || "").toUpperCase().trim();
        const bk = String(order.bookingNumber || "").toUpperCase();
        const dlvName = order.deliveryName || order.deliveryLocation || "";
        const dlv = portLineFromDelivery(dlvName, order.deliveryCity);
        const dr  = order.drIssued?.at ? order.drIssued : null;
        const sources = [
          { key: "order",    label: "Order",             pol: String(order.pol || "").toUpperCase(), line: normLine(order.shippingLine) },
          { key: "delivery", label: "Delivery terminal", pol: dlv.pol, line: dlv.line, note: dlvName },
          ...(dr ? [{ key: "dr", label: "Dock receipt", pol: String(dr.pol || "").toUpperCase(), line: normLine(dr.line),
                      note: `${dr.terminal || ""}${dr.at ? ` · issued ${new Date(dr.at).toLocaleDateString("en-US")}` : ""}` }] : []),
          { key: "booking",  label: "Booking #",         pol: "", line: /^SLS/.test(bk) ? "SALLAUM" : /^S3/.test(bk) ? "ACL" : "", note: order.bookingNumber || "" },
        ];
        const pols  = [...new Set(sources.map(s => s.pol).filter(Boolean))];
        const lines = [...new Set(sources.map(s => s.line).filter(Boolean))];
        if (pols.length <= 1 && lines.length <= 1) return null;

        // The value most sources agree on, ignoring the order itself
        const majority = (field) => {
          const c = {};
          for (const s of sources) if (s.key !== "order" && s[field]) c[s[field]] = (c[s[field]] || 0) + 1;
          return Object.entries(c).sort((a, b) => b[1] - a[1])[0]?.[0] || "";
        };
        const fixPol = majority("pol"), fixLine = majority("line");
        const odd = (s, field) => s[field] && ((field === "pol" ? pols : lines).length > 1) && s[field] !== (field === "pol" ? fixPol : fixLine);
        const applyFix = async (pol, line) => {
          const body = {};
          if (pol && pol !== String(order.pol || "").toUpperCase()) body.pol = pol;
          if (line && line !== normLine(order.shippingLine)) body.shippingLine = line;
          if (!Object.keys(body).length) return;
          const res = await fetch(`${API}/api/orders/${id}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) { setMessage(data.error || "Couldn't update the order"); return; }
          setOrder(data);
          setMessage(`✅ Order set to ${[body.pol, body.shippingLine].filter(Boolean).join(" · ")}`);
        };
        const orderOff = odd(sources[0], "pol") || odd(sources[0], "line");
        return (
          <div style={{ marginBottom:16, borderRadius:10, border:"1px solid rgba(245,158,11,0.45)",
            background:"rgba(245,158,11,0.08)", padding:"12px 16px", fontSize:13 }}>
            <div style={{ fontWeight:700, color:"#d97706", marginBottom:6 }}>
              ⚠ Port / shipping line mismatch{pols.length > 1 ? ` — port: ${pols.join(" vs ")}` : ""}{lines.length > 1 ? ` — line: ${lines.join(" vs ")}` : ""}
            </div>
            <table style={{ borderCollapse:"collapse", fontSize:12 }}>
              <tbody>
                {sources.map(s => (
                  <tr key={s.key}>
                    <td style={{ padding:"2px 12px 2px 0", color:"var(--text-secondary)", whiteSpace:"nowrap" }}>{s.label}</td>
                    <td style={{ padding:"2px 12px 2px 0", fontWeight:600, color: odd(s, "pol") ? "#dc2626" : "var(--text-primary)" }}>{s.pol || "—"}</td>
                    <td style={{ padding:"2px 12px 2px 0", fontWeight:600, color: odd(s, "line") ? "#dc2626" : "var(--text-primary)" }}>{s.line || "—"}</td>
                    <td style={{ padding:"2px 0", color:"var(--text-muted)" }}>{s.note || ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!dr && <div style={{ marginTop:6, color:"var(--text-muted)", fontSize:11 }}>No dock receipt generated in the app yet — it'll be checked once one is.</div>}
            {orderOff && (fixPol || fixLine) && (
              <button onClick={() => applyFix(fixPol, fixLine)}
                style={{ marginTop:8, padding:"5px 12px", borderRadius:6, border:"none", background:"#d97706", color:"#fff", fontWeight:600, fontSize:12, cursor:"pointer" }}>
                Set order to {[fixPol, fixLine].filter(Boolean).join(" · ")}
              </button>
            )}
          </div>
        );
      })()}

      {/* ── Problem / Hold overlay — independent of order.status ─────── */}
      {(() => {
        const activeHolds   = (order.holds || []).filter(h => !h.resolvedAt);
        const resolvedHolds = (order.holds || []).filter(h => h.resolvedAt);
        if (!activeHolds.length && !addingHold && !resolvedHolds.length) return null;
        return (
          <div style={{ marginBottom:16, borderRadius:10, border:"1px solid rgba(248,113,113,0.35)",
            background:"rgba(248,113,113,0.06)", padding:"12px 16px" }}>
            <div style={{ display:"flex", alignItems:"center", justifyContent:"space-between", marginBottom: activeHolds.length || resolvedHolds.length ? 8 : 0 }}>
              <span style={{ fontSize:12, fontWeight:800, color:"#f87171", textTransform:"uppercase", letterSpacing:"0.05em" }}>
                ⚠ Problem / Hold
              </span>
              {!addingHold && (
                <button onClick={() => setAddingHold(true)}
                  style={{ padding:"4px 12px", borderRadius:6, border:"1px solid rgba(248,113,113,0.4)",
                    background:"none", color:"#f87171", cursor:"pointer", fontSize:11, fontWeight:600 }}>
                  + Add Problem/Hold
                </button>
              )}
            </div>
            {activeHolds.map(h => (
              <div key={h._id} style={{ display:"flex", alignItems:"flex-start", justifyContent:"space-between",
                gap:10, padding:"6px 0", borderTop:"1px solid rgba(248,113,113,0.15)" }}>
                <div>
                  <div style={{ fontSize:13, color:"var(--text-primary)", fontWeight:600 }}>{h.note}</div>
                  <div style={{ fontSize:11, color:"var(--text-muted)" }}>
                    Opened {new Date(h.createdAt).toLocaleDateString("en-US",{month:"short",day:"numeric",year:"numeric"})}
                  </div>
                </div>
                {/sublot.*confirm title/i.test(h.note) ? (
                  <div style={{ display:"flex", flexDirection:"column", gap:4 }}>
                    {["Title Picked Up", "Title Will Be Mailed"].map(opt => (
                      <button key={opt} onClick={() => resolveHold(h._id, opt)}
                        disabled={resolvingHold === h._id}
                        style={{ padding:"4px 10px", borderRadius:6, border:"1px solid rgba(52,211,153,0.4)",
                          background:"none", color:"#34d399", cursor:"pointer", fontSize:11, fontWeight:600,
                          opacity: resolvingHold === h._id ? 0.5 : 1, whiteSpace:"nowrap" }}>
                        {resolvingHold === h._id ? "…" : `✓ ${opt}`}
                      </button>
                    ))}
                  </div>
                ) : (
                  <button onClick={() => resolveHold(h._id)} disabled={resolvingHold === h._id}
                    style={{ padding:"4px 10px", borderRadius:6, border:"1px solid rgba(52,211,153,0.4)",
                      background:"none", color:"#34d399", cursor:"pointer", fontSize:11, fontWeight:600,
                      opacity: resolvingHold === h._id ? 0.5 : 1, whiteSpace:"nowrap" }}>
                    {resolvingHold === h._id ? "Resolving…" : "✓ Resolve"}
                  </button>
                )}
              </div>
            ))}
            {resolvedHolds.length > 0 && (
              <details style={{ marginTop:6 }}>
                <summary style={{ fontSize:11, color:"var(--text-muted)", cursor:"pointer" }}>
                  {resolvedHolds.length} resolved
                </summary>
                {resolvedHolds.map(h => (
                  <div key={h._id} style={{ display:"flex", alignItems:"center", gap:8, fontSize:12, color:"var(--text-muted)", padding:"4px 0 4px 4px" }}>
                    <span style={{ flex:1 }}>
                      {h.note} — {new Date(h.createdAt).toLocaleDateString("en-US",{month:"short",day:"numeric"})} → resolved{" "}
                      {new Date(h.resolvedAt).toLocaleDateString("en-US",{month:"short",day:"numeric",year:"numeric"})}
                    </span>
                    <button onClick={() => changeHold(h._id, "reopen")} disabled={resolvingHold === h._id}
                      title="Undo resolve — put this problem back as open"
                      style={{ padding:"2px 8px", borderRadius:6, border:"1px solid rgba(248,113,113,0.4)",
                        background:"none", color:"#f87171", cursor:"pointer", fontSize:11, fontWeight:600, whiteSpace:"nowrap" }}>
                      ↺ Undo Resolve
                    </button>
                    <button onClick={() => changeHold(h._id, "delete")} disabled={resolvingHold === h._id}
                      title="Delete this entry"
                      style={{ padding:"2px 8px", borderRadius:6, border:"1px solid var(--border)",
                        background:"none", color:"var(--text-muted)", cursor:"pointer", fontSize:11, whiteSpace:"nowrap" }}>
                      ✕ Delete
                    </button>
                  </div>
                ))}
              </details>
            )}
            {addingHold && (
              <div style={{ marginTop:8, display:"flex", gap:8, alignItems:"flex-start" }}>
                <textarea value={newHoldNote} onChange={e => setNewHoldNote(e.target.value)}
                  placeholder="Describe the issue…" rows={2} autoFocus
                  style={{ flex:1, padding:"8px 10px", borderRadius:7, fontSize:12,
                    border:"1px solid rgba(248,113,113,0.4)", background:"var(--bg-panel)",
                    color:"var(--text-primary)", resize:"vertical" }} />
                <div style={{ display:"flex", flexDirection:"column", gap:6 }}>
                  <button onClick={addHold} disabled={holdSaving || !newHoldNote.trim()}
                    style={{ padding:"6px 14px", borderRadius:7, border:"none", background:"#dc2626",
                      color:"#fff", cursor:"pointer", fontSize:12, fontWeight:700, opacity: holdSaving?0.6:1 }}>
                    {holdSaving ? "Saving…" : "Add"}
                  </button>
                  <button onClick={() => { setAddingHold(false); setNewHoldNote(""); }}
                    style={{ padding:"6px 14px", borderRadius:7, border:"1px solid var(--border)",
                      background:"none", color:"var(--text-secondary)", cursor:"pointer", fontSize:12 }}>
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </div>
        );
      })()}

      {/* ── Action Buttons ───────────────────────────── */}
      {(() => {
        const drSentEntry     = [...(order.timeline||[])].reverse().find(t => t.action === "DR Sent");
        const invSentEntry    = [...(order.timeline||[])].reverse().find(t => t.action === "Invoice Sent");
        const sentBadge = (entry, label) => entry ? (
          <span style={{ fontSize:11, color:"#34d399", background:"rgba(52,211,153,0.1)", border:"1px solid rgba(52,211,153,0.3)", borderRadius:6, padding:"3px 8px", whiteSpace:"nowrap" }}>
            ✅ {label} {new Date(entry.createdAt).toLocaleDateString("en-US",{month:"short",day:"numeric"})}
          </span>
        ) : null;
        // Paid date = the last payment recorded on the order's invoices (or when it was marked paid)
        const lastPaid = orderInvoices.length && orderInvoices.every(i => i.status === "paid")
          ? orderInvoices.map(invPaidDate).filter(Boolean).sort((a, b) => b - a)[0] : null;
        return (
          <div style={{ display:"flex", gap:8, marginBottom:6, flexWrap:"wrap", alignItems:"center" }}>
            {sentBadge(drSentEntry, "DR Sent")}
            {sentBadge(invSentEntry, "Invoice Sent")}
            {lastPaid && sentBadge({ createdAt: lastPaid }, "Invoice Paid")}
          </div>
        );
      })()}
      {/* ── Invoiced Amount chip ─────────────────────────────────────────── */}
      {orderInvoices.length > 0 && (() => {
        const invoicedTotal = orderInvoices.reduce((s, i) => s + Number(i.total || 0), 0);
        const paidTotal     = orderInvoices.filter(i => i.status === "paid").reduce((s, i) => s + Number(i.total || 0), 0);
        const allPaid       = orderInvoices.every(i => i.status === "paid");
        const anyPaid       = paidTotal > 0;
        const fmt = v => "$" + Number(v).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        return (
          <div style={{ display:"flex", alignItems:"center", gap:10, marginBottom:10, flexWrap:"wrap" }}>
            <div style={{ display:"flex", alignItems:"center", gap:8, background: allPaid ? "rgba(5,150,105,0.12)" : "rgba(37,99,235,0.1)", border:`1px solid ${allPaid ? "#059669" : "#3b82f6"}`, borderRadius:10, padding:"7px 16px" }}>
              <span style={{ fontSize:12, color:"var(--text-secondary)", fontWeight:600, textTransform:"uppercase", letterSpacing:".05em" }}>Invoiced</span>
              <span style={{ fontSize:20, fontWeight:800, color: allPaid ? "#34d399" : "#60a5fa", fontVariantNumeric:"tabular-nums" }}>{fmt(invoicedTotal)}</span>
              {anyPaid && !allPaid && (
                <span style={{ fontSize:12, color:"#34d399", fontWeight:600 }}>· {fmt(paidTotal)} paid</span>
              )}
              {allPaid && (() => {
                const paidOn = orderInvoices.map(invPaidDate).filter(Boolean).sort((a, b) => b - a)[0];
                return <span style={{ fontSize:12, color:"#34d399", fontWeight:700 }}>
                  ✓ PAID{paidOn ? ` ${paidOn.toLocaleDateString("en-US", { month:"short", day:"numeric", year:"numeric" })}` : ""}
                </span>;
              })()}
            </div>
            {(order.voyage || order.arrivalDate) && (
              <div style={{ display:"flex", alignItems:"center", gap:10, background:"rgba(107,114,128,0.08)", border:"1px solid var(--border)", borderRadius:10, padding:"7px 16px" }}>
                {order.voyage && (
                  <span style={{ fontSize:13, color:"var(--text-primary)", fontWeight:700 }}>{order.vessel ? `${order.vessel} · ` : ""}{order.voyage}</span>
                )}
                {order.sailDate && (
                  <span style={{ fontSize:12, color:"var(--text-secondary)" }}>⛵ {new Date(order.sailDate).toLocaleDateString("en-US",{month:"short",day:"numeric"})}</span>
                )}
                {order.arrivalDate && (
                  <span style={{ fontSize:12, color:"#34d399", fontWeight:600 }}>ETA {new Date(order.arrivalDate).toLocaleDateString("en-US",{month:"short",day:"numeric"})}</span>
                )}
              </div>
            )}
          </div>
        );
      })()}
      <div style={{ display: "flex", gap: "10px", marginBottom: orderInvoices.length > 0 ? 10 : "20px", flexWrap: "wrap" }}>
        <button onClick={openEdit} style={{ padding: "10px 14px", borderRadius: "10px", border: "none",
            background: "#7c3aed", color: "white", cursor: "pointer", fontSize: "13px" }}>
          ✏️ Edit Order
        </button>
        {!(order.holds || []).some(h => !h.resolvedAt) && (
          <button onClick={() => setAddingHold(true)} style={{ padding: "10px 14px", borderRadius: "10px",
              border: "1px solid rgba(248,113,113,0.5)", background: "none", color: "#f87171", cursor: "pointer", fontSize: "13px" }}>
            ⚠ Add Problem/Hold
          </button>
        )}
        <button onClick={() => openDrPreview()} style={{ padding: "10px 14px", borderRadius: "10px",
            border: "none", background: "#059669", color: "white", cursor: "pointer", fontSize: "13px" }}>
          Generate Dock Receipt
        </button>
        <button onClick={() => navigate(`/orders/${id}/aes`)} style={{ padding: "10px 14px", borderRadius: "10px",
            border: "none", background: "#0369a1", color: "white", cursor: "pointer", fontSize: "13px" }}>
          {order.aesItn ? "AES ITN ✓" : (order.aesFiling && order.aesFiling.status === "handed_off") ? "AES — awaiting ITN" : "File AES"}
        </button>
        <CdListingButton api={API} orderId={id} onMessage={setMessage} />
        <button onClick={async () => {
          const base = drPayload || order;
          const ymm = base.vehicleYearMakeModel || `${base.year||""} ${base.make||""} ${base.model||""}`.trim();
          const vin = base.vin || order.vin || "";
          const pdfName = `${order.refNumber||"dock-receipt"} DR.pdf`;
          // Auto-generate DR silently if not yet cached
          let b64 = lastDrBase64;
          if (!b64) {
            try {
              setMessage("Generating DR…");
              const payload = {
                ...base,
                referenceNumber: base.refNumber || base.referenceNumber,
                vehicleYearMakeModel: base.vehicleYearMakeModel || `${base.year||""} ${base.make||""} ${base.model||""}`.trim(),
                portOfLoading: base.pol || base.portOfLoading || "",
                portOfDischarge: base.pod || base.portOfDischarge || "",
                weightKgs: drWeightOverride || base.weightKgs || "",
              };
              const res = await fetch(`${API}/generate-pdf`, {
                method: "POST", headers: { "Content-Type": "application/json" },
                body: JSON.stringify(payload),
              });
              if (!res.ok) throw new Error("DR generation failed");
              const buf = await res.arrayBuffer();
              b64 = btoa(String.fromCharCode(...new Uint8Array(buf)));
              setLastDrBase64(b64);
              setMessage("");
            } catch(e) {
              setMessage("❌ Could not generate DR: " + e.message);
              return;
            }
          }
          setDrSendModal({ pdfBase64: b64, pdfName });
          let freshEmail2 = order.customerEmail || "";
          if (order.customerName) {
            try {
              const cRes2 = await fetch(`${API}/api/customers?search=${encodeURIComponent(order.customerName)}`);
              const cData2 = await cRes2.json();
              const match2 = (Array.isArray(cData2) ? cData2 : (cData2.customers || []))
                .find(c => (c.companyName||"").toLowerCase() === (order.customerName||"").toLowerCase());
              if (match2?.email) freshEmail2 = match2.email;
            } catch {}
          }
          setDrSendTo(freshEmail2);
          setDrSendTrucker("");
          prefillDrTrucker();
          setDrSendSubject(`${(order.refNumber || "").replace(/^DDG-/i, "")} Dock Receipt ${ymm} VIN: ${vin.slice(-6)}`);
          setDrSendBody(`Please find your Dock Receipt attached.\n\nVIN: ${vin}\nVessel: ${base.vessel||""} | Voyage: ${base.voyage||""}\nPort of Loading: ${base.pol||base.portOfLoading||""}\n\nRegards,\nDor Ldor Global`);
          // Sallaum non-runner/forklift/no-title notify
          const cond2 = (order.condition || "").toLowerCase();
          const titleStat2 = (order.titleStatus || "").toLowerCase();
          const isSallaum2 = (order.shippingLine || "").toUpperCase().includes("SALLAUM");
          const isNoTitle2 = titleStat2 === "no title";
          const isTartan2  = isSallaum2 && /baltimore/i.test(`${order.pol || ""} ${order.deliveryLocation || ""}`);
          if (isSallaum2 && (cond2 === "nonrunner" || cond2 === "forklift" || isNoTitle2)) {
            const booking2 = order.bookingNumber || "";
            const isForklift2 = cond2 === "forklift";
            const isNonrunner2 = cond2 === "nonrunner";
            if (isNoTitle2 && isTartan2) {
              // Baltimore no-title → direct to port via BCC
              setTartanSubject(`NO TITLE - ${vin.slice(-6)}`);
              setTartanBody(`Please allow the driver to drop off the ${ymm} VIN: ${vin}\nwithout the title. \nWe acknowledge the driver is responsible for the fee.\n\n--\nRegards,\n\nEli Levy\n9172003998\nDorLdorGlobal@gmail.com`);
              setTartanNoTitle(true);
              if (isForklift2 || isNonrunner2) {
                const condLabel2 = isForklift2 ? "Forklift" : "Nonrunner";
                setSallaumNotifySubject(`${booking2} ${ymm} ${vin.slice(-6)} ${condLabel2.toUpperCase()}`);
                setSallaumNotifyBody(`Please update to ${condLabel2}.`);
                setSallaumNotify(true);
              }
            } else if ((isForklift2 || isNonrunner2) && isNoTitle2) {
              // Both — open condition modal first, queue no-title after
              const condLabel2 = isForklift2 ? "Forklift" : "Nonrunner";
              setSallaumNotifySubject(`${booking2} ${ymm} ${vin.slice(-6)} ${condLabel2.toUpperCase()}`);
              setSallaumNotifyBody(`Please update to ${condLabel2}.`);
              setSallaumNotify(true);
              setSallaumPendingNoTitle({ booking: booking2, ymm, vin });
            } else if (isNoTitle2) {
              setSallaumNotifySubject(`${booking2} ${ymm} VIN: ${vin.slice(-6)} NO TITLE`);
              setSallaumNotifyBody(`Please approve no title delivery for this unit.`);
              setSallaumNotify(true);
            } else {
              const condLabel2 = isForklift2 ? "Forklift" : "Nonrunner";
              setSallaumNotifySubject(`${booking2} ${ymm} ${vin.slice(-6)} ${condLabel2.toUpperCase()}`);
              setSallaumNotifyBody(`Please update to ${condLabel2}.`);
              setSallaumNotify(true);
            }
          }
          // ACL + No Title → Grimaldi email with ACL's port-specific no-title form
          if (isNoTitle2 && /\b(ACL|GRIMALDI)\b/i.test(order.shippingLine || "")) {
            openAclNoTitle({ booking: order.bookingNumber || "", ymm, vin });
          }
        }} style={{ padding:"10px 14px", borderRadius:"10px", border:"none", background:"#2563eb", color:"white", cursor:"pointer", fontSize:"13px" }}>
          ✉️ Send DR
        </button>
        <button onClick={openTextOfficeModal} style={{ padding:"10px 14px", borderRadius:"10px", border:"none", background:"#7c3aed", color:"white", cursor:"pointer", fontSize:"13px" }}>
          📱 Text Office
        </button>
        {order.requestType === "Container" && (
          <button onClick={openWarehouseEmail} style={{ padding:"10px 14px", borderRadius:"10px", border:"none", background:"#c2410c", color:"white", cursor:"pointer", fontSize:"13px" }}>
            🏭 Email Warehouse
          </button>
        )}
      </div>

      {/* ── Invoice Status Bar ───────────────────────── */}
      {orderInvoices.length > 0 && (
        <div style={{ display: "flex", gap: 8, marginBottom: 20, flexWrap: "wrap" }}>
          {orderInvoices.map(inv => {
            const statusClr = inv.status === "paid" ? "#34d399" : inv.status === "sent" ? "#60a5fa" : "var(--text-secondary)";
            const statusBg  = inv.status === "paid" ? "rgba(5,150,105,0.12)" : inv.status === "sent" ? "rgba(37,99,235,0.12)" : "rgba(107,114,128,0.12)";

            // Build current sell total from order charges to detect mismatch
            const curTow      = Number(charges.towingCharge || 0);
            const curExtraTows = (charges.extraTows || []).reduce((s,t) => s + Number(t.amount||0), 0);
            const curOcn  = Number(charges.oceanFreight || 0);
            const curFees = feeRows.reduce((s,[k]) => s + Number(charges[k]||0), 0);
            const curDisc = Number(charges.discount || 0);
            const curDriver = (charges.driverFees || []).reduce((s,f) => s + driverFeeSell(f), 0);
            const curSell = curTow + curExtraTows + curOcn + curFees + curDriver + curDisc;
            const invTotal = Number(inv.total || 0);
            const outOfSync = inv.status !== "paid" && Math.abs(curSell - invTotal) >= 0.01;

            const syncInvoice = async () => {
              const items = [];
              if (curTow > 0) {
                const isSelfDispatch = (order.dispatchMethod || "") === "Self Dispatch";
                const towRoute = isSelfDispatch
                  ? "Self Dispatch"
                  : order.pickupLocation && order.deliveryLocation
                    ? `${order.pickupLocation} → ${order.deliveryLocation}`
                    : order.pickupLocation || order.deliveryLocation || "";
                const towDesc = ["Towing", towRoute].filter(Boolean).join(" — ");
                items.push({ description: towDesc, amount: String(curTow) });
              }
              if (curOcn > 0) {
                const ocnCat = charges.oceanCategory ? `Cat. ${charges.oceanCategory}` : "Cat. 1";
                const ocnDesc = ["Ocean Freight", order.pol && order.pod ? `${order.pol} → ${order.pod}` : "", ocnCat].filter(Boolean).join(" — ");
                items.push({ description: ocnDesc, amount: String(curOcn) });
              }
              feeRows.forEach(([key, label]) => {
                if (Number(charges[key]||0) > 0) {
                  const desc = charges[key+"Desc"] ? `${label} — ${charges[key+"Desc"]}` : label;
                  items.push({ description: desc, amount: String(charges[key]) });
                }
              });
              items.push(...driverFeeInvoiceItems(charges));
              if (curDisc && Number(curDisc) !== 0)
                items.push({ description: charges.discountDesc || "Discount", amount: String(curDisc) });

              const total = items.reduce((s,i) => s + Number(i.amount||0), 0);
              await fetch(`${API}/api/invoices/${inv._id}`, {
                method: "PUT",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ items, subtotal: total, total }),
              });
              fetchOrderInvoices();
              setMessage(`✅ Invoice ${inv.invoiceNumber} synced to $${total.toFixed(2)}`);
            };

            return (
              <div key={inv._id} style={{
                display: "flex", alignItems: "center", gap: 10, padding: "8px 14px",
                borderRadius: 10, border: `1px solid ${outOfSync ? "#f59e0b66" : statusClr+"44"}`,
                background: outOfSync ? "rgba(251,191,36,0.07)" : statusBg, fontSize: 12,
                flexWrap: "wrap",
              }}>
                <span style={{ fontWeight: 700, fontFamily: "monospace", color: "var(--accent)" }}>
                  {inv.invoiceNumber}
                </span>
                <span style={{ color: "var(--text-muted)" }}>
                  ${invTotal.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </span>
                {outOfSync && (
                  <span style={{ fontSize: 10, color: "#f59e0b", fontWeight: 600 }}>
                    ⚠ order total ${curSell.toFixed(2)}
                  </span>
                )}
                <button onClick={() => setInvStatusPopup({ inv })}
                  title="Click to change status"
                  style={{ fontWeight: 700, color: statusClr, textTransform: "uppercase", fontSize: 11,
                    background: statusBg, border: `1px solid ${statusClr}55`, borderRadius: 5,
                    padding: "2px 8px", cursor: "pointer" }}>
                  {inv.status} ▾
                </button>
                <button onClick={() => window.open(authUrl(`/api/invoices/${inv._id}/pdf`), "_blank")}
                  style={{ fontSize: 11, padding: "2px 8px", borderRadius: 5, border: "1px solid var(--border)",
                    background: "var(--bg-panel)", color: "var(--text-secondary)", cursor: "pointer" }}>
                  PDF
                </button>
                {outOfSync && (
                  <button onClick={syncInvoice}
                    style={{ fontSize: 11, padding: "2px 10px", borderRadius: 5, border: "none",
                      background: "rgba(251,191,36,0.25)", color: "#f59e0b", cursor: "pointer", fontWeight: 700 }}>
                    ⚡ Sync to ${curSell.toFixed(2)}
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* ── Floating sticky bar (appears when cards scroll off screen) ── */}
      {stickyVisible && order && (
        <div style={{
          position: "fixed", top: 0, left: 0, right: 0, zIndex: 200,
          background: "var(--bg-elevated)", borderBottom: "1px solid var(--border)",
          padding: "8px 24px", display: "flex", alignItems: "center", gap: 24,
          boxShadow: "0 2px 12px rgba(0,0,0,0.3)", flexWrap: "wrap",
        }}>
          <span style={{ fontWeight: 700, color: "var(--accent)", fontSize: 13 }}>#{order.refNumber}</span>
          <span style={{ fontFamily: "monospace", fontSize: 12, color: "var(--text-secondary)" }}>{order.vin}</span>
          <span style={{ fontWeight: 600, fontSize: 13, color: "var(--text-primary)", display:"flex", alignItems:"center", gap:6 }}>
            {[order.year, order.make, order.model].filter(Boolean).join(" ")}
            {order.fuelType === "Electric" && <span style={{ fontSize:10, padding:"1px 5px", borderRadius:4, background:"rgba(52,211,153,0.15)", color:"#34d399", border:"1px solid rgba(52,211,153,0.3)", fontWeight:700 }}>⚡ EV</span>}
            {order.fuelType === "Hybrid"   && <span style={{ fontSize:10, padding:"1px 5px", borderRadius:4, background:"rgba(251,191,36,0.15)", color:"#fbbf24", border:"1px solid rgba(251,191,36,0.3)", fontWeight:700 }}>🔋 HYB</span>}
          </span>
          {order.customerName && <span style={{ fontSize: 12, color: "var(--text-muted)" }}>{order.customerName}</span>}
          {order.lotNumber && <span style={{ fontSize: 11, color: "var(--text-muted)" }}>LOT# {order.lotNumber}</span>}
          {order.requestType && <span style={{ fontSize: 11, fontWeight: 700, color: "var(--text-secondary)", background: "var(--bg-panel)", padding: "2px 8px", borderRadius: 6 }}>{order.requestType}</span>}
        </div>
      )}

      {/* ── Dashboard Cards ──────────────────────────── */}
      <div className="dashboard-grid" ref={dashGridRef}>
        <div className="dashboard-card" onClick={() => setCardPopup({ card: "customer", form: { customerName: order.customerName || "", customerPhone: order.customerPhone || "", customerEmail: order.customerEmail || "" } })}
          style={{ cursor: "pointer" }} title="Click to edit">
          <span>Customer</span>
          <strong className="small">{order.customerName || "—"}</strong>
          {(() => {
            const c = customerRecord || {};
            const contact  = order.contactName || c.contactName;
            const phone    = order.customerPhone || c.phone;
            const email    = order.customerEmail || c.email;
            const cityLine = [c.city, [c.state, c.postalCode].filter(Boolean).join(" ")].filter(Boolean).join(", ");
            const line = { fontSize: 12, color: "var(--text-secondary)", lineHeight: 1.45, overflowWrap: "anywhere" };
            return (
              <div style={{ marginTop: 6 }}>
                {contact     && <div style={line}>{contact}</div>}
                {c.address   && <div style={line}>{c.address}</div>}
                {cityLine    && <div style={line}>{cityLine}</div>}
                {c.country   && <div style={line}>{c.country}</div>}
                {phone       && <div style={{ ...line, marginTop: 4 }}>📞 {phone}</div>}
                {email       && <div style={line}>✉️ {email}</div>}
              </div>
            );
          })()}
        </div>
        <div className="dashboard-card" onClick={() => setCardPopup({ card: "requestDate", form: { createdAt: order.createdAt ? new Date(order.createdAt).toISOString().slice(0,16) : "" } })}
          style={{ cursor: "pointer" }} title="Click to edit">
          <span>Request Date</span>
          <strong className="small">{order.createdAt ? new Date(order.createdAt).toLocaleString() : "—"}</strong>
        </div>
        <div className="dashboard-card" onClick={() => setCardPopup({ card: "vin", form: { vin: order.vin || "", lotNumber: order.lotNumber || "", pin: order.pin || "", buyerNumber: order.buyerNumber || "", buyerName: order.buyerName || "", titleNumber: order.titleNumber || "", titleState: order.titleState || "" } })}
          style={{ cursor: "pointer" }} title="Click to edit">
          <span>VIN / Chassis</span>
          <strong className="small" style={{ fontFamily: "monospace", letterSpacing: "0.04em" }}>
            {order.vin || "—"}
          </strong>
          <div style={{ marginTop: 6, display: "flex", gap: 10, flexWrap: "wrap" }}>
            <span style={{ fontSize: 11, color: "var(--text-muted)" }}>
              Lot# <strong style={{ color: "var(--text-secondary)" }}>{order.lotNumber || "—"}</strong>
            </span>
            <span style={{ fontSize: 11, color: "var(--text-muted)" }}>
              PIN <strong style={{ color: order.pin ? "#fbbf24" : "var(--text-muted)" }}>{order.pin || "—"}</strong>
            </span>
            {order.buyerNumber && (
              <span style={{ fontSize: 11, color: "var(--text-muted)" }}>
                Buyer# <strong style={{ color: "var(--text-secondary)" }}>{order.buyerNumber}</strong>
              </span>
            )}
            {order.titleNumber && (
              <span style={{ fontSize: 11, color: "var(--text-muted)" }}>
                Title# <strong style={{ color: "var(--text-secondary)" }}>{order.titleNumber}{order.titleState ? ` (${order.titleState})` : ""}</strong>
              </span>
            )}
          </div>
        </div>
        {/* Sailed Workflow — replaces status card */}
        <div className="dashboard-card" style={{ cursor:"default", gridColumn:"span 2" }}>
          <span style={{ marginBottom:8, display:"block" }}>Sailed Workflow</span>
          <div style={{ display:"flex", alignItems:"center", gap:8, flexWrap:"wrap" }}>
            <div ref={voyageContainerRef} style={{ position:"relative", flex:1, minWidth:220 }}>
              <input
                placeholder="Search voyage or type new name..."
                value={voyageSearch}
                onFocus={() => setShowVoyageList(true)}
                onChange={(e) => { setVoyageSearch(e.target.value); setHighlightedIndex(0); setShowVoyageList(true); }}
                onKeyDown={handleVoyageKeyDown}
                style={{ width:"100%", padding:"8px 36px 8px 10px", borderRadius:8, boxSizing:"border-box", fontSize:13 }}
              />
              <button type="button" onClick={() => setShowVoyageList(!showVoyageList)}
                style={{ position:"absolute", right:4, top:4, height:28, width:28,
                  background:"var(--bg-panel)", borderRadius:6, cursor:"pointer", padding:0, fontSize:11 }}>▼</button>
              {showVoyageList && (
                <div style={{ position:"absolute", zIndex:20, top:40, left:0, right:0,
                  maxHeight:200, overflow:"auto", border:"1px solid var(--border)",
                  borderRadius:10, background:"var(--bg-elevated)", boxShadow:"var(--shadow-lg)" }}>
                  {filteredVoyages.map((v, index) => (
                    <div key={v.id} onMouseDown={() => moveToVoyage(v)}
                      style={{ padding:"9px 12px", cursor:"pointer",
                        borderBottom:"1px solid var(--border-muted)",
                        background: index === highlightedIndex ? "var(--accent-dim)" : "transparent",
                        color:"var(--text-primary)" }}>
                      <strong>{v.name}</strong>
                      <span style={{ marginLeft:8, color:"var(--text-muted)", fontSize:12 }}>{v.shippingLine}</span>
                    </div>
                  ))}
                  {filteredVoyages.length === 0 && (
                    <div style={{ padding:14, color:"var(--text-muted)", fontSize:13 }}>No voyage found.</div>
                  )}
                </div>
              )}
            </div>
            <button onClick={createVoyageAndMove}
              style={{ padding:"8px 12px", borderRadius:8, border:"none",
                background:"var(--bg-elevated)", color:"white", cursor:"pointer", fontSize:12, whiteSpace:"nowrap" }}>
              + New Voyage
            </button>
          </div>
        </div>
        <div className="dashboard-card" onClick={() => setCardPopup({ card: "orderType", form: { requestType: order.requestType || "RORO" } })}
          style={{ cursor: "pointer" }} title="Click to edit">
          <span>Order Type</span>
          <strong>{order.requestType || "—"}</strong>
        </div>
      </div>

      {/* ── Container Load Banner ─────────────────── */}
      {containerLoad && (
        <div style={{ display:"flex", alignItems:"center", gap:14, padding:"10px 18px",
          background:"rgba(37,99,235,0.1)", border:"1px solid rgba(37,99,235,0.35)",
          borderRadius:10, marginBottom:16, flexWrap:"wrap" }}>
          <span style={{ fontSize:18 }}>📦</span>
          <div style={{ flex:1, minWidth:0 }}>
            <div style={{ fontWeight:700, fontSize:13, color:"#60a5fa" }}>
              In Container Load: {containerLoad.name}
            </div>
            <div style={{ fontSize:11, color:"var(--text-secondary)", marginTop:2, display:"flex", gap:12, flexWrap:"wrap" }}>
              {containerLoad.bookingNumber && <span>Booking: <strong>{containerLoad.bookingNumber}</strong></span>}
              {containerLoad.containerNumber && <span>CTR: <strong>{containerLoad.containerNumber}</strong></span>}
              {containerLoad.vessel && <span>Vessel: <strong>{containerLoad.vessel}</strong></span>}
              {containerLoad.pol && containerLoad.pod && <span>{containerLoad.pol} → {containerLoad.pod}</span>}
              {containerLoad.status && <span style={{ fontWeight:600, color:"#a78bfa" }}>{containerLoad.status}</span>}
            </div>
          </div>
          <a href={`/containers?load=${containerLoad._id}`} style={{ fontSize:12, color:"#60a5fa", textDecoration:"none", fontWeight:600, whiteSpace:"nowrap" }}>
            View Load →
          </a>
        </div>
      )}

      {/* ── Info Panels ─────────────────────────────── */}
      <div className="details-grid">

        {/* Customer */}
        <section className="form-section">
          <h2>Customer</h2>
          <p style={{ margin: "0 0 2px" }}><strong>{order.customerName || "—"}</strong></p>
          {(order.contactName || customerRecord?.contactName) && <p style={{ margin: "0 0 4px", fontSize: 13, color:"var(--text-secondary)" }}>{order.contactName || customerRecord.contactName}</p>}
          {customerRecord?.address && (
            <p style={{ margin: "0 0 4px", fontSize: 13, color:"var(--text-secondary)" }}>
              {customerRecord.address}
              {[customerRecord.city, [customerRecord.state, customerRecord.postalCode].filter(Boolean).join(" "), customerRecord.country].filter(Boolean).length > 0 &&
                <><br />{[customerRecord.city, [customerRecord.state, customerRecord.postalCode].filter(Boolean).join(" "), customerRecord.country].filter(Boolean).join(", ")}</>}
            </p>
          )}
          {(order.customerPhone || customerRecord?.phone) && <p style={{ margin: "0 0 4px", fontSize: 13 }}>📞 {order.customerPhone || customerRecord.phone}</p>}
          {(order.customerEmail || customerRecord?.email) && <p style={{ margin: "0 0 10px", fontSize: 13 }}>✉️ {order.customerEmail || customerRecord.email}</p>}
          {/* Consignee — shown here so it doesn't have to be looked up separately */}
          <div style={{ margin: "0 0 10px", padding: "6px 10px", borderRadius: 7,
            background: "rgba(96,165,250,0.08)", border: "1px solid rgba(96,165,250,0.25)" }}>
            <div style={{ fontSize: 10, color: "var(--text-muted)", fontWeight: 700, letterSpacing: "0.05em" }}>CONSIGNEE</div>
            <div style={{ fontSize: 13, fontWeight: 600, color: order.consigneeName ? "var(--text-primary)" : "var(--text-muted)" }}>
              {order.consigneeName || "— not set —"}
            </div>
          </div>
          {/* Source / Office tag */}
          <div style={{ marginTop: 8, marginBottom: 8 }}>
            <label style={{ fontSize: 11, color: "var(--text-muted)", display: "block", marginBottom: 4 }}>SOURCE / OFFICE</label>
            <select
              value={order.source || ""}
              onChange={async e => {
                await fetch(`${API}/api/orders/${id}`, {
                  method: "PUT", headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ source: e.target.value }),
                });
                fetchOrder();
              }}
              style={{ padding: "5px 8px", borderRadius: 6, fontSize: 12,
                border: "1px solid var(--border)", background: "var(--bg-input)", color: "var(--text-primary)", width: "100%" }}>
              <option value="USA OFFICE">🇺🇸 USA Office</option>
              <option value="GHANA OFFICE">🇬🇭 Ghana Office</option>
            </select>
          </div>
          {/* Order Type — change inline */}
          <div>
            <label style={{ fontSize: 11, color: "var(--text-muted)", display: "block", marginBottom: 4 }}>ORDER TYPE</label>
            <div style={{ display:"flex", gap:6 }}>
              {[
                { val:"RORO",        label:"⚓ RORO",      color:"#059669" },
                { val:"Container",   label:"📦 Container", color:"#2563eb" },
                { val:"Inland Only", label:"🏠 Inland",    color:"#7c3aed" },
              ].map(({ val, label, color }) => {
                const active = (order.requestType || "RORO") === val;
                return (
                  <button key={val} type="button"
                    onClick={async () => {
                      if (active) return;
                      const clearFields = val === "Container"
                        ? { requestType: val, vessel: "", voyage: "", sailDate: "", cutoffDate: "", arrivalDate: "" }
                        : { requestType: val, containerNumber: "", sealNumber: "" };
                      await fetch(`${API}/api/orders/${id}`, {
                        method:"PUT", headers:{"Content-Type":"application/json"},
                        body: JSON.stringify(clearFields),
                      });
                      if (val === "Container" && order.containerSize && order.pol) {
                        const pol  = order.pol.toUpperCase();
                        const size = order.containerSize;
                        const line = (order.shippingLine || "").toUpperCase();
                        const match =
                          oceanRates.find(r => r.requestType === "CONTAINER" && r.pol === pol && r.containerSize === size && r.shippingLine === line) ||
                          oceanRates.find(r => r.requestType === "CONTAINER" && r.pol === pol && r.containerSize === size) ||
                          oceanRates.find(r => r.requestType === "CONTAINER" && r.pol === pol);
                        if (match?.portPrice) {
                          const newCharges = { ...charges, oceanFreight: String(match.portPrice), ...(match.cost ? { oceanCost: String(match.cost) } : {}) };
                          setCharges(newCharges);
                          await fetch(`${API}/api/orders/${id}`, { method:"PUT", headers:{"Content-Type":"application/json"}, body: JSON.stringify({ charges: newCharges }) });
                        }
                      }
                      fetchOrder();
                    }}
                    style={{
                      flex:1, padding:"5px 0", borderRadius:6, cursor:"pointer", fontWeight:600,
                      fontSize:11, border:"none",
                      background: active ? color : "var(--bg-panel)",
                      color: active ? "#fff" : "var(--text-muted)",
                      outline: active ? "none" : "1px solid var(--border)",
                    }}>{label}</button>
                );
              })}
            </div>
          </div>

          {/* Transport method */}
          <div style={{ marginTop:10 }}>
            <label style={{ fontSize:11, color:"var(--text-muted)", display:"block", marginBottom:4 }}>TRANSPORT</label>
            <div style={{ display:"flex", gap:6 }}>
              {[
                { val:"Post",          label:"📡 Post to CD",    color:"#2563eb" },
                { val:"Self Dispatch", label:"🚛 Self Dispatch",  color:"#d97706" },
              ].map(({ val, label, color }) => {
                const active = (order.dispatchMethod || "Post") === val;
                return (
                  <button key={val} type="button"
                    onClick={async () => {
                      if (active) return;
                      await fetch(`${API}/api/orders/${id}`, {
                        method:"PUT", headers:{"Content-Type":"application/json"},
                        body: JSON.stringify({ dispatchMethod: val }),
                      });
                      fetchOrder();
                    }}
                    style={{
                      flex:1, padding:"5px 0", borderRadius:6, cursor:"pointer", fontWeight:600,
                      fontSize:11, border:"none",
                      background: active ? color : "var(--bg-panel)",
                      color: active ? "#fff" : "var(--text-muted)",
                      outline: active ? "none" : "1px solid var(--border)",
                    }}>{label}</button>
                );
              })}
            </div>
          </div>
        </section>

        {/* Pickup & Delivery + Costs */}
        <section className="form-section">
          <h2>Pickup &amp; Delivery</h2>
          <p style={{ margin: "0 0 4px", fontSize: 13 }}>
            <strong>Pickup:</strong> {order.pickupLocation || "—"}
            {order.isSubLot && (
              <span style={{
                marginLeft: 8, fontSize: 11, fontWeight: 700,
                background: "rgba(251,191,36,0.18)", color: "#f59e0b",
                border: "1px solid rgba(251,191,36,0.4)", borderRadius: 5,
                padding: "1px 7px", verticalAlign: "middle",
              }}>SUBLOT</span>
            )}
          </p>
          {order.isSubLot && order.subLotMainYard && (
            <p style={{ margin: "0 0 4px", fontSize: 12, color: "var(--text-muted)" }}>
              Main yard: {order.subLotMainYard}
            </p>
          )}
          <p style={{ margin: "0 0 12px", fontSize: 13 }}>
            <strong>Delivery:</strong> {order.deliveryLocation || "—"}
          </p>
          <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
            <div style={{ flex: 1, minWidth: 110, padding: "10px 14px", borderRadius: 9,
              background: "var(--bg-panel)", border: "1px solid var(--border)" }}>
              <div style={{ fontSize: 11, color: "var(--text-muted)", textTransform: "uppercase",
                letterSpacing: "0.06em", marginBottom: 4 }}>Towing</div>
              <div style={{ fontSize: 18, fontWeight: 700, color: "var(--text-primary)" }}>
                ${Number(charges.towingCharge || 0).toLocaleString(undefined,
                  { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
              </div>
            </div>
            <div style={{ flex: 1, minWidth: 110, padding: "10px 14px", borderRadius: 9,
              background: "var(--bg-panel)", border: "1px solid var(--border)" }}>
              <div style={{ fontSize: 11, color: "var(--text-muted)", textTransform: "uppercase",
                letterSpacing: "0.06em", marginBottom: 4 }}>Ocean Freight</div>
              <div style={{ fontSize: 18, fontWeight: 700, color: "var(--text-primary)" }}>
                ${Number(charges.oceanFreight || 0).toLocaleString(undefined,
                  { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
              </div>
            </div>
          </div>

          {/* ── Driver Fees ── */}
          <div style={{ marginTop: 16 }}>
            <div style={{ display:"flex", alignItems:"center", justifyContent:"space-between", marginBottom: 8 }}>
              <span style={{ fontSize: 11, fontWeight: 700, textTransform:"uppercase",
                letterSpacing:"0.07em", color:"var(--text-muted)" }}>Driver Fees</span>
              <button onClick={() => setFeeForm({ index: null, description: "", cost: "", sell: "" })} style={{ fontSize: 11, padding:"3px 10px", borderRadius: 6, border:"none",
                background:"rgba(96,165,250,0.15)", color:"#60a5fa", cursor:"pointer", fontWeight:600 }}>
                + Add Fee
              </button>
            </div>
            {(charges.driverFees || []).length === 0 ? (
              <div style={{ fontSize: 12, color:"var(--text-muted)", fontStyle:"italic" }}>No driver fees — click + Add Fee to record storage, tire change, etc.</div>
            ) : (
              <div style={{ display:"flex", flexDirection:"column", gap: 6 }}>
                {(charges.driverFees || []).map((fee, idx) => (
                  <div key={idx} style={{ display:"flex", alignItems:"center", gap: 8,
                    padding:"6px 10px", borderRadius: 7,
                    background:"var(--bg-panel)", border:"1px solid var(--border)" }}>
                    <span style={{ flex:1, fontSize:13 }}>{fee.description}</span>
                    <span style={{ fontSize:12, color:"var(--text-muted)" }}>
                      Cost ${driverFeeCost(fee).toFixed(2)}
                    </span>
                    <span style={{ fontSize:13, fontWeight:700, color:"var(--text-primary)" }}>
                      {driverFeeSell(fee) > 0 ? `Sell $${driverFeeSell(fee).toFixed(2)}` : "No sell price"}
                    </span>
                    <button onClick={() => setFeeForm({ index: idx, description: fee.description,
                      cost: String(driverFeeCost(fee) || ""), sell: String(driverFeeSell(fee) || "") })}
                      style={{ fontSize:11, background:"none", border:"none", color:"#60a5fa",
                        cursor:"pointer", padding:"0 4px" }} title="Edit">✏️</button>
                    <button onClick={() => saveDriverFees((charges.driverFees || []).filter((_, i) => i !== idx))} style={{ fontSize:11, background:"none", border:"none", color:"var(--text-muted)",
                      cursor:"pointer", padding:"0 4px" }} title="Remove">✕</button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>

        {/* Vehicle */}
        <section className="form-section">
          <h2>Vehicle</h2>
          <p style={{ margin: "0 0 6px", fontSize: 18, fontWeight: 700, color: "var(--text-primary)", display:"flex", alignItems:"center", gap:8, flexWrap:"wrap" }}>
            {[order.year, order.make, order.model].filter(Boolean).join(" ") || "—"}
            {order.fuelType === "Electric" && <span style={{ fontSize:12, padding:"2px 8px", borderRadius:6, background:"rgba(52,211,153,0.15)", color:"#34d399", border:"1px solid rgba(52,211,153,0.35)", fontWeight:700 }}>⚡ Electric</span>}
            {order.fuelType === "Hybrid"   && <span style={{ fontSize:12, padding:"2px 8px", borderRadius:6, background:"rgba(251,191,36,0.15)", color:"#fbbf24", border:"1px solid rgba(251,191,36,0.35)", fontWeight:700 }}>🔋 Hybrid</span>}
          </p>
          <p style={{ margin: "0 0 10px", fontFamily: "monospace", fontSize: 13,
            color: "var(--text-muted)", letterSpacing: "0.05em" }}>{order.vin || "—"}</p>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <span style={{ padding: "3px 10px", borderRadius: 20, fontSize: 12, fontWeight: 500,
              background: "var(--bg-panel)", border: "1px solid var(--border)", color: "var(--text-secondary)" }}>
              {order.condition || "—"}
            </span>
            <span style={{ padding: "3px 10px", borderRadius: 20, fontSize: 12, fontWeight: 500,
              background: "var(--bg-panel)", border: "1px solid var(--border)", color: "var(--text-secondary)" }}>
              Title: {order.titleStatus || "—"}
            </span>
          </div>
          <TitleFlow order={order} api={API} onSaved={fetchOrder} />
        </section>

        {/* Shipment — route big + bold */}
        <section className="form-section">
          <h2>Shipment</h2>
          {/* Big route display */}
          <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 14,
            padding: "12px 16px", background: "var(--bg-panel)", borderRadius: 10,
            border: "1px solid var(--border)" }}>
            <span style={{ fontSize: 22, fontWeight: 800, color: "var(--text-primary)",
              letterSpacing: "0.03em" }}>{order.pol || "—"}</span>
            <span style={{ fontSize: 20, color: "var(--text-muted)", fontWeight: 400 }}>→</span>
            <span style={{ fontSize: 22, fontWeight: 800, color: "var(--accent)",
              letterSpacing: "0.03em" }}>{order.pod || "—"}</span>
          </div>
          {(order.consigneeName || order.buyerName) && (
            <p style={{ margin: "0 0 8px", fontSize: 13 }}>
              <strong>Consignee / Buyer:</strong>{" "}
              {order.consigneeName || order.buyerName}
              {order.consigneeName && order.buyerName && order.consigneeName !== order.buyerName && (
                <span style={{ color: "var(--text-muted)", marginLeft: 6, fontSize: 12 }}>({order.buyerName})</span>
              )}
            </p>
          )}
          <p style={{ margin: "0 0 4px", fontSize: 13 }}><strong>Line:</strong> {order.shippingLine || "—"}</p>
          <p style={{ margin: "0 0 4px", fontSize: 13 }}><strong>Booking #:</strong> {order.bookingNumber || "—"}</p>
          {order.requestType === "Container" && (
            <>
              <p style={{ margin: "0 0 4px", fontSize: 13 }}><strong>Container #:</strong> {order.containerNumber || "—"}</p>
              <p style={{ margin: "0 0 4px", fontSize: 13 }}><strong>Seal #:</strong> {order.sealNumber || "—"}</p>
            </>
          )}
          <p style={{ margin: "0 0 10px", fontSize: 13 }}><strong>Type:</strong> {order.requestType}</p>

          {/* ── Vessel & Schedule Dates ── */}
          <div style={{ borderTop:"1px solid var(--border)", paddingTop:12, marginTop:4 }}>
            <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:8 }}>
              <strong style={{ fontSize:13 }}>Vessel & Schedule</strong>
              <button
                onClick={() => lookupAndApplySchedule(order.vessel, order.pol, order.pod, order.voyage)}
                disabled={scheduleLooking || !order.vessel || !order.pol || !order.pod}
                title="Look up dates from master schedule"
                style={{ fontSize:11, padding:"3px 9px", borderRadius:6, border:"1px solid var(--border)",
                  background:"var(--bg-panel)", color:"var(--accent)", cursor:"pointer" }}>
                {scheduleLooking ? "Looking…" : "🔄 Lookup"}
              </button>
            </div>
            <div style={{ marginBottom:6 }}>
              <input
                list="vessel-options"
                defaultValue={order.vessel || ""}
                key={order.vessel || "__empty__"}
                placeholder="Type or select vessel…"
                onChange={async e => {
                  const val = e.target.value.trim();
                  // Save immediately when picking from the datalist dropdown
                  if (scheduleVessels.includes(val)) {
                    await fetch(`${API}/api/orders/${id}`, {
                      method:"PUT", headers:{"Content-Type":"application/json"},
                      body: JSON.stringify({ vessel: val }),
                    });
                    fetchOrder();
                  }
                }}
                onBlur={async e => {
                  // Save any free-typed vessel on blur
                  const val = e.target.value.trim();
                  if (!val || val === (order.vessel || "")) return;
                  await fetch(`${API}/api/orders/${id}`, {
                    method:"PUT", headers:{"Content-Type":"application/json"},
                    body: JSON.stringify({ vessel: val }),
                  });
                  fetchOrder();
                }}
                style={{ width:"100%", padding:"5px 8px", borderRadius:6, fontSize:13,
                  border:"1px solid var(--border)", background:"var(--bg-input)", color:"var(--text-primary)",
                  boxSizing:"border-box" }}
              />
              <datalist id="vessel-options">
                {scheduleVessels.map(v => <option key={v} value={v} />)}
              </datalist>
            </div>
            <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:6, fontSize:12 }}>
              <div style={{ display:"flex", alignItems:"center", gap:4 }}>
                <span style={{ color:"var(--text-muted)" }}>Voyage:</span>
                <input
                  defaultValue={order.voyage || ""}
                  placeholder="e.g. GAB0326"
                  onBlur={async e => {
                    const val = e.target.value.trim();
                    await fetch(`${API}/api/orders/${id}`, {
                      method:"PUT", headers:{"Content-Type":"application/json"},
                      body: JSON.stringify({ voyage: val }),
                    });
                    fetchOrder();
                  }}
                  style={{ fontWeight:700, fontSize:12, width:90, padding:"2px 6px",
                    background:"var(--bg-input)", border:"1px solid var(--border)",
                    borderRadius:4, color:"var(--text-primary)" }}
                />
              </div>
              <div><span style={{ color:"var(--text-muted)" }}>Cutoff:</span> <strong>{order.cutoffDate || "—"}</strong></div>
              <div><span style={{ color:"var(--text-muted)" }}>Sail:</span> <strong style={{ color:"#34d399" }}>{order.sailDate || "—"}</strong></div>
              <div><span style={{ color:"var(--text-muted)" }}>Arrival:</span> <strong>{order.arrivalDate || "—"}</strong></div>
            </div>
          </div>
        </section>
      </div>

      {/* ── Documents ───────────────────────────────── */}
      <section className="form-section">
        <h2>Documents</h2>


        <div style={{ display:"flex", gap:12, alignItems:"center", flexWrap:"wrap", marginBottom:16 }}>
          {order.driveFolderLink && (
            <a href={order.driveFolderLink} target="_blank" rel="noreferrer"
              style={{ fontSize:13, color:"var(--accent)" }}>
              Open Google Drive Folder
            </a>
          )}
          <button onClick={parseExistingDriveFiles}
            style={{ padding:"7px 12px", borderRadius:8, border:"1px solid var(--border)",
              background:"var(--bg-panel)", color:"var(--text-secondary)", cursor:"pointer", fontSize:12 }}>
            Re-parse Drive Files
          </button>
        </div>

        {/* ── Labeled upload zones ── */}
        <div style={{ display:"grid", gridTemplateColumns:"repeat(auto-fill, minmax(105px, 1fr))", gap:8, marginBottom:16 }}>
          {[
            { label:"Invoice",            icon:"🧾" },
            { label:"Buyer Receipt",      icon:"🧾" },
            { label:"Email",              icon:"📧" },
            { label:"Order Request Form", icon:"📋" },
            { label:"Dispatch",           icon:"🚛" },
            { label:"Title",              icon:"📜" },
            { label:"AES",                icon:"📋" },
            { label:"Dock Receipt",       icon:"🚢" },
            { label:"Stamped DR",         icon:"📌" },
            { label:"Draft",              icon:"📝" },
            { label:"Rated Draft",        icon:"🧮" },
            { label:"Storage Paid",       icon:"🏬" },
            { label:"FedEx/Mailing",      icon:"📦" },
            { label:"Vehicle Pics",       icon:"📸" },
            { label:"CTN",                icon:"🇧🇯" },
            { label:"Other",              icon:"📎" },
          ].map(({ label, icon }) => {
            const busy = (uploadingLabels[label] || 0) > 0;
            const drag = draggingLabel === label;
            return (
              <div key={label}
                onDragOver={e  => { e.preventDefault(); setDraggingLabel(label); }}
                onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget)) setDraggingLabel(null); }}
                onDrop={e => {
                  e.preventDefault(); setDraggingLabel(null);
                  handleLabelFiles(e.dataTransfer.files, label);
                }}
                onClick={() => document.getElementById(`zone-${label}`).click()}
                style={{
                  border:`2px dashed ${drag ? "var(--accent)" : "var(--border)"}`,
                  borderRadius:10, padding:"14px 6px", textAlign:"center", cursor:"pointer",
                  background: drag ? "rgba(99,102,241,0.07)" : "var(--bg-panel)",
                  transition:"all 0.15s", minHeight:70,
                  display:"flex", flexDirection:"column", alignItems:"center", justifyContent:"center", gap:4,
                }}>
                <input id={`zone-${label}`} type="file" multiple hidden accept={label === "Vehicle Pics" ? "image/*" : undefined}
                  onChange={e => {
                    handleLabelFiles(e.target.files, label);
                    e.target.value = "";
                  }} />
                <span style={{ fontSize:20 }}>{busy ? "⏳" : (label === "Title" && titleOcrLoading) ? "🔎" : icon}</span>
                <span style={{ fontSize:11, fontWeight:600, color:"var(--text-secondary)", lineHeight:1.2 }}>
                  {busy ? "Uploading…" : (label === "Title" && titleOcrLoading) ? "Reading title…" : label}
                </span>
                {!busy && (() => {
                  const autoMap = { "Dispatch":"→ Awaiting Pickup", "Dock Receipt":"→ Picked Up", "Stamped DR":"→ Waiting to Sail", "Draft":"→ Sailed" };
                  const hint = autoMap[label];
                  return hint ? <span style={{ fontSize:9, color:"#34d399", opacity:0.8, lineHeight:1 }}>{hint}</span> : null;
                })()}
              </div>
            );
          })}
        </div>

        {/* ── File list ── */}
        <table className="orders-table">
          <thead>
            <tr>
              <th>File</th>
              <th>Type</th>
              <th>Modified</th>
              <th>View</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {driveFiles.map((f) => {
              const match = (order.files || []).find(of =>
                of.driveFileId === f.id ||
                of.filename === f.name || of.originalName === f.name
              );
              const label = match?.label || "Document";
              // Vehicle photos live in the Vehicle Pics section, not in this list
              if (label === "Vehicle Pics" && /^image\//.test(f.mimeType || "")) return null;
              const isDispatch      = label === "Dispatch";
              const isRatedDraft    = label === "Rated Draft";
              const isStoragePaid   = label === "Storage Paid";
              const isFedexMailing  = label === "FedEx/Mailing";
              const isBuyerReceipt  = label === "Buyer Receipt";
              const isDraftBl       = label === "Draft";

              const createStorageBill = async () => {
                try {
                  setMessage("Parsing storage receipt...");
                  const res = await fetch(`${API}/api/expenses/parse-storage-url`, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ url: f.webViewLink, filename: f.name, orderRef: order.refNumber, orderId: order._id }),
                  });
                  const data = await res.json();
                  if (!res.ok) throw new Error(data.error || "Parse failed");
                  setMessage("");
                  setStorageSellPrice("");
                  setStorageConfirm({ parsed: data, file: f });
                } catch(e) {
                  alert("Failed: " + e.message);
                  setMessage("❌ " + e.message);
                }
              };

              const createBillFromDoc = async (docLabel) => {
                try {
                  setMessage(`Parsing ${docLabel}...`);
                  if (docLabel === "Rated Draft") {
                    const res = await fetch(`${API}/api/expenses/parse-acl-url`, {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({ driveFileId: f.id, filename: f.name, orderRef: order.refNumber, orderId: order._id }),
                    });
                    const data = await res.json();
                    if (!res.ok) throw new Error(data.error || "Parse failed");
                    sessionStorage.setItem("aclParseResult", JSON.stringify({ rows: data.rows, orderRef: order.refNumber, orderId: order._id }));
                    navigate("/expenses?importAcl=1");
                  } else {
                    const res = await fetch(`${API}/api/expenses/parse-dispatch-url`, {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({ url: f.webViewLink, filename: f.name, orderRef: order.refNumber, orderId: order._id, sourceFileId: f.id }),
                    });
                    const data = await res.json();
                    if (!res.ok) throw new Error(data.error || "Parse failed");
                    // Inject driver fees as extra line items on the first dispatch row
                    const driverFees = driverFeeBillItems(order.charges?.driverFees);
                    if (driverFees.length > 0) {
                      const rows = Array.isArray(data) ? data : (data.rows || []);
                      if (rows.length > 0) {
                        rows[0].lineItems = [
                          ...(rows[0].lineItems || []),
                          ...driverFees,
                        ];
                      }
                    }
                    sessionStorage.setItem("dispatchParseResult", JSON.stringify({ rows: data, orderRef: order.refNumber, orderId: order._id }));
                    navigate("/expenses?importDispatch=1");
                  }
                } catch(e) {
                  alert("Parse failed: " + e.message);
                  setMessage("❌ Parse failed: " + e.message);
                }
              };

              return (
                <tr key={f.id} onClick={() => setDocPreview({ id: f.id, name: f.name, url: f.webViewLink, label })}
                  style={{ cursor: "pointer" }}>
                  <td>{f.name}</td>
                  <td onClick={e => e.stopPropagation()}>
                    <select
                      value={label}
                      onChange={async e => {
                        const newLabel = e.target.value;
                        await fetch(`${API}/api/orders/${order._id}/file-label`, {
                          method: "PATCH",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify({ filename: f.name, driveFileId: f.id, label: newLabel }),
                        });
                        setOrder(prev => {
                          const files = [...(prev.files || [])];
                          const idx = files.findIndex(x => x.driveFileId === f.id || x.filename === f.name || x.originalName === f.name);
                          if (idx >= 0) files[idx] = { ...files[idx], label: newLabel };
                          else files.push({ filename: f.name, originalName: f.name, driveFileId: f.id, label: newLabel });
                          return { ...prev, files };
                        });
                      }}
                      style={{ fontSize:11, padding:"2px 6px", borderRadius:5, cursor:"pointer",
                        background: isRatedDraft ? "rgba(234,179,8,0.15)" : "var(--bg-panel)",
                        color:      isRatedDraft ? "#fbbf24"              : "var(--text-secondary)",
                        border:`1px solid ${isRatedDraft ? "rgba(251,191,36,0.3)" : "var(--border)"}` }}>
                      {["Invoice","Buyer Receipt","Email","Order Request Form","Dispatch","Title","AES",
                        "Dock Receipt","Stamped DR","Draft","Rated Draft","Storage Paid","FedEx/Mailing","Vehicle Pics","CTN","Other","Document"]
                        .map(opt => <option key={opt} value={opt}>{opt}</option>)}
                    </select>
                  </td>
                  <td>{f.modifiedTime ? new Date(f.modifiedTime).toLocaleString() : ""}</td>
                  <td><a href={f.webViewLink} target="_blank" rel="noreferrer" onClick={e => e.stopPropagation()}>↗ Open</a></td>
                  <td style={{ display:"flex", gap:6, alignItems:"center" }}>
                    {isDispatch && (() => {
                      // A bill counts for THIS dispatch file only: bills remember the file they
                      // came from (sourceFileId). Older bills without it are matched to the
                      // oldest dispatch files first — 1 bill, 2 dispatches → only the first is done.
                      const towBills = bills.filter(b => /towing|transport/i.test(b.category) && b.orderRef === order.refNumber);
                      let hasDispatchBill = towBills.some(b => b.sourceFileId === f.id);
                      if (!hasDispatchBill) {
                        const legacy = towBills.filter(b => !b.sourceFileId).length;
                        const linked = new Set(towBills.map(b => b.sourceFileId).filter(Boolean));
                        const isDisp = x => ((order.files || []).find(of => of.driveFileId === x.id || of.filename === x.name || of.originalName === x.name)?.label) === "Dispatch";
                        const unlinked = driveFiles.filter(x => isDisp(x) && !linked.has(x.id))
                          .sort((a, b) => new Date(a.modifiedTime || 0) - new Date(b.modifiedTime || 0));
                        hasDispatchBill = unlinked.slice(0, legacy).some(x => x.id === f.id);
                      }
                      return (
                        <button
                          title="Create Bill from Dispatch"
                          onClick={() => createBillFromDoc("Dispatch")}
                          style={{ background:"none", border:"none", cursor:"pointer", color: hasDispatchBill ? "#34d399" : "#60a5fa", fontSize:13, padding:"2px 6px", borderRadius:4, whiteSpace:"nowrap" }}>
                          {hasDispatchBill ? "✅ Bill Created" : "📋 Create Bill from Dispatch"}
                        </button>
                      );
                    })()}
                    {isBuyerReceipt && (
                      <>
                        <button
                          title="Post this order to Central Dispatch"
                          onClick={async (e) => {
                            e.stopPropagation();
                            setMessage("Posting to Central Dispatch…");
                            try {
                              const res = await fetch(`${API}/api/orders/${order._id}/post-to-central-dispatch`, { method: "POST" });
                              const data = await res.json();
                              if (!res.ok) throw new Error(data.error || "Failed");
                              setMessage("✅ Posted to Central Dispatch! Check dorldorglobal@gmail.com for import log.");
                            } catch (err) {
                              setMessage("❌ Central Dispatch: " + err.message);
                            }
                          }}
                          style={{ background:"none", border:"none", cursor:"pointer", color:"#f59e0b", fontSize:13, padding:"2px 6px", borderRadius:4, whiteSpace:"nowrap" }}>
                          📡 Post to Central Dispatch
                        </button>
                        <button
                          title="Re-parse this buyer receipt and update order fields"
                          onClick={async (e) => {
                            e.stopPropagation();
                            setMessage("Reparsing buyer receipt…");
                            try {
                              // Download the file through the drive proxy and send to parse endpoint
                              const m = f.webViewLink.match(/\/d\/([a-zA-Z0-9_-]+)/);
                              const fileId = m ? m[1] : null;
                              if (!fileId) throw new Error("Cannot determine file ID");
                              const blob = await fetch(`${API}/api/drive-proxy/${fileId}`).then(r => r.blob());
                              const fd = new FormData();
                              fd.append("file", blob, f.name);
                              const res = await fetch(`${API}/api/orders/parse-buyer-receipt`, { method:"POST", body: fd });
                              const data = await res.json();
                              if (!res.ok) throw new Error(data.error || "Parse failed");
                              // Apply non-empty parsed fields to the order
                              const updates = {};
                              if (data.vin)              updates.vin             = data.vin;
                              if (data.year)             updates.year            = data.year;
                              if (data.make)             updates.make            = data.make;
                              if (data.model)            updates.model           = data.model;
                              if (data.lotNumber)        updates.lotNumber       = data.lotNumber;
                              if (data.customerName && !order.customerName)      updates.customerName    = data.customerName;
                              if (data.customerPhone && !order.customerPhone)    updates.customerPhone   = data.customerPhone;
                              if (data.customerEmail && !order.customerEmail)    updates.customerEmail   = data.customerEmail;
                              if (data.pickupLocation)   updates.pickupLocation  = data.pickupLocation;
                              if (data.pickupAddress)    updates.pickupAddress   = data.pickupAddress;
                              if (data.pickupCity)       updates.pickupCity      = data.pickupCity;
                              if (data.pickupState)      updates.pickupState     = data.pickupState;
                              if (data.pickupZip)        updates.pickupZip       = data.pickupZip;
                              if (data.buyerName)        updates.buyerName       = data.buyerName;
                              if (data.fuelType) updates.fuelType = data.fuelType;
                              if (!Object.keys(updates).length) { setMessage("✅ Nothing new to update — order already up to date."); return; }
                              await fetch(`${API}/api/orders/${order._id}`, {
                                method:"PUT", headers:{"Content-Type":"application/json"},
                                body: JSON.stringify(updates),
                              });
                              await fetchOrder();
                              const isHybridElectric = (updates.fuelType === "Hybrid" || updates.fuelType === "Electric");
                              const isRoro = (order.requestType || "").toUpperCase() === "RORO";
                              if (isHybridElectric && isRoro) {
                                setMessage(`⚠ ${updates.fuelType} detected — this unit cannot go RORO! Change to Container.`);
                              } else {
                                setMessage(`✅ Reparsed — updated: ${Object.keys(updates).join(", ")}`);
                              }
                            } catch (err) {
                              setMessage("❌ Reparse failed: " + err.message);
                            }
                          }}
                          style={{ background:"none", border:"none", cursor:"pointer", color:"#a78bfa", fontSize:13, padding:"2px 6px", borderRadius:4, whiteSpace:"nowrap" }}>
                          🔄 Reparse
                        </button>
                      </>
                    )}
                    {isDraftBl && (
                      <button
                        title="Send Draft BL to customer"
                        onClick={e => { e.stopPropagation(); openDraftSendModal(f.id, f.name); }}
                        style={{ background:"none", border:"none", cursor:"pointer", color:"#38bdf8", fontSize:13, padding:"2px 6px", borderRadius:4, whiteSpace:"nowrap" }}>
                        📨 Send to Customer
                      </button>
                    )}
                    {isRatedDraft && (
                      <button
                        title="Create Bill from Rated Draft"
                        onClick={() => createBillFromDoc("Rated Draft")}
                        style={{ background:"none", border:"none", cursor:"pointer", color:"#fbbf24", fontSize:13, padding:"2px 6px", borderRadius:4, whiteSpace:"nowrap" }}>
                        🧮 Create Bill from Rated Draft
                      </button>
                    )}
                    {isStoragePaid && (() => {
                      const hasStorageBill = bills.some(b => /storage/i.test(b.category) && b.orderRef === order.refNumber);
                      return (
                        <button
                          title={hasStorageBill ? "Storage bill already created" : "Create Bill from Storage Receipt"}
                          onClick={e => { e.stopPropagation(); if (!hasStorageBill) createStorageBill(); }}
                          style={{ background:"none", border:"none", cursor: hasStorageBill ? "default" : "pointer", color: hasStorageBill ? "#34d399" : "#a78bfa", fontSize:13, padding:"2px 6px", borderRadius:4, whiteSpace:"nowrap" }}>
                          {hasStorageBill ? "✅ Bill Created" : "🏬 Create Storage Bill"}
                        </button>
                      );
                    })()}
                    {isFedexMailing && (() => {
                      const hasFedexBill = bills.some(b => /mailing/i.test(b.category) && b.orderRef === order.refNumber);
                      return (
                        <button
                          title={hasFedexBill ? "FedEx bill already created" : "Create FedEx/Mailing bill and add charge to order"}
                          onClick={async e => {
                            e.stopPropagation();
                            if (hasFedexBill) return;
                            try {
                              setMessage("Creating FedEx/Mailing bill...");
                              // Create the expense
                              await fetch(`${API}/api/expenses`, {
                                method: "POST",
                                headers: { "Content-Type": "application/json" },
                                body: JSON.stringify({
                                  category: "Mailing Fees",
                                  description: "FedEx/Mailing Fee",
                                  vendor: "FedEx",
                                  amount: 11.80,
                                  orderRef: order.refNumber,
                                  orderId: order._id,
                                  billDriveId: f.id,
                                  billFileName: f.name,
                                  billDriveUrl: f.webViewLink,
                                  status: "paid",
                                  paidAmount: 11.80,
                                  paidDate: new Date(),
                                  paymentMethod: "Credit Card",
                                  payments: [{ amount: 11.80, method: "Credit Card", date: new Date(), notes: "Auto-marked paid on bill creation" }],
                                }),
                              });
                              // Set blFedexFee on order charges (sell $35, cost $11.80)
                              const updatedCharges = { ...charges, blFedexFee: "35", blFedexFeeCost: "11.80" };
                              await fetch(`${API}/api/orders/${order._id}`, {
                                method: "PUT",
                                headers: { "Content-Type": "application/json" },
                                body: JSON.stringify({ charges: updatedCharges }),
                              });
                              await fetchOrder();
                              await fetchBills();
                              setMessage("✅ FedEx/Mailing bill created — $35 sell / $11.80 cost added to order charges.");
                            } catch(err) {
                              setMessage("❌ " + err.message);
                            }
                          }}
                          style={{ background:"none", border:"none", cursor: hasFedexBill ? "default" : "pointer", color: hasFedexBill ? "#34d399" : "#e879f9", fontSize:13, padding:"2px 6px", borderRadius:4, whiteSpace:"nowrap" }}>
                          {hasFedexBill ? "✅ Bill Created" : "📦 Create FedEx Bill"}
                        </button>
                      );
                    })()}
                    <a href={f.webViewLink} download onClick={e => e.stopPropagation()}
                      style={{ background:"none", border:"1px solid var(--border)", borderRadius:5,
                        color:"var(--text-secondary)", fontSize:11, padding:"3px 9px",
                        cursor:"pointer", textDecoration:"none", whiteSpace:"nowrap" }}>
                      ⬇ Download
                    </a>
                    <button onClick={e => { e.stopPropagation(); deleteFile(f.id, f.name); }}
                      style={{ background:"none", border:"1px solid rgba(248,113,113,0.3)", borderRadius:5,
                        cursor:"pointer", color:"#f87171", fontSize:11, padding:"3px 9px", whiteSpace:"nowrap" }}>
                      🗑 Delete
                    </button>
                  </td>
                </tr>
              );
            })}
            {(() => {
              const n = driveFiles.filter(f => /^image\//.test(f.mimeType || "") &&
                (order.files || []).find(of => of.driveFileId === f.id || of.filename === f.name || of.originalName === f.name)?.label === "Vehicle Pics").length;
              return n > 0 && (
                <tr><td colSpan={5} style={{ fontSize:12, color:"var(--text-muted)" }}>
                  📸 {n} vehicle photo{n === 1 ? "" : "s"} not listed here: see Vehicle Pics below
                </td></tr>
              );
            })()}
          </tbody>
        </table>
      </section>

      {/* ── Internal Cost & Margin ──────────────────── */}
      {(() => {
        const fmt   = n => "$" + Math.abs(Number(n)||0).toLocaleString(undefined,{minimumFractionDigits:2,maximumFractionDigits:2});
        const pClr  = n => n > 0 ? "#34d399" : n < 0 ? "#f87171" : "var(--text-muted)";
        const pStr  = n => n === 0 ? "—" : (n>0?"+":"−") + fmt(n);
        // Margin after the profit amount: profit ÷ sell
        const pPct  = (p, sell) => (!sell || p === 0) ? null
          : <span style={{ fontSize:11, fontWeight:600, marginLeft:6, opacity:0.85 }}>({(p / sell * 100).toFixed(1)}%)</span>;
        const inpStyle = (clr) => ({
          width:"100%", textAlign:"right", background:"transparent",
          border:"1px solid var(--border)", borderRadius:5, padding:"3px 7px",
          color:clr, fontSize:12, MozAppearance:"textfield",
        });
        const towSell   = Number(charges.towingCharge  || 0);
        const towCost   = Number(charges.towingCost    || 0);
        const ocnSell   = Number(charges.oceanFreight  || 0);
        const ocnCost   = Number(charges.oceanCost     || 0);
        // Additional tows added via the "+ Add Additional Tow" row in the
        // Additional Costs modal (e.g. "port to warehouse") — each is its own
        // line here too, and rolls into the Total like everything else.
        const extraTows    = charges.extraTows || [];
        const extraTowSell = extraTows.reduce((s,t) => s + Number(t.amount||0), 0);
        const extraTowCost = extraTows.reduce((s,t) => s + Number(t.cost||0), 0);
        // Fee rows with non-zero sell values
        // A fee shows once it has a price or a cost (container bills set storage/title costs first)
        const activeFeeRows = feeRows.filter(([key]) => Number(charges[key] || 0) > 0 || Number(charges[key + "Cost"] || 0) > 0);
        const feeTotal     = activeFeeRows.reduce((s,[key]) => s + Number(charges[key]||0), 0);
        const feeCostTotal = activeFeeRows.reduce((s,[key]) => s + Number(charges[key+"Cost"]||0), 0);
        // Discount — synced from the Invoices tab edit modal; stored as a negative amount
        const discountAmt = Number(charges.discount || 0);
        const drvFees     = charges.driverFees || [];
        const drvSell     = drvFees.reduce((s,f) => s + driverFeeSell(f), 0);
        const drvCost     = drvFees.reduce((s,f) => s + driverFeeCost(f), 0);
        const totSell   = towSell + extraTowSell + ocnSell + feeTotal + drvSell + discountAmt;
        const totCost   = towCost + extraTowCost + ocnCost + feeCostTotal + drvCost;
        const totProfit = totSell - totCost;
        // Ghana orders: additional fees (all but non-runner / forklift) are charged
        // to Ghana 100% and stay out of the freight profit split. Fee profit is not shown —
        // only a loss on those fees is.
        // Ghana order = from the Ghana office or shipping to a Ghana port (any customer)
        const isGhanaOrder = ["DORLDORGLOBALGHANA","DORLDORGHANA"].includes((order?.customerName || "").toUpperCase().replace(/[^A-Z]/g, ""))
          || String(order?.source || "").toUpperCase() === "GHANA OFFICE"
          || /\b(TEMA|ACCRA|TAKORADI|GHANA)\b/i.test(String(order?.pod || ""));
        const nsSell    = NO_SPLIT_FEES.reduce((s,k) => s + Math.max(0, Number(charges[k]||0)), 0);
        const nsCost    = NO_SPLIT_FEES.reduce((s,k) => s + Number(charges[k+"Cost"]||0), 0);
        // Ghana Cost: real cost for freight items; for no-split fees the sell price,
        // or the real cost when it's higher (Ghana sees that loss). Any line can be
        // set by hand — stored as charges["<item>GhanaCost"]; blank = automatic.
        const gOv = base => {
          const v = charges[base + "GhanaCost"];
          return v === undefined || v === null || String(v).trim() === "" ? null : (Number(v) || 0);
        };
        const gVal = (base, auto) => { const o = gOv(base); return o !== null ? o : auto; };
        const gFee = k => {
          const sl = Math.max(0, Number(charges[k]||0)), c = Number(charges[k+"Cost"]||0);
          return gVal(k, NO_SPLIT_FEES.includes(k) ? Math.max(sl, c) : c);
        };
        const ghanaCost = gVal("towing", ghanaTowAuto(towSell, towCost)) + extraTowCost + drvCost + gVal("ocean", ocnCost)
          + activeFeeRows.reduce((s,[k]) => s + gFee(k), 0);
        const splitProfit = totSell - ghanaCost;
        // Fees that cost more than we charged — flagged so the sell gets raised
        const nsLosses  = NO_SPLIT_FEES
          .map(k => [k, Math.max(0, Number(charges[k]||0)), Number(charges[k+"Cost"]||0)])
          .filter(([, sl, c]) => c - sl > 0.005)
          .map(([k, sl, c]) => ({ label: (feeRows.find(f => f[0] === k) || [k, k])[1], sell: sl, cost: c }));
        const nsLossTot = nsLosses.reduce((t, x) => t + (x.sell - x.cost), 0);
        // Ghana Cost cell (Ghana orders only). Click to change it; clear it to go
        // back to the automatic value. Extra tows have no override (cost = Ghana Cost).
        const gCell = (v, isFee, base) => {
          if (!isGhanaOrder) return null;
          const manual = base && gOv(base) !== null;
          if (base && editingGhana === base) return (
            <td style={{ padding:"4px 6px" }}>
              <input type="number" autoFocus defaultValue={manual ? charges[base + "GhanaCost"] : ""}
                placeholder={fmt(v).replace("$", "")}
                onBlur={async e => { await saveInternalField(base + "GhanaCost", e.target.value.trim()); setEditingGhana(null); }}
                onKeyDown={e => { if (e.key === "Enter") e.target.blur(); if (e.key === "Escape") setEditingGhana(null); }}
                style={inpStyle("#fb923c")} title="Leave blank for the automatic Ghana Cost" />
            </td>);
          return (
            <td onClick={base ? () => setEditingGhana(base) : undefined}
              style={{ textAlign:"right", padding:"5px 8px", color:"#fb923c", fontWeight:700, cursor: base ? "pointer" : "default" }}
              title={(manual ? "Set by hand. " : isFee ? "No-split fee: Ghana is charged 100% — their cost = sell (or the real cost if higher). " : "Same as cost. ")
                + (base ? "Click to change." : "")}>
              {manual && <span style={{ fontSize:10, marginRight:4 }}>✎</span>}
              {v > 0 ? fmt(v) : <span style={{ color:"var(--text-muted)" }}>—</span>}
            </td>);
        };
        return (
          <section id="internal-charges" className="form-section" style={{ borderColor:"rgba(251,191,36,0.2)", background:"rgba(251,191,36,0.03)", scrollMarginTop:16 }}>
            <div style={{ display:"flex", alignItems:"center", gap:8, marginBottom:12 }}>
              <span style={{ fontSize:10, fontWeight:800, letterSpacing:1.5, textTransform:"uppercase",
                color:"#fbbf24", background:"rgba(251,191,36,0.15)", border:"1px solid rgba(251,191,36,0.3)",
                padding:"2px 8px", borderRadius:6 }}>🔒 Internal — Not Printed</span>
            </div>
            <table style={{ width:"100%", borderCollapse:"collapse", fontSize:13 }}>
              <thead>
                <tr style={{ borderBottom:"1px solid var(--border)" }}>
                  <th style={{ textAlign:"left",  padding:"4px 8px", fontSize:11, color:"var(--text-muted)", fontWeight:600 }}>Item</th>
                  <th style={{ textAlign:"right", padding:"4px 8px", fontSize:11, color:"var(--accent)",    fontWeight:600 }}>Sell</th>
                  <th style={{ textAlign:"right", padding:"4px 8px", fontSize:11, color:"#f87171",          fontWeight:600 }}>Cost</th>
                  {isGhanaOrder && <th style={{ textAlign:"right", padding:"4px 8px", fontSize:11, color:"#fb923c", fontWeight:600 }} title="Cost used for the Ghana split: real cost for freight, sell price for no-split fees">Ghana Cost</th>}
                  <th style={{ textAlign:"right", padding:"4px 8px", fontSize:11, color:"#34d399",          fontWeight:600 }}>Profit</th>
                  <th style={{ width:28 }}></th>
                </tr>
              </thead>
              <tbody>
                {/* Towing row — edit button */}
                {(() => {
                  const editing = editingInternalRow === "towing";
                  const isSelfDispatch = (order.dispatchMethod || "") === "Self Dispatch";
                  return (
                    <tr style={{ borderBottom:"1px solid var(--border)" }}>
                      <td style={{ padding:"5px 8px" }}>
                        <div style={{ fontWeight:600 }}>
                          Towing
                          {isSelfDispatch && (
                            <span style={{ marginLeft:6, fontSize:10, fontWeight:700,
                              background:"rgba(217,119,6,0.15)", color:"#d97706",
                              border:"1px solid rgba(217,119,6,0.35)", borderRadius:4,
                              padding:"1px 5px" }}>Self Tow</span>
                          )}
                        </div>
                        {(order.pickupLocation || order.pickupCity) && (
                          <div style={{ fontSize:10, color:"var(--text-muted)", marginTop:1 }}>
                            {(() => {
                              const loc = order.pickupLocation || "";
                              const city = order.pickupCity || "";
                              const state = order.pickupState || "";
                              // Build "COPART JOBSTOWN, NJ" style label
                              const cityState = [city, state].filter(Boolean).join(", ");
                              const full = loc && cityState && !loc.toUpperCase().includes(city.toUpperCase())
                                ? `${loc} — ${cityState}`
                                : loc || cityState;
                              return full;
                            })()}
                            {order.deliveryLocation ? ` → ${order.deliveryLocation}` : ""}
                          </div>
                        )}
                      </td>
                      {editing ? (
                        <>
                          <td style={{ padding:"4px 6px" }}>
                            <input key={`ts-${charges.towingCharge}`} type="number" autoFocus
                              defaultValue={charges.towingCharge || ""}
                              onBlur={e => { saveInternalField("towingCharge", e.target.value); }}
                              style={inpStyle("var(--accent)")} placeholder="0" />
                          </td>
                          <td style={{ padding:"4px 6px" }}>
                            <input key={`tc-${charges.towingCost}`} type="number"
                              defaultValue={charges.towingCost || ""}
                              onBlur={e => { saveInternalField("towingCost", e.target.value); }}
                              style={inpStyle("#f87171")} placeholder="0" />
                          </td>
                        </>
                      ) : (
                        <>
                          <td style={{ textAlign:"right", padding:"5px 8px", color:"var(--accent)", fontWeight:700 }}>
                            {towSell > 0 ? fmt(towSell) : (
                              isSelfDispatch
                                ? <span onClick={() => setEditingInternalRow("towing")}
                                    style={{ color:"#d97706", fontSize:11, cursor:"pointer", textDecoration:"underline dotted" }}>
                                    + Add price
                                  </span>
                                : <span style={{ color:"var(--text-muted)" }}>—</span>
                            )}
                          </td>
                          <td style={{ textAlign:"right", padding:"5px 8px", color:"#f87171", fontWeight:700 }}>
                            {towCost > 0 ? fmt(towCost) : <span style={{ color:"var(--text-muted)" }}>—</span>}
                          </td>
                        </>
                      )}
                      {gCell(gVal("towing", ghanaTowAuto(towSell, towCost)), false, "towing")}
                      <td style={{ textAlign:"right", padding:"5px 8px", fontWeight:700, color:pClr(towSell-towCost) }}>
                        {pStr(towSell-towCost)}{pPct(towSell-towCost, towSell)}
                      </td>
                      <td style={{ textAlign:"center", padding:"4px 6px", whiteSpace:"nowrap" }}>
                        <button onClick={() => setEditingInternalRow(editing ? null : "towing")}
                          style={{ background:"none", border:"none", cursor:"pointer",
                            color: editing ? "#34d399" : "#60a5fa", fontSize:12, padding:"2px 4px" }}>
                          {editing ? "✓" : "✏️"}
                        </button>
                        {!editing && (towSell > 0 || towCost > 0) && (
                          <button
                            onClick={async () => {
                              if (!window.confirm("Remove Towing charge?")) return;
                              await saveInternalField("towingCharge", "0");
                              await saveInternalField("towingCost", "0");
                            }}
                            title="Remove towing"
                            style={{ background:"none", border:"none", cursor:"pointer", color:"#f87171", fontSize:12, padding:"2px 4px" }}>
                            🗑
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })()}
                {/* Additional tows — added via the Additional Costs modal's "+ Add Additional Tow" */}
                {extraTows.map((tow, ti) => {
                  const sell = Number(tow.amount || 0);
                  const cost = Number(tow.cost || 0);
                  return (
                    <tr key={`extratow-${ti}`} style={{ borderBottom:"1px solid var(--border)" }}>
                      <td style={{ padding:"5px 8px", color:"var(--text-secondary)", fontStyle:"italic" }}>
                        {tow.description || "Additional Tow"}
                      </td>
                      <td style={{ textAlign:"right", padding:"5px 8px", color:"var(--accent)", fontWeight:700 }}>
                        {sell > 0 ? fmt(sell) : <span style={{ color:"var(--text-muted)" }}>—</span>}
                      </td>
                      <td style={{ textAlign:"right", padding:"5px 8px", color:"#f87171", fontWeight:700 }}>
                        {cost > 0 ? fmt(cost) : <span style={{ color:"var(--text-muted)" }}>—</span>}
                      </td>
                      {gCell(cost)}
                      <td style={{ textAlign:"right", padding:"5px 8px", fontWeight:700, color:pClr(sell-cost) }}>
                        {pStr(sell-cost)}{pPct(sell-cost, sell)}
                      </td>
                      <td style={{ textAlign:"center", padding:"4px 6px" }}>
                        <button onClick={() => setShowCosts(true)} title="Edit in Additional Charges"
                          style={{ background:"none", border:"none", cursor:"pointer", color:"#60a5fa", fontSize:12, padding:"2px 4px" }}>
                          ✏️
                        </button>
                      </td>
                    </tr>
                  );
                })}
                {/* Ocean row — edit button with route lookup */}
                {(() => {
                  const editing = editingInternalRow === "ocean";

                  const openOceanEdit = () => {
                    setOceanEditForm({
                      pol:          order.pol          || "",
                      pod:          order.pod          || "",
                      shippingLine: order.shippingLine || "",
                      sell:         charges.oceanFreight || "",
                      cost:         charges.oceanCost    || "",
                      category:     charges.oceanCategory || "1",
                    });
                    setEditingInternalRow("ocean");
                  };

                  const lookupOceanPrice = async (categoryOverride) => {
                    setOceanLooking(true);
                    try {
                      const isCont = /container/i.test(order?.requestType || "");
                      const rates = (await fetch(`${API}/api/pricing?type=ocean`).then(r => r.json()))
                        .filter(r => isCont ? String(r.requestType || "").toUpperCase() === "CONTAINER" : String(r.requestType || "").toUpperCase() !== "CONTAINER");
                      const pol = (oceanEditForm.pol || "").toUpperCase();
                      const pod = (oceanEditForm.pod || "").toUpperCase();
                      const sl  = (oceanEditForm.shippingLine || "").toUpperCase();
                      const cat = categoryOverride || oceanEditForm.category || "1";
                      const match =
                        rates.find(r => (r.pol||"").toUpperCase()===pol && (r.pod||"").toUpperCase()===pod && (r.shippingLine||"").toUpperCase()===sl && r.category===cat) ||
                        rates.find(r => (r.pol||"").toUpperCase()===pol && (r.pod||"").toUpperCase()===pod && r.category===cat) ||
                        rates.find(r => (r.pol||"").toUpperCase()===pol && (r.pod||"").toUpperCase()===pod && (r.shippingLine||"").toUpperCase()===sl) ||
                        rates.find(r => (r.pol||"").toUpperCase()===pol && (r.pod||"").toUpperCase()===pod);
                      if (match) {
                        setOceanEditForm(f => ({ ...f, sell: String(match.portPrice||""), cost: String(match.cost||"") }));
                        setMessage(`✅ Cat. ${cat} price found: $${match.portPrice}`);
                      } else {
                        setMessage("⚠️ No pricing found for that route");
                      }
                    } catch { setMessage("⚠️ Pricing lookup failed"); }
                    setOceanLooking(false);
                  };

                  const saveOceanEdit = async () => {
                    const res = await fetch(`${API}/api/orders/${id}`, {
                      method:  "PUT",
                      headers: { "Content-Type": "application/json" },
                      body:    JSON.stringify({
                        pol:          oceanEditForm.pol.toUpperCase(),
                        pod:          oceanEditForm.pod.toUpperCase(),
                        shippingLine: oceanEditForm.shippingLine.toUpperCase(),
                        charges: { ...charges, oceanFreight: oceanEditForm.sell, oceanCost: oceanEditForm.cost, oceanCategory: oceanEditForm.category },
                      }),
                    });
                    const data = await res.json();
                    if (res.ok) { setOrder(data); setCharges(data.charges || {}); }
                    setEditingInternalRow(null);
                  };

                  const currentCat = charges.oceanCategory || "1";

                  return (
                    <tr style={{ borderBottom:"1px solid var(--border)" }}>
                      <td style={{ padding:"5px 8px" }}>
                        {editing ? (
                          <div style={{ display:"flex", flexDirection:"column", gap:4 }}>
                            <div style={{ display:"flex", gap:4, alignItems:"center" }}>
                              <input value={oceanEditForm.pol}
                                onChange={e => setOceanEditForm(f => ({ ...f, pol: e.target.value.toUpperCase() }))}
                                placeholder="POL"
                                style={{ width:60, padding:"3px 6px", fontSize:12, borderRadius:5,
                                  border:"1px solid var(--border)", background:"var(--bg-input)", color:"var(--text-primary)",
                                  textTransform:"uppercase" }} />
                              <span style={{ color:"var(--text-muted)", fontSize:12 }}>→</span>
                              <input value={oceanEditForm.pod}
                                onChange={e => setOceanEditForm(f => ({ ...f, pod: e.target.value.toUpperCase() }))}
                                placeholder="POD"
                                style={{ width:60, padding:"3px 6px", fontSize:12, borderRadius:5,
                                  border:"1px solid var(--border)", background:"var(--bg-input)", color:"var(--accent)",
                                  textTransform:"uppercase" }} />
                              {/* Category toggle */}
                              <div style={{ display:"flex", borderRadius:5, overflow:"hidden", border:"1px solid var(--border)", flexShrink:0 }}>
                                {["1","2"].map(cat => (
                                  <button key={cat} onClick={() => {
                                    setOceanEditForm(f => ({ ...f, category: cat }));
                                    lookupOceanPrice(cat);
                                  }}
                                    style={{ padding:"3px 8px", fontSize:11, border:"none", cursor:"pointer", fontWeight:700,
                                      background: oceanEditForm.category === cat ? "#7c3aed" : "var(--bg-panel)",
                                      color:      oceanEditForm.category === cat ? "white"   : "var(--text-muted)" }}>
                                    Cat {cat}
                                  </button>
                                ))}
                              </div>
                            </div>
                            <div style={{ display:"flex", gap:4, alignItems:"center" }}>
                              <input value={oceanEditForm.shippingLine}
                                onChange={e => setOceanEditForm(f => ({ ...f, shippingLine: e.target.value.toUpperCase() }))}
                                placeholder="Shipping Line"
                                style={{ flex:1, padding:"3px 6px", fontSize:12, borderRadius:5,
                                  border:"1px solid var(--border)", background:"var(--bg-input)", color:"var(--text-primary)",
                                  textTransform:"uppercase" }} />
                              <button onClick={lookupOceanPrice} disabled={oceanLooking}
                                style={{ padding:"3px 8px", fontSize:11, borderRadius:5, border:"none",
                                  background:"#7c3aed", color:"white", cursor:"pointer", fontWeight:600, whiteSpace:"nowrap" }}>
                                {oceanLooking ? "…" : "🔍 Lookup"}
                              </button>
                            </div>
                          </div>
                        ) : (
                          <>
                            <div style={{ fontWeight:600 }}>Ocean Freight</div>
                            <div style={{ fontSize:10, color:"var(--text-muted)", marginTop:1, display:"flex", gap:8, flexWrap:"wrap" }}>
                              {order.pol && order.pod && <span>{order.pol} → {order.pod}</span>}
                              {order.shippingLine && <span>· {order.shippingLine}</span>}
                              <span style={{ color:"#a78bfa", fontWeight:700 }}>Cat. {currentCat}</span>
                            </div>
                          </>
                        )}
                      </td>
                      {editing ? (
                        <>
                          <td style={{ padding:"4px 6px" }}>
                            <input type="number" value={oceanEditForm.sell}
                              onChange={e => setOceanEditForm(f => ({ ...f, sell: e.target.value }))}
                              style={inpStyle("var(--accent)")} placeholder="0" />
                          </td>
                          <td style={{ padding:"4px 6px" }}>
                            <input type="number" value={oceanEditForm.cost}
                              onChange={e => setOceanEditForm(f => ({ ...f, cost: e.target.value }))}
                              style={inpStyle("#f87171")} placeholder="0" />
                          </td>
                        </>
                      ) : (
                        <>
                          <td style={{ textAlign:"right", padding:"5px 8px", color:"var(--accent)", fontWeight:700 }}>
                            {ocnSell > 0 ? fmt(ocnSell) : <span style={{ color:"var(--text-muted)" }}>—</span>}
                          </td>
                          <td style={{ textAlign:"right", padding:"5px 8px", color:"#f87171", fontWeight:700 }}>
                            {ocnCost > 0 ? fmt(ocnCost) : <span style={{ color:"var(--text-muted)" }}>—</span>}
                          </td>
                        </>
                      )}
                      {gCell(gVal("ocean", ocnCost), false, "ocean")}
                      <td style={{ textAlign:"right", padding:"5px 8px", fontWeight:700, color:pClr(ocnSell-ocnCost) }}>
                        {pStr(ocnSell-ocnCost)}{pPct(ocnSell-ocnCost, ocnSell)}
                      </td>
                      <td style={{ textAlign:"center", padding:"4px 6px", whiteSpace:"nowrap" }}>
                        {editing ? (
                          <>
                            <button onClick={saveOceanEdit}
                              style={{ background:"none", border:"none", cursor:"pointer", color:"#34d399", fontSize:12, padding:"2px 4px" }}>
                              ✓
                            </button>
                            <button onClick={() => setEditingInternalRow(null)}
                              style={{ background:"none", border:"none", cursor:"pointer", color:"#f87171", fontSize:12, padding:"2px 4px" }}>
                              ✕
                            </button>
                          </>
                        ) : (
                          <>
                            <button onClick={openOceanEdit}
                              style={{ background:"none", border:"none", cursor:"pointer", color:"#60a5fa", fontSize:12, padding:"2px 4px" }}>
                              ✏️
                            </button>
                            {(ocnSell > 0 || ocnCost > 0) && (
                              <button
                                onClick={async () => {
                                  if (!window.confirm("Remove Ocean Freight charge?")) return;
                                  await saveInternalField("oceanFreight", "");
                                  await saveInternalField("oceanCost", "");
                                }}
                                title="Remove ocean freight"
                                style={{ background:"none", border:"none", cursor:"pointer", color:"#f87171", fontSize:12, padding:"2px 4px" }}>
                                🗑
                              </button>
                            )}
                          </>
                        )}
                      </td>
                    </tr>
                  );
                })()}
                {/* Additional fee rows from charges (set via Additional Charges modal) */}
                {activeFeeRows.map(([key, label]) => {
                  const sell    = Number(charges[key] || 0);
                  const cost    = Number(charges[key + "Cost"] || 0);
                  const profit  = sell - cost;
                  const editing = editingFeeKey === key;
                  const feeNoSplit   = NO_SPLIT_FEES.includes(key);
                  const feeGhanaCost = gFee(key);
                  return (
                    <tr key={key} style={{ borderBottom:"1px solid var(--border)" }}>
                      <td style={{ padding:"5px 8px", color:"var(--text-secondary)", fontStyle:"italic" }}>
                        <div>{label}</div>
                        {charges[key + "Desc"] && (
                          <div style={{ fontSize:10, color:"var(--text-muted)", fontStyle:"normal", marginTop:1 }}>
                            {charges[key + "Desc"]}
                          </div>
                        )}
                      </td>
                      {editing ? (
                        <>
                          {/* Sell input */}
                          <td style={{ padding:"4px 6px" }}>
                            <input
                              key={`fee-sell-${key}`}
                              type="number"
                              autoFocus
                              defaultValue={sell || ""}
                              placeholder="Sell"
                              onBlur={async e => { await saveInternalField(key, e.target.value); }}
                              onKeyDown={e => { if (e.key === "Escape") setEditingFeeKey(null); }}
                              style={{ ...inpStyle("var(--accent)"), width:"100%" }}
                            />
                          </td>
                          {/* Cost input */}
                          <td style={{ padding:"4px 6px" }}>
                            <input
                              key={`fee-cost-${key}`}
                              type="number"
                              defaultValue={cost || ""}
                              placeholder="Cost"
                              onBlur={async e => { await saveInternalField(key + "Cost", e.target.value); }}
                              onKeyDown={e => { if (e.key === "Escape") setEditingFeeKey(null); }}
                              style={{ ...inpStyle("#f87171"), width:"100%" }}
                            />
                          </td>
                          {gCell(feeGhanaCost, feeNoSplit, key)}
                          <td style={{ padding:"5px 8px" }}></td>
                        </>
                      ) : (
                        <>
                          <td style={{ textAlign:"right", padding:"5px 8px", color:"var(--accent)", fontWeight:700 }}>
                            {fmt(sell)}
                          </td>
                          <td style={{ textAlign:"right", padding:"5px 8px", color:"#f87171", fontWeight:700 }}>
                            {cost > 0 ? fmt(cost) : <span style={{ color:"var(--text-muted)" }}>—</span>}
                          </td>
                          {gCell(feeGhanaCost, feeNoSplit, key)}
                          <td style={{ textAlign:"right", padding:"5px 8px", fontWeight:700, color:pClr(profit) }}>
                            {cost > 0 ? <>{pStr(profit)}{pPct(profit, sell)}</> : <span style={{ color:"var(--text-muted)" }}>—</span>}
                          </td>
                        </>
                      )}
                      <td style={{ textAlign:"center", whiteSpace:"nowrap", padding:"4px 6px" }}>
                        <button
                          onClick={() => setEditingFeeKey(editing ? null : key)}
                          title={editing ? "Done" : "Edit"}
                          style={{ background:"none", border:"none", cursor:"pointer",
                            color: editing ? "#34d399" : "#60a5fa", fontSize:12, padding:"2px 4px" }}>
                          {editing ? "✓" : "✏️"}
                        </button>
                        {!editing && (
                          <button
                            onClick={async () => {
                              await saveInternalField(key, "0");
                              setEditingFeeKey(null);
                            }}
                            title="Remove fee"
                            style={{ background:"none", border:"none", cursor:"pointer", color:"#f87171", fontSize:12, padding:"2px 4px" }}>
                            🗑
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
                {drvFees.map((f, fi) => {
                  const sell = driverFeeSell(f), cost = driverFeeCost(f);
                  return (
                    <tr key={`drv-${fi}`} style={{ borderBottom:"1px solid var(--border)" }}>
                      <td style={{ padding:"5px 8px", color:"var(--text-secondary)", fontStyle:"italic" }}>{f.description}</td>
                      <td style={{ textAlign:"right", padding:"5px 8px", color:"var(--accent)", fontWeight:700 }}>
                        {sell > 0 ? fmt(sell) : <span style={{ color:"var(--text-muted)" }}>—</span>}
                      </td>
                      <td style={{ textAlign:"right", padding:"5px 8px", color:"#f87171", fontWeight:700 }}>
                        {cost > 0 ? fmt(cost) : <span style={{ color:"var(--text-muted)" }}>—</span>}
                      </td>
                      {gCell(cost)}
                      <td style={{ textAlign:"right", padding:"5px 8px", fontWeight:700, color:pClr(sell-cost) }}>
                        {pStr(sell-cost)}{pPct(sell-cost, sell)}
                      </td>
                      <td style={{ textAlign:"center", padding:"4px 6px" }}>
                        <button title="Edit fee"
                          onClick={() => setFeeForm({ index: fi, description: f.description, cost: String(cost || ""), sell: String(sell || "") })}
                          style={{ background:"none", border:"none", cursor:"pointer", color:"#60a5fa", fontSize:12, padding:"2px 4px" }}>
                          ✏️
                        </button>
                      </td>
                    </tr>
                  );
                })}
                {/* Discount — read-only here; edit it via the Invoices tab's Edit modal */}
                {discountAmt !== 0 && (
                  <tr style={{ borderBottom:"1px solid var(--border)" }}>
                    <td style={{ padding:"5px 8px", color:"var(--text-secondary)", fontStyle:"italic" }}>
                      <div>Discount</div>
                      {charges.discountDesc && (
                        <div style={{ fontSize:10, color:"var(--text-muted)", fontStyle:"normal", marginTop:1 }}>
                          {charges.discountDesc}
                        </div>
                      )}
                      <div style={{ fontSize:9, color:"var(--text-muted)", marginTop:1 }}>Edit from Invoices tab</div>
                    </td>
                    <td style={{ textAlign:"right", padding:"5px 8px", color:"#f87171", fontWeight:700 }}>
                      -{fmt(discountAmt)}
                    </td>
                    <td style={{ textAlign:"right", padding:"5px 8px", color:"var(--text-muted)" }}>—</td>
                    {isGhanaOrder && <td style={{ textAlign:"right", padding:"5px 8px", color:"var(--text-muted)" }}>—</td>}
                    <td style={{ textAlign:"right", padding:"5px 8px", fontWeight:700, color:"#f87171" }}>
                      -{fmt(discountAmt)}
                    </td>
                    <td></td>
                  </tr>
                )}
              </tbody>
              <tfoot>
                <tr style={{ borderTop:"2px solid var(--border)", background:"var(--bg-panel)" }}>
                  <td style={{ padding:"8px 8px", fontWeight:700, fontSize:12 }}>Total</td>
                  <td style={{ textAlign:"right", padding:"8px 8px", color:"var(--accent)", fontWeight:800 }}>{totSell>0?fmt(totSell):"—"}</td>
                  <td style={{ textAlign:"right", padding:"8px 8px", color:"#f87171",      fontWeight:800 }}>{totCost>0?fmt(totCost):"—"}</td>
                  {isGhanaOrder && <td style={{ textAlign:"right", padding:"8px 8px", color:"#fb923c", fontWeight:800 }}>{ghanaCost>0?fmt(ghanaCost):"—"}</td>}
                  <td style={{ textAlign:"right", padding:"8px 8px", fontWeight:800, fontSize:15, color:pClr(totProfit) }}>{pStr(totProfit)}{pPct(totProfit, totSell)}</td>
                  <td></td>
                </tr>
                {isGhanaOrder && (
                  <tr style={{ borderTop:"1px solid var(--border-muted)" }}>
                    <td style={{ padding:"6px 8px", fontSize:12, color:"var(--text-secondary)" }} colSpan={4}>
                      Freight profit — split with Ghana
                      <span style={{ fontSize:11, color:"var(--text-muted)", marginLeft:6 }}>(sell − Ghana Cost; additional fees not split)</span>
                    </td>
                    <td style={{ textAlign:"right", padding:"6px 8px", fontWeight:800, color:pClr(splitProfit), whiteSpace:"nowrap" }}>
                      <span style={{ fontSize:11, fontWeight:700, color:"#fb923c", marginRight:8 }}>Ghana split</span>
                      {pStr(splitProfit)}{pPct(splitProfit, totSell)}
                    </td>
                    <td></td>
                  </tr>
                )}
                {isGhanaOrder && nsLosses.length > 0 && (
                  <tr style={{ background:"rgba(248,113,113,0.08)" }}>
                    <td style={{ padding:"6px 8px", fontSize:12, fontWeight:700, color:"#f87171" }} colSpan={4}>
                      ⚠ Fee costs more than charged — raise the sell: {nsLosses.map(x => `${x.label} (sell ${fmt(x.sell)}, cost ${fmt(x.cost)})`).join("; ")}
                    </td>
                    <td style={{ textAlign:"right", padding:"6px 8px", fontWeight:800, color:"#f87171" }}>{pStr(nsLossTot)}</td>
                    <td></td>
                  </tr>
                )}
              </tfoot>
            </table>

            {/* Bottom bar: additional charges left, invoice right */}
            <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginTop:12, gap:8, flexWrap:"wrap" }}>
              <button onClick={() => setShowCosts(true)}
                style={{ padding:"8px 16px", borderRadius:8, border:"none",
                  background:"#b45309", color:"white", cursor:"pointer", fontSize:13, fontWeight:600 }}>
                💰 Additional Charges
              </button>
              <button onClick={openInvoiceModal}
                style={{ padding:"8px 18px", borderRadius:8, border:"none",
                  background:"#2563eb", color:"white", cursor:"pointer", fontSize:13, fontWeight:700,
                  whiteSpace:"nowrap", position:"relative" }}>
                🧾 Generate Invoice
                {(order?.pendingInvoiceItems?.length > 0) && (
                  <span style={{
                    position:"absolute", top:-7, right:-7, background:"#f59e0b", color:"#000",
                    borderRadius:"50%", width:18, height:18, fontSize:11, fontWeight:800,
                    display:"flex", alignItems:"center", justifyContent:"center", lineHeight:1,
                  }}>{order.pendingInvoiceItems.length}</span>
                )}
              </button>
            </div>
          </section>
        );
      })()}

      {/* ── P&L Summary ─────────────────────────────── */}
      {(() => {
        const plTowSell = Number(charges.towingCharge || 0);
        const plOcnSell = Number(charges.oceanFreight || 0);
        const plFeeRows = feeRows.filter(([k]) => Number(charges[k] || 0) > 0);
        const plFeeRev  = plFeeRows.reduce((s,[k]) => s + Number(charges[k]||0), 0);
        const plDrv     = charges.driverFees || [];
        const plRev     = plTowSell + plOcnSell + plFeeRev + plDrv.reduce((s,f) => s + driverFeeSell(f), 0);
        const plTowCost = Number(charges.towingCost || 0);
        const plOcnCost = Number(charges.oceanCost  || 0);
        const plFeeCost = plFeeRows.reduce((s,[k]) => s + Number(charges[k+"Cost"]||0), 0);
        const plExp     = plTowCost + plOcnCost + plFeeCost + plDrv.reduce((s,f) => s + driverFeeCost(f), 0);
        const plNet     = plRev - plExp;
        const plMargin  = plRev > 0 ? ((plNet / plRev) * 100).toFixed(1) : "0.0";
        // Ghana split (same as the internal charges table): sell − Ghana Cost
        const plGhana = (() => {
          const isG = ["DORLDORGLOBALGHANA","DORLDORGHANA"].includes((order?.customerName || "").toUpperCase().replace(/[^A-Z]/g, ""))
            || String(order?.source || "").toUpperCase() === "GHANA OFFICE"
            || /\b(TEMA|ACCRA|TAKORADI|GHANA)\b/i.test(String(order?.pod || ""));
          if (!isG) return null;
          const n = v => Number(v || 0) || 0;
          const ov = base => { const v = charges[base + "GhanaCost"]; return v === undefined || v === null || String(v).trim() === "" ? null : n(v); };
          const gv = (base, auto) => { const o = ov(base); return o !== null ? o : auto; };
          const xt = Array.isArray(charges.extraTows) ? charges.extraTows : [];
          const fees = feeRows.filter(([k]) => n(charges[k]) > 0 || n(charges[k + "Cost"]) > 0);
          const sell = n(charges.towingCharge) + n(charges.oceanFreight) + xt.reduce((s,t) => s + n(t.amount), 0)
            + (charges.driverFees || []).reduce((s,f) => s + driverFeeSell(f), 0)
            + fees.reduce((s,[k]) => s + n(charges[k]), 0) + n(charges.discount);
          const gCost = gv("towing", ghanaTowAuto(n(charges.towingCharge), n(charges.towingCost))) + gv("ocean", n(charges.oceanCost)) + xt.reduce((s,t) => s + n(t.cost), 0)
            + (charges.driverFees || []).reduce((s,f) => s + driverFeeCost(f), 0)
            + fees.reduce((s,[k]) => { const sl = Math.max(0, n(charges[k])), c = n(charges[k+"Cost"]);
                return s + gv(k, NO_SPLIT_FEES.includes(k) ? Math.max(sl, c) : c); }, 0);
          return { sell, ghanaCost: gCost, split: sell - gCost };
        })();

        const paidInvs  = orderInvoices.filter(i => i.status === "paid");
        const cashRev   = paidInvs.reduce((s,i) => s + Number(i.total||0), 0);
        const cashNet   = cashRev - plExp;
        const cashMargin = cashRev > 0 ? ((cashNet / cashRev) * 100).toFixed(1) : "0.0";

        const fm = v => (v < 0 ? "-" : "") + "$" + Math.abs(Number(v)||0).toLocaleString(undefined,{minimumFractionDigits:2,maximumFractionDigits:2});
        const nc = n => n >= 0 ? "#34d399" : "#f87171";
        const rowStyle = (indent) => ({ display:"flex", justifyContent:"space-between", padding:"7px 0", borderBottom:"1px solid var(--border-muted)", marginLeft: indent ? 16 : 0 });
        const headStyle = (color) => ({ fontSize:11, fontWeight:700, color, textTransform:"uppercase", letterSpacing:".08em", padding:"14px 0 6px" });

        return (
          <section className="form-section" style={{ gridColumn:"1 / -1" }}>
            <div style={{ display:"flex", alignItems:"center", justifyContent:"space-between", marginBottom: showPnl ? 16 : 0, cursor:"pointer" }}
              onClick={() => setShowPnl(p => !p)}>
              <h2 style={{ margin:0 }}>P&amp;L Summary</h2>
              <span style={{ fontSize:11, color:"var(--text-muted)", userSelect:"none" }}>
                {showPnl ? "▲ Collapse" : "▼ Expand"}
              </span>
            </div>
            {!showPnl ? null : <>
            <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:20 }}>

              {/* Accrual */}
              <div>
                <div style={{ display:"flex", alignItems:"center", gap:8, marginBottom:10 }}>
                  <span style={{ fontSize:11, padding:"3px 12px", borderRadius:20, background:"rgba(99,102,241,0.15)", color:"#818cf8", border:"1px solid #818cf833" }}>Accrual Basis</span>
                  <span style={{ fontSize:11, color:"var(--text-muted)" }}>earned when charged</span>
                </div>
                <div style={{ background:"var(--bg-panel)", borderRadius:12, padding:"20px 24px", border:"1px solid var(--border)" }}>
                  <div style={headStyle("#34d399")}>Income</div>
                  {plTowSell > 0 && <div style={rowStyle(true)}><span style={{fontSize:13,color:"var(--text-secondary)"}}>Towing / Transport</span><span style={{fontSize:13,fontFamily:"monospace"}}>{fm(plTowSell)}</span></div>}
                  {plOcnSell > 0 && <div style={rowStyle(true)}><span style={{fontSize:13,color:"var(--text-secondary)"}}>Ocean Freight</span><span style={{fontSize:13,fontFamily:"monospace"}}>{fm(plOcnSell)}</span></div>}
                  {plFeeRows.map(([k,lbl]) => (
                    <div key={k} style={rowStyle(true)}><span style={{fontSize:13,color:"var(--text-secondary)"}}>{lbl}</span><span style={{fontSize:13,fontFamily:"monospace"}}>{fm(Number(charges[k]||0))}</span></div>
                  ))}
                  {plDrv.map((f,i) => driverFeeSell(f) > 0 && <div key={"di"+i} style={rowStyle(true)}><span style={{fontSize:13,color:"var(--text-secondary)"}}>{f.description}</span><span style={{fontSize:13,fontFamily:"monospace"}}>{fm(driverFeeSell(f))}</span></div>)}
                  {plRev === 0 && <div style={{fontSize:12,color:"var(--text-muted)",padding:"8px 0 8px 16px"}}>No revenue recorded</div>}
                  <div style={{borderTop:"1px solid var(--border)",marginTop:4}}/>
                  <div style={rowStyle(false)}><span style={{fontSize:13,fontWeight:700,color:"var(--text-secondary)"}}>Total Income</span><span style={{fontSize:13,fontWeight:700,color:"#34d399",fontFamily:"monospace"}}>{fm(plRev)}</span></div>

                  <div style={headStyle("#f87171")}>Expenses</div>
                  {plTowCost > 0 && <div style={rowStyle(true)}><span style={{fontSize:13,color:"var(--text-secondary)"}}>Towing / Transport</span><span style={{fontSize:13,fontFamily:"monospace"}}>{fm(plTowCost)}</span></div>}
                  {plOcnCost > 0 && <div style={rowStyle(true)}><span style={{fontSize:13,color:"var(--text-secondary)"}}>Ocean Freight</span><span style={{fontSize:13,fontFamily:"monospace"}}>{fm(plOcnCost)}</span></div>}
                  {plFeeRows.map(([k,lbl]) => Number(charges[k+"Cost"]||0) > 0 && (
                    <div key={k+"c"} style={rowStyle(true)}><span style={{fontSize:13,color:"var(--text-secondary)"}}>{lbl}</span><span style={{fontSize:13,fontFamily:"monospace"}}>{fm(Number(charges[k+"Cost"]||0))}</span></div>
                  ))}
                  {plDrv.map((f,i) => driverFeeCost(f) > 0 && <div key={"dc"+i} style={rowStyle(true)}><span style={{fontSize:13,color:"var(--text-secondary)"}}>{f.description}</span><span style={{fontSize:13,fontFamily:"monospace"}}>{fm(driverFeeCost(f))}</span></div>)}
                  {plExp === 0 && <div style={{fontSize:12,color:"var(--text-muted)",padding:"8px 0 8px 16px"}}>No cost data entered</div>}
                  <div style={{borderTop:"1px solid var(--border)",marginTop:4}}/>
                  <div style={rowStyle(false)}><span style={{fontSize:13,fontWeight:700,color:"var(--text-secondary)"}}>Total Expenses</span><span style={{fontSize:13,fontWeight:700,color:"#f87171",fontFamily:"monospace"}}>{fm(plExp)}</span></div>

                  <div style={{borderTop:"2px solid var(--border)",marginTop:16,paddingTop:14}}>
                    <div style={{display:"flex",justifyContent:"space-between",alignItems:"center"}}>
                      <span style={{fontSize:15,fontWeight:800}}>Net Profit / (Loss)</span>
                      <span style={{fontSize:20,fontWeight:800,fontFamily:"monospace",color:nc(plNet)}}>{fm(plNet)}</span>
                    </div>
                    <div style={{display:"flex",justifyContent:"space-between",marginTop:8}}>
                      <span style={{fontSize:12,color:"var(--text-muted)"}}>Gross Margin</span>
                      <span style={{fontSize:13,fontWeight:600,color:nc(plNet)}}>{plMargin}%</span>
                    </div>
                    {plGhana && (
                      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginTop:10,paddingTop:10,borderTop:"1px dashed var(--border)"}}
                        title={`Sell ${fm(plGhana.sell)} − Ghana Cost ${fm(plGhana.ghanaCost)}`}>
                        <span style={{fontSize:13,fontWeight:700,color:"#fb923c"}}>Ghana Split</span>
                        <span style={{fontSize:15,fontWeight:800,fontFamily:"monospace",color:plGhana.split>=0?"#fb923c":"#f87171"}}>
                          {fm(plGhana.split)}
                          {plGhana.sell > 0 && <span style={{fontSize:12,fontWeight:600,marginLeft:6}}>({(plGhana.split/plGhana.sell*100).toFixed(1)}%)</span>}
                        </span>
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* Cash */}
              <div>
                <div style={{ display:"flex", alignItems:"center", gap:8, marginBottom:10 }}>
                  <span style={{ fontSize:11, padding:"3px 12px", borderRadius:20, background:"rgba(34,211,153,0.15)", color:"#34d399", border:"1px solid #34d39933" }}>Cash Basis</span>
                  <span style={{ fontSize:11, color:"var(--text-muted)" }}>{paidInvs.length} of {orderInvoices.length} invoice{orderInvoices.length !== 1 ? "s" : ""} paid</span>
                </div>
                <div style={{ background:"var(--bg-panel)", borderRadius:12, padding:"20px 24px", border:"1px solid var(--border)" }}>
                  <div style={headStyle("#34d399")}>Income</div>
                  {paidInvs.length > 0
                    ? paidInvs.map(inv => (
                        <div key={inv._id} style={rowStyle(true)}><span style={{fontSize:13,color:"var(--text-secondary)"}}>Invoice {inv.invoiceNumber}</span><span style={{fontSize:13,fontFamily:"monospace"}}>{fm(Number(inv.total||0))}</span></div>
                      ))
                    : <div style={{fontSize:12,color:"var(--text-muted)",padding:"8px 0 8px 16px"}}>No paid invoices yet</div>
                  }
                  <div style={{borderTop:"1px solid var(--border)",marginTop:4}}/>
                  <div style={rowStyle(false)}><span style={{fontSize:13,fontWeight:700,color:"var(--text-secondary)"}}>Total Collected</span><span style={{fontSize:13,fontWeight:700,color:"#34d399",fontFamily:"monospace"}}>{fm(cashRev)}</span></div>

                  <div style={headStyle("#f87171")}>Expenses</div>
                  {plTowCost > 0 && <div style={rowStyle(true)}><span style={{fontSize:13,color:"var(--text-secondary)"}}>Towing / Transport</span><span style={{fontSize:13,fontFamily:"monospace"}}>{fm(plTowCost)}</span></div>}
                  {plOcnCost > 0 && <div style={rowStyle(true)}><span style={{fontSize:13,color:"var(--text-secondary)"}}>Ocean Freight</span><span style={{fontSize:13,fontFamily:"monospace"}}>{fm(plOcnCost)}</span></div>}
                  {plFeeRows.map(([k,lbl]) => Number(charges[k+"Cost"]||0) > 0 && (
                    <div key={k+"cc"} style={rowStyle(true)}><span style={{fontSize:13,color:"var(--text-secondary)"}}>{lbl}</span><span style={{fontSize:13,fontFamily:"monospace"}}>{fm(Number(charges[k+"Cost"]||0))}</span></div>
                  ))}
                  {plDrv.map((f,i) => driverFeeCost(f) > 0 && <div key={"dc"+i} style={rowStyle(true)}><span style={{fontSize:13,color:"var(--text-secondary)"}}>{f.description}</span><span style={{fontSize:13,fontFamily:"monospace"}}>{fm(driverFeeCost(f))}</span></div>)}
                  {plExp === 0 && <div style={{fontSize:12,color:"var(--text-muted)",padding:"8px 0 8px 16px"}}>No cost data entered</div>}
                  <div style={{borderTop:"1px solid var(--border)",marginTop:4}}/>
                  <div style={rowStyle(false)}><span style={{fontSize:13,fontWeight:700,color:"var(--text-secondary)"}}>Total Expenses</span><span style={{fontSize:13,fontWeight:700,color:"#f87171",fontFamily:"monospace"}}>{fm(plExp)}</span></div>

                  <div style={{borderTop:"2px solid var(--border)",marginTop:16,paddingTop:14}}>
                    <div style={{display:"flex",justifyContent:"space-between",alignItems:"center"}}>
                      <span style={{fontSize:15,fontWeight:800}}>Net Profit / (Loss)</span>
                      <span style={{fontSize:20,fontWeight:800,fontFamily:"monospace",color:nc(cashNet)}}>{fm(cashNet)}</span>
                    </div>
                    <div style={{display:"flex",justifyContent:"space-between",marginTop:8}}>
                      <span style={{fontSize:12,color:"var(--text-muted)"}}>Gross Margin</span>
                      <span style={{fontSize:13,fontWeight:600,color:nc(cashNet)}}>{cashMargin}%</span>
                    </div>
                  </div>
                </div>
              </div>

            </div>
            </>}
          </section>
        );
      })()}

      {/* ── Reconciliation ──────────────────────────── */}
      {(() => {
        if (!bills.length && !orderInvoices.length) return null;
        const totalExpenses = bills.reduce((s, b) => s + (b.amount || 0), 0);
        const unpaidBills   = bills.filter(b => b.status === "unpaid").reduce((s, b) => s + (b.amount || 0), 0);
        const invoiceTotal  = orderInvoices.length ? (orderInvoices[0].total || 0) : 0;
        const invoicePaid   = orderInvoices.length
          ? (orderInvoices[0].payments || []).reduce((s, p) => s + (p.amount || 0), 0)
          : 0;
        const margin        = invoiceTotal - totalExpenses;
        const marginPct     = invoiceTotal > 0 ? ((margin / invoiceTotal) * 100).toFixed(1) : null;
        const fmt = v => "$" + Math.abs(v).toLocaleString(undefined, { minimumFractionDigits:2, maximumFractionDigits:2 });
        const clr = n => n >= 0 ? "#34d399" : "#f87171";
        const issues = [];
        if (margin < 0) issues.push(`Expenses exceed invoice by ${fmt(Math.abs(margin))} — losing money on this order`);
        if (unpaidBills > 0) issues.push(`${fmt(unpaidBills)} in bills still unpaid`);
        if (invoiceTotal > 0 && invoicePaid < invoiceTotal) issues.push(`Customer still owes ${fmt(invoiceTotal - invoicePaid)}`);
        return (
          <section className="form-section" style={{ gridColumn:"1 / -1" }}>
            <h2 style={{ marginBottom:14 }}>Reconciliation</h2>
            <div style={{ display:"grid", gridTemplateColumns:"repeat(auto-fit, minmax(160px, 1fr))", gap:12, marginBottom: issues.length ? 14 : 0 }}>
              {[
                ["Invoice Total",   fmt(invoiceTotal),  invoiceTotal > 0 ? "#34d399" : "var(--text-muted)"],
                ["Total Expenses",  fmt(totalExpenses), totalExpenses > 0 ? "#f87171" : "var(--text-muted)"],
                ["Gross Margin",    (margin >= 0 ? "+" : "-") + fmt(margin), clr(margin)],
                ["Margin %",        marginPct ? `${marginPct}%` : "—", marginPct && Number(marginPct) >= 20 ? "#34d399" : "#f59e0b"],
                ["Customer Paid",   fmt(invoicePaid),   invoicePaid >= invoiceTotal && invoiceTotal > 0 ? "#34d399" : "#f59e0b"],
                ["Bills Unpaid",    fmt(unpaidBills),   unpaidBills > 0 ? "#f87171" : "#34d399"],
              ].map(([label, val, color]) => (
                <div key={label} style={{ background:"var(--bg-panel)", borderRadius:8, padding:"12px 14px", border:"1px solid var(--border)" }}>
                  <div style={{ fontSize:10, color:"var(--text-muted)", textTransform:"uppercase", letterSpacing:".06em", marginBottom:4 }}>{label}</div>
                  <div style={{ fontSize:16, fontWeight:800, fontFamily:"monospace", color }}>{val}</div>
                </div>
              ))}
            </div>
            {issues.length > 0 && (
              <div style={{ background:"rgba(220,38,38,0.07)", border:"1px solid rgba(220,38,38,0.25)", borderRadius:8, padding:"10px 14px" }}>
                {issues.map((iss, i) => (
                  <div key={i} style={{ fontSize:12, color:"#f87171", display:"flex", alignItems:"center", gap:6, marginBottom: i < issues.length-1 ? 4 : 0 }}>
                    <span>⚠</span> {iss}
                  </div>
                ))}
              </div>
            )}
          </section>
        );
      })()}

      {/* ── Bills ───────────────────────────────────── */}
      <section className="form-section">
        <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:12 }}>
          <div>
            <h2 style={{ margin:0, borderBottom:"none", paddingBottom:0 }}>Bills</h2>
            {bills.length > 0 && (
              <div style={{ display:"flex", gap:14, marginTop:6 }}>
                <span style={{ fontSize:12, color:"var(--text-muted)" }}>
                  Total:{" "}
                  <strong style={{ color:"var(--text-primary)" }}>
                    ${bills.reduce((s,b)=>s+(b.amount||0),0)
                      .toLocaleString(undefined,{minimumFractionDigits:2,maximumFractionDigits:2})}
                  </strong>
                </span>
                {bills.some(b=>b.status==="unpaid") && (
                  <span style={{ fontSize:12, color:"#f87171" }}>
                    Unpaid:{" "}
                    <strong>
                      ${bills.filter(b=>b.status==="unpaid")
                        .reduce((s,b)=>s+(b.amount||0),0)
                        .toLocaleString(undefined,{minimumFractionDigits:2,maximumFractionDigits:2})}
                    </strong>
                  </span>
                )}
              </div>
            )}
          </div>
          <div style={{ display:"flex", gap:8 }}>
            <button onClick={() => openAddBill("paste")}
              style={{ padding:"6px 12px", borderRadius:8, border:"1px solid var(--border)",
                background:"var(--bg-panel)", color:"var(--text-secondary)", cursor:"pointer", fontSize:12 }}>
              📄 From Invoice
            </button>
            <button onClick={() => openAddBill("manual")}
              style={{ padding:"6px 12px", borderRadius:8, border:"none",
                background:"#059669", color:"white", cursor:"pointer", fontSize:12 }}>
              ➕ Add Bill
            </button>
          </div>
        </div>

        {billsLoading ? (
          <p style={{ fontSize:13, color:"var(--text-muted)" }}>Loading bills…</p>
        ) : bills.length === 0 ? (
          <p style={{ margin:0, fontSize:13, color:"var(--text-muted)" }}>No bills on file for this order.</p>
        ) : (
          <table className="orders-table">
            <thead>
              <tr>
                <th>Vendor</th>
                <th>Description</th>
                <th>Invoice #</th>
                <th>Category</th>
                <th style={{ textAlign:"right" }}>Amount</th>
                <th>Status</th>
                <th>Date</th>
                <th>Files</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {bills.map(bill => (
                <React.Fragment key={bill._id}>
                <tr>
                  <td style={{ fontWeight:600 }}>
                    {bill.vendor
                      ? <a href={`/vendors?edit=${encodeURIComponent(bill.vendorAcct?.vendor || bill.vendor.trim())}`}
                          onClick={e => { e.preventDefault(); navigate(`/vendors?edit=${encodeURIComponent(bill.vendorAcct?.vendor || bill.vendor.trim())}`); }}
                          title="Open this vendor to view or edit (bank details, emails…)"
                          style={{ color:"inherit", textDecoration:"underline", textDecorationColor:"var(--border)", textUnderlineOffset:3 }}>
                          {bill.vendor}
                        </a>
                      : "—"}
                    {bill.vendor && <VendorAcct info={bill.vendorAcct} />}</td>
                  <td style={{ fontSize:12, color:"var(--text-secondary)", maxWidth:170,
                    overflow:"hidden", textOverflow:"ellipsis", whiteSpace:"nowrap" }}>
                    {bill.description}
                  </td>
                  <td style={{ fontSize:12, color:"#a78bfa", fontFamily:"monospace" }}>
                    {bill.invoiceNumber || "—"}
                  </td>
                  <td>
                    <span style={{ fontSize:11, padding:"2px 8px", borderRadius:12, fontWeight:600,
                      background:`${BILL_CAT_COLORS[bill.category]||"var(--text-secondary)"}22`,
                      color:BILL_CAT_COLORS[bill.category]||"var(--text-secondary)",
                      border:`1px solid ${BILL_CAT_COLORS[bill.category]||"var(--text-secondary)"}44` }}>
                      {bill.category}
                    </span>
                  </td>
                  <td style={{ textAlign:"right", fontWeight:700 }}>
                    ${(bill.amount||0).toLocaleString(undefined,{minimumFractionDigits:2,maximumFractionDigits:2})}
                  </td>
                  <td>
                    {bill.status === "paid"
                      ? <div style={{ display:"flex", flexDirection:"column", gap:2 }}>
                          <span style={{ fontSize:11, fontWeight:600, color: bill.paidAmount != null && bill.paidAmount < bill.amount ? "#f97316" : "#34d399" }}>
                            {bill.paidAmount != null && bill.paidAmount < bill.amount ? `Partial ($${bill.paidAmount.toFixed(2)})` : "✓ Paid"}
                          </span>
                          {bill.paidAmount != null && bill.paidAmount < bill.amount && (
                            <button onClick={() => {
                              const remaining = bill.amount - bill.paidAmount;
                              setPayConfirm({ billId: bill._id, amount: bill.amount, addTo: bill.paidAmount });
                              setPayConfirmAmt(remaining.toFixed(2));
                            }} style={{ fontSize:10, padding:"2px 7px", borderRadius:6, border:"none", background:"rgba(249,115,22,0.15)", color:"#f97316", cursor:"pointer", fontWeight:600 }}>
                              + Payment
                            </button>
                          )}
                        </div>
                      : <button onClick={() => markBillPaid(bill._id, bill.amount)}
                          style={{ fontSize:11, padding:"3px 10px", borderRadius:8, border:"none",
                            background:"rgba(5,150,105,0.15)", color:"#34d399",
                            cursor:"pointer", fontWeight:600 }}>
                          Mark Paid
                        </button>
                    }
                  </td>
                  <td style={{ fontSize:12, color:"var(--text-muted)" }}>
                    {bill.date ? new Date(bill.date).toLocaleDateString() : "—"}
                  </td>
                  <td style={{ whiteSpace:"nowrap" }}>
                    {bill.billFileName
                      ? <a href={authUrl(`/api/expenses/${bill._id}/bill`)} target="_blank" rel="noreferrer"
                          title="Bill document" style={{ fontSize:16, textDecoration:"none", marginRight:6 }}>📄</a>
                      : null}
                    {bill.receiptFileName
                      ? <a href={authUrl(`/api/expenses/${bill._id}/receipt`)} target="_blank" rel="noreferrer"
                          title="Receipt" style={{ fontSize:16, textDecoration:"none" }}>📎</a>
                      : null}
                    {!bill.billFileName && !bill.receiptFileName
                      ? <span style={{ color:"var(--text-muted)", fontSize:12 }}>—</span>
                      : null}
                  </td>
                  <td>
                    <div style={{ display:"flex", gap:6 }}>
                      <button onClick={() => openEditBill(bill)}
                        style={{ background:"none", border:"1px solid var(--border)", color:"var(--text-secondary)",
                          cursor:"pointer", fontSize:11, padding:"2px 8px", borderRadius:6 }}>
                        Edit
                      </button>
                      <button onClick={() => deleteBill(bill._id)}
                        style={{ background:"none", border:"none", color:"var(--text-muted)",
                          cursor:"pointer", fontSize:16, padding:"2px 6px" }}>
                        ×
                      </button>
                    </div>
                  </td>
                </tr>
                {/* Sub-lines for extra charges — no separator, indented */}
                {(bill.lineItems || []).map((li, idx) => (
                  <tr key={`${bill._id}-li-${idx}`} style={{ background:"var(--bg-panel)" }}>
                    <td></td>
                    <td style={{ fontSize:12, color:"var(--text-muted)", paddingLeft:24, borderTop:"none" }}>
                      ↳ {li.description}
                    </td>
                    <td colSpan={2}></td>
                    <td style={{ textAlign:"right", fontSize:12, color:"var(--text-muted)", borderTop:"none" }}>
                      ${Number(li.amount||0).toLocaleString(undefined,{minimumFractionDigits:2,maximumFractionDigits:2})}
                    </td>
                    <td colSpan={4}></td>
                  </tr>
                ))}
                </React.Fragment>
              ))}
            </tbody>
          </table>
        )}
      </section>

      {/* ── Vehicle Pics ─────────────────────────────── */}
      {(() => {
        const labelOf = (f) => (order.files || []).find(of => of.driveFileId === f.id || of.filename === f.name || of.originalName === f.name)?.label || "Document";
        // Only photos filed as Vehicle Pics (other images are often photos of documents)
        const pics = driveFiles.filter(f => /^image\//.test(f.mimeType || "") && labelOf(f) === "Vehicle Pics");
        const imgUrl = (f, thumb) => authUrl(`/api/orders/${id}/drive-image/${f.id}${thumb ? "?thumb=1" : ""}`);
        const cur = picIndex != null ? pics[picIndex] : null;
        const go = (d) => setPicIndex(i => (i + d + pics.length) % pics.length);
        return (
          <section className="form-section">
            <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:12 }}>
              <h2 style={{ margin:0, borderBottom:"none", paddingBottom:0 }}>📸 Vehicle Pics{pics.length ? ` (${pics.length})` : ""}</h2>
              <button onClick={() => document.getElementById("zone-Vehicle Pics")?.click()}
                style={{ padding:"6px 12px", borderRadius:8, border:"1px solid var(--border)", background:"var(--bg-panel)", color:"var(--text-secondary)", cursor:"pointer", fontSize:12 }}>
                {(uploadingLabels["Vehicle Pics"] || 0) > 0 ? "⏳ Uploading…" : "+ Add photos"}
              </button>
            </div>
            {pics.length === 0 ? (
              <div style={{ fontSize:13, color:"var(--text-muted)" }}>No vehicle photos yet — use + Add photos, or set an existing photo's Type to Vehicle Pics in Documents.</div>
            ) : (
              <div style={{ display:"grid", gridTemplateColumns:"repeat(auto-fill, minmax(120px, 1fr))", gap:10 }}>
                {pics.map((f, i) => (
                  <button key={f.id} onClick={() => setPicIndex(i)} title={f.name}
                    style={{ padding:0, border:"1px solid var(--border)", borderRadius:8, overflow:"hidden", background:"var(--bg-elevated)", cursor:"zoom-in", aspectRatio:"4 / 3" }}>
                    <img src={imgUrl(f, true)} alt={f.name} style={{ width:"100%", height:"100%", objectFit:"cover", display:"block" }} />
                  </button>
                ))}
              </div>
            )}
            {cur && (
              <div onClick={() => setPicIndex(null)} tabIndex={-1} ref={el => el && el.focus()}
                onKeyDown={e => { if (e.key === "Escape") setPicIndex(null); if (e.key === "ArrowLeft") go(-1); if (e.key === "ArrowRight") go(1); }}
                style={{ position:"fixed", inset:0, background:"rgba(0,0,0,0.88)", zIndex:3000, display:"flex", flexDirection:"column", alignItems:"center", justifyContent:"center", padding:20, outline:"none" }}>
                <img src={imgUrl(cur, false)} alt={cur.name} onClick={e => e.stopPropagation()}
                  style={{ maxWidth:"92vw", maxHeight:"82vh", objectFit:"contain", borderRadius:6, boxShadow:"0 10px 40px rgba(0,0,0,0.5)", background:"#111" }} />
                <div onClick={e => e.stopPropagation()} style={{ marginTop:12, display:"flex", alignItems:"center", gap:14, color:"#e5e7eb", fontSize:13 }}>
                  <span>{picIndex + 1} / {pics.length} · {cur.name}</span>
                  {cur.webViewLink && <a href={cur.webViewLink} target="_blank" rel="noreferrer" style={{ color:"#93c5fd" }}>Open in Drive ↗</a>}
                  <a href={imgUrl(cur, false)} download={cur.name} style={{ color:"#93c5fd" }}>⬇ Download</a>
                  <button onClick={async () => {
                      if (!window.confirm(`Delete this photo (${cur.name})?`)) return;
                      const left = pics.length - 1;
                      await deleteFile(cur.id, cur.name, true);
                      setMessage(`✓ Photo deleted`);
                      setPicIndex(left > 0 ? Math.min(picIndex, left - 1) : null);
                    }}
                    style={{ background:"none", border:"1px solid rgba(248,113,113,0.6)", borderRadius:5, color:"#fca5a5", fontSize:12, padding:"3px 10px", cursor:"pointer" }}>
                    🗑 Delete
                  </button>
                </div>
                {pics.length > 1 && ["‹", "›"].map((ch, k) => (
                  <button key={ch} onClick={e => { e.stopPropagation(); go(k ? 1 : -1); }} aria-label={k ? "Next photo" : "Previous photo"}
                    style={{ position:"absolute", top:"50%", [k ? "right" : "left"]:16, transform:"translateY(-50%)", width:48, height:48, borderRadius:"50%",
                      border:"none", background:"rgba(255,255,255,0.15)", color:"#fff", fontSize:28, cursor:"pointer" }}>{ch}</button>
                ))}
                <button onClick={() => setPicIndex(null)} aria-label="Close"
                  style={{ position:"absolute", top:16, right:16, width:40, height:40, borderRadius:"50%", border:"none", background:"rgba(255,255,255,0.15)", color:"#fff", fontSize:20, cursor:"pointer" }}>✕</button>
              </div>
            )}
          </section>
        );
      })()}

      {/* ── Notes ───────────────────────────────────── */}
      <section className="form-section">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
          <h2 style={{ margin: 0, borderBottom: "none", paddingBottom: 0 }}>Notes</h2>
          <button onClick={() => { setNoteText(order.notes || ""); setShowNoteEdit(true); }}
            style={{ padding: "6px 12px", borderRadius: 8, border: "1px solid var(--border)",
              background: "var(--bg-panel)", color: "var(--text-secondary)", cursor: "pointer", fontSize: 12 }}>
            {order.notes ? "✏️ Edit Note" : "📝 Add Note"}
          </button>
        </div>
        {order.notes
          ? <p style={{ margin: 0, fontSize: 13, color: "var(--text-primary)", lineHeight: 1.6,
              padding: "10px 14px", background: "var(--bg-panel)", borderRadius: 8,
              border: "1px solid var(--border-muted)" }}>{order.notes}</p>
          : <p style={{ margin: 0, fontSize: 13, color: "var(--text-muted)" }}>No notes yet.</p>
        }
        {/* Order type + processed by — small, below notes */}
        <div style={{ marginTop: 10, display: "flex", gap: 16, flexWrap: "wrap" }}>
          {order.requestType && (
            <span style={{ fontSize: 11, color: "var(--text-muted)" }}>
              Type: <strong style={{ color: "var(--text-secondary)" }}>{order.requestType}</strong>
            </span>
          )}
          {order.processedBy && (
            <span style={{ fontSize: 11, color: "var(--text-muted)" }}>
              Processed by: <strong style={{ color: "var(--text-secondary)" }}>{order.processedBy}</strong>
            </span>
          )}
        </div>
      </section>

      <section className="form-section">
        <h2>Activity Timeline</h2>

        {sortedTimeline.length > 0 ? (
          <>
            <div className="timeline-list">
              {timelineToShow.map((item, index) => (
                <div
                  className={`timeline-item ${
                    item.action === "Order Created"
                      ? "timeline-created"
                      : item.action === "Status Changed"
                      ? "timeline-status"
                      : item.action === "File Uploaded"
                      ? "timeline-upload"
                      : item.action === "Moved to Voyage"
                      ? "timeline-voyage"
                      : ""
                  }`}
                  key={index}
                >
                  <p>{item.details}</p>

                  <small>
                    {item.createdAt
                      ? new Date(item.createdAt).toLocaleString()
                      : ""}
                  </small>
                </div>
              ))}
            </div>

            {sortedTimeline.length > 3 && (
              <button
                onClick={() => setShowFullTimeline(!showFullTimeline)}
                style={{
                  marginTop: "12px",
                  padding: "9px 14px",
                  borderRadius: "10px",
                  border: "none",
                  background: "var(--bg-elevated)",
                  color: "white",
                  cursor: "pointer",
                }}
              >
                {showFullTimeline ? "Show Less" : "Show Full Timeline"}
              </button>
            )}
          </>
        ) : (
          <p>No activity yet.</p>
        )}
      </section>

      {/* ── Card quick-edit popup ── */}
      {cardPopup && (
        <div className="modal-backdrop" onClick={() => { setCardPopup(null); setCardCustSuggestions([]); }}>
          <div className="modal-card" onClick={e => e.stopPropagation()} style={{ width: 420 }}>
            <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:18 }}>
              <h2 style={{ margin:0, fontSize:17 }}>
                {{ customer:"Edit Customer", requestDate:"Edit Request Date", vin:"Edit VIN / Chassis", orderType:"Edit Order Type" }[cardPopup.card]}
              </h2>
              <button onClick={() => { setCardPopup(null); setCardCustSuggestions([]); }}
                style={{ background:"none", border:"none", color:"var(--text-muted)", fontSize:20, cursor:"pointer" }}>✕</button>
            </div>

            {cardPopup.card === "customer" && (
              <div style={{ display:"flex", flexDirection:"column", gap:12 }}>
                <label style={{ fontSize:12, color:"var(--text-muted)" }}>
                  Customer Name
                  <div style={{ position:"relative", marginTop:4 }}>
                    <input autoFocus value={cardPopup.form.customerName}
                      onChange={e => {
                        const val = e.target.value;
                        setCardPopup(p => ({ ...p, form: { ...p.form, customerName: val } }));
                        setCardCustSuggestions([]);
                        if (val.length >= 2) {
                          clearTimeout(window._cardCustTimer);
                          window._cardCustTimer = setTimeout(async () => {
                            try {
                              const r = await fetch(`${API}/api/address-book?search=${encodeURIComponent(val)}&type=customer`);
                              const d = await r.json();
                              setCardCustSuggestions(Array.isArray(d) ? d.slice(0, 6) : []);
                            } catch {}
                          }, 250);
                        }
                      }}
                      style={{ width:"100%", padding:"8px 10px", background:"var(--bg-input)", border:"1px solid var(--border)", borderRadius:6, color:"var(--text-primary)", fontSize:13, boxSizing:"border-box" }} />
                    {cardCustSuggestions.length > 0 && (
                      <div style={{ position:"absolute", top:"100%", left:0, right:0, zIndex:200,
                        background:"var(--bg-elevated)", border:"1px solid var(--border)", borderRadius:6,
                        boxShadow:"0 8px 24px rgba(0,0,0,0.4)", maxHeight:180, overflowY:"auto" }}>
                        {cardCustSuggestions.map(c => (
                          <div key={c._id}
                            onMouseDown={e => {
                              e.preventDefault();
                              setCardPopup(p => ({ ...p, form: { ...p.form,
                                customerName:  c.companyName || c.name || "",
                                customerPhone: c.phone || p.form.customerPhone,
                                customerEmail: c.email || p.form.customerEmail,
                              }}));
                              setCardCustSuggestions([]);
                            }}
                            style={{ padding:"8px 12px", cursor:"pointer", fontSize:12, color:"var(--text-primary)", borderBottom:"1px solid var(--border-muted)" }}
                            onMouseEnter={e => e.currentTarget.style.background="var(--accent-dim)"}
                            onMouseLeave={e => e.currentTarget.style.background="transparent"}>
                            <strong>{c.companyName || c.name}</strong>
                            {c.country && <span style={{ color:"var(--text-muted)", marginLeft:6 }}>{c.country}</span>}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </label>
                <label style={{ fontSize:12, color:"var(--text-muted)" }}>
                  Phone
                  <input value={cardPopup.form.customerPhone}
                    onChange={e => setCardPopup(p => ({ ...p, form: { ...p.form, customerPhone: e.target.value } }))}
                    style={{ display:"block", width:"100%", marginTop:4, padding:"8px 10px", background:"var(--bg-input)", border:"1px solid var(--border)", borderRadius:6, color:"var(--text-primary)", fontSize:13, boxSizing:"border-box" }} />
                </label>
                <label style={{ fontSize:12, color:"var(--text-muted)" }}>
                  Email
                  <input value={cardPopup.form.customerEmail}
                    onChange={e => setCardPopup(p => ({ ...p, form: { ...p.form, customerEmail: e.target.value } }))}
                    style={{ display:"block", width:"100%", marginTop:4, padding:"8px 10px", background:"var(--bg-input)", border:"1px solid var(--border)", borderRadius:6, color:"var(--text-primary)", fontSize:13, boxSizing:"border-box" }} />
                </label>
              </div>
            )}

            {cardPopup.card === "requestDate" && (
              <label style={{ fontSize:12, color:"var(--text-muted)" }}>
                Request Date & Time
                <input type="datetime-local" value={cardPopup.form.createdAt}
                  onChange={e => setCardPopup(p => ({ ...p, form: { ...p.form, createdAt: e.target.value } }))}
                  style={{ display:"block", width:"100%", marginTop:4, padding:"8px 10px", background:"var(--bg-input)", border:"1px solid var(--border)", borderRadius:6, color:"var(--text-primary)", fontSize:13, boxSizing:"border-box" }} />
              </label>
            )}

            {cardPopup.card === "vin" && (
              <div style={{ display:"flex", flexDirection:"column", gap:12 }}>
                <label style={{ fontSize:12, color:"var(--text-muted)" }}>
                  VIN / Chassis
                  <input autoFocus value={cardPopup.form.vin}
                    onChange={e => setCardPopup(p => ({ ...p, form: { ...p.form, vin: e.target.value.toUpperCase() } }))}
                    style={{ display:"block", width:"100%", marginTop:4, padding:"8px 10px", background:"var(--bg-input)", border:"1px solid var(--border)", borderRadius:6, color:"var(--text-primary)", fontSize:13, fontFamily:"monospace", letterSpacing:"0.04em", boxSizing:"border-box" }} />
                </label>
                <label style={{ fontSize:12, color:"var(--text-muted)" }}>
                  Lot #
                  <input value={cardPopup.form.lotNumber}
                    onChange={e => setCardPopup(p => ({ ...p, form: { ...p.form, lotNumber: e.target.value } }))}
                    style={{ display:"block", width:"100%", marginTop:4, padding:"8px 10px", background:"var(--bg-input)", border:"1px solid var(--border)", borderRadius:6, color:"var(--text-primary)", fontSize:13, boxSizing:"border-box" }} />
                </label>
                <label style={{ fontSize:12, color:"var(--text-muted)" }}>
                  PIN
                  <input value={cardPopup.form.pin}
                    onChange={e => setCardPopup(p => ({ ...p, form: { ...p.form, pin: e.target.value.toUpperCase() } }))}
                    style={{ display:"block", width:"100%", marginTop:4, padding:"8px 10px", background:"var(--bg-input)", border:"1px solid var(--border)", borderRadius:6, color:"#fbbf24", fontSize:14, fontWeight:700, fontFamily:"monospace", boxSizing:"border-box" }} />
                </label>
                <label style={{ fontSize:12, color:"var(--text-muted)" }}>
                  Buyer # <span style={{ color:"var(--text-muted)", fontWeight:400 }}>(IAA / Copart member number)</span>
                  <input value={cardPopup.form.buyerNumber || ""}
                    onChange={e => setCardPopup(p => ({ ...p, form: { ...p.form, buyerNumber: e.target.value } }))}
                    placeholder="e.g. 690717"
                    style={{ display:"block", width:"100%", marginTop:4, padding:"8px 10px", background:"var(--bg-input)", border:"1px solid var(--border)", borderRadius:6, color:"var(--text-primary)", fontSize:13, boxSizing:"border-box" }} />
                </label>
                <div style={{ display:"flex", gap:10 }}>
                  <label style={{ fontSize:12, color:"var(--text-muted)", flex:2 }}>
                    Title # <span style={{ color:"var(--text-muted)", fontWeight:400 }}>(or use the 📜 Title upload for auto-read)</span>
                    <input value={cardPopup.form.titleNumber || ""}
                      onChange={e => setCardPopup(p => ({ ...p, form: { ...p.form, titleNumber: e.target.value } }))}
                      style={{ display:"block", width:"100%", marginTop:4, padding:"8px 10px", background:"var(--bg-input)", border:"1px solid var(--border)", borderRadius:6, color:"var(--text-primary)", fontSize:13, boxSizing:"border-box" }} />
                  </label>
                  <label style={{ fontSize:12, color:"var(--text-muted)", flex:1 }}>
                    State
                    <input value={cardPopup.form.titleState || ""}
                      onChange={e => setCardPopup(p => ({ ...p, form: { ...p.form, titleState: e.target.value.toUpperCase().slice(0,2) } }))}
                      style={{ display:"block", width:"100%", marginTop:4, padding:"8px 10px", background:"var(--bg-input)", border:"1px solid var(--border)", borderRadius:6, color:"var(--text-primary)", fontSize:13, boxSizing:"border-box" }} />
                  </label>
                </div>
              </div>
            )}

            {cardPopup.card === "orderType" && (
              <div style={{ display:"flex", gap:8, flexWrap:"wrap" }}>
                {[
                  { val:"RORO",        label:"⚓ RORO",      color:"#059669" },
                  { val:"Container",   label:"📦 Container", color:"#2563eb" },
                  { val:"Inland Only", label:"🏠 Inland",    color:"#7c3aed" },
                ].map(({ val, label, color }) => (
                  <button key={val} type="button"
                    onClick={() => setCardPopup(p => ({ ...p, form: { requestType: val } }))}
                    style={{ flex:1, minWidth:110, padding:"12px 0", borderRadius:8, border:"none", cursor:"pointer", fontWeight:700, fontSize:13,
                      background: cardPopup.form.requestType === val ? color : "var(--bg-panel)",
                      color: cardPopup.form.requestType === val ? "#fff" : "var(--text-muted)" }}>
                    {label}
                  </button>
                ))}
              </div>
            )}

            <div style={{ display:"flex", gap:10, marginTop:22 }}>
              <button onClick={async () => {
                setCardSaving(true);
                try {
                  await fetch(`${API}/api/orders/${id}`, {
                    method: "PUT", headers: { "Content-Type": "application/json" },
                    body: JSON.stringify(cardPopup.form),
                  });
                  fetchOrder();
                  setCardPopup(null);
                  setCardCustSuggestions([]);
                } finally { setCardSaving(false); }
              }} disabled={cardSaving}
                style={{ flex:1, padding:"10px 0", borderRadius:8, border:"none", background:"#059669", color:"#fff", fontWeight:700, fontSize:14, cursor:"pointer", opacity: cardSaving ? 0.6 : 1 }}>
                {cardSaving ? "Saving…" : "Save"}
              </button>
              <button onClick={() => { setCardPopup(null); setCardCustSuggestions([]); }}
                style={{ padding:"10px 18px", borderRadius:8, border:"1px solid var(--border)", background:"var(--bg-panel)", color:"var(--text-secondary)", cursor:"pointer" }}>
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {showEdit && (
        <div className="modal-backdrop" onClick={() => setShowEdit(false)}>
          <div
            className="modal-card"
            onClick={e => e.stopPropagation()}
            style={{ width: "680px", maxWidth: "95vw" }}
          >
            <h2 style={{ marginTop: 0 }}>Edit Order #{order.refNumber}</h2>

            {/* Customer */}
            <p style={{ fontSize: 11, fontWeight: 600, textTransform: "uppercase",
              letterSpacing: "0.07em", color: "var(--text-muted)", marginBottom: 8 }}>
              Customer
            </p>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 8, marginBottom: 16 }}>
              {/* Customer dropdown with search — auto-fills all customer fields on match */}
              <label style={{ fontSize: 12, color: "var(--text-secondary)", gridColumn: "1 / -1" }}>
                Customer (Billing)
                <input
                  value={customerSearch !== "" ? customerSearch : (editForm.customerName || "")}
                  onChange={e => {
                    const val = e.target.value;
                    setCustomerSearch(val);
                    setEditForm(f => ({ ...f, customerName: val }));
                    // Auto-fill all customer details when exact match found
                    const match = customerList.find(c => (c.companyName||"").toLowerCase() === val.toLowerCase());
                    if (match) {
                      setEditForm(f => ({
                        ...f,
                        customerName:  match.companyName  || f.customerName,
                        contactName:   match.contactName  || "",
                        customerPhone: match.phone        || "",
                        customerEmail: match.email        || "",
                      }));
                      setCustomerSearch("");
                    }
                  }}
                  placeholder="Type to search customers…"
                  list="customer-list-options"
                  style={{ display:"block", width:"100%", marginTop:4 }}
                />
                <datalist id="customer-list-options">
                  {customerList
                    .filter(c => !customerSearch || (c.companyName||"").toLowerCase().includes(customerSearch.toLowerCase()))
                    .slice(0, 50)
                    .map(c => <option key={c._id} value={c.companyName} />)}
                </datalist>
              </label>
              {[["buyerName","Buyer Account (Receipt)"],["contactName","Contact Name"],["customerPhone","Phone / WhatsApp"],["customerEmail","Email"]].map(([k,lbl])=>(
                <label key={k} style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                  {lbl}
                  <input value={editForm[k]||""} onChange={e=>setEditForm(f=>({...f,[k]:e.target.value}))}
                    style={{ display:"block", width:"100%", marginTop:4 }} />
                </label>
              ))}
            </div>

            {/* Vehicle */}
            <p style={{ fontSize: 11, fontWeight: 600, textTransform: "uppercase",
              letterSpacing: "0.07em", color: "var(--text-muted)", marginBottom: 8 }}>
              Vehicle
            </p>
            <div style={{ display: "grid", gridTemplateColumns: "80px 1fr 1fr 1fr 1fr", gap: 8, marginBottom: 8 }}>
              {[["year","Year"],["make","Make"],["model","Model"],["color","Color"],["vin","VIN"]].map(([k,lbl])=>(
                <label key={k} style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                  {lbl}
                  <input value={editForm[k]||""} onChange={e=>setEditForm(f=>({...f,[k]:e.target.value}))}
                    style={{ display:"block", width:"100%", marginTop:4,
                      fontFamily: k==="vin" ? "monospace" : "inherit" }} />
                </label>
              ))}
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, marginBottom: 8 }}>
              {[["lotNumber","Lot#"],["pin","PIN"]].map(([k,lbl])=>(
                <label key={k} style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                  {lbl}
                  <input value={editForm[k]||""} onChange={e=>setEditForm(f=>({...f,[k]:e.target.value}))}
                    placeholder={k==="pin" ? "Gate release PIN" : "e.g. 12345678"}
                    style={{ display:"block", width:"100%", marginTop:4 }} />
                </label>
              ))}
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, marginBottom: 16 }}>
              <label style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                Condition
                <select value={editForm.condition||"Runner"}
                  onChange={e=>setEditForm(f=>({...f,condition:e.target.value}))}
                  style={{ display:"block", width:"100%", marginTop:4 }}>
                  <option>Runner</option>
                  <option>Nonrunner</option>
                  <option>Forklift</option>
                </select>
              </label>
              <label style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                Title Status
                <select value={editForm.titleStatus||"Pending"}
                  onChange={e=>setEditForm(f=>({...f,titleStatus:e.target.value}))}
                  style={{ display:"block", width:"100%", marginTop:4 }}>
                  <option>Pending</option>
                  <option>Title</option>
                  <option>No Title</option>
                </select>
              </label>
            </div>
            <div style={{ marginBottom: 16 }}>
              <label style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                Fuel Type
                <select value={editForm.fuelType||""}
                  onChange={e=>setEditForm(f=>({...f,fuelType:e.target.value}))}
                  style={{ display:"block", width:"100%", marginTop:4 }}>
                  <option value="">— Unknown —</option>
                  <option>Gas</option>
                  <option>Diesel</option>
                  <option>Hybrid</option>
                  <option>Electric</option>
                </select>
              </label>
              {(editForm.fuelType === "Hybrid" || editForm.fuelType === "Electric") && (editForm.requestType||"").toUpperCase() === "RORO" && (
                <div style={{ marginTop:6, padding:"8px 12px", borderRadius:7, background:"rgba(239,68,68,0.12)", border:"1px solid rgba(239,68,68,0.4)", color:"#fca5a5", fontSize:12, fontWeight:600 }}>
                  ⚠ {editForm.fuelType} units cannot go RORO — must be containerized.
                </div>
              )}
            </div>

            {/* Locations */}
            <p style={{ fontSize: 11, fontWeight: 600, textTransform: "uppercase",
              letterSpacing: "0.07em", color: "var(--text-muted)", marginBottom: 8 }}>
              Locations
            </p>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, marginBottom: 16 }}>
              {[
                { label:"Pickup Location", field:"pickupLocation", addrFields:{ name:"pickupName", address:"pickupAddress", city:"pickupCity", state:"pickupState", zip:"pickupZip" } },
                { label:"Delivery / Port Location", field:"deliveryLocation", addrFields:{ name:"deliveryName", address:"deliveryAddress", city:"deliveryCity", state:"deliveryState", zip:"deliveryZip" } },
              ].map(({ label: lbl, field, addrFields }) => (
                <LocationSearch key={field}
                  label={lbl}
                  value={editForm[field]||""}
                  onChange={v => {
                    const extra = {};
                    if (field === "deliveryLocation") {
                      // The terminal names the line and the port — keep both in step with it
                      const { line, pol } = portLineFromDelivery(v);
                      if (line) extra.shippingLine = line;
                      if (pol && line) extra.pol = pol;   // only a carrier terminal (not a container warehouse) sets the port
                    }
                    setEditForm(f=>({...f,[field]:v,...(f.requestType === "Container" ? {} : extra)}));
                  }}
                  onSelect={item => {
                    const name = item.companyName||"";
                    const extra = {};
                    if (field === "deliveryLocation") {
                      const { line, pol } = portLineFromDelivery(name, item.city);
                      if (line) extra.shippingLine = line;
                      if (pol && line) extra.pol = pol;   // only a carrier terminal (not a container warehouse) sets the port
                    }
                    setEditForm(f=>({
                      ...f,
                      [field]: name,
                      [addrFields.name]:    name,
                      [addrFields.address]: item.address||"",
                      [addrFields.city]:    item.city||"",
                      [addrFields.state]:   item.state||"",
                      [addrFields.zip]:     item.postalCode||"",
                      ...(f.requestType === "Container" ? {} : extra),
                    }));
                  }}
                />
              ))}
            </div>

            {/* Shipping */}
            <p style={{ fontSize: 11, fontWeight: 600, textTransform: "uppercase",
              letterSpacing: "0.07em", color: "var(--text-muted)", marginBottom: 8 }}>
              Shipping
            </p>

            {/* Request Type toggle */}
            <div style={{ display:"flex", gap:8, flexWrap:"wrap", marginBottom:12 }}>
              {[
                { val:"RORO",        label:"⚓ RORO",      color:"#059669" },
                { val:"Container",   label:"📦 Container", color:"#2563eb" },
                { val:"Inland Only", label:"🏠 Inland",    color:"#7c3aed" },
              ].map(({ val, label, color }) => (
                <button key={val} type="button"
                  onClick={() => setEditForm(f => ({ ...f, requestType: val, containerSize:"", shippingLine:"", pol:"" }))}
                  style={{
                    padding:"6px 16px", borderRadius:20, cursor:"pointer", fontSize:12, fontWeight:600,
                    border: editForm.requestType === val ? "none" : "1px solid var(--border)",
                    background: editForm.requestType === val ? color : "var(--bg-panel)",
                    color: editForm.requestType === val ? "#fff" : "var(--text-secondary)",
                  }}>{label}</button>
              ))}
            </div>
            {/* Transport / dispatch method */}
            <div style={{ display:"flex", gap:8, marginBottom:12 }}>
              {[
                { val:"Post",          label:"📡 Post to CD",   color:"#2563eb" },
                { val:"Self Dispatch", label:"🚛 Self Dispatch", color:"#d97706" },
              ].map(({ val, label, color }) => (
                <button key={val} type="button"
                  onClick={() => setEditForm(f => ({ ...f, dispatchMethod: val }))}
                  style={{
                    padding:"6px 16px", borderRadius:20, cursor:"pointer", fontSize:12, fontWeight:600,
                    border: (editForm.dispatchMethod || "Post") === val ? "none" : "1px solid var(--border)",
                    background: (editForm.dispatchMethod || "Post") === val ? color : "var(--bg-panel)",
                    color: (editForm.dispatchMethod || "Post") === val ? "#fff" : "var(--text-secondary)",
                  }}>{label}</button>
              ))}
            </div>

            {/* Container warehouse quick-picker */}
            {editForm.requestType === "Container" && (
              <div style={{ marginBottom:12 }}>
                <div style={{ fontSize:11, color:"var(--text-muted)", marginBottom:6 }}>Delivery Warehouse</div>
                <div style={{ display:"flex", gap:8, flexWrap:"wrap" }}>
                  {[
                    { name:"EZ CARGO",             pol:"NEW YORK"  },
                    { name:"SAVANNAH AUTO EXPORT",  pol:"SAVANNAH"  },
                    { name:"ISHIP",                 pol:"HOUSTON"   },
                    { name:"CEDARS EXPRESS",         pol:"LONG BEACH"},
                  ].map(wh => {
                    const sel = editForm.deliveryLocation === wh.name;
                    return (
                      <button key={wh.name} type="button"
                        onClick={() => setEditForm(f => ({ ...f, deliveryLocation: wh.name, pol: wh.pol }))}
                        style={{
                          padding:"5px 12px", borderRadius:8, cursor:"pointer", fontSize:11, fontWeight:600,
                          border:`1px solid ${sel ? "rgba(96,165,250,0.6)" : "var(--border)"}`,
                          background: sel ? "rgba(37,99,235,0.15)" : "var(--bg-panel)",
                          color: sel ? "#60a5fa" : "var(--text-secondary)",
                        }}>
                        {wh.name} <span style={{ opacity:0.6, fontWeight:400 }}>({wh.pol})</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr 1fr", gap: 8, marginBottom: 16 }}>
              <label style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                Shipping Line
                <select value={editForm.shippingLine||""}
                  onChange={e=>setEditForm(f=>({...f,shippingLine:e.target.value}))}
                  style={{ display:"block", width:"100%", marginTop:4 }}>
                  <option value="">Choose...</option>
                  {editForm.requestType === "Container" ? (
                    <>
                      <option>OOCL</option>
                      <option>MAERSK</option>
                      <option>HAPAG LLOYD</option>
                      <option>ARKAS</option>
                      <option>MSC</option>
                      <option>CMA CGM</option>
                    </>
                  ) : (
                    <>
                      <option>ACL</option>
                      <option>SALLAUM</option>
                    </>
                  )}
                </select>
              </label>
              <label style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                Port of Loading
                <select value={editForm.pol||""} onChange={e=>setEditForm(f=>({...f,pol:e.target.value}))}
                  style={{ display:"block", width:"100%", marginTop:4 }}>
                  <option value="">Choose...</option>
                  {editForm.requestType === "Container" ? (
                    <>
                      <option>NEW YORK</option>
                      <option>SAVANNAH</option>
                      <option>LONG BEACH</option>
                      <option>HOUSTON</option>
                    </>
                  ) : (
                    <>
                      <option>BALTIMORE</option>
                      <option>JACKSONVILLE</option>
                      <option>PROVIDENCE</option>
                      <option>FREEPORT</option>
                      <option>WILMINGTON</option>
                      <option>BRUNSWICK</option>
                      <option>NEWARK</option>
                    </>
                  )}
                </select>
              </label>
              <label style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                Port of Discharge
                <select value={editForm.pod||""} onChange={e => {
                  const pod = e.target.value;
                  const lineMap = { LAGOS: "SALLAUM", COTONOU: "SALLAUM", LOME: "SALLAUM", TEMA: "ACL" };
                  const line = editForm.requestType !== "Container" ? (lineMap[pod] || "") : "";
                  setEditForm(f => ({ ...f, pod, ...(line ? { shippingLine: line } : {}) }));
                }}
                  style={{ display:"block", width:"100%", marginTop:4 }}>
                  <option value="">Choose...</option>
                  <option>LAGOS</option>
                  <option>TEMA</option>
                  <option>COTONOU</option>
                  <option>LOME</option>
                  <option>DAKAR</option>
                  <option>DURBAN</option>
                  <option>ABIDJAN</option>
                </select>
              </label>
              <label style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                Booking #
                <input value={editForm.bookingNumber||""} onChange={e=>setEditForm(f=>({...f,bookingNumber:e.target.value}))}
                  style={{ display:"block", width:"100%", marginTop:4 }} />
              </label>

              <label style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                Cutoff Date
                <input type="date" value={editForm.cutoffDate||""} onChange={e=>setEditForm(f=>({...f,cutoffDate:e.target.value}))}
                  style={{ display:"block", width:"100%", marginTop:4 }} />
              </label>
              <label style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                Sail Date
                <input type="date" value={editForm.sailDate||""} onChange={e=>setEditForm(f=>({...f,sailDate:e.target.value}))}
                  style={{ display:"block", width:"100%", marginTop:4 }} />
              </label>
              <label style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                Arrival Date
                <input type="date" value={editForm.arrivalDate||""} onChange={e=>setEditForm(f=>({...f,arrivalDate:e.target.value}))}
                  style={{ display:"block", width:"100%", marginTop:4 }} />
              </label>

              {/* Container-only fields */}
              {editForm.requestType === "Container" && (
                <label style={{ fontSize: 12, color: "var(--text-secondary)", gridColumn:"1 / -1" }}>
                  Container Size
                  <div style={{ display:"flex", gap:8, marginTop:6, flexWrap:"wrap" }}>
                    {["FULL 40' HC","CONSOLIDATED SPOT","20'"].map(sz => {
                      const sel = editForm.containerSize === sz;
                      // Find matching rate for live price preview
                      const pol  = (editForm.pol||"").toUpperCase();
                      const line = (editForm.shippingLine||"").toUpperCase();
                      const rate = oceanRates.find(r =>
                        r.requestType === "CONTAINER" && r.pol === pol && r.containerSize === sz && r.shippingLine === line
                      ) || oceanRates.find(r =>
                        r.requestType === "CONTAINER" && r.pol === pol && r.containerSize === sz
                      );
                      return (
                        <button key={sz} type="button"
                          onClick={() => setEditForm(f => ({ ...f, containerSize: sz }))}
                          style={{
                            padding:"7px 14px", borderRadius:8, cursor:"pointer", fontSize:12, fontWeight:600,
                            border:`1px solid ${sel ? "rgba(52,211,153,0.6)" : "var(--border)"}`,
                            background: sel ? "rgba(5,150,105,0.15)" : "var(--bg-panel)",
                            color: sel ? "#34d399" : "var(--text-secondary)",
                          }}>
                          {sz}
                          {rate?.portPrice ? <span style={{ marginLeft:6, fontSize:11, opacity:0.8 }}>${Number(rate.portPrice).toLocaleString()}</span> : null}
                        </button>
                      );
                    })}
                  </div>
                </label>
              )}

              {editForm.requestType === "Container" && (
                <>
                  <label style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                    Container #
                    <input value={editForm.containerNumber||""} onChange={e=>setEditForm(f=>({...f,containerNumber:e.target.value.toUpperCase()}))}
                      placeholder="e.g. MSCU1234567"
                      style={{ display:"block", width:"100%", marginTop:4 }} />
                  </label>
                  <label style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                    Seal #
                    <input value={editForm.sealNumber||""} onChange={e=>setEditForm(f=>({...f,sealNumber:e.target.value.toUpperCase()}))}
                      placeholder="e.g. SL123456"
                      style={{ display:"block", width:"100%", marginTop:4 }} />
                  </label>
                </>
              )}
            </div>

            {/* Notes */}
            <label style={{ fontSize: 12, color: "var(--text-secondary)" }}>
              Notes
              <textarea value={editForm.notes||""}
                onChange={e=>setEditForm(f=>({...f,notes:e.target.value}))}
                rows={3}
                style={{ display:"block", width:"100%", marginTop:4, resize:"vertical" }} />
            </label>

            <div style={{ display: "flex", gap: 10, marginTop: 20 }}>
              <button type="button" onClick={saveEdit}>Save Changes</button>
              <button type="button" onClick={() => setShowEdit(false)}
                style={{ background: "var(--bg-panel)", border: "1px solid var(--border)",
                  color: "var(--text-secondary)" }}>
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Invoice Status Modal ─────────────────────── */}
      {invStatusPopup && (
        <div className="modal-backdrop" onClick={() => setInvStatusPopup(null)}>
          <div onClick={e => e.stopPropagation()}
            style={{ background:"var(--bg-card)", borderRadius:14, padding:"28px 32px", width:320,
              boxShadow:"0 20px 60px rgba(0,0,0,0.5)", display:"flex", flexDirection:"column", gap:16 }}>
            <h3 style={{ margin:0, fontSize:16 }}>Change Invoice Status</h3>
            <div style={{ fontSize:12, color:"var(--text-muted)" }}>{invStatusPopup.inv.invoiceNumber}</div>
            <select defaultValue={invStatusPopup.inv.status}
              id="inv-status-select"
              style={{ padding:"10px 12px", borderRadius:8, border:"1px solid var(--border)",
                background:"var(--bg-input)", color:"var(--text-primary)", fontSize:14, width:"100%" }}>
              <option value="draft">Draft</option>
              <option value="sent">Sent</option>
              <option value="paid">Paid</option>
            </select>
            <div style={{ display:"flex", gap:10 }}>
              <button onClick={async () => {
                  const sel = document.getElementById("inv-status-select").value;
                  await fetch(`${API}/api/invoices/${invStatusPopup.inv._id}/status`, {
                    method: "PATCH", headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ status: sel }),
                  });
                  setInvStatusPopup(null);
                  fetchOrderInvoices(); fetchOrder();
                  setMessage(`Invoice ${invStatusPopup.inv.invoiceNumber} → ${sel}`);
                }}
                style={{ flex:1, padding:"10px", borderRadius:8, border:"none", background:"#7c3aed",
                  color:"#fff", fontWeight:700, fontSize:14, cursor:"pointer" }}>
                Save
              </button>
              <button onClick={() => setInvStatusPopup(null)}
                style={{ padding:"10px 16px", borderRadius:8, border:"1px solid var(--border)",
                  background:"var(--bg-panel)", color:"var(--text-secondary)", cursor:"pointer" }}>
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── DR Preview Modal ─────────────────────────── */}
      {showDrPreview && (
        <div className="modal-backdrop" onClick={() => setShowDrPreview(false)}>
          <div className="modal-card" onClick={e => e.stopPropagation()}
            style={{ width: "700px", maxWidth: "95vw" }}>
            <div style={{ display:"flex", alignItems:"center", justifyContent:"space-between", marginBottom:16 }}>
              <h2 style={{ margin:0 }}>Dock Receipt — Review &amp; Confirm</h2>
              <button type="button" onClick={() => openDrPreview(true)}
                title="Discard edits and reload from order data"
                style={{ padding:"5px 12px", borderRadius:7, border:"1px solid var(--border)",
                  background:"var(--bg-panel)", color:"var(--text-muted)", cursor:"pointer", fontSize:12 }}>
                🔄 Refresh from Order
              </button>
            </div>

            {drLoading ? (
              <p style={{ color: "var(--text-muted)", textAlign: "center", padding: "32px 0" }}>
                Loading DR data...
              </p>
            ) : (() => {
              const d = drPayload || order;
              return (
                <>
                  {/* Route */}
                  <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 18,
                    padding: "14px 18px", background: "var(--bg-panel)", borderRadius: 10,
                    border: "1px solid var(--border)" }}>
                    <div>
                      <div style={{ fontSize: 11, color: "var(--text-muted)", textTransform: "uppercase",
                        letterSpacing: "0.06em" }}>Port of Loading</div>
                      <div style={{ fontSize: 22, fontWeight: 800, color: "var(--text-primary)" }}>
                        {d.pol || d.portOfLoading || "—"}
                      </div>
                    </div>
                    <span style={{ fontSize: 22, color: "var(--text-muted)" }}>→</span>
                    <div>
                      <div style={{ fontSize: 11, color: "var(--text-muted)", textTransform: "uppercase",
                        letterSpacing: "0.06em" }}>Port of Discharge</div>
                      <div style={{ fontSize: 22, fontWeight: 800, color: "var(--accent)" }}>
                        {d.pod || d.portOfDischarge || "—"}
                      </div>
                    </div>
                    <div style={{ marginLeft: "auto", textAlign: "right" }}>
                      <div style={{ fontSize: 11, color: "var(--text-muted)", textTransform: "uppercase",
                        letterSpacing: "0.06em" }}>Booking #</div>
                      <div style={{ fontSize: 16, fontWeight: 700, color: "var(--text-primary)" }}>
                        {d.bookingNumber || "—"}
                      </div>
                    </div>
                  </div>

                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, marginBottom: 16 }}>
                    {/* Vehicle */}
                    <div style={{ padding: "12px 14px", background: "var(--bg-panel)", borderRadius: 9,
                      border: "1px solid var(--border)" }}>
                      <div style={{ fontSize: 11, color: "var(--text-muted)", textTransform: "uppercase",
                        letterSpacing: "0.06em", marginBottom: 6 }}>Vehicle</div>
                      <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 4 }}>
                        {d.vehicleYearMakeModel ||
                          [d.year, d.make, d.model].filter(Boolean).join(" ") || "—"}
                      </div>
                      <div style={{ fontFamily: "monospace", fontSize: 12, color: "var(--text-muted)" }}>
                        {d.vin || "—"}
                      </div>
                      <div style={{ fontSize: 12, color: "var(--text-secondary)", marginTop: 4 }}>
                        {d.condition} · Title: {d.titleStatus}
                      </div>
                    </div>

                    {/* Consignee */}
                    <div style={{ padding: "12px 14px", background: "var(--bg-panel)", borderRadius: 9,
                      border: "1px solid var(--border)" }}>
                      <div style={{ fontSize: 11, color: "var(--text-muted)", textTransform: "uppercase",
                        letterSpacing: "0.06em", marginBottom: 6 }}>Consignee</div>
                      <div style={{ fontWeight: 600, fontSize: 13 }}>{d.consigneeName || "—"}</div>
                      <div style={{ fontSize: 12, color: "var(--text-secondary)", marginTop: 3 }}>
                        {[d.consigneeAddress, d.consigneeCity, d.consigneeCountry].filter(Boolean).join(", ")}
                      </div>
                    </div>

                    {/* Exporter */}
                    <div style={{ padding: "12px 14px", background: "var(--bg-panel)", borderRadius: 9,
                      border: "1px solid var(--border)" }}>
                      <div style={{ fontSize: 11, color: "var(--text-muted)", textTransform: "uppercase",
                        letterSpacing: "0.06em", marginBottom: 6 }}>Exporter / USPPI</div>
                      <div style={{ fontWeight: 600, fontSize: 13 }}>{d.exporterName || "—"}</div>
                      <div style={{ fontSize: 12, color: "var(--text-secondary)", marginTop: 3 }}>
                        {[d.exporterAddress, d.exporterCity, d.exporterState, d.exporterCountry].filter(Boolean).join(", ")}
                      </div>
                    </div>

                    {/* Schedule */}
                    <div style={{ padding: "12px 14px", background: "var(--bg-panel)", borderRadius: 9,
                      border: "1px solid var(--border)" }}>
                      <div style={{ fontSize: 11, color: "var(--text-muted)", textTransform: "uppercase",
                        letterSpacing: "0.06em", marginBottom: 6 }}>Schedule</div>
                      <div style={{ fontSize: 13 }}>
                        <strong>Vessel:</strong> {d.vessel || "—"} {d.voyage ? `V: ${d.voyage}` : ""}<br />
                        <strong>Cutoff:</strong> {d.cutoffDate || "—"}&nbsp;&nbsp;
                        <strong>Sail:</strong> {d.sailDate || "—"}<br />
                        <strong>AES ITN:</strong> {d.aesItn || "—"}
                        {!d.aesItn && (
                          <>
                            <br />
                            {order.aesFiling && order.aesFiling.status && (
                              <span style={{ fontSize: 12, color: "var(--text-muted)" }}>
                                Filing: {order.aesFiling.status.replace(/_/g, " ")}
                                {order.aesFiling.lastError ? ` — ${order.aesFiling.lastError}` : ""}
                              </span>
                            )}{" "}
                            <button
                              onClick={async () => {
                                setMessage("Checking AES for an ITN…");
                                try {
                                  const r = await fetch(`${API}/api/orders/${id}/aes-inquiry`, { method: "POST" });
                                  const j = await r.json();
                                  if (!r.ok) { setMessage("❌ " + (j.error || "inquiry failed")); return; }
                                  setMessage(j.itn ? `✅ ITN ${j.itn}` : `No ITN yet (status: ${j.status || "unknown"})`);
                                  fetchOrder();
                                } catch { setMessage("❌ inquiry failed"); }
                              }}
                              style={{ fontSize: 11, padding: "2px 8px", cursor: "pointer" }}
                            >Check now</button>
                          </>
                        )}
                      </div>
                    </div>

                    {/* Pickup */}
                    <div style={{ padding: "12px 14px", background: "var(--bg-panel)", borderRadius: 9,
                      border: "1px solid var(--border)" }}>
                      <div style={{ fontSize: 11, color: "var(--text-muted)", textTransform: "uppercase",
                        letterSpacing: "0.06em", marginBottom: 6 }}>Pickup</div>
                      <div style={{ fontSize: 13 }}>
                        {d.pickupName || d.pickupLocation || "—"}<br />
                        <span style={{ color: "var(--text-muted)", fontSize: 12 }}>
                          {[d.pickupAddress, d.pickupCity, d.pickupState].filter(Boolean).join(", ")}
                        </span>
                      </div>
                    </div>

                    {/* Delivery */}
                    <div style={{ padding: "12px 14px", background: "var(--bg-panel)", borderRadius: 9,
                      border: "1px solid var(--border)" }}>
                      <div style={{ fontSize: 11, color: "var(--text-muted)", textTransform: "uppercase",
                        letterSpacing: "0.06em", marginBottom: 6 }}>Delivery</div>
                      <div style={{ fontSize: 13 }}>
                        {d.deliveryName || d.deliveryLocation || "—"}<br />
                        <span style={{ color: "var(--text-muted)", fontSize: 12 }}>
                          {[d.deliveryAddress, d.deliveryCity, d.deliveryState].filter(Boolean).join(", ")}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Drive docs */}
                  <div style={{ marginBottom: 18 }}>
                    <div style={{ fontSize: 12, fontWeight: 600, color: "var(--text-muted)",
                      textTransform: "uppercase", letterSpacing: "0.06em", marginBottom: 8 }}>
                      Documents on File
                    </div>
                    {driveFiles.filter(f => /aes|dispatch/i.test(f.name)).length > 0
                      ? driveFiles.filter(f => /aes|dispatch/i.test(f.name)).map(f => (
                          <div key={f.id} style={{ display: "flex", alignItems: "center", gap: 8,
                            padding: "7px 12px", background: "var(--success-dim)", borderRadius: 7, marginBottom: 4 }}>
                            <span style={{ fontSize: 12, color: "var(--success)" }}>✓</span>
                            <button onClick={() => { setDocPreview({ id: f.id, name: f.name, url: f.webViewLink, label: f.label }); }}
                              style={{ background: "none", border: "none", padding: 0, cursor: "pointer",
                                fontSize: 13, color: "var(--accent)", textDecoration: "underline", textAlign: "left" }}>
                              {f.name}
                            </button>
                          </div>
                        ))
                      : <p style={{ fontSize: 12, color: "var(--warning)", margin: 0 }}>
                          ⚠ No AES / Dispatch found. Upload them first for full data.
                        </p>
                    }
                  </div>

                  {/* ── Weight — prominent required field ──────────────── */}
                  <div style={{
                    border: drWeightOverride
                      ? "1px solid rgba(16,185,129,0.4)"
                      : "1px solid rgba(245,158,11,0.5)",
                    background: drWeightOverride
                      ? "rgba(16,185,129,0.06)"
                      : "rgba(245,158,11,0.08)",
                    borderRadius: 10,
                    padding: "14px 16px",
                    marginBottom: 14,
                  }}>
                    <div style={{ fontWeight: 700, fontSize: 13, marginBottom: 8,
                      color: drWeightOverride ? "#6ee7b7" : "#fcd34d" }}>
                      {drWeightOverride ? "✅ Gross Weight" : "⚠️ Gross Weight — Required for DR"}
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                      <input
                        type="number"
                        value={drWeightOverride}
                        onChange={e => setDrWeightOverride(e.target.value)}
                        placeholder="Enter KGS (e.g. 1450)"
                        style={{
                          flex: 1, padding: "8px 12px", borderRadius: 7, fontSize: 15,
                          border: drWeightOverride
                            ? "1px solid rgba(16,185,129,0.5)"
                            : "1px solid rgba(245,158,11,0.5)",
                          background: "var(--bg-elevated)",
                          color: "var(--text-primary)",
                          fontWeight: 700,
                        }}
                      />
                      <span style={{ fontSize: 13, color: "var(--text-muted)", whiteSpace: "nowrap" }}>KGS</span>
                      {drWeightOverride && (
                        <span style={{ fontSize: 13, color: "var(--text-secondary)", whiteSpace: "nowrap" }}>
                          = {Math.round(Number(drWeightOverride) * 2.20462).toLocaleString()} LBS
                        </span>
                      )}
                    </div>
                    {!drWeightOverride && (
                      <div style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 6 }}>
                        Weight was not found in the AES. Type it above — it will appear on the DR.
                      </div>
                    )}
                  </div>

                  <div style={{ display: "flex", gap: 10 }}>
                    <button type="button"
                      onClick={() => {
                        setShowDrPreview(false);
                        generateDockReceipt({ ...d, weightKgs: drWeightOverride || d.weightKgs || "" });
                      }}
                      style={{ padding: "10px 18px", borderRadius: 9, border: "none",
                        background: "#059669", color: "white", cursor: "pointer", fontWeight: 600 }}>
                      ✓ Confirm &amp; Generate DR
                    </button>
                    <button type="button"
                      onClick={() => {
                        const base = drPayload || order;
                        // Store date fields as YYYY-MM-DD so the native picker doesn't flicker
                        const toISO = (s) => { if (!s) return ""; const d = new Date(s); return isNaN(d) ? "" : d.toISOString().slice(0,10); };
                        setDrEditForm({
                          ...base,
                          sailDate:    toISO(base.sailDate),
                          arrivalDate: toISO(base.arrivalDate),
                          cutoffDate:  toISO(base.cutoffDate),
                          weightKgs:   drWeightOverride || base.weightKgs || "",
                        });
                        setShowDrEdit(true);
                      }}
                      style={{ padding: "10px 16px", borderRadius: 9, border: "1px solid var(--border)",
                        background: "var(--bg-panel)", color: "var(--accent)", cursor: "pointer", fontWeight: 600 }}>
                      ✏️ Edit Fields
                    </button>
                    <button type="button" onClick={() => setShowDrPreview(false)}
                      style={{ padding: "10px 14px", borderRadius: 9, border: "1px solid var(--border)",
                        background: "var(--bg-panel)", color: "var(--text-secondary)", cursor: "pointer" }}>
                      Cancel
                    </button>
                  </div>
                </>
              );
            })()}
          </div>
        </div>
      )}

      {/* ── DR Edit Fields Modal ─────────────────────── */}
      {showDrEdit && (
        <DrEditModal
          form={drEditForm}
          onFormChange={setDrEditForm}
          vessels={scheduleVessels}
          portEntries={drPortEntries}
          onApply={(finalPayload) => {
            setDrPayload(finalPayload);
            setDrWeightOverride(finalPayload.weightKgs || "");
            setDrDeliveryEdited(true); // trust what was just typed — don't let the auto terminal lookup overwrite it
            setShowDrEdit(false);
            // Save condition + titleStatus back to the order so they persist
            const orderUpdates = {};
            if (finalPayload.condition)   orderUpdates.condition   = finalPayload.condition;
            if (finalPayload.titleStatus) orderUpdates.titleStatus = finalPayload.titleStatus;
            if (Object.keys(orderUpdates).length) {
              fetch(`${API}/api/orders/${id}`, {
                method: "PUT",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(orderUpdates),
              }).then(() => fetchOrder()).catch(() => {});
            }
          }}
          onClose={() => setShowDrEdit(false)}
        />
      )}

      {/* ── Note Edit Modal ───────────────────────────── */}
      {showNoteEdit && (
        <div className="modal-backdrop" onClick={() => setShowNoteEdit(false)}>
          <div className="modal-card" onClick={e => e.stopPropagation()}
            style={{ width: "520px", maxWidth: "95vw" }}>
            <h2 style={{ marginTop: 0 }}>Order Note</h2>
            <textarea
              value={noteText}
              onChange={e => setNoteText(e.target.value)}
              rows={6}
              placeholder="Enter internal notes, special instructions, customer requests..."
              style={{ width: "100%", resize: "vertical", boxSizing: "border-box" }}
            />
            <div style={{ display: "flex", gap: 10, marginTop: 14 }}>
              <button type="button" onClick={saveNote}>Save Note</button>
              <button type="button" onClick={() => setShowNoteEdit(false)}
                style={{ background: "var(--bg-panel)", border: "1px solid var(--border)",
                  color: "var(--text-secondary)" }}>
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Confirm sailing (after a Draft / Rated Draft upload) ──────────── */}
      {sailConfirm && (() => {
        const sc = sailConfirm;
        const today = todayLocalISO();
        const arrPast  = sc.arrivalDate && sc.arrivalDate <= today;
        const arrBeforeSail = sc.arrivalDate && sc.sailDate && sc.arrivalDate <= sc.sailDate;
        const set = (k, v) => setSailConfirm(p => ({ ...p, [k]: v }));
        const fld = { display:"block", width:"100%", marginTop:4 };
        return (
          <div className="modal-backdrop" onClick={() => setSailConfirm(null)}>
            <div className="modal-card" onClick={e => e.stopPropagation()} style={{ width: 480 }}>
              <div style={{ display:"flex", alignItems:"center", gap:10, marginBottom:6 }}>
                <span style={{ fontSize:22 }}>🚢</span>
                <h2 style={{ margin:0 }}>Confirm sailing</h2>
              </div>
              <p style={{ fontSize:12, color:"var(--text-secondary)", margin:"0 0 14px" }}>
                {sc.docLabel} uploaded. Check the vessel, voyage and dates — the arrival date is the invoice due date.
                {sc.source === "schedule" ? " Filled from the vessel schedule." : sc.source === "order" ? " Filled from the order (no schedule match)." : ""}
              </p>
              <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:10 }}>
                <label style={{ fontSize:12, color:"var(--text-secondary)" }}>Vessel
                  <input value={sc.vessel} onChange={e => set("vessel", e.target.value.toUpperCase())} style={fld} /></label>
                <label style={{ fontSize:12, color:"var(--text-secondary)" }}>Voyage
                  <input value={sc.voyage} onChange={e => set("voyage", e.target.value.toUpperCase())} style={fld} /></label>
                <label style={{ fontSize:12, color:"var(--text-secondary)" }}>Sail date
                  <input type="date" value={sc.sailDate} onChange={e => set("sailDate", e.target.value)} style={fld} /></label>
                <label style={{ fontSize:12, color:"var(--text-secondary)" }}>Arrival date
                  <input type="date" value={sc.arrivalDate} onChange={e => set("arrivalDate", e.target.value)}
                    style={{ ...fld, ...(arrPast || arrBeforeSail || !sc.arrivalDate ? { borderColor:"#dc2626" } : {}) }} /></label>
              </div>
              {!sc.arrivalDate && <div style={{ marginTop:8, fontSize:12, color:"#dc2626", fontWeight:600 }}>⚠ No arrival date — the invoice will have no due date.</div>}
              {arrPast && <div style={{ marginTop:8, fontSize:12, color:"#dc2626", fontWeight:600 }}>⚠ Arrival is today or already past — a unit never arrives the day its draft comes in. Look up the schedule or fix it.</div>}
              {!arrPast && arrBeforeSail && <div style={{ marginTop:8, fontSize:12, color:"#dc2626", fontWeight:600 }}>⚠ Arrival is on or before the sail date.</div>}
              {sc.lookupMsg && <div style={{ marginTop:8, fontSize:12, color:"var(--text-secondary)" }}>{sc.lookupMsg}</div>}
              <div style={{ display:"flex", gap:8, marginTop:16, flexWrap:"wrap" }}>
                <button style={{ padding:"8px 16px", borderRadius:8, border:"none", background:"#2563eb", color:"#fff", fontWeight:700, fontSize:13, cursor:"pointer" }} disabled={sc.saving} onClick={async () => {
                  set("saving", true);
                  const body = {
                    vessel: sc.vessel, voyage: sc.voyage,
                    sailDate: fromISODate(sc.sailDate), arrivalDate: fromISODate(sc.arrivalDate),
                    ...(sc.cutoffDate ? { cutoffDate: sc.cutoffDate } : {}),
                  };
                  const res = await fetch(`${API}/api/orders/${id}`, { method:"PUT", headers:{ "Content-Type":"application/json" }, body: JSON.stringify(body) });
                  const data = await res.json().catch(() => ({}));
                  if (!res.ok) { set("saving", false); set("lookupMsg", "❌ " + (data.error || "Couldn't save")); return; }
                  setOrder(data); setSailConfirm(null);
                  try { fetchOrderInvoices(); } catch {}
                  setMessage(`✅ Sailing confirmed — ${body.vessel} V:${body.voyage}, arrives ${body.arrivalDate || "—"}`);
                }}>{sc.saving ? "Saving…" : "✓ Confirm"}</button>
                <button style={{ padding:"8px 14px", borderRadius:8, border:"1px solid var(--border)", background:"transparent", color:"var(--text-primary)", fontWeight:600, fontSize:13, cursor:"pointer" }} onClick={async () => {
                  set("lookupMsg", "Looking up schedule…");
                  const s = await lookupSailing({ vessel: sc.vessel, voyage: sc.voyage });
                  if (s) setSailConfirm(p => ({ ...p, ...s, source: "schedule", lookupMsg: "✓ Updated from the vessel schedule" }));
                  else set("lookupMsg", "No schedule match for that vessel / voyage.");
                }}>🔎 Look up schedule</button>
                <button style={{ padding:"8px 14px", borderRadius:8, border:"1px solid var(--border)", background:"transparent", color:"var(--text-primary)", fontWeight:600, fontSize:13, cursor:"pointer" }} onClick={() => setSailConfirm(null)}>Skip</button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* ── Towing Cost Verification Modal ──────────── */}
      {towingVerify && (
        <div className="modal-backdrop" onClick={() => setTowingVerify(null)}>
          <div className="modal-card" onClick={e => e.stopPropagation()} style={{ width: 460 }}>
            <div style={{ display:"flex", alignItems:"center", gap:10, marginBottom:16 }}>
              <span style={{ fontSize:22 }}>🚛</span>
              <h2 style={{ margin:0 }}>Towing Cost Mismatch</h2>
            </div>

            <p style={{ fontSize:13, color:"var(--text-secondary)", margin:"0 0 16px" }}>
              The dispatch sheet was scanned and found a towing cost that differs from what's stored on this order.
            </p>

            <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:10, marginBottom:20 }}>
              <div style={{ padding:"12px 16px", borderRadius:10, background:"var(--bg-panel)",
                border:"2px solid rgba(251,191,36,0.4)", textAlign:"center" }}>
                <div style={{ fontSize:11, color:"var(--text-muted)", textTransform:"uppercase",
                  letterSpacing:1, marginBottom:6 }}>Dispatch Sheet</div>
                <div style={{ fontSize:26, fontWeight:900, color:"#fbbf24" }}>
                  ${towingVerify.dispatchCost.toLocaleString()}
                </div>
              </div>
              <div style={{ padding:"12px 16px", borderRadius:10, background:"var(--bg-panel)",
                border:"1px solid var(--border)", textAlign:"center" }}>
                <div style={{ fontSize:11, color:"var(--text-muted)", textTransform:"uppercase",
                  letterSpacing:1, marginBottom:6 }}>Currently Stored</div>
                <div style={{ fontSize:26, fontWeight:900,
                  color: towingVerify.currentCost === 0 ? "var(--text-muted)" : "var(--text-primary)" }}>
                  {towingVerify.currentCost === 0 ? "—" : `$${towingVerify.currentCost.toLocaleString()}`}
                </div>
              </div>
            </div>

            {/* Checkbox: also update pricing table */}
            <TowingVerifyForm
              verify={towingVerify}
              orderId={id}
              deliveryLocation={order?.deliveryLocation}
              onDone={(updated) => {
                setTowingVerify(null);
                if (updated) fetchOrder();
              }}
            />
          </div>
        </div>
      )}

      {dispatchWarnings && (
        <div className="modal-backdrop" onClick={() => setDispatchWarnings(null)}>
          <div className="modal-card" onClick={e => e.stopPropagation()} style={{ width: 500 }}>
            <div style={{ display:"flex", alignItems:"center", gap:10, marginBottom:4 }}>
              <span style={{ fontSize:22 }}>⚠️</span>
              <h2 style={{ margin:0 }}>Dispatch Sheet Mismatch</h2>
            </div>
            <p style={{ fontSize:13, color:"var(--text-secondary)", margin:"0 0 16px" }}>
              The dispatch sheet was scanned and contains information that doesn't match this order.
              Review carefully before proceeding.
            </p>
            <div style={{ display:"flex", flexDirection:"column", gap:8, marginBottom:20 }}>
              {dispatchWarnings.map((w, i) => (
                <div key={i} style={{
                  padding:"12px 14px", borderRadius:8,
                  background: w.severity === "error" ? "rgba(239,68,68,0.08)" : "rgba(251,191,36,0.08)",
                  border: `1px solid ${w.severity === "error" ? "rgba(239,68,68,0.4)" : "rgba(251,191,36,0.35)"}`,
                }}>
                  <div style={{ fontSize:11, fontWeight:700, textTransform:"uppercase", letterSpacing:"0.06em",
                    color: w.severity === "error" ? "#ef4444" : "#fbbf24", marginBottom:6 }}>
                    {w.severity === "error" ? "⛔ " : "⚠️ "}{w.field}
                  </div>
                  <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:8 }}>
                    <div style={{ fontSize:12 }}>
                      <div style={{ color:"var(--text-muted)", marginBottom:2 }}>Dispatch sheet</div>
                      <div style={{ fontWeight:600, color:"var(--text-primary)" }}>{w.dispatch}</div>
                    </div>
                    <div style={{ fontSize:12 }}>
                      <div style={{ color:"var(--text-muted)", marginBottom:2 }}>This order</div>
                      <div style={{ fontWeight:600, color:"var(--text-primary)" }}>{w.order}</div>
                    </div>
                  </div>
                </div>
              ))}
            </div>
            <div style={{ display:"flex", justifyContent:"flex-end", gap:10 }}>
              <button style={{ padding:"8px 14px", borderRadius:8, border:"1px solid var(--border)", background:"transparent", color:"var(--text-primary)", fontWeight:600, fontSize:13, cursor:"pointer" }} onClick={() => setDispatchWarnings(null)}>
                Acknowledged
              </button>
            </div>
          </div>
        </div>
      )}

      {feeForm && (
        <div className="modal-backdrop" onClick={() => setFeeForm(null)}>
          <form className="modal-card" onClick={(e) => e.stopPropagation()} onSubmit={submitDriverFee} style={{ width: "520px" }}>
            <h2 style={{ marginTop: 0 }}>{feeForm.index === null ? "Add Fee" : "Edit Fee"}</h2>
            <div style={{ display:"grid", gridTemplateColumns:"minmax(0,1fr) 110px 110px", gap:8 }}>
              {[
                ["description", "Description", "e.g. Battery, Storage"],
                ["cost", "Cost ($)", "0.00"],
                ["sell", "Sell ($)", "0.00"],
              ].map(([key, label, hint]) => (
                <label key={key} style={{ display:"flex", flexDirection:"column", gap:4, fontSize:11, fontWeight:700,
                  textTransform:"uppercase", color:"var(--text-muted)" }}>
                  {label}
                  <input
                    autoFocus={key === "description"}
                    type={key === "description" ? "text" : "number"}
                    min={key === "description" ? undefined : "0"}
                    step={key === "description" ? undefined : "0.01"}
                    value={feeForm[key]}
                    placeholder={hint}
                    onChange={(e) => setFeeForm(f => ({ ...f, [key]: e.target.value }))}
                    style={{ width:"100%", boxSizing:"border-box", padding:"8px 10px", borderRadius:8, fontSize:14,
                      border:"1px solid var(--border)", background:"var(--bg-input)", color:"var(--text-primary)" }}
                  />
                </label>
              ))}
            </div>
            <div style={{ display:"flex", justifyContent:"flex-end", gap:8, marginTop:16 }}>
              <button type="button" onClick={() => setFeeForm(null)}
                style={{ padding:"8px 16px", borderRadius:8, border:"1px solid var(--border)",
                  background:"var(--bg-panel)", color:"var(--text-secondary)", cursor:"pointer" }}>Cancel</button>
              <button type="submit"
                style={{ padding:"8px 18px", borderRadius:8, border:"none",
                  background:"#2563eb", color:"white", cursor:"pointer", fontWeight:700 }}>Save Fee</button>
            </div>
          </form>
        </div>
      )}

      {showCosts && (
        <div
          className="modal-backdrop"
          onClick={() => setShowCosts(false)}
        >
          <div
            className="modal-card"
            onClick={(e) => e.stopPropagation()}
            style={{ width: "520px" }}
          >
            <h2 style={{ marginTop: 0 }}>Additional Costs</h2>

            <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>

              {/* Customer-facing sell prices */}
              <div style={{ fontSize:11, fontWeight:700, color:"var(--accent)", textTransform:"uppercase",
                letterSpacing:1, padding:"4px 0 2px" }}>Sell Prices (Customer-Facing)</div>
              <CostRow
                label="Towing Charge"
                value={charges.towingCharge}
                onChange={(v) => updateCharge("towingCharge", v)}
              />

              {/* Extra tow lines */}
              {(charges.extraTows || []).map((tow, ti) => (
                <div key={ti} style={{ display:"grid", gridTemplateColumns:"1fr 120px 120px auto", gap:6, alignItems:"center", marginBottom:4 }}>
                  <input
                    value={tow.description}
                    onChange={e => {
                      const updated = [...(charges.extraTows||[])];
                      updated[ti] = { ...updated[ti], description: e.target.value };
                      updateCharge("extraTows", updated);
                    }}
                    placeholder="e.g. Warehouse to Port"
                    style={{ padding:"6px 8px", fontSize:12, border:"1px solid var(--border)", borderRadius:5, background:"var(--bg-input)", color:"var(--text-primary)" }}
                  />
                  <input
                    type="number"
                    value={tow.amount || ""}
                    onChange={e => {
                      const updated = [...(charges.extraTows||[])];
                      updated[ti] = { ...updated[ti], amount: e.target.value };
                      updateCharge("extraTows", updated);
                    }}
                    placeholder="Sell"
                    style={{ padding:"6px 8px", fontSize:13, textAlign:"right", border:"1px solid var(--border)", borderRadius:5, background:"var(--bg-input)", color:"var(--accent)" }}
                  />
                  <input
                    type="number"
                    value={tow.cost || ""}
                    onChange={e => {
                      const updated = [...(charges.extraTows||[])];
                      updated[ti] = { ...updated[ti], cost: e.target.value };
                      updateCharge("extraTows", updated);
                    }}
                    placeholder="Cost"
                    style={{ padding:"6px 8px", fontSize:13, textAlign:"right", border:"1px solid var(--border)", borderRadius:5, background:"var(--bg-input)", color:"#f87171" }}
                  />
                  <button onClick={() => {
                    const updated = (charges.extraTows||[]).filter((_,i) => i !== ti);
                    updateCharge("extraTows", updated);
                  }} style={{ background:"none", border:"none", color:"#f87171", cursor:"pointer", fontSize:16, padding:"0 4px" }}>✕</button>
                </div>
              ))}
              <button onClick={() => updateCharge("extraTows", [...(charges.extraTows||[]), { description:"", amount:"", cost:"" }])}
                style={{ fontSize:11, color:"var(--accent)", background:"none", border:"1px dashed var(--border)", borderRadius:5,
                  padding:"4px 10px", cursor:"pointer", marginBottom:8, width:"100%" }}>
                + Add Additional Tow
              </button>

              <CostRow
                label="Ocean Freight"
                value={charges.oceanFreight}
                onChange={(v) => updateCharge("oceanFreight", v)}
              />

              {/* Internal costs */}
              <div style={{ fontSize:11, fontWeight:700, color:"#f87171", textTransform:"uppercase",
                letterSpacing:1, padding:"8px 0 2px", borderTop:"1px solid var(--border)", marginTop:4 }}>
                Internal Costs (Not Printed)
              </div>
              <CostRow
                label="Towing Cost"
                value={charges.towingCost}
                onChange={(v) => updateCharge("towingCost", v)}
              />
              <CostRow
                label="Ocean Cost"
                value={charges.oceanCost}
                onChange={(v) => updateCharge("oceanCost", v)}
              />

              <div style={{ borderTop:"1px solid var(--border)", marginTop:4, paddingTop:8 }}>
                <div style={{ display:"grid", gridTemplateColumns:"1fr 120px 120px", gap:8, fontSize:11,
                  fontWeight:700, textTransform:"uppercase", letterSpacing:1, marginBottom:4 }}>
                  <span style={{ color:"var(--text-muted)" }}>Additional Fees</span>
                  <span style={{ color:"var(--accent)", textAlign:"right" }}>Sell</span>
                  <span style={{ color:"#f87171", textAlign:"right" }}>Cost</span>
                </div>
              </div>
              {feeRows.map(([key, label, opts = {}]) => {
                // Show empty string when value is zero so placeholder is visible
                const sellVal = Number(charges[key] || 0);
                const displaySell = sellVal === 0 ? "" : (charges[key] || "");
                return (
                <div key={key}>
                  <div style={{ display:"grid", gridTemplateColumns:"1fr 120px 120px", gap:8, alignItems:"center", fontSize:13 }}>
                    <label style={{ fontSize:13 }}>{label}</label>
                    <input
                      type="number"
                      placeholder={opts.defaultSell ? `$${opts.defaultSell}` : "Sell"}
                      value={displaySell}
                      onFocus={() => {
                        if (opts.defaultSell && sellVal === 0) {
                          updateCharge(key, String(opts.defaultSell));
                          if (opts.defaultCost && Number(charges[key + "Cost"] || 0) === 0)
                            updateCharge(key + "Cost", Number(opts.defaultCost).toFixed(2));
                        }
                      }}
                      onChange={e => {
                        updateCharge(key, e.target.value);
                        // Fee added → its standard cost comes with it (e.g. FedEx/Mailing $11.80)
                        if (opts.defaultCost && Number(e.target.value) > 0 && Number(charges[key + "Cost"] || 0) === 0)
                          updateCharge(key + "Cost", Number(opts.defaultCost).toFixed(2));
                      }}
                      style={{ padding:"7px 8px", fontSize:13, textAlign:"right",
                        border:"1px solid var(--border)", borderRadius:5,
                        background:"var(--bg-input)", color:"var(--accent)" }}
                    />
                    <input
                      type="number"
                      placeholder={opts.defaultCost ? `$${opts.defaultCost}` : "Cost"}
                      value={Number(charges[key + "Cost"] || 0) === 0 ? "" : (charges[key + "Cost"] || "")}
                      onFocus={() => {
                        if (opts.defaultCost && Number(charges[key + "Cost"] || 0) === 0) {
                          updateCharge(key + "Cost", String(opts.defaultCost));
                        }
                      }}
                      onChange={e => updateCharge(key + "Cost", e.target.value)}
                      style={{ padding:"7px 8px", fontSize:13, textAlign:"right",
                        border:"1px solid var(--border)", borderRadius:5,
                        background:"var(--bg-input)", color:"#f87171" }}
                    />
                  </div>
                  {/* Description box — always visible for Mechanical Charges */}
                  {opts.hasDesc && (
                    <input
                      type="text"
                      placeholder="Describe work done e.g. tire change, battery, oil…"
                      value={charges[key + "Desc"] || ""}
                      onChange={e => updateCharge(key + "Desc", e.target.value)}
                      style={{
                        width: "calc(100% - 250px)", padding: "3px 8px", fontSize: 11,
                        marginTop: 3, borderRadius: 5,
                        border: "1px solid var(--border)",
                        background: "var(--bg-input)", color: "var(--text-secondary)",
                        fontStyle: "italic",
                      }}
                    />
                  )}
                </div>
                );
              })}
            </div>

            <div style={{ display: "flex", gap: "10px", marginTop: "16px" }}>
              <button type="button" onClick={saveCharges}>
                Save Costs
              </button>

              <button type="button" onClick={() => setShowCosts(false)}>
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {showInvoice && (
        <div className="modal-backdrop" onClick={() => setShowInvoice(false)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()} style={{ width: "760px" }}>
            <h2 style={{ marginTop: 0 }}>Generate Invoice</h2>

            <p style={{ color: "var(--text-muted)", fontSize: "13px", marginTop: 0 }}>
              Order #{order.refNumber} &mdash; {order.year} {order.make} {order.model}
              {order.vin && <span style={{ fontFamily: "monospace", marginLeft: 6, color: "var(--text-secondary)" }}>
                {order.vin}
              </span>}
            </p>

            {/* Line items */}
            <div style={{ fontSize: 11, fontWeight: 700, textTransform: "uppercase",
              letterSpacing: 1, color: "var(--text-muted)", marginBottom: 8 }}>
              Line Items
            </div>
            <div style={{ display: "grid", gap: "8px", marginBottom: 10 }}>
              {/* Header */}
              <div style={{ display: "grid", gridTemplateColumns: "1fr 140px 34px", gap: 8 }}>
                <span style={{ fontSize: 11, color: "var(--text-muted)", paddingLeft: 2 }}>Description</span>
                <span style={{ fontSize: 11, color: "var(--text-muted)", textAlign: "right" }}>Amount</span>
                <span />
              </div>
              {invoiceItems.map((item, index) => (
                <div key={index} style={{ display: "grid", gridTemplateColumns: "1fr 140px 34px", gap: "8px", alignItems: "center" }}>
                  <input
                    value={item.description}
                    onChange={(e) => updateInvoiceItem(index, "description", e.target.value)}
                    placeholder="Description"
                  />
                  <input
                    value={item.amount}
                    onChange={(e) => updateInvoiceItem(index, "amount", e.target.value)}
                    placeholder="0.00"
                    style={{ textAlign: "right", fontFamily: "monospace" }}
                  />
                  <button type="button" onClick={() => removeInvoiceItem(index)}
                    style={{ background: "none", border: "none", color: "#f87171",
                      cursor: "pointer", fontSize: 18, lineHeight: 1, padding: "0 4px" }}>
                    ×
                  </button>
                </div>
              ))}
            </div>

            <button type="button" onClick={addInvoiceItem}
              style={{ fontSize: 12, padding: "5px 12px", borderRadius: 6,
                border: "1px dashed var(--border)", background: "transparent",
                color: "var(--text-muted)", cursor: "pointer", marginBottom: 16 }}>
              + Add Line Item
            </button>

            {/* Total */}
            <div style={{ display: "flex", justifyContent: "flex-end", marginBottom: 18 }}>
              <div style={{ padding: "12px 20px", borderRadius: 10, background: "var(--bg-panel)",
                border: "1px solid var(--border)", minWidth: 180, textAlign: "right" }}>
                <div style={{ fontSize: 11, color: "var(--text-muted)", textTransform: "uppercase",
                  letterSpacing: 1, marginBottom: 4 }}>Total Due</div>
                <div style={{ fontSize: 22, fontWeight: 800, fontFamily: "monospace", color: "var(--accent)" }}>
                  ${invoiceTotal.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </div>
              </div>
            </div>

            {/* Due date + notes */}
            <div style={{ display: "grid", gridTemplateColumns: "200px 1fr", gap: 12, marginBottom: 18 }}>
              <label style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                Due Date
                <input type="date" value={invoiceDueDate}
                  onChange={e => { setInvoiceDueDate(e.target.value); setInvoiceDueSource(e.target.value ? "manual" : ""); }}
                  style={{ display: "block", width: "100%", marginTop: 4,
                    ...(invoiceDueDate && invoiceDueDate < todayLocalISO() ? { borderColor: "#dc2626" } : {}) }} />
                {(() => {
                  if (!invoiceDueDate)
                    return <div style={{ marginTop: 4, fontSize: 11, color: "var(--warning)" }}>No arrival date found — the invoice will have no due date</div>;
                  const shown = new Date(invoiceDueDate + "T00:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
                  const src = invoiceDueSource === "arrival" ? "order's arrival date"
                            : invoiceDueSource === "load" ? "container load's arrival date"
                            : invoiceDueSource === "schedule" ? "vessel schedule arrival"
                            : invoiceDueSource === "manual" ? "entered by you" : "";
                  const past = invoiceDueDate < todayLocalISO();
                  return (
                    <div style={{ marginTop: 4, fontSize: 11, lineHeight: 1.35 }}>
                      <div style={{ color: "var(--text-secondary)" }}>Invoice will be due <strong>{shown}</strong>{src ? ` (${src})` : ""}</div>
                      {past && (
                        <div style={{ color: "#dc2626", fontWeight: 600 }}>
                          ⚠ That date has already passed — the invoice will be overdue as soon as it's sent
                        </div>
                      )}
                    </div>
                  );
                })()}
              </label>
              <label style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                Notes (optional)
                <input value={invoiceNotes}
                  onChange={e => setInvoiceNotes(e.target.value)}
                  placeholder="Payment instructions, bank details, etc."
                  style={{ display: "block", width: "100%", marginTop: 4, boxSizing: "border-box" }} />
              </label>
            </div>

            <div style={{ display: "flex", gap: "10px" }}>
              <button type="button" onClick={generateInvoicePdf} disabled={invoiceSaving}
                style={{ padding: "10px 22px", borderRadius: 8, border: "none",
                  background: "#2563eb", color: "white", cursor: invoiceSaving ? "default" : "pointer",
                  fontWeight: 700, opacity: invoiceSaving ? 0.7 : 1 }}>
                {invoiceSaving ? "Saving…" : "💾 Save & Download PDF"}
              </button>
              <button type="button" onClick={() => setShowInvoice(false)}
                style={{ padding: "10px 14px", borderRadius: 8, border: "1px solid var(--border)",
                  background: "var(--bg-panel)", color: "var(--text-secondary)", cursor: "pointer" }}>
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}
      {/* ── Add Bill Modal ───────────────────────────── */}
      {showAddBill && (
        <div className="modal-backdrop" onClick={() => setShowAddBill(false)}>
          <div className="modal-card" onClick={e => e.stopPropagation()}
            style={{ width:"620px", maxWidth:"95vw" }}>

            {/* Header + tab switcher */}
            <div style={{ display:"flex", alignItems:"center", justifyContent:"space-between", marginBottom:16 }}>
              <h2 style={{ margin:0 }}>{editingBill ? "Edit Bill" : "Add Bill"} — Order #{order.refNumber}</h2>
              <div style={{ display:"flex", gap:4, background:"var(--bg-panel)", borderRadius:8, padding:3 }}>
                <button type="button" onClick={() => setBillMode("manual")}
                  style={{ padding:"5px 14px", borderRadius:6, border:"none", cursor:"pointer", fontSize:12,
                    background:billMode==="manual" ? "var(--accent)" : "transparent",
                    color:billMode==="manual" ? "white" : "var(--text-secondary)" }}>
                  ✏️ Manual
                </button>
                <button type="button"
                  onClick={() => { setBillMode("paste"); setBillParseResult(null); }}
                  style={{ padding:"5px 14px", borderRadius:6, border:"none", cursor:"pointer", fontSize:12,
                    background:billMode==="paste" ? "var(--accent)" : "transparent",
                    color:billMode==="paste" ? "white" : "var(--text-secondary)" }}>
                  📄 From Invoice
                </button>
              </div>
            </div>

            {/* Order context badge */}
            <div style={{ fontSize:12, color:"var(--text-muted)", marginBottom:16 }}>
              Linked to: <strong style={{ color:"var(--accent)" }}>{order.refNumber}</strong>
              {(order.year || order.make) && (
                <span style={{ marginLeft:8 }}>
                  · {[order.year, order.make, order.model].filter(Boolean).join(" ")}
                </span>
              )}
            </div>

            {/* ── Paste / parse mode ── */}
            {billMode === "paste" && (
              <div>
                <p style={{ fontSize:13, color:"var(--text-secondary)", marginBottom:10 }}>
                  Paste the text from a dispatch sheet, invoice, or bill — we'll extract the key fields automatically.
                </p>
                <textarea
                  value={billDocPaste}
                  onChange={e => setBillDocPaste(e.target.value)}
                  rows={10}
                  placeholder="Paste invoice / dispatch text here…"
                  style={{ width:"100%", resize:"vertical", boxSizing:"border-box",
                    fontFamily:"monospace", fontSize:12 }}
                />
                <div style={{ display:"flex", gap:10, marginTop:10 }}>
                  <button type="button"
                    disabled={!billDocPaste.trim() || billParsing}
                    onClick={async () => {
                      setBillParsing(true);
                      try {
                        const r = await fetch(`${API}/api/vendors/parse-document`, {
                          method:  "POST",
                          headers: { "Content-Type": "application/json" },
                          body:    JSON.stringify({ text: billDocPaste }),
                        });
                        const parsed = await r.json();
                        setBillForm(prev => ({
                          ...prev,
                          vendor:        parsed.vendor        || prev.vendor        || "",
                          amount:        parsed.amount        || prev.amount        || "",
                          date:          parsed.date          || prev.date          || new Date().toISOString().slice(0,10),
                          category:      parsed.category      || prev.category      || "Towing / Transport",
                          description:   parsed.description   || prev.description   || "",
                          invoiceNumber: parsed.invoiceNumber || prev.invoiceNumber || "",
                          notes:         parsed.orderRef      ? `Ref: ${parsed.orderRef}` : prev.notes || "",
                        }));
                        setBillParseResult(parsed);
                        setBillMode("manual");
                      } catch { alert("Parse failed — try manual entry."); }
                      setBillParsing(false);
                    }}
                    style={{ padding:"10px 20px", borderRadius:8, border:"none", fontWeight:600,
                      background: billDocPaste.trim() ? "#2563eb" : "var(--bg-panel)",
                      color:      billDocPaste.trim() ? "white"   : "var(--text-muted)",
                      cursor:     billDocPaste.trim() ? "pointer" : "default" }}>
                    {billParsing ? "Parsing…" : "⚡ Parse Document"}
                  </button>
                  <button type="button" onClick={() => setShowAddBill(false)}
                    style={{ padding:"10px 14px", borderRadius:8, border:"1px solid var(--border)",
                      background:"var(--bg-panel)", color:"var(--text-secondary)", cursor:"pointer" }}>
                    Cancel
                  </button>
                </div>
              </div>
            )}

            {/* ── Manual / review form ── */}
            {billMode === "manual" && (
              <div>
                {billParseResult && (
                  <div style={{ marginBottom:12, padding:"8px 12px", borderRadius:8, fontSize:12,
                    background:"rgba(5,150,105,0.1)", border:"1px solid rgba(5,150,105,0.3)", color:"#34d399" }}>
                    ✅ Document parsed — review the fields below then save.
                  </div>
                )}

                <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:10, marginBottom:10 }}>
                  <label style={{ fontSize:12, color:"var(--text-secondary)" }}>
                    Category *
                    <select value={billForm.category||""}
                      onChange={e => setBillForm(f=>({...f,category:e.target.value}))}
                      style={{ display:"block", width:"100%", marginTop:4 }}>
                      {BILL_CATEGORIES.map(c => <option key={c}>{c}</option>)}
                    </select>
                  </label>
                  <label style={{ fontSize:12, color:"var(--text-secondary)" }}>
                    Date
                    <input type="date" value={billForm.date||""}
                      onChange={e => setBillForm(f=>({...f,date:e.target.value}))}
                      style={{ display:"block", width:"100%", marginTop:4 }} />
                  </label>
                </div>

                <label style={{ fontSize:12, color:"var(--text-secondary)", display:"block", marginBottom:10 }}>
                  Vendor
                  <input value={billForm.vendor||""} list="bill-vendor-list"
                    onChange={e => setBillForm(f=>({...f,vendor:e.target.value}))}
                    placeholder="Type or select vendor…" autoComplete="off"
                    style={{ display:"block", width:"100%", marginTop:4, boxSizing:"border-box" }} />
                  {billVendors.length > 0 && (
                    <datalist id="bill-vendor-list">
                      {billVendors.map(v => <option key={v._id} value={v.name} />)}
                    </datalist>
                  )}
                </label>

                <label style={{ fontSize:12, color:"var(--text-secondary)", display:"block", marginBottom:10 }}>
                  Description *
                  <input value={billForm.description||""}
                    onChange={e => setBillForm(f=>({...f,description:e.target.value}))}
                    placeholder="e.g. 2019 Toyota Camry — VIN: 1G1BE5…"
                    style={{ display:"block", width:"100%", marginTop:4, boxSizing:"border-box" }} />
                </label>

                <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr 1fr", gap:10, marginBottom:10 }}>
                  <label style={{ fontSize:12, color:"var(--text-secondary)" }}>
                    Amount ($) *
                    <input type="number" min="0" step="0.01" value={billForm.amount||""}
                      onChange={e => setBillForm(f=>({...f,amount:e.target.value}))}
                      placeholder="0.00"
                      style={{ display:"block", width:"100%", marginTop:4, textAlign:"right" }} />
                  </label>
                  <label style={{ fontSize:12, color:"var(--text-secondary)" }}>
                    Order Ref
                    <input value={billForm.orderRef||""}
                      onChange={e => setBillForm(f=>({...f,orderRef:e.target.value}))}
                      style={{ display:"block", width:"100%", marginTop:4 }} />
                  </label>
                  <label style={{ fontSize:12, color:"var(--text-secondary)" }}>
                    Invoice #
                    <input value={billForm.invoiceNumber||""}
                      onChange={e => setBillForm(f=>({...f,invoiceNumber:e.target.value}))}
                      placeholder="e.g. INV-0042"
                      style={{ display:"block", width:"100%", marginTop:4 }} />
                  </label>
                </div>

                <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:10, marginBottom:10 }}>
                  <label style={{ fontSize:12, color:"var(--text-secondary)" }}>
                    Payment Status
                    <select value={billForm.status||"unpaid"}
                      onChange={e => setBillForm(f=>({...f,status:e.target.value}))}
                      style={{ display:"block", width:"100%", marginTop:4 }}>
                      <option value="unpaid">Unpaid</option>
                      <option value="paid">Paid</option>
                    </select>
                  </label>
                  {billForm.status === "paid" && (
                    <label style={{ fontSize:12, color:"var(--text-secondary)" }}>
                      Paid Date
                      <input type="date" value={billForm.paidDate||""}
                        onChange={e => setBillForm(f=>({...f,paidDate:e.target.value}))}
                        style={{ display:"block", width:"100%", marginTop:4 }} />
                    </label>
                  )}
                </div>

                <label style={{ fontSize:12, color:"var(--text-secondary)", display:"block", marginBottom:12 }}>
                  Notes
                  <textarea value={billForm.notes||""}
                    onChange={e => setBillForm(f=>({...f,notes:e.target.value}))}
                    rows={2}
                    style={{ display:"block", width:"100%", marginTop:4, resize:"vertical", boxSizing:"border-box" }} />
                </label>

                {/* ── Extra Charge Lines ── */}
                <div style={{ marginBottom:12 }}>
                  <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:6 }}>
                    <span style={{ fontSize:12, color:"var(--text-secondary)" }}>Extra Charges</span>
                    <button type="button"
                      onClick={() => setBillExtraLines(l => [...l, { description: "", amount: "" }])}
                      style={{ fontSize:11, padding:"3px 10px", borderRadius:6, border:"1px solid var(--border)",
                        background:"none", color:"var(--success)", cursor:"pointer" }}>
                      + Add Line
                    </button>
                  </div>
                  {billExtraLines.map((line, i) => (
                    <div key={i} style={{ display:"grid", gridTemplateColumns:"1fr 120px 28px", gap:6, alignItems:"center", marginBottom:6 }}>
                      <input
                        value={line.description}
                        onChange={e => setBillExtraLines(ls => ls.map((l, j) => j===i ? {...l, description: e.target.value} : l))}
                        placeholder="e.g. Storage Fee, Gate Fee…"
                        style={{ padding:"6px 10px", borderRadius:6, border:"1px solid var(--border)",
                          background:"var(--bg-input)", color:"var(--text-primary)", fontSize:13, boxSizing:"border-box" }} />
                      <input
                        type="number" min="0" step="0.01"
                        value={line.amount}
                        onChange={e => setBillExtraLines(ls => ls.map((l, j) => j===i ? {...l, amount: e.target.value} : l))}
                        placeholder="0.00"
                        style={{ padding:"6px 10px", borderRadius:6, border:"1px solid var(--border)",
                          background:"var(--bg-input)", color:"var(--success)", fontSize:13, fontWeight:600, boxSizing:"border-box", textAlign:"right" }} />
                      <button type="button"
                        onClick={() => setBillExtraLines(ls => ls.filter((_, j) => j !== i))}
                        style={{ background:"none", border:"none", color:"var(--danger)", cursor:"pointer", fontSize:16, padding:0 }}>✕</button>
                    </div>
                  ))}
                  {billExtraLines.length > 0 && (
                    <div style={{ textAlign:"right", fontSize:12, color:"var(--text-muted)" }}>
                      Total incl. extras: <strong style={{ color:"var(--success)" }}>
                        ${(Number(billForm.amount||0) + billExtraLines.reduce((s,l) => s + Number(l.amount||0), 0)).toFixed(2)}
                      </strong>
                    </div>
                  )}
                </div>

                {/* File drop zones */}
                <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:10, marginBottom:16 }}>
                  <DropZone
                    label="Bill / Invoice Document"
                    hint="Drop the vendor's invoice"
                    file={billDocFile} setFile={setBillDocFile}
                    existingUrl={editingBill?.billFileName
                      ? `${API}/api/expenses/${editingBill._id}/bill` : null}
                    existingName="View bill"
                    onRemoveExisting={() => removeBillFile("bill")}
                  />
                  <DropZone
                    label="Payment Receipt"
                    hint="Drop proof of payment"
                    file={billReceiptFile} setFile={setBillReceiptFile}
                    existingUrl={editingBill?.receiptFileName
                      ? `${API}/api/expenses/${editingBill._id}/receipt` : null}
                    existingName="View receipt"
                    onRemoveExisting={() => removeBillFile("receipt")}
                  />
                </div>

                {billError && (
                  <div style={{ padding:"8px 12px", background:"var(--danger-dim)", border:"1px solid var(--danger)", borderRadius:7, fontSize:12, color:"var(--danger)", marginBottom:4 }}>
                    {billError}
                  </div>
                )}
                <div style={{ display:"flex", gap:10, flexWrap:"wrap", alignItems:"center" }}>
                  <button type="button" onClick={() => saveBill(false)} disabled={billSaving}
                    style={{ padding:"10px 20px", borderRadius:8, border:"none",
                      background:"#059669", color:"white", cursor:"pointer", fontWeight:700 }}>
                    {billSaving ? "Saving…" : editingBill ? "💾 Update Bill" : "💾 Save Bill"}
                  </button>
                  {billError && billError.includes("duplicate") && (
                    <button type="button" onClick={() => saveBill(true)} disabled={billSaving}
                      style={{ padding:"10px 16px", borderRadius:8, border:"1px solid var(--warning)",
                        background:"none", color:"var(--warning)", cursor:"pointer", fontWeight:600, fontSize:12 }}>
                      Save Anyway
                    </button>
                  )}
                  <button type="button" onClick={() => { setShowAddBill(false); setBillError(""); }}
                    style={{ padding:"10px 14px", borderRadius:8, border:"1px solid var(--border)",
                      background:"var(--bg-panel)", color:"var(--text-secondary)", cursor:"pointer" }}>
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ── DR Send Modal ── */}
      {drSendModal && (
        <div style={{ position:"fixed", inset:0, background:"rgba(0,0,0,0.7)", zIndex:2000, display:"flex", alignItems:"center", justifyContent:"center", padding:16 }}>
          <div style={{ background:"var(--bg-panel)", border:"1px solid var(--border)", borderRadius:12, padding:28, width:480, maxWidth:"95vw" }}>
            <h3 style={{ margin:"0 0 18px", color:"var(--text-primary)" }}>✉️ Send Dock Receipt</h3>
            {portLineIssues().length > 0 && (
              <div style={{ marginBottom:14, padding:"10px 12px", borderRadius:8, border:"1px solid rgba(220,38,38,0.5)", background:"rgba(220,38,38,0.1)", color:"#dc2626", fontSize:12 }}>
                <b>⚠️ Line / port mismatch — check before sending</b>
                {portLineIssues().map((t, i) => <div key={i} style={{ marginTop:4 }}>{t}</div>)}
              </div>
            )}
            <datalist id="contacts-list">
              {googleContacts.flatMap(c => c.emails.map(e => (
                <option key={`${c.name}-${e}`} value={e} label={c.name} />
              )))}
            </datalist>
            {[
              { label:"Customer Email (separate multiple with commas)", value: drSendTo, set: setDrSendTo, placeholder:"a@b.com, Name <c@d.com>, ...", list:"contacts-list" },
              { label:"Trucker Email (optional)", value: drSendTrucker, set: setDrSendTrucker, placeholder:"trucker@example.com", list:"contacts-list" },
              { label:"Subject", value: drSendSubject, set: setDrSendSubject, placeholder:"Subject" },
            ].map(({ label, value, set, placeholder, list }) => (
              <label key={label} style={{ display:"block", marginBottom:12, fontSize:12, color:"var(--text-secondary)" }}>
                {label}
                <input value={value} onChange={e => set(e.target.value)} placeholder={placeholder}
                  list={list}
                  style={{ display:"block", width:"100%", marginTop:4, padding:"8px 10px", background:"var(--bg-base)", border:"1px solid var(--border)", borderRadius:6, color:"var(--text-primary)", fontSize:13, boxSizing:"border-box" }} />
              </label>
            ))}
            {drTruckerFrom && drSendTrucker.trim() === drTruckerFrom.email && (
              <p style={{ margin:"-6px 0 12px", fontSize:11, color:"#b45309" }}>
                📇 Trucker email filled from Vendors — <strong>{drTruckerFrom.vendor}</strong>. Double-check it's this load's driver.
              </p>
            )}
            <label style={{ display:"block", marginBottom:18, fontSize:12, color:"var(--text-secondary)" }}>
              Message
              <textarea value={drSendBody} onChange={e => setDrSendBody(e.target.value)} rows={5}
                style={{ display:"block", width:"100%", marginTop:4, padding:"8px 10px", background:"var(--bg-base)", border:"1px solid var(--border)", borderRadius:6, color:"var(--text-primary)", fontSize:13, resize:"vertical", boxSizing:"border-box" }} />
            </label>
            <div style={{ display:"flex", gap:10, justifyContent:"flex-end" }}>
              <button onClick={() => setDrSendModal(null)} style={{ padding:"8px 18px", background:"none", border:"1px solid var(--border)", borderRadius:8, color:"var(--text-secondary)", cursor:"pointer" }}>Skip</button>
              <button onClick={sendDrEmail} disabled={drSending} style={{ padding:"8px 20px", background:"#059669", color:"#fff", border:"none", borderRadius:8, cursor:"pointer", fontWeight:600 }}>
                {drSending ? "Sending…" : "Send DR"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Send Draft BL Modal ── */}
      {draftSendModal && (
        <div style={{ position:"fixed", inset:0, background:"rgba(0,0,0,0.7)", zIndex:2000, display:"flex", alignItems:"center", justifyContent:"center", padding:16 }}>
          <div style={{ background:"var(--bg-panel)", border:"1px solid #38bdf8", borderRadius:12, padding:28, width:500, maxWidth:"95vw" }}>
            <h3 style={{ margin:"0 0 4px", color:"#38bdf8" }}>📨 Send Draft BL to Customer</h3>
            <p style={{ margin:"0 0 18px", fontSize:12, color:"var(--text-muted)" }}>{draftSendModal.filename}</p>
            {[
              { label:"To (Customer Email)", value: draftSendTo, set: setDraftSendTo, placeholder:"customer@example.com" },
              { label:"Subject", value: draftSendSubject, set: setDraftSendSubject, placeholder:"Subject" },
            ].map(({ label, value, set, placeholder }) => (
              <label key={label} style={{ display:"block", marginBottom:12, fontSize:12, color:"var(--text-secondary)" }}>
                {label}
                <input value={value} onChange={e => set(e.target.value)} placeholder={placeholder}
                  style={{ display:"block", width:"100%", marginTop:4, padding:"8px 10px", background:"var(--bg-base)", border:"1px solid var(--border)", borderRadius:6, color:"var(--text-primary)", fontSize:13, boxSizing:"border-box" }} />
              </label>
            ))}
            <label style={{ display:"block", marginBottom:18, fontSize:12, color:"var(--text-secondary)" }}>
              Message
              <textarea value={draftSendBody} onChange={e => setDraftSendBody(e.target.value)} rows={6}
                style={{ display:"block", width:"100%", marginTop:4, padding:"8px 10px", background:"var(--bg-base)", border:"1px solid var(--border)", borderRadius:6, color:"var(--text-primary)", fontSize:13, resize:"vertical", boxSizing:"border-box" }} />
            </label>
            <div style={{ display:"flex", gap:10, justifyContent:"flex-end" }}>
              <button onClick={() => setDraftSendModal(null)} style={{ padding:"8px 18px", background:"none", border:"1px solid var(--border)", borderRadius:8, color:"var(--text-secondary)", cursor:"pointer" }}>Cancel</button>
              <button onClick={sendDraftEmail} disabled={draftSending} style={{ padding:"8px 20px", background:"#0284c7", color:"#fff", border:"none", borderRadius:8, cursor:"pointer", fontWeight:600, opacity:draftSending?0.6:1 }}>
                {draftSending ? "Sending…" : "Send Draft BL"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Warehouse Delivery Email Modal ── */}
      {whEmail && (
        <div style={{ position:"fixed", inset:0, background:"rgba(0,0,0,0.7)", zIndex:2000, display:"flex", alignItems:"center", justifyContent:"center", padding:16 }}>
          <div style={{ background:"var(--bg-panel)", border:"1px solid #c2410c", borderRadius:12, padding:28, width:520, maxWidth:"95vw" }}>
            <h3 style={{ margin:"0 0 4px", color:"#fb923c" }}>🏭 Email Warehouse — Delivery Appointment</h3>
            <p style={{ margin:"0 0 16px", fontSize:12, color:"var(--text-secondary)" }}>
              {whEmail.warehouseName ? <>Warehouse: <strong style={{color:"var(--text-primary)"}}>{whEmail.warehouseName}</strong></>
                : <span style={{color:"var(--warning)"}}>⚠ No warehouse matched — set the order's Port of Loading, or fill TO manually.</span>}
            </p>
            <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:10, marginBottom:12 }}>
              <label style={{ fontSize:12, color:"var(--text-secondary)" }}>TO
                <input value={whEmail.to} onChange={e=>setWhField({ to:e.target.value })}
                  style={{ display:"block", width:"100%", marginTop:4, padding:"8px 10px", background:"var(--bg-base)", border:"1px solid var(--border)", borderRadius:6, color:"var(--text-primary)", fontSize:13, boxSizing:"border-box" }} />
              </label>
              <label style={{ fontSize:12, color:"var(--text-secondary)" }}>CC
                <input value={whEmail.cc} onChange={e=>setWhField({ cc:e.target.value })}
                  style={{ display:"block", width:"100%", marginTop:4, padding:"8px 10px", background:"var(--bg-base)", border:"1px solid var(--border)", borderRadius:6, color:"var(--text-primary)", fontSize:13, boxSizing:"border-box" }} />
              </label>
              <label style={{ fontSize:12, color:"var(--text-secondary)" }}>TRUCKER / CARRIER
                <input value={whEmail.carrier} onChange={e=>setWhField({ carrier:e.target.value })} placeholder="e.g. BIBI CARRIERS"
                  style={{ display:"block", width:"100%", marginTop:4, padding:"8px 10px", background:"var(--bg-base)", border:"1px solid var(--border)", borderRadius:6, color:"var(--text-primary)", fontSize:13, boxSizing:"border-box" }} />
              </label>
              <label style={{ fontSize:12, color:"var(--text-secondary)" }}>DELIVERY DATE
                <input type="date" value={whEmail.date} onChange={e=>setWhField({ date:e.target.value })}
                  style={{ display:"block", width:"100%", marginTop:4, padding:"8px 10px", background:"var(--bg-base)", border:"1px solid var(--border)", borderRadius:6, color:"var(--text-primary)", fontSize:13, boxSizing:"border-box" }} />
              </label>
            </div>
            <label style={{ display:"block", marginBottom:12, fontSize:12, color:"var(--text-secondary)" }}>SUBJECT
              <input value={whEmail.subject} onChange={e=>setWhField({ subject:e.target.value })}
                style={{ display:"block", width:"100%", marginTop:4, padding:"8px 10px", background:"var(--bg-base)", border:"1px solid var(--border)", borderRadius:6, color:"var(--text-primary)", fontSize:13, boxSizing:"border-box" }} />
            </label>
            <label style={{ display:"block", marginBottom:18, fontSize:12, color:"var(--text-secondary)" }}>MESSAGE
              <textarea value={whEmail.body} onChange={e=>setWhField({ body:e.target.value, bodyEdited:true })} rows={7}
                style={{ display:"block", width:"100%", marginTop:4, padding:"8px 10px", background:"var(--bg-base)", border:"1px solid var(--border)", borderRadius:6, color:"var(--text-primary)", fontSize:13, resize:"vertical", boxSizing:"border-box", fontFamily:"inherit" }} />
            </label>
            {whEmail.receiptName ? (
              <label style={{ display:"flex", alignItems:"center", gap:8, margin:"-6px 0 16px", fontSize:12, color:"var(--text-secondary)", cursor:"pointer" }}>
                <input type="checkbox" checked={whEmail.attachReceipt} onChange={e=>setWhField({ attachReceipt:e.target.checked })} />
                📎 Attach buyer receipt: <strong style={{ color:"var(--text-primary)" }}>{whEmail.receiptName}</strong>
              </label>
            ) : (
              <p style={{ margin:"-6px 0 16px", fontSize:12, color:"var(--warning)" }}>⚠ No buyer receipt on this order — the email goes without one.</p>
            )}
            <div style={{ display:"flex", gap:10, justifyContent:"flex-end" }}>
              <button onClick={() => setWhEmail(null)} style={{ padding:"8px 18px", background:"none", border:"1px solid var(--border)", borderRadius:8, color:"var(--text-secondary)", cursor:"pointer" }}>Cancel</button>
              <button onClick={sendWarehouseEmail} disabled={whSending || !whEmail.to} style={{ padding:"8px 20px", background:"#c2410c", color:"#fff", border:"none", borderRadius:8, cursor:"pointer", fontWeight:600, opacity:(whSending||!whEmail.to)?0.6:1 }}>
                {whSending ? "Sending…" : "Send to Warehouse"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Title OCR Review Modal ── */}
      {titleOcrForm && (
        <div style={{ position:"fixed", inset:0, background:"rgba(0,0,0,0.7)", zIndex:2000, display:"flex", alignItems:"center", justifyContent:"center", padding:16 }}>
          <div style={{ background:"var(--bg-panel)", border:"1px solid #7c3aed", borderRadius:12, padding:28, width:600, maxWidth:"95vw", maxHeight:"90vh", overflowY:"auto" }}>
            <h3 style={{ margin:"0 0 4px", color:"#a78bfa" }}>📜 Title Read — Review Before Saving</h3>
            <p style={{ margin:"0 0 16px", fontSize:12, color:"var(--text-secondary)" }}>
              Extracted from the photo(s) you just uploaded. Check everything below before saving — this fills the AES Exporter (USPPI).
            </p>

            {titleOcrResult?.vinMismatch && (
              <div style={{ padding:"8px 12px", background:"rgba(239,68,68,0.1)", border:"1px solid rgba(239,68,68,0.4)", borderRadius:8, fontSize:12, color:"#f87171", marginBottom:14 }}>
                ⚠ VIN on the title (<strong>{titleOcrResult.vin || "—"}</strong>) doesn't match this order's VIN (<strong>{titleOcrResult.orderVin}</strong>) — make sure this is the right title before saving.
              </div>
            )}

            <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:10, marginBottom:16 }}>
              <label style={{ fontSize:12, color:"var(--text-secondary)" }}>Title Number
                <input value={titleOcrForm.titleNumber} onChange={e=>setTitleOcrForm(f=>({...f, titleNumber:e.target.value}))}
                  style={{ display:"block", width:"100%", marginTop:4, padding:"8px 10px", background:"var(--bg-base)", border:"1px solid var(--border)", borderRadius:6, color:"var(--text-primary)", fontSize:13, boxSizing:"border-box" }} />
              </label>
              <label style={{ fontSize:12, color:"var(--text-secondary)" }}>Title State
                <input value={titleOcrForm.titleState} onChange={e=>setTitleOcrForm(f=>({...f, titleState:e.target.value.toUpperCase().slice(0,2)}))}
                  style={{ display:"block", width:"100%", marginTop:4, padding:"8px 10px", background:"var(--bg-base)", border:"1px solid var(--border)", borderRadius:6, color:"var(--text-primary)", fontSize:13, boxSizing:"border-box" }} />
              </label>
            </div>

            {/* Read-only reference: what was actually on the title */}
            <div style={{ background:"var(--bg-base)", border:"1px solid var(--border)", borderRadius:8, padding:"10px 12px", marginBottom:16, fontSize:12 }}>
              <div style={{ fontWeight:700, color:"var(--text-secondary)", marginBottom:6 }}>Title chain (reference only)</div>
              <div style={{ marginBottom: (titleOcrResult?.buyers||[]).length ? 4 : 0 }}>
                <span style={{ color:"var(--text-muted)" }}>Seller (registered owner):</span>{" "}
                <strong>{titleOcrResult?.registeredOwner?.name || "—"}</strong>
                {titleOcrResult?.registeredOwner?.address && <span style={{ color:"var(--text-muted)" }}> — {titleOcrResult.registeredOwner.address}, {titleOcrResult.registeredOwner.city} {titleOcrResult.registeredOwner.state} {titleOcrResult.registeredOwner.zip}</span>}
              </div>
              {(titleOcrResult?.buyers || []).map((b, i) => (
                <div key={i}>
                  <span style={{ color:"var(--text-muted)" }}>Buyer #{i+1}{b.country && b.country !== "UNITED STATES" ? ` (${b.country})` : ""}:</span>{" "}
                  <strong>{b.name || "—"}</strong>
                  {b.address && <span style={{ color:"var(--text-muted)" }}> — {b.address}, {b.city} {b.state} {b.zip}</span>}
                </div>
              ))}
              {!titleOcrResult?.buyers?.length && <div style={{ color:"var(--text-muted)" }}>No reassignment found — title still in the seller's name.</div>}
            </div>

            <div style={{
              padding:"8px 12px", borderRadius:8, fontSize:12, marginBottom:10,
              background: titleOcrResult?.usppiSuggestion?.nameMismatch ? "rgba(239,68,68,0.1)" : "rgba(124,58,237,0.08)",
              border: `1px solid ${titleOcrResult?.usppiSuggestion?.nameMismatch ? "rgba(239,68,68,0.4)" : "rgba(124,58,237,0.3)"}`,
              color: titleOcrResult?.usppiSuggestion?.nameMismatch ? "#f87171" : "#a78bfa",
            }}>
              {titleOcrResult?.usppiSuggestion?.nameMismatch ? "⚠" : "💡"} {titleOcrResult?.usppiSuggestion?.reason}
            </div>

            <div style={{ fontWeight:700, fontSize:13, marginBottom:8 }}>AES Exporter (USPPI) — edit if needed</div>
            <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:10, marginBottom:20 }}>
              <label style={{ fontSize:12, color:"var(--text-secondary)", gridColumn:"1 / -1" }}>Name
                <input value={titleOcrForm.exporterName} onChange={e=>setTitleOcrForm(f=>({...f, exporterName:e.target.value}))}
                  style={{ display:"block", width:"100%", marginTop:4, padding:"8px 10px", background:"var(--bg-base)", border:"1px solid var(--border)", borderRadius:6, color:"var(--text-primary)", fontSize:13, boxSizing:"border-box" }} />
              </label>
              <label style={{ fontSize:12, color:"var(--text-secondary)", gridColumn:"1 / -1" }}>Address
                <input value={titleOcrForm.exporterAddress} onChange={e=>setTitleOcrForm(f=>({...f, exporterAddress:e.target.value}))}
                  style={{ display:"block", width:"100%", marginTop:4, padding:"8px 10px", background:"var(--bg-base)", border:"1px solid var(--border)", borderRadius:6, color:"var(--text-primary)", fontSize:13, boxSizing:"border-box" }} />
              </label>
              <label style={{ fontSize:12, color:"var(--text-secondary)" }}>City
                <input value={titleOcrForm.exporterCity} onChange={e=>setTitleOcrForm(f=>({...f, exporterCity:e.target.value}))}
                  style={{ display:"block", width:"100%", marginTop:4, padding:"8px 10px", background:"var(--bg-base)", border:"1px solid var(--border)", borderRadius:6, color:"var(--text-primary)", fontSize:13, boxSizing:"border-box" }} />
              </label>
              <label style={{ fontSize:12, color:"var(--text-secondary)" }}>State
                <input value={titleOcrForm.exporterState} onChange={e=>setTitleOcrForm(f=>({...f, exporterState:e.target.value}))}
                  style={{ display:"block", width:"100%", marginTop:4, padding:"8px 10px", background:"var(--bg-base)", border:"1px solid var(--border)", borderRadius:6, color:"var(--text-primary)", fontSize:13, boxSizing:"border-box" }} />
              </label>
              <label style={{ fontSize:12, color:"var(--text-secondary)" }}>Zip
                <input value={titleOcrForm.exporterZip} onChange={e=>setTitleOcrForm(f=>({...f, exporterZip:e.target.value}))}
                  style={{ display:"block", width:"100%", marginTop:4, padding:"8px 10px", background:"var(--bg-base)", border:"1px solid var(--border)", borderRadius:6, color:"var(--text-primary)", fontSize:13, boxSizing:"border-box" }} />
              </label>
              <label style={{ fontSize:12, color:"var(--text-secondary)" }}>Country
                <input value={titleOcrForm.exporterCountry} onChange={e=>setTitleOcrForm(f=>({...f, exporterCountry:e.target.value}))}
                  style={{ display:"block", width:"100%", marginTop:4, padding:"8px 10px", background:"var(--bg-base)", border:"1px solid var(--border)", borderRadius:6, color:"var(--text-primary)", fontSize:13, boxSizing:"border-box" }} />
              </label>
            </div>

            <div style={{ display:"flex", gap:10, justifyContent:"flex-end" }}>
              <button onClick={() => { setTitleOcrResult(null); setTitleOcrForm(null); }}
                style={{ padding:"8px 18px", background:"none", border:"1px solid var(--border)", borderRadius:8, color:"var(--text-secondary)", cursor:"pointer" }}>
                Skip
              </button>
              <button onClick={saveTitleOcr}
                style={{ padding:"8px 20px", background:"#7c3aed", color:"#fff", border:"none", borderRadius:8, cursor:"pointer", fontWeight:600 }}>
                💾 Save Title Info
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Text Office Modal ── */}
      {textOfficeModal && (
        <div style={{ position:"fixed", inset:0, background:"rgba(0,0,0,0.7)", zIndex:2000, display:"flex", alignItems:"center", justifyContent:"center", padding:16 }}>
          <div style={{ background:"var(--bg-panel)", border:"1px solid #7c3aed", borderRadius:12, padding:28, width:440, maxWidth:"95vw" }}>
            <h3 style={{ margin:"0 0 6px", color:"var(--text-primary)" }}>📱 Text Office</h3>
            <p style={{ margin:"0 0 16px", fontSize:12, color:"var(--text-secondary)" }}>
              Sending to: <strong style={{color:"var(--text-primary)"}}>9172003998</strong> &amp; <strong style={{color:"var(--text-primary)"}}>9176811442</strong> (T-Mobile)
            </p>
            <label style={{ display:"block", marginBottom:18, fontSize:12, color:"var(--text-secondary)" }}>
              Message
              <textarea value={textOfficeMsg} onChange={e => setTextOfficeMsg(e.target.value)} rows={3}
                style={{ display:"block", width:"100%", marginTop:4, padding:"8px 10px", background:"var(--bg-base)", border:"1px solid var(--border)", borderRadius:6, color:"var(--text-primary)", fontSize:14, resize:"vertical", boxSizing:"border-box" }} />
            </label>
            <div style={{ display:"flex", gap:10, justifyContent:"flex-end" }}>
              <button onClick={() => setTextOfficeModal(false)} style={{ padding:"8px 18px", background:"none", border:"1px solid var(--border)", borderRadius:8, color:"var(--text-secondary)", cursor:"pointer" }}>Cancel</button>
              <button onClick={sendOfficeText} disabled={textOfficeSending} style={{ padding:"8px 20px", background:"#7c3aed", color:"#fff", border:"none", borderRadius:8, cursor:"pointer", fontWeight:600 }}>
                {textOfficeSending ? "Sending…" : "Send Text"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Sallaum Non-Runner / Forklift notify — independent popup ── */}
      {tartanNoTitle && (
        <div style={{ position:"fixed", inset:0, background:"rgba(0,0,0,0.7)", zIndex:2002, display:"flex", alignItems:"center", justifyContent:"center", padding:16 }}>
          <div style={{ background:"var(--bg-panel)", border:"1px solid #60a5fa", borderRadius:12, padding:28, width:500, maxWidth:"95vw" }}>
            <h3 style={{ margin:"0 0 4px", color:"#60a5fa" }}>⚓ Tartan Terminals — No Title Email</h3>
            <p style={{ margin:"0 0 16px", fontSize:12, color:"var(--text-secondary)" }}>
              BCC: <strong style={{color:"var(--text-primary)"}}>info@tartanterminals.com, sbrzezenski@balterm.com, sholloway@tartanterminals.com, aps.clerks@apsstevedoring.com</strong>
            </p>
            <label style={{ display:"block", marginBottom:12, fontSize:12, color:"var(--text-secondary)" }}>
              Subject
              <input value={tartanSubject} onChange={e => setTartanSubject(e.target.value)}
                style={{ display:"block", width:"100%", marginTop:4, padding:"8px 10px", background:"var(--bg-base)", border:"1px solid var(--border)", borderRadius:6, color:"var(--text-primary)", fontSize:13, boxSizing:"border-box" }} />
            </label>
            <label style={{ display:"block", marginBottom:18, fontSize:12, color:"var(--text-secondary)" }}>
              Message
              <textarea value={tartanBody} onChange={e => setTartanBody(e.target.value)} rows={8}
                style={{ display:"block", width:"100%", marginTop:4, padding:"8px 10px", background:"var(--bg-base)", border:"1px solid var(--border)", borderRadius:6, color:"var(--text-primary)", fontSize:13, resize:"vertical", boxSizing:"border-box" }} />
            </label>
            <div style={{ display:"flex", gap:10, justifyContent:"flex-end" }}>
              <button onClick={() => setTartanNoTitle(false)} style={{ padding:"8px 18px", background:"none", border:"1px solid var(--border)", borderRadius:8, color:"var(--text-secondary)", cursor:"pointer" }}>Skip</button>
              <button onClick={sendTartanNoTitle} disabled={tartanSending} style={{ padding:"8px 20px", background:"#2563eb", color:"#fff", border:"none", borderRadius:8, cursor:"pointer", fontWeight:600 }}>
                {tartanSending ? "Sending…" : "Send to Tartan"}
              </button>
            </div>
          </div>
        </div>
      )}

      {aclNoTitle && (
        <div style={{ position:"fixed", inset:0, background:"rgba(0,0,0,0.7)", zIndex:2002, display:"flex", alignItems:"center", justifyContent:"center", padding:16 }}>
          <div style={{ background:"var(--bg-panel)", border:"1px solid #60a5fa", borderRadius:12, padding:28, width:500, maxWidth:"95vw" }}>
            <h3 style={{ margin:"0 0 4px", color:"#60a5fa" }}>⚓ ACL / Grimaldi — No Title Email</h3>
            <p style={{ margin:"0 0 16px", fontSize:12, color:"var(--text-secondary)" }}>
              To: <strong style={{color:"var(--text-primary)"}}>GRIMALDIDOCSNA@aclcargo.com, GrimaldiBookingsNA@aclcargo.com</strong>
            </p>
            <label style={{ display:"block", marginBottom:12, fontSize:12, color:"var(--text-secondary)" }}>
              Subject
              <input value={aclSubject} onChange={e => setAclSubject(e.target.value)}
                style={{ display:"block", width:"100%", marginTop:4, padding:"8px 10px", background:"var(--bg-base)", border:"1px solid var(--border)", borderRadius:6, color:"var(--text-primary)", fontSize:13, boxSizing:"border-box" }} />
            </label>
            <label style={{ display:"block", marginBottom:12, fontSize:12, color:"var(--text-secondary)" }}>
              Message
              <textarea value={aclBody} onChange={e => setAclBody(e.target.value)} rows={7}
                style={{ display:"block", width:"100%", marginTop:4, padding:"8px 10px", background:"var(--bg-base)", border:"1px solid var(--border)", borderRadius:6, color:"var(--text-primary)", fontSize:13, resize:"vertical", boxSizing:"border-box" }} />
            </label>
            <label style={{ display:"block", marginBottom:12, fontSize:12, color:"var(--text-secondary)" }}>
              Date title expected to be sent (goes on the ACL form)
              <input type="date" value={aclExpected} onChange={e => setAclExpected(e.target.value)}
                style={{ display:"block", width:"100%", marginTop:4, padding:"8px 10px", background:"var(--bg-base)", border:"1px solid var(--border)", borderRadius:6, color:"var(--text-primary)", fontSize:13, boxSizing:"border-box" }} />
            </label>
            <p style={{ margin:"0 0 18px", fontSize:12, color:"var(--text-secondary)" }}>
              📎 Attaches ACL's no-title form for this port, filled in —{" "}
              <a href={authUrl(`/api/orders/${id}/acl-no-title-pdf?expected=${aclExpected}`)} target="_blank" rel="noreferrer">preview form</a>
            </p>
            <div style={{ display:"flex", gap:10, justifyContent:"flex-end" }}>
              <button onClick={() => setAclNoTitle(false)} style={{ padding:"8px 18px", background:"none", border:"1px solid var(--border)", borderRadius:8, color:"var(--text-secondary)", cursor:"pointer" }}>Skip</button>
              <button onClick={sendAclNoTitle} disabled={aclSending || !aclExpected} style={{ padding:"8px 20px", background:"#2563eb", color:"#fff", border:"none", borderRadius:8, cursor:"pointer", fontWeight:600 }}>
                {aclSending ? "Sending…" : "Send to ACL"}
              </button>
            </div>
          </div>
        </div>
      )}

      {sallaumNotify && (
        <div style={{ position:"fixed", inset:0, background:"rgba(0,0,0,0.7)", zIndex:2001, display:"flex", alignItems:"center", justifyContent:"center", padding:16 }}>
          <div style={{ background:"var(--bg-panel)", border:"1px solid #f97316", borderRadius:12, padding:28, width:480, maxWidth:"95vw" }}>
            <h3 style={{ margin:"0 0 4px", color:"#f97316" }}>🚢 Notify Sallaum</h3>
            <p style={{ margin:"0 0 16px", fontSize:12, color:"var(--text-secondary)" }}>
              To: <strong style={{color:"var(--text-primary)"}}>Frontdesk@sallaumlines.us</strong>
              &nbsp;· CC: <strong style={{color:"var(--text-primary)"}}>Office@sallaumlines.us</strong>
            </p>
            <label style={{ display:"block", marginBottom:12, fontSize:12, color:"var(--text-secondary)" }}>
              Subject
              <input value={sallaumNotifySubject} onChange={e => setSallaumNotifySubject(e.target.value)}
                style={{ display:"block", width:"100%", marginTop:4, padding:"8px 10px", background:"var(--bg-base)", border:"1px solid var(--border)", borderRadius:6, color:"var(--text-primary)", fontSize:13, boxSizing:"border-box" }} />
            </label>
            <label style={{ display:"block", marginBottom:18, fontSize:12, color:"var(--text-secondary)" }}>
              Message
              <textarea value={sallaumNotifyBody} onChange={e => setSallaumNotifyBody(e.target.value)} rows={8}
                style={{ display:"block", width:"100%", marginTop:4, padding:"8px 10px", background:"var(--bg-base)", border:"1px solid var(--border)", borderRadius:6, color:"var(--text-primary)", fontSize:13, resize:"vertical", boxSizing:"border-box" }} />
            </label>
            <div style={{ display:"flex", gap:10, justifyContent:"flex-end" }}>
              <button onClick={() => setSallaumNotify(false)} style={{ padding:"8px 18px", background:"none", border:"1px solid var(--border)", borderRadius:8, color:"var(--text-secondary)", cursor:"pointer" }}>Skip</button>
              <button onClick={sendSallaumNotify} disabled={sallaumSending} style={{ padding:"8px 20px", background:"#f97316", color:"#fff", border:"none", borderRadius:8, cursor:"pointer", fontWeight:600 }}>
                {sallaumSending ? "Sending…" : "Send to Sallaum"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Mark Bill Paid Modal ── */}
      {payConfirm && (
        <div style={{ position:"fixed", inset:0, background:"rgba(0,0,0,0.7)", zIndex:2000, display:"flex", alignItems:"center", justifyContent:"center", padding:16 }}>
          <div style={{ background:"var(--bg-panel)", border:"1px solid var(--border)", borderRadius:12, padding:28, width:340, maxWidth:"95vw" }}>
            <h3 style={{ margin:"0 0 16px", color:"var(--text-primary)" }}>{payConfirm.addTo != null ? "Add Payment" : "Mark Bill Paid"}</h3>
            <label style={{ display:"block", marginBottom:18, fontSize:12, color:"var(--text-secondary)" }}>
              Amount Paid
              <div style={{ display:"flex", alignItems:"center", gap:6, marginTop:4 }}>
                <span style={{ color:"var(--text-primary)" }}>$</span>
                <input
                  type="number" min="0" step="0.01"
                  value={payConfirmAmt}
                  onChange={e => setPayConfirmAmt(e.target.value)}
                  style={{ flex:1, padding:"8px 10px", background:"var(--bg-base)", border:"1px solid var(--border)", borderRadius:6, color:"var(--text-primary)", fontSize:13 }}
                  autoFocus
                />
              </div>
              {(() => {
                const entered = parseFloat(payConfirmAmt);
                const addTo = payConfirm.addTo || 0;
                const newTotal = addTo + (isNaN(entered) ? 0 : entered);
                const remaining = (payConfirm.amount || 0) - newTotal;
                if (entered > 0 && remaining > 0.005) return (
                  <div style={{ marginTop:6, fontSize:11, color:"#f97316" }}>
                    {payConfirm.addTo != null ? `Total paid: $${newTotal.toFixed(2)} — ` : "Partial — "}${remaining.toFixed(2)} remaining
                  </div>
                );
                if (entered > 0 && remaining <= 0.005 && payConfirm.addTo != null) return (
                  <div style={{ marginTop:6, fontSize:11, color:"#34d399" }}>Fully paid!</div>
                );
                return null;
              })()}
            </label>
            <div style={{ display:"flex", gap:10, justifyContent:"flex-end" }}>
              <button onClick={() => setPayConfirm(null)} style={{ padding:"8px 18px", background:"none", border:"1px solid var(--border)", borderRadius:8, color:"var(--text-secondary)", cursor:"pointer" }}>Cancel</button>
              <button onClick={submitMarkPaid} style={{ padding:"8px 20px", background:"#059669", color:"#fff", border:"none", borderRadius:8, cursor:"pointer", fontWeight:600 }}>✓ Confirm Paid</button>
            </div>
          </div>
        </div>
      )}

      {/* ── Storage Bill Confirm Modal ── */}
      {storageConfirm && (() => {
        const { parsed } = storageConfirm;
        const submitStorageBill = async (markPaid) => {
          const { file: srcFile } = storageConfirm;
          const body = new FormData();
          body.append("category", "Storage");
          body.append("description", `Storage Fee – ${order.refNumber}${parsed.lotNumber ? ` (Lot ${parsed.lotNumber})` : ""}`);
          body.append("vendor", parsed.vendor || "Copart");
          const copartFunds = parseFloat(storageCopartFunds) || 0;
          const netAmount = copartFunds > 0 ? Math.max(0, (parsed.amount || 0) - copartFunds) : (parsed.amount || 0);
          body.append("amount", netAmount);
          if (copartFunds > 0) {
            body.append("copartFundsApplied", copartFunds);
            body.append("receiptTotal", parsed.amount || 0);
          }
          body.append("date", parsed.date ? new Date(parsed.date).toISOString().slice(0,10) : new Date().toISOString().slice(0,10));
          body.append("orderId", parsed.orderId || order._id);
          body.append("orderRef", parsed.orderRef || order.refNumber);
          body.append("vin", order.vin || "");
          body.append("status", markPaid ? "paid" : "unpaid");
          if (markPaid) body.append("paidDate", new Date().toISOString().slice(0,10));
          const notes = [parsed.yard ? `Sale Yard: ${parsed.yard}` : "", srcFile?.name ? `File: ${srcFile.name}` : ""].filter(Boolean).join(" | ");
          if (notes) body.append("notes", notes);
          if (srcFile?.id)          body.append("billDriveId",  srcFile.id);
          if (srcFile?.webViewLink) body.append("billDriveUrl", srcFile.webViewLink);
          const res = await fetch(`${API}/api/expenses`, { method: "POST", body });
          if (!res.ok) throw new Error("Failed to create expense");

          // Save cost (what we paid out of pocket) and sell price (what to charge)
          // directly to order charges so both auto-appear in Internal Costs / on invoice
          const costAmt = netAmount;
          const sellAmt = parseFloat(storageSellPrice) || 0;
          if (costAmt > 0 || sellAmt > 0) {
            const vendor = (parsed.vendor || "Copart").toLowerCase();
            const chargeKey = /copart|iaa|iaai/.test(vendor) ? "storageAuctionFee" : "storageWarehouseFee";
            const updatedCharges = { ...charges };
            if (costAmt > 0) updatedCharges[chargeKey + "Cost"] = String(costAmt);
            if (sellAmt > 0) updatedCharges[chargeKey] = String(sellAmt);
            const chRes = await fetch(`${API}/api/orders/${order._id}`, {
              method: "PUT", headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ charges: updatedCharges }),
            });
            if (chRes.ok) {
              const updated = await chRes.json();
              setOrder(updated);
              setCharges(prev => ({ ...prev, ...(costAmt > 0 ? { [chargeKey + "Cost"]: String(costAmt) } : {}), ...(sellAmt > 0 ? { [chargeKey]: String(sellAmt) } : {}) }));
            }
            // Also add to existing invoice if a sell price was given and one already exists
            if (sellAmt > 0 && orderInvoices.length > 0) {
              const desc = `Storage Fee${parsed.lotNumber ? ` – Lot ${parsed.lotNumber}` : ""}`;
              const existingItems = (orderInvoices[0]?.items || []).map(i => ({ description: i.description, amount: Number(i.amount || 0) }));
              const invRes = await fetch(`${API}/api/invoices/${orderInvoices[0]._id}`, {
                method: "PUT", headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ items: [...existingItems, { description: desc, amount: sellAmt }] }),
              });
              if (invRes.ok) fetchOrderInvoices();
            }
          }

          setStorageConfirm(null);
          setStorageSellPrice("");
          setStorageCopartFunds("");
          setMessage(`✅ Storage bill created${markPaid ? " and marked paid" : ""}${costAmt > 0 ? " · cost saved" : ""}${sellAmt > 0 ? " · sell price added to charges" : ""}.`);
          fetchBills(order.refNumber);
        };
        return (
          <div style={{ position:"fixed", inset:0, background:"rgba(0,0,0,0.7)", zIndex:2000, display:"flex", alignItems:"center", justifyContent:"center", padding:16 }}>
            <div style={{ background:"var(--bg-panel)", border:"1px solid var(--border)", borderRadius:12, padding:28, width:420, maxWidth:"95vw" }}>
              <h3 style={{ margin:"0 0 16px", color:"var(--text-primary)" }}>🏬 Storage Receipt Parsed</h3>
              <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:"8px 16px", marginBottom:20, fontSize:13 }}>
                {[
                  ["Vendor", parsed.vendor],
                  ["Amount Paid (→ Cost)", parsed.amount ? `$${parsed.amount.toFixed(2)}` : "—"],
                  ["Lot #", parsed.lotNumber || "—"],
                  ["Order #", parsed.orderRef || order.refNumber],
                  ["Date", parsed.date || "—"],
                  ["Vehicle", parsed.ymm || "—"],
                  ["Yard", parsed.yard || "—"],
                ].map(([k,v]) => (
                  <div key={k}>
                    <div style={{ fontSize:11, color:"var(--text-secondary)" }}>{k}</div>
                    <div style={{ color:"var(--text-primary)", fontWeight:600 }}>{v}</div>
                  </div>
                ))}
              </div>
              <label style={{ display:"block", marginBottom:18, fontSize:12, color:"var(--text-secondary)" }}>
                Sell Price (adds to customer invoice — leave blank to skip)
                <div style={{ display:"flex", alignItems:"center", gap:6, marginTop:4 }}>
                  <span style={{ color:"var(--text-primary)" }}>$</span>
                  <input
                    type="number" min="0" step="0.01"
                    value={storageSellPrice}
                    onChange={e => setStorageSellPrice(e.target.value)}
                    placeholder="0.00"
                    style={{ flex:1, padding:"8px 10px", background:"var(--bg-base)", border:"1px solid var(--border)", borderRadius:6, color:"var(--text-primary)", fontSize:13 }}
                  />
                </div>
              </label>
              <label style={{ display:"block", marginBottom:18, fontSize:12, color:"var(--text-secondary)" }}>
                Copart Available Funds Applied (leave blank if none)
                <div style={{ display:"flex", alignItems:"center", gap:6, marginTop:4 }}>
                  <span style={{ color:"var(--text-primary)" }}>$</span>
                  <input
                    type="number" min="0" step="0.01"
                    value={storageCopartFunds}
                    onChange={e => setStorageCopartFunds(e.target.value)}
                    placeholder="0.00"
                    style={{ flex:1, padding:"8px 10px", background:"var(--bg-base)", border:"1px solid #a78bfa", borderRadius:6, color:"#a78bfa", fontSize:13 }}
                  />
                </div>
                {parseFloat(storageCopartFunds) > 0 && parsed.amount > 0 && (
                  <span style={{ fontSize:11, color:"#a78bfa", marginTop:3, display:"block" }}>
                    Out of pocket: <strong>${Math.max(0, parsed.amount - parseFloat(storageCopartFunds)).toFixed(2)}</strong>
                  </span>
                )}
              </label>
              <p style={{ margin:"0 0 18px", fontSize:13, color:"var(--text-secondary)" }}>Mark this bill as <strong style={{color:"#34d399"}}>PAID</strong>? (You usually pay with credit card)</p>
              <div style={{ display:"flex", gap:10, justifyContent:"flex-end" }}>
                <button onClick={() => setStorageConfirm(null)} style={{ padding:"8px 18px", background:"none", border:"1px solid var(--border)", borderRadius:8, color:"var(--text-secondary)", cursor:"pointer" }}>Cancel</button>
                <button onClick={() => submitStorageBill(false).catch(err => { setMessage("❌ Error: " + err.message); })} style={{ padding:"8px 18px", background:"none", border:"1px solid var(--border)", borderRadius:8, color:"var(--text-primary)", cursor:"pointer" }}>Save Unpaid</button>
                <button onClick={() => submitStorageBill(true).catch(err => { setMessage("❌ Error: " + err.message); })} style={{ padding:"8px 20px", background:"#059669", color:"#fff", border:"none", borderRadius:8, cursor:"pointer", fontWeight:600 }}>✓ Mark Paid</button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* ── Invoice Send Modal ── */}
      {invoiceSendModal && (() => {
        const hasDraft = (order.files || []).some(f => (f.label || "").toLowerCase() === "draft");
        return (
          <div style={{ position:"fixed", inset:0, background:"rgba(0,0,0,0.7)", zIndex:2000, display:"flex", alignItems:"center", justifyContent:"center" }}>
            <div style={{ background:"var(--bg-panel)", border:"1px solid var(--border)", borderRadius:12, padding:28, width:480, maxWidth:"95vw" }}>
              <h3 style={{ margin:"0 0 18px", color:"var(--text-primary)" }}>✉️ Send Invoice #{invoiceSendModal.invoiceNumber}</h3>

              {/* Attachments preview */}
              <div style={{ marginBottom:12, padding:"10px 14px", background:"var(--bg-base)", borderRadius:8, border:"1px solid var(--border)" }}>
                <div style={{ fontSize:11, color:"var(--text-secondary)", textTransform:"uppercase", letterSpacing:"0.05em", marginBottom:8 }}>Attachments</div>
                <div style={{ display:"flex", flexDirection:"column", gap:5 }}>
                  <div style={{ display:"flex", alignItems:"center", gap:8, fontSize:13, color:"var(--text-primary)" }}>
                    <span style={{ color:"#34d399" }}>📄</span> Invoice-{invoiceSendModal.invoiceNumber}.pdf
                  </div>
                  <div style={{ display:"flex", alignItems:"center", gap:8, fontSize:13, color: hasDraft ? "var(--text-primary)" : "#f87171" }}>
                    <span>{hasDraft ? "📝" : "⚠️"}</span>
                    {hasDraft ? "Draft.pdf" : "Draft — not uploaded on this order"}
                  </div>
                  {/* Cotonou: CTN goes automatically */}
                  {/COTONOU|BENIN/i.test(order.pod || "") && (() => {
                    const ctns = (order.files || []).filter(f => (f.label || "").toUpperCase() === "CTN" && f.driveFileId && !invExtraDriveIds.includes(f.driveFileId));
                    return ctns.length
                      ? ctns.map(f => (
                          <div key={f.driveFileId} style={{ display:"flex", alignItems:"center", gap:8, fontSize:13, color:"var(--text-primary)" }}>
                            <span>🇧🇯</span> {f.originalName || f.filename || "CTN.pdf"} <span style={{ fontSize:11, color:"var(--text-muted)" }}>(CTN, Cotonou)</span>
                          </div>))
                      : <div style={{ display:"flex", alignItems:"center", gap:8, fontSize:13, color:"#f87171" }}>
                          <span>⚠️</span> CTN — not uploaded (Cotonou needs one)
                        </div>;
                  })()}
                  {/* Extra Drive files */}
                  {invExtraDriveIds.map(id => {
                    const f = (order.files||[]).find(x => x.driveFileId === id);
                    return (
                      <div key={id} style={{ display:"flex", alignItems:"center", gap:8, fontSize:13, color:"var(--text-primary)" }}>
                        <span>📎</span> {f?.originalName || f?.filename || id}
                        <button onClick={() => setInvExtraDriveIds(ids => ids.filter(x => x !== id))}
                          style={{ marginLeft:"auto", background:"none", border:"none", color:"#f87171", cursor:"pointer", fontSize:12 }}>✕</button>
                      </div>
                    );
                  })}
                  {/* Extra local files */}
                  {invExtraFiles.map((f,i) => (
                    <div key={i} style={{ display:"flex", alignItems:"center", gap:8, fontSize:13, color:"var(--text-primary)" }}>
                      <span>📎</span> {f.name}
                      <button onClick={() => setInvExtraFiles(fs => fs.filter((_,j) => j !== i))}
                        style={{ marginLeft:"auto", background:"none", border:"none", color:"#f87171", cursor:"pointer", fontSize:12 }}>✕</button>
                    </div>
                  ))}
                </div>
              </div>

              {/* Add attachment buttons — outside the border box */}
              <div style={{ display:"flex", gap:8, marginBottom:12, flexWrap:"wrap" }}>
                {(order.files||[]).filter(f => f.driveFileId && !invExtraDriveIds.includes(f.driveFileId) && (f.label||"").toLowerCase() !== "draft").length > 0 && (
                  <select onChange={e => { if (e.target.value) { setInvExtraDriveIds(ids => [...ids, e.target.value]); e.target.value = ""; } }}
                    style={{ flex:1, minWidth:0, fontSize:11, padding:"4px 6px", background:"var(--bg-elevated)", border:"1px solid var(--border)", borderRadius:5, color:"var(--text-primary)" }}>
                    <option value="">+ Add from order files…</option>
                    {(order.files||[]).filter(f => f.driveFileId && !invExtraDriveIds.includes(f.driveFileId) && (f.label||"").toLowerCase() !== "draft").map(f => (
                      <option key={f.driveFileId} value={f.driveFileId}>{f.label ? `[${f.label}] ` : ""}{f.originalName || f.filename}</option>
                    ))}
                  </select>
                )}
                <label style={{ fontSize:11, padding:"4px 10px", background:"var(--bg-elevated)", border:"1px solid var(--border)", borderRadius:5, color:"var(--text-secondary)", cursor:"pointer", whiteSpace:"nowrap", display:"inline-flex", alignItems:"center" }}>
                  + From computer
                  <input type="file" multiple style={{ display:"none" }} onChange={e => setInvExtraFiles(fs => [...fs, ...Array.from(e.target.files)])} />
                </label>
              </div>

              <label style={{ display:"block", marginBottom:12, fontSize:12, color:"var(--text-secondary)" }}>
                Customer Email
                <input value={invSendTo} onChange={e => setInvSendTo(e.target.value)} placeholder="customer@example.com"
                  style={{ display:"block", width:"100%", marginTop:4, padding:"8px 10px", background:"var(--bg-base)", border:"1px solid var(--border)", borderRadius:6, color:"var(--text-primary)", fontSize:13, boxSizing:"border-box" }} />
              </label>
              <label style={{ display:"block", marginBottom:12, fontSize:12, color:"var(--text-secondary)" }}>
                Subject
                <input value={invSubject} onChange={e => setInvSubject(e.target.value)}
                  style={{ display:"block", width:"100%", marginTop:4, padding:"8px 10px", background:"var(--bg-base)", border:"1px solid var(--border)", borderRadius:6, color:"var(--text-primary)", fontSize:13, boxSizing:"border-box" }} />
              </label>
              <label style={{ display:"block", marginBottom:18, fontSize:12, color:"var(--text-secondary)" }}>
                Message
                <textarea value={invBody} onChange={e => setInvBody(e.target.value)} rows={5}
                  style={{ display:"block", width:"100%", marginTop:4, padding:"8px 10px", background:"var(--bg-base)", border:"1px solid var(--border)", borderRadius:6, color:"var(--text-primary)", fontSize:13, resize:"vertical", boxSizing:"border-box" }} />
              </label>
              <div style={{ display:"flex", gap:10, justifyContent:"flex-end" }}>
                <button onClick={() => {
                  setInvoiceSendModal(null);
                  const params = new URLSearchParams(location.search);
                  const loadId = params.get("loadId");
                  if (params.get("returnTo") === "billing" && loadId) {
                    navigate(`/containers?billing=${loadId}`);
                  }
                  // Not sending now — back to the list; this car stays "not sent"
                  if (params.get("returnTo") === "to-invoice") navigate("/to-invoice");
                }} style={{ padding:"8px 18px", background:"none", border:"1px solid var(--border)", borderRadius:8, color:"var(--text-secondary)", cursor:"pointer" }}>Skip</button>
                <button onClick={sendInvoiceEmail} disabled={invSending} style={{ padding:"8px 20px", background:"#059669", color:"#fff", border:"none", borderRadius:8, cursor:"pointer", fontWeight:600 }}>
                  {invSending ? "Sending…" : "Send Invoice"}
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* ── Doc Preview Popup ── */}
      {docPreview && (() => {
        const previewIndex = driveFiles.findIndex(f => f.id === docPreview.id);
        const hasPrev = previewIndex > 0;
        const hasNext = previewIndex < driveFiles.length - 1;
        const goTo = (idx) => {
          const f = driveFiles[idx];
          if (f) { setDocPreview({ id: f.id, name: f.name, url: f.webViewLink, label: f.label }); setPreviewZoom(1); setPreviewPan({ x: 0, y: 0 }); }
        };
        const onWheelZoom = (e) => {
          e.preventDefault();
          const delta = e.deltaY < 0 ? 0.2 : -0.2;
          setPreviewZoom(z => Math.min(5, Math.max(1, z + delta)));
        };
        const onDragStart = (e) => {
          if (previewZoom <= 1) return;
          previewDragRef.current = { startX: e.clientX, startY: e.clientY, panX: previewPan.x, panY: previewPan.y };
        };
        const onDragMove = (e) => {
          if (!previewDragRef.current) return;
          const { startX, startY, panX, panY } = previewDragRef.current;
          setPreviewPan({ x: panX + (e.clientX - startX), y: panY + (e.clientY - startY) });
        };
        const onDragEnd = () => { previewDragRef.current = null; };
        return (
        <div className="modal-backdrop" onClick={() => setDocPreview(null)}
          style={{ zIndex: 10000 }}>
          {/* Prev arrow */}
          {hasPrev && (
            <button onClick={e => { e.stopPropagation(); goTo(previewIndex - 1); }}
              style={{ position:"fixed", left:12, top:"50%", transform:"translateY(-50%)", zIndex:1001,
                background:"rgba(0,0,0,0.6)", border:"none", borderRadius:"50%", width:44, height:44,
                color:"#fff", fontSize:22, cursor:"pointer", display:"flex", alignItems:"center", justifyContent:"center" }}>
              ‹
            </button>
          )}
          {/* Next arrow */}
          {hasNext && (
            <button onClick={e => { e.stopPropagation(); goTo(previewIndex + 1); }}
              style={{ position:"fixed", right:12, top:"50%", transform:"translateY(-50%)", zIndex:1001,
                background:"rgba(0,0,0,0.6)", border:"none", borderRadius:"50%", width:44, height:44,
                color:"#fff", fontSize:22, cursor:"pointer", display:"flex", alignItems:"center", justifyContent:"center" }}>
              ›
            </button>
          )}
          <div onClick={e => e.stopPropagation()}
            style={{
              background: "var(--bg-card)", borderRadius: 12, overflow: "hidden",
              width: "80vw", height: "88vh", display: "flex", flexDirection: "column",
              boxShadow: "0 24px 80px rgba(0,0,0,0.6)",
            }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between",
              padding: "10px 16px", borderBottom: "1px solid var(--border)", flexShrink: 0 }}>
              <span style={{ fontSize: 13, fontWeight: 600, color: "var(--text-primary)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {previewIndex >= 0 && <span style={{ color:"var(--text-muted)", marginRight:8, fontSize:11 }}>{previewIndex + 1} / {driveFiles.length}</span>}
                {docPreview.name}
              </span>
              <div style={{ display: "flex", gap: 10, alignItems: "center", flexShrink: 0 }}>
                {/* Zoom controls */}
                <div style={{ display:"flex", alignItems:"center", gap:4 }}>
                  <button onClick={() => setPreviewZoom(z => Math.max(0.5, +(z - 0.25).toFixed(2)))}
                    style={{ padding:"3px 9px", fontSize:16, background:"rgba(255,255,255,0.08)", border:"1px solid var(--border)",
                      borderRadius:6, color:"var(--text-primary)", cursor:"pointer", lineHeight:1 }}>−</button>
                  <span style={{ fontSize:11, color:"var(--text-muted)", minWidth:36, textAlign:"center" }}>
                    {Math.round(previewZoom * 100)}%</span>
                  <button onClick={() => setPreviewZoom(z => Math.min(5, +(z + 0.25).toFixed(2)))}
                    style={{ padding:"3px 9px", fontSize:16, background:"rgba(255,255,255,0.08)", border:"1px solid var(--border)",
                      borderRadius:6, color:"var(--text-primary)", cursor:"pointer", lineHeight:1 }}>+</button>
                  {previewZoom !== 1 && (
                    <button onClick={() => { setPreviewZoom(1); setPreviewPan({ x:0, y:0 }); }}
                      style={{ padding:"3px 8px", fontSize:10, background:"rgba(255,255,255,0.08)", border:"1px solid var(--border)",
                        borderRadius:6, color:"var(--text-muted)", cursor:"pointer" }}>↺</button>
                  )}
                </div>
                {/* PIN badge — shown when previewing Buyer Receipt and order has a PIN */}
                {docPreview.label === "Buyer Receipt" && order.pin && (
                  <button
                    onClick={() => navigator.clipboard?.writeText(order.pin).then(() => setMessage("PIN copied!"))}
                    title="Click to copy PIN"
                    style={{
                      display: "flex", alignItems: "center", gap: 6,
                      padding: "5px 12px", borderRadius: 8,
                      background: "rgba(251,191,36,0.15)", border: "1px solid rgba(251,191,36,0.4)",
                      color: "#fbbf24", cursor: "pointer", fontSize: 13, fontWeight: 700,
                      fontFamily: "monospace", letterSpacing: "0.06em",
                    }}>
                    🔑 PIN: {order.pin}
                  </button>
                )}
                <a href={docPreview.url} target="_blank" rel="noreferrer"
                  style={{ fontSize: 12, color: "var(--accent)", textDecoration: "none" }}>
                  ↗ Open in new tab
                </a>
                <button onClick={() => { setDocPreview(null); setPreviewZoom(1); setPreviewPan({ x: 0, y: 0 }); }}
                  style={{ background: "none", border: "none", color: "var(--text-muted)", cursor: "pointer", fontSize: 18, lineHeight: 1 }}>
                  ✕
                </button>
              </div>
            </div>
            {(() => {
              const m = docPreview.url.match(/\/d\/([a-zA-Z0-9_-]+)/);
              // Proxy through backend — avoids Google auth wall and enables copy/paste
              const src = m ? authUrl(`/api/drive-proxy/${m[1]}`) : docPreview.url;
              const isHeic  = /\.heic$/i.test(docPreview.name || "");
              const isImage = /\.(jpe?g|png|gif|webp|bmp)$/i.test(docPreview.name || "");
              // HEIC: use Drive iframe with embed URL (browsers can't render HEIC natively)
              if (isHeic) {
                const fileId = m ? m[1] : null;
                const embedSrc = fileId ? `https://drive.google.com/file/d/${fileId}/preview` : docPreview.url;
                return (
                  <iframe src={embedSrc} style={{ flex:1, border:"none", width:"100%" }}
                    title={docPreview.name} allow="autoplay" />
                );
              }
              return isImage ? (
                <div
                  onWheel={onWheelZoom}
                  onMouseDown={onDragStart}
                  onMouseMove={onDragMove}
                  onMouseUp={onDragEnd}
                  onMouseLeave={onDragEnd}
                  style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center",
                    background: "var(--bg-base)", overflow: "hidden", position: "relative",
                    cursor: previewZoom > 1 ? (previewDragRef.current ? "grabbing" : "grab") : "default" }}>
                  <img src={src} alt={docPreview.name} draggable={false}
                    style={{
                      maxWidth: "100%", maxHeight: "100%", objectFit: "contain",
                      transform: `translate(${previewPan.x}px, ${previewPan.y}px) scale(${previewZoom})`,
                      transition: previewDragRef.current ? "none" : "transform 0.1s ease-out",
                      userSelect: "none",
                    }} />
                  {previewZoom > 1 && (
                    <button
                      onClick={(e) => { e.stopPropagation(); setPreviewZoom(1); setPreviewPan({ x: 0, y: 0 }); }}
                      style={{ position: "absolute", bottom: 14, right: 14, fontSize: 11, padding: "5px 10px",
                        borderRadius: 6, background: "rgba(0,0,0,0.6)", border: "1px solid rgba(255,255,255,0.2)",
                        color: "#fff", cursor: "pointer" }}>
                      Reset zoom
                    </button>
                  )}
                  <span style={{ position: "absolute", bottom: 14, left: 14, fontSize: 11, padding: "5px 10px",
                    borderRadius: 6, background: "rgba(0,0,0,0.5)", color: "#aaa", pointerEvents: "none" }}>
                    {Math.round(previewZoom * 100)}% — scroll to zoom, drag to pan
                  </span>
                </div>
              ) : (
                <div style={{ flex:1, overflow:"auto", display:"flex", alignItems:"flex-start", justifyContent:"center", background:"var(--bg-base)" }}>
                  <iframe
                    src={src}
                    style={{ border:"none", width:`${100 / previewZoom}%`, height:`${100 / previewZoom}vh`,
                      transform:`scale(${previewZoom})`, transformOrigin:"top center", flexShrink:0 }}
                    title={docPreview.name}
                    allow="autoplay"
                  />
                </div>
              );
            })()}
          </div>
        </div>
        );
      })()}
    </div>
  );
}

// ── DR Edit modal helpers — defined at MODULE LEVEL so React never remounts them ──
// (Defining components inside a render function gives them a new type each render,
//  causing React to unmount+remount and losing input focus.)

function DrSection({ title }) {
  return (
    <div style={{ fontSize:11, fontWeight:700, textTransform:"uppercase", letterSpacing:1,
      color:"var(--accent)", borderBottom:"1px solid var(--border)", paddingBottom:4,
      marginTop:16, marginBottom:8 }}>{title}</div>
  );
}

function DrField({ label, children }) {
  return (
    <div style={{ display:"grid", gridTemplateColumns:"145px 1fr", gap:8,
      alignItems:"center", fontSize:13, marginBottom:2 }}>
      <label style={{ color:"var(--text-muted)", fontSize:12 }}>{label}</label>
      {children}
    </div>
  );
}

function DrEditModal({ form, onFormChange, onApply, onClose, vessels = [], portEntries = [] }) {
  const set = (k, v) => onFormChange(prev => ({ ...prev, [k]: v }));

  const DATE_KEYS = ["sailDate", "arrivalDate", "cutoffDate"];

  // Convert YYYY-MM-DD → "2/28/2026" only when saving; during editing keep raw ISO string
  const isoToReadable = (s) => {
    if (!s) return "";
    const d = new Date(s + "T12:00:00"); // +T12 avoids timezone off-by-one
    return isNaN(d) ? s : d.toLocaleDateString("en-US"); // "2/28/2026"
  };

  const IS = { padding:"6px 9px", borderRadius:6, border:"1px solid var(--border)",
    background:"var(--bg-input)", color:"var(--text-primary)", fontSize:13,
    width:"100%", boxSizing:"border-box" };

  // inp returns a native <input> — stable reconciliation, no focus loss
  const inp = (k, ph, type = "text") => (
    <input type={type} value={form[k] || ""} placeholder={ph}
      onChange={e => set(k, e.target.value)} style={IS} />
  );
  const sel = (k, opts) => (
    <select value={form[k] || opts[0]} onChange={e => set(k, e.target.value)} style={IS}>
      {opts.map(o => <option key={o}>{o}</option>)}
    </select>
  );
  // ac = autocomplete input with datalist + optional onChange side-effect
  const ac = (k, ph, options, onPick) => (
    <>
      <input value={form[k] || ""} placeholder={ph} list={`dl-${k}`}
        onChange={e => { set(k, e.target.value); if (onPick) onPick(e.target.value); }}
        style={IS} />
      <datalist id={`dl-${k}`}>
        {options.map(o => <option key={o} value={o} />)}
      </datalist>
    </>
  );

  // Find matching port entry from address book by shipping line + POL
  const findPort = (pol, line) => {
    if (!portEntries.length) return null;
    const polUp  = (pol  || "").toUpperCase();
    const lineUp = (line || "").toUpperCase();
    return portEntries.find(p => {
      const name = (p.companyName || "").toUpperCase();
      const city = (p.city || "").toUpperCase();
      const matchesPol  = name.includes(polUp) || city.includes(polUp) || polUp === "";
      const matchesLine = name.includes(lineUp) || lineUp === "";
      return matchesPol && matchesLine;
    }) || null;
  };

  // When POL changes, auto-fill terminal delivery fields from address book
  const applyTerminal = (pol, line) => {
    const t = findPort(pol, line);
    if (t) onFormChange(prev => ({
      ...prev,
      deliveryName:    t.companyName || prev.deliveryName,
      deliveryAddress: t.address     || prev.deliveryAddress,
      deliveryCity:    t.city        || prev.deliveryCity,
      deliveryState:   t.state       || prev.deliveryState,
      deliveryZip:     t.postalCode  || prev.deliveryZip,
    }));
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={e => e.stopPropagation()}
        style={{ width:"620px", maxWidth:"95vw", maxHeight:"85vh", overflowY:"auto" }}>
        <h2 style={{ marginTop:0 }}>✏️ Edit DR Fields</h2>

        <div style={{ display:"flex", flexDirection:"column", gap:6 }}>
          <DrSection title="Dates & Schedule" />
          <DrField label="Port Cutoff">{inp("cutoffDate", "", "date")}</DrField>
          <DrField label="Est. Sail Date">{inp("sailDate", "", "date")}</DrField>
          <DrField label="Est. Arrival Date">{inp("arrivalDate", "", "date")}</DrField>
          <DrField label="Vessel / Carrier">{ac("vessel", "e.g. GLOVIS SUNLIGHT", vessels)}</DrField>
          <DrField label="Voyage">{inp("voyage", "e.g. V.001")}</DrField>

          <DrSection title="Booking & AES" />
          <DrField label="Booking Number">{inp("bookingNumber", "e.g. SLSE-262651")}</DrField>
          <DrField label="AES ITN">{inp("aesItn", "e.g. X20260202869694")}</DrField>
          <DrField label="Declared Value">{inp("value", "e.g. 4650.00", "number")}</DrField>
          <DrField label="Weight (KGS)">{inp("weightKgs", "e.g. 1802", "number")}</DrField>

          <DrSection title="Ports" />
          <DrField label="Port of Loading">{ac("pol", "e.g. JACKSONVILLE", POL_OPTIONS, v => applyTerminal(v, form.shippingLine))}</DrField>
          <DrField label="Port of Discharge">{ac("pod", "e.g. LAGOS", POD_OPTIONS)}</DrField>
          <DrField label="Loading Pier / Terminal">{inp("loadingTerminal", "e.g. SALLAUM TERMINAL")}</DrField>

          <DrSection title="Vehicle" />
          <DrField label="Year / Make / Model">{inp("vehicleYearMakeModel", "e.g. 2016 Mercedes GLC300")}</DrField>
          <DrField label="VIN">{inp("vin", "17-digit VIN")}</DrField>
          <DrField label="Condition">{sel("condition", ["Runner","Nonrunner","Forklift"])}</DrField>
          <DrField label="Title Status">{sel("titleStatus", ["Title","Pending","No Title"])}</DrField>
          <DrField label="Title Number">{inp("titleNumber", "e.g. 62541874")}</DrField>
          <DrField label="Title State">{inp("titleState", "2-letter, e.g. MD")}</DrField>

          <DrSection title="Exporter / USPPI" />
          <DrField label="Name">{inp("exporterName", "Exporter name")}</DrField>
          <DrField label="Address">{inp("exporterAddress", "Street address")}</DrField>
          <DrField label="City">{inp("exporterCity", "City")}</DrField>
          <DrField label="State">{inp("exporterState", "State")}</DrField>
          <DrField label="Zip">{inp("exporterZip", "Zip")}</DrField>
          <DrField label="Country">{inp("exporterCountry", "Country")}</DrField>

          <DrSection title="Consignee" />
          <DrField label="Name">{inp("consigneeName", "Consignee name")}</DrField>
          <DrField label="Address">{inp("consigneeAddress", "Street address")}</DrField>
          <DrField label="City">{inp("consigneeCity", "City")}</DrField>
          <DrField label="Country">{inp("consigneeCountry", "Country")}</DrField>

          <DrSection title="Empty Pick Up" />
          <DrField label="Name">{ac("pickupName", "Auction / location name", ["COPART","IAAI","MANHEIM","ADESA","OPENLANE"].map(n => n))}</DrField>
          <DrField label="Address">{inp("pickupAddress", "Street address")}</DrField>
          <DrField label="City">{inp("pickupCity", "City")}</DrField>
          <DrField label="State">{inp("pickupState", "State")}</DrField>

          <DrSection title="Return / Delivery" />
          <DrField label="Name">{ac("deliveryName", "Port / terminal name", portEntries.map(p => p.companyName).filter(Boolean), v => {
            const t = portEntries.find(p => p.companyName === v);
            if (t) onFormChange(prev => ({ ...prev, deliveryName: t.companyName, deliveryAddress: t.address||"", deliveryCity: t.city||"", deliveryState: t.state||"", deliveryZip: t.postalCode||"" }));
          })}</DrField>
          <DrField label="Address">{inp("deliveryAddress", "Street address")}</DrField>
          <DrField label="City">{inp("deliveryCity", "City")}</DrField>
          <DrField label="State">{inp("deliveryState", "State")}</DrField>
          <DrField label="Zip">{inp("deliveryZip", "Zip")}</DrField>
        </div>

        <div style={{ display:"flex", gap:10, marginTop:20 }}>
          <button type="button"
            onClick={() => {
              const final = { ...form };
              DATE_KEYS.forEach(k => { if (form[k]) final[k] = isoToReadable(form[k]); });
              onApply(final);
            }}
            style={{ padding:"10px 20px", borderRadius:9, border:"none",
              background:"#059669", color:"white", cursor:"pointer", fontWeight:600 }}>
            ✓ Apply Changes
          </button>
          <button type="button" onClick={onClose}
            style={{ padding:"10px 14px", borderRadius:9, border:"1px solid var(--border)",
              background:"var(--bg-panel)", color:"var(--text-secondary)", cursor:"pointer" }}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}

function CostRow({ label, value, onChange }) {
  return (
    <div
      style={{
        display: "grid",
        gridTemplateColumns: "1fr 120px",
        gap: "10px",
        alignItems: "center",
        fontSize: "13px",
      }}
    >
      <label>{label}</label>

      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        style={{
          padding: "7px 8px",
          fontSize: "13px",
          textAlign: "right",
        }}
      />
    </div>
  );
}