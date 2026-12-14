/**
 * Cosmofeed adapter (spec 6 — events: payment_success / payment_failed / refund).
 *
 * Cosmofeed sends simple webhook POSTs for order lifecycle events with a flat
 * shape (no nested envelope). Cosmofeed is UNSIGNED_ONLY — it never sends an
 * `x-webhook-secret` header, so connections for this platform must run with
 * an empty endpoint secret.
 */
import { Adapter, NormalizedInbound } from "./types";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function cosmofeedStatusOf(raw: string | undefined): NormalizedInbound["status"] {
  if (!raw) return "pending";
  const s = String(raw).trim().toLowerCase();
  if (["completed", "success", "paid", "captured", "successful"].includes(s)) return "paid";
  if (["refunded", "refund", "returned"].includes(s)) return "refunded";
  if (["failed", "failure", "fail", "cancelled", "canceled"].includes(s)) return "failed";
  return "pending";
}

function cosmofeedTypeOf(status: NormalizedInbound["status"]): NormalizedInbound["type"] {
  switch (status) {
    case "refunded": return "refund";
    case "paid": return "payment_success";
    default: return "payment_failed";
  }
}

// ---------------------------------------------------------------------------
// Sample payload
// ---------------------------------------------------------------------------

const COSMOFEED_SAMPLE = {
  order_id: "cosmo_o1",
  amount: 4999,
  status: "completed",
  currency: "INR",
  buyer: {
    email: "a@example.com",
    phone: "9812340003",
    name: "Buyer Name",
    product: "Workbook",
  },
};

// ---------------------------------------------------------------------------
// Adapter
// ---------------------------------------------------------------------------

export const cosmofeedAdapter: Adapter = {
  platform: "cosmofeed",
  label: "Cosmofeed",
  sample: COSMOFEED_SAMPLE,

  // Cosmofeed is header-less → no signature to verify.
  verify(_p, _headers, secret) {
    if (!secret) return true; // unsigned dev default
    // A stored secret would never match — this platform is UNSIGNED_ONLY.
    return false;
  },

  parse(payload: unknown): NormalizedInbound[] {
    const p = payload as any;
    const status = cosmofeedStatusOf(p.status);
    const type = cosmofeedTypeOf(status);

    return [{
      platform: "cosmofeed",
      type,
      gateway: "cosmofeed",
      currency: String(p.currency ?? "INR").toUpperCase(),
      status,
      phone: p.buyer?.phone ?? null,
      email: p.buyer?.email ?? null,
      name: p.buyer?.name ?? null,
      product: p.buyer?.product ?? null,
      gatewayTxnId: p.order_id,
      value: typeof p.amount === "number" ? p.amount : Number(p.amount) || null,
      upstreamId: p.order_id,
      raw: p,
    }];
  },
};
