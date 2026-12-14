/**
 * Meta creative media utilities (spec 5.7 extended).
 *
 * Pulls creative media (thumbnail, video, external URL) from Meta's Graph API
 * and classifies it. Provides helpers to persist media URLs to the Creative model.
 *
 * Uses the same rate-limit detection + retry pattern as pull.ts.
 */
import { PrismaClient } from "../prisma";
import { isMetaRateLimitError, pullPhaseGapMs, phaseGap } from "./pull";

export interface MediaResult {
  thumbnailUrl?: string;
  videoUrl?: string;
  externalUrl?: string;
}

export type CreativeClass = "image" | "video" | "unknown";

/**
 * Fetch creative media for a specific ad from Meta's Graph API.
 *
 * Tries multiple fields in order of preference:
 *   1. `thumbnail_url` — Meta's generated thumbnail
 *   2. `image_url` — the creative's image URL
 *   3. `url` — the creative's external URL (landing page)
 *   4. `video_url` — video creative URL
 *
 * @param adAccountId - The ad account's meta id (act_…)
 * @param adId - The ad's meta id
 * @param token - Meta access token
 * @param apiVersion - Graph API version (default v23.0)
 * @returns Media URLs found
 */
export async function fetchCreativeMedia(
  adAccountId: string,
  adId: string,
  token: string,
  apiVersion = "v23.0",
): Promise<MediaResult> {
  const result: MediaResult = {};

  // Fetch the creative object via the ad's creative field.
  const url = `https://graph.facebook.com/${apiVersion}/${adId}?fields=creative{thumbnail_url,image_url,url,video_url}&access_token=${token}`;

  try {
    const response = await fetchWithRetry(url, `creative media ${adId}`);

    if (response.status < 200 || response.status >= 300 || !response.body) {
      return result;
    }

    const j: any = response.body;
    const creative = j?.creative ?? j;

    if (creative?.thumbnail_url) result.thumbnailUrl = creative.thumbnail_url;
    else if (creative?.image_url) result.thumbnailUrl = creative.image_url;

    if (creative?.video_url) result.videoUrl = creative.video_url;

    if (creative?.url) result.externalUrl = creative.url;

  } catch {
    // Network error — return empty result, never throw.
  }

  return result;
}

/**
 * Classify creative media as image, video, or unknown.
 */
export function classifyCreative(media: { imageUrl?: string; videoUrl?: string }): CreativeClass {
  if (media.videoUrl) return "video";
  if (media.imageUrl) return "image";
  return "unknown";
}

/**
 * Persist media URLs to Creative rows. Creates or updates Creative entries
 * for ads that don't yet have one.
 *
 * @param prisma - Prisma client
 * @param creatives - The ad data array (with creative info from the pull)
 * @param mediaMap - Map of adMetaId -> MediaResult from fetchCreativeMedia
 */
export async function applyCreativeMedia(
  prisma: PrismaClient,
  creatives: { adMetaId: string; type: string; thumbnailUrl?: string | null; url?: string | null }[],
  mediaMap: Map<string, MediaResult>,
): Promise<{ created: number; updated: number }> {
  let created = 0;
  let updated = 0;

  for (const c of creatives) {
    const media = mediaMap.get(c.adMetaId);
    if (!media) continue;

    const thumbnailUrl = media.thumbnailUrl ?? c.thumbnailUrl ?? null;
    const externalUrl = media.externalUrl ?? c.url ?? null;

    // Infer type from media if not already known.
    let type = c.type;
    if (type === "UNKNOWN" || !type) {
      type = media.videoUrl ? "VIDEO" : media.thumbnailUrl ? "IMAGE" : "UNKNOWN";
    }

    const existing = await prisma.creative.findFirst({
      where: { adMetaId: c.adMetaId },
    });

    if (existing) {
      await prisma.creative.update({
        where: { id: existing.id },
        data: {
          thumbnailUrl,
          url: externalUrl,
          type,
        },
      });
      updated++;
    } else {
      await prisma.creative.create({
        data: {
          adMetaId: c.adMetaId,
          type,
          thumbnailUrl,
          url: externalUrl,
        },
      });
      created++;
    }

    // Pace between writes.
    await phaseGap();
  }

  return { created, updated };
}

/**
 * Batch-fetch creative media for a list of ad IDs, sequentially with pacing.
 * Returns a Map of adMetaId -> MediaResult.
 */
export async function batchFetchCreativeMedia(
  adAccountMetaId: string,
  adIds: string[],
  token: string,
  apiVersion = "v23.0",
): Promise<Map<string, MediaResult>> {
  const mediaMap = new Map<string, MediaResult>();

  for (const adId of adIds) {
    const media = await fetchCreativeMedia(adAccountMetaId, adId, token, apiVersion);
    mediaMap.set(adId, media);
    await phaseGap();
  }

  return mediaMap;
}

/**
 * Internal: fetch with rate-limit retry.
 */
async function fetchWithRetry(url: string, label: string, maxRetries = 3): Promise<{ status: number; body: any; attempts: number }> {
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
          console.warn(`[creative-media] rate-limit on ${label} (attempt ${attempt + 1}/${maxRetries}) — backing off ${Math.round(backoffMs / 1000)}s`);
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
        await new Promise((r) => setTimeout(r, backoffMs));
      }
    }
  }

  let parsed: any = null;
  try { parsed = JSON.parse(lastBody ?? ""); } catch { /* keep raw */ }
  return { status: lastStatus, body: parsed ?? lastBody, attempts: maxRetries };
}
