/**
 * POST /api/auth/login
 *
 * Body: { identifier: string; password: string }
 *
 * The `identifier` field accepts either a username OR an email address.
 *
 * - Finds user by username OR email via `findUserByIdentifier`.
 * - If user.passwordHash is null → allow login WITHOUT password (demo / dev persona).
 * - If passwordHash is set → compare with PBKDF2 (shared password module).
 * - On success: set HTTP-only cookie `xacqora_user` = email (SameSite=Lax, 30-day expiry).
 * - Rate-limited per identifier.
 */

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { rateLimit, findUserByIdentifier } from "@/lib/security";
import { verifyPassword } from "@/lib/password";

// ---- Route -----------------------------------------------------------------

export async function POST(request: NextRequest) {
  let body: { identifier?: string; password?: string };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "invalid body" }, { status: 400 });
  }

  const identifier = (body.identifier || "").trim();
  const password = body.password || "";

  if (!identifier) {
    return NextResponse.json({ error: "Email or username is required." }, { status: 400 });
  }

  const rl = rateLimit(`login:${identifier.toLowerCase()}`, 20);
  if (!rl.ok) {
    return NextResponse.json(
      { error: "Too many attempts. Try again later." },
      { status: 429 },
    );
  }

  const user = await findUserByIdentifier(prisma, identifier);
  if (!user) {
    return NextResponse.json(
      { error: "invalid email or password" },
      { status: 401 },
    );
  }

  // Password-less user (DEMO_USER / dev persona) → allow without password.
  if (!user.passwordHash) {
    return buildResponse(user);
  }

  // Hashed-password user: password is required.
  if (!password) {
    return NextResponse.json(
      { error: "invalid email or password" },
      { status: 401 },
    );
  }

  const match = await verifyPassword(password, user.passwordHash);
  if (!match) {
    return NextResponse.json(
      { error: "invalid email or password" },
      { status: 401 },
    );
  }

  return buildResponse(user);
}

function buildResponse(
  user: { id: string; email: string; name: string; role: string; workspaceId: string },
) {
  const res = NextResponse.json({
    ok: true,
    user: { id: user.id, email: user.email, name: user.name, role: user.role },
  });

  res.cookies.set("xacqora_user", user.email, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 60 * 60 * 24 * 30, // 30 days
  });

  return res;
}

export function GET() {
  return NextResponse.json({ error: "method not allowed" }, { status: 405 });
}
