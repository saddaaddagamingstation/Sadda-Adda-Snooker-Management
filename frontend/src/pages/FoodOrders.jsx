import { useEffect, useRef, useState } from "react";
import OrdersBoard from "@/pages/OrdersBoard";
import { Play, RefreshCw, Trash2, UtensilsCrossed } from "lucide-react";
import { useNavigate } from "react-router-dom";
import api, { inr, formatApiErrorDetail } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { toast } from "sonner";

export default function FoodOrders() {
  const navigate = useNavigate();
  const { can } = useAuth();
  const canComplete = can("food_orders_complete");
  const canCancel = can("food_orders_cancel");
  const canStartTable = can("food_orders_start_table");

  const [activeView, setActiveView] = useState("board");
  const [orders, setOrders] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [checkoutOrder, setCheckoutOrder] = useState(null);
  const [discount, setDiscount] = useState(0);
  const [paymentMethod, setPaymentMethod] = useState("UPI");
  const [saving, setSaving] = useState(false);
  const [billingType, setBillingType] = useState("normal");
  const [customerSearch, setCustomerSearch] = useState("");
  const [customerResults, setCustomerResults] = useState([]);
  const [selectedCustomer, setSelectedCustomer] = useState(null);
  const [customerLoading, setCustomerLoading] = useState(false);
  const [paymentNow, setPaymentNow] = useState(false);
  const [paymentReceived, setPaymentReceived] = useState("");
  const [creditPaymentMethod, setCreditPaymentMethod] = useState("cash");
  const [creditIdempotencyKey, setCreditIdempotencyKey] = useState("");
  const ordersLoadInFlightRef = useRef(false);

  const loadOrders = async ({ silent = false } = {}) => {
    if (ordersLoadInFlightRef.current) return;
    ordersLoadInFlightRef.current = true;
    try {
      if (!silent) setLoading(true);
      const { data } = await api.get("/food-orders/pending");
      setOrders(data);
      setError("");
    } catch (e) {
      const message =
        formatApiErrorDetail(e.response?.data?.detail) ||
        "Unable to load pending food orders. Please try again.";
      // A failed background refresh must not replace already displayed orders.
      if (!silent && orders.length === 0) {
        setError(message);
      } else if (!silent) {
        toast.error(message);
      }
    } finally {
      ordersLoadInFlightRef.current = false;
      setLoading(false);
    }
  };

  useEffect(() => {
    if (activeView !== "pending") return undefined;
    void loadOrders();
    const interval = setInterval(() => {
      if (document.visibilityState === "visible") {
        void loadOrders({ silent: true });
      }
    }, 20000);

    const refreshWhenVisible = () => {
      if (document.visibilityState === "visible") {
        void loadOrders({ silent: true });
      }
    };
    document.addEventListener("visibilitychange", refreshWhenVisible);
    window.addEventListener("focus", refreshWhenVisible);

    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
      window.removeEventListener("focus", refreshWhenVisible);
    };
  }, [activeView]);

  useEffect(() => {
    const query = customerSearch.trim();
    if (!checkoutOrder || billingType !== "credit" || query.length < 2 || selectedCustomer) {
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
  }, [checkoutOrder, billingType, customerSearch, selectedCustomer]);

  const cancelOrder = async (order) => {
    if (!canCancel) return;
    if (!order?.id) {
      toast.error("This order has no valid ID. Refresh and try again.");
      return;
    }

    const customer = order.customer_name || "Walk-in Customer";
    const orderLabel = order.id.slice(0, 8);
    const confirmed = window.confirm(
      `Cancel this pending order?\n\n${customer}\nOrder #${orderLabel}\nAmount: ${inr(order.total)}\n\nOnly this pending order will be cancelled.`
    );

    if (!confirmed) return;

    try {
      await api.delete(`/food-orders/${encodeURIComponent(order.id)}`);

      // Remove only the exact order whose ID was sent to the API.
      setOrders((current) => current.filter((item) => item.id !== order.id));
      toast.success(`Order #${orderLabel} cancelled`);
    } catch (e) {
      toast.error(
        formatApiErrorDetail(e.response?.data?.detail) ||
          "Unable to cancel this order. Refresh and try again."
      );
    }
  };

  const completeFoodOnly = async () => {
    if (!canComplete || !checkoutOrder) return;
    if (billingType === "credit" && !selectedCustomer) {
      toast.error("Search and select a credit customer first.");
      return;
    }
    const finalTotal = Math.max(Number(checkoutOrder.total) - Number(discount || 0), 0);
    const received = paymentNow ? Math.max(0, Number(paymentReceived || 0)) : 0;
    if (billingType === "credit" && paymentNow && (!Number.isFinite(Number(paymentReceived)) || Number(paymentReceived) <= 0)) {
      toast.error("Enter the amount received, or select No payment.");
      return;
    }
    try {
      setSaving(true);
      const { data } = await api.post(`/food-orders/${checkoutOrder.id}/complete`, {
        discount: Number(discount) || 0,
        payment_method: paymentMethod,
        billing_type: billingType,
        credit_customer_id: billingType === "credit" ? selectedCustomer.id : null,
        payment_received: billingType === "credit" ? received : 0,
        credit_payment_method: creditPaymentMethod,
        idempotency_key: billingType === "credit" ? creditIdempotencyKey : null,
      });
      toast.success(billingType === "credit"
        ? `Added to ${selectedCustomer.name}'s credit · ${inr(data.credit_remaining || 0)} due`
        : `Sale completed · ${inr(data.final_total)}`);
      setCheckoutOrder(null);
      setDiscount(0);
      setPaymentMethod("UPI");
      setBillingType("normal");
      setCustomerSearch("");
      setCustomerResults([]);
      setSelectedCustomer(null);
      setPaymentNow(false);
      setPaymentReceived("");
      setCreditIdempotencyKey("");
      loadOrders();
    } catch (e) {
      toast.error(formatApiErrorDetail(e.response?.data?.detail));
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
    <div className="space-y-6" data-testid="food-orders-page">
      <div className="flex gap-2 border-b border-[#262626] pb-3" role="tablist" aria-label="Food order views">
        <button type="button" role="tab" aria-selected={activeView === "board"} onClick={() => setActiveView("board")} className={`px-4 py-2 rounded-lg text-sm font-semibold ${activeView === "board" ? "bg-green-700 text-white" : "bg-[#141414] text-gray-400 hover:text-white"}`}>Orders Board</button>
        <button type="button" role="tab" aria-selected={activeView === "pending"} onClick={() => setActiveView("pending")} className={`px-4 py-2 rounded-lg text-sm font-semibold ${activeView === "pending" ? "bg-green-700 text-white" : "bg-[#141414] text-gray-400 hover:text-white"}`}>Pending Food Orders</button>
      </div>
      {activeView === "board" ? <OrdersBoard /> : <>
      {/* Existing pending food-order workflow is intentionally preserved below. */}
      {/* Header */}
      <div className="flex items-end justify-between gap-4 flex-wrap">
        <div>
          <div className="text-xs uppercase tracking-[0.25em] text-green-500 font-bold mb-2">
            Food & Drinks
          </div>

          <h1 className="text-3xl sm:text-4xl font-bold tracking-tight">
            Pending Orders
          </h1>

          <p className="text-gray-400 mt-2 text-sm">
            Food orders waiting to be attached to a table.
          </p>
        </div>

        <button
          onClick={loadOrders}
          className="w-10 h-10 rounded-xl bg-[#141414] border border-[#262626] hover:bg-[#1c1c1c] flex items-center justify-center"
          title="Refresh"
        >
          <RefreshCw
            className={`w-4 h-4 ${
              loading ? "animate-spin" : ""
            }`}
          />
        </button>
      </div>

      {/* Summary */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">

        <div className="bg-[#141414] border border-[#262626] rounded-2xl p-5">
          <div className="text-xs uppercase tracking-wider text-gray-500 font-bold">
            Pending Orders
          </div>

          <div className="text-3xl font-bold mt-2">
            {orders.length}
          </div>
        </div>

        <div className="bg-[#141414] border border-[#262626] rounded-2xl p-5">
          <div className="text-xs uppercase tracking-wider text-gray-500 font-bold">
            Pending Food Value
          </div>

          <div className="text-3xl font-bold text-green-400 mt-2">
            {inr(
              orders.reduce(
                (sum, order) => sum + Number(order.total || 0),
                0
              )
            )}
          </div>
        </div>

      </div>

      {/* Orders */}
      <div className="bg-[#141414] border border-[#262626] rounded-2xl overflow-hidden">

        <div className="px-5 py-4 border-b border-[#262626] flex items-center justify-between">
          <div className="font-semibold">
            Orders Waiting for a Table
          </div>

          <div className="text-xs text-gray-500">
            Auto-refreshes every 20 seconds
          </div>
        </div>

        {loading ? (
          <div className="p-5 space-y-4" aria-label="Loading food orders">
            {Array.from({ length: 3 }).map((_, index) => (
              <div key={index} className="flex flex-col lg:flex-row gap-5 rounded-xl border border-[#262626] p-5 animate-pulse">
                <div className="space-y-2 lg:w-48">
                  <div className="h-4 w-32 rounded bg-[#262626]" />
                  <div className="h-3 w-20 rounded bg-[#202020]" />
                </div>
                <div className="flex-1 flex gap-2">
                  <div className="h-12 w-24 rounded-lg bg-[#202020]" />
                  <div className="h-12 w-24 rounded-lg bg-[#202020]" />
                </div>
                <div className="h-6 w-20 rounded bg-[#262626]" />
                <div className="h-10 w-36 rounded-lg bg-[#202020]" />
              </div>
            ))}
          </div>
        ) : error ? (
          <div className="p-14 text-center">
            <div className="font-semibold text-white">Unable to load food orders</div>
            <div className="text-sm text-gray-400 mt-2">{error}</div>
            <button
              onClick={() => loadOrders()}
              className="mt-5 h-10 px-5 rounded-xl bg-green-700 hover:bg-green-800 text-white text-sm font-semibold"
            >
              Retry
            </button>
          </div>
        ) : orders.length === 0 ? (
          <div className="p-14 text-center">
            <div className="text-gray-500">
              No pending food orders
            </div>

            <div className="text-sm text-gray-600 mt-1">
              New food orders will appear here.
            </div>
          </div>
        ) : (
          <div className="divide-y divide-[#262626]">

            {orders.map((order) => (
              <div
                key={order.id}
                className="px-5 py-5 hover:bg-[#181818] transition-colors"
              >

                <div className="flex flex-col lg:flex-row lg:items-center gap-5">

                  {/* Customer */}
                  <div className="lg:w-48 shrink-0">

                    <div className="font-semibold">
                      {order.customer_name || "Walk-in Customer"}
                    </div>

                    <div className="text-[11px] text-gray-600 font-mono mt-1">
                      #{order.id.slice(0, 8)}
                    </div>

                    {order.created_at && (
                      <div className="text-xs text-gray-600 mt-2">
                        {new Date(
                          order.created_at
                        ).toLocaleTimeString([], {
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </div>
                    )}

                  </div>

                  {/* Items */}
                  <div className="flex-1 flex flex-wrap gap-2">

                    {order.items?.map((item, index) => (
                      <div
                        key={`${order.id}-${index}`}
                        className="px-3 py-2 rounded-lg bg-[#0f0f0f] border border-[#262626]"
                      >
                        <div className="text-sm">
                          {item.name}
                        </div>

                        <div className="text-xs text-gray-500">
                          × {item.quantity}
                        </div>
                      </div>
                    ))}

                  </div>

                  {/* Total */}
                  <div className="lg:w-24 shrink-0">

                    <div className="text-xs text-gray-600 uppercase tracking-wider">
                      Total
                    </div>

                    <div className="text-xl font-bold text-green-400 mt-1">
                      {inr(order.total)}
                    </div>

                  </div>

                  {/* Actions */}
<div className="flex gap-2 lg:w-auto shrink-0">

  {canComplete && <button
    onClick={() => {
      setCheckoutOrder(order);
      setDiscount(0);
      setPaymentMethod("UPI");
      setBillingType("normal");
      setCustomerSearch("");
      setCustomerResults([]);
      setSelectedCustomer(null);
      setPaymentNow(false);
      setPaymentReceived("");
      setCreditIdempotencyKey(globalThis.crypto?.randomUUID?.() || `food-order-credit-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    }}
    className="h-10 px-4 rounded-xl border border-green-700/40 bg-green-700/10 hover:bg-green-700/20 text-green-400 text-sm font-semibold flex items-center justify-center gap-2"
  >
    <UtensilsCrossed className="w-4 h-4" />
    Food Only
  </button>}

  {canStartTable && <button
    onClick={() =>
      navigate(
        `/tables?food_order=${order.id}`
      )
    }
    className="h-10 px-4 rounded-xl bg-green-700 hover:bg-green-800 text-white text-sm font-semibold flex items-center justify-center gap-2"
  >
    <Play className="w-4 h-4" />
    Start Table
  </button>}

  {canCancel && <button
    onClick={() => cancelOrder(order)}
    className="w-10 h-10 rounded-xl bg-red-500/10 border border-red-500/20 text-red-400 hover:bg-red-500/20 flex items-center justify-center"
    title="Cancel order"
  >
    <Trash2 className="w-4 h-4" />
  </button>}

</div>

                </div>

              </div>
            ))}

          </div>
        )}
            </div>

      {/* Food Only Checkout */}
      {checkoutOrder && canComplete && (
        <div
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-2 sm:p-4"
          onClick={() => !saving && setCheckoutOrder(null)}
        >
          <div
            className="w-full max-w-md max-h-[calc(100dvh-1rem)] sm:max-h-[calc(100dvh-2rem)] bg-[#141414] border border-[#292929] rounded-2xl shadow-2xl overflow-hidden flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >

            {/* Header */}
            <div className="px-5 py-4 border-b border-[#262626] shrink-0">
              <div className="text-xs uppercase tracking-[0.2em] text-green-500 font-bold">
                Food Only
              </div>

              <div className="text-xl font-bold mt-1">
                Complete Sale
              </div>

              <div className="text-sm text-gray-500 mt-1">
                {checkoutOrder.customer_name || "Walk-in Customer"}
              </div>
            </div>

            {/* Content */}
            <div className="p-5 space-y-5 overflow-y-auto overscroll-contain min-h-0 flex-1">

              {/* Order Items */}
              <div>
                <div className="text-xs uppercase tracking-wider text-gray-500 font-bold mb-3">
                  Order
                </div>

                <div className="space-y-2">
                  {checkoutOrder.items?.map((item, index) => (
                    <div
                      key={`${checkoutOrder.id}-${index}`}
                      className="flex justify-between text-sm"
                    >
                      <span className="text-gray-300">
                        {item.name} × {item.quantity}
                      </span>

                      <span className="text-gray-400">
                        {inr(item.subtotal)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              {/* Amount */}
              <div className="bg-[#0f0f0f] border border-[#262626] rounded-xl p-4 space-y-3">

                <div className="flex justify-between text-sm">
                  <span className="text-gray-400">
                    Subtotal
                  </span>

                  <span>
                    {inr(checkoutOrder.total)}
                  </span>
                </div>

                {/* Discount */}
                <div className="flex items-center justify-between">
                  <span className="text-gray-400 text-sm">
                    Discount
                  </span>

                  <div className="flex items-center gap-2">
                    <span className="text-gray-500">
                      ₹
                    </span>

                    <input
                      type="number"
                      min="0"
                      max={checkoutOrder.total}
                      value={discount}
                      onChange={(e) => {
                        const value = Number(e.target.value) || 0;

                        setDiscount(
                          Math.min(
                            Math.max(value, 0),
                            Number(checkoutOrder.total)
                          )
                        );
                      }}
                      className="w-24 h-9 px-3 rounded-lg bg-[#1a1a1a] border border-[#333] text-right text-sm text-white focus:outline-none focus:border-green-700"
                    />
                  </div>
                </div>

                {/* Final Total */}
                <div className="border-t border-[#262626] pt-3 flex justify-between">
                  <span className="font-semibold">
                    Total
                  </span>

                  <span className="text-xl font-bold text-green-400">
                    {inr(
                      Math.max(
                        Number(checkoutOrder.total) - discount,
                        0
                      )
                    )}
                  </span>
                </div>

              </div>

              {/* Billing Type */}
              <div>
                <div className="text-xs uppercase tracking-wider text-gray-500 font-bold mb-3">Checkout Type</div>
                <div className="grid grid-cols-2 gap-2">
                  {[{ value: "normal", label: "Normal Payment" }, { value: "credit", label: "Add to Credit" }].map((option) => (
                    <button key={option.value} type="button" onClick={() => {
                      setBillingType(option.value);
                      setSelectedCustomer(null);
                      setCustomerSearch("");
                      setCustomerResults([]);
                      setPaymentNow(false);
                      setPaymentReceived("");
                    }} className={`h-10 rounded-xl border text-sm font-semibold ${billingType === option.value ? "bg-green-700/15 border-green-700 text-green-400" : "bg-[#0f0f0f] border-[#262626] text-gray-400 hover:text-white"}`}>
                      {option.label}
                    </button>
                  ))}
                </div>
              </div>

              {billingType === "credit" && (
                <div className="space-y-3">
                  <div className="text-xs uppercase tracking-wider text-gray-500 font-bold">Credit Customer</div>
                  {selectedCustomer ? (
                    <div className="rounded-xl border border-green-700/40 bg-green-700/10 p-3 flex items-center justify-between gap-3">
                      <div>
                        <div className="font-semibold text-white">{selectedCustomer.name}</div>
                        <div className="text-xs text-gray-400">{selectedCustomer.mobile}</div>
                        <div className="text-xs text-gray-400 mt-1">Outstanding: {inr(selectedCustomer.outstanding || 0)} · Advance: {inr(selectedCustomer.advance || 0)}</div>
                      </div>
                      <button type="button" onClick={() => setSelectedCustomer(null)} className="text-xs text-red-400">Change</button>
                    </div>
                  ) : (
                    <div className="space-y-2">
                      <input value={customerSearch} onChange={(e) => setCustomerSearch(e.target.value)} placeholder="Search name or mobile (min 2 characters)" className="w-full h-10 px-3 rounded-lg bg-[#0f0f0f] border border-[#333] text-sm text-white" />
                      {customerLoading && <div className="text-xs text-gray-500">Searching customers...</div>}
                      {customerResults.map((customer) => (
                        <button key={customer.id} type="button" onClick={() => { setSelectedCustomer(customer); setCustomerResults([]); }} className="w-full text-left rounded-lg border border-[#292929] bg-[#101010] hover:bg-[#1b1b1b] p-3">
                          <div className="text-sm font-semibold">{customer.name}</div>
                          <div className="text-xs text-gray-500">{customer.mobile} · Due {inr(customer.outstanding || 0)} · Advance {inr(customer.advance || 0)}</div>
                        </button>
                      ))}
                      {customerSearch.trim().length >= 2 && !customerLoading && customerResults.length === 0 && <div className="text-xs text-gray-500">No matching customers found.</div>}
                    </div>
                  )}
                  <div className="rounded-xl border border-[#262626] bg-[#0f0f0f] p-3 space-y-2">
                    <div className="flex justify-between text-sm"><span className="text-gray-400">This food bill</span><span>{inr(Math.max(Number(checkoutOrder.total) - Number(discount || 0), 0))}</span></div>
                    <label className="flex items-center gap-2 text-sm text-gray-300"><input type="checkbox" checked={paymentNow} onChange={(e) => setPaymentNow(e.target.checked)} />Receive partial/full payment now</label>
                    {paymentNow && <>
                      <input type="number" min="0.01" step="0.01" value={paymentReceived} onChange={(e) => setPaymentReceived(e.target.value)} placeholder="Amount received" className="w-full h-10 px-3 rounded-lg bg-[#1a1a1a] border border-[#333] text-sm text-white" />
                      <div className="grid grid-cols-4 gap-2">
                        {["cash", "upi", "card", "bank"].map((method) => <button key={method} type="button" onClick={() => setCreditPaymentMethod(method)} className={`h-9 rounded-lg border text-xs font-semibold capitalize ${creditPaymentMethod === method ? "border-green-700 text-green-400 bg-green-700/10" : "border-[#333] text-gray-400"}`}>{method}</button>)}
                      </div>
                    </>}
                    {selectedCustomer && (() => {
                      const bill = Math.max(Number(checkoutOrder.total) - Number(discount || 0), 0);
                      const advance = Math.max(0, Number(selectedCustomer.advance || 0));
                      const dueBeforePayment = Math.max(0, Number(selectedCustomer.outstanding || 0)) + Math.max(0, bill - Math.min(advance, bill));
                      const received = paymentNow ? Math.max(0, Number(paymentReceived || 0)) : 0;
                      const remainingAdvance = Math.max(0, advance - Math.min(advance, bill)) + Math.max(0, received - dueBeforePayment);
                      return <div className="border-t border-[#262626] pt-2 space-y-1 text-xs text-gray-400">
                        <div>Advance applied to bill: {inr(Math.min(advance, bill))}</div>
                        <div>Estimated new outstanding: {inr(Math.max(0, dueBeforePayment - received))}</div>
                        <div>Estimated remaining advance: {inr(remainingAdvance)}</div>
                      </div>;
                    })()}
                  </div>
                </div>
              )}

              {/* Payment Method */}
              {billingType === "normal" && <div>
                <div className="text-xs uppercase tracking-wider text-gray-500 font-bold mb-3">
                  Payment Method
                </div>

                <div className="grid grid-cols-3 gap-2">
                  {["Cash", "UPI", "Card"].map((method) => (
                    <button
                      key={method}
                      type="button"
                      onClick={() => setPaymentMethod(method)}
                      className={`h-11 rounded-xl border text-sm font-semibold ${
                        paymentMethod === method
                          ? "bg-green-700/15 border-green-700 text-green-400"
                          : "bg-[#0f0f0f] border-[#262626] text-gray-400 hover:text-white"
                      }`}
                    >
                      {method}
                    </button>
                  ))}
                </div>
              </div>}

            </div>

            {/* Footer */}
            <div className="px-5 py-4 border-t border-[#262626] flex gap-3 shrink-0 bg-[#141414]">

              <button
                type="button"
                onClick={() => setCheckoutOrder(null)}
                disabled={saving}
                className="flex-1 h-11 rounded-xl border border-[#333] text-sm font-semibold text-gray-300 hover:bg-[#1c1c1c]"
              >
                Back
              </button>

              <button
                type="button"
                onClick={completeFoodOnly}
                disabled={saving}
                className="flex-[1.5] h-11 rounded-xl bg-green-700 hover:bg-green-800 disabled:opacity-40 text-sm font-bold"
              >
                {saving
                  ? "Processing..."
                  : `Complete · ${inr(
                      Math.max(
                        Number(checkoutOrder.total) - discount,
                        0
                      )
                    )}`}
              </button>

            </div>

          </div>
        </div>
      )}
      </>}
    </div>
  </>
  );
}
      