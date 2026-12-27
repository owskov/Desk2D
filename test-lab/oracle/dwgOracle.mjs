/**
 * Independent Category-Level Bidirectional DWG Oracle + Raw LibreDWG Read Path.
 *
 * Uses `@mlightcad/libredwg-web` directly (`dwg_read_data` -> `convert` raw database JSON),
 * completely bypassing Desk2D's `src/libs/dwg/reader.ts` (`convertLibreDwgPtrToCadDocument`)
 * and `src/libs/dwg/writer.ts` (`summarizeDwgExportSimplifications`) so shared helper bugs
 * cannot cancel out in round-trips!
 *
 * Measures EVERY loss category strictly by comparing `sourceDoc` against the ACTUAL decoded
 * `rawReadback` database — NEVER by copying writer trigger heuristics!
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { pointDistance } from './geomInvariants.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LOSS_SPEC = JSON.parse(fs.readFileSync(path.join(__dirname, 'dwgLossSpec.json'), 'utf8'));
const LAB_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(LAB_ROOT, '..');

let cachedLibreDwg = null;

async function getRawLibreDwg() {
  if (!cachedLibreDwg) {
    const esmEntry = path.join(REPO_ROOT, 'node_modules', '@mlightcad', 'libredwg-web', 'dist', 'libredwg-web.js');
    const mod = await import(pathToFileURL(esmEntry).href);
    const wasmDir = path.join(REPO_ROOT, 'node_modules', '@mlightcad', 'libredwg-web', 'wasm').replace(/\\/g, '/');
    cachedLibreDwg = await mod.LibreDwg.create(wasmDir);
  }
  return cachedLibreDwg;
}

/**
 * Independent raw LibreDWG database inspection (bypasses `src/libs/dwg/reader.ts` entirely!).
 */
export async function readDwgRawDatabase(dwgBytes) {
  const lib = await getRawLibreDwg();
  const buf = dwgBytes instanceof Uint8Array ? dwgBytes : new Uint8Array(dwgBytes);
  const header = String.fromCharCode(...buf.slice(0, 6));
  const dwgPtr = lib.dwg_read_data(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), 0);
  if (!dwgPtr) {
    throw new Error(`Raw LibreDWG dwg_read_data failed (header="${header}", bytes=${buf.byteLength})`);
  }
  try {
    const db = lib.convert(dwgPtr);
    const entities = Array.isArray(db?.entities) ? db.entities : [];
    const countsByType = {};
    for (const e of entities) {
      const t = String(e.type || 'UNKNOWN').toUpperCase();
      countsByType[t] = (countsByType[t] || 0) + 1;
    }
    const layers = Array.isArray(db?.tables?.LAYER?.entries)
      ? db.tables.LAYER.entries.map((l) => String(l.name || ''))
      : [];
    const dimStyles = Array.isArray(db?.tables?.DIMSTYLE?.entries)
      ? db.tables.DIMSTYLE.entries.map((d) => String(d.name || ''))
      : [];
    return {
      header, entityCount: entities.length, countsByType, layers, dimStyles, rawEntities: entities,
      layouts: db.objects?.LAYOUT ?? [],
      blocks: db.tables?.BLOCK_RECORD?.entries ?? [],
    };
  } finally {
    lib.dwg_free(dwgPtr);
  }
}

const STANDARD_ACI_HEX = new Set([
  '#ff0000', '#ffff00', '#00ff00', '#00ffff', '#0000ff', '#ff00ff', '#ffffff', '#000000',
  '#808080', '#c0c0c0',
]);

function normRad(a) {
  const twoPi = Math.PI * 2;
  return ((Number(a) % twoPi) + twoPi) % twoPi;
}

function angleDiffRad(a, b) {
  const twoPi = Math.PI * 2;
  const d = Math.abs(normRad(a) - normRad(b));
  return Math.min(d, twoPi - d);
}

function extractRawPolylineVertices(rawEnt) {
  const rawVerts = rawEnt.vertices || rawEnt.points || [];
  if (!Array.isArray(rawVerts)) return [];
  return rawVerts
    .map((v) => ({
      x: Number(v.x ?? v.point?.x),
      y: Number(v.y ?? v.point?.y),
      // Preserve NaN/Infinity explicitly so non-finite raw bulges are rejected rather than coerced to 0!
      bulge: v.bulge === undefined || v.bulge === null ? 0 : Number(v.bulge),
    }))
    .filter((v) => Number.isFinite(v.x) && Number.isFinite(v.y));
}

