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

  useEffect(() => {
    const unlockAudio = async () => {
      try {
        const AudioContextClass = window.AudioContext || window.webkitAudioContext;
        if (!AudioContextClass) return;
        if (!audioContextRef.current || audioContextRef.current.state === "closed") {
          audioContextRef.current = new AudioContextClass();
        }
        if (audioContextRef.current.state !== "running") await audioContextRef.current.resume();
      } catch (error) {
        console.warn("Could not unlock timer alert audio", error);
      }
    };
    window.addEventListener("cueops-unlock-timer-audio", unlockAudio);
    return () => window.removeEventListener("cueops-unlock-timer-audio", unlockAudio);
  }, []);

  const playTimerAlertSound = () => {
    if (localStorage.getItem("cueops_timer_alerts_enabled") === "false") return;
    if (localStorage.getItem("cueops_timer_alert_sound") === "false") return;
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return;
    try {
      if (!audioContextRef.current || audioContextRef.current.state === "closed") {
        audioContextRef.current = new AudioContextClass();
      }
      const ctx = audioContextRef.current;
      if (ctx.state !== "running") {
        ctx.resume().catch(() => {});
        return;
      }
      const startAt = ctx.currentTime;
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

  const playQrOrderSound = () => {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return;
    try {
      if (!audioContextRef.current || audioContextRef.current.state === "closed") audioContextRef.current = new AudioContextClass();
      const ctx = audioContextRef.current;
      if (ctx.state !== "running") { ctx.resume().catch(() => {}); return; }
      const startAt = ctx.currentTime;
      [0, 0.18, 0.36, 0.54].forEach((offset) => {
        const oscillator = ctx.createOscillator();
        const gain = ctx.createGain();
        oscillator.type = "square";
        oscillator.frequency.value = 1046;
        gain.gain.setValueAtTime(0.0001, startAt + offset);
        gain.gain.exponentialRampToValueAtTime(0.24, startAt + offset + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, startAt + offset + 0.14);
        oscillator.connect(gain); gain.connect(ctx.destination);
        oscillator.start(startAt + offset); oscillator.stop(startAt + offset + 0.15);
      });
    } catch (error) { console.warn("QR order alert sound failed", error); }
  };


  const decodeVapidKey = (key) => {
    const padding = "=".repeat((4 - (key.length % 4)) % 4);
    const base64 = (key + padding).replace(/-/g, "+").replace(/_/g, "/");
    const raw = window.atob(base64);
    return Uint8Array.from([...raw].map((char) => char.charCodeAt(0)));
  };

  const enablePhonePush = async () => {
    if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
      toast.error("Push notifications are not supported by this browser.");
      return;
    }
    try {
      const permission = await Notification.requestPermission();
      if (permission !== "granted") {
        toast.error("Notification permission was not granted. Enable it in your browser settings.");
        return;
      }
      const registration = await navigator.serviceWorker.ready;
      const { data } = await api.get("/push/vapid-public-key");
      let subscription = await registration.pushManager.getSubscription();
      if (!subscription) {
        subscription = await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: decodeVapidKey(data.public_key),
        });
      }
      await api.post("/push/subscribe", subscription.toJSON());
      localStorage.setItem("cueops_push_setup_complete", "true");
      toast.success("Phone notifications enabled on this device.");
    } catch (error) {
      console.error("Could not enable phone push notifications", error);
      toast.error(error?.response?.data?.detail || "Could not enable phone notifications. Check HTTPS and server push configuration.");
    }
  };

  useEffect(() => {
    if (!user?.id || !can("view_sessions")) return undefined;
    if (!("Notification" in window) || Notification.permission !== "default") return undefined;
    if (localStorage.getItem("cueops_push_setup_complete") === "true" ||
        localStorage.getItem("cueops_push_setup_dismissed") === "true") return undefined;

    const id = "cueops-enable-phone-push";
    toast.custom(() => (
      <div className="w-[min(390px,calc(100vw-24px))] rounded-xl border border-sky-500/40 bg-[#171a17] p-4 text-white shadow-2xl">
        <div className="font-bold">Enable phone notifications?</div>
        <p className="mt-1 text-sm text-gray-300">Receive session and timer alerts even when Cue Ops is in the background.</p>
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

    const showDesktopNotification = (title, body, tag) => {
      if (
        localStorage.getItem("cueops_timer_alert_desktop") === "true" &&
        "Notification" in window && Notification.permission === "granted"
      ) {
        try {
          const notification = new Notification(title, {
            body,
            tag,
            renotify: false,
            requireInteraction: true,
          });
          notification.onclick = () => { window.focus(); notification.close(); };
        } catch (error) {
          console.warn("Desktop alert could not be shown", error);
        }
      }
    };

    const handleAlert = (message) => {
      const alert = message?.alert;
      if (!alert) return;

      if (message.type === "qr_snack_order") {
        window.dispatchEvent(new CustomEvent("sadda:qr-snack-order", { detail: alert }));
        showQrOrderToast(alert);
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
        if (stableId) localStorage.setItem(seenKey, "true");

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
        if (stableId) localStorage.setItem(seenKey, "true");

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

      if (message.type === "session_ended") {
        const stableId = alert.session_id || alert.id;
        const seenKey = `cueops_seen_session_end_${stableId}`;
        if (stableId && localStorage.getItem(seenKey) === "true") return;
        if (stableId) localStorage.setItem(seenKey, "true");

        const title = `Session Ended – ${alert.game_type || "Session"}`;
        const body = [
          `Table: ${alert.table_number}`,
          `Customer: ${alert.customer_name}`,
          `Total: ₹${Number(alert.grand_total || 0).toLocaleString("en-IN")}`,
        ].join("\n");
        setCenterAlert({ id: stableId, type: message.type, title, body, alert, repeatCount: 0 });
        playTimerAlertSound();
        showDesktopNotification(title, body, `cueops-session-ended-${stableId}`);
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
    window.addEventListener("online", handleOnline);
    connect();

    return () => {
      alive = false;
      window.removeEventListener("online", handleOnline);
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
    };
  }, [user?.id, can]);

  const handleCenterAlertClose = () => {
    if (!centerAlert) return;

    // Only the final session-ended alert is repeated when staff closes it.
    // Timer warnings and scheduled-expiry alerts remain one-time alerts.
    if (centerAlert.type === "session_ended" && centerAlert.repeatCount < 5) {
      if (repeatTimerRef.current) window.clearTimeout(repeatTimerRef.current);
      const nextAlert = { ...centerAlert, repeatCount: centerAlert.repeatCount + 1 };
      setCenterAlert(null);
      repeatTimerRef.current = window.setTimeout(() => {
        setCenterAlert(nextAlert);
        playTimerAlertSound();
        repeatTimerRef.current = null;
      }, 10000);
      return;
    }

    setCenterAlert(null);
  };

  const handleCenterAlertSeen = () => {
    if (repeatTimerRef.current) {
      window.clearTimeout(repeatTimerRef.current);
      repeatTimerRef.current = null;
    }
    if (centerAlert?.id) {
      const key = centerAlert.type === "session_ended"
        ? `cueops_seen_session_end_${centerAlert.id}`
        : centerAlert.type === "session_time_expired"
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
        {centerAlert.type === "session_ended" && centerAlert.repeatCount > 0 && (
          <p className="mt-3 text-center text-xs text-gray-400">
            Reminder {centerAlert.repeatCount} of 5. Close to remind again in 10 seconds.
          </p>
        )}
      </div>
    </div>
  ) : null;
}
