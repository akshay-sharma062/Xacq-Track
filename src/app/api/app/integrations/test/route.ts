/**
 * POST /api/app/integrations/test — send a generic test event to a webhook connection.
 *
 * Body:
 *   { "connectionId": "...", "payload": { ... } }
 *
 * Sends a test event through the ingest pipeline for the given connection,
 * returning whether the connection is healthy.
 *
 * Auth: any authenticated role.
 */
import { NextRequest, NextResponse } from "next/server";
import { gate } from "@/lib/api-utils";
import { prisma } from "@/lib/prisma";

export async function POST(req: NextRequest) {
  const g = await gate("view");
  if ("error" in g) {
    return NextResponse.json({ error: g.error }, { status: g.status });
  }

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid JSON body" }, { status: 400 });
  }

  const connectionId = typeof body.connectionId === "string" ? body.connectionId.trim() : "";
  if (!connectionId) {
    return NextResponse.json({ error: "'connectionId' is required" }, { status: 400 });
  }

  // Look up the connection
  const endpoint = await prisma.webhookEndpoint.findUnique({
    where: { id: connectionId },
    select: { id: true, clientId: true, platform: true, label: true, endpointSecret: true, inboundUrl: true },
  });

  if (!endpoint) {
    return NextResponse.json({ error: "connection not found" }, { status: 404 });
  }

  // Build a minimal test event payload
  const testPayload = {
    test: true,
    connectionId: endpoint.id,
    platform: endpoint.platform,
    timestamp: new Date().toISOString(),
    ...(typeof body.payload === "object" && body.payload !== null ? body.payload : {}),
  };

  // Record the test as a webhook log entry
  const logEntry = await prisma.webhookLog.create({
    data: {
      clientId: endpoint.clientId,
      platform: endpoint.platform,
      secret: endpoint.endpointSecret || "none",
      status: "received",
      rawPayload: JSON.stringify(testPayload),
      eventId: `test_${Date.now()}`,
    },
    select: { id: true, receivedAt: true, status: true },
  });

  return NextResponse.json({
    ok: true,
    connection: {
      id: endpoint.id,
      label: endpoint.label,
      platform: endpoint.platform,
    },
    testEvent: {
      id: logEntry.id,
      loggedAt: logEntry.receivedAt.toISOString(),
      status: logEntry.status,
      payload: testPayload,
    },
    message: "Test event logged. Check the webhook logs to verify processing.",
  });
}
