/**
 * POST /api/admin/creative-refresh — manually trigger creative media refresh.
 *
 * Body:
 *   { "clientId": "...", "adAccountId": "...", "adId": "..." }
 *
 * Fetches fresh creative media (thumbnail, video, external URL) from Meta's
 * Graph API and updates the Creative rows. If no adId is provided, refreshes
 * all creatives for the client/ad-account.
 *
 * Auth: owner or admin only.
 */
import { NextRequest, NextResponse } from "next/server";
import { gate, resolveClient } from "@/lib/api-utils";
import { prisma } from "@/lib/prisma";
import { fetchCreativeMedia, applyCreativeMedia, classifyCreative } from "@/lib/meta/creative-media";
import { auditAction } from "@/lib/security";
import { pullPhaseGapMs } from "@/lib/meta/pull";

export async function POST(req: NextRequest) {
  const g = await gate("admin_integrations");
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

  const adAccountId = typeof body.adAccountId === "string" ? body.adAccountId.trim() : "";
  const adId = typeof body.adId === "string" ? body.adId.trim() : "";

  if (!adAccountId) {
    return NextResponse.json({ error: "'adAccountId' is required" }, { status: 400 });
  }

  // Look up the ad account to get the token
  const adAccount = await prisma.adAccount.findFirst({
    where: { clientId, metaId: adAccountId },
    select: { id: true, metaId: true, accessToken: true },
  });

  if (!adAccount || !adAccount.accessToken) {
    return NextResponse.json({ error: "ad account not found or not connected" }, { status: 404 });
  }

  // Determine which ads to refresh
  let targetAds: { adMetaId: string; type: string; thumbnailUrl: string | null; url: string | null }[] = [];
  if (adId) {
    const ad = await prisma.ad.findFirst({
      where: { clientId, metaId: adId, adAccountId: adAccount.id },
      select: { metaId: true, type: true, thumbnailUrl: true, adDestinationUrl: true },
    });
    if (!ad) {
      return NextResponse.json({ error: "ad not found" }, { status: 404 });
    }
    targetAds = [{
      adMetaId: ad.metaId,
      type: ad.type,
      thumbnailUrl: ad.thumbnailUrl,
      url: ad.adDestinationUrl,
    }];
  } else {
    const rawAds = await prisma.ad.findMany({
      where: { clientId, adAccountId: adAccount.id },
      select: { metaId: true, type: true, thumbnailUrl: true, adDestinationUrl: true },
    });
    targetAds = rawAds.map((ad) => ({
      adMetaId: ad.metaId,
      type: ad.type,
      thumbnailUrl: ad.thumbnailUrl,
      url: ad.adDestinationUrl,
    }));
  }

  if (targetAds.length === 0) {
    return NextResponse.json({ error: "no ads found to refresh" }, { status: 404 });
  }

  // Fetch creative media for each ad
  const mediaMap = new Map<string, { thumbnailUrl?: string; videoUrl?: string; externalUrl?: string }>();
  const token = adAccount.accessToken;

  for (const ad of targetAds) {
    try {
      const media = await fetchCreativeMedia(adAccount.metaId, ad.adMetaId, token);
      mediaMap.set(ad.adMetaId, media);
    } catch {
      // Skip ads that fail to fetch; continue with the rest
    }
    await new Promise((r) => setTimeout(r, pullPhaseGapMs()));
  }

  // Persist to Creative table
  const { created, updated } = await applyCreativeMedia(prisma, targetAds, mediaMap);

  await auditAction(session, clientId, "edit_settings", "creative_refresh", undefined, {
    adAccountId,
    adId: adId || "all",
    refreshed: targetAds.length,
    created,
    updated,
  });

  return NextResponse.json({
    ok: true,
    clientId,
    adAccountId,
    refreshed: targetAds.length,
    created,
    updated,
    creatives: targetAds.map((ad) => {
      const media = mediaMap.get(ad.adMetaId);
      return {
        adId: ad.adMetaId,
        type: classifyCreative(media ?? {}),
        thumbnailUrl: media?.thumbnailUrl ?? ad.thumbnailUrl ?? null,
        externalUrl: media?.externalUrl ?? ad.url ?? null,
      };
    }),
  });
}
