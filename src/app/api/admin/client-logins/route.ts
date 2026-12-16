/**
 * /api/admin/client-logins — create & list per-client login credentials.
 *
 * A "client login" is just a User row with role "viewer" and clientAccess set
 * to a single client id. Every screen + API route already scopes data by the
 * session's clientIds (src/lib/session.ts → visibleClients), so once this user
 * logs in they automatically see ONLY that client's data.
 *
 * GET  → { logins: [...], clients: [{id,name}] }
 * POST → create one. Body:
 *   {
 *     clientId: string,        // required — which client this login is scoped to
 *     name: string,            // required — display name
 *     email: string,          // required, unique
 *     password: string,        // required (min 6)
 *     username?: string,       // optional login alias
 *     role?: "viewer" | "media_buyer" | "sales_rep",  // defaults "viewer"
 *     phoneMask?: boolean      // defaults true for viewer
 *   }
 *
 * Auth: owner or admin only (gate "edit_settings").
 */
import { NextRequest, NextResponse } from "next/server";
import { gate } from "@/lib/api-utils";
import { prisma } from "@/lib/prisma";
import { hashPassword } from "@/lib/password";
import { auditAction } from "@/lib/security";

const ALLOWED_ROLES = ["viewer", "media_buyer", "sales_rep"];

export async function GET() {
  const g = await gate("edit_settings");
  if ("error" in g) return NextResponse.json({ error: g.error }, { status: g.status });
  const session = g.session;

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

  const clientName = new Map(clients.map((c) => [c.id, c.name]));
  const logins = users.map((u) => {
    let access: string[] = [];
    try {
      const v = JSON.parse(u.clientAccess || "[]");
      if (Array.isArray(v)) access = v.filter((x) => typeof x === "string");
    } catch {
      access = [];
    }
    return {
      id: u.id,
      name: u.name,
      email: u.email,
      username: u.username,
      role: u.role,
      status: u.status,
      twoFactor: u.twoFactor,
      clientId: access.length === 1 ? access[0] : null,
      clientNames: access.map((id) => clientName.get(id) ?? id),
      access: access.length === 0 ? "all" : "scoped",
      createdAt: u.createdAt,
      isBootstrap: u.role === "owner" || u.role === "admin",
    };
  });

  return NextResponse.json({ logins, clients });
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
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const email = (typeof body.email === "string" ? body.email.trim() : "").toLowerCase();
  const username = typeof body.username === "string" ? body.username.trim() : "";
  const password = typeof body.password === "string" ? body.password : "";
  const role = typeof body.role === "string" && ALLOWED_ROLES.includes(body.role) ? body.role : "viewer";

  if (!clientId) return NextResponse.json({ error: "clientId is required" }, { status: 400 });
  if (!name) return NextResponse.json({ error: "name is required" }, { status: 400 });
  if (!email) return NextResponse.json({ error: "email is required" }, { status: 400 });
  if (password.length < 6) {
    return NextResponse.json({ error: "password must be at least 6 characters" }, { status: 400 });
  }

  // The client must exist and be visible to this admin.
  const client = await prisma.client.findFirst({
    where: { id: clientId, workspaceId: session.workspaceId },
    select: { id: true, name: true },
  });
  if (!client) {
    return NextResponse.json({ error: "unknown client or not in your workspace" }, { status: 404 });
  }

  if (await prisma.user.findUnique({ where: { email }, select: { id: true } })) {
    return NextResponse.json({ error: "a user with that email already exists" }, { status: 409 });
  }
  if (username && (await prisma.user.findUnique({ where: { username }, select: { id: true } }))) {
    return NextResponse.json({ error: "that username is already taken" }, { status: 409 });
  }

  const phoneMask = typeof body.phoneMask === "boolean" ? body.phoneMask : role === "viewer";
  const passwordHash = await hashPassword(password);

  const user = await prisma.user.create({
    data: {
      workspaceId: session.workspaceId,
      name,
      email,
      username: username || null,
      role,
      status: "active",
      clientAccess: JSON.stringify([clientId]),
      phoneMask,
      twoFactor: false,
      passwordHash,
    },
  });

  await auditAction(session, clientId, "create_client_login", "user", user.id, {
    email,
    name,
    role,
    clientName: client.name,
  });

  return NextResponse.json({ ok: true, userId: user.id, email }, { status: 201 });
}
