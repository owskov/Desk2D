import { documentBBox, entityBBox, type CadDocument, type CadEntity } from '@core/index';
import { isBBoxValid } from '@geom/index';
import { parseDwg } from './reader';
import { writeDwg } from './writer';
import { describeBlockMetaDropped, describeLayoutViewportReport, writeDwgR2000WithReport } from './r2000Writer';
import { parseDxf, writeDxf, type DxfExportVersion } from '@dxf/index';

/**
 * FR-030 / GAP-12: DWG Export Orchestrator with Optional Native Encoder Bridge.
 * Note: `@mlightcad/libredwg-web` is compiled read-only for binary DWG in browser/WASM builds.
 * When a write-capable native GPL encoder (e.g., GNU LibreDWG `dxf2dwg` via CLI or desktop bridge)
 * is supplied through `options.nativeEncoder`, this module encodes the requested R2010 (`AC1024`)
 * or R2018 (`AC1032`) binary DWG directly. Otherwise it transparently emits our zero-dependency
 * pure-TS verified binary `.dwg` — R2000 (`AC1015`) for modern targets, `AC1004` only when explicitly requested —
 * paired with an optional companion ASCII `.dxf` (`AC1015` / `AC1024` / `AC1032`).
 */

export type DwgExportVersion = 'AC1004' | 'AC1015' | 'AC1024' | 'AC1032';

export interface ModernDwgExportOptions {
  version?: DwgExportVersion;
  includeCompanionDxf?: boolean;
  /** Target companion DXF version (default 'AC1015' for universal CAD compatibility). */
  companionDxfVersion?: DxfExportVersion;
  /** Optional native binary encoder callback (e.g. local GPL `dxf2dwg` CLI bridge in Node/Desktop). */
  /** Explicit Save As copies cannot be downgraded if verification fails. */
  requireNativeVersion?: boolean;
  nativeBackend?: 'native-dxf2dwg' | 'native-console';
  nativeEncoder?: (dxfText: string, targetVersion: DwgExportVersion) => Promise<Uint8Array | null>;
}

export interface ModernDwgExportResult {
  bytes: Uint8Array;
  requestedVersion: DwgExportVersion;
  actualVersion: DwgExportVersion;
  companionDxfVersion?: DxfExportVersion;
  usedWasmEncoder: boolean;
  encoderBackend: 'native-dxf2dwg' | 'native-console' | 'pure-ts-ac1015' | 'pure-ts-ac1004';
  companionDxf?: string;
  warnings: string[];
}

function isStructurallyPlausibleDwg(encoded: Uint8Array, hdr: string): boolean {
  if (hdr === 'AC1004') {
    return encoded.length >= 128;
  }
  if (hdr === 'AC1015') {
    // R2000 (AC1015): >= 128 bytes, section-locator count at offset 21 (uint32 LE) in 1..64, at least one valid section locator within file bounds
    if (encoded.length < 128) return false;
    const dv = new DataView(encoded.buffer, encoded.byteOffset, encoded.byteLength);
    const numRecords = dv.getUint32(21, true);
    if (numRecords < 1 || numRecords > 64 || 25 + numRecords * 9 > encoded.length) return false;
    for (let i = 0; i < numRecords; i++) {
      const off = 25 + i * 9;
      const seeker = dv.getUint32(off + 1, true);
      const size = dv.getUint32(off + 5, true);
      if (size > 0 && seeker >= 25 && seeker + size <= encoded.length) return true;
    }
    return false;
  }
  if (hdr === 'AC1024' || hdr === 'AC1032') {
    // R2010/R2018 (AC1024/AC1032): >= 256 bytes, non-zero encrypted file-header section at 0x80..0xEB + section payload beyond 0x100
    if (encoded.length < 256) return false;
    let headerNonZero = 0;
    for (let i = 0x80; i < Math.min(0xec, encoded.length); i++) {
      if (encoded[i] !== 0) headerNonZero++;
    }
    let bodyNonZero = 0;
    for (let i = 0x100; i < Math.min(0x200, encoded.length); i++) {
      if (encoded[i] !== 0) bodyNonZero++;
    }
    return headerNonZero >= 8 && bodyNonZero >= 4;
  }
  return false;
}

