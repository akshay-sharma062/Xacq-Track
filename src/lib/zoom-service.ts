/**
 * D-35 — WebSocket Integration service.
 *
 * Manages the lifecycle of WebSocket-based integrations: CRUD for
 * WebSocketIntegration rows, connection management, event logging,
 * Zoom WebSocket subscription registration, and attendance reconciliation.
 */

import { PrismaClient } from "@prisma/client";
import type {
  WSIntegration,
  WSEventLog,
  ZoomWebinar,
  ZoomParticipant,
  ZoomAttendanceSession,
  AttendanceSummary,
  CreateIntegrationInput,
  UpdateIntegrationInput,
} from "@/lib/zoom-types";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function iso(d: Date | null | undefined): string | null {
  if (!d) return null;
  return d.toISOString();
}

function sanitizeCred(v: string | undefined | null): string | undefined {
  if (typeof v !== "string") return undefined;
  const t = v.trim();
  return t.length > 0 ? t : undefined;
}

// ---------------------------------------------------------------------------
// CRUD
// ---------------------------------------------------------------------------

export async function listIntegrations(
  prisma: PrismaClient,
  opts: { clientId?: string; clientIds?: string[] }
): Promise<WSIntegration[]> {
  const where: Record<string, unknown> = {};
  if (opts.clientId) {
    where.clientId = opts.clientId;
  } else if (opts.clientIds && opts.clientIds.length > 0) {
    where.clientId = { in: opts.clientIds };
  }

  const rows = await prisma.webSocketIntegration.findMany({
    where,
    orderBy: { createdAt: "desc" },
  });

  return rows.map((r) => ({
    id: r.id,
    clientId: r.clientId,
    platform: r.platform,
    name: r.name,
    accountId: r.accountId ?? null,
    status: r.status as WSIntegration["status"],
    clientIdCred: r.clientIdCred,
    clientSecretCred: r.clientSecretCred,
    accountIdCred: r.accountIdCred,
    wsEndpoint: r.wsEndpoint,
    subscriptionId: r.subscriptionId,
    lastConnectedAt: iso(r.lastConnectedAt),
    lastDisconnectedAt: iso(r.lastDisconnectedAt),
    lastEventAt: iso(r.lastEventAt),
    eventsTotal: r.eventsTotal,
    errorsTotal: r.errorsTotal,
    lastError: r.lastError,
    createdAt: iso(r.createdAt) ?? "",
    updatedAt: iso(r.updatedAt) ?? "",
  }));
}

export async function getIntegration(
  prisma: PrismaClient,
  id: string
): Promise<(WSIntegration & { clientName: string }) | null> {
  const r = await prisma.webSocketIntegration.findUnique({
    where: { id },
    include: { client: { select: { id: true, name: true } } },
  });
  if (!r) return null;

  return {
    id: r.id,
    clientId: r.clientId,
    platform: r.platform,
    name: r.name,
    accountId: r.accountId ?? null,
    status: r.status as WSIntegration["status"],
    clientIdCred: r.clientIdCred,
    clientSecretCred: r.clientSecretCred,
    accountIdCred: r.accountIdCred,
    wsEndpoint: r.wsEndpoint,
    subscriptionId: r.subscriptionId,
    lastConnectedAt: iso(r.lastConnectedAt),
    lastDisconnectedAt: iso(r.lastDisconnectedAt),
    lastEventAt: iso(r.lastEventAt),
    eventsTotal: r.eventsTotal,
    errorsTotal: r.errorsTotal,
    lastError: r.lastError,
    createdAt: iso(r.createdAt) ?? "",
    updatedAt: iso(r.updatedAt) ?? "",
    clientName: r.client.name,
  };
}

export async function createIntegration(
  prisma: PrismaClient,
  input: CreateIntegrationInput
): Promise<WSIntegration> {
  const data: Record<string, unknown> = {
    clientId: input.clientId,
    platform: input.platform,
    name: input.name,
    accountId: input.accountId ?? null,
    status: "disconnected" as const,
  };

  const cred = sanitizeCred(input.clientIdCred);
  const sec = sanitizeCred(input.clientSecretCred);
  const acc = sanitizeCred(input.accountIdCred);
  if (cred) data.clientIdCred = cred;
  if (sec) data.clientSecretCred = sec;
  if (acc) data.accountIdCred = acc;

  const r = await prisma.webSocketIntegration.create({
    data,
  });

  return {
    id: r.id,
    clientId: r.clientId,
    platform: r.platform,
    name: r.name,
    accountId: r.accountId ?? null,
    status: r.status as WSIntegration["status"],
    clientIdCred: r.clientIdCred,
    clientSecretCred: r.clientSecretCred,
    accountIdCred: r.accountIdCred,
    wsEndpoint: r.wsEndpoint,
    subscriptionId: r.subscriptionId,
    lastConnectedAt: iso(r.lastConnectedAt),
    lastDisconnectedAt: iso(r.lastDisconnectedAt),
    lastEventAt: iso(r.lastEventAt),
    eventsTotal: r.eventsTotal,
    errorsTotal: r.errorsTotal,
    lastError: r.lastError,
    createdAt: iso(r.createdAt) ?? "",
    updatedAt: iso(r.updatedAt) ?? "",
  };
}

