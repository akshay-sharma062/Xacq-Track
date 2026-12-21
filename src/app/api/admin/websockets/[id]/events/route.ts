/**
 * D-35 — WebSocket event logs (admin API).
 *
 * GET /api/admin/websockets/[id]/events — get event logs for an integration
 */

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { gate, resolveClientSet } from "@/lib/api-utils";
import { getIntegration, getEventLogs } from "@/lib/zoom-service";

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const g = await gate("admin_websocket");
  if ("error" in g) return NextResponse.json({ error: g.error }, { status: g.status });
  const s = g.session;

  const { id } = await params;
  const integration = await getIntegration(prisma, id);

  if (!integration) {
    return NextResponse.json({ error: "Integration not found" }, { status: 404 });
  }

  const visible = await resolveClientSet(s);
  if (!visible.includes(integration.clientId)) {
    return NextResponse.json({ error: "Not authorized" }, { status: 403 });
  }

  const url = new URL(req.url);
  const limit = Math.min(parseInt(url.searchParams.get("limit") || "50", 10), 200);

  const events = await getEventLogs(prisma, id, limit);
  return NextResponse.json({ events });
}