interface EntityFingerprint {
  type: string;
  layer: string;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  /** Unordered endpoints for line entities (compared via min(direct, swapped) — stable even on near-vertical lines!). */
  lineEndpoints?: [number, number, number, number];
  /** Normalized direction vector for infinite xline / ray entities (xline allows ±dir, ray requires +dir). */
  rayDir?: [number, number, boolean];
  /** Exact structural topology flag for polylines & splines (closed vs open). */
  closed?: boolean;
  /** Exact vertex list (x, y, bulge) for polylines, splines, solids & leaders. */
  polyVertices?: Array<[number, number, number]>;
  /** Exact circle/arc geometry (cx, cy, r, startAngle?, endAngle?). */
  arcGeom?: [number, number, number, number | null, number | null];
  /** Exact ellipse geometry (cx, cy, rx, ry, rot, startAngle?, endAngle?). */
  ellipseGeom?: [number, number, number, number, number, number | null, number | null];
  /** Exact insert transform (x, y, scaleX, scaleY, rotation). */
  insertGeom?: [number, number, number, number, number];
  /** Text/MText height & rotation. */
  textGeom?: [number, number];
  /** Canonical text/block/pattern/dim/spline tag for content-bearing entities. */
  contentKey?: string;
}

function normAngle2Pi(a: number): number {
  const twoPi = Math.PI * 2;
  return ((a % twoPi) + twoPi) % twoPi;
}

function angleDiffRad(a: number, b: number): number {
  const d = Math.abs(normAngle2Pi(a) - normAngle2Pi(b));
  return Math.min(d, Math.PI * 2 - d);
}

function angleDiffPi(a: number, b: number): number {
  const na = ((a % Math.PI) + Math.PI) % Math.PI;
  const nb = ((b % Math.PI) + Math.PI) % Math.PI;
  const d = Math.abs(na - nb);
  return Math.min(d, Math.PI - d);
}

function buildEntityFingerprints(entities: readonly CadEntity[], doc: CadDocument): EntityFingerprint[] {
  const out: EntityFingerprint[] = [];
  for (const e of entities) {
    const layer = (e.layer ?? '0').toLowerCase();
    if (e.type === 'xline' || e.type === 'ray') {
      const len = Math.hypot(e.dir.x, e.dir.y) || 1;
      out.push({
        type: e.type,
        layer,
        minX: e.origin.x,
        minY: e.origin.y,
        maxX: e.origin.x,
        maxY: e.origin.y,
        rayDir: [e.dir.x / len, e.dir.y / len, e.type === 'xline'],
      });
      continue;
    }
    const bb = entityBBox(e, doc);
    if (!isBBoxValid(bb)) continue;
    const fp: EntityFingerprint = {
      type: e.type,
      layer,
      minX: bb.minX,
      minY: bb.minY,
      maxX: bb.maxX,
      maxY: bb.maxY,
    };
    if (e.type === 'line') {
      fp.lineEndpoints = [e.p1.x, e.p1.y, e.p2.x, e.p2.y];
    } else if (e.type === 'polyline') {
      fp.closed = Boolean(e.closed);
      fp.polyVertices = e.vertices.map((v) => [v.x, v.y, v.bulge ?? 0]);
    } else if (e.type === 'spline') {
      fp.closed = Boolean(e.closed);
      fp.polyVertices = e.points.map((p) => [p.x, p.y, 0]);
      fp.contentKey = `spline:${e.mode ?? 'fit'}:${e.degree ?? 3}`;
    } else if (e.type === 'circle') {
      fp.arcGeom = [e.center.x, e.center.y, e.radius, null, null];
    } else if (e.type === 'arc') {
      fp.arcGeom = [e.center.x, e.center.y, e.radius, e.startAngle, e.endAngle];
    } else if (e.type === 'ellipse') {
      fp.ellipseGeom = [
        e.center.x,
        e.center.y,
        e.rx,
        e.ry,
        e.rotation ?? 0,
        e.startAngle ?? null,
        e.endAngle ?? null,
      ];
    } else if (e.type === 'text' || e.type === 'mtext') {
      fp.contentKey = (e.text ?? '').trim();
      fp.textGeom = [e.height ?? 0, e.rotation ?? 0];
    } else if (e.type === 'insert') {
      fp.contentKey = (e.blockName ?? '').toLowerCase();
      fp.insertGeom = [e.position.x, e.position.y, e.scaleX ?? 1, e.scaleY ?? 1, e.rotation ?? 0];
    } else if (e.type === 'hatch') {
      fp.contentKey = `${(e.pattern ?? '').toLowerCase()}:${e.loops.length}:${e.loops.map((l) => l.length).join(',')}:${Math.round((e.angle ?? 0) * 100)}`;
    } else if (e.type === 'dimension') {
      fp.contentKey = `${e.dimType}:${(e.textOverride ?? '').trim()}`;
    } else if (e.type === 'leader') {
      fp.polyVertices = e.points.map((p) => [p.x, p.y, 0]);
      fp.contentKey = (e.text ?? '').trim();
    }
    out.push(fp);
  }
  return out;
}