export async function updateIntegration(
  prisma: PrismaClient,
  id: string,
  input: UpdateIntegrationInput
): Promise<WSIntegration | null> {
  const existing = await prisma.webSocketIntegration.findUnique({
    where: { id },
    select: { id: true },
  });
  if (!existing) return null;

  const data: Record<string, unknown> = {};
  if (input.name !== undefined) data.name = input.name;
  if (input.accountId !== undefined) data.accountId = input.accountId;
  if (input.clientIdCred !== undefined) data.clientIdCred = sanitizeCred(input.clientIdCred);
  if (input.clientSecretCred !== undefined) data.clientSecretCred = sanitizeCred(input.clientSecretCred);
  if (input.accountIdCred !== undefined) data.accountIdCred = sanitizeCred(input.accountIdCred);

  const r = await prisma.webSocketIntegration.update({
    where: { id },
    data: { ...data, updatedAt: new Date() },
  });

  return {
    id: r.id,
    clientId: r.clientId,
    platform: r.platform,
    name: r.name,
    accountId: r.accountId ?? null,
    status: r.status as WSIntegration["status"],
    clientIdCred: r.clientIdCred,
    clientSecretCred: r.clientSecretCred,
    accountIdCred: r.accountIdCred,
    wsEndpoint: r.wsEndpoint,
    subscriptionId: r.subscriptionId,
    lastConnectedAt: iso(r.lastConnectedAt),
    lastDisconnectedAt: iso(r.lastDisconnectedAt),
    lastEventAt: iso(r.lastEventAt),
    eventsTotal: r.eventsTotal,
    errorsTotal: r.errorsTotal,
    lastError: r.lastError,
    createdAt: iso(r.createdAt) ?? "",
    updatedAt: iso(r.updatedAt) ?? "",
  };
}

