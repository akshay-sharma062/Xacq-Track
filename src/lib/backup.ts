/**
 * Automated database backup module (D-xx).
 *
 * Supports:
 *   - SQLite (local dev): VACUUM INTO -> backup-<timestamp>.db
 *   - Postgres (prod):    pg_dump   -> backup-<timestamp>.sql
 *
 * All backups land under <cwd>/backups/. The caller is responsible for
 * invoking rotateBackups() after a successful createBackup() (runDailyBackup
 * does both).
 */

import fs from "fs/promises";
import path from "path";
import { exec } from "child_process";
import { promisify } from "util";

const execAsync = promisify(exec);

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const BACKUP_DIR = path.join(process.cwd(), "backups");
const DEFAULT_KEEP_DAYS = 7;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Ensure the backups/ directory exists. */
async function ensureBackupDir(): Promise<void> {
  await fs.mkdir(BACKUP_DIR, { recursive: true });
}

/** Compact ISO-8601 timestamp for filenames: 2026-01-15_093000 */
function fileTimestamp(): string {
  return new Date().toISOString().replace(/[:.]/g, "-").replace("T", "_").slice(0, 19);
}

/** Detect if DATABASE_URL targets SQLite (file:...) or Postgres. */
function isSqlite(): boolean {
  return process.env.DATABASE_URL?.startsWith("file:") ?? true;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export interface BackupInfo {
  path: string;
  size: number;
  date: Date;
}

/**
 * Create a backup of the current database.
 *
 * - SQLite:  VACUUM INTO 'backups/backup-<timestamp>.db'
 * - Postgres: pg_dump -> 'backups/backup-<timestamp>.sql'
 *
 * Returns the absolute file path of the new backup.
 */
export async function createBackup(): Promise<string> {
  await ensureBackupDir();
  const ts = fileTimestamp();

  if (isSqlite()) {
    // Resolve the DB path relative to cwd when it isn't already absolute.
    const raw = process.env.DATABASE_URL!.replace(/^file:/, "").replace(/\?.*$/, "");
    const absDb = path.isAbsolute(raw) ? raw : path.join(process.cwd(), raw);
    const backupPath = path.join(BACKUP_DIR, `backup-${ts}.db`);

    // VACUUM INTO must run inside a transaction on some SQLite builds;
    // $executeRaw handles that for us.
    const { prisma } = await import("./prisma");
    await prisma.$executeRawUnsafe(`VACUUM INTO '${backupPath.replace(/'/g, "''")}'`);

    // Verify the file was actually created (VACUUM INTO can silently fail on
    // read-only connections).
    const stat = await fs.stat(backupPath);
    if (stat.size === 0) {
      throw new Error(`VACUUM INTO produced a zero-byte file: ${backupPath}`);
    }

    return backupPath;
  }

  // Postgres branch.
  const url = new URL(process.env.DATABASE_URL!);
  const backupPath = path.join(BACKUP_DIR, `backup-${ts}.sql`);

  // pg_dump needs the password. Grab it from the URL if present so the caller
  // does not have to export PGPASSWORD separately.
  const env: Record<string, string> = { ...process.env };
  if (url.password) {
    env.PGPASSWORD = url.password;
    url.password = "";
  }

  // --no-password avoids a password prompt if PGPASSWORD is missing.
  await execAsync(`pg_dump --no-password "${url.toString()}" > "${backupPath.replace(/"/g, '\\"')}"`, {
    env,
    maxBuffer: 50 * 1024 * 1024, // large DBs
  });

  return backupPath;
}

/**
 * Delete backups older than `keepDays` days. Default: 7.
 */
export async function rotateBackups(keepDays: number = DEFAULT_KEEP_DAYS): Promise<void> {
  await ensureBackupDir();

  const cutoff = Date.now() - keepDays * 24 * 60 * 60 * 1000;

  let files: string[];
  try {
    files = await fs.readdir(BACKUP_DIR);
  } catch {
    // Directory doesn't exist yet — nothing to rotate.
    return;
  }

  let deleted = 0;
  for (const file of files) {
    if (!file.startsWith("backup-")) continue;
    const filePath = path.join(BACKUP_DIR, file);
    try {
      const stat = await fs.stat(filePath);
      if (stat.mtimeMs < cutoff) {
        await fs.unlink(filePath);
        deleted++;
      }
    } catch {
      // Skip unreadable entries.
    }
  }
}

/**
 * Quick integrity check: non-empty + valid header.
 *
 * - .db  → starts with "SQLite format 3"
 * - .sql → starts with "--"
 */
export async function verifyBackup(filePath: string): Promise<boolean> {
  try {
    const stat = await fs.stat(filePath);
    if (stat.size === 0) return false;
  } catch {
    return false; // file missing
  }

  if (filePath.endsWith(".db")) {
    const fd = await fs.open(filePath, "r");
    const buf = Buffer.alloc(16);
    const { bytesRead } = await fd.read(buf, 0, 16, 0);
    await fd.close();
    if (bytesRead < 16) return false;
    return buf.slice(0, bytesRead).toString("utf8").startsWith("SQLite format 3");
  }

  if (filePath.endsWith(".sql")) {
    const fd = await fs.open(filePath, "r");
    const buf = Buffer.alloc(10);
    const { bytesRead } = await fd.read(buf, 0, 10, 0);
    await fd.close();
    if (bytesRead < 10) return false;
    return buf.slice(0, bytesRead).toString("utf8").startsWith("--");
  }

  // Unknown extension — pass as long as it has content.
  return true;
}

/**
 * Convenience: create a backup, verify it, then rotate. Logs results via
 * console. Throws if the backup fails or the integrity check returns false.
 */
export async function runDailyBackup(): Promise<void> {
  const log = (...args: unknown[]) => console.log("[backup]", ...args);
  const err = (...args: unknown[]) => console.error("[backup]", ...args);

  try {
    const backupPath = await createBackup();
    log(`created: ${backupPath}`);

    const valid = await verifyBackup(backupPath);
    if (!valid) {
      const msg = `integrity check FAILED: ${backupPath}`;
      err(msg);
      throw new Error(msg);
    }
    log(`integrity OK`);

    await rotateBackups();
    log("rotation complete");
  } catch (e) {
    err(`FAILED: ${e instanceof Error ? e.message : e}`);
    throw e;
  }
}

/**
 * List all backups in the backups/ directory, newest first.
 */
export async function getBackupList(): Promise<BackupInfo[]> {
  await ensureBackupDir();

  let files: string[];
  try {
    files = await fs.readdir(BACKUP_DIR);
  } catch {
    return [];
  }

  const results: BackupInfo[] = [];
  for (const file of files) {
    if (!file.startsWith("backup-")) continue;
    const filePath = path.join(BACKUP_DIR, file);
    try {
      const stat = await fs.stat(filePath);
      results.push({
        path: filePath,
        size: stat.size,
        date: new Date(stat.mtime),
      });
    } catch {
      // Skip unreadable entries.
    }
  }

  // Newest first.
  results.sort((a, b) => b.date.getTime() - a.date.getTime());
  return results;
}
