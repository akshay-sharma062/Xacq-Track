/**
 * Shared PBKDF2 password helpers (used by login, 2FA enrollment, password reset).
 *
 * Uses Web Crypto API (Node 22+ built-in) — no bcrypt dependency.
 */

const PBKDF2_ITERATIONS = 120_000;
const HASH_LENGTH = 32; // 256-bit
const SALT_LENGTH = 16; // 128-bit

function encodeBase64(buffer: ArrayBuffer): string {
  return Buffer.from(buffer).toString("base64url");
}

// NOTE: Buffer.from(.., "base64url") returns a view into a shared 8KB pool,
// so `.buffer` is NOT the decoded bytes — it's the whole pool. We must slice
// the exact length out with a Uint8Array view (byteOffset + length).
function decodeBase64(str: string): Uint8Array {
  const buf = Buffer.from(str, "base64url");
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.length);
}

/**
 * Hash a plaintext password with PBKDF2-SHA256.
 * Returns a string of the form: pbkdf2_sha256$<iterations>$<salt>$<hash>
 */
export async function hashPassword(password: string): Promise<string> {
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

/**
 * Verify a plaintext password against a stored hash.
 * Uses constant-time comparison via XOR loop.
 */
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split("$");
  if (parts.length !== 4 || parts[0] !== "pbkdf2_sha256") return false;
  const [, iterStr, saltB64, expectedB64] = parts;
  const iterations = Number(iterStr);
  const salt = new Uint8Array(decodeBase64(saltB64));
  const expected = new Uint8Array(decodeBase64(expectedB64));
  const enc = new TextEncoder();
  const keyMaterial = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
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
