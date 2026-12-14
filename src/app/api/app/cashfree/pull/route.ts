/**
 * POST /api/app/cashfree/pull — trigger Cashfree reconciliation pull.
 *
 * Authenticated admin action. Accepts optional body:
 *   { "clientId": "..." } — explicit client for unmatched payment minting
 *
 * Runs the /recon pull, matches payments to existing leads, mints new leads
 * for unmatched successful payments.
 */
import { NextRequest, NextResponse } from "next/server";
import { runCashfreePull } from "@/lib/cashfree-recon";
import { gate } from "@/lib/api-utils";
import { auditAction } from "@/lib/security";
import { prisma } from "@/lib/prisma";

export async function POST(req: NextRequest) {
  const g = await gate("admin_integrations");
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

  if (!clientId) {
    // Resolve the Cashfree default client from settings
    clientId = await resolveDefaultClient(prisma);
  }

  const result = await runCashfreePull(prisma, clientId);

  // Audit log
  if (clientId) {
    await auditAction(session, clientId, "pull", "cashfree_recon", undefined, {
      pulled: result.pulled,
      matched: result.matched,
      minted: result.minted,
      skipped: result.skipped,
    });
  }

  return NextResponse.json({
    ok: true,
    ...result,
    clientId: clientId || null,
  });
}

async function resolveDefaultClient(prisma: PrismaClient): Promise<string | undefined> {
  try {
    const { resolvePullClient } = await import("@/lib/cashfree-recon");
    return await resolvePullClient(prisma);
  } catch {
    return undefined;
  }
}
