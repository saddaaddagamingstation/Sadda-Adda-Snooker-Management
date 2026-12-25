import "@/App.css";
import "@/index.css";
import { lazy, Suspense, useEffect, useRef } from "react";
import AppLoadingScreen from "@/components/states/AppLoadingScreen";
import PageState from "@/components/states/PageState";
import { BrowserRouter, Routes, Route, Navigate, useLocation } from "react-router-dom";
import { Toaster } from "sonner";
import { AuthProvider, useAuth } from "@/lib/auth";
import AppLayout from "@/components/AppLayout";
import GlobalNotifications from "@/components/GlobalNotifications";
import Login from "@/pages/Login";

const PublicTableQR = lazy(() => import("@/pages/PublicTableQR"));
const ForgotPassword = lazy(() => import("@/pages/ForgotPassword"));
const ResetPassword = lazy(() => import("@/pages/ResetPassword"));
const Dashboard = lazy(() => import("@/pages/Dashboard"));
const Tables = lazy(() => import("@/pages/Tables"));
const Sessions = lazy(() => import("@/pages/Sessions"));
const Snacks = lazy(() => import("@/pages/Snacks"));
const FoodOrders = lazy(() => import("@/pages/FoodOrders"));
const Reports = lazy(() => import("@/pages/Reports"));
const Expenses = lazy(() => import("@/pages/Expenses"));
const Staff = lazy(() => import("@/pages/Staff"));
const Bill = lazy(() => import("@/pages/Bill"));
const SettingsLayout = lazy(() => import("@/pages/settings/SettingsLayout"));
const SettingsOverview = lazy(() => import("@/pages/settings/SettingsOverview"));
const TimerAlerts = lazy(() => import("@/pages/settings/TimerAlerts"));
const HappyHours = lazy(() => import("@/pages/settings/HappyHours"));
const GamePricing = lazy(() => import("@/pages/settings/GamePricing"));
const TimerExtension = lazy(() => import("@/pages/settings/TimerExtension"));
const CreditLayout = lazy(() => import("@/pages/credit/CreditLayout"));
const CreditOverview = lazy(() => import("@/pages/credit/CreditOverview"));
const Customers = lazy(() => import("@/pages/credit/Customers"));
const CustomerDetails = lazy(() => import("@/pages/credit/CustomerDetails"));
const Transactions = lazy(() => import("@/pages/credit/Transactions"));
const PaymentReceipts = lazy(() => import("@/pages/credit/PaymentReceipts"));
const CreditReceipt = lazy(() => import("@/pages/credit/CreditReceipt"));
const Packages = lazy(() => import("@/pages/Packages"));
const MembershipLayout = lazy(() => import("@/pages/memberships/MembershipLayout"));
const MembershipOverview = lazy(() => import("@/pages/memberships/MembershipOverview"));
const MembershipPackages = lazy(() => import("@/pages/memberships/MembershipPackages"));
const MembershipMembers = lazy(() => import("@/pages/memberships/MembershipMembers"));
const MembershipGameRecords = lazy(() => import("@/pages/memberships/MembershipGameRecords"));
const PS5Layout = lazy(() => import("@/pages/ps5/PS5Layout"));
const PS5Overview = lazy(() => import("@/pages/ps5/PS5Overview"));
const PS5BookingPage = lazy(() => import("@/pages/ps5/PS5BookingPage"));
const PS5Reservations = lazy(() => import("@/pages/ps5/PS5Reservations"));
const PS5LiveSessions = lazy(() => import("@/pages/ps5/PS5LiveSessions"));

// Temporary diagnostics for intermittent navigation failures. Remove after capturing a failure.
function NavigationDiagnostics() {
  const location = useLocation();
  const previousLocation = useRef(null);

  useEffect(() => {
    const current = `${location.pathname}${location.search}${location.hash}`;
    console.info("[CueOps navigation] Router location committed", {
      from: previousLocation.current,
      to: current,
      locationKey: location.key,
      timestamp: new Date().toISOString(),
    });
    previousLocation.current = current;
  }, [location.pathname, location.search, location.hash, location.key]);

  useEffect(() => {
    const onError = (event) => {
      console.error("[CueOps diagnostics] Uncaught window error", {
        message: event.message,
        filename: event.filename,
        line: event.lineno,
        column: event.colno,
        error: event.error,
        timestamp: new Date().toISOString(),
      });
    };
    const onUnhandledRejection = (event) => {
      console.error("[CueOps diagnostics] Unhandled promise rejection", {
        reason: event.reason,
        timestamp: new Date().toISOString(),
      });
    };

    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onUnhandledRejection);
    return () => {
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onUnhandledRejection);
    };
  }, []);

  return null;
}

