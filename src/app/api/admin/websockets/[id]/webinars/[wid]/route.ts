/**
 * D-35 — Webinar detail + participants (admin API).
 *
 * GET /api/admin/websockets/[id]/webinars/[wid] — get webinar + participants
 */

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { gate, resolveClientSet } from "@/lib/api-utils";
import { getIntegration, getWebinar } from "@/lib/zoom-service";

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string; wid: string }> }
) {
  const g = await gate("admin_websocket");
  if ("error" in g) return NextResponse.json({ error: g.error }, { status: g.status });
  const s = g.session;

  const { id, wid } = await params;
  const integration = await getIntegration(prisma, id);

  if (!integration) {
    return NextResponse.json({ error: "Integration not found" }, { status: 404 });
  }

  const visible = await resolveClientSet(s);
  if (!visible.includes(integration.clientId)) {
    return NextResponse.json({ error: "Not authorized" }, { status: 403 });
  }

  const webinar = await getWebinar(prisma, wid);
  if (!webinar || webinar.integrationId !== id) {
    return NextResponse.json({ error: "Webinar not found" }, { status: 404 });
  }

  return NextResponse.json({ webinar });
}
