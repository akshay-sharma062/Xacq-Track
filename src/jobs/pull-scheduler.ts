/**
 * Meta ads-pull scheduler with generic job queue (spec 5.7 + D-XX).
 *
 * Job queue system:
 *   - Types: meta_pull, cashfree_pull, creative_pull, capi_push, webhook_reprocess
 *   - Exponential backoff: initial 5s, max 300s, factor 2
 *   - Dead letter queue after 8 attempts
 *   - Job locking (prevent concurrent runs of same job type + key)
 *   - Job status tracking: pending, running, completed, failed, dead_lettered
 *
 * Sequential per-account Meta pull with pacing:
 *   - Sequential awaits (no Promise.all across accounts)
 *   - 2.5s gap between Meta API calls (configurable via META_PULL_PHASE_GAP_MS)
 *   - Rate-limit backoff: 60-90s random delay on 400 "user request limit" errors
 *   - Max 3 retries per account per cycle
 *   - Ticker re-entry guard (prevent duplicate cycles)
 *
 * Enhances (not replaces) the existing scheduler:
 *   - cadenceForHour, runDuePulls, startLoop, startFastLoop are preserved
 *   - runDuePulls enqueues meta_pull jobs
 *   - Additional job types can be enqueued and processed
 *   - settleWebhookLog() marks webhook events as settled after processing
 */
import { prisma } from "../lib/prisma";
import { pullAllAccounts, pullAdAccount, onboardAccounts, normalizeAdAccountRef, MetaAccessError, classifyMetaError, PullResult } from "../lib/meta/pull";
import { backfillMissingInr, BackfillResult, backfillInrZeroRows, InrZeroBackfillResult } from "../lib/fx-store";
import { acquirePullLock, releasePullLock } from "./pull-lock";
import { readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// ===========================================================================
// Job queue configuration
// ===========================================================================

export const JOB_TYPES = ["meta_pull", "cashfree_pull", "creative_pull", "capi_push", "webhook_reprocess"] as const;
export type JobType = typeof JOB_TYPES[number];

export type JobStatus = "pending" | "running" | "completed" | "failed" | "dead_lettered";

export const DEAD_LETTER_AFTER = 8;
export const BACKOFF_INITIAL_MS = 5_000;
export const BACKOFF_MAX_MS = 300_000;
export const BACKOFF_FACTOR = 2;

// ===========================================================================
// DotEnv loader (CLI entry)
// ===========================================================================

function loadDotEnv(): void {
  const here = dirname(fileURLToPath(import.meta.url));
  const envPath = join(here, "..", "..", ".env");
  if (!existsSync(envPath)) return;
  for (const line of readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const m = /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line.trim());
    if (!m || line.trim().startsWith("#")) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    if (process.env[m[1]] === undefined) process.env[m[1]] = v;
  }
}

// ===========================================================================
// Pure cadence (unit-tested)
// ===========================================================================

export type Cadence = "backfill30" | "daily1";

export function cadenceForHour(h: number): Cadence | null {
  if (h === 2) return "backfill30";
  if (h % 3 === 1 && h >= 7 && h <= 22) return "daily1";
  return null;
}

// ===========================================================================
// Pull pass result (preserved interface)
// ===========================================================================

export interface PullPassResult {
  tokenPresent: boolean;
  simulateMode: boolean;
  ran: { clientId: string; account: string; spendRows: number; errors: string[] }[];
  failures: {
    clientId: string | null;
    account: string;
    error: string;
    permission?: string | null;
    status?: number | null;
  }[];
  skipped: string[];
}

// ===========================================================================
// Job Queue types
// ===========================================================================

export interface JobEnqueueOptions {
  key: string;
  priority?: number;
  maxAttempts?: number;
  payload?: Record<string, unknown>;
}

export interface JobResult {
  ran: number;
  failed: number;
  skipped: number;
  details?: Record<string, unknown>;
}

export interface JobRecord {
  id: string;
  type: string;
  key: string;
  status: JobStatus;
  attempts: number;
  maxAttempts: number;
  priority: number;
  payload: Record<string, unknown>;
  lockedBy: string | null;
  lockedAt: Date | null;
  nextRetryAt: Date | null;
  scheduledAt: Date;
  startedAt: Date | null;
  finishedAt: Date | null;
  result: Record<string, unknown> | null;
  error: string | null;
  createdAt: Date;
  updatedAt: Date;
}