function polylineVerticesMatch(srcVerts, rawVerts, isClosed, tol = 1e-2, bulgeTol = 1e-3) {
  if (!Array.isArray(srcVerts) || !Array.isArray(rawVerts)) return false;
  // Drop redundant closing duplicate vertex if present on closed polyline
  const trimClosing = (arr) => {
    if (isClosed && arr.length >= 2 && pointDistance(arr[0], arr[arr.length - 1]) <= tol) {
      return arr.slice(0, -1);
    }
    return arr;
  };
  const s = trimClosing(srcVerts);
  const r = trimClosing(rawVerts);
  if (s.length === 0 || s.length !== r.length) return false;
  const n = s.length;
  const segCount = isClosed ? n : n - 1;

  const checkSeq = (offset, dir) => {
    for (let i = 0; i < n; i++) {
      const ri = ((offset + dir * i) % n + n) % n;
      if (pointDistance(s[i], r[ri]) > tol) return false;
      if (i < segCount) {
        const sb = s[i].bulge === undefined || s[i].bulge === null ? 0 : Number(s[i].bulge);
        // Forward: segment s[i]->s[i+1] matches r[ri]->r[ri+1] with bulge r[ri].bulge.
        // Reversed: segment s[i]->s[i+1] matches reversed r[ri-1]->r[ri] with negated bulge -r[ri-1].bulge.
        const rawBulgeVal = dir === 1 ? r[ri].bulge : r[(ri - 1 + n) % n].bulge;
        const rb = dir === 1 ? Number(rawBulgeVal ?? 0) : -Number(rawBulgeVal ?? 0);
        if (!Number.isFinite(sb) || !Number.isFinite(rb) || Math.abs(sb - rb) > bulgeTol) return false;
      }
    }
    return true;
  };
  if (!isClosed) {
    return checkSeq(0, 1) || checkSeq(n - 1, -1);
  }
  for (let off = 0; off < n; off++) {
    if (checkSeq(off, 1) || checkSeq(off, -1)) return true;
  }
  return false;
}

function matchesRawPrimitive(srcEnt, rawEnt, tol = 1e-2) {
  const t = String(rawEnt.type || '').toUpperCase();
  if (srcEnt.type === 'line' && t === 'LINE') {
    const sp = rawEnt.startPoint || rawEnt.start || rawEnt.p1;
    const ep = rawEnt.endPoint || rawEnt.end || rawEnt.p2;
    if (!sp || !ep) return false;
    const fwd = pointDistance(srcEnt.p1, sp) <= tol && pointDistance(srcEnt.p2, ep) <= tol;
    const rev = pointDistance(srcEnt.p1, ep) <= tol && pointDistance(srcEnt.p2, sp) <= tol;
    return fwd || rev;
  }
  if (srcEnt.type === 'circle' && t === 'CIRCLE') {
    const c = rawEnt.center;
    if (!c || typeof rawEnt.radius !== 'number') return false;
    return pointDistance(srcEnt.center, c) <= tol && Math.abs(rawEnt.radius - srcEnt.radius) <= tol;
  }
  if (srcEnt.type === 'arc' && t === 'ARC') {
    const c = rawEnt.center;
    if (!c || typeof rawEnt.radius !== 'number') return false;
    if (pointDistance(srcEnt.center, c) > tol || Math.abs(rawEnt.radius - srcEnt.radius) > tol) return false;
    // DWG arcs are always CCW; Desk2D clockwise arcs swap startAngle <-> endAngle on write
    const expStart = srcEnt.clockwise ? srcEnt.endAngle : srcEnt.startAngle;
    const expEnd = srcEnt.clockwise ? srcEnt.startAngle : srcEnt.endAngle;
    if (typeof rawEnt.startAngle !== 'number' || typeof rawEnt.endAngle !== 'number') return false;
    return angleDiffRad(rawEnt.startAngle, expStart) <= 1e-2 && angleDiffRad(rawEnt.endAngle, expEnd) <= 1e-2;
  }
  if (srcEnt.type === 'point' && t === 'POINT') {
    const p = rawEnt.position || rawEnt.point;
    return Boolean(p && pointDistance(srcEnt.position, p) <= tol);
  }
  if (srcEnt.type === 'text' && t === 'TEXT') {
    const txt = String(rawEnt.text ?? rawEnt.string ?? '').trim();
    if (txt !== String(srcEnt.text ?? '').trim()) return false;
    const pos = rawEnt.startPoint || rawEnt.position || rawEnt.insertionPoint;
    if (!pos || pointDistance(srcEnt.position, pos) > tol) return false;
    const rawH = rawEnt.textHeight ?? rawEnt.height;
    if (typeof srcEnt.height === 'number' && srcEnt.height > 0) {
      if (typeof rawH !== 'number' || !Number.isFinite(rawH) || Math.abs(rawH - srcEnt.height) > tol) {
        return false;
      }
    }
    const srcRot = Number(srcEnt.rotation ?? 0);
    const hasRawRot = typeof rawEnt.rotation === 'number' && Number.isFinite(rawEnt.rotation);
    if (Math.abs(srcRot) > 1e-3 && !hasRawRot) return false;
    const rawRot = hasRawRot ? rawEnt.rotation : 0;
    if (angleDiffRad(rawRot, srcRot) > 1e-2) return false;
    return true;
  }
  if (srcEnt.type === 'polyline' && (t === 'LWPOLYLINE' || t === 'POLYLINE' || t === 'POLYLINE2D')) {
    // LibreDWG's binary LWPOLYLINE flag uses 0x200 for closed. Bit 1 indicates extrusion.
    const closedBit = t === 'LWPOLYLINE' ? 0x200 : 1;
    const rawClosed = Boolean(rawEnt.closed ?? ((rawEnt.flag ?? 0) & closedBit) !== 0);
    const srcClosed = Boolean(srcEnt.closed);
    if (rawClosed !== srcClosed) return false;
    const rawVerts = extractRawPolylineVertices(rawEnt);
    return polylineVerticesMatch(srcEnt.vertices || [], rawVerts, srcClosed, tol);
  }
  return false;
}

