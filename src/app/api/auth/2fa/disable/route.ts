/**
 * POST /api/auth/2fa/disable
 *
 * Body: { password: string; code: string }
 *
 * Disables 2FA for the current user after password + TOTP verification.
 * Clears totpSecret and sets twoFactor = false.
 */

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { currentUser } from "@/lib/session";
import { verifyPassword } from "@/lib/password";
import { verifyTotp } from "@/lib/totp";

export async function POST(request: NextRequest) {
  const session = await currentUser();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: { password?: string; code?: string };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "invalid body" }, { status: 400 });
  }

  const password = body.password || "";
  const code = (body.code || "").trim();

  const user = await prisma.user.findFirst({
    where: { id: session.userId },
    select: { passwordHash: true, totpSecret: true, twoFactor: true },
  });

  if (!user) {
    return NextResponse.json({ error: "User not found." }, { status: 404 });
  }

  if (!user.twoFactor || !user.totpSecret) {
    return NextResponse.json({ error: "2FA is not enabled." }, { status: 400 });
  }

  if (!user.passwordHash || !password) {
    return NextResponse.json({ error: "Password is required." }, { status: 400 });
  }

  const pwMatch = await verifyPassword(password, user.passwordHash);
  if (!pwMatch) {
    return NextResponse.json({ error: "Invalid password." }, { status: 401 });
  }

  if (!/^\d{6}$/.test(code)) {
    return NextResponse.json({ error: "A 6-digit TOTP code is required." }, { status: 400 });
  }

  const codeValid = verifyTotp(user.totpSecret, code);
  if (!codeValid) {
    return NextResponse.json({ error: "Invalid TOTP code." }, { status: 401 });
  }

  await prisma.user.update({
    where: { id: session.userId },
    data: { twoFactor: false, totpSecret: null },
  });

  return NextResponse.json({ ok: true, message: "Two-factor authentication disabled." });
}

export function GET() {
  return NextResponse.json({ error: "method not allowed" }, { status: 405 });
}
