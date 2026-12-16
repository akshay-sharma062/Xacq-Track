/**
 * POST /api/admin/client-logins/update — change which ad accounts a client
 * login can see (or reset it to "all of their client's accounts").
 *
 * Body:
 *   {
 *     userId: string,
 *     adAccountIds?: string[],  // [] = all accounts of their client (omit = no change)
 *     tabKeys?: string[],       // [] = default tabs (omit = no change)
 *   }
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
import { GRANTABLE_TABS, ALWAYS_TABS } from "@/lib/tab-access";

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
  const hasAdChange = Array.isArray(body.adAccountIds);
  const rawAdIds = hasAdChange
    ? (body.adAccountIds as unknown[]).filter((x) => typeof x === "string")
    : [];
  const hasTabChange = Array.isArray(body.tabKeys);
  const VALID_TABS = new Set([...GRANTABLE_TABS.map((t) => t.key), ...ALWAYS_TABS]);
  const rawTabKeys = hasTabChange
    ? (body.tabKeys as unknown[]).filter((x) => typeof x === "string")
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
      { error: "cannot manage a privileged owner/admin" },
      { status: 403 },
    );
  }

  // The user's visible client(s) — narrow ad-account ids to their own client.
  let clientIds: string[] = [];
  try {
    const v = JSON.parse(user.clientAccess || "[]");
    clientIds = Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
  } catch {
    clientIds = [];
  }
  const accountScope = clientIds.length > 0 ? clientIds : [];

  const data: Record<string, unknown> = {};
  let adAccountIds: string[] | null = null;
  let tabKeys: string[] | null = null;

  if (hasAdChange) {
    // Ad-account subset: keep only ids that actually belong to their client.
    let result: string[] = [];
    if (rawAdIds.length > 0) {
      const owned = await prisma.adAccount.findMany({
        where: accountScope.length > 0
          ? { id: { in: rawAdIds }, clientId: { in: accountScope } }
          : { id: { in: rawAdIds } },
        select: { id: true },
      });
      result = owned.map((a) => a.id);
    }
    adAccountIds = result;
    data.adAccountAccess = JSON.stringify(adAccountIds);
  }

  if (hasTabChange) {
    // Tab subset: trust only keys the sidebar actually knows.
    tabKeys = rawTabKeys.filter((k) => VALID_TABS.has(k));
    data.tabAccess = JSON.stringify(tabKeys);
  }

  if (Object.keys(data).length === 0) {
    return NextResponse.json({ error: "nothing to update" }, { status: 400 });
  }

  await prisma.user.update({
    where: { id: userId },
    data,
  });

  await auditAction(session, session.workspaceId, "update_client_login", "user", user.id, {
    email: user.email,
    name: user.name,
    ...(adAccountIds !== null ? { adAccountCount: adAccountIds.length } : {}),
    ...(tabKeys !== null ? { tabCount: tabKeys.length } : {}),
  });

  return NextResponse.json({
    ok: true,
    email: user.email,
    ...(adAccountIds !== null ? { adAccountCount: adAccountIds.length } : {}),
    ...(tabKeys !== null ? { tabCount: tabKeys.length } : {}),
  });
}
