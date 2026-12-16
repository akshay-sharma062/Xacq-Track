/**
 * POST /api/admin/client-logins/reset-password — reset a client login's password.
 *
 * Body: { userId: string, password: string }
 *
 * The acting admin sets a NEW password; the client's next login uses it.
 * Admin/owner bootstrap users are protected from accidental password changes
 * here (only non-privileged client logins can be reset through this endpoint).
 *
 * Auth: owner or admin only (gate "edit_settings").
 */
import { NextRequest, NextResponse } from "next/server";
import { gate } from "@/lib/api-utils";
import { prisma } from "@/lib/prisma";
import { hashPassword } from "@/lib/password";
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
  const password = typeof body.password === "string" ? body.password : "";
  if (!userId) return NextResponse.json({ error: "userId is required" }, { status: 400 });
  if (password.length < 6) {
    return NextResponse.json({ error: "password must be at least 6 characters" }, { status: 400 });
  }

  const user = await prisma.user.findFirst({
    where: { id: userId, workspaceId: session.workspaceId },
    select: { id: true, email: true, name: true, role: true },
  });
  if (!user) return NextResponse.json({ error: "user not found in your workspace" }, { status: 404 });

  // Never let the admin endpoint reset a privileged owner/admin's password.
  if (user.role === "owner" || user.role === "admin") {
    return NextResponse.json(
      { error: "cannot reset a privileged owner/admin password from client-logins" },
      { status: 403 },
    );
  }

  await prisma.user.update({
    where: { id: userId },
    data: { passwordHash: await hashPassword(password), twoFactor: false },
  });

  await auditAction(session, session.workspaceId, "reset_client_login_password", "user", user.id, {
    email: user.email,
    name: user.name,
  });

  return NextResponse.json({ ok: true, email: user.email });
}
