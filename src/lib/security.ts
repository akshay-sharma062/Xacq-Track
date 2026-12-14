/**
 * Security helpers (spec 10). These are the "not optional in any phase" rules
 * from the checklist, implemented as small pure helpers so the API routes stay
 * thin and every screen/API can enforce them consistently:
 *   - every inbound webhook verified by signature or shared secret BEFORE work;
 *   - rate limit on the public ingest API;
 *   - audit logging of exports + phone access;
 *   - phone/email masked for roles that don't need them.
 *
 * Also includes role-based access helpers (spec 5.10), OTP rate limiting,
 * PII masking, key-security checks, password utilities, user lookup, and
 * session invalidation.
 */
import { prisma } from "./prisma";
import type { Session } from "./session";
import { OTP_RATE_LIMIT_PER_HOUR, RateLimitError } from "./otp";

// ---------------------------------------------------------------------------
// Team roles (spec 5.10).
// ---------------------------------------------------------------------------
export const TEAM_ROLES = ["owner", "admin", "media_buyer", "sales_rep", "viewer"] as const;

export type TeamRole = (typeof TEAM_ROLES)[number];

// ---------------------------------------------------------------------------
// Role capability helpers.
// ---------------------------------------------------------------------------

/**
 * Roles that can see full contact details (name, phone, email).
 * sales_rep and viewer get masked PII (last-4 only).
 */
export function roleSeesFullContacts(role: string): boolean {
  return role === "owner" || role === "admin";
}

/**
 * Roles that can view leads. sales_rep can see leads (but masked PII).
 * viewer can see leads read-only.
 */
export function roleCanSeeLeads(role: string): boolean {
  return role === "owner" || role === "admin" || role === "media_buyer" || role === "sales_rep" || role === "viewer";
}

/**
 * Roles that can modify leads (create, update, delete, assign).
 */
export function roleCanEditLeads(role: string): boolean {
  return role === "owner" || role === "admin" || role === "media_buyer";
}

/**
 * Roles that can access settings pages.
 */
export function roleCanSeeSettings(role: string): boolean {
  return role === "owner" || role === "admin";
}

/**
 * Roles that can access financial data (payments, deals, revenue reports).
 * sales_rep and viewer are blocked.
 */
export function roleCanSeeFinancials(role: string): boolean {
  return role === "owner" || role === "admin";
}

/**
 * Roles that can manage integrations / webhook connections.
 */
export function roleCanManageIntegrations(role: string): boolean {
  return role === "owner" || role === "admin";
}

/**
 * Roles that can manage team members (invite, edit roles, remove).
 */
export function roleCanManageTeam(role: string): boolean {
  return role === "owner" || role === "admin";
}

/**
 * Returns true if XACQORA_SECRET_KEY is set in the environment.
 * Used to gate encryption features — falls back to in-memory/dev mode
 * when the key is absent.
 */
export function keySecure(): boolean {
  return Boolean(process.env.XACQORA_SECRET_KEY?.trim());
}

// ---------------------------------------------------------------------------
// OTP rate limiting (D-34).
// ---------------------------------------------------------------------------

/**
 * Rate-limit OTP sends to N per hour per email. Throws RateLimitError on overflow.
 * Uses an in-memory sliding window (per-hour); a multi-node prod would use Redis.
 */
export async function otpHourlyLimit(email: string, perHour = OTP_RATE_LIMIT_PER_HOUR): Promise<void> {
  const windowMs = 60 * 60 * 1000;
  const now = Date.now();
  const key = `otp:${email.toLowerCase().trim()}`;
  const hits = (otpCounts.get(key) ?? []).filter((t) => now - t < windowMs);

  if (hits.length >= perHour) {
    const oldest = hits[0];
    const retryAfterSec = Math.ceil((windowMs - (now - oldest)) / 1000);
    throw new RateLimitError(`OTP rate limit exceeded. Try again in ${retryAfterSec}s.`);
  }

  hits.push(now);
  otpCounts.set(key, hits);
}

const otpCounts = new Map<string, number[]>();

// ---------------------------------------------------------------------------
// Rate limiting (spec 10: "rate limits on the public ingest API").
// A tiny in-memory sliding window — enough to stop a bad actor flooding the
// ingest endpoint in a single-node demo; a multi-node prod would use Redis.
// ---------------------------------------------------------------------------
const WINDOW_MS = 60_000;
const counts = new Map<string, number[]>();

function limit(defaultPerMin = 120): number {
  const raw = process.env.INGEST_RATE_LIMIT_PER_MIN;
  return raw ? Number(raw) || defaultPerMin : defaultPerMin;
}

