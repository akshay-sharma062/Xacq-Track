/**
 * WhatsApp Business adapter (spec 6 — events: whatsapp_sent / whatsapp_replied).
 *
 * This adapter normalises inbound webhooks from WATI, Interakt, AiSensy, or
 * any other WhatsApp Business platform that POSTs message events.
 *
 * The adapter is UNSIGNED_ONLY — WhatsApp provider webhooks do not carry a
 * per-connection HMAC signature, so this platform must run with an empty
 * endpoint secret.
 *
 * Supported payload shapes (tolerant):
 *   - WATI style: { provider, message: { whatsapp_jid, body, from }, ... }
 *   - AiSensy style: { phone, message_id, message, direction, timestamp, ... }
 *   - Generic: { phone, text, type, status, ... }
 *
 * `from: "me"` or `direction: "out"` → whatsapp_sent; otherwise → whatsapp_replied.
 */
import { Adapter, NormalizedInbound } from "./types";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function normalisePhone(raw: string | undefined): string | null {
  if (!raw) return null;
  const digits = raw.replace(/[^\d]/g, "");
  const cleaned = digits.replace(/^0+/, "");
  return cleaned || null;
}

// ---------------------------------------------------------------------------
// Sample payload
// ---------------------------------------------------------------------------

const WHATSAPP_SAMPLE = {
  provider: "wati",
  type: "message",
  message: {
    whatsapp_jid: "919812340007",
    body: "replied: interested",
    from: "me",
  },
  message_id: "wamid.HBgLNjE2Njc1NzcwNzU4NBUCABEi",
  timestamp: "2024-05-10T12:00:00Z",
};

// ---------------------------------------------------------------------------
// Adapter
// ---------------------------------------------------------------------------

export const whatsappAdapter: Adapter = {
  platform: "whatsapp",
  label: "WhatsApp Business (WATI / Interakt / AiSensy)",
  sample: WHATSAPP_SAMPLE,

  // WhatsApp provider webhooks do not send a signature — this adapter is
  // UNSIGNED_ONLY.
  verify(_p, _headers, secret) {
    if (!secret) return true; // unsigned dev default
    // A stored secret would never match — this platform is UNSIGNED_ONLY.
    return false;
  },

  parse(payload: unknown): NormalizedInbound[] {
    const p = payload as any;

    // Detect direction: WATI uses message.from === "me" for outbound;
    // AiSensy/Interakt use direction === "out".
    const fromMe = p.message?.from === "me" || p.direction === "out";

    // Phone: prefer the nested whatsapp_jid (strip the "91" country-code
    // prefix WATI adds) else fall back to top-level phone.
    const phone =
      normalisePhone(p.message?.whatsapp_jid?.replace(/^91/, "")) ??
      normalisePhone(p.phone) ??
      null;

    const type: NormalizedInbound["type"] = fromMe ? "whatsapp_sent" : "whatsapp_replied";

    return [{
      platform: "whatsapp",
      type,
      phone,
      upstreamId: p.message_id ?? p.message?.id ?? null,
      occurredAt: p.timestamp ?? p.message?.timestamp,
      meta: {
        provider: p.provider,
        body: p.message?.body ?? p.message ?? p.text,
      },
      raw: p,
    }];
  },
};
