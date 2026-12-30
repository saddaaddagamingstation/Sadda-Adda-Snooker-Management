import { useEffect, useRef, useState } from "react";
import api, { inr, formatApiErrorDetail } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import {
  Plus,
  Search,
  Pencil,
  Trash2,
  Circle,
  X,
  Clock,
  Play,
  CheckCircle2,
  ChevronDown,
  Gamepad2,
  QrCode,
  Copy,
  RefreshCw,
  Printer,
} from "lucide-react";
import { toast } from "sonner";
import { useNavigate, useSearchParams } from "react-router-dom";
import PageSkeleton from "@/components/states/PageSkeleton";
import PageState from "@/components/states/PageState";

const STATUS_STYLES = {
  available: "bg-green-500/10 text-green-400 border-green-500/30",
  running: "bg-amber-500/10 text-amber-400 border-amber-500/30",
  reserved: "bg-blue-500/10 text-blue-400 border-blue-500/30",
  maintenance: "bg-red-500/10 text-red-400 border-red-500/30",
};

function useTimer() {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  return now;
}

function elapsed(session) {
  if (session.game_timer_enabled) {
    const fmt = (value) => {
      const seconds = Math.max(0, Math.floor(value || 0));
      const h = Math.floor(seconds / 3600);
      const m = Math.floor((seconds % 3600) / 60);
      const sec = seconds % 60;
      return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
    };
    if (session.timer_mode === "awaiting_decision") return "00:00:00";
    if (session.timer_mode === "countdown") {
      const elapsed = !session.is_paused && session.timer_started_at
        ? (Date.now() - new Date(session.timer_started_at).getTime()) / 1000
        : 0;
      return fmt(Math.max(0, Number(session.timer_remaining_seconds || 0) - elapsed));
    }
    if (session.timer_mode === "countup") {
      const seconds = (session.game_billing_segments || [])
        .filter((x) => x.kind === "countup")
        .reduce((sum, x) => sum + Number(x.elapsed_seconds || 0) + (!session.is_paused && x.started_at ? Math.max(0, (Date.now() - new Date(x.started_at).getTime()) / 1000) : 0), 0);
      return fmt(seconds);
    }
  }
  const startMs = new Date(session.start_time).getTime();

  let pausedSeconds = Number(session.paused_seconds || 0);

  if (session.is_paused && session.pause_started_at) {
    pausedSeconds +=
      (Date.now() - new Date(session.pause_started_at).getTime()) / 1000;
  }

  const seconds = Math.max(
    0,
    Math.floor((Date.now() - startMs) / 1000 - pausedSeconds),
  );

  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const sec = seconds % 60;

  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
}

function countdownColor(session) {
  if (!session) return null;
  let total = 0;
  let remaining = 0;
  if (session.billing_type === "membership" && session.membership_state) {
    total = Number(session.membership_state.daily_minutes || 0) * 60;
    const liveElapsed = !session.is_paused && session.membership_state.as_of
      ? Math.max(0, (Date.now() - new Date(session.membership_state.as_of).getTime()) / 1000) : 0;
    remaining = Math.max(0, Number(session.membership_state.remaining_seconds_today || 0) - liveElapsed);
  } else if (session.timer_mode === "countdown") {
    const segs = session.game_billing_segments || [];
    const last = [...segs].reverse().find((x) => x.kind === "fixed");
    total = Number(last?.duration_seconds || Number(last?.duration_minutes || 0) * 60);
    const liveElapsed = !session.is_paused && session.timer_started_at
      ? Math.max(0, (Date.now() - new Date(session.timer_started_at).getTime()) / 1000) : 0;
    remaining = Math.max(0, Number(session.timer_remaining_seconds || 0) - liveElapsed);
  } else return null;
  if (!total) return null;
  const elapsedSeconds = Math.max(0, total - remaining);
  const progress = Math.min(1, elapsedSeconds / total);
  if (progress < 0.25) return { border: "border-green-500/70", shadow: "shadow-[0_0_22px_rgba(34,197,94,0.14)]", panel: "bg-green-500/5", text: "text-green-300" };
  if (progress < 0.5) return { border: "border-yellow-400/70", shadow: "shadow-[0_0_22px_rgba(250,204,21,0.14)]", panel: "bg-yellow-500/5", text: "text-yellow-300" };
  if (progress < 0.75) return { border: "border-orange-500/70", shadow: "shadow-[0_0_22px_rgba(249,115,22,0.14)]", panel: "bg-orange-500/5", text: "text-orange-300" };
  return { border: "border-red-500/70", shadow: "shadow-[0_0_22px_rgba(239,68,68,0.16)]", panel: "bg-red-500/5", text: "text-red-300" };
}


function normalizeGamePricingResponse(payload) {
  if (!payload || typeof payload !== "object") return {};
  return payload.pricing && typeof payload.pricing === "object"
    ? payload.pricing
    : payload.data?.pricing && typeof payload.data.pricing === "object"
      ? payload.data.pricing
      : payload;
}

function getConfiguredGameOptions(pricing, gameType) {
  const config = pricing?.game_configs?.[gameType] || {};
  const matrixPlayers = Object.keys(
    config.time_based?.players || config.fixed_duration?.prices || {}
  ).map(Number).filter((value) => Number.isInteger(value) && value > 0);
  const legacyPlayers = gameType === "ps5"
    ? [...new Set([
        ...Object.keys(pricing?.ps5?.package_30 || {}),
        ...Object.keys(pricing?.ps5?.package_60 || {}),
      ].map(Number).filter((value) => Number.isInteger(value) && value > 0))]
    : gameType === "pool"
      ? [2]
      : Object.keys(pricing?.[gameType]?.players || {})
          .map(Number).filter((value) => Number.isInteger(value) && value > 0);
  const matrixDurations = config.fixed_duration?.durations;
  const configuredDurations = Array.isArray(matrixDurations) && matrixDurations.length
    ? matrixDurations
    : pricing?.duration_options?.[gameType];
  const fallbackDurations = gameType === "ps5" ? [30, 60, 90, 120] : gameType === "pool" ? [30, 60] : [];
  return {
    playerCounts: [...new Set(matrixPlayers.length ? matrixPlayers : legacyPlayers)].sort((a, b) => a - b),
    durations: (Array.isArray(configuredDurations) && configuredDurations.length ? configuredDurations : fallbackDurations)
      .map(Number).filter((value) => Number.isInteger(value) && value > 0).sort((a, b) => a - b),
  };
}

