// Canonical Single Source of Truth for the Desk2D Brand Identity (UCS L-Axis D — D2).
// Zero external dependencies. Consumed by:
//   - scripts/generate-brand-assets.mjs (SVG/PNG/ICO/ICNS generator & pixel-snap verifier)
//   - website/tools/render-pages.mjs (desk2d.com navbar mark & outlined Geist-640 wordmark)
//   - src/components/Desk2DBrand.tsx (in-app Ribbon lockup)
//
// License: GNU GPL v3.0 or later (GPL-3.0-or-later).
// Outlined wordmark geometry derived from Geist (SIL Open Font License 1.1).

export const BRAND_TOKENS = {
  dark: {
    ink: '#e8eef6',
    accent: '#38d9ff',
    bg: '#07090d',
    ribbonBg: '#0c1016',
  },
  light: {
    ink: '#0f172a',
    accent: '#0277bd',
    bg: '#ffffff',
    ribbonBg: '#f1f5f9',
  },
  plate: {
    top: '#172030',
    mid: '#121926',
    bottom: '#0b1019',
    rimRgba: 'rgba(186,214,247,0.16)',
    rimHeroRgba: 'rgba(186,214,247,0.14)',
  },
  optical: {
    dx: 0.48,
    dy: 0.20,
    maskScale: 0.78,
  },
};

// Master 32x32 D2 UCS L-Axis geometry (20.25u x 20u, 4u straight walls, 4.25u 3-o'clock optical arc, 2u cuts, 8x8u 1:1 UCS L)
export const D2_PATHS = {
  master32: {
    ink: 'M6 6 H16 A10.25 10 0 0 1 16 26 V22 A6 6 0 0 0 16 10 H10 V16 H6 Z',
    accent: 'M6 18 H10 V22 H14 V26 H6 Z',
    // Pre-shifted by (dx=0.48, dy=0.20) for single-path fill-rule="evenodd" knockout (zero <mask>/<defs>)
    inkShifted: 'M6.48 6.2 H16.48 A10.25 10 0 0 1 16.48 26.2 V22.2 A6 6 0 0 0 16.48 10.2 H10.48 V16.2 H6.48 Z',
    accentShifted: 'M6.48 18.2 H10.48 V22.2 H14.48 V26.2 H6.48 Z',
    plateOuter: 'M7 0 H25 A7 7 0 0 1 32 7 V25 A7 7 0 0 1 25 32 H7 A7 7 0 0 1 0 25 V7 A7 7 0 0 1 7 0 Z',
  },
  // Purpose-built integer pixel-snapped masters (0% straight-edge & seam blur at 1x DPI)
  ribbon14: {
    // 14x14 tight bare mark: 2px walls, 1px cuts, 6x6 symmetric L
    ink: 'M0 0 H7 A7 7 0 0 1 7 14 V12 A5 5 0 0 0 7 2 H2 V7 H0 Z',
    accent: 'M0 8 H2 V12 H6 V14 H0 Z',
  },
  tile16: {
    // 16x16 plated tile & canonical favicon.svg: 10x10 mark, 2px walls, 1px cuts, 4x4 symmetric L (62.5% fill; scales 2x->32 & 3x->48 exact)
    ink: 'M3 3 H8 A5 5 0 0 1 8 13 V11 A3 3 0 0 0 8 5 H5 V8 H3 Z',
    accent: 'M3 9 H5 V11 H7 V13 H3 Z',
  },
  bare16: {
    // 16x16 bare mark: 12x12 mark, 2px walls, 1px cuts, 5x5 symmetric L
    ink: 'M2 2 H8 A6 6 0 0 1 8 14 V12 A4 4 0 0 0 8 4 H4 V8 H2 Z',
    accent: 'M2 9 H4 V12 H7 V14 H2 Z',
  },
  tile20: {
    // 20x20 Windows 125% small ICO: 12x12 mark, 2px walls, 1px cuts, 5x5 symmetric L
    ink: 'M4 4 H10 A6 6 0 0 1 10 16 V14 A4 4 0 0 0 10 6 H6 V10 H4 Z',
    accent: 'M4 11 H6 V14 H9 V16 H4 Z',
    rx: 4,
  },
  tile24: {
    // 24x24 Windows 100% taskbar ICO: 16x16 mark, 3px walls, 2px cuts, 6x6 symmetric L
    ink: 'M4 4 H12 A8 8 0 0 1 12 20 V17 A5 5 0 0 0 12 7 H7 V12 H4 Z',
    accent: 'M4 14 H7 V17 H10 V20 H4 Z',
    rx: 5,
  },
  tile30: {
    // 30x30 Windows 125% taskbar ICO: 20x20 mark, 4px walls, 2px cuts, 8x8 symmetric L
    ink: 'M5 5 H15 A10 10 0 0 1 15 25 V21 A6 6 0 0 0 15 9 H9 V15 H5 Z',
    accent: 'M5 17 H9 V21 H13 V25 H5 Z',
    rx: 6,
  },
  tile36: {
    // 36x36 Windows 150% taskbar ICO: 24x24 mark, 5px walls, 2px cuts, 10x10 symmetric L
    ink: 'M6 6 H18 A12 12 0 0 1 18 30 V25 A7 7 0 0 0 18 11 H11 V18 H6 Z',
    accent: 'M6 20 H11 V25 H16 V30 H6 Z',
    rx: 8,
  },
  tile40: {
    // 40x40 Windows 250% small ICO: 26x26 mark, 5px walls, 2px cuts, 11x11 symmetric L
    ink: 'M7 7 H20 A13 13 0 0 1 20 33 V28 A8 8 0 0 0 20 12 H12 V20 H7 Z',
    accent: 'M7 22 H12 V28 H18 V33 H7 Z',
    rx: 9,
  },
};

