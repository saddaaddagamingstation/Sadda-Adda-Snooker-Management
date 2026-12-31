import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import api, { getStoredToken } from "@/lib/api";
import { useAuth } from "@/lib/auth";

export default function GlobalNotifications() {
  const { user, can } = useAuth();
  const audioContextRef = useRef(null);
  const qrOrderAlertsRef = useRef(new Map());
  const [centerAlert, setCenterAlert] = useState(null);
  const repeatTimerRef = useRef(null);

  // Keep one AudioContext and resume it after a real user gesture. Browsers can
  // suspend audio after inactivity; requesting resume and immediately returning
  // drops the alert sound, so playback waits for resume to finish.
  const getRunningAudioContext = async () => {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return null;

    try {
      if (!audioContextRef.current || audioContextRef.current.state === "closed") {
        audioContextRef.current = new AudioContextClass();
      }

      const ctx = audioContextRef.current;
      if (ctx.state !== "running") {
        await ctx.resume();
      }

      return ctx.state === "running" ? ctx : null;
    } catch (error) {
      console.warn("Could not resume notification audio", error);
      return null;
    }
  };

  useEffect(() => {
    const unlockAudio = () => {
      // This runs directly from a user interaction, satisfying browser
      // autoplay policies before a WebSocket alert arrives.
      void getRunningAudioContext();
    };

    window.addEventListener("cueops-unlock-timer-audio", unlockAudio);
    window.addEventListener("pointerdown", unlockAudio);
    window.addEventListener("keydown", unlockAudio);
    return () => {
      window.removeEventListener("cueops-unlock-timer-audio", unlockAudio);
      window.removeEventListener("pointerdown", unlockAudio);
      window.removeEventListener("keydown", unlockAudio);
    };
  }, []);

  const playTimerAlertSound = async () => {
    if (localStorage.getItem("cueops_timer_alerts_enabled") === "false") return;
    if (localStorage.getItem("cueops_timer_alert_sound") === "false") return;

    const ctx = await getRunningAudioContext();
    if (!ctx) {
      console.warn("Timer alert sound skipped: browser audio is not unlocked.");
      return;
    }

    try {
      const startAt = ctx.currentTime + 0.03;
      [0, 0.22, 0.44].forEach((offset) => {
        const oscillator = ctx.createOscillator();
        const gain = ctx.createGain();
        oscillator.type = "sine";
        oscillator.frequency.value = 880;
        gain.gain.setValueAtTime(0.0001, startAt + offset);
        gain.gain.exponentialRampToValueAtTime(0.18, startAt + offset + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, startAt + offset + 0.17);
        oscillator.connect(gain);
        gain.connect(ctx.destination);
        oscillator.start(startAt + offset);
        oscillator.stop(startAt + offset + 0.18);
      });
    } catch (error) {
      console.warn("Timer alert sound could not play", error);
    }
  };

  const playQrOrderSound = async () => {
    const ctx = await getRunningAudioContext();
    if (!ctx) {
      console.warn("QR order sound skipped: browser audio is not unlocked.");
      return;
    }

    try {
      const startAt = ctx.currentTime + 0.03;
      [0, 0.18, 0.36, 0.54].forEach((offset) => {
        const oscillator = ctx.createOscillator();
        const gain = ctx.createGain();
        oscillator.type = "square";
        oscillator.frequency.value = 1046;
        gain.gain.setValueAtTime(0.0001, startAt + offset);
        gain.gain.exponentialRampToValueAtTime(0.24, startAt + offset + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, startAt + offset + 0.14);
        oscillator.connect(gain);
        gain.connect(ctx.destination);
        oscillator.start(startAt + offset);
        oscillator.stop(startAt + offset + 0.15);
      });
    } catch (error) {
      console.warn("QR order alert sound failed", error);
    }
  };

  const decodeVapidKey = (key) => {
    const padding = "=".repeat((4 - (key.length % 4)) % 4);
    const base64 = (key + padding).replace(/-/g, "+").replace(/_/g, "/");
    const raw = window.atob(base64);
    return Uint8Array.from([...raw].map((char) => char.charCodeAt(0)));
  };

  const enablePhonePush = async (showFeedback = true) => {
    if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
      toast.error("Push notifications are not supported by this browser.");
      return false;
    }

    try {
      let permission = Notification.permission;
      if (permission === "default") {
        permission = await Notification.requestPermission();
      }
      if (permission !== "granted") {
        toast.error("Notifications are blocked. Allow them in your browser or device settings, then try again.");
        return false;
      }

      // Register explicitly instead of relying only on an earlier page-load
      // registration. This also recovers when the worker was not ready yet.
      const registration = await navigator.serviceWorker.register("/service-worker.js", {
        scope: "/",
        updateViaCache: "none",
      });
      await registration.update().catch(() => {});
      await navigator.serviceWorker.ready;

      const { data } = await api.get("/push/vapid-public-key");
      if (!data?.public_key) throw new Error("The server did not provide a VAPID public key.");

      let subscription = await registration.pushManager.getSubscription();
      if (!subscription) {
        subscription = await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: decodeVapidKey(data.public_key),
        });
      }

      // Always sync the current subscription with the logged-in account.
      // A localStorage flag is not proof that the server still has it.
      await api.post("/push/subscribe", subscription.toJSON());
      localStorage.setItem("cueops_push_setup_complete", "true");
      localStorage.removeItem("cueops_push_setup_dismissed");
      if (showFeedback) toast.success("Push notifications are enabled on this device.");
      return true;
    } catch (error) {
      console.error("Could not enable push notifications", error);
      if (showFeedback) {
        toast.error(error?.response?.data?.detail || error?.message || "Could not enable notifications. Check HTTPS, VAPID configuration and the service worker.");
      }
      return false;
    }
  };

  // If permission was granted earlier, silently re-sync this device's push
  // subscription after login. Do not trust a localStorage completion flag:
  // subscriptions can expire or be removed by the browser/OS.
  useEffect(() => {
    if (!user?.id || !can("view_sessions") || !("Notification" in window)) return undefined;
    if (Notification.permission !== "granted") return undefined;

    let cancelled = false;
    const sync = async () => {
      if (cancelled) return;
      await enablePhonePush(false);
    };
    void sync();
    return () => { cancelled = true; };
  }, [user?.id, can]);

  useEffect(() => {
    if (!user?.id || !can("view_sessions")) return undefined;
    if (!("Notification" in window) || Notification.permission !== "default") return undefined;
    if (localStorage.getItem("cueops_push_setup_dismissed") === "true") return undefined;

    const id = "cueops-enable-phone-push";
    toast.custom(() => (
      <div className="w-[min(390px,calc(100vw-24px))] rounded-xl border border-sky-500/40 bg-[#171a17] p-4 text-white shadow-2xl">
        <div className="font-bold">Enable app notifications</div>
        <p className="mt-1 text-sm text-gray-300">Receive session and timer alerts on this phone or computer, including when Cue Ops is in the background.</p>
        <div className="mt-3 flex gap-2">
          <button type="button" onClick={enablePhonePush} className="flex-1 rounded-lg bg-sky-600 px-3 py-2 text-sm font-semibold">Enable notifications</button>
          <button type="button" onClick={() => { localStorage.setItem("cueops_push_setup_dismissed", "true"); toast.dismiss(id); }} className="rounded-lg bg-white/10 px-3 py-2 text-sm">Later</button>
        </div>
      </div>
    ), { id, duration: Infinity });
    return () => toast.dismiss(id);
  }, [user?.id, can]);

  const handleQrOrderDecision = async (orderId, decision) => {
    try {
      await api.post(`/qr-snack-orders/${orderId}/decision`, { decision });
      qrOrderAlertsRef.current.delete(orderId);
      toast.dismiss(`qr-order-${orderId}`);
      toast.dismiss(`qr-order-reminder-${orderId}`);
      toast.success(decision === "accepted" ? "QR order accepted and added to session bill." : "QR order rejected.");
    } catch (error) {
      toast.error(error?.response?.data?.detail || "Could not update QR order.");
    }
  };

  const showQrOrderToast = (alert) => {
    const orderId = alert?.id;
    if (!orderId || qrOrderAlertsRef.current.has(orderId)) return;
    qrOrderAlertsRef.current.set(orderId, alert);
    const title = `New QR order · Table ${alert.table_number}`;
    playQrOrderSound();
    toast.custom((toastId) => (
      <div className="w-[min(420px,calc(100vw-24px))] rounded-xl border border-amber-500/50 bg-[#171a17] p-4 text-white shadow-2xl">
        <div className="font-bold text-amber-300">{title}</div>
        <div className="mt-1 text-xs text-gray-400">{alert.table_name} · {alert.customer_name}</div>
        <div className="mt-3 space-y-1 text-sm">{(alert.items || []).map((item, index) => <div key={`${item.snack_id}-${index}`} className="flex justify-between gap-3"><span>{item.name} × {item.quantity}</span><span>₹{Number(item.subtotal || 0).toFixed(2)}</span></div>)}</div>
        <div className="mt-2 text-sm font-bold">Total: ₹{Number(alert.total || 0).toFixed(2)}</div>
        <div className="mt-3 grid grid-cols-2 gap-2">
          <button type="button" onClick={() => handleQrOrderDecision(orderId, "accepted")} className="h-10 rounded-lg bg-green-700 hover:bg-green-600 text-sm font-bold">Accept</button>
          <button type="button" onClick={() => handleQrOrderDecision(orderId, "rejected")} className="h-10 rounded-lg bg-red-800 hover:bg-red-700 text-sm font-bold">Reject</button>
        </div>
      </div>
    ), { id: `qr-order-${orderId}`, duration: Infinity });
  };

  // Keep the reminder timer dormant unless there are unresolved QR orders.
  // The Sessions page also manages its own in-page reminders.
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (qrOrderAlertsRef.current.size === 0 || document.visibilityState !== "visible") return;
      qrOrderAlertsRef.current.forEach((alert) => {
        playQrOrderSound();
        showQrOrderReminder(alert);
      });
    }, 10000);
    return () => window.clearInterval(timer);
  }, []);

  const showQrOrderReminder = (alert) => {
    const orderId = alert?.id;
    if (!orderId) return;
    toast.custom(() => (
      <div className="w-[min(420px,calc(100vw-24px))] rounded-xl border border-amber-500/50 bg-[#171a17] p-4 text-white shadow-2xl">
        <div className="font-bold text-amber-300">Reminder · QR order · Table {alert.table_number}</div>
        <div className="mt-1 text-xs text-gray-400">{alert.table_name} · {(alert.items || []).map((item) => `${item.name} × ${item.quantity}`).join(", ")}</div>
        <div className="mt-3 grid grid-cols-2 gap-2">
          <button type="button" onClick={() => handleQrOrderDecision(orderId, "accepted")} className="h-10 rounded-lg bg-green-700 text-sm font-bold">Accept</button>
          <button type="button" onClick={() => handleQrOrderDecision(orderId, "rejected")} className="h-10 rounded-lg bg-red-800 text-sm font-bold">Reject</button>
        </div>
      </div>
    ), { id: `qr-order-reminder-${orderId}`, duration: 10000 });
  };

  // Realtime listener: timer warnings and session-ended alerts are pushed by
  // the backend to every authorized device. No periodic HTTP polling is used.
  useEffect(() => {
    if (!user?.id || !can("view_sessions")) return undefined;

    let alive = true;
    let socket = null;
    let reconnectTimer = null;
    let reconnectDelay = 1000;

    const showDesktopNotification = async (title, body, tag) => {
      // Use the service worker notification API on both mobile and desktop.
      // The old localStorage === "true" gate silently suppressed notifications
      // for users who had never manually enabled that legacy setting.
      if (
        localStorage.getItem("cueops_timer_alert_desktop") === "false" ||
        !("Notification" in window) ||
        Notification.permission !== "granted" ||
        !("serviceWorker" in navigator)
      ) return;

      // The service worker owns OS notifications when the page is visible but
      // not focused (for example, another app/tab is in front). When this tab
      // is focused, the WebSocket path owns the OS notification. This split
      // prevents the WebSocket and Push paths from showing duplicates.
      if (document.visibilityState !== "visible" || !document.hasFocus()) return;

      try {
        const registration = await navigator.serviceWorker.ready;
        await registration.showNotification(title, {
          body,
          icon: "/logo.webp",
          badge: "/favicon.webp",
          tag,
          renotify: false,
          requireInteraction: true,
          vibrate: [200, 100, 200],
          data: { url: "/sessions", id: tag },
        });
      } catch (error) {
        console.warn("System notification could not be shown", error);
      }
    };

    const handleAlert = (message) => {
      const alert = message?.alert;
      if (!alert) return;

      if (message.type === "qr_snack_order") {
        window.dispatchEvent(new CustomEvent("sadda:qr-snack-order", { detail: alert }));
        showQrOrderToast(alert);
        const items = (alert.items || []).map((item) => `${item.name} × ${item.quantity}`).join(", ");
        showDesktopNotification(
          `New QR Snack Order · Table ${alert.table_number || "Unknown"}`,
          `${alert.customer_name || "Customer"} · ${items || "New order"} · ₹${Number(alert.total || 0).toFixed(2)}`,
          `cueops-qr-order-${alert.id}`
        );
        return;
      }
      if (message.type === "food_order") {
        window.dispatchEvent(new CustomEvent("sadda:food-order", { detail: alert }));
        const items = (alert.items || []).map((item) => `${item.name} × ${item.quantity}`).join(", ");
        const title = "New Food Only Order";
        const body = `${alert.customer_name || "Customer"} · ${items || "New order"} · ₹${Number(alert.final_total ?? alert.total ?? 0).toFixed(2)}`;
        toast.custom(() => (
          <div className="w-[min(390px,calc(100vw-24px))] rounded-xl border border-amber-500/50 bg-[#171a17] p-4 text-white shadow-2xl">
            <div className="font-bold text-amber-300">{title}</div>
            <div className="mt-2 text-sm text-gray-300">{body}</div>
            <div className="mt-3 text-xs text-gray-400">Open Snacks → Orders to review and approve.</div>
          </div>
        ), { id: `food-order-${alert.id}`, duration: 12000 });
        showDesktopNotification(title, body, `cueops-food-order-${alert.id}`);
        playQrOrderSound();
        return;
      }
      if (message.type === "qr_snack_order_decided") {
        window.dispatchEvent(new CustomEvent("sadda:qr-snack-order-decided", { detail: alert }));
        qrOrderAlertsRef.current.delete(alert.id);
        toast.dismiss(`qr-order-${alert.id}`);
        toast.dismiss(`qr-order-reminder-${alert.id}`);
        return;
      }

      if (message.type === "timer_warning") {
        if (localStorage.getItem("cueops_timer_alerts_enabled") === "false") return;
        const stableId = alert.timer_block_id || alert.id;
        const seenKey = `cueops_seen_timer_alert_${stableId}`;
        if (stableId && localStorage.getItem(seenKey) === "true") return;
        const title = `Timer Alert – ${alert.remaining_display} remaining`;
        const body = [
          `Game: ${alert.game_type}`,
          `Table: ${alert.table_number}`,
          `Frame: ${alert.frame_number || "—"}`,
          `Remaining: ${alert.remaining_display}`,
          "",
          "Please inform the customer.",
        ].join("\n");
        setCenterAlert({ id: stableId, type: message.type, title, body, alert, repeatCount: 0 });
        showDesktopNotification(title, body, `cueops-timer-${stableId}`);
        playTimerAlertSound();
        return;
      }

      if (message.type === "session_time_expired") {
        const stableId = alert.id || `session-time-expired-${alert.session_id}`;
        const seenKey = `cueops_seen_session_time_expired_${stableId}`;
        if (stableId && localStorage.getItem(seenKey) === "true") return;
        const title = `Session Time Expired – ${alert.game_type || "Game"}`;
        const body = [
          `Table: ${alert.table_number || "Unknown"}`,
          `Customer: ${alert.customer_name || "Customer"}`,
          "Scheduled time has ended. Please attend to the customer.",
        ].join("\n");
        setCenterAlert({ id: stableId, type: message.type, title, body, alert, repeatCount: 0 });
        showDesktopNotification(title, body, `cueops-session-time-expired-${stableId}`);
        playTimerAlertSound();
        return;
      }


    };

    const connect = () => {
      if (!alive) return;
      const token = getStoredToken();
      if (!token) return;

      const backendUrl = process.env.REACT_APP_BACKEND_URL || window.location.origin;
      const wsUrl = new URL("/api/ws/alerts", backendUrl);
      wsUrl.protocol = wsUrl.protocol === "https:" ? "wss:" : "ws:";

      socket = new WebSocket(wsUrl.toString());
      socket.onopen = () => {
        reconnectDelay = 1000;
        socket?.send(JSON.stringify({ type: "authenticate", token }));
      };
      socket.onmessage = (event) => {
        try { handleAlert(JSON.parse(event.data)); }
        catch (error) { console.warn("Invalid realtime alert payload", error); }
      };
      socket.onerror = () => socket?.close();
      socket.onclose = (event) => {
        if (!alive || event.code === 4401 || event.code === 4403) return;
        reconnectTimer = window.setTimeout(connect, reconnectDelay);
        reconnectDelay = Math.min(reconnectDelay * 2, 30000);
      };
    };

    const handleOnline = () => {
      if (socket?.readyState === WebSocket.CLOSED) {
        if (reconnectTimer) window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
        connect();
      }
    };
    const handleTimerSegmentExtended = async (event) => {
      const { sessionId, previousTimerBlockId } = event.detail || {};

      // Dismiss only the warning for the segment that was just replaced.
      setCenterAlert((current) => (
        current?.type === "timer_warning" &&
        current?.alert?.session_id === sessionId &&
        current?.alert?.timer_block_id === previousTimerBlockId
          ? null
          : current
      ));

      // Also close its already-displayed OS notification, if the browser
      // exposes it through the active service-worker registration.
      if (previousTimerBlockId && "serviceWorker" in navigator) {
        try {
          const registration = await navigator.serviceWorker.ready;
          const notifications = await registration.getNotifications();
          const oldTag = `cueops-timer-${previousTimerBlockId}`;
          notifications.forEach((notification) => {
            if (notification.tag === oldTag) notification.close();
          });
        } catch (error) {
          console.warn("Could not clear superseded timer notification", error);
        }
      }
    };

    window.addEventListener("sadda:timer-segment-extended", handleTimerSegmentExtended);
    window.addEventListener("online", handleOnline);
    connect();

    return () => {
      alive = false;
      window.removeEventListener("sadda:timer-segment-extended", handleTimerSegmentExtended);
      window.removeEventListener("online", handleOnline);
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
    };
  }, [user?.id, can]);

  const handleCenterAlertClose = () => {
    if (repeatTimerRef.current) {
      window.clearTimeout(repeatTimerRef.current);
      repeatTimerRef.current = null;
    }
    setCenterAlert(null);
  };

  const handleCenterAlertSeen = () => {
    if (repeatTimerRef.current) {
      window.clearTimeout(repeatTimerRef.current);
      repeatTimerRef.current = null;
    }
    if (centerAlert?.id) {
      const key = centerAlert.type === "session_time_expired"
        ? `cueops_seen_session_time_expired_${centerAlert.id}`
        : `cueops_seen_timer_alert_${centerAlert.id}`;
      localStorage.setItem(key, "true");
    }
    setCenterAlert(null);
  };

  useEffect(() => () => {
    if (repeatTimerRef.current) window.clearTimeout(repeatTimerRef.current);
  }, []);

  return centerAlert ? (
    <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm" role="alertdialog" aria-modal="true" aria-labelledby="cueops-alert-title">
      <div className="w-full max-w-md rounded-2xl border border-amber-400/40 bg-[#151815] p-6 text-white shadow-2xl">
        <div className="mb-3 flex items-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-full bg-amber-500/15 text-2xl" aria-hidden="true">🔔</div>
          <div className="min-w-0 flex-1">
            <div className="text-xs font-semibold uppercase tracking-wider text-amber-300">Sadda Adda · Staff alert</div>
            <h2 id="cueops-alert-title" className="mt-1 text-lg font-bold">{centerAlert.title}</h2>
          </div>
        </div>
        <div className="whitespace-pre-line rounded-xl bg-white/5 p-4 text-sm leading-6 text-gray-200">{centerAlert.body}</div>
        <div className="mt-5 grid grid-cols-2 gap-3">
          <button type="button" autoFocus onClick={handleCenterAlertSeen} className="h-11 rounded-xl bg-amber-500 font-bold text-black transition hover:bg-amber-400">Seen</button>
          <button type="button" onClick={handleCenterAlertClose} className="h-11 rounded-xl border border-white/20 bg-white/10 font-semibold text-white transition hover:bg-white/15">Close</button>
        </div>
      </div>
    </div>
  ) : null;
}
