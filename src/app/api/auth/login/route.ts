/**
 * POST /api/auth/login
 *
 * Body: { email: string; password: string }
 *
 * - Finds user by email.
 * - If user.passwordHash is null → allow login WITHOUT password (demo / dev persona).
 * - If passwordHash is set → compare with PBKDF2 (Web Crypto — Node 22+ built-in).
 * - On success: set HTTP-only cookie `xacqora_user` = email (SameSite=Lax, 30-day expiry).
 * - Rate-limited per email.
 */

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { rateLimit } from "@/lib/security";

// ---- PBKDF2 helpers (built into Node 22+ — no bcrypt dependency) -----------

const PBKDF2_ITERATIONS = 120_000;
const HASH_LENGTH = 32; // 256-bit
const SALT_LENGTH = 16; // 128-bit

function encodeBase64(buffer: ArrayBuffer): string {
  return Buffer.from(buffer).toString("base64url");
}

function decodeBase64(str: string): ArrayBuffer {
  return Buffer.from(str, "base64url").buffer;
}

async function hashPassword(password: string): Promise<string> {
  const enc = new TextEncoder();
  const salt = crypto.getRandomValues(new Uint8Array(SALT_LENGTH));
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    enc.encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations: PBKDF2_ITERATIONS, hash: "SHA-256" },
    keyMaterial,
    HASH_LENGTH * 8,
  );
  return `pbkdf2_sha256$${PBKDF2_ITERATIONS}$${encodeBase64(salt.buffer)}$${encodeBase64(bits)}`;
}

async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split("$");
  if (parts.length !== 4 || parts[0] !== "pbkdf2_sha256") return false;
  const [, iterStr, saltB64, expectedB64] = parts;
  const iterations = Number(iterStr);
  const salt = new Uint8Array(decodeBase64(saltB64));
  const expected = new Uint8Array(decodeBase64(expectedB64));
  const enc = new TextEncoder();
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    enc.encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
    keyMaterial,
    HASH_LENGTH * 8,
  );
  const actual = new Uint8Array(bits);
  if (actual.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < actual.length; i++) diff |= actual[i] ^ expected[i];
  return diff === 0;
}

// ---- Route -----------------------------------------------------------------

export async function POST(request: NextRequest) {
  let body: { email?: string; password?: string };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "invalid body" }, { status: 400 });
  }

  const email = (body.email || "").trim().toLowerCase();
  const password = body.password || "";

  const rl = rateLimit(`login:${email || "anon"}`, 20);
  if (!rl.ok) {
    return NextResponse.json(
      { error: "Too many attempts. Try again later." },
      { status: 429 },
    );
  }

  const user = await prisma.user.findFirst({
    where: { email },
    select: {
      id: true,
      email: true,
      name: true,
      role: true,
      passwordHash: true,
      workspaceId: true,
    },
  });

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
