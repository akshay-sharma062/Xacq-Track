/**
 * D-35 — Zoom WebSocket Integration types.
 *
 * TypeScript interfaces for the Zoom WebSocket module.
 */

/** Connection status for a WebSocket integration. */
export type WSIntegrationStatus =
  | "connected"
  | "connecting"
  | "disconnected"
  | "reconnecting"
  | "auth_failed"
  | "config_error";

/** A configured WebSocket integration. */
export interface WSIntegration {
  id: string;
  clientId: string;
  platform: string;
  name: string;
  accountId: string | null;
  status: WSIntegrationStatus;
  clientIdCred: string | null;
  clientSecretCred: string | null;
  accountIdCred: string | null;
  wsEndpoint: string | null;
  subscriptionId: string | null;
  lastConnectedAt: string | null;
  lastDisconnectedAt: string | null;
  lastEventAt: string | null;
  eventsTotal: number;
  errorsTotal: number;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
  // Populated by the admin listing page (not persisted columns):
  clientName?: string;
  eventLogsCount?: number;
  webinarsCount?: number;
}

/** Event log entry for a WebSocket integration. */
export interface WSEventLog {
  id: string;
  integrationId: string;
  eventType: string;
  rawPayload: string;
  processed: boolean;
  error: string | null;
  receivedAt: string;
}

/** Zoom webinar metadata. */
export interface ZoomWebinar {
  id: string;
  integrationId: string;
  clientId: string;
  webinarId: string;
  topic: string;
  startTime: string;
  endTime: string | null;
  status: string;
  registrantsCount: number;
  participantsCount: number;
  attendeesCount: number;
  rawMeta: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Zoom webinar participant. */
export interface ZoomParticipant {
  id: string;
  webinarId: string;
  clientId: string;
  participantId: string;
  name: string | null;
  email: string | null;
  joinTime: string | null;
  leaveTime: string | null;
  totalDuration: number;
  rejoins: number;
  status: string;
  attendancePct: number | null;
  rawMeta: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Individual attendance session (one join/leave pair). */
export interface ZoomAttendanceSession {
  id: string;
  participantId: string;
  webinarId: string;
  clientId: string;
  joinedAt: string;
  leftAt: string | null;
  durationSeconds: number;
  createdAt: string;
}

/** Attendance summary for a webinar. */
export interface AttendanceSummary {
  webinarId: string;
  webinarTopic: string;
  totalRegistrants: number;
  totalJoined: number;
  currentlyPresent: number;
  leftEarly: number;
  avgWatchDuration: number;
  maxWatchDuration: number;
  attendanceRate: number;
  rejoinedCount: number;
  completedCount: number;
  participants: ZoomParticipant[];
}

/** Create integration input. */
export interface CreateIntegrationInput {
  clientId: string;
  name: string;
  platform: string;
  accountId?: string;
  clientIdCred?: string;
  clientSecretCred?: string;
  accountIdCred?: string;
}

/** Update integration input. */
export interface UpdateIntegrationInput {
  name?: string;
  accountId?: string;
  clientIdCred?: string;
  clientSecretCred?: string;
  accountIdCred?: string;
}
