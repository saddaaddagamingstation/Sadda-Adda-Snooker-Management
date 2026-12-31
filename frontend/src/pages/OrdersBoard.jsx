import { useCallback, useEffect, useRef, useState } from "react";
import { RefreshCw, Check, X, Clock3, UtensilsCrossed, Gamepad2 } from "lucide-react";
import api, { inr, formatApiErrorDetail } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { toast } from "sonner";

function OrderCard({ order, type, onDecision, busy }) {
  const isQr = type === "qr";
  return (
    <article className="rounded-xl border border-[#303030] bg-[#111] p-4 space-y-3" data-testid={`order-card-${type}-${order.id}`}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="font-semibold text-white truncate">{order.customer_name || "Walk-in Customer"}</div>
          <div className="text-xs text-gray-500 mt-1">{isQr ? `Table ${order.table_number ?? "—"}` : "Food only"} · #{String(order.id).slice(0, 8)}</div>
        </div>
        <span className={`shrink-0 text-[10px] uppercase tracking-wider rounded-full px-2 py-1 ${isQr ? "bg-blue-950 text-blue-300" : "bg-amber-950 text-amber-300"}`}>{isQr ? "Table order" : "Food only"}</span>
      </div>
      <div className="space-y-1.5">
        {(order.items || []).map((item, index) => (
          <div key={`${item.snack_id || item.name}-${index}`} className="flex justify-between gap-3 text-sm">
            <span className="text-gray-300">{item.name} <span className="text-gray-500">× {item.quantity}</span></span>
            <span className="text-gray-400">{inr(item.subtotal ?? Number(item.price || 0) * Number(item.quantity || 0))}</span>
          </div>
        ))}
      </div>
      <div className="flex items-center justify-between border-t border-[#292929] pt-3">
        <div><div className="text-[10px] uppercase tracking-wider text-gray-500">Total</div><div className="font-bold text-green-400">{inr(order.total)}</div></div>
        {isQr ? (
          <div className="flex gap-2">
            <button disabled={busy} onClick={() => onDecision(order, "rejected")} className="h-9 px-3 rounded-lg border border-red-900 text-red-300 hover:bg-red-950 disabled:opacity-50"><X className="w-4 h-4" /></button>
            <button disabled={busy} onClick={() => onDecision(order, "accepted")} className="h-9 px-3 rounded-lg bg-green-700 hover:bg-green-600 text-white flex items-center gap-1.5 disabled:opacity-50"><Check className="w-4 h-4" /> Accept</button>
          </div>
        ) : <span className="text-xs text-gray-500">Manage in Food Orders tab</span>}
      </div>
    </article>
  );
}

