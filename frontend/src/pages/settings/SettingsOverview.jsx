import { Link } from "react-router-dom";
import { Timer, Clock3, Gamepad2, ChevronRight } from "lucide-react";

const items = [
  { to: "/settings/timer-alerts", title: "Timer Alerts", description: "Control timer warnings, alert sounds and desktop notifications.", icon: Timer },
  { to: "/settings/happy-hours", title: "Happy Hours", description: "Create scheduled discounts for selected games and days.", icon: Clock3 },
  { to: "/settings/game-pricing", title: "Game Pricing", description: "Manage Snooker, Mini Snooker, Pool, PS5 and add-on rates.", icon: Gamepad2 },
];
export default function SettingsOverview() {
 return <div className="max-w-5xl mx-auto space-y-6">
  <div><h1 className="text-2xl font-bold text-white">Settings Overview</h1><p className="mt-2 text-sm text-gray-400">Choose a settings section to manage your club configuration.</p></div>
  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
   {items.map(({to,title,description,icon:Icon}) => <Link key={to} to={to} className="group rounded-2xl border border-[#292929] bg-[#141414] p-5 hover:border-green-700/50 hover:bg-[#171a17] transition-colors">
    <div className="flex items-start justify-between gap-4"><div className="h-11 w-11 rounded-xl bg-green-500/10 flex items-center justify-center"><Icon className="h-5 w-5 text-green-400"/></div><ChevronRight className="h-5 w-5 text-gray-600 group-hover:text-green-400"/></div>
    <h2 className="mt-4 text-lg font-bold text-white">{title}</h2><p className="mt-1 text-sm text-gray-400">{description}</p>
   </Link>)}
  </div>
 </div>;
}
