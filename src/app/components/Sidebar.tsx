"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

interface Item {
  href: string;
  label: string;
  section: string;
  dot?: string;
}

const NAV: Item[] = [
  // ── Overview ────────────────────────────────────────────────────────
  { section: "Overview", label: "", href: "#" } as unknown as Item,
  { href: "/", label: "Dashboard", section: "Overview" },

  // ── Leads ───────────────────────────────────────────────────────────
  { section: "Leads", label: "", href: "#" } as unknown as Item,
  { href: "/leads", label: "Lead list", section: "Leads" },
  { href: "/flexi-leads", label: "Flexi Leads", section: "Leads" },
  { href: "/tagmango-leads", label: "TagMango Leads", section: "Leads" },
  { href: "/cashfree-leads", label: "CashFree Leads", section: "Leads" },
  { href: "/lovable-leads", label: "Lovable Leads", section: "Leads" },

  // ── Meta Data (section header; /meta page exists for pull + CAPI) ───
  { section: "Meta Data", label: "", href: "#" } as unknown as Item,
  { href: "/ad-creatives", label: "Ad Creatives", section: "Meta Data" },

  // ── Data ────────────────────────────────────────────────────────────
  { section: "Data", label: "", href: "#" } as unknown as Item,
  { href: "/import", label: "CSV import", section: "Data" },

  // ── Integrations ────────────────────────────────────────────────────
  { section: "Integrations", label: "", href: "#" } as unknown as Item,
  { href: "/integrations", label: "Integrations hub", section: "Integrations" },
  { href: "/meta", label: "Meta pull + CAPI", section: "Integrations" },
  { href: "/admin/integrations", label: "Webhooks & API keys", section: "Integrations" },

  // ── IP Tracker (/device-track page exists) ──────────────────────────
  { section: "IP Tracker", label: "", href: "#" } as unknown as Item,
  { href: "/device-track", label: "IP Tracker", section: "IP Tracker" },

  // ── Admin ───────────────────────────────────────────────────────────
  { section: "Admin", label: "", href: "#" } as unknown as Item,
  { href: "/admin", label: "Team & roles", section: "Admin" },
  { href: "/admin/client-logins", label: "Client logins", section: "Admin" },
  { href: "/audit", label: "Audit log", section: "Admin" },

  // ── Settings ────────────────────────────────────────────────────────
  { section: "Settings", label: "", href: "#" } as unknown as Item,
  { href: "/settings", label: "Settings", section: "Settings" },
];

export function Sidebar({ workspace }: { workspace: string }) {
  const pathname = usePathname();
  const sections = Array.from(new Set(NAV.map((n) => n.section)));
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
            {NAV.filter((n) => n.section === sec).map((n) => (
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
