/**
 * D-13 — hard-delete an API key (admin-only).
 *
 * POST /api/admin/keys/delete
 * Body: { id: "<keyId>" }
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { gate } from "@/lib/api-utils";
import { deleteApiKey } from "@/lib/integrations";
import { auditAction } from "@/lib/security";

export async function POST(req: NextRequest) {
  const g = await gate("admin_integrations");
  if ("error" in g) return NextResponse.json({ error: g.error }, { status: g.status });
  const s = g.session;

  const b = await req.json().catch(() => ({}));
  const id = typeof b.id === "string" ? b.id : "";
  if (!id) return NextResponse.json({ error: "'id' required" }, { status: 400 });

  const key = await prisma.apiKey.findUnique({
    where: { id },
    select: { id: true, clientId: true, label: true, revokedAt: true },
  });
  if (!key) return NextResponse.json({ error: "unknown key" }, { status: 404 });

  await auditAction(s, key.clientId ?? "unknown", "delete_apiKey", "apiKey", key.id, {
    label: key.label,
  });

  const res = await deleteApiKey(prisma, id);
  return NextResponse.json({ id, deleted: res.deleted });
}