function isCompatibleEntityType(a: string, b: string): boolean {
  if (a === b) return true;
  if ((a === 'text' && b === 'mtext') || (a === 'mtext' && b === 'text')) return true;
  if ((a === 'polyline' && b === 'spline') || (a === 'spline' && b === 'polyline')) return true;
  return false;
}

function polylineVerticesDistance(
  a: readonly [number, number, number][],
  b: readonly [number, number, number][],
  closed: boolean,
  tol: number,
): number {
  if (a.length !== b.length) return Infinity;
  const n = a.length;
  if (n === 0) return 0;

  const checkOrder = (reverse: boolean, shift: number): number => {
    let worst = 0;
    for (let i = 0; i < n; i++) {
      const bi = reverse ? (n - 1 - ((i + shift) % n)) : (i + shift) % n;
      const dx = Math.abs(a[i][0] - b[bi][0]);
      const dy = Math.abs(a[i][1] - b[bi][1]);
      if (dx > tol || dy > tol) return Infinity;
      const bBulge = reverse ? -b[(bi + n - 1) % n][2] : b[bi][2];
      const db = Math.abs(a[i][2] - bBulge);
      if (db > 1e-2) return Infinity;
      if (dx > worst) worst = dx;
      if (dy > worst) worst = dy;
    }
    return worst;
  };

  let best = checkOrder(false, 0);
  if (best === 0) return 0;
  best = Math.min(best, checkOrder(true, 0));
  if (closed && best > tol && n <= 64) {
    for (let s = 1; s < n; s++) {
      best = Math.min(best, checkOrder(false, s), checkOrder(true, s));
      if (best <= tol) break;
    }
  }
  return best;
}

