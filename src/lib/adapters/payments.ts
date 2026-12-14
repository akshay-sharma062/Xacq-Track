/**
 * Payment-gateway adapters: Razorpay, Cashfree, Cosmofeed, TagMango.
 * (spec 6 — events: payment_success, payment_failed, refund; match key
 * phone/email; dedup on gateway transaction id; a payment with no matching
 * lead creates a "source unknown" lead that still counts in revenue.)
 *
 * Each adapter carries its own SAVED SAMPLE PAYLOAD (spec 8) and a signature
 * verifier where the gateway provides one (Razorpay HMAC, Cashfree HMAC).
 * Phone/email in India usually arrive only inside the gateway's `notes` or
 * `customer` object, so we read both shapes defensively.
 *
 * FlexiFunnels has its own adapter file (flexifunnels.ts) because it carries
 * richer helpers (flexiAdIds, flexiOptinRef, flexiTsx, IST normalization).
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { Adapter, NormalizedInbound } from "./types";
import { istIso } from "./flexifunnels";

function hmacHex(key: string, body: string): string {
  return createHmac("sha256", key).update(body, "utf8").digest("hex");
}
function hmacBase64(key: string, body: string): string {
  return createHmac("sha256", key).update(body, "utf8").digest("base64");
}
function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a, "hex");
  const bb = Buffer.from(b, "hex");
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

export function notesRecord(notes: unknown): Record<string, string> {
  if (typeof notes === "string") {
    try { return JSON.parse(notes); } catch { return {}; }
  }
  return (notes && typeof notes === "object" ? notes : {}) as Record<string, string>;
}
function extractIdentity(p: any): { phone?: string; email?: string; name?: string; product?: string } {
  const notes = notesRecord(p.notes);
  const customer = p.customer ?? {};
  return {
    phone: notes.phone ?? p.customer_phone ?? p.phone ?? customer.phone,
    email: notes.email ?? p.customer_email ?? p.email ?? customer.email,
    name: notes.name ?? p.customer_name ?? p.name ?? customer.name,
    product: notes.product ?? p.product ?? p.product_name,
  };
}

// ---------------------------------------------------------------------------
// Razorpay (HMAC SHA-256 of the raw body over the webhook secret)
// ---------------------------------------------------------------------------
const RAZORPAY_SAMPLE = {
  event: "payment.captured",
  payment: {
    id: "pay_Rzp0001",
    order_id: "order_0001",
    amount: 2499900, // paise
    currency: "INR",
    status: "captured",
  },
  notes: { phone: "9812340001", email: "rakesh@example.com", name: "Rakesh Kumar", product: "Mentorship cohort" },
};

export const razorpayAdapter: Adapter = {
  platform: "razorpay",
  label: "Razorpay",
  sample: RAZORPAY_SAMPLE,
  verify(payload, headers, secret) {
    if (!secret) return true; // dev: unsigned
    const provided = headers["x-razorpay-signature"];
    if (!provided || headers.rawBody === undefined) return false;
    const expected = hmacHex(secret, String(headers.rawBody));
    return safeEqual(expected, provided);
  },
  parse(payload: unknown): NormalizedInbound[] {
    const p = payload as any;
    const id = extractIdentity(p);
    const ev = p.event;
    const amount = p.payment?.amount; // paise
    const txnId = p.payment?.id ?? p.order?.order_id;
    const status: NormalizedInbound["status"] =
      ev === "payment.captured" ? "paid"
      : ev === "payment.failed" ? "failed"
      : ev === "payment.refunded" ? "refunded"
      : "pending";
    const type: NormalizedInbound["type"] =
      status === "refunded" ? "refund" : status === "paid" ? "payment_success" : "payment_failed";
    return [{
      platform: "razorpay",
      type,
      phone: id.phone, email: id.email, name: id.name, product: id.product,
      gateway: "razorpay",
      gatewayTxnId: txnId,
      value: amount != null ? amount / 100 : null,
      currency: p.payment?.currency ?? "INR",
      status,
      upstreamId: txnId,
      occurredAt: p.created_at,
      raw: p,
    }];
  },
};

// ---------------------------------------------------------------------------
// Cashfree — tolerant verify + dual-shape parse (D-30: capture-first).
//
// verify(): the exact S2S signature scheme was UNCONFIRMED as of D-30, so we
// accept EITHER of the two in-the-wild forms, both HMAC-SHA256 over the RAW
// body bytes (`headers.rawBody` — the exact request text the route stores;
// NEVER JSON.stringify(parsed), which can re-order keys / reflow whitespace
// and silently break the HMAC):
//     expected1 = hmacHex(secret, raw)              // no-timestamp scheme
//     expected2 = hmacHex(secret, ts + ":" + raw)   // cf-timestamp scheme
// A live capture (D-30 verification / D-31) confirms which form CashFree
// actually sends; until then accept both so a genuine event lands.
//
// D-31b: CashFree also supports the /pg wire format where the signature is
// hex-encoded (not base64). The `cf-signature` header may contain a hex digest
// (64-char) or a base64 digest (44-char). We try both.
//
// parse(): handles ALL payload shapes:
//   - NESTED `data` envelope (production / G4-era camelCase)
//   - FLAT spaced-key form (CashFree dashboard "Test Webhook" sends)
//   - /pg wire format (cf_payment_id, payment_amount, payment_currency,
//     payment_status at top level)
//   - BBPS envelope (event_type "BBPS_TRANSACTION_STATUS" with nested bbps)
// Status maps case-insensitively; PENDING is NON-TERMINAL (type
// "checkout_started") so it never fabricates a purchase.
// ---------------------------------------------------------------------------

/** D-30: the REAL captured flat spaced-key shape (CashFree dashboard "Test
 *  Webhook" sample, placeholder values). */
