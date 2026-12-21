/**
 * D-client-logins: which sidebar tabs a client login may open.
 *
 * A client login (role "viewer", single client) normally sees a curated set of
 * tabs. An admin can narrow that further by granting specific tabs. The admin
 * picks keys; the sidebar hides everything else for that user. Owner/admin
 * always see every tab (their `tabAccess` column is ignored).
 *
 * Keys are stable slugs (NOT the visible labels, which can be reworded). A
 * user's `tabAccess` column is a JSON array of these keys; empty = the
 * DEFAULT grantable set (the safe client-login default).
 */

export interface TabDef {
  key: string;
  label: string;
  section: string;
  /** true = an internal admin screen a client login can be granted but that is
   *  kept out of the grantable picker UI. */
  admin?: boolean;
}

/** Tabs a client login can be granted. Internal admin screens are excluded
 *  from this list on purpose — a client login is never handed "Webhooks &
 *  API keys" or "Team & roles". */
export const GRANTABLE_TABS: TabDef[] = [
  { key: "dashboard", label: "Dashboard", section: "Overview" },
  { key: "leads", label: "Lead list", section: "Leads" },
  { key: "flexi-leads", label: "Flexi Leads", section: "Leads" },
  { key: "tagmango-leads", label: "TagMango Leads", section: "Leads" },
  { key: "cashfree-leads", label: "CashFree Leads", section: "Leads" },
  { key: "lovable-leads", label: "Lovable Leads", section: "Leads" },
  { key: "zoom-leads", label: "Zoom", section: "Leads" },
  { key: "ad-creatives", label: "Ad Creatives", section: "Meta Data" },
  { key: "import", label: "CSV import", section: "Data" },
  { key: "integrations", label: "Integrations hub", section: "Integrations" },
  { key: "meta", label: "Meta pull + CAPI", section: "Integrations" },
  { key: "device-track", label: "IP Tracker", section: "IP Tracker" },
];

/** The "always-on" tab that is not part of the grantable picker but is
 *  always available to any signed-in user. */
export const ALWAYS_TABS: string[] = ["settings"];

/** The default tab grant for a client login (when `tabAccess` is empty). */
export const DEFAULT_TAB_ACCESS: string[] = GRANTABLE_TABS.map((t) => t.key);

/**
 * The set of tab keys a user's sidebar should show. Returns null = show ALL
 * tabs (owner / admin). Returns a key list for a scoped client login.
 */
export function effectiveTabKeys(role: string, tabAccessRaw: string | null | undefined): string[] | null {
  if (role === "owner" || role === "admin") return null;
  let keys: string[] = [];
  try {
    const v = JSON.parse(tabAccessRaw ?? "[]");
    if (Array.isArray(v)) keys = v.filter((x) => typeof x === "string");
  } catch {
    keys = [];
  }
  const base = keys.length > 0 ? keys : DEFAULT_TAB_ACCESS;
  return [...base, ...ALWAYS_TABS];
}
