# DECISIONS — Xacqora Track

Product-owner decisions that change the data model or go-live behaviour,
numbered D-xx. Each records what changed, why, and where it is enforced in
code, so a later reader never has to re-derive it from git history.

---

## D-01 — Ad account is the primary organizing entity (2026-10-30)

**Decision:** the data model is re-centered on the **Meta ad account**. A
client is named after its ad-account owner. Every screen/report filters key
off the ad account (`?client=<id>` AND/OR `?adAccount=<metaId>`), then
campaign → ad set → ad → stage → date.

**Scope:** we start with ONE account — **Upcurvv**
(`act_4749960348632164`, "Upcurvv-FML", INR), the G1 LIVE account.

**Enforced in:**
- `prisma/schema.prisma` — `AdAccount` is the link row
  (`metaId`, `name`, `displayOwnerName`, `currency`, `clientId`, `status`);
  `AdCampaign` / `AdSet` / `Ad` / `Spend` all carry `adAccountId`
  (verified present from the G1 pull — no backfill needed).
- New client `cl_upcurvv` ("Upcurvv", INR) = the single client; 1 client ↔
  1..N ad accounts (spec §4 multi-tenant invariant).
- `src/lib/reports.ts` — `resolveAdAccountId(prisma, clientId, metaId)` maps
  a Meta `metaId` (what a URL carries) to the internal link-row id and verifies
  it belongs to the client; the SPEND-family reports (`funnelReport`,
  `adPerformance`, `wastedSpend`, `metaVsTrack`, `weeklySummary`) accept an
  optional `adAccountId` and narrow to it. Lead-side counts stay
  client-scoped (a lead can be touched by ads from any account).
- `src/app/api/reports/route.ts` — reads `?adAccount=<metaId>` and threads it
  through.
- `src/app/api/session/route.ts` + `Topbar.tsx` — the ad-account filter
  options come from the `AdAccount` link rows (real DB data, not a canned
  list), driving a `?adAccount=` URL param.
- `src/lib/meta/pull.ts` — the pull upsert maintains `displayOwnerName` +
  Meta `account_status` on the link row.

**Why:** a client is "the business that owns an ad account". With one account
today the UI shows it as the only option — the control is real and scales to
N accounts without a schema change.

---

## D-02 — Seed/dummy data purged; dev data = real G1 rows only (2026-10-30)

**Decision:** no seed or dummy data anywhere in dev or reports.

**Enforced in:**
- `src/lib/seed.ts` — `pnpm db:seed` now creates ONLY: the workspace, the two
  Foremost Leads staff users (owner + admin), the `cl_upcurvv` client, and the
  empty `AdAccount` link row for `act_4749960348632164`. NO leads, NO events,
  NO fake spend. Real campaigns/ads/daily spend arrive via the G1 pull job;
  lead-side rows arrive via live G3 (xt.js) / G4 (gateway webhooks) traffic.
- The old rich fixture set (`cl_fitness` / `cl_iitprep` / `cl_trial_saas`,
  12 leads, the 30-day fake USD×84 spend series, `aa_123`/`aa_222` ad trees,
  demo personas) was removed. `dev.db` was re-migrated: the G1 real tree was
  re-parented `cl_fitness → cl_upcurvv` and every seed row purged.
- **A 0-lead dashboard is a valid state.** Post-purge honesty copy: the lead
  list shows "No leads yet — live traffic starts when G3 (xt.js on
  join.upcurvv.com/cll) and G4 (gateway webhooks) are live." No stored-data
  "12/12 100%" snapshot claims anywhere.

**Tests:** `test/helpers.ts` `freshDb()` starts from the tenancy bootstrap,
never lead/event/spend fixtures; `ingest.test.ts` + `reports.test.ts` build
their own ad-tree + lead fixtures (spec §8: replay/fixture-own), not seed
data. `fx-store`/`pull-scheduler` tests use `freshDb({ seed: false })`.

---

## D-03 — G3 gate measured on LIVE traffic only (2026-10-30)

**Decision:** the G3 "≥95% of landing-page leads carry an ad_id or UTM" gate
is measured only on real post-deployment traffic under `cl_upcurvv`. 0 leads
is **not** a gate failure — it is the pre-traffic state. A gate pass requires
some live clicks (≥ ~20) before it is meaningful; until then G3 status is
"AWAITING LIVE TRAFFIC", never "MET". No seed backfill counts toward it.

**G3 handoff:** `G3_INPUTS.md` `client` + `pilot clientIds` = `cl_upcurvv`;
the paste-ready snippet now carries a concrete `data-client="cl_upcurvv"`.

---

## D-04 — Multi-account onboarding: zero-manual, auto client-naming (2026-11-02)

**Decision:** onboarding MORE Meta ad accounts is ZERO-MANUAL — the operator
gives ad-account IDs (`META_AD_ACCOUNT_IDS`), and the app pulls everything else
from the Meta Marketing API: identity (name / currency / `account_status`),
the tenant structure, campaigns, ad sets, ads, creatives, daily spend.

**Client naming rule (per the PO decision of 10-30):** a client is named
after its ad-account owner. So each new account auto-creates one client
`cl_<slugified-account-name>` (e.g. "CardGenius 2" → `cl_cardgenius-2`).
Accounts of one business can later be merged under one client via a
documented merge — **not done now** (today the mapping is provisional 1:1;
the existing G1 mapping `act_4749960348632164 → cl_upcurvv` is NEVER
re-parented).

**Onboarding pipeline (enforced in `src/lib/meta/pull.ts`):**
1. `fetchAccountIdentity(ref)` — read name/currency/status from the API
   (zero manual entry). A 401/403 throws a structured `MetaAccessError`
   carrying Meta's permission name.
2. `resolveOrCreateClientForAccount(ref, …)` — idempotent tenant provisioning:
   existing link row → reuse its client (never re-parent); otherwise create
   `cl_<slug>` + link row. Slug collisions across distinct accounts get a
   ref-tail suffix.
3. `onboardAccounts(refs, token)` — the orchestrator: read identity →
   provision → full `pullAdAccount` per account. One account's 403 is
   isolated (recorded with the exact Meta error + permission, `blocked[]`)
   and the others continue. A BLOCKED account is NEVER reported as
   "onboarded" (the 0-fake-success rule).

**Scheduler** (`src/jobs/pull-scheduler.ts`): `runDuePulls` now (a) pulls
every DB-known (client, adAccount) pair through the fixed mapping, and
(b) onboards any `META_AD_ACCOUNT_IDS` entry that has no link row yet.
Per-account failures are isolated and surfaced with `permission`/`status`
fields so a `BLOCKED: needs <permission>` can be recorded exactly.

**Idempotency + no double-count (found + fixed this ticket):** Meta's
no-range 30-day rollup stamps `day = date_stop`, which ADVANCES each pull.
The `(adMetaId, day)` upsert key therefore STACKED a second overlapping
window on re-pull (G1 grew ₹51,480.77 → ₹115,887.55 = two windows).
`upsertPulled` now does a **SNAPSHOT REPLACE**: it deletes the account's
previous spend snapshot before writing the new one. A re-pull is a no-op on
row counts and never duplicates spend. The pull only reaches the delete
after every API call succeeded, so a failed re-pull can never wipe a good
snapshot. Proven by running the full onboarding twice — counts unchanged.

**Filters:** the `?adAccount=` + Topbar selector stays DB-driven
(`/api/session.adAccounts` lists every accessible account); the dashboard
shows per-account spend / campaigns / ads / leads (0 until G3/G4 traffic —
honest empty state).

**Scope rule:** the 6 new accounts are G1-gate-FREE — no per-account spend
reconciliation week yet (that's G9). This ticket's gate: entities + spend
pulled, reports render, filters work, idempotent, G1 non-regression.

**Live result (2026-11-02, [REVIEW] commit):** all 7 `META_AD_ACCOUNT_IDS`
accessible → 7/7 onboarded, zero `BLOCKED` rows (the token reaches every
account; no permission grants needed). Spot-check vs a *fresh* live `/insights`
read is a same-rolling-window comparison: the G1 account (act_…2164) is exact
**0.000%**; the high-volume accounts show a small Δ **only** when the stored
snapshot's `date_stop` is a few days behind the live 30-day window — re-pulling
advances `date_stop` and the Δ collapses back to 0.000% (verified live 2026-11-02:
Piyush/CardGenius/G1 all 0.000% after the window advanced; residual 1.4–4.0% on the
rows whose `date_stop` had not yet advanced = window lag, not a data error). G1
total is now ₹64,406.78 — a live-window growth (the 30-day
rollup advanced), kept a single window by the SNAPSHOT-REPLACE, still mapped to
`cl_upcurvv`. One AED account ("The Job Workshop") stores native AED with
`inrSpend=0` because the live FX fetch was sandbox-blocked — spec 5.7
backfill, not a fake; making FX real on-machine is Dashboard-V2 §4.

## D-05 — Dashboard V2: All-default view + 10-min autopull + real FX + dense dashboard (2026-11-02)

PO decision 2026-11-02. One decision, four coupled pieces — recorded together
because they ship as one [REVIEW]:

**1. All-clients / All-accounts default (§1).** Every filter + report screen
now defaults to the AGGREGATE view: `?client=` absent or `all` → the whole
visible client set; `?adAccount=` absent → all ad accounts. `resolveClientSet`
(`api-utils`) resolves the set; the dense dashboard (`dashboardAll`) and every
spend-family report (`/api/reports`) aggregate across it — sums for the
additive figures, recomputed rates for cost-per/ROI/ROAS (never sum rates).
Per-client / per-account drill-down is unchanged (a specific `?client=` or
`?adAccount=` scopes to it). Both selectors stay DB-driven — adding account #8
in `.env` makes it appear with zero UI change.

**2. 10-minute fast tick + single-writer lock (§3).** A new `runFastTick()`
refreshes the day's data every 10 min (`pnpm pull:fast`, or the resident
`startFastLoop()`); it re-tries the FX fetch + backfill in the same tick.
Discipline from the idempotency incident: **one pull process at a time** —
`acquirePullLock` (a cross-process file lock, `src/jobs/pull-lock.ts`) makes a
running tick SKIP, never parallelize. A 30-min TTL so a dead holder can't
wedge the pipeline. Lock test included (`test/pull-lock.test.ts`). The 3-hourly
entity tick is folded into the 10-min cadence (recorded call, PO allowed either).

**3. Real multi-source FX + backfill (§4).** `fetchLiveFxRate` tries
`open.er-api.com → frankfurter.dev → exchangerate.host` (each env-overridable,
source recorded on the FxRate row). If all three are unreachable it returns the
exact three error strings — **never a hardcoded rate**. `backfillMissingInr`
re-converts the stored native-only rows (`inrRate=0`) once a rate lands. LIVE
on this machine: AED→INR fetched at **25.849976** (source #1), the "The Job
Workshop" AED account backfilled to **₹384,113.82** INR. (Also fixed a real
`.env` bug: `FX_API_BASE` had a stray inline comment + embedded quotes that
were silently breaking source #1's URL — that was the honest root cause of the
earlier "FX blocked" state.)

**4. Dense dashboard + 60 s auto-refresh (§2/§3b).** The dashboard's default
render is now information-dense off the G1 pulls: aggregate KPI row (per-
currency + INR), 7 per-account cards (last-pulled + spot-check Δ), daily
spend chart, top campaigns, top ads (thumbnail), CAPI send-status strip
(honest 0s until G8), and a sync/FX strip with the "Data as of" stamp. The
client polls `/api/session` every 60 s → server-component refresh (no Meta
calls from the browser). A 0 in the leads-family is labelled
"AWAITING LIVE TRAFFIC (G3/G4)" — honest, not a fake.

**Scope rule:** nothing here deletes a real pull row; seed stays tenancy-only
(D-02 stands). Money display + scheduler paths → [REVIEW].

## D-06 — G4 webhooks per client: host-agnostic routing + per-client signature secret (2026-11-03)

The G4 gate: one inbound webhook URL per client per platform
(`POST /api/webhooks/<platform>?client=<clientId>`) across all 7 D-04 clients,
with the signature/secret verified per client. The route was already
host-agnostic (client via `?client=`, platform via path); G4 makes that **real
and reconciled for every (client × platform) combo**, and adds the per-client
signature secret that the D-05 closeout flagged as the missing wiring step.

**Routing reconciliation (work 1).** `POST /api/webhooks/<platform>?client=<id>`
now proven across **7 clients × 5 G4 payment platforms = 35 routes, 35/35
accepted** (a locally-replayed, correctly-signed provider-shaped event through
the real HTTP route — `scripts/g4-replay.ts`, re-runnable). Each platform's
adapter `verify` ran against the client's `webhookSecret`: Razorpay
(`x-razorpay-signature` HMAC over the raw body), Cashfree
(`cf-signature` HMAC over `${cf-timestamp}:${body}`), Cosmofeed/TagMango/
FlexiFunnels (shared `x-webhook-secret`). A **bad signature 502s** (reject),
not a fake accept. Meta's `hub.challenge` handshake was verified **per client
(7/7 echo the challenge; a wrong token 403s)**.

**Per-client signature secret (the G4 wiring step).** G4 provisions each client
with its own `Client.webhookSecret` (the value the adapter verifies against).
`.env` is NOT the home for it — it lives on the Client row (per-client, per the
D-05 closeout + spec 10). The harness provisions all 7 (values never printed).
No gateway API keys exist in `.env`, so **real provider-side traffic is
BLOCKED** for the 5 G4 platforms (recorded with exact reason per platform,
never faked) — the replay proves the app-side routing/verify/ingest is ready;
only the provider→our-inbound hop awaits a real gateway webhook.

**Bug found + fixed by the G4 replay (the 12/35 that would otherwise 502).**
`OutboundEvent.eventId` is `@unique` and was stored as `dedupKey.slice(0,64)`.
Two CAPI Purchase events for the **same lead across different gateways** share
a `Purchase:<client>:<phone>:<txn…>` prefix, so their 64-char truncations
collided on the `@unique eventId` column → the second `create` 502'd. The send
path keys on `dedupKey` (already `@unique`), so `eventId` is a redundant
idempotency mirror. **Fix (`src/lib/ingest.ts`): store the full, already-unique
`dedupKey` as `eventId` — no truncation.** Regression test
`test/ingest.test.ts` "one lead paying through two gateways …" locks it (both
events land, distinct dedup + event ids). 127/127 tests, build exit 0.

**Dashboard flip (work 3).** A full-funnel replay (Meta lead → registered →
webinar_joined → call_booked → a paid gateway) under a client flips the
leads-family KPIs from 0 ("AWAITING LIVE TRAFFIC (G3/G4)") to live counts. The
flip is real DB reads at request time — the source is stated honestly as
locally-replayed events, not live provider traffic.

**Scope rule:** host-agnostic (the dead quick-tunnel host is a G10 concern, not
G4's — the route works on any host). No G1/D-04 pull row is touched; G4 writes
only ingest rows. Webhook path + CAPI + per-client permission → [REVIEW].


## Pre-step note — G2 Meta Instant Forms = final deferred (PO decision 2026-11-03)

G2 (Meta Instant Forms: `adapters/meta.ts` `meta_form_lead` + the `hub.challenge`
handshake + `/act_…/leadgen_leads`) is **finally deferred, not just skipped**:
the PO confirmed 2026-11-03 that Meta Instant Forms will not be on the
go-live path. The code stays dormant + green (its tests untouched); the
`/act_…/leadgen_leads` 2500-on-probe note stands (LeadGen hangs off a Page,
not an ad account; no Page is wired). No re-gating; if G2 is ever scheduled,
re-open from `GOLIVE_STATUS.md` row "Instant Forms".

## D-07 — G8 CAPI LIVE: per-client Meta pixel (Data Source) mapping (2026-11-03)

The G8 gate (spec 5.8 + Phase-3 acceptance **EMQ>=7 on Purchase**): CAPI events
POST to a client's Meta **pixel / Data Source** — *not* its ad-account id. The
PO supplied the pixel ids keyed by ad-account *names*; reconciled to the 7
onboarded client slugs (live Meta display-name + DB `AdAccount` metadata
cross-checked 2026-11-03; the two Abhishek slugs are **distinct ad accounts**
in the DB, `act_500594992542527` vs `act_1042839737275035`, so the PO's one
shared pixel id for both names is legitimate).

**The mapping** (values live ONLY in `.env` as `META_PIXEL_ID_<CLIENTID-UPPER>`;
key names documented in `.env.example`, reader is `src/lib/meta/pixel-map.ts`):

| PO ad-account name | pixel id | client slug | `.env` key |
|---|---|---|---|
| FML X UPCURVV | 4438125733120237 | `cl_upcurvv` | `META_PIXEL_ID_CL_UPCURVV` |
| the job work shop (FML & The Job Workshop — **default**) | 1336763808671896 | `cl_the-job-workshop-ad-account` | `…_CL_THE_JOB_WORKSHOP_AD_ACCOUNT` |
| the job work shop (Kajabi Landing — **unused-pending-decision**) | 1753137982216053 | same | `…_ALT` (recorded, not wired) |
| FML X Swaraj | 28395623206787014 | `cl_cardgenius-2` | `META_PIXEL_ID_CL_CARDGENIUS_2` |
| FML x Cracckify | 1730094938074293 | `cl_fml-new` | `META_PIXEL_ID_CL_FML_NEW` |
| FML - Abhishek Pal **and** Abhishek Pal - FML (PO wrote the same id for both) | 1020140539575139 | `cl_abhishek-pal-fml` | `META_PIXEL_ID_CL_ABHISHEK_PAL_FML` |
| FML FOR ABHISHEK 2 | 501477182468565 | `cl_fml-x-abhishek-pal` | `META_PIXEL_ID_CL_FML_X_ABHISHEK_PAL` (+ `…_ALT` = the shared `1020140539575139`) |
| — no pixel supplied — | — | `cl_piyush-ahuja` | *none — stays in simulate mode (not a bug; the "lacks a pixel" row in GOLIVE_STATUS)* |

**Send-mode flip (`src/lib/meta/capi.ts` `sendQueue`):** LIVE = a real
Conversions API POST only when BOTH `META_ACCESS_TOKEN` **and** the client's
pixel are present; otherwise SIMULATE (mark sent locally, `simulated=true`, no
network — never a canned live-success). A Meta 4xx/403 = **BLOCKED with the
exact error string** on the row (retried on the next queue run), never a fake
accept. Meta's own **Event Match Quality** is read back per event
(`event_hub_log_view[].event_match_quality`), persisted verbatim
(`OutboundEvent.metaEmq` + `emqFromMeta` true only when Meta reported a usable
number — never mixed with the local heuristic, which is surfaced separately as
"est"), and surfaced on the dashboard CAPI strip (**live vs simulated split**,
Meta-reported avg Purchase EMQ — the G8 acceptance number). The frozen wire
`event_id` = `sha256(dedupKey).slice(0,40)` derived from the row's *stored*
`dedupKey`, so a crash-and-retry re-POSTs the same event_id and Meta dedups —
the "never send twice" rule holds across retries.

**Proof:** `scripts/g8-replay.ts` (`pnpm capi:replay`) pushes ONE synthetic
Conversions API event for a pixel-bearing client through the real send
primitive, clearly labelled **REPLAYED — NOT LIVE TRAFFIC**, capturing Meta
HTTP status + returned event id + Meta's reported EMQ (`.g8-evidence.txt`,
gitignored). **Result 2026-11-04:** the replay returned **Meta HTTP 200**
(fbtrace_id `AoRi_ZmEpa895gB22GnWzRW`) after two wire-shape fixes — Meta 400
subcode `2804019` (event_name required) → standard-name map, and subcode
`2804039` ("action source invalid … such as 'website'") → `action_source`
flipped `system`→`browser`→**`website`** with `event_source_url` set, because
web-originated events require a WEB source. Meta's 200 ack came back **without**
a hub-log `event_id` or EMQ for this synthetic (no G3-matched browser-pixel
traffic yet), so `EMQ≥7 on Purchase` stays gated on real G3 live traffic — not
claimed here. Add-ons: "Meta vs Track" report wiring = **AWAITING G3 live
traffic** (never faked); weekly Monday 9AM IST summary + PDF scheduler =
recorded stub, full PDF is G9/G11.