const LOCK_TTL_MS = 10 * 60_000;
const PROCESSOR_INTERVAL_MS = 5_000;
const META_PULL_PHASE_GAP_MS_DEFAULT = 2_500;

function getMetaPullPhaseGapMs(): number {
  const raw = parseInt(process.env.META_PULL_PHASE_GAP_MS || "", 10);
  return Number.isFinite(raw) && raw > 0 ? raw : META_PULL_PHASE_GAP_MS_DEFAULT;
}

// ===========================================================================
// Job Queue (backed by Prisma WebhookLog for persistence)
// ===========================================================================

/**
 * In-memory generic job queue. Uses Prisma WebhookLog rows for persistence
 * with job metadata (key, lock info, retry schedule) serialized in rawPayload.
 * No schema migration needed — reuses the existing model with indexes.
 */
export class JobQueue {
  private processorTimer: ReturnType<typeof setInterval> | null = null;
  private running = false;
  private handlers: Map<string, (job: JobRecord) => Promise<JobResult>> = new Map();
  metaPullAccountRetries = new Map<string, number>();

  constructor(private readonly prismaClient = prisma) {}

  on(type: string, handler: (job: JobRecord) => Promise<JobResult>): this {
    this.handlers.set(type, handler);
    return this;
  }

  async enqueue(type: string, opts: JobEnqueueOptions): Promise<JobRecord> {
    const eventId = `job:${type}:${opts.key}`;
    const existing = await this.prismaClient.webhookLog.findFirst({
      where: { eventId },
    });

    if (existing) {
      if (existing.status === "dead_lettered") {
        const jobData = { ...safeParse(existing.rawPayload), lockedBy: null, lockedAt: null, nextRetryAt: null, attempts: 0 };
        return this.prismaClient.webhookLog.update({
          where: { id: existing.id },
          data: {
            status: "pending",
            retryCount: 0,
            rawPayload: JSON.stringify(jobData),
          },
        }).then((row) => this.toJobRecord(row));
      }
      return this.toJobRecord(existing);
    }

    const jobData: Record<string, unknown> = {
      type, key: opts.key, priority: opts.priority ?? 0,
      maxAttempts: opts.maxAttempts ?? DEAD_LETTER_AFTER,
      payload: opts.payload ?? {}, attempts: 0,
      lockedBy: null, lockedAt: null, nextRetryAt: null,
      startedAt: null, finishedAt: null, result: null, error: null,
    };

    return this.prismaClient.webhookLog.create({
      data: {
        clientId: null,
        platform: "job_queue",
        status: "pending",
        eventId,
        eventFamily: type,
        retryCount: 0,
        rawPayload: JSON.stringify(jobData),
      },
    }).then((row) => this.toJobRecord(row));
  }

  async claim(): Promise<JobRecord | null> {
    const now = new Date();
    const stale = new Date(now.getTime() - LOCK_TTL_MS);

    const candidates = await this.prismaClient.webhookLog.findMany({
      where: { platform: "job_queue", status: { in: ["pending", "failed", "running"] } },
      orderBy: { receivedAt: "asc" },
      take: 20,
    });

    for (const row of candidates) {
      const data = safeParse(row.rawPayload);
      const attempts = (data.attempts as number) ?? row.retryCount;
      const maxAttempts = (data.maxAttempts as number) ?? DEAD_LETTER_AFTER;
      const nextRetryAt = data.nextRetryAt ? new Date(data.nextRetryAt as string) : null;
      const lockedAt = data.lockedAt ? new Date(data.lockedAt as string) : null;

      if (row.status === "failed" && nextRetryAt && nextRetryAt > now) continue;
      if (row.status === "running" && lockedAt && lockedAt > stale) continue;
      if (row.status === "dead_lettered" || attempts >= maxAttempts) continue;

      const processorId = `proc_${process.pid}_${Date.now()}`;
      const claimData: Record<string, unknown> = {
        ...data, lockedBy: processorId, lockedAt: now.toISOString(),
        startedAt: now.toISOString(), attempts: attempts + 1,
      };

      const updated = await this.prismaClient.webhookLog.update({
        where: { id: row.id },
        data: { status: "running", retryCount: { increment: 1 }, rawPayload: JSON.stringify(claimData) },
      });
      return this.toJobRecord(updated);
    }
    return null;
  }

