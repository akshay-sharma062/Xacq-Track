# Zoom WebSocket Integration — Integration Prompt

> **Paste this entire prompt into an AI coding tool (or hand it to a developer)
> along with your project structure to integrate the Zoom WebSocket
> integration feature end-to-end.**
>
> Adapt the file paths to match your project. The code below was written for a
> Next.js 15 (App Router) + Prisma + TypeScript project and works on Node 18+.

---

## 0. What this does

A Zoom **Server-to-Server OAuth** app + **Zoom WebSocket** subscription streams
live webinar/meeting events (registrants, participant join/leave, meeting
started/ended) into your database and displays them in two UIs:

1. **Admin panel** — manage Zoom integrations (connect/disconnect, view event
   logs, view webinars + participants, reconcile attendance).
2. **Leads → Zoom tab** — for any client with a connected Zoom integration,
   show all meetings/webinars received with full participant details
   (name, email, join/leave times, duration, status).

---

## 1. Prerequisites / Account Setup

Before coding, you need:

| What | Where to get it |
|---|---|
| **Zoom Server-to-Server OAuth app** | Zoom Marketplace → Create → Server-to-Server OAuth. You get a **Client ID** and **Client Secret**. |
| **Zoom Account ID** | Zoom Admin Console → your account's API settings. |
| **Zoom WebSocket subscription** | In your Zoom Admin Console, under **Developer → Webhooks → WebSocket**. Create it and select event types: `meeting.started`, `meeting.ended`, `meeting.participant_joined`, `meeting.participant_left`, `meeting.registrant_created`, `meeting.registrant_updated`, `webinar.created`, `webinar.started`, `webinar.ended`, `webinar.participant_joined`, `webinar.participant_left`, `webinar.registration_created`. Save the **subscriptionId** and the **wsUrl** shown to you. |

### .env variables

```env
# Zoom Server-to-Server OAuth
ZOOM_CLIENT_ID=your_zoom_client_id
ZOOM_CLIENT_SECRET=your_zoom_client_secret
ZOOM_ACCOUNT_ID=your_zoom_account_id

# Optional: pre-fill the WS endpoint from the Zoom dashboard
# (If you provide the wsUrl here, the setup script uses it directly.)
ZOOM_WS_URL=wss://ws.zoom.us/ws?subscriptionId=YOUR_SUBSCRIPTION_ID
```

> **Note:** The credentials can also be stored **per-integration** in the DB
> (the admin UI allows entering them at creation time). The .env values are
> used as a fallback in the setup script (`scripts/setup-zoom-ws.ts`) to
> bootstrap the first integration.

---

## 2. Prisma Schema

Add these four models to your `prisma/schema.prisma` file. They assume a
`Client` model already exists (with `id: String @id`).

```prisma
// A configured WebSocket integration (one per provider per client).
model WebSocketIntegration {
  id              String   @id @default(cuid())
  clientId        String
  client          Client   @relation(fields: [clientId], references: [id])
  platform        String   // "zoom" | "future_provider"
  name            String   // e.g. "TJW Zoom Webinar"
  accountId       String?  // Zoom Account ID
  status          String   @default("disconnected")
                  // connected | connecting | disconnected | reconnecting | auth_failed | config_error
  clientIdCred    String?  // Zoom OAuth Client ID
  clientSecretCred String? // Zoom OAuth Client Secret
  accountIdCred   String?  // Zoom Account ID (per-integration override)
  wsEndpoint      String?  // wss://ws.zoom.us/ws?subscriptionId=...
  subscriptionId  String?  // Zoom WebSocket subscription ID
  lastConnectedAt    DateTime?
  lastDisconnectedAt DateTime?
  lastEventAt        DateTime?
  eventsTotal        Int     @default(0)
  errorsTotal        Int     @default(0)
  lastError          String?
  createdAt          DateTime @default(now())
  updatedAt          DateTime @updatedAt

  webinars    ZoomWebinar[]
  eventLogs   WebSocketEventLog[]

  @@unique([clientId, platform, name])
  @@index([clientId, platform])
  @@index([status])
}

// Every raw event received over the WebSocket.
model WebSocketEventLog {
  id            String   @id @default(cuid())
  integrationId String
  integration   WebSocketIntegration @relation(fields: [integrationId], references: [id], onDelete: Cascade)
  eventType     String
  rawPayload    String
  processed     Boolean  @default(false)
  error         String?
  receivedAt    DateTime @default(now())

  @@index([integrationId])
  @@index([receivedAt])
}

// Zoom webinar / meeting metadata.
model ZoomWebinar {
  id              String   @id @default(cuid())
  integrationId   String
  integration     WebSocketIntegration @relation(fields: [integrationId], references: [id], onDelete: Cascade)
  clientId        String
  client          Client   @relation(fields: [clientId], references: [id])
  webinarId       String   // Zoom's own meeting/webinar id
  topic           String
  startTime       DateTime
  endTime         DateTime?
  status          String   // scheduled | started | ended
  registrantsCount Int     @default(0)
  participantsCount Int    @default(0)
  attendeesCount  Int      @default(0)
  rawMeta         String?
  createdAt       DateTime @default(now())
  updatedAt       DateTime @updatedAt

  participants ZoomParticipant[]
  attendanceSessions ZoomAttendanceSession[]

  @@unique([integrationId, webinarId])
  @@index([clientId])
  @@index([startTime])
}

// One participant row per (webinar, participant) pair.
model ZoomParticipant {
  id              String   @id @default(cuid())
  webinarId       String
  webinar         ZoomWebinar @relation(fields: [webinarId], references: [id], onDelete: Cascade)
  clientId        String
  participantId   String   // Zoom's stable user id (id, user_id, participant_uuid, or email)
  name            String?
  email           String?
  joinTime        DateTime?
  leaveTime       DateTime?
  totalDuration   Int      @default(0)   // seconds
  rejoins         Int      @default(0)
  status          String   @default("absent")  // absent | present | left | completed
  attendancePct   Float?
  rawMeta         String?
  createdAt       DateTime @default(now())
  updatedAt       DateTime @updatedAt

  sessions ZoomAttendanceSession[]

  @@unique([webinarId, participantId])
  @@index([clientId])
  @@index([webinarId])
}

// One join/leave session (a participant can rejoin multiple times).
model ZoomAttendanceSession {
  id              String   @id @default(cuid())
  participantId   String
  participant     ZoomParticipant @relation(fields: [participantId], references: [id], onDelete: Cascade)
  webinarId       String
  webinar         ZoomWebinar @relation(fields: [webinarId], references: [id], onDelete: Cascade)
  clientId        String
  joinedAt        DateTime
  leftAt          DateTime?
  durationSeconds Int      @default(0)
  createdAt       DateTime @default(now())

  @@index([participantId])
  @@index([webinarId])
  @@index([clientId])
}
```

Run: `npx prisma migrate dev` (or `npx prisma db push` for dev) after adding.

---

## 3. Install the WebSocket dependency

```bash
npm install ws
npm install -D @types/ws
```

> The `ws` package is used on the **server side** only (Next.js route
> handlers / API routes). It runs in Node, not in the browser.

---

## 4. TypeScript Types

Create `src/lib/zoom-types.ts` (adapt the import paths to your project):

```ts
// src/lib/zoom-types.ts

export type WSIntegrationStatus =
  | "connected" | "connecting" | "disconnected"
  | "reconnecting" | "auth_failed" | "config_error";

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

export interface WSEventLog {
  id: string;
  integrationId: string;
  eventType: string;
  rawPayload: string;
  processed: boolean;
  error: string | null;
  receivedAt: string;
}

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

export interface CreateIntegrationInput {
  clientId: string;
  name: string;
  platform: string;
  accountId?: string;
  clientIdCred?: string;
  clientSecretCred?: string;
  accountIdCred?: string;
}

export interface UpdateIntegrationInput {
  name?: string;
  accountId?: string;
  clientIdCred?: string;
  clientSecretCred?: string;
  accountIdCred?: string;
}
```

---

