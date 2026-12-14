/**
 * Meta Marketing API pull (spec 5.7).
 *
 * Scheduled every night + every 3h during the day (src/jobs/pull-scheduler.ts,
 * run via `pnpm jobs`). Pulls campaigns, ad sets, ads, creatives, and DAILY
 * insights per ad (spend, impressions, reach, clicks, link clicks, ThruPlays).
 * Spend is stored in BOTH the ad-account currency and INR using a STORED DAILY
 * FX rate (spec 5.7) — see fx-store.ts.
 *
 * Design:
 *   - `pullAdAccount()` does the real HTTP against the Marketing API.
 *   - `simulatePull()` generates a deterministic fixture ad-account tree.
 * Both write through `upsertPulled()` so the DB layer is identical.
 */
import { PrismaClient } from "../prisma";
import { storeSpendRow } from "../fx";
import { resolveDayRates } from "../fx-store";

export interface PulledAd {
  adId: string;
  adsetId: string;
  campaignId: string;
  adsetName?: string | null;
  campaignName?: string | null;
  name: string;
  status: string;
  creative?: { type: string; thumbnailUrl?: string | null; url?: string | null; videoId?: string | null };
  day: string; // "YYYY-MM-DD"
  spend: number; // native currency
  impressions: number;
  reach: number;
  clicks: number;
  linkClicks: number;
  thruPlays: number;
  metaConversions: number;
  /** v25: the ad's own landing/destination URL (separate from creative.url). */
  adDestinationUrl?: string | null;
}

export interface PullResult {
  adAccount: { metaId: string; name: string; currency: string; lastPulledAt: string };
  campaigns: number;
  adSets: number;
  ads: number;
  spendRows: number;
  fxRates: { day: string; rate: number }[];
  fxLiveFills: number;
  simulated?: boolean;
  balance?: number | null;
  balanceNote?: string | null;
}

