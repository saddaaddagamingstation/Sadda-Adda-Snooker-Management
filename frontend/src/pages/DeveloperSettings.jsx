import { useSyncExternalStore } from "react";
import { Gauge, RotateCcw } from "lucide-react";
import { getDeveloperTimerSpeed, setDeveloperTimerSpeed, subscribeDeveloperTimerSpeed } from "@/lib/developerTimerSpeed";

export default function DeveloperSettings() {
  const speed = useSyncExternalStore(subscribeDeveloperTimerSpeed, getDeveloperTimerSpeed, getDeveloperTimerSpeed);
  const options = [{ value: 30, label: "30× speed", detail: "Thirty simulated seconds pass for every real second." }, { value: 100, label: "100× speed", detail: "One hundred simulated seconds pass for every real second." }];
  return (
    <div className="max-w-3xl space-y-6" data-testid="developer-settings-page">
      <div><div className="text-xs uppercase tracking-[0.25em] text-amber-400 font-bold mb-2">Internal tools</div><h1 className="text-3xl sm:text-4xl font-bold">Developer Settings</h1><p className="text-gray-400 mt-2 text-sm">Controls live timer display speed for testing. These controls do not change server-side billing or session expiry.</p></div>
      <section className="rounded-2xl border border-[#262626] bg-[#141414] p-5 sm:p-6 space-y-4">
        <div className="flex items-center gap-3"><Gauge className="w-5 h-5 text-amber-400"/><div><h2 className="font-semibold">Live timer speed</h2><p className="text-xs text-gray-500">Only one speed can be active at a time.</p></div></div>
        <div className="grid sm:grid-cols-2 gap-3">
          {options.map((option) => <button key={option.value} type="button" data-testid={`timer-speed-${option.value}`} aria-pressed={speed === option.value} onClick={() => setDeveloperTimerSpeed(speed === option.value ? 1 : option.value)} className={`rounded-xl border p-4 text-left transition-colors ${speed === option.value ? "border-amber-500 bg-amber-500/10" : "border-[#303030] bg-[#0f0f0f] hover:border-amber-500/40"}`}><div className={`font-bold ${speed === option.value ? "text-amber-300" : "text-white"}`}>{option.label}</div><p className="text-xs text-gray-400 mt-1">{option.detail}</p><div className="text-xs mt-3 font-semibold">{speed === option.value ? "Active · click to return to normal" : "Click to activate"}</div></button>)}
        </div>
        <div className="flex items-center justify-between gap-3 rounded-xl bg-[#0d0d0d] border border-[#262626] p-3"><div><div className="text-xs text-gray-500 uppercase tracking-wider">Current speed</div><div className="text-lg font-bold text-white">{speed}× {speed === 1 ? "(Normal)" : "(Testing)"}</div></div><button type="button" onClick={() => setDeveloperTimerSpeed(1)} disabled={speed === 1} className="h-10 px-3 rounded-lg border border-[#383838] text-sm font-semibold text-gray-200 disabled:opacity-40 flex items-center gap-2"><RotateCcw className="w-4 h-4"/> Reset</button></div>
      </section>
    </div>
  );
}