function fingerprintDistance(ef: EntityFingerprint, df: EntityFingerprint, tol: number): number {
  if (!isCompatibleEntityType(ef.type, df.type)) return Infinity;
  if (ef.layer !== df.layer) return Infinity;
  let dist = Math.max(
    Math.abs(df.minX - ef.minX),
    Math.abs(df.maxX - ef.maxX),
    Math.abs(df.minY - ef.minY),
    Math.abs(df.maxY - ef.maxY),
  );
  if (dist > tol) return Infinity;

  if (ef.lineEndpoints && df.lineEndpoints) {
    const direct = Math.max(
      Math.abs(df.lineEndpoints[0] - ef.lineEndpoints[0]),
      Math.abs(df.lineEndpoints[1] - ef.lineEndpoints[1]),
      Math.abs(df.lineEndpoints[2] - ef.lineEndpoints[2]),
      Math.abs(df.lineEndpoints[3] - ef.lineEndpoints[3]),
    );
    const swapped = Math.max(
      Math.abs(df.lineEndpoints[2] - ef.lineEndpoints[0]),
      Math.abs(df.lineEndpoints[3] - ef.lineEndpoints[1]),
      Math.abs(df.lineEndpoints[0] - ef.lineEndpoints[2]),
      Math.abs(df.lineEndpoints[1] - ef.lineEndpoints[3]),
    );
    const epDist = Math.min(direct, swapped);
    if (epDist > tol) return Infinity;
    if (epDist > dist) dist = epDist;
  }

  if (ef.closed !== undefined && df.closed !== undefined && ef.closed !== df.closed) {
    return Infinity;
  }

  if (ef.polyVertices && df.polyVertices) {
    const pvDist = polylineVerticesDistance(ef.polyVertices, df.polyVertices, Boolean(ef.closed), tol);
    if (pvDist > tol) return Infinity;
    if (pvDist > dist) dist = pvDist;
  }

  if (ef.arcGeom && df.arcGeom) {
    const agDist = Math.max(
      Math.abs(df.arcGeom[0] - ef.arcGeom[0]),
      Math.abs(df.arcGeom[1] - ef.arcGeom[1]),
      Math.abs(df.arcGeom[2] - ef.arcGeom[2]),
    );
    if (agDist > tol) return Infinity;
    if (ef.arcGeom[3] !== null && df.arcGeom[3] !== null && ef.arcGeom[4] !== null && df.arcGeom[4] !== null) {
      if (angleDiffRad(ef.arcGeom[3], df.arcGeom[3]) > 1e-2 || angleDiffRad(ef.arcGeom[4], df.arcGeom[4]) > 1e-2) {
        return Infinity;
      }
    }
    if (agDist > dist) dist = agDist;
  }

  if (ef.rayDir && df.rayDir) {
    const same = Math.hypot(df.rayDir[0] - ef.rayDir[0], df.rayDir[1] - ef.rayDir[1]);
    const opp = ef.rayDir[2] ? Math.hypot(df.rayDir[0] + ef.rayDir[0], df.rayDir[1] + ef.rayDir[1]) : Infinity;
    if (Math.min(same, opp) > 1e-2) return Infinity;
  }

  if (ef.ellipseGeom && df.ellipseGeom) {
    const centerDist = Math.max(
      Math.abs(df.ellipseGeom[0] - ef.ellipseGeom[0]),
      Math.abs(df.ellipseGeom[1] - ef.ellipseGeom[1]),
    );
    if (centerDist > tol) return Infinity;
    const [erx, ery, erot, es, ee] = [ef.ellipseGeom[2], ef.ellipseGeom[3], ef.ellipseGeom[4], ef.ellipseGeom[5], ef.ellipseGeom[6]];
    const [drx, dry, drot, ds, de] = [df.ellipseGeom[2], df.ellipseGeom[3], df.ellipseGeom[4], df.ellipseGeom[5], df.ellipseGeom[6]];
    const isCircular = Math.abs(erx - ery) <= tol;
    const isArc = es !== null && ee !== null;
    const decIsArc = ds !== null && de !== null;
    if (isArc !== decIsArc) return Infinity;
    const directR = Math.max(Math.abs(drx - erx), Math.abs(dry - ery));
    const directRotOk = isCircular || (isArc ? angleDiffRad(erot, drot) <= 1e-2 : angleDiffPi(erot, drot) <= 1e-2);
    const directArcOk = !isArc || (angleDiffRad(es!, ds!) <= 1e-2 && angleDiffRad(ee!, de!) <= 1e-2);
    const directOk = directR <= tol && directRotOk && directArcOk;
    // Full ellipse also allows swapped major/minor axes with +pi/2 rotation
    const swappedR = !isArc ? Math.max(Math.abs(drx - ery), Math.abs(dry - erx)) : Infinity;
    const swappedOk = !isArc && swappedR <= tol && (isCircular || angleDiffPi(erot + Math.PI / 2, drot) <= 1e-2);
    if (!directOk && !swappedOk) return Infinity;
    const elDist = Math.max(centerDist, directOk ? directR : swappedR);
    if (elDist > dist) dist = elDist;
  }

  if (ef.insertGeom && df.insertGeom) {
    const posDist = Math.max(
      Math.abs(df.insertGeom[0] - ef.insertGeom[0]),
      Math.abs(df.insertGeom[1] - ef.insertGeom[1]),
    );
    if (
      posDist > tol ||
      Math.abs(df.insertGeom[2] - ef.insertGeom[2]) > 1e-2 ||
      Math.abs(df.insertGeom[3] - ef.insertGeom[3]) > 1e-2 ||
      angleDiffRad(ef.insertGeom[4], df.insertGeom[4]) > 1e-2
    ) {
      return Infinity;
    }
    if (posDist > dist) dist = posDist;
  }

  if (ef.textGeom && df.textGeom) {
    const hTol = Math.max(1e-2, ef.textGeom[0] * 0.05);
    if (Math.abs(df.textGeom[0] - ef.textGeom[0]) > hTol || angleDiffRad(ef.textGeom[1], df.textGeom[1]) > 1e-2) {
      return Infinity;
    }
  }

  if (ef.contentKey !== undefined && df.contentKey !== undefined && ef.contentKey !== df.contentKey) {
    return Infinity;
  }

  return dist;
}

