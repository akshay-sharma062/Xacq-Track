/**
 * /api/admin/client-logins — create & list per-client login credentials.
 *
 * A "client login" is a User row with role "viewer" and clientAccess set to a
 * single client id. Every screen + API route scopes data by the session's
 * clientIds + adAccountIds (src/lib/session.ts), so the login sees only that
 * client's data — and, if the admin sets `adAccountAccess`, only the selected
 * ad accounts of that client.
 *
 * GET  → {
 *   logins: [ { id, name, email, username, role, status, twoFactor,
 *              clientId, clientNames, access, adAccountAccess, createdAt, isBootstrap } ],
 *   clients: [ { id, name, adAccounts: [ { id, name, currency, status } ] } ]
 * }
 *
 * POST → create one. Body:
 *   {
 *     clientId: string,        // required — which client this login is scoped to
 *     name: string,            // required — display name
 *     email: string,          // required, unique
 *     password: string,        // required (min 6)
 *     username?: string,       // optional login alias
 *     role?: "viewer" | "media_buyer" | "sales_rep",  // defaults "viewer"
 *     phoneMask?: boolean,     // defaults true for viewer
 *     adAccountIds?: string[]  // optional; empty/omitted = all of client's accounts
 *   }
 *
 * Auth: owner or admin only (gate "edit_settings").
 */
import { NextRequest, NextResponse } from "next/server";
import { gate } from "@/lib/api-utils";
import { prisma } from "@/lib/prisma";
import { hashPassword } from "@/lib/password";
import { auditAction } from "@/lib/security";
import { GRANTABLE_TABS, ALWAYS_TABS } from "@/lib/tab-access";

const ALLOWED_ROLES = ["viewer", "media_buyer", "sales_rep"];

