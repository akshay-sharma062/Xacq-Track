"use client";

import { Fragment, useState, useEffect, useCallback, useRef } from "react";
import { Topbar } from "@/app/components/Topbar";
import { GRANTABLE_TABS } from "@/lib/tab-access";

interface AdAccountOpt {
  id: string;
  metaId: string;
  name: string;
  currency: string;
  status: string;
  /** owning client's name — shown as a tag when the list mixes multiple clients. */
  clientName?: string;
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
  tabKeys: string[];
  tabScoped: boolean;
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
  const [tabKeys, setTabKeys] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  // manage-expander for existing logins
  const [managingId, setManagingId] = useState<string | null>(null);
  const [manageSel, setManageSel] = useState<string[]>([]);
  const [manageTabs, setManageTabs] = useState<string[]>([]);

  // "add an ad account to a client" card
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

  // The FULL ad-account list across every client, tagged with the owning
  // client's name so it stays readable when grouped. The create form shows
  // this (not just the selected client's accounts) per admin request.
  const allAdAccounts: AdAccountOpt[] = (data?.clients ?? []).flatMap((c) =>
    (c.adAccounts ?? []).map((a) => ({ ...a, clientName: c.name })),
  );

  function toggleCreateAccount(id: string) {
    setAdAccountIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }

