import { BBox, bboxExpand, bboxSize, isBBoxValid, Point2D } from '@geom/index';
import { CadDocument, CadEntity, documentBBox, entityBBox, entityMatchesBox, isEntityVisible } from '@core/index';
import { exportDocumentToSvg } from '@export/index';

export interface RenderPreviewOptions {
  width?: number;
  height?: number;
  theme?: 'dark' | 'light';
  monochrome?: boolean;
  showGrid?: boolean;
  showAxes?: boolean;
  showScaleBar?: boolean;
  showEntityIds?: boolean;
  bbox?: BBox;
}

export interface RenderPreviewResult {
  svg: string;
  width: number;
  height: number;
  viewBox: { minX: number; minY: number; maxX: number; maxY: number };
  visibleEntityCount: number;
  labeledEntityCount: number;
  units: string;
}

function stripIllegalXmlChars(s: string): string {
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (
      (code >= 0x00 && code <= 0x08) ||
      code === 0x0b ||
      code === 0x0c ||
      (code >= 0x0e && code <= 0x1f) ||
      code === 0x7f ||
      code === 0xfffe ||
      code === 0xffff
    ) {
      continue;
    }
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < s.length ? s.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += s[i] + s[i + 1];
        i++;
      }
      continue;
    }
    if (code >= 0xdc00 && code <= 0xdfff) {
      continue;
    }
    out += s[i];
  }
  return out;
}

