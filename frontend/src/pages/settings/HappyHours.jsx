import { useEffect, useMemo, useState } from "react";
import {
  Clock3,
  CalendarDays,
  Gamepad2,
  Percent,
  Plus,
  Pencil,
  Trash2,
  Pause,
  Play,
  Save,
  X,
  Sparkles,
  Check,
  AlertCircle,
  Tag,
  Copy,
} from "lucide-react";
import api, { formatApiErrorDetail } from "@/lib/api";
import { loadHappyHours, loadGamePricing, invalidateSettings } from "./settingsData";
import { useAuth } from "@/lib/auth";
import { toast } from "sonner";

const EMPTY_RULE = {
  id: "",
  name: "Happy Hours",
  start_time: "14:00",
  end_time: "17:00",
  days: [0, 1, 2, 3, 4, 5, 6],
  game_types: ["snooker", "mini_snooker", "pool", "ps5"],
  pricing_mode: "percentage",
  discount_percent: 10,
  discount_amount: 50,
  price_overrides: [],
  billing_modes: ["time_based", "fixed_duration"],
  time_based_overrides: [],
  active: true,
};

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const GAMES = [
  ["snooker", "Snooker"],
  ["mini_snooker", "Mini Snooker"],
  ["pool", "Pool"],
  ["ps5", "PS5"],
];

// Keep these choices aligned with the player limits enforced by session start.
const inputClass =
  "mt-1.5 h-11 w-full rounded-xl border border-[#303030] bg-[#101010] !text-white [color-scheme:dark] px-3 text-sm text-white outline-none transition focus:border-green-600 focus:ring-2 focus:ring-green-600/15";

function StatCard({ icon: Icon, label, value, detail, accent = "green" }) {
  const accentClass =
    accent === "amber"
      ? "bg-amber-500/10 text-amber-300"
      : "bg-green-500/10 text-green-300";

  return (
    <div className="rounded-2xl border border-[#292929] bg-[#141414] p-4">
      <div className="flex items-center justify-between gap-3">
        <span className="text-xs font-medium text-gray-400">{label}</span>
        <span className={`flex h-9 w-9 items-center justify-center rounded-xl ${accentClass}`}>
          <Icon className="h-4 w-4" />
        </span>
      </div>
      <div className="mt-3 text-2xl font-bold tracking-tight text-white">{value}</div>
      <p className="mt-1 text-xs text-gray-500">{detail}</p>
    </div>
  );
}

function ChoiceChip({ selected, children, onClick, disabled }) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      aria-pressed={selected}
      className={`inline-flex min-h-9 items-center justify-center gap-1.5 rounded-lg border px-3 text-xs font-semibold transition ${
        selected
          ? "border-green-600/60 bg-green-600/15 text-green-300"
          : "border-[#333] bg-[#151515] text-gray-400 hover:border-[#555] hover:text-white"
      } disabled:cursor-not-allowed disabled:opacity-60`}
    >
      {selected && <Check className="h-3.5 w-3.5" />}
      {children}
    </button>
  );
}