export default function OrdersBoard() {
  const { can } = useAuth();
  const canViewQr = can("view_sessions");
  const canViewFood = can("view_food_orders");
  const [qrOrders, setQrOrders] = useState([]);
  const [foodOrders, setFoodOrders] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busyId, setBusyId] = useState("");
  const inFlight = useRef(false);

  const refresh = useCallback(async (silent = false) => {
    if (inFlight.current) return;
    inFlight.current = true;
    try {
      const tasks = [];
      if (canViewQr) tasks.push(api.get("/qr-snack-orders/pending").then(r => ["qr", r.data]).catch(e => { throw e; }));
      if (canViewFood) tasks.push(api.get("/food-orders/pending").then(r => ["food", r.data]).catch(e => { throw e; }));
      const results = await Promise.all(tasks);
      for (const [kind, rows] of results) {
        if (kind === "qr") setQrOrders(Array.isArray(rows) ? rows : []);
        if (kind === "food") setFoodOrders(Array.isArray(rows) ? rows : []);
      }
      setError("");
    } catch (e) {
      const message = formatApiErrorDetail(e.response?.data?.detail) || "Unable to load customer orders.";
      if (!silent) { setError(message); toast.error(message); }
    } finally { inFlight.current = false; setLoading(false); }
  }, [canViewQr, canViewFood]);

  useEffect(() => {
    refresh();
    const timer = setInterval(() => { if (document.visibilityState === "visible") refresh(true); }, 12000);
    const wake = () => { if (document.visibilityState === "visible") refresh(true); };
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("focus", wake);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", wake); window.removeEventListener("focus", wake); };
  }, [refresh]);

  const decide = async (order, decision) => {
    setBusyId(order.id);
    try {
      await api.post(`/qr-snack-orders/${encodeURIComponent(order.id)}/decision`, { decision });
      setQrOrders(current => current.filter(item => item.id !== order.id));
      toast.success(decision === "accepted" ? "Order accepted and added to the session." : "Order rejected.");
    } catch (e) { toast.error(formatApiErrorDetail(e.response?.data?.detail) || "Could not update order."); }
    finally { setBusyId(""); }
  };

  const total = qrOrders.length + foodOrders.length;
  return (
    <div className="space-y-5" data-testid="customer-orders-board">
      <div className="flex items-end justify-between gap-3 flex-wrap">
        <div><div className="text-xs uppercase tracking-[0.25em] text-green-500 font-bold mb-2">Live order queue</div><h2 className="text-2xl sm:text-3xl font-bold">Customer Orders</h2><p className="text-sm text-gray-400 mt-1">Incoming table and food-only orders in one place.</p></div>
        <button onClick={() => refresh()} className="h-10 px-3 rounded-xl bg-[#141414] border border-[#303030] flex items-center gap-2 text-sm"><RefreshCw className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} /> Refresh</button>
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
        <div className="rounded-xl bg-[#141414] border border-[#292929] p-4"><div className="text-xs text-gray-500">New orders</div><div className="text-2xl font-bold mt-1">{total}</div></div>
        <div className="rounded-xl bg-[#141414] border border-[#292929] p-4"><div className="text-xs text-gray-500">Table orders</div><div className="text-2xl font-bold mt-1">{qrOrders.length}</div></div>
        <div className="rounded-xl bg-[#141414] border border-[#292929] p-4 col-span-2 sm:col-span-1"><div className="text-xs text-gray-500">Food-only orders</div><div className="text-2xl font-bold mt-1">{foodOrders.length}</div></div>
      </div>
      {error && <div className="rounded-xl border border-red-900 bg-red-950/30 p-3 text-sm text-red-300">{error}</div>}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
        <section className="rounded-2xl border border-[#292929] bg-[#0d0d0d] p-4 min-h-64">
          <div className="flex items-center justify-between mb-4"><h3 className="font-semibold flex items-center gap-2"><Gamepad2 className="w-4 h-4 text-blue-400" /> Table / QR orders</h3><span className="text-xs text-gray-500">{qrOrders.length} new</span></div>
          <div className="space-y-3">{loading && qrOrders.length === 0 ? <div className="text-sm text-gray-500 py-8 text-center">Loading orders…</div> : qrOrders.length ? qrOrders.map(order => <OrderCard key={order.id} order={order} type="qr" onDecision={decide} busy={busyId === order.id} />) : <div className="text-sm text-gray-500 py-8 text-center">No new table orders.</div>}</div>
        </section>
        <section className="rounded-2xl border border-[#292929] bg-[#0d0d0d] p-4 min-h-64">
          <div className="flex items-center justify-between mb-4"><h3 className="font-semibold flex items-center gap-2"><UtensilsCrossed className="w-4 h-4 text-amber-400" /> Food-only orders</h3><span className="text-xs text-gray-500">{foodOrders.length} waiting</span></div>
          <div className="space-y-3">{loading && foodOrders.length === 0 ? <div className="text-sm text-gray-500 py-8 text-center">Loading orders…</div> : foodOrders.length ? foodOrders.map(order => <OrderCard key={order.id} order={order} type="food" />) : <div className="text-sm text-gray-500 py-8 text-center">No new food-only orders.</div>}</div>
        </section>
      </div>
      <p className="text-xs text-gray-500 flex items-center gap-1"><Clock3 className="w-3.5 h-3.5" /> Automatically refreshes every 12 seconds while this page is open.</p>
    </div>
  );
}
