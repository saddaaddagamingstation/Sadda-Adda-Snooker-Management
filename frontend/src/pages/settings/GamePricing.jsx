
import { useEffect, useState } from "react";
import api, { formatApiErrorDetail } from "@/lib/api";
import { loadGamePricing, loadHappyHours, invalidateSettings } from "./settingsData";
import { useAuth } from "@/lib/auth";
import {
  Save,
  Settings as SettingsIcon,
  CheckCircle2,
  Info,
  Bell,
  BellRing,
  Volume2,
  Power,
} from "lucide-react";
import { toast } from "sonner";

const DEFAULTS = {
  snooker: {
    players: { "2": 170, "3": 170, "4": 180, "5": 220, "6": 260 },
    extra_minute: 5,
  },
  mini_snooker: {
    players: { "2": 110, "3": 120, "4": 130, "5": 140, "6": 150 },
    extra_minute: 5,
  },
  pool: { package_30: 130, package_60: 250 },
  ps5: {
    package_30: { "1": 65, "2": 100, "3": 150, "4": 185 },
    package_60: { "1": 129, "2": 199, "3": 299, "4": 369 },
  },
  rd_price: 20,
};


const GAME_MATRIX_DEFAULTS = {
  snooker: { enabled_modes: ["time_based", "fixed_duration"], time_based: { players: { "2": { per_minute: 5, per_hour: 300, billing_unit: "hour" }, "3": { per_minute: 5, per_hour: 300, billing_unit: "hour" }, "4": { per_minute: 5, per_hour: 320, billing_unit: "hour" }, "5": { per_minute: 5, per_hour: 360, billing_unit: "hour" }, "6": { per_minute: 5, per_hour: 400, billing_unit: "hour" } } }, fixed_duration: { durations: [30, 60], prices: { "2": { "30": 170, "60": 320 }, "3": { "30": 170, "60": 320 }, "4": { "30": 180, "60": 340 }, "5": { "30": 220, "60": 420 }, "6": { "30": 260, "60": 500 } } } },
  mini_snooker: { enabled_modes: ["time_based", "fixed_duration"], time_based: { players: { "2": { per_minute: 5, per_hour: 200, billing_unit: "hour" }, "3": { per_minute: 5, per_hour: 220, billing_unit: "hour" }, "4": { per_minute: 5, per_hour: 240, billing_unit: "hour" }, "5": { per_minute: 5, per_hour: 260, billing_unit: "hour" }, "6": { per_minute: 5, per_hour: 280, billing_unit: "hour" } } }, fixed_duration: { durations: [30, 60], prices: { "2": { "30": 110, "60": 210 }, "3": { "30": 120, "60": 230 }, "4": { "30": 130, "60": 250 }, "5": { "30": 140, "60": 270 }, "6": { "30": 150, "60": 290 } } } },
  pool: { enabled_modes: ["time_based", "fixed_duration"], time_based: { players: { "1": { per_minute: 4, per_hour: 240, billing_unit: "hour" }, "2": { per_minute: 4, per_hour: 240, billing_unit: "hour" }, "3": { per_minute: 4, per_hour: 240, billing_unit: "hour" }, "4": { per_minute: 4, per_hour: 240, billing_unit: "hour" }, "5": { per_minute: 4, per_hour: 240, billing_unit: "hour" }, "6": { per_minute: 4, per_hour: 240, billing_unit: "hour" } } }, fixed_duration: { durations: [30, 60], prices: { "1": { "30": 130, "60": 250 }, "2": { "30": 130, "60": 250 }, "3": { "30": 130, "60": 250 }, "4": { "30": 130, "60": 250 }, "5": { "30": 130, "60": 250 }, "6": { "30": 130, "60": 250 } } } },
  ps5: { enabled_modes: ["time_based", "fixed_duration"], time_based: { players: { "1": { per_minute: 3, per_hour: 129, billing_unit: "hour" }, "2": { per_minute: 4, per_hour: 199, billing_unit: "hour" }, "3": { per_minute: 5, per_hour: 299, billing_unit: "hour" }, "4": { per_minute: 6, per_hour: 369, billing_unit: "hour" } } }, fixed_duration: { durations: [30, 60, 90, 120, 180, 240, 300, 360], prices: { "1": { "30": 65, "60": 129, "90": 194, "120": 258, "180": 387, "240": 516, "300": 645, "360": 774 }, "2": { "30": 100, "60": 199, "90": 299, "120": 398, "180": 597, "240": 796, "300": 995, "360": 1194 }, "3": { "30": 150, "60": 299, "90": 449, "120": 598, "180": 897, "240": 1196, "300": 1495, "360": 1794 }, "4": { "30": 185, "60": 369, "90": 554, "120": 738, "180": 1107, "240": 1476, "300": 1845, "360": 2214 } } } },
};
const GAME_LABELS = { snooker: "Snooker", mini_snooker: "Mini Snooker", pool: "Pool", ps5: "PS5" };
const clone = (value) => JSON.parse(JSON.stringify(value));

const ALERTS_ENABLED_KEY = "cueops_timer_alerts_enabled";
const ALERT_SOUND_KEY = "cueops_timer_alert_sound";
const ALERT_DESKTOP_KEY = "cueops_timer_alert_desktop";

function readPreference(key, fallback) {
  if (typeof window === "undefined") return fallback;
  const value = window.localStorage.getItem(key);
  return value === null ? fallback : value === "true";
}

