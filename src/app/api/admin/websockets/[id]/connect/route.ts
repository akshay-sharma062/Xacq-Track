/**
 * D-35 — WebSocket Integration connect/disconnect (admin API).
 *
 * POST /api/admin/websockets/[id]/connect   — start WebSocket connection
 * POST /api/admin/websockets/[id]/disconnect — stop WebSocket connection
 */

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { gate, resolveClientSet } from "@/lib/api-utils";
import { getIntegration } from "@/lib/zoom-service";
import { ZoomWebSocketManager, getManager, removeManager, setManager } from "@/lib/zoom-adapter";

export async function POST(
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

  const body = await req.json().catch(() => ({})) as Record<string, string>;
  const action = body.action || "";

  if (action === "disconnect") {
    removeManager(id);
    return NextResponse.json({ ok: true, status: "disconnected" });
  }

  if (action === "connect") {
    if (!integration.clientIdCred || !integration.clientSecretCred) {
      return NextResponse.json(
        { error: "Missing credentials: clientId and clientSecret required" },
        { status: 400 }
      );
    }

    // Tear down any previous manager so two clients never fight over the
    // same Zoom subscription slot.
    removeManager(id);

    const manager = new ZoomWebSocketManager(integration, prisma);
    // Register it in the shared registry so a later connect/disconnect (or
    // an HMR reload) can find and clean it up — otherwise it leaks and
    // keeps auto-reconnecting in the background ("Connected in another place").
    setManager(id, manager);

    manager.onStatusChange((status) => {
      console.log(`[WS ${id}] status: ${status}`);
    });

    manager.onEvent((eventType, payload) => {
      console.log(`[WS ${id}] event: ${eventType}`);
    });

    manager.connect().then((result) => {
      if (!result.ok) {
        console.error(`[WS ${id}] connect failed: ${result.error}`);
      }
    }).catch((err) => {
      console.error(`[WS ${id}] connect error:`, err);
    });

    return NextResponse.json({ ok: true, status: "connecting", message: "Connection initiated. Check event logs for status." });
  }

  return NextResponse.json(
    { error: "action must be 'connect' or 'disconnect'" },
    { status: 400 }
  );
}