// Outlined Geist (wght=640, SIL OFL 1.1) vector wordmark for "Desk2D", normalized to capHeight = 13.0 (baseline at y=13, cap-top at y=0)
export const WORDMARK_GEIST = {
  capHeight: 13.0,
  width: 67.18,
  path: 'M0 0H4.39Q7.51 0 9.21 1.69Q10.9 3.39 10.9 6.52Q10.9 9.63 9.24 11.32Q7.58 13 4.5 13H0ZM8.27 6.51Q8.27 4.32 7.31 3.25Q6.35 2.18 4.39 2.18H2.54V10.82H4.39Q6.35 10.82 7.31 9.76Q8.27 8.69 8.27 6.51Z M12.08 8.1Q12.08 6.58 12.68 5.41Q13.27 4.25 14.36 3.62Q15.45 2.99 16.89 2.99Q18.31 2.99 19.37 3.62Q20.44 4.25 21.02 5.44Q21.6 6.63 21.6 8.25V8.79H14.67Q14.72 10 15.33 10.63Q15.93 11.26 16.97 11.26Q17.72 11.26 18.21 10.94Q18.71 10.61 18.92 9.98L21.46 10.13Q21.07 11.57 19.86 12.4Q18.65 13.22 16.93 13.22Q15.47 13.22 14.37 12.59Q13.27 11.96 12.68 10.8Q12.08 9.64 12.08 8.1ZM16.89 4.91Q15.97 4.91 15.38 5.5Q14.8 6.09 14.67 7.17H19.02Q18.95 6.06 18.39 5.49Q17.83 4.91 16.89 4.91Z M22.75 9.92 25.3 9.81Q25.43 10.57 25.93 10.97Q26.43 11.37 27.38 11.37Q28.18 11.37 28.62 11.11Q29.05 10.85 29.05 10.32Q29.05 9.99 28.89 9.78Q28.73 9.56 28.28 9.4Q27.84 9.24 26.97 9.09Q25.45 8.84 24.58 8.46Q23.72 8.09 23.36 7.52Q22.99 6.95 22.99 6.09Q22.99 4.68 24.08 3.83Q25.17 2.99 27.22 2.99Q29.16 2.99 30.25 3.9Q31.34 4.81 31.55 6.31L29.02 6.42Q28.91 5.68 28.43 5.26Q27.96 4.84 27.19 4.84Q26.41 4.84 25.99 5.16Q25.58 5.48 25.58 6Q25.58 6.38 25.76 6.63Q25.95 6.87 26.36 7.03Q26.77 7.18 27.51 7.29Q29.06 7.53 29.96 7.9Q30.86 8.28 31.25 8.85Q31.64 9.42 31.64 10.28Q31.64 11.67 30.48 12.45Q29.32 13.22 27.37 13.22Q25.94 13.22 24.92 12.8Q23.9 12.39 23.37 11.64Q22.83 10.9 22.75 9.92Z M33.3 0H35.81V7.47L39.67 3.21H42.72L38.91 7.27L42.84 13H40.06L37.27 8.72L35.81 10.28V13H33.3Z M49.13 6.13Q50.08 5.62 50.58 5.27Q51.08 4.91 51.31 4.54Q51.53 4.17 51.53 3.64Q51.53 2.85 51.01 2.37Q50.49 1.89 49.54 1.89Q48.48 1.89 47.86 2.49Q47.23 3.09 47.08 4.25L44.47 4.09Q44.65 2.03 45.97 0.87Q47.29 -0.29 49.52 -0.29Q50.96 -0.29 52.01 0.2Q53.05 0.69 53.6 1.56Q54.15 2.44 54.15 3.6Q54.15 4.61 53.81 5.31Q53.48 6 52.75 6.58Q52.03 7.17 50.7 7.87Q49.14 8.7 48.34 9.46Q47.53 10.23 47.48 10.82H54.15V13H44.44Q44.44 11.37 44.89 10.17Q45.33 8.98 46.35 8.02Q47.37 7.05 49.13 6.13Z M56.28 0H60.67Q63.8 0 65.49 1.69Q67.18 3.39 67.18 6.52Q67.18 9.63 65.52 11.32Q63.86 13 60.78 13H56.28ZM64.56 6.51Q64.56 4.32 63.6 3.25Q62.64 2.18 60.67 2.18H58.83V10.82H60.67Q62.64 10.82 63.6 9.76Q64.56 8.69 64.56 6.51Z',
};

