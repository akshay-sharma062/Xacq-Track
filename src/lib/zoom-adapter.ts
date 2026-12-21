/**
 * D-35 — Zoom WebSocket adapter.
 *
 * Handles:
 * 1. OAuth token management (account-level OAuth app)
 * 2. WebSocket subscription creation via Zoom REST API
 * 3. WebSocket connection lifecycle (connect, heartbeat, reconnect)
 * 4. Event processing (parse Zoom events into internal format)
 * 5. Attendance tracking (join/leave/duration/reconciliation)
 *
 * Zoom WebSocket API documentation:
 * https://developers.zoom.us/docs/events/websockets/
 *
 * Zoom OAuth (Account-level app):
 * - Client ID + Client Secret + Account ID
 * - Token endpoint: POST https://zoom.us/oauth/token?grant_type=account_credentials&account_id=<id>
 * - Auth header: Basic base64(client_id:client_secret)
 *
 * WebSocket subscription:
 * - Create: POST https://api.zoom.us/v2/webhooks/subscriptions
 * - Connect to: wss://events.zoom.us/ws?subscriptionId=<id>
 * - Events: JSON frames over WebSocket
 */

import WebSocket from "ws";
import { randomBytes } from "node:crypto";
import https from "node:https";
import type {
  WSIntegration,
  WSEventLog,
  ZoomWebinar,
  ZoomParticipant,
  ZoomAttendanceSession,
} from "@/lib/zoom-types";
import {
  setIntegrationStatus,
  logEvent,
  getIntegration,
  listWebinars,
  getAttendanceSummary,
  reconcileWebinarAttendance,
} from "@/lib/zoom-service";
import { createWebinar, upsertParticipant, createAttendanceSession } from "@/lib/zoom-attendance";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface ZoomOAuthToken {
  access_token: string;
  token_type: string;
  expires_in: number;
  scope: string;
}

interface ZoomSubscriptionResponse {
  subscriptionId: string;
  wsUrl: string;
  eventTypes: string[];
}

interface ZoomEventHeader {
  event: string;
  eventId: string;
  messageTime: string;
}

interface ZoomEventPayload {
  accountId: string;
  object: Record<string, unknown>;
}

interface ZoomParticipantEvent {
  id: string;
  name: string;
  email: string;
  join_time?: string;
  leave_time?: string;
  duration?: number;
  status?: string;
}

interface ZoomWebinarEvent {
  id: string;
  topic: string;
  start_time: string;
  end_time?: string;
  status: string;
  type?: string;
  occurrences?: Array<{ start_time: string; end_time: string }>;
}

// ---------------------------------------------------------------------------
// Zoom WebSocket Manager (singleton per integration)
// ---------------------------------------------------------------------------

type StatusHandler = (status: string, error?: string) => void;
type EventHandler = (eventType: string, payload: unknown) => void;

export class ZoomWebSocketManager {
  private integration: WSIntegration;
  private prisma: any;
  private ws: WebSocket | null = null;
  private reconnectAttempts = 0;
  // Long-lived integration: keep retrying (backoff caps at 60s) rather than
  // giving up after a handful of attempts. ~8h of retries at the cap.
  private maxReconnectAttempts = 500;
  private reconnectDelayMs = 1000;
  private maxReconnectDelayMs = 60000;
  // Zoom's per-subscription reconnect rate-limit: don't retry before this instant.
  private rateLimitedUntil = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  // Reset the backoff counter only after a connection has stayed open this long.
  // A rapid open→close loop (Zoom "online too frequently") must NOT reset it.
  private stableForMs = 30000;
  private stableTimer: ReturnType<typeof setTimeout> | null = null;
  private token: { token: string; expiresAt: number } | null = null;
  private subscriptionId: string | null = null;
  private statusHandlers: StatusHandler[] = [];
  private eventHandlers: EventHandler[] = [];
  private isShuttingDown = false;

  constructor(integration: WSIntegration, prisma: any) {
    this.integration = integration;
    this.prisma = prisma;
  }

