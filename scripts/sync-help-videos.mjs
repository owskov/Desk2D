/**
 * Compares a manifest of confirmed-public Desk2D YouTube videos against:
 *   1. website/content/youtube.json
 *   2. src/libs/core/helpVideoCatalog.ts (and src/libs/core/helpContent.ts)
 *   3. website/content/youtube-verified.json
 *
 * Rules:
 *   - Only confirmed-public full-length videos (isPublic === true && !isShort) are required in the app
 *     and website catalogs. Scheduled/private videos and YouTube Shorts are reported separately and skipped.
 *   - Default mode (--check) fails loudly (exit code 1) whenever any public video is missing from either file.
 *   - --write inserts missing confirmed-public entries cleanly and idempotently.
 *   - No private files or network access are required for offline checks or tests. Pass --verify-oembed only
 *     when explicitly checking candidates against YouTube's public oEmbed endpoint.
 *
 * Usage:
 *   node scripts/sync-help-videos.mjs --from <manifest.json> [--repo <dir>] [--check | --write] [--verify-oembed]
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const OEMBED_DELAY_MS = 400;

/** Same slug derivation as website/build.mjs and helpVideoSync.test.ts. */
export function redirectSlug(video) {
  return String(video?.slug || video?.id || '')
    .trim()
    .toLowerCase()
    .replace(/^minute-/, '')
    .replace(/-3min$/, '');
}

