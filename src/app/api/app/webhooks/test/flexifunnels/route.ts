/**
 * D-13 — test a specific platform webhook adapter (app-level, any authenticated
 * role). POSTs the platform's sample payload through the ingest pipeline.
 *
 *   POST /api/app/webhooks/test/flexifunnels?client=<clientId>
 *   Body: { rawBody?: string }  — optional override of the adapter's built-in sample.
 *
 * Returns the ingest result (events, payments, leadIds, error) so the PO
 * can verify the adapter parses correctly for this client.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { gate, resolveClientSet } from "@/lib/api-utils";
import { processInbound } from "@/lib/ingest";
import { sha256Hex, recordConnectionLog } from "@/lib/integrations";
import { flexifunnelsAdapter } from "@/lib/adapters/payments";

export async function POST(req: NextRequest) {
  const g = await gate("view");
  if ("error" in g) return NextResponse.json({ error: g.error }, { status: g.status });
  const s = g.session;

  const clientParam = req.nextUrl.searchParams.get("client") ?? "all";
  const clientSet = await resolveClientSet(s, clientParam);
  if (clientSet.length === 0) return NextResponse.json({ error: "no visible client" }, { status: 403 });

  const b = await req.json().catch(() => ({}));
  const rawBody = typeof b.rawBody === "string" ? b.rawBody : JSON.stringify(flexifunnelsAdapter.sample);

  // Use the first visible client for adapter testing.
  const clientId = clientSet[0];
  const client = await prisma.client.findUnique({ where: { id: clientId } });
  if (!client) return NextResponse.json({ error: "client not found" }, { status: 404 });

  // Run through the real ingest pipeline (no secret for unsigned platforms).
  const res = await processInbound({
    prisma,
    clientId: client.id,
    platform: "flexifunnels",
    clientSecret: null,
    rawBody,
    headers: {},
  });

  // Record a webhook log entry for the test.
  const log = await prisma.webhookLog.create({
    data: {
      clientId: client.id,
      platform: "flexifunnels",
      secret: "none",
      status: res.status === "failed" ? "failed" : "received",
      rawPayload: rawBody,
      eventId: `test_flexifunnels_${Date.now()}`,
    },
    select: { id: true },
  });

  return NextResponse.json({
    tested: true,
    platform: "flexifunnels",
    clientId: client.id,
    accepted: res.status !== "failed",
    status: res.status,
    webhookLogId: log.id,
    events: res.events,
    payments: res.payments,
    leadIds: res.leadIds,
    error: res.error ?? null,
  });
}
