import { useEffect, useMemo, useRef, useState } from "react";
import { useAuth } from "@/lib/auth";
import api, { inr, inrRounded, formatApiErrorDetail } from "@/lib/api";
import {
  Bell,
  Clock,
  Plus,
  Pause,
  Square,
  Trash2,
  X,
  Receipt,
  Trophy,
  Flag,
  RotateCw,
} from "lucide-react";
import { toast } from "sonner";
import { useNavigate } from "react-router-dom";
import { getDeveloperTimerSpeed } from "@/lib/developerTimerSpeed";

function elapsed(startIso) {
  const ms = Date.now() - new Date(startIso).getTime();
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return {
    display: `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`,
    hours: ms / 3600000,
  };
}

function EndFrameModal({ current, onClose, onEnd }) {
  const [playerA, setPlayerA] = useState("");
  const [playerB, setPlayerB] = useState("");
  const [winner, setWinner] = useState("");
  const [paidBy, setPaidBy] = useState("");
  const [notes, setNotes] = useState("");
  const players = [playerA, playerB].filter(Boolean);
  return (
    <div
      className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-sm bg-[#141414] border border-[#262626] rounded-2xl p-5"
      >
        <h3 className="text-lg font-bold mb-4 flex items-center gap-2">
          <Trophy className="w-4 h-4 text-amber-400" /> End Frame{" "}
        </h3>
        <div className="space-y-3">
          <div>
            <div>
              <div className="text-xs uppercase tracking-wider text-gray-400 font-semibold mb-1.5">
                Player A
              </div>

              <input
                value={playerA}
                onChange={(e) => setPlayerA(e.target.value)}
                placeholder="Player A"
                className="w-full h-11 px-3 rounded-lg bg-[#0f0f0f] border border-[#262626] text-white focus:outline-none focus:border-amber-500"
              />
            </div>

            <div>
              <div className="text-xs uppercase tracking-wider text-gray-400 font-semibold mb-1.5">
                Player B
              </div>

              <input
                value={playerB}
                onChange={(e) => setPlayerB(e.target.value)}
                placeholder="Player B"
                className="w-full h-11 px-3 rounded-lg bg-[#0f0f0f] border border-[#262626] text-white focus:outline-none focus:border-amber-500"
              />
            </div>
            <div className="text-xs uppercase tracking-wider text-gray-400 font-semibold mb-1.5">
              Winner
            </div>
            <div className="grid grid-cols-2 gap-2">
              {players.map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => setWinner(p)}
                  data-testid={`winner-${p}`}
                  className={`h-11 rounded-lg font-semibold text-sm border ${winner === p ? "bg-green-700 border-green-700 text-white" : "bg-[#0f0f0f] border-[#262626] text-gray-300 hover:border-green-700/40"}`}
                >
                  {p || "—"}
                </button>
              ))}
            </div>
          </div>
          <div>
            <div className="text-xs uppercase tracking-wider text-gray-400 font-semibold mb-1.5">
              Who Pays?
            </div>
            <div className="grid grid-cols-2 gap-2">
              {players.map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => setPaidBy(p)}
                  data-testid={`paid-${p}`}
                  className={`h-11 rounded-lg font-semibold text-sm border ${paidBy === p ? "bg-amber-600 border-amber-600 text-white" : "bg-[#0f0f0f] border-[#262626] text-gray-300 hover:border-amber-500/40"}`}
                >
                  {p || "—"}
                </button>
              ))}
            </div>
          </div>
          <div>
            <div className="text-xs uppercase tracking-wider text-gray-400 font-semibold mb-1.5">
              Notes
            </div>
            <input
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className="w-full h-11 px-3 rounded-lg bg-[#0f0f0f] border border-[#262626] text-white focus:outline-none focus:border-amber-500"
            />
          </div>
          <div className="flex gap-3 pt-2">
            <button
              type="button"
              onClick={() => {
                setWinner("");
                setPaidBy("");
                setPlayerA("");
                setPlayerB("");
                setNotes("");
                onClose();
              }}
              className="w-28 h-11 rounded-xl border border-[#303030] bg-[#1a1a1a] hover:bg-[#222] text-gray-300 font-semibold"
            >
              Cancel
            </button>

            <button
              type="button"
              onClick={() => {
                onEnd(
                  playerA.trim(),
                  playerB.trim(),
                  winner || "",
                  paidBy || "",
                  notes.trim(),
                );
              }}
              className="flex-1 h-11 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-semibold flex items-center justify-center gap-2"
            >
              <RotateCw className="w-4 h-4" />
              End Frame
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function getDisplayNowSince(startIso, nowMs = Date.now()) {
  const startMs = new Date(startIso).getTime();
  if (!Number.isFinite(startMs)) return nowMs;
  return startMs + Math.max(0, nowMs - startMs) * getDeveloperTimerSpeed();
}

function membershipRemainingSeconds(session, nowMs = Date.now()) {
  const state = session?.membership_state;
  if (!state) return 0;

  // A membership session must stop when either the daily allowance or the
  // purchased total credit reaches zero.
  const dailyRemaining = Math.max(0, Number(state.remaining_seconds_today || 0));
  const totalRemaining = Math.max(0, Number(state.remaining_total_seconds ?? dailyRemaining));
  const snapshotRemaining = Math.min(dailyRemaining, totalRemaining);

  const asOfMs = state.as_of ? new Date(state.as_of).getTime() : NaN;
  const liveElapsed = !session.is_paused && Number.isFinite(asOfMs)
    ? Math.max(0, (getDisplayNowSince(state.as_of, nowMs) - asOfMs) / 1000)
    : 0;

  return Math.max(0, Math.floor(snapshotRemaining - liveElapsed));
}

function countdownColor(session) {
  if (!session) return null;
  let total = 0;
  let remaining = 0;
  if (session.billing_type === "membership" && session.membership_state) {
    total = Number(session.membership_state.daily_minutes || 0) * 60;
    remaining = membershipRemainingSeconds(session);
  } else if (session.timer_mode === "countdown") {
    const segs = session.game_billing_segments || [];
    const last = [...segs].reverse().find((x) => x.kind === "fixed");
    total = Number(last?.duration_seconds || Number(last?.duration_minutes || 0) * 60);
    const liveElapsed = !session.is_paused && session.timer_started_at
      ? Math.max(0, (getDisplayNowSince(session.timer_started_at) - new Date(session.timer_started_at).getTime()) / 1000) : 0;
    remaining = Math.max(0, Number(session.timer_remaining_seconds || 0) - liveElapsed);
  } else return null;
  if (!total) return null;
  const elapsedSeconds = Math.max(0, total - remaining);
  const progress = Math.min(1, elapsedSeconds / total);
  if (progress < 0.25) return { border: "border-green-500/70", shadow: "shadow-[0_0_26px_rgba(34,197,94,0.13)]", text: "text-green-300", header: "from-green-500/10" };
  if (progress < 0.5) return { border: "border-yellow-400/70", shadow: "shadow-[0_0_26px_rgba(250,204,21,0.13)]", text: "text-yellow-300", header: "from-yellow-500/10" };
  if (progress < 0.75) return { border: "border-orange-500/70", shadow: "shadow-[0_0_26px_rgba(249,115,22,0.13)]", text: "text-orange-300", header: "from-orange-500/10" };
  return { border: "border-red-500/70", shadow: "shadow-[0_0_26px_rgba(239,68,68,0.15)]", text: "text-red-300", header: "from-red-500/10" };
}


function getHappyHourDiscount(session, tableAmount) {
  const rule = session?.happy_hour;
  if (!rule) return 0;
  const amount = Math.max(0, Number(tableAmount || 0));
  const rdAmount = session.game_timer_enabled ? Number(session.rd_amount || 0) : 0;
  const discountable = Math.max(0, amount - rdAmount);
  let discount = 0;
  if (rule.pricing_mode === "percentage") {
    discount = discountable * Number(rule.discount_percent || 0) / 100;
  } else if (rule.pricing_mode === "flat") {
    discount = Math.min(discountable, Number(rule.discount_amount || 0));
  } else if (rule.pricing_mode === "fixed_price") {
    const initial = (session.game_billing_segments || []).find((segment) => segment.kind === "fixed");
    const duration = Number(initial?.duration_minutes || session.duration_minutes || 0);
    const override = (rule.price_overrides || []).find((item) =>
      item.game_type === session.game_type &&
      Number(item.player_count) === Number(session.player_count) &&
      Number(item.duration_minutes) === duration
    );
    if (override) {
      const initialAmount = Number(initial?.amount ?? discountable);
      discount = Math.min(initialAmount, Math.max(0, initialAmount - Number(override.price || 0)));
    }
  }
  return Math.min(discountable, Math.round(discount * 100) / 100);
}


