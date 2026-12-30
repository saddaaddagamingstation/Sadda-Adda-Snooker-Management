import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Search, Download, Eye, Pencil, Plus, RefreshCw, History } from "lucide-react";
import { toast } from "sonner";
import api, { inr } from "@/lib/api";
import { useAuth } from "@/lib/auth";

export default function Bills() {
  const navigate = useNavigate();
  const { can } = useAuth();
  const canReviseBills = can("bills_revise");
  const canRecordBillPayments = can("bills_record_payment");
  const [query, setQuery] = useState("");
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState(null);
  const [fixedMinutes, setFixedMinutes] = useState("0");
  const [customMinutes, setCustomMinutes] = useState("0");
  const [revisionOptions, setRevisionOptions] = useState({ fixed_options: [], custom_rate_per_minute: 0 });
  const [customAmount, setCustomAmount] = useState("0");
  const [customNote, setCustomNote] = useState("");
  const [snacks, setSnacks] = useState([]);
  const [snackCatalogue, setSnackCatalogue] = useState([]);
  const [statusFilter, setStatusFilter] = useState("all");
  const [newSnackId, setNewSnackId] = useState("");
  const [saving, setSaving] = useState(false);
  const [revisionStep, setRevisionStep] = useState(1);
  const [additionalPaymentMethod, setAdditionalPaymentMethod] = useState("cash");
  const [creditCustomerQuery, setCreditCustomerQuery] = useState("");
  const [creditCustomers, setCreditCustomers] = useState([]);
  const [creditCustomerId, setCreditCustomerId] = useState("");
  const [creditCustomersLoading, setCreditCustomersLoading] = useState(false);
  const [correctionBill, setCorrectionBill] = useState(null);
  const [correctionRows, setCorrectionRows] = useState([]);
  const [correctionScope, setCorrectionScope] = useState("whole_bill");
  const [correctionPaymentId, setCorrectionPaymentId] = useState("");
  const [correctionMethod, setCorrectionMethod] = useState("upi");
  const [correctionCreditQuery, setCorrectionCreditQuery] = useState("");
  const [correctionCreditCustomers, setCorrectionCreditCustomers] = useState([]);
  const [correctionCreditCustomerId, setCorrectionCreditCustomerId] = useState("");
  const [correctionCreditLoading, setCorrectionCreditLoading] = useState(false);
  const [correctionReason, setCorrectionReason] = useState("");
  const [correctionLoading, setCorrectionLoading] = useState(false);

  const visibleRows = rows.filter((bill) => statusFilter === "all" || (statusFilter === "current" ? bill.is_current : !bill.is_current));
  const currentSnackTotal = (selected?.snacks || []).reduce((sum, item) => sum + Number(item.subtotal ?? Number(item.price || 0) * Number(item.quantity || 1)), 0);
  const revisedSnackTotal = snacks.reduce((sum, item) => sum + Number(item.subtotal ?? Number(item.price || 0) * Number(item.quantity || 1)), 0);
  const fixedTimePreview = Number(revisionOptions.fixed_options.find((x) => Number(x.duration_minutes) === Number(fixedMinutes))?.amount || 0);
  const customTimePreview = Number(customMinutes || 0) * Number(revisionOptions.custom_rate_per_minute || 0);
  const preTaxAdditionalPreview = fixedTimePreview + customTimePreview + Number(customAmount || 0) + revisedSnackTotal - currentSnackTotal;
  const additionalDuePreview = Math.max(0, Math.round(preTaxAdditionalPreview * (1 + Number(selected?.tax_percent || 0) / 100)));

  const search = useCallback(async (term = query) => {
    setLoading(true);
    try {
      const { data } = await api.get("/bills", { params: term.trim() ? { invoice_no: term.trim() } : {} });
      setRows(Array.isArray(data) ? data : []);
    } catch (error) { toast.error(error.response?.data?.detail || "Could not load bills"); }
    finally { setLoading(false); }
  }, [query]);

  useEffect(() => { search(""); }, []);

  useEffect(() => {
    if (!canReviseBills) return undefined;
    let active = true;
    api.get("/bills/snack-options")
      .then(({ data }) => { if (active) setSnackCatalogue(Array.isArray(data) ? data : []); })
      .catch((error) => toast.error(error.response?.data?.detail || "Could not load snack menu"));
    return () => { active = false; };
  }, [canReviseBills]);

  const openEdit = (bill) => {
    if (!canReviseBills) return toast.error("You do not have permission to revise bills.");
    if (!bill.is_current) return toast.error("Only the latest bill can be edited.");
    setSelected(bill);
    setSnacks((bill.snacks || []).map((x) => {
      const matched = snackCatalogue.find((s) => s.id === x.snack_id || s.name?.toLowerCase() === x.name?.toLowerCase());
      return { ...x, snack_id: x.snack_id || matched?.id || "", price: Number(x.price ?? matched?.price ?? 0), quantity: Number(x.quantity || 1) };
    }));
    setNewSnackId("");
    setFixedMinutes("0"); setCustomMinutes("0"); setCustomAmount("0"); setCustomNote("");
    setRevisionStep(1);
    setAdditionalPaymentMethod(String(bill.payment_method || "cash").toLowerCase() === "split" ? "cash" : String(bill.payment_method || "cash").toLowerCase());
    setCreditCustomerQuery("");
    setCreditCustomerId(bill.credit_customer_id || "");
    api.get(`/bills/${encodeURIComponent(bill.invoice_no)}/revision-options`)
      .then(({ data }) => setRevisionOptions(data || { fixed_options: [], custom_rate_per_minute: 0 }))
      .catch((error) => { setRevisionOptions({ fixed_options: [], custom_rate_per_minute: 0 }); toast.error(error.response?.data?.detail || "Could not load time pricing options"); });
  };

  useEffect(() => {
    if (!selected || additionalPaymentMethod !== "credit" || !canRecordBillPayments) return;
    let active = true;
    setCreditCustomersLoading(true);
    api.get("/bills/credit-customers", { params: { search: creditCustomerQuery, limit: 50 } })
      .then(({ data }) => { if (active) setCreditCustomers(Array.isArray(data) ? data : []); })
      .catch((error) => toast.error(error.response?.data?.detail || "Could not load credit customers"))
      .finally(() => { if (active) setCreditCustomersLoading(false); });
    return () => { active = false; };
  }, [selected, additionalPaymentMethod, creditCustomerQuery, canRecordBillPayments]);

  const updateSnack = (index, key, value) => setSnacks((items) => items.map((item, i) => {
    if (i !== index) return item;
    let next = { ...item };
    if (key === "snack_id") {
      const selectedSnack = snackCatalogue.find((snack) => snack.id === value);
      if (!selectedSnack) return next;
      next = { ...next, snack_id: selectedSnack.id, name: selectedSnack.name, category: selectedSnack.category, price: Number(selectedSnack.price || 0) };
    } else if (key === "quantity") {
      next.quantity = Math.max(1, Number(value) || 1);
    }
    next.subtotal = Number(next.price || 0) * Number(next.quantity || 1);
    return next;
  }));

  const addSelectedSnack = () => {
    const item = snackCatalogue.find((snack) => snack.id === newSnackId);
    if (!item) return toast.error("Select a snack first.");
    setSnacks((items) => {
      const existingIndex = items.findIndex((snack) => snack.snack_id === item.id);
      if (existingIndex >= 0) {
        return items.map((snack, index) => index === existingIndex
          ? { ...snack, quantity: Number(snack.quantity || 0) + 1, subtotal: Number(item.price || 0) * (Number(snack.quantity || 0) + 1) }
          : snack);
      }
      return [...items, { snack_id: item.id, name: item.name, category: item.category, quantity: 1, price: Number(item.price || 0), subtotal: Number(item.price || 0) }];
    });
    setNewSnackId("");
  };


  const openPaymentCorrection = async (bill) => {
    if (!canRecordBillPayments) return toast.error("You do not have permission to correct bill payments.");
    if (!bill.is_current) return toast.error("Only the latest bill can be corrected.");
    setCorrectionBill(bill); setCorrectionRows([]); setCorrectionScope("whole_bill");
    setCorrectionPaymentId(""); setCorrectionReason(""); setCorrectionMethod("upi");
    setCorrectionCreditQuery(""); setCorrectionCreditCustomers([]); setCorrectionCreditCustomerId("");
    setCorrectionLoading(true);
    try {
      const { data } = await api.get(`/bills/${encodeURIComponent(bill.invoice_no)}/payment-correction-options`);
      const rows = Array.isArray(data?.payments) ? data.payments : [];
      setCorrectionRows(rows);
      if (rows.length) setCorrectionMethod(rows[0].method === "upi" ? "cash" : "upi");
    } catch (error) {
      // Keep the dialog open so the user can see the failure and retry/close it.
      toast.error(error.response?.data?.detail || "Could not load payment rows");
      setCorrectionRows([]);
    } finally { setCorrectionLoading(false); }
  };

  useEffect(() => {
    if (!correctionBill || correctionMethod !== "credit" || !canRecordBillPayments) return undefined;
    let active = true;
    setCorrectionCreditLoading(true);
    api.get("/bills/credit-customers", { params: { search: correctionCreditQuery, limit: 50 } })
      .then(({ data }) => { if (active) setCorrectionCreditCustomers(Array.isArray(data) ? data : []); })
      .catch((error) => toast.error(error.response?.data?.detail || "Could not load credit customers"))
      .finally(() => { if (active) setCorrectionCreditLoading(false); });
    return () => { active = false; };
  }, [correctionBill, correctionMethod, correctionCreditQuery, canRecordBillPayments]);

  const savePaymentCorrection = async () => {
    if (!canRecordBillPayments) return toast.error("You do not have permission to correct bill payments.");
    if (!correctionBill) return;
    if (correctionScope === "payment_row" && !correctionPaymentId) return toast.error("Select a payment row.");
    if (correctionMethod === "credit" && !correctionCreditCustomerId) return toast.error("Select a Khata customer.");
    if (!correctionReason.trim()) return toast.error("Enter a reason for the correction.");
    setCorrectionLoading(true);
    try {
      const { data } = await api.post(`/bills/${encodeURIComponent(correctionBill.invoice_no)}/correct-payment`, {
        scope: correctionScope, payment_id: correctionScope === "payment_row" ? correctionPaymentId : null,
        new_method: correctionMethod, credit_customer_id: correctionMethod === "credit" ? correctionCreditCustomerId : null,
        reason: correctionReason.trim(),
      });
      toast.success(`Payment corrected: ${inr(data?.correction?.amount || 0)} reclassified as ${correctionMethod.toUpperCase()}`);
      setCorrectionBill(null);
      await search("");
    } catch (error) { toast.error(error.response?.data?.detail || "Could not correct payment"); }
    finally { setCorrectionLoading(false); }
  };

  const saveRevision = async () => {
    if (!canReviseBills) return toast.error("You do not have permission to revise bills.");
    if (additionalDuePreview > 0.005 && !canRecordBillPayments) return toast.error("This revision requires additional payment permission.");
    if (!selected) return;
    if (Number(fixedMinutes) < 0 || Number(customMinutes) < 0 || Number(customAmount) < 0 || snacks.some((x) => !String(x.name || "").trim() || Number(x.quantity) < 0 || Number(x.price) < 0)) return toast.error("Check time, snack details and amounts.");
    if (Number(fixedMinutes) > 0 && !revisionOptions.fixed_options.some((x) => Number(x.duration_minutes) === Number(fixedMinutes))) return toast.error("Select a configured fixed duration.");
    if (additionalPaymentMethod === "credit" && !creditCustomerId) return toast.error("Select an existing credit customer.");
    setSaving(true);
    try {
      const { data } = await api.post(`/bills/${encodeURIComponent(selected.invoice_no)}/revise`, {
        snacks, fixed_duration_minutes: Number(fixedMinutes || 0), custom_time_minutes: Number(customMinutes || 0), custom_amount: Number(customAmount || 0), custom_note: customNote, additional_payment_method: additionalPaymentMethod, credit_customer_id: additionalPaymentMethod === "credit" ? creditCustomerId : null,
      });
      toast.success(`New bill generated: ${data.invoice_no}`);
      setSelected(null);
      await search("");
      navigate(`/bill-invoice/${encodeURIComponent(data.invoice_no)}`, { state: { autoDownload: true } });
    } catch (error) { toast.error(error.response?.data?.detail || "Could not revise bill"); }
    finally { setSaving(false); }
  };

  return <div className="space-y-6" data-testid="bills-page">
    <div><div className="text-xs uppercase tracking-[.2em] text-green-500 font-bold">Billing</div><h1 className="text-3xl font-bold mt-1">Bills</h1><p className="text-sm text-gray-400 mt-2">Search, re-download and revise bills. Previous versions remain in this history.</p></div>
    <form className="flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); search(); }}>
      <div className="relative flex-1 min-w-[220px]"><Search className="absolute left-3 top-3.5 w-4 h-4 text-gray-500"/><input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Enter bill number" className="w-full h-11 pl-10 pr-3 rounded-xl bg-[#141414] border border-[#303030] text-white"/></div>
      <button className="h-11 px-5 rounded-xl bg-green-700 hover:bg-green-600 font-semibold">Search</button>
      <select aria-label="Filter bills by status" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className="h-11 px-3 rounded-xl bg-[#141414] border border-[#303030] text-white">
        <option value="all">All statuses</option><option value="current">Current</option><option value="superseded">Superseded</option>
      </select>
      <button type="button" onClick={() => { setQuery(""); setStatusFilter("all"); search(""); }} className="h-11 px-4 rounded-xl border border-[#303030] text-gray-300"><RefreshCw className="w-4 h-4"/></button>
    </form>
    <div className="rounded-2xl border border-[#262626] overflow-hidden bg-[#111]">
      <div className="p-4 border-b border-[#262626] flex items-center gap-2"><History className="w-4 h-4 text-green-400"/><span className="font-semibold">Bill history</span><span className="text-xs text-gray-500">{visibleRows.length} records</span></div>
      {loading ? <div className="p-8 text-center text-gray-400">Loading bills…</div> : visibleRows.length === 0 ? <div className="p-8 text-center text-gray-500">No bills found.</div> : <div className="overflow-x-auto"><table className="w-full text-sm"><thead className="text-gray-500 bg-[#171717]"><tr>{["Bill number","Customer","Date","Amount","Status","Actions"].map((x) => <th key={x} className="text-left p-3 font-semibold">{x}</th>)}</tr></thead><tbody>{visibleRows.map((bill) => <tr key={`${bill.invoice_no}-${bill.id || bill.archived_at}`} className="border-t border-[#242424]"><td className="p-3 font-mono">{bill.invoice_no}</td><td className="p-3">{bill.customer_name || "Walk-in"}</td><td className="p-3 text-gray-400">{bill.ended_at ? new Date(bill.ended_at).toLocaleDateString("en-IN") : "—"}</td><td className="p-3 font-semibold">{inr(bill.grand_total || 0)}</td><td className="p-3"><span className={`text-xs rounded-full px-2 py-1 ${bill.is_current ? "bg-green-500/10 text-green-400" : "bg-amber-500/10 text-amber-300"}`}>{bill.bill_status}</span></td><td className="p-3"><div className="flex gap-2"><button type="button" title="View bill" aria-label={`View bill ${bill.invoice_no}`} onClick={() => navigate(`/bill-invoice/${encodeURIComponent(bill.invoice_no)}`)} className="p-2 rounded-lg bg-[#202020] hover:bg-[#303030]"><Eye className="w-4 h-4"/></button><button type="button" title="Download bill" aria-label={`Download bill ${bill.invoice_no}`} onClick={() => navigate(`/bill-invoice/${encodeURIComponent(bill.invoice_no)}`, { state: { autoDownload: true } })} className="p-2 rounded-lg bg-[#202020] hover:bg-[#303030]"><Download className="w-4 h-4"/></button>{bill.is_current && <>{canRecordBillPayments && <button title="Correct payment method" onClick={() => openPaymentCorrection(bill)} className="px-2 py-2 rounded-lg bg-amber-500/10 text-amber-300 hover:bg-amber-500/20 text-xs">Correct payment</button>}{canReviseBills && <button title="Edit bill" onClick={() => openEdit(bill)} className="p-2 rounded-lg bg-[#202020] hover:bg-[#303030]"><Pencil className="w-4 h-4"/></button>}</>}</div></td></tr>)}</tbody></table></div>}
    </div>

    {correctionBill && <div className="fixed inset-0 z-[60] bg-black/75 p-3 sm:p-8 overflow-y-auto"><div className="max-w-xl mx-auto my-8 rounded-2xl border border-[#333] bg-[#151515] p-5 sm:p-7 space-y-4">
      <div className="flex items-start justify-between gap-3"><div><h2 className="text-xl font-bold">Correct payment · {correctionBill.invoice_no}</h2><p className="text-xs text-gray-400 mt-1">This changes the recorded payment classification. It does not collect money again.</p></div><button type="button" onClick={() => setCorrectionBill(null)} className="text-gray-400">✕</button></div>
      {correctionLoading && correctionRows.length === 0 ? <p className="text-sm text-gray-400">Loading payment records…</p> : <>
      <label className="block text-sm text-gray-300">Correction scope<select value={correctionScope} onChange={(e) => setCorrectionScope(e.target.value)} className="mt-1 w-full h-10 rounded-lg bg-[#0c0c0c] border border-[#333] px-3 text-white"><option value="whole_bill">Entire bill</option><option value="payment_row">One payment row only</option></select></label>
      {correctionScope === "payment_row" && <label className="block text-sm text-gray-300">Payment row<select value={correctionPaymentId} onChange={(e) => setCorrectionPaymentId(e.target.value)} className="mt-1 w-full h-10 rounded-lg bg-[#0c0c0c] border border-[#333] px-3 text-white"><option value="">Select payment row</option>{correctionRows.map((row, index) => <option key={row.id} value={row.id}>#{index + 1} · {String(row.method || "cash").toUpperCase()} · {inr(row.amount || 0)}</option>)}</select></label>}
      <div className="rounded-lg border border-[#303030] bg-[#0d0d0d] p-3 space-y-2"><div className="text-xs text-gray-400">Recorded bill payment breakdown</div>{correctionRows.length ? correctionRows.map((row, index) => <div key={row.id || index} className="flex justify-between text-sm"><span className="capitalize">{row.method} <span className="text-gray-500">{row.source_type === "customer_credit_payment" ? "(credit repayment)" : ""}</span></span><strong>{inr(row.amount || 0)}</strong></div>) : <p className="text-xs text-gray-500">No collected payment rows found.</p>}</div>
      <label className="block text-sm text-gray-300">Correct method<select value={correctionMethod} onChange={(e) => { setCorrectionMethod(e.target.value); setCorrectionCreditCustomerId(""); }} className="mt-1 w-full h-10 rounded-lg bg-[#0c0c0c] border border-[#333] px-3 text-white"><option value="cash">Cash</option><option value="upi">UPI</option><option value="card">Card</option><option value="bank">Bank transfer</option><option value="credit">Credit (Khata)</option></select></label>
      {correctionMethod === "credit" && <div className="space-y-2 rounded-lg border border-amber-700/30 bg-[#0d0d0d] p-3"><label className="block text-sm text-gray-300">Search Khata customer<input value={correctionCreditQuery} onChange={(e) => setCorrectionCreditQuery(e.target.value)} placeholder="Name, mobile or customer code" className="mt-1 w-full h-10 rounded-lg bg-[#151515] border border-[#333] px-3 text-white" /></label><label className="block text-sm text-gray-300">Select customer<select value={correctionCreditCustomerId} onChange={(e) => setCorrectionCreditCustomerId(e.target.value)} className="mt-1 w-full h-10 rounded-lg bg-[#151515] border border-[#333] px-3 text-white"><option value="">{correctionCreditLoading ? "Loading customers…" : "Select Khata customer"}</option>{correctionCreditCustomers.map((customer) => <option key={customer.id} value={customer.id}>{customer.name} · {customer.mobile || customer.customer_code || "No mobile"}</option>)}</select></label><p className="text-xs text-amber-300">The selected amount will be added to this customer's outstanding Khata balance. No money will be recorded as received.</p></div>}
      <label className="block text-sm text-gray-300">Reason for correction<input value={correctionReason} onChange={(e) => setCorrectionReason(e.target.value)} maxLength={500} placeholder="e.g. Customer paid by UPI, but Cash was selected" className="mt-1 w-full h-10 rounded-lg bg-[#0c0c0c] border border-[#333] px-3 text-white"/></label>
      <p className="text-xs text-amber-300">An untouched Customer Credit entry can be reclassified and reversed in Khata. Credit already settled partly, paid against, or offset by advance requires manual reconciliation and will be blocked.</p>
      <div className="flex justify-end gap-2 pt-2 border-t border-[#303030]"><button type="button" onClick={() => setCorrectionBill(null)} className="h-10 px-4 rounded-lg border border-[#333]">Cancel</button><button type="button" disabled={correctionLoading || !correctionRows.length || (correctionMethod === "credit" && (!correctionCreditCustomerId || correctionCreditLoading))} onClick={savePaymentCorrection} className="h-10 px-5 rounded-lg bg-amber-700 hover:bg-amber-600 font-semibold disabled:opacity-50">{correctionLoading ? "Saving…" : "Confirm correction"}</button></div>
      </>}</div></div>}
    {selected && <div className="fixed inset-0 z-50 bg-black/70 p-3 sm:p-8 overflow-y-auto"><div className="max-w-3xl mx-auto my-6 rounded-2xl border border-[#333] bg-[#151515] p-5 sm:p-7 space-y-5"><div className="flex justify-between gap-3"><div><h2 className="text-xl font-bold">Revise {selected.invoice_no}</h2><p className="text-xs text-gray-400 mt-1">Saving creates a new invoice number. This version stays in bill history.</p></div><button onClick={() => setSelected(null)} className="text-gray-400">✕</button></div>
      <div className="flex items-center gap-2">
         <div className={`flex-1 rounded-lg px-3 py-2 text-sm font-semibold ${revisionStep === 1 ? "bg-green-700/20 text-green-400 border border-green-700/40" : "bg-[#202020] text-gray-400"}`}>1. Bill changes</div>
         <div className={`flex-1 rounded-lg px-3 py-2 text-sm font-semibold ${revisionStep === 2 ? "bg-green-700/20 text-green-400 border border-green-700/40" : "bg-[#202020] text-gray-400"}`}>2. Payment details</div>
       </div>
       {revisionStep === 1 && <>
       <div className="grid sm:grid-cols-2 gap-3">
        <label className="text-sm text-gray-400">Additional fixed time<select value={fixedMinutes} onChange={(e) => setFixedMinutes(e.target.value)} className="mt-1 w-full h-10 rounded-lg bg-[#0c0c0c] border border-[#333] px-3 text-white"><option value="0">No fixed time</option>{revisionOptions.fixed_options.map((option) => <option key={option.duration_minutes} value={option.duration_minutes}>{option.duration_minutes} minutes — {inr(option.amount)}</option>)}</select></label>
        <label className="text-sm text-gray-400">Additional custom time (minutes)<input type="number" min="0" max="1440" value={customMinutes} onChange={(e) => setCustomMinutes(e.target.value)} className="mt-1 w-full h-10 rounded-lg bg-[#0c0c0c] border border-[#333] px-3 text-white"/><span className="text-xs text-gray-500">Rate: {inr(Number(revisionOptions.custom_rate_per_minute || 0) * 60)}/hour</span></label>
      </div>
      <div className="grid sm:grid-cols-2 gap-3"><label className="text-sm text-gray-400">Additional custom amount (₹)<input type="number" min="0" step="0.01" value={customAmount} onChange={(e) => setCustomAmount(e.target.value)} className="mt-1 w-full h-10 rounded-lg bg-[#0c0c0c] border border-[#333] px-3 text-white"/></label><label className="text-sm text-gray-400">Custom amount description<input value={customNote} onChange={(e) => setCustomNote(e.target.value)} placeholder="e.g. Table repair / special charge" className="mt-1 w-full h-10 rounded-lg bg-[#0c0c0c] border border-[#333] px-3 text-white"/></label></div>
      <div className="rounded-xl bg-[#0d0d0d] border border-[#292929] p-3 text-sm text-gray-400"><div className="flex justify-between"><span>Fixed time charge</span><span>{inr(revisionOptions.fixed_options.find((x) => Number(x.duration_minutes) === Number(fixedMinutes))?.amount || 0)}</span></div><div className="flex justify-between mt-1"><span>Custom time charge</span><span>{inr(Number(customMinutes || 0) * Number(revisionOptions.custom_rate_per_minute || 0))}</span></div><div className="flex justify-between mt-1"><span>Additional custom amount</span><span>{inr(customAmount || 0)}</span></div></div>
      <div>
        <div className="font-semibold mb-2">Snacks on bill</div>
        {snacks.length === 0 && <p className="text-xs text-gray-500 mb-2">No snacks added to this bill.</p>}
        {snacks.map((item, index) => (
          <div key={`${item.snack_id || item.name}-${index}`} className="grid grid-cols-[minmax(0,1fr)_76px_100px_34px] gap-2 mb-2 items-center">
            <select aria-label={`Snack ${index + 1}`} value={item.snack_id || ""} onChange={(e) => updateSnack(index, "snack_id", e.target.value)} className="min-w-0 h-10 rounded-lg bg-[#0c0c0c] border border-[#333] px-2 text-sm text-white">
              <option value="">Select snack from menu</option>
              {snackCatalogue.map((snack) => <option key={snack.id} value={snack.id}>{snack.name} — {inr(snack.price)}</option>)}
            </select>
            <input aria-label="Quantity" type="number" min="1" step="1" value={item.quantity ?? 1} onChange={(e) => updateSnack(index, "quantity", e.target.value)} className="w-full h-10 rounded-lg bg-[#0c0c0c] border border-[#333] px-2 text-sm text-white"/>
            <div className="h-10 rounded-lg bg-[#0c0c0c] border border-[#333] px-2 flex items-center text-sm text-gray-300">{inr(Number(item.price || 0))}</div>
            <button type="button" aria-label="Remove snack" onClick={() => setSnacks((items) => items.filter((_, i) => i !== index))} className="text-red-400 text-xl">×</button>
          </div>
        ))}
        <div className="flex flex-wrap items-center gap-2 mt-3">
          <select value={newSnackId} onChange={(e) => setNewSnackId(e.target.value)} className="min-w-[220px] flex-1 h-10 rounded-lg bg-[#0c0c0c] border border-[#333] px-3 text-sm text-white">
            <option value="">Choose a snack to add</option>
            {snackCatalogue.map((snack) => <option key={snack.id} value={snack.id}>{snack.name} · {snack.category || "Other"} · {inr(snack.price)}</option>)}
          </select>
          <button type="button" onClick={addSelectedSnack} disabled={!newSnackId} className="h-10 px-3 rounded-lg border border-green-700/40 text-green-400 disabled:opacity-40 flex items-center gap-1"><Plus className="w-4 h-4"/> Add snack</button>
        </div>
        <p className="text-xs text-gray-500 mt-2">Price is taken from the current Snacks menu. Change quantity to update the subtotal.</p>
      </div>
             </>}
       {revisionStep === 2 && <>
       {!canRecordBillPayments ? <section className="rounded-xl border border-amber-700/40 bg-amber-950/20 p-4 space-y-2">
         <div className="font-semibold text-amber-300">Payment permission not granted</div>
         <p className="text-sm text-gray-300">You can revise bill details, but you cannot record or correct payments. This revision can only be saved if it does not create any additional amount due.</p>
         <div className="flex justify-between text-sm"><span className="text-gray-400">Estimated additional amount due</span><strong>{inr(additionalDuePreview)}</strong></div>
       </section> : <section className="rounded-xl border border-[#303030] bg-[#0d0d0d] p-4 space-y-3">
        <div className="font-semibold">Payment for additional amount</div>
        <p className="text-xs text-gray-400">Only the increase in this revised bill is collected here. Previous payments remain unchanged.</p>
        <div className="grid sm:grid-cols-2 gap-3">
          <label className="text-sm text-gray-400">Additional payment method
            <select value={additionalPaymentMethod} onChange={(e) => setAdditionalPaymentMethod(e.target.value)} className="mt-1 w-full h-10 rounded-lg bg-[#151515] border border-[#333] px-3 text-white">
              <option value="cash">Cash</option><option value="upi">UPI</option><option value="card">Card</option><option value="bank">Bank transfer</option><option value="credit">Customer Credit</option>
            </select>
          </label>
          <div className="text-sm text-gray-400">
            Previous method
            <div className="mt-1 h-10 flex items-center rounded-lg bg-[#151515] border border-[#333] px-3 text-white capitalize">{selected.payment_method || "Not recorded"}{String(selected.payment_method || "").toLowerCase() === additionalPaymentMethod ? " · same method" : ""}</div>
          </div>
        </div>
        <div className="flex items-center justify-between rounded-lg bg-[#171717] px-3 py-2 text-sm">
          <span className="text-gray-400">Estimated additional amount due</span>
          <strong className="text-white">{inr(additionalDuePreview)}</strong>
        </div>
        {additionalPaymentMethod === "credit" && <div className="space-y-2">
          <label className="block text-sm text-gray-400">Find existing Credit Management customer
            <input value={creditCustomerQuery} onChange={(e) => setCreditCustomerQuery(e.target.value)} placeholder="Search name, mobile or customer code" className="mt-1 w-full h-10 rounded-lg bg-[#151515] border border-[#333] px-3 text-white"/>
          </label>
          <select value={creditCustomerId} onChange={(e) => setCreditCustomerId(e.target.value)} className="w-full h-10 rounded-lg bg-[#151515] border border-[#333] px-3 text-white">
            <option value="">Select customer</option>
            {creditCustomers.map((customer) => <option key={customer.id} value={customer.id}>{customer.name} · {customer.mobile || customer.customer_code || ""}</option>)}
          </select>
          {creditCustomersLoading && <p className="text-xs text-gray-500">Loading customers…</p>}
          <p className="text-xs text-gray-500">The additional amount will be added to this customer's Khata ledger, not recorded as cash received.</p>
        </div>}
      </section>}
             </>}
       <div className="flex justify-between gap-2 pt-3 border-t border-[#303030]">
         <div>{revisionStep === 2 && <button type="button" onClick={() => setRevisionStep(1)} className="h-10 px-4 rounded-lg border border-[#333]">Back to bill changes</button>}</div>
         <div className="flex gap-2">
           <button type="button" onClick={() => setSelected(null)} className="h-10 px-4 rounded-lg border border-[#333]">Cancel</button>
           {revisionStep === 1
             ? <button type="button" onClick={() => setRevisionStep(2)} className="h-10 px-5 rounded-lg bg-green-700 hover:bg-green-600 font-semibold">Next: Payment</button>
             : <button type="button" disabled={saving || (additionalDuePreview > 0.005 && !canRecordBillPayments)} onClick={saveRevision} className="h-10 px-5 rounded-lg bg-green-700 hover:bg-green-600 font-semibold disabled:opacity-50">{saving ? "Generating…" : "Generate new bill"}</button>}
         </div>
       </div>
    </div></div>}
  </div>;
}