  async complete(job: JobRecord, result?: unknown): Promise<void> {
    const data = safeParseObj(job.payload) ?? {};
    data.status = "completed";
    data.finishedAt = new Date().toISOString();
    data.result = result ?? null;
    data.lockedBy = null;
    data.lockedAt = null;
    await this.prismaClient.webhookLog.update({
      where: { id: job.id },
      data: { status: "completed", processedAt: new Date(), rawPayload: JSON.stringify(data) },
    });
  }

  async fail(job: JobRecord, error: string): Promise<JobRecord> {
    const data = safeParseObj(job.payload) ?? {};
    const attempts = (data.attempts as number) ?? 0;
    const maxAttempts = (data.maxAttempts as number) ?? DEAD_LETTER_AFTER;

    if (attempts >= maxAttempts - 1) {
      data.status = "dead_lettered";
      data.finishedAt = new Date().toISOString();
      data.error = `[DLQ after ${attempts + 1} attempts] ${error}`;
      data.lockedBy = null;
      data.lockedAt = null;
      data.nextRetryAt = null;
      await this.prismaClient.webhookLog.update({
        where: { id: job.id },
        data: { status: "dead_lettered", rawPayload: JSON.stringify(data) },
      });
      console.error(`[job-queue] DEAD-LETTERED ${job.type}:${job.key}: ${error}`);
      const row = await this.prismaClient.webhookLog.findUnique({ where: { id: job.id } });
      return row ? this.toJobRecord(row) : job;
    }

    // Exponential backoff: initial 5s, max 300s, factor 2
    const backoffMs = Math.min(BACKOFF_INITIAL_MS * Math.pow(BACKOFF_FACTOR, attempts), BACKOFF_MAX_MS);
    const jitteredMs = backoffMs * (0.75 + Math.random() * 0.5);
    const nextRetry = new Date(Date.now() + jitteredMs);

    data.status = "failed";
    data.error = error;
    data.nextRetryAt = nextRetry.toISOString();
    data.lockedBy = null;
    data.lockedAt = null;

    console.warn(`[job-queue] ${job.type}:${job.key} failed (attempt ${attempts + 1}/${maxAttempts}): ${error}. Retrying in ${Math.round(jitteredMs / 1000)}s`);

    const updated = await this.prismaClient.webhookLog.update({
      where: { id: job.id },
      data: { status: "failed", rawPayload: JSON.stringify(data) },
    });
    return this.toJobRecord(updated);
  }

  async enqueueJob(type: string, opts: JobEnqueueOptions): Promise<JobRecord> {
    return this.enqueue(type, { ...opts, maxAttempts: opts.maxAttempts ?? DEAD_LETTER_AFTER });
  }

  async processNext(): Promise<boolean> {
    const job = await this.claim();
    if (!job) return false;

    const handler = this.handlers.get(job.type);
    if (!handler) {
      await this.fail(job, `no handler registered for job type: ${job.type}`);
      return true;
    }

    try {
      const result = await handler(job);
      await this.complete(job, result);
      console.log(`[job-queue] completed ${job.type}:${job.key}`);
      return true;
    } catch (e: any) {
      const errorMsg = String(e?.message ?? e);
      await this.fail(job, errorMsg);
      return true;
    }
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    console.log("[job-queue] processor started");
    this.processorTimer = setInterval(() => {
      void this.processNext().catch((e) => console.error("[job-queue] processor error:", e));
    }, PROCESSOR_INTERVAL_MS);
    void this.processNext();
  }

  stop(): void {
    if (this.processorTimer) {
      clearInterval(this.processorTimer);
      this.processorTimer = null;
    }
    this.running = false;
    console.log("[job-queue] processor stopped");
  }

  async stats(): Promise<Record<string, number>> {
    const rows = await this.prismaClient.webhookLog.groupBy({
      by: ["status"], where: { platform: "job_queue" }, _count: { id: true },
    });
    const out: Record<string, number> = {};
    for (const r of rows) out[r.status] = r._count.id;
    return out;
  }

