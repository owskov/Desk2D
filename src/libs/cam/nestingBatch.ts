import { isBBoxValid } from '@geom/index';
import { isKerfToolpath, nestSourceIds } from './kerfSources';
import { nestRemnantStockIds } from './nestPrep';
import {
  BlockDefinition,
  CadDocument,
  CadEntity,
  CadUnit,
  createBlankDocument,
  entityBBox,
  isEntityVisible,
  Layer,
  NON_PART_LAYER_RE,
  scaleEntity,
  translateEntity,
} from '@core/index';
import {
  extractNestableParts,
  NEST_MAX_PART_QTY,
  type ExtractedNestPart,
  type NestDoubtfulLayer,
  type NestOptions,
  type SkippedNestEntity,
} from './nestingEngine';

const UNIT_TO_MM: Record<CadUnit, number> = {
  mm: 1,
  cm: 10,
  m: 1000,
  in: 25.4,
  ft: 304.8,
};

/** The same layer list as 2D Nesting and CNC (core NON_PART_LAYER_RE, 13 languages). */
const NON_CUTTING_LAYER_RE = NON_PART_LAYER_RE;

/** One offer per group. Never turn rows back on or overwrite an edited count. */
export function repeatedQtyOffers(
  visible: readonly ExtractedNestPart[],
  enabled: (id: string) => boolean,
  quantities: Readonly<Record<string, number>>,
) {
  const offers = new Map<string, { first: ExtractedNestPart; qty: number; values: Record<string, number> }>();
  for (const part of visible) {
    const group = part.repeatedQty;
    if (!group || !enabled(part.id) || (quantities[part.id] ?? 1) !== 1) continue;
    let offer = offers.get(group.groupId);
    if (!offer) {
      offer = { first: part, qty: group.qty, values: {} };
      offers.set(group.groupId, offer);
    }
    offer.values[part.id] = group.qty;
  }
  return [...offers.values()];
}

export type NestRotationPresetId = '0' | '0-180' | '90' | '45' | '15' | '5';
export type NestPartRotOverride = 'auto' | NestRotationPresetId;

export const NEST_ROTATION_PRESETS: Record<
  NestRotationPresetId,
  { label: string; shortLabel: string; angles: number[] }
> = {
  '0': { label: '0° (Grain Lock)', shortLabel: '0° Lock', angles: [0] },
  '0-180': { label: '0° / 180° (Flip)', shortLabel: '0 / 180°', angles: [0, 180] },
  '90': { label: '90° steps (4×)', shortLabel: '90° (4×)', angles: [0, 90, 180, 270] },
  '45': { label: '45° steps (8×)', shortLabel: '45° (8×)', angles: [0, 45, 90, 135, 180, 225, 270, 315] },
  '15': {
    label: '15° steps (24×)',
    shortLabel: '15° (24×)',
    angles: Array.from({ length: 24 }, (_, i) => i * 15),
  },
  '5': {
    label: '5° free (72×)',
    shortLabel: '5° Free',
    angles: Array.from({ length: 72 }, (_, i) => i * 5),
  },
};

export const NEST_PART_ROTATION_OPTIONS: ReadonlyArray<{ value: NestPartRotOverride; label: string }> = [
  { value: 'auto', label: 'Auto' },
  { value: '0', label: '0° Lock' },
  { value: '0-180', label: '0 / 180°' },
  { value: '90', label: '90°' },
  { value: '45', label: '45°' },
  { value: '15', label: '15°' },
  { value: '5', label: '5° Free' },
];

export function resolvePartRotationOverrideAngles(override: NestPartRotOverride): number[] | undefined {
  if (override === 'auto') return undefined;
  return NEST_ROTATION_PRESETS[override].angles;
}

/**
 * External file or open-tab source added into Nesting Studio.
 */
export interface NestExternalSource {
  sourceId: string;
  fileName: string;
  kind: 'file' | 'tab';
  /** Optional Desk2D tabId when imported from an open drawing tab (prevents duplicate tab re-imports). */
  tabId?: string;
  doc: CadDocument;
  originalUnits: CadUnit;
  warnings?: string[];
}

export interface NestPartSourceMeta {
  partId: string;
  sourceId: string; // 'drawing' for active document, or external sourceId
  sourceName: string;
  sourceKind: 'drawing' | 'file' | 'tab';
  displayLabel: string;
  unitConvertedFrom?: CadUnit;
}

export interface CompositeNestBuildResult {
  compositeDoc: CadDocument;
  sourceEntityIds: string[];
  activeDocEntityIds: Set<string>;
  parts: ExtractedNestPart[];
  skipped: SkippedNestEntity[];
  partMetaById: Map<string, NestPartSourceMeta>;
  partCountBySourceId: Map<string, number>;
  skippedCountBySourceId: Map<string, number>;
  /** Layers whose role nesting cannot tell from the name (see `extractNestableParts`). */
  doubtfulLayers: NestDoubtfulLayer[];
  /** Interior contours treated as separate parts because `groupHoles` is false. */
  detachedHoleCount: number;
  legacyKerfCount: number;
  /**
   * Composite ids of outlines that an earlier nesting in their own drawing or tab used as its remnant sheet
   * (`nestRemnantStockIds`). Absent: read them from `compositeDoc` itself.
   */
  earlierRemnantIds?: Set<string>;
}

const EXT_ENTITY_PREFIX = '__nf:';
const EXT_BLOCK_PREFIX = '__nfb:';
const EXT_LAYER_PREFIX = '__nfl:';

function parseExternalSourceIdFromEntityId(entityId: string): string | null {
  if (!entityId.startsWith(EXT_ENTITY_PREFIX)) return null;
  const secondColon = entityId.indexOf(':', EXT_ENTITY_PREFIX.length);
  if (secondColon <= EXT_ENTITY_PREFIX.length) return null;
  return entityId.slice(EXT_ENTITY_PREFIX.length, secondColon);
}

/** The open tab or file a composite entity came from, and its index in that source's entities. */
export function externalEntityRef(entityId: string): { sourceId: string; index: number } | null {
  const sourceId = parseExternalSourceIdFromEntityId(entityId);
  if (!sourceId) return null;
  const rest = entityId.slice(EXT_ENTITY_PREFIX.length + sourceId.length + 1);
  const index = Number.parseInt(rest, 10);
  return Number.isInteger(index) && index >= 0 ? { sourceId, index } : null;
}

function remapBlockNamesInEntity(ent: CadEntity, blockMap: ReadonlyMap<string, string>): CadEntity {
  if (ent.type === 'insert') {
    const mapped = blockMap.get(ent.blockName);
    if (mapped) return { ...ent, blockName: mapped };
  }
  return ent;
}

/**
 * Strip internal composite-document layer prefix (`__nfl:<sourceId>:` / `__nfl:hid:<sourceId>:`)
 * and sanitize AutoCAD-illegal layer name characters (`:`, `<`, `>`, `/`, `\`, `"`, `?`, `*`, `|`, `=`, `;`, `` ` ``, `,`).
 */
