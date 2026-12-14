/**
 * Re-classify all creatives from Meta API.
 *
 * For each ad, fetch the creative's object_story_spec:
 *   - oss.video_data present               -> type = VIDEO,    videoId = oss.video_data.video_id
 *   - oss.link_data.images has more than 1 -> type = CAROUSEL
 *   - anything else with media             -> type = IMAGE
 *
 * Also refreshes thumbnailUrl to the FULL-SIZE image_url (not the 64x64 thumbnail_url).
 * For VIDEO creatives, thumbnailUrl falls back to the video's cover image (video_data.image_url)
 * so the card still shows a poster while the UI renders the FB video embed from videoId.
 */
import { PrismaClient } from "@prisma/client";
import { readFileSync, existsSync } from "node:fs";

function loadEnv() {
  const path = ".env";
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const m = /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line.trim());
    if (m && !line.trim().startsWith("#")) {
      let v = m[2].trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
      if (!process.env[m[1]]) process.env[m[1]] = v;
    }
  }
}

loadEnv();

const prisma = new PrismaClient();
const token = process.env.META_ACCESS_TOKEN!;

if (!token) {
  console.error("META_ACCESS_TOKEN not set in .env");
  process.exit(1);
}

async function refreshAll() {
  const accounts = await prisma.adAccount.findMany();

  for (const acct of accounts) {
    console.log(`\nRe-classifying: ${acct.name} (${acct.metaId})`);
    const ads = await prisma.ad.findMany({
      where: { adAccountId: acct.id },
      select: { metaId: true },
    });

    let video = 0;
    let carousel = 0;
    let image = 0;
    let unknown = 0;
    let failed = 0;

    for (const ad of ads) {
      try {
        const url =
          `https://graph.facebook.com/v23.0/${ad.metaId}?fields=creative{video_id,image_url,thumbnail_url,object_story_spec}&access_token=${token}`;
        const res = await fetch(url);
        const j: any = await res.json();
        const c = j?.creative;
        if (!c) {
          failed++;
          continue;
        }

        const oss = c.object_story_spec ?? {};
        const isVideo = !!oss.video_data;
        const isCarousel = !isVideo && Array.isArray(oss.link_data?.images) && oss.link_data.images.length > 1;

        let type: string;
        let videoId: string | null = null;
        if (isVideo) {
          type = "VIDEO";
          // The playable embed uses creative.video_id (the Video object),
          // NOT object_story_spec.video_data.video_id (that one renders as an
          // "unavailable" stub in the FB plugin).
          videoId = c.video_id ?? oss.video_data.video_id ?? null;
        } else if (isCarousel) {
          type = "CAROUSEL";
        } else if (c.image_url || c.thumbnail_url) {
          type = "IMAGE";
        } else {
          type = "UNKNOWN";
        }

        // Full-size image URL; for video, prefer the video's own cover art.
        const thumbnailUrl = isVideo
          ? (oss.video_data?.image_url ?? c.image_url ?? c.thumbnail_url ?? null)
          : (c.image_url ?? c.thumbnail_url ?? null);

        await prisma.creative.updateMany({
          where: { adMetaId: ad.metaId },
          data: { type, videoId, thumbnailUrl, lastPulledAt: new Date() },
        });
        if (type === "VIDEO") video++;
        else if (type === "CAROUSEL") carousel++;
        else if (type === "IMAGE") image++;
        else unknown++;

        // Pace: every 25 ads wait 1.5s (stay under rate limits).
        const done = video + carousel + image + unknown + failed;
        if (done % 25 === 0) {
          await new Promise((r) => setTimeout(r, 1500));
          console.log(`  ... ${done}/${ads.length}`);
        }
      } catch (e) {
        failed++;
      }
    }
    console.log(`  ${video} video | ${carousel} carousel | ${image} image | ${unknown} unknown | ${failed} failed`);
  }

  const [videos, carousels, images] = await Promise.all([
    prisma.creative.count({ where: { type: "VIDEO" } }),
    prisma.creative.count({ where: { type: "CAROUSEL" } }),
    prisma.creative.count({ where: { type: "IMAGE" } }),
  ]);
  console.log(`\nFINAL: ${videos} video | ${carousels} carousel | ${images} image (out of ${videos + carousels + images} typed)`);
  await prisma.$disconnect();
}

refreshAll().catch((e) => {
  console.error(e);
  process.exit(1);
});
