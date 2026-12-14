/**
 * GET /api/app/alerts — health monitoring board.
 *
 * Returns a snapshot of system health indicators:
 *   - webhookFailures24h:     count of failed webhook events in the last 24h
 *   - queueAge:               age of the oldest unprocessed webhook in the queue
 *   - metaPullFailures7d:     count of Meta pull failures in the last 7 days
 *   - capiStuckEvents:        count of outbound CAPI events stuck in "sending" state
 *   - backupStatus:           last backup result (path, timestamp, valid)
 *   - tokenExpiryWarnings:    list of integrations whose token/secret is near expiry
 *
 * Auth: any authenticated role.
 */
import { NextRequest, NextResponse } from "next/server";
import { gate } from "@/lib/api-utils";
import { prisma } from "@/lib/prisma";
import fs from "fs/promises";

export async function GET(req: NextRequest) {
  const g = await gate("view");
  if ("error" in g) {
    return NextResponse.json({ error: g.error }, { status: g.status });
  }
  const session = g.session;

  const clientSet = await (await import("@/lib/api-utils")).visibleClients(session);
  const clientWhere = clientSet.length > 0 ? { clientId: { in: clientSet } } : {};

  const now = new Date();
  const dayMs = 86_400_000;

  // --- Webhook failures in last 24h ---
  const failed24h = await prisma.webhookLog.count({
    where: {
      ...clientWhere,
      status: "failed",
      receivedAt: { gte: new Date(now.getTime() - 24 * 60 * 60 * 1000) },
    },
  });

  // --- Queue age: oldest received (unprocessed) webhook ---
  const oldestQueued = await prisma.webhookLog.findFirst({
    where: {
      ...clientWhere,
      status: "received",
    },
    orderBy: { receivedAt: "asc" },
    select: { receivedAt: true },
  });
  const queueAgeMs = oldestQueued ? now.getTime() - oldestQueued.receivedAt.getTime() : 0;

  // --- Meta pull failures in last 7 days ---
  const metaFailures7d = await prisma.webhookLog.count({
    where: {
      ...clientWhere,
      platform: "meta",
      status: "failed",
      receivedAt: { gte: new Date(now.getTime() - 7 * dayMs) },
    },
  });

  // --- CAPI stuck events: sentToMeta=false or error rows older than 1h ---
  const capiStuck = await prisma.outboundEvent.count({
    where: {
      ...clientWhere,
      sentToMeta: false,
      createdAt: { lte: new Date(now.getTime() - 60 * 60 * 1000) },
    },
  });

  // --- Backup status: find most recent backup file ---
  let backupStatus: { lastBackup: string | null; lastBackupSize: number | null; lastBackupValid: boolean | null } = {
    lastBackup: null,
    lastBackupSize: null,
    lastBackupValid: null,
  };
  try {
    const { getBackupList } = await import("@/lib/backup");
    const backups = await getBackupList();
    if (backups.length > 0) {
      const latest = backups[0];
      backupStatus.lastBackup = latest.path;
      try {
        const stat = await fs.stat(latest.path);
        backupStatus.lastBackupSize = stat.size;
      } catch {
        // file may have been rotated away
      }
      backupStatus.lastBackupValid = latest.valid ?? null;
    }
  } catch {
    // backup module may not be configured — leave nulls
  }

  // --- Token expiry warnings: check integrations whose secrets may be stale ---
  // We surface webhook endpoints created > 90 days ago as a "stale secret" warning.
  const staleThreshold = new Date(now.getTime() - 90 * dayMs);
  const staleEndpoints = await prisma.webhookEndpoint.findMany({
    where: {
      ...(clientWhere.clientId ? { clientId: { in: clientWhere.clientId } } : {}),
      createdAt: { lte: staleThreshold },
      endpointSecret: { not: "" },
    },
    select: { id: true, label: true, platform: true, clientId: true, createdAt: true },
    take: 20,
  });

  return NextResponse.json({
    generatedAt: now.toISOString(),
    webhookFailures24h: failed24h,
    queueAgeMs,
    queueAgeHuman: humanDuration(queueAgeMs),
    metaPullFailures7d: metaFailures7d,
    capiStuckEvents: capiStuck,
    backupStatus,
    tokenExpiryWarnings: staleEndpoints.map((ep) => ({
      endpointId: ep.id,
      platform: ep.platform,
      label: ep.label,
      clientId: ep.clientId,
      createdAt: ep.createdAt.toISOString(),
      daysSinceCreation: Math.floor((now.getTime() - ep.createdAt.getTime()) / dayMs),
    })),
  });
}

/** Format milliseconds into a human-readable duration string. */
function humanDuration(ms: number): string {
  if (ms <= 0) return "0s";
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ${minutes % 60}m`;
  const days = Math.floor(hours / 24);
  return `${days}d ${hours % 24}h`;
}
