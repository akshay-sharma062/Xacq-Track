/**
 * D-35 — Single WebSocket Integration (admin API).
 *
 * GET    /api/admin/websockets/[id] — get integration
 * PATCH  /api/admin/websockets/[id] — update integration
 * DELETE /api/admin/websockets/[id] — delete integration
 */

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { gate, resolveClientSet } from "@/lib/api-utils";
import { getIntegration, updateIntegration, deleteIntegration } from "@/lib/zoom-service";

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

  return NextResponse.json({ integration });
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const g = await gate("admin_websocket");
  if ("error" in g) return NextResponse.json({ error: g.error }, { status: g.status });
  const s = g.session;

  const { id } = await params;

  const existing = await getIntegration(prisma, id);
  if (!existing) {
    return NextResponse.json({ error: "Integration not found" }, { status: 404 });
  }

  const visible = await resolveClientSet(s);
  if (!visible.includes(existing.clientId)) {
    return NextResponse.json({ error: "Not authorized" }, { status: 403 });
  }

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid JSON" }, { status: 400 });
  }

  // Never allow credentials to be nulled out accidentally
  const input: Parameters<typeof updateIntegration>[1] = {};
  if (body.name !== undefined) input.name = body.name as string;
  if (body.accountId !== undefined) input.accountId = body.accountId as string;
  if (body.clientIdCred !== undefined) input.clientIdCred = body.clientIdCred as string;
  if (body.clientSecretCred !== undefined) input.clientSecretCred = body.clientSecretCred as string;
  if (body.accountIdCred !== undefined) input.accountIdCred = body.accountIdCred as string;

  const updated = await updateIntegration(prisma, id, input);
  return NextResponse.json({ integration: updated });
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const g = await gate("admin_websocket");
  if ("error" in g) return NextResponse.json({ error: g.error }, { status: g.status });
  const s = g.session;

  const { id } = await params;

  const existing = await getIntegration(prisma, id);
  if (!existing) {
    return NextResponse.json({ error: "Integration not found" }, { status: 404 });
  }

  const visible = await resolveClientSet(s);
  if (!visible.includes(existing.clientId)) {
    return NextResponse.json({ error: "Not authorized" }, { status: 403 });
  }

  const ok = await deleteIntegration(prisma, id);
  return NextResponse.json({ deleted: ok });
}