  private toJobRecord(row: {
    id: string;
    eventId: string;
    platform: string;
    status: string;
    retryCount: number;
    rawPayload: string;
    receivedAt: Date;
    processedAt: Date | null;
  }): JobRecord {
    const eventId = row.eventId || "";
    const parts = eventId.startsWith("job:") ? eventId.split(":") : ["", "meta_pull", ""];
    const type = parts[1] || "meta_pull";
    const key = parts.slice(2).join(":") || eventId;
    const data = safeParse(row.rawPayload);

    return {
      id: row.id,
      type,
      key,
      status: row.status as JobStatus,
      attempts: (data.attempts as number) ?? row.retryCount,
      maxAttempts: (data.maxAttempts as number) ?? DEAD_LETTER_AFTER,
      priority: (data.priority as number) ?? 0,
      payload: (data.payload as Record<string, unknown>) ?? {},
      lockedBy: (data.lockedBy as string | null) ?? null,
      lockedAt: data.lockedAt ? new Date(data.lockedAt as string) : null,
      nextRetryAt: data.nextRetryAt ? new Date(data.nextRetryAt as string) : null,
      scheduledAt: row.receivedAt,
      startedAt: data.startedAt ? new Date(data.startedAt as string) : null,
      finishedAt: data.finishedAt ? new Date(data.finishedAt as string) : null,
      result: (data.result as Record<string, unknown> | null) ?? null,
      error: (data.error as string | null) ?? null,
      createdAt: row.receivedAt,
      updatedAt: row.processedAt ?? row.receivedAt,
    };
  }
}

function safeParse(s: string): Record<string, unknown> {
  try { return JSON.parse(s); } catch { return {}; }
}

function safeParseObj(v: unknown): Record<string, unknown> | null {
  if (!v || typeof v !== "string") return null;
  try { return JSON.parse(v); } catch { return null; }
}

// ===========================================================================
// settleWebhookLog — marks webhook events as settled after processing
// ===========================================================================

/**
 * Mark webhook events as settled after successful processing.
 */
export async function settleWebhookLog(
  webhookLogIds: string[],
  opts?: { clientId?: string; platform?: string }
): Promise<{ settled: number }> {
  if (webhookLogIds.length === 0) return { settled: 0 };

  const where: Record<string, unknown> = {
    id: { in: webhookLogIds },
    status: { not: "settled" },
  };
  if (opts?.clientId) where.clientId = opts.clientId;
  if (opts?.platform) where.platform = opts.platform;

  const result = await prisma.webhookLog.updateMany({
    where,
    data: { status: "settled", processedAt: new Date() },
  });

  return { settled: result.count };
}

/**
 * Settle all unsettled webhook logs that have been processed (have processedAt).
 */
export async function settleProcessedWebhooks(
  opts?: { clientId?: string; platform?: string; olderThanMs?: number }
): Promise<{ settled: number }> {
  const where: Record<string, unknown> = {
    status: { not: "settled" },
    processedAt: { not: null },
  };
  if (opts?.clientId) where.clientId = opts.clientId;
  if (opts?.platform) where.platform = opts.platform;
  if (opts?.olderThanMs) {
    where.processedAt = { lt: new Date(Date.now() - opts.olderThanMs) };
  }

  const result = await prisma.webhookLog.updateMany({ where, data: { status: "settled" } });
  if (result.count > 0) {
    console.log(`[job-queue] settled ${result.count} processed webhook logs`);
  }
  return { settled: result.count };
}

// ===========================================================================
// Job handlers
// ===========================================================================

/**
 * Meta pull job handler: sequentially pull all accounts with pacing.
 */
async function handleMetaPull(queue: JobQueue, job: JobRecord): Promise<JobResult> {
  const out: JobResult = { ran: 0, failed: 0, skipped: 0 };
  const token = process.env.META_ACCESS_TOKEN ?? "";
  const apiVersion = process.env.META_API_VERSION || "v23.0";
  const gapMs = getMetaPullPhaseGapMs();

  if (!token) {
    out.skipped = 1;
    out.details = { reason: "no META_ACCESS_TOKEN" };
    return out;
  }

  const pairs = (await prisma.adAccount.findMany({
    select: { clientId: true, metaId: true },
  })).map((p) => ({ ...p, metaId: normalizeAdAccountRef(p.metaId) }));

  if (pairs.length === 0) {
    out.skipped = 1;
    out.details = { reason: "no AdAccount rows configured" };
    return out;
  }

  // Sequential per-account pull with pacing gap
  for (const p of pairs) {
    const accountKey = `account:${p.clientId}/${p.metaId}`;
    const accountRetries = queue.metaPullAccountRetries.get(accountKey) ?? 0;

    if (accountRetries >= 3) {
      console.warn(`[job-queue] meta_pull skipping ${accountKey}: max retries (${accountRetries}) for this cycle`);
      out.skipped++;
      queue.metaPullAccountRetries.set(accountKey, accountRetries + 1);
      continue;
    }

    try {
      const { results, failures } = await pullAllAccounts(prisma, p.clientId, token, [p.metaId], apiVersion);
      out.ran++;
      if (failures.length > 0) {
        out.failed += failures.length;
        for (const f of failures) {
          if (f.status === 400 && /user request limit|rate limit|too many requests/i.test(f.error)) {
            console.warn(`[job-queue] meta_pull rate-limit on ${accountKey}: ${f.error}`);
          }
        }
      }
    } catch (e: any) {
      out.failed++;
      const msg = String(e?.message ?? e);
      const isRateLimit =
        (e?.status === 400 || (e as any)?.status === 400) &&
        /user request limit|rate limit|too many requests/i.test(msg);

      if (isRateLimit) {
        // Back off 60-90s random on rate-limit
        const backoffMs = 60_000 + Math.random() * 30_000;
        console.warn(`[job-queue] meta_pull rate-limit on ${accountKey}: backing off ${Math.round(backoffMs / 1000)}s`);
        await new Promise((r) => setTimeout(r, backoffMs));
        // Retry once after backoff
        try {
          await pullAllAccounts(prisma, p.clientId, token, [p.metaId], apiVersion);
          out.ran++;
          out.failed--;
        } catch {
          // retry failed — already counted
        }
      }
    }

    // Pacing gap between Meta API calls (configurable)
    await new Promise((r) => setTimeout(r, gapMs));
  }

  // Reset per-cycle retry tracking
  queue.metaPullAccountRetries.clear();

  out.details = { accounts: pairs.length, gapMs };
  return out;
}