/**
 * Returns {ok, remaining} for a `key`. On overflow the caller should 429.
 * Keys are per client+platform so one noisy gateway can't starve others.
 */
export function rateLimit(key: string, perMin = limit()): { ok: boolean; remaining: number } {
  const now = Date.now();
  const hits = (counts.get(key) ?? []).filter((t) => now - t < WINDOW_MS);
  const ok = hits.length < perMin;
  hits.push(now);
  counts.set(key, hits);
  // Opportunistic GC so the map doesn't grow unbounded.
  if (counts.size > 10_000) {
    for (const [k, arr] of counts) {
      if (arr.every((t) => now - t >= WINDOW_MS)) counts.delete(k);
    }
  }
  return { ok, remaining: Math.max(0, perMin - hits.length) };
}

/** Resolve which shared secret a client uses for a given platform. */
export async function clientSecretFor(clientId: string): Promise<string | null> {
  const c = await prisma.client.findUnique({ where: { id: clientId }, select: { webhookSecret: true } });
  return c?.webhookSecret ?? null;
}

// ---------------------------------------------------------------------------
// Audit log (spec 5.10 / 10: who viewed, exported or changed what).
// Every export is logged; phone access is logged for masked roles.
// ---------------------------------------------------------------------------
export async function auditExport(
  session: Session,
  clientId: string,
  entity: string,
  details: Record<string, unknown>
): Promise<void> {
  await prisma.auditLog.create({
    data: {
      clientId,
      userId: session.userId,
      action: "export",
      entity,
      entityId: entity,
      details: JSON.stringify(details),
    },
  });
}

export async function auditAction(
  session: Session,
  clientId: string,
  action: string,
  entity: string,
  entityId: string,
  details?: Record<string, unknown>
): Promise<void> {
  await prisma.auditLog.create({
    data: {
      clientId,
      userId: session.userId,
      action,
      entity,
      entityId,
      details: JSON.stringify(details ?? {}),
    },
  });
}

// ---------------------------------------------------------------------------
// Password + username helpers
// ---------------------------------------------------------------------------

/** Characters excluded from generated passwords (I, O, 0, 1, l to avoid ambiguity). */
const PASSWORD_ALPHABET = "abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789!@#$%&*";

/**
 * Generate a 14-character crypto-random unambiguous password.
 * Excludes I, O, 0, 1, l to avoid visual confusion.
 */
export function genTempPassword(): string {
  const bytes = new Uint8Array(14);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => PASSWORD_ALPHABET[b % PASSWORD_ALPHABET.length]).join("");
}

/**
 * Convert a display name into a URL-safe slug (lowercase, hyphens, alphanumeric only).
 */
export function slugifyName(name: string): string {
  return name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 30);
}

/**
 * Ensure a unique client-username of the form c_<slug> (e.g. c_acme-agency).
 * Appends a numeric suffix when collisions occur.
 */
export async function uniqueUsername(prisma: typeof import("@prisma/client").PrismaClient, slug: string): Promise<string> {
  const base = `c_${slug}`;
  let candidate = base;
  let suffix = 1;
  // eslint-disable-next-line no-constant-condition
  while (true) {
    const existing = await prisma.user.findFirst({ where: { username: candidate } });
    if (!existing) return candidate;
    candidate = `${base}${suffix++}`;
  }
}

/**
 * Find a user by username OR email (both are unique login identifiers).
 */
export async function findUserByIdentifier(prisma: typeof import("@prisma/client").PrismaClient, identifier: string): Promise<{
  id: string
  email: string
  name: string
  role: string
  passwordHash: string | null
  username: string | null
  status: string
  twoFactor: boolean
  totpSecret: string | null
  workspaceId: string
} | null> {
  const trimmed = identifier.trim().toLowerCase();
  const user = await prisma.user.findFirst({
    where: {
      OR: [
        { username: trimmed },
        { email: trimmed },
      ],
    },
  });
  if (!user) return null;
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    passwordHash: user.passwordHash,
    username: user.username,
    status: user.status,
    twoFactor: user.twoFactor,
    totpSecret: user.totpSecret,
    workspaceId: user.workspaceId,
  };
}

/**
 * Revoke all active (non-revoked) session tokens for a user.
 * Effectively logs the user out from every device.
 */
export async function invalidateSessions(prisma: typeof import("@prisma/client").PrismaClient, userId: string): Promise<void> {
  await prisma.sessionToken.updateMany({
    where: { userId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
}