const CASHFREE_SAMPLE = {
  "Order ID": "5ffc2ea0843051dad102f7b5",
  "Customer ID": "5ffc2ea0843051dad102f7b6",
  "Email": "someone@example.com",
  "Phone": "1234567890",
  "Product Price": "118",
  "Final Amount Paid": "100",
  "Currency": "inr",
  "Discount": "0",
  "Coupon": false,
  "Payment Status": "order status",
  "Order Date": "2026-11-25T06:13:32.639Z",
};

/** D-30: the production `data`-envelope shape (back-compat). */
export const CASHFREE_NESTED_SAMPLE = {
  data: {
    transactionId: "cf_txn_002",
    orderId: "ord_0002",
    amount: 4999,
    currency: "INR",
    status: "PAID",
    customerEmail: "priya@example.com",
    customerDetails: { phone: "9812340002", name: "Priya Nair" },
    description: "Webinar pass",
  },
  eventId: "evt_0002",
  eventDate: "2024-05-03T14:00:00+05:30",
};

/** CashFree status -> normalised status (case-insensitive). */
function cashfreeStatusOf(raw: unknown): NormalizedInbound["status"] {
  const s = String(raw ?? "").trim().toUpperCase();
  if (["SUCCESS", "CAPTURED", "PAID", "COMPLETED"].includes(s)) return "paid";
  if (s.startsWith("REFUND")) return "refunded";
  if (["FAILED", "FAILURE", "FAIL", "CANCELLED"].includes(s)) return "failed";
  // USER DROPPED PAYMENT / dropped / abandoned -> pending (non-terminal)
  return "pending";
}

/** Normalised status -> event type. */
function cashfreeTypeOf(status: NormalizedInbound["status"]): NormalizedInbound["type"] {
  switch (status) {
    case "paid": return "payment_success";
    case "failed": return "payment_failed";
    case "refunded": return "refund";
    default: return "checkout_started";
  }
}

function cfFirst(...vals: unknown[]): string | undefined {
  for (const v of vals) if (typeof v === "string" && v.trim()) return v.trim();
  return undefined;
}
function cfNumber(v: unknown): number | null {
  if (v == null || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

const CF_CONSUMED = new Set([
  "data", "eventId", "eventDate", "type", "event_time",
  "payment", "order", "customer_details",
  "transactionId", "orderId", "amount", "currency", "status",
  "customerEmail", "customerDetails", "description",
  "Order ID", "Transaction ID", "Final Amount Paid", "Product Price",
  "Currency", "Payment Status", "Order Date",
  "Phone", "Email", "Customer Name", "Product",
  // /pg wire format
  "cf_payment_id", "payment_amount", "payment_currency", "payment_status",
  // BBPS
  "event_type", "bbps",
]);

function cashfreeMeta(p: Record<string, unknown>): Record<string, unknown> | undefined {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(p)) {
    if (CF_CONSUMED.has(k)) continue;
    if (v == null || v === "") continue;
    out[k] = v;
  }
  const nestedData = p.data && typeof p.data === "object" ? (p.data as Record<string, unknown>) : null;
  if (nestedData) {
    const nested: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(nestedData)) {
      if (CF_CONSUMED.has(k)) continue;
      if (v == null || v === "") continue;
      nested[k] = v;
    }
    if (Object.keys(nested).length) out.data = nested;
  }
  return Object.keys(out).length ? out : undefined;
}

