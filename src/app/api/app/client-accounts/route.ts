/**
 * Client Account Lifecycle API
 *
 * GET  /api/app/client-accounts — list all users in the current workspace
 * POST /api/app/client-accounts — create a new client account user
 * POST /api/app/client-accounts/:id/reset     — reset a user's password
 * POST /api/app/client-accounts/:id/revoke    — suspend/deactivate a user
 * POST /api/app/client-accounts/:id/reactivate — reactivate a suspended user
 *
 * All mutations are gated to owner/admin roles.
 */

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { currentUser } from "@/lib/session";
import { can, roleCanManageTeam, genTempPassword, slugifyName, uniqueUsername } from "@/lib/security";
import { hashPassword, verifyPassword } from "@/lib/password";
import { sendWelcomeEmail } from "@/lib/mail";

// ---------------------------------------------------------------------------
// GET — list users in workspace
// ---------------------------------------------------------------------------

export async function GET() {
  const session = await currentUser();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  if (!roleCanManageTeam(session.role)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const users = await prisma.user.findMany({
    where: { workspaceId: session.workspaceId },
    select: {
      id: true,
      username: true,
      name: true,
      email: true,
      role: true,
      status: true,
      twoFactor: true,
      createdAt: true,
    },
    orderBy: { createdAt: "desc" },
  });

  return NextResponse.json({ users });
}

// ---------------------------------------------------------------------------
// POST — create a new client account
// ---------------------------------------------------------------------------

export async function POST(request: NextRequest) {
  const session = await currentUser();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  if (!roleCanManageTeam(session.role)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  let body: { name: string; email: string; role?: string };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "invalid body" }, { status: 400 });
  }

  const name = (body.name || "").trim();
  const email = (body.email || "").trim().toLowerCase();
  const role = body.role || "viewer";

  if (!name || !email) {
    return NextResponse.json({ error: "Name and email are required." }, { status: 400 });
  }

  if (!email.includes("@")) {
    return NextResponse.json({ error: "A valid email is required." }, { status: 400 });
  }

  const slug = slugifyName(name);
  const username = await uniqueUsername(prisma, slug);
  const tempPassword = genTempPassword();
  const passwordHash = await hashPassword(tempPassword);

  try {
    const user = await prisma.user.create({
      data: {
        workspaceId: session.workspaceId,
        email,
        username,
        name,
        role,
        status: "active",
        clientAccess: "[]",
        passwordHash,
      },
      select: { id: true, email: true, name: true, role: true, status: true },
    });

    // Send welcome email with temp password.
    try {
      await sendWelcomeEmail(email, name);
    } catch {
      // Non-fatal — account is created even if email fails.
    }

    return NextResponse.json(
      { ok: true, user, tempPassword },
      { status: 201 },
    );
  } catch (err: any) {
    if (err.code === "P2002") {
      return NextResponse.json({ error: "A user with this email already exists." }, { status: 409 });
    }
    console.error("[client-accounts] create error:", err);
    return NextResponse.json({ error: "Failed to create account." }, { status: 500 });
  }
}

// ---------------------------------------------------------------------------
// Mutation helpers for /:id/* sub-routes
// ---------------------------------------------------------------------------

export async function handleReset(request: NextRequest, userId: string) {
  const session = await currentUser();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!roleCanManageTeam(session.role)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const target = await prisma.user.findFirst({
    where: { id: userId, workspaceId: session.workspaceId },
    select: { id: true },
  });
  if (!target) return NextResponse.json({ error: "User not found." }, { status: 404 });

  const tempPassword = genTempPassword();
  await prisma.user.update({
    where: { id: userId },
    data: { passwordHash: await hashPassword(tempPassword), status: "active" },
  });

  return NextResponse.json({ ok: true, tempPassword });
}

export async function handleRevoke(request: NextRequest, userId: string) {
  const session = await currentUser();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!roleCanManageTeam(session.role)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const target = await prisma.user.findFirst({
    where: { id: userId, workspaceId: session.workspaceId },
    select: { id: true },
  });
  if (!target) return NextResponse.json({ error: "User not found." }, { status: 404 });

  await prisma.user.update({
    where: { id: userId },
    data: { status: "suspended" },
  });

  return NextResponse.json({ ok: true });
}

export async function handleReactivate(request: NextRequest, userId: string) {
  const session = await currentUser();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!roleCanManageTeam(session.role)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const target = await prisma.user.findFirst({
    where: { id: userId, workspaceId: session.workspaceId },
    select: { id: true },
  });
  if (!target) return NextResponse.json({ error: "User not found." }, { status: 404 });

  await prisma.user.update({
    where: { id: userId },
    data: { status: "active" },
  });

  return NextResponse.json({ ok: true });
}