function verifyEntitySpaceParity(
  expectedEntities: readonly CadEntity[],
  expectedDoc: CadDocument,
  decodedEntities: readonly CadEntity[],
  decodedDoc: CadDocument,
  spaceLabel: string,
): void {
  const expCount = expectedEntities.length;
  const decCount = decodedEntities.length;
  if (expCount === 0 && decCount > 0) {
    throw new Error(
      `LibreDWG readback returned ${decCount} unexpected ${spaceLabel} entities for an empty space`,
    );
  }
  if (expCount > 0 && decCount === 0) {
    throw new Error(
      `LibreDWG readback decoded 0 ${spaceLabel} entities (expected ${expCount})`,
    );
  }
  if (expCount === 0) return;

  // Strict bijective count parity: prevents stale extra or dropped entities from slipping through!
  if (decCount !== expCount) {
    throw new Error(
      `LibreDWG readback ${spaceLabel} entity count mismatch (got ${decCount}, expected ${expCount})`,
    );
  }

  const expFps = buildEntityFingerprints(expectedEntities, expectedDoc);
  const decFps = buildEntityFingerprints(decodedEntities, decodedDoc);
  if (expFps.length !== decFps.length) {
    throw new Error(
      `LibreDWG readback ${spaceLabel} valid geometry count mismatch (got ${decFps.length}, expected ${expFps.length})`,
    );
  }
  if (expFps.length === 0) return;

  // Two-pass order-independent bijective per-entity matching (Pass 1: exact <= 1e-4, Pass 2: nearest within per-entity tolerance).
  const sortedDec = [...decFps].sort((a, b) => (a.minX !== b.minX ? a.minX - b.minX : a.minY - b.minY));
  const used = new Uint8Array(sortedDec.length);
  const expMatched = new Uint8Array(expFps.length);

  const runMatchPass = (exactOnly: boolean) => {
    for (let ei = 0; ei < expFps.length; ei++) {
      if (expMatched[ei]) continue;
      const ef = expFps[ei];
      const efDiag = Math.hypot(ef.maxX - ef.minX, ef.maxY - ef.minY);
      const tol = exactOnly ? 1e-4 : Math.max(1e-2, efDiag * 1e-3);
      const lowBound = ef.minX - tol;
      const highBound = ef.minX + tol;
      let lo = 0;
      let hi = sortedDec.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (sortedDec[mid].minX < lowBound) lo = mid + 1;
        else hi = mid;
      }
      let bestIdx = -1;
      let bestDist = Infinity;
      for (let j = lo; j < sortedDec.length && sortedDec[j].minX <= highBound; j++) {
        if (used[j]) continue;
        const dist = fingerprintDistance(ef, sortedDec[j], tol);
        if (dist < bestDist) {
          bestDist = dist;
          bestIdx = j;
          if (dist === 0) break;
        }
      }
      if (bestIdx >= 0) {
        used[bestIdx] = 1;
        expMatched[ei] = 1;
      }
    }
  };

  runMatchPass(true);
  runMatchPass(false);

  let unmatchedCount = 0;
  const unmatchedTypes: string[] = [];
  for (let ei = 0; ei < expFps.length; ei++) {
    if (!expMatched[ei]) {
      unmatchedCount++;
      if (unmatchedTypes.length < 15) unmatchedTypes.push(expFps[ei].type);
    }
  }
  let extraDecodedCount = 0;
  for (let j = 0; j < used.length; j++) {
    if (!used[j]) extraDecodedCount++;
  }

  if (unmatchedCount > 0 || extraDecodedCount > 0) {
    throw new Error(
      `LibreDWG readback ${spaceLabel} per-entity geometry mismatch (${unmatchedCount}/${expFps.length} unmatched expected, ${extraDecodedCount} extra decoded: ${unmatchedTypes.join(',')})`,
    );
  }
}