function buildCashfreeRecord(
  p: Record<string, unknown>,
  type: NormalizedInbound["type"],
  status: NormalizedInbound["status"],
  extraMeta: Record<string, unknown> = {},
  overrides: Partial<NormalizedInbound> = {},
): NormalizedInbound {
  const meta = { ...extraMeta, ...(cashfreeMeta(p) ?? {}) };
  return {
    platform: "cashfree",
    type,
    gateway: "cashfree",
    currency: "INR",
    status,
    occurredAt: istIso(String(p.eventDate ?? p.event_time ?? p["Order Date"] ?? "")),
    meta: Object.keys(meta).length ? meta : undefined,
    raw: p,
    ...overrides,
  };
}

export const cashfreeAdapter: Adapter = {
  platform: "cashfree",
  label: "Cashfree",
  sample: CASHFREE_SAMPLE,
  verify(_payload, headers, secret) {
    if (!secret) return true;
    const provided = headers["cf-signature"];
    if (!provided) return false;
    const raw = headers.rawBody;
    if (raw === undefined) return false;
    const ts = headers["cf-timestamp"] ?? "";
    // D-31b: try both hex (legacy, 64-char) and base64 (/pg wire format)
    // for both the no-timestamp and cf-timestamp schemes.
    if (provided.length === 64 && /^[0-9a-f]+$/i.test(provided)) {
      if (safeEqual(hmacHex(secret, raw), provided)) return true;
      if (safeEqual(hmacHex(secret, `${ts}:${raw}`), provided)) return true;
    }
    try {
      const providedBuf = Buffer.from(provided, "base64");
      if (providedBuf.length > 0) {
        const a1 = Buffer.from(hmacBase64(secret, raw), "base64");
        if (a1.length === providedBuf.length && timingSafeEqual(a1, providedBuf)) return true;
        const a2 = Buffer.from(hmacBase64(secret, `${ts}:${raw}`), "base64");
        if (a2.length === providedBuf.length && timingSafeEqual(a2, providedBuf)) return true;
      }
    } catch {
      // not valid base64 — fall through
    }
    return false;
  },

  parse(payload: unknown): NormalizedInbound[] {
    const p = (payload ?? {}) as Record<string, unknown>;
    const bbps = p.bbps && typeof p.bbps === "object" ? (p.bbps as Record<string, unknown>) : null;
    const isBBPS = String(p.event_type ?? "").toLowerCase().trim() === "bbps_transaction_status";
    const isPgWire = typeof p.cf_payment_id === "string";

    // Determine raw status string depending on payload shape.
    const rawStatus = String(
      isBBPS ? bbps?.status
      : isPgWire ? p.payment_status
      : (p.data ? (p.data as Record<string, unknown>).status : null) ?? p.status ?? p["Payment Status"] ?? ""
    ).trim().toLowerCase();

    // USER DROPPED PAYMENT / checkout abandonment -> non-terminal.
    if (rawStatus === "user dropped payment" || rawStatus === "dropped" || rawStatus === "abandoned") {
      return [buildCashfreeRecord(p, "checkout_started", "pending", {
        eventType: "USER_DROPPED_PAYMENT",
        ...(bbps ? { bbpsStatus: String(bbps.status) } : {}),
      })];
    }

    if (isBBPS) {
      const bbpsStatus = String(bbps?.status ?? rawStatus).trim().toUpperCase();
      const mapped: NormalizedInbound["status"] =
        bbpsStatus === "SUCCESS" || bbpsStatus === "COMPLETED" ? "paid"
        : bbpsStatus === "FAILED" || bbpsStatus === "FAILURE" ? "failed"
        : bbpsStatus.startsWith("REFUND") ? "refunded"
        : "pending";
      return [buildCashfreeRecord(p, cashfreeTypeOf(mapped), mapped, {
        eventType: "BBPS_TRANSACTION_STATUS",
        bbpsStatus: String(bbps?.status),
        bbpsTxnId: String(bbps?.bbps_txn_id ?? bbps?.transaction_id ?? ""),
        ...(bbps?.refund_amount != null ? { bbpsRefundAmount: Number(bbps.refund_amount) } : {}),
      })];
    }

    if (isPgWire) {
      const pgStatus = cashfreeStatusOf(p.payment_status);
      const pgType = cashfreeTypeOf(pgStatus);
      const value = cfNumber(p.payment_amount);
      return [buildCashfreeRecord(p, pgType, pgStatus, {
        wireFormat: "pg",
        cfPaymentId: String(p.cf_payment_id),
        ...(p.payment_currency ? { paymentCurrency: String(p.payment_currency).toUpperCase() } : {}),
      }, {
        gatewayTxnId: String(p.cf_payment_id),
        value: value,
        currency: (String(p.payment_currency ?? "INR").toUpperCase() as NormalizedInbound["currency"]),
      })];
    }

    // ------------------------------------------------------------------
    // Standard shapes: NESTED `data` envelope + FLAT spaced-key form
    // ------------------------------------------------------------------
    const data = (p.data ?? p) as Record<string, unknown>;
    let value: number | null = cfNumber(data.amount);
    if (value == null) value = cfNumber(data["Final Amount Paid"]) ?? cfNumber(data["Product Price"]);

    const currency = String(data.currency ?? data["Currency"] ?? "INR").toUpperCase();
    const status = cashfreeStatusOf(data.status ?? data["Payment Status"]);
    const type = cashfreeTypeOf(status);
    const txn = cfFirst(data.transactionId, data["Order ID"], data["Transaction ID"]);

    const c = (data.customerDetails ?? {}) as Record<string, unknown>;
    const phone = cfFirst(c.phone, data["Phone"]);
    const email = cfFirst(data.customerEmail, data["Email"], c.email);
    const name = cfFirst(c.name, data["Customer Name"], data["Name"]);
    const product = cfFirst(data.description, data["Product"], c.product);

    const rawDate = (p.eventDate ?? p.event_time ?? data["Order Date"]) as string | undefined;
    const occurredAt = istIso(rawDate);

    return [{
      platform: "cashfree",
      type,
      phone, email, name, product,
      gateway: "cashfree",
      gatewayTxnId: txn,
      value: value ?? null,
      currency,
      status,
      upstreamId: txn ?? null,
      occurredAt,
      meta: cashfreeMeta(p),
      raw: payload,
    }];
  },
};

