#!/usr/bin/env node
// Keeps website/content/youtube-verified.json, the saved list of what YouTube says about every live film in
// website/content/youtube.json: title, channel, length and whether it is public. helpVideoLinks.test.ts and
// Suite 08 (help_video_links) check every Help and Academy film against this list offline.
//
// A film passes when the list has it as public (not private, unlisted or deleted), on the Desk2D channel, and as
// long as the duration in youtube.json (within 1 s). The length catches a youtubeId pasted from the wrong film.
//
// The default run reads files only: no network, no key. It is safe in CI and in the ordinary tests.
// The list is updated from a saved YouTube Data API videos.list response (part=snippet,contentDetails,status),
// made by whoever publishes the film with their own access. This tool never holds a key and never fetches
// YouTube watch or embed pages.
//
// Usage:
//   node website/tools/check-videos.mjs                          check youtube.json against the saved list (offline)
//   node website/tools/check-videos.mjs --import list.json       update the list from a saved videos.list response,
//                                                                then check (several files may be given, comma-separated)
//   node website/tools/check-videos.mjs --oembed --only cmd-line also ask public oEmbed whether these films still
//                                                                exist on the channel with the saved title (slow, few)
//   add --write to --oembed to mark a film YouTube no longer shows (private or deleted) as not public in the list
//
// Exit code 1 when any film fails.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const CONTENT = join(HERE, '..', 'content');
const YOUTUBE_JSON = join(CONTENT, 'youtube.json');
const VERIFIED_JSON = join(CONTENT, 'youtube-verified.json');
/** oEmbed is asked about at most this many films per run, one every OEMBED_GAP_MS. */
export const OEMBED_MAX = 20;
const OEMBED_GAP_MS = 3000;

/** Same slug rule as website/build.mjs (/v/<slug>) and src/libs/core/helpVideoCatalog.ts. */
export function redirectSlug(video) {
  return String(video.slug || video.id || '')
    .trim()
    .toLowerCase()
    .replace(/^minute-/, '')
    .replace(/-3min$/, '');
}

/** "1:05" → 65. */
export function durationSeconds(duration) {
  const parts = String(duration || '').split(':').map(Number);
  if (!parts.length || parts.some((p) => !Number.isFinite(p))) return NaN;
  return parts.reduce((total, p) => total * 60 + p, 0);
}

/** ISO 8601 duration from the Data API ("PT1M5S") → 65. */
export function isoSeconds(iso) {
  const m = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(String(iso || ''));
  if (!m) return null;
  const [d, h, min, s] = m.slice(1).map((x) => Number(x || 0));
  return ((d * 24 + h) * 60 + min) * 60 + s;
}

/** The video items in a saved videos.list response: { items }, a list of such responses, or a list of items. */
export function apiItems(json) {
  const list = Array.isArray(json) ? json : [json];
  return list.flatMap((x) => (Array.isArray(x?.items) ? x.items : x?.kind === 'youtube#video' || x?.snippet ? [x] : []));
}

/** A saved-list entry from one Data API video item. */
export function entryFromApi(item, slug, checked) {
  return {
    slug,
    title: String(item.snippet?.title ?? '') || null,
    seconds: isoSeconds(item.contentDetails?.duration),
    public: item.status?.privacyStatus === 'public' && (item.status?.uploadStatus ?? 'processed') === 'processed',
    channelId: item.snippet?.channelId ?? null,
    checked,
  };
}

/** Every reason the film fails against its saved entry, empty when it passes. */
export function problemsFor(video, entry, channelId) {
  if (!entry) return ['not in youtube-verified.json: save its videos.list response and run with --import'];
  const problems = [];
  if (entry.slug !== redirectSlug(video)) problems.push(`saved for /v/${entry.slug}, not /v/${redirectSlug(video)}`);
  if (entry.public !== true) problems.push('not public on YouTube (private, unlisted, deleted or still processing)');
  if (entry.channelId !== channelId) problems.push(`on another channel (${entry.channelId})`);
  const expected = durationSeconds(video.duration);
  if (!(Math.abs(Number(entry.seconds) - expected) <= 1)) {
    problems.push(`length ${entry.seconds} s on YouTube, but youtube.json says ${video.duration} (${expected} s): wrong youtubeId or duration?`);
  }
  return problems;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** One public oEmbed request (no key): 200 = exists and not private, 401/403 = private, 404 = deleted. */
async function askOEmbed(youtubeId) {
  const watchUrl = `https://www.youtube.com/watch?v=${youtubeId}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const res = await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(watchUrl)}`, { signal: controller.signal });
    if (!res.ok) return { status: res.status };
    const data = await res.json();
    return { status: 200, title: String(data.title || ''), authorUrl: String(data.author_url || '') };
  } finally {
    clearTimeout(timer);
  }
}