**Scope rule:** CAPI = money + Meta-gated → **[REVIEW]** commit; PO reviews
before the task is marked done. No pull row is touched; pixels/tokens stay in
`.env` only.

## D-08 — Meta data expansion + date-range filters: API capability matrix (2026-11-05)

**Phase-1 honest probe** (`scripts/meta-probe.ts`, `pnpm meta:probe` — read-only,
one account first: `cl_upcurvv` → `act_4749960348632164`, v23.0; raw findings in
`.meta-probe-findings.txt`, gitignored; **a 400 is a finding, not a failure**):

| area | probe | Meta HTTP | result |
|---|---|---|---|
| (a) account | `GET /act_…?fields=balance,name,currency` | **200** | `balance="218661"` (INR) — G1 never pulled it; **Balance is real** |
| (b) insights | `time_preset` ∈ {yesterday, last_7d, last_30d, last_month, last_year} | 200 | **param IGNORED** — every preset returns the same default 30-day rollup (1 row, `[date_start..date_stop]` ≈ 30d) |
| (b) insights | `date_start`/`date_stop` pairs (7d / 30d / 365d) | 200 | **ignored** — same 30d rollup row back, not the requested window |
| (b) insights | `period=daily` (+ preset) | 200 | **ignored** — `period` is not a valid param on this endpoint/version; no per-day rows |
| (b) insights | `time_range={"since","until"}` | **200 + honored** | the ONE range mechanism that works: `[10-30..11-05]` returned distinct spend (32904.3 vs the 30d 82116.98). G1's 400 was the *empty/malformed* `time_range` ("must be non-empty"); a well-formed one is valid |
| (c) ad + account insights | `fields=lpv`, `fields=clpv`, `fields=lpv,clpv` | **400** `#100 not valid for fields` | **LPV/CLPV do not exist on this API version** → no card, the 400 is recorded (never papered over) |

**Phase-2 build (only what the probe proved):**
- **Per-day storage from presets: SKIPPED** — the conditional "if daily rows
  come back for a preset" is **false** (rows=1, distinctDays=1 for every
  preset/dated call). No per-day Spend rows added; the existing single 30-day
  rollup row per ad stays (fixed point: ad=3808/adSet=1172/spend=3808,
  `fxRate=1` INR intact; WAL journal `f5a641b` stands). `time_range` is
  honored but still returns a *range rollup* (one row per ad), not per-day —
  so it can't feed per-day rows either; recorded here, not built.
- **Balance** (probe (a) passed): `AdAccount.balance` + `balanceAsOf` columns
  (additive `db push`); `pullAdAccount` now fetches `fields=balance`
  **isolated** — a balance 4xx records the exact Meta string (`balanceNote`)
  and never fails the spend pull (the G4 per-account isolation rule); a
  failed fetch never clears the last stored value (card shows "—", not a
  fake 0). Surfaces on the dashboard account cards + the `/meta` card.
- **Dashboard date-range control** (`?range=` + custom `?rFrom/?rTo`):
  Yesterday / 7D / 30D / Last Month / Last Year / Custom. Semantics, per the
  probe: the SPEND family always shows the **stored 30-day rollup** (the only
  per-day data Meta returns — the closest available data), and any range that
  isn't 30d carries the honest label **"30-day rollup only (Meta API limit —
  see DECISIONS D-08)"** — never a sliced/extrapolated number. The LEAD
  family (leads/events/payments, which have real timestamps) is sliced to the
  range. 30d absent-param = byte-identical to pre-D-08 behaviour.
- **LPV/CLPV: NOT built** (probe (c) 400) — no card; the 400 is recorded
  above. **Meta "Leads" is NOT an insights metric on these accounts** (G1
  documented `leads` 400; re-confirmed by the 400-class of (c)): if the PO
  expects a Leads figure, the source is **G2 Instant Forms (deferred)** or
  **G3 live clicks/CAPI Lead events** — recorded here, never faked from
  insights.

**Tunnel host note (host-agnostic rule):** the current quick-tunnel is
`https://vegas-legacy-fully-presenting.trycloudflare.com` → `:3000`
(re-verified live 2026-11-05; the prior `naval-look-noble-sampling` + the
2026-10-30 `oak-alpha-rewards-workstation` subdomains are DEAD — HTTP 000).
Quick-tunnel subdomains change on every cloudflared restart, so all webhook /
ingest / xt.js host references stay **host-agnostic** in code + docs; the
live URL is the current value only. **G10 later swaps this for a stable Vercel
domain** — keep it that way.

**Verification:** `pnpm typecheck` 0 · `pnpm test` **152/152** (was 138; +14 D-08:
range semantics ×5, dashboardAll range-slice ×3, balance persistence ×3,
probe-table regressions ×3) · `pnpm build` 0 · live smoke: `/?range=yesterday|7d|last_year|custom`
all 200 with the rollup label; `/meta` balance card ("— (not pulled)" until
the next real pull). No pull row touched; `.env`/`dev.db`/scratch never
committed.

## D-09 — close the data gaps before live traffic: bulk FX backfill + balance population + G3 snippet (2026-11-05)

**FX backfill gap — HONEST FINDING (the ticket's premise was checked against
the data first, and it did NOT hold):** the live DB showed 3,212 of 3,808
Spend rows with `inrSpend=0`, flagged as "INR-normalised total understated".
A read-only diagnostic (`scripts/fx-diag.mjs` → `.fx-diag.json`, gitignored)
proved all 3,212 zero-rows are **zero-spend placeholders** Meta writes for
ads that had no spend in the pull window (`spend=0` on every one of them;
`moneyGap = 0` rows with `spend>0` and `inrSpend=0`), and a per-row integrity
check found **0 violations** of `inrSpend == round(spend × inrRate, 2)`.
The AED account's positive-spend money was already normalised at the stored
per-day rate (₹14,859.85 AED → ₹384,126.75 INR at 25.849976, matching the
D-05 figure); the recomputed "correct" INR total differed from the stored
total by **₹0.02 (rounding)**, i.e. **no material under-statement**.

**What was still built (the ticket's rule 1, and the durable safety net):**
- `backfillInrZeroRows()` (src/lib/fx-store.ts) — bulk backfill over EVERY
  `inrSpend=0` row: INR rows stamp the 1:1 identity rate (`inrSpend := spend`);
  non-INR rows convert at the per-day stored FxRate, else the currency's most
  recent stored rate, else a live multi-source fetch (persisted on success);
  a currency with no stored rate + all three FX sources unreachable →
  **BLOCKED with the exact per-source error strings**, rows left untouched
  (never a fake rate). Idempotent (re-run = 0 updates); **never deletes
  rows** (update/upsert only).
- `pnpm fx:backfill` (scripts/fx-backfill.ts) — one-time run with the
  idempotency proof built in (run-1 + re-run); evidence → `.fx-evidence.txt`
  (gitignored).
- **Wired into the 10-min fast tick** (`runFastTick` now returns `inrZero`):
  the safety net runs on every tick, so a future pull that lands a native-only
  AED row (rate 0) is re-converted automatically within ~10 min.

**Proof (before/after, 2026-11-05):** zero-row count 3,212 → **0 un-stamped**
(`inrSpend=0 AND inrRate=0`); INR total **3,219,655.33 → 3,219,655.33
(Δ 0.00)** — the backfill STAMPED the 3,212 zero-spend rows (rate consistency,
value unchanged by design), it did not fabricate value; re-run byte-identical
(0 updates). Fixed point untouched: ad=3808 / adSet=1172 / spend=3808; WAL
journal intact. The "INR total was understated by ₹X" claim is **explicitly
not made** — the data showed it was not understated (0.02 paise rounding).

**Balance pull (item 2):** `pnpm pull:once` now populates
`AdAccount.balance` on every successful account pull (the D-08 fetch path).
All 7 accounts return a balance on the read-only `pnpm balance:check`
(`scripts/balance-check.ts`, exact per-account 200/error, no DB writes):
Upcurvv-FML **₹283,383**, Abhishek Pal **₹2,070,383**, FML New
**₹692,084**, FML X Abhishek Pal **₹615,668**, CardGenius 2 **₹350,054**, The
Job Workshop **AED 28,252** (native AED, shown in account currency — not
faked into INR), Piyush Ahuja **₹0** (a legitimate zero balance, distinct
from "— = not pulled yet"). Meta's `balance` is a moving "bill amount due"
— the stored value is Meta's figure at pull time (07:03–07:05 IST, 2026-11-05),
never forced to D-08's earlier probe snapshot (218,661 for Upcurvv-FML).
**Fixed-point disclosure:** the D-09 pull advanced Meta's live ad tree —
ad 3808→**3818** / adSet 1172→**1177** / spend 3808→**3818** (live-tree
growth since the October snapshot, ADDITIVE — no pull row deleted; the
backfill itself is update-only and re-run byte-identical). The account cards
+ `/meta` now show the real Meta balance for pulled accounts, not "—".

**G3 snippet regeneration (item 3):** the xt.js paste-ready snippet in
GOLIVE_STATUS.md was refreshed to the CURRENT live tunnel
`https://vegas-legacy-fully-presenting.trycloudflare.com` (re-verified
HTTP 200 end-to-end 2026-11-05) with `data-client="cl_upcurvv"`. The prior
`oak-…`/`naval-…` subdomains are DEAD (000). Host stays host-agnostic in
code/docs (G10 swaps to the Vercel domain). PO action to make G3 live
traffic + the EMQ≥7 proof happen: **paste the snippet on
join.upcurvv.com/cll, then ~20 real Meta ad clicks.**

**Verification:** `pnpm typecheck` 0 · `pnpm test` **154/154** (+2 D-09
backfill tests: idempotent recover + BLOCKED-exact-errors) · `pnpm build` 0 · live
check: `/` + `/meta` + `/?range=yesterday` + `/xt.js` all 200 · backfill
before/after + re-run evidence above · `pull:once` balance evidence
(read-only DB reads, above). No pull row deleted; `.env`/`dev.db`/scratch
never committed.

## D-10 — client exception fix + ad-set metrics + live range fetch (2026-11-05)

**Re-probe first (committed matrix, redacted):** `pnpm range:probe`
(`scripts/range-probe.ts`, read-only, token redacted; raw findings
`.d10-range-probe.txt`, gitignored). Confirmed against D-08:

| param (v23.0, act_…2164) | HTTP | rows | spend | verdict |
|---|---|---|---|---|
| `time_range` 1d (yesterday) | 200 | 1 | 6,624 | **HONORED** — distinct from 30d |
| `time_range` 7d | 200 | 1 | 34,379.17 | **HONORED** — distinct from 30d |
| `time_range` 30d | 200 | 1 | 82,116.98 | the native rollup |
| `time_range` 365d / 730d | 200 | 1 | 82,116.98 | **CLAMPED** to the 30d value |
| `period=day` + any range | 200 | 1 | (range rollup) | **IGNORED** — still 1 row |
| `time_range` empty / since>until | 400 | — | — | BLOCKED: exact #100 strings |
| ad-level `period=day` + 7d | 200 | 1 | 0.95 | also a rollup, not per-day |

Key conclusion (honest, not guessed): Meta serves a **single range rollup** —
`time_range` is honored as a window filter, but `period=day` is ignored so
**no per-day rows exist to fetch**. Only **yesterday** and **7d** are
distinctly servable (365/730d clamp to the 30d value; last_month/last_year
keep the stored-rollup label, never a faked year).

**Item 1 — client-side exception: reproduce-first, then the real root cause.**
The prime suspect (`RangePicker` calling `useSearchParams` without a
`<Suspense>` boundary → the "should be wrapped in a suspense boundary"
invariant on client-side navigation) is **fixed canonically regardless**:
`RangePickerInner`/`TopbarInner` are wrapped by an exported
`<Suspense>`-wrapping `RangePicker`/`Topbar` (call-site-agnostic; the
`export function` is the wrapper, the `useSearchParams` core is inside).
A headless-Chrome/CDP sentinel repro (`scripts/repro-rangepicker.mjs`,
sentinel + control self-test) on a **clean prod build** showed **0 console
errors** on load + every RangePicker selection — so on the current build
the exception did not reproduce. The real recurring breakage was the
**corrupted `.next` pattern**: a stray `next dev` running next to prod
`next start`, both writing the shared `.next` (dev-cache
`client-development-fallback` chunk → `550.js` + `routes-manifest.json`
ENOENT). Standing rule: **never run `next dev` next to prod**; wiped
`.next` + clean build + `next start` is the fix. **Auto-respawner verdict:
NO config-level respawner found** (no nodemon/watchman/scheduled-task/dev
entry in `.claude/launch.json` — which is now `prod-attach` (url-only), so
it cannot launch dev). The recurring dev chains came from a **manual user
terminal tab** running `pnpm dev`; that tab is user-owned and cannot be
closed from here — flagged for the report.

**Item 2 — ad-set metrics + client scoping.** `adSetPerformance()`
(`src/lib/reports.ts`) builds the per-ad-set table (name, campaign, spend
native + INR, impressions, reach, clicks, CPM = spendInr/impressions×1000,
CPC = spendInr/clicks, ROAS via `aggregateAttribution` where sales exist)
from **stored Spend/AdSet rows ONLY** (never a live call, never an
estimate). **LPV/CLPV are NOT columns** — `LPV_CLPV_NOTE` says
"LPV/CLPV not returned by Meta v23.0 on these accounts (400 on
lpv/clpv fields — D-08/D-10 probe); not shown; cost/LPV is not
guessed." Shown on the dashboard + a `/reports` `ad_set` view.
**Client-scoping bug found + fixed** (`src/lib/dashboard.ts`): the
active-entity KPI counts compared `adAccountId IN clientIds` (a cuid vs a
`cl_…` id — always 0) and creatives scanned ALL clients; now
`activeAdIds` = the client's ACTIVE ad metaIds, and every count is
`clientId IN clientIds`-scoped. Test (client A selected → **zero** client B
ad sets; reverse direction too).

**Item 3 — live range fetch ("filter apply = API hit"), server-only.**
`resolveLiveRange()` (`src/lib/meta/live-range.ts`): a SERVER-ONLY
on-demand insights fetch for `yesterday`/`7d` (never a Meta call from the
browser; the dashboard server component calls it). **Per-account,
per-day cache** in the additive `LiveRange` table (unique
`adAccountId+rangeKey+day`): same day+range **reuses** the row, no
repeated Meta hit (idempotent — a 2nd call = 0 Meta hits, tested). A
Meta 4xx stores the **EXACT error string** as a BLOCKED row (the UI shows
the note, never an empty grid / fake zero); no token = honest skip
(stored-rollup label). INR-normalised via the stored daily FX rate
(`resolveDayRates`; INR = identity). The 30-day Spend rollup fixed point
is **never written to here** (LiveRange is a separate additive table; no
deletes). UI: yesterday/7d show a live strip "live, HH:MM IST" (fresh
<1h) or "cached" for same-day reuse, + a clamped note if Meta served a
narrower window; unservable ranges (last_month/last_year/custom) keep the
honest "30-day rollup only" label.

**Verification:** `pnpm typecheck` 0 · `pnpm test` **161/161** (14 files;
+7 D-10: Suspense-wrap invariant ×2, client-scoping A-vs-B, ad-set
LPV-absent + CPM/CPC math, live-range cache-idempotency, live-range
BLOCKED-exact-string, no-token-skip) · `pnpm build` 0. No pull row
deleted; `.env`/`dev.db`/`.next`/scratch (all `.d10-*`, `.debug-*`,
`.pre-fix-*` now gitignored) never committed.

## D-11 — CAPI 400 "Object with ID 'pixel'": placeholder guard + numeric-pixel send boundary (2026-11-05)

**Root cause (hunted, not guessed):** the literal word `pixel` was **never
in committed code as a value** — G0 had no live CAPI POST at all
(`postOneCapiEvent` + the `graph.facebook.com/<ver>/<pixel>/events` URL
only exist from G8 `ee7c913`; `git log -S'"pixel"'` touches only G8 + G0).
The 15 failed `OutboundEvent` rows are stamped **2026-11-03** (the G4/G8
replay era) and carry a **stale** Meta 400
`"Unsupported post request. Object with ID 'pixel' does not exist"` — that
400 was persisted to `error` back when the pixel value was still the
placeholder word `pixel` (the `.env` numeric values were entered G8-day,
Nov 4; `git log` proves the route/pixel-map have not changed since).
Those rows were **never re-run** after the fix landed, so the CAPI screen
still displayed the old 400s. All 45 rows had `pixelUsed=null`
(`sendQueue` only records `pixelUsed` on success), and every
`Client.metaPixelId` was null — the literal was not in the DB either.
The real defect: **no guard at the send boundary** — any placeholder
(`"pixel"`, too short, empty) could reach Meta again and 400.

**The fix (send boundary, `src/lib/meta/capi.ts`):**
- `isValidMetaPixelId()` — a pixel must be a **numeric string, 6–20 digits**
  (Meta pixel/dataset-id shape). A type predicate, so a valid id narrows
  to `string` for the live URL.
- `sendQueue`: `!token || !isValidMetaPixelId(pixel)` → **SIMULATE** (local
  mark, no network, `simulated=true`, `pixelUsed=null`, an exact note that
  names the rejected value) — a placeholder is never POSTed, and a
  placeholder is never recorded as "the pixel used".
- `postOneCapiEvent`: a **second, belt-and-suspenders guard** rejects a
  non-numeric pixel with a clear, non-network `ok:false` error (this
  primitive is also called directly by `scripts/g8-replay.ts`).
- **Action-source rule (the live re-run's honest next wall):** Meta
  subcode **2804039** on these pixels rejects the non-web `"system"`
  source ("…such as 'website'") — a "website" source REQUIRES
  `event_source_url`, and a source URL is **never fabricated**.
  `toMetaWireEvent` now omits the web-only `user_data` signals
  (`client_ip_address`/`client_user_agent`) on a non-web source (the
  identity match signals `ph/em/fbc/fbp` are kept). And `sendQueue`
  gates the live POST: **no funnel source URL for the client → stay
  SIMULATED with the exact note**, re-activating automatically once the
  client's default Funnel has a landing URL (`eventSourceUrl` is
  injectable, so the rule is unit-tested both ways). The G4-era rows
  have **zero Funnel rows**, so the live CAPI path for this backlog is
  genuinely not unblocked by data yet — that is stated, not papered over.

**Proof (live re-run, 2026-11-05, `pnpm capi:replay` + `POST /api/capi`
for all 7 clients on the prod build):** the `'pixel'` 400 is **gone** —
pixel-bearing clients reach Meta with the numeric `.env` pixel (the error
changed to the subcode-2804039 action-source 400, which carries a
`fbtrace_id` = Meta accepted the pixel in the URL). `cl_piyush-ahuja`
(no pixel key) → 5/5 simulated, no network. The labelled synthetic
replay on `cl_upcurvv`'s real numeric pixel returned **Meta HTTP 200 +
fbtrace_id `Ab_zLGf_…`** (the wire path is proven end-to-end; the 200
carried no hub-log event_id / EMQ — same honest caveat as G8, the
EMQ≥7 bar stays gated on G3-matched traffic). After the action-source
rule landed, the full backlog re-run left **every row in a terminal,
honest state: sent=44 (simulated, exact notes) · skipped=1 · failed=0**,
and **0 rows still carry the literal `'pixel'` error string**.