## 5. Attendance Helpers

Create `src/lib/zoom-attendance.ts`:

```ts
// src/lib/zoom-attendance.ts
import { PrismaClient } from "@prisma/client";
import type { ZoomWebinar, ZoomParticipant } from "@/lib/zoom-types";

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
    id: r.id, integrationId: r.integrationId, clientId: r.clientId,
    webinarId: r.webinarId, topic: r.topic,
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
    const r = await prisma.zoomParticipant.update({ where: { id: existing.id }, data: updateData });
    return {
      id: r.id, webinarId: r.webinarId, clientId: r.clientId,
      participantId: r.participantId, name: r.name, email: r.email,
      joinTime: r.joinTime?.toISOString() ?? null,
      leaveTime: r.leaveTime?.toISOString() ?? null,
      totalDuration: r.totalDuration, rejoins: r.rejoins,
      status: r.status, attendancePct: r.attendancePct,
      rawMeta: r.rawMeta,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    };
  }

  const r = await prisma.zoomParticipant.create({
    data: {
      webinarId: data.webinarId, clientId: data.clientId,
      participantId: data.participantId,
      name: data.name ?? null, email: data.email ?? null,
      joinTime: data.joinTime ?? null, leaveTime: data.leaveTime ?? null,
      totalDuration: data.totalDuration ?? 0,
      rejoins: data.rejoins ?? 0,
      status: data.status ?? "absent",
      rawMeta: data.rawMeta,
    },
  });
  return {
    id: r.id, webinarId: r.webinarId, clientId: r.clientId,
    participantId: r.participantId, name: r.name, email: r.email,
    joinTime: r.joinTime?.toISOString() ?? null,
    leaveTime: r.leaveTime?.toISOString() ?? null,
    totalDuration: r.totalDuration, rejoins: r.rejoins,
    status: r.status, attendancePct: r.attendancePct,
    rawMeta: r.rawMeta,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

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
): Promise<string> {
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
```

---

## 6. Zoom Service (CRUD + status helpers)

Create `src/lib/zoom-service.ts`. This file manages the DB rows and exposes
helpers that the API routes call.

```ts
// src/lib/zoom-service.ts
import { PrismaClient } from "@prisma/client";
import type {
  WSIntegration, WSEventLog, ZoomWebinar, ZoomParticipant,
  CreateIntegrationInput, UpdateIntegrationInput,
} from "@/lib/zoom-types";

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
  if (opts.clientId) where.clientId = opts.clientId;
  else if (opts.clientIds?.length) where.clientId = { in: opts.clientIds };

  const rows = await prisma.webSocketIntegration.findMany({ where, orderBy: { createdAt: "desc" } });
  return rows.map(mapIntegration);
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
  return { ...mapIntegration(r), clientName: r.client.name };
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
    status: "disconnected",
  };
  const cred = sanitizeCred(input.clientIdCred);
  const sec  = sanitizeCred(input.clientSecretCred);
  const acc  = sanitizeCred(input.accountIdCred);
  if (cred) data.clientIdCred = cred;
  if (sec)  data.clientSecretCred = sec;
  if (acc)  data.accountIdCred = acc;

  const r = await prisma.webSocketIntegration.create({ data });
  return mapIntegration(r);
}

export async function updateIntegration(
  prisma: PrismaClient,
  id: string,
  input: UpdateIntegrationInput
): Promise<WSIntegration | null> {
  const existing = await prisma.webSocketIntegration.findUnique({ where: { id } });
  if (!existing) return null;
  const data: Record<string, unknown> = { updatedAt: new Date() };
  if (input.name !== undefined) data.name = input.name;
  if (input.accountId !== undefined) data.accountId = input.accountId;
  if (input.clientIdCred !== undefined) data.clientIdCred = sanitizeCred(input.clientIdCred);
  if (input.clientSecretCred !== undefined) data.clientSecretCred = sanitizeCred(input.clientSecretCred);
  if (input.accountIdCred !== undefined) data.accountIdCred = sanitizeCred(input.accountIdCred);
  const r = await prisma.webSocketIntegration.update({ where: { id }, data });
  return mapIntegration(r);
}

export async function deleteIntegration(prisma: PrismaClient, id: string): Promise<boolean> {
  try { await prisma.webSocketIntegration.delete({ where: { id } }); return true; }
  catch { return false; }
}

// ---------------------------------------------------------------------------
// Status management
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
    data.lastError = null;  // clear stale error on successful reconnect
  } else if (status === "disconnected" || status === "auth_failed" || status === "config_error") {
    data.lastDisconnectedAt = new Date();
  }
  if (opts?.error !== undefined) {
    data.lastError = opts.error;
    // Only count real errors, not reconnecting/connecting transitions
    if (opts.error && !["reconnecting", "connecting"].includes(status)) {
      data.errorsTotal = { increment: 1 };
    }
  }
  await prisma.webSocketIntegration.update({ where: { id }, data: { ...data, updatedAt: new Date() } });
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
    data: { integrationId, eventType, rawPayload, processed: !error, error: error ?? null },
  });
  await prisma.webSocketIntegration.update({
    where: { id: integrationId },
    data: { eventsTotal: { increment: 1 }, lastEventAt: new Date(), updatedAt: new Date() },
  });
  return {
    id: r.id, integrationId: r.integrationId, eventType: r.eventType,
    rawPayload: r.rawPayload, processed: r.processed,
    error: r.error, receivedAt: iso(r.receivedAt) ?? "",
  };
}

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
    id: r.id, integrationId: r.integrationId, eventType: r.eventType,
    rawPayload: r.rawPayload, processed: r.processed,
    error: r.error, receivedAt: iso(r.receivedAt) ?? "",
  }));
}

// ---------------------------------------------------------------------------
// Webinar queries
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
  return rows.map(mapWebinar);
}

export async function getWebinar(
  prisma: PrismaClient,
  id: string
): Promise<(ZoomWebinar & { participants: ZoomParticipant[] }) | null> {
  const r = await prisma.zoomWebinar.findUnique({
    where: { id },
    include: {
      participants: {
        include: { sessions: { orderBy: { joinedAt: "asc" } } },
        orderBy: { joinTime: "desc" },
      },
    },
  });
  if (!r) return null;
  return {
    ...mapWebinar(r),
    participants: r.participants.map(mapParticipant),
  };
}

// ---------------------------------------------------------------------------
// Mappers
// ---------------------------------------------------------------------------

function mapIntegration(
  r: Prisma.WebSocketIntegrationGetPayload<{ include: { client: { select: { id: true; name: true } } } }>
): WSIntegration {
  return {
    id: r.id, clientId: r.clientId, platform: r.platform, name: r.name,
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
    eventsTotal: r.eventsTotal, errorsTotal: r.errorsTotal,
    lastError: r.lastError,
    createdAt: iso(r.createdAt) ?? "",
    updatedAt: iso(r.updatedAt) ?? "",
  };
}

function mapWebinar(r: Prisma.ZoomWebinarGetPayload<{ include: { participants?: { include: { sessions?: unknown } } } }>): ZoomWebinar {
  return {
    id: r.id, integrationId: r.integrationId, clientId: r.clientId,
    webinarId: r.webinarId, topic: r.topic,
    startTime: iso(r.startTime) ?? "",
    endTime: iso(r.endTime),
    status: r.status,
    registrantsCount: r.registrantsCount,
    participantsCount: r.participantsCount,
    attendeesCount: r.attendeesCount,
    rawMeta: r.rawMeta,
    createdAt: iso(r.createdAt) ?? "",
    updatedAt: iso(r.updatedAt) ?? "",
  };
}

function mapParticipant(p: {
  id: string; webinarId: string; clientId: string; participantId: string;
  name: string | null; email: string | null;
  joinTime: Date | null; leaveTime: Date | null;
  totalDuration: number; rejoins: number; status: string;
  attendancePct: number | null; rawMeta: string | null;
  createdAt: Date; updatedAt: Date;
}): ZoomParticipant {
  return {
    id: p.id, webinarId: p.webinarId, clientId: p.clientId,
    participantId: p.participantId, name: p.name, email: p.email,
    joinTime: iso(p.joinTime), leaveTime: iso(p.leaveTime),
    totalDuration: p.totalDuration, rejoins: p.rejoins,
    status: p.status, attendancePct: p.attendancePct,
    rawMeta: p.rawMeta,
    createdAt: iso(p.createdAt) ?? "",
    updatedAt: iso(p.updatedAt) ?? "",
  };
}
```