function isOverallView(view, layout) {
  const { x, y } = layout.maxLimit ?? {};
  const centered = p => p?.x === x / 2 && p?.y === y / 2;
  return layout.viewportId === view.handle && view.xdata?.length === 0 &&
    Number.isFinite(x) && Number.isFinite(y) && x > 0 && y > 0 &&
    view.width === x && view.height === y && view.viewHeight === y &&
    centered(view.viewportCenter) && centered(view.displayCenter);
}

// AC1015: LAYOUT.viewportId is a handle. VIEWPORT.viewportId is a number
// assigned by the decoder across sheets, so testing for 1 loses later sheets.
// Check the reciprocal links and the native paper block, independently of
// db.entities order. Keep the complete raw inventory for all other checks.
function matchPaperViews(doc, raw, used, undeclared, measured) {
  const { rawEntities = [], blocks = [], layouts = [] } = raw;
  const sheets = doc.layouts ?? [];
  const paper = blocks.filter(b => /^\*Paper_Space\d*$/i.test(b.name));
  const isView = e => e.type === 'VIEWPORT';
  if (!sheets.length && !paper.length && !rawEntities.some(isView)) return;

  const handles = new Map();
  for (const obj of [...layouts, ...blocks, ...rawEntities]) {
    handles.set(obj.handle, (handles.get(obj.handle) ?? 0) + 1);
  }
  const unique = id => typeof id === 'string' && /^[1-9A-F][0-9A-F]*$/.test(id) && handles.get(id) === 1;
  const memberships = new Map();
  for (const block of blocks) {
    for (const e of block.entities ?? []) {
      memberships.set(e.handle, (memberships.get(e.handle) ?? 0) + 1);
    }
  }
  const rawIndex = new Map(rawEntities.map((e, i) => [e.handle, i]));
  const matchedBlocks = new Set();
  for (const sheet of sheets) {
    const matches = layouts.filter(l => l.layoutName === sheet.name);
    const layout = matches[0];
    const block = paper.find(b => b.handle === layout?.paperSpaceTableId);
    const entries = block?.entities ?? [];
    // convert() shares entity instances between the block and the flat list.
    const owned = e => unique(e.handle) && e.ownerBlockRecordSoftId === block.handle &&
      memberships.get(e.handle) === 1 && rawEntities[rawIndex.get(e.handle)] === e;
    // R2000 puts the overall view first in its own block. The LAYOUT
    // reference, ownership and absence of user data must agree with that role.
    const overall = entries[0];
    if (raw.header !== 'AC1015' || !sheet.name || matches.length !== 1 || !unique(layout.handle) || !block ||
        !unique(block.handle) || matchedBlocks.has(block) || block.layout !== layout.handle ||
        layouts.filter(l => l.paperSpaceTableId === block.handle).length !== 1 ||
        !overall || !isView(overall) || !isOverallView(overall, layout) ||
        layouts.filter(l => l.viewportId === overall.handle).length !== 1 ||
        !entries.filter(isView).every(owned)) {
      undeclared.push(`Invalid or ambiguous overall VIEWPORT for layout "${sheet.name}"`);
      if (sheet.viewports?.length) measured.add('mview_omitted');
      continue;
    }
    matchedBlocks.add(block);
    used.add(rawIndex.get(overall.handle));
    const users = entries.slice(1).filter(isView);
    for (const expected of sheet.viewports ?? []) {
      const actual = users.find(v => !used.has(rawIndex.get(v.handle)) &&
        v.width === expected.width && v.height === expected.height &&
        v.viewportCenter?.x === expected.x + expected.width / 2 &&
        v.viewportCenter?.y === expected.y + expected.height / 2);
      if (actual) used.add(rawIndex.get(actual.handle));
      else measured.add('mview_omitted');
    }
  }
  if (matchedBlocks.size !== paper.length) undeclared.push('Unmatched DWG paper space block');
}