export async function deleteIntegration(
  prisma: PrismaClient,
  id: string
): Promise<boolean> {
  try {
    await prisma.webSocketIntegration.delete({ where: { id } });
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Connection status management
// ---------------------------------------------------------------------------

export async function setIntegrationStatus(
  prisma: PrismaClient,
  id: string,
  status: WSIntegration["status"],
  opts?: { error?: string | null }
): Promise<void> {
  const data: Record<string, unknown> = { status };
  if (status === "connected") {
    data.lastConnectedAt = new Date();
    // A successful (re)connect clears any stale error so the UI doesn't show
    // a lingering red "Connection closed (1000)" under a green Connected badge.
    data.lastError = null;
  } else if (
    status === "disconnected" ||
    status === "auth_failed" ||
    status === "config_error"
  ) {
    data.lastDisconnectedAt = new Date();
  }
  if (opts?.error !== undefined) {
    data.lastError = opts.error;
    if (opts.error && status !== "reconnecting" && status !== "connecting") {
      data.errorsTotal = { increment: 1 };
    }
  }

  await prisma.webSocketIntegration.update({
    where: { id },
    data: { ...data, updatedAt: new Date() },
  });
}

// ---------------------------------------------------------------------------
// Event logging
// ---------------------------------------------------------------------------

export async function logEvent(
  prisma: PrismaClient,
  integrationId: string,
  eventType: string,
  rawPayload: string,
  error?: string | null
): Promise<WSEventLog> {
  const r = await prisma.webSocketEventLog.create({
    data: {
      integrationId,
      eventType,
      rawPayload,
      processed: !error,
      error: error ?? null,
    },
  });

  // Update counters on the integration
  await prisma.webSocketIntegration.update({
    where: { id: integrationId },
    data: {
      eventsTotal: { increment: 1 },
      lastEventAt: new Date(),
      updatedAt: new Date(),
    },
  });

  return {
    id: r.id,
    integrationId: r.integrationId,
    eventType: r.eventType,
    rawPayload: r.rawPayload,
    processed: r.processed,
    error: r.error,
    receivedAt: iso(r.receivedAt) ?? "",
  };
}

// ---------------------------------------------------------------------------
// Event log queries
// ---------------------------------------------------------------------------

export async function getEventLogs(
  prisma: PrismaClient,
  integrationId: string,
  limit = 50
): Promise<WSEventLog[]> {
  const rows = await prisma.webSocketEventLog.findMany({
    where: { integrationId },
    orderBy: { receivedAt: "desc" },
    take: limit,
  });

  return rows.map((r) => ({
    id: r.id,
    integrationId: r.integrationId,
    eventType: r.eventType,
    rawPayload: r.rawPayload,
    processed: r.processed,
    error: r.error,
    receivedAt: iso(r.receivedAt) ?? "",
  }));
}

// ---------------------------------------------------------------------------
// Zoom webinar management
// ---------------------------------------------------------------------------

export async function listWebinars(
  prisma: PrismaClient,
  integrationId: string,
  clientId: string
): Promise<ZoomWebinar[]> {
  const rows = await prisma.zoomWebinar.findMany({
    where: { integrationId, clientId },
    orderBy: { startTime: "desc" },
  });

  return rows.map((r) => ({
    id: r.id,
    integrationId: r.integrationId,
    clientId: r.clientId,
    webinarId: r.webinarId,
    topic: r.topic,
    startTime: iso(r.startTime) ?? "",
    endTime: iso(r.endTime),
    status: r.status,
    registrantsCount: r.registrantsCount,
    participantsCount: r.participantsCount,
    attendeesCount: r.attendeesCount,
    rawMeta: r.rawMeta,
    createdAt: iso(r.createdAt) ?? "",
    updatedAt: iso(r.updatedAt) ?? "",
  }));
}

export async function getWebinar(
  prisma: PrismaClient,
  id: string
): Promise<(ZoomWebinar & { participants: ZoomParticipant[] }) | null> {
  const r = await prisma.zoomWebinar.findUnique({
    where: { id },
    include: {
      participants: {
        include: {
          sessions: {
            orderBy: { joinedAt: "asc" },
          },
        },
        orderBy: { joinTime: "desc" },
      },
    },
  });
  if (!r) return null;

  return {
    id: r.id,
    integrationId: r.integrationId,
    clientId: r.clientId,
    webinarId: r.webinarId,
    topic: r.topic,
    startTime: iso(r.startTime) ?? "",
    endTime: iso(r.endTime),
    status: r.status,
    registrantsCount: r.registrantsCount,
    participantsCount: r.participantsCount,
    attendeesCount: r.attendeesCount,
    rawMeta: r.rawMeta,
    createdAt: iso(r.createdAt) ?? "",
    updatedAt: iso(r.updatedAt) ?? "",
    participants: r.participants.map((p) => ({
      id: p.id,
      webinarId: p.webinarId,
      clientId: p.clientId,
      participantId: p.participantId,
      name: p.name,
      email: p.email,
      joinTime: iso(p.joinTime),
      leaveTime: iso(p.leaveTime),
      totalDuration: p.totalDuration,
      rejoins: p.rejoins,
      status: p.status,
      attendancePct: p.attendancePct,
      rawMeta: p.rawMeta,
      createdAt: iso(p.createdAt) ?? "",
      updatedAt: iso(p.updatedAt) ?? "",
    })),
  };
}

export async function getAttendanceSummary(
  prisma: PrismaClient,
  webinarId: string
): Promise<AttendanceSummary | null> {
  const webinar = await prisma.zoomWebinar.findUnique({
    where: { id: webinarId },
  });
  if (!webinar) return null;

  const participants = await prisma.zoomParticipant.findMany({
    where: { webinarId },
    include: {
      sessions: {
        orderBy: { joinedAt: "asc" },
      },
    },
  });

  const totalJoined = participants.filter(
    (p) => p.status === "present" || p.status === "completed"
  ).length;
  const currentlyPresent = participants.filter((p) => p.status === "present").length;
  const leftEarly = participants.filter(
    (p) => p.status === "left" && p.leaveTime && webinar.endTime && p.leaveTime < webinar.endTime
  ).length;
  const rejoinedCount = participants.filter((p) => p.rejoins > 0).length;
  const completedCount = participants.filter((p) => p.status === "completed").length;

  const durations = participants.filter((p) => p.totalDuration > 0).map((p) => p.totalDuration);
  const avgWatchDuration =
    durations.length > 0
      ? Math.round(durations.reduce((a, b) => a + b, 0) / durations.length)
      : 0;
  const maxWatchDuration = durations.length > 0 ? Math.max(...durations) : 0;

  // Attendance rate = joined / registrants
  const attendanceRate =
    webinar.registrantsCount > 0
      ? Math.round((totalJoined / webinar.registrantsCount) * 100)
      : 0;

  return {
    webinarId,
    webinarTopic: webinar.topic,
    totalRegistrants: webinar.registrantsCount,
    totalJoined,
    currentlyPresent,
    leftEarly,
    avgWatchDuration,
    maxWatchDuration,
    attendanceRate,
    rejoinedCount,
    completedCount,
    participants: participants.map((p) => ({
      id: p.id,
      webinarId: p.webinarId,
      clientId: p.clientId,
      participantId: p.participantId,
      name: p.name,
      email: p.email,
      joinTime: iso(p.joinTime),
      leaveTime: iso(p.leaveTime),
      totalDuration: p.totalDuration,
      rejoins: p.rejoins,
      status: p.status,
      attendancePct: p.attendancePct,
      rawMeta: p.rawMeta,
      createdAt: iso(p.createdAt) ?? "",
      updatedAt: iso(p.updatedAt) ?? "",
    })),
  };
}

// ---------------------------------------------------------------------------
// Attendance reconciliation
// ---------------------------------------------------------------------------

export async function reconcileWebinarAttendance(
  prisma: PrismaClient,
  webinarId: string
): Promise<{
  synced: number;
  updated: number;
  errors: string[];
}> {
  const webinar = await prisma.zoomWebinar.findUnique({
    where: { id: webinarId },
    include: { integration: true },
  });

  if (!webinar || !webinar.integration) {
    return { synced: 0, updated: 0, errors: ["Webinar not found"] };
  }

  // Use the Zoom REST API to fetch actual participant reports.
  // This reconciles our WebSocket event data against Zoom's ground truth.
  const integration = webinar.integration;
  const errors: string[] = [];

  try {
    // Get OAuth token
    const tokenRes = await fetch(
      "https://zoom.us/oauth/token?grant_type=account_credentials&account_id=" +
        encodeURIComponent(integration.accountIdCred || integration.accountId || ""),
      {
        method: "POST",
        headers: {
          Authorization:
            "Basic " +
            Buffer.from(
              `${integration.clientIdCred}:${integration.clientSecretCred}`
            ).toString("base64"),
          "Content-Type": "application/x-www-form-urlencoded",
        },
      }
    );

    if (!tokenRes.ok) {
      const errText = await tokenRes.text();
      errors.push(`OAuth token error: ${tokenRes.status} — ${errText}`);
      return { synced: 0, updated: 0, errors };
    }

    const tokenData = (await tokenRes.json()) as { access_token: string };
    const accessToken = tokenData.access_token;

    // Fetch participant report from Zoom API
    const reportUrl = `https://api.zoom.us/v2/report/webinars/${webinar.webinarId}/participants?page_size=100`;
    const reportRes = await fetch(reportUrl, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    });

    if (!reportRes.ok) {
      const errText = await reportRes.text();
      errors.push(`Zoom API error: ${reportRes.status} — ${errText}`);
      return { synced: 0, updated: 0, errors };
    }

    const reportData = (await reportRes.json()) as {
      participants: Array<{
        id: string;
        name: string;
        email: string;
        join_time: string;
        leave_time: string;
        duration: number;
        status: string;
      }>;
      total_records: number;
    };

    let updated = 0;
    for (const zp of reportData.participants) {
      const participant = await prisma.zoomParticipant.findFirst({
        where: { webinarId, participantId: zp.id },
      });

      if (participant) {
        // Update with Zoom's ground truth
        await prisma.zoomParticipant.update({
          where: { id: participant.id },
          data: {
            joinTime: zp.join_time ? new Date(zp.join_time) : null,
            leaveTime: zp.leave_time ? new Date(zp.leave_time) : null,
            totalDuration: zp.duration,
            status: zp.status === "in_meeting" ? "present" : "left",
            rawMeta: JSON.stringify(zp),
            updatedAt: new Date(),
          },
        });
        updated++;
      }
    }

    // Update webinar counts
    await prisma.zoomWebinar.update({
      where: { id: webinarId },
      data: {
        participantsCount: reportData.total_records,
        updatedAt: new Date(),
      },
    });

    return { synced: reportData.participants.length, updated, errors };
  } catch (e: unknown) {
    return {
      synced: 0,
      updated: 0,
      errors: [`Network/parse error: ${e instanceof Error ? e.message : String(e)}`],
    };
  }
}