export async function exportDocumentToDwgModern(
  doc: CadDocument,
  options: ModernDwgExportOptions = {},
): Promise<ModernDwgExportResult> {
  const requestedVersion: DwgExportVersion = options.version ?? 'AC1032';
  const dxfVersion: DxfExportVersion = options.companionDxfVersion ?? 'AC1015';
  const warnings: string[] = [];

  // Attempt native binary R2000/R2010/R2018 encoding when an external GPL encoder (e.g. `dxf2dwg`) is provided
  if (requestedVersion !== 'AC1004' && options.nativeEncoder) {
    const sourceDxf = writeDxf(doc, { version: dxfVersion });
    let encoded: Uint8Array | null = null;
    let encodeFailed = false;
    try {
      encoded = await options.nativeEncoder(sourceDxf, requestedVersion);
    } catch (err) {
      encodeFailed = true;
      warnings.push(
        `Native DWG encoder unavailable (${err instanceof Error ? err.message : String(err)}); falling back to the pure-TS binary DWG writer.`,
      );
    }

    if (!encodeFailed) {
      // Validate native DWG output with BOTH header/section structure checks AND clean GNU LibreDWG WASM readback!
      if (encoded && encoded.length >= 128) {
        const hdr = String.fromCharCode(
          encoded[0],
          encoded[1],
          encoded[2],
          encoded[3],
          encoded[4],
          encoded[5],
        );
        if (isStructurallyPlausibleDwg(encoded, hdr)) {
          try {
            const decoded = await parseDwg(encoded, 'verify-native.dwg');
            if (decoded.recoveredWithError !== undefined) {
              throw new Error(
                `LibreDWG readback only partially recovered the file (error ${decoded.recoveredWithError})`,
              );
            }
            // Verify BOTH model-space AND paper-space per-entity geometry against the exported drawing.
            // Accept iff readback matches either the source CadDocument OR the DXF-expanded document handed to the native encoder.
            const verifyDocParity = (baseline: CadDocument): void => {
              verifyEntitySpaceParity(
                baseline.entities,
                baseline,
                decoded.doc.entities,
                decoded.doc,
                'model-space',
              );
              // Verify paper-space entities PER LAYOUT (matched by normalized layout name) so cross-sheet misassignment is always caught!
              const expLayoutMap = new Map<string, CadEntity[]>();
              for (const lay of baseline.layouts) {
                const key = (lay.name || 'Layout1').trim().toLowerCase();
                const list = expLayoutMap.get(key) ?? [];
                if (lay.paperEntities?.length) list.push(...lay.paperEntities);
                expLayoutMap.set(key, list);
              }
              const decLayoutMap = new Map<string, CadEntity[]>();
              for (const lay of decoded.doc.layouts) {
                const key = (lay.name || 'Layout1').trim().toLowerCase();
                const list = decLayoutMap.get(key) ?? [];
                if (lay.paperEntities?.length) list.push(...lay.paperEntities);
                decLayoutMap.set(key, list);
              }
              const allLayoutKeys = new Set([...expLayoutMap.keys(), ...decLayoutMap.keys()]);
              for (const layKey of allLayoutKeys) {
                const expEnts = expLayoutMap.get(layKey) ?? [];
                const decEnts = decLayoutMap.get(layKey) ?? [];
                if (expEnts.length === 0 && decEnts.length === 0) continue;
                verifyEntitySpaceParity(
                  expEnts,
                  baseline,
                  decEnts,
                  decoded.doc,
                  `paper-space layout "${layKey}"`,
                );
              }
              // Verify EVERY referenced block definition (including nested inserts!) so edits inside block geometry never pass stale DWG!
              const baselineBlocks = new Map(Object.values(baseline.blocks).map((b) => [b.name.toLowerCase(), b]));
              const decodedBlocks = new Map(Object.values(decoded.doc.blocks).map((b) => [b.name.toLowerCase(), b]));
              const referencedBlocks = new Set<string>();
              const queueBlocks = (ents: readonly CadEntity[]) => {
                for (const ent of ents) {
                  if (ent.type === 'insert' && ent.blockName) {
                    const key = ent.blockName.toLowerCase();
                    if (!referencedBlocks.has(key)) {
                      referencedBlocks.add(key);
                      const blk = baselineBlocks.get(key);
                      if (blk) queueBlocks(blk.entities);
                    }
                  }
                }
              };
              queueBlocks(baseline.entities);
              for (const lay of baseline.layouts) {
                if (lay.paperEntities?.length) queueBlocks(lay.paperEntities);
              }
              for (const blkKey of referencedBlocks) {
                const expBlk = baselineBlocks.get(blkKey);
                const decBlk = decodedBlocks.get(blkKey);
                if (!expBlk && !decBlk) continue;
                if (!expBlk || !decBlk) {
                  throw new Error(`LibreDWG readback missing referenced block definition "${blkKey}"`);
                }
                if (
                  Math.abs(decBlk.basePoint.x - expBlk.basePoint.x) > 1e-2 ||
                  Math.abs(decBlk.basePoint.y - expBlk.basePoint.y) > 1e-2
                ) {
                  throw new Error(`LibreDWG readback block "${blkKey}" basePoint mismatch`);
                }
                verifyEntitySpaceParity(
                  expBlk.entities,
                  baseline,
                  decBlk.entities,
                  decoded.doc,
                  `block "${blkKey}"`,
                );
              }
              const expBb = documentBBox(baseline);
              const decBb = documentBBox(decoded.doc);
              if (isBBoxValid(expBb) && !isBBoxValid(decBb)) {
                throw new Error('LibreDWG readback produced invalid document extents');
              }
            };
            try {
              verifyDocParity(doc);
            } catch (directErr) {
              const expectedDoc = parseDxf(sourceDxf, doc.name);
              try {
                verifyDocParity(expectedDoc);
              } catch {
                throw directErr;
              }
            }
            const actualVer = (decoded.version || hdr) as DwgExportVersion;
            if (actualVer !== requestedVersion) {
              if (options.requireNativeVersion) throw new Error('Unexpected DWG version');
              warnings.push(
                `Native DWG encoder produced ${actualVer} instead of requested ${requestedVersion}.`,
              );
            }
            return {
              bytes: encoded,
              requestedVersion,
              actualVersion: actualVer,
              companionDxfVersion: options.includeCompanionDxf ? dxfVersion : undefined,
              usedWasmEncoder: false,
              encoderBackend: options.nativeBackend ?? 'native-dxf2dwg',
              companionDxf: options.includeCompanionDxf ? sourceDxf : undefined,
              warnings,
            };
          } catch (verifyErr) {
            warnings.push(
              `Native DWG output failed LibreDWG verification (${verifyErr instanceof Error ? verifyErr.message : String(verifyErr)}); falling back to the pure-TS binary DWG writer.`,
            );
          }
        } else {
          warnings.push('Native DWG encoder returned empty, truncated, or structurally invalid output; falling back to the pure-TS binary DWG writer.');
        }
      } else {
        warnings.push('Native DWG encoder returned empty, truncated, or invalid output; falling back to the pure-TS binary DWG writer.');
      }
    }
  }

  if (options.requireNativeVersion) throw new Error('No verified native DWG for ' + requestedVersion);

  // Pure-TS fallback: modern targets get the R2000 (AC1015) writer (shared with WBLOCK); AC1004 only on request.
  const modern = requestedVersion !== 'AC1004';
  if (modern) {
    warnings.push(
      `${requestedVersion === 'AC1015' ? '' : `Binary ${requestedVersion} DWG encoding requires a native write-enabled DWG encoder (e.g. GNU LibreDWG dxf2dwg); `}exported verified R2000 (AC1015) binary .dwg — some dimensions, hatches and splines may be written as plain geometry${options.includeCompanionDxf ? `; ${dxfVersion} companion .dxf keeps them editable (v4-only metadata such as section fills/worksheets is simplified in DXF)` : ''}.`,
    );
  }
  let bytes: Uint8Array;
  if (modern) {
    const report = writeDwgR2000WithReport(doc);
    bytes = report.bytes;
    // Say exactly what happened to layout viewports (kept for Desk2D / trimmed / dropped) — never more than was written.
    const vpNote = describeLayoutViewportReport(report.layoutViewports);
    if (vpNote) warnings.push(vpNote);
    const metaNote = describeBlockMetaDropped(report.blockMetaDropped);
    if (metaNote) warnings.push(metaNote);
  } else {
    bytes = writeDwg(doc);
  }
  return {
    bytes,
    requestedVersion,
    actualVersion: modern ? 'AC1015' : 'AC1004',
    companionDxfVersion: options.includeCompanionDxf ? dxfVersion : undefined,
    usedWasmEncoder: false,
    encoderBackend: modern ? 'pure-ts-ac1015' : 'pure-ts-ac1004',
    companionDxf: options.includeCompanionDxf ? writeDxf(doc, { version: dxfVersion }) : undefined,
    warnings,
  };
}
