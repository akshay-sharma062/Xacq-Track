/**
 * D-13 — hard-delete an API key (app-level: any role that can view integrations).
 *
 * POST /api/app/keys/delete
 * Body: { id: "<keyId>" }
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { gate } from "@/lib/api-utils";
import { deleteApiKey } from "@/lib/integrations";

export async function POST(req: NextRequest) {
  const g = await gate("view");
  if ("error" in g) return NextResponse.json({ error: g.error }, { status: g.status });

  const b = await req.json().catch(() => ({}));
  const id = typeof b.id === "string" ? b.id : "";
  if (!id) return NextResponse.json({ error: "'id' required" }, { status: 400 });

  const key = await prisma.apiKey.findUnique({ where: { id }, select: { id: true } });
  if (!key) return NextResponse.json({ error: "unknown key" }, { status: 404 });

  const res = await deleteApiKey(prisma, id);
  return NextResponse.json({ id, deleted: res.deleted });
}
