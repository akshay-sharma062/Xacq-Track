"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";

interface Item {
  href: string;
  label: string;
  section: string;
  /** stable tab key (from src/lib/tab-access.ts) used to gate a client login's
   *  visible tabs. Absent on the synthetic section-header rows. */
  tabKey?: string;
  dot?: string;
}

const NAV: Item[] = [
  // ── Overview ────────────────────────────────────────────────────────
  { section: "Overview", label: "", href: "#" } as unknown as Item,
  { href: "/", label: "Dashboard", section: "Overview", tabKey: "dashboard" },

  // ── Leads ───────────────────────────────────────────────────────────
  { section: "Leads", label: "", href: "#" } as unknown as Item,
  { href: "/leads", label: "Lead list", section: "Leads", tabKey: "leads" },
  { href: "/flexi-leads", label: "Flexi Leads", section: "Leads", tabKey: "flexi-leads" },
  { href: "/tagmango-leads", label: "TagMango Leads", section: "Leads", tabKey: "tagmango-leads" },
  { href: "/cashfree-leads", label: "CashFree Leads", section: "Leads", tabKey: "cashfree-leads" },
  { href: "/lovable-leads", label: "Lovable Leads", section: "Leads", tabKey: "lovable-leads" },
  { href: "/zoom-leads", label: "Zoom", section: "Leads", tabKey: "zoom-leads" },

  // ── Meta Data (section header; /meta page exists for pull + CAPI) ───
  { section: "Meta Data", label: "", href: "#" } as unknown as Item,
  { href: "/ad-creatives", label: "Ad Creatives", section: "Meta Data", tabKey: "ad-creatives" },

  // ── Data ────────────────────────────────────────────────────────────
  { section: "Data", label: "", href: "#" } as unknown as Item,
  { href: "/import", label: "CSV import", section: "Data", tabKey: "import" },

  // ── Integrations ────────────────────────────────────────────────────
  { section: "Integrations", label: "", href: "#" } as unknown as Item,
  { href: "/integrations", label: "Integrations hub", section: "Integrations", tabKey: "integrations" },
  { href: "/meta", label: "Meta pull + CAPI", section: "Integrations", tabKey: "meta" },
  { href: "/admin/integrations", label: "Webhooks & API keys", section: "Integrations", tabKey: "admin-integrations" },
  { href: "/admin/websockets", label: "WebSocket Integrations", section: "Integrations", tabKey: "admin-websockets" },

  // ── IP Tracker (/device-track page exists) ──────────────────────────
  { section: "IP Tracker", label: "", href: "#" } as unknown as Item,
  { href: "/device-track", label: "IP Tracker", section: "IP Tracker", tabKey: "device-track" },

  // ── Admin ───────────────────────────────────────────────────────────
  { section: "Admin", label: "", href: "#" } as unknown as Item,
  { href: "/admin", label: "Team & roles", section: "Admin", tabKey: "admin-team" },
  { href: "/admin/client-logins", label: "Client logins", section: "Admin", tabKey: "admin-client-logins" },
  { href: "/audit", label: "Audit log", section: "Admin", tabKey: "admin-audit" },

  // ── Settings ────────────────────────────────────────────────────────
  { section: "Settings", label: "", href: "#" } as unknown as Item,
  { href: "/settings", label: "Settings", section: "Settings", tabKey: "settings" },
];

export function Sidebar({ workspace }: { workspace: string }) {
  const pathname = usePathname();
  // D-client-logins: the acting user's effective tab grant. null = show every
  // tab (owner/admin, or the session hasn't loaded yet); a key list = the
  // scoped client-login grant, so we hide everything else.
  const [tabKeys, setTabKeys] = useState<string[] | null>(null);

  useEffect(() => {
    let mounted = true;
    fetch("/api/session", { credentials: "same-origin" })
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        if (!mounted || !json?.session?.tabKeys) return; // null/absent = show all
        setTabKeys(json.session.tabKeys);
      })
      .catch(() => {});
    return () => {
      mounted = false;
    };
  }, []);

  const allowed = (n: Item) =>
    tabKeys === null ? true : !n.tabKey || tabKeys.includes(n.tabKey);

  const nav = NAV.filter(allowed);
  const sections = Array.from(new Set(nav.filter((n) => n.tabKey !== undefined || n.label !== "").map((n) => n.section)));
  const isActive = (href: string) =>
    href === "/" ? pathname === "/" : pathname.startsWith(href);

  return (
    <aside className="sidebar">
      <div className="brand">
        <div className="logo">X</div>
        <div>
          <div className="name">Xacqora Track</div>
          <div className="sub">{workspace}</div>
        </div>
      </div>
      <nav className="nav">
        {sections.map((sec) => (
          <div key={sec}>
            <div className="nav-section">{sec}</div>
            {nav.filter((n) => n.section === sec && n.label !== "").map((n) => (
              <Link key={n.href} href={n.href} className={isActive(n.href) ? "active" : ""}>
                {n.dot ? <span className="dot" style={{ background: n.dot }} /> : null}
                {n.label}
              </Link>
            ))}
          </div>
        ))}
      </nav>
    </aside>
  );
}
