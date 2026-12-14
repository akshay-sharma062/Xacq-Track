/**
 * Calendly webhook adapter (spec 6 — events: call_booked / call_cancelled).
 *
 * Calendly posts webhook notifications for invitee lifecycle events:
 *   - invitee.created  → call_booked
 *   - invitee.canceled → call_cancelled
 *
 * Signature verification (Calendly standard):
 *   Header: Calendly-Webhook-Signature = t=<unix_ts>,v1=<HMAC-SHA256 hex>
 *   HMAC is computed over "<unix_ts>.<raw_body_bytes>" using the shared secret.
 *   We enforce a timestamp tolerance (default 300 s) to prevent replay attacks.
 *
 * Payload shapes handled:
 *   - v2 webhook envelope: { event, uri, created_at, invitee, reschedule_url,
 *     cancel_url, questions_and_answers, tracking, resource }
 *   - resource.shortcut_url may carry the event URI; invitee holds email/name;
 *     questions_and_answers is an array of { question, answer } for custom fields
 *     such as phone number.
 */
import { createHmac, createHash, timingSafeEqual } from "node:crypto";
import { Adapter, NormalizedInbound } from "./types";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function hmacHex(key: string, data: string): string {
  return createHmac("sha256", key).update(data, "utf8").digest("hex");
}

function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a, "hex");
  const bb = Buffer.from(b, "hex");
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

/** Default timestamp tolerance (seconds). */
const DEFAULT_TOLERANCE = 300;

/**
 * Verify a Calendly webhook signature.
 *
 * Expected header:  Calendly-Webhook-Signature: t=1700000000,v1=abcdef123456...
 * Secret: the per-connection webhook secret set in Calendly.
 *
 * Returns false if:
 *   - the header is missing / malformed
 *   - the timestamp is outside the tolerance window (replay protection)
 *   - the HMAC does not match
 */
export function verifyCalendlySignature(
  headers: Record<string, string>,
  secret: string | null,
  rawBody: string | undefined,
  toleranceSec = DEFAULT_TOLERANCE,
): boolean {
  if (!secret) return true; // unsigned dev default
  if (rawBody === undefined) return false;

  const sigHeader =
    headers["calendly-webhook-signature"] || headers["Calendly-Webhook-Signature"];
  if (!sigHeader) return false;

  // Parse: t=<ts>,v1=<hmac>[,v2=...]
  const pairs: Record<string, string> = {};
  for (const part of sigHeader.split(",")) {
    const eq = part.indexOf("=");
    if (eq > 0) pairs[part.slice(0, eq).trim()] = part.slice(eq + 1).trim();
  }
  const ts = pairs.t;
  const provided = pairs.v1;
  if (!ts || !provided) return false;

  // Timestamp tolerance — reject stale / replayed requests.
  const ageSec = Math.abs(Date.now() / 1000 - Number(ts));
  if (ageSec > toleranceSec) return false;

  const expected = hmacHex(secret, `${ts}.${rawBody}`);
  return safeEqual(expected, provided);
}

// ---------------------------------------------------------------------------
// Helpers: phone from questions_and_answers
// ---------------------------------------------------------------------------

function findAnswer(
  questions: { question?: string; answer?: string }[] | undefined,
  label: string,
): string | undefined {
  if (!Array.isArray(questions)) return undefined;
  return questions.find((q) => q.question?.toLowerCase().includes(label.toLowerCase()))?.answer;
}

/** Normalise a Calendly phone answer to E.164-friendly (+91… or just digits). */
function normalisePhone(raw: string | undefined): string | null {
  if (!raw) return null;
  const digits = raw.replace(/[^\d+]/g, "");
  // Strip leading zeros and ensure country code.
  const cleaned = digits.replace(/^0+/, "");
  if (/^\+?\d{10,15}$/.test(cleaned)) return cleaned;
  return null;
}

// ---------------------------------------------------------------------------
// Sample payload
// ---------------------------------------------------------------------------

const CALENDLY_SAMPLE = {
  event: "invitee.created",
  uri: "https://api.calendly.com/scheduled_events/abc123",
  created_at: "2024-05-07T10:30:00.000000Z",
  invitee: {
    uri: "https://api.calendly.com/invitees/def456",
    email: "rohit@example.com",
    name: "Rohit Iyer",
    status: "active",
  },
  questions_and_answers: [
    { question: "What's your phone number?", answer: "98123 40008" },
  ],
  tracking: {
    utm_source: "facebook",
    utm_medium: "paid",
    utm_campaign: "w1_launch",
    utm_content: "carousel",
    utm_term: "iit2025",
  },
};

// ---------------------------------------------------------------------------
// Adapter
// ---------------------------------------------------------------------------

export const calendlyAdapter: Adapter = {
  platform: "calendly",
  label: "Calendly (calls)",
  sample: CALENDLY_SAMPLE,

  verify(payload, headers, secret) {
    const raw =
      (headers as any).rawBody ??
      (typeof payload === "string" ? payload : JSON.stringify(payload));
    return verifyCalendlySignature(headers, secret, raw);
  },

  parse(payload: unknown): NormalizedInbound[] {
    const p = payload as any;
    const ev = p.event;

    const phone =
      normalisePhone(findAnswer(p.questions_and_answers, "phone")) ??
      normalisePhone(p.invitee?.sms_number) ??
      null;

    const type: NormalizedInbound["type"] =
      ev === "invitee.canceled" ? "call_cancelled" : "call_booked";

    return [{
      platform: "calendly",
      type,
      email: p.invitee?.email ?? null,
      name: p.invitee?.name ?? null,
      phone,
      upstreamId: p.invitee?.uri ?? p.uri ?? `${ev}:${p.invitee?.email}`,
      occurredAt: p.start_time ?? p.created_at,
      utmSource: p.tracking?.utm_source ?? null,
      utmMedium: p.tracking?.utm_medium ?? null,
      utmCampaign: p.tracking?.utm_campaign ?? null,
      utmContent: p.tracking?.utm_content ?? null,
      utmTerm: p.tracking?.utm_term ?? null,
      meta: {
        uri: p.uri,
        event_uri: p.event_uri,
        reschedule_url: p.reschedule_url,
        cancel_url: p.cancel_url,
        questions_and_answers: p.questions_and_answers,
        invitee_status: p.invitee?.status,
      },
      raw: p,
    }];
  },
};
