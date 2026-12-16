/**
 * POST /api/admin/client-logins/ad-accounts — add an ad account to a client.
 *
 * A client can run ads on several Meta ad accounts. Until a client has 2+
 * ad accounts on record, the per-login ad-account selector shows just one.
 * This endpoint lets an admin register a second (or more) ad account under a
 * client, so it (a) shows up in the selector and (b) a later Meta pull
 * against the same metaId merges into it (the pull keys on metaId).
 *
 * Body:
 *   {
 *     clientId: string,  // required — which client the account belongs to
 *     metaId: string,    // required — the Meta ad account id ("act_…"), unique
 *     name?: string,     // optional display name (defaults to a slug of metaId)
 *     currency?: string  // optional, defaults "INR"
 *   }
 *
 * Auth: owner or admin only (gate "edit_settings").
 */
import { NextRequest, NextResponse } from "next/server";
import { gate } from "@/lib/api-utils";
import { prisma } from "@/lib/prisma";
import { auditAction } from "@/lib/security";

function slug(metaId: string): string {
  const cleaned = metaId.replace(/^act_/i, "").replace(/[^a-z0-9]+/gi, " ").trim();
  const words = cleaned.split(" ").filter(Boolean);
  const initial = words[0]?.[0]?.toUpperCase() ?? "";
  const rest = words.slice(1).map((w) => w[0]?.toUpperCase() + w.slice(1)).join("");
  return initial ? `${initial}${rest}` : "Ad account";
}

export async function POST(req: NextRequest) {
  const g = await gate("edit_settings");
  if ("error" in g) return NextResponse.json({ error: g.error }, { status: g.status });
  const session = g.session;

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid JSON body" }, { status: 400 });
  }

  const clientId = typeof body.clientId === "string" ? body.clientId.trim() : "";
  const metaId = typeof body.metaId === "string" ? body.metaId.trim() : "";
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const currency =
    typeof body.currency === "string" && body.currency.trim()
      ? body.currency.trim().toUpperCase()
      : "INR";

  if (!clientId) return NextResponse.json({ error: "clientId is required" }, { status: 400 });
  if (!metaId) return NextResponse.json({ error: "metaId (Meta ad account id) is required" }, { status: 400 });

  // The client must exist and be in this admin's workspace.
  const client = await prisma.client.findFirst({
    where: { id: clientId, workspaceId: session.workspaceId },
    select: { id: true, name: true },
  });
  if (!client) {
    return NextResponse.json({ error: "unknown client or not in your workspace" }, { status: 404 });
  }

  // metaId is unique across the whole system. If it's already taken — by this
  // client or another — say so rather than create a duplicate.
  const existing = await prisma.adAccount.findUnique({
    where: { metaId },
    select: { metaId: true, clientId: true, name: true },
  });
  if (existing) {
    if (existing.clientId === clientId) {
      return NextResponse.json(
        { error: `ad account ${metaId} is already linked to ${client.name}` },
        { status: 409 },
      );
    }
    return NextResponse.json(
      { error: `ad account ${metaId} is already linked to a different client` },
      { status: 409 },
    );
  }

  const displayName = name || slug(metaId);
  const account = await prisma.adAccount.create({
    data: {
      metaId,
      clientId,
      name: displayName,
      displayOwnerName: displayName,
      currency,
      status: "ACTIVE",
    },
  });

  await auditAction(session, clientId, "add_client_ad_account", "adAccount", account.id, {
    metaId,
    name: displayName,
    clientName: client.name,
  });

  return NextResponse.json({
    ok: true,
    adAccount: {
      id: account.id,
      metaId: account.metaId,
      name: account.name,
      currency: account.currency,
      status: account.status,
    },
  });
}
