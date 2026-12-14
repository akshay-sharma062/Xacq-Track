/**
 * Pilot / onboarding + accuracy-check module (spec: pilot gate, revenue vs
 * gateway reconciliation, spend vs Meta comparison, CAPI quality, weekly
 * report timing, ad URL validation, CSV import with E.164 normalisation).
 *
 * All functions are database-agnostic except for the ones that need Prisma.
 * Pure helpers can be unit-tested without a DB.
 */

import { prisma } from "./prisma";
import { normalisePhone, normaliseEmail } from "./identity";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface GateState {
  hasLeads: boolean;
  hasSpend: boolean;
  hasWebhooks: boolean;
  hasCapi: boolean;
  score: number;
}

export interface RevenueVsGateways {
  matched: number;
  unmatched: number;
  totalRevenue: number;
  accuracy: number;
}

export interface SpendVsMeta {
  localSpend: number;
  metaSpend: number;
  variance: number;
  accuracy: number;
}

export interface CapiQuality {
  matchQualityAvg: number;
  sentEvents: number;
  matchedEvents: number;
}

export interface WeeklyTiming {
  lastSent: Date | null;
  nextScheduled: Date;
  recipients: string[];
}

export interface UrlCheckResult {
  valid: boolean;
  issues: string[];
}

export interface CsvImportResult {
  imported: number;
  skipped: number;
  errors: string[];
}

// ---------------------------------------------------------------------------
// 1. runGates — pilot gate state checks
// ---------------------------------------------------------------------------

/**
 * Check whether a client has cleared each pilot gate.
 *
 * Gates:
 *  - hasLeads:     at least 1 non-deleted lead
 *  - hasSpend:     at least 1 live ad (status=ACTIVE) or any spend row
 *  - hasWebhooks:  at least 1 inbound webhook processed successfully
 *  - hasCapi:      at least 1 outbound CAPI event sent to Meta
 *
 * Score = count of cleared gates (0-4).
 */
export async function runGates(clientId: string): Promise<GateState> {
  const [leadCount, spendRowCount, webhookOkCount, capiSentCount] = await Promise.all([
    prisma.lead.count({ where: { clientId, deletedAt: null } }),
    prisma.spend.count({ where: { clientId } }),
    prisma.webhookLog.count({ where: { clientId, status: "processed" } }),
    prisma.outboundEvent.count({ where: { clientId, sentToMeta: true } }),
  ]);

  const hasLeads = leadCount > 0;
  const hasSpend = spendRowCount > 0;
  const hasWebhooks = webhookOkCount > 0;
  const hasCapi = capiSentCount > 0;

  const score = [hasLeads, hasSpend, hasWebhooks, hasCapi].filter(Boolean).length;

  return { hasLeads, hasSpend, hasWebhooks, hasCapi, score };
}

// ---------------------------------------------------------------------------
// 2. revenueVsGateways — revenue accuracy check
// ---------------------------------------------------------------------------

/**
 * Compare local revenue (paid Payments) against gateway-reported revenue.
 *
 * A payment is "matched" when we have a gateway record for it (same
 * gateway + gatewayTxnId present in the recon pull). "Unmatched" payments
 * have no corresponding gateway record.
 *
 * Accuracy = matched / (matched + unmatched) * 100, or 100 when both are 0.
 */
export async function revenueVsGateways(clientId: string): Promise<RevenueVsGateways> {
  const payments = await prisma.payment.findMany({
    where: { clientId, status: "paid" },
    select: { gateway: true, gatewayTxnId: true, amount: true },
  });

  const totalRevenue = payments.reduce((sum, p) => sum + p.amount, 0);

  // Match against Cashfree recon webhook logs that recorded a pull outcome.
  // We look for WebhookLog rows with status "matched" or "minted" that
  // reference the same gateway + txn (via rawPayload).
  const matchedTxns = new Set<string>();
  const logs = await prisma.webhookLog.findMany({
    where: { clientId, platform: "cashfree", status: { in: ["matched", "minted"] } },
    select: { rawPayload: true },
  });

  for (const log of logs) {
    try {
      const raw = JSON.parse(log.rawPayload);
      if ((raw as Record<string, unknown>).external_id || (raw as Record<string, unknown>).gatewayTxnId || (raw as Record<string, unknown>).cf_payment_id) {
        matchedTxns.add(String((raw as Record<string, unknown>).external_id || (raw as Record<string, unknown>).gatewayTxnId || (raw as Record<string, unknown>).cf_payment_id));
      }
    } catch {
      // non-JSON raw — skip
    }
  }

  let matched = 0;
  let unmatched = 0;
  for (const p of payments) {
    if (matchedTxns.has(p.gatewayTxnId)) {
      matched++;
    } else {
      unmatched++;
    }
  }

  const total = matched + unmatched;
  const accuracy = total === 0 ? 100 : Math.round((matched / total) * 100);

  return { matched, unmatched, totalRevenue, accuracy };
}

