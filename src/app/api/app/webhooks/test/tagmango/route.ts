/**
 * D-13 — test a specific platform webhook adapter (app-level, any authenticated
 * role). POSTs the platform's sample payload through the ingest pipeline.
 *
 *   POST /api/app/webhooks/test/tagmango?client=<clientId>
 *   Body: { rawBody?: string }  — optional override of the adapter's built-in sample.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { gate, resolveClientSet } from "@/lib/api-utils";
import { processInbound } from "@/lib/ingest";
import { tagmangoAdapter } from "@/lib/adapters/payments";

export async function POST(req: NextRequest) {
  const g = await gate("view");
  if ("error" in g) return NextResponse.json({ error: g.error }, { status: g.status });
  const s = g.session;

  const clientParam = req.nextUrl.searchParams.get("client") ?? "all";
  const clientSet = await resolveClientSet(s, clientParam);
  if (clientSet.length === 0) return NextResponse.json({ error: "no visible client" }, { status: 403 });

  const b = await req.json().catch(() => ({}));
  const rawBody = typeof b.rawBody === "string" ? b.rawBody : JSON.stringify(tagmangoAdapter.sample);

  const clientId = clientSet[0];
  const client = await prisma.client.findUnique({ where: { id: clientId } });
  if (!client) return NextResponse.json({ error: "client not found" }, { status: 404 });

  const res = await processInbound({
    prisma,
    clientId: client.id,
    platform: "tagmango",
    clientSecret: null,
    rawBody,
    headers: {},
  });

  const log = await prisma.webhookLog.create({
    data: {
      clientId: client.id,
      platform: "tagmango",
      secret: "none",
      status: res.status === "failed" ? "failed" : "received",
      rawPayload: rawBody,
      eventId: `test_tagmango_${Date.now()}`,
    },
    select: { id: true },
  });

  return NextResponse.json({
    tested: true,
    platform: "tagmango",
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
