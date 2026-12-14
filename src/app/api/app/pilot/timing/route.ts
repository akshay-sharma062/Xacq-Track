/**
 * POST /api/app/pilot/timing — update weekly report timing config.
 *
 * Body:
 *   { "clientId": "...", "dayOfWeek": 1-7, "hour": 0-23, "recipients": ["email", ...] }
 *
 * Stores the config in the ReportConfig row with key="weekly" for the client.
 *
 * Auth: owner / admin.
 */
import { NextRequest, NextResponse } from "next/server";
import { gate, resolveClient } from "@/lib/api-utils";
import { prisma } from "@/lib/prisma";
import { auditAction } from "@/lib/security";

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

  // Validate inputs
  const dayOfWeek = typeof body.dayOfWeek === "number" ? body.dayOfWeek : null;
  const hour = typeof body.hour === "number" ? body.hour : null;
  const recipients = Array.isArray(body.recipients)
    ? body.recipients.filter((r: unknown): r is string => typeof r === "string")
    : null;

  if (dayOfWeek !== null && (dayOfWeek < 1 || dayOfWeek > 7)) {
    return NextResponse.json({ error: "dayOfWeek must be 1-7 (Mon=1, Sun=7)" }, { status: 400 });
  }
  if (hour !== null && (hour < 0 || hour > 23)) {
    return NextResponse.json({ error: "hour must be 0-23" }, { status: 400 });
  }

  // Find existing weekly config row
  const existing = await prisma.reportConfig.findFirst({
    where: { clientId, key: "weekly" },
    select: { id: true, value: true },
  });

  // Merge with existing config
  let config: Record<string, unknown> = { recipients: [] };
  if (existing) {
    try {
      config = { ...JSON.parse(existing.value) };
    } catch {
      // overwrite with defaults
    }
  }

  if (dayOfWeek !== null) config.dayOfWeek = dayOfWeek;
  if (hour !== null) config.hour = hour;
  if (recipients !== null) config.recipients = recipients;

  const configValue = JSON.stringify(config);

  if (existing) {
    await prisma.reportConfig.update({
      where: { id: existing.id },
      data: { value: configValue },
    });
  } else {
    await prisma.reportConfig.create({
      data: { clientId, key: "weekly", value: configValue },
    });
  }

  await auditAction(session, clientId, "edit_settings", "weekly_timing", undefined, {
    dayOfWeek,
    hour,
    recipients: recipients?.length ?? 0,
  });

  return NextResponse.json({
    ok: true,
    clientId,
    config: {
      dayOfWeek: (config.dayOfWeek as number) ?? 1,
      hour: (config.hour as number) ?? 9,
      recipients: (config.recipients as string[]) ?? [],
    },
  });
}