export function sanitizeNestedLayerName(rawLayer: string): string {
  if (!rawLayer.startsWith(EXT_LAYER_PREFIX) && !rawLayer.includes(':')) {
    return rawLayer.trim() || '0';
  }
  const stripped = rawLayer.replace(/^__nfl:(?:hid:)?[^:]+:/, '');
  const legal = stripped.replace(/[:<>/\\"?*|=;`,]/g, '_').trim();
  return legal || '0';
}

/**
 * Prepare newly placed nested entities and target-document layers for Apply-to-Drawing:
 * - Strips any internal `__nfl:...` prefixes so no synthetic/illegal layer names ever leak into the user's drawing.
 * - Preserves all existing target layer flags untouched (never unhides, unlocks, or flips `printable` on user layers!).
 * - If a desired cutting layer already exists in `targetLayers` as hidden, frozen, locked, or non-printable
 *   (including a hidden/locked `NESTED` layer!), routes those cutting entities to a fresh, visible, printable
 *   CAD-legal layer (e.g. `NESTED_OUTPUT` or `<Layer>_NESTED`) so every applied part matches the preview!
 */
export function prepareAppliedNestEntitiesAndLayers(
  entities: readonly CadEntity[],
  frameAndLabelIds: ReadonlySet<string>,
  targetLayers: readonly Layer[],
  compositeLayers: readonly Layer[],
): { entities: CadEntity[]; layers: Layer[] } {
  const outLayers: Layer[] = targetLayers.map((l) => ({ ...l }));
  const layerByLower = new Map<string, Layer>();
  for (const l of outLayers) layerByLower.set(l.name.toLowerCase(), l);

  const compLayerByLower = new Map<string, Layer>();
  for (const l of compositeLayers) compLayerByLower.set(l.name.toLowerCase(), l);

  const isUsableCuttingLayer = (l: Layer): boolean =>
    l.visible && !l.frozen && !l.locked && l.printable !== false;

  const allocCleanCuttingLayerName = (baseClean: string): string => {
    const existing = layerByLower.get(baseClean.toLowerCase());
    if (!existing || isUsableCuttingLayer(existing)) return existing ? existing.name : baseClean;
    const baseAlt = baseClean.toUpperCase() === 'NESTED' ? 'NESTED_OUTPUT' : `${baseClean}_NESTED`;
    let candidate = baseAlt;
    let suffix = 2;
    while (true) {
      const ex = layerByLower.get(candidate.toLowerCase());
      if (!ex || isUsableCuttingLayer(ex)) return ex ? ex.name : candidate;
      candidate = `${baseAlt}_${suffix++}`;
    }
  };

  const resolvedLayerMap = new Map<string, string>();
  const mappedEntities: CadEntity[] = entities.map((ent) => {
    if (frameAndLabelIds.has(ent.id)) {
      const lk = ent.layer.toLowerCase();
      if (!layerByLower.has(lk)) {
        const srcMeta = compLayerByLower.get(lk);
        const added: Layer = srcMeta
          ? { ...srcMeta, visible: true, frozen: false }
          : {
              name: sanitizeNestedLayerName(ent.layer),
              color: '#94a3b8',
              visible: true,
              locked: false,
              frozen: false,
              linetype: 'CONTINUOUS',
              lineweight: 0.25,
              printable: false,
            };
        outLayers.push(added);
        layerByLower.set(added.name.toLowerCase(), added);
      }
      return ent;
    }

    const cacheKey = ent.layer;
    let finalLayer = resolvedLayerMap.get(cacheKey);
    if (!finalLayer) {
      const clean = sanitizeNestedLayerName(ent.layer);
      finalLayer = allocCleanCuttingLayerName(clean);
      resolvedLayerMap.set(cacheKey, finalLayer);
      const finalLower = finalLayer.toLowerCase();
      if (!layerByLower.has(finalLower)) {
        const srcMeta =
          compLayerByLower.get(ent.layer.toLowerCase()) ?? compLayerByLower.get(clean.toLowerCase());
        const added: Layer = {
          name: finalLayer,
          color: finalLower.startsWith('nested') ? '#38bdf8' : srcMeta?.color ?? ent.color ?? '#e2e8f0',
          visible: true,
          locked: false,
          frozen: false,
          linetype: srcMeta?.linetype ?? 'CONTINUOUS',
          ...(srcMeta?.linetypeName ? { linetypeName: srcMeta.linetypeName } : {}),
          lineweight: srcMeta?.lineweight ?? 0.25,
          printable: true,
        };
        outLayers.push(added);
        layerByLower.set(finalLower, added);
      }
    }

    return finalLayer === ent.layer ? ent : { ...ent, layer: finalLayer };
  });

  return { entities: mappedEntities, layers: outLayers };
}

export type NestSourceScope = 'all' | 'selection' | 'files-only';

/**
 * Resolve the Nesting Studio source scope after adding external files or open tabs.
 * Never silently drop the active drawing when it already contains entities; only
 * switch to `'files-only'` when the active drawing is empty.
 */
export function resolveScopeAfterExternalAdd(
  currentScope: NestSourceScope,
  activeDocEntityCount: number,
): NestSourceScope {
  if (activeDocEntityCount <= 0) return 'files-only';
  return currentScope;
}

/**
 * Disambiguate duplicate filenames cleanly: `plate.dxf` -> `plate (2).dxf`, `plate (3).dxf`, etc.
 */
export function disambiguateSourceFileName(rawName: string, existingNames: ReadonlySet<string>): string {
  const clean = rawName.trim() || 'part.dxf';
  if (!existingNames.has(clean)) return clean;
  const dotIdx = clean.lastIndexOf('.');
  const stem = dotIdx > 0 ? clean.slice(0, dotIdx) : clean;
  const ext = dotIdx > 0 ? clean.slice(dotIdx) : '';
  let n = 2;
  while (existingNames.has(`${stem} (${n})${ext}`)) n++;
  return `${stem} (${n})${ext}`;
}

/**
 * Compute unit conversion scale factor from `fromUnits` into `targetUnits`.
 */
export function unitConversionFactor(fromUnits: CadUnit, targetUnits: CadUnit): number {
  const fromMm = UNIT_TO_MM[fromUnits] ?? 1;
  const toMm = UNIT_TO_MM[targetUnits] ?? 1;
  return fromMm / toMm;
}

/**
 * Build a single namespace-safe, source-isolated composite CadDocument combining:
 * - Active drawing entities (at original coordinates & IDs when `includeBaseDoc` is true)
 * - Any number of external CAD files / open tabs (scaled to target units, placed in disjoint X lanes,
 *   and tagged with `__nf:<sourceId>:` entity prefixes so `extractNestableParts` strictly enforces
 *   per-source boundaries for both hole-grouping and open-contour chaining!).
 */
export function buildCompositeNestDocument(
  baseDoc: CadDocument,
  requestedIds: readonly string[],
  includeBaseDoc: boolean,
  externalSources: readonly NestExternalSource[],
  extractOpts: Pick<
    NestOptions,
    | 'attachMarkings'
    | 'groupHoles'
    | 'autoChainOpenContours'
    | 'chainTolerance'
    | 'resolveBlocks'
    | 'excludeNonCuttingLayers'
    | 'layerChoices'
    | 'undecidedLayers'
    | 'legacyKerf'
  >,
): CompositeNestBuildResult {
  const targetUnits = baseDoc.settings.units;
  const mmToTarget = (mm: number) => mm / (UNIT_TO_MM[targetUnits] ?? 1);

  const baseEntityIds = includeBaseDoc ? nestSourceIds(baseDoc, requestedIds) : [];
  const activeDocEntityIds = new Set(baseEntityIds);

  // Fast path: active drawing only (zero external sources) — preserves exact doc reference & zero overhead
  if (externalSources.length === 0) {
    const entityIds = includeBaseDoc ? [...baseEntityIds] : [];
    const extraction = includeBaseDoc
      ? extractNestableParts(baseDoc, entityIds, extractOpts)
      : { parts: [], skipped: [], doubtfulLayers: [], detachedHoleCount: 0, legacyKerfCount: 0 };
    const partMetaById = new Map<string, NestPartSourceMeta>();
    for (const p of extraction.parts) {
      partMetaById.set(p.id, {
        partId: p.id,
        sourceId: 'drawing',
        sourceName: baseDoc.name || 'Drawing',
        sourceKind: 'drawing',
        displayLabel: p.label,
      });
    }
    const partCountBySourceId = new Map<string, number>([['drawing', extraction.parts.length]]);
    const skippedCountBySourceId = new Map<string, number>([['drawing', extraction.skipped.length]]);
    return {
      compositeDoc: baseDoc,
      sourceEntityIds: entityIds,
      activeDocEntityIds,
      parts: extraction.parts,
      skipped: extraction.skipped,
      partMetaById,
      partCountBySourceId,
      skippedCountBySourceId,
      doubtfulLayers: extraction.doubtfulLayers ?? [],
      detachedHoleCount: extraction.detachedHoleCount ?? 0,
      legacyKerfCount: extraction.legacyKerfCount ?? 0,
    };
  }

  // Merge layers, blocks, and entities into a fresh composite document
  const mergedLayers: Layer[] = baseDoc.layers.map((l) => ({ ...l }));
  const layerByLower = new Map<string, Layer>();
  for (const l of mergedLayers) layerByLower.set(l.name.toLowerCase(), l);

  const mergedBlocks: Record<string, BlockDefinition> = { ...baseDoc.blocks };
  const mergedEntities: CadEntity[] = [];
  const sourceEntityIds: string[] = [];

  // Compute full bbox over ALL included baseDoc entities (even hidden ones when excludeNonCuttingLayers=false!)
  let baseMinX = Infinity;
  let baseMaxX = -Infinity;
  if (includeBaseDoc) {
    const baseAllowed = new Set(baseEntityIds);
    for (const e of baseDoc.entities) {
      if (!baseAllowed.has(e.id)) continue;
      mergedEntities.push(e);
      sourceEntityIds.push(e.id);
      const bb = entityBBox(e, baseDoc);
      if (isBBoxValid(bb)) {
        if (bb.minX < baseMinX) baseMinX = bb.minX;
        if (bb.maxX > baseMaxX) baseMaxX = bb.maxX;
      }
    }
  }

  const hasBaseBounds = Number.isFinite(baseMinX) && Number.isFinite(baseMaxX);
  const laneGap = Math.max(mmToTarget(500), hasBaseBounds ? (baseMaxX - baseMinX) * 0.05 : 0);

  // Pre-compute external scaled geometry so we know exact per-source bbox
  const extRemnantIds = new Set<string>();
  const preparedExternal: Array<{
    src: NestExternalSource;
    entities: CadEntity[];
    minX: number;
    minY: number;
    width: number;
    height: number;
    laneAdvance: number;
  }> = [];

  for (const src of externalSources) {
    const factor = unitConversionFactor(src.originalUnits, targetUnits);
    const needsScale = Math.abs(factor - 1) > 1e-9;

    // 1. Namespace blocks for this source
    const blockMap = new Map<string, string>();
    for (const blockName of Object.keys(src.doc.blocks ?? {})) {
      blockMap.set(blockName, `${EXT_BLOCK_PREFIX}${src.sourceId}:${blockName}`);
    }

    // 2. Map source layers safely (preserving non-cutting names when visible, and isolating conflicting visibility/printability)
    const srcLayerByLower = new Map<string, Layer>();
    for (const l of src.doc.layers ?? []) srcLayerByLower.set(l.name.toLowerCase(), l);
    const layerNameMap = new Map<string, string>();

    const resolveLayerName = (rawLayer: string, entVisibleInSrc: boolean): string => {
      const key = rawLayer.toLowerCase();
      const cacheKey = `${key}:${entVisibleInSrc ? 1 : 0}`;
      const cached = layerNameMap.get(cacheKey);
      if (cached) return cached;

      const srcLayer = srcLayerByLower.get(key);
      const srcPrintable = srcLayer?.printable !== false;
      const isNonCutting = NON_CUTTING_LAYER_RE.test(rawLayer);
      const existing = layerByLower.get(key);

      if (!entVisibleInSrc) {
        const hiddenName = `${EXT_LAYER_PREFIX}hid:${src.sourceId}:${rawLayer}`;
        if (!layerByLower.has(hiddenName.toLowerCase())) {
          const hidLayer: Layer = {
            name: hiddenName,
            color: srcLayer?.color ?? '#888888',
            visible: false,
            locked: false,
            frozen: true,
            linetype: srcLayer?.linetype ?? 'CONTINUOUS',
            ...(srcLayer?.linetypeName ? { linetypeName: srcLayer.linetypeName } : {}),
            lineweight: srcLayer?.lineweight ?? 0.25,
            printable: false,
          };
          mergedLayers.push(hidLayer);
          layerByLower.set(hiddenName.toLowerCase(), hidLayer);
        }
        layerNameMap.set(cacheKey, hiddenName);
        return hiddenName;
      }

      if (isNonCutting) {
        if (!existing) {
          const ncLayer: Layer = {
            name: rawLayer,
            color: srcLayer?.color ?? '#94a3b8',
            visible: true,
            locked: false,
            frozen: false,
            linetype: srcLayer?.linetype ?? 'CONTINUOUS',
            ...(srcLayer?.linetypeName ? { linetypeName: srcLayer.linetypeName } : {}),
            lineweight: srcLayer?.lineweight ?? 0.25,
            printable: srcLayer?.printable ?? false,
          };
          mergedLayers.push(ncLayer);
          layerByLower.set(key, ncLayer);
        } else if ((!existing.visible || existing.frozen) && !extractOpts.excludeNonCuttingLayers) {
          const visName = `${EXT_LAYER_PREFIX}${src.sourceId}:${rawLayer}`;
          if (!layerByLower.has(visName.toLowerCase())) {
            const visLayer: Layer = {
              name: visName,
              color: srcLayer?.color ?? '#e2e8f0',
              visible: true,
              locked: false,
              frozen: false,
              linetype: srcLayer?.linetype ?? 'CONTINUOUS',
              ...(srcLayer?.linetypeName ? { linetypeName: srcLayer.linetypeName } : {}),
              lineweight: srcLayer?.lineweight ?? 0.25,
              printable: true,
            };
            mergedLayers.push(visLayer);
            layerByLower.set(visName.toLowerCase(), visLayer);
          }
          layerNameMap.set(cacheKey, visName);
          return visName;
        }
        layerNameMap.set(cacheKey, rawLayer);
        return rawLayer;
      }

      // Normal cutting layer: reuse clean layer name only when absent OR compatible (visible, thawed, and matching printability)
      if (!existing) {
        const added: Layer = {
          name: rawLayer,
          color: srcLayer?.color ?? '#e2e8f0',
          visible: true,
          locked: false,
          frozen: false,
          linetype: srcLayer?.linetype ?? 'CONTINUOUS',
          ...(srcLayer?.linetypeName ? { linetypeName: srcLayer.linetypeName } : {}),
          lineweight: srcLayer?.lineweight ?? 0.25,
          printable: srcPrintable,
        };
        mergedLayers.push(added);
        layerByLower.set(key, added);
        layerNameMap.set(cacheKey, rawLayer);
        return rawLayer;
      }
      if (existing.visible && !existing.frozen && (existing.printable !== false || !srcPrintable)) {
        layerNameMap.set(cacheKey, existing.name);
        return existing.name;
      }
      // Collides with a hidden/frozen/non-printable base layer -> isolate on internal layer (sanitized back on export/apply)
      const isoName = `${EXT_LAYER_PREFIX}${src.sourceId}:${rawLayer}`;
      if (!layerByLower.has(isoName.toLowerCase())) {
        const isoLayer: Layer = {
          name: isoName,
          color: srcLayer?.color ?? '#e2e8f0',
          visible: true,
          locked: false,
          frozen: false,
          linetype: srcLayer?.linetype ?? 'CONTINUOUS',
          ...(srcLayer?.linetypeName ? { linetypeName: srcLayer.linetypeName } : {}),
          lineweight: srcLayer?.lineweight ?? 0.25,
          printable: true,
        };
        mergedLayers.push(isoLayer);
        layerByLower.set(isoName.toLowerCase(), isoLayer);
      }
      layerNameMap.set(cacheKey, isoName);
      return isoName;
    };

    // Add namespaced block definitions (top-level INSERT scaling scales exploded geometry once)
    for (const [origName, def] of Object.entries(src.doc.blocks ?? {})) {
      const mappedName = blockMap.get(origName)!;
      mergedBlocks[mappedName] = {
        ...def,
        name: mappedName,
        entities: def.entities.map((be, idx) => {
          const vis = isEntityVisible(be, src.doc);
          const remapped = remapBlockNamesInEntity(be, blockMap);
          return {
            ...remapped,
            id: `${EXT_ENTITY_PREFIX}${src.sourceId}:blk:${origName}:${idx}:${be.id}`,
            layer: be.layer === '0' ? '0' : resolveLayerName(be.layer, vis),
          };
        }),
      };
    }

    // Scale & namespace top-level entities from this external source
    const scaledEnts: CadEntity[] = [];
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    const tempDoc: CadDocument = {
      ...createBlankDocument(src.fileName),
      settings: { ...baseDoc.settings, units: targetUnits },
      layers: mergedLayers,
      blocks: mergedBlocks,
      entities: [],
    };

    // The packed copies are left out below, so read which outline they were nested on first.
    const srcStock = nestRemnantStockIds(src.doc);
    for (let i = 0; i < src.doc.entities.length; i++) {
      const orig = src.doc.entities[i];
      if (orig.isoLinkId || isKerfToolpath(orig) || (orig.type === 'polyline' && orig.nestedOutput) || orig.nestCopy) continue;
      const vis = isEntityVisible(orig, src.doc);
      const scaled = needsScale ? scaleEntity(orig, { x: 0, y: 0 }, factor) : orig;
      const remapped = remapBlockNamesInEntity(scaled, blockMap);
      const nsEnt: CadEntity = {
        ...remapped,
        id: `${EXT_ENTITY_PREFIX}${src.sourceId}:${i}:${orig.id}`,
        layer: resolveLayerName(orig.layer, vis),
      };
      if (srcStock.has(orig.id)) extRemnantIds.add(nsEnt.id);
      scaledEnts.push(nsEnt);
      const bb = entityBBox(nsEnt, tempDoc);
      if (isBBoxValid(bb)) {
        if (bb.minX < minX) minX = bb.minX;
        if (bb.minY < minY) minY = bb.minY;
        if (bb.maxX > maxX) maxX = bb.maxX;
        if (bb.maxY > maxY) maxY = bb.maxY;
      }
    }

    const width = Number.isFinite(maxX - minX) ? Math.max(mmToTarget(10), maxX - minX) : mmToTarget(100);
    const height = Number.isFinite(maxY - minY) ? Math.max(mmToTarget(10), maxY - minY) : mmToTarget(100);
    const laneAdvance = width + Math.max(laneGap, width * 0.25);

    preparedExternal.push({
      src,
      entities: scaledEnts,
      minX: Number.isFinite(minX) ? minX : 0,
      minY: Number.isFinite(minY) ? minY : 0,
      width,
      height,
      laneAdvance,
    });
  }

  // Use the EXACT same laneAdvance sum for overlap check & cursor placement (plus sourceBoundaryKey guarantees isolation!)
  const totalExtSpan = preparedExternal.reduce((acc, item) => acc + item.laneAdvance, 0);
  let cursorX = 0;
  if (hasBaseBounds) {
    const extFitsCleanlyBeforeBase = totalExtSpan + laneGap < baseMinX;
    if (extFitsCleanlyBeforeBase && Math.abs(baseMaxX) >= 1e6) {
      cursorX = 0;
    } else {
      cursorX = baseMaxX + laneGap;
    }
  }

  for (const item of preparedExternal) {
    const dx = cursorX - item.minX;
    const dy = -item.minY;
    for (const ent of item.entities) {
      const shifted = Math.abs(dx) > 1e-9 || Math.abs(dy) > 1e-9 ? translateEntity(ent, dx, dy) : ent;
      mergedEntities.push(shifted);
      sourceEntityIds.push(shifted.id);
    }
    cursorX += item.laneAdvance;
  }

  const compositeDoc: CadDocument = {
    ...baseDoc,
    layers: mergedLayers,
    blocks: mergedBlocks,
    entities: mergedEntities,
  };

  const extraction = extractNestableParts(compositeDoc, sourceEntityIds, {
    ...extractOpts,
    exchangeSources: new Set(externalSources.filter(s => s.doc.importedCadFormat).map(s => EXT_ENTITY_PREFIX + s.sourceId)),
  });

  const extById = new Map<string, NestExternalSource>();
  for (const src of externalSources) extById.set(src.sourceId, src);

  const partCountBySourceId = new Map<string, number>();
  const skippedCountBySourceId = new Map<string, number>();
  if (includeBaseDoc) {
    partCountBySourceId.set('drawing', 0);
    skippedCountBySourceId.set('drawing', 0);
  }
  for (const src of externalSources) {
    partCountBySourceId.set(src.sourceId, 0);
    skippedCountBySourceId.set(src.sourceId, 0);
  }

  const partSourceId = new Map<string, string>();
  for (const p of extraction.parts) {
    let sid = 'drawing';
    for (const eid of p.sourceEntityIds) {
      const parsed = parseExternalSourceIdFromEntityId(eid);
      if (parsed) {
        sid = parsed;
        break;
      }
    }
    partSourceId.set(p.id, sid);
    partCountBySourceId.set(sid, (partCountBySourceId.get(sid) ?? 0) + 1);
  }

  for (const sk of extraction.skipped) {
    const sid = parseExternalSourceIdFromEntityId(sk.entityId) ?? 'drawing';
    skippedCountBySourceId.set(sid, (skippedCountBySourceId.get(sid) ?? 0) + 1);
  }

  const seenIdxBySource = new Map<string, number>();
  const partMetaById = new Map<string, NestPartSourceMeta>();
  const sourceOrderIndex = new Map<string, number>();
  sourceOrderIndex.set('drawing', 0);
  externalSources.forEach((src, i) => sourceOrderIndex.set(src.sourceId, i + 1));

  // Preserve deterministic source order (drawing first, then each external source in the order added—
  // with multi-file batches naturally sorted by filename—so spreadsheet rows stay aligned with Excel pastes!)
  const orderedExtracted = extraction.parts
    .map((p, origIdx) => ({ p, origIdx, srcRank: sourceOrderIndex.get(partSourceId.get(p.id) ?? 'drawing') ?? 999999 }))
    .sort((a, b) => a.srcRank - b.srcRank || a.origIdx - b.origIdx)
    .map((entry) => entry.p);

  const relabeledParts: ExtractedNestPart[] = orderedExtracted.map((p) => {
    const sid = partSourceId.get(p.id) ?? 'drawing';
    const ext = extById.get(sid);
    if (!ext) {
      partMetaById.set(p.id, {
        partId: p.id,
        sourceId: 'drawing',
        sourceName: baseDoc.name || 'Drawing',
        sourceKind: 'drawing',
        displayLabel: p.label,
      });
      return p;
    }
    const idx = (seenIdxBySource.get(sid) ?? 0) + 1;
    seenIdxBySource.set(sid, idx);
    const totalFromFile = partCountBySourceId.get(sid) ?? 1;
    const displayLabel =
      totalFromFile > 1
        ? p.partName
          ? `${ext.fileName} · ${p.partName}`
          : `${ext.fileName} #${idx}`
        : ext.fileName;
    const unitConvertedFrom = ext.originalUnits !== targetUnits ? ext.originalUnits : undefined;
    partMetaById.set(p.id, {
      partId: p.id,
      sourceId: sid,
      sourceName: ext.fileName,
      sourceKind: ext.kind,
      displayLabel,
      unitConvertedFrom,
    });
    return { ...p, label: displayLabel };
  });

  return {
    compositeDoc,
    sourceEntityIds,
    activeDocEntityIds,
    parts: relabeledParts,
    skipped: extraction.skipped,
    partMetaById,
    partCountBySourceId,
    skippedCountBySourceId,
    doubtfulLayers: extraction.doubtfulLayers ?? [],
    detachedHoleCount: extraction.detachedHoleCount ?? 0,
    legacyKerfCount: extraction.legacyKerfCount ?? 0,
    earlierRemnantIds: new Set([...nestRemnantStockIds(compositeDoc), ...extRemnantIds]),
  };
}

// ============================================================================
// Spreadsheet Paste & Rotation Token Parsing (Excel / Google Sheets / CSV)
// ============================================================================

export function parseRotationToken(raw: string): NestPartRotOverride | null {
  const s = raw
    .trim()
    .toLowerCase()
    .replace(/°/g, '')
    .replace(/\s+/g, ' ');
  if (!s) return null;
  if (s === 'auto' || s === 'default' || s === '-' || s === 'inherit') return 'auto';
  if (
    s === '0' ||
    s === '0 lock' ||
    s === 'lock' ||
    s === 'locked' ||
    s === 'grain' ||
    s === 'grain lock' ||
    s === 'lås' ||
    s === 'låst' ||
    s === 'ingen' ||
    s === 'none'
  ) {
    return '0';
  }
  if (s === '0/180' || s === '0 / 180' || s === '0-180' || s === '180' || s === 'flip' || s === 'spejl') {
    return '0-180';
  }
  if (s === '90' || s === '90 steps' || s === '90 (4x)' || s === '90 (4×)' || s === '4x' || s === '4×') {
    return '90';
  }
  if (s === '45' || s === '45 steps' || s === '45 (8x)' || s === '45 (8×)' || s === '8x' || s === '8×') {
    return '45';
  }
  if (s === '15' || s === '15 steps' || s === '15 (24x)' || s === '15 (24×)' || s === '24x' || s === '24×') {
    return '15';
  }
  if (s === '5' || s === '5 free' || s === 'free' || s === 'any' || s === 'fri' || s === '72x' || s === '72×') {
    return '5';
  }
  return null;
}

/**
 * Parse a strict integer quantity string (accepts `4`, `0`, `3.00`, `3,00`; rejects `1.5`, `2,5`, `abc`, `-1`).
 */
export function parseStrictQtyToken(raw: string): { ok: true; value: number; capped: boolean } | { ok: false } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: false };
  // Allow optional decimal zeros like `3.00` or Danish `3,00`, reject non-numeric garbage
  if (!/^\d+(?:[.,]\d+)?$/.test(trimmed)) return { ok: false };
  const num = Number(trimmed.replace(',', '.'));
  if (!Number.isFinite(num) || !Number.isInteger(num) || num < 0) return { ok: false };
  return { ok: true, value: Math.min(NEST_MAX_PART_QTY, num), capped: num > NEST_MAX_PART_QTY };
}