  function toggleCreateTab(key: string) {
    setTabKeys((prev) => (prev.includes(key) ? prev.filter((x) => x !== key) : [...prev, key]));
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
        load(); // refresh the client list so the ad-account selector updates too
      } else {
        setAcMsg({ kind: "err", text: body.error ?? "Could not add ad account." });
      }
    } catch {
      setAcMsg({ kind: "err", text: "Network error." });
    } finally {
      setAcBusy(false);
    }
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
          tabKeys, // [] = default grantable tab set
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
      setTabKeys([]);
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
    setManageTabs(row.tabKeys ?? []);
  }

  function closeManage() {
    setManagingId(null);
    setManageSel([]);
    setManageTabs([]);
  }

  function toggleManageTab(key: string) {
    setManageTabs((prev) => (prev.includes(key) ? prev.filter((x) => x !== key) : [...prev, key]));
  }

  async function handleSaveAccounts(row: LoginRow) {
    try {
      const res = await fetch("/api/admin/client-logins/update", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ userId: row.id, adAccountIds: manageSel, tabKeys: manageTabs }),
      });
      const json = await res.json();
      setMsg({
        kind: res.ok ? "ok" : "err",
        text: res.ok
          ? `Ad accounts & tab access updated for ${row.email}.`
          : json.error ?? "Failed to update access.",
      });
      if (res.ok) {
        closeManage();
        await load();
      }
    } catch {
      setMsg({ kind: "err", text: "Network error." });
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

              {/* Ad-account selector — shows ALL ad accounts (across every
                  client), grouped + tagged by client, so the admin can hand a
                  login any mix they want. The backend still scopes each login
                  to the client chosen above. */}
              <div style={{ gridColumn: "1 / -1", marginTop: 6 }}>
                <label style={labelStyle}>
                  Ad accounts this client login can see
                  <span style={{ fontWeight: 400, color: "#6b7280" }}>
                    {" "}— pick one or more; leave empty for all {allAdAccounts.length}
                  </span>
                </label>
                <MultiSelect
                  options={allAdAccounts}
                  selected={adAccountIds}
                  onToggle={toggleCreateAccount}
                  placeholder={`All ${allAdAccounts.length} accounts (default)`}
                />
              </div>

              {/* Tab / section permissions — which sidebar tabs this login opens.
                  Leave empty to grant the default client-login set. */}
              <div style={{ gridColumn: "1 / -1", marginTop: 6 }}>
                <label style={labelStyle}>
                  Tabs / sections this login can access
                  <span style={{ fontWeight: 400, color: "#6b7280" }}>
                    {" "}— leave empty for the default {GRANTABLE_TABS.length} tabs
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
                  {GRANTABLE_TABS.map((t) => {
                    const checked = tabKeys.includes(t.key);
                    return (
                      <label
                        key={t.key}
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
                          onChange={() => toggleCreateTab(t.key)}
                          style={{ accentColor: "#60a5fa", cursor: "pointer" }}
                        />
                        <span>{t.label}</span>
                      </label>
                    );
                  })}
                </div>
              </div>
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
            Link a second Meta ad account to an existing client so it shows up in the ad-account selector.
            Enter the Meta ad account id (starts with <code>act_</code>). A later Meta pull against the same id
            merges into this account automatically.
          </p>
          <form onSubmit={handleAddAdAccount} style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 14 }}>
            <div>
              <label style={labelStyle}>Client</label>
              <select style={inputStyle} value={acClient} onChange={(e) => setAcClient(e.target.value)} required>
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

            {/* Show what's ALREADY on this client so you never re-add a duplicate id
                (a duplicate 409s and the count stays the same). */}
            {clientById[acClient] && (
              <div style={{ gridColumn: "1 / -1" }}>
                <label style={labelStyle}>
                  {clientById[acClient]!.name} currently has{" "}
                  {clientById[acClient]!.adAccounts.length} ad account(s):
                </label>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                  {clientById[acClient]!.adAccounts.length === 0 ? (
                    <span style={{ color: "#6b7280", fontSize: 12 }}>none yet — add the first one above</span>
                  ) : (
                    clientById[acClient]!.adAccounts.map((a) => (
                      <span
                        key={a.id}
                        style={{
                          fontSize: 11,
                          color: "#9aa3b2",
                          background: "#0d0f13",
                          border: "1px solid #252a33",
                          borderRadius: 6,
                          padding: "3px 8px",
                          fontFamily: "monospace",
                        }}
                        title={a.metaId}
                      >
                        {a.name}
                      </span>
                    ))
                  )}
                </div>
              </div>
            )}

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
                          <span>All ad accounts · all tabs</span>
                        ) : (
                          <>
                            {u.adAccountScoped ? (
                              <span style={{ color: "#60a5fa" }}>
                                {u.adAccountAccess.length} of {accounts.length} ad accounts
                              </span>
                            ) : (
                              <span>{accounts.length || "All"} ad account(s)</span>
                            )}
                            {u.tabScoped ? (
                              <span style={{ color: "#8b5cf6", marginLeft: 6 }}>· {u.tabKeys.length} tab(s)</span>
                            ) : null}
                          </>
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
                            <div style={{ maxWidth: 340, marginBottom: 12 }}>
                              <MultiSelect
                                options={
                                  accounts.length > 0
                                    ? accounts
                                    : u.adAccountAccess.map((id) => ({ id, metaId: id, name: id, currency: "?", status: "" } as AdAccountOpt))
                                }
                                selected={manageSel}
                                onToggle={(id) =>
                                  setManageSel((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
                                }
                                placeholder="All accounts (default)"
                              />
                            </div>

                            <div style={{ fontSize: 11, color: "#9aa3b2", marginBottom: 8 }}>
                              Tabs / sections visible to <strong style={{ color: "#e5e7eb" }}>{u.email}</strong>
                              <span style={{ color: "#6b7280" }}> — none selected = default {GRANTABLE_TABS.length} tabs</span>
                            </div>
                            <div
                              style={{
                                display: "flex",
                                flexWrap: "wrap",
                                gap: 8,
                                padding: 10,
                                background: "#0d0f13",
                                border: "1px solid #252a33",
                                borderRadius: 8,
                                marginBottom: 12,
                              }}
                            >
                              {GRANTABLE_TABS.map((t) => {
                                const checked = manageTabs.includes(t.key);
                                return (
                                  <label
                                    key={t.key}
                                    style={{
                                      display: "flex",
                                      alignItems: "center",
                                      gap: 6,
                                      padding: "4px 9px",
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
                                      onChange={() => toggleManageTab(t.key)}
                                      style={{ accentColor: "#60a5fa", cursor: "pointer" }}
                                    />
                                    <span>{t.label}</span>
                                  </label>
                                );
                              })}
                            </div>
                            <button onClick={() => handleSaveAccounts(u)} style={submitSmallStyle}>
                              Save ad accounts &amp; tabs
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

/**
 * Skills-style multi-select: one closed control shows the picked items as
 * removable chips; clicking opens a dropdown where you check/uncheck any
 * number of options. Used for "which ad accounts can this login see".
 */
function MultiSelect({
  options,
  selected,
  onToggle,
  placeholder,
}: {
  options: AdAccountOpt[];
  selected: string[];
  onToggle: (id: string) => void;
  placeholder?: string;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  // Close when clicking anywhere outside the control.
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);

  const picked = options.filter((o) => selected.includes(o.id));

  return (
    <div ref={ref} style={{ position: "relative" }}>
      {/* the trigger: shows selected chips (or a placeholder) */}
      <div
        onClick={() => setOpen((v) => !v)}
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          gap: 6,
          minHeight: 38,
          padding: "6px 32px 6px 10px",
          background: "#0d0f13",
          border: `1px solid ${open ? "#60a5fa" : "#252a33"}`,
          borderRadius: 8,
          cursor: "pointer",
          position: "relative",
        }}
      >
        {picked.length === 0 ? (
          <span style={{ color: "#6b7280", fontSize: 13 }}>{placeholder ?? "Select…"}</span>
        ) : (
          picked.map((o) => (
            <span
              key={o.id}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 5,
                background: "#1e3a5f",
                color: "#60a5fa",
                borderRadius: 6,
                padding: "3px 8px",
                fontSize: 12,
                fontWeight: 600,
              }}
            >
              {o.name}
              <span
                onClick={(e) => {
                  e.stopPropagation();
                  onToggle(o.id);
                }}
                style={{ color: "#93c5fd", cursor: "pointer", lineHeight: 1 }}
                title="Remove"
              >
                ×
              </span>
            </span>
          ))
        )}
        {/* caret */}
        <span
          style={{
            position: "absolute",
            right: 12,
            top: "50%",
            transform: `translateY(-50%) ${open ? "rotate(180deg)" : ""}`,
            color: "#6b7280",
            fontSize: 10,
            transition: "transform .12s",
          }}
        >
          ▼
        </span>
      </div>

      {/* the dropdown */}
      {open && (
        <div
          style={{
            position: "absolute",
            zIndex: 30,
            left: 0,
            right: 0,
            top: "calc(100% + 4px)",
            background: "#0d0f13",
            border: "1px solid #2a303b",
            borderRadius: 8,
            boxShadow: "0 8px 24px rgba(0,0,0,0.45)",
            maxHeight: 240,
            overflowY: "auto",
            padding: 4,
          }}
        >
          {options.length === 0 ? (
            <div style={{ padding: "8px 10px", color: "#6b7280", fontSize: 12 }}>No ad accounts</div>
          ) : (
            options.map((o) => {
              const checked = selected.includes(o.id);
              return (
                <div
                  key={o.id}
                  onClick={() => onToggle(o.id)}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    padding: "7px 10px",
                    borderRadius: 6,
                    cursor: "pointer",
                    fontSize: 13,
                    color: checked ? "#e5e7eb" : "#9aa3b2",
                    background: checked ? "rgba(96,165,250,0.10)" : "transparent",
                  }}
                >
                  <span
                    style={{
                      display: "inline-block",
                      width: 15,
                      height: 15,
                      borderRadius: 4,
                      border: `1px solid ${checked ? "#60a5fa" : "#3a4150"}`,
                      background: checked ? "#60a5fa" : "transparent",
                      color: "#04060a",
                      textAlign: "center",
                      lineHeight: "13px",
                      fontSize: 11,
                      flexShrink: 0,
                    }}
                  >
                    {checked ? "✓" : ""}
                  </span>
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", flex: 1, minWidth: 0 }}>
                    {o.name}
                    {o.currency ? <span style={{ color: "#6b7280", fontSize: 11, marginLeft: 6 }}>({o.currency})</span> : null}
                  </span>
                  {o.clientName ? (
                    <span
                      style={{
                        color: "#8b5cf6",
                        background: "rgba(139,92,246,0.14)",
                        border: "1px solid rgba(139,92,246,0.3)",
                        borderRadius: 5,
                        padding: "1px 6px",
                        fontSize: 10,
                        fontWeight: 600,
                        whiteSpace: "nowrap",
                        flexShrink: 0,
                      }}
                      title={`Owned by ${o.clientName}`}
                    >
                      {o.clientName}
                    </span>
                  ) : null}
                </div>
              );
            })
          )}
        </div>
      )}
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
