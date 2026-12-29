
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import api from "@/lib/api";

export const pad = (n) => String(n).padStart(2, "0");

export const dateKey = (d) =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

export const dateTime = (date, time) =>
  new Date(`${date}T${time}:00`);

export const money = (n) =>
  `₹${Number(n || 0).toLocaleString("en-IN", {
    maximumFractionDigits: 2,
  })}`;

export const formatDateTime = (value) =>
  value
    ? new Date(value).toLocaleString("en-IN", {
        dateStyle: "medium",
        timeStyle: "short",
      })
    : "—";

export const clockLabel = (hour, minute = 0) => {
  const h = hour % 12 || 12;
  return `${h}${minute ? `:${pad(minute)}` : ""} ${
    hour < 12 ? "AM" : "PM"
  }`;
};

export const timeOptions = Array.from({ length: 96 }, (_, i) => {
  const h = Math.floor(i / 4);
  const m = (i % 4) * 15;
  const value = `${pad(h)}:${pad(m)}`;

  return {
    value,
    label: `${clockLabel(h, m)} (${value})`,
  };
});

const PS5DataContext = createContext(null);

const EMPTY_PS5_DATA = {
  stations: [],
  bookings: [],
  sessions: [],
  memberships: [],
  packages: [],
  pricing: {
    package_30: {
      1: 65,
      2: 100,
      3: 150,
      4: 185,
    },
    package_60: {
      1: 129,
      2: 199,
      3: 299,
      4: 369,
    },
    game_config: null,
    duration_options: [],
  },
};

