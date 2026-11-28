#!/usr/bin/env node
"use strict";

/**
 * Set a PBKDF2 password for an existing user (D-26 auth).
 *
 * Usage:
 *   pnpm set-password --email admin@xacqora.com --password newpass
 *
 * Stores: pbkdf2_sha256$120000$<base64url(salt)>$<base64url(digest)>
 * Matches hashPassword() in src/app/api/auth/login/route.ts.
 */

import { PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/prisma";

const PBKDF2_ITERATIONS = 120_000;
const HASH_LENGTH = 32;
const SALT_LENGTH = 16;

function encodeBase64(buffer: ArrayBuffer): string {
  return Buffer.from(buffer).toString("base64url");
}

async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(SALT_LENGTH));
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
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

function parseArgs() {
  const args = process.argv.slice(2);
  const out: Record<string, string> = {};
  for (let i = 0; i < args.length; i++) {
    if (args[i].startsWith("--")) {
      const key = args[i].slice(2);
      out[key] = args[i + 1] ?? "";
      i++;
    }
  }
  return out;
}

async function main() {
  const args = parseArgs();
  const email = args.email;
  const password = args.password;

  if (!email || !password) {
    console.error("Usage: pnpm set-password --email <email> --password <password> [--force]");
    process.exit(1);
  }

  const user = await prisma.user.findFirst({
    where: { email },
    select: { id: true, email: true, name: true, passwordHash: true },
  });

  if (!user) {
    console.error(`User not found: ${email}`);
    process.exit(1);
  }

  if (user.passwordHash && !args.force) {
    console.error(
      `User ${email} already has a password set. Use --force to overwrite.`,
    );
    process.exit(1);
  }

  const hash = await hashPassword(password);
  await prisma.user.update({
    where: { id: user.id },
    data: { passwordHash: hash },
  });

  console.log(`Password set for ${email} (${user.name}).`);
  console.log(`  Hash: ${hash.slice(0, 30)}...`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