/**
 * Measure loss categories STRICTLY by comparing `sourceDoc` against ACTUAL decoded `rawReadback`!
 * Also verifies 1-to-1 coordinate-level preservation of EVERY never-allowed primitive
 * (LINE, CIRCLE, ARC with sweep angles, POLYLINE with exact vertices, POINT, TEXT with position/height).
 */
export function measureDwgLossCategories(sourceDoc, rawReadback) {
  const measured = new Set();
  const undeclared = [];
  const doc = sourceDoc?.document ?? sourceDoc;
  const entities = (doc.entities || []).filter((e) => String(e.layer || '').toUpperCase() !== 'TEST_FIDUCIALS');
  const rawEntities = rawReadback.rawEntities || [];
  const rawCounts = rawReadback.countsByType || {};

  // 1. 1-to-1 coordinate-level verification of never-allowed primitive drops (catches M09_DWG_UNDECLARED_DROP!)
  const usedRawIdx = new Set();
  for (const srcEnt of entities) {
    const prim = String(srcEnt.type || '').toLowerCase();
    if (!LOSS_SPEC.neverAllowedLossTypes.includes(prim)) continue;
    let foundIdx = -1;
    for (let i = 0; i < rawEntities.length; i++) {
      if (usedRawIdx.has(i)) continue;
      if (matchesRawPrimitive(srcEnt, rawEntities[i])) {
        foundIdx = i;
        break;
      }
    }
    if (foundIdx >= 0) {
      usedRawIdx.add(foundIdx);
    } else {
      undeclared.push(`Primitive "${prim}" (${srcEnt.id || 'unnamed'}) geometry missing from raw DWG readback`);
    }
  }

  matchPaperViews(doc, rawReadback, usedRawIdx, undeclared, measured);
  // Expanding primitives cannot account for an unexpected viewport.
  const nonExpandingOnly = entities.every((e) => LOSS_SPEC.neverAllowedLossTypes.includes(String(e.type || '').toLowerCase()));
  if (usedRawIdx.size < rawEntities.length) {
    for (let i = 0; i < rawEntities.length; i++) {
      if (!usedRawIdx.has(i) && (nonExpandingOnly || rawEntities[i]?.type === 'VIEWPORT')) {
        undeclared.push(`Unexpected extra entity "${String(rawEntities[i]?.type || 'UNKNOWN')}" at raw index ${i}`);
      }
    }
  }

  // 2. Measure allowed DWG loss categories strictly from observed differences in `rawReadback`
  const srcCounts = {};
  for (const e of entities) {
    const t = String(e.type || '').toLowerCase();
    srcCounts[t] = (srcCounts[t] || 0) + 1;
  }

  if ((srcCounts.insert || 0) > 0 && (rawCounts.INSERT || 0) < srcCounts.insert) {
    measured.add('blocks_exploded');
  }
  const srcSplEll = (srcCounts.spline || 0) + (srcCounts.ellipse || 0);
  const rawSplEll = (rawCounts.SPLINE || 0) + (rawCounts.ELLIPSE || 0);
  if (srcSplEll > 0 && rawSplEll < srcSplEll) {
    measured.add('splines_ellipses_tessellated');
  }
  if ((srcCounts.mtext || 0) > 0 && (rawCounts.MTEXT || 0) < srcCounts.mtext) {
    measured.add('mtext_split');
  }
  const srcPatHatch = entities.filter((e) => e.type === 'hatch' && e.pattern !== 'SOLID').length;
  if (srcPatHatch > 0 && (rawCounts.HATCH || 0) < srcPatHatch) {
    measured.add('pattern_hatch_to_lines');
  }
  const srcXRay = (srcCounts.xline || 0) + (srcCounts.ray || 0);
  const rawXRay = (rawCounts.XLINE || 0) + (rawCounts.RAY || 0);
  if (srcXRay > 0 && rawXRay < srcXRay) {
    measured.add('xline_ray_finite');
  }
  if ((srcCounts.image || 0) > 0 && (rawCounts.IMAGE || 0) < srcCounts.image) {
    measured.add('image_outlined');
  }
  if ((srcCounts.tolerance || 0) > 0 && (rawCounts.TOLERANCE || 0) < srcCounts.tolerance) {
    measured.add('tolerance_flattened');
  }

  // Layer table name fidelity measured against actual `rawReadback.layers`
  const rawLayerUpper = new Set((rawReadback.layers || []).map((n) => String(n).toUpperCase()));
  const srcLayers = (doc.layers || []).filter((l) => String(l.name || '').toUpperCase() !== 'TEST_FIDUCIALS');
  if (srcLayers.some((l) => !rawLayerUpper.has(String(l.name).toUpperCase()))) {
    measured.add('non_ascii_or_noplot_layers');
  }

  const srcDimCount = doc.dimStyles?.length ?? 0;
  const rawDimCount = rawReadback.dimStyles?.length ?? 0;
  if (srcDimCount > 1 && rawDimCount < srcDimCount) {
    measured.add('extra_dimstyles_flattened');
  }

  // TrueColor / custom lineweight: check whether source uses non-ACI colors or custom lineweights AND raw DWG output lost trueColor/lineweight
  const srcHasNonAci =
    entities.some((e) => e.color && e.color !== 'BYLAYER' && e.color !== 'BYBLOCK' && !STANDARD_ACI_HEX.has(String(e.color).toLowerCase())) ||
    srcLayers.some((l) => l.color && !STANDARD_ACI_HEX.has(String(l.color).toLowerCase()));
  const rawPreservedTrueColor = rawEntities.some((e) => typeof e.trueColor === 'number' && e.trueColor > 0);
  const srcHasCustomLw =
    entities.some((e) => typeof e.lineweight === 'number' && e.lineweight > 0 && Math.abs(e.lineweight - 0.25) > 1e-6) ||
    srcLayers.some((l) => typeof l.lineweight === 'number' && l.lineweight > 0 && Math.abs(l.lineweight - 0.25) > 1e-6);
  const rawPreservedCustomLw = rawEntities.some((e) => typeof e.lineweight === 'number' && e.lineweight > 0 && Math.abs(e.lineweight - 25) > 1);
  if ((srcHasNonAci && !rawPreservedTrueColor) || (srcHasCustomLw && !rawPreservedCustomLw)) {
    measured.add('truecolor_or_lineweight');
  }

  return { measuredCategories: Array.from(measured).sort(), undeclaredLosses: undeclared };
}

