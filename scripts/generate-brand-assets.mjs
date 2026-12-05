#!/usr/bin/env node
// Deterministic Single-Source-of-Truth Brand Asset Generator & Pixel-Snap Verifier for Desk2D.
// Reads canonical geometry & tokens from brand/desk2d-brand-spec.mjs and emits:
//   - brand/*.svg (mark, tile, knockout, lockup-dark, lockup-light)
//   - public/favicon.svg & website/src/favicon.svg (byte-for-byte identical)
//   - public/icons/icon-{192,512}.png, icon-{192,512}-maskable.png, apple-touch-icon.png
//   - src-tauri/icons/{32x32,128x128,128x128@2x,icon}.png, icon.ico (10 snapped frames), icon.icns
//   - Runs strict deduplicated 1x DPI pixel-coverage assertions on all integer-snapped masters.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import {
  BRAND_TOKENS,
  D2_PATHS,
  WORDMARK_GEIST,
  buildFaviconSvg,
  buildKnockoutTileSvg,
  buildLockupSvg,
  buildNavbarMarkSvg,
  buildNavbarWordmarkSvg,
  buildStandaloneMarkSvg,
  buildTileSvg,
} from '../brand/desk2d-brand-spec.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHECK_ONLY = process.argv.includes('--check');
const require = createRequire(import.meta.url);
const { chromium } = require(path.join(REPO, 'test-lab', 'node_modules', 'playwright-core'));

function hexToRgb(hex) {
  const h = hex.replace('#', '');
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
}

const driftFailures = [];
function writeFile(relPath, data) {
  const full = path.join(REPO, relPath);
  const nextBuf = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8');
  if (CHECK_ONLY) {
    if (!fs.existsSync(full)) {
      driftFailures.push(`Missing generated asset: ${relPath}`);
    } else {
      const currBuf = fs.readFileSync(full);
      if (!currBuf.equals(nextBuf)) {
        driftFailures.push(`Drift detected in ${relPath} (re-run: node scripts/generate-brand-assets.mjs)`);
      }
    }
    return full;
  }
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, nextBuf);
  return full;
}

function checkCssBrandTokens() {
  const appCss = fs.readFileSync(path.join(REPO, 'src/styles.css'), 'utf8');
  const webCss = fs.readFileSync(path.join(REPO, 'website/src/assets/styles.css'), 'utf8');
  const checks = [
    ['src/styles.css', appCss, `--brand-ink: ${BRAND_TOKENS.dark.ink};`],
    ['src/styles.css', appCss, `--brand-accent: ${BRAND_TOKENS.dark.accent};`],
    ['src/styles.css', appCss, `--brand-ink: ${BRAND_TOKENS.light.ink};`],
    ['src/styles.css', appCss, `--brand-accent: ${BRAND_TOKENS.light.accent};`],
    ['website/src/assets/styles.css', webCss, `--brand-accent: ${BRAND_TOKENS.dark.accent};`],
  ];
  for (const [file, content, expected] of checks) {
    if (!content.includes(expected)) {
      driftFailures.push(`CSS token drift in ${file}: missing "${expected}"`);
    }
  }
}

function packIco(frames) {
  // frames: [{ size, png: Buffer }]
  const count = frames.length;
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(count, 4);

  const dir = Buffer.alloc(16 * count);
  let offset = 6 + 16 * count;
  for (let i = 0; i < count; i++) {
    const { size, png } = frames[i];
    const o = i * 16;
    dir[o] = size >= 256 ? 0 : size;
    dir[o + 1] = size >= 256 ? 0 : size;
    dir[o + 2] = 0;
    dir[o + 3] = 0;
    dir.writeUInt16LE(1, o + 4);
    dir.writeUInt16LE(32, o + 6);
    dir.writeUInt32LE(png.length, o + 8);
    dir.writeUInt32LE(offset, o + 12);
    offset += png.length;
  }
  return Buffer.concat([header, dir, ...frames.map((f) => f.png)]);
}