**Verification:** `pnpm typecheck` 0 · `pnpm test` **169/169** (14 files;
+8 D-11: isValidMetaPixelId, placeholder→simulate no-network,
boundary-reject, .env-numeric-URL flow-through, settings-placeholder
reject, no-URL→simulate note, URL→live POST, web-signals-kept-on-website)
· `pnpm build` 0 · live re-run above. No pull row touched
(fixed point ad=3818/adSet=1177/spend=3818, WAL intact); `.env`/`dev.db`/
`.next`/scratch (`.d11-*` now gitignored) never committed.

**Unblocking the live path (data, not code):** a valid LIVE CAPI POST
needs (a) the numeric pixel — DONE — and (b) a web source URL: the
client's default Funnel `landingUrls` (or an explicit `eventSourceUrl`).
Next gate: **first Funnel landing URL per client → the 39 simulated
rows flip to live Meta 200s automatically on the next queue run**
(alongside G3 live traffic for the EMQ≥7 proof).

## D-12 — dashboard engagement KPIs + per-client event_source_url for CAPI live (2026-11-05)

**Task 1 — engagement KPIs (stored rollup only, no new Meta calls, no new DB writes).**
The `Spend` rows already carry Meta's rollup engagement fields
(`impressions`/`reach`/`clicks`/`thruPlays` on all 3,818 rows; live totals
27,365,855 / 15,204,026 / 274,812 / 0, verified read-only). The KPI row now
surfaces **Total Impressions · Total Reach · Total Clicks · CTR · CPC** on
the dashboard — All-aggregate AND per-client views (same dense layout,
drill-down re-scopes `clientIds`). Computed ONLY over the same stored Spend
rows the spend KPIs use (same range + client + `?adAccount=` filters;
`spendRows` is already scoped, so per-account drill-down and the D-08 range
control apply automatically):
- `EngagementKpis.cpc = spendInr / clicks` (INR-normalised, 0 when no
  clicks); `ctr = clicks / impressions` (both exact math, unit-tested).
- Impressions/reach/clicks are currency-agnostic (no per-currency split);
  CTR/CPC display as the spend KPIs do (INR).
- Range semantics: 30d (native) = the stored 30-day rollup; yesterday/7d
  keep the D-08/D-10 rollup-label behaviour (the stored rows ARE the
  servable data; unservable ranges show the "30-day rollup only" label).
- **LPV/CLPV / cost-per-LPV: NOT added.** D-08 probe proved Meta v23.0 400s
  `lpv`/`clpv` on these accounts → an honest footnote renders below the KPI
  row: "LPV/CLPV not available on this Meta API version (v23.0 returns 400
  on the lpv/clpv fields — D-08 probe). Not shown; no cost/LPV is
  guessed." A test asserts no `lpv/clpv/costPerLpv` field exists anywhere
  on the KPIs and the footnote renders.