/**
 * Canonical browser favicon.svg (borderless #121926 plated 16x16 tile, rx=3).
 * Scales cleanly to 16x16 (1x), 32x32 (2x HiDPI), and 48x48 (3x) with 0% straight-edge blur.
 */
export function buildFaviconSvg() {
  const { dark, plate } = BRAND_TOKENS;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" rx="3" fill="${plate.mid}"/><path d="${D2_PATHS.tile16.ink}" fill="${dark.ink}"/><path d="${D2_PATHS.tile16.accent}" fill="${dark.accent}"/></svg>\n`;
}

/**
 * Pixel-snapped plated app tile SVG for any target raster size.
 * - 16, 20, 24, 30, 36, 40: dedicated native integer masters (0% straight/cut blur).
 * - 32: exact integer coordinates (dx=0, dy=0).
 * - 48, 64: optical offset rounded to whole device pixels (+1px horizontal, 0px vertical).
 * - >= 120: smooth exact optical offset (dx=+0.48u, dy=+0.20u) with device-pixel-calibrated hairline rim.
 * - maskable=true: full-bleed plate (rx=0), zero rim, 0.78x scale (r_max=10.88u <= 12.80u safe radius).
 * - fullBleedApple=true: full-bleed plate (rx=0), zero rim, 0.92x scale for iOS apple-touch-icon (180x180).
 */