function RouteLoadingFallback() {
  const location = useLocation();
  useEffect(() => {
    console.warn("[CueOps navigation] Suspense fallback displayed for route", {
      path: `${location.pathname}${location.search}${location.hash}`,
      timestamp: new Date().toISOString(),
    });
  }, [location.pathname, location.search, location.hash]);
  return <AppLoadingScreen />;
}

function Protected({ children, perm }) {
  const { user, authStatus, can, refresh } = useAuth();
  if (authStatus === "checking") return <AppLoadingScreen />;
  if (authStatus === "unavailable") return <div className="min-h-screen flex items-center justify-center bg-[#0A0A0A]"><PageState type="error" title="Unable to connect" description="We couldn't verify your login. Check your internet connection and try again." onRetry={refresh} actionLabel="Retry connection" /></div>;
  if (!user) return <Navigate to="/login" replace />;
  if (perm && !can(perm)) return <Navigate to="/dashboard" replace />;
  return children;
}

export default function App() {
  return <AuthProvider><BrowserRouter><Toaster theme="dark" position="top-right" richColors closeButton /><NavigationDiagnostics /><GlobalNotifications /><Suspense fallback={<RouteLoadingFallback />}><Routes>
    <Route path="/table/:token" element={<PublicTableQR />} />
    <Route path="/login" element={<Login />} />
    <Route path="/forgot-password" element={<ForgotPassword />} />
    <Route path="/reset-password" element={<ResetPassword />} />
    <Route element={<Protected><AppLayout /></Protected>}>
      <Route path="/" element={<Navigate to="/dashboard" replace />} />
      <Route path="/dashboard" element={<Protected perm="view_dashboard"><Dashboard /></Protected>} />
      <Route path="/tables" element={<Protected perm="view_tables"><Tables /></Protected>} />
      <Route path="/sessions" element={<Protected perm="view_sessions"><Sessions /></Protected>} />
      <Route path="/snacks" element={<Protected perm="view_snacks"><Snacks /></Protected>} />
      <Route path="/reports" element={<Protected perm="view_reports"><Reports /></Protected>} />
      <Route path="/expenses" element={<Protected perm="view_expenses"><Expenses /></Protected>} />
      <Route path="/staff" element={<Protected perm="view_staff"><Staff /></Protected>} />
      <Route path="/bill/:id" element={<Bill />} />
      <Route path="/food-orders" element={<Protected perm="view_food_orders"><FoodOrders /></Protected>} />
      <Route path="/packages" element={<Protected perm="view_packages"><Packages /></Protected>} />
    </Route>
    <Route path="/settings" element={<Protected perm="view_settings"><SettingsLayout /></Protected>}>
      <Route index element={<SettingsOverview />} />
      <Route path="timer-alerts" element={<TimerAlerts />} />
      <Route path="happy-hours" element={<HappyHours />} />
      <Route path="game-pricing" element={<GamePricing />} />
      <Route path="timer-extension" element={<TimerExtension />} />
    </Route>
    <Route path="/credit" element={<Protected perm="view_credit"><CreditLayout /></Protected>}>
      <Route index element={<CreditOverview />} />
      <Route path="customers" element={<Customers />} />
      <Route path="customers/:id" element={<CustomerDetails />} />
      <Route path="transactions" element={<Transactions />} />
      <Route path="receipts" element={<PaymentReceipts />} />
      <Route path="receipts/:id" element={<CreditReceipt />} />
    </Route>
    <Route path="/ps5" element={<Protected perm="view_ps5"><PS5Layout /></Protected>}>
      <Route index element={<PS5Overview />} />
      <Route path="bookings" element={<PS5BookingPage />} />
      <Route path="reservations" element={<PS5Reservations />} />
      <Route path="live" element={<PS5LiveSessions />} />
    </Route>
    <Route path="/ps5-bookings" element={<Navigate to="/ps5/bookings" replace />} />
    <Route path="/memberships" element={<Protected perm="view_memberships"><MembershipLayout /></Protected>}>
      <Route index element={<MembershipOverview />} />
      <Route path="packages" element={<MembershipPackages />} />
      <Route path="members" element={<MembershipMembers />} />
      <Route path="game-records" element={<MembershipGameRecords />} />
    </Route>
    <Route path="*" element={<Navigate to="/dashboard" replace />} />
  </Routes></Suspense></BrowserRouter></AuthProvider>;
}