/**
 * Read what the user typed into a Parts-sheet quantity cell. Every digit counts: a number above
 * `NEST_MAX_PART_QTY` comes back lowered to the limit with `capped: true`, so the caller can say so.
 */
export function parseTypedQty(
  raw: string,
): { kind: 'empty' } | { kind: 'value'; value: number; typed: string; capped: boolean } {
  const typed = raw.replace(/[^\d]/g, '').replace(/^0+(?=\d)/, '');
  if (typed === '') return { kind: 'empty' };
  const num = Number(typed);
  if (!Number.isFinite(num) || num <= 0) return { kind: 'value', value: 0, typed, capped: false };
  const value = Math.min(NEST_MAX_PART_QTY, Math.floor(num));
  return { kind: 'value', value, typed, capped: num > NEST_MAX_PART_QTY };
}

export interface ParsedSpreadsheetRowPatch {
  /** Optional part/filename label from 3-column BOM paste (`Part\tQty\tRotation`). */
  rowLabel?: string;
  enabled?: boolean;
  qty?: number;
  rotation?: NestPartRotOverride;
}

export interface SpreadsheetPasteContext {
  parts: readonly ExtractedNestPart[];
  partMetaById: ReadonlyMap<string, NestPartSourceMeta>;
}

export interface SpreadsheetPasteResult {
  /** Strictly 1:1 with data lines (leading/interior empty or invalid lines produce `{}` so row offsets NEVER shift!). */
  rows: ParsedSpreadsheetRowPatch[];
  /** 1-based line numbers containing unreadable qty or rotation cells. */
  invalidLines: number[];
  /** 1-based line numbers whose quantity exceeded `NEST_MAX_PART_QTY` and was capped to it. */
  cappedLines: number[];
  /** True when a leading header row (e.g. `Qty\tRotation` or `Part\tAntal\tRotation`) was skipped. */
  headerSkipped: boolean;
  /** True when rows include a leading Part/File label column (`Part\tQty\tRotation` or `Part\tQty`). */
  hasNameColumn: boolean;
  /**
   * Non-empty when a headerless multi-column numeric paste (e.g. `123\t5\t` or `123\t5`)
   * could legitimately be interpreted EITHER as `Part + Qty` (matching loaded part `123.dxf`)
   * OR as sequential `Qty + Rotation` (Qty 123, Rotation 5°).
   * When present, `rows` is empty so NO part is silently mutated; the UI asks for a header row.
   */
  ambiguousNumericLabels: string[];
}

