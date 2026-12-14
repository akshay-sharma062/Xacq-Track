/**
 * D-13 — inbound webhook feed + re-process (admin-only).
 *
 *   GET  /api/admin/webhooks/inbound
 *     Query: ?clientId=&platform=&status=&search=&dateFrom=&dateTo=&page=&limit=
 *     Returns { rows, total, page, pages } — every WebhookLog row the caller
 *     can see, with the client name attached.
 *
 *   POST /api/admin/webhooks/inbound/reprocess
 *     Body: { connectionId, eventId }
 *     Re-runs the full ingest pipeline for that failed WebhookLog row.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { gate, resolveClientSet } from "@/lib/api-utils";
import { pipelineStatus, listInbound, reprocess } from "@/lib/integrations";

export async function GET(req: NextRequest) {
  const g = await gate("admin_integrations");
  if ("error" in g) return NextResponse.json({ error: g.error }, { status: g.status });
  const s = g.session;

  const q = req.nextUrl.searchParams;
  const clientParam = q.get("clientId") ?? "all";
  const clientSet = await resolveClientSet(s, clientParam);
  if (clientSet.length === 0) return NextResponse.json({ error: "no visible client" }, { status: 403 });

  // If a specific clientId was requested but isn't visible, reject.
  const requestedClient = q.get("clientId");
  if (requestedClient && requestedClient !== "all" && !clientSet.includes(requestedClient)) {
    return NextResponse.json({ error: "client not visible" }, { status: 403 });
  }

  // If "all", leave the clientId filter unset (listInbound will not filter).
  const filters = {
    clientId: requestedClient && requestedClient !== "all" ? requestedClient : undefined,
    platform: q.get("platform") || undefined,
    status: q.get("status") || undefined,
    search: q.get("search") || undefined,
    dateFrom: q.get("dateFrom") || undefined,
    dateTo: q.get("dateTo") || undefined,
    page: q.get("page") ? parseInt(q.get("page")!, 10) : undefined,
    limit: q.get("limit") ? parseInt(q.get("limit")!, 10) : undefined,
  };

  const result = await listInbound(prisma, filters);
  return NextResponse.json(result);
}

export async function POST(req: NextRequest) {
  const g = await gate("admin_integrations");
  if ("error" in g) return NextResponse.json({ error: g.error }, { status: g.status });

  const b = await req.json().catch(() => ({}));
  const connectionId = typeof b.connectionId === "string" ? b.connectionId.trim() : "";
  const eventId = typeof b.eventId === "string" ? b.eventId.trim() : "";

  if (!connectionId || !eventId) {
    return NextResponse.json(
      { error: "'connectionId' and 'eventId' are required" },
      { status: 400 }
    );
  }

  const result = await reprocess(prisma, connectionId, eventId);
  if (!result.success) {
    return NextResponse.json({ error: result.error ?? "reprocess failed" }, { status: 422 });
  }

  return NextResponse.json({ success: true });
}