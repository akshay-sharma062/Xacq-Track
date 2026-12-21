import { Topbar } from "../components/Topbar";
import { inr, ist } from "../components/ui";
import { getSession, resolveClientSet, qs } from "@/lib/api-utils";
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

function meetingDuration(start: string, end: string | null): number {
  const s = new Date(start).getTime();
  const e = end ? new Date(end).getTime() : Date.now();
  return Math.max(0, Math.round((e - s) / 1000));
}

const STATUS_BADGE: Record<string, string> = {
  scheduled: "warn",
  started: "good",
  ended: "",
};

const P_STATUS_BADGE: Record<string, string> = {
  present: "good",
  completed: "good",
  left: "warn",
  absent: "bad",
};

/**
 * "Zoom" tab in the Leads section — meetings + webinar detail pulled from the
 * Zoom WebSocket integration (D-35). For the acting persona's visible client
 * set: every meeting/webinar the integration has received events for, with
 * who joined/left, when, and for how long.
 */
export default async function ZoomLeadsPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const s = await getSession();
  if (!s) {
    return (
      <>
        <Topbar title="Zoom" crumb="Not signed in" />
        <div className="card empty">No demo user configured.</div>
      </>
    );
  }

  const sp = qs(await searchParams);
  const clientSet = await resolveClientSet(s, sp.client ?? "all");
  if (clientSet.length === 0) {
    return (
      <>
        <Topbar title="Zoom" crumb={s.name} />
        <div className="card empty">No visible client.</div>
      </>
    );
  }

  const integrations = await prisma.webSocketIntegration.findMany({
    where: { platform: "zoom", clientId: { in: clientSet } },
    select: { id: true, name: true, clientId: true, status: true, client: { select: { name: true } } },
  });

  if (integrations.length === 0) {
    return (
      <>
        <Topbar title="Zoom" crumb={`${s.name} · no Zoom integration`} />
        <div className="card empty">
          No Zoom WebSocket integration is configured for this client yet.
          Set one up in{" "}
          <Link href="/admin/websockets" style={{ color: "#7aa2ff" }}>
            WebSocket Integrations
          </Link>
          , connect it, and meetings + participants will appear here.
        </div>
      </>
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

  return (
    <>
      <Topbar
        title="Zoom"
        crumb={`${s.name} · ${webinarRows.length} meeting${webinarRows.length === 1 ? "" : "s"}`}
      />

      {webinarRows.length === 0 ? (
        <div className="card empty">
          No meetings received yet. Once the Zoom integration is connected
          and a meeting starts or someone registers, it will show up here
          (refresh to update).
        </div>
      ) : (
        webinarRows.map((w) => {
          const ig = integrations.find((i) => i.id === w.integrationId);
          const live = w.status === "started";
          const dur = meetingDuration(w.startTime, w.endTime);
          return (
            <div className="card mb" key={w.id}>
              <div className="row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                <strong style={{ fontSize: 15 }}>{w.topic || "(untitled)"}</strong>
                <span className={`badge ${STATUS_BADGE[w.status] ?? ""}`}>
                  {live ? "Live now" : w.status}
                </span>
                <span className="muted" style={{ fontSize: 12 }}>
                  {ig?.client?.name ? `${ig.client.name} · ` : ""}
                  started {ist(w.startTime)}
                  {w.endTime ? ` · ended ${ist(w.endTime)}` : live ? " · in progress" : ""}
                  {" · "}{fmtDur(dur)}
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
                          <td className="mono" style={{ fontSize: 12 }}>{ist(p.joinTime)}</td>
                          <td className="mono" style={{ fontSize: 12 }}>
                            {p.leaveTime ? ist(p.leaveTime) : "—"}
                          </td>
                          <td>{p.totalDuration ? fmtDur(p.totalDuration) : "—"}</td>
                          <td>{p.rejoins || "—"}</td>
                          <td>
                            <span className={`badge ${P_STATUS_BADGE[p.status] ?? ""}`}>{p.status}</span>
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
          {integrations.length} Zoom integration
          {integrations.length === 1 ? "" : "s"} · {totalParticipants} participant
          {totalParticipants === 1 ? "" : "s"} tracked · data updates as events stream in — refresh
          the page after a meeting starts/ends.
        </div>
      )}
    </>
  );
}