// ---------------------------------------------------------------------------
// DB write (shared by real + simulated pulls)
// ---------------------------------------------------------------------------
export async function upsertPulled(
  prisma: PrismaClient,
  clientId: string,
  metaAccountId: string,
  metaAccountName: string,
  currency: string,
  ads: PulledAd[],
  fxRates: Map<string, number>,
  fxLiveFills = 0,
  simulated = false,
  status: string = "ACTIVE",
  balance?: number | null,
  balanceNote?: string | null,
): Promise<PullResult> {
  const balanceWrite = balance != null ? { balance, balanceAsOf: new Date() } : {};
  let account = await prisma.adAccount.findUnique({ where: { metaId: metaAccountId } });
  if (!account) {
    account = await prisma.adAccount.create({
      data: {
        metaId: metaAccountId, clientId, name: metaAccountName, currency,
        displayOwnerName: metaAccountName, status,
        lastPulledAt: new Date(),
        ...balanceWrite,
      },
    });
  } else {
    account = await prisma.adAccount.update({
      where: { metaId: metaAccountId },
      data: {
        clientId, name: metaAccountName, currency, status, lastPulledAt: new Date(),
        ...balanceWrite,
      },
    });
  }
  const accountId = account.id;

  // Snapshot replace: delete previous spend rows for this account to prevent
  // double-counting on re-pulls.
  await prisma.spend.deleteMany({ where: { adAccountId: accountId } });

  const campaignIds = new Set<string>();
  const adsetIds = new Set<string>();
  let adCount = 0;
  let spendCount = 0;

  for (const a of ads) {
    campaignIds.add(a.campaignId);
    adsetIds.add(a.adsetId);

    await prisma.adCampaign.upsert({
      where: { metaId: a.campaignId },
      update: { status: a.status, ...(a.campaignName ? { name: a.campaignName } : {}) },
      create: { metaId: a.campaignId, adAccountId: accountId, clientId, name: a.campaignName ?? `Campaign ${a.campaignId}`, status: a.status },
    });
    await prisma.adSet.upsert({
      where: { metaId: a.adsetId },
      update: { ...(a.adsetName ? { name: a.adsetName } : {}) },
      create: {
        metaId: a.adsetId, adAccountId: accountId, campaignMetaId: a.campaignId,
        clientId, name: a.adsetName ?? `Ad set ${a.adsetId}`, status: a.status,
      },
    });

    // v25: upsert ad_destination_url from the Ad object.
    const adUpdate: Record<string, unknown> = { status: a.status, name: a.name };
    if (a.adDestinationUrl !== undefined) {
      adUpdate.adDestinationUrl = a.adDestinationUrl ?? null;
    }
    await prisma.ad.upsert({
      where: { metaId: a.adId },
      update: adUpdate,
      create: {
        metaId: a.adId, adAccountId: accountId, adSetMetaId: a.adsetId,
        clientId, name: a.name, status: a.status,
        adDestinationUrl: a.adDestinationUrl ?? null,
      },
    });
    adCount++;

    // Creative (one per ad; thumbnail for the report rows).
    if (a.creative) {
      const mediaData = {
        type: a.creative.type,
        thumbnailUrl: a.creative.thumbnailUrl ?? null,
        url: a.creative.url ?? null,
        videoId: a.creative.videoId ?? null,
      };
      const existing = await prisma.creative.findFirst({ where: { adMetaId: a.adId } });
      if (existing) {
        await prisma.creative.update({ where: { id: existing.id }, data: mediaData });
      } else {
        await prisma.creative.create({
          data: { adMetaId: a.adId, ...mediaData },
        });
      }
    }

    const rate = fxRates.get(a.day) ?? 0;
    const row = storeSpendRow({ spend: a.spend, currency, rate });
    await prisma.spend.upsert({
      where: { adMetaId_day: { adMetaId: a.adId, day: a.day } },
      update: {
        impressions: a.impressions, reach: a.reach, clicks: a.clicks,
        linkClicks: a.linkClicks, thruPlays: a.thruPlays,
        currency: row.currency, inrRate: row.inrRate, inrSpend: row.inrSpend,
        metaConversions: a.metaConversions,
      },
      create: {
        adMetaId: a.adId, adAccountId: accountId, clientId,
        day: a.day,
        spend: a.spend,
        impressions: a.impressions, reach: a.reach, clicks: a.clicks,
        linkClicks: a.linkClicks, thruPlays: a.thruPlays,
        currency: row.currency, inrRate: row.inrRate, inrSpend: row.inrSpend,
        metaConversions: a.metaConversions,
      },
    });
    spendCount++;
  }

  return {
    adAccount: { metaId: metaAccountId, name: metaAccountName, currency, lastPulledAt: account.lastPulledAt!.toISOString() },
    campaigns: campaignIds.size,
    adSets: adsetIds.size,
    ads: adCount,
    spendRows: spendCount,
    fxRates: [...fxRates.entries()].map(([day, rate]) => ({ day, rate })),
    fxLiveFills,
    simulated,
    balance: balance ?? null,
    balanceNote: balanceNote ?? null,
  };
}

// ===========================================================================
// Error classification + rate-limit detection
// ===========================================================================

/**
 * Classify a Meta API error into a known category.
 */
export function classifyMetaError(status: number, body: unknown): "rate_limit" | "permission" | "not_found" | "network" | "unknown" {
  if (status === 0 || status === undefined) return "network";

  const text = typeof body === "string" ? body : JSON.stringify(body ?? "");

  // Rate limit: 429 OR 400 with "user request limit" / "rate limit" message
  if (status === 429) return "rate_limit";
  if (status === 400 && /user request limit|rate limit|too many requests/i.test(text)) return "rate_limit";

  // Permission errors: 401/403
  if (status === 401 || status === 403) return "permission";

  // Not found: 404
  if (status === 404) return "not_found";

  return "unknown";
}

/**
 * Detect whether a Meta API response indicates a rate-limit condition.
 * Catches 429 and 400 with "user request limit" / "rate limit" messages.
 */
export function isMetaRateLimitError(status: number, body: unknown): boolean {
  if (status === 429) return true;
  if (status === 400) {
    const text = typeof body === "string" ? body : JSON.stringify(body ?? "");
    return /user request limit|rate limit|too many requests/i.test(text);
  }
  return false;
}

/**
 * Read the phase gap (ms) from the environment. Default 2500ms.
 * Used as a pacing gap between sequential Meta API calls to stay under rate limits.
 */
export function pullPhaseGapMs(): number {
  const raw = parseInt(process.env.META_PULL_PHASE_GAP_MS || "", 10);
  return Number.isFinite(raw) && raw > 0 ? raw : 2500;
}

