"use client";

import { Suspense, useEffect, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";

interface Persona {
  email: string;
  name: string;
  role: string;
  phoneMask: boolean;
  // D-14 additive acting-user details (from GET /api/session): the acting
  // user's workspace + 2FA + phone-mask STATE. `maskPhone` is the session
  // field (true = this role sees phones masked to last-4, spec 5.10). No
  // full phone value is carried here — only the mask-state flag.
  workspace?: string | null;
  twoFactor?: boolean;
  maskPhone?: boolean;
}

// D-01: the ad-account filter options come straight from the AdAccount link
// rows (session route) — one real account today (Upcurvv-FML), never a
// canned dropdown.
interface AdAccountOption {
  metaId: string;
  name: string;
  displayOwnerName: string | null;
  currency: string;
  status: string;
}

/**
 * Top-of-page bar: the acting persona (switchable, spec 5.10 roles), the
 * current client (drives `?client=`), and a read-only / portal hint. Persona
 * switching POSTs to /api/session (sets the cookie) and refreshes; client
 * switching rewrites the URL query so server components re-scope the data.
 */
function TopbarInner({ title, crumb }: { title: string; crumb?: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const sp = useSearchParams();
  const [personas, setPersonas] = useState<Persona[]>([]);
  const [me, setMe] = useState<Persona | null>(null);
  const [clients, setClients] = useState<{ id: string; name: string }[]>([]);
  const [adAccounts, setAdAccounts] = useState<AdAccountOption[]>([]);

  // Dashboard-V2 §1: "All clients" is the DEFAULT (value "all"); a specific
  // client id drills down. Same DB-driven option set (no hardcoding).
  const clientId = sp.get("client") ?? "all";
  const adAccountId = sp.get("adAccount") ?? "";

  // The acting user's role decides whether the workspace-wide switchers apply.
  // A client portal login (viewer / media_buyer / sales_rep) is scoped to their
  // own client(s) — with a cross-client grant that's 2+, so a "see >1 client"
  // test would wrongly show them the switcher. Gate on role instead: only
  // privileged owner/admin get the client + ad-account selectors; a client
  // login just sees their own data. `me` is null while the session loads, so
  // `isPrivileged` is false until then (the switchers simply render once the
  // session resolves).
  const isPrivileged = me?.role === "owner" || me?.role === "admin";

  useEffect(() => {
    fetch("/api/session")
      .then((r) => r.json())
      .then((j) => {
        setPersonas(j.personas ?? []);
        setMe(j.session ? { ...j.session } : null);
        setClients(j.clients ?? []);
        setAdAccounts(j.adAccounts ?? []);
      })
      .catch(() => {});
  }, []);

  async function switchPersona(email: string) {
    await fetch("/api/session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email }),
    });
    router.refresh();
  }
  function switchClient(id: string) {
    const next = new URLSearchParams(sp.toString());
    // "all" (or empty) = the All-clients default view; a specific id drills in.
    if (id && id !== "all") next.set("client", id);
    else next.delete("client");
    // Switching client re-scopes the ad-account list, so drop the ad-account
    // filter (it is client-specific) to avoid a stale `?adAccount=`.
    next.delete("adAccount");
    router.replace(`${pathname}?${next.toString()}`);
  }
  function switchAdAccount(metaId: string) {
    const next = new URLSearchParams(sp.toString());
    if (metaId) next.set("adAccount", metaId);
    else next.delete("adAccount");
    router.replace(`${pathname}?${next.toString()}`);
  }

  return (
    <div className="topbar">
      <div className="title">
        <span className="crumb">{crumb ?? "Xacqora Track"}</span>
        <h1>{title}</h1>
      </div>
      <div className="row">
        {/* Client switcher: "which client am I viewing?" — a workspace-wide
            filter, so only privileged (owner/admin) users see it. A client
            login is scoped to its own client(s) and never switches. */}
        {isPrivileged && clients.length > 1 && (
          <select
            value={clientId}
            onChange={(e) => switchClient(e.target.value)}
            style={{ minWidth: 160 }}
          >
            <option value="all">All clients (default)</option>
            {clients.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        )}
        {/* Ad-account filter: always visible (options come from the session's
            scoped AdAccount rows). A client login with 2 cross-client accounts
            uses this to filter between them. */}
        <select
          value={adAccountId}
          onChange={(e) => switchAdAccount(e.target.value)}
          style={{ minWidth: 150 }}
          title="Filter reports by Meta ad account"
        >
          <option value="">All ad accounts</option>
          {adAccounts.map((a) => (
            <option key={a.metaId} value={a.metaId}>
              {a.name} ({a.currency})
            </option>
          ))}
        </select>
        <div className="row" style={{ gap: 6 }}>
          <span className="badge accent">{me?.role ?? "…"}</span>
          <span className="muted" style={{ fontSize: 12 }}>
            {me?.name}
          </span>
          {/* D-14: acting-user details — email + workspace + phone-mask STATE
              (compact, additive to the existing role/name/dropdown cluster).
              Only the mask flag is shown here — a full phone value is NEVER
              part of the session payload (spec 5.10). */}
          {me?.email ? <span className="mono muted" style={{ fontSize: 11 }} title="Acting user email">{me.email}</span> : null}
          {me?.workspace ? <span className="faint" style={{ fontSize: 11 }} title="Workspace">· {me.workspace}</span> : null}
          {me ? (
            <span
              className={`badge ${me.maskPhone ? "warn" : "good"}`}
              style={{ fontSize: 10 }}
              title="Phone PII state (spec 5.10): masked = this role sees only the last-4 of phones"
            >
              phones: {me.maskPhone ? "masked" : "visible"}
            </span>
          ) : null}
          <select
            value={me?.email ?? ""}
            onChange={(e) => switchPersona(e.target.value)}
            style={{ minWidth: 120, padding: "4px 8px" }}
            title="Switch demo persona"
          >
            {personas.map((p) => (
              <option key={p.email} value={p.email}>
                {p.name}
              </option>
            ))}
          </select>
        </div>
      </div>
    </div>
  );
}

/**
 * D-10: the exported component is the Suspense-bounded wrapper — call sites
 * (`<Topbar .../>` on ~10 pages) stay unchanged; the boundary keeps the
 * useSearchParams invariant safe on every client-side param switch
 * (client/account/ad-account selects = router.replace, not a full reload).
 */
export function Topbar({ title, crumb }: { title: string; crumb?: string }) {
  return (
    <Suspense fallback={null}>
      <TopbarInner title={title} crumb={crumb} />
    </Suspense>
  );
}
