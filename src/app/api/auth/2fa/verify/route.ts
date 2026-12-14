/**
 * POST /api/auth/2fa/verify
 *
 * Body: { code: string }
 *
 * Step 2 of TOTP enrollment:
 *   1. Resolve the current user from the session cookie.
 *   2. Verify the 6-digit TOTP code against the stored secret.
 *   3. On success: set twoFactor = true on the user.
 */

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { currentUser } from "@/lib/session";
import { verifyTotp } from "@/lib/totp";

export async function POST(request: NextRequest) {
  const session = await currentUser();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: { code?: string };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "invalid body" }, { status: 400 });
  }

  const code = (body.code || "").trim();
  if (!/^\d{6}$/.test(code)) {
    return NextResponse.json({ error: "A 6-digit code is required." }, { status: 400 });
  }

  const user = await prisma.user.findFirst({
    where: { id: session.userId },
    select: { totpSecret: true, twoFactor: true },
  });

  if (!user || !user.totpSecret) {
    return NextResponse.json(
      { error: "No 2FA setup in progress. Call /2fa/enable first." },
      { status: 400 },
    );
  }

  if (user.twoFactor) {
    return NextResponse.json({ error: "2FA is already enabled." }, { status: 400 });
  }

  const valid = verifyTotp(user.totpSecret, code);
  if (!valid) {
    return NextResponse.json({ error: "Invalid code." }, { status: 401 });
  }

  await prisma.user.update({
    where: { id: session.userId },
    data: { twoFactor: true },
  });

  return NextResponse.json({ ok: true, message: "Two-factor authentication enabled." });
}

export function GET() {
  return NextResponse.json({ error: "method not allowed" }, { status: 405 });
}
