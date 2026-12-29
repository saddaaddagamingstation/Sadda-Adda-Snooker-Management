import { useEffect, useState } from "react";
import { Check, Timer } from "lucide-react";
import { toast } from "sonner";
import api from "@/lib/api";
import { loadTimerExtension, invalidateSettings } from "./settingsData";

const GAMES = [
  { id: "snooker", label: "Snooker" },
  { id: "mini_snooker", label: "Mini Snooker" },
  { id: "pool", label: "Pool" },
  { id: "ps5", label: "PS5" },
];

export default function TimerExtension() {
  const [selectedGames, setSelectedGames] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState(false);

  useEffect(() => {
    let active = true;
    loadTimerExtension()
      .then((data) => {
        if (!active) return;
        setSelectedGames(Array.isArray(data?.games) ? data.games : GAMES.map((game) => game.id));
        setLoadError(false);
      })
      .catch((error) => {
        if (!active) return;
        setLoadError(true);
        toast.error(error?.response?.data?.detail || "Could not load timer extension settings.");
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  const toggleGame = (gameId) => {
    setSelectedGames((current) => current.includes(gameId)
      ? current.filter((id) => id !== gameId)
      : [...current, gameId]);
  };

  const saveSettings = async () => {
    setSaving(true);
    try {
      const { data } = await api.put("/settings/timer-extension", { games: selectedGames });
      invalidateSettings("timerExtension");
      setSelectedGames(Array.isArray(data?.games) ? data.games : selectedGames);
      toast.success("Timer extension settings saved.");
    } catch (error) {
      toast.error(error?.response?.data?.detail || "Could not save timer extension settings.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <div>
        <h1 className="text-2xl font-bold text-white">Timer Extension</h1>
        <p className="mt-2 text-sm text-gray-400">Choose which games can use timer extensions.</p>
      </div>

      <section className="rounded-2xl border border-[#292929] bg-[#141414] p-5 space-y-4">
        <div className="flex items-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-green-500/10">
            <Timer className="h-5 w-5 text-green-400" />
          </div>
          <div>
            <h2 className="text-lg font-bold text-white">Apply timer extension to</h2>
            <p className="text-xs text-gray-400">Check the games where timer extension should be available.</p>
          </div>
        </div>

        {loading ? (
          <p className="rounded-xl border border-[#303030] bg-[#0d0d0d] p-4 text-sm text-gray-400">Loading settings…</p>
        ) : loadError ? (
          <p className="rounded-xl border border-red-900/40 bg-red-950/20 p-4 text-sm text-red-300">Settings could not be loaded. Refresh the page to try again.</p>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2">
            {GAMES.map((game) => {
              const checked = selectedGames.includes(game.id);
              return (
                <label key={game.id} className={`flex cursor-pointer items-center gap-3 rounded-xl border p-4 transition-colors ${checked ? "border-green-700/50 bg-green-950/20" : "border-[#303030] bg-[#0d0d0d] hover:border-[#484848]"}`}>
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleGame(game.id)}
                    className="h-4 w-4 accent-green-500"
                  />
                  <span className="flex-1 text-sm font-semibold text-white">{game.label}</span>
                  {checked && <Check className="h-4 w-4 text-green-400" aria-hidden="true" />}
                </label>
              );
            })}
          </div>
        )}

        <div className="flex justify-end border-t border-[#292929] pt-4">
          <button
            type="button"
            onClick={saveSettings}
            disabled={loading || loadError || saving}
            className="rounded-lg bg-green-600 px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-green-500 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {saving ? "Saving…" : "Save changes"}
          </button>
        </div>
      </section>
    </div>
  );
}