function ToggleSwitch({ checked, onChange, label, disabled = false }) {
  return (
    <button
      type="button"
      role="switch"
      aria-label={label}
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative h-7 w-12 shrink-0 rounded-full border transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-500 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0d0d0d] disabled:cursor-not-allowed disabled:opacity-40 ${checked ? "border-green-600 bg-green-600" : "border-gray-600 bg-gray-700"}`}
    >
      <span
        aria-hidden="true"
        className="absolute top-[3px] h-5 w-5 rounded-full bg-white shadow transition-[left] duration-200"
        style={{ left: checked ? "24px" : "3px" }}
      />
    </button>
  );
}

function SettingsSkeleton() {
  return (
    <div className="max-w-5xl mx-auto space-y-6 pb-28 animate-pulse" aria-label="Loading settings">
      <div className="space-y-3">
        <div className="h-8 w-40 rounded-lg bg-[#242424]" />
        <div className="h-4 w-72 max-w-full rounded bg-[#202020]" />
      </div>
      <div className="rounded-2xl border border-[#292929] bg-[#141414] p-5 space-y-4">
        <div className="h-6 w-36 rounded bg-[#242424]" />
        {[1, 2, 3].map((item) => <div key={item} className="h-20 rounded-xl bg-[#0d0d0d]" />)}
      </div>
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {[1, 2, 3, 4, 5].map((item) => (
          <div key={item} className="rounded-2xl border border-[#292929] bg-[#141414] p-5 space-y-4">
            <div className="h-6 w-36 rounded bg-[#242424]" />
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
              {[1, 2, 3, 4, 5, 6].map((field) => <div key={field} className="h-16 rounded-lg bg-[#202020]" />)}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export default function GamePricing() {
  const { can } = useAuth();

  const [pricing, setPricing] = useState({ ...DEFAULTS, game_configs: clone(GAME_MATRIX_DEFAULTS) });
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [saving, setSaving] = useState(false);
  const [savedPricing, setSavedPricing] = useState(null);
  const [happyHours, setHappyHours] = useState([]);
  const [savedHappyHours, setSavedHappyHours] = useState("[]");
  const [savingHappyHours, setSavingHappyHours] = useState(false);
  const [copySource, setCopySource] = useState("snooker");
  const [copyTarget, setCopyTarget] = useState("mini_snooker");
  const [selectedGame, setSelectedGame] = useState(null);
  const [happyHourForm, setHappyHourForm] = useState({
    id: "", name: "Happy Hours", start_time: "14:00", end_time: "17:00",
    days: [0, 1, 2, 3, 4, 5, 6],
    game_types: ["snooker", "mini_snooker", "pool", "ps5"],
    discount_percent: 10, active: true,
  });

  const [notificationPermission, setNotificationPermission] = useState(
    typeof window !== "undefined" && "Notification" in window
      ? Notification.permission
      : "unsupported"
  );

  const [alertsEnabled, setAlertsEnabled] = useState(
    () => readPreference(ALERTS_ENABLED_KEY, true)
  );
  const [soundEnabled, setSoundEnabled] = useState(
    () => readPreference(ALERT_SOUND_KEY, true)
  );
  const [desktopEnabled, setDesktopEnabled] = useState(
    () => readPreference(ALERT_DESKTOP_KEY, false)
  );

  const canManageSettings = can("settings_update");

  useEffect(() => {
    let active = true;

    const loadPricing = async () => {
      setLoading(true);
      setLoadError("");
      try {
        const [data, happyData] = await Promise.all([
          loadGamePricing(),
          loadHappyHours().catch(() => ({ rules: [] })),
        ]);
        if (!active) return;

        const rules = Array.isArray(happyData?.rules) ? happyData.rules : [];
        setHappyHours(rules);
        setSavedHappyHours(JSON.stringify(rules));

        const merged = {
          ...DEFAULTS,
          ...data,
          snooker: {
            ...DEFAULTS.snooker,
            ...data.snooker,
            players: data.snooker?.players && typeof data.snooker.players === "object" ? { ...data.snooker.players } : { ...DEFAULTS.snooker.players },
          },
          mini_snooker: {
            ...DEFAULTS.mini_snooker,
            ...data.mini_snooker,
            players: data.mini_snooker?.players && typeof data.mini_snooker.players === "object" ? { ...data.mini_snooker.players } : { ...DEFAULTS.mini_snooker.players },
          },
          pool: { ...DEFAULTS.pool, ...data.pool },
          ps5: {
            ...DEFAULTS.ps5,
            ...data.ps5,
            package_30: { ...DEFAULTS.ps5.package_30, ...data.ps5?.package_30 },
            package_60: { ...DEFAULTS.ps5.package_60, ...data.ps5?.package_60 },
          },
          game_configs: Object.fromEntries(Object.keys(GAME_MATRIX_DEFAULTS).map((game) => {
            const saved = data.game_configs?.[game] || {};
            const fallback = GAME_MATRIX_DEFAULTS[game];
            return [game, { ...fallback, ...saved,
              enabled_modes: Array.isArray(saved.enabled_modes) ? saved.enabled_modes : fallback.enabled_modes,
              time_based: { ...fallback.time_based, ...saved.time_based, players: saved.time_based?.players && typeof saved.time_based.players === "object" ? { ...saved.time_based.players } : { ...fallback.time_based.players } },
              fixed_duration: { ...fallback.fixed_duration, ...saved.fixed_duration,
                durations: Array.isArray(saved.fixed_duration?.durations) ? saved.fixed_duration.durations : fallback.fixed_duration.durations,
                prices: saved.fixed_duration?.prices && typeof saved.fixed_duration.prices === "object" ? Object.fromEntries(Object.entries(saved.fixed_duration.prices).map(([player, row]) => [player, { ...(row || {}) }])) : clone(fallback.fixed_duration.prices) },
            }];
          })),
        };
        setPricing(merged);
        setSavedPricing(JSON.stringify(merged));
      } catch (e) {
        if (!active) return;
        setLoadError(
          formatApiErrorDetail(e.response?.data?.detail) ||
          e.message ||
          "Unable to load game pricing. Check your connection and try again."
        );
      } finally {
        if (active) setLoading(false);
      }
    };

    loadPricing();
    return () => { active = false; };
  }, [loadAttempt]);

  const toggleAlerts = (enabled) => {
    setAlertsEnabled(enabled);
    localStorage.setItem(ALERTS_ENABLED_KEY, String(enabled));
    toast.success(enabled ? "Timer alerts enabled." : "Timer alerts disabled.");
  };

  const toggleSound = (enabled) => {
    setSoundEnabled(enabled);
    localStorage.setItem(ALERT_SOUND_KEY, String(enabled));
    toast.success(enabled ? "Alert sound enabled." : "Alert sound muted.");
  };

  const toggleDesktop = async (enabled) => {
    if (!enabled) {
      setDesktopEnabled(false);
      localStorage.setItem(ALERT_DESKTOP_KEY, "false");
      toast.success("Desktop notifications disabled in Cue Ops.");
      return;
    }
    if (!("Notification" in window)) {
      toast.error("This browser does not support desktop notifications.");
      return;
    }
    try {
      let permission = Notification.permission;
      if (permission === "default") permission = await Notification.requestPermission();
      setNotificationPermission(permission);
      if (permission !== "granted") {
        setDesktopEnabled(false);
        localStorage.setItem(ALERT_DESKTOP_KEY, "false");
        toast.error(permission === "denied"
          ? "Notifications are blocked. Allow them in your browser site settings."
          : "Browser notification permission was not granted.");
        return;
      }
      setDesktopEnabled(true);
      localStorage.setItem(ALERT_DESKTOP_KEY, "true");
      toast.success("Desktop timer notifications enabled.");
    } catch {
      toast.error("Could not enable desktop notifications.");
    }
  };

  const testSound = async () => {
    if (!alertsEnabled) {
      toast.error("Enable Timer Alerts first.");
      return;
    }
    if (!soundEnabled) {
      toast.error("Enable Alert Sound first.");
      return;
    }
    try {
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      if (!AudioContextClass) {
        toast.error("Audio is not supported by this browser.");
        return;
      }
      // User gesture unlocks the shared audio context used by AppLayout.
      window.dispatchEvent(new Event("cueops-unlock-timer-audio"));
      const audio = new AudioContextClass();
      if (audio.state === "suspended") await audio.resume();
      const oscillator = audio.createOscillator();
      const gain = audio.createGain();
      oscillator.type = "sine";
      oscillator.frequency.setValueAtTime(880, audio.currentTime);
      gain.gain.setValueAtTime(0.18, audio.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + 0.5);
      oscillator.connect(gain);
      gain.connect(audio.destination);
      oscillator.start();
      oscillator.stop(audio.currentTime + 0.5);
      oscillator.onended = () => audio.close();
    } catch {
      toast.error("Could not play the test sound.");
    }
  };

  const setValue = (path, value) =>
    setPricing((old) => {
      const next = structuredClone(old);
      const keys = path.split(".");
      let target = next;

      for (const key of keys.slice(0, -1)) {
        target = target[key];
      }

      target[keys[keys.length - 1]] =
        value === "" ? "" : Number(value);

      return next;
    });

  const updateGameConfig = (game, updater) => setPricing((old) => {
    const next = clone(old);
    next.game_configs = next.game_configs || clone(GAME_MATRIX_DEFAULTS);
    next.game_configs[game] = updater(next.game_configs[game] || clone(GAME_MATRIX_DEFAULTS[game]));
    return next;
  });

  // Clear every configured price while preserving games, player counts, durations and modes.
  const clearAllPrices = () => {
    if (!canManageSettings) return toast.error("You do not have permission to change game pricing.");
    const confirmed = window.confirm(
      "Clear ALL prices for Snooker, Mini Snooker, Pool, PS5 and the R.D. add-on?\n\nThis will set every price to ₹0. The changes will remain unsaved until you click Save Pricing."
    );
    if (!confirmed) return;

    setPricing((old) => {
      const next = clone(old);
      for (const game of ["snooker", "mini_snooker"]) {
        Object.keys(next[game]?.players || {}).forEach((player) => {
          next[game].players[player] = 0;
        });
      }
      if (next.pool) {
        next.pool.package_30 = 0;
        next.pool.package_60 = 0;
      }
      if (next.ps5) {
        for (const duration of ["package_30", "package_60"]) {
          Object.keys(next.ps5[duration] || {}).forEach((player) => {
            next.ps5[duration][player] = 0;
          });
        }
      }
      next.rd_price = 0;

      for (const game of Object.keys(next.game_configs || {})) {
        const config = next.game_configs[game];
        for (const player of Object.keys(config?.time_based?.players || {})) {
          config.time_based.players[player].per_minute = 0;
          config.time_based.players[player].per_hour = 0;
        }
        for (const player of Object.keys(config?.fixed_duration?.prices || {})) {
          for (const duration of Object.keys(config.fixed_duration.prices[player] || {})) {
            config.fixed_duration.prices[player][duration] = 0;
          }
        }
      }
      return next;
    });
    toast.success("All prices cleared. Click Save Pricing to apply the changes.");
  };
  const addMatrixDuration = (game, raw) => {
    const duration = Number(raw);
    if (!Number.isInteger(duration) || duration <= 0 || duration > 1440) return toast.error("Enter a duration between 1 and 1440 minutes.");
    if (game === "ps5" && duration % 30 !== 0) return toast.error("PS5 booking durations must be in 30-minute increments.");
    updateGameConfig(game, (cfg) => {
      if (cfg.fixed_duration.durations.includes(duration)) return cfg;
      const durations = [...cfg.fixed_duration.durations, duration].sort((a,b)=>a-b);
      const prices = { ...cfg.fixed_duration.prices };
      Object.keys(prices).forEach((player) => { prices[player] = { ...prices[player], [String(duration)]: 0 }; });
      return { ...cfg, fixed_duration: { ...cfg.fixed_duration, durations, prices } };
    });
  };
  const removeMatrixDuration = (game, duration) => {
    updateGameConfig(game, (cfg) => {
      if ((cfg.fixed_duration.durations || []).length <= 1) {
        toast.error("At least one fixed duration must remain configured.");
        return cfg;
      }
      const key = String(duration);
      const durations = cfg.fixed_duration.durations.filter((value) => Number(value) !== Number(duration));
      const prices = Object.fromEntries(Object.entries(cfg.fixed_duration.prices || {}).map(([player, row]) => {
        const next = { ...row };
        delete next[key];
        return [player, next];
      }));
      return { ...cfg, fixed_duration: { ...cfg.fixed_duration, durations, prices } };
    });
  };

  const addMatrixPlayer = (game, raw) => {
    const count = Number(raw);
    if (!Number.isInteger(count) || count < 1 || count > 20) return toast.error("Enter a player count between 1 and 20.");
    updateGameConfig(game, (cfg) => {
      const key = String(count);
      if (cfg.time_based.players[key]) return cfg;
      const sourceKey = Object.keys(cfg.time_based.players)[0];
      const source = cfg.time_based.players[sourceKey] || { per_minute: 0, per_hour: 0, billing_unit: "hour" };
      const sourcePrices = cfg.fixed_duration.prices[sourceKey] || {};
      return { ...cfg,
        time_based: { ...cfg.time_based, players: { ...cfg.time_based.players, [key]: { ...source } } },
        fixed_duration: { ...cfg.fixed_duration, prices: { ...cfg.fixed_duration.prices, [key]: Object.fromEntries(cfg.fixed_duration.durations.map((d) => [String(d), Number(sourcePrices[String(d)] || 0)])) } },
      };
    });
  };
  const removeMatrixPlayer = (game, player) => {
    updateGameConfig(game, (cfg) => {
      const remaining = Object.keys(cfg.time_based.players || {}).filter((key) => key !== String(player));
      if (!remaining.length) {
        toast.error("At least one player count must remain configured.");
        return cfg;
      }
      const timePlayers = { ...cfg.time_based.players };
      const fixedPrices = { ...cfg.fixed_duration.prices };
      delete timePlayers[String(player)];
      delete fixedPrices[String(player)];
      return {
        ...cfg,
        time_based: { ...cfg.time_based, players: timePlayers },
        fixed_duration: { ...cfg.fixed_duration, prices: fixedPrices },
      };
    });
  };

  const duplicateMatrixPlayer = (game, source, target) => {
    if (!target || target === source) return toast.error("Choose a different destination player count.");
    updateGameConfig(game, (cfg) => {
      const sourceRate = cfg.time_based.players[String(source)];
      if (!sourceRate) return cfg;
      return { ...cfg,
        time_based: { ...cfg.time_based, players: { ...cfg.time_based.players, [String(target)]: { ...sourceRate } } },
        fixed_duration: { ...cfg.fixed_duration, prices: { ...cfg.fixed_duration.prices, [String(target)]: { ...(cfg.fixed_duration.prices[String(source)] || {}) } } },
      };
    });
    toast.success("Player pricing copied. Save to apply.");
  };
  const copyGameConfiguration = () => {
    if (!copySource || !copyTarget || copySource === copyTarget) return toast.error("Choose two different games.");
    updateGameConfig(copyTarget, () => clone(pricing.game_configs?.[copySource] || GAME_MATRIX_DEFAULTS[copySource]));
    toast.success(`${GAME_LABELS[copySource]} pricing copied to ${GAME_LABELS[copyTarget]}. Save to apply.`);
  };
  const applyFixedBulk = (game, mode, raw) => {
    const amount = Number(raw);
    if (!Number.isFinite(amount) || amount < 0) return toast.error("Enter a valid non-negative amount.");
    updateGameConfig(game, (cfg) => {
      const prices = {};
      Object.entries(cfg.fixed_duration.prices || {}).forEach(([player, row]) => {
        prices[player] = {};
        Object.entries(row || {}).forEach(([duration, value]) => {
          const current = Number(value || 0);
          prices[player][duration] = mode === "set" ? amount
            : mode === "percent" ? Math.round(current * (1 + amount / 100) * 100) / 100
            : Math.round((current + amount) * 100) / 100;
        });
      });
      return { ...cfg, fixed_duration: { ...cfg.fixed_duration, prices } };
    });
  };

  const applyMatrixBulk = (game, field, raw) => {
    const amount = Number(raw);
    if (!Number.isFinite(amount) || amount < 0) return toast.error("Enter a valid non-negative rate.");
    updateGameConfig(game, (cfg) => ({ ...cfg,
      time_based: { ...cfg.time_based, players: Object.fromEntries(Object.entries(cfg.time_based.players).map(([player, row]) => [player, { ...row, [field]: amount }])) },
    }));
  };

  const save = async () => {
    if (!canManageSettings) {
      toast.error("You do not have permission to change game pricing.");
      return;
    }
    setSaving(true);

    try {
      const clean = {
        ...pricing,

        snooker: {
          players: Object.fromEntries(
            [2, 3, 4, 5, 6].map((n) => [
              String(n),
              Number(pricing.snooker.players[n]),
            ])
          ),
          extra_minute: Number(pricing.snooker.extra_minute),
        },

        mini_snooker: {
          players: Object.fromEntries(
            [2, 3, 4, 5, 6].map((n) => [
              String(n),
              Number(pricing.mini_snooker.players[n]),
            ])
          ),
          extra_minute: Number(pricing.mini_snooker.extra_minute),
        },

        pool: {
          package_30: Number(pricing.pool.package_30),
          package_60: Number(pricing.pool.package_60),
        },

        ps5: {
          package_30: Object.fromEntries(
            [1, 2, 3, 4].map((n) => [String(n), Number(pricing.ps5.package_30[n])])
          ),
          package_60: Object.fromEntries(
            [1, 2, 3, 4].map((n) => [String(n), Number(pricing.ps5.package_60[n])])
          ),
        },

        rd_price: Number(pricing.rd_price),
        game_configs: pricing.game_configs || clone(GAME_MATRIX_DEFAULTS),
      };

      await api.put("/settings/game-pricing", {
        pricing: clean,
      });
      invalidateSettings("gamePricing");

      // Confirm persistence from the GET endpoint instead of trusting the PUT response.
      const data = await loadGamePricing(true);
      const merged = {
        ...DEFAULTS,
        ...data,
        snooker: {
          ...DEFAULTS.snooker,
          ...data.snooker,
          players: {
            ...DEFAULTS.snooker.players,
            ...data.snooker?.players,
          },
        },
        mini_snooker: {
          ...DEFAULTS.mini_snooker,
          ...data.mini_snooker,
          players: {
            ...DEFAULTS.mini_snooker.players,
            ...data.mini_snooker?.players,
          },
        },
        pool: { ...DEFAULTS.pool, ...data.pool },
        ps5: {
          ...DEFAULTS.ps5,
          ...data.ps5,
          package_30: { ...DEFAULTS.ps5.package_30, ...data.ps5?.package_30 },
          package_60: { ...DEFAULTS.ps5.package_60, ...data.ps5?.package_60 },
        },
        game_configs: data.game_configs && typeof data.game_configs === "object" ? data.game_configs : pricing.game_configs,
      };

      setPricing(merged);
      setSavedPricing(JSON.stringify(merged));
      toast.success("Game prices saved successfully.");
    } catch (e) {
      toast.error(
        formatApiErrorDetail(e.response?.data?.detail) ||
        e.message ||
        "Could not save game pricing. Please try again."
      );
    } finally {
      setSaving(false);
    }
  };

  const saveHappyHours = async () => {
    if (!canManageSettings) return toast.error("You do not have permission to change Happy Hours.");
    setSavingHappyHours(true);
    try {
      const { data } = await api.put("/settings/happy-hours", { rules: happyHours });
      invalidateSettings("happyHours");
      const rules = Array.isArray(data?.rules) ? data.rules : [];
      setHappyHours(rules);
      setSavedHappyHours(JSON.stringify(rules));
      toast.success("Happy Hours saved successfully.");
    } catch (e) {
      toast.error(formatApiErrorDetail(e.response?.data?.detail) || "Could not save Happy Hours.");
    } finally {
      setSavingHappyHours(false);
    }
  };

  const saveHappyHourRule = () => {
    const rule = { ...happyHourForm, discount_percent: Number(happyHourForm.discount_percent) };
    if (!rule.name.trim() || !rule.days.length || !rule.game_types.length || rule.start_time === rule.end_time) {
      toast.error("Enter a name, valid time range, at least one day and one game.");
      return;
    }
    setHappyHours((old) => rule.id
      ? old.map((item) => item.id === rule.id ? rule : item)
      : [...old, { ...rule, id: crypto.randomUUID() }]);
    setHappyHourForm({
      id: "", name: "Happy Hours", start_time: "14:00", end_time: "17:00",
      days: [0, 1, 2, 3, 4, 5, 6],
      game_types: ["snooker", "mini_snooker", "pool", "ps5"],
      discount_percent: 10, active: true,
    });
  };

  const toggleHappyHourChoice = (field, value) => {
    setHappyHourForm((old) => ({
      ...old,
      [field]: old[field].includes(value)
        ? old[field].filter((item) => item !== value)
        : [...old[field], value],
    }));
  };

  const happyHoursChanged = JSON.stringify(happyHours) !== savedHappyHours;

  const hasChanges =
    savedPricing !== null &&
    JSON.stringify(pricing) !== savedPricing;

  const numberInput = (label, path, value) => (
    <label className="block space-y-1.5" key={path}>
      <span className="text-xs font-semibold text-gray-400">
        {label}
      </span>

      <div className="flex min-w-0 items-center rounded-lg border border-[#303030] bg-[#0d0d0d] px-3 transition-colors focus-within:border-green-600/60 focus-within:ring-2 focus-within:ring-green-600/15">
        <span className="shrink-0 select-none pr-2 text-gray-500">₹</span>
        {canManageSettings ? (
          <input
            type="number"
            min="0"
            step="1"
            value={value ?? ""}
            onChange={(e) => setValue(path, e.target.value)}
            className="!m-0 !h-11 !min-w-0 !w-full !border-0 !bg-transparent !px-1 !py-0 !text-white !shadow-none !outline-none focus:!border-0 focus:!bg-transparent focus:!shadow-none focus:!outline-none focus:!ring-0"
            style={{ appearance: "textfield", WebkitAppearance: "none" }}
          />
        ) : (
          <span className="flex h-11 min-w-0 w-full items-center px-1 text-gray-300">{value ?? "—"}</span>
        )}
      </div>
    </label>
  );

  if (loading) return <SettingsSkeleton />;

  if (loadError) {
    return (
      <div className="mx-auto flex min-h-[55vh] max-w-xl flex-col items-center justify-center px-5 text-center">



        <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl border border-red-500/20 bg-red-500/10">
          <Info className="h-6 w-6 text-red-400" />
        </div>
        <h2 className="text-lg font-semibold text-white">Settings could not be loaded</h2>
        <p className="mt-2 max-w-md text-sm text-gray-400">{loadError}</p>
        <button
          type="button"
          onClick={() => setLoadAttempt((attempt) => attempt + 1)}
          className="mt-5 rounded-lg bg-green-700 px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-green-600"
        >
          Try again
        </button>
      </div>
    );
  }

  return (
    <div className="game-pricing-settings max-w-5xl mx-auto space-y-6 pb-28">
      <style>{`
        .game-pricing-settings input:not([type="checkbox"]):not([type="radio"]),
        .game-pricing-settings select,
        .game-pricing-settings textarea {
          color-scheme: dark !important;
          -webkit-appearance: none !important;
          appearance: none !important;
          background: #0d0d0d !important;
          background-color: #0d0d0d !important;
          color: #f3f4f6 !important;
          -webkit-text-fill-color: #f3f4f6 !important;
          border: 1px solid #303030 !important;
          border-radius: 8px !important;
          /* Keep text/numbers comfortably inset from the field edges. */
          padding: 0.625rem 0.75rem !important;
          text-align: left !important;
          line-height: 1.25rem !important;
          box-sizing: border-box !important;
          box-shadow: none !important;
        }
        .game-pricing-settings input::placeholder,
        .game-pricing-settings textarea::placeholder {
          color: #737373 !important;
          -webkit-text-fill-color: #737373 !important;
          opacity: 1 !important;
        }
        .game-pricing-settings input:focus,
        .game-pricing-settings select:focus,
        .game-pricing-settings textarea:focus {
          border-color: #16a34a !important;
          outline: none !important;
          box-shadow: 0 0 0 2px rgba(34, 197, 94, 0.12) !important;
        }
        .game-pricing-settings input:disabled,
        .game-pricing-settings select:disabled,
        .game-pricing-settings textarea:disabled {
          background: #171717 !important;
          background-color: #171717 !important;
          color: #737373 !important;
          -webkit-text-fill-color: #737373 !important;
          opacity: .7;
        }
        .game-pricing-settings select option {
          background: #171717 !important;
          color: #f3f4f6 !important;
        }
        .game-pricing-settings input:-webkit-autofill,
        .game-pricing-settings input:-webkit-autofill:hover,
        .game-pricing-settings input:-webkit-autofill:focus {
          -webkit-box-shadow: 0 0 0 1000px #0d0d0d inset !important;
          -webkit-text-fill-color: #f3f4f6 !important;
          caret-color: #f3f4f6;
        }
      `}</style>

      {/* PAGE HEADER */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-3">
            <SettingsIcon className="w-6 h-6 text-green-400" />
            <h1 className="text-2xl font-bold text-white">
              Settings
            </h1>
          </div>

          <p className="mt-2 text-sm text-gray-400">
            Configure rates, player limits and durations for Snooker, Mini Snooker, Pool and PS5.
          </p>
        </div>

        <span
          className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-semibold ${
            hasChanges
              ? "border-amber-500/30 bg-amber-500/10 text-amber-300"
              : "border-green-500/25 bg-green-500/10 text-green-300"
          }`}
        >
          {hasChanges ? (
            <Info className="h-3.5 w-3.5" />
          ) : (
            <CheckCircle2 className="h-3.5 w-3.5" />
          )}
          {hasChanges ? "Unsaved changes" : "Prices saved"}
        </span>
      </div>

      {!selectedGame ? (
        <section className="space-y-4">
          <div>
            <h2 className="text-lg font-bold text-white">Choose a game</h2>
            <p className="mt-1 text-sm text-gray-400">Select a game to manage its pricing, durations and player rates.</p>
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {Object.entries(GAME_LABELS).map(([game, title]) => {
              const cfg = pricing.game_configs?.[game] || GAME_MATRIX_DEFAULTS[game];
              const playerCount = Object.keys(cfg?.time_based?.players || {}).length;
              const durationCount = (cfg?.fixed_duration?.durations || []).length;
              return (
                <button
                  key={game}
                  type="button"
                  onClick={() => setSelectedGame(game)}
                  className="group rounded-2xl border border-[#303030] bg-[#141414] p-5 text-left transition hover:border-green-700/70 hover:bg-[#191919] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-500"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-xl border border-green-700/30 bg-green-700/10 text-xl">
                        {game === "ps5" ? "🎮" : game === "pool" ? "🎱" : "🎱"}
                      </div>
                      <h3 className="text-lg font-bold text-white">{title}</h3>
                      <p className="mt-1 text-xs text-gray-500">{playerCount} player configurations · {durationCount} fixed durations</p>
                    </div>
                    <span className="rounded-lg border border-[#383838] px-3 py-2 text-xs font-semibold text-green-300 transition group-hover:border-green-700/60">Edit pricing →</span>
                  </div>
                  <div className="mt-4 flex flex-wrap gap-2">
                    {(cfg?.enabled_modes || []).map((mode) => (
                      <span key={mode} className="rounded-full border border-green-700/25 bg-green-700/10 px-2.5 py-1 text-[11px] text-green-300">
                        {mode === "time_based" ? "Continue normally" : "Fixed duration"}
                      </span>
                    ))}
                  </div>
                </button>
              );
            })}
          </div>
        </section>
      ) : (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <button type="button" onClick={() => setSelectedGame(null)} className="inline-flex h-9 items-center gap-2 rounded-lg border border-[#383838] px-3 text-sm font-semibold text-gray-300 transition hover:border-green-700/60 hover:text-white">← Back to games</button>
            <h2 className="text-xl font-bold text-white">{GAME_LABELS[selectedGame]} pricing</h2>
          </div>
          <div className="flex flex-wrap items-end gap-2 rounded-xl border border-[#303030] bg-[#141414] p-3">
            <div className="mr-auto"><h3 className="text-sm font-semibold text-white">Copy pricing between games</h3><p className="text-xs text-gray-500">Copies both pricing matrices and enabled modes.</p></div>
            <label className="text-[11px] text-gray-500">Copy from<select value={copySource} onChange={(e)=>setCopySource(e.target.value)} className="form-input !mt-1 !h-9 !w-36">{Object.entries(GAME_LABELS).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>
            <label className="text-[11px] text-gray-500">Copy to<select value={copyTarget} onChange={(e)=>setCopyTarget(e.target.value)} className="form-input !mt-1 !h-9 !w-36">{Object.entries(GAME_LABELS).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>
            <button type="button" disabled={!canManageSettings} onClick={copyGameConfiguration} className="h-9 rounded-lg border border-blue-700/50 px-3 text-xs font-semibold text-blue-300">Copy configuration</button>
          </div>
          {/* CONFIGURABLE GAME PRICING MATRIX */}
          <div className="space-y-5">
            {[[selectedGame, GAME_LABELS[selectedGame]]].map(([game, title]) => {
          const cfg = pricing.game_configs?.[game] || GAME_MATRIX_DEFAULTS[game];
          const players = Object.keys(cfg.time_based.players || {}).sort((a,b)=>Number(a)-Number(b));
          return <section key={game} className="rounded-2xl border border-[#292929] bg-[#141414] p-4 sm:p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div><h2 className="text-lg font-bold text-white">{title} pricing</h2><p className="text-xs text-gray-500">Enable either pricing model or both. Each player count has independent rates.</p></div>
              <div className="flex flex-wrap gap-2">
                {[['time_based','Continue normally'],['fixed_duration','Fixed duration']].map(([mode,label]) => <label key={mode} className={`inline-flex items-center gap-2 rounded-lg border px-3 py-2 text-xs font-semibold ${cfg.enabled_modes.includes(mode) ? 'border-green-700/50 bg-green-700/10 text-green-300' : 'border-[#333] text-gray-400'}`}>
                  <input type="checkbox" checked={cfg.enabled_modes.includes(mode)} disabled={!canManageSettings || (cfg.enabled_modes.length === 1 && cfg.enabled_modes.includes(mode))} onChange={(e)=>updateGameConfig(game,(old)=>({...old,enabled_modes:e.target.checked?[...old.enabled_modes,mode]:old.enabled_modes.filter(x=>x!==mode)}))} className="accent-green-500" />{label}
                </label>)}
              </div>
            </div>
            <div className="rounded-xl border border-[#303030] bg-[#0e0e0e] p-3 sm:p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3"><div><h3 className="font-semibold text-white">Continue normally · Time-based rates</h3><p className="text-xs text-gray-500">Configure per-minute and per-hour rates independently for every player count.</p></div>
                <div className="flex flex-wrap gap-2"><input id={`${game}-bulk-minute`} type="number" min="0" step="0.01" placeholder="Bulk per-minute ₹" className="form-input !h-9 !w-36"/><button type="button" disabled={!canManageSettings} onClick={()=>applyMatrixBulk(game,'per_minute',document.getElementById(`${game}-bulk-minute`)?.value)} className="rounded-lg border border-green-700/50 px-3 text-xs font-semibold text-green-300">Apply all</button><input id={`${game}-bulk-hour`} type="number" min="0" step="0.01" placeholder="Bulk hourly ₹" className="form-input !h-9 !w-32"/><button type="button" disabled={!canManageSettings} onClick={()=>applyMatrixBulk(game,'per_hour',document.getElementById(`${game}-bulk-hour`)?.value)} className="rounded-lg border border-green-700/50 px-3 text-xs font-semibold text-green-300">Apply all</button></div>
              </div>
              <div className="overflow-x-auto rounded-xl border border-[#292929]"><table className="w-full min-w-[680px] text-sm"><thead className="bg-[#191919] text-xs text-gray-500"><tr><th className="p-3 text-left">Players</th><th className="p-3 text-left">Per-minute rate (₹)</th><th className="p-3 text-left">Per-hour rate (₹)</th><th className="p-3 text-left">Active billing unit</th></tr></thead><tbody>{players.map((player)=><tr key={player} className="border-t border-[#292929]"><td className="p-2.5 font-semibold text-gray-200"><div className="flex items-center gap-2">{player} {player==='1'?'player':'players'}{canManageSettings && <button type="button" onClick={()=>removeMatrixPlayer(game,player)} disabled={players.length <= 1} className="ml-auto text-xs text-red-400 disabled:opacity-30" aria-label={`Remove ${player} player configuration`}>Remove</button>}</div></td>{['per_minute','per_hour'].map((field)=><td key={field} className="p-2"><input type="number" min="0" step="0.01" disabled={!canManageSettings || !cfg.enabled_modes.includes('time_based')} value={cfg.time_based.players[player]?.[field] ?? 0} onChange={(e)=>updateGameConfig(game,(old)=>({...old,time_based:{...old.time_based,players:{...old.time_based.players,[player]:{...old.time_based.players[player],[field]:e.target.value===''?'':Number(e.target.value)}}}}))} className="form-input !h-10"/></td>)}<td className="p-2"><select disabled={!canManageSettings || !cfg.enabled_modes.includes('time_based')} value={cfg.time_based.players[player]?.billing_unit || 'hour'} onChange={(e)=>updateGameConfig(game,(old)=>({...old,time_based:{...old.time_based,players:{...old.time_based.players,[player]:{...old.time_based.players[player],billing_unit:e.target.value}}}}))} className="form-input !h-10"><option value="minute">Per minute</option><option value="hour">Per hour</option></select></td></tr>)}</tbody></table></div>
            </div>
            <div className="rounded-xl border border-[#303030] bg-[#0e0e0e] p-3 sm:p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3"><div><h3 className="font-semibold text-white">Fixed duration packages</h3><p className="text-xs text-gray-500">Edit all duration prices in one matrix.</p></div><div className="flex items-end gap-2"><label className="text-[11px] text-gray-500">New duration (minutes)<input id={`${game}-new-duration`} type="number" min="1" max="1440" placeholder="e.g. 120" className="form-input !h-9 !w-32"/></label><button type="button" disabled={!canManageSettings} onClick={()=>{const el=document.getElementById(`${game}-new-duration`);addMatrixDuration(game,el?.value);if(el)el.value='';}} className="h-9 rounded-lg border border-green-700/50 px-3 text-xs font-semibold text-green-300">Add duration</button></div></div>
              <div className="flex flex-wrap items-end gap-2 rounded-lg border border-[#292929] p-3"><p className="w-full text-xs text-gray-500">Only the player counts listed in this matrix will be allowed when starting or updating a session.</p><label className="text-[11px] text-gray-500">Add player count<input id={`${game}-new-player`} type="number" min="1" max="20" placeholder="e.g. 4" className="form-input !h-9 !w-28"/></label><button type="button" disabled={!canManageSettings} onClick={()=>{const el=document.getElementById(`${game}-new-player`);addMatrixPlayer(game,el?.value);if(el)el.value='';}} className="h-9 rounded-lg border border-green-700/50 px-3 text-xs font-semibold text-green-300">+ Add</button><label className="text-[11px] text-gray-500">Duplicate rates from<select id={`${game}-duplicate-source`} className="form-input !h-9 !w-32">{players.map((n)=><option key={n} value={n}>{n} player{n==='1'?'':'s'}</option>)}</select></label><label className="text-[11px] text-gray-500">New player count<input id={`${game}-duplicate-target`} type="number" min="1" max="20" placeholder="e.g. 7" className="form-input !h-9 !w-28"/></label><button type="button" disabled={!canManageSettings} onClick={()=>duplicateMatrixPlayer(game,document.getElementById(`${game}-duplicate-source`)?.value,document.getElementById(`${game}-duplicate-target`)?.value)} className="h-9 rounded-lg border border-blue-700/50 px-3 text-xs font-semibold text-blue-300">Duplicate rates</button></div>
              <div className="flex flex-wrap items-end gap-2 rounded-lg border border-[#292929] p-3"><label className="text-[11px] text-gray-500">Bulk adjustment<select id={`${game}-fixed-bulk-mode`} className="form-input !h-9 !w-32"><option value="percent">Increase %</option><option value="amount">Add ₹</option><option value="set">Set price ₹</option></select></label><label className="text-[11px] text-gray-500">Value<input id={`${game}-fixed-bulk-value`} type="number" min="0" step="0.01" placeholder="e.g. 10" className="form-input !h-9 !w-28"/></label><button type="button" disabled={!canManageSettings} onClick={()=>applyFixedBulk(game,document.getElementById(`${game}-fixed-bulk-mode`)?.value,document.getElementById(`${game}-fixed-bulk-value`)?.value)} className="h-9 rounded-lg border border-green-700/50 px-3 text-xs font-semibold text-green-300">Apply to matrix</button></div>
              <div className="overflow-x-auto rounded-xl border border-[#292929]"><table className="w-full min-w-[620px] text-sm"><thead className="bg-[#191919] text-xs text-gray-500"><tr><th className="p-3 text-left">Players</th>{cfg.fixed_duration.durations.map((duration)=><th key={duration} className="p-3 text-left"><div className="flex items-center justify-between gap-2">{duration} min (₹){canManageSettings && <button type="button" onClick={()=>removeMatrixDuration(game,duration)} className="text-gray-500 hover:text-red-400" aria-label={`Remove ${duration} minute duration`}>×</button>}</div></th>)}</tr></thead><tbody>{players.map((player)=><tr key={player} className="border-t border-[#292929]"><td className="p-3 font-semibold text-gray-200">{player} {player==='1'?'player':'players'}</td>{cfg.fixed_duration.durations.map((duration)=><td key={duration} className="p-2"><input type="number" min="0" step="0.01" disabled={!canManageSettings || !cfg.enabled_modes.includes('fixed_duration')} value={cfg.fixed_duration.prices?.[player]?.[String(duration)] ?? 0} onChange={(e)=>updateGameConfig(game,(old)=>({...old,fixed_duration:{...old.fixed_duration,prices:{...old.fixed_duration.prices,[player]:{...(old.fixed_duration.prices[player]||{}),[String(duration)]:e.target.value===''?'':Number(e.target.value)}}}}))} className="form-input !h-10"/></td>)}</tr>)}</tbody></table></div>
            </div>
          </section>;
            })}
            {(selectedGame === "snooker" || selectedGame === "mini_snooker") && (
              <section className="rounded-2xl border border-[#292929] bg-[#141414] p-5">
                <div className="mb-3">
                  <h3 className="font-semibold text-white">R.D. add-on</h3>
                  <p className="mt-1 text-xs text-gray-500">Charged once per session for Snooker and Mini Snooker only.</p>
                </div>
                {numberInput("R.D. add-on (once per session)", "rd_price", pricing.rd_price)}
              </section>
            )}
          </div>
        </div>
      )}

      {/* SAVE PRICING */}
      {canManageSettings && <div className="fixed inset-x-0 bottom-0 z-30 border-t border-[#292929] bg-[#0b0b0b]/95 px-4 py-3 shadow-[0_-12px_35px_rgba(0,0,0,0.45)] backdrop-blur-md lg:left-56 lg:px-8">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-sm font-semibold text-white">
              {hasChanges
                ? "You have unsaved price changes"
                : "Your pricing is up to date"}
            </p>

            <p className="text-xs text-gray-500">
              Save your changes to apply them to new sessions.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={clearAllPrices}
              disabled={saving}
              className="h-11 shrink-0 rounded-xl border border-red-500/40 bg-red-500/10 px-4 text-sm font-semibold text-red-300 transition-colors hover:border-red-400/70 hover:bg-red-500/15 disabled:cursor-not-allowed disabled:opacity-45"
            >
              Clear all prices
            </button>
            <button
              onClick={save}
              disabled={saving || !hasChanges}
              className="h-11 shrink-0 rounded-xl bg-green-700 px-6 text-sm font-semibold text-white transition-colors hover:bg-green-600 disabled:cursor-not-allowed disabled:opacity-45"
            >
              <span className="flex items-center gap-2">
                <Save className="h-4 w-4" />
                {saving ? "Saving…" : "Save Pricing"}
              </span>
            </button>
          </div>
        </div>
      </div>}
    </div>
  );
}