> **Type note:** The `mapIntegration` and `mapWebinar` type annotations at the
> bottom use `Prisma.*GetPayload`. If your Prisma version uses a different
> type name (e.g. `PrismaClient` vs `Prisma` namespace), adjust the import
> accordingly. The simplest working version is to type them as
> `Record<string, unknown>` casts.

---

## 7. Zoom WebSocket Adapter (the core)

Create `src/lib/zoom-adapter.ts`.

### ⚠️ Critical gotchas (read before implementing)

| Gotcha | Why |
|---|---|
| **Auth header must be `access_token` (lowercase, raw token, no "Bearer ")** | Zoom's WebSocket endpoint rejects `Authorization: Bearer <token>`, `Access-Token: <token>`, and all other variants. The only accepted header is the literal key `access_token` with the raw JWT. |
| **Events arrive stringified inside a control frame's `content` field** | Zoom sends a control frame `{ module, success, content }`. Real event frames (`{ event, payload, event_ts }`) are embedded as a **JSON string** in `content`. You must unwrap: `JSON.parse(frame.content)` and check if it has `.event` and `.payload`. |
| **Zoom uses both `meeting.*` and `webinar.*` event names** | Webinar events use `webinar.started`, `webinar.participant_joined`, etc. Meeting events use `meeting.started`, `meeting.participant_joined`. Your event switch must handle **both** names for each event type. |
| **Reconnect rate-limit** | If you reconnect too fast, Zoom returns a control frame: *"Online too frequently, please wait N seconds."* Parse that, store the deadline, and don't schedule reconnects before that instant. |
| **One client per subscription** | Zoom allows only **one active WebSocket client per subscription**. If two Node processes (dev server + old HMR module) both connect, you'll get "Connected in another place" errors. Use a `globalThis` registry so HMR reloads don't create parallel managers. |
| **`ws` module** | Use the `ws` npm package (Node-side WebSocket client). |
| **OAuth via `node:https`** | Some Windows systems have TLS issues with the global `fetch`. Use `node:https` directly for the OAuth token call to avoid platform TLS quirks. |

### Full implementation