function formatTime(value) {
  if (!value || !/^\d{2}:\d{2}$/.test(value)) return value || "—";
  const [hours, minutes] = value.split(":").map(Number);
  const date = new Date();
  date.setHours(hours, minutes, 0, 0);
  return date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

export default function HappyHours() {
  const { can } = useAuth();
  const canManageSettings = can("settings_update");

  const [happyHours, setHappyHours] = useState([]);
  const [savedHappyHours, setSavedHappyHours] = useState("[]");
  const [savingHappyHours, setSavingHappyHours] = useState(false);
  const [happyHourForm, setHappyHourForm] = useState(EMPTY_RULE);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [durationOptions, setDurationOptions] = useState({});
  const [playerOptions, setPlayerOptions] = useState({});
  const [bulkPriceMode, setBulkPriceMode] = useState("percent");
  const [bulkPriceValue, setBulkPriceValue] = useState("0");
  const [editorOpen, setEditorOpen] = useState(false);
  const [activeStep, setActiveStep] = useState(0);

  useEffect(() => {
    let active = true;
    Promise.all([
      loadHappyHours(),
      loadGamePricing(),
    ])
      .then(([happyHoursData, pricingData]) => {
        if (!active) return;
        const rules = Array.isArray(happyHoursData?.rules)
          ? happyHoursResponse.data.rules
          : [];
        const options = pricingData?.duration_options || {};
        const configs = pricingData?.game_configs || {};
        setHappyHours(rules);
        setSavedHappyHours(JSON.stringify(rules));
        setDurationOptions(Object.fromEntries(GAMES.map(([game]) => [game, configs[game]?.fixed_duration?.durations || options[game] || []])));
        setPlayerOptions(Object.fromEntries(GAMES.map(([game]) => [game, Object.keys(configs[game]?.time_based?.players || {}).map(Number).sort((a,b)=>a-b)])));
      })
      .catch((error) => {
        if (!active) return;
        setLoadError(true);
        toast.error(
          formatApiErrorDetail(error.response?.data?.detail) ||
            error.message ||
            "Could not load Happy Hours and game duration settings."
        );
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, []);

  const activeCount = useMemo(
    () => happyHours.filter((rule) => rule.active).length,
    [happyHours]
  );
  const pausedCount = happyHours.length - activeCount;
  const happyHoursChanged = JSON.stringify(happyHours) !== savedHappyHours;
  const editing = Boolean(happyHourForm.id);

  const resetForm = () => setHappyHourForm({ ...EMPTY_RULE });

  const saveHappyHours = async () => {
    if (!canManageSettings) {
      toast.error("You do not have permission to change Happy Hours.");
      return;
    }

    setSavingHappyHours(true);
    try {
      const { data } = await api.put("/settings/happy-hours", {
        rules: happyHours,
      });
      invalidateSettings("happyHours");
      const rules = Array.isArray(data?.rules) ? data.rules : [];
      setHappyHours(rules);
      setSavedHappyHours(JSON.stringify(rules));
      toast.success("Happy Hours saved successfully.");
    } catch (error) {
      toast.error(
        formatApiErrorDetail(error.response?.data?.detail) ||
          "Could not save Happy Hours."
      );
    } finally {
      setSavingHappyHours(false);
    }
  };

  const saveHappyHourRule = () => {
    const rule = {
      ...happyHourForm,
      name: happyHourForm.name.trim(),
      pricing_mode: happyHourForm.pricing_mode || "percentage",
      discount_percent: Number(happyHourForm.discount_percent || 0),
      discount_amount: Number(happyHourForm.discount_amount || 0),
      price_overrides: (happyHourForm.price_overrides || []).map((item) => ({
        game_type: item.game_type,
        player_count: Number(item.player_count),
        duration_minutes: Number(item.duration_minutes),
        price: Number(item.price),
      })),
      billing_modes: [...(happyHourForm.billing_modes || [])],
      time_based_overrides: (happyHourForm.time_based_overrides || []).map((item) => ({
        game_type: item.game_type, player_count: Number(item.player_count),
        per_minute: Number(item.per_minute || 0), per_hour: Number(item.per_hour || 0), billing_unit: item.billing_unit || "hour",
      })),
      days: [...(happyHourForm.days || [])].sort((a, b) => a - b),
      game_types: [...(happyHourForm.game_types || [])],
    };

    if (
      !rule.name ||
      !rule.billing_modes.length ||
      !rule.days.length ||
      !rule.game_types.length ||
      !rule.start_time ||
      !rule.end_time ||
      rule.start_time === rule.end_time ||
      (rule.pricing_mode === "percentage" && (!Number.isFinite(rule.discount_percent) || rule.discount_percent <= 0 || rule.discount_percent > 100)) ||
      (rule.pricing_mode === "flat" && (!Number.isFinite(rule.discount_amount) || rule.discount_amount <= 0)) ||
      (rule.pricing_mode === "fixed_price" && rule.billing_modes.includes("fixed_duration") && rule.price_overrides.length === 0) ||
      rule.price_overrides.some((item) =>
        !item.game_type ||
        !rule.game_types.includes(item.game_type) ||
        !Number.isFinite(item.player_count) ||
        !(playerOptions[item.game_type] || []).includes(item.player_count) ||
        !Number.isFinite(item.duration_minutes) ||
        !(durationOptions[item.game_type] || []).includes(item.duration_minutes) ||
        !Number.isFinite(item.price) ||
        item.price < 0
      ) ||
      new Set(rule.price_overrides.map((item) => `${item.game_type}:${item.player_count}:${item.duration_minutes}`)).size !== rule.price_overrides.length
    ) {
      toast.error(rule.pricing_mode === "fixed_price" && !rule.price_overrides.length
        ? "Add at least one game and player-specific promotional price."
        : "Enter valid promotion pricing, time range, at least one day and one game.");
      return false;
    }

    setHappyHours((old) =>
      rule.id
        ? old.map((item) => (item.id === rule.id ? rule : item))
        : [...old, { ...rule, id: crypto.randomUUID() }]
    );
    resetForm();
    toast.success(editing ? "Promotion updated. Save changes to apply." : "Promotion added. Save changes to apply.");
    return true;
  };

  const toggleChoice = (field, value) => {
    setHappyHourForm((old) => {
      const nextValues = old[field].includes(value)
        ? old[field].filter((item) => item !== value)
        : [...old[field], value];
      return {
        ...old,
        [field]: nextValues,
        ...(field === "game_types"
          ? {
              price_overrides: (old.price_overrides || []).filter((row) =>
                nextValues.includes(row.game_type)
              ),
            }
          : {}),
      };
    });
  };

  const editRule = (rule) => {
    setHappyHourForm({
      ...EMPTY_RULE,
      ...rule,
      days: Array.isArray(rule.days) ? [...rule.days] : [],
      game_types: Array.isArray(rule.game_types) ? [...rule.game_types] : [],
      price_overrides: (Array.isArray(rule.price_overrides) ? rule.price_overrides : []).map((item) => ({
        ...item,
        duration_minutes: Number(item.duration_minutes || (durationOptions[item.game_type] || [])[0] || 0),
      })),
      billing_modes: Array.isArray(rule.billing_modes) && rule.billing_modes.length ? [...rule.billing_modes] : ["time_based", "fixed_duration"],
      time_based_overrides: Array.isArray(rule.time_based_overrides) ? rule.time_based_overrides.map((item)=>({...item,player_count:Number(item.player_count)})) : [],
    });
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const deleteRule = (id) => {
    setHappyHours((old) => old.filter((rule) => rule.id !== id));
    if (happyHourForm.id === id) resetForm();
  };

  const copyHappyHourPlayerRates = (game, source, target) => {
    const from = Number(source); const to = Number(target);
    if (!Number.isInteger(from) || !Number.isInteger(to) || from === to) return toast.error("Choose two different player counts.");
    setHappyHourForm((old) => {
      const timeRows = old.time_based_overrides || [];
      const sourceTime = timeRows.find((row) => row.game_type === game && Number(row.player_count) === from);
      const nextTime = sourceTime ? [...timeRows.filter((row) => !(row.game_type === game && Number(row.player_count) === to)), { ...sourceTime, player_count: to }] : timeRows;
      const priceRows = old.price_overrides || [];
      const sourcePrices = priceRows.filter((row) => row.game_type === game && Number(row.player_count) === from);
      const nextPrices = [...priceRows.filter((row) => !(row.game_type === game && Number(row.player_count) === to)), ...sourcePrices.map((row) => ({ ...row, player_count: to }))];
      return { ...old, time_based_overrides: nextTime, price_overrides: nextPrices };
    });
    toast.success("Promotional rates copied. Save the schedule to apply.");
  };

  const duplicateRule = (rule) => {
    const copy = { ...rule, id: crypto.randomUUID(), name: `${rule.name} (Copy)`, active: false,
      days: [...(rule.days || [])], game_types: [...(rule.game_types || [])], billing_modes: [...(rule.billing_modes || ["time_based", "fixed_duration"])],
      price_overrides: (rule.price_overrides || []).map((item) => ({ ...item })),
      time_based_overrides: (rule.time_based_overrides || []).map((item) => ({ ...item })),
    };
    setHappyHours((old) => [...old, copy]);
    toast.success("Schedule duplicated as a paused draft. Save to keep it.");
  };

  const toggleRule = (id) => {
    setHappyHours((old) =>
      old.map((rule) =>
        rule.id === id ? { ...rule, active: !rule.active } : rule
      )
    );
  };

  // Pricing editors are declared before render; these were accidentally omitted
  // from the previous redesign while their JSX references remained in the tree.
  const time_block = (happyHourForm.billing_modes || []).includes("time_based") ? (
    <div className="space-y-4 rounded-2xl border border-[#303030] bg-[#101010] p-4">
      <div>
        <h3 className="text-sm font-semibold text-white">Time-based promotional rates</h3>
        <p className="mt-1 text-xs text-gray-500">Set the promotional rate for each configured player count. Only configured game/player combinations are shown.</p>
      </div>
      {(happyHourForm.game_types || []).map((game) => {
        const counts = playerOptions[game] || [];
        const gameLabel = GAMES.find(([key]) => key === game)?.[1] || game;
        const updateRate = (count, patch) => setHappyHourForm((old) => {
          const rows = [...(old.time_based_overrides || [])];
          const index = rows.findIndex((row) => row.game_type === game && Number(row.player_count) === count);
          const current = { game_type: game, player_count: count, per_minute: 0, per_hour: 0, billing_unit: "hour" };
          if (index >= 0) rows[index] = { ...rows[index], ...patch };
          else rows.push({ ...current, ...patch });
          return { ...old, time_based_overrides: rows };
        });
        return (
          <div key={game} className="space-y-2">
            <h4 className="text-xs font-semibold text-green-300">{gameLabel}</h4>
            {counts.length === 0 ? <p className="rounded-lg border border-amber-800/30 p-3 text-xs text-amber-200">No player pricing is configured for this game. Configure it in Game Pricing first.</p> : (
              <div className="overflow-x-auto rounded-xl border border-[#292929]">
                <table className="w-full min-w-[560px] text-xs">
                  <thead className="bg-[#191919] text-gray-500"><tr><th className="p-3 text-left">Players</th><th className="p-3 text-left">Per minute (₹)</th><th className="p-3 text-left">Per hour (₹)</th><th className="p-3 text-left">Billing unit</th></tr></thead>
                  <tbody>{counts.map((count) => {
                    const row = (happyHourForm.time_based_overrides || []).find((item) => item.game_type === game && Number(item.player_count) === count) || { per_minute: 0, per_hour: 0, billing_unit: "hour" };
                    return <tr key={count} className="border-t border-[#292929]"><td className="p-3 font-semibold text-gray-300">{count} {count === 1 ? "player" : "players"}</td><td className="p-2"><input aria-label={`${gameLabel}, ${count} players, per-minute rate`} type="number" min="0" step="0.01" value={row.per_minute ?? 0} onChange={(event) => updateRate(count, { per_minute: event.target.value })} className={inputClass} /></td><td className="p-2"><input aria-label={`${gameLabel}, ${count} players, per-hour rate`} type="number" min="0" step="0.01" value={row.per_hour ?? 0} onChange={(event) => updateRate(count, { per_hour: event.target.value })} className={inputClass} /></td><td className="p-2"><select aria-label={`${gameLabel}, ${count} players, billing unit`} value={row.billing_unit || "hour"} onChange={(event) => updateRate(count, { billing_unit: event.target.value })} className={inputClass}><option value="minute">Per minute</option><option value="hour">Per hour</option></select></td></tr>;
                  })}</tbody>
                </table>
              </div>
            )}
          </div>
        );
      })}
    </div>
  ) : null;

  const fixed_block = happyHourForm.pricing_mode === "fixed_price" && (happyHourForm.billing_modes || []).includes("fixed_duration") ? (
    <div className="space-y-4 rounded-2xl border border-[#303030] bg-[#101010] p-4">
      <div>
        <h3 className="text-sm font-semibold text-white">Fixed-duration promotional prices</h3>
        <p className="mt-1 text-xs text-gray-500">Enter the promotional price for each configured game, player count and booking duration.</p>
      </div>
      {(happyHourForm.game_types || []).map((game) => {
        const counts = playerOptions[game] || [];
        const durations = durationOptions[game] || [];
        const gameLabel = GAMES.find(([key]) => key === game)?.[1] || game;
        return <div key={game} className="space-y-2"><h4 className="text-xs font-semibold text-green-300">{gameLabel}</h4>
          {counts.length === 0 || durations.length === 0 ? <p className="rounded-lg border border-amber-800/30 p-3 text-xs text-amber-200">Player counts or booking durations are not configured for this game. Configure them in Game Pricing first.</p> : (
            <div className="overflow-x-auto rounded-xl border border-[#292929]"><table className="w-full min-w-[520px] text-xs"><thead className="bg-[#191919] text-gray-500"><tr><th className="p-3 text-left">Players</th>{durations.map((duration) => <th key={duration} className="p-3 text-left">{duration} min (₹)</th>)}</tr></thead><tbody>{counts.map((count) => <tr key={count} className="border-t border-[#292929]"><td className="p-3 font-semibold text-gray-300">{count} {count === 1 ? "player" : "players"}</td>{durations.map((duration) => {
              const row = (happyHourForm.price_overrides || []).find((item) => item.game_type === game && Number(item.player_count) === count && Number(item.duration_minutes) === Number(duration));
              return <td key={duration} className="p-2"><input aria-label={`${gameLabel}, ${count} players, ${duration} minutes promotional price`} type="number" min="0" step="0.01" value={row?.price ?? ""} placeholder="Price" onChange={(event) => setHappyHourForm((old) => { const rows = [...(old.price_overrides || [])]; const index = rows.findIndex((item) => item.game_type === game && Number(item.player_count) === count && Number(item.duration_minutes) === Number(duration)); const next = { game_type: game, player_count: count, duration_minutes: Number(duration), price: event.target.value }; if (index >= 0) rows[index] = { ...rows[index], ...next }; else rows.push(next); return { ...old, price_overrides: rows }; })} className={inputClass} /></td>;
            })}</tr>)}</tbody></table></div>
          )}
        </div>;
      })}
    </div>
  ) : null;


  if (loading) {
    return (
      <div className="mx-auto max-w-6xl animate-pulse space-y-5">
        <div className="h-36 rounded-3xl bg-[#151515]" />
        <div className="grid gap-3 sm:grid-cols-3">{[1,2,3].map((n)=><div key={n} className="h-24 rounded-2xl bg-[#151515]"/>)}</div>
        <div className="h-64 rounded-3xl bg-[#151515]"/>
      </div>
    );
  }

  if (loadError) {
    return <div className="mx-auto flex min-h-[45vh] max-w-xl flex-col items-center justify-center rounded-3xl border border-[#292929] bg-[#141414] p-8 text-center"><AlertCircle className="h-9 w-9 text-red-400"/><h2 className="mt-3 text-lg font-semibold text-white">Happy Hours couldn't load</h2><p className="mt-2 text-sm text-gray-400">Check your connection and try again.</p></div>;
  }

  const stepTitles = ["Promotion", "Games & pricing", "Review"];
  const selectedGameNames = (happyHourForm.game_types || []).map((game)=>GAMES.find(([key])=>key===game)?.[1] || game);
  const closeEditor = () => { resetForm(); setEditorOpen(false); setActiveStep(0); };
  const beginCreate = () => { resetForm(); setActiveStep(0); setEditorOpen(true); };
  const finishRule = () => { if (saveHappyHourRule()) { setEditorOpen(false); setActiveStep(0); } };

  return (
    <div className="happy-hours-page mx-auto max-w-6xl space-y-6 pb-28">
      <style>{`
        .happy-hours-page input:not([type=checkbox]),.happy-hours-page select { color-scheme:dark;background:#101010;color:#f3f4f6;border-color:#343434; }
        .happy-hours-page input::placeholder { color:#737373; }
        .happy-hours-page select option { background:#171717;color:#f3f4f6; }
      `}</style>

      <header className="relative overflow-hidden rounded-3xl border border-[#2c3b30] bg-gradient-to-br from-[#17251b] via-[#121a15] to-[#121212] p-6 sm:p-8">
        <div className="pointer-events-none absolute -right-16 -top-20 h-64 w-64 rounded-full bg-green-500/10 blur-3xl"/>
        <div className="relative flex flex-col gap-5 sm:flex-row sm:items-end sm:justify-between">
          <div className="max-w-2xl">
            <div className="mb-3 inline-flex items-center gap-2 rounded-full border border-green-700/30 bg-green-500/10 px-3 py-1.5 text-[11px] font-bold uppercase tracking-wider text-green-300"><Sparkles className="h-3.5 w-3.5"/> Promotions</div>
            <h1 className="text-3xl font-bold tracking-tight text-white sm:text-4xl">Happy Hours</h1>
            <p className="mt-2 max-w-xl text-sm leading-6 text-gray-400">Create scheduled offers for selected games. A promotion is locked to an eligible session when it starts; snacks and add-ons remain excluded.</p>
          </div>
          {canManageSettings && <button type="button" onClick={beginCreate} className="inline-flex h-11 shrink-0 items-center justify-center gap-2 rounded-xl bg-green-600 px-5 text-sm font-bold text-white shadow-lg shadow-green-950/30 transition hover:bg-green-500"><Plus className="h-4 w-4"/>Create promotion</button>}
        </div>
      </header>

      <section className="grid gap-3 sm:grid-cols-3">
        <StatCard icon={Tag} label="Promotions" value={happyHours.length} detail="Total configured offers"/>
        <StatCard icon={Play} label="Enabled" value={activeCount} detail="Can apply inside their schedule"/>
        <StatCard icon={Pause} label="Paused" value={pausedCount} detail="Saved but switched off" accent="amber"/>
      </section>

      {editorOpen && canManageSettings && (
        <section className="overflow-hidden rounded-3xl border border-green-800/40 bg-[#141714] shadow-xl shadow-black/20">
          <div className="border-b border-[#2c382e] p-5 sm:p-6">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div><p className="text-xs font-bold uppercase tracking-widest text-green-400">{editing ? "Edit promotion" : "New promotion"}</p><h2 className="mt-1 text-xl font-bold text-white">{editing ? "Update your offer" : "Build a promotion"}</h2><p className="mt-1 text-sm text-gray-400">Complete these three steps. You can review the rules before adding them.</p></div>
              <button type="button" onClick={closeEditor} className="rounded-lg border border-[#3a3a3a] p-2 text-gray-400 hover:bg-[#222] hover:text-white" aria-label="Close editor"><X className="h-4 w-4"/></button>
            </div>
            <div className="mt-6 grid grid-cols-3 gap-2">
              {stepTitles.map((title,index)=><button key={title} type="button" onClick={()=>setActiveStep(index)} className={`rounded-xl border p-3 text-left transition ${activeStep===index?"border-green-500/60 bg-green-500/10":"border-[#303630] bg-[#101310] hover:border-[#536356]"}`}><span className={`text-[10px] font-bold uppercase tracking-wider ${activeStep===index?"text-green-300":"text-gray-500"}`}>Step 0{index+1}</span><span className={`mt-1 block text-xs font-semibold sm:text-sm ${activeStep===index?"text-white":"text-gray-400"}`}>{title}</span></button>)}
            </div>
          </div>

          <div className="space-y-6 p-5 sm:p-6">
            {activeStep===0 && <>
              <div><h3 className="text-base font-semibold text-white">When should this promotion run?</h3><p className="mt-1 text-sm text-gray-400">Set a clear name and recurring time window.</p></div>
              <div className="grid gap-4 sm:grid-cols-2">
                <label className="text-xs font-semibold text-gray-400">Promotion name<input value={happyHourForm.name} onChange={e=>setHappyHourForm(old=>({...old,name:e.target.value}))} maxLength={60} placeholder="e.g. Weekday afternoon offer" className={inputClass}/></label>
                <div className="grid grid-cols-2 gap-3">
                  <label className="text-xs font-semibold text-gray-400">Starts<input type="time" value={happyHourForm.start_time} onChange={e=>setHappyHourForm(old=>({...old,start_time:e.target.value}))} className={inputClass}/></label>
                  <label className="text-xs font-semibold text-gray-400">Ends<input type="time" value={happyHourForm.end_time} onChange={e=>setHappyHourForm(old=>({...old,end_time:e.target.value}))} className={inputClass}/></label>
                </div>
              </div>
              <div className="rounded-2xl border border-[#303630] bg-[#101310] p-4"><div className="flex items-center gap-2 text-sm font-semibold text-white"><CalendarDays className="h-4 w-4 text-green-400"/>Repeat on</div><div className="mt-3 flex flex-wrap gap-2">{DAYS.map((day,index)=><ChoiceChip key={day} selected={(happyHourForm.days||[]).includes(index)} onClick={()=>toggleChoice("days",index)}>{day}</ChoiceChip>)}</div><p className="mt-3 text-xs text-gray-500">{happyHourForm.days?.length===7?"Repeats every day":`${happyHourForm.days?.length||0} days selected`}</p></div>
              <div className="rounded-xl border border-blue-900/40 bg-blue-500/5 p-3 text-xs leading-5 text-blue-200">The session must start inside this time window. Once accepted, the promotion applies to the eligible session even if play continues after the window ends.</div>
            </>}

            {activeStep===1 && <>
              <div><h3 className="text-base font-semibold text-white">Choose eligible games and pricing</h3><p className="mt-1 text-sm text-gray-400">Only selected games and billing types will receive this offer.</p></div>
              <div className="rounded-2xl border border-[#303630] bg-[#101310] p-4"><p className="text-xs font-semibold text-gray-400">ELIGIBLE GAMES</p><div className="mt-3 flex flex-wrap gap-2">{GAMES.map(([value,label])=><ChoiceChip key={value} selected={(happyHourForm.game_types||[]).includes(value)} onClick={()=>toggleChoice("game_types",value)}>{label}</ChoiceChip>)}</div></div>
              <div className="grid gap-4 sm:grid-cols-2">
                <label className="text-xs font-semibold text-gray-400">Discount method<select value={happyHourForm.pricing_mode||"percentage"} onChange={e=>setHappyHourForm(old=>({...old,pricing_mode:e.target.value}))} className={inputClass}><option value="percentage">Percentage off</option><option value="flat">Fixed amount off (₹)</option><option value="fixed_price">Set promotional session prices</option></select></label>
                {happyHourForm.pricing_mode==="percentage" && <label className="text-xs font-semibold text-gray-400">Discount percentage<input type="number" min="1" max="100" value={happyHourForm.discount_percent} onChange={e=>setHappyHourForm(old=>({...old,discount_percent:e.target.value}))} className={inputClass}/></label>}
                {happyHourForm.pricing_mode==="flat" && <label className="text-xs font-semibold text-gray-400">Discount amount (₹)<input type="number" min="1" step="0.01" value={happyHourForm.discount_amount} onChange={e=>setHappyHourForm(old=>({...old,discount_amount:e.target.value}))} className={inputClass}/></label>}
              </div>
              <div className="rounded-2xl border border-[#303630] bg-[#101310] p-4"><p className="text-xs font-semibold text-gray-400">APPLIES TO BILLING TYPE</p><div className="mt-3 flex flex-wrap gap-2">{[["time_based","Time-based sessions"],["fixed_duration","Fixed-duration bookings"]].map(([mode,label])=><ChoiceChip key={mode} selected={(happyHourForm.billing_modes||[]).includes(mode)} onClick={()=>setHappyHourForm(old=>{const current=old.billing_modes||[];const next=current.includes(mode)?current.filter(x=>x!==mode):[...current,mode];return {...old,billing_modes:next.length?next:current};})}>{label}</ChoiceChip>)}</div></div>
              {time_block}
              {fixed_block}
              {happyHourForm.pricing_mode==="fixed_price" && (happyHourForm.billing_modes||[]).includes("fixed_duration") && (happyHourForm.game_types||[]).some(game=>(durationOptions[game]||[]).length===0) && <p className="rounded-xl border border-amber-800/40 bg-amber-500/5 p-3 text-xs text-amber-200">Some selected games have no fixed-duration options configured in Game Pricing. Configure those durations there first.</p>}
            </>}

            {activeStep===2 && <>
              <div><h3 className="text-base font-semibold text-white">Review promotion</h3><p className="mt-1 text-sm text-gray-400">Check the schedule and pricing rules before adding it.</p></div>
              <div className="rounded-2xl border border-[#303630] bg-[#101310] p-4 sm:p-5">
                <div className="flex flex-wrap items-start justify-between gap-3"><div><p className="text-xs font-bold uppercase tracking-wider text-green-400">Promotion preview</p><h4 className="mt-1 text-xl font-bold text-white">{happyHourForm.name||"Untitled promotion"}</h4></div><span className="rounded-full bg-green-500/10 px-3 py-1 text-xs font-semibold text-green-300">{happyHourForm.pricing_mode==="percentage"?`${happyHourForm.discount_percent}% off`:happyHourForm.pricing_mode==="flat"?`₹${happyHourForm.discount_amount} off`:"Custom session prices"}</span></div>
                <div className="mt-5 grid gap-3 sm:grid-cols-2"><div className="rounded-xl bg-[#191d19] p-3"><p className="text-[10px] font-bold uppercase tracking-wider text-gray-500">Schedule</p><p className="mt-1 text-sm font-semibold text-white">{formatTime(happyHourForm.start_time)} – {formatTime(happyHourForm.end_time)}</p><p className="mt-1 text-xs text-gray-400">{(happyHourForm.days||[]).length===7?"Every day":(happyHourForm.days||[]).map(d=>DAYS[d]).join(", ")||"No days selected"}</p></div><div className="rounded-xl bg-[#191d19] p-3"><p className="text-[10px] font-bold uppercase tracking-wider text-gray-500">Games</p><p className="mt-1 text-sm font-semibold text-white">{selectedGameNames.join(", ")||"No games selected"}</p><p className="mt-1 text-xs text-gray-400">{(happyHourForm.billing_modes||[]).map(x=>x==="time_based"?"Time-based":"Fixed duration").join(" · ")||"No billing type selected"}</p></div></div>
                <div className="mt-4 rounded-xl border border-[#303630] p-3"><p className="text-xs font-semibold text-gray-300">Pricing setup</p><p className="mt-1 text-xs leading-5 text-gray-400">{happyHourForm.pricing_mode==="percentage"?`A ${happyHourForm.discount_percent}% discount is applied to eligible table charges.`:happyHourForm.pricing_mode==="flat"?`₹${happyHourForm.discount_amount} is deducted from eligible table charges.`:`Promotional prices are configured by game, player count and duration/rate.`} Snacks and add-ons are not discounted.</p></div>
              </div>
            </>}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#2c382e] bg-[#101310] px-5 py-4 sm:px-6">
            <button type="button" onClick={()=>activeStep===0?closeEditor():setActiveStep(s=>s-1)} className="h-10 rounded-xl border border-[#3a443b] px-4 text-sm font-semibold text-gray-300 hover:bg-[#1c241e]">{activeStep===0?"Cancel":"Back"}</button>
            {activeStep<2 ? <button type="button" onClick={()=>setActiveStep(s=>s+1)} className="h-10 rounded-xl bg-green-600 px-5 text-sm font-bold text-white hover:bg-green-500">Continue</button> : <button type="button" onClick={finishRule} className="inline-flex h-10 items-center gap-2 rounded-xl bg-green-600 px-5 text-sm font-bold text-white hover:bg-green-500"><Check className="h-4 w-4"/>{editing?"Update promotion":"Add promotion"}</button>}
          </div>
        </section>
      )}

      <section className="overflow-hidden rounded-3xl border border-[#292929] bg-[#141414]">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#292929] p-5"><div><h2 className="text-lg font-bold text-white">Your promotions</h2><p className="mt-1 text-xs text-gray-500">Manage the offers configured for your club.</p></div><span className="rounded-full border border-[#343434] bg-[#101010] px-3 py-1.5 text-xs text-gray-400">{happyHours.length} total</span></div>
        {happyHours.length===0 ? <div className="flex flex-col items-center px-5 py-12 text-center"><div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-green-500/10 text-green-300"><Sparkles className="h-6 w-6"/></div><h3 className="mt-4 font-semibold text-white">No promotions yet</h3><p className="mt-1 max-w-sm text-sm text-gray-500">Create your first offer and choose when it runs, which games qualify, and how pricing changes.</p>{canManageSettings&&<button type="button" onClick={beginCreate} className="mt-5 inline-flex h-10 items-center gap-2 rounded-xl bg-green-600 px-4 text-sm font-semibold text-white"><Plus className="h-4 w-4"/>Create promotion</button>}</div> :
          <div className="divide-y divide-[#292929]">{happyHours.map(rule=>{const games=(rule.game_types||[]).map(g=>GAMES.find(([k])=>k===g)?.[1]||g);const days=(rule.days||[]).map(d=>DAYS[d]).filter(Boolean);return <article key={rule.id} className="p-5 transition hover:bg-white/[0.015]"><div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between"><div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><h3 className="text-base font-bold text-white">{rule.name}</h3><span className={`rounded-full px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider ${rule.active?"bg-green-500/10 text-green-300":"bg-gray-500/10 text-gray-400"}`}>{rule.active?"Enabled":"Paused"}</span></div><p className="mt-2 text-sm text-gray-400">{formatTime(rule.start_time)} – {formatTime(rule.end_time)} <span className="px-1 text-gray-600">·</span> {days.length===7?"Every day":days.join(", ")||"No days"} </p><p className="mt-1 text-xs text-gray-500">{games.join(" · ")||"No games selected"}</p></div><div className="flex flex-wrap items-center gap-2"><div className="mr-2 min-w-24 text-left sm:text-right"><p className="text-lg font-bold text-green-300">{rule.pricing_mode==="percentage"?`${Number(rule.discount_percent)||0}%`:rule.pricing_mode==="flat"?`₹${Number(rule.discount_amount)||0}`:"Custom prices"}</p><p className="text-[10px] uppercase tracking-wider text-gray-500">{rule.pricing_mode==="percentage"?"Discount":rule.pricing_mode==="flat"?"Flat off":"Fixed price"}</p></div>{canManageSettings&&<><button type="button" onClick={()=>toggleRule(rule.id)} className="h-9 rounded-lg border border-[#393939] px-3 text-xs font-semibold text-gray-300 hover:bg-[#222]">{rule.active?"Pause":"Enable"}</button><button type="button" onClick={()=>duplicateRule(rule)} className="h-9 rounded-lg border border-[#393939] px-3 text-xs font-semibold text-gray-300 hover:bg-[#222]">Duplicate</button><button type="button" onClick={()=>{editRule(rule);setEditorOpen(true);setActiveStep(0);}} className="h-9 rounded-lg border border-green-800/40 px-3 text-xs font-semibold text-green-300 hover:bg-green-500/10">Edit</button><button type="button" onClick={()=>deleteRule(rule.id)} aria-label={`Delete ${rule.name}`} className="h-9 rounded-lg border border-red-900/40 px-3 text-xs font-semibold text-red-300 hover:bg-red-500/10"><Trash2 className="h-3.5 w-3.5"/></button></>}</div></div></article>})}</div>}
      </section>

      {canManageSettings&&<div className="sticky bottom-3 z-20 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#343434] bg-[#111]/95 p-3 shadow-2xl backdrop-blur-xl sm:px-4"><div className="flex items-center gap-2"><span className={`h-2 w-2 rounded-full ${happyHoursChanged?"bg-amber-400":"bg-green-400"}`}/><div><p className="text-xs font-semibold text-white">{happyHoursChanged?"Unsaved changes":"All changes saved"}</p><p className="text-[11px] text-gray-500">{happyHoursChanged?"Save to apply your promotion changes.":"Settings are up to date."}</p></div></div><button type="button" onClick={saveHappyHours} disabled={!happyHoursChanged||savingHappyHours} className="inline-flex h-10 items-center gap-2 rounded-xl bg-green-600 px-5 text-sm font-bold text-white hover:bg-green-500 disabled:opacity-40"><Save className="h-4 w-4"/>{savingHappyHours?"Saving…":"Save changes"}</button></div>}
    </div>
  );
}
