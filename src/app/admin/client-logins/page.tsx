"use client";

import { Fragment, useState, useEffect, useCallback } from "react";
import { Topbar } from "@/app/components/Topbar";

interface AdAccountOpt {
  id: string;
  metaId: string;
  name: string;
  currency: string;
  status: string;
}

interface ClientOpt {
  id: string;
  name: string;
  adAccounts: AdAccountOpt[];
}

interface LoginRow {
  id: string;
  name: string;
  email: string;
  username: string | null;
  role: string;
  status: string;
  twoFactor: boolean;
  clientId: string | null;
  clientNames: string[];
  access: string;
  adAccountAccess: string[];
  adAccountScoped: boolean;
  createdAt: string;
  isBootstrap: boolean;
}

interface ListResponse {
  logins: LoginRow[];
  clients: ClientOpt[];
}

const ROLE_LABEL: Record<string, string> = {
  viewer: "Viewer (read-only)",
  media_buyer: "Media Buyer",
  sales_rep: "Sales Rep",
  admin: "Admin",
  owner: "Owner",
};

function fmtDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
}

export default function ClientLoginsPage() {
  const [data, setData] = useState<ListResponse | null>(null);
  const [loading, setLoading] = useState(true);

  // create form
  const [clientId, setClientId] = useState("");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState("viewer");
  const [showPw, setShowPw] = useState(false);
  const [adAccountIds, setAdAccountIds] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  // manage-expander for existing logins
  const [managingId, setManagingId] = useState<string | null>(null);
  const [manageSel, setManageSel] = useState<string[]>([]);

  // "add ad account to a client" form
  const [acClient, setAcClient] = useState("");
  const [acMetaId, setAcMetaId] = useState("");
  const [acName, setAcName] = useState("");
  const [acBusy, setAcBusy] = useState(false);
  const [acMsg, setAcMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const clientById: Record<string, ClientOpt> = {};
  for (const c of data?.clients ?? []) clientById[c.id] = c;

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/admin/client-logins", { credentials: "same-origin" });
      const json: ListResponse & { error?: string } = await res.json();
      if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
      setData(json);
    } catch (e) {
      console.error("load client-logins:", e);
      setMsg({ kind: "err", text: "Failed to load client logins." });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const selectedClient = clientById[clientId];
  // ad accounts available for the chosen client (drives the create-form selector)
  const availableAccounts: AdAccountOpt[] = selectedClient?.adAccounts ?? [];

  function toggleCreateAccount(id: string) {
    setAdAccountIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch("/api/admin/client-logins", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          clientId,
          name,
          email,
          username,
          password,
          role,
          adAccountIds, // [] = all of the client's ad accounts
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
      setMsg({ kind: "ok", text: `Created login for ${email}.` });
      setName("");
      setEmail("");
      setUsername("");
      setPassword("");
      setClientId("");
      setRole("viewer");
      setAdAccountIds([]);
      await load();
    } catch (err) {
      setMsg({ kind: "err", text: err instanceof Error ? err.message : "Failed to create login." });
    } finally {
      setBusy(false);
    }
  }

  async function handleReset(userId: string) {
    const pw = window.prompt("New password for this client login (min 6 chars):");
    if (!pw) return;
    try {
      const res = await fetch("/api/admin/client-logins/reset-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ userId, password: pw }),
      });
      const json = await res.json();
      setMsg({
        kind: res.ok ? "ok" : "err",
        text: res.ok ? "Password reset." : json.error ?? "Failed to reset password.",
      });
    } catch {
      setMsg({ kind: "err", text: "Network error." });
    }
  }

  async function handleDelete(row: LoginRow) {
    if (!window.confirm(`Delete the login for ${row.email}? This user will no longer be able to sign in.`)) return;
    try {
      const res = await fetch("/api/admin/client-logins/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ userId: row.id }),
      });
      const json = await res.json();
      setMsg({ kind: res.ok ? "ok" : "err", text: res.ok ? "Deleted." : json.error ?? "Failed to delete." });
      if (res.ok) await load();
    } catch {
      setMsg({ kind: "err", text: "Network error." });
    }
  }

  function openManage(row: LoginRow) {
    setManagingId(row.id);
    setManageSel(row.adAccountAccess);
  }

  function closeManage() {
    setManagingId(null);
    setManageSel([]);
  }

  async function handleSaveAccounts(row: LoginRow) {
    try {
      const res = await fetch("/api/admin/client-logins/update", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ userId: row.id, adAccountIds: manageSel }),
      });
      const json = await res.json();
      setMsg({
        kind: res.ok ? "ok" : "err",
        text: res.ok
          ? `Ad-account access updated for ${row.email}${manageSel.length === 0 ? " (all accounts)" : ""}.`
          : json.error ?? "Failed to update ad-account access.",
      });
      if (res.ok) {
        closeManage();
        await load();
      }
    } catch {
      setMsg({ kind: "err", text: "Network error." });
    }
  }

  async function handleAddAdAccount(e: React.FormEvent) {
    e.preventDefault();
    setAcBusy(true);
    setAcMsg(null);
    try {
      const r = await fetch("/api/admin/client-logins/ad-accounts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          clientId: acClient,
          metaId: acMetaId.trim(),
          name: acName.trim() || undefined,
        }),
      });
      const body = await r.json().catch(() => ({ error: "Could not add ad account." }));
      if (r.ok) {
        const c = (data?.clients ?? []).find((x) => x.id === acClient);
        setAcMsg({
          kind: "ok",
          text: `Ad account "${body.adAccount?.name ?? body.adAccount?.metaId}" added to ${c?.name ?? "the client"}.`,
        });
        setAcMetaId("");
        setAcName("");
        load(); // refresh the client list so the create-form's ad-account list updates too
      } else {
        setAcMsg({ kind: "err", text: body.error ?? "Could not add ad account." });
      }
    } catch {
      setAcMsg({ kind: "err", text: "Network error." });
    } finally {
      setAcBusy(false);
    }
  }

  return (
    <div className="page-body">
      <Topbar title="Client logins" crumb="Admin · Client logins" />
      <div className="page-main">
        <p style={{ color: "#9aa3b2", marginTop: 4, marginBottom: 20 }}>
          Create sign-in credentials for a client. A client login sees <strong>only their own client&rsquo;s data</strong> —
          and you can further limit <strong>which of that client&rsquo;s ad accounts</strong> they can see. Leave the
          ad-account list empty to grant access to all of the client&rsquo;s ad accounts.
        </p>

        {msg && (
          <div
            style={{
              padding: "10px 14px",
              borderRadius: 8,
              fontSize: 13,
              marginBottom: 16,
              background: msg.kind === "ok" ? "rgba(52,211,153,0.12)" : "rgba(248,113,113,0.12)",
              color: msg.kind === "ok" ? "#34d399" : "#f87171",
              border: `1px solid ${msg.kind === "ok" ? "rgba(52,211,153,0.3)" : "rgba(248,113,113,0.3)"}`,
            }}
          >
            {msg.text}
          </div>
        )}

        {/* Create form */}
        <div className="card" style={{ padding: 20, marginBottom: 24 }}>
          <h2 style={{ fontSize: 15, fontWeight: 700, color: "#e5e7eb", margin: "0 0 14px" }}>New client login</h2>
          <form onSubmit={handleCreate}>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 14 }}>
              <div>
                <label style={labelStyle}>Client</label>
                <select
                  style={inputStyle}
                  value={clientId}
                  onChange={(e) => { setClientId(e.target.value); setAdAccountIds([]); }}
                  required
                >
                  <option value="">Select client…</option>
                  {(data?.clients ?? []).map((c) => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </select>
              </div>

              <div>
                <label style={labelStyle}>Display name</label>
                <input style={inputStyle} value={name} onChange={(e) => setName(e.target.value)} required placeholder="Client contact name" />
              </div>

              <div>
                <label style={labelStyle}>Email (login)</label>
                <input style={inputStyle} type="email" value={email} onChange={(e) => setEmail(e.target.value)} required placeholder="client@company.com" />
              </div>

              <div>
                <label style={labelStyle}>Username (optional)</label>
                <input style={inputStyle} value={username} onChange={(e) => setUsername(e.target.value)} placeholder="alternative login" />
              </div>

              <div>
                <label style={labelStyle}>Password</label>
                <div style={{ position: "relative" }}>
                  <input
                    style={{ ...inputStyle, paddingRight: 56 }}
                    type={showPw ? "text" : "password"}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    required
                    minLength={6}
                    placeholder="min 6 characters"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPw((v) => !v)}
                    style={{ position: "absolute", right: 8, top: "50%", transform: "translateY(-50%)", background: "none", border: "none", color: "#9aa3b2", fontSize: 11, cursor: "pointer", padding: 4 }}
                  >
                    {showPw ? "hide" : "show"}
                  </button>
                </div>
              </div>

              <div>
                <label style={labelStyle}>Role (access level)</label>
                <select style={inputStyle} value={role} onChange={(e) => setRole(e.target.value)}>
                  <option value="viewer">Viewer (read-only)</option>
                  <option value="media_buyer">Media Buyer</option>
                  <option value="sales_rep">Sales Rep</option>
                </select>
              </div>

              {/* Ad-account selector — appears once a client with accounts is chosen */}
              {availableAccounts.length > 0 && (
                <div style={{ gridColumn: "1 / -1", marginTop: 6 }}>
                  <label style={labelStyle}>
                    Ad accounts this client login can see
                    <span style={{ fontWeight: 400, color: "#6b7280" }}>
                      {" "}— none selected = all {availableAccounts.length} account(s)
                    </span>
                  </label>
                  <div
                    style={{
                      display: "flex",
                      flexWrap: "wrap",
                      gap: 8,
                      padding: 10,
                      background: "#0d0f13",
                      border: "1px solid #252a33",
                      borderRadius: 8,
                    }}
                  >
                    {availableAccounts.map((a) => {
                      const checked = adAccountIds.includes(a.id);
                      return (
                        <label
                          key={a.id}
                          style={{
                            display: "flex",
                            alignItems: "center",
                            gap: 6,
                            padding: "5px 10px",
                            borderRadius: 6,
                            cursor: "pointer",
                            fontSize: 12,
                            background: checked ? "#1e3a5f" : "transparent",
                            border: `1px solid ${checked ? "#60a5fa" : "#252a33"}`,
                            color: checked ? "#60a5fa" : "#d1d5db",
                          }}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleCreateAccount(a.id)}
                            style={{ accentColor: "#60a5fa", cursor: "pointer" }}
                          />
                          <span>{a.name}</span>
                          <span style={{ color: "#6b7280", fontSize: 11 }}>({a.currency})</span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            <button type="submit" disabled={busy} style={{ marginTop: 16, ...submitStyle }}>
              {busy ? "Creating…" : "Create client login"}
            </button>
          </form>
        </div>

        {/* Add an ad account to a client */}
        <div className="card" style={{ padding: 20, marginBottom: 24 }}>
          <h2 style={{ fontSize: 15, fontWeight: 700, color: "#e5e7eb", margin: "0 0 4px" }}>Add an ad account to a client</h2>
          <p style={{ color: "#9aa3b2", fontSize: 12.5, margin: "0 0 14px" }}>
            Link a second Meta ad account to an existing client so it shows up in the per-login selector.
            Enter the Meta ad account id (starts with <code>act_</code>). A later Meta pull against the same id
            merges into this account automatically.
          </p>
          <form onSubmit={handleAddAdAccount} style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 14 }}>
            <div>
              <label style={labelStyle}>Client</label>
              <select
                style={inputStyle}
                value={acClient}
                onChange={(e) => setAcClient(e.target.value)}
                required
              >
                <option value="">Select client…</option>
                {(data?.clients ?? []).map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label style={labelStyle}>Meta ad account id</label>
              <input
                style={inputStyle}
                value={acMetaId}
                onChange={(e) => setAcMetaId(e.target.value)}
                required
                placeholder="act_1234567890"
              />
            </div>

            <div style={{ gridColumn: "1 / -1" }}>
              <label style={labelStyle}>Display name (optional)</label>
              <input
                style={inputStyle}
                value={acName}
                onChange={(e) => setAcName(e.target.value)}
                placeholder="Defaults to a short label from the id"
              />
            </div>

            <div style={{ gridColumn: "1 / -1" }}>
              <button type="submit" disabled={acBusy} style={submitStyle}>
                {acBusy ? "Adding…" : "Add ad account"}
              </button>
            </div>
          </form>

          {acMsg && (
            <div
              style={{
                marginTop: 14,
                padding: "9px 12px",
                borderRadius: 8,
                fontSize: 12.5,
                background: acMsg.kind === "ok" ? "rgba(52,211,153,0.12)" : "rgba(248,113,113,0.12)",
                color: acMsg.kind === "ok" ? "#34d399" : "#f87171",
                border: `1px solid ${acMsg.kind === "ok" ? "rgba(52,211,153,0.3)" : "rgba(248,113,113,0.3)"}`,
              }}
            >
              {acMsg.text}
            </div>
          )}
        </div>

        {/* Existing logins */}
        <div className="card" style={{ padding: 20 }}>
          <h2 style={{ fontSize: 15, fontWeight: 700, color: "#e5e7eb", margin: "0 0 14px" }}>Existing logins</h2>
          {loading ? (
            <div style={{ color: "#9aa3b2", padding: 20, textAlign: "center" }}>Loading…</div>
          ) : (data?.logins ?? []).length === 0 ? (
            <div style={{ color: "#9aa3b2", padding: 20, textAlign: "center" }}>No logins yet.</div>
          ) : (
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead>
                <tr style={{ borderBottom: "1px solid #252a33", textAlign: "left", color: "#6b7280", fontSize: 11 }}>
                  <th style={{ padding: "8px 10px" }}>Name / Email</th>
                  <th style={{ padding: "8px 10px" }}>Client</th>
                  <th style={{ padding: "8px 10px" }}>Ad accounts</th>
                  <th style={{ padding: "8px 10px" }}>Role</th>
                  <th style={{ padding: "8px 10px", textAlign: "right" }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {(data?.logins ?? []).map((u) => {
                  const accounts = u.clientId ? clientById[u.clientId]?.adAccounts ?? [] : [];
                  const isManaging = managingId === u.id;
                  return (
                    <Fragment key={u.id}>
                    <tr style={{ borderBottom: "1px solid #1a1d24", fontSize: 13 }}>
                      <td style={{ padding: "10px" }}>
                        <div style={{ color: "#e5e7eb", fontWeight: 600 }}>{u.name}</div>
                        <div style={{ color: "#6b7280", fontSize: 12, fontFamily: "monospace" }}>{u.email}</div>
                      </td>
                      <td style={{ padding: "10px", color: "#9aa3b2" }}>
                        {u.access === "all" ? <span style={{ color: "#fbbf24" }}>All clients</span> : (u.clientNames.join(", ") || "—")}
                      </td>
                      <td style={{ padding: "10px", color: "#9aa3b2", fontSize: 12 }}>
                        {u.access === "all" ? (
                          <span>All ad accounts</span>
                        ) : u.adAccountScoped ? (
                          <span style={{ color: "#60a5fa" }}>
                            {u.adAccountAccess.length} of {accounts.length} selected
                          </span>
                        ) : (
                          <span>{accounts.length || "All"} ad account(s)</span>
                        )}
                      </td>
                      <td style={{ padding: "10px" }}>
                        <span className="badge accent" style={{ fontSize: 11 }}>{ROLE_LABEL[u.role] ?? u.role}</span>
                      </td>
                      <td style={{ padding: "10px", textAlign: "right", whiteSpace: "nowrap" }}>
                        {u.isBootstrap ? (
                          <span style={{ color: "#6b7280", fontSize: 12 }}>protected</span>
                        ) : (
                          <>
                            {!u.isBootstrap && u.access !== "all" && (
                              <button
                                onClick={() => (isManaging ? closeManage() : openManage(u))}
                                style={smallBtnStyle}
                              >
                        {isManaging ? "Close" : "Edit accounts"}
                              </button>
                            )}
                            <button onClick={() => handleReset(u.id)} style={{ ...smallBtnStyle, marginLeft: 6 }}>Reset pw</button>
                            <button onClick={() => handleDelete(u)} style={{ ...smallBtnStyle, marginLeft: 6, color: "#f87171" }}>Delete</button>
                          </>
                        )}
                      </td>
                    </tr>
                    {/* Expandable ad-account editor — a SIBLING row (valid under
                        <tbody>), not a child of the main row, else React throws
                        "In HTML, <tr> cannot be a child of <tr>." */}
                    {isManaging && u.access !== "all" && (
                    <tr style={{ background: "#0d0f13" }}>
                      <td colSpan={5} style={{ padding: "12px 10px" }}>
                            <div style={{ fontSize: 11, color: "#9aa3b2", marginBottom: 8 }}>
                              Ad accounts visible to <strong style={{ color: "#e5e7eb" }}>{u.email}</strong>
                              <span style={{ color: "#6b7280" }}> — none selected = all of {u.clientNames[0] ?? "client"}&rsquo;s accounts</span>
                            </div>
                            <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 12 }}>
                              {(accounts.length > 0 ? accounts : u.adAccountAccess.map((id) => ({ id, metaId: id, name: id, currency: "?", status: "" } as AdAccountOpt))).map((a) => {
                                const checked = manageSel.includes(a.id);
                                return (
                                  <label
                                    key={a.id}
                                    style={{
                                      display: "flex",
                                      alignItems: "center",
                                      gap: 6,
                                      padding: "5px 10px",
                                      borderRadius: 6,
                                      cursor: "pointer",
                                      fontSize: 12,
                                      background: checked ? "#1e3a5f" : "transparent",
                                      border: `1px solid ${checked ? "#60a5fa" : "#252a33"}`,
                                      color: checked ? "#60a5fa" : "#d1d5db",
                                    }}
                                  >
                                    <input
                                      type="checkbox"
                                      checked={checked}
                                      onChange={() =>
                                        setManageSel((prev) =>
                                          prev.includes(a.id) ? prev.filter((x) => x !== a.id) : [...prev, a.id]
                                        )
                                      }
                                      style={{ accentColor: "#60a5fa", cursor: "pointer" }}
                                    />
                                    <span>{a.name}</span>
                                  </label>
                                );
                              })}
                            </div>
                            <button onClick={() => handleSaveAccounts(u)} style={submitSmallStyle}>
                              Save ad-account access
                            </button>
                      </td>
                    </tr>
                    )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}

const labelStyle: React.CSSProperties = {
  display: "block",
  fontSize: 11,
  color: "#9aa3b2",
  marginBottom: 4,
  fontWeight: 600,
};

const inputStyle: React.CSSProperties = {
  width: "100%",
  background: "#0d0f13",
  border: "1px solid #252a33",
  borderRadius: 8,
  color: "#e5e7eb",
  padding: "8px 10px",
  fontSize: 13,
  boxSizing: "border-box",
};

const submitStyle: React.CSSProperties = {
  background: "linear-gradient(90deg, #6366f1, #8b5cf6)",
  color: "#fff",
  border: "none",
  borderRadius: 8,
  padding: "10px 18px",
  fontSize: 13,
  fontWeight: 600,
  cursor: "pointer",
};

const submitSmallStyle: React.CSSProperties = {
  background: "#1e3a5f",
  color: "#60a5fa",
  border: "none",
  borderRadius: 6,
  padding: "6px 14px",
  fontSize: 12,
  fontWeight: 600,
  cursor: "pointer",
};

const smallBtnStyle: React.CSSProperties = {
  background: "#1e3a5f",
  color: "#60a5fa",
  border: "none",
  borderRadius: 6,
  padding: "4px 10px",
  fontSize: 11,
  cursor: "pointer",
};