/**
 * Sleep for the configured phase gap.
 */
export async function phaseGap(): Promise<void> {
  await new Promise((r) => setTimeout(r, pullPhaseGapMs()));
}

// ===========================================================================
// Real pull against the Marketing API (requires META_ACCESS_TOKEN + ad acct)
// ===========================================================================

const INSIGHT_FIELDS = "date_start,date_stop,spend,impressions,reach,clicks,results";

export function normalizeAdAccountRef(raw: string): string {
  const s = raw.trim().replace(/[^0-9a-z_]/gi, "");
  if (/^act_\d+$/.test(s)) return s;
  return s ? `act_${s}` : "";
}

export class MetaAccessError extends Error {
  status: number;
  permission: string | null;
  constructor(message: string, status: number, permission: string | null) {
    super(message);
    this.name = "MetaAccessError";
    this.status = status;
    this.permission = permission;
  }
}

export function parseMetaBalance(raw: unknown): number | null {
  if (raw == null || raw === "") return null;
  const n = Number(typeof raw === "string" ? raw : raw);
  return Number.isFinite(n) ? n : null;
}

export async function fetchAccountBalance(
  ref: string, token: string, apiVersion: string,
): Promise<{ balance: number | null; note: string | null }> {
  try {
    const j: any = await apiGet(ref, token, apiVersion, "fields=balance");
    const bal = parseMetaBalance(j?.balance);
    return bal != null
      ? { balance: bal, note: null }
      : { balance: null, note: "Meta returned no balance value (field absent/empty)" };
  } catch (e: any) {
    return { balance: null, note: String(e?.message ?? e) };
  }
}

export async function fetchAccountIdentity(
  ref: string, token: string, apiVersion: string
): Promise<{ name: string; currency: string; status: string }> {
  const url = `https://graph.facebook.com/${apiVersion}/${ref}?fields=name,currency,account_status&access_token=${token}`;
  const res = await fetch(url);
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    let parsed: any;
    try { parsed = JSON.parse(body); } catch { parsed = null; }
    const err = parsed?.error ?? {};
    const message = err.message ?? body.slice(0, 200);
    const permission: string | null =
      err.error_data?.error_subcode ??
      (message.match(/\b(ads_read|ads_management|read_insights|business_management)\b/) ?? [null])[0] ??
      null;
    throw new MetaAccessError(`Meta ${res.status} on /${ref}: ${message}`, res.status, permission);
  }
  const j: any = await res.json();
  return {
    name: j.name ?? ref,
    currency: (j.currency ?? "USD").toUpperCase(),
    status: normalizeAccountStatus(j.account_status),
  };
}

export function normalizeAccountStatus(raw: unknown): string {
  if (raw == null || raw === "") return "ACTIVE";
  if (typeof raw === "string") {
    return raw === "1" ? "ACTIVE" : raw === "0" ? "DISABLED" : raw.toUpperCase();
  }
  if (raw === 1) return "ACTIVE";
  if (raw === 0) return "DISABLED";
  return String(raw);
}

export function slugifyOwner(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
}

export async function resolveOrCreateClientForAccount(
  prisma: PrismaClient, ref: string, name: string, currency: string, status: string,
  workspaceId?: string
): Promise<string> {
  const existing = await prisma.adAccount.findUnique({ where: { metaId: ref }, select: { clientId: true } });
  if (existing) return existing.clientId;

  const ws = workspaceId ?? (await resolveOnboardingWorkspace(prisma));
  const slug = slugifyOwner(name) || ref.replace(/[^0-9a-z]/gi, "").slice(0, 8);
  const tail = ref.replace(/[^0-9a-z]/gi, "").slice(-6);

  let clientId = `cl_${slug}`;
  const owner = await prisma.adAccount.findFirst({ where: { clientId }, select: { metaId: true } });
  if (owner && owner.metaId !== ref) clientId = `cl_${slug}_${tail}`;

  await prisma.client.upsert({
    where: { id: clientId },
    update: {},
    create: { id: clientId, workspaceId: ws, name, currency: "INR" },
  });
  await prisma.adAccount.upsert({
    where: { metaId: ref },
    update: {},
    create: { metaId: ref, clientId, name, currency, displayOwnerName: name, status },
  });
  return clientId;
}

