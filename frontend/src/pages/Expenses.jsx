import React, { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { authUrl } from "../lib/auth";
import TruckersToPay from "../components/TruckersToPay";
import DuplicateBills from "../components/DuplicateBills";
import { VendorAcct } from "../components/VendorAcct";

const API = import.meta.env.VITE_API_URL || "http://localhost:4000";


const CATEGORIES = [
  "Towing / Transport",
  "Ocean Freight",
  "Storage",
  "Port / Terminal Fees",
  "Loaders & Warehouses",
  "Software",
  "Mailing Fees",
  "Legal Fees",
  "Office & Admin",
  "General Overhead",
  "Ghana Office",
  "No Title Fee",
];

const TAX_CATEGORIES = [
  "Cost of Goods Sold (COGS)",
  "Operating Expense",
  "Capital Expense",
  "Non-Deductible",
  "Owner Draw",
  "Payroll",
];

const BANK_ACCOUNTS = [
  "Metropolitan Bank 8042 (Business)",
  "Personal",
];

const PAYMENT_METHODS = ["Bank ACH", "Wire", "Zelle", "Venmo", "PayPal", "Check", "Cash", "Credit Card", "Ghana Office", "Other"];

const KNOWN_VENDORS = [
  "ACL", "Sallaum Lines", "Savannah Auto Export", "Hey Logistics",
  "Misaels Trucking", "Road Runner Transport", "Burgos Transport",
  "Rayko Transport", "Iron Battalion", "Golden Carrier", "Lions Transport",
  "S&JY Services", "E-Z Cargo", "Copart", "IAAI", "Manheim", "ADESA",
  "US Customs", "Port Newark", "Port of NY/NJ", "Grimaldi",
  "Wallenius Wilhelmsen", "EUKOR", "Höegh Autoliners",
  "Cedars Express", "iShip", "Metro PCS", "Verizon", "FedEx",
  "Neva 28", "MTV Trucking", "LJ Logistics", "FTS", "AMF", "LL Trans",
  "ARC Trucking", "VS Transit", "Victory Towing", "SDM", "Vikstatus",
  "4RG", "B Strong", "Ponce", "Central Dispatch", "ChatGPT", "Claude",
];

const CAT_COLORS = {
  "Towing / Transport":   "#60a5fa",
  "Ocean Freight":        "#34d399",
  "Storage":              "#c084fc",
  "Port / Terminal Fees": "#a78bfa",
  "Loaders & Warehouses": "#fb923c",
  "Software":             "#38bdf8",
  "Mailing Fees":         "#f87171",
  "Legal Fees":           "#f472b6",
  "Office & Admin":       "#fbbf24",
  "General Overhead":     "var(--text-secondary)",
  "Ghana Office":         "#22c55e",
  "No Title Fee":         "#e11d48",
};

function fmt$(n) {
  if (n == null) return "$0.00";
  return "$" + Number(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function fmtDate(d) {
  if (!d) return "—";
  return new Date(d).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

function todayISO() {
  return new Date().toISOString().slice(0, 10);
}

const EMPTY_FORM = {
  category: "",
  description: "",
  vendor: "",
  amount: "",
  date: todayISO(),
  orderRef: "",
  vin: "",
  invoiceNumber: "",
  status: "unpaid",
  paidDate: "",
  notes: "",
  bankAccount: "Metropolitan Bank 8042 (Business)",
  taxCategory: "",
  copartFundsApplied: "",
  receiptTotal: "",
};

// ── DropZone ──────────────────────────────────────────────────────────────────
function DropZone({ label, file, setFile, existingUrl, existingName, onRemoveExisting, accept = "image/*,.pdf", hint }) {
  const [drag, setDrag] = useState(false);
  const ref = useRef(null);
  const hasNew  = !!file;
  const hasOld  = !hasNew && !!existingUrl;

  return (
    <div>
      {label && <div style={{ fontSize:12, color:"var(--text-secondary)", marginBottom:5 }}>{label}</div>}
      <div
        onClick={() => ref.current?.click()}
        onDragOver={e => { e.preventDefault(); setDrag(true); }}
        onDragLeave={() => setDrag(false)}
        onDrop={e => { e.preventDefault(); setDrag(false); const f = e.dataTransfer.files[0]; if (f) setFile(f); }}
        style={{
          border: `2px dashed ${drag ? "#60a5fa" : (hasNew||hasOld) ? "#34d399" : "var(--border)"}`,
          borderRadius: 8, padding: "12px 14px", textAlign: "center",
          cursor: "pointer", transition: "all 0.15s", minHeight: 72,
          display: "flex", alignItems: "center", justifyContent: "center",
          flexDirection: "column", gap: 4,
          background: drag ? "rgba(96,165,250,0.07)" : (hasNew||hasOld) ? "rgba(52,211,153,0.05)" : "var(--bg-elevated)",
        }}
      >
        <input ref={ref} type="file" accept={accept} style={{ display:"none" }}
          onChange={e => setFile(e.target.files[0] || null)} />
        {hasNew ? (
          <>
            <span style={{ fontSize:13, color:"#34d399" }}>📎 {file.name}</span>
            <span style={{ fontSize:11, color:"var(--text-muted)" }}>{(file.size/1024).toFixed(0)} KB</span>
            <button type="button" onClick={e => { e.stopPropagation(); setFile(null); }}
              style={{ fontSize:11, color:"#f87171", background:"none", border:"none", cursor:"pointer", padding:0, marginTop:2 }}>
              Remove
            </button>
          </>
        ) : hasOld ? (
          <>
            <a href={existingUrl} target="_blank" rel="noreferrer" onClick={e => e.stopPropagation()}
              style={{ fontSize:13, color:"#60a5fa", textDecoration:"none" }}>
              📎 {existingName || "View file"}
            </a>
            <div style={{ display:"flex", gap:12, marginTop:4 }}>
              <button type="button" onClick={e => { e.stopPropagation(); ref.current?.click(); }}
                style={{ fontSize:11, color:"var(--text-secondary)", background:"none", border:"none", cursor:"pointer", padding:0 }}>
                Replace
              </button>
              {onRemoveExisting && (
                <button type="button" onClick={e => { e.stopPropagation(); onRemoveExisting(); }}
                  style={{ fontSize:11, color:"#f87171", background:"none", border:"none", cursor:"pointer", padding:0 }}>
                  Remove
                </button>
              )}
            </div>
          </>
        ) : (
          <>
            <span style={{ fontSize:22 }}>📂</span>
            <span style={{ fontSize:12, color:"var(--text-secondary)" }}>{hint || "Drop file or click to browse"}</span>
            <span style={{ fontSize:11, color:"#4b5563" }}>PDF · JPG · PNG up to 20 MB</span>
          </>
        )}
      </div>
    </div>
  );
}

// ── Modal ─────────────────────────────────────────────────────────────────────
function AttachmentsCard({ expId, attachments, onUpdate }) {
  const [uploading, setUploading] = React.useState(false);
  const [deleting,  setDeleting]  = React.useState(null);

  const upload = async (file) => {
    if (!file) return;
    setUploading(true);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const res = await fetch(`${API}/api/expenses/${expId}/attachments`, { method: "POST", body: fd });
      const att  = await res.json();
      if (!res.ok) throw new Error(att.error);
      onUpdate([...attachments, att]);
    } catch (e) { alert("Upload failed: " + e.message); }
    finally { setUploading(false); }
  };

  const remove = async (idx) => {
    setDeleting(idx);
    try {
      await fetch(`${API}/api/expenses/${expId}/attachments/${idx}`, { method: "DELETE" });
      onUpdate(attachments.filter((_, i) => i !== idx));
    } catch (e) { alert("Delete failed: " + e.message); }
    finally { setDeleting(null); }
  };

  const icon = (mime = "") => {
    if (mime.startsWith("image/")) return "🖼";
    if (mime === "application/pdf") return "📄";
    return "📎";
  };

  const [dragOver, setDragOver] = React.useState(false);

  const handleDrop = (e) => {
    e.preventDefault();
    setDragOver(false);
    const file = e.dataTransfer.files?.[0];
    if (file) upload(file);
  };

  return (
    <div style={{ marginTop: 20, paddingTop: 16, borderTop: "1px solid var(--border)" }}>
      <div style={{ fontSize: 12, color: "var(--text-secondary)", fontWeight: 600, marginBottom: 10 }}>Attachments</div>

      {/* Upload card — drag or click */}
      <label
        onDragOver={e => { e.preventDefault(); setDragOver(true); }}
        onDragLeave={() => setDragOver(false)}
        onDrop={handleDrop}
        style={{
          display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center",
          gap: 6, padding: "18px 14px",
          border: `2px dashed ${dragOver ? "#60a5fa" : "var(--border)"}`,
          borderRadius: 8, cursor: uploading ? "wait" : "pointer",
          background: dragOver ? "#60a5fa12" : "var(--bg-elevated)", marginBottom: 10,
          transition: "border-color 0.15s, background 0.15s",
        }}>
        <span style={{ fontSize: 24 }}>{uploading ? "⏳" : "📎"}</span>
        <span style={{ fontSize: 12, color: dragOver ? "#60a5fa" : "var(--text-secondary)", fontWeight: dragOver ? 600 : 400 }}>
          {uploading ? "Uploading…" : dragOver ? "Drop to upload" : "Drag & drop a file here, or click to browse"}
        </span>
        <input type="file" accept="*/*" style={{ display: "none" }} disabled={uploading}
          onChange={e => { upload(e.target.files[0]); e.target.value = ""; }} />
      </label>

      {/* File list */}
      {attachments.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          {attachments.map((att, i) => (
            <div key={i} style={{
              display: "flex", alignItems: "center", gap: 10, padding: "7px 12px",
              background: "var(--bg-base)", border: "1px solid var(--border)", borderRadius: 7,
            }}>
              <span style={{ fontSize: 16 }}>{icon(att.mime)}</span>
              <a href={authUrl(`/api/expenses/${expId}/attachments/${i}`)} target="_blank" rel="noreferrer"
                style={{ flex: 1, fontSize: 12, color: "#60a5fa", textDecoration: "none", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {att.name}
              </a>
              {att.uploadedAt && (
                <span style={{ fontSize: 10, color: "var(--text-muted)", whiteSpace: "nowrap" }}>
                  {new Date(att.uploadedAt).toLocaleDateString()}
                </span>
              )}
              <button onClick={() => remove(i)} disabled={deleting === i}
                style={{ background: "none", border: "none", color: "#f87171", cursor: "pointer", fontSize: 14, padding: "0 2px", flexShrink: 0 }}>
                {deleting === i ? "…" : "✕"}
              </button>
            </div>
          ))}
        </div>
      )}
      {attachments.length === 0 && (
        <div style={{ fontSize: 11, color: "var(--text-muted)", fontStyle: "italic" }}>No attachments yet.</div>
      )}
    </div>
  );
}

// Payment-proof import: add an email for a vendor with none on file. Saves it to
// the vendor record, then the vendor moves into the "Will email" list.
function ProofVendorEmailAdd({ vendor, onSaved }) {
  const [email, setEmail] = useState("");
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState("");
  const save = async () => {
    const v = email.trim();
    if (!/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(v)) { setErr("Enter a valid email"); return; }
    setSaving(true); setErr("");
    try {
      const r = await fetch(`${API}/api/vendors/save-emails`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ items: [{ vendor, email: v }] }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
      if (!d.saved) throw new Error("Vendor not found");
      onSaved(v);
    } catch (e) { setErr(e.message); }
    setSaving(false);
  };
  return (
    <div style={{ display:"flex", alignItems:"center", gap:6, marginTop:4, flexWrap:"wrap" }}>
      <span style={{ fontWeight:600, color:"var(--text-primary)", minWidth:110 }}>{vendor}</span>
      <input type="email" value={email} placeholder="Add email…" disabled={saving}
        onChange={e => { setEmail(e.target.value); setErr(""); }}
        onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); save(); } }}
        style={{ fontSize:12, padding:"3px 6px", border:"1px solid var(--border)", borderRadius:4, width:220 }} />
      <button onClick={save} disabled={saving || !email.trim()}
        style={{ fontSize:12, padding:"3px 10px", background:"#2563eb", color:"#fff", border:"none", borderRadius:4, fontWeight:600, cursor:"pointer", opacity:(saving || !email.trim()) ? 0.6 : 1 }}>
        {saving ? "Saving…" : "Save to vendor"}
      </button>
      {err && <span style={{ color:"#dc2626" }}>{err}</span>}
    </div>
  );
}

function Modal({ title, onClose, children }) {
  useEffect(() => {
    const handler = (e) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [onClose]);

  return (
    <div style={{
      position: "fixed", inset: 0, background: "rgba(0,0,0,0.6)",
      display: "flex", alignItems: "center", justifyContent: "center",
      zIndex: 1000, padding: 16,
    }} onClick={onClose}>
      <div style={{
        background: "var(--bg-panel)", borderRadius: 12, padding: 28,
        width: "100%", maxWidth: 640, maxHeight: "90vh", overflowY: "auto",
        boxShadow: "0 24px 60px rgba(0,0,0,0.5)",
      }} onClick={e => e.stopPropagation()}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 20 }}>
          <h2 style={{ margin: 0, fontSize: 18, color: "var(--text-primary)" }}>{title}</h2>
          <button onClick={onClose} style={{ background: "none", border: "none", color: "var(--text-secondary)", fontSize: 20, cursor: "pointer", padding: 4 }}>✕</button>
        </div>
        {children}
      </div>
    </div>
  );
}

// ── Expense Form ──────────────────────────────────────────────────────────────
function ExpenseForm({ form, setForm, onSubmit, saving,
  receiptFile, setReceiptFile, existingReceipt, onRemoveReceipt,
  billFile,    setBillFile,    existingBill,    onRemoveBill,
  vendors = [] }) {
  const TAX_BY_CATEGORY = {
    "Towing / Transport":   "Cost of Goods Sold (COGS)",
    "Ocean Freight":        "Cost of Goods Sold (COGS)",
    "Storage":              "Cost of Goods Sold (COGS)",
    "Port / Terminal Fees": "Cost of Goods Sold (COGS)",
    "Loaders & Warehouses": "Cost of Goods Sold (COGS)",
    "Software":             "Cost of Goods Sold (COGS)",
    "Mailing Fees":         "Cost of Goods Sold (COGS)",
    "Legal Fees":           "Operating Expense",
    "Office & Admin":       "Operating Expense",
    "General Overhead":     "Operating Expense",
    "Ghana Office":         "Cost of Goods Sold (COGS)",
    "No Title Fee":         "Cost of Goods Sold (COGS)",
  };

  const inp = (key) => ({
    value: form[key] ?? "",
    onChange: (e) => {
      const val = e.target.value;
      if (key === "category") {
        setForm(f => ({ ...f, category: val, ...(!f.taxCategory ? { taxCategory: TAX_BY_CATEGORY[val] || "" } : {}) }));
      } else {
        setForm(f => ({ ...f, [key]: val }));
      }
    },
  });

  const autoCategoryFromDesc = (desc) => {
    const d = desc.toLowerCase();
    if (/storage|auction storage|lot fee|yard fee/.test(d))    return "Storage";
    if (/tow|transport|pickup|haul|dispatch/.test(d))          return "Towing / Transport";
    if (/ocean|freight|shipping|sallaum|acl|vessel/.test(d))   return "Ocean Freight";
    if (/port|terminal|customs|inspection|dray/.test(d))       return "Port / Terminal Fees";
    if (/loader|warehouse|stuff|unstuff/.test(d))              return "Loaders & Warehouses";
    return "";
  };

  // These vendors are always Loaders & Warehouses / COGS — matched below with priority
  // over the soft per-field guesses so an existing category selection never sticks.
  const ALWAYS_LOADER_WAREHOUSE_RX = /e-?z\s*cargo|savannah|i-?ship|cedars/i;

  const handleDescriptionChange = (e) => {
    const desc = e.target.value;
    setForm(f => {
      const guessed = autoCategoryFromDesc(desc);
      return { ...f, description: desc, ...(guessed && !f.category ? { category: guessed } : {}) };
    });
  };

  const handleVendorChange = (e) => {
    const vendor = e.target.value;
    setForm(f => {
      if (ALWAYS_LOADER_WAREHOUSE_RX.test(vendor)) {
        return { ...f, vendor, category: "Loaders & Warehouses", taxCategory: "Cost of Goods Sold (COGS)" };
      }
      const guessed = autoCategoryFromVendor(vendor);
      return { ...f, vendor, ...(guessed && !f.category ? { category: guessed } : {}) };
    });
  };

  const inputStyle = {
    width: "100%", padding: "8px 10px", background: "var(--bg-elevated)",
    border: "1px solid var(--border)", borderRadius: 6, color: "var(--text-primary)",
    fontSize: 13, boxSizing: "border-box", marginTop: 4,
  };
  const labelStyle = { display: "block", fontSize: 12, color: "var(--text-secondary)", marginBottom: 2 };

  return (
    <form onSubmit={onSubmit}>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 14 }}>

        {/* Category */}
        <label style={{ ...labelStyle, gridColumn: "1 / -1" }}>
          Category *
          <select {...inp("category")} required style={inputStyle}>
            <option value="">Select category…</option>
            {CATEGORIES.map(c => <option key={c} value={c}>{c}</option>)}
          </select>
        </label>

        {/* Description */}
        <label style={{ ...labelStyle, gridColumn: "1 / -1" }}>
          Description *
          <input value={form.description ?? ""} onChange={handleDescriptionChange} required style={inputStyle} placeholder="e.g. Towing – VIN 1HGCV1F3XJA123456" />
        </label>

        {/* Vendor */}
        <label style={labelStyle}>
          Vendor / Paid To
          <input
            value={form.vendor ?? ""}
            onChange={handleVendorChange}
            list="vendor-list"
            style={inputStyle}
            placeholder="Type or select a vendor…"
            autoComplete="off"
          />
          <datalist id="vendor-list">
            {[...new Set([...KNOWN_VENDORS, ...vendors.map(v => v.name)])].sort().map(v => (
              <option key={v} value={v} />
            ))}
          </datalist>
        </label>

        {/* Amount */}
        <label style={labelStyle}>
          {form.copartFundsApplied > 0 ? "Receipt Total ($) *" : "Amount ($) *"}
          <input
            type="number" min="0" step="0.01" required
            value={(Number(form.copartFundsApplied) > 0 && form.receiptTotal !== "" && form.receiptTotal != null)
              ? form.receiptTotal
              : (form.amount ?? "")}
            onChange={e => {
              const receiptTotal = e.target.value;
              const funds = Number(form.copartFundsApplied || 0);
              const amount = funds > 0 ? String(Math.max(0, Number(receiptTotal) - funds)) : receiptTotal;
              setForm(f => ({ ...f, receiptTotal, amount }));
            }}
            style={inputStyle} placeholder="0.00"
          />
        </label>

        {/* Copart Funds Applied — shown for Storage/Copart expenses */}
        {(/copart/i.test(form.vendor || "") || form.category === "Storage") && (
          <label style={labelStyle}>
            Copart Account Funds Applied ($)
            <input
              type="number" min="0" step="0.01"
              value={form.copartFundsApplied ?? ""}
              onChange={e => {
                const funds = Number(e.target.value || 0);
                // Lock in the receipt total (the gross) the first time funds are entered,
                // so later keystrokes subtract from the gross, not from the running net.
                const gross = form.receiptTotal !== "" && form.receiptTotal != null ? form.receiptTotal : (form.amount || "0");
                const net = Math.max(0, Number(gross) - funds);
                setForm(f => ({ ...f, receiptTotal: gross, copartFundsApplied: e.target.value, amount: String(net) }));
              }}
              style={{ ...inputStyle, color: "#a78bfa" }}
              placeholder="0.00 (leave blank if none)"
            />
            {Number(form.copartFundsApplied || 0) > 0 && (
              <span style={{ fontSize: 11, color: "#a78bfa", marginTop: 3, display: "block" }}>
                Out of pocket: <strong>${Math.max(0, Number((form.receiptTotal !== "" && form.receiptTotal != null) ? form.receiptTotal : (form.amount || 0)) - Number(form.copartFundsApplied)).toFixed(2)}</strong>
              </span>
            )}
          </label>
        )}

        {/* Date */}
        <label style={labelStyle}>
          Expense Date *
          <input type="date" {...inp("date")} required style={inputStyle} />
        </label>

        {/* Order Ref */}
        <label style={labelStyle}>
          Order # (optional)
          <input {...inp("orderRef")} style={inputStyle} placeholder="e.g. 30979" />
        </label>

        {/* VIN */}
        <label style={labelStyle}>
          VIN (optional)
          <input {...inp("vin")} style={{ ...inputStyle, fontFamily: "monospace", textTransform: "uppercase" }}
            placeholder="17-char VIN"
            onChange={e => setForm(f => ({ ...f, vin: e.target.value.toUpperCase() }))}
          />
        </label>

        {/* Invoice Number */}
        <label style={labelStyle}>
          Invoice # (optional)
          <input {...inp("invoiceNumber")} style={inputStyle} placeholder="e.g. INV-0042" />
        </label>

        {/* Bank Account */}
        <label style={labelStyle}>
          Bank Account
          <select {...inp("bankAccount")} style={inputStyle}>
            <option value="">— Select account —</option>
            {BANK_ACCOUNTS.map(b => <option key={b} value={b}>{b}</option>)}
          </select>
        </label>

        {/* Tax Category */}
        <label style={labelStyle}>
          Tax Category
          <select {...inp("taxCategory")} style={inputStyle}>
            <option value="">— Select tax category —</option>
            {TAX_CATEGORIES.map(t => <option key={t} value={t}>{t}</option>)}
          </select>
        </label>

        {/* Status */}
        <label style={labelStyle}>
          Payment Status
          <select {...inp("status")} style={inputStyle}>
            <option value="unpaid">Unpaid</option>
            <option value="paid">Paid</option>
          </select>
        </label>

        {/* Payment Type */}
        <label style={labelStyle}>
          Payment Type
          <select {...inp("paymentMethod")} style={inputStyle}>
            <option value="">— Select —</option>
            {PAYMENT_METHODS.map(m => <option key={m} value={m}>{m}</option>)}
          </select>
        </label>

        {/* Paid Date */}
        {form.status === "paid" && (
          <label style={labelStyle}>
            Date Paid
            <input type="date" {...inp("paidDate")} style={inputStyle} />
          </label>
        )}

        {/* Notes */}
        <label style={{ ...labelStyle, gridColumn: "1 / -1" }}>
          Notes
          <textarea {...inp("notes")} rows={2} style={{ ...inputStyle, resize: "vertical" }} placeholder="Optional notes…" />
        </label>

        {/* File attachments */}
        <div style={{ gridColumn: "1 / -1", display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
          <DropZone
            label="Bill / Invoice Document"
            hint="Drop the vendor's invoice or bill"
            file={billFile} setFile={setBillFile}
            existingUrl={existingBill ? `${API}/api/expenses/${existingBill._id}/bill` : null}
            existingName="View bill"
            onRemoveExisting={onRemoveBill}
          />
          <DropZone
            label="Payment Receipt / Proof"
            hint="Drop proof of payment"
            file={receiptFile} setFile={setReceiptFile}
            existingUrl={existingReceipt ? `${API}/api/expenses/${existingReceipt._id}/receipt` : null}
            existingName="View receipt"
            onRemoveExisting={onRemoveReceipt}
          />
        </div>
      </div>

      <div style={{ display: "flex", gap: 10, justifyContent: "flex-end", marginTop: 22 }}>
        <button type="submit" disabled={saving} style={{
          background: "#3b82f6", color: "#fff", border: "none", borderRadius: 7,
          padding: "9px 22px", fontSize: 13, fontWeight: 600, cursor: saving ? "not-allowed" : "pointer",
          opacity: saving ? 0.6 : 1,
        }}>
          {saving ? "Saving…" : "Save Expense"}
        </button>
      </div>
    </form>
  );
}

// ── Main Page ─────────────────────────────────────────────────────────────────
function autoCategoryFromVendor(vendor) {
  const v = (vendor || "").toLowerCase();
  if (/e-?z\s*cargo|savannah|i-?ship|cedars/.test(v))                          return "Loaders & Warehouses";
  if (/sallaum|acl\b|grimaldi|wallenius|eukor/.test(v))                        return "Ocean Freight";
  if (/neva\s*28|mtv trucking|hey logistics|lj logistics|\bfts\b|\bamf\b|ll trans|arc trucking|vs transit|victory towing|golden carrier|\bsdm\b|vikstatus|\b4rg\b|b strong|ponce|dispatch|tow|transport/.test(v)) return "Towing / Transport";
  if (/copart|\biaa\b|iaai|manheim|adesa/.test(v))                             return "Storage";
  if (/central dispatch|chatgpt|claude|openai|anthropic/.test(v))              return "Software";
  if (/fedex|ups\b|usps|dhl/.test(v))                                          return "Mailing Fees";
  return "";
}

