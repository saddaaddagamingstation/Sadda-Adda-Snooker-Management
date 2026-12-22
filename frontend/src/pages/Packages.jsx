import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Package, Plus, Pencil, Trash2, X, Power, Search, Clock3, Users } from "lucide-react";
import api, { inr, formatApiErrorDetail } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import PageSkeleton from "@/components/states/PageSkeleton";
import PageState from "@/components/states/PageState";

const EMPTY = { name: "", description: "", price: "", games: "snooker, mini_snooker, pool, ps5", table_types: "", player_limit: "", duration_minutes: "60", terms: "", restrictions: "", is_active: true };
const field = "w-full h-10 rounded-lg border border-[#303030] bg-[#0d0d0d] px-3 text-sm text-white outline-none focus:border-green-600";

export default function Packages() {
  const { can } = useAuth();
  const canManage = can("packages_manage");
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState(EMPTY);
  const [showForm, setShowForm] = useState(false);
  const [search, setSearch] = useState("");
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true); setError("");
    try {
      const p = await api.get("/packages");
      setItems(Array.isArray(p.data) ? p.data : []);
    } catch (e) { const msg = formatApiErrorDetail(e.response?.data?.detail) || "Could not load Packages."; setError(msg); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const filtered = useMemo(() => items.filter((p) => `${p.name} ${p.description || ""}`.toLowerCase().includes(search.toLowerCase())), [items, search]);
  const set = (key, value) => setForm((v) => ({ ...v, [key]: value }));
  const openCreate = () => { setEditing(null); setForm(EMPTY); setShowForm(true); };
  const openEdit = (p) => { setEditing(p); setForm({ ...EMPTY, ...p, price: String(p.price ?? ""), games: (p.games || []).join(", "), table_types: (p.table_types || []).join(", "), player_limit: p.player_limit ?? "", duration_minutes: p.duration_minutes ?? 60 }); setShowForm(true); };
  const save = async (e) => {
    e.preventDefault(); if (!canManage) return;
    const payload = { ...form, name: form.name.trim(), price: Number(form.price), games: form.games.split(",").map(x => x.trim()).filter(Boolean), table_types: form.table_types.split(",").map(x => x.trim()).filter(Boolean), player_limit: form.player_limit === "" ? null : Number(form.player_limit), duration_minutes: form.duration_minutes === "" ? null : Number(form.duration_minutes) };
    if (!payload.name || !Number.isFinite(payload.price) || payload.price < 0) return toast.error("Enter a package name and valid price.");
    if (!payload.duration_minutes) return toast.error("Enter the package duration. Packages must define a session duration.");
    setSaving(true);
    try { if (editing) await api.put(`/packages/${editing.id}`, payload); else await api.post("/packages", payload); toast.success(editing ? "Package updated" : "Package created"); setShowForm(false); await load(); }
    catch (e) { toast.error(formatApiErrorDetail(e.response?.data?.detail) || "Could not save package."); }
    finally { setSaving(false); }
  };
  const toggle = async (p) => { try { await api.post(`/packages/${p.id}/status`, { is_active: p.is_active === false }); await load(); toast.success(p.is_active === false ? "Package activated" : "Package deactivated"); } catch (e) { toast.error(formatApiErrorDetail(e.response?.data?.detail) || "Could not update status."); } };
  const remove = async (p) => { if (!window.confirm(`Delete ${p.name}?`)) return; try { await api.delete(`/packages/${p.id}`); toast.success("Package deleted"); await load(); } catch (e) { toast.error(formatApiErrorDetail(e.response?.data?.detail) || "Could not delete package."); } };
  const activeCount = items.filter(x => x.is_active !== false).length;

  if (loading && !items.length && !error) return <PageSkeleton />;
  if (error && !items.length) return <PageState type="error" title="Packages unavailable" description={error} onRetry={load} />;

  return <div className="space-y-6 text-white">
    <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
      <div><p className="mb-2 text-xs font-bold uppercase tracking-[.24em] text-green-500">Session and booking pricing</p><h1 className="text-3xl font-bold">Packages</h1><p className="mt-2 text-sm text-gray-400">Create reusable game packages that staff can apply to sessions and bookings.</p></div>
      {canManage && <button onClick={openCreate} className="inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-green-500 px-4 text-sm font-bold text-black hover:bg-green-400"><Plus size={17}/> Create Package</button>}
    </div>
    <div className="grid gap-3 sm:grid-cols-2">
      <div className="rounded-xl border border-[#292929] bg-[#121212] p-4"><div className="text-xs text-gray-500">Total packages</div><div className="mt-1 text-2xl font-bold">{items.length}</div></div>
      <div className="rounded-xl border border-[#292929] bg-[#121212] p-4"><div className="text-xs text-gray-500">Active packages</div><div className="mt-1 text-2xl font-bold text-green-400">{activeCount}</div></div>
    </div>
    <>
      <div className="relative max-w-md"><Search className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500" size={16}/><input className={`${field} pl-9`} placeholder="Search packages..." value={search} onChange={e => setSearch(e.target.value)}/></div>
      {filtered.length ? <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">{filtered.map(p => <article key={p.id} className={`rounded-2xl border bg-[#121212] p-5 ${p.is_active === false ? "border-amber-800/50 opacity-75" : "border-[#292929]"}`}>
        <div className="flex items-start justify-between gap-3"><div><div className="text-xs font-semibold uppercase tracking-wide text-green-400">Game package</div><h3 className="mt-1 text-lg font-bold">{p.name}</h3></div><span className={`rounded-full px-2 py-1 text-[10px] font-bold ${p.is_active === false ? "bg-amber-500/10 text-amber-400" : "bg-green-500/10 text-green-400"}`}>{p.is_active === false ? "INACTIVE" : "ACTIVE"}</span></div>
        <div className="mt-4 text-3xl font-bold">{inr(p.price)}</div><p className="mt-2 min-h-10 text-sm text-gray-400">{p.description || "No description added."}</p>
        <div className="mt-4 grid grid-cols-2 gap-2 text-xs text-gray-400"><div className="rounded-lg bg-[#1a1a1a] p-2"><Clock3 size={14} className="mb-1 text-gray-500"/>{p.duration_minutes ? `${p.duration_minutes} minutes` : "Duration not set"}</div><div className="rounded-lg bg-[#1a1a1a] p-2"><Users size={14} className="mb-1 text-gray-500"/>{p.player_limit ? `Up to ${p.player_limit} players` : "Player limit flexible"}</div></div>
        <div className="mt-3 text-xs text-gray-500">{p.games?.length ? p.games.join(", ") : "All games"}</div>
        <div className="mt-5 flex flex-wrap gap-2">{canManage && <><button onClick={() => openEdit(p)} className="inline-flex h-9 items-center gap-1 rounded-lg border border-[#333] px-3 text-xs text-gray-300 hover:bg-[#222]"><Pencil size={13}/> Edit</button><button onClick={() => toggle(p)} className="inline-flex h-9 items-center gap-1 rounded-lg border border-[#333] px-3 text-xs text-gray-300 hover:bg-[#222]"><Power size={13}/>{p.is_active === false ? "Activate" : "Deactivate"}</button><button onClick={() => remove(p)} className="inline-flex h-9 items-center gap-1 rounded-lg border border-red-900/40 px-3 text-xs text-red-300 hover:bg-red-950/40"><Trash2 size={13}/></button></>}</div>
      </article>)}</div> : <div className="rounded-xl border border-dashed border-[#333] p-10 text-center text-sm text-gray-500">No packages found.</div>}
    </>

    {showForm && <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-3 backdrop-blur-sm">
      <form onSubmit={save} className="flex max-h-[94vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-[#343434] bg-[#121212] shadow-2xl">
        <div className="flex shrink-0 items-center justify-between border-b border-white/10 px-5 py-4 sm:px-6">
          <div><p className="text-[10px] font-bold uppercase tracking-[.22em] text-green-400">Package builder</p><h2 className="mt-1 text-xl font-bold">{editing ? "Edit package" : "Create a package"}</h2><p className="mt-1 text-xs text-gray-500">Set the package price, duration, player limit and eligible games.</p></div>
          <button type="button" onClick={() => setShowForm(false)} aria-label="Close" className="rounded-xl border border-white/10 p-2.5 text-gray-400 transition hover:bg-white/10 hover:text-white"><X size={18}/></button>
        </div>
        <div className="min-h-0 flex-1 space-y-6 overflow-y-auto px-5 py-5 sm:px-6">
          <section className="space-y-3">
            <div><h3 className="text-sm font-semibold text-white">1. Package details</h3><p className="mt-1 text-xs text-gray-500">Give this package a name, price and applicable games.</p></div>
            <label className="block text-xs font-medium text-gray-400">Package name <span className="text-red-400">*</span><input required maxLength={120} className={`${field} mt-1.5 h-11`} value={form.name} onChange={e => set("name", e.target.value)} placeholder="e.g. Weekend Snooker Pass"/></label>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block text-xs font-medium text-gray-400">Package price (₹) <span className="text-red-400">*</span><input required type="number" min="0" step="0.01" className={`${field} mt-1.5 h-11`} value={form.price} onChange={e => set("price", e.target.value)} placeholder="0.00"/></label>
              
            </div>
          </section>
          <section className="space-y-3 border-t border-white/10 pt-5">
            <div><h3 className="text-sm font-semibold text-white">2. Package benefits</h3><p className="mt-1 text-xs text-gray-500">Configure the fixed session duration and player limit included in this package.</p></div>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block text-xs font-medium text-gray-400">Included duration (minutes) <span className="text-red-400">*</span><input required type="number" min="1" className={`${field} mt-1.5 h-11`} value={form.duration_minutes} onChange={e => set("duration_minutes", e.target.value)} placeholder="e.g. 60"/></label>
              <label className="block text-xs font-medium text-gray-400">Maximum players <span className="font-normal text-gray-600">(optional)</span><input type="number" min="1" max="20" className={`${field} mt-1.5 h-11`} value={form.player_limit} onChange={e => set("player_limit", e.target.value)} placeholder="No limit"/></label>
            </div>
          </section>
          <section className="space-y-3 border-t border-white/10 pt-5">
            <div><h3 className="text-sm font-semibold text-white">3. Where can it be used?</h3><p className="mt-1 text-xs text-gray-500">Select the games where this package can be used.</p></div>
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
          <label className="flex cursor-pointer items-center justify-between gap-4 rounded-xl border border-[#303030] bg-[#181818] p-4"><span><span className="block text-sm font-semibold text-gray-200">Make package active</span><span className="mt-1 block text-xs text-gray-500">Active packages appear in session and booking billing selectors.</span></span><input type="checkbox" checked={form.is_active} onChange={e => set("is_active", e.target.checked)} className="h-5 w-5 shrink-0 accent-green-500"/></label>
        </div>
        <div className="flex shrink-0 flex-col-reverse gap-2 border-t border-white/10 bg-[#151515] px-5 py-4 sm:flex-row sm:justify-end sm:px-6"><button type="button" onClick={() => setShowForm(false)} className="h-11 rounded-xl border border-[#383838] px-5 text-sm font-semibold text-gray-300 transition hover:bg-white/5">Cancel</button><button disabled={saving} className="inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-green-500 px-6 text-sm font-bold text-black transition hover:bg-green-400 disabled:cursor-not-allowed disabled:opacity-50">{saving ? "Saving package..." : editing ? "Save changes" : "Create package"}</button></div>
      </form>
    </div>}
  </div>;
}