const HEADER_TOKEN_RE = /^(qty|quantity|antal|stk|count|rot|rotation|angle|vinkel|part|file|fil|name|navn|emne)$/i;
const NAME_HEADER_TOKEN_RE = /^(part|file|fil|name|navn|emne)$/i;
const QTY_HEADER_TOKEN_RE = /^(qty|quantity|antal|stk|count)$/i;
const ROT_HEADER_TOKEN_RE = /^(rot|rotation|angle|vinkel)$/i;
const SINGLE_DECIMAL_COMMA_RE = /^\s*\d+,\d+\s*$/;
const NUMERIC_LIKE_RE = /^[+-]?\d+(?:[.,]\d+)?$/;
const CAD_EXT_RE = /\.(dxf|dwg|svg|f2d|dwt|pdf)$/i;

function stripCadExt(name: string): string {
  return name.trim().toLowerCase().replace(CAD_EXT_RE, '');
}

export type BomRowMatchResolution =
  | { kind: 'matched'; partId: string }
  | { kind: 'ambiguous'; label: string; count: number }
  | { kind: 'unmatched'; label: string }
  | { kind: 'blank' };

/**
 * Resolve 3-column BOM paste labels strictly and unambiguously across the FULL set of extracted parts
 * (never restricted to filtered rows, and never matching `cover.dwg` against `cover.dxf`!):
 * - If the pasted label includes an explicit CAD extension (`.dxf`, `.dwg`, etc.), only exact label
 *   or exact `sourceName` (including extension) matches are allowed.
 * - Stem-only matching (without extension) is used ONLY when the pasted label has no CAD extension.
 * - Multi-contour ambiguity (e.g. `plate.dxf` matching `plate.dxf #1` and `plate.dxf #2`) is reported
 *   as `ambiguous` and NEVER silently applied to a single contour or fallback row.
 */
