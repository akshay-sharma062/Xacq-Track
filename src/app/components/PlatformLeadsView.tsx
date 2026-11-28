import { Topbar } from "./Topbar";
import { AutoRefresh } from "./AutoRefresh";
import { ist, inr, Stat } from "./ui";
import { getSession, resolveClientSet, qs } from "@/lib/api-utils";
import { platformLeadsReport, PlatformLeadsPlatform, PlatformLeadRow } from "@/lib/platformLeads";
import { resolveAdAccountId, resolveAdAccountIdInSet } from "@/lib/reports";
import { prisma } from "@/lib/prisma";
import Link from "next/link";

/**
 * D-23 — the SHARED platform-leads screen (one component, reused 3× by the
 * FlexiFunnels / Lovable / TagMango receipt tabs instead of 3 copies).
 *
 * Server component: takes `platform` + the resolved `sp` (search params),
 * runs the session / client-set / ad-account resolution EXACTLY like the
 * original /flexi-leads page, then renders: Topbar (its existing ?adAccount=
 * dropdown is the ad-account filter — zero new filter UI), AutoRefresh (60 s),
 * the KPI card row (receipts-24h, unique leads, unmatched, last receipt),
 * the receipt table (Time IST / Lead link / Event badge / Ad account +
 * attribution badge / UTM line / form-data chips / value+txn / "show raw
 * payload" <details>), and the two-case empty state (no receipts at all vs.
 * filter matched nothing).
 *
 * The per-platform raw-payload reading lives in the lib's field specs
 * (src/lib/platformLeads.ts) — this view is platform-agnostic except for
 * the label + provider name.
 */

export const PLATFORM_LEADS_META: Record<
  PlatformLeadsPlatform,
  { title: string; provider: string }
> = {
  flexifunnels: { title: "Flexi Leads", provider: "FlexiFunnels" },
  lovable: { title: "Lovable Leads", provider: "Lovable" },
  tagmango: { title: "TagMango Leads", provider: "TagMango" },
  cashfree: { title: "CashFree Leads", provider: "CashFree" },
};

/** The single reusable screen body. `sp` = the page's `qs(searchParams)`
 *  (so ?client= / ?adAccount= ride the Topbar's existing dropdowns).
 *  ?showUnmatched=1 overrides the per-platform default hideUnmatched. */
