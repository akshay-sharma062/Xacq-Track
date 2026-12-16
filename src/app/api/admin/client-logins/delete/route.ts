/**
 * POST /api/admin/client-logins/delete — remove a client login (User row).
 *
 * Body: { userId: string }
 *
 * Privileged owner/admin bootstrap users are protected — they cannot be
 * removed through the client-logins surface (do it via the Team & roles page /
 * direct DB if ever needed).
 *
 * Auth: owner or admin only (gate "edit_settings").
 */
import { NextRequest, NextResponse } from "next/server";
import { gate } from "@/lib/api-utils";
import { prisma } from "@/lib/prisma";
import { auditAction } from "@/lib/security";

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

  const userId = typeof body.userId === "string" ? body.userId.trim() : "";
  if (!userId) return NextResponse.json({ error: "userId is required" }, { status: 400 });

  const user = await prisma.user.findFirst({
    where: { id: userId, workspaceId: session.workspaceId },
    select: { id: true, email: true, name: true, role: true },
  });
  if (!user) return NextResponse.json({ error: "user not found in your workspace" }, { status: 404 });

  if (user.role === "owner" || user.role === "admin") {
    return NextResponse.json(
      { error: "cannot delete a privileged owner/admin from client-logins" },
      { status: 403 },
    );
  }

  await prisma.user.delete({ where: { id: userId } });

  await auditAction(session, session.workspaceId, "delete_client_login", "user", user.id, {
    email: user.email,
    name: user.name,
  });

  return NextResponse.json({ ok: true, email: user.email });
}
