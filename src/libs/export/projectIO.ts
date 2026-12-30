import { railIndex, validRailName, validRailRef, railPoint, isRail } from '@core/wireRails';
import { withModelSizes, validPaperHeight, acceptsPaperHeight } from '@core/paperHeight';
import {
  applyParsedDimAltPost,
  CadDocument,
  createBlankDocument,
  createDefaultLayers,
  createDefaultLayouts,
  createLegacyImportDimStyle,
  createLegacyImportSettings,
  CUSTOM_PROPERTY_MAX_COUNT,
  CUSTOM_PROPERTY_MAX_KEY_LEN,
  CUSTOM_PROPERTY_MAX_VALUE_LEN,
  type DimStyle,
  MAX_CAMERA_ZOOM,
  MIN_CAMERA_ZOOM,
  normalizeLegacyAltPostOverride,
  ordinateMeasurement,
  sanitizeCustomProperties,
  sanitizeRegionCurves,
  upgradeLegacyAttributeKeys,
  withLayerTableSpelling,
  sanitizeIsoLinks,
} from '@core/index';
import { isMutantActive } from '@core/testHooks';
import { withMeasuredArcExtents } from '@core/radialArcExtent';
import { SaveTooLargeError } from '@core/memoryGuard';

function applySerializeMutants(doc: CadDocument): CadDocument {
  let outDoc = withModelSizes(doc);
  if (typeof __FREE2DCAD_MUTANT_HARNESS__ !== 'undefined' && __FREE2DCAD_MUTANT_HARNESS__ && isMutantActive('M07_DRAWORDER_SWAP') && outDoc.entities.length >= 2) {
    const swapped = [...outDoc.entities];
    [swapped[0], swapped[1]] = [swapped[1], swapped[0]];
    outDoc = { ...outDoc, entities: swapped };
  }
  if (typeof __FREE2DCAD_MUTANT_HARNESS__ !== 'undefined' && __FREE2DCAD_MUTANT_HARNESS__ && isMutantActive('M08_LAYER_FREEZE_DROP')) {
    outDoc = { ...outDoc, layers: outDoc.layers.map((l) => ({ ...l, frozen: false })) };
  }
  return outDoc;
}

/**
 * @param sourceFileName Autosave only: the drawing tab's file name (e.g. `Plan.dxf`), stored next to the
 *   document so a restored tab keeps its name and save format. Older readers ignore the extra member.
 */
export function serializeProject(doc: CadDocument, compact = false, sourceFileName?: string): string {
  const { preIsolateLayers: _preIso, ...cleanDoc } = applySerializeMutants(doc);
  const payload = {
    format: 'Free2dCad',
    schemaVersion: 4,
    attributeKeyFormat: 2,
    ...(sourceFileName ? { sourceFileName } : {}),
    document: { ...cleanDoc, modifiedAt: new Date().toISOString() },
  };
  return compact ? JSON.stringify(payload) : JSON.stringify(payload, null, 2);
}

/** Entities serialized per emitted part by the chunked serializers. */
const SERIALIZE_CHUNK_ENTITIES = 2000;

/** `{"a":1}` -> `{"a":1,` and `{}` -> `{` so more members can follow. */
function openJsonObject(json: string): string {
  return json === '{}' ? '{' : `${json.slice(0, -1)},`;
}

function* entityArrayChunks(entities: readonly unknown[]): Generator<string, void, void> {
  yield '[';
  for (let i = 0; i < entities.length; i += SERIALIZE_CHUNK_ENTITIES) {
    const end = Math.min(entities.length, i + SERIALIZE_CHUNK_ENTITIES);
    const parts: string[] = [];
    for (let k = i; k < end; k++) parts.push(JSON.stringify(entities[k]) ?? 'null');
    yield (i > 0 ? ',' : '') + parts.join(',');
  }
  yield ']';
}

/**
 * The compact project JSON (same content as `serializeProject(doc, true)`; `entities` and `blocks` are
 * emitted last) as a stream of bounded parts. Very large drawings serialize without one giant string,
 * which would otherwise double peak memory or exceed the engine's maximum string length.
 */
export function* serializeProjectChunks(doc: CadDocument, sourceFileName?: string): Generator<string, void, void> {
  const { preIsolateLayers: _preIso, ...outDoc } = applySerializeMutants(doc);
  const head = JSON.stringify({
    format: 'Free2dCad',
    schemaVersion: 4,
    attributeKeyFormat: 2,
    ...(sourceFileName ? { sourceFileName } : {}),
    document: { ...outDoc, modifiedAt: new Date().toISOString(), entities: undefined, blocks: undefined },
  });
  // `head` ends with the document's and the payload's closing braces; the document always has
  // `modifiedAt`, so it is never empty and more members can follow after a comma.
  yield `${head.slice(0, -2)},"entities":`;
  yield* entityArrayChunks(outDoc.entities);
  yield ',"blocks":{';
  let firstBlock = true;
  for (const [name, block] of Object.entries(outDoc.blocks ?? {})) {
    const blockHead = JSON.stringify({ ...block, entities: undefined });
    yield `${firstBlock ? '' : ','}${JSON.stringify(name)}:${openJsonObject(blockHead)}"entities":`;
    yield* entityArrayChunks(block.entities ?? []);
    yield '}';
    firstBlock = false;
  }
  yield '}}}';
}

/**
 * Chunked form of the multi-tab autosave bundle
 * `{"format":"Free2dCadAutosaveMultiTab","schemaVersion":1,"docs":["<project json>", …]}`,
 * or the plain project JSON when there is a single document.
 */
export function* serializeAutosaveChunks(
  docs: readonly CadDocument[],
  sourceFileNameOf: (doc: CadDocument) => string | undefined = () => undefined,
): Generator<string, void, void> {
  if (docs.length === 1) {
    yield* serializeProjectChunks(docs[0], sourceFileNameOf(docs[0]));
    return;
  }
  yield '{"format":"Free2dCadAutosaveMultiTab","schemaVersion":1,"docs":[';
  for (let d = 0; d < docs.length; d++) {
    yield d > 0 ? ',"' : '"';
    // JSON string escaping is per character, so escaping each part separately equals escaping the whole.
    for (const part of serializeProjectChunks(docs[d], sourceFileNameOf(docs[d]))) yield JSON.stringify(part).slice(1, -1);
    yield '"';
  }
  yield ']}';
}

/**
 * Largest `.f2d` / autosave text the app can open again. Reading one back takes the whole file as one
 * string (`File.text()` + `JSON.parse`), and the engine's maximum string length is 2^29 − 24 characters
 * (~537 M). Writing in parts could produce a bigger file that saves fine but never opens, so such files are
 * refused like any other too-large save. Measured: a 340 MB real-world DXF becomes ~300 M characters, a 300 MB
 * synthetic DXF ~447 M.
 */
export const MAX_REOPENABLE_TEXT_CHARS = 500_000_000;

/** Characters of serialized text gathered before they move out of the JS heap into a Blob. */
const BLOB_SPILL_CHARS = 4 << 20;

/**
 * Collect serialized parts into a Blob, yielding to the event loop between slices so a huge autosave
 * never freezes the UI. Every few MB the gathered text moves into a Blob, so the whole file never sits in
 * the JS heap next to the drawing. Returns null when `isStale()` reports that a newer save superseded this
 * one; throws `SaveTooLargeError` when `isMemoryExhausted()` reports that memory is running out, or when
 * the text grows past `maxChars` (a file the app could not open again).
 */
export async function collectChunksToBlob(
  chunks: Iterable<string>,
  opts: { sliceMs?: number; isStale?: () => boolean; type?: string; isMemoryExhausted?: () => boolean; maxChars?: number } = {},
): Promise<Blob | null> {
  const sliceMs = opts.sliceMs ?? 25;
  const maxChars = opts.maxChars ?? Number.POSITIVE_INFINITY;
  const blobs: Blob[] = [];
  let batch: string[] = [];
  let batchChars = 0;
  let totalChars = 0;
  let sliceStart = Date.now();
  for (const part of chunks) {
    totalChars += part.length;
    if (totalChars > maxChars) throw new SaveTooLargeError();
    batch.push(part);
    batchChars += part.length;
    if (batchChars >= BLOB_SPILL_CHARS) {
      if (opts.isMemoryExhausted?.()) throw new SaveTooLargeError();
      blobs.push(new Blob(batch));
      batch = [];
      batchChars = 0;
    }
    if (Date.now() - sliceStart >= sliceMs) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      if (opts.isStale?.()) return null;
      sliceStart = Date.now();
    }
  }
  if (batch.length > 0) blobs.push(new Blob(batch));
  return new Blob(blobs, { type: opts.type ?? 'application/json' });
}

/**
 * Same as `collectChunksToBlob` in one go (no time slices), for writes that cannot wait (pagehide). Throws
 * `SaveTooLargeError` past `maxChars`.
 */
export function collectChunksToBlobNow(chunks: Iterable<string>, opts: { maxChars?: number; type?: string } = {}): Blob {
  const maxChars = opts.maxChars ?? Number.POSITIVE_INFINITY;
  const parts: string[] = [];
  let totalChars = 0;
  for (const part of chunks) {
    totalChars += part.length;
    if (totalChars > maxChars) throw new SaveTooLargeError();
    parts.push(part);
  }
  return new Blob(parts, { type: opts.type ?? 'application/json' });
}

/** Drawings with at least this many entities (model space + blocks) are saved as compact chunked JSON. */
export const LARGE_PROJECT_SAVE_ENTITY_THRESHOLD = 100_000;

/** True for drawings big enough that their `.f2d` text is written compact instead of indented. */
export function isLargeProject(doc: CadDocument): boolean {
  let n = doc.entities.length;
  for (const block of Object.values(doc.blocks ?? {})) {
    if (n >= LARGE_PROJECT_SAVE_ENTITY_THRESHOLD) break;
    n += block.entities?.length ?? 0;
  }
  return n >= LARGE_PROJECT_SAVE_ENTITY_THRESHOLD;
}

/**
 * The `.f2d` file contents as a Blob. Normal drawings keep the readable indented JSON; very large
 * drawings are written compact and in parts, because the indented text can exceed the engine's maximum
 * string length (the file still opens the same way).
 */
export async function serializeProjectBlob(
  doc: CadDocument,
  opts: { isMemoryExhausted?: () => boolean; maxChars?: number } = {},
): Promise<Blob> {
  if (!isLargeProject(doc)) {
    return new Blob([serializeProject(doc)], { type: 'application/json' });
  }
  const blob = await collectChunksToBlob(serializeProjectChunks(doc), {
    type: 'application/json',
    isMemoryExhausted: opts.isMemoryExhausted,
    maxChars: opts.maxChars ?? MAX_REOPENABLE_TEXT_CHARS,
  });
  // Without `isStale` the collector never abandons the run.
  return blob as Blob;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v && typeof v === 'object' && !Array.isArray(v));
}

function isFiniteNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function isValidPoint(p: unknown): boolean {
  return isPlainObject(p) && isFiniteNum(p.x) && isFiniteNum(p.y);
}

