/**
 * POST /api/auth/forgot-password
 *
 * Body: { email: string }
 *
 * Flow:
 *   1. Rate-limits per email (5/min).
 *   2. Creates a 6-digit OTP (purpose: forgot_password) via the OTP module.
 *   3. Emails the OTP to the address via `sendOtpEmail`.
 *   4. Always returns 200 (never reveals whether the email exists).
 */

import { NextRequest, NextResponse } from "next/server";
import { createOtp } from "@/lib/otp";
import { sendOtpEmail } from "@/lib/mail";
import { otpHourlyLimit } from "@/lib/security";
import { prisma } from "@/lib/prisma";

export async function POST(request: NextRequest) {
  let body: { email?: string };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "invalid body" }, { status: 400 });
  }

  const email = (body.email || "").trim().toLowerCase();
  if (!email || !email.includes("@")) {
    return NextResponse.json({ error: "A valid email is required." }, { status: 400 });
  }

  // ---- Per-minute rate limit (shared sliding window) ---------------------------
  const rl = rateLimit(`forgot-pw:${email}`, 5);
  if (!rl.ok) {
    return NextResponse.json(
      { error: "Too many requests. Try again in a minute." },
      { status: 429 },
    );
  }

  // ---- OTP hourly limit (3/hour per email) -------------------------------------
  try {
    otpHourlyLimit(email);
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 429 });
  }

  // ---- Check user exists ---------------------------------------------------------
  const user = await prisma.user.findFirst({ where: { email } });

  // Always return 200 so attackers cannot enumerate accounts.
  if (!user) {
    return NextResponse.json({ ok: true });
  }

  // ---- Create OTP ---------------------------------------------------------------
  const code = await createOtp(email, "forgot_password");

  // ---- Send email ---------------------------------------------------------------
  try {
    await sendOtpEmail(email, code);
  } catch (err) {
    console.error("[forgot-password] email send failed:", err);
    // Still return 200 so we don't leak provider-side errors.
  }

  return NextResponse.json({ ok: true });
}

export function GET() {
  return NextResponse.json({ error: "method not allowed" }, { status: 405 });
}
