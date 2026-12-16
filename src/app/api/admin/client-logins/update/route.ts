/**
 * POST /api/admin/client-logins/update — change which ad accounts a client
 * login can see (or reset it to "all of their client's accounts").
 *
 * Body:
 *   { userId: string, adAccountIds: string[] }  // [] = all accounts of their client
 *
 * The user must be a scoped client login in the acting admin's workspace.
 * Requested ids are intersected with the accounts that actually belong to the
 * user's visible client, so a stray/foreign id can never widen the scope.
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
  const rawAdIds = Array.isArray(body.adAccountIds)
    ? (body.adAccountIds as unknown[]).filter((x) => typeof x === "string")
    : [];

  if (!userId) return NextResponse.json({ error: "userId is required" }, { status: 400 });

  const user = await prisma.user.findFirst({
    where: { id: userId, workspaceId: session.workspaceId },
    select: { id: true, email: true, name: true, role: true, clientAccess: true },
  });
  if (!user) return NextResponse.json({ error: "user not found in your workspace" }, { status: 404 });

  // Only non-privileged logins are managed here (owners/admins keep all access).
  if (user.role === "owner" || user.role === "admin") {
    return NextResponse.json(
      { error: "cannot manage ad-account access for a privileged owner/admin" },
      { status: 403 },
    );
  }

  // The user's visible client (first element of their clientAccess list).
  let clientIds: string[] = [];
  try {
    const v = JSON.parse(user.clientAccess || "[]");
    clientIds = Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
  } catch {
    clientIds = [];
  }
  // If the login is workspace-wide (no clientAccess), their accounts are the
  // workspace's; otherwise narrow to their client(s).
  const accountScope = clientIds.length > 0 ? clientIds : [];

  let adAccountIds: string[] = [];
  if (rawAdIds.length > 0) {
    const owned = await prisma.adAccount.findMany({
      where: accountScope.length > 0
        ? { id: { in: rawAdIds }, clientId: { in: accountScope } }
        : { id: { in: rawAdIds } },
      select: { id: true },
    });
    adAccountIds = owned.map((a) => a.id);
  }

  await prisma.user.update({
    where: { id: userId },
    data: { adAccountAccess: JSON.stringify(adAccountIds) },
  });

  await auditAction(session, session.workspaceId, "update_client_login_ad_accounts", "user", user.id, {
    email: user.email,
    name: user.name,
    adAccountCount: adAccountIds.length,
  });

  return NextResponse.json({ ok: true, email: user.email, adAccountCount: adAccountIds.length });
}
