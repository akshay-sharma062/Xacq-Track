/**
 * One-time password (OTP) helpers for signup / forgot-password flows (D-34).
 *
 * Security:
 *   - OTP codes are NEVER stored in plaintext — only the SHA-256 hash is persisted.
 *   - Verification hashes the input code and compares against the stored hash.
 *   - OTPs expire after 5 minutes and are single-use (marked `usedAt` on consume).
 *   - Rate limited to 3 sends per hour per email.
 */

import crypto from "crypto";
import { prisma } from "./prisma";

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

/** OTP validity window (5 minutes). */
export const OTP_TTL_MINUTES = 5;

/** Max OTP sends per email per hour (rate limit). */
export const OTP_RATE_LIMIT_PER_HOUR = 3;

/** OTP code length in digits. */
export const OTP_CODE_LENGTH = 6;

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const OTP_PURPOSES = ["signup", "forgot_password"] as const;
export type OtpPurpose = (typeof OTP_PURPOSES)[number];

// ---------------------------------------------------------------------------
// Rate limiting (in-memory sliding window per email, per hour).
// ---------------------------------------------------------------------------

const otpCounts = new Map<string, number[]>();

function checkOtpRateLimit(email: string, perHour = OTP_RATE_LIMIT_PER_HOUR): void {
  const windowMs = 60 * 60 * 1000;
  const now = Date.now();
  const key = `otp:${email.toLowerCase().trim()}`;
  const hits = (otpCounts.get(key) ?? []).filter((t) => now - t < windowMs);

  if (hits.length >= perHour) {
    const oldest = hits[0];
    const retryAfterSec = Math.ceil((windowMs - (now - oldest)) / 1000);
    throw new RateLimitError(`OTP rate limit exceeded. Try again in ${retryAfterSec}s.`);
  }

  hits.push(now);
  otpCounts.set(key, hits);
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Generate a random 6-digit numeric OTP code.
 * @example "483920"
 */
export function generateOtpCode(): string {
  const min = 10 ** (OTP_CODE_LENGTH - 1);
  const max = 10 ** OTP_CODE_LENGTH - 1;
  const code = Math.floor(Math.random() * (max - min + 1)) + min;
  return String(code);
}

/**
 * SHA-256 hash of an OTP code (hex-encoded, lowercase).
 * The stored value should be compared with `crypto.timingSafeEqual`.
 */
export function hashOtp(code: string): string {
  return crypto.createHash("sha256").update(code).digest("hex");
}

/**
 * Create and store a hashed OTP for `email` + `purpose`.
 *
 * - Rate-limited to 3 per hour per email (throws `RateLimitError` on overflow).
 * - Expires in 5 minutes.
 * - Any previous unused OTPs for the same email+purpose are invalidated.
 *
 * @returns The plaintext OTP code (send this to the user — never stored).
 * @throws RateLimitError if the hourly limit is exceeded.
 */
export async function createOtp(email: string, purpose: string): Promise<string> {
  if (!OTP_PURPOSES.includes(purpose as OtpPurpose)) {
    throw new Error(`Invalid OTP purpose: "${purpose}". Must be one of: ${OTP_PURPOSES.join(", ")}`);
  }

  // Rate limit check (throws on overflow).
  checkOtpRateLimit(email);

  // Invalidate previous unused OTPs for this email+purpose.
  await prisma.authOtp.updateMany({
    where: { email, purpose, usedAt: null },
    data: { usedAt: new Date() },
  });

  const code = generateOtpCode();
  const codeHash = hashOtp(code);
  const expiresAt = new Date(Date.now() + OTP_TTL_MINUTES * 60 * 1000);

  await prisma.authOtp.create({
    data: {
      email,
      codeHash,
      purpose,
      expiresAt,
    },
  });

  return code;
}

/**
 * Verify an OTP code for `email` + `purpose`.
 *
 * - Looks up the most recent unused OTP for the email+purpose.
 * - Hashes the provided code and compares with the stored hash.
 * - Checks expiration and marks as used on success.
 * - Uses `crypto.timingSafeEqual` for the hash comparison (constant-time).
 *
 * @returns true if valid and marked as used; false otherwise.
 */
export async function verifyOtp(email: string, code: string, purpose: string): Promise<boolean> {
  if (!OTP_PURPOSES.includes(purpose as OtpPurpose)) {
    return false;
  }

  // Find the most recent unused, non-expired OTP for this email+purpose.
  const otp = await prisma.authOtp.findFirst({
    where: {
      email,
      purpose,
      usedAt: null,
      expiresAt: { gt: new Date() },
    },
    orderBy: { createdAt: "desc" },
  });

  if (!otp) return false;

  // Constant-time comparison to prevent timing attacks.
  const inputHash = hashOtp(code);
  const storedHash = otp.codeHash;

  if (inputHash.length !== storedHash.length) {
    // Fail fast — different lengths, can't be equal.
    return false;
  }

  const match = crypto.timingSafeEqual(Buffer.from(inputHash), Buffer.from(storedHash));

  if (match) {
    // Mark as used (single-use).
    await prisma.authOtp.update({
      where: { id: otp.id },
      data: { usedAt: new Date() },
    });
  }

  return match;
}

/**
 * Clean up expired OTPs older than the given age (default: 1 hour).
 * Useful as a periodic maintenance task.
 */
export async function purgeExpiredOtps(olderThanMs = 60 * 60 * 1000): Promise<number> {
  const cutoff = new Date(Date.now() - olderThanMs);
  const result = await prisma.authOtp.deleteMany({
    where: { expiresAt: { lt: cutoff } },
  });
  return result.count;
}

// ---------------------------------------------------------------------------
// Error type
// ---------------------------------------------------------------------------

export class RateLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RateLimitError";
  }
}