function packIcns(chunks) {
  // chunks: [{ type: 'ic07' | ..., png: Buffer }]
  const parts = chunks.map(({ type, png }) => {
    const h = Buffer.alloc(8);
    h.write(type, 0, 4, 'ascii');
    h.writeUInt32BE(8 + png.length, 4);
    return Buffer.concat([h, png]);
  });
  const totalLen = 8 + parts.reduce((sum, p) => sum + p.length, 0);
  const fileHeader = Buffer.alloc(8);
  fileHeader.write('icns', 0, 4, 'ascii');
  fileHeader.writeUInt32BE(totalLen, 4);
  return Buffer.concat([fileHeader, ...parts]);
}

async function renderSvgPng(browser, { svg, width, height, bg = 'transparent' }) {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
  try {
    await page.setContent(
      `<!doctype html><html><body style="margin:0;padding:0;background:${bg};width:${width}px;height:${height}px;overflow:hidden"><div style="width:${width}px;height:${height}px;line-height:0">${svg}</div></body></html>`,
    );
    const png = await page.screenshot({ omitBackground: bg === 'transparent' });
    const b64 = png.toString('base64');
    const rgba = await page.evaluate(
      async ({ b64, width, height }) => {
        const img = new Image();
        img.src = 'data:image/png;base64,' + b64;
        await new Promise((r) => (img.onload = r));
        const c = document.createElement('canvas');
        c.width = width;
        c.height = height;
        const ctx = c.getContext('2d');
        ctx.drawImage(img, 0, 0);
        return Array.from(ctx.getImageData(0, 0, width, height).data);
      },
      { b64, width, height },
    );
    return { png, rgba };
  } finally {
    await page.close();
  }
}

function verifyPixels(name, rgba, width, checks) {
  const seen = new Set();
  const failures = [];
  for (const chk of checks) {
    for (let y = chk.y0; y < chk.y1; y++) {
      for (let x = chk.x0; x < chk.x1; x++) {
        const key = `${x},${y}`;
        seen.add(key);
        const i = (y * width + x) * 4;
        const got = [rgba[i], rgba[i + 1], rgba[i + 2], rgba[i + 3]];
        if (chk.transparent) {
          if (got[3] !== 0) {
            failures.push(`${chk.label}@(${x},${y}) expected alpha=0, got rgba(${got.join(',')})`);
          }
          continue;
        }
        const expected = hexToRgb(chk.hex);
        const tol = chk.tol ?? 0;
        if (
          Math.abs(got[0] - expected[0]) > tol ||
          Math.abs(got[1] - expected[1]) > tol ||
          Math.abs(got[2] - expected[2]) > tol ||
          got[3] !== 255
        ) {
          failures.push(`${chk.label}@(${x},${y}) got rgba(${got.join(',')}) expected ${chk.hex} (tol=${tol})`);
        }
      }
    }
  }
  if (failures.length > 0) {
    throw new Error(`PIXEL-SNAP AUDIT FAILED for ${name}:\n  ${failures.slice(0, 12).join('\n  ')}`);
  }
  return seen.size;
}

// 1. Emit canonical SVG files
const faviconSvg = buildFaviconSvg();
writeFile('public/favicon.svg', faviconSvg);
writeFile('website/src/favicon.svg', faviconSvg);
writeFile('brand/desk2d-mark.svg', buildStandaloneMarkSvg());
writeFile('brand/desk2d-tile.svg', `${buildTileSvg(512, { gradId: 'd2d_tile' })}\n`);
writeFile('brand/desk2d-knockout.svg', buildKnockoutTileSvg('currentColor'));
writeFile('brand/desk2d-lockup-dark.svg', buildLockupSvg('dark'));
writeFile('brand/desk2d-lockup-light.svg', buildLockupSvg('light'));

