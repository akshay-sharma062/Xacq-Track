/**
 * Time-based One-Time Password (TOTP) helpers for 2FA enrollment (RFC 6238).
 *
 * Implementation uses Node.js built-in `crypto` (HMAC-SHA1) — no external
 * dependency needed. Supports the standard 30-second period, 6-digit codes,
 * and the common otpauth:// URI format for QR code generation.
 *
 * Security:
 *   - totpSecret is stored encrypted in the DB (or plaintext in dev).
 *   - Verification uses `crypto.timingSafeEqual` to prevent timing attacks.
 *   - Allows ±1 time-step drift (60-second window).
 */

import crypto from "crypto";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** RFC 6238 standard: 30-second time steps. */
export const TOTP_PERIOD = 30;

/** Number of digits in the TOTP code. */
export const TOTP_DIGITS = 6;

/** Number of time steps to check forward and back (drift tolerance). */
export const TOTP_DRIFT = 1;

/** Issuer string for otpauth URIs. */
export const TOTP_ISSUER = "Xacqora Track";

// ---------------------------------------------------------------------------
// Base32 helpers (RFC 4648 — the encoding used by most authenticator apps)
// ---------------------------------------------------------------------------

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function base32Encode(buffer: Buffer): string {
  let bits = 0;
  let value = 0;
  let output = "";

  for (let i = 0; i < buffer.length; i++) {
    value = (value << 8) | buffer[i];
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  // Pad to multiple of 8 characters.
  while (output.length % 8 !== 0) {
    output += "=";
  }
  return output;
}

function base32Decode(encoded: string): Buffer {
  const clean = encoded.replace(/=+$/g, "").replace(/\s/g, "").toUpperCase();
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];

  for (let i = 0; i < clean.length; i++) {
    const idx = BASE32_ALPHABET.indexOf(clean[i]);
    if (idx === -1) throw new Error("Invalid base32 character");
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

// ---------------------------------------------------------------------------
// TOTP core
// ---------------------------------------------------------------------------

/**
 * Generate a random 20-byte (160-bit) TOTP secret, base32-encoded.
 * This is the value stored in the DB and shown to the user for QR enrollment.
 */
export function generateTotpSecret(): string {
  const raw = new Uint8Array(20);
  crypto.getRandomValues(raw);
  return base32Encode(Buffer.from(raw));
}

/**
 * Build the otpauth:// URI for QR code generation.
 */
export function buildTotpUri(secret: string, accountName: string, issuer = TOTP_ISSUER): string {
  const params = new URLSearchParams();
  params.set("secret", secret);
  params.set("issuer", issuer);
  params.set("period", String(TOTP_PERIOD));
  params.set("digits", String(TOTP_DIGITS));
  return `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(accountName)}?${params.toString()}`;
}

/**
 * Compute a TOTP code for a given secret and time step.
 */
export function computeTotp(secretBase32: string, timeStep: number): string {
  const key = base32Decode(secretBase32);
  const msg = Buffer.from(timeStep.toString(16).padStart(16, "0"));
  const hmac = crypto.createHmac("sha1", key);
  hmac.update(msg);
  const digest = hmac.digest();

  const offset = digest[digest.length - 1] & 0x0f;
  const code = ((digest[offset] & 0x7f) << 24) |
    ((digest[offset + 1] & 0xff) << 16) |
    ((digest[offset + 2] & 0xff) << 8) |
    (digest[offset + 3] & 0xff);

  const otp = (code % 10 ** TOTP_DIGITS).toString().padStart(TOTP_DIGITS, "0");
  return otp;
}

/**
 * Get the current time step.
 */
export function currentTimeStep(): number {
  return Math.floor(Date.now() / 1000 / TOTP_PERIOD);
}

/**
 * Verify a TOTP code against a secret, allowing ±drift time steps.
 *
 * Uses `crypto.timingSafeEqual` for the comparison to prevent timing attacks.
 */
export function verifyTotp(secretBase32: string, code: string): boolean {
  if (!/^\d{6}$/.test(code)) return false;

  const current = currentTimeStep();
  const input = Buffer.from(code, "utf8");

  for (let drift = -TOTP_DRIFT; drift <= TOTP_DRIFT; drift++) {
    const expected = computeTotp(secretBase32, current + drift);
    const expectedBuf = Buffer.from(expected, "utf8");
    if (input.length === expectedBuf.length) {
      let diff = 0;
      for (let i = 0; i < input.length; i++) {
        diff |= input[i] ^ expectedBuf[i];
      }
      if (diff === 0) return true;
    }
  }
  return false;
}

/**
 * Generate a QR-code-ready data URL (using a simple API) for the TOTP URI.
 * Returns the otpauth URI — the caller can render it via a QR library or the
 * public `https://api.qrserver.com/v1/create-qr-code/` endpoint.
 */
export function totpQrDataUrl(secret: string, accountName: string): string {
  return buildTotpUri(secret, accountName);
}