```ts
// src/lib/zoom-adapter.ts
import WebSocket from "ws";
import { randomBytes } from "node:crypto";
import https from "node:https";
import type {
  WSIntegration, WSEventLog,
} from "@/lib/zoom-types";
import {
  setIntegrationStatus, logEvent,
} from "@/lib/zoom-service";
import {
  createWebinar, upsertParticipant, createAttendanceSession,
} from "@/lib/zoom-attendance";
import { prisma } from "@/lib/prisma"; // or inject via constructor

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface ZoomOAuthToken {
  access_token: string;
  token_type: string;
  expires_in: number;
  scope: string;
}

type StatusHandler = (status: string, error?: string) => void;
type EventHandler = (eventType: string, payload: unknown) => void;

// ---------------------------------------------------------------------------
// ZoomWebSocketManager
// ---------------------------------------------------------------------------

export class ZoomWebSocketManager {
  private integration: WSIntegration;
  private prisma: any;
  private ws: WebSocket | null = null;
  private reconnectAttempts = 0;
  private maxReconnectAttempts = 500;
  private reconnectDelayMs = 1000;
  private maxReconnectDelayMs = 60000;
  private rateLimitedUntil = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private stableForMs = 30000;  // only reset backoff after 30s stable
  private stableTimer: ReturnType<typeof setTimeout> | null = null;
  private token: { token: string; expiresAt: number } | null = null;
  private statusHandlers: StatusHandler[] = [];
  private eventHandlers: EventHandler[] = [];
  private isShuttingDown = false;

  constructor(integration: WSIntegration, prisma: any) {
    this.integration = integration;
    this.prisma = prisma;
  }

  // --- Lifecycle -----------------------------------------------------------

  /**
   * `manual: true` (default) = user-initiated → resets backoff counter.
   * `manual: false` = auto-reconnect → backoff accumulates (don't reset).
   */
  async connect(opts: { manual?: boolean } = { manual: true }): Promise<{ ok: boolean; error?: string }> {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) return { ok: true };
    this.isShuttingDown = false;
    if (opts.manual) this.reconnectAttempts = 0;
    this.notifyStatus("connecting");

    try {
      const token = await this.fetchOAuthToken();
      if (!token) {
        const err = "OAuth failed — check Client ID, Secret, Account ID";
        this.notifyStatus("auth_failed", err);
        await setIntegrationStatus(this.prisma, this.integration.id, "auth_failed", { error: err });
        return { ok: false, error: err };
      }
      this.token = token;

      const wsUrl = this.integration.wsEndpoint
        || `wss://ws.zoom.us/ws?subscriptionId=${this.integration.subscriptionId}`;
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
    setIntegrationStatus(this.prisma, this.integration.id, "disconnected").catch(() => {});
  }

  onStatusChange(handler: StatusHandler): void { this.statusHandlers.push(handler); }
  onEvent(handler: EventHandler): void { this.eventHandlers.push(handler); }

  // --- OAuth ----------------------------------------------------------------

  private async fetchOAuthToken(): Promise<{ token: string; expiresAt: number } | null> {
    const cred = (this.integration.clientIdCred || "").trim();
    const sec  = (this.integration.clientSecretCred || "").trim();
    const accountId = (this.integration.accountIdCred || this.integration.accountId || "").trim();

    if (!cred || !sec || !accountId) {
      console.error(`[ZoomWS] Missing: cred=${!!cred} sec=${!!sec} accountId=${!!accountId}`);
      return null;
    }

    // Use node:https directly (avoids Windows TLS quirks with global fetch).
    const basic = Buffer.from(`${cred}:${sec}`).toString("base64");
    const url = new URL("https://zoom.us/oauth/token");
    url.searchParams.set("grant_type", "account_credentials");
    url.searchParams.set("account_id", accountId);
    const bodyStr = url.searchParams.toString();

    const result = await new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = https.request({
        hostname: url.hostname, port: 443,
        path: url.pathname + "?" + bodyStr,
        method: "POST",
        headers: {
          Authorization: `Basic ${basic}`,
          "Content-Type": "application/x-www-form-urlencoded",
        },
      }, (res: any) => {
        let body = "";
        res.on("data", (c: string) => { body += c; });
        res.on("end", () => resolve({ status: res.statusCode!, body }));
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

  // --- WebSocket connect ----------------------------------------------------

  private async connectWebSocket(wsUrl: string, token: string): Promise<void> {
    return new Promise((resolve, reject) => {
      try {
        this.ws = new WebSocket(wsUrl, {
          // CRITICAL: Zoom accepts ONLY `access_token` (lowercase, raw JWT, no Bearer prefix).
          headers: { access_token: token },
        });

        const timeout = setTimeout(() => reject(new Error("WebSocket connection timeout (10s)")), 10000);

        this.ws.on("open", () => {
          clearTimeout(timeout);
          console.log(`[ZoomWS] Connected to ${wsUrl}`);
          this.startPing();
          // Only reset backoff after a sustained stable connection (30s).
          this.stableTimer = setTimeout(() => {
            this.stableTimer = null;
            this.reconnectAttempts = 0;
            console.log("[ZoomWS] Stable, backoff reset");
          }, this.stableForMs);
          setIntegrationStatus(this.prisma, this.integration.id, "connected")
            .then(() => resolve())
            .catch(() => resolve());
        });

        this.ws.on("message", async (data: Buffer) => {
          try { await this.handleMessage(data.toString("utf-8")); }
          catch (e) { console.error("[ZoomWS] Message error:", e); }
        });

        this.ws.on("ping", () => { if (this.ws) this.ws.pong(); });

        this.ws.on("close", (code, reason) => {
          console.log(`[ZoomWS] Closed: ${code} ${reason.toString()}`);
          this.ws = null;
          this.stopPing();
          this.clearStableTimer();
          if (!this.isShuttingDown) {
            const err = `Connection closed (${code})`;
            this.notifyStatus("reconnecting", err);
            setIntegrationStatus(this.prisma, this.integration.id, "reconnecting", { error: err }).catch(() => {});
            this.scheduleReconnect();
          }
        });
      } catch (e) { reject(e); }
    });
  }

  // --- Message handling -----------------------------------------------------

  private async handleMessage(raw: string): Promise<void> {
    let parsed: unknown;
    try { parsed = JSON.parse(raw); } catch { return; }

    const obj = parsed as Record<string, unknown>;

    // Top-level event frame: { event, payload, event_ts }
    if (typeof obj.event === "string" && obj.payload) {
      await this.processEventFrame(obj);
      return;
    }

    // Control frame: { module, success, content, header }
    await this.handleControlFrame(obj);
  }

  private async processEventFrame(obj: Record<string, unknown>): Promise<void> {
    const event = String(obj.event);
    const payload = (obj.payload || { object: {} }) as { object: Record<string, unknown> };

    await logEvent(this.prisma, this.integration.id, event, JSON.stringify(obj));
    await this.processEvent(event, payload.object);
    this.notifyEvent(event, obj);
  }

  /**
   * Zoom control frames carry two types of content:
   * 1. Real event frames embedded as a JSON string in `content`
   *    (e.g. content = '{"event":"meeting.started","payload":{...}}')
   * 2. Rate-limit messages: "Online too frequently, please wait N seconds."
   * This handler handles both.
   */
  private async handleControlFrame(obj: Record<string, unknown>): Promise<void> {
    const content = obj.content;

    // Unwrap a real event embedded in `content`.
    if (typeof content === "string" && content.trim().startsWith("{")) {
      try {
        const inner = JSON.parse(content);
        if (inner && typeof inner.event === "string" && inner.payload) {
          await this.processEventFrame(inner);
          return;
        }
      } catch { /* not valid JSON or not an event */ }
    }

    const contentStr = String(content ?? "");

    if (obj.success === true) {
      console.log(`[ZoomWS] Control: ${contentStr}`);
      return;
    }

    console.warn(`[ZoomWS] Control (failure): ${contentStr}`);
    const m = /wait\s+(\d+)\s+seconds?/i.exec(contentStr);
    if (m) {
      this.rateLimitedUntil = Date.now() + (parseInt(m[1], 10) + 2) * 1000;
      console.log(`[ZoomWS] Rate-limited, backing off until ${new Date(this.rateLimitedUntil).toISOString()}`);
    }
  }

  // --- Event dispatch ---------------------------------------------------------

  private async processEvent(event: string, obj: Record<string, unknown>): Promise<void> {
    try {
      switch (event) {
        // Registrants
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

        // Participants
        case "meeting.participant_joined":
        case "webinar.participant_joined":
          await this.handleParticipantJoin(obj);
          break;

        case "meeting.participant_left":
        case "webinar.participant_left":
          await this.handleParticipantLeave(obj);
          break;

        // Meeting lifecycle
        case "meeting.started":
        case "webinar.started":
          await this.handleMeetingStarted(obj);
          break;

        case "meeting.ended":
        case "webinar.ended":
          await this.handleMeetingEnded(obj);
          break;

        case "meeting.created":
        case "webinar.created":
          await this.handleMeetingStarted(obj, "scheduled");
          break;

        case "meeting.recording_completed":
        case "webinar.recording_completed":
          console.log(`[ZoomWS] ${event} logged`);
          break;

        default:
          console.log(`[ZoomWS] Unhandled event: ${event}`);
      }
    } catch (e) {
      console.error(`[ZoomWS] Error processing ${event}:`, e);
      await logEvent(this.prisma, this.integration.id, event, JSON.stringify(obj), e instanceof Error ? e.message : String(e));
    }
  }

  // --- Event handlers ---------------------------------------------------------

  private async handleRegistrantEvent(eventType: string, obj: Record<string, unknown>): Promise<void> {
    const webinarId = String(obj.meeting_id || obj.id || "");
    if (!webinarId) return;

    const webinar = await this.upsertWebinar(webinarId, obj);
    if (!webinar) return;

    const registrant = obj.registrant as Record<string, unknown> | undefined;
    if (!registrant) return;

    const full =
      (registrant.name as string) ||
      [registrant.first_name, registrant.last_name].filter(Boolean).join(" ") ||
      undefined;

    const regId =
      registrant.id || registrant.user_id || registrant.participant_uuid ||
      registrant.email;
    if (!regId) return;

    await upsertParticipant(this.prisma, {
      webinarId: webinar.id,
      clientId: this.integration.clientId,
      participantId: String(regId),
      name: full as string | undefined,
      email: (registrant.email as string) || undefined,
      rawMeta: JSON.stringify(registrant),
    });
  }

  private async handleParticipantJoin(obj: Record<string, unknown>): Promise<void> {
    const webinarId = String(obj.meeting_id || obj.id || "");
    const participant = obj.participant as Record<string, unknown> | undefined;
    if (!webinarId || !participant) return;

    const webinar = await this.upsertWebinar(webinarId, obj);
    if (!webinar) return;

    const joinTime = participant.join_time ? new Date(String(participant.join_time)) : new Date();
    const pName = participant.name || participant.user_name || undefined;

    // Stable id resolution: id → user_id → participant_uuid → email
    const partId = participant.id || participant.user_id || participant.participant_uuid;
    if (!partId) return;  // no stable identifier — skip

    await upsertParticipant(this.prisma, {
      webinarId: webinar.id,
      clientId: this.integration.clientId,
      participantId: String(partId),
      name: pName as string | undefined,
      email: (participant.email as string) || undefined,
      joinTime,
      status: "present",
      rawMeta: JSON.stringify(participant),
    });

    // Find the participant row we just upserted
    const p = await this.prisma.zoomParticipant.findFirst({
      where: { webinarId: webinar.id, participantId: String(partId) },
    });
    if (!p) return;

    // Close any open session (rejoin scenario)
    const openSession = await this.prisma.zoomAttendanceSession.findFirst({
      where: { participantId: p.id, leftAt: null },
      orderBy: { joinedAt: "desc" },
    });

    if (openSession) {
      const duration = Math.round((joinTime.getTime() - new Date(openSession.joinedAt).getTime()) / 1000);
      await this.prisma.zoomAttendanceSession.update({
        where: { id: openSession.id },
        data: { leftAt: joinTime, durationSeconds: Math.max(0, duration) },
      });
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

  private async handleParticipantLeave(obj: Record<string, unknown>): Promise<void> {
    const webinarId = String(obj.meeting_id || obj.id || "");
    const participant = obj.participant as Record<string, unknown> | undefined;
    if (!webinarId || !participant) return;

    const webinar = await this.prisma.zoomWebinar.findFirst({
      where: { integrationId: this.integration.id, webinarId },
    });
    if (!webinar) return;

    const p = await this.prisma.zoomParticipant.findFirst({
      where: { webinarId: webinar.id, participantId: String(participant.id) },
    });
    if (!p) return;

    const leaveTime = participant.leave_time ? new Date(String(participant.leave_time)) : new Date();

    const openSession = await this.prisma.zoomAttendanceSession.findFirst({
      where: { participantId: p.id, leftAt: null },
      orderBy: { joinedAt: "desc" },
    });

    let sessionDuration = 0;
    if (openSession) {
      sessionDuration = Math.round((leaveTime.getTime() - new Date(openSession.joinedAt).getTime()) / 1000);
      await this.prisma.zoomAttendanceSession.update({
        where: { id: openSession.id },
        data: { leftAt: leaveTime, durationSeconds: Math.max(0, sessionDuration) },
      });
    }

    const totalDuration = p.totalDuration + Math.max(0, sessionDuration);

    // Determine status
    let status: string;
    if (webinar.endTime && leaveTime > new Date(webinar.endTime)) {
      status = "completed";
    } else {
      status = "left";
    }

    await this.prisma.zoomParticipant.update({
      where: { id: p.id },
      data: { leaveTime, totalDuration, status, updatedAt: new Date() },
    });
  }

  private async handleMeetingStarted(obj: Record<string, unknown>, status?: string): Promise<void> {
    const webinarId = String(obj.id || "");
    if (!webinarId) return;
    await this.upsertWebinar(webinarId, obj, status || "started");
  }

  private async handleMeetingEnded(obj: Record<string, unknown>): Promise<void> {
    const webinarId = String(obj.id || "");
    if (!webinarId) return;

    const webinar = await this.prisma.zoomWebinar.findFirst({
      where: { integrationId: this.integration.id, webinarId },
    });
    if (!webinar) return;

    const endTime = obj.end_time ? new Date(String(obj.end_time)) : new Date();
    await this.prisma.zoomWebinar.update({
      where: { id: webinar.id },
      data: { status: "ended", endTime, updatedAt: new Date() },
    });

    // Close any still-open sessions
    const openSessions = await this.prisma.zoomAttendanceSession.findMany({
      where: { webinarId: webinar.id, leftAt: null },
    });
    for (const session of openSessions) {
      const duration = Math.round((endTime.getTime() - new Date(session.joinedAt).getTime()) / 1000);
      await this.prisma.zoomAttendanceSession.update({
        where: { id: session.id },
        data: { leftAt: endTime, durationSeconds: Math.max(0, duration) },
      });
      const p = await this.prisma.zoomParticipant.findUnique({ where: { id: session.participantId } });
      if (p) {
        await this.prisma.zoomParticipant.update({
          where: { id: p.id },
          data: { totalDuration: p.totalDuration + session.durationSeconds, status: "completed", updatedAt: new Date() },
        });
      }
    }
  }

  // --- Webinar upsert ---------------------------------------------------------

  private async upsertWebinar(
    webinarId: string,
    obj: Record<string, unknown>,
    status?: string
  ): Promise<{ id: string; webinarId: string } | null> {
    const existing = await this.prisma.zoomWebinar.findFirst({
      where: { integrationId: this.integration.id, webinarId },
    });

    const topic = String(obj.topic || "Unknown Webinar");
    const startTime = obj.start_time
      ? new Date(String(obj.start_time))
      : (obj.occurrences as Array<{ start_time: string }> | undefined)?.[0]
        ? new Date((obj.occurrences as Array<{ start_time: string }>)[0].start_time)
        : new Date();

    if (existing) {
      if (status && status !== existing.status) {
        await this.prisma.zoomWebinar.update({
          where: { id: existing.id },
          data: {
            status,
            ...(obj.end_time ? { endTime: new Date(String(obj.end_time)) } : {}),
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

  // --- Keep-alive -------------------------------------------------------------

  private startPing(): void {
    this.stopPing();
    this.pingTimer = setInterval(() => {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.ping();
    }, 30000);
  }

  private stopPing(): void {
    if (this.pingTimer) { clearInterval(this.pingTimer); this.pingTimer = null; }
  }

  private clearStableTimer(): void {
    if (this.stableTimer) { clearTimeout(this.stableTimer); this.stableTimer = null; }
  }

  private clearTimers(): void {
    this.stopPing();
    this.clearStableTimer();
    if (this.reconnectTimer) { clearTimeout(this.reconnectTimer); this.reconnectTimer = null; }
  }

  // --- Reconnection -----------------------------------------------------------

  private scheduleReconnect(): void {
    if (this.isShuttingDown || this.reconnectAttempts >= this.maxReconnectAttempts) {
      this.notifyStatus("disconnected", "Max reconnect attempts reached");
      setIntegrationStatus(this.prisma, this.integration.id, "disconnected", {
        error: "Max reconnect attempts reached",
      }).catch(() => {});
      return;
    }

    let delay = Math.min(
      this.reconnectDelayMs * Math.pow(2, this.reconnectAttempts),
      this.maxReconnectDelayMs
    );
    // Honour Zoom's rate-limit window
    if (this.rateLimitedUntil > Date.now()) {
      delay = Math.max(delay, this.rateLimitedUntil - Date.now() + 1000);
    }

    this.reconnectAttempts++;
    this.notifyStatus("reconnecting", `Reconnecting in ${delay}ms (attempt ${this.reconnectAttempts})`);

    this.reconnectTimer = setTimeout(async () => {
      this.reconnectTimer = null;
      try {
        const result = await this.connect({ manual: false });
        if (!result.ok) this.scheduleReconnect();
      } catch {
        this.scheduleReconnect();
      }
    }, delay);
  }

  // --- Notification helpers ----------------------------------------------------

  private notifyStatus(status: string, error?: string): void {
    for (const h of this.statusHandlers) { try { h(status, error); } catch { /* ignore */ } }
  }

  private notifyEvent(eventType: string, payload: unknown): void {
    for (const h of this.eventHandlers) { try { h(eventType, payload); } catch { /* ignore */ } }
  }
}

// ---------------------------------------------------------------------------
// globalThis manager registry
//
// Stored on globalThis so the registry survives Next.js dev HMR reloads.
// A plain module-level Map gets recreated on every HMR update, and old
// managers (with live WS sockets) keep running alongside new ones →
// "Connected in another place" errors from Zoom.
// ---------------------------------------------------------------------------

const globalKey = "__zoom_ws_managers__";
const g = globalThis as Record<string, Map<string, ZoomWebSocketManager> | undefined>;
if (!g[globalKey]) g[globalKey] = new Map();
const managers = g[globalKey]!;

export function getManager(id: string): ZoomWebSocketManager | undefined {
  return managers.get(id);
}

export function setManager(id: string, manager: ZoomWebSocketManager): void {
  const prev = managers.get(id);
  if (prev && prev !== manager) prev.disconnect();
  managers.set(id, manager);
}

export function removeManager(id: string): void {
  const m = managers.get(id);
  if (m) { m.disconnect(); managers.delete(id); }
}
```

---

## 8. API Routes

Create these route files. Adapt the path structure to your project:

### 8a. `src/app/api/admin/websockets/route.ts`

```ts
// GET  /api/admin/websockets — list integrations
// POST /api/admin/websockets — create integration
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { gate, resolveClientSet } from "@/lib/api-utils";
import {
  listIntegrations, getIntegration, createIntegration,
} from "@/lib/zoom-service";

export async function GET(req: NextRequest) {
  const g = await gate("admin_websocket");
  if ("error" in g) return NextResponse.json({ error: g.error }, { status: g.status });
  const s = g.session;

  const clientIds = await resolveClientSet(s);
  if (clientIds.length === 0) return NextResponse.json({ integrations: [] });

  const integrations = await listIntegrations(prisma, { clientIds });
  return NextResponse.json({ integrations });
}

export async function POST(req: NextRequest) {
  const g = await gate("admin_websocket");
  if ("error" in g) return NextResponse.json({ error: g.error }, { status: g.status });
  const s = g.session;

  let body: Record<string, unknown>;
  try { body = await req.json(); }
  catch { return NextResponse.json({ error: "invalid JSON" }, { status: 400 }); }

  const { clientId, name, platform, accountId, clientIdCred, clientSecretCred, accountIdCred } = body;

  if (!clientId || !name || !platform) {
    return NextResponse.json({ error: "clientId, name, and platform are required" }, { status: 400 });
  }

  const visible = await resolveClientSet(s);
  if (!visible.includes(clientId as string)) {
    return NextResponse.json({ error: "client not visible" }, { status: 403 });
  }

  if (platform !== "zoom") {
    return NextResponse.json({ error: `unsupported platform: ${platform}` }, { status: 400 });
  }

  const integration = await createIntegration(prisma, {
    clientId: clientId as string,
    name: name as string,
    platform: platform as string,
    accountId: accountId as string | undefined,
    clientIdCred: clientIdCred as string | undefined,
    clientSecretCred: clientSecretCred as string | undefined,
    accountIdCred: accountIdCred as string | undefined,
  });

  return NextResponse.json({ integration }, { status: 201 });
}
```

### 8b. `src/app/api/admin/websockets/[id]/route.ts`

```ts
// GET / PATCH / DELETE /api/admin/websockets/[id]
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { gate, resolveClientSet } from "@/lib/api-utils";
import { getIntegration, updateIntegration, deleteIntegration } from "@/lib/zoom-service";

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const g = await gate("admin_websocket");
  if ("error" in g) return NextResponse.json({ error: g.error }, { status: g.status });
  const s = g.session;

  const { id } = await params;
  const integration = await getIntegration(prisma, id);
  if (!integration) return NextResponse.json({ error: "Integration not found" }, { status: 404 });

  const visible = await resolveClientSet(s);
  if (!visible.includes(integration.clientId)) {
    return NextResponse.json({ error: "Not authorized" }, { status: 403 });
  }

  return NextResponse.json({ integration });
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const g = await gate("admin_websocket");
  if ("error" in g) return NextResponse.json({ error: g.error }, { status: g.status });
  const s = g.session;
  const { id } = await params;

  const existing = await getIntegration(prisma, id);
  if (!existing) return NextResponse.json({ error: "Integration not found" }, { status: 404 });

  const visible = await resolveClientSet(s);
  if (!visible.includes(existing.clientId)) {
    return NextResponse.json({ error: "Not authorized" }, { status: 403 });
  }

  let body: Record<string, unknown>;
  try { body = await req.json(); }
  catch { return NextResponse.json({ error: "invalid JSON" }, { status: 400 }); }

  const input: Parameters<typeof updateIntegration>[1] = {};
  if (body.name !== undefined) input.name = body.name as string;
  if (body.accountId !== undefined) input.accountId = body.accountId as string;
  if (body.clientIdCred !== undefined) input.clientIdCred = body.clientIdCred as string;
  if (body.clientSecretCred !== undefined) input.clientSecretCred = body.clientSecretCred as string;
  if (body.accountIdCred !== undefined) input.accountIdCred = body.accountIdCred as string;

  const updated = await updateIntegration(prisma, id, input);
  return NextResponse.json({ integration: updated });
}

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const g = await gate("admin_websocket");
  if ("error" in g) return NextResponse.json({ error: g.error }, { status: g.status });
  const s = g.session;
  const { id } = await params;

  const existing = await getIntegration(prisma, id);
  if (!existing) return NextResponse.json({ error: "Integration not found" }, { status: 404 });

  const visible = await resolveClientSet(s);
  if (!visible.includes(existing.clientId)) {
    return NextResponse.json({ error: "Not authorized" }, { status: 403 });
  }

  const ok = await deleteIntegration(prisma, id);
  return NextResponse.json({ deleted: ok });
}
```

### 8c. `src/app/api/admin/websockets/[id]/connect/route.ts`

```ts
// POST /api/admin/websockets/[id]/connect — { "action": "connect" | "disconnect" }
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { gate, resolveClientSet } from "@/lib/api-utils";
import { getIntegration } from "@/lib/zoom-service";
import { ZoomWebSocketManager, removeManager, setManager } from "@/lib/zoom-adapter";

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const g = await gate("admin_websocket");
  if ("error" in g) return NextResponse.json({ error: g.error }, { status: g.status });
  const s = g.session;

  const { id } = await params;
  const integration = await getIntegration(prisma, id);
  if (!integration) return NextResponse.json({ error: "Integration not found" }, { status: 404 });

  const visible = await resolveClientSet(s);
  if (!visible.includes(integration.clientId)) {
    return NextResponse.json({ error: "Not authorized" }, { status: 403 });
  }

  const body = await req.json().catch(() => ({})) as Record<string, string>;
  const action = body.action || "";

  if (action === "disconnect") {
    removeManager(id);
    return NextResponse.json({ ok: true, status: "disconnected" });
  }

  if (action === "connect") {
    if (!integration.clientIdCred || !integration.clientSecretCred) {
      return NextResponse.json(
        { error: "Missing credentials: clientId and clientSecret required" },
        { status: 400 }
      );
    }

    // Tear down any existing manager (prevents "Connected in another place")
    removeManager(id);

    const manager = new ZoomWebSocketManager(integration, prisma);
    // Register in the globalThis registry so HMR reloads don't leak
    setManager(id, manager);

    manager.onStatusChange((status) => {
      console.log(`[WS ${id}] status: ${status}`);
    });
    manager.onEvent((eventType) => {
      console.log(`[WS ${id}] event: ${eventType}`);
    });

    manager.connect().then((result) => {
      if (!result.ok) console.error(`[WS ${id}] connect failed: ${result.error}`);
    }).catch((err) => {
      console.error(`[WS ${id}] connect error:`, err);
    });

    return NextResponse.json({
      ok: true,
      status: "connecting",
      message: "Connection initiated. Check event logs for status.",
    });
  }

  return NextResponse.json({ error: "action must be 'connect' or 'disconnect'" }, { status: 400 });
}
```

### 8d. `src/app/api/admin/websockets/[id]/events/route.ts`

```ts
// GET /api/admin/websockets/[id]/events?limit=50
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { gate, resolveClientSet } from "@/lib/api-utils";
import { getIntegration, getEventLogs } from "@/lib/zoom-service";

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const g = await gate("admin_websocket");
  if ("error" in g) return NextResponse.json({ error: g.error }, { status: g.status });
  const s = g.session;
  const { id } = await params;

  const integration = await getIntegration(prisma, id);
  if (!integration) return NextResponse.json({ error: "Integration not found" }, { status: 404 });

  const visible = await resolveClientSet(s);
  if (!visible.includes(integration.clientId)) {
    return NextResponse.json({ error: "Not authorized" }, { status: 403 });
  }

  const url = new URL(req.url);
  const limit = Math.min(parseInt(url.searchParams.get("limit") || "50", 10), 200);

  const events = await getEventLogs(prisma, id, limit);
  return NextResponse.json({ events });
}
```

### 8e. `src/app/api/admin/websockets/[id]/webinars/route.ts`

```ts
// GET /api/admin/websockets/[id]/webinars — list webinars
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { gate, resolveClientSet } from "@/lib/api-utils";
import { getIntegration, listWebinars } from "@/lib/zoom-service";

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const g = await gate("admin_websocket");
  if ("error" in g) return NextResponse.json({ error: g.error }, { status: g.status });
  const s = g.session;
  const { id } = await params;

  const integration = await getIntegration(prisma, id);
  if (!integration) return NextResponse.json({ error: "Integration not found" }, { status: 404 });

  const visible = await resolveClientSet(s);
  if (!visible.includes(integration.clientId)) {
    return NextResponse.json({ error: "Not authorized" }, { status: 403 });
  }

  const webinars = await listWebinars(prisma, id, integration.clientId);
  return NextResponse.json({ webinars });
}
```

### 8f. `src/app/api/admin/websockets/[id]/webinars/[wid]/route.ts`

```ts
// GET /api/admin/websockets/[id]/webinars/[wid] — webinar + participants
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { gate, resolveClientSet } from "@/lib/api-utils";
import { getIntegration, getWebinar } from "@/lib/zoom-service";

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string; wid: string }> }
) {
  const g = await gate("admin_websocket");
  if ("error" in g) return NextResponse.json({ error: g.error }, { status: g.status });
  const s = g.session;
  const { id, wid } = await params;

  const integration = await getIntegration(prisma, id);
  if (!integration) return NextResponse.json({ error: "Integration not found" }, { status: 404 });

  const visible = await resolveClientSet(s);
  if (!visible.includes(integration.clientId)) {
    return NextResponse.json({ error: "Not authorized" }, { status: 403 });
  }

  const webinar = await getWebinar(prisma, wid);
  if (!webinar || webinar.integrationId !== id) {
    return NextResponse.json({ error: "Webinar not found" }, { status: 404 });
  }

  return NextResponse.json({ webinar });
}
```

---

## 9. Setup Script (bootstrap the first integration from .env)

Create `scripts/setup-zoom-ws.ts`:

```ts
// Usage: npx tsx scripts/setup-zoom-ws.ts [clientId]
import { prisma } from "../src/lib/prisma";
import { createIntegration } from "../src/lib/zoom-service";

function loadDotEnv(): void {
  const fs = require("fs");
  const path = require("path");
  const envPath = path.join(process.cwd(), ".env");
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const m = /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line.trim());
    if (!m || line.trim().startsWith("#")) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    if (process.env[m[1]] === undefined) process.env[m[1]] = v;
  }
}

