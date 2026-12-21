/**
 * D-35 — Bootstrap Zoom WebSocket Integration.
 *
 * Creates a WebSocket integration row for the specified client using the
 * Zoom credentials from .env (or command-line overrides).
 *
 * Usage:
 *   tsx scripts/setup-zoom-ws.ts [clientId]
 *
 * If no clientId is provided, uses the first client in the workspace.
 */

import { prisma } from "../src/lib/prisma";
import { createIntegration, setIntegrationStatus } from "../src/lib/zoom-service";

// Load .env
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
  const zoomSecretToken = process.env.ZOOM_SECRET_TOKEN;

  if (!zoomClientId || !zoomClientSecret || !zoomAccountId) {
    console.error("Missing Zoom credentials in .env:");
    console.error("  ZOOM_CLIENT_ID, ZOOM_CLIENT_SECRET, ZOOM_ACCOUNT_ID required");
    process.exit(1);
  }

  // Get target client
  let clientId = process.argv[2];
  if (!clientId) {
    const clients = await prisma.client.findMany({ select: { id: true, name: true } });
    if (clients.length === 0) {
      console.error("No clients found. Create a client first.");
      process.exit(1);
    }
    clientId = clients[0].id;
    console.log(`Using first client: ${clients[0].name} (${clientId})`);
  }

  // Check for existing Zoom integration
  const existing = await prisma.webSocketIntegration.findFirst({
    where: { clientId, platform: "zoom" },
  });

  if (existing) {
    console.log(`Updating existing Zoom integration: ${existing.id} (${existing.name})`);

    await prisma.webSocketIntegration.update({
      where: { id: existing.id },
      data: {
        clientIdCred: zoomClientId,
        clientSecretCred: zoomClientSecret,
        accountIdCred: zoomAccountId,
        accountId: zoomAccountId,
        wsEndpoint: zoomWsUrl || existing.wsEndpoint,
        subscriptionId: extractSubscriptionId(zoomWsUrl),
        updatedAt: new Date(),
      },
    });

    console.log("Updated integration with credentials.");
    console.log(`  Client ID: ${zoomClientId}`);
    console.log(`  Account ID: ${zoomAccountId}`);
    console.log(`  WS URL: ${zoomWsUrl}`);
    console.log(`  Subscription ID: ${extractSubscriptionId(zoomWsUrl)}`);
    console.log(`\nIntegration ID: ${existing.id}`);
    console.log(`Next step: POST /api/admin/websockets/${existing.id}/connect with body: {"action":"connect"}`);
  } else {
    console.log("Creating new Zoom WebSocket integration...");

    const integration = await createIntegration(prisma, {
      clientId,
      name: "Zoom WebSocket",
      platform: "zoom",
      accountId: zoomAccountId,
      clientIdCred: zoomClientId,
      clientSecretCred: zoomClientSecret,
      accountIdCred: zoomAccountId,
    });

    // Update with WS endpoint and subscription ID
    await prisma.webSocketIntegration.update({
      where: { id: integration.id },
      data: {
        wsEndpoint: zoomWsUrl,
        subscriptionId: extractSubscriptionId(zoomWsUrl),
      },
    });

    console.log("Created integration:");
    console.log(`  ID: ${integration.id}`);
    console.log(`  Client ID: ${zoomClientId}`);
    console.log(`  Account ID: ${zoomAccountId}`);
    console.log(`  WS URL: ${zoomWsUrl}`);
    console.log(`  Subscription ID: ${extractSubscriptionId(zoomWsUrl)}`);
    console.log(`\nNext step: POST /api/admin/websockets/${integration.id}/connect with body: {"action":"connect"}`);
  }

  await prisma.$disconnect();
}

function extractSubscriptionId(url: string | undefined): string | undefined {
  if (!url) return undefined;
  const m = /subscriptionId=([^&]+)/.exec(url);
  return m ? m[1] : undefined;
}

main().catch((e) => {
  console.error("Setup failed:", e);
  process.exit(1);
});
