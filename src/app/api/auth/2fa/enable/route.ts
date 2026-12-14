/**
 * POST /api/auth/2fa/enable
 *
 * Body: { password?: string }  — optional if already authenticated via cookie
 *
 * Step 1 of TOTP enrollment:
 *   1. Resolve the current user from the session cookie.
 *   2. Verify password if provided (required when user already has passwordHash).
 *   3. Generate a TOTP secret + otpauth URI.
 *   4. Store the secret temporarily (not yet enabled — user must verify first).
 *
 * Returns: { secret, uri, qrDataUrl }
 */

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { currentUser } from "@/lib/session";
import { generateTotpSecret, totpQrDataUrl } from "@/lib/totp";

export async function POST(request: NextRequest) {
  const session = await currentUser();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: { password?: string };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "invalid body" }, { status: 400 });
  }

  const user = await prisma.user.findFirst({
    where: { id: session.userId },
    select: { passwordHash: true, twoFactor: true, totpSecret: true },
  });

  if (!user) {
    return NextResponse.json({ error: "User not found." }, { status: 404 });
  }

  if (user.twoFactor) {
    return NextResponse.json({ error: "2FA is already enabled." }, { status: 400 });
  }

  // If the user has a password, require it to proceed.
  if (user.passwordHash) {
    const password = body.password || "";
    if (!password) {
      return NextResponse.json({ error: "Password required to enable 2FA." }, { status: 400 });
    }

    const { verifyPassword } = await import("@/lib/security");
    const match = await verifyPassword(password, user.passwordHash);
    if (!match) {
      return NextResponse.json({ error: "Invalid password." }, { status: 401 });
    }
  }

  // Generate secret but do NOT enable yet — wait for verify step.
  const secret = generateTotpSecret();
  const uri = totpQrDataUrl(secret, session.email);

  // Store the secret temporarily (pending verification).
  await prisma.user.update({
    where: { id: session.userId },
    data: { totpSecret: secret },
  });

  return NextResponse.json({
    ok: true,
    secret,
    uri,
    qrDataUrl: `https://api.qrserver.com/v1/create-qr-code/?size=200x200&data=${encodeURIComponent(uri)}`,
  });
}

export function GET() {
  return NextResponse.json({ error: "method not allowed" }, { status: 405 });
}
