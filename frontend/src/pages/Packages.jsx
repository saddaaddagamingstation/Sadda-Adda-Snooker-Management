import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Package, Plus, Pencil, Trash2, X, Power, ShoppingCart, Search, Clock3, Users } from "lucide-react";
import api, { inr, formatApiErrorDetail } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import PageSkeleton from "@/components/states/PageSkeleton";
import PageState from "@/components/states/PageState";

const TYPES = [
  { value: "prepaid_play", label: "Prepaid Play", hint: "Sell a fixed number of play credits." },
  { value: "fixed_price", label: "Fixed-Price Play", hint: "A fixed duration for one package price." },
  { value: "booking", label: "Booking", hint: "A bookable slot or reserved play duration." },
  { value: "custom", label: "Custom Offer", hint: "A configurable offer with written terms." },
];
const EMPTY = { name: "", package_type: "prepaid_play", description: "", price: "", games: "snooker, mini_snooker, pool, ps5", table_types: "", player_limit: "", duration_minutes: "", play_credits: "", validity_days: "30", usage_limit: "", terms: "", restrictions: "", is_active: true };
const field = "w-full h-10 rounded-lg border border-[#303030] bg-[#0d0d0d] px-3 text-sm text-white outline-none focus:border-green-600";

export default function Packages() {
  const { can } = useAuth();
  const canManage = can("packages_manage");
  const canSell = can("packages_sell");
  const [items, setItems] = useState([]);
  const [sales, setSales] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [tab, setTab] = useState("catalog");
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState(EMPTY);
  const [showForm, setShowForm] = useState(false);
  const [showSale, setShowSale] = useState(false);
  const [salePackage, setSalePackage] = useState(null);
  const [sale, setSale] = useState({ customer_name: "", phone: "", amount_paid: "", payment_method: "cash", notes: "" });
  const [search, setSearch] = useState("");
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true); setError("");
    try {
      const [p, s] = await Promise.all([api.get("/packages"), api.get("/package-sales")]);
      setItems(Array.isArray(p.data) ? p.data : []); setSales(Array.isArray(s.data) ? s.data : []);
    } catch (e) { const msg = formatApiErrorDetail(e.response?.data?.detail) || "Could not load Packages."; setError(msg); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const filtered = useMemo(() => items.filter((p) => `${p.name} ${p.package_type} ${p.description || ""}`.toLowerCase().includes(search.toLowerCase())), [items, search]);
  const set = (key, value) => setForm((v) => ({ ...v, [key]: value }));
  const openCreate = () => { setEditing(null); setForm(EMPTY); setShowForm(true); };
  const openEdit = (p) => { setEditing(p); setForm({ ...EMPTY, ...p, price: String(p.price ?? ""), games: (p.games || []).join(", "), table_types: (p.table_types || []).join(", "), player_limit: p.player_limit ?? "", duration_minutes: p.duration_minutes ?? "", play_credits: p.play_credits ?? "", validity_days: p.validity_days ?? 30, usage_limit: p.usage_limit ?? "" }); setShowForm(true); };
  const save = async (e) => {
    e.preventDefault(); if (!canManage) return;
    const payload = { ...form, name: form.name.trim(), price: Number(form.price), games: form.games.split(",").map(x => x.trim()).filter(Boolean), table_types: form.table_types.split(",").map(x => x.trim()).filter(Boolean), player_limit: form.player_limit === "" ? null : Number(form.player_limit), duration_minutes: form.duration_minutes === "" ? null : Number(form.duration_minutes), play_credits: form.play_credits === "" ? null : Number(form.play_credits), validity_days: Number(form.validity_days), usage_limit: form.usage_limit === "" ? null : Number(form.usage_limit) };
    if (!payload.name || !Number.isFinite(payload.price) || payload.price < 0) return toast.error("Enter a package name and valid price.");
    if (payload.package_type === "prepaid_play" && !payload.play_credits) return toast.error("Prepaid Play requires play credits.");
    if (["fixed_price", "booking"].includes(payload.package_type) && !payload.duration_minutes) return toast.error("Enter the package duration.");
    setSaving(true);
    try { if (editing) await api.put(`/packages/${editing.id}`, payload); else await api.post("/packages", payload); toast.success(editing ? "Package updated" : "Package created"); setShowForm(false); await load(); }
    catch (e) { toast.error(formatApiErrorDetail(e.response?.data?.detail) || "Could not save package."); }
    finally { setSaving(false); }
  };
  const toggle = async (p) => { try { await api.post(`/packages/${p.id}/status`, { is_active: p.is_active === false }); await load(); toast.success(p.is_active === false ? "Package activated" : "Package deactivated"); } catch (e) { toast.error(formatApiErrorDetail(e.response?.data?.detail) || "Could not update status."); } };
  const remove = async (p) => { if (!window.confirm(`Delete ${p.name}?`)) return; try { await api.delete(`/packages/${p.id}`); toast.success("Package deleted"); await load(); } catch (e) { toast.error(formatApiErrorDetail(e.response?.data?.detail) || "Could not delete package."); } };
  const openSell = (p) => { setSalePackage(p); setSale({ customer_name: "", phone: "", amount_paid: String(p.price), payment_method: "cash", notes: "" }); setShowSale(true); };
  const sell = async (e) => { e.preventDefault(); if (!canSell || !salePackage) return; setSaving(true); try { await api.post("/package-sales", { ...sale, package_id: salePackage.id, amount_paid: Number(sale.amount_paid) }); toast.success("Package sale recorded"); setShowSale(false); await load(); setTab("sales"); } catch (e) { toast.error(formatApiErrorDetail(e.response?.data?.detail) || "Could not record sale."); } finally { setSaving(false); } };
  const activeCount = items.filter(x => x.is_active !== false).length;
  const activeSales = sales.filter(x => x.status === "active").length;

  if (loading && !items.length && !error) return <PageSkeleton />;
  if (error && !items.length) return <PageState type="error" title="Packages unavailable" description={error} onRetry={load} />;

  return <div className="space-y-6 text-white">
    <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
      <div><p className="mb-2 text-xs font-bold uppercase tracking-[.24em] text-green-500">Sales and play offers</p><h1 className="text-3xl font-bold">Packages</h1><p className="mt-2 text-sm text-gray-400">Create offers, sell them through staff, and keep a record of package sales.</p></div>
      {canManage && <button onClick={openCreate} className="inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-green-500 px-4 text-sm font-bold text-black hover:bg-green-400"><Plus size={17}/> Create Package</button>}
    </div>
    <div className="grid gap-3 sm:grid-cols-3">
      <div className="rounded-xl border border-[#292929] bg-[#121212] p-4"><div className="text-xs text-gray-500">Total packages</div><div className="mt-1 text-2xl font-bold">{items.length}</div></div>
      <div className="rounded-xl border border-[#292929] bg-[#121212] p-4"><div className="text-xs text-gray-500">Active offers</div><div className="mt-1 text-2xl font-bold text-green-400">{activeCount}</div></div>
      <div className="rounded-xl border border-[#292929] bg-[#121212] p-4"><div className="text-xs text-gray-500">Active customer packages</div><div className="mt-1 text-2xl font-bold">{activeSales}</div></div>
    </div>
    <div className="flex flex-wrap items-center gap-2 border-b border-[#292929] pb-3">
      <button onClick={() => setTab("catalog")} className={`rounded-lg px-4 py-2 text-sm font-semibold ${tab === "catalog" ? "bg-green-500 text-black" : "bg-[#171717] text-gray-400"}`}>Package catalogue</button>
      <button onClick={() => setTab("sales")} className={`rounded-lg px-4 py-2 text-sm font-semibold ${tab === "sales" ? "bg-green-500 text-black" : "bg-[#171717] text-gray-400"}`}>Sales history</button>
    </div>
    {tab === "catalog" ? <>
      <div className="relative max-w-md"><Search className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500" size={16}/><input className={`${field} pl-9`} placeholder="Search packages..." value={search} onChange={e => setSearch(e.target.value)}/></div>
      {filtered.length ? <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">{filtered.map(p => <article key={p.id} className={`rounded-2xl border bg-[#121212] p-5 ${p.is_active === false ? "border-amber-800/50 opacity-75" : "border-[#292929]"}`}>
        <div className="flex items-start justify-between gap-3"><div><div className="text-xs font-semibold uppercase tracking-wide text-green-400">{TYPES.find(t => t.value === p.package_type)?.label || p.package_type}</div><h3 className="mt-1 text-lg font-bold">{p.name}</h3></div><span className={`rounded-full px-2 py-1 text-[10px] font-bold ${p.is_active === false ? "bg-amber-500/10 text-amber-400" : "bg-green-500/10 text-green-400"}`}>{p.is_active === false ? "INACTIVE" : "ACTIVE"}</span></div>
        <div className="mt-4 text-3xl font-bold">{inr(p.price)}</div><p className="mt-2 min-h-10 text-sm text-gray-400">{p.description || "No description added."}</p>
        <div className="mt-4 grid grid-cols-2 gap-2 text-xs text-gray-400"><div className="rounded-lg bg-[#1a1a1a] p-2"><Clock3 size={14} className="mb-1 text-gray-500"/>{p.duration_minutes ? `${p.duration_minutes} minutes` : p.play_credits ? `${p.play_credits} play credits` : "Custom terms"}</div><div className="rounded-lg bg-[#1a1a1a] p-2"><Users size={14} className="mb-1 text-gray-500"/>{p.player_limit ? `Up to ${p.player_limit} players` : "Player limit flexible"}</div></div>
        <div className="mt-3 text-xs text-gray-500">Valid for {p.validity_days || 30} days {p.games?.length ? `· ${p.games.join(", ")}` : ""}</div>
        <div className="mt-5 flex flex-wrap gap-2">{canSell && p.is_active !== false && <button onClick={() => openSell(p)} className="inline-flex h-9 items-center gap-2 rounded-lg bg-green-600 px-3 text-xs font-bold text-white hover:bg-green-500"><ShoppingCart size={14}/> Sell package</button>}{canManage && <><button onClick={() => openEdit(p)} className="inline-flex h-9 items-center gap-1 rounded-lg border border-[#333] px-3 text-xs text-gray-300 hover:bg-[#222]"><Pencil size={13}/> Edit</button><button onClick={() => toggle(p)} className="inline-flex h-9 items-center gap-1 rounded-lg border border-[#333] px-3 text-xs text-gray-300 hover:bg-[#222]"><Power size={13}/>{p.is_active === false ? "Activate" : "Deactivate"}</button><button onClick={() => remove(p)} className="inline-flex h-9 items-center gap-1 rounded-lg border border-red-900/40 px-3 text-xs text-red-300 hover:bg-red-950/40"><Trash2 size={13}/></button></>}</div>
      </article>)}</div> : <div className="rounded-xl border border-dashed border-[#333] p-10 text-center text-sm text-gray-500">No packages found.</div>}
    </> : <div className="overflow-hidden rounded-xl border border-[#292929] bg-[#111]">{sales.length ? <div className="overflow-x-auto"><table className="w-full min-w-[850px] text-left text-sm"><thead className="bg-[#191919] text-xs uppercase text-gray-500"><tr>{["Customer", "Package", "Sold on", "Paid", "Due", "Expires", "Status", "Sold by"].map(x => <th key={x} className="px-4 py-3">{x}</th>)}</tr></thead><tbody>{sales.map(x => <tr key={x.id} className="border-t border-[#242424]"><td className="px-4 py-3"><div className="font-semibold">{x.customer_name}</div><div className="text-xs text-gray-500">{x.phone || "—"}</div></td><td className="px-4 py-3">{x.package_name}<div className="text-xs text-gray-500">{TYPES.find(t => t.value === x.package_type)?.label || x.package_type}</div></td><td className="px-4 py-3 text-gray-400">{x.sold_at ? new Date(x.sold_at).toLocaleDateString("en-IN") : "—"}</td><td className="px-4 py-3">{inr(x.amount_paid)}</td><td className="px-4 py-3">{inr(x.balance_due)}</td><td className="px-4 py-3 text-gray-400">{x.expires_at ? new Date(x.expires_at).toLocaleDateString("en-IN") : "—"}</td><td className="px-4 py-3"><span className="rounded-full bg-green-500/10 px-2 py-1 text-xs text-green-400">{x.status}</span></td><td className="px-4 py-3 text-gray-400">{x.sold_by_name || "—"}</td></tr>)}</tbody></table></div> : <div className="p-10 text-center text-sm text-gray-500">No package sales recorded yet.</div>}</div>}

    {showForm && <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-3 backdrop-blur-sm">
      <form onSubmit={save} className="flex max-h-[94vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-[#343434] bg-[#121212] shadow-2xl">
        <div className="flex shrink-0 items-center justify-between border-b border-white/10 px-5 py-4 sm:px-6">
          <div><p className="text-[10px] font-bold uppercase tracking-[.22em] text-green-400">Package builder</p><h2 className="mt-1 text-xl font-bold">{editing ? "Edit package" : "Create a package"}</h2><p className="mt-1 text-xs text-gray-500">Set the offer, eligible games and redemption rules.</p></div>
          <button type="button" onClick={() => setShowForm(false)} aria-label="Close" className="rounded-xl border border-white/10 p-2.5 text-gray-400 transition hover:bg-white/10 hover:text-white"><X size={18}/></button>
        </div>
        <div className="min-h-0 flex-1 space-y-6 overflow-y-auto px-5 py-5 sm:px-6">
          <section className="space-y-3">
            <div><h3 className="text-sm font-semibold text-white">1. Package details</h3><p className="mt-1 text-xs text-gray-500">Give this offer a clear name and choose how it works.</p></div>
            <label className="block text-xs font-medium text-gray-400">Package name <span className="text-red-400">*</span><input required maxLength={120} className={`${field} mt-1.5 h-11`} value={form.name} onChange={e => set("name", e.target.value)} placeholder="e.g. Weekend Snooker Pass"/></label>
            <div className="grid gap-2 sm:grid-cols-2">
              {TYPES.map(t => <button type="button" key={t.value} onClick={() => set("package_type", t.value)} className={`rounded-xl border p-3 text-left transition ${form.package_type === t.value ? "border-green-500 bg-green-500/10 ring-1 ring-green-500/30" : "border-[#303030] bg-[#181818] hover:border-[#555]"}`}><div className="flex items-center justify-between gap-2"><span className={`text-sm font-semibold ${form.package_type === t.value ? "text-green-300" : "text-gray-200"}`}>{t.label}</span><span className={`flex h-4 w-4 items-center justify-center rounded-full border ${form.package_type === t.value ? "border-green-400 bg-green-500" : "border-gray-600"}`}>{form.package_type === t.value && <span className="h-1.5 w-1.5 rounded-full bg-black"/>}</span></div><p className="mt-1 text-xs leading-relaxed text-gray-500">{t.hint}</p></button>)}
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block text-xs font-medium text-gray-400">Package price (₹) <span className="text-red-400">*</span><input required type="number" min="0" step="0.01" className={`${field} mt-1.5 h-11`} value={form.price} onChange={e => set("price", e.target.value)} placeholder="0.00"/></label>
              <label className="block text-xs font-medium text-gray-400">Validity <span className="text-red-400">*</span><div className="relative mt-1.5"><input required type="number" min="1" max="3650" className={`${field} h-11 pr-16`} value={form.validity_days} onChange={e => set("validity_days", e.target.value)}/><span className="pointer-events-none absolute right-3 top-3 text-xs text-gray-500">days</span></div></label>
            </div>
          </section>
          <section className="space-y-3 border-t border-white/10 pt-5">
            <div><h3 className="text-sm font-semibold text-white">2. Package benefits</h3><p className="mt-1 text-xs text-gray-500">Only the fields relevant to the selected package type are required.</p></div>
            <div className="grid gap-3 sm:grid-cols-2">
              {(form.package_type === "prepaid_play" || form.package_type === "custom") && <label className="block text-xs font-medium text-gray-400">Play credits {form.package_type === "prepaid_play" && <span className="text-red-400">*</span>}<input type="number" min="1" className={`${field} mt-1.5 h-11`} value={form.play_credits} onChange={e => set("play_credits", e.target.value)} placeholder="e.g. 10 sessions"/></label>}
              {(form.package_type === "fixed_price" || form.package_type === "booking") && <label className="block text-xs font-medium text-gray-400">Included duration (minutes) <span className="text-red-400">*</span><input required type="number" min="1" className={`${field} mt-1.5 h-11`} value={form.duration_minutes} onChange={e => set("duration_minutes", e.target.value)} placeholder="e.g. 60"/></label>}
              <label className="block text-xs font-medium text-gray-400">Maximum players <span className="font-normal text-gray-600">(optional)</span><input type="number" min="1" max="20" className={`${field} mt-1.5 h-11`} value={form.player_limit} onChange={e => set("player_limit", e.target.value)} placeholder="No limit"/></label>
              <label className="block text-xs font-medium text-gray-400">Maximum uses <span className="font-normal text-gray-600">(optional)</span><input type="number" min="1" className={`${field} mt-1.5 h-11`} value={form.usage_limit} onChange={e => set("usage_limit", e.target.value)} placeholder="Unlimited"/></label>
            </div>
          </section>
          <section className="space-y-3 border-t border-white/10 pt-5">
            <div><h3 className="text-sm font-semibold text-white">3. Where can it be used?</h3><p className="mt-1 text-xs text-gray-500">Select applicable games. Leave all selected to allow every game.</p></div>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {[{v:"snooker",l:"Snooker"},{v:"mini_snooker",l:"Mini Snooker"},{v:"pool",l:"Pool"},{v:"ps5",l:"PS5"}].map(g => { const selected = form.games.split(",").map(x=>x.trim()).filter(Boolean).includes(g.v); return <button type="button" key={g.v} aria-pressed={selected} onClick={() => { const values = form.games.split(",").map(x=>x.trim()).filter(Boolean); set("games", (selected ? values.filter(x=>x!==g.v) : [...values,g.v]).join(", ")); }} className={`rounded-xl border px-3 py-3 text-sm font-semibold transition ${selected ? "border-green-500/60 bg-green-500/10 text-green-300" : "border-[#303030] bg-[#181818] text-gray-500 hover:border-[#555]"}`}><span className={`mr-2 inline-flex h-4 w-4 items-center justify-center rounded border text-[10px] ${selected ? "border-green-400 bg-green-500 text-black" : "border-gray-600"}`}>{selected ? "✓" : ""}</span>{g.l}</button>; })}
            </div>
            <label className="block text-xs font-medium text-gray-400">Specific table types / station names <span className="font-normal text-gray-600">(optional, comma-separated)</span><input className={`${field} mt-1.5 h-11`} value={form.table_types} onChange={e => set("table_types", e.target.value)} placeholder="e.g. Table 1, PS5 Station 2"/></label>
          </section>
          <section className="space-y-3 border-t border-white/10 pt-5">
            <div><h3 className="text-sm font-semibold text-white">4. Description and conditions</h3><p className="mt-1 text-xs text-gray-500">Explain the offer and any rules staff should communicate.</p></div>
            <label className="block text-xs font-medium text-gray-400">Short description<textarea rows="2" maxLength={500} className={`${field} mt-1.5 h-auto resize-y py-3`} value={form.description} onChange={e => set("description", e.target.value)} placeholder="What does the customer get with this package?"/></label>
            <div className="grid gap-3 sm:grid-cols-2"><label className="block text-xs font-medium text-gray-400">Terms & conditions<textarea rows="3" className={`${field} mt-1.5 h-auto resize-y py-3`} value={form.terms} onChange={e => set("terms", e.target.value)} placeholder="Payment, redemption and expiry terms..."/></label><label className="block text-xs font-medium text-gray-400">Restrictions<textarea rows="3" className={`${field} mt-1.5 h-auto resize-y py-3`} value={form.restrictions} onChange={e => set("restrictions", e.target.value)} placeholder="Days, timings or other restrictions..."/></label></div>
          </section>
          <label className="flex cursor-pointer items-center justify-between gap-4 rounded-xl border border-[#303030] bg-[#181818] p-4"><span><span className="block text-sm font-semibold text-gray-200">Make package active</span><span className="mt-1 block text-xs text-gray-500">Active packages can be sold by staff.</span></span><input type="checkbox" checked={form.is_active} onChange={e => set("is_active", e.target.checked)} className="h-5 w-5 shrink-0 accent-green-500"/></label>
        </div>
        <div className="flex shrink-0 flex-col-reverse gap-2 border-t border-white/10 bg-[#151515] px-5 py-4 sm:flex-row sm:justify-end sm:px-6"><button type="button" onClick={() => setShowForm(false)} className="h-11 rounded-xl border border-[#383838] px-5 text-sm font-semibold text-gray-300 transition hover:bg-white/5">Cancel</button><button disabled={saving} className="inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-green-500 px-6 text-sm font-bold text-black transition hover:bg-green-400 disabled:cursor-not-allowed disabled:opacity-50">{saving ? "Saving package..." : editing ? "Save changes" : "Create package"}</button></div>
      </form>
    </div>}

    {showSale && salePackage && <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-3 backdrop-blur-sm"><form onSubmit={sell} className="w-full max-w-md rounded-2xl border border-[#333] bg-[#151515] p-5 shadow-2xl"><div className="mb-4 flex items-center justify-between"><div><h2 className="text-xl font-bold">Sell package</h2><p className="mt-1 text-sm text-green-400">{salePackage.name} · {inr(salePackage.price)}</p></div><button type="button" onClick={() => setShowSale(false)} className="rounded-lg p-2 text-gray-400 hover:bg-[#252525]"><X size={18}/></button></div><div className="space-y-3"><label className="block text-xs text-gray-400">Customer name<input required className={`${field} mt-1`} value={sale.customer_name} onChange={e => setSale(v => ({...v, customer_name:e.target.value}))}/></label><label className="block text-xs text-gray-400">Phone<input className={`${field} mt-1`} value={sale.phone} onChange={e => setSale(v => ({...v, phone:e.target.value}))}/></label><label className="block text-xs text-gray-400">Amount received (₹)<input required type="number" min="0" max={salePackage.price} step="0.01" className={`${field} mt-1`} value={sale.amount_paid} onChange={e => setSale(v => ({...v, amount_paid:e.target.value}))}/></label><label className="block text-xs text-gray-400">Payment method<select className={`${field} mt-1`} value={sale.payment_method} onChange={e => setSale(v => ({...v, payment_method:e.target.value}))}>{["cash","upi","card","bank","credit"].map(x => <option key={x} value={x}>{x.toUpperCase()}</option>)}</select></label><label className="block text-xs text-gray-400">Notes<textarea rows="2" className={`${field} mt-1 h-auto py-2`} value={sale.notes} onChange={e => setSale(v => ({...v, notes:e.target.value}))}/></label></div><div className="mt-5 flex justify-end gap-2"><button type="button" onClick={() => setShowSale(false)} className="h-10 rounded-lg border border-[#333] px-4 text-sm text-gray-300">Cancel</button><button disabled={saving} className="h-10 rounded-lg bg-green-500 px-5 text-sm font-bold text-black disabled:opacity-50">{saving ? "Saving..." : "Confirm sale"}</button></div></form></div>}
  </div>;
}
