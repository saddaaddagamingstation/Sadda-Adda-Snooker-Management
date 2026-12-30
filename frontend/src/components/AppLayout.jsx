import { Outlet, NavLink, Link, useNavigate } from "react-router-dom";
import { useAuth } from "@/lib/auth";
import {
  LayoutDashboard,
  Grid3x3,
  Timer,
  Gamepad2,
  UtensilsCrossed,
  ClipboardList,
  BarChart3,
  ReceiptText,
  Users,
  LogOut,
  Menu,
  X,
  Wallet,
  CreditCard,
  Package,
  Settings,
  Gauge,
} from "lucide-react";

import { useState, useEffect } from "react";
import api from "@/lib/api";
import PageSkeleton from "@/components/states/PageSkeleton";
import { Suspense } from "react";
import { DEVELOPER_SETTINGS_ENABLED } from "@/config/developerSettings";

// Share an in-flight club request across React StrictMode's development-only
// mount/cleanup/remount cycle. This is deliberately not a persistent cache:
// later genuine mounts can fetch the latest club name again.
let clubRequestPromise = null;

function getClubDetails() {
  if (!clubRequestPromise) {
    clubRequestPromise = api
      .get("/club")
      .then((response) => response.data)
      .finally(() => {
        clubRequestPromise = null;
      });
  }

  return clubRequestPromise;
}

const navItems = [
  { to: "/dashboard", icon: LayoutDashboard, label: "Dashboard", perm: "view_dashboard" },
  { to: "/tables", icon: Grid3x3, label: "Tables", perm: "view_tables" },
  { to: "/ps5", icon: Gamepad2, label: "PS5 Management", perm: "view_ps5" },
  { to: "/memberships", icon: Users, label: "Membership", perm: "view_memberships" },
  { to: "/packages", icon: Package, label: "Packages", perm: "view_packages" },
  { to: "/sessions", icon: Timer, label: "Sessions", perm: "view_sessions" },
  { to: "/snacks", icon: UtensilsCrossed, label: "Snacks", perm: "view_snacks" },
  { to: "/food-orders", icon: ClipboardList, label: "Food Orders", perm: "view_food_orders" },
  { to: "/expenses", icon: Wallet, label: "Expenses", perm: "view_expenses" },
  { to: "/credit", icon: CreditCard, label: "Credit Management", perm: "view_credit" },
  { to: "/bills", icon: ReceiptText, label: "Bills", perm: "view_sessions" },
  { to: "/reports", icon: BarChart3, label: "Reports", perm: "view_reports" },
  { to: "/staff", icon: Users, label: "Staff", perm: "view_staff" },
  { to: "/settings", icon: Settings, label: "Settings", perm: "view_settings" },
  ...(DEVELOPER_SETTINGS_ENABLED ? [{ to: "/developer-settings", icon: Gauge, label: "Developer Settings" }] : []),
];

