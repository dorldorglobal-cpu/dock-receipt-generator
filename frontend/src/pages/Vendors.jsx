const API = import.meta.env.VITE_API_URL || "http://localhost:4000";

import { useEffect, useState, useRef } from "react";


const CATEGORIES = [
  "Towing / Transport",
  "Ocean Freight",
  "Port / Terminal Fees",
  "Loaders & Warehouses",
  "Software",
  "Legal Fees",
  "Office & Admin",
  "General Overhead",
  "Ghana Office",
  "No Title Fee",
];

const CAT_COLORS = {
  "Towing / Transport":   "#60a5fa",
  "Ocean Freight":        "#34d399",
  "Port / Terminal Fees": "#a78bfa",
  "Loaders & Warehouses": "#fb923c",
  "Software":             "#38bdf8",
  "Legal Fees":           "#f472b6",
  "Office & Admin":       "#fbbf24",
  "General Overhead":     "var(--text-secondary)",
  "Ghana Office":         "#22c55e",
  "No Title Fee":         "#e11d48",
};

function fmt$(n) {
  if (!n) return "$0.00";
  return "$" + Number(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function todayISO() { return new Date().toISOString().slice(0, 10); }

// ── Modal shell ───────────────────────────────────────────────────────────────
function Modal({ title, onClose, children, wide }) {
  useEffect(() => {
    const h = (e) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [onClose]);
  return (
    <div style={{ position:"fixed",inset:0,background:"rgba(0,0,0,0.65)",display:"flex",alignItems:"center",justifyContent:"center",zIndex:1000,padding:16 }}
      onClick={onClose}>
      <div style={{ background:"var(--bg-panel)",borderRadius:12,padding:28,width:"100%",maxWidth:wide?780:600,maxHeight:"92vh",overflowY:"auto",boxShadow:"0 24px 60px rgba(0,0,0,0.5)" }}
        onClick={e=>e.stopPropagation()}>
        <div style={{ display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:20 }}>
          <h2 style={{ margin:0,fontSize:18,color:"var(--text-primary)" }}>{title}</h2>
          <button onClick={onClose} style={{ background:"none",border:"none",color:"var(--text-secondary)",fontSize:22,cursor:"pointer",lineHeight:1 }}>✕</button>
        </div>
        {children}
      </div>
    </div>
  );
}

const inputStyle = { width:"100%",padding:"8px 10px",background:"var(--bg-elevated)",border:"1px solid var(--border)",borderRadius:6,color:"var(--text-primary)",fontSize:13,boxSizing:"border-box",marginTop:4 };
const labelStyle = { display:"block",fontSize:12,color:"var(--text-secondary)",marginBottom:2 };

// ── Bank details (account / routing are stored encrypted; only last 4 come back) ──
function BankFields({ form, setForm, inp }) {
  const [shown, setShown] = useState(null);   // { account, routing } once revealed
  const [busy, setBusy] = useState(false);
  const onFile = form.bankAccountLast4 || form.bankRoutingLast4;
  const reveal = async () => {
    if (shown) { setShown(null); return; }
    setBusy(true);
    try {
      const r = await fetch(`${API}/api/vendors/${form._id}/bank`);
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "Failed");
      setShown(d);
    } catch (e) { alert(e.message); }
    setBusy(false);
  };
  const copy = t => { try { navigator.clipboard.writeText(t); } catch {} };
  const mono = { fontFamily:"monospace", letterSpacing:0.5 };
  return (
    <div style={{ gridColumn:"1/-1", border:"1px solid var(--border)", borderRadius:8, padding:"10px 12px", marginTop:4 }}>
      <div style={{ display:"flex", alignItems:"center", gap:10, marginBottom:8 }}>
        <strong style={{ fontSize:13, color:"var(--text-primary)" }}>🏦 Bank details</strong>
        <span style={{ fontSize:11, color:"var(--text-muted)" }}>Stored encrypted. Lists show only the last 4.</span>
      </div>
      {onFile && !form.bankClear && (
        <div style={{ display:"flex", alignItems:"center", gap:10, flexWrap:"wrap", fontSize:13, marginBottom:10, padding:"8px 10px", borderRadius:6, background:"rgba(22,163,74,0.08)" }}>
          <span>On file: Acct <b style={mono}>{shown ? shown.account : `•••• ${form.bankAccountLast4 || "—"}`}</b>
            {shown?.account && <button type="button" onClick={()=>copy(shown.account)} style={linkBtn}>copy</button>}
          </span>
          <span>Routing <b style={mono}>{shown ? shown.routing : `•••• ${form.bankRoutingLast4 || "—"}`}</b>
            {shown?.routing && <button type="button" onClick={()=>copy(shown.routing)} style={linkBtn}>copy</button>}
          </span>
          {form._id && <button type="button" onClick={reveal} disabled={busy} style={{ ...linkBtn, fontWeight:600 }}>{busy ? "…" : shown ? "Hide" : "Show"}</button>}
          <button type="button" onClick={()=>{ if (window.confirm("Remove the saved account and routing numbers?")) setForm(f=>({...f, bankClear:true, bankAccount:"", bankRouting:""})); }}
            style={{ ...linkBtn, color:"#dc2626", marginLeft:"auto" }}>Remove</button>
        </div>
      )}
      {form.bankClear && <div style={{ fontSize:12, color:"#dc2626", marginBottom:8 }}>Saved numbers will be removed when you save. <button type="button" onClick={()=>setForm(f=>({...f, bankClear:false}))} style={linkBtn}>undo</button></div>}
      <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:10 }}>
        <label style={labelStyle}>Bank name <input {...inp("bankName")} style={inputStyle} placeholder="e.g. Chase" /></label>
        <label style={labelStyle}>Name on account <input {...inp("bankAccountName")} style={inputStyle} /></label>
        <label style={labelStyle}>{onFile ? "New account # (blank = keep)" : "Account #"}
          <input {...inp("bankAccount")} autoComplete="off" inputMode="numeric" style={{ ...inputStyle, ...mono }} disabled={form.bankClear} />
        </label>
        <label style={labelStyle}>{onFile ? "New routing # (blank = keep)" : "Routing # (ABA, 9 digits)"}
          <input {...inp("bankRouting")} autoComplete="off" inputMode="numeric" maxLength={11} style={{ ...inputStyle, ...mono }} disabled={form.bankClear} />
        </label>
        <label style={labelStyle}>Account type
          <select {...inp("bankAccountType")} style={inputStyle}>
            <option value="">—</option><option>Checking</option><option>Savings</option>
          </select>
        </label>
      </div>
    </div>
  );
}
const linkBtn = { background:"none", border:"none", color:"#2563eb", cursor:"pointer", fontSize:12, padding:"0 4px" };

