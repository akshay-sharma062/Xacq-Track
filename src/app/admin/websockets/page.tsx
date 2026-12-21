import { Topbar } from "../../components/Topbar";
import { getSession } from "@/lib/api-utils";
import { can } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import WebSocketsClient from "./page-client";

export const dynamic = "force-dynamic";

export default async function WebSocketsPage() {
  const s = await getSession();
  if (!s) {
    return (
      <>
        <Topbar title="WebSocket Integrations" crumb="Not signed in" />
        <div className="card empty">No demo user configured.</div>
      </>
    );
  }

  if (!can(s, "admin_websocket")) {
    return (
      <>
        <Topbar title="WebSocket Integrations" crumb={s.name} />
        <div className="card empty">
          This panel is admin-only. Sign in as an admin to manage WebSocket integrations.
        </div>
      </>
    );
  }

  const clients = await prisma.client.findMany({
    where: { workspaceId: s.workspaceId },
    select: { id: true, name: true },
    orderBy: { name: "asc" },
  });

  const integrations = await prisma.webSocketIntegration.findMany({
    where: {
      clientId: { in: clients.map((c) => c.id) },
    },
    include: {
      client: { select: { id: true, name: true } },
      _count: { select: { eventLogs: true, webinars: true } },
    },
    orderBy: { createdAt: "desc" },
  });

  return (
    <>
      <Topbar title="WebSocket Integrations" crumb={s.name} />
      <WebSocketsClient clients={clients} integrations={integrations.map((i) => ({
        id: i.id,
        clientId: i.clientId,
        clientName: i.client.name,
        platform: i.platform,
        name: i.name,
        accountId: i.accountId,
        status: i.status,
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
      }))} />
    </>
  );
}
