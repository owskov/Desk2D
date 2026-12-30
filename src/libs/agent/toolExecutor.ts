import { laserCamOutputBlocker } from '../cam/kerfCutFile';
import { planExportCleanup } from '@core/exportCleanup';
import { annotationLayerFor } from '@core/annotationLayer';
import { lockedRefusalLine, lockedSkippedLine, splitLocked } from '@core/lockedLayers';
import { materialUnitScale, placedHatch } from '@core/hatchSize';
import { BBox, DEG2RAD, HATCH_PATTERNS, isMaterial, HatchPatternName, isBBoxValid, Point2D, polygonArea, PolylineVertex } from '@geom/index';
import {
  ALL_LINETYPES,
  BlockDefinition,
  CadDocument,
  CadEntity,
  CadUnit,
  cloneEntity,
  cloneEntitySetWithRemap,
  isoLinkText,
  createBlankDocument,
  createDefaultDimStyle,
  createFloorPlanSample,
  createId,
  createMechanicalFlangeSample,
  DimensionKind,
  entityBBox,
  explodeEntity,
  isEntityLocked,
  Layer,
  layerMakeCurrent,
  LinetypeName,
  makeBaseProps,
  mirrorEntity,
  purgeDocument,
  rotateEntity,
  scaleEntity,
  translateEntity,
  upsertDimStyle,
} from '@core/index';
import { paperLayoutsForPublishing } from '@core/paperSheet';
import {
  checkPdfCjkText,
  deserializeProject,
  deserializeTemplate,
  exportDocumentToPdf,
  exportDocumentToSvg,
  importPdfToCadDocument,
  importSvgToCadDocument,
  serializeProject,
} from '@export/index';
import { decodeDxfBytes, parseDxfWithStats, writeDxf } from '@dxf/index';
import { imagesInDrawing } from '@core/imageExchange';
import { prepareSelectionCopy, type CopyTransform } from '../../engine/copySelection';
import { inspectNestExport, NEST_EXPORT_AGENT_WARNING } from '../cam/nestExport';
import * as dwgCodec from '@dwg/index';
import { runCadLisp, runCadScript } from '@scripting/index';
import { adaptRulesToMirror, adaptRulesToRotation, adaptRulesToScale } from '../parametric/transformRules';
import {
  applyLaserCleanupToDocument,
  BUILTIN_LASER_PROFILES,
  cleanDocumentForLaser,
  cloneLaserProfile,
  LASER_RULE_IDS,
  LaserCleanupProfile,
  LaserRuleId,
  summarizeLaserCounts,
  writeLaserDxf,
} from '../laser/laserCleanup';
import { dimensionDefaults } from './agentPreferences';
import { createWorkingDrawing, workingSheetId, type SheetOptions } from '@core/workingDrawing';
import { checkStandards, compareRevision, reviewDrawing } from '@core/drawingReview';
import { learnSheet } from '@core/learnSheet';
import { readSheetProfiles } from '@core/sheetProfiles';
import { autoDimensionDocument, fitTextHeight } from './autoDimension';
import { elevationPaths } from './elevationPaths';
import {
  AgentHostIO,
  AgentToolName,
  AgentToolResult,
  isForbiddenObjectKey,
} from './types';
import { AgentSessionManager } from './sessionManager';
import {
  buildDocumentSummary,
  measureArea,
  measureDistance,
  measureIntersections,
  queryDocumentEntities,
  runAuditCheck,
  runCompareCheck,
  runCountCheck,
  runOverkillCheck,
  summarizeEntityCompact,
} from './inspect';
import { renderAnnotatedSvgPreview } from './preview';
import {
  buildMarkupAssistTrace,
  executeNaturalSelectionCommand,
  runPreExportDrawingAudit,
} from './v4AiAssist';

const VALID_UNITS = new Set<CadUnit>(['mm', 'cm', 'm', 'in', 'ft']);
const VALID_TEMPLATES = new Set(['blank', 'floorplan', 'flange']);
const VALID_LINETYPES = new Set<string>(['BYLAYER', ...(ALL_LINETYPES as string[])]);
const VALID_LAYER_LINETYPES = new Set<string>(ALL_LINETYPES as string[]);
const VALID_HATCH_PATTERNS = new Set(HATCH_PATTERNS);
const VALID_DIM_TYPES = new Set<DimensionKind>([
  'linear',
  'aligned',
  'angular',
  'radius',
  'diameter',
  'ordinate',
  'arcLength',
  'jogged',
]);
const ALLOWED_SET_PROPERTY_KEYS = new Set([
  'layer',
  'color',
  'linetype',
  'lineweight',
  'ltscale',
  'visible',
  'transparency',
  'text',
  'height',
]);
const FORMAT_ALLOWED_EXTENSIONS: Record<string, readonly string[]> = {
  f2d: ['.f2d', '.json'],
  dxf: ['.dxf'],
  dwg: ['.dwg'],
  svg: ['.svg'],
  pdf: ['.pdf'],
};
const MAX_COORD = 1e12;

export function bytesToBase64(bytes: Uint8Array): string {
  const bufCtor = (globalThis as { Buffer?: { from: (b: Uint8Array) => { toString: (enc: string) => string } } }).Buffer;
  if (bufCtor) {
    return bufCtor.from(bytes).toString('base64');
  }
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function base64ToBytes(b64: string): Uint8Array {
  const cleaned = b64.replace(/\s+/g, '');
  const bufCtor = (globalThis as { Buffer?: { from: (s: string, enc: string) => Uint8Array } }).Buffer;
  if (bufCtor) {
    return new Uint8Array(bufCtor.from(cleaned, 'base64'));
  }
  const binary = atob(cleaned);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function utf8ToBase64(text: string): string {
  return bytesToBase64(new TextEncoder().encode(text));
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v && typeof v === 'object' && !Array.isArray(v));
}

function isFiniteCoord(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= MAX_COORD;
}

function parsePoint(v: unknown, label: string): Point2D {
  if (Array.isArray(v) && v.length === 2 && isFiniteCoord(v[0]) && isFiniteCoord(v[1])) {
    return { x: v[0], y: v[1] };
  }
  if (!isPlainObject(v) || !isFiniteCoord(v.x) || !isFiniteCoord(v.y)) {
    throw new Error(`Invalid point "${label}": use {x: 10, y: 20} or [10, 20] with finite coordinates within ±${MAX_COORD}.`);
  }
  return { x: v.x, y: v.y };
}

function parseOptionalPoint(v: unknown, label: string): Point2D | undefined {
  if (v === undefined || v === null) return undefined;
  return parsePoint(v, label);
}

function parseBBox(v: unknown, label = 'bbox'): BBox | undefined {
  if (v === undefined || v === null) return undefined;
  if (
    !isPlainObject(v) ||
    !isFiniteCoord(v.minX) ||
    !isFiniteCoord(v.minY) ||
    !isFiniteCoord(v.maxX) ||
    !isFiniteCoord(v.maxY)
  ) {
    throw new Error(`Invalid ${label}: expected { minX, minY, maxX, maxY } finite numbers.`);
  }
  return {
    minX: Math.min(v.minX, v.maxX),
    minY: Math.min(v.minY, v.maxY),
    maxX: Math.max(v.minX, v.maxX),
    maxY: Math.max(v.minY, v.maxY),
  };
}

function parseSafeName(v: unknown, label: string, maxLen = 128): string {
  if (typeof v !== 'string') throw new Error(`${label} must be a non-empty string.`);
  const trimmed = v.trim();
  if (!trimmed || trimmed.length > maxLen) {
    throw new Error(`${label} must be 1..${maxLen} characters.`);
  }
  if (isForbiddenObjectKey(trimmed)) {
    throw new Error(`${label} "${trimmed}" is a reserved identifier and cannot be used.`);
  }
  return trimmed;
}

function sanitizeColor(v: unknown, fallback = 'BYLAYER'): string {
  if (v === undefined || v === null) return fallback;
  if (typeof v !== 'string') throw new Error('color must be a string.');
  const trimmed = v.trim();
  if (!trimmed) return fallback;
  const upper = trimmed.toUpperCase();
  if (upper === 'BYLAYER' || upper === 'BYBLOCK') return upper;
  if (/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(trimmed)) return trimmed.toLowerCase();
  throw new Error(`Invalid color "${trimmed}". Use hex "#rrggbb" or "BYLAYER".`);
}

/** An object's lineweight: -1 ByLayer, -2 ByBlock, -3 Default, or 0..10 mm (stregtykkelse-byblock-01). */
function isEntityLineweight(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && (v === -1 || v === -2 || v === -3 || (v >= 0 && v <= 10));
}

function sanitizeLinetype(v: unknown, allowByLayer: boolean, fallback: LinetypeName = 'BYLAYER'): LinetypeName {
  if (v === undefined || v === null) return fallback;
  if (typeof v !== 'string') throw new Error('linetype must be a string.');
  const upper = v.trim().toUpperCase();
  const validSet = allowByLayer ? VALID_LINETYPES : VALID_LAYER_LINETYPES;
  if (!validSet.has(upper)) {
    throw new Error(`Unsupported linetype "${v}".`);
  }
  return upper as LinetypeName;
}

function inferFormatFromPath(filePath: string): 'f2d' | 'dwt' | 'dxf' | 'dwg' | 'svg' | 'pdf' | null {
  const lower = filePath.toLowerCase().trim();
  if (lower.endsWith('.f2d') || lower.endsWith('.json')) return 'f2d';
  if (lower.endsWith('.dwt')) return 'dwt';
  if (lower.endsWith('.dxf')) return 'dxf';
  if (lower.endsWith('.dwg')) return 'dwg';
  if (lower.endsWith('.svg')) return 'svg';
  if (lower.endsWith('.pdf')) return 'pdf';
  return null;
}

function isBinaryDwgHeader(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 6 &&
    bytes[0] === 0x41 &&
    bytes[1] === 0x43 &&
    bytes[2] === 0x31 &&
    bytes[3] === 0x30 &&
    bytes[4] >= 0x30 &&
    bytes[4] <= 0x39 &&
    bytes[5] >= 0x30 &&
    bytes[5] <= 0x39
  );
}

function fileBasename(filePath: string): string {
  const parts = filePath.replace(/\\/g, '/').split('/');
  const last = parts[parts.length - 1] || 'Drawing';
  return last.replace(/\.[^.]+$/, '') || 'Drawing';
}

function assertOutputExtensionMatchesFormat(outPath: string, format: string): void {
  const allowed = FORMAT_ALLOWED_EXTENSIONS[format];
  if (!allowed) return;
  const trimmed = outPath.trim();
  const withoutDrive = /^[A-Za-z]:[\\/]/.test(trimmed) ? trimmed.slice(2) : trimmed;
  if (withoutDrive.includes(':')) {
    throw new Error(`Output path "${outPath}" contains forbidden NTFS stream syntax (":").`);
  }
  const lower = trimmed.toLowerCase();
  if (!allowed.some((ext) => lower.endsWith(ext))) {
    throw new Error(
      `Output path "${outPath}" must use extension ${allowed.join(' or ')} for format "${format}".`,
    );
  }
}

/**
 * Walk every layer and block reference across Model Space, Paper Space, Block Definitions
 * (including ATTDEFs & nested INSERTs), Traces, and XREFs.
 */
function collectDocumentReferences(doc: CadDocument): {
  usedLayersLower: Set<string>;
  usedBlocksLower: Set<string>;
  blockRefsBySource: Map<string, Set<string>>;
} {
  const usedLayersLower = new Set<string>();
  const usedBlocksLower = new Set<string>();
  const blockRefsBySource = new Map<string, Set<string>>();

  const walkEntity = (e: CadEntity, ownerBlockLower: string | null, depth = 0) => {
    if (depth > 32) return;
    if (e.layer) usedLayersLower.add(e.layer.toLowerCase());
    if (e.type === 'insert') {
      const targetLower = e.blockName.toLowerCase();
      usedBlocksLower.add(targetLower);
      if (ownerBlockLower !== null) {
        const set = blockRefsBySource.get(ownerBlockLower) ?? new Set<string>();
        set.add(targetLower);
        blockRefsBySource.set(ownerBlockLower, set);
      }
      if (e.attributeOverrides) {
        for (const ov of Object.values(e.attributeOverrides)) {
          if (ov?.layer) usedLayersLower.add(ov.layer.toLowerCase());
        }
      }
    } else if (e.type === 'xref') {
      for (const child of e.entities) walkEntity(child, ownerBlockLower, depth + 1);
    }
  };

  for (const e of doc.entities) walkEntity(e, null);
  for (const layout of doc.layouts) {
    for (const pe of layout.paperEntities ?? []) walkEntity(pe, null);
  }
  for (const trace of doc.traces ?? []) {
    for (const te of trace.entities) walkEntity(te, null);
  }
  for (const [blkName, blk] of Object.entries(doc.blocks)) {
    const ownerLower = blkName.toLowerCase();
    for (const ad of blk.attDefs ?? []) {
      if (ad.layer) usedLayersLower.add(ad.layer.toLowerCase());
    }
    for (const be of blk.entities) walkEntity(be, ownerLower);
  }

  return { usedLayersLower, usedBlocksLower, blockRefsBySource };
}

/**
 * Transitive DFS cycle check when creating or redefining a block `blockName` with `newEntities`.
 * Rejects direct (`A -> A`) AND indirect (`A -> B -> A`, `A -> B -> C -> A`) cycles!
 */
function wouldCreateBlockCycle(
  existingBlocks: Record<string, BlockDefinition>,
  blockName: string,
  newEntities: readonly CadEntity[],
): boolean {
  const targetLower = blockName.toLowerCase();
  const adj = new Map<string, Set<string>>();

  const collectInserts = (ents: readonly CadEntity[], out: Set<string>, depth = 0) => {
    if (depth > 16) return;
    for (const e of ents) {
      if (e.type === 'insert') {
        out.add(e.blockName.toLowerCase());
      } else if (e.type === 'xref') {
        collectInserts(e.entities, out, depth + 1);
      }
    }
  };

  for (const [name, blk] of Object.entries(existingBlocks)) {
    const k = name.toLowerCase();
    if (k === targetLower) continue;
    const refs = new Set<string>();
    collectInserts(blk.entities, refs);
    adj.set(k, refs);
  }

  const directRefs = new Set<string>();
  collectInserts(newEntities, directRefs);
  adj.set(targetLower, directRefs);

  const visited = new Set<string>();
  const stack = Array.from(directRefs);
  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (cur === targetLower) return true;
    if (visited.has(cur)) continue;
    visited.add(cur);
    const nexts = adj.get(cur);
    if (nexts) {
      for (const n of nexts) stack.push(n);
    }
  }
  return false;
}

function assertEntityCoordsWithinBounds(entity: CadEntity, doc: CadDocument): void {
  const bb = entityBBox(entity, doc);
  if (isBBoxValid(bb)) {
    if (
      !Number.isFinite(bb.minX) ||
      !Number.isFinite(bb.minY) ||
      !Number.isFinite(bb.maxX) ||
      !Number.isFinite(bb.maxY) ||
      Math.abs(bb.minX) > MAX_COORD ||
      Math.abs(bb.minY) > MAX_COORD ||
      Math.abs(bb.maxX) > MAX_COORD ||
      Math.abs(bb.maxY) > MAX_COORD
    ) {
      throw new Error(`Transform produced out-of-range coordinates (> ${MAX_COORD}).`);
    }
  }
}

function hasNonDegenerateSpan(points: readonly Point2D[]): boolean {
  if (points.length < 2) return false;
  const p0 = points[0];
  for (let i = 1; i < points.length; i++) {
    if (Math.hypot(points[i].x - p0.x, points[i].y - p0.y) > 1e-9) return true;
  }
  return false;
}