  // ---------------------------------------------------------------------------
  // Lifecycle
  // ---------------------------------------------------------------------------

  /**
   * Connect. `manual` (default true) = user/API-initiated → resets backoff.
   * Auto-reconnects call with `{ manual: false }` so the exponential backoff
   * keeps accumulating and doesn't hammer Zoom.
   */
  async connect(opts: { manual?: boolean } = { manual: true }): Promise<{ ok: boolean; error?: string }> {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      return { ok: true };
    }

    this.isShuttingDown = false;
    if (opts.manual) this.reconnectAttempts = 0;
    this.notifyStatus("connecting");

    try {
      const token = await this.fetchOAuthToken();
      if (!token) {
        const err = "OAuth failed — check Client ID, Secret, Account ID in .env";
        this.notifyStatus("auth_failed", err);
        await setIntegrationStatus(this.prisma, this.integration.id, "auth_failed", { error: err });
        return { ok: false, error: err };
      }
      this.token = token;

      const wsUrl = this.integration.wsEndpoint || `wss://ws.zoom.us/ws?subscriptionId=${this.integration.subscriptionId}`;
      console.log(`[ZoomWS] Connecting to: ${wsUrl}`);
      await this.connectWebSocket(wsUrl, token.token);
      return { ok: true };
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      console.error(`[ZoomWS] Connection failed: ${msg}`);
      this.notifyStatus("auth_failed", msg);
      await setIntegrationStatus(this.prisma, this.integration.id, "auth_failed", { error: msg });
      return { ok: false, error: msg };
    }
  }

  disconnect(): void {
    this.isShuttingDown = true;
    this.clearTimers();

    if (this.ws) {
      this.ws.removeAllListeners();
      if (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING) {
        this.ws.close(1000, "client disconnect");
      }
      this.ws = null;
    }

    setIntegrationStatus(this.prisma, this.integration.id, "disconnected")
      .catch(() => {});
  }

  onStatusChange(handler: StatusHandler): void {
    this.statusHandlers.push(handler);
  }

  onEvent(handler: EventHandler): void {
    this.eventHandlers.push(handler);
  }

  // ---------------------------------------------------------------------------
  // OAuth
  // ---------------------------------------------------------------------------

  private async fetchOAuthToken(): Promise<{ token: string; expiresAt: number } | null> {
    const cred = (this.integration.clientIdCred || "").trim();
    const sec = (this.integration.clientSecretCred || "").trim();
    const accountId = (this.integration.accountIdCred || this.integration.accountId || "").trim();

    if (!cred || !sec || !accountId) {
      console.error(`[ZoomWS] Missing: cred=${!!cred} sec=${!!sec} accountId=${!!accountId}`);
      return null;
    }

    const basic = Buffer.from(`${cred}:${sec}`).toString("base64");
    const url = new URL("https://zoom.us/oauth/token");
    url.searchParams.set("grant_type", "account_credentials");
    url.searchParams.set("account_id", accountId);
    const bodyStr = url.searchParams.toString();

    console.log(`[ZoomWS] OAuth attempt: clientId=${cred.substring(0, 4)}**** accountId=${accountId}`);

    const result = await new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = https.request({
        hostname: url.hostname,
        port: 443,
        path: url.pathname + "?" + bodyStr,
        method: "POST",
        headers: {
          Authorization: `Basic ${basic}`,
          "Content-Type": "application/x-www-form-urlencoded",
        },
      }, (res: any) => {
        let body = "";
        res.on("data", (chunk: string) => { body += chunk; });
        res.on("end", () => resolve({ status: res.statusCode, body }));
      });
      req.on("error", (e: any) => reject(new Error(`https error: ${e.message}`)));
      req.setTimeout(15000, () => { req.destroy(); reject(new Error("OAuth timeout (15s)")); });
      req.end();
    });

    if (result.status !== 200) {
      console.error(`[ZoomWS] OAuth ${result.status}: ${result.body}`);
      return null;
    }

    const data = JSON.parse(result.body) as ZoomOAuthToken;
    const expiresAt = Date.now() + (data.expires_in - 300) * 1000;
    return { token: data.access_token, expiresAt };
  }

  private async getValidToken(): Promise<string | null> {
    if (this.token && Date.now() < this.token.expiresAt) {
      return this.token.token;
    }
    this.token = await this.fetchOAuthToken();
    return this.token?.token ?? null;
  }

  // ---------------------------------------------------------------------------
  // Subscription management
  // ---------------------------------------------------------------------------

  private async ensureSubscription(token: string): Promise<ZoomSubscriptionResponse | null> {
    // If we already have a stored subscription ID, try to verify it
    if (this.integration.subscriptionId) {
      const verified = await this.verifySubscription(token, this.integration.subscriptionId);
      if (verified) {
        return {
          subscriptionId: this.integration.subscriptionId,
          wsUrl: this.integration.wsEndpoint || `wss://events.zoom.us/ws?subscriptionId=${this.integration.subscriptionId}`,
          eventTypes: this.getEventTypesForPlatform(this.integration.platform),
        };
      }
    }

    // Create a new subscription
    return this.createSubscription(token);
  }

  private async verifySubscription(token: string, subId: string): Promise<boolean> {
    try {
      const res = await fetch(
        `https://api.zoom.us/v2/webhooks/subscriptions/${subId}`,
        {
          headers: { Authorization: `Bearer ${token}` },
        }
      );
      if (res.ok) return true;
      if (res.status === 404) return false;
      // Other errors: assume valid
      return true;
    } catch {
      return false;
    }
  }

  private async createSubscription(token: string): Promise<ZoomSubscriptionResponse | null> {
    const eventTypes = this.getEventTypesForPlatform(this.integration.platform);

    // Zoom requires an HTTPS endpoint URL for webhook delivery even when
    // we primarily use WebSocket. We use a no-op local URL — the WS events
    // are the primary delivery; this is just for Zoom's requirement.
    const res = await fetch("https://api.zoom.us/v2/webhooks/subscriptions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        event_types: eventTypes,
        scopes: [{ method: "by_account", account_id: this.integration.accountIdCred || this.integration.accountId || "" }],
        payload_url: "https://events.zoom.us/ws", // required but WS is primary
      }),
    });

    if (!res.ok) {
      const errText = await res.text();
      console.error(`[ZoomWS] Subscription creation failed: ${res.status} ${errText}`);
      return null;
    }

    const data = (await res.json()) as ZoomSubscriptionResponse;
    return {
      subscriptionId: data.subscriptionId,
      wsUrl: data.wsUrl || `wss://events.zoom.us/ws?subscriptionId=${data.subscriptionId}`,
      eventTypes: data.eventTypes,
    };
  }

  private getEventTypesForPlatform(platform: string): string[] {
    if (platform === "zoom") {
      return [
        "meeting.registrant_created",
        "meeting.registrant_updated",
        "meeting.registrant_approved",
        "meeting.registrant_denied",
        "meeting.participant_joined",
        "meeting.participant_left",
        "meeting.started",
        "meeting.ended",
        "meeting.participant_joined_breakout_room",
        "meeting.participant_left_breakout_room",
        "meeting.recording_completed",
      ];
    }
    return [];
  }

  // ---------------------------------------------------------------------------
  // WebSocket connection
  // ---------------------------------------------------------------------------

  private async connectWebSocket(wsUrl: string, token?: string): Promise<void> {
    return new Promise((resolve, reject) => {
      try {
        const authToken = token || this.token?.token || "";
        this.ws = new WebSocket(wsUrl, {
          headers: {
            // Zoom WS auth header is `access_token` (lowercase, raw token, no "Bearer ").
            // "Authorization: Bearer ..." and "Access-Token" are both ignored by Zoom.
            access_token: authToken,
          },
        });

        const timeout = setTimeout(() => {
          reject(new Error("WebSocket connection timeout (10s)"));
        }, 10000);

        this.ws.on("open", () => {
          clearTimeout(timeout);
          console.log(`[ZoomWS] Connected to ${wsUrl}`);
          // Don't reset backoff here — the socket may be rejected within a
          // second (Zoom "online too frequently"). Only a connection that
          // stays open for `stableForMs` clears the counter.
          this.startPing();
          this.stableTimer = setTimeout(() => {
            this.stableTimer = null;
            this.reconnectAttempts = 0;
            console.log("[ZoomWS] Connection stable, reset backoff");
          }, this.stableForMs);
          setIntegrationStatus(this.prisma, this.integration.id, "connected")
            .then(() => resolve())
            .catch(() => resolve());
        });

        this.ws.on("message", async (data: Buffer) => {
          try {
            const raw = data.toString("utf-8");
            await this.handleMessage(raw);
          } catch (e) {
            console.error("[ZoomWS] Message handling error:", e);
          }
        });

        this.ws.on("ping", () => {
          if (this.ws) this.ws.pong();
        });

        this.ws.on("pong", () => {
          // Connection is alive
        });

        this.ws.on("close", (code, reason) => {
          console.log(`[ZoomWS] Closed: ${code} ${reason.toString()}`);
          this.ws = null;
          this.stopPing();
          this.clearStableTimer();

          if (!this.isShuttingDown) {
            const err = `Connection closed (${code})`;
            this.notifyStatus("reconnecting", err);
            setIntegrationStatus(this.prisma, this.integration.id, "reconnecting", { error: err })
              .catch(() => {});
            this.scheduleReconnect();
          }
        });
      } catch (e) {
        reject(e);
      }
    });
  }

  private async handleMessage(raw: string): Promise<void> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      // Non-JSON frame (could be a ping/control frame)
      return;
    }

    const obj = parsed as Record<string, unknown>;

    // Top-level event frame: { event, payload, event_ts }
    if (typeof obj.event === "string" && obj.payload) {
      await this.processEventFrame(obj);
      return;
    }

    // Control / handshake frame: { module, success, content, header }.
    // On this endpoint Zoom delivers real events stringified inside `content`,
    // so the control handler is responsible for unwrapping + dispatching them.
    await this.handleControlFrame(obj);
  }

  /**
   * Log + process a single Zoom event frame. `obj` may be the raw frame
   * ({ event, payload, event_ts }) or the object parsed out of `content`.
   */
  private async processEventFrame(obj: Record<string, unknown>): Promise<void> {
    const event = String(obj.event);
    const payload = (obj.payload || { object: {} }) as ZoomEventPayload;

    await logEvent(this.prisma, this.integration.id, event, JSON.stringify(obj));
    await this.processEvent(
      { event, eventId: "", messageTime: String(obj.event_ts ?? "") },
      payload
    );
    this.notifyEvent(event, obj);
  }

  /**
   * Handle Zoom WS control / handshake frames (module:"build_connection").
   *
   * Two things ride inside these frames and both must be handled:
   *  1. Real webinar/meeting events arrive *stringified* in `content`
   *     (e.g. content = '{"event":"meeting.started","payload":{...}}').
   *     Unwrap + dispatch them so they reach the log / DB / handlers.
   *  2. Reconnect rate-limit notices ("please wait N seconds") — captured
   *     into `rateLimitedUntil` so the backoff can respect the window.
   */
  private async handleControlFrame(obj: Record<string, unknown>): Promise<void> {
    const content = obj.content;

    // Unwrap a real event frame carried as a JSON string in `content`.
    if (typeof content === "string" && content.trim().startsWith("{")) {
      try {
        const inner = JSON.parse(content);
        if (inner && typeof inner.event === "string" && inner.payload) {
          await this.processEventFrame(inner);
          return;
        }
      } catch {
        // Not valid JSON / not an event — fall through to rate-limit parsing.
      }
    }

    const contentStr = String(content ?? "");

    if (obj.success === true) {
      console.log(`[ZoomWS] Control frame: ${contentStr}`);
      return;
    }

    console.warn(`[ZoomWS] Control frame (failure): ${contentStr}`);

    // Zoom: "Online too frequently, please wait N seconds and try again<subId>"
    const m = /wait\s+(\d+)\s+seconds?/i.exec(contentStr);
    if (m) {
      const waitSec = parseInt(m[1], 10);
      this.rateLimitedUntil = Date.now() + (waitSec + 2) * 1000;
      console.log(`[ZoomWS] Rate-limited; backing off until ${new Date(this.rateLimitedUntil).toISOString()}`);
    }
  }

  private async processEvent(header: ZoomEventHeader, payload: ZoomEventPayload): Promise<void> {
    const event = header.event;
    const obj = payload.object as Record<string, unknown>;

    try {
      // Zoom emits both `meeting.*` (type 1/2) and `webinar.*` (type 5) event
      // names. They share the same payload shape, so route each to the same
      // handler.
      switch (event) {
        case "meeting.registrant_created":
        case "meeting.registrant_updated":
        case "meeting.registrant_approved":
        case "meeting.registrant_denied":
        case "webinar.registration_created":
        case "webinar.registration_updated":
        case "webinar.registration_approved":
        case "webinar.registration_denied":
          await this.handleRegistrantEvent(event, obj);
          break;

        case "meeting.participant_joined":
        case "webinar.participant_joined":
          await this.handleParticipantJoin(obj);
          break;

        case "meeting.participant_left":
        case "webinar.participant_left":
          await this.handleParticipantLeave(obj);
          break;

        case "meeting.started":
        case "webinar.started":
          await this.handleMeetingStarted(obj);
          break;

        case "meeting.ended":
        case "webinar.ended":
          await this.handleMeetingEnded(obj);
          break;

        case "meeting.recording_completed":
        case "webinar.recording_completed":
          await this.handleRecordingCompleted(obj);
          break;

        case "meeting.created":
        case "webinar.created":
          // Record the meeting/webinar row so later participant events have a
          // home; it is not live yet, so keep status "scheduled".
          await this.handleMeetingStarted(obj, "scheduled");
          break;

        default:
          console.log(`[ZoomWS] Unhandled event: ${event}`);
      }
    } catch (e) {
      console.error(`[ZoomWS] Error processing ${event}:`, e);
      await logEvent(this.prisma, this.integration.id, event, JSON.stringify(payload), e instanceof Error ? e.message : String(e));
    }
  }

  // ---------------------------------------------------------------------------
  // Event handlers
  // ---------------------------------------------------------------------------

  private async handleRegistrantEvent(eventType: string, obj: Record<string, unknown>): Promise<void> {
    const webinarId = String(obj.meeting_id || obj.id || "");
    if (!webinarId) return;

    const webinar = await this.upsertWebinar(webinarId, obj);
    if (!webinar) return;

    const registrant = obj.registrant as ZoomParticipantEvent & Record<string, unknown> | undefined;
    if (!registrant) return;

    // Webinar registrants carry first_name/last_name; meetings use `name`.
    const full =
      registrant.name ||
      [registrant.first_name, registrant.last_name].filter(Boolean).join(" ") ||
      undefined;

    // A registrant may be keyed by .id, .user_id, or fall back to email —
    // never create a row with an empty participantId.
    const regId =
      registrant.id ||
      (registrant as Record<string, unknown>).user_id ||
      (registrant as Record<string, unknown>).participant_uuid ||
      registrant.email;
    if (!regId) return;

    await upsertParticipant(this.prisma, {
      webinarId: webinar.id,
      clientId: this.integration.clientId,
      participantId: String(regId),
      name: full,
      email: (registrant.email as string) || undefined,
      rawMeta: JSON.stringify(registrant),
    });
  }

  private async handleParticipantJoin(obj: Record<string, unknown>): Promise<void> {
    const webinarId = String(obj.meeting_id || obj.id || "");
    const participant = obj.participant as ZoomParticipantEvent | undefined;
    if (!webinarId || !participant) return;

    const webinar = await this.upsertWebinar(webinarId, obj);
    if (!webinar) return;

    const joinTime = participant.join_time ? new Date(participant.join_time) : new Date();

    // Webinar participant objects use `user_name`; meetings use `name`.
    const pRaw = participant as Record<string, unknown>;
    const pName =
      pRaw.name ||
      pRaw.user_name ||
      undefined;

    // Resolve a stable participant id. Zoom webinar participant objects
    // may carry .id or .user_id — never create a row with an empty id.
    const partId = pRaw.id || pRaw.user_id || pRaw.participant_uuid;
    if (!partId) {
      // Skip: no stable identifier on this payload.
      return;
    }

    await upsertParticipant(this.prisma, {
      webinarId: webinar.id,
      clientId: this.integration.clientId,
      participantId: String(partId),
      name: pName as string | undefined,
      email: (pRaw.email as string) || undefined,
      joinTime,
      status: "present",
      rawMeta: JSON.stringify(participant),
    });

    // Find the participant row we just upserted
    const p = await this.prisma.zoomParticipant.findFirst({
      where: { webinarId: webinar.id, participantId: String(partId) },
    });

    if (p) {
      // Close any open session (rejoin scenario)
      const openSession = await this.prisma.zoomAttendanceSession.findFirst({
        where: { participantId: p.id, leftAt: null },
        orderBy: { joinedAt: "desc" },
      });

      if (openSession) {
        // Close previous session
        const duration = Math.round(
          (joinTime.getTime() - new Date(openSession.joinedAt).getTime()) / 1000
        );
        await this.prisma.zoomAttendanceSession.update({
          where: { id: openSession.id },
          data: { leftAt: joinTime, durationSeconds: Math.max(0, duration) },
        });

        // Update participant totals
        await this.prisma.zoomParticipant.update({
          where: { id: p.id },
          data: {
            rejoins: { increment: 1 },
            totalDuration: { increment: duration },
            leaveTime: joinTime,
            status: "left",
          },
        });
      }

      // Create new session
      await createAttendanceSession(this.prisma, {
        participantId: p.id,
        webinarId: webinar.id,
        clientId: this.integration.clientId,
        joinedAt: joinTime,
      });
    }
  }

  private async handleParticipantLeave(obj: Record<string, unknown>): Promise<void> {
    const webinarId = String(obj.meeting_id || obj.id || "");
    const participant = obj.participant as ZoomParticipantEvent | undefined;
    if (!webinarId || !participant) return;

    const webinar = await this.prisma.zoomWebinar.findFirst({
      where: { integrationId: this.integration.id, webinarId },
    });
    if (!webinar) return;

    const p = await this.prisma.zoomParticipant.findFirst({
      where: { webinarId: webinar.id, participantId: participant.id },
    });
    if (!p) return;

    const leaveTime = participant.leave_time ? new Date(participant.leave_time) : new Date();

    // Close open session
    const openSession = await this.prisma.zoomAttendanceSession.findFirst({
      where: { participantId: p.id, leftAt: null },
      orderBy: { joinedAt: "desc" },
    });

    let sessionDuration = 0;
    if (openSession) {
      sessionDuration = Math.round(
        (leaveTime.getTime() - new Date(openSession.joinedAt).getTime()) / 1000
      );
      await this.prisma.zoomAttendanceSession.update({
        where: { id: openSession.id },
        data: { leftAt: leaveTime, durationSeconds: Math.max(0, sessionDuration) },
      });
    }

    const totalDuration = p.totalDuration + Math.max(0, sessionDuration);

    // Determine final status
    let status: string;
    if (webinar.endTime && leaveTime > webinar.endTime) {
      status = "completed"; // stayed until end
    } else if (webinar.startTime && webinar.endTime && leaveTime < webinar.endTime) {
      status = "left"; // left early
    } else {
      status = "left";
    }

    await this.prisma.zoomParticipant.update({
      where: { id: p.id },
      data: {
        leaveTime,
        totalDuration,
        status,
        updatedAt: new Date(),
      },
    });
  }

  private async handleMeetingStarted(obj: Record<string, unknown>, status?: string): Promise<void> {
    const webinarId = String(obj.id || "");
    if (!webinarId) return;

    // Default to "started" — meeting.created/webinar.created should pass
    // "scheduled" explicitly since the meeting hasn't begun yet.
    await this.upsertWebinar(webinarId, obj, status || "started");
  }

  private async handleMeetingEnded(obj: Record<string, unknown>): Promise<void> {
    const webinarId = String(obj.id || "");
    if (!webinarId) return;

    const webinar = await this.prisma.zoomWebinar.findFirst({
      where: { integrationId: this.integration.id, webinarId },
    });

    if (webinar) {
      const endTime = obj.end_time ? new Date(String(obj.end_time)) : new Date();
      await this.prisma.zoomWebinar.update({
        where: { id: webinar.id },
        data: { status: "ended", endTime, updatedAt: new Date() },
      });

      // Close any still-open attendance sessions
      const openSessions = await this.prisma.zoomAttendanceSession.findMany({
        where: { webinarId: webinar.id, leftAt: null },
      });

      for (const session of openSessions) {
        const duration = Math.round((endTime.getTime() - new Date(session.joinedAt).getTime()) / 1000);
        await this.prisma.zoomAttendanceSession.update({
          where: { id: session.id },
          data: { leftAt: endTime, durationSeconds: Math.max(0, duration) },
        });
      }

      // Update participant durations
      for (const session of openSessions) {
        const p = await this.prisma.zoomParticipant.findUnique({
          where: { id: session.participantId },
        });
        if (p) {
          const newTotal = p.totalDuration + session.durationSeconds;
          await this.prisma.zoomParticipant.update({
            where: { id: p.id },
            data: {
              totalDuration: newTotal,
              status: "completed",
              updatedAt: new Date(),
            },
          });
        }
      }
    }
  }

  private async handleRecordingCompleted(obj: Record<string, unknown>): Promise<void> {
    // Recordings are available — could be used for replay_watched events
    // For now, just log it
    await logEvent(
      this.prisma,
      this.integration.id,
      "meeting.recording_completed",
      JSON.stringify({ object: obj })
    );
  }

  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------

  private async upsertWebinar(
    webinarId: string,
    obj: Record<string, unknown>,
    status?: string
  ): Promise<{ id: string; webinarId: string } | null> {
    const existing = await this.prisma.zoomWebinar.findFirst({
      where: { integrationId: this.integration.id, webinarId },
    });

    const webinarEvent = obj as ZoomWebinarEvent;
    const topic = String(webinarEvent.topic || obj.topic || "Unknown Webinar");
    const startTime = webinarEvent.start_time
      ? new Date(webinarEvent.start_time)
      : webinarEvent.occurrences && Array.isArray(webinarEvent.occurrences) && webinarEvent.occurrences.length > 0
        ? new Date(webinarEvent.occurrences[0].start_time)
        : new Date();

    if (existing) {
      // Keep the row fresh: propagate status transitions (started/ended),
      // end times, topic and raw meta onto the existing webinar.
      if (
        status &&
        status !== existing.status
      ) {
        await this.prisma.zoomWebinar.update({
          where: { id: existing.id },
          data: {
            status,
            ...(webinarEvent.end_time ? { endTime: new Date(webinarEvent.end_time) } : {}),
            rawMeta: JSON.stringify(obj),
            updatedAt: new Date(),
          },
        });
      }
      return { id: existing.id, webinarId: existing.webinarId };
    }

    const created = await createWebinar(this.prisma, {
      integrationId: this.integration.id,
      clientId: this.integration.clientId,
      webinarId,
      topic,
      startTime,
      status: status || "scheduled",
    });

    return { id: created.id, webinarId: created.webinarId };
  }

  // ---------------------------------------------------------------------------
  // Keep-alive
  // ---------------------------------------------------------------------------

  private startPing(): void {
    this.stopPing();
    this.pingTimer = setInterval(() => {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.ws.ping();
      }
    }, 30000);
  }

  private stopPing(): void {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private clearStableTimer(): void {
    if (this.stableTimer) {
      clearTimeout(this.stableTimer);
      this.stableTimer = null;
    }
  }

  private clearTimers(): void {
    this.stopPing();
    this.clearStableTimer();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  // ---------------------------------------------------------------------------
  // Reconnection
  // ---------------------------------------------------------------------------

  private scheduleReconnect(): void {
    if (this.isShuttingDown || this.reconnectAttempts >= this.maxReconnectAttempts) {
      this.notifyStatus("disconnected", "Max reconnection attempts reached");
      setIntegrationStatus(this.prisma, this.integration.id, "disconnected", {
        error: "Max reconnection attempts reached",
      }).catch(() => {});
      return;
    }

    // Exponential backoff (1s,2s,4s… capped at 60s) so a rapid reconnect
    // loop slows down and gives Zoom's per-subscription rate-limit time to
    // clear — instead of re-triggering it every second.
    let delay = Math.min(
      this.reconnectDelayMs * Math.pow(2, this.reconnectAttempts),
      this.maxReconnectDelayMs
    );
    // Honour any rate-limit window Zoom reported ("wait Ns and try again").
    if (this.rateLimitedUntil > Date.now()) {
      delay = Math.max(delay, this.rateLimitedUntil - Date.now() + 1000);
    }

    this.reconnectAttempts++;
    this.notifyStatus("reconnecting", `Reconnecting in ${delay}ms (attempt ${this.reconnectAttempts})`);

    this.reconnectTimer = setTimeout(async () => {
      this.reconnectTimer = null;
      try {
        // Auto-reconnect: manual:false so backoff keeps accumulating.
        const result = await this.connect({ manual: false });
        if (!result.ok) {
          this.scheduleReconnect();
        }
      } catch {
        this.scheduleReconnect();
      }
    }, delay);
  }

  // ---------------------------------------------------------------------------
  // Notification helpers
  // ---------------------------------------------------------------------------

  private notifyStatus(status: string, error?: string): void {
    for (const handler of this.statusHandlers) {
      try {
        handler(status, error);
      } catch {
        // ignore handler errors
      }
    }
  }

  private notifyEvent(eventType: string, payload: unknown): void {
    for (const handler of this.eventHandlers) {
      try {
        handler(eventType, payload);
      } catch {
        // ignore handler errors
      }
    }
  }
}

// ---------------------------------------------------------------------------
// In-memory manager registry (one per integration id)
//
// Stored on globalThis so the registry SURVIVES Next.js dev hot-reloads:
// a plain module-level Map gets recreated on every HMR update, and the old
// managers (with their live WS sockets + reconnect timers) keep running
// side-by-side with the new ones → two clients fight over the same Zoom
// subscription ("Connected in another place"). globalThis prevents that.
// ---------------------------------------------------------------------------

const globalKey = "__xacq_zoom_ws_managers__";
const g = globalThis as Record<string, Map<string, ZoomWebSocketManager> | undefined>;
if (!g[globalKey]) g[globalKey] = new Map();
const managers = g[globalKey];

export function getManager(id: string): ZoomWebSocketManager | undefined {
  return managers.get(id);
}

export function setManager(id: string, manager: ZoomWebSocketManager): void {
  // If a previous manager for this integration exists (e.g. from an HMR
  // reload), tear it down first so two clients never share one Zoom
  // subscription slot.
  const prev = managers.get(id);
  if (prev && prev !== manager) prev.disconnect();
  managers.set(id, manager);
}

export function removeManager(id: string): void {
  const m = managers.get(id);
  if (m) {
    m.disconnect();
    managers.delete(id);
  }
}

export function getOrCreateManager(
  integration: WSIntegration,
  prisma: any
): ZoomWebSocketManager {
  let mgr = managers.get(integration.id);
  if (!mgr) {
    mgr = new ZoomWebSocketManager(integration, prisma);
    managers.set(integration.id, mgr);
  }
  return mgr;
}