function isValidPointArray(arr: unknown): boolean {
  return Array.isArray(arr) && arr.every(isValidPoint);
}

function isValidAssociativeLoopGroups(value: unknown): boolean {
  if (value === undefined) return true;
  return Array.isArray(value) && value.every((g) =>
    g === null || (Array.isArray(g) && g.every((id) => typeof id === 'string' && id.length > 0)),
  );
}

function isValidAssociativeBoundary(value: unknown): boolean {
  if (value === undefined) return true;
  if (!isPlainObject(value) || !Array.isArray(value.loops) || !Array.isArray(value.pieces)) return false;
  const loops = value.loops;
  const isLoopIndex = (index: unknown) => typeof index === 'number' && Number.isInteger(index) && index >= 0 && index < loops.length;
  return loops.every(isValidPointArray) && value.pieces.every((p: unknown) =>
    isPlainObject(p) && isLoopIndex(p.outer) && Array.isArray(p.holes) && p.holes.every(isLoopIndex));
}

const VALID_UNITS = new Set(['mm', 'cm', 'm', 'in', 'ft']);
const VALID_PAPER_SIZES = new Set(['A4', 'A3', 'A2', 'A1', 'A0', 'Letter', 'ANSI B', 'ANSI C', 'ANSI D', 'ArchD']);
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
function isForbiddenKey(k: string): boolean {
  return FORBIDDEN_KEYS.has(k) || k in Object.prototype;
}

