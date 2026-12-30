import { Outlet } from "react-router-dom";

export default function BillsLayout() {
  return (
    <div className="space-y-5" data-testid="bills-module">
      <Outlet />
    </div>
  );
}