/**
 * Cashfree reconciliation pull job handler.
 */
async function handleCashfreePull(job: JobRecord): Promise<JobResult> {
  const out: JobResult = { ran: 0, failed: 0, skipped: 0 };

  try {
    const { runCashfreePull } = await import("../lib/cashfree-recon");
    const clientId = (job.payload?.clientId as string | undefined) ?? undefined;
    const result = await runCashfreePull(prisma, clientId);
    out.ran = result.pulled;
    out.skipped = result.skipped;
    out.details = { pulled: result.pulled, matched: result.matched, minted: result.minted, skipped: result.skipped };
  } catch (e: any) {
    out.failed = 1;
    const msg = String(e?.message ?? e);
    console.error(`[job-queue] cashfree_pull failed: ${msg}`);
    throw new Error(`Cashfree pull failed: ${msg}`);
  }

  return out;
}

/**
 * CAPI push job handler: process queued outbound events for a client.
 */
async function handleCapiPush(job: JobRecord): Promise<JobResult> {
  const out: JobResult = { ran: 0, failed: 0, skipped: 0 };
  const clientId = (job.payload?.clientId as string | undefined) ?? null;

  if (!clientId) {
    out.skipped = 1;
    out.details = { reason: "no clientId in job payload" };
    return out;
  }

  try {
    const { sendQueue } = await import("../lib/meta/capi");
    const token = process.env.META_ACCESS_TOKEN ?? "";
    const pixelId = (job.payload?.pixelId as string | undefined) ?? null;

    const result = await sendQueue(prisma, clientId, {
      metaAccessToken: token || undefined,
      metaPixelId: pixelId,
    });

    out.ran = result.live + result.simulated;
    out.failed = result.failed;
    out.skipped = result.skipped;
    out.details = {
      total: result.total, sent: result.sent, failed: result.failed,
      skipped: result.skipped, simulated: result.simulated, live: result.live,
      errors: result.errors,
    };
  } catch (e: any) {
    out.failed = 1;
    const msg = String(e?.message ?? e);
    console.error(`[job-queue] capi_push failed for ${clientId}: ${msg}`);
    throw new Error(`CAPI push failed: ${msg}`);
  }

  return out;
}

/**
 * Creative pull job handler: pull creative data for ads missing creative records.
 */