async function main() {
  loadDotEnv();
  const zoomClientId = process.env.ZOOM_CLIENT_ID;
  const zoomClientSecret = process.env.ZOOM_CLIENT_SECRET;
  const zoomAccountId = process.env.ZOOM_ACCOUNT_ID;
  const zoomWsUrl = process.env.ZOOM_WS_URL;

  if (!zoomClientId || !zoomClientSecret || !zoomAccountId) {
    console.error("Missing .env vars: ZOOM_CLIENT_ID, ZOOM_CLIENT_SECRET, ZOOM_ACCOUNT_ID");
    process.exit(1);
  }

  let clientId = process.argv[2];
  if (!clientId) {
    const clients = await prisma.client.findMany({ select: { id: true, name: true } });
    if (clients.length === 0) {
      console.error("No clients found. Create a client first.");
      process.exit(1);
    }
    clientId = clients[0].id;
    console.log(`Using client: ${clients[0].name} (${clientId})`);
  }

  const existing = await prisma.webSocketIntegration.findFirst({
    where: { clientId, platform: "zoom" },
  });

  if (existing) {
    await prisma.webSocketIntegration.update({
      where: { id: existing.id },
      data: {
        clientIdCred: zoomClientId,
        clientSecretCred: zoomClientSecret,
        accountIdCred: zoomAccountId,
        accountId: zoomAccountId,
        wsEndpoint: zoomWsUrl || existing.wsEndpoint,
        subscriptionId: extractSubscriptionId(zoomWsUrl || existing.wsEndpoint),
        updatedAt: new Date(),
      },
    });
    console.log(`Updated: ${existing.id}`);
    console.log(`Next: POST /api/admin/websockets/${existing.id}/connect  body: {"action":"connect"}`);
  } else {
    const integration = await createIntegration(prisma, {
      clientId, name: "Zoom WebSocket", platform: "zoom",
      accountId: zoomAccountId,
      clientIdCred: zoomClientId,
      clientSecretCred: zoomClientSecret,
      accountIdCred: zoomAccountId,
    });
    await prisma.webSocketIntegration.update({
      where: { id: integration.id },
      data: { wsEndpoint: zoomWsUrl, subscriptionId: extractSubscriptionId(zoomWsUrl) },
    });
    console.log(`Created: ${integration.id}`);
    console.log(`Next: POST /api/admin/websockets/${integration.id}/connect  body: {"action":"connect"}`);
  }

  await prisma.$disconnect();
}

