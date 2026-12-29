import api from "@/lib/api";

const cache = {
  overview: null,
  packages: null,
  members: null,
  gameRecords: null,
};
const inFlight = {};

async function loadCached(key, url, force = false) {
  if (!force && cache[key] !== null) return cache[key];
  if (!force && inFlight[key]) return inFlight[key];

  const request = api.get(url).then((response) => {
    cache[key] = response.data;
    return response.data;
  });

  inFlight[key] = request;
  try {
    return await request;
  } finally {
    if (inFlight[key] === request) delete inFlight[key];
  }
}

export const loadMembershipOverview = (force = false) =>
  loadCached("overview", "/membership-admin/overview", force);

export const loadMembershipPackages = (force = false) =>
  loadCached("packages", "/membership-admin/packages", force);

export const loadMembershipMembers = (force = false) =>
  loadCached("members", "/membership-admin/members", force);

export const loadMembershipGameRecords = (force = false) =>
  loadCached("gameRecords", "/membership-admin/game-records", force);

export function invalidateMembershipData(key) {
  if (key in cache) delete cache[key];
}

// Runs after the overview request. Each tab is prefetched in order so the
// first screen gets priority and the remaining tabs warm in the background.
export async function prefetchMembershipTabs() {
  try {
    await loadMembershipOverview();
  } catch {
    // The Overview page owns its error UI; continue warming other tabs.
  }

  for (const loader of [
    loadMembershipPackages,
    loadMembershipMembers,
    loadMembershipGameRecords,
  ]) {
    try {
      await loader();
    } catch {
      // A failed tab can retry when the user opens it.
    }
  }
}
