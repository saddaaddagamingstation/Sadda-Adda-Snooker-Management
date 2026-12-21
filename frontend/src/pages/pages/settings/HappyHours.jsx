import { useEffect, useState } from "react";
import api, { formatApiErrorDetail } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { toast } from "sonner";

const EMPTY_RULE = { id: "", name: "Happy Hours", start_time: "14:00", end_time: "17:00", days: [0,1,2,3,4,5,6], game_types: ["snooker","mini_snooker","pool","ps5"], discount_percent: 10, active: true };

export default function HappyHours() {
  const { can } = useAuth();
  const canManageSettings = can("settings_update");
  const [happyHours, setHappyHours] = useState([]);
  const [savedHappyHours, setSavedHappyHours] = useState("[]");
  const [savingHappyHours, setSavingHappyHours] = useState(false);
  const [happyHourForm, setHappyHourForm] = useState(EMPTY_RULE);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let active = true;
    api.get("/settings/happy-hours").then(({data}) => {
      if (!active) return;
      const rules = Array.isArray(data?.rules) ? data.rules : [];
      setHappyHours(rules); setSavedHappyHours(JSON.stringify(rules));
    }).catch((e) => toast.error(formatApiErrorDetail(e.response?.data?.detail) || "Could not load Happy Hours."))
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);
  const saveHappyHours = async () => {
    if (!canManageSettings) return toast.error("You do not have permission to change Happy Hours.");
    setSavingHappyHours(true);
    try {
      const { data } = await api.put("/settings/happy-hours", { rules: happyHours });
      const rules = Array.isArray(data?.rules) ? data.rules : [];
      setHappyHours(rules); setSavedHappyHours(JSON.stringify(rules)); toast.success("Happy Hours saved successfully.");
    } catch (e) { toast.error(formatApiErrorDetail(e.response?.data?.detail) || "Could not save Happy Hours."); }
    finally { setSavingHappyHours(false); }
  };
  const saveHappyHourRule = () => {
    const rule = { ...happyHourForm, discount_percent: Number(happyHourForm.discount_percent) };
    if (!rule.name.trim() || !rule.days.length || !rule.game_types.length || rule.start_time === rule.end_time || rule.discount_percent < 0 || rule.discount_percent > 100) {
      toast.error("Enter a name, valid discount and time range, at least one day and one game."); return;
    }
    setHappyHours(old => rule.id ? old.map(item => item.id === rule.id ? rule : item) : [...old, { ...rule, id: crypto.randomUUID() }]);
    setHappyHourForm(EMPTY_RULE);
  };
  const toggleHappyHourChoice = (field, value) => setHappyHourForm(old => ({ ...old, [field]: old[field].includes(value) ? old[field].filter(item => item !== value) : [...old[field], value] }));
  const happyHoursChanged = JSON.stringify(happyHours) !== savedHappyHours;
  if (loading) return <div className="max-w-5xl mx-auto animate-pulse rounded-2xl border border-[#292929] bg-[#141414] p-6 text-sm text-gray-500">Loading Happy Hours…</div>;
  return <div className="max-w-5xl mx-auto space-y-5">
    <div><h1 className="text-2xl font-bold text-white">Happy Hours</h1><p className="mt-2 text-sm text-gray-400">Scheduled discounts apply to table/game charges when a session starts inside an active time window. Snacks and add-ons are not discounted.</p></div>

      <section className="rounded-2xl border border-[#292929] bg-[#141414] p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold text-white">Happy Hours</h2>
            <p className="mt-1 text-xs text-gray-400">Scheduled discounts apply to table/game charges when a session starts inside an active time window. Snacks and add-ons are not discounted.</p>
          </div>
          <span className="text-xs text-gray-500">{happyHours.length} {happyHours.length === 1 ? "rule" : "rules"}</span>
        </div>

        {happyHours.length > 0 && <div className="space-y-2">
          {happyHours.map((rule) => (
            <div key={rule.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#303030] bg-[#0d0d0d] p-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-white">{rule.name}</span>
                  <span className={`text-[10px] rounded-full px-2 py-0.5 ${rule.active ? "bg-green-500/10 text-green-300" : "bg-gray-700/40 text-gray-400"}`}>{rule.active ? "Active" : "Paused"}</span>
                  <span className="text-sm font-bold text-green-400">{rule.discount_percent}% off</span>
                </div>
                <p className="mt-1 text-xs text-gray-400">{rule.start_time}–{rule.end_time} · {(rule.days || []).map((d) => ["Mon","Tue","Wed","Thu","Fri","Sat","Sun"][d]).join(", ")}</p>
                <p className="mt-1 text-[11px] text-gray-500">{(rule.game_types || []).map((g) => g.replace("_", " ")).join(" · ")}</p>
              </div>
              {canManageSettings && <div className="flex gap-2">
                <button type="button" onClick={() => setHappyHourForm({ ...rule })} className="rounded-lg border border-[#383838] px-3 py-2 text-xs text-gray-200 hover:bg-[#202020]">Edit</button>
                <button type="button" onClick={() => setHappyHours((old) => old.map((item) => item.id === rule.id ? { ...item, active: !item.active } : item))} className="rounded-lg border border-[#383838] px-3 py-2 text-xs text-gray-200 hover:bg-[#202020]">{rule.active ? "Pause" : "Enable"}</button>
                <button type="button" onClick={() => setHappyHours((old) => old.filter((item) => item.id !== rule.id))} className="rounded-lg border border-red-500/30 px-3 py-2 text-xs text-red-300 hover:bg-red-500/10">Delete</button>
              </div>}
            </div>
          ))}
        </div>}

        {canManageSettings && <div className="rounded-xl border border-[#303030] bg-[#0d0d0d] p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-white">{happyHourForm.id ? "Edit schedule" : "Add schedule"}</h3>
            {happyHourForm.id && <button type="button" onClick={() => setHappyHourForm({ id: "", name: "Happy Hours", start_time: "14:00", end_time: "17:00", days: [0,1,2,3,4,5,6], game_types: ["snooker","mini_snooker","pool","ps5"], discount_percent: 10, active: true })} className="text-xs text-gray-400">Cancel edit</button>}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="text-xs text-gray-400 space-y-1">Name<input value={happyHourForm.name} onChange={(e) => setHappyHourForm((f) => ({ ...f, name: e.target.value }))} className="w-full h-10 rounded-lg border border-[#333] bg-[#171717] px-3 text-sm text-white" /></label>
            <label className="text-xs text-gray-400 space-y-1">Discount (%)<input type="number" min="0" max="100" value={happyHourForm.discount_percent} onChange={(e) => setHappyHourForm((f) => ({ ...f, discount_percent: e.target.value }))} className="w-full h-10 rounded-lg border border-[#333] bg-[#171717] px-3 text-sm text-white" /></label>
            <label className="text-xs text-gray-400 space-y-1">Start time<input type="time" value={happyHourForm.start_time} onChange={(e) => setHappyHourForm((f) => ({ ...f, start_time: e.target.value }))} className="w-full h-10 rounded-lg border border-[#333] bg-[#171717] px-3 text-sm text-white" /></label>
            <label className="text-xs text-gray-400 space-y-1">End time<input type="time" value={happyHourForm.end_time} onChange={(e) => setHappyHourForm((f) => ({ ...f, end_time: e.target.value }))} className="w-full h-10 rounded-lg border border-[#333] bg-[#171717] px-3 text-sm text-white" /></label>
          </div>
          <div>
            <p className="mb-2 text-xs font-semibold text-gray-400">Days</p>
            <div className="flex flex-wrap gap-2">{["Mon","Tue","Wed","Thu","Fri","Sat","Sun"].map((day, index) => <button key={day} type="button" onClick={() => toggleHappyHourChoice("days", index)} className={`rounded-lg border px-3 py-2 text-xs ${happyHourForm.days.includes(index) ? "border-green-600 bg-green-700/15 text-green-300" : "border-[#333] text-gray-400"}`}>{day}</button>)}</div>
          </div>
          <div>
            <p className="mb-2 text-xs font-semibold text-gray-400">Apply to games</p>
            <div className="flex flex-wrap gap-2">{[["snooker","Snooker"],["mini_snooker","Mini Snooker"],["pool","Pool"],["ps5","PS5"]].map(([value,label]) => <button key={value} type="button" onClick={() => toggleHappyHourChoice("game_types", value)} className={`rounded-lg border px-3 py-2 text-xs ${happyHourForm.game_types.includes(value) ? "border-green-600 bg-green-700/15 text-green-300" : "border-[#333] text-gray-400"}`}>{label}</button>)}</div>
          </div>
          <button type="button" onClick={saveHappyHourRule} className="h-10 rounded-lg bg-green-700 px-4 text-sm font-semibold text-white hover:bg-green-600">{happyHourForm.id ? "Update schedule" : "Add schedule"}</button>
        </div>}
        {canManageSettings && <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#292929] pt-3">
          <p className="text-xs text-gray-500">{happyHoursChanged ? "Unsaved Happy Hours changes" : "Happy Hours are up to date"}</p>
          <button type="button" onClick={saveHappyHours} disabled={!happyHoursChanged || savingHappyHours} className="h-10 rounded-lg bg-green-700 px-5 text-sm font-semibold text-white hover:bg-green-600 disabled:cursor-not-allowed disabled:opacity-40">{savingHappyHours ? "Saving…" : "Save Happy Hours"}</button>
        </div>}
      </section>


  </div>;
}
