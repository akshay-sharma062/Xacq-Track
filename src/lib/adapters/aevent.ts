/**
 * AEvent.net webhook adapter (spec 6 — events: registered / webinar_joined /
 * webinar_left / replay_watched).
 *
 * AEvent.net is a webinar platform that posts lifecycle events:
 *   - participant.registered  → registered
 *   - participant.joined       → webinar_joined
 *   - participant.left         → webinar_left
 *   - participant.replayed     → replay_watched
 *
 * The payload carries a `participant` object with email, phone, name and
 * a `minutes_watched` field. Minutes are forwarded on `minutesWatched`.
 *
 * Signature: shared `X-Webhook-Secret` header (simple HMAC-less token match).
 */
import { Adapter, NormalizedInbound } from "./types";

function sharedSecretVerify() {
  return (_p: unknown, headers: Record<string, string>, secret: string | null) => {
    if (!secret) return true; // unsigned dev default
    return headers["x-webhook-secret"] === secret;
  };
}

// ---------------------------------------------------------------------------
// Sample payload
// ---------------------------------------------------------------------------

const AEVENT_SAMPLE = {
  event: "participant.joined",
  campaign: "w1",
  participant: {
    email: "rakesh@example.com",
    phone: "+919812340001",
    name: "Rakesh Kumar",
  },
  minutes_watched: 52,
  at: "2024-05-05T18:30:00+05:30",
};

// ---------------------------------------------------------------------------
// Adapter
// ---------------------------------------------------------------------------

export const aeventAdapter: Adapter = {
  platform: "aevent",
  label: "AEvent.net (webinars)",
  sample: AEVENT_SAMPLE,
  verify: sharedSecretVerify(),

  parse(payload: unknown): NormalizedInbound[] {
    const p = payload as any;
    const ev = p.event;

    const type: NormalizedInbound["type"] =
      ev === "participant.registered" ? "registered"
      : ev === "participant.joined"    ? "webinar_joined"
      : ev === "participant.left"      ? "webinar_left"
      : ev === "participant.replayed"  ? "replay_watched"
      : "registered";

    return [{
      platform: "aevent",
      type,
      email: p.participant?.email ?? null,
      name: p.participant?.name ?? null,
      phone: p.participant?.phone ?? null,
      minutesWatched: typeof p.minutes_watched === "number" ? p.minutes_watched : undefined,
      upstreamId: p.id ?? `${ev}:${p.participant?.email}`,
      occurredAt: p.at,
      raw: p,
    }];
  },
};