export default function Tables() {
  const { can } = useAuth();
  const navigate = useNavigate();
  const canCreateTable = can("tables_create");
  const canEditTable = can("tables_edit");
  const canDeleteTable = can("tables_delete");
  const canRecreateQr = can("tables_recreate_qr");
  const canCreatePS5Station = can("ps5_stations_create");
  const canEditPS5Station = can("ps5_stations_edit");
  const canDeletePS5Station = can("ps5_stations_delete");
  const [tables, setTables] = useState([]);
  const [clubName, setClubName] = useState("");
  const [sessions, setSessions] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const hasLoadedRef = useRef(false);
  const loadInFlightRef = useRef(false);
  const [pricing, setPricing] = useState(null);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all");
  const [gameFilter, setGameFilter] = useState("all");
  const [searchParams, setSearchParams] = useSearchParams();
  const foodOrderId = searchParams.get("food_order");
  const canStartSession = foodOrderId
    ? can("food_orders_start_table")
    : can("sessions_start");
  const [modal, setModal] = useState(null); // regular table create/edit
  const [ps5Modal, setPs5Modal] = useState(null);
  const [startModal, setStartModal] = useState(null); // table object
  const [pendingHappyHour, setPendingHappyHour] = useState(null);
  const [activeTab, setActiveTab] = useState("tables");
  const [qrBusyId, setQrBusyId] = useState(null);
  const [qrImages, setQrImages] = useState({});
  const [pendingQrRecreate, setPendingQrRecreate] = useState(null);
  const [qrDownloadTable, setQrDownloadTable] = useState(null);
  useTimer();

  // Dashboard shortcuts open this page with the relevant inventory pre-filtered.
  useEffect(() => {
    const requestedType = searchParams.get("type");
    if (requestedType === "tables" || requestedType === "ps5") {
      setGameFilter(requestedType);
    }
  }, [searchParams]);

  // A failed background refresh must not replace already-rendered table data.
  // Only the first load exposes a full-page error state with a retry action.
  const load = async () => {
    if (loadInFlightRef.current) return false;
    loadInFlightRef.current = true;
    try {
      const [t, s, p, club] = await Promise.all([
        api.get("/tables"),
        api.get("/sessions/active"),
        api.get("/settings/game-pricing").catch(() => ({ data: null })),
        api.get("/club").catch(() => ({ data: null })),
      ]);

      setTables(Array.isArray(t.data) ? t.data : []);
      setClubName(String(club.data?.name || "").trim());
      setSessions(Array.isArray(s.data) ? s.data : []);
      if (p.data) setPricing(normalizeGamePricingResponse(p.data));
      hasLoadedRef.current = true;
      setLoadError(false);
      return true;
    } catch (error) {
      console.error("Tables load failed:", error);
      if (!hasLoadedRef.current) setLoadError(true);
      return false;
    } finally {
      loadInFlightRef.current = false;
      setIsLoading(false);
    }
  };

  const retryLoad = async () => {
    if (!hasLoadedRef.current) setIsLoading(true);
    await load();
  };

  useEffect(() => {
    load();
    const refreshIfVisible = () => {
      if (document.visibilityState === "visible") load();
    };
    const tm = setInterval(refreshIfVisible, 30000);
    const handleVisibility = () => {
      if (document.visibilityState === "visible") load();
    };
    window.addEventListener("focus", handleVisibility);
    document.addEventListener("visibilitychange", handleVisibility);
    return () => {
      clearInterval(tm);
      window.removeEventListener("focus", handleVisibility);
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    const loadQrImages = async () => {
      const withTokens = tables.filter((table) => table.qr_token);
      const entries = await Promise.all(withTokens.map(async (table) => {
        try {
          const response = await api.get(`/public/table-qr/${table.qr_token}/image`);
          return [table.id, response.data?.svg_data_uri || ""];
        } catch {
          return [table.id, ""];
        }
      }));
      if (!cancelled) setQrImages((current) => ({ ...current, ...Object.fromEntries(entries) }));
    };
    if (activeTab === "qr" && tables.length) loadQrImages();
    return () => { cancelled = true; };
  }, [tables, activeTab]);

  const sessionFor = (tableId) => sessions.find((s) => s.table_id === tableId);

  const filtered = tables.filter((t) => {
    const matchSearch =
      !search ||
      `${t.table_number} ${t.table_name}`
        .toLowerCase()
        .includes(search.toLowerCase());
    const matchFilter = filter === "all" || t.status === filter;
    const isPs5 = t.game_type === "ps5" || t.table_size === "ps5";
    const matchGame =
      gameFilter === "all" ||
      (gameFilter === "ps5" ? isPs5 : gameFilter === "tables" ? !isPs5 : true);
    return matchSearch && matchFilter && matchGame;
  });

  // Keep active sessions and free tables in separate visual groups.
  const runningTables = filtered.filter((t) => t.status === "running");
  const availableTables = filtered.filter((t) => t.status === "available");
  const otherTables = filtered.filter((t) => !["running", "available"].includes(t.status));

  const save = async (form) => {
    if (modal?.edit ? !canEditTable : !canCreateTable) return;
    try {
      if (modal?.edit) {
        await api.put(`/tables/${modal.edit.id}`, {
          table_number: form.table_number.trim(),
          table_name: form.table_name.trim(),
          table_size: form.table_size || (["pool", "mini_snooker"].includes(form.game_type) ? "small" : "large"),
        });
        toast.success("Table updated");
      } else {
        await api.post("/tables", {
          table_number: form.table_number.trim(),
          table_name: form.table_name.trim(),
          table_size: form.table_size || "large",
          status: form.status || "available",
        });
        toast.success("Table added");
      }
      setModal(null);
      load();
    } catch (e) {
      toast.error(formatApiErrorDetail(e.response?.data?.detail));
    }
  };

  const savePS5Station = async (form) => {
    if (form.id ? !canEditPS5Station : !canCreatePS5Station) return;
    try {
      const payload = {
        table_number: form.table_number.trim(),
        table_name: form.table_name.trim(),
      };

      // Do not send a status change while this station has an active session.
      if (!form.active_session) payload.status = form.status;

      if (form.id) {
        await api.put(`/ps5-stations/${form.id}`, payload);
        toast.success("PS5 station updated");
      } else {
        payload.status = form.status;
        await api.post("/ps5-stations", payload);
        toast.success("PS5 station added");
      }

      setPs5Modal(null);
      await load();
    } catch (e) {
      toast.error(formatApiErrorDetail(e.response?.data?.detail));
    }
  };

  const remove = async (id) => {
    if (!canDeleteTable) return;
    if (!window.confirm("Delete this table?")) return;
    try {
      await api.delete(`/tables/${id}`);
      toast.success("Deleted");
      load();
    } catch (e) {
      toast.error(formatApiErrorDetail(e.response?.data?.detail));
    }
  };

  const removePS5Station = async (id) => {
    if (!canDeletePS5Station) return;
    if (!window.confirm("Delete this PS5 station?")) return;
    try {
      await api.delete(`/tables/${id}`);
      toast.success("PS5 station deleted");
      await load();
    } catch (e) {
      toast.error(formatApiErrorDetail(e.response?.data?.detail));
    }
  };

  const recreateTableQr = async (table) => {
    setQrBusyId(table.id);
    try {
      await api.post(`/tables/${table.id}/qr/recreate`);
      await load();
      toast.success(`QR code recreated for ${table.table_name || table.table_number}. Old QR is now invalid.`);
    } catch (e) {
      toast.error(formatApiErrorDetail(e.response?.data?.detail));
    } finally {
      setQrBusyId(null);
    }
  };

  const tableQrUrl = (table) => `${window.location.origin}/table/${table.qr_token}`;

  const printTableQr = (table) => {
    const qrImage = qrImages[table.id];
    if (!qrImage) {
      toast.error("QR code is not ready to print yet");
      return;
    }
    const isPS5 = table.game_type === "ps5" || table.table_size === "ps5";
    const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
    })[char]);
    const printWindow = window.open("", "_blank", "width=720,height=900");
    if (!printWindow) {
      toast.error("Allow pop-ups to print the QR code");
      return;
    }
    const name = table.table_name || `${isPS5 ? "PS5" : "Table"} ${table.table_number}`;
    const printedClubName = clubName || "Club";
    printWindow.document.open();
    printWindow.document.write(`<!doctype html><html><head><title>${escapeHtml(printedClubName)} - ${escapeHtml(name)}</title>
      <style>
        @page { size: A6 portrait; margin: 0; }
        * { box-sizing: border-box; }
        html, body { margin: 0; padding: 0; width: 105mm; height: 148mm; background: #fff; color: #111; font-family: Arial, Helvetica, sans-serif; }
        .sheet { width: 105mm; height: 148mm; padding: 8mm; display: flex; flex-direction: column; align-items: center; text-align: center; overflow: hidden; }
        .club-name { font-size: 13pt; font-weight: 800; line-height: 1.15; margin-bottom: 4mm; overflow-wrap: anywhere; }
        .name { font-size: 16pt; font-weight: 800; line-height: 1.12; overflow-wrap: anywhere; }
        .qr-wrap { flex: 1; width: 100%; display: flex; align-items: center; justify-content: center; padding: 2mm 0 4mm; }
        .qr-frame { width: 82mm; height: 82mm; max-width: 100%; max-height: 82mm; padding: 4mm; border: 1mm solid #111; border-radius: 5mm; display: flex; align-items: center; justify-content: center; }
        .qr { display: block; width: 100%; height: 100%; object-fit: contain; }
      </style></head><body><main class="sheet">
        <header><div class="club-name">${escapeHtml(printedClubName)}</div><div class="name">${escapeHtml(name)}</div></header>
        <div class="qr-wrap"><div class="qr-frame"><img class="qr" src="${qrImage}" alt="QR code"></div></div>
      </main><script>const qr=document.querySelector('.qr');let printed=false;const printOnce=()=>{if(printed)return;printed=true;setTimeout(()=>window.print(),150)};qr.onload=printOnce;qr.onerror=()=>document.body.innerHTML='Unable to load QR code. Please close and try again.';if(qr.complete&&qr.naturalWidth)printOnce();</script></body></html>`);
    printWindow.document.close();
  };

  const downloadTableQrPng = async (table, paperSize) => {
    const qrImage = qrImages[table.id];
    if (!qrImage) {
      toast.error("QR code is not ready to download yet");
      return;
    }

    const sizes = {
      A4: { width: 210, height: 297 },
      A5: { width: 148, height: 210 },
      A6: { width: 105, height: 148 },
    };
    const page = sizes[paperSize];
    if (!page) return;

    try {
      const isPS5 = table.game_type === "ps5" || table.table_size === "ps5";
      const name = table.table_name || `${isPS5 ? "PS5" : "Table"} ${table.table_number}`;
      const printedClubName = clubName || "Club";
      // Render at 300 DPI so the PNG has enough pixels for high-quality printing.
      const mmToPx = 300 / 25.4;
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(page.width * mmToPx);
      canvas.height = Math.round(page.height * mmToPx);
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Canvas is unavailable");

      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = "#111";
      ctx.textAlign = "center";
      ctx.textBaseline = "top";
      const centerX = canvas.width / 2;
      const margin = canvas.width * 0.08;
      const clubFont = Math.max(22, Math.round(canvas.width * 0.035));
      const nameFont = Math.max(26, Math.round(canvas.width * 0.043));
      ctx.font = `800 ${clubFont}px Arial`;
      ctx.fillText(printedClubName, centerX, margin, canvas.width - margin * 2);
      ctx.font = `800 ${nameFont}px Arial`;
      ctx.fillText(name, centerX, margin + clubFont * 1.8, canvas.width - margin * 2);

      const qr = new Image();
      qr.src = qrImage;
      await new Promise((resolve, reject) => {
        qr.onload = resolve;
        qr.onerror = () => reject(new Error("QR image could not be loaded"));
      });

      const frameSize = Math.min(canvas.width * 0.78, canvas.height * 0.58);
      const frameX = (canvas.width - frameSize) / 2;
      const frameY = Math.max(
        margin + clubFont * 1.8 + nameFont * 1.8,
        (canvas.height - frameSize) / 2 + canvas.height * 0.04,
      );
      const radius = frameSize * 0.055;
      const padding = frameSize * 0.055;
      ctx.lineWidth = Math.max(3, canvas.width * 0.004);
      ctx.strokeStyle = "#111";
      ctx.beginPath();
      ctx.roundRect(frameX, frameY, frameSize, frameSize, radius);
      ctx.stroke();
      ctx.drawImage(qr, frameX + padding, frameY + padding, frameSize - padding * 2, frameSize - padding * 2);

      const pngUrl = canvas.toDataURL("image/png");
      const link = document.createElement("a");
      link.href = pngUrl;
      link.download = `${String(printedClubName).replace(/[^a-z0-9-_]+/gi, "_")}_${String(name).replace(/[^a-z0-9-_]+/gi, "_")}_${paperSize}.png`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setQrDownloadTable(null);
      toast.success(`${paperSize} PNG downloaded`);
    } catch (error) {
      console.error("QR PNG download failed:", error);
      toast.error("Could not generate the PNG. Please try again.");
    }
  };

  const startSession = async (form) => {
    if (!canStartSession) return;
    try {
      // First ask the backend whether a matching promotion is active for this
      // exact game and current club-local time. Never infer time on the client.
      if (!form._happy_hour_checked && form.billing_type !== "membership" && !form.package_id) {
        const preview = await api.get("/sessions/happy-hour-preview", {
          params: {
            game_type: form.game_type,
            duration_minutes: Number(form.duration_minutes || 30),
            player_count: Number(form.player_count || 2),
            pricing_mode: form.pricing_mode || "time_based",
          },
        });
        if (preview.data?.eligible && preview.data?.rule) {
          setPendingHappyHour({
            form,
            rule: preview.data.rule,
            clubTime: preview.data.club_time,
          });
          return;
        }
      }

      let data;

      if (foodOrderId) {
        const response = await api.post(
          `/food-orders/${foodOrderId}/start-table`,
          {
            table_id: startModal.id,
            customer_name: form.customer_name.trim(),
            phone: form.phone,
            player_count: Number(form.player_count || 2),
            rd_selected: Boolean(form.rd_selected),
            duration_minutes: Number(form.duration_minutes || 30),
            game_type: form.game_type,
            apply_happy_hour: Boolean(form.apply_happy_hour),
            happy_hour_rule_id: form.happy_hour_rule_id || null,
            billing_type: form.billing_type || "normal",
            pricing_mode: form.pricing_mode || "time_based",
            membership_id: form.billing_type === "membership" ? form.membership_id : null,
            package_id: form.billing_type === "package" ? form.package_id : null,
          },
        );

        data = response.data;

        toast.success(`Table ${data.table_number} started with food order`);
      } else {
        const response = await api.post("/sessions/start", {
          table_id: startModal.id,
          customer_name: form.customer_name.trim(),
          phone: form.phone,
          game_type: form.game_type,
          billing_type: form.billing_type || "normal",
          pricing_mode: form.pricing_mode || "time_based",
          membership_id: form.billing_type === "membership" ? form.membership_id : null,
          package_id: form.billing_type === "package" ? form.package_id : null,
          player_count: Number(form.player_count || (form.billing_type === "membership" ? 1 : 2)),
          rd_selected: Boolean(form.rd_selected),
          duration_minutes: Number(form.duration_minutes || 30),
          apply_happy_hour: Boolean(form.apply_happy_hour),
          happy_hour_rule_id: form.happy_hour_rule_id || null,
          actual_start_time: form.actual_start_time || null,
        });

        data = response.data;

        toast.success(`Session started on ${data.table_number}`);
      }

      setPendingHappyHour(null);
      setStartModal(null);
      navigate("/sessions");
    } catch (e) {
      toast.error(formatApiErrorDetail(e.response?.data?.detail));
    }
  };

  const renderTableCards = (items) =>
          items.map((t) => {
            const active = sessionFor(t.id);
            const isPaused = active?.is_paused === true;
            const isRunning = active && !isPaused;
            const timerColor = active ? countdownColor(active) : null;
            return (
              <div
                key={t.id}
                data-testid={`table-card-${t.table_number}`}
                className={`relative self-start h-auto min-h-0 overflow-hidden rounded-xl bg-[#141414] border p-4 flex flex-col transition-all ${t.status === "running" ? `${timerColor?.border || "border-amber-500/40"} ${timerColor?.shadow || "shadow-[0_0_24px_rgba(245,158,11,0.12)]"}` : "border-[#262626] hover:border-green-700/40"}`}
              >
                <div className="flex flex-col items-start gap-1.5">
                  <span
                    className={`shrink-0 px-3 py-1 rounded-full text-xs uppercase font-bold tracking-wider border ${
                      isPaused
                        ? "bg-amber-500/10 text-amber-400 border-amber-500/30"
                        : STATUS_STYLES[t.status]
                    }`}
                  >
                    {isPaused ? "paused" : t.status}
                  </span>
                  <div className="text-2xl font-bold font-mono leading-tight">
                    {t.table_number}
                  </div>
                  <div className="w-full text-xs uppercase tracking-[0.2em] text-gray-500 font-bold leading-snug line-clamp-2">
                    {t.table_name} · {t.game_type === "ps5" ? "PS5 Station" : `${(t.table_size || (["pool", "mini_snooker"].includes(t.game_type) ? "small" : "large")) === "small" ? "Small" : "Large"} Table`}
                  </div>
                </div>
                {isRunning ? (
                  <div className={`mt-2 p-2 rounded-lg ${timerColor?.panel || "bg-amber-500/5"} border ${timerColor?.border || "border-amber-500/20"}`}>
                    <div className={`flex items-center gap-2 text-[11px] ${timerColor?.text || "text-amber-300/80"}`}>
                      <Clock className="w-3.5 h-3.5 pulse-dot" /> RUNNING
                    </div>
                    <div className={`text-lg font-mono font-bold mt-0.5 ${timerColor?.text || "text-amber-300"}`}>
                      {elapsed(active)}
                    </div>
                    {active.customer_name && (
                      <div className="text-xs text-gray-400 mt-1 truncate">
                        {active.customer_name}
                      </div>
                    )}
                  </div>
                ) : isPaused ? (
                  <div className={`mt-2 p-2 rounded-lg ${timerColor?.panel || "bg-amber-500/5"} border ${timerColor?.border || "border-amber-500/20"}`}>
                    <div className={`flex items-center gap-2 text-[11px] ${timerColor?.text || "text-amber-300/80"}`}>
                      <Clock className="w-3.5 h-3.5" /> PAUSED
                    </div>

                    <div className="text-sm text-gray-400 mt-1">
                      {active.current_frame
                        ? "Frame paused"
                        : "No frame running"}
                    </div>
                  </div>
                ) : null}
                <div className={`${active ? "mt-auto pt-3" : "mt-3"} flex gap-2`}>
                  {t.status === "available" && canStartSession && (
                    <button
                      data-testid={`start-session-${t.table_number}`}
                      onClick={() => setStartModal(t)}
                      className="flex-1 h-8 rounded-lg bg-green-700 hover:bg-green-800 text-white text-sm font-semibold flex items-center justify-center gap-2"
                    >
                      <Play className="w-4 h-4" /> Start
                    </button>
                  )}
                  {t.status === "running" && can("view_sessions") && (
                    <button
                      onClick={() => navigate("/sessions")}
                      className="flex-1 h-8 rounded-lg bg-amber-600/20 border border-amber-500/40 text-amber-300 text-sm font-semibold"
                    >
                      View Session
                    </button>
                  )}
                  {t.game_type === "ps5" ? (
                    <>
                      {canEditPS5Station && (
                        <button
                          data-testid={`edit-ps5-${t.table_number}`}
                          aria-label={`Edit PS5 station ${t.table_number}`}
                          onClick={() => setPs5Modal({
                            edit: t,
                            form: { ...t, active_session: Boolean(active) },
                          })}
                          className="h-8 w-8 rounded-lg bg-[#1c1c1c] border border-[#262626] text-gray-300 hover:text-white flex items-center justify-center"
                        >
                          <Pencil className="w-4 h-4" />
                        </button>
                      )}
                      {canDeletePS5Station && (
                        <button
                          data-testid={`delete-ps5-${t.table_number}`}
                          onClick={() => removePS5Station(t.id)}
                          className="h-8 w-8 rounded-lg bg-[#1c1c1c] border border-[#262626] text-gray-300 hover:text-red-400 flex items-center justify-center"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </>
                  ) : (
                    <>
                      {canEditTable && (
                        <button
                          data-testid={`edit-table-${t.table_number}`}
                          onClick={() => setModal({ edit: t, form: t })}
                          className="h-8 w-8 rounded-lg bg-[#1c1c1c] border border-[#262626] text-gray-300 hover:text-white flex items-center justify-center"
                        >
                          <Pencil className="w-4 h-4" />
                        </button>
                      )}
                      {canDeleteTable && (
                        <button
                          data-testid={`delete-table-${t.table_number}`}
                          onClick={() => remove(t.id)}
                          className="h-8 w-8 rounded-lg bg-[#1c1c1c] border border-[#262626] text-gray-300 hover:text-red-400 flex items-center justify-center"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </>
                  )}
                </div>
              </div>
            );
          });

  if (isLoading && !hasLoadedRef.current) {
    return <PageSkeleton />;
  }

  if (loadError && !hasLoadedRef.current) {
    return (
      <PageState
        type="error"
        title="Tables unavailable"
        description="We couldn't load tables and active sessions. Check your connection and try again."
        onRetry={retryLoad}
        actionLabel="Retry"
      />
    );
  }

  const renderTableSection = (title, items, testId) => items.length > 0 && (
    <section className="space-y-2" data-testid={testId}>
      <div className="flex items-center gap-2 px-0.5">
        <h2 className="text-sm font-semibold tracking-wide text-gray-200">{title}</h2>
        <span className="text-xs tabular-nums text-gray-500">{items.length}</span>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 items-start gap-3">
        {renderTableCards(items)}
      </div>
    </section>
  );

  return (
    <div className="space-y-4" data-testid="tables-page">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-3xl sm:text-4xl font-bold tracking-tight">
            Game Tables
          </h1>
          <p className="text-gray-400 mt-2 text-sm">
            {tables.length} tables ·{" "}
            {tables.filter((t) => t.status === "available").length} available
          </p>
        </div>
        {(canCreateTable || canCreatePS5Station) && (
          <div className="flex flex-wrap gap-2">
            {canCreateTable && <button
              data-testid="add-table-btn"
              onClick={() =>
                setModal({
                  edit: null,
                  form: {
                    table_number: "",
                    table_name: "",
                    status: "available",
                    table_size: "large",
                  },
                })
              }
              className="h-12 px-5 rounded-xl bg-green-700 hover:bg-green-800 text-white font-semibold flex items-center gap-2"
            >
              <Plus className="w-4 h-4" /> Add Table
            </button>}
            {canCreatePS5Station && <button
              data-testid="add-ps5-btn"
              onClick={() => setPs5Modal(true)}
              className="h-12 px-5 rounded-xl bg-blue-700 hover:bg-blue-800 text-white font-semibold flex items-center gap-2"
            >
              <Gamepad2 className="w-4 h-4" /> Add PS5
            </button>}
          </div>
        )}
      </div>

      <div className="flex items-center gap-2 border-b border-[#262626] pb-3">
        <button type="button" onClick={() => setActiveTab("tables")} className={`h-10 px-4 rounded-lg text-sm font-semibold transition-colors ${activeTab === "tables" ? "bg-green-700 text-white" : "bg-[#141414] text-gray-400 hover:text-white"}`}>Tables</button>
        <button type="button" onClick={() => setActiveTab("qr")} className={`h-10 px-4 rounded-lg text-sm font-semibold flex items-center gap-2 transition-colors ${activeTab === "qr" ? "bg-green-700 text-white" : "bg-[#141414] text-gray-400 hover:text-white"}`}><QrCode className="w-4 h-4" /> QR Codes</button>
      </div>
      {activeTab === "qr" ? (
        <div className="space-y-4">
          <div><h2 className="text-lg font-semibold text-white">Table & PS5 QR Codes</h2><p className="text-sm text-gray-400 mt-1">Each QR is linked to one table or PS5 station. Recreating it immediately invalidates the previous QR.</p></div>
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4">
            {tables.map((table) => {
              const qrUrl = table.qr_token ? tableQrUrl(table) : "";
              const isPS5 = table.game_type === "ps5" || table.table_size === "ps5";
              const canRecreate = canRecreateQr;
              return <div key={table.id} className="rounded-2xl border border-[#292929] bg-[#141414] p-4 flex flex-col items-center text-center">
                <div className="w-full flex items-center justify-between gap-2"><div className="text-left min-w-0"><div className="font-semibold text-white truncate">{table.table_name || `${isPS5 ? "PS5" : "Table"} ${table.table_number}`}</div><div className="text-xs text-gray-500">{isPS5 ? "PS5 Station" : "Table"} {table.table_number}</div></div><span className={`text-[10px] uppercase tracking-wider rounded-full px-2.5 py-1 border ${table.qr_token ? "text-green-300 border-green-700/40 bg-green-700/10" : "text-amber-300 border-amber-700/40 bg-amber-700/10"}`}>{table.qr_token ? "QR Ready" : "QR Missing"}</span></div>
                {qrImages[table.id] ? <div className="bg-white rounded-xl p-2 my-4"><img src={qrImages[table.id]} alt={`QR code for ${table.table_name || table.table_number}`} className="w-48 h-48 object-contain" /></div> : <div className="w-48 h-48 my-4 rounded-xl bg-[#0d0d0d] border border-dashed border-[#444] flex items-center justify-center text-xs text-gray-500">{table.qr_token ? "Loading QR code…" : "QR code not generated"}</div>}
                <div className="mt-auto grid w-full grid-cols-2 gap-2">
                  {canRecreate && <button type="button" disabled={qrBusyId === table.id} onClick={() => setPendingQrRecreate(table)} className="flex h-10 min-w-0 items-center justify-center gap-1.5 rounded-lg bg-green-700 px-2 text-xs font-semibold text-white hover:bg-green-800 disabled:opacity-50"><RefreshCw className={`h-3.5 w-3.5 shrink-0 ${qrBusyId === table.id ? "animate-spin" : ""}`} /> <span>{table.qr_token ? "Recreate" : "Generate"}</span></button>}
                  <button type="button" disabled={!qrUrl} onClick={() => navigator.clipboard?.writeText(qrUrl).then(() => toast.success("Table link copied")).catch(() => toast.error("Could not copy link"))} className="flex h-10 min-w-0 items-center justify-center gap-1.5 rounded-lg border border-[#363636] bg-[#101010] px-2 text-xs font-semibold text-gray-200 disabled:opacity-40"><Copy className="h-3.5 w-3.5 shrink-0" /> <span>Copy Link</span></button>
                  <button type="button" disabled={!qrImages[table.id]} onClick={() => setQrDownloadTable(table)} className="flex h-10 min-w-0 items-center justify-center gap-1.5 rounded-lg border border-[#363636] bg-[#101010] px-2 text-xs font-semibold text-gray-200 disabled:opacity-40"><QrCode className="h-3.5 w-3.5 shrink-0" /> <span>Download</span></button>
                  <button type="button" disabled={!qrImages[table.id]} onClick={() => printTableQr(table)} className="flex h-10 min-w-0 items-center justify-center gap-1.5 rounded-lg border border-[#363636] bg-[#101010] px-2 text-xs font-semibold text-gray-200 disabled:opacity-40"><Printer className="h-3.5 w-3.5 shrink-0" /> <span>Print</span></button>
                </div>
              </div>;
            })}
          </div>
          {tables.length === 0 && <div className="rounded-xl border border-dashed border-[#333] p-8 text-center text-gray-500">Create a table or PS5 station first.</div>}
        </div>
      ) : (
      <>
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-500" />
          <input
            data-testid="tables-search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search tables…"
            className="w-full h-11 pl-10 pr-4 rounded-lg bg-[#0f0f0f] border border-[#262626] text-white placeholder-gray-600 focus:outline-none focus:border-green-700"
          />
        </div>
        <div className="flex flex-wrap items-center gap-2 sm:ml-auto">
          <label className="relative">
            <span className="sr-only">Filter by game</span>
            <select
              aria-label="Filter by game"
              data-testid="game-filter"
              value={gameFilter}
              onChange={(e) => setGameFilter(e.target.value)}
              className="h-11 min-w-[150px] appearance-none rounded-lg border border-[#262626] bg-[#141414] pl-3 pr-9 text-sm font-medium text-white outline-none transition-colors focus:border-green-600"
            >
              <option value="all">All</option>
              <option value="tables">Tables</option>
              <option value="ps5">PS5</option>
            </select>
            <ChevronDown className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-500" />
          </label>
          <label className="relative">
            <span className="sr-only">Filter by status</span>
            <select
              aria-label="Filter by status"
              data-testid="status-filter"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              className="h-11 min-w-[150px] appearance-none rounded-lg border border-[#262626] bg-[#141414] pl-3 pr-9 text-sm font-medium capitalize text-white outline-none transition-colors focus:border-green-600"
            >
              <option value="all">All Status</option>
              <option value="available">Available</option>
              <option value="running">Running</option>
              <option value="reserved">Reserved</option>
              <option value="maintenance">Maintenance</option>
            </select>
            <ChevronDown className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-500" />
          </label>
        </div>
      </div>

      {filtered.length === 0 ? (
        <div className="min-h-[280px] flex flex-col items-center justify-center text-center">
          <div className="w-16 h-16 rounded-2xl bg-[#141414] border border-[#262626] flex items-center justify-center mb-4">
            <Circle className="w-7 h-7 text-gray-600" />
          </div>
          <div className="text-lg font-semibold text-gray-300">
            {search
              ? "No Tables Found"
              : filter === "all"
                ? "No Tables"
                : `No ${filter.charAt(0).toUpperCase() + filter.slice(1)} Tables`}
          </div>
          <div className="text-sm text-gray-500 mt-2">
            {search
              ? "Try a different search."
              : `There are currently no tables in ${filter === "all" ? "the club" : "this category"}.`}
          </div>
        </div>
      ) : (
        <div className="space-y-5">
          {renderTableSection("Available", availableTables, "available-tables-section")}
          {renderTableSection("Running", runningTables, "running-tables-section")}
          {renderTableSection("Other Status", otherTables, "other-status-tables-section")}
        </div>
      )}

      </>
      )}

      {qrDownloadTable && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
          onClick={() => setQrDownloadTable(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="qr-download-title"
            onClick={(event) => event.stopPropagation()}
            className="w-full max-w-sm rounded-2xl border border-[#333] bg-[#171717] p-5 shadow-2xl"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 id="qr-download-title" className="text-lg font-bold text-white">Choose image size</h3>
                <p className="mt-1 text-sm text-gray-400">Select the page size for your QR PNG.</p>
              </div>
              <button type="button" onClick={() => setQrDownloadTable(null)} aria-label="Close" className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-gray-400 hover:bg-[#252525] hover:text-white">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="mt-5 grid grid-cols-3 gap-2">
              {[
                { size: "A4", dimensions: "210 × 297 mm" },
                { size: "A5", dimensions: "148 × 210 mm" },
                { size: "A6", dimensions: "105 × 148 mm" },
              ].map(({ size, dimensions }) => (
                <button
                  key={size}
                  type="button"
                  onClick={() => downloadTableQrPng(qrDownloadTable, size)}
                  className="rounded-xl border border-[#383838] bg-[#101010] px-2 py-4 text-center transition-colors hover:border-green-600 hover:bg-green-900/20"
                >
                  <span className="block text-lg font-bold text-white">{size}</span>
                  <span className="mt-1 block text-[10px] text-gray-400">{dimensions}</span>
                </button>
              ))}
            </div>
            <button type="button" onClick={() => setQrDownloadTable(null)} className="mt-4 h-10 w-full rounded-xl border border-[#333] text-sm font-semibold text-gray-300 hover:bg-[#222]">Cancel</button>
          </div>
        </div>
      )}
      {pendingQrRecreate && (
        <Modal title={pendingQrRecreate.qr_token ? "Recreate QR code?" : "Generate QR code?"} onClose={() => setPendingQrRecreate(null)}>
          <div className="space-y-4">
            <div className="rounded-xl border border-amber-700/40 bg-amber-900/10 p-4">
              <p className="font-semibold text-white">{pendingQrRecreate.table_name || `${pendingQrRecreate.game_type === "ps5" ? "PS5" : "Table"} ${pendingQrRecreate.table_number}`}</p>
              <p className="mt-1 text-sm text-gray-400">{pendingQrRecreate.game_type === "ps5" ? "PS5 Station" : "Table"} {pendingQrRecreate.table_number}</p>
            </div>
            <p className="text-sm text-gray-300">{pendingQrRecreate.qr_token ? "Are you sure you want to recreate this QR? The current printed QR will stop working immediately and must be replaced." : "Generate a QR code for this station?"}</p>
            <div className="grid grid-cols-2 gap-2">
              <button type="button" onClick={() => setPendingQrRecreate(null)} className="h-11 rounded-xl border border-[#333] bg-[#1b1b1b] text-gray-200 font-semibold">No, cancel</button>
              <button type="button" disabled={qrBusyId === pendingQrRecreate.id} onClick={async () => { const selected = pendingQrRecreate; setPendingQrRecreate(null); await recreateTableQr(selected); }} className="h-11 rounded-xl bg-green-700 hover:bg-green-600 disabled:opacity-50 text-white font-semibold">Yes, continue</button>
            </div>
          </div>
        </Modal>
      )}
      {modal && (modal.edit ? canEditTable : canCreateTable) && (
        <Modal
          title={modal.edit ? "Edit Table" : "Add Table"}
          onClose={() => setModal(null)}
        >
          <TableForm initial={modal.form} onSubmit={save} />
        </Modal>
      )}
      {ps5Modal && (ps5Modal.edit ? canEditPS5Station : canCreatePS5Station) && (
        <Modal
          title={ps5Modal.edit ? "Edit PS5 Station" : "Add PS5 Station"}
          onClose={() => setPs5Modal(null)}
        >
          <PS5StationForm
            initial={ps5Modal.form}
            onSubmit={savePS5Station}
          />
        </Modal>
      )}
      {startModal && canStartSession && (
        <Modal
          title={`Start session on ${startModal.table_number}`}
          onClose={() => { setStartModal(null); setPendingHappyHour(null); }}
          wide
        >
          <StartSessionForm
            table={startModal}
            onSubmit={startSession}
            foodOrderId={foodOrderId}
            pricing={pricing}
          />
        </Modal>
      )}
      {pendingHappyHour && (
        <Modal
          title="Happy Hours promotion available"
          onClose={() => setPendingHappyHour(null)}
        >
          <div className="space-y-4">
            <div className="rounded-xl border border-green-700/40 bg-green-900/10 p-4">
              <div className="text-xs font-semibold uppercase tracking-wider text-green-300">
                Promotion active · {pendingHappyHour.clubTime}
              </div>
              <div className="mt-2 text-lg font-bold text-white">
                {pendingHappyHour.rule.name || "Happy Hours"}
              </div>
              <div className="mt-1 text-sm text-gray-400">
                {pendingHappyHour.rule.start_time} – {pendingHappyHour.rule.end_time}
              </div>
              <div className="mt-3 text-sm text-gray-300">
                {pendingHappyHour.rule.pricing_mode === "percentage"
                  ? `${Number(pendingHappyHour.rule.discount_percent || 0)}% promotional discount`
                  : pendingHappyHour.rule.pricing_mode === "flat"
                    ? `₹${Number(pendingHappyHour.rule.discount_amount || 0)} off`
                    : "Special fixed promotional prices"}
              </div>
            </div>
            <p className="text-sm text-gray-300">
              Apply this promotion to this session? If you choose No, regular pricing will be used.
            </p>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => {
                  const { form, rule } = pendingHappyHour;
                  setPendingHappyHour(null);
                  startSession({
                    ...form,
                    _happy_hour_checked: true,
                    apply_happy_hour: true,
                    happy_hour_rule_id: rule.id,
                  });
                }}
                className="h-11 rounded-xl bg-green-700 hover:bg-green-600 text-white font-semibold"
              >
                Yes, apply promotion
              </button>
              <button
                type="button"
                onClick={() => {
                  const { form } = pendingHappyHour;
                  setPendingHappyHour(null);
                  startSession({
                    ...form,
                    _happy_hour_checked: true,
                    apply_happy_hour: false,
                    happy_hour_rule_id: null,
                  });
                }}
                className="h-11 rounded-xl border border-[#333] bg-[#1b1b1b] hover:bg-[#242424] text-gray-200 font-semibold"
              >
                No, regular pricing
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

function Modal({ title, onClose, children, wide = false }) {
  return (
    <div
      className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-end sm:items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className={`w-full ${wide ? "max-w-3xl" : "max-w-md"} max-h-[90vh] flex flex-col overflow-hidden bg-[#141414] border border-[#262626] rounded-2xl shadow-2xl`}
      >
        <div className="flex shrink-0 items-center justify-between px-4 py-3 border-b border-[#262626]">
          <h3 className="text-lg font-bold">{title}</h3>
          <button
            onClick={onClose}
            className="w-8 h-8 rounded-lg hover:bg-[#1c1c1c] flex items-center justify-center"
            data-testid="modal-close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="min-h-0 overflow-y-auto p-4">{children}</div>
      </div>
    </div>
  );
}

function TableForm({ initial, onSubmit }) {
  const [f, setF] = useState(initial);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit(f);
      }}
      className="space-y-4"
      data-testid="table-form"
    >
      <Field label="Table Number">
        <input
          required
          value={f.table_number}
          onChange={(e) => setF({ ...f, table_number: e.target.value })}
          data-testid="form-table-number"
          className="form-input"
        />
      </Field>
      <Field label="Table Name">
        <input
          required
          value={f.table_name}
          onChange={(e) => setF({ ...f, table_name: e.target.value })}
          data-testid="form-table-name"
          className="form-input"
        />
      </Field>
      <Field label="Physical Table Type">
        <select
          value={f.table_size || (["pool", "mini_snooker"].includes(f.game_type) ? "small" : "large")}
          onChange={(e) => setF({ ...f, table_size: e.target.value })}
          data-testid="form-table-size"
          className="form-input"
        >
          <option value="large">Large — Snooker only</option>
          <option value="small">Small — Pool / Mini Snooker</option>
        </select>
      </Field>
      <Field label="Status">
        <select
          value={f.status}
          onChange={(e) => setF({ ...f, status: e.target.value })}
          data-testid="form-status"
          className="form-input"
        >
          {["available", "reserved", "maintenance"].map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
      </Field>
      <button
        type="submit"
        data-testid="form-submit"
        className="w-full h-12 rounded-xl bg-green-700 hover:bg-green-800 text-white font-semibold"
      >
        Save
      </button>
      <style>{`.form-input{width:100%;height:46px;padding:0 14px;border-radius:10px;background:#0f0f0f;border:1px solid #262626;color:#fff;outline:none}.form-input:focus{border-color:#15803d}`}</style>
    </form>
  );
}

function PS5StationForm({ initial, onSubmit }) {
  const [f, setF] = useState({
    table_number: initial?.table_number || "",
    table_name: initial?.table_name || "",
    status: initial?.status === "maintenance" ? "maintenance" : "available",
    id: initial?.id || null,
    active_session: Boolean(initial?.active_session),
  });
  const isEditing = Boolean(f.id);

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit(f);
      }}
      className="space-y-4"
      data-testid="ps5-station-form"
    >
      <Field label="Station Number">
        <input
          required
          value={f.table_number}
          onChange={(e) => setF({ ...f, table_number: e.target.value })}
          placeholder="PS5-1"
          data-testid="ps5-station-number"
          className="form-input"
        />
      </Field>
      <Field label="Station Name">
        <input
          required
          value={f.table_name}
          onChange={(e) => setF({ ...f, table_name: e.target.value })}
          placeholder="PS5-1"
          data-testid="ps5-station-name"
          className="form-input"
        />
      </Field>
      {!f.active_session && (
        <Field label="Status">
          <select
            value={f.status}
            onChange={(e) => setF({ ...f, status: e.target.value })}
            data-testid="ps5-station-status"
            className="form-input"
          >
            <option value="available">Available</option>
            <option value="maintenance">Maintenance</option>
          </select>
        </Field>
      )}
      {f.active_session && (
        <p className="text-xs text-amber-400/90">
          This station has an active session. Its status cannot be changed until the session ends.
        </p>
      )}
      <button
        type="submit"
        data-testid="ps5-station-submit"
        className="w-full h-12 rounded-xl bg-blue-700 hover:bg-blue-800 text-white font-semibold"
      >
        {isEditing ? "Save Changes" : "Add PS5 Station"}
      </button>
      <style>{`.form-input{width:100%;height:46px;padding:0 14px;border-radius:10px;background:#0f0f0f;border:1px solid #262626;color:#fff;outline:none}.form-input:focus{border-color:#2563eb}`}</style>
    </form>
  );
}

function availablePricingModesSafe(modes, selected) {
  return !Array.isArray(modes) || !modes.length || modes.includes(selected);
}

function StartSessionForm({ table, onSubmit, foodOrderId, pricing }) {
  const isPS5 = table.game_type === "ps5";
  const supportedGames = isPS5 ? ["ps5"] : (table.supported_games || (table.table_size === "small" || ["pool", "mini_snooker"].includes(table.game_type) ? ["pool", "mini_snooker"] : ["snooker"]));
  const [step, setStep] = useState(1);
  const [f, setF] = useState({
    game_type: isPS5 ? "ps5" : (supportedGames.includes("snooker") ? "snooker" : "pool"),
    customer_name: "",
    player_names: [],
    phone: "",
    billing_type: "normal",
    pricing_mode: "time_based",
    membership_id: "",
    package_id: "",
    player_count: 2,
    rd_selected: false,
    duration_minutes: 30,
  });
  const gameType = f.game_type;
  const isPool = gameType === "pool";
  const [memberships, setMemberships] = useState([]);
  const [customerPackages, setCustomerPackages] = useState([]);
  const [currentPricing, setCurrentPricing] = useState(pricing || {});
  const [adjustTimingGames, setAdjustTimingGames] = useState({});
  const [adjustChoice, setAdjustChoice] = useState("0");
  const [customAdjustTime, setCustomAdjustTime] = useState(false);
  const [actualStartTime, setActualStartTime] = useState(() => { const d = new Date(Date.now() - new Date().getTimezoneOffset() * 60000); return d.toISOString().slice(0, 16); });
  useEffect(() => { let active = true; api.get("/settings/adjust-timing").then(({data}) => { if (active) setAdjustTimingGames(data?.games || {}); }).catch(() => { if (active) setAdjustTimingGames({}); }); return () => { active = false; }; }, []);
  const needsAdjustTimingStep = !!adjustTimingGames[gameType] && f.billing_type === "normal";
  const [membershipSearch, setMembershipSearch] = useState("");

  // Refresh the saved pricing when the Start Session form opens so stale
  // parent-page state cannot override the latest settings.
  useEffect(() => {
    let active = true;
    setCurrentPricing(pricing || {});
    api.get("/settings/game-pricing")
      .then(({ data }) => { if (active && data) setCurrentPricing(data); })
      .catch((error) => console.error("Could not refresh game pricing:", error));
    return () => { active = false; };
  }, [pricing]);
  const [showMembershipResults, setShowMembershipResults] = useState(false);
  useEffect(() => {
    api.get("/packages").then(({ data }) => {
      setCustomerPackages((Array.isArray(data) ? data : []).filter((item) => item.is_active !== false));
    }).catch(() => setCustomerPackages([]));
  }, []);

  const refreshMemberships = async () => {
    const r = await api.get("/memberships");
    setMemberships(r.data || []);
  };

  useEffect(() => {
    if (!isPS5) return;
    refreshMemberships().catch(() => setMemberships([]));
  }, [isPS5]);

  // The memberships API exposes the member's name, phone and membership ID.
  // Keep the existing eligibility rules and only make the eligible list searchable.
  const eligibleMemberships = memberships.filter(
    (m) =>
      !m.is_expired &&
      Number(m.remaining_seconds_today || 0) > 0 &&
      Number(m.remaining_total_seconds || 0) > 0
  );
  const membershipIdOf = (m) => String(m.id || m.membership_id || "");
  const selectedMembership = memberships.find(
    (m) => membershipIdOf(m) === String(f.membership_id)
  );
  const normalizedMembershipSearch = membershipSearch.trim().toLowerCase();
  const filteredMemberships = eligibleMemberships.filter((m) => {
    if (!normalizedMembershipSearch) return true;
    const searchable = [
      m.member_name,
      m.phone,
      m.membership_id,
      m.id,
    ].filter(Boolean).join(" ").toLowerCase();
    return searchable.includes(normalizedMembershipSearch);
  });
  const gamePackages = customerPackages.filter((pkg) => {
    const allowed = pkg.games || [];
    return !allowed.length || allowed.includes(gameType);
  });
  const selectedPackage = gamePackages.find((pkg) => pkg.id === f.package_id);
  const gameConfig = currentPricing?.game_configs?.[gameType] || {};
  const enabledPricingModes = Array.isArray(gameConfig.enabled_modes) && gameConfig.enabled_modes.length
    ? gameConfig.enabled_modes : ["time_based", "fixed_duration"];

  // Use the configurable pricing matrix first, with legacy fallback only
  // when the matrix does not contain player counts or durations.
  const { playerCounts: availablePlayerCounts, durations: availableDurations } =
    getConfiguredGameOptions(currentPricing, gameType);
  useEffect(() => {
    if (!availablePricingModesSafe(gameConfig.enabled_modes, f.pricing_mode)) {
      const modes = gameConfig.enabled_modes?.length ? gameConfig.enabled_modes : ["time_based", "fixed_duration"];
      setF((old) => ({ ...old, pricing_mode: modes[0] }));
    }
    if (availableDurations.length && !availableDurations.includes(Number(f.duration_minutes))) {
      setF((old) => ({ ...old, duration_minutes: availableDurations[0] }));
    }
    if (availablePlayerCounts.length && !availablePlayerCounts.includes(Number(f.player_count)) && f.billing_type !== "membership") {
      setF((old) => ({ ...old, player_count: availablePlayerCounts[0] }));
    }
  }, [currentPricing, gameType]);
  const selectedPlayerRates = gameConfig.time_based?.players?.[String(f.player_count)] || {};
  const selectedFixedPrices = gameConfig.fixed_duration?.prices?.[String(f.player_count)] || {};
  const timeRatePerMinute = selectedPlayerRates.billing_unit === "hour"
    ? Number(selectedPlayerRates.per_hour || 0) / 60
    : Number(selectedPlayerRates.per_minute ?? 0);
  const fixedMatrixPrice = Number(selectedFixedPrices[String(f.duration_minutes)] ?? 0);
  const hasFixedMatrixPrice = selectedFixedPrices[String(f.duration_minutes)] !== undefined &&
    selectedFixedPrices[String(f.duration_minutes)] !== null;
  // Pricing previews must use saved pricing only. Missing matrix values may use
  // the backend's explicitly returned legacy Pool/PS5 package fields.
  const baseRates = currentPricing?.[gameType]?.players || {};
  const extraMinuteRate = Number(currentPricing?.[gameType]?.extra_minute ?? 0);
  const rdPrice = Number(currentPricing?.rd_price ?? 0);
  const pool30 = Number(currentPricing?.pool?.package_30 ?? 0);
  const pool60 = Number(currentPricing?.pool?.package_60 ?? 0);
  const ps5Price30 = Number(currentPricing?.ps5?.package_30?.[String(f.player_count)] ?? 0);
  const ps5Price60 = Number(currentPricing?.ps5?.package_60?.[String(f.player_count)] ?? 0);
  const ps5FullHours = Math.floor(Number(f.duration_minutes) / 60);
  const ps5HasHalfHour = Number(f.duration_minutes) % 60 === 30;
  const legacyPs5Price = ps5FullHours * ps5Price60 + (ps5HasHalfHour ? ps5Price30 : 0);
  const fixedPriceForDuration = (minutes) => {
    const configured = selectedFixedPrices[String(minutes)];
    if (configured !== undefined && configured !== null) return Number(configured);
    if (isPS5) {
      const fullHours = Math.floor(Number(minutes) / 60);
      const hasHalfHour = Number(minutes) % 60 === 30;
      return fullHours * ps5Price60 + (hasHalfHour ? ps5Price30 : 0);
    }
    if (isPool) return Number(minutes) === 60 ? pool60 : pool30;
    return null;
  };
  const validateStepOne = () => {
    if (f.billing_type === "package") {
      if (!f.package_id || !selectedPackage) {
        toast.error("Select a valid package before continuing");
        return false;
      }
    } else if (f.billing_type === "membership") {
      if (!f.membership_id || !selectedMembership) {
        toast.error("Select a valid membership before continuing");
        return false;
      }
    } else {
      if (!Number.isInteger(Number(f.player_count)) || !availablePlayerCounts.includes(Number(f.player_count))) {
        toast.error("Select a valid number of players");
        return false;
      }
      if (f.pricing_mode === "fixed_duration" &&
          (!Number.isInteger(Number(f.duration_minutes)) || !availableDurations.includes(Number(f.duration_minutes)))) {
        toast.error("Select a valid fixed session duration");
        return false;
      }
    }
    return true;
  };

  const previewAmount = selectedPackage && f.billing_type === "package"
    ? Number(selectedPackage.price || 0)
    : f.billing_type === "normal" && f.pricing_mode === "fixed_duration"
      ? (hasFixedMatrixPrice ? fixedMatrixPrice : isPS5 ? legacyPs5Price : isPool ? (Number(f.duration_minutes) === 60 ? pool60 : pool30) : 0)
      : f.billing_type === "normal" && f.pricing_mode === "time_based"
        ? null
        : isPS5
          ? ps5FullHours * ps5Price60 + (ps5HasHalfHour ? ps5Price30 : 0)
          : isPool
            ? (f.duration_minutes === 60 ? pool60 : pool30)
            : Number(baseRates[f.player_count]) + Math.max(0, f.duration_minutes - 30) * extraMinuteRate + (f.rd_selected ? rdPrice : 0);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (step === 1) {
          if (!validateStepOne()) return;
          setStep(2);
          return;
        }
        if (step === 2 && needsAdjustTimingStep) {
          setStep(3);
          return;
        }
        if (!validateStepOne()) { setStep(1); return; }
        const playerNames = (f.player_names || []).map((name) => String(name || "").trim()).filter(Boolean);
        const customerName = playerNames.join(", ");
        // Capture the adjustment at the exact final Start Session click.
        // Keep seconds so the backend does not round the selected delay down
        // to the start of the minute and subtract extra time.
        const adjustedStart = step === 3 ? (() => {
          const clickedAt = new Date();
          const startAt = adjustChoice === "custom"
            ? new Date(actualStartTime)
            : new Date(clickedAt.getTime() - Number(adjustChoice) * 60 * 1000);
          if (!Number.isFinite(startAt.getTime())) {
            toast.error("Enter a valid custom start time");
            return null;
          }
          const pad = (value) => String(value).padStart(2, "0");
          return `${startAt.getFullYear()}-${pad(startAt.getMonth() + 1)}-${pad(startAt.getDate())}T${pad(startAt.getHours())}:${pad(startAt.getMinutes())}:${pad(startAt.getSeconds())}`;
        })() : null;
        if (step === 3 && !adjustedStart) return;
        onSubmit({ ...f, actual_start_time: adjustedStart, customer_name: customerName, player_names: playerNames, phone: f.phone, game_type: gameType });
      }}
      className="space-y-2.5"
      data-testid="start-session-form"
    >
      {step === 1 && <>
      {!isPS5 && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Field label="Select Game">
            {supportedGames.length > 1 ? <select value={f.game_type} onChange={(e) => { const nextGame = e.target.value; const hasPackages = customerPackages.some((pkg) => pkg.is_active !== false && (!(pkg.games || []).length || (pkg.games || []).includes(nextGame))); const nextConfig = currentPricing?.game_configs?.[nextGame]; const nextModes = nextConfig?.enabled_modes?.length ? nextConfig.enabled_modes : ["time_based", "fixed_duration"]; const { durations: nextDurations, playerCounts: nextPlayers } = getConfiguredGameOptions(currentPricing, nextGame); setF({ ...f, game_type: nextGame, billing_type: f.billing_type === "package" && !hasPackages ? "normal" : f.billing_type, pricing_mode: nextModes.includes(f.pricing_mode) ? f.pricing_mode : nextModes[0], package_id: "", player_count: nextPlayers[0] || 2, duration_minutes: Number(nextDurations[0] || 30), rd_selected: false }); }} className="form-input" data-testid="start-game-type">
              {supportedGames.map((g) => <option key={g} value={g}>{g.replaceAll("_", " ").replace(/\b\w/g, (c) => c.toUpperCase())}</option>)}
            </select> : <div className="form-input flex items-center" data-testid="start-game-type">{(supportedGames[0] || f.game_type).replaceAll("_", " ").replace(/\b\w/g, (c) => c.toUpperCase())}</div>}
          </Field>
          <Field label="Billing Type">
            {gamePackages.length > 0 ? <select value={f.billing_type} onChange={(e) => setF({ ...f, billing_type: e.target.value, package_id: "" })} className="form-input">
              <option value="normal">Timer-based billing</option><option value="package">Package</option>
            </select> : <div className="form-input flex items-center">Timer-based billing</div>}
          </Field>
        </div>
      )}
      {!isPS5 && f.billing_type === "normal" && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {enabledPricingModes.length > 1 && <Field label="Timer-based pricing mode">
            <select value={f.pricing_mode} onChange={(e)=>setF({...f,pricing_mode:e.target.value,duration_minutes:availableDurations[0] || 30})} className="form-input">
              {enabledPricingModes.includes("time_based") && <option value="time_based">Continue normally</option>}
              {enabledPricingModes.includes("fixed_duration") && <option value="fixed_duration">Fixed timing</option>}
            </select>
          </Field>}
          <Field label="Number of Players">
            {availablePlayerCounts.length > 1 ? <select value={f.player_count} onChange={(e) => setF({ ...f, player_count: Number(e.target.value) })} className="form-input">
              {availablePlayerCounts.map((n) => <option key={n} value={n}>{n} players</option>)}
            </select> : <div className="form-input flex items-center">{availablePlayerCounts[0] || f.player_count} players</div>}
          </Field>
        </div>
      )}
      {isPS5 && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Field label="Billing Type">
            {gamePackages.length > 0 ? <select
              value={f.billing_type}
              onChange={(e) => setF({ ...f, billing_type: e.target.value, membership_id: "", player_count: e.target.value === "membership" ? 1 : 2 })}
              className="form-input"
            >
              <option value="normal">Timer-based billing</option>
              <option value="package">Package</option>
              <option value="membership">Membership</option>
            </select> : <select
              value={f.billing_type}
              onChange={(e) => setF({ ...f, billing_type: e.target.value, membership_id: "", player_count: e.target.value === "membership" ? 1 : 2 })}
              className="form-input"
            >
              <option value="normal">Timer-based billing</option>
              <option value="membership">Membership</option>
            </select>}
          </Field>
          {f.billing_type !== "membership" && <Field label="Number of Players">
            {availablePlayerCounts.length > 1 ? <select value={f.player_count} onChange={(e) => setF({ ...f, player_count: Number(e.target.value) })} className="form-input">
              {availablePlayerCounts.map((n) => <option key={n} value={n}>{n} {n === 1 ? "player" : "players"}</option>)}
            </select> : <div className="form-input flex items-center">{availablePlayerCounts[0] || f.player_count} players</div>}
          </Field>}
          {f.billing_type === "normal" && enabledPricingModes.length > 1 && <Field label="Timer-based pricing mode" className="sm:col-span-2">
            <select value={f.pricing_mode} onChange={(e)=>setF({...f,pricing_mode:e.target.value,duration_minutes:availableDurations[0] || 30})} className="form-input">
              {enabledPricingModes.includes("time_based") && <option value="time_based">Continue normally</option>}
              {enabledPricingModes.includes("fixed_duration") && <option value="fixed_duration">Fixed timing</option>}
            </select>
          </Field>}
        </div>
      )}
      {!isPS5 || ["normal", "package"].includes(f.billing_type) ? (
        <>
        {f.billing_type === "package" && (
          <Field label="Select Package">
            <select value={f.package_id} onChange={(e) => {
              const selected = gamePackages.find((pkg) => pkg.id === e.target.value);
              setF({
                ...f,
                package_id: e.target.value,
                duration_minutes: Number(selected?.duration_minutes || f.duration_minutes),
                player_count: Number(selected?.player_limit || f.player_count),
                rd_selected: false,
              });
            }} className="form-input" required>
              <option value="">Choose a {gameType.replaceAll("_", " ")} package</option>
              {gamePackages.map((pkg) => <option key={pkg.id} value={pkg.id}>{pkg.name} · {pkg.duration_minutes ? `${pkg.duration_minutes} min` : "Duration not set"} · {pkg.player_limit ? `up to ${pkg.player_limit} players` : "flexible players"} · ₹{pkg.price}</option>)}
            </select>
            {selectedPackage && <p className="mt-1 text-[11px] text-green-400">Package settings will automatically set the session duration, player count and price.</p>}
          </Field>
        )}
        <div className="space-y-2.5">

          {isPS5 ? (
            <>
            {f.billing_type !== "package" && f.pricing_mode === "fixed_duration" && <Field label="Initial Countdown Duration">
              <select
                value={f.duration_minutes}
                onChange={(e) => setF({ ...f, duration_minutes: Number(e.target.value) })}
                className="form-input"
              >
                {availableDurations.map((n) => (
                  <option key={n} value={n}>
                    {n === 30 ? "30 minutes" : n % 60 === 0 ? `${n / 60} ${n === 60 ? "hour" : "hours"}` : `${Math.floor(n / 60)} hour 30 minutes`}
                    {fixedPriceForDuration(n) !== null ? ` — ${inr(fixedPriceForDuration(n))}` : ""}
                  </option>
                ))}
              </select>
            </Field>}
            </>
          ) : isPool ? (
            <>

            {f.billing_type !== "package" && f.pricing_mode === "fixed_duration" && <Field label="Initial Package">
              <select
                value={f.duration_minutes}
                onChange={(e) => setF({ ...f, duration_minutes: Number(e.target.value) })}
                className="form-input"
              >
                {availableDurations.map((n) => <option key={n} value={n}>{n} minutes — {inr(fixedPriceForDuration(n) ?? 0)}</option>)}
              </select>
            </Field>}
            </>
          ) : (
            <>

              {f.billing_type !== "package" && f.pricing_mode === "fixed_duration" && <Field label="Initial Timer Duration">
                <select
                  value={f.duration_minutes}
                  onChange={(e) => setF({ ...f, duration_minutes: Number(e.target.value) })}
                  className="form-input"
                >
                  {availableDurations.map((n) => <option key={n} value={n}>{n} minutes{fixedPriceForDuration(n) !== null ? ` — ${inr(fixedPriceForDuration(n))}` : ""}</option>)}
                </select>
              </Field>}
              <label className="flex items-center gap-3 p-3 rounded-xl bg-[#0f0f0f] border border-[#262626] text-sm">
                <input
                  type="checkbox"
                  checked={f.rd_selected}
                  onChange={(e) => setF({ ...f, rd_selected: e.target.checked })}
                  className="w-4 h-4 accent-green-600"
                />
                <span className="flex-1">R.D. add-on</span>
                <span className="font-semibold text-amber-300">+₹{rdPrice} once</span>
              </label>
            </>
          )}

        </div>
        </>
      ) : (
        <div className="space-y-3">
          <Field label="Select Membership">
            <div className="relative">
              <div className="relative">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-500 pointer-events-none" />
                <input
                  type="search"
                  value={membershipSearch}
                  onFocus={() => setShowMembershipResults(Boolean(membershipSearch.trim()))}
                  onChange={(e) => {
                    setMembershipSearch(e.target.value);
                    setShowMembershipResults(true);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") setShowMembershipResults(false);
                  }}
                  placeholder="Search by member name, phone or membership ID"
                  autoComplete="off"
                  aria-label="Search memberships by member name, phone or membership ID"
                  aria-expanded={Boolean(showMembershipResults && normalizedMembershipSearch)}
                  aria-controls="ps5-membership-search-results"
                  className="form-input"
                  style={{ paddingLeft: "40px" }}
                  data-testid="membership-search"
                />
              </div>

              {showMembershipResults && normalizedMembershipSearch && (
                <div className="mt-2">
                  <div className="px-1 pb-1 text-xs text-gray-400" aria-live="polite">
                    {filteredMemberships.length} {filteredMemberships.length === 1 ? "member" : "members"} found
                  </div>
                  <div
                    id="ps5-membership-search-results"
                    role="listbox"
                    aria-label="Matching active memberships"
                    className="max-h-56 overflow-y-auto overscroll-contain rounded-xl border border-[#303030] bg-[#101010] shadow-lg"
                  >
                  {filteredMemberships.length > 0 ? (
                    filteredMemberships.map((m) => {
                      const memberId = membershipIdOf(m);
                      const isSelected = String(f.membership_id) === memberId;
                      return (
                        <button
                          key={memberId}
                          type="button"
                          role="option"
                          aria-selected={isSelected}
                          onClick={() => {
                            setF({
                              ...f,
                              membership_id: memberId,
                              phone: String(m.phone || "").replace(/\D/g, "").slice(0, 10),
                            });
                            setMembershipSearch("");
                            setShowMembershipResults(false);
                          }}
                          className={`w-full px-3 py-3 text-left border-b border-[#242424] last:border-b-0 hover:bg-[#1c1c1c] transition-colors ${
                            isSelected ? "bg-green-900/20" : ""
                          }`}
                          data-testid={`membership-option-${memberId}`}
                        >
                          <div className="flex items-center justify-between gap-3">
                            <span className="font-semibold text-sm text-white truncate">
                              {m.member_name || "Unnamed member"}
                            </span>
                            <span className="text-xs text-green-400 shrink-0">
                              {Math.floor(Number(m.remaining_seconds_today || 0) / 60)} min left today
                            </span>
                          </div>
                          <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs text-gray-400">
                            <span>{m.phone || "No phone number"}</span>
                            <span>{m.plan || "Membership"}</span>
                            <span className="font-mono">ID: {m.membership_id || m.id}</span>
                          </div>
                        </button>
                      );
                    })
                  ) : (
                    <p className="px-3 py-4 text-sm text-gray-400">
                      {eligibleMemberships.length === 0
                        ? "No active memberships with available balance."
                        : "No matching members found. Try another name, phone number or ID."}
                    </p>
                  )}
                  </div>
                </div>
              )}

              {selectedMembership && (
                <div className="mt-[3px] flex items-center justify-between gap-3 rounded-lg border border-green-800/50 bg-green-900/10 px-3 py-2">
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-green-400 truncate">
                      {selectedMembership.member_name}
                    </div>
                    <div className="text-xs text-gray-400 truncate">
                      {selectedMembership.phone || "No phone number"} · {selectedMembership.plan} membership
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setF({ ...f, membership_id: "", phone: "" });
                      setMembershipSearch("");
                      setShowMembershipResults(false);
                    }}
                    className="text-xs font-semibold text-gray-300 hover:text-white shrink-0"
                  >
                    Remove
                  </button>
                </div>
              )}
            </div>
          </Field>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Field label="Number of Players">
              <select value={f.player_count} onChange={(e) => setF({ ...f, player_count: Number(e.target.value) })} className="form-input">
                {[1, 2, 3, 4].map((n) => <option key={n} value={n}>{n} {n === 1 ? "player" : "players"}</option>)}
              </select>
            </Field>
            <div className="rounded-xl bg-amber-900/10 border border-amber-700/30 px-3 py-2">
              <div className="text-[11px] font-semibold text-amber-300 uppercase tracking-wide">Extra player charge</div>
              <div className="mt-1 text-sm font-semibold text-white">
                {f.player_count === 1 ? "Included" : `+₹${({2:70,3:170,4:240}[f.player_count])} per session`}
              </div>
              <div className="text-[11px] text-gray-400">Member included · charged at session end</div>
            </div>
          </div>
          {selectedMembership && (
            <div className="rounded-xl bg-[#0f0f0f] border border-green-800/50 px-3 py-2.5">
              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 mb-2">
                <span className="text-sm font-semibold text-green-400">{selectedMembership.plan} Membership</span>
                <span className="text-[11px] text-gray-500">Expires {new Date(selectedMembership.expires_at).toLocaleDateString("en-IN")}</span>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                <div>
                  <div className="text-[10px] uppercase tracking-wide text-gray-500">Package left</div>
                  <div className="text-sm font-semibold text-white">
                    {Math.floor((selectedMembership.remaining_total_seconds || 0) / 3600)}h {Math.floor(((selectedMembership.remaining_total_seconds || 0) % 3600) / 60)}m
                  </div>
                  <div className="text-[10px] text-gray-500">of {selectedMembership.total_hours || 0}h</div>
                </div>
                <div>
                  <div className="text-[10px] uppercase tracking-wide text-gray-500">Today left</div>
                  <div className="text-sm font-semibold text-green-400">{Math.floor(selectedMembership.remaining_seconds_today / 60)} min</div>
                  <div className="text-[10px] text-gray-500">of 2h daily limit</div>
                </div>
                <div>
                  <div className="text-[10px] uppercase tracking-wide text-gray-500">Used today</div>
                  <div className="text-sm font-semibold text-white">{Math.floor(selectedMembership.used_seconds_today / 60)} min</div>
                </div>
                <div>
                  <div className="text-[10px] uppercase tracking-wide text-gray-500">Daily limit</div>
                  <div className="text-sm font-semibold text-white">2 hours</div>
                </div>
              </div>
            </div>
          )}
          {memberships.length === 0 && <p className="text-sm text-amber-400">No active memberships found. Add a member first.</p>}
        </div>
      )}
      </>}
      {step === 2 && <>
      <div className="space-y-3">
        <div className="text-sm font-semibold text-white">Player Names (optional)</div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {Array.from({ length: Number(f.player_count || 1) }, (_, index) => (
            <Field key={index} label={`Player ${index + 1} Name (optional)`}>
              <input
                value={f.player_names?.[index] || ""}
                onChange={(e) => setF((old) => {
                  const names = [...(old.player_names || [])];
                  names[index] = e.target.value;
                  return { ...old, player_names: names };
                })}
                data-testid={`start-player-name-${index + 1}`}
                className="form-input"
                placeholder={`Enter player ${index + 1} name`}
                autoComplete="off"
              />
            </Field>
          ))}
        </div>
        <Field label="Phone Number (optional)">
          <input
            type="tel"
            value={f.phone}
            onChange={(e) => setF((old) => ({ ...old, phone: e.target.value.replace(/\D/g, "").slice(0, 10) }))}
            data-testid="start-customer-phone"
            className="form-input"
            placeholder="10-digit mobile number"
            inputMode="numeric"
            maxLength={10}
            pattern="[6-9][0-9]{9}"
            title="Enter a valid 10-digit Indian mobile number, or leave this field blank."
            autoComplete="tel-national"
          />
          <p className="mt-1 text-[11px] text-gray-500">Optional. Enter a valid 10-digit Indian mobile number if you want to save a contact number.</p>
        </Field>
      </div>
      <div className="rounded-lg border border-green-700/30 bg-green-700/10 px-3 py-2 text-xs text-green-200">A 4-digit customer PIN is generated automatically for every session. Staff can view it in Sessions.</div>
      <div className="grid grid-cols-2 gap-3">
        <button
          type="button"
          onClick={() => setStep(1)}
          className="h-11 rounded-xl border border-[#333] bg-[#1b1b1b] hover:bg-[#242424] text-gray-200 font-semibold"
          data-testid="start-session-previous"
        >
          Previous
        </button>
        <button
          type="submit"
          disabled={
            (isPS5 && f.billing_type === "membership" && !f.membership_id) ||
            (f.billing_type !== "package" && f.billing_type !== "membership" &&
              (!availablePlayerCounts.includes(Number(f.player_count)) ||
               !availableDurations.includes(Number(f.duration_minutes))))
          }
          data-testid="confirm-start-session"
          className="sticky bottom-0 z-10 w-full h-11 rounded-xl bg-green-700 hover:bg-green-800 disabled:opacity-40 text-white font-semibold shadow-[0_-8px_18px_rgba(20,20,20,0.9)]"
        >
          {needsAdjustTimingStep ? "Next: Adjust Timing" : (isPS5 && f.billing_type === "membership"
            ? "Start PS5 with Membership"
            : `Start ${gameType.replaceAll("_", " ")} Timer`)}
        </button>
      </div>
      </>}
      {step === 3 && <>
        <div className="rounded-xl border border-amber-700/30 bg-amber-900/10 p-4 space-y-4">
          <div><h3 className="font-semibold text-white">Adjust actual start time</h3><p className="mt-1 text-xs text-gray-400">Choose a preset or select a custom start time.</p></div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">{[0, 5, 10, 15].map(minutes => <button key={minutes} type="button" onClick={() => { setAdjustChoice(String(minutes)); setCustomAdjustTime(false); }} className={`rounded-xl border px-2 py-3 text-sm font-semibold ${adjustChoice === String(minutes) && !customAdjustTime ? "border-green-500 bg-green-900/30 text-green-300" : "border-[#383838] bg-[#101010] text-gray-300"}`}>{minutes === 0 ? "Just now" : `${minutes} minutes ago`}</button>)}</div>
          <button type="button" onClick={() => { setAdjustChoice("custom"); setCustomAdjustTime(true); setActualStartTime(() => { const d = new Date(Date.now() - new Date().getTimezoneOffset() * 60000); return d.toISOString().slice(0, 16); }); }} className={`w-full rounded-xl border px-4 py-3 text-sm font-semibold ${customAdjustTime ? "border-green-500 bg-green-900/30 text-green-300" : "border-[#383838] bg-[#101010] text-gray-300"}`}>Choose custom date & time</button>
          {customAdjustTime && <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-xl border border-[#333] bg-[#101010] p-3">
            <Field label="Session date"><input type="date" value={actualStartTime.slice(0, 10)} max={(() => { const d = new Date(Date.now() - new Date().getTimezoneOffset() * 60000); return d.toISOString().slice(0, 10); })()} onChange={e => setActualStartTime(`${e.target.value}T${actualStartTime.slice(11, 16) || "00:00"}`)} className="form-input w-full min-h-11" style={{ colorScheme: "dark" }} /></Field>
            <Field label="Start time"><input type="time" value={actualStartTime.slice(11, 16)} onChange={e => setActualStartTime(`${actualStartTime.slice(0, 10)}T${e.target.value}`)} className="form-input w-full min-h-11" style={{ colorScheme: "dark" }} /></Field>
            <p className="sm:col-span-2 text-[11px] text-gray-500">Choose the date and time the session actually began. Future times are not allowed.</p>
          </div>}
          {!customAdjustTime && <p className="text-xs text-gray-500">{adjustChoice === "0" ? "Session will start from the current time." : `Session start will be set to ${adjustChoice} minutes before now.`}</p>}
        </div>
        <div className="grid grid-cols-2 gap-3"><button type="button" onClick={() => setStep(2)} className="h-11 rounded-xl border border-[#333] bg-[#1b1b1b] text-gray-200 font-semibold">Previous</button><button type="submit" disabled={customAdjustTime && !actualStartTime} className="h-11 rounded-xl bg-green-700 hover:bg-green-800 text-white font-semibold">Start session</button></div>
      </>}
      {step === 1 && ["normal", "package"].includes(f.billing_type) && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#262626] bg-[#0f0f0f] px-3 py-2.5">
          <div className="min-w-0">
            <div className="text-[10px] uppercase tracking-wider text-gray-500">Selected game</div>
            <div className="text-base font-bold text-green-400 capitalize">{gameType.replaceAll("_", " ")}</div>
            <div className="text-[11px] text-gray-500">{f.pricing_mode === "fixed_duration" ? `${f.duration_minutes} minute fixed session` : "Timer-based session"}</div>
          </div>
          <div className="text-right shrink-0">
            <div className="text-[10px] uppercase tracking-wider text-gray-500">{f.pricing_mode === "fixed_duration" ? "Session price" : "Rate"}</div>
            <div className="text-lg font-bold text-green-400">
              {f.billing_type === "package" && selectedPackage
                ? inr(Number(selectedPackage.price || 0))
                : f.pricing_mode === "fixed_duration"
                  ? inr(previewAmount)
                  : selectedPlayerRates.billing_unit === "hour"
                    ? `${inr(Number(selectedPlayerRates.per_hour || 0))}/hour`
                    : `${inr(Number(selectedPlayerRates.per_minute || 0))}/minute`}
            </div>
          </div>
        </div>
      )}
      {step === 1 && (
        <button
          type="button"
          onClick={() => { if (validateStepOne()) setStep(2); }}
          className="w-full h-11 rounded-xl bg-green-700 hover:bg-green-800 text-white font-semibold"
          data-testid="start-session-next"
        >
          Next
        </button>
      )}
      <style>{`.form-input{width:100%;height:40px;padding:7px 12px;border-radius:10px;background:#0f0f0f;border:1px solid #262626;color:#fff;outline:none}.form-input:focus{border-color:#15803d}`}</style>
    </form>
  );
}

function Field({ label, children }) {
  return (
    <div>
      <div className="text-[11px] uppercase tracking-wider text-gray-400 font-semibold mb-1.5">
        {label}
      </div>
      {children}
    </div>
  );
}
 