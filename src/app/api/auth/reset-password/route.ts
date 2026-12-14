/**
 * POST /api/auth/reset-password
 *
 * Body: { token: string; newPassword: string }
 *
 * Flow:
 *   1. Verify the OTP code (purpose: forgot_password) for the email embedded
 *      in the OTP row (the token IS the code — we look it up by hash).
 *   2. Hash the new password with PBKDF2.
 *   3. Update the user's passwordHash.
 *   4. Revoke all active session tokens (logout everywhere).
 *
 * Because OTP codes are ephemeral and we look up by hash, the "token" the
 * frontend sends is the plaintext 6-digit code. The email is resolved from
 * the OTP row.
 */

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { verifyOtp, hashOtp } from "@/lib/otp";

// ---------------------------------------------------------------------------
// PBKDF2 helpers (same as login/route.ts)
// ---------------------------------------------------------------------------

const PBKDF2_ITERATIONS = 120_000;
const HASH_LENGTH = 32;
const SALT_LENGTH = 16;

function encodeBase64(buffer: ArrayBuffer): string {
  return Buffer.from(buffer).toString("base64url");
}

function decodeBase64(str: string): ArrayBuffer {
  return Buffer.from(str, "base64url").buffer;
}

async function hashPassword(password: string): Promise<string> {
  const enc = new TextEncoder();
  const salt = crypto.getRandomValues(new Uint8Array(SALT_LENGTH));
  const keyMaterial = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations: PBKDF2_ITERATIONS, hash: "SHA-256" },
    keyMaterial,
    HASH_LENGTH * 8,
  );
  return `pbkdf2_sha256$${PBKDF2_ITERATIONS}$${encodeBase64(salt.buffer)}$${encodeBase64(bits)}`;
}

// ---------------------------------------------------------------------------
// Route
// ---------------------------------------------------------------------------

export async function POST(request: NextRequest) {
  let body: { token?: string; newPassword?: string };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "invalid body" }, { status: 400 });
  }

  const token = (body.token || "").trim();
  const newPassword = body.newPassword || "";

  if (!token || token.length < 4) {
    return NextResponse.json({ error: "The reset code is required." }, { status: 400 });
  }

  if (!newPassword || newPassword.length < 8) {
    return NextResponse.json({ error: "Password must be at least 8 characters." }, { status: 400 });
  }

  // ---- Find the OTP by hash (we don't store plaintext codes) -------------------
  const tokenHash = hashOtp(token);
  const otp = await prisma.authOtp.findFirst({
    where: {
      codeHash: tokenHash,
      purpose: "forgot_password",
      usedAt: null,
      expiresAt: { gt: new Date() },
    },
    orderBy: { createdAt: "desc" },
  });

  if (!otp) {
    return NextResponse.json(
      { error: "Invalid or expired reset code." },
      { status: 400 },
    );
  }

  // ---- Find the user -----------------------------------------------------------
  const user = await prisma.user.findFirst({ where: { email: otp.email } });
  if (!user) {
    return NextResponse.json({ error: "User not found." }, { status: 404 });
  }

  // ---- Hash the new password ---------------------------------------------------
  const newHash = await hashPassword(newPassword);

  // ---- Update user + revoke sessions + mark OTP used ---------------------------
  await prisma.$transaction([
    prisma.user.update({ where: { id: user.id }, data: { passwordHash: newHash } }),
    prisma.sessionToken.updateMany({ where: { userId: user.id, revokedAt: null }, data: { revokedAt: new Date() } }),
    prisma.authOtp.update({ where: { id: otp.id }, data: { usedAt: new Date() } }),
  ]);

  return NextResponse.json({ ok: true });
}

export function GET() {
  return NextResponse.json({ error: "method not allowed" }, { status: 405 });
}
