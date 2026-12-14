/**
 * FlexiFunnels adapter — extracted from payments.ts (D-19).
 *
 * FlexiFunnels posts a FLAT lead-capture object (optin / purchase / refund)
 * to a bare webhook URL. Real keys:
 *   first_name, email, phone, city, utm_source/medium/campaign/term/content/id/flow,
 *   path, landing_url, redirect_url, source_url, fbclid, datetime
 *   ("dd/MM/yyyy, hh:mm:ss am/pm" — IST), event: "optin".
 *
 * Helper utilities (flexiAdIds, flexiOptinRef, flexiTsx) are exported for
 * use by the ingest layer and backfill scripts.
 */

import { NormalizedInbound } from "./types";

// ---------------------------------------------------------------------------
// flexiAdIds — extract Meta ad / adset / campaign IDs from UTM slots
// ---------------------------------------------------------------------------

/** Extract Meta ad/adset/campaign IDs from a FlexiFunnels lead payload.
 *
 *  Mapping (inferred from the real optin payload shape + Meta's conventions):
 *    utm_campaign  -> campaignId   (e.g. "Instagram_Reels" or a raw campaign id)
 *    utm_term      -> adsetId      (D-19 sample: "120250090382550032")
 *    utm_content   -> adId         (D-19 sample: "Caraousel 10")
 *    utm_id        -> (ignored — Meta click id, not an ad entity id)
 *
 *  Custom form fields that look like ad identifiers are also checked as a
 *  fallback when the standard UTM slots are empty (some FlexiFunnels forms
 *  collect ad info through hidden fields instead).
 */
export function flexiAdIds(
  leadData: Record<string, unknown>,
): { adId?: string; adsetId?: string; campaignId?: string } {
  // Helper to safely get a trimmed string value.
  const firstStr = (...vals: unknown[]): string | undefined => {
    for (const v of vals) {
      if (typeof v === "string") { const t = v.trim(); if (t) return t; }
    }
    return undefined;
  };

  const campaignId = firstStr(leadData.utm_campaign);
  const adsetId = firstStr(leadData.utm_term);
  const adId = firstStr(leadData.utm_content);

  // Fallback: scan custom fields for ad-entity-shaped values if UTM slots are
  // empty (some FlexiFunnels forms collect ad info via hidden custom fields).
  if (!adId || !adsetId || !campaignId) {
    const customKeys = Object.keys(leadData).filter(
      (k) =>
        !k.startsWith("utm_") &&
        k !== "event" &&
        k !== "action" &&
        k !== "payload" &&
        k !== "data" &&
        k !== "datetime" &&
        k !== "created_at" &&
        k !== "path" &&
        k !== "landing_url" &&
        k !== "redirect_url" &&
        k !== "source_url" &&
        k !== "fbclid" &&
        k !== "first_name" &&
        k !== "email" &&
        k !== "phone" &&
        k !== "city",
    );
    for (const key of customKeys) {
      const val = leadData[key]?.trim();
      if (!val) continue;
      // Ad IDs are typically numeric strings of 10-20 chars (Meta ad id format).
      if (/^\d{10,30}$/.test(val)) {
        if (!adId) return { ...(adId ? { adId } : {}), adsetId, campaignId, adId: val };
      }
    }
  }

  return { adId, adsetId, campaignId };
}

// ---------------------------------------------------------------------------
// flexiOptinRef — stable content-hash for deduplication
// ---------------------------------------------------------------------------

import { createHash } from "node:crypto";

/** Generate a stable dedup reference for a FlexiFunnels lead.
 *
 *  The hash covers phone + email + name, timestamp-rounded to the minute
 *  (so the same lead submitted twice within the same minute gets the same ref
 *  for dedup; across minutes it is a new ref so genuine re-submissions are not
 *  incorrectly merged).
 *
 *  Returned as a short hex string (first 16 chars of SHA-256) for compact
 *  storage as an upstreamId / dedup key.
 */
export function flexiOptinRef(leadData: Record<string, unknown>): string {
  const phone = String(leadData.phone ?? leadData.mobile ?? leadData.contact ?? "").trim();
  const email = String(leadData.email ?? "").trim().toLowerCase();
  const name = String(leadData.name ?? leadData.first_name ?? "").trim().toLowerCase();

  // Round timestamp to minute precision (use datetime if present, else now).
  const rawTs = String(leadData.datetime ?? "").trim();
  let tsMinute: string;
  const isoMatch = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})/i.exec(rawTs);
  const istMatch = /^(\d{1,2}\/\d{1,2}\/\d{4}),?\s+(\d{1,2}:\d{2})/i.exec(rawTs);
  if (isoMatch) {
    tsMinute = isoMatch[1];
  } else if (istMatch) {
    tsMinute = istMatch[2]; // hh:mm only
  } else {
    tsMinute = new Date().toISOString().slice(0, 16); // current minute
  }

  const content = `${phone}|${email}|${name}|${tsMinute}`;
  return createHash("sha256").update(content, "utf8").digest("hex").slice(0, 16);
}

