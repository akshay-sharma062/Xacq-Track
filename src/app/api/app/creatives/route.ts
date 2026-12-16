import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { currentUser, visibleClients, visibleAdAccountIds } from "@/lib/session";

export async function GET(req: NextRequest) {
  const session = await currentUser();
  if (!session) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const { searchParams } = req.nextUrl;
  const clientId = searchParams.get("clientId");
  const adAccountId = searchParams.get("adAccountId");

  // Scope to visible clients + visible ad accounts. A client login scoped to a
  // single client AND (optionally) a subset of that client's ad accounts sees
  // only the matching ads here.
  const visible = await visibleClients(session);
  const visibleAdAccounts = await visibleAdAccountIds(session);

  // Ad-account options for the toolbar dropdown: every ad account in this
  // user's visible scope (narrowed to the selected client when one is set).
  const adAccounts = await prisma.adAccount.findMany({
    where: {
      id: { in: visibleAdAccounts },
      ...(clientId ? { clientId } : {}),
    },
    select: { id: true, metaId: true, name: true, currency: true, clientId: true },
    orderBy: { name: "asc" },
  });

  // The dropdown sends an ad-account META id; the Ad model keys on the Prisma
  // CUID, so resolve metaId -> cuid within the visible set only.
  const metaIdToCuid = new Map(adAccounts.map((a) => [a.metaId, a.id]));

  const adWhere: Record<string, unknown> = {
    clientId: { in: visible },
    adAccountId: { in: visibleAdAccounts },
  };
  if (clientId) adWhere.clientId = clientId;
  // Optional view filter: narrow to a single ad account. The meta id must
  // resolve to one of this user's visible accounts; an unknown/foreign id
  // filters to an EMPTY set (never widens scope, never leaks a sibling's
  // account). A client login that was granted only some of a client's
  // ad accounts therefore can't probe for the ones they weren't given.
  if (adAccountId) {
    const cuid = metaIdToCuid.get(adAccountId);
    adWhere.adAccountId = cuid ?? { in: [] };
  }

  try {
    const [ads, campaigns, clients] = await Promise.all([
      prisma.ad.findMany({
        where: adWhere,
        include: {
          creatives: true,
          adSet: {
            select: {
              metaId: true,
              name: true,
              campaign: { select: { metaId: true, name: true } },
            },
          },
          adAccount: { select: { metaId: true, name: true, currency: true } },
          spend: {
            orderBy: { day: "desc" },
            take: 1,
          },
        },
        orderBy: { metaId: "asc" },
      }),
      prisma.adCampaign.findMany({
        where: clientId ? { clientId } : { clientId: { in: visible } },
        select: { metaId: true, name: true },
        orderBy: { name: "asc" },
      }),
      prisma.client.findMany({
        where: { id: { in: visible } },
        select: { id: true, name: true },
        orderBy: { name: "asc" },
      }),
    ]);

    // Group creatives with their ad's campaign/adset info + spend metrics
    type CreativeCell = {
      id: string;
      type: string;
      thumbnailUrl: string | null;
      url: string | null;
      videoUrl: string | null;
      videoId: string | null;
      headline: string | null;
      primaryText: string | null;
      ctaType: string | null;
      lastPulledAt: Date | null;
    };
    type CreativeRow = {
      adMetaId: string;
      adName: string;
      adStatus: string;
      adDestinationUrl: string | null;
      campaignMetaId: string | null;
      campaignName: string | null;
      adSetMetaId: string | null;
      adSetName: string | null;
      adAccountMetaId: string | null;
      adAccountName: string | null;
      currency: string | null;
      creative: CreativeCell | null;
      spend: unknown;
    };

    const creatives: CreativeRow[] = [];
    for (const ad of ads) {
      const latestSpend = ad.spend[0];
      const campaign = ad.adSet?.campaign;
      const base = {
        adMetaId: ad.metaId,
        adName: ad.name,
        adStatus: ad.status,
        adDestinationUrl: ad.adDestinationUrl,
        campaignMetaId: campaign?.metaId ?? null,
        campaignName: campaign?.name ?? null,
        adSetMetaId: ad.adSet?.metaId,
        adSetName: ad.adSet?.name,
        adAccountMetaId: ad.adAccount?.metaId,
        adAccountName: ad.adAccount?.name,
        currency: ad.adAccount?.currency,
      };

      const spendCell = latestSpend ?? null;

      if (ad.creatives.length === 0) {
        creatives.push({ ...base, creative: null, spend: spendCell });
        continue;
      }

      for (const creative of ad.creatives) {
        creatives.push({
          ...base,
          creative: {
            id: creative.id,
            type: creative.type,
            thumbnailUrl: creative.thumbnailUrl,
            url: creative.url,
            videoUrl: creative.videoUrl,
            videoId: creative.videoId,
            headline: creative.headline,
            primaryText: creative.primaryText,
            ctaType: creative.ctaType,
            lastPulledAt: creative.lastPulledAt,
          },
          spend: spendCell,
        });
      }
    }

    return NextResponse.json({ creatives, campaigns, clients, adAccounts });
  } catch (err) {
    console.error("[creatives API] error:", err);
    return NextResponse.json(
      { error: "failed to load creatives", detail: String(err) },
      { status: 500 }
    );
  }
}
