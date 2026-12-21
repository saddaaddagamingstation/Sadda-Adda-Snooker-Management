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
} from "lucide-react";
import api, { formatApiErrorDetail } from "@/lib/api";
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
const PLAYER_COUNTS = {
  snooker: [2, 3, 4, 5, 6],
  mini_snooker: [2, 3, 4, 5, 6],
  // Pool sessions also carry a player count in session records; allow the same
  // supported 2–6 player range for promotional overrides.
  pool: [2, 3, 4, 5, 6],
  ps5: [1, 2, 3, 4],
};

const inputClass =
  "mt-1.5 h-11 w-full rounded-xl border border-[#303030] bg-[#101010] px-3 text-sm text-white outline-none transition focus:border-green-600 focus:ring-2 focus:ring-green-600/15";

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

  useEffect(() => {
    let active = true;
    Promise.all([
      api.get("/settings/happy-hours"),
      api.get("/settings/game-pricing"),
    ])
      .then(([happyHoursResponse, pricingResponse]) => {
        if (!active) return;
        const rules = Array.isArray(happyHoursResponse.data?.rules)
          ? happyHoursResponse.data.rules
          : [];
        const options = pricingResponse.data?.duration_options;
        if (!options || typeof options !== "object") {
          throw new Error("Game duration settings were not returned by the backend.");
        }
        setHappyHours(rules);
        setSavedHappyHours(JSON.stringify(rules));
        setDurationOptions(options);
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
      days: [...(happyHourForm.days || [])].sort((a, b) => a - b),
      game_types: [...(happyHourForm.game_types || [])],
    };

    if (
      !rule.name ||
      !rule.days.length ||
      !rule.game_types.length ||
      !rule.start_time ||
      !rule.end_time ||
      rule.start_time === rule.end_time ||
      (rule.pricing_mode === "percentage" && (!Number.isFinite(rule.discount_percent) || rule.discount_percent <= 0 || rule.discount_percent > 100)) ||
      (rule.pricing_mode === "flat" && (!Number.isFinite(rule.discount_amount) || rule.discount_amount <= 0)) ||
      (rule.pricing_mode === "fixed_price" && rule.price_overrides.length === 0) ||
      rule.price_overrides.some((item) =>
        !item.game_type ||
        !rule.game_types.includes(item.game_type) ||
        !Number.isFinite(item.player_count) ||
        !(PLAYER_COUNTS[item.game_type] || []).includes(item.player_count) ||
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
      return;
    }

    setHappyHours((old) =>
      rule.id
        ? old.map((item) => (item.id === rule.id ? rule : item))
        : [...old, { ...rule, id: crypto.randomUUID() }]
    );
    resetForm();
    toast.success(editing ? "Schedule updated. Save to apply changes." : "Schedule added. Save to apply changes.");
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
    });
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const deleteRule = (id) => {
    setHappyHours((old) => old.filter((rule) => rule.id !== id));
    if (happyHourForm.id === id) resetForm();
  };

  const toggleRule = (id) => {
    setHappyHours((old) =>
      old.map((rule) =>
        rule.id === id ? { ...rule, active: !rule.active } : rule
      )
    );
  };

  if (loading) {
    return (
      <div className="mx-auto max-w-6xl animate-pulse space-y-5">
        <div className="h-28 rounded-2xl border border-[#292929] bg-[#141414]" />
        <div className="grid gap-3 sm:grid-cols-3">
          {[1, 2, 3].map((item) => (
            <div key={item} className="h-28 rounded-2xl bg-[#141414]" />
          ))}
        </div>
        <div className="h-72 rounded-2xl bg-[#141414]" />
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="mx-auto flex min-h-[45vh] max-w-xl flex-col items-center justify-center rounded-2xl border border-[#292929] bg-[#141414] p-6 text-center">
        <AlertCircle className="h-9 w-9 text-red-400" />
        <h2 className="mt-3 text-lg font-semibold text-white">
          Happy Hours could not be loaded
        </h2>
        <p className="mt-1 text-sm text-gray-400">
          Check your connection and reopen this page to try again.
        </p>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-6xl space-y-4 pb-24">
      <section className="relative overflow-hidden rounded-2xl border border-green-900/40 bg-gradient-to-br from-[#142019] via-[#111713] to-[#121212] p-5 sm:p-7">
        <div className="pointer-events-none absolute -right-10 -top-12 h-44 w-44 rounded-full bg-green-500/10 blur-3xl" />
        <div className="relative flex flex-wrap items-start justify-between gap-4">
          <div className="max-w-2xl">
            <div className="mb-3 inline-flex items-center gap-2 rounded-full border border-green-700/30 bg-green-500/10 px-3 py-1.5 text-[11px] font-semibold uppercase tracking-[0.14em] text-green-300">
              <Sparkles className="h-3.5 w-3.5" />
              Promotions & schedules
            </div>
            <h1 className="text-2xl font-bold tracking-tight text-white sm:text-3xl">
              Happy Hours
            </h1>
            <p className="mt-2 max-w-xl text-sm leading-6 text-gray-400">
              Create time-based promotions for selected games and days. If a session starts during an active schedule, its promotion applies to the complete session. Snacks and add-ons are excluded.
            </p>
          </div>
          {canManageSettings && (
            <button
              type="button"
              onClick={() => {
                resetForm();
                window.scrollTo({ top: 0, behavior: "smooth" });
              }}
              className="inline-flex h-10 items-center gap-2 rounded-xl bg-green-700 px-4 text-sm font-semibold text-white transition hover:bg-green-600"
            >
              <Plus className="h-4 w-4" />
              New schedule
            </button>
          )}
        </div>
      </section>

      <section className="grid gap-3 sm:grid-cols-3">
        <StatCard
          icon={CalendarDays}
          label="Total schedules"
          value={happyHours.length}
          detail="All saved promotion rules"
        />
        <StatCard
          icon={Play}
          label="Active schedules"
          value={activeCount}
          detail="Eligible to apply when in time window"
        />
        <StatCard
          icon={Pause}
          label="Paused schedules"
          value={pausedCount}
          detail="Saved but currently switched off"
          accent="amber"
        />
      </section>

      <section className="rounded-2xl border border-[#292929] bg-[#141414]">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#292929] px-5 py-4">
          <div>
            <h2 className="font-semibold text-white">Your schedules</h2>
            <p className="mt-1 text-xs text-gray-500">
              Review and manage the discounts configured for your club.
            </p>
          </div>
          <span className="rounded-full border border-[#343434] bg-[#101010] px-3 py-1 text-xs text-gray-400">
            {happyHours.length} {happyHours.length === 1 ? "rule" : "rules"}
          </span>
        </div>

        {happyHours.length === 0 ? (
          <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-5">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-green-500/10 text-green-300">
                <Tag className="h-5 w-5" />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-white">No schedules created</h3>
                <p className="mt-0.5 text-xs text-gray-500">Create a promotion to get started.</p>
              </div>
            </div>
            {canManageSettings && (
              <button type="button" onClick={resetForm}
                className="inline-flex h-9 items-center gap-2 rounded-lg border border-green-700/40 px-3 text-xs font-semibold text-green-300 hover:bg-green-700/10">
                <Plus className="h-4 w-4" /> Create schedule
              </button>
            )}
          </div>
        ) : (
          <div className="grid gap-3 p-4 sm:p-5 lg:grid-cols-2">
            {happyHours.map((rule) => {
              const selectedDays = (rule.days || []).map((day) => DAYS[day]).filter(Boolean);
              const selectedGames = (rule.game_types || [])
                .map((game) => GAMES.find(([value]) => value === game)?.[1] || game)
                .join(" · ");

              return (
                <article
                  key={rule.id}
                  className={`rounded-2xl border bg-[#101010] p-4 transition ${
                    rule.active
                      ? "border-[#303b32] hover:border-green-800/70"
                      : "border-[#303030] opacity-75"
                  }`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="truncate font-semibold text-white">
                          {rule.name}
                        </h3>
                        <span
                          className={`rounded-full px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide ${
                            rule.active
                              ? "bg-green-500/10 text-green-300"
                              : "bg-gray-700/40 text-gray-400"
                          }`}
                        >
                          {rule.active ? "Active" : "Paused"}
                        </span>
                      </div>
                      <p className="mt-1 text-xs text-gray-500">
                        {selectedDays.length === 7
                          ? "Every day"
                          : selectedDays.length
                            ? selectedDays.join(", ")
                            : "No days selected"}
                      </p>
                    </div>
                    <div className="shrink-0 rounded-xl border border-green-700/25 bg-green-500/10 px-3 py-2 text-right">
                      <div className="text-xl font-bold leading-none text-green-300">
                        {rule.pricing_mode === "flat" ? `₹${Number(rule.discount_amount || 0)}` : rule.pricing_mode === "fixed_price" ? "Fixed price" : `${Number(rule.discount_percent) || 0}%`}
                      </div>
                      <div className="mt-1 text-[9px] font-bold uppercase tracking-wider text-green-400/70">
                        {rule.pricing_mode === "flat" ? "Flat off" : rule.pricing_mode === "fixed_price" ? "Per session" : "Off"}
                      </div>
                    </div>
                  </div>

                  <div className="mt-3 grid grid-cols-2 gap-2">
                    <div className="rounded-xl border border-[#292929] bg-[#151515] p-3">
                      <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wide text-gray-500">
                        <Clock3 className="h-3.5 w-3.5" />
                        Time window
                      </div>
                      <div className="mt-1.5 text-sm font-semibold text-gray-200">
                        {formatTime(rule.start_time)} – {formatTime(rule.end_time)}
                      </div>
                    </div>
                    <div className="rounded-xl border border-[#292929] bg-[#151515] p-3">
                      <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wide text-gray-500">
                        <Gamepad2 className="h-3.5 w-3.5" />
                        Applies to
                      </div>
                      <div className="mt-1.5 line-clamp-2 text-xs font-medium text-gray-200">
                        {selectedGames || "No games selected"}
                      </div>
                    </div>
                  </div>

                  {canManageSettings && (
                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[#292929] pt-3">
                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={() => toggleRule(rule.id)}
                          className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#363636] px-3 text-xs font-semibold text-gray-300 hover:bg-[#1d1d1d]"
                        >
                          {rule.active ? (
                            <Pause className="h-3.5 w-3.5" />
                          ) : (
                            <Play className="h-3.5 w-3.5" />
                          )}
                          {rule.active ? "Pause" : "Enable"}
                        </button>
                        <button
                          type="button"
                          onClick={() => editRule(rule)}
                          className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#363636] px-3 text-xs font-semibold text-gray-300 hover:bg-[#1d1d1d]"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                          Edit
                        </button>
                      </div>
                      <button
                        type="button"
                        onClick={() => deleteRule(rule.id)}
                        aria-label={`Delete ${rule.name}`}
                        className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-red-900/40 px-3 text-xs font-semibold text-red-300 hover:bg-red-500/10"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        Delete
                      </button>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </section>

      {canManageSettings && (
        <section className="overflow-hidden rounded-2xl border border-[#303030] bg-[#141414]">
          <div className="flex items-center justify-between gap-3 border-b border-[#292929] px-5 py-4">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-green-500/10 text-green-300">
                {editing ? <Pencil className="h-5 w-5" /> : <Plus className="h-5 w-5" />}
              </div>
              <div>
                <h2 className="font-semibold text-white">
                  {editing ? "Edit schedule" : "Create a schedule"}
                </h2>
                <p className="mt-0.5 text-xs text-gray-500">
                  Configure the discount, timing and eligible games.
                </p>
              </div>
            </div>
            {editing && (
              <button
                type="button"
                onClick={resetForm}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#383838] px-3 text-xs font-semibold text-gray-300 hover:bg-[#202020]"
              >
                <X className="h-3.5 w-3.5" />
                Cancel
              </button>
            )}
          </div>

          <div className="space-y-4 p-4 sm:p-5">
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="block text-xs font-semibold text-gray-400">
                Schedule name
                <input
                  value={happyHourForm.name}
                  onChange={(event) =>
                    setHappyHourForm((old) => ({ ...old, name: event.target.value }))
                  }
                  placeholder="e.g. Weekday afternoon offer"
                  className={inputClass}
                  disabled={!canManageSettings}
                  maxLength={60}
                />
              </label>
              <label className="block text-xs font-semibold text-gray-400">
                Promotion pricing type
                <select
                  value={happyHourForm.pricing_mode || "percentage"}
                  onChange={(event) => setHappyHourForm((old) => ({ ...old, pricing_mode: event.target.value }))}
                  className={inputClass}
                >
                  <option value="percentage">Percentage discount</option>
                  <option value="flat">Flat amount discount (₹)</option>
                  <option value="fixed_price">Fixed promotional session price (₹)</option>
                </select>
              </label>
              {happyHourForm.pricing_mode === "percentage" && (
                <label className="block text-xs font-semibold text-gray-400">
                  Discount percentage
                  <div className="relative">
                    <input type="number" min="1" max="100" value={happyHourForm.discount_percent}
                      onChange={(event) => setHappyHourForm((old) => ({ ...old, discount_percent: event.target.value }))}
                      className={`${inputClass} pr-9`} />
                    <Percent className="absolute right-3 top-4 h-4 w-4 text-gray-500" />
                  </div>
                </label>
              )}
              {happyHourForm.pricing_mode === "flat" && (
                <label className="block text-xs font-semibold text-gray-400">
                  Flat discount amount (₹)
                  <input type="number" min="1" step="0.01" value={happyHourForm.discount_amount}
                    onChange={(event) => setHappyHourForm((old) => ({ ...old, discount_amount: event.target.value }))} className={inputClass} />
                </label>
              )}
            </div>

            <div>
              <div className="mb-2 flex items-center gap-2 text-xs font-semibold text-gray-300">
                <Clock3 className="h-4 w-4 text-green-400" />
                Discount time window
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block text-xs text-gray-500">
                  Starts at
                  <input
                    type="time"
                    value={happyHourForm.start_time}
                    onChange={(event) =>
                      setHappyHourForm((old) => ({
                        ...old,
                        start_time: event.target.value,
                      }))
                    }
                    className={inputClass}
                  />
                </label>
                <label className="block text-xs text-gray-500">
                  Ends at
                  <input
                    type="time"
                    value={happyHourForm.end_time}
                    onChange={(event) =>
                      setHappyHourForm((old) => ({
                        ...old,
                        end_time: event.target.value,
                      }))
                    }
                    className={inputClass}
                  />
                </label>
              </div>
              <p className="mt-2 text-[11px] text-gray-500">
                The session must start inside this time window. Once eligible, the promotion applies to the complete session even if play continues after the window ends.
              </p>
            </div>

            <div>
              <div className="mb-2 flex items-center gap-2 text-xs font-semibold text-gray-300">
                <CalendarDays className="h-4 w-4 text-green-400" />
                Applicable days
              </div>
              <div className="flex flex-wrap gap-2">
                {DAYS.map((day, index) => (
                  <ChoiceChip
                    key={day}
                    selected={happyHourForm.days.includes(index)}
                    onClick={() => toggleChoice("days", index)}
                  >
                    {day}
                  </ChoiceChip>
                ))}
              </div>
              <p className="mt-2 text-[11px] text-gray-500">
                {happyHourForm.days.length === 7
                  ? "This schedule repeats every day."
                  : `${happyHourForm.days.length} of 7 days selected.`}
              </p>
            </div>

            <div>
              <div className="mb-2 flex items-center gap-2 text-xs font-semibold text-gray-300">
                <Gamepad2 className="h-4 w-4 text-green-400" />
                Eligible games
              </div>
              <div className="flex flex-wrap gap-2">
                {GAMES.map(([value, label]) => (
                  <ChoiceChip
                    key={value}
                    selected={happyHourForm.game_types.includes(value)}
                    onClick={() => toggleChoice("game_types", value)}
                  >
                    {label}
                  </ChoiceChip>
                ))}
              </div>
            </div>

            {happyHourForm.pricing_mode === "fixed_price" && (
              <div className="rounded-xl border border-[#303030] bg-[#101010] p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold text-white">Game and player-specific prices</h3>
                    <p className="mt-1 text-xs text-gray-500">Set the complete-session price for each selected game and player count.</p>
                  </div>
                  <button type="button" onClick={() => {
                      const existing = happyHourForm.price_overrides || [];
                      let next = null;
                      for (const game of happyHourForm.game_types || []) {
                        for (const playerCount of PLAYER_COUNTS[game] || []) {
                          for (const duration of durationOptions[game] || []) {
                            const alreadyAdded = existing.some((row) =>
                              row.game_type === game &&
                              Number(row.player_count) === playerCount &&
                              Number(row.duration_minutes) === Number(duration)
                            );
                            if (!alreadyAdded) {
                              next = { game_type: game, player_count: playerCount, duration_minutes: Number(duration), price: 100 };
                              break;
                            }
                          }
                          if (next) break;
                        }
                        if (next) break;
                      }
                      if (!next) {
                        toast.error("All available game, player and duration combinations have been added.");
                        return;
                      }
                      setHappyHourForm((old) => ({
                        ...old,
                        price_overrides: [...(old.price_overrides || []), next],
                      }));
                    }}
                    className="rounded-lg border border-green-700/40 px-3 py-2 text-xs font-semibold text-green-300 hover:bg-green-700/10">+ Add price</button>
                </div>
                {(happyHourForm.price_overrides || []).length === 0 ? <p className="mt-3 text-xs text-gray-500">Add at least one game and player price to use fixed promotional pricing.</p> : (
                  <div className="mt-4 space-y-3">
                    {(happyHourForm.price_overrides || []).map((item, index) => (
                      <div key={`${index}-${item.game_type}`} className="grid grid-cols-1 items-end gap-3 rounded-xl border border-[#292929] bg-[#0c0c0c] p-3 sm:grid-cols-2 xl:grid-cols-[minmax(0,1.1fr)_minmax(120px,0.75fr)_minmax(120px,0.75fr)_minmax(130px,0.8fr)_44px]">
                        <label className="block min-w-0 text-[11px] font-semibold text-gray-500">
                          Game
                          <select value={item.game_type} onChange={(event) => setHappyHourForm((old) => ({ ...old, price_overrides: old.price_overrides.map((row, i) => i === index ? { ...row, game_type: event.target.value, player_count: PLAYER_COUNTS[event.target.value]?.[0] ?? 2, duration_minutes: (durationOptions[event.target.value] || [])[0] ?? 0 } : row) }))} className={inputClass}>
                            {GAMES.filter(([game]) => happyHourForm.game_types.includes(game) && (PLAYER_COUNTS[game] || []).length > 0).map(([game, label]) => <option key={game} value={game}>{label}</option>)}
                          </select>
                        </label>
                        <label className="block min-w-0 text-[11px] font-semibold text-gray-500">
                          Players
                          <select value={item.player_count} onChange={(event) => setHappyHourForm((old) => ({ ...old, price_overrides: old.price_overrides.map((row, i) => i === index ? { ...row, player_count: Number(event.target.value) } : row) }))} className={inputClass}>
                            {(PLAYER_COUNTS[item.game_type] || []).map((n) => <option key={n} value={n}>{n} {n === 1 ? "player" : "players"}</option>)}
                          </select>
                        </label>
                        <label className="block min-w-0 text-[11px] font-semibold text-gray-500">
                          Duration
                          <select
                            value={item.duration_minutes ?? ""}
                            onChange={(event) => setHappyHourForm((old) => ({
                              ...old,
                              price_overrides: old.price_overrides.map((row, i) =>
                                i === index ? { ...row, duration_minutes: Number(event.target.value) } : row
                              ),
                            }))}
                            className={inputClass}
                          >
                            {(durationOptions[item.game_type] || []).map((minutes) => (
                              <option key={minutes} value={minutes}>{minutes} minutes</option>
                            ))}
                          </select>
                        </label>
                        <label className="block min-w-0 text-[11px] font-semibold text-gray-500">
                          Promotional price (₹)
                          <input type="number" min="0" step="0.01" value={item.price} onChange={(event) => setHappyHourForm((old) => ({ ...old, price_overrides: old.price_overrides.map((row, i) => i === index ? { ...row, price: event.target.value } : row) }))} className={inputClass} aria-label="Promotional price" />
                        </label>
                        <button type="button" onClick={() => setHappyHourForm((old) => ({ ...old, price_overrides: old.price_overrides.filter((_, i) => i !== index) }))} className="inline-flex h-11 w-full items-center justify-center rounded-lg border border-red-900/30 px-2 text-xs font-semibold text-red-300 transition hover:bg-red-500/10 xl:w-11" aria-label="Remove price override">Remove</button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#292929] pt-4">
              <p className="text-xs text-gray-500">
                {editing
                  ? "Your edits are staged until you save all changes."
                  : "Add this schedule, then save to apply it."}
              </p>
              <button
                type="button"
                onClick={saveHappyHourRule}
                className="inline-flex h-10 items-center gap-2 rounded-xl bg-green-700 px-4 text-sm font-semibold text-white transition hover:bg-green-600"
              >
                {editing ? <Check className="h-4 w-4" /> : <Plus className="h-4 w-4" />}
                {editing ? "Update schedule" : "Add schedule"}
              </button>
            </div>
          </div>
        </section>
      )}

      {canManageSettings && (
        <div className="sticky bottom-3 z-20 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#343434] bg-[#111]/95 p-3 shadow-2xl backdrop-blur-xl sm:px-4">
          <div className="flex min-w-0 items-center gap-2">
            <span
              className={`h-2 w-2 shrink-0 rounded-full ${
                happyHoursChanged ? "bg-amber-400" : "bg-green-400"
              }`}
            />
            <div className="min-w-0">
              <p className="text-xs font-semibold text-white">
                {happyHoursChanged ? "Unsaved changes" : "All changes saved"}
              </p>
              <p className="text-[11px] text-gray-500">
                {happyHoursChanged
                  ? "Save to apply your updated schedules."
                  : "Your Happy Hours settings are up to date."}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={saveHappyHours}
            disabled={!happyHoursChanged || savingHappyHours}
            className="inline-flex h-10 items-center gap-2 rounded-xl bg-green-700 px-5 text-sm font-semibold text-white transition hover:bg-green-600 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Save className="h-4 w-4" />
            {savingHappyHours ? "Saving…" : "Save changes"}
          </button>
        </div>
      )}
    </div>
  );
}
