/**
 * D-35 — Zoom attendance tracking helpers.
 *
 * CRUD helpers for ZoomWebinar, ZoomParticipant, and ZoomAttendanceSession
 * models. Kept separate from the adapter so it can be imported by both
 * the WebSocket handler and the REST API routes.
 */

import { PrismaClient } from "@prisma/client";
import type { ZoomWebinar, ZoomParticipant } from "@/lib/zoom-types";

// ---------------------------------------------------------------------------
// Webinar helpers
// ---------------------------------------------------------------------------

export async function createWebinar(
  prisma: PrismaClient,
  data: {
    integrationId: string;
    clientId: string;
    webinarId: string;
    topic: string;
    startTime: Date;
    status: string;
    endTime?: Date;
    rawMeta?: string;
  }
): Promise<ZoomWebinar> {
  const r = await prisma.zoomWebinar.create({
    data: {
      integrationId: data.integrationId,
      clientId: data.clientId,
      webinarId: data.webinarId,
      topic: data.topic,
      startTime: data.startTime,
      status: data.status,
      endTime: data.endTime,
      rawMeta: data.rawMeta,
    },
  });

  return {
    id: r.id,
    integrationId: r.integrationId,
    clientId: r.clientId,
    webinarId: r.webinarId,
    topic: r.topic,
    startTime: r.startTime.toISOString(),
    endTime: r.endTime?.toISOString() ?? null,
    status: r.status,
    registrantsCount: r.registrantsCount,
    participantsCount: r.participantsCount,
    attendeesCount: r.attendeesCount,
    rawMeta: r.rawMeta,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

export async function updateWebinar(
  prisma: PrismaClient,
  id: string,
  data: {
    topic?: string;
    startTime?: Date;
    endTime?: Date;
    status?: string;
    registrantsCount?: number;
    participantsCount?: number;
    attendeesCount?: number;
    rawMeta?: string;
  }
): Promise<ZoomWebinar | null> {
  const r = await prisma.zoomWebinar.update({
    where: { id },
    data: { ...data, updatedAt: new Date() },
  });

  return {
    id: r.id,
    integrationId: r.integrationId,
    clientId: r.clientId,
    webinarId: r.webinarId,
    topic: r.topic,
    startTime: r.startTime.toISOString(),
    endTime: r.endTime?.toISOString() ?? null,
    status: r.status,
    registrantsCount: r.registrantsCount,
    participantsCount: r.participantsCount,
    attendeesCount: r.attendeesCount,
    rawMeta: r.rawMeta,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

// ---------------------------------------------------------------------------
// Participant helpers
// ---------------------------------------------------------------------------

export async function upsertParticipant(
  prisma: PrismaClient,
  data: {
    webinarId: string;
    clientId: string;
    participantId: string;
    name?: string | null;
    email?: string | null;
    joinTime?: Date | null;
    leaveTime?: Date | null;
    totalDuration?: number;
    rejoins?: number;
    status?: string;
    rawMeta?: string;
  }
): Promise<ZoomParticipant | null> {
  const existing = await prisma.zoomParticipant.findFirst({
    where: { webinarId: data.webinarId, participantId: data.participantId },
  });

  if (existing) {
    const updateData: Record<string, unknown> = { updatedAt: new Date() };
    if (data.name !== undefined) updateData.name = data.name;
    if (data.email !== undefined) updateData.email = data.email;
    if (data.joinTime !== undefined) updateData.joinTime = data.joinTime;
    if (data.leaveTime !== undefined) updateData.leaveTime = data.leaveTime;
    if (data.rawMeta !== undefined) updateData.rawMeta = data.rawMeta;
    if (data.status) updateData.status = data.status;
    if (data.totalDuration) updateData.totalDuration = { increment: data.totalDuration };
    if (data.rejoins) updateData.rejoins = { increment: data.rejoins };

    const r = await prisma.zoomParticipant.update({
      where: { id: existing.id },
      data: updateData,
    });

    return {
      id: r.id,
      webinarId: r.webinarId,
      clientId: r.clientId,
      participantId: r.participantId,
      name: r.name,
      email: r.email,
      joinTime: r.joinTime?.toISOString() ?? null,
      leaveTime: r.leaveTime?.toISOString() ?? null,
      totalDuration: r.totalDuration,
      rejoins: r.rejoins,
      status: r.status,
      attendancePct: r.attendancePct,
      rawMeta: r.rawMeta,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    };
  }

  const r = await prisma.zoomParticipant.create({
    data: {
      webinarId: data.webinarId,
      clientId: data.clientId,
      participantId: data.participantId,
      name: data.name ?? null,
      email: data.email ?? null,
      joinTime: data.joinTime ?? null,
      leaveTime: data.leaveTime ?? null,
      totalDuration: data.totalDuration ?? 0,
      rejoins: data.rejoins ?? 0,
      status: data.status ?? "absent",
      rawMeta: data.rawMeta,
    },
  });

  return {
    id: r.id,
    webinarId: r.webinarId,
    clientId: r.clientId,
    participantId: r.participantId,
    name: r.name,
    email: r.email,
    joinTime: r.joinTime?.toISOString() ?? null,
    leaveTime: r.leaveTime?.toISOString() ?? null,
    totalDuration: r.totalDuration,
    rejoins: r.rejoins,
    status: r.status,
    attendancePct: r.attendancePct,
    rawMeta: r.rawMeta,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

export async function recalculateAttendance(
  prisma: PrismaClient,
  webinarId: string
): Promise<void> {
  const participants = await prisma.zoomParticipant.findMany({
    where: { webinarId },
    include: { sessions: true },
  });

  const webinar = await prisma.zoomWebinar.findUnique({
    where: { id: webinarId },
  });

  if (!webinar) return;

  const webinarDurationMs =
    webinar.endTime && webinar.startTime
      ? webinar.endTime.getTime() - webinar.startTime.getTime()
      : 0;

  for (const p of participants) {
    const totalDuration = p.sessions.reduce((sum, s) => sum + s.durationSeconds, 0);
    const attendancePct =
      webinarDurationMs > 0
        ? Math.min(100, Math.round((totalDuration / (webinarDurationMs / 1000)) * 100))
        : 0;

    let status: string;
    if (p.leaveTime && webinar.endTime && p.leaveTime > webinar.endTime) {
      status = "completed";
    } else if (p.joinTime) {
      status = "left";
    } else {
      status = "absent";
    }

    await prisma.zoomParticipant.update({
      where: { id: p.id },
      data: { totalDuration, attendancePct, status },
    });
  }

  // Update webinar participant count
  const counts = {
    registrants: participants.length,
    participants: participants.filter((p) => p.status !== "absent").length,
    attendees: participants.filter((p) => p.attendancePct && p.attendancePct >= 80).length,
  };

  await prisma.zoomWebinar.update({
    where: { id: webinarId },
    data: {
      registrantsCount: counts.registrants,
      participantsCount: counts.participants,
      attendeesCount: counts.attendees,
    },
  });
}

// ---------------------------------------------------------------------------
// Attendance session helpers
// ---------------------------------------------------------------------------

export async function createAttendanceSession(
  prisma: PrismaClient,
  data: {
    participantId: string;
    webinarId: string;
    clientId: string;
    joinedAt: Date;
    leftAt?: Date;
    durationSeconds?: number;
  }
): Promise<ZoomParticipant["id"]> {
  const r = await prisma.zoomAttendanceSession.create({
    data: {
      participantId: data.participantId,
      webinarId: data.webinarId,
      clientId: data.clientId,
      joinedAt: data.joinedAt,
      leftAt: data.leftAt ?? null,
      durationSeconds: data.durationSeconds ?? 0,
    },
  });
  return r.id;
}

export async function closeAttendanceSession(
  prisma: PrismaClient,
  sessionId: string,
  leftAt: Date
): Promise<void> {
  const session = await prisma.zoomAttendanceSession.findUnique({
    where: { id: sessionId },
  });

  if (!session || session.leftAt) return;

  const duration = Math.round(
    (leftAt.getTime() - new Date(session.joinedAt).getTime()) / 1000
  );

  await prisma.zoomAttendanceSession.update({
    where: { id: sessionId },
    data: { leftAt, durationSeconds: Math.max(0, duration) },
  });

  // Update participant totals
  const participant = await prisma.zoomParticipant.findUnique({
    where: { id: session.participantId },
  });

  if (participant) {
    const newTotal = participant.totalDuration + Math.max(0, duration);
    await prisma.zoomParticipant.update({
      where: { id: participant.id },
      data: {
        totalDuration: newTotal,
        status: "left",
        leaveTime: leftAt,
      },
    });
  }
}