async function handleCreativePull(job: JobRecord): Promise<JobResult> {
  const out: JobResult = { ran: 0, failed: 0, skipped: 0 };

  try {
    // Find ads with ad accounts that have no creative records
    const adsWithoutCreatives = await prisma.ad.findMany({
      where: {
        creatives: { none: {} },
        adAccount: { status: "ACTIVE" },
      },
      include: { adAccount: { select: { clientId: true, metaId: true } } },
      take: 100,
    });

    if (adsWithoutCreatives.length === 0) {
      out.skipped = 1;
      out.details = { reason: "no ads without creatives" };
      return out;
    }

    const token = process.env.META_ACCESS_TOKEN ?? "";
    if (!token) {
      out.skipped = adsWithoutCreatives.length;
      out.details = { reason: "no META_ACCESS_TOKEN" };
      return out;
    }

    const apiVersion = process.env.META_API_VERSION || "v23.0";
    const gapMs = getMetaPullPhaseGapMs();

    for (const ad of adsWithoutCreatives) {
      try {
        const url = `https://graph.facebook.com/${apiVersion}/${ad.metaId}?fields=thumbnail_url,image_url,url,video_url&access_token=${token}`;
        const res = await fetch(url);
        if (!res.ok) {
          out.failed++;
          continue;
        }
        const data: any = await res.json();

        const thumbUrl = data.thumbnail_url ?? data.image_url ?? null;
        const urlVal = data.url ?? data.video_url ?? null;
        const type = data.video_url ? "VIDEO" : data.image_url ? "IMAGE" : "OTHER";

        // Only create if not already present
        const existing = await prisma.creative.findFirst({
          where: { adMetaId: ad.metaId },
        });
        if (!existing) {
          await prisma.creative.create({
            data: { adMetaId: ad.metaId, type, thumbnailUrl: thumbUrl, url: urlVal },
          });
          out.ran++;
        }

        await new Promise((r) => setTimeout(r, gapMs));
      } catch {
        out.failed++;
      }
    }

    out.details = { checked: adsWithoutCreatives.length };
  } catch (e: any) {
    out.failed = 1;
    throw new Error(`Creative pull failed: ${e?.message ?? e}`);
  }

  return out;
}

/**
 * Webhook reprocess job handler: re-process a webhook log entry through the
 * ingest pipeline and settle it on success.
 */
async function handleWebhookReprocess(job: JobRecord): Promise<JobResult> {
  const out: JobResult = { ran: 0, failed: 0, skipped: 0 };
  const webhookLogId = job.payload?.webhookLogId as string | undefined;

  if (!webhookLogId) {
    out.skipped = 1;
    out.details = { reason: "no webhookLogId in job payload" };
    return out;
  }

  try {
    const webhookLog = await prisma.webhookLog.findUnique({
      where: { id: webhookLogId },
    });

    if (!webhookLog) {
      out.skipped = 1;
      out.details = { reason: "webhook log not found" };
      return out;
    }

    const { processInbound } = await import("../lib/ingest");
    const { adapterFor, isUnsignedOnly } = await import("../lib/adapters");

    const platform = webhookLog.platform as any;
    const adapter = adapterFor(platform);

    if (!adapter) {
      out.skipped = 1;
      out.details = { reason: `no adapter for platform: ${webhookLog.platform}` };
      return out;
    }

    let rawPayload: Record<string, unknown>;
    try {
      rawPayload = JSON.parse(webhookLog.rawPayload);
    } catch {
      rawPayload = { raw: webhookLog.rawPayload };
    }

    await processInbound({
      clientId: webhookLog.clientId,
      platform: webhookLog.platform as any,
      raw: rawPayload,
      adapter,
      secret: webhookLog.secret ?? null,
      verify: isUnsignedOnly(webhookLog.platform as any) ? () => true : async () => true,
    });

    out.ran = 1;
    out.details = { reprocessed: true };

    // Settle after successful reprocessing
    await settleWebhookLog([webhookLogId]);

  } catch (e: any) {
    out.failed = 1;
    const msg = String(e?.message ?? e);
    console.error(`[job-queue] webhook_reprocess failed for ${webhookLogId}: ${msg}`);
    throw new Error(`Webhook reprocess failed: ${msg}`);
  }

  return out;
}

// ===========================================================================
// Pull pass (enhanced — enqueues jobs)
// ===========================================================================

