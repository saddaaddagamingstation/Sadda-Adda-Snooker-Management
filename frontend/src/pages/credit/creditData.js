import api from "@/lib/api";

const cache = {
  overview: null,
  customers: null,
  transactions: null,
  receipts: null,
};

const inFlight = {};

const cacheEpoch = {
  overview: 0,
  customers: 0,
  transactions: 0,
  receipts: 0,
};

async function loadCached(key, request, force = false) {
  // A forced refresh supersedes any older request for this cache entry.
  if (force) {
    cacheEpoch[key] += 1;
    cache[key] = null;
    delete inFlight[key];
  }

  if (cache[key] !== null) return cache[key];

  if (inFlight[key]?.epoch === cacheEpoch[key]) {
    return inFlight[key].promise;
  }

  const requestEpoch = cacheEpoch[key];

  const pending = request().then((response) => {
    // Prevent an older request from overwriting newer cache data.
    if (cacheEpoch[key] === requestEpoch) {
      cache[key] = response.data;
    }

    return response.data;
  });

  inFlight[key] = {
    promise: pending,
    epoch: requestEpoch,
  };

  try {
    return await pending;
  } finally {
    if (inFlight[key]?.promise === pending) {
      delete inFlight[key];
    }
  }
}

export const loadCreditOverview = (force = false) =>
  loadCached(
    "overview",
    () => api.get("/credit/overview"),
    force
  );

export const loadCreditCustomers = (query = "", force = false) => {
  const normalized = String(query || "").trim();

  if (normalized) {
    return api
      .get("/credit/customers", {
        params: {
          search: normalized,
          limit: 250,
        },
      })
      .then((response) => response.data || []);
  }

  return loadCached(
    "customers",
    () =>
      api.get("/credit/customers", {
        params: {
          search: "",
          limit: 250,
        },
      }),
    force
  );
};

export const loadCreditTransactions = (
  type = "all",
  search = "",
  force = false
) => {
  const normalizedSearch = String(search || "").trim();

  if (type !== "all" || normalizedSearch) {
    return api
      .get("/credit/transactions", {
        params: {
          transaction_type: type,
          customer_search: normalizedSearch || undefined,
          limit: 500,
        },
      })
      .then((response) => response.data || []);
  }

  return loadCached(
    "transactions",
    () =>
      api.get("/credit/transactions", {
        params: {
          transaction_type: "all",
          customer_search: undefined,
          limit: 500,
        },
      }),
    force
  );
};

export const loadCreditReceipts = (force = false) =>
  loadCached(
    "receipts",
    () =>
      api.get("/credit/receipts", {
        params: {
          limit: 500,
        },
      }),
    force
  );

export function invalidateCreditData(...keys) {
  const selected = keys.length ? keys : Object.keys(cache);

  selected.forEach((key) => {
    if (Object.prototype.hasOwnProperty.call(cache, key)) {
      cacheEpoch[key] += 1;
      cache[key] = null;
      delete inFlight[key];
    }
  });
}

export async function prefetchCreditTabs() {
  try {
    await loadCreditOverview();
  } catch {
    // Overview displays its own error state.
    // Continue warming other tabs.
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