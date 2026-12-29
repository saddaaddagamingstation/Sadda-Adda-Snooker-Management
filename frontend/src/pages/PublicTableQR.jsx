import { useCallback, useEffect, useMemo, useState } from "react";
import { useParams } from "react-router-dom";
import api, { inr } from "@/lib/api";
import { CheckCircle2, Clock3, ShoppingBag, Plus, Minus, LockKeyhole, RefreshCw, UtensilsCrossed } from "lucide-react";

function durationLabel(value) {
  const total = Math.max(0, Math.floor(Number(value || 0)));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0
    ? `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`
    : `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function friendlyError(error) {
  return error?.response?.data?.detail || error?.message || "Something went wrong. Please try again.";
}

export default function PublicTableQR() {
  const { token } = useParams();
  const [info, setInfo] = useState(null);
  const [basic, setBasic] = useState(null);
  const [pin, setPin] = useState("");
  const [accessToken, setAccessToken] = useState("");
  const [restoringAccess, setRestoringAccess] = useState(true);
  const [live, setLive] = useState(null);
  const [menu, setMenu] = useState([]);
  const [category, setCategory] = useState("All");
  const [cart, setCart] = useState({});
  const [loading, setLoading] = useState(true);
  const [verifying, setVerifying] = useState(false);
  const lockoutStorageKey = `cueops_qr_pin_lockout_until:${token}`;
  const [lockoutSeconds, setLockoutSeconds] = useState(() => Math.max(0, Math.ceil(((Number(window.sessionStorage.getItem(lockoutStorageKey)) || 0) - Date.now()) / 1000)));
  const [ordering, setOrdering] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [, setClockTick] = useState(0);
  const [timerAnchor, setTimerAnchor] = useState(null);
  const accessStorageKey = `cueops_qr_customer_access:${token}`;

  const loadPublicInfo = useCallback(async () => {
    try {
      const [infoResponse, basicResponse] = await Promise.all([
        api.get(`/public/table-qr/${token}`),
        api.get(`/public/table-qr/${token}/basic`),
      ]);
      setInfo(infoResponse.data);
      setBasic(basicResponse.data);
      const initialSession = basicResponse.data?.session || {};
      setTimerAnchor({ at: Date.now(), elapsed: Number(initialSession.elapsed_seconds || 0), remaining: initialSession.remaining_seconds == null ? null : Number(initialSession.remaining_seconds), paused: Boolean(initialSession.is_paused) });
      setError("");
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    loadPublicInfo();
  }, [loadPublicInfo]);

  // Restore the customer's verified access after a refresh in the same tab.
  // The token is scoped to this table QR and is removed when the session ends
  // or the backend rejects the credential.
  useEffect(() => {
    let cancelled = false;
    const restoreAccess = async () => {
      const savedToken = window.sessionStorage.getItem(accessStorageKey);
      if (!savedToken) {
        if (!cancelled) setRestoringAccess(false);
        return;
      }
      try {
        const config = { headers: { Authorization: `Bearer ${savedToken}` } };
        const [sessionResponse, menuResponse] = await Promise.all([
          api.get(`/public/table-qr/${token}/session`, config),
          api.get(`/public/table-qr/${token}/menu`, config),
        ]);
        if (cancelled) return;
        setLive(sessionResponse.data);
        const current = sessionResponse.data?.session || {};
        setTimerAnchor({
          at: Date.now(),
          elapsed: Number(current.elapsed_seconds || 0),
          remaining: current.remaining_seconds == null ? null : Number(current.remaining_seconds),
          paused: Boolean(current.is_paused),
        });
        setMenu(Array.isArray(menuResponse.data) ? menuResponse.data : []);
        setAccessToken(savedToken);
        setError("");
      } catch (restoreError) {
        window.sessionStorage.removeItem(accessStorageKey);
        if (!cancelled) {
          setAccessToken("");
          setLive(null);
          // Only show a PIN prompt again when the saved credential is no longer valid.
          if (restoreError?.response?.status === 401 || restoreError?.response?.status === 403 || restoreError?.response?.status === 404) {
            setNotice("Your previous access has expired. Please verify the table PIN again.");
          }
        }
      } finally {
        if (!cancelled) setRestoringAccess(false);
      }
    };
    restoreAccess();
    return () => { cancelled = true; };
  }, [accessStorageKey, token]);

  useEffect(() => {
    if (accessToken) window.sessionStorage.setItem(accessStorageKey, accessToken);
  }, [accessToken, accessStorageKey]);

  useEffect(() => {
    if (!token || accessToken) return undefined;
    let cancelled = false;
    const refreshBasic = async () => {
      try {
        const response = await api.get(`/public/table-qr/${token}/basic`);
        if (cancelled) return;
        setBasic(response.data);
        const current = response.data?.session || {};
        setTimerAnchor({ at: Date.now(), elapsed: Number(current.elapsed_seconds || 0), remaining: current.remaining_seconds == null ? null : Number(current.remaining_seconds), paused: Boolean(current.is_paused) });
      } catch (_) {}
    };
    const refreshIfVisible = () => {
      if (document.visibilityState === "visible") refreshBasic();
    };
    const timer = setInterval(refreshIfVisible, 5000);
    const clock = setInterval(() => setClockTick((value) => value + 1), 1000);
    const handleVisibility = () => {
      if (document.visibilityState === "visible") refreshBasic();
    };
    window.addEventListener("focus", handleVisibility);
    document.addEventListener("visibilitychange", handleVisibility);
    return () => {
      cancelled = true;
      clearInterval(timer);
      clearInterval(clock);
      window.removeEventListener("focus", handleVisibility);
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, [token, accessToken]);

  useEffect(() => {
    if (!accessToken) return undefined;
    let cancelled = false;
    const refresh = async () => {
      try {
        const config = { headers: { Authorization: `Bearer ${accessToken}` } };
        const response = await api.get(`/public/table-qr/${token}/session`, config);
        if (!cancelled) { setLive(response.data); setTimerAnchor({ at: Date.now(), elapsed: Number(response.data?.session?.elapsed_seconds || 0), remaining: response.data?.session?.remaining_seconds == null ? null : Number(response.data.session.remaining_seconds), paused: Boolean(response.data?.session?.is_paused) }); }
      } catch (e) {
        if (!cancelled) {
          window.sessionStorage.removeItem(accessStorageKey);
          setAccessToken("");
          setLive(null);
          setError(friendlyError(e));
        }
      }
    };
    const refreshIfVisible = () => {
      if (document.visibilityState === "visible") refresh();
    };
    const timer = setInterval(refreshIfVisible, 5000);
    const clock = setInterval(() => setClockTick((value) => value + 1), 1000);
    const handleVisibility = () => {
      if (document.visibilityState === "visible") refresh();
    };
    window.addEventListener("focus", handleVisibility);
    document.addEventListener("visibilitychange", handleVisibility);
    return () => {
      cancelled = true;
      clearInterval(timer);
      clearInterval(clock);
      window.removeEventListener("focus", handleVisibility);
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, [token, accessToken, accessStorageKey]);

  useEffect(() => {
    if (lockoutSeconds <= 0) return undefined;
    const timer = window.setInterval(() => {
      const remaining = Math.max(0, Math.ceil(((Number(window.sessionStorage.getItem(lockoutStorageKey)) || 0) - Date.now()) / 1000));
      setLockoutSeconds(remaining);
      if (remaining === 0) window.sessionStorage.removeItem(lockoutStorageKey);
    }, 250);
    return () => window.clearInterval(timer);
  }, [lockoutSeconds > 0, lockoutStorageKey]);

  const verifyPin = async (event) => {
    event.preventDefault();
    if (pin.length !== 4 || lockoutSeconds > 0 || verifying) return;
    setVerifying(true);
    setError("");
    try {
      const response = await api.post(`/public/table-qr/${token}/verify`, { pin });
      const credential = response.data.access_token;
      window.sessionStorage.setItem(accessStorageKey, credential);
      setAccessToken(credential);
      setLive(response.data);
      setTimerAnchor({ at: Date.now(), elapsed: Number(response.data?.session?.elapsed_seconds || 0), remaining: response.data?.session?.remaining_seconds == null ? null : Number(response.data.session.remaining_seconds), paused: Boolean(response.data?.session?.is_paused) });
      setPin("");
      const config = { headers: { Authorization: `Bearer ${credential}` } };
      const menuResponse = await api.get(`/public/table-qr/${token}/menu`, config);
      setMenu(Array.isArray(menuResponse.data) ? menuResponse.data : []);
    } catch (e) {
      const detail = e?.response?.data?.detail;
      const retryAfter = Number(detail?.retry_after || e?.response?.headers?.["retry-after"] || 0);
      if (e?.response?.status === 429 && retryAfter > 0) {
        window.sessionStorage.setItem(lockoutStorageKey, String(Date.now() + retryAfter * 1000));
        setLockoutSeconds(retryAfter);
        setPin("");
        setError("Too many incorrect attempts. Please wait for the countdown to finish.");
      } else {
        setError(typeof detail === "string" ? detail : detail?.message || e?.message || "Something went wrong. Please try again.");
      }
    } finally {
      setVerifying(false);
    }
  };

  const categories = useMemo(
    () => ["All", ...new Set(menu.map((item) => item.category).filter(Boolean))],
    [menu],
  );
  const filteredMenu = useMemo(
    () => category === "All" ? menu : menu.filter((item) => item.category === category),
    [menu, category],
  );
  const cartItems = useMemo(
    () => menu.filter((item) => Number(cart[item.id] || 0) > 0).map((item) => ({
      ...item,
      quantity: Number(cart[item.id]),
      subtotal: Number(item.price) * Number(cart[item.id]),
    })),
    [menu, cart],
  );
  const cartTotal = cartItems.reduce((sum, item) => sum + item.subtotal, 0);

  const changeQuantity = (id, delta) => {
    setCart((current) => {
      const next = Math.max(0, Math.min(50, Number(current[id] || 0) + delta));
      return { ...current, [id]: next };
    });
  };

  const placeOrder = async () => {
    if (!cartItems.length || !accessToken) return;
    setOrdering(true);
    setError("");
    setNotice("");
    try {
      const response = await api.post(
        `/public/table-qr/${token}/orders`,
        { items: cartItems.map((item) => ({ snack_id: item.id, quantity: item.quantity })) },
        { headers: { Authorization: `Bearer ${accessToken}` } },
      );
      setLive(response.data);
      setCart({});
      setNotice("Your order has been sent to the club staff.");
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setOrdering(false);
    }
  };

  if (loading || restoringAccess) {
    return <div className="min-h-screen bg-[#090b0a] text-white flex items-center justify-center p-6"><RefreshCw className="w-5 h-5 animate-spin mr-3" /> Loading table…</div>;
  }

  if (error && !info) {
    return <div className="min-h-screen bg-[#090b0a] text-white flex items-center justify-center p-5"><div className="w-full max-w-sm rounded-2xl border border-red-900/50 bg-[#141715] p-6 text-center"><div className="text-lg font-bold">QR code unavailable</div><p className="mt-2 text-sm text-gray-400">{error}</p></div></div>;
  }

  const table = live?.table || basic?.table || info?.table || {};
  const rawSession = live?.session || basic?.session || {};
  const liveDelta = timerAnchor && !timerAnchor.paused ? Math.max(0, Math.floor((Date.now() - timerAnchor.at) / 1000)) : 0;
  const session = timerAnchor ? { ...rawSession, elapsed_seconds: timerAnchor.elapsed + liveDelta, remaining_seconds: timerAnchor.remaining == null ? null : Math.max(0, timerAnchor.remaining - liveDelta) } : rawSession;
  const verified = Boolean(accessToken && live);
  const hasActiveSession = Boolean(info?.has_active_session);
  const pinRequired = Boolean(info?.pin_required);
  const gameLabel = (table.game_type || "Snooker").replaceAll("_", " ");

  return (
    <main className="min-h-screen bg-[#090b0a] text-white pb-10">
      <div className="mx-auto w-full max-w-lg px-4 pt-5 sm:pt-8">
        <header className="flex items-center justify-between gap-3 mb-5">
          <div className="font-black tracking-[0.18em] text-sm">CUEOPS</div>
          <div className={`rounded-full px-3 py-1.5 text-[11px] font-semibold border ${hasActiveSession ? "border-green-700/50 bg-green-500/10 text-green-300" : "border-[#343a36] bg-[#151916] text-gray-300"}`}>
            {hasActiveSession ? "SESSION ACTIVE" : String(info?.status || "TABLE").toUpperCase()}
          </div>
        </header>

        <section className="rounded-3xl border border-[#29332c] bg-gradient-to-br from-[#17221a] to-[#111512] p-5 shadow-xl">
          <div className="text-[10px] uppercase tracking-[0.2em] text-green-300/70 font-bold">Your table</div>
          <div className="mt-1 text-3xl font-black tracking-tight">{table.table_name || `Table ${table.table_number || ""}`}</div>
          <div className="mt-1 text-sm text-gray-400 capitalize">{gameLabel} · Table {table.table_number || "—"}</div>
          {hasActiveSession && (
            <div className="mt-5 flex items-center gap-2 text-xs text-green-300">
              <span className="h-2 w-2 rounded-full bg-green-400 animate-pulse" />
              {session.is_paused ? "Session paused" : "Session running"}
            </div>
          )}
        </section>

        {!hasActiveSession ? (
          <section className="mt-4 rounded-2xl border border-[#282e2a] bg-[#121613] p-5 text-center">
            <div className="mx-auto h-12 w-12 rounded-2xl bg-[#1c2820] flex items-center justify-center"><Clock3 className="w-6 h-6 text-green-300" /></div>
            <h1 className="mt-3 text-lg font-bold">No active session</h1>
            <p className="mt-1 text-sm text-gray-400">Your table details will appear here once the club starts a session.</p>
          </section>
        ) : !verified ? (
          <>
            <section className="mt-4 rounded-2xl border border-[#282e2a] bg-[#121613] p-5">
              <div className="flex items-center gap-2 text-sm font-semibold"><Clock3 className="w-4 h-4 text-green-300" /> Session timing</div>
              <div className="mt-3 grid grid-cols-2 gap-3">
                <div className="rounded-xl bg-[#0b100d] p-3">
                  <div className="text-[10px] uppercase tracking-wider text-gray-500">Time played</div>
                  <div className="mt-1 text-2xl font-mono font-bold">{durationLabel(session.elapsed_seconds)}</div>
                </div>
                <div className="rounded-xl bg-[#0b100d] p-3">
                  <div className="text-[10px] uppercase tracking-wider text-gray-500">Status</div>
                  <div className="mt-1 text-base font-semibold">{session.is_paused ? "Paused" : "Running"}</div>
                </div>
              </div>
              <p className="mt-3 text-xs text-gray-500">Basic session information. Verify the session PIN to view the bill and order snacks.</p>
            </section>
            {pinRequired ? (
              <form onSubmit={verifyPin} className="mt-4 rounded-2xl border border-green-800/40 bg-[#121613] p-5">
                <div className="flex items-center gap-2 font-semibold"><LockKeyhole className="w-4 h-4 text-green-300" /> Verify session PIN</div>
                <p className="mt-1 text-xs text-gray-400">Enter the 4-digit PIN provided by club staff. You have 5 attempts.</p>
                {lockoutSeconds > 0 && (
                  <div role="status" aria-live="polite" className="mt-4 rounded-xl border border-amber-700/40 bg-amber-500/10 p-4 text-center">
                    <div className="text-xs font-semibold uppercase tracking-wider text-amber-300">PIN temporarily locked</div>
                    <div className="mt-1 font-mono text-3xl font-black text-amber-200">00:{String(lockoutSeconds).padStart(2, "0")}</div>
                    <p className="mt-1 text-xs text-amber-100/70">Please wait. You can try again when the timer ends.</p>
                  </div>
                )}
                <input
                  value={pin}
                  onChange={(event) => setPin(event.target.value.replace(/\D/g, "").slice(0, 4))}
                  type="password"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={4}
                  placeholder="••••"
                  className="mt-4 h-14 w-full rounded-xl border border-[#364239] bg-[#090d0a] text-center text-2xl tracking-[0.6em] font-mono outline-none focus:border-green-500"
                />
                <button type="submit" disabled={pin.length !== 4 || verifying} className="mt-3 h-12 w-full rounded-xl bg-green-600 hover:bg-green-500 disabled:opacity-40 font-bold">
                  {verifying ? "Verifying…" : lockoutSeconds > 0 ? `Try again in ${lockoutSeconds}s` : "Verify PIN"}
                </button>
              </form>
            ) : (
              <div className="mt-4 rounded-2xl border border-[#282e2a] bg-[#121613] p-4 text-sm text-gray-400">
                This session was started without a PIN. Full bill details and customer ordering are not enabled.
              </div>
            )}
          </>
        ) : (
          <>
            <section className="mt-4 rounded-2xl border border-[#282e2a] bg-[#121613] p-5">
              <div className="flex items-center justify-between gap-2">
                <div className="font-semibold flex items-center gap-2"><CheckCircle2 className="w-4 h-4 text-green-400" /> PIN verified</div>
                <span className="text-[10px] uppercase tracking-wider text-green-300">Live session</span>
              </div>
              <div className="mt-4 grid grid-cols-2 gap-3 text-xs">
                <div><div className="text-gray-500">Customer</div><div className="font-semibold text-white">{session.customer_name || "Guest"}</div></div>
                <div><div className="text-gray-500">Game</div><div className="font-semibold text-white capitalize">{String(table.game_type || "").replaceAll("_", " ")}</div></div>
                <div><div className="text-gray-500">Players</div><div className="font-semibold text-white">{session.player_count || "—"}</div></div>
                <div><div className="text-gray-500">Session status</div><div className="font-semibold text-white">{session.is_paused ? "Paused" : "Running"}</div></div>
                <div className="col-span-2"><div className="text-gray-500">Started at</div><div className="font-semibold text-white">{session.start_time ? new Date(session.start_time).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" }) : "—"}</div></div>
              </div>
              <div className="mt-4 grid grid-cols-2 gap-3">
                <div className="rounded-xl bg-[#0b100d] p-3">
                  <div className="text-[10px] uppercase tracking-wider text-gray-500">Time played</div>
                  <div className="mt-1 text-xl font-mono font-bold">{durationLabel(session.elapsed_seconds)}</div>
                </div>
                <div className="rounded-xl bg-[#0b100d] p-3">
                  <div className="text-[10px] uppercase tracking-wider text-gray-500">Remaining time</div>
                  <div className="mt-1 text-xl font-mono font-bold">{session.remaining_seconds == null ? "—" : durationLabel(session.remaining_seconds)}</div>
                </div>
              </div>
              <div className="mt-3 rounded-xl bg-green-500/10 border border-green-700/30 p-4">
                <div className="text-[10px] uppercase tracking-wider text-green-300/80">Current total bill</div>
                <div className="mt-1 text-3xl font-black">{inr(session.total_bill || 0)}</div>
                <div className="mt-1 space-y-1 text-xs text-gray-300">
                  <div className="flex justify-between"><span>Table / Game charges</span><span>{inr(session.table_amount || 0)}</span></div>
                  {Number(session.rd_amount || 0) > 0 && <div className="flex justify-between"><span>RD</span><span>{inr(session.rd_amount)}</span></div>}
                  <div className="flex justify-between"><span>Snacks</span><span>{inr(session.snacks_amount || 0)}</span></div>
                  {Number(session.discount || 0) > 0 && <div className="flex justify-between"><span>Discount</span><span>-{inr(session.discount)}</span></div>}
                  <div className="flex justify-between"><span>Subtotal</span><span>{inr(session.subtotal ?? session.total_bill ?? 0)}</span></div>
                  {Number(session.tax_amount || 0) > 0 && <div className="flex justify-between"><span>Tax ({Number(session.tax_percent || 0)}%)</span><span>{inr(session.tax_amount)}</span></div>}
                </div>
              </div>
              {session.snacks?.length > 0 && (
                <div className="mt-4 space-y-2">
                  <div className="text-xs uppercase tracking-wider text-gray-500 font-bold">Current orders</div>
                  {session.snacks.map((item, index) => <div key={`${item.name}-${index}`} className="flex justify-between gap-3 text-sm"><span className="text-gray-300">{item.name} × {item.quantity}</span><span>{inr(item.subtotal || 0)}</span></div>)}
                </div>
              )}
            </section>

            <section className="mt-5">
              <div className="flex items-center justify-between gap-3 mb-3">
                <div><h2 className="text-lg font-bold">Order snacks</h2><p className="text-xs text-gray-500">Choose items and send your order to staff.</p></div>
                <UtensilsCrossed className="w-5 h-5 text-green-300" />
              </div>
              {categories.length > 1 && (
                <div className="flex flex-wrap gap-2 mb-3">
                  {categories.map((item) => <button key={item} type="button" onClick={() => setCategory(item)} className={`rounded-full px-3 py-2 text-xs font-semibold border ${category === item ? "border-green-500 bg-green-500/15 text-green-200" : "border-[#303a32] bg-[#111713] text-gray-400"}`}>{item}</button>)}
                </div>
              )}
              <div className="space-y-2">
                {filteredMenu.map((item) => (
                  <div key={item.id} className="rounded-xl border border-[#29312b] bg-[#121713] p-3 flex items-center gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="font-semibold text-sm">{item.name}</div>
                      <div className="mt-1 text-xs text-gray-400">{inr(item.price)}</div>
                    </div>
                    {Number(cart[item.id] || 0) > 0 ? (
                      <div className="flex items-center gap-2">
                        <button type="button" aria-label={`Remove one ${item.name}`} onClick={() => changeQuantity(item.id, -1)} className="h-9 w-9 rounded-lg border border-[#364239] flex items-center justify-center"><Minus className="w-4 h-4" /></button>
                        <span className="w-5 text-center font-mono">{cart[item.id]}</span>
                        <button type="button" aria-label={`Add one ${item.name}`} onClick={() => changeQuantity(item.id, 1)} disabled={Number(cart[item.id] || 0) >= Number(item.stock_quantity || 0)} className="h-9 w-9 rounded-lg bg-green-700 flex items-center justify-center disabled:opacity-40"><Plus className="w-4 h-4" /></button>
                      </div>
                    ) : (
                      <button type="button" onClick={() => changeQuantity(item.id, 1)} disabled={Number(item.stock_quantity ?? 0) <= 0} className="h-9 px-4 rounded-lg bg-green-700 hover:bg-green-600 text-sm font-semibold disabled:opacity-40 disabled:cursor-not-allowed">Add</button>
                    )}
                  </div>
                ))}
                {filteredMenu.length === 0 && <div className="rounded-xl border border-dashed border-[#303a32] p-6 text-center text-sm text-gray-500">No items in this category.</div>}
              </div>
            </section>

            {notice && <div className="mt-4 rounded-xl border border-green-700/40 bg-green-500/10 p-3 text-sm text-green-200">{notice}</div>}
            {cartItems.length > 0 && (
              <div className="sticky bottom-3 z-10 mt-5 rounded-2xl border border-green-700/40 bg-[#142019]/95 backdrop-blur p-4 shadow-2xl">
                <div className="flex items-center justify-between gap-3 mb-3">
                  <div className="flex items-center gap-2 text-sm font-semibold"><ShoppingBag className="w-4 h-4 text-green-300" /> {cartItems.reduce((sum, item) => sum + item.quantity, 0)} items</div>
                  <div className="text-lg font-black">{inr(cartTotal)}</div>
                </div>
                <button type="button" onClick={placeOrder} disabled={ordering} className="h-12 w-full rounded-xl bg-green-600 hover:bg-green-500 disabled:opacity-40 font-bold">
                  {ordering ? "Sending order…" : "Place Order"}
                </button>
              </div>
            )}
          </>
        )}

        {error && <div className="mt-4 rounded-xl border border-red-900/50 bg-red-950/30 p-3 text-sm text-red-200">{error}</div>}
        <footer className="pt-8 pb-4 text-center text-[10px] tracking-wider text-gray-600">POWERED BY CUEOPS</footer>
      </div>
    </main>
  );
}
