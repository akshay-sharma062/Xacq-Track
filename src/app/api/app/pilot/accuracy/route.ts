/**
 * POST /api/app/pilot/accuracy — run pilot accuracy checks.
 *
 * Body (optional):
 *   { "clientId": "..." } — explicit client; resolves from session if omitted
 *
 * Returns revenue accuracy and spend accuracy for the resolved client.
 *
 * Auth: owner / admin / media_buyer.
 */
import { NextRequest, NextResponse } from "next/server";
import { gate, resolveClient } from "@/lib/api-utils";
import { revenueVsGateways, spendVsMeta } from "@/lib/pilot";
import { prisma } from "@/lib/prisma";
import { auditAction } from "@/lib/security";

export async function POST(req: NextRequest) {
  const g = await gate("view");
  if ("error" in g) {
    return NextResponse.json({ error: g.error }, { status: g.status });
  }
  const session = g.session;

  let clientId: string | undefined;
  try {
    const body = await req.json().catch(() => ({}));
    if (typeof body.clientId === "string" && body.clientId.trim()) {
      clientId = body.clientId.trim();
    }
  } catch {
    // body is optional
  }

  clientId = await resolveClient(session, clientId || undefined);
  if (!clientId) {
    return NextResponse.json({ error: "no client resolved" }, { status: 400 });
  }

  const [revenue, spend] = await Promise.all([
    revenueVsGateways(clientId),
    spendVsMeta(clientId),
  ]);

  const overall = Math.round((revenue.accuracy + spend.accuracy) / 2);

  // Audit log
  await auditAction(session, clientId, "view", "pilot_accuracy", undefined, {
    revenueAccuracy: revenue.accuracy,
    spendAccuracy: spend.accuracy,
    overall,
  });

  return NextResponse.json({
    clientId,
    revenue,
    spend,
    overall,
    checkedAt: new Date().toISOString(),
  });
}
