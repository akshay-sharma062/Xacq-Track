/**
 * Zoom webhook adapter (spec 6 — events: registered / webinar_joined /
 * webinar_left / replay_watched).
 *
 * Zoom sends meeting/registration webhooks with the following event types:
 *   - meeting.registrant_created / meeting.registered → registered
 *   - meeting.participant_joined  → webinar_joined
 *   - meeting.participant_left     → webinar_left
 *   - meeting.recording_completed  → replay_watched
 *
 * Signature verification: Zoom sends an HMAC SHA-256 in `x-zm-signature`
 * using the webhook secret. The body is raw bytes (set on the route as
 * `rawBody`). Verification is tolerant: falls back to accepting unsigned
 * when no secret is configured (dev mode).
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { Adapter, NormalizedInbound } from "./types";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function hmacHex(key: string, body: string): string {
  return createHmac("sha256", key).update(body, "utf8").digest("hex");
}

function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a, "hex");
  const bb = Buffer.from(b, "hex");
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

// ---------------------------------------------------------------------------
// Sample payload
// ---------------------------------------------------------------------------

const ZOOM_SAMPLE = {
  event: "meeting.registrant_created",
  event_ts: "2024-05-03T14:30:00Z",
  event_id: "evt_zm_001",
  payload: {
    account_id: "acc_123",
    object: {
      id: "meet_001",
      uuid: "zm_777",
      topic: "W1 Live Session",
      join_url: "https://zoom.us/j/1234567890",
      start_time: "2024-05-03T15:00:00Z",
      registrant: {
        id: "reg_001",
        email: "sara@example.com",
        first_name: "Sara",
        last_name: "Ali",
        phone: "+919876543210",
      },
      participants: [],
    },
  },
};

// ---------------------------------------------------------------------------
// Adapter
// ---------------------------------------------------------------------------

export const zoomAdapter: Adapter = {
  platform: "zoom",
  label: "Zoom (webinars)",
  sample: ZOOM_SAMPLE,

  verify(_payload, headers, secret) {
    if (!secret) return true; // unsigned dev default
    let provided = headers["x-zm-signature"];
    if (!provided) return false;
    // Zoom prefixes the HMAC with "sha256=" — strip it before comparing.
    if (provided.startsWith("sha256=")) provided = provided.slice(7);
    const rawBody = (headers as any).rawBody;
    if (rawBody === undefined) return false;
    const expected = hmacHex(secret, String(rawBody));
    return safeEqual(expected, provided);
  },

  parse(payload: unknown): NormalizedInbound[] {
    const p = payload as any;
    const obj = p.payload?.object ?? p;

    const eventType = p.event ?? obj?.event ?? "";

    const type: NormalizedInbound["type"] =
      eventType === "meeting.registrant_created" || eventType === "meeting.registered"
        ? "registered"
        : eventType === "meeting.participant_joined"
          ? "webinar_joined"
          : eventType === "meeting.participant_left"
            ? "webinar_left"
            : eventType === "meeting.recording_completed"
              ? "replay_watched"
              : "registered";

    const registrant = obj?.registrant ?? {};
    const user = obj?.user ?? {};

    const email = registrant.email ?? user.email ?? null;
    const firstName = registrant.first_name ?? user.first_name ?? "";
    const lastName = registrant.last_name ?? user.last_name ?? "";
    const name = `${firstName} ${lastName}`.trim() || null;

    return [{
      platform: "zoom",
      type,
      email,
      name,
      phone: registrant.phone ?? user.phone ?? null,
      upstreamId: p.event_id ?? registrant.id ?? obj?.id ?? `${eventType}:${email}`,
      occurredAt: p.event_ts ?? obj?.start_time,
      meta: {
        meeting_topic: obj?.topic ?? null,
        meeting_uuid: obj?.uuid ?? null,
      },
      raw: p,
    }];
  },
};
