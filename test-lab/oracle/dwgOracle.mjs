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
    }));
}

// Compare the round-trippable decimal coordinates, not a rounded subtraction:
// 1.01 - 1 exceeds 0.01 in binary, and a rounded norm can hide a real excess.
function decimalParts(value) {
  const [mantissa, exponent = '0'] = String(value).split('e');
  const [whole, fraction = ''] = mantissa.split('.');
  return { digits: BigInt(whole + fraction), places: fraction.length - Number(exponent) };
}

function withinMm(ax, bx, ay, by) {
  if (![ax, bx, ay, by].every(Number.isFinite)) return false;
  if (ax === bx && ay === by) return true;

  // Use one integer scale for both axes and the inclusive 0.01 mm limit.
  const parts = [ax, bx, ay, by].map(decimalParts);
  const places = Math.max(2, ...parts.map(p => p.places));
  const [x1, x2, y1, y2] = parts.map(p => p.digits * 10n ** BigInt(places - p.places));
  const limit = 10n ** BigInt(places - 2);
  const dx = x1 - x2, dy = y1 - y2;
  return dx * dx + dy * dy <= limit * limit;
}

const pointsMatch = (a, b) => withinMm(a?.x, b?.x, a?.y, b?.y);
const lengthsMatch = (a, b) => withinMm(a, b, 0, 0);