// ---------------------------------------------------------------------------
// 3. spendVsMeta — spend accuracy check
// ---------------------------------------------------------------------------

/**
 * Compare local spend (Spend table) against Meta-reported spend
 * (metaConversions column on Spend rows).
 *
 * Variance = |local - meta|; accuracy = 100 - (variance / local * 100),
 * clamped 0-100. When local is 0, accuracy is 100 if meta is also 0, else 0.
 */
export async function spendVsMeta(clientId: string): Promise<SpendVsMeta> {
  const spendRows = await prisma.spend.findMany({
    where: { clientId },
    select: { spend: true, metaConversions: true },
  });

  let localSpend = 0;
  let metaSpend = 0;

  for (const row of spendRows) {
    localSpend += row.spend;
    metaSpend += row.metaConversions || 0;
  }

  const variance = Math.abs(localSpend - metaSpend);
  let accuracy = 100;
  if (localSpend > 0) {
    accuracy = Math.max(0, Math.min(100, Math.round((1 - variance / localSpend) * 100)));
  } else if (metaSpend > 0) {
    accuracy = 0;
  }

  return { localSpend, metaSpend, variance, accuracy };
}

// ---------------------------------------------------------------------------
// 4. capiQuality — CAPI match quality check
// ---------------------------------------------------------------------------

/**
 * Average CAPI match quality for sent events, plus sent/matched counts.
 *
 * "Matched events" = events where Meta reported a match quality (emqFromMeta
 * = true) — these are the ones Meta could attribute back.
 */
export async function capiQuality(clientId: string): Promise<CapiQuality> {
  const events = await prisma.outboundEvent.findMany({
    where: { clientId, sentToMeta: true },
    select: { matchQuality: true, emqFromMeta: true },
  });

  const sentEvents = events.length;
  const matchedEvents = events.filter((e) => e.emqFromMeta).length;

  const qualities = events
    .filter((e) => e.matchQuality != null)
    .map((e) => e.matchQuality as number);

  const matchQualityAvg =
    qualities.length > 0
      ? Math.round((qualities.reduce((a, b) => a + b, 0) / qualities.length) * 10) / 10
      : 0;

  return { matchQualityAvg, sentEvents, matchedEvents };
}

// ---------------------------------------------------------------------------
// 5. weeklyTiming — weekly report timing
// ---------------------------------------------------------------------------

/**
 * Return the last weekly-report send time, next scheduled send time, and
 * recipient list for a client.
 *
 * The schedule is stored in ReportConfig rows with key="weekly".
 * Recipients are read from the client owner's User.email + any explicitly
 * configured addresses in the report config value JSON.
 *
 * Next send = every Monday at 09:00 in the client's timezone (default IST).
 */
export async function weeklyTiming(clientId: string): Promise<WeeklyTiming> {
  const client = await prisma.client.findUnique({
    where: { id: clientId },
    select: { timezone: true, workspaceId: true },
  });

  const tz = client?.timezone || "Asia/Kolkata";

  // Find the last weekly report config entry that was sent.
  const lastConfig = await prisma.reportConfig.findFirst({
    where: { clientId, key: "weekly" },
    orderBy: { createdAt: "desc" },
    select: { value: true, createdAt: true },
  });

  let lastSent: Date | null = null;
  let recipients: string[] = [];

  if (lastConfig) {
    lastSent = lastConfig.createdAt;
    try {
      const cfg = JSON.parse(lastConfig.value);
      if (Array.isArray(cfg.recipients)) {
        recipients = cfg.recipients.filter(
          (r: unknown): r is string => typeof r === "string" && r.includes("@")
        );
      }
    } catch {
      // not JSON — no recipients
    }
  }

  // Ensure at least the owner is in the recipient list.
  // Ensure at least the workspace owner is in the recipient list.
  if (client?.workspaceId && recipients.length === 0) {
    const owner = await prisma.user.findFirst({
      where: { workspaceId: client.workspaceId, role: "owner" },
      select: { email: true },
    });
    if (owner?.email) recipients.push(owner.email);
  }

  // Calculate next Monday 09:00 in the client's timezone.
  const nextScheduled = nextWeeklySend(tz);

  return { lastSent, nextScheduled, recipients };
}

/**
 * Compute the next Monday 09:00 in the given IANA timezone.
 */
export function nextWeeklySend(tz: string): Date {
  const now = new Date();
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    weekday: "long",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });

  const parts = formatter.formatToParts(now);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);

  const currentDay = get("day");
  // ISO day-of-week: Monday=1 … Sunday=7
  const jsDay = now.toLocaleDateString("en-US", { timeZone: tz, weekday: "long" });
  const dayMap: Record<string, number> = {
    Monday: 1, Tuesday: 2, Wednesday: 3, Thursday: 4, Friday: 5, Saturday: 6, Sunday: 7,
  };
  const todayIso = dayMap[jsDay] ?? 1;

  const daysUntilMonday = todayIso >= 1 ? (8 - todayIso) % 7 : (1 - todayIso + 7) % 7;
  const offsetDays = daysUntilMonday === 0 ? 7 : daysUntilMonday;

  const target = new Date(now);
  target.setDate(target.getDate() + offsetDays);
  target.setHours(9, 0, 0, 0);

  // Apply timezone offset: build the target string in the client's tz.
  const targetStr = target.toLocaleDateString("en-US", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }) + "T09:00:00";

  return new Date(targetStr + `[${tz}]`);
}