/**
 * Sequential Meta API call with rate-limit retry.
 * Makes a single GET and retries on rate-limit (60-90s backoff, max 3 retries).
 */
async function apiGetWithRetry(
  url: string, label: string, maxRetries = 3
): Promise<{ status: number; body: any; attempts: number }> {
  let lastBody: any = null;
  let lastStatus = 0;

  for (let attempt = 0; attempt < maxRetries; attempt++) {
    try {
      const res = await fetch(url);
      const text = await res.text().catch(() => "");
      lastStatus = res.status;

      if (isMetaRateLimitError(res.status, text)) {
        lastBody = text;
        if (attempt < maxRetries - 1) {
          const backoffMs = 60_000 + Math.random() * 30_000;
          console.warn(`[pull] rate-limit on ${label} (attempt ${attempt + 1}/${maxRetries}) — backing off ${Math.round(backoffMs / 1000)}s`);
          await new Promise((r) => setTimeout(r, backoffMs));
          continue;
        }
        break;
      }

      if (!res.ok) {
        lastBody = text;
        break;
      }

      try { return { status: res.status, body: JSON.parse(text), attempts: attempt + 1 }; }
      catch { return { status: res.status, body: text, attempts: attempt + 1 }; }
    } catch (e: any) {
      lastBody = String(e?.message ?? e);
      lastStatus = 0;
      if (attempt < maxRetries - 1) {
        const backoffMs = 30_000 + Math.random() * 30_000;
        console.warn(`[pull] network error on ${label} (attempt ${attempt + 1}/${maxRetries}) — retrying in ${Math.round(backoffMs / 1000)}s`);
        await new Promise((r) => setTimeout(r, backoffMs));
      }
    }
  }

  // All retries exhausted or a non-retryable error.
  let parsed: any = null;
  try { parsed = JSON.parse(lastBody ?? ""); } catch { /* keep raw */ }
  return { status: lastStatus, body: parsed ?? lastBody, attempts: maxRetries };
}

/** GET a single Graph API object, throwing on any non-2xx. */
async function apiGet(path: string, token: string, apiVersion: string, extra: string): Promise<any> {
  const url = `https://graph.facebook.com/${apiVersion}/${path}?${extra}&access_token=${token}`;
  const res = await fetch(url);
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Meta ${res.status} on /${path}: ${body.slice(0, 200)}`);
  }
  return res.json();
}

/** GET + follow `paging.next` until exhausted. */
async function apiGetAll(path: string, token: string, apiVersion: string, extra: string): Promise<any[]> {
  const out: any[] = [];
  let url: string | null = `https://graph.facebook.com/${apiVersion}/${path}?${extra}&limit=50&access_token=${token}`;
  while (url) {
    const result = await apiGetWithRetry(url, `GET ${path}`);
    if (result.status < 200 || result.status >= 300 || !result.body) {
      throw new Error(`Meta ${result.status} on /${path}: ${typeof result.body === "string" ? result.body.slice(0, 200) : JSON.stringify(result.body).slice(0, 200)}`);
    }
    const j: any = result.body;
    out.push(...(j.data ?? []));
    url = j.paging?.next ?? null;
  }
  return out;
}

/**
 * Sequential Meta API call with pacing gap (no Promise.all for campaign/ads phases).
 * Each call is followed by a configurable delay to stay under Meta rate limits.
 */
async function apiGetSequential(path: string, token: string, apiVersion: string, extra: string, label?: string): Promise<any> {
  const url = `https://graph.facebook.com/${apiVersion}/${path}?${extra}&access_token=${token}`;
  const result = await apiGetWithRetry(url, label ?? `GET ${path}`);
  if (result.status < 200 || result.status >= 300) {
    throw new Error(`Meta ${result.status} on /${path}: ${typeof result.body === "string" ? result.body.slice(0, 200) : JSON.stringify(result.body).slice(0, 200)}`);
  }
  return result.body;
}

async function resolveOnboardingWorkspace(prisma: PrismaClient): Promise<string> {
  const c = await prisma.client.findFirst({ select: { workspaceId: true } });
  if (c) return c.workspaceId;
  const w = await prisma.workspace.findFirst();
  if (w) return w.id;
  const ws = await prisma.workspace.create({ data: { name: "Foremost Leads" } });
  return ws.id;
}