function writeLedger(videos, liveIds) {
  const sorted = Object.fromEntries(
    Object.entries(videos)
      .filter(([id]) => liveIds.has(id))
      .sort(([a], [b]) => a.localeCompare(b)),
  );
  const ledger = {
    $comment:
      'Saved YouTube facts for every live film in youtube.json, from YouTube Data API videos.list responses (`npm --prefix website run check:videos -- --import <file>`). helpVideoLinks.test.ts and Suite 08 check every Help and Academy film against it offline. Do not edit by hand.',
    videos: sorted,
  };
  writeFileSync(VERIFIED_JSON, `${JSON.stringify(ledger, null, 2)}\n`);
  return Object.keys(sorted).length;
}

async function main(args) {
  if (args.includes('--help') || args.includes('-h')) {
    console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1, 22).join('\n'));
    return 0;
  }
  const getArg = (flag) => {
    const i = args.indexOf(flag);
    return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : '';
  };
  const only = new Set(getArg('--only').split(',').map((s) => s.trim()).filter(Boolean));
  const imports = getArg('--import').split(',').map((s) => s.trim()).filter(Boolean);
  const oembed = args.includes('--oembed');
  const write = args.includes('--write');

  const catalog = JSON.parse(readFileSync(YOUTUBE_JSON, 'utf8'));
  const channelId = /\/channel\/([A-Za-z0-9_-]{24})/.exec(catalog.channel?.url || '')?.[1] || '';
  const channelHandle = String(catalog.channel?.handle || '');
  const live = catalog.videos.filter((v) => v.status === 'live');
  const liveIds = new Set(live.map((v) => v.youtubeId));
  const videos = existsSync(VERIFIED_JSON) ? { ...JSON.parse(readFileSync(VERIFIED_JSON, 'utf8')).videos } : {};
  const today = new Date().toISOString().slice(0, 10);
  let exit = 0;

  if (imports.length) {
    const byId = new Map();
    for (const file of imports) for (const item of apiItems(JSON.parse(readFileSync(file, 'utf8')))) byId.set(item.id, item);
    let updated = 0;
    for (const video of live) {
      const item = byId.get(video.youtubeId);
      if (!item) continue;
      videos[video.youtubeId] = entryFromApi(item, redirectSlug(video), today);
      updated++;
    }
    const kept = writeLedger(videos, liveIds);
    console.log(`Updated ${updated} film(s) from ${imports.length} saved videos.list response(s); the list now has ${kept}.`);
  }

  const chosen = live.filter((v) => !only.size || only.has(redirectSlug(v)));
  if (oembed) {
    if (chosen.length > OEMBED_MAX) {
      console.error(`FAIL: --oembed asks about at most ${OEMBED_MAX} films per run; name them with --only.`);
      return 2;
    }
    let changed = false;
    for (const [i, video] of chosen.entries()) {
      if (i) await sleep(OEMBED_GAP_MS);
      const yt = await askOEmbed(video.youtubeId).catch((err) => ({ status: `error: ${err?.message || err}` }));
      if (yt.status === 429) {
        console.error('FAIL: YouTube asked us to slow down (HTTP 429). Stopped at once; try again another day.');
        return 2;
      }
      const saved = videos[video.youtubeId];
      const notes = [];
      if (yt.status === 401 || yt.status === 403 || yt.status === 404) {
        notes.push(yt.status === 404 ? 'deleted or not found' : 'private');
        if (write && saved && saved.public !== false) {
          videos[video.youtubeId] = { ...saved, public: false, checked: today };
          changed = true;
        }
      } else if (yt.status !== 200) {
        notes.push(`oEmbed ${yt.status}`);
      } else {
        if (channelHandle && !yt.authorUrl.endsWith(`/@${channelHandle}`)) notes.push(`not on @${channelHandle} (${yt.authorUrl})`);
        if (saved && saved.title !== yt.title) notes.push(`title is now "${yt.title}", the list says "${saved.title}"`);
      }
      console.log(`[oEmbed ${notes.length ? 'FAIL' : 'PASS'}] /v/${redirectSlug(video)} → ${video.youtubeId}${notes.length ? ` — ${notes.join('; ')}` : ''}`);
      if (notes.length) exit = 1;
    }
    if (changed) writeLedger(videos, liveIds);
  }

  let failed = 0;
  for (const video of chosen) {
    const problems = problemsFor(video, videos[video.youtubeId], channelId);
    if (!problems.length) continue;
    failed++;
    console.log(`[FAIL] /v/${redirectSlug(video)} → ${video.youtubeId} — ${problems.join('; ')}`);
  }
  if (failed) {
    console.error(`\nFAIL: ${failed}/${chosen.length} film(s) are not confirmed public with the right length.`);
    return 1;
  }
  console.log(`PASS: ${chosen.length} film(s) are public on YouTube with the length in youtube.json (saved list).`);
  return exit;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err) => {
      console.error(`FAIL: ${err?.stack || err}`);
      process.exit(1);
    },
  );
}