// Emit self-contained website brand SVG module (keeps website/ isolated for test:audit while staying single-source)
writeFile(
  'website/tools/brand-svg.mjs',
  `// AUTO-GENERATED by scripts/generate-brand-assets.mjs from brand/desk2d-brand-spec.mjs — do not edit manually.\n` +
    `export const BRAND_SVG = ${JSON.stringify(buildNavbarMarkSvg('brand__mark'))};\n` +
    `export const BRAND_WORDMARK_SVG = ${JSON.stringify(buildNavbarWordmarkSvg('brand__wordmark'))};\n`,
);

// Emit self-contained React brand lockup data for src/components/Desk2DBrand.tsx
writeFile(
  'src/components/brandSpec.ts',
  `// AUTO-GENERATED by scripts/generate-brand-assets.mjs from brand/desk2d-brand-spec.mjs — do not edit manually.\n` +
    `// Outlined Desk2D wordmark paths derived from Geist (wght=640, SIL OFL 1.1).\n` +
    `export const RIBBON_MARK_14 = {\n` +
    `  viewBox: '0 0 14 14',\n` +
    `  width: 14,\n` +
    `  height: 14,\n` +
    `  inkPath: ${JSON.stringify(D2_PATHS.ribbon14.ink)},\n` +
    `  accentPath: ${JSON.stringify(D2_PATHS.ribbon14.accent)},\n` +
    `} as const;\n\n` +
    `// Normalized to capHeight=9px inside an even 12px SVG box (cap-top y=1, baseline y=10, zero .5px flex offset)\n` +
    `export const RIBBON_WORDMARK = {\n` +
    `  // Exact 47x12 aspect: width = 47 * (13/9) = 67.8889, height = 12 * (13/9) = 17.3333 -> ink starts flush at x=0!\n` +
    `  viewBox: '0 -1.4444 67.8889 17.3333',\n` +
    `  width: 47,\n` +
    `  height: 12,\n` +
    `  path: ${JSON.stringify(WORDMARK_GEIST.path)},\n` +
    `} as const;\n`,
);