export function PS5DataProvider({
  children,
  interval = 30000,
}) {
  const [data, setData] = useState(EMPTY_PS5_DATA);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const loadedRef = useRef(false);
  const requestRef = useRef(null);
  const mountedRef = useRef(true);

  const refresh = useCallback(async (quiet = false) => {
    if (requestRef.current) {
      return requestRef.current;
    }

    if (!quiet && !loadedRef.current) {
      setLoading(true);
      setError(null);
    }

    const request = (async () => {
      try {
        const [
          tablesResponse,
          bookingsResponse,
          sessionsResponse,
          membershipsResponse,
          pricingResponse,
          packagesResponse,
        ] = await Promise.all([
          api.get("/tables"),
          api.get("/ps5-bookings"),
          api.get("/sessions/active"),
          api.get("/memberships"),
          api.get("/settings/game-pricing"),
          api.get("/packages"),
        ]);

        const rows = Array.isArray(tablesResponse.data)
          ? tablesResponse.data
          : tablesResponse.data?.tables || [];

        const stations = rows.filter(
          (table) =>
            String(table.game_type || "").toLowerCase() === "ps5" ||
            String(table.table_size || "").toLowerCase() === "ps5"
        );

        const gameConfig =
          pricingResponse.data?.game_configs?.ps5 || null;

        const durationOptions =
          pricingResponse.data?.duration_options?.ps5 ||
          gameConfig?.fixed_duration?.durations ||
          [];

        const nextData = {
          stations,

          bookings: Array.isArray(bookingsResponse.data)
            ? bookingsResponse.data
            : [],

          sessions: (
            Array.isArray(sessionsResponse.data)
              ? sessionsResponse.data
              : []
          ).filter((session) =>
            stations.some(
              (station) => station.id === session.table_id
            )
          ),

          memberships: (
            Array.isArray(membershipsResponse.data)
              ? membershipsResponse.data
              : []
          ).filter(
            (membership) =>
              !membership.is_expired &&
              Number(membership.remaining_total_seconds || 0) > 0
          ),

          pricing: {
            ...(pricingResponse.data?.ps5 ||
              EMPTY_PS5_DATA.pricing),

            game_config: gameConfig,

            duration_options: durationOptions,
          },

          packages: Array.isArray(packagesResponse.data)
            ? packagesResponse.data
            : [],
        };

        if (mountedRef.current) {
          setData(nextData);
          setError(null);
          loadedRef.current = true;
        }

        return nextData;
      } catch (e) {
        const message =
          e.response?.data?.detail ||
          "Could not load PS5 data. Check your connection and try again.";

        if (mountedRef.current && !quiet) {
          setError(message);
        }

        throw e;
      } finally {
        if (mountedRef.current) {
          setLoading(false);
        }

        requestRef.current = null;
      }
    })();

    requestRef.current = request;

    try {
      return await request;
    } catch {
      return null;
    }
  }, []);

  const refreshLive = useCallback(async () => {
    if (document.visibilityState !== "visible" || requestRef.current) return;
    const request = (async () => {
      try {
        const [tablesResponse, bookingsResponse, sessionsResponse] = await Promise.all([
          api.get("/tables"),
          api.get("/ps5-bookings"),
          api.get("/sessions/active"),
        ]);
        const rows = Array.isArray(tablesResponse.data) ? tablesResponse.data : tablesResponse.data?.tables || [];
        const stations = rows.filter((table) =>
          String(table.game_type || "").toLowerCase() === "ps5" ||
          String(table.table_size || "").toLowerCase() === "ps5"
        );
        if (mountedRef.current) {
          setData((current) => ({
            ...current,
            stations,
            bookings: Array.isArray(bookingsResponse.data) ? bookingsResponse.data : [],
            sessions: (Array.isArray(sessionsResponse.data) ? sessionsResponse.data : []).filter((session) =>
              stations.some((station) => station.id === session.table_id)
            ),
          }));
          setError(null);
          loadedRef.current = true;
        }
      } catch (e) {
        if (mountedRef.current && !loadedRef.current) setError(e.response?.data?.detail || "Could not refresh PS5 live data.");
      } finally {
        requestRef.current = null;
      }
    })();
    requestRef.current = request;
    await request;
  }, []);

  useEffect(() => {
    mountedRef.current = true;

    // Initial/manual refresh includes reference data (memberships, pricing and packages).
    refresh(false);

    // Recurring refresh only loads live availability data. Static reference
    // data is not fetched every 30 seconds.
    const refreshIfVisible = () => {
      if (document.visibilityState === "visible") refreshLive();
    };
    const timer = setInterval(refreshIfVisible, interval);
    const handleVisibility = () => {
      if (document.visibilityState === "visible") refreshLive();
    };
    window.addEventListener("focus", handleVisibility);
    document.addEventListener("visibilitychange", handleVisibility);

    return () => {
      mountedRef.current = false;
      clearInterval(timer);
      window.removeEventListener("focus", handleVisibility);
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, [interval, refresh, refreshLive]);

  return (
    <PS5DataContext.Provider
      value={{
        ...data,
        loading,
        error,
        refresh,
      }}
    >
      {children}
    </PS5DataContext.Provider>
  );
}

export function usePS5Data() {
  const context = useContext(PS5DataContext);

  if (!context) {
    throw new Error(
      "usePS5Data must be used inside PS5DataProvider"
    );
  }

  return context;
}

export function conflictFor(
  station,
  start,
  end,
  bookings,
  sessions
) {
  if (
    String(station.status || "").toLowerCase() === "maintenance"
  ) {
    return {
      kind: "maintenance",
      label: "Maintenance",
    };
  }

  const active = sessions.find(
    (s) =>
      s.table_id === station.id &&
      s.status === "active"
  );

  if (active) {
    const sessionStart = active.start_time
      ? new Date(active.start_time)
      : null;

    let availableAt = null;

    if (active.billing_type === "membership") {
      if (
        active.membership_exhausted &&
        active.pause_started_at
      ) {
        availableAt = new Date(active.pause_started_at);
      } else if (
        !active.is_paused &&
        active.membership_state
      ) {
        const dailyRemaining = Math.max(
          0,
          Number(
            active.membership_state.remaining_seconds_today || 0
          )
        );

        const totalRemaining = Math.max(
          0,
          Number(
            active.membership_state.remaining_total_seconds || 0
          )
        );

        const creditSeconds = Math.min(
          dailyRemaining,
          totalRemaining
        );

        const expiry = active.membership_state.expires_at
          ? new Date(active.membership_state.expires_at)
          : null;

        if (creditSeconds > 0) {
          availableAt = new Date(
            Date.now() + creditSeconds * 1000
          );

          if (
            expiry &&
            !Number.isNaN(expiry.getTime()) &&
            expiry < availableAt
          ) {
            availableAt = expiry;
          }
        } else {
          availableAt = new Date();
        }
      }

      if (
        availableAt &&
        !Number.isNaN(availableAt.getTime())
      ) {
        if (
          sessionStart &&
          start < availableAt &&
          end > sessionStart
        ) {
          return {
            kind: "live",
            label: `Membership live until ${availableAt.toLocaleTimeString(
              "en-IN",
              {
                hour: "2-digit",
                minute: "2-digit",
              }
            )}`,
          };
        }
      } else if (!active.membership_exhausted) {
        return {
          kind: "live",
          label: `Live · ${active.customer_name || "Playing"}`,
        };
      }
    } else {
      if (active.game_timer_enabled) {
        const mode = active.timer_mode;

        if (mode === "awaiting_decision") {
          if (active.timer_expired_at) {
            availableAt = new Date(active.timer_expired_at);
          } else if (active.timer_started_at) {
            availableAt = new Date(
              new Date(active.timer_started_at).getTime() +
                Number(active.timer_remaining_seconds || 0) *
                  1000
            );
          }
        } else if (
          mode === "countdown" &&
          !active.is_paused &&
          active.timer_started_at
        ) {
          availableAt = new Date(
            new Date(active.timer_started_at).getTime() +
              Number(active.timer_remaining_seconds || 0) *
                1000
          );
        }
      }

      if (
        !availableAt ||
        Number.isNaN(availableAt.getTime())
      ) {
        return {
          kind: "live",
          label: `Live · ${active.customer_name || "Playing"}`,
        };
      }

      if (start < availableAt) {
        return {
          kind: "live",
          label: `Live until ${availableAt.toLocaleTimeString(
            "en-IN",
            {
              hour: "2-digit",
              minute: "2-digit",
            }
          )}`,
        };
      }
    }
  } else if (
    String(station.status || "").toLowerCase() === "running"
  ) {
    return {
      kind: "live",
      label: "Currently running",
    };
  }

  const booking = bookings.find(
    (b) =>
      b.table_id === station.id &&
      b.status === "confirmed" &&
      new Date(b.start_at) < end &&
      new Date(b.end_at) > start
  );

  return booking
    ? {
        kind: "booked",
        label: `Booked · ${booking.customer_name}`,
        booking,
      }
    : null;
}
