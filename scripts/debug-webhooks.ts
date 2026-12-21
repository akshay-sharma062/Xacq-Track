/**
 * Standalone test for the admin webhooks GET route.
 * Isolates the route logic to surface the actual Prisma/server error.
 */
import { PrismaClient } from "@prisma/client";

async function main() {
  const prisma = new PrismaClient();

  console.log("=== Testing raw queries ===");

  // Test 1: Simple query
  try {
    const count = await prisma.client.count();
    console.log(`Client count: ${count}`);
  } catch (e: any) {
    console.error("CLIENT COUNT FAILED:", e.message);
  }

  // Test 2: WebhookEndpoint query (the one that likely crashes)
  try {
    const rows = await prisma.webhookEndpoint.findMany({
      select: { id: true, clientId: true, platform: true, label: true, inboundUrl: true, active: true, createdAt: true, lastReceivedAt: true, eventsTotal: true, lastEventAt: true },
      orderBy: { createdAt: "asc" },
    });
    console.log(`WebhookEndpoint rows: ${rows.length}`);
    rows.forEach((r) => console.log(`  ${r.id} | ${r.clientId} | ${r.platform} | ${r.label}`));
  } catch (e: any) {
    console.error("WEBHOOK ENDPOINT QUERY FAILED:", e.message);
  }

  // Test 3: Raw query with $queryRawUnsafe
  try {
    const allRows = await prisma.webhookEndpoint.findMany({ select: { id: true } });
    console.log(`All webhook IDs: ${allRows.length} rows`);
    const idSet = allRows.map((r) => r.id);
    if (idSet.length > 0) {
      const placeholders = idSet.map(() => "?").join(",");
      const withSecret = await prisma.$queryRawUnsafe<string[]>(
        `SELECT id FROM "WebhookEndpoint" WHERE id IN (${placeholders}) AND "endpointSecret" != ''`,
        ...idSet
      );
      console.log(`WebhookEndpoint rows with secret: ${withSecret.length}`);
    }
  } catch (e: any) {
    console.error("RAW QUERY FAILED:", e.message);
  }

  // Test 4: Workspace query
  try {
    const ws = await prisma.workspace.findMany({ select: { id: true, liveHost: true } });
    console.log(`Workspaces: ${ws.length}`);
    ws.forEach((w) => console.log(`  ${w.id} | liveHost=${w.liveHost}`));
  } catch (e: any) {
    console.error("WORKSPACE QUERY FAILED:", e.message);
  }

  await prisma.$disconnect();
}

main().catch((e) => {
  console.error("FATAL:", e);
  process.exit(1);
});