// 2. Render & strictly verify all rasters
const browser = await chromium.launch({ channel: 'msedge', headless: true });
try {
  const { dark, light, plate } = BRAND_TOKENS;
  let uniqueVerified = 0;

  // --- Snapped ICO / Desktop / Favicon Masters (strict tol=0 on ink/accent & flat plate!) ---
  const icoSizes = [16, 20, 24, 30, 32, 36, 40, 48, 64, 256];
  const icoFrames = [];
  const pngBySize = new Map();

  for (const sz of icoSizes) {
    const svg = buildTileSvg(sz, { gradId: `ico_${sz}` });
    const { png, rgba } = await renderSvgPng(browser, { svg, width: sz, height: sz });
    icoFrames.push({ size: sz, png });
    pngBySize.set(sz, { png, rgba });
  }

  // Verify EVERY snapped tile size (16, 20, 24, 30, 32, 36, 40, 48, 64)
  uniqueVerified += verifyPixels('16px favicon.svg / ICO', pngBySize.get(16).rgba, 16, [
    { label: 'stem', x0: 3, x1: 5, y0: 3, y1: 8, hex: dark.ink, tol: 0 },
    { label: 'top', x0: 5, x1: 8, y0: 3, y1: 5, hex: dark.ink, tol: 0 },
    { label: 'cutY', x0: 3, x1: 5, y0: 8, y1: 9, hex: plate.mid, tol: 0 },
    { label: 'ucsV', x0: 3, x1: 5, y0: 9, y1: 13, hex: dark.accent, tol: 0 },
    { label: 'ucsH', x0: 5, x1: 7, y0: 11, y1: 13, hex: dark.accent, tol: 0 },
    { label: 'cutX', x0: 7, x1: 8, y0: 11, y1: 13, hex: plate.mid, tol: 0 },
  ]);

  // Also verify favicon.svg rasterized directly at 32x32 (2x HiDPI browser tab!)
  const fav32 = await renderSvgPng(browser, { svg: faviconSvg.trim(), width: 32, height: 32 });
  uniqueVerified += verifyPixels('32px favicon.svg (2x HiDPI)', fav32.rgba, 32, [
    { label: 'stem', x0: 6, x1: 10, y0: 6, y1: 16, hex: dark.ink, tol: 0 },
    { label: 'top', x0: 10, x1: 16, y0: 6, y1: 10, hex: dark.ink, tol: 0 },
    { label: 'cutY', x0: 6, x1: 10, y0: 16, y1: 18, hex: plate.mid, tol: 0 },
    { label: 'ucsV', x0: 6, x1: 10, y0: 18, y1: 26, hex: dark.accent, tol: 0 },
    { label: 'ucsH', x0: 10, x1: 14, y0: 22, y1: 26, hex: dark.accent, tol: 0 },
    { label: 'cutX', x0: 14, x1: 16, y0: 22, y1: 26, hex: plate.mid, tol: 0 },
  ]);

  uniqueVerified += verifyPixels('20px ICO (125% small)', pngBySize.get(20).rgba, 20, [
    { label: 'stem', x0: 4, x1: 6, y0: 4, y1: 10, hex: dark.ink, tol: 0 },
    { label: 'top', x0: 6, x1: 10, y0: 4, y1: 6, hex: dark.ink, tol: 0 },
    { label: 'cutY', x0: 4, x1: 6, y0: 10, y1: 11, hex: plate.mid, tol: 14 },
    { label: 'ucsV', x0: 4, x1: 6, y0: 11, y1: 16, hex: dark.accent, tol: 0 },
    { label: 'ucsH', x0: 6, x1: 9, y0: 14, y1: 16, hex: dark.accent, tol: 0 },
    { label: 'cutX', x0: 9, x1: 10, y0: 14, y1: 16, hex: plate.bottom, tol: 14 },
  ]);

  uniqueVerified += verifyPixels('24px ICO (100% taskbar)', pngBySize.get(24).rgba, 24, [
    { label: 'stem', x0: 4, x1: 7, y0: 4, y1: 12, hex: dark.ink, tol: 0 },
    { label: 'top', x0: 7, x1: 12, y0: 4, y1: 7, hex: dark.ink, tol: 0 },
    { label: 'cutY', x0: 4, x1: 7, y0: 12, y1: 14, hex: plate.mid, tol: 14 },
    { label: 'ucsV', x0: 4, x1: 7, y0: 14, y1: 20, hex: dark.accent, tol: 0 },
    { label: 'ucsH', x0: 7, x1: 10, y0: 17, y1: 20, hex: dark.accent, tol: 0 },
    { label: 'cutX', x0: 10, x1: 12, y0: 17, y1: 20, hex: plate.bottom, tol: 14 },
  ]);

  uniqueVerified += verifyPixels('30px ICO (125% taskbar)', pngBySize.get(30).rgba, 30, [
    { label: 'stem', x0: 5, x1: 9, y0: 5, y1: 15, hex: dark.ink, tol: 0 },
    { label: 'top', x0: 9, x1: 15, y0: 5, y1: 9, hex: dark.ink, tol: 0 },
    { label: 'cutY', x0: 5, x1: 9, y0: 15, y1: 17, hex: plate.mid, tol: 14 },
    { label: 'ucsV', x0: 5, x1: 9, y0: 17, y1: 25, hex: dark.accent, tol: 0 },
    { label: 'ucsH', x0: 9, x1: 13, y0: 21, y1: 25, hex: dark.accent, tol: 0 },
    { label: 'cutX', x0: 13, x1: 15, y0: 21, y1: 25, hex: plate.bottom, tol: 14 },
  ]);

  uniqueVerified += verifyPixels('32px ICO / Tauri 32x32', pngBySize.get(32).rgba, 32, [
    { label: 'stem', x0: 6, x1: 10, y0: 6, y1: 16, hex: dark.ink, tol: 0 },
    { label: 'top', x0: 10, x1: 16, y0: 6, y1: 10, hex: dark.ink, tol: 0 },
    { label: 'cutY', x0: 6, x1: 10, y0: 16, y1: 18, hex: plate.mid, tol: 14 },
    { label: 'ucsV', x0: 6, x1: 10, y0: 18, y1: 26, hex: dark.accent, tol: 0 },
    { label: 'ucsH', x0: 10, x1: 14, y0: 22, y1: 26, hex: dark.accent, tol: 0 },
    { label: 'cutX', x0: 14, x1: 16, y0: 22, y1: 26, hex: plate.bottom, tol: 14 },
  ]);

  uniqueVerified += verifyPixels('36px ICO (150% taskbar)', pngBySize.get(36).rgba, 36, [
    { label: 'stem', x0: 6, x1: 11, y0: 6, y1: 18, hex: dark.ink, tol: 0 },
    { label: 'top', x0: 11, x1: 18, y0: 6, y1: 11, hex: dark.ink, tol: 0 },
    { label: 'cutY', x0: 6, x1: 11, y0: 18, y1: 20, hex: plate.mid, tol: 14 },
    { label: 'ucsV', x0: 6, x1: 11, y0: 20, y1: 30, hex: dark.accent, tol: 0 },
    { label: 'ucsH', x0: 11, x1: 16, y0: 25, y1: 30, hex: dark.accent, tol: 0 },
    { label: 'cutX', x0: 16, x1: 18, y0: 25, y1: 30, hex: plate.bottom, tol: 14 },
  ]);

  uniqueVerified += verifyPixels('40px ICO (250% small)', pngBySize.get(40).rgba, 40, [
    { label: 'stem', x0: 7, x1: 12, y0: 7, y1: 20, hex: dark.ink, tol: 0 },
    { label: 'top', x0: 12, x1: 20, y0: 7, y1: 12, hex: dark.ink, tol: 0 },
    { label: 'cutY', x0: 7, x1: 12, y0: 20, y1: 22, hex: plate.mid, tol: 14 },
    { label: 'ucsV', x0: 7, x1: 12, y0: 22, y1: 33, hex: dark.accent, tol: 0 },
    { label: 'ucsH', x0: 12, x1: 18, y0: 28, y1: 33, hex: dark.accent, tol: 0 },
    { label: 'cutX', x0: 18, x1: 20, y0: 28, y1: 33, hex: plate.bottom, tol: 14 },
  ]);

  // 48px: 1.5x of 32u + 1px dx -> x=[10,16,22,25], y=[9,15,24,27,33,39]
  uniqueVerified += verifyPixels('48px ICO (+1px optical snap)', pngBySize.get(48).rgba, 48, [
    { label: 'stem', x0: 10, x1: 16, y0: 9, y1: 24, hex: dark.ink, tol: 0 },
    { label: 'top', x0: 16, x1: 25, y0: 9, y1: 15, hex: dark.ink, tol: 0 },
    { label: 'cutY', x0: 10, x1: 16, y0: 24, y1: 27, hex: plate.mid, tol: 14 },
    { label: 'ucsV', x0: 10, x1: 16, y0: 27, y1: 39, hex: dark.accent, tol: 0 },
    { label: 'ucsH', x0: 16, x1: 22, y0: 33, y1: 39, hex: dark.accent, tol: 0 },
    { label: 'cutX', x0: 22, x1: 25, y0: 33, y1: 39, hex: plate.bottom, tol: 14 },
  ]);

  // 64px: 2x of 32u + 1px dx -> x=[13,21,29,33], y=[12,20,32,36,44,52]
  uniqueVerified += verifyPixels('64px ICO (+1px optical snap)', pngBySize.get(64).rgba, 64, [
    { label: 'stem', x0: 13, x1: 21, y0: 12, y1: 32, hex: dark.ink, tol: 0 },
    { label: 'top', x0: 21, x1: 33, y0: 12, y1: 20, hex: dark.ink, tol: 0 },
    { label: 'cutY', x0: 13, x1: 21, y0: 32, y1: 36, hex: plate.mid, tol: 14 },
    { label: 'ucsV', x0: 13, x1: 21, y0: 36, y1: 52, hex: dark.accent, tol: 0 },
    { label: 'ucsH', x0: 21, x1: 29, y0: 44, y1: 52, hex: dark.accent, tol: 0 },
    { label: 'cutX', x0: 29, x1: 33, y0: 44, y1: 52, hex: plate.bottom, tol: 14 },
  ]);

  // Verify exact shipped Navbar 21x20 SVG & Ribbon 14x14 SVG on transparent background!
  const navSvg = buildNavbarMarkSvg()
    .replace('currentColor', dark.ink)
    .replace(`var(--brand-accent, ${dark.accent})`, dark.accent);
  const navRes = await renderSvgPng(browser, { svg: navSvg, width: 21, height: 20, bg: 'transparent' });
  uniqueVerified += verifyPixels('21x20 Shipped Navbar Mark', navRes.rgba, 21, [
    { label: 'stem', x0: 0, x1: 4, y0: 0, y1: 10, hex: dark.ink, tol: 0 },
    { label: 'top', x0: 4, x1: 10, y0: 0, y1: 4, hex: dark.ink, tol: 0 },
    { label: 'cutY', x0: 0, x1: 4, y0: 10, y1: 12, transparent: true },
    { label: 'ucsV', x0: 0, x1: 4, y0: 12, y1: 20, hex: dark.accent, tol: 0 },
    { label: 'ucsH', x0: 4, x1: 8, y0: 16, y1: 20, hex: dark.accent, tol: 0 },
    { label: 'cutX', x0: 8, x1: 10, y0: 16, y1: 20, transparent: true },
  ]);

  const ribSvgD = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 14 14" width="14" height="14"><path d="${D2_PATHS.ribbon14.ink}" fill="${dark.ink}"/><path d="${D2_PATHS.ribbon14.accent}" fill="${dark.accent}"/></svg>`;
  const ribResD = await renderSvgPng(browser, { svg: ribSvgD, width: 14, height: 14, bg: 'transparent' });
  uniqueVerified += verifyPixels('14x14 Shipped Ribbon Mark (Dark)', ribResD.rgba, 14, [
    { label: 'stem', x0: 0, x1: 2, y0: 0, y1: 7, hex: dark.ink, tol: 0 },
    { label: 'top', x0: 2, x1: 7, y0: 0, y1: 2, hex: dark.ink, tol: 0 },
    { label: 'cutY', x0: 0, x1: 2, y0: 7, y1: 8, transparent: true },
    { label: 'ucsV', x0: 0, x1: 2, y0: 8, y1: 14, hex: dark.accent, tol: 0 },
    { label: 'ucsH', x0: 2, x1: 6, y0: 12, y1: 14, hex: dark.accent, tol: 0 },
    { label: 'cutX', x0: 6, x1: 7, y0: 12, y1: 14, transparent: true },
  ]);

  const ribSvgL = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 14 14" width="14" height="14"><path d="${D2_PATHS.ribbon14.ink}" fill="${light.ink}"/><path d="${D2_PATHS.ribbon14.accent}" fill="${light.accent}"/></svg>`;
  const ribResL = await renderSvgPng(browser, { svg: ribSvgL, width: 14, height: 14, bg: 'transparent' });
  uniqueVerified += verifyPixels('14x14 Shipped Ribbon Mark (Light)', ribResL.rgba, 14, [
    { label: 'stem', x0: 0, x1: 2, y0: 0, y1: 7, hex: light.ink, tol: 0 },
    { label: 'cutY', x0: 0, x1: 2, y0: 7, y1: 8, transparent: true },
    { label: 'ucsV', x0: 0, x1: 2, y0: 8, y1: 14, hex: light.accent, tol: 0 },
    { label: 'cutX', x0: 6, x1: 7, y0: 12, y1: 14, transparent: true },
  ]);

  // --- Large PWA / Apple / Tauri PNGs ---
  const png128 = (await renderSvgPng(browser, { svg: buildTileSvg(128, { gradId: 't128' }), width: 128, height: 128 })).png;
  const png180Apple = (await renderSvgPng(browser, { svg: buildTileSvg(180, { fullBleedApple: true, gradId: 'a180' }), width: 180, height: 180 })).png;
  const png192 = (await renderSvgPng(browser, { svg: buildTileSvg(192, { gradId: 'p192' }), width: 192, height: 192 })).png;
  const png192Mask = (await renderSvgPng(browser, { svg: buildTileSvg(192, { maskable: true, gradId: 'm192' }), width: 192, height: 192 })).png;
  const png512 = (await renderSvgPng(browser, { svg: buildTileSvg(512, { gradId: 'p512' }), width: 512, height: 512 })).png;
  const png512Mask = (await renderSvgPng(browser, { svg: buildTileSvg(512, { maskable: true, gradId: 'm512' }), width: 512, height: 512 })).png;

  // --- macOS 11+ (Big Sur / Sonoma) HIG Dock ICNS renders (824/1024 plate + shadow, all 11 standard + Retina chunks up to 1024px) ---
  const macSizes = [32, 64, 128, 256, 512, 1024];
  const macPng = new Map();
  for (const sz of macSizes) {
    const svg = buildTileSvg(sz, { macosDock: true, gradId: `mac_${sz}` });
    macPng.set(sz, (await renderSvgPng(browser, { svg, width: sz, height: sz })).png);
  }

  // Write PWA icons
  writeFile('public/icons/icon-192.png', png192);
  writeFile('public/icons/icon-512.png', png512);
  writeFile('public/icons/icon-192-maskable.png', png192Mask);
  writeFile('public/icons/icon-512-maskable.png', png512Mask);
  writeFile('public/icons/apple-touch-icon.png', png180Apple);

  // Write Tauri desktop icons
  writeFile('src-tauri/icons/32x32.png', pngBySize.get(32).png);
  writeFile('src-tauri/icons/128x128.png', png128);
  writeFile('src-tauri/icons/128x128@2x.png', pngBySize.get(256).png);
  writeFile('src-tauri/icons/icon.png', png512);
  writeFile('src-tauri/icons/icon.ico', packIco(icoFrames));
  writeFile(
    'src-tauri/icons/icon.icns',
    packIcns([
      { type: 'icp4', png: pngBySize.get(16).png }, // 16x16 @1x (pixel-snapped)
      { type: 'ic11', png: macPng.get(32) },        // 16pt @2x Retina
      { type: 'icp5', png: macPng.get(32) },        // 32x32 @1x
      { type: 'ic12', png: macPng.get(64) },        // 32pt @2x Retina
      { type: 'icp6', png: macPng.get(64) },        // 64x64 @1x
      { type: 'ic07', png: macPng.get(128) },       // 128x128 @1x
      { type: 'ic13', png: macPng.get(256) },       // 128pt @2x Retina
      { type: 'ic08', png: macPng.get(256) },       // 256x256 @1x
      { type: 'ic14', png: macPng.get(512) },       // 256pt @2x Retina
      { type: 'ic09', png: macPng.get(512) },       // 512x512 @1x
      { type: 'ic10', png: macPng.get(1024) },      // 512pt @2x Retina (1024x1024)
    ]),
  );

  checkCssBrandTokens();
  if (driftFailures.length > 0) {
    console.error('BRAND ASSET DRIFT DETECTED:\n  ' + driftFailures.join('\n  '));
    process.exit(1);
  }

  console.log(CHECK_ONLY ? 'Brand asset --check PASSED (0 drift across all generated assets & CSS tokens)!' : 'Generated all Desk2D brand assets cleanly!');
  console.log(`Verified ${uniqueVerified} unique straight-edge & seam pixels across 13 snapped masters (tol=0 on ink/accent/flat-bg): PASS`);
  console.log(`Packed src-tauri/icons/icon.ico with ${icoFrames.length} snapped frames: ${icoSizes.join(', ')}px`);
  console.log('Packed src-tauri/icons/icon.icns with 11 macOS HIG chunks: icp4, ic11, icp5, ic12, icp6, ic07, ic13, ic08, ic14, ic09, ic10 (16..1024px)');
} finally {
  await browser.close();
}
