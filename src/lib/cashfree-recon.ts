/**
 * Cashfree reconciliation pull (mirrors server/lib/cashfree.js `runCashfreePull`
 * and its helpers, ported to TypeScript + Prisma).
 *
 * API surface (cashfree-pg SDK v6.0.6, OpenAPI 2026-01-01 — verified 2026-12-07):
 *   Base:      test = https://sandbox.cashfree.com/pg
 *             production = https://api.cashfree.com/pg
 *   Auth:      x-client-id + x-client-secret (plain headers)
 *   Version:   x-api-version: 2026-01-01
 *   Payments:  POST /recon {pagination:{limit,cursor},filters:{start_date,end_date}}
 *             — cursor-paginated bulk transaction fetch
 *   Order:     GET /orders/{order_id}
 *
 * Env:
 *   CASHFREE_APP_ID       — starts with "CF"
 *   CASHFREE_SECRET_KEY   — never logged
 *   CASHFREE_MODE         — "test" (sandbox) or "production"
 */

import { PrismaClient } from "@prisma/client";
import { normalisePhone } from "./identity";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface ReconPayment {
  external_id: string;
  amount: number | null;
  currency: string;
  status: "succeeded" | "failed" | "refunded" | "pending";
  method: string | null;
  customer: {
    phone: string | null;
    email: string | null;
    name: string | null;
  };
  createdAt: string;
  order_id: string | null;
  raw: unknown;
}

export interface ReconOrder {
  external_id: string;
  amount: number | null;
  currency: string;
  status: string;
  customer: {
    phone: string | null;
    email: string | null;
    name: string | null;
  };
  createdAt: string;
  raw: unknown;
}

export interface PullResult {
  pulled: number;
  matched: number;
  minted: number;
  skipped: number;
}

export interface PaymentInput {
  external_id: string;
  amount: number | null;
  currency: string;
  status: string;
  method: string | null;
  customer: {
    phone: string | null;
    email: string | null;
    name: string | null;
  };
  createdAt: string;
  order_id: string | null;
  raw: unknown;
}