function parseIdList(raw: string | null | undefined): string[] {
  try {
    const v = JSON.parse(raw ?? "[]");
    return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export async function GET() {
  const g = await gate("edit_settings");
  if ("error" in g) return NextResponse.json({ error: g.error }, { status: g.status });
  const session = g.session;

  // Fetch users + clients in parallel; ad accounts depend on the client list,
  // so they come second (referencing `clients` inside the same Promise.all that
  // declares it would make TS infer it as `any` — a circular initializer).
  const [users, clients] = await Promise.all([
    prisma.user.findMany({
      where: { workspaceId: session.workspaceId },
      select: {
        id: true,
        name: true,
        email: true,
        username: true,
        role: true,
        status: true,
        twoFactor: true,
        clientAccess: true,
        adAccountAccess: true,
        tabAccess: true,
        createdAt: true,
      },
      orderBy: { createdAt: "asc" },
    }),
    prisma.client.findMany({
      where: { workspaceId: session.workspaceId },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    }),
  ]);

  const adAccounts = await prisma.adAccount.findMany({
    where: { clientId: { in: clients.map((c) => c.id) } },
    select: { id: true, metaId: true, name: true, currency: true, status: true, clientId: true },
    orderBy: { name: "asc" },
  });

  const clientName = new Map(clients.map((c) => [c.id, c.name]));
  // Group ad accounts under their client for the create/edit form.
  const accountsByClient = new Map<string, { id: string; metaId: string; name: string; currency: string; status: string }[]>();
  for (const c of clients) accountsByClient.set(c.id, []);
  for (const a of adAccounts) {
    const list = accountsByClient.get(a.clientId);
    if (list) list.push({ id: a.id, metaId: a.metaId, name: a.name, currency: a.currency, status: a.status });
  }

  const logins = users.map((u) => {
    const access = parseIdList(u.clientAccess);
    const adAccountAccess = parseIdList(u.adAccountAccess);
    const tabKeys = parseIdList(u.tabAccess);
    return {
      id: u.id,
      name: u.name,
      email: u.email,
      username: u.username,
      role: u.role,
      status: u.status,
      twoFactor: u.twoFactor,
      clientId: access.length === 1 ? access[0] : null,
      clientIds: access,
      clientNames: access.map((id) => clientName.get(id) ?? id),
      access: access.length === 0 ? "all" : "scoped",
      adAccountAccess,
      adAccountScoped: adAccountAccess.length > 0,
      tabKeys,
      tabScoped: tabKeys.length > 0,
      createdAt: u.createdAt,
      isBootstrap: u.role === "owner" || u.role === "admin",
    };
  });

  const clientList = clients.map((c) => ({
    id: c.id,
    name: c.name,
    adAccounts: accountsByClient.get(c.id) ?? [],
  }));

  return NextResponse.json({ logins, clients: clientList });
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

  const name = typeof body.name === "string" ? body.name.trim() : "";
  const email = (typeof body.email === "string" ? body.email.trim() : "").toLowerCase();
  const username = typeof body.username === "string" ? body.username.trim() : "";
  const password = typeof body.password === "string" ? body.password : "";
  const role = typeof body.role === "string" && ALLOWED_ROLES.includes(body.role) ? body.role : "viewer";
  // Cross-client grant: the login may be given 1..N clients. Accept a
  // `clientIds` array (new) or fall back to the legacy single `clientId`.
  const rawClientIds: string[] = Array.isArray(body.clientIds)
    ? (body.clientIds as unknown[]).filter((x): x is string => typeof x === "string" && (x as string).trim().length > 0)
    : [];
  const legacyClientId = typeof body.clientId === "string" ? body.clientId.trim() : "";
  const clientIds: string[] = rawClientIds.length > 0 ? rawClientIds : legacyClientId ? [legacyClientId] : [];
  // Ad-account subset: trust only ids that belong to the granted clients.
  const rawAdIds = Array.isArray(body.adAccountIds) ? (body.adAccountIds as unknown[]).filter((x) => typeof x === "string") : [];

  if (clientIds.length === 0) return NextResponse.json({ error: "at least one client is required" }, { status: 400 });
  if (!name) return NextResponse.json({ error: "name is required" }, { status: 400 });
  if (!email) return NextResponse.json({ error: "email is required" }, { status: 400 });
  if (password.length < 6) {
    return NextResponse.json({ error: "password must be at least 6 characters" }, { status: 400 });
  }

  // Every granted client must exist and live in this admin's workspace — a
  // foreign id can never widen the login's scope.
  const clients = await prisma.client.findMany({
    where: { id: { in: clientIds }, workspaceId: session.workspaceId },
    select: { id: true, name: true },
  });
  if (clients.length === 0) {
    return NextResponse.json({ error: "unknown client(s) or not in your workspace" }, { status: 404 });
  }
  const validClientIds = clients.map((c) => c.id); // dedupe + drop any the workspace rejects
  const clientNameMap = new Map(clients.map((c) => [c.id, c.name]));

  // Validate the requested ad-account ids: they must belong to one of the
  // granted clients, so a stray/foreign id can never widen the data scope.
  let adAccountIds: string[] = [];
  if (rawAdIds.length > 0) {
    const owned = await prisma.adAccount.findMany({
      where: { id: { in: rawAdIds }, clientId: { in: validClientIds } },
      select: { id: true },
    });
    adAccountIds = owned.map((a) => a.id); // intersection = safe subset
  }

  if (await prisma.user.findUnique({ where: { email }, select: { id: true } })) {
    return NextResponse.json({ error: "a user with that email already exists" }, { status: 409 });
  }
  if (username && (await prisma.user.findUnique({ where: { username }, select: { id: true } }))) {
    return NextResponse.json({ error: "that username is already taken" }, { status: 409 });
  }

  const phoneMask = typeof body.phoneMask === "boolean" ? body.phoneMask : role === "viewer";
  const passwordHash = await hashPassword(password);

  // Tab subset: trust only keys the sidebar actually knows (GRANTABLE + the
  // always-on settings tab), so a stray key can't widen access. Empty = default.
  const VALID_TABS = new Set([...GRANTABLE_TABS.map((t) => t.key), ...ALWAYS_TABS]);
  const rawTabKeys = Array.isArray(body.tabKeys)
    ? (body.tabKeys as unknown[]).filter((x) => typeof x === "string")
    : [];
  const tabKeys = rawTabKeys.filter((k) => VALID_TABS.has(k));

  const user = await prisma.user.create({
    data: {
      workspaceId: session.workspaceId,
      name,
      email,
      username: username || null,
      role,
      status: "active",
      clientAccess: JSON.stringify(validClientIds), // 1..N clients granted
      adAccountAccess: JSON.stringify(adAccountIds), // [] = all of the clients' accounts
      tabAccess: JSON.stringify(tabKeys), // [] = default grantable set
      phoneMask,
      twoFactor: false,
      passwordHash,
    },
  });

  await auditAction(session, validClientIds[0], "create_client_login", "user", user.id, {
    email,
    name,
    role,
    clients: validClientIds.map((id) => clientNameMap.get(id) ?? id),
    adAccountCount: adAccountIds.length,
    tabCount: tabKeys.length,
  });

  return NextResponse.json({ ok: true, userId: user.id, email }, { status: 201 });
}