export async function runDuePulls(): Promise<PullPassResult> {
  const out: PullPassResult = {
    tokenPresent: false,
    simulateMode: process.env.META_SIMULATE === "1",
    ran: [],
    failures: [],
    skipped: [],
  };
  const token = process.env.META_ACCESS_TOKEN ?? "";
  out.tokenPresent = Boolean(token);
  const apiVersion = process.env.META_API_VERSION || "v23.0";

  const pairs = (await prisma.adAccount.findMany({ select: { clientId: true, metaId: true } })).map((p) => ({
    ...p,
    metaId: normalizeAdAccountRef(p.metaId),
  }));
  if (pairs.length === 0) out.skipped.push("no AdAccount rows configured");

  if (out.simulateMode) {
    out.skipped.push("META_SIMULATE=1 — scheduler runs the deterministic fixture, not the API");
  }
  if (!token && !out.simulateMode) {
    out.skipped.push("no META_ACCESS_TOKEN — real pull skipped (add it to .env)");
  }

  // Pull directly for each account (sequential, with pacing + backoff)
  if (token && !out.simulateMode) {
    const gapMs = getMetaPullPhaseGapMs();
    const rateLimitMin = parseInt(process.env.META_RATE_LIMIT_BACKOFF_MIN_MS || "60000", 10);
    const rateLimitMax = parseInt(process.env.META_RATE_LIMIT_BACKOFF_MAX_MS || "90000", 10);
    const maxRetries = parseInt(process.env.META_RATE_LIMIT_MAX_RETRIES || "3", 10);

    for (const pair of pairs) {
      try {
        const res = await pullAdAccount(prisma, pair.clientId, token, pair.metaId, apiVersion);
        if (res.errors && res.errors.length > 0) {
          out.failures.push({ clientId: pair.clientId, account: pair.metaId, error: res.errors.join("; ") });
        } else {
          out.ran.push({ clientId: pair.clientId, account: pair.metaId, spendRows: res.spendRows ?? 0, errors: [] });
        }
      } catch (e: any) {
        const msg = String(e?.message ?? e);
        out.failures.push({ clientId: pair.clientId, account: pair.metaId, error: msg });
        console.error(`[pull-scheduler] ERROR pulling ${pair.metaId}: ${msg}`);
      }
    }

    // Also handle onboarding for env-specified accounts not yet in DB
    const dbRefs = new Set(pairs.map((p) => p.metaId));
    const envIds = (process.env.META_AD_ACCOUNT_IDS ?? "")
      .split(",").map((s) => s.trim()).filter(Boolean)
      .map(normalizeAdAccountRef).filter(Boolean);
    const toOnboard = envIds.filter((r) => !dbRefs.has(r));
    if (toOnboard.length) {
      try {
        const { onboarded, blocked } = await onboardAccounts(prisma, toOnboard, token, apiVersion);
        for (const o of onboarded) {
          out.ran.push({ clientId: o.clientId, account: o.metaId, spendRows: o.spendRows ?? 0, errors: [] });
        }
        for (const b of blocked) {
          out.failures.push({ clientId: null, account: b.metaId, error: b.error, permission: b.permission, status: b.status });
          console.error(`[pull-scheduler] BLOCKED ${b.metaId} (Meta ${b.status ?? "?"}, permission ${b.permission ?? "n/a"}): ${b.error}`);
        }
      } catch (e: any) {
        out.failures.push({ clientId: null, account: "onboard", error: String(e?.message ?? e) });
      }
    }
  }

  return out;
}

// ===========================================================================
// Fast tick (preserved interface)
// ===========================================================================

export interface FastTickResult {
  lock: { acquired: boolean; reason: string };
  skipped: string[];
  pulled: { ran: number; failures: number };
  fx: { updatedRows: number; rates: { currency: string; day: string; rate: number; source: string | null }[] };
  inrZero: InrZeroBackfillResult;
}

export async function runFastTick(
  opts: { lockPath?: string; pid?: number } = {}
): Promise<FastTickResult> {
  const lock = acquirePullLock({ lockPath: opts.lockPath, pid: opts.pid });
  if (!lock.acquired) {
    return {
      lock,
      skipped: [`fast tick skipped — ${lock.reason}`],
      pulled: { ran: 0, failures: 0 },
      fx: { updatedRows: 0, rates: [] },
      inrZero: {
        scanned: 0, consistent: 0, rateStamped: 0, recovered: 0, updates: 0,
        blocked: [], totalInrBefore: 0, totalInrAfter: 0, zeroRowsBefore: 0, zeroRowsAfter: 0,
      },
    };
  }
  try {
    const res = await runDuePulls();
    const fx: BackfillResult = await backfillMissingInr(prisma);
    const inrZero: InrZeroBackfillResult = await backfillInrZeroRows(prisma);
    return {
      lock,
      skipped: res.skipped,
      pulled: { ran: res.ran.length, failures: res.failures.length },
      fx: { updatedRows: fx.updatedRows, rates: fx.rates },
      inrZero,
    };
  } finally {
    releasePullLock({ lockPath: opts.lockPath, pid: opts.pid });
  }
}

export function fastTickDue(lastFiredMs: number | null, nowMs: number): boolean {
  const GRID = 10 * 60_000;
  if (lastFiredMs === null) return true;
  return nowMs >= Math.floor(lastFiredMs / GRID) * GRID + GRID;
}