/** Format integer seconds as "M:SS". */
export function formatDuration(totalSeconds) {
  const s = Math.max(0, Math.round(Number(totalSeconds) || 0));
  const mins = Math.floor(s / 60);
  const secs = s % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

/** Extract all video slugs declared in helpVideoCatalog.ts and helpContent.ts. */
export function extractHelpVideoSlugs(helpCatalogSrc, helpContentSrc = '') {
  const slugs = new Set();
  for (const src of [helpCatalogSrc, helpContentSrc]) {
    if (!src) continue;
    for (const m of src.matchAll(/\bslug:\s*'([a-z0-9-]+)'/g)) {
      slugs.add(m[1]);
    }
  }
  return slugs;
}

/** Normalize a manifest item's expected catalog slug. */
export function itemSlug(item) {
  if (item.slug) return redirectSlug({ slug: item.slug });
  if (item.id) return redirectSlug({ id: item.id });
  if (item.kind === 'command' && item.command) {
    return `cmd-${String(item.command).trim().toLowerCase()}`;
  }
  throw new Error(`Manifest item ${item.youtubeId || '(unknown)'} is missing slug/id/command`);
}

/** Compare published video manifest items against the repo catalogs. */
export function comparePublishedCatalog({ published, youtubeJson, youtubeVerifiedJson, helpSlugs }) {
  const liveVideos = (youtubeJson?.videos || []).filter((v) => v.status === 'live');
  const liveBySlug = new Map(liveVideos.map((v) => [redirectSlug(v), v.youtubeId]));
  const verifiedMap = youtubeVerifiedJson?.videos || {};

  const publicLong = [];
  const scheduled = [];
  const shorts = [];

  for (const item of published || []) {
    if (item.isShort) {
      shorts.push(item);
      continue;
    }
    if (item.isPublic !== true) {
      scheduled.push(item);
      continue;
    }
    publicLong.push(item);
  }

  const missingInYoutube = [];
  const missingInHelp = [];
  const missingInVerified = [];
  const missingAnyMap = new Map();

  for (const item of publicLong) {
    const slug = itemSlug(item);
    const id = item.youtubeId;
    const inYoutube = Boolean(id) && liveBySlug.get(slug) === id;
    const inHelp = helpSlugs.has(slug);
    const inVerified = verifiedMap[id]?.public === true && (!verifiedMap[id].slug || verifiedMap[id].slug === slug);

    if (!inYoutube) missingInYoutube.push({ ...item, slug });
    if (!inHelp) missingInHelp.push({ ...item, slug });
    if (!inVerified) missingInVerified.push({ ...item, slug });

    if (!inYoutube || !inHelp || !inVerified) {
      missingAnyMap.set(id, {
        ...item,
        slug,
        missingYoutube: !inYoutube,
        missingHelp: !inHelp,
        missingVerified: !inVerified,
      });
    }
  }

  const missingAny = [...missingAnyMap.values()];
  return {
    ok: missingAny.length === 0,
    publicCount: publicLong.length,
    scheduledCount: scheduled.length,
    shortCount: shorts.length,
    missingInYoutube,
    missingInHelp,
    missingInVerified,
    missingAny,
    scheduled,
  };
}

/** Build a website/content/youtube.json entry from a normalized item. */
export function buildYoutubeEntry(item) {
  const slug = itemSlug(item);
  const isCommand = item.kind === 'command';
  const id = item.youtubeJsonId || (isCommand ? slug : `minute-${slug}`);
  const duration = item.duration || formatDuration(item.seconds);
  const audioCount = item.audioLanguages ?? 6;
  const subCount = item.subtitleLanguages ?? 19;
  const posterBase = item.posterBase || (isCommand ? `yt-t4-${slug.replace(/^cmd-/, '')}` : `yt-task-${slug}`);

  return {
    id,
    category: item.siteCategory || (isCommand ? 'drafting' : 'laser'),
    featured: false,
    status: 'live',
    youtubeId: item.youtubeId,
    duration,
    poster: item.poster || `/media/${posterBase}-1280.webp`,
    posterSm: item.posterSm || `/media/${posterBase}-640.webp`,
    posterW: 1280,
    posterH: 720,
    commands: [...(item.commands || (item.command ? [item.command] : []))],
    en: {
      kicker: item.en?.kicker || (isCommand ? 'Command guide · 1 min' : 'Free 2D CAD · 1 min'),
      langBadge: item.en?.langBadge || `Audio in ${audioCount} languages · Subtitles in ${subCount}`,
      title: item.en?.title || item.title,
      summary: item.en?.summary || item.summary,
    },
    da: {
      kicker: item.da?.kicker || (isCommand ? 'Kommandoguide · 1 min' : 'Gratis 2D CAD · 1 min'),
      langBadge: item.da?.langBadge || `Lyd på ${audioCount} sprog · Undertekster på ${subCount}`,
      title: item.da?.title || item.en?.title || item.title,
      summary: item.da?.summary || item.en?.summary || item.summary,
    },
  };
}

function tsString(str) {
  return `'${String(str).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
}

function tsStringArray(arr) {
  return `[${arr.map(tsString).join(', ')}]`;
}

/** Build a TypeScript commandFilm(...) or taskFilm(...) block for helpVideoCatalog.ts. */
export function buildHelpVideoSnippet(item) {
  const slug = itemSlug(item);
  const isCommand = item.kind === 'command';
  const duration = item.duration || formatDuration(item.seconds);
  const category = item.helpCategory || (isCommand ? 'editing' : 'drafting');
  const title = item.helpTitle || item.en?.title || item.title;
  const summary = item.helpSummary || item.en?.summary || item.summary;
  const keywords = item.keywords || [];
  const relatedCommands = item.commands || (item.command ? [item.command] : []);
  const articleIds = item.articleIds || ['editing-modifying'];

  const lines = [];
  if (isCommand) {
    lines.push('  commandFilm({');
  } else {
    const audioCount = item.audioLanguages === 4 ? 4 : 6;
    lines.push(`  taskFilm(${audioCount}, {`);
  }
  lines.push(`    slug: ${tsString(slug)},`);
  lines.push(`    category: ${tsString(category)},`);
  lines.push(`    title: ${tsString(title)},`);
  lines.push(`    summary: ${tsString(summary)},`);
  lines.push(`    duration: ${tsString(duration)},`);
  lines.push(`    keywords: ${tsStringArray(keywords)},`);
  lines.push(`    relatedCommands: ${tsStringArray(relatedCommands)},`);
  if (isCommand && item.academyCommand !== null) {
    const acadCmd = item.academyCommand || item.command;
    if (acadCmd) lines.push(`    academyCommand: ${tsString(acadCmd)},`);
  }
  lines.push(`    articleIds: ${tsStringArray(articleIds)},`);
  if (item.requiresFeatures?.length) {
    lines.push(`    requiresFeatures: ${tsStringArray(item.requiresFeatures)},`);
  }
  lines.push('  }),');
  return lines.join('\n');
}

/** Insert new commandFilm and/or taskFilm snippets into helpVideoCatalog.ts cleanly. */
export function insertIntoHelpCatalogSource(src, commandSnippets, taskSnippets) {
  const eol = src.includes('\r\n') ? '\r\n' : '\n';
  let out = src;

  if (commandSnippets.length > 0) {
    const startIdx = out.indexOf('export const HELP_COMMAND_VIDEO_SPECS');
    if (startIdx < 0) throw new Error('HELP_COMMAND_VIDEO_SPECS not found in helpVideoCatalog.ts');
    const closeMatch = /\r?\n\];/.exec(out.slice(startIdx));
    if (!closeMatch) throw new Error('Closing ]; for HELP_COMMAND_VIDEO_SPECS not found');
    const insertPos = startIdx + closeMatch.index;
    const block = commandSnippets.join('\n').replace(/\r?\n/g, eol);
    out = `${out.slice(0, insertPos)}${eol}${block}${out.slice(insertPos)}`;
  }

  if (taskSnippets.length > 0) {
    const startIdx = out.indexOf('export const HELP_TASK_VIDEO_SPECS');
    if (startIdx < 0) throw new Error('HELP_TASK_VIDEO_SPECS not found in helpVideoCatalog.ts');
    const closeMatch = /\r?\n\];/.exec(out.slice(startIdx));
    if (!closeMatch) throw new Error('Closing ]; for HELP_TASK_VIDEO_SPECS not found');
    const insertPos = startIdx + closeMatch.index;
    const block = taskSnippets.join('\n').replace(/\r?\n/g, eol);
    out = `${out.slice(0, insertPos)}${eol}${block}${out.slice(insertPos)}`;
  }

  return out;
}

/** Verify candidates against YouTube's public oEmbed endpoint (no login, no API key). */
export async function verifyItemsViaOEmbed(
  items,
  { channelHandle = 'Desk2D', delayMs = OEMBED_DELAY_MS, fetchImpl = fetch } = {},
) {
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const verified = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (item.isShort) {
      verified.push({ ...item, oembedChecked: false });
      continue;
    }
    if (i > 0 && delayMs > 0) await sleep(delayMs);
    const watchUrl = `https://www.youtube.com/watch?v=${item.youtubeId}`;
    const oembedUrl = `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(watchUrl)}`;
    const res = await fetchImpl(oembedUrl);
    if (res.status === 429) {
      throw new Error('YouTube oEmbed returned HTTP 429 (rate limited). Stopped immediately.');
    }
    if (res.status === 200) {
      const data = await res.json();
      const authorUrl = String(data.author_url || '');
      const onChannel = !channelHandle || authorUrl.toLowerCase().endsWith(`/@${channelHandle.toLowerCase()}`);
      verified.push({
        ...item,
        isPublic: onChannel,
        oembedStatus: 200,
        oembedTitle: String(data.title || ''),
        oembedAuthorUrl: authorUrl,
        oembedChecked: true,
      });
    } else {
      verified.push({
        ...item,
        isPublic: false,
        oembedStatus: res.status,
        oembedChecked: true,
      });
    }
  }
  return verified;
}

/** Check or update website/content/youtube.json, youtube-verified.json, and helpVideoCatalog.ts. */
export function syncRepoCatalog({
  repoRoot,
  items,
  write = false,
  today = new Date().toISOString().slice(0, 10),
}) {
  const youtubePath = path.join(repoRoot, 'website', 'content', 'youtube.json');
  const verifiedPath = path.join(repoRoot, 'website', 'content', 'youtube-verified.json');
  const helpCatalogPath = path.join(repoRoot, 'src', 'libs', 'core', 'helpVideoCatalog.ts');
  const helpContentPath = path.join(repoRoot, 'src', 'libs', 'core', 'helpContent.ts');

  const youtubeJson = JSON.parse(fs.readFileSync(youtubePath, 'utf8'));
  const youtubeVerifiedJson = fs.existsSync(verifiedPath)
    ? JSON.parse(fs.readFileSync(verifiedPath, 'utf8'))
    : { $comment: '', videos: {} };
  const helpCatalogSrc = fs.readFileSync(helpCatalogPath, 'utf8');
  const helpContentSrc = fs.existsSync(helpContentPath) ? fs.readFileSync(helpContentPath, 'utf8') : '';
  const helpSlugs = extractHelpVideoSlugs(helpCatalogSrc, helpContentSrc);

  const report = comparePublishedCatalog({
    published: items,
    youtubeJson,
    youtubeVerifiedJson,
    helpSlugs,
  });

  if (!write || report.ok) {
    return { ...report, written: { youtube: 0, help: 0, verified: 0 } };
  }

  const channelId = /\/channel\/([A-Za-z0-9_-]{24})/.exec(youtubeJson.channel?.url || '')?.[1] || '';
  let addedYoutube = 0;
  let addedVerified = 0;
  const cmdSnippets = [];
  const taskSnippets = [];

  for (const item of report.missingInYoutube) {
    if (youtubeJson.videos.some((v) => v.youtubeId === item.youtubeId || redirectSlug(v) === item.slug)) {
      throw new Error(`Conflicting video ID or slug for ${item.slug}. Review the existing entry before syncing.`);
    }
    youtubeJson.videos.push(buildYoutubeEntry(item));
    addedYoutube++;
  }

  for (const item of report.missingInHelp) {
    const snippet = buildHelpVideoSnippet(item);
    if (item.kind === 'command') cmdSnippets.push(snippet);
    else taskSnippets.push(snippet);
  }

  for (const item of report.missingInVerified) {
    youtubeVerifiedJson.videos[item.youtubeId] = {
      slug: item.slug,
      title: item.youtubeTitle || item.oembedTitle || item.en?.title || item.title,
      seconds: Math.round(Number(item.seconds)),
      public: true,
      channelId: item.channelId || channelId,
      checked: today,
    };
    addedVerified++;
  }

  if (addedYoutube > 0) {
    fs.writeFileSync(youtubePath, `${JSON.stringify(youtubeJson, null, 2)}\n`, 'utf8');
    const targetsPath = path.join(repoRoot, 'website', 'functions', 'v', 'targets.js');
    if (fs.existsSync(path.dirname(targetsPath))) {
      const channelUrl = String(youtubeJson.channel?.url || '').trim();
      const videoRedirectTargets = { channel: channelUrl };
      for (const v of youtubeJson.videos || []) {
        if (v.status !== 'live') continue;
        videoRedirectTargets[redirectSlug(v)] = `https://www.youtube.com/watch?v=${v.youtubeId}`;
      }
      const nextTargets = [
        '// Auto-generated by website/build.mjs from website/content/youtube.json.',
        '// Do not edit by hand — update website/content/youtube.json and run `npm --prefix website run build`.',
        `export const VIDEO_CHANNEL_URL = ${JSON.stringify(channelUrl)};`,
        `export const VIDEO_TARGETS = Object.freeze(${JSON.stringify(videoRedirectTargets, null, 2)});`,
        '',
      ].join('\n');
      fs.writeFileSync(targetsPath, nextTargets, 'utf8');
    }
  }
  if (cmdSnippets.length > 0 || taskSnippets.length > 0) {
    const nextHelpSrc = insertIntoHelpCatalogSource(helpCatalogSrc, cmdSnippets, taskSnippets);
    fs.writeFileSync(helpCatalogPath, nextHelpSrc, 'utf8');
  }
  if (addedVerified > 0) {
    const sortedVideos = Object.fromEntries(
      Object.entries(youtubeVerifiedJson.videos).sort(([a], [b]) => a.localeCompare(b)),
    );
    youtubeVerifiedJson.videos = sortedVideos;
    fs.writeFileSync(verifiedPath, `${JSON.stringify(youtubeVerifiedJson, null, 2)}\n`, 'utf8');
  }

  return {
    ...report,
    written: {
      youtube: addedYoutube,
      help: cmdSnippets.length + taskSnippets.length,
      verified: addedVerified,
    },
  };
}

async function main(argv) {
  const getArg = (flag) => {
    const i = argv.indexOf(flag);
    return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : '';
  };

  if (argv.includes('--help') || argv.includes('-h')) {
    console.log('Usage: node scripts/sync-help-videos.mjs --from <manifest.json> [--repo <dir>] [--check | --write] [--verify-oembed]');
    return 0;
  }

  const fromFile = getArg('--from');
  if (!fromFile) {
    console.error('FAIL: missing required --from <manifest.json>');
    return 2;
  }

  const repoRoot = path.resolve(getArg('--repo') || process.cwd());
  const write = argv.includes('--write');
  const verifyOembed = argv.includes('--verify-oembed');

  const raw = JSON.parse(fs.readFileSync(fromFile, 'utf8'));
  let items = Array.isArray(raw) ? raw : raw.videos || raw.items || [];

  if (verifyOembed) {
    const ytJson = JSON.parse(fs.readFileSync(path.join(repoRoot, 'website', 'content', 'youtube.json'), 'utf8'));
    const existingIds = new Set((ytJson.videos || []).filter((v) => v.status === 'live').map((v) => v.youtubeId));
    const toVerify = items.filter((it) => !it.isShort && !existingIds.has(it.youtubeId));
    const alreadyIn = items.filter((it) => it.isShort || existingIds.has(it.youtubeId));
    const checked = await verifyItemsViaOEmbed(toVerify, { channelHandle: ytJson.channel?.handle || 'Desk2D' });
    items = [...alreadyIn, ...checked];
  }

  const res = syncRepoCatalog({ repoRoot, items, write });

  if (write) {
    console.log(
      `SYNC WRITTEN: youtube.json +${res.written.youtube}, helpVideoCatalog.ts +${res.written.help}, youtube-verified.json +${res.written.verified} (scheduled skipped: ${res.scheduledCount}, shorts skipped: ${res.shortCount}).`,
    );
    return 0;
  }

  if (!res.ok) {
    console.error(`FAIL: ${res.missingAny.length} public video(s) missing from app/website catalogs:`);
    for (const m of res.missingAny) {
      const where = [
        m.missingYoutube ? 'youtube.json' : '',
        m.missingHelp ? 'helpVideoCatalog.ts' : '',
        m.missingVerified ? 'youtube-verified.json' : '',
      ].filter(Boolean).join(', ');
      console.error(`  - ${m.slug} (${m.youtubeId}) missing in: ${where}`);
    }
    if (res.scheduledCount > 0) {
      console.log(`Note: ${res.scheduledCount} scheduled (not yet public) video(s) ignored.`);
    }
    return 1;
  }

  console.log(
    `PASS: all ${res.publicCount} public full-length video(s) are present in youtube.json, helpVideoCatalog.ts, and youtube-verified.json (${res.scheduledCount} scheduled, ${res.shortCount} shorts skipped).`,
  );
  return 0;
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