function extractSubscriptionId(url: string | undefined): string | undefined {
  if (!url) return undefined;
  const m = /subscriptionId=([^&]+)/.exec(url);
  return m ? m[1] : undefined;
}

main().catch((e) => { console.error("Setup failed:", e); process.exit(1); });
```

Run: `npx tsx scripts/setup-zoom-ws.ts`

---

## 10. Admin UI — WebSocket Integrations Page

Create two files for the admin screen. This assumes your project has:
- A `getSession()` and `can()` helper in `src/lib/session.ts` (or similar)
- A `resolveClientSet(session)` helper
- Basic CSS classes: `.card`, `.table-wrap`, `.badge.good`, `.badge.warn`, `.badge.bad`, `.modal`, `.btn`

### 10a. `src/app/admin/websockets/page.tsx` (server component)

```tsx
// src/app/admin/websockets/page.tsx
import { getSession } from "@/lib/api-utils";
import { can } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import WebSocketsClient from "./page-client";

export const dynamic = "force-dynamic";

export default async function WebSocketsPage() {
  const s = await getSession();
  if (!s) return <div className="card empty">Not signed in.</div>;

  if (!can(s, "admin_websocket")) {
    return <div className="card empty">This panel is admin-only.</div>;
  }

  const clients = await prisma.client.findMany({
    where: { workspaceId: s.workspaceId },
    select: { id: true, name: true },
    orderBy: { name: "asc" },
  });

  const integrations = await prisma.webSocketIntegration.findMany({
    where: { clientId: { in: clients.map((c) => c.id) } },
    include: {
      client: { select: { id: true, name: true } },
      _count: { select: { eventLogs: true, webinars: true } },
    },
    orderBy: { createdAt: "desc" },
  });

  return (
    <>
      <h1>WebSocket Integrations</h1>
      <WebSocketsClient
        clients={clients}
        integrations={integrations.map((i) => ({
          id: i.id,
          clientId: i.clientId,
          clientName: i.client.name,
          platform: i.platform,
          name: i.name,
          accountId: i.accountId,
          status: i.status as any,
          clientIdCred: i.clientIdCred,
          clientSecretCred: i.clientSecretCred,
          accountIdCred: i.accountIdCred,
          wsEndpoint: i.wsEndpoint,
          subscriptionId: i.subscriptionId,
          lastConnectedAt: i.lastConnectedAt?.toISOString() ?? null,
          lastDisconnectedAt: i.lastDisconnectedAt?.toISOString() ?? null,
          lastEventAt: i.lastEventAt?.toISOString() ?? null,
          eventsTotal: i.eventsTotal,
          errorsTotal: i.errorsTotal,
          lastError: i.lastError,
          createdAt: i.createdAt.toISOString(),
          updatedAt: i.updatedAt.toISOString(),
          eventLogsCount: i._count.eventLogs,
          webinarsCount: i._count.webinars,
        }))}
      />
    </>
  );
}
```

### 10b. `src/app/admin/websockets/page-client.tsx` (client component)

This is a large file. The key pieces are:

1. **Main table** — lists all integrations with status badge, event/error counts, and **Connect / Logs / Webinars** buttons. Polls every 10 seconds so it updates live.
2. **CreateModal** — form to create a new Zoom integration (clientId, name, Zoom Client ID, Zoom Client Secret, Zoom Account ID).
3. **ConnectModal** — toggle connect/disconnect; calls the `/connect` API endpoint.
4. **EventLogsModal** — shows the last 50 raw event logs; polls every 5 seconds while open.
5. **WebinarsModal** — lists webinars; on click, fetches the detail view (participants table + attendance KPIs).

> **Copy the full implementation from your existing project** or adapt the
> logic in Section 10a/10b of this prompt. The key API calls are:
>
> ```js
> // Create
> POST /api/admin/websockets
> // Connect / Disconnect
> POST /api/admin/websockets/${id}/connect  body: { action: "connect" | "disconnect" }
> // Get events
> GET  /api/admin/websockets/${id}/events?limit=50
> // List webinars
> GET  /api/admin/websockets/${id}/webinars
> // Webinar detail
> GET  /api/admin/websockets/${id}/webinars/${wid}
> ```

---

## 11. Leads → Zoom Tab

### 11a. Sidebar entry

In your sidebar navigation component, under the "Leads" section, add:

```tsx
{
  href: "/zoom-leads",
  label: "Zoom",
  section: "Leads",
}
```

### 11b. `src/app/zoom-leads/page.tsx`

This is a **server component** that reads from the DB directly (no API route needed):

```tsx
// src/app/zoom-leads/page.tsx
import { getSession, resolveClientSet } from "@/lib/api-utils";
import { prisma } from "@/lib/prisma";
import Link from "next/link";

