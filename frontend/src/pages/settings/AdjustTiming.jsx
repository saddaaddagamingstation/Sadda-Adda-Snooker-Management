import { useEffect, useState } from "react";
import { Save, Clock3 } from "lucide-react";
import { toast } from "sonner";
import api, { formatApiErrorDetail } from "@/lib/api";
import { useAuth } from "@/lib/auth";

const GAMES = [
  { id: "snooker", label: "Snooker", icon: "🎱" },
  { id: "mini_snooker", label: "Mini Snooker", icon: "🎱" },
  { id: "pool", label: "Pool", icon: "🎱" },
  { id: "ps5", label: "PS5", icon: "🎮" },
];
const EMPTY = { snooker: false, mini_snooker: false, pool: false, ps5: false };
export default function AdjustTiming() {
  const { can } = useAuth();
  const canManage = can("settings_update");
  const [games, setGames] = useState(EMPTY);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    let active = true;
    api.get("/settings/adjust-timing").then(({ data }) => { if (active) setGames({ ...EMPTY, ...(data?.games || {}) }); })
      .catch(e => toast.error(formatApiErrorDetail(e.response?.data?.detail) || "Could not load Adjust Timing settings"))
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);
  const save = async () => {
    setSaving(true);
    try { const { data } = await api.put("/settings/adjust-timing", { games }); setGames({ ...EMPTY, ...(data?.games || {}) }); toast.success("Adjust Timing settings saved"); }
    catch (e) { toast.error(formatApiErrorDetail(e.response?.data?.detail) || "Could not save settings"); }
    finally { setSaving(false); }
  };
  if (loading) return <div className="p-6 text-sm text-gray-400">Loading Adjust Timing settings…</div>;
  return <div className="max-w-3xl space-y-6 pb-24">
    <div><div className="flex items-center gap-3"><Clock3 className="h-6 w-6 text-green-400"/><h1 className="text-2xl font-bold text-white">Adjust Timing</h1></div><p className="mt-2 text-sm text-gray-400">Enable or disable Adjust Timing separately for each game.</p></div>
    <section className="rounded-2xl border border-[#292929] bg-[#141414] p-5 space-y-3"><h2 className="font-semibold text-white">Game-wise control</h2><p className="text-xs text-gray-500">Enabled games will offer 5-minute, 10-minute, 15-minute and custom start-time choices.</p>
      {GAMES.map(game => <div key={game.id} className="flex items-center justify-between gap-4 rounded-xl border border-[#303030] bg-[#0e0e0e] p-4"><div className="flex items-center gap-3"><span className="text-2xl">{game.icon}</span><h3 className="font-semibold text-white">{game.label}</h3></div><button type="button" disabled={!canManage} onClick={() => setGames(old => ({ ...old, [game.id]: !old[game.id] }))} aria-pressed={games[game.id]} className={`min-w-24 rounded-full px-4 py-2 text-sm font-semibold ${games[game.id] ? "bg-green-700 text-white" : "bg-[#292929] text-gray-300"} disabled:opacity-60`}>{games[game.id] ? "Enabled" : "Disabled"}</button></div>)}
    </section>
    {canManage && <div className="flex justify-end"><button type="button" disabled={saving} onClick={save} className="inline-flex h-11 items-center gap-2 rounded-xl bg-green-700 px-6 text-sm font-semibold text-white disabled:opacity-50"><Save className="h-4 w-4"/>{saving ? "Saving…" : "Save Settings"}</button></div>}
  </div>;
}