// ---------------------------------------------------------------------------
// 6. checkAdUrl — validate ad destination URL has tracking params
// ---------------------------------------------------------------------------

/**
 * Validate that an ad's destination URL contains the required tracking
 * parameters (utm_source, utm_medium, utm_campaign at minimum).
 *
 * Returns whether the URL is valid and a list of human-readable issues.
 */
export function checkAdUrl(ad: { destinationUrl?: string; id: string }): UrlCheckResult {
  const issues: string[] = [];

  if (!ad.destinationUrl) {
    return { valid: false, issues: ["Ad has no destination URL"] };
  }

  let parsed: URL;
  try {
    parsed = new URL(ad.destinationUrl);
  } catch {
    return { valid: false, issues: ["Destination URL is malformed"] };
  }

  const requiredParams = ["utm_source", "utm_medium", "utm_campaign"];
  const missing = requiredParams.filter((p) => !parsed.searchParams.has(p));

  if (missing.length > 0) {
    issues.push(`Missing tracking params: ${missing.join(", ")}`);
  }

  // Warn if there's no fbclid or fbc parameter (Meta click identifier).
  if (!parsed.searchParams.has("fbclid") && !parsed.searchParams.has("fbc")) {
    issues.push("No Meta click identifier (fbclid/fbc) in URL");
  }

  return { valid: issues.length === 0, issues };
}

// ---------------------------------------------------------------------------
// 7. importCsv — CSV import with column mapping + E.164 normalisation
// ---------------------------------------------------------------------------

/**
 * Import leads from a CSV payload. The caller supplies the raw rows and a
 * column-mapping object (CSV header name -> lead field).
 *
 * Supported field mappings: name, phone, email, city.
 *
 * Phone values are normalised to E.164 (+91XXXXXXXXXX) via normalisePhone.
 * Email values are lowercased + trimmed via normaliseEmail.
 *
 * A row is skipped when both phone and email normalise to null (no identity).
 * Duplicate detection is by (phone within client) or (email within client).
 */
export async function importCsv(
  clientId: string,
  rows: string[][],
  mapping: Record<string, string>
): Promise<CsvImportResult> {
  const header = rows[0] || [];
  const dataRows = rows.slice(1);

  // Build index map: fieldName -> columnIndex
  const colIndex: Record<string, number> = {};
  for (const [csvHeader, field] of Object.entries(mapping)) {
    const idx = header.findIndex((h) => h.trim().toLowerCase() === csvHeader.trim().toLowerCase());
    if (idx >= 0) {
      colIndex[field] = idx;
    }
  }

  let imported = 0;
  let skipped = 0;
  const errors: string[] = [];

  for (let i = 0; i < dataRows.length; i++) {
    const row = dataRows[i];
    const rowNum = i + 2; // 1-based + header

    const rawPhone = colIndex.phone != null ? row[colIndex.phone] : undefined;
    const rawEmail = colIndex.email != null ? row[colIndex.email] : undefined;
    const rawName = colIndex.name != null ? row[colIndex.name] : undefined;
    const rawCity = colIndex.city != null ? row[colIndex.city] : undefined;

    const phone = normalisePhone(rawPhone);
    const email = normaliseEmail(rawEmail);
    const name = (rawName ?? "").trim() || null;
    const city = (rawCity ?? "").trim() || null;

    if (!phone && !email) {
      skipped++;
      errors.push(`Row ${rowNum}: no valid phone or email`);
      continue;
    }

    try {
      // Check for existing lead by phone or email.
      let existing = null;
      if (phone) {
        existing = await prisma.lead.findFirst({
          where: { clientId, phone },
          select: { id: true },
        });
      }
      if (!existing && email) {
        existing = await prisma.lead.findFirst({
          where: { clientId, email },
          select: { id: true },
        });
      }

      if (existing) {
        skipped++;
        errors.push(`Row ${rowNum}: duplicate lead (id=${existing.id})`);
        continue;
      }

      await prisma.lead.create({
        data: {
          clientId,
          phone: phone || "",
          email: email || "",
          name,
          city,
          stage: "New",
          sourceUnknown: !phone && !email,
          isDuplicateCandidate: false,
        },
      });

      imported++;
    } catch (err) {
      skipped++;
      errors.push(`Row ${rowNum}: ${err instanceof Error ? err.message : "unknown error"}`);
    }
  }

  return { imported, skipped, errors };
}
