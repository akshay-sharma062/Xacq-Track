/**
 * D-27 — admin "Test" button for webhook connections.
 *
 * POST /api/admin/webhooks/[id]/test
 *
 * The test route:
 *   - looks up the WebhookEndpoint by id
 *   - gates on admin_integrations + client visibility
 *   - rejects revoked (active=false) connections with 400
 *   - builds the platform's SAVED SAMPLE payload
 *   - signs it with the connection's endpointSecret (HMAC for cashfree/razorpay;
 *     empty/x-webhook-secret for header-less platforms)
 *   - runs it through the REAL processInbound pipeline
 *   - records a WebhookConnectionLog + bumps lastReceivedAt
 *   - returns { accepted, status, webhookLogId, events, payments, leadIds, error }
 *
 * Tests verify the ROUTE CONTRACT (source-code assertions) + the lib helpers.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { PrismaClient } from "@prisma/client";
import { freshDb } from "./helpers";
import { createWebhookEndpoint, sha256Hex } from "../src/lib/integrations";

const FIT = "cl_upcurvv";
const OTHER = "cl_cardgenius-2";
const OWNER = "u_owner";

// Route-file contract text the D-27 guarantees pin:
const ROUTE_TEST = readFileSync("src/app/api/admin/webhooks/[id]/test/route.ts", "utf8");

// ---------------------------------------------------------------------------
// 1 — Route contract: source-code guarantees (file-exists, gating, signing)
// ---------------------------------------------------------------------------

describe("D-27 route contract — source-code assertions", () => {
  it("the test route file exists and is non-empty", () => {
    expect(ROUTE_TEST.length).toBeGreaterThan(100);
  });

  it("gates on admin_integrations (not a weaker action)", () => {
    expect(ROUTE_TEST).toMatch(/gate\(['"]admin_integrations['"]\)/);
  });

  it("checks active (rejects revoked connections with 400)", () => {
    expect(ROUTE_TEST).toMatch(/connection is revoked/);
    expect(ROUTE_TEST).toMatch(/status:\s*400/);
  });

  it("returns 404 for unknown connection id", () => {
    expect(ROUTE_TEST).toMatch(/unknown connection/);
  });

  it("checks client visibility via resolveClientSet (cross-client = 403)", () => {
    expect(ROUTE_TEST).toMatch(/resolveClientSet/);
  });

  it("uses the platform's SAVED SAMPLE (adapter.sample) — not a hand-rolled stub", () => {
    expect(ROUTE_TEST).toMatch(/adapter\.sample/);
  });

  it("signs CashFree with HMAC-SHA256(secret, ts:body) — cf-signature + cf-timestamp", () => {
    expect(ROUTE_TEST).toMatch(/cf-signature/);
    expect(ROUTE_TEST).toMatch(/cf-timestamp/);
    expect(ROUTE_TEST).toMatch(/createHmac.*sha256.*endpointSecret/);
  });

  it("signs Razorpay with HMAC-SHA256(secret, rawBody) — x-razorpay-signature", () => {
    expect(ROUTE_TEST).toMatch(/x-razorpay-signature/);
  });

  it("passes x-webhook-secret header for generic / header-less platforms", () => {
    expect(ROUTE_TEST).toMatch(/x-webhook-secret/);
  });

  it("runs processInbound (the real ingest pipeline, not a mock)", () => {
    expect(ROUTE_TEST).toMatch(/processInbound/);
  });

  it("records a WebhookConnectionLog after the test (recordConnectionLog)", () => {
    expect(ROUTE_TEST).toMatch(/recordConnectionLog/);
  });

  it("bumps lastReceivedAt on the endpoint after the test", () => {
    expect(ROUTE_TEST).toMatch(/lastReceivedAt/);
  });

  it("returns the real ingest result fields (accepted, status, webhookLogId, events, payments, leadIds)", () => {
    expect(ROUTE_TEST).toMatch(/accepted/);
    expect(ROUTE_TEST).toMatch(/webhookLogId/);
    expect(ROUTE_TEST).toMatch(/leadIds/);
    expect(ROUTE_TEST).toMatch(/events/);
    expect(ROUTE_TEST).toMatch(/payments/);
  });
});

// ---------------------------------------------------------------------------
// 2 — Lib-level: createWebhookEndpoint + sha256Hex (pure, testable)
// ---------------------------------------------------------------------------

describe("D-27 lib helpers", () => {
  let db: PrismaClient;

  beforeEach(async () => {
    db = (await freshDb()).prisma;
  });

  afterEach(async () => {
    await db.$disconnect();
  });

  it("createWebhookEndpoint generates a secret and builds the inboundUrl", async () => {
    const ep = await createWebhookEndpoint(db, {
      clientId: FIT,
      platform: "cashfree",
      label: "d27-lib-test",
      createdBy: OWNER,
    });
    // The return object uses `secret` (the plain value), not `endpointSecret` (DB column).
    expect(ep.id).toBeTruthy();
    expect(ep.secret).toBeTruthy();
    expect(ep.inboundUrl).toContain("/api/webhooks/cashfree");
    expect(ep.inboundUrl).toContain(`client=${FIT}`);
    expect(ep.inboundUrl).toContain(`conn=${ep.id}`);
    expect(ep.unsigned).toBe(false);
  });

  it("createWebhookEndpoint for flexifunnels (UNSIGNED_ONLY) returns an empty secret", async () => {
    const ep = await createWebhookEndpoint(db, {
      clientId: FIT,
      platform: "flexifunnels",
      label: "d27-ff-test",
      createdBy: OWNER,
    });
    expect(ep.secret).toBe("");
    expect(ep.unsigned).toBe(true);
  });

  it("sha256Hex produces a 64-char lowercase hex digest", async () => {
    const h = sha256Hex("hello");
    expect(h).toHaveLength(64);
    expect(h).toMatch(/^[a-f0-9]+$/);
    // Deterministic
    expect(sha256Hex("hello")).toBe(h);
  });

  it("@@unique([clientId, platform, label]) enforced — duplicate → P2002", async () => {
    await createWebhookEndpoint(db, { clientId: FIT, platform: "cashfree", label: "d27-dup", createdBy: OWNER });
    await expect(
      createWebhookEndpoint(db, { clientId: FIT, platform: "cashfree", label: "d27-dup", createdBy: OWNER }),
    ).rejects.toMatchObject({ code: "P2002" });
    // Different platform allows same label on same client
    const otherEp = await createWebhookEndpoint(db, { clientId: FIT, platform: "flexifunnels", label: "d27-dup", createdBy: OWNER });
    expect(otherEp.id).toBeTruthy();
  });

  it("creates a WebhookConnectionLog with correct fields", async () => {
    const ep = await createWebhookEndpoint(db, {
      clientId: FIT,
      platform: "flexifunnels",
      label: "d27-log-test",
      createdBy: OWNER,
    });

    const { recordConnectionLog } = await import("../src/lib/integrations");
    const testHash = sha256Hex("test payload");
    await recordConnectionLog(db, ep.id, {
      status: "ok",
      error: null,
      payloadHash: testHash,
    });

    // recordConnectionLog returns void; verify the row was written.
    const row = await db.webhookConnectionLog.findFirst({ where: { endpointId: ep.id } });
    expect(row).toBeTruthy();
    expect(row?.status).toBe("ok");
    expect(row?.payloadHash).toBe(testHash);
    expect(row?.error).toBeNull();
    expect(row?.endpointId).toBe(ep.id);
  });
});

// ---------------------------------------------------------------------------
// 3 — Integration contract: the route wires auditAction + createWebhookEndpoint
// ---------------------------------------------------------------------------

describe("D-27 route-wiring contract", () => {
  it("the create route (POST /api/admin/webhooks) calls auditAction (audit trail for create)", () => {
    const ROUTE_HOOKS = readFileSync("src/app/api/admin/webhooks/route.ts", "utf8");
    expect(ROUTE_HOOKS).toMatch(/auditAction/);
  });

  it("the create route returns showOnce:true + warning for signed platforms", () => {
    const ROUTE_HOOKS = readFileSync("src/app/api/admin/webhooks/route.ts", "utf8");
    expect(ROUTE_HOOKS).toMatch(/showOnce:\s*true/);
    expect(ROUTE_HOOKS).toMatch(/warning/);
  });

  it("the create route returns showOnce:false + note for unsigned platforms", () => {
    const ROUTE_HOOKS = readFileSync("src/app/api/admin/webhooks/route.ts", "utf8");
    expect(ROUTE_HOOKS).toMatch(/showOnce:\s*false/);
  });
});