interface BomLookupIndex {
  byExactLabel: Map<string, ExtractedNestPart[]>;
  byExactSource: Map<string, ExtractedNestPart[]>;
  byStem: Map<string, ExtractedNestPart[]>;
}

function buildBomLookupIndex(
  allParts: readonly ExtractedNestPart[],
  partMetaById: ReadonlyMap<string, NestPartSourceMeta>,
): BomLookupIndex {
  const byExactLabel = new Map<string, ExtractedNestPart[]>();
  const byExactSource = new Map<string, ExtractedNestPart[]>();
  const byStem = new Map<string, ExtractedNestPart[]>();

  const pushUnique = (map: Map<string, ExtractedNestPart[]>, key: string, part: ExtractedNestPart) => {
    if (!key) return;
    const list = map.get(key) ?? [];
    if (!list.includes(part)) list.push(part);
    map.set(key, list);
  };

  for (const p of allParts) {
    const lblLower = p.label.trim().toLowerCase();
    pushUnique(byExactLabel, lblLower, p);
    const meta = partMetaById.get(p.id);
    const srcLower = meta?.sourceName.trim().toLowerCase() ?? '';
    if (srcLower) pushUnique(byExactSource, srcLower, p);
    pushUnique(byStem, stripCadExt(p.label), p);
    if (srcLower) pushUnique(byStem, stripCadExt(srcLower), p);
  }

  return { byExactLabel, byExactSource, byStem };
}