function escXml(s: string): string {
  return stripIllegalXmlChars(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function precisionForSpan(span: number): number {
  if (!Number.isFinite(span) || span <= 0) return 4;
  return Math.min(12, Math.max(4, Math.ceil(-Math.log10(span)) + 3));
}

function fmt(n: number, minDecimals = 4): string {
  if (!Number.isFinite(n) || Math.abs(n) < 1e-12) return '0';
  const abs = Math.abs(n);
  const magDecimals = abs >= 1 ? 4 : Math.min(12, Math.max(4, Math.ceil(-Math.log10(abs)) + 3));
  const decimals = Math.min(12, Math.max(minDecimals, magDecimals));
  return n.toFixed(decimals).replace(/(\.\d*?[1-9])0+$|\.0+$/, '$1');
}

function niceStep(range: number, targetTicks = 6): number {
  if (!Number.isFinite(range) || range <= 0) return 10;
  const rough = range / Math.max(2, targetTicks);
  const exp = Math.floor(Math.log10(rough));
  const pow = Math.pow(10, exp);
  const frac = rough / pow;
  const nice = frac <= 1 ? 1 : frac <= 2 ? 2 : frac <= 5 ? 5 : 10;
  return nice * pow;
}

function formatTickValue(v: number, step?: number): string {
  if (Math.abs(v) < 1e-12) return '0';
  if (typeof step === 'number' && Number.isFinite(step) && step > 0 && step < 0.01 && Math.abs(v) >= 0.01 && Math.abs(v) < 1e6) {
    const dec = Math.min(9, Math.max(3, Math.ceil(-Math.log10(step)) + 1));
    return v.toFixed(dec).replace(/(\.\d*?[1-9])0+$|\.0+$/, '$1');
  }
  if (Math.abs(v) >= 10000 || Math.abs(v) < 0.01) return v.toExponential(1);
  return Number(v.toFixed(3)).toString();
}

function entityLabelAnchor(entity: CadEntity, doc: CadDocument): Point2D | null {
  switch (entity.type) {
    case 'line':
      return { x: (entity.p1.x + entity.p2.x) * 0.5, y: (entity.p1.y + entity.p2.y) * 0.5 };
    case 'circle':
    case 'arc':
    case 'ellipse':
    case 'donut':
      return entity.center;
    case 'point':
    case 'text':
    case 'mtext':
    case 'insert':
    case 'tolerance':
      return entity.position;
    default: {
      const bb = entityBBox(entity, doc);
      if (!isBBoxValid(bb)) return null;
      return { x: (bb.minX + bb.maxX) * 0.5, y: (bb.minY + bb.maxY) * 0.5 };
    }
  }
}

/**
 * Render an annotated, XML-well-formed SVG preview for LLMs and vision verification.
 * Computes proportional stroke widths against the active crop/viewport bbox, counts only
 * entities intersecting the viewport, and places drawing metadata in an escaped `<title>`.
 */
export function renderAnnotatedSvgPreview(
  doc: CadDocument,
  options: RenderPreviewOptions = {},
): RenderPreviewResult {
  const rawW = options.width ?? 960;
  const rawH = options.height ?? 640;
  if (typeof rawW !== 'number' || !Number.isFinite(rawW) || rawW < 160 || rawW > 2400) {
    throw new Error(`Invalid preview width "${String(rawW)}": expected finite number in 160..2400.`);
  }
  if (typeof rawH !== 'number' || !Number.isFinite(rawH) || rawH < 160 || rawH > 2400) {
    throw new Error(`Invalid preview height "${String(rawH)}": expected finite number in 160..2400.`);
  }
  const width = Math.round(rawW);
  const height = Math.round(rawH);
  const theme = options.theme ?? 'dark';
  const monochrome = options.monochrome ?? false;
  const showGrid = options.showGrid !== false;
  const showAxes = options.showAxes !== false;
  const showScaleBar = options.showScaleBar !== false;
  const showEntityIds = options.showEntityIds === true;

  // Compute target world viewport (respecting optional custom crop bbox + pixel aspect ratio)
  const hasExplicitCrop = Boolean(options.bbox && isBBoxValid(options.bbox));
  let rawBb = hasExplicitCrop ? { ...options.bbox! } : documentBBox(doc);
  if (!isBBoxValid(rawBb)) {
    rawBb = { minX: -100, minY: -100, maxX: 100, maxY: 100 };
  }
  const sz = bboxSize(rawBb);
  const span = Math.max(sz.width, sz.height);
  const pad = hasExplicitCrop
    ? Math.max(1e-9, span * 0.04)
    : Math.max(1e-6, Math.max(span, span > 0 ? 0 : 10) * 0.08);
  let padded = bboxExpand(rawBb, pad);

  // Match requested pixel aspect ratio so nothing gets squished and grid/labels stay proportional
  const targetAspect = width / height;
  const curW = Math.max(1e-9, padded.maxX - padded.minX);
  const curH = Math.max(1e-9, padded.maxY - padded.minY);
  const cx = (padded.minX + padded.maxX) * 0.5;
  const cy = (padded.minY + padded.maxY) * 0.5;
  let viewW = curW;
  let viewH = curH;
  if (curW / curH < targetAspect) {
    viewW = curH * targetAspect;
  } else {
    viewH = curW / targetAspect;
  }
  padded = {
    minX: cx - viewW * 0.5,
    maxX: cx + viewW * 0.5,
    minY: cy - viewH * 0.5,
    maxY: cy + viewH * 0.5,
  };

  // Pass viewportBBox so cropped views & meter-scale drawings render crisp proportional stroke widths!
  const baseSvg = exportDocumentToSvg(doc, {
    theme,
    monochrome,
    padding: 0,
    background: false,
    viewportBBox: padded,
    // A picture of the screen: the PDF underlay the user sees is drawn (never in an SVG file).
    underlays: true,
  });

  const coordDecimals = precisionForSpan(Math.min(viewW, viewH));
  const f = (n: number) => fmt(n, coordDecimals);

  const unitsPerPx = viewW / width;
  const bgFill = theme === 'dark' ? '#111622' : '#ffffff';
  const gridColor = theme === 'dark' ? '#1f293d' : '#e2e8f0';
  const axisXColor = theme === 'dark' ? '#ef4444' : '#dc2626';
  const axisYColor = theme === 'dark' ? '#22c55e' : '#16a34a';
  const tickTextColor = theme === 'dark' ? '#94a3b8' : '#475569';
  const badgeBg = theme === 'dark' ? '#0f172a' : '#f8fafc';
  const badgeStroke = theme === 'dark' ? '#38bdf8' : '#0284c7';
  const badgeText = theme === 'dark' ? '#e0f2fe' : '#0369a1';

  const bgOverlay: string[] = [];
  const fgOverlay: string[] = [];

  bgOverlay.push(
    `<rect x="${f(padded.minX)}" y="${f(-padded.maxY)}" width="${f(viewW)}" height="${f(viewH)}" fill="${bgFill}"/>`,
  );

  const step = niceStep(Math.max(viewW, viewH), 8);
  const fontSize = unitsPerPx * 11;
  const thinStroke = unitsPerPx * 1;

  if (showGrid && Number.isFinite(step) && step > 0) {
    const gridLines: string[] = [];
    const startX = Math.ceil(padded.minX / step) * step;
    const startY = Math.ceil(padded.minY / step) * step;
    const maxLines = 60;
    let count = 0;
    for (let x = startX; x <= padded.maxX + step * 1e-6 && count < maxLines; x += step, count++) {
      gridLines.push(
        `<line x1="${f(x)}" y1="${f(-padded.minY)}" x2="${f(x)}" y2="${f(-padded.maxY)}" stroke="${gridColor}" stroke-width="${f(thinStroke)}"/>`,
      );
    }
    count = 0;
    for (let y = startY; y <= padded.maxY + step * 1e-6 && count < maxLines; y += step, count++) {
      gridLines.push(
        `<line x1="${f(padded.minX)}" y1="${f(-y)}" x2="${f(padded.maxX)}" y2="${f(-y)}" stroke="${gridColor}" stroke-width="${f(thinStroke)}"/>`,
      );
    }
    bgOverlay.push(`<g id="agent-grid">${gridLines.join('')}</g>`);
  }

  if (showAxes && Number.isFinite(step) && step > 0) {
    const axisItems: string[] = [];
    if (padded.minY <= 0 && padded.maxY >= 0) {
      axisItems.push(
        `<line x1="${f(padded.minX)}" y1="0" x2="${f(padded.maxX)}" y2="0" stroke="${axisXColor}" stroke-width="${f(thinStroke * 1.4)}" stroke-opacity="0.7"/>`,
      );
    }
    if (padded.minX <= 0 && padded.maxX >= 0) {
      axisItems.push(
        `<line x1="0" y1="${f(-padded.minY)}" x2="0" y2="${f(-padded.maxY)}" stroke="${axisYColor}" stroke-width="${f(thinStroke * 1.4)}" stroke-opacity="0.7"/>`,
      );
    }

    const startX = Math.ceil(padded.minX / step) * step;
    const startY = Math.ceil(padded.minY / step) * step;
    const labelMargin = unitsPerPx * 6;
    let tickCount = 0;
    for (let x = startX; x <= padded.maxX - step * 0.15 && tickCount < 24; x += step, tickCount++) {
      if (x < padded.minX + unitsPerPx * 38) continue;
      axisItems.push(
        `<text x="${f(x)}" y="${f(-padded.minY - labelMargin)}" fill="${tickTextColor}" font-family="monospace" font-size="${f(fontSize)}" text-anchor="middle">${escXml(formatTickValue(x, step))}</text>`,
      );
    }
    tickCount = 0;
    for (let y = startY; y <= padded.maxY - step * 0.15 && tickCount < 24; y += step, tickCount++) {
      if (y < padded.minY + unitsPerPx * 22) continue;
      axisItems.push(
        `<text x="${f(padded.minX + labelMargin)}" y="${f(-y + fontSize * 0.35)}" fill="${tickTextColor}" font-family="monospace" font-size="${f(fontSize)}" text-anchor="start">${escXml(formatTickValue(y, step))}</text>`,
      );
    }
    fgOverlay.push(`<g id="agent-axes">${axisItems.join('')}</g>`);
  }

  let visibleEntityCount = 0;
  let labeledEntityCount = 0;
  const maxLabels = 120;
  const idLabels: string[] = [];

  for (const ent of doc.entities) {
    if (!isEntityVisible(ent, doc)) continue;
    if (!entityMatchesBox(ent, padded, true, doc)) continue;
    visibleEntityCount++;
    if (showEntityIds && labeledEntityCount < maxLabels) {
      const anchor = entityLabelAnchor(ent, doc);
      if (
        anchor &&
        anchor.x >= padded.minX &&
        anchor.x <= padded.maxX &&
        anchor.y >= padded.minY &&
        anchor.y <= padded.maxY
      ) {
        const shortId = ent.id.length > 14 ? ent.id.slice(0, 14) : ent.id;
        const padX = unitsPerPx * 4;
        const badgeH = fontSize * 1.45;
        const badgeW = Math.max(fontSize * 2.2, shortId.length * fontSize * 0.62 + padX * 2);
        const bx = anchor.x - badgeW * 0.5;
        const by = -anchor.y - badgeH * 0.5;
        idLabels.push(
          `<rect x="${f(bx)}" y="${f(by)}" width="${f(badgeW)}" height="${f(badgeH)}" rx="${f(unitsPerPx * 3)}" fill="${badgeBg}" fill-opacity="0.88" stroke="${badgeStroke}" stroke-width="${f(thinStroke)}"/>` +
            `<text x="${f(anchor.x)}" y="${f(-anchor.y + fontSize * 0.34)}" fill="${badgeText}" font-family="monospace" font-size="${f(fontSize * 0.9)}" text-anchor="middle">${escXml(shortId)}</text>`,
        );
        labeledEntityCount++;
      }
    }
  }
  if (idLabels.length > 0) {
    fgOverlay.push(`<g id="agent-entity-ids">${idLabels.join('')}</g>`);
  }

  if (showScaleBar && Number.isFinite(step) && step > 0) {
    const barWorld = step;
    const barMarginX = unitsPerPx * 18;
    const barMarginY = unitsPerPx * 24;
    const x2 = padded.maxX - barMarginX;
    const x1 = x2 - barWorld;
    const ySvg = -padded.minY - barMarginY;
    const tickH = unitsPerPx * 5;
    const scaleLabel = `${formatTickValue(barWorld)} ${doc.settings.units}`;
    const barBgPad = unitsPerPx * 6;
    fgOverlay.push(
      `<g id="agent-scale-bar">` +
        `<rect x="${f(x1 - barBgPad)}" y="${f(ySvg - fontSize * 1.45)}" width="${f(barWorld + barBgPad * 2)}" height="${f(fontSize * 1.9 + tickH)}" rx="${f(unitsPerPx * 4)}" fill="${badgeBg}" fill-opacity="0.82" stroke="${gridColor}" stroke-width="${f(thinStroke)}"/>` +
        `<line x1="${f(x1)}" y1="${f(ySvg)}" x2="${f(x2)}" y2="${f(ySvg)}" stroke="${tickTextColor}" stroke-width="${f(thinStroke * 1.8)}"/>` +
        `<line x1="${f(x1)}" y1="${f(ySvg - tickH)}" x2="${f(x1)}" y2="${f(ySvg + tickH * 0.5)}" stroke="${tickTextColor}" stroke-width="${f(thinStroke * 1.5)}"/>` +
        `<line x1="${f(x2)}" y1="${f(ySvg - tickH)}" x2="${f(x2)}" y2="${f(ySvg + tickH * 0.5)}" stroke="${tickTextColor}" stroke-width="${f(thinStroke * 1.5)}"/>` +
        `<text x="${f((x1 + x2) * 0.5)}" y="${f(ySvg - unitsPerPx * 5)}" fill="${tickTextColor}" font-family="monospace" font-size="${f(fontSize)}" text-anchor="middle">${escXml(scaleLabel)}</text>` +
        `</g>`,
    );
  }

  // Extract inner content from baseSvg (between opening `<svg ...>` and closing `</svg>`)
  const openEnd = baseSvg.indexOf('>');
  const svgStart = baseSvg.indexOf('<svg');
  const svgTagEnd = svgStart >= 0 ? baseSvg.indexOf('>', svgStart) : openEnd;
  const closeIdx = baseSvg.lastIndexOf('</svg>');
  const innerSvg = svgTagEnd >= 0 && closeIdx > svgTagEnd ? baseSvg.slice(svgTagEnd + 1, closeIdx) : '';

  const assembled = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${f(padded.minX)} ${f(-padded.maxY)} ${f(viewW)} ${f(viewH)}" width="${width}" height="${height}">`,
    `  <title>${escXml(`Free2dCad Preview — ${doc.name} (${doc.settings.units})`)}</title>`,
    ...bgOverlay.map((s) => `  ${s}`),
    innerSvg,
    ...fgOverlay.map((s) => `  ${s}`),
    `</svg>`,
  ].join('\n');

  return {
    svg: assembled,
    width,
    height,
    viewBox: {
      minX: Number(f(padded.minX)),
      minY: Number(f(padded.minY)),
      maxX: Number(f(padded.maxX)),
      maxY: Number(f(padded.maxY)),
    },
    visibleEntityCount,
    labeledEntityCount,
    units: doc.settings.units,
  };
}
