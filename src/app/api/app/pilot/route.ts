/**
 * GET /api/app/pilot — pilot gate status for a client.
 *
 * Query params:
 *   client  — client id (required; resolves from session if omitted)
 *
 * Returns gate state, revenue accuracy, spend accuracy, CAPI quality,
 * weekly timing, and ad-URL health in a single response.
 *
 * Auth: owner / admin / media_buyer (gated by view_phone for financials).
 */
import { NextRequest, NextResponse } from "next/server";
import {
  runGates,
  revenueVsGateways,
  spendVsMeta,
  capiQuality,
  weeklyTiming,
  checkAdUrl,
} from "@/lib/pilot";
import { gate } from "@/lib/api-utils";
import { resolveClient } from "@/lib/api-utils";
import { prisma } from "@/lib/prisma";

export async function GET(req: NextRequest) {
  const g = await gate("view");
  if ("error" in g) {
    return NextResponse.json({ error: g.error }, { status: g.status });
  }
  const session = g.session;

  const sp = new URL(req.url).searchParams;
  const requestedClient = sp.get("client") || "";
  const clientId = await resolveClient(session, requestedClient || undefined);
  if (!clientId) {
    return NextResponse.json({ error: "no client resolved" }, { status: 400 });
  }

  // Gather pilot data in parallel where possible.
  const [gates, revenue, spend, capi, weekly, ads] = await Promise.all([
    runGates(clientId),
    revenueVsGateways(clientId),
    spendVsMeta(clientId),
    capiQuality(clientId),
    weeklyTiming(clientId),
    prisma.ad.findMany({
      where: { clientId, status: "ACTIVE" },
      select: { metaId: true, name: true, adDestinationUrl: true },
    }),
  ]);

  // Validate ad URLs.
  const adUrlChecks = ads.map((ad) => ({
    adId: ad.metaId,
    adName: ad.name,
    ...checkAdUrl({ destinationUrl: ad.adDestinationUrl ?? undefined, id: ad.metaId }),
  }));

  const brokenAdCount = adUrlChecks.filter((c) => !c.valid).length;

  return NextResponse.json({
    clientId,
    gates,
    revenueAccuracy: revenue,
    spendAccuracy: spend,
    capiQuality: capi,
    weeklyTiming: {
      lastSent: weekly.lastSent?.toISOString() ?? null,
      nextScheduled: weekly.nextScheduled.toISOString(),
      recipients: weekly.recipients,
    },
    adUrlHealth: {
      total: adUrlChecks.length,
      broken: brokenAdCount,
      checks: adUrlChecks,
    },
  });
}