// ---------------------------------------------------------------------------
// Sequential per-account pull (no Promise.all for campaign/ads phases)
// ---------------------------------------------------------------------------

/**
 * Pull one ad account (spec 5.7): account meta → ad objects (with ad set +
 * campaign + creative + destination_url) → per-ad insights rollup.
 *
 * KEY CHANGE: Sequential with pacing gaps. Each phase (account meta, balance,
 * campaigns, adsets, ads, insights) is fetched sequentially with a
 * pullPhaseGapMs() delay between each individual Meta API call. No Promise.all.
 */
export async function pullAdAccount(
  prisma: PrismaClient,
  clientId: string,
  metaAccessToken: string,
  adAccountMetaId: string,
  apiVersion = "v23.0"
): Promise<PullResult> {
  const ref = normalizeAdAccountRef(adAccountMetaId) || adAccountMetaId;
  const gap = pullPhaseGapMs();

  // 0) Account meta: name + billing currency (sequential).
  const acct = await apiGetSequential(ref, metaAccessToken, apiVersion, "fields=name,currency,account_status", `account meta ${ref}`);
  const currency = (acct?.currency ?? "USD").toUpperCase();
  const accountName = acct?.name ?? ref;

  await phaseGap();

  // 0b) D-08: ad-account balance (isolated, sequential).
  const bal = await fetchAccountBalance(ref, metaAccessToken, apiVersion);

  await phaseGap();

  // 1) Campaigns — sequential, one API call.
  const campaignsData = await apiGetSequential(
    `${ref}/campaigns`, metaAccessToken, apiVersion,
    "fields=id,name,status&limit=50", `campaigns ${ref}`
  );
  const campaigns: any[] = campaignsData?.data ?? [];

  await phaseGap();

  // 2) Ad sets — sequential, one API call.
  const adsetsData = await apiGetSequential(
    `${ref}/adsets`, metaAccessToken, apiVersion,
    "fields=id,name,status,campaign{id,name}&limit=50", `adsets ${ref}`
  );
  const adsetsRaw: any[] = adsetsData?.data ?? [];

  await phaseGap();

  // Build a lookup map for campaign names.
  const campaignMap = new Map(campaigns.map((c: any) => [c.id, c]));

  // 3) Ads with ad set + campaign + creative + destination_url — sequential,
  //    ONE per Meta API call (no Promise.all across ads).
  const adObjects: any[] = [];
  // Pre-fetch all ads via a single listing call, then enrich each sequentially.
  const adsListing = await apiGetSequential(
    `${ref}/ads`, metaAccessToken, apiVersion,
    "fields=id,name,status,campaign{id,name},adset{id,name},creative{video_id,thumbnail_url,image_url,video_url,object_story_spec},destination_url&limit=50",
    `ads listing ${ref}`
  );
  const rawAds: any[] = adsListing?.data ?? [];

  for (const ad of rawAds) {
    adObjects.push(ad);
    await phaseGap();
  }

  const ads: PulledAd[] = [];

  // 4) Per-ad insights rollup — sequential, ONE per ad (no Promise.all).
  for (const ad of adObjects) {
    const adset = ad.adset ?? {};
    const campaign = ad.campaign ?? {};
    const adCr = ad.creative ?? {};
    const oss = adCr.object_story_spec ?? {};
    const attach = oss.attachments?.[0] ?? {};
    // Prefer modern creative fields for full-size previews.
    const thumb =
      adCr.image_url ?? adCr.thumbnail_url ?? oss.video_data?.image_url ??
      attach.image?.url ?? attach.animated_image?.url ??
      ad.destination_url ?? null;
    const videoId = adCr.video_id ?? oss.video_data?.video_id ?? null;
    let creativeType = adCr.type;
    if (!creativeType) {
      if (oss.video_data || adCr.video_id || adCr.video_url) creativeType = "VIDEO";
      else if (Array.isArray(oss.link_data?.images) && oss.link_data.images.length > 1) creativeType = "CAROUSEL";
      else if (oss.link_data || oss.image_data || adCr.image_url || adCr.thumbnail_url) creativeType = "IMAGE";
      else creativeType = "UNKNOWN";
    }

    // v25: pull destination_url from the Ad object itself (not the creative).
    const adDestinationUrl = ad.destination_url ?? attach.link ?? null;

    const base = {
      adId: ad.id,
      adsetId: adset.id ?? adset.name ?? "unknown_set",
      campaignId: campaign.id ?? campaign.name ?? "unknown_campaign",
      adsetName: adset.name ?? null,
      campaignName: campaign.name ?? null,
      name: `${campaign.name ?? campaign.id ?? "campaign"} / ${adset.name ?? adset.id ?? "adset"} / ${ad.name ?? ad.id}`,
      status: ad.status ?? campaign.status ?? "ACTIVE",
      creative: { type: creativeType, thumbnailUrl: thumb, url: attach.link ?? null, videoId },
      adDestinationUrl,
    };

    try {
      const insightsData = await apiGetSequential(
        `${ad.id}/insights`, metaAccessToken, apiVersion,
        `fields=${INSIGHT_FIELDS}&limit=100`,
        `insights ${ad.id}`
      );
      const insights: any[] = insightsData?.data ?? [];
      const rows: PulledAd[] = insights.map((it: any) => ({
        ...base,
        day: it.date_stop ?? today(),
        spend: num(it.spend),
        impressions: num(it.impressions),
        reach: num(it.reach),
        clicks: num(it.clicks),
        linkClicks: num(it.clicks),
        thruPlays: 0,
        metaConversions: resultsToConversions(it.results),
      }));
      if (rows.length === 0) {
        rows.push({
          ...base, day: today(), spend: 0, impressions: 0, reach: 0,
          clicks: 0, linkClicks: 0, thruPlays: 0, metaConversions: 0,
        });
      }
      ads.push(...rows);
    } catch (e: any) {
      // Insights fetch failed for this ad — record a zero row.
      const errorClass = classifyMetaError(e?.status ?? 0, e?.message ?? String(e));
      console.warn(`[pull] ${errorClass} for insights ${ad.id}: ${e?.message ?? e}`);
      ads.push({
        ...base, day: today(), spend: 0, impressions: 0, reach: 0,
        clicks: 0, linkClicks: 0, thruPlays: 0, metaConversions: 0,
      });
    }

    await phaseGap();
  }

  const dayList = [...new Set(ads.map((a) => a.day))];
  const { byDay: fxRates, liveFills } = await resolveDayRates(prisma, currency, dayList);

  const result = await upsertPulled(
    prisma, clientId, ref, accountName, currency, ads, fxRates, liveFills, false,
    normalizeAccountStatus(acct?.account_status), bal.balance, bal.note,
  );

  if (isSimulateMode()) {
    result.balance = null;
    result.balanceNote = "simulate mode — no live balance fetch";
  }
  return result;
}