// ---------------------------------------------------------------------------
// flexiTsx — parse IST timestamps from FlexiFunnels payloads
// ---------------------------------------------------------------------------

/** Regex for FlexiFunnels' dd/MM/yyyy, hh:mm:ss am/pm IST format. */
const IST_DATETIME_RE =
  /^(\d{1,2})\/(\d{1,2})\/(\d{4})\s*,?\s*(\d{1,2}):(\d{2}):(\d{2})\s*(am|pm)?$/i;

/** Regex for ISO-8601 with explicit timezone offset (e.g. +05:30). */
const ISO_OFFSET_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?[+-]\d{2}:\d{2}$/;

/** Parse an IST timestamp string from a FlexiFunnels payload.
 *
 *  Accepted formats:
 *    - "17/11/2026, 10:53:56 am"  (FlexiFunnels native — dd/MM/yyyy, hh:mm:ss am/pm)
 *    - "2026-01-15T10:30:00+05:30" (ISO-8601 with explicit IST offset)
 *    - ISO-8601 without offset (assumed UTC)
 *    - Unix timestamp (number or numeric string)
 *
 *  Returns a Date object (UTC instant) or null if unparseable.
 */
export function flexiTsx(raw: string): Date | null {
  if (raw == null || raw === "") return null;
  const s = String(raw).trim();
  if (!s) return null;

  // Numeric (epoch).
  const num = Number(s);
  if (Number.isFinite(num) && num > 1e9) {
    const d = new Date(num);
    return isNaN(d.getTime()) ? null : d;
  }

  // ISO with explicit offset (FlexiFunnels sometimes sends this shape).
  if (ISO_OFFSET_RE.test(s)) {
    const d = new Date(s);
    return isNaN(d.getTime()) ? null : d;
  }

  // dd/MM/yyyy, hh:mm:ss am/pm (FlexiFunnels native IST).
  const m = IST_DATETIME_RE.exec(s);
  if (m) {
    const [, dd, mm, yyyy, hh, mi, ss, mer] = m;
    let hour = Number(hh);
    const merLower = mer?.toLowerCase();
    if (merLower === "pm" && hour < 12) hour += 12;
    if (merLower === "am" && hour === 12) hour = 0;
    // Build UTC from wall-clock time minus IST offset (+05:30).
    const utcMs = Date.UTC(Number(yyyy), Number(mm) - 1, Number(dd), hour, Number(mi), Number(ss)) - 5.5 * 3600 * 1000;
    const d = new Date(utcMs);
    return isNaN(d.getTime()) ? null : d;
  }

  // Fallback: let the JS Date constructor try (works for ISO without offset).
  const d = new Date(s);
  return isNaN(d.getTime()) ? null : d;
}

/** Normalize a date value to an ISO-8601 string with explicit IST offset (+05:30).
 *  Wall-clock strings (FlexiFunnels' "dd/MM/yyyy, hh:mm:ss am/pm") are formatted
 *  as ISO with the +05:30 suffix so the wall-clock time is preserved and the
 *  Date constructor correctly computes the UTC instant. Strings that already
 *  carry an explicit offset or Z are returned unchanged. */
