/**
 * D-35 — WebSocket Integration management (admin API).
 *
 * GET  /api/admin/websockets — list integrations
 * POST /api/admin/websockets — create integration
 */

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { gate, resolveClientSet } from "@/lib/api-utils";
import {
  listIntegrations,
  getIntegration,
  createIntegration,
} from "@/lib/zoom-service";

export async function GET(req: NextRequest) {
  const g = await gate("admin_websocket");
  if ("error" in g) return NextResponse.json({ error: g.error }, { status: g.status });
  const s = g.session;

  const clientIds = await resolveClientSet(s);
  if (clientIds.length === 0) {
    return NextResponse.json({ integrations: [] });
  }

  const integrations = await listIntegrations(prisma, { clientIds });

  return NextResponse.json({ integrations });
}

export async function POST(req: NextRequest) {
  const g = await gate("admin_websocket");
  if ("error" in g) return NextResponse.json({ error: g.error }, { status: g.status });
  const s = g.session;

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid JSON" }, { status: 400 });
  }

  const { clientId, name, platform, accountId, clientIdCred, clientSecretCred, accountIdCred } = body;

  if (!clientId || !name || !platform) {
    return NextResponse.json(
      { error: "clientId, name, and platform are required" },
      { status: 400 }
    );
  }

  const visible = await resolveClientSet(s);
  if (!visible.includes(clientId)) {
    return NextResponse.json({ error: "client not visible" }, { status: 403 });
  }

  if (!["zoom"].includes(platform)) {
    return NextResponse.json({ error: `unsupported platform: ${platform}` }, { status: 400 });
  }

  // Validate credentials for Zoom
  if (platform === "zoom") {
    if (!clientIdCred && !clientSecretCred && !accountIdCred) {
      return NextResponse.json(
        { error: "Zoom requires clientId, clientSecret, and accountId credentials" },
        { status: 400 }
      );
    }
  }

  const integration = await createIntegration(prisma, {
    clientId: clientId as string,
    name: name as string,
    platform: platform as string,
    accountId: accountId as string | undefined,
    clientIdCred: clientIdCred as string | undefined,
    clientSecretCred: clientSecretCred as string | undefined,
    accountIdCred: accountIdCred as string | undefined,
  });

  return NextResponse.json({ integration }, { status: 201 });
}