export const dynamic = "force-dynamic";

function fmtDur(sec: number | null | undefined): string {
  if (!sec || sec <= 0) return "—";
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

function ist(iso: string): string {
  return new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" });
}

export default async function ZoomLeadsPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const s = await getSession();
  if (!s) return <div className="card empty">Not signed in.</div>;

  const sp: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(await searchParams)) sp[k] = Array.isArray(v) ? v[0] : v;
  const clientSet = await resolveClientSet(s, sp.client ?? "all");
  if (clientSet.length === 0) return <div className="card empty">No visible client.</div>;

  const integrations = await prisma.webSocketIntegration.findMany({
    where: { platform: "zoom", clientId: { in: clientSet } },
    select: { id: true, name: true, clientId: true, status: true, client: { select: { name: true } } },
  });

  if (integrations.length === 0) {
    return (
      <div className="card empty">
        No Zoom WebSocket integration configured for this client yet.
        Set one up in <Link href="/admin/websockets" style={{ color: "#7aa2ff" }}>
          WebSocket Integrations
        </Link>, connect it, and meetings will appear here.
      </div>
    );
  }

  const webinarRows = await prisma.zoomWebinar.findMany({
    where: { integrationId: { in: integrations.map((i) => i.id) } },
    include: {
      participants: {
        where: { clientId: { in: clientSet } },
        orderBy: { joinTime: "desc" },
      },
    },
    orderBy: { startTime: "desc" },
  });

  const totalParticipants = webinarRows.reduce((n, w) => n + w.participants.length, 0);

  const STATUS_BADGE: Record<string, string> = {
    scheduled: "warn", started: "good", ended: "",
  };
  const P_STATUS_BADGE: Record<string, string> = {
    present: "good", completed: "good", left: "warn", absent: "bad",
  };

  return (
    <>
      <h1>Zoom — {webinarRows.length} meeting{webinarRows.length === 1 ? "" : "s"}</h1>

      {webinarRows.length === 0 ? (
        <div className="card empty">
          No meetings received yet. Connect the Zoom integration and meetings
          will appear here as events stream in.
        </div>
      ) : (
        webinarRows.map((w) => {
          const ig = integrations.find((i) => i.id === w.integrationId);
          const live = w.status === "started";
          return (
            <div className="card mb" key={w.id}>
              <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                <strong style={{ fontSize: 15 }}>{w.topic || "(untitled)"}</strong>
                <span className={`badge ${STATUS_BADGE[w.status] ?? ""}`}>
                  {live ? "Live now" : w.status}
                </span>
                <span className="muted" style={{ fontSize: 12 }}>
                  {ig?.client?.name ? `${ig.client.name} · ` : ""}
                  started {ist(w.startTime.toISOString())}
                  {w.endTime
                    ? ` · ended ${ist(w.endTime.toISOString())}`
                    : live ? " · in progress" : ""}
                </span>
              </div>

              {w.participants.length > 0 ? (
                <div className="table-wrap" style={{ marginTop: 12 }}>
                  <table>
                    <thead>
                      <tr>
                        <th>Name</th>
                        <th>Email</th>
                        <th>Joined</th>
                        <th>Left</th>
                        <th>Duration</th>
                        <th>Rejoins</th>
                        <th>Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {w.participants.map((p) => (
                        <tr key={p.id}>
                          <td>{p.name || "—"}</td>
                          <td className="mono" style={{ fontSize: 12 }}>{p.email || "—"}</td>
                          <td className="mono" style={{ fontSize: 12 }}>
                            {p.joinTime ? ist(p.joinTime.toISOString()) : "—"}
                          </td>
                          <td className="mono" style={{ fontSize: 12 }}>
                            {p.leaveTime ? ist(p.leaveTime.toISOString()) : "—"}
                          </td>
                          <td>{p.totalDuration ? fmtDur(p.totalDuration) : "—"}</td>
                          <td>{p.rejoins || "—"}</td>
                          <td>
                            <span className={`badge ${P_STATUS_BADGE[p.status] ?? ""}`}>
                              {p.status}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="muted" style={{ marginTop: 10, fontSize: 12 }}>
                  No participants yet for this meeting.
                </div>
              )}
            </div>
          );
        })
      )}

      {integrations.length > 0 && (
        <div className="muted" style={{ fontSize: 11 }}>
          {integrations.length} Zoom integration{integrations.length === 1 ? "" : "s"} ·
          {totalParticipants} participant{totalParticipants === 1 ? "" : "s"} tracked ·
          data updates as events stream in — refresh after a meeting starts/ends.
        </div>
      )}
    </>
  );
}
```

---

## 12. Testing Checklist

After integration, verify each step before moving to the next:

```bash
# 1. DB migration applied
npx prisma db push
# or
npx prisma migrate dev --name add_zoom_ws

# 2. Bootstrap the integration (uses .env)
npx tsx scripts/setup-zoom-ws.ts

# 3. Start the dev server
npm run dev

# 4. Connect (open in browser as admin or use curl)
# Replace <INTEGRATION_ID> with the id printed in step 2.
curl -X POST http://localhost:3000/api/admin/websockets/<INTEGRATION_ID>/connect \
  -H "Content-Type: application/json" \
  -d '{"action":"connect"}'

# 5. Watch the server console for:
#    [ZoomWS] Connecting to: wss://ws.zoom.us/ws?subscriptionId=...
#    [ZoomWS] Connected to ...
#    [ZoomWS] event: meeting.started   ← or webinar.*
#    [ZoomWS] event: meeting.participant_joined
#    etc.

# 6. Check the DB
sqlite3 prisma/dev.db "SELECT eventType, COUNT(*) FROM WebSocketEventLog GROUP BY eventType;"
sqlite3 prisma/dev.db "SELECT topic, startTime, status FROM ZoomWebinar;"

# 7. Open the admin websockets page in the browser
#    /admin/websockets → Connect button → Logs → Webinars
```

### Recovery protocol if Zoom rate-limits you

Zoom will rate-limit a subscription if you reconnect too aggressively
(typically after ~3–5 fast reconnects in a row):

1. **Disconnect** the integration via the UI or API.
2. **Wait 90–120 seconds** with no reconnection attempts.
3. **Connect once.** Don't repeatedly click Connect in quick succession.
4. The backoff logic in the adapter handles auto-reconnects with
   exponential delays (1s, 2s, 4s … capped at 60s) and respects Zoom's
   "wait N seconds" rate-limit messages.

### Important: keep the dev server running

The WebSocket connection lives in the Node process. If the dev server
restarts (HMR, crash, Ctrl+C), **you must manually reconnect** via the
admin UI — the connection does not auto-start on boot. To make it
auto-start, add a startup hook that calls `connect()` on all
`status === "connected"` integrations when the server boots.

---

## 13. What to Adapt for Your Live Deployment

| What | What to change |
|---|---|
| `ws` package | Ensure `npm install ws` and `npm install -D @types/ws` |
| Prisma | `npx prisma generate` after adding the 4 models |
| Path aliases | `@/lib/...` — verify your `tsconfig.json` has the `@/*` path alias set up (most Next.js projects do) |
| `getSession` / `can` / `gate` / `resolveClientSet` | These are your project's auth helpers. The Zoom code calls them the same way your other routes do — if your helpers are named differently, update the imports in the route files |
| `prisma` singleton | The code assumes `import { prisma } from "@/lib/prisma"` — adapt if your Prisma client is in a different location |
| CSS classes | The UI uses `.card`, `.table-wrap`, `.badge.good/.warn/.bad`, `.modal`, `.btn` — add any missing classes to your global stylesheet |
| Zoom account | Make sure your Zoom Server-to-Server OAuth app has the **Webinars** and **Meetings** scopes enabled, and the account has the **Zoom Meeting/Webinar** plan (webinars are a paid feature) |
| .env | `ZOOM_CLIENT_ID`, `ZOOM_CLIENT_SECRET`, `ZOOM_ACCOUNT_ID` — and optionally `ZOOM_WS_URL` if you want to pre-fill the WS endpoint |
| **Never commit** | The Zoom Client Secret, the .env file, and `prisma/dev.db*` to git |