// ── Import bank details from Excel / CSV: upload → preview (nothing saved) → save ──
const BANK_STATUS = {
  "match":       ["Matched", "#16a34a"],
  "match-bills": ["Matched (vendor from bills, will be created)", "#16a34a"],
  "not found":   ["No vendor with this name", "#b45309"],
  "bad":         ["Problem", "#dc2626"],
  "duplicate":   ["Duplicate", "#6b7280"],
};
function BankImport({ onDone }) {
  const [busy, setBusy] = useState(false);
  const [data, setData] = useState(null);   // { sheets, rows }
  const [drag, setDrag] = useState(false);
  const [msg, setMsg]   = useState("");
  const upload = async (file) => {
    if (!file) return;
    setBusy(true); setMsg(""); setData(null);
    try {
      const fd = new FormData(); fd.append("file", file);
      const r = await fetch(`${API}/api/vendors/bank-import/preview`, { method:"POST", body: fd });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "Failed");
      setData(d);
      if (!d.rows.length) setMsg("❌ No rows found. The sheet needs a vendor/company name column and an account number column.");
    } catch (e) { setMsg("❌ " + e.message); }
    setBusy(false);
  };
  const keepRows = (data?.rows || []).filter(r => r.keep);
  const save = async () => {
    if (!keepRows.length) return;
    const replacing = keepRows.filter(r => r.existingLast4 && r.existingLast4 !== r.accountLast4).length;
    if (!window.confirm(`Save bank details for ${keepRows.length} vendor(s)?${replacing ? `\n\n${replacing} already have a different account on file — it will be replaced.` : ""}`)) return;
    setBusy(true);
    try {
      const r = await fetch(`${API}/api/vendors/bank-import/apply`, { method:"POST", headers:{"Content-Type":"application/json"},
        body: JSON.stringify({ rows: keepRows.map(({ vendorName, vendorId, account, routing, bankName, holder, accountType }) => ({ vendorName, vendorId, account, routing, bankName, holder, accountType })) }) });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "Failed");
      setData(null);   // numbers no longer held in the page
      setMsg(`✅ Saved bank details for ${d.saved} vendor(s)${d.errors?.length ? ` · ❌ ${d.errors.join("; ")}` : ""}`);
      if (!d.errors?.length) setTimeout(onDone, 1500);
    } catch (e) { setMsg("❌ " + e.message); }
    setBusy(false);
  };
  const cell = { padding:"6px 8px", borderBottom:"1px solid var(--border)", fontSize:12, verticalAlign:"top" };
  return (
    <div>
      <p style={{ fontSize:13, color:"var(--text-secondary)", marginTop:0 }}>
        Upload the Excel or CSV. It needs a <b>vendor / company name</b> column and an <b>account number</b> column;
        routing #, bank name, name on account and account type are picked up if they're there. Every sheet is read.
        You'll see a preview first, and nothing is saved until you click Save.
      </p>
      <label
        onDragOver={e => { e.preventDefault(); setDrag(true); }}
        onDragLeave={() => setDrag(false)}
        onDrop={e => { e.preventDefault(); setDrag(false); if (!busy) upload(e.dataTransfer.files?.[0]); }}
        style={{ display:"block", border:`2px dashed ${drag ? "#15803d" : "var(--border)"}`, borderRadius:10, padding:"22px 16px", textAlign:"center",
          background: drag ? "rgba(21,128,61,0.08)" : "var(--bg-elevated)", cursor: busy ? "default" : "pointer", fontSize:13, color:"var(--text-secondary)" }}>
        <input type="file" accept=".xlsx,.xls,.csv" disabled={busy} style={{ display:"none" }}
          onChange={e => { upload(e.target.files?.[0]); e.target.value = ""; }} />
        {busy ? "Working…" : <>📥 <b>Drop the Excel / CSV here</b> or <span style={{ color:"#2563eb", textDecoration:"underline" }}>choose a file</span></>}
      </label>
      {msg && <div style={{ marginTop:10, fontSize:13, color: msg.startsWith("❌") ? "#dc2626" : "#16a34a" }}>{msg}</div>}
      {data && (
        <>
          <div style={{ fontSize:12, color:"var(--text-muted)", margin:"10px 0" }}>
            {data.sheets.map(s => <div key={s.sheet}>Sheet “{s.sheet}”: {s.skipped || Object.entries(s.columns).map(([k, h]) => `${k} = “${h}”`).join(", ")}</div>)}
          </div>
          {data.rows.length > 0 && (
            <div style={{ maxHeight:420, overflow:"auto", border:"1px solid var(--border)", borderRadius:8 }}>
              <table style={{ width:"100%", borderCollapse:"collapse" }}>
                <thead><tr style={{ background:"var(--bg-elevated)", position:"sticky", top:0 }}>
                  {["", "In file", "Vendor in app", "Bank", "Acct", "Routing", "Status"].map(h => <th key={h} style={{ ...cell, textAlign:"left", fontWeight:600 }}>{h}</th>)}
                </tr></thead>
                <tbody>
                  {data.rows.map((r, i) => {
                    const [label, color] = BANK_STATUS[r.status] || [r.status, "#6b7280"];
                    const canKeep = r.status === "match" || r.status === "match-bills";
                    return (
                      <tr key={i} style={{ opacity: r.keep ? 1 : 0.55 }}>
                        <td style={cell}><input type="checkbox" disabled={!canKeep} checked={!!r.keep}
                          onChange={e => setData(d => ({ ...d, rows: d.rows.map((x, j) => j === i ? { ...x, keep: e.target.checked } : x) }))} /></td>
                        <td style={cell}>{r.name || "—"}<div style={{ fontSize:11, color:"var(--text-muted)" }}>{r.sheet} row {r.line}</div></td>
                        <td style={cell}>{r.vendorName || "—"}</td>
                        <td style={cell}>{r.bankName || "—"}{r.holder && <div style={{ fontSize:11, color:"var(--text-muted)" }}>{r.holder}</div>}</td>
                        <td style={{ ...cell, fontFamily:"monospace" }}>{r.accountLast4 ? `••${r.accountLast4}` : "—"}
                          {r.existingLast4 && <div style={{ fontSize:11, color: r.existingLast4 === r.accountLast4 ? "var(--text-muted)" : "#b45309" }}>{r.existingLast4 === r.accountLast4 ? "same as on file" : `replaces ••${r.existingLast4}`}</div>}</td>
                        <td style={{ ...cell, fontFamily:"monospace" }}>{r.routingLast4 ? `••${r.routingLast4}` : "—"}</td>
                        <td style={{ ...cell, color, fontWeight:600 }}>{label}{r.error && <div style={{ fontWeight:400, fontSize:11 }}>{r.error}</div>}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          <div style={{ display:"flex", alignItems:"center", gap:12, marginTop:12 }}>
            <button onClick={save} disabled={busy || !keepRows.length}
              style={{ background:"#15803d", color:"#fff", border:"none", borderRadius:8, padding:"9px 20px", fontSize:13, fontWeight:700, cursor:"pointer", opacity: busy || !keepRows.length ? 0.5 : 1 }}>
              Save {keepRows.length} vendor(s)
            </button>
            <span style={{ fontSize:12, color:"var(--text-muted)" }}>
              {data.rows.filter(r => r.status === "not found").length} not matched · {data.rows.filter(r => r.status === "bad").length} with problems
            </span>
          </div>
        </>
      )}
    </div>
  );
}

// ── Vendor Form ───────────────────────────────────────────────────────────────
const EMPTY_VENDOR = { name:"",contactName:"",phone:"",email:"",address:"",city:"",state:"",zip:"",category:"",notes:"",releaseEmails:"",bankName:"",bankAccountName:"",bankAccountType:"",bankAccount:"",bankRouting:"" };

function VendorForm({ form, setForm, onSubmit, saving, submitLabel="Save Vendor" }) {
  const inp = k => ({ value: form[k]||"", onChange: e => setForm(f=>({...f,[k]:e.target.value})) });
  return (
    <form onSubmit={onSubmit}>
      <div style={{ display:"grid",gridTemplateColumns:"1fr 1fr",gap:12 }}>
        <label style={{ ...labelStyle, gridColumn:"1/-1" }}>
          Vendor Name *
          <input {...inp("name")} required style={inputStyle} placeholder="Company or individual name" />
        </label>
        <label style={labelStyle}>
          Contact Name
          <input {...inp("contactName")} style={inputStyle} placeholder="Primary contact" />
        </label>
        <label style={labelStyle}>
          Phone
          <input {...inp("phone")} style={inputStyle} />
        </label>
        <label style={{ ...labelStyle, gridColumn:"1/-1" }}>
          Email
          <input {...inp("email")} type="email" style={inputStyle} />
        </label>
        <label style={{ ...labelStyle, gridColumn:"1/-1" }}>
          Address
          <input {...inp("address")} style={inputStyle} />
        </label>
        <label style={labelStyle}>City <input {...inp("city")} style={inputStyle} /></label>
        <label style={labelStyle}>State <input {...inp("state")} style={inputStyle} /></label>
        <label style={labelStyle}>Zip <input {...inp("zip")} style={inputStyle} /></label>
        <label style={labelStyle}>
          Category
          <select {...inp("category")} style={inputStyle}>
            <option value="">Select…</option>
            {CATEGORIES.map(c=><option key={c} value={c}>{c}</option>)}
          </select>
        </label>
        <label style={{ ...labelStyle, gridColumn:"1/-1" }}>
          Notes
          <textarea {...inp("notes")} rows={2} style={{ ...inputStyle,resize:"vertical" }} />
        </label>
        <label style={{ ...labelStyle, gridColumn:"1/-1" }}>
          Release emails <span style={{ fontWeight:400, color:"var(--text-muted)" }}>— who gets "PAYMENT FOR RELEASES" after we pay them (carriers / container loaders). One per line.</span>
          <textarea {...inp("releaseEmails")} rows={3} style={{ ...inputStyle,resize:"vertical", fontFamily:"monospace", fontSize:12 }}
            placeholder={'Name <name@company.com>\naccounting@company.com'} />
        </label>
        <BankFields form={form} setForm={setForm} inp={inp} />
      </div>
      <div style={{ display:"flex",justifyContent:"flex-end",marginTop:20 }}>
        <button type="submit" disabled={saving} style={{ background:"#3b82f6",color:"#fff",border:"none",borderRadius:7,padding:"9px 22px",fontSize:13,fontWeight:600,cursor:saving?"not-allowed":"pointer",opacity:saving?0.6:1 }}>
          {saving ? "Saving…" : submitLabel}
        </button>
      </div>
    </form>
  );
}

// ── Expense Form (pre-filled from document parse) ─────────────────────────────
const EMPTY_EXPENSE = { category:"", description:"", vendor:"", amount:"", date:todayISO(), orderRef:"", status:"unpaid", paidDate:"", notes:"" };

function ExpenseForm({ form, setForm, onSubmit, saving, receiptFile, setReceiptFile }) {
  const inp = k => ({ value: form[k]||"", onChange: e => setForm(f=>({...f,[k]:e.target.value})) });
  return (
    <form onSubmit={onSubmit}>
      <div style={{ display:"grid",gridTemplateColumns:"1fr 1fr",gap:12 }}>
        <label style={{ ...labelStyle, gridColumn:"1/-1" }}>
          Category *
          <select {...inp("category")} required style={inputStyle}>
            <option value="">Select…</option>
            {CATEGORIES.map(c=><option key={c} value={c}>{c}</option>)}
          </select>
        </label>
        <label style={{ ...labelStyle, gridColumn:"1/-1" }}>
          Description *
          <input {...inp("description")} required style={inputStyle} />
        </label>
        <label style={labelStyle}>
          Vendor *
          <input {...inp("vendor")} required style={inputStyle} />
        </label>
        <label style={labelStyle}>
          Amount ($) *
          <input type="number" min="0" step="0.01" required {...inp("amount")} style={inputStyle} />
        </label>
        <label style={labelStyle}>
          Date *
          <input type="date" {...inp("date")} required style={inputStyle} />
        </label>
        <label style={labelStyle}>
          Order # (optional)
          <input {...inp("orderRef")} style={inputStyle} />
        </label>
        <label style={labelStyle}>
          Status
          <select {...inp("status")} style={inputStyle}>
            <option value="unpaid">Unpaid</option>
            <option value="paid">Paid</option>
          </select>
        </label>
        {form.status === "paid" && (
          <label style={labelStyle}>
            Date Paid
            <input type="date" {...inp("paidDate")} style={inputStyle} />
          </label>
        )}
        <label style={{ ...labelStyle, gridColumn:"1/-1" }}>
          Notes
          <textarea {...inp("notes")} rows={2} style={{ ...inputStyle,resize:"vertical" }} />
        </label>
        <div style={{ gridColumn:"1/-1" }}>
          <div style={labelStyle}>Attach Receipt (optional)</div>
          <input type="file" accept="image/*,.pdf"
            onChange={e=>setReceiptFile(e.target.files[0]||null)}
            style={{ ...inputStyle,padding:"6px 10px",cursor:"pointer" }} />
          {receiptFile && <div style={{ fontSize:11,color:"var(--text-secondary)",marginTop:4 }}>{receiptFile.name}</div>}
        </div>
      </div>
      <div style={{ display:"flex",justifyContent:"flex-end",marginTop:20 }}>
        <button type="submit" disabled={saving} style={{ background:"#3b82f6",color:"#fff",border:"none",borderRadius:7,padding:"9px 22px",fontSize:13,fontWeight:600,cursor:saving?"not-allowed":"pointer",opacity:saving?0.6:1 }}>
          {saving?"Saving…":"Save Expense"}
        </button>
      </div>
    </form>
  );
}

// ── Main Page ─────────────────────────────────────────────────────────────────
export default function Vendors() {
  const [vendors, setVendors]       = useState([]);
  const [loading, setLoading]       = useState(true);
  const [search, setSearch]         = useState("");
  const [filterCat, setFilterCat]   = useState("");

  // Modals
  const [showAdd, setShowAdd]       = useState(false);
  const [editVendor, setEditVendor] = useState(null);
  const [showWave, setShowWave]     = useState(false);
  const [showDoc, setShowDoc]       = useState(false);
  const [detailVendor, setDetailVendor] = useState(null);
  const [confirmDelete, setConfirmDelete] = useState(null);

  // Recover trucker emails from DRs already sent — reviewed before saving
  const [emailReview, setEmailReview] = useState(null); // null = closed; [] = loaded; "loading"
  const [emailPick, setEmailPick]     = useState({});   // vendor → { on, email }
  const [emailSaving, setEmailSaving] = useState(false);
  const [emailMsg, setEmailMsg]       = useState("");
  const openEmailReview = async () => {
    setEmailReview("loading"); setEmailMsg("");
    try {
      const data = await (await fetch(`${API}/api/vendors/email-suggestions`)).json();
      const list = Array.isArray(data) ? data : [];
      setEmailReview(list);
      // Clean suggestions are pre-ticked; flagged ones wait for a look
      setEmailPick(Object.fromEntries(list.map(x => [x.vendor, { on: !x.flags.length, email: x.email }])));
    } catch (e) { setEmailReview([]); setEmailMsg("❌ " + e.message); }
  };
  const saveEmails = async () => {
    const items = Object.entries(emailPick).filter(([, v]) => v.on && v.email.includes("@")).map(([vendor, v]) => ({ vendor, email: v.email }));
    if (!items.length) return;
    setEmailSaving(true); setEmailMsg("");
    try {
      const r = await fetch(`${API}/api/vendors/save-emails`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ items }) });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "Save failed");
      setEmailMsg(`✅ Saved emails for ${d.saved} trucker${d.saved === 1 ? "" : "s"}`);
      fetchVendors();
      await openEmailReview();
    } catch (e) { setEmailMsg("❌ " + e.message); }
    setEmailSaving(false);
  };

  // Merge a duplicate vendor into another
  const [mergeFrom, setMergeFrom]   = useState(null); // vendor row being merged away
  const [mergeInto, setMergeInto]   = useState("");
  const [allNames, setAllNames]     = useState([]);   // every vendor name, for the "merge into" picker
  const [merging, setMerging]       = useState(false);
  const [mergeMsg, setMergeMsg]     = useState("");

  // Wave paste import
  const [wavePaste, setWavePaste]   = useState("");
  const [showBankImport, setShowBankImport] = useState(false);
  const [importing, setImporting]   = useState(false);
  const [importResult, setImportResult] = useState(null);

  // Document parse
  const [docPaste, setDocPaste]     = useState("");
  const [parsing, setParsing]       = useState(false);
  const [parsedData, setParsedData] = useState(null);
  const [vendorForm, setVendorForm] = useState(EMPTY_VENDOR);
  const [expForm, setExpForm]       = useState(EMPTY_EXPENSE);
  const [receiptFile, setReceiptFile] = useState(null);
  const [saving, setSaving]         = useState(false);
  const [parseStep, setParseStep]   = useState("paste"); // "paste" | "confirm"

  // Vendor form (add/edit)
  const [vForm, setVForm]           = useState(EMPTY_VENDOR);
  const [vSaving, setVSaving]       = useState(false);

  // Detail panel
  const [detailExpenses, setDetailExpenses] = useState([]);
  const [detailLoading, setDetailLoading]   = useState(false);

  const fetchVendors = async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (search)    params.set("search", search);
      if (filterCat) params.set("category", filterCat);
      const res  = await fetch(`${API}/api/vendors?${params}`);
      const data = await res.json();
      setVendors(Array.isArray(data) ? data : []);
    } catch(e) { console.error(e); }
    setLoading(false);
  };

  useEffect(() => { fetchVendors(); }, [search, filterCat]);

  // /vendors?edit=<name> (from a bill's vendor link): show that vendor and open its Edit
  const editParam = useRef(new URLSearchParams(window.location.search).get("edit") || "");
  useEffect(() => {
    if (editParam.current) setSearch(editParam.current);
  }, []);
  useEffect(() => {
    const want = editParam.current.trim().toLowerCase();
    if (!want || !vendors.length) return;
    const v = vendors.find(x => (x.name || "").trim().toLowerCase() === want)
           || vendors.find(x => (x.name || "").toLowerCase().includes(want));
    if (!v) return;
    editParam.current = "";
    window.history.replaceState(null, "", window.location.pathname);
    openEdit(v);
  }, [vendors]);

  const openMerge = async (v) => {
    setMergeFrom(v); setMergeInto(""); setMergeMsg("");
    try {
      const data = await (await fetch(`${API}/api/vendors`)).json();
      setAllNames((Array.isArray(data) ? data : []).map(x => x.name).filter(n => n && n.toLowerCase() !== v.name.toLowerCase()));
    } catch { setAllNames([]); }
  };

  const doMerge = async () => {
    setMerging(true); setMergeMsg("");
    try {
      const res  = await fetch(`${API}/api/vendors/merge`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ keepName: mergeInto, mergeName: mergeFrom.name }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Merge failed");
      setMergeFrom(null);
      setDetailVendor(null);
      fetchVendors();
    } catch (e) { setMergeMsg(e.message); }
    setMerging(false);
  };

  // ── Wave import ─────────────────────────────────────────────────────────────
  const doWaveImport = async () => {
    if (!wavePaste.trim()) return;
    setImporting(true);
    try {
      const res  = await fetch(`${API}/api/vendors/import-wave`, {
        method:"POST", headers:{"Content-Type":"application/json"},
        body: JSON.stringify({ text: wavePaste }),
      });
      const data = await res.json();
      setImportResult(data);
      fetchVendors();
    } catch(e) { alert("Import failed"); }
    setImporting(false);
  };

  const closeWave = () => { setShowWave(false); setWavePaste(""); setImportResult(null); };

  // ── Document parse ──────────────────────────────────────────────────────────
  const doParse = async () => {
    if (!docPaste.trim()) return;
    setParsing(true);
    try {
      const res  = await fetch(`${API}/api/vendors/parse-document`, {
        method:"POST", headers:{"Content-Type":"application/json"},
        body: JSON.stringify({ text: docPaste }),
      });
      const data = await res.json();
      setParsedData(data);
      setVendorForm({ ...EMPTY_VENDOR, name: data.vendor||"", contactName: data.contactName||"", phone: data.phone||"", category: data.category||"" });
      setExpForm({ ...EMPTY_EXPENSE, vendor: data.vendor||"", amount: data.amount||"", date: data.date||todayISO(), description: data.description||"", category: data.category||"", orderRef: data.orderRef||"" });
      setParseStep("confirm");
    } catch(e) { alert("Parse failed"); }
    setParsing(false);
  };

  const doSaveVendorAndExpense = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      // 1. Create/find vendor
      if (vendorForm.name.trim()) {
        const checkRes = await fetch(`${API}/api/vendors?search=${encodeURIComponent(vendorForm.name)}`);
        const existing = await checkRes.json();
        const match = existing.find(v => v.name.toLowerCase() === vendorForm.name.toLowerCase());
        if (!match) {
          await fetch(`${API}/api/vendors`, { method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify(vendorForm) });
        }
      }

      // 2. Create expense
      const fd = new FormData();
      Object.entries(expForm).forEach(([k,v]) => v!=null && fd.append(k,v));
      if (receiptFile) fd.append("receipt", receiptFile);
      const expRes = await fetch(`${API}/api/expenses`, { method:"POST", body: fd });
      if (!expRes.ok) { const err=await expRes.json(); alert(err.error||"Expense save failed"); setSaving(false); return; }

      setShowDoc(false);
      setDocPaste(""); setParsedData(null); setParseStep("paste");
      setVendorForm(EMPTY_VENDOR); setExpForm(EMPTY_EXPENSE); setReceiptFile(null);
      fetchVendors();
    } catch(err) { alert("Error: "+err.message); }
    setSaving(false);
  };

  const closeDoc = () => { setShowDoc(false); setDocPaste(""); setParsedData(null); setParseStep("paste"); setVendorForm(EMPTY_VENDOR); setExpForm(EMPTY_EXPENSE); };

  // ── Add / Edit vendor ───────────────────────────────────────────────────────
  const openAdd = () => { setVForm(EMPTY_VENDOR); setShowAdd(true); };
  const openEdit = (v) => { setEditVendor(v); setVForm({ name:v.name||"",contactName:v.contactName||"",phone:v.phone||"",email:v.email||"",address:v.address||"",city:v.city||"",state:v.state||"",zip:v.zip||"",category:v.category||"",notes:v.notes||"",releaseEmails:v.releaseEmails||"",
    _id:v._id, bankName:v.bankName||"", bankAccountName:v.bankAccountName||"", bankAccountType:v.bankAccountType||"",
    bankAccountLast4:v.bankAccountLast4||"", bankRoutingLast4:v.bankRoutingLast4||"", bankAccount:"", bankRouting:"" }); };

  const saveVendor = async (e) => {
    e.preventDefault(); setVSaving(true);
    try {
      // A vendor that only exists on bills has no record (_id null) yet — saving creates it
      const url    = editVendor?._id ? `${API}/api/vendors/${editVendor._id}` : `${API}/api/vendors`;
      const method = editVendor?._id ? "PUT" : "POST";
      const res    = await fetch(url, { method, headers:{"Content-Type":"application/json"}, body: JSON.stringify(vForm) });
      if (!res.ok) { const err=await res.json(); alert(err.error||"Save failed"); setVSaving(false); return; }
      setShowAdd(false); setEditVendor(null); fetchVendors();
    } catch(err) { alert("Error"); }
    setVSaving(false);
  };

  // ── Detail panel ────────────────────────────────────────────────────────────
  const openDetail = async (v) => {
    setDetailVendor(v); setDetailLoading(true);
    try {
      const res  = await fetch(`${API}/api/vendors/${v._id}/expenses`);
      const data = await res.json();
      setDetailExpenses(Array.isArray(data) ? data : []);
    } catch(e) { setDetailExpenses([]); }
    setDetailLoading(false);
  };

  // ── Delete ───────────────────────────────────────────────────────────────────
  const doDelete = async (id) => {
    const res = await fetch(`${API}/api/vendors/${id}`, { method:"DELETE" });
    const data = await res.json();
    if (!res.ok) { alert(data.error); return; }
    setConfirmDelete(null);
    if (detailVendor?._id === id) setDetailVendor(null);
    fetchVendors();
  };

  const td = { padding:"11px 14px",fontSize:13,color:"var(--text-primary)",borderTop:"1px solid var(--bg-panel)" };
  const th = { padding:"10px 14px",textAlign:"left",color:"var(--text-secondary)",fontSize:12,fontWeight:600,whiteSpace:"nowrap" };

  return (
    <div style={{ padding:"28px 32px",maxWidth:1300,margin:"0 auto" }}>

      {/* Header */}
      <div style={{ display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:24 }}>
        <div>
          <h1 style={{ margin:0,fontSize:24,fontWeight:700,color:"var(--text-primary)" }}>Vendors</h1>
          <p style={{ margin:"4px 0 0",color:"var(--text-secondary)",fontSize:13 }}>
            {vendors.length} vendor{vendors.length!==1?"s":""} · manage contacts &amp; track spending
          </p>
        </div>
        <div style={{ display:"flex",gap:10 }}>
          <button onClick={openEmailReview} title="Find trucker emails from DRs you've already sent" style={{ background:"var(--bg-panel)",color:"var(--text-secondary)",border:"1px solid var(--border)",borderRadius:8,padding:"10px 18px",fontSize:13,fontWeight:600,cursor:"pointer" }}>
            📧 Recover trucker emails
          </button>
          <button onClick={() => { setParseStep("paste"); setShowDoc(true); }} style={{ background:"#7c3aed",color:"#fff",border:"none",borderRadius:8,padding:"10px 18px",fontSize:13,fontWeight:600,cursor:"pointer" }}>
            📄 Add from Invoice / Dispatch
          </button>
          <button onClick={() => setShowWave(true)} style={{ background:"#0f766e",color:"#fff",border:"none",borderRadius:8,padding:"10px 18px",fontSize:13,fontWeight:600,cursor:"pointer" }}>
            🌊 Import from Wave
          </button>
          <button onClick={() => setShowBankImport(true)} style={{ background:"#15803d",color:"#fff",border:"none",borderRadius:8,padding:"10px 18px",fontSize:13,fontWeight:600,cursor:"pointer" }}>
            🏦 Import bank details
          </button>
          <button onClick={openAdd} style={{ background:"#3b82f6",color:"#fff",border:"none",borderRadius:8,padding:"10px 18px",fontSize:13,fontWeight:600,cursor:"pointer" }}>
            + Add Vendor
          </button>
        </div>
      </div>

      {/* Filters */}
      <div style={{ display:"flex",gap:10,marginBottom:18 }}>
        <input placeholder="Search vendors…" value={search} onChange={e=>setSearch(e.target.value)}
          style={{ background:"var(--bg-panel)",border:"1px solid var(--border)",borderRadius:7,color:"var(--text-primary)",padding:"8px 12px",fontSize:13,width:260 }} />
        <select value={filterCat} onChange={e=>setFilterCat(e.target.value)} style={{ background:"var(--bg-panel)",border:"1px solid var(--border)",borderRadius:7,color:filterCat?"var(--text-primary)":"var(--text-secondary)",padding:"8px 12px",fontSize:13 }}>
          <option value="">All Categories</option>
          {CATEGORIES.map(c=><option key={c} value={c}>{c}</option>)}
        </select>
        {(search||filterCat) && (
          <button onClick={()=>{setSearch("");setFilterCat("");}} style={{ background:"none",border:"1px solid var(--border)",borderRadius:7,color:"var(--text-secondary)",padding:"8px 12px",fontSize:12,cursor:"pointer" }}>Clear</button>
        )}
      </div>

      <div style={{ display:"flex",gap:20 }}>
        {/* Vendor Table */}
        <div style={{ flex:1,background:"var(--bg-elevated)",borderRadius:12,overflow:"hidden",border:"1px solid var(--bg-panel)" }}>
          {loading ? (
            <div style={{ padding:40,textAlign:"center",color:"var(--text-muted)" }}>Loading…</div>
          ) : vendors.length === 0 ? (
            <div style={{ padding:60,textAlign:"center" }}>
              <div style={{ fontSize:40,marginBottom:12 }}>🏢</div>
              <div style={{ color:"var(--text-secondary)",fontSize:14,marginBottom:16 }}>No vendors yet</div>
              <div style={{ display:"flex",gap:10,justifyContent:"center" }}>
                <button onClick={()=>setShowWave(true)} style={{ background:"#0f766e",color:"#fff",border:"none",borderRadius:7,padding:"9px 16px",fontSize:13,cursor:"pointer" }}>Import from Wave</button>
                <button onClick={openAdd} style={{ background:"#3b82f6",color:"#fff",border:"none",borderRadius:7,padding:"9px 16px",fontSize:13,cursor:"pointer" }}>Add manually</button>
              </div>
            </div>
          ) : (
            <div style={{ overflowX:"auto" }}>
              <table style={{ width:"100%",borderCollapse:"collapse" }}>
                <thead>
                  <tr style={{ background:"var(--bg-hover)" }}>
                    <th style={th}>Vendor</th>
                    <th style={th}>Category</th>
                    <th style={th}>Email</th>
                    <th style={th}>Phone</th>
                    <th style={{ ...th,textAlign:"right" }}>Total Spent</th>
                    <th style={{ ...th,textAlign:"right" }}>Unpaid</th>
                    <th style={th}># Bills</th>
                    <th style={{ ...th,textAlign:"right" }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {vendors.map(v => (
                    <tr key={v._id || v.name}
                      style={{ background: detailVendor?._id===v._id ? "var(--bg-hover)" : "var(--bg-elevated)", cursor:"pointer" }}
                      onMouseEnter={e=>e.currentTarget.style.background="var(--bg-hover)"}
                      onMouseLeave={e=>e.currentTarget.style.background=detailVendor?._id===v._id?"var(--bg-hover)":"var(--bg-elevated)"}
                      onClick={()=>openDetail(v)}>
                      <td style={td}>
                        <div style={{ fontWeight:600,color:"var(--text-primary)" }}>{v.name}</div>
                        {v.bankAccountLast4 && (
                          <div style={{ fontSize:11, color:"#16a34a", marginTop:2 }} title="Bank details on file (Edit → Show for full numbers)">
                            🏦 {v.bankName ? v.bankName + " · " : ""}acct ••{v.bankAccountLast4}
                          </div>
                        )}
                      </td>
                      <td style={td}>
                        {v.category ? (
                          <span style={{ display:"inline-block",padding:"2px 8px",borderRadius:5,fontSize:11,fontWeight:600,background:(CAT_COLORS[v.category]||"var(--text-secondary)")+"22",color:CAT_COLORS[v.category]||"var(--text-secondary)",whiteSpace:"nowrap" }}>
                            {v.category}
                          </span>
                        ) : <span style={{ color:"#4b5563",fontSize:12 }}>—</span>}
                      </td>
                      <td style={{ ...td, color: v.email ? "var(--text-primary)" : "var(--text-muted)", wordBreak:"break-all" }}>{v.email||"—"}</td>
                      <td style={{ ...td,color:"var(--text-secondary)" }}>{v.phone||"—"}</td>
                      <td style={{ ...td,textAlign:"right",fontWeight:600,color:"var(--text-primary)" }}>{fmt$(v.totalPaid)}</td>
                      <td style={{ ...td,textAlign:"right" }}>
                        {v.unpaidAmount > 0 ? (
                          <span style={{ color:"#f87171",fontWeight:600 }}>{fmt$(v.unpaidAmount)}</span>
                        ) : <span style={{ color:"#4b5563" }}>—</span>}
                      </td>
                      <td style={{ ...td,color:"var(--text-secondary)" }}>{v.expenseCount||0}</td>
                      <td style={{ ...td,textAlign:"right" }}>
                        <div style={{ display:"flex",gap:6,justifyContent:"flex-end" }} onClick={e=>e.stopPropagation()}>
                          <button onClick={()=>openEdit(v)} style={{ background:"#3b82f620",color:"#60a5fa",border:"none",borderRadius:5,padding:"4px 10px",fontSize:11,cursor:"pointer" }}>Edit</button>
                          <button onClick={()=>openMerge(v)} title="Merge this vendor into another (duplicates)" style={{ background:"#a78bfa20",color:"#a78bfa",border:"none",borderRadius:5,padding:"4px 10px",fontSize:11,cursor:"pointer" }}>Merge</button>
                          <button onClick={()=>setConfirmDelete(v)} style={{ background:"#f8717120",color:"#f87171",border:"none",borderRadius:5,padding:"4px 8px",fontSize:11,cursor:"pointer" }}>✕</button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Detail Panel */}
        {detailVendor && (
          <div style={{ width:360,background:"var(--bg-elevated)",borderRadius:12,border:"1px solid var(--bg-panel)",padding:20,flexShrink:0,maxHeight:"75vh",overflowY:"auto" }}>
            <div style={{ display:"flex",justifyContent:"space-between",alignItems:"flex-start",marginBottom:16 }}>
              <div>
                <div style={{ fontWeight:700,fontSize:16,color:"var(--text-primary)" }}>{detailVendor.name}</div>
                {detailVendor.contactName && <div style={{ fontSize:12,color:"var(--text-secondary)",marginTop:3 }}>{detailVendor.contactName}</div>}
                {detailVendor.phone && <div style={{ fontSize:12,color:"var(--text-secondary)" }}>{detailVendor.phone}</div>}
                {detailVendor.email && <div style={{ fontSize:12,color:"#60a5fa" }}>{detailVendor.email}</div>}
              </div>
              <button onClick={()=>setDetailVendor(null)} style={{ background:"none",border:"none",color:"var(--text-secondary)",fontSize:18,cursor:"pointer" }}>✕</button>
            </div>

            {/* Summary */}
            <div style={{ display:"grid",gridTemplateColumns:"1fr 1fr",gap:10,marginBottom:16 }}>
              <div style={{ background:"var(--bg-hover)",borderRadius:8,padding:"10px 12px" }}>
                <div style={{ fontSize:11,color:"var(--text-secondary)",marginBottom:4 }}>TOTAL SPENT</div>
                <div style={{ fontSize:18,fontWeight:700,color:"var(--text-primary)" }}>{fmt$(detailVendor.totalPaid)}</div>
              </div>
              <div style={{ background:"var(--bg-hover)",borderRadius:8,padding:"10px 12px" }}>
                <div style={{ fontSize:11,color:"var(--text-secondary)",marginBottom:4 }}>UNPAID</div>
                <div style={{ fontSize:18,fontWeight:700,color: detailVendor.unpaidAmount>0?"#f87171":"#34d399" }}>
                  {fmt$(detailVendor.unpaidAmount)}
                </div>
              </div>
            </div>

            <div style={{ fontSize:12,color:"var(--text-secondary)",marginBottom:10,fontWeight:600,textTransform:"uppercase",letterSpacing:"0.05em" }}>
              Expense History
            </div>

            {detailLoading ? (
              <div style={{ color:"var(--text-muted)",fontSize:13,padding:"20px 0",textAlign:"center" }}>Loading…</div>
            ) : detailExpenses.length === 0 ? (
              <div style={{ color:"#4b5563",fontSize:13,textAlign:"center",padding:"20px 0" }}>No expenses recorded yet</div>
            ) : (
              <div style={{ display:"flex",flexDirection:"column",gap:8 }}>
                {detailExpenses.map(e => (
                  <div key={e._id} style={{ background:"var(--bg-hover)",borderRadius:8,padding:"10px 12px" }}>
                    <div style={{ display:"flex",justifyContent:"space-between",alignItems:"flex-start" }}>
                      <div style={{ fontSize:12,color:"var(--text-primary)",fontWeight:500 }}>{e.description}</div>
                      <div style={{ fontSize:13,fontWeight:700,color:"var(--text-primary)",marginLeft:8,flexShrink:0 }}>{fmt$(e.amount)}</div>
                    </div>
                    <div style={{ display:"flex",justifyContent:"space-between",marginTop:5 }}>
                      <span style={{ fontSize:11,color:"var(--text-muted)" }}>
                        {new Date(e.date).toLocaleDateString("en-US",{month:"short",day:"numeric",year:"numeric"})}
                        {e.orderRef ? ` · #${e.orderRef}` : ""}
                      </span>
                      <span style={{ fontSize:11,padding:"1px 6px",borderRadius:4,fontWeight:600,
                        background: e.status==="paid"?"#34d39922":"#f8717122",
                        color: e.status==="paid"?"#34d399":"#f87171" }}>
                        {e.status}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* ── Wave Import Modal ─────────────────────────────────────────────────── */}
      {showWave && (
        <Modal title="🌊 Import Vendors from Wave" onClose={closeWave} wide>
          {!importResult ? (
            <>
              <div style={{ background:"var(--bg-elevated)",border:"1px solid var(--border)",borderRadius:8,padding:14,marginBottom:16 }}>
                <div style={{ fontSize:13,color:"var(--text-secondary)",lineHeight:1.6 }}>
                  <strong style={{ color:"var(--text-primary)" }}>How to export from Wave:</strong><br/>
                  1. Go to <strong>Purchases → Vendors</strong> in Wave<br/>
                  2. Press <code style={{ background:"var(--bg-panel)",padding:"1px 5px",borderRadius:3,color:"#60a5fa" }}>Ctrl+A</code> to select all, then <code style={{ background:"var(--bg-panel)",padding:"1px 5px",borderRadius:3,color:"#60a5fa" }}>Ctrl+C</code> to copy<br/>
                  3. Paste below — the app will extract all vendor names automatically
                </div>
              </div>
              <label style={labelStyle}>
                Paste Wave vendors page text here:
                <textarea
                  value={wavePaste}
                  onChange={e=>setWavePaste(e.target.value)}
                  rows={12}
                  placeholder={"Paste the copied text from your Wave Vendors page here…\n\nExample:\nVendor\n10 AUTO TRANSPORT LLC\nTony Taiwo\nNot available\nCreate bill\n\nVendor\n1Burgos Transport LLC\n..."}
                  style={{ ...inputStyle,resize:"vertical",fontFamily:"monospace",fontSize:12 }}
                />
              </label>
              <div style={{ display:"flex",justifyContent:"flex-end",marginTop:16,gap:10 }}>
                <button onClick={closeWave} style={{ background:"var(--border)",color:"var(--text-secondary)",border:"none",borderRadius:7,padding:"9px 18px",fontSize:13,cursor:"pointer" }}>Cancel</button>
                <button onClick={doWaveImport} disabled={importing||!wavePaste.trim()} style={{ background:"#0f766e",color:"#fff",border:"none",borderRadius:7,padding:"9px 22px",fontSize:13,fontWeight:600,cursor:"pointer",opacity:importing||!wavePaste.trim()?0.5:1 }}>
                  {importing ? "Importing…" : "Import Vendors"}
                </button>
              </div>
            </>
          ) : (
            <div style={{ textAlign:"center",padding:"20px 0" }}>
              <div style={{ fontSize:48,marginBottom:12 }}>✅</div>
              <div style={{ fontSize:20,fontWeight:700,color:"var(--text-primary)",marginBottom:8 }}>Import Complete</div>
              <div style={{ display:"flex",justifyContent:"center",gap:24,marginBottom:20 }}>
                <div style={{ textAlign:"center" }}>
                  <div style={{ fontSize:28,fontWeight:700,color:"#34d399" }}>{importResult.created}</div>
                  <div style={{ fontSize:12,color:"var(--text-secondary)" }}>Created</div>
                </div>
                <div style={{ textAlign:"center" }}>
                  <div style={{ fontSize:28,fontWeight:700,color:"var(--text-secondary)" }}>{importResult.skipped}</div>
                  <div style={{ fontSize:12,color:"var(--text-secondary)" }}>Already existed</div>
                </div>
                <div style={{ textAlign:"center" }}>
                  <div style={{ fontSize:28,fontWeight:700,color:"var(--text-primary)" }}>{importResult.total}</div>
                  <div style={{ fontSize:12,color:"var(--text-secondary)" }}>Total parsed</div>
                </div>
              </div>
              <button onClick={closeWave} style={{ background:"#3b82f6",color:"#fff",border:"none",borderRadius:7,padding:"10px 28px",fontSize:14,fontWeight:600,cursor:"pointer" }}>Done</button>
            </div>
          )}
        </Modal>
      )}

      {/* ── Recover trucker emails ───────────────────────────────────────────── */}
      {emailReview && (
        <Modal title="📧 Recover trucker emails" onClose={() => setEmailReview(null)} wide>
          {emailReview === "loading" ? (
            <p style={{ color:"var(--text-muted)" }}>Looking through DRs you've sent…</p>
          ) : (() => {
            const list = emailReview;
            const onCount = list.filter(x => emailPick[x.vendor]?.on && (emailPick[x.vendor]?.email || "").includes("@")).length;
            const flagged = list.filter(x => x.flags.length).length;
            const setAll = (fn) => setEmailPick(p => Object.fromEntries(list.map(x => [x.vendor, { ...p[x.vendor], on: fn(x) }])));
            return (<>
              <p style={{ margin:"0 0 10px",fontSize:13,color:"var(--text-secondary)" }}>
                Emails found on DRs already sent, for <strong>{list.length}</strong> trucker{list.length === 1 ? "" : "s"} with none on file.
                {flagged > 0 && <> <strong style={{ color:"#b45309" }}>{flagged} flagged</strong> — check those before ticking.</>} You can edit any address.
              </p>
              <div style={{ display:"flex",gap:8,marginBottom:10,flexWrap:"wrap" }}>
                <button onClick={() => setAll(x => !x.flags.length)} style={{ background:"none",border:"1px solid var(--border)",borderRadius:6,padding:"4px 10px",fontSize:12,cursor:"pointer",color:"var(--text-secondary)" }}>Tick clean only</button>
                <button onClick={() => setAll(() => true)} style={{ background:"none",border:"1px solid var(--border)",borderRadius:6,padding:"4px 10px",fontSize:12,cursor:"pointer",color:"var(--text-secondary)" }}>Tick all</button>
                <button onClick={() => setAll(() => false)} style={{ background:"none",border:"1px solid var(--border)",borderRadius:6,padding:"4px 10px",fontSize:12,cursor:"pointer",color:"var(--text-secondary)" }}>Untick all</button>
              </div>
              <div style={{ maxHeight:"55vh",overflowY:"auto",border:"1px solid var(--border)",borderRadius:8 }}>
                <table style={{ width:"100%",borderCollapse:"collapse",fontSize:12 }}>
                  <thead><tr style={{ background:"var(--bg-hover)",position:"sticky",top:0 }}>
                    {["", "Trucker", "Email", "DRs", "Check"].map(h => <th key={h} style={{ textAlign:"left",padding:"6px 8px",fontSize:11,color:"var(--text-muted)" }}>{h}</th>)}
                  </tr></thead>
                  <tbody>
                    {list.map(x => {
                      const pick = emailPick[x.vendor] || { on:false, email:x.email };
                      return (
                        <tr key={x.vendor} style={{ borderTop:"1px solid var(--border-muted)", background: x.flags.length ? "rgba(251,191,36,0.06)" : "transparent" }}>
                          <td style={{ padding:"5px 8px" }}><input type="checkbox" checked={!!pick.on} onChange={e => setEmailPick(p => ({ ...p, [x.vendor]: { ...pick, on: e.target.checked } }))} /></td>
                          <td style={{ padding:"5px 8px",fontWeight:600 }}>{x.vendor}</td>
                          <td style={{ padding:"5px 8px" }}>
                            <input list={`em-${x.vendor}`} value={pick.email} onChange={e => setEmailPick(p => ({ ...p, [x.vendor]: { ...pick, email: e.target.value } }))}
                              style={{ width:"100%",boxSizing:"border-box",background:"var(--bg-base)",border:"1px solid var(--border)",borderRadius:5,padding:"3px 7px",fontSize:12,color:"var(--text-primary)" }} />
                            {x.others.length > 0 && <datalist id={`em-${x.vendor}`}>{[x.email, ...x.others].map(o => <option key={o} value={o} />)}</datalist>}
                          </td>
                          <td style={{ padding:"5px 8px",color:"var(--text-muted)",whiteSpace:"nowrap" }} title={`e.g. orders ${x.orders.join(", ")}`}>{x.drCount}</td>
                          <td style={{ padding:"5px 8px",color:"#b45309" }}>
                            {x.flags.join(" · ")}
                            {x.others.length > 0 && <div style={{ color:"var(--text-muted)" }}>also: {x.others.join(", ")}</div>}
                          </td>
                        </tr>
                      );
                    })}
                    {!list.length && <tr><td colSpan={5} style={{ padding:20,textAlign:"center",color:"var(--text-muted)" }}>Every trucker with a DR on file already has an email. 🎉</td></tr>}
                  </tbody>
                </table>
              </div>
              <div style={{ display:"flex",alignItems:"center",gap:10,justifyContent:"flex-end",marginTop:12 }}>
                {emailMsg && <span style={{ fontSize:12,marginRight:"auto" }}>{emailMsg}</span>}
                <button onClick={() => setEmailReview(null)} style={{ background:"var(--border)",color:"var(--text-secondary)",border:"none",borderRadius:7,padding:"8px 18px",fontSize:13,cursor:"pointer" }}>Close</button>
                <button onClick={saveEmails} disabled={emailSaving || !onCount}
                  style={{ background:"#2563eb",color:"#fff",border:"none",borderRadius:7,padding:"8px 18px",fontSize:13,fontWeight:600,cursor:"pointer",opacity:(emailSaving || !onCount) ? 0.5 : 1 }}>
                  {emailSaving ? "Saving…" : `Save ${onCount} email${onCount === 1 ? "" : "s"}`}
                </button>
              </div>
            </>);
          })()}
        </Modal>
      )}

      {/* ── Document Parse Modal ───────────────────────────────────────────────── */}
      {showDoc && (
        <Modal title="📄 Add from Invoice / Dispatch" onClose={closeDoc} wide>
          {parseStep === "paste" ? (
            <>
              <div style={{ background:"var(--bg-elevated)",border:"1px solid var(--border)",borderRadius:8,padding:12,marginBottom:14,fontSize:13,color:"var(--text-secondary)",lineHeight:1.6 }}>
                Paste the text from any <strong style={{ color:"var(--text-primary)" }}>invoice, dispatch sheet, or bill</strong> below.
                The app will automatically extract the vendor, amount, date, and description — then let you confirm before saving.
              </div>
              <label style={labelStyle}>
                Paste document text:
                <textarea
                  value={docPaste}
                  onChange={e=>setDocPaste(e.target.value)}
                  rows={14}
                  placeholder={"Paste the full text of an invoice, Central Dispatch confirmation, bill, etc.\n\nWorks with:\n• Central Dispatch carrier confirmations\n• Invoices / bills\n• Towing receipts\n• Port / terminal charge sheets"}
                  style={{ ...inputStyle,resize:"vertical",fontFamily:"monospace",fontSize:12 }}
                />
              </label>
              <div style={{ display:"flex",justifyContent:"flex-end",marginTop:16,gap:10 }}>
                <button onClick={closeDoc} style={{ background:"var(--border)",color:"var(--text-secondary)",border:"none",borderRadius:7,padding:"9px 18px",fontSize:13,cursor:"pointer" }}>Cancel</button>
                <button onClick={doParse} disabled={parsing||!docPaste.trim()} style={{ background:"#7c3aed",color:"#fff",border:"none",borderRadius:7,padding:"9px 22px",fontSize:13,fontWeight:600,cursor:"pointer",opacity:parsing||!docPaste.trim()?0.5:1 }}>
                  {parsing ? "Parsing…" : "Parse Document →"}
                </button>
              </div>
            </>
          ) : (
            <form onSubmit={doSaveVendorAndExpense}>
              <div style={{ display:"grid",gridTemplateColumns:"1fr 1fr",gap:20 }}>

                {/* Vendor section */}
                <div>
                  <div style={{ fontSize:13,fontWeight:600,color:"var(--text-primary)",marginBottom:12,paddingBottom:8,borderBottom:"1px solid var(--border)" }}>
                    Vendor {vendorForm.name ? <span style={{ fontSize:11,color:"#34d399",fontWeight:400 }}>— will be created if new</span> : ""}
                  </div>
                  <div style={{ display:"flex",flexDirection:"column",gap:10 }}>
                    <label style={labelStyle}>
                      Vendor Name *
                      <input value={vendorForm.name||""} onChange={e=>setVendorForm(f=>({...f,name:e.target.value}))} required style={inputStyle} />
                    </label>
                    <label style={labelStyle}>
                      Contact Name
                      <input value={vendorForm.contactName||""} onChange={e=>setVendorForm(f=>({...f,contactName:e.target.value}))} style={inputStyle} />
                    </label>
                    <label style={labelStyle}>
                      Phone
                      <input value={vendorForm.phone||""} onChange={e=>setVendorForm(f=>({...f,phone:e.target.value}))} style={inputStyle} />
                    </label>
                    <label style={labelStyle}>
                      Category
                      <select value={vendorForm.category||""} onChange={e=>setVendorForm(f=>({...f,category:e.target.value}))} style={inputStyle}>
                        <option value="">Select…</option>
                        {CATEGORIES.map(c=><option key={c} value={c}>{c}</option>)}
                      </select>
                    </label>
                  </div>
                </div>

                {/* Expense section */}
                <div>
                  <div style={{ fontSize:13,fontWeight:600,color:"var(--text-primary)",marginBottom:12,paddingBottom:8,borderBottom:"1px solid var(--border)" }}>
                    Expense / Bill
                  </div>
                  <div style={{ display:"flex",flexDirection:"column",gap:10 }}>
                    <label style={labelStyle}>
                      Category *
                      <select value={expForm.category||""} onChange={e=>setExpForm(f=>({...f,category:e.target.value}))} required style={inputStyle}>
                        <option value="">Select…</option>
                        {CATEGORIES.map(c=><option key={c} value={c}>{c}</option>)}
                      </select>
                    </label>
                    <label style={labelStyle}>
                      Description *
                      <input value={expForm.description||""} onChange={e=>setExpForm(f=>({...f,description:e.target.value}))} required style={inputStyle} />
                    </label>
                    <label style={labelStyle}>
                      Amount ($) *
                      <input type="number" min="0" step="0.01" required value={expForm.amount||""} onChange={e=>setExpForm(f=>({...f,amount:e.target.value}))} style={inputStyle} />
                    </label>
                    <label style={labelStyle}>
                      Date *
                      <input type="date" required value={expForm.date||todayISO()} onChange={e=>setExpForm(f=>({...f,date:e.target.value}))} style={inputStyle} />
                    </label>
                    <label style={labelStyle}>
                      Order # (optional)
                      <input value={expForm.orderRef||""} onChange={e=>setExpForm(f=>({...f,orderRef:e.target.value}))} style={inputStyle} placeholder="Link to order" />
                    </label>
                    <label style={labelStyle}>
                      Status
                      <select value={expForm.status||"unpaid"} onChange={e=>setExpForm(f=>({...f,status:e.target.value}))} style={inputStyle}>
                        <option value="unpaid">Unpaid</option>
                        <option value="paid">Paid</option>
                      </select>
                    </label>
                  </div>
                </div>
              </div>

              {/* Receipt upload */}
              <div style={{ marginTop:16 }}>
                <label style={labelStyle}>
                  Attach Receipt (optional)
                  <input type="file" accept="image/*,.pdf" onChange={e=>setReceiptFile(e.target.files[0]||null)}
                    style={{ ...inputStyle,padding:"6px 10px",cursor:"pointer" }} />
                </label>
              </div>

              <div style={{ display:"flex",justifyContent:"space-between",marginTop:20 }}>
                <button type="button" onClick={()=>setParseStep("paste")} style={{ background:"none",border:"1px solid var(--border)",borderRadius:7,color:"var(--text-secondary)",padding:"9px 16px",fontSize:13,cursor:"pointer" }}>
                  ← Back
                </button>
                <button type="submit" disabled={saving} style={{ background:"#7c3aed",color:"#fff",border:"none",borderRadius:7,padding:"9px 22px",fontSize:13,fontWeight:600,cursor:saving?"not-allowed":"pointer",opacity:saving?0.6:1 }}>
                  {saving ? "Saving…" : "✓ Create Vendor + Save Expense"}
                </button>
              </div>
            </form>
          )}
        </Modal>
      )}

      {showBankImport && (
        <Modal title="Import bank details" wide onClose={()=>setShowBankImport(false)}>
          <BankImport onDone={()=>{ setShowBankImport(false); fetchVendors(); }} />
        </Modal>
      )}

      {/* ── Add / Edit Vendor Modal ───────────────────────────────────────────── */}
      {(showAdd || editVendor) && (
        <Modal title={editVendor ? "Edit Vendor" : "Add Vendor"} onClose={()=>{setShowAdd(false);setEditVendor(null);}}>
          <VendorForm form={vForm} setForm={setVForm} onSubmit={saveVendor} saving={vSaving} />
        </Modal>
      )}

      {/* ── Merge Vendor ─────────────────────────────────────────────────────── */}
      {mergeFrom && (
        <Modal title="Merge Vendor" onClose={()=>setMergeFrom(null)}>
          <p style={{ color:"var(--text-primary)",fontSize:14,marginTop:0 }}>
            Move all <strong>{mergeFrom.expenseCount || 0}</strong> bill{mergeFrom.expenseCount === 1 ? "" : "s"} from <strong>{mergeFrom.name}</strong> into:
          </p>
          <input list="merge-vendor-names" value={mergeInto} onChange={e=>setMergeInto(e.target.value)} autoFocus
            placeholder="Start typing the vendor to keep…"
            style={{ width:"100%",boxSizing:"border-box",background:"var(--bg-base)",border:"1px solid var(--border)",borderRadius:7,padding:"8px 12px",color:"var(--text-primary)",fontSize:13,marginBottom:8 }} />
          <datalist id="merge-vendor-names">
            {allNames.map(n => <option key={n} value={n} />)}
          </datalist>
          <p style={{ fontSize:12,color:"var(--text-secondary)",margin:"0 0 14px" }}>
            {mergeFrom.name} is removed from the vendor list; any contact details the kept vendor is missing are copied over.
          </p>
          {mergeMsg && <p style={{ fontSize:12,color:"#f87171",margin:"0 0 10px" }}>{mergeMsg}</p>}
          <div style={{ display:"flex",gap:10,justifyContent:"flex-end" }}>
            <button onClick={()=>setMergeFrom(null)} style={{ background:"var(--border)",color:"var(--text-secondary)",border:"none",borderRadius:7,padding:"8px 18px",fontSize:13,cursor:"pointer" }}>Cancel</button>
            <button onClick={doMerge} disabled={merging || !allNames.some(n => n.toLowerCase() === mergeInto.trim().toLowerCase())}
              style={{ background:"#7c3aed",color:"#fff",border:"none",borderRadius:7,padding:"8px 18px",fontSize:13,fontWeight:600,cursor:"pointer",
                opacity: (merging || !allNames.some(n => n.toLowerCase() === mergeInto.trim().toLowerCase())) ? 0.5 : 1 }}>
              {merging ? "Merging…" : "Merge"}
            </button>
          </div>
        </Modal>
      )}

      {/* ── Confirm Delete ───────────────────────────────────────────────────── */}
      {confirmDelete && (
        <Modal title="Delete Vendor" onClose={()=>setConfirmDelete(null)}>
          <p style={{ color:"var(--text-primary)",fontSize:14,marginTop:0 }}>
            Delete <strong>{confirmDelete.name}</strong>? This cannot be undone.
          </p>
          <div style={{ display:"flex",gap:10,justifyContent:"flex-end" }}>
            <button onClick={()=>setConfirmDelete(null)} style={{ background:"var(--border)",color:"var(--text-secondary)",border:"none",borderRadius:7,padding:"8px 18px",fontSize:13,cursor:"pointer" }}>Cancel</button>
            <button onClick={()=>doDelete(confirmDelete._id)} style={{ background:"#ef4444",color:"#fff",border:"none",borderRadius:7,padding:"8px 18px",fontSize:13,fontWeight:600,cursor:"pointer" }}>Delete</button>
          </div>
        </Modal>
      )}
    </div>
  );
}