export async function PlatformLeadsView({
  platform,
  sp,
}: {
  platform: PlatformLeadsPlatform;
  sp: Record<string, string | undefined>;
}) {
  const s = await getSession();
  const meta = PLATFORM_LEADS_META[platform];
  if (!s) {
    return (
      <>
        <Topbar title={meta.title} crumb="Not signed in" />
        <div className="card empty">No demo user configured.</div>
      </>
    );
  }
  const clientSet = await resolveClientSet(s, sp.client ?? "all");
  if (clientSet.length === 0) {
    return (
      <>
        <Topbar title={meta.title} crumb={s.name} />
        <div className="card empty">No visible client.</div>
      </>
    );
  }
  const isAll = clientSet.length > 1 && (sp.client === undefined || sp.client === "all");
  const adAccountId = isAll
    ? await resolveAdAccountIdInSet(prisma, clientSet, sp.adAccount)
    : await resolveAdAccountId(prisma, clientSet[0], sp.adAccount);

  // D-27: hideUnmatched defaults to true for CashFree, false for others.
  // ?showUnmatched=1 overrides (forces show); ?showUnmatched=0 forces hide.
  const showUnmatchedParam = sp.showUnmatched;
  const defaultHide = platform === "cashfree";
  const hideUnmatched = showUnmatchedParam
    ? showUnmatchedParam !== "1"
    : defaultHide;

  const rep = await platformLeadsReport(prisma, {
    platform,
    clientIds: clientSet,
    adAccountId,
    session: s,
    hideUnmatched,
  });

  // Any receipts at all in the client set (to split the two empty states).
  const anyReceipts = rep.totalReceipts > 0 || rep.rows.length > 0;
  const adAccountName = adAccountId
    ? (await prisma.adAccount.findUnique({ where: { id: adAccountId } }))?.name ?? null
    : null;

  // D-24b: the Cashfree "no events yet" is usually a configuration problem,
  // not a code bug — show the PO the exact 3 things to check so the empty
  // state is diagnostic instead of dead-end.
  const showNoReceiptsChecklist = platform === "cashfree";

  return (
    <>
      <Topbar
        title={meta.title}
        crumb={
          `${rep.rows.length} ${meta.provider} receipts · ${rep.uniqueLeads} leads` +
          (adAccountName ? ` · ${adAccountName}` : "")
        }
      />

      <AutoRefresh dataAsOf={rep.lastReceivedAt} />

      <div className="grid cols-4 mb">
        <Stat
          label={`${meta.provider} receipts (24 h)`}
          value={rep.last24h}
          sub={`${rep.totalReceipts} total`}
          tone="accent"
        />
        <Stat label="Unique leads" value={rep.uniqueLeads} />
        <Stat
          label="Unmatched / organic"
          value={rep.unmatched}
          sub="no ad account resolved"
          tone={rep.unmatched > 0 ? "warn" : "good"}
        />
        <Stat label="Last receipt" value={rep.lastReceivedAt ? ist(rep.lastReceivedAt) : "—"} sub="IST" />
      </div>

      <div className="card">
        {/* D-27: toggle unmatched visibility (hidden = default for CashFree) */}
        <form method="get" style={{ marginBottom: 10 }}>
          {Object.entries(sp)
            .filter(([k]) => k !== "showUnmatched")
            .map(([k, v]) => (
              <input key={k} type="hidden" name={k} value={(v as string) || ""} />
            ))}
          <input type="hidden" name="showUnmatched" value={hideUnmatched ? "0" : "1"} />
          <button type="submit" className="demo-link" style={{ fontSize: 12, marginRight: 8 }}>
            {hideUnmatched
              ? `Show unmatched (${rep.unmatchedHidden} hidden)`
              : "Hide unmatched"}
          </button>
          {rep.unmatchedHidden > 0 && !hideUnmatched && (
            <span className="faint" style={{ fontSize: 11 }}>
              ({rep.unmatchedHidden} unmatched receipts hidden from view)
            </span>
          )}
        </form>

        <table className="tbl">
          <thead>
            <tr>
              <th>Receipt (IST)</th>
              <th>Lead</th>
              <th>Event</th>
              <th>Ad account</th>
              <th>UTM</th>
              <th>Form data (custom answers)</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {rep.rows.length === 0 && !anyReceipts && (
              <tr>
                <td colSpan={7} className="empty">
                  No {meta.provider} webhooks received yet — receipts land here
                  automatically the moment a {meta.provider} webhook hits the
                  connection (auto-refresh every 60 s).
                  {showNoReceiptsChecklist && (
                    <div className="faint" style={{ marginTop: 8, fontSize: 12 }}>
                      No CashFree receipts yet. Check: (1) CashFree dashboard
                      webhook URL is set to this connection&apos;s inboundUrl,
                      (2) the webhook signing secret matches CASHFREE_WEBHOOK_SECRET,
                      (3) a live payment has been made.
                    </div>
                  )}
                </td>
              </tr>
            )}
            {rep.rows.length === 0 && anyReceipts && (
              <tr>
                <td colSpan={7} className="empty">
                  {rep.unmatchedHidden > 0 ? (
                    <>All {rep.unmatchedHidden} receipt{rep.unmatchedHidden > 1 ? "s are" : " is"} unmatched/organic (hidden by default — use the toggle above to show them).</>
                  ) : (
                    <>No receipts match this ad-account filter.</>
                  )}
                </td>
              </tr>
            )}
            {rep.rows.map((r) => (
              <PlatformRow key={r.logId} row={r} showUtmOrigin={platform === "cashfree"} />
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------

function PlatformRow({
  row: r,
  showUtmOrigin,
}: {
  row: PlatformLeadRow;
  /** D-24b: cashfree-only — show where this row's UTM came from (the payload's
   *  own `notes` vs inherited from the matched lead's Touchpoint vs "—"). */
  showUtmOrigin?: boolean;
}) {
  const utmLine = [r.utm.source, r.utm.medium, r.utm.campaign].filter(Boolean).join(" › ");
  const chips = Object.entries(r.custom);
  // D-24b: the UTM source indicator — "notes" | "lead" | "—" (never blank).
  const utmSourceLabel = r.utmOrigin === "notes" ? "notes" : r.utmOrigin === "lead" ? "lead" : "—";
  return (
    <tr>
      <td style={{ whiteSpace: "nowrap" }}>
        <div className="mono" style={{ fontSize: 11 }}>{ist(r.receivedAt)}</div>
        <div>
          <span className={`badge ${r.webhookStatus === "processed" ? "good" : r.webhookStatus === "duplicate" ? "warn" : "bad"}`}>
            {r.webhookStatus}
          </span>
        </div>
      </td>
      <td>
        {r.lead ? (
          <>
            <Link href={`/leads/${r.lead.id}`} style={{ color: "inherit" }}>
              <strong>{r.lead.name ?? r.identity.name ?? "—"}</strong>
            </Link>
            <div className="mono muted" style={{ fontSize: 11 }}>
              {r.lead.phone || "no phone"}
            </div>
            {r.lead.sourceUnknown ? (
              <span className="badge warn" style={{ fontSize: 10 }}>source unknown</span>
            ) : null}
          </>
        ) : (
          <>
            <strong>{r.identity.name ?? "anonymous receipt"}</strong>
            <div className="mono muted" style={{ fontSize: 11 }}>
              {[r.identity.phone, r.identity.email].filter(Boolean).join(" · ") || "no identity in payload"}
            </div>
          </>
        )}
      </td>
      <td>
        <span className={`badge ${kindTone(r.eventKind)}`}>{kindLabel(r.eventKind)}</span>
        {r.eventName ? (
          <div className="faint mono" style={{ fontSize: 10, wordBreak: "break-word" }}>{r.eventName}</div>
        ) : null}
        {(r.value != null || r.txnId) ? (
          <div className="mono" style={{ fontSize: 10 }}>
            {r.value != null ? `₹${inr(r.value)}` : ""}
            {r.value != null && r.txnId ? " · " : ""}
            {r.txnId ? `txn ${r.txnId}` : ""}
          </div>
        ) : null}
      </td>
      <td>
        {r.adAccount ? (
          <>
            <strong>{r.adAccount.name}</strong>
            <div>
              <span className={`badge ${r.attribution === "utm" ? "accent" : "good"}`} style={{ fontSize: 10 }}>
                {r.attribution === "utm" ? "UTM" : "Meta click"}
              </span>
            </div>
          </>
        ) : (
          <span className="badge" style={{ fontSize: 10 }}>
            <span className="faint">organic / unmatched</span>
          </span>
        )}
      </td>
      <td style={{ minWidth: 220 }}>
        {utmLine ? (
          <div title={utmLine} style={{ fontSize: 12 }}>
            {utmLine}
          </div>
        ) : (
          <span className="faint">no UTM</span>
        )}
        {showUtmOrigin && (
          <div style={{ marginTop: 2 }}>
            {r.utmOrigin === "lead" ? (
              <span className="badge warn" title="UTM inherited from the matched lead's Touchpoint (cross-platform attribution, D-24b)" style={{ fontSize: 10 }}>
                UTM inherited from lead&apos;s touchpoint
              </span>
            ) : r.utmOrigin === "notes" ? (
              <span className="badge accent" title="UTM passed natively in the Cashfree payload's notes (checkout side, task 5)" style={{ fontSize: 10 }}>
                UTM from notes
              </span>
            ) : (
              <span className="faint mono" title="No UTM available from the payload or the lead's touchpoints" style={{ fontSize: 10 }}>
                UTM: {utmSourceLabel}
              </span>
            )}
          </div>
        )}
        <div className="mono faint" style={{ fontSize: 10 }}>
          {[`term ${r.utm.term}`.trim(), `id ${r.utm.id}`.trim()].filter((v) => v !== "term" && v !== "id").join(" · ")}
        </div>
        {r.fbclid ? (
          <div className="mono faint" style={{ fontSize: 10, wordBreak: "break-all" }} title="fbclid">
            fbclid {r.fbclid}
          </div>
        ) : null}
      </td>
      <td style={{ minWidth: 220 }}>
        {chips.length ? (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 4, maxWidth: 380 }}>
            {chips.map(([k, v]) => (
              <span key={k} className="badge" title={`${k}: ${String(v)}`} style={{ fontSize: 10, cursor: "default" }}>
                {k}: {String(v)}
              </span>
            ))}
          </div>
        ) : (
          <span className="faint">no custom fields</span>
        )}
      </td>
      <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
        <PayloadBlock raw={r.rawPayload} parsed={r.parsedPayload} />
      </td>
    </tr>
  );
}

/** The full raw body (spec 4) — pretty-printed when parseable, raw text when
 *  not (never a crash, never an invented payload). */
function PayloadBlock({ raw, parsed }: { raw: string; parsed: Record<string, unknown> | null }) {
  return parsed ? (
    <details>
      <summary className="faint" style={{ fontSize: 11, cursor: "pointer" }}>raw payload</summary>
      <pre className="mono" style={{ fontSize: 10, maxHeight: 220, overflow: "auto", margin: 0 }}>
        {JSON.stringify(parsed, null, 2)}
      </pre>
    </details>
  ) : (
    <details>
      <summary className="faint" style={{ fontSize: 11, cursor: "pointer" }}>raw body (unparseable)</summary>
      <pre className="mono" style={{ fontSize: 10, maxHeight: 220, overflow: "auto", margin: 0 }}>
        {raw}
      </pre>
    </details>
  );
}

function kindLabel(k: PlatformLeadRow["eventKind"]) {
  return k === "registered" ? "Lead capture" : k === "payment_success" ? "Purchase" : k === "payment_failed" ? "Payment failed" : k === "refund" ? "Refund" : "Event";
}
function kindTone(k: PlatformLeadRow["eventKind"]) {
  return k === "registered" ? "good" : k === "payment_success" ? "accent" : k === "refund" ? "warn" : k === "payment_failed" ? "bad" : "";
}