function buildEntityFromSpec(
  raw: unknown,
  doc: CadDocument,
  pendingLayers: Map<string, Layer>,
  autoCreateLayers: boolean,
  idx: number,
): CadEntity {
  if (!isPlainObject(raw)) {
    throw new Error(`entities[${idx}] must be an object.`);
  }
  const type = typeof raw.type === 'string' ? raw.type.trim().toLowerCase() : '';
  if (!type) throw new Error(`entities[${idx}].type is required.`);

  let layerName = doc.currentLayer || '0';
  if (raw.layer !== undefined) {
    const requestedName = parseSafeName(raw.layer, `entities[${idx}].layer`);
    const requestedLower = requestedName.toLowerCase();
    const existingDocLayer = doc.layers.find((l) => l.name.toLowerCase() === requestedLower);
    const existingPendingKey = Array.from(pendingLayers.keys()).find((k) => k.toLowerCase() === requestedLower);

    if (existingDocLayer) {
      if (existingDocLayer.locked) {
        throw new Error(`entities[${idx}]: layer "${existingDocLayer.name}" is locked.`);
      }
      layerName = existingDocLayer.name;
    } else if (existingPendingKey) {
      layerName = existingPendingKey;
    } else if (autoCreateLayers) {
      pendingLayers.set(requestedName, {
        name: requestedName,
        color: '#e6edf3',
        linetype: 'CONTINUOUS',
        lineweight: 0.25,
        visible: true,
        frozen: false,
        locked: false,
        printable: true,
      });
      layerName = requestedName;
    } else {
      throw new Error(
        `entities[${idx}]: layer "${requestedName}" does not exist. Create it first or pass autoCreateLayers=true.`,
      );
    }
  } else if (type === 'dimension' || type === 'leader') {
    // maal-paa-valgt-lag-01: the same layer as the dimension commands (Dimension Styles choice, else Automatic).
    layerName = annotationLayerFor(doc, 'dim');
  } else {
    const curLayerObj = doc.layers.find((l) => l.name.toLowerCase() === layerName.toLowerCase());
    if (curLayerObj?.locked) {
      throw new Error(`entities[${idx}]: current layer "${curLayerObj.name}" is locked.`);
    }
  }

  const base = makeBaseProps(doc);
  base.layer = layerName;
  base.color = sanitizeColor(raw.color, 'BYLAYER');
  base.linetype = sanitizeLinetype(raw.linetype, true, 'BYLAYER');
  if (raw.lineweight !== undefined) {
    if (!isEntityLineweight(raw.lineweight)) {
      throw new Error(`entities[${idx}].lineweight must be -1 (BYLAYER), -2 (BYBLOCK), -3 (DEFAULT) or 0..10 mm.`);
    }
    base.lineweight = raw.lineweight;
  }
  if (raw.ltscale !== undefined) {
    if (typeof raw.ltscale !== 'number' || !Number.isFinite(raw.ltscale) || raw.ltscale <= 0 || raw.ltscale > 1e5) {
      throw new Error(`entities[${idx}].ltscale must be > 0.`);
    }
    base.ltscale = raw.ltscale;
  }
  if (raw.transparency !== undefined) {
    if (typeof raw.transparency !== 'number' || !Number.isFinite(raw.transparency) || raw.transparency < 0 || raw.transparency > 0.9) {
      throw new Error(`entities[${idx}].transparency must be in [0, 0.9].`);
    }
    base.transparency = raw.transparency;
  }

  switch (type) {
    case 'line': {
      const p1 = parsePoint(raw.p1, `entities[${idx}].p1`);
      const p2 = parsePoint(raw.p2, `entities[${idx}].p2`);
      if (Math.hypot(p2.x - p1.x, p2.y - p1.y) < 1e-9) {
        throw new Error(`entities[${idx}]: line p1 and p2 must be distinct.`);
      }
      return { ...base, type: 'line', p1, p2 };
    }

    case 'rect': {
      let x0: number;
      let y0: number;
      let x1: number;
      let y1: number;
      if (raw.p1 !== undefined && raw.p2 !== undefined) {
        const p1 = parsePoint(raw.p1, `entities[${idx}].p1`);
        const p2 = parsePoint(raw.p2, `entities[${idx}].p2`);
        x0 = Math.min(p1.x, p2.x);
        y0 = Math.min(p1.y, p2.y);
        x1 = Math.max(p1.x, p2.x);
        y1 = Math.max(p1.y, p2.y);
      } else if (
        isFiniteCoord(raw.x) &&
        isFiniteCoord(raw.y) &&
        isFiniteCoord(raw.width) &&
        isFiniteCoord(raw.height)
      ) {
        x0 = raw.x;
        y0 = raw.y;
        x1 = raw.x + raw.width;
        y1 = raw.y + raw.height;
      } else {
        throw new Error(`entities[${idx}]: rect requires either { p1, p2 } or { x, y, width, height }.`);
      }
      if (Math.abs(x1 - x0) < 1e-9 || Math.abs(y1 - y0) < 1e-9) {
        throw new Error(`entities[${idx}]: rect width and height must be non-zero.`);
      }
      return {
        ...base,
        type: 'polyline',
        closed: true,
        vertices: [
          { x: x0, y: y0 },
          { x: x1, y: y0 },
          { x: x1, y: y1 },
          { x: x0, y: y1 },
        ],
        ...(isFiniteCoord(raw.width) && raw.p1 !== undefined && raw.width > 0 ? { width: raw.width } : {}),
      };
    }

    case 'polyline': {
      if (!Array.isArray(raw.vertices) || raw.vertices.length < 2) {
        throw new Error(`entities[${idx}]: polyline requires at least 2 vertices.`);
      }
      const vertices: PolylineVertex[] = raw.vertices.map((v, vi) => {
        const pt = parsePoint(v, `entities[${idx}].vertices[${vi}]`);
        const bulgeRaw = isPlainObject(v) ? v.bulge : undefined;
        if (bulgeRaw !== undefined) {
          if (typeof bulgeRaw !== 'number' || !Number.isFinite(bulgeRaw) || Math.abs(bulgeRaw) > 1e6) {
            throw new Error(`entities[${idx}].vertices[${vi}].bulge must be finite.`);
          }
          return { ...pt, bulge: bulgeRaw };
        }
        return pt;
      });
      if (!hasNonDegenerateSpan(vertices)) {
        throw new Error(`entities[${idx}]: polyline vertices must not all be identical.`);
      }
      const width =
        raw.width !== undefined
          ? isFiniteCoord(raw.width) && raw.width >= 0
            ? raw.width
            : (() => {
                throw new Error(`entities[${idx}].width must be >= 0.`);
              })()
          : undefined;
      return {
        ...base,
        type: 'polyline',
        vertices,
        closed: raw.closed === true,
        ...(width !== undefined && width > 0 ? { width } : {}),
      };
    }

    case 'circle': {
      const center = parsePoint(raw.center, `entities[${idx}].center`);
      if (!isFiniteCoord(raw.radius) || raw.radius <= 0) {
        throw new Error(`entities[${idx}].radius must be > 0.`);
      }
      return { ...base, type: 'circle', center, radius: raw.radius };
    }

    case 'arc': {
      const center = parsePoint(raw.center, `entities[${idx}].center`);
      if (!isFiniteCoord(raw.radius) || raw.radius <= 0) {
        throw new Error(`entities[${idx}].radius must be > 0.`);
      }
      if (!isFiniteCoord(raw.startAngleDeg) || !isFiniteCoord(raw.endAngleDeg)) {
        throw new Error(`entities[${idx}] arc requires finite startAngleDeg and endAngleDeg.`);
      }
      return {
        ...base,
        type: 'arc',
        center,
        radius: raw.radius,
        startAngle: raw.startAngleDeg * DEG2RAD,
        endAngle: raw.endAngleDeg * DEG2RAD,
        ...(raw.clockwise === true ? { clockwise: true } : {}),
      };
    }

    case 'ellipse': {
      const center = parsePoint(raw.center, `entities[${idx}].center`);
      if (!isFiniteCoord(raw.rx) || raw.rx <= 0 || !isFiniteCoord(raw.ry) || raw.ry <= 0) {
        throw new Error(`entities[${idx}] ellipse requires rx > 0 and ry > 0.`);
      }
      const rotationDeg = raw.rotationDeg !== undefined ? (isFiniteCoord(raw.rotationDeg) ? raw.rotationDeg : 0) : 0;
      const startAngle = isFiniteCoord(raw.startAngleDeg) ? raw.startAngleDeg * DEG2RAD : undefined;
      const endAngle = isFiniteCoord(raw.endAngleDeg) ? raw.endAngleDeg * DEG2RAD : undefined;
      return {
        ...base,
        type: 'ellipse',
        center,
        rx: raw.rx,
        ry: raw.ry,
        rotation: rotationDeg * DEG2RAD,
        ...(startAngle !== undefined && endAngle !== undefined ? { startAngle, endAngle } : {}),
      };
    }

    case 'spline': {
      if (!Array.isArray(raw.points) || raw.points.length < 2) {
        throw new Error(`entities[${idx}] spline requires at least 2 points.`);
      }
      const points = raw.points.map((p, pi) => parsePoint(p, `entities[${idx}].points[${pi}]`));
      if (!hasNonDegenerateSpan(points)) {
        throw new Error(`entities[${idx}] spline points must not all be identical.`);
      }
      const mode = raw.mode === 'cv' ? 'cv' : 'fit';
      const degree =
        typeof raw.degree === 'number' && Number.isInteger(raw.degree) && raw.degree >= 1 && raw.degree <= 5
          ? raw.degree
          : 3;
      return { ...base, type: 'spline', points, closed: raw.closed === true, mode, degree };
    }

    case 'point': {
      const position = parsePoint(raw.position, `entities[${idx}].position`);
      return { ...base, type: 'point', position };
    }

    case 'text': {
      const position = parsePoint(raw.position, `entities[${idx}].position`);
      if (typeof raw.text !== 'string' || raw.text.length === 0) {
        throw new Error(`entities[${idx}].text must be a non-empty string.`);
      }
      const height =
        raw.height !== undefined
          ? isFiniteCoord(raw.height) && raw.height > 0
            ? raw.height
            : (() => {
                throw new Error(`entities[${idx}].height must be > 0.`);
              })()
          : doc.settings.textHeight || 10;
      const rotationDeg = isFiniteCoord(raw.rotationDeg) ? raw.rotationDeg : 0;
      const align = raw.align === 'center' || raw.align === 'right' ? raw.align : 'left';
      return {
        ...base,
        type: 'text',
        position,
        text: raw.text,
        height,
        rotation: rotationDeg * DEG2RAD,
        align,
        ...(typeof raw.styleName === 'string' && raw.styleName.trim() ? { styleName: raw.styleName.trim() } : {}),
      };
    }

    case 'mtext': {
      const position = parsePoint(raw.position, `entities[${idx}].position`);
      if (typeof raw.text !== 'string' || raw.text.length === 0) {
        throw new Error(`entities[${idx}].text must be a non-empty string.`);
      }
      const height =
        raw.height !== undefined
          ? isFiniteCoord(raw.height) && raw.height > 0
            ? raw.height
            : (() => {
                throw new Error(`entities[${idx}].height must be > 0.`);
              })()
          : doc.settings.textHeight || 10;
      const width = isFiniteCoord(raw.width) && raw.width > 0 ? raw.width : height * 18;
      const rotationDeg = isFiniteCoord(raw.rotationDeg) ? raw.rotationDeg : 0;
      const lineSpacing = isFiniteCoord(raw.lineSpacing) && raw.lineSpacing > 0 ? raw.lineSpacing : 1.35;
      return {
        ...base,
        type: 'mtext',
        position,
        text: raw.text,
        height,
        width,
        rotation: rotationDeg * DEG2RAD,
        lineSpacing,
        ...(typeof raw.styleName === 'string' && raw.styleName.trim() ? { styleName: raw.styleName.trim() } : {}),
      };
    }

    case 'dimension': {
      const axis = raw.dimType === 'horizontal' || raw.dimType === 'vertical' ? raw.dimType : undefined;
      if (axis && raw.linearDir !== undefined && raw.linearDir !== 'auto' && raw.linearDir !== axis) {
        throw new Error(`entities[${idx}]: contradictory dimension directions. Use dimType "linear" and one linearDir.`);
      }
      const dimTypeRaw = !axis && typeof raw.dimType === 'string' ? raw.dimType : 'linear';
      if (!VALID_DIM_TYPES.has(dimTypeRaw as DimensionKind)) {
        throw new Error(`entities[${idx}].dimType "${dimTypeRaw}" is invalid. Use ${[...VALID_DIM_TYPES].join(', ')}.`);
      }
      const dimType = dimTypeRaw as DimensionKind;
      if ((dimType === 'diameter' || dimType === 'radius') && (raw.p1 == null || raw.p2 == null)) {
        throw new Error(`Invalid point "entities[${idx}].${raw.p1 == null ? 'p1' : 'p2'}": use p1 for the center and p2 for a point on the rim, e.g. p1:[10,10], p2:[14,10] for an 8-unit diameter. No entities in this batch were added.`);
      }
      const p1 = parsePoint(raw.p1, `entities[${idx}].p1`);
      const p2 = parsePoint(raw.p2, `entities[${idx}].p2`);
      const p3 = parseOptionalPoint(raw.p3, `entities[${idx}].p3`);
      if ((dimType === 'angular' || dimType === 'arcLength') && !p3) {
        throw new Error(`entities[${idx}]: dimension type "${dimType}" requires p3.`);
      }
      if (dimType !== 'ordinate' && Math.hypot(p2.x - p1.x, p2.y - p1.y) < 1e-9) {
        throw new Error(`entities[${idx}]: dimension p1 and p2 must be distinct.`);
      }
      const defaultOffset = Math.max(doc.dimStyle.textHeight * 2.5, Math.hypot(p2.x - p1.x, p2.y - p1.y) * 0.15, 10);
      const linearDir = axis ?? (
        raw.linearDir === 'horizontal' || raw.linearDir === 'vertical' || raw.linearDir === 'auto'
          ? raw.linearDir
          : undefined);
      const vertical = dimType === 'linear' && (linearDir === 'vertical' ||
        (linearDir !== 'horizontal' && Math.abs(p2.x - p1.x) < 1e-9));
      const textPos = parseOptionalPoint(raw.textPos, `entities[${idx}].textPos`) ?? (vertical
        ? { x: Math.max(p1.x, p2.x) + defaultOffset, y: (p1.y + p2.y) * 0.5 }
        : { x: (p1.x + p2.x) * 0.5, y: Math.max(p1.y, p2.y) + defaultOffset });
      const ordinateAxis: 'x' | 'y' | undefined = dimType === 'ordinate'
        ? (raw.ordinateAxis === 'x' || raw.ordinateAxis === 'y'
          ? raw.ordinateAxis
          : (Math.abs(textPos.x - p1.x) > Math.abs(textPos.y - p1.y) ? 'y' : 'x'))
        : undefined;
      return {
        ...base,
        type: 'dimension',
        dimType,
        p1,
        p2,
        ...(p3 ? { p3 } : {}),
        textPos,
        ...(linearDir ? { linearDir } : {}),
        ...(ordinateAxis ? { ordinateAxis } : {}),
        ...(typeof raw.textOverride === 'string' && raw.textOverride.length > 0 ? { textOverride: raw.textOverride } : {}),
        ...(typeof raw.styleName === 'string' && raw.styleName.trim() ? { styleName: raw.styleName.trim() } : {}),
      };
    }

    case 'hatch': {
      if (!Array.isArray(raw.loops) || raw.loops.length === 0) {
        throw new Error(`entities[${idx}] hatch requires at least 1 closed loop of >= 3 points.`);
      }
      const loops: Point2D[][] = raw.loops.map((loop, li) => {
        if (!Array.isArray(loop) || loop.length < 3) {
          throw new Error(`entities[${idx}].loops[${li}] requires at least 3 points.`);
        }
        const pts = loop.map((pt, pi) => parsePoint(pt, `entities[${idx}].loops[${li}][${pi}]`));
        if (Math.abs(polygonArea(pts)) <= 1e-9) {
          throw new Error(`entities[${idx}].loops[${li}] has zero area (degenerate loop).`);
        }
        return pts;
      });
      const patRaw = typeof raw.pattern === 'string' ? raw.pattern.trim().toUpperCase() : doc.settings.hatchPattern;
      if (!VALID_HATCH_PATTERNS.has(patRaw as HatchPatternName)) {
        throw new Error(`entities[${idx}].pattern "${patRaw}" is unsupported.`);
      }
      const scale = isFiniteCoord(raw.scale) && raw.scale > 0 ? raw.scale : isMaterial(patRaw) ? materialUnitScale(doc.settings.units) : doc.settings.hatchScale || 1;
      const angle = isFiniteCoord(raw.angleDeg) ? raw.angleDeg : doc.settings.hatchAngle || 0;
      const solidOpacity =
        isFiniteCoord(raw.solidOpacity) && raw.solidOpacity >= 0 && raw.solidOpacity <= 1
          ? raw.solidOpacity
          : undefined;
      return {
        ...base,
        type: 'hatch',
        loops,
        pattern: patRaw as HatchPatternName,
        ...placedHatch(patRaw as HatchPatternName, loops, doc.settings.units, scale, angle),
        ...(solidOpacity !== undefined ? { solidOpacity } : {}),
      };
    }

    case 'leader': {
      if (!Array.isArray(raw.points) || raw.points.length < 2) {
        throw new Error(`entities[${idx}] leader requires at least 2 points.`);
      }
      const points = raw.points.map((p, pi) => parsePoint(p, `entities[${idx}].points[${pi}]`));
      if (typeof raw.text !== 'string') {
        throw new Error(`entities[${idx}] leader requires a text string.`);
      }
      const textHeight =
        isFiniteCoord(raw.textHeight) && raw.textHeight > 0 ? raw.textHeight : doc.settings.textHeight || 10;
      const arrowSize = isFiniteCoord(raw.arrowSize) && raw.arrowSize > 0 ? raw.arrowSize : undefined;
      return {
        ...base,
        type: 'leader',
        points,
        text: raw.text,
        textHeight,
        ...(arrowSize !== undefined ? { arrowSize } : {}),
      };
    }

    case 'insert': {
      const requestedBlk = parseSafeName(raw.blockName, `entities[${idx}].blockName`);
      const actualBlkName = Object.keys(doc.blocks).find((k) => k.toLowerCase() === requestedBlk.toLowerCase());
      if (!actualBlkName) {
        throw new Error(`entities[${idx}]: block "${requestedBlk}" is not defined in the drawing.`);
      }
      const position = parsePoint(raw.position, `entities[${idx}].position`);
      const scaleX = isFiniteCoord(raw.scaleX) && Math.abs(raw.scaleX) > 1e-6 ? raw.scaleX : 1;
      const scaleY = isFiniteCoord(raw.scaleY) && Math.abs(raw.scaleY) > 1e-6 ? raw.scaleY : 1;
      const rotationDeg = isFiniteCoord(raw.rotationDeg) ? raw.rotationDeg : 0;
      let attributes: Record<string, string> | undefined;
      if (isPlainObject(raw.attributes)) {
        attributes = {};
        for (const [k, v] of Object.entries(raw.attributes)) {
          if (isForbiddenObjectKey(k)) {
            throw new Error(`entities[${idx}].attributes contains forbidden key "${k}".`);
          }
          attributes[k] = String(v);
        }
      }
      return {
        ...base,
        type: 'insert',
        blockName: actualBlkName,
        position,
        scaleX,
        scaleY,
        rotation: rotationDeg * DEG2RAD,
        ...(attributes ? { attributes } : {}),
      };
    }

    default:
      throw new Error(`entities[${idx}]: unsupported entity type "${type}".`);
  }
}

async function openDocumentFromInputs(
  args: Record<string, unknown>,
  hostIO?: AgentHostIO,
): Promise<{ doc: CadDocument; format: string; sourcePath?: string; warnings: string[] }> {
  const warnings: string[] = [];
  const rawPath = typeof args.path === 'string' && args.path.trim() ? args.path.trim() : undefined;
  const rawContent = typeof args.content === 'string' ? args.content : undefined;
  const explicitFormat =
    typeof args.format === 'string' ? args.format.trim().toLowerCase() : undefined;
  const inferredFormat = explicitFormat ?? (rawPath ? inferFormatFromPath(rawPath) : null);

  if (!rawPath && rawContent === undefined) {
    throw new Error('Provide either "path" (when workspace I/O is enabled) or inline "content".');
  }

  let format = inferredFormat;
  if (!format && rawContent !== undefined) {
    const trimmed = rawContent.trimStart();
    if (trimmed.startsWith('{')) format = 'f2d';
    else if (trimmed.includes('SECTION') && trimmed.includes('EOF')) format = 'dxf';
    else if (trimmed.startsWith('%PDF-')) format = 'pdf';
  }
  if (!format || !['f2d', 'dwt', 'dxf', 'dwg', 'svg', 'pdf'].includes(format)) {
    throw new Error('Unable to determine file format. Pass format: "f2d" | "dwt" | "dxf" | "dwg" | "svg" | "pdf".');
  }

  const displayName =
    typeof args.name === 'string' && args.name.trim()
      ? args.name.trim()
      : rawPath
        ? fileBasename(rawPath)
        : 'Imported';

  if (format === 'f2d') {
    let text: string;
    let sourcePath: string | undefined;
    if (rawPath) {
      if (!hostIO?.readTextFile) throw new Error('Workspace file reading is disabled in this environment.');
      const loaded = await hostIO.readTextFile(rawPath);
      text = loaded.content;
      sourcePath = loaded.resolvedPath;
    } else {
      text =
        args.encoding === 'base64'
          ? new TextDecoder().decode(base64ToBytes(rawContent!))
          : rawContent!;
    }
    let doc: CadDocument;
    try {
      doc = deserializeProject(text);
    } catch (err) {
      if (err instanceof SyntaxError) {
        throw new Error('Invalid .f2d file: malformed JSON syntax.');
      }
      throw err;
    }
    return { doc, format: 'f2d', sourcePath, warnings };
  }

  if (format === 'dwt') {
    let bytes: Uint8Array;
    let sourcePath: string | undefined;
    if (rawPath) {
      if (!hostIO?.readBinaryFile) throw new Error('Workspace file reading is disabled in this environment.');
      const loaded = await hostIO.readBinaryFile(rawPath);
      bytes = loaded.bytes;
      sourcePath = loaded.resolvedPath;
    } else {
      bytes =
        args.encoding === 'base64'
          ? base64ToBytes(rawContent!)
          : new TextEncoder().encode(rawContent!);
    }
    if (isBinaryDwgHeader(bytes)) {
      const parsed = await dwgCodec.parseDwg(bytes, `${displayName}.dwt`, hostIO?.dwgWasmDir);
      if (parsed.recoveredWithError) {
        warnings.push(`Warning: DWG recovered with LibreDWG error ${parsed.recoveredWithError} — drawing may be incomplete.`);
      }
      if (parsed.unknownEntityCount > 0) {
        warnings.push(`Skipped ${parsed.unknownEntityCount} unsupported DWG entity record(s).`);
      }
      return { doc: parsed.doc, format: `dwt (${parsed.version})`, sourcePath, warnings };
    }
    const text = new TextDecoder().decode(bytes);
    const doc = deserializeTemplate(text, displayName);
    return { doc, format: 'dwt', sourcePath, warnings };
  }

  if (format === 'svg') {
    let text: string;
    let sourcePath: string | undefined;
    if (rawPath) {
      if (!hostIO?.readTextFile) throw new Error('Workspace file reading is disabled in this environment.');
      const loaded = await hostIO.readTextFile(rawPath);
      text = loaded.content;
      sourcePath = loaded.resolvedPath;
    } else {
      text =
        args.encoding === 'base64'
          ? new TextDecoder().decode(base64ToBytes(rawContent!))
          : rawContent!;
    }
    const imported = importSvgToCadDocument(text, displayName);
    warnings.push(...imported.warnings);
    return { doc: imported.doc, format: 'svg', sourcePath, warnings };
  }

  if (format === 'dxf') {
    let bytes: Uint8Array | null = null;
    let text: string;
    let sourcePath: string | undefined;
    if (rawPath) {
      if (!hostIO?.readBinaryFile) throw new Error('Workspace file reading is disabled in this environment.');
      const loaded = await hostIO.readBinaryFile(rawPath);
      bytes = loaded.bytes;
      sourcePath = loaded.resolvedPath;
      if (isBinaryDwgHeader(bytes)) {
        const parsed = await dwgCodec.parseDwg(bytes, `${displayName}.dwg`, hostIO?.dwgWasmDir);
        warnings.push(`Binary DWG (${parsed.version}) header detected inside .dxf file.`);
        if (parsed.recoveredWithError) {
          warnings.push(`Warning: DWG recovered with LibreDWG error ${parsed.recoveredWithError} — drawing may be incomplete.`);
        }
        if (parsed.unknownEntityCount > 0) {
          warnings.push(`Skipped ${parsed.unknownEntityCount} unsupported DWG entity record(s).`);
        }
        return { doc: parsed.doc, format: `dwg (${parsed.version})`, sourcePath, warnings };
      }
      text = decodeDxfBytes(bytes);
    } else {
      if (args.encoding === 'base64') {
        bytes = base64ToBytes(rawContent!);
        if (isBinaryDwgHeader(bytes)) {
          const parsed = await dwgCodec.parseDwg(bytes, `${displayName}.dwg`, hostIO?.dwgWasmDir);
          warnings.push(`Binary DWG (${parsed.version}) header detected inside .dxf content.`);
          if (parsed.recoveredWithError) {
            warnings.push(`Warning: DWG recovered with LibreDWG error ${parsed.recoveredWithError} — drawing may be incomplete.`);
          }
          if (parsed.unknownEntityCount > 0) {
            warnings.push(`Skipped ${parsed.unknownEntityCount} unsupported DWG entity record(s).`);
          }
          return { doc: parsed.doc, format: `dwg (${parsed.version})`, sourcePath, warnings };
        }
        text = decodeDxfBytes(bytes);
      } else {
        text = rawContent!;
      }
    }
    const parsedDxf = parseDxfWithStats(text, displayName);
    if (parsedDxf.skippedCount > 0) {
      warnings.push(`Skipped ${parsedDxf.skippedCount} unsupported DXF entity record(s).`);
    }
    return { doc: parsedDxf.doc, format: 'dxf', sourcePath, warnings };
  }

  if (format === 'dwg') {
    let bytes: Uint8Array;
    let sourcePath: string | undefined;
    if (rawPath) {
      if (!hostIO?.readBinaryFile) throw new Error('Workspace file reading is disabled in this environment.');
      const loaded = await hostIO.readBinaryFile(rawPath);
      bytes = loaded.bytes;
      sourcePath = loaded.resolvedPath;
    } else {
      bytes = base64ToBytes(rawContent!);
    }
    const parsed = await dwgCodec.parseDwg(bytes, `${displayName}.dwg`, hostIO?.dwgWasmDir);
    if (parsed.recoveredWithError) {
      warnings.push(`Warning: DWG recovered with LibreDWG error ${parsed.recoveredWithError} — drawing may be incomplete.`);
    }
    if (parsed.unknownEntityCount > 0) {
      warnings.push(`Skipped ${parsed.unknownEntityCount} unsupported DWG entity record(s).`);
    }
    return { doc: parsed.doc, format: `dwg (${parsed.version})`, sourcePath, warnings };
  }

  let bytes: Uint8Array;
  let sourcePath: string | undefined;
  if (rawPath) {
    if (!hostIO?.readBinaryFile) throw new Error('Workspace file reading is disabled in this environment.');
    const loaded = await hostIO.readBinaryFile(rawPath);
    bytes = loaded.bytes;
    sourcePath = loaded.resolvedPath;
  } else {
    bytes =
      args.encoding === 'base64'
        ? base64ToBytes(rawContent!)
        : new TextEncoder().encode(rawContent!);
  }
  const imported = await importPdfToCadDocument(bytes, `${displayName}.pdf`);
  return { doc: imported.doc, format: `pdf (${imported.pageCount} page(s))`, sourcePath, warnings };
}

