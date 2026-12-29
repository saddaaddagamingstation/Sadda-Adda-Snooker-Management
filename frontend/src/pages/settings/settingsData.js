import api from "@/lib/api";

// Settings are read frequently while navigating between tabs. Keep a short-lived
// shared cache so pages reuse the same response instead of issuing duplicate GETs.
const CACHE_TTL_MS = 30_000;
const cache = {
  gamePricing: { value: null, timestamp: 0 },
  happyHours: { value: null, timestamp: 0 },
  timerExtension: { value: null, timestamp: 0 },
};
const inFlight = {};

async function load(key, request, force = false) {
  const entry = cache[key];
  const fresh = entry.value !== null && Date.now() - entry.timestamp < CACHE_TTL_MS;
  if (!force && fresh) return entry.value;
  if (!force && inFlight[key]) return inFlight[key];

  const pending = request().then(({ data }) => {
    cache[key] = { value: data, timestamp: Date.now() };
    return data;
  });
  inFlight[key] = pending;
  try {
    return await pending;
  } finally {
    if (inFlight[key] === pending) delete inFlight[key];
  }
}

export const loadGamePricing = (force = false) =>
  load("gamePricing", () => api.get("/settings/game-pricing"), force);

export const loadHappyHours = (force = false) =>
  load("happyHours", () => api.get("/settings/happy-hours"), force);

export const loadTimerExtension = (force = false) =>
  load("timerExtension", () => api.get("/settings/timer-extension"), force);

export function invalidateSettings(...keys) {
  const selected = keys.length ? keys : Object.keys(cache);
  selected.forEach((key) => {
    if (cache[key]) cache[key] = { value: null, timestamp: 0 };
  });
}

export function prefetchSettings() {
  // Independent settings endpoints can load in parallel. Failures are intentionally
  // swallowed here; the destination page will retry and show its normal error state.
  return Promise.allSettled([
    loadGamePricing(),
    loadHappyHours(),
    loadTimerExtension(),
  ]);
}