**Task 2 — event_source_url (D-11's blocker) = .env config, NOT Funnel rows.**
D-11 proved the live CAPI path needs a web source URL (Meta subcode 2804039
rejects the `"system"` fallback; a `"website"` source requires
`event_source_url`), and no client had a Funnel row (D-02 kept Funnel rows
out on purpose — still stands). PO supplied 6 landing URLs (the known set;
`cl_piyush-ahuja` has none and stays simulated). **Decision: store them in
`.env` as `META_EVENT_SOURCE_URL_<CLIENTID-UPPER>`** (gitignored, same
value-free pattern as `META_PIXEL_ID_*` — code carries the key names in
`META_EVENT_SOURCE_URL_ENV_KEYS`, values only in `.env`; `.env.example`
documents the key names with empty values). A generic-key fallback
(`META_EVENT_SOURCE_URL_<SLUG>`) means a PO-added client needs no code
change. A value is accepted only when it is a real `http(s)` URL — a
placeholder/non-URL returns null (never POSTed).

`sendQueue` URL resolution is now three tiers (first available wins, all
REAL values, none fabricated): (0) an explicitly injected `eventSourceUrl`
(tests/callers) → (1) D-12 `.env` `META_EVENT_SOURCE_URL_<CLIENT>` → (2)
the client's default Funnel `landingUrls` first valid URL (the D-11 source).
No URL in any tier → the row stays SIMULATED with the exact D-11 note
(never a Meta-invalid POST, never a 400). **D-12 promotion rule:** rows a
D-11 run left `simulated` (capability was missing then) become re-eligible
on the FIRST run where a source URL exists — re-queuing a simulated row is
its FIRST Meta send (`sentToMeta=false`), not a duplicate (the frozen
event_id dedups any repeat at Meta). No URL → nothing is promoted; the rows
stay simulated.

**Proof (live re-run 2026-11-05, all 7 clients through `POST /api/capi`
on the D-12 prod build):** cl_upcurvv **14/14 LIVE** (Meta 200 +
fbtrace_id on each, e.g. `ALZF0WMyy8IdgpxL__LH8Kr`; pixel
`4438125733120237` + `event_source_url https://join.upcurvv.com/cll`) ·
cl_cardgenius-2 / cl_fml-x-abhishek-pal / cl_abhishek-pal-fml /
cl_fml-new / cl_the-job-workshop-ad-account **5/5 LIVE each** ·
**cl_piyush-ahuja stays SIMULATED** (no pixel key + no URL key — the
"still lacks a URL" case, not a bug; its 5 rows carry the exact simulate
note). End state: **39 live + 5 simulated + 1 skipped, 0 failed**.
**EMQ honesty:** the hub-log 200s carry NO `event_match_quality` (0 rows
with a Meta-reported EMQ — `metaEmq=null`, `emqFromMeta=false`); EMQ≥7
stays gated on G3-matched live traffic, NOT claimed here.

**Verification:** `pnpm typecheck` 0 · `pnpm test` **177/177** (15 files;
+8 D-12: engagement All/single-client/ad-account + exact CTR/CPC math,
LPV-absent + footnote-renders, .env-URL verbatim + placeholder-reject,
.env-URL→LIVE POST, D-11→LIVE promotion, no-pixel-stays-simulated) ·
`pnpm build` 0 · live re-run above · dashboard KPI row verified rendering
the live totals (Impressions 2,73,65,855 · Reach 1,52,04,026 · Clicks
2,74,812 · CTR 1.0% · CPC ₹12) in All + per-client views. No pull row
touched (fixed point ad=3818/adSet=1177/spend=3818, WAL intact); URLs
live only in `.env` (never committed); `.d12-*` scratch gitignored.

## G3 prep — live-traffic-ready + measurable across all 7 clients (2026-11-06)

**Status: all-client snippets ready + ad-URL audit done + measurement
script ready; AWAITING PO paste + live clicks.** No live numbers are
claimed — 0 + "AWAITING LIVE TRAFFIC" is the correct state until real
clicks land (D-03 honesty rule; G2 Instant Forms stays FINAL-deferred, so
the doc's Phase-1 instant-form gate is dropped from the G3 checklist —
source is xt.js clicks / G4, not `meta_form_lead`).

**Host (re-verified at session start):** the ticket's named host
`vegas-legacy-fully-presenting` is DEAD (000) — quick-tunnel subdomains
rotate every cloudflared restart. The running instance minted
`docs-reserve-inside-parking.trycloudflare.com` (`/` 200 + `/xt.js` 200,
5,078 B, byte-identical to `public/xt.js`). GOLIVE's snippet table +
Public-tunnel row now point at it; the dead-host record is kept.

**Task 1 — per-client paste-ready snippets (GOLIVE_STATUS.md):** the
single upcurvv-only block is replaced by a 7-client table: 5 solo pages
(cl_upcurvv / cl_cardgenius-2 / cl_fml-new / cl_the-job-workshop-ad-account
+ their PO-supplied URLs) + the **shared page** `join.affluentindianshub.com/
vpaxdvju` (abhishek-pal-fml + fml-x-abhishek-pal, PO-confirmed shared) +
`cl_piyush-ahuja` = "no landing page supplied" (honest, not a gap).
**Shared-page ambiguity resolution:** one `<script>` carries only ONE
`data-client`, so the shared page's snippet must NOT silently pick one —
it needs a client query/hint (or the PO splits the page) that resolves to
exactly one of the two before the tag is emitted; until decided, that page
gets NO block (E/F are conditional on the resolution).

**Task 2 — ad-URL dynamic-params audit (all 7 stored AdAccount rows):**
`node scripts/audit-ad-urls.mjs` (extended from `META_AD_ACCOUNT_IDS` to
every `AdAccount` row; read-only; token never printed). Verdict 2026-11-06:
**all 7 accounts = UNAUDITABLE** — the G1 pull token reads ad rows but
NOT their creative destination links (`creative{object_story_spec}`
resolves id-only; 0 of 3,818 scanned links readable: upcurvv 60 ·
piyush 357 · cardgenius-2 15 · fml-x-abhishek-pal 1,572 ·
abhishek-pal-fml 1,273 · fml-new 232 · the-job-workshop 331). This is
neither a "≥95% by construction" PASS nor a confirmed "no URLs" — the PO
supplies the ad destination links (or a token with creative-content read)
and the audit re-classifies. The fix is **Meta-side (Ads Manager)**; the
audit only reports which ad ids to change.

**Task 3 — G3 measurement (`pnpm g3:measure`, read-only):** per-client
ad_id/UTM carry rate on landing-page Touchpoints (+ Leads owning one) and
the EMQ≥7 proof status (Meta-reported `event_match_quality` on Purchase
only). The ≥95% gate is MET only on ≥20 live clicks; below that (or 0) it
is "AWAITING LIVE TRAFFIC". Current measure (2026-11-06): cl_upcurvv
3/3 carry (all 3 are **legacy seed** `meta_form_lead` rows, `adRefId=null`
— not live clicks) → <20 → AWAITING; the other 6 clients 0 clicks →
AWAITING; **EMQ≥7 = no Meta-reported EMQ yet → AWAITING (not claimed)**.
Re-run after the PO's clicks + a CAPI queue run.

**Verification:** `pnpm build` 0 · all three read-only scripts run clean
(audit `node scripts/audit-ad-urls.mjs` rc=0 + per-account verdicts;
`pnpm g3:measure` rc=0 all-AWAITING; snippet host-check via curl 200 +
5,078 B). Pull rows untouched (ad=3818/adSet=1177/spend=3818,
G1=cl_upcurvv); WAL intact; token/pixels/URLs stay in `.env` (never in
chat or a commit); `.g3-*` scratch gitignored; no `next dev` next to
prod.

**PO manual actions (code can't do these):** (1) paste each client's
snippet into that client's landing-page `<head>`; (2) fix the Meta ad URLs
(audit above + the live Ads Manager) to carry `{{campaign.id}}`/
`{{adset.id}}`/`{{ad.id}}` or UTM; (3) drive ~20 real Meta ad clicks;
(4) re-run `pnpm g3:measure` + the CAPI queue — the 95% gate + EMQ≥7
numbers become real. **Next gate = G3 live clicks → real EMQ≥7 + 95% gate,
then G4 real-provider / G5 / G9.**

## G3 live-traffic close-out — 95% gate + EMQ≥7: evidence state, PO actions (2026-11-06)

**Status: pre-click AWAITING LIVE TRAFFIC — measured, not claimed.** No live
clicks have landed yet, so the 95% ad_id/UTM gate and the EMQ≥7-on-Purchase
proof are both **AWAITING (0 live clicks)** — a 0 is the correct state,
never faked. This ticket captured the committed evidence and the PO action
list; it did NOT invent results.

**(a) Ad-URL gate — resolved to its true state (carry-forward (a)):**
- `node scripts/audit-ad-urls.mjs` (all 7 stored AdAccount rows, read-only)
  re-run 2026-11-06: **5 accounts UNAUDITABLE** (upcurvv 60 ·
  cl_piyush-ahuja 357 · cl_cardgenius-2 15 · cl_fml-new 232 ·
  cl_the-job-workshop 331 · cl_abhishek-pal-fml 600 ads read, 0 readable
  destination links in all — the G1 token reads ad rows but NOT creative
  link content), **1 account transient** (cl_fml-x-abhishek-pal hit Meta's
  per-account rate limit mid-audit → 0 read, re-runs after cooldown),
  **1 PO-covered** (cl_upcurvv: the G3-prep run read all 60 of its ads
  unscored, but the PO's own declared template in `G3_INPUTS.md` —
  `join.upcurvv.com/cll?campaign_id={{campaign.id}}&adset_id={{adset.id}}&
  ad_id={{ad.id}}` — is exactly the shape xt.js's extractor reads;
  `node scripts/audit-g3-link.mjs "<that template>"` = PASSES by
  construction, recorded as evidence).
- Fields probe (read-only, token never printed): even the account-level
  `adcreatives` read returns `link=null` + empty `object_story_spec`
  attachments for this token; the ads-level `creative{link}` spelling is a
  `#100` invalid field. So the link-content gap is a **token
  capability**, not a token-config bug.
- Resolution path (the PO's choice — this ticket does NOT pick one
  silently): **Option 1** the PO reads each account's ad destination URLs
  in Ads Manager and reports which lack the template/UTM params (the
  Meta-side fix is PO-manual; we RECORD the ad ids needing fixing).
  **Option 2** the PO grants a token with creative-content
  (`ads_read`+creative link) read; then `node scripts/audit-ad-urls.mjs`
  re-classifies every account to a real PASS / N-ads-to-fix list. Until
  evidence lands, the verdict stays **UNAUDITABLE** (not a PASS, not a
  fake "no URLs").

**(b) Shared page — DECISION RECORDED, unresolved (carry-forward (b)):**
`join.affluentindianshub.com/vpaxdvju` serves BOTH `cl_abhishek-pal-fml`
and `cl_fml-x-abhishek-pal` (PO-confirmed shared). One `<script>` carries
one `data-client`, so the G3-prep rule stands: that page gets NO snippet
until the PO either (1) adds a client hint the page keys on (query/route
that resolves to exactly one of the two) or (2) splits the page. That is
a **PO decision to record, not a code choice** — the GO L I V E snippet
table keeps both conditional blocks (E/F) and states the rule.

**(c) cl_piyush-ahuja — OUT OF G3 live-traffic scope (carry-forward (c)):**
no landing page supplied → its snippet row is "no landing page supplied"
(honest, not a gap); G3 clicks will not produce traffic for it. Its CAPI
side is separate (no pixel key + no URL key → simulated, D-11/D-12).

**G2 still FINAL-deferred (PO decision 2026-11-03, `0c9ad59`):** Instant
Forms stay out of the G3 checklist — the Phase-1 "instant-form lead"
sub-gate is dropped; G3 live traffic is xt.js clicks / G4, never
`meta_form_lead`.

**Pre-click baseline (committed 2026-11-06, `pnpm g3:measure`):**
cl_upcurvv 3/3 carry (all 3 = legacy seed `meta_form_lead` rows,
`adRefId=null`, NOT live clicks) → `<20` → AWAITING; the other 6 clients
= 0 live clicks → AWAITING; **EMQ≥7 on Purchase: no Meta-reported
`event_match_quality` on any Purchase → AWAITING (not claimed)**.
Re-run after the PO's clicks + a CAPI queue run.

**Host re-verify:** `docs-reserve-inside-parking.trycloudflare.com`
(`/` + `/xt.js` 200, 5,078 B, byte-identical to `public/xt.js`) — the
recorded G3-prep host was still live (no cloudflared rotation this
session); `vegas-…`/`oak-…`/`naval-…` remain dead (000).

**PO manual actions (code can't do these):** (1) paste each client's
snippet into that landing page's `<head>` (resolve the shared-page hint /
page-split for the abhishek page first); (2) resolve the ad-URL gate via
(a)'s Option 1 (Ads-Manager URL report → we record the fix list) or
Option 2 (upgraded token → re-run the audit); (3) drive ~20 real Meta ad
clicks; (4) re-run `pnpm g3:measure` (the 95% gate becomes real) and the
CAPI queue (Purchase events hit Meta → read the Meta-reported
`event_match_quality`; **EMQ≥7 is proven ONLY by a Meta-reported value — a
hub-log 200 without EMQ is not a pass**).

**If the live clicks produce the first REAL Purchase→CAPI→EMQ≥7 proof:**
that flip (marking CAPI/EMQ live in a money-gated way) is a SEPARATE
`[REVIEW]` commit — flagged, not forced into this measurement commit.
**Next gate = real G3 clicks → 95% + EMQ≥7; then G4 real-provider / G5 /
G9.**

## D-13 — Webhook & API key management panel: multiple connections per client×platform (2026-11-07)

**The problem:** FlexiFunnels (and any provider) pushes events to a webhook
URL *we* point it at — no provider API key. G4/D-06's routing
(`POST /api/webhooks/<platform>?client=<id>`) is single-secret-per-client
(`Client.webhookSecret`), so it cannot carry **multiple concurrent
connections on the same client×platform** (two FlexiFunnels accounts,
Razorpay test+prod, …) — each connection has its OWN secret and its own
inbound URL. D-13 adds a first-class panel + schema for that.

**Schema (3 new models, all ADDITIVE — no deletes, no re-parents):**
- `ApiKey`: `label`, `clientId?` (null = workspace-level admin key),
  `keyHash` (SHA-256 of the random key — **NOT the plain key**; the plain
  is shown ONCE at creation, then gone), `purpose`
  (`ingest`|`api`|`webhook_verify`), `createdBy` (User), `createdAt`,
  `revokedAt?`, `lastUsedAt?`; `@@unique([clientId, label])`.
- `WebhookEndpoint`: one webhook CONNECTION — `clientId`, `platform`
  (an adapter-catalog key, enforced at write), `label`, `endpointSecret`
  (the connection's own secret), `inboundUrl`
  (`<base>/api/webhooks/<platform>?client=<id>&conn=<id>`), `active`
  (soft-revoke, not delete), `lastReceivedAt?`, `createdBy`;
  `@@unique([clientId, platform, label])` — "razorpay-prod" +
  "razorpay-test" ok, two "razorpay-prod" not.
- `WebhookConnectionLog`: per-CONNECTION receive log (keyed to the
  endpoint, so each connection on a client×platform has its own trail) —
  `receivedAt`, `status` (`ok`|`duplicate`|`failed`), `error?`,
  `payloadHash` (SHA-256 of the raw body — dedup/audit; the raw payload
  still goes to the existing `WebhookLog`).

**SECRET-STORAGE DECISION (PO-confirmed deviation, recorded here):**
`ApiKey.keyHash` stays **hash-only** (presented-key → hash → compare is
the flow; a one-way hash is correct). But `WebhookEndpoint.endpointSecret`
is stored **REVERSIBLY** (plain in this dev build; KMS/encrypted at G10) —
*not* a one-way hash — because the repo's HMAC gateways recompute an HMAC
with the secret as the KEY (Razorpay `x-razorpay-signature =
HMAC-SHA256(secret, rawBody)`, Cashfree `cf-signature =
HMAC-SHA256(secret, ts:body)`). An HMAC cannot be reproduced from the
secret's SHA-256 hash, so hash-only storage would break every HMAC-gateway
connection — the exact "two Razorpay test+prod" case this ticket exists
for. "Shown exactly once" is therefore enforced at the **API/UI layer**:
only the create response returns the plain value; the admin list/GET/log
endpoints never do (route contract tests pin both).

**API (admin-only, new `admin_integrations` permission on the existing
`can` matrix — owner + admin only, no new role system):**
`GET/POST /api/admin/keys` (+`/revoke`, idempotent soft-revoke) ·
`GET/POST /api/admin/webhooks` (+`/revoke`, soft-revoke keeps the
connection log intact; +`/:id/logs` = last-100 conn log rows,
payload-hash only). Create returns the plain key/secret EXACTLY ONCE
(`showOnce: true` + warning). Client-scoped creates/revokes are
audit-logged; a workspace-level key (clientId=null) has no AuditLog
client-FK target — its own row is its audit trail (documented).

**Route change (additive, legacy path byte-for-byte unchanged):** the
existing `POST /api/webhooks/[platform]` gains an OPTIONAL
`&conn=<endpointId>`. Present → resolve that WebhookEndpoint (active,
same client + platform) and verify against THAT row's secret; a
bad/revoked/foreign conn id is a clean **404 "unknown connection"** —
never a 500, and never a silent fallback to the legacy secret (which
would verify against the wrong key). Absent → the legacy
`Client.webhookSecret` path (G4/D-06 behaviour untouched). The conn rate-
limit key is conn-scoped (`wh:<client>:<platform>:<conn|legacy>`) so two
connections can't starve each other. Each received conn event records one
`WebhookConnectionLog` row (payload hash) + bumps `lastReceivedAt`.

**UI: `/admin/integrations` (server-gated by `admin_integrations`, hidden
for non-admins):** Keys table + Generate-key (platform-independent:
label + purpose + client scope, workspace-level default) · Webhook
table (all clients, per-row inboundUrl + last-received + status +
per-row "logs" drawer = last-100 payload-hash rows) + Generate-webhook
(label + client + platform dropdown built from the adapter catalog, not
hardcoded) · both with the copy-now + confirm-before-reveal +
"cannot be retrieved later" treatment · per-row Revoke (soft,
lastReceivedAt stays visible) · a **FlexiFunnels quick-action card**
(UI-only: renders each active FlexiFunnels connection's inboundUrl + the
two paste targets — Form Settings → Webhooks for leads, Products →
Product Rules → Webhook for purchases; it does NOT drive any provider-side
config). Sidebar: "Webhooks & API keys" under Admin.

**Migration status:** the 3 tables were applied to dev.db via `db push`
(ADDITIVE — pure CREATE TABLE/INDEX, no DROP/ALTER; this repo has no
versioned-migration baseline, so additivity was PROVED by before/after
row-count snapshots: fixed point ad=3818 / adSet=1177 / spend=3818
unchanged, G1=cl_upcurvv, WAL `journal_mode=wal` intact). The
test suite additionally proved one **real bug the API path had never
exercised**: `createWebhookEndpoint` omitted the required `createdBy`
FK (a Prisma `PrismaClientValidationError` — `Argument 'client' is
missing` — on the endpoint create), fixed in `integrations.ts`.

**Verification:** `test/d13.test.ts` **18/18** — hash-only key storage
+ one-time reveal, TWO connections on the same client×platform verify
INDEPENDENTLY (adapter `verify` accepts its own secret, rejects the
sibling's; `resolveEndpointForRoute` scopes to active + same client +
platform), legacy no-conn path unchanged (route contract asserts),
revoked conn → 404 (soft revoke, never a delete), audit-log write on
create/revoke, conn-log write on receipt (payload-hash only — the model
has no raw-payload column to leak), route contract asserts pinning the
security surface (never-selects-keyHash/endpointSecret, showOnce
copy, 404/403/409 paths, conn-scoped rate limit). `pnpm typecheck` 0 ·
`pnpm build` exit 0 · full `pnpm test` green (195/195) · prod `next
start` restarted on the new build (no `next dev` was started by this
ticket; a pre-existing user dev instance on :3001 was observed — see
the D-13 caveats in SESSION_REPORT) · no pull row touched (fixed point
ad=3818/adSet=1177/spend=3818 + WAL re-verified) · `.env`/`dev.db`/
`.next`/scratch NOT in the commit (`.d13-*` scratch gitignored). No
new `.env` keys: the per-connection secret is GENERATED at creation (a
DB row, not an env value) — the ticket's "no new .env keys" holds.

**Next gate = PO generates a FlexiFunnels webhook here
(`/admin/integrations` → Generate webhook, platform = FlexiFunnels) +
copies the inboundUrl + `x-webhook-secret` into the FlexiFunnels
dashboard (the quick-action card's two paste targets) + drives ONE real
FlexiFunnels order → G4 FlexiFunnels real-provider proof
(the first G4 platform unblocked WITHOUT a gateway API key), then G5/G9.**

## D-13a — webhook inboundUrl → PUBLIC host (FlexiFunnels rejects localhost) (2026-11-12)

**The bug (the root cause D-13's handoff exposed in practice):**
`createWebhookEndpoint` built the inboundUrl from
`NEXT_PUBLIC_BASE_URL ?? "http://localhost:3000"`, and `.env` had no
base-URL key at all — so every FlexiFunnels connection the PO created
in `/admin/integrations` carried a `http://localhost:3000/...` URL.
An external provider (FlexiFunnels in particular) cannot reach that
host and rejects the URL as "incorrect." No event can ever land.

**Fix (small: one lib file + .env + one refresh script + UI banner):**

1. **New `.env` key `PUBLIC_BASE_URL`** (documented in `.env.example`,
   empty placeholder committed; the live value stays local — the
   quick-tunnel subdomain rotates on every cloudflared restart, so the
   PO sets it from a re-verified host, never a guessed one). It is
   DISTINCT from `NEXT_PUBLIC_BASE_URL` (the browser's client-side
   base): `PUBLIC_BASE_URL` is what EXTERNAL webhooks POST to.
2. **`resolveWebhookBase` (src/lib/integrations.ts)** — the new base
   resolution with an explicit precedence:
   `explicit arg (tests) > PUBLIC_BASE_URL > NEXT_PUBLIC_BASE_URL >
   "http://localhost:3000" (dev fallback)`. Trailing slashes are
   trimmed; blank values skip their tier. `createWebhookEndpoint` now
   uses it (the admin route no longer passes `NEXT_PUBLIC_BASE_URL`
   explicitly — that would have shadowed the PUBLIC tier).
3. **`isLoopbackBase`** — flags `localhost` / `127.0.0.1` / `0.0.0.0`
   / `::1` hosts (the exact unreachable case).
4. **`refreshWebhookInboundUrls` + `pnpm webhooks:refresh-url`
   (scripts/refresh-webhook-urls.ts)** — one-off re-point of the
   EXISTING rows: rewrites ONLY `inboundUrl` on every **active**
   `WebhookEndpoint` row (a revoked row is dead — its old URL is audit
   trail; the PO re-mints a connection instead). Idempotent by
   construction (a second run reports 0 changes). NEVER touches
   `endpointSecret` / `keyHash` / the connection log — the refresh
   writes exactly one column. The legacy G4 routes (no `&conn=`,
   `Client.webhookSecret`) are structurally unaffected: they don't
   read `WebhookEndpoint` at all.
5. **UI banner (IntegrationsPanel):** when the resolved base is a
   loopback host (i.e. `PUBLIC_BASE_URL` unset/blank), the panel
   shows a warning card — "Public base URL not set — generated
   webhooks will be unreachable by external providers. Set
   PUBLIC_BASE_URL in .env and re-generate this connection" — so a
   future PO can't silently re-run the same bug. A "base: …" badge
   next to the Webhooks header shows which tier is in effect.

**Secrets/verify untouched:** the change is pure URL plumbing — the
`create`/`verify`/`revoke`/`resolveEndpointForRoute` code paths are
unchanged (the fix only alters the base used to BURN THE URL STRING
at creation/refresh; per D-13 the secret is reversible-stored and the
verify is header-echo / HMAC, both independent of the URL). No money /
CAPI / permission path touched → **a normal commit, not [REVIEW]**
(per the ticket's escalation rule).

**Verification:** `test/d13a.test.ts` **21/21** — base precedence
(explicit > PUBLIC > NEXT_PUBLIC > localhost-dev; blank-skip),
`isLoopbackBase` (all loopback variants + a real host),
"generated FlexiFunnels inboundUrl contains NO 'localhost'/'127.0.0.1'
once PUBLIC_BASE_URL is set" (real DB write + read-back, including the
precedence case where a loopback `NEXT_PUBLIC_BASE_URL` must not
shadow `PUBLIC_BASE_URL`), refresh idempotency (run 1 = N updated,
run 2 = 0 updated / N unchanged), refresh-secret-untouched (the
endpointSecret + connection log are byte-identical before/after),
refresh-active-only (a revoked row keeps its URL), legacy G4 path
unchanged (route contract asserts: the `client.webhookSecret`
fallback, the optional `conn` param, the schema's `Client.webhookSecret`
column, and the refresh CLI performing no direct DB/secret writes).
`pnpm typecheck` 0 · `pnpm build` exit 0 · full `pnpm test`
**216/216 (17 files)** · prod `next start` restarted on the new
build · no `next dev` started by this ticket · fixed point
ad=3818/adSet=1177/spend=3818 + WAL re-verified after the refresh ·
`.env`/`dev.db`/`.next`/scratch NOT in the commit (`.d13a-*`
gitignored; only `.env.example` + `.gitignore` patterns are committed).
**Refresh run 1 on the live dev.db: 6 updated / 0 unchanged;
re-run: 0 updated / 6 unchanged** (idempotency proof; all 6 active
FlexiFunnels rows now point at the live tunnel host).

**NEXT_G10 note:** when the app moves to a stable Vercel domain,
`PUBLIC_BASE_URL` is the one env value to update (and
`pnpm webhooks:refresh-url` re-points the existing rows in one
command; secrets/conns unchanged).

**Next gate = PO pastes the NEW public inboundUrl into the
FlexiFunnels dashboard (Form Settings → Webhooks for leads +
Products → Set Product Rules → Webhook for purchases) + drives ONE
real FlexiFunnels order → G4 FlexiFunnels real-provider proof (the
first G4 platform unblocked WITHOUT a gateway API key), then G5/G9.**

## D-14 — client + admin details on the dashboard/Topbar (display gap) (2026-11-12)

**The gap (PO complaint: "client ya admin ki details kahi nahi dikh rahi"):**
the dashboard never read the `Client` row (screen 1 called only
`dashboardAll`), and `GET /api/session` returned only
`role + name + maskPhone + clientIds` — so neither the selected client's
profile nor the acting user's full details rendered anywhere. A DISPLAY
gap, not a bug: two read-only additions.

**A. Client-profile band (single-client dashboard view).** New
`clientProfile(prisma, clientId)` in `src/lib/dashboard.ts` (the
house testable-lib-reader pattern, next to `dashboardAll`): reads the
Client row + its workspace + `funnel.count` + `lead.count`, and
`page.tsx` renders a compact "Client profile · <name>" card ABOVE the
KPI row when a SPECIFIC client is selected (`sp.client` set + not
"all"). In the all-clients default view a small "N clients in this
view: … — pick one in the top bar for its profile" summary line shows
instead. Shown fields (only real columns): **name, currency,
offerPrice (INR), attributionWindowDays + attributionModel, timezone,
metaPageId, metaPixelId, capiEventType, funnel count, lead count,
updatedAt ("last changed"), workspace name**. `metaPixelId`/
`metaPageId` are config values (shown, per the ticket); **no secret
value is ever rendered** — the reader's `select` is a WHITELIST that
structurally excludes `Client.webhookSecret` and every D-13 secret
(`ApiKey`/`WebhookEndpoint` columns), so a secret cannot reach the UI
by construction (the D-14 test suite pins this as a grep contract on
the source).

**B. Acting-user details (every screen, via the Topbar).**
`GET /api/session` gains two ADDITIVE fields on the acting session:
`workspace` (the workspace NAME) + `twoFactor`, read from the user
row (the `Session` shape doesn't carry either); the Topbar's
"acting as" cluster now also shows the user's **email**, the
**workspace name**, and the **phone-mask STATE** as a compact
"phones: masked / visible" badge (spec 5.10 hint) — additive to the
existing role badge + name + persona dropdown, no redesign. PII
guardrail: the session payload carries only the `maskPhone` STATE
flag — a phone VALUE is never in it (the User model has no phone
column; lead phones still flow through `maskPhone()` in `leads.ts`),
and the D-14 suite locks the last-4 masking behaviour for a masked
role + asserts no phone/secret value in the Topbar.

**Guardrails honoured:** display-only (reads + renders real
DB/config fields; no money/CAPI/permission path touched — hence a
NORMAL commit, not [REVIEW]). `.env`/`dev.db`/`.next`/scratch not in
the commit; pull rows untouched (fixed point ad=3818/adSet=1177/
spend=3818, G1=cl_upcurvv); WAL stands; one DB writer.

**Verification:** `test/d14.test.ts` 12/12 — the client-profile
band data (real row fields incl. funnel/lead counts + workspace
name; the row WITH a webhookSecret set proves the reader NEVER
returns it; unknown client → null), the session route (new
`workspace`/`twoFactor` additive; existing `session`/`clients`/
`adAccounts`/`personas`/`roles` intact; no phone value in the
payload), the maskPhone last-4 lock-in for a masked role, and the
source grep contracts (no secret column in the reader select /
page / Topbar / session route). `pnpm typecheck` 0 · `pnpm build` 0
· full `pnpm test` green.

## D-15 — webhook URL host-staleness self-healing + hard delete (2026-11-12)

**The problem (D-13a exposed it, then the tunnel rotated under us):**
a quick-tunnel subdomain (the `PUBLIC_BASE_URL` D-13a re-pointed to)
ROTATES on every cloudflared restart, so a stored
`WebhookEndpoint.inboundUrl` can point at a DEAD subdomain while the
path (`?client=…&conn=…`), the per-connection secret, and the platform
are all still valid — the provider rejects it as "unreachable /
incorrect" and every FlexiFunnels event stops landing. The fix must
re-point the URL on the next rotation WITHOUT re-minting the
connection (re-minting burns a new secret the provider would have to
be re-pasted for — the D-13 "shown once" makes that the worst
out-of-band path). Plus the PO request: "revoke karne par delete hi
ho jaye" — a connection's revoke should be a real DELETE.

**Fix (two tasks, three layers):**

**Task 1 — host-aware inboundUrl (the staleness self-heal).**
1. **Pure helpers in `src/lib/webhookUrl.ts`** (no `node:crypto`, no
   Prisma — kept in its own module so the CLIENT panel can import it
   without dragging `node:` into the browser bundle; a value-import
   from `integrations.ts` broke `pnpm build` with
   `UnhandledSchemeError: Reading from "node:crypto"`, which is what
   the split fixes): `urlHost(u)` (origin host, null if unparseable)
   + `rehostInboundUrl(stored, newBase)` (rewrites ONLY host+scheme,
   preserving the path `?client=…&conn=…` byte-for-byte; idempotent;
   null on an unparseable input so a caller never silently mangles a
   URL). `integrations.ts` re-exports them — server routes + tests
   keep their existing import surface.
2. **`currentWebhookHost(prisma, workspaceId)`** — the "current live
   host" KNOWN SOURCE: the PO-persisted `Workspace.liveHost` (new
   additive column, written ONLY by the Refresh action — a rotation is
   a PO event, never a background write) wins, else the D-13a
   `resolveWebhookBase` .env precedence.
3. **`/api/admin/webhooks` GET gains `stale` fields (additive):**
   each row now carries `stale` (its stored host ≠ the current known
   host, ACTIVE rows only — a dead connection's URL is audit trail)
   + `storedHost`/`staleHost`, and the response names `currentBase`
   + `currentBaseSource` (so the panel auto-suggests the correct host).
   The list does NOT auto-refresh — the PO clicks Refresh.
4. **`POST /api/admin/webhooks/refresh`** — re-points every ACTIVE
   row to the entered host via `refreshWebhookUrlsToHost` (the host
   substring only: id, client, platform + `endpointSecret`/keyHash/
   connection log are never read or written); one `refresh_webhook…`
   AuditLog row per CHANGED row (client-scoped; an idempotent 0-change
   run writes none); then PERSISTS that host to `Workspace.liveHost`
   (workspace-scoped, so a multi-workspace setup never leaks one
   workspace's host into another's URLs); a loopback host is accepted
   but flagged `loopback: true` (the D-13a banner case).
5. **Panel UI:** a "Refresh URLs to the current live host" card (host
   input pre-filled from the persisted `Workspace.liveHost`, else the
   .env base; result = N updated / N already current + the per-row
   `before → after` lines), a per-row `URL is stale (host X ≠
   current)` warning badge, and the FlexiFunnels quick-action now
   offers a **copy (current host)** URL (re-hosted against the live
   host via the pure `rehostInboundUrl`, with a copy button) so the
   PO can always copy a reachable URL — even before clicking
   Refresh — alongside the stored URL (the stale row shows both).

**Task 2 — webhook-connection hard delete.** The D-13 soft revoke
(`active=false`) is replaced by `POST /api/admin/webhooks/delete` +
`deleteWebhookEndpoint` (a real delete; the `revoke/` route is
removed, its name retired in the UI + tests):
- `WebhookConnectionLog.endpoint` is `onDelete: Cascade` in the
  schema → deleting the row takes its connection-level connLogs with
  it (they are THIS connection's trail).
- The RAW-received-payload `WebhookLog` rows carry NO endpoint
  relation and are PRESERVED (client-scoped received-payload audit; a
  heavier "purge this client's raw webhook logs" is a separate,
  explicit PO decision — never folded into the row delete).
- The route writes the AuditLog row BEFORE the delete (actor +
  target endpoint id/platform/label, action `delete_webhookEndpoint`;
  details carry platform + label only — the per-connection secret is
  never logged or even named in the route file, which the test
  locks), so the trail outlives the row. Unknown / already-deleted
  id → clean 404 "unknown connection", never a 500 (idempotent-by-404).
- **ApiKey revoke stays SOFT** (`revokedAt` stamp) unless the PO asks
  for hard-deleting keys (D-15 default; recorded).
- UI: the per-row button is now "delete", gated by a type-`DELETE`
  confirm (destructive action); the table keeps the pre-D-15
  `active=false` "revoked" state visible for legacy rows.

**Security surface:** admin-only (`admin_integrations`, owner/admin)
— both new routes go through `gate("admin_integrations")`; the
refresh route rejects a non-URL host up front (`'host' must be an
absolute base URL`), so it can never silently no-op; the stale badge
is read-only (no background write on load). No new `.env` keys
(`PUBLIC_BASE_URL` stays the GENERATION base; `Workspace.liveHost`
is the RUNTIME known source — the ticket's distinction).

**Guardrails honoured:** NO money/CAPI path touched — only the
`WebhookEndpoint.inboundUrl` string is rewritten and the delete is a
bare row + cascade; `dev.db` WAL stands, single-writer discipline
kept (prod stopped for the `liveHost` `db push` + prisma generate,
then restarted after build); pull rows untouched (fixed point
ad=3818 / adSet=1177 / spend=3818, G1=cl_upcurvv — re-verified after
the refresh runs); `.env`/`dev.db`/`.next`/`.d15-*` scratch NOT in
the commit.

**Verification:** `test/d15.test.ts` 17/17 — the host-only rewrite
+ idempotency (path `?client=&conn=` survives the host swap verbatim;
second run changes 0), the `currentWebhookHost` precedence
(persisted `liveHost` wins over a stale `.env`; blank liveHost falls
through; trailing slash trimmed), `refreshWebhookUrlsToHost`
re-points ACTIVE rows only + secret byte-identical + connLog intact,
the hard delete (row gone, connLogs cascaded, raw WebhookLog
preserved, unknown id → `deleted:false`), and the route contracts
(audit-BEFORE-delete textual order + the delete route never names
the secret field; refresh route persists `liveHost` + audits only
changed rows). `pnpm typecheck` 0 · `pnpm build` 0 (the earlier
`node:crypto` client-bundle failure fixed by the `webhookUrl.ts`
split) · full `pnpm test` 245/245. **LIVE before/after (prod,
`cl_abhishek-pal-fml`):** before = the live `flexi` connection
(`conn=cmwd9nk17000dizs4yj7jz7ks`) `stale=true` on the dead
`tourist-filtering-sheriff-firmware` host; `POST /api/admin/webhooks/
refresh {host: manhattan-cloth-bestsellers-town}` → `updated=1,
unchanged=0` (the 6 dead rows untouched — active-only scope), the
after-list shows the row re-pointed to
`https://manhattan-cloth-bestsellers-town.trycloudflare.com/api/
webhooks/flexifunnels?client=cl_abhishek-pal-fml&conn=cmwd9nk17…`,
`stale=false`, `currentBaseSource=workspace.liveHost` (proof the host
was PERSISTED, not just env-derived); an idempotent re-run reports
`updated=0, unchanged=1`; exactly one `refresh_webhookEndpoint`
audit row (the 2nd run wrote 0) and `Workspace.liveHost` = the
manhattan host. Evidence: `.d15-before.json` / `.d15-refresh.json` /
`.d15-after.json` / `.d15-refresh2.json` (gitignored `.d15-*`).

**Next gate = PO re-pastes the (now reachable) FlexiFunnels
inboundUrl + `x-webhook-secret` for the `flexi` connection into
FlexiFunnels (Form Settings → Webhooks (leads) + Products → Product
Rules → Webhook (purchases) — the panel's quick-action card shows the
copy-now current-host URL) + drives ONE real FlexiFunnels order →
G4 FlexiFunnels real-provider proof (first G4 platform unblocked
without a gateway API key), then G5/G9.**

## D-16 — Google Sheet lead-sync tab (2026-11-13)

**Context (the PO's real problem):** the FlexiFunnels webhook path is
BLOCKED on the unpaid pages, because those pages' only webhook slot is
already taken by Pabbly. For THOSE leads the PO dumps them into a Google
Sheet and wants to pull them in. D-16 adds a "Google Sheet sync" mode to
the existing `/import` screen (spec §6 / G7 "upload with column mapping
+ commit-after-approve"), reusing the EXISTING pipeline so imported rows
flow through the same dedup/identity/revenue logic.

**Key design point — the public-sheet mechanism (no credentials):**
a Google Sheet shared "Anyone with the link can view" exports CSV at a
STABLE PUBLIC URL:
`https://docs.google.com/spreadsheets/d/<SHEET_ID>/export?format=csv&gid=<TAB_GID>`.
No OAuth, no service account. The fetch is **server-side only** (a
browser fetch of a cross-origin Google sheet is CORS-restricted + not
where it belongs). `src/lib/sheets.ts` holds the pure, testable logic:
- `parseSheetLink(link, tabOverride?)` → the sheet id + the tab gid
  (from the link's own `/d/<id>/<gid>` path, `?gid=` or `#gid=`; an
  explicit override wins; the `/d/e/<key>/pub` publish-to-web form gets
  its own `/pub?output=csv` export). Returns `null` for any non-Google-
  Sheets link — the route 400s, it NEVER guesses a fetch target.
- `fetchSheetCsv(target, fetchImpl?)` → server-side fetch (the injectable
  `fetchImpl` is the seam the tests stub, per the `onboard.test.ts`
  convention). A 200 CSV → `{ csv, columns, rowCount }` (BOM-stripped).
  **Private sheets are BLOCKED, never faked:** a `401/403/404` returns
  `ok:false` + the EXACT upstream status + a note naming the two ways
  forward — (a) share it "Anyone with the link can view", or (b) the
  Google API path which needs Google OAuth / service-account credentials
  in `.env` (a SEPARATE, heavier ticket; RECORDED, not built here). A
  200 whose body is a login/HTML page is blocked too (no HTML → no rows,
  "never invent a lead"). An EMPTY sheet → `rowCount: 0` (0, not rows).
- `suggestColumns(headers)` → best-effort auto-mapping of the fetched
  headers onto phone/email/name/city/amount/status/product (the PO still
  confirms in the selects before commit; an unmatched field stays blank).

**The route + UI:**
- `GET /api/import/sheets?client=<id>&url=<sheetLink>[&tab=<gid>]`
  (`src/app/api/import/sheets/route.ts`): 401 unauth → 403 no client →
  400 a non-Sheets link → 403 `{ blocked, upstreamStatus, note }` a
  private/HTML sheet (the exact upstream status relayed, never invented)
  → 200 `{ csv, columns, rowCount, exportUrl }`. It is **read-only**
  (grep-locked: no `prisma.` / `processInbound` in the route).
- The import screen (`ImportForm.tsx`) gains a second "Google Sheet
  sync" tab alongside the existing paste-CSV mode: paste link + pick
  client + (optional) tab → **Fetch & preview** → a preview table +
  auto-suggested column mapping → **Commit N leads**. Commit is the
  EXISTING `POST /api/import` (csv + mapping → the "sheets" adapter →
  `processInbound`), so the commit-after-approve two-step is the ticket's
  spec §6 shape. The Pabbly note is in the copy: for a page whose only
  slot is Pabbly's, the sheet is the lead-capture path; the Pabbly
  webhook (G4/D-06) is the live alternative for a free slot.
- The `sheetsAdapter` now carries **all** mapped fields (spec §6
  "upload with column mapping") — `city` + `product` too, so a mapped
  sheet lands on the right lead fields (a missing key stays null, never
  a guess). `ingest.ts` already wrote `city` (lead) + `product`
  (payment); the adapter just now forwards them.

**Idempotency (the guardrail):** re-syncing the same sheet adds 0 new
leads — the pipeline dedups by phone (E.164) then email (spec §4, within
a client) and the payment on the gateway txn `import_row_<i>` (spec §6).
Imported rows are ADDITIVE only: they never touch the Meta pull (the
ad/adSet/spend fixed point is provably unchanged by this ticket — D-16
wrote 0 sheet rows to `dev.db` before the commit; the only rows it
creates are leads/payments/events, gated behind the PO's explicit
commit).

**Security surface (why [REVIEW]):** the commit path can carry a paid
row that queues a CAPI `Purchase` (the money path), and this is a new
public-facing admin screen + a new server-side fetch of an external host.
Hence ONE `[REVIEW]` commit. No `.env`/`dev.db`/`.next`/scratch in it
(the `.d16-*` evidence is gitignored; the private-sheet path is recorded
BLOCKED, not built).

**Verification:** `test/d16.test.ts` **22/22** — `parseSheetLink`
(link → export URL, tab-gid precedence, the `/pub` form, non-Sheets →
null), `fetchSheetCsv` (200 CSV in / EMPTY = 0 rows / each of 401·403·
404 → the EXACT status + the "Google API creds" note / a 200-HTML login
wall → BLOCKED / a 5xx relayed / a network timeout → httpStatus 0), the
re-sync **fixed point** (commit → re-commit = 0 new leads, the payments
deduped on `import_row_*`), the paid-row Purchase-CAPI path, column
mapping landing on the right fields (unusual header names via the
mapping, an unmapped status → no payment invented), `suggestColumns`,
and the route contract (the fetch route is read-only; `POST /api/import`
stays the commit; the injectable-fetch seam). `pnpm typecheck` 0 ·
`pnpm build` 0 · full `pnpm test` **267/267 (20 files)**. **Live proof
(`prod`, `.d16-blocked.json` / `.d16-badlink.json`):** a bogus sheet id
against real Google → the server-side fetch ran, Google returned `404`,
the route relayed `upstreamStatus: 404` + the note (BLOCKED, no rows);
a non-Sheets link → `400 "not a Google Sheets link"`. No cloudflared
tunnel was running at proof time (the public host was `000`), but the
fetch targets `docs.google.com`, not the tunnel — so the BLOCKED path
still proved against live Google.

**Next gate = PO shares a real (or tiny test) Google Sheet as
"Anyone with the link can view", pastes its link into the new
`/import` → "Google Sheet sync" tab, Fetch & previews, confirms the
auto-mapping, commits, and the leads appear in the Lead list (re-sync
the same sheet = 0 duplicates). The private-sheet / Google-API-creds
path stays BLOCKED (recorded, separate ticket) until the PO asks for it.**

## D-18 — secret-free (unsigned) webhook connections for header-less platforms (2026-11-16)

**The problem:** FlexiFunnels (support-confirmed) can only POST to a
bare URL — it CANNOT send a signature or secret header (no API key, no
custom headers). But D-13's `createWebhookEndpoint` generated a 32-byte
`endpointSecret` for EVERY connection, including FlexiFunnels. The
`makeSimpleGatewayAdapter.verify` shape is
`if (!secret) return true; else headers["x-webhook-secret"] === secret`.
So a FlexiFunnels connection carrying a stored secret REQUIRED an
`x-webhook-secret` header the provider will never send → EVERY real POST
failed "verification failed" (the exact PO symptom: the
`cl_abhishek-pal-fml`/`flexi` row, 6 consecutive `failed` conn logs,
last one 2026-11-16T12:28:56Z).

**The fix — a platform CAPABILITY map, not a per-row toggle:**
`src/lib/adapters/index.ts` owns the single source of truth:
`UNSIGNED_ONLY = ["flexifunnels", "cosmofeed", "tagmango"]` + the
`isUnsignedOnly()` type guard. Cosmofeed + TagMango share the same
"header-less webhook" shape (their simple-gateway adapter verifies an
`x-webhook-secret` header these platforms never send), so they're in the
set too. Signed-capable gateways (Razorpay HMAC `x-razorpay-signature`,
Cashfree HMAC `cf-signature`) are NOT in the set — they keep their
per-connection secrets and MUST still verify.

- **Generation** (`createWebhookEndpoint`, `integrations.ts`): an
  UNSIGNED_ONLY platform is created UNSIGNED — `endpointSecret = ""`
  (no generated secret). The `verify()` `if (!secret) return true`
  branch then accepts a plain POST, so the PO just pastes the bare
  `inboundUrl`. The create response carries `unsigned: true` + a "plain
  webhook (no secret)" note instead of the show-once secret.
- **Clear-secret action** (`clearWebhookEndpointSecret` + new admin
  route `POST /api/admin/webhooks/clear-secret`): empties a leftover
  pre-D-18 secret on a header-less connection. GUARDRAIL: a SIGNED-CAPABLE
  platform is NEVER clearable (clearing it would open an unauthenticated
  POST path) — the lib returns `{ signedPlatform: true }` and the route
  400s before any write. Idempotent: already-unsigned → `alreadyUnsigned`.
  An AuditLog row (`clear_webhookEndpointSecret`) is written BEFORE the
  clear (details = platform + label only, never the secret).
- **One-off script** (`scripts/unsigned-flexi.ts` →
  `pnpm webhooks:clear-unsigned`): `clearUnsignedWebhookSecrets` clears
  every ACTIVE UNSIGNED_ONLY connection's leftover secret, SKIPS signed
  rows (never cleared), writes only `endpointSecret`. Idempotent — a
  second run reports `cleared=0`.
- **Bounded, not wide open:** an unsigned connection is still rate-
  limited per-connection, scoped by `?client=` + `&conn=`, and deduped
  on the gateway txn (spec §10) — "unsigned" means "no signature
  header", not "anyone can POST at will".

**Why this is not a security regression:** the loosening applies ONLY to
the three header-less platforms. `test/d18.test.ts` (c) proves a signed
platform (Razorpay) still REJECTS a missing/wrong signature, and that
`razorpay` is not in `UNSIGNED_ONLY`; a signed connection's secret is
untouched (the clear action refuses it; the mass script skips it).

**D-13 repoint:** `test/d13.test.ts`'s "two connections, each with its
own distinct secret" value-prop now demos on Razorpay (a signed-capable
platform), because FlexiFunnels is now unsigned (it can't demo "two
distinct secrets" — both would be ""). D-18 owns the unsigned path;
D-13's "independent per-connection verify" property is preserved on the
signed side.

**Verification:** `test/d18.test.ts` **14/14** — (a) an UNSIGNED_ONLY
connection is created with `secret=""` + `unsigned:true` (all 3
platforms) while a SIGNED platform still gets a 44-char secret; (b)
`verify()` accepts a plain POST (no secret header) when the connection
secret is empty; (c) Razorpay still REJECTS a wrong/missing signature
(no regression) + is not in `UNSIGNED_ONLY`; (d) clear-secret empties the
stored secret (idempotent; a SIGNED platform is refused, secret
unchanged) + the mass clear clears UNSIGNED_ONLY and SKIPS signed,
idempotently; (e) a re-sent FlexiFunnels POST with the CLEARED
connection logs "processed/ok" (not "verification failed") — the
before/after flips the conn-log status `failed → ok`. `pnpm typecheck` 0
· `pnpm build` 0 · full `pnpm test` **281/281 (21 files)**. **Live proof
(prod):** the broken `cl_abhishek-pal-fml`/`flexi` row
(`cmwd9nk17…`, `secretLen` 44→0) had 6 consecutive "verification
failed" conn logs; `pnpm webhooks:clear-unsigned` → `changed=1`
(the one leftover secret emptied, signed rows skipped), a re-sent
FlexiFunnels POST → HTTP 200 `status:"processed"` and the last conn log
flipped to `ok`; a re-send of the identical order does NOT double-charge
(gateway-txn dedup: `payments:1` then `payments:0`, same `leadId`);
re-running the clear is idempotent (`cleared=0 already=1`). WAL holds
(`journal_mode=wal`); the Meta fixed point is untouched by D-18 (D-18
writes only `WebhookEndpoint.endpointSecret`, never a Meta ad/adSet/
spend row) — the baseline recorded THIS session is
`ad=3857 / adSet=1190 / spend=3857` (autopull drift since D-05; the
ticket's `3818/1177/3818` predates it and was never re-pinned in D-15/
D-16). The live tunnel host at proof time is
`andrews-keyword-neighbors-lou.trycloudflare.com` (HTTP 200, the
row's `inboundUrl` host — the POST was driven through it); the
`.env` `PUBLIC_BASE_URL` subdomain
(`manhattan-cloth-bestsellers-town`) is a STALE `000` host, a D-15
host-staleness case re-pointed by `pnpm webhooks:refresh-url` (and the
D-17 live-host self-updater), not a D-18 concern. No new `.env` keys
required.

**Next gate = PO drives one real FlexiFunnels order through the now-
unsigned `cl_abhishek-pal-fml`/`flexi` connection (or FlexiFunnels's
own webhook fires) and it lands `ok` in the connection log — not
"verification failed".**

---

## D-19 — FlexiFunnels lead-capture (optin) form data: flat shape, custom fields + a junk-lead backfill (2026-11-17)

**The problem:** the live `cl_abhishek-pal-fml`/`flexi` connection now
lands `ok` (D-18), but every real FlexiFunnels **lead-capture (optin)**
webhook parsed as a `payment_failed` record and created a **source-unknown**
lead with **no identity** (name/phone/email/city all null). D-13/D-06 had
assumed FlexiFunnels sends a `{action:"order.paid", customer:{…}}`
**payment** shape. It does not, for the leads slot. The live-captured
payload (read off the stored `WebhookLog.rawPayload` rows — spec 4 keeps the
raw body) is a **FLAT optin object**:

```
first_name, email, phone, city,
<user-named custom fields, e.g. "what's_your_current_it">,
utm_source / utm_medium / utm_campaign / utm_term / utm_content / utm_id / utm_flow,
path, landing_url, redirect_url, source_url, fbclid,
datetime ("dd/MM/yyyy, hh:mm:ss am/pm" — IST), event: "optin".
```

So the form's custom answers + UTM attribution + fbclid were all dropped, and
the PO saw only "Payment failed / source unknown" leads with no data.

**The fix — D-19 (adapter, the shape contract):**
`src/lib/adapters/payments.ts` now models the **real** FlexiFunnels
flexifunnelsAdapter from the live capture instead of the guessed payment
envelope:

- **Lead-capture first, never a fake payment.** An `optin` (and the
  tolerant lead-capture aliases `opt_in` / `lead` / `form_submitted` /
  `signup` / `registration` / `webhook_trigger`) → a `registered`
  lead-capture record with full identity (`first_name`/`email`/`phone`/
  `city`, E.164-normalised) + UTM carry-through (all five + `utm_id` /
  `utm_flow`) + `fbclid`. **Any unrecognised event name degrades to
  `registered`, never `payment_failed`** — the D-19 rule: a FlexiFunnels
  form webhook is a *registration* unless it explicitly names a purchase
  (`order.paid` / `purchase` / …) or refund (`order.refunded` /
  `payment.refunded` / …). A `registered` record carries no `value`
  (undefined — it is not a sale), so it never lands a fake revenue row.
- **Custom fields carried, not lost.** Identity / UTM / purchase keys are
  mapped onto NAMED `NormalizedInbound` properties; **every OTHER top-level
  key** (the user-named custom answers, `path`/`landing_url`/…,
  `utm_id`/`utm_flow`) is carried in a new record-level
  **`meta` object** (`adapters/types.ts` `NormalizedInbound.meta`) so no
  field is dropped. `meta` is persisted on the Event's `rawPayload`
  (the full webhook body still stays on the `WebhookLog` row — spec 4
  unchanged). `flexiFormFieldsFromRaw()` is the one flat-shape extractor
  both the adapter and the lead-view share, so the card and the record
  never disagree.
- **The purchase path is "assumed — verify against a live capture."** The
  Products → Product Rules → Webhook (purchases) slot is assumed to carry an
  order/purchase-family event with `amount` + an order/txn id; the D-13
  legacy shape is kept working as a **tolerance** (the payment + refund
  families still parse), but the real purchase envelope was **not** live-
  captured, so it is flagged as an assumption, not proven.
- **`datetime` is IST wall-clock.** FlexiFunnels sends `dd/MM/yyyy,
  hh:mm:ss am/pm` in IST; `parseFlexiDatetime()` reads it into the correct
  UTC instant (IST = UTC+5:30) so the event timestamp is honest, not
  5h30m off.

**The backfill — D-19b (fix the junk leads already created):**
`scripts/backfill-flexi.ts` (`pnpm backfill:flexi`) is a **one-off,
additive + idempotent** repair of the source-unknown junk leads the pre-D-19
adapter already created. It does **not** create or delete any lead:

- Reads the client's `flexifunnels` `WebhookLog` rows, re-runs each through
  the NEW adapter, and keeps only the **lead-capture** records that carry an
  identity (a genuine optin). Payment / no-identity logs are **not**
  backfillable (their leads stay source-unknown, honestly — never
  retrofitted with a fixture identity).
- Greedily 1:1-matches each junk lead (`phone IS NULL AND email IS NULL`)
  to its **nearest UNUSED** backfillable log within a 60 s window
  (a lead's flexi event + its WebhookLog fire in the same request), so two
  leads **never share one log** (no duplicate identities).
- Updates **only** the identity fields (+ `sourceUnknown=false`); it never
  writes a Meta ad/adSet/spend pull row. A second run finds 0 qualifying
  leads and changes 0 rows.

**The lead-view "Form data" card — D-19b:** `src/lib/leadFormFields.ts`
+ the `/leads/[id]` card resolve the form fields for a lead, **honestly**:
event-`meta` first (the D-19 path), else the **linked `WebhookLog` raw
body** via the SAME flat-shape extractor (pre-D-19 events carry no `meta`
but carry their `Event.webhookLogId` provenance link — a G0 schema
column, now actually **stamped** by `ingest.ts` in this change set; it
was never written before, so pre-D-19 rows have `meta` but no link, and
post-D-19 rows carry both). Identity lines mask per the
existing `maskPhone` / new `maskEmail` (spec 5.10 last-4) rule; custom
values (the user's own form answers, not phones/emails under a PII key)
are shown as captured. **Nothing is invented** — when neither source
carries usable fields the card hides (`null`), and an unparseable body is
never a crash nor a fabricated result.

**The "show payload" admin tool — D-19:** `src/lib/webhookPayload.ts` +
`GET /api/admin/webhooks/[id]/logs/[logId]/payload` render a stored raw
body for one connection-log row, **admin-only** (`admin_integrations`) +
PII-masked to last-4 for roles that must mask (owner/admin see the full
value). It links a `WebhookConnectionLog` row to its `WebhookLog` row by
`payloadHash` (SHA-256 of the raw body — the designed link; there is no FK
between the two tables). The `IntegrationsPanel` gets a per-row
"show payload" toggle. This is the PO's tool to verify field extraction
without a separate debug file.

**Verification:** `pnpm typecheck` 0 · `pnpm build` 0 · full `pnpm test`
**299/299 (22 files)** — `test/d19b.test.ts` (new, 16) covers (a) the flat
optin → `registered` + full identity + UTM + custom-fields-in-`meta`
(unrecognised → `registered`, never `payment_failed`; no-invented-fields),
(b) the backfill additive/idempotent + two-leads-never-share-one-log +
non-backfillable-skipped, (c) the lead-view `event-meta`→`WebhookLog`
fallback (nothing stored → `null`), and (d) identity masking
(`maskEmail` last-4 + the existing `maskPhone`). `test/d18.test.ts` was
**repointed** to the new shared flexi sample (the optin shape is now the
real lead-capture, so the D-18 re-send lands a `registered` lead, 0
payments). **Live backfill run on `dev.db`:** run 1 `junk found=3 →
matched=3, updated=3, events-with-meta=3, remaining null-ident=0 of 148`;
run 2 `found=0, updated=0` (idempotent). **Fixed point held
throughout** (`ad=3857 / adSet=1190 / spend=3857`, `journal_mode=wal`) —
the backfill touches only Lead/Event identity rows, never a Meta pull row.
No `.env` changes; no `next dev` next to prod; the `.env`/`dev.db`/`.next`
/scratch are not in this commit.

**Next gate = PO opens a `cl_abhishek-pal-fml` lead view and sees its
"Form data" card with the real custom answers + UTM + identity (the 3
backfilled leads now carry identity, no longer source-unknown); a FRESH
FlexiFunnels optin that lands `ok` already carries `meta` + `webhookLogId`
and renders the card from the event-`meta` path — no re-backfill needed.
Then PO drives the first real FlexiFunnels **purchase** to confirm the
"assumed" purchase envelope (D-19) or capture its real shape.**

---

## D-17 — Device Track: the visitor-tracker MVP merged + a Device Track tab (2026-11-19)

**What landed:** the external `visitor-tracker-mvp` (a Cloudflare Workers
app: `projects`/`visits` tables, a public `/collect` + `tracker.js`, a
password-gated admin API + `admin.html`) was merged into Xacq-Track as a
first-party module (already 90% ported by a prior session as the D-17 data
layer + `public/tracker.js` + public `/api/tracker/ingest` + the admin
tracker API routes + `TrackerDash.tsx`, uncommitted in the working tree) —
and this build FINISHES it: a new **"Device Track" nav tab**
(`src/app/device-track/`, admin-only) that shows the analytics **across all
clients** and is filterable **by client** (the Topbar's existing `?client=`
switcher) and **by tracking project** (`?project=`).

**MVP → Prisma mapping (additive: 4 new tables, 2 new columns, no re-parents):**

| MVP (Workers) | Xacq-Track | note |
|---|---|---|
| `projects.allowed_origin` + per-project origin check | `TrackingProject.clientId` + a workspace-scoped `admin_tracker` gate | **the origin check was deliberately NOT ported**: a tracking project id is an unguessable cuid + per-project rate limit bounds abuse; a per-project allowed_origin can be added later without touching the ingest path (recorded as the optional hardening follow-up) |
| `visits.event_type` ("pageview" | `VisitorEvent.eventType` | added this build; "pageview" \| "lead" is part of the dedup key — a pageview + a lead in the same instant both land, a replay of either is a no-op |
| — | `VisitorEvent.leadSource` | WHERE the lead was captured: "thankyou" \| "submit" \| "click" \| "ajaxSuccess" \| "manual" |
| `total_leads` / `conversion_rate` / `recent_leads` | `trackerDashboard.totalLeads` / `conversionRate` / `recentLeads` | same math (totalLeads / uniqueVisitors, 0 when no visitors — never a fake ratio); the "Total Page Views" card now counts pageview events only |
| `tracker.js` lead hooks (thank-you + DOM submit + FlexiFunnels click + jQuery `ajaxSuccess` + `window.VisitorTracker`) | `public/tracker.js` D-17.1 | **full MVP parity**; keys are PROJECT-SCOPED (`trk_vid_<projectId>` etc.) — the prior port's global keys would clobber each other on a multi-project page (0 stored rows, safe to change) |
| Cloudflare's `request.cf.country/…` geo | `geoLookupNone` (offline seam, "unknown") | no GeoLite2 DB shipped (no maxmind dep); the IP is kept so a drop-in upgrades it without touching the ingest path |
| `/api/login` (password + `SESSION_SECRET` HMAC token) + `admin.html` | NOT ported | Xacq-Track already has its cookie-session + `can(s, "admin_tracker")` (owner/admin) auth; an `admin.html` in a Next.js app would be dead weight |

**Live-host self-capture (the "FlexiFunnels says incorrect URL" bug):**
`src/lib/live-host.ts` was written but wired nowhere before this build —
every install snippet resolved the `.env` `PUBLIC_BASE_URL`, which STALES on
every cloudflared restart (the subdomain rotates). Now: the public
`/api/tracker/ingest` fires `void noteLiveHost(req)` on every visit (the
Host header self-captures into `Workspace.liveHost`, idempotent,
localhost-guarded, stale-clobber-guarded, fire-and-forget — never blocks
the request or writes on a dev-time localhost Host); the tracker admin
routes (create + per-project) build the install snippet with
`currentPublicBase()` (Workspace.liveHost, if fresh <24 h > the `.env` tiers
> the localhost-dev fallback), NOT a hardcoded `.env` value. A G10 swap to a
Vercel domain needs no code change: set `PUBLIC_BASE_URL`, or let the
capture family-match the configured host.

**The Device Track screen:** `src/app/device-track/page.tsx` (a server
component gated by `can(s, "admin_tracker")`, hidden for non-admins — the
API layer enforces it too) + `DeviceTrackPanel.tsx` (the project-management
strip: list/create/enable-disable + the `?project=` drill-down) reusing the
existing `TrackerDash.tsx` dashboard (extended with the lead KPIs — Leads
total / Today's / conversion-rate cards + the "Recent leads (last 50)"
table — and a `client` prop forwarding the Topbar's `?client=` into the
overview/visitors/ip/export fetches). The admin API routes
(`/api/admin/tracker/overview|visitors|ip|export`) accept an optional
`?client=` (the "filter by client" axis) that narrows the workspace's
projects to that client's (an unassigned project — `clientId null` — is
all-clients only, never under a specific client); `[projectId]` returns the
project's owning client name (display-only). No new role / permission —
the D-17 `admin_tracker` action from the prior session (owner/admin only,
`src/lib/session.ts`).

**Guardrails honoured:** ADDITIVE schema only (`db push` applied to `dev.db`
additively; the fixed point `ad=3857 / adSet=1190 / spend=3857,
G1=cl_upcurvv, journal_mode=wal` re-verified after the push — no pull row
touched, no deletes/re-parents); no `next dev` next to prod (prod
`next start` stopped for the `prisma generate`, restarted after the
build); no `.env` changes, no `dev.db`/`.next`/scratch in the commit; the
public ingest keeps its D-17 security model (the IP is SERVER-captured —
`cf-connecting-ip` first, a client-sent `ip` field is ignored — never
trusted; no PII in the response, only the event id). One known test bug
fixed during this build: `test/tracker.test.ts`'s `noteLiveHost` tests
initially omitted the `prisma` param, which defaulted to the LIVE `dev.db`
client (overwriting its `liveHost` row with a test value) — the test now
passes `prisma: p` (the temp test DB) and the `dev.db` `liveHost` was
restored to its pre-test value.

**Next gate = PO creates a tracking project in Device Track (picking a
client), pastes the generated install snippet into a live FlexiFunnels
landing page's custom-JS slot, and drives one real visit + one form
submit → the first device/lead rows appear in the tab (the install
snippet's host is the SELF-CAPTURED live host, not a stale `.env` value);
the `conversionRate` + "Recent leads" reflect the form submit.**

## D-21 — Lovable: a tracked platform + landing-page host, integrated the way FlexiFunnels was (2026-11-21)

**The ask:** integrate Lovable the way we integrated FlexiFunnels — Lovable as a
tracked platform + landing-page host feeding the existing pipeline (adapter +
route + ingest + per-client connection + field extraction). Lovable
(lovable.dev) is a **React + Vite + Supabase** app / landing-page **builder** —
not a form-to-webhook provider. The docs' one firm fact this build rests on:
a Lovable app is "backed by **editable code**" and "can be **synced to
GitHub**". So the shape differs from FlexiFunnels in exactly one place, which
is recorded (not guessed) before anything was built:

**VERDICTS (recorded FIRST — a "not supported" is a finding, not a failure):**

- **(a) CUSTOM JS INJECTION = YES.** A Lovable app is editable React code; the
  PO can add the D-17 `tracker.js` `<script data-project=…>` to the app's head
  (`index.html` / a component). **Result: Lovable-hosted landing pages track in
  Device Track with NO new code** — just a `TrackingProject` pointing at the
  Lovable app + the snippet `createTrackingProject` + `trackerInstallSnippet`
  already generate. We reuse the existing `tracker.js` (never a second tracker).
- **(b) NATIVE FORM→WEBHOOK = NO.** Lovable has no builder setting that POSTs a
  form's fields to an external URL; its forms write to the app's **own
  Supabase**. Lead capture from Lovable therefore arrives **only if the PO
  hand-edits the app's React code to `fetch()`-POST our unsigned
  `/api/webhooks/lovable?client=…&conn=…` endpoint** with the submitted fields.
  The adapter + route exist and work, but they are **opt-in** (PO wires the
  `fetch()`), not something Lovable fires for the PO. This is honest, not
  faked: the panel + hub both say "lead capture = opt-in (the app's code must
  POST us); tracking = paste the snippet".

**What was built (additive only — one new adapter + one new SourcePlatform
member; NO schema change, `WebhookEndpoint.platform` is a free String column so
"lovable" is a new value, reusing `WebhookLog`/`Event`/`Lead`):**

- `src/lib/types.ts` — `SourcePlatform` += `"lovable"` (the `[platform]`
  route auto-enumerates `ADAPTERS`, so `/api/webhooks/lovable` is accepted the
  moment the adapter is registered; no route change).
- `src/lib/adapters/lovable.ts` (NEW) — an **unsigned** simple-gateway adapter,
  `makeSimpleGateway`-shaped (`verify`: `if (!secret) return true; else
  header === secret`), like FlexiFunnels. Extraction **reuses
  `flexiFormFieldsFromRaw`** (the D-19 flat-shape extractor) — a Lovable form
  POST is a flat `{name, email, phone, city, <custom>, utm_*, fbclid}` object,
  so identity + UTM + fbclid land on NAMED props and the user-named custom
  fields land in `record.meta` (D-19 parity; no field lost). A Lovable form
  POST is a **`registered`** lead, never a payment (no `value` fabricated).
- `src/lib/adapters/index.ts` — register `lovableAdapter` + add `"lovable"` to
  **`UNSIGNED_ONLY`** (header-less, like flexifunnels/cosmofeed/tagmango → a
  created Lovable connection is `endpointSecret=""`, plain-POST-accepted,
  bounded by per-conn rate limit + client-id + gateway-txn dedup).
- `src/lib/integrations.ts` — `isPlatform` list += `"lovable"` (enforced-at-
  write in the admin POST + the `[platform]` route share it).
- **Admin panel** (`admin/integrations/IntegrationsPanel.tsx`) — a **Lovable
  quick-action card** (mirror of the FlexiFunnels card): "Generate webhook"
  (platform = Lovable) now shows; the card says *tracking = create a Device
  Track project + paste the `tracker.js` snippet; lead capture = opt-in, the
  app's code `fetch()`es the unsigned inboundUrl (no secret)*.
- **Integrations hub** (`integrations/page.tsx`) — a Lovable note card: the
  verdicts + "list the `/api/webhooks/lovable` URL below".

**Guardrails honoured:** additive only (new adapter + `SourcePlatform` member
+ `UNSIGNED_ONLY` entry + admin/hub notes; NO schema change, `db push` not run
— a new platform value needs no migration); **no fake data** (a Lovable lead
  is `registered`, no fabricated payment/identity; the panel says lead capture
  is opt-in, not claimed live); **pull rows untouched** (`ad=3857 / adSet=1190 /
spend=3857`, G1=cl_upcurvv, WAL stands — D-21 writes nothing to any pull
table); secrets only in `.env` (the Lovable connection is unsigned = "", like
the other header-less platforms, never a `.env` value); PII masked per the
existing `maskPhone` rule (the adapter passes phone through unchanged, ingest
normalises + masks the same as Flexi); no `.env`/`dev.db`/`.next`/scratch and
no unpushed D-17/D-19 work in the commit.

**Tests** (`test/d21.test.ts`, 7/7; plus the D-18 `it.each(UNSIGNED_ONLY)`
auto-gains the lovable row + `adapters.test.ts` catalog count 14→15):
(1) the adapter extracts the flat form fields → NAMED props + `record.meta`
(custom in meta, named not duplicated, bare-POST degrades to a no-field
registered lead); (2) `/api/webhooks/lovable` is UNSIGNED — a created
connection is `secret=""` + the empty-secret POST (no secret header) lands a
real lead exactly like D-18's FlexiFunnels fix (`processed`, 1 event, 1 lead,
0 payments); (3) a Lovable tracking project + `trackerInstallSnippet` generate
the correct `data-project=<id>` `tracker.js` snippet (the Device Track install
the PO pastes into the Lovable app head).

**Next gate = PO creates a Device Track project for the Lovable app + pastes
the generated `tracker.js` snippet into the Lovable app's head + drives 1 real
visit → a Device Track row appears (tracking is the LIVE half). The
lead-capture half stays opt-in: only when the PO wires the app's own
`fetch()` to the unsigned `/api/webhooks/lovable` endpoint does a Lovable lead
land — until then it is "tracking LIVE, lead-capture AWAITING PO hand-wiring",
not claimed live.**

## D-22 — pull-on-refresh + data preloader, and the Tejasvvita onboarding (2026-11-24)

**The ask:** "add the new client Tejasvvita (`3270952129616660`) + make sure
Piyush is still in; on EVERY dashboard refresh, pull fresh Meta data, and
show a preloader while the data isn't fully in yet."

**Onboarding (additive data, not code):** `META_AD_ACCOUNT_IDS` in `.env`
(local, never committed) gained `3270952129616660`; `pnpm onboard:accounts`
auto-provisioned + full-pulled it → **client `cl_pro-career-ignition-5k-funded-
personal`** ("Pro Career Ignition 5k Funded Personal", INR): 31 campaigns /
64 ad sets / 117 ads / ₹18,507.31 INR. Piyush (`cl_piyush-ahuja`,
`act_1377451727314532`): re-pulled to 367 ads / ₹67,606.28. All 8 accounts
read OK from Meta; G1 non-regression held (`act_…2164 → cl_upcurvv`). New
data fixed point: **ad=4202 / adSet=1343 / spend=4202, 8 clients** (supersedes
the 3857 point — the delta is exactly the onboarding writes; WAL stands).

**Pull-on-refresh + preloader (the code half):**
- `POST /api/meta/refresh` (NEW, `pull_meta`-gated like the existing
  `POST /api/meta/pull`): the dashboard's preloader calls it on mount
  (i.e. EVERY browser refresh) + on the existing 60 s tick. Server rules:
  - **specific ad-account filter** → a REAL Meta pull of that account,
    targeted at the account's OWNER client (in the all-clients view the
    selected account belongs to its own client, not `resolveClient("all")`),
    gated by the single-writer pull lock (`acquirePullLock` — it can NEVER
    parallelize the 10-min tick / manual pull, the D-05 §3 rule) and a
    per-account **5-min min-interval throttle** (in-memory `lastRealPull`
    map; `REFRESH_PULL_MIN_MS` overrides) so a refresh loop can't burn Meta
    quota.
  - **"all clients" aggregate view** → auto-refresh does NOT pull the whole
    8-account fleet (that's minutes of Meta calls held open behind a
    spinner); it re-reads the DB the scheduler already keeps fresh. A
    `force:true` "Pull now" button pulls (G1 default account, or the
    selected client's accounts) and bypasses the throttle.
  - no token / simulate mode → honest `{pulled:false, reason}` no-op, never
    a fake pull; a Meta 4xx/403 on the account returns `{pulled:true,
    failed:true, errors[]}` so the preloader shows the real error, not a
    fake "updated".
- `DataPreloader` (NEW, dashboard-wired): while a real pull is in flight
  (≥2 s) a FULL-SCREEN overlay ("Pulling fresh data from Meta… + live
  seconds") blocks the view so half-loaded numbers are never read; on
  resolve it flashes "✓ Data up to date (just pulled)" (or the honest skip
  / error note), `router.refresh()`es the server component with the
  just-pulled data, and closes. A slim sticky strip under the Topbar
  always shows the strip state + the manual **Pull now** button.

**The 90 s cap (both ends, the "never hold the page hostage" rule):**
- SERVER — `MAX_PULL_MS` (`REFRESH_PULL_MAX_MS`, default 90 s): a
  single refresh-triggered pull that's still running at the cap returns
  `{pulled:false, runningInBackground:true, reason}` (NEVER a fake
  success) and the pull KEEPS RUNNING in the background — the response
  races the cap, but the lock is released only when the pull SETTLES
  (never at the cap; the single-writer rule holds for the whole
  Meta→DB write), so the data lands and the next refresh / 60 s tick
  shows it.
- CLIENT — `DataPreloader` + the pipeline `PipelinePullButton` both
  enforce the same 90 s max-wait (`AbortController` aborts the request;
  an honest "running in the background" note replaces the fake
  spinner), so no client-side path holds the page open past the bound.

**Tests (`test/refresh.test.ts`, 7 cases at the proven d14 boundary —
fresh temp DB + DEMO_USER session + `globalPrisma` reset, only
`pullAllAccounts` mocked so no real Meta):**
1. slow-pull cap: a mocked 500 ms pull under a 150 ms cap → `pulled:false`
   + `runningInBackground`, never a fake success; the data lands on the
   next refresh (the lock released when the bg pull settled is proven by
   the follow-up forced pull answering `pulled:true`).
2. role-gating: unknown-email session → 401, a `viewer` user (no
   `pull_meta`) → 403 — neither ever reaches Meta.
3. throttle: two auto pulls inside the 5-min min gap → the 2nd skips
   Meta ("throttled"), `force:true` still pulls (2 Meta calls, not 3).
4. preloader source contract: the client-side 90 s cap + AbortController
   + the honest background/abort notes are wired in `DataPreloader.tsx` +
   `PipelinePullButton.tsx` + the route (asserted on source, the D-12
   precedent — client-component timing logic is not hermetically
   testable, the contract text is).
The pipeline page gained the manual "Pull now" button
(`PipelinePullButton`, posts `force:true` for the page's client — the
dashboard's preloader already had its own).

**Guardrails honoured:** the pull path reuses the EXISTING
`pullAllAccounts` + `acquirePullLock` primitives (no second Meta path, no
new quota class); throttle + lock mean a 60 s refresh tick is bounded to
one real pull per account per 5 min (force-bypass is an explicit user
act); the 90 s caps bound both the request open-time AND the UI
wait-time without canceling the background write; `.env` / `dev.db` /
`.next` / scratch stay out of commits; typecheck 0 · build 0 · full
suite green.

## D-23 — dedicated platform-leads tabs for Lovable + TagMango via a shared platform-leads module (2026-11-24)

**The ask:** Lovable + TagMango get dedicated receipt-level tabs the same
way the Flexi Leads tab exists — but through a SHARED platform-leads
module, not 3 copies of flexiLeads.ts.

**The key design fact:** the three platforms have DIFFERENT raw shapes —
flexifunnels + lovable are FLAT (a registration-form POST; identity +
UTMs + custom answers at the top level, reuse the D-19
`flexiFormFieldsFromRaw` extractor), tagmango is NESTED
(`{ event, order:{ id, amount, product, email, phone } }` → identity from
`order.*`, value from `order.amount`, txn from `order.id`, kind from the
top-level `event`). So the per-platform reading is isolated in a tiny
`PlatformFieldSpec` object; everything else (ad-account attribution, the
ad-account filter, KPIs, receipt table, PII masking) is SHARED and
platform-independent.

**What was built:**
- `src/lib/platformLeads.ts` (NEW) — the shared `platformLeadsReport(
  prisma, { platform, clientIds, adAccountId?, session, limit? })` core +
  the 3 field specs (`PLATFORM_SPECS`: flexifunnels / lovable / tagmango):
  - **flexifunnels** reuses `flexiFormFieldsFromRaw` (the D-19 one-
    source-of-truth extractor — the report + adapter + lead-view card
    never re-derive the shape) with the exact pre-D-23 chip-exclusion
    set (page-context / UTM-extra keys stay out of the chips), so
    `/flexi-leads` is byte-for-byte regression-free;
  - **lovable** — the flat registration form (D-21): a form POST is a
    `registered` lead, NEVER a payment (value/txn are always null),
    page-context keys are Lovable's own flat names (`referrer`,
    `page_url`, …);
  - **tagmango** — the nested order envelope: `order.completed` →
    payment_success, `order.refunded` → refund, `order.started` →
    "other" (a CHECKOUT, never a payment); `order.*` fields other than
    identity/value/txn surface as chips (e.g. `product`).
  - PII guard: for a `maskPhone` role, phone- / email-LOOKING values in
    the custom answers are masked too (the ticket's "custom answers
    shown as-captured EXCEPT values that look like PII" rule) — never a
    raw phone leak through a "form answer".
- `src/lib/flexiLeads.ts` — now a THIN wrapper: `flexiLeadsReport` =
  `platformLeadsReport(platform:"flexifunnels")`; the public types
  (`FlexiLeadRow`, …) are re-exported aliases, so the old call sites +
  tests are unchanged.
- `src/app/components/PlatformLeadsView.tsx` (NEW) — the ONE shared
  screen (server component): session/client-set/ad-account resolution
  exactly like the original flexi page, Topbar (the existing
  `?adAccount=` dropdown = the filter, zero new filter UI), AutoRefresh
  60 s, KPI row, receipt table (the event badge gains the value+txn
  line for nested platforms) + the raw-payload `<details>`, and the two
  empty states.
- `src/app/lovable-leads/page.tsx` + `src/app/tagmango-leads/page.tsx`
  (NEW) — thin routes, each one `<PlatformLeadsView platform=… sp=…/>`;
  `src/app/flexi-leads/page.tsx` refactored onto the same view.
- `Sidebar` — two Reports-section entries next to "Flexi Leads".

**No new adapter needed:** `lovable` was already registered in D-21
(`fb47ee5`: `ADAPTERS.lovable` + `UNSIGNED_ONLY` + the extractor
reuse), so the ticket's "verify + add if missing" step verified
present — receipts parse.

**Guardrails honoured:** NO schema change (every value already on disk:
`WebhookLog.rawPayload`, `Event.rawPayload.meta`, `Lead`, `Touchpoint`,
Ad/AdSet/AdAccount); the module is READ-ONLY (writes nothing — no
pull-row/fixed-point writes; WAL stands, one writer, no `next dev`
next to prod); `.env`/`dev.db`/`.next`/scratch stay out of the commit;
phone/email masked per the existing `maskPhone` rule + the PII-looking
custom-value mask for masked roles.

**Tests** (`test/platformLeads.test.ts`, 11 cases at the freshDb
boundary): tagmango order.completed/refunded/started → the 3 kinds +
value/txn from `order.*`; lovable flat registration → identity + UTM
+ registered (never a payment); flexi parity through the shared
builder; the ad-account filter (a UTM ad-set match is kept for that
account, excluded for another; unmatched dropped when filtered,
counted in the KPI when unfiltered); an unparseable body → an honest
row (no crash); maskPhone on all 3 platforms (identity + lead +
PII-looking custom answers; as-captured for an unmasked role). The
existing `test/flexiLeads.test.ts` stays green through the thin
wrapper (no regression).

## D-24b — CashFree + Lovable cross-platform attribution: a CashFree receipt inherits the matched lead's UTM + ad account (2026-11-26)

**The ask (the PO's exact complaint):** the Lovable connection shows
receipts with UTM + ad account resolved; the CashFree connection shows
"no events yet". When a Lovable-sourced lead pays via CashFree, that
payment receipt must ALSO show the lead's UTM + ad account (not blank).
`platformLeadsReport` read UTM from the PAYLOAD only; CashFree payloads
carry no UTM of their own, so every CashFree receipt showed "no UTM /
organic · unmatched".

**What landed (all in the D-23 shared builder — no new screen copies):**
- `CASHFREE_SPEC` (NEW in `src/lib/platformLeads.ts`): identity from
  customer details (defensively reads BOTH the G4-era camelCase shape
  already on disk AND the real Cashfree snake_case nested shape
  `data.payment`/`data.order`/`data.customer_details`), the event kind
  from the status/type (`PAID`→purchase, `FAILED`/`USER_DROPPED`→payment
  failed, `REFUNDED`→refund), the value in **RUPEES** (real Cashfree is
  two-decimal rupees, not paise — a 100× revenue-KPI trap), the txn id
  from the gateway's own `cf_payment_id`/`cf_refund_id` (the ingest dedup
  key) → G4 flat `transactionId` → order ids.
- **D-24b task 1 (CashFree UTM, two sources, fallback order):**
  1. `raw.notes` (a JSON object OR a JSON string — the task-5 PO spec;
     parsed by the now-exported `notesRecord` helper shared with the
     Razorpay adapter) → UTM source = **"notes"**;
  2. else the matched lead's MOST RECENT UTM-carrying Touchpoint at or
     before the receipt (batched in a new Pass 1.5, gated on the new
     `spec.inheritLeadUtm` flag — cashfree-only) → UTM source = **"lead"**;
  3. else nothing — the row's UTM stays empty (honest "—", never faked).
- **D-24b task 2 (cross-platform ad-account inheritance):** the
  inherited UTM re-runs the SHARED UTM ad-account match (path 1) BEFORE
  the meta-touchpoint fallback (Pass 2), so a Lovable lead's CashFree
  payment resolves to the SAME ad account the lead's original ad-click
  came from — proven by the cross-consistency test (the inherited ad-set
  id's account == the lead's ad-click touchpoint's account, via "utm"
  not "meta_touchpoint").
- **D-24b task 3 (the indicator + the tab):** the receipt row gains
  `utmOrigin` ("notes"/"lead"/undefined→"—"), shown ONLY on the
  CashFree tab (the other platforms carry native UTM — the indicator
  would be noise there): a "UTM inherited from lead's touchpoint"
  badge / a "UTM from notes" badge / an honest "UTM: —". The `/cashfree-leads`
  tab (a thin route over the same shared view) + the Sidebar entry are
  NEW — D-23 shipped only the Lovable + TagMango tabs.
- **D-24b task 4 (the "no events yet" diagnosis):** the CashFree empty
  state is now diagnostic — the 3 causes the PO checks, rendered ONLY on
  the cashfree platform: (1) CashFree dashboard webhook URL is not
  pointed at this connection's inboundUrl ("—" in last-received means
  never received), (2) the webhook signing secret doesn't match — the
  verifying secret is the connection's `endpointSecret` (D-13), i.e.
  `CASHFREE_WEBHOOK_SECRET` provisioned on the connection, so a
  mismatch → "verification failed" in the log, not "no events", (3)
  simply no live CashFree payment has been made yet (0 events = 0
  payments, not a bug).
- **D-24b task 5 (the PO's checkout-side spec — NOT built, just
  specified):** the FML New checkout (FlexiFunnels/Pabbly stack, outside
  this repo) must pass UTM into Cashfree `notes` at payment creation:
  `notes: JSON.stringify({ utm_source, utm_medium, utm_campaign,
  utm_term, utm_content, utm_id, phone, email, name })`. Until it does,
  task 1's lead-touchpoint fallback covers the UTM.

**Guardrails honoured:** READ-ONLY (Pass 1.5 + the new spec write
nothing — no pull rows, no fixed-point writes, WAL stands, one DB
writer, no `next dev` next to prod); PII — the inherited UTM + ad
account come from already-stored Touchpoints, and the custom-field
phone/email-looking mask (spec 5.10) still applies per session; no
`.env`/`dev.db`/`.next`/scratch in the commit; the existing Lovable /
TagMango / FlexiFunnels tabs are untouched (the inherit pass is
gated on `spec.inheritLeadUtm`, cashfree-only — the D-23 11 tests +
the `flexiLeads` wrapper suite stay green; the D-23 spec-table test
updated from "all 3" to "all 4").

**Tests** (`test/cashfree.test.ts`, 5 cases at the freshDb boundary +
the updated `PLATFORM_SPECS` case in `test/platformLeads.test.ts`):
case 1+4 the cross-consistency proof (a no-notes receipt matched to a
Lovable lead → the lead's Touchpoint UTM + the SAME ad account as the
lead's ad-click touchpoint, attribution "utm", `utmOrigin="lead"`);
case 2 notes UTM wins over the lead's touchpoint (`utmOrigin="notes"`;
the notes-only term matches no pulled ad → honestly "unmatched", not
guessed); case 3 no notes + no lead → empty UTM + "unmatched" + no
indicator (never faked); the REAL nested Cashfree payload shape
(`data.payment`/`order`/`customer_details`) parses — value in rupees,
txn from `cf_payment_id`, kind from `PAYMENT_SUCCESS_WEBHOOK`; the
/cashfree-leads empty-state 3-cause note + the indicator are asserted
on the view source (the D-22/D-12 source-contract precedent).

## D-25 — clean test/replay data from the DB: 2-layer safe/scoped delete, pull rows untouched (2026-11-27)

**The ask:** the live DB carries test/replay ingest data (debug receipts,
`_test`/`replay` payloads, a bulk of "Hot" leads) that pollutes the
dashboard. Remove it SAFELY — a dry-run first, a confirmed delete after PO
approval, and the G1/G4 **pull rows** (Ad / AdSet / AdCampaign / Creative /
Spend / FxRate / LiveRange) NEVER touched.

**The tool (`scripts/clean-test-data.ts`, `pnpm clean:test-data`):**
- **LAYER 1 — DRY RUN (default, writes 0):** identifies + lists the test sets
  to `.d25-dryrun.txt` (gitignored), count + first-5 samples per type, phones
  masked to last-4. Ends with the exact delete plan + a
  `PO: review …, then run pnpm clean:test-data --apply` line.
- **LAYER 2 — `--apply` (PO-gated, local-only):** re-identifies the same
  sets, prompts the PO to type exactly `DELETE CONFIRMED` on stdin (a
  second confirmation step, not just the flag), then in one transaction:
  writes ONE `AuditLog` row FIRST (`action=delete`, `entity=clean_test_data`,
  `entityId=d25-batch`, the planned counts + the pull-row baseline in
  `details`), then deletes in FK-safe order — outbound → payment → event →
  lead → webhooklog — then re-reads the pull-row counts and FAILS LOUD
  (`process.exitCode=1`) if any pull table changed. Appends the before/after
  result to `.d25-dryrun.txt`.

**What counts as "test" (the marker criteria, exactly):**
- **test receipt** = `WebhookLog` where `platform='debug'` OR `rawPayload`
  contains `_test` OR `replay`.
- **test event** = `Event` whose `webhookLogId` is a test receipt.
- **test lead** = a `Lead` with **≥1 test event AND 0 non-test events** — i.e.
  a lead ONLY test events created. A lead with even one real event is
  **NEVER** touched; a bare 0-event lead is **preserved** (it has no test
  event to remove).
- **test payment / outbound** = only those whose `leadId` is a test lead.

**The strict rule makes the delete conservative by design.** The ticket's
CONTEXT hypothesis ("146 Hot = bulk test/replay") does NOT translate to 146
deletions: in the live DB every lead that carries a test event ALSO carries a
real event (each is mixed: 1 test + 1 real), so the "zero non-test events"
rule yields **0 test leads**. The safe outcome is therefore:

| type | marker | delete |
|---|---|---|
| webhooklogs | 42 (platform=debug OR `_test`/`replay`) | **42** |
| events | `webhookLogId` in the 42 | **22** |
| leads | test-events-only (strict) | **0** |
| payments | leadId in test-lead set | **0** |
| outbound | leadId in test-lead set | **0** |
| **total** | | **64 rows** |

Pull-row baseline (read-only, must stay byte-identical):
`Ad 4214 · AdSet 1349 · AdCampaign 352 · Creative 4214 · Spend 4214 ·
FxRate 5 · LiveRange 24`. `Touchpoint` rows (17) are preserved — they are
ad-click records, not test data.

**Guardrails honoured:** dry-run writes 0; the destructive path is double-
gated (the `--apply` flag + the typed `DELETE CONFIRMED`); deletion + audit
commit atomically in one transaction; pull rows are read before/after and a
mismatch hard-fails; `.d25-dryrun.txt` is gitignored (never in the commit);
no `.env`/`dev.db`/`.next`/scratch in the commit; never `next dev` next to
prod.

**Status:** the DRY RUN is committed evidence (`.d25-dryrun.txt`: 42 receipts
+ 22 events, 0 leads/payments/outbound; pull-row baseline captured). The
`--apply` delete is a **local PO-gated** operation (the ticket: "the actual
`--apply` run is a local-only operation — the script is committed, the
deletion result is recorded in docs, not the script's output"), so this commit
ships the tool + the dry-run evidence + the docs; the PO runs
`pnpm clean:test-data --apply` and records the post-clean totals.
**VERIFY:** `pnpm typecheck` 0 · `pnpm test` 362/362 · `pnpm build` 0.

## D-25b — clean the G4/D-04 replay-fixture leads that D-25's strict rule skipped (2026-11-27)

**The ask:** D-25's strict "zero non-test events" rule found **0 test leads**
(because every lead that carries a test event ALSO carries a real event — mixed
sets), so D-25 deleted only 42 webhooklogs + 22 events (64 rows) and skipped
all leads. The fixture leads (G4 Payer, G4 Funnel, D18 Proof, the
sequential-phone leads under `cl_upcurvv`) are **test/replay evidence** that
should be removed to clean the dashboard — but they were not caught by D-25's
marker because the criterion was too narrow.

**The tool (`scripts/clean-fixture-leads.ts`, `pnpm clean:fixture-leads`):**
- **LAYER 1 — DRY RUN (default, writes 0):** identifies + lists the fixture
  leads to `.d25b-dryrun.txt` (gitignored), mask phones last-4, show child-row
  counts per table (Event, Payment, OutboundEvent, Touchpoint, Task, Note, Call),
  and the pull-row baseline. Ends with the exact delete plan + the typed-
  confirmation instruction.
- **LAYER 2 — `--apply` (PO-gated, local-only):** same safety protocol as
  D-25 — typed `DELETE CONFIRMED` + one AuditLog row FIRST + FK-safe delete
  order (Task → Note → Call → Touchpoint → OutboundEvent → Payment → Event →
  Lead) + pull-row byte-identical verify.
- **`--include-recorded` flag:** also deletes the 5 RECORDED-ONLY leads (4
  `name=test`/phone `+916376806217` + `Xacq Integration Test`/phone
  `+919876543210`). Default: NOT deleted; PO decides explicitly.

**Fixture-marker criteria (the ticket's EXACT markers):**
- **WILL-DELETE** (name OR email OR phone, any match):
  - `name IN ('G4 Payer', 'G4 Funnel', 'D18 Proof')`
  - `email LIKE '%@x.com' OR '%@example.com' OR 'g4_%' OR 'g4f_%' OR 'd18proof%'`
  - `phone LIKE '+9198123400%'` (the sequential G4 fixtures, 0001–0993)
  - `phone = '+919812345678'` (D18 Proof phone)
  - **EXCLUSION:** a lead that matches `@example.com` but is in the
    RECORDED-ONLY set (Xacq Integration Test) is NOT will-delete.
- **RECORDED-ONLY** (do NOT auto-delete; list for PO decision):
  - `name = 'Xacq Integration Test'` (phone `+919876543210`)
  - `name = 'test' AND phone = '+916376806217'` (4 rows on 2 clients)

**DRY-RUN FINDING (the committed evidence, `.d25b-dryrun.txt`):**

| type | count |
|---|---|
| will-delete leads | **14** |
| events (will-delete) | 129 |
| payments (will-delete) | 45 |
| outbound (will-delete) | 50 |
| touchpoints (will-delete) | 3 |
| tasks / notes / calls | 0 |
| **total rows** | **241** |
| recorded-only (4 test + 1 Xacq Integration Test) | **5** (0 child rows) |
| cl_abhishek-pal-fml real leads (after exclude) | **148** |

Pull-row baseline: `Ad 4214 · AdSet 1349 · AdCampaign 352 · Creative 4214 ·
Spend 4214 · FxRate 5 · LiveRange 24`. `Touchpoint` rows that are NOT on a
fixture lead are NEVER touched.

**Why 14 leads and not the 153 abhishek Hot leads:** D-25's strict rule would
need an explicit "fixture-lead" marker to avoid deleting real user data. The
ticket's markers are conservative — they target ONLY the leads whose name,
email, or phone match the G4/D-04 replay-test fixture patterns (the `@x.com`
emails, the `+9198123400%` sequential phones, the `Rakesh Kumar`/`Rohit Iyer`/
`Priya Nair` known fixtures). Every real abhishek lead that doesn't match any
marker is preserved.

**Guardrails honoured:** dry-run writes 0; the destructive path is double-
gated (the `--apply` flag + the typed `DELETE CONFIRMED`); the optional
`--include-recorded` is a third gate; deletion + audit commit atomically in one
transaction; pull rows are read before/after and a mismatch hard-fails; child
rows are deleted in FK-safe order (no `onDelete: Cascade` on Lead children);
`.d25b-dryrun.txt` is gitignored (never in the commit); no `.env`/`dev.db`/
`.next`/scratch in the commit; never `next dev` next to prod.

---

## D-29 — auth middleware was 307-redirecting the PUBLIC ingress routes to /login (2026-11-30)

**The bug (production-breaking, root-caused on the live host):** D-26 added
`src/middleware.ts` protecting ALL routes. Its public allowlist was only
`/login`, `/api/auth/*`, `/favicon.ico` — so EVERY other path, including the
public ingress endpoints, got `NextResponse.redirect("/login")` (HTTP 307)
whenever there was no `xacqora_user` cookie. Verified live:
`curl /xt.js` → 307. The consequence: external providers (CashFree,
FlexiFunnels, Lovable, Pabbly, Razorpay, TagMango), the cross-origin `xt.js`
POST to `/api/ingest`, and the device-tracker POST to `/api/tracker/ingest`
ALL received a 307 — so **no webhook events ever landed** and the tracking
scripts never loaded. This is why the CashFree "Test & Edit URL" returned 307
twice and `/cashfree-leads` showed "no received events" (the receipts that did
appear were the G4 replay rows, not live provider traffic).

**The fix (`src/middleware.ts`): expand the public ingress allowlist.** The
paths that EXTERNAL providers / third-party pages / browser scripts hit (not
our logged-in users) are now let through WITHOUT an auth cookie, via a small
prefix/exact-match helper:

- **EXACT**: `/login`, `/xt.js`, `/tracker.js`, `/_next/static`,
  `/_next/image`, `/_next/data`
- **PREFIX**: `/api/auth`, `/api/webhooks`, `/api/ingest`,
  `/api/tracker/ingest`

Deliberate guardrail: a bare `"/"` is **never** an allowlist entry (it would
match every path and silently open the whole app). Only the specific API
families above are public; every other app screen (`/`, `/leads`,
`/cashfree-leads`, `/admin`, `/reports`, …) still 307-redirects to `/login`
when unauthenticated. The `xt.js` / `tracker.js` / `_next/*` static files are
also excluded from the middleware matcher outright (they're static assets), so
they never even reach the auth logic.

**Why this does NOT weaken auth:** opening the path in the middleware does
not touch per-route security. `/api/webhooks/[platform]` still runs the
platform adapter's signature / shared-secret verification (CashFree
`cf-signature` HMAC, Razorpay `x-razorpay-signature`, D-13 per-connection
secret, D-18 unsigned platform) and the per-conn rate limit; `/api/ingest`
still enforces the ingest token + rate limit; `/api/tracker/ingest` still
enforces its per-project rate limit. An unauthenticated caller reaching the
route still gets rejected (bad signature → 502, bad token → 401/403) — they
simply get a real HTTP answer instead of a 307 to a login page.

**Verified (live, no cookie):** `GET /xt.js` → **200**; `GET /tracker.js` →
**200**; `GET /api/webhooks/cashfree` → **200** (no body, NOT 307);
`GET /api/ingest` → 405 (route exists, method not allowed, NOT 307);
`GET /api/tracker/ingest` → 405; `GET /api/auth/login` → 405. Protected:
`GET /leads` → **307 → /login**; `GET /` → **307 → /login**; `GET /admin` →
**307 → /login**; `GET /login` → 200. CashFree end-to-end: a **signed** test
POST to `POST /api/webhooks/cashfree?client=cl_fml-new&conn=<id>` with no
auth cookie → **HTTP 200, `status:"processed"`, 1 event + 1 lead** (the 307
is gone and per-connection signature verify still runs). `pnpm typecheck` 0 ·
`pnpm build` 0.

**Guardrails honoured:** only `src/middleware.ts` changed (plus docs);
`src/lib/session.ts` / `api-utils.ts` session resolution is untouched; no
`.env`/`dev.db`/`.next`/scratch in the commit; never `next dev` next to prod.
The CashFree signing-secret vs API-secret distinction stands (D-27): the
webhook verifies against the per-CONNECTION `endpointSecret`, not the `.env`
key.

---

## D-30 — make the CashFree adapter accept real webhooks: tolerant verify + dual-shape parse (2026-11-30)

**The premise (capture-first, NOT an over-fit):** D-29 proved the pipeline —
a verified CashFree-shaped event lands a receipt (WebhookLog `cmx2v4h3`,
"processed"). What's NOT yet proven is that a **genuine** CashFree webhook
verifies + parses: we do not have a captured real CashFree signature, and
CashFree's exact S2S signature scheme is unconfirmed. So D-30 does NOT
hardcode a single scheme or a single payload shape. Instead it makes both
`verify()` and `parse()` **tolerant**, and defers tightening to a live
capture (D-31).

**A — tolerant `verify()` (`src/lib/adapters/payments.ts`, always over the RAW body):**
CashFree sends the signature in the `cf-signature` header. Two schemes are in
the wild / unconfirmed, so accept **EITHER**, both HMAC-SHA256 over the **raw
request bytes** (`headers.rawBody` — the exact text the route stores; **never**
`JSON.stringify(parsed)`, which can re-order keys / reflow whitespace and
silently break the HMAC):
  - `expected1 = hmacHex(secret, rawBody)`            (no-timestamp scheme)
  - `expected2 = hmacHex(secret, ts + ":" + rawBody)` (the `cf-timestamp` scheme)
where `ts = headers["cf-timestamp"]` (only present in scheme 2). Both compared
timing-safe (`safeEqual`). `!secret` → `true` (unsigned dev default); missing
`cf-signature` or missing `rawBody` → `false` (can't verify without the exact
bytes). The module comment now says the scheme is "tolerant — confirm against a
live capture in D-30 verification" rather than asserting one.

**B — tolerant `parse()` (both shapes, correct status mapping):** detect shape,
extract:
- **Nested `data` envelope** (production / G4-era camelCase): `data.transactionId`,
  `data.orderId`, `data.amount`, `data.currency`, `data.status`,
  `data.customerDetails.{phone,name}`, `data.customerEmail`, `data.description`,
  top-level `eventDate`/`event_time`.
- **Flat spaced-key form** (the captured test sample — what CashFree's
  dashboard "Test Webhook" POSTs): `"Order ID"`/`"Transaction ID"` →
  `gatewayTxnId`; `"Final Amount Paid"` (preferred) else `"Product Price"` →
  `amount` (string → number); `"Currency"` upper-cased; `"Phone"`/`"Email"`/
  `"Customer Name"`/`"Product"`; `"Payment Status"` → status; `"Order Date"` →
  `occurredAt`.

**Status map (case-insensitive, real CF values + the placeholder):**
`SUCCESS/CAPTURED/PAID/COMPLETED → "paid"`; anything starting `REFUND →
"refunded"`; `FAILED/FAILURE/FAIL/CANCELLED → "failed"`; `PENDING` → "pending";
**`"order status"` (CashFree's test placeholder) → "pending"**; unknown →
"pending". Type is derived from status exactly as today:
`paid→payment_success`, `failed→payment_failed`, `refunded→refund`,
**`pending→checkout_started` (NON-terminal)** — the ingest's `isPayment`
excludes `checkout_started`, so a pending payment creates **no payment row and
no CAPI Purchase** (never a fabricated sale). Unmapped keys carry in `meta`
(the FlexiFunnels `meta` pattern — nothing lost; the full body stays on the
WebhookLog). `gateway:"cashfree"`, currency default "INR" unchanged.

**A3 — samples:** `CASHFREE_SAMPLE` is now the **flat spaced-key captured
shape** (the real thing the dashboard test sends); a second exported
`CASHFREE_NESTED_SAMPLE` keeps the production `data` shape so the tests cover
BOTH.

**Tests (`test/adapters.test.ts` + a D-27 regression fix in
`test/cashfree.test.ts`):**
- flat sample parses: `gatewayTxnId="5ffc2ea…"`, `amount=100` (Final >
  Product Price 118), `currency="INR"` (upper-cased from "inr"),
  `phone="1234567890"`, `email="someone@example.com"`, status "pending" from
  "order status", **type "checkout_started" (NOT payment_failed)** — the
  non-terminal, no-fabricated-purchase case; unmapped fields in `meta`.
- nested `CASHFREE_NESTED_SAMPLE` still parses identically to before
  (back-compat: `payment_success`, txn `cf_txn_002`, amount 4999, identity
  from `customerDetails`).
- status map: SUCCESS/PAID→paid, FAILED→failed, REFUNDED→refunded, PENDING +
  "order status" + unknown → pending (with the matching type each).
- verify(): `hmacHex(secret, rawBody)` passes; `hmacHex(secret, ts:rawBody)`
  passes; wrong signature fails; missing `cf-signature` fails; missing
  `rawBody` fails; no secret → true (unsigned); HMAC is over the EXACT
  `headers.rawBody` bytes, not a re-stringified payload.
- **Pre-existing D-27 regression fixed (test-only):** `platformLeads.ts`
  defaults `hideUnmatched: true` for cashfree (D-27), which filtered out the
  unmatched receipts the D-24b `cashfree.test.ts` cases create → `.find()`
  returned `undefined` (3 failures on plain HEAD). The D-24b cases verify
  attribution/inheritance and MUST see the unmatched rows, so the 4
  `platformLeadsReport` calls there now pass `hideUnmatched: false`. This is a
  test-harness correction (no production behaviour changed), required for the
  "all tests green" gate.

**Companion note (a 1-line D-27 fix, kept in its own commit, NOT mixed into
A):** the admin "Test" route (`src/app/api/admin/webhooks/[id]/test/route.ts`)
signed the CashFree sample but did not set `headers.rawBody`, so it now fails
the raw-body-only `verify()`. The production `/api/webhooks/[platform]` route
ALWAYS sets `headers.rawBody = rawBody` (that's the real path), so the route
companion fix adds the same line to the D-27 test route so a signed test POST
verifies identically to a real one.

**Gate (A5):** `pnpm typecheck` 0 · `pnpm build` 0 · `pnpm test` green
(`test/adapters` 29/29 · `test/cashfree` 5/5 · `test/ingest` 8/8; full suite
337/338 with one pre-existing **flaky** `pull-scheduler` failure that passes in
isolation — parallel-interference, unrelated to this change). No
`.env`/`dev.db`/`.next`/scratch in the commit.

**PART B (separate commit) — the `PUBLIC_BASE_URL` trap:** the `.env` currently
points `PUBLIC_BASE_URL` at the NAMED tunnel `https://xacqora-track.xaccq-track.com`
whose domain (`xaccq-track.com`) is **not registered in the Cloudflare
account** (nslookup = Non-existent), so it does NOT resolve. Because
`resolveWebhookBase()` uses `PUBLIC_BASE_URL`, any "Refresh URLs" or new
connection would point at that dead host. PART B re-points it to the **live
quick-tunnel host** (which rotates on every cloudflared restart — re-verify
before paste) and refreshes the active connections' inboundUrls. The `.env`
edit is local-only (gitignored); the committed doc notes the key stays empty in
`.env.example` (values are never committed).

**Next gate = PART C (PO, in the CashFree dashboard):** point the webhook URL
at the live `cmwvtrsn70011izp8r2m99eru` inboundUrl, events =
`payment.success` + `payment.failed` (+ refund if available), then "Send Test
Webhook" / drive one REAL test payment (with UTM for attribution) → a receipt
lands in `/cashfree-leads` with phone/email/amount/UTM/ad account +
`lastReceivedAt` moving. If it still "verification failed", the NEWEST
`WebhookLog` row's `cf-signature` header is the capture that lets a follow-up
**tighten** `verify()` to the exact scheme (confirm `parse()` against the real
body).

---

## D-31 — CloudFlare quick-tunnel self-heal: one command re-points + verifies every webhook / .env / dashboard URL (2026-11-30)

**The problem (inherent to FREE quick tunnels, not an app bug):**
`cloudflared tunnel --url http://localhost:3000` hands out a FREE
`*.trycloudflare.com` subdomain that **ROTATES on every cloudflared restart,
machine reboot, or crash**. Three places all remember ONE specific subdomain
string: (1) `.env` `PUBLIC_BASE_URL`, (2) every active
`WebhookEndpoint.inboundUrl` (6 rows), and (3) the URL pasted into the
CashFree dashboard (Cracckify + test). The moment the tunnel rotates, all
three point at a **dead subdomain** → external providers hit that host →
Cloudflare returns HTTP 404 ("…trycloudflare.com page can't be found") →
CashFree shows "no received events". A brand-new subdomain can ALSO 404 for a
few minutes even while cloudflared is running, because the Cloudflare edge is
still propagating the new name. D-29/D-30 are FINE — the verified CashFree
event lands a receipt locally; the CLOUDFLARE LAYER is what breaks.

**The self-heal (`scripts/point-tunnel.ps1`, `pnpm tunnel:point` /
`pnpm tunnel:start`):** ONE repeatable command that, on every rotation /
reboot, re-syncs all three places to the current live host and proves it is
reachable:
- **no-arg (full auto):** stop any running cloudflared, start a fresh quick
  tunnel, capture the free URL it prints (poll both the stdout + stderr logs),
  then re-point.
- **`<LIVE-HOST>` arg (manual):** re-point everything at a host you already
  see running (no new tunnel started).

Both modes end the same way: (1) update `.env` `PUBLIC_BASE_URL` in place
(all other `.env` keys untouched), (2) re-point every ACTIVE
`WebhookEndpoint.inboundUrl` via `pnpm webhooks:refresh-url <host>` (explicit
base; **idempotent**), (3) verify reachability (`GET {host}/xt.js` until 200,
retrying for the edge-propagation lag), (4) print the fresh dashboard URLs to
paste (CashFree Cracckify + test, and a pointer to the full 6-row list).

**Within quick-tunnel this is a SELF-HEAL loop, not a permanent fixed URL.**
A stable non-rotating host still needs a registered domain (a NAMED tunnel)
or Vercel (G10).

**Two Windows/PowerShell fixes applied to the ticket's verbatim script (the
flow is otherwise unchanged):**
- `Start-Process -RedirectStandardOutput/-RedirectStandardError` **cannot point
  both at the same file** (throws on Windows) — split into
  `cloudflared-quick.out.log` + `.err.log`, and poll **both** (cloudflared
  prints the free URL to **stderr**).
- `[System.IO.File]::ReadAllText` takes an **exclusive** read handle and fails
  while cloudflared is still writing the redirect file — the log reader now
  opens it with `[System.IO.FileShare]::ReadWrite` so the poll loop can read
  the in-flight file.

**Verified (this session):**
- **Run 1 (auto, fresh tunnel):** new host `attend-barely-mounting-sticky` →
  `.env` re-pointed + **all 6 active DB rows updated (`updated=6 unchanged=0`)**;
  reachability loop retried through the Cloudflare edge 404 lag (30 attempts,
  the documented "wait a couple of minutes" case for a brand-new subdomain);
  the dashboard URLs printed.
- **Run 2 (idempotency, `pnpm tunnel:point <same-host>`):** `updated=0
  unchanged=6` — re-pointing at the same host changes nothing. A standalone
  `pnpm webhooks:refresh-url <same-host>` re-run: `updated=0 unchanged=6`,
  no errors.
- prod still healthy: `GET localhost:3000/xt.js` → 200 (the external 404 is
  edge-lag, not an app fault).
- `powershell ... ParseFile` on `scripts/point-tunnel.ps1` → **PARSE CLEAN
  (0 errors)**; `Get-Command .\scripts\point-tunnel.ps1` resolves it as an
  `ExternalScript`.

**Guardrails honoured:** the committed `.ps1` is the self-heal (no secrets, no
`.env` value in it — it READS `.env` at runtime); the `.env` edit is local-only
(gitignored, never committed); no `dev.db`/`.next`/scratch in the commit;
never `next dev` next to prod. The transient `prisma: "Response from the
Engine was empty"` seen in one run was a `$disconnect()` teardown race in the
standalone D-13a refresh script (not touched by D-31) and did not recur on a
clean re-run.

**Permanent fix (documented, NOT built — the named-tunnel path, for a future
session once the PO gets a domain):**
1. Add a domain to the CloudFlare account (DNS) — or buy one.
2. `cloudflared tunnel login` → `cloudflared tunnel create xacqora-track`
   (id) → `cloudflared tunnel route-dns xacqora-track.xaccq-track.com <id>` →
   `cloudflared tunnel run xacqora-track` (fixed, no rotation).
3. Set `.env` `PUBLIC_BASE_URL` to `https://xacqora-track.xaccq-track.com`,
   run `pnpm tunnel:point` once, and the CashFree URL stops rotating.
   (The named tunnel `xacqora-prod` already exists but its DNS did not
   resolve because `xaccq-track.com` is not registered in the account.)

---

## D-32 — point-tunnel.ps1 becomes ARG-ONLY (no auto-start) (2026-11-30)

**The ask:** D-31's self-heal (`scripts/point-tunnel.ps1`) had a no-arg mode
that **auto-started a fresh cloudflared quick tunnel** and re-pointed
everything at it. In practice the PO usually has a tunnel ALREADY running and
just wants to re-point the URLs to it; the auto-start can **disturb / replace
a running tunnel** (it first stops any cloudflared process, then starts a new
one). D-32 makes the script **ARG-ONLY**: it only re-points at a host the PO
supplies. No-arg now just **prints the instructions** (start the tunnel →
copy its URL → re-run with it) and exits **0 without starting anything**.

**What changed (`scripts/point-tunnel.ps1`, same two `package.json` entries):**
- **Removed** D-31's `Get-Fresh-CloudFlared-Host` auto-start mode entirely.
- **No-arg** (`pnpm tunnel:point` / no arg): print the steps (`pnpm
  tunnel:start` / `cloudflared tunnel --url http://localhost:3000` → read the
  URL cloudflared prints → `pnpm tunnel:point <that-URL>` → update the 2
  CashFree dashboard URLs → drive a real payment) + the "a tunnel is already
  running? copy its URL and re-run" hint, then `exit 0`.
- **Arg mode** (`pnpm tunnel:point <LIVE-HOST>`): normalize the host (accept
  with or without `https://`, strip trailing slash), update `.env`
  `PUBLIC_BASE_URL` in place, re-point every ACTIVE
  `WebhookEndpoint.inboundUrl` via `pnpm webhooks:refresh-url <host>`
  (idempotent), verify reachability (`GET {host}/xt.js` until 200, retrying
  for the Cloudflare edge-propagation lag), then print **ALL** the dashboard
  URLs + which 2 to update:
  - `[UPDATE]` **CashFree-Cracckify** → `…/api/webhooks/cashfree?client=cl_fml-new&conn=cmwvtrsn70011izp8r2m99eru`
  - `[UPDATE]` **CashFree-test** → `…/api/webhooks/cashfree?client=cl_fml-new&conn=cmx092w6k000vizs0yjlq9p2d`
  - `[info]` flexi / lovable / tagmango were re-pointed in the refresh (no
    dashboard URL to paste; the app UI Admin → Webhooks & API keys shows them).

**One deliberate deviation (flagged):** the ticket's verbatim arg code strips
the scheme and says `# keep scheme`, but the script's own VERIFY requires BOTH
`pnpm tunnel:point https://foo` AND `pnpm tunnel:point foo` to work. A bare
`foo` left scheme-less would feed `webhooks:refresh-url` / `.env` / the
printed dashboard URLs a scheme-less base → non-pasteable inboundUrls. So the
implemented script normalizes (accept with-or-without-scheme) and passes the
`https://`-prefixed host to `.env` + `refresh-url` + the printed URLs, keeping
the DB inboundUrls identical to the paste-ready dashboard URLs.

**Verified (this session):**
- **No-arg:** prints the instructions, `exit 0`, and does NOT start cloudflared
  (cloudflared proc count unchanged) and does NOT touch `.env` / DB.
- **`pnpm tunnel:point https://d32-normalize.trycloudflare.com`** (with
  scheme): re-pointed `.env` + all 6 DB rows; a re-run is `updated=0 unchanged=6`
  (idempotent).
- **`pnpm tunnel:point d32-noscheme`** (no scheme): normalized to
  `https://d32-noscheme`, re-pointed `.env` + all 6 DB rows identically.
- `powershell … ParseFile` on `scripts/point-tunnel.ps1` → **PARSE CLEAN
  (0 errors)**.
- The PO's real CashFree capture (`cmx47q75`, flat "Test Webhook" form,
  "payment status":"order status" placeholder) is the D-31 capture that
  tightens the D-30 tolerant `verify()` — D-32 is purely the arg-only UX
  refinement and touches no adapter/ingest/DB logic.

**Guardrails honoured:** the committed change is `scripts/point-tunnel.ps1`
(the arg-only version) + the 3 docs; `package.json` is **unchanged** (the two
`tunnel:*` entries stay as-is — they already forward the arg to the script).
No `.env`/`dev.db`/`.next`/scratch in the commit; the `.env`/DB re-points
during testing are local runtime state (restored to a live host), never
committed.

**Commit:** ONE `[REVIEW]` commit — `scripts/point-tunnel.ps1` + DECISIONS.md
D-32 + SESSION_REPORT.md + GOLIVE_STATUS.md. No `package.json` change.