/**
 * Pull every configured ad account for a client. Sequential, isolated per account.
 */
export async function pullAllAccounts(
  prisma: PrismaClient,
  clientId: string,
  metaAccessToken: string,
  adAccountIds: string[],
  apiVersion = "v23.0"
): Promise<{
  results: PullResult[];
  failures: { account: string; error: string; permission: string | null; status: number | null; errorClass: string }[];
}> {
  const results: PullResult[] = [];
  const failures: { account: string; error: string; permission: string | null; status: number | null; errorClass: string }[] = [];
  for (const acctId of adAccountIds) {
    try {
      const res = await pullAdAccount(prisma, clientId, metaAccessToken, acctId, apiVersion);
      results.push(res);
    } catch (e: any) {
      const errorClass = classifyMetaError(e?.status ?? 0, e?.message ?? String(e));
      failures.push({
        account: acctId,
        error: String(e?.message ?? e),
        permission: e?.permission ?? null,
        status: e?.status ?? null,
        errorClass,
      });
    }
    await phaseGap();
  }
  return { results, failures };
}

export interface OnboardedAccount {
  metaId: string;
  name: string;
  currency: string;
  status: string;
  clientId: string;
  spendRows: number;
}
export interface OnboardFailure {
  metaId: string;
  status: number | null;
  permission: string | null;
  error: string;
}

