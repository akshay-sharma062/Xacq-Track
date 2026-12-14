/**
 * POST /api/admin/settings — update workspace settings.
 *
 * Body (any subset):
 *   {
 *     "attributionModel": "last_paid_click" | "first_click" | "linear" | "lead_source",
 *     "attributionWindowDays": 7 | 14 | 30 | 60,
 *     "capiConfig": { "eventType": "default", ... },
 *     "creativeRefresh": { "intervalDays": 7, ... },
 *     "settings": { "<key>": "<value>", ... }  — arbitrary workspace settings
 *   }
 *
 * Updates are applied to all visible clients (or a specific clientId).
 *
 * Auth: owner or admin only.
 */
import { NextRequest, NextResponse } from "next/server";
import { gate, resolveClient } from "@/lib/api-utils";
import { prisma } from "@/lib/prisma";
import { auditAction } from "@/lib/security";

const VALID_ATTRIBUTION_MODELS = ["last_paid_click", "first_click", "linear", "lead_source"];
const VALID_WINDOW_DAYS = [7, 14, 30, 60];

export async function POST(req: NextRequest) {
  const g = await gate("edit_settings");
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

  const requestedClient = typeof body.clientId === "string" ? body.clientId.trim() : "";
  const clientId = await resolveClient(session, requestedClient || undefined);
  if (!clientId) {
    return NextResponse.json({ error: "no client resolved" }, { status: 400 });
  }

  const updates: Record<string, unknown> = {};
  const workspaceSettings: Record<string, string> = {};

  // --- Attribution model ---
  if (typeof body.attributionModel === "string" && VALID_ATTRIBUTION_MODELS.includes(body.attributionModel)) {
    updates.attributionModel = body.attributionModel;
  } else if (body.attributionModel !== undefined) {
    return NextResponse.json(
      { error: `invalid attributionModel — must be one of: ${VALID_ATTRIBUTION_MODELS.join(", ")}` },
      { status: 400 }
    );
  }

  // --- Attribution window ---
  if (typeof body.attributionWindowDays === "number" && VALID_WINDOW_DAYS.includes(body.attributionWindowDays)) {
    updates.attributionWindowDays = body.attributionWindowDays;
  } else if (body.attributionWindowDays !== undefined) {
    return NextResponse.json(
      { error: `invalid attributionWindowDays — must be one of: ${VALID_WINDOW_DAYS.join(", ")}` },
      { status: 400 }
    );
  }

  // --- CAPI config ---
  if (body.capiConfig !== undefined && typeof body.capiConfig === "object" && body.capiConfig !== null) {
    const capiConfig = body.capiConfig as Record<string, unknown>;
    if (typeof capiConfig.eventType === "string") {
      workspaceSettings["capi_event_type"] = capiConfig.eventType;
    }
    if (typeof capiConfig.testEventCode === "string") {
      workspaceSettings["capi_test_code"] = capiConfig.testEventCode;
    }
  }

  // --- Creative refresh config ---
  if (body.creativeRefresh !== undefined && typeof body.creativeRefresh === "object" && body.creativeRefresh !== null) {
    const cr = body.creativeRefresh as Record<string, unknown>;
    if (typeof cr.intervalDays === "number" && cr.intervalDays > 0) {
      workspaceSettings["creative_refresh_interval_days"] = String(cr.intervalDays);
    }
  }

  // --- Arbitrary workspace settings ---
  if (body.settings !== undefined && typeof body.settings === "object" && body.settings !== null) {
    const raw = body.settings as Record<string, unknown>;
    for (const [key, value] of Object.entries(raw)) {
      if (typeof key === "string" && typeof value === "string") {
        workspaceSettings[key] = value;
      }
    }
  }

  // Apply client-level updates
  if (Object.keys(updates).length > 0) {
    await prisma.client.update({
      where: { id: clientId },
      data: updates,
    });
  }

  // Apply workspace-level settings (upsert each key)
  const workspace = await prisma.client.findUnique({
    where: { id: clientId },
    select: { workspaceId: true },
  });

  if (workspace && Object.keys(workspaceSettings).length > 0) {
    for (const [key, value] of Object.entries(workspaceSettings)) {
      await prisma.workspaceSetting.upsert({
        where: { key }, // WorkspaceSetting has @@unique on key
        update: { value },
        create: { workspaceId: workspace.workspaceId, key, value },
      });
    }
  }

  await auditAction(session, clientId, "edit_settings", "workspace_settings", undefined, {
    clientUpdates: Object.keys(updates),
    workspaceSettings: Object.keys(workspaceSettings),
  });

  return NextResponse.json({
    ok: true,
    clientId,
    applied: {
      client: updates,
      workspace: workspaceSettings,
    },
  });
}
