import { useEffect, useState } from "react";
import { Bell, BellRing, Volume2, Power } from "lucide-react";
import { toast } from "sonner";
import api from "@/lib/api";

const ALERTS_ENABLED_KEY = "cueops_timer_alerts_enabled";
const ALERT_SOUND_KEY = "cueops_timer_alert_sound";
const ALERT_DESKTOP_KEY = "cueops_timer_alert_desktop";

function decodeVapidKey(value) {
  const padding = "=".repeat((4 - value.length % 4) % 4);
  const base64 = (value + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = window.atob(base64);
  return Uint8Array.from([...raw].map((char) => char.charCodeAt(0)));
}

function readPreference(key, fallback) {
  if (typeof window === "undefined") return fallback;
  const value = window.localStorage.getItem(key);
  return value === null ? fallback : value === "true";
}

function ToggleSwitch({ checked, onChange, label, disabled = false }) {
  return <button type="button" role="switch" aria-label={label} aria-checked={checked} disabled={disabled}
    onClick={() => onChange(!checked)}
    className={`relative h-7 w-12 shrink-0 rounded-full border transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-500 disabled:cursor-not-allowed disabled:opacity-40 ${checked ? "border-green-600 bg-green-600" : "border-gray-600 bg-gray-700"}`}>
    <span aria-hidden="true" className="absolute top-[3px] h-5 w-5 rounded-full bg-white shadow transition-[left] duration-200" style={{ left: checked ? "24px" : "3px" }} />
  </button>;
}

export default function TimerAlerts() {
  const [notificationPermission, setNotificationPermission] = useState(typeof window !== "undefined" && "Notification" in window ? Notification.permission : "unsupported");
  const [alertsEnabled, setAlertsEnabled] = useState(() => readPreference(ALERTS_ENABLED_KEY, true));
  const [soundEnabled, setSoundEnabled] = useState(() => readPreference(ALERT_SOUND_KEY, true));
  const [desktopEnabled, setDesktopEnabled] = useState(() => readPreference(ALERT_DESKTOP_KEY, false));
  const [pushStatus, setPushStatus] = useState("checking");
  const [pushBusy, setPushBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        if (!("serviceWorker" in navigator) || !("PushManager" in window)) {
          if (!cancelled) setPushStatus("unsupported");
          return;
        }
        const registration = await navigator.serviceWorker.ready;
        const subscription = await registration.pushManager.getSubscription();
        if (!cancelled) setPushStatus(subscription ? "enabled" : "disabled");
      } catch {
        if (!cancelled) setPushStatus("unavailable");
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const enablePush = async () => {
    if (!alertsEnabled) return toast.error("Enable Timer Alerts first.");
    if (!("serviceWorker" in navigator) || !("PushManager" in window)) return toast.error("Background push notifications are not supported by this browser.");
    setPushBusy(true);
    try {
      if (!("Notification" in window)) throw new Error("This browser does not support notifications.");
      let permission = Notification.permission;
      if (permission === "default") permission = await Notification.requestPermission();
      setNotificationPermission(permission);
      if (permission !== "granted") throw new Error("Allow notifications in your browser settings to enable background alerts.");
      const registration = await navigator.serviceWorker.register("/service-worker.js");
      await navigator.serviceWorker.ready;
      const { data } = await api.get("/push/vapid-public-key");
      if (!data?.public_key) throw new Error("Push notifications are not configured on the server yet.");
      let subscription = await registration.pushManager.getSubscription();
      if (!subscription) {
        subscription = await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: decodeVapidKey(data.public_key),
        });
      }
      await api.post("/push/subscribe", subscription.toJSON());
      setPushStatus("enabled");
      toast.success("Background notifications enabled on this device.");
    } catch (error) {
      setPushStatus("unavailable");
      toast.error(error?.response?.data?.detail || error.message || "Could not enable background notifications.");
    } finally { setPushBusy(false); }
  };

  const disablePush = async () => {
    setPushBusy(true);
    try {
      const registration = await navigator.serviceWorker.ready;
      const subscription = await registration.pushManager.getSubscription();
      if (subscription) {
        await api.post("/push/unsubscribe", { endpoint: subscription.endpoint });
        await subscription.unsubscribe();
      }
      setPushStatus("disabled");
      toast.success("Background notifications disabled on this device.");
    } catch (error) {
      toast.error(error?.response?.data?.detail || "Could not disable background notifications.");
    } finally { setPushBusy(false); }
  };

  const testPush = async () => {
    try {
      await api.post("/push/test");
      toast.success("Test push sent. It may appear after you switch away from Cue Ops.");
    } catch (error) {
      toast.error(error?.response?.data?.detail || "Could not send test push.");
    }
  };
  const toggleAlerts = (enabled) => { setAlertsEnabled(enabled); localStorage.setItem(ALERTS_ENABLED_KEY, String(enabled)); toast.success(enabled ? "Timer alerts enabled." : "Timer alerts disabled."); };
  const toggleSound = (enabled) => { setSoundEnabled(enabled); localStorage.setItem(ALERT_SOUND_KEY, String(enabled)); toast.success(enabled ? "Alert sound enabled." : "Alert sound muted."); };
  const toggleDesktop = async (enabled) => {
    if (!enabled) { setDesktopEnabled(false); localStorage.setItem(ALERT_DESKTOP_KEY, "false"); toast.success("Desktop notifications disabled in Cue Ops."); return; }
    if (!("Notification" in window)) { toast.error("This browser does not support desktop notifications."); return; }
    try {
      let permission = Notification.permission;
      if (permission === "default") permission = await Notification.requestPermission();
      setNotificationPermission(permission);
      if (permission !== "granted") { setDesktopEnabled(false); localStorage.setItem(ALERT_DESKTOP_KEY, "false"); toast.error(permission === "denied" ? "Notifications are blocked. Allow them in your browser site settings." : "Browser notification permission was not granted."); return; }
      setDesktopEnabled(true); localStorage.setItem(ALERT_DESKTOP_KEY, "true"); toast.success("Desktop timer notifications enabled.");
    } catch { toast.error("Could not enable desktop notifications."); }
  };
  const testSound = async () => {
    if (!alertsEnabled) return toast.error("Enable Timer Alerts first.");
    if (!soundEnabled) return toast.error("Enable Alert Sound first.");
    try {
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      if (!AudioContextClass) return toast.error("Audio is not supported by this browser.");
      window.dispatchEvent(new Event("cueops-unlock-timer-audio"));
      const audio = new AudioContextClass();
      if (audio.state === "suspended") await audio.resume();
      const oscillator = audio.createOscillator(); const gain = audio.createGain();
      oscillator.type = "sine"; oscillator.frequency.setValueAtTime(880, audio.currentTime);
      gain.gain.setValueAtTime(0.18, audio.currentTime); gain.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + 0.5);
      oscillator.connect(gain); gain.connect(audio.destination); oscillator.start(); oscillator.stop(audio.currentTime + 0.5);
      oscillator.onended = () => audio.close();
    } catch { toast.error("Could not play the test sound."); }
  };
  return <div className="max-w-5xl mx-auto space-y-5">
    <div><h1 className="text-2xl font-bold text-white">Timer Alerts</h1><p className="mt-2 text-sm text-gray-400">Manage timer alerts, sound and desktop notifications.</p></div>

      <section className="rounded-2xl border border-[#292929] bg-[#141414] p-5 space-y-4">
        <div className="flex items-center gap-3">
          <div className="h-11 w-11 rounded-xl bg-green-500/10 flex items-center justify-center">
            <Bell className="h-5 w-5 text-green-400" />
          </div>
          <div>
            <h2 className="text-lg font-bold text-white">Timer Alerts</h2>
            <p className="text-xs text-gray-400">Manage timer alerts, sound and desktop notifications from here.</p>
          </div>
        </div>

        <div className="flex items-center justify-between gap-4 rounded-xl border border-[#303030] bg-[#0d0d0d] p-4">
          <div className="flex items-start gap-3 min-w-0">
            <Power className="h-5 w-5 mt-0.5 text-gray-400 shrink-0" />
            <div>
              <p className="text-sm font-semibold text-white">Timer Alerts</p>
              <p className="mt-1 text-xs text-gray-400">Master switch. When off, Cue Ops will not fetch or deliver timer alerts.</p>
              <p className={`mt-2 text-xs font-medium ${alertsEnabled ? "text-green-400" : "text-gray-500"}`}>
                {alertsEnabled ? "Timer alerts are active" : "Timer alerts are turned off"}
              </p>
            </div>
          </div>
          <ToggleSwitch checked={alertsEnabled} onChange={toggleAlerts} label="Enable timer alerts" />
        </div>

        <div className={`flex flex-wrap items-center justify-between gap-4 rounded-xl border border-[#303030] bg-[#0d0d0d] p-4 ${!alertsEnabled ? "opacity-60" : ""}`}>
          <div className="flex items-start gap-3">
            <Volume2 className="h-5 w-5 mt-0.5 text-gray-400 shrink-0" />
            <div>
              <p className="text-sm font-semibold text-white">Alert Sound</p>
              <p className="mt-1 text-xs text-gray-400">Play a sound when a timer alert is delivered.</p>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <button type="button" onClick={testSound} disabled={!alertsEnabled || !soundEnabled}
              className="h-9 rounded-lg border border-[#383838] px-3 text-xs font-semibold text-gray-300 hover:bg-[#202020] disabled:cursor-not-allowed disabled:opacity-40">
              Test sound
            </button>
            <ToggleSwitch checked={soundEnabled} onChange={toggleSound} label="Enable alert sound" disabled={!alertsEnabled} />
          </div>
        </div>

        <div className={`flex flex-wrap items-center justify-between gap-4 rounded-xl border border-[#303030] bg-[#0d0d0d] p-4 ${!alertsEnabled ? "opacity-60" : ""}`}>
          <div className="flex items-start gap-3 min-w-0">
            <BellRing className="h-5 w-5 mt-0.5 text-gray-400 shrink-0" />
            <div>
              <p className="text-sm font-semibold text-white">Desktop Notifications</p>
              <p className="mt-1 text-xs text-gray-400">Show operating-system notifications when Cue Ops is open.</p>
              <p className="mt-2 text-xs">
                {notificationPermission === "granted" ? <span className="text-green-400">Browser permission allowed</span>
                  : notificationPermission === "denied" ? <span className="text-red-400">Blocked in browser settings</span>
                  : notificationPermission === "unsupported" ? <span className="text-gray-500">Not supported by this browser</span>
                  : <span className="text-amber-400">Browser permission not requested</span>}
              </p>
            </div>
          </div>
          <ToggleSwitch checked={desktopEnabled} onChange={toggleDesktop} label="Enable desktop notifications"
            disabled={!alertsEnabled || notificationPermission === "unsupported"} />
        </div>

        <div className={`flex flex-wrap items-center justify-between gap-4 rounded-xl border border-[#303030] bg-[#0d0d0d] p-4 ${!alertsEnabled ? "opacity-60" : ""}`}>
          <div className="min-w-0">
            <p className="text-sm font-semibold text-white">Background / Mobile Push Notifications</p>
            <p className="mt-1 text-xs text-gray-400">Receive session and timer alerts when Cue Ops is in the background or the installed app is not open.</p>
            <p className="mt-2 text-xs text-gray-400">Status: {pushStatus === "enabled" ? "Enabled on this device" : pushStatus === "disabled" ? "Not enabled" : pushStatus === "unsupported" ? "Not supported by this browser" : pushStatus === "checking" ? "Checking device…" : "Unavailable / needs setup"}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            {pushStatus === "enabled" ? <>
              <button type="button" onClick={testPush} disabled={pushBusy || !alertsEnabled} className="h-9 rounded-lg border border-[#383838] px-3 text-xs font-semibold text-gray-300 disabled:opacity-40">Test push</button>
              <button type="button" onClick={disablePush} disabled={pushBusy} className="h-9 rounded-lg border border-red-900 px-3 text-xs font-semibold text-red-300 disabled:opacity-40">Disable</button>
            </> : <button type="button" onClick={enablePush} disabled={pushBusy || !alertsEnabled || pushStatus === "unsupported"} className="h-9 rounded-lg bg-green-700 px-3 text-xs font-bold text-white disabled:opacity-40">{pushBusy ? "Please wait…" : "Enable background alerts"}</button>}
          </div>
        </div>

        <p className="text-xs text-gray-500">
          Preferences are saved on this browser. Background push requires HTTPS (localhost is allowed for testing), browser permission, and server-side VAPID configuration. iPhone push requires the app to be added to the Home Screen.
        </p>
      </section>


  </div>;
}
