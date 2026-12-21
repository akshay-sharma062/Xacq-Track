/**
 * D-35 — Zoom webinars and attendance (admin API).
 *
 * GET /api/admin/websockets/[id]/webinars           — list webinars
 * GET /api/admin/websockets/[id]/webinars/[wid]     — get webinar detail + participants
 * GET /api/admin/websockets/[id]/webinars/[wid]/attendance — attendance summary
 * POST /api/admin/websockets/[id]/webinars/[wid]/reconcile — reconcile with Zoom API
 */

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { gate, resolveClientSet } from "@/lib/api-utils";
import {
  getIntegration,
  listWebinars,
  getWebinar,
  getAttendanceSummary,
  reconcileWebinarAttendance,
} from "@/lib/zoom-service";

// ---------------------------------------------------------------------------
// List webinars
// ---------------------------------------------------------------------------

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

  const webinars = await listWebinars(prisma, id, integration.clientId);
  return NextResponse.json({ webinars });
}
