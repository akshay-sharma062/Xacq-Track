/**
 * POST /api/app/webhooks/reprocess — re-process a failed webhook event.
 *
 * Body:
 *   { "connectionId": "...", "eventId": "..." }
 *
 * Re-runs the full ingest pipeline for the specified failed WebhookLog row.
 *
 * Auth: owner / admin only.
 */
import { NextRequest, NextResponse } from "next/server";
import { gate, resolveClientSet } from "@/lib/api-utils";
import { prisma } from "@/lib/prisma";
import { reprocess } from "@/lib/integrations";
import { auditAction } from "@/lib/security";

export async function POST(req: NextRequest) {
  const g = await gate("admin_integrations");
  if ("error" in g) {
    return NextResponse.json({ error: g.error }, { status: g.status });
  }
  const session = g.session;

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid JSON body" }, { status: 400 });
  }

  const connectionId = typeof body.connectionId === "string" ? body.connectionId.trim() : "";
  const eventId = typeof body.eventId === "string" ? body.eventId.trim() : "";

  if (!connectionId) {
    return NextResponse.json({ error: "'connectionId' is required" }, { status: 400 });
  }
  if (!eventId) {
    return NextResponse.json({ error: "'eventId' is required" }, { status: 400 });
  }

  // Verify the connection belongs to a visible client
  const endpoint = await prisma.webhookEndpoint.findUnique({
    where: { id: connectionId },
    select: { id: true, clientId: true, platform: true },
  });

  if (!endpoint) {
    return NextResponse.json({ error: "connection not found" }, { status: 404 });
  }

  const clientSet = await resolveClientSet(session, "all");
  if (endpoint.clientId && !clientSet.includes(endpoint.clientId)) {
    return NextResponse.json({ error: "connection not visible to this user" }, { status: 403 });
  }

  // Fetch the log entry for audit + client resolution
  const logEntry = await prisma.webhookLog.findFirst({
    where: { id: eventId, platform: endpoint.platform },
    select: { id: true, clientId: true, retryCount: true },
  });

  if (!logEntry) {
    return NextResponse.json({ error: "event not found" }, { status: 404 });
  }

  // Run the reprocess
  const result = await reprocess(prisma, connectionId, eventId);

  if (result.success) {
    await auditAction(session, logEntry.clientId, "edit", "webhook_reprocess", eventId, {
      connectionId,
      platform: endpoint.platform,
    });

    return NextResponse.json({
      ok: true,
      eventId,
      connectionId,
      status: "reprocessed",
    });
  }

  return NextResponse.json(
    { error: result.error ?? "reprocess failed" },
    { status: 422 }
  );
}
