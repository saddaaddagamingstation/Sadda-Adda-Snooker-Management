  import { useEffect, useMemo, useState } from "react";
  import { useNavigate } from "react-router-dom";
  import { Minus, Plus, Search, ShoppingCart, Trash2, User, X, }from "lucide-react";
  import api, { inr, formatApiErrorDetail } from "@/lib/api";
  import { toast } from "sonner";

  export default function AddFoodModal({ open, onClose }) {
    const [snacks, setSnacks] = useState([]);
    const [search, setSearch] = useState("");
    const [customerName, setCustomerName] = useState("");
    const [cart, setCart] = useState({});
    const [loading, setLoading] = useState(false);
    const [saving, setSaving] = useState(false);
    const navigate = useNavigate();
    const [checkoutOpen, setCheckoutOpen] = useState(false);
    const [discount, setDiscount] = useState(0);
    const [paymentMethod, setPaymentMethod] = useState("UPI");
    const [billingType, setBillingType] = useState("normal");
    const [customerSearch, setCustomerSearch] = useState("");
    const [customerResults, setCustomerResults] = useState([]);
    const [selectedCustomer, setSelectedCustomer] = useState(null);
    const [customerLoading, setCustomerLoading] = useState(false);
    const [paymentNow, setPaymentNow] = useState(false);
    const [paymentReceived, setPaymentReceived] = useState("");
    const [creditIdempotencyKey, setCreditIdempotencyKey] = useState(() => globalThis.crypto?.randomUUID?.() || `food-credit-${Date.now()}-${Math.random().toString(36).slice(2)}`);

    useEffect(() => {
      const query = customerSearch.trim();
      if (!checkoutOpen || billingType !== "credit" || query.length < 2 || selectedCustomer) {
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
    }, [checkoutOpen, billingType, customerSearch, selectedCustomer]);

    useEffect(() => {
      if (!open) return;

      const loadSnacks = async () => {
        try {
          setLoading(true);
          const { data } = await api.get("/snacks");
          setSnacks(data);
        } catch (e) {
          toast.error(formatApiErrorDetail(e.response?.data?.detail));
        } finally {
          setLoading(false);
        }
      };

      loadSnacks();
    }, [open]);

    if (!open) return null;

    const filteredSnacks = snacks.filter((snack) => {
      if (snack.stock_quantity <= 0) return false;

      const q = search.trim().toLowerCase();

      if (!q) return true;

      return (
        snack.name.toLowerCase().includes(q) ||
        snack.category?.toLowerCase().includes(q)
      );
    });

    const cartItems = Object.values(cart);

    const total = cartItems.reduce(
      (sum, item) => sum + item.price * item.quantity,
      0
    );

    const addItem = (snack) => {
      setCart((current) => {
        const existing = current[snack.id];
        const quantity = existing?.quantity || 0;

        if (quantity >= snack.stock_quantity) {
          toast.error(`Only ${snack.stock_quantity} available`);
          return current;
        }

        return {
          ...current,
          [snack.id]: {
            snack_id: snack.id,
            name: snack.name,
            price: Number(snack.price),
            quantity: quantity + 1,
          },
        };
      });
    };

    const decreaseItem = (id) => {
      setCart((current) => {
        const item = current[id];

        if (!item) return current;

        if (item.quantity <= 1) {
          const next = { ...current };
          delete next[id];
          return next;
        }

        return {
          ...current,
          [id]: {
            ...item,
            quantity: item.quantity - 1,
          },
        };
      });
    };

    const removeItem = (id) => {
      setCart((current) => {
        const next = { ...current };
        delete next[id];
        return next;
      });
    };

    const previousDue = Number(selectedCustomer?.outstanding ?? selectedCustomer?.current_balance ?? selectedCustomer?.balance ?? 0);
    const previousAdvance = Number(selectedCustomer?.advance ?? selectedCustomer?.advance_balance ?? 0);
    const finalTotal = Math.max(total - Number(discount || 0), 0);
    const advanceApplied = Math.min(previousAdvance, finalTotal);
    const advanceAfterApplyingBill = Math.max(0, previousAdvance - advanceApplied);
    const totalDueBeforePayment = previousDue + Math.max(0, finalTotal - advanceApplied);
    const received = paymentNow ? Math.max(0, Number(paymentReceived || 0)) : 0;
    const dueAfterPayment = Math.max(0, totalDueBeforePayment - received);
    const advanceAfterPayment = advanceAfterApplyingBill + Math.max(0, received - totalDueBeforePayment);
    const changeDue = Math.max(0, received - totalDueBeforePayment);

    // Food Only is a completed sale, not a pending table order.
    const completeFoodOnly = async () => {
      if (cartItems.length === 0) {
        toast.error("Add at least one item");
        return;
      }
      if (billingType === "credit" && !selectedCustomer) {
        toast.error("Search and select a credit customer first.");
        return;
      }
      if (billingType === "credit" && paymentNow && (!Number.isFinite(Number(paymentReceived)) || Number(paymentReceived) <= 0)) {
        toast.error("Enter the amount received, or select No payment.");
        return;
      }

      try {
        setSaving(true);

        const { data } = await api.post("/food-orders", {
          customer_name: customerName.trim(),
          items: cartItems.map((item) => ({
            snack_id: item.snack_id,
            quantity: item.quantity,
          })),
          status: "completed",
          discount: Number(discount) || 0,
          payment_method: billingType === "credit" ? (received > 0 && dueAfterPayment > 0 ? "split" : received > 0 ? paymentMethod.toLowerCase() : "credit") : (paymentMethod.toLowerCase() === "upi" ? "UPI" : paymentMethod.toLowerCase() === "card" ? "Card" : "Cash"),
          billing_type: billingType,
          credit_customer_id: billingType === "credit" ? selectedCustomer?.id : null,
          payment_received: billingType === "credit" ? received : 0,
          credit_payment_method: paymentMethod.toLowerCase(),
          idempotency_key: billingType === "credit" ? creditIdempotencyKey : null,
        });

        toast.success(billingType === "credit" ? `Added to credit · ${selectedCustomer.name}` : `Sale completed · ${inr(data.final_total)}`);
        setCart({});
        setCustomerName("");
        setSearch("");
        setCheckoutOpen(false);
        setDiscount(0);
        setPaymentMethod("UPI");
        setBillingType("normal");
        setCustomerSearch("");
        setSelectedCustomer(null);
        setPaymentNow(false);
        setPaymentReceived("");
        setCreditIdempotencyKey(globalThis.crypto?.randomUUID?.() || `food-credit-${Date.now()}-${Math.random().toString(36).slice(2)}`);
        onClose();
      } catch (e) {
        toast.error(formatApiErrorDetail(e.response?.data?.detail));
      } finally {
        setSaving(false);
      }
    };

    const saveOrder = async (status) => {
  if (cartItems.length === 0) {
    toast.error("Add at least one item");
    return;
  }

  try {
    setSaving(true);

    const { data } = await api.post("/food-orders", {
      customer_name: customerName.trim(),
      items: cartItems.map((item) => ({
        snack_id: item.snack_id,
        quantity: item.quantity,
      })),
      status,
    });

    if (status === "completed") {
      toast.success(`Food sale completed · ${inr(data.total)}`);
    } else {
      toast.success(`Order saved for later · ${inr(data.total)}`);
    }

    setCart({});
    setCustomerName("");
    setSearch("");
    onClose();
  } catch (e) {
    toast.error(formatApiErrorDetail(e.response?.data?.detail));
  } finally {
    setSaving(false);
  }
};

    const saveAndStartTable = async () => {
      if (cartItems.length === 0) {
        toast.error("Add at least one item");
        return;
      }

      try {
        setSaving(true);

        const { data } = await api.post("/food-orders", {
          customer_name: customerName.trim(),
          items: cartItems.map((item) => ({
            snack_id: item.snack_id,
            quantity: item.quantity,
          })),
          status: "pending",
        });

        toast.success("Food order saved");

        setCart({});
        setCustomerName("");
        setSearch("");
        onClose();

        navigate(`/tables?food_order=${data.id}`);
      } catch (e) {
        toast.error(formatApiErrorDetail(e.response?.data?.detail));
      } finally {
        setSaving(false);
      }
    };

    return (
      <div
        className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4"
        onClick={onClose}
      >
        <div
          className="w-full max-w-5xl max-h-[90vh] bg-[#141414] border border-[#292929] rounded-2xl shadow-2xl overflow-hidden"
          onClick={(e) => e.stopPropagation()}
        >
          {/* Header */}
          <div className="h-16 px-5 border-b border-[#262626] flex items-center justify-between">
            <div>
              <div className="text-xs uppercase tracking-[0.2em] text-green-500 font-bold">
                Quick Sale
              </div>
              <div className="text-lg font-bold">
                Add Food
              </div>
            </div>

            <button
              onClick={onClose}
              className="w-9 h-9 rounded-lg hover:bg-[#1f1f1f] flex items-center justify-center"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Body */}
          <div className="p-5 overflow-y-auto max-h-[calc(90vh-140px)]">
            <div className="grid grid-cols-1 lg:grid-cols-[1fr_320px] gap-5">

              {/* Menu */}
              <div className="min-w-0">

                {/* Customer */}
                <div className="mb-4">
                  <div className="text-xs uppercase tracking-wider text-gray-400 font-semibold mb-2 flex items-center gap-2">
                    <User className="w-3.5 h-3.5" />
                    Customer Name
                    <span className="text-gray-600 font-normal">
                      Optional
                    </span>
                  </div>

                  <input
                    value={customerName}
                    onChange={(e) => setCustomerName(e.target.value)}
                    placeholder="Walk-in customer"
                    className="w-full h-10 px-3 rounded-lg bg-[#0f0f0f] border border-[#262626] text-sm text-white placeholder-gray-600 focus:outline-none focus:border-green-700"
                  />
                </div>

                {/* Search */}
                <div className="relative mb-4">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-500" />

                  <input
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search food & drinks..."
                    className="w-full h-10 pl-10 pr-3 rounded-lg bg-[#0f0f0f] border border-[#262626] text-sm text-white placeholder-gray-600 focus:outline-none focus:border-green-700"
                  />
                </div>

                {/* Products */}
                {loading ? (
                  <div className="py-12 text-center text-sm text-gray-500">
                    Loading menu...
                  </div>
                ) : (
                  <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-4 gap-3">
                    {filteredSnacks.map((snack) => {
                      const quantity =
                        cart[snack.id]?.quantity || 0;

                      return (
                        <button
                          key={snack.id}
                          onClick={() => addItem(snack)}
                          className="text-left rounded-xl bg-[#0f0f0f] border border-[#262626] hover:border-green-700/50 transition-colors overflow-hidden"
                        >
                          <div className="aspect-[1.15] flex items-center justify-center bg-[#111]">
                            {snack.image_url ? (
                              <img
                                src={snack.image_url}
                                alt={snack.name}
                                className="w-full h-full object-cover"
                              />
                            ) : (
                              <ShoppingCart className="w-7 h-7 text-gray-700" />
                            )}
                          </div>

                          <div className="p-3">
                            <div className="text-[10px] uppercase text-gray-600">
                              {snack.category}
                            </div>

                            <div className="text-sm font-semibold truncate mt-1">
                              {snack.name}
                            </div>

                            <div className="flex items-center justify-between mt-2">
                              <span className="text-sm font-bold text-green-400">
                                {inr(snack.price)}
                              </span>

                              {quantity > 0 && (
                                <span className="text-[11px] px-1.5 py-0.5 rounded bg-green-500/10 text-green-400">
                                  ×{quantity}
                                </span>
                              )}
                            </div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Cart */}
              <div className="rounded-xl bg-[#0f0f0f] border border-[#262626] h-fit">
                <div className="px-4 py-3 border-b border-[#262626] flex justify-between">
                  <span className="font-semibold text-sm">
                    Current Order
                  </span>

                  <span className="text-xs text-gray-500">
                    {cartItems.reduce(
                      (sum, item) => sum + item.quantity,
                      0
                    )}{" "}
                    items
                  </span>
                </div>

                <div className="p-4">
                  {cartItems.length === 0 ? (
                    <div className="py-10 text-center">
                      <ShoppingCart className="w-7 h-7 mx-auto text-gray-700" />
                      <div className="text-xs text-gray-600 mt-2">
                        No items added
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {cartItems.map((item) => (
                        <div
                          key={item.snack_id}
                          className="flex items-center gap-2"
                        >
                          <div className="flex-1 min-w-0">
                            <div className="text-sm font-medium truncate">
                              {item.name}
                            </div>

                            <div className="text-xs text-gray-600">
                              {inr(item.price)}
                            </div>
                          </div>

                          <button
                            onClick={() =>
                              decreaseItem(item.snack_id)
                            }
                            className="w-6 h-6 rounded bg-[#1c1c1c] flex items-center justify-center"
                          >
                            <Minus className="w-3 h-3" />
                          </button>

                          <span className="w-4 text-center text-xs">
                            {item.quantity}
                          </span>

                          <button
                            onClick={() =>
                              addItem(
                                snacks.find(
                                  (s) => s.id === item.snack_id
                                )
                              )
                            }
                            className="w-6 h-6 rounded bg-[#1c1c1c] flex items-center justify-center"
                          >
                            <Plus className="w-3 h-3" />
                          </button>

                          <span className="w-14 text-right text-xs font-semibold">
                            {inr(item.price * item.quantity)}
                          </span>

                          <button
                            onClick={() =>
                              removeItem(item.snack_id)
                            }
                            className="text-gray-600 hover:text-red-400"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ))}

                      <div className="border-t border-[#262626] pt-4 mt-4 flex justify-between">
                        <span className="text-gray-400">
                          Total
                        </span>

                        <span className="text-xl font-bold text-green-400">
                          {inr(total)}
                        </span>
                      </div>
                    </div>
                  )}
                </div>
              </div>

            </div>
          </div>

          {/* Footer */}
          <div className="px-3 sm:px-5 py-3 sm:py-4 border-t border-[#262626]">
            <div className="grid grid-cols-2 gap-2 sm:flex sm:justify-end sm:gap-3">
              <button
                onClick={onClose}
                disabled={saving}
                className="h-10 sm:px-5 rounded-lg border border-[#333] text-xs sm:text-sm font-semibold hover:bg-[#1c1c1c] disabled:opacity-40"
              >
                Cancel
              </button>

              <button
                onClick={() => saveOrder("pending")}
                disabled={saving || cartItems.length === 0}
                className="h-10 sm:px-5 rounded-lg border border-amber-600/40 bg-amber-500/10 text-amber-400 hover:bg-amber-500/15 disabled:opacity-40 text-xs sm:text-sm font-semibold"
              >
                Save for Later
              </button>

              <button
                onClick={() => {
                  if (cartItems.length === 0) {
                    toast.error("Add at least one item");
                    return;
                  }

                  setDiscount(0);
                  setPaymentMethod("UPI");
                  setBillingType("normal");
                  setCustomerSearch("");
                  setSelectedCustomer(null);
                  setPaymentNow(false);
                  setPaymentReceived("");
                  setCreditIdempotencyKey(globalThis.crypto?.randomUUID?.() || `food-credit-${Date.now()}-${Math.random().toString(36).slice(2)}`);
                  setCheckoutOpen(true);
                }}
                disabled={saving || cartItems.length === 0}
                className="h-10 sm:px-5 rounded-lg bg-green-700 hover:bg-green-800 disabled:opacity-40 text-xs sm:text-sm font-semibold"
              >
                Food Only
              </button>

              <button
                onClick={saveAndStartTable}
                disabled={saving || cartItems.length === 0}
                className="h-10 sm:px-5 rounded-lg bg-white text-black hover:bg-gray-200 disabled:opacity-40 text-xs sm:text-sm font-semibold"
              >
                Start Table
              </button>
            </div>
          </div>
              {/* Food Only Checkout */}
          {checkoutOpen && (
            <div
              className="fixed inset-0 z-[60] bg-black/70 backdrop-blur-sm flex items-center justify-center p-2 sm:p-4"
              onClick={() => !saving && setCheckoutOpen(false)}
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
                    Customer is not starting a table.
                  </div>
                </div>

                {/* Summary */}
                <div className="p-4 sm:p-5 space-y-5 overflow-y-auto overscroll-contain min-h-0 flex-1">
                  <div className="bg-[#0f0f0f] border border-[#262626] rounded-xl p-4 space-y-3">
                    <div className="flex justify-between text-sm">
                      <span className="text-gray-400">Subtotal</span>
                      <span className="font-semibold">
                        {inr(total)}
                      </span>
                    </div>

                    <div className="flex justify-between items-center gap-4">
                      <span className="text-gray-400 text-sm">
                        Discount
                      </span>

                      <div className="flex items-center gap-2">
                        <span className="text-gray-500">₹</span>

                        <input
                          type="number"
                          min="0"
                          max={total}
                          value={discount}
                          onChange={(e) => {
                            const value = Number(e.target.value) || 0;

                            setDiscount(
                              Math.min(
                                Math.max(value, 0),
                                total
                              )
                            );
                          }}
                          className="w-24 h-9 px-3 rounded-lg bg-[#1a1a1a] border border-[#333] text-right text-sm text-white focus:outline-none focus:border-green-700"
                        />
                      </div>
                    </div>

                    <div className="border-t border-[#262626] pt-3 flex justify-between">
                      <span className="font-semibold">
                        Total
                      </span>

                      <span className="text-xl font-bold text-green-400">
                        {inr(
                          Math.max(total - discount, 0)
                        )}
                      </span>
                    </div>
                  </div>

                  {/* Billing Type */}
                  <div>
                    <div className="text-xs uppercase tracking-wider text-gray-500 font-bold mb-3">Billing Type</div>
                    <div className="grid grid-cols-2 gap-2">
                      <button type="button" onClick={() => setBillingType("normal")} className={`h-11 rounded-xl border text-sm font-semibold ${billingType === "normal" ? "bg-green-700/15 border-green-700 text-green-400" : "bg-[#0f0f0f] border-[#262626] text-gray-400"}`}>Normal Payment</button>
                      <button type="button" onClick={() => setBillingType("credit")} className={`h-11 rounded-xl border text-sm font-semibold ${billingType === "credit" ? "bg-amber-500/10 border-amber-500 text-amber-300" : "bg-[#0f0f0f] border-[#262626] text-gray-400"}`}>Add to Credit</button>
                    </div>
                  </div>

                  {billingType === "credit" ? (
                    <div className="space-y-3">
                      {selectedCustomer ? (
                        <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-3 space-y-3">
                          <div className="flex items-center justify-between">
                            <div className="min-w-0"><div className="text-sm font-semibold text-white truncate">{selectedCustomer.name}</div><div className="text-xs text-gray-400">{selectedCustomer.mobile || "No phone number"}</div></div>
                            <button type="button" onClick={() => { setSelectedCustomer(null); setCustomerSearch(""); setPaymentNow(false); setPaymentReceived(""); }} className="text-xs text-amber-300">Change</button>
                          </div>
                          <div className="grid grid-cols-2 gap-2 text-xs"><div className="rounded-lg bg-[#0b0b0b] p-2"><div className="text-gray-500">Outstanding</div><div className="font-semibold text-white">{inr(previousDue)}</div></div><div className="rounded-lg bg-[#0b0b0b] p-2"><div className="text-gray-500">Advance</div><div className="font-semibold text-green-300">{inr(previousAdvance)}</div></div></div>
                          <div className="text-xs flex justify-between text-gray-400"><span>Today's food bill</span><span>{inr(finalTotal)}</span></div>
                          {advanceApplied > 0 && <div className="text-xs flex justify-between text-green-300"><span>Advance applied to food bill</span><span>−{inr(advanceApplied)}</span></div>}
                          <div className="text-xs flex justify-between text-gray-300"><span>Balance before payment</span><span>{inr(totalDueBeforePayment)}</span></div>
                          <div className="text-xs font-semibold text-gray-200">Is the customer making a payment now?</div>
                          <div className="grid grid-cols-2 gap-2">
                            <button type="button" onClick={() => { setPaymentNow(false); setPaymentReceived(""); }} className={`h-9 rounded-lg border text-sm ${!paymentNow ? "border-amber-500 bg-amber-500/10 text-amber-200" : "border-[#303030] text-gray-400"}`}>No</button>
                            <button type="button" onClick={() => { setPaymentNow(true); setPaymentReceived(value => value || String(finalTotal)); }} className={`h-9 rounded-lg border text-sm ${paymentNow ? "border-green-600 bg-green-700/10 text-green-200" : "border-[#303030] text-gray-400"}`}>Yes</button>
                          </div>
                          {paymentNow && <div className="grid grid-cols-2 gap-2"><label className="text-xs text-gray-400">Amount received (₹)<input type="number" min="0.01" step="0.01" value={paymentReceived} onChange={e => setPaymentReceived(e.target.value)} className="mt-1 w-full h-10 px-3 rounded-lg bg-[#0d0d0d] border border-[#303030] text-white" /></label><label className="text-xs text-gray-400">Payment method<select value={paymentMethod.toLowerCase()} onChange={e => setPaymentMethod(e.target.value)} className="mt-1 w-full h-10 px-3 rounded-lg bg-[#0d0d0d] border border-[#303030] text-white"><option value="cash">Cash</option><option value="upi">UPI</option><option value="card">Card</option><option value="bank">Bank</option></select></label></div>}
                          <div className="rounded-lg bg-[#101010] border border-[#303030] p-3 text-xs space-y-1.5"><div className="flex justify-between text-gray-400"><span>Payment received</span><span>{inr(received)}</span></div><div className="flex justify-between font-semibold"><span className="text-gray-300">Remaining outstanding</span><span className="text-amber-300">{inr(dueAfterPayment)}</span></div><div className="flex justify-between font-semibold"><span className="text-gray-300">Advance balance after payment</span><span className="text-green-300">{inr(advanceAfterPayment)}</span></div>{changeDue > 0 && <div className="flex justify-between font-semibold text-blue-300"><span>Extra payment added to advance</span><span>{inr(changeDue)}</span></div>}</div>
                        </div>
                      ) : (
                        <div className="space-y-2">
                          <input value={customerSearch} onChange={e => setCustomerSearch(e.target.value)} placeholder="Search credit customer by name or phone…" className="w-full h-10 px-3 rounded-lg bg-[#0f0f0f] border border-[#303030] text-white placeholder-gray-600 outline-none focus:border-amber-500" />
                          {customerLoading && <div className="text-xs text-gray-500">Searching customers…</div>}
                          {customerResults.length > 0 && <div className="max-h-40 overflow-y-auto rounded-lg border border-[#303030] divide-y divide-[#262626]">{customerResults.map(customer => <button key={customer.id} type="button" onClick={() => { setSelectedCustomer(customer); setCustomerResults([]); setPaymentNow(false); setPaymentReceived(""); }} className="w-full p-3 text-left hover:bg-[#202020]"><div className="text-sm font-semibold text-white">{customer.name}</div><div className="text-xs text-gray-500">{customer.mobile || "No phone"} · Outstanding {inr(customer.outstanding ?? 0)} · Advance {inr(customer.advance ?? 0)}</div></button>)}</div>}
                          {customerSearch.trim().length >= 2 && !customerLoading && customerResults.length === 0 && <div className="text-xs text-gray-500">No customer found.</div>}
                          {customerSearch.trim().length < 2 && <div className="text-[11px] text-gray-500">Type at least 2 characters or digits to search.</div>}
                        </div>
                      )}
                    </div>
                  ) : (
                    <div>
                      <div className="text-xs uppercase tracking-wider text-gray-500 font-bold mb-3">Payment Method</div>
                      <div className="grid grid-cols-3 gap-2">
                        {[{value:"Cash",label:"Cash"},{value:"UPI",label:"UPI"},{value:"Card",label:"Card"}].map(method => (
                          <button key={method.value} type="button" onClick={() => setPaymentMethod(method.value)} className={`h-11 rounded-xl border text-sm font-semibold transition-all ${paymentMethod.toLowerCase() === method.value.toLowerCase() ? "bg-green-700/15 border-green-700 text-green-400" : "bg-[#0f0f0f] border-[#262626] text-gray-400 hover:text-white hover:border-[#444]"}`}>{method.label}</button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                {/* Footer */}
                <div className="px-5 py-4 border-t border-[#262626] flex gap-3 shrink-0">
                  <button
                    type="button"
                    onClick={() => setCheckoutOpen(false)}
                    disabled={saving}
                    className="flex-1 h-11 rounded-xl border border-[#333] text-sm font-semibold text-gray-300 hover:bg-[#1c1c1c] disabled:opacity-40"
                  >
                    Back
                  </button>

                  <button
                    type="button"
                    onClick={completeFoodOnly}
                    disabled={
                      saving || cartItems.length === 0 || (billingType === "credit" && !selectedCustomer)
                    }
                    className="flex-[1.5] h-11 rounded-xl bg-green-700 hover:bg-green-800 disabled:opacity-40 text-sm font-bold"
                  >
                    {saving
                      ? "Processing..."
                      : billingType === "credit" ? `Confirm Credit · ${inr(finalTotal)}` : `Complete · ${inr(finalTotal)}`}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    );
}
    