export function buildTileSvg(sizePx, opts = {}) {
  const { dark, plate, optical } = BRAND_TOKENS;
  const ink = opts.ink ?? dark.ink;
  const accent = opts.accent ?? dark.accent;
  const maskable = Boolean(opts.maskable);
  const fullBleedApple = Boolean(opts.fullBleedApple);
  const gradId = opts.gradId ?? `d2d_plate_${sizePx}`;

  if (!maskable && !fullBleedApple && sizePx === 16) {
    return buildFaviconSvg().trim();
  }

  // Native non-power-of-2 integer masters (20, 24, 30, 36, 40)
  const nativeMap = {
    20: D2_PATHS.tile20,
    24: D2_PATHS.tile24,
    30: D2_PATHS.tile30,
    36: D2_PATHS.tile36,
    40: D2_PATHS.tile40,
  };
  if (!maskable && !fullBleedApple && nativeMap[sizePx]) {
    const m = nativeMap[sizePx];
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${sizePx} ${sizePx}" width="${sizePx}" height="${sizePx}"><defs><linearGradient id="${gradId}" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="${plate.top}"/><stop offset="100%" stop-color="${plate.bottom}"/></linearGradient></defs><rect width="${sizePx}" height="${sizePx}" rx="${m.rx}" fill="url(#${gradId})"/><rect x="0.5" y="0.5" width="${sizePx - 1}" height="${sizePx - 1}" rx="${m.rx - 0.5}" fill="none" stroke="${plate.rimRgba}" stroke-width="1"/><path d="${m.ink}" fill="${ink}"/><path d="${m.accent}" fill="${accent}"/></svg>`;
  }

  // 32u master for 32, 48, 64, 120+ and maskable/apple exports
  let dx = optical.dx;
  let dy = optical.dy;
  if (!maskable && !fullBleedApple && sizePx <= 64) {
    // Round optical offset to exact whole device pixels so 32, 48, 64 stay 100% razor-sharp!
    const pxScale = sizePx / 32;
    const dxPx = sizePx === 32 ? 0 : Math.round(optical.dx * pxScale);
    const dyPx = 0;
    dx = dxPx / pxScale;
    dy = dyPx / pxScale;
  }

  const isFullBleed = maskable || fullBleedApple;
  const macosDock = Boolean(opts.macosDock);
  const rimDevicePx = sizePx <= 64 ? 1.0 : sizePx <= 160 ? 1.5 : 2.0;
  const rimStroke = +(rimDevicePx * (32 / sizePx)).toFixed(4);
  const rimInset = +(rimStroke / 2).toFixed(4);
  const rimRadius = +(7 - rimInset).toFixed(4);
  const rimColor = sizePx <= 64 ? plate.rimRgba : plate.rimHeroRgba;

  if (macosDock) {
    // Apple macOS 11+ (Big Sur / Sonoma / Sequoia) HIG Dock icon:
    // 824/1024 (80.46875%) rounded-square plate centered with subtle ambient drop shadow.
    const plateScale = 824 / 1024; // 0.8046875 -> 25.75u on 32u grid
    const inset = (32 - 32 * plateScale) / 2; // 3.125u margin on all 4 sides
    const innerPlateSize = +(32 * plateScale).toFixed(4); // 25.75
    const rxMac = +(innerPlateSize * 0.225).toFixed(4); // 5.7938 (~185.4/1024 Apple HIG corner ratio)
    const macRimStroke = +(Math.max(1, sizePx / 256) * (32 / sizePx)).toFixed(4);
    const macRimInset = +(macRimStroke / 2).toFixed(4);
    const filterId = `${gradId}_sh`;
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="${sizePx}" height="${sizePx}"><defs><linearGradient id="${gradId}" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="${plate.top}"/><stop offset="100%" stop-color="${plate.bottom}"/></linearGradient><filter id="${filterId}" x="-20%" y="-20%" width="140%" height="140%"><feDropShadow dx="0" dy="0.45" stdDeviation="0.55" flood-color="#000000" flood-opacity="0.42"/></filter></defs><g filter="url(#${filterId})"><rect x="${inset}" y="${inset}" width="${innerPlateSize}" height="${innerPlateSize}" rx="${rxMac}" fill="url(#${gradId})"/><rect x="${+(inset + macRimInset).toFixed(4)}" y="${+(inset + macRimInset).toFixed(4)}" width="${+(innerPlateSize - macRimStroke).toFixed(4)}" height="${+(innerPlateSize - macRimStroke).toFixed(4)}" rx="${+(rxMac - macRimInset).toFixed(4)}" fill="none" stroke="${plate.rimHeroRgba}" stroke-width="${macRimStroke}"/></g><g transform="translate(16 16) scale(${plateScale}) translate(${-16 + optical.dx} ${-16 + optical.dy})"><path d="${D2_PATHS.master32.ink}" fill="${ink}"/><path d="${D2_PATHS.master32.accent}" fill="${accent}"/></g></svg>`;
  }

  let transform = '';
  if (maskable) {
    transform = `translate(16 16) scale(${optical.maskScale}) translate(${-16 + optical.dx} ${-16 + optical.dy})`;
  } else if (fullBleedApple) {
    transform = `translate(16 16) scale(0.92) translate(${-16 + optical.dx} ${-16 + optical.dy})`;
  } else if (dx !== 0 || dy !== 0) {
    transform = `translate(${+dx.toFixed(4)} ${+dy.toFixed(4)})`;
  }

  const gOpen = transform ? `<g transform="${transform}">` : '';
  const gClose = transform ? '</g>' : '';
  const rimEl = isFullBleed
    ? ''
    : `<rect x="${rimInset}" y="${rimInset}" width="${+(32 - rimStroke).toFixed(4)}" height="${+(32 - rimStroke).toFixed(4)}" rx="${rimRadius}" fill="none" stroke="${rimColor}" stroke-width="${rimStroke}"/>`;

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="${sizePx}" height="${sizePx}"><defs><linearGradient id="${gradId}" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="${plate.top}"/><stop offset="100%" stop-color="${plate.bottom}"/></linearGradient></defs><rect width="32" height="32" rx="${isFullBleed ? 0 : 7}" fill="url(#${gradId})"/>${rimEl}${gOpen}<path d="${D2_PATHS.master32.ink}" fill="${ink}"/><path d="${D2_PATHS.master32.accent}" fill="${accent}"/>${gClose}</svg>`;
}

/**
 * Pure single-path fill-rule="evenodd" monochrome knockout tile (zero <mask>, zero <defs>, zero IDs).
 */
export function buildKnockoutTileSvg(fillColor = 'currentColor') {
  const { plateOuter, inkShifted, accentShifted } = D2_PATHS.master32;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><path fill-rule="evenodd" fill="${fillColor}" d="${plateOuter} ${inkShifted} ${accentShifted}"/></svg>\n`;
}

/**
 * Standalone tight vector brand mark (20.25 x 20 aspect, zero invisible padding).
 */
export function buildStandaloneMarkSvg(ink = BRAND_TOKENS.dark.ink, accent = BRAND_TOKENS.dark.accent) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="6 6 20.25 20"><path d="${D2_PATHS.master32.ink}" fill="${ink}"/><path d="${D2_PATHS.master32.accent}" fill="${accent}"/></svg>\n`;
}

/**
 * Website navbar integer 1u=1px mark (21x20 box, exact 4px walls & 2px cuts at 1x DPI).
 */
export function buildNavbarMarkSvg(className = 'brand__mark') {
  return `<svg class="${className}" viewBox="6 6 21 20" width="21" height="20" aria-hidden="true"><path d="${D2_PATHS.master32.ink}" fill="currentColor"/><path d="${D2_PATHS.master32.accent}" fill="var(--brand-accent, ${BRAND_TOKENS.dark.accent})"/></svg>`;
}

/**
 * Outlined Geist-640 SVG wordmark for website navbar (13px cap height, 16px even height -> cap-top at y=2, baseline at y=15, zero .5px flex offset).
 */
export function buildNavbarWordmarkSvg(className = 'brand__wordmark') {
  return `<svg class="${className}" viewBox="0 -2 ${WORDMARK_GEIST.width} 16" width="67" height="16" aria-hidden="true"><path d="${WORDMARK_GEIST.path}" fill="currentColor"/></svg>`;
}

/**
 * Standalone full lockup SVG (dark or light) for brand kit / docs / README.
 */
export function buildLockupSvg(theme = 'dark') {
  const { ink, accent } = theme === 'light' ? BRAND_TOKENS.light : BRAND_TOKENS.dark;
  // 20px tall mark at x=0..20.25 + 9px visual gap -> wordmark starts at x=29.25, capHeight=13 centered vertically (y = (20-13)/2 = 3.5)
  const totalW = +(29.25 + WORDMARK_GEIST.width).toFixed(2);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${totalW} 20" width="${Math.ceil(totalW)}" height="20" role="img" aria-label="Desk2D"><g transform="translate(-6 -6)"><path d="${D2_PATHS.master32.ink}" fill="${ink}"/><path d="${D2_PATHS.master32.accent}" fill="${accent}"/></g><g transform="translate(29.25 3.5)"><path d="${WORDMARK_GEIST.path}" fill="${ink}"/></g></svg>\n`;
}