const LIST_FILE_EXTENSIONS = ['dxf', 'dwg', 'f2d', 'dwt', 'pdf', 'svg', 'ai', 'png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif'];
const BATCH_DEFAULT_EXTENSIONS = ['dxf', 'dwg', 'f2d'];
const BATCH_MAX_FILES = 500;
/** One `cad_batch` call returns after about this long; AI apps give up on a tool call after 60 s or more. */
const BATCH_DEFAULT_SECONDS = 40;
const BATCH_STEP_TOOLS = new Set<string>([
  'cad_create_working_drawing',
  'cad_laser_cleanup',
  'cad_auto_dimension',
  'cad_measure_and_check',
  'cad_run_script',
  'cad_run_lisp',
  'cad_manage_layers_blocks',
  'cad_modify_entities',
  'cad_add_entities',
]);

function fileExtensionLower(name: string): string {
  const base = name.slice(Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\')) + 1);
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : '';
}

function parseExtensionList(v: unknown, fallback: readonly string[], label: string): Set<string> {
  if (v === undefined) return new Set(fallback);
  if (!Array.isArray(v) || v.length === 0 || v.length > 32) {
    throw new Error(`${label} must be a non-empty array of file extensions, e.g. ["dxf","dwg"].`);
  }
  const out = new Set<string>();
  for (const item of v) {
    if (typeof item !== 'string') throw new Error(`${label} must contain strings.`);
    const ext = item.trim().replace(/^\*?\./, '').toLowerCase();
    if (!/^[a-z0-9]{1,8}$/.test(ext)) throw new Error(`${label}: "${item}" is not a file extension.`);
    out.add(ext);
  }
  return out;
}

function splitFilePath(filePath: string): { dir: string; base: string } {
  const idx = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'));
  return idx >= 0 ? { dir: filePath.slice(0, idx), base: filePath.slice(idx + 1) } : { dir: '', base: filePath };
}

function joinFilePath(dir: string, name: string): string {
  const sep = dir.includes('\\') ? '\\' : '/';
  const trimmed = dir.replace(/[\\/]+$/, '');
  return `${trimmed}${sep}${name}`;
}

/** The folder `cad_batch` writes to when the agent names none: next to the drawings. */
const BATCH_OUTPUT_FOLDER = 'desk2d-output';

/** One spelling per folder: forward slashes, no "." or ".." parts, no doubled or trailing slash. */
function normalizeFolderPath(p: string): string {
  const unified = p.replace(/\\/g, '/');
  // "/" (root) or "//" (network share) at the start is part of the name.
  const lead = /^\/+/.exec(unified)?.[0] ?? '';
  const parts: string[] = [];
  for (const segment of unified.slice(lead.length).split('/')) {
    if (segment === '' || segment === '.') continue;
    const last = parts[parts.length - 1];
    if (segment === '..' && last !== undefined && last !== '..' && !last.endsWith(':')) parts.pop();
    else parts.push(segment);
  }
  return lead + parts.join('/');
}

/**
 * A file found by a folder listing that an earlier `cad_batch` run wrote: it lies in a
 * "desk2d-output" folder below the listed folder, or in this run's own output folder below it.
 * (Listing a "desk2d-output" folder itself still finds the files directly in it.)
 */
function isEarlierBatchOutput(filePath: string, listedDir: string, outputDir: string): boolean {
  const norm = (p: string) => normalizeFolderPath(p).toLowerCase();
  const file = norm(filePath);
  const root = norm(listedDir);
  const out = norm(outputDir);
  if (out !== root && out.startsWith(`${root}/`) && file.startsWith(`${out}/`)) return true;
  if (!file.startsWith(`${root}/`)) return false;
  const folders = file.slice(root.length + 1).split('/').slice(0, -1);
  return folders.includes(BATCH_OUTPUT_FOLDER);
}

/** Said wherever a folder listing left links out, so a job on a folder with links is not taken for complete. */
function linksNote(count: number | undefined): string {
  return count && count > 0 ? ` ${count} link(s) to other folders or files were not followed; drawings behind them are not included.` : '';
}

function buildLaserProfileFromArgs(args: Record<string, unknown>): LaserCleanupProfile {
  let profileId = 'standard';
  if (args.profile !== undefined) {
    if (typeof args.profile !== 'string' || !BUILTIN_LASER_PROFILES.some((p) => p.id === args.profile)) {
      throw new Error(`Invalid profile "${String(args.profile)}". Expected "standard" or "names-only".`);
    }
    profileId = args.profile;
  }
  const profile = cloneLaserProfile(BUILTIN_LASER_PROFILES.find((p) => p.id === profileId)!);
  if (args.rules !== undefined) {
    if (!isPlainObject(args.rules)) throw new Error('rules must be an object such as {"bend": false}.');
    for (const [key, value] of Object.entries(args.rules)) {
      if (isForbiddenObjectKey(key) || !(LASER_RULE_IDS as readonly string[]).includes(key)) {
        throw new Error(`Unknown laser rule "${key}". Rules: ${LASER_RULE_IDS.join(', ')}.`);
      }
      if (typeof value !== 'boolean') throw new Error(`rules.${key} must be true or false.`);
      profile.rules[key as LaserRuleId] = value;
    }
  }
  for (const key of ['removeLayers', 'keepLayers'] as const) {
    if (args[key] === undefined) continue;
    if (typeof args[key] !== 'string' || (args[key] as string).length > 2000) {
      throw new Error(`${key} must be a comma separated text of layer names (max 2000 characters).`);
    }
    profile[key] = args[key] as string;
  }
  if (args.joinToleranceMm !== undefined) {
    const tol = args.joinToleranceMm;
    if (typeof tol !== 'number' || !Number.isFinite(tol) || tol < 0 || tol > 10) {
      throw new Error('joinToleranceMm must be a number between 0 and 10.');
    }
    profile.joinToleranceMm = tol;
  }
  if (args.dxfFormat !== undefined) {
    if (args.dxfFormat !== 'R12' && args.dxfFormat !== 'R2000') throw new Error('dxfFormat must be "R12" or "R2000".');
    profile.output.format = args.dxfFormat;
  }
  if (args.cutLayer !== undefined) {
    profile.output.layerName = parseSafeName(args.cutLayer, 'cutLayer');
  }
  return profile;
}

function isMutatingToolCall(toolName: string, args: Record<string, unknown>): boolean {
  if (toolName === 'cad_laser_cleanup') return args.apply !== false;
  if (toolName === 'cad_nest') return args.apply === true;
  if (toolName === 'cad_auto_dimension') return true;
  if (toolName === 'cad_create_working_drawing') return args.planOnly !== true;
  if (
    toolName === 'cad_new_drawing' ||
    toolName === 'cad_open' ||
    toolName === 'cad_undo_redo' ||
    toolName === 'cad_run_script' ||
    toolName === 'cad_run_lisp' ||
    toolName === 'cad_add_entities' ||
    toolName === 'cad_modify_entities' ||
    toolName === 'cad_manage_layers_blocks'
  ) {
    return true;
  }
  if (toolName === 'cad_measure_and_check') {
    const mode = typeof args.mode === 'string' ? args.mode.trim().toLowerCase() : '';
    if (mode === 'audit' && args.fix === true) return true;
    if ((mode === 'overkill' || mode === 'prepare_export') && args.apply === true) return true;
  }
  return false;
}

/**
 * Execute one of the 14 Free2dCad Agent tools against `sessionMgr`.
 * Shared identically by the MCP server, headless CLI, and built-in AI Chat!
 */
export async function executeAgentTool(
  sessionMgr: AgentSessionManager,
  toolName: AgentToolName | string,
  rawArgs: unknown,
  hostIO?: AgentHostIO,
): Promise<AgentToolResult> {
  if (rawArgs !== undefined && !isPlainObject(rawArgs)) {
    return {
      ok: false,
      mutated: false,
      summary: 'Tool arguments must be a JSON object.',
      error: 'Tool arguments must be a JSON object.',
    };
  }
  const supplied = isPlainObject(rawArgs) ? rawArgs : {};
  const args: Record<string, unknown> = toolName === 'cad_auto_dimension' && hostIO?.draftingProfile
    ? { ...dimensionDefaults(hostIO.draftingProfile), ...supplied } : supplied;
  if (args.sessionId !== undefined && typeof args.sessionId !== 'string') {
    return {
      ok: false,
      mutated: false,
      summary: 'Invalid sessionId.',
      error: 'sessionId must be a string.',
    };
  }
  const rawSid = typeof args.sessionId === 'string' ? args.sessionId.trim() : '';
  const sessionId = rawSid ? rawSid.slice(0, 64).trim() || 'default' : 'default';

  const notifyIfMutated = async (res: AgentToolResult): Promise<AgentToolResult> => {
    if (res.ok && res.mutated && hostIO?.onDocumentMutated) {
      await hostIO.onDocumentMutated(sessionId, sessionMgr.getDocument(sessionId), res.summary);
    }
    return res;
  };

  // Enforce host editing-mode guard (TRACE / BEDIT / Paper Space) BEFORE mutating!
  if (isMutatingToolCall(toolName, args) && hostIO?.getMutationBlockReason) {
    const blockReason = hostIO.getMutationBlockReason(sessionId);
    if (blockReason) {
      return {
        ok: false,
        mutated: false,
        summary: blockReason,
        error: blockReason,
      };
    }
  }

  try {
    switch (toolName) {
      case 'cad_commands':
      case 'cad_start_command':
      case 'cad_nest':
      case 'cad_split_parts': {
        const { runWorkshopTool } = await import('./workshopTools');
        const result = await runWorkshopTool(toolName, args, sessionMgr.getDocument(sessionId), hostIO, joinFilePath);
        if (result.doc) sessionMgr.setSessionDocument(sessionId, result.doc, { recordUndo: true });
        return await notifyIfMutated(result.reply);
      }
      case 'cad_new_drawing': {
        let template: 'blank' | 'floorplan' | 'flange' = 'blank';
        if (args.template !== undefined) {
          if (typeof args.template !== 'string' || !VALID_TEMPLATES.has(args.template)) {
            throw new Error(`Invalid template "${String(args.template)}". Expected "blank", "floorplan", or "flange".`);
          }
          template = args.template as 'blank' | 'floorplan' | 'flange';
        }

        const preferred = hostIO?.draftingProfile?.units;
        let units: CadUnit = template === 'blank' && preferred && preferred !== 'drawing' ? preferred : 'mm';
        const unitsExplicit = args.units !== undefined;
        if (unitsExplicit) {
          const unitsRaw = typeof args.units === 'string' ? args.units.trim().toLowerCase() : '';
          if (!VALID_UNITS.has(unitsRaw as CadUnit)) {
            throw new Error(`Invalid units "${String(args.units)}". Expected mm, cm, m, in, or ft.`);
          }
          units = unitsRaw as CadUnit;
        }
        if (template !== 'blank' && unitsExplicit && units !== 'mm') {
          throw new Error(
            `Built-in template "${template}" is authored in metric millimeters ("mm") only. Omit units or pass units="mm".`,
          );
        }

        const name =
          typeof args.name === 'string' && args.name.trim()
            ? args.name.trim().slice(0, 128)
            : template === 'floorplan'
              ? 'Studio_FloorPlan'
              : template === 'flange'
                ? 'Mounting_Flange_DN80'
                : 'Drawing1';

        let doc: CadDocument;
        if (template === 'floorplan') {
          doc = createFloorPlanSample();
          doc.name = name;
        } else if (template === 'flange') {
          doc = createMechanicalFlangeSample();
          doc.name = name;
        } else {
          doc = createBlankDocument(name, units);
        }
        const session = sessionMgr.setSessionDocument(sessionId, doc, {
          recordUndo: true,
          resetLispEnv: true,
          lastSavedPath: '',
        });
        return await notifyIfMutated({
          ok: true,
          mutated: true,
          summary: `Created ${template} 2D drawing "${doc.name}" (${doc.settings.units}, ${doc.entities.length} entities).`,
          data: buildDocumentSummary(session.doc, {
            sessionId: session.id,
            undoCount: session.undoStack.length,
            redoCount: session.redoStack.length,
          }),
        });
      }

      case 'cad_open': {
        const opened = await openDocumentFromInputs(args, hostIO);
        const session = sessionMgr.setSessionDocument(sessionId, opened.doc, {
          recordUndo: true,
          resetLispEnv: true,
          lastSavedPath: opened.sourcePath ?? '',
        });
        const warningNote = opened.warnings.length > 0 ? ` [Warnings: ${opened.warnings.join(' | ')}]` : '';
        return await notifyIfMutated({
          ok: true,
          mutated: true,
          summary: `Opened ${opened.format} drawing "${session.doc.name}" (${session.doc.entities.length} entities, ${session.doc.layers.length} layers).${warningNote}`,
          data: {
            format: opened.format,
            ...(opened.sourcePath ? { path: opened.sourcePath } : {}),
            ...(opened.warnings.length > 0 ? { warnings: opened.warnings } : {}),
            summary: buildDocumentSummary(session.doc, {
              sessionId: session.id,
              undoCount: session.undoStack.length,
              redoCount: session.redoStack.length,
              lastSavedPath: session.lastSavedPath,
            }),
          },
        });
      }

      case 'cad_save_or_export': {
        const session = sessionMgr.getExistingSession(sessionId);
        if (!session) {
          return { ok: false, summary: `Session "${sessionId}" not found.`, error: `Session "${sessionId}" does not exist.` };
        }
        const format = typeof args.format === 'string' ? args.format.trim().toLowerCase() : '';
        if (!['f2d', 'dxf', 'dwg', 'svg', 'pdf'].includes(format)) {
          return { ok: false, summary: 'Invalid format.', error: 'format must be one of f2d, dxf, dwg, svg, pdf.' };
        }
        const outPath = typeof args.path === 'string' && args.path.trim() ? args.path.trim() : undefined;
        if (outPath) {
          assertOutputExtensionMatchesFormat(outPath, format);
        }
        const returnInline = args.returnInline === true || !outPath;
        // bank-f-054: never ask; keep writing the whole drawing and say that a laser would cut the nested parts twice.
        // A PDF can go to a laser as well (bank-f-054 rest); only .f2d, which keeps the nest, never warns.
        const nestWarning = format !== 'f2d' && inspectNestExport(session.doc).doubled
          ? NEST_EXPORT_AGENT_WARNING : '';
        // billede-i-dxf-01: a DXF links each picture to its picture file (never inside the DXF, never a frame); a DWG
        // leaves pictures out. Said, so the agent can send the picture files along or pick DXF.
        const pictures = format === 'dxf' || format === 'dwg' ? imagesInDrawing(session.doc) : null;
        const imageWarning = !pictures?.count ? ''
          : format === 'dxf'
            ? `The DXF links ${pictures.linkedCount} image(s) to their picture files (${pictures.linked.join(', ')}), which are not written: keep them next to the DXF.` +
              (pictures.lostCount ? ` ${pictures.lostCount} image(s) without PNG, JPEG, GIF or BMP data are left out.` : '')
            : `${pictures.count} image(s) are left out of the DWG (${pictures.names.join(', ')}); export DXF to keep them as images.`;
        const withNestWarning = (summary: string) => [summary, nestWarning, imageWarning].filter(Boolean).join(' ');

        if (format === 'f2d' || format === 'dxf' || format === 'svg') {
          let text: string;
          if (format === 'f2d') {
            text = serializeProject(session.doc);
          } else if (format === 'dxf') {
            text = writeDxf(session.doc, { xrefsAsBlocks: true });
          } else {
            text = exportDocumentToSvg(session.doc, {
              theme: args.theme === 'dark' ? 'dark' : 'light',
              monochrome: args.monochrome === true,
              background: true,
            });
          }

          let savedPath: string | undefined;
          let bytesWritten = new TextEncoder().encode(text).length;
          if (outPath) {
            if (!hostIO?.writeTextFile) {
              return {
                ok: false,
                summary: 'Workspace file writing is unavailable.',
                error: 'Workspace file writing is disabled in this environment. Omit "path" to receive inline output.',
              };
            }
            const written = await hostIO.writeTextFile(outPath, text, { overwrite: args.overwrite === true });
            savedPath = written.resolvedPath;
            bytesWritten = written.bytesWritten;
            if (format === 'f2d') session.lastSavedPath = savedPath;
          }

          return {
            ok: true,
            mutated: false,
            summary: withNestWarning(savedPath
              ? `Exported ${format.toUpperCase()} (${bytesWritten} bytes) to "${savedPath}".`
              : `Exported ${format.toUpperCase()} inline (${bytesWritten} bytes).`),
            data: {
              format,
              bytes: bytesWritten,
              ...(nestWarning || imageWarning ? { warnings: [nestWarning, imageWarning].filter(Boolean) } : {}),
              ...(savedPath ? { path: savedPath } : {}),
              ...(returnInline ? { content: text, encoding: 'utf8' } : {}),
            },
          };
        }

        let bytes: Uint8Array;
        let cjkWarning: string | undefined;
        if (format === 'dwg') {
          bytes = dwgCodec.writeDwg(session.doc);
        } else {
          let layout = paperLayoutsForPublishing(session.doc)[0];
          if (args.layoutId !== undefined) {
            if (typeof args.layoutId !== 'string' || !args.layoutId.trim()) {
              throw new Error('layoutId must be a non-empty string.');
            }
            const found = session.doc.layouts.find((l) => l.id === args.layoutId);
            if (!found) {
              throw new Error(`Layout "${args.layoutId}" does not exist in drawing.`);
            }
            layout = found;
          }
          const effectiveLayout =
            args.monochrome !== undefined ? { ...layout, monochrome: args.monochrome === true } : layout;
          // Chinese/Japanese/Korean text: load the bundled font first so its glyphs are embedded.
          const cjk = await checkPdfCjkText([session.doc]);
          if (!cjk.ok) {
            cjkWarning = cjk.fontUnavailable
              ? `The font for Chinese, Japanese and Korean could not be loaded; ${cjk.texts.length} text(s) are only readable where such fonts are installed.`
              : `${cjk.texts.length} text(s) contain characters the PDF font does not include: ${cjk.texts.flatMap((t) => t.missing).slice(0, 40).join(' ')}.`;
          }
          bytes = exportDocumentToPdf(session.doc, effectiveLayout);
        }

        let savedPath: string | undefined;
        let bytesWritten = bytes.length;
        if (outPath) {
          if (!hostIO?.writeBinaryFile) {
            return {
              ok: false,
              summary: 'Workspace file writing is unavailable.',
              error: 'Workspace file writing is disabled in this environment. Omit "path" to receive inline base64 output.',
            };
          }
          const written = await hostIO.writeBinaryFile(outPath, bytes, { overwrite: args.overwrite === true });
          savedPath = written.resolvedPath;
          bytesWritten = written.bytesWritten;
        }

        return {
          ok: true,
          mutated: false,
          summary: withNestWarning(savedPath
            ? `Exported ${format.toUpperCase()} (${bytesWritten} bytes) to "${savedPath}".`
            : `Exported ${format.toUpperCase()} inline as base64 (${bytesWritten} bytes).`),
          data: {
            format,
            bytes: bytesWritten,
            ...(nestWarning || cjkWarning || imageWarning ? { warnings: [nestWarning, cjkWarning, imageWarning].filter((w): w is string => Boolean(w)) } : {}),
            ...(savedPath ? { path: savedPath } : {}),
            ...(returnInline ? { content: bytesToBase64(bytes), encoding: 'base64' } : {}),
          },
        };
      }

      case 'cad_undo_redo': {
        const session = sessionMgr.getExistingSession(sessionId);
        if (!session) {
          return { ok: false, summary: `Session "${sessionId}" not found.`, error: `Session "${sessionId}" does not exist.` };
        }
        const action = args.action === 'redo' ? 'redo' : args.action === 'undo' ? 'undo' : null;
        if (!action) {
          return { ok: false, summary: 'Invalid action.', error: 'action must be "undo" or "redo".' };
        }
        let steps = 1;
        if (args.steps !== undefined) {
          if (typeof args.steps !== 'number' || !Number.isInteger(args.steps) || args.steps < 1 || args.steps > 50) {
            throw new Error('steps must be an integer between 1 and 50.');
          }
          steps = args.steps;
        }
        const res = action === 'undo' ? sessionMgr.undo(sessionId, steps) : sessionMgr.redo(sessionId, steps);
        return await notifyIfMutated({
          ok: true,
          mutated: res.applied > 0,
          summary:
            res.applied > 0
              ? `${action === 'undo' ? 'Undid' : 'Redid'} ${res.applied} step(s). Entities: ${res.doc.entities.length}.`
              : `Nothing to ${action}.`,
          data: {
            action,
            applied: res.applied,
            entityCount: res.doc.entities.length,
            undoRemaining: res.undoRemaining,
            redoRemaining: res.redoRemaining,
          },
        });
      }

      case 'cad_run_script': {
        if (typeof args.script !== 'string' || !args.script.trim()) {
          return { ok: false, summary: 'Empty script.', error: 'script must be a non-empty string.' };
        }
        if (args.script.length > 256 * 1024) {
          return { ok: false, summary: 'Script too large.', error: 'Script exceeds 256 KiB safety limit.' };
        }
        // Validate and execute BEFORE creating a new named session so failed calls NEVER evict live sessions!
        const existingSession = sessionMgr.getExistingSession(sessionId);
        const baseDoc = existingSession ? existingSession.doc : createBlankDocument('Drawing1', 'mm');
        const baseLispEnv = existingSession ? existingSession.lispEnv : new Map<string, unknown>();
        const beforeCount = baseDoc.entities.length;
        const beforeIds = new Set(baseDoc.entities.map((e) => e.id));

        const selected = args.useSelection === true && sessionId === 'default' ? hostIO?.getUiContext?.()?.selectedIds : undefined;
        if (args.useSelection === true && !selected?.length) throw new Error('Select objects in the drawing first.');
        const res = runCadScript(args.script, args.preview === true ? structuredClone(baseDoc) : baseDoc, undefined,
          args.preview === true ? structuredClone(baseLispEnv) : baseLispEnv, selected);
        if (res.requestedActions?.length) throw new Error('This command requires a host action. Use cad_save_or_export or cad_start_command. No changes were applied.');
        if (args.preview === true) return {
          ok: !res.error, summary: res.error || 'Script preview only. No changes applied.', mutated: false, error: res.error,
          data: { commandsExecuted: res.commandsExecuted, logs: res.logs.slice(-25), entityCountAfter: res.doc.entities.length },
        };
        if (res.error) {
          return {
            ok: false,
            mutated: false,
            summary: `CAD script failed: ${res.error}`,
            error: res.error,
            data: {
              commandsExecuted: res.commandsExecuted,
              logs: res.logs.slice(-25),
            },
          };
        }

        const changed = res.doc !== baseDoc;
        if (changed) {
          sessionMgr.setSessionDocument(sessionId, res.doc, {
            recordUndo: true,
            lispEnv: res.lispEnv ?? baseLispEnv,
          });
        } else if (existingSession && res.lispEnv) {
          existingSession.lispEnv = new Map(res.lispEnv);
        } else if (!existingSession && res.lispEnv && res.lispEnv.size > 0) {
          sessionMgr.setSessionDocument(sessionId, baseDoc, {
            recordUndo: false,
            lispEnv: res.lispEnv,
          });
        }

        const addedIds = res.doc.entities.filter((e) => !beforeIds.has(e.id)).map((e) => e.id);
        return await notifyIfMutated({
          ok: true,
          mutated: changed,
          summary: `Executed ${res.commandsExecuted} CAD command(s); entities ${beforeCount} -> ${res.doc.entities.length} (+${addedIds.length} new).`,
          data: {
            commandsExecuted: res.commandsExecuted,
            entityCountBefore: beforeCount,
            entityCountAfter: res.doc.entities.length,
            addedIds: addedIds.slice(0, 100),
            logs: res.logs.slice(-30),
            ...(res.registeredCommands ? { registeredCommands: res.registeredCommands } : {}),
          },
        });
      }

      case 'cad_run_lisp': {
        if (typeof args.code !== 'string' || !args.code.trim()) {
          return { ok: false, summary: 'Empty CAD LISP code.', error: 'code must be a non-empty string.' };
        }
        if (args.code.length > 256 * 1024) {
          return { ok: false, summary: 'Code too large.', error: 'CAD LISP code exceeds 256 KiB safety limit.' };
        }
        // Validate and execute BEFORE creating a new named session so syntax/runtime errors NEVER evict live sessions!
        const existingSession = sessionMgr.getExistingSession(sessionId);
        const baseDoc = existingSession ? existingSession.doc : createBlankDocument('Drawing1', 'mm');
        const baseLispEnv = existingSession ? existingSession.lispEnv : new Map<string, unknown>();
        const beforeCount = baseDoc.entities.length;
        const beforeIds = new Set(baseDoc.entities.map((e) => e.id));

        const res = runCadLisp(args.code, baseDoc, baseLispEnv);
        if (res.error) {
          return {
            ok: false,
            mutated: false,
            summary: `CAD LISP error: ${res.error}`,
            error: res.error,
            data: { logs: res.output.slice(-25) },
          };
        }

        const changed = res.doc !== baseDoc;
        if (changed) {
          sessionMgr.setSessionDocument(sessionId, res.doc, {
            recordUndo: true,
            lispEnv: res.env,
          });
        } else if (existingSession) {
          existingSession.lispEnv = new Map(res.env);
        } else if (res.env.size > 0) {
          sessionMgr.setSessionDocument(sessionId, baseDoc, {
            recordUndo: false,
            lispEnv: res.env,
          });
        }

        const addedIds = res.doc.entities.filter((e) => !beforeIds.has(e.id)).map((e) => e.id);
        return await notifyIfMutated({
          ok: true,
          mutated: changed,
          summary: `CAD LISP returned ${res.formattedValue}; entities ${beforeCount} -> ${res.doc.entities.length}.`,
          data: {
            result: res.formattedValue,
            entityCountBefore: beforeCount,
            entityCountAfter: res.doc.entities.length,
            addedIds: addedIds.slice(0, 100),
            logs: res.output.slice(-30),
            ...(res.registeredCommands.length > 0 ? { registeredCommands: res.registeredCommands } : {}),
          },
        });
      }

      case 'cad_add_entities': {
        if (!Array.isArray(args.entities) || args.entities.length === 0) {
          return { ok: false, summary: 'No entities supplied.', error: 'entities must be a non-empty array.' };
        }
        if (args.entities.length > 500) {
          return { ok: false, summary: 'Too many entities in one batch.', error: 'Maximum 500 entities per cad_add_entities call.' };
        }
        // Validate every entity BEFORE creating a new named session so invalid input NEVER evicts live sessions!
        const existingSession = sessionMgr.getExistingSession(sessionId);
        const baseDoc = existingSession ? existingSession.doc : createBlankDocument('Drawing1', 'mm');
        const autoCreateLayers = args.autoCreateLayers === true;
        const pendingLayers = new Map<string, Layer>();
        const built: CadEntity[] = [];

        const append = (spec: unknown, i: number) => {
          if (built.length >= 500) throw new Error('Maximum 500 entities including expanded paths.');
          built.push(buildEntityFromSpec(spec, baseDoc, pendingLayers, autoCreateLayers, i));
        };
        for (const [i, spec] of args.entities.entries()) {
          if (!isPlainObject(spec) || (spec.type !== 'paths' && spec.type !== 'truss' && spec.type !== 'facades')) {
            append(spec, i);
            continue;
          }
          const { mirrorX, repeat, layer, color, linetype, ltscale, lineweight, transparency } = spec;
          // Procedural geometry parameters (especially facade width) are not stroke properties.
          const props = { layer, color, linetype, ltscale, lineweight, transparency };
          const paths = spec.type === 'paths' ? spec.paths : elevationPaths(spec, i);
          if (!Array.isArray(paths) || !paths.length || paths.length > 500) {
            throw new Error(`entities[${i}].paths requires 1–500 strokes.`);
          }
          if (mirrorX !== undefined && !isFiniteCoord(mirrorX)) throw new Error(`entities[${i}].mirrorX must be a finite X coordinate.`);
          if (repeat !== undefined && !isPlainObject(repeat)) throw new Error(`entities[${i}].repeat requires count and a displacement.`);
          const { count, dx = 0, dy = 0 } = repeat ?? { count: 1 };
          if (typeof count !== 'number' || !Number.isInteger(count) || count < 1 || count > 500 ||
              !isFiniteCoord(dx) || !isFiniteCoord(dy) || (count > 1 && dx === 0 && dy === 0)) {
            throw new Error(`entities[${i}].repeat needs a count from 1 to 500 and a nonzero step for copies.`);
          }
          if (built.length + paths.length * count * (mirrorX === undefined ? 1 : 2) > 500) {
            throw new Error('Maximum 500 entities including repeated and mirrored paths.');
          }
          for (const [j, coords] of paths.entries()) {
            if (!Array.isArray(coords) || coords.length < 4 || coords.length > 2000 ||
                coords.length % 2 || !coords.every(isFiniteCoord)) {
              throw new Error(`entities[${i}].paths[${j}] requires 2–1000 finite x,y pairs.`);
            }
            for (let n = 0; n < count; n++) {
              const vertices: Point2D[] = [];
              for (let k = 0; k < coords.length; k += 2) vertices.push({ x: coords[k] + n * dx, y: coords[k + 1] + n * dy });
              const stroke = (points: Point2D[]) => {
                const last = points[points.length - 1];
                if (points.length === 2) {
                  append({ ...props, type: 'line', p1: points[0], p2: last }, i);
                } else {
                  const closed = points[0].x === last.x && points[0].y === last.y;
                  append({ ...props, type: 'polyline', vertices: closed ? points.slice(0, -1) : points, closed }, i);
                }
              };
              stroke(vertices);
              if (mirrorX !== undefined && vertices.some(p => p.x !== mirrorX)) {
                stroke(vertices.map(p => ({ x: 2 * mirrorX - p.x, y: p.y })));
              }
            }
          }
        }

        const entities = [...baseDoc.entities, ...built];
        // Staged drawings add dimensions after the outline. Measure both batches,
        // but only scale the new annotations that use the unmodified default style.
        if (baseDoc.settings.units === 'mm' && !hostIO?.draftingProfile?.textHeight &&
            built.some(e => e.type === 'dimension')) {
          const ds = baseDoc.dimStyle;
          const defaults = createDefaultDimStyle('mm');
          if (ds.name === defaults.name && ds.textHeight === defaults.textHeight && ds.scale === defaults.scale &&
              ds.arrowSize === defaults.arrowSize) {
            let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
            for (const e of entities) {
              if (e.type === 'dimension' || e.type === 'text' || e.type === 'mtext') continue;
              const bb = entityBBox(e, baseDoc);
              if (!isBBoxValid(bb)) continue;
              minX = Math.min(minX, bb.minX); maxX = Math.max(maxX, bb.maxX);
              minY = Math.min(minY, bb.minY); maxY = Math.max(maxY, bb.maxY);
              if (Math.max(maxX - minX, maxY - minY) >= ds.textHeight * 10) break;
            }
            const span = Math.max(maxX - minX, maxY - minY);
            if (span > 0 && ds.textHeight > span / 10) {
              const scale = fitTextHeight(span) / ds.textHeight;
              for (const e of built) {
                if (e.type === 'dimension' && !e.styleName) e.dimScale = scale;
              }
            }
          }
        }
        const nextDoc: CadDocument = {
          ...baseDoc,
          layers: pendingLayers.size > 0 ? [...baseDoc.layers, ...pendingLayers.values()] : baseDoc.layers,
          entities,
        };
        sessionMgr.setSessionDocument(sessionId, nextDoc, { recordUndo: true });
        // maal-paa-valgt-lag-01: say where dimensions and leaders went, as the commands' history does.
        const dimLayers = [...new Set(built.filter((e) => e.type === 'dimension' || e.type === 'leader').map((e) => e.layer))];
        const dimLayerText = dimLayers.length
          ? ` Dimensions on layer ${dimLayers.map((l) => `"${l}"`).join(', ')} (current layer: "${baseDoc.currentLayer}").`
          : '';

        return await notifyIfMutated({
          ok: true,
          mutated: true,
          summary: `Added ${built.length} 2D entit${built.length === 1 ? 'y' : 'ies'}${pendingLayers.size > 0 ? ` (auto-created ${pendingLayers.size} layer(s))` : ''}. Total: ${nextDoc.entities.length}.${dimLayerText}`,
          data: {
            addedCount: built.length,
            addedIds: built.map((e) => e.id),
            ...(dimLayers.length ? { dimensionLayers: dimLayers, currentLayer: baseDoc.currentLayer } : {}),
            ...(pendingLayers.size > 0 ? { createdLayers: Array.from(pendingLayers.keys()) } : {}),
            totalEntities: nextDoc.entities.length,
          },
        });
      }

      case 'cad_modify_entities': {
        if (!Array.isArray(args.ids) || args.ids.length === 0) {
          return { ok: false, summary: 'No entity IDs supplied.', error: 'ids must be a non-empty array of entity IDs.' };
        }
        const ids = args.ids.filter((x): x is string => typeof x === 'string' && x.length > 0);
        const action = typeof args.action === 'string' ? args.action.trim().toLowerCase() : '';
        const session = sessionMgr.getExistingSession(sessionId);
        if (!session) {
          return { ok: false, summary: `Session "${sessionId}" not found.`, error: `Session "${sessionId}" does not exist.` };
        }
        const doc = session.doc;
        const idSet = new Set(ids);

        const copyMode = args.copy === true;
        if (copyMode && (action === 'delete' || action === 'explode' || action === 'set_properties')) {
          throw new Error(`copy=true is not supported for action "${action}".`);
        }

        const found: CadEntity[] = [];
        const missingIds: string[] = [];
        const skippedLockedIds: string[] = [];
        for (const id of idSet) {
          const ent = doc.entities.find((e) => e.id === id);
          if (!ent) {
            missingIds.push(id);
          } else if (isEntityLocked(ent, doc)) {
            skippedLockedIds.push(id);
          } else {
            found.push(ent);
          }
        }
        if (found.length === 0) {
          return {
            ok: false,
            mutated: false,
            summary: 'No modifiable entities matched the given IDs.',
            // The same words as the app and scripts (laast-lag-besked-01), with the ids for the agent.
            error:
              skippedLockedIds.length > 0
                ? `${lockedRefusalLine(undefined, splitLocked(doc, new Set(skippedLockedIds)))} (${skippedLockedIds.join(', ')})`
                : `None of the given IDs exist in the drawing (${missingIds.slice(0, 10).join(', ')}).`,
          };
        }

        const modifiableSet = new Set(found.map((e) => e.id));
        const createdIds: string[] = [];
        const modifiedIds: string[] = [];
        const deletedIds: string[] = [];
        let nextEntities = doc.entities;
        let copyOp: CopyTransform | undefined;

        switch (action) {
          case 'move': {
            if (!isFiniteCoord(args.dx) || !isFiniteCoord(args.dy)) {
              throw new Error('move requires finite numeric dx and dy.');
            }
            const dx = args.dx;
            const dy = args.dy;
            if (copyMode) {
              copyOp = { action, ids: modifiableSet, dx, dy };
            } else if (dx === 0 && dy === 0) {
              nextEntities = doc.entities;
            } else {
              nextEntities = doc.entities.map((e) => {
                if (!modifiableSet.has(e.id)) return e;
                const moved = translateEntity(e, dx, dy);
                assertEntityCoordsWithinBounds(moved, doc);
                modifiedIds.push(e.id);
                return moved;
              });
            }
            break;
          }

          case 'rotate': {
            const center = parsePoint(args.center ?? { x: 0, y: 0 }, 'center');
            if (!isFiniteCoord(args.angleDeg)) {
              throw new Error('rotate requires finite numeric angleDeg.');
            }
            const rad = args.angleDeg * DEG2RAD;
            if (copyMode) {
              copyOp = { action, center, radians: rad };
            } else if (args.angleDeg === 0) {
              nextEntities = doc.entities;
            } else {
              nextEntities = doc.entities.map((e) => {
                if (!modifiableSet.has(e.id)) return e;
                const rotated = rotateEntity(e, center, rad);
                assertEntityCoordsWithinBounds(rotated, doc);
                modifiedIds.push(e.id);
                return rotated;
              });
            }
            break;
          }

          case 'scale': {
            const center = parsePoint(args.center ?? { x: 0, y: 0 }, 'center');
            if (!isFiniteCoord(args.factor) || Math.abs(args.factor) < 1e-6) {
              throw new Error('scale requires finite non-zero numeric factor.');
            }
            const factor = args.factor;
            if (copyMode) {
              copyOp = { action, center, factor };
            } else if (factor === 1) {
              nextEntities = doc.entities;
            } else {
              nextEntities = doc.entities.map((e) => {
                if (!modifiableSet.has(e.id)) return e;
                const scaled = scaleEntity(e, center, factor);
                assertEntityCoordsWithinBounds(scaled, doc);
                modifiedIds.push(e.id);
                return scaled;
              });
            }
            break;
          }

          case 'mirror': {
            const axisP1 = parsePoint(args.axisP1, 'axisP1');
            const axisP2 = parsePoint(args.axisP2, 'axisP2');
            if (Math.hypot(axisP2.x - axisP1.x, axisP2.y - axisP1.y) < 1e-9) {
              throw new Error('mirror axisP1 and axisP2 must be distinct.');
            }
            if (copyMode) {
              copyOp = { action, p1: axisP1, p2: axisP2 };
            } else {
              nextEntities = doc.entities.map((e) => {
                if (!modifiableSet.has(e.id)) return e;
                const mirrored = mirrorEntity(e, axisP1, axisP2);
                assertEntityCoordsWithinBounds(mirrored, doc);
                modifiedIds.push(e.id);
                return mirrored;
              });
            }
            break;
          }

          case 'set_properties': {
            if (!isPlainObject(args.properties)) {
              throw new Error('set_properties requires a properties object.');
            }
            const props = args.properties;
            const propKeys = Object.keys(props);
            if (propKeys.length === 0) {
              throw new Error('set_properties requires at least one valid property key.');
            }
            for (const k of propKeys) {
              if (!ALLOWED_SET_PROPERTY_KEYS.has(k)) {
                throw new Error(`Unsupported property "${k}" in set_properties.`);
              }
            }
            let targetLayer: string | undefined;
            if (props.layer !== undefined) {
              const reqLayer = parseSafeName(props.layer, 'properties.layer');
              const foundLayer = doc.layers.find((l) => l.name.toLowerCase() === reqLayer.toLowerCase());
              if (!foundLayer) {
                throw new Error(`Target layer "${reqLayer}" does not exist.`);
              }
              if (foundLayer.locked) {
                throw new Error(`Target layer "${foundLayer.name}" is locked.`);
              }
              targetLayer = foundLayer.name;
            }
            const targetColor = props.color !== undefined ? sanitizeColor(props.color) : undefined;
            const targetLt = props.linetype !== undefined ? sanitizeLinetype(props.linetype, true) : undefined;
            const targetLw =
              props.lineweight !== undefined
                ? isEntityLineweight(props.lineweight)
                  ? props.lineweight
                  : (() => {
                      throw new Error('properties.lineweight must be -1 (BYLAYER), -2 (BYBLOCK), -3 (DEFAULT) or 0..10 mm.');
                    })()
                : undefined;
            const targetLtscale =
              props.ltscale !== undefined
                ? typeof props.ltscale === 'number' && Number.isFinite(props.ltscale) && props.ltscale > 0
                  ? props.ltscale
                  : (() => {
                      throw new Error('properties.ltscale must be > 0.');
                    })()
                : undefined;
            const targetTrans =
              props.transparency !== undefined
                ? typeof props.transparency === 'number' && Number.isFinite(props.transparency) && props.transparency >= 0 && props.transparency <= 0.9
                  ? props.transparency
                  : (() => {
                      throw new Error('properties.transparency must be 0..0.9.');
                    })()
                : undefined;
            const targetVisible = typeof props.visible === 'boolean' ? props.visible : undefined;
            const targetText = typeof props.text === 'string' ? props.text : undefined;
            const targetHeight =
              props.height !== undefined
                ? typeof props.height === 'number' && Number.isFinite(props.height) && props.height > 0
                  ? props.height
                  : (() => {
                      throw new Error('properties.height must be > 0.');
                    })()
                : undefined;

            nextEntities = doc.entities.map((e) => {
              if (!modifiableSet.has(e.id)) return e;
              const updated = cloneEntity(e);
              let changed = false;
              if (targetLayer !== undefined && updated.layer !== targetLayer) { updated.layer = targetLayer; changed = true; }
              if (targetColor !== undefined && updated.color !== targetColor) { updated.color = targetColor; changed = true; }
              if (targetLt !== undefined && updated.linetype !== targetLt) { updated.linetype = targetLt; delete updated.linetypeName; changed = true; }
              if (targetLw !== undefined && updated.lineweight !== targetLw) { updated.lineweight = targetLw; changed = true; }
              if (targetLtscale !== undefined && updated.ltscale !== targetLtscale) { updated.ltscale = targetLtscale; changed = true; }
              if (targetTrans !== undefined && updated.transparency !== targetTrans) { updated.transparency = targetTrans; changed = true; }
              if (targetVisible !== undefined && updated.visible !== targetVisible) { updated.visible = targetVisible; changed = true; }
              if (targetText !== undefined && (updated.type === 'text' || updated.type === 'mtext' || updated.type === 'leader') && updated.text !== targetText) {
                updated.text = targetText;
                changed = true;
              }
              if (targetHeight !== undefined && (updated.type === 'text' || updated.type === 'mtext') && updated.height !== targetHeight) {
                updated.height = targetHeight;
                changed = true;
              }
              if (changed) {
                modifiedIds.push(e.id);
                return updated;
              }
              return e;
            });
            break;
          }

          case 'delete': {
            nextEntities = doc.entities.filter((e) => {
              if (modifiableSet.has(e.id)) {
                deletedIds.push(e.id);
                return false;
              }
              return true;
            });
            break;
          }

          case 'explode': {
            nextEntities = [];
            for (const e of doc.entities) {
              if (!modifiableSet.has(e.id)) {
                nextEntities.push(e);
                continue;
              }
              const parts = explodeEntity(e, doc);
              if (parts && parts.length > 0) {
                deletedIds.push(e.id);
                for (const p of parts) {
                  createdIds.push(p.id);
                  nextEntities.push(p);
                }
              } else {
                nextEntities.push(e);
              }
            }
            break;
          }

          default:
            return {
              ok: false,
              summary: `Unsupported modify action "${action}".`,
              error: 'action must be move, rotate, scale, mirror, set_properties, delete, or explode.',
            };
        }

        let copiedDoc: CadDocument | undefined;
        if (copyOp) {
          const result = prepareSelectionCopy(doc, found, copyOp);
          for (const copy of result.copies) {
            assertEntityCoordsWithinBounds(copy, doc);
            createdIds.push(copy.id);
          }
          copiedDoc = result.apply(doc);
        }

        const didMutate = modifiedIds.length > 0 || createdIds.length > 0 || deletedIds.length > 0;
        if (!didMutate) {
          return {
            ok: true,
            mutated: false,
            summary: `No changes applied by "${action}" (0 entities affected).`,
            data: {
              action,
              modifiedIds,
              createdIds,
              deletedIds,
              ...(skippedLockedIds.length > 0 ? { skippedLockedIds } : {}),
              ...(missingIds.length > 0 ? { missingIds } : {}),
              totalEntities: doc.entities.length,
            },
          };
        }

        const deletedSet = new Set(deletedIds);
        let nextConstraints =
          deletedSet.size > 0 && doc.constraints
            ? doc.constraints.filter((c) => !c.entityIds.some((eid) => deletedSet.has(eid)))
            : doc.constraints;
        // ROTATE, SCALE and MIRROR of bound objects: the rules follow the edit exactly as for the user's own commands
        // (transformRules.ts), so the drawing's next re-solve does not pull the objects back (parametrik-rest-01).
        const ruleNotes: string[] = [];
        let rulesRemoved = 0;
        let rulesRescaled = 0;
        if (modifiedIds.length > 0 && (nextConstraints?.length ?? 0) > 0 && (action === 'rotate' || action === 'scale' || action === 'mirror')) {
          const moved = new Set(modifiedIds);
          const transformed: CadDocument = { ...doc, entities: nextEntities, constraints: nextConstraints };
          const adapted =
            action === 'rotate'
              ? adaptRulesToRotation(transformed, moved)
              : action === 'scale'
                ? adaptRulesToScale(transformed, moved, args.factor as number)
                : adaptRulesToMirror(transformed, new Map(modifiedIds.map((id) => [id, id])));
          nextConstraints = adapted.doc.constraints;
          rulesRemoved = adapted.removed;
          rulesRescaled = adapted.rescaled;
          if (rulesRemoved > 0) {
            ruleNotes.push(
              action === 'rotate'
                ? `${rulesRemoved} Horizontal/Vertical rule(s) no longer fit the turned objects and were removed`
                : `${rulesRemoved} rule(s) did not fit the mirrored objects and were removed`,
            );
          }
          if (rulesRescaled > 0) ruleNotes.push(`${rulesRescaled} dimension(s) on the scaled objects were multiplied by ${Number((args.factor as number).toPrecision(6))}`);
        }

        const nextDoc: CadDocument = copiedDoc ?? {
          ...doc,
          entities: nextEntities,
          ...(nextConstraints !== doc.constraints ? { constraints: nextConstraints } : {}),
        };
        sessionMgr.setSessionDocument(sessionId, nextDoc, { recordUndo: true });

        return await notifyIfMutated({
          ok: true,
          mutated: true,
          summary: `Applied "${action}"${copyMode ? ' (copy)' : ''}: modified=${modifiedIds.length}, created=${createdIds.length}, deleted=${deletedIds.length}${skippedLockedIds.length ? `, skippedLocked=${skippedLockedIds.length}` : ''}.${ruleNotes.length ? ` Rules: ${ruleNotes.join('; ')}.` : ''}${skippedLockedIds.length ? ` ${lockedSkippedLine(undefined, skippedLockedIds.length)}` : ''}`,
          data: {
            action,
            modifiedIds,
            createdIds,
            deletedIds,
            ...(rulesRemoved > 0 ? { rulesRemoved } : {}),
            ...(rulesRescaled > 0 ? { rulesRescaled } : {}),
            ...(skippedLockedIds.length > 0 ? { skippedLockedIds } : {}),
            ...(missingIds.length > 0 ? { missingIds } : {}),
            totalEntities: nextDoc.entities.length,
          },
        });
      }

      case 'cad_manage_layers_blocks': {
        // Validate action and inputs BEFORE creating a named session so bad calls NEVER evict live sessions!
        const existingSession = sessionMgr.getExistingSession(sessionId);
        const doc = existingSession ? existingSession.doc : createBlankDocument('Drawing1', 'mm');
        const action = typeof args.action === 'string' ? args.action.trim().toLowerCase() : '';

        const assertAllowedKeys = (allowed: readonly string[], actionLabel: string) => {
          const allowedSet = new Set(allowed);
          for (const k of Object.keys(args)) {
            if (!allowedSet.has(k)) {
              throw new Error(`Unsupported property "${k}" in ${actionLabel}.`);
            }
          }
        };

        switch (action) {
          case 'add_layer': {
            assertAllowedKeys(
              ['sessionId', 'action', 'layerName', 'color', 'linetype', 'lineweight', 'visible', 'frozen', 'locked', 'printable', 'description'],
              'add_layer',
            );
            const name = parseSafeName(args.layerName, 'layerName');
            if (doc.layers.some((l) => l.name.toLowerCase() === name.toLowerCase())) {
              throw new Error(`Layer "${name}" already exists.`);
            }
            if (args.visible !== undefined && typeof args.visible !== 'boolean') {
              throw new Error('visible must be a boolean.');
            }
            if (args.frozen !== undefined && typeof args.frozen !== 'boolean') {
              throw new Error('frozen must be a boolean.');
            }
            if (args.locked !== undefined && typeof args.locked !== 'boolean') {
              throw new Error('locked must be a boolean.');
            }
            if (args.printable !== undefined && typeof args.printable !== 'boolean') {
              throw new Error('printable must be a boolean.');
            }
            if (args.description !== undefined && typeof args.description !== 'string') {
              throw new Error('description must be a string.');
            }
            let lineweight = 0.25;
            if (args.lineweight !== undefined) {
              if (
                typeof args.lineweight !== 'number' ||
                !Number.isFinite(args.lineweight) ||
                args.lineweight < 0 ||
                args.lineweight > 10
              ) {
                throw new Error('lineweight must be a finite number in 0..10.');
              }
              lineweight = args.lineweight;
            }
            const layer: Layer = {
              name,
              color: sanitizeColor(args.color, '#e6edf3'),
              linetype: sanitizeLinetype(args.linetype, false, 'CONTINUOUS') as Exclude<LinetypeName, 'BYLAYER'>,
              lineweight,
              visible: args.visible !== undefined ? (args.visible as boolean) : true,
              frozen: args.frozen === true,
              locked: args.locked === true,
              printable: args.printable !== undefined ? (args.printable as boolean) : true,
              ...(typeof args.description === 'string' ? { description: args.description.slice(0, 200) } : {}),
            };
            const nextDoc: CadDocument = { ...doc, layers: [...doc.layers, layer] };
            sessionMgr.setSessionDocument(sessionId, nextDoc, { recordUndo: true });
            return await notifyIfMutated({
              ok: true,
              mutated: true,
              summary: `Added layer "${name}" (${layer.color}, ${layer.linetype}). Current layer stays "${doc.currentLayer}"; use set_current_layer to draw on it.`,
              data: { layer },
            });
          }

          case 'update_layer': {
            const allowedLayerUpdateKeys = new Set([
              'sessionId',
              'action',
              'layerName',
              'color',
              'linetype',
              'lineweight',
              'visible',
              'frozen',
              'locked',
              'printable',
              'description',
            ]);
            for (const k of Object.keys(args)) {
              if (!allowedLayerUpdateKeys.has(k)) {
                throw new Error(`Unsupported property "${k}" in update_layer.`);
              }
            }
            const name = parseSafeName(args.layerName, 'layerName');
            const idx = doc.layers.findIndex((l) => l.name.toLowerCase() === name.toLowerCase());
            if (idx < 0) throw new Error(`Layer "${name}" does not exist.`);
            if (args.lineweight !== undefined) {
              if (
                typeof args.lineweight !== 'number' ||
                !Number.isFinite(args.lineweight) ||
                args.lineweight < 0 ||
                args.lineweight > 10
              ) {
                throw new Error('lineweight must be a finite number in 0..10.');
              }
            }
            if (args.visible !== undefined && typeof args.visible !== 'boolean') {
              throw new Error('visible must be a boolean.');
            }
            if (args.frozen !== undefined && typeof args.frozen !== 'boolean') {
              throw new Error('frozen must be a boolean.');
            }
            if (args.locked !== undefined && typeof args.locked !== 'boolean') {
              throw new Error('locked must be a boolean.');
            }
            if (args.printable !== undefined && typeof args.printable !== 'boolean') {
              throw new Error('printable must be a boolean.');
            }
            if (args.description !== undefined && typeof args.description !== 'string') {
              throw new Error('description must be a string.');
            }
            const hasUpdatableField =
              args.color !== undefined ||
              args.linetype !== undefined ||
              args.lineweight !== undefined ||
              args.visible !== undefined ||
              args.frozen !== undefined ||
              args.locked !== undefined ||
              args.printable !== undefined ||
              args.description !== undefined;
            if (!hasUpdatableField) {
              return {
                ok: true,
                mutated: false,
                summary: `No changes supplied for layer "${doc.layers[idx].name}".`,
                data: { layer: doc.layers[idx] },
              };
            }
            const cur = doc.layers[idx];
            const updated: Layer = {
              ...cur,
              ...(args.color !== undefined ? { color: sanitizeColor(args.color, cur.color) } : {}),
              ...(args.linetype !== undefined
                ? { linetype: sanitizeLinetype(args.linetype, false, cur.linetype) as Exclude<LinetypeName, 'BYLAYER'> }
                : {}),
              ...(args.lineweight !== undefined ? { lineweight: args.lineweight as number } : {}),
              ...(args.visible !== undefined ? { visible: args.visible as boolean } : {}),
              ...(args.frozen !== undefined ? { frozen: args.frozen as boolean } : {}),
              ...(args.locked !== undefined ? { locked: args.locked as boolean } : {}),
              ...(args.printable !== undefined ? { printable: args.printable as boolean } : {}),
              ...(args.description !== undefined ? { description: (args.description as string).slice(0, 200) } : {}),
            };
            if (JSON.stringify(updated) === JSON.stringify(cur)) {
              return {
                ok: true,
                mutated: false,
                summary: `Layer "${cur.name}" is already up to date.`,
                data: { layer: cur },
              };
            }
            const nextLayers = [...doc.layers];
            nextLayers[idx] = updated;
            sessionMgr.setSessionDocument(sessionId, { ...doc, layers: nextLayers }, { recordUndo: true });
            return await notifyIfMutated({
              ok: true,
              mutated: true,
              summary: `Updated layer "${cur.name}".`,
              data: { layer: updated },
            });
          }

          case 'delete_layer': {
            assertAllowedKeys(['sessionId', 'action', 'layerName'], 'delete_layer');
            const name = parseSafeName(args.layerName, 'layerName');
            if (name === '0') throw new Error('Default layer "0" cannot be deleted.');
            const targetLayer = doc.layers.find((l) => l.name.toLowerCase() === name.toLowerCase());
            if (!targetLayer) throw new Error(`Layer "${name}" does not exist.`);
            const refs = collectDocumentReferences(doc);
            if (refs.usedLayersLower.has(targetLayer.name.toLowerCase())) {
              throw new Error(
                `Layer "${targetLayer.name}" is still referenced by entities, blocks, layouts, or traces. Move or delete referencing geometry first.`,
              );
            }
            const nextLayers = doc.layers.filter((l) => l.name !== targetLayer.name);
            const nextCurrent = doc.currentLayer.toLowerCase() === targetLayer.name.toLowerCase() ? '0' : doc.currentLayer;
            sessionMgr.setSessionDocument(
              sessionId,
              { ...doc, layers: nextLayers, currentLayer: nextCurrent },
              { recordUndo: true },
            );
            return await notifyIfMutated({
              ok: true,
              mutated: true,
              summary: `Deleted unused layer "${targetLayer.name}".`,
              data: { deletedLayer: targetLayer.name, currentLayer: nextCurrent },
            });
          }

          case 'set_current_layer': {
            assertAllowedKeys(['sessionId', 'action', 'layerName'], 'set_current_layer');
            const name = parseSafeName(args.layerName, 'layerName');
            const targetLayer = doc.layers.find((l) => l.name.toLowerCase() === name.toLowerCase());
            if (!targetLayer) throw new Error(`Layer "${name}" does not exist.`);
            if (doc.currentLayer === targetLayer.name) {
              return {
                ok: true,
                mutated: false,
                summary: `Current layer is already "${targetLayer.name}".`,
                data: { currentLayer: targetLayer.name },
              };
            }
            // Same as -LAYER Set: a frozen layer is thawed, or new objects would be invisible.
            sessionMgr.setSessionDocument(sessionId, layerMakeCurrent(doc, targetLayer.name), { recordUndo: true });
            return await notifyIfMutated({
              ok: true,
              mutated: true,
              summary: `Set current layer to "${targetLayer.name}".`,
              data: { currentLayer: targetLayer.name },
            });
          }

          case 'create_block': {
            assertAllowedKeys(
              ['sessionId', 'action', 'blockName', 'basePoint', 'entityIds', 'overwrite', 'removeOriginals', 'description'],
              'create_block',
            );
            const blockName = parseSafeName(args.blockName, 'blockName');
            const basePoint = parsePoint(args.basePoint ?? { x: 0, y: 0 }, 'basePoint');
            if (!Array.isArray(args.entityIds) || args.entityIds.length === 0) {
              throw new Error('create_block requires a non-empty entityIds array.');
            }
            const existingKey = Object.keys(doc.blocks).find((k) => k.toLowerCase() === blockName.toLowerCase());
            if (existingKey && args.overwrite !== true) {
              throw new Error(
                `Block "${existingKey}" already exists. Pass overwrite=true to redefine it explicitly.`,
              );
            }
            const idSet = new Set(args.entityIds.filter((x): x is string => typeof x === 'string'));
            const picked = doc.entities.filter((e) => idSet.has(e.id));
            if (picked.length === 0) {
              throw new Error('No matching entities found for create_block.');
            }
            // Locked-layer protection when removing originals!
            if (args.removeOriginals === true) {
              const lockedSrc = picked.filter((e) => isEntityLocked(e, doc));
              if (lockedSrc.length > 0) {
                throw new Error(
                  `Cannot remove original entities on locked layer(s): ${lockedSrc.map((e) => e.id).join(', ')}.`,
                );
              }
              const curLayerObj = doc.layers.find((l) => l.name.toLowerCase() === doc.currentLayer.toLowerCase());
              if (curLayerObj?.locked) {
                throw new Error(`Current layer "${curLayerObj.name}" is locked; cannot insert replacement block.`);
              }
            }
            // Full transitive DFS cycle check (prevents direct AND indirect A -> B -> A cycles!)
            const canonicalName = existingKey ?? blockName;
            if (wouldCreateBlockCycle(doc.blocks, canonicalName, picked)) {
              throw new Error(`Block "${canonicalName}" cannot create a circular block reference.`);
            }

            if (picked.some(e => e.isoLinkId)) throw new Error(isoLinkText('blockNeedsBreak'));
            const blockEntities = cloneEntitySetWithRemap(picked, e => cloneEntity(e));
            const blk: BlockDefinition = {
              name: canonicalName,
              basePoint,
              entities: blockEntities,
              ...(typeof args.description === 'string' ? { description: args.description.slice(0, 200) } : {}),
            };
            const nextBlocks = { ...doc.blocks, [canonicalName]: blk };
            let nextEntities = doc.entities;
            let insertId: string | undefined;
            if (args.removeOriginals === true) {
              const ins: CadEntity = {
                ...makeBaseProps(doc),
                id: createId(),
                type: 'insert',
                blockName: canonicalName,
                position: basePoint,
                scaleX: 1,
                scaleY: 1,
                rotation: 0,
              };
              insertId = ins.id;
              nextEntities = [...doc.entities.filter((e) => !idSet.has(e.id)), ins];
            }
            sessionMgr.setSessionDocument(
              sessionId,
              { ...doc, blocks: nextBlocks, entities: nextEntities },
              { recordUndo: true },
            );
            return await notifyIfMutated({
              ok: true,
              mutated: true,
              summary: `Created block "${canonicalName}" with ${blockEntities.length} entities${insertId ? ` and inserted ${insertId}` : ''}.`,
              data: { blockName: canonicalName, entityCount: blockEntities.length, ...(insertId ? { insertId } : {}) },
            });
          }

          case 'delete_block': {
            assertAllowedKeys(['sessionId', 'action', 'blockName'], 'delete_block');
            const blockName = parseSafeName(args.blockName, 'blockName');
            const existingKey = Object.keys(doc.blocks).find((k) => k.toLowerCase() === blockName.toLowerCase());
            if (!existingKey) {
              throw new Error(`Block "${blockName}" does not exist.`);
            }
            const refs = collectDocumentReferences(doc);
            if (refs.usedBlocksLower.has(existingKey.toLowerCase())) {
              throw new Error(
                `Block "${existingKey}" is still referenced by INSERT entities (in Model Space, Paper Space, nested blocks, or traces).`,
              );
            }
            const nextBlocks = { ...doc.blocks };
            delete nextBlocks[existingKey];
            sessionMgr.setSessionDocument(sessionId, { ...doc, blocks: nextBlocks }, { recordUndo: true });
            return await notifyIfMutated({
              ok: true,
              mutated: true,
              summary: `Deleted unused block "${existingKey}".`,
              data: { deletedBlock: existingKey },
            });
          }

          case 'purge': {
            assertAllowedKeys(['sessionId', 'action'], 'purge');
            const res = purgeDocument(doc);
            const changed = res.removedLayers.length > 0 || res.removedBlocks.length > 0;
            if (changed) {
              sessionMgr.setSessionDocument(sessionId, res.doc, { recordUndo: true });
            }
            return await notifyIfMutated({
              ok: true,
              mutated: changed,
              summary: changed
                ? `Purged ${res.removedLayers.length} layer(s) and ${res.removedBlocks.length} block(s).`
                : 'Nothing to purge: all layers and blocks are in use.',
              data: {
                removedLayers: res.removedLayers,
                removedBlocks: res.removedBlocks,
              },
            });
          }

          case 'set_units': {
            assertAllowedKeys(['sessionId', 'action', 'units'], 'set_units');
            const unitsRaw = typeof args.units === 'string' ? args.units.trim().toLowerCase() : '';
            if (!VALID_UNITS.has(unitsRaw as CadUnit)) {
              throw new Error('units must be one of mm, cm, m, in, ft.');
            }
            if (doc.settings.units === unitsRaw) {
              return {
                ok: true,
                mutated: false,
                summary: `Drawing units are already "${unitsRaw}".`,
                data: { units: unitsRaw },
              };
            }
            const nextDoc: CadDocument = {
              ...doc,
              settings: { ...doc.settings, units: unitsRaw as CadUnit },
            };
            sessionMgr.setSessionDocument(sessionId, nextDoc, { recordUndo: true });
            return await notifyIfMutated({
              ok: true,
              mutated: true,
              summary: `Set drawing units to "${unitsRaw}".`,
              data: { units: unitsRaw },
            });
          }

          case 'update_dimstyle': {
            assertAllowedKeys(['sessionId', 'action', 'dimStyle'], 'update_dimstyle');
            if (!isPlainObject(args.dimStyle)) {
              throw new Error('update_dimstyle requires a dimStyle object.');
            }
            const ds = args.dimStyle;
            const allowedDimKeys = new Set([
              'textHeight',
              'arrowSize',
              'extOffset',
              'extExtend',
              'precision',
              'unitSuffix',
              'scale',
              'tickStyle',
            ]);
            const dsKeys = Object.keys(ds);
            if (dsKeys.length === 0) {
              return {
                ok: true,
                mutated: false,
                summary: `No changes supplied for dimension style "${doc.dimStyle.name}".`,
                data: { dimStyle: doc.dimStyle },
              };
            }
            for (const k of dsKeys) {
              if (!allowedDimKeys.has(k)) {
                throw new Error(`Unsupported dimStyle property "${k}".`);
              }
            }
            const nextDimStyle = { ...doc.dimStyle };
            if (ds.textHeight !== undefined) {
              if (!isFiniteCoord(ds.textHeight) || ds.textHeight <= 0) throw new Error('dimStyle.textHeight must be > 0.');
              nextDimStyle.textHeight = ds.textHeight;
            }
            if (ds.arrowSize !== undefined) {
              if (!isFiniteCoord(ds.arrowSize) || ds.arrowSize <= 0) throw new Error('dimStyle.arrowSize must be > 0.');
              nextDimStyle.arrowSize = ds.arrowSize;
            }
            if (ds.extOffset !== undefined) {
              if (!isFiniteCoord(ds.extOffset) || ds.extOffset < 0) throw new Error('dimStyle.extOffset must be >= 0.');
              nextDimStyle.extOffset = ds.extOffset;
            }
            if (ds.extExtend !== undefined) {
              if (!isFiniteCoord(ds.extExtend) || ds.extExtend < 0) throw new Error('dimStyle.extExtend must be >= 0.');
              nextDimStyle.extExtend = ds.extExtend;
            }
            if (ds.precision !== undefined) {
              if (typeof ds.precision !== 'number' || !Number.isInteger(ds.precision) || ds.precision < 0 || ds.precision > 8) {
                throw new Error('dimStyle.precision must be an integer between 0 and 8.');
              }
              nextDimStyle.precision = ds.precision;
            }
            if (ds.unitSuffix !== undefined) {
              if (typeof ds.unitSuffix !== 'string') throw new Error('dimStyle.unitSuffix must be a string.');
              nextDimStyle.unitSuffix = ds.unitSuffix.slice(0, 16);
            }
            if (ds.scale !== undefined) {
              if (!isFiniteCoord(ds.scale) || ds.scale <= 0) throw new Error('dimStyle.scale must be > 0.');
              nextDimStyle.scale = ds.scale;
            }
            if (ds.tickStyle !== undefined) {
              if (ds.tickStyle !== 'arrow' && ds.tickStyle !== 'archtick' && ds.tickStyle !== 'dot') {
                throw new Error('dimStyle.tickStyle must be "arrow", "archtick", or "dot".');
              }
              nextDimStyle.tickStyle = ds.tickStyle;
            }
            if (JSON.stringify(nextDimStyle) === JSON.stringify(doc.dimStyle)) {
              return {
                ok: true,
                mutated: false,
                summary: `Dimension style "${doc.dimStyle.name}" is already up to date.`,
                data: { dimStyle: doc.dimStyle },
              };
            }
            sessionMgr.setSessionDocument(sessionId, upsertDimStyle(doc, nextDimStyle, true), { recordUndo: true });
            return await notifyIfMutated({
              ok: true,
              mutated: true,
              summary: `Updated dimension style "${nextDimStyle.name}".`,
              data: { dimStyle: nextDimStyle },
            });
          }

          default:
            return {
              ok: false,
              summary: `Unsupported layer/block action "${action}".`,
              error: 'Unsupported action in cad_manage_layers_blocks.',
            };
        }
      }

      case 'cad_inspect_summary': {
        const session = sessionMgr.getExistingSession(sessionId);
        if (!session) {
          return { ok: false, summary: `Session "${sessionId}" not found.`, error: `Session "${sessionId}" does not exist.` };
        }
        const summary = buildDocumentSummary(session.doc, {
          sessionId: session.id,
          undoCount: session.undoStack.length,
          redoCount: session.redoStack.length,
          lastSavedPath: session.lastSavedPath,
        });
        return {
          ok: true,
          mutated: false,
          summary: `Drawing "${summary.name}" (${summary.units}): ${summary.entityCount} entities across ${summary.layers.length} layers, ${summary.blocks.length} blocks.`,
          data: summary,
        };
      }

      case 'cad_query_entities': {
        const session = sessionMgr.getExistingSession(sessionId);
        if (!session) {
          return { ok: false, summary: `Session "${sessionId}" not found.`, error: `Session "${sessionId}" does not exist.` };
        }
        const bb = parseBBox(args.bbox, 'bbox');
        const ids = Array.isArray(args.ids)
          ? args.ids.filter((x): x is string => typeof x === 'string')
          : undefined;
        const result = queryDocumentEntities(session.doc, {
          layer: typeof args.layer === 'string' ? args.layer : undefined,
          type: typeof args.type === 'string' ? args.type : undefined,
          ids,
          bbox: bb,
          textContains: typeof args.textContains === 'string' ? args.textContains : undefined,
          blockName: typeof args.blockName === 'string' ? args.blockName : undefined,
          includeHidden: args.includeHidden !== false,
          limit: typeof args.limit === 'number' ? args.limit : undefined,
          offset: typeof args.offset === 'number' ? args.offset : undefined,
        });
        return {
          ok: true,
          mutated: false,
          summary: `Matched ${result.totalMatched} entity(ies); returning ${result.entities.length} (offset ${result.offset}).`,
          data: result,
        };
      }

      case 'cad_measure_and_check': {
        const session = sessionMgr.getExistingSession(sessionId);
        if (!session) {
          return { ok: false, summary: `Session "${sessionId}" not found.`, error: `Session "${sessionId}" does not exist.` };
        }
        const mode = typeof args.mode === 'string' ? args.mode.trim().toLowerCase() : '';
        switch (mode) {
          case 'distance': {
            const res = measureDistance(session.doc, {
              p1: parseOptionalPoint(args.p1, 'p1'),
              p2: parseOptionalPoint(args.p2, 'p2'),
              entityId1: typeof args.entityId1 === 'string' ? args.entityId1 : undefined,
              entityId2: typeof args.entityId2 === 'string' ? args.entityId2 : undefined,
            });
            return res.ok
              ? { ok: true, mutated: false, summary: res.summary, data: res.data }
              : { ok: false, mutated: false, summary: res.error, error: res.error };
          }
          case 'area': {
            const pts = Array.isArray(args.points)
              ? args.points.map((p, i) => parsePoint(p, `points[${i}]`))
              : undefined;
            const res = measureArea(session.doc, {
              entityId: typeof args.entityId === 'string' ? args.entityId : undefined,
              points: pts,
            });
            return res.ok
              ? { ok: true, mutated: false, summary: res.summary, data: res.data }
              : { ok: false, mutated: false, summary: res.error, error: res.error };
          }
          case 'intersections': {
            if (typeof args.entityId1 !== 'string' || typeof args.entityId2 !== 'string') {
              return { ok: false, summary: 'Missing entity IDs.', error: 'intersections requires entityId1 and entityId2.' };
            }
            const res = measureIntersections(session.doc, args.entityId1, args.entityId2);
            return res.ok
              ? { ok: true, mutated: false, summary: res.summary, data: res.data }
              : { ok: false, mutated: false, summary: res.error, error: res.error };
          }
          case 'audit': {
            const res = runAuditCheck(session.doc, args.fix === true);
            if (res.mutated) {
              sessionMgr.setSessionDocument(sessionId, res.doc, { recordUndo: true });
            }
            return await notifyIfMutated({
              ok: true,
              mutated: res.mutated,
              summary: res.summary,
              data: res.data,
            });
          }
          case 'overkill': {
            const tol = typeof args.tolerance === 'number' ? args.tolerance : 1e-3;
            const res = runOverkillCheck(session.doc, tol, args.apply === true);
            if (res.mutated) {
              sessionMgr.setSessionDocument(sessionId, res.doc, { recordUndo: true });
            }
            return await notifyIfMutated({
              ok: true,
              mutated: res.mutated,
              summary: res.summary,
              data: res.data,
            });
          }
          case 'count': {
            const res = runCountCheck(session.doc);
            return { ok: true, mutated: false, summary: res.summary, data: res.data };
          }
          case 'compare': {
            let otherDoc: CadDocument | null = null;
            let otherWarnings: string[] = [];
            if (typeof args.otherSessionId === 'string' && args.otherSessionId.trim()) {
              if (!sessionMgr.hasSession(args.otherSessionId)) {
                return { ok: false, summary: 'Comparison session not found.', error: `Session "${args.otherSessionId}" does not exist.` };
              }
              otherDoc = sessionMgr.getDocument(args.otherSessionId);
            } else if (typeof args.otherPath === 'string' || typeof args.otherContent === 'string') {
              const opened = await openDocumentFromInputs(
                {
                  path: args.otherPath,
                  content: args.otherContent,
                  format: args.otherFormat,
                },
                hostIO,
              );
              otherDoc = opened.doc;
              otherWarnings = opened.warnings;
            }
            if (!otherDoc) {
              return {
                ok: false,
                summary: 'Missing comparison target.',
                error: 'compare mode requires otherSessionId, otherPath, or otherContent.',
              };
            }
            const tol = typeof args.tolerance === 'number' ? args.tolerance : 1e-6;
            const res = runCompareCheck(session.doc, otherDoc, tol);
            const warnNote = otherWarnings.length > 0 ? ` [Warnings: ${otherWarnings.join(' | ')}]` : '';
            return {
              ok: true,
              mutated: false,
              summary: `${res.summary}${warnNote}`,
              data: {
                ...(res.data ?? {}),
                ...(otherWarnings.length > 0 ? { openWarnings: otherWarnings } : {}),
              },
            };
          }
          case 'prepare_export': {
            if (args.join !== undefined && typeof args.join !== 'boolean') throw new Error('join must be a boolean.');
            const {doc, affected, ...data} = planExportCleanup(session.doc, args.join === true);
            const mutated = args.apply === true && data.changed;
            if (mutated) sessionMgr.setSessionDocument(sessionId, doc, {recordUndo: true});
            return {ok:true, mutated, data: {...data, affectedCount:affected.length},
              summary: `${mutated ? 'Applied cleanup' : 'Cleanup preview'}: ${data.before} → ${data.after} objects. ${data.remaining.length} checks need review. No file exported.`};
          }
          case 'pre_export_audit': {
            const report = runPreExportDrawingAudit(session.doc);
            return {
              ok: true,
              mutated: false,
              summary: report.summary,
              data: { passed: report.passed, findings: report.findings, summary: report.summary },
            };
          }
          case 'nl_batch': {
            const instr = typeof args.instruction === 'string' ? args.instruction.trim() : '';
            if (!instr) {
              return { ok: false, summary: 'Missing instruction.', error: 'nl_batch requires a non-empty instruction string.' };
            }
            const res = executeNaturalSelectionCommand(session.doc, instr);
            const mutated = res.applied && res.doc !== session.doc;
            if (mutated) {
              sessionMgr.setSessionDocument(sessionId, res.doc, { recordUndo: true });
            }
            return await notifyIfMutated({
              ok: true,
              mutated,
              summary: res.actionDescription,
              data: { matchedIds: res.matchedIds, applied: res.applied, auditTrail: res.auditTrail },
            });
          }
          case 'markup_assist': {
            const rawNotes = Array.isArray(args.notes) ? args.notes : [];
            const notes = rawNotes
              .filter((n): n is Record<string, unknown> => Boolean(n && typeof n === 'object'))
              .map((n, i) => {
                const pos = parsePoint(n.position ?? { x: n.x, y: n.y }, `notes[${i}].position`);
                const comment = typeof n.comment === 'string' ? n.comment : typeof n.text === 'string' ? n.text : '';
                return { x: pos.x, y: pos.y, comment };
              })
              .filter((n) => n.comment.trim().length > 0);
            if (notes.length === 0) {
              return { ok: false, summary: 'No valid markup notes provided.', error: 'markup_assist requires a non-empty notes array.' };
            }
            const res = buildMarkupAssistTrace(session.doc, notes);
            sessionMgr.setSessionDocument(sessionId, res.doc, { recordUndo: true });
            return await notifyIfMutated({
              ok: true,
              mutated: true,
              summary: `Added ${notes.length} review markup(s) to non-destructive TRACE "${res.trace.name}".`,
              data: { traceId: res.trace.id, addedEntities: res.trace.entities.length, proposals: res.proposals },
            });
          }
          default:
            return { ok: false, summary: `Unsupported mode "${mode}".`, error: 'mode must be distance, area, intersections, audit, overkill, count, compare, pre_export_audit, prepare_export, nl_batch, or markup_assist.' };
        }
      }

      case 'cad_render_preview': {
        const session = sessionMgr.getExistingSession(sessionId);
        if (!session) {
          return { ok: false, summary: `Session "${sessionId}" not found.`, error: `Session "${sessionId}" does not exist.` };
        }
        const requestedFormat = args.format === 'png' ? 'png' : 'svg';
        if (args.format !== undefined && args.format !== 'svg' && args.format !== 'png') {
          throw new Error(`Invalid preview format "${String(args.format)}". Expected "svg" or "png".`);
        }
        if (args.width !== undefined && (typeof args.width !== 'number' || !Number.isFinite(args.width))) {
          throw new Error('Preview width must be a finite number in 160..2400.');
        }
        if (args.height !== undefined && (typeof args.height !== 'number' || !Number.isFinite(args.height))) {
          throw new Error('Preview height must be a finite number in 160..2400.');
        }
        const bb = parseBBox(args.bbox, 'bbox');
        if (args.sheet === true) {
          const layout=session.doc.layouts.find(l=>l.id.startsWith(workingSheetId));
          if (!layout || requestedFormat!=='png' || typeof document==='undefined' || bb)
            throw new Error('Sheet preview requires a working drawing and full desktop PNG without bbox.');
          const canvas=document.createElement('canvas');
          canvas.width=Math.max(160,Math.min(2400,Number(args.width??1800)));
          canvas.height=Math.max(160,Math.min(2400,Number(args.height??1200)));
          const ctx=canvas.getContext('2d');
          if (!ctx) throw new Error('Working drawing preview unavailable.');
          const {renderPlotPreview}=await import('../renderer/canvasRenderer');
          renderPlotPreview(ctx,canvas.width,canvas.height,session.doc,layout);
          return {ok:true, mutated:false,summary:'Rendered the full working drawing. Inspect the sheet and table.',
            image:{mimeType:'image/png',dataBase64:canvas.toDataURL('image/png').split(',')[1],alt:'Working drawing'},
            data:{format:'png',width:canvas.width,height:canvas.height,layoutId:layout.id}};
        }
        const rendered = renderAnnotatedSvgPreview(session.doc, {
          width: args.width !== undefined ? args.width : 960,
          height: args.height !== undefined ? args.height : 640,
          theme: args.theme === 'light' ? 'light' : 'dark',
          monochrome: args.monochrome === true,
          showGrid: args.showGrid !== false,
          showAxes: args.showAxes !== false,
          showScaleBar: args.showScaleBar !== false,
          showEntityIds: args.showEntityIds === true,
          bbox: bb,
        });

        if (requestedFormat === 'png' && hostIO?.rasterizeSvgToPng) {
          const pngBytes = await hostIO.rasterizeSvgToPng(rendered.svg, rendered.width, rendered.height);
          if (pngBytes && pngBytes.length > 0) {
            return {
              ok: true,
              mutated: false,
              summary: `Rendered ${rendered.width}x${rendered.height} PNG preview (${rendered.visibleEntityCount} visible entities).`,
              image: {
                mimeType: 'image/png',
                dataBase64: bytesToBase64(pngBytes),
                alt: `Free2dCad preview of ${session.doc.name}`,
              },
              data: {
                format: 'png',
                width: rendered.width,
                height: rendered.height,
                viewBox: rendered.viewBox,
                visibleEntityCount: rendered.visibleEntityCount,
                labeledEntityCount: rendered.labeledEntityCount,
                units: rendered.units,
              },
            };
          }
        }

        return {
          ok: true,
          mutated: false,
          summary: `Rendered ${rendered.width}x${rendered.height} annotated SVG preview (${rendered.visibleEntityCount} visible entities)${requestedFormat === 'png' ? ' (PNG rasterizer unavailable, returned SVG)' : ''}.`,
          image: {
            mimeType: 'image/svg+xml',
            dataBase64: utf8ToBase64(rendered.svg),
            alt: `Free2dCad SVG preview of ${session.doc.name}`,
          },
          data: {
            format: 'svg',
            svg: rendered.svg,
            width: rendered.width,
            height: rendered.height,
            viewBox: rendered.viewBox,
            visibleEntityCount: rendered.visibleEntityCount,
            labeledEntityCount: rendered.labeledEntityCount,
            units: rendered.units,
          },
        };
      }

      case 'cad_get_ui_context': {
        const session = sessionMgr.getExistingSession(sessionId);
        if (!session) {
          return { ok: false, summary: `Session "${sessionId}" not found.`, error: `Session "${sessionId}" does not exist.` };
        }
        // Live Bridge UI context binds strictly to session "default" — NEVER mix default UI state with a named session's geometry!
        const ui = session.id === 'default' ? hostIO?.getUiContext?.() ?? null : null;
        if (!ui || !ui.connected) {
          return {
            ok: true,
            mutated: false,
            summary:
              session.id === 'default'
                ? 'No live UI window connected; returning headless session state.'
                : `Named session "${session.id}" is headless (live UI bridge binds only to session "default").`,
            data: {
              connected: false,
              documentName: session.doc.name,
              currentLayer: session.doc.currentLayer,
              activeSpace: session.doc.activeSpace,
              units: session.doc.settings.units,
              selectedIds: [],
              selectedEntities: [],
            },
          };
        }
        const selectedSet = new Set(ui.selectedIds);
        const selectedEntities = session.doc.entities
          .filter((e) => selectedSet.has(e.id))
          .slice(0, 50)
          .map((e) => summarizeEntityCompact(e, session.doc));
        const uiLabel = ui.documentName ? `"${ui.documentName}"` : '(no bound drawing tab open)';
        return {
          ok: true,
          mutated: false,
          summary: `Connected UI ${uiLabel}: ${ui.selectedIds.length} selected, active layer "${ui.currentLayer ?? session.doc.currentLayer}".`,
          data: {
            ...ui,
            ...(hostIO?.draftingProfile ? { draftingProfile: hostIO.draftingProfile } : {}),
            selectedEntities,
          },
        };
      }

      case 'cad_list_files': {
        if (!hostIO?.listDirectory) {
          return {
            ok: false,
            summary: 'File access is unavailable.',
            error: 'Listing folders is not available in this environment.',
          };
        }
        const dir = typeof args.dir === 'string' ? args.dir.trim() : '';
        if (!dir) {
          return { ok: false, summary: 'Missing folder.', error: 'dir must be a folder path, e.g. "C:\\Jobs\\Laser".' };
        }
        const wanted = parseExtensionList(args.extensions, LIST_FILE_EXTENSIONS, 'extensions');
        const listing = await hostIO.listDirectory(dir, { recursive: args.recursive === true });
        const files = listing.entries.filter((e) => !e.isDir && wanted.has(fileExtensionLower(e.name)));
        const folders = listing.entries.filter((e) => e.isDir);
        const shown = files.slice(0, 1000);
        const unreadable = listing.unreadable ?? [];
        return {
          ok: true,
          mutated: false,
          summary:
            (files.length > 0
              ? `${files.length} drawing file(s) in "${listing.path}"${args.recursive === true ? ' (incl. sub-folders)' : ''}.`
              : `No drawing files in "${listing.path}"${folders.length > 0 ? ` (${folders.length} sub-folder(s) — pass recursive=true to include them)` : ''}.`) +
            (unreadable.length > 0 ? ` ${unreadable.length} folder(s) or entries could not be read, so files in them are missing from this list.` : '') +
            linksNote(listing.skippedLinks),
          data: {
            dir: listing.path,
            fileCount: files.length,
            files: shown.map((f) => ({ path: f.path, name: f.name, size: f.size, ...(f.modifiedMs ? { modifiedMs: f.modifiedMs } : {}) })),
            ...(folders.length > 0 ? { folders: folders.slice(0, 200).map((f) => f.path) } : {}),
            ...(listing.truncated || shown.length < files.length ? { truncated: true } : {}),
            ...(unreadable.length > 0 ? { unreadable: unreadable.slice(0, 20) } : {}),
            ...(listing.skippedLinks ? { skippedLinks: listing.skippedLinks } : {}),
          },
        };
      }

      case 'cad_laser_cleanup': {
        const session = sessionMgr.getExistingSession(sessionId);
        if (!session) {
          return { ok: false, summary: `Session "${sessionId}" not found.`, error: `Session "${sessionId}" does not exist.` };
        }
        const profile = buildLaserProfileFromArgs(args);
        const exportPath = typeof args.exportPath === 'string' && args.exportPath.trim() ? args.exportPath.trim() : undefined;
        if (exportPath) {
          assertOutputExtensionMatchesFormat(exportPath, 'dxf');
          if (!hostIO?.writeTextFile) {
            return {
              ok: false,
              summary: 'File writing is unavailable.',
              error: 'Writing files is disabled in this environment. Omit "exportPath".',
            };
          }
        }
        if (session.doc.entities.length === 0) {
          return {
            ok: false,
            mutated: false,
            summary: 'The drawing is empty — open a drawing first (cad_open).',
            error: 'Nothing to clean: the drawing has no objects.',
          };
        }
        if (exportPath || args.apply !== false) {
          const error = laserCamOutputBlocker(session.doc, 'en');
          if (error) return { ok: false, mutated: false, summary: error, error };
        }
        const result = cleanDocumentForLaser(session.doc, profile);
        const warnings = result.warnings.slice(0, 20);
        if (result.kept.length === 0) {
          return {
            ok: false,
            mutated: false,
            summary:
              'Laser cleanup would remove everything — no cut geometry was recognised. Nothing was changed. Try profile "names-only", switch rules off, or name the cut layers in keepLayers.',
            error: 'No cut geometry left after cleanup.',
            data: { removedTotal: result.removedTotal, removed: summarizeLaserCounts(result.counts), warnings },
          };
        }

        let exported: { path: string; bytes: number; format: string } | undefined;
        const exportNotices: string[] = [];
        if (exportPath) {
          const out = writeLaserDxf(result, profile.output, session.doc.name);
          exportNotices.push(...out.notices);
          const written = await hostIO!.writeTextFile!(exportPath, out.text, { overwrite: args.overwrite === true });
          exported = { path: written.resolvedPath, bytes: written.bytesWritten, format: profile.output.format };
        }

        let applied = false;
        if (args.apply !== false && (result.removedTotal > 0 || result.joinedCreated.length > 0 || result.bendLines.length > 0)) {
          sessionMgr.setSessionDocument(sessionId, applyLaserCleanupToDocument(session.doc, result), { recordUndo: true });
          applied = true;
        }
        const removedCounts: Record<string, number> = {};
        for (const [key, count] of Object.entries(result.counts)) {
          if (count > 0) removedCounts[key] = count;
        }
        const contourNote =
          result.openContours > 0
            ? `${result.closedContours} closed and ${result.openContours} OPEN contour(s) — open contours cannot be cut as parts, check them`
            : `${result.closedContours} closed contour(s)`;
        return await notifyIfMutated({
          ok: true,
          mutated: applied,
          summary:
            `Laser cleanup: removed ${result.removedTotal} object(s) (${summarizeLaserCounts(result.counts)}); ${result.kept.length} cut object(s), ${contourNote}.` +
            (result.bendLines.length > 0 ? ` ${result.bendLines.length} bend line(s) kept on their own layer — not cut.` : '') +
            (result.bendNotes.length > 0 ? ` ${result.bendNotes.length} bend note(s) kept with them.` : '') +
            (result.bendNotesRemoved > 0 ? ` ${result.bendNotesRemoved} bend note(s) removed.` : '') +
            (warnings.length > 0 ? ` ${warnings.length} warning(s).` : '') +
            (exported ? ` Wrote cutter-ready DXF (${exported.format}) to "${exported.path}".` : '') +
            (args.apply === false ? ' Drawing not changed (apply=false).' : ''),
          data: {
            applied,
            removedTotal: result.removedTotal,
            removed: removedCounts,
            cutObjects: result.kept.length,
            closedContours: result.closedContours,
            openContours: result.openContours,
            ...(result.bendLines.length > 0 ? { bendLines: result.bendLines.length } : {}),
            ...(result.uncertainBends.length > 0 ? { uncertainBendObjects: result.uncertainBends.length } : {}),
            ...(result.bendNotes.length > 0 ? { bendNotes: result.bendNotes.length } : {}),
            ...(result.bendNotesRemoved > 0 ? { bendNotesRemoved: result.bendNotesRemoved } : {}),
            joinedSegments: result.joinedSegments,
            overlaps: result.overlaps,
            ...(warnings.length > 0 ? { warnings } : {}),
            ...(result.notes.length > 0 || exportNotices.length > 0 ? { notes: [...result.notes.slice(0, 20), ...exportNotices] } : {}),
            ...(exported ? { exported } : {}),
          },
        });
      }

      case 'cad_check_drawing': {
        const session=sessionMgr.getExistingSession(sessionId);
        if (!session) throw new Error('Open a drawing to check first.');
        const doc=session.doc;
        const standards=checkStandards(args.standards===undefined ? hostIO?.draftingProfile?.standards??[] : args.standards);
        const layout=doc.layouts.find(l=>l.id===doc.activeSpace)??doc.layouts.find(l=>l.id.startsWith(workingSheetId));
        const review=reviewDrawing(doc,standards,layout);
        const load=async (path:unknown)=>{
          if (typeof path!=='string' || !/\.(dxf|dwg|f2d)$/i.test(path)) throw new Error('Choose a local DXF, DWG or F2D reference.');
          const opened=await openDocumentFromInputs({path},hostIO);
          if (opened.warnings.length) throw new Error('Reference import needs review. '+opened.warnings.join(' '));
          return opened.doc;
        };
        let learned;
        if (args.examples!==undefined) {
          if (!Array.isArray(args.examples) || !args.examples.length || args.examples.length>10)
            throw new Error('Choose one to ten example drawings.');
          const examples:CadDocument[]=[];
          for (const path of args.examples) examples.push(await load(path));
          learned=learnSheet(examples);
        }
        const revision=args.previous!==undefined?compareRevision(await load(args.previous),doc):undefined;
        return {ok:true,mutated:false,summary:'Checked '+review.dimensions+' dimensions and '+review.framesChecked+
          ' GD&T frames. Review warnings and presentation suggestions. No changes applied.',
          data:{...review,learned,revision}};
      }

      case 'cad_create_working_drawing': {
        const session=sessionMgr.getExistingSession(sessionId);
        if (!session) throw new Error('Open a part before creating a working drawing.');
        for(const key of ['preview','planOnly']) {
          if(args[key]!==undefined && typeof args[key]!=='boolean') throw new Error(key+' must be true or false.');
        }
        const defaults=hostIO?.draftingProfile;
        const options:SheetOptions={};
        if(defaults?.standards) options.standards=defaults.standards;
        if(defaults?.precision) options.precision=Number(defaults.precision);
        if(defaults?.strategy) options.strategy=defaults.strategy;
        if(defaults?.layer) options.layer=parseSafeName(defaults.layer,'layer');
        if(args.profile!==undefined) {
          const profile=readSheetProfiles().find(p=>p.name===args.profile);
          if(!profile) throw new Error('Unknown sheet profile. Save it under Annotate > Working Drawing in this installation.');
          Object.assign(options,profile.settings);
        }
        for(const k of ['paper','orientation','scale','holeTable','strategy','paperTextMm','precision','company','title','revision','drawingNumber','material','tolerance',
          'layer','datum','standards','language','borderMm','note','tick']) {
          if(args[k]!==undefined) {
            if(args[k]===null) throw new Error('Invalid sheet option '+k);
            Object.assign(options,{[k]:args[k]});
          }
        }
        const {doc,layout,report}=createWorkingDrawing(session.doc,options);
        const apply=args.planOnly!==true;
        if(apply) sessionMgr.setSessionDocument(sessionId,doc,{recordUndo:true});
        return await notifyIfMutated({ok:true,mutated:apply,
          summary:(apply?'Created':'Proposed')+' '+report.paperSize+' working drawing at '+report.scale+
            ' with '+report.holes+' holes. Check the sheet, references and warnings before use.'+
            (apply?' Use cad_render_preview sheet=true format=png for the sheet.':' No changes applied.'),
          data:{...report,...(apply?{layoutId:layout.id}:{})}});
      }

      case 'cad_auto_dimension': {
        const session = sessionMgr.getExistingSession(sessionId);
        if (!session) {
          return { ok: false, summary: `Session "${sessionId}" not found.`, error: `Session "${sessionId}" does not exist.` };
        }
        if (args.strategy !== undefined && (typeof args.strategy !== 'string' || !['auto', 'baseline', 'chain'].includes(args.strategy))) throw new Error('Choose auto, baseline or chain.');
        for (const key of ['overall', 'holes', 'holePositions', 'replaceExisting', 'planOnly', 'preview', 'centerMarks', 'symmetryAxes'] as const) {
          if (args[key] !== undefined && typeof args[key] !== 'boolean') throw new Error(`${key} must be true or false.`);
        }
        if (
          args.textHeight !== undefined &&
          (typeof args.textHeight !== 'number' || !Number.isFinite(args.textHeight) || args.textHeight <= 0 || args.textHeight > MAX_COORD)
        ) {
          throw new Error('textHeight must be a positive number.');
        }
        if (args.precision !== undefined && (typeof args.precision !== 'number' || !Number.isInteger(args.precision) || args.precision < 0 || args.precision > 8))
          throw new Error('precision must be an integer from 0 to 8.');
        const res = autoDimensionDocument(session.doc, {
          strategy: (args.strategy ?? 'auto') as 'auto' | 'baseline' | 'chain',
          centerMarks: args.centerMarks as boolean | undefined,
          symmetryAxes: args.symmetryAxes as boolean | undefined,
          precision: args.precision as number | undefined,
          layer: args.layer !== undefined ? parseSafeName(args.layer, 'layer') : undefined,
          overall: args.overall as boolean | undefined,
          holes: args.holes as boolean | undefined,
          holePositions: args.holePositions as boolean | undefined,
          replaceExisting: args.replaceExisting as boolean | undefined,
          textHeight: args.textHeight as number | undefined,
        });
        if (args.planOnly === true) {
          return { ok: !!res.partBounds, mutated: false,
            summary: res.partBounds ? `Proposed ${res.added} dimensions. No changes applied. ${res.warnings.join(' ')}` : res.notes.join(' '),
            data: { proposed: res.added, proposedCenterLines: res.centerLinesAdded ?? 0, removed: res.removed, overall: res.overall, holeGroups: res.holeGroups,
              quality: res.quality, warnings: res.warnings, notes: res.notes } };
        }
        const changed = res.doc !== session.doc;
        if (changed) {
          sessionMgr.setSessionDocument(sessionId, res.doc, { recordUndo: true });
        }
        if (res.added === 0 && !res.centerLinesAdded && res.removed === 0) {
          // What must be checked is said once, marked as such, like in the summary of a run that added something.
          const plainNotes = res.notes.filter((note) => !res.warnings.includes(note));
          return await notifyIfMutated({
            ok: !!res.partBounds,
            mutated: changed,
            summary: `Auto dimension: nothing added. ${plainNotes.join(' ')}`.trim() + (res.warnings.length > 0 ? ` Check: ${res.warnings.join(' ')}` : ''),
            ...(!res.partBounds ? { error: res.notes.join(' ') || 'Nothing to dimension.' } : {}),
            data: { added: 0, quality: res.quality, notes: res.notes, ...(res.warnings.length > 0 ? { warnings: res.warnings } : {}) },
          });
        }
        const holeText =
          res.holeGroups.length > 0
            ? ` Holes: ${res.holeGroups.map((g) => `${g.count}x ⌀${g.diameter}`).join(', ')}.`
            : '';
        return await notifyIfMutated({
          ok: true,
          mutated: changed,
          summary:
            `Auto dimension: added ${res.added} dimension(s)` +
            (res.centerLinesAdded ? `, ${res.centerLinesAdded} centre line(s)` : '') +
            (res.removed > 0 ? `, replaced ${res.removed} existing` : '') +
            (res.overall ? `. Overall size ${Number(res.overall.width.toFixed(3))} x ${Number(res.overall.height.toFixed(3))} ${session.doc.settings.units}.` : '.') +
            holeText +
            (res.warnings.length > 0 ? ` Check: ${res.warnings.join(' ')}` : ''),
          data: {
            added: res.added,
            removed: res.removed,
            skippedDuplicates: res.skippedDuplicates,
            ...(res.overall ? { overall: res.overall } : {}),
            holeGroups: res.holeGroups,
            centerLinesAdded: res.centerLinesAdded ?? 0,
            quality: res.quality,
            ...(res.notes.length > 0 ? { notes: res.notes } : {}),
            ...(res.warnings.length > 0 ? { warnings: res.warnings } : {}),
          },
        });
      }

      case 'cad_batch': {
        if (!hostIO?.readBinaryFile || !hostIO.writeTextFile || !hostIO.writeBinaryFile) {
          return {
            ok: false,
            summary: 'File access is unavailable.',
            error: 'cad_batch needs file reading and writing, which is disabled in this environment.',
          };
        }
        if (!Array.isArray(args.steps) || args.steps.length === 0 || args.steps.length > 12) {
          throw new Error('steps must be an array of 1-12 { tool, arguments } objects.');
        }
        const steps = args.steps.map((raw, i) => {
          if (!isPlainObject(raw) || typeof raw.tool !== 'string') throw new Error(`steps[${i}] must be { tool, arguments }.`);
          if (!BATCH_STEP_TOOLS.has(raw.tool)) {
            throw new Error(`steps[${i}].tool "${raw.tool}" is not allowed in a batch. Allowed: ${Array.from(BATCH_STEP_TOOLS).join(', ')}.`);
          }
          if ('args' in raw) throw new Error(`Use steps[${i}].arguments instead of args. No files processed.`);
          if (raw.arguments !== undefined && !isPlainObject(raw.arguments)) throw new Error(`steps[${i}].arguments must be an object.`);
          const stepArgs: Record<string, unknown> = { ...(raw.arguments ?? {}) };
          delete stepArgs.sessionId;
          return { tool: raw.tool, args: stepArgs };
        });

        const output = args.output === undefined ? {} : args.output;
        if (!isPlainObject(output)) throw new Error('output must be an object such as { "dir": "...", "format": "dxf" }.');
        const format = output.format === undefined ? 'dxf' : output.format;
        if (typeof format !== 'string' || !['dxf', 'dwg', 'f2d', 'svg', 'pdf'].includes(format)) {
          throw new Error('output.format must be one of dxf, dwg, f2d, svg, pdf.');
        }
        let suffix = '';
        if (output.suffix !== undefined) {
          if (typeof output.suffix !== 'string' || output.suffix.length > 40 || /[\\/:*?"<>|\x00-\x1f]/.test(output.suffix)) {
            throw new Error('output.suffix must be a short text without path or reserved characters, e.g. "_laser".');
          }
          suffix = output.suffix;
        }
        const overwrite = output.overwrite === true;
        const sheetIndex=steps.findIndex(s=>s.tool==='cad_create_working_drawing');
        const working=sheetIndex>=0;
        if(working && (sheetIndex!==steps.length-1 || steps[sheetIndex].args.planOnly===true ||
            !['dxf','pdf','f2d'].includes(format))) throw new Error('Working drawings must be applied last and exported to DXF, PDF or F2D.');
        if(output.alsoPdf!==undefined && typeof output.alsoPdf!=='boolean') throw new Error('alsoPdf must be true or false.');
        if(output.alsoPdf && (!working || format!=='dxf')) throw new Error('alsoPdf requires a working drawing step and DXF output.');
        if(working && overwrite) throw new Error('Use a new output folder for working drawings. Originals must not be overwritten.');
        // Output names earlier portions of the same job used (from data.next), so "part.dxf" from another
        // sub-folder still becomes "part_2.dxf" instead of meeting the first one.
        const usedNames = new Set<string>();
        if (output.takenNames !== undefined) {
          if (!Array.isArray(output.takenNames) || output.takenNames.length > 5000 || output.takenNames.some((n) => typeof n !== 'string' || n.length > 255)) {
            throw new Error('output.takenNames must be the list of file names from data.next.');
          }
          for (const name of output.takenNames as string[]) usedNames.add(name.toLowerCase());
        }
        let maxSeconds = BATCH_DEFAULT_SECONDS;
        if (args.maxSeconds !== undefined) {
          if (typeof args.maxSeconds !== 'number' || !Number.isFinite(args.maxSeconds) || args.maxSeconds < 5 || args.maxSeconds > 3600) {
            throw new Error('maxSeconds must be a number from 5 to 3600.');
          }
          maxSeconds = args.maxSeconds;
        }

        if (hostIO.readOnly) {
          // Every file would be opened and processed only for its write to be refused.
          return {
            ok: false,
            mutated: false,
            summary: 'This connection to Desk2D is read-only, and cad_batch writes its results to files. Nothing was done.',
            error: 'The user chose "Read only" for this AI app in Desk2D (Connect AI Agent). Tell the user; files can still be opened and inspected one at a time with cad_open.',
          };
        }

        // The output folder the agent named, in the host's own spelling: the same folder is then used for
        // leaving out earlier results, for writing and for the "go on" arguments, however it was written.
        const namedOut = typeof output.dir === 'string' && output.dir.trim() ? output.dir.trim() : '';
        const explicitOut = namedOut ? (hostIO.resolvePath ? await hostIO.resolvePath(namedOut) : namedOut) : '';
        let earlierResults = 0;
        let skippedLinks = 0;
        // What the first portion of this job left out (from data.next), so the last answer still says it.
        if (output.leftOut !== undefined) {
          const leftOut = output.leftOut;
          const count = (v: unknown) => v === undefined || (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 1_000_000);
          if (!isPlainObject(leftOut) || !count(leftOut.earlierResults) || !count(leftOut.links)) {
            throw new Error('output.leftOut must be the object from data.next.');
          }
          earlierResults = (leftOut.earlierResults as number | undefined) ?? 0;
          skippedLinks = (leftOut.links as number | undefined) ?? 0;
        }

        let files: string[];
        let sourceDir: string;
        if (Array.isArray(args.files) && args.files.length > 0) {
          files = args.files.map((f, i) => {
            if (typeof f !== 'string' || !f.trim()) throw new Error(`files[${i}] must be a file path.`);
            return f.trim();
          });
          sourceDir = splitFilePath(files[0]).dir;
        } else if (typeof args.dir === 'string' && args.dir.trim()) {
          if (!hostIO.listDirectory) {
            return { ok: false, summary: 'Folder listing is unavailable.', error: 'Pass explicit "files" in this environment.' };
          }
          const wanted = parseExtensionList(args.extensions, BATCH_DEFAULT_EXTENSIONS, 'extensions');
          const listing = await hostIO.listDirectory(args.dir.trim(), { recursive: args.recursive === true });
          if (listing.truncated) {
            // Never call a folder done when part of it was not even seen.
            return {
              ok: false,
              mutated: false,
              summary: `"${listing.path}" holds more files or deeper sub-folders than one listing covers, so not every drawing was found. Nothing was done.`,
              error: `Run cad_batch once per sub-folder (cad_list_files shows them), or pass "files" lists of at most ${BATCH_MAX_FILES} paths, so no file is left out.`,
            };
          }
          const unreadable = listing.unreadable ?? [];
          if (unreadable.length > 0) {
            // The same rule for a folder Windows would not let Desk2D read: a job that skips it is not "all files".
            return {
              ok: false,
              mutated: false,
              summary: `${unreadable.length} folder(s) or entries in "${listing.path}" could not be read, so not every drawing was found. Nothing was done.`,
              error: `Could not read: ${unreadable.slice(0, 5).join('; ')}${unreadable.length > 5 ? '; …' : ''}. Tell the user, or run cad_batch on the folders that can be read (or pass "files").`,
            };
          }
          sourceDir = listing.path;
          // Results of an earlier run are not drawings to process again: a second "make all files ready"
          // on the same folder would otherwise clean its own output (and number it "_2").
          const ownOutput = explicitOut || joinFilePath(sourceDir, BATCH_OUTPUT_FOLDER);
          // Compared where the folders really are: an output folder named through a link (a junction to a
          // folder below the listed one) is still this job's output folder. The listing follows no links, so
          // a listed file lies as far below the real listed folder as below the named one.
          const realOf = async (p: string): Promise<string> => {
            if (!hostIO.realPath) return p;
            try {
              return await hostIO.realPath(p);
            } catch {
              return p;
            }
          };
          const realSource = await realOf(sourceDir);
          const realOutput = await realOf(ownOutput);
          const listedPrefix = normalizeFolderPath(sourceDir).toLowerCase();
          const realFile = (path: string): string => {
            const spelled = normalizeFolderPath(path);
            return spelled.toLowerCase().startsWith(`${listedPrefix}/`) ? `${normalizeFolderPath(realSource)}${spelled.slice(listedPrefix.length)}` : path;
          };
          // A folder is listed anew: only what this listing left out counts.
          earlierResults = 0;
          skippedLinks = listing.skippedLinks ?? 0;
          files = listing.entries
            .filter((e) => !e.isDir && wanted.has(fileExtensionLower(e.name)))
            .map((e) => e.path)
            .filter((path) => {
              if (!isEarlierBatchOutput(realFile(path), realSource, realOutput)) return true;
              earlierResults++;
              return false;
            });
          if (files.length === 0) {
            return {
              ok: false,
              mutated: false,
              summary:
                `No drawing files (${Array.from(wanted).map((x) => `.${x}`).join(', ')}) found in "${listing.path}"` +
                (earlierResults > 0 ? ` (${earlierResults} file(s) in a "${BATCH_OUTPUT_FOLDER}" or output folder were taken for results of an earlier run and are not processed again)` : '') +
                '. Nothing was done.' +
                linksNote(skippedLinks),
              error: 'No matching files. Check the folder path, pass recursive=true for sub-folders, or pass other extensions.',
            };
          }
        } else {
          throw new Error('Pass "dir" (a folder) or "files" (a list of file paths).');
        }
        if (files.length > BATCH_MAX_FILES) {
          throw new Error(`${files.length} files is more than the ${BATCH_MAX_FILES} per call limit — run cad_batch once per sub-folder and leave output.dir out, so each sub-folder gets its own "${BATCH_OUTPUT_FOLDER}" folder and equal file names cannot meet; for one large folder without sub-folders, pass "files" lists of at most ${BATCH_MAX_FILES} paths.`);
        }
        const outDir = explicitOut || (sourceDir ? joinFilePath(sourceDir, BATCH_OUTPUT_FOLDER) : '');
        if (!outDir) throw new Error('output.dir is required when the files have no folder.');

        // The agent's own drawing (and the window showing it) is never touched: every file gets a private session.
        const batchIO: AgentHostIO = {
          ...hostIO,
          onDocumentMutated: undefined,
          getUiContext: undefined,
          getMutationBlockReason: undefined,
          closeDrawing: undefined,
          appWindow: undefined,
          onBatchProgress: undefined,
          isCancelled: undefined,
        };
        const lastLaserStep = steps.map((st) => st.tool).lastIndexOf('cad_laser_cleanup');
        const laserWritesOutput = format === 'dxf' && lastLaserStep === steps.length - 1;
        const outputStem = (file: string) => `${splitFilePath(file).base.replace(/\.[^.]+$/, '') || 'drawing'}${suffix}`;
        const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

        const results: Array<Record<string, unknown>> = [];
        let succeeded = 0;
        let failed = 0;
        let withWarnings = 0;
        const startedAt = Date.now();
        let stopped: 'time' | 'cancelled' | 'error' | undefined;
        for (let i = 0; i < files.length; i++) {
          // At least one file per call, then stop in time for the AI app to get its answer.
          if (i > 0 && hostIO.isCancelled?.()) {
            stopped = 'cancelled';
            break;
          }
          if (i > 0 && Date.now() - startedAt >= maxSeconds * 1000) {
            stopped = 'time';
            break;
          }
          const file = files[i];
          const stem = outputStem(file);
          let outName = `${stem}.${format}`;
          for (let n = 2; usedNames.has(outName.toLowerCase()); n++) outName = `${stem}_${n}.${format}`;
          usedNames.add(outName.toLowerCase());
          const outPath = joinFilePath(outDir, outName);

          const mgr = new AgentSessionManager(undefined, { maxSessions: 1 });
          const fileWarnings: string[] = [];
          const stepNotes: string[] = [];
          let error: string | undefined;
          let written: string | undefined;
          let pdf: string | undefined;
          let sheet: Record<string, unknown> | undefined;
          const opened = await executeAgentTool(mgr, 'cad_open', { path: file }, batchIO);
          if (!opened.ok) {
            error = opened.error ?? opened.summary;
          } else {
            const openWarnings = opened.data?.warnings;
            if (Array.isArray(openWarnings)) fileWarnings.push(...openWarnings.map(String));
            for (let si = 0; si < steps.length && !error; si++) {
              const step = steps[si];
              const stepArgs =
                laserWritesOutput && si === lastLaserStep
                  ? { ...step.args, exportPath: outPath, overwrite, apply: true }
                  : step.args;
              const res = await executeAgentTool(mgr, step.tool, stepArgs, batchIO);
              if (!res.ok) {
                error = `${step.tool}: ${res.error ?? res.summary}`;
                break;
              }
              stepNotes.push(res.summary);
              if(step.tool==='cad_create_working_drawing' && res.data) {
                const {paperSize,orientation,scale,units,dimensions,holes,tableRows,details,quality}=res.data;
                sheet={paperSize,orientation,scale,units,dimensions,holes,tableRows,details:Array.isArray(details)?details.length:0,
                  reviewRequired:true,unresolved:isPlainObject(quality) && Array.isArray(quality.unresolved)?quality.unresolved.length:0};
              }
              const stepWarnings = res.data?.warnings;
              if (Array.isArray(stepWarnings)) fileWarnings.push(...stepWarnings.map(String));
              // Only the last laser step writes the batch output itself; a file a step exports on the way is not it.
              const exported = res.data?.exported;
              if (laserWritesOutput && si === lastLaserStep && isPlainObject(exported) && typeof exported.path === 'string') written = exported.path;
            }
            if (!error && !written) {
              const saved = await executeAgentTool(mgr, 'cad_save_or_export', { format, path: outPath, overwrite }, batchIO);
              if (!saved.ok) error = saved.error ?? saved.summary;
              else written = typeof saved.data?.path === 'string' ? saved.data.path : outPath;
              if(written && output.alsoPdf) {
                const path=outPath.slice(0,-4)+'.pdf';
                const plotted=await executeAgentTool(mgr,'cad_save_or_export',{format:'pdf',path,overwrite:false},batchIO);
                if(!plotted.ok) error='DXF written, PDF failed. '+(plotted.error??plotted.summary);
                else pdf=typeof plotted.data?.path==='string'?plotted.data.path:path;
              }
            }
          }

          const ok = !error;
          if (ok) succeeded++;
          else failed++;
          if (ok && fileWarnings.length > 0) withWarnings++;
          results.push({
            file,
            ok,
            ...(written ? { output: written } : {}),
            ...(pdf ? {pdf} : {}),
            ...(sheet ? {sheet} : {}),
            ...(error ? { error: clip(error, 400) } : {}),
            ...(stepNotes.length > 0 ? { result: clip(stepNotes.join(' '), 400) } : {}),
            ...(fileWarnings.length > 0 ? { warnings: fileWarnings.slice(0, 5).map((w) => clip(w, 200)) } : {}),
          });
          if (hostIO.onBatchProgress) {
            await hostIO.onBatchProgress({
              index: i,
              total: files.length,
              file,
              ok,
              summary: ok ? clip(stepNotes.join(' '), 300) : clip(error ?? 'failed', 300),
              ...(opened.ok ? { doc: mgr.getDocument() } : {}),
            });
          }
          if (error && args.stopOnError === true) {
            stopped = 'error';
            break;
          }
        }

        const remainingFiles = files.slice(results.length);
        const skipped = remainingFiles.length;
        // The same job for the files that are left, with the output folder spelled out and the names
        // already used that a file still to come could meet.
        const stemsLeft = new Set(remainingFiles.map((file) => outputStem(file).toLowerCase()));
        const takenNames = Array.from(usedNames).filter((name) => {
          const stem = name.slice(0, name.length - format.length - 1);
          return stemsLeft.has(stem) || stemsLeft.has(stem.replace(/_\d+$/, ''));
        });
        const outputOptions: Record<string, unknown> = { ...output };
        delete outputOptions.takenNames;
        delete outputOptions.leftOut;
        const leftOut = {
          ...(earlierResults > 0 ? { earlierResults } : {}),
          ...(skippedLinks > 0 ? { links: skippedLinks } : {}),
        };
        const next =
          skipped > 0 && stopped !== 'error'
            ? {
                files: remainingFiles,
                steps: args.steps,
                output: {
                  ...outputOptions,
                  dir: outDir,
                  ...(takenNames.length > 0 ? { takenNames } : {}),
                  ...(Object.keys(leftOut).length > 0 ? { leftOut } : {}),
                },
                ...(args.stopOnError === true ? { stopOnError: true } : {}),
                ...(args.maxSeconds !== undefined ? { maxSeconds } : {}),
              }
            : undefined;
        return {
          // Paused with files left is not a failure, also when the first file(s) could not be processed.
          ok: succeeded > 0 || next !== undefined,
          mutated: false,
          summary:
            `Batch ${stopped === 'time' ? 'paused' : stopped === 'cancelled' ? 'stopped' : 'finished'}: ${succeeded} of ${files.length} file(s) written to "${outDir}"` +
            (failed > 0 ? `, ${failed} failed` : '') +
            (stopped === 'error' && skipped > 0 ? `, ${skipped} not processed (stopOnError)` : '') +
            (stopped === 'time' ? `, ${skipped} still to do: call cad_batch again with the arguments in data.next` : '') +
            (stopped === 'cancelled' ? `, ${skipped} not processed because the AI app stopped waiting: call cad_batch with the arguments in data.next to go on` : '') +
            (withWarnings > 0 ? `, ${withWarnings} with warnings to check` : '') +
            '.' +
            // What the job left out on purpose is said every time, so "all files" is never claimed by silence.
            (earlierResults > 0 ? ` ${earlierResults} file(s) in a "${BATCH_OUTPUT_FOLDER}" or output folder were taken for results of an earlier run and not processed (pass them as "files" if they are drawings).` : '') +
            linksNote(skippedLinks),
          ...(succeeded === 0 && !next ? { error: 'No file could be processed. See "results" for the reason per file.' } : {}),
          data: {
            outputDir: outDir,
            total: files.length,
            succeeded,
            failed,
            withWarnings,
            ...(working ? {qualityReport:{sheetsCreated:results.filter(r=>r.sheet && r.output).length,
              visualReviewPending:results.filter(r=>r.sheet && r.output).length,failed,withWarnings,
              unresolvedLabels:results.reduce((n,r)=>n+Number(isPlainObject(r.sheet)?r.sheet.unresolved:0),0)}} : {}),
            ...(earlierResults > 0 ? { skippedEarlierResults: earlierResults } : {}),
            ...(skippedLinks > 0 ? { skippedLinks } : {}),
            ...(skipped > 0 ? { remaining: skipped } : {}),
            ...(next ? { next } : {}),
            results,
          },
        };
      }

      case 'cad_close_drawing': {
        if (args.discardChanges !== undefined && typeof args.discardChanges !== 'boolean') {
          throw new Error('discardChanges must be true or false.');
        }
        if (hostIO?.closeDrawing) {
          const closed = await hostIO.closeDrawing(sessionId, { discardChanges: args.discardChanges === true });
          if (!closed.closed) {
            const reason = closed.reason ?? 'The drawing was not closed.';
            return { ok: false, mutated: false, summary: reason, error: reason };
          }
        }
        if (sessionMgr.hasSession(sessionId)) {
          sessionMgr.setSessionDocument(sessionId, createBlankDocument('Drawing1', 'mm'), {
            resetHistory: true,
            resetLispEnv: true,
            lastSavedPath: '',
          });
        }
        return { ok: true, mutated: false, summary: 'Closed the drawing.' };
      }

      case 'cad_app_window': {
        const action = args.action;
        if (action !== 'show' && action !== 'hide' && action !== 'status') {
          throw new Error('action must be "show", "hide" or "status".');
        }
        if (!hostIO?.appWindow) {
          return {
            ok: true,
            mutated: false,
            summary: 'This is a headless Desk2D engine without a window — there is nothing to show or hide.',
            data: { available: false, visible: false },
          };
        }
        const state = await hostIO.appWindow(action);
        return {
          ok: true,
          mutated: false,
          summary: !state.available
            ? 'No Desk2D window is available in this environment.'
            : state.visible
              ? 'The Desk2D window is visible — the user can watch along.'
              : 'Silent mode: the Desk2D window is hidden, work continues in the background.',
          data: { available: state.available, visible: state.visible },
        };
      }

      default:
        return {
          ok: false,
          mutated: false,
          summary: `Unknown tool "${toolName}".`,
          error: `Unknown Free2dCad agent tool "${toolName}".`,
        };
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      mutated: false,
      summary: `Tool "${toolName}" failed: ${msg}`,
      error: msg,
    };
  }
}
