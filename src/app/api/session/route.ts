/**
 * Session bootstrap (spec 5.10: our roles + the client portal).
 *
 *   GET  /api/session            -> the acting user (role, visible clients,
 *        phone-mask state), the demo personas to switch between, and the
 *        visible client list (drives the topbar client switcher).
 *   POST /api/session            -> { email }  sets the xacqora_user cookie,
 *        switching which persona the app acts as. (Local-demo stand-in for
 *        Supabase Auth; the `Session` shape stays identical when it's swapped.)
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getSession } from "@/lib/api-utils";
import { ROLES, visibleClients, visibleAdAccountIds } from "@/lib/session";
import { effectiveTabKeys } from "@/lib/tab-access";

export async function GET() {
  const s = await getSession();
  const visible = s ? await visibleClients(s) : [];

  // Visible client names for the topbar switcher.
  const clients = visible.length
    ? await prisma.client.findMany({ where: { id: { in: visible } }, select: { id: true, name: true } })
    : [];

  // Ad-account filter options, scoped to what THIS user may see: all ad
  // accounts of their visible clients, further narrowed to their
  // `adAccountAccess` subset when the admin set one (client logins).
  const visibleAdAccounts = s ? await visibleAdAccountIds(s) : [];
  const adAccounts = visible.length
    ? await prisma.adAccount.findMany({
        where: {
          clientId: { in: visible },
          ...(visibleAdAccounts.length > 0 ? { id: { in: visibleAdAccounts } } : {}),
        },
        select: { metaId: true, name: true, displayOwnerName: true, currency: true, status: true, clientId: true },
        orderBy: { name: "asc" },
      })
    : [];

  // Demo personas = users in the same workspace as the acting user (or all
  // users when unauthenticated, so the switcher always has options).
  const users = await prisma.user.findMany({
    where: s ? { workspaceId: s.workspaceId } : {},
    select: { email: true, name: true, role: true, phoneMask: true },
    orderBy: { role: "asc" },
  });

  // D-14: the acting user's own details for the Topbar "acting as" cluster —
  // the two fields the `Session` shape doesn't carry: the workspace NAME and
  // the 2FA state. Read from the user row directly (additive: every existing
  // field below is unchanged).
  const acting = s
    ? await prisma.user.findUnique({
        where: { id: s.userId },
        select: { twoFactor: true, role: true, tabAccess: true, workspace: { select: { name: true } } },
      })
    : null;

  // D-client-logins: which tabs the sidebar should show for this user. null =
  // every tab (owner/admin); a key list = the scoped client-login grant.
  const tabKeys = s ? effectiveTabKeys(acting?.role ?? s.role, acting?.tabAccess ?? "[]") : null;

  return NextResponse.json({
    session: s
      ? {
          email: s.email,
          name: s.name,
          role: s.role,
          maskPhone: s.maskPhone,
          clientIds: visible,
          // D-14 additive fields:
          workspace: acting?.workspace.name ?? null,
          twoFactor: acting?.twoFactor ?? false,
          // D-client-logins: effective tab grant (null = show all tabs).
          tabKeys,
        }
      : null,
    clients,
    adAccounts,
    personas: users,
    roles: ROLES,
  });
}

export async function POST(req: NextRequest) {
  const b = await req.json().catch(() => ({}));
  const email = String(b.email ?? "").trim();
  if (!email) return NextResponse.json({ error: "email required" }, { status: 400 });
  const user = await prisma.user.findFirst({ where: { email } });
  if (!user) return NextResponse.json({ error: "unknown user" }, { status: 404 });

  const res = NextResponse.json({ ok: true, email });
  res.cookies.set("xacqora_user", email, {
    httpOnly: false,
    sameSite: "lax",
    maxAge: 60 * 60 * 24 * 30,
    path: "/",
  });
  return res;
}