export interface OrderInput {
  external_id: string;
  amount: number | null;
  currency: string;
  status: string;
  customer: {
    phone: string | null;
    email: string | null;
    name: string | null;
  };
  createdAt: string;
  raw: unknown;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const CF_API_VERSION = "2026-01-01";
const MAX_PAGES_PER_WINDOW = 100;
const RECON_PAGE_LIMIT = 100;

// ---------------------------------------------------------------------------
// HTTP helpers
// ---------------------------------------------------------------------------

function cashfreeBase(): string {
  const mode = (process.env.CASHFREE_MODE || "test").toLowerCase();
  return mode === "production"
    ? "https://api.cashfree.com/pg"
    : "https://sandbox.cashfree.com/pg";
}

function requireCreds(): void {
  if (
    !(process.env.CASHFREE_APP_ID || "") ||
    !(process.env.CASHFREE_SECRET_KEY || "")
  ) {
    throw new Error("CASHFREE_APP_ID / CASHFREE_SECRET_KEY not set in .env");
  }
}

async function cfRequest<T = unknown>(
  path: string,
  method: string,
  body?: unknown
): Promise<{ status: number; body: T }> {
  const url = new URL(cashfreeBase() + path);
  const opts: RequestInit = {
    method: method || "GET",
    headers: {
      "x-client-id": process.env.CASHFREE_APP_ID || "",
      "x-client-secret": process.env.CASHFREE_SECRET_KEY || "",
      "x-api-version": CF_API_VERSION,
      "Content-Type": "application/json",
    },
  };
  if (body) {
    opts.body = JSON.stringify(body);
  }
  const res = await fetch(url.toString(), opts);
  let parsedBody: T;
  try {
    parsedBody = (await res.json()) as T;
  } catch {
    parsedBody = (await res.text()) as unknown as T;
  }
  return { status: res.status, body: parsedBody };
}

// ---------------------------------------------------------------------------
// IST date helpers
// ---------------------------------------------------------------------------

/** Calendar day in IST (+05:30): UTC ms shifted 5.5h, take the date. */
function istDay(ms: number): string {
  return new Date(ms + 5.5 * 3600000).toISOString().slice(0, 10);
}

/**
 * Split [from, to] into <=30-day windows with the live API's filter shape.
 * Each window is expressed with IST offset (+05:30) and overlaps by one day
 * so an IST calendar boundary loses no rows.
 */
export function reconWindows(from: Date, to: Date): Date[][] {
  const fromMs = from.getTime();
  const toMs = to.getTime();
  const DAY = 86400000;
  const startDay = istDay(Math.max(fromMs, toMs - 364 * DAY));
  const endDay = istDay(toMs);
  const t0 = Date.parse(startDay + "T00:00:00Z");
  const t1 = Date.parse(endDay + "T00:00:00Z");
  const windows: Date[][] = [];
  for (let c = t0; c <= t1; c += 30 * DAY) {
    const wEnd = Math.min(c + 29 * DAY, t1);
    const startIso = istDay(c) + "T00:00:00+05:30";
    const endIso = istDay(wEnd) + "T23:59:59+05:30";
    windows.push([new Date(startIso), new Date(endIso)]);
  }
  if (!windows.length) {
    const single = istDay(toMs);
    windows.push([new Date(single + "T00:00:00+05:30"), new Date(single + "T23:59:59+05:30")]);
  }
  return windows;
}

// ---------------------------------------------------------------------------
// Recon ops filter
// ---------------------------------------------------------------------------

/**
 * A recon feed row that is operational/settlement (batch money-out to the
 * bank, event_type SETTLED) rather than a customer-facing transaction.
 * These carry no cf_payment_id and no customer, so they must NEVER become
 * leads or deals.
 */
export function isReconOps(row: unknown): boolean {
  if (!row || typeof row !== "object") return false;
  const r = row as Record<string, unknown>;
  if (!r.event_details || typeof r.event_details !== "object") return false;
  const ev = r.event_details as Record<string, unknown>;
  if (String(ev.event_type || "").toUpperCase() === "SETTLEMENT") return true;
  const pay = (r.payment_details || {}) as Record<string, unknown>;
  const cust = (r.customer_details || {}) as Record<string, unknown>;
  const hasPay = !!(pay.cf_payment_id);
  const hasCust = !!(cust.customer_phone || cust.customer_email);
  return !hasPay && !hasCust;
}

// ---------------------------------------------------------------------------
// Normalizers
// ---------------------------------------------------------------------------

/**
 * Normalize a /recon row (or legacy /api/v2 shape) into PaymentInput.
 *
 * /recon shape:
 *   {event_details, order_details, customer_details, payment_details}
 *   payment_details: {cf_payment_id, payment_amount, payment_currency,
 *                     payment_status, payment_time}
 *
 * Legacy /api/v2 shape:
 *   {payment_id, amount, currency, payment_status, ...}
 */
export function normalizePayment(raw: unknown): PaymentInput {
  if (raw && typeof raw === "object") {
    const r = raw as Record<string, unknown>;
    // /recon shape: has event_details or payment_details
    if (r.payment_details || r.event_details) {
      const ev = (r.event_details || {}) as Record<string, unknown>;
      const pay = (r.payment_details || {}) as Record<string, unknown>;
      const ord = (r.order_details || {}) as Record<string, unknown>;
      const cust = (r.customer_details || {}) as Record<string, unknown>;
      const amount =
        pay.payment_amount != null
          ? Number(pay.payment_amount)
          : ev.event_amount != null
            ? Number(ev.event_amount)
            : null;
      const ts = pay.payment_time || ev.event_time;
      return {
        external_id: String(pay.cf_payment_id || ev.event_id || ""),
        amount: amount != null ? amount : null,
        currency: String(pay.payment_currency || ev.event_currency || "INR"),
        status: cfStatus(pay.status || ev.event_status || ""),
        method: pay.payment_group || null,
        customer: {
          phone: cust.customer_phone || cust.phone || null,
          email: cust.customer_email || cust.email || null,
          name: cust.customer_name || cust.name || null,
        },
        createdAt:
          ts && !Number.isNaN(Date.parse(String(ts)))
            ? new Date(String(ts)).toISOString()
            : new Date().toISOString(),
        order_id: ord.order_id || null,
        raw,
      };
    }
    // Legacy /api/v2 shape: {payment_id, amount, currency, payment_status, ...}
    return {
      external_id: String(r.payment_id || r.id || ""),
      amount: r.amount != null ? Number(r.amount) : null,
      currency: String(r.currency || "INR"),
      status: cfStatus(r.payment_status || r.status || ""),
      method: r.payment_method || null,
      customer: {
        phone: r.customer_details?.phone || r.phone || null,
        email: r.customer_details?.email || r.email || null,
        name: r.customer_details?.name || r.name || null,
      },
      createdAt:
        r.created_at && !Number.isNaN(Date.parse(String(r.created_at)))
          ? new Date(String(r.created_at)).toISOString()
          : new Date().toISOString(),
      order_id: r.order_id || null,
      raw,
    };
  }
  return {
    external_id: "",
    amount: null,
    currency: "INR",
    status: "pending",
    method: null,
    customer: { phone: null, email: null, name: null },
    createdAt: new Date().toISOString(),
    order_id: null,
    raw,
  };
}

/**
 * Normalize a single order lookup (GET /orders/{id}) into OrderInput.
 */
export function normalizeOrder(raw: unknown): OrderInput {
  if (!raw || typeof raw !== "object") {
    return {
      external_id: "",
      amount: null,
      currency: "INR",
      status: "pending",
      customer: { phone: null, email: null, name: null },
      createdAt: new Date().toISOString(),
      raw,
    };
  }
  const r = raw as Record<string, unknown>;
  const cust = (r.customer_details || {}) as Record<string, unknown>;
  return {
    external_id: String(r.cf_order_id || r.order_id || r.id || ""),
    amount: r.order_amount != null ? Number(r.order_amount) : null,
    currency: String(r.order_currency || "INR"),
    status: cfStatus(r.order_status || r.status || ""),
    customer: {
      phone: cust.customer_phone || cust.phone || null,
      email: cust.customer_email || cust.email || null,
      name: cust.customer_name || cust.name || null,
    },
    createdAt:
      r.created_at && !Number.isNaN(Date.parse(String(r.created_at)))
        ? new Date(String(r.created_at)).toISOString()
        : new Date().toISOString(),
    raw,
  };
}

function cfStatus(raw: unknown): string {
  const v = String(raw || "").toUpperCase();
  if (["SUCCESS", "COMPLETED", "SETTLED"].includes(v)) return "succeeded";
  if (["FAILED", "EXPIRED", "CANCELLED"].includes(v)) return "failed";
  if (["REFUNDED", "PARTIALLY_REFUNDED"].includes(v)) return "refunded";
  if (["PENDING", "PROCESSING", "ACTIVE"].includes(v)) return "pending";
  return "pending";
}

// ---------------------------------------------------------------------------
// Pull: fetch all recon payments across windows
// ---------------------------------------------------------------------------

interface ReconWindow {
  start_date: string;
  end_date: string;
}

/**
 * Pull all payments from Cashfree /recon for the given date range.
 * Splits into 30-day windows, cursor-paginates each window.
 * Skips settlement/ops rows.
 */
async function fetchPayments(
  sinceIso: string
): Promise<ReconPayment[]> {
  requireCreds();
  const nowMs = Date.now();
  let sinceMs = Date.parse(sinceIso);
  if (!Number.isFinite(sinceMs)) sinceMs = nowMs - 7 * 86400000;

  const from = new Date(sinceMs);
  const to = new Date(nowMs);
  const windows = reconWindows(from, to);

  const results: ReconPayment[] = [];
  for (const w of windows) {
    let cursor: string | null = null;
    for (let page = 0; ; page++) {
      const reqBody = {
        pagination: { limit: RECON_PAGE_LIMIT, ...(cursor ? { cursor } : {}) },
        filters: {
          start_date: istDay(w[0].getTime()) + "T00:00:00+05:30",
          end_date: istDay(w[1].getTime()) + "T23:59:59+05:30",
        },
      };
      const r = await cfRequest<{
        data?: ReconPayment[];
        cursor?: string;
      }>("/recon", "POST", reqBody);
      if (r.status !== 200) {
        throw new Error(
          "Cashfree recon API returned " +
            r.status +
            ": " +
            JSON.stringify(r.body).slice(0, 300)
        );
      }
      const rows = Array.isArray((r.body as { data?: unknown[] }).data)
        ? ((r.body as { data?: unknown[] }).data as unknown[])
        : [];
      for (const row of rows) {
        if (isReconOps(row)) continue;
        const p = normalizePayment(row);
        if (p.external_id || p.customer.phone) results.push(p);
      }
      cursor = (r.body as { cursor?: string }).cursor || null;
      if (!cursor) break;
      if (page >= MAX_PAGES_PER_WINDOW) {
        throw new Error(
          "Cashfree recon window exceeded " +
            MAX_PAGES_PER_WINDOW +
            " pages — narrow the pull window"
        );
      }
    }
  }
  return results;
}

/**
 * Fetch a single order by order_id.
 */
async function fetchOrder(orderId: string): Promise<ReconOrder | null> {
  requireCreds();
  const r = await cfRequest<{ data?: unknown }>("/orders/" + encodeURIComponent(orderId), "GET");
  if (r.status !== 200) return null;
  const raw = r.body && typeof r.body === "object" && "data" in r.body && r.body.data
    ? (r.body as { data: unknown }).data
    : (r.body as unknown);
  return normalizeOrder(raw);
}

// ---------------------------------------------------------------------------
// Settings: default client resolution
// ---------------------------------------------------------------------------

/**
 * Read `cashfree_default_client` from workspace settings.
 * Returns the client id if configured and the client exists, else null.
 */
export async function resolvePullClient(prisma: PrismaClient): Promise<string | null> {
  const row = await prisma.workspaceSetting.findUnique({
    where: { key: "cashfree_default_client" },
  });
  if (!row?.value) return null;
  const client = await prisma.client.findFirst({
    where: { id: row.value },
    select: { id: true },
  });
  return client?.id || null;
}

// ---------------------------------------------------------------------------
// Match / mint logic
// ---------------------------------------------------------------------------

/**
 * Match a recon payment against existing leads, or mint a new lead for
 * unmatched successful payments. Returns the outcome string.
 *
 * Outcomes:
 *   "matched"   — attached to an existing lead
 *   "minted"    — new lead created for unmatched SUCCESS payment
 *   "skipped"   — already exists (dedup on gateway + gatewayTxnId)
 *   "unmatched" — no matching lead and not a success, or no default client
 */
export async function processPayment(
  prisma: PrismaClient,
  p: ReconPayment,
  defaultClientId?: string
): Promise<"matched" | "unmatched" | "minted" | "skipped"> {
  const gateway = "cashfree";

  // 1. Dedup: already a deal?
  const existing = await prisma.payment.findFirst({
    where: { gateway, gatewayTxnId: p.external_id },
    select: { id: true },
  });
  if (existing) return "skipped";

  // 2. Normalize status
  const dbStatus =
    p.status === "succeeded"
      ? "paid"
      : p.status === "failed"
        ? "failed"
        : p.status === "refunded"
          ? "refunded"
          : "pending";

  // 3. Match to existing lead by phone (E.164) or order_id
  let lead = null;
  const normPhone = p.customer.phone ? normalisePhone(p.customer.phone) : null;
  if (normPhone) {
    lead = await prisma.lead.findFirst({
      where: { phone: normPhone },
      select: { id: true, clientId: true },
    });
  }
  if (!lead && p.order_id) {
    // Find lead via event with source_ref = order_id
    const event = await prisma.event.findFirst({
      where: {
        sourceRef: p.order_id,
        sourcePlatform: "cashfree",
      },
      select: { leadId: true },
    });
    if (event) {
      lead = await prisma.lead.findFirst({
        where: { id: event.leadId },
        select: { id: true, clientId: true },
      });
    }
  }

  if (lead) {
    // Matched: attach payment to the lead's own client
    await prisma.payment.create({
      data: {
        leadId: lead.id,
        clientId: lead.clientId,
        product: "Cashfree payment",
        amount: p.amount ?? 0,
        currency: p.currency,
        gateway,
        gatewayTxnId: p.external_id,
        status: dbStatus,
        paidAt: dbStatus === "paid" ? new Date(p.createdAt) : null,
      },
    });
    return "matched";
  }

  // 4. No matching lead — only mint for successful payments
  if (dbStatus !== "paid") {
    // Log as unmatched
    const cid = defaultClientId || (await resolvePullClient(prisma)) || null;
    if (cid) {
      await prisma.webhookLog.create({
        data: {
          clientId: cid,
          platform: "cashfree",
          ref: "pull-" + p.external_id,
          status: "unmatched",
          raw: JSON.stringify(p.raw || p).slice(0, 20000),
        },
      });
    }
    return "unmatched";
  }

  const cid = defaultClientId || (await resolvePullClient(prisma));
  if (!cid) return "unmatched";

  // Mint a new lead for the unmatched successful payment
  const phone = p.customer.phone ? normalisePhone(p.customer.phone) : null;
  const email = p.customer.email?.toLowerCase().trim() || null;

  const sourceUnknown = phone == null && email == null;

  // Dedup: check if a lead already has this phone or email within this client
  let newLead;
  if (phone) {
    const existingByPhone = await prisma.lead.findFirst({
      where: { clientId: cid, phone },
    });
    if (existingByPhone) {
      newLead = existingByPhone;
    }
  }
  if (!newLead && email) {
    const existingByEmail = await prisma.lead.findFirst({
      where: { clientId: cid, email },
    });
    if (existingByEmail) {
      newLead = existingByEmail;
    }
  }
  if (!newLead) {
    newLead = await prisma.lead.create({
      data: {
        clientId: cid,
        phone: phone || "",
        email: email || "",
        name: p.customer.name || null,
        city: null,
        stage: sourceUnknown ? "New" : "Paid",
        sourceUnknown,
        isDuplicateCandidate: false,
      },
    });
  }

  // Create payment_success event
  await prisma.event.create({
    data: {
      leadId: newLead.id,
      clientId: cid,
      type: "payment_success",
      sourcePlatform: "cashfree",
      sourceRef: p.external_id,
      value: p.amount ?? null,
      currency: p.currency,
      rawPayload: JSON.stringify(p.raw || p).slice(0, 20000),
      timestamp: new Date(p.createdAt),
    },
  });

  // Create payment record
  await prisma.payment.create({
    data: {
      leadId: newLead.id,
      clientId: cid,
      product: "Cashfree payment",
      amount: p.amount ?? 0,
      currency: p.currency,
      gateway,
      gatewayTxnId: p.external_id,
      status: dbStatus,
      paidAt: new Date(p.createdAt),
    },
  });

  // Log the mint
  await prisma.webhookLog.create({
    data: {
      clientId: cid,
      platform: "cashfree",
      ref: "pull-" + p.external_id,
      status: "minted",
      raw: JSON.stringify(p.raw || p).slice(0, 20000),
    },
  });

  return "minted";
}

// ---------------------------------------------------------------------------
// Main entry point
// ---------------------------------------------------------------------------

/**
 * Pull transactions from Cashfree /recon API (cursor-paginated).
 *
 * For each transaction: normalize, match against existing payments/leads,
 * mint unmatched successful payments as leads.
 *
 * @param prisma - Prisma client
 * @param clientId - optional explicit client id for unmatched minting
 * @returns summary counts { pulled, matched, minted, skipped }
 */
export async function runCashfreePull(
  prisma: PrismaClient,
  clientId?: string
): Promise<PullResult> {
  requireCreds();

  // Read last sync pointer
  const lastSync = await prisma.workspaceSetting.findUnique({
    where: { key: "cashfree_last_sync" },
  });
  const since = lastSync?.value || new Date(Date.now() - 7 * 86400000).toISOString();

  let pulled = 0,
    matched = 0,
    minted = 0,
    skipped = 0;

  try {
    const payments = await fetchPayments(since);
    for (const p of payments) {
      pulled++;
      const outcome = await processPayment(prisma, p, clientId);
      if (outcome === "matched" || outcome === "skipped") {
        matched++;
      } else if (outcome === "minted") {
        minted++;
      }
      // "unmatched" doesn't count toward matched/minted
    }

    // Advance sync pointer ONLY on success
    await prisma.workspaceSetting.upsert({
      where: { key: "cashfree_last_sync" },
      create: { key: "cashfree_last_sync", value: new Date().toISOString() },
      update: { value: new Date().toISOString() },
    });

    return { pulled, matched, minted, skipped };
  } catch (e) {
    // Log error but return counts so far (sync pointer not advanced)
    console.error("[cashfree] pull failed:", e);
    return { pulled, matched, minted, skipped };
  }
}