export async function onboardAccounts(
  prisma: PrismaClient, refs: string[], metaAccessToken: string, apiVersion = "v23.0"
): Promise<{ onboarded: OnboardedAccount[]; blocked: OnboardFailure[] }> {
  const onboarded: OnboardedAccount[] = [];
  const blocked: OnboardFailure[] = [];
  for (const raw of refs) {
    const ref = normalizeAdAccountRef(raw) || raw;
    try {
      const idn = await fetchAccountIdentity(ref, metaAccessToken, apiVersion);
      const clientId = await resolveOrCreateClientForAccount(prisma, ref, idn.name, idn.currency, idn.status);
      const res = await pullAdAccount(prisma, clientId, metaAccessToken, ref, apiVersion);
      onboarded.push({ metaId: ref, name: idn.name, currency: idn.currency, status: idn.status, clientId, spendRows: res.spendRows });
    } catch (e: any) {
      const isAccessError = e instanceof MetaAccessError || (e?.status && (e.status === 401 || e.status === 403));
      blocked.push({ metaId: ref, status: e?.status ?? null, permission: e?.permission ?? null, error: String(e?.message ?? e) });
      if (!isAccessError) {
        console.error(`[onboard] non-access error for ${ref}: ${e?.message ?? e}`);
      }
    }
    await phaseGap();
  }
  return { onboarded, blocked };
}

export function isSimulateMode(): boolean {
  return process.env.META_SIMULATE === "1";
}

function num(v: unknown): number {
  return Number(v ?? 0) || 0;
}

export function resultsToConversions(results: unknown): number {
  if (!Array.isArray(results)) return 0;
  let total = 0;
  for (const r of results) total += Number((r as any)?.value ?? 0) || 0;
  return total;
}

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------
// Simulated pull (zero-network demo)
// ---------------------------------------------------------------------------
export function simulatePull(adAccountMetaId: string, adAccountName: string, seedDays = 7): PulledAd[] {
  const templates = [
    { adId: `${adAccountMetaId}_sim1`, adsetId: "sim_set_1", campaignId: "sim_cam_1", name: `${adAccountName} · Video A — cold traffic`, status: "ACTIVE", spend: 820, impressions: 92000, reach: 51000, clicks: 1900, linkClicks: 1500, thruPlays: 420, metaConversions: 6, creative: { type: "VIDEO", thumbnailUrl: "https://picsum.photos/seed/ad1/120/68", url: "https://vimeo.com/x" }, adDestinationUrl: "https://example.com/video-a" },
    { adId: `${adAccountMetaId}_sim2`, adsetId: "sim_set_1", campaignId: "sim_cam_1", name: `${adAccountName} · Static B — retargeting`, status: "ACTIVE", spend: 300, impressions: 21000, reach: 9000, clicks: 640, linkClicks: 500, thruPlays: 0, metaConversions: 9, creative: { type: "IMAGE", thumbnailUrl: "https://picsum.photos/seed/ad2/120/68", url: "https://example.com/b" }, adDestinationUrl: "https://example.com/static-b" },
    { adId: `${adAccountMetaId}_sim3`, adsetId: "sim_set_2", campaignId: "sim_cam_2", name: `${adAccountName} · Carousel C — buyers`, status: "ACTIVE", spend: 55, impressions: 4000, reach: 2600, clicks: 120, linkClicks: 95, thruPlays: 0, metaConversions: 14, creative: { type: "CAROUSEL", thumbnailUrl: "https://picsum.photos/seed/ad3/120/68", url: null }, adDestinationUrl: null },
  ];

  const out: PulledAd[] = [];
  for (let d = seedDays - 1; d >= 0; d--) {
    const day = new Date(Date.now() - d * 86_400_000).toISOString().slice(0, 10);
    for (const t of templates) {
      const wobble = 0.8 + 0.4 * ((d * 7 + t.adId.length) % 10) / 10;
      out.push({
        ...t, day,
        spend: Math.round(t.spend * wobble * 100) / 100,
        impressions: Math.round(t.impressions * wobble),
        reach: Math.round(t.reach * wobble),
        clicks: Math.round(t.clicks * wobble),
        linkClicks: Math.round(t.linkClicks * wobble),
        metaConversions: d % 7 === 0 ? t.metaConversions + 1 : t.metaConversions,
      });
    }
  }
  return out;
}
