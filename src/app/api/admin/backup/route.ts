/**
 * Admin backup API (D-xx).
 *
 *   GET  /api/admin/backup            — list existing backups
 *   POST /api/admin/backup            — create a new backup
 *   POST /api/admin/backup/rotate     — delete backups older than N days
 *
 * Requires owner or admin role.
 */

import { NextRequest, NextResponse } from "next/server";
import { gate } from "@/lib/api-utils";
import { createBackup, rotateBackups, verifyBackup, getBackupList } from "@/lib/backup";
import { auditAction } from "@/lib/security";
import fs from "fs/promises";

// ---------------------------------------------------------------------------
// GET — list backups
// ---------------------------------------------------------------------------

export async function GET(req: NextRequest) {
  const g = await gate("admin_backup");
  if ("error" in g) return NextResponse.json({ error: g.error }, { status: g.status });
  const s = g.session;

  const backups = await getBackupList();

  await auditAction(s, "", "view", "backup", "list", { count: backups.length });

  return NextResponse.json({ backups });
}

// ---------------------------------------------------------------------------
// POST — trigger backup or rotate
// ---------------------------------------------------------------------------

export async function POST(req: NextRequest) {
  const g = await gate("admin_backup");
  if ("error" in g) return NextResponse.json({ error: g.error }, { status: g.status });
  const s = g.session;

  const body = await req.json().catch(() => ({}));
  const action = typeof body.action === "string" ? body.action : "create";

  // --- Create backup --------------------------------------------------------

  if (action === "create" || action === undefined) {
    try {
      const backupPath = await createBackup();
      const valid = await verifyBackup(backupPath);
      const stat = await fs.stat(backupPath);

      await auditAction(s, "", "create", "backup", backupPath, { valid, size: stat.size });

      return NextResponse.json({ backupPath, valid, size: stat.size });
    } catch (e: any) {
      return NextResponse.json(
        { error: `backup failed: ${e?.message ?? e}` },
        { status: 500 }
      );
    }
  }

  // --- Rotate old backups ---------------------------------------------------

  if (action === "rotate") {
    const keepDays =
      typeof body.keepDays === "number" && body.keepDays > 0 ? body.keepDays : 7;

    await rotateBackups(keepDays);

    const remaining = await getBackupList();

    await auditAction(s, "", "delete", "backup", "rotate", { keepDays, remaining: remaining.length });

    return NextResponse.json({ rotated: true, keepDays, remaining: remaining.length });
  }

  return NextResponse.json(
    { error: "unknown action — use 'create' or 'rotate'" },
    { status: 400 }
  );
}