function polylineVerticesMatch(srcVerts, rawVerts, isClosed, bulgeTol = 1e-3) {
  if (!Array.isArray(srcVerts) || !Array.isArray(rawVerts)) return false;
  if (!rawVerts.every(v => Number.isFinite(v.x) && Number.isFinite(v.y))) return false;
  // Only an exact repeat with no outgoing arc is a closing marker.
  // Even within the distance tolerance a distinct vertex owns a real segment.
  const coincident = (a, b) => a.x === b.x && a.y === b.y;
  const repeatsStart = v => isClosed && v.length > 1 &&
    coincident(v.at(-1), v[0]) && (v.at(-1).bulge ?? 0) === 0;
  const srcRepeat = repeatsStart(srcVerts), rawRepeat = repeatsStart(rawVerts);
  // With equal counts a single closing marker may have rotated into the
  // other list. Keep both full cycles and match that zero edge in place.
  const trim = srcVerts.length !== rawVerts.length || (srcRepeat && rawRepeat);
  const s = trim && srcRepeat ? srcVerts.slice(0, -1) : srcVerts;
  const r = trim && rawRepeat ? rawVerts.slice(0, -1) : rawVerts;
  if (s.length === 0 || s.length !== r.length) return false;
  const n = s.length;
  const segCount = isClosed ? n : n - 1;

  const checkSeq = (offset, dir) => {
    for (let i = 0; i < n; i++) {
      const ri = ((offset + dir * i) % n + n) % n;
      if (!pointsMatch(s[i], r[ri])) return false;
      if (i < segCount) {
        const sb = s[i].bulge === undefined || s[i].bulge === null ? 0 : Number(s[i].bulge);
        // Forward: segment s[i]->s[i+1] matches r[ri]->r[ri+1] with bulge r[ri].bulge.
        // Reversed: segment s[i]->s[i+1] matches reversed r[ri-1]->r[ri] with negated bulge -r[ri-1].bulge.
        const start = dir === 1 ? ri : (ri - 1 + n) % n;
        const rb = dir * Number(r[start].bulge ?? 0);
        if (!Number.isFinite(sb) || !Number.isFinite(rb) || Math.abs(sb - rb) > bulgeTol) return false;
        if (isClosed) {
          const zeroChord = coincident(s[i], s[(i + 1) % n]);
          if (zeroChord !== coincident(r[start], r[(start + 1) % n])) return false;
          if (zeroChord && (sb === 0) !== (rb === 0)) return false;
        }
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

function matchesRawPrimitive(srcEnt, rawEnt) {
  const t = String(rawEnt.type || '').toUpperCase();
  if (srcEnt.type === 'line' && t === 'LINE') {
    const sp = rawEnt.startPoint || rawEnt.start || rawEnt.p1;
    const ep = rawEnt.endPoint || rawEnt.end || rawEnt.p2;
    return (pointsMatch(srcEnt.p1, sp) && pointsMatch(srcEnt.p2, ep)) ||
      (pointsMatch(srcEnt.p1, ep) && pointsMatch(srcEnt.p2, sp));
  }
  if (srcEnt.type === 'circle' && t === 'CIRCLE') {
    return pointsMatch(srcEnt.center, rawEnt.center) && lengthsMatch(rawEnt.radius, srcEnt.radius);
  }
  if (srcEnt.type === 'arc' && t === 'ARC') {
    if (!pointsMatch(srcEnt.center, rawEnt.center) || !lengthsMatch(rawEnt.radius, srcEnt.radius)) return false;
    // DWG arcs are always CCW; Desk2D clockwise arcs swap startAngle <-> endAngle on write
    const expStart = srcEnt.clockwise ? srcEnt.endAngle : srcEnt.startAngle;
    const expEnd = srcEnt.clockwise ? srcEnt.startAngle : srcEnt.endAngle;
    if (typeof rawEnt.startAngle !== 'number' || typeof rawEnt.endAngle !== 'number') return false;
    return angleDiffRad(rawEnt.startAngle, expStart) <= 1e-2 && angleDiffRad(rawEnt.endAngle, expEnd) <= 1e-2;
  }
  if (srcEnt.type === 'point' && t === 'POINT') {
    const p = rawEnt.position || rawEnt.point;
    return pointsMatch(srcEnt.position, p);
  }
  if (srcEnt.type === 'text' && t === 'TEXT') {
    const txt = String(rawEnt.text ?? rawEnt.string ?? '').trim();
    if (txt !== String(srcEnt.text ?? '').trim()) return false;
    const pos = rawEnt.startPoint || rawEnt.position || rawEnt.insertionPoint;
    if (!pointsMatch(srcEnt.position, pos)) return false;
    const rawH = rawEnt.textHeight ?? rawEnt.height;
    if (typeof srcEnt.height === 'number' && srcEnt.height > 0) {
      if (!lengthsMatch(rawH, srcEnt.height)) return false;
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
    return polylineVerticesMatch(srcEnt.vertices || [], rawVerts, srcClosed);
  }
  return false;
}

// Nominal short and long edges in mm, independent of the product's paper helpers.
const PAPER_MM = new Map([
  ['A4', [210, 297]], ['A3', [297, 420]], ['A2', [420, 594]],
  ['A1', [594, 841]], ['A0', [841, 1189]], ['Letter', [215.9, 279.4]], ['ArchD', [609.6, 914.4]],
]);

function sheetError(sheet, layout) {
  const edges = PAPER_MM.get(sheet.paperSize);
  if (!edges || !['portrait', 'landscape'].includes(sheet.orientation)) {
    return `Unsupported paper format or orientation for "${sheet.name}"`;
  }
  const [short, long] = edges;
  const portrait = sheet.orientation === 'portrait';
  if (layout.minLimit?.x !== 0 || layout.minLimit?.y !== 0 ||
      layout.maxLimit?.x !== (portrait ? short : long) || layout.maxLimit?.y !== (portrait ? long : short)) {
    return `Paper limits disagree with source layout "${sheet.name}"`;
  }
  if (!Array.isArray(sheet.paperEntities ?? []) || !Array.isArray(sheet.viewports ?? [])) {
    return `Unsupported paper content for "${sheet.name}"`;
  }
}

function isOverallView(view, layout) {
  const { x, y } = layout.maxLimit;
  const centered = p => p?.x === x / 2 && p?.y === y / 2;
  return layout.viewportId === view.handle && view.xdata?.length === 0 &&
    view.width === x && view.height === y && view.viewHeight === y &&
    centered(view.viewportCenter) && centered(view.displayCenter);
}

const isView = e => e.type === 'VIEWPORT';
const isPrimitive = e => LOSS_SPEC.neverAllowedLossTypes.includes(String(e.type || '').toLowerCase());
// These model types have a separate, category-level loss check below.
const modelCategories = new Set(['insert', 'spline', 'ellipse', 'mtext', 'hatch', 'xline', 'ray', 'image', 'tolerance']);

// Overlapping tolerances can make the first valid pair block a later primitive.
// Search alternating paths within this block. Only change existing pairs when
// the path reaches a free member, so every successful search adds one match.
function assignPrimitive(src, members, assigned) {
  const free = members.find(e => !assigned.has(e) && matchesRawPrimitive(src, e));
  if (free) {
    assigned.set(free, src);
    return true;
  }

  const queue = [{ src, via: null }];
  const parent = new Map();
  for (const step of queue) {
    for (const member of members) {
      if (parent.has(member) || !matchesRawPrimitive(step.src, member)) continue;
      parent.set(member, step);
      if (assigned.has(member)) {
        queue.push({ src: assigned.get(member), via: member });
        continue;
      }
      for (let e = member; e; e = parent.get(e).via) {
        assigned.set(e, parent.get(e).src);
      }
      return true;
    }
  }
  return false;
}

function matchPrimitives(expected, members, used, undeclared, space) {
  const assigned = new Map();
  for (const src of expected) {
    if (!isPrimitive(src)) {
      if (space !== 'Model') undeclared.push(`Unsupported paper entity "${src.type}" on "${space}"`);
      else if (!modelCategories.has(src.type)) undeclared.push(`Unsupported model entity "${src.type}"`);
      continue;
    }
    if (!assignPrimitive(src, members, assigned)) {
      undeclared.push(`Primitive "${src.type}" (${src.id || 'unnamed'}) geometry missing from raw DWG readback in "${space}"`);
    }
  }
  for (const member of assigned.keys()) used.add(member);
}

// convert() shares entity instances between BLOCK_RECORD and the flat list.
// Require a bijection before using either list to prove geometry or ownership.
function validateMembership({ rawEntities, layouts, blocks }, undeclared) {
  const handles = new Set();
  for (const obj of [...layouts, ...blocks, ...rawEntities]) {
    const id = obj.handle;
    if (typeof id !== 'string' || !/^[1-9A-F][0-9A-F]*$/.test(id) || handles.has(id)) {
      undeclared.push(`Invalid or duplicate DWG handle "${id}"`);
      return false;
    }
    handles.add(id);
  }
  const unowned = new Set(rawEntities);
  for (const block of blocks) {
    for (const e of block.entities ?? []) {
      if (e.ownerBlockRecordSoftId !== block.handle || !unowned.delete(e)) {
        undeclared.push(`Invalid DWG block membership for "${e.handle}" in "${block.name}"`);
        return false;
      }
    }
  }
  if (unowned.size) undeclared.push('Raw DWG entities missing from block membership');
  return !unowned.size;
}

// AC1015: LAYOUT.viewportId is a handle. VIEWPORT.viewportId is a number
// assigned by the decoder across sheets, so testing for 1 loses later sheets.
function matchSpaces(doc, entities, raw, used, undeclared, measured) {
  const { rawEntities = [], blocks = [], layouts = [] } = raw;
  const sheets = doc.layouts ?? [];
  // The standalone geometry probes supply no DWG database or layout data.
  if (!raw.header && !raw.blocks && !raw.layouts && !sheets.length && !rawEntities.some(isView)) {
    matchPrimitives(entities, rawEntities, used, undeclared, 'Model');
    return rawEntities;
  }
  if (raw.header !== 'AC1015' || !sheets.length || layouts.length !== sheets.length + 1 ||
      blocks.length !== layouts.length) {
    undeclared.push('Unsupported or incomplete DWG layout and block inventory');
    return [];
  }
  if (!validateMembership({ rawEntities, layouts, blocks }, undeclared)) return [];

  const remaining = new Set(blocks);
  function takeBlock(name, pattern) {
    const matches = layouts.filter(l => l.layoutName === name);
    if (!name || matches.length !== 1) return;
    const [layout] = matches;
    const block = blocks.find(b => b.handle === layout.paperSpaceTableId);
    if (!block || block.layout !== layout.handle || !pattern.test(block.name) || !remaining.delete(block)) return;
    return { layout, members: block.entities ?? [] };
  }

  const model = takeBlock('Model', /^\*Model_Space$/i);
  if (!model || rawEntities.some(e => e.handle === model.layout.viewportId)) {
    undeclared.push('Missing or ambiguous DWG model space');
    return [];
  }
  matchPrimitives(entities, model.members, used, undeclared, 'Model');

  for (const sheet of sheets) {
    const space = takeBlock(sheet.name, /^\*Paper_Space\d*$/i);
    if (!space) {
      undeclared.push(`Missing or ambiguous DWG paper block for "${sheet.name}"`);
      continue;
    }
    const { layout, members } = space;
    const error = sheetError(sheet, layout);
    if (error) {
      undeclared.push(error);
      continue;
    }
    matchPrimitives(sheet.paperEntities ?? [], members, used, undeclared, sheet.name);
    // R2000 puts the overall view first in its own block. The LAYOUT
    // reference, ownership and absence of user data must agree with that role.
    const overall = members[0];
    if (!overall || !isView(overall) || !isOverallView(overall, layout) ||
        layouts.filter(l => l.viewportId === overall.handle).length !== 1) {
      undeclared.push(`Invalid or ambiguous overall VIEWPORT for layout "${sheet.name}"`);
      continue;
    }
    used.add(overall);
    const users = members.slice(1).filter(isView);
    for (const expected of sheet.viewports ?? []) {
      const actual = users.find(v => !used.has(v) &&
        v.width === expected.width && v.height === expected.height &&
        v.viewportCenter?.x === expected.x + expected.width / 2 &&
        v.viewportCenter?.y === expected.y + expected.height / 2);
      if (actual) used.add(actual);
      else measured.add('mview_omitted');
    }
  }
  if (remaining.size) undeclared.push('Unmatched DWG block');
  return model.members;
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

  // Expansion can only explain extra entities within model space, never on a sheet.
  const used = new Set();
  const model = matchSpaces(doc, entities, rawReadback, used, undeclared, measured);
  const expanded = new Set(entities.every(isPrimitive) ? [] : model);
  for (const [i, e] of rawEntities.entries()) {
    if (!used.has(e) && (!expanded.has(e) || isView(e))) {
      undeclared.push(`Unexpected extra entity "${e.type || 'UNKNOWN'}" at raw index ${i}`);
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