export default function AppLayout() {
  const { user, logout, can } = useAuth();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [club, setClub] = useState("Sadda Adda Snooker");

  useEffect(() => {
    let active = true;

    getClubDetails()
      .then((data) => {
        if (active && data?.name) setClub(data.name);
      })
      .catch(() => {});

    return () => {
      active = false;
    };
  }, []);

  const items = navItems.filter((i) => !i.perm || can(i.perm));
  const handleLogout = () => { logout(); navigate("/login"); };
  const closeMenu = () => setOpen(false);

  return (
    <div className="min-h-screen flex bg-[#0A0A0A] text-white">
      <aside
        id="mobile-navigation"
        data-testid="sidebar"
        aria-label="Main navigation"
        className={`fixed lg:sticky top-0 left-0 z-40 h-screen w-56 bg-[#0d0d0d] border-r border-[#1c1c1c] flex flex-col transition-transform ${open ? "translate-x-0" : "-translate-x-full"} lg:translate-x-0`}
      >
        <Link to="/dashboard" onClick={closeMenu} aria-label="Cue Ops - Go to dashboard" className="p-4 flex items-center gap-3 border-b border-[#1c1c1c] cursor-pointer hover:bg-[#111111] transition-colors">
          <div className="relative w-9 h-9 rounded-full bg-white flex items-center justify-center shadow-[0_0_18px_rgba(21,128,61,0.4)] shrink-0">
            <img src="logo.png" alt="Cue Ops" className="w-7 h-7 object-contain" />
          </div>
          <div className="min-w-0"><div className="text-[25px] uppercase tracking-[0.05em] text-white font-bold">Cue Ops</div></div>
        </Link>

        <nav aria-label="Primary navigation" className="flex-1 px-3 py-4 space-y-1 overflow-y-auto">
          {items.map(({ to, icon: Icon, label }) => (
            <NavLink key={to} to={to} data-testid={`nav-${label.toLowerCase()}`} onClick={closeMenu}
              className={({ isActive }) => `flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-all ${isActive ? "bg-green-700/15 text-green-400 border border-green-700/30" : "text-gray-400 hover:bg-[#1c1c1c] hover:text-white border border-transparent"}`}>
              <Icon aria-hidden="true" className="w-5 h-5 shrink-0" />
              <span>{label}</span>
            </NavLink>
          ))}
        </nav>

        <div className="p-3 border-t border-[#1c1c1c]">
          <button type="button" data-testid="logout-btn" aria-label="Sign out" onClick={handleLogout} className="w-full flex items-center justify-center gap-2 px-3 py-2.5 rounded-lg bg-[#1c1c1c] hover:bg-red-900/30 hover:text-red-300 text-gray-300 text-sm font-medium transition-all border border-[#262626] hover:border-red-900/50">
            <LogOut aria-hidden="true" className="w-4 h-4" /><span>Sign out</span>
          </button>
        </div>
      </aside>

      {open && <button type="button" aria-label="Close navigation menu" data-testid="mobile-menu-overlay" className="fixed inset-0 bg-black/60 z-30 lg:hidden cursor-default" onClick={closeMenu} />}

      <div className="flex-1 flex flex-col min-w-0">
        <header className="relative sticky top-0 z-20 bg-[#0A0A0A]/90 backdrop-blur border-b border-[#1c1c1c] px-4 lg:px-8 py-3 h-16 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <button type="button" data-testid="mobile-menu" aria-label={open ? "Close navigation menu" : "Open navigation menu"} aria-expanded={open} aria-controls="mobile-navigation" onClick={() => setOpen(!open)} className="lg:hidden p-2 rounded-lg bg-[#141414] border border-[#262626] hover:bg-[#1c1c1c] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-500 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0A0A0A]">
              {open ? <X aria-hidden="true" className="w-5 h-5" /> : <Menu aria-hidden="true" className="w-5 h-5" />}
            </button>
          </div>
          <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-[calc(100%-140px)] sm:w-auto sm:max-w-[50%] pointer-events-none">
            <div className="text-base sm:text-3xl font-bold tracking-tight whitespace-nowrap truncate text-center" aria-label={`Club: ${club}`}>{club}</div>
          </div>
          <div className="relative ml-auto min-w-0 flex items-center justify-end">
            <div className="hidden sm:flex items-center gap-2 sm:gap-3 rounded-xl border border-[#262626] bg-[#141414] px-2.5 sm:px-3 py-2 max-w-[46vw]" aria-label={`Signed in as ${user?.name || "user"}, ${user?.role || "user"}`}>
              <div className="w-8 h-8 rounded-full bg-green-700/15 border border-green-700/30 flex items-center justify-center shrink-0 text-green-400 text-xs font-bold">
                {(user?.name || "U").trim().charAt(0).toUpperCase()}
              </div>
              <div className="min-w-0 text-right leading-tight">
                <div className="text-[10px] sm:text-xs text-gray-300 whitespace-nowrap">Hi, <span className="text-white font-semibold">{user?.name || "there"}</span> <span className="text-green-400 font-semibold capitalize">({user?.role || "user"})</span></div>
              </div>
            </div>

            <button
              type="button"
              className="sm:hidden w-9 h-9 rounded-full bg-green-700/15 border border-green-700/30 flex items-center justify-center text-green-400 text-sm font-bold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-500"
              aria-label={`Profile: ${user?.name || "user"}, ${user?.role || "user"}`}
              aria-expanded={profileOpen}
              onClick={() => setProfileOpen((value) => !value)}
            >
              {(user?.name || "U").trim().charAt(0).toUpperCase()}
            </button>

            {profileOpen && (
              <div className="sm:hidden absolute right-0 top-full mt-2 z-50 min-w-[180px] rounded-xl border border-[#303030] bg-[#171717] p-3 shadow-xl">
                <div className="text-sm font-semibold text-white">{user?.name || "there"}</div>
                <div className="mt-1 text-xs text-green-400 capitalize">{user?.role || "user"}</div>
              </div>
            )}
          </div>
        </header>

        <main id="main-content" className="flex-1 p-4 sm:p-6 lg:p-10 max-w-[1600px] w-full mx-auto">
          <Suspense fallback={<PageSkeleton />}><Outlet /></Suspense>
        </main>
      </div>
    </div>
  );
}