// ---------------------------------------------------------------------------
// Cosmofeed / TagMango (no stable signature in first version —
// verify by shared `X-Webhook-Secret` header instead).
// ---------------------------------------------------------------------------
function makeSimpleGatewayAdapter(opts: {
  platform: NormalizedInbound["platform"];
  label: string;
  gateway: string;
  sample: unknown;
  statusOf: (p: any) => NormalizedInbound["status"];
  typeOf: (status: string) => NormalizedInbound["type"];
  extract: (p: any) => Partial<NormalizedInbound>;
}): Adapter {
  return {
    platform: opts.platform,
    label: opts.label,
    sample: opts.sample,
    verify(_p, headers, secret) {
      if (!secret) return true;
      return headers["x-webhook-secret"] === secret;
    },
    parse(payload: unknown): NormalizedInbound[] {
      const p = payload as any;
      const status: NormalizedInbound["status"] = opts.statusOf(p);
      const type = opts.typeOf(status ?? "pending");
      const extra = opts.extract(p);
      if (extra.type === undefined) extra.type = type;
      return [{
        platform: opts.platform,
        type,
        gateway: opts.gateway,
        currency: "INR",
        status,
        ...extra,
        raw: p,
      }];
    },
  };
}

export const cosmofeedAdapter = makeSimpleGatewayAdapter({
  platform: "cosmofeed",
  label: "Cosmofeed",
  gateway: "cosmofeed",
  sample: { order_id: "cosmo_o1", amount: 4999, status: "completed", buyer: { email: "a@example.com", phone: "9812340003", name: "Buyer", product: "Workbook" } },
  statusOf: (p) => (p.status === "completed" ? "paid" : p.status === "refunded" ? "refunded" : "pending"),
  typeOf: (s) => (s === "refunded" ? "refund" : s === "paid" ? "payment_success" : "payment_failed"),
  extract: (p) => ({ phone: p.buyer?.phone, email: p.buyer?.email, name: p.buyer?.name, product: p.buyer?.product, gatewayTxnId: p.order_id, value: p.amount, upstreamId: p.order_id }),
});

export const tagmangoAdapter = makeSimpleGatewayAdapter({
  platform: "tagmango",
  label: "TagMango",
  gateway: "tagmango",
  sample: { event: "order.completed", order: { id: "tm_100", amount: 9999, product: "Masterclass", email: "s@example.com", phone: "9812340004" } },
  statusOf: (p) => (p.event === "order.refunded" ? "refunded" : p.event === "order.completed" ? "paid" : p.event === "order.started" ? "pending" : "pending"),
  typeOf: (s) => (s === "refunded" ? "refund" : s === "paid" ? "payment_success" : "checkout_started"),
  extract: (p) => ({ phone: p.order?.phone, email: p.order?.email, product: p.order?.product, gatewayTxnId: p.order?.id, value: p.order?.amount, upstreamId: p.order?.id, type: p.event === "order.started" ? "checkout_started" : undefined }),
});

// ---------------------------------------------------------------------------
// FlexiFunnels re-export (adapter lives in flexifunnels.ts)
// ---------------------------------------------------------------------------
export {
  flexifunnelsAdapter,
  FLEXI_OPTIN_SAMPLE,
  flexiFormFieldsFromRaw,
  parseFlexiDatetime,
} from "./flexifunnels";
