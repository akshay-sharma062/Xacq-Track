/**
 * D-13 — revoke an API key (app-level: any role that can view integrations).
 *
 * POST /api/app/keys/revoke
 * Body: { id: "<keyId>" }
 *
 * Stamps revokedAt; idempotent (already revoked or unknown → { revoked: false }).
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { gate } from "@/lib/api-utils";
import { revokeApiKey } from "@/lib/integrations";

export async function POST(req: NextRequest) {
  const g = await gate("view");
  if ("error" in g) return NextResponse.json({ error: g.error }, { status: g.status });

  const b = await req.json().catch(() => ({}));
  const id = typeof b.id === "string" ? b.id : "";
  if (!id) return NextResponse.json({ error: "'id' required" }, { status: 400 });

  const key = await prisma.apiKey.findUnique({ where: { id }, select: { id: true, revokedAt: true } });
  if (!key) return NextResponse.json({ error: "unknown key" }, { status: 404 });

  const res = await revokeApiKey(prisma, id);
  return NextResponse.json({ id, revoked: res.revoked, alreadyRevoked: Boolean(key.revokedAt) });
}
