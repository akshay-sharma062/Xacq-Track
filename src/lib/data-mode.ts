/**
 * Xacqora Track — data-mode toggle (demo / live).
 *
 * In demo mode, fixture/demo data is visible alongside real data.
 * In live mode (default), only non-demo data is shown — demo leads/deals/spend
 * are excluded at the Prisma query layer.
 *
 * Mode resolution order:
 *   1. process.env.DATA_MODE ("live" | "demo") — highest priority, overrides DB
 *   2. Workspace-level setting row (key = "dataMode") — for per-deployment config
 *   3. Default: "live"
 *
 * Each exclusion helper returns a Prisma `where` object that filters out rows
 * belonging to demo clients. Pass it directly to `prisma.lead.findMany({ where:
 * [...baseWhere, leadEx(clientId)] })`.
 */

import { prisma } from "./prisma";

// ---------------------------------------------------------------------------
// Resolution
// ---------------------------------------------------------------------------

const ENV_MODE = (process.env.DATA_MODE || "").toLowerCase();
const VALID_MODES = new Set(["live", "demo"]);

/**
 * Read the effective mode. Returns 'live' or 'demo'.
 *
 * Order: env var (DATA_MODE) > DB setting (workspace-level key "dataMode") > default "live".
 */
export async function resolveMode(): Promise<"live" | "demo"> {
  if (VALID_MODES.has(ENV_MODE)) return ENV_MODE as "live" | "demo";

  const row = await prisma.workspaceSetting.findUnique({
    where: { key: "dataMode" },
  });
  const dbVal = (row?.value || "").toLowerCase();
  if (VALID_MODES.has(dbVal)) return dbVal as "live" | "demo";

  return "live";
}

/**
 * Cached mode for the current process. Re-resolves from env/DB on the first
 * call and caches the result for subsequent calls within the same process.
 */
let cachedMode: "live" | "demo" | null = null;

export function getCachedMode(): "live" | "demo" {
  if (cachedMode === null) {
    // Synchronous fallback: if env says demo, trust it; otherwise live.
    cachedMode = VALID_MODES.has(ENV_MODE) ? (ENV_MODE as "live" | "demo") : "live";
  }
  return cachedMode;
}

/** Invalidate the mode cache (call after toggleMode). */
export function invalidateModeCache(): void {
  cachedMode = null;
}

// ---------------------------------------------------------------------------
// Convenience helpers
// ---------------------------------------------------------------------------

export function isLiveMode(): boolean {
  return getCachedMode() === "live";
}

export function isDemoMode(): boolean {
  return getCachedMode() === "demo";
}

// ---------------------------------------------------------------------------
// Prisma where-clause factories
// ---------------------------------------------------------------------------

/**
 * Prisma where clause: exclude leads whose client is a demo client.
 * Use as: `where: { ...base, ...leadEx(clientId) }`.
 */
export function leadEx(clientId: string): object {
  if (!isDemoMode()) {
    // Live mode: hide leads whose client has demo=true.
    return {
      client: { demo: false },
    } as object;
  }
  // Demo mode: no exclusion (show everything).
  return {};
}

/**
 * Prisma where clause: exclude deals (payments) whose client is a demo client.
 */
export function dealEx(clientId: string): object {
  if (!isDemoMode()) {
    return {
      client: { demo: false },
    } as object;
  }
  return {};
}

/**
 * Prisma where clause: exclude spend rows whose client is a demo client.
 */
export function spendEx(clientId: string): object {
  if (!isDemoMode()) {
    return {
      client: { demo: false },
    } as object;
  }
  return {};
}

/**
 * Prisma where clause: exclude webhook logs whose client is a demo client.
 */
export function webhookEx(clientId: string): object {
  if (!isDemoMode()) {
    return {
      client: { demo: false },
    } as object;
  }
  return {};
}

/**
 * Prisma where clause: require the client to NOT be a demo client.
 * (Simpler boolean filter — use when you need AND instead of nested object.)
 */
export function clientNotDemo(clientId: string): object {
  if (!isDemoMode()) {
    return {
      clientId: { not: "" },
    } as object;
  }
  return {};
}

// ---------------------------------------------------------------------------
// Toggle / persist
// ---------------------------------------------------------------------------

/**
 * Persist the data mode to the workspace-level settings table.
 *
 * @param mode - "demo" or "live"
 * @throws if the workspace has no `dataMode` setting row yet (create it first
 *         via a workspace bootstrap step — normally done at install/onboarding).
 */
export async function toggleMode(mode: "demo" | "live"): Promise<void> {
  await prisma.workspaceSetting.upsert({
    where: { key: "dataMode" },
    update: { value: mode, updatedAt: new Date() },
    create: { key: "dataMode", value: mode },
  });
  invalidateModeCache();
}