const SAFE_COLOR_RE =
  /^(BYLAYER|BYBLOCK|#[0-9a-fA-F]{3,8}|[a-zA-Z]{3,24}|rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\))$/i;
const SAFE_RASTER_DATA_URL_RE =
  /^data:image\/(png|jpeg|jpg|webp|gif|bmp);base64,[A-Za-z0-9+/=\s]+$/i;

function isValidColorString(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0 && v.length <= 64 && SAFE_COLOR_RE.test(v.trim());
}

function isValidImageDataUrl(v: unknown): v is string {
  return typeof v === 'string' && (v === '' || SAFE_RASTER_DATA_URL_RE.test(v.trim()));
}

function isValidCamera(cam: unknown): boolean {
  return (
    isPlainObject(cam) &&
    isFiniteNum(cam.x) &&
    Math.abs(cam.x) <= 1e100 &&
    isFiniteNum(cam.y) &&
    Math.abs(cam.y) <= 1e100 &&
    isFiniteNum(cam.zoom) &&
    cam.zoom >= MIN_CAMERA_ZOOM &&
    cam.zoom <= MAX_CAMERA_ZOOM
  );
}

function isValidLayerRecord(l: unknown): boolean {
  return (
    isPlainObject(l) &&
    typeof l.name === 'string' &&
    isValidColorString(l.color) &&
    typeof l.linetype === 'string' &&
    isFiniteNum(l.lineweight) &&
    typeof l.visible === 'boolean' &&
    typeof l.frozen === 'boolean' &&
    typeof l.locked === 'boolean' &&
    typeof l.printable === 'boolean' &&
    (l.transparency === undefined || (isFiniteNum(l.transparency) && l.transparency >= 0 && l.transparency <= 1)) &&
    (l.handle === undefined || typeof l.handle === 'string') &&
    (l.description === undefined || typeof l.description === 'string') &&
    (l.plotStyleName === undefined || typeof l.plotStyleName === 'string') &&
    (l.linetypeName === undefined || (typeof l.linetypeName === 'string' && l.linetypeName.length <= 255))
  );
}

/**
 * My Blocks (mine-blokke-vaek-01): a stored or loaded library entry is untrusted data. Its block, the blocks it
 * holds and its layers pass the same checks as a .f2d drawing's blocks and layers, and its unit is a drawing unit.
 */
export function isValidBlockLibraryParts(blocks: unknown, layers: unknown, unit: unknown): boolean {
  return (
    isPlainObject(blocks) &&
    Object.entries(blocks).every(([k, blk]) => isValidBlockDefinitionRecord(k, blk, 0)) &&
    Array.isArray(layers) &&
    layers.every(isValidLayerRecord) &&
    typeof unit === 'string' &&
    VALID_UNITS.has(unit)
  );
}

function isValidClipPolygon(poly: unknown): boolean {
  return isValidPointArray(poly) && (poly as unknown[]).length >= 3;
}

/** A block clip as the file had it (blok-beskaering-01): boundary points and the two 3×4 matrices. */
function isValidClipFilter(f: unknown): boolean {
  if (!isPlainObject(f)) return false;
  const rows = (m: unknown) => Array.isArray(m) && m.length === 12 && m.every(isFiniteNum);
  return isValidPointArray(f.points) && (f.points as unknown[]).length >= 2 && rows(f.inverse) && rows(f.transform) &&
    (f.origin === undefined || (isPlainObject(f.origin) && isFiniteNum(f.origin.x) && isFiniteNum(f.origin.y))) &&
    (f.normal === undefined || (isPlainObject(f.normal) && isFiniteNum(f.normal.x) && isFiniteNum(f.normal.y) && isFiniteNum(f.normal.z))) &&
    (f.off === undefined || typeof f.off === 'boolean') &&
    (f.front === undefined || isFiniteNum(f.front)) && (f.back === undefined || isFiniteNum(f.back)) &&
    (f.inverted === undefined || isValidPointArray(f.inverted));
}

function isValidViewportRecord(vp: unknown): boolean {
  if (!isPlainObject(vp)) return false;
  if (
    typeof vp.id !== 'string' ||
    !isFiniteNum(vp.x) ||
    !isFiniteNum(vp.y) ||
    !isFiniteNum(vp.width) ||
    vp.width <= 0 ||
    !isFiniteNum(vp.height) ||
    vp.height <= 0 ||
    !isFiniteNum(vp.scale) ||
    vp.scale < 0 ||
    !isValidCamera(vp.camera) ||
    !Array.isArray(vp.frozenLayers) ||
    !vp.frozenLayers.every((n) => typeof n === 'string')
  ) {
    return false;
  }
  if (vp.clipPolygon !== undefined && !isValidClipPolygon(vp.clipPolygon)) return false;
  if (vp.viewTwistAngle !== undefined && !isFiniteNum(vp.viewTwistAngle)) return false;
  if (vp.layer !== undefined && typeof vp.layer !== 'string') return false;
  if (vp.plotBorder !== undefined && typeof vp.plotBorder !== 'boolean') return false;
  return true;
}

const MAX_ENTITY_DEPTH = 16;

function isValidLayerOverrideMap(ov: unknown): boolean {
  if (ov === undefined) return true;
  if (!isPlainObject(ov)) return false;
  for (const [k, v] of Object.entries(ov)) {
    if (isForbiddenKey(k) || !isPlainObject(v)) return false;
    if (v.color !== undefined && !isValidColorString(v.color)) return false;
    if (v.lineweight !== undefined && (!isFiniteNum(v.lineweight) || v.lineweight < -1)) return false;
    if (v.transparency !== undefined && (!isFiniteNum(v.transparency) || v.transparency < 0 || v.transparency > 1)) return false;
    if (v.visible !== undefined && typeof v.visible !== 'boolean') return false;
    if (v.frozen !== undefined && typeof v.frozen !== 'boolean') return false;
  }
  return true;
}

function isValidConnectionPin(p: unknown): boolean {
  return (
    isPlainObject(p) &&
    typeof p.id === 'string' &&
    p.id.length > 0 &&
    typeof p.name === 'string' &&
    p.name.length > 0 &&
    isValidPoint(p.position) &&
    (p.direction === undefined || p.direction === 'left' || p.direction === 'right' || p.direction === 'up' || p.direction === 'down') &&
    (p.labelTag === undefined || (typeof p.labelTag === 'string' && p.labelTag.length > 0))
  );
}

function validPartsListBinding(binding: unknown): boolean {
  const strings = (v: unknown) => Array.isArray(v) && v.every(x => typeof x === 'string');
  return isPlainObject(binding) && strings(binding.columns) &&
    (binding.ids === undefined || strings(binding.ids)) &&
    (binding.blockNames === undefined || strings(binding.blockNames)) &&
    typeof binding.includeHidden === 'boolean' && typeof binding.blocksOnly === 'boolean' &&
    typeof binding.nested === 'boolean';
}

function isValidEntityRecord(e: unknown, depth = 0): boolean {
  if (depth > MAX_ENTITY_DEPTH) return false;
  if (!isPlainObject(e)) return false;
  if (
    typeof e.id !== 'string' ||
    e.id.length === 0 ||
    typeof e.type !== 'string' ||
    typeof e.layer !== 'string' ||
    !isValidColorString(e.color) ||
    typeof e.linetype !== 'string' ||
    (e.linetypeName !== undefined && (typeof e.linetypeName !== 'string' || e.linetypeName.length > 255)) ||
    !isFiniteNum(e.lineweight) ||
    !isFiniteNum(e.ltscale) ||
    (e.visible !== undefined && typeof e.visible !== 'boolean') ||
    (e.annotative !== undefined && typeof e.annotative !== 'boolean') ||
    (e.transparency !== undefined && (!isFiniteNum(e.transparency) || e.transparency < 0 || e.transparency > 1)) ||
    (e.dxfHandle !== undefined && typeof e.dxfHandle !== 'string') ||
    (e.groupId !== undefined && typeof e.groupId !== 'string') ||
    (e.sectionStyleId !== undefined && typeof e.sectionStyleId !== 'string') ||
    (e.plotStyleName !== undefined && typeof e.plotStyleName !== 'string')
  ) {
    return false;
  }
  if (e.clipPolygon !== undefined && !isValidClipPolygon(e.clipPolygon)) return false;
  if (e.clipOffPolygon !== undefined && !isValidClipPolygon(e.clipOffPolygon)) return false;
  if (e.clipFilter !== undefined && !isValidClipFilter(e.clipFilter)) return false;
  if (e.clipUnreadable !== undefined && typeof e.clipUnreadable !== 'boolean') return false;
  if (
    e.filletMemory !== undefined &&
    (!isPlainObject(e.filletMemory) ||
      (e.filletMemory.kind !== 'fillet' && e.filletMemory.kind !== 'chamfer') ||
      !isValidPoint(e.filletMemory.corner) ||
      typeof e.filletMemory.line1Id !== 'string' ||
      typeof e.filletMemory.line2Id !== 'string' ||
      (e.filletMemory.line1End !== 0 && e.filletMemory.line1End !== 1) ||
      (e.filletMemory.line2End !== 0 && e.filletMemory.line2End !== 1) ||
      !isFiniteNum(e.filletMemory.value1) ||
      (e.filletMemory.value2 !== undefined && !isFiniteNum(e.filletMemory.value2)))
  ) {
    return false;
  }
  if (
    e.slotMeta !== undefined &&
    (!isPlainObject(e.slotMeta) ||
      !isFiniteNum(e.slotMeta.width) ||
      e.slotMeta.width <= 0 ||
      (e.slotMeta.kind !== 'straight' && e.slotMeta.kind !== 'arc') ||
      !isValidPoint(e.slotMeta.center1) ||
      !isValidPoint(e.slotMeta.center2) ||
      (e.slotMeta.arcCenter !== undefined && !isValidPoint(e.slotMeta.arcCenter)))
  ) {
    return false;
  }

  switch (e.type) {
    case 'line':
      return isValidPoint(e.p1) && isValidPoint(e.p2) && (e.rail === undefined ||
        (isPlainObject(e.rail) && validRailName(e.rail.key) && validRailName(e.rail.name)));
    case 'polyline':
      return (
        typeof e.closed === 'boolean' &&
        (e.width === undefined || (isFiniteNum(e.width) && e.width >= 0)) &&
        Array.isArray(e.vertices) &&
        e.vertices.every(
          (v) => isValidPoint(v) && ((v as { bulge?: unknown }).bulge === undefined || isFiniteNum((v as { bulge?: unknown }).bulge)),
        )
      );
    case 'circle':
      return isValidPoint(e.center) && isFiniteNum(e.radius) && e.radius >= 0;
    case 'arc':
      return (
        isValidPoint(e.center) &&
        isFiniteNum(e.radius) &&
        e.radius >= 0 &&
        isFiniteNum(e.startAngle) &&
        isFiniteNum(e.endAngle) &&
        (e.clockwise === undefined || typeof e.clockwise === 'boolean')
      );
    case 'ellipse':
      return (
        isValidPoint(e.center) &&
        isFiniteNum(e.rx) &&
        e.rx >= 0 &&
        isFiniteNum(e.ry) &&
        e.ry >= 0 &&
        isFiniteNum(e.rotation) &&
        (e.startAngle === undefined || isFiniteNum(e.startAngle)) &&
        (e.endAngle === undefined || isFiniteNum(e.endAngle))
      );
    case 'spline':
      return (
        typeof e.closed === 'boolean' &&
        isValidPointArray(e.points) &&
        (e.degree === undefined || (typeof e.degree === 'number' && Number.isInteger(e.degree) && e.degree >= 1)) &&
        (e.knots === undefined || (Array.isArray(e.knots) && e.knots.every(isFiniteNum))) &&
        (e.weights === undefined || (Array.isArray(e.weights) && e.weights.every(isFiniteNum)))
      );
    case 'xline':
    case 'ray':
      return isValidPoint(e.origin) && isValidPoint(e.dir);
    case 'point':
      return isValidPoint(e.position) && (e.angle === undefined || isFiniteNum(e.angle));
    case 'text':
      return (
        isValidPoint(e.position) &&
        typeof e.text === 'string' &&
        isFiniteNum(e.height) &&
        isFiniteNum(e.rotation) &&
        (e.align === undefined || e.align === 'left' || e.align === 'center' || e.align === 'right') &&
        (e.bold === undefined || typeof e.bold === 'boolean') &&
        (e.italic === undefined || typeof e.italic === 'boolean') &&
        (e.styleName === undefined || typeof e.styleName === 'string') &&
        (e.widthFactor === undefined || (isFiniteNum(e.widthFactor) && e.widthFactor > 0)) &&
        (e.obliqueDeg === undefined || isFiniteNum(e.obliqueDeg)) &&
        (e.fieldExpr === undefined || typeof e.fieldExpr === 'string')
      );
    case 'mtext':
      return (
        isValidPoint(e.position) &&
        typeof e.text === 'string' &&
        isFiniteNum(e.height) &&
        isFiniteNum(e.width) &&
        e.width >= 0 &&
        isFiniteNum(e.rotation) &&
        isFiniteNum(e.lineSpacing) &&
        (e.bold === undefined || typeof e.bold === 'boolean') &&
        (e.italic === undefined || typeof e.italic === 'boolean') &&
        (e.backgroundMask === undefined || typeof e.backgroundMask === 'boolean') &&
        (e.styleName === undefined || typeof e.styleName === 'string') &&
        (e.maskColor === undefined || isValidColorString(e.maskColor)) &&
        (e.fieldExpr === undefined || typeof e.fieldExpr === 'string')
      );
    case 'hatch':
      return (
        Array.isArray(e.loops) &&
        e.loops.every(isValidPointArray) &&
        isValidAssociativeBoundary(e.associativeBoundary) &&
        isValidAssociativeLoopGroups(e.associativeLoopGroups) &&
        typeof e.pattern === 'string' &&
        !isForbiddenKey(e.pattern) &&
        isFiniteNum(e.scale) &&
        isFiniteNum(e.angle) &&
        (e.solidOpacity === undefined || (isFiniteNum(e.solidOpacity) && e.solidOpacity >= 0 && e.solidOpacity <= 1))
      );
    case 'gradient':
      return (
        Array.isArray(e.loops) &&
        e.loops.every(isValidPointArray) &&
        isValidAssociativeBoundary(e.associativeBoundary) &&
        isValidAssociativeLoopGroups(e.associativeLoopGroups) &&
        isValidColorString(e.color1) &&
        isValidColorString(e.color2) &&
        typeof e.gradientStyle === 'string' &&
        isFiniteNum(e.angle) &&
        (e.opacity === undefined || (isFiniteNum(e.opacity) && e.opacity >= 0 && e.opacity <= 1))
      );
    case 'region':
      return (
        Array.isArray(e.loops) &&
        e.loops.every(isValidPointArray) &&
        (e.fillOpacity === undefined || (isFiniteNum(e.fillOpacity) && e.fillOpacity >= 0 && e.fillOpacity <= 1))
      );
    case 'dimension':
      return (
        typeof e.dimType === 'string' &&
        isValidPoint(e.p1) &&
        isValidPoint(e.p2) &&
        isValidPoint(e.textPos) &&
        (e.p3 === undefined || isValidPoint(e.p3)) &&
        (e.jogPoint === undefined || isValidPoint(e.jogPoint)) &&
        (e.userTextPos === undefined || isValidPoint(e.userTextPos)) &&
        (e.ordinateAxis === undefined || e.ordinateAxis === 'x' || e.ordinateAxis === 'y') &&
        (e.ordinateOrigin === undefined || isValidPoint(e.ordinateOrigin)) &&
        (e.ordinateRotation === undefined || isFiniteNum(e.ordinateRotation)) &&
        (e.extensionAngle === undefined || isFiniteNum(e.extensionAngle)) &&
        (e.ordinatePlain === undefined || typeof e.ordinatePlain === 'boolean') &&
        (e.rotation === undefined || isFiniteNum(e.rotation)) &&
        (e.dimScale === undefined || (isFiniteNum(e.dimScale) && e.dimScale > 0)) &&
        (e.styleName === undefined || typeof e.styleName === 'string') &&
        (e.styleOverrides === undefined || isValidDimStyleFields(e.styleOverrides, false)) &&
        (e.textOverride === undefined || typeof e.textOverride === 'string') &&
        (e.breaks === undefined || isValidPointArray(e.breaks)) &&
        (e.arcExtent === undefined || (isPlainObject(e.arcExtent) && isFiniteNum(e.arcExtent.start) && isFiniteNum(e.arcExtent.end))) &&
        (e.holeCountRefs === undefined || (Array.isArray(e.holeCountRefs) && e.holeCountRefs.every((id) => typeof id === 'string'))) &&
        (e.holePartIds === undefined || (Array.isArray(e.holePartIds) && e.holePartIds.every((id) => typeof id === 'string')))
      );
    case 'tolerance':
      return (
        isValidPoint(e.position) &&
        isFiniteNum(e.height) &&
        typeof e.symbol === 'string' &&
        !isForbiddenKey(e.symbol) &&
        (e.diameterSymbol === undefined || typeof e.diameterSymbol === 'boolean') &&
        typeof e.toleranceValue === 'string' &&
        typeof e.materialCondition === 'string' &&
        (e.datum1 === undefined || typeof e.datum1 === 'string') &&
        (e.datum2 === undefined || typeof e.datum2 === 'string') &&
        (e.datum3 === undefined || typeof e.datum3 === 'string') &&
        (e.rotation === undefined || isFiniteNum(e.rotation)) &&
        (e.extraRows === undefined || (Array.isArray(e.extraRows) && e.extraRows.every((r) => typeof r === 'string'))) &&
        (e.rawRows === undefined ||
          (Array.isArray(e.rawRows) &&
            e.rawRows.every((row) => Array.isArray(row) && row.every((cell) => typeof cell === 'string'))))
      );
    case 'arctext':
      return (
        isValidPoint(e.center) &&
        isFiniteNum(e.radius) &&
        e.radius >= 0 &&
        isFiniteNum(e.startAngle) &&
        isFiniteNum(e.endAngle) &&
        typeof e.text === 'string' &&
        isFiniteNum(e.height) &&
        (e.side === 'convex' || e.side === 'concave') &&
        (e.offsetFromArc === undefined || isFiniteNum(e.offsetFromArc))
      );
    case 'leader':
      return (
        isValidPointArray(e.points) &&
        typeof e.text === 'string' &&
        isFiniteNum(e.textHeight) &&
        (e.arrowSize === undefined || isFiniteNum(e.arrowSize)) &&
        (e.textRotation === undefined || isFiniteNum(e.textRotation)) &&
        (e.blockName === undefined || typeof e.blockName === 'string') &&
        (e.extraLeaders === undefined || (Array.isArray(e.extraLeaders) && e.extraLeaders.every(isValidPointArray))) &&
        (e.styleName === undefined || typeof e.styleName === 'string') &&
        (e.fontFamily === undefined || e.fontFamily === 'sans' || e.fontFamily === 'mono' || e.fontFamily === 'serif') &&
        (e.widthFactor === undefined || (isFiniteNum(e.widthFactor) && e.widthFactor > 0)) &&
        (e.obliqueDeg === undefined || isFiniteNum(e.obliqueDeg)) &&
        (e.bold === undefined || typeof e.bold === 'boolean') &&
        (e.italic === undefined || typeof e.italic === 'boolean')
      );
    case 'insert':
      return (
        typeof e.blockName === 'string' &&
        !isForbiddenKey(e.blockName) &&
        isValidPoint(e.position) &&
        isFiniteNum(e.scaleX) &&
        isFiniteNum(e.scaleY) &&
        isFiniteNum(e.rotation) &&
        (e.attributes === undefined ||
          (isPlainObject(e.attributes) && Object.values(e.attributes).every((v) => typeof v === 'string'))) &&
        (e.attributeTags === undefined ||
          (isPlainObject(e.attributeTags) && Object.values(e.attributeTags).every((v) => typeof v === 'string'))) &&
        (e.exactAttributes === undefined || typeof e.exactAttributes === 'boolean') &&
        (e.attributeOverrides === undefined ||
          (isPlainObject(e.attributeOverrides) &&
            Object.values(e.attributeOverrides).every(
              (ov) =>
                isPlainObject(ov) &&
                (ov.position === undefined || isValidPoint(ov.position)) &&
                (ov.height === undefined || isFiniteNum(ov.height)) &&
                (ov.rotation === undefined || isFiniteNum(ov.rotation)) &&
                (ov.align === undefined || ov.align === 'left' || ov.align === 'center' || ov.align === 'right') &&
                (ov.invisible === undefined || typeof ov.invisible === 'boolean') &&
                (ov.widthFactor === undefined || (isFiniteNum(ov.widthFactor) && ov.widthFactor > 0)) &&
                (ov.obliqueDeg === undefined || isFiniteNum(ov.obliqueDeg)) &&
                (ov.layer === undefined || typeof ov.layer === 'string') &&
                (ov.styleName === undefined || typeof ov.styleName === 'string') &&
                (ov.color === undefined || isValidColorString(ov.color)),
            ))) &&
        (e.dynamicValues === undefined ||
          (isPlainObject(e.dynamicValues) &&
            (e.dynamicValues.stretchX === undefined || isFiniteNum(e.dynamicValues.stretchX)) &&
            (e.dynamicValues.stretchY === undefined || isFiniteNum(e.dynamicValues.stretchY)) &&
            (e.dynamicValues.flipX === undefined || typeof e.dynamicValues.flipX === 'boolean') &&
            (e.dynamicValues.flipY === undefined || typeof e.dynamicValues.flipY === 'boolean') &&
            (e.dynamicValues.extraRotation === undefined || isFiniteNum(e.dynamicValues.extraRotation)) &&
            (e.dynamicValues.visibilityState === undefined || typeof e.dynamicValues.visibilityState === 'string')))
      );
    case 'donut':
      return (
        isValidPoint(e.center) &&
        isFiniteNum(e.innerRadius) &&
        e.innerRadius >= 0 &&
        isFiniteNum(e.outerRadius) &&
        e.outerRadius >= 0
      );
    case 'wipeout':
      return isValidPointArray(e.points) && typeof e.showFrame === 'boolean';
    case 'table':
      return (
        isValidPoint(e.position) &&
        Number.isInteger(e.rows) &&
        (e.rows as number) >= 0 &&
        (e.bomBinding === undefined ? (e.rows as number) <= 5000 :
          // A complete grouped list may exceed the static table limit. Require real, dense rows.
          validPartsListBinding(e.bomBinding) && Array.isArray(e.cells) && e.cells.length === e.rows &&
          e.cells.every(row => Array.isArray(row) && row.length === e.cols)) &&
        Number.isInteger(e.cols) &&
        (e.cols as number) >= 0 &&
        (e.cols as number) <= 1000 &&
        isFiniteNum(e.textHeight) &&
        e.textHeight > 0 &&
        (e.title === undefined || typeof e.title === 'string') &&
        Array.isArray(e.colWidths) &&
        e.colWidths.every(isFiniteNum) &&
        Array.isArray(e.rowHeights) &&
        e.rowHeights.every(isFiniteNum) &&
        Array.isArray(e.cells) &&
        e.cells.every((row) => Array.isArray(row) && row.every((cell) => typeof cell === 'string')) &&
        (e.dataLinkMeta === undefined ||
          (isPlainObject(e.dataLinkMeta) &&
            typeof e.dataLinkMeta.sourceName === 'string' &&
            (e.dataLinkMeta.sessionSourceId === undefined || typeof e.dataLinkMeta.sessionSourceId === 'string') &&
            (e.dataLinkMeta.format === 'csv' || e.dataLinkMeta.format === 'tsv' || e.dataLinkMeta.format === 'xlsx') &&
            (e.dataLinkMeta.sheetName === undefined || typeof e.dataLinkMeta.sheetName === 'string') &&
            (e.dataLinkMeta.lastSyncedAt === undefined || typeof e.dataLinkMeta.lastSyncedAt === 'string') &&
            (e.dataLinkMeta.rowCount === undefined || (Number.isInteger(e.dataLinkMeta.rowCount) && (e.dataLinkMeta.rowCount as number) >= 0)) &&
            (e.dataLinkMeta.colCount === undefined || (Number.isInteger(e.dataLinkMeta.colCount) && (e.dataLinkMeta.colCount as number) >= 0))))
      );
    case 'mline':
      return (
        isValidPointArray(e.points) &&
        isFiniteNum(e.width) &&
        typeof e.closed === 'boolean' &&
        typeof e.caps === 'boolean' &&
        (e.joints === undefined || (Array.isArray(e.joints) && e.joints.every((j: unknown) =>
          isPlainObject(j) && typeof j.branch === 'string' && typeof j.host === 'string' &&
          (j.end === 0 || j.end === 1) && isFiniteNum(j.segment) && Number.isInteger(j.segment) && j.segment >= 0))) &&
        (e.openings === undefined ||
          (Array.isArray(e.openings) &&
            e.openings.every(
              (o: unknown) =>
                isPlainObject(o) &&
                typeof o.id === 'string' &&
                typeof o.insertId === 'string' &&
                isFiniteNum(o.segmentIndex) &&
                isFiniteNum(o.offsetAlong) &&
                isFiniteNum(o.width) &&
                o.width > 0,
            )))
      );
    case 'image':
      return (
        isValidPoint(e.position) &&
        isFiniteNum(e.width) &&
        e.width >= 0 &&
        isFiniteNum(e.height) &&
        e.height >= 0 &&
        isFiniteNum(e.rotation) &&
        isFiniteNum(e.opacity) &&
        e.opacity >= 0 &&
        e.opacity <= 1 &&
        (e.underlay === undefined || typeof e.underlay === 'boolean') &&
        isValidImageDataUrl(e.dataUrl) &&
        // billede-i-dxf-01: the linked picture file and its pixel size, when read from a DXF or DWG.
        (e.file === undefined || typeof e.file === 'string') &&
        (e.pixels === undefined || (isPlainObject(e.pixels) && isFiniteNum(e.pixels.w) && e.pixels.w > 0 && isFiniteNum(e.pixels.h) && e.pixels.h > 0))
      );
    case 'xref':
      return (
        (e.sourceUnit === undefined || (typeof e.sourceUnit === 'string' && VALID_UNITS.has(e.sourceUnit))) &&
        (e.linetypeUnitFactor === undefined || (isFiniteNum(e.linetypeUnitFactor) && e.linetypeUnitFactor > 0)) &&
        typeof e.name === 'string' &&
        typeof e.fileName === 'string' &&
        isValidPoint(e.position) &&
        isFiniteNum(e.scaleX) &&
        isFiniteNum(e.scaleY) &&
        isFiniteNum(e.rotation) &&
        isFiniteNum(e.opacity) &&
        e.opacity >= 0 &&
        e.opacity <= 1 &&
        typeof e.loaded === 'boolean' &&
        isValidLayerOverrideMap(e.layerOverrides) &&
        (e.layers === undefined || (Array.isArray(e.layers) && e.layers.every(isValidLayerRecord))) &&
        Array.isArray(e.entities) &&
        e.entities.every((child: unknown) => isValidEntityRecord(child, depth + 1))
      );
    case 'pdfunderlay':
      return (
        typeof e.name === 'string' &&
        typeof e.fileName === 'string' &&
        isValidPoint(e.position) &&
        isFiniteNum(e.scale) &&
        e.scale > 0 &&
        isFiniteNum(e.rotation) &&
        (e.mirrored === undefined || typeof e.mirrored === 'boolean') &&
        isFiniteNum(e.opacity) &&
        e.opacity >= 0 &&
        e.opacity <= 1 &&
        isFiniteNum(e.width) &&
        e.width >= 0 &&
        isFiniteNum(e.height) &&
        e.height >= 0 &&
        Array.isArray(e.pages) &&
        e.pages.length >= 1 &&
        Number.isInteger(e.pageNumber) &&
        (e.pageNumber as number) >= 1 &&
        (e.pageNumber as number) <= e.pages.length &&
        Number.isInteger(e.pageCount) &&
        e.pageCount === e.pages.length &&
        (e.pageDimensions === undefined ||
          (Array.isArray(e.pageDimensions) &&
            e.pageDimensions.length === e.pages.length &&
            e.pageDimensions.every(
              (d: unknown) =>
                isPlainObject(d) &&
                isFiniteNum(d.width) &&
                (d.width as number) > 0 &&
                isFiniteNum(d.height) &&
                (d.height as number) > 0,
            ))) &&
        typeof e.showFrame === 'boolean' &&
        typeof e.snapEnabled === 'boolean' &&
        (e.previewDataUrl === undefined || isValidImageDataUrl(e.previewDataUrl)) &&
        e.pages.every(
          (pg: unknown) =>
            Array.isArray(pg) && pg.every((child: unknown) => isValidEntityRecord(child, depth + 1)),
        )
      );
    default:
      return false;
  }
}

function isValidBlockDefinitionRecord(k: string, blk: unknown, depth = 0): boolean {
  if (depth > MAX_ENTITY_DEPTH) return false;
  return (
    !isForbiddenKey(k) &&
    isPlainObject(blk) &&
    typeof blk.name === 'string' &&
    blk.name.length > 0 &&
    !isForbiddenKey(blk.name) &&
    Array.isArray(blk.entities) &&
    blk.entities.every((ent: unknown) => isValidEntityRecord(ent, depth + 1)) &&
    isValidPoint(blk.basePoint) &&
    (blk.attDefs === undefined || (Array.isArray(blk.attDefs) && blk.attDefs.every(isValidBlockAttDef))) &&
    (blk.suppressAttributes === undefined || typeof blk.suppressAttributes === 'boolean') &&
    (blk.dynamicParams === undefined ||
      (Array.isArray(blk.dynamicParams) && blk.dynamicParams.every(isValidDynamicParam))) &&
    (blk.connectionPins === undefined ||
      (Array.isArray(blk.connectionPins) && blk.connectionPins.every(isValidConnectionPin))) &&
    (blk.autoWipeout === undefined || typeof blk.autoWipeout === 'boolean') &&
    (blk.units === undefined || (typeof blk.units === 'string' && VALID_UNITS.has(blk.units))) &&
    (blk.visibilityStates === undefined ||
      (Array.isArray(blk.visibilityStates) && blk.visibilityStates.every((s: unknown) => typeof s === 'string')))
  );
}

function isValidBlockAttDef(ad: unknown): boolean {
  return (
    isPlainObject(ad) &&
    typeof ad.tag === 'string' &&
    typeof ad.prompt === 'string' &&
    typeof ad.defaultValue === 'string' &&
    isValidPoint(ad.position) &&
    isFiniteNum(ad.height) &&
    (ad.rotation === undefined || isFiniteNum(ad.rotation)) &&
    (ad.align === undefined || ad.align === 'left' || ad.align === 'center' || ad.align === 'right') &&
    (ad.invisible === undefined || typeof ad.invisible === 'boolean') &&
    (ad.constant === undefined || typeof ad.constant === 'boolean') &&
    (ad.otherFlags === undefined || (Number.isInteger(ad.otherFlags) && (ad.otherFlags as number) >= 0)) &&
    (ad.layer === undefined || typeof ad.layer === 'string') &&
    (ad.styleName === undefined || typeof ad.styleName === 'string') &&
    (ad.widthFactor === undefined || (isFiniteNum(ad.widthFactor) && ad.widthFactor > 0)) &&
    (ad.obliqueDeg === undefined || isFiniteNum(ad.obliqueDeg)) &&
    (ad.color === undefined || isValidColorString(ad.color))
  );
}

function isValidDynamicParam(dp: unknown): boolean {
  if (
    !isPlainObject(dp) ||
    typeof dp.id !== 'string' ||
    typeof dp.kind !== 'string' ||
    typeof dp.name !== 'string' ||
    !isValidPoint(dp.position)
  ) {
    return false;
  }
  if (dp.states !== undefined) {
    if (
      !isPlainObject(dp.states) ||
      !Object.values(dp.states).every(
        (arr) => Array.isArray(arr) && arr.every((idx) => typeof idx === 'number' && Number.isInteger(idx) && idx >= 0),
      )
    ) {
      return false;
    }
  }
  return true;
}

function isValidDimStyleFields(ds: unknown, requireAll: boolean): boolean {
  if (!isPlainObject(ds)) return false;
  if (requireAll ? typeof ds.name !== 'string' : ds.name !== undefined && typeof ds.name !== 'string') return false;
  if (requireAll ? !isFiniteNum(ds.textHeight) : ds.textHeight !== undefined && !isFiniteNum(ds.textHeight)) return false;
  if (
    ds.precision !== undefined &&
    (typeof ds.precision !== 'number' || !Number.isInteger(ds.precision) || ds.precision < 0 || ds.precision > 10)
  ) {
    return false;
  }
  if (requireAll && ds.precision === undefined) return false;
  if (ds.unitSuffix !== undefined && typeof ds.unitSuffix !== 'string') return false;
  if (ds.arrowSize !== undefined && (!isFiniteNum(ds.arrowSize) || ds.arrowSize < 0)) return false;
  if (ds.extOffset !== undefined && !isFiniteNum(ds.extOffset)) return false;
  if (ds.extExtend !== undefined && !isFiniteNum(ds.extExtend)) return false;
  if (ds.lineIncrement !== undefined && (!isFiniteNum(ds.lineIncrement) || ds.lineIncrement < 0)) return false;
  if (ds.scale !== undefined && (!isFiniteNum(ds.scale) || ds.scale <= 0)) return false;
  if (ds.textColor !== undefined && !isValidColorString(ds.textColor)) return false;
  if (ds.lineColor !== undefined && !isValidColorString(ds.lineColor)) return false;
  if (ds.tickStyle !== undefined && ds.tickStyle !== 'arrow' && ds.tickStyle !== 'archtick' && ds.tickStyle !== 'dot') return false;
  if (ds.altUnits !== undefined && typeof ds.altUnits !== 'boolean') return false;
  if (ds.suppressExt1 !== undefined && typeof ds.suppressExt1 !== 'boolean') return false;
  if (ds.suppressExt2 !== undefined && typeof ds.suppressExt2 !== 'boolean') return false;
  if (ds.altScale !== undefined && (!isFiniteNum(ds.altScale) || ds.altScale <= 0)) return false;
  if (ds.altSuffix !== undefined && typeof ds.altSuffix !== 'string') return false;
  if (ds.altPrecision !== undefined && (typeof ds.altPrecision !== 'number' || !Number.isInteger(ds.altPrecision) || ds.altPrecision < 0 || ds.altPrecision > 8)) return false;
  if (ds.altPost !== undefined && typeof ds.altPost !== 'string') return false;
  if (ds.dimPost !== undefined && typeof ds.dimPost !== 'string') return false;
  if (
    ds.toleranceMode !== undefined &&
    ds.toleranceMode !== 'none' &&
    ds.toleranceMode !== 'symmetrical' &&
    ds.toleranceMode !== 'deviation' &&
    ds.toleranceMode !== 'limits'
  ) {
    return false;
  }
  if (ds.toleranceUpper !== undefined && !isFiniteNum(ds.toleranceUpper)) return false;
  if (ds.toleranceLower !== undefined && !isFiniteNum(ds.toleranceLower)) return false;
  if (ds.tolerancePrecision !== undefined && (typeof ds.tolerancePrecision !== 'number' || !Number.isInteger(ds.tolerancePrecision) || ds.tolerancePrecision < 0 || ds.tolerancePrecision > 8)) return false;
  if (ds.angularUnitFormat !== undefined && ds.angularUnitFormat !== 0 && ds.angularUnitFormat !== 1 && ds.angularUnitFormat !== 2 && ds.angularUnitFormat !== 3) return false;
  if (ds.angularPrecision !== undefined && (typeof ds.angularPrecision !== 'number' || !Number.isInteger(ds.angularPrecision) || ds.angularPrecision < -1 || ds.angularPrecision > 8)) return false;
  if (ds.angularZeroSuppression !== undefined && (typeof ds.angularZeroSuppression !== 'number' || !Number.isInteger(ds.angularZeroSuppression) || ds.angularZeroSuppression < 0 || ds.angularZeroSuppression > 3)) return false;
  if (ds.linearFactor !== undefined && !isFiniteNum(ds.linearFactor)) return false;
  if (ds.roundOff !== undefined && (!isFiniteNum(ds.roundOff) || ds.roundOff < 0)) return false;
  if (ds.fractionFormat !== undefined && ![0, 1, 2].includes(ds.fractionFormat as number)) return false;
  if (ds.unitFormat !== undefined && (typeof ds.unitFormat !== 'number' || !Number.isInteger(ds.unitFormat) || ds.unitFormat < 1 || ds.unitFormat > 6)) return false;
  if (ds.zeroSuppression !== undefined && (typeof ds.zeroSuppression !== 'number' || !Number.isInteger(ds.zeroSuppression) || ds.zeroSuppression < 0 || ds.zeroSuppression > 31)) return false;
  if (ds.decimalSeparator !== undefined && ds.decimalSeparator !== '.' && ds.decimalSeparator !== ',') return false;
  // Where a moved or narrow value goes (maal-tekst-udenfor-01)
  if (ds.textMove !== undefined && ds.textMove !== 0 && ds.textMove !== 1 && ds.textMove !== 2) return false;
  if (ds.fit !== undefined && ds.fit !== 0 && ds.fit !== 1 && ds.fit !== 2 && ds.fit !== 3) return false;
  if (ds.textInside !== undefined && typeof ds.textInside !== 'boolean') return false;
  if (ds.lineInside !== undefined && typeof ds.lineInside !== 'boolean') return false;
  return true;
}

/** DXF groups as a file wrote them: `[code, text]`, at most `max`. */
function isValidRawPairs(v: unknown, max: number): boolean {
  return Array.isArray(v) && v.length <= max && v.every((p) => Array.isArray(p) && p.length === 2
    && typeof p[0] === 'number' && Number.isInteger(p[0]) && p[0] >= 0 && p[0] <= 1071
    && typeof p[1] === 'string' && p[1].length <= 4096);
}

/** `DrawingSettings.linetypeDefinitions` (linjetyper-bevares-01). */
function isValidLinetypeDefinitions(v: unknown): boolean {
  if (!isPlainObject(v)) return false;
  const entries = Object.entries(v);
  if (entries.length > 4096) return false;
  for (const [k, d] of entries) {
    if (isForbiddenKey(k) || k.length > 255 || !isPlainObject(d)) return false;
    if (d.name !== undefined && (typeof d.name !== 'string' || d.name.length > 255)) return false;
    if (d.description !== undefined && (typeof d.description !== 'string' || d.description.length > 4096)) return false;
    if (d.complex !== undefined) {
      const c = d.complex;
      if (!isPlainObject(c)) return false;
      if (c.pairs !== undefined && !isValidRawPairs(c.pairs, 2048)) return false;
      if (c.styles !== undefined && !(Array.isArray(c.styles) && c.styles.length <= 64 && c.styles.every((st) =>
        isPlainObject(st) && typeof st.name === 'string' && st.name.length <= 255 && isValidRawPairs(st.pairs, 256)))) return false;
    }
  }
  return true;
}

function isValidDrawingSettings(s: unknown): boolean {
  if (!isPlainObject(s)) return false;
  if (s.units !== undefined && (typeof s.units !== 'string' || !VALID_UNITS.has(s.units))) return false;
  if (s.lengthFormat !== undefined && ![1, 2, 3, 4, 5].includes(s.lengthFormat as number)) return false;
  if (s.precision !== undefined && (typeof s.precision !== 'number' || !Number.isInteger(s.precision) || s.precision < 0 || s.precision > 10)) return false;
  const boolKeys = [
    'gridVisible',
    'snapEnabled',
    'isometricSnap',
    'ortho',
    'polar',
    'osnapEnabled',
    'otrack',
    'dynInput',
    'showLineweights',
    'wipeoutFrame',
    'showConstraints',
    'inferConstraints',
    'autoDimConstraints',
  ];
  for (const k of boolKeys) {
    if (s[k] !== undefined && typeof s[k] !== 'boolean') return false;
  }
  if (s.isoplane !== undefined && s.isoplane !== 'left' && s.isoplane !== 'top' && s.isoplane !== 'right') return false;
  if (s.gridSpacing !== undefined && (!isFiniteNum(s.gridSpacing) || s.gridSpacing <= 0 || s.gridSpacing > 1e9)) return false;
  if (s.gridMajorEvery !== undefined && (typeof s.gridMajorEvery !== 'number' || !Number.isInteger(s.gridMajorEvery) || s.gridMajorEvery < 2 || s.gridMajorEvery > 1000)) return false;
  if (s.snapSpacing !== undefined && (!isFiniteNum(s.snapSpacing) || s.snapSpacing <= 0 || s.snapSpacing > 1e9)) return false;
  if (s.polarAngleDeg !== undefined && (!isFiniteNum(s.polarAngleDeg) || s.polarAngleDeg <= 0 || s.polarAngleDeg > 360)) return false;
  if (s.osnapModes !== undefined) {
    if (!isPlainObject(s.osnapModes)) return false;
    for (const [k, v] of Object.entries(s.osnapModes)) {
      if (isForbiddenKey(k) || typeof v !== 'boolean') return false;
    }
  }
  if (s.ltscale !== undefined && (!isFiniteNum(s.ltscale) || s.ltscale <= 0 || s.ltscale > 1e6)) return false;
  if (s.linetypeUnits !== undefined && s.linetypeUnits !== 'paper' && s.linetypeUnits !== 'drawing') return false;
  if (s.psltscale !== undefined && typeof s.psltscale !== 'boolean') return false;
  if (s.linetypeModelScale !== undefined && (!isFiniteNum(s.linetypeModelScale) || s.linetypeModelScale <= 0 || s.linetypeModelScale > 1e6)) return false;
  if (s.linetypePatterns !== undefined) {
    if (!isPlainObject(s.linetypePatterns)) return false;
    const entries = Object.entries(s.linetypePatterns);
    if (entries.length > 4096) return false;
    for (const [k, v] of entries) {
      if (isForbiddenKey(k) || k.length > 255 || !Array.isArray(v) || v.length > 64 || !v.every((x) => isFiniteNum(x))) return false;
    }
  }
  if (s.linetypeDefinitions !== undefined && !isValidLinetypeDefinitions(s.linetypeDefinitions)) return false;
  if (s.pdmode !== undefined && (typeof s.pdmode !== 'number' || !Number.isInteger(s.pdmode) || s.pdmode < 0 || s.pdmode > 100)) return false;
  if (s.pdsize !== undefined && (!isFiniteNum(s.pdsize) || s.pdsize < -1000 || s.pdsize > 1e6)) return false;
  for (const k of ['filletRadius', 'chamferDist1', 'chamferDist2', 'offsetDist', 'donutInner', 'donutOuter']) {
    if (s[k] !== undefined && (!isFiniteNum(s[k]) || (s[k] as number) < 0 || (s[k] as number) > 1e9)) return false;
  }
  if (s.hatchPattern !== undefined && (typeof s.hatchPattern !== 'string' || isForbiddenKey(s.hatchPattern))) return false;
  if (s.dimLayer !== undefined && (typeof s.dimLayer !== 'string' || s.dimLayer.length > 255)) return false;
  if (s.hatchScale !== undefined && (!isFiniteNum(s.hatchScale) || s.hatchScale <= 0 || s.hatchScale > 1e6)) return false;
  if (s.hatchAngle !== undefined && !isFiniteNum(s.hatchAngle)) return false;
  if (s.textHeight !== undefined && (!isFiniteNum(s.textHeight) || s.textHeight <= 0 || s.textHeight > 1e9)) return false;
  if (s.polygonSides !== undefined && (typeof s.polygonSides !== 'number' || !Number.isInteger(s.polygonSides) || s.polygonSides < 3 || s.polygonSides > 1024)) return false;
  if (s.slotWidth !== undefined && (!isFiniteNum(s.slotWidth) || s.slotWidth <= 0)) return false;
  if (s.mlineWidth !== undefined && (!isFiniteNum(s.mlineWidth) || s.mlineWidth <= 0 || s.mlineWidth > 1e9)) return false;
  if (s.mlineJustification !== undefined && s.mlineJustification !== 'top' && s.mlineJustification !== 'zero' && s.mlineJustification !== 'bottom') return false;
  if (s.annotativeScale !== undefined && (!isFiniteNum(s.annotativeScale) || s.annotativeScale <= 0 || s.annotativeScale > 1e6)) return false;
  if (s.defaultTransparency !== undefined && (!isFiniteNum(s.defaultTransparency) || s.defaultTransparency < 0 || s.defaultTransparency > 1)) return false;
  if (s.currentLinetype !== undefined && (typeof s.currentLinetype !== 'string' || s.currentLinetype.length > 64)) return false;
  if (s.osmode !== undefined && (typeof s.osmode !== 'number' || !Number.isInteger(s.osmode) || s.osmode < 0 || s.osmode > 32767)) return false;
  if (s.autosnap !== undefined && (typeof s.autosnap !== 'number' || !Number.isInteger(s.autosnap) || s.autosnap < 0 || s.autosnap > 63)) return false;
  if (s.dynmode !== undefined && (typeof s.dynmode !== 'number' || !Number.isInteger(s.dynmode) || s.dynmode < -3 || s.dynmode > 3)) return false;
  if (s.cmdecho !== undefined && (typeof s.cmdecho !== 'number' || !Number.isInteger(s.cmdecho) || (s.cmdecho !== 0 && s.cmdecho !== 1))) return false;
  return true;
}

/**
 * Autosave restore: the document plus the tab file name stored with it by `serializeProject` /
 * `serializeProjectChunks` (only a plain file name is accepted; anything else is ignored).
 */
export function deserializeAutosaveProject(
  jsonText: string,
  fallbackName = 'Opened_Drawing',
): { doc: CadDocument; sourceFileName?: string } {
  const raw: unknown = JSON.parse(jsonText);
  const doc = projectFromParsedJson(raw, fallbackName);
  const name = isPlainObject(raw) ? raw.sourceFileName : undefined;
  const sourceFileName =
    typeof name === 'string' && name.length > 0 && name.length <= 255 && !/[\\/:*?"<>|\u0000-\u001f]/.test(name) ? name : undefined;
  return sourceFileName ? { doc, sourceFileName } : { doc };
}

export function deserializeProject(jsonText: string, fallbackName = 'Opened_Drawing'): CadDocument {
  return projectFromParsedJson(JSON.parse(jsonText), fallbackName);
}

// `raw` is untrusted parsed JSON; every member is validated below before use.
function projectFromParsedJson(raw: any, fallbackName: string): CadDocument {
  if (isPlainObject(raw) && raw.document !== undefined) {
    if (
      raw.schemaVersion !== undefined &&
      (typeof raw.schemaVersion !== 'number' ||
        !Number.isInteger(raw.schemaVersion) ||
        raw.schemaVersion < 1 ||
        raw.schemaVersion > 4)
    ) {
      throw new Error(`Unsupported Free2dCad (.f2d) schemaVersion: ${String(raw.schemaVersion)}.`);
    }
  }
  const src = raw?.document ?? raw;
  if (!isPlainObject(src) || !Array.isArray(src.entities) || !src.entities.every((e: unknown) => isValidEntityRecord(e, 0))) {
    throw new Error('Invalid Free2dCad (.f2d) project file.');
  }
  if (src.layers !== undefined && (!Array.isArray(src.layers) || !src.layers.every(isValidLayerRecord))) {
    throw new Error('Invalid Free2dCad (.f2d) project layers.');
  }
  if (
    src.layouts !== undefined &&
    (!Array.isArray(src.layouts) ||
      src.layouts.some(
        (lay: unknown) =>
          !isPlainObject(lay) ||
          typeof lay.id !== 'string' ||
          typeof lay.name !== 'string' ||
          (lay.paperSize !== undefined && (typeof lay.paperSize !== 'string' || !VALID_PAPER_SIZES.has(lay.paperSize))) ||
          (lay.orientation !== undefined && lay.orientation !== 'landscape' && lay.orientation !== 'portrait') ||
          (lay.scale !== undefined && (!isFiniteNum(lay.scale) || lay.scale < 0)) ||
          (lay.templateScale !== undefined && (!isFiniteNum(lay.templateScale) || lay.templateScale <= 0)) ||
          (lay.monochrome !== undefined && typeof lay.monochrome !== 'boolean') ||
          (lay.showSheetBorder !== undefined && typeof lay.showSheetBorder !== 'boolean') ||
          (lay.sheetFraction !== undefined && typeof lay.sheetFraction !== 'boolean') ||
          (lay.showTitleBlock !== undefined && typeof lay.showTitleBlock !== 'boolean') ||
          (lay.title !== undefined && typeof lay.title !== 'string') ||
          (lay.author !== undefined && typeof lay.author !== 'string') ||
          (lay.drawingNumber !== undefined && typeof lay.drawingNumber !== 'string') ||
          (lay.revision !== undefined && typeof lay.revision !== 'string') ||
          (lay.material !== undefined && typeof lay.material !== 'string') ||
          (lay.includeLayers !== undefined && typeof lay.includeLayers !== 'boolean') ||
          (lay.pdfA !== undefined && typeof lay.pdfA !== 'boolean') ||
          (lay.tiledPrint !== undefined && typeof lay.tiledPrint !== 'boolean') ||
          (lay.tileOverlapMm !== undefined && (!isFiniteNum(lay.tileOverlapMm) || lay.tileOverlapMm < 0 || lay.tileOverlapMm > 100)) ||
          (lay.tileCropMarks !== undefined && typeof lay.tileCropMarks !== 'boolean') ||
          (lay.tileScale !== undefined && (!isFiniteNum(lay.tileScale) || lay.tileScale <= 0)) ||
          (lay.pageMargin !== undefined && lay.pageMargin !== 'standard' && lay.pageMargin !== 'full') ||
          (lay.paperEntities !== undefined &&
            (!Array.isArray(lay.paperEntities) || !lay.paperEntities.every((ent: unknown) => isValidEntityRecord(ent, 0)))) ||
          (lay.viewports !== undefined &&
            (!Array.isArray(lay.viewports) || !lay.viewports.every(isValidViewportRecord))),
      ))
  ) {
    throw new Error('Invalid Free2dCad (.f2d) project layouts.');
  }
  if (
    src.blocks !== undefined &&
    (!isPlainObject(src.blocks) ||
      Object.entries(src.blocks).some(([k, blk]: [string, unknown]) => !isValidBlockDefinitionRecord(k, blk, 0)))
  ) {
    throw new Error('Invalid Free2dCad (.f2d) project blocks.');
  }
  if (
    src.groups !== undefined &&
    (!isPlainObject(src.groups) ||
      Object.values(src.groups).some((g: unknown) => !isPlainObject(g) || typeof g.name !== 'string'))
  ) {
    throw new Error('Invalid Free2dCad (.f2d) project groups.');
  }
  if (
    src.traces !== undefined &&
    (!Array.isArray(src.traces) ||
      src.traces.some(
        (tr: unknown) =>
          !isPlainObject(tr) ||
          typeof tr.id !== 'string' ||
          typeof tr.name !== 'string' ||
          (tr.author !== undefined && typeof tr.author !== 'string') ||
          (tr.visible !== undefined && typeof tr.visible !== 'boolean') ||
          !Array.isArray(tr.entities) ||
          !tr.entities.every((ent: unknown) => isValidEntityRecord(ent, 0)),
      ))
  ) {
    throw new Error('Invalid Free2dCad (.f2d) project traces.');
  }
  if (
    src.layerStates !== undefined &&
    (!Array.isArray(src.layerStates) ||
      src.layerStates.some(
        (ls: unknown) =>
          !isPlainObject(ls) ||
          typeof ls.id !== 'string' ||
          typeof ls.name !== 'string' ||
          !Array.isArray(ls.layers) ||
          !ls.layers.every(isValidLayerRecord),
      ))
  ) {
    throw new Error('Invalid Free2dCad (.f2d) project layer states.');
  }
  if (src.dimStyle !== undefined && !isValidDimStyleFields(src.dimStyle, false)) {
    throw new Error('Invalid Free2dCad (.f2d) project dimension style.');
  }
  if (
    src.dimStyles !== undefined &&
    (!Array.isArray(src.dimStyles) || src.dimStyles.some((ds: unknown) => !isValidDimStyleFields(ds, true)))
  ) {
    throw new Error('Invalid Free2dCad (.f2d) project dimension styles.');
  }
  if (src.settings !== undefined && !isValidDrawingSettings(src.settings)) {
    throw new Error('Invalid Free2dCad (.f2d) project settings.');
  }
  if (
    src.customAliases !== undefined &&
    (!isPlainObject(src.customAliases) ||
      Object.entries(src.customAliases).some(([k, target]) => isForbiddenKey(k) || typeof target !== 'string'))
  ) {
    throw new Error('Invalid Free2dCad (.f2d) project custom aliases.');
  }
  if (
    src.textStyles !== undefined &&
    (!Array.isArray(src.textStyles) ||
      src.textStyles.some(
        (ts: unknown) =>
          !isPlainObject(ts) ||
          typeof ts.name !== 'string' ||
          typeof ts.fontFamily !== 'string' ||
          !isFiniteNum(ts.height) ||
          !isFiniteNum(ts.widthFactor) ||
          !isFiniteNum(ts.obliqueDeg) ||
          typeof ts.bold !== 'boolean' ||
          typeof ts.italic !== 'boolean',
      ))
  ) {
    throw new Error('Invalid Free2dCad (.f2d) project text styles.');
  }
  if (
    src.namedViews !== undefined &&
    (!Array.isArray(src.namedViews) ||
      src.namedViews.some(
        (nv: unknown) =>
          !isPlainObject(nv) ||
          typeof nv.id !== 'string' ||
          typeof nv.name !== 'string' ||
          !isValidCamera(nv.camera),
      ))
  ) {
    throw new Error('Invalid Free2dCad (.f2d) project named views.');
  }
  if (
    src.constraints !== undefined &&
    (!Array.isArray(src.constraints) ||
      src.constraints.some(
        (c: unknown) =>
          !isPlainObject(c) ||
          typeof c.id !== 'string' ||
          (c.category !== 'geometric' && c.category !== 'dimensional') ||
          typeof c.kind !== 'string' ||
          !Array.isArray(c.entityIds) ||
          !c.entityIds.every((id) => typeof id === 'string') ||
          (c.expression !== undefined && typeof c.expression !== 'string') ||
          (c.parameterName !== undefined && typeof c.parameterName !== 'string') ||
          (c.targetValue !== undefined && !isFiniteNum(c.targetValue)),
      ))
  ) {
    throw new Error('Invalid Free2dCad (.f2d) project constraints.');
  }
  if (
    src.parameters !== undefined &&
    (!Array.isArray(src.parameters) ||
      src.parameters.some(
        (p: unknown) =>
          !isPlainObject(p) ||
          typeof p.name !== 'string' ||
          !isFiniteNum(p.value) ||
          (p.expression !== undefined && typeof p.expression !== 'string') ||
          (p.description !== undefined && typeof p.description !== 'string'),
      ))
  ) {
    throw new Error('Invalid Free2dCad (.f2d) project parameters.');
  }
  if (
    src.ctbTable !== undefined &&
    (!Array.isArray(src.ctbTable) ||
      src.ctbTable.some(
        (p: unknown) =>
          !isPlainObject(p) ||
          !isValidColorString(p.sourceColor) ||
          !(p.outputColor === 'OBJECT' || isValidColorString(p.outputColor)) ||
          (p.lineweightMm !== undefined && !isFiniteNum(p.lineweightMm)) ||
          (p.screening !== undefined && (!isFiniteNum(p.screening) || p.screening < 0 || p.screening > 100)),
      ))
  ) {
    throw new Error('Invalid Free2dCad (.f2d) project plot styles.');
  }
  if (
    src.stbTable !== undefined &&
    (!Array.isArray(src.stbTable) ||
      src.stbTable.some(
        (p: unknown) =>
          !isPlainObject(p) ||
          typeof p.name !== 'string' ||
          !p.name.trim() ||
          !(p.outputColor === 'OBJECT' || isValidColorString(p.outputColor)) ||
          (p.lineweightMm !== undefined && !isFiniteNum(p.lineweightMm)) ||
          (p.screening !== undefined && (!isFiniteNum(p.screening) || p.screening < 0 || p.screening > 100)) ||
          (p.description !== undefined && typeof p.description !== 'string'),
      ))
  ) {
    throw new Error('Invalid Free2dCad (.f2d) named plot styles (stbTable).');
  }
  if (src.plotStyleMode !== undefined && src.plotStyleMode !== 'ctb' && src.plotStyleMode !== 'stb') {
    throw new Error('Invalid Free2dCad (.f2d) plotStyleMode.');
  }
  if (src.activePlotStyleTableName !== undefined && typeof src.activePlotStyleTableName !== 'string') {
    throw new Error('Invalid Free2dCad (.f2d) activePlotStyleTableName.');
  }
  if (src.dataLinks !== undefined) {
    if (!isPlainObject(src.dataLinks)) {
      throw new Error('Invalid Free2dCad (.f2d) dataLinks.');
    }
    for (const [k, v] of Object.entries(src.dataLinks)) {
      if (isForbiddenKey(k) || !isPlainObject(v)) {
        throw new Error('Invalid Free2dCad (.f2d) dataLinks entry.');
      }
      if (
        typeof v.id !== 'string' ||
        typeof v.name !== 'string' ||
        typeof v.sourceName !== 'string' ||
        (v.sheetName !== undefined && typeof v.sheetName !== 'string') ||
        !Array.isArray(v.headers) ||
        v.headers.length > 256 ||
        !v.headers.every((h: unknown) => typeof h === 'string') ||
        !Array.isArray(v.rows) ||
        v.rows.length > 10_000 ||
        !v.rows.every(
          (row: unknown) =>
            Array.isArray(row) && row.length <= 256 && row.every((cell: unknown) => typeof cell === 'string'),
        )
      ) {
        throw new Error('Invalid Free2dCad (.f2d) dataLinks record.');
      }
    }
  }
  if (
    src.tiledVports !== undefined &&
    src.tiledVports !== 'single' &&
    src.tiledVports !== '2v' &&
    src.tiledVports !== '2h' &&
    src.tiledVports !== '4'
  ) {
    throw new Error('Invalid Free2dCad (.f2d) project viewport layout.');
  }
  // v4 schema validation (sectionStyles, customHatchPatterns, wireNets, paletteFolders, layerOverrides)
  if (
    src.sectionStyles !== undefined &&
    (!Array.isArray(src.sectionStyles) ||
      src.sectionStyles.some(
        (s: unknown) =>
          !isPlainObject(s) ||
          typeof s.id !== 'string' ||
          typeof s.name !== 'string' ||
          !isValidColorString(s.strokeColor) ||
          !isFiniteNum(s.lineweight) ||
          (s.fillColor !== undefined && !isValidColorString(s.fillColor)) ||
          (s.fillOpacity !== undefined && (!isFiniteNum(s.fillOpacity) || s.fillOpacity < 0 || s.fillOpacity > 1)),
      ))
  ) {
    throw new Error('Invalid Free2dCad (.f2d) sectionStyles.');
  }
  const isBoundedPatNum = (v: unknown) => isFiniteNum(v) && Math.abs(v) <= 1e7;
  if (
    src.customHatchPatterns !== undefined &&
    (!Array.isArray(src.customHatchPatterns) ||
      src.customHatchPatterns.length > 256 ||
      src.customHatchPatterns.some(
        (p: unknown) =>
          !isPlainObject(p) ||
          typeof p.name !== 'string' ||
          !Array.isArray(p.lines) ||
          p.lines.length > 256 ||
          p.lines.some(
            (l: unknown) =>
              !isPlainObject(l) ||
              !isBoundedPatNum(l.angleDeg) ||
              !isBoundedPatNum(l.originX) ||
              !isBoundedPatNum(l.originY) ||
              !isBoundedPatNum(l.deltaX) ||
              !isBoundedPatNum(l.deltaY) ||
              Math.abs(l.deltaY as number) < 1e-6 ||
              !Array.isArray(l.dashes) ||
              l.dashes.length > 64 ||
              !l.dashes.every(isBoundedPatNum),
          ),
      ))
  ) {
    throw new Error('Invalid Free2dCad (.f2d) customHatchPatterns.');
  }
  if (
    src.wireNets !== undefined &&
    (!Array.isArray(src.wireNets) ||
      src.wireNets.some(
        (w: unknown) =>
          !isPlainObject(w) ||
          typeof w.id !== 'string' ||
          typeof w.wireNumber !== 'string' ||
          typeof w.entityId !== 'string' ||
          !isPlainObject(w.from) ||
          !(validRailRef(w.from) || (w.from.kind === undefined && typeof w.from.insertId === 'string' && typeof w.from.pinId === 'string')) ||
          !isPlainObject(w.to) || w.to.kind !== undefined ||
          typeof w.to.insertId !== 'string' ||
          typeof w.to.pinId !== 'string',
      ))
  ) {
    throw new Error('Invalid Free2dCad (.f2d) wireNets.');
  }
  if (src.paletteFolders !== undefined) {
    if (!Array.isArray(src.paletteFolders) || src.paletteFolders.length > 64) {
      throw new Error('Invalid Free2dCad (.f2d) paletteFolders.');
    }
    for (const f of src.paletteFolders) {
      if (!isPlainObject(f) || typeof f.id !== 'string' || typeof f.name !== 'string' || !isPlainObject(f.blocks)) {
        throw new Error('Invalid Free2dCad (.f2d) paletteFolder entry.');
      }
      for (const [bName, bDef] of Object.entries(f.blocks)) {
        if (!isValidBlockDefinitionRecord(bName, bDef, 0)) {
          throw new Error('Invalid block inside Free2dCad (.f2d) paletteFolders.');
        }
      }
    }
  }
  if (src.customProperties !== undefined) {
    if (!isPlainObject(src.customProperties)) {
      throw new Error('Invalid Free2dCad (.f2d) customProperties.');
    }
    const propEntries = Object.entries(src.customProperties);
    if (propEntries.length > CUSTOM_PROPERTY_MAX_COUNT) {
      throw new Error('Invalid Free2dCad (.f2d) customProperties: too many entries.');
    }
    for (const [k, v] of propEntries) {
      if (
        isForbiddenKey(k) ||
        typeof v !== 'string' ||
        k.trim().length === 0 ||
        k.length > CUSTOM_PROPERTY_MAX_KEY_LEN ||
        v.length > CUSTOM_PROPERTY_MAX_VALUE_LEN
      ) {
        throw new Error('Invalid Free2dCad (.f2d) customProperties entry.');
      }
    }
  }
  if (Array.isArray(src.layouts)) {
    for (const lay of src.layouts) {
      if (isPlainObject(lay) && Array.isArray(lay.viewports)) {
        for (const vp of lay.viewports) {
          if (isPlainObject(vp) && !isValidLayerOverrideMap(vp.layerOverrides)) {
            throw new Error('Invalid viewport layerOverrides in Free2dCad (.f2d).');
          }
        }
      }
    }
  }
  const blank = createBlankDocument(typeof src.name === 'string' && src.name.trim() ? src.name : fallbackName);
  const validCamera = isValidCamera(src.camera) ? (src.camera as CadDocument['camera']) : blank.camera;
  const rawSettings = isPlainObject(src.settings) ? src.settings : {};
  const rawOsnapModes = isPlainObject(rawSettings.osnapModes) ? rawSettings.osnapModes : {};
  const rawDimStyle = isPlainObject(src.dimStyle) ? src.dimStyle : {};
  const rawUcs = isPlainObject(src.ucs) && isValidPoint(src.ucs.origin) && isFiniteNum(src.ucs.rotation)
    ? ({ origin: { x: (src.ucs.origin as { x: number; y: number }).x, y: (src.ucs.origin as { x: number; y: number }).y }, rotation: src.ucs.rotation as number })
    : blank.ucs;
  // Attribute keys of a repeated field saved by beta.38 or a development build after it (`TAG (n)`) get today's keys.
  // A layer reference saved in another letter case than its layer gets the layer's spelling (laymrg-retning-01).
  // Sanitize optional RegionEntity.curves helper metadata so empty/invalid/stale curves are stripped without losing regions.
  const cleanLegacyDimStyleAltPost = (ds: DimStyle): DimStyle => {
    if (!ds.altPost || ds.altPost.includes('[]') || !/^<>\s+\S/.test(ds.altPost)) return ds;
    const next: DimStyle = { ...ds };
    applyParsedDimAltPost(next, ds.altPost);
    return next;
  };
  const sanitizeEntityList = (list: CadDocument['entities']): CadDocument['entities'] => {
    let changed = false;
    const out = list.map((ent) => {
      if (ent.paperHeightMm !== undefined && (!validPaperHeight(ent.paperHeightMm) || !acceptsPaperHeight(ent))) {
        ent = { ...ent };
        delete ent.paperHeightMm;
        changed = true;
      }
      if (ent.type === 'dimension') {
        let nextDim = ent;
        if (nextDim.dimType === 'ordinate' && nextDim.ordinateAxis === undefined) {
          nextDim = { ...nextDim, ordinateAxis: ordinateMeasurement(nextDim).isY ? ('y' as const) : ('x' as const) };
        }
        const rawAltOv = nextDim.styleOverrides?.altPost;
        if (rawAltOv) {
          const cleanAltOv = normalizeLegacyAltPostOverride(rawAltOv);
          if (cleanAltOv !== rawAltOv) {
            nextDim = { ...nextDim, styleOverrides: { ...nextDim.styleOverrides, altPost: cleanAltOv } };
          }
        }
        if (nextDim !== ent) {
          changed = true;
          return nextDim;
        }
        return ent;
      }
      if (ent.type === 'region' && 'curves' in ent && ent.curves !== undefined) {
        const clean = sanitizeRegionCurves(ent.curves, ent.loops);
        changed = true;
        if (clean) return { ...ent, curves: clean };
        const { curves: _drop, ...rest } = ent;
        void _drop;
        return rest;
      }
      if (ent.type === 'xref' && Array.isArray(ent.entities)) {
        const nextChildren = sanitizeEntityList(ent.entities);
        if (nextChildren !== ent.entities) {
          changed = true;
          return { ...ent, entities: nextChildren };
        }
      }
      return ent;
    });
    return changed ? out : list;
  };
  const sanitizeBlockMap = (blocks: CadDocument['blocks']): CadDocument['blocks'] => {
    let changed = false;
    const next: CadDocument['blocks'] = {};
    for (const [k, blk] of Object.entries(blocks)) {
      const ents = sanitizeEntityList(blk.entities);
      if (ents !== blk.entities) {
        changed = true;
        next[k] = { ...blk, entities: ents };
      } else {
        next[k] = blk;
      }
    }
    return changed ? next : blocks;
  };

  const rawUnits =
    rawSettings.units === 'in' || rawSettings.units === 'ft' || rawSettings.units === 'cm' || rawSettings.units === 'm'
      ? rawSettings.units
      : 'mm';
  const legacyDim = createLegacyImportDimStyle(rawUnits);
  const legacySettings = createLegacyImportSettings(rawUnits);
  const backfillRepeatedTags = !(isPlainObject(raw) && raw.attributeKeyFormat === 2);
  const doc = withLayerTableSpelling(upgradeLegacyAttributeKeys({
    ...blank,
    ...(src as Partial<CadDocument>),
    name: typeof src.name === 'string' && src.name.trim() ? src.name : blank.name,
    activeSpace: typeof src.activeSpace === 'string' ? src.activeSpace : 'model',
    currentLayer: typeof src.currentLayer === 'string' && src.currentLayer.trim() ? src.currentLayer : blank.currentLayer,
    layers: Array.isArray(src.layers) && src.layers.length > 0 ? (src.layers as CadDocument['layers']) : createDefaultLayers(),
    blocks: isPlainObject(src.blocks) ? (src.blocks as CadDocument['blocks']) : {},
    dimStyle: cleanLegacyDimStyleAltPost({ ...legacyDim, ...(rawDimStyle as Partial<CadDocument['dimStyle']>) }),
    dimStyles:
      Array.isArray(src.dimStyles) && src.dimStyles.length > 0
        ? (src.dimStyles as DimStyle[]).map(cleanLegacyDimStyleAltPost)
        : [legacyDim],
    textStyles: Array.isArray(src.textStyles) && src.textStyles.length > 0 ? (src.textStyles as CadDocument['textStyles']) : blank.textStyles,
    currentTextStyle: typeof src.currentTextStyle === 'string' ? src.currentTextStyle : blank.currentTextStyle,
    layerStates: Array.isArray(src.layerStates) ? (src.layerStates as CadDocument['layerStates']) : [],
    layerIsolation:
      isPlainObject(src.layerIsolation) &&
      Array.isArray(src.layerIsolation.layers) &&
      src.layerIsolation.layers.every(isValidLayerRecord) &&
      typeof src.layerIsolation.previousCurrentLayer === 'string' &&
      typeof src.layerIsolation.isolatedCurrentLayer === 'string'
        ? ({
            layers: src.layerIsolation.layers as CadDocument['layers'],
            previousCurrentLayer: src.layerIsolation.previousCurrentLayer,
            ...(src.layerIsolation.previousLayerDeleted === true ? { previousLayerDeleted: true } : {}),
            isolatedCurrentLayer: src.layerIsolation.isolatedCurrentLayer,
          })
        : undefined,
    groups: isPlainObject(src.groups) ? (src.groups as CadDocument['groups']) : {},
    constraints: Array.isArray(src.constraints) ? (src.constraints as CadDocument['constraints']) : [],
    parameters: Array.isArray(src.parameters) ? (src.parameters as CadDocument['parameters']) : [],
    traces: Array.isArray(src.traces) ? (src.traces as CadDocument['traces']) : [],
    activeTraceId: typeof src.activeTraceId === 'string' ? src.activeTraceId : null,
    ctbTable: Array.isArray(src.ctbTable) ? (src.ctbTable as CadDocument['ctbTable']) : [],
    stbTable: Array.isArray(src.stbTable) ? (src.stbTable as CadDocument['stbTable']) : undefined,
    plotStyleMode: src.plotStyleMode === 'stb' ? 'stb' : 'ctb',
    activePlotStyleTableName: typeof src.activePlotStyleTableName === 'string' ? src.activePlotStyleTableName : undefined,
    customAliases: isPlainObject(src.customAliases) ? (src.customAliases as CadDocument['customAliases']) : {},
    tiledVports: (src.tiledVports as CadDocument['tiledVports']) ?? 'single',
    settings: {
      ...legacySettings,
      ...(rawSettings as Partial<CadDocument['settings']>),
      osnapModes: {
        ...legacySettings.osnapModes,
        ...(rawOsnapModes as Partial<CadDocument['settings']['osnapModes']>),
      },
    },
    layouts: Array.isArray(src.layouts) ? (src.layouts as CadDocument['layouts']) : createDefaultLayouts(),
    ucs: rawUcs,
    namedViews: Array.isArray(src.namedViews) ? (src.namedViews as CadDocument['namedViews']) : [],
    customProperties: isPlainObject(src.customProperties)
      ? (() => {
          const clean = sanitizeCustomProperties(src.customProperties as Record<string, string>);
          return Object.keys(clean).length > 0 ? clean : undefined;
        })()
      : undefined,
    // ISOLINK: keep only well-formed linked iso views; their members are plain entities.
    isoLinks: sanitizeIsoLinks(src.isoLinks),
    camera: validCamera,
  }, { backfillRepeatedTags }));
  if (doc.entities.some(isRail) || doc.wireNets?.some(n => n.from.kind === 'rail')) {
    const { rails, invalid } = railIndex(doc);
    if (invalid.size) throw new Error('Invalid Free2dCad (.f2d) rail.');
    const byId = new Map(doc.entities.map(e => [e.id, e]));
    const pairs = new Set<string>();
    for (const n of doc.wireNets ?? []) {
      if (n.from.kind !== 'rail') continue;
      const rail = rails.get(n.from.railKey), path = byId.get(n.entityId), ins = byId.get(n.to.insertId);
      const pair = JSON.stringify([n.from.railKey, n.to.insertId, n.to.pinId]);
      const p = rail && railPoint(rail, n.from.t);
      if (!p || pairs.has(pair) || path?.type !== 'polyline' || path.closed || path.vertices.length < 2 ||
          ![path.vertices[0], path.vertices.at(-1)!].some(v => Math.hypot(v.x - p.x, v.y - p.y) < 1e-6) ||
          ins?.type !== 'insert' || !doc.blocks[ins.blockName]?.connectionPins?.some(pin => pin.id === n.to.pinId || pin.name === n.to.pinId) ||
          (n.labelEntityId && byId.get(n.labelEntityId)?.type !== 'text')) {
        throw new Error('Invalid Free2dCad (.f2d) rail connection.');
      }
      pairs.add(pair);
    }
  }
  const cleanEntities = sanitizeEntityList(doc.entities);
  const cleanBlocks = sanitizeBlockMap(doc.blocks);
  let layoutsChanged = false;
  const cleanLayouts = doc.layouts.map((lay) => {
    if (!lay.paperEntities) return lay;
    const pe = sanitizeEntityList(lay.paperEntities);
    if (pe !== lay.paperEntities) {
      layoutsChanged = true;
      return { ...lay, paperEntities: pe };
    }
    return lay;
  });
  let tracesChanged = false;
  const cleanTraces = doc.traces?.map((tr) => {
    const te = sanitizeEntityList(tr.entities);
    if (te !== tr.entities) {
      tracesChanged = true;
      return { ...tr, entities: te };
    }
    return tr;
  });
  let foldersChanged = false;
  const cleanFolders = doc.paletteFolders?.map((f) => {
    const fb = sanitizeBlockMap(f.blocks);
    if (fb !== f.blocks) {
      foldersChanged = true;
      return { ...f, blocks: fb };
    }
    return f;
  });
  if (
    cleanEntities === doc.entities &&
    cleanBlocks === doc.blocks &&
    !layoutsChanged &&
    !tracesChanged &&
    !foldersChanged
  ) {
    return withMeasuredArcExtents(doc);
  }
  // Radius and diameter dimensions saved before the extension arc learn the arc they measure (maal-hjaelpebue-01).
  return withMeasuredArcExtents({
    ...doc,
    entities: cleanEntities,
    blocks: cleanBlocks,
    ...(layoutsChanged ? { layouts: cleanLayouts } : {}),
    ...(tracesChanged && cleanTraces ? { traces: cleanTraces } : {}),
    ...(foldersChanged && cleanFolders ? { paletteFolders: cleanFolders } : {}),
  });
}
