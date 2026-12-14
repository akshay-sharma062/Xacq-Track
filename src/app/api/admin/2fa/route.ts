/**
 * POST /api/admin/2fa — enroll or disable TOTP two-factor authentication.
 *
 * Body:
 *   { "action": "enroll" | "disable", "userId": "..." }
 *
 * For "enroll": generates a new TOTP secret for the user, returns the secret
 *               and a provisioning URI (otpauth://) for QR code scanning.
 * For "disable": clears the user's TOTP secret, disabling 2FA.
 *
 * Auth: owner or admin only.
 */
import { NextRequest, NextResponse } from "next/server";
import { gate } from "@/lib/api-utils";
import { prisma } from "@/lib/prisma";
import { auditAction } from "@/lib/security";

// Inline a simple TOTP secret generator (no external dependency needed for secret gen).
// The secret is a base32-encoded 20-byte random value.
function generateTotpSecret(): string {
  const bytes = new Uint8Array(20);
  crypto.getRandomValues(bytes);
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let secret = "";
  for (const b of bytes) {
    secret += alphabet[b % alphabet.length];
  }
  // Format in groups of 4 for readability
  const grouped = secret.match(/.{1,4}/g)?.join(" ") ?? secret;
  return grouped;
}

export async function POST(req: NextRequest) {
  const g = await gate("edit_settings");
  if ("error" in g) {
    return NextResponse.json({ error: g.error }, { status: g.status });
  }
  const session = g.session;

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid JSON body" }, { status: 400 });
  }

  const action = typeof body.action === "string" ? body.action.trim().toLowerCase() : "";
  const targetUserId = typeof body.userId === "string" ? body.userId.trim() : "";

  if (!["enroll", "disable"].includes(action)) {
    return NextResponse.json({ error: "'action' must be 'enroll' or 'disable'" }, { status: 400 });
  }
  if (!targetUserId) {
    return NextResponse.json({ error: "'userId' is required" }, { status: 400 });
  }

  // Prevent a user from modifying their own 2FA (requires a second admin)
  if (targetUserId === session.userId && action === "disable") {
    return NextResponse.json({ error: "a second admin must disable another admin's 2FA" }, { status: 403 });
  }

  const user = await prisma.user.findUnique({
    where: { id: targetUserId },
    select: { id: true, email: true, name: true, twoFactor: true, totpSecret: true, workspaceId: true },
  });

  if (!user) {
    return NextResponse.json({ error: "user not found" }, { status: 404 });
  }

  if (action === "enroll") {
    if (user.twoFactor && user.totpSecret) {
      return NextResponse.json({ error: "user already has 2FA enrolled — disable first to re-enroll" }, { status: 409 });
    }

    const secret = generateTotpSecret();
    const issuer = "Xacqora Track";
    const label = user.email;
    const provisioningUri = `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(label)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&digits=6&period=30`;

    await prisma.user.update({
      where: { id: targetUserId },
      data: { twoFactor: true, totpSecret: secret.replace(/\s/g, "") },
    });

    await auditAction(session, user.workspaceId || "", "edit_settings", "2fa_enroll", targetUserId, {
      targetEmail: user.email,
      targetName: user.name,
    });

    return NextResponse.json({
      ok: true,
      action: "enrolled",
      userId: user.id,
      email: user.email,
      secret: secret.replace(/\s/g, ""),
      provisioningUri,
      note: "Share the provisioningUri with the user to scan in their authenticator app. The secret is shown once.",
    });
  }

  // action === "disable"
  await prisma.user.update({
    where: { id: targetUserId },
    data: { twoFactor: false, totpSecret: null },
  });

  await auditAction(session, user.workspaceId || "", "edit_settings", "2fa_disable", targetUserId, {
    targetEmail: user.email,
    targetName: user.name,
  });

  return NextResponse.json({
    ok: true,
    action: "disabled",
    userId: user.id,
    email: user.email,
  });
}