function resolveBomLabelFromIndex(
  rawLabel: string,
  hasValues: boolean,
  index: BomLookupIndex,
): BomRowMatchResolution {
  const trimmed = rawLabel.trim();
  if (!trimmed) {
    return hasValues ? { kind: 'unmatched', label: '(blank filename)' } : { kind: 'blank' };
  }
  const lower = trimmed.toLowerCase();
  const hasExplicitExt = CAD_EXT_RE.test(lower);

  let matches = index.byExactLabel.get(lower);
  if (!matches || matches.length === 0) {
    matches = index.byExactSource.get(lower);
  }
  if ((!matches || matches.length === 0) && !hasExplicitExt) {
    matches = index.byStem.get(stripCadExt(lower));
  }

  if (!matches || matches.length === 0) {
    return { kind: 'unmatched', label: trimmed };
  }
  if (matches.length > 1) {
    return { kind: 'ambiguous', label: trimmed, count: matches.length };
  }
  return { kind: 'matched', partId: matches[0].id };
}

export function resolveBomPasteRowTargets(
  rows: readonly ParsedSpreadsheetRowPatch[],
  allParts: readonly ExtractedNestPart[],
  partMetaById: ReadonlyMap<string, NestPartSourceMeta>,
): BomRowMatchResolution[] {
  const index = buildBomLookupIndex(allParts, partMetaById);
  return rows.map((patch): BomRowMatchResolution => {
    const hasValues =
      patch.enabled !== undefined || patch.qty !== undefined || patch.rotation !== undefined;
    return resolveBomLabelFromIndex(patch.rowLabel ?? '', hasValues, index);
  });
}

/**
 * Parse clipboard text pasted from Excel / Google Sheets / CSV into strictly row-aligned patches.
 * - Preserves BOTH leading and interior blank lines AND leading tabs (`\t90` -> blank Qty + Rotation 90°).
 * - Strips only trailing line terminators that Excel appends at the end of a copied block.
 * - Never splits Danish decimal commas (`2,5`) into two columns.
 * - Supports:
 *   - 1-column Qty (`\n4\n\n2`)
 *   - 2-column Qty + Rotation (`4\t90°\n\t0°`)
 *   - 3-column BOM (`bracket.dxf\t4\t90°`) with strict filename matching!
 *   - 1-column Rotation when pasted into the Rotation column.
 * - Automatically skips an optional leading header row (`Qty\tRotation`, `Antal;Rotation`, `Part\tQty\tRot`).
 */