/**
 * Parse UI notice text lines into canonical categories from `dwgLossSpec.json`.
 */
export function parseReportedNoticeCategories(noticeLines) {
  const joined = (noticeLines || []).join('\n');
  const reported = new Set();
  for (const [cat, meta] of Object.entries(LOSS_SPEC.allowedCategories)) {
    if (joined.toLowerCase().includes(meta.noticePattern.toLowerCase())) {
      reported.add(cat);
    }
  }
  return Array.from(reported).sort();
}

/**
 * Full category-level bidirectional DWG check:
 *   1. Zero undeclared primitive drops (coordinate-matched against raw LibreDWG `dwg_read_data`).
 *   2. Exact set equality between readback-measured `measuredCategories` and UI `reportedCategories`!
 */
export async function verifyDwgRoundTripBidirectional({ sourceDoc, dwgBytes, uiNoticeLines }) {
  const rawReadback = await readDwgRawDatabase(dwgBytes);
  const { measuredCategories, undeclaredLosses } = measureDwgLossCategories(sourceDoc, rawReadback);
  const reportedCategories = parseReportedNoticeCategories(uiNoticeLines);

  const missingFromNotice = measuredCategories.filter((c) => !reportedCategories.includes(c));
  const falseAlarmInNotice = reportedCategories.filter((c) => !measuredCategories.includes(c));

  return {
    ok: undeclaredLosses.length === 0 && missingFromNotice.length === 0 && falseAlarmInNotice.length === 0,
    rawReadback: {
      header: rawReadback.header,
      entityCount: rawReadback.entityCount,
      countsByType: rawReadback.countsByType,
      layers: rawReadback.layers,
    },
    measuredCategories,
    reportedCategories,
    undeclaredLosses,
    missingFromNotice,
    falseAlarmInNotice,
  };
}
