"use client";

import { useEffect, useState } from "react";
import type {
  WSIntegration,
  WSEventLog,
  ZoomWebinar,
  ZoomParticipant,
  AttendanceSummary,
} from "@/lib/zoom-types";

const STATUS_COLORS: Record<string, string> = {
  connected: "good",
  connecting: "warn",
  disconnected: "",
  reconnecting: "warn",
  auth_failed: "bad",
  config_error: "bad",
};

const STATUS_LABELS: Record<string, string> = {
  connected: "Connected",
  connecting: "Connecting...",
  disconnected: "Disconnected",
  reconnecting: "Reconnecting...",
  auth_failed: "Auth Failed",
  config_error: "Config Error",
};

// ---------------------------------------------------------------------------
// Create Modal
// ---------------------------------------------------------------------------

function CreateModal({
  clients,
  onClose,
  onCreated,
}: {
  clients: { id: string; name: string }[];
  onClose: () => void;
  onCreated: () => void;
}) {
  const [form, setForm] = useState({
    clientId: clients[0]?.id || "",
    name: "Zoom WebSocket",
    platform: "zoom",
    accountId: "",
    clientIdCred: "",
    clientSecretCred: "",
    accountIdCred: "",
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError("");

    try {
      const res = await fetch("/api/admin/websockets", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(form),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Failed to create");
      } else {
        onCreated();
        onClose();
      }
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Unknown error");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h3>New WebSocket Integration</h3>
        <form onSubmit={submit}>
          <div className="field">
            <label>Client</label>
            <select
              value={form.clientId}
              onChange={(e) => setForm({ ...form, clientId: e.target.value })}
            >
              {clients.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label>Name</label>
            <input
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              placeholder="e.g. TJW Zoom Webinar"
            />
          </div>
          <div className="field">
            <label>Platform</label>
            <select
              value={form.platform}
              onChange={(e) => setForm({ ...form, platform: e.target.value })}
            >
              <option value="zoom">Zoom</option>
            </select>
          </div>
          {form.platform === "zoom" && (
            <>
              <div className="field">
                <label>Zoom Client ID</label>
                <input
                  value={form.clientIdCred}
                  onChange={(e) => setForm({ ...form, clientIdCred: e.target.value })}
                  placeholder="Server-to-Server OAuth Client ID"
                />
              </div>
              <div className="field">
                <label>Zoom Client Secret</label>
                <input
                  type="password"
                  value={form.clientSecretCred}
                  onChange={(e) => setForm({ ...form, clientSecretCred: e.target.value })}
                  placeholder="Server-to-Server OAuth Client Secret"
                />
              </div>
              <div className="field">
                <label>Zoom Account ID</label>
                <input
                  value={form.accountIdCred}
                  onChange={(e) => setForm({ ...form, accountIdCred: e.target.value })}
                  placeholder="Zoom Account ID"
                />
              </div>
            </>
          )}
          {error && <div className="error">{error}</div>}
          <div className="modal-actions">
            <button type="button" className="btn btn-ghost" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={saving}>
              {saving ? "Creating..." : "Create Integration"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Connect Modal
// ---------------------------------------------------------------------------

function ConnectModal({
  integration,
  onClose,
  onDone,
}: {
  integration: WSIntegration;
  onClose: () => void;
  onDone: () => void;
}) {
  const [action, setAction] = useState<"connect" | "disconnect">("connect");
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<string | null>(null);

  async function submit() {
    setLoading(true);
    setResult(null);
    try {
      const res = await fetch(`/api/admin/websockets/${integration.id}/connect`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const data = await res.json();
      if (!res.ok) {
        setResult(`Error: ${data.error}`);
      } else {
        setResult(`Success: ${data.status}`);
        onDone();
        setTimeout(onClose, 1000);
      }
    } catch (e: unknown) {
      setResult(`Error: ${e instanceof Error ? e.message : "Unknown"}`);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h3>{action === "connect" ? "Connect" : "Disconnect"} — {integration.name}</h3>
        <p style={{ color: "#888", marginBottom: 16 }}>
          Platform: {integration.platform} | Client: {integration.clientName}
        </p>
        <div className="field">
          <label>Action</label>
          <select value={action} onChange={(e) => setAction(e.target.value as "connect" | "disconnect")}>
            <option value="connect">Connect</option>
            <option value="disconnect">Disconnect</option>
          </select>
        </div>
        {result && <div className={result.startsWith("Error") ? "error" : "success"}>{result}</div>}
        <div className="modal-actions">
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary" onClick={submit} disabled={loading}>
            {loading ? "Processing..." : action === "connect" ? "Connect" : "Disconnect"}
          </button>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Event Logs Modal
// ---------------------------------------------------------------------------

function EventLogsModal({
  integration,
  onClose,
}: {
  integration: WSIntegration;
  onClose: () => void;
}) {
  const [events, setEvents] = useState<WSEventLog[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let alive = true;
    function load() {
      fetch(`/api/admin/websockets/${integration.id}/events?limit=50`)
        .then((r) => r.json())
        .then((data) => {
          if (!alive) return;
          setEvents(data.events || []);
          setLoading(false);
        })
        .catch(() => {
          if (alive) setLoading(false);
        });
    }
    load();
    // Live: new events appear while the modal is open, no close/reopen needed.
    const t = setInterval(load, 5000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [integration.id]);

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal modal-lg" onClick={(e) => e.stopPropagation()}>
        <h3>Event Logs — {integration.name}</h3>
        {loading ? (
          <p>Loading...</p>
        ) : events.length === 0 ? (
          <p className="muted">No events yet. Connect the integration to start receiving events.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Event Type</th>
                  <th>Status</th>
                  <th>Error</th>
                </tr>
              </thead>
              <tbody>
                {events.slice(0, 50).map((ev) => (
                  <tr key={ev.id}>
                    <td className="mono">{new Date(ev.receivedAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}</td>
                    <td><code>{ev.eventType}</code></td>
                    <td>
                      <span className={`badge ${ev.processed ? "good" : "bad"}`}>
                        {ev.processed ? "Processed" : "Error"}
                      </span>
                    </td>
                    <td className="muted">{ev.error || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="modal-actions">
          <button type="button" className="btn btn-ghost" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Webinars Modal
// ---------------------------------------------------------------------------

function WebinarsModal({
  integration,
  onClose,
  onRefresh,
}: {
  integration: WSIntegration;
  onClose: () => void;
  onRefresh: () => void;
}) {
  const [webinars, setWebinars] = useState<ZoomWebinar[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedWebinar, setSelectedWebinar] = useState<ZoomWebinar & { participants: ZoomParticipant[] } | null>(null);
  const [attendance, setAttendance] = useState<AttendanceSummary | null>(null);

  useEffect(() => {
    fetch(`/api/admin/websockets/${integration.id}/webinars`)
      .then((r) => r.json())
      .then((data) => {
        setWebinars(data.webinars || []);
        setLoading(false);
      })
      .catch(() => setLoading(false));
  }, [integration.id]);

  useEffect(() => {
    onRefresh();
  }, []);

  async function openWebinar(w: ZoomWebinar) {
    const res = await fetch(`/api/admin/websockets/${integration.id}/webinars/${w.id}`);
    const data = await res.json();
    if (data.webinar) {
      setSelectedWebinar(data.webinar);
    }

    const attRes = await fetch(`/api/admin/websockets/${integration.id}/webinars/${w.id}/attendance`);
    const attData = await attRes.json();
    if (attData.attendance) {
      setAttendance(attData.attendance);
    }
  }

  function fmtDuration(seconds: number): string {
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = seconds % 60;
    if (h > 0) return `${h}h ${m}m`;
    if (m > 0) return `${m}m ${s}s`;
    return `${s}s`;
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal modal-xl" onClick={(e) => e.stopPropagation()}>
        <h3>Webinars — {integration.name}</h3>

        {!selectedWebinar ? (
          <>
            {loading ? (
              <p>Loading...</p>
            ) : webinars.length === 0 ? (
              <p className="muted">No webinars yet. Connect the integration and receive events.</p>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Webinar</th>
                      <th>Start Time</th>
                      <th>End Time</th>
                      <th>Status</th>
                      <th>Registrants</th>
                      <th>Participants</th>
                      <th>Attendees</th>
                    </tr>
                  </thead>
                  <tbody>
                    {webinars.map((w) => (
                      <tr key={w.id} style={{ cursor: "pointer" }} onClick={() => openWebinar(w)}>
                        <td><strong>{w.topic}</strong></td>
                        <td className="mono">{new Date(w.startTime).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}</td>
                        <td className="mono">{w.endTime ? new Date(w.endTime).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }) : "—"}</td>
                        <td><span className={`badge ${w.status === "ended" ? "good" : "warn"}`}>{w.status}</span></td>
                        <td>{w.registrantsCount}</td>
                        <td>{w.participantsCount}</td>
                        <td>{w.attendeesCount}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        ) : (
          <>
            <button className="btn btn-ghost btn-sm" onClick={() => setSelectedWebinar(null)} style={{ marginBottom: 12 }}>
              ← Back to webinars
            </button>
            <h4>{selectedWebinar.topic}</h4>

            {/* Attendance Summary Cards */}
            {attendance && (
              <div className="kpi-grid" style={{ marginBottom: 20 }}>
                <div className="kpi">
                  <div className="kpi-label">Total Registrants</div>
                  <div className="kpi-value">{attendance.totalRegistrants}</div>
                </div>
                <div className="kpi">
                  <div className="kpi-label">Total Joined</div>
                  <div className="kpi-value">{attendance.totalJoined}</div>
                </div>
                <div className="kpi">
                  <div className="kpi-label">Currently Present</div>
                  <div className="kpi-value good">{attendance.currentlyPresent}</div>
                </div>
                <div className="kpi">
                  <div className="kpi-label">Left Early</div>
                  <div className="kpi-value bad">{attendance.leftEarly}</div>
                </div>
                <div className="kpi">
                  <div className="kpi-label">Avg Watch Duration</div>
                  <div className="kpi-value">{fmtDuration(attendance.avgWatchDuration)}</div>
                </div>
                <div className="kpi">
                  <div className="kpi-label">Max Watch Duration</div>
                  <div className="kpi-value">{fmtDuration(attendance.maxWatchDuration)}</div>
                </div>
                <div className="kpi">
                  <div className="kpi-label">Attendance Rate</div>
                  <div className="kpi-value">{attendance.attendanceRate}%</div>
                </div>
                <div className="kpi">
                  <div className="kpi-label">Rejoined</div>
                  <div className="kpi-value">{attendance.rejoinedCount}</div>
                </div>
                <div className="kpi">
                  <div className="kpi-label">Completed</div>
                  <div className="kpi-value good">{attendance.completedCount}</div>
                </div>
              </div>
            )}

            {/* Participants Table */}
            {selectedWebinar.participants.length > 0 && (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Name</th>
                      <th>Email</th>
                      <th>Join Time</th>
                      <th>Leave Time</th>
                      <th>Duration</th>
                      <th>Rejoins</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {selectedWebinar.participants.map((p) => (
                      <tr key={p.id}>
                        <td>{p.name || "—"}</td>
                        <td>{p.email || "—"}</td>
                        <td className="mono">
                          {p.joinTime ? new Date(p.joinTime).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }) : "—"}
                        </td>
                        <td className="mono">
                          {p.leaveTime ? new Date(p.leaveTime).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }) : "—"}
                        </td>
                        <td>{fmtDuration(p.totalDuration)}</td>
                        <td>{p.rejoins}</td>
                        <td>
                          <span className={`badge ${p.status === "completed" ? "good" : p.status === "present" ? "warn" : ""}`}>
                            {p.status}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}

        <div className="modal-actions">
          <button type="button" className="btn btn-ghost" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Main Component
// ---------------------------------------------------------------------------

export default function WebSocketsClient({
  clients,
  integrations,
}: {
  clients: { id: string; name: string }[];
  integrations: WSIntegration[];
}) {
  const [showCreate, setShowCreate] = useState(false);
  const [connectTarget, setConnectTarget] = useState<WSIntegration | null>(null);
  const [logsTarget, setLogsTarget] = useState<WSIntegration | null>(null);
  const [webinarsTarget, setWebinarsTarget] = useState<WSIntegration | null>(null);
  const [list, setList] = useState(integrations);
  const [filterClient, setFilterClient] = useState("all");

  const filtered = filterClient === "all" ? list : list.filter((i) => i.clientId === filterClient);

  function refresh() {
    fetch("/api/admin/websockets")
      .then((r) => r.json())
      .then((data) => setList(data.integrations || []))
      .catch(() => {});
  }

  // Live view: poll the integration list so the Events/Errors/Last Event
  // columns and the status badge update without a manual page reload.
  useEffect(() => {
    const t = setInterval(refresh, 10000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div>
      <div className="toolbar">
        <div>
          <select value={filterClient} onChange={(e) => setFilterClient(e.target.value)}>
            <option value="all">All clients</option>
            {clients.map((c) => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </select>
        </div>
        <button className="btn btn-primary" onClick={() => setShowCreate(true)}>
          + New Integration
        </button>
      </div>

      {filtered.length === 0 ? (
        <div className="card empty">
          No WebSocket integrations yet. Create one to get started.
        </div>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>Client</th>
                <th>Platform</th>
                <th>Status</th>
                <th>Events</th>
                <th>Errors</th>
                <th>Last Event</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((ig) => (
                <tr key={ig.id}>
                  <td><strong>{ig.name}</strong></td>
                  <td>{ig.clientName}</td>
                  <td>
                    <span className="badge accent">{ig.platform}</span>
                  </td>
                  <td>
                    <span className={`badge ${STATUS_COLORS[ig.status] || ""}`}>
                      {STATUS_LABELS[ig.status] || ig.status}
                    </span>
                    {ig.lastError && <div className="error" style={{ fontSize: 11 }}>{ig.lastError}</div>}
                  </td>
                  <td>{ig.eventsTotal}</td>
                  <td>{ig.errorsTotal}</td>
                  <td className="mono" style={{ fontSize: 12 }}>
                    {ig.lastEventAt
                      ? new Date(ig.lastEventAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })
                      : "—"}
                  </td>
                  <td>
                    <div className="row" style={{ gap: 4 }}>
                      <button
                        className="btn btn-sm"
                        onClick={() => setConnectTarget(ig)}
                        title={ig.status === "connected" ? "Disconnect" : "Connect"}
                      >
                        {ig.status === "connected" ? "Disconnect" : "Connect"}
                      </button>
                      <button
                        className="btn btn-sm"
                        onClick={() => setLogsTarget(ig)}
                        title="Event logs"
                      >
                        Logs
                      </button>
                      <button
                        className="btn btn-sm"
                        onClick={() => setWebinarsTarget(ig)}
                        title="Webinars"
                      >
                        Webinars
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {showCreate && (
        <CreateModal
          clients={clients}
          onClose={() => setShowCreate(false)}
          onCreated={refresh}
        />
      )}

      {connectTarget && (
        <ConnectModal
          integration={connectTarget}
          onClose={() => setConnectTarget(null)}
          onDone={refresh}
        />
      )}

      {logsTarget && (
        <EventLogsModal integration={logsTarget} onClose={() => setLogsTarget(null)} />
      )}

      {webinarsTarget && (
        <WebinarsModal
          integration={webinarsTarget}
          onClose={() => setWebinarsTarget(null)}
          onRefresh={refresh}
        />
      )}
    </div>
  );
}