export function istIso(raw: unknown): string | undefined {
  if (raw == null) return undefined;
  const s = String(raw).trim();
  if (!s) return undefined;

  // Already carries an explicit offset or Z — pass through unchanged.
  if (/[+-]\d{2}:\d{2}$/.test(s) || /Z$/.test(s)) return s;

  // Plain wall-clock string: parse IST components and format as ISO +05:30.
  const m = IST_DATETIME_RE.exec(s);
  if (m) {
    const [, dd, mm, yyyy, hh, mi, ss, mer] = m;
    let hour = Number(hh);
    const merLower = mer?.toLowerCase();
    if (merLower === "pm" && hour < 12) hour += 12;
    if (merLower === "am" && hour === 12) hour = 0;
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${yyyy}-${pad(Number(mm))}-${pad(Number(dd))}T${pad(hour)}:${pad(Number(mi))}:${pad(Number(ss))}+05:30`;
  }

  // Numeric epoch or other parseable format — try JS Date, emit in ISO +05:30.
  const num = Number(s);
  const d = Number.isFinite(num) && num > 1e9 ? new Date(num) : new Date(s);
  if (isNaN(d.getTime())) return s;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}+05:30`;
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

function flexiFirst(...vals: unknown[]): string | undefined {
  for (const v of vals) {
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return undefined;
}

function flexiData(p: any): Record<string, unknown> | null {
  const d = p?.payload?.data ?? p?.data ?? null;
  return d && typeof d === "object" ? (d as Record<string, unknown>) : null;
}

// FlexiFunnels event-name families.
const FLEXI_REFUND_EVENTS = new Set(["order.refunded", "payment.refunded", "payment_refunded", "refund", "refunded"]);
const FLEXI_PURCHASE_EVENTS = new Set(["order.paid", "order.completed", "payment.paid", "payment.completed", "payment_success", "purchase", "checkout.completed"]);

const FLEXI_CONSUMED = new Set([
  "phone", "mobile", "contact", "whatsapp_number", "phone_number",
  "email", "name", "first_name", "city",
  "utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term", "fbclid",
  "order_id", "transaction_id", "txn_id", "amount", "price", "product", "product_name",
  "event", "action", "customer", "payload", "data", "datetime", "created_at",
]);

function flexiMeta(p: Record<string, unknown>, data: Record<string, unknown> | null): Record<string, unknown> | undefined {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(p)) {
    if (FLEXI_CONSUMED.has(k)) continue;
    if (v == null || v === "") continue;
    out[k] = v;
  }
  if (data) {
    const nested: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(data)) {
      if (FLEXI_CONSUMED.has(k)) continue;
      if (v == null || v === "") continue;
      nested[k] = v;
    }
    if (Object.keys(nested).length) out.data = nested;
  }
  return Object.keys(out).length ? out : undefined;
}

// ---------------------------------------------------------------------------
// flexiFormFieldsFromRaw — D-19b reusable flat-shape extractor
// ---------------------------------------------------------------------------

/** Parse the same raw shape the flexifunnels adapter consumes (flat top-level,
 *  optional payload.data envelope, legacy customer object) and return identity +
 *  UTM + fbclid + custom fields. This is the single source of truth so the
 *  adapter and the lead-form fields screen never re-derive the shape. */
export function flexiFormFieldsFromRaw(raw: unknown): {
  phone?: string;
  email?: string;
  name?: string;
  city?: string;
  utm: { source?: string; medium?: string; campaign?: string; content?: string; term?: string; id?: string };
  fbclid?: string;
  custom: Record<string, unknown>;
} {
  const p = (raw ?? {}) as Record<string, unknown>;
  const data = flexiData(p);
  const customer = (p.customer ?? data?.customer ?? {}) as Record<string, unknown>;
  const utm = {
    source: flexiFirst(p.utm_source, data?.utm_source),
    medium: flexiFirst(p.utm_medium, data?.utm_medium),
    campaign: flexiFirst(p.utm_campaign, data?.utm_campaign),
    content: flexiFirst(p.utm_content, data?.utm_content),
    term: flexiFirst(p.utm_term, data?.utm_term),
    id: flexiFirst(p.utm_id, data?.utm_id),
  };
  return {
    phone: flexiFirst(p.phone, p.mobile, p.contact, p.whatsapp_number, data?.phone, data?.mobile, data?.contact, customer.phone, customer.phone_number),
    email: flexiFirst(p.email, data?.email, customer.email),
    name: flexiFirst(p.name, data?.name, customer.name, p.first_name, data?.first_name, customer.first_name),
    city: flexiFirst(p.city, data?.city, customer.city),
    utm,
    fbclid: flexiFirst(p.fbclid, data?.fbclid),
    custom: flexiMeta(p, data) ?? {},
  };
}

// ---------------------------------------------------------------------------
// parseFlexiDatetime — D-19b IST timestamp parser (backwards compat export)
// ---------------------------------------------------------------------------

/** Parse a FlexiFunnels datetime string into a Date.
 *
 *  Accepted: "17/11/2026, 10:53:56 am" (IST native), ISO-8601 with or without
 *  offset, numeric epoch. Unparseable → null. */
export function parseFlexiDatetime(v: unknown): Date | null {
  if (v == null || v === "") return null;
  if (typeof v === "number" || typeof v === "string") {
    const d = new Date(v);
    if (!isNaN(d.getTime()) && !/^\d{1,2}\/\d{1,2}\/\d{4}/.test(String(v))) return d;
  }
  const m = IST_DATETIME_RE.exec(String(v).trim());
  if (!m) return null;
  const [, dd, mm, yyyy, hh, mi, ss, mer] = m;
  let hour = Number(hh);
  const mer2 = mer?.toLowerCase();
  if (mer2 === "pm" && hour < 12) hour += 12;
  if (mer2 === "am" && hour === 12) hour = 0;
  const utc = Date.UTC(Number(yyyy), Number(mm) - 1, Number(dd), hour, Number(mi), Number(ss), 0) - 5.5 * 3600 * 1000;
  const d = new Date(utc);
  return isNaN(d.getTime()) ? null : d;
}

// ---------------------------------------------------------------------------
// Saved sample (D-19 — the real flat optin shape, test fixture only)
// ---------------------------------------------------------------------------

export const FLEXI_OPTIN_SAMPLE: Record<string, unknown> = {
  first_name: "Priya",
  email: "priya.optin@example.com",
  phone: "+919812340005",
  city: "Mumbai",
  "what's_your_current_it": "Data Analyst",
  utm_source: "Foremost Leads | CBO | 21th Sept | Carousel 10 v2 | 31 Oct",
  utm_medium: "Ad Set 1 v2 | 31 Oct",
  utm_campaign: "Instagram_Reels",
  utm_term: "120250090382550032",
  utm_content: "Caraousel 10",
  utm_id: "120250090379420032",
  utm_flow: "",
  path: "/vpaxdvju",
  landing_url: "https://join.example.com/vpaxdvju",
  redirect_url: "https://join.example.com/3zx0t3gz",
  source_url: "https://join.example.com/vpaxdvju",
  fbclid: "PAZXh0_EXAMPLE_FBCLID_0001",
  datetime: "17/11/2026, 10:53:56 am",
  event: "optin",
};

// ---------------------------------------------------------------------------
// Adapter
// ---------------------------------------------------------------------------

export const flexifunnelsAdapter: {
  platform: "flexifunnels";
  label: string;
  sample: unknown;
  verify(payload: unknown, headers: Record<string, string>, secret: string | null): boolean;
  parse(payload: unknown): NormalizedInbound[];
} = {
  platform: "flexifunnels",
  label: "FlexiFunnels",
  sample: FLEXI_OPTIN_SAMPLE,

  verify(_p, headers, secret) {
    if (!secret) return true;
    return headers["x-webhook-secret"] === secret;
  },

  parse(payload: unknown): NormalizedInbound[] {
    const p = (payload ?? {}) as any;
    const data = flexiData(p);
    const customer = p.customer ?? data?.customer ?? {};
    const ev = String(p.event ?? p.action ?? data?.event ?? "").toLowerCase().trim();

    // Identity.
    const phone = flexiFirst(p.phone, p.mobile, p.contact, p.whatsapp_number, data?.phone, data?.mobile, data?.contact, customer.phone, customer.phone_number);
    const email = flexiFirst(p.email, data?.email, customer.email);
    const name = flexiFirst(p.name, data?.name, customer.name, p.first_name, data?.first_name, customer.first_name);
    const city = flexiFirst(p.city, data?.city, customer.city);

    // Attribution.
    const utmSource = flexiFirst(p.utm_source, data?.utm_source);
    const utmMedium = flexiFirst(p.utm_medium, data?.utm_medium);
    const utmCampaign = flexiFirst(p.utm_campaign, data?.utm_campaign);
    const utmContent = flexiFirst(p.utm_content, data?.utm_content);
    const utmTerm = flexiFirst(p.utm_term, data?.utm_term);
    const fbclid = flexiFirst(p.fbclid, data?.fbclid);

    // Purchase-family fields.
    const amount = p.amount ?? p.price ?? data?.amount ?? p.order?.amount;
    const txn = p.order_id ?? p.transaction_id ?? p.txn_id ?? data?.order_id ?? data?.transaction_id ?? p.order?.id;
    const product = flexiFirst(p.product, p.product_name, data?.product, customer.product);

    // IST-normalized timestamp (output as ISO-8601 with +05:30 offset).
    const rawDate = p.datetime ?? data?.datetime ?? p.created_at;
    const occurredAt = istIso(rawDate);

    // Extract ad IDs from UTM slots (for the timeline attribution card).
    const { adId, adsetId, campaignId } = flexiAdIds(p);

    const base = {
      platform: "flexifunnels" as const,
      gateway: "flexifunnels" as const,
      currency: "INR" as const,
      phone, email, name, city,
      utmSource, utmMedium, utmCampaign, utmContent, utmTerm, fbclid,
      adId, adsetId, campaignId,
      occurredAt,
      meta: flexiMeta(p as Record<string, unknown>, data),
      raw: p,
    };

    if (FLEXI_REFUND_EVENTS.has(ev)) {
      return [{ ...base, type: "refund", status: "refunded", value: amount ?? null, gatewayTxnId: txn, product, upstreamId: txn ?? null }];
    }
    if (FLEXI_PURCHASE_EVENTS.has(ev) || ev === "") {
      return [{ ...base, type: "payment_success", status: "paid", value: amount ?? null, gatewayTxnId: txn, product, upstreamId: txn ?? null }];
    }
    return [{ ...base, type: "registered", status: "pending", upstreamId: txn ?? null }];
  },
};
