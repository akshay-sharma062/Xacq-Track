/**
 * D-27 — test a webhook connection end-to-end (admin-only).
 *
 * POST /api/admin/webhooks/[id]/test
 *
 * Builds a signed sample payload for the connection's platform and sends it
 * to the connection's own inboundUrl.  The test runs server-side (no CORS),
 * using the connection's endpointSecret as the signing key for HMAC-capable
 * platforms (razorpay, cashfree).  Header-less platforms (flexifunnels,
 * cosmofeed, tagmango, lovable) are accepted without a signature (the
 * endpointSecret is empty for unsigned connections).
 *
 * Returns: { accepted, status, connectionLogId, webhookLogId, error?, events?, payments? }
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { gate, resolveClientSet } from "@/lib/api-utils";
import { ADAPTERS } from "@/lib/adapters";
import { processInbound } from "@/lib/ingest";
import { createHmac } from "node:crypto";

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const g = await gate("admin_integrations");
  if ("error" in g) return NextResponse.json({ error: g.error }, { status: g.status });
  const s = g.session;

  const { id } = await params;
  const ep = await prisma.webhookEndpoint.findUnique({ where: { id } });
  if (!ep) return NextResponse.json({ error: "unknown connection" }, { status: 404 });

  const set = await resolveClientSet(s, ep.clientId);
  if (!set.includes(ep.clientId)) return NextResponse.json({ error: "client not visible" }, { status: 403 });

  // Must be active — a revoked connection shouldn't be testable.
  if (!ep.active) {
    return NextResponse.json({ error: "connection is revoked" }, { status: 400 });
  }

  const adapter = ADAPTERS[ep.platform as keyof typeof ADAPTERS];
  if (!adapter) {
    return NextResponse.json({ error: `no adapter for platform '${ep.platform}'` }, { status: 400 });
  }

  // Build a sample payload.
  const samplePayload = adapter.sample;
  const rawBody = JSON.stringify(samplePayload);

  // Sign the payload for HMAC-capable platforms. D-30: the adapters verify
  // against the EXACT request bytes (headers.rawBody) — mirror the real
  // /api/webhooks/[platform] route, which stores rawBody on the headers so
  // the HMAC is over the real text (never a re-stringified parsed body).
  const headers: Record<string, string> = {};
  headers.rawBody = rawBody;
  if (ep.endpointSecret) {
    if (ep.platform === "cashfree") {
      // CashFree: cf-signature = HMAC-SHA256(secret, ts:body) — one of the two
      // tolerant D-30 schemes (the no-ts scheme also passes).
      const ts = new Date().toISOString();
      const sig = createHmac("sha256", ep.endpointSecret).update(`${ts}:${rawBody}`, "utf8").digest("hex");
      headers["cf-signature"] = sig;
      headers["cf-timestamp"] = ts;
    } else if (ep.platform === "razorpay") {
      // Razorpay: x-razorpay-signature = HMAC-SHA256(secret, rawBody)
      const sig = createHmac("sha256", ep.endpointSecret).update(rawBody, "utf8").digest("hex");
      headers["x-razorpay-signature"] = sig;
    } else if (ep.platform === "zoom") {
      // Zoom: x-zm-signature = HMAC-SHA256(secret, rawBody) prefixed with sha256=
      const sig = createHmac("sha256", ep.endpointSecret).update(rawBody, "utf8").digest("hex");
      headers["x-zm-signature"] = `sha256=${sig}`;
    } else {
      // Generic header-based secret (flexifunnels/cosmofeed/tagmango when NOT D-18 unsigned).
      headers["x-webhook-secret"] = ep.endpointSecret;
    }
  }

  // Run through the real ingest pipeline.
  const res = await processInbound({
    prisma,
    clientId: ep.clientId,
    platform: ep.platform as any,
    clientSecret: ep.endpointSecret,
    rawBody,
    headers,
  });

  // Record a connection-log entry (same as the real inbound path).
  const { recordConnectionLog, sha256Hex } = await import("@/lib/integrations");
  await recordConnectionLog(prisma, ep.id, {
    status: res.status === "processed" ? "ok" : "failed",
    error: res.error ?? null,
    payloadHash: sha256Hex(rawBody),
  });
  await prisma.webhookEndpoint.update({
    where: { id: ep.id },
    data: { lastReceivedAt: new Date() },
  });

  return NextResponse.json({
    tested: true,
    platform: ep.platform,
    label: ep.label,
    clientId: ep.clientId,
    inboundUrl: ep.inboundUrl,
    accepted: res.status !== "failed",
    status: res.status,
    webhookLogId: res.webhookLogId,
    events: res.events,
    payments: res.payments,
    leadIds: res.leadIds,
    error: res.error ?? null,
  });
}