export default function Expenses() {
  const navigate = useNavigate();
  const [expenses, setExpenses]     = useState([]);

  const [summary, setSummary]       = useState(null);
  const [vendors, setVendors]       = useState([]);
  const [loading, setLoading]       = useState(true);
  const [search, setSearch]         = useState("");
  const [filterCat, setFilterCat]   = useState("");
  const [filterStatus, setFilterStatus] = useState("");
  const [filterVendor, setFilterVendor] = useState("");
  const [showToPay, setShowToPay] = useState(false); // "Truckers to Pay" list
  const [showDupes, setShowDupes] = useState(false); // "Duplicate Bills" cleanup
  const [dateFrom, setDateFrom]     = useState("");
  const [dateTo, setDateTo]         = useState("");
  const [filterMonthYear, setFilterMonthYear] = useState(""); // "YYYY-MM" or ""
  const [showModal, setShowModal]   = useState(false);
  const [editing, setEditing]       = useState(null); // null = add, else expense obj
  const [form, setForm]             = useState(EMPTY_FORM);
  const [receiptFile, setReceiptFile] = useState(null);
  const [billFile, setBillFile]       = useState(null);
  const [saving, setSaving]         = useState(false);
  const [activeFilter, setActiveFilter] = useState(null); // "unpaid" | "paid"
  const [sortKey, setSortKey]       = useState("date");
  const [sortDir, setSortDir]       = useState(-1);
  const [confirmDelete, setConfirmDelete] = useState(null);
  const [dupWarning, setDupWarning]       = useState(null); // { existing } — duplicate detected
  const [payConfirm, setPayConfirm]         = useState(null); // { exp, addTo? }
  const [payConfirmAmt, setPayConfirmAmt]   = useState("");
  const [payConfirmDate, setPayConfirmDate] = useState(todayISO());
  const [payConfirmMethod, setPayConfirmMethod] = useState("Bank ACH");
  const [payConfirmCheckNo, setPayConfirmCheckNo] = useState("");
  const [payConfirmNotes, setPayConfirmNotes]   = useState("");
  const [payConfirmFile, setPayConfirmFile]     = useState(null); // File object for proof

  // ── Pay Bills mode ────────────────────────────────────────────────────────────
  const [payMode, setPayMode]           = useState(false);
  const [selected, setSelected]         = useState({}); // { [_id]: true }
  const [payDate, setPayDate]           = useState(todayISO());
  const [payMethod, setPayMethod]       = useState("Bank ACH");
  const [payCheckNo, setPayCheckNo]     = useState("");
  const [paying, setPaying]             = useState(false);
  // Proof files for Mark Paid — several allowed (e.g. two check images)
  const [bulkProofFiles, setBulkProofFiles] = useState([]);
  const bulkProofFile = bulkProofFiles[0] || null;
  const setBulkProofFile = (f) => setBulkProofFiles(f ? [f] : []);
  const addBulkProofFiles = (list) => setBulkProofFiles(cur => {
    const add = [...(list || [])].filter(f => !cur.some(c => c.name === f.name && c.size === f.size));
    return [...cur, ...add].slice(0, 10);
  });
  const [bulkProofDrag, setBulkProofDrag] = useState(false);

  const [selectedCache, setSelectedCache] = useState({}); // id -> expense object, persists across filter changes
  const toggleSelect = (id, expObj) => {
    setSelected(s => ({ ...s, [id]: !s[id] }));
    if (expObj) setSelectedCache(c => ({ ...c, [id]: expObj }));
  };
  const selectedIds  = Object.keys(selected).filter(id => selected[id]);
  const selectedTotal = expenses.filter(e => selected[e._id]).reduce((sum, e) => sum + (e.amount || 0), 0);
  const selectedByVendor = expenses.filter(e => selected[e._id]).reduce((acc, e) => {
    const v = e.vendor || "Unknown";
    acc[v] = (acc[v] || 0) + (e.amount || 0);
    return acc;
  }, {});

  const selectedExpenses = selectedIds.map(id => selectedCache[id] || expenses.find(e => e._id === id)).filter(Boolean);
  const allSelectedPaid   = selectedExpenses.length > 0 && selectedExpenses.every(e => e.status === "paid");
  const allSelectedUnpaid = selectedExpenses.length > 0 && selectedExpenses.every(e => e.status === "unpaid");
  const mixedSelection    = selectedExpenses.length > 0 && !allSelectedPaid && !allSelectedUnpaid;

  const bulkAction = async (action) => {
    if (!selectedIds.length) return;
    setBulkPayConfirm({ action, expenses: selectedExpenses });
    setBulkAmtOverrides({});
  };

  const executeBulkAction = async (action) => {
    setBulkPayConfirm(null);
    setPaying(true);
    try {
      const fd = new FormData();
      const bulkMethod = payMethod === "Check" && payCheckNo.trim()
        ? `Check #${payCheckNo.trim()}`
        : payMethod;
      fd.append("ids", JSON.stringify(selectedIds));
      fd.append("paidDate", payDate);
      fd.append("paymentMethod", bulkMethod);
      fd.append("action", action);
      if (Object.keys(bulkAmtOverrides).length) fd.append("amountOverrides", JSON.stringify(bulkAmtOverrides));
      if (action !== "unpay") for (const f of bulkProofFiles) fd.append("proof", f);

      const res = await fetch(`${API}/api/expenses/bulk-pay`, { method: "POST", body: fd });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      setExpenses(prev => prev.map(e => {
        if (!selectedIds.includes(e._id)) return e;
        if (action === "unpay") return { ...e, status: "unpaid", paidDate: null, paymentMethod: "", paidAmount: null, payments: [] };
        return { ...e, status: "paid", paidDate: payDate, paymentMethod: bulkMethod };
      }));
      setSelected({}); setSelectedCache({});
      setBulkProofFile(null);
      setPayCheckNo("");
      setFilterStatus("");
    } catch (err) {
      window.alert("Failed: " + err.message);
    } finally {
      setPaying(false);
    }
  };

  const assignToOrder = async () => {
    if (!assignRef.trim() || !assignModal) return;
    setAssignSaving(true);
    setAssignMsg("");
    try {
      const res = await fetch(`${API}/api/expenses/${assignModal._id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orderRef: assignRef.trim() }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed");
      setExpenses(prev => prev.map(e => e._id === assignModal._id ? { ...e, orderRef: data.orderRef || assignRef.trim(), orderId: data.orderId || e.orderId } : e));
      setAssignModal(null);
      setAssignRef("");
    } catch (err) {
      setAssignMsg("⚠ " + err.message);
    } finally {
      setAssignSaving(false);
    }
  };

  // ── Bill import state ────────────────────────────────────────────────────────
  const [importTab, setImportTab]         = useState("sallaum"); // "sallaum" | "dispatch"

  // Shared manual entry form (used by all 4 cards)
  const [showManualForm, setShowManualForm] = useState(null); // "sallaum"|"acl"|"dispatch"|"other"|null
  const [manualForm, setManualForm]         = useState({ vendor: "", amount: "", date: todayISO(), category: "Towing / Transport", orderRef: "", vin: "", invoiceNumber: "", description: "" });
  const [manualFile, setManualFile]         = useState(null);
  const [manualSaving, setManualSaving]     = useState(false);
  const [manualMsg, setManualMsg]           = useState("");
  const [extraLines, setExtraLines]         = useState([]); // [{ description, amount }]
  const [editExtraLines, setEditExtraLines] = useState([]); // extra lines added during edit

  // ── Bulk-pay confirm modal ───────────────────────────────────────────────────
  const [bulkPayConfirm, setBulkPayConfirm] = useState(null); // { action, expenses }
  const [bulkAmtOverrides, setBulkAmtOverrides] = useState({}); // { expId: "amount string" }

  // ── Assign orphaned expense to order ────────────────────────────────────────
  const [assignModal, setAssignModal]     = useState(null); // expense object
  const [assignRef,   setAssignRef]       = useState("");
  const [assignMsg,   setAssignMsg]       = useState("");
  const [assignSaving,setAssignSaving]    = useState(false);

  // ── Split Bill state ─────────────────────────────────────────────────────────
  const [showSplitForm, setShowSplitForm]   = useState(false);
  const [splitVendor, setSplitVendor]       = useState("");
  const [splitDate, setSplitDate]           = useState(todayISO());
  const [splitInvoice, setSplitInvoice]     = useState("");
  const [splitFile, setSplitFile]           = useState(null);
  const [splitLines, setSplitLines]         = useState([
    { orderRef: "", category: "Towing / Transport", description: "", amount: "" },
    { orderRef: "", category: "Towing / Transport", description: "", amount: "" },
  ]);
  const [splitSaving, setSplitSaving]       = useState(false);
  const [splitMsg, setSplitMsg]             = useState("");

  const CARD_DEFAULTS = {
    sallaum:  { vendor: "Sallaum Lines",   category: "Ocean Freight",        color: "#3b82f6" },
    acl:      { vendor: "Grimaldi / ACL",  category: "Ocean Freight",        color: "#8b5cf6" },
    dispatch: { vendor: "",                category: "Towing / Transport",   color: "#f59e0b" },
    other:    { vendor: "",                category: "Towing / Transport",   color: "#10b981" },
  };

  const lookupOrderByVin = async (vin) => {
    if (!vin || vin.length !== 17) return;
    try {
      const res  = await fetch(`${API}/api/orders?search=${encodeURIComponent(vin)}`);
      const data = await res.json();
      const match = Array.isArray(data) ? data.find(o => o.vin?.toUpperCase() === vin.toUpperCase()) : null;
      if (match) {
        setManualForm(f => ({ ...f, orderRef: match.refNumber, vin: vin.toUpperCase() }));
        setManualMsg(`✅ Linked to order #${match.refNumber} — ${match.year || ""} ${match.make || ""} ${match.model || ""}`.trim());
      }
    } catch {}
  };

  const openManualForm = (type) => {
    const defaults = CARD_DEFAULTS[type];
    setManualForm({ vendor: defaults.vendor, amount: "", date: todayISO(), category: defaults.category, orderRef: "", vin: "", invoiceNumber: "", description: "" });
    setManualFile(null);
    setManualMsg("");
    setExtraLines([]);
    setShowManualForm(type);
  };

  const submitManualBill = async () => {
    if (!manualForm.vendor || !manualForm.amount) return;
    setManualSaving(true);
    setManualMsg("");
    try {
      // Save main line
      const fd = new FormData();
      fd.append("category",      manualForm.category);
      fd.append("description",   manualForm.description || manualForm.vendor);
      fd.append("vendor",        manualForm.vendor);
      fd.append("amount",        manualForm.amount);
      fd.append("date",          manualForm.date);
      fd.append("orderRef",      manualForm.orderRef || "");
      fd.append("vin",           manualForm.vin || "");
      fd.append("invoiceNumber", manualForm.invoiceNumber || "");
      fd.append("status",        "unpaid");
      const validExtras = extraLines.filter(l => l.description.trim() && Number(l.amount) > 0);
      if (validExtras.length) fd.append("lineItems", JSON.stringify(validExtras));
      if (manualFile) fd.append("bill", manualFile);
      const res = await fetch(`${API}/api/expenses`, { method: "POST", body: fd });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);

      setManualMsg(`✅ Expense added${validExtras.length ? ` + ${validExtras.length} line${validExtras.length > 1 ? "s" : ""}` : ""}!`);
      setTimeout(() => { setShowManualForm(null); setManualMsg(""); setExtraLines([]); }, 1200);
      fetchAll();
    } catch (err) {
      setManualMsg("❌ " + err.message);
    } finally {
      setManualSaving(false);
    }
  };

  const submitSplitBill = async () => {
    const valid = splitLines.filter(l => l.orderRef.trim() || l.description.trim()).filter(l => Number(l.amount) > 0);
    if (!splitVendor.trim() || valid.length === 0) { setSplitMsg("❌ Vendor and at least one line with amount required."); return; }
    setSplitSaving(true); setSplitMsg("");
    try {
      let billDriveUrl = ""; let billFileName = ""; let billMime = "";
      if (splitFile) {
        // Upload the shared bill file once, reuse url on all lines
        const fd0 = new FormData();
        fd0.append("category", valid[0].category || "Towing / Transport");
        fd0.append("description", valid[0].description || splitVendor);
        fd0.append("vendor", splitVendor);
        fd0.append("amount", String(valid[0].amount));
        fd0.append("date", splitDate);
        fd0.append("orderRef", valid[0].orderRef || "");
        fd0.append("status", "unpaid");
        fd0.append("invoiceNumber", splitInvoice);
        fd0.append("bill", splitFile);
        const r0 = await fetch(`${API}/api/expenses`, { method: "POST", body: fd0 });
        const d0 = await r0.json();
        if (!r0.ok) throw new Error(d0.error);
        billDriveUrl = d0.billDriveUrl || ""; billFileName = d0.billFileName || ""; billMime = d0.billMime || "";
        // remaining lines
        for (let i = 1; i < valid.length; i++) {
          const l = valid[i];
          await fetch(`${API}/api/expenses`, {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ category: l.category, description: l.description || splitVendor, vendor: splitVendor, amount: Number(l.amount), date: splitDate, orderRef: l.orderRef || "", status: "unpaid", invoiceNumber: splitInvoice, billDriveUrl, billFileName, billMime }),
          });
        }
      } else {
        for (const l of valid) {
          await fetch(`${API}/api/expenses`, {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ category: l.category, description: l.description || splitVendor, vendor: splitVendor, amount: Number(l.amount), date: splitDate, orderRef: l.orderRef || "", status: "unpaid", invoiceNumber: splitInvoice }),
          });
        }
      }
      setSplitMsg(`✅ Created ${valid.length} expense${valid.length > 1 ? "s" : ""}!`);
      setTimeout(() => { setShowSplitForm(false); setSplitMsg(""); setSplitVendor(""); setSplitDate(todayISO()); setSplitInvoice(""); setSplitFile(null); setSplitLines([{ orderRef:"", category:"Towing / Transport", description:"", amount:"" },{ orderRef:"", category:"Towing / Transport", description:"", amount:"" }]); }, 1200);
      fetchAll();
    } catch (err) { setSplitMsg("❌ " + err.message); }
    finally { setSplitSaving(false); }
  };

  // Legacy aliases (keep old Other form working)
  const showOtherForm  = showManualForm === "other";
  const setShowOtherForm = (v) => setShowManualForm(v ? "other" : null);
  const otherForm      = manualForm;
  const setOtherForm   = setManualForm;
  const otherFile      = manualFile;
  const setOtherFile   = setManualFile;
  const otherSaving    = manualSaving;
  const otherMsg       = manualMsg;
  const submitOtherBill = submitManualBill;

  // ── Misc auto-parse state ─────────────────────────────────────────────────────
  const [miscResults, setMiscResults]     = useState([]);
  const [miscLoading, setMiscLoading]     = useState(false);
  const [miscMsg, setMiscMsg]             = useState("");

  const parseMiscBills = async (files) => {
    setMiscLoading(true); setMiscMsg(""); setMiscResults([]);
    try {
      const fd = new FormData();
      Array.from(files).forEach(f => fd.append("invoices", f));
      const res = await fetch(`${API}/api/expenses/parse-misc`, { method: "POST", body: fd });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      setMiscResults(data.results.map(r => ({ ...r, category: autoCategoryFromVendor(r.vendor) || r.category || "" })));
      const unmatched = data.results.filter(r => !r.matched && !r.error).length;
      setMiscMsg(unmatched > 0 ? `⚠ ${unmatched} invoice(s) not matched to an order.` : `✅ ${data.results.length} invoice(s) parsed.`);
    } catch (err) { setMiscMsg("❌ " + err.message); }
    finally { setMiscLoading(false); }
  };

  const applyMiscBills = async () => {
    setMiscLoading(true);
    try {
      const res = await fetch(`${API}/api/expenses/apply-misc`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ results: miscResults }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      setMiscMsg(`✅ ${data.created} expense(s) created!`);
      setMiscResults([]); fetchAll();
    } catch (err) { setMiscMsg("❌ " + err.message); }
    finally { setMiscLoading(false); }
  };

  // ── Payment Proof (bank ACH confirmation) import state ───────────────────────
  const [proofFile,        setProofFile]        = useState(null); // the dropped File object
  const [proofDriveFile,   setProofDriveFile]    = useState(null); // { fname, driveId, driveUrl } once uploaded
  const [proofRows,        setProofRows]         = useState([]);
  const [proofEmailVendors, setProofEmailVendors] = useState(true);  // email each paid vendor a receipt
  const [proofVendorEmails, setProofVendorEmails] = useState({});    // vendor name → email on file ("" = none)
  const [proofLoading,     setProofLoading]      = useState(false);
  const [proofMsg,         setProofMsg]          = useState("");
  // picker: { rowIdx, splitIdx (null=whole row), results, search }
  const [expPicker,        setExpPicker]         = useState(null);
  const [expPickerSearch,  setExpPickerSearch]   = useState("");
  const [expPickerResults, setExpPickerResults]  = useState([]);
  const [expPickerLoading, setExpPickerLoading]  = useState(false);

  // When a split row's orderRef is filled in, auto-find matching unpaid bills and link them.
  const autoLinkSplitRef = async (rowIdx, splitIdx, ref, amount) => {
    const trimRef = (ref || "").trim();
    if (!trimRef) return;
    try {
      const res = await fetch(`${API}/api/expenses?orderRef=${encodeURIComponent(trimRef)}&status=unpaid`);
      const data = await res.json();
      const bills = Array.isArray(data) ? data : [];
      if (!bills.length) return;
      // Prefer exact amount match, otherwise take first
      const match = bills.find(b => Math.abs(b.amount - amount) < 0.01) || bills[0];
      setProofRows(rs => rs.map((r, i) => {
        if (i !== rowIdx) return r;
        return { ...r, splitBills: r.splitBills.map((s, sk) => sk !== splitIdx ? s : {
          ...s, createBill: false, existingExpenseId: match._id,
          existingExpenseDesc: `#${match.orderRef || "—"} ${match.description} ${fmt$(match.amount)}`,
        })};
      }));
    } catch (_) {}
  };

  const openExpPicker = async (rowIdx, splitIdx = null, vendorHint = "") => {
    setExpPicker({ rowIdx, splitIdx });
    setExpPickerSearch("");
    setExpPickerLoading(true);
    setExpPickerResults([]);
    try {
      const q = vendorHint ? `?search=${encodeURIComponent(vendorHint)}&status=unpaid` : "?status=unpaid";
      const res = await fetch(`${API}/api/expenses${q}`);
      const data = await res.json();
      setExpPickerResults(Array.isArray(data) ? data : []);
    } catch (_) {}
    finally { setExpPickerLoading(false); }
  };

  const selectExistingExp = (exp) => {
    const { rowIdx, splitIdx } = expPicker;
    setProofRows(rs => rs.map((r, i) => {
      if (i !== rowIdx) return r;
      if (splitIdx === null) {
        // whole row — mark as picking existing
        return { ...r, createBill: false, existingExpenseId: exp._id, existingExpenseDesc: `#${exp.orderRef || "—"} ${exp.description} ${fmt$(exp.amount)}`, selected: true };
      } else {
        // split line
        const updated = r.splitBills.map((s, k) => k !== splitIdx ? s : {
          ...s, createBill: false, existingExpenseId: exp._id,
          existingExpenseDesc: `#${exp.orderRef || "—"} ${exp.description} ${fmt$(exp.amount)}`,
        });
        return { ...r, splitBills: updated };
      }
    }));
    setExpPicker(null);
  };

  const parseProofFile = async (file) => {
    setProofLoading(true); setProofMsg(""); setProofRows([]); setProofDriveFile(null);
    try {
      const fd = new FormData();
      fd.append("proof", file);
      const res = await fetch(`${API}/api/expenses/parse-payment-proof`, { method: "POST", body: fd });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      // Seed the candidate-picker checkboxes from whatever the backend
      // auto-matched, so opening the picker on a combined match shows those
      // bills already ticked instead of a blank list.
      setProofRows(data.rows.map(r => {
        const isLoader = /savannah|e-?z\s*cargo|i-?ship|cedars/i.test(r.payeeName || "");
        const isMultiRef = (r.orderRef || "").includes("/");
        // Auto-expand picker for loader/multi-ref review rows so user sees all candidates immediately
        const autoExpand = r.candidates?.length > 0 && r.matchType === "review" && (isLoader || isMultiRef);
        if (r.matchedIds?.length && r.candidates?.length)
          return { ...r, _pickedCandidates: r.matchedIds, _showCandidates: autoExpand };
        return autoExpand ? { ...r, _showCandidates: true } : r;
      }));
      setProofDriveFile(data.proofFile || null);
      const alreadyPaidCount = data.rows.filter(r => r.matchType === "already_paid" || r.matchType === "already_paid_mismatch").length;
      const needsReview = data.rows.filter(r => r.matchType === "review" || r.matchType === "none" || r.matchType === "already_paid_mismatch").length;
      const autoMatched = data.rows.filter(r => r.matchType === "exact" || r.matchType === "combined" || r.matchType === "partial").length;
      const parts = [];
      if (autoMatched)     parts.push(`✅ ${autoMatched} auto-matched`);
      if (alreadyPaidCount) parts.push(`already marked paid: ${alreadyPaidCount}`);
      if (needsReview)     parts.push(`⚠ ${needsReview} need review`);
      setProofMsg(parts.join(" — ") || "No payments found in this file.");
    } catch (err) { setProofMsg("❌ " + err.message); }
    finally { setProofLoading(false); }
  };

  // Carriers / container loaders get a "PAYMENT FOR RELEASES" email instead of a receipt
  const RELEASE_RX = /\bACL\b|GRIMALDI|ATLANTIC CONTAINER|E\s*-?\s*Z\s*CARGO|\bISHIP\b|SAVANNAH|CEDARS/i;
  // Vendors this import will pay — the matched bills' vendor, else the bank payee name
  const proofVendors = [...new Set(proofRows.filter(r => r.selected && !r.attachOnly && !RELEASE_RX.test(r.payeeName || "")).flatMap(r => {
    const ids = new Set((r.matchedIds || []).map(String));
    const matched = (r.candidates || []).filter(c => ids.has(String(c._id))).map(c => c.vendor).filter(Boolean);
    return matched.length ? matched : [r.payeeName].filter(Boolean);
  }))].filter(n => !RELEASE_RX.test(n));
  // Release requests built after the payment is applied, and the proof they go out with
  const [releaseDrafts, setReleaseDrafts] = useState([]);
  const [releaseProof, setReleaseProof]   = useState(null);
  const [releaseSending, setReleaseSending] = useState(false);
  const [releaseMsg, setReleaseMsg]       = useState("");
  const sendReleaseEmails = async () => {
    const ready = releaseDrafts.filter(d => d.to?.length && d.send !== false);
    if (!ready.length) return;
    if (!window.confirm(`Send ${ready.length} release request(s): ${ready.map(d => d.company).join(", ")}?`)) return;
    setReleaseSending(true); setReleaseMsg("");
    try {
      const res = await fetch(`${API}/api/expenses/send-release-emails`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ proofFile: releaseProof, drafts: ready }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Send failed");
      const ok = (data.results || []).filter(r => r.sent);
      const bad = (data.results || []).filter(r => !r.sent);
      const marked = ok.flatMap(r => r.sheet || []).filter(s => s.written).map(s => s.booking);
      const at = new Date().toLocaleTimeString("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" }) + " ET";
      setReleaseMsg(`${ok.length ? `✅ Release request email sent to ${ok.map(r => r.company).join(", ")} at ${at}` : ""}` +
        `${marked.length ? ` · ACL sheet dated: ${marked.join(", ")}` : ""}` +
        `${bad.length ? `${ok.length ? " · " : ""}❌ ${bad.map(r => `${r.company}: ${r.error}`).join("; ")}` : ""}`);
      // Everything that can go out has gone out → close the panel; the sent message stays
      setReleaseDrafts(ds => {
        const next = ds.map(d => ok.some(r => r.key === d.key) ? { ...d, sentOk: true, send: false } : d);
        return next.some(d => d.to?.length && !d.sentOk) ? next : [];
      });
    } catch (e) { setReleaseMsg("❌ " + e.message); }
    setReleaseSending(false);
  };
  // "loading" while the lookup runs, "failed" if it didn't come back — never shown as "no email"
  const [proofEmailState, setProofEmailState] = useState("idle");
  const [proofEmailRetry, setProofEmailRetry] = useState(0);
  useEffect(() => {
    const missing = proofVendors.filter(n => !(n in proofVendorEmails));
    if (!missing.length) return;
    setProofEmailState("loading");
    fetch(`${API}/api/expenses/vendor-emails?names=${encodeURIComponent(missing.join("|"))}`)
      .then(r => r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`)))
      .then(d => {
        if (!d || typeof d !== "object" || d.error) throw new Error(d?.error || "bad reply");
        // Only names the server actually answered for are stored; the rest get asked again
        setProofVendorEmails(e => ({ ...e, ...Object.fromEntries(missing.filter(n => n in d).map(n => [n, d[n] || ""])) }));
        setProofEmailState("done");
      })
      .catch(() => setProofEmailState("failed"));
  }, [proofVendors.join("|"), proofEmailRetry]);
  const proofWithEmail = proofVendors.filter(n => (proofVendorEmails[n] || "").includes("@"));

  const applyProofRows = async () => {
    setProofLoading(true);
    try {
      const res = await fetch(`${API}/api/expenses/apply-payment-proof`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rows: proofRows, paymentMethod: "Bank ACH", proofFile: proofDriveFile, emailVendors: proofEmailVendors }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      const parts = [];
      if (data.updated)  parts.push(`${data.updated} bill(s) marked paid`);
      if (data.created)  parts.push(`${data.created} new bill(s) created`);
      if (data.attached) parts.push(`proof attached to ${data.attached} bill(s)`);
      const ve = data.vendorEmails || [];
      const sent = ve.filter(v => v.sent);
      const failed = ve.filter(v => !v.sent && v.error !== "no email");
      const noEmail = ve.filter(v => v.error === "no email");
      if (sent.length)    parts.push(`✉️ receipt emailed to ${sent.length} vendor(s)`);
      if (failed.length)  parts.push(`⚠️ email failed: ${failed.map(v => v.vendor).join(", ")}`);
      if (noEmail.length) parts.push(`no email on file: ${noEmail.map(v => v.vendor).join(", ")}`);
      setProofMsg(`✅ ${parts.join(", ")}!`);
      // Release requests to review and send (they stay after the rows clear)
      setReleaseDrafts(data.releaseDrafts || []);
      setReleaseProof(proofDriveFile);
      setReleaseMsg("");
      setProofRows([]); setProofFile(null); setProofDriveFile(null); fetchAll();
    } catch (err) { setProofMsg("❌ " + err.message); }
    finally { setProofLoading(false); }
  };

  // ── Sallaum import state ─────────────────────────────────────────────────────
  const [sallaumFile, setSallaumFile]     = useState(null);
  const [sallaumParsed, setSallaumParsed] = useState(null); // { invoiceNumber, voyage, vessel, pol, pod, rows }
  const [sallaumRows, setSallaumRows]     = useState([]);   // local editable copy
  const [sallaumLoading, setSallaumLoading] = useState(false);
  const [sallaumMsg, setSallaumMsg]       = useState("");

  const parseSallaumBillFile = async (file) => {
    if (!file) return;
    setSallaumLoading(true);
    setSallaumMsg("");
    setSallaumParsed(null);
    try {
      const fd = new FormData();
      fd.append("invoice", file);
      const res = await fetch(`${API}/api/expenses/parse-sallaum`, { method: "POST", body: fd });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Parse failed");
      setSallaumParsed(data);
      setSallaumRows(data.rows.map(r => ({ ...r, skip: r.duplicate || false })));
      const unmatched = data.rows.filter(r => !r.matched).length;
      const dups = data.rows.filter(r => r.duplicate).length;
      const msgs = [];
      if (dups > 0) msgs.push(`⚠ ${dups} already expensed on this invoice — unchecked`);
      if (unmatched > dups) msgs.push(`⚠ ${unmatched - dups} VIN(s) not matched to any order`);
      setSallaumMsg(msgs.join(" · ") || "");
    } catch (err) {
      setSallaumMsg("❌ " + err.message);
    } finally {
      setSallaumLoading(false);
    }
  };

  const applySallaumBill = async () => {
    if (!sallaumParsed) return;
    const toApply = sallaumRows.filter(r => !r.skip);
    if (toApply.length === 0) { setSallaumMsg("No rows to apply."); return; }
    setSallaumLoading(true);
    try {
      const res = await fetch(`${API}/api/expenses/apply-sallaum`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...sallaumParsed, rows: sallaumRows }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Apply failed");
      const rated = (data.ratedChecks || []).filter(r => r.log?.length)
        .map(r => `#${r.orderRef}: ${r.log.join(" · ")}${r.invoice?.status === "sent" ? " (invoice already sent — resend it)" : ""}`);
      setSallaumMsg(`✅ ${data.created} expense(s) created successfully!${rated.length ? ` 🧮 Charges checked — ${rated.join(" | ")}` : ""}`);
      setSallaumParsed(null);
      setSallaumRows([]);
      setSallaumFile(null);
      fetchAll();
    } catch (err) {
      setSallaumMsg("❌ " + err.message);
    } finally {
      setSallaumLoading(false);
    }
  };

  // ── Dispatch import state ─────────────────────────────────────────────────────
  const [dispatchFiles, setDispatchFiles]   = useState([]);
  const [dispatchRows, setDispatchRows]     = useState([]);
  // Carrier → bank account last 4 on file (shown under the carrier so it's checked before the bill is made)
  const [carrierBank, setCarrierBank] = useState({});
  const carrierKey = [...new Set(dispatchRows.map(r => (r.carrier || "").trim()).filter(Boolean))].sort().join("|");
  useEffect(() => {
    if (!carrierKey) return;
    fetch(`${API}/api/vendors/bank-last4?names=${encodeURIComponent(carrierKey)}`)
      .then(r => r.ok ? r.json() : {}).then(d => setCarrierBank(b => ({ ...b, ...d }))).catch(() => {});
  }, [carrierKey]);
  const [dispatchLoading, setDispatchLoading] = useState(false);
  const [dispatchMsg, setDispatchMsg]       = useState("");

  // Auto-load ACL parse result passed from order docs (Create Bill from Rated Draft)
  useEffect(() => {
    const stored = sessionStorage.getItem("aclParseResult");
    if (!stored) return;
    sessionStorage.removeItem("aclParseResult");
    try {
      const { rows } = JSON.parse(stored);
      if (rows && rows.length) {
        setAclRows(rows);
        setAclMsg(`📋 Rated Draft imported — review and create expense.`);
        setTimeout(() => document.getElementById("acl-section")?.scrollIntoView({ behavior: "smooth" }), 300);
      }
    } catch(e) { console.error("acl import error", e); }
  }, []);

  // Auto-load dispatch parse result passed from order docs
  useEffect(() => {
    const stored = sessionStorage.getItem("dispatchParseResult");
    if (!stored) return;
    sessionStorage.removeItem("dispatchParseResult");
    try {
      const { rows, orderRef, orderId } = JSON.parse(stored);
      if (rows && rows.length) {
        // Each row from parse-dispatch already has billFileName etc; inject orderRef if missing
        const enriched = rows.flatMap(r => (r.rows || [r]).map(row => ({
          ...row,
          orderRef: row.orderRef || orderRef || "",
          orderId:  row.orderId  || orderId  || null,
          matched:  !!(row.orderId || orderId),
        })));
        setDispatchRows(enriched);
        setDispatchMsg(`📋 Dispatch sheet imported from order ${orderRef || ""} — review and create expenses.`);
        // Scroll to dispatch section
        setTimeout(() => document.getElementById("dispatch-section")?.scrollIntoView({ behavior:"smooth" }), 300);
      }
    } catch(e) { console.error("dispatch import error", e); }
  }, []);

  const parseDispatchBills = async (files) => {
    if (!files || files.length === 0) return;
    setDispatchLoading(true);
    setDispatchMsg("");
    setDispatchRows([]);
    try {
      const fd = new FormData();
      Array.from(files).forEach(f => fd.append("invoices", f));
      const res = await fetch(`${API}/api/expenses/parse-dispatch`, { method: "POST", body: fd });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Parse failed");
      setDispatchRows(data.rows);
      const unmatched = data.rows.filter(r => !r.matched && !r.error).length;
      setDispatchMsg(unmatched > 0 ? `⚠ ${unmatched} VIN(s) not matched to any order.` : `✅ ${data.rows.length} dispatch sheet(s) parsed.`);
    } catch (err) {
      setDispatchMsg("❌ " + err.message);
    } finally {
      setDispatchLoading(false);
    }
  };

  const applyDispatchBills = async () => {
    const toApply = dispatchRows.filter(r => !r.skip && (r.matched || r.orderRef));
    if (toApply.length === 0) { setDispatchMsg("No matched rows to apply."); return; }
    // Capture the source order ID before clearing rows
    const sourceOrderId = dispatchRows.find(r => r.orderId)?.orderId || null;
    setDispatchLoading(true);
    try {
      const res = await fetch(`${API}/api/expenses/apply-dispatch`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rows: dispatchRows }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Apply failed");
      // Nothing created → say why and keep the rows on screen
      if (!data.created) {
        setDispatchMsg(`⚠ No expense created${data.skipped?.length ? `: ${data.skipped.join("; ")}` : ""}`);
        return;
      }
      setDispatchRows([]);
      setDispatchFiles([]);
      fetchAll();
      if (data.skipped?.length) window.alert(`${data.created} created. Skipped: ${data.skipped.join("; ")}`);
      // Go back to the order if this came from one
      if (sourceOrderId) {
        navigate(`/orders/${sourceOrderId}`);
      } else {
        setDispatchMsg(`✅ ${data.created} expense(s) created!`);
      }
    } catch (err) {
      setDispatchMsg("❌ " + err.message);
    } finally {
      setDispatchLoading(false);
    }
  };

  // ── Container import state ────────────────────────────────────────────────────
  const [containerFiles, setContainerFiles]   = useState([]);
  const [containerResults, setContainerResults] = useState([]);
  const [containerLoading, setContainerLoading] = useState(false);
  const [containerMsg, setContainerMsg]         = useState("");

  const parseContainerBills = async (files) => {
    setContainerLoading(true);
    setContainerMsg("");
    setContainerResults([]);
    try {
      const fd = new FormData();
      Array.from(files).forEach(f => fd.append("invoices", f));
      const res = await fetch(`${API}/api/expenses/parse-container`, { method: "POST", body: fd });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      setContainerResults(data.results);
      const allRows = data.results.flatMap(r => r.rows || []);
      const unmatched = allRows.filter(r => !r.matched).length;
      const dups = allRows.filter(r => r.duplicate).length;
      setContainerMsg(
        unmatched > 0 ? `⚠ ${unmatched} VIN(s) not matched.`
        : dups > 0 ? `✅ ${data.results.length} invoice(s) parsed. ${dups} already created (skipped).`
        : `✅ ${data.results.length} invoice(s) parsed.`
      );
    } catch (err) {
      setContainerMsg("❌ " + err.message);
    } finally {
      setContainerLoading(false);
    }
  };

  const applyContainerBills = async () => {
    setContainerLoading(true);
    try {
      const res = await fetch(`${API}/api/expenses/apply-container`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ results: containerResults }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      setContainerMsg(`✅ ${data.created} expense(s) created!`);
      setContainerResults([]);
      setContainerFiles([]);
      fetchAll();
    } catch (err) {
      setContainerMsg("❌ " + err.message);
    } finally {
      setContainerLoading(false);
    }
  };

  // ── ACL import state ──────────────────────────────────────────────────────────
  const [aclFiles, setAclFiles]       = useState([]);
  const [aclRows, setAclRows]         = useState([]);
  const [aclLoading, setAclLoading]   = useState(false);
  const [aclMsg, setAclMsg]           = useState("");

  const parseAclBills = async (files) => {
    if (!files || files.length === 0) return;
    setAclLoading(true);
    setAclMsg("");
    setAclRows([]);
    try {
      const fd = new FormData();
      Array.from(files).forEach(f => fd.append("invoices", f));
      const res = await fetch(`${API}/api/expenses/parse-acl`, { method: "POST", body: fd });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Parse failed");
      setAclRows(data.rows);
      const unmatched = data.rows.filter(r => !r.matched && !r.error).length;
      setAclMsg(unmatched > 0 ? `⚠ ${unmatched} VIN(s) not matched to any order.` : `✅ ${data.rows.length} rated bill(s) parsed.`);
    } catch (err) {
      setAclMsg("❌ " + err.message);
    } finally {
      setAclLoading(false);
    }
  };

  const applyAclBills = async () => {
    const toApply = aclRows.filter(r => !r.skip && (r.matched || r.orderRef));
    if (toApply.length === 0) { setAclMsg("No matched rows to apply."); return; }
    setAclLoading(true);
    try {
      const res = await fetch(`${API}/api/expenses/apply-acl`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rows: aclRows }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Apply failed");
      const rated = (data.ratedChecks || []).filter(r => r.log?.length)
        .map(r => `#${r.orderRef}: ${r.log.join(" · ")}${r.invoice?.status === "sent" ? " (invoice already sent — resend it)" : ""}`);
      setAclMsg(`✅ ${data.created} expense(s) created!${rated.length ? ` 🧮 Rated BL charges checked — ${rated.join(" | ")}` : ""}`);
      setAclRows([]);
      setAclFiles([]);
      fetchAll();
    } catch (err) {
      setAclMsg("❌ " + err.message);
    } finally {
      setAclLoading(false);
    }
  };

  // Fetch vendor list once on mount for autocomplete
  useEffect(() => {
    fetch(`${API}/api/vendors?names=1`)
      .then(r => r.json())
      .then(d => setVendors(Array.isArray(d) ? d : []))
      .catch(() => {});
  }, []);

  // Only the latest request may update the list (an older, slower one finishing
  // last used to overwrite it or leave "Loading…" up)
  const fetchSeq = useRef(0);
  const fetchAll = async () => {
    const seq = ++fetchSeq.current;
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (search)       params.set("search", search);
      if (filterCat)    params.set("category", filterCat);
      if (filterStatus) params.set("status", filterStatus);
      if (dateFrom)     params.set("from", dateFrom);
      if (dateTo)       params.set("to", dateTo);

      const [expRes, sumRes] = await Promise.all([
        fetch(`${API}/api/expenses?${params}`),
        fetch(`${API}/api/expenses/summary`),
      ]);
      const expData = await expRes.json();
      const sumData = await sumRes.json();
      if (seq !== fetchSeq.current) return;   // a newer search already started
      setExpenses(Array.isArray(expData) ? expData : []);
      setSummary(sumData);
    } catch (e) {
      console.error(e);
    } finally {
      if (seq === fetchSeq.current) setLoading(false);
    }
  };

  // Typing in the search box waits for a pause (350 ms) instead of reloading on every key
  const firstLoad = useRef(true);
  useEffect(() => {
    if (firstLoad.current) { firstLoad.current = false; fetchAll(); return; }
    const t = setTimeout(fetchAll, 350);
    return () => clearTimeout(t);
  }, [search, filterCat, filterStatus, dateFrom, dateTo]);

  // Open add modal
  const openAdd = () => {
    setEditing(null);
    setForm(EMPTY_FORM);
    setReceiptFile(null);
    setBillFile(null);
    setShowModal(true);
  };

  // Open edit modal
  const openEdit = (exp) => {
    setEditing(exp);
    setForm({
      category:      exp.category      || "",
      description:   exp.description   || "",
      vendor:        exp.vendor        || "",
      amount:        exp.amount != null ? String(exp.amount - (exp.lineItems || []).reduce((s, l) => s + Number(l.amount || 0), 0)) : "",
      date:          exp.date ? exp.date.slice(0, 10) : todayISO(),
      orderRef:      exp.orderRef      || "",
      vin:           exp.vin           || "",
      invoiceNumber: exp.invoiceNumber || "",
      status:        exp.status        || "unpaid",
      paymentMethod: exp.paymentMethod || "",
      paidDate:      exp.paidDate ? exp.paidDate.slice(0, 10) : "",
      notes:         exp.notes         || "",
      bankAccount:          exp.bankAccount          || "Metropolitan Bank 8042 (Business)",
      taxCategory:          exp.taxCategory          || "",
      copartFundsApplied:   exp.copartFundsApplied != null ? String(exp.copartFundsApplied) : "",
      receiptTotal:         exp.receiptTotal         != null ? String(exp.receiptTotal) : "",
    });
    setReceiptFile(null);
    setBillFile(null);
    setEditExtraLines((exp.lineItems || []).map(l => ({ description: l.description, amount: String(l.amount) })));
    setShowModal(true);
  };

  // Submit (create or update)
  const handleSubmit = async (e, force = false) => {
    if (e && e.preventDefault) e.preventDefault();
    setSaving(true);
    try {
      const fd = new FormData();
      Object.entries(form).forEach(([k, v]) => v !== undefined && v !== null && fd.append(k, v));
      if (receiptFile) fd.append("receipt", receiptFile);
      if (billFile)    fd.append("bill",    billFile);
      // Include line items when editing (stored on same expense record)
      if (editing) {
        const validExtras = editExtraLines.filter(l => l.description.trim() && Number(l.amount) > 0);
        fd.append("lineItems", JSON.stringify(validExtras));
      }

      const url    = editing
        ? `${API}/api/expenses/${editing._id}`
        : `${API}/api/expenses${force ? "?force=true" : ""}`;
      const method = editing ? "PUT" : "POST";
      const res    = await fetch(url, { method, body: fd });
      if (res.status === 409) {
        const data = await res.json();
        setDupWarning(data.existing);
        setSaving(false);
        return;
      }
      if (!res.ok) {
        const err = await res.json();
        alert(err.error || "Save failed");
        return;
      }

      setShowModal(false);
      setDupWarning(null);
      setEditExtraLines([]);
      fetchAll();
    } catch (err) {
      alert("Network error");
    } finally {
      setSaving(false);
    }
  };

  // Mark as paid / add payment
  // What's already been paid on a bill — an Unpaid bill counts as nothing paid,
  // even if it still carries an old paidAmount from before it was marked Unpaid
  const paidSoFar = (exp) => exp.status === "unpaid" ? 0 : (exp.paidAmount || 0);

  const markPaid = (exp) => {
    const remaining = exp.amount - paidSoFar(exp);
    setPayConfirm({ exp });
    setPayConfirmAmt(remaining > 0 ? remaining.toFixed(2) : String(exp.amount));
    setPayConfirmDate(todayISO());
    setPayConfirmMethod("Bank ACH");
    setPayConfirmNotes("");
    setPayConfirmFile(null);
  };

  const openAddPayment = (exp) => {
    const remaining = exp.amount - (exp.paidAmount || 0);
    setPayConfirm({ exp, addTo: exp.paidAmount || 0 });
    setPayConfirmAmt(remaining > 0 ? remaining.toFixed(2) : "");
    setPayConfirmDate(todayISO());
    setPayConfirmMethod(exp.paymentMethod || "Bank ACH");
    setPayConfirmNotes("");
    setPayConfirmFile(null);
  };

  const submitMarkPaid = async () => {
    const { exp } = payConfirm;
    const entered = parseFloat(payConfirmAmt);
    if (isNaN(entered) || entered <= 0) return;
    const fd = new FormData();
    fd.append("paidDate",      payConfirmDate || todayISO());
    fd.append("paidAmount",    entered);
    const method = payConfirmMethod === "Check" && payConfirmCheckNo.trim()
      ? `Check #${payConfirmCheckNo.trim()}`
      : payConfirmMethod;
    fd.append("paymentMethod", method);
    fd.append("notes",         payConfirmNotes);
    if (payConfirmFile) fd.append("proof", payConfirmFile);
    await fetch(`${API}/api/expenses/${exp._id}/pay`, { method: "PATCH", body: fd });
    setPayConfirm(null);
    setPayConfirmCheckNo("");
    setPayConfirmFile(null);
    fetchAll();
  };

  // Remove files from existing expense
  const removeReceipt = async () => {
    if (!editing) return;
    if (!window.confirm("Remove the receipt?")) return;
    await fetch(`${API}/api/expenses/${editing._id}/receipt`, { method: "DELETE" });
    setEditing(e => ({ ...e, receiptFileName: "" }));
  };
  const removeBill = async () => {
    if (!editing) return;
    if (!window.confirm("Remove the bill document?")) return;
    await fetch(`${API}/api/expenses/${editing._id}/bill`, { method: "DELETE" });
    setEditing(e => ({ ...e, billFileName: "" }));
  };

  // Delete
  const doDelete = async (id) => {
    await fetch(`${API}/api/expenses/${id}`, { method: "DELETE" });
    setConfirmDelete(null);
    fetchAll();
  };

  const bulkDelete = async () => {
    const deletable = expenses.filter(e => selected[e._id] && e.status === "unpaid");
    const paid      = expenses.filter(e => selected[e._id] && e.status === "paid");
    if (deletable.length === 0) { alert("Only paid expenses are selected — mark them unpaid first to delete."); return; }
    const msg = paid.length > 0
      ? `Delete ${deletable.length} unpaid expense(s)? (${paid.length} paid ones will be skipped)`
      : `Delete ${deletable.length} expense(s)? This cannot be undone.`;
    if (!window.confirm(msg)) return;
    await Promise.all(deletable.map(e => fetch(`${API}/api/expenses/${e._id}`, { method: "DELETE" })));
    setSelected({}); setSelectedCache({});
    fetchAll();
  };

  // Sorting
  const toggleSort = (key) => {
    if (sortKey === key) setSortDir(d => d * -1);
    else { setSortKey(key); setSortDir(-1); }
  };

  const sorted = [...expenses].sort((a, b) => {
    let av = a[sortKey], bv = b[sortKey];
    if (sortKey === "date" || sortKey === "paidDate") { av = av ? new Date(av) : 0; bv = bv ? new Date(bv) : 0; }
    if (av < bv) return -1 * sortDir;
    if (av > bv) return  1 * sortDir;
    return 0;
  });

  // Apply all filters
  const displayList = sorted.filter(e => {
    if (activeFilter && e.status !== activeFilter) return false;
    if (filterVendor && !(e.vendor || "").toLowerCase().includes(filterVendor.toLowerCase())) return false;
    if (filterMonthYear) {
      const d = new Date(e.date);
      const ym = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}`;
      if (ym !== filterMonthYear) return false;
    }
    return true;
  });

  // Month quick-filter helpers
  const currentMonthYear = (() => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,"0")}`;
  })();
  const shiftMonth = (delta) => {
    const base = filterMonthYear || currentMonthYear;
    const [y, m] = base.split("-").map(Number);
    const d = new Date(y, m - 1 + delta, 1);
    setFilterMonthYear(`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}`);
  };
  const monthLabel = (ym) => {
    if (!ym) return "All Time";
    const [y, m] = ym.split("-").map(Number);
    return new Date(y, m-1, 1).toLocaleString("default", { month: "long", year: "numeric" });
  };

  // CSV export (frontend — uses displayList so filters apply)
  const exportCSV = () => {
    const cols = ["Date","Order#","VIN","Vendor","Category","Description","Invoice#","Amount","Status","Paid Date","Payment Method","Bank Account","Tax Category","Notes"];
    const rows = displayList.map(e => [
      e.date ? new Date(e.date).toLocaleDateString() : "",
      e.orderRef || "",
      e.vin || "",
      e.vendor || "",
      e.category || "",
      e.description || "",
      e.invoiceNumber || "",
      (e.amount || 0).toFixed(2),
      e.status || "",
      e.paidDate ? new Date(e.paidDate).toLocaleDateString() : "",
      e.paymentMethod || "",
      e.bankAccount || "",
      e.taxCategory || "",
      (e.notes || "").replace(/"/g,'""'),
    ]);
    const csv = [cols, ...rows].map(r => r.map(v => `"${v}"`).join(",")).join("\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    const a = document.createElement("a"); a.href = url;
    a.download = `expenses-${filterMonthYear || "all"}.csv`; a.click();
    URL.revokeObjectURL(url);
  };

  const th = { padding: "6px 12px", textAlign: "left", color: "var(--text-secondary)", fontSize: 11, fontWeight: 600, cursor: "pointer", userSelect: "none", whiteSpace: "nowrap" };
  const td = { padding: "5px 12px", fontSize: 12, color: "var(--text-primary)", borderTop: "1px solid var(--bg-panel)", lineHeight: 1.25 };

  const SortArrow = ({ k }) => {
    if (sortKey !== k) return <span style={{ color: "var(--border)", marginLeft: 4 }}>↕</span>;
    return <span style={{ color: "#60a5fa", marginLeft: 4 }}>{sortDir === 1 ? "↑" : "↓"}</span>;
  };

  return (
    <div style={{ padding: "28px 32px", maxWidth: 1300, margin: "0 auto", paddingBottom: selectedIds.length > 0 ? 100 : 28 }}>
      {showToPay && <TruckersToPay onClose={() => setShowToPay(false)} onPaid={fetchAll} />}
      {showDupes && <DuplicateBills onClose={() => setShowDupes(false)} onChanged={fetchAll} />}

      {/* Header */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 24 }}>
        <div>
          <h1 style={{ margin: 0, fontSize: 24, fontWeight: 700, color: "var(--text-primary)" }}>Expenses</h1>
          <p style={{ margin: "4px 0 0", color: "var(--text-secondary)", fontSize: 13 }}>
            Track and manage all business expenses
          </p>
        </div>
        <div style={{ display:"flex", gap:10 }}>
          <button onClick={() => setShowToPay(true)}
            style={{ background:"#059669", color:"#fff", border:"none", borderRadius:8, padding:"10px 16px", fontSize:13, fontWeight:700, cursor:"pointer" }}>
            🚚 Vendors to Pay
          </button>
          <button onClick={() => setShowDupes(true)}
            style={{ background:"var(--bg-panel)", color:"#7c3aed", border:"1px solid #7c3aed", borderRadius:8, padding:"10px 16px", fontSize:13, fontWeight:700, cursor:"pointer" }}>
            🧹 Duplicate Bills
          </button>
          <button onClick={exportCSV}
            style={{ background:"var(--bg-panel)", color:"var(--text-secondary)", border:"1px solid var(--border)", borderRadius:8, padding:"10px 16px", fontSize:13, fontWeight:600, cursor:"pointer" }}>
            ⬇ Export CSV
          </button>
          <button onClick={openAdd} style={{
            background: "#3b82f6", color: "#fff", border: "none", borderRadius: 8,
            padding: "10px 20px", fontSize: 14, fontWeight: 600, cursor: "pointer",
            display: "flex", alignItems: "center", gap: 6,
          }}>
            + Add Expense
          </button>
        </div>
      </div>

      {/* ── Import Bill Panel ── */}
      <div style={{ background: "var(--bg-panel)", borderRadius: 12, padding: "20px 24px", marginBottom: 24, border: "1px solid var(--border)" }}>
        <div style={{ fontSize: 15, fontWeight: 700, color: "var(--text-primary)", marginBottom: 16 }}>📥 Import Bill</div>

        {/* Seven dropzones side by side */}
        <div style={{ display: "grid", gridTemplateColumns: "repeat(7, 1fr)", gap: 14, marginBottom: 6 }}>

          {/* Sallaum dropzone */}
          {[
            { label: "🚢 Sallaum", sub: "Drop invoice PDF", color: "#3b82f6", loading: sallaumLoading, hasFiles: !!sallaumFile, fileName: sallaumFile?.name, manualKey: "sallaum",
              onFiles: (files) => { setSallaumFile(files[0]); setSallaumParsed(null); setSallaumRows([]); setSallaumMsg(""); parseSallaumBillFile(files[0]); },
              accept: ".pdf", multiple: false },
            { label: "⚓ ACL / Grimaldi", sub: "Drop rated bill PDF(s)", color: "#8b5cf6", loading: aclLoading, hasFiles: aclFiles.length > 0, fileName: aclFiles.length > 0 ? `${aclFiles.length} file(s)` : null, manualKey: "acl",
              onFiles: (files) => { setAclFiles(files); setAclRows([]); setAclMsg(""); parseAclBills(files); },
              accept: ".pdf", multiple: true },
            { label: "🚛 Dispatch", sub: "Drop dispatch sheet PDF(s)", color: "#f59e0b", loading: dispatchLoading, hasFiles: dispatchFiles.length > 0, fileName: dispatchFiles.length > 0 ? `${dispatchFiles.length} file(s)` : null, manualKey: "dispatch",
              onFiles: (files) => { setDispatchFiles(files); setDispatchRows([]); setDispatchMsg(""); parseDispatchBills(files); },
              accept: ".pdf", multiple: true },
          ].map(dz => (
            <div key={dz.label}
              onDragOver={e => { e.preventDefault(); e.currentTarget.style.borderColor = dz.color; }}
              onDragLeave={e => { e.currentTarget.style.borderColor = dz.hasFiles ? dz.color : "var(--border)"; }}
              onDrop={e => { e.preventDefault(); e.currentTarget.style.borderColor = dz.hasFiles ? dz.color : "var(--border)"; const files = Array.from(e.dataTransfer.files); if (files.length) dz.onFiles(files); }}
              style={{ display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 8, background: "var(--bg-elevated)", border: `2px dashed ${dz.hasFiles ? dz.color : "var(--border)"}`, borderRadius: 12, padding: "24px 16px", transition: "border-color 0.15s", textAlign: "center" }}
              onMouseEnter={e => e.currentTarget.style.borderColor = dz.color}
              onMouseLeave={e => e.currentTarget.style.borderColor = dz.hasFiles ? dz.color : "var(--border)"}>
              <span style={{ fontSize: 32 }}>{dz.loading ? "⏳" : dz.hasFiles ? "✅" : "📂"}</span>
              <span style={{ fontSize: 14, fontWeight: 700, color: "var(--text-primary)" }}>{dz.label}</span>
              <span style={{ fontSize: 12, color: dz.hasFiles ? "#34d399" : "var(--text-muted)", marginBottom: 4 }}>
                {dz.loading ? "Parsing…" : dz.hasFiles ? dz.fileName : dz.sub}
              </span>
              <div style={{ display: "flex", gap: 6, marginTop: 2 }} onClick={e => e.stopPropagation()}>
                <label style={{ fontSize: 11, color: dz.color, border: `1px solid ${dz.color}`, borderRadius: 6, padding: "3px 10px", cursor: "pointer" }}>
                  📂 Browse
                  <input type="file" accept={dz.accept} multiple={dz.multiple} style={{ display: "none" }}
                    onChange={e => { const files = Array.from(e.target.files); if (files.length) dz.onFiles(files); }} />
                </label>
                <button onClick={() => openManualForm(dz.manualKey)}
                  style={{ fontSize: 11, color: "var(--text-secondary)", border: "1px solid var(--border)", borderRadius: 6, padding: "3px 10px", background: "none", cursor: "pointer" }}>
                  ✏️ Manual
                </button>
              </div>
            </div>
          ))}

          {/* Container / Loader card */}
          <div
            onDragOver={e => { e.preventDefault(); e.currentTarget.style.borderColor = "#ec4899"; }}
            onDragLeave={e => { e.currentTarget.style.borderColor = containerFiles.length > 0 ? "#ec4899" : "var(--border)"; }}
            onDrop={e => { e.preventDefault(); e.currentTarget.style.borderColor = "#ec4899"; const files = Array.from(e.dataTransfer.files); if (files.length) { setContainerFiles(files); parseContainerBills(files); }}}
            style={{ display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 8, background: "var(--bg-elevated)", border: `2px dashed ${containerFiles.length > 0 ? "#ec4899" : "var(--border)"}`, borderRadius: 12, padding: "24px 16px", transition: "border-color 0.15s", textAlign: "center" }}
            onMouseEnter={e => e.currentTarget.style.borderColor = "#ec4899"}
            onMouseLeave={e => e.currentTarget.style.borderColor = containerFiles.length > 0 ? "#ec4899" : "var(--border)"}>
            <span style={{ fontSize: 32 }}>{containerLoading ? "⏳" : containerFiles.length > 0 ? "✅" : "📦"}</span>
            <span style={{ fontSize: 14, fontWeight: 700, color: "var(--text-primary)" }}>📦 Container</span>
            <span style={{ fontSize: 12, color: containerFiles.length > 0 ? "#34d399" : "var(--text-muted)", marginBottom: 4 }}>
              {containerLoading ? "Parsing…" : containerFiles.length > 0 ? `${containerFiles.length} file(s)` : "Drop loader invoice PDF(s)"}
            </span>
            <div style={{ display: "flex", gap: 6 }} onClick={e => e.stopPropagation()}>
              <label style={{ fontSize: 11, color: "#ec4899", border: "1px solid #ec4899", borderRadius: 6, padding: "3px 10px", cursor: "pointer" }}>
                📂 Browse
                <input type="file" accept=".pdf" multiple style={{ display: "none" }}
                  onChange={e => { const files = Array.from(e.target.files); if (files.length) { setContainerFiles(files); parseContainerBills(files); }}} />
              </label>
              <button onClick={() => openManualForm("other")}
                style={{ fontSize: 11, color: "var(--text-secondary)", border: "1px solid var(--border)", borderRadius: 6, padding: "3px 10px", background: "none", cursor: "pointer" }}>
                ✏️ Manual
              </button>
            </div>
          </div>

          {/* Other card */}
          <div
            onDragOver={e => { e.preventDefault(); e.currentTarget.style.borderColor = "#10b981"; }}
            onDragLeave={e => { e.currentTarget.style.borderColor = showManualForm === "other" || manualFile ? "#10b981" : "var(--border)"; }}
            onDrop={e => { e.preventDefault(); e.currentTarget.style.borderColor = "#10b981"; const files = Array.from(e.dataTransfer.files); if (files.length) { setManualFile(files[0]); parseMiscBills(files); } }}
            style={{ display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 8, background: "var(--bg-elevated)", border: `2px dashed ${manualFile || showManualForm === "other" ? "#10b981" : "var(--border)"}`, borderRadius: 12, padding: "24px 16px", transition: "border-color 0.15s", textAlign: "center" }}
            onMouseEnter={e => e.currentTarget.style.borderColor = "#10b981"}
            onMouseLeave={e => e.currentTarget.style.borderColor = showManualForm === "other" || manualFile ? "#10b981" : "var(--border)"}>
            <span style={{ fontSize: 32 }}>{manualFile ? "✅" : "📋"}</span>
            <span style={{ fontSize: 14, fontWeight: 700, color: "var(--text-primary)" }}>📋 Other</span>
            <span style={{ fontSize: 12, color: manualFile ? "#34d399" : "var(--text-muted)", marginBottom: 4 }}>
              {manualFile ? manualFile.name : "Drop bill or browse / enter manually"}
            </span>
            <div style={{ display: "flex", gap: 6 }} onClick={e => e.stopPropagation()}>
              <label style={{ fontSize: 11, color: "#10b981", border: "1px solid #10b981", borderRadius: 6, padding: "3px 10px", cursor: "pointer" }}>
                📂 Browse
                <input type="file" accept=".pdf,image/*" style={{ display: "none" }}
                  onChange={e => { const files = Array.from(e.target.files); if (files.length) { setManualFile(files[0]); parseMiscBills(files); } }} />
              </label>
              <button onClick={() => openManualForm("other")}
                style={{ fontSize: 11, color: "var(--text-secondary)", border: "1px solid var(--border)", borderRadius: 6, padding: "3px 10px", background: "none", cursor: "pointer" }}>
                ✏️ Manual
              </button>
            </div>
          </div>

          {/* Payment Proof card */}
          <div
            onDragOver={e => { e.preventDefault(); e.currentTarget.style.borderColor = "#06b6d4"; }}
            onDragLeave={e => { e.currentTarget.style.borderColor = proofFile ? "#06b6d4" : "var(--border)"; }}
            onDrop={e => { e.preventDefault(); e.currentTarget.style.borderColor = "#06b6d4"; const files = Array.from(e.dataTransfer.files); if (files.length) { setProofFile(files[0]); parseProofFile(files[0]); } }}
            style={{ display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 8, background: "var(--bg-elevated)", border: `2px dashed ${proofFile ? "#06b6d4" : "var(--border)"}`, borderRadius: 12, padding: "24px 16px", transition: "border-color 0.15s", textAlign: "center" }}
            onMouseEnter={e => e.currentTarget.style.borderColor = "#06b6d4"}
            onMouseLeave={e => e.currentTarget.style.borderColor = proofFile ? "#06b6d4" : "var(--border)"}>
            <span style={{ fontSize: 32 }}>{proofLoading ? "⏳" : proofFile ? "✅" : "🏦"}</span>
            <span style={{ fontSize: 14, fontWeight: 700, color: "var(--text-primary)" }}>🏦 Payment Proof</span>
            <span style={{ fontSize: 12, color: proofFile ? "#34d399" : "var(--text-muted)", marginBottom: 4 }}>
              {proofLoading ? "Parsing…" : proofFile ? proofFile.name : "Drop bank ACH confirmation PDF"}
            </span>
            <div style={{ display: "flex", gap: 6 }} onClick={e => e.stopPropagation()}>
              <label style={{ fontSize: 11, color: "#06b6d4", border: "1px solid #06b6d4", borderRadius: 6, padding: "3px 10px", cursor: "pointer" }}>
                📂 Browse
                <input type="file" accept=".pdf" style={{ display: "none" }}
                  onChange={e => { const files = Array.from(e.target.files); if (files.length) { setProofFile(files[0]); parseProofFile(files[0]); } }} />
              </label>
            </div>
          </div>

          {/* ✂ Split Bill card */}
          <div
            onClick={() => setShowSplitForm(s => !s)}
            style={{ display:"flex", flexDirection:"column", alignItems:"center", justifyContent:"center", gap:8,
              background:"var(--bg-elevated)", border:`2px dashed ${showSplitForm ? "#a855f7" : "var(--border)"}`,
              borderRadius:12, padding:"24px 16px", textAlign:"center", cursor:"pointer", transition:"border-color 0.15s" }}
            onMouseEnter={e => e.currentTarget.style.borderColor="#a855f7"}
            onMouseLeave={e => e.currentTarget.style.borderColor=showSplitForm?"#a855f7":"var(--border)"}>
            <span style={{ fontSize:32 }}>✂</span>
            <span style={{ fontSize:14, fontWeight:700, color:"var(--text-primary)" }}>Split Bill</span>
            <span style={{ fontSize:12, color:"var(--text-muted)", marginBottom:4 }}>One bill, multiple orders</span>
            <div style={{ fontSize:11, color:"#a855f7", border:"1px solid #a855f7", borderRadius:6, padding:"3px 10px" }}>
              ✏️ Manual
            </div>
          </div>
        </div>

        {/* ── Split Bill manual form ── */}
        {showSplitForm && (
          <div style={{ marginTop:16, padding:"18px 20px", background:"var(--bg-elevated)", borderRadius:10, border:"1px solid #a855f7" }}>
            <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:14 }}>
              <div style={{ fontSize:13, fontWeight:700, color:"#a855f7" }}>✂ Split Bill — Manual Entry</div>
              <button onClick={() => setShowSplitForm(false)} style={{ background:"none", border:"none", color:"var(--text-secondary)", fontSize:16, cursor:"pointer" }}>✕</button>
            </div>
            {/* Header fields */}
            <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr 1fr", gap:12, marginBottom:12 }}>
              <div>
                <div style={{ fontSize:11, color:"var(--text-secondary)", marginBottom:4 }}>Vendor / Paid To *</div>
                <input value={splitVendor} onChange={e => setSplitVendor(e.target.value)} placeholder="Vendor name"
                  style={{ width:"100%", background:"var(--bg-panel)", border:"1px solid var(--border)", borderRadius:6, padding:"7px 10px", color:"var(--text-primary)", fontSize:13, boxSizing:"border-box" }} />
              </div>
              <div>
                <div style={{ fontSize:11, color:"var(--text-secondary)", marginBottom:4 }}>Date</div>
                <input type="date" value={splitDate} onChange={e => setSplitDate(e.target.value)}
                  style={{ width:"100%", background:"var(--bg-panel)", border:"1px solid var(--border)", borderRadius:6, padding:"7px 10px", color:"var(--text-primary)", fontSize:13, boxSizing:"border-box" }} />
              </div>
              <div>
                <div style={{ fontSize:11, color:"var(--text-secondary)", marginBottom:4 }}>Invoice # (optional)</div>
                <input value={splitInvoice} onChange={e => setSplitInvoice(e.target.value)} placeholder="e.g. INV-0042"
                  style={{ width:"100%", background:"var(--bg-panel)", border:"1px solid var(--border)", borderRadius:6, padding:"7px 10px", color:"var(--text-primary)", fontSize:13, boxSizing:"border-box" }} />
              </div>
            </div>
            {/* Bill file */}
            <div style={{ marginBottom:12 }}>
              <div style={{ fontSize:11, color:"var(--text-secondary)", marginBottom:4 }}>Bill Document (shared across all lines)</div>
              {splitFile ? (
                <div style={{ display:"flex", alignItems:"center", gap:10, background:"var(--bg-panel)", borderRadius:6, padding:"6px 12px" }}>
                  <span style={{ fontSize:13, color:"#34d399" }}>📄 {splitFile.name}</span>
                  <button onClick={() => setSplitFile(null)} style={{ background:"none", border:"none", color:"#f87171", cursor:"pointer", fontSize:12 }}>✕ Remove</button>
                </div>
              ) : (
                <label style={{ display:"inline-flex", alignItems:"center", gap:6, background:"var(--bg-panel)", border:"1px dashed var(--border)", borderRadius:6, padding:"6px 14px", cursor:"pointer", fontSize:12, color:"var(--text-secondary)" }}>
                  📎 Attach bill PDF / image
                  <input type="file" accept=".pdf,image/*" style={{ display:"none" }} onChange={e => { if (e.target.files[0]) setSplitFile(e.target.files[0]); }} />
                </label>
              )}
            </div>
            {/* Split lines */}
            <div style={{ marginBottom:8 }}>
              <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:6 }}>
                <div style={{ fontSize:11, color:"var(--text-secondary)", fontWeight:600 }}>Split Lines</div>
                <button onClick={() => setSplitLines(ls => [...ls, { orderRef:"", category:"Towing / Transport", description:"", amount:"" }])}
                  style={{ fontSize:11, padding:"3px 10px", borderRadius:6, border:"1px solid #a855f7", background:"none", color:"#a855f7", cursor:"pointer" }}>+ Add Line</button>
              </div>
              {/* Column headers */}
              <div style={{ display:"grid", gridTemplateColumns:"90px 1fr 180px 90px 28px", gap:6, marginBottom:4 }}>
                {["Order Ref","Description","Category","Amount",""].map(h => (
                  <div key={h} style={{ fontSize:10, color:"var(--text-muted)", fontWeight:600 }}>{h}</div>
                ))}
              </div>
              {splitLines.map((line, i) => (
                <div key={i} style={{ display:"grid", gridTemplateColumns:"90px 1fr 180px 90px 28px", gap:6, alignItems:"center", marginBottom:6 }}>
                  <input value={line.orderRef} onChange={e => setSplitLines(ls => ls.map((l,j)=>j===i?{...l,orderRef:e.target.value}:l))}
                    placeholder="Order #"
                    style={{ background:"var(--bg-panel)", border:"1px solid var(--border)", borderRadius:6, padding:"6px 8px", color:"#60a5fa", fontSize:12, boxSizing:"border-box" }} />
                  <input value={line.description} onChange={e => setSplitLines(ls => ls.map((l,j)=>j===i?{...l,description:e.target.value}:l))}
                    placeholder="e.g. Port fee, storage…"
                    style={{ background:"var(--bg-panel)", border:"1px solid var(--border)", borderRadius:6, padding:"6px 8px", color:"var(--text-primary)", fontSize:12, boxSizing:"border-box" }} />
                  <select value={line.category} onChange={e => setSplitLines(ls => ls.map((l,j)=>j===i?{...l,category:e.target.value}:l))}
                    style={{ background:"var(--bg-panel)", border:"1px solid var(--border)", borderRadius:6, padding:"6px 6px", color:"var(--text-primary)", fontSize:12 }}>
                    {CATEGORIES.map(c => <option key={c} value={c}>{c}</option>)}
                  </select>
                  <input type="number" min="0" step="0.01" value={line.amount} onChange={e => setSplitLines(ls => ls.map((l,j)=>j===i?{...l,amount:e.target.value}:l))}
                    placeholder="0.00"
                    style={{ background:"var(--bg-panel)", border:"1px solid var(--border)", borderRadius:6, padding:"6px 8px", color:"#34d399", fontSize:12, fontWeight:600, boxSizing:"border-box" }} />
                  <button onClick={() => setSplitLines(ls => ls.filter((_,j)=>j!==i))}
                    style={{ background:"none", border:"none", color:"#f87171", cursor:"pointer", fontSize:15, padding:0 }}>✕</button>
                </div>
              ))}
              {/* Total */}
              <div style={{ textAlign:"right", fontSize:12, color:"var(--text-secondary)", marginTop:4 }}>
                Total: <strong style={{ color:"#34d399" }}>
                  ${splitLines.reduce((s,l) => s + Number(l.amount||0), 0).toFixed(2)}
                </strong>
              </div>
            </div>
            {splitMsg && <div style={{ marginBottom:10, fontSize:13, color: splitMsg.startsWith("✅") ? "#34d399" : "#f87171" }}>{splitMsg}</div>}
            <button onClick={submitSplitBill} disabled={splitSaving || !splitVendor.trim()}
              style={{ background: splitVendor.trim() ? "#7c3aed" : "var(--border)", color:"#fff", border:"none", borderRadius:8, padding:"9px 20px", fontSize:13, fontWeight:600, cursor:"pointer" }}>
              {splitSaving ? "Saving…" : `✅ Create ${splitLines.filter(l=>Number(l.amount)>0).length} Expenses`}
            </button>
          </div>
        )}

        {/* ── Other manual entry form ── */}
        {showManualForm && (
          <div style={{ marginTop: 16, padding: "18px 20px", background: "var(--bg-elevated)", borderRadius: 10, border: `1px solid ${CARD_DEFAULTS[showManualForm]?.color || "var(--border)"}` }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 14 }}>
              <div style={{ fontSize: 13, fontWeight: 700, color: CARD_DEFAULTS[showManualForm]?.color || "#10b981" }}>
                {{ sallaum: "🚢 Sallaum", acl: "⚓ ACL / Grimaldi", dispatch: "🚛 Dispatch", other: "📋 Other" }[showManualForm]} — Manual Entry
              </div>
              <button onClick={() => { setShowManualForm(null); setManualFile(null); }} style={{ background: "none", border: "none", color: "var(--text-secondary)", fontSize: 16, cursor: "pointer" }}>✕</button>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 12, marginBottom: 12 }}>
              {[
                { key: "vendor",        label: "Vendor *",             type: "text",   placeholder: "Vendor name",         color: "var(--text-primary)" },
                { key: "amount",        label: "Amount ($) *",         type: "number", placeholder: "0.00",                color: "#34d399" },
                { key: "date",          label: "Date",                 type: "date",   placeholder: "",                    color: "var(--text-primary)" },
                { key: "orderRef",      label: "Order Ref (optional)", type: "text",   placeholder: "Leave blank if none",  color: "#fbbf24" },
                { key: "vin",           label: "VIN (optional)",        type: "text",   placeholder: "17-digit VIN",         color: "#a78bfa" },
                { key: "invoiceNumber", label: "Invoice # (optional)", type: "text",   placeholder: "Invoice or ref #",     color: "var(--text-primary)" },
              ].map(f => (
                <div key={f.key}>
                  <div style={{ fontSize: 11, color: "var(--text-secondary)", marginBottom: 4 }}>{f.label}</div>
                  <input type={f.type} min={f.type==="number"?"0":undefined} step={f.type==="number"?"0.01":undefined}
                    value={manualForm[f.key]}
                    onChange={e => {
                      const val = e.target.value;
                      setManualForm(fm => {
                        const guessed = f.key === "vendor" ? autoCategoryFromVendor(val) : "";
                        return { ...fm, [f.key]: val, ...(guessed ? { category: guessed } : {}) };
                      });
                      if (f.key === "vin" && val.length === 17) lookupOrderByVin(val);
                    }}
                    placeholder={f.placeholder}
                    style={{ width: "100%", background: "var(--bg-panel)", border: "1px solid var(--border)", borderRadius: 6, padding: "7px 10px", color: f.color, fontSize: 13, boxSizing: "border-box", fontWeight: f.key==="amount"?600:400, fontFamily: f.key==="vin"?"monospace":"inherit", textTransform: f.key==="vin"?"uppercase":"none" }} />
                </div>
              ))}
              <div>
                <div style={{ fontSize: 11, color: "var(--text-secondary)", marginBottom: 4 }}>Category</div>
                <select value={manualForm.category} onChange={e => setManualForm(f => ({...f, category: e.target.value}))}
                  style={{ width: "100%", background: "var(--bg-panel)", border: "1px solid var(--border)", borderRadius: 6, padding: "7px 10px", color: "var(--text-primary)", fontSize: 13, boxSizing: "border-box" }}>
                  {CATEGORIES.map(c => <option key={c} value={c}>{c}</option>)}
                </select>
              </div>
              <div style={{ gridColumn: "span 3" }}>
                <div style={{ fontSize: 11, color: "var(--text-secondary)", marginBottom: 4 }}>Description / Notes</div>
                <input value={manualForm.description} onChange={e => setManualForm(f => ({...f, description: e.target.value}))} placeholder="What is this bill for?"
                  style={{ width: "100%", background: "var(--bg-panel)", border: "1px solid var(--border)", borderRadius: 6, padding: "7px 10px", color: "var(--text-primary)", fontSize: 13, boxSizing: "border-box" }} />
              </div>
            </div>
            {/* ── Extra Charge Lines ── */}
            <div style={{ marginBottom: 12 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
                <div style={{ fontSize: 11, color: "var(--text-secondary)" }}>Extra Charges (optional)</div>
                <button
                  onClick={() => setExtraLines(l => [...l, { description: "", amount: "" }])}
                  style={{ fontSize: 11, padding: "3px 10px", borderRadius: 6, border: "1px solid var(--border)", background: "none", color: "#34d399", cursor: "pointer" }}>
                  + Add Line
                </button>
              </div>
              {extraLines.length > 0 && (
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  {extraLines.map((line, i) => (
                    <div key={i} style={{ display: "grid", gridTemplateColumns: "1fr 130px 32px", gap: 6, alignItems: "center" }}>
                      <input
                        value={line.description}
                        onChange={e => setExtraLines(ls => ls.map((l, j) => j === i ? { ...l, description: e.target.value } : l))}
                        placeholder="e.g. Storage Fee, Gate Fee…"
                        style={{ background: "var(--bg-panel)", border: "1px solid var(--border)", borderRadius: 6, padding: "6px 10px", color: "var(--text-primary)", fontSize: 13, boxSizing: "border-box" }} />
                      <input
                        type="number" min="0" step="0.01"
                        value={line.amount}
                        onChange={e => setExtraLines(ls => ls.map((l, j) => j === i ? { ...l, amount: e.target.value } : l))}
                        placeholder="0.00"
                        style={{ background: "var(--bg-panel)", border: "1px solid var(--border)", borderRadius: 6, padding: "6px 10px", color: "#34d399", fontSize: 13, fontWeight: 600, boxSizing: "border-box" }} />
                      <button
                        onClick={() => setExtraLines(ls => ls.filter((_, j) => j !== i))}
                        style={{ background: "none", border: "none", color: "#f87171", cursor: "pointer", fontSize: 16, padding: 0 }}>✕</button>
                    </div>
                  ))}
                  <div style={{ textAlign: "right", fontSize: 12, color: "var(--text-secondary)", marginTop: 2 }}>
                    Total incl. extras: <strong style={{ color: "#34d399" }}>
                      ${(Number(manualForm.amount || 0) + extraLines.reduce((s, l) => s + Number(l.amount || 0), 0)).toFixed(2)}
                    </strong>
                  </div>
                </div>
              )}
            </div>

            {/* Attached file */}
            <div style={{ marginBottom: 12 }}>
              <div style={{ fontSize: 11, color: "var(--text-secondary)", marginBottom: 4 }}>Bill Document (optional)</div>
              {manualFile ? (
                <div style={{ display: "flex", alignItems: "center", gap: 10, background: "var(--bg-panel)", borderRadius: 6, padding: "6px 12px" }}>
                  <span style={{ fontSize: 13, color: "#34d399" }}>📄 {manualFile.name}</span>
                  <button onClick={() => setManualFile(null)} style={{ background: "none", border: "none", color: "#f87171", cursor: "pointer", fontSize: 12 }}>✕ Remove</button>
                </div>
              ) : (
                <label style={{ display: "inline-flex", alignItems: "center", gap: 6, background: "var(--bg-panel)", border: "1px dashed var(--border)", borderRadius: 6, padding: "6px 14px", cursor: "pointer", fontSize: 12, color: "var(--text-secondary)" }}>
                  📎 Attach bill PDF / image
                  <input type="file" accept=".pdf,image/*" style={{ display: "none" }} onChange={e => { if (e.target.files[0]) setManualFile(e.target.files[0]); }} />
                </label>
              )}
            </div>
            {manualMsg && <div style={{ marginBottom: 10, fontSize: 13, color: manualMsg.startsWith("✅") ? "#34d399" : "#f87171" }}>{manualMsg}</div>}
            <button onClick={submitManualBill} disabled={manualSaving || !manualForm.vendor || !manualForm.amount}
              style={{ background: manualForm.vendor && manualForm.amount ? "#059669" : "var(--border)", color: "#fff", border: "none", borderRadius: 8, padding: "9px 20px", fontSize: 13, fontWeight: 600, cursor: "pointer" }}>
              {manualSaving ? "Saving…" : "✅ Add Expense"}
            </button>
          </div>
        )}

        {/* ── Sallaum results ── */}
        {(sallaumMsg || (sallaumParsed && sallaumRows.length > 0)) && (
          <div style={{ marginTop: 20, paddingTop: 20, borderTop: "1px solid var(--border)" }}>
            <div style={{ fontSize: 13, fontWeight: 700, color: "#60a5fa", marginBottom: 10 }}>🚢 Sallaum Results</div>
            {sallaumMsg && <div style={{ marginBottom: 10, fontSize: 13, color: sallaumMsg.startsWith("✅") ? "#34d399" : sallaumMsg.startsWith("❌") ? "#f87171" : "var(--warning)" }}>
              {sallaumMsg}
              {sallaumMsg.startsWith("✅") && (
                <a href="/to-invoice" style={{ marginLeft: 10, fontWeight: 700, color: "#2563eb" }}>→ Invoice these cars (To Invoice)</a>
              )}
            </div>}
            {sallaumParsed && sallaumRows.length > 0 && (
              <>
                <div style={{ fontSize: 12, color: "var(--text-secondary)", marginBottom: 10, display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                  <span>
                    Invoice <strong style={{ color: "var(--text-primary)" }}>{sallaumParsed.invoiceNumber}</strong>
                    {" · "}{sallaumParsed.vessel} · Voyage {sallaumParsed.voyage}
                    {" · "}{sallaumParsed.pol} → {sallaumParsed.pod} · {sallaumParsed.invoiceDate}
                  </span>
                  <span style={{ background: "var(--bg-panel)", border: "1px solid var(--border)", borderRadius: 8, padding: "4px 14px", fontSize: 13, fontWeight: 700, color: "#34d399", whiteSpace: "nowrap" }}>
                    Invoice Total: ${sallaumRows.reduce((s, r) => s + (r.total || 0), 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    <span style={{ color: "var(--text-muted)", fontWeight: 400, fontSize: 11, marginLeft: 8 }}>
                      ({sallaumRows.filter(r => !r.skip).length} of {sallaumRows.length} selected)
                    </span>
                  </span>
                </div>
                <div style={{ overflowX: "auto" }}>
                  <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
                    <thead><tr>{["✓","VIN","Vehicle","Booking","Order Ref","Customer","Amount","Charges","Status"].map(h => <th key={h} style={{ padding:"8px 12px", textAlign:"left", color:"var(--text-muted)", fontSize:11, fontWeight:600, borderBottom:"1px solid var(--border)", whiteSpace:"nowrap" }}>{h}</th>)}</tr></thead>
                    <tbody>
                      {sallaumRows.map((row, i) => (
                        <tr key={row.vin} style={{ opacity: row.skip ? 0.4 : 1 }}>
                          <td style={{ padding:"8px 12px", borderBottom:"1px solid var(--border-muted)" }}><input type="checkbox" checked={!row.skip} onChange={e => setSallaumRows(rs => rs.map((r,j) => j===i?{...r,skip:!e.target.checked}:r))} /></td>
                          <td style={{ padding:"8px 12px", borderBottom:"1px solid var(--border-muted)", fontFamily:"monospace", fontSize:12, color:"#94a3b8" }}>{row.vin}</td>
                          <td style={{ padding:"8px 12px", borderBottom:"1px solid var(--border-muted)", color:"var(--text-primary)" }}>{row.ymm||"—"}</td>
                          <td style={{ padding:"8px 12px", borderBottom:"1px solid var(--border-muted)", fontFamily:"monospace", fontSize:11, color:"var(--text-muted)" }}>{row.bookingRef||"—"}</td>
                          <td style={{ padding:"8px 12px", borderBottom:"1px solid var(--border-muted)" }}>{row.matched?<span style={{color:"#60a5fa",fontWeight:600}}>{row.orderRef}</span>:<input value={row.orderRef} placeholder="Enter ref…" onChange={e=>setSallaumRows(rs=>rs.map((r,j)=>j===i?{...r,orderRef:e.target.value}:r))} style={{background:"var(--bg-elevated)",border:"1px solid var(--warning)",borderRadius:6,padding:"3px 8px",color:"var(--warning)",fontSize:12,width:110}}/>}</td>
                          <td style={{ padding:"8px 12px", borderBottom:"1px solid var(--border-muted)", color:"var(--text-secondary)", fontSize:12 }}>{row.customerName||"—"}</td>
                          <td style={{ padding:"8px 12px", borderBottom:"1px solid var(--border-muted)", color:"#34d399", fontWeight:600 }}>${row.total.toLocaleString("en-US",{minimumFractionDigits:2,maximumFractionDigits:2})}</td>
                          <td style={{ padding:"8px 12px", borderBottom:"1px solid var(--border-muted)", fontSize:11 }}>
                            <div style={{ display:"flex", flexDirection:"column", gap:2 }}>
                              {row.freight>0 && <span style={{color:"var(--text-muted)"}}>Freight ${row.freight?.toFixed(2)}</span>}
                              {row.baf>0     && <span style={{color:"var(--text-muted)"}}>BAF ${row.baf?.toFixed(2)}</span>}
                              {row.thc>0     && <span style={{color:"var(--warning)",fontWeight:600}}>⚠ THC ${row.thc?.toFixed(2)}</span>}
                              {row.storage>0 && <span style={{color:"var(--warning)",fontWeight:600}}>⚠ Storage ${row.storage?.toFixed(2)}</span>}
                              {row.other>0   && <span style={{color:"var(--warning)",fontWeight:600}}>⚠ Other ${row.other?.toFixed(2)}</span>}
                            </div>
                          </td>
                          <td style={{ padding:"8px 12px", borderBottom:"1px solid var(--border-muted)" }}>
                            {row.duplicate
                              ? <span style={{color:"#f87171",fontSize:12}}>🔁 Already expensed</span>
                              : row.matched
                                ? <span style={{color:"#34d399",fontSize:12}}>✅ Matched</span>
                                : <span style={{color:"var(--warning)",fontSize:12}}>⚠ No match</span>}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div style={{ marginTop:14, display:"flex", alignItems:"center", gap:16 }}>
                  <button onClick={applySallaumBill} disabled={sallaumLoading} style={{ background:"#059669", color:"#fff", border:"none", borderRadius:8, padding:"10px 20px", fontSize:14, fontWeight:600, cursor:"pointer" }}>
                    {sallaumLoading?"Applying…":`✅ Create ${sallaumRows.filter(r=>!r.skip).length} Expenses`}
                  </button>
                  {sallaumRows.filter(r=>!r.matched&&!r.orderRef).length>0&&<span style={{fontSize:12,color:"var(--text-muted)"}}>{sallaumRows.filter(r=>!r.matched&&!r.orderRef).length} without order ref — will save unlinked</span>}
                </div>
              </>
            )}
          </div>
        )}

        {/* ── ACL results ── */}
        {(aclMsg || aclRows.length > 0) && (
          <div id="acl-section" style={{ marginTop: 20, paddingTop: 20, borderTop: "1px solid var(--border)" }}>
            <div style={{ fontSize: 13, fontWeight: 700, color: "#8b5cf6", marginBottom: 10 }}>⚓ ACL / Grimaldi Results</div>
            {aclMsg && <div style={{ marginBottom: 10, fontSize: 13, color: aclMsg.startsWith("✅") ? "#34d399" : aclMsg.startsWith("❌") ? "#f87171" : "var(--warning)" }}>
              {aclMsg}
              {aclMsg.startsWith("✅") && (
                <a href="/to-invoice" style={{ marginLeft: 10, fontWeight: 700, color: "#2563eb" }}>→ Invoice these cars (To Invoice)</a>
              )}
            </div>}
            {aclRows.length > 0 && (
              <>
                <div style={{ overflowX: "auto" }}>
                  <table style={{ width:"100%", borderCollapse:"collapse", fontSize:13 }}>
                    <thead><tr>{["✓","File","VIN","Vehicle","Vessel / Voyage","POD","Order Ref","Amount","Notes","Status"].map(h=><th key={h} style={{padding:"8px 10px",textAlign:"left",color:"var(--text-muted)",fontSize:11,fontWeight:600,borderBottom:"1px solid var(--border)",whiteSpace:"nowrap"}}>{h}</th>)}</tr></thead>
                    <tbody>
                      {aclRows.map((row,i)=>(
                        <tr key={i} style={{opacity:row.skip?0.4:1}}>
                          <td style={{padding:"8px 10px",borderBottom:"1px solid var(--border-muted)"}}><input type="checkbox" checked={!row.skip} onChange={e=>setAclRows(rs=>rs.map((r,j)=>j===i?{...r,skip:!e.target.checked}:r))}/></td>
                          <td style={{padding:"8px 10px",borderBottom:"1px solid var(--border-muted)",color:"var(--text-muted)",fontSize:11,maxWidth:110,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{row.fileName}</td>
                          <td style={{padding:"8px 10px",borderBottom:"1px solid var(--border-muted)",fontFamily:"monospace",fontSize:12,color:"#94a3b8"}}>{row.vin||"—"}</td>
                          <td style={{padding:"8px 10px",borderBottom:"1px solid var(--border-muted)",color:"var(--text-primary)",whiteSpace:"nowrap"}}>{row.ymm||"—"}</td>
                          <td style={{padding:"8px 10px",borderBottom:"1px solid var(--border-muted)",color:"var(--text-secondary)",fontSize:12,whiteSpace:"nowrap"}}>{[row.vessel,row.voyage].filter(Boolean).join(" / ")||"—"}</td>
                          <td style={{padding:"8px 10px",borderBottom:"1px solid var(--border-muted)",color:"var(--text-secondary)",fontSize:11,whiteSpace:"nowrap"}}>{row.pod||"—"}</td>
                          <td style={{padding:"8px 10px",borderBottom:"1px solid var(--border-muted)"}}>{row.matched?<span style={{color:"#60a5fa",fontWeight:600}}>{row.orderRef}</span>:<input value={row.orderRef} placeholder="Enter ref…" onChange={e=>setAclRows(rs=>rs.map((r,j)=>j===i?{...r,orderRef:e.target.value}:r))} style={{background:"var(--bg-elevated)",border:"1px solid var(--warning)",borderRadius:6,padding:"3px 8px",color:"var(--warning)",fontSize:12,width:100}}/>}</td>
                          <td style={{padding:"8px 10px",borderBottom:"1px solid var(--border-muted)"}}><input type="number" value={row.total} min="0" step="0.01" onChange={e=>setAclRows(rs=>rs.map((r,j)=>j===i?{...r,total:parseFloat(e.target.value)||0}:r))} style={{background:"var(--bg-elevated)",border:"1px solid var(--border)",borderRadius:6,padding:"3px 8px",color:"#34d399",fontSize:13,width:80,fontWeight:600}}/></td>
                          <td style={{padding:"8px 10px",borderBottom:"1px solid var(--border-muted)"}}><input value={row.notes} placeholder="misc charges…" onChange={e=>setAclRows(rs=>rs.map((r,j)=>j===i?{...r,notes:e.target.value}:r))} style={{background:"var(--bg-elevated)",border:"1px solid var(--border)",borderRadius:6,padding:"3px 8px",color:"var(--text-primary)",fontSize:12,width:140}}/></td>
                          <td style={{padding:"8px 10px",borderBottom:"1px solid var(--border-muted)"}}>{row.error?<span style={{color:"#f87171",fontSize:11}}>❌ Error</span>:row.matched?<span style={{color:"#34d399",fontSize:12}}>✅ Matched</span>:<span style={{color:"var(--warning)",fontSize:12}}>⚠ No match</span>}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div style={{marginTop:14,display:"flex",alignItems:"center",gap:16}}>
                  <button onClick={applyAclBills} disabled={aclLoading} style={{background:"#059669",color:"#fff",border:"none",borderRadius:8,padding:"10px 20px",fontSize:14,fontWeight:600,cursor:"pointer"}}>
                    {aclLoading?"Applying…":`✅ Create ${aclRows.filter(r=>!r.skip&&(r.matched||r.orderRef)).length} Expenses`}
                  </button>
                  {aclRows.filter(r=>!r.matched&&!r.error).length>0&&<span style={{fontSize:12,color:"var(--text-muted)"}}>{aclRows.filter(r=>!r.matched).length} unmatched — enter ref or uncheck to skip</span>}
                </div>
              </>
            )}
          </div>
        )}

        {/* ── Dispatch results ── */}
        {(dispatchMsg || dispatchRows.length > 0) && (
          <div id="dispatch-section" style={{ marginTop: 20, paddingTop: 20, borderTop: "1px solid var(--border)" }}>
            <div style={{ fontSize: 13, fontWeight: 700, color: "#f59e0b", marginBottom: 10 }}>🚛 Dispatch Results</div>
            {dispatchMsg && <div style={{ marginBottom: 10, fontSize: 13, color: dispatchMsg.startsWith("✅") ? "#34d399" : dispatchMsg.startsWith("❌") ? "#f87171" : "var(--warning)" }}>{dispatchMsg}</div>}
            {dispatchRows.length > 0 && (
              <>
                {(() => { const showDispatchFile = dispatchRows.some(r => r.fileName); return (
                <div style={{ overflowX: "auto" }}>
                  <table style={{ width:"100%", borderCollapse:"collapse", fontSize:13 }}>
                    <thead><tr>{["✓","🚚 To Pay",...(showDispatchFile?["File"]:[]),"Load #","VIN","Vehicle","Carrier","Pickup","Order Ref","Amount","Notes","Status"].map(h=><th key={h} style={{padding:"6px 7px",textAlign:"left",color:"var(--text-muted)",fontSize:11,fontWeight:600,borderBottom:"1px solid var(--border)",whiteSpace:"nowrap"}}>{h}</th>)}</tr></thead>
                    <tbody>
                      {dispatchRows.map((row,i)=>(
                        <React.Fragment key={i}>
                        <tr style={{opacity:row.skip?0.4:1}}>
                          <td style={{padding:"6px 7px",borderBottom:"1px solid var(--border-muted)"}}><input type="checkbox" checked={!row.skip} onChange={e=>setDispatchRows(rs=>rs.map((r,j)=>j===i?{...r,skip:!e.target.checked}:r))}/></td>
                          <td style={{padding:"6px 7px",borderBottom:"1px solid var(--border-muted)",whiteSpace:"nowrap"}} title="Ticked on the Vendors to Pay list until it's paid">
                            <label style={{display:"flex",alignItems:"center",justifyContent:"center",cursor:"pointer"}}>
                              <input type="checkbox" checked={row.toPay !== false} onChange={e=>setDispatchRows(rs=>rs.map((r,j)=>j===i?{...r,toPay:e.target.checked}:r))}/>
                            </label>
                          </td>
                          {showDispatchFile && <td style={{padding:"6px 7px",borderBottom:"1px solid var(--border-muted)",color:"var(--text-muted)",fontSize:11,maxWidth:100,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{row.fileName}</td>}
                          <td style={{padding:"6px 7px",borderBottom:"1px solid var(--border-muted)",color:"#a78bfa",fontWeight:600,fontSize:12,maxWidth:110,overflowWrap:"anywhere"}}>{row.loadId||"—"}</td>
                          <td style={{padding:"6px 7px",borderBottom:"1px solid var(--border-muted)",fontFamily:"monospace",fontSize:11,color:"#94a3b8"}}>{row.vin||"—"}</td>
                          <td style={{padding:"6px 7px",borderBottom:"1px solid var(--border-muted)",color:"var(--text-primary)",fontSize:12,maxWidth:150}}>{row.ymm||"—"}</td>
                          <td style={{padding:"6px 7px",borderBottom:"1px solid var(--border-muted)",color:"var(--text-secondary)",fontSize:12,whiteSpace:"nowrap"}}>{row.carrier||"—"}
                            {row.carrier && carrierBank[row.carrier.trim()] && (() => {
                              const b = carrierBank[row.carrier.trim()];
                              return (
                                <div title={b.vendor ? `Vendor: ${b.vendor}${b.bankName ? ` · ${b.bankName}` : ""}` : "No vendor record for this carrier yet"}
                                  style={{ fontSize:11, marginTop:2, fontFamily:"monospace", color: b.last4 ? "#16a34a" : "var(--warning)" }}>
                                  acc# {b.last4 ? `••${b.last4}` : "—"}
                                </div>
                              );
                            })()}
                          </td>
                          <td style={{padding:"6px 7px",borderBottom:"1px solid var(--border-muted)",color:"var(--text-secondary)",fontSize:11,maxWidth:150}}>{row.origin||"—"}</td>
                          <td style={{padding:"6px 7px",borderBottom:"1px solid var(--border-muted)"}}>{row.matched?<span style={{color:"#60a5fa",fontWeight:600}}>{row.orderRef}</span>:<input value={row.orderRef} placeholder="Enter ref…" onChange={e=>setDispatchRows(rs=>rs.map((r,j)=>j===i?{...r,orderRef:e.target.value}:r))} style={{background:"var(--bg-elevated)",border:"1px solid var(--warning)",borderRadius:6,padding:"3px 8px",color:"var(--warning)",fontSize:12,width:100}}/>}</td>
                          <td style={{padding:"6px 7px",borderBottom:"1px solid var(--border-muted)"}}><input type="number" value={row.total} min="0" step="0.01" onChange={e=>setDispatchRows(rs=>rs.map((r,j)=>j===i?{...r,total:parseFloat(e.target.value)||0}:r))} style={{background:"var(--bg-elevated)",border:"1px solid var(--border)",borderRadius:6,padding:"3px 8px",color:"#34d399",fontSize:13,width:80,fontWeight:600}}/></td>
                          <td style={{padding:"6px 7px",borderBottom:"1px solid var(--border-muted)"}}><input value={row.notes} placeholder="misc charges…" onChange={e=>setDispatchRows(rs=>rs.map((r,j)=>j===i?{...r,notes:e.target.value}:r))} style={{background:"var(--bg-elevated)",border:"1px solid var(--border)",borderRadius:6,padding:"3px 8px",color:"var(--text-primary)",fontSize:12,width:100}}/></td>
                          <td style={{padding:"6px 7px",borderBottom:"1px solid var(--border-muted)"}}>
                            {row.error?<span style={{color:"#f87171",fontSize:11}}>❌ Error</span>:row.matched?<span style={{color:"#34d399",fontSize:12}}>✅ Matched</span>:<span style={{color:"var(--warning)",fontSize:12}}>⚠ No match</span>}
                            <button onClick={()=>setDispatchRows(rs=>rs.map((r,j)=>j===i?{...r,lineItems:[...(r.lineItems||[]),{description:"",amount:""}]}:r))}
                              style={{display:"block",marginTop:3,fontSize:10,padding:"1px 7px",borderRadius:5,border:"1px solid var(--border)",background:"none",color:"#34d399",cursor:"pointer"}}>
                              + Extra
                            </button>
                          </td>
                        </tr>
                        {(row.lineItems||[]).map((li,li_i)=>(
                          <tr key={`li-${i}-${li_i}`} style={{background:"var(--bg-base)",opacity:row.skip?0.4:1}}>
                            <td colSpan={showDispatchFile ? 9 : 8}></td>
                            <td style={{padding:"4px 8px"}} colSpan={1}>
                              <input value={li.description} placeholder="Extra charge description…"
                                onChange={e=>setDispatchRows(rs=>rs.map((r,j)=>j!==i?r:{...r,lineItems:r.lineItems.map((l,k)=>k===li_i?{...l,description:e.target.value}:l)}))}
                                style={{background:"var(--bg-elevated)",border:"1px solid var(--border)",borderRadius:6,padding:"3px 8px",color:"var(--text-primary)",fontSize:12,width:"100%"}}/>
                            </td>
                            <td style={{padding:"4px 8px"}}>
                              <input type="number" value={li.amount} min="0" step="0.01" placeholder="0.00"
                                onChange={e=>setDispatchRows(rs=>rs.map((r,j)=>j!==i?r:{...r,lineItems:r.lineItems.map((l,k)=>k===li_i?{...l,amount:e.target.value}:l)}))}
                                style={{background:"var(--bg-elevated)",border:"1px solid var(--border)",borderRadius:6,padding:"3px 8px",color:"#34d399",fontSize:12,width:80,fontWeight:600}}/>
                            </td>
                            <td style={{padding:"4px 8px"}}>
                              <button onClick={()=>setDispatchRows(rs=>rs.map((r,j)=>j!==i?r:{...r,lineItems:r.lineItems.filter((_,k)=>k!==li_i)}))}
                                style={{background:"none",border:"none",color:"#f87171",cursor:"pointer",fontSize:14}}>✕</button>
                            </td>
                          </tr>
                        ))}
                        </React.Fragment>
                      ))}
                    </tbody>
                  </table>
                </div>
                ); })()}
                <div style={{marginTop:14,display:"flex",alignItems:"center",gap:16}}>
                  <button onClick={applyDispatchBills} disabled={dispatchLoading} style={{background:"#059669",color:"#fff",border:"none",borderRadius:8,padding:"10px 20px",fontSize:14,fontWeight:600,cursor:"pointer"}}>
                    {dispatchLoading?"Applying…":`✅ Create ${dispatchRows.filter(r=>!r.skip&&!r.error).length} Expenses`}
                  </button>
                  {dispatchRows.filter(r=>!r.matched&&!r.error).length>0&&<span style={{fontSize:12,color:"var(--text-muted)"}}>{dispatchRows.filter(r=>!r.matched).length} unmatched — enter ref or uncheck to skip</span>}
                </div>
              </>
            )}
          </div>
        )}

        {/* ── Container results ── */}
        {(containerMsg || containerResults.length > 0) && (
          <div style={{ marginTop: 20, paddingTop: 20, borderTop: "1px solid var(--border)" }}>
            <div style={{ fontSize: 13, fontWeight: 700, color: "#ec4899", marginBottom: 10 }}>📦 Container Results</div>
            {containerMsg && <div style={{ marginBottom: 10, fontSize: 13, color: containerMsg.startsWith("✅") ? "#34d399" : containerMsg.startsWith("❌") ? "#f87171" : "var(--warning)" }}>{containerMsg}</div>}
            {containerResults.map((inv, ii) => (
              <div key={ii} style={{ marginBottom: 20 }}>
                <div style={{ fontSize: 12, color: "var(--text-secondary)", marginBottom: 10 }}>
                  Invoice <strong style={{ color: "var(--text-primary)" }}>{inv.invoiceNumber}</strong>
                  {inv.container && <> · Container <strong style={{ color: "var(--text-primary)" }}>{inv.container}</strong></>}
                  {inv.booking && <> · Booking {inv.booking}</>}
                  {" · "}{inv.vendor} · <strong style={{ color: "#34d399" }}>${inv.total?.toLocaleString("en-US", { minimumFractionDigits: 2 })}</strong> ÷ {inv.rows?.length} VINs = <strong style={{ color: "#34d399" }}>${(inv.rows?.[0]?.total || 0).toLocaleString("en-US", { minimumFractionDigits: 2 })}</strong> each
                </div>
                {inv.error ? <div style={{ color: "#f87171", fontSize: 13 }}>❌ {inv.error}</div> : (
                  <div style={{ overflowX: "auto" }}>
                    <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
                      <thead><tr>{["✓","VIN","Vehicle","Booking #","Order Ref","Customer","Amount","Status",""].map(h => <th key={h} style={{ padding:"8px 10px", textAlign:"left", color:"var(--text-muted)", fontSize:11, fontWeight:600, borderBottom:"1px solid var(--border)", whiteSpace:"nowrap" }}>{h}</th>)}</tr></thead>
                      <tbody>
                        {inv.rows?.map((row, i) => (
                          <tr key={i} style={{ opacity: row.skip ? 0.4 : 1 }}>
                            <td style={{ padding:"8px 10px", borderBottom:"1px solid var(--border-muted)" }}><input type="checkbox" checked={!row.skip} onChange={e => setContainerResults(rs => rs.map((r, ri) => ri !== ii ? r : { ...r, rows: r.rows.map((rr, j) => j === i ? { ...rr, skip: !e.target.checked } : rr) }))}/></td>
                            <td style={{ padding:"8px 10px", borderBottom:"1px solid var(--border-muted)", fontFamily:"monospace", fontSize:12, color:"#94a3b8" }}>
                              {row.manual
                                ? <input value={row.vin} placeholder="Enter VIN…"
                                    onChange={e => setContainerResults(rs => rs.map((r, ri) => ri !== ii ? r : { ...r, rows: r.rows.map((rr, j) => j === i ? { ...rr, vin: e.target.value } : rr) }))}
                                    style={{ background:"var(--bg-elevated)", border:"1px solid var(--border)", borderRadius:6, padding:"3px 8px", color:"#94a3b8", fontSize:12, width:160, fontFamily:"monospace" }}/>
                                : row.vin}
                            </td>
                            <td style={{ padding:"8px 10px", borderBottom:"1px solid var(--border-muted)", color:"var(--text-primary)", whiteSpace:"nowrap" }}>{row.ymm || "—"}</td>
                            <td style={{ padding:"8px 10px", borderBottom:"1px solid var(--border-muted)", color:"#a78bfa", fontWeight:600, fontSize:12 }}>{inv.booking || "—"}</td>
                            <td style={{ padding:"8px 10px", borderBottom:"1px solid var(--border-muted)" }}>
                              {row.matched ? <span style={{ color:"#60a5fa", fontWeight:600 }}>{row.orderRef}</span>
                                : <input value={row.orderRef} placeholder="Enter ref…"
                                    onChange={e => setContainerResults(rs => rs.map((r, ri) => ri !== ii ? r : { ...r, rows: r.rows.map((rr, j) => j === i ? { ...rr, orderRef: e.target.value, matched: false } : rr) }))}
                                    style={{ background:"var(--bg-elevated)", border:"1px solid var(--warning)", borderRadius:6, padding:"3px 8px", color:"var(--warning)", fontSize:12, width:100 }}/>}
                            </td>
                            <td style={{ padding:"8px 10px", borderBottom:"1px solid var(--border-muted)", color:"var(--text-secondary)", fontSize:12 }}>{row.customerName || "—"}</td>
                            <td style={{ padding:"8px 10px", borderBottom:"1px solid var(--border-muted)" }}>
                              <input type="number" value={row.total} min="0" step="0.01"
                                onChange={e => setContainerResults(rs => rs.map((r, ri) => ri !== ii ? r : { ...r, rows: r.rows.map((rr, j) => j === i ? { ...rr, total: parseFloat(e.target.value)||0 } : rr) }))}
                                style={{ background:"var(--bg-elevated)", border:"1px solid var(--border)", borderRadius:6, padding:"3px 8px", color:"#34d399", fontSize:13, width:80, fontWeight:600 }}/>
                            </td>
                            <td style={{ padding:"8px 10px", borderBottom:"1px solid var(--border-muted)" }}>
                              {row.duplicate ? <span style={{ color:"#94a3b8", fontSize:12 }}>Already Created</span>
                                : row.matched && row.fromLoad ? <span title="Not printed on the invoice: added because it's in the same container load (booking / container)" style={{ color:"#a78bfa", fontSize:12, fontWeight:600 }}>📦 From load (not on invoice)</span>
                                : row.matched ? <span style={{ color:"#34d399", fontSize:12 }}>✅ Matched</span>
                                : <span style={{ color:"var(--warning)", fontSize:12 }}>⚠ No match</span>}
                            </td>
                            <td style={{ padding:"4px 6px", borderBottom:"1px solid var(--border-muted)" }}>
                              {row.manual && (
                                <button onClick={() => setContainerResults(rs => rs.map((r, ri) => ri !== ii ? r : { ...r, rows: r.rows.filter((_, j) => j !== i) }))}
                                  style={{ background:"none", border:"none", color:"#f87171", cursor:"pointer", fontSize:14, padding:"2px 4px" }}>✕</button>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    <button
                      onClick={() => setContainerResults(rs => rs.map((r, ri) => ri !== ii ? r : {
                        ...r,
                        rows: [...(r.rows||[]), { vin:"", ymm:"", orderRef:"", customerName:"", total: r.rows?.[0]?.total || 0, matched:false, skip:false, manual:true }]
                      }))}
                      style={{ marginTop:8, background:"none", border:"1px dashed var(--border)", borderRadius:6, padding:"4px 12px", color:"var(--text-muted)", fontSize:12, cursor:"pointer" }}>
                      + Add Missing VIN
                    </button>
                  </div>
                )}
              </div>
            ))}
            {containerResults.length > 0 && (
              <div style={{ marginTop: 14, display: "flex", alignItems: "center", gap: 16 }}>
                <button onClick={applyContainerBills} disabled={containerLoading}
                  style={{ background: "#059669", color: "#fff", border: "none", borderRadius: 8, padding: "10px 20px", fontSize: 14, fontWeight: 600, cursor: "pointer" }}>
                  {containerLoading ? "Applying…" : `✅ Create ${containerResults.flatMap(r => r.rows||[]).filter(r => !r.skip).length} Expenses`}
                </button>
              </div>
            )}
          </div>
        )}

        {/* ── Misc / Other results ── */}
        {(miscMsg || miscResults.length > 0) && (
          <div style={{ marginTop: 20, paddingTop: 20, borderTop: "1px solid var(--border)" }}>
            <div style={{ fontSize: 13, fontWeight: 700, color: "#10b981", marginBottom: 10 }}>📋 Other / Misc Results</div>
            {miscMsg && <div style={{ marginBottom: 10, fontSize: 13, color: miscMsg.startsWith("✅") ? "#34d399" : miscMsg.startsWith("❌") ? "#f87171" : "var(--warning)" }}>{miscMsg}</div>}
            {miscResults.length > 0 && (
              <>
                <div style={{ overflowX: "auto" }}>
                  <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
                    <thead><tr>{["✓","File","Vendor","Invoice #","VIN","Category","Order Ref","Amount","Notes","Status"].map(h=><th key={h} style={{padding:"8px 10px",textAlign:"left",color:"var(--text-muted)",fontSize:11,fontWeight:600,borderBottom:"1px solid var(--border)",whiteSpace:"nowrap"}}>{h}</th>)}</tr></thead>
                    <tbody>
                      {miscResults.map((row, i) => (
                        <tr key={i} style={{ opacity: row.skip ? 0.4 : 1 }}>
                          <td style={{padding:"8px 10px",borderBottom:"1px solid var(--border-muted)"}}><input type="checkbox" checked={!row.skip} onChange={e=>setMiscResults(rs=>rs.map((r,j)=>j===i?{...r,skip:!e.target.checked}:r))}/></td>
                          <td style={{padding:"8px 10px",borderBottom:"1px solid var(--border-muted)",color:"var(--text-muted)",fontSize:11,maxWidth:100,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{row.fileName}</td>
                          <td style={{padding:"8px 10px",borderBottom:"1px solid var(--border-muted)",color:"var(--text-primary)",whiteSpace:"nowrap"}}>{row.vendor||"—"}</td>
                          <td style={{padding:"8px 10px",borderBottom:"1px solid var(--border-muted)",color:"#a78bfa",fontSize:12}}>{row.invoiceNumber||"—"}</td>
                          <td style={{padding:"8px 10px",borderBottom:"1px solid var(--border-muted)",fontFamily:"monospace",fontSize:11,color:"#94a3b8"}}>{row.vin||"—"}</td>
                          <td style={{padding:"8px 10px",borderBottom:"1px solid var(--border-muted)"}}>
                            <select value={row.category||"Port / Terminal Fees"} onChange={e=>setMiscResults(rs=>rs.map((r,j)=>j===i?{...r,category:e.target.value}:r))}
                              style={{background:"var(--bg-elevated)",border:"1px solid var(--border)",borderRadius:6,padding:"3px 8px",color:"var(--text-primary)",fontSize:11}}>
                              {CATEGORIES.map(c=><option key={c} value={c}>{c}</option>)}
                            </select>
                          </td>
                          <td style={{padding:"8px 10px",borderBottom:"1px solid var(--border-muted)"}}>
                            {row.matched
                              ? <span style={{color:"#60a5fa",fontWeight:600}}>{row.orderRef}</span>
                              : <input value={row.orderRef} placeholder="Enter ref…" onChange={e=>setMiscResults(rs=>rs.map((r,j)=>j===i?{...r,orderRef:e.target.value}:r))}
                                  style={{background:"var(--bg-elevated)",border:"1px solid var(--warning)",borderRadius:6,padding:"3px 8px",color:"var(--warning)",fontSize:12,width:100}}/>}
                          </td>
                          <td style={{padding:"8px 10px",borderBottom:"1px solid var(--border-muted)"}}>
                            <input type="number" value={row.total} min="0" step="0.01" onChange={e=>setMiscResults(rs=>rs.map((r,j)=>j===i?{...r,total:parseFloat(e.target.value)||0}:r))}
                              style={{background:"var(--bg-elevated)",border:"1px solid var(--border)",borderRadius:6,padding:"3px 8px",color:"#34d399",fontSize:13,width:80,fontWeight:600}}/>
                          </td>
                          <td style={{padding:"8px 10px",borderBottom:"1px solid var(--border-muted)"}}>
                            <input value={row.notes} placeholder="notes…" onChange={e=>setMiscResults(rs=>rs.map((r,j)=>j===i?{...r,notes:e.target.value}:r))}
                              style={{background:"var(--bg-elevated)",border:"1px solid var(--border)",borderRadius:6,padding:"3px 8px",color:"var(--text-primary)",fontSize:12,width:130}}/>
                          </td>
                          <td style={{padding:"8px 10px",borderBottom:"1px solid var(--border-muted)"}}>
                            {row.error ? <span style={{color:"#f87171",fontSize:11}}>❌ Error</span>
                              : <div style={{display:"flex",flexDirection:"column",gap:3}}>
                                  <span style={{color:row.matched?"#34d399":"var(--warning)",fontSize:12}}>{row.matched?"✅ Matched":"⚠ No match"}</span>
                                  {row.isPaid && <span style={{color:"#60a5fa",fontSize:11}}>💳 Auto-paid</span>}
                                </div>
                            }
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div style={{marginTop:14,display:"flex",alignItems:"center",gap:16}}>
                  <button onClick={applyMiscBills} disabled={miscLoading}
                    style={{background:"#059669",color:"#fff",border:"none",borderRadius:8,padding:"10px 20px",fontSize:14,fontWeight:600,cursor:"pointer"}}>
                    {miscLoading?"Applying…":`✅ Create ${miscResults.filter(r=>!r.skip&&!r.error).length} Expenses`}
                  </button>
                </div>
              </>
            )}
          </div>
        )}

        {/* ── Payment Proof results ── */}
        {(proofMsg || proofRows.length > 0) && (
          <div style={{ marginTop: 20, paddingTop: 20, borderTop: "1px solid var(--border)" }}>
            <div style={{ fontSize: 13, fontWeight: 700, color: "#06b6d4", marginBottom: 10 }}>🏦 Payment Proof Results</div>
            {proofMsg && <div style={{ marginBottom: 10, fontSize: 13, color: proofMsg.startsWith("✅") ? "#34d399" : proofMsg.startsWith("❌") ? "#f87171" : "var(--warning)" }}>{proofMsg}</div>}

            {/* Release requests all sent (panel closed) — keep the confirmation */}
            {releaseDrafts.length === 0 && releaseMsg && (
              <div style={{ marginBottom: 14, padding: "10px 14px", borderRadius: 10, fontSize: 13, fontWeight: 600,
                border: `1px solid ${releaseMsg.includes("❌") ? "rgba(220,38,38,0.4)" : "rgba(22,163,74,0.4)"}`,
                background: releaseMsg.includes("❌") ? "rgba(220,38,38,0.06)" : "rgba(22,163,74,0.08)",
                color: releaseMsg.startsWith("❌") ? "#dc2626" : "#16a34a" }}>
                📨 {releaseMsg}
              </div>
            )}

            {/* ── Release requests to carriers / container loaders paid in this import ── */}
            {releaseDrafts.length > 0 && (
              <div style={{ marginBottom: 14, border: "1px solid rgba(37,99,235,0.35)", borderRadius: 10, padding: "12px 14px", background: "rgba(37,99,235,0.05)" }}>
                <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", marginBottom: 8 }}>
                  <strong style={{ fontSize: 14 }}>📨 Release requests</strong>
                  <span style={{ fontSize: 12, color: "var(--text-secondary)" }}>Each goes with the bank proof showing only that company's payment.</span>
                  <button onClick={() => setReleaseDrafts([])} style={{ marginLeft: "auto", background: "none", border: "none", color: "var(--text-muted)", cursor: "pointer", fontSize: 12 }}>Dismiss</button>
                </div>
                {releaseDrafts.map((d, i) => (
                  <div key={d.key} style={{ border: "1px solid var(--border)", borderRadius: 8, padding: "10px 12px", marginBottom: 8, background: "var(--bg-panel)", opacity: d.sentOk ? 0.6 : 1 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", fontSize: 13 }}>
                      <input type="checkbox" disabled={!d.to?.length || d.sentOk} checked={!!d.to?.length && d.send !== false && !d.sentOk}
                        onChange={e => setReleaseDrafts(ds => ds.map((x, j) => j === i ? { ...x, send: e.target.checked } : x))} />
                      <strong>{d.company}</strong>
                      <span style={{ color: "var(--text-secondary)" }}>· {d.subject}</span>
                      {d.sentOk && <span style={{ color: "#16a34a", fontWeight: 600 }}>✓ Sent</span>}
                      {releaseProof?.driveId && (
                        <a href={authUrl(`${API}/api/expenses/release-proof?driveId=${encodeURIComponent(releaseProof.driveId)}&payees=${encodeURIComponent((d.payees || []).join("|"))}`)}
                          target="_blank" rel="noreferrer" style={{ marginLeft: "auto", fontSize: 12, color: "#2563eb", fontWeight: 600 }}>View redacted proof</a>
                      )}
                    </div>
                    <div style={{ fontSize: 12, marginTop: 4, color: d.to?.length ? "var(--text-secondary)" : "#dc2626" }}>
                      To: {d.to?.length ? d.to.join(", ") : `no release emails set — add them on the vendor (Vendors → ${d.vendorName} → Edit → Release emails)`}
                    </div>
                    <div style={{ marginTop: 8, padding: "8px 10px", background: "#fff", color: "#222", borderRadius: 6, fontSize: 13, overflowX: "auto" }}
                      dangerouslySetInnerHTML={{ __html: d.html }} />
                  </div>
                ))}
                <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
                  <button onClick={sendReleaseEmails} disabled={releaseSending || !releaseDrafts.some(d => d.to?.length && d.send !== false && !d.sentOk)}
                    style={{ background: "#2563eb", color: "#fff", border: "none", borderRadius: 8, padding: "8px 18px", fontSize: 13, fontWeight: 700, cursor: "pointer",
                      opacity: releaseSending || !releaseDrafts.some(d => d.to?.length && d.send !== false && !d.sentOk) ? 0.5 : 1 }}>
                    {releaseSending ? "Sending…" : `Send ${releaseDrafts.filter(d => d.to?.length && d.send !== false && !d.sentOk).length} release request(s)`}
                  </button>
                  {releaseMsg && <span style={{ fontSize: 13, color: releaseMsg.startsWith("❌") ? "#dc2626" : "#16a34a" }}>{releaseMsg}</span>}
                </div>
              </div>
            )}
            {proofRows.length > 0 && (
              <>
                <div style={{ overflowX: "auto" }}>
                  <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13, tableLayout: "fixed" }}>
                    <colgroup>
                      <col style={{ width: "3%" }} />
                      <col style={{ width: "13%" }} />
                      <col style={{ width: "8%" }} />
                      <col style={{ width: "11%" }} />
                      <col style={{ width: "8%" }} />
                      <col style={{ width: "40%" }} />
                      <col style={{ width: "17%" }} />
                    </colgroup>
                    <thead><tr>{["✓","Payee (Bank)","Order Ref","Note","Amount","Matched Bill(s)","Status"].map(h=><th key={h} style={{padding:"4px 8px",textAlign:"left",color:"var(--text-muted)",fontSize:10,fontWeight:600,borderBottom:"1px solid var(--border)",whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis"}}>{h}</th>)}</tr></thead>
                    <tbody>
                      {proofRows.map((row, i) => (
                        <React.Fragment key={i}>
                        <tr style={{ opacity: row.selected ? 1 : 0.85 }}>
                          <td style={{padding:"3px 8px",borderBottom:"1px solid var(--border-muted)",lineHeight:1.2}}>
                            <input type="checkbox" checked={row.selected} disabled={!row.matchedIds?.length && !row.createBill && !row.splitBills && !row.attachOnly}
                              onChange={e=>setProofRows(rs=>rs.map((r,j)=>j===i?{...r,selected:e.target.checked, ...(e.target.checked?{}:{attachOnly:false})}:r))}/>
                          </td>
                          <td style={{padding:"3px 8px",borderBottom:"1px solid var(--border-muted)",color:"var(--text-primary)",whiteSpace:"nowrap",lineHeight:1.2,overflow:"hidden",textOverflow:"ellipsis"}}>{row.payeeName}</td>
                          <td style={{padding:"3px 8px",borderBottom:"1px solid var(--border-muted)",color:"#60a5fa",fontWeight:600,lineHeight:1.2,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{row.orderRef || "—"}</td>
                          <td style={{padding:"3px 8px",borderBottom:"1px solid var(--border-muted)",color:"var(--text-secondary)",fontSize:11,lineHeight:1.2,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{row.note || "—"}</td>
                          <td style={{padding:"3px 8px",borderBottom:"1px solid var(--border-muted)",color:"#34d399",fontWeight:600,lineHeight:1.2,whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis"}}>${row.amount.toFixed(2)}</td>
                          <td style={{padding:"3px 8px",borderBottom:"1px solid var(--border-muted)",fontSize:11,color:"var(--text-secondary)",lineHeight:1.2,overflow:"hidden"}}>
                            {(() => {
                              const list = row.matchedIds?.length
                                ? row.candidates.filter(c=>row.matchedIds.includes(c._id))
                                : (row.matchType === "already_paid" || row.matchType === "already_paid_mismatch")
                                  ? (row.alreadyPaid || [])
                                  : null;
                              if (list) {
                                if (list.length > 1) {
                                  // Multiple bills (e.g. a split payment) — show each on its own line with its order ref
                                  return (
                                    <div style={{ display:"flex", flexDirection:"column", gap:1, overflow:"hidden" }}>
                                      {list.map(c => (
                                        <div key={c._id} style={{ display:"flex", gap:6, alignItems:"center", minWidth:0 }}>
                                          <span style={{ color:"#60a5fa", fontWeight:600, flexShrink:0 }}>{c.orderRef ? `#${c.orderRef}` : "—"}</span>
                                          <span style={{ color:"var(--text-primary)", overflow:"hidden", textOverflow:"ellipsis", whiteSpace:"nowrap", minWidth:0 }}>{c.description}</span>
                                          <span style={{ color: c.status === "paid" ? "#34d399" : "#f87171", fontSize:10, flexShrink:0 }}>
                                            {c.status === "paid" ? "✓ paid" : "unpaid"}
                                          </span>
                                        </div>
                                      ))}
                                    </div>
                                  );
                                }
                                return <span style={{ display:"block", color:"var(--text-primary)", whiteSpace:"nowrap", overflow:"hidden", textOverflow:"ellipsis" }}>{list.map(c=>c.description).join(", ")}</span>;
                              }
                              if (row.candidates?.length) return (
                                <button onClick={async () => {
                                  // Re-fetch candidates fresh so paidAmount reflects any payments
                                  // made after this bank statement was first parsed
                                  const ids = row.candidates.map(c => c._id).join(",");
                                  let freshCandidates = row.candidates;
                                  try {
                                    const r = await fetch(`${API}/api/expenses/by-ids?ids=${ids}`);
                                    if (r.ok) freshCandidates = await r.json();
                                  } catch {}
                                  setProofRows(rs => rs.map((r,j) => j!==i ? r : {
                                    ...r,
                                    candidates: freshCandidates,
                                    _showCandidates: !r._showCandidates,
                                  }));
                                }}
                                  style={{ background:"none", border:"none", cursor:"pointer", padding:0, textAlign:"left" }}>
                                  <span style={{display:"block",color:"var(--warning)",fontSize:11,textDecoration:"underline dotted"}}>
                                    ⚠ {row.candidates.length} candidate(s) — click to pick
                                  </span>
                                </button>
                              );
                              if (row.createBill) return <span style={{display:"block",color:"#34d399",whiteSpace:"nowrap"}}>Will create new bill</span>;
                              return <span style={{display:"block",color:"#f87171",whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis"}}>No bill on file for #{row.orderRef}</span>;
                            })()}
                          </td>
                          <td style={{padding:"4px 8px",borderBottom:"1px solid var(--border-muted)",lineHeight:1.4}}>
                            {/* ── Status badge ── */}
                            {(() => {
                              const badge = (label, bg, text="#fff") => (
                                <span style={{ display:"inline-block", background:bg, color:text, fontSize:11, fontWeight:700,
                                  borderRadius:6, padding:"3px 9px", letterSpacing:"0.03em", whiteSpace:"nowrap" }}>
                                  {label}
                                </span>
                              );
                              if (row.splitBills)
                                return badge(`✂ Split ×${row.splitBills.length}`, "#7c3aed");
                              if (row.createBill && !row.splitBills)
                                return badge("📝 New Bill", "#0891b2");
                              if (row.matchType === "exact")
                                return badge(row.markPartial ? "✅ Exact → ½ Partial" : "✅ Exact", "#16a34a");
                              if (row.matchType === "combined")
                                return badge(row.markPartial ? "✅ Combined → ½ Partial" : "✅ Combined", "#0d9488");
                              if (row.matchType === "partial")
                                return badge("½ Partial Payment", "#0284c7");
                              if (row.matchType === "already_paid")
                                return badge("✔ Already Paid", "#1d4ed8");
                              if (row.matchType === "already_paid_mismatch")
                                return badge("⚠ Amount Differs", "#b45309");
                              if (row.matchType === "review")
                                return badge("⚠ Review", "#b45309");
                              if (row.matchType === "none")
                                return badge("— No Match", "#6b7280");
                              return null;
                            })()}
                            {row.markPartial && !row.splitBills && (
                              <div style={{color:"#fb923c",fontSize:10,marginTop:2}}>
                                Will record ${row.amount.toFixed(2)} as partial
                              </div>
                            )}
                            {(row.matchType === "already_paid" || row.matchType === "already_paid_mismatch") && (
                              <div style={{ marginTop:3 }}>
                                {row.alreadyPaid?.some(c=>!c.receiptFileName) && (
                                  row.selected
                                    ? <span style={{color:"#34d399",fontSize:10}}>📎 Will attach proof</span>
                                    : <button onClick={() => setProofRows(rs=>rs.map((r,j)=>j===i?{...r,attachOnly:true,selected:true}:r))}
                                        style={{ fontSize:10, color:"#a78bfa", border:"1px solid #a78bfa", borderRadius:5, padding:"2px 7px", background:"rgba(167,139,250,0.12)", cursor:"pointer", fontWeight:600 }}>
                                        📎 Attach Proof
                                      </button>
                                )}
                                {row.alreadyPaid?.length > 0 && row.alreadyPaid.every(c=>c.receiptFileName) && (
                                  <span style={{color:"var(--text-muted)",fontSize:10}}>📎 Receipt on file</span>
                                )}
                              </div>
                            )}
                            {/* ── Action buttons ── */}
                            <div style={{ display:"flex", gap:4, flexWrap:"wrap", marginTop:4 }}>
                              {/* ½ Partial */}
                              {(row.matchedIds?.length > 0 || (row.matchType === "review" && row.candidates?.length > 0)) && !row.splitBills && (
                                <button
                                  onClick={() => setProofRows(rs => rs.map((r,j) => {
                                    if (j !== i) return r;
                                    const toggling = !r.markPartial;
                                    const extraIds = toggling && r.matchType === "review" && !r.matchedIds?.length && r.candidates?.length
                                      ? { matchedIds: [r.candidates[0]._id], selected: true } : {};
                                    return { ...r, markPartial: toggling, ...extraIds };
                                  }))}
                                  style={{ fontSize:10, fontWeight:700, color:"#fff",
                                    border:"none", borderRadius:5, padding:"3px 8px",
                                    background: row.markPartial ? "#ea580c" : "#9333ea",
                                    cursor:"pointer" }}>
                                  {row.markPartial ? "½ Partial ✓" : "½ Partial"}
                                </button>
                              )}
                              {/* 🔍 Pick all unpaid expenses for this vendor */}
                              {!row.createBill && !row.splitBills && (row.matchType === "none" || row.matchType === "review") &&
                               (/acl|grimaldi/i.test(row.payeeName || "") || /savannah|e-?z\s*cargo|i-?ship|cedars/i.test(row.payeeName || "")) && (
                                <button onClick={async () => {
                                  try {
                                    const isAcl = /acl|grimaldi/i.test(row.payeeName || "");
                                    const vendorQ = encodeURIComponent(isAcl ? "ACL" : row.payeeName.replace(/-/g, "").replace(/\s+/g, " ").trim().split(" ").slice(0,2).join(" "));
                                    const catQ    = encodeURIComponent(isAcl ? "Ocean Freight" : "Loaders & Warehouses");
                                    const r = await fetch(`${API}/api/expenses?category=${catQ}&vendor=${vendorQ}`);
                                    if (!r.ok) return;
                                    const all = await r.json();
                                    const unpaid = all.filter(e => e.status !== "paid");
                                    setProofRows(rs => rs.map((r2, j) => j !== i ? r2 : {
                                      ...r2,
                                      candidates: unpaid,
                                      _pickedCandidates: row._pickedCandidates || [],
                                      _showCandidates: true,
                                      matchType: "review",
                                    }));
                                  } catch(e) { console.error(e); }
                                }}
                                  style={{ fontSize:10, fontWeight:700, color:"#fff", border:"none", borderRadius:5, padding:"3px 8px", background:"#7c3aed", cursor:"pointer" }}>
                                  🔍 {/acl|grimaldi/i.test(row.payeeName||"") ? "Pick ACL Invoices" : "Pick Invoices"}
                                </button>
                              )}
                              {/* + Create Bill */}
                              {!row.createBill && !row.splitBills && (row.matchType === "none" || row.matchType === "review") && (
                                <button onClick={() => setProofRows(rs => rs.map((r,j) => j===i ? { ...r, createBill: true, newCategory: autoCategoryFromVendor(r.payeeName) || "Port / Terminal Fees", newDescription: r.note && r.note !== r.payeeName ? r.note : "" } : r))}
                                  style={{ fontSize:10, fontWeight:700, color:"#fff", border:"none", borderRadius:5, padding:"3px 8px", background:"#0891b2", cursor:"pointer" }}>
                                  + Create Bill
                                </button>
                              )}
                              {/* ✂ Split */}
                              {!row.createBill && (
                                <button onClick={() => setProofRows(rs => rs.map((r,j) => {
                                    if (j !== i) return r;
                                    if (r.splitBills) return { ...r, splitBills: null, selected: false };
                                    const seed = r.splitSeed?.length ? r.splitSeed : ["", ""];
                                    const looksLikeOrderRef = /^\d{3,8}$/.test(seed[0]);
                                    const n = seed.length;
                                    const each = Math.round((r.amount / n) * 100) / 100;
                                    const splitCategory = autoCategoryFromVendor(r.payeeName) || "Port / Terminal Fees";
                                    return { ...r, attachOnly:false, splitBills: seed.map((s, k) => ({
                                      orderRef: looksLikeOrderRef ? s : "",
                                      category: splitCategory,
                                      description: looksLikeOrderRef ? "" : s,
                                      amount: k === n-1 ? Math.round((r.amount - each*(n-1))*100)/100 : each,
                                      createBill: true,
                                    })) };
                                  }))}
                                  style={{ fontSize:10, fontWeight:700,
                                    color:"#fff", border:"none", borderRadius:5, padding:"3px 8px",
                                    background: row.splitBills ? "#dc2626" : "#ca8a04",
                                    cursor:"pointer" }}>
                                  {row.splitBills ? "✕ Cancel Split" : `✂ Split${row.splitSeed?.length > 1 ? ` (${row.splitSeed.length})` : ""}`}
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                        {row.createBill && (
                          <tr>
                            <td></td>
                            <td colSpan={6} style={{ padding:"4px 8px 8px", borderBottom:"1px solid var(--border-muted)" }}>
                              <div style={{ display:"flex", gap:8, alignItems:"center", background:"var(--bg-base)", border:"1px solid #06b6d4", borderRadius:6, padding:"6px 10px", flexWrap:"wrap" }}>
                                {row.existingExpenseId ? (
                                  <div style={{ flex:1, display:"flex", alignItems:"center", gap:8 }}>
                                    <span style={{ fontSize:12, color:"#34d399", fontWeight:600 }}>🔗 Will mark paid: {row.existingExpenseDesc}</span>
                                    <button onClick={() => setProofRows(rs=>rs.map((r,j)=>j===i?{...r,existingExpenseId:null,existingExpenseDesc:null}:r))}
                                      style={{ fontSize:11, color:"#f87171", background:"none", border:"none", cursor:"pointer" }}>✕ Change</button>
                                  </div>
                                ) : (
                                  <>
                                    <label style={{ fontSize:10, color:"var(--text-secondary)" }}>Order Ref
                                      <input value={row.orderRef} placeholder="e.g. 13798" onChange={e=>setProofRows(rs=>rs.map((r,j)=>j===i?{...r,orderRef:e.target.value}:r))}
                                        style={{ display:"block", width:80, marginTop:2, background:"var(--bg-elevated)", border:"1px solid var(--border)", borderRadius:5, padding:"2px 6px", color:"#60a5fa", fontSize:11, boxSizing:"border-box" }} />
                                    </label>
                                    <label style={{ fontSize:10, color:"var(--text-secondary)" }}>Category
                                      <select value={row.newCategory} onChange={e=>setProofRows(rs=>rs.map((r,j)=>j===i?{...r,newCategory:e.target.value}:r))}
                                        style={{ display:"block", marginTop:2, background:"var(--bg-elevated)", border:"1px solid var(--border)", borderRadius:5, padding:"2px 6px", color:"var(--text-primary)", fontSize:11 }}>
                                        {CATEGORIES.map(c=><option key={c} value={c}>{c}</option>)}
                                      </select>
                                    </label>
                                    <label style={{ fontSize:10, color:"var(--text-secondary)", flex:1 }}>Description
                                      <input value={row.newDescription} onChange={e=>setProofRows(rs=>rs.map((r,j)=>j===i?{...r,newDescription:e.target.value}:r))}
                                        style={{ display:"block", width:"100%", marginTop:2, background:"var(--bg-elevated)", border:"1px solid var(--border)", borderRadius:5, padding:"2px 6px", color:"var(--text-primary)", fontSize:11, boxSizing:"border-box" }} />
                                    </label>
                                  </>
                                )}
                                <button onClick={() => openExpPicker(i, null, row.payeeName)}
                                  style={{ fontSize:10, color:"#34d399", background:"none", border:"1px solid #34d399", borderRadius:5, padding:"4px 10px", cursor:"pointer", fontWeight:600, alignSelf:"flex-end", whiteSpace:"nowrap" }}>
                                  🔗 Pick Existing Bill
                                </button>
                                <button onClick={() => setProofRows(rs => rs.map((r,j) => j===i ? { ...r, selected:true } : r))}
                                  style={{ fontSize:10, color:"#fff", background:"#059669", border:"none", borderRadius:5, padding:"4px 10px", cursor:"pointer", fontWeight:600, alignSelf:"flex-end" }}>
                                  ✓ Ready
                                </button>
                                <button onClick={() => setProofRows(rs => rs.map((r,j) => j===i ? { ...r, createBill:false, existingExpenseId:null, selected:false } : r))}
                                  style={{ fontSize:10, color:"var(--text-secondary)", background:"none", border:"1px solid var(--border)", borderRadius:5, padding:"4px 10px", cursor:"pointer", alignSelf:"flex-end" }}>
                                  Cancel
                                </button>
                              </div>
                            </td>
                          </tr>
                        )}
                        {/* ── Candidate picker (review rows) ── */}
                        {row._showCandidates && row.candidates?.length > 0 && !row.splitBills && (
                          <tr>
                            <td></td>
                            <td colSpan={6} style={{ padding:"4px 8px 10px", borderBottom:"1px solid var(--border-muted)" }}>
                              <div style={{ background:"var(--bg-base)", border:"1px solid var(--warning)", borderRadius:6, padding:"8px 10px" }}>
                                {(() => {
                                  const seen = {}; const dups = new Set();
                                  (row.candidates || []).forEach(c => {
                                    const k = `${c.orderRef}|${c.amount}|${(c.description||"").trim()}`;
                                    if (seen[k]) dups.add(k); else seen[k] = true;
                                  });
                                  return dups.size > 0 ? (
                                    <div style={{ fontSize:11, color:"#f87171", fontWeight:700, marginBottom:4 }}>
                                      ⚠ Duplicate expenses detected — check orders before applying
                                    </div>
                                  ) : null;
                                })()}
                                <div style={{ display:"flex", alignItems:"center", gap:8, marginBottom:6 }}>
                                  <span style={{ fontSize:11, color:"var(--warning)", fontWeight:700, flex:1 }}>
                                    Select which bills to apply — total must equal {fmt$(row.amount)}
                                  </span>
                                  <input
                                    value={row._candidateSearch || ""}
                                    onChange={e => setProofRows(rs => rs.map((r,j) => j!==i ? r : { ...r, _candidateSearch: e.target.value }))}
                                    placeholder="🔍 search…"
                                    style={{ fontSize:11, padding:"3px 8px", borderRadius:5, border:"1px solid var(--border)",
                                      background:"var(--bg-elevated)", color:"var(--text-primary)", width:140 }}
                                  />
                                </div>
                                {(() => {
                                  // Partial bills already have some amount paid — what's actually
                                  // owed (and what this row needs to sum to) is the remaining
                                  // balance, not the bill's original full amount. Matches the
                                  // effectiveAmt() logic the backend's own auto-match already uses.
                                  const owed = c => c.status === "partial" ? Math.max((c.amount || 0) - (c.paidAmount || 0), 0) : (c.amount || 0);
                                  const search = (row._candidateSearch || "").toLowerCase();
                                  return row.candidates.filter(c =>
                                    !search || (c.orderRef||"").toLowerCase().includes(search) || (c.description||"").toLowerCase().includes(search) || (c.orderId?.bookingNumber||c.bookingNumber||"").toLowerCase().includes(search)
                                  ).map(c => {
                                  const checked = (row._pickedCandidates || []).includes(c._id);
                                  const dupKey = `${c.orderRef}|${c.amount}|${(c.description||"").trim()}`;
                                  const isDup = (row.candidates||[]).filter(x => `${x.orderRef}|${x.amount}|${(x.description||"").trim()}` === dupKey).length > 1;
                                  return (
                                    <label key={c._id} style={{ display:"flex", alignItems:"center", gap:8, marginBottom:4, cursor:"pointer", ...(isDup ? { background:"rgba(248,113,113,0.1)", borderRadius:4, padding:"2px 4px" } : {}) }}>
                                      <input type="checkbox" checked={checked} onChange={() => {
                                        setProofRows(rs => rs.map((r, j) => {
                                          if (j !== i) return r;
                                          const cur = r._pickedCandidates || [];
                                          const next = checked ? cur.filter(id => id !== c._id) : [...cur, c._id];
                                          const pickedObjs = (r.candidates || []).filter(x => next.includes(x._id));
                                          const total = pickedObjs.reduce((s, x) => s + owed(x), 0);
                                          const balanced = Math.abs(total - r.amount) < 0.01;
                                          return {
                                            ...r,
                                            _pickedCandidates: next,
                                            matchedIds: next,
                                            selected: balanced,
                                            // An exact-sum picker selection is never a partial
                                            // installment — clear a stale ½ Partial toggle so the
                                            // backend applies each bill's own amount, not an even split.
                                            ...(balanced ? { markPartial: false } : {}),
                                          };
                                        }));
                                      }} style={{ width:14, height:14 }} />
                                      <span style={{ fontSize:11, color:"#60a5fa", minWidth:60 }}>#{c.orderRef || "—"}</span>
                                      {(c.orderId?.bookingNumber || c.bookingNumber) && (
                                        <span style={{ fontSize:10, color:"var(--text-muted)", whiteSpace:"nowrap" }}>
                                          BK {c.orderId?.bookingNumber || c.bookingNumber}
                                        </span>
                                      )}
                                      <span style={{ fontSize:11, color:"var(--text-secondary)", flex:1 }}>{c.description}{c.status === "partial" && <span style={{color:"var(--warning)"}}> (partial — {fmt$(owed(c))} owed)</span>}</span>
                                      <span style={{ fontSize:11, color:"#34d399", fontWeight:700, minWidth:60, textAlign:"right" }}>{fmt$(owed(c))}</span>
                                    </label>
                                  );
                                  });
                                })()}
                                {/* Running total */}
                                {(() => {
                                  const owed = c => c.status === "partial" ? Math.max((c.amount || 0) - (c.paidAmount || 0), 0) : (c.amount || 0);
                                  const picked = (row.candidates || []).filter(c => (row._pickedCandidates||[]).includes(c._id));
                                  const total = picked.reduce((s, c) => s + owed(c), 0);
                                  const balanced = picked.length > 0 && Math.abs(total - row.amount) < 0.01;
                                  const over = total > row.amount + 0.01;
                                  return picked.length > 0 ? (
                                    <div style={{ marginTop:6, display:"flex", justifyContent:"flex-end", gap:10, fontSize:11, fontWeight:700 }}>
                                      <span style={{ color:"var(--text-muted)" }}>Selected: {fmt$(total)}</span>
                                      <span style={{ color: balanced ? "#34d399" : over ? "#ef4444" : "var(--warning)" }}>
                                        {balanced ? "✓ Balanced" : over ? `Over by ${fmt$(total - row.amount)}` : `Short by ${fmt$(row.amount - total)}`}
                                      </span>
                                      {balanced && (
                                        <button onClick={() => setProofRows(rs => rs.map((r,j) => j===i ? { ...r, _showCandidates:false, selected:true } : r))}
                                          style={{ fontSize:10, fontWeight:700, color:"#fff", background:"#059669", border:"none", borderRadius:5, padding:"2px 10px", cursor:"pointer" }}>
                                          ✓ Confirm
                                        </button>
                                      )}
                                    </div>
                                  ) : null;
                                })()}
                              </div>
                            </td>
                          </tr>
                        )}
                        {row.splitBills && (() => {
                          const sum = row.splitBills.reduce((s,b)=>s+(Number(b.amount)||0),0);
                          const balanced = Math.abs(sum - row.amount) < 0.01;
                          return (
                          <tr>
                            <td></td>
                            <td colSpan={6} style={{ padding:"4px 8px 8px", borderBottom:"1px solid var(--border-muted)" }}>
                              <div style={{ background:"var(--bg-base)", border:`1px solid ${balanced ? "#34d399" : "var(--warning)"}`, borderRadius:6, padding:"8px 10px" }}>
                                {row.splitBills.map((split, k) => (
                                  <div key={k} style={{ display:"flex", gap:8, alignItems:"center", marginBottom:6 }}>
                                    <span style={{ fontSize:10, color:"var(--text-muted)", width:14 }}>{k+1}.</span>
                                    <input value={split.orderRef} placeholder="Order ref"
                                      onChange={e=>setProofRows(rs=>rs.map((r,j)=>j===i?{...r,splitBills:r.splitBills.map((s,sk)=>sk===k?{...s,orderRef:e.target.value,existingExpenseId:null,existingExpenseDesc:null,createBill:true}:s)}:r))}
                                      onBlur={e=>{ if(e.target.value.trim()) autoLinkSplitRef(i, k, e.target.value.trim(), Number(split.amount)); }}
                                      style={{ width:80, background:"var(--bg-elevated)", border:"1px solid var(--border)", borderRadius:5, padding:"3px 6px", color:"#60a5fa", fontSize:11 }} />
                                    <select value={split.category} onChange={e=>setProofRows(rs=>rs.map((r,j)=>j===i?{...r,splitBills:r.splitBills.map((s,sk)=>sk===k?{...s,category:e.target.value}:s)}:r))}
                                      style={{ background:"var(--bg-elevated)", border:"1px solid var(--border)", borderRadius:5, padding:"3px 6px", color:"var(--text-primary)", fontSize:11 }}>
                                      {CATEGORIES.map(c=><option key={c} value={c}>{c}</option>)}
                                    </select>
                                    <input value={split.description} placeholder="Description" onChange={e=>setProofRows(rs=>rs.map((r,j)=>j===i?{...r,splitBills:r.splitBills.map((s,sk)=>sk===k?{...s,description:e.target.value}:s)}:r))}
                                      style={{ flex:1, background:"var(--bg-elevated)", border:"1px solid var(--border)", borderRadius:5, padding:"3px 6px", color:"var(--text-primary)", fontSize:11 }} />
                                    <input type="number" step="0.01" value={split.amount} onChange={e=>setProofRows(rs=>rs.map((r,j)=>j===i?{...r,splitBills:r.splitBills.map((s,sk)=>sk===k?{...s,amount:e.target.value}:s)}:r))}
                                      style={{ width:80, background:"var(--bg-elevated)", border:"1px solid var(--border)", borderRadius:5, padding:"3px 6px", color:"#34d399", fontSize:11, fontWeight:600 }} />
                                    {/* Pick existing or create new */}
                                    {split.existingExpenseId ? (
                                      <span style={{ fontSize:10, color:"#34d399", whiteSpace:"nowrap", maxWidth:140, overflow:"hidden", textOverflow:"ellipsis" }}
                                        title={split.existingExpenseDesc}>
                                        🔗 {split.existingExpenseDesc}
                                        <button onClick={() => setProofRows(rs=>rs.map((r,j)=>j===i?{...r,splitBills:r.splitBills.map((s,sk)=>sk===k?{...s,existingExpenseId:null,existingExpenseDesc:null,createBill:true}:s)}:r))}
                                          style={{ marginLeft:4, background:"none", border:"none", color:"#f87171", cursor:"pointer", fontSize:11 }}>✕</button>
                                      </span>
                                    ) : (
                                      <>
                                        <button
                                          title={split.createBill !== false ? "Will create a new bill — click to skip" : "Click to create a new bill for this line"}
                                          onClick={() => setProofRows(rs=>rs.map((r,j)=>j===i?{...r,splitBills:r.splitBills.map((s,sk)=>sk===k?{...s,createBill:s.createBill===false?true:false}:s)}:r))}
                                          style={{ fontSize:10, padding:"2px 6px", borderRadius:5, border:`1px solid ${split.createBill===false ? "var(--border)" : "#06b6d4"}`, background:"none", color: split.createBill===false ? "#4b5563" : "#06b6d4", cursor:"pointer", whiteSpace:"nowrap" }}>
                                          {split.createBill === false ? "📝 Skip" : "📝 New Bill"}
                                        </button>
                                        <button
                                          title="Pick an existing unpaid bill to mark as paid"
                                          onClick={() => openExpPicker(i, k, row.payeeName)}
                                          style={{ fontSize:10, padding:"2px 6px", borderRadius:5, border:"1px solid #34d399", background:"none", color:"#34d399", cursor:"pointer", whiteSpace:"nowrap" }}>
                                          🔗 Pick Bill
                                        </button>
                                      </>
                                    )}
                                    <button onClick={() => setProofRows(rs => rs.map((r,j) => j===i ? { ...r, splitBills: r.splitBills.filter((_,sk)=>sk!==k) } : r))}
                                      title="Remove this line"
                                      style={{ fontSize:12, color:"#f87171", background:"none", border:"none", cursor:"pointer", padding:"2px 4px" }}>
                                      ✕
                                    </button>
                                  </div>
                                ))}
                                <button onClick={() => setProofRows(rs => rs.map((r,j) => j===i ? { ...r, splitBills: [...r.splitBills, { orderRef:"", category: autoCategoryFromVendor(r.payeeName) || "Port / Terminal Fees", description:"", amount:"" }] } : r))}
                                  style={{ fontSize:10, color:"#06b6d4", background:"none", border:"1px dashed #06b6d4", borderRadius:5, padding:"3px 8px", cursor:"pointer", marginBottom:6 }}>
                                  + Add Line
                                </button>
                                <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginTop:6 }}>
                                  <span style={{ fontSize:11, color: balanced ? "#34d399" : "var(--warning)" }}>
                                    {balanced ? `✓ Sums to $${row.amount.toFixed(2)}` : `⚠ Sums to $${sum.toFixed(2)} — must equal $${row.amount.toFixed(2)}`}
                                  </span>
                                  <div style={{ display:"flex", gap:6 }}>
                                    <button onClick={() => setProofRows(rs => rs.map((r,j) => j===i ? { ...r, selected:true } : r))} disabled={!balanced}
                                      style={{ fontSize:10, color:"#fff", background: balanced ? "#059669" : "var(--border)", border:"none", borderRadius:5, padding:"4px 10px", cursor: balanced ? "pointer" : "not-allowed", fontWeight:600 }}>
                                      ✓ Ready
                                    </button>
                                  </div>
                                </div>
                              </div>
                            </td>
                          </tr>
                          );
                        })()}
                        </React.Fragment>
                      ))}
                    </tbody>
                  </table>
                </div>
                {proofVendors.length > 0 && (
                  <div style={{ marginTop:14, fontSize:12, color:"var(--text-secondary)" }}>
                    <label style={{ display:"flex", alignItems:"center", gap:6, fontWeight:600, color:"var(--text-primary)", cursor:"pointer" }}>
                      <input type="checkbox" checked={proofEmailVendors} onChange={e => setProofEmailVendors(e.target.checked)} />
                      ✉️ Email each vendor a payment receipt
                    </label>
                    {proofEmailVendors && (
                      <div style={{ marginTop:4, marginLeft:22 }}>
                        {(() => {
                          const unknown = proofVendors.filter(n => !(n in proofVendorEmails));
                          const noEmail = proofVendors.filter(n => (n in proofVendorEmails) && !proofWithEmail.includes(n));
                          return (
                            <>
                              {proofWithEmail.length > 0 && <div>Will email: {proofWithEmail.map(n => `${n} (${proofVendorEmails[n]})`).join(" · ")}</div>}
                              {unknown.length > 0 && proofEmailState !== "failed" && <div>Checking emails on file…</div>}
                              {unknown.length > 0 && proofEmailState === "failed" && (
                                <div style={{ color:"#dc2626" }}>
                                  Couldn't check the vendors' emails.{" "}
                                  <button onClick={() => setProofEmailRetry(x => x + 1)}
                                    style={{ background:"none", border:"none", color:"#2563eb", fontWeight:700, cursor:"pointer", padding:0, fontSize:12 }}>Retry</button>
                                </div>
                              )}
                              {noEmail.length > 0 && (
                                <div style={{ marginTop:2 }}>
                                  <div style={{ color:"var(--warning)" }}>No email on file (skipped unless you add one):</div>
                                  {noEmail.map(n => (
                                    <ProofVendorEmailAdd key={n} vendor={n}
                                      onSaved={email => setProofVendorEmails(e => ({ ...e, [n]: email }))} />
                                  ))}
                                </div>
                              )}
                            </>
                          );
                        })()}
                      </div>
                    )}
                  </div>
                )}
                <div style={{marginTop:14,display:"flex",alignItems:"center",gap:16}}>
                  <button onClick={applyProofRows} disabled={proofLoading}
                    style={{background:"#059669",color:"#fff",border:"none",borderRadius:8,padding:"10px 20px",fontSize:14,fontWeight:600,cursor:"pointer"}}>
                    {proofLoading?"Applying…":(() => {
                      const sel = proofRows.filter(r=>r.selected);
                      const toPartial = sel.filter(r=>r.matchedIds?.length && r.markPartial).length;
                      const toPay = sel.filter(r=>r.matchedIds?.length && !r.markPartial).length;
                      const toCreate = sel.filter(r=>r.createBill && !r.matchedIds?.length).length;
                      const toSplit = sel.filter(r=>r.splitBills?.length).reduce((s,r)=>s+r.splitBills.length, 0);
                      const toAttach = sel.filter(r=>r.attachOnly).length;
                      const parts = [];
                      if (toPartial) parts.push(`Record ${toPartial} Partial`);
                      if (toPay) parts.push(`Mark ${toPay} Paid`);
                      if (toCreate) parts.push(`Create ${toCreate} New`);
                      if (toSplit) parts.push(`Create ${toSplit} Split`);
                      if (toAttach) parts.push(`Attach Proof to ${toAttach}`);
                      return "✅ " + (parts.join(" & ") || "Apply");
                    })()}
                  </button>
                </div>
              </>
            )}
          </div>
        )}
      </div>

      {/* Summary Cards */}
      {summary && (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 16, marginBottom: 28 }}>
          {/* Unpaid */}
          <div
            onClick={() => setActiveFilter(a => a === "unpaid" ? null : "unpaid")}
            style={{
              background: "var(--bg-panel)", borderRadius: 12, padding: "18px 22px", cursor: "pointer",
              border: `2px solid ${activeFilter === "unpaid" ? "#f87171" : "transparent"}`,
              opacity: activeFilter && activeFilter !== "unpaid" ? 0.45 : 1,
              transition: "all 0.15s",
            }}>
            <div style={{ fontSize: 12, color: "var(--text-secondary)", marginBottom: 6, textTransform: "uppercase", letterSpacing: "0.05em" }}>Unpaid</div>
            <div style={{ fontSize: 26, fontWeight: 700, color: "#f87171" }}>{fmt$(summary.totalUnpaid)}</div>
            <div style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 4 }}>Outstanding</div>
          </div>

          {/* Paid this month */}
          <div
            onClick={() => setActiveFilter(a => a === "paid" ? null : "paid")}
            style={{
              background: "var(--bg-panel)", borderRadius: 12, padding: "18px 22px", cursor: "pointer",
              border: `2px solid ${activeFilter === "paid" ? "#34d399" : "transparent"}`,
              opacity: activeFilter && activeFilter !== "paid" ? 0.45 : 1,
              transition: "all 0.15s",
            }}>
            <div style={{ fontSize: 12, color: "var(--text-secondary)", marginBottom: 6, textTransform: "uppercase", letterSpacing: "0.05em" }}>Paid This Month</div>
            <div style={{ fontSize: 26, fontWeight: 700, color: "#34d399" }}>{fmt$(summary.totalPaidMonth)}</div>
            <div style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 4 }}>
              {new Date().toLocaleString("default", { month: "long", year: "numeric" })}
            </div>
          </div>

          {/* All time total */}
          <div style={{
            background: "var(--bg-panel)", borderRadius: 12, padding: "18px 22px",
            opacity: activeFilter ? 0.45 : 1, transition: "all 0.15s",
          }}>
            <div style={{ fontSize: 12, color: "var(--text-secondary)", marginBottom: 6, textTransform: "uppercase", letterSpacing: "0.05em" }}>Total All Time</div>
            <div style={{ fontSize: 26, fontWeight: 700, color: "var(--text-primary)" }}>{fmt$(summary.totalAllTime)}</div>
            <div style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 4 }}>{summary.count} expenses recorded</div>
          </div>
        </div>
      )}

      {/* Category breakdown — horizontal bar chart */}
      {summary?.byCategory && Object.keys(summary.byCategory).length > 0 && (
        <div style={{ background: "var(--bg-panel)", borderRadius: 12, padding: "18px 22px", marginBottom: 24 }}>
          <div style={{ fontSize: 12, color: "var(--text-secondary)", marginBottom: 14, textTransform: "uppercase", letterSpacing: "0.05em", fontWeight: 600 }}>Spending by Category</div>
          {(() => {
            const entries = Object.entries(summary.byCategory).sort((a,b) => b[1]-a[1]);
            const max = entries[0]?.[1] || 1;
            return entries.map(([cat, amt]) => (
              <div key={cat} style={{ display:"flex", alignItems:"center", gap:10, marginBottom:8 }}>
                <div style={{ width:140, fontSize:11, color:"var(--text-secondary)", textAlign:"right", flexShrink:0, overflow:"hidden", textOverflow:"ellipsis", whiteSpace:"nowrap" }}
                  title={cat}>{cat}</div>
                <div style={{ flex:1, background:"var(--bg-elevated)", borderRadius:4, height:16, overflow:"hidden" }}>
                  <div style={{
                    width:`${(amt/max)*100}%`, height:"100%",
                    background: CAT_COLORS[cat] || "var(--text-secondary)",
                    borderRadius:4, minWidth:4,
                    transition:"width 0.4s ease",
                  }} />
                </div>
                <div style={{ width:80, fontSize:11, fontWeight:600, color:"var(--text-primary)", textAlign:"right", flexShrink:0 }}>{fmt$(amt)}</div>
              </div>
            ));
          })()}
        </div>
      )}

      {/* Month quick-filter bar */}
      <div style={{ display:"flex", alignItems:"center", gap:8, marginBottom:14, flexWrap:"wrap" }}>
        <button onClick={() => shiftMonth(-1)}
          style={{ background:"var(--bg-panel)", border:"1px solid var(--border)", borderRadius:6, color:"var(--text-secondary)", padding:"6px 12px", fontSize:12, cursor:"pointer" }}>‹</button>
        <button
          onClick={() => setFilterMonthYear(filterMonthYear === currentMonthYear ? "" : currentMonthYear)}
          style={{
            background: filterMonthYear === currentMonthYear ? "#3b82f6" : "var(--bg-panel)",
            border: "1px solid var(--border)", borderRadius:6,
            color: filterMonthYear === currentMonthYear ? "#fff" : "var(--text-secondary)",
            padding:"6px 14px", fontSize:12, fontWeight:600, cursor:"pointer",
          }}>
          {monthLabel(filterMonthYear)}
        </button>
        <button onClick={() => shiftMonth(1)} disabled={!filterMonthYear}
          style={{ background:"var(--bg-panel)", border:"1px solid var(--border)", borderRadius:6, color: filterMonthYear ? "var(--text-secondary)" : "var(--border)", padding:"6px 12px", fontSize:12, cursor: filterMonthYear ? "pointer" : "default" }}>›</button>
        {filterMonthYear && (
          <button onClick={() => setFilterMonthYear("")}
            style={{ background:"none", border:"none", color:"var(--text-muted)", fontSize:11, cursor:"pointer", padding:"4px 6px" }}>✕ All Time</button>
        )}
        <span style={{ marginLeft:"auto", fontSize:11, color:"var(--text-muted)" }}>
          {displayList.length} expense{displayList.length !== 1?"s":""} · {fmt$(displayList.reduce((s,e)=>s+(e.amount||0),0))} total
        </span>
      </div>

      {/* Filters */}
      <div style={{ display: "flex", gap: 10, marginBottom: 18, flexWrap: "wrap", alignItems: "center" }}>
        <input
          placeholder="Search description, vendor, order…"
          value={search} onChange={e => setSearch(e.target.value)}
          style={{
            background: "var(--bg-panel)", border: "1px solid var(--border)", borderRadius: 7,
            color: "var(--text-primary)", padding: "8px 12px", fontSize: 13, width: 240,
          }}
        />
        <input
          placeholder="Filter by vendor…"
          value={filterVendor} onChange={e => setFilterVendor(e.target.value)}
          list="vendor-filter-list"
          style={{ background: "var(--bg-panel)", border: "1px solid var(--border)", borderRadius: 7, color: "var(--text-primary)", padding: "8px 12px", fontSize: 13, width: 180 }}
        />
        <datalist id="vendor-filter-list">
          {[...new Set([...KNOWN_VENDORS, ...vendors.map(v=>v.name)])].sort().map(v=><option key={v} value={v}/>)}
        </datalist>
        <select value={filterCat} onChange={e => setFilterCat(e.target.value)} style={{
          background: "var(--bg-panel)", border: "1px solid var(--border)", borderRadius: 7,
          color: filterCat ? "var(--text-primary)" : "var(--text-secondary)", padding: "8px 12px", fontSize: 13,
        }}>
          <option value="">All Categories</option>
          {CATEGORIES.map(c => <option key={c} value={c}>{c}</option>)}
        </select>
        <select value={filterStatus} onChange={e => setFilterStatus(e.target.value)} style={{
          background: "var(--bg-panel)", border: "1px solid var(--border)", borderRadius: 7,
          color: filterStatus ? "var(--text-primary)" : "var(--text-secondary)", padding: "8px 12px", fontSize: 13,
        }}>
          <option value="">All Statuses</option>
          <option value="unpaid">Unpaid</option>
          <option value="partial">Partial</option>
          <option value="paid">Paid</option>
        </select>
        <input type="date" value={dateFrom} onChange={e => setDateFrom(e.target.value)}
          style={{ background: "var(--bg-panel)", border: "1px solid var(--border)", borderRadius: 7, color: "var(--text-primary)", padding: "8px 12px", fontSize: 13 }}
        />
        <span style={{ color: "var(--text-muted)", fontSize: 13 }}>to</span>
        <input type="date" value={dateTo} onChange={e => setDateTo(e.target.value)}
          style={{ background: "var(--bg-panel)", border: "1px solid var(--border)", borderRadius: 7, color: "var(--text-primary)", padding: "8px 12px", fontSize: 13 }}
        />
        {(search || filterCat || filterStatus || filterVendor || dateFrom || dateTo || activeFilter || filterMonthYear) && (
          <button onClick={() => { setSearch(""); setFilterCat(""); setFilterStatus(""); setFilterVendor(""); setDateFrom(""); setDateTo(""); setActiveFilter(null); setFilterMonthYear(""); }}
            style={{ background: "none", border: "1px solid var(--border)", borderRadius: 7, color: "var(--text-secondary)", padding: "8px 12px", fontSize: 12, cursor: "pointer" }}>
            Clear filters
          </button>
        )}
      </div>

      {/* Table */}
      <div style={{ background: "var(--bg-elevated)", borderRadius: 12, overflow: "hidden", border: "1px solid var(--border)" }}>
        {loading ? (
          <div style={{ padding: 40, textAlign: "center", color: "var(--text-muted)" }}>Loading…</div>
        ) : displayList.length === 0 ? (
          <div style={{ padding: 60, textAlign: "center" }}>
            <div style={{ fontSize: 40, marginBottom: 12 }}>💸</div>
            <div style={{ color: "var(--text-secondary)", fontSize: 14 }}>No expenses found</div>
            <button onClick={openAdd} style={{ marginTop: 16, background: "#3b82f6", color: "#fff", border: "none", borderRadius: 7, padding: "9px 18px", fontSize: 13, cursor: "pointer" }}>
              Add your first expense
            </button>
          </div>
        ) : (
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead>
                <tr style={{ background: "var(--bg-hover)" }}>
                  <th style={{ ...th, width: 40 }}>
                    <input type="checkbox"
                      checked={displayList.length > 0 && displayList.every(x => selected[x._id])}
                      onChange={e => { const ids = {}; displayList.forEach(x => { ids[x._id] = e.target.checked; }); setSelected(s => ({...s,...ids})); }}
                      title="Select / deselect all"
                    />
                  </th>
                  <th style={th} onClick={() => toggleSort("date")}>Date <SortArrow k="date" /></th>
                  <th style={th}>Order #</th>
                  <th style={th}>VIN</th>
                  <th style={th} onClick={() => toggleSort("vendor")}>Vendor <SortArrow k="vendor" /></th>
                  <th style={th} onClick={() => toggleSort("category")}>Category <SortArrow k="category" /></th>
                  <th style={{ ...th, textAlign: "right" }} onClick={() => toggleSort("amount")}>Amount <SortArrow k="amount" /></th>
                  <th style={th} onClick={() => toggleSort("status")}>Status <SortArrow k="status" /></th>
                  <th style={th}>Docs</th>
                  <th style={{ ...th, textAlign: "right" }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {displayList.map(exp => (
                  <React.Fragment key={exp._id}>
                  <tr
                    style={{ background: selected[exp._id] ? "var(--success-dim)" : "var(--bg-elevated)", cursor: "pointer" }}
                    onMouseEnter={e => e.currentTarget.style.background = selected[exp._id] ? "var(--success-dim)" : "var(--bg-hover)"}
                    onMouseLeave={e => e.currentTarget.style.background = selected[exp._id] ? "var(--success-dim)" : "var(--bg-elevated)"}
                    onClick={() => toggleSelect(exp._id, exp)}>

                    <td style={{ ...td, width: 40 }} onClick={e => e.stopPropagation()}>
                      <input type="checkbox" checked={!!selected[exp._id]} onChange={() => toggleSelect(exp._id, exp)} />
                    </td>

                    {/* Date */}
                    <td style={td}>{fmtDate(exp.date)}</td>

                    {/* Order */}
                    <td style={{ ...td, color: "#60a5fa" }}>
                      {exp.orderRef ? `#${exp.orderRef}` : "—"}
                    </td>

                    {/* VIN */}
                    <td style={{ ...td }}>
                      <div style={{ fontFamily: "monospace", fontSize: 11, color: "#94a3b8", letterSpacing: "0.03em" }}
                        title={exp.description}>
                        {exp.vin || exp.orderId?.vin || (exp.description?.match(/[A-HJ-NPR-Z0-9]{17}/) || [])[0] || "—"}
                      </div>
                      {exp.notes && (
                        <div style={{ fontSize: 10, color: "var(--text-muted)", maxWidth: 160, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {exp.notes}
                        </div>
                      )}
                    </td>

                    {/* Vendor */}
                    <td style={{ ...td, color: "var(--text-secondary)", fontSize: 12, whiteSpace: "nowrap", maxWidth: 120, overflow: "hidden", textOverflow: "ellipsis" }}
                      title={exp.vendor || ""}>
                      {exp.vendor || "—"}
                      {exp.vendor && <VendorAcct info={exp.vendorAcct} />}
                      {exp.invoiceNumber && <div style={{ fontSize: 10, color: "var(--text-muted)" }}>#{exp.invoiceNumber}</div>}
                    </td>

                    {/* Category */}
                    <td style={{ ...td, maxWidth: 120, overflow: "hidden" }}>
                      {exp.category ? (
                        <span style={{
                          display: "inline-block", fontSize: 10, padding: "2px 7px", borderRadius: 5,
                          background: (CAT_COLORS[exp.category] || "#888") + "22",
                          color: CAT_COLORS[exp.category] || "var(--text-secondary)",
                          fontWeight: 600, whiteSpace: "nowrap",
                        }}>{exp.category}</span>
                      ) : <span style={{ color: "var(--border)" }}>—</span>}
                      {exp.taxCategory && <div style={{ fontSize: 10, color: "var(--text-muted)", marginTop: 2 }}>{exp.taxCategory}</div>}
                    </td>

                    {/* Amount */}
                    <td style={{ ...td, textAlign: "right", fontWeight: 600, color: "var(--text-primary)", fontVariantNumeric: "tabular-nums" }}>
                      {fmt$(exp.amount)}
                      {exp.copartFundsApplied > 0 && (
                        <div style={{ fontSize: 10, color: "#a78bfa", fontWeight: 400, whiteSpace: "nowrap" }}>
                          Receipt: {fmt$(exp.receiptTotal || (exp.amount + exp.copartFundsApplied))}
                          <br />Funds: −{fmt$(exp.copartFundsApplied)}
                        </div>
                      )}
                    </td>

                    {/* Status */}
                    <td style={{ ...td, whiteSpace: "nowrap" }}>
                      {exp.status === "paid" && (
                        <div style={{ display:"flex", flexDirection:"column", gap:2 }}>
                          <span style={{ display:"inline-block", padding:"1px 7px", borderRadius:5, fontSize:10, fontWeight:600, background:"#34d39922", color:"#34d399" }}>
                            ✓ Paid
                          </span>
                          <div style={{ display:"flex", gap:4 }}>
                            {exp.paidDate && <span style={{ fontSize:10, color:"var(--text-muted)" }}>{fmtDate(exp.paidDate)}</span>}
                            {exp.paymentMethod && <span style={{ fontSize:10, color:"#60a5fa" }}>{exp.paymentMethod}</span>}
                          </div>
                        </div>
                      )}
                      {exp.status === "partial" && (
                        <div style={{ display:"flex", flexDirection:"column", gap:2 }}>
                          <span style={{ display:"inline-block", padding:"1px 7px", borderRadius:5, fontSize:10, fontWeight:600, background:"#f9731622", color:"#f97316" }}>
                            Partial
                          </span>
                          <div style={{ fontSize:10, color:"var(--text-muted)" }}>
                            Paid {fmt$(exp.paidAmount || 0)} · <span style={{ color:"#f87171" }}>Balance {fmt$(exp.amount - (exp.paidAmount || 0))}</span>
                          </div>
                          {exp.paymentMethod && <span style={{ fontSize:10, color:"#60a5fa" }}>{exp.paymentMethod}</span>}
                        </div>
                      )}
                      {exp.status === "unpaid" && (
                        <span style={{ display:"inline-block", padding:"1px 7px", borderRadius:5, fontSize:10, fontWeight:600, background:"#f8717122", color:"#f87171" }}>
                          Unpaid
                        </span>
                      )}
                    </td>

                    {/* Docs — bill + receipt combined */}
                    <td style={{ ...td, whiteSpace: "nowrap" }} onClick={e => e.stopPropagation()}>
                      {exp.billFileName
                        ? <a href={authUrl(`/api/expenses/${exp._id}/bill`)} target="_blank" rel="noopener noreferrer" title="View bill" style={{ color: "#a78bfa", fontSize: 16, textDecoration: "none", marginRight: 6 }}>📄</a>
                        : <span style={{ color: "var(--border)", marginRight: 6 }}>📄</span>}
                      {exp.receiptFileName
                        ? <a href={authUrl(`/api/expenses/${exp._id}/receipt`)} target="_blank" rel="noopener noreferrer" title="View receipt" style={{ color: "#60a5fa", fontSize: 16, textDecoration: "none" }}>📎</a>
                        : <span style={{ color: "var(--border)" }}>📎</span>}
                      {/* Each attachment opens on its own: one → "+1", several → "+1" "+2" … */}
                      {(exp.attachments || []).map((att, ai) => (
                        <a key={ai} href={authUrl(`/api/expenses/${exp._id}/attachments/${ai}`)} target="_blank" rel="noopener noreferrer"
                          title={`Open attachment ${ai + 1} of ${exp.attachments.length}${att.name ? `: ${att.name}` : ""}`}
                          style={{ marginLeft: 4, fontSize: 10, color: "#a78bfa", fontWeight: 700, background: "#a78bfa22", borderRadius: 4, padding: "1px 5px", textDecoration: "none" }}>
                          +{ai + 1}
                        </a>
                      ))}
                    </td>

                    {/* Actions */}
                    <td style={{ ...td, textAlign: "right" }}>
                      <div style={{ display: "flex", gap: 6, justifyContent: "flex-end" }}>
                        {!exp.orderId && !exp.orderRef && (
                          <button onClick={e => { e.stopPropagation(); setAssignModal(exp); setAssignRef(""); setAssignMsg(""); }}
                            title="Assign to an order" style={{
                            background: "var(--warning-dim)", color: "var(--warning)", border: "1px solid var(--warning)", borderRadius: 5,
                            padding: "4px 10px", fontSize: 11, fontWeight: 600, cursor: "pointer",
                          }}>
                            🔗 Assign
                          </button>
                        )}
                        {(exp.status === "unpaid" || exp.status === "partial") && !exp.toPay && /^(Ocean Freight|Loaders & Warehouses)$/.test(exp.category || "") && (
                          <button onClick={async () => {
                            try {
                              const r = await fetch(`${API}/api/expenses/to-pay`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids: [exp._id], toPay: true }) });
                              if (!r.ok) throw new Error("Failed");
                              setExpenses?.(list => list.map(x => x._id === exp._id ? { ...x, toPay: true } : x));
                              window.alert(`#${exp.orderRef || ""} ${exp.vendor} added to Vendors to Pay (still unpaid).`);
                            } catch (e) { window.alert("Couldn't add: " + e.message); }
                          }} title="Put on the Vendors to Pay list without marking it paid" style={{
                            background: "#7c3aed20", color: "#7c3aed", border: "none", borderRadius: 5,
                            padding: "4px 10px", fontSize: 11, fontWeight: 600, cursor: "pointer",
                          }}>
                            + To Pay
                          </button>
                        )}
                        {exp.status === "unpaid" && (
                          <button onClick={() => markPaid(exp)} title="Mark as paid" style={{
                            background: "#34d39920", color: "#34d399", border: "none", borderRadius: 5,
                            padding: "4px 10px", fontSize: 11, fontWeight: 600, cursor: "pointer",
                          }}>
                            Mark Paid
                          </button>
                        )}
                        {exp.status === "partial" && (
                          <button onClick={() => openAddPayment(exp)} style={{
                            background: "#f9731620", color: "#f97316", border: "none", borderRadius: 5,
                            padding: "4px 10px", fontSize: 11, fontWeight: 600, cursor: "pointer",
                          }}>
                            + Payment
                          </button>
                        )}
                        <button onClick={() => openEdit(exp)} title="Edit" style={{
                          background: "#3b82f620", color: "#60a5fa", border: "none", borderRadius: 5,
                          padding: "4px 10px", fontSize: 11, cursor: "pointer",
                        }}>
                          Edit
                        </button>
                        {exp.status === "paid"
                          ? <span title="Mark as unpaid first to delete" style={{ color:"var(--border)", fontSize:11, padding:"4px 8px", cursor:"not-allowed" }}>🔒</span>
                          : <button onClick={() => setConfirmDelete(exp)} title="Delete" style={{
                              background: "#f8717120", color: "#f87171", border: "none", borderRadius: 5,
                              padding: "4px 8px", fontSize: 11, cursor: "pointer",
                            }}>✕</button>
                        }
                      </div>
                    </td>

                  </tr>
                  {(exp.lineItems || []).filter(l => l.description?.trim()).map((li, li_i) => (
                    <tr key={`${exp._id}-li-${li_i}`}
                      style={{ background: selected[exp._id] ? "#162416" : "#0f1520" }}
                      onClick={() => toggleSelect(exp._id, exp)}>
                      <td style={{ ...td, borderTop: "none" }} />
                      <td style={{ ...td, borderTop: "none", fontSize: 10, color: "#4b5563" }} />
                      <td style={{ ...td, borderTop: "none" }} />
                      <td style={{ ...td, borderTop: "none", fontSize: 11, color: "var(--text-muted)", paddingLeft: 20 }}>
                        ↳ {li.description}
                      </td>
                      <td style={{ ...td, borderTop: "none" }} />
                      <td style={{ ...td, borderTop: "none" }} />
                      <td style={{ ...td, borderTop: "none", textAlign: "right", fontSize: 12, color: "var(--warning)", fontWeight: 600, fontVariantNumeric: "tabular-nums" }}>
                        {fmt$(li.amount)}
                      </td>
                      <td style={{ ...td, borderTop: "none" }} colSpan={3} />
                    </tr>
                  ))}
                  {exp.payments?.length > 1 && exp.payments.map((p, pi) => (
                    <tr key={`${exp._id}-pay-${pi}`}
                      style={{ background: selected[exp._id] ? "#162416" : "#0a1628" }}
                      onClick={() => toggleSelect(exp._id, exp)}>
                      <td style={{ ...td, borderTop: "none" }} />
                      <td style={{ ...td, borderTop: "none", fontSize: 10, color: "#4b5563" }}>
                        {new Date(p.date).toLocaleDateString()}
                      </td>
                      <td style={{ ...td, borderTop: "none" }} />
                      <td style={{ ...td, borderTop: "none", fontSize: 11, color: "#60a5fa", paddingLeft: 20 }}>
                        💳 Payment {pi + 1}{p.notes ? ` · ${p.notes}` : ""}
                      </td>
                      <td style={{ ...td, borderTop: "none" }} />
                      <td style={{ ...td, borderTop: "none" }} />
                      <td style={{ ...td, borderTop: "none", textAlign: "right", fontSize: 12, color: "#34d399", fontWeight: 600, fontVariantNumeric: "tabular-nums" }}>
                        {fmt$(p.amount)}
                      </td>
                      <td style={{ ...td, borderTop: "none" }} colSpan={3} />
                    </tr>
                  ))}
                  </React.Fragment>
                ))}
              </tbody>

              {/* Totals row */}
              {displayList.length > 1 && (
                <tfoot>
                  <tr style={{ background: "var(--bg-hover)", borderTop: "2px solid var(--border)" }}>
                    <td colSpan={4} style={{ ...td, color: "var(--text-secondary)", fontWeight: 600 }}>
                      Total ({displayList.length} items)
                    </td>
                    <td style={{ ...td, textAlign: "right", fontWeight: 700, color: "var(--text-primary)", fontSize: 14 }}>
                      {fmt$(displayList.reduce((s, e) => s + (e.amount || 0), 0))}
                    </td>
                    <td colSpan={4} />
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        )}
      </div>

      {/* ── Duplicate Warning Modal ── */}
      {dupWarning && (
        <div style={{ position:"fixed", inset:0, background:"rgba(0,0,0,0.7)", zIndex:2000, display:"flex", alignItems:"center", justifyContent:"center", padding:16 }}>
          <div style={{ background:"var(--bg-panel)", border:"1px solid var(--warning)", borderRadius:12, padding:28, width:420, maxWidth:"95vw" }}>
            <div style={{ fontSize:20, marginBottom:12 }}>⚠️ Possible Duplicate</div>
            <p style={{ fontSize:13, color:"var(--text-secondary)", marginBottom:16 }}>
              A similar expense already exists:
            </p>
            <div style={{ background:"var(--bg-elevated)", borderRadius:8, padding:"12px 14px", marginBottom:20, fontSize:13 }}>
              <div style={{ color:"var(--text-primary)", fontWeight:600 }}>{dupWarning.description}</div>
              <div style={{ color:"#34d399", fontWeight:700, fontSize:15, marginTop:4 }}>${Number(dupWarning.amount).toFixed(2)}</div>
              <div style={{ color:"var(--text-secondary)", fontSize:11, marginTop:4 }}>
                {dupWarning.date ? new Date(dupWarning.date).toLocaleDateString() : ""}{dupWarning.orderRef ? ` · Order #${dupWarning.orderRef}` : ""}{" · "}{dupWarning.status}
              </div>
            </div>
            <div style={{ display:"flex", gap:10, justifyContent:"flex-end" }}>
              <button onClick={() => setDupWarning(null)}
                style={{ padding:"9px 18px", background:"none", border:"1px solid var(--border)", borderRadius:8, color:"var(--text-secondary)", cursor:"pointer" }}>
                Cancel
              </button>
              <button onClick={() => { setDupWarning(null); handleSubmit(null, true); }}
                style={{ padding:"9px 18px", background:"#b45309", color:"#fff", border:"none", borderRadius:8, cursor:"pointer", fontWeight:600 }}>
                Save Anyway
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Add / Edit Modal */}
      {showModal && (
        <Modal title={editing ? "Edit Expense" : "Add Expense"} onClose={() => setShowModal(false)}>
          <ExpenseForm
            form={form}
            setForm={setForm}
            onSubmit={handleSubmit}
            saving={saving}
            billFile={billFile}       setBillFile={setBillFile}
            existingBill={editing?.billFileName ? editing : null}
            onRemoveBill={removeBill}
            receiptFile={receiptFile} setReceiptFile={setReceiptFile}
            existingReceipt={editing?.receiptFileName ? editing : null}
            onRemoveReceipt={removeReceipt}
            vendors={vendors}
          />

          {/* Extra charge lines — only shown when editing */}
          {editing && (
            <div style={{ marginTop: 20, paddingTop: 16, borderTop: "1px solid var(--border)" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
                <div style={{ fontSize: 12, color: "var(--text-secondary)", fontWeight: 600 }}>Extra Charges (new expense lines)</div>
                <button
                  type="button"
                  onClick={() => setEditExtraLines(l => [...l, { description: "", amount: "" }])}
                  style={{ fontSize: 12, padding: "4px 12px", borderRadius: 6, border: "1px solid var(--border)", background: "none", color: "#34d399", cursor: "pointer" }}>
                  + Add Line
                </button>
              </div>
              {editExtraLines.length === 0 && (
                <div style={{ fontSize: 12, color: "#4b5563", fontStyle: "italic" }}>
                  Use this to log extra work or charges the trucker incurred — each line saves as a separate expense.
                </div>
              )}
              {editExtraLines.map((line, i) => (
                <div key={i} style={{ display: "grid", gridTemplateColumns: "1fr 120px 32px", gap: 8, alignItems: "center", marginBottom: 8 }}>
                  <input
                    value={line.description}
                    onChange={e => setEditExtraLines(ls => ls.map((l, j) => j === i ? { ...l, description: e.target.value } : l))}
                    placeholder="e.g. Storage fee, gate fee, wait time…"
                    style={{ background: "var(--bg-elevated)", border: "1px solid var(--border)", borderRadius: 6, padding: "7px 10px", color: "var(--text-primary)", fontSize: 13, boxSizing: "border-box" }} />
                  <input
                    type="number" min="0" step="0.01"
                    value={line.amount}
                    onChange={e => setEditExtraLines(ls => ls.map((l, j) => j === i ? { ...l, amount: e.target.value } : l))}
                    placeholder="0.00"
                    style={{ background: "var(--bg-elevated)", border: "1px solid var(--border)", borderRadius: 6, padding: "7px 10px", color: "#34d399", fontSize: 13, fontWeight: 600, boxSizing: "border-box" }} />
                  <button
                    type="button"
                    onClick={() => setEditExtraLines(ls => ls.filter((_, j) => j !== i))}
                    style={{ background: "none", border: "none", color: "#f87171", cursor: "pointer", fontSize: 16, padding: 0 }}>✕</button>
                </div>
              ))}
              {editExtraLines.length > 0 && (
                <div style={{ textAlign: "right", fontSize: 12, color: "var(--text-secondary)", marginTop: 4 }}>
                  Extra total: <strong style={{ color: "#34d399" }}>
                    ${editExtraLines.reduce((s, l) => s + Number(l.amount || 0), 0).toFixed(2)}
                  </strong>
                </div>
              )}
            </div>
          )}

          {/* Attachments card — only shown when editing */}
          {editing && (
            <AttachmentsCard expId={editing._id} attachments={editing.attachments || []}
              onUpdate={atts => setEditing(e => ({ ...e, attachments: atts }))} />
          )}
        </Modal>
      )}

      {/* ── Sticky Pay Bills Bar ── */}
      {selectedIds.length > 0 && (
        <div style={{
          position: "fixed", bottom: 0, left: 228, right: 0, zIndex: 100,
          background: "var(--bg-base)", borderTop: "2px solid var(--warning)",
          padding: "14px 32px", display: "flex", alignItems: "center", gap: 20, flexWrap: "wrap",
          boxShadow: "0 -4px 24px rgba(0,0,0,0.5)",
        }}>
          <div style={{ flex: 1, minWidth: 300 }}>
            <div style={{ display: "flex", alignItems: "baseline", gap: 16, flexWrap: "wrap", marginBottom: 6 }}>
              <span style={{ fontSize: 13, color: "var(--text-secondary)" }}>Selected: <strong style={{ color: "var(--text-primary)" }}>{selectedIds.length} bill{selectedIds.length !== 1 ? "s" : ""}</strong></span>
              <span style={{ fontSize: 13, color: "var(--text-secondary)" }}>Total: <strong style={{ color: "#34d399", fontSize: 18 }}>{fmt$(selectedTotal)}</strong></span>
            </div>
            {Object.keys(selectedByVendor).length > 1 && (
              <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
                {Object.entries(selectedByVendor).map(([vendor, amt]) => (
                  <span key={vendor} style={{ fontSize: 11, color: "var(--text-secondary)", background: "var(--bg-panel)", borderRadius: 5, padding: "2px 8px", border: "1px solid var(--border)" }}>
                    <span style={{ color: "var(--text-primary)" }}>{vendor}</span>
                    <span style={{ color: "var(--warning)", marginLeft: 6, fontWeight: 600 }}>{fmt$(amt)}</span>
                  </span>
                ))}
              </div>
            )}
            {Object.keys(selectedByVendor).length === 1 && (
              <div style={{ fontSize: 11, color: "var(--text-secondary)" }}>
                Vendor: <span style={{ color: "var(--text-primary)" }}>{Object.keys(selectedByVendor)[0]}</span>
              </div>
            )}
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <label style={{ fontSize: 12, color: "var(--text-secondary)" }}>Date Paid</label>
            <input type="date" value={payDate} onChange={e => setPayDate(e.target.value)}
              style={{ background: "var(--bg-panel)", border: "1px solid var(--border)", borderRadius: 7, padding: "7px 10px", color: "var(--text-primary)", fontSize: 13 }} />

            <label style={{ fontSize: 12, color: "var(--text-secondary)" }}>Method</label>
            <select value={payMethod} onChange={e => { setPayMethod(e.target.value); setPayCheckNo(""); }}
              style={{ background: "var(--bg-panel)", border: "1px solid var(--border)", borderRadius: 7, padding: "7px 12px", color: "var(--text-primary)", fontSize: 13, minWidth: 130 }}>
              <option>Bank ACH</option>
              <option>Zelle</option>
              <option>Venmo</option>
              <option>Check</option>
              <option>Wire</option>
              <option>Cash</option>
              <option>Other</option>
            </select>

            {payMethod === "Check" && (
              <input
                value={payCheckNo}
                onChange={e => setPayCheckNo(e.target.value)}
                placeholder="Check #"
                style={{ background: "var(--bg-panel)", border: "1px solid var(--border)", borderRadius: 7, padding: "7px 12px", color: "var(--text-primary)", fontSize: 13, width: 110 }}
              />
            )}

            {/* Proof of payment drop zone */}
            <div
              onDragOver={e => { e.preventDefault(); setBulkProofDrag(true); }}
              onDragLeave={() => setBulkProofDrag(false)}
              onDrop={e => { e.preventDefault(); setBulkProofDrag(false); addBulkProofFiles(e.dataTransfer.files); }}
              onClick={() => { const inp = document.createElement("input"); inp.type="file"; inp.multiple = true; inp.accept="image/*,application/pdf"; inp.onchange=ev=>addBulkProofFiles(ev.target.files); inp.click(); }}
              title={bulkProofFiles.length ? bulkProofFiles.map(f => f.name).join("\n") + "\n\nClick or drop to add more" : "Drop or choose one or more proof files (e.g. both check images)"}
              style={{
                border: `2px dashed ${bulkProofDrag ? "#34d399" : bulkProofFile ? "#34d399" : "#4b5563"}`,
                borderRadius: 8, padding: "6px 14px", cursor: "pointer", fontSize: 12,
                background: bulkProofDrag ? "#064e3b22" : bulkProofFile ? "#064e3b33" : "transparent",
                color: bulkProofFile ? "#34d399" : "var(--text-secondary)",
                minWidth: 140, textAlign: "center", transition: "all .15s", whiteSpace: "nowrap",
              }}>
              {bulkProofFiles.length > 1 ? `📎 ${bulkProofFiles.length} files (+ add)`
                : bulkProofFile ? `📎 ${bulkProofFile.name.length > 18 ? bulkProofFile.name.slice(0,16)+"…" : bulkProofFile.name} (+ add)`
                : "📎 Drop proof(s) here"}
            </div>
            {bulkProofFile && (
              <button onClick={() => setBulkProofFile(null)}
                style={{ background: "none", border: "none", color: "#f87171", fontSize: 16, cursor: "pointer", padding: "0 2px" }}>✕</button>
            )}

            {(allSelectedUnpaid || mixedSelection) && (
              <button onClick={() => bulkAction("pay")} disabled={paying}
                style={{ background: "#059669", color: "#fff", border: "none", borderRadius: 8, padding: "9px 22px", fontSize: 14, fontWeight: 700, cursor: "pointer" }}>
                {paying ? "Saving…" : `✅ Mark ${selectedIds.length} as Paid`}
              </button>
            )}
            {(allSelectedPaid || mixedSelection) && (
              <button onClick={() => bulkAction("unpay")} disabled={paying}
                style={{ background: "#dc2626", color: "#fff", border: "none", borderRadius: 8, padding: "9px 22px", fontSize: 14, fontWeight: 700, cursor: "pointer" }}>
                {paying ? "Saving…" : `↩ Mark ${selectedIds.length} as Unpaid`}
              </button>
            )}

            <button onClick={bulkDelete}
              style={{ background: "#7f1d1d", color: "#fca5a5", border: "1px solid #991b1b", borderRadius: 8, padding: "9px 14px", fontSize: 12, fontWeight: 600, cursor: "pointer" }}>
              🗑 Delete Unpaid
            </button>
            <button onClick={() => setSelected({})}
              style={{ background: "transparent", color: "var(--text-secondary)", border: "1px solid var(--border)", borderRadius: 8, padding: "9px 16px", fontSize: 13, cursor: "pointer" }}>
              Clear
            </button>
          </div>
        </div>
      )}

      {/* Confirm Delete */}
      {payConfirm && (() => {
        const { exp, addTo } = payConfirm;
        const entered    = parseFloat(payConfirmAmt) || 0;
        const prevPaid   = addTo != null ? addTo : paidSoFar(exp);
        const newTotal   = prevPaid + entered;
        const balance    = exp.amount - newTotal;
        const isPartial  = entered > 0 && balance > 0.005;
        const isFull     = entered > 0 && balance <= 0.005;
        const isAdding   = addTo != null;
        return (
          <div style={{ position:"fixed", inset:0, background:"rgba(0,0,0,0.7)", zIndex:2000, display:"flex", alignItems:"center", justifyContent:"center", padding:16 }}>
            <div style={{ background:"var(--bg-panel)", border:"1px solid var(--border)", borderRadius:12, padding:28, width:400, maxWidth:"95vw" }}>
              <h3 style={{ margin:"0 0 2px", color:"var(--text-primary)" }}>
                {isAdding ? "Add Payment" : "Record Payment"}
              </h3>
              <p style={{ margin:"0 0 6px", fontSize:12, color:"var(--text-secondary)" }}>{exp.description}</p>
              <p style={{ margin:"0 0 18px", fontSize:12, color:"var(--text-muted)" }}>
                Invoice total: <strong style={{ color:"var(--text-primary)" }}>{fmt$(exp.amount)}</strong>
                {isAdding && <> · Previously paid: <strong style={{ color:"#f97316" }}>{fmt$(prevPaid)}</strong> · Remaining: <strong style={{ color:"#f87171" }}>{fmt$(exp.amount - prevPaid)}</strong></>}
              </p>

              {/* Payment history */}
              {isAdding && exp.payments?.length > 0 && (
                <div style={{ background:"var(--bg-elevated)", borderRadius:8, padding:"8px 12px", marginBottom:14 }}>
                  <div style={{ fontSize:10, color:"var(--text-muted)", fontWeight:700, marginBottom:4, textTransform:"uppercase", letterSpacing:"0.05em" }}>Payment History</div>
                  {exp.payments.map((p, i) => (
                    <div key={i} style={{ display:"flex", justifyContent:"space-between", alignItems:"center", fontSize:11, color:"var(--text-secondary)", padding:"3px 0", borderBottom: i < exp.payments.length-1 ? "1px solid var(--border-muted)" : "none" }}>
                      <span>{new Date(p.date).toLocaleDateString()} {p.method && `· ${p.method}`}{p.notes && ` · ${p.notes}`}</span>
                      <div style={{ display:"flex", alignItems:"center", gap:8 }}>
                        <span style={{ color:"#34d399", fontWeight:600 }}>{fmt$(p.amount)}</span>
                        {p.receiptDriveId
                          ? <a href={authUrl(`/api/expenses/${exp._id}/payments/${i}/receipt`)} target="_blank" rel="noreferrer"
                              style={{ fontSize:10, color:"#60a5fa", textDecoration:"none" }}>📎 Proof</a>
                          : <span style={{ fontSize:10, color:"var(--text-muted)" }}>no proof</span>
                        }
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* Amount */}
              <label style={{ display:"block", marginBottom:10, fontSize:12, color:"var(--text-secondary)" }}>
                Amount Paying Now
                <div style={{ display:"flex", alignItems:"center", gap:6, marginTop:4 }}>
                  <span style={{ color:"var(--text-primary)" }}>$</span>
                  <input type="number" min="0" step="0.01" value={payConfirmAmt}
                    onChange={e => setPayConfirmAmt(e.target.value)} autoFocus
                    style={{ flex:1, padding:"8px 10px", background:"var(--bg-base)", border:"1px solid var(--border)", borderRadius:6, color:"var(--text-primary)", fontSize:13 }} />
                </div>
                {isPartial && (
                  <div style={{ marginTop:6, fontSize:11, color:"#f97316", fontWeight:600 }}>
                    ⚠ Partial payment — {fmt$(balance)} still owed after this
                  </div>
                )}
                {isFull && (
                  <div style={{ marginTop:6, fontSize:11, color:"#34d399", fontWeight:600 }}>
                    ✓ Fully paid{isAdding ? ` (total ${fmt$(newTotal)})` : ""}
                  </div>
                )}
              </label>

              {/* Date */}
              <label style={{ display:"block", marginBottom:10, fontSize:12, color:"var(--text-secondary)" }}>
                Payment Date
                <input type="date" value={payConfirmDate} onChange={e => setPayConfirmDate(e.target.value)}
                  style={{ display:"block", width:"100%", marginTop:4, padding:"8px 10px", background:"var(--bg-base)", border:"1px solid var(--border)", borderRadius:6, color:"var(--text-primary)", fontSize:13, boxSizing:"border-box" }} />
              </label>

              {/* Method */}
              <label style={{ display:"block", marginBottom:10, fontSize:12, color:"var(--text-secondary)" }}>
                Payment Method
                <select value={payConfirmMethod} onChange={e => { setPayConfirmMethod(e.target.value); setPayConfirmCheckNo(""); }}
                  style={{ display:"block", width:"100%", marginTop:4, padding:"8px 10px", background:"var(--bg-base)", border:"1px solid var(--border)", borderRadius:6, color:"var(--text-primary)", fontSize:13, boxSizing:"border-box" }}>
                  {PAYMENT_METHODS.map(m => <option key={m}>{m}</option>)}
                </select>
              </label>

              {payConfirmMethod === "Check" && (
                <label style={{ display:"block", marginBottom:10, fontSize:12, color:"var(--text-secondary)" }}>
                  Check Number
                  <input value={payConfirmCheckNo} onChange={e => setPayConfirmCheckNo(e.target.value)}
                    placeholder="e.g. 1042" autoFocus
                    style={{ display:"block", width:"100%", marginTop:4, padding:"8px 10px", background:"var(--bg-base)", border:"1px solid var(--warning)", borderRadius:6, color:"var(--text-primary)", fontSize:13, boxSizing:"border-box" }} />
                </label>
              )}

              {/* Notes */}
              <label style={{ display:"block", marginBottom:10, fontSize:12, color:"var(--text-secondary)" }}>
                Notes (optional)
                <input value={payConfirmNotes} onChange={e => setPayConfirmNotes(e.target.value)} placeholder="e.g. Check #1234"
                  style={{ display:"block", width:"100%", marginTop:4, padding:"8px 10px", background:"var(--bg-base)", border:"1px solid var(--border)", borderRadius:6, color:"var(--text-primary)", fontSize:13, boxSizing:"border-box" }} />
              </label>

              {/* Proof of payment upload */}
              <div style={{ marginBottom:18 }}>
                <div style={{ fontSize:12, color:"var(--text-secondary)", marginBottom:4 }}>Proof of Payment (optional)</div>
                <label
                  onDragOver={e => { e.preventDefault(); e.currentTarget.style.borderColor="#60a5fa"; e.currentTarget.style.background="rgba(96,165,250,0.08)"; }}
                  onDragLeave={e => { e.currentTarget.style.borderColor=""; e.currentTarget.style.background=""; }}
                  onDrop={e => { e.preventDefault(); e.currentTarget.style.borderColor=""; e.currentTarget.style.background=""; const f = e.dataTransfer.files[0]; if (f) setPayConfirmFile(f); }}
                  style={{ display:"flex", alignItems:"center", justifyContent:"center", gap:8, padding:"12px 14px",
                    background:"var(--bg-base)", border:"2px dashed var(--border)", borderRadius:8,
                    cursor:"pointer", fontSize:12, color:"var(--text-secondary)", transition:"border-color .15s, background .15s",
                    minHeight:44 }}>
                  {payConfirmFile ? (
                    <>
                      <span style={{ color:"var(--text-primary)", fontWeight:500 }}>📎 {payConfirmFile.name}</span>
                      <button onClick={e => { e.preventDefault(); setPayConfirmFile(null); }}
                        style={{ fontSize:11, color:"#f87171", background:"none", border:"none", cursor:"pointer", padding:"2px 4px" }}>✕</button>
                    </>
                  ) : (
                    <span>📎 Drop file here or click to attach</span>
                  )}
                  <input type="file" accept="image/*,application/pdf" style={{ display:"none" }}
                    onChange={e => setPayConfirmFile(e.target.files[0] || null)} />
                </label>
              </div>

              <div style={{ display:"flex", gap:10, justifyContent:"flex-end" }}>
                <button onClick={() => setPayConfirm(null)} style={{ padding:"8px 18px", background:"none", border:"1px solid var(--border)", borderRadius:8, color:"var(--text-secondary)", cursor:"pointer" }}>Cancel</button>
                <button onClick={submitMarkPaid}
                  disabled={!entered || entered <= 0 || (payConfirmMethod === "Check" && !payConfirmCheckNo.trim())}
                  style={{ padding:"8px 20px", background: (entered > 0 && !(payConfirmMethod === "Check" && !payConfirmCheckNo.trim())) ? "#059669" : "var(--border)", color:"#fff", border:"none", borderRadius:8, cursor:"pointer", fontWeight:600 }}>
                  {isPartial ? "Record Partial Payment" : "✓ Mark Paid"}
                  {payConfirmMethod === "Check" && !payConfirmCheckNo.trim() && <span style={{ display:"block", fontSize:10, fontWeight:400 }}>Enter check # first</span>}
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {confirmDelete && (
        <Modal title="Delete Expense" onClose={() => setConfirmDelete(null)}>
          <p style={{ color: "var(--text-primary)", fontSize: 14, marginTop: 0 }}>
            Delete <strong>{confirmDelete.description}</strong> ({fmt$(confirmDelete.amount)})?
            This cannot be undone.
          </p>
          <div style={{ display: "flex", gap: 10, justifyContent: "flex-end" }}>
            <button onClick={() => setConfirmDelete(null)} style={{
              background: "var(--border)", color: "var(--text-secondary)", border: "none", borderRadius: 7,
              padding: "8px 18px", fontSize: 13, cursor: "pointer",
            }}>Cancel</button>
            <button onClick={() => doDelete(confirmDelete._id)} style={{
              background: "#ef4444", color: "#fff", border: "none", borderRadius: 7,
              padding: "8px 18px", fontSize: 13, fontWeight: 600, cursor: "pointer",
            }}>Delete</button>
          </div>
        </Modal>
      )}

      {/* ── Bulk-pay confirmation modal ── */}
      {bulkPayConfirm && (
        <Modal title={bulkPayConfirm.action === "unpay" ? `Mark ${bulkPayConfirm.expenses.length} as Unpaid` : `Mark ${bulkPayConfirm.expenses.length} as Paid`}
          onClose={() => setBulkPayConfirm(null)}>
          <p style={{ color: "var(--text-muted)", fontSize: 13, marginTop: 0 }}>
            {bulkPayConfirm.action === "unpay"
              ? "The following expenses will be marked UNPAID:"
              : `The following expenses will be marked PAID via ${payMethod} on ${payDate}:`}
          </p>
          <div style={{ maxHeight: 300, overflowY: "auto", border: "1px solid var(--border)", borderRadius: 8, marginBottom: 16 }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
              <thead>
                <tr style={{ background: "var(--bg-panel)" }}>
                  <th style={{ padding: "6px 10px", textAlign: "left", color: "var(--text-muted)", fontWeight: 600 }}>Order</th>
                  <th style={{ padding: "6px 10px", textAlign: "left", color: "var(--text-muted)", fontWeight: 600 }}>Vendor</th>
                  <th style={{ padding: "6px 10px", textAlign: "left", color: "var(--text-muted)", fontWeight: 600 }}>Description</th>
                  <th style={{ padding: "6px 10px", textAlign: "right", color: "var(--text-muted)", fontWeight: 600 }}>Total</th>
                  <th style={{ padding: "6px 10px", textAlign: "right", color: "var(--text-muted)", fontWeight: 600 }}>Paying</th>
                  <th style={{ padding: "6px 10px", textAlign: "center", color: "var(--text-muted)", fontWeight: 600 }}>Current</th>
                </tr>
              </thead>
              <tbody>
                {bulkPayConfirm.expenses.map(e => (
                  <tr key={e._id} style={{ borderTop: "1px solid var(--border)" }}>
                    <td style={{ padding: "6px 10px", color: "#60a5fa" }}>{e.orderRef ? `#${e.orderRef}` : "—"}</td>
                    <td style={{ padding: "6px 10px", color: "var(--text-secondary)" }}>{e.vendor || "—"}</td>
                    <td style={{ padding: "6px 10px", color: "var(--text-primary)", maxWidth: 200, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
                      title={e.description}>{e.description || "—"}</td>
                    <td style={{ padding: "6px 10px", textAlign: "right", fontWeight: 600 }}>{fmt$(e.amount)}</td>
                    <td style={{ padding: "6px 10px", textAlign: "right" }}>
                      {bulkPayConfirm.action !== "unpay" ? (
                        <input
                          type="number" min="0.01" step="0.01"
                          value={bulkAmtOverrides[e._id] ?? String(e.amount)}
                          onChange={ev => setBulkAmtOverrides(o => ({ ...o, [e._id]: ev.target.value }))}
                          style={{ width: 72, padding: "3px 6px", borderRadius: 5, border: "1px solid var(--border)",
                            background: "var(--bg-base)", color:
                              parseFloat(bulkAmtOverrides[e._id] ?? e.amount) < e.amount ? "#f97316" : "var(--text-primary)",
                            fontSize: 12, textAlign: "right" }} />
                      ) : <span style={{ color: "var(--text-muted)" }}>—</span>}
                    </td>
                    <td style={{ padding: "6px 10px", textAlign: "center" }}>
                      <span style={{ fontSize: 10, padding: "1px 6px", borderRadius: 4, fontWeight: 600,
                        background: e.status === "paid" ? "#34d39922" : "#f8717122",
                        color: e.status === "paid" ? "#34d399" : "#f87171" }}>
                        {e.status}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {bulkPayConfirm.action !== "unpay" && payMethod === "Check" && (
            <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 14 }}>
              <label style={{ fontSize: 13, color: "var(--text-secondary)", whiteSpace: "nowrap" }}>Check #</label>
              <input
                value={payCheckNo}
                onChange={e => setPayCheckNo(e.target.value)}
                placeholder="Required"
                autoFocus
                style={{ flex: 1, padding: "8px 12px", borderRadius: 7, border: `1px solid ${payCheckNo.trim() ? "var(--border)" : "var(--warning)"}`, background: "var(--bg-elevated)", color: "var(--text-primary)", fontSize: 14, fontWeight: 600 }}
              />
            </div>
          )}
          <div style={{ display: "flex", gap: 10, justifyContent: "flex-end" }}>
            <button onClick={() => setBulkPayConfirm(null)} style={{
              background: "var(--border)", color: "var(--text-secondary)", border: "none", borderRadius: 7,
              padding: "8px 18px", fontSize: 13, cursor: "pointer",
            }}>Cancel</button>
            <button onClick={() => executeBulkAction(bulkPayConfirm.action)}
              disabled={bulkPayConfirm.action !== "unpay" && payMethod === "Check" && !payCheckNo.trim()}
              style={{
                background: bulkPayConfirm.action === "unpay" ? "#dc2626" : "#059669",
                color: "#fff", border: "none", borderRadius: 7,
                padding: "8px 20px", fontSize: 13, fontWeight: 700, cursor: "pointer",
                opacity: (bulkPayConfirm.action !== "unpay" && payMethod === "Check" && !payCheckNo.trim()) ? 0.4 : 1,
              }}>
              {bulkPayConfirm.action === "unpay" ? `↩ Confirm Mark Unpaid` : `✅ Confirm Mark Paid`}
              {bulkPayConfirm.action !== "unpay" && payMethod === "Check" && !payCheckNo.trim() && <span style={{ display: "block", fontSize: 10, fontWeight: 400 }}>Enter check # first</span>}
            </button>
          </div>
        </Modal>
      )}

      {/* ── Existing bill picker (for payment proof matching) ── */}
      {expPicker && (
        <Modal title="Pick an Existing Bill to Mark Paid" onClose={() => setExpPicker(null)}>
          <input
            value={expPickerSearch}
            onChange={e => {
              setExpPickerSearch(e.target.value);
              const q = e.target.value.toLowerCase();
              // filter client-side
            }}
            placeholder="Search by order #, VIN, description, vendor…"
            autoFocus
            style={{ width:"100%", padding:"8px 12px", borderRadius:7, border:"1px solid var(--border)", background:"var(--bg-elevated)", color:"var(--text-primary)", fontSize:13, boxSizing:"border-box", marginBottom:10 }}
          />
          {expPickerLoading && <p style={{ color:"var(--text-muted)", fontSize:13 }}>Loading…</p>}
          <div style={{ maxHeight:360, overflowY:"auto", border:"1px solid var(--border)", borderRadius:8 }}>
            <table style={{ width:"100%", borderCollapse:"collapse", fontSize:12 }}>
              <thead style={{ position:"sticky", top:0, background:"var(--bg-panel)" }}>
                <tr>
                  {["Order","Vendor","Description","Amount","Status"].map(h => (
                    <th key={h} style={{ padding:"6px 10px", textAlign:"left", color:"var(--text-muted)", fontWeight:600, borderBottom:"1px solid var(--border)" }}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {(() => {
                  const q = expPickerSearch.toLowerCase();
                  const filtered = expPickerResults.filter(e =>
                    !q ||
                    (e.orderRef || "").toLowerCase().includes(q) ||
                    (e.vendor || "").toLowerCase().includes(q) ||
                    (e.description || "").toLowerCase().includes(q) ||
                    (e.vin || "").toLowerCase().includes(q) ||
                    String(e.amount || "").includes(q)
                  );
                  if (!filtered.length) return (
                    <tr><td colSpan={5} style={{ padding:"20px", textAlign:"center", color:"var(--text-muted)" }}>No unpaid bills found.</td></tr>
                  );
                  return filtered.map(e => (
                    <tr key={e._id} onClick={() => selectExistingExp(e)}
                      style={{ borderTop:"1px solid var(--border)", cursor:"pointer" }}
                      onMouseEnter={ev => ev.currentTarget.style.background = "var(--bg-hover)"}
                      onMouseLeave={ev => ev.currentTarget.style.background = ""}>
                      <td style={{ padding:"7px 10px", color:"#60a5fa", fontWeight:600 }}>{e.orderRef ? `#${e.orderRef}` : "—"}</td>
                      <td style={{ padding:"7px 10px", color:"var(--text-secondary)" }}>{e.vendor || "—"}</td>
                      <td style={{ padding:"7px 10px", color:"var(--text-primary)", maxWidth:220, overflow:"hidden", textOverflow:"ellipsis", whiteSpace:"nowrap" }} title={e.description}>{e.description || "—"}</td>
                      <td style={{ padding:"7px 10px", color:"#34d399", fontWeight:700, whiteSpace:"nowrap" }}>{fmt$(e.amount)}</td>
                      <td style={{ padding:"7px 10px" }}>
                        <span style={{ fontSize:10, padding:"2px 6px", borderRadius:4, fontWeight:600, background:"#f8717122", color:"#f87171" }}>{e.status}</span>
                      </td>
                    </tr>
                  ));
                })()}
              </tbody>
            </table>
          </div>
          <p style={{ fontSize:11, color:"var(--text-muted)", marginTop:8, marginBottom:0 }}>
            Click a row to select it — the proof will be attached and the bill marked paid.
          </p>
        </Modal>
      )}

      {/* ── Assign orphaned expense to order ── */}
      {assignModal && (
        <Modal title="Assign to Order" onClose={() => { setAssignModal(null); setAssignRef(""); setAssignMsg(""); }}>
          <p style={{ color: "var(--text-muted)", fontSize: 13, marginTop: 0 }}>
            <strong style={{ color: "var(--text-primary)" }}>{assignModal.description}</strong><br />
            {assignModal.vendor} — {fmt$(assignModal.amount)}
          </p>
          <label style={{ fontSize: 12, color: "var(--text-muted)", display: "block", marginBottom: 4 }}>Order Reference #</label>
          <input
            value={assignRef}
            onChange={e => setAssignRef(e.target.value)}
            onKeyDown={e => e.key === "Enter" && assignToOrder()}
            placeholder="e.g. 13929"
            autoFocus
            style={{ width: "100%", padding: "9px 12px", borderRadius: 7, border: "1px solid var(--border)",
              background: "var(--bg-elevated)", color: "var(--text-primary)", fontSize: 14, boxSizing: "border-box" }}
          />
          {assignMsg && <p style={{ color: "#f87171", fontSize: 12, marginTop: 6 }}>{assignMsg}</p>}
          <div style={{ display: "flex", gap: 10, justifyContent: "flex-end", marginTop: 14 }}>
            <button onClick={() => { setAssignModal(null); setAssignRef(""); setAssignMsg(""); }} style={{
              background: "var(--border)", color: "var(--text-secondary)", border: "none", borderRadius: 7,
              padding: "8px 18px", fontSize: 13, cursor: "pointer",
            }}>Cancel</button>
            <button onClick={assignToOrder} disabled={assignSaving || !assignRef.trim()} style={{
              background: "var(--warning)", color: "#000", border: "none", borderRadius: 7,
              padding: "8px 20px", fontSize: 13, fontWeight: 700, cursor: "pointer", opacity: assignSaving ? 0.6 : 1,
            }}>
              {assignSaving ? "Saving…" : "🔗 Assign"}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