export default function Sessions() {
  const [sessions, setSessions] = useState([]);
  const { can } = useAuth();
  const canPause = can("sessions_pause");
  const canResume = can("sessions_resume");
  const canExtend = can("sessions_extend");
  const canEnd = can("sessions_end");
  const canAddSnacks = can("sessions_add_snacks");
  const canRemoveSnacks = can("sessions_remove_snacks");
  const [snacks, setSnacks] = useState([]);
  const [removingSnack, setRemovingSnack] = useState(null);
  const [, setTick] = useState(0);
  const [addSnack, setAddSnack] = useState(null); // session
  const [endModal, setEndModal] = useState(null); // session
  const [billingSessionId, setBillingSessionId] = useState(null); //currently in billing mode
  const [billingResumeSessionId, setBillingResumeSessionId] = useState(null);
  const [pendingFrame, setPendingFrame] = useState(null);
  const [billingMode, setBillingMode] = useState(false);
  const [frameModalSession, setFrameModalSession] = useState(null);
  const [frameEndPausedSessionId, setFrameEndPausedSessionId] = useState(null);
  const [clearSessionTarget, setClearSessionTarget] = useState(null);
  const [playerCountTarget, setPlayerCountTarget] = useState(null);
  const [newPlayerCount, setNewPlayerCount] = useState(2);
  const [exhaustionTarget, setExhaustionTarget] = useState(null);
  const [exhaustionDuration, setExhaustionDuration] = useState(30);
  const [timerPromptTargets, setTimerPromptTargets] = useState([]);
  const [qrOrderAlert, setQrOrderAlert] = useState(null);
  const [qrOrderMinimized, setQrOrderMinimized] = useState([]);
  const qrOrderAlertRef = useRef(null);
  const qrOrderReminderRef = useRef(new Map());
  const qrOrderBusyRef = useRef(new Set());
  const dismissedExhaustionIdRef = useRef(null);
  const dismissedTimerPromptIdsRef = useRef(new Set());
  const navigate = useNavigate();

  const sessionsLoadInFlightRef = useRef(false);
  const load = async () => {
    if (sessionsLoadInFlightRef.current) return;
    sessionsLoadInFlightRef.current = true;
    try {
      const s = await api.get("/sessions/active");
      setSessions(s.data);
    const pendingTimerPrompts = (s.data || []).filter((x) => x.game_timer_enabled && x.timer_mode === "awaiting_decision");
    const pendingTimerPromptIds = new Set(pendingTimerPrompts.map((x) => x.id));
    dismissedTimerPromptIdsRef.current.forEach((id) => {
      if (!pendingTimerPromptIds.has(id)) dismissedTimerPromptIdsRef.current.delete(id);
    });
    const pendingPrompts = pendingTimerPrompts.filter((x) => !dismissedTimerPromptIdsRef.current.has(x.id));
    setTimerPromptTargets(pendingPrompts);
    const exhausted = (s.data || []).find((x) =>
      x.billing_type === "membership" &&
      x.game_type === "ps5" &&
      x.membership_exhausted &&
      (
        x.membership_state?.is_expired ||
        Number(x.membership_state?.remaining_seconds_today || 0) <= 0 ||
        Number(x.membership_state?.remaining_total_seconds || 0) <= 0
      ) &&
      x.id !== dismissedExhaustionIdRef.current
    );
    if (exhausted) setExhaustionTarget(exhausted);
    else {
      setExhaustionTarget(null);
      if (!(s.data || []).some((x) => x.membership_exhausted)) {
        dismissedExhaustionIdRef.current = null;
      }
    }
    } catch (error) {
      console.warn("Unable to refresh active sessions", error);
    } finally {
      sessionsLoadInFlightRef.current = false;
    }
  };
  useEffect(() => {
    void load();

    // Live timers render locally every second. The server snapshot only needs
    // a periodic refresh, and hidden tabs should not generate background traffic.
    const refreshWhenVisible = () => {
      if (document.visibilityState === "visible") void load();
    };
    const t1 = setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, 10000);
    const t2 = setInterval(() => {
      if (document.visibilityState === "visible") setTick((x) => x + 1);
    }, 1000);

    document.addEventListener("visibilitychange", refreshWhenVisible);
    window.addEventListener("focus", refreshWhenVisible);

    return () => {
      clearInterval(t1);
      clearInterval(t2);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
      window.removeEventListener("focus", refreshWhenVisible);
    };
  }, []);

  // Snack catalogue changes infrequently; do not refetch it with every
  // active-session refresh. Mutations still refresh the list through loadSnacks.
  const loadSnacks = async () => {
    try {
      const response = await api.get("/snacks");
      setSnacks(Array.isArray(response.data) ? response.data : []);
    } catch (error) {
      console.warn("Unable to load snack catalogue", error);
    }
  };
  useEffect(() => {
    loadSnacks();
  }, []);

  useEffect(() => {
    qrOrderAlertRef.current = qrOrderAlert;
  }, [qrOrderAlert]);

  const showQrOrderAlert = (order) => {
    const current = qrOrderAlertRef.current;
    if (current && current.id !== order.id) {
      setQrOrderMinimized((items) => items.some((item) => item.id === current.id) ? items : [...items, current]);
    }
    qrOrderAlertRef.current = order;
    setQrOrderAlert(order);
  };

  // QR orders arrive through the existing authenticated WebSocket connection
  // in GlobalNotifications. This page listens for those events instead of
  // polling /qr-snack-orders/pending every second.
  useEffect(() => {
    const receiveOrder = (order) => {
      if (!order?.id) return;
      if (!qrOrderReminderRef.current.has(order.id)) {
        qrOrderReminderRef.current.set(order.id, { count: 0, nextAt: Date.now() + 10000 });
      }
      showQrOrderAlert({ ...order, reminderCount: 0 });
    };
    const onOrder = (event) => receiveOrder(event.detail);
    const onDecision = (event) => {
      const orderId = event.detail?.id;
      if (!orderId) return;
      qrOrderReminderRef.current.delete(orderId);
      setQrOrderAlert((current) => current?.id === orderId ? null : current);
      setQrOrderMinimized((items) => items.filter((item) => item.id !== orderId));
    };
    window.addEventListener("sadda:qr-snack-order", onOrder);
    window.addEventListener("sadda:qr-snack-order-decided", onDecision);
    // One initial snapshot covers the case where the global WebSocket replayed
    // pending orders before this route mounted. There is no recurring polling.
    let cancelled = false;
    api.get("/qr-snack-orders/pending").then((response) => {
      if (!cancelled && Array.isArray(response.data)) response.data.forEach(receiveOrder);
    }).catch(() => {});
    return () => {
      cancelled = true;
      window.removeEventListener("sadda:qr-snack-order", onOrder);
      window.removeEventListener("sadda:qr-snack-order-decided", onDecision);
    };
  }, []);

  // Keep the existing reminder behavior without network polling.
  useEffect(() => {
    const timer = setInterval(() => {
      const now = Date.now();
      qrOrderReminderRef.current.forEach((reminder, orderId) => {
        if (reminder.count >= 3 || now < reminder.nextAt) return;
        const current = qrOrderAlertRef.current;
        const minimized = qrOrderMinimized.find((item) => item.id === orderId);
        const order = current?.id === orderId ? current : minimized;
        if (!order) return;
        reminder.count += 1;
        reminder.nextAt = now + 10000;
        showQrOrderAlert({ ...order, reminderCount: reminder.count });
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [qrOrderMinimized]);

  const decideQrOrder = async (decision, targetOrder = qrOrderAlert) => {
    if (!targetOrder || qrOrderBusyRef.current.has(targetOrder.id)) return;
    const orderId = targetOrder.id;
    qrOrderBusyRef.current.add(orderId);
    try {
      const response = await api.post(`/qr-snack-orders/${orderId}/decision`, { decision });
      if (response.data?.status === decision || response.data?.status === "accepted" || response.data?.status === "rejected") {
        toast.success(decision === "accepted" ? "QR order accepted" : "QR order rejected");
        qrOrderReminderRef.current.delete(orderId);
        setQrOrderAlert((current) => current?.id === orderId ? null : current);
        setQrOrderMinimized((items) => items.filter((item) => item.id !== orderId));
        await Promise.all([load(), loadSnacks()]);
      } else {
        toast.info("This order is already being handled by another staff member.");
      }
    } catch (error) {
      toast.error(formatApiErrorDetail(error.response?.data?.detail) || "Unable to update QR order");
    } finally {
      qrOrderBusyRef.current.delete(orderId);
    }
  };

  const addSnackToSession = async (sessionId, snackId, qty) => {
    if (!canAddSnacks) return;
    try {
      await api.post(`/sessions/${sessionId}/snacks`, {
        snack_id: snackId,
        quantity: qty,
      });

      toast.success("Snack added");

      await Promise.all([load(), loadSnacks()]); // Refresh session and snack stock

      // DON'T close the popup
      // setAddSnack(null);
    } catch (e) {
      toast.error(formatApiErrorDetail(e.response?.data?.detail));
    }
  };

  const removeSnack = async (sessionId, idx, snackItem) => {
    if (!canRemoveSnacks || removingSnack) return;
    const removalKey = `${sessionId}:${idx}`;
    const removedSnackId = snackItem?.snack_id;
    const removedSnackName = snackItem?.name || "Snack";
    setRemovingSnack(removalKey);

    // Keep the row mounted until its exit motion has completed.
    await new Promise((resolve) => setTimeout(resolve, 460));
    try {
      await api.delete(`/sessions/${sessionId}/snacks/${idx}`);
      await Promise.all([load(), loadSnacks()]);
      setRemovingSnack(null);

      // The endpoint removes one unit and restores one unit to stock.
      // Undo adds that same single unit back through the normal stock-safe API.
      toast(`${removedSnackName} removed`, {
        duration: 5000,
        action: {
          label: "Undo",
          onClick: async () => {
            if (!removedSnackId || !canAddSnacks) {
              toast.error("You don't have permission to restore this snack");
              return;
            }
            try {
              await api.post(`/sessions/${sessionId}/snacks`, {
                snack_id: removedSnackId,
                quantity: 1,
              });
              await Promise.all([load(), loadSnacks()]);
              toast.success(`${removedSnackName} restored`);
            } catch (error) {
              toast.error(formatApiErrorDetail(error.response?.data?.detail) || "Unable to undo snack removal");
            }
          },
        },
      });
    } catch (e) {
      toast.error(formatApiErrorDetail(e.response?.data?.detail) || "Unable to remove snack");
    } finally {
      setRemovingSnack(null);
    }
  };

  const handlePauseResume = async (session) => {
    if (session.is_paused ? !canResume : !canPause) return;
    try {
      // Frame tracking applies only to traditional elapsed-time sessions.
      // Membership, Pool, PS5, and timed sessions can pause/resume directly.
      const doesNotRequireFrames =
        session.billing_type === "membership" ||
        session.game_type === "pool" ||
        session.game_type === "ps5" ||
        session.game_timer_enabled;

      if (!session.current_frame && !doesNotRequireFrames) {
        toast.error("Please start a frame first.");
        return;
      }

      if (session.is_paused) {
        await api.post(`/sessions/${session.id}/resume`);
        toast.success("Session resumed");
      } else {
        await api.post(`/sessions/${session.id}/pause`);
        toast.success("Session paused");
      }

      const { data } = await api.get("/sessions/active");
      setSessions(data);
    } catch (e) {
      toast.error(formatApiErrorDetail(e.response?.data?.detail));
    }
  };

  const continueTimer = async (session) => {
    if (!canResume) return;
    const gameConfig = session.pricing_snapshot?.game_configs?.[session.game_type] || {};
    const enabledModes = Array.isArray(gameConfig.enabled_modes)
      ? gameConfig.enabled_modes
      : ["time_based", "fixed_duration"];
    if (!enabledModes.includes("time_based")) {
      toast.error("Continue normally is disabled for this game's pricing.");
      return;
    }
    try {
      await api.post(`/sessions/${session.id}/timer/continue`);
      const rateRow = session.pricing_snapshot?.game_configs?.[session.game_type]?.time_based?.players?.[String(session.player_count || (session.game_type === "ps5" ? 1 : 2))] || {};
      const rateLabel = rateRow.billing_unit === "hour"
        ? `${inr(rateRow.per_hour || 0)}/hour`
        : `${inr(rateRow.per_minute || 0)}/minute`; 
      toast.success(`Count-up timer started · ${rateLabel}`);
      dismissedTimerPromptIdsRef.current.add(session.id);
      setTimerPromptTargets((current) => current.filter((x) => x.id !== session.id));
      await load();
    } catch (e) {
      toast.error(formatApiErrorDetail(e.response?.data?.detail));
    }
  };

  const extendTimer = async (session, durationMinutes) => {
    if (!canExtend) return;
    try {
      await api.post(`/sessions/${session.id}/timer/extend`, { duration_minutes: durationMinutes });

      // Invalidate the previous segment's visible warning immediately.
      const previousTimerBlockId = [...(session.game_billing_segments || [])]
        .reverse()
        .find((segment) => segment.kind === "fixed")?.id;
      window.dispatchEvent(new CustomEvent("sadda:timer-segment-extended", {
        detail: { sessionId: session.id, previousTimerBlockId },
      }));

      toast.success(`${durationMinutes}-minute timer started`);
      dismissedTimerPromptIdsRef.current.add(session.id);
      setTimerPromptTargets((current) => current.filter((x) => x.id !== session.id));
      await load();
    } catch (e) {
      toast.error(formatApiErrorDetail(e.response?.data?.detail));
    }
  };

  const endExpiredTimer = async (session) => {
    if (!canEnd) return;
    dismissedTimerPromptIdsRef.current.add(session.id);
    setTimerPromptTargets((current) => current.filter((x) => x.id !== session.id));
    await openEndModal(session);
  };

  const openPlayerCountEditor = (session) => {
    setPlayerCountTarget(session);
    setNewPlayerCount(Number(session.player_count || (session.game_type === "ps5" ? 1 : 2)));
  };

  const savePlayerCount = async () => {
    if (!playerCountTarget) return;
    try {
      await api.post(`/sessions/${playerCountTarget.id}/player-count`, {
        player_count: Number(newPlayerCount),
      });
      toast.success("Player count and session pricing updated.");
      setPlayerCountTarget(null);
      await load();
    } catch (e) {
      toast.error(formatApiErrorDetail(e.response?.data?.detail));
    }
  };

  const clearSession = async (sessionId) => {
    if (!can("sessions_clear")) return;
    try {
      await api.delete(`/sessions/${sessionId}`);

      toast.success("Session cleared");

      setClearSessionTarget(null);

      await load();
    } catch (e) {
      toast.error(formatApiErrorDetail(e.response?.data?.detail));
    }
  };

  const openEndModal = async (session) => {
    if (!canEnd) return;
    try {
      // Remember whether BILLING caused the pause.
      // If the session was already paused because the frame ended
      // or because the user manually paused it, we must NOT resume
      // it when billing is cancelled.
      const billingCausedPause = !session.is_paused;

      if (billingCausedPause) {
        await api.post(`/sessions/${session.id}/pause?reason=BILLING`);
      }

      await load();

      const refreshed = (await api.get("/sessions/active")).data.find(
        (x) => x.id === session.id,
      );

      if (!refreshed) {
        throw new Error("Session not found");
      }

      // Remember whether this billing modal is responsible
      // for pausing the session.
      setBillingResumeSessionId(billingCausedPause ? session.id : null);

      // Preserve the current frame's existing information.
      // We are NOT ending the frame here.
      const currentFrame = refreshed.current_frame || {};

      const { data } = await api.post(
        `/sessions/${session.id}/finalize-preview`,
        {
          player_a: currentFrame.player_a || "",
          player_b: currentFrame.player_b || "",
          winner: currentFrame.winner || "",
          paid_by: currentFrame.paid_by || "",
          notes: currentFrame.notes || "",
        },
      );

      setBillingSessionId(session.id);

      setEndModal({
        session: data,
        snapshot: data.freeze_snapshot,
      });
    } catch (e) {
      console.error(e);

      toast.error(
        e.response?.data?.detail || e.message || "Unable to open billing",
      );
    }
  };
  const endSession = async (
    sessionId,
    discount,
    taxPercent,
    paymentsList,
    paymentNotes,
    snapshot,
    creditDetails,
  ) => {
    if (!canEnd) return;
    try {
      let data;
      if (creditDetails) {
        const response = await api.post(`/sessions/${sessionId}/end-to-credit`, {
          customer_id: creditDetails.customer.id,
          discount: Number(discount || 0),
          tax_percent: Number(taxPercent || 0),
          payment_received: Number(creditDetails.paymentReceived || 0),
          payment_method: creditDetails.paymentMethod || "cash",
          payment_notes: paymentNotes || "",
          freeze_snapshot: snapshot || null,
          idempotency_key: creditDetails.idempotencyKey,
        });
        data = response.data;
        toast.success(`Credit updated for ${creditDetails.customer.name}`);
        if (Number(creditDetails.paymentReceived || 0) > 0) {
          toast.success(`Payment received: ${inr(creditDetails.paymentReceived)}`);
        }
        setBillingSessionId(null);
        setEndModal(null);
        setBillingResumeSessionId(null);
        await load();
        navigate(`/bill/${sessionId}`, { state: { autoDownload: true } });
        return;
      }

      const payments = paymentsList || [{ method: "cash", amount: 0 }];
      const response = await api.post(`/sessions/${sessionId}/end`, {
        discount: Number(discount || 0),
        tax_percent: Number(taxPercent || 0),
        payments,
        payment_method: payments[0]?.method || "cash",
        payment_notes: paymentNotes || "",
        freeze_snapshot: snapshot || null,
      });
      data = response.data;
      toast.success(`Session ended. Bill ${data.invoice_no}`);
      setBillingSessionId(null);
      setEndModal(null);
      await load();
      navigate(`/bill/${data.id}`, { state: { autoDownload: true } });
    } catch (e) {
      toast.error(formatApiErrorDetail(e.response?.data?.detail));
    }
  };

  const startFrame = async (sessionId) => {
    try {
      await api.post(`/sessions/${sessionId}/frames/start`, {
        player_a: "",
        player_b: "",
      });

      toast.success("Frame started");
      await load();
    } catch (e) {
      toast.error(formatApiErrorDetail(e.response?.data?.detail));
    }
  };
  const endFrame = async (
    sessionId,
    playerA,
    playerB,
    winner,
    paidBy,
    notes,
  ) => {
    try {
      await api.post(`/sessions/${sessionId}/frames/end`, {
        player_a: playerA,
        player_b: playerB,
        winner,
        paid_by: paidBy,
        notes: notes || "",
      });

      toast.success("Frame recorded");

      await load();
    } catch (e) {
      toast.error(formatApiErrorDetail(e.response?.data?.detail));
      throw e;
    }
  };

  return (
    <>
      <style>{`
        @keyframes snackSlideIn {
          0% {
            opacity: 0;
            transform: translate3d(18px, 0, 0) scale(.985);
            max-height: 0;
            margin-top: 0;
            margin-bottom: 0;
            padding-top: 0;
            padding-bottom: 0;
            border-color: transparent;
          }
          65% {
            opacity: .92;
            transform: translate3d(-1px, 0, 0) scale(1.002);
          }
          100% {
            opacity: 1;
            transform: translate3d(0, 0, 0) scale(1);
            max-height: 76px;
          }
        }
        @keyframes snackSlideOut {
          0% {
            opacity: 1;
            transform: translate3d(0, 0, 0) scale(1);
            max-height: 76px;
            margin-top: 0;
            margin-bottom: 0;
          }
          100% {
            opacity: 0;
            transform: translate3d(18px, 0, 0) scale(.985);
            max-height: 0;
            padding-top: 0;
            padding-bottom: 0;
            margin-top: 0;
            margin-bottom: 0;
            border-width: 0;
          }
        }
        @keyframes snackEmptyIn {
          from { opacity: 0; transform: translate3d(0, 5px, 0); }
          to { opacity: 1; transform: translate3d(0, 0, 0); }
        }
        .snack-list { overflow-x: hidden; }
        .snack-row-enter {
          will-change: transform, opacity, max-height;
          animation: snackSlideIn 520ms cubic-bezier(.22, 1, .36, 1) both;
        }
        .snack-row-exit {
          overflow: hidden;
          pointer-events: none;
          will-change: transform, opacity, max-height;
          animation: snackSlideOut 460ms cubic-bezier(.4, 0, .2, 1) both;
        }
        .snack-empty { animation: snackEmptyIn 380ms cubic-bezier(.22, 1, .36, 1) both; }
        @media (prefers-reduced-motion: reduce) {
          .snack-row-enter, .snack-row-exit, .snack-empty { animation-duration: 1ms; }
        }
      `}</style>
      <div className="space-y-6" data-testid="sessions-page">
      <div>
        <div className="text-xs uppercase tracking-[0.25em] text-green-500 font-bold mb-2">
          Live Floor
        </div>
        <h1 className="text-3xl sm:text-4xl font-bold tracking-tight">
          Active Sessions
        </h1>
        <p className="text-gray-400 mt-2 text-sm">
          {sessions.length} session{sessions.length !== 1 && "s"} running right
          now.
        </p>
      </div>

      {sessions.length === 0 && (
        <div className="bg-[#141414] border border-dashed border-[#262626] rounded-2xl p-12 text-center">
          <Clock className="w-10 h-10 mx-auto text-gray-600" />
          <p className="text-gray-400 mt-4">
            No active sessions. Start one from the Tables page.
          </p>
          <button
            onClick={() => navigate("/tables")}
            className="mt-5 h-11 px-5 rounded-xl bg-green-700 hover:bg-green-800 text-white font-semibold"
            data-testid="goto-tables-btn"
          >
            Go to Tables
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 items-start gap-6">
        {sessions.map((s) => {
          const e = computeBill(
            s.rate_used,
            s.frames || [],
            s.current_frame,
            s.is_paused,
            s.pause_started_at,
          );
          const rawTableAmount = s.billing_type === "membership" ? 0 : (s.game_timer_enabled ? Number(s.table_amount || 0) : e.tableAmount);
          const happyHourDiscount = getHappyHourDiscount(s, rawTableAmount);
          const tableAmount = Math.max(0, rawTableAmount - happyHourDiscount);
          const timerDisplay = s.game_timer_enabled ? formatGameTimer(s) : e.display;
          const timerColor = countdownColor(s);
          const snacksAmount = (s.snacks || []).reduce(
            (total, item) =>
              total +
              Number(
                item.subtotal ??
                  Number(item.price || 0) * Number(item.quantity || 0),
              ),
            0,
          );
          const bill = tableAmount + snacksAmount;
          const sessionTimerPromptTarget = timerPromptTargets.find((x) => x.id === s.id);
          const membershipRemaining = membershipRemainingSeconds(s);
          return (
            <div
              key={s.id}
              data-testid={`active-session-${s.table_number}`}
              className={`relative flex w-full min-w-0 flex-col bg-[#141414] border ${timerColor?.border || "border-amber-500/30"} rounded-2xl overflow-hidden ${timerColor?.shadow || "shadow-[0_0_30px_rgba(245,158,11,0.05)]"}`}
            >
              <div className={`p-6 border-b border-[#262626] flex items-center justify-between gap-4 flex-wrap bg-gradient-to-r ${timerColor?.header || "from-amber-500/5"} to-transparent`}>
                <div>
                  <div className="text-xs uppercase tracking-[0.2em] text-amber-400 font-bold flex items-center gap-2">
                    <span className="w-2 h-2 rounded-full bg-amber-400 pulse-dot inline-block" />{" "}
                    LIVE
                  </div>
                  <div className="text-2xl font-bold mt-1">
                    {String(s.game_type || "").trim().toLowerCase() === "ps5"
                      ? s.table_number
                      : `Table ${s.table_number}`}
                    {String(s.game_type || "").trim().toLowerCase() !== "ps5" &&
                      s.table?.table_name &&
                      s.table.table_name !== s.table_number && (
                        <span className="text-gray-500 text-base font-normal">
                          · {s.table.table_name}
                        </span>
                      )}
                  </div>
                  <div className="text-sm text-gray-400 mt-1">
                    {s.customer_name || "Walk-in"} · {s.billing_type === "membership" ? `${s.membership_state?.plan || "Membership"} · ${s.membership_state?.member_name || "Member"}` : s.game_timer_enabled ? `${(s.game_type || "snooker").replaceAll("_", " ")} · ${s.player_count ? `${s.player_count} players` : "Package"}${s.rd_selected ? " · R.D." : ""}` : `@${inr(s.rate_used)}/hr`}
                  </div>
                  <div className="mt-2 flex items-center gap-1.5 text-base text-gray-500" data-testid={`session-started-at-${s.table_number}`}>
                    <Clock className="w-3.5 h-3.5 shrink-0" />
                    <span>Session started at {s.start_time && Number.isFinite(new Date(s.start_time).getTime())
                      ? new Date(s.start_time).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hour12: true })
                      : "—"}</span>
                  </div>
                </div>
                <div className="text-right">
                  <div className="text-xs uppercase tracking-wider text-gray-500">
                    {s.billing_type === "membership" ? "Daily time left" : s.game_timer_enabled ? (s.timer_mode === "countdown" ? "Time remaining" : s.timer_mode === "awaiting_decision" ? "Timer finished" : "Elapsed time") : "Elapsed"}
                  </div>
                  <div className={`text-3xl font-mono font-bold ${timerColor?.text || "text-amber-300"}`}>
                    {s.billing_type === "membership" ? `${String(Math.floor(membershipRemaining / 60)).padStart(2, "0")}:${String(membershipRemaining % 60).padStart(2, "0")}` : timerDisplay}
                  </div>
                </div>
              </div>
              {s.session_pin && (
                <div className="mx-6 mt-4 flex items-center justify-between gap-3 rounded-xl border border-green-700/40 bg-green-700/10 px-3 py-2">
                  <div><div className="text-[10px] uppercase tracking-wider text-green-300/80 font-bold">Customer QR PIN</div><div className="text-xl font-mono font-bold tracking-[0.25em] text-green-300">{s.session_pin}</div></div>
                  <button type="button" onClick={() => navigator.clipboard?.writeText(s.session_pin).then(() => toast.success("Session PIN copied")).catch(() => toast.error("Could not copy PIN"))} className="h-9 px-3 rounded-lg border border-green-700/40 text-xs font-semibold text-green-200 hover:bg-green-700/20">Copy PIN</button>
                </div>
              )}
              {s.happy_hour && (
                <div className="px-6 pt-3 text-xs font-semibold text-green-400">
                  {s.happy_hour.name || "Happy Hours"} · {s.happy_hour.pricing_mode === "flat" ? `₹${s.happy_hour.discount_amount} off table charges` : s.happy_hour.pricing_mode === "fixed_price" ? "Fixed promotional price for the complete session" : `${s.happy_hour.discount_percent}% off table charges`} · Saving {inr(happyHourDiscount)}
                </div>
              )}
              {s.game_timer_enabled && (() => {
                const pool30 = s.pricing_snapshot?.pool?.package_30;
                const pool60 = s.pricing_snapshot?.pool?.package_60;
                const extraRate = s.pricing_snapshot?.[s.game_type]?.extra_minute;
                const rdRate = s.rd_amount ?? s.pricing_snapshot?.rd_price;
                const hasPoolPricing = pool30 != null || pool60 != null;
                const hasExtraPricing = extraRate != null;
                const hasRdPricing = s.rd_selected && rdRate != null;
                if (s.game_type === "pool" && !hasPoolPricing) return null;
                if (s.game_type !== "pool" && !hasExtraPricing && !hasRdPricing) return null;
                return (
                  <div className="px-6 pt-3 text-xs text-gray-400">
                    {s.game_type === "pool"
                      ? `Pool fixed packages${pool30 != null ? ` · 30 min ₹${pool30}` : ""}${pool60 != null ? ` · 60 min ₹${pool60}` : ""}`
                      : `${hasExtraPricing ? `₹${extraRate}/min after each initial 30-minute block` : ""}${hasRdPricing ? `${hasExtraPricing ? " · " : ""}R.D. ₹${rdRate} included once` : s.rd_selected ? "" : " · R.D. not selected"}`}
                  </div>
                );
              })()}
              {s.billing_type === "membership" && (
                <div className="px-6 pt-4 text-sm text-gray-300">
                  <span className="text-green-400 font-semibold">Membership play</span>
                  <span className="mx-2">·</span>
                  {Math.floor((s.membership_state?.used_seconds_today || 0) / 60)} min used of {s.membership_state?.daily_minutes || 0} min today
                  <span className="mx-2">·</span>
                  Expires {s.membership_state?.expires_at ? new Date(s.membership_state.expires_at).toLocaleDateString("en-IN") : "—"}
                </div>
              )}
              <div className="p-6 grid grid-cols-3 gap-3">
                <Stat label={s.game_type === "ps5" ? "PS5" : "Table"} value={inr(tableAmount)} />
                <Stat label="Snacks" value={inr(snacksAmount)} />
                <Stat label="Est. Bill" value={inr(bill)} accent="green" />
              </div>
              {/* Timed packages, Pool, and PS5 sessions do not use frame tracking. */}
              {!s.game_timer_enabled &&
                s.game_type !== "pool" &&
                s.game_type !== "ps5" && (
                  <div className="px-6 pb-4">
                    <FramesSection
                      session={s}
                      onOpenEndFrame={async (session, isBilling) => {
                        try {
                          setBillingMode(isBilling);

                          // Keep the existing frame pause / billing flow for
                          // traditional elapsed-time Snooker sessions.
                          if (
                            !isBilling &&
                            session.current_frame &&
                            !session.is_paused
                          ) {
                            await api.post(
                              `/sessions/${session.id}/pause?reason=FRAME_END`,
                            );

                            setFrameEndPausedSessionId(session.id);
                          }

                          await load();

                          const refreshed = (
                            await api.get("/sessions/active")
                          ).data.find((x) => x.id === session.id);

                          if (!refreshed) {
                            throw new Error("Session not found");
                          }

                          setFrameModalSession(refreshed);
                        } catch (e) {
                          toast.error(
                            formatApiErrorDetail(e.response?.data?.detail),
                          );
                        }
                      }}
                      onStartFrame={(session) => startFrame(session.id)}
                    />
                  </div>
                )}
              <div className="px-6 pb-4">
                <div className="text-xs uppercase tracking-wider text-gray-500 font-bold mb-2">
                  Snacks ({s.snacks?.length || 0})
                </div>
                <div className="snack-list space-y-1.5 h-auto max-h-44 overflow-y-auto overscroll-contain">
                  {(!s.snacks || s.snacks.length === 0) && (
                    <div key="empty-snacks" className="snack-empty text-sm text-gray-600 italic">
                      No snacks added.
                    </div>
                  )}
                  {s.snacks?.map((it, i) => {
                    const isRemoving = removingSnack === `${s.id}:${i}`;
                    return (
                      <div
                        key={it.snack_id || `${it.name}-${i}`}
                        className={`snack-row flex items-center justify-between text-sm p-2 rounded-lg bg-[#0f0f0f] border border-[#1c1c1c] ${isRemoving ? "snack-row-exit" : "snack-row-enter"}`}
                      >
                        <span>
                          {it.name}{" "}
                          <span className="text-gray-500">× {it.quantity}</span>
                        </span>
                        <div className="flex items-center gap-3">
                          <span className="font-mono">{inr(it.subtotal)}</span>
                          {canRemoveSnacks && <button
                            onClick={() => removeSnack(s.id, i, it)}
                            disabled={Boolean(removingSnack)}
                            className="text-gray-500 hover:text-red-400 disabled:opacity-40"
                            data-testid={`remove-snack-${i}`}
                            aria-label={`Remove ${it.name}`}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
              <div className="mt-auto p-6 pt-2 flex gap-3 flex-wrap">
                {can("sessions_start") && ["snooker", "mini_snooker", "pool", "ps5"].includes(s.game_type) && <button
                  onClick={() => openPlayerCountEditor(s)}
                  data-testid={`edit-players-${s.table_number}`}
                  className="flex-1 h-11 rounded-xl bg-blue-500/10 hover:bg-blue-500/20 border border-blue-500/30 text-blue-200 font-semibold flex items-center justify-center gap-2"
                >
                  Edit Players
                </button>}
                {canAddSnacks && <button
                  onClick={() => setAddSnack(s)}
                  data-testid={`add-snack-${s.table_number}`}
                  className="flex-1 h-11 rounded-xl bg-[#1c1c1c] hover:bg-[#262626] border border-[#262626] text-white font-semibold flex items-center justify-center gap-2"
                >
                  <Plus className="w-4 h-4" />
                  Add Snack
                </button>}

                {((s.is_paused && canResume) || (!s.is_paused && canPause)) && <button
                  onClick={() => handlePauseResume(s)}
                  data-testid={`pause-session-${s.table_number}`}
                  className="flex-1 h-11 rounded-xl bg-amber-500/10 hover:bg-amber-500/20 border border-amber-500/40 text-amber-300 font-semibold flex items-center justify-center gap-2"
                >
                  {s.is_paused ? (
                    <>
                      <RotateCw className="w-4 h-4" />
                      Resume
                    </>
                  ) : (
                    <>
                      <Pause className="w-4 h-4" />
                      {s.game_timer_enabled || s.current_frame || s.billing_type === "membership" || s.game_type === "pool" || s.game_type === "ps5" ? "Pause" : "Start Frame First"}
                    </>
                  )}
                </button>}

                {can("sessions_clear") && (
                  <button
                    onClick={() => setClearSessionTarget(s)}
                    data-testid={`clear-session-${s.table_number}`}
                    className="flex-1 h-11 rounded-xl bg-gray-500/10 hover:bg-gray-500/20 border border-gray-500/30 text-gray-300 hover:text-white font-semibold flex items-center justify-center gap-2"
                  >
                    <Trash2 className="w-4 h-4" />
                    Clear
                  </button>
                )}

                {canEnd && <button
                  onClick={async () => {
                    try {
                      await openEndModal(s);
                    } catch (e) {
                      toast.error(
                        formatApiErrorDetail(e.response?.data?.detail),
                      );
                    }
                  }}
                  data-testid={`end-session-${s.table_number}`}
                  className="flex-1 h-11 rounded-xl bg-red-900/40 hover:bg-red-900/60 border border-red-800 text-red-100 font-semibold flex items-center justify-center gap-2"
                >
                  <Square className="w-4 h-4" />
                  End & Bill
                </button>}
              </div>

              {!endModal && !billingSessionId && sessionTimerPromptTarget && (canExtend || canResume || canEnd) && (
                <div className="absolute inset-0 z-[75] bg-black/65 backdrop-blur-sm flex items-center justify-center p-4">
                  <div className="w-full max-w-md rounded-2xl border border-amber-500/40 bg-[#141414] p-6 space-y-4 shadow-2xl">
                    <div className="text-xs uppercase tracking-[0.2em] text-amber-400 font-bold">Timer completed</div>
                    <h3 className="text-xl font-bold">{sessionTimerPromptTarget.game_type === "ps5" ? sessionTimerPromptTarget.table_number : `Table ${sessionTimerPromptTarget.table_number}`} · Continue playing?</h3>
                    <p className="text-sm text-gray-300">
                      The selected time has ended. Billing for this block is frozen. Ask the customer whether they want to stop or continue.
                    </p>
                    {canExtend && (() => {
                      const game = sessionTimerPromptTarget.game_type;
                      const playerCount = Number(sessionTimerPromptTarget.player_count || (game === "ps5" ? 1 : 2));
                      const pricing = sessionTimerPromptTarget.pricing_snapshot || {};
                      const fixed = pricing.game_configs?.[game]?.fixed_duration || {};
                      const configured = fixed.durations;
                      const fallback = game === "ps5" ? [30, 60, 90, 120] : [30, 60];
                      const durations = (Array.isArray(configured) && configured.length ? configured : fallback)
                        .map(Number).filter((value) => Number.isInteger(value) && value > 0).sort((a, b) => a - b);
                      const fixedPrice = (minutes) => {
                        const matrixPrice = fixed.prices?.[String(playerCount)]?.[String(minutes)];
                        if (matrixPrice !== undefined && matrixPrice !== null) return Number(matrixPrice);
                        if (game === "ps5") {
                          const legacy = pricing.ps5 || {};
                          const half = Number(legacy.package_30?.[String(playerCount)] || 0);
                          const hour = Number(legacy.package_60?.[String(playerCount)] || 0);
                          return Math.floor(minutes / 60) * hour + (minutes % 60 === 30 ? half : 0);
                        }
                        if (game === "pool") return minutes === 60 ? Number(pricing.pool?.package_60 || 0) : Number(pricing.pool?.package_30 || 0);
                        return null;
                      };
                      return <div className="grid grid-cols-2 gap-3">
                        {durations.map((minutes) => <button key={minutes} onClick={() => extendTimer(sessionTimerPromptTarget, minutes)} className="min-h-11 rounded-xl bg-green-700 hover:bg-green-800 text-white font-semibold px-2 py-2">
                          <span className="block">Add {minutes >= 60 && minutes % 60 === 0 ? `${minutes / 60} ${minutes === 60 ? "hour" : "hours"}` : `${minutes} min`}</span>
                          {fixedPrice(minutes) !== null && <span className="block text-xs text-green-100/80">{inr(fixedPrice(minutes))}</span>}
                        </button>)}
                      </div>;
                    })()}
                    {canResume && (() => {
                      const gameConfig = sessionTimerPromptTarget.pricing_snapshot?.game_configs?.[sessionTimerPromptTarget.game_type] || {};
                      // enabled_modes is the authoritative per-game pricing toggle.
                      // Older snapshots without it retain the previous behaviour.
                      const enabledModes = Array.isArray(gameConfig.enabled_modes)
                        ? gameConfig.enabled_modes
                        : ["time_based", "fixed_duration"];
                      if (!enabledModes.includes("time_based")) return null;
                      return (
                      <button onClick={() => continueTimer(sessionTimerPromptTarget)} className="w-full h-11 rounded-xl border border-amber-500/40 bg-amber-500/10 text-amber-200 font-semibold">
                        Continue normally · {(() => {
                          const row = sessionTimerPromptTarget.pricing_snapshot?.game_configs?.[sessionTimerPromptTarget.game_type]?.time_based?.players?.[String(sessionTimerPromptTarget.player_count || (sessionTimerPromptTarget.game_type === "ps5" ? 1 : 2))] || {};
                          return row.billing_unit === "hour" ? `${inr(row.per_hour || 0)}/hour` : `${inr(row.per_minute || 0)}/minute`;
                        })()}
                      </button>
                      );
                    })()}
                    {canEnd && <button onClick={() => endExpiredTimer(sessionTimerPromptTarget)} className="w-full h-11 rounded-xl bg-red-900/50 hover:bg-red-900/70 border border-red-800 text-red-100 font-semibold">
                      Stop and generate bill
                    </button>}
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>


      {playerCountTarget && (
        <Modal title={`Edit players · ${playerCountTarget.game_type === "ps5" ? playerCountTarget.table_number : `Table ${playerCountTarget.table_number}`}`} onClose={() => setPlayerCountTarget(null)}>
          <div className="p-5 space-y-4">
            <p className="text-sm text-gray-400">
              Completed time keeps its original price. The new player rate applies from the moment you save.
            </p>
            <div>
              <label className="block text-xs uppercase tracking-wider text-gray-400 font-semibold mb-2">Player count</label>
              <select
                value={newPlayerCount}
                onChange={(e) => setNewPlayerCount(Number(e.target.value))}
                className="w-full h-12 rounded-xl bg-[#0f0f0f] border border-[#303030] px-3 text-white"
              >
                {(
                  playerCountTarget.game_type === "ps5"
                    ? [1, 2, 3, 4]
                    : Object.keys(playerCountTarget.pricing_snapshot?.game_configs?.[playerCountTarget.game_type]?.time_based?.players || {})
                        .map(Number).filter(Number.isInteger).sort((a, b) => a - b)
                ).map((count) => (
                  <option key={count} value={count}>{count} {count === 1 ? "player" : "players"}</option>
                ))}
              </select>
            </div>
            <div className="flex gap-3 pt-2">
              <button type="button" onClick={() => setPlayerCountTarget(null)} className="flex-1 h-11 rounded-xl border border-[#303030] bg-[#1a1a1a] text-gray-300 font-semibold">Cancel</button>
              <button type="button" onClick={savePlayerCount} disabled={Number(newPlayerCount) === Number(playerCountTarget.player_count || (playerCountTarget.game_type === "ps5" ? 1 : 2))} className="flex-1 h-11 rounded-xl bg-green-700 hover:bg-green-800 disabled:opacity-40 disabled:cursor-not-allowed text-white font-semibold">Save changes</button>
            </div>
          </div>
        </Modal>
      )}

      {exhaustionTarget && (canResume || canEnd) && (
        <div className="fixed inset-0 z-[70] bg-black/80 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl border border-amber-500/40 bg-[#141414] p-6 space-y-4">
            <h3 className="text-xl font-bold text-amber-300">
              {exhaustionTarget.membership_state?.is_expired
                ? "Membership expired"
                : Number(exhaustionTarget.membership_state?.remaining_total_seconds || 0) <= 0
                  ? "Membership credits finished"
                  : "Daily membership time finished"}
            </h3>
            <p className="text-sm text-gray-300">
              {exhaustionTarget.membership_state?.member_name || exhaustionTarget.customer_name || "Member"}'s PS5 membership allowance is exhausted on {exhaustionTarget.table_number}. The session is paused. Choose a paid PS5 time block or stop and close.
            </p>
            <div className="flex gap-3">
              {canResume && exhaustionTarget.game_type === "ps5" && !exhaustionTarget.membership_state?.is_expired && Number(exhaustionTarget.membership_state?.remaining_total_seconds || 0) > 0 && <>
                <select
                  value={exhaustionDuration}
                  onChange={(e) => setExhaustionDuration(Number(e.target.value))}
                  className="h-11 rounded-xl bg-[#222] border border-[#444] px-3 text-white"
                  aria-label="Paid PS5 time"
                >
                  {[30, 60, 90, 120].map((minutes) => <option key={minutes} value={minutes}>{minutes} min</option>)}
                </select>
                <button
                  className="flex-1 h-11 rounded-xl bg-green-700 hover:bg-green-800 text-white font-semibold"
                  onClick={async () => {
                    try {
                      dismissedExhaustionIdRef.current = exhaustionTarget.id;
                      await api.post(`/sessions/${exhaustionTarget.id}/continue-normal`, {
                        duration_minutes: exhaustionDuration
                      });
                      toast.success(`${exhaustionDuration} minutes of paid PS5 time started.`);
                      setExhaustionTarget(null);
                      await load();
                    } catch (e) {
                      toast.error(formatApiErrorDetail(e.response?.data?.detail));
                    }
                  }}
                >Continue with paid PS5 time</button>
              </>}
              {canEnd && <button
                className="flex-1 h-11 rounded-xl border border-[#444] bg-[#222] text-white font-semibold"
                onClick={async () => {
                  const target = exhaustionTarget;
                  dismissedExhaustionIdRef.current = target.id;
                  setExhaustionTarget(null);
                  try { await openEndModal(target); }
                  catch (e) { toast.error(formatApiErrorDetail(e.response?.data?.detail)); }
                }}
              >Stop and close</button>}
            </div>
          </div>
        </div>
      )}

      {addSnack && canAddSnacks && (
        <Modal
          title={`Add snack · ${addSnack.game_type === "ps5" ? addSnack.table_number : `Table ${addSnack.table_number}`}`}
          onClose={() => setAddSnack(null)}
        >
          <SnackPicker
            snacks={snacks}
            onPick={(snack, qty) =>
              addSnackToSession(addSnack.id, snack.id, qty)
            }
          />
        </Modal>
      )}

      {frameModalSession && (
        <EndFrameModal
          current={frameModalSession.current_frame}
          onClose={async () => {
            try {
              // Resume if End Frame temporarily paused the session
              if (
                frameEndPausedSessionId &&
                frameEndPausedSessionId === frameModalSession?.id
              ) {
                await api.post(`/sessions/${frameEndPausedSessionId}/resume`);
              }

              // Resume if billing itself caused the pause
              if (
                billingResumeSessionId &&
                billingResumeSessionId === frameModalSession?.id
              ) {
                await api.post(`/sessions/${billingResumeSessionId}/resume`);
              }
            } catch (e) {
              console.error(e);
            }

            setFrameEndPausedSessionId(null);
            setBillingResumeSessionId(null);
            setFrameModalSession(null);
            setBillingMode(false);

            await load();
          }}
          onEnd={async (playerA, playerB, winner, paidBy, notes) => {
            // Normal End Frame
            if (!billingMode) {
              await endFrame(
                frameModalSession.id,
                playerA,
                playerB,
                winner,
                paidBy,
                notes,
              );

              setFrameEndPausedSessionId(null);
              setFrameModalSession(null);
              setBillingMode(false);

              return;
            }

            // End & Bill flow
            const session = frameModalSession;

            const frameData = {
              playerA,
              playerB,
              winner,
              paidBy,
              notes,
            };

            setPendingFrame(frameData);

            await openEndModal(session, true, frameData);

            setFrameModalSession(null);
          }}
        />
      )}

      {qrOrderAlert && (
        <div className="fixed inset-0 z-[95] bg-black/75 backdrop-blur-md flex items-center justify-center p-4 sm:p-6">
          <div className="w-full max-w-lg max-h-[min(82vh,680px)] overflow-y-auto rounded-2xl border border-green-500/35 bg-[#151915] shadow-[0_24px_90px_rgba(0,0,0,0.65)]">
            <div className="sticky top-0 z-10 flex items-start justify-between gap-4 border-b border-[#29332c] bg-[#151915]/95 backdrop-blur px-5 py-4 rounded-t-2xl">
              <div className="min-w-0">
                <div className="text-[10px] uppercase tracking-[0.2em] font-bold text-green-400">QR food order · {qrOrderAlert.reminderCount === 0 ? "New order" : `Reminder ${qrOrderAlert.reminderCount} of 3`}</div>
                <h3 className="text-lg sm:text-xl font-bold text-white mt-1">Table {qrOrderAlert.table_number} · {qrOrderAlert.table_name}</h3>
                <p className="text-xs text-gray-400 mt-1">{qrOrderAlert.customer_name || "Walk-in customer"}</p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <button type="button" onClick={() => { setQrOrderMinimized((items) => items.some((item) => item.id === qrOrderAlert.id) ? items : [...items, qrOrderAlert]); setQrOrderAlert(null); }} aria-label="Minimize notification" title="Minimize" className="h-9 w-9 rounded-lg border border-[#343a34] text-gray-300 hover:text-white hover:bg-white/5 text-lg">−</button>
                <button type="button" onClick={() => setQrOrderAlert(null)} aria-label="Dismiss notification" title="Dismiss" className="h-9 w-9 rounded-lg border border-[#343a34] text-gray-400 hover:text-white hover:bg-white/5 text-lg">×</button>
              </div>
            </div>
            <div className="p-5 space-y-4">
              <div className="rounded-xl bg-[#0c100d] border border-[#29332c] divide-y divide-[#252d27]">
                {(qrOrderAlert.items || []).map((item, index) => (
                  <div key={`${item.snack_id || item.name}-${index}`} className="flex items-center justify-between gap-3 px-3 py-3 text-sm">
                    <span className="text-gray-200">{item.name} <span className="text-gray-500">× {item.quantity}</span></span>
                    <span className="font-mono text-white">{inr(item.subtotal || 0)}</span>
                  </div>
                ))}
                <div className="flex items-center justify-between px-3 py-3 font-semibold">
                  <span className="text-gray-400 text-sm">Order total</span>
                  <span className="text-green-300 font-mono">{inr(qrOrderAlert.total || 0)}</span>
                </div>
              </div>
              <div className="text-[11px] text-gray-500">If no action is taken, this order will be reminded every 10 seconds, up to 3 reminders.</div>
              <div className="grid grid-cols-2 gap-3">
                <button type="button" onClick={() => decideQrOrder("rejected")} className="h-11 rounded-xl border border-red-500/40 bg-red-500/10 hover:bg-red-500/20 text-red-300 font-semibold">Reject order</button>
                <button type="button" onClick={() => decideQrOrder("accepted")} className="h-11 rounded-xl bg-green-700 hover:bg-green-800 text-white font-semibold">Accept order</button>
              </div>
            </div>
          </div>
        </div>
      )}

      {qrOrderMinimized.length > 0 && (
        <div className="fixed bottom-4 right-4 z-[96] w-[min(360px,calc(100vw-2rem))] space-y-2">
          {qrOrderMinimized.slice(-4).map((order) => (
            <div key={order.id} className="rounded-xl border border-green-500/30 bg-[#151915]/95 shadow-2xl backdrop-blur-md overflow-hidden">
              <button type="button" onClick={() => { setQrOrderMinimized((items) => items.filter((item) => item.id !== order.id)); setQrOrderAlert(order); }} className="w-full flex items-center gap-3 p-3 text-left hover:bg-white/5">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-green-500/10 text-green-300"><Bell className="w-4 h-4" /></span>
                <span className="min-w-0 flex-1"><span className="block text-xs font-bold text-green-300">Pending QR order</span><span className="block truncate text-sm font-semibold text-white">Table {order.table_number} · {order.table_name}</span><span className="block text-[11px] text-gray-400">{(order.items || []).length} item type(s) · {inr(order.total || 0)}</span></span>
                <span className="text-xs text-gray-400">Open</span>
              </button>
              <div className="flex justify-end border-t border-[#29332c] px-3 py-2">
                <button type="button" onClick={() => setQrOrderMinimized((items) => items.filter((item) => item.id !== order.id))} className="text-[11px] text-gray-500 hover:text-white">Hide</button>
              </div>
            </div>
          ))}
          {qrOrderMinimized.length > 4 && <div className="text-right text-[11px] text-gray-400">+{qrOrderMinimized.length - 4} more pending orders</div>}
        </div>
      )}

      {clearSessionTarget && can("sessions_clear") && (
        <Modal
          title="Clear Session?"
          onClose={() => setClearSessionTarget(null)}
        >
          <div className="p-5">
            <p className="text-white font-semibold text-base">
              Clear {clearSessionTarget.game_type === "ps5" ? clearSessionTarget.table_number : `Table ${clearSessionTarget.table_number}`}?
            </p>

            <p className="text-gray-400 text-sm mt-2 leading-6">
              This will permanently delete this active session. No bill will be
              generated and it will not appear in session history.
            </p>

            <p className="text-amber-400 text-sm mt-3">
              Any snacks added to this session will be returned to inventory.
            </p>

            <div className="flex gap-3 mt-6">
              <button
                type="button"
                onClick={() => setClearSessionTarget(null)}
                className="flex-1 h-11 rounded-xl border border-[#303030] bg-[#1a1a1a] hover:bg-[#222] text-gray-300 font-semibold"
              >
                No
              </button>

              <button
                type="button"
                onClick={() => clearSession(clearSessionTarget.id)}
                className="flex-1 h-11 rounded-xl bg-red-900/50 hover:bg-red-900/70 border border-red-800 text-red-100 font-semibold"
              >
                Yes, Clear
              </button>
            </div>
          </div>
        </Modal>
      )}
      {endModal && canEnd && (
        <Modal
          title="End session & generate bill"
          onClose={async () => {
            try {
              if (
                billingResumeSessionId &&
                billingResumeSessionId === billingSessionId
              ) {
                await api.post(`/sessions/${billingSessionId}/resume`);
              }
            } catch (e) {
              console.error(e);
            }

            if (endModal?.session?.game_timer_enabled && endModal.session.timer_mode === "awaiting_decision") {
              dismissedTimerPromptIdsRef.current.delete(billingSessionId);
            }
            setBillingSessionId(null);
            setBillingResumeSessionId(null);
            setEndModal(null);

            await load();
          }}
        >
          <EndForm
            session={endModal.session}
            snapshot={endModal.snapshot}
            onSubmit={(d, t, payments, n, creditDetails) =>
              endSession(
                endModal.session.id,
                d,
                t,
                payments,
                n,
                endModal.snapshot,
                creditDetails || null,
              )
            }
          />
        </Modal>
      )}
      </div>
    </>
  );
}

function FramesSection({ session, onOpenEndFrame, onStartFrame }) {
  const [endOpen, setEndOpen] = useState(false);
  useEffect(() => {
    const handler = (e) => {
      if (e.detail.sessionId === session.id) {
        setEndOpen(true);
      }
    };

    document.addEventListener("open-end-frame", handler);

    return () => {
      document.removeEventListener("open-end-frame", handler);
    };
  }, [session.id]);
  const frames = session.frames || [];
  const current = session.current_frame;

  // Stats
  const wins = {};
  const losses = {};
  const paid = {};
  for (const f of frames) {
    if (f.winner) wins[f.winner] = (wins[f.winner] || 0) + 1;
    if (f.loser) losses[f.loser] = (losses[f.loser] || 0) + 1;
    if (f.paid_by) paid[f.paid_by] = (paid[f.paid_by] || 0) + 1;
  }
  const players = Array.from(
    new Set(
      [
        ...Object.keys(wins),
        ...Object.keys(losses),
        current?.player_a,
        current?.player_b,
      ].filter(Boolean),
    ),
  );

  return (
    <div className="mt-2 p-4 rounded-xl bg-[#0d0d0d] border border-[#262626]">
      <div className="flex items-center justify-between mb-3">
        <div className="text-xs uppercase tracking-wider text-gray-500 font-bold flex items-center gap-2">
          <Trophy className="w-3.5 h-3.5 text-amber-400" /> Frames ·{" "}
          {frames.length} played
        </div>

        {current ? (
          <button
            onClick={() => onOpenEndFrame(session, false)}
            data-testid={`end-frame-${session.table_number}`}
            className="text-xs h-8 px-3 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-semibold flex items-center gap-1"
          >
            <Trophy className="w-3 h-3" />
            End Frame
          </button>
        ) : (
          <button
            onClick={() => onStartFrame(session)}
            data-testid={`start-frame-${session.table_number}`}
            className="text-xs h-8 px-3 rounded-lg bg-green-700 hover:bg-green-800 text-white font-semibold flex items-center gap-1"
          >
            <Flag className="w-3 h-3" />
            Start Frame
          </button>
        )}
      </div>

      {current && (
        <div className="p-3 rounded-lg bg-amber-500/5 border border-amber-500/20 mb-3">
          <div className="text-xs text-amber-300 font-bold uppercase tracking-wider">
            Frame {current.frame_number} · running
          </div>
          <div className="text-sm mt-1 text-gray-300">
            {current.player_a || "Player A"}{" "}
            <span className="text-gray-500 mx-2">vs</span>{" "}
            {current.player_b || "Player B"}
          </div>
        </div>
      )}

      {frames.length > 0 && (
        <div className="space-y-1.5 max-h-40 overflow-y-auto text-xs">
          {frames
            .slice()
            .reverse()
            .map((f) => (
              <div
                key={f.id}
                className="flex items-center justify-between p-2 rounded-lg bg-[#141414] border border-[#1c1c1c]"
              >
                <span className="font-mono text-gray-500 w-8">
                  #{f.frame_number}
                </span>
                <span className="flex-1 text-gray-300 truncate">
                  <Trophy className="w-3 h-3 inline text-amber-400 mr-1" />
                  <b>{f.winner}</b> beat {f.loser}
                </span>
                <span className="text-gray-600 font-mono mr-2">
                  {f.duration_minutes}m
                </span>
                <span className="font-bold text-green-400 font-mono">
                  {inr(f.amount || 0)}
                </span>
              </div>
            ))}
        </div>
      )}

      {players.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-1.5">
          {players.map((p) => (
            <span
              key={p}
              className="text-[10px] px-2 py-1 rounded-full bg-[#141414] border border-[#262626]"
            >
              {p} · <span className="text-green-400">W{wins[p] || 0}</span> ·{" "}
              <span className="text-red-400">L{losses[p] || 0}</span> ·{" "}
              <span className="text-amber-400">Paid {paid[p] || 0}</span>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

function Stat({ label, value, accent }) {
  return (
    <div
      className={`p-3 rounded-xl bg-[#0f0f0f] border ${accent === "green" ? "border-green-700/30" : "border-[#262626]"}`}
    >
      <div className="text-[10px] uppercase tracking-wider text-gray-500 font-bold">
        {label}
      </div>
      <div
        className={`text-lg font-bold font-mono mt-1 ${accent === "green" ? "text-green-400" : "text-white"}`}
      >
        {value}
      </div>
    </div>
  );
}

function Modal({ title, onClose, children }) {
  return (
    <div
      data-testid="session-modal-backdrop"
      className="fixed inset-0 z-[100] bg-black/70 backdrop-blur-sm flex items-end sm:items-center justify-center p-3 sm:p-4"
      onClick={onClose}
    >
      <div
        data-testid="session-modal-content"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg bg-[#141414] border border-[#262626] rounded-2xl flex flex-col max-h-[90vh] overflow-hidden"
      >
        <div className="flex items-center justify-between p-5 border-b border-[#262626] shrink-0">
          <h3 className="text-lg font-bold">{title}</h3>
          <button
            data-testid="session-modal-close"
            onClick={onClose}
            className="w-8 h-8 rounded-lg hover:bg-[#1c1c1c] flex items-center justify-center"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
          {children}
        </div>
      </div>
    </div>
  );
}

function SnackPicker({ snacks, onPick }) {
  const [q, setQ] = useState("");
  const list = useMemo(
    () => snacks.filter((s) => s.name.toLowerCase().includes(q.toLowerCase())),
    [snacks, q],
  );
  const [qty, setQty] = useState({});

  return (
    <div className="flex flex-col h-[60vh]">
      {/* Search */}
      <div className="p-5 pb-4 shrink-0">
        <input
          data-testid="snack-search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search snacks..."
          className="w-full h-11 px-4 rounded-lg bg-[#0f0f0f] border border-[#262626] text-white placeholder-gray-600 focus:outline-none focus:border-green-700"
        />
      </div>

      {/* Scrollable List */}
      <div
        className="flex-1 min-h-0 overflow-y-auto px-5 pb-5 pr-2"
        style={{
          scrollbarWidth: "thin",
          scrollbarGutter: "stable",
        }}
      >
        <div className="space-y-2">
          {list.map((s) => (
            <div
              key={s.id}
              className="flex items-center justify-between p-3 rounded-xl bg-[#0f0f0f] border border-[#1c1c1c]"
            >
              <div>
                <div className="font-semibold text-sm">{s.name}</div>
                <div className="text-xs text-gray-500">
                  {s.category} · {inr(s.price)} · stock {s.stock_quantity}
                </div>
              </div>

              <div className="flex items-center gap-2">
                <input
                  type="number"
                  min="1"
                  defaultValue="1"
                  onChange={(e) =>
                    setQty({
                      ...qty,
                      [s.id]: parseInt(e.target.value) || 1,
                    })
                  }
                  className="w-16 h-10 px-2 rounded-lg bg-[#0a0a0a] border border-[#262626] text-center"
                  data-testid={`qty-${s.name}`}
                />

                <button
                  disabled={s.stock_quantity <= 0}
                  onClick={() => onPick(s, qty[s.id] || 1)}
                  data-testid={`add-${s.name}`}
                  className={`h-10 px-4 rounded-lg text-white text-sm font-semibold transition-colors ${
                    s.stock_quantity <= 0
                      ? "bg-red-700 hover:bg-red-700 cursor-not-allowed"
                      : "bg-green-700 hover:bg-green-800"
                  }`}
                >
                  {s.stock_quantity <= 0 ? "Out of Stock" : "Add"}
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
function formatClock(totalSeconds) {
  const seconds = Math.max(0, Math.floor(totalSeconds || 0));
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const sec = seconds % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
}

function formatGameTimer(session) {
  if (session.timer_mode === "awaiting_decision") return "00:00:00";
  if (session.is_paused) {
    if (session.timer_mode === "countdown") return formatClock(session.timer_remaining_seconds);
    const elapsed = (session.game_billing_segments || []).filter((x) => x.kind === "countup").reduce((sum, x) => sum + Number(x.elapsed_seconds || 0), 0);
    return formatClock(elapsed);
  }
  if (session.timer_mode === "countdown") {
    const elapsed = session.timer_started_at ? (getDisplayNowSince(session.timer_started_at) - new Date(session.timer_started_at).getTime()) / 1000 : 0;
    return formatClock(Math.max(0, Number(session.timer_remaining_seconds || 0) - elapsed));
  }
  if (session.timer_mode === "countup") {
    const segments = session.game_billing_segments || [];
    const elapsed = segments.filter((x) => x.kind === "countup").reduce((sum, x) => {
      const live = x.started_at ? Math.max(0, (getDisplayNowSince(x.started_at) - new Date(x.started_at).getTime()) / 1000) : 0;
      return sum + Number(x.elapsed_seconds || 0) + live;
    }, 0);
    return formatClock(elapsed);
  }
  return "00:00:00";
}

function computeBill(
  rate,
  frames = [],
  currentFrame = null,
  isPaused = false,
  pauseStartedAt = null,
) {
  const now = Date.now();

  // Calculate exact time from completed frames
  let seconds = frames.reduce((total, frame) => {
    if (!frame.start_time || !frame.end_time) {
      return total;
    }

    const start = new Date(frame.start_time).getTime();
    const end = new Date(frame.end_time).getTime();

    const frameSeconds = Math.max(
      0,
      (end - start) / 1000 - Number(frame.paused_seconds || 0),
    );

    return total + frameSeconds;
  }, 0);

  // Add only the currently running frame
  if (currentFrame?.start_time) {
    const frameStart = new Date(currentFrame.start_time).getTime();

    let currentFrameSeconds = Math.max(0, (now - frameStart) / 1000);

    // Subtract pauses during this frame
    currentFrameSeconds -= Number(currentFrame.paused_seconds || 0);

    // If currently paused, stop at pause time
    if (isPaused && pauseStartedAt) {
      currentFrameSeconds -= Math.max(
        0,
        (now - new Date(pauseStartedAt).getTime()) / 1000,
      );
    }

    seconds += Math.max(0, currentFrameSeconds);
  }

  seconds = Math.floor(seconds);

  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;

  const display =
    `${String(h).padStart(2, "0")}:` +
    `${String(m).padStart(2, "0")}:` +
    `${String(s).padStart(2, "0")}`;

  const hoursPrecise = seconds / 3600;

  const tableAmount = Math.round(hoursPrecise * rate * 100) / 100;

  return {
    seconds,
    minutes: Math.floor(seconds / 60),
    hoursPrecise,
    display,
    tableAmount,
  };
}

function EndForm({ session, snapshot, onSubmit }) {
  const [discount, setDiscount] = useState(0);
  const [billingType, setBillingType] = useState("normal");
  const [customerSearch, setCustomerSearch] = useState("");
  const [customerResults, setCustomerResults] = useState([]);
  const [selectedCustomer, setSelectedCustomer] = useState(null);
  const [customerLoading, setCustomerLoading] = useState(false);
  const [paymentNow, setPaymentNow] = useState(false);
  const [paymentReceived, setPaymentReceived] = useState("");
  const [paymentMethod, setPaymentMethod] = useState("cash");
  const [creditSubmitting, setCreditSubmitting] = useState(false);
  const [creditIdempotencyKey] = useState(() => globalThis.crypto?.randomUUID?.() || `session-credit-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  const [tax, setTax] = useState(0);
  const [notes, setNotes] = useState("");
  const [split, setSplit] = useState(false);
  const [singleMethod, setSingleMethod] = useState("cash");
  const [amounts, setAmounts] = useState({ cash: "", upi: "", card: "", bank: "" });

  useEffect(() => {
    const query = customerSearch.trim();
    if (billingType !== "credit" || query.length < 2 || selectedCustomer) {
      setCustomerResults([]);
      return undefined;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        setCustomerLoading(true);
        const response = await api.get("/credit/customers", { params: { search: query, limit: 12 } });
        if (!cancelled) setCustomerResults(Array.isArray(response.data) ? response.data : []);
      } catch (error) {
        if (!cancelled) toast.error(formatApiErrorDetail(error.response?.data?.detail) || "Customer search failed");
      } finally {
        if (!cancelled) setCustomerLoading(false);
      }
    }, 250);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [billingType, customerSearch, selectedCustomer]);

  const freezeSecs = snapshot?.duration_seconds ?? 0;
  const h = Math.floor(freezeSecs / 3600);
  const m = Math.floor((freezeSecs % 3600) / 60);
  const sec = freezeSecs % 60;
  const frozenDisplay = `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
  const tableAmount = Number(snapshot?.table_amount ?? 0);
  const happyHourDiscount = Number(snapshot?.happy_hour_discount_amount ?? 0);
  const snacksAmount = Number(snapshot?.snacks_amount ?? session.snacks_amount ?? 0);
  const subtotal = tableAmount - happyHourDiscount + snacksAmount - Number(discount || 0);
  const taxAmount = (subtotal * Number(tax || 0)) / 100;
  const total = Math.round((subtotal + taxAmount) * 100) / 100;
  const METHODS = [
    { k: "cash", label: "Cash" },
    { k: "upi", label: "UPI" },
    { k: "card", label: "Card" },
    { k: "bank", label: "Bank" },
  ];
  const enteredTotal = Object.values(amounts).reduce((sum, value) => sum + Number(value || 0), 0);
  const remaining = total - enteredTotal;
  const balanced = Math.abs(remaining) < 0.01;
  const previousDue = Number(selectedCustomer?.outstanding ?? selectedCustomer?.current_balance ?? selectedCustomer?.balance ?? 0);
  const previousAdvance = Number(selectedCustomer?.advance ?? selectedCustomer?.advance_balance ?? 0);
  const received = paymentNow ? Math.max(0, Number(paymentReceived || 0)) : 0;
  const totalDueBeforePayment = Math.max(0, previousDue + total - Math.min(previousAdvance, total));
  const dueAfterPayment = Math.max(0, totalDueBeforePayment - received);
  const advanceAfterPayment = Math.max(0, previousAdvance - Math.min(previousAdvance, total)) + Math.max(0, received - totalDueBeforePayment);
  const changeDue = Math.max(0, received - totalDueBeforePayment);

  const submit = async () => {
    if (billingType === "credit") {
      if (!selectedCustomer) return toast.error("Search and select a credit customer first.");
      if (paymentNow && (!Number.isFinite(Number(paymentReceived)) || Number(paymentReceived) <= 0)) {
        return toast.error("Enter the amount received, or select No payment.");
      }
      setCreditSubmitting(true);
      try {
        await onSubmit(discount, tax, [], notes, {
          customer: selectedCustomer,
          paymentReceived: received,
          paymentMethod,
          idempotencyKey: creditIdempotencyKey,
        });
      } finally {
        setCreditSubmitting(false);
      }
      return;
    }

    let payments;
    if (split) {
      if (!balanced) return toast.error(`Payments don't match. Remaining ₹${remaining.toFixed(2)}`);
      payments = Object.entries(amounts)
        .filter(([, value]) => Number(value) > 0)
        .map(([method, value]) => ({ method, amount: Number(value) }));
      if (!payments.length) return toast.error("Enter at least one payment amount");
    } else {
      payments = [{ method: singleMethod, amount: total }];
    }
    await onSubmit(discount, tax, payments, notes, null);
  };

  return (
    <div className="flex flex-col min-h-0 flex-1" data-testid="end-form-frozen">
      <div className="px-5 py-5 pr-7 space-y-4 overflow-y-auto flex-1">
        {!session.game_timer_enabled && (session.frames || []).length > 0 && (
          <div className="p-3 rounded-xl bg-[#0f0f0f] border border-[#262626]">
            <div className="text-[10px] uppercase tracking-wider text-gray-500 font-bold mb-2">Frame Breakdown</div>
            <div className="space-y-1 max-h-32 overflow-y-auto text-xs">
              {(session.frames || []).map((frame) => (
                <div key={frame.id} className="flex items-center justify-between">
                  <span className="text-gray-400">Frame {frame.frame_number} · {frame.duration_minutes}m</span>
                  <span className="font-bold font-mono text-white">{inr(frame.amount || 0)}</span>
                </div>
              ))}
            </div>
          </div>
        )}
        <div className="grid grid-cols-2 gap-3">
          <Stat label="Duration" value={frozenDisplay} />
          <Stat label={session.game_type === "ps5" ? "PS5" : "Table"} value={inr(tableAmount)} />
          <Stat label="Snacks" value={inr(snacksAmount)} />
          <Stat label="Subtotal" value={inr(tableAmount + snacksAmount)} />
        </div>
        {happyHourDiscount > 0 && (
          <div className="flex items-center justify-between rounded-lg border border-green-700/30 bg-green-700/10 px-3 py-2 text-sm">
            <span className="text-green-300">{session.happy_hour?.name || "Happy Hours"} ({session.happy_hour?.pricing_mode === "flat" ? `₹${session.happy_hour?.discount_amount || 0} off` : session.happy_hour?.pricing_mode === "fixed_price" ? "fixed session price" : `${session.happy_hour?.discount_percent || 0}% off`})</span>
            <span className="font-mono font-semibold text-green-300">− {inr(happyHourDiscount)}</span>
          </div>
        )}

        <div className="grid grid-cols-2 gap-3">
          <div>
            <div className="text-xs uppercase tracking-wider text-gray-400 font-semibold mb-2">Additional Discount (₹)</div>
            <input data-testid="end-discount" type="number" min="0" value={discount} onChange={(e) => setDiscount(e.target.value)} className="w-full h-11 px-3 rounded-lg bg-[#0f0f0f] border border-[#262626] text-white focus:outline-none focus:border-green-700" />
          </div>
          <div>
            <div className="text-xs uppercase tracking-wider text-gray-400 font-semibold mb-2">Tax (%)</div>
            <input data-testid="end-tax" type="number" min="0" value={tax} onChange={(e) => setTax(e.target.value)} className="w-full h-11 px-3 rounded-lg bg-[#0f0f0f] border border-[#262626] text-white focus:outline-none focus:border-green-700" />
          </div>
        </div>

        <div className="space-y-2">
          <div className="text-xs uppercase tracking-wider text-gray-400 font-semibold">Billing Type</div>
          <div className="grid grid-cols-2 gap-2">
            <button type="button" data-testid="billing-normal" aria-pressed={billingType === "normal"} onClick={() => setBillingType("normal")} className={`rounded-xl border p-3 text-left transition-colors ${billingType === "normal" ? "border-green-600 bg-green-700/15 text-green-300" : "border-[#303030] bg-[#0f0f0f] text-gray-300"}`}>
              <div className="font-semibold text-sm">Normal Billing</div><div className="text-[11px] mt-1 opacity-70">Receive full payment now</div>
            </button>
            <button type="button" data-testid="billing-credit" aria-pressed={billingType === "credit"} onClick={() => setBillingType("credit")} className={`rounded-xl border p-3 text-left transition-colors ${billingType === "credit" ? "border-amber-500 bg-amber-500/10 text-amber-300" : "border-[#303030] bg-[#0f0f0f] text-gray-300"}`}>
              <div className="font-semibold text-sm">Add to Credit</div><div className="text-[11px] mt-1 opacity-70">Add unpaid amount to customer account</div>
            </button>
          </div>
        </div>

        {billingType === "credit" ? (
          <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-3 space-y-3" data-testid="add-to-credit-panel">
            <div className="text-xs font-semibold uppercase tracking-wider text-amber-300">Find credit customer</div>
            {selectedCustomer ? (
              <div className="rounded-lg border border-[#303030] bg-[#101010] p-3 space-y-2">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0"><div className="font-semibold text-white truncate">{selectedCustomer.name}</div><div className="text-xs text-gray-400">{selectedCustomer.mobile || "No phone number"}</div></div>
                  <button type="button" onClick={() => { setSelectedCustomer(null); setCustomerSearch(""); setPaymentNow(false); setPaymentReceived(""); }} className="text-xs text-amber-300">Change</button>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <Stat label="Current outstanding" value={inr(previousDue)} />
                  <Stat label="Current advance" value={inr(previousAdvance)} accent="green" />
                </div>
                <div className="rounded-lg bg-[#0b0b0b] border border-[#303030] p-3 text-xs space-y-1.5">
                  <div className="flex justify-between text-gray-400"><span>Today's bill</span><span>{inr(total)}</span></div>
                  <div className="flex justify-between text-gray-400"><span>Balance before payment</span><span>{inr(totalDueBeforePayment)}</span></div>
                </div>
                <div>
                  <div className="text-xs font-semibold text-gray-200 mb-2">Is the customer making a payment now?</div>
                  <div className="grid grid-cols-2 gap-2">
                    <button type="button" data-testid="credit-payment-no" aria-pressed={!paymentNow} onClick={() => { setPaymentNow(false); setPaymentReceived(""); }} className={`h-10 rounded-lg border text-sm font-semibold ${!paymentNow ? "border-amber-500 bg-amber-500/10 text-amber-200" : "border-[#303030] text-gray-400"}`}>No</button>
                    <button type="button" data-testid="credit-payment-yes" aria-pressed={paymentNow} onClick={() => { setPaymentNow(true); setPaymentReceived((value) => value || String(total)); }} className={`h-10 rounded-lg border text-sm font-semibold ${paymentNow ? "border-green-600 bg-green-700/10 text-green-200" : "border-[#303030] text-gray-400"}`}>Yes</button>
                  </div>
                </div>
                {paymentNow && (
                  <div className="grid grid-cols-2 gap-2">
                    <label className="text-xs text-gray-400">Amount received (₹)<input data-testid="credit-payment-amount" type="number" min="0.01" step="0.01" value={paymentReceived} onChange={(e) => setPaymentReceived(e.target.value)} className="mt-1 w-full h-10 px-3 rounded-lg bg-[#0d0d0d] border border-[#303030] text-white" /></label>
                    <label className="text-xs text-gray-400">Payment method<select data-testid="credit-payment-method" value={paymentMethod} onChange={(e) => setPaymentMethod(e.target.value)} className="mt-1 w-full h-10 px-3 rounded-lg bg-[#0d0d0d] border border-[#303030] text-white"><option value="cash">Cash</option><option value="upi">UPI</option><option value="card">Card</option><option value="bank">Bank</option></select></label>
                  </div>
                )}
                <div className="rounded-lg bg-[#101010] border border-[#303030] p-3 text-xs space-y-2" data-testid="credit-live-summary">
                  <div className="flex justify-between text-gray-400"><span>Payment received</span><span>{inr(received)}</span></div>
                  <div className="flex justify-between font-semibold"><span className="text-gray-300">Remaining outstanding</span><span className="text-amber-300">{inr(dueAfterPayment)}</span></div>
                  <div className="flex justify-between font-semibold"><span className="text-gray-300">Advance balance after payment</span><span className="text-green-300">{inr(advanceAfterPayment)}</span></div>
                  {changeDue > 0 && <div className="flex justify-between font-semibold text-blue-300"><span>Extra payment added to advance</span><span>{inr(changeDue)}</span></div>}
                  <div className="text-[10px] text-gray-500">Payment first settles today's bill and previous outstanding. Any excess becomes customer advance.</div>
                </div>
              </div>
            ) : (
              <>
                <input data-testid="credit-customer-search" value={customerSearch} onChange={(e) => setCustomerSearch(e.target.value)} placeholder="Search by customer name or phone number…" className="w-full h-11 px-3 rounded-lg bg-[#0f0f0f] border border-[#303030] text-white placeholder-gray-600 outline-none focus:border-amber-500" />
                {customerLoading && <div className="text-xs text-gray-500">Searching customers…</div>}
                {customerResults.length > 0 && <div className="max-h-48 overflow-y-auto rounded-lg border border-[#303030] divide-y divide-[#262626]">{customerResults.map((customer) => <button key={customer.id} type="button" onClick={() => { setSelectedCustomer(customer); setCustomerResults([]); setPaymentNow(false); setPaymentReceived(""); }} className="w-full p-3 text-left hover:bg-[#202020]"><div className="text-sm font-semibold text-white">{customer.name}</div><div className="text-xs text-gray-500">{customer.mobile || "No phone"} · Outstanding {inr(customer.outstanding ?? customer.current_balance ?? customer.balance ?? 0)} · Advance {inr(customer.advance ?? customer.advance_balance ?? 0)}</div></button>)}</div>}
                {customerSearch.trim().length >= 2 && !customerLoading && customerResults.length === 0 && <div className="text-xs text-gray-500">No customer found for that name or phone number.</div>}
                {customerSearch.trim().length < 2 && <div className="text-[11px] text-gray-500">Type at least 2 characters or digits to search.</div>}
              </>
            )}
          </div>
        ) : (
          <>
            <div className="flex items-center justify-between p-3 rounded-xl bg-[#0f0f0f] border border-[#262626]">
              <div><div className="text-xs uppercase tracking-wider text-gray-400 font-semibold">Split payment</div><div className="text-[11px] text-gray-500">Combine multiple methods for one bill</div></div>
              <button type="button" data-testid="toggle-split" onClick={() => setSplit((value) => !value)} className={`w-11 h-6 rounded-full flex items-center transition-colors ${split ? "bg-green-600 justify-end" : "bg-[#262626] justify-start"}`}><div className="w-5 h-5 rounded-full bg-white mx-0.5" /></button>
            </div>
            {!split ? (
              <div><div className="text-xs uppercase tracking-wider text-gray-400 font-semibold mb-2">Payment Method</div><div className="grid grid-cols-4 gap-1.5">{METHODS.map((method) => <button key={method.k} type="button" onClick={() => setSingleMethod(method.k)} data-testid={`method-${method.k}`} className={`h-11 rounded-lg text-xs font-bold uppercase tracking-wider border transition-all ${singleMethod === method.k ? "bg-green-700 border-green-700 text-white" : "bg-[#0f0f0f] border-[#262626] text-gray-400 hover:border-green-700/40"}`}>{method.label}</button>)}</div></div>
            ) : (
              <div className="space-y-2"><div className="text-xs uppercase tracking-wider text-gray-400 font-semibold">Split Amounts</div>{METHODS.map((method) => <div key={method.k} className="flex items-center gap-3"><label className="w-20 text-xs font-bold uppercase tracking-wider text-gray-400">{method.label}</label><input type="number" min="0" step="0.01" value={amounts[method.k]} onChange={(e) => setAmounts({ ...amounts, [method.k]: e.target.value })} data-testid={`split-${method.k}`} className="flex-1 h-10 px-3 rounded-lg bg-[#0f0f0f] border border-[#262626] text-white focus:outline-none focus:border-green-700 font-mono" /></div>)}<div className={`p-3 rounded-lg text-sm flex items-center justify-between border ${balanced ? "border-green-700/40 bg-green-700/10 text-green-300" : "border-amber-500/40 bg-amber-500/10 text-amber-300"}`}><span>{balanced ? "Balanced ✓" : "Remaining"}</span><span className="font-mono font-bold">{inr(Math.abs(remaining))}</span></div></div>
            )}
          </>
        )}

        <div><div className="text-xs uppercase tracking-wider text-gray-400 font-semibold mb-2">Notes (optional)</div><input data-testid="end-notes" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Ref no., customer note…" className="w-full h-11 px-3 rounded-lg bg-[#0f0f0f] border border-[#262626] text-white focus:outline-none focus:border-green-700" /></div>
      </div>

      <div className="p-5 pt-4 border-t border-[#262626] bg-[#141414] shrink-0 space-y-3">
        <div className="p-3 rounded-xl bg-green-700/10 border border-green-700/30 flex items-center justify-between">
          <div><div className="text-[10px] uppercase tracking-wider text-green-300/80 font-bold">Grand Total</div><div className="text-2xl font-bold font-mono text-green-400" data-testid="frozen-total">{inr(total)}</div></div>
          <Receipt className="w-7 h-7 text-green-400" />
        </div>
        <button onClick={submit} disabled={creditSubmitting || (billingType === "credit" && !selectedCustomer)} data-testid="confirm-end-session" className="w-full h-12 rounded-xl bg-green-700 hover:bg-green-800 disabled:opacity-50 text-white font-semibold">
          {creditSubmitting ? "Saving…" : billingType === "credit" ? "Confirm Credit & End Session" : "End Session & Generate Bill"}
        </button>
      </div>
    </div>
  );
}