export function parseSpreadsheetPaste(
  rawText: string,
  startCol: 'qty' | 'rotation',
  bomContext?: SpreadsheetPasteContext,
): SpreadsheetPasteResult {
  // Strip ONLY trailing line terminators (Excel appends a trailing CRLF).
  // NEVER strip leading newlines (a leading blank row in Excel MUST keep row 0 untouched!) or leading tabs!
  const normalized = rawText
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\n+$/g, '');
  if (normalized.length === 0) {
    return {
      rows: [],
      invalidLines: [],
      cappedLines: [],
      headerSkipped: false,
      hasNameColumn: false,
      ambiguousNumericLabels: [],
    };
  }

  const rawLines = normalized.split('\n');

  const splitCols = (line: string): string[] => {
    if (line.includes('\t')) return line.split('\t').map((c) => c.trim());
    if (line.includes(';')) return line.split(';').map((c) => c.trim());
    if (line.includes(',') && !SINGLE_DECIMAL_COMMA_RE.test(line)) {
      return line.split(',').map((c) => c.trim());
    }
    return [line.trim()];
  };

  const parsedLines = rawLines.map(splitCols);

  let startIdx = 0;
  let headerSkipped = false;
  let headerNameCol = -1;
  let headerQtyCol = -1;
  let headerRotCol = -1;

  if (
    parsedLines.length > 1 &&
    parsedLines[0].some((c) => c.length > 0) &&
    parsedLines[0].every((c) => c === '' || HEADER_TOKEN_RE.test(c))
  ) {
    let nCol = -1;
    let qCol = -1;
    let rCol = -1;
    let duplicateRole = false;
    for (let idx = 0; idx < parsedLines[0].length; idx++) {
      const tok = parsedLines[0][idx];
      if (!tok) continue;
      if (NAME_HEADER_TOKEN_RE.test(tok)) {
        if (nCol !== -1) duplicateRole = true;
        nCol = idx;
      } else if (QTY_HEADER_TOKEN_RE.test(tok)) {
        if (qCol !== -1) duplicateRole = true;
        qCol = idx;
      } else if (ROT_HEADER_TOKEN_RE.test(tok)) {
        if (rCol !== -1) duplicateRole = true;
        rCol = idx;
      }
    }
    const headerValidForTarget =
      !duplicateRole &&
      (startCol === 'qty'
        ? nCol !== -1 || qCol !== -1 || rCol !== -1
        : rCol !== -1 && nCol === -1 && qCol === -1);
    if (!headerValidForTarget) {
      // Malformed / duplicate-role header (e.g. `Qty\tRotation\tQty`) or Qty/Part header pasted into Rotation:
      // refuse cleanly without falling through to headerless guessing or shifting data rows!
      return {
        rows: [],
        invalidLines: [1],
        cappedLines: [],
        headerSkipped: false,
        hasNameColumn: false,
        ambiguousNumericLabels: [],
      };
    }
    startIdx = 1;
    headerSkipped = true;
    headerNameCol = nCol;
    headerQtyCol = qCol;
    headerRotCol = rCol;
  }

  const dataLines = parsedLines.slice(startIdx);
  const bomIndex =
    bomContext && bomContext.parts.length > 0
      ? buildBomLookupIndex(bomContext.parts, bomContext.partMetaById)
      : null;
  const hasBomContext = bomIndex !== null;
  // Conservative match (unique OR multi-contour ambiguous) — used strictly to DETECT numeric ambiguity!
  const matchesAnyLoadedPart = (label: string): boolean => {
    if (!label || !bomIndex) return false;
    const res = resolveBomLabelFromIndex(label, true, bomIndex);
    return res.kind === 'matched' || res.kind === 'ambiguous';
  };
  // Strict unique match ONLY — required before a sibling row may override numeric ambiguity or vote for numeric BOM!
  const matchesLoadedPartUniquely = (label: string): boolean => {
    if (!label || !bomIndex) return false;
    const res = resolveBomLabelFromIndex(label, true, bomIndex);
    return res.kind === 'matched';
  };

  // Pass 1: Reject multi-token or multi-column non-data headers anywhere in the remaining lines
  // (e.g. `Qty\tRotation\tQty\tNotes\n4\t90\t5\t`, `Qty\tNotes\n4\t90\t5` even if `Qty.dxf` is loaded, or `\nQty\tRotation\tQty\n4\t90\t5`).
  for (let i = startIdx; i < parsedLines.length; i++) {
    const nonEmpty = parsedLines[i].filter((c) => c !== '');
    if (nonEmpty.length === 0) continue;
    const headerTokenCount = nonEmpty.filter((c) => HEADER_TOKEN_RE.test(c)).length;
    if (headerTokenCount === 0) continue;
    const allNonDataText = nonEmpty.every(
      (c) => !parseStrictQtyToken(c).ok && parseRotationToken(c) === null,
    );
    if (headerTokenCount >= 2 || (nonEmpty.length >= 2 && allNonDataText)) {
      return {
        rows: [],
        invalidLines: [i + 1],
        cappedLines: [],
        headerSkipped: false,
        hasNameColumn: false,
        ambiguousNumericLabels: [],
      };
    }
  }

  // Detect BOM (`Part\tQty\tRotation` or `Part\tQty`) when pasted into Qty column:
  // 1. Explicit header present -> honor the exact declared header columns (incl. `Rotation\tQty`, `Part\tRotation\tQty`, etc.)!
  // 2. Headerless paste: ONLY rows valid under the BOM schema that carry a value may vote for `hasNameColumn`,
  //    AND neither an unmatched row (`missing.dxf\t7\t`, `2\t5\t0`) nor an ambiguous multi-contour filename (`plate.dxf\t5`)
  //    can override a dual-valid numeric ambiguity (`4\t90` when `4.dxf` is loaded)!
  const headerDeclaresNameCol = headerSkipped && headerNameCol !== -1;

  const isValidBomRow = (cols: string[]): boolean => {
    if (cols.length < 2) return false;
    if (cols.slice(3).some((c) => c !== '')) return false;
    if (cols[1] !== '' && !parseStrictQtyToken(cols[1]).ok) return false;
    const c2 = cols[2] ?? '';
    if (c2 !== '' && parseRotationToken(c2) === null) return false;
    return true;
  };
  const hasBomPayloadValue = (cols: string[]): boolean => cols[1] !== '' || (cols[2] ?? '') !== '';
  const isValidSequentialRow = (cols: string[]): boolean =>
    cols.length >= 2 &&
    cols.slice(2).every((c) => c === '') &&
    cols[0] !== '' &&
    parseStrictQtyToken(cols[0]).ok &&
    (cols[1] === '' || parseRotationToken(cols[1]) !== null);

  const hasAnyValidSequentialRow = dataLines.some(isValidSequentialRow);

  const isUnambiguousThreeColBomRow = (cols: string[]): boolean => {
    if (!isValidBomRow(cols) || cols.length < 3 || (cols[2] ?? '') === '') return false;
    // If col 0 is numeric and a valid sequential sibling exists, require col 0 to uniquely match a loaded part
    // so an unmatched or ambiguous 3-number row (`4\t90\n2\t5\t0`) cannot flip valid row 1 into BOM mode!
    if (hasBomContext && cols[0] !== '' && parseStrictQtyToken(cols[0]).ok && hasAnyValidSequentialRow) {
      return matchesLoadedPartUniquely(cols[0]);
    }
    return true;
  };
  const isUnambiguousNamedFirstColRow = (cols: string[]): boolean =>
    isValidBomRow(cols) &&
    hasBomPayloadValue(cols) &&
    cols[0] !== '' &&
    !parseStrictQtyToken(cols[0]).ok &&
    !NUMERIC_LIKE_RE.test(cols[0]);
  const isUnambiguousQtyOnlySecondColInThreeColRow = (cols: string[]): boolean => {
    if (
      !isValidBomRow(cols) ||
      cols.length < 3 ||
      cols[0] === '' ||
      cols[1] === '' ||
      (cols[2] ?? '') !== '' ||
      parseRotationToken(cols[1]) !== null
    ) {
      return false;
    }
    if (!hasBomContext) return true;
    return matchesLoadedPartUniquely(cols[0]);
  };

  // Evaluate dual-valid numeric ambiguity BEFORE headerless BOM promotion when loaded parts are known:
  // a row is genuinely ambiguous when it is simultaneously valid under BOTH sequential (Qty+Rot) AND BOM (Part+Qty)
  // and its col 0 matches ANY loaded part (`123\t5\t`, `123\t5`, `123\t\t`, `123\t`, `4\t90`).
  // Only an unambiguous BOM row whose filename resolves UNIQUELY (`kind === 'matched'`) can override this guard!
  if (startCol === 'qty' && !headerSkipped && hasBomContext) {
    const ambiguousLabels: string[] = [];
    for (const cols of dataLines) {
      if (isValidSequentialRow(cols) && isValidBomRow(cols) && matchesAnyLoadedPart(cols[0])) {
        if (!ambiguousLabels.includes(cols[0])) ambiguousLabels.push(cols[0]);
      }
    }
    if (ambiguousLabels.length > 0) {
      const hasUniquelyMatchedBomEvidence = dataLines.some(
        (cols) =>
          (isUnambiguousThreeColBomRow(cols) ||
            isUnambiguousNamedFirstColRow(cols) ||
            isUnambiguousQtyOnlySecondColInThreeColRow(cols)) &&
          matchesLoadedPartUniquely(cols[0]),
      );
      if (!hasUniquelyMatchedBomEvidence) {
        return {
          rows: [],
          invalidLines: [],
          cappedLines: [],
          headerSkipped: false,
          hasNameColumn: false,
          ambiguousNumericLabels: ambiguousLabels,
        };
      }
    }
  }

  const hasValidThreeColBom = dataLines.some(isUnambiguousThreeColBomRow);
  const hasValidNamedFirstCol = dataLines.some(isUnambiguousNamedFirstColRow);
  const hasValidQtyOnlySecondColInThreeCol = dataLines.some(isUnambiguousQtyOnlySecondColInThreeColRow);

  const hasNameColumn =
    startCol === 'qty' &&
    (headerDeclaresNameCol ||
      (!headerSkipped &&
        (hasValidThreeColBom || hasValidNamedFirstCol || hasValidQtyOnlySecondColInThreeCol)));

  const nameColIdx = headerSkipped ? headerNameCol : hasNameColumn ? 0 : -1;

  // Pass 2 (schema-aware): Reject misplaced single-token header rows (e.g. `\nQty\n4`, `\nRotation\n90`,
  // or `Qty\tRotation\n4\t90\nQty\t\n2\t45`), while preserving a value-less BOM row for a loaded part literally named `Qty.dxf` (`cover\t4\nQty\t`)!
  for (let i = startIdx; i < parsedLines.length; i++) {
    const cols = parsedLines[i];
    const nonEmpty = cols.filter((c) => c !== '');
    if (nonEmpty.length !== 1 || !HEADER_TOKEN_RE.test(nonEmpty[0])) continue;
    const isLoadedPartNameOnly =
      hasNameColumn &&
      nameColIdx >= 0 &&
      cols[nameColIdx] === nonEmpty[0] &&
      matchesAnyLoadedPart(nonEmpty[0]);
    if (!isLoadedPartNameOnly) {
      return {
        rows: [],
        invalidLines: [i + 1],
        cappedLines: [],
        headerSkipped: false,
        hasNameColumn: false,
        ambiguousNumericLabels: [],
      };
    }
  }
  const qtyColIdx =
    startCol === 'rotation'
      ? -1
      : headerSkipped
        ? headerQtyCol
        : hasNameColumn
          ? 1
          : 0;
  const rotColIdx =
    startCol === 'rotation'
      ? headerSkipped
        ? headerRotCol
        : 0
      : headerSkipped
        ? headerRotCol
        : hasNameColumn
          ? 2
          : 1;

  const rows: ParsedSpreadsheetRowPatch[] = [];
  const invalidLines: number[] = [];
  const cappedLines: number[] = [];

  for (let i = startIdx; i < parsedLines.length; i++) {
    const lineNum = i + 1;
    const cols = parsedLines[i];
    const patch: ParsedSpreadsheetRowPatch = {};
    let lineInvalid = false;
    let lineCapped = false;

    // Blank line -> emit empty no-op patch to preserve exact 1:1 row alignment!
    if (cols.every((c) => c === '')) {
      rows.push(patch);
      continue;
    }

    // Any non-empty cell outside the mapped columns makes the line invalid!
    for (let cIdx = 0; cIdx < cols.length; cIdx++) {
      if (cols[cIdx] !== '' && cIdx !== nameColIdx && cIdx !== qtyColIdx && cIdx !== rotColIdx) {
        lineInvalid = true;
        break;
      }
    }

    if (nameColIdx >= 0 && cols[nameColIdx]) {
      patch.rowLabel = cols[nameColIdx];
    }

    if (qtyColIdx >= 0) {
      const qtyRaw = cols[qtyColIdx] ?? '';
      if (qtyRaw !== '') {
        const parsedQty = parseStrictQtyToken(qtyRaw);
        if (parsedQty.ok) {
          if (parsedQty.capped) lineCapped = true;
          if (parsedQty.value <= 0) {
            patch.enabled = false;
          } else {
            patch.enabled = true;
            patch.qty = parsedQty.value;
          }
        } else {
          lineInvalid = true;
        }
      }
    }

    if (rotColIdx >= 0) {
      const rotRaw = cols[rotColIdx] ?? '';
      if (rotRaw !== '') {
        const rot = parseRotationToken(rotRaw);
        if (rot) {
          patch.rotation = rot;
        } else {
          lineInvalid = true;
        }
      }
    }

    if (lineInvalid) {
      invalidLines.push(lineNum);
      // Atomic per-line rejection: never half-apply a corrupt/unreadable line; preserve exact 1:1 row alignment!
      rows.push({});
    } else {
      if (lineCapped) cappedLines.push(lineNum);
      rows.push(patch);
    }
  }

  return {
    rows,
    invalidLines,
    cappedLines,
    headerSkipped,
    hasNameColumn,
    ambiguousNumericLabels: [],
  };
}
