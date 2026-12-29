import api from "@/lib/api";

const cache = {
  overview: null,
  customers: null,
  transactions: null,
  receipts: null,
};
const inFlight = {};

async function loadCached(key, request, force = false) {
  if (!force && cache[key] !== null) return cache[key];
  if (!force && inFlight[key]) return inFlight[key];

  const pending = request().then((response) => {
    cache[key] = response.data;
    return response.data;
  });

  inFlight[key] = pending;
  try {
    return await pending;
  } finally {
    if (inFlight[key] === pending) delete inFlight[key];
  }
}

export const loadCreditOverview = (force = false) =>
  loadCached("overview", () => api.get("/credit/overview"), force);

export const loadCreditCustomers = (query = "", force = false) => {
  const normalized = String(query || "").trim();
  if (normalized) {
    return api.get("/credit/customers", {
      params: { search: normalized, limit: 250 },
    }).then((response) => response.data || []);
  }
  return loadCached(
    "customers",
    () => api.get("/credit/customers", { params: { search: "", limit: 250 } }),
    force
  );
};

export const loadCreditTransactions = (type = "all", search = "", force = false) => {
  const normalizedSearch = String(search || "").trim();
  if (type !== "all" || normalizedSearch) {
    return api.get("/credit/transactions", {
      params: {
        transaction_type: type,
        customer_search: normalizedSearch || undefined,
        limit: 500,
      },
    }).then((response) => response.data || []);
  }
  return loadCached(
    "transactions",
    () => api.get("/credit/transactions", {
      params: { transaction_type: "all", customer_search: undefined, limit: 500 },
    }),
    force
  );
};

export const loadCreditReceipts = (force = false) =>
  loadCached(
    "receipts",
    () => api.get("/credit/receipts", { params: { limit: 500 } }),
    force
  );

export function invalidateCreditData(...keys) {
  const selected = keys.length ? keys : Object.keys(cache);
  selected.forEach((key) => {
    if (Object.prototype.hasOwnProperty.call(cache, key)) cache[key] = null;
  });
}

export async function prefetchCreditTabs() {
  try {
    await loadCreditOverview();
  } catch {
    // Overview displays its own error state; continue warming other tabs.
  }

  for (const loader of [
    () => loadCreditCustomers(),
    () => loadCreditTransactions(),
    () => loadCreditReceipts(),
  ]) {
    try {
      await loader();
    } catch {
      // A failed page retries when opened.
    }
  }
}