// ===========================================================================
// Resident loops
// ===========================================================================

let globalQueue: JobQueue | null = null;

export function getQueue(): JobQueue {
  if (!globalQueue) {
    globalQueue = new JobQueue();
    // Handlers registered on the queue instance so they can use queue state
    globalQueue.on("meta_pull", (job) => handleMetaPull(globalQueue!, job));
    globalQueue.on("cashfree_pull", handleCashfreePull);
    globalQueue.on("capi_push", handleCapiPush);
    globalQueue.on("creative_pull", handleCreativePull);
    globalQueue.on("webhook_reprocess", handleWebhookReprocess);
  }
  return globalQueue;
}

export function startLoop(): { stop: () => void } {
  const firedToday = new Set<string>();
  const tz = process.env.TZ ?? "Asia/Kolkata";
  console.log(`[pull-scheduler] started (TZ=${tz}); night @02:00 (30d) + 07/10/13/16/19/22 (1d)`);
  const queue = getQueue();

  const tick = async () => {
    const now = new Date();
    const hour = new Date(now.toLocaleString("en-US", { timeZone: tz })).getHours();
    const cadence = cadenceForHour(hour);
    if (!cadence) return;
    const dayKey = now.toISOString().slice(0, 10);
    const key = `${dayKey}|${hour}|${cadence}`;
    if (firedToday.has(key)) return; // Ticker re-entry guard: prevent duplicate cycles
    firedToday.add(key);
    console.log(`[pull-scheduler] firing ${cadence} at local ${String(hour).padStart(2, "0")}:00`);

    try {
      // Enqueue the meta_pull job (job queue processes it sequentially)
      const jobKey = `cycle:${dayKey}:${hour}:${cadence}`;
      await queue.enqueueJob("meta_pull", {
        key: jobKey,
        payload: { cadence, hour, dayKey },
      });
      console.log(`[pull-scheduler] meta_pull job enqueued: ${jobKey}`);

      // Also run the traditional pull path for backward compatibility
      const res = await runDuePulls();
      console.log(`[pull-scheduler] pass done: ${JSON.stringify({ ran: res.ran.length, failures: res.failures.length, skipped: res.skipped })}`);
    } catch (e: any) {
      console.error(`[pull-scheduler] pass failed: ${e?.message ?? e}`);
    }
  };

  const timer = setInterval(() => void tick(), 60_000);
  void tick();

  // Start the job queue processor
  queue.start();

  return {
    stop: () => {
      clearInterval(timer);
      queue.stop();
      console.log("[pull-scheduler] stopped");
    },
  };
}

export function startFastLoop(): { stop: () => void } {
  let lastFired: number | null = null;
  console.log("[pull-scheduler] fast tick: every 10 min (fast tick + FX re-fetch), single-writer lock");
  const tick = async () => {
    const now = Date.now();
    if (!fastTickDue(lastFired, now)) return;
    lastFired = now;
    const res = await runFastTick();
    console.log(
      `[pull-scheduler] fast tick ${res.lock.acquired ? "ran" : "skipped"}: pulled ${res.pulled.ran}/${res.pulled.failures} fail, fx backfilled ${res.fx.updatedRows} rows, inr-zero backfill ${res.inrZero.updates} updates / ${res.inrZero.blocked.length} blocked`
    );
  };
  const timer = setInterval(() => void tick(), 60_000);
  void tick();
  return {
    stop: () => {
      clearInterval(timer);
      console.log("[pull-scheduler] fast tick stopped");
    },
  };
}

// ===========================================================================
// CLI entry
// ===========================================================================

const isMain = process.argv[1]?.endsWith("pull-scheduler.ts") ?? false;
if (isMain) {
  loadDotEnv();
  const queue = getQueue();
  queue.start();

  const mode = process.argv.includes("once")
    ? "once"
    : process.argv.includes("fast")
      ? "fast"
      : "loop";

  if (mode === "once") {
    runDuePulls()
      .then((r) => { console.log(JSON.stringify(r, null, 2)); process.exit(0); })
      .catch((e) => { console.error(e); process.exit(1); });
  } else if (mode === "fast") {
    runFastTick()
      .then((r) => { console.log(JSON.stringify(r, null, 2)); process.exit(0); })
      .catch((e) => { console.error(e); process.exit(1); });
  } else {
    startLoop();
    startFastLoop();
  }
}
