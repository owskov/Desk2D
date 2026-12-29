import { referencedDimStyle, mergeDimStyle } from './dimensionStyleRef';
import { isSurfaceFinish, roughnessText } from './surfaceFinish';
import { finishWallSegments, jointOutlines } from './wallJoints';
import { remapFilletMemoryIds } from './filletMemory';
import {
  angleBetweenPoints,
  arcEndpoints,
  arcLength,
  arcMidpoint,
  arcSweepCCW,
  arcToBulge,
  BBox,
  bboxCenter,
  bboxContainsBBox,
  bboxContainsPoint,
  bboxExpand,
  bboxFromArc,
  bboxFromCircle,
  bboxFromEllipse,
  bboxFromPoints,
  bboxIntersects,
  bboxUnion,
  booleanLoops2D,
  booleanLoopsWithCurves2D,
  bulgeToArc,
  clipArcToPolygons,
  clipCircleToPolygons,
  clipSegmentToPolygons,
  clipTextToPolygons,
  closestPointOnArc,
  closestPointOnCircle,
  closestPointOnSegment,
  computeMLineOutlines,
  CurvePrimitive,
  decomposePolyline,
  dist,
  distPointToSegment,
  ellipsePerimeter,
  ellipseArcSweep,
  ellipseArea,
  ellipticalArcLength,
  emptyBBox,
  exactLoopLength,
  exactLoopTagFits,
  ExactLoopArea,
  compactExactLoops,
  CurveMeasure,
  isFullEllipseSweep,
  measureSampledCurve,
  polygonSignedArea,
  polylineIsClosedLoop,
  polylineSignedArea,
  tagExactLoop,
  eqPt,
  EPS,
  findBoundaryLeakPoints,
  generateHatchSegments,
  getTracedLoopExactMeasure,
  interiorPointOfPolygon,
  isAngleOnArc,
  isArcFullyInsidePolygons,
  isBBoxValid,
  isDiskFullyInsidePolygons,
  isPathFullyInsidePolygons,
  isSegmentFullyInsidePolygons,
  matApply,
  matBlockTransform,
  matInvert,
  matMultiply,
  Matrix2D,
  midpoint,
  mirrorPoint,
  normalizeAngle,
  pointInBulgePolyline,
  pointInPolygon,
  pointInsideAllPolygons,
  pointOnEllipse,
  Point2D,
  polarPoint,
  fillLoopsArea,
  polygonArea,
  polygonCentroid,
  polylineLength,
  PolylineVertex,
  projectPointOnLine,
  RAD2DEG,
  rotatePoint,
  sampleArc,
  sampleBulgeLoopForFill,
  sampleCircleWithClipIntersections,
  sampleEllipse,
  sampleEllipticalArc,
  sampleNurbsCurve,
  samplePolyline,
  sampleSpline,
  scalePoint,
  segmentIntersectsRect,
  sub,
  traceEnclosedCycle,
  traceEnclosedFaces,
  traceEnclosedFacesWithGapTolerance,
  traceEnclosedPolyline,
  traceEnclosedPolylineWithGapTolerance,
  type TracedFace,
  TWO_PI,
  unitDir,
  transferPolylineWidths,
  polylineMaxWidth,
} from '@geom/index';
import {
  ArcEntity,
  ArcTextEntity,
  BlockAttributeDef,
  BlockDefinition,
  DynamicBlockParam,
  CadDocument,
  CadEntity,
  DimensionEntity,
  DimStyle,
  DrawingSettings,
  EllipseEntity,
  GradientEntity,
  HatchEntity,
  ImageEntity,
  InsertEntity,
  Layer,
  LeaderEntity,
  LineEntity,
  LinetypeName,
  MLineEntity,
  MTextEntity,
  PdfUnderlayEntity,
  SplineEntity,
  PolylineEntity,
  RayEntity,
  RegionEntity,
  TableEntity,
  TextEntity,
  TextStyle,
  UcsState,
  XLineEntity,
  XrefEntity,
} from './types';
import { withDimDecimalSeparator, type DimDecimalSeparator } from './dimDecimalSeparator';
import { isPartialArcExtent, transformArcExtent } from './radialArcExtent';
import { getLayer, getLayerExactMap, isEntityLocked, isEntityVisible, layerColorAci, LINETYPE_DASHES, LINEWEIGHT_BYBLOCK, resolveEntityLinetype, resolveEntityLineweight, setInlineBlockColor } from './colors';
import { layoutToleranceCell, parseToleranceCellTokens } from './gdtFrameText';
import { xrefChildDoc } from './xrefLayers';
import { blockInsertionScale, setBlockLinetypeScale } from './linetypeScale';
import { peekCachedStraightDimensionNeighborLayout, resolveStraightDimensionNeighborLayout, type NeighborResolverHelpers } from './dimensionNeighbors';
import { entityLinetypeName } from './linetypePatterns';
import { parseRichMText } from './richMtext';
import { distanceToOutline, outlineGripCorners, visibleUnderlayOutline } from './underlayOutline';
import {
  CJK_TEXT_RE,
  estimateTextWidth,
  leaderPointsLeft,
  leaderTextOrigin,
  MTEXT_STACK_CAP,
  mtextLinePitch,
  mtextShownHeight,
  TABLE_TITLE_ROW,
  TABLE_TITLE_SCALE,
  tableTextBaseline,
  TEXT_ASCENT,
  TEXT_CHAR_WIDTH,
  TEXT_DESCENT,
  TEXT_LINE_PITCH,
  TEXT_DISPLAY_FONT_SCALE,
  textEmSize,
} from './textMetrics';
import { polylineSegmentBulge, polylineSegmentEnd } from '../parametric/bulgeSegment';
import {
  CompiledInsert,
  DocumentSceneIndex,
  FlatBvh2D,
  getCachedPolylinePieces,
  getEntityById,
  computeLayerVisSignature,
  getOrCreateDocumentSceneIndex,
} from './spatialIndex';
import {
  cloneRegionCurves,
  expandOperandEdgeCurves,
  getCachedPolylineTessellatedCurves,
  getCachedRegionSnapData,
  mirrorRegionCurves,
  reconstructRegionCurves,
  RegionSourceCurve,
  rotateRegionCurves,
  scaleRegionCurves,
  stretchRegionCurves,
  stretchRegionCurvesByDelta,
  transformRegionCurvesByMatrix,
  translateRegionCurves,
} from './regionSnap';

let _idCounter = 1;

function transformFillLoops(entity: HatchEntity | GradientEntity | RegionEntity, transform: (p: Point2D) => Point2D): void {
  entity.loops = entity.loops.map((loop) => loop.map(transform));
  if (entity.type !== 'region' && entity.associativeBoundary) {
    entity.associativeBoundary = {
      ...entity.associativeBoundary,
      loops: entity.associativeBoundary.loops.map((loop) => loop.map(transform)),
    };
  }
}

export function createId(prefix = 'e'): string {
  return `${prefix}_${Date.now().toString(36)}_${(_idCounter++).toString(36)}`;
}

function fastDeepCloneEntity<T extends CadEntity>(entity: T): T {
  switch (entity.type) {
    case 'line':
      return {
        ...entity,
        p1: { x: entity.p1.x, y: entity.p1.y },
        p2: { x: entity.p2.x, y: entity.p2.y },
        ...(entity.filletMemory
          ? { filletMemory: { ...entity.filletMemory, corner: { ...entity.filletMemory.corner } } }
          : {}),
      };
    case 'arc':
      return {
        ...entity,
        center: { x: entity.center.x, y: entity.center.y },
        ...(entity.filletMemory
          ? { filletMemory: { ...entity.filletMemory, corner: { ...entity.filletMemory.corner } } }
          : {}),
      };
    case 'circle':
    case 'ellipse':
    case 'donut':
      return { ...entity, center: { x: entity.center.x, y: entity.center.y } };
    case 'point':
    case 'text':
    case 'mtext':
      return { ...entity, position: { x: entity.position.x, y: entity.position.y } };
    case 'image':
      return {
        ...entity,
        position: { x: entity.position.x, y: entity.position.y },
        ...(entity.clipPolygon ? { clipPolygon: entity.clipPolygon.map((p) => ({ x: p.x, y: p.y })) } : {}),
        ...(entity.clipOffPolygon ? { clipOffPolygon: entity.clipOffPolygon.map((p) => ({ x: p.x, y: p.y })) } : {}),
      };
    case 'pdfunderlay':
      return {
        ...entity,
        position: { x: entity.position.x, y: entity.position.y },
        // Immutable structural sharing: never deep-clone every PDF page on MOVE/ROTATE/SCALE/MIRROR preview or undo!
        pages: entity.pages,
        ...(entity.pageDimensions ? { pageDimensions: entity.pageDimensions } : {}),
        ...(entity.clipPolygon ? { clipPolygon: entity.clipPolygon.map((p) => ({ x: p.x, y: p.y })) } : {}),
      };
    case 'xline':
    case 'ray':
      return {
        ...entity,
        origin: { x: entity.origin.x, y: entity.origin.y },
        dir: { x: entity.dir.x, y: entity.dir.y },
      };
    case 'polyline':
      return {
        ...entity,
        vertices: entity.vertices.map((v) => (v.bulge ? { x: v.x, y: v.y, bulge: v.bulge } : { x: v.x, y: v.y })),
        ...(entity.slotMeta
          ? {
              slotMeta: {
                ...entity.slotMeta,
                center1: { ...entity.slotMeta.center1 },
                center2: { ...entity.slotMeta.center2 },
                ...(entity.slotMeta.arcCenter ? { arcCenter: { ...entity.slotMeta.arcCenter } } : {}),
              },
            }
          : {}),
      };
    case 'spline':
      return {
        ...entity,
        points: entity.points.map((p) => ({ x: p.x, y: p.y })),
        ...(entity.knots ? { knots: entity.knots.slice() } : {}),
        ...(entity.weights ? { weights: entity.weights.slice() } : {}),
      };
    case 'hatch': {
      const { associativeBoundary } = entity;
      return {
        ...entity,
        loops: entity.loops.map((loop) => loop.map((p) => ({ ...p }))),
        ...(entity.associativeIds ? { associativeIds: entity.associativeIds.slice() } : {}),
        ...(entity.associativeLoopGroups
          ? { associativeLoopGroups: entity.associativeLoopGroups.map((g) => (g ? g.slice() : null)) }
          : {}),
        ...(associativeBoundary ? { associativeBoundary: {
          loops: associativeBoundary.loops.map((loop) => loop.map((p) => ({ ...p }))),
          pieces: associativeBoundary.pieces.map(({ outer, holes }) => ({ outer, holes: holes.slice() })),
        } } : {}),
      };
    }
    case 'region':
      return {
        ...entity,
        loops: entity.loops.map((loop) => loop.map((p) => ({ x: p.x, y: p.y }))),
        ...(entity.exactLoops ? { exactLoops: entity.exactLoops.map((t) => (t ? { ...t, f: t.f.slice(), ...(t.g ? { g: t.g.slice() } : {}) } : null)) } : {}),
        ...(entity.curves ? { curves: cloneRegionCurves(entity.curves) } : {}),
      };
    case 'wipeout':
      return {
        ...entity,
        points: entity.points.map((p) => ({ x: p.x, y: p.y })),
      };
    case 'mline':
      return {
        ...entity,
        points: entity.points.map((p) => ({ x: p.x, y: p.y })),
        ...(entity.openings ? { openings: entity.openings.map((op) => ({ ...op })) } : {}),
      };
    case 'leader':
      return {
        ...entity,
        points: entity.points.map((p) => ({ x: p.x, y: p.y })),
        ...(entity.extraLeaders
          ? { extraLeaders: entity.extraLeaders.map((b) => b.map((p) => ({ x: p.x, y: p.y }))) }
          : {}),
      };
    case 'dimension':
      return {
        ...entity,
        p1: { x: entity.p1.x, y: entity.p1.y },
        p2: { x: entity.p2.x, y: entity.p2.y },
        ...(entity.p3 ? { p3: { x: entity.p3.x, y: entity.p3.y } } : {}),
        textPos: { x: entity.textPos.x, y: entity.textPos.y },
        ...(entity.userTextPos ? { userTextPos: { x: entity.userTextPos.x, y: entity.userTextPos.y } } : {}),
        ...(entity.ordinateOrigin ? { ordinateOrigin: { x: entity.ordinateOrigin.x, y: entity.ordinateOrigin.y } } : {}),
        ...(entity.jogPoint ? { jogPoint: { x: entity.jogPoint.x, y: entity.jogPoint.y } } : {}),
        ...(entity.breaks ? { breaks: entity.breaks.map((p) => ({ x: p.x, y: p.y })) } : {}),
        ...(entity.inspection ? { inspection: { ...entity.inspection } } : {}),
        ...(entity.assocRef1 ? { assocRef1: { ...entity.assocRef1 } } : {}),
        ...(entity.assocRef2 ? { assocRef2: { ...entity.assocRef2 } } : {}),
        ...(entity.assocRef3 ? { assocRef3: { ...entity.assocRef3 } } : {}),
        ...(entity.arcExtent ? { arcExtent: { ...entity.arcExtent } } : {}),
      };
    case 'arctext':
      return { ...entity, center: { x: entity.center.x, y: entity.center.y } };
    case 'tolerance':
      return {
        ...entity,
        position: { x: entity.position.x, y: entity.position.y },
        ...(entity.extraRows ? { extraRows: entity.extraRows.slice() } : {}),
        ...(entity.rawRows ? { rawRows: entity.rawRows.map((r) => r.slice()) } : {}),
      };
    default:
      if (typeof structuredClone === 'function') {
        return structuredClone(entity);
      }
      return JSON.parse(JSON.stringify(entity)) as T;
  }
}

export function cloneEntity<T extends CadEntity>(entity: T, newId = false): T {
  const copy = fastDeepCloneEntity(entity);
  if (copy.arrayMeta) {
    copy.arrayMeta = {
      ...copy.arrayMeta,
      ...(copy.arrayMeta.center ? { center: { x: copy.arrayMeta.center.x, y: copy.arrayMeta.center.y } } : {}),
    };
  }
  if (newId) {
    copy.id = createId();
    if ('dxfHandle' in copy) delete (copy as { dxfHandle?: string }).dxfHandle;
  }
  return copy;
}

/** The linetype new objects get: the one chosen on the Ribbon, else ByLayer (stregtype-indgang-01). */
export function currentLinetypeOf(settings: Pick<DrawingSettings, 'currentLinetype'>): LinetypeName {
  const lt = settings.currentLinetype;
  return lt !== undefined && Object.prototype.hasOwnProperty.call(LINETYPE_DASHES, lt) ? lt : 'BYLAYER';
}

export function makeBaseProps(doc: CadDocument): Omit<CadEntity, 'type'> {
  return {
    id: createId(),
    layer: doc.currentLayer || '0',
    color: 'BYLAYER',
    linetype: currentLinetypeOf(doc.settings),
    lineweight: -1,
    ltscale: 1,
    visible: true,
    ...(doc.settings.defaultTransparency && doc.settings.defaultTransparency > 0
      ? { transparency: doc.settings.defaultTransparency }
      : {}),
  } as Omit<CadEntity, 'type'>;
}

/** Resolve all child entities of a Block Insert into world space (honoring Dynamic Block values!) */
/**
 * Effective height of a `text` or `mtext` entity in drawing units: multiplied by `doc.settings.annotativeScale`
 * when `entity.annotative` is true in model space, and kept raw (`entity.height`) in paper space.
 */
export function effectiveTextHeight(
  doc: CadDocument,
  entity: Pick<TextEntity | MTextEntity, 'height' | 'annotative'>,
  inPaperSpace = false,
): number {
  if (inPaperSpace || !entity.annotative) return entity.height;
  const anno = doc.settings.annotativeScale;
  const factor = anno !== undefined && Number.isFinite(anno) && anno > 0
    ? anno
    : (doc.dimStyle?.scale !== undefined && Number.isFinite(doc.dimStyle.scale) && doc.dimStyle.scale > 0 ? doc.dimStyle.scale : 1);
  return Number.isFinite(factor) && factor > 0 ? entity.height * factor : entity.height;
}

/**
 * Effective callout text height of a `leader` entity in drawing units: multiplied by `doc.settings.annotativeScale`
 * when `entity.annotative` is true in model space, and kept raw (`entity.textHeight`) in paper space.
 */
export function effectiveLeaderTextHeight(
  doc: Pick<CadDocument, 'settings'> | undefined,
  entity: Pick<LeaderEntity, 'textHeight' | 'annotative'>,
  inPaperSpace = false,
): number {
  if (inPaperSpace || !entity.annotative) return entity.textHeight;
  const factor = doc?.settings?.annotativeScale ?? 1;
  return Number.isFinite(factor) && factor > 0 ? entity.textHeight * factor : entity.textHeight;
}

export interface ResolvedLeaderTextStyle {
  tStyle?: TextStyle;
  fontFamily: 'sans' | 'mono' | 'serif';
  widthFactor: number;
  obliqueDeg: number;
  bold: boolean;
  italic: boolean;
  strokeFont?: Exclude<TextStyle['strokeFont'], 'none' | undefined>;
}

/**
 * Resolve effective text style properties for a `leader` entity. Legacy leaders without style fields
 * resolve to plain `'sans'`, widthFactor `1`, obliqueDeg `0`, non-bold, non-italic.
 */
export function resolveLeaderTextStyle(
  doc: Pick<CadDocument, 'textStyles'> | undefined,
  entity: Pick<LeaderEntity, 'styleName' | 'fontFamily' | 'widthFactor' | 'obliqueDeg' | 'bold' | 'italic'>,
): ResolvedLeaderTextStyle {
  const tStyle = entity.styleName
    ? doc?.textStyles?.find((s) => s.name.toLowerCase() === entity.styleName!.toLowerCase())
    : undefined;
  const rawWf = entity.widthFactor ?? tStyle?.widthFactor ?? 1;
  const widthFactor = Number.isFinite(rawWf) && rawWf > 0 ? rawWf : 1;
  const rawObl = entity.obliqueDeg ?? tStyle?.obliqueDeg ?? 0;
  const obliqueDeg = Number.isFinite(rawObl) ? rawObl : 0;
  const strokeFont = tStyle?.strokeFont && tStyle.strokeFont !== 'none' ? tStyle.strokeFont : undefined;
  return {
    tStyle,
    fontFamily: entity.fontFamily ?? tStyle?.fontFamily ?? 'sans',
    widthFactor,
    obliqueDeg,
    bold: Boolean(entity.bold ?? tStyle?.bold),
    italic: Boolean(entity.italic ?? tStyle?.italic),
    strokeFont,
  };
}

function estimateStyledTextWidth(
  norm: string,
  th: number,
  widthFactor: number,
  style: Pick<ResolvedLeaderTextStyle, 'fontFamily' | 'bold'>,
): number {
  let units = 0;
  if (style.fontFamily === 'mono') {
    const perChar = style.bold ? 0.95 : 0.9;
    for (const ch of norm) units += CJK_TEXT_RE.test(ch) ? 1.04 : perChar;
  } else {
    const faceScale =
      style.fontFamily === 'serif'
        ? (style.bold ? 1.18 : 1.08)
        : (style.bold ? 1.1 : 1.02);
    for (const ch of norm) {
      if (CJK_TEXT_RE.test(ch)) {
        units += 1.04;
      } else if (/[ilIjtf1.,:;'|! ]/.test(ch)) {
        units += 0.52 * faceScale;
      } else if (/[MW]/.test(ch)) {
        units += 1.28 * faceScale;
      } else if (/[0-9—–]/.test(ch) || (ch !== ch.toLowerCase() && ch === ch.toUpperCase())) {
        units += 0.98 * faceScale;
      } else {
        units += 0.78 * faceScale;
      }
    }
  }
  return units * th * widthFactor;
}

/**
 * Estimate horizontal span of styled leader callout text, accounting for font family (serif/mono/sans),
 * bold weight, uppercase/wide glyphs, widthFactor, italic overhang, and oblique shear.
 */
function estimateLeaderTextSpan(
  text: string,
  th: number,
  rs: ResolvedLeaderTextStyle,
  left: boolean,
): { leftPad: number; rightSpan: number } {
  const norm = text.normalize('NFC');
  const baseW = Math.max(th, estimateStyledTextWidth(norm, th, rs.widthFactor, rs));
  const shear = Math.abs(rs.obliqueDeg) > 1e-4
    ? Math.tan((Math.max(-85, Math.min(85, rs.obliqueDeg)) * Math.PI) / 180)
    : 0;
  const italicPad = rs.italic ? 0.18 * th : 0;
  const topShear = shear * th * TEXT_ASCENT;
  const botShear = -shear * th * TEXT_DESCENT;
  const rightOverhang = Math.max(0, topShear, botShear) + italicPad;
  const leftOverhang = Math.max(0, -topShear, -botShear);
  return left ? { leftPad: baseW + leftOverhang, rightSpan: rightOverhang } : { leftPad: leftOverhang, rightSpan: baseW + rightOverhang };
}

/**
 * Effective frame width of an `mtext` entity in drawing units: multiplied by the active annotation scale
 * when `entity.annotative` is true in model space, and kept raw (`entity.width`) in paper space.
 */
export function effectiveMTextWidth(
  doc: CadDocument,
  entity: Pick<MTextEntity, 'width' | 'annotative'>,
  inPaperSpace = false,
): number {
  if (inPaperSpace || !entity.annotative) return entity.width;
  const anno = doc.settings.annotativeScale;
  const factor = anno !== undefined && Number.isFinite(anno) && anno > 0
    ? anno
    : (doc.dimStyle?.scale !== undefined && Number.isFinite(doc.dimStyle.scale) && doc.dimStyle.scale > 0 ? doc.dimStyle.scale : 1);
  return Number.isFinite(factor) && factor > 0 ? entity.width * factor : entity.width;
}

/**
 * Canonical `doc.blocks` keys referenced (directly or nested) in model space (`doc.entities`)
 * and NEVER referenced (directly or nested) on any paper layout (`layout.paperEntities`).
 *
 * DXF/DWG/WBLOCK writers only apply model `annotativeScale` to block definitions in this set,
 * so paper-space title blocks, shared blocks, nested paper blocks, and unused blocks keep raw height.
 */
export function collectModelOnlyBlockNames(doc: CadDocument): Set<string> {
  const blocks = doc.blocks;
  if (!blocks) return new Set();
  const keyByLower = new Map<string, string>();
  for (const k of Object.keys(blocks)) keyByLower.set(k.toLowerCase(), k);

  const resolveKey = (name: string): string | undefined => {
    if (Object.prototype.hasOwnProperty.call(blocks, name)) return name;
    return keyByLower.get(name.toLowerCase());
  };

  const collectFrom = (entities: readonly CadEntity[], target: Set<string>): void => {
    const stack: CadEntity[] = [...entities];
    while (stack.length > 0) {
      const e = stack.pop()!;
      if (e.type === 'insert') {
        const key = resolveKey(e.blockName);
        if (key && !target.has(key)) {
          target.add(key);
          const blk = blocks[key];
          if (blk && Array.isArray(blk.entities)) {
            for (const ch of blk.entities) stack.push(ch);
          }
        }
      } else if (e.type === 'xref' && e.loaded && Array.isArray(e.entities)) {
        for (const ch of e.entities) stack.push(ch);
      }
    }
  };

  const modelUsed = new Set<string>();
  collectFrom(doc.entities ?? [], modelUsed);
  if (modelUsed.size === 0) return modelUsed;

  const paperUsed = new Set<string>();
  for (const layout of doc.layouts ?? []) {
    if (layout.paperEntities?.length) collectFrom(layout.paperEntities, paperUsed);
  }
  for (const key of paperUsed) modelUsed.delete(key);
  return modelUsed;
}

/**
 * Compute world-space bottom-left text baseline positions for each line of a top-anchored `MTextEntity`.
 * Shared across PDF, DWG, clipped DXF, and `clipEntitiesToPolygon` so MTEXT aligns identically to Canvas & SVG!
 */
export function mtextLineBaselines(
  e: Pick<MTextEntity, 'position' | 'text' | 'height' | 'rotation' | 'lineSpacing'>,
  overrideText?: string,
  heightOverride?: number,
): Array<{ text: string; pos: Point2D }> {
  const effH = heightOverride ?? e.height;
  const richLines = parseRichMText(overrideText ?? e.text, { height: e.height });
  const step = mtextLinePitch(effH, e.lineSpacing);
  const upAngle = e.rotation + Math.PI * 0.5;
  return richLines.map((rl, i) => {
    const plain = rl.spans
      .map((sp) => (sp.stack ? `${sp.stack.top}${sp.stack.divider}${sp.stack.bottom}` : sp.text))
      .join('');
    const indent = ((rl.indentEm ?? 0) + (rl.isBullet ? 0.25 : 0)) * textEmSize(effH);
    const basePos = polarPoint(e.position, -(effH + i * step), upAngle);
    return {
      text: plain,
      pos: indent !== 0 ? polarPoint(basePos, indent, e.rotation) : basePos,
    };
  });
}

/**
 * Corners of the shown text of a TEXT (world, counter-clockwise from bottom left): as wide as the shown font
 * draws it, from the descenders to the ascenders, sheared by the oblique angle and turned by the rotation.
 */
export function textShownCorners(
  e: Pick<TextEntity, 'position' | 'text' | 'height' | 'rotation' | 'align'>,
  widthFactor: number | undefined,
  obliqueDeg: number | undefined,
  style?: Pick<ResolvedLeaderTextStyle, 'fontFamily' | 'bold' | 'italic'>,
): Point2D[] {
  const wf = widthFactor !== undefined && Number.isFinite(widthFactor) && widthFactor > 0 ? widthFactor : 1;
  const norm = e.text.normalize('NFC');
  const useStyledWidth = Boolean(
    style &&
      (style.fontFamily === 'serif' ||
        (style.fontFamily === 'mono' && wf >= 1) ||
        (style.bold && wf > 1)),
  );
  const styledW = useStyledWidth ? estimateStyledTextWidth(norm, e.height, wf, style!) : 0;
  const w = Math.max(e.height * TEXT_CHAR_WIDTH * wf, estimateTextWidth(norm, e.height, wf), styledW);
  const bottom = -e.height * TEXT_DESCENT;
  const top = e.height * TEXT_ASCENT;
  const obl = obliqueDeg ?? 0;
  const shear = Math.abs(obl) > 1e-4 ? Math.tan((Math.max(-85, Math.min(85, obl)) * Math.PI) / 180) : 0;
  const italicTopPad = style?.italic ? 0.18 * e.height : 0;
  const x0 = e.position.x + (e.align === 'center' ? -w * 0.5 : e.align === 'right' ? -w : 0);
  const y0 = e.position.y;
  return [
    { x: x0 + shear * bottom, y: y0 + bottom },
    { x: x0 + w + shear * bottom, y: y0 + bottom },
    { x: x0 + w + shear * top + italicTopPad, y: y0 + top },
    { x: x0 + shear * top, y: y0 + top },
  ].map((p) => rotatePoint(p, e.position, e.rotation));
}

/** Shown width of the widest line of rich MTEXT lines, in drawing units (indents and stacked fractions included). */
export function mtextShownWidth(richLines: ReturnType<typeof parseRichMText>, height: number): number {
  let widest = 0;
  for (const rl of richLines) {
    let w = ((rl.indentEm ?? 0) + (rl.isBullet ? 0.25 : 0)) * textEmSize(height);
    for (const sp of rl.spans) {
      const runH = height * sp.heightScale;
      if (sp.stack) {
        const longer = sp.stack.top.length >= sp.stack.bottom.length ? sp.stack.top : sp.stack.bottom;
        w += estimateTextWidth(longer, runH * MTEXT_STACK_CAP) + runH * 0.3;
      } else w += estimateTextWidth(sp.text, runH);
    }
    widest = Math.max(widest, w);
  }
  return widest;
}

/** Corners of an MTEXT's frame (world): its width or the widest shown line, down to the descenders of the last line. */
export function mtextShownCorners(
  e: Pick<MTextEntity, 'position' | 'text' | 'height' | 'rotation' | 'lineSpacing' | 'width'>,
  heightOverride?: number,
  widthOverride?: number,
): Point2D[] {
  const effH = heightOverride ?? e.height;
  const effW = widthOverride ?? e.width;
  const richLines = parseRichMText(e.text, { height: e.height });
  const w = Math.max(effW, mtextShownWidth(richLines, effH), effH * 3);
  const h = mtextShownHeight(richLines.length, effH, e.lineSpacing);
  return [
    { x: e.position.x, y: e.position.y },
    { x: e.position.x + w, y: e.position.y },
    { x: e.position.x + w, y: e.position.y - h },
    { x: e.position.x, y: e.position.y - h },
  ].map((p) => rotatePoint(p, e.position, e.rotation));
}

// ---------- PDF UNDERLAY CACHED WORLD GEOMETRY HELPERS (GAP-07) ----------

export interface CachedPdfUnderlayChild {
  entity: CadEntity;
  bbox: BBox;
}

interface PdfUnderlayCacheEntry {
  key: string;
  unclipped: CachedPdfUnderlayChild[];
  clipped?: CachedPdfUnderlayChild[];
}

const pdfUnderlayWorldCache = new WeakMap<PdfUnderlayEntity, PdfUnderlayCacheEntry>();

export function getPdfUnderlayPageSize(entity: PdfUnderlayEntity): { width: number; height: number } {
  const idx = Math.max(0, Math.min(entity.pages.length - 1, (entity.pageNumber || 1) - 1));
  const dim = entity.pageDimensions?.[idx];
  if (dim && Number.isFinite(dim.width) && dim.width > 0 && Number.isFinite(dim.height) && dim.height > 0) {
    return dim;
  }
  return { width: entity.width, height: entity.height };
}

export function getPdfUnderlayMatrix(entity: PdfUnderlayEntity): Matrix2D {
  const sx = entity.scale;
  const sy = entity.mirrored ? -entity.scale : entity.scale;
  return matBlockTransform(entity.position, entity.rotation, sx, sy, { x: 0, y: 0 });
}

export function getPdfUnderlayFrameCorners(entity: PdfUnderlayEntity): Point2D[] {
  const { width, height } = getPdfUnderlayPageSize(entity);
  const m = getPdfUnderlayMatrix(entity);
  return [
    matApply(m, { x: 0, y: 0 }),
    matApply(m, { x: width, y: 0 }),
    matApply(m, { x: width, y: height }),
    matApply(m, { x: 0, y: height }),
  ];
}

/** Corners of a picture's frame: lower-left (its position), lower-right, upper-right, upper-left in its own axes. */
export function imageFrameCorners(e: ImageEntity): Point2D[] {
  const c = Math.cos(e.rotation);
  const s = Math.sin(e.rotation);
  const p = e.position;
  return [
    p,
    { x: p.x + e.width * c, y: p.y + e.width * s },
    { x: p.x + e.width * c - e.height * s, y: p.y + e.width * s + e.height * c },
    { x: p.x - e.height * s, y: p.y + e.height * c },
  ];
}

type UnderlayLike = ImageEntity | PdfUnderlayEntity;
const outlineCache = new WeakMap<UnderlayLike, { key: string; clip: Point2D[] | undefined; outline: Point2D[] }>();

const isClipped = (e: UnderlayLike) => Boolean(e.clipPolygon && e.clipPolygon.length >= 3);

/**
 * billede-placering-01: the visible part of a picture or PDF underlay (its frame cut by IMAGECLIP / PDFCLIP). Grips,
 * the selection frame, clicks, OSNAP and Zoom Extents use it. Cached per object; the key catches in-place changes.
 */
export function underlayVisibleOutline(e: UnderlayLike): Point2D[] {
  const key = e.type === 'image'
    ? `${e.position.x},${e.position.y},${e.width},${e.height},${e.rotation}`
    : `${e.position.x},${e.position.y},${e.scale},${e.rotation},${e.mirrored ? 1 : 0},${e.pageNumber},${e.width},${e.height}`;
  const hit = outlineCache.get(e);
  if (hit && hit.key === key && hit.clip === e.clipPolygon) return hit.outline;
  const frame = e.type === 'image' ? imageFrameCorners(e) : getPdfUnderlayFrameCorners(e);
  const outline = visibleUnderlayOutline(frame, isClipped(e) ? e.clipPolygon : undefined);
  outlineCache.set(e, { key, clip: e.clipPolygon, outline });
  return outline;
}

/** Where the move grip (`anchor`) and the size grip (`far`) of a picture or PDF underlay sit: on its visible edge. */
export function underlayGripCorners(e: UnderlayLike): { anchor: Point2D; far: Point2D; u: Point2D; v: Point2D } {
  const frame = e.type === 'image' ? imageFrameCorners(e) : getPdfUnderlayFrameCorners(e);
  const unit = (a: Point2D, b: Point2D) => {
    const l = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    return { x: (b.x - a.x) / l, y: (b.y - a.y) / l };
  };
  const u = unit(frame[0], frame[1]);
  const v = unit(frame[0], frame[3]);
  if (!isClipped(e)) return { anchor: frame[0], far: frame[2], u, v };
  return { ...outlineGripCorners(underlayVisibleOutline(e), frame[0], u, v), u, v };
}

const PDF_UNDERLAY_FALLBACK_DOC = {
  blocks: {},
  textStyles: [],
  dimStyles: [],
  layers: [],
  entities: [],
  dimStyle: { textHeight: 2.5, arrowSize: 2.5, extLineOffset: 1, extLineExtend: 1.5, precision: 2, scaleFactor: 1 },
} as unknown as CadDocument;

/**
 * Return WeakMap-cached world-space child entities + precomputed BBoxes for a `PdfUnderlayEntity`'s
 * active page. Zero per-frame or per-mousemove deep clones!
 */
export function getPdfUnderlayWorldEntities(
  entity: PdfUnderlayEntity,
  applyClip = false,
  doc?: CadDocument,
): readonly CachedPdfUnderlayChild[] {
  const bboxDoc = doc ?? PDF_UNDERLAY_FALLBACK_DOC;
  const pageIdx = Math.max(0, Math.min(Math.max(0, entity.pages.length - 1), (entity.pageNumber || 1) - 1));
  const clipSig =
    entity.clipPolygon && entity.clipPolygon.length >= 3
      ? entity.clipPolygon.map((p) => `${p.x.toFixed(4)},${p.y.toFixed(4)}`).join(';')
      : '';
  const key = `${pageIdx}|${entity.position.x}|${entity.position.y}|${entity.rotation}|${entity.scale}|${entity.mirrored ? 1 : 0}|${entity.layer}|${clipSig}`;

  let entry = pdfUnderlayWorldCache.get(entity);
  if (!entry || entry.key !== key) {
    const pageEnts = entity.pages[pageIdx] ?? [];
    const xm = getPdfUnderlayMatrix(entity);
    const unclipped: CachedPdfUnderlayChild[] = [];
    for (const ch of pageEnts) {
      const wCh = transformEntityByMatrix(ch, xm);
      wCh.layer = entity.layer;
      const bb = entityBBox(wCh, bboxDoc);
      unclipped.push({ entity: wCh, bbox: bb });
    }
    entry = { key, unclipped };
    pdfUnderlayWorldCache.set(entity, entry);
  }

  if (!applyClip || !entity.clipPolygon || entity.clipPolygon.length < 3) {
    return entry.unclipped;
  }
  if (!entry.clipped) {
    const clippedEnts = clipEntitiesToPolygon(
      entry.unclipped.map((c) => c.entity),
      entity.clipPolygon,
      doc,
    );
    entry.clipped = clippedEnts.map((ce) => ({ entity: ce, bbox: entityBBox(ce, bboxDoc) }));
  }
  return entry.clipped;
}

/**
 * Compute world-space glyph positions & tangent rotations for an `ArcTextEntity`.
 * Shared across `clipEntitiesToPolygon`, DXF, DWG, SVG, and PDF so curved text exports faithfully everywhere!
 */
export function arctextGlyphs(
  e: Pick<ArcTextEntity, 'center' | 'radius' | 'startAngle' | 'endAngle' | 'text' | 'height' | 'side' | 'offsetFromArc' | 'align'>,
  overrideText?: string,
): Array<{ char: string; pos: Point2D; rotation: number }> {
  const chars = Array.from(overrideText ?? e.text);
  if (chars.length === 0) return [];
  const concave = e.side === 'concave';
  const sweep = arcSweepCCW(e.startAngle, e.endAngle) || TWO_PI;
  const offset = e.offsetFromArc ?? 0;
  const r = concave ? e.radius - offset : e.radius + offset;
  if (!(r > 1e-6)) return [];
  // Normal letter spacing (0.74 em of the shown font per character, measured along the text baseline radius).
  const advance = (Math.max(1e-9, e.height) * 0.74 * TEXT_DISPLAY_FONT_SCALE) / r;
  const natural = advance * chars.length;
  const useFit = !e.align || e.align === 'fit' || natural >= sweep;
  const startOffset = useFit ? 0 : e.align === 'left' ? 0 : e.align === 'right' ? sweep - natural : (sweep - natural) / 2;
  const out: Array<{ char: string; pos: Point2D; rotation: number }> = [];
  for (let idx = 0; idx < chars.length; idx++) {
    const ch = chars[idx];
    if (ch.trim() === '') continue;
    const along = useFit ? sweep * ((idx + 0.5) / chars.length) : startOffset + advance * (idx + 0.5);
    const a = concave ? e.startAngle + along : e.endAngle - along;
    out.push({
      char: ch,
      pos: { x: e.center.x + r * Math.cos(a), y: e.center.y + r * Math.sin(a) },
      rotation: normalizeAngle(concave ? a + Math.PI * 0.5 : a - Math.PI * 0.5),
    });
  }
  return out;
}

/**
 * Build exact, non-self-intersecting filled ribbon loops for a constant-width polyline.
 * Unions individual convex segment quads + corner miter/bevel joins via pairwise true Boolean OR
 * (`booleanLoops2D(A, B, 'union')`) so overlapping segments, acute corners, retraced paths,
 * small-radius arcs, thin widths (< 0.1), and closed squares NEVER create false even-odd holes!
 */
export function buildWidePolylineRibbonLoops(pts: readonly Point2D[], width: number, closed: boolean): Point2D[][] {
  if (pts.length < 2 || !(width > 1e-9)) return [];
  const clean: Point2D[] = [];
  for (const p of pts) {
    if (clean.length === 0 || dist(clean[clean.length - 1], p) > 1e-8) {
      clean.push({ x: p.x, y: p.y });
    }
  }
  if (closed && clean.length > 2 && dist(clean[0], clean[clean.length - 1]) <= 1e-8) {
    clean.pop();
  }
  if (clean.length < 2) return [];

  const hw = width * 0.5;
  const isClosed = closed && clean.length >= 3;
  const segCount = isClosed ? clean.length : clean.length - 1;
  interface SegInfo { a: Point2D; b: Point2D; ux: number; uy: number; nx: number; ny: number; }
  const segs: SegInfo[] = [];
  for (let i = 0; i < segCount; i++) {
    const a = clean[i];
    const b = clean[(i + 1) % clean.length];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len <= 1e-10) continue;
    const ux = (b.x - a.x) / len;
    const uy = (b.y - a.y) / len;
    segs.push({ a, b, ux, uy, nx: -uy, ny: ux });
  }
  if (segs.length === 0) return [];

  const pieces: Point2D[][] = [];
  for (const s of segs) {
    pieces.push([
      { x: s.a.x - s.nx * hw, y: s.a.y - s.ny * hw },
      { x: s.b.x - s.nx * hw, y: s.b.y - s.ny * hw },
      { x: s.b.x + s.nx * hw, y: s.b.y + s.ny * hw },
      { x: s.a.x + s.nx * hw, y: s.a.y + s.ny * hw },
    ]);
  }

  // Add convex miter/bevel join polygons at every interior corner (and closing corner)
  const joinCount = isClosed ? segs.length : segs.length - 1;
  const miterLimit = hw * 4;
  for (let i = 0; i < joinCount; i++) {
    const s1 = segs[i];
    const s2 = segs[(i + 1) % segs.length];
    const v = s1.b;
    const cross = s1.ux * s2.uy - s1.uy * s2.ux;
    if (Math.abs(cross) < 1e-5) {
      // Collinear continuation or 180° retrace: adjacent segment quads already meet cleanly with butt caps
      continue;
    }
    // Outer side normal sign: left turn (cross > 0) -> outer is -n; right turn (cross < 0) -> outer is +n
    const side = cross > 0 ? -1 : 1;
    const p1: Point2D = { x: v.x + side * s1.nx * hw, y: v.y + side * s1.ny * hw };
    const p2: Point2D = { x: v.x + side * s2.nx * hw, y: v.y + side * s2.ny * hw };
    // Intersect offset lines p1 + t*u1 and p2 + u*u2 for exact miter point
    const det = s1.ux * s2.uy - s1.uy * s2.ux;
    const t = ((p2.x - p1.x) * s2.uy - (p2.y - p1.y) * s2.ux) / det;
    const miter: Point2D = { x: p1.x + t * s1.ux, y: p1.y + t * s1.uy };
    const miterDist = Math.hypot(miter.x - v.x, miter.y - v.y);
    if (Number.isFinite(miterDist) && miterDist <= miterLimit && miterDist > hw * 0.5) {
      pieces.push(cross > 0 ? [v, p1, miter, p2] : [v, p2, miter, p1]);
    } else {
      pieces.push(cross > 0 ? [v, p1, p2] : [v, p2, p1]);
    }
  }

  // Pairwise balanced Boolean OR (each piece is simple CCW, so overlaps union cleanly with zero holes!)
  let acc: Point2D[][][] = pieces.map((p) => [p]);
  while (acc.length > 1) {
    const next: Point2D[][][] = [];
    for (let i = 0; i < acc.length; i += 2) {
      if (i + 1 < acc.length) {
        next.push(booleanLoops2D(acc[i], acc[i + 1], 'union'));
      } else {
        next.push(acc[i]);
      }
    }
    acc = next;
  }
  return acc[0] ?? [];
}

/**
 * Sample a `SplineEntity` using its declared evaluation mode:
 * - `mode: 'cv'` -> exact clamped/periodic B-spline (`sampleBSplineCV`)
 * - default (`'fit'`) -> Catmull-Rom fit-point spline (`sampleSpline`)
 */
export function sampleSplineEntity(
  e: Pick<SplineEntity, 'points' | 'closed' | 'mode' | 'degree' | 'knots' | 'weights'>,
  segsPerSpan = 16,
): Point2D[] {
  if (e.mode === 'cv') {
    return sampleNurbsCurve(e.points, e.degree ?? 3, e.knots, e.weights, e.closed, segsPerSpan);
  }
  return sampleSpline(e.points, e.closed, segsPerSpan);
}

/** Build a filled arrowhead triangle from tip, inward direction angle, and arrow size. */
export function makeArrowTriangle(tip: Point2D, dirAngle: number, size: number): [Point2D, Point2D, Point2D] {
  return [
    tip,
    polarPoint(tip, size, dirAngle + 0.28),
    polarPoint(tip, size, dirAngle - 0.28),
  ];
}

/**
 * Exact miter-aware test for whether a wide polyline's entire stroked ribbon lies strictly inside
 * all clip polygons. Returns `{ inside: true }` when safe to keep as a native `LWPOLYLINE`, or
 * `{ inside: false, ribbon }` with the precomputed exact ribbon loops ready for Boolean clipping.
 */
export function testWidePolylineInsidePolygons(
  sampled: readonly Point2D[],
  width: number,
  closed: boolean,
  polys: readonly (readonly Point2D[])[],
): { inside: true } | { inside: false; ribbon: Point2D[][] } {
  const miterMargin = width * 0.5 * 4;
  if (isPathFullyInsidePolygons(sampled, closed, polys, miterMargin)) {
    return { inside: true };
  }
  const ribbon = buildWidePolylineRibbonLoops(sampled, width, closed);
  if (ribbon.length > 0 && ribbon.every((loop) => isPathFullyInsidePolygons(loop, true, polys))) {
    return { inside: true };
  }
  return { inside: false, ribbon };
}

/** Clip already-world-transformed entities (e.g. from a nested clipped INSERT or XATTACH) against a 2D clip polygon. */
export function clipEntitiesToPolygon(
  entities: readonly CadEntity[],
  clipPoly: readonly Point2D[],
  doc?: CadDocument,
  depth = 0,
): CadEntity[] {
  if (depth > 8 || clipPoly.length < 3) return [...entities];
  const polys = [clipPoly];
  const clipLoop = clipPoly.map((p) => ({ x: p.x, y: p.y }));
  const out: CadEntity[] = [];

  const getBaseStyle = (e: CadEntity) => ({
    layer: e.layer,
    color: e.color,
    linetype: e.linetype,
    lineweight: e.lineweight,
    ltscale: e.ltscale,
    visible: e.visible,
    ...(e.transparency !== undefined ? { transparency: e.transparency } : {}),
  });

  const pushClippedPath = (e: CadEntity, pts: readonly Point2D[], closed: boolean, width?: number) => {
    if (pts.length < 2) return;
    const baseStyle = getBaseStyle(e);
    const count = closed ? pts.length : pts.length - 1;
    const hasWidth = typeof width === 'number' && width > 1e-6;
    for (let i = 0; i < count; i++) {
      const segs = clipSegmentToPolygons(pts[i], pts[(i + 1) % pts.length], polys);
      for (const s of segs) {
        if (hasWidth) {
          out.push({
            ...baseStyle,
            id: createId(),
            type: 'polyline',
            closed: false,
            width,
            vertices: [{ x: s.p1.x, y: s.p1.y }, { x: s.p2.x, y: s.p2.y }],
          });
        } else {
          out.push({ ...baseStyle, id: createId(), type: 'line', p1: s.p1, p2: s.p2 });
        }
      }
    }
  };

  for (const e of entities) {
    switch (e.type) {
      case 'line': {
        const segs = clipSegmentToPolygons(e.p1, e.p2, polys);
        for (let i = 0; i < segs.length; i++) {
          out.push({ ...e, id: i === 0 ? e.id : createId(), p1: segs[i].p1, p2: segs[i].p2 });
        }
        break;
      }
      case 'polyline': {
        const sampled = samplePolyline(e.vertices, e.closed);
        const hasWidth = Boolean(e.width && e.width > 1e-6);
        if (hasWidth) {
          const check = testWidePolylineInsidePolygons(sampled, e.width!, e.closed, polys);
          if (check.inside) {
            out.push(e);
          } else {
            const clippedRibbon = check.ribbon.length > 0 ? booleanLoops2D(check.ribbon, [clipLoop], 'intersect') : [];
            if (clippedRibbon.length > 0) {
              out.push({
                ...getBaseStyle(e),
                id: e.id,
                type: 'hatch',
                pattern: 'SOLID',
                solidOpacity: 1,
                angle: 0,
                scale: 1,
                loops: clippedRibbon,
              } as HatchEntity);
            }
          }
        } else if (isPathFullyInsidePolygons(sampled, e.closed, polys, 0)) {
          out.push(e);
        } else {
          pushClippedPath(e, sampled, e.closed);
        }
        break;
      }
      case 'circle': {
        if (isDiskFullyInsidePolygons(e.center, e.radius, polys)) {
          out.push(e);
        } else {
          const clipped = clipCircleToPolygons(e.center, e.radius, polys);
          if (clipped.full) {
            out.push(e);
          } else {
            const baseStyle = getBaseStyle(e);
            for (let i = 0; i < clipped.arcs.length; i++) {
              const a = clipped.arcs[i];
              out.push({
                ...baseStyle,
                id: i === 0 ? e.id : createId(),
                type: 'arc',
                center: { x: e.center.x, y: e.center.y },
                radius: e.radius,
                startAngle: a.startAngle,
                endAngle: a.endAngle,
                clockwise: false,
              } as ArcEntity);
            }
          }
        }
        break;
      }
      case 'arc': {
        if (isArcFullyInsidePolygons(e, polys)) {
          out.push(e);
        } else {
          const clippedArcs = clipArcToPolygons(e, polys);
          const baseStyle = getBaseStyle(e);
          for (let i = 0; i < clippedArcs.length; i++) {
            const a = clippedArcs[i];
            out.push({
              ...baseStyle,
              id: i === 0 ? e.id : createId(),
              type: 'arc',
              center: { x: e.center.x, y: e.center.y },
              radius: e.radius,
              startAngle: a.startAngle,
              endAngle: a.endAngle,
              clockwise: false,
            } as ArcEntity);
          }
        }
        break;
      }
      case 'ellipse': {
        const sampled = sampleEllipse(e, 96);
        const closed = e.startAngle === undefined;
        if (isPathFullyInsidePolygons(sampled, closed, polys)) {
          out.push(e);
        } else {
          pushClippedPath(e, sampled, closed);
        }
        break;
      }
      case 'spline': {
        const sampled = sampleSplineEntity(e, 16);
        if (isPathFullyInsidePolygons(sampled, e.closed, polys)) {
          out.push(e);
        } else {
          pushClippedPath(e, sampled, e.closed);
        }
        break;
      }
      case 'xline': {
        const far1 = { x: e.origin.x - e.dir.x * 50000, y: e.origin.y - e.dir.y * 50000 };
        const far2 = { x: e.origin.x + e.dir.x * 50000, y: e.origin.y + e.dir.y * 50000 };
        const baseStyle = getBaseStyle(e);
        for (const s of clipSegmentToPolygons(far1, far2, polys)) {
          out.push({ ...baseStyle, id: createId(), type: 'line', p1: s.p1, p2: s.p2 });
        }
        break;
      }
      case 'ray': {
        const far2 = { x: e.origin.x + e.dir.x * 50000, y: e.origin.y + e.dir.y * 50000 };
        const baseStyle = getBaseStyle(e);
        for (const s of clipSegmentToPolygons(e.origin, far2, polys)) {
          out.push({ ...baseStyle, id: createId(), type: 'line', p1: s.p1, p2: s.p2 });
        }
        break;
      }
      case 'point':
        if (pointInsideAllPolygons(e.position, polys)) out.push(e);
        break;
      case 'text': {
        const tStyle = e.styleName
          ? doc?.textStyles?.find((s) => s.name.toLowerCase() === e.styleName!.toLowerCase())
          : undefined;
        const wf = e.widthFactor ?? tStyle?.widthFactor ?? 1;
        const obl = e.obliqueDeg ?? tStyle?.obliqueDeg ?? 0;
        const clipped = clipTextToPolygons(e.position, e.text, e.height, e.rotation, polys, e.align, wf, obl);
        if (clipped) {
          out.push({
            ...e,
            position: clipped.pos,
            text: clipped.text,
            align: clipped.trimmed ? 'left' : e.align,
          });
        }
        break;
      }
      case 'mtext': {
        const lineEntries = mtextLineBaselines(e);
        const clippedLines: TextEntity[] = [];
        let allUntrimmed = true;
        for (const entry of lineEntries) {
          const clipped = clipTextToPolygons(entry.pos, entry.text, e.height, e.rotation, polys, 'left');
          if (!clipped) {
            allUntrimmed = false;
          } else {
            if (clipped.trimmed) allUntrimmed = false;
            clippedLines.push({
              ...getBaseStyle(e),
              id: createId(),
              type: 'text',
              position: clipped.pos,
              text: clipped.text,
              height: e.height,
              rotation: e.rotation,
              align: 'left',
              ...(e.styleName ? { styleName: e.styleName } : {}),
              ...(e.fontFamily ? { fontFamily: e.fontFamily } : {}),
              ...(e.bold ? { bold: true } : {}),
              ...(e.italic ? { italic: true } : {}),
            });
          }
        }
        if (allUntrimmed && clippedLines.length === lineEntries.length) {
          out.push(e);
        } else {
          out.push(...clippedLines);
        }
        break;
      }
      case 'arctext': {
        const glyphs = arctextGlyphs(e);
        if (glyphs.length === 0) break;
        if (glyphs.every((g) => pointInsideAllPolygons(g.pos, polys))) {
          out.push(e);
        } else {
          const baseStyle = getBaseStyle(e);
          for (const g of glyphs) {
            if (pointInsideAllPolygons(g.pos, polys)) {
              out.push({
                ...baseStyle,
                id: createId(),
                type: 'text',
                position: g.pos,
                text: g.char,
                height: e.height,
                rotation: g.rotation,
                align: 'center',
              });
            }
          }
        }
        break;
      }
      case 'hatch': {
        if (e.pattern === 'SOLID') {
          const clippedLoops = booleanLoops2D(e.loops, [clipLoop], 'intersect');
          if (clippedLoops.length > 0) {
            out.push({ ...e, loops: clippedLoops });
          }
        } else {
          const allInside = e.loops.every((loop) => isPathFullyInsidePolygons(loop, true, polys));
          if (allInside) {
            out.push(e);
          } else {
            const segs = generateHatchSegments(e.loops, e.pattern, e.angle, e.scale, 180);
            const baseStyle = getBaseStyle(e);
            for (const s of segs) {
              for (const cSeg of clipSegmentToPolygons(s.p1, s.p2, polys)) {
                out.push({ ...baseStyle, id: createId(), type: 'line', p1: cSeg.p1, p2: cSeg.p2 });
              }
            }
          }
        }
        break;
      }
      case 'gradient': {
        const clippedLoops = booleanLoops2D(e.loops, [clipLoop], 'intersect');
        if (clippedLoops.length > 0) {
          out.push({ ...e, loops: clippedLoops });
        }
        break;
      }
      case 'region': {
        if (e.curves && e.curves.length > 0) {
          const sourceTable: RegionSourceCurve[] = [];
          const edgeCurvesA = expandOperandEdgeCurves(e.loops, e.curves, sourceTable);
          const clipped = booleanLoopsWithCurves2D(e.loops, edgeCurvesA, [clipLoop], [undefined], 'intersect');
          if (clipped.loops.length > 0) {
            const curves = reconstructRegionCurves(clipped.loops, clipped.edgeCurves, sourceTable);
            out.push({ ...e, loops: clipped.loops, ...(curves ? { curves } : { curves: undefined }) });
          }
        } else {
          const clippedLoops = booleanLoops2D(e.loops, [clipLoop], 'intersect');
          if (clippedLoops.length > 0) {
            out.push({ ...e, loops: clippedLoops });
          }
        }
        break;
      }
      case 'wipeout': {
        if (e.points.length < 3) break;
        const clippedLoops = booleanLoops2D([e.points.slice()], [clipLoop], 'intersect');
        for (let i = 0; i < clippedLoops.length; i++) {
          out.push({ ...e, id: i === 0 ? e.id : createId(), points: clippedLoops[i] });
        }
        break;
      }
      case 'donut': {
        if (isDiskFullyInsidePolygons(e.center, e.outerRadius, polys)) {
          out.push(e);
          break;
        }
        const outerPts = sampleCircleWithClipIntersections(e.center, e.outerRadius, polys, 64, false);
        const donutLoops: Point2D[][] = [outerPts];
        if (e.innerRadius > 1e-6) {
          donutLoops.push(sampleCircleWithClipIntersections(e.center, e.innerRadius, polys, 64, true));
        }
        const clippedLoops = booleanLoops2D(donutLoops, [clipLoop], 'intersect');
        if (clippedLoops.length > 0) {
          out.push({
            ...getBaseStyle(e),
            id: e.id,
            type: 'hatch',
            pattern: 'SOLID',
            solidOpacity: 1,
            angle: 0,
            scale: 1,
            loops: clippedLoops,
          } as HatchEntity);
        }
        break;
      }
      case 'dimension': {
        if (doc) {
          const parts = explodeEntity(e, doc);
          if (parts && parts.length > 0) {
            const ds = resolveDimStyle(e, doc);
            const g = computeDimensionGeometry(e, doc);
            const sc = e.dimScale ?? ds.scale ?? 1;
            const th = ds.textHeight * sc;
            const mainInside = g.jogPath
              ? isPathFullyInsidePolygons(g.jogPath, false, polys)
              : g.arc
                ? isArcFullyInsidePolygons({ ...g.arc, clockwise: false }, polys)
                : isSegmentFullyInsidePolygons(g.dimLineStart, g.dimLineEnd, polys);
            const extraInside = (g.extraLines ?? []).every(([a, b]) => isSegmentFullyInsidePolygons(a, b, polys));
            const ext1Inside = !(g.ext1Start && g.ext1End) || isSegmentFullyInsidePolygons(g.ext1Start, g.ext1End, polys);
            const ext2Inside = !(g.ext2Start && g.ext2End) || isSegmentFullyInsidePolygons(g.ext2Start, g.ext2End, polys);
            const arcExtInside = (g.arcExtensions ?? []).every((arc) => isArcFullyInsidePolygons({ ...arc, clockwise: false }, polys));
            const ticks = computeDimensionTicks(e, g, doc);
            const ticksInside = ticks.every((tk) =>
              tk.kind === 'archtick'
                ? isSegmentFullyInsidePolygons(tk.p1, tk.p2, polys) &&
                  (!tk.ext || isSegmentFullyInsidePolygons(tk.ext[0], tk.ext[1], polys))
                : tk.kind === 'dot'
                  ? isDiskFullyInsidePolygons(tk.tip, tk.radius, polys)
                  : isPathFullyInsidePolygons(tk.triangle, true, polys),
            );
            const tpos = computeDimensionTextPos(g, th);
            const txtClip = clipTextToPolygons(tpos, g.label, th, g.textAngle, polys, 'center');
            const txtInside = Boolean(txtClip && !txtClip.trimmed);
            if (mainInside && extraInside && ext1Inside && ext2Inside && arcExtInside && ticksInside && txtInside) {
              out.push(e);
            } else {
              out.push(...clipEntitiesToPolygon(parts, clipPoly, doc));
            }
          }
        } else {
          const keyPts = [e.p1, e.p2, e.textPos, ...(e.p3 ? [e.p3] : [])];
          if (keyPts.every((pt) => pointInsideAllPolygons(pt, polys))) out.push(e);
        }
        break;
      }
      case 'leader': {
        const branches = [e.points, ...(e.extraLeaders ?? [])];
        const arrSz = e.arrowSize ?? doc?.dimStyle?.arrowSize ?? 4;
        const baseStyle = getBaseStyle(e);
        for (const branch of branches) {
          pushClippedPath(e, branch, false);
          if (branch.length >= 2 && arrSz > 1e-4 && dist(branch[0], branch[1]) > 1e-4) {
            const tri = makeArrowTriangle(branch[0], angleBetweenPoints(branch[0], branch[1]), arrSz);
            const clippedArrow = booleanLoops2D([tri], [clipLoop], 'intersect');
            if (clippedArrow.length > 0) {
              out.push({
                ...baseStyle,
                id: createId(),
                type: 'hatch',
                pattern: 'SOLID',
                solidOpacity: 1,
                angle: 0,
                scale: 1,
                loops: clippedArrow,
              } as HatchEntity);
            }
          }
        }
        if (e.text && e.points.length > 0) {
          const rs = resolveLeaderTextStyle(doc, e);
          const effH = effectiveLeaderTextHeight(doc, e);
          const { position, rotation, align } = leaderTextPlacement(e, effH)!;
          const clipped = clipTextToPolygons(position, e.text, effH, rotation, polys, align, rs.widthFactor, rs.obliqueDeg);
          if (clipped) {
            out.push({
              ...baseStyle,
              id: createId(),
              type: 'text',
              position: clipped.pos,
              text: clipped.text,
              height: e.textHeight,
              rotation,
              align: clipped.trimmed ? 'left' : align,
              ...(e.styleName ? { styleName: e.styleName } : {}),
              ...(e.fontFamily ? { fontFamily: e.fontFamily } : {}),
              ...(e.widthFactor !== undefined ? { widthFactor: e.widthFactor } : {}),
              ...(e.obliqueDeg !== undefined ? { obliqueDeg: e.obliqueDeg } : {}),
              ...(e.bold !== undefined ? { bold: e.bold } : {}),
              ...(e.italic !== undefined ? { italic: e.italic } : {}),
              ...(e.annotative ? { annotative: true } : {}),
            });
          }
        }
        break;
      }
      case 'mline': {
        const { left, right } = computeMLineOutlines(e.points, e.width, e.justification, e.closed);
        if (e.joints?.length || e.openings?.length) {
          for (const segment of wallSegments(e, doc)) pushClippedPath(e, segment, false);
        } else {
          pushClippedPath(e, left, e.closed);
          pushClippedPath(e, right, e.closed);
        }
        if (!e.joints?.length && !e.openings?.length && !e.closed && e.caps && left.length >= 2 && right.length >= 2) {
          pushClippedPath(e, [left[0], right[0]], false);
          pushClippedPath(e, [left[left.length - 1], right[right.length - 1]], false);
        }
        break;
      }
      case 'table': {
        const totalW = e.colWidths.reduce((a, b) => a + b, 0);
        const totalH = e.rowHeights.reduce((a, b) => a + b, 0) + (e.title ? e.textHeight * TABLE_TITLE_ROW : 0);
        const corners = [
          e.position,
          { x: e.position.x + totalW, y: e.position.y },
          { x: e.position.x + totalW, y: e.position.y - totalH },
          { x: e.position.x, y: e.position.y - totalH },
        ];
        if (isPathFullyInsidePolygons(corners, true, polys)) {
          out.push(e);
        } else {
          const parts = explodeEntity(e, doc ?? ({} as CadDocument));
          if (parts && parts.length > 0) {
            out.push(...clipEntitiesToPolygon(parts, clipPoly, doc));
          }
        }
        break;
      }
      case 'image': {
        const c = Math.cos(e.rotation);
        const s = Math.sin(e.rotation);
        const p00 = e.position;
        const imgCorners: Point2D[] = [
          p00,
          { x: p00.x + e.width * c, y: p00.y + e.width * s },
          { x: p00.x + e.width * c - e.height * s, y: p00.y + e.width * s + e.height * c },
          { x: p00.x - e.height * s, y: p00.y + e.height * c },
        ];
        const baseRegion =
          e.clipPolygon && e.clipPolygon.length >= 3
            ? booleanLoops2D([imgCorners], [e.clipPolygon.slice()], 'intersect')
            : [imgCorners];
        const clippedLoops = baseRegion.length > 0 ? booleanLoops2D(baseRegion, [clipLoop], 'intersect') : [];
        for (let i = 0; i < clippedLoops.length; i++) {
          out.push({ ...e, id: i === 0 ? e.id : createId(), clipPolygon: clippedLoops[i] });
        }
        break;
      }
      case 'pdfunderlay': {
        const nextClips =
          e.clipPolygon && e.clipPolygon.length >= 3
            ? booleanLoops2D([e.clipPolygon.slice()], [clipLoop], 'intersect')
            : [clipLoop.slice()];
        for (let i = 0; i < nextClips.length; i++) {
          if (nextClips[i].length < 3) continue;
          out.push({ ...e, id: i === 0 ? e.id : createId(), clipPolygon: nextClips[i] });
        }
        break;
      }
      case 'xref': {
        const nextXref = cloneEntity(e);
        if (
          Math.abs(e.position.x) > 1e-9 ||
          Math.abs(e.position.y) > 1e-9 ||
          Math.abs(e.rotation) > 1e-9 ||
          Math.abs(e.scaleX - 1) > 1e-9 ||
          Math.abs(e.scaleY - 1) > 1e-9
        ) {
          const xm = matBlockTransform(e.position, e.rotation, e.scaleX, e.scaleY, { x: 0, y: 0 });
          const baked = e.entities.map((ch) => transformEntityByMatrix(ch, xm));
          nextXref.position = { x: 0, y: 0 };
          nextXref.rotation = 0;
          nextXref.scaleX = 1;
          nextXref.scaleY = 1;
          nextXref.entities = clipEntitiesToPolygon(baked, clipPoly, doc, depth + 1);
        } else {
          nextXref.entities = clipEntitiesToPolygon(e.entities, clipPoly, doc, depth + 1);
        }
        out.push(nextXref);
        break;
      }
      default: {
        // Keep remaining annotations whose anchor lies within the clip boundary
        const anchor: Point2D | null = 'position' in e ? e.position : null;
        if (anchor && pointInsideAllPolygons(anchor, polys)) out.push(e);
        break;
      }
    }
  }
  return out;
}

/** Text height of an extra attribute whose ATTRIB had none (only for values set without a source record). */
const EXTRA_ATTRIBUTE_HEIGHT = 2.5;

/**
 * Separates the tag from the number in the key of a repeated field. A control character, so no field name from a
 * drawing can look like a key (a tag such as `POS (2)` is just a tag). A tag that holds it gets a number too.
 */
const ATTRIBUTE_KEY_MARK = '\u0001';

/**
 * Key of the n-th attribute with the tag `tag` on one copy, in `InsertEntity.attributes`: the tag itself for the first,
 * `TAG␁n` for the n-th (n ≥ 2). It depends only on the tag and n, and two different fields never share a key.
 */
export function attributeKey(tag: string, n: number): string {
  return n === 1 && !tag.includes(ATTRIBUTE_KEY_MARK) ? tag : `${tag}${ATTRIBUTE_KEY_MARK}${n}`;
}

/** The tag a key stands for (see attributeKey), when the copy's `attributeTags` does not name it. */
export function attributeKeyTag(key: string): string {
  const at = key.lastIndexOf(ATTRIBUTE_KEY_MARK);
  return at >= 0 && /^c?\d+$/.test(key.slice(at + 1)) ? key.slice(0, at) : key;
}

/**
 * The key of each block field in `InsertEntity.attributes` (see attributeKey), the same key the DXF and DWG readers give.
 * Constant fields have no ATTRIB on copies, so they never consume a non-constant ordinal number and never collide with
 * non-constant fields of the same tag.
 */
export function attributeDefKeys(defs: readonly BlockAttributeDef[] | undefined): Array<{ key: string; def: BlockAttributeDef }> {
  const list = defs ?? [];
  const hasNonConstant = new Set<string>();
  for (const def of list) if (!def.constant) hasNonConstant.add(def.tag);
  const seen = new Map<string, number>();
  const seenConst = new Map<string, number>();
  return list.map(def => {
    if (def.constant) {
      const c = (seenConst.get(def.tag) ?? 0) + 1;
      seenConst.set(def.tag, c);
      const key = c === 1 && !hasNonConstant.has(def.tag) && !def.tag.includes(ATTRIBUTE_KEY_MARK)
        ? def.tag
        : `${def.tag}${ATTRIBUTE_KEY_MARK}c${c}`;
      return { key, def };
    }
    const n = (seen.get(def.tag) ?? 0) + 1;
    seen.set(def.tag, n);
    return { key: attributeKey(def.tag, n), def };
  });
}

/** The values of a new copy: each non-constant block field's default under its own key (see attributeDefKeys). Undefined for a block without editable fields. */
export function attributeDefaultValues(defs: readonly BlockAttributeDef[] | undefined): Record<string, string> | undefined {
  if (!defs || defs.length === 0) return undefined;
  const entries = attributeDefKeys(defs)
    .filter(({ def }) => !def.constant)
    .map(({ key, def }) => [key, def.defaultValue] as const);
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

/**
 * Development builds after beta.38 keyed the n-th field with the same tag `TAG (n)` in .f2d files, which a real field
 * name can equal.
 * Give such a copy the keys of attributeKey. A key the DXF/DWG reader made is named in `attributeTags`; a value typed
 * in Desk2D for the n-th field of the block had no entry there and no ATTRIB of its own (an opened copy keeps the
 * position of each ATTRIB in `attributeOverrides`). Every other key is a real tag and is kept.
 */
function upgradeInsertAttributeKeys(
  ins: InsertEntity,
  defs: readonly BlockAttributeDef[] | undefined,
  backfillRepeatedTags = false,
): InsertEntity {
  const values = ins.attributes;
  if (!values) return ins;
  const own = (obj: Record<string, unknown> | undefined, k: string) => !!obj && Object.prototype.hasOwnProperty.call(obj, k);
  const tags = ins.attributeTags;
  const defTags = new Set((defs ?? []).map(d => d.tag));
  const oldDefKeys = new Map<string, { tag: string; n: number }>();
  const count = new Map<string, number>();
  for (const d of defs ?? []) {
    const n = (count.get(d.tag) ?? 0) + 1;
    count.set(d.tag, n);
    if (n > 1 && !oldDefKeys.has(`${d.tag} (${n})`)) oldDefKeys.set(`${d.tag} (${n})`, { tag: d.tag, n });
  }
  const plan: Array<{ k: string; tag: string; key?: string }> = Object.keys(values).map(k => {
    if (k.includes(ATTRIBUTE_KEY_MARK)) return { k, tag: own(tags, k) ? tags![k] : attributeKeyTag(k), key: k };
    if (own(tags, k) && tags![k] !== k) return { k, tag: tags![k] };
    const def = !defTags.has(k) && (!ins.exactAttributes || !own(ins.attributeOverrides, k)) ? oldDefKeys.get(k) : undefined;
    return def ? { k, tag: def.tag, key: attributeKey(def.tag, def.n) } : { k, tag: k, key: k };
  });
  let out: InsertEntity = ins;
  if (!plan.every(p => p.key === p.k)) {
    // Kept keys and the typed values' keys first; the reader's keys then take the next free number in file order.
    const used = new Set(plan.flatMap(p => (p.key ? [p.key] : [])));
    const next = new Map<string, number>();
    const renamed = plan.map(p => {
      if (p.key) return { ...p, key: p.key };
      let n = (next.get(p.tag) ?? 0) + 1;
      while (used.has(attributeKey(p.tag, n))) n++;
      next.set(p.tag, n);
      const key = attributeKey(p.tag, n);
      used.add(key);
      return { ...p, key };
    });
    const attributes: Record<string, string> = {};
    const attributeTags: Record<string, string> = {};
    const overrides: NonNullable<InsertEntity['attributeOverrides']> = {};
    for (const { k, tag, key } of renamed) {
      attributes[key] = values[k];
      if (key !== tag) attributeTags[key] = tag;
      if (own(ins.attributeOverrides, k)) overrides[key] = ins.attributeOverrides![k];
    }
    for (const [k, ov] of Object.entries(ins.attributeOverrides ?? {})) if (!own(values, k) && !own(overrides, k)) overrides[k] = ov;
    out = { ...ins, attributes };
    if (Object.keys(attributeTags).length > 0) out.attributeTags = attributeTags;
    else delete out.attributeTags;
    if (ins.attributeOverrides) out.attributeOverrides = overrides;
  }

  // Legacy .f2d saved by beta.38 or older stored one shared value under `def.tag` for repeated non-constant fields.
  // Backfill field #2+ with that value only when the file predates per-repeat keys and this copy has none of them yet.
  if (backfillRepeatedTags && !out.exactAttributes && out.attributes) {
    const cur = out.attributes;
    const hasNewKeys = Object.keys(cur).some(k => k.includes(ATTRIBUTE_KEY_MARK)) ||
      (out.attributeTags !== undefined && Object.keys(out.attributeTags).length > 0);
    if (!hasNewKeys) {
      let backfilled: Record<string, string> | undefined;
      for (const { key, def } of attributeDefKeys(defs)) {
        if (def.constant || key === def.tag) continue;
        if (!own(cur, key) && own(cur, def.tag)) {
          (backfilled ??= { ...cur })[key] = cur[def.tag];
        }
      }
      if (backfilled) out = { ...out, attributes: backfilled };
    }
  }
  return out;
}

/** upgradeInsertAttributeKeys for every copy of a document read from an .f2d file (model, paper space, blocks and traces). */
export function upgradeLegacyAttributeKeys(
  doc: CadDocument,
  options?: { backfillRepeatedTags?: boolean },
): CadDocument {
  const backfill = Boolean(options?.backfillRepeatedTags);
  let changed = false;
  const upgrade = <T extends CadEntity>(ents: T[]): T[] => {
    let any = false;
    const out = ents.map(e => {
      if (e.type !== 'insert' || !e.attributes) return e;
      const blk = Object.prototype.hasOwnProperty.call(doc.blocks ?? {}, e.blockName) ? doc.blocks[e.blockName] : undefined;
      const up = upgradeInsertAttributeKeys(e, blk?.attDefs, backfill);
      if (up !== e) any = true;
      return up as T;
    });
    if (any) changed = true;
    return any ? out : ents;
  };
  const entities = upgrade(doc.entities);
  const layouts = doc.layouts.map(l => {
    const paper = l.paperEntities ? upgrade(l.paperEntities) : undefined;
    return paper && paper !== l.paperEntities ? { ...l, paperEntities: paper } : l;
  });
  const blocks = Object.fromEntries(
    Object.entries(doc.blocks ?? {}).map(([name, b]) => {
      const ents = Array.isArray(b?.entities) ? upgrade(b.entities) : b?.entities;
      return [name, ents !== b?.entities ? { ...b, entities: ents } : b];
    }),
  ) as CadDocument['blocks'];
  const traces = doc.traces?.map(tr => {
    const ents = upgrade(tr.entities);
    return ents !== tr.entities ? { ...tr, entities: ents } : tr;
  });
  return changed ? { ...doc, entities, layouts, blocks, ...(traces ? { traces } : {}) } : doc;
}

/** One attribute of a copy, as the drawing shows it. */
export interface InsertAttributeSlot {
  /** Key in `attributes` / `attributeOverrides` (see attributeKey). */
  key: string;
  /** Tag written to DXF/DWG. */
  tag: string;
  /** The block field, or a field made from the copy's own ATTRIB for an attribute without one. */
  def: BlockAttributeDef;
  /** The text the drawing shows. */
  value: string;
  /** The copy holds its own value (false: block default or constant). */
  stored: boolean;
  /** No field in the block. */
  extra: boolean;
  /** Constant field: the block's value on every copy, never one of its own. */
  constant: boolean;
  /** Drawn. False only for a leftover value of a removed field on a copy made in Desk2D, which is kept but not drawn. */
  shown: boolean;
}

/**
 * The attributes a copy carries, in file order: the block's fields, then every value without a field. The n-th field
 * with the same tag uses the key attributeKey(tag, n). On an opened DXF/DWG copy (`exactAttributes`) a field without a value has
 * no text, as in AutoCAD; otherwise it shows its default. AutoCAD keeps an ATTRIB on existing copies when its field is
 * removed from or renamed in the block (no ATTSYNC), and writes a multi-line attribute in older formats under a new tag
 * such as `NOTE_001`: such an attribute is described by its own ATTRIB values (`attributeOverrides`) and is shown on an
 * opened copy. A block marked `suppressAttributes` draws no attribute text at all (Split Parts strips
 * block text this way), whereas an empty `attDefs: []` still keeps an opened copy's own extra attributes.
 */
export function insertAttributeSlots(insert: InsertEntity, blockDef: BlockDefinition | undefined): InsertAttributeSlot[] {
  const defs = blockDef?.attDefs ?? [];
  const values = insert.attributes;
  const own = (obj: Record<string, unknown> | undefined, k: string) => !!obj && Object.prototype.hasOwnProperty.call(obj, k);
  const exact = insert.exactAttributes === true;
  const out: InsertAttributeSlot[] = [];
  const used = new Set<string>();
  for (const { key, def } of attributeDefKeys(defs)) {
    const base = { key, tag: def.tag, def, extra: false, shown: true };
    if (def.constant) {
      out.push({ ...base, value: def.defaultValue, stored: false, constant: true });
    } else if (own(values, key)) {
      used.add(key);
      out.push({ ...base, value: values![key], stored: true, constant: false });
    } else if (!exact) {
      out.push({ ...base, value: def.defaultValue, stored: false, constant: false });
    }
  }
  if (!values || blockDef?.suppressAttributes) return out;
  const start = out.length;
  for (const key of Object.keys(values)) {
    if (used.has(key)) continue;
    const tag = own(insert.attributeTags, key) ? insert.attributeTags![key] : attributeKeyTag(key);
    const ov = own(insert.attributeOverrides, key) ? insert.attributeOverrides![key] : undefined;
    out.push({
      key,
      tag,
      def: { tag: key, prompt: tag, defaultValue: '', position: { x: 0, y: 0 }, height: ov?.height ?? EXTRA_ATTRIBUTE_HEIGHT, rotation: 0 },
      value: values[key],
      stored: true,
      extra: true,
      constant: false,
      shown: exact,
    });
  }
  if (exact && out.length - start > 0) {
    // An opened copy keeps the order of its ATTRIBs in the file (also two with the same tag); constant fields stay put.
    const order = new Map(Object.keys(values).map((k, i) => [k, i]));
    const at = out.map((s, i) => (s.constant ? -1 : i)).filter(i => i >= 0);
    const sorted = at.map(i => out[i]).sort((a, b) => (order.get(a.key) ?? 0) - (order.get(b.key) ?? 0));
    at.forEach((i, n) => { out[i] = sorted[n]; });
  }
  return out;
}

/**
 * True when one of the insert's attribute values has more than one line. A DXF or DWG ATTRIB holds one line, so the
 * writers put the lines on one line, separated by spaces, and the save says so.
 */
export function hasMultilineAttributeValue(insert: InsertEntity, blockDef: BlockDefinition | undefined): boolean {
  return insertAttributeSlots(insert, blockDef).some(s => !s.constant && /[\r\n]/.test(s.value));
}

/**
 * Render each attribute slot of an `InsertEntity` (see insertAttributeSlots) into positioned, rotated,
 * and scaled world-space `TextEntity` objects (handling mirrored, negative-scale,
 * flipped, and arbitrarily nested inserts via exact 2×3 affine composition). Text ids are `${insert.id}_att_${key}`.
 * `includeExtraAttributes` also adds the values that are kept but not drawn (see `InsertAttributeSlot.shown`);
 * the DXF and DWG writers use it so those values are saved.
 */
export function resolveBlockAttributeTexts(
  insert: InsertEntity,
  blockDef: BlockDefinition,
  parentMatrix?: Matrix2D,
  options?: { includeExtraAttributes?: boolean; decimalSeparator?: DimDecimalSeparator },
): TextEntity[] {
  const slots = insertAttributeSlots(insert, blockDef).filter(s => s.shown || options?.includeExtraAttributes);
  if (slots.length === 0) return [];

  const dyn = insert.dynamicValues ?? {};
  const extraRot = dyn.extraRotation ?? 0;
  const totalRot = (insert.rotation || 0) + extraRot;
  const effSx = insert.scaleX * (dyn.flipX ? -1 : 1);
  const effSy = insert.scaleY * (dyn.flipY ? -1 : 1);
  // attDef.position is already stored relative to block.basePoint
  const mLocal = matBlockTransform(insert.position, totalRot, effSx, effSy, { x: 0, y: 0 });
  const m = parentMatrix ? matMultiply(parentMatrix, mLocal) : mLocal;
  const absScale = (Math.hypot(m.a, m.b) + Math.hypot(m.c, m.d)) * 0.5 || 1;
  const mConformal = isConformalLinear(m.a, m.b, m.c, m.d);
  const parentConformal = !parentMatrix || isConformalLinear(parentMatrix.a, parentMatrix.b, parentMatrix.c, parentMatrix.d);

  const surface = isSurfaceFinish(blockDef);
  const out: TextEntity[] = [];
  for (const { key, def, value: rawVal, constant } of slots) {
    // Writers also need empty ATTRIB slots. A blank drawing field has no glyphs or pick box.
    if (surface && !options?.includeExtraAttributes && !rawVal.trim()) continue;
    const ov =
      !constant && insert.attributeOverrides && Object.prototype.hasOwnProperty.call(insert.attributeOverrides, key)
        ? insert.attributeOverrides[key]
        : undefined;

    const isInvisible = ov?.invisible ?? def.invisible ?? false;
    let worldPos = ov?.position ? (parentMatrix ? matApply(parentMatrix, ov.position) : ov.position) : matApply(m, def.position);
    const localRot = ov?.rotation ?? def.rotation ?? 0;
    // ATTRIB overrides are already in the containing block's coordinates, unlike ATTDEF.
    const rotationMatrix = ov?.rotation === undefined ? m : parentMatrix;
    let textRot = normalizeAngle(localRot);
    let align = ov?.align ?? def.align ?? 'left';
    const cosRot = Math.cos(localRot);
    const sinRot = Math.sin(localRot);
    if (rotationMatrix) {
      const { a, b, c, d } = rotationMatrix;
      const dx = a * cosRot + c * sinRot;
      const dy = b * cosRot + d * sinRot;
      textRot = normalizeAngle(Math.atan2(dy, dx));
      if (a * d - b * c < 0 && textRot > Math.PI * 0.5 + 1e-4 && textRot <= Math.PI * 1.5 + 1e-4) {
        textRot = normalizeAngle(textRot + Math.PI);
        align = align === 'left' ? 'right' : align === 'right' ? 'left' : 'center';
      }
    }
    const effStyleName = ov?.styleName ?? def.styleName;
    let effWf = ov?.widthFactor ?? def.widthFactor;
    let effObl = ov?.obliqueDeg ?? def.obliqueDeg;
    let effHeight = ov?.height !== undefined ? ov.height * (parentMatrix ? absScale : 1) : def.height * absScale;
    // Different X and Y scales: height across the text direction, width factor along it (as TEXT, `mapTextFrame`).
    const frameMatrix = ov?.height !== undefined ? parentMatrix : m;
    if (
      frameMatrix &&
      !(frameMatrix === m ? mConformal : parentConformal) &&
      frameMatrix === rotationMatrix &&
      mapTextFrame(frameMatrix.a, frameMatrix.b, frameMatrix.c, frameMatrix.d, cosRot, sinRot, ov?.height ?? def.height, effWf ?? 1, effObl ?? 0)
    ) {
      effHeight = textFrame.height;
      effWf = textFrame.widthFactor;
      effObl = textFrame.obliqueDeg;
    }
    const finalHeight = Math.max(1e-4, effHeight);
    if (surface) {
      // Read from below or the right. Keep the text on its side of the shelf, including on an underside
      // or a flipped stamp. File ATTRIB positions are already baselines in the containing frame.
      if (textRot > Math.PI / 2 + 1e-9 && textRot <= 3 * Math.PI / 2 + 1e-9) {
        textRot = normalizeAngle(textRot + Math.PI);
        align = align === 'left' ? 'right' : align === 'right' ? 'left' : 'center';
      }
      if (!ov?.position && m.d * Math.cos(textRot) - m.c * Math.sin(textRot) < 0) {
        worldPos = polarPoint(worldPos, finalHeight, textRot - Math.PI / 2);
      }
    }

    const lines = def.multiline || rawVal.includes('\n') ? rawVal.split(/\r?\n/) : [rawVal];
    const downAngle = textRot - Math.PI * 0.5;
    const lineStep = finalHeight * TEXT_LINE_PITCH;

    const idKey = constant ? `${ATTRIBUTE_KEY_MARK}const_${key}` : key;
    for (let li = 0; li < lines.length; li++) {
      const linePos = li === 0 ? worldPos : polarPoint(worldPos, li * lineStep, downAngle);
      out.push({
        id: li === 0 ? `${insert.id}_att_${idKey}` : `${insert.id}_att_${idKey}_L${li}`,
        type: 'text',
        layer: ov?.layer ?? def.layer ?? insert.layer ?? '0',
        color: ov?.color ?? def.color ?? insert.color,
        linetype: insert.linetype,
        lineweight: insert.lineweight,
        ltscale: insert.ltscale,
        visible: !isInvisible && (insert.visible ?? true),
        position: linePos,
        text: surface && key === 'ROUGHNESS' && !options?.includeExtraAttributes
          ? roughnessText(lines[li], options?.decimalSeparator) : lines[li],
        height: finalHeight,
        rotation: textRot,
        align,
        ...(effStyleName ? { styleName: effStyleName } : {}),
        ...(effWf !== undefined && effWf > 0 ? { widthFactor: effWf } : {}),
        ...(effObl !== undefined && Math.abs(effObl) > 1e-4 ? { obliqueDeg: effObl } : {}),
      });
    }
  }
  return out;
}

/**
 * FR-042: Geometrically split MLINE wall outlines around any smart openings (doors/windows)
 * and generate square jambs. Shared by rendering and export.
 */
export function wallSegments(wall: MLineEntity, doc?: CadDocument): Array<[Point2D, Point2D]> {
  const joints = jointOutlines(wall, doc);
  return finishWallSegments(computeMLineOutlineSegments(wall, joints.outlines), joints);
}

export function computeMLineOutlineSegments(
  entity: Pick<MLineEntity, 'points' | 'width' | 'justification' | 'closed' | 'openings'>,
  outlines = computeMLineOutlines(entity.points, entity.width, entity.justification, entity.closed),
): Array<[Point2D, Point2D]> {
  const { left, right } = outlines;
  const segCount = entity.closed ? entity.points.length : entity.points.length - 1;
  if (segCount <= 0) return [];
  const openings = entity.openings ?? [];
  const out: Array<[Point2D, Point2D]> = [];

  for (let i = 0; i < segCount; i++) {
    const a = entity.points[i];
    const b = entity.points[(i + 1) % entity.points.length];
    const segLen = dist(a, b);
    const l0 = left[i];
    const l1 = left[(i + 1) % left.length];
    const r0 = right[i];
    const r1 = right[(i + 1) % right.length];
    if (!l0 || !l1 || !r0 || !r1 || segLen <= 1e-6) continue;

    // Map an opening (centred at `offsetAlong` on the centreline) onto each face by perpendicular
    // projection, so jambs are square to the wall even when mitred faces have different lengths.
    const ux = (b.x - a.x) / segLen;
    const uy = (b.y - a.y) / segLen;
    const faceT = (p0: Point2D, p1: Point2D, s: number): number => {
      const fl = (p1.x - p0.x) * ux + (p1.y - p0.y) * uy;
      if (Math.abs(fl) < 1e-9) return 0;
      const cx = a.x + ux * s;
      const cy = a.y + uy * s;
      return ((cx - p0.x) * ux + (cy - p0.y) * uy) / fl;
    };
    const clamp01 = (t: number) => Math.max(0, Math.min(1, t));
    const segOps = openings
      .filter((op) => op.segmentIndex === i && op.width > 1e-6)
      .map((op) => ({
        s0: Math.max(0, Math.min(segLen, op.offsetAlong - op.width * 0.5)),
        s1: Math.max(0, Math.min(segLen, op.offsetAlong + op.width * 0.5)),
      }))
      .filter((iv) => iv.s1 - iv.s0 > 1e-6)
      .sort((u, v) => u.s0 - v.s0);

    if (segOps.length === 0) {
      out.push([l0, l1], [r0, r1]);
      continue;
    }

    // Merge overlapping intervals
    const merged: Array<{ s0: number; s1: number }> = [];
    for (const iv of segOps) {
      const prev = merged[merged.length - 1];
      if (prev && iv.s0 <= prev.s1 + 1e-6) {
        prev.s1 = Math.max(prev.s1, iv.s1);
      } else {
        merged.push({ ...iv });
      }
    }

    const lerp = (p: Point2D, q: Point2D, t: number): Point2D => ({
      x: p.x + (q.x - p.x) * t,
      y: p.y + (q.y - p.y) * t,
    });

    let curL = 0;
    let curR = 0;
    for (const iv of merged) {
      const lt0 = clamp01(faceT(l0, l1, iv.s0));
      const lt1 = clamp01(faceT(l0, l1, iv.s1));
      const rt0 = clamp01(faceT(r0, r1, iv.s0));
      const rt1 = clamp01(faceT(r0, r1, iv.s1));
      if (lt0 > curL + 1e-6) out.push([lerp(l0, l1, curL), lerp(l0, l1, lt0)]);
      if (rt0 > curR + 1e-6) out.push([lerp(r0, r1, curR), lerp(r0, r1, rt0)]);
      // Square jamb caps at opening start & end
      if (iv.s0 > 1e-6 && iv.s0 < segLen - 1e-6) out.push([lerp(l0, l1, lt0), lerp(r0, r1, rt0)]);
      if (iv.s1 > 1e-6 && iv.s1 < segLen - 1e-6) out.push([lerp(l0, l1, lt1), lerp(r0, r1, rt1)]);
      curL = Math.max(curL, lt1);
      curR = Math.max(curR, rt1);
    }
    if (curL < 1 - 1e-6) out.push([lerp(l0, l1, curL), l1]);
    if (curR < 1 - 1e-6) out.push([lerp(r0, r1, curR), r1]);
  }
  return out;
}

/**
 * The axis a stretch grip acts on: its explicit axis, else (older files) whichever offset from the block's base
 * point is larger — ties count as horizontal. The single rule for geometry, grips, Properties and grip placement.
 */
export function stretchParamAxis(
  p: Pick<DynamicBlockParam, 'axis' | 'position'>,
  basePoint: Point2D,
): 'x' | 'y' {
  if (p.axis === 'x' || p.axis === 'y') return p.axis;
  return Math.abs(p.position.y - basePoint.y) > Math.abs(p.position.x - basePoint.x) ? 'y' : 'x';
}

function resolveStretchThresholds(
  block: BlockDefinition,
  entities: CadEntity[],
  doc: CadDocument,
): { thresholdX: number; thresholdY: number } {
  const params = block.dynamicParams ?? [];
  const xParam = params.find((p) => p.kind === 'stretch' && stretchParamAxis(p, block.basePoint) === 'x');
  const yParam = params.find((p) => p.kind === 'stretch' && stretchParamAxis(p, block.basePoint) === 'y');

  let minX = block.basePoint.x;
  let maxX = block.basePoint.x;
  let minY = block.basePoint.y;
  let maxY = block.basePoint.y;
  const pts: Point2D[] = [];
  for (const e of entities) {
    // The block's finite extents: a construction line (XLINE/RAY) has none.
    const bb = entityExtentsBBox(e, doc);
    if (isBBoxValid(bb)) {
      pts.push({ x: bb.minX, y: bb.minY }, { x: bb.maxX, y: bb.maxY });
    }
  }
  if (pts.length > 0) {
    const fullBB = bboxFromPoints(pts);
    minX = fullBB.minX;
    maxX = fullBB.maxX;
    minY = fullBB.minY;
    maxY = fullBB.maxY;
  }

  const fallbackX = Math.abs(maxX - minX) > 1e-6 ? (minX + maxX) * 0.5 : block.basePoint.x + 1e-4;
  const fallbackY = Math.abs(maxY - minY) > 1e-6 ? (minY + maxY) * 0.5 : block.basePoint.y + 1e-4;

  const thresholdX =
    xParam && Math.abs(xParam.position.x - block.basePoint.x) > 1e-6
      ? xParam.position.x
      : fallbackX;
  const thresholdY =
    yParam && Math.abs(yParam.position.y - block.basePoint.y) > 1e-6
      ? yParam.position.y
      : fallbackY;

  return { thresholdX, thresholdY };
}

function stretchLocalBlockEntity(
  entity: CadEntity,
  basePoint: Point2D,
  dx: number,
  dy: number,
  thresholdX: number,
  thresholdY: number,
): CadEntity {
  const e = cloneEntity(entity);
  const shouldShiftX = (x: number): boolean =>
    dx !== 0 &&
    (thresholdX >= basePoint.x ? x >= thresholdX - 1e-6 : x <= thresholdX + 1e-6);
  const shouldShiftY = (y: number): boolean =>
    dy !== 0 &&
    (thresholdY >= basePoint.y ? y >= thresholdY - 1e-6 : y <= thresholdY + 1e-6);

  const shiftPt = (p: Point2D): Point2D => ({
    x: shouldShiftX(p.x) ? p.x + dx : p.x,
    y: shouldShiftY(p.y) ? p.y + dy : p.y,
  });

  switch (e.type) {
    case 'line':
      e.p1 = shiftPt(e.p1);
      e.p2 = shiftPt(e.p2);
      break;
    case 'polyline':
      e.vertices = e.vertices.map((v) => {
        const np = shiftPt(v);
        return { ...v, x: np.x, y: np.y };
      });
      break;
    case 'spline':
      e.points = e.points.map(shiftPt);
      break;
    case 'hatch':
    case 'gradient':
      transformFillLoops(e, shiftPt);
      break;
    case 'region': {
      if (e.curves && e.curves.length > 0) {
        const prevLoops = e.loops;
        e.curves = stretchRegionCurvesByDelta(
          prevLoops,
          e.curves,
          (p) => (shouldShiftX(p.x) ? dx : 0),
          (p) => (shouldShiftY(p.y) ? dy : 0),
        );
      }
      transformFillLoops(e, shiftPt);
      break;
    }
    case 'leader':
    case 'wipeout':
    case 'mline':
      e.points = e.points.map(shiftPt);
      break;
    case 'dimension':
      if (e.dimType === 'ordinate' && !e.ordinateAxis) {
        e.ordinateAxis = ordinateMeasurement(e).isY ? 'y' : 'x';
      }
      e.p1 = shiftPt(e.p1);
      e.p2 = shiftPt(e.p2);
      if (e.p3) e.p3 = shiftPt(e.p3);
      e.textPos = shiftPt(e.textPos);
      if (e.userTextPos) e.userTextPos = shiftPt(e.userTextPos);
      transformOrdinateFrame(e, shiftPt);
      break;
    case 'circle':
    case 'donut':
    case 'ellipse':
      e.center = shiftPt(e.center);
      break;
    case 'arc': {
      const centerMoves = shouldShiftX(e.center.x) || shouldShiftY(e.center.y);
      if (centerMoves) {
        e.center = shiftPt(e.center);
      } else {
        const { start, end } = arcEndpoints(e);
        if (dx !== 0 && (shouldShiftX(start.x) || shouldShiftX(end.x))) {
          e.radius = Math.max(1e-3, e.radius + dx);
        } else if (dy !== 0 && (shouldShiftY(start.y) || shouldShiftY(end.y))) {
          e.radius = Math.max(1e-3, e.radius + dy);
        }
      }
      break;
    }
    case 'xline':
    case 'ray':
      e.origin = shiftPt(e.origin);
      break;
    case 'arctext':
      e.center = shiftPt(e.center);
      break;
    case 'point':
    case 'text':
    case 'mtext':
    case 'insert':
    case 'tolerance':
    case 'table':
      e.position = shiftPt(e.position);
      break;
    case 'image':
    case 'xref':
    case 'pdfunderlay':
      e.position = shiftPt(e.position);
      if (e.clipPolygon) e.clipPolygon = e.clipPolygon.map(shiftPt);
      if ((e.type === 'xref' || e.type === 'image') && e.clipOffPolygon) e.clipOffPolygon = e.clipOffPolygon.map(shiftPt);
      break;
  }
  return e;
}

/** Shared visibility-state entity filter used identically by block rendering and pin deformation. */
export function getVisibleBlockEntities(block: BlockDefinition, ins: Pick<InsertEntity, 'dynamicValues'>): readonly CadEntity[] {
  const dyn = ins.dynamicValues ?? {};
  if (dyn.visibilityState !== undefined) {
    const visParam = (block.dynamicParams ?? []).find((p) => p.kind === 'visibility' && p.states);
    const stateIndices = visParam?.states?.[dyn.visibilityState];
    if (Array.isArray(stateIndices)) {
      const allowed = new Set<number>(stateIndices);
      return block.entities.filter((_, idx) => allowed.has(idx));
    }
  }
  return block.entities;
}

/**
 * Transform a local block point (e.g. a connection pin or anchor) into world space using
 * the EXACT same visibility-filtered dynamic stretch thresholds, flipX/flipY, extraRotation,
 * scaleX/scaleY, and affine matrix composition used by `resolveInsertEntities`.
 */
export function transformLocalBlockPoint(
  localPt: Point2D,
  block: BlockDefinition,
  ins: InsertEntity,
  doc: CadDocument,
): Point2D {
  const dyn = ins.dynamicValues ?? {};
  const dx = dyn.stretchX ?? 0;
  const dy = dyn.stretchY ?? 0;
  let lx = localPt.x;
  let ly = localPt.y;
  if (Math.abs(dx) > 1e-9 || Math.abs(dy) > 1e-9) {
    const visibleEntities = getVisibleBlockEntities(block, ins);
    const { thresholdX, thresholdY } = resolveStretchThresholds(block, [...visibleEntities], doc);
    if (dx !== 0 && (thresholdX >= block.basePoint.x ? lx >= thresholdX - 1e-6 : lx <= thresholdX + 1e-6)) {
      lx += dx;
    }
    if (dy !== 0 && (thresholdY >= block.basePoint.y ? ly >= thresholdY - 1e-6 : ly <= thresholdY + 1e-6)) {
      ly += dy;
    }
  }
  const bp = block.basePoint;
  if (dyn.flipX) lx = 2 * bp.x - lx;
  if (dyn.flipY) ly = 2 * bp.y - ly;
  const totalRotation = (ins.rotation || 0) + (dyn.extraRotation ?? 0);
  const m = matBlockTransform(ins.position, totalRotation, ins.scaleX, ins.scaleY, bp);
  return matApply(m, { x: lx, y: ly });
}

export interface ResolveInsertOptions {
  /**
   * When true (default), propagate off/frozen layer state of nested INSERTs onto descendants as
   * `visible: false` (used for display, SVG/PDF plot, OSNAP, picking, TRIM/EXTEND, HATCH, BBox).
   * Pass `false` for exporters (DWG/DXF) and converters (EXPLODE, BURST, NCOPY, XATTACH, COMPARE)
   * so transient view-only layer state never leaks into exported or persisted entity data.
   * Explicit `child.visible === false` is always preserved.
   */
  applyLayerVisibility?: boolean;
  /** Receives references whose geometry cannot be resolved. */
  onUnresolvedBlock?: (insert: InsertEntity) => void;
  /** Lets consumers preserve provenance on text generated from attributes. */
  mapAttributeText?: (text: TextEntity, insert: InsertEntity) => TextEntity;
  /**
   * When given, receives for every resolved entity that comes from a nested INSERT the names of those nested blocks
   * with their effective insert layers, outermost first (the resolved INSERT itself is not included).
   */
  blockPaths?: Map<CadEntity, readonly string[]>;
}

/**
 * Single unified Block Insert resolver used identically across Canvas, DWG, DXF, PDF, SVG,
 * bounding boxes, hit-testing, snap primitives, EXPLODE, and XATTACH.
 * Evaluates visibility states, dynamic stretch, flipX/flipY, extraRotation, nested affine
 * composition, nested clip polygons, and resolved BlockAttributeDef TextEntity objects.
 */
function stripAncestorBlockRefs(entities: readonly CadEntity[], ancestors: ReadonlySet<string>, depth = 0): CadEntity[] {
  if (depth > 8 || ancestors.size === 0) return entities.slice();
  const out: CadEntity[] = [];
  for (const e of entities) {
    if (e.type === 'insert' && ancestors.has(e.blockName)) continue;
    if (e.type === 'xref') {
      out.push({ ...e, entities: stripAncestorBlockRefs(e.entities, ancestors, depth + 1) });
    } else {
      out.push(e);
    }
  }
  return out;
}

export const MAX_BLOCK_RECURSION_DEPTH = 32;

/** True for an MTEXT with a `\C0;` (ByBlock) run (mtext-lagfarve-01). */
function hasByBlockRun(e: CadEntity): boolean {
  if (e.type !== 'mtext') return false;
  const raw = e.fieldExpr || e.text;
  return raw.includes('\\C') && parseRichMText(raw).some((l) => l.spans.some((s) => s.colorBy === 'block'));
}

function inheritInsertStyle<E extends CadEntity>(child: E, insert: InsertEntity, layer: string, doc: CadDocument): E {
  const byBlockRuns = hasByBlockRun(child);
  if (!byBlockRuns && child.color !== 'BYBLOCK' && (child.linetype as string) !== 'BYBLOCK' && child.lineweight !== LINEWEIGHT_BYBLOCK) return child;
  const styled = { ...child };
  // The `\C0;` runs of an MTEXT take this copy's colour, as a ByBlock object in it does.
  if (byBlockRuns) {
    setInlineBlockColor(styled, insert.color === 'BYLAYER' || insert.color === 'BYBLOCK'
      ? { color: 'BYLAYER', colorAci: undefined, colorTrueColor: undefined, layer }
      : { color: insert.color, colorAci: insert.colorAci, colorTrueColor: insert.colorTrueColor });
  }
  if (child.color === 'BYBLOCK') {
    if (insert.color === 'BYLAYER' || insert.color === 'BYBLOCK') {
      const sourceLayer = getLayer(doc, layer);
      styled.color = sourceLayer?.color ?? '#e6edf3';
      styled.colorAci = sourceLayer ? layerColorAci(sourceLayer) : 7;
      styled.colorTrueColor = undefined;
    } else {
      styled.color = insert.color;
      styled.colorAci = insert.colorAci;
      styled.colorTrueColor = insert.colorTrueColor;
    }
  }
  if ((child.linetype as string) === 'BYBLOCK') {
    const from = insert.layer === layer ? insert : { ...insert, layer };
    styled.linetype = resolveEntityLinetype(from, doc);
    // linjetype-skala-03: the block's own file linetype (DASHEDX2 …) comes along, so the child keeps its length.
    const name = doc.settings.linetypeUnits === 'drawing' ? entityLinetypeName(from, doc) : undefined;
    if (name) styled.linetypeName = name;
    else delete styled.linetypeName;
  }
  // stregtykkelse-byblock-01: the copy's lineweight (its layer's when ByLayer; Default when the copy is ByBlock itself).
  if (child.lineweight === LINEWEIGHT_BYBLOCK) {
    styled.lineweight = resolveEntityLineweight({ lineweight: insert.lineweight, layer }, doc);
  }
  return styled;
}

function blockOf(doc: CadDocument, name: string): BlockDefinition | undefined {
  return Object.prototype.hasOwnProperty.call(doc.blocks, name) ? doc.blocks[name] : undefined;
}

/**
 * Steps 1–4 of `resolveInsertEntities`: the block's objects in block space after the dynamic visibility state,
 * stretch and flip, and the matrix that places them (composed with `parentMatrix` when nested).
 */
export function insertFrame(
  ins: InsertEntity,
  block: BlockDefinition,
  doc: CadDocument,
  parentMatrix?: Matrix2D,
): { localEntities: readonly CadEntity[]; m: Matrix2D } {
  const dyn = ins.dynamicValues ?? {};

  // 1. Visibility state filtering (shared with transformLocalBlockPoint)
  const sourceEntities = [...getVisibleBlockEntities(block, ins)];

  // 2. Stretch vertices past threshold in block space (skip cloning entirely when no dynamic stretch/flip!)
  const dx = dyn.stretchX ?? 0;
  const dy = dyn.stretchY ?? 0;
  const hasStretch = Math.abs(dx) > 1e-9 || Math.abs(dy) > 1e-9;
  const hasFlip = Boolean(dyn.flipX || dyn.flipY);
  let localEntities: readonly CadEntity[] = sourceEntities;
  if (hasStretch || hasFlip) {
    let working = sourceEntities.map((e) => cloneEntity(e));
    if (hasStretch) {
      const { thresholdX, thresholdY } = resolveStretchThresholds(block, working, doc);
      working = working.map((e) =>
        stretchLocalBlockEntity(e, block.basePoint, dx, dy, thresholdX, thresholdY),
      );
    }
    // 3. Flip X / Flip Y about block basePoint
    const bp = block.basePoint;
    if (dyn.flipX) {
      const vAxisP2 = { x: bp.x, y: bp.y + 1 };
      working = working.map((e) => mirrorEntity(e, bp, vAxisP2));
    }
    if (dyn.flipY) {
      const hAxisP2 = { x: bp.x + 1, y: bp.y };
      working = working.map((e) => mirrorEntity(e, bp, hAxisP2));
    }
    localEntities = working;
  }

  // 4. Extra rotation + standard Insert transform (exact 2x3 affine matrix composition!)
  const totalRotation = (ins.rotation || 0) + (dyn.extraRotation ?? 0);
  const mLocal = matBlockTransform(
    ins.position,
    totalRotation,
    ins.scaleX,
    ins.scaleY,
    block.basePoint,
  );
  const m = parentMatrix ? matMultiply(parentMatrix, mLocal) : mLocal;
  return { localEntities, m };
}

/** A block object of `ins` (block space) placed by `m`: style and layer 0 inherited from the INSERT, as drawn. */
function placeBlockChild(child: CadEntity, ins: InsertEntity, m: Matrix2D, effParentLayer: string, ancestors: ReadonlySet<string>, doc: CadDocument): CadEntity {
  const transformed = inheritInsertStyle(transformEntityByMatrix(child, m, doc), ins, effParentLayer, doc);
  if (transformed.type === 'xref' && ancestors.size > 0) {
    transformed.entities = stripAncestorBlockRefs(transformed.entities, ancestors);
  }
  if (transformed.layer === '0') {
    transformed.layer = effParentLayer;
  }
  return transformed;
}

/** A nested INSERT of `ins` fully resolved with the matrix `m` of `ins` (its clip polygon is in `ins`'s block space). */
function resolveNestedInsert(
  child: InsertEntity,
  ins: InsertEntity,
  doc: CadDocument,
  depth: number,
  ancestors: ReadonlySet<string>,
  m: Matrix2D,
  effParentLayer: string,
  options: ResolveInsertOptions | undefined,
): CadEntity[] {
  const applyLayerVisibility = options?.applyLayerVisibility ?? true;
  const effChildLayer = child.layer === '0' ? effParentLayer : child.layer;
  const nestedHidden =
    child.visible === false ||
    (applyLayerVisibility && !isEntityVisible({ ...child, layer: effChildLayer }, doc));
  const styled = inheritInsertStyle(child, ins, effParentLayer, doc);
  let nested = resolveInsertEntities(nestedHidden ? { ...styled, visible: false } : styled, doc, depth + 1, ancestors, m, effChildLayer, options);
  if (nestedHidden) nested = nested.map((n) => ({ ...n, visible: false }));
  if (child.clipPolygon && child.clipPolygon.length >= 3) {
    const transformedClip = child.clipPolygon.map((p) => matApply(m, p));
    nested = clipEntitiesToPolygon(nested, transformedClip, doc);
  }
  const paths = options?.blockPaths;
  if (paths) for (const n of nested) paths.set(n, [child.blockName, effChildLayer, ...(paths.get(n) ?? [])]);
  return nested;
}

export function resolveInsertEntities(
  ins: InsertEntity,
  doc: CadDocument,
  depth = 0,
  ancestors: ReadonlySet<string> = new Set(),
  parentMatrix?: Matrix2D,
  inheritedLayer?: string,
  options?: ResolveInsertOptions,
): CadEntity[] {
  return resolveInsertLevel(ins, doc, depth, ancestors, parentMatrix, inheritedLayer, options);
}

/**
 * Lets EXPLODE keep a nested INSERT of the resolved one as an INSERT: given the nested INSERT (block space), the
 * resolved INSERT's matrix and effective layer, it returns what to put in its place, or undefined to resolve it.
 */
type NestedInsertHook = (child: InsertEntity, m: Matrix2D, effParentLayer: string, ancestors: ReadonlySet<string>) => CadEntity[] | undefined;

function resolveInsertLevel(
  ins: InsertEntity,
  doc: CadDocument,
  depth: number,
  ancestors: ReadonlySet<string>,
  parentMatrix: Matrix2D | undefined,
  inheritedLayer: string | undefined,
  options: ResolveInsertOptions | undefined,
  nestedHook?: NestedInsertHook,
): CadEntity[] {
  const block = blockOf(doc, ins.blockName);
  if (depth > MAX_BLOCK_RECURSION_DEPTH || ancestors.has(ins.blockName) || !block || !Array.isArray(block.entities)) {
    if (ins.visible !== false) options?.onUnresolvedBlock?.(ins);
    return [];
  }
  const nextAncestors = new Set(ancestors);
  nextAncestors.add(ins.blockName);

  const effParentLayer = ins.layer === '0' && inheritedLayer ? inheritedLayer : ins.layer;
  const { localEntities, m } = insertFrame(ins, block, doc, parentMatrix);
  const conformal = isConformalLinear(m.a, m.b, m.c, m.d);
  // The area scale of the whole insert chain, for dimensions in a block (linetypes ignore it, linetypeScale.ts).
  const linetypeBlockScale = Math.sqrt(Math.abs(m.a * m.d - m.b * m.c));

  const out: CadEntity[] = [];
  for (const child of localEntities) {
    // With different X and Y scales MTEXT is drawn (and exploded) as TEXT lines with a width factor, as in AutoCAD.
    const lines = !conformal && child.type === 'mtext' ? mtextAsTextLines(child) : undefined;
    if (lines) {
      for (const line of lines) {
        const t = inheritInsertStyle(transformOwnEntityByMatrix(line, m, doc), ins, effParentLayer, doc);
        if (t.layer === '0') t.layer = effParentLayer;
        setBlockLinetypeScale(t, linetypeBlockScale);
        out.push(t);
      }
      continue;
    }
    if (child.type === 'insert') {
      out.push(...(nestedHook?.(child, m, effParentLayer, nextAncestors) ?? resolveNestedInsert(child, ins, doc, depth, nextAncestors, m, effParentLayer, options)));
      continue;
    }
    const placed = placeBlockChild(child, ins, m, effParentLayer, nextAncestors, doc);
    if (child.type === 'dimension' && placed.type === 'dimension') {
      // A reference uses its definition's measurement, even when its IDs coincide with sheet IDs.
      placed.blockPaperSpace = child.blockPaperSpace ?? false;
      // Uniform scaling is undone by the existing insertion scale. Under a stretch or shear
      // lengths depend on direction, so retain the original value on this resolved copy only.
      if (!conformal && (resolveDimStyle(child, doc).linearFactor ?? 1) < 0) {
        stretchedMeasurements.set(placed, computeDimensionGeometry(child, doc, false, placed.blockPaperSpace).value);
      }
    }
    setBlockLinetypeScale(placed, linetypeBlockScale);
    out.push(placed);
  }

  // 5. Resolved BlockAttributeDef TextEntity objects (composed with parentMatrix when nested!)
  const attTexts = resolveBlockAttributeTexts(ins, block, parentMatrix, { decimalSeparator: doc.dimStyle.decimalSeparator });
  for (const at of attTexts) {
    if (at.layer === '0') {
      at.layer = effParentLayer;
    }
    const styled = inheritInsertStyle(at, ins, effParentLayer, doc);
    out.push(options?.mapAttributeText?.(styled, ins) ?? styled);
  }

  return out;
}

// ---------- DIMENSION GEOMETRY HELPER ----------

export interface ComputedDimension {
  value: number;
  label: string;
  dimLineStart: Point2D;
  dimLineEnd: Point2D;
  ext1Start?: Point2D;
  ext1End?: Point2D;
  ext2Start?: Point2D;
  ext2End?: Point2D;
  textPoint: Point2D;
  textAngle: number;
  arc?: { center: Point2D; radius: number; startAngle: number; endAngle: number };
  /** Multi-segment jogged radius leader path when dimType === 'jogged' && jogPoint is set */
  jogPath?: Point2D[];
  /**
   * Further straight strokes of the dimension (maal-tekst-udenfor-01): the dimension line continued to a value
   * outside it, the tails of arrows outside the extension lines, and the leader and the line under a moved value.
   */
  extraLines?: Array<[Point2D, Point2D]>;
  /** The arrows stand outside the extension lines and point in: there is no room for them between the lines. */
  arrowsOutside?: boolean;
  /** No dimension line between the extension lines: the arrows are outside and the style draws none (DIMTOFL off). */
  dimLineHidden?: boolean;
  /**
   * Radius and diameter: thin extension arcs (counter-clockwise, on the measured circle) from the nearer end of the
   * measured arc to an arrow that lies beyond it, as an extension line (maal-hjaelpebue-01).
   */
  arcExtensions?: Array<{ center: Point2D; radius: number; startAngle: number; endAngle: number }>;
}

/**
 * The extension arc to each arrow of a radius or diameter that lies outside the arc it measures: on the same circle,
 * from the arc's nearer end (DIMEXO away from it) the short way to the arrow and DIMEXE past it. None for a whole
 * circle, an arrow on the arc, or an extension line the style turns off (DIMSE1 first arrow, DIMSE2 second).
 */
function radialArcExtensions(
  dim: DimensionEntity,
  ds: DimStyle,
  sc: number,
  radius: number,
  arrows: Array<{ angle: number; off: boolean | undefined }>,
): ComputedDimension['arcExtensions'] {
  const ext = dim.arcExtent;
  if (!isPartialArcExtent(ext) || !(radius > 1e-12) || !Number.isFinite(radius)) return undefined;
  const sweep = arcSweepCCW(ext.start, ext.end);
  const outside = Math.PI * 2 - sweep;
  const gap = Math.max(0, ds.extOffset * sc) / radius;
  const over = Math.max(0, ds.extExtend * sc) / radius;
  // An arrow within this angle of the arc counts as on it.
  const onTol = Math.max(1e-9, 1e-7 / radius);
  const out: NonNullable<ComputedDimension['arcExtensions']> = [];
  for (const { angle, off } of arrows) {
    if (off) continue;
    const rel = normalizeAngle(angle - ext.start);
    const pastEnd = rel - sweep;
    if (pastEnd <= onTol) continue;
    const beforeStart = outside - pastEnd;
    if (beforeStart <= onTol) continue;
    const fromEnd = pastEnd <= beforeStart;
    const reach = fromEnd ? pastEnd : beforeStart;
    // An arrow closer to the arc than DIMEXO still gets its arc: the gap is at most half the way.
    const gapHere = Math.min(gap, reach / 2);
    // Never run onto the arc's other end.
    const tail = Math.max(0, Math.min(over, outside - reach - gapHere));
    out.push(fromEnd
      ? { center: dim.p1, radius, startAngle: normalizeAngle(ext.end + gapHere), endAngle: normalizeAngle(ext.end + reach + tail) }
      : { center: dim.p1, radius, startAngle: normalizeAngle(ext.start - reach - tail), endAngle: normalizeAngle(ext.start - gapHere) });
  }
  return out.length ? out : undefined;
}

/** Height of a dimension value's middle above the point it stands on, in text heights (baseline 0.35 + half its letters). */
const DIM_TEXT_MIDDLE = 0.7;
/** Space between a value and its line (DIMGAP), in text heights: 0.625 for 2.5 high text in ISO-25. */
const DIM_TEXT_GAP = 0.25;
/** Width of one character of dimension lettering, in text heights (the estimate of wrapDimLabel). */
const DIM_CHAR_WIDTH = 0.62;

/** Width of a dimension value in drawing units: its widest row, with Desk2D's character width. */
function dimensionLabelWidth(label: string, ds: DimStyle, sc: number): number {
  const h = ds.textHeight * sc;
  const rows = wrapDimLabel(label, (ds.multilineWrapWidth || 0) * sc, h);
  return rows.reduce((w, row) => Math.max(w, Array.from(row).length), 0) * DIM_CHAR_WIDTH * h;
}

/**
 * The middle of a dimension's value: what its grip holds. The value is drawn with its baseline at
 * computeDimensionTextPos, so its middle is half a letter higher, across the text's direction.
 */
export function dimensionTextMiddle(g: ComputedDimension, textHeight: number): Point2D {
  return polarPoint(computeDimensionTextPos(g, textHeight), textHeight * (DIM_TEXT_MIDDLE - 0.35), g.textAngle + Math.PI * 0.5);
}

/** The straight dimension line pieces to draw (none when hidden), followed by the further strokes (extraLines). */
export function dimensionLinePieces(g: ComputedDimension): Array<[Point2D, Point2D]> {
  return [...(g.dimLineHidden ? [] : [[g.dimLineStart, g.dimLineEnd] as [Point2D, Point2D]]), ...(g.extraLines ?? [])];
}

/** The value back on its own place (one choice in Properties or the menu): the dimension line stays where it is. */
export function resetDimensionTextPosition<T extends CadEntity>(entity: T): T {
  if (entity.type !== 'dimension' || !entity.userTextPos) return entity;
  const { userTextPos: _moved, ...rest } = entity;
  void _moved;
  return rest as T;
}

type StraightLayout = Pick<ComputedDimension, 'textPoint' | 'extraLines' | 'arrowsOutside' | 'dimLineHidden'> & {
  textOutside?: boolean;
};

/**
 * Where the value, the arrows and any further strokes of a linear or aligned dimension go (maal-tekst-udenfor-01),
 * as AutoCAD LT 2027 does it with the value above the dimension line. A value the user moved follows the style's
 * DIMTMOVE: 0 the dimension line runs through it (it was moved with it) and is continued to the value's far end,
 * 1 a leader from the middle of the dimension line and a line under the value, 2 nothing. Without room between the
 * extension lines (arrows: 2 × arrow + 2 × gap; value: its width) DIMATFIT, DIMTIX and DIMTOFL decide what goes out.
 * A dimension with room and an unmoved value gets exactly what it always had: the value in the middle.
 */
function straightDimensionLayout(dim: DimensionEntity, ds: DimStyle, sc: number, dStart: Point2D, dEnd: Point2D, textAngle: number, label: string): StraightLayout {
  const mid = midpoint(dStart, dEnd);
  const h = ds.textHeight * sc;
  const asz = ds.arrowSize * sc;
  const gap = h * DIM_TEXT_GAP;
  const len = dist(dStart, dEnd);
  const arrows = ds.tickStyle === 'arrow' && asz > 1e-9 && len > 1e-9;
  const arrowsFit = !arrows || len >= 2 * asz + 2 * gap - 1e-9;
  if (!dim.userTextPos && arrowsFit && (ds.textInside || !(h > 0) || dimensionLabelWidth(label, ds, sc) <= len + 1e-9)) {
    return { textPoint: mid };
  }
  const tw = dimensionLabelWidth(label, ds, sc);
  const line = len > 1e-9 ? { x: (dEnd.x - dStart.x) / len, y: (dEnd.y - dStart.y) / len } : { x: Math.cos(textAngle), y: Math.sin(textAngle) };
  const at = (t: number): Point2D => ({ x: dStart.x + line.x * t, y: dStart.y + line.y * t });
  const u = { x: Math.cos(textAngle), y: Math.sin(textAngle) };
  const n = { x: -u.y, y: u.x };
  const move = ds.textMove ?? 0;
  const extra: Array<[Point2D, Point2D]> = [];
  let textPoint = mid;
  let textOut = false;
  let arrowsOut = false;
  // The value on (or moved along) the dimension line: the line is continued under it to its far end.
  const onLine = (t: number) => {
    textPoint = at(t);
    const lo = t - tw / 2;
    const hi = t + tw / 2;
    if (hi > len + 1e-9) extra.push([arrowsOut ? at(len + asz) : dEnd, at(hi)]);
    else if (lo < -1e-9) extra.push([arrowsOut ? at(-asz) : dStart, at(lo)]);
  };
  const withLeader = (p: Point2D) => {
    const side = (p.x - mid.x) * u.x + (p.y - mid.y) * u.y >= 0 ? 1 : -1;
    const end = { x: p.x - u.x * side * gap, y: p.y - u.y * side * gap };
    extra.push([mid, end], [end, { x: end.x + u.x * side * tw, y: end.y + u.y * side * tw }]);
    textPoint = { x: end.x + (u.x * side * tw) / 2, y: end.y + (u.y * side * tw) / 2 };
  };
  const free = (p: Point2D) => {
    textPoint = { x: p.x - n.x * h * DIM_TEXT_MIDDLE, y: p.y - n.y * h * DIM_TEXT_MIDDLE };
  };
  arrowsOut = arrows && !arrowsFit;
  if (dim.userTextPos) {
    const p = dim.userTextPos;
    const along = (p.x - dStart.x) * line.x + (p.y - dStart.y) * line.y;
    const across = Math.abs((p.x - dStart.x) * line.y - (p.y - dStart.y) * line.x);
    // A value left on the dimension line (or its continuation) stays on it, as AutoCAD does with every DIMTMOVE.
    if (move === 0 || across <= Math.max(1, len) * 1e-9) onLine(along);
    else if (move === 1) withLeader(p);
    else free(p);
  } else {
    const textFits = tw <= len + 1e-9;
    if (ds.textInside) textOut = false;
    else {
      const fit = ds.fit ?? 3;
      if (fit === 0) { textOut = true; arrowsOut = arrows; }
      else if (fit === 1) { arrowsOut = arrows; textOut = !textFits; }
      else if (fit === 2) { textOut = true; arrowsOut = arrows && !arrowsFit; }
      else if (textFits) arrowsOut = arrows;
      else textOut = true;
    }
    if (textOut) {
      if (move === 0) onLine(len + (arrowsOut ? 2 * asz : asz) + tw / 2);
      else if (move === 1) withLeader({ x: mid.x + n.x * h * 1.5 + u.x * h * 0.5, y: mid.y + n.y * h * 1.5 + u.y * h * 0.5 });
      else free({ x: mid.x + n.x * h * 1.5, y: mid.y + n.y * h * 1.5 });
    }
  }
  if (arrowsOut) {
    // Tails beyond the arrows; a continued dimension line already covers the one on its side.
    const covered = (p: Point2D) => extra.some(([a]) => dist(a, p) < 1e-9);
    if (!covered(at(-asz))) extra.unshift([at(-asz), at(-2 * asz)]);
    if (!covered(at(len + asz))) extra.splice(1, 0, [at(len + asz), at(len + 2 * asz)]);
  }
  return {
    textPoint,
    ...(extra.length ? { extraLines: extra } : {}),
    ...(arrowsOut ? { arrowsOutside: true } : {}),
    ...(arrowsOut && ds.lineInside === false ? { dimLineHidden: true } : {}),
    ...(textOut ? { textOutside: true } : {}),
  };
}

/** Resolve the effective DimStyle for a dimension entity (honoring named `dim.styleName` when present). */
export function resolveDimStyle(dim: DimensionEntity, doc: CadDocument): DimStyle {
  const base = referencedDimStyle(doc, dim.styleName) ?? doc.dimStyle;
  const overrides = dim.styleOverrides;
  if (!overrides) return base;
  // Called from render loops: build the merged style once per dimension object and base style.
  const cached = overriddenDimStyles.get(dim);
  if (cached && cached.base === base && cached.overrides === overrides) return cached.style;
  const style = mergeDimStyle(base, overrides);
  // Native angular dimensions use DIMADEC for both the angle and its deviations.
  // Keep the user's precision local to this dimension, including when a tolerance needs extra digits.
  if (dim.dimType === 'angular' && style.angularPrecision === undefined && style.toleranceMode && style.toleranceMode !== 'none' &&
      (overrides.toleranceMode !== undefined || overrides.toleranceUpper !== undefined || overrides.toleranceLower !== undefined)) {
    style.angularPrecision = Math.min(8, dimensionTolerancePrecision(
      Math.min(style.precision, 2), [style.toleranceUpper ?? 0, style.toleranceLower ?? 0],
    ));
  }
  overriddenDimStyles.set(dim, { base, overrides, style });
  return style;
}

const overriddenDimStyles = new WeakMap<
  DimensionEntity,
  { base: DimStyle; overrides: NonNullable<DimensionEntity['styleOverrides']>; style: DimStyle }
>();

/** Compute the jogged radius polyline from rim -> jog legs -> override center (matching Canvas). */
export function computeJoggedRadiusPath(dim: DimensionEntity, arrowWorld: number): Point2D[] | undefined {
  if (dim.dimType !== 'jogged' || !dim.jogPoint) return undefined;
  const { p1, p2, textPos } = dim;
  const jog = dim.jogPoint;
  const r = dist(p1, p2);
  if (!(r > 1e-9)) return undefined;
  const u = unitDir(p1, p2);
  const n = { x: -u.y, y: u.x };
  const at = (t: number, v: number): Point2D => ({
    x: p1.x + u.x * t + n.x * v,
    y: p1.y + u.y * t + n.y * v,
  });
  const along = (p: Point2D) => (p.x - p1.x) * u.x + (p.y - p1.y) * u.y;
  const tj = along(jog);
  const vj = (jog.x - p1.x) * n.x + (jog.y - p1.y) * n.y;
  const span = r - tj;
  const absSpan = Math.abs(span);
  if (!(absSpan > 1e-9)) return undefined;
  const dir = span < 0 ? -1 : 1;
  const inline = Math.abs(vj) < arrowWorld * 0.5;
  // Always keep a non-zero radial stub at both rim and override-center ends so the arrowhead leg never collapses.
  const minStub = Math.min(absSpan * 0.2, Math.max(arrowWorld * 1.5, 1e-3));
  const maxHalf = Math.max(0, absSpan * 0.5 - minStub);
  const half = Math.min(inline ? arrowWorld * 0.5 : Math.abs(vj) / 2, maxHalf);
  const lo = Math.min(tj, r) + half + minStub;
  const hi = Math.max(tj, r) - half - minStub;
  const tm = lo <= hi ? Math.max(lo, Math.min(hi, along(textPos))) : (tj + r) * 0.5;

  const path = [at(r, 0), at(tm + dir * half, 0)];
  if (inline && half > 1e-6) {
    path.push(at(tm + dir * half * 0.35, half * 1.5), at(tm - dir * half * 0.35, -half * 1.5));
  }
  path.push(at(tm - dir * half, vj), { x: jog.x, y: jog.y });
  return path;
}

/**
 * The room a radius, diameter or jogged value keeps free (maal-hjaelpebue-02 F1): its horizontal letters, from the
 * baseline up to the capitals of its top row, with the style's text gap (DIMGAP) all round. A line that would run
 * through the value stops at this box, also after the drawing moved under a value that stayed where it was.
 */
function valueClearanceBox(
  label: string,
  textPos: Point2D,
  ds: DimStyle,
  sc: number,
): { minX: number; minY: number; maxX: number; maxY: number; poly: Point2D[]; center: Point2D } {
  const th = Math.max(1e-6, ds.textHeight * sc);
  const wrapW = ds.multilineWrapWidth && ds.multilineWrapWidth > 0 ? ds.multilineWrapWidth * sc : undefined;
  const rows = wrapDimLabel(label, wrapW, th);
  const maxW = Math.max(th, ...rows.map((row) => estimateTextWidth(row, th)));
  const halfW = maxW * 0.5;
  const pad = th * DIM_TEXT_GAP;
  const baseY = textPos.y + th * 0.35;
  const minX = textPos.x - halfW - pad;
  const maxX = textPos.x + halfW + pad;
  const minY = baseY - pad;
  const maxY = baseY + (Math.max(1, rows.length) - 1) * th * TEXT_LINE_PITCH + th * TEXT_ASCENT + pad;
  return {
    minX,
    minY,
    maxX,
    maxY,
    poly: [
      { x: minX, y: minY },
      { x: maxX, y: minY },
      { x: maxX, y: maxY },
      { x: minX, y: maxY },
    ],
    center: { x: (minX + maxX) * 0.5, y: (minY + maxY) * 0.5 },
  };
}

/** The parts of a–b outside a value's clearance box, or null when it does not run into it (maal-hjaelpebue-02 F1). */
function piecesOutsideValue(a: Point2D, b: Point2D, poly: Point2D[]): Array<[Point2D, Point2D]> | null {
  if (dist(a, b) <= 1e-9) return null;
  const [inside] = clipSegmentToPolygons(a, b, [poly]);
  if (!inside || dist(inside.p1, inside.p2) <= 1e-9) return null;
  const out: Array<[Point2D, Point2D]> = [];
  if (dist(a, inside.p1) > 1e-9) out.push([a, inside.p1]);
  if (dist(inside.p2, b) > 1e-9) out.push([inside.p2, b]);
  return out;
}

/**
 * Visible segments of a DIMJOGGED path, clipped cleanly outside the label clearance box so
 * the jogged line never draws through the radius text (shared by Canvas, PDF, SVG, DXF, DWG).
 */
export function joggedDimensionSegments(
  dim: DimensionEntity,
  g: ComputedDimension,
  doc: CadDocument,
): Array<[Point2D, Point2D]> {
  if (!g.jogPath || g.jogPath.length < 2) return [];
  const ds = resolveDimStyle(dim, doc);
  const sc = dim.dimScale ?? ds.scale ?? 1;
  const box = valueClearanceBox(g.label, g.textPoint, ds, sc);
  const out: Array<[Point2D, Point2D]> = [];
  for (let i = 1; i < g.jogPath.length; i++) {
    const a = g.jogPath[i - 1];
    const b = g.jogPath[i];
    if (dist(a, b) <= 1e-9) continue;
    const [inside] = clipSegmentToPolygons(a, b, [box.poly]);
    if (!inside) {
      out.push([a, b]);
    } else {
      if (dist(a, inside.p1) > 1e-6) out.push([a, inside.p1]);
      if (dist(inside.p2, b) > 1e-6) out.push([inside.p2, b]);
    }
  }
  return out;
}

// Scaling feet back to inches can put a mathematical half-step just below
// the tie. Allow only floating point noise at the display boundary.
function roundInchSteps(steps: number): number {
  const lower = Math.floor(steps);
  const gap = 0.5 - (steps - lower);
  return gap > 0 && gap <= Math.min(1e-7, 2 * Number.EPSILON * steps) ? lower + 1 : Math.round(steps);
}

export function formatNumberWithDimStyle(val: number, ds: CadDocument['dimStyle'], prec: number): string {
  const unitFmt = ds.unitFormat ?? 2;
  const zin = ds.zeroSuppression ?? 0;
  // Scientific (1): AutoCAD-style padded 2-digit exponent (e.g., 1.25E+03)
  if (unitFmt === 1) {
    return val
      .toExponential(Math.max(0, Math.min(8, prec)))
      .toUpperCase()
      .replace(/E([+-])(\d)$/, 'E$10$2');
  }
  // Fractional (5): reduced 1/2^k inches without feet
  if (unitFmt === 5) {
    const neg = val < 0;
    const absV = Math.abs(val);
    const sign = neg ? '-' : '';
    const denom = 2 ** Math.max(0, Math.min(8, prec));
    const steps = roundInchSteps(absV * denom);
    const whole = Math.floor(steps / denom);
    const num = steps % denom;
    if (!steps) return '0';
    if (num === 0) return `${sign}${whole}`;
    let g = num;
    let d = denom;
    while (g % 2 === 0 && d % 2 === 0) {
      g /= 2;
      d /= 2;
    }
    return whole > 0 ? `${sign}${whole} ${g}/${d}` : `${sign}${g}/${d}`;
  }
  // Engineering (3) or Architectural (4): feet'-inches" with exact inch-to-foot carry and AutoCAD DIMZIN (bits 0..1)
  if (unitFmt === 3 || unitFmt === 4) {
    const neg = val < 0;
    const absIn = Math.abs(val);
    let sign = neg ? '-' : '';
    const fiMode = zin & 3; // 0=suppress 0ft&0in, 1=keep both, 2=keep 0ft suppress 0in, 3=suppress 0ft keep 0in
    const suppressZeroFeet = fiMode === 0 || fiMode === 3;
    const suppressZeroInches = fiMode === 0 || fiMode === 2;
    if (unitFmt === 3) {
      const p = Math.max(0, Math.min(8, prec));
      const scale = Math.pow(10, p);
      const totalScaled = roundInchSteps(absIn * scale);
      if (!totalScaled) sign = '';
      const perFoot = 12 * scale;
      const outFeet = Math.floor(totalScaled / perFoot);
      const remScaled = totalScaled - outFeet * perFoot;
      const remIn = remScaled / scale;
      let inStr = remIn.toFixed(p);
      if (p > 0 && (zin & 8) !== 0) {
        inStr = inStr.replace(/(\.\d*?[1-9])0+$/, '$1').replace(/\.0+$/, '');
      }
      if ((zin & 4) !== 0) {
        inStr = inStr.replace(/^0\./, '.');
      }
      if (outFeet === 0 && suppressZeroFeet) return `${sign}${inStr}"`;
      if (remScaled === 0 && suppressZeroInches) return `${sign}${outFeet}'`;
      return `${sign}${outFeet}'-${inStr}"`;
    }
    // Architectural (4): nearest 1/2^k fraction with inch-to-foot carry
    const denom = 2 ** Math.max(0, Math.min(8, prec));
    const totalSteps = roundInchSteps(absIn * denom);
    if (!totalSteps) sign = '';
    const stepsPerFoot = 12 * denom;
    const outFeet = Math.floor(totalSteps / stepsPerFoot);
    const remSteps = totalSteps - outFeet * stepsPerFoot;
    const wholeIn = Math.floor(remSteps / denom);
    const num = remSteps - wholeIn * denom;
    let inPart = '';
    if (num === 0) {
      inPart = `${wholeIn}"`;
    } else {
      let g = num;
      let d = denom;
      while (g % 2 === 0 && d % 2 === 0) {
        g /= 2;
        d /= 2;
      }
      inPart = wholeIn > 0 ? `${wholeIn} ${g}/${d}"` : `${g}/${d}"`;
    }
    if (outFeet === 0 && suppressZeroFeet) return `${sign}${inPart}`;
    if (remSteps === 0 && suppressZeroInches) return `${sign}${outFeet}'`;
    // When feet are shown (e.g. 1'- or 0'-), AutoCAD writes `0 1/2"` for fractional inches under 1".
    if (wholeIn === 0 && num > 0) inPart = `0 ${inPart}`;
    return `${sign}${outFeet}'-${inPart}`;
  }
  let s = val.toFixed(prec);
  if (prec > 0 && (zin & 8) !== 0) {
    s = s.replace(/(\.\d*?[1-9])0+$/, '$1').replace(/\.0+$/, '');
  }
  if ((zin & 4) !== 0) {
    s = s.replace(/^(-?)0\./, '$1.');
  }
  // DIMDSEP applies to decimal units only (AutoCAD keeps a period in Scientific and Engineering units).
  // Windows Desktop (6) follows the Windows number format in AutoCAD, which Desk2D cannot see; the drawing's DIMDSEP
  // is the closest match (a comma drawing comes from a comma Windows).
  return unitFmt === 2 || unitFmt === 6 ? withDimDecimalSeparator(s, ds.decimalSeparator) : s;
}

function preservesTolerance(value: number, precision: number): boolean {
  const rounded = Number(value.toFixed(precision));
  return rounded === value || Math.abs(rounded - value) <= Math.abs(value) * Number.EPSILON;
}

/** Match the dimension precision unless rounding would change an entered tolerance. */
export function dimensionTolerancePrecision(precision: number, values: readonly number[]): number {
  for (const value of values) {
    if (preservesTolerance(value, precision) || !preservesTolerance(value, 15)) continue;
    while (!preservesTolerance(value, precision)) precision++;
  }
  return precision;
}

function formatDimensionTolerances(
  precision: number,
  values: readonly number[],
  sep?: DimDecimalSeparator,
  explicitTolPrec?: number,
): string[] {
  if (explicitTolPrec !== undefined) {
    const digits = Math.max(0, Math.min(8, Math.round(explicitTolPrec)));
    return values.map((value) => withDimDecimalSeparator(value.toFixed(digits), sep));
  }
  const digits = dimensionTolerancePrecision(precision, values);
  return values.map((value) =>
    withDimDecimalSeparator(preservesTolerance(value, digits) ? value.toFixed(digits) : value.toExponential(), sep));
}

/**
 * Normalize a decoded DXF/DWG `DIMPOST` string onto a `DimStyle` (or header patch):
 * plain `"<> <suffix>"` becomes `unitSuffix`; prefixes, bare suffixes and multi-space forms stay verbatim in `dimPost`.
 */
export function applyParsedDimPost(target: Partial<DimStyle>, decodedRaw: string, clearOpposite = false): void {
  const trimmed = decodedRaw.trim();
  if (!trimmed || trimmed === '.') return;
  if (/^<> \S(?:.*\S)?$/.test(decodedRaw)) {
    target.unitSuffix = decodedRaw.slice(3);
    if (clearOpposite) target.dimPost = undefined;
    else delete target.dimPost;
  } else {
    target.dimPost = decodedRaw;
    target.unitSuffix = '';
  }
}

/**
 * Normalize a decoded DXF/DWG `DIMAPOST` string onto a `DimStyle` (or header patch):
 * - `"[]"` forms (including prefix + suffix like `"ALT [] in"`) stay verbatim in `altPost`.
 * - Legacy Desk2D beta.30–beta.38 `"<> <spaces><suffix>"` forms (written when `altSuffix` had or lacked a leading space)
 *   are cleaned to `altSuffix` so they show `[4.000 in]` without stray `<>`.
 * - Single-space suffix `" <suffix>"` becomes `altSuffix`; all other forms (bare suffix, multi-space suffix) stay in `altPost`.
 */
export function applyParsedDimAltPost(target: Partial<DimStyle>, decodedRaw: string, clearOpposite = false): void {
  const trimmed = decodedRaw.trim();
  if (!trimmed || trimmed === '.') return;
  if (!decodedRaw.includes('[]') && /^<>\s+\S/.test(decodedRaw)) {
    target.altSuffix = decodedRaw.slice(2).trim();
    if (clearOpposite) target.altPost = undefined;
    else delete target.altPost;
  } else if (!decodedRaw.includes('[]') && /^ \S(?:.*\S)?$/.test(decodedRaw)) {
    target.altSuffix = decodedRaw.slice(1);
    if (clearOpposite) target.altPost = undefined;
    else delete target.altPost;
  } else {
    target.altPost = decodedRaw;
    if (clearOpposite) target.altSuffix = undefined;
    else delete target.altSuffix;
  }
}

/** Clean a legacy Desk2D `"<>  in"` `DIMAPOST` per-dimension override to `" in"`, leaving valid `[]` / AutoCAD forms untouched. */
export function normalizeLegacyAltPostOverride(decodedRaw: string): string {
  if (!decodedRaw.includes('[]') && /^<>\s+\S/.test(decodedRaw)) {
    return ` ${decodedRaw.slice(2).trim()}`;
  }
  return decodedRaw;
}

export function splitDimPost(dimPost: string): { prefix: string; suffix: string } {
  if (!dimPost) return { prefix: '', suffix: '' };
  const idx = dimPost.indexOf('<>');
  if (idx >= 0) return { prefix: dimPost.slice(0, idx), suffix: dimPost.slice(idx + 2) };
  return { prefix: '', suffix: dimPost };
}

function formatDeviationPair(
  rawUp: number,
  rawLo: number,
  prec: number,
  sep: DimDecimalSeparator | undefined,
  explicitTolPrec: number | undefined,
  unitTag = '',
): string {
  const [u, l] = formatDimensionTolerances(prec, [Math.abs(rawUp), Math.abs(rawLo)], sep, explicitTolPrec);
  const upSign = rawUp > 1e-12 ? '+' : rawUp < -1e-12 ? '-' : '';
  const loSign = rawLo > 1e-12 ? '-' : rawLo < -1e-12 ? '+' : '';
  return `${upSign}${u}${unitTag}/${loSign}${l}${unitTag}`;
}

const stretchedMeasurements = new WeakMap<DimensionEntity, number>();
const paperDimCache = new WeakMap<readonly CadEntity[], { refs: Set<CadEntity>; ids: Set<string> }>();
const modelDimRefCache = new WeakMap<readonly CadEntity[], Set<CadEntity>>();

/**
 * True when `dim` belongs to a layout's `paperEntities` (paper space) rather than model space.
 * Cached per entity array so hot render/hit-test loops stay O(1) with zero allocations.
 */
export function isPaperSpaceDimension(dim: DimensionEntity, doc: CadDocument): boolean {
  if (dim.blockPaperSpace !== undefined) return dim.blockPaperSpace;
  const layouts = doc.layouts;
  if (!layouts?.length) return false;
  let idCandidate = false;
  for (let i = 0; i < layouts.length; i++) {
    const pe = layouts[i].paperEntities;
    if (!pe?.length) continue;
    let entry = paperDimCache.get(pe);
    if (!entry) {
      const refs = new Set<CadEntity>();
      const ids = new Set<string>();
      for (let j = 0; j < pe.length; j++) {
        const item = pe[j];
        if (item.type === 'dimension') {
          refs.add(item);
          if (item.id) ids.add(item.id);
        }
      }
      entry = { refs, ids };
      paperDimCache.set(pe, entry);
    }
    if (entry.refs.has(dim)) return true;
    if (dim.id && entry.ids.has(dim.id)) idCandidate = true;
  }
  if (!idCandidate) return false;
  let modelRefs = modelDimRefCache.get(doc.entities);
  if (!modelRefs) {
    modelRefs = new Set<CadEntity>();
    for (let i = 0; i < doc.entities.length; i++) {
      if (doc.entities[i].type === 'dimension') modelRefs.add(doc.entities[i]);
    }
    modelDimRefCache.set(doc.entities, modelRefs);
  }
  return !modelRefs.has(dim);
}

/**
 * Effective linear measurement scale factor for `DIMLFAC`: positive factors scale both spaces;
 * negative factors apply `|DIMLFAC|` in paper space only and count as `1` in model space (CAD convention).
 */
export function effectiveLinearFactor(linearFactor: number | undefined, inPaperSpace: boolean): number {
  if (linearFactor === undefined || !Number.isFinite(linearFactor) || Math.abs(linearFactor) <= 1e-9) return 1;
  if (linearFactor < 0) return inPaperSpace ? Math.abs(linearFactor) : 1;
  return linearFactor;
}

// A shared block has one set of dimension graphics for all its references. The stored actual
// measurement (DXF 42 / DWG act_measurement) distinguishes a paper-derived dimension from
// a model one. Never infer paper space from an INSERT, a text override or a stale measurement.
export function restoreBlockDimensionSpace(dim: DimensionEntity, doc: CadDocument, stored: number): void {
  if (!(stored > 0) || !Number.isFinite(stored) || dim.dimType === 'angular') return;
  const factor = resolveDimStyle(dim, doc).linearFactor;
  if (factor == null || factor >= 0) return;
  const raw = computeDimensionGeometry(dim, doc, false, false).value;
  const paper = raw * effectiveLinearFactor(factor, true);
  const tolerance = 1e-8 * Math.max(stored, raw, paper);
  if (Math.abs(stored - paper) <= tolerance && Math.abs(stored - raw) > tolerance) dim.blockPaperSpace = true;
}

export function blockDimensionMeasurement(dim: DimensionEntity, doc: CadDocument, raw: number): number {
  if (!dim.blockPaperSpace || dim.dimType === 'angular') return raw;
  const factor = resolveDimStyle(dim, doc).linearFactor;
  return factor != null && factor < 0 ? raw * effectiveLinearFactor(factor, true) : raw;
}

function formatDimMeasurement(val: number, ds: DimStyle, dim: DimensionEntity, prefix: string, inPaperSpace: boolean): string {
  if ((ds.linearFactor ?? 1) < 0 && dim.blockPaperSpace !== undefined) {
    val = stretchedMeasurements.get(dim) ?? val / blockInsertionScale(dim);
  }
  const prec = ds.precision;
  const lfac = effectiveLinearFactor(ds.linearFactor, inPaperSpace);
  let scaled = val * lfac;
  if (ds.roundOff && ds.roundOff > 1e-9) {
    scaled = Math.round(scaled / ds.roundOff) * ds.roundOff;
  }
  const hasDimPost = ds.dimPost !== undefined;
  const post = hasDimPost ? splitDimPost(ds.dimPost!) : undefined;
  const suffix = hasDimPost ? '' : ds.unitSuffix ? ` ${ds.unitSuffix}` : '';
  // Tolerances follow the value's unit format; alternate units are always decimal.
  const sep = (ds.unitFormat ?? 2) === 2 || ds.unitFormat === 6 ? ds.decimalSeparator : undefined;
  let main = `${prefix}${formatNumberWithDimStyle(scaled, ds, prec)}${suffix}`;
  const rawUp = ds.toleranceUpper ?? 0;
  const rawLo = ds.toleranceLower ?? 0;
  const upper = Math.abs(rawUp);
  if (ds.toleranceMode === 'symmetrical' && ds.toleranceUpper != null) {
    const [bound] = formatDimensionTolerances(prec, [upper], sep, ds.tolerancePrecision);
    main += ` ±${bound}`;
  } else if (ds.toleranceMode === 'deviation' && (ds.toleranceUpper != null || ds.toleranceLower != null)) {
    main += ` ${formatDeviationPair(rawUp, rawLo, prec, sep, ds.tolerancePrecision)}`;
  } else if (ds.toleranceMode === 'limits' && (ds.toleranceUpper != null || ds.toleranceLower != null)) {
    let hi: string;
    let lo: string;
    if (ds.tolerancePrecision !== undefined) {
      const digits = Math.max(0, Math.min(8, Math.round(ds.tolerancePrecision)));
      hi = withDimDecimalSeparator((scaled + rawUp).toFixed(digits), sep);
      lo = withDimDecimalSeparator((scaled - rawLo).toFixed(digits), sep);
    } else {
      const toleranceDigits = dimensionTolerancePrecision(prec, [Math.abs(rawUp), Math.abs(rawLo)]);
      const nominalDigits = Math.max(2, toleranceDigits);
      // Both limits use the same rounded measurement to preserve the width of the tolerance interval.
      const nominal = Number(scaled.toFixed(nominalDigits));
      const digits = preservesTolerance(nominal, toleranceDigits) ? toleranceDigits : nominalDigits;
      hi = withDimDecimalSeparator((nominal + rawUp).toFixed(digits), sep);
      lo = withDimDecimalSeparator((nominal - rawLo).toFixed(digits), sep);
    }
    // Engineering and architectural limits are decimal inches at DIMTDEC
    // precision. Formatting as feet and fractions could collapse the two limits.
    if (ds.unitFormat === 3 || ds.unitFormat === 4) {
      // The lower limit already gets any explicit unit from the suffix below.
      // Repeat only that unit on the upper limit, leaving notes and prefixes alone.
      const after = post?.suffix || suffix || dim.textOverride?.split('<>')[1] || '';
      const unit = /^\s*(?:["″]|in(?:ch(?:es)?)?\b\.?)/i.exec(after)?.[0];
      hi += unit ?? '"';
      if (!unit) lo += '"';
    }
    main = `${prefix}${hi}/${lo}${suffix}`;
  }
  if (post) {
    main = `${post.prefix}${main}${post.suffix}`;
  }
  if (ds.altUnits) {
    const factor = ds.altScale || (1 / 25.4);
    const altPrec = ds.altPrecision !== undefined ? Math.max(0, Math.min(8, Math.round(ds.altPrecision))) : Math.max(prec, 2);
    const altNum = withDimDecimalSeparator((scaled * factor).toFixed(altPrec), ds.decimalSeparator);
    let altBody: string;
    if (ds.altPost !== undefined) {
      const idx = ds.altPost.indexOf('[]');
      if (!ds.altPost) altBody = altNum;
      else if (idx >= 0) altBody = `${ds.altPost.slice(0, idx)}${altNum}${ds.altPost.slice(idx + 2)}`;
      else if (/^<>\s+\S/.test(ds.altPost)) altBody = `${altNum} ${ds.altPost.slice(2).trim()}`;
      else altBody = `${altNum}${ds.altPost}`;
    } else {
      const altSuffix = ds.altSuffix ? ` ${ds.altSuffix}` : '';
      altBody = `${altNum}${altSuffix}`;
    }
    main += ` [${altBody}]`;
  }
  return main;
}

function applyAngZeroSuppression(s: string, prec: number, azin: number): string {
  let out = s;
  if (prec > 0 && (azin & 2) !== 0) {
    out = out.replace(/(\.\d*?[1-9])0+$/, '$1').replace(/\.0+$/, '');
  }
  if ((azin & 1) !== 0) {
    out = out.replace(/^(-?)0\./, '$1.');
  }
  return out;
}

function formatDisplayedAngleValue(displayVal: number, ds: DimStyle, prec: number): string {
  const aunit = ds.angularUnitFormat ?? 0;
  const azin = ds.angularZeroSuppression ?? 0;
  if (aunit === 1) {
    const sign = displayVal < 0 ? '-' : '';
    const absDeg = Math.abs(displayVal);
    if (prec <= 0) return `${sign}${Math.round(absDeg + 1e-7)}°`;
    if (prec <= 2) {
      const totalMin = Math.round(absDeg * 60 + 1e-6);
      const d = Math.floor(totalMin / 60);
      const m = totalMin - d * 60;
      return `${sign}${d}°${m}'`;
    }
    if (prec <= 4) {
      const totalSec = Math.round(absDeg * 3600 + 1e-5);
      const d = Math.floor(totalSec / 3600);
      const rem = totalSec - d * 3600;
      const m = Math.floor(rem / 60);
      const s = rem - m * 60;
      return `${sign}${d}°${m}'${s}"`;
    }
    const secDec = Math.min(4, prec - 4);
    const scale = Math.pow(10, secDec);
    const totalScaled = Math.round(absDeg * 3600 * scale + 1e-5);
    const d = Math.floor(totalScaled / (3600 * scale));
    const rem1 = totalScaled - d * 3600 * scale;
    const m = Math.floor(rem1 / (60 * scale));
    const sec = (rem1 - m * 60 * scale) / scale;
    // AutoCAD keeps a period for decimal seconds in DMS (checked in AutoCAD LT 2027).
    const secStr = applyAngZeroSuppression(sec.toFixed(secDec), secDec, azin & 2);
    return `${sign}${d}°${m}'${secStr}"`;
  }
  const unitTag = aunit === 2 ? 'g' : aunit === 3 ? 'r' : '°';
  return `${withDimDecimalSeparator(applyAngZeroSuppression(displayVal.toFixed(prec), prec, azin), ds.decimalSeparator)}${unitTag}`;
}

function formatAngularMeasurement(deg: number, ds: DimStyle): string {
  const aunit = ds.angularUnitFormat ?? 0;
  const adec =
    ds.angularPrecision === undefined
      ? Math.min(ds.precision, 2)
      : ds.angularPrecision < 0
        ? Math.max(0, Math.min(8, ds.precision))
        : Math.max(0, Math.min(8, Math.round(ds.angularPrecision)));
  // Facit (AutoCAD LT 2027): angular DIMTP/DIMTM are in the displayed angular unit (degrees for deg/DMS, gon for gon,
  // radians for rad) and all three tolerance modes use DIMADEC and DIMAZIN (never DIMTDEC or DIMTZIN).
  const displayVal = aunit === 2 ? deg * (10 / 9) : aunit === 3 ? deg / RAD2DEG : deg;
  let main = formatDisplayedAngleValue(displayVal, ds, adec);
  const rawUp = ds.toleranceUpper ?? 0;
  const rawLo = ds.toleranceLower ?? 0;
  if (ds.toleranceMode === 'symmetrical' && ds.toleranceUpper != null) {
    main += ` ±${formatDisplayedAngleValue(Math.abs(rawUp), ds, adec)}`;
  } else if (ds.toleranceMode === 'deviation' && (ds.toleranceUpper != null || ds.toleranceLower != null)) {
    const upSign = rawUp > 1e-12 ? '+' : rawUp < -1e-12 ? '-' : '';
    const loSign = rawLo > 1e-12 ? '-' : rawLo < -1e-12 ? '+' : '';
    main += ` ${upSign}${formatDisplayedAngleValue(Math.abs(rawUp), ds, adec)}/${loSign}${formatDisplayedAngleValue(Math.abs(rawLo), ds, adec)}`;
  } else if (ds.toleranceMode === 'limits' && (ds.toleranceUpper != null || ds.toleranceLower != null)) {
    main = `${formatDisplayedAngleValue(displayVal + rawUp, ds, adec)}/${formatDisplayedAngleValue(displayVal - rawLo, ds, adec)}`;
  }
  if (ds.dimPost !== undefined) {
    const post = splitDimPost(ds.dimPost);
    main = `${post.prefix}${main}${post.suffix}`;
  }
  return main;
}

/** Resolve effective measurement axis angle (radians) for a linear dimension. */
export function effectiveLinearRotation(dim: DimensionEntity): number {
  if (typeof dim.rotation === 'number' && Number.isFinite(dim.rotation)) {
    return normalizeAngle(dim.rotation);
  }
  const dirMode = dim.linearDir ?? 'auto';
  if (dirMode === 'horizontal') return 0;
  if (dirMode === 'vertical') return Math.PI * 0.5;
  const dx = Math.abs(dim.p2.x - dim.p1.x);
  const dy = Math.abs(dim.p2.y - dim.p1.y);
  const mid = midpoint(dim.p1, dim.p2);
  const tx = Math.abs(dim.textPos.x - mid.x);
  const ty = Math.abs(dim.textPos.y - mid.y);
  if (dx < 1e-4) return Math.PI * 0.5;
  if (dy < 1e-4) return 0;
  return ty >= tx ? 0 : Math.PI * 0.5;
}

/**
 * Measurement axis of a new linear dimension (maal-ucs-og-stabling-01). AutoCAD measures DIMLINEAR along the X or Y
 * axis of the current UCS: the side the dimension line is placed on picks the axis, as without a UCS, and H / V /
 * Rotated fix the axis or give the angle from the UCS X axis. Without a rotated UCS and without a choice the dimension
 * keeps the automatic direction it always had, so nothing changes in drawings without one.
 */
export function newLinearDimensionAxis(
  p1: Point2D,
  p2: Point2D,
  textPos: Point2D,
  ucsRotation = 0,
  choice?: { axis: 'H' | 'V' } | { angle: number },
): Pick<DimensionEntity, 'linearDir' | 'rotation'> {
  const base = normalizeAngle(Number.isFinite(ucsRotation) ? ucsRotation : 0);
  let rot: number;
  if (choice && 'angle' in choice) rot = base + choice.angle;
  else if (choice) rot = choice.axis === 'H' ? base : base + Math.PI * 0.5;
  else if (Math.min(base, TWO_PI - base) <= 1e-12) return { linearDir: 'auto' };
  else {
    const c = Math.cos(base);
    const s = Math.sin(base);
    const along = (p: Point2D) => p.x * c + p.y * s;
    const across = (p: Point2D) => -p.x * s + p.y * c;
    const dx = Math.abs(along(p2) - along(p1));
    const dy = Math.abs(across(p2) - across(p1));
    const mid = midpoint(p1, p2);
    const tx = Math.abs(along(textPos) - along(mid));
    const ty = Math.abs(across(textPos) - across(mid));
    // The same rule as effectiveLinearRotation, in the UCS
    const vertical = dx < 1e-4 ? true : dy < 1e-4 ? false : tx > ty;
    rot = base + (vertical ? Math.PI * 0.5 : 0);
  }
  rot = normalizeAngle(rot);
  const modPi = rot % Math.PI;
  const linearDir =
    Math.abs(modPi) < 1e-4 || Math.abs(modPi - Math.PI) < 1e-4
      ? 'horizontal'
      : Math.abs(modPi - Math.PI * 0.5) < 1e-4
        ? 'vertical'
        : 'auto';
  return { linearDir, rotation: rot };
}

/**
 * Distance between stacked baseline dimensions: DIMDLI × the dimension's whole scale (DIMSCALE), as in AutoCAD.
 * Without DIMDLI (older drawings, or 0) the step keeps the 2.4 text heights Desk2D always used, but never less than
 * what keeps the text (0.35 h above its line, about 1.05 h tall) and the arrows (2 × 0.28 × size wide) off the next one.
 */
export function baselineDimensionSpacing(dim: DimensionEntity | undefined, doc: CadDocument): number {
  const ds = dim ? resolveDimStyle(dim, doc) : doc.dimStyle;
  return effectiveDimLineIncrement(ds) * (dim?.dimScale ?? ds.scale ?? 1);
}

/** DIMDLI of a style before DIMSCALE: its own value, or the spacing Desk2D uses without one (see above). */
export function effectiveDimLineIncrement(ds: DimStyle): number {
  const dli = ds.lineIncrement;
  if (typeof dli === 'number' && Number.isFinite(dli) && dli > 0) return dli;
  return Math.max(ds.textHeight * 2.4, ds.textHeight * 1.6 + ds.arrowSize * 0.8);
}

/**
 * AutoCAD ordinate rule: the value is the distance of the feature point (p1) from the dimension's own origin,
 * along the X or Y axis of the UCS the dimension was made in, without a sign. Without an explicit axis, a leader
 * that runs mostly along the local X axis makes a Y ordinate (as DIMORDINATE does).
 */
export function ordinateMeasurement(dim: DimensionEntity): { isY: boolean; value: number } {
  const o = dim.ordinateOrigin;
  const r = dim.ordinateRotation ?? 0;
  const c = Math.cos(r);
  const s = Math.sin(r);
  const dx = dim.p1.x - (o?.x ?? 0);
  const dy = dim.p1.y - (o?.y ?? 0);
  let isY: boolean;
  if (dim.ordinateAxis) isY = dim.ordinateAxis === 'y';
  else {
    const tx = dim.textPos.x - dim.p1.x;
    const ty = dim.textPos.y - dim.p1.y;
    isY = Math.abs(tx * c + ty * s) > Math.abs(-tx * s + ty * c);
  }
  return { isY, value: Math.abs(isY ? -dx * s + dy * c : dx * c + dy * s) };
}

/**
 * Moves an ordinate dimension's origin and axes with the dimension (AutoCAD transforms every definition point,
 * so move, copy, rotate and mirror keep the value and scale scales it). No-op for other dimension types.
 */
function transformOrdinateFrame(e: DimensionEntity, pt: (p: Point2D) => Point2D, axis?: (angle: number) => number): void {
  if (e.dimType !== 'ordinate') return;
  const nextOrigin = pt(e.ordinateOrigin ?? { x: 0, y: 0 });
  if (e.ordinateOrigin || nextOrigin.x !== 0 || nextOrigin.y !== 0) e.ordinateOrigin = nextOrigin;
  if (!axis) return;
  const next = normalizeAngle(axis(e.ordinateRotation ?? 0));
  if (Math.abs(next) > 1e-12 && Math.abs(next - Math.PI * 2) > 1e-12) e.ordinateRotation = next;
  else delete e.ordinateRotation;
}

/** Substitute AutoCAD `<>` measured-value placeholders in a dimension text override (e.g. `<> TYP` -> `100.00 TYP`). */
function resolveDimLabel(override: string | undefined, computed: string): string {
  const trimmed = override?.trim();
  if (!trimmed || trimmed === '<>') return computed;
  if (trimmed.includes('<>')) return trimmed.replace(/<>/g, computed);
  return trimmed;
}

/**
 * A moved value of an angle or arc length dimension (horizontal lettering), as AutoCAD LT 2027 draws it: DIMTMOVE 0
 * the arc runs through the value's point (its radius comes from textPos) and the value stands beside it there, 1 a
 * leader from the middle of the arc and a short landing (one arrow long) to the value centred on the point, 2 the
 * value centred on the point. `out` is how far an unmoved value stands outside its arc, in text heights.
 */
function movedArcDimensionText(dim: DimensionEntity, ds: DimStyle, sc: number, label: string, arcMid: Point2D, out: number):
  Pick<ComputedDimension, 'textPoint' | 'extraLines'> | undefined {
  const p = dim.userTextPos;
  if (!p) return undefined;
  const h = ds.textHeight * sc;
  const move = ds.textMove ?? 0;
  const baseline = { x: p.x, y: p.y - h * (DIM_TEXT_MIDDLE - 0.35) };
  if (move === 0) return { textPoint: polarPoint(dim.p1, dist(dim.p1, arcMid) + h * out, angleBetweenPoints(dim.p1, p)) };
  if (move === 2) return { textPoint: baseline };
  const side = p.x >= arcMid.x ? 1 : -1;
  const end = { x: p.x - side * (dimensionLabelWidth(label, ds, sc) / 2 + h * DIM_TEXT_GAP), y: p.y };
  const start = { x: end.x - side * ds.arrowSize * sc, y: p.y };
  return { textPoint: baseline, extraLines: [[arcMid, start], [start, end]] };
}

let solvingDimensionNeighbors = false;
const neighborResolverHelpers: NeighborResolverHelpers = {
  resolveDimStyle,
  computeBase: (d, doc) => computeDimensionGeometry(d, doc, false),
  computeTextPos: (g, textHeight) => computeDimensionTextPos(g as ComputedDimension, textHeight),
  wrapLabel: wrapDimLabel,
  labelWidth: dimensionLabelWidth,
};

export function computeDimensionGeometry(
  dim: DimensionEntity,
  doc: CadDocument,
  showRadialLeader = false,
  inPaperSpace?: boolean,
): ComputedDimension {
  const ds = resolveDimStyle(dim, doc);
  const negative = (ds.linearFactor ?? 1) < 0;
  const isPaper = negative && (inPaperSpace ?? isPaperSpaceDimension(dim, doc));
  const sc = dim.dimScale ?? ds.scale ?? 1;
  const extOff = ds.extOffset * sc;
  const extExt = ds.extExtend * sc;

  if (dim.dimType === 'linear' || dim.dimType === 'aligned') {
    let dStart: Point2D;
    let dEnd: Point2D;
    let val: number;
    let ang: number;

    if (dim.dimType === 'aligned') {
      const u = unitDir(dim.p1, dim.p2);
      const n = { x: -u.y, y: u.x };
      const offset = (dim.textPos.x - dim.p1.x) * n.x + (dim.textPos.y - dim.p1.y) * n.y;
      dStart = { x: dim.p1.x + n.x * offset, y: dim.p1.y + n.y * offset };
      dEnd = { x: dim.p2.x + n.x * offset, y: dim.p2.y + n.y * offset };
      val = dist(dim.p1, dim.p2);
      ang = angleBetweenPoints(dStart, dEnd);
    } else {
      const rot = effectiveLinearRotation(dim);
      const ux = Math.cos(rot);
      const uy = Math.sin(rot);
      const nx = -uy;
      const ny = ux;
      const tOff = dim.textPos.x * nx + dim.textPos.y * ny;
      const p1Off = dim.p1.x * nx + dim.p1.y * ny;
      const p2Off = dim.p2.x * nx + dim.p2.y * ny;
      dStart = { x: dim.p1.x + nx * (tOff - p1Off), y: dim.p1.y + ny * (tOff - p1Off) };
      dEnd = { x: dim.p2.x + nx * (tOff - p2Off), y: dim.p2.y + ny * (tOff - p2Off) };
      val = Math.abs((dim.p2.x - dim.p1.x) * ux + (dim.p2.y - dim.p1.y) * uy);
      ang = rot;
    }

    // Intersect each extension ray with the original dimension line. Each end has its
    // own perpendicular offset (the measured points need not have the same height).
    if (dim.extensionAngle !== undefined && Math.abs(Math.sin(dim.extensionAngle)) > 1e-8) {
      const ux = Math.cos(ang), uy = Math.sin(ang);
      const slope = 1 / Math.tan(dim.extensionAngle);
      const skew = (anchor: Point2D, foot: Point2D): Point2D => {
        const shift = ((foot.y - anchor.y) * ux - (foot.x - anchor.x) * uy) * slope;
        return { x: foot.x + shift * ux, y: foot.y + shift * uy };
      };
      dStart = skew(dim.p1, dStart);
      dEnd = skew(dim.p2, dEnd);
    }

    // Keep text upright
    let textAngle = normalizeAngle(ang);
    if (textAngle > Math.PI * 0.5 + 0.01 && textAngle <= Math.PI * 1.5 + 0.01) {
      textAngle = normalizeAngle(textAngle + Math.PI);
    }

    const dirExt1 = unitDir(dim.p1, dStart);
    const dirExt2 = unitDir(dim.p2, dEnd);
    const dist1 = dist(dim.p1, dStart);
    const dist2 = dist(dim.p2, dEnd);

    const ext1Start = dist1 > extOff ? { x: dim.p1.x + dirExt1.x * extOff, y: dim.p1.y + dirExt1.y * extOff } : dim.p1;
    const ext1End = { x: dStart.x + dirExt1.x * extExt, y: dStart.y + dirExt1.y * extExt };
    const ext2Start = dist2 > extOff ? { x: dim.p2.x + dirExt2.x * extOff, y: dim.p2.y + dirExt2.y * extOff } : dim.p2;
    const ext2End = { x: dEnd.x + dirExt2.x * extExt, y: dEnd.y + dirExt2.y * extExt };

    const label = resolveDimLabel(dim.textOverride, formatDimMeasurement(val, ds, dim, '', isPaper));
    const cachedLayout = !solvingDimensionNeighbors ? peekCachedStraightDimensionNeighborLayout(dim, doc) : undefined;
    let layout: Pick<ComputedDimension, 'textPoint' | 'extraLines' | 'arrowsOutside' | 'dimLineHidden'>;
    if (cachedLayout) {
      layout = cachedLayout;
    } else {
      const { textOutside, ...baseLayout } = straightDimensionLayout(dim, ds, sc, dStart, dEnd, textAngle, label);
      layout = baseLayout;
      if (cachedLayout === undefined && !solvingDimensionNeighbors && textOutside && !dim.userTextPos) {
        solvingDimensionNeighbors = true;
        try {
          layout = resolveStraightDimensionNeighborLayout(dim, doc, neighborResolverHelpers) ?? baseLayout;
        } finally {
          solvingDimensionNeighbors = false;
        }
      }
    }

    return {
      value: val,
      label,
      dimLineStart: dStart,
      dimLineEnd: dEnd,
      ext1Start,
      ext1End,
      ext2Start,
      ext2End,
      textAngle,
      ...layout,
    };
  }

  if (dim.dimType === 'radius' || dim.dimType === 'diameter' || dim.dimType === 'jogged') {
    const r = dist(dim.p1, dim.p2);
    // Text at the center (as in many DXF diameters) gives no direction: use the stored rim point. Otherwise the
    // round-off of a save decides the side, and the dimension flips to the opposite rim on the next save.
    const centered = dist(dim.p1, dim.textPos) <= Math.max(r, 1) * 1e-6;
    const ang = angleBetweenPoints(dim.p1, centered ? dim.p2 : dim.textPos);
    const rim1 = dim.dimType === 'jogged' ? dim.p2 : polarPoint(dim.p1, r, ang);
    const rim2 = polarPoint(dim.p1, r, ang + Math.PI);
    const val = dim.dimType === 'diameter' ? r * 2 : r;
    const prefix = dim.dimType === 'diameter' ? 'Ø' : 'R';
    const label = resolveDimLabel(dim.textOverride, formatDimMeasurement(val, ds, dim, prefix, isPaper));
    const dStart = dim.dimType === 'diameter' ? rim2 : dim.dimType === 'jogged' && dim.jogPoint ? dim.jogPoint : dim.p1;
    const dEnd = rim1;
    const textOutside = dim.dimType !== 'jogged' && dist(dim.p1, dim.textPos) > r;
    // The label sits above textPos. A downward leader must stop above the
    // lettering, otherwise it runs through its own diameter value.
    let leaderEnd: Point2D | undefined;
    // Manual radial and diametric annotations also need a visible path from
    // the arrow to an external label. No change to measured points or file flags.
    if ((showRadialLeader || dim.diameterLeader) && textOutside) {
      const h = ds.textHeight * sc;
      const rows = wrapDimLabel(label, (ds.multilineWrapWidth || 0) * sc, h);
      // Capitals reach 0.35 + 1.0 h above textPos; rows stack upward at the multiline pitch.
      const verticalGap = (Math.sin(ang) < 0 ? 1.85 : 0.1) + (rows.length - 1) * TEXT_LINE_PITCH;
      const sideGap = rows.reduce((longest, row) => Math.max(longest, row.length), 1) * 0.45 + 0.25;
      const gap = h * Math.min(verticalGap / Math.abs(Math.sin(ang)), sideGap / Math.abs(Math.cos(ang)));
      if (dist(dEnd, dim.textPos) > gap) leaderEnd = polarPoint(dim.textPos, gap, ang + Math.PI);
    }
    const jogPath = dim.dimType === 'jogged' && dim.jogPoint ? computeJoggedRadiusPath(dim, ds.arrowSize * sc) : undefined;
    const arcExtensions = dim.dimType === 'jogged' ? undefined : radialArcExtensions(dim, ds, sc, r, [
      { angle: ang, off: ds.suppressExt1 },
      ...(dim.dimType === 'diameter' ? [{ angle: ang + Math.PI, off: ds.suppressExt2 }] : []),
    ]);
    // When DIMJOGGED text is placed outside the rim, beyond the override center, or off to the side,
    // connect it cleanly to the jogged path and stop at the outer edge of the label clearance box.
    let jogLeaderStart: Point2D | undefined;
    let jogLeaderEnd: Point2D | undefined;
    if (showRadialLeader && dim.dimType === 'jogged' && jogPath && jogPath.length >= 2 && dim.jogPoint && r > 1e-6) {
      const box = valueClearanceBox(label, dim.textPos, ds, sc);
      const th = ds.textHeight * sc;
      let intersectsBox = false;
      let nearestPt = jogPath[0];
      let nearestDist = Infinity;
      for (let i = 1; i < jogPath.length; i++) {
        if (segmentIntersectsRect(jogPath[i - 1], jogPath[i], box.minX, box.minY, box.maxX, box.maxY)) {
          intersectsBox = true;
          break;
        }
        const proj = closestPointOnSegment(box.center, jogPath[i - 1], jogPath[i]);
        if (proj.dist < nearestDist) {
          nearestDist = proj.dist;
          nearestPt = proj.point;
        }
      }
      if (!intersectsBox) {
        const u = unitDir(dim.p1, dim.p2);
        const alongText = (dim.textPos.x - dim.p1.x) * u.x + (dim.textPos.y - dim.p1.y) * u.y;
        const alongJog = (dim.jogPoint.x - dim.p1.x) * u.x + (dim.jogPoint.y - dim.p1.y) * u.y;
        const loAlong = Math.min(r, alongJog);
        const hiAlong = Math.max(r, alongJog);
        const anchor =
          alongText > hiAlong
            ? (r >= alongJog ? jogPath[0] : jogPath[jogPath.length - 1])
            : alongText < loAlong
              ? (r <= alongJog ? jogPath[0] : jogPath[jogPath.length - 1])
              : nearestPt;
        const [inside] = clipSegmentToPolygons(anchor, box.center, [box.poly]);
        const endPt = inside ? inside.p1 : undefined;
        // Connect whenever detached outside the clearance box by at least 0.35 × textHeight (or beyond either end).
        const farEnough = endPt && (dist(anchor, endPt) > th * 0.35 || alongText > hiAlong || alongText < loAlong);
        if (farEnough && dist(anchor, endPt) > 1e-4) {
          jogLeaderStart = anchor;
          jogLeaderEnd = endPt;
        }
      }
    }
    // A line that would run through the value, for instance after STRETCH moved the arc under a value that stayed
    // where it was, breaks around it with DIMGAP (maal-hjaelpebue-02 F1). The arrows, the value and its place stay;
    // a value clear of its lines gets exactly the strokes it always had. A jogged path breaks in joggedDimensionSegments.
    let lineBreak: Pick<ComputedDimension, 'dimLineHidden' | 'extraLines'> = {};
    let leader = leaderEnd ? { ext1Start: dEnd, ext1End: leaderEnd } : undefined;
    if (!jogPath && r > 1e-9) {
      const { poly } = valueClearanceBox(label, dim.textPos, ds, sc);
      const linePieces = piecesOutsideValue(dStart, dEnd, poly);
      const leaderPieces = leaderEnd ? piecesOutsideValue(dEnd, leaderEnd, poly) : null;
      const extra: Array<[Point2D, Point2D]> = [...(linePieces ?? [])];
      if (leaderPieces) {
        const fromArrow = leaderPieces[0] && dist(leaderPieces[0][0], dEnd) <= 1e-9 ? leaderPieces[0] : undefined;
        leader = fromArrow ? { ext1Start: fromArrow[0], ext1End: fromArrow[1] } : undefined;
        extra.push(...leaderPieces.filter((piece) => piece !== fromArrow));
      }
      if (linePieces || extra.length) lineBreak = { ...(linePieces ? { dimLineHidden: true } : {}), ...(extra.length ? { extraLines: extra } : {}) };
    }
    return {
      value: val,
      label,
      dimLineStart: dStart,
      dimLineEnd: dEnd,
      textPoint: dim.textPos,
      textAngle: 0,
      ...lineBreak,
      ...(jogLeaderStart && jogLeaderEnd
        ? { ext1Start: jogLeaderStart, ext1End: jogLeaderEnd }
        : leader ?? {}),
      ...(jogPath ? { jogPath } : {}),
      ...(arcExtensions ? { arcExtensions } : {}),
    };
  }

  if (dim.dimType === 'angular' && dim.p3) {
    const a1 = normalizeAngle(angleBetweenPoints(dim.p1, dim.p2));
    const a2 = normalizeAngle(angleBetweenPoints(dim.p1, dim.p3));
    const rawR = dist(dim.p1, dim.textPos);
    let startAngle = a1;
    let endAngle = a2;
    let sweep = arcSweepCCW(a1, a2);
    if (rawR > 1e-6) {
      // Pick the sector (minor or reflex > 180°, e.g. 270°) strictly containing dim.textPos;
      // if dim.textPos lies right on either ray boundary, default to the minor (<= 180°) sector!
      const aT = normalizeAngle(angleBetweenPoints(dim.p1, dim.textPos));
      const rel = normalizeAngle(aT - a1);
      const onRayBoundary =
        rel < 1e-4 || Math.abs(rel - Math.PI * 2) < 1e-4 || Math.abs(rel - sweep) < 1e-4;
      if (onRayBoundary) {
        if (sweep > Math.PI) {
          startAngle = a2;
          endAngle = a1;
          sweep = arcSweepCCW(a2, a1);
        }
      } else if (rel > sweep) {
        startAngle = a2;
        endAngle = a1;
        sweep = arcSweepCCW(a2, a1);
      }
    } else if (sweep > Math.PI) {
      startAngle = a2;
      endAngle = a1;
      sweep = arcSweepCCW(a2, a1);
    }
    const radius = Math.max(1e-3, rawR);
    const midA = startAngle + sweep * 0.5;
    const deg = sweep * RAD2DEG;
    const label = resolveDimLabel(dim.textOverride, formatAngularMeasurement(deg, ds));
    const moved = movedArcDimensionText(dim, ds, sc, label, polarPoint(dim.p1, radius, midA), 0.7);
    return {
      value: deg,
      label,
      dimLineStart: polarPoint(dim.p1, radius, startAngle),
      dimLineEnd: polarPoint(dim.p1, radius, endAngle),
      ext1Start: dim.p1,
      ext1End: polarPoint(dim.p1, radius + extExt, startAngle),
      ext2Start: dim.p1,
      ext2End: polarPoint(dim.p1, radius + extExt, endAngle),
      textPoint: moved?.textPoint ?? polarPoint(dim.p1, radius + ds.textHeight * sc * 0.7, midA),
      textAngle: 0,
      arc: { center: dim.p1, radius, startAngle, endAngle },
      ...(moved?.extraLines ? { extraLines: moved.extraLines } : {}),
    };
  }

  if (dim.dimType === 'arcLength' && dim.p3) {
    // p1 = arc center, p2 = arc start point, p3 = arc end point
    const r = dist(dim.p1, dim.p2);
    const a1 = normalizeAngle(angleBetweenPoints(dim.p1, dim.p2));
    const a2 = normalizeAngle(angleBetweenPoints(dim.p1, dim.p3));
    const sweep = arcSweepCCW(a1, a2);
    const len = r * sweep;
    const dimR = Math.max(r + extOff, dist(dim.p1, dim.textPos));
    const midA = a1 + sweep * 0.5;
    const label = resolveDimLabel(dim.textOverride, formatDimMeasurement(len, ds, dim, '⌒', isPaper));
    const th = ds.textHeight * sc;
    const wrapW = ds.multilineWrapWidth && ds.multilineWrapWidth > 0 ? ds.multilineWrapWidth * sc : undefined;
    const rows = wrapDimLabel(label, wrapW, th);
    const halfW = Math.max(th * 0.5, ...rows.map((row) => estimateTextWidth(row, th) * 0.5));
    const asc = (Math.max(1, rows.length) - 1) * th * TEXT_LINE_PITCH + th * TEXT_ASCENT;
    const desc = th * TEXT_DESCENT;
    const pad = th * 0.35;
    // Convex support offset of the horizontal label box along outward radial unit vector at midA:
    // equals 0.65 * th on top arcs (midA = 90°) and pushes side/bottom labels strictly clear of dimR.
    const radialOffset = Math.max(
      th * 0.65,
      halfW * 1.15 * Math.abs(Math.cos(midA)) + (Math.sin(midA) >= 0 ? desc : asc) * Math.abs(Math.sin(midA)) + pad,
    );
    const moved = movedArcDimensionText(dim, ds, sc, label, polarPoint(dim.p1, dimR, midA), 0.65);
    return {
      value: len,
      label,
      dimLineStart: polarPoint(dim.p1, dimR, a1),
      dimLineEnd: polarPoint(dim.p1, dimR, a2),
      ext1Start: dim.p2,
      ext1End: polarPoint(dim.p1, dimR + extExt, a1),
      ext2Start: dim.p3,
      ext2End: polarPoint(dim.p1, dimR + extExt, a2),
      textPoint: moved?.textPoint ?? polarPoint(dim.p1, dimR + radialOffset, midA),
      textAngle: 0,
      arc: { center: dim.p1, radius: dimR, startAngle: a1, endAngle: a2 },
      ...(moved?.extraLines ? { extraLines: moved.extraLines } : {}),
    };
  }

  // Ordinate: distance from the dimension's own origin along its UCS axes (explicit `ordinateAxis` = DXF group 70 bit 64).
  // Received DXF/DWG ordinates (`ordinatePlain`) show the bare value as in AutoCAD; new Desk2D ordinates keep `X=`/`Y=`.
  const { isY, value: val } = ordinateMeasurement(dim);
  const label = resolveDimLabel(dim.textOverride, formatDimMeasurement(val, ds, dim, dim.ordinatePlain ? '' : isY ? 'Y=' : 'X=', isPaper));
  return {
    value: val,
    label,
    dimLineStart: dim.p1,
    dimLineEnd: dim.textPos,
    textPoint: dim.textPos,
    textAngle: 0,
  };
}

/**
 * Compute all dimension arrowhead tips, directions, and filled triangle loops — including tangent arrowheads
 * for angular & arcLength dimensions and single rim-only arrow for radius/jogged dimensions.
 */
export function computeDimensionArrowheads(
  dim: DimensionEntity,
  g: ComputedDimension,
  arrSize: number,
): Array<{ tip: Point2D; dirAngle: number; triangle: [Point2D, Point2D, Point2D] }> {
  if (!(arrSize > 1e-4)) return [];
  const make = (tip: Point2D, dirAngle: number, sz = arrSize) => ({
    tip,
    dirAngle,
    triangle: makeArrowTriangle(tip, dirAngle, sz),
  });
  if (g.arc) {
    const startTip = polarPoint(g.arc.center, g.arc.radius, g.arc.startAngle);
    const endTip = polarPoint(g.arc.center, g.arc.radius, g.arc.endAngle);
    const chordBias = Math.asin(Math.min(0.45, arrSize / (2 * Math.max(g.arc.radius, 1e-3))));
    return [
      make(startTip, g.arc.startAngle + Math.PI * 0.5 + chordBias),
      make(endTip, g.arc.endAngle - Math.PI * 0.5 - chordBias),
    ];
  }
  if (dim.dimType === 'ordinate') return [];
  if (dim.dimType === 'radius' || dim.dimType === 'jogged') {
    // Radius & jogged dimensions place ONE arrowhead on the circle rim (never at the circle center!)
    if (g.jogPath && g.jogPath.length >= 2) {
      const r = dist(dim.p1, dim.p2);
      if (r <= 1e-9) return [];
      const u = unitDir(dim.p1, dim.p2);
      const tj = dim.jogPoint ? (dim.jogPoint.x - dim.p1.x) * u.x + (dim.jogPoint.y - dim.p1.y) * u.y : 0;
      const span = r - tj;
      const rimAng = angleBetweenPoints(dim.p1, dim.p2);
      // Always align arrowhead along the true radial axis (never degenerate when jogPath[0]≈jogPath[1]).
      const dir = span >= 0 ? rimAng + Math.PI : rimAng;
      const sz = Math.min(arrSize, Math.max(1e-3, Math.abs(span) * 0.45));
      return [make(g.jogPath[0], dir, sz)];
    }
    if (dist(g.dimLineStart, g.dimLineEnd) <= 1e-4) return [];
    return [make(g.dimLineEnd, angleBetweenPoints(g.dimLineEnd, g.dimLineStart))];
  }
  if (dist(g.dimLineStart, g.dimLineEnd) <= 1e-4) return [];
  // Without room the arrows stand outside the extension lines and point in (maal-tekst-udenfor-01).
  const [a, b] = g.arrowsOutside ? [g.dimLineEnd, g.dimLineStart] : [g.dimLineStart, g.dimLineEnd];
  return [
    make(g.dimLineStart, angleBetweenPoints(a, b)),
    make(g.dimLineEnd, angleBetweenPoints(b, a)),
  ];
}

export type DimensionTickShape =
  | { kind: 'arrow'; tip: Point2D; dirAngle: number; triangle: [Point2D, Point2D, Point2D] }
  | { kind: 'archtick'; tip: Point2D; dirAngle: number; p1: Point2D; p2: Point2D; ext?: [Point2D, Point2D] }
  | { kind: 'dot'; tip: Point2D; dirAngle: number; radius: number; loop: Point2D[] };

/**
 * Shared multiline dimension label wrapper used consistently across Canvas2D, SVG, and PDF.
 * Estimates character width at the shown average (TEXT_CHAR_WIDTH × height) so wrapping stays identical across backends.
 */
export function wrapDimLabel(
  label: string,
  wrapWidthWorld: number | undefined,
  textHeightWorld: number,
): string[] {
  const rawLines = label.split(/\r?\n/);
  if (!wrapWidthWorld || wrapWidthWorld <= 0 || textHeightWorld <= 1e-6) return rawLines;
  const avgCharW = textHeightWorld * TEXT_CHAR_WIDTH;
  const maxChars = Math.max(1, Math.floor(wrapWidthWorld / avgCharW));
  const out: string[] = [];
  for (const rl of rawLines) {
    if (rl.length <= maxChars) {
      out.push(rl);
      continue;
    }
    const words = rl.split(/\s+/);
    let cur = '';
    for (const w of words) {
      const cand = cur ? `${cur} ${w}` : w;
      if (cur && cand.length > maxChars) {
        out.push(cur);
        cur = w;
      } else {
        cur = cand;
      }
    }
    if (cur) out.push(cur);
  }
  return out.length > 0 ? out : [''];
}

/**
 * Compute exact tick/terminator geometry respecting `dim.styleName`, `tickStyle` (`arrow`, `archtick`, `dot`),
 * and `tickExtend` (scaled by `dimScale`). Shared across Canvas, PDF, SVG, DXF, DWG, and EXPLODE!
 */
export function computeDimensionTicks(
  dim: DimensionEntity,
  g: ComputedDimension,
  doc: CadDocument,
): DimensionTickShape[] {
  const ds = resolveDimStyle(dim, doc);
  const sc = dim.dimScale ?? ds.scale ?? 1;
  const arr = ds.arrowSize * sc;
  const extLen = ds.tickExtend && ds.tickExtend > 0 ? ds.tickExtend * sc : 0;
  const heads = computeDimensionArrowheads(dim, g, arr);
  if (ds.tickStyle === 'archtick') {
    return heads.map((h) => ({
      kind: 'archtick',
      tip: h.tip,
      dirAngle: h.dirAngle,
      p1: polarPoint(h.tip, arr * 0.5, h.dirAngle + Math.PI * 0.25),
      p2: polarPoint(h.tip, arr * 0.5, h.dirAngle - Math.PI * 0.75),
      ...(extLen > 1e-4 ? { ext: [h.tip, polarPoint(h.tip, extLen, h.dirAngle + Math.PI)] as [Point2D, Point2D] } : {}),
    }));
  }
  if (ds.tickStyle === 'dot') {
    const r = Math.max(1e-4, arr * 0.28);
    return heads.map((h) => {
      const loop: Point2D[] = [];
      for (let i = 0; i < 16; i++) {
        const a = (i / 16) * TWO_PI;
        loop.push({ x: h.tip.x + r * Math.cos(a), y: h.tip.y + r * Math.sin(a) });
      }
      return { kind: 'dot', tip: h.tip, dirAngle: h.dirAngle, radius: r, loop };
    });
  }
  return heads.map((h) => ({ kind: 'arrow', tip: h.tip, dirAngle: h.dirAngle, triangle: h.triangle }));
}

/**
 * Compute world-space dimension text baseline offset perpendicular to the dimension line (`th * 0.35`),
 * so exported & exploded dimension text sits cleanly above the line without being struck through.
 */
export interface InspectionFrameLayout {
  strokes: Point2D[][];
  texts: Array<{ text: string; pos: Point2D }>;
  fontHeight: number;
  angle: number;
}

/**
 * Conservative proportional width in drawing units (in multiples of cap height) matching Helvetica/Arial/Segoe UI
 * so DIMINSPECT compartments stay identical across screen, PDF, SVG, and BBox while keeping dividers clear of
 * wide glyphs like `%`, `M`, `W`, `Ø`, and uppercase labels.
 */
function inspectionLetteringWidth(text: string, fontHeight: number): number {
  let w = 0;
  for (const ch of text) {
    if (ch === '%' || ch === 'W' || ch === 'M' || ch === '@' || ch === 'Ø' || ch === '⌀') w += 1.32;
    // The arc-length symbol is drawn 0.84 em wide (arcSymbolGlyph.ts), about 1.17 capital heights.
    else if (ch === '⌒') w += 1.2;
    else if (ch >= 'A' && ch <= 'Z') w += 0.96;
    else if (ch >= '0' && ch <= '9') w += 0.8;
    else if (ch === '.' || ch === ',' || ch === ':' || ch === ';' || ch === '!' || ch === 'i' || ch === 'l' || ch === 'I' || ch === ' ') w += 0.44;
    else w += 0.85;
  }
  return Math.max(estimateTextWidth(text, fontHeight), w * fontHeight);
}

/**
 * Shared DIMINSPECT frame geometry `[ label | value | rate ]` in the dimension text's own frame.
 * Used by both `dimensionInspectionFrame` (screen/PDF/SVG) and `entityBBox` so extents match drawn strokes.
 */
export function buildInspectionFrameLayout(
  inspection: NonNullable<DimensionEntity['inspection']>,
  valueLabel: string,
  textPoint: Point2D,
  textAngle: number,
  fontHeight: number,
  measureWidth: (text: string, height: number) => number = inspectionLetteringWidth,
): InspectionFrameLayout | null {
  const f = fontHeight;
  if (!(f > 1e-9) || !Number.isFinite(textPoint.x) || !Number.isFinite(textPoint.y)) return null;
  const { shape, label, rate } = inspection;
  const pad = f * 0.4;
  const valueHalf = measureWidth(valueLabel, f) / 2 + pad;
  const labelW = label ? measureWidth(label, f) + pad * 2 : 0;
  const rateW = rate ? measureWidth(rate, f) + pad * 2 : 0;
  const bottom = f * 0.03;
  const textBottom = f * 0.35;
  const top = textBottom + f + (textBottom - bottom);
  const h = top - bottom;
  const cy = (top + bottom) / 2;
  const left = -valueHalf - labelW;
  const right = valueHalf + rateW;
  const c = Math.cos(textAngle);
  const s = Math.sin(textAngle);
  const W = (x: number, y: number): Point2D => ({
    x: textPoint.x + x * c - y * s,
    y: textPoint.y + x * s + y * c,
  });
  const outline: Point2D[] = [W(left, top), W(right, top)];
  if (shape === 'round') {
    const steps = 12;
    for (let i = 1; i <= steps; i++) {
      const a = Math.PI / 2 - (Math.PI * i) / steps;
      outline.push(W(right + (h / 2) * Math.cos(a), cy + (h / 2) * Math.sin(a)));
    }
    outline.push(W(left, bottom));
    for (let i = 1; i <= steps; i++) {
      const a = -Math.PI / 2 - (Math.PI * i) / steps;
      outline.push(W(left + (h / 2) * Math.cos(a), cy + (h / 2) * Math.sin(a)));
    }
  } else {
    outline.push(W(right + h / 2, cy), W(right, bottom), W(left, bottom), W(left - h / 2, cy), W(left, top));
  }
  const strokes: Point2D[][] = [outline];
  const texts: InspectionFrameLayout['texts'] = [];
  const baseline = textBottom;
  if (label) {
    strokes.push([W(-valueHalf, top), W(-valueHalf, bottom)]);
    texts.push({ text: label, pos: W(-valueHalf - labelW / 2, baseline) });
  }
  if (rate) {
    strokes.push([W(valueHalf, top), W(valueHalf, bottom)]);
    texts.push({ text: rate, pos: W(valueHalf + rateW / 2, baseline) });
  }
  return { strokes, texts, fontHeight: f, angle: textAngle };
}

/**
 * The point an inspection frame is built around: 0.35 text heights under the value's baseline, as for a straight
 * dimension. An arc or angle value has its baseline on its text point, so its frame starts lower and the value
 * stands in the middle of it (maal-hjaelpebue-02 F4).
 */
export function inspectionFrameOrigin(g: ComputedDimension, textHeight: number): Point2D {
  return g.arc ? polarPoint(g.textPoint, -textHeight * 0.35, g.textAngle + Math.PI * 0.5) : g.textPoint;
}

/** A dimension's inspection frame [ label | value | rate ] for every output, or null without one. */
export function dimensionInspectionLayout(
  dim: DimensionEntity,
  g: ComputedDimension,
  textHeight: number,
  measureWidth?: (text: string, height: number) => number,
): InspectionFrameLayout | null {
  if (!dim.inspection) return null;
  return buildInspectionFrameLayout(dim.inspection, g.label, inspectionFrameOrigin(g, textHeight), g.textAngle, textHeight, measureWidth);
}

export function computeDimensionTextPos(g: ComputedDimension, textHeight: number): Point2D {
  if (g.arc) return g.textPoint;
  return polarPoint(g.textPoint, textHeight * 0.35, g.textAngle + Math.PI * 0.5);
}

/** Model-screen reading aid for long spans. The picker and the canvas must agree
 * on where this larger label appears, without changing snap or plot geometry. */
export function enlargedSpanLabel(
  dim: DimensionEntity, g: ComputedDimension, ds: DimStyle, doc: CadDocument, height: number, zoom: number,
): boolean {
  return height * zoom < 10 && (doc.settings.units === 'in' || doc.settings.units === 'ft') &&
    (dim.dimType === 'linear' || dim.dimType === 'aligned') &&
    !dim.inspection && !dim.userTextPos && !dim.paperHeightMm &&
    !ds.multilineWrapWidth && !g.label.includes('\n') &&
    Math.hypot(g.dimLineEnd.x - g.dimLineStart.x, g.dimLineEnd.y - g.dimLineStart.y) * zoom >=
      Math.max(96, 12 * g.label.length + 24);
}

/**
 * Where a leader's text starts, how it is turned (tekst-i-drejet-ucs-01) and to which side it is aligned: a little
 * after the last point along the text direction, or right-aligned a little before it when the leader points left
 * (radiusmaal-fri-luft-02 C). A leader without a text direction gives exactly the horizontal placement used before.
 */
export function leaderTextPlacement(
  e: Pick<LeaderEntity, 'points' | 'textHeight' | 'textRotation'>,
  height = e.textHeight,
): { position: Point2D; rotation: number; align: 'left' | 'right' } | null {
  const last = e.points[e.points.length - 1];
  if (!last) return null;
  const rot = typeof e.textRotation === 'number' && Number.isFinite(e.textRotation) ? e.textRotation : 0;
  const left = leaderPointsLeft(e.points, rot);
  const align = left ? 'right' : 'left';
  // The text origin of every output (leaderTextOrigin); in a rotated UCS it turns about the last point.
  const origin = leaderTextOrigin(last, height, left);
  if (rot === 0) return { position: origin, rotation: 0, align };
  return { position: rotatePoint(origin, last, rot), rotation: rot, align };
}

/**
 * The four corners of a leader's text box (tekst-i-drejet-ucs-01), turned with its text: from the last point to the
 * end of the text, descenders to capitals. Null without text. Unturned, the box of leaderTextOrigin.
 */
export function leaderTextCorners(e: Pick<LeaderEntity, 'points' | 'text' | 'textHeight' | 'textRotation'>, th: number, style?: ResolvedLeaderTextStyle): Point2D[] | null {
  const last = e.points[e.points.length - 1];
  if (!e.text || !last) return null;

  const rot = typeof e.textRotation === 'number' && Number.isFinite(e.textRotation) ? e.textRotation : 0;
  const left = leaderPointsLeft(e.points, rot);
  const at = leaderTextOrigin(last, th, left);
  const { leftPad, rightSpan } = style
    ? estimateLeaderTextSpan(e.text, th, style, left)
    : { leftPad: left ? Math.max(th, estimateTextWidth(e.text, th)) : 0, rightSpan: left ? 0 : Math.max(th, estimateTextWidth(e.text, th)) };
  const x0 = Math.min(last.x, at.x - leftPad);
  const x1 = Math.max(last.x, at.x + rightSpan);
  const box = [
    { x: x0, y: at.y - th * TEXT_DESCENT },
    { x: x1, y: at.y - th * TEXT_DESCENT },
    { x: x1, y: at.y + th * TEXT_ASCENT },
    { x: x0, y: at.y + th * TEXT_ASCENT },
  ];
  return rot === 0 ? box : box.map((p) => rotatePoint(p, last, rot));
}

/** Convert World point -> active 2D UCS coordinates */
export function worldToUcs(p: Point2D, ucs?: UcsState): Point2D {
  if (!ucs || (ucs.origin.x === 0 && ucs.origin.y === 0 && ucs.rotation === 0)) return { ...p };
  const dx = p.x - ucs.origin.x;
  const dy = p.y - ucs.origin.y;
  const c = Math.cos(-ucs.rotation);
  const s = Math.sin(-ucs.rotation);
  return { x: dx * c - dy * s, y: dx * s + dy * c };
}

/** Convert 2D UCS point -> World coordinates */
export function ucsToWorld(p: Point2D, ucs?: UcsState): Point2D {
  if (!ucs || (ucs.origin.x === 0 && ucs.origin.y === 0 && ucs.rotation === 0)) return { ...p };
  const c = Math.cos(ucs.rotation);
  const s = Math.sin(ucs.rotation);
  return {
    x: ucs.origin.x + p.x * c - p.y * s,
    y: ucs.origin.y + p.x * s + p.y * c,
  };
}

// ---------- BOUNDING BOXES ----------

const GDT_SYMBOL_TO_UNICODE_MAP: Record<string, string> = {
  position: '⌖',
  perpendicularity: '⊥',
  parallelism: '∥',
  concentricity: '◎',
  flatness: '⏥',
  straightness: '⎯',
  circularity: '○',
  cylindricity: '⌭',
  profileLine: '⌒',
  profileSurface: '⌓',
  angularity: '∠',
  runout: '↗',
  totalRunout: '⌰',
  symmetry: '⌯',
};

const GDT_MC_TO_UNICODE_MAP: Record<string, string> = { M: 'Ⓜ', L: 'Ⓛ', S: 'Ⓢ', P: 'Ⓟ' };

/**
 * Returns the exact cell matrix (`row -> cells`) for a GD&T `TOLERANCE` frame, preserving:
 * - explicit `rawRows` (including empty symbol cell, 2nd tolerance cell, interior/trailing empty cells, and all-empty rows),
 * - OR structured fields (`symbol`, `toleranceValue`, `datum1..3` with interior datum gaps preserved, plus `extraRows` preserving all cells/rows).
 */
export function getToleranceDisplayRows(entity: Extract<CadEntity, { type: 'tolerance' }>): string[][] {
  if (entity.rawRows && entity.rawRows.length > 0) {
    return entity.rawRows.map((r) => [...r]);
  }
  const mcTxt = entity.materialCondition
    ? GDT_MC_TO_UNICODE_MAP[entity.materialCondition.toUpperCase()] ?? `(${entity.materialCondition})`
    : '';
  const row0: string[] = [
    GDT_SYMBOL_TO_UNICODE_MAP[entity.symbol] ?? entity.symbol.slice(0, 3).toUpperCase(),
    `${entity.diameterSymbol ? '⌀' : ''}${entity.toleranceValue}${mcTxt}`,
  ];
  const datums = [entity.datum1?.trim() ?? '', entity.datum2?.trim() ?? '', entity.datum3?.trim() ?? ''];
  while (datums.length > 0 && datums[datums.length - 1] === '') datums.pop();
  row0.push(...datums);

  const extra = (entity.extraRows ?? []).map((r) => r.split(/%%v|\|/i).map((c) => c.trim()));
  return [row0, ...extra];
}

interface CachedSplineEntry {
  len: number;
  mode: string | undefined;
  closed: boolean;
  degree: number | undefined;
  x0: number;
  y0: number;
  xN: number;
  yN: number;
  bySegs: Map<number, Point2D[]>;
  /** Extents of the 12-segments-per-span sampling, kept without its points (see `getCachedSplineBBox`). */
  bbox?: BBox;
}

const splinePointsCache = new WeakMap<SplineEntity, CachedSplineEntry>();

/** Cached spline sampling (guarded against in-place control-point edits) supporting adaptive LOD segmentsPerSpan. */
export function getCachedSplinePoints(entity: SplineEntity, segmentsPerSpan = 12): Point2D[] {
  const entry = splineCacheEntry(entity);
  const segs = Math.max(2, Math.round(segmentsPerSpan));
  let pts = entry.bySegs.get(segs);
  if (!pts) {
    pts = sampleSplineEntity(entity, segs);
    // Zoomed-in splines sample finely (up to 448 per span); keep only the latest such level per spline.
    if (segs > 16) for (const k of entry.bySegs.keys()) if (k > 16) entry.bySegs.delete(k);
    entry.bySegs.set(segs, pts);
  }
  return pts;
}

/**
 * Spline extents from the same 12-segments-per-span sampling, caching only the box: bounding every
 * spline (scene index, zoom extents) no longer keeps a sampled point array alive per spline — that
 * cost ~200 MB on drawings with ~150k splines. Points are still sampled lazily when drawn or picked.
 */
export function getCachedSplineBBox(entity: SplineEntity): BBox {
  const entry = splineCacheEntry(entity);
  if (!entry.bbox) {
    const pts = entry.bySegs.get(12) ?? sampleSplineEntity(entity, 12);
    entry.bbox = bboxFromPoints(pts);
  }
  const { minX, minY, maxX, maxY } = entry.bbox;
  return { minX, minY, maxX, maxY };
}

function splineCacheEntry(entity: SplineEntity): CachedSplineEntry {
  const cps = entity.points;
  const len = cps.length;
  const x0 = len > 0 ? cps[0].x : 0;
  const y0 = len > 0 ? cps[0].y : 0;
  const xN = len > 0 ? cps[len - 1].x : 0;
  const yN = len > 0 ? cps[len - 1].y : 0;
  let entry = splinePointsCache.get(entity);
  if (
    !entry ||
    entry.len !== len ||
    entry.mode !== entity.mode ||
    entry.closed !== entity.closed ||
    entry.degree !== entity.degree ||
    entry.x0 !== x0 ||
    entry.y0 !== y0 ||
    entry.xN !== xN ||
    entry.yN !== yN
  ) {
    entry = {
      len,
      mode: entity.mode,
      closed: entity.closed,
      degree: entity.degree,
      x0,
      y0,
      xN,
      yN,
      bySegs: new Map(),
    };
    splinePointsCache.set(entity, entry);
  }
  return entry;
}

export function isLargeDocumentForIndex(doc: CadDocument): boolean {
  if (doc.entities.length > 128) return true;
  const blockKeys = Object.keys(doc.blocks);
  if (blockKeys.length > 32) return true;
  for (let i = 0; i < blockKeys.length; i++) {
    const blk = doc.blocks[blockKeys[i]];
    if (blk && blk.entities && blk.entities.length > 64) return true;
  }
  return false;
}

function buildCompiledInsert(ins: InsertEntity, doc: CadDocument): CompiledInsert {
  let children = resolveInsertEntities(ins, doc);
  if (ins.clipPolygon && ins.clipPolygon.length >= 3) {
    children = clipEntitiesToPolygon(children, ins.clipPolygon, doc);
  }
  const leaves: CadEntity[] = [];
  for (let i = 0; i < children.length; i++) {
    if (children[i].visible !== false) {
      leaves.push(children[i]);
    }
  }
  const leafBounds = new Float64Array(leaves.length * 4);
  const finiteIds: number[] = [];
  const finiteCoords: number[] = [];
  const infiniteLeafIndices: number[] = [];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let starts = emptyBBox();

  for (let i = 0; i < leaves.length; i++) {
    const ch = leaves[i];
    const i4 = i * 4;
    if (ch.type === 'xline' || ch.type === 'ray') {
      leafBounds[i4] = NaN;
      leafBounds[i4 + 1] = NaN;
      leafBounds[i4 + 2] = NaN;
      leafBounds[i4 + 3] = NaN;
      infiniteLeafIndices.push(i);
      starts = bboxUnion(starts, bboxFromPoints([ch.origin]));
      continue;
    }
    const bb = entityBBox(ch, doc, 1, false, false, true);
    if (ch.type === 'xref' && mayContainConstructionLine(ch, doc)) {
      // An XREF in the block that draws an XLINE/RAY: its geometry counts, but it is always drawn, picked and snapped.
      leafBounds[i4] = NaN;
      leafBounds[i4 + 1] = NaN;
      leafBounds[i4 + 2] = NaN;
      leafBounds[i4 + 3] = NaN;
      infiniteLeafIndices.push(i);
      starts = bboxUnion(starts, constructionLineStarts(ch, doc));
      if (isBBoxValid(bb)) {
        if (bb.minX < minX) minX = bb.minX;
        if (bb.minY < minY) minY = bb.minY;
        if (bb.maxX > maxX) maxX = bb.maxX;
        if (bb.maxY > maxY) maxY = bb.maxY;
      }
      continue;
    }
    if (isBBoxValid(bb)) {
      leafBounds[i4] = bb.minX;
      leafBounds[i4 + 1] = bb.minY;
      leafBounds[i4 + 2] = bb.maxX;
      leafBounds[i4 + 3] = bb.maxY;
      if (bb.minX < minX) minX = bb.minX;
      if (bb.minY < minY) minY = bb.minY;
      if (bb.maxX > maxX) maxX = bb.maxX;
      if (bb.maxY > maxY) maxY = bb.maxY;
      finiteIds.push(i);
      finiteCoords.push(bb.minX, bb.minY, bb.maxX, bb.maxY);
    } else {
      leafBounds[i4] = NaN;
      leafBounds[i4 + 1] = NaN;
      leafBounds[i4 + 2] = NaN;
      leafBounds[i4 + 3] = NaN;
    }
  }

  const bbox: BBox =
    leaves.length === 0
      ? bboxFromPoints([ins.position])
      : minX <= maxX
        ? { minX, minY, maxX, maxY }
        : emptyBBox();
  const bvh = finiteIds.length > 32 ? new FlatBvh2D(finiteIds, Float64Array.from(finiteCoords)) : null;
  const xrefs: XrefEntity[] = [];
  const seenBlocks = new Set<string>();
  for (let i = 0; i < leaves.length; i++) {
    if (leaves[i].type === 'xref') collectXrefs(leaves[i], doc, xrefs, seenBlocks);
  }
  return { leaves, leafBounds, bbox, bvh, infiniteLeafIndices, constructionStarts: starts, xrefs };
}

// ---------- XLINE / RAY INSIDE BLOCKS AND XREFS (xline-i-blok-udstraekning-01) ----------
// A construction line reaches to infinity. Like the drawing's own (documentBBox), one inside a block or XREF never
// counts in the reference's extents, so it cannot push Zoom Extents, PDF Fit or the file extents to its start point.
// The reference still draws, picks and snaps it everywhere: culling and box tests must not drop it.

const blockConstructionMemo = new WeakMap<CadDocument['blocks'], Map<string, boolean>>();
const xrefConstructionMemo = new WeakMap<readonly CadEntity[], { blocks: CadDocument['blocks']; value: boolean }>();

function entitiesMayContainConstructionLine(entities: readonly CadEntity[], doc: CadDocument, visiting: Set<string>): boolean {
  for (let i = 0; i < entities.length; i++) {
    const e = entities[i];
    if (e.type === 'xline' || e.type === 'ray') return true;
    if (e.type === 'insert') {
      if (!(e.clipPolygon && e.clipPolygon.length >= 3) && blockMayContainConstructionLine(e.blockName, doc, visiting)) return true;
    } else if (e.type === 'xref') {
      if (e.loaded && !(e.clipPolygon && e.clipPolygon.length >= 3) && entitiesMayContainConstructionLine(e.entities, doc, visiting)) return true;
    }
  }
  return false;
}

function blockMayContainConstructionLine(name: string, doc: CadDocument, visiting: Set<string>): boolean {
  let memo = blockConstructionMemo.get(doc.blocks);
  if (!memo) {
    memo = new Map();
    blockConstructionMemo.set(doc.blocks, memo);
  }
  const known = memo.get(name);
  if (known !== undefined) return known;
  const block = blockOf(doc, name);
  if (!block || !Array.isArray(block.entities) || visiting.has(name)) return false;
  visiting.add(name);
  const value = entitiesMayContainConstructionLine(block.entities, doc, visiting);
  visiting.delete(name);
  memo.set(name, value);
  return value;
}

/**
 * Cheap and cached: can this INSERT or loaded XREF draw an XLINE/RAY that no clip boundary ends (any depth)?
 * Conservative: layer visibility and dynamic visibility states are not checked here.
 */
export function mayContainConstructionLine(entity: CadEntity, doc: CadDocument): boolean {
  if (entity.type !== 'insert' && entity.type !== 'xref') return false;
  if (entity.clipPolygon && entity.clipPolygon.length >= 3) return false;
  if (entity.type === 'insert') return blockMayContainConstructionLine(entity.blockName, doc, new Set());
  if (!entity.loaded) return false;
  const hit = xrefConstructionMemo.get(entity.entities);
  if (hit && hit.blocks === doc.blocks) return hit.value;
  const value = entitiesMayContainConstructionLine(entity.entities, doc, new Set());
  xrefConstructionMemo.set(entity.entities, { blocks: doc.blocks, value });
  return value;
}

interface ConstructionLinesEntry {
  blocks: CadDocument['blocks'];
  lines: CadEntity[];
  /** Per line: the XREFs it lies in, outermost first, whose own layers decide its look (undefined: the drawing's). */
  owners: (readonly XrefEntity[] | undefined)[];
}
const constructionLinesCache = new WeakMap<CadEntity, ConstructionLinesEntry>();
const NO_CONSTRUCTION_LINES: ConstructionLinesEntry = { blocks: {}, lines: [], owners: [] };

/**
 * The XLINE/RAY objects an INSERT or XREF draws, placed in the drawing (cached per reference). Layer visibility is
 * left to the caller: use `someConstructionLine`, which checks each one in the layers it lies in (an XREF's own).
 */
export function constructionLinesOf(entity: CadEntity, doc: CadDocument, depth = 0): readonly CadEntity[] {
  return constructionLinesEntry(entity, doc, depth).lines;
}

/**
 * Calls `visit` with each XLINE/RAY a reference draws and the drawing whose layers it is shown in (an XREF's own
 * layers for one inside an XREF), until `visit` returns true. No allocation once the reference is cached.
 */
export function someConstructionLine(
  entity: CadEntity,
  doc: CadDocument,
  visit: (line: CadEntity, scope: CadDocument) => boolean,
): boolean {
  const { lines, owners } = constructionLinesEntry(entity, doc, 0);
  for (let i = 0; i < lines.length; i++) {
    const chain = owners[i];
    let scope = doc;
    if (chain) for (let k = 0; k < chain.length; k++) scope = xrefChildDoc(scope, chain[k]);
    if (visit(lines[i], scope)) return true;
  }
  return false;
}

function constructionLinesEntry(entity: CadEntity, doc: CadDocument, depth: number): ConstructionLinesEntry {
  if (depth > MAX_BLOCK_RECURSION_DEPTH || !mayContainConstructionLine(entity, doc)) return NO_CONSTRUCTION_LINES;
  const hit = constructionLinesCache.get(entity);
  if (hit && hit.blocks === doc.blocks) return hit;
  let children: CadEntity[];
  if (entity.type === 'insert') {
    children = resolveInsertEntities(entity, doc);
  } else if (entity.type === 'xref') {
    const m = matBlockTransform(entity.position, entity.rotation, entity.scaleX, entity.scaleY, { x: 0, y: 0 });
    children = [];
    for (const ch of entity.entities) {
      if (ch.type === 'xline' || ch.type === 'ray' || ch.type === 'xref' || ch.type === 'insert') children.push(transformEntityByMatrix(ch, m));
    }
  } else {
    return NO_CONSTRUCTION_LINES;
  }
  const own = entity.type === 'xref' ? [entity] : undefined;
  const lines: CadEntity[] = [];
  const owners: (readonly XrefEntity[] | undefined)[] = [];
  for (const c of children) {
    if (c.visible === false) continue;
    if (c.type === 'xline' || c.type === 'ray') {
      lines.push(c);
      owners.push(own);
    } else if (c.type === 'xref' || c.type === 'insert') {
      const sub = constructionLinesEntry(c, doc, depth + 1);
      for (let k = 0; k < sub.lines.length; k++) {
        const inner = sub.owners[k];
        lines.push(sub.lines[k]);
        owners.push(own ? (inner ? [own[0], ...inner] : own) : inner);
      }
    }
  }
  const out: ConstructionLinesEntry = { blocks: doc.blocks, lines, owners };
  constructionLinesCache.set(entity, out);
  return out;
}

/** Bounds of the start points of the visible construction lines a reference draws (empty when it draws none). */
export function constructionLineStarts(entity: CadEntity, doc: CadDocument): BBox {
  if (entity.type === 'xline' || entity.type === 'ray') return isEntityVisible(entity, doc) ? bboxFromPoints([entity.origin]) : emptyBBox();
  let bb = emptyBBox();
  someConstructionLine(entity, doc, (c, scope) => {
    if (isEntityVisible(c, scope)) bb = bboxUnion(bb, bboxFromPoints([(c as XLineEntity | RayEntity).origin]));
    return false;
  });
  return bb;
}

/** Distance from `p` to the nearest visible construction line a reference draws (Infinity when it draws none). */
export function constructionLineDistance(entity: CadEntity, p: Point2D, doc: CadDocument): number {
  let best = Infinity;
  someConstructionLine(entity, doc, (c, scope) => {
    if (!isEntityVisible(c, scope)) return false;
    const d = entityDistanceToPoint(c, p, scope, 1);
    if (d < best) best = d;
    return false;
  });
  return best;
}

/**
 * Extents of an object as Zoom Extents, plots and the file extents count them: an XLINE/RAY has none, and a block or
 * XREF counts only its finite contents. `entityBBox` gives a block of nothing but construction lines their start
 * points instead, so it can still be framed, but this box stays empty for it.
 */
export function entityExtentsBBox(entity: CadEntity, doc: CadDocument, skipSceneIndex = false, ignoreLayerVis = false): BBox {
  if (entity.type === 'xline' || entity.type === 'ray') return emptyBBox();
  if (entity.type === 'insert') return insertContentsBBox(entity, doc, 0, skipSceneIndex, false, ignoreLayerVis);
  if (entity.type === 'xref') return xrefContentsBBox(entity, doc, 0, false, ignoreLayerVis);
  return entityBBox(entity, doc, 0, skipSceneIndex, false, ignoreLayerVis);
}

/** The objects of the drawing a box selection must test: in a large drawing, the index hits and every object that
 * reaches outside its box (XLINE/RAY and references that draw one). Passes a reusable cached BBox when available. */
export function boxSelectionCandidates(
  doc: CadDocument,
  box: BBox,
  visit: (e: CadEntity, precomputedBBox?: BBox) => void,
): void {
  if (!isLargeDocumentForIndex(doc)) {
    for (const e of doc.entities) {
      if (isEntityVisible(e, doc)) visit(e);
    }
    return;
  }
  const idx = getDocumentSceneIndex(doc);
  const tb = idx.topBounds;
  // A block or XREF box in the index counts all its layers: with any layer off or frozen (also one inside an XREF),
  // Window selection must measure what is drawn instead (zoom-xref-skjult-02).
  const anyHidden = hasHiddenOrFrozenLayer(doc) || anyXrefHasHiddenLayer(idx.xrefs);
  const tmpBBox: BBox = { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  idx.topBvh.forEachIntersecting(box.minX, box.minY, box.maxX, box.maxY, (i) => {
    const e = doc.entities[i];
    if (!isEntityVisible(e, doc)) return;
    const i4 = i * 4;
    const bx = tb[i4];
    if (!Number.isNaN(bx) && (!anyHidden || (e.type !== 'insert' && e.type !== 'xref'))) {
      tmpBBox.minX = bx;
      tmpBBox.minY = tb[i4 + 1];
      tmpBBox.maxX = tb[i4 + 2];
      tmpBBox.maxY = tb[i4 + 3];
      visit(e, tmpBBox);
    } else {
      visit(e);
    }
  });
  for (let k = 0; k < idx.infiniteIndices.length; k++) {
    const e = doc.entities[idx.infiniteIndices[k]];
    if (isEntityVisible(e, doc)) visit(e);
  }
}

/**
 * Is `p` within `tol` of an entry of `idx.infiniteIndices`? For a block or XREF that draws an XLINE/RAY: near its finite
 * box or one of its construction lines, so a pick or snap tests the whole reference only where it can hit it.
 */
export function nearUnboundedEntry(idx: DocumentSceneIndex, entIdx: number, doc: CadDocument, p: Point2D, tol: number): boolean {
  const e = doc.entities[entIdx];
  if (!isEntityVisible(e, doc)) return false;
  if (e.type === 'xline' || e.type === 'ray') return entityDistanceToPoint(e, p, doc) <= tol;
  const i4 = entIdx * 4;
  const bx = idx.topBounds[i4];
  if (!Number.isNaN(bx) && p.x >= bx - tol && p.x <= idx.topBounds[i4 + 2] + tol && p.y >= idx.topBounds[i4 + 1] - tol && p.y <= idx.topBounds[i4 + 3] + tol) {
    return true;
  }
  const compiled = e.type === 'insert' ? idx.compiledInserts.get(e.id) : undefined;
  if (!compiled) return constructionLineDistance(e, p, doc) <= tol;
  for (let k = 0; k < compiled.infiniteLeafIndices.length; k++) {
    const leaf = compiled.leaves[compiled.infiniteLeafIndices[k]];
    if (!isEntityVisible(leaf, doc)) continue;
    const d = leaf.type === 'xref' ? constructionLineDistance(leaf, p, doc) : entityDistanceToPoint(leaf, p, doc, 1);
    if (d <= tol) return true;
  }
  return false;
}

function hasHiddenOrFrozenLayer(doc: CadDocument): boolean {
  const layers = doc.layers;
  for (let i = 0; i < layers.length; i++) {
    if (!layers[i].visible || layers[i].frozen) return true;
  }
  return false;
}

// ---------- LAYERS INSIDE XREFS (zoom-xref-skjult-02) ----------
// The scene index measures every XREF with all its layers, so turning an XREF layer on or off never rebuilds it. An
// off or frozen layer inside an XREF must still never count in the extents: while one exists, the extents are
// measured from what is drawn. The XREFs are listed once per index; their layer state is read live on every call.

/**
 * Adds `e` and every XREF it draws (nested in an XREF, or in a block inside one) to `out`. A block's own XREFs come
 * from the block definition: their layers are the ones every insert of it draws with.
 */
function collectXrefs(e: CadEntity, doc: CadDocument, out: XrefEntity[], seenBlocks: Set<string>, depth = 0): void {
  if (depth > MAX_BLOCK_RECURSION_DEPTH) return;
  if (e.type === 'xref') {
    out.push(e);
    for (let i = 0; i < e.entities.length; i++) {
      const c = e.entities[i];
      if (c.type === 'xref' || c.type === 'insert') collectXrefs(c, doc, out, seenBlocks, depth + 1);
    }
  } else if (e.type === 'insert') {
    if (seenBlocks.has(e.blockName)) return;
    seenBlocks.add(e.blockName);
    const ents = blockOf(doc, e.blockName)?.entities;
    if (!ents) return;
    for (let i = 0; i < ents.length; i++) {
      const c = ents[i];
      if (c.type === 'xref' || c.type === 'insert') collectXrefs(c, doc, out, seenBlocks, depth + 1);
    }
  }
}

/** True when an XREF's own layer table or its layer overrides (the host's x|A settings) turn a layer off or freeze it. */
function xrefHasHiddenLayer(x: XrefEntity): boolean {
  const own = x.layers;
  if (own) {
    for (let i = 0; i < own.length; i++) if (!own[i].visible || own[i].frozen) return true;
  }
  const ov = x.layerOverrides;
  if (ov) {
    for (const k in ov) if (Object.prototype.hasOwnProperty.call(ov, k) && (ov[k]?.visible === false || ov[k]?.frozen === true)) return true;
  }
  return false;
}

function anyXrefHasHiddenLayer(xrefs: readonly XrefEntity[]): boolean {
  for (let i = 0; i < xrefs.length; i++) if (xrefHasHiddenLayer(xrefs[i])) return true;
  return false;
}

/** The off and frozen layers of each listed XREF, read now: '' when every one of them shows all its layers. */
function hiddenXrefLayerSignature(xrefs: readonly XrefEntity[]): string {
  let sig = '';
  for (let i = 0; i < xrefs.length; i++) {
    const x = xrefs[i];
    if (!xrefHasHiddenLayer(x)) continue;
    sig += `${i}[`;
    const own = x.layers;
    if (own) {
      for (let k = 0; k < own.length; k++) {
        const l = own[k];
        if (!l.visible || l.frozen) sig += `${l.name.length}:${l.name}:${l.frozen ? 'f' : 'o'};`;
      }
    }
    const ov = x.layerOverrides;
    if (ov) {
      for (const k in ov) {
        if (Object.prototype.hasOwnProperty.call(ov, k) && (ov[k]?.visible === false || ov[k]?.frozen === true)) {
          sig += `${k.length}:${k}:${ov[k]?.frozen === true ? 'F' : 'v'};`;
        }
      }
    }
    sig += ']';
  }
  return sig;
}

/** The finite box of a compiled insert as drawn now: without off and frozen layers, also those inside its XREFs. */
function compiledInsertExtents(compiled: CompiledInsert, doc: CadDocument): BBox {
  return hasHiddenOrFrozenLayer(doc) || anyXrefHasHiddenLayer(compiled.xrefs) ? compiledInsertVisibleBBox(compiled, doc) : compiled.bbox;
}

function compiledInsertVisibleBBox(compiled: CompiledInsert, doc: CadDocument): BBox {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const lb = compiled.leafBounds;
  const leaves = compiled.leaves;
  for (let i = 0; i < leaves.length; i++) {
    const lf = leaves[i];
    if (!isEntityVisible(lf, doc)) continue;
    if (lf.type === 'xref') {
      const xb = entityExtentsBBox(lf, doc, true);
      if (isBBoxValid(xb)) {
        if (xb.minX < minX) minX = xb.minX;
        if (xb.minY < minY) minY = xb.minY;
        if (xb.maxX > maxX) maxX = xb.maxX;
        if (xb.maxY > maxY) maxY = xb.maxY;
      }
      continue;
    }
    const i4 = i * 4;
    const bx = lb[i4];
    if (Number.isNaN(bx)) continue;
    if (bx < minX) minX = bx;
    if (lb[i4 + 1] < minY) minY = lb[i4 + 1];
    if (lb[i4 + 2] > maxX) maxX = lb[i4 + 2];
    if (lb[i4 + 3] > maxY) maxY = lb[i4 + 3];
  }
  return minX <= maxX ? { minX, minY, maxX, maxY } : emptyBBox();
}

function compiledInsertVisibleConstructionStarts(compiled: CompiledInsert, doc: CadDocument): BBox {
  let starts = emptyBBox();
  for (let k = 0; k < compiled.infiniteLeafIndices.length; k++) {
    const lf = compiled.leaves[compiled.infiniteLeafIndices[k]];
    if (!isEntityVisible(lf, doc)) continue;
    if (lf.type === 'xline' || lf.type === 'ray') {
      starts = bboxUnion(starts, bboxFromPoints([lf.origin]));
    } else if (lf.type === 'xref') {
      starts = bboxUnion(starts, constructionLineStarts(lf, doc));
    }
  }
  return starts;
}

function insertContentsBBox(
  entity: InsertEntity,
  doc: CadDocument,
  depth: number,
  skipSceneIndex: boolean,
  inPaperSpace = false,
  ignoreLayerVis = false,
): BBox {
  if (!skipSceneIndex && !inPaperSpace && depth === 0 && isLargeDocumentForIndex(doc)) {
    const compiled = getDocumentSceneIndex(doc).compiledInserts.get(entity.id);
    if (compiled) return ignoreLayerVis ? compiled.bbox : compiledInsertExtents(compiled, doc);
  }
  let children = resolveInsertEntities(entity, doc);
  if (entity.clipPolygon && entity.clipPolygon.length >= 3) {
    children = clipEntitiesToPolygon(children, entity.clipPolygon, doc);
  }
  if (children.length === 0) return bboxFromPoints([entity.position]);
  let bb = emptyBBox();
  for (const c of children) {
    if (c.type === 'xline' || c.type === 'ray') continue;
    if (ignoreLayerVis ? c.visible === false : !isEntityVisible(c, doc)) continue;
    const eb = entityBBox(c, doc, depth + 1, true, inPaperSpace, ignoreLayerVis);
    if (isBBoxValid(eb)) bb = bboxUnion(bb, eb);
  }
  return bb;
}

function xrefContentsBBox(entity: XrefEntity, doc: CadDocument, depth: number, inPaperSpace = false, ignoreLayerVis = false): BBox {
  if (!entity.loaded) {
    const framePts = xrefFrameCorners(entity, doc, depth + 1);
    return framePts.length >= 3 ? bboxFromPoints(framePts) : bboxFromPoints([entity.position]);
  }
  if (entity.clipPolygon && entity.clipPolygon.length >= 3) {
    return bboxFromPoints(entity.clipPolygon);
  }
  if (entity.entities.length === 0) return bboxFromPoints([entity.position]);
  const m = matBlockTransform(entity.position, entity.rotation, entity.scaleX, entity.scaleY, { x: 0, y: 0 });
  const xdoc = xrefChildDoc(doc, entity);
  let bb = emptyBBox();
  for (const child of entity.entities) {
    if (child.type === 'xline' || child.type === 'ray') continue;
    if (ignoreLayerVis ? child.visible === false : !isEntityVisible(child, xdoc)) continue;
    const eb = entityBBox(transformEntityByMatrix(child, m), xdoc, depth + 1, true, inPaperSpace, ignoreLayerVis);
    if (isBBoxValid(eb)) bb = bboxUnion(bb, eb);
  }
  return isBBoxValid(bb) ? bb : emptyBBox();
}

/** A block or XREF of nothing but construction lines: their start points, so it can still be framed and found. */
function withConstructionStarts(bb: BBox, entity: CadEntity, doc: CadDocument): BBox {
  if (isBBoxValid(bb)) return bb;
  const starts = constructionLineStarts(entity, doc);
  return isBBoxValid(starts) ? starts : bb;
}

/**
 * Lazily build and cache a spatial BVH + flattened INSERT geometry cache for `doc`.
 * Automatically invalidated if `doc.entities`, `doc.blocks`, or any layer's visibility/freeze state changes.
 */
export function getDocumentSceneIndex(doc: CadDocument): DocumentSceneIndex {
  return getOrCreateDocumentSceneIndex(doc, (d, layerVisSig) => {
    const build = buildSceneIndex(d, layerVisSig);
    let step = build.next();
    while (!step.done) step = build.next();
    return step.value;
  });
}

/** Prepare an unpublished import in slices. A cancelled import must never populate the shared cache. */
export async function prepareImportedScene(doc: CadDocument, signal: AbortSignal): Promise<void> {
  if (!isLargeDocumentForIndex(doc)) return;
  const build = buildSceneIndex(doc, computeLayerVisSignature(doc));
  let start = performance.now();
  while (!signal.aborted) {
    const step = build.next();
    if (step.done) {
      getOrCreateDocumentSceneIndex(doc, () => step.value);
      return;
    }
    if (performance.now() - start >= 12) {
      await new Promise<void>(resolve => setTimeout(resolve, 0));
      start = performance.now();
    }
  }
}

function* buildSceneIndex(d: CadDocument, layerVisSig: string): Generator<void, DocumentSceneIndex> {
  const entities = d.entities;
  const n = entities.length;
  const topBounds = new Float64Array(n * 4);
  const finiteIds: number[] = [];
  const finiteCoords: number[] = [];
  const infiniteIndices: number[] = [];
  const compiledInserts = new Map<string, CompiledInsert>();
  const centerOwnerIds: number[] = [];
  const centerCoords: number[] = [];
  const curvedCompositeIndices: number[] = [];
  const insPtOwnerIds: number[] = [];
  const insPtCoords: number[] = [];
  const lineIndices: number[] = [];
  const xrefs: XrefEntity[] = [];
  const xrefSeenBlocks = new Set<string>();

  let docMinX = Infinity;
  let docMinY = Infinity;
  let docMaxX = -Infinity;
  let docMaxY = -Infinity;
  let totalExpandedLeaves = 0;

  for (let i = 0; i < n; i++) {
    if (i && i % 2048 === 0) yield;
    const e = entities[i];
    const i4 = i * 4;
    if (e.visible === false) {
      topBounds[i4] = NaN;
      topBounds[i4 + 1] = NaN;
      topBounds[i4 + 2] = NaN;
      topBounds[i4 + 3] = NaN;
      continue;
    }

    if (e.type === 'xline' || e.type === 'ray') {
      topBounds[i4] = NaN;
      topBounds[i4 + 1] = NaN;
      topBounds[i4 + 2] = NaN;
      topBounds[i4 + 3] = NaN;
      infiniteIndices.push(i);
      totalExpandedLeaves++;
      continue;
    }

    let bb: BBox;
    // A block or XREF that draws an XLINE/RAY reaches outside its box: it joins the infinite list (always drawn,
    // picked and snapped) instead of the box index. Its finite part still counts in the extents.
    let unbounded = false;
    if (e.type === 'insert') {
      const compiled = buildCompiledInsert(e, d);
      compiledInserts.set(e.id, compiled);
      for (let k = 0; k < compiled.xrefs.length; k++) xrefs.push(compiled.xrefs[k]);
      bb = compiled.bbox;
      unbounded = compiled.infiniteLeafIndices.length > 0;
      totalExpandedLeaves += compiled.leaves.length;
      // Index leaf curve centers directly into centerBvh so Center OSNAP is O(log N) instead of scanning all inserts.
      for (let li = 0; li < compiled.leaves.length; li++) {
        const lf = compiled.leaves[li];
        if (lf.type === 'circle' || lf.type === 'arc' || lf.type === 'ellipse' || lf.type === 'donut') {
          centerOwnerIds.push(i);
          centerCoords.push(lf.center.x, lf.center.y, lf.center.x, lf.center.y);
        } else if (lf.type === 'polyline') {
          const pcs = getCachedPolylinePieces(lf);
          for (let pi = 0; pi < pcs.length; pi++) {
            const pc = pcs[pi];
            if (pc.kind === 'arc') {
              centerOwnerIds.push(i);
              centerCoords.push(pc.arc.center.x, pc.arc.center.y, pc.arc.center.x, pc.arc.center.y);
            }
          }
          const tess = getCachedPolylineTessellatedCurves(lf);
          for (let ti = 0; ti < tess.length; ti++) {
            const c = tess[ti].center;
            centerOwnerIds.push(i);
            centerCoords.push(c.x, c.y, c.x, c.y);
          }
        } else if (lf.type === 'region') {
          const rCurves = getCachedRegionSnapData(lf).curves;
          for (let ri = 0; ri < rCurves.length; ri++) {
            const c = rCurves[ri].center;
            centerOwnerIds.push(i);
            centerCoords.push(c.x, c.y, c.x, c.y);
          }
        }
      }
      insPtOwnerIds.push(i);
      insPtCoords.push(e.position.x, e.position.y, e.position.x, e.position.y);
    } else {
      bb = entityExtentsBBox(e, d, true, true);
      totalExpandedLeaves++;
      if (e.type === 'line') {
        lineIndices.push(i);
      } else if (e.type === 'arc') {
        centerOwnerIds.push(i);
        centerCoords.push(e.center.x, e.center.y, e.center.x, e.center.y);
      } else if (e.type === 'polyline') {
        const pieces = getCachedPolylinePieces(e);
        for (let pi = 0; pi < pieces.length; pi++) {
          const pc = pieces[pi];
          if (pc.kind === 'arc') {
            centerOwnerIds.push(i);
            centerCoords.push(pc.arc.center.x, pc.arc.center.y, pc.arc.center.x, pc.arc.center.y);
          }
        }
        const tess = getCachedPolylineTessellatedCurves(e);
        for (let ti = 0; ti < tess.length; ti++) {
          const c = tess[ti].center;
          centerOwnerIds.push(i);
          centerCoords.push(c.x, c.y, c.x, c.y);
        }
      } else if (e.type === 'region') {
        const rCurves = getCachedRegionSnapData(e).curves;
        for (let ri = 0; ri < rCurves.length; ri++) {
          const c = rCurves[ri].center;
          centerOwnerIds.push(i);
          centerCoords.push(c.x, c.y, c.x, c.y);
        }
      } else if (e.type === 'xref') {
        collectXrefs(e, d, xrefs, xrefSeenBlocks);
        if (e.loaded) {
          const nonUniform = Math.abs(Math.abs(e.scaleX) - Math.abs(e.scaleY)) > 1e-6;
          const hasClip = Boolean(e.clipPolygon && e.clipPolygon.length >= 3);
          if (nonUniform || hasClip) {
            curvedCompositeIndices.push(i);
          } else {
            const xm = matBlockTransform(e.position, e.rotation, e.scaleX, e.scaleY, { x: 0, y: 0 });
            for (let xi = 0; xi < e.entities.length; xi++) {
              const ch = e.entities[xi];
              if (ch.type === 'circle' || ch.type === 'arc' || ch.type === 'ellipse' || ch.type === 'donut') {
                const c = matApply(xm, ch.center);
                centerOwnerIds.push(i);
                centerCoords.push(c.x, c.y, c.x, c.y);
              } else if (ch.type === 'polyline') {
                const pcs = getCachedPolylinePieces(ch);
                for (let pi = 0; pi < pcs.length; pi++) {
                  const pc = pcs[pi];
                  if (pc.kind === 'arc') {
                    const c = matApply(xm, pc.arc.center);
                    centerOwnerIds.push(i);
                    centerCoords.push(c.x, c.y, c.x, c.y);
                  }
                }
                const tess = getCachedPolylineTessellatedCurves(ch);
                for (let ti = 0; ti < tess.length; ti++) {
                  const c = matApply(xm, tess[ti].center);
                  centerOwnerIds.push(i);
                  centerCoords.push(c.x, c.y, c.x, c.y);
                }
              } else if (ch.type === 'region') {
                const rCurves = getCachedRegionSnapData(ch).curves;
                for (let ri = 0; ri < rCurves.length; ri++) {
                  const c = matApply(xm, rCurves[ri].center);
                  centerOwnerIds.push(i);
                  centerCoords.push(c.x, c.y, c.x, c.y);
                }
              } else if (ch.type === 'insert' || ch.type === 'xref') {
                curvedCompositeIndices.push(i);
                break;
              }
            }
          }
        }
        unbounded = mayContainConstructionLine(e, d);
        insPtOwnerIds.push(i);
        insPtCoords.push(e.position.x, e.position.y, e.position.x, e.position.y);
      } else if (e.type === 'text' || e.type === 'mtext' || e.type === 'table' || e.type === 'tolerance') {
        insPtOwnerIds.push(i);
        insPtCoords.push(e.position.x, e.position.y, e.position.x, e.position.y);
      }
    }

    if (isBBoxValid(bb)) {
      topBounds[i4] = bb.minX;
      topBounds[i4 + 1] = bb.minY;
      topBounds[i4 + 2] = bb.maxX;
      topBounds[i4 + 3] = bb.maxY;
      if (bb.minX < docMinX) docMinX = bb.minX;
      if (bb.minY < docMinY) docMinY = bb.minY;
      if (bb.maxX > docMaxX) docMaxX = bb.maxX;
      if (bb.maxY > docMaxY) docMaxY = bb.maxY;
      if (!unbounded) {
        finiteIds.push(i);
        finiteCoords.push(bb.minX, bb.minY, bb.maxX, bb.maxY);
      }
    } else {
      topBounds[i4] = NaN;
      topBounds[i4 + 1] = NaN;
      topBounds[i4 + 2] = NaN;
      topBounds[i4 + 3] = NaN;
    }
    if (unbounded) infiniteIndices.push(i);
  }

  yield;
  const topBvh = new FlatBvh2D(finiteIds, Float64Array.from(finiteCoords));
  yield;
  const centerBvh =
    centerOwnerIds.length > 0 ? new FlatBvh2D(centerOwnerIds, Float64Array.from(centerCoords)) : null;
  const insertionPointBvh =
    insPtOwnerIds.length > 0 ? new FlatBvh2D(insPtOwnerIds, Float64Array.from(insPtCoords)) : null;
  const docBBox: BBox = docMinX <= docMaxX ? { minX: docMinX, minY: docMinY, maxX: docMaxX, maxY: docMaxY } : emptyBBox();

  return {
    entitiesRef: entities,
    entitiesLen: n,
    firstEnt: n > 0 ? entities[0] : undefined,
    lastEnt: n > 0 ? entities[n - 1] : undefined,
    blocksRef: d.blocks,
    blockCount: Object.keys(d.blocks).length,
    layerVisSig,
    topBounds,
    topBvh,
    infiniteIndices,
    docBBox,
    xrefs,
    compiledInserts,
    centerBvh,
    curvedCompositeIndices,
    insertionPointBvh,
    lineIndices,
    totalExpandedLeaves,
  };
}

export function entityBBox(entity: CadEntity, doc: CadDocument, depth = 0, skipSceneIndex = false, inPaperSpace = false, ignoreLayerVis = false): BBox {
  if (depth > MAX_BLOCK_RECURSION_DEPTH) return emptyBBox();
  switch (entity.type) {
    case 'line':
      return {
        minX: entity.p1.x < entity.p2.x ? entity.p1.x : entity.p2.x,
        minY: entity.p1.y < entity.p2.y ? entity.p1.y : entity.p2.y,
        maxX: entity.p1.x > entity.p2.x ? entity.p1.x : entity.p2.x,
        maxY: entity.p1.y > entity.p2.y ? entity.p1.y : entity.p2.y,
      };
    case 'polyline': {
      const pieces = getCachedPolylinePieces(entity);
      let box = emptyBBox();
      if (pieces.length === 0) {
        box = entity.vertices.length > 0 ? bboxFromPoints(entity.vertices) : emptyBBox();
      } else {
        for (const pc of pieces) {
          box = bboxUnion(
            box,
            pc.kind === 'line'
              ? {
                  minX: pc.p1.x < pc.p2.x ? pc.p1.x : pc.p2.x,
                  minY: pc.p1.y < pc.p2.y ? pc.p1.y : pc.p2.y,
                  maxX: pc.p1.x > pc.p2.x ? pc.p1.x : pc.p2.x,
                  maxY: pc.p1.y > pc.p2.y ? pc.p1.y : pc.p2.y,
                }
              : bboxFromArc(pc.arc),
          );
        }
      }
      const maxWidth = polylineMaxWidth(entity);
      if (isBBoxValid(box) && maxWidth > 1e-6) {
        const hw = maxWidth * 0.5;
        return { minX: box.minX - hw, minY: box.minY - hw, maxX: box.maxX + hw, maxY: box.maxY + hw };
      }
      return box;
    }
    case 'circle':
      return bboxFromCircle(entity);
    case 'arc':
      return bboxFromArc(entity);
    case 'ellipse': {
      if (entity.startAngle !== undefined && entity.endAngle !== undefined) {
        const c = Math.cos(entity.rotation);
        const s = Math.sin(entity.rotation);
        const tx = Math.atan2(-entity.ry * s, entity.rx * c);
        const ty = Math.atan2(entity.ry * c, entity.rx * s);
        const candidates = [
          entity.startAngle,
          entity.endAngle,
          tx,
          tx + Math.PI,
          ty,
          ty + Math.PI,
        ];
        const pts: Point2D[] = [];
        for (let i = 0; i < candidates.length; i++) {
          const t = candidates[i];
          if (i < 2 || isAngleOnArcSweep(t, entity.startAngle, entity.endAngle, false)) {
            pts.push(pointOnEllipse(entity, t));
          }
        }
        return pts.length > 0 ? bboxFromPoints(pts) : bboxFromEllipse(entity);
      }
      return bboxFromEllipse(entity);
    }
    case 'spline': {
      return getCachedSplineBBox(entity);
    }
    case 'xline':
    case 'ray':
      // Infinite entities shouldn't blow up Zoom Extents — report small bbox around origin
      return bboxFromPoints([entity.origin]);
    case 'point':
      return bboxFromPoints([entity.position]);
    case 'text': {
      const rs = resolveLeaderTextStyle(doc, entity);
      const effH = effectiveTextHeight(doc, entity, inPaperSpace);
      const corners = textShownCorners(
        effH === entity.height ? entity : { ...entity, height: effH },
        rs.widthFactor,
        rs.obliqueDeg,
        rs,
      );
      return bboxFromPoints(corners);
    }
    case 'mtext': {
      const effH = effectiveTextHeight(doc, entity, inPaperSpace);
      const effW = effectiveMTextWidth(doc, entity, inPaperSpace);
      const corners = mtextShownCorners(entity, effH, effW);
      return bboxFromPoints(corners);
    }
    case 'hatch':
    case 'gradient':
    case 'region': {
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (let li = 0; li < entity.loops.length; li++) {
        const loop = entity.loops[li];
        for (let pi = 0; pi < loop.length; pi++) {
          const p = loop[pi];
          if (p.x < minX) minX = p.x;
          if (p.y < minY) minY = p.y;
          if (p.x > maxX) maxX = p.x;
          if (p.y > maxY) maxY = p.y;
        }
      }
      return minX <= maxX ? { minX, minY, maxX, maxY } : emptyBBox();
    }
    case 'tolerance': {
      const rowH = entity.height * 2;
      const allRows = getToleranceDisplayRows(entity);
      const rowWidths = allRows.map((cells) =>
        cells.reduce(
          (acc, cell) =>
            acc +
            layoutToleranceCell(parseToleranceCellTokens(cell), entity.height, (t) => estimateTextWidth(t, entity.height))
              .cellWidth,
          0,
        ),
      );
      const maxW = Math.max(entity.height * 9, ...rowWidths);
      const minY = -(Math.max(1, allRows.length) - 1) * rowH;
      const maxY = rowH;
      const rot = entity.rotation ?? 0;
      const cosR = Math.cos(rot);
      const sinR = Math.sin(rot);
      const toW = (lx: number, ly: number): Point2D => ({
        x: entity.position.x + lx * cosR - ly * sinR,
        y: entity.position.y + lx * sinR + ly * cosR,
      });
      return bboxFromPoints([
        toW(0, minY),
        toW(maxW, minY),
        toW(maxW, maxY),
        toW(0, maxY),
      ]);
    }
    case 'arctext': {
      const glyphs = arctextGlyphs(entity);
      if (glyphs.length > 0) {
        const pts: Point2D[] = [];
        const hw = Math.max(entity.height * TEXT_CHAR_WIDTH * 0.5, 1e-4);
        const hDown = -entity.height * TEXT_DESCENT;
        const hUp = entity.height * TEXT_ASCENT;
        for (const g of glyphs) {
          const ux = Math.cos(g.rotation);
          const uy = Math.sin(g.rotation);
          const vx = -uy;
          const vy = ux;
          pts.push(
            { x: g.pos.x - hw * ux + hDown * vx, y: g.pos.y - hw * uy + hDown * vy },
            { x: g.pos.x + hw * ux + hDown * vx, y: g.pos.y + hw * uy + hDown * vy },
            { x: g.pos.x + hw * ux + hUp * vx, y: g.pos.y + hw * uy + hUp * vy },
            { x: g.pos.x - hw * ux + hUp * vx, y: g.pos.y - hw * uy + hUp * vy },
          );
        }
        return bboxFromPoints(pts);
      }
      const concave = entity.side === 'concave';
      const offset = entity.offsetFromArc ?? 0;
      const effR = Math.max(1e-3, concave ? entity.radius - offset : entity.radius + offset);
      return bboxFromArc({
        center: entity.center,
        radius: effR + entity.height,
        startAngle: entity.startAngle,
        endAngle: entity.endAngle,
        clockwise: false,
      });
    }
    case 'xref': {
      // Its XLINE/RAY objects never count; one with nothing else is framed by their start points (top level only).
      const bb = xrefContentsBBox(entity, doc, depth, inPaperSpace, ignoreLayerVis);
      return depth === 0 ? withConstructionStarts(bb, entity, doc) : bb;
    }
    case 'dimension': {
      const ds = resolveDimStyle(entity, doc);
      const sc = entity.dimScale ?? ds.scale ?? 1;
      const th = Math.max(0.1, ds.textHeight * sc);
      const g = computeDimensionGeometry(entity, doc, true);
      const tpos = computeDimensionTextPos(g, th);
      const tw = Math.max(th, estimateTextWidth(g.label, th));
      const textCorners = orientedBoxCorners(tpos, g.textAngle, -tw * 0.5, tw * 0.5, -th * 0.12, th * TEXT_ASCENT);
      // Follow only drawn geometry — never raw construction centers (p1 on DIMJOGGED/DIMARC) or undrawn ray tips (p2/p3 on angular).
      const pts: Point2D[] = [g.textPoint, ...textCorners];
      if (g.jogPath && g.jogPath.length >= 2) {
        pts.push(...g.jogPath);
      } else if (g.arc) {
        const ab = bboxFromArc({ ...g.arc, clockwise: false });
        if (isBBoxValid(ab)) {
          pts.push({ x: ab.minX, y: ab.minY }, { x: ab.maxX, y: ab.maxY });
        }
      } else {
        pts.push(g.dimLineStart, g.dimLineEnd);
      }
      for (const [a, b] of g.extraLines ?? []) pts.push(a, b);
      if (g.ext1Start) pts.push(g.ext1Start);
      if (g.ext1End) pts.push(g.ext1End);
      if (g.ext2Start) pts.push(g.ext2Start);
      if (g.ext2End) pts.push(g.ext2End);
      for (const arc of g.arcExtensions ?? []) {
        const ab = bboxFromArc({ ...arc, clockwise: false });
        if (isBBoxValid(ab)) {
          pts.push({ x: ab.minX, y: ab.minY }, { x: ab.maxX, y: ab.maxY });
        }
      }
      if (entity.inspection) {
        const insp = dimensionInspectionLayout(entity, g, th);
        if (insp) {
          for (const stroke of insp.strokes) pts.push(...stroke);
        }
      }
      for (const tk of computeDimensionTicks(entity, g, doc)) {
        if (tk.kind === 'arrow') pts.push(...tk.triangle);
        else if (tk.kind === 'archtick') {
          pts.push(tk.p1, tk.p2);
          if (tk.ext) pts.push(tk.ext[0], tk.ext[1]);
        } else pts.push(...tk.loop);
      }
      return bboxFromPoints(pts);
    }
    case 'leader': {
      const pts = [...entity.points, ...(entity.extraLeaders?.flat() ?? [])];
      const arrSize = entity.arrowSize ?? doc.dimStyle.arrowSize;
      if (arrSize > 1e-6) {
        for (const branch of [entity.points, ...(entity.extraLeaders ?? [])]) {
          if (branch.length >= 2 && dist(branch[0], branch[1]) > 1e-6) {
            pts.push(...makeArrowTriangle(branch[0], angleBetweenPoints(branch[0], branch[1]), arrSize));
          }
        }
      }
      if (entity.text && entity.points.length > 0) {
        const rs = resolveLeaderTextStyle(doc, entity);
        const th = Math.max(0.1, effectiveLeaderTextHeight(doc, entity, inPaperSpace) || 2.5);
        // The text box as it is drawn (leaderTextCorners): beside the last point, turned with a rotated UCS.
        pts.push(...(leaderTextCorners(entity, th, rs) ?? []));
      }
      return bboxFromPoints(pts);
    }
    case 'donut':
      return bboxFromCircle({ center: entity.center, radius: entity.outerRadius });
    case 'wipeout':
      return entity.points.length > 0 ? bboxFromPoints(entity.points) : emptyBBox();
    case 'table': {
      const totalW = entity.colWidths.reduce((a, b) => a + b, 0);
      const totalH = entity.rowHeights.reduce((a, b) => a + b, 0) + (entity.title ? entity.textHeight * TABLE_TITLE_ROW : 0);
      return bboxFromPoints([
        entity.position,
        { x: entity.position.x + totalW, y: entity.position.y - totalH },
      ]);
    }
    case 'mline': {
      if (entity.joints?.length || entity.openings?.length) {
        return bboxFromPoints([...entity.points, ...wallSegments(entity,doc).flat()]);
      }
      const { left, right } = computeMLineOutlines(entity.points, entity.width, entity.justification, entity.closed);
      return bboxFromPoints([...entity.points, ...left, ...right]);
    }
    case 'image':
    case 'pdfunderlay':
      // The visible part only: a clipped picture or PDF zooms and window-selects by what is shown (billede-placering-01).
      return bboxFromPoints(underlayVisibleOutline(entity));
    case 'insert': {
      // Its XLINE/RAY objects never count; one with nothing else is framed by their start points (top level only).
      if (!skipSceneIndex && !inPaperSpace && depth === 0 && isLargeDocumentForIndex(doc)) {
        const compiled = getDocumentSceneIndex(doc).compiledInserts.get(entity.id);
        if (compiled) {
          if (ignoreLayerVis || (!hasHiddenOrFrozenLayer(doc) && !anyXrefHasHiddenLayer(compiled.xrefs))) {
            return isBBoxValid(compiled.bbox) || !isBBoxValid(compiled.constructionStarts) ? compiled.bbox : compiled.constructionStarts;
          }
          const visBb = compiledInsertVisibleBBox(compiled, doc);
          if (isBBoxValid(visBb)) return visBb;
          if (compiled.infiniteLeafIndices.length > 0) {
            const visStarts = compiledInsertVisibleConstructionStarts(compiled, doc);
            if (isBBoxValid(visStarts)) return visStarts;
          }
          return visBb;
        }
      }
      const bb = insertContentsBBox(entity, doc, depth, true, inPaperSpace, ignoreLayerVis);
      return depth === 0 ? withConstructionStarts(bb, entity, doc) : bb;
    }
  }
}

export function documentBBox(doc: CadDocument): BBox {
  if (isLargeDocumentForIndex(doc)) {
    const idx = getDocumentSceneIndex(doc);
    const hostHidden = hasHiddenOrFrozenLayer(doc);
    // The index box counts every layer of every XREF: it is the answer only while nothing at all is off or frozen.
    const xrefSig = idx.xrefs.length > 0 ? hiddenXrefLayerSignature(idx.xrefs) : '';
    if (!hostHidden && xrefSig === '') return idx.docBBox;
    const sig = xrefSig === '' ? computeLayerVisSignature(doc) : `${computeLayerVisSignature(doc)}#${xrefSig}`;
    idx.visibleDocBBoxCache ??= new Map();
    const cached = idx.visibleDocBBoxCache.get(sig);
    if (cached) return cached;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    const tb = idx.topBounds;
    const ents = doc.entities;
    // Avoid per-entity WeakMap/Map layer lookups in the hot loop: when no host layer is hidden or frozen, only
    // `e.visible === false` can hide a top-level entity; when a host layer is hidden, resolve the exact layer map
    // once and cache the last layer name seen (adjacent entities typically share a layer).
    const exactLayers = hostHidden ? getLayerExactMap(doc) : null;
    let lastLayerName: string | undefined;
    let lastLayerVis = true;
    for (let i = 0; i < ents.length; i++) {
      const e = ents[i];
      if (e.visible === false) continue;
      if (hostHidden) {
        const ln = e.layer;
        if (ln !== lastLayerName) {
          lastLayerName = ln;
          const hit = exactLayers!.get(ln);
          const layer = hit && hit.name === ln ? hit : getLayer(doc, ln);
          lastLayerVis = !layer || (layer.visible && !layer.frozen);
        }
        if (!lastLayerVis) continue;
      }
      if (e.type === 'insert') {
        const compiled = idx.compiledInserts.get(e.id);
        const bb = compiled ? compiledInsertExtents(compiled, doc) : entityExtentsBBox(e, doc, true);
        if (isBBoxValid(bb)) {
          if (bb.minX < minX) minX = bb.minX;
          if (bb.minY < minY) minY = bb.minY;
          if (bb.maxX > maxX) maxX = bb.maxX;
          if (bb.maxY > maxY) maxY = bb.maxY;
        }
        continue;
      }
      if (e.type === 'xref') {
        const bb = entityExtentsBBox(e, doc, true);
        if (isBBoxValid(bb)) {
          if (bb.minX < minX) minX = bb.minX;
          if (bb.minY < minY) minY = bb.minY;
          if (bb.maxX > maxX) maxX = bb.maxX;
          if (bb.maxY > maxY) maxY = bb.maxY;
        }
        continue;
      }
      const i4 = i * 4;
      const bx = tb[i4];
      if (Number.isNaN(bx)) continue;
      if (bx < minX) minX = bx;
      if (tb[i4 + 1] < minY) minY = tb[i4 + 1];
      if (tb[i4 + 2] > maxX) maxX = tb[i4 + 2];
      if (tb[i4 + 3] > maxY) maxY = tb[i4 + 3];
    }
    const res: BBox = minX <= maxX ? { minX, minY, maxX, maxY } : emptyBBox();
    if (idx.visibleDocBBoxCache.size > 16) idx.visibleDocBBoxCache.clear();
    idx.visibleDocBBoxCache.set(sig, res);
    return res;
  }
  let bb = emptyBBox();
  for (const e of doc.entities) {
    if (!isEntityVisible(e, doc)) continue;
    // No XLINE/RAY counts, neither the drawing's own nor those in blocks and XREFs (entityExtentsBBox).
    const eb = entityExtentsBBox(e, doc, true);
    if (isBBoxValid(eb)) bb = bboxUnion(bb, eb);
  }
  return bb;
}

// ---------- HIT TESTING & SELECTION ----------

function closestDistToEllipse(p: Point2D, entity: EllipseEntity): number {
  const rx = Math.abs(entity.rx);
  const ry = Math.abs(entity.ry);
  if (rx < EPS && ry < EPS) return dist(p, entity.center);
  const cosR = Math.cos(entity.rotation);
  const sinR = Math.sin(entity.rotation);
  const dx = p.x - entity.center.x;
  const dy = p.y - entity.center.y;
  const lx = dx * cosR + dy * sinR;
  const ly = -dx * sinR + dy * cosR;

  const isPartial = entity.startAngle !== undefined && entity.endAngle !== undefined;
  let tStart = 0;
  let sweep = TWO_PI;
  if (isPartial) {
    tStart = entity.startAngle!;
    sweep = normalizeAngle(entity.endAngle! - tStart);
    if (sweep <= 1e-9) sweep = TWO_PI;
  }
  const tEnd = tStart + sweep;

  const sqDistAt = (t: number): number => {
    const ex = rx * Math.cos(t) - lx;
    const ey = ry * Math.sin(t) - ly;
    return ex * ex + ey * ey;
  };

  const N = 64;
  const dt = sweep / N;
  let bestT = tStart;
  let bestSq = sqDistAt(tStart);
  for (let i = 1; i <= N; i++) {
    const t = tStart + i * dt;
    const sq = sqDistAt(t);
    if (sq < bestSq) {
      bestSq = sq;
      bestT = t;
    }
  }

  // Golden-section refinement on [lo, hi] around best sample -> sub-1e-10 analytical distance at any zoom!
  let lo = isPartial ? Math.max(tStart, bestT - dt) : bestT - dt;
  let hi = isPartial ? Math.min(tEnd, bestT + dt) : bestT + dt;
  const invPhi = (Math.sqrt(5) - 1) * 0.5;
  let x1 = hi - invPhi * (hi - lo);
  let x2 = lo + invPhi * (hi - lo);
  let f1 = sqDistAt(x1);
  let f2 = sqDistAt(x2);
  for (let iter = 0; iter < 40; iter++) {
    if (f1 < f2) {
      hi = x2;
      x2 = x1;
      f2 = f1;
      x1 = hi - invPhi * (hi - lo);
      f1 = sqDistAt(x1);
    } else {
      lo = x1;
      x1 = x2;
      f1 = f2;
      x2 = lo + invPhi * (hi - lo);
      f2 = sqDistAt(x2);
    }
  }
  const finalSq = Math.min(bestSq, f1, f2, sqDistAt((lo + hi) * 0.5));
  return Math.sqrt(Math.max(0, finalSq));
}

/**
 * Split dimension hit-test distance into `main` (dimension line / arc / jog path / arrows / text / external leader)
 * and `ext` (extension lines only, for linear/aligned/angular/arcLength dimensions).
 */
function dimensionDistanceParts(entity: DimensionEntity, p: Point2D, doc: CadDocument, screenZoom?: number): { main: number; ext: number } {
  const g = computeDimensionGeometry(entity, doc);
  // Only what is drawn can be clicked (vinkel-broek-og-valg-01): an angular or arc length dimension draws its
  // arc, never the straight chord between the arc's ends, and a jogged radius with a jog point draws its path.
  let main = Infinity;
  if (g.arc) {
    main = closestPointOnArc(p, g.arc).dist;
  } else if (g.jogPath) {
    for (let i = 0; i < g.jogPath.length - 1; i++) main = Math.min(main, distPointToSegment(p, g.jogPath[i], g.jogPath[i + 1]));
  } else if (!g.dimLineHidden) {
    main = distPointToSegment(p, g.dimLineStart, g.dimLineEnd);
  }
  for (const [a, b] of g.extraLines ?? []) main = Math.min(main, distPointToSegment(p, a, b));
  main = Math.min(main, dist(p, g.textPoint));
  // The label is a real click target at any zoom level (e.g. a Ø40 text placed away from its leader line).
  if (g.label) {
    const ds = resolveDimStyle(entity, doc);
    const th = Math.max(1e-9, ds.textHeight * (entity.dimScale ?? ds.scale ?? 1));
    const halfW = Math.max(th, estimateTextWidth(g.label, th) * 0.5);
    const c = Math.cos(-g.textAngle);
    const sn = Math.sin(-g.textAngle);
    const dx = p.x - g.textPoint.x;
    const dy = p.y - g.textPoint.y;
    const lx = dx * c - dy * sn;
    const ly = dx * sn + dy * c;
    // Inside the label box the dimension wins (as text drawn on top does). A fixed positive distance would
    // fall outside the pick tolerance when zoomed in and bring back RAPPORT 2.4 (Ø label not clickable).
    // Straight lettering starts 0.35 heights above the line (computeDimensionTextPos).
    const top = th * (TEXT_ASCENT + (g.arc ? 0 : 0.35));
    if (Math.abs(lx) <= halfW && ly >= -th && ly <= top) main = 0;
    else if (screenZoom && enlargedSpanLabel(entity, g, ds, doc, th, screenZoom)) {
      // The 15px font has a 10px cap height. Its baseline sits 0.35 cap heights above the line.
      const cap = 10 / screenZoom;
      if (ly >= 0 && ly <= 1.5 * cap && Math.abs(lx) <= estimateTextWidth(g.label, cap) / 2) main = 0;
    }
  }
  const hasExtensionLines =
    entity.dimType === 'linear' ||
    entity.dimType === 'aligned' ||
    entity.dimType === 'angular' ||
    entity.dimType === 'arcLength';
  let ext = Infinity;
  if (g.ext1Start && g.ext1End) {
    const d1 = distPointToSegment(p, g.ext1Start, g.ext1End);
    if (hasExtensionLines) ext = Math.min(ext, d1);
    else main = Math.min(main, d1);
  }
  if (g.ext2Start && g.ext2End) {
    const d2 = distPointToSegment(p, g.ext2Start, g.ext2End);
    if (hasExtensionLines) ext = Math.min(ext, d2);
    else main = Math.min(main, d2);
  }
  // The extension arc of a radius or diameter is an extension line: geometry right under it keeps the click.
  for (const arc of g.arcExtensions ?? []) ext = Math.min(ext, closestPointOnArc(p, arc).dist);
  return { main, ext };
}

export function entityDistanceToPoint(entity: CadEntity, p: Point2D, doc: CadDocument, depth = 0): number {
  if (depth > MAX_BLOCK_RECURSION_DEPTH) return Infinity;
  switch (entity.type) {
    case 'line':
      return distPointToSegment(p, entity.p1, entity.p2);
    case 'polyline': {
      const pieces = getCachedPolylinePieces(entity);
      if (pieces.length === 0) {
        return entity.vertices[0] ? dist(p, entity.vertices[0]) : Infinity;
      }
      let best = Infinity;
      for (const pc of pieces) {
        const d = pc.kind === 'line'
          ? distPointToSegment(p, pc.p1, pc.p2)
          : closestPointOnArc(p, pc.arc).dist;
        if (d < best) best = d;
      }
      return best;
    }
    case 'circle':
      return closestPointOnCircle(p, entity).dist;
    case 'arc':
      return closestPointOnArc(p, entity).dist;
    case 'ellipse':
      return closestDistToEllipse(p, entity);
    case 'spline': {
      const pts = getCachedSplinePoints(entity, 12);
      let best = Infinity;
      for (let i = 0; i < pts.length - 1; i++) {
        const d = distPointToSegment(p, pts[i], pts[i + 1]);
        if (d < best) best = d;
      }
      return best;
    }
    case 'xline': {
      const p2 = { x: entity.origin.x + entity.dir.x, y: entity.origin.y + entity.dir.y };
      const proj = projectPointOnLine(p, entity.origin, p2);
      return dist(p, proj.point);
    }
    case 'ray': {
      const p2 = { x: entity.origin.x + entity.dir.x, y: entity.origin.y + entity.dir.y };
      const proj = projectPointOnLine(p, entity.origin, p2);
      if (proj.t < 0) return dist(p, entity.origin);
      return dist(p, proj.point);
    }
    case 'point':
      return dist(p, entity.position);
    case 'text':
    case 'mtext': {
      const bb = entityBBox(entity, doc);
      if (bboxContainsPoint(bb, p)) return 0;
      const cx = Math.max(bb.minX, Math.min(p.x, bb.maxX));
      const cy = Math.max(bb.minY, Math.min(p.y, bb.maxY));
      return Math.hypot(p.x - cx, p.y - cy);
    }
    case 'hatch': {
      // Hit if inside outer loop (odd parity across loops) or close to any boundary edge
      let insideCount = 0;
      let bestEdge = Infinity;
      for (const loop of entity.loops) {
        if (pointInPolygon(p, loop)) insideCount++;
        for (let i = 0; i < loop.length; i++) {
          const d = distPointToSegment(p, loop[i], loop[(i + 1) % loop.length]);
          if (d < bestEdge) bestEdge = d;
        }
      }
      if (insideCount % 2 === 1) return Math.min(bestEdge, 0.5);
      return bestEdge;
    }
    case 'dimension': {
      const { main, ext } = dimensionDistanceParts(entity, p, doc);
      return Math.min(main, ext);
    }
    case 'leader': {
      let best = Infinity;
      for (const branch of [entity.points, ...(entity.extraLeaders ?? [])]) {
        for (let i = 0; i < branch.length - 1; i++) {
          best = Math.min(best, distPointToSegment(p, branch[i], branch[i + 1]));
        }
      }
      if (entity.text && entity.points.length > 0) {
        const th = Math.max(0.1, entity.textHeight || 2.5);
        // The text box as it is drawn, on its side of the last point and turned with a rotated UCS.
        const corners = leaderTextCorners(entity, th);
        if (corners) {
          if (pointInPolygon(p, corners)) best = 0;
          for (let i = 0; i < 4; i++) best = Math.min(best, distPointToSegment(p, corners[i], corners[(i + 1) % 4]));
        }
      }
      return best;
    }
    case 'donut': {
      const d = dist(p, entity.center);
      if (d >= entity.innerRadius && d <= entity.outerRadius) return 0;
      return Math.min(Math.abs(d - entity.innerRadius), Math.abs(d - entity.outerRadius));
    }
    case 'wipeout': {
      if (entity.points.length >= 3 && pointInPolygon(p, entity.points)) return 0.5;
      let best = Infinity;
      for (let i = 0; i < entity.points.length; i++) {
        best = Math.min(best, distPointToSegment(p, entity.points[i], entity.points[(i + 1) % entity.points.length]));
      }
      return best;
    }
    case 'image':
    case 'pdfunderlay':
      // A click on the cut-away part of a clipped picture misses it (billede-placering-01).
      return distanceToOutline(underlayVisibleOutline(entity), p);
    case 'table': {
      const bb = entityBBox(entity, doc);
      if (bboxContainsPoint(bb, p)) return 0;
      const cx = Math.max(bb.minX, Math.min(p.x, bb.maxX));
      const cy = Math.max(bb.minY, Math.min(p.y, bb.maxY));
      return Math.hypot(p.x - cx, p.y - cy);
    }
    case 'mline': {
      if (entity.joints?.length || entity.openings?.length) {
        let nearest = Infinity;
        for (const [a,b] of wallSegments(entity,doc)) nearest = Math.min(nearest,distPointToSegment(p,a,b));
        return nearest;
      }
      const { left, right } = computeMLineOutlines(entity.points, entity.width, entity.justification, entity.closed);
      let best = Infinity;
      for (const arr of [left, right]) {
        const count = entity.closed ? arr.length : arr.length - 1;
        for (let i = 0; i < count; i++) {
          best = Math.min(best, distPointToSegment(p, arr[i], arr[(i + 1) % arr.length]));
        }
      }
      if (!entity.closed && entity.caps && left.length >= 2 && right.length >= 2) {
        best = Math.min(best, distPointToSegment(p, left[0], right[0]));
        best = Math.min(best, distPointToSegment(p, left[left.length - 1], right[right.length - 1]));
      }
      return best;
    }
    case 'insert': {
      let children = resolveInsertEntities(entity, doc);
      if (entity.clipPolygon && entity.clipPolygon.length >= 3) {
        children = clipEntitiesToPolygon(children, entity.clipPolygon, doc);
      }
      if (children.length === 0) {
        if (entity.clipPolygon && entity.clipPolygon.length >= 3 && !pointInPolygon(p, entity.clipPolygon)) {
          return Infinity;
        }
        return dist(p, entity.position);
      }
      let best = Infinity;
      for (const c of children) {
        if (!isEntityVisible(c, doc)) continue;
        best = Math.min(best, entityDistanceToPoint(c, p, doc, depth + 1));
      }
      return best;
    }
    case 'gradient':
    case 'region': {
      let best = Infinity;
      for (const loop of entity.loops) {
        if (loop.length >= 3 && pointInPolygon(p, loop)) return 0;
        for (let i = 0; i < loop.length; i++) {
          best = Math.min(best, distPointToSegment(p, loop[i], loop[(i + 1) % loop.length]));
        }
      }
      return best;
    }
    case 'tolerance': {
      const bb = entityBBox(entity, doc);
      if (p.x >= bb.minX && p.x <= bb.maxX && p.y >= bb.minY && p.y <= bb.maxY) return 0;
      return dist(p, entity.position);
    }
    case 'arctext': {
      const onArc = closestPointOnArc(p, {
        center: entity.center,
        radius: entity.radius,
        startAngle: entity.startAngle,
        endAngle: entity.endAngle,
        clockwise: false,
      }).dist;
      // The letters themselves pick the arc text too (svg-folie-uden-ark-01), in the boxes its extents use.
      let best = onArc;
      const hw = Math.max(entity.height * TEXT_CHAR_WIDTH * 0.5, 1e-4);
      const down = -entity.height * TEXT_DESCENT;
      const up = entity.height * TEXT_ASCENT;
      for (const g of arctextGlyphs(entity)) {
        const ux = Math.cos(g.rotation);
        const uy = Math.sin(g.rotation);
        const dx = p.x - g.pos.x;
        const dy = p.y - g.pos.y;
        const along = dx * ux + dy * uy;
        const across = -dx * uy + dy * ux;
        const ox = Math.max(0, Math.abs(along) - hw);
        const oy = Math.max(0, down - across, across - up);
        best = Math.min(best, Math.hypot(ox, oy));
      }
      return best;
    }
    case 'xref': {
      if (entity.loaded && entity.entities.length > 0) {
        const m = matBlockTransform(entity.position, entity.rotation, entity.scaleX, entity.scaleY, { x: 0, y: 0 });
        let children = entity.entities.map((ch) => transformEntityByMatrix(ch, m));
        if (entity.clipPolygon && entity.clipPolygon.length >= 3) {
          children = clipEntitiesToPolygon(children, entity.clipPolygon, doc);
        }
        const xdoc = xrefChildDoc(doc, entity);
        let best = Infinity;
        for (const c of children) {
          if (!isEntityVisible(c, xdoc)) continue;
          best = Math.min(best, entityDistanceToPoint(c, p, xdoc, depth + 1));
        }
        if (Number.isFinite(best)) return best;
        if (entity.clipPolygon && entity.clipPolygon.length >= 3 && !pointInPolygon(p, entity.clipPolygon)) {
          return Infinity;
        }
      }
      const bb = entityBBox(entity, doc);
      if (isBBoxValid(bb)) {
        const edges: [Point2D, Point2D][] = [
          [{ x: bb.minX, y: bb.minY }, { x: bb.maxX, y: bb.minY }],
          [{ x: bb.maxX, y: bb.minY }, { x: bb.maxX, y: bb.maxY }],
          [{ x: bb.maxX, y: bb.maxY }, { x: bb.minX, y: bb.maxY }],
          [{ x: bb.minX, y: bb.maxY }, { x: bb.minX, y: bb.minY }],
        ];
        return Math.min(dist(p, entity.position), ...edges.map(([a, b]) => distPointToSegment(p, a, b)));
      }
      return dist(p, entity.position);
    }
  }
}

/**
 * Origin-invariant geometric crossing tolerance: combines local feature scale (1e-12 * localSize)
 * with IEEE-754 coordinate representation ULP jitter (16 * Number.EPSILON * absCoord) so large
 * georeferenced coordinates (e.g. X=1e9, Y=6.2e9) never bloat tolerances into macroscopic hits.
 */
function crossingTol(localSize: number, absCoord: number): number {
  return Math.max(1e-12 * Math.max(1, localSize), 16 * Number.EPSILON * Math.max(1, absCoord));
}

/**
 * AutoCAD Box Selection test:
 * - Window (left-to-right, blue): entity must be COMPLETELY enclosed inside box.
 * - Crossing (right-to-left, green): entity is enclosed OR crosses the box.
 */
function isAngleOnArcSweep(
  angle: number,
  startAngle: number,
  endAngle: number,
  clockwise?: boolean,
  tol = 1e-9,
): boolean {
  const a = normalizeAngle(angle);
  const s = normalizeAngle(startAngle);
  const e = normalizeAngle(endAngle);
  const from = clockwise ? e : s;
  const to = clockwise ? s : e;
  const sweep = arcSweepCCW(from, to);
  if (sweep < 1e-9 || sweep >= TWO_PI - 1e-9) return true;
  const da = normalizeAngle(a - from);
  return da <= sweep + tol || da >= TWO_PI - tol;
}

function arcIntersectsRect(
  center: Point2D,
  radius: number,
  startAngle: number,
  endAngle: number,
  clockwise: boolean | undefined,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
): boolean {
  const absCoord = Math.max(
    1,
    Math.abs(center.x),
    Math.abs(center.y),
    Math.abs(minX),
    Math.abs(minY),
    Math.abs(maxX),
    Math.abs(maxY),
  );
  const eps = crossingTol(radius, absCoord);
  const angTol = Math.max(1e-9, eps / Math.max(radius, 1e-12));
  const ptInRect = (px: number, py: number) =>
    px >= minX - eps && px <= maxX + eps && py >= minY - eps && py <= maxY + eps;

  // 1. Arc endpoints inside rect (runs before degenerate checks so start & end endpoints always hit!)
  const pStart = polarPoint(center, radius, startAngle);
  const pEnd = polarPoint(center, radius, endAngle);
  if (ptInRect(pStart.x, pStart.y) || ptInRect(pEnd.x, pEnd.y)) return true;

  // 2. Point-in-rim test at box center (handles 0D zero-area crossing picks cleanly)
  const midX = (minX + maxX) * 0.5;
  const midY = (minY + maxY) * 0.5;
  if (
    Math.abs(Math.hypot(midX - center.x, midY - center.y) - radius) <= eps &&
    isAngleOnArcSweep(Math.atan2(midY - center.y, midX - center.x), startAngle, endAngle, clockwise, angTol)
  ) {
    return true;
  }
  if (maxX === minX && maxY === minY) return false;

  // 3. Cardinal extremes on the arc inside rect
  for (const ang of [0, Math.PI * 0.5, Math.PI, Math.PI * 1.5]) {
    if (isAngleOnArcSweep(ang, startAngle, endAngle, clockwise, angTol)) {
      const cp = polarPoint(center, radius, ang);
      if (ptInRect(cp.x, cp.y)) return true;
    }
  }

  // 4. Exact analytical intersections of the 4 rectangle edges with the true circle
  for (const ex of [minX, maxX]) {
    const dx = ex - center.x;
    const adx = Math.abs(dx);
    if (adx <= radius + eps) {
      const dy = adx >= radius ? 0 : Math.sqrt(Math.max(0, (radius - adx) * (radius + adx)));
      const ys = dy > 1e-12 ? [center.y + dy, center.y - dy] : [center.y];
      for (const py of ys) {
        if (py >= minY - eps && py <= maxY + eps) {
          if (isAngleOnArcSweep(Math.atan2(py - center.y, ex - center.x), startAngle, endAngle, clockwise, angTol)) {
            return true;
          }
        }
      }
    }
  }
  for (const ey of [minY, maxY]) {
    const dy = ey - center.y;
    const ady = Math.abs(dy);
    if (ady <= radius + eps) {
      const dx = ady >= radius ? 0 : Math.sqrt(Math.max(0, (radius - ady) * (radius + ady)));
      const xs = dx > 1e-12 ? [center.x + dx, center.x - dx] : [center.x];
      for (const px of xs) {
        if (px >= minX - eps && px <= maxX + eps) {
          if (isAngleOnArcSweep(Math.atan2(ey - center.y, px - center.x), startAngle, endAngle, clockwise, angTol)) {
            return true;
          }
        }
      }
    }
  }
  return false;
}

function ellipseIntersectsRect(
  entity: Extract<CadEntity, { type: 'ellipse' }>,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
): boolean {
  if (entity.rx <= 1e-12 || entity.ry <= 1e-12) return false;
  const rMax = Math.max(entity.rx, entity.ry);
  const rMin = Math.min(entity.rx, entity.ry);
  const absCoord = Math.max(
    1,
    Math.abs(entity.center.x),
    Math.abs(entity.center.y),
    Math.abs(minX),
    Math.abs(minY),
    Math.abs(maxX),
    Math.abs(maxY),
  );
  const eps = crossingTol(rMax, absCoord);
  const ptInRect = (px: number, py: number) =>
    px >= minX - eps && px <= maxX + eps && py >= minY - eps && py <= maxY + eps;
  const isPartial = entity.startAngle !== undefined && entity.endAngle !== undefined;
  // Exact local angular tolerance at parameter t: d(arcLen)/dt = hypot(rx*sin(t), ry*cos(t))
  // avoids inflating angle tolerance by rx/ry on high-aspect partial ellipses!
  const onParam = (t: number) => {
    if (!isPartial) return true;
    const speed = Math.hypot(entity.rx * Math.sin(t), entity.ry * Math.cos(t));
    const localAngTol = Math.max(1e-9, eps / Math.max(speed, 1e-12));
    return isAngleOnArcSweep(t, entity.startAngle!, entity.endAngle!, false, localAngTol);
  };

  const cosR = Math.cos(-entity.rotation);
  const sinR = Math.sin(-entity.rotation);
  const toUnit = (p: Point2D): Point2D => {
    const dx = p.x - entity.center.x;
    const dy = p.y - entity.center.y;
    return {
      x: (dx * cosR - dy * sinR) / entity.rx,
      y: (dx * sinR + dy * cosR) / entity.ry,
    };
  };
  const isUnitPointOnRim = (u: Point2D): boolean => {
    const gradNorm = 2 * Math.hypot(u.x / entity.rx, u.y / entity.ry);
    if (gradNorm <= 1e-18) return false;
    const fVal = u.x * u.x + u.y * u.y - 1;
    return Math.abs(fVal) / gradNorm <= eps && onParam(Math.atan2(u.y, u.x));
  };

  // 1. Endpoints (for partial ellipse) + cardinal & rotated X/Y extrema inside rect
  const cosRot = Math.cos(entity.rotation);
  const sinRot = Math.sin(entity.rotation);
  const tx = Math.atan2(-entity.ry * sinRot, entity.rx * cosRot);
  const ty = Math.atan2(entity.ry * cosRot, entity.rx * sinRot);
  const testAngles = isPartial
    ? [entity.startAngle!, entity.endAngle!, 0, Math.PI * 0.5, Math.PI, Math.PI * 1.5, tx, tx + Math.PI, ty, ty + Math.PI]
    : [0, Math.PI * 0.5, Math.PI, Math.PI * 1.5, tx, tx + Math.PI, ty, ty + Math.PI];
  for (const t of testAngles) {
    if (!onParam(t)) continue;
    const p = pointOnEllipse(entity, t);
    if (ptInRect(p.x, p.y)) return true;
  }

  // 2. Center-of-box Euclidean rim distance check (handles 0D zero-area picks cleanly)
  if (isUnitPointOnRim(toUnit({ x: (minX + maxX) * 0.5, y: (minY + maxY) * 0.5 }))) {
    return true;
  }
  if (maxX === minX && maxY === minY) return false;

  // 3. Exact normalized-direction line-circle intersection on all 4 rect edges (scale-free: never underflows on tiny boxes vs huge ellipses!)
  const corners: Point2D[] = [
    { x: minX, y: minY },
    { x: maxX, y: minY },
    { x: maxX, y: maxY },
    { x: minX, y: maxY },
  ];
  for (let i = 0; i < 4; i++) {
    const q0 = toUnit(corners[i]);
    const q1 = toUnit(corners[(i + 1) % 4]);
    const dqX = q1.x - q0.x;
    const dqY = q1.y - q0.y;
    const segLenU = Math.hypot(dqX, dqY);
    if (segLenU === 0) continue;
    const ux = dqX / segLenU;
    const uy = dqY / segLenU;
    // Unit-speed line q(s) = q0 + s * u, s in [0, segLenU]; quadratic s^2 + 2*halfB*s + C = 0
    const halfB = q0.x * ux + q0.y * uy;
    const C = q0.x * q0.x + q0.y * q0.y - 1;
    const f1 = q1.x * q1.x + q1.y * q1.y - 1;
    const disc = halfB * halfB - C;
    if (disc >= 0) {
      const sq = Math.sqrt(disc);
      for (const s of sq > 0 ? [-halfB - sq, -halfB + sq] : [-halfB]) {
        if (s >= 0 && s <= segLenU) {
          if (onParam(Math.atan2(q0.y + s * uy, q0.x + s * ux))) return true;
        } else {
          // Verify true world-space Euclidean rim distance at clamped edge endpoint (avoids minor-axis tolerance inflation!)
          const sc = s < 0 ? 0 : segLenU;
          if (isUnitPointOnRim({ x: q0.x + sc * ux, y: q0.y + sc * uy })) return true;
        }
      }
    } else if ((C <= 0 && f1 >= 0) || (C >= 0 && f1 <= 0)) {
      const denom = C - f1;
      const frac = Math.abs(denom) > 0 ? Math.max(0, Math.min(1, C / denom)) : 0.5;
      const sc = frac * segLenU;
      if (onParam(Math.atan2(q0.y + sc * uy, q0.x + sc * ux))) return true;
    } else {
      // Closest point on edge to ellipse rim within exact Euclidean world tolerance eps
      const sc = Math.max(0, Math.min(segLenU, -halfB));
      if (isUnitPointOnRim({ x: q0.x + sc * ux, y: q0.y + sc * uy })) return true;
    }
  }
  return false;
}

/** Exact local Liang-Barsky crossing test for infinite XLINE (`tMin = -Infinity`) or half-line RAY (`tMin = 0`). */
function infiniteOrRayIntersectsRect(
  origin: Point2D,
  dir: Point2D,
  isRay: boolean,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
): boolean {
  const dLen = Math.hypot(dir.x, dir.y);
  if (dLen <= 1e-18) {
    const eps = crossingTol(1, Math.max(1, Math.abs(origin.x), Math.abs(origin.y), Math.abs(minX), Math.abs(maxX), Math.abs(minY), Math.abs(maxY)));
    return origin.x >= minX - eps && origin.x <= maxX + eps && origin.y >= minY - eps && origin.y <= maxY + eps;
  }
  const dx = dir.x / dLen;
  const dy = dir.y / dLen;
  const absX = Math.max(1, Math.abs(origin.x), Math.abs(minX), Math.abs(maxX));
  const absY = Math.max(1, Math.abs(origin.y), Math.abs(minY), Math.abs(maxY));
  const localSpan = Math.max(1, maxX - minX, maxY - minY);
  const epsX = Math.max(1e-12 * localSpan, 16 * Number.EPSILON * absX);
  const epsY = Math.max(1e-12 * localSpan, 16 * Number.EPSILON * absY);
  const ex0 = minX - origin.x - epsX;
  const ex1 = maxX - origin.x + epsX;
  const ey0 = minY - origin.y - epsY;
  const ey1 = maxY - origin.y + epsY;

  let t0 = isRay ? 0 : -Infinity;
  let t1 = Infinity;
  if (dx === 0) {
    if (0 < ex0 || 0 > ex1) return false;
  } else {
    let tx0 = ex0 / dx;
    let tx1 = ex1 / dx;
    if (tx0 > tx1) {
      const tmp = tx0;
      tx0 = tx1;
      tx1 = tmp;
    }
    if (tx0 > t0) t0 = tx0;
    if (tx1 < t1) t1 = tx1;
    if (t0 > t1) return false;
  }
  if (dy === 0) {
    if (0 < ey0 || 0 > ey1) return false;
  } else {
    let ty0 = ey0 / dy;
    let ty1 = ey1 / dy;
    if (ty0 > ty1) {
      const tmp = ty0;
      ty0 = ty1;
      ty1 = tmp;
    }
    if (ty0 > t0) t0 = ty0;
    if (ty1 < t1) t1 = ty1;
    if (t0 > t1) return false;
  }
  return t0 <= t1;
}

/** Test whether an even-odd polygon loop collection (HATCH/GRADIENT/REGION/WIPEOUT) crosses or covers any part of `box`. */
function loopsIntersectRect(loops: readonly Point2D[][], box: BBox): boolean {
  const validLoops = loops.filter((l) => l.length >= 2);
  if (validLoops.length === 0) return false;
  // 1. Any boundary edge crosses or enters the box
  for (const loop of validLoops) {
    for (let i = 0; i < loop.length; i++) {
      if (segmentIntersectsRect(loop[i], loop[(i + 1) % loop.length], box.minX, box.minY, box.maxX, box.maxY)) {
        return true;
      }
    }
  }
  // 2. Any box sample point (center or 4 corners) lies inside the filled even-odd region (excluding island holes!)
  const closedLoops = validLoops.filter((l) => l.length >= 3);
  if (closedLoops.length === 0) return false;
  const samples: Point2D[] = [
    { x: (box.minX + box.maxX) * 0.5, y: (box.minY + box.maxY) * 0.5 },
    { x: box.minX, y: box.minY },
    { x: box.maxX, y: box.minY },
    { x: box.maxX, y: box.maxY },
    { x: box.minX, y: box.maxY },
  ];
  for (const pt of samples) {
    let insideCount = 0;
    for (const loop of closedLoops) {
      if (pointInPolygon(pt, loop)) insideCount++;
    }
    if ((insideCount & 1) === 1) return true;
  }
  return false;
}

function orientedBoxCorners(
  origin: Point2D,
  angle: number,
  x0: number,
  x1: number,
  y0: number,
  y1: number,
): Point2D[] {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const toW = (lx: number, ly: number): Point2D => ({
    x: origin.x + lx * c - ly * s,
    y: origin.y + lx * s + ly * c,
  });
  return [toW(x0, y0), toW(x1, y0), toW(x1, y1), toW(x0, y1)];
}

/**
 * Detect whether an entity (or nested unclipped visible INSERT / loaded XREF) contains any
 * VISIBLE, UNCLIPPED unbounded XLINE/RAY child.
 * Skips hidden/off/frozen children and stops at any nested `clipPolygon` (since clipping bounds the line!).
 */
export function entityHasUnboundedDescendant(
  entity: CadEntity,
  doc: CadDocument,
  visitedBlocks = new Set<string>(),
  parentInsertLayer?: string,
): boolean {
  const effectiveEntity =
    parentInsertLayer && entity.layer === '0' ? { ...entity, layer: parentInsertLayer } : entity;
  if (!isEntityVisible(effectiveEntity, doc)) return false;
  if (entity.type === 'xline' || entity.type === 'ray') return true;
  if (entity.type === 'insert') {
    if (entity.clipPolygon && entity.clipPolygon.length >= 3) return false;
    const key = entity.blockName.toLowerCase();
    if (visitedBlocks.has(key)) return false;
    const blk =
      doc.blocks[entity.blockName] ??
      Object.values(doc.blocks).find((b) => b.name.toLowerCase() === key);
    if (!blk) return false;
    const nextVisited = new Set(visitedBlocks);
    nextVisited.add(key);
    // Respect dynamic block visibility state (matching resolveInsertEntities) so inactive states' XLINE/RAYs don't poison Window selection!
    let sourceEntities = blk.entities;
    const visState = entity.dynamicValues?.visibilityState;
    if (visState !== undefined) {
      const visParam = (blk.dynamicParams ?? []).find((p) => p.kind === 'visibility' && p.states);
      const stateIndices = visParam?.states?.[visState];
      if (stateIndices) {
        const allowed = new Set<number>(stateIndices);
        sourceEntities = blk.entities.filter((_, idx) => allowed.has(idx));
      }
    }
    for (const ch of sourceEntities) {
      if (entityHasUnboundedDescendant(ch, doc, nextVisited, effectiveEntity.layer)) return true;
    }
    return false;
  }
  if (entity.type === 'xref') {
    if (!entity.loaded) return false;
    if (entity.clipPolygon && entity.clipPolygon.length >= 3) return false;
    for (const ch of entity.entities) {
      if (entityHasUnboundedDescendant(ch, doc, visitedBlocks)) return true;
    }
  }
  return false;
}

/** World-space placeholder/clip frame corners for an XREF (exact match with `drawXrefFrame`). */
function xrefFrameCorners(entity: XrefEntity, doc: CadDocument, depth = 0): Point2D[] {
  if (depth > 8) return [];
  if (entity.clipPolygon && entity.clipPolygon.length >= 3) {
    return entity.clipPolygon;
  }
  if (entity.entities.length === 0) return [];
  const m = matBlockTransform(entity.position, entity.rotation, entity.scaleX, entity.scaleY, { x: 0, y: 0 });
  const xdoc = xrefChildDoc(doc, entity);
  let lbb = emptyBBox();
  for (const ch of entity.entities) {
    if (ch.type === 'xline' || ch.type === 'ray') continue;
    const cb = entityBBox(ch, xdoc, depth + 1, true, false, true);
    if (isBBoxValid(cb)) lbb = bboxUnion(lbb, cb);
  }
  if (!isBBoxValid(lbb)) return [];
  return [
    { x: lbb.minX, y: lbb.minY },
    { x: lbb.maxX, y: lbb.minY },
    { x: lbb.maxX, y: lbb.maxY },
    { x: lbb.minX, y: lbb.maxY },
  ].map((p) => matApply(m, p));
}

export function entityMatchesBox(
  entity: CadEntity,
  box: BBox,
  crossing: boolean,
  doc: CadDocument,
  depth = 0,
  precomputedBBox?: BBox,
): boolean {
  if (depth > 8) return false;
  // Handle unbounded XLINE / RAY BEFORE bbox pre-rejection (their entityBBox only stores their origin point!)
  if (entity.type === 'xline' || entity.type === 'ray') {
    if (!crossing) return false;
    return infiniteOrRayIntersectsRect(
      entity.origin,
      entity.dir,
      entity.type === 'ray',
      box.minX,
      box.minY,
      box.maxX,
      box.maxY,
    );
  }
  // Unbounded XLINE/RAY inside an unclipped INSERT or loaded XREF can never fit inside a finite Window box,
  // and must bypass finite bbox pre-rejection for Crossing selection!
  const hasUnclippedUnbounded =
    (entity.type === 'insert' || (entity.type === 'xref' && entity.loaded)) &&
    !(entity.clipPolygon && entity.clipPolygon.length >= 3) &&
    mayContainConstructionLine(entity, doc) &&
    entityHasUnboundedDescendant(entity, doc);
  if (hasUnclippedUnbounded && !crossing) return false;
  const bypassBBoxForUnbounded = crossing && hasUnclippedUnbounded;

  const eb = precomputedBBox ?? entityBBox(entity, doc);
  if (!bypassBBoxForUnbounded) {
    if (!isBBoxValid(eb)) return false;
    if (!crossing) {
      return bboxContainsBBox(box, eb);
    }
    const bbLocal = Math.max(eb.maxX - eb.minX, eb.maxY - eb.minY, box.maxX - box.minX, box.maxY - box.minY);
    const bbCoord = Math.max(
      1,
      Math.abs(box.minX),
      Math.abs(box.minY),
      Math.abs(box.maxX),
      Math.abs(box.maxY),
      Math.abs(eb.minX),
      Math.abs(eb.minY),
      Math.abs(eb.maxX),
      Math.abs(eb.maxY),
    );
    const bbEps = crossingTol(bbLocal, bbCoord);
    if (
      box.maxX < eb.minX - bbEps ||
      box.minX > eb.maxX + bbEps ||
      box.maxY < eb.minY - bbEps ||
      box.minY > eb.maxY + bbEps
    ) {
      return false;
    }
    if (bboxContainsBBox(box, eb)) return true;
  }
  const bbCoord = Math.max(
    1,
    Math.abs(box.minX),
    Math.abs(box.minY),
    Math.abs(box.maxX),
    Math.abs(box.maxY),
    isBBoxValid(eb) ? Math.abs(eb.minX) : 0,
    isBBoxValid(eb) ? Math.abs(eb.minY) : 0,
    isBBoxValid(eb) ? Math.abs(eb.maxX) : 0,
    isBBoxValid(eb) ? Math.abs(eb.maxY) : 0,
  );

  // Accurate real-geometry crossing test across all entity types
  switch (entity.type) {
    case 'point': {
      const pEps = crossingTol(1, bbCoord);
      return (
        entity.position.x >= box.minX - pEps &&
        entity.position.x <= box.maxX + pEps &&
        entity.position.y >= box.minY - pEps &&
        entity.position.y <= box.maxY + pEps
      );
    }
    case 'line':
      return segmentIntersectsRect(entity.p1, entity.p2, box.minX, box.minY, box.maxX, box.maxY);
    case 'polyline': {
      const pieces = decomposePolyline(entity.vertices, entity.closed);
      for (const pc of pieces) {
        if (pc.kind === 'line') {
          if (segmentIntersectsRect(pc.p1, pc.p2, box.minX, box.minY, box.maxX, box.maxY)) return true;
        } else {
          if (
            arcIntersectsRect(
              pc.arc.center,
              pc.arc.radius,
              pc.arc.startAngle,
              pc.arc.endAngle,
              pc.arc.clockwise,
              box.minX,
              box.minY,
              box.maxX,
              box.maxY,
            )
          ) {
            return true;
          }
        }
      }
      if (entity.width && entity.width > 1e-6 && pieces.length > 0) {
        const sampled: Point2D[] = [];
        for (const pc of pieces) {
          if (pc.kind === 'line') {
            if (sampled.length === 0) sampled.push(pc.p1);
            sampled.push(pc.p2);
          } else {
            const pts = sampleArc(pc.arc, 12);
            for (let si = sampled.length > 0 ? 1 : 0; si < pts.length; si++) sampled.push(pts[si]);
          }
        }
        const ribbon = buildWidePolylineRibbonLoops(sampled, entity.width, entity.closed);
        if (ribbon.length > 0 && loopsIntersectRect(ribbon, box)) return true;
      }
      return false;
    }
    case 'text': {
      const rs = resolveLeaderTextStyle(doc, entity);
      const effH = effectiveTextHeight(doc, entity);
      const corners = textShownCorners(
        effH === entity.height ? entity : { ...entity, height: effH },
        rs.widthFactor,
        rs.obliqueDeg,
        rs,
      );
      return loopsIntersectRect([corners], box);
    }
    case 'mtext': {
      const effH = effectiveTextHeight(doc, entity);
      const effW = effectiveMTextWidth(doc, entity);
      const corners = mtextShownCorners(entity, effH, effW);
      return loopsIntersectRect([corners], box);
    }
    case 'circle': {
      const cCoord = Math.max(
        1,
        Math.abs(entity.center.x),
        Math.abs(entity.center.y),
        Math.abs(box.minX),
        Math.abs(box.minY),
        Math.abs(box.maxX),
        Math.abs(box.maxY),
      );
      const cEps = crossingTol(entity.radius, cCoord);
      const rx0 = box.minX - entity.center.x;
      const rx1 = box.maxX - entity.center.x;
      const ry0 = box.minY - entity.center.y;
      const ry1 = box.maxY - entity.center.y;
      const qx = Math.max(rx0, Math.min(0, rx1));
      const qy = Math.max(ry0, Math.min(0, ry1));
      const minD = Math.hypot(qx, qy);
      if (minD > entity.radius + cEps) return false;
      // Make sure box isn't strictly inside circle without touching rim
      const fx = Math.max(Math.abs(rx0), Math.abs(rx1));
      const fy = Math.max(Math.abs(ry0), Math.abs(ry1));
      const maxD = Math.hypot(fx, fy);
      return maxD >= entity.radius - cEps;
    }
    case 'donut': {
      const cCoord = Math.max(
        1,
        Math.abs(entity.center.x),
        Math.abs(entity.center.y),
        Math.abs(box.minX),
        Math.abs(box.minY),
        Math.abs(box.maxX),
        Math.abs(box.maxY),
      );
      const cEps = crossingTol(entity.outerRadius, cCoord);
      const rx0 = box.minX - entity.center.x;
      const rx1 = box.maxX - entity.center.x;
      const ry0 = box.minY - entity.center.y;
      const ry1 = box.maxY - entity.center.y;
      const qx = Math.max(rx0, Math.min(0, rx1));
      const qy = Math.max(ry0, Math.min(0, ry1));
      const minD = Math.hypot(qx, qy);
      if (minD > entity.outerRadius + cEps) return false;
      const fx = Math.max(Math.abs(rx0), Math.abs(rx1));
      const fy = Math.max(Math.abs(ry0), Math.abs(ry1));
      const maxD = Math.hypot(fx, fy);
      return maxD >= entity.innerRadius - cEps;
    }
    case 'arc':
      return arcIntersectsRect(
        entity.center,
        entity.radius,
        entity.startAngle,
        entity.endAngle,
        entity.clockwise,
        box.minX,
        box.minY,
        box.maxX,
        box.maxY,
      );
    case 'arctext': {
      const glyphs = arctextGlyphs(entity);
      if (glyphs.length === 0) return false;
      const hw = Math.max(entity.height * TEXT_CHAR_WIDTH * 0.5, 1e-4);
      const hDown = -entity.height * TEXT_DESCENT;
      const hUp = entity.height * TEXT_ASCENT;
      for (const g of glyphs) {
        const obb = orientedBoxCorners(g.pos, g.rotation, -hw, hw, hDown, hUp);
        if (loopsIntersectRect([obb], box)) return true;
      }
      return false;
    }
    case 'spline': {
      const pts = sampleSplineEntity(entity, 10);
      for (let i = 0; i < pts.length - 1; i++) {
        if (segmentIntersectsRect(pts[i], pts[i + 1], box.minX, box.minY, box.maxX, box.maxY)) return true;
      }
      return false;
    }
    case 'ellipse':
      return ellipseIntersectsRect(entity, box.minX, box.minY, box.maxX, box.maxY);
    case 'hatch':
    case 'gradient':
    case 'region':
      return loopsIntersectRect(entity.loops, box);
    case 'wipeout':
      return loopsIntersectRect([entity.points], box);
    case 'mline': {
      if (entity.joints?.length || entity.openings?.length) {
        return wallSegments(entity,doc).some(([a,b]) => segmentIntersectsRect(a,b,box.minX,box.minY,box.maxX,box.maxY));
      }
      const { left, right } = computeMLineOutlines(entity.points, entity.width, entity.justification, entity.closed);
      for (const arr of [left, right]) {
        const count = entity.closed ? arr.length : arr.length - 1;
        for (let i = 0; i < count; i++) {
          if (segmentIntersectsRect(arr[i], arr[(i + 1) % arr.length], box.minX, box.minY, box.maxX, box.maxY)) {
            return true;
          }
        }
      }
      if (!entity.closed && entity.caps && left.length > 0 && right.length > 0) {
        if (segmentIntersectsRect(left[0], right[0], box.minX, box.minY, box.maxX, box.maxY)) return true;
        if (segmentIntersectsRect(left[left.length - 1], right[right.length - 1], box.minX, box.minY, box.maxX, box.maxY)) {
          return true;
        }
      }
      return false;
    }
    case 'leader': {
      const arrSize = entity.arrowSize ?? doc.dimStyle.arrowSize;
      for (const branch of [entity.points, ...(entity.extraLeaders ?? [])]) {
        for (let i = 0; i < branch.length - 1; i++) {
          if (segmentIntersectsRect(branch[i], branch[i + 1], box.minX, box.minY, box.maxX, box.maxY)) return true;
        }
        // Include filled leader arrowhead triangle matching canvasRenderer drawDimTick
        if (branch.length >= 2 && arrSize > 1e-6 && dist(branch[0], branch[1]) > 1e-6) {
          const arrowTri = makeArrowTriangle(branch[0], angleBetweenPoints(branch[0], branch[1]), arrSize);
          if (loopsIntersectRect([arrowTri], box)) return true;
        }
      }
      if (entity.text && entity.points.length > 0) {
        const rs = resolveLeaderTextStyle(doc, entity);
        const th = Math.max(0.1, effectiveLeaderTextHeight(doc, entity) || 2.5);
        const corners = leaderTextCorners(entity, th, rs);
        if (corners && loopsIntersectRect([corners], box)) return true;
      }
      return false;
    }
    case 'dimension': {
      const g = computeDimensionGeometry(entity, doc);
      if (g.jogPath && g.jogPath.length >= 2) {
        for (let i = 0; i < g.jogPath.length - 1; i++) {
          if (segmentIntersectsRect(g.jogPath[i], g.jogPath[i + 1], box.minX, box.minY, box.maxX, box.maxY)) return true;
        }
      } else if (g.arc) {
        if (
          arcIntersectsRect(
            g.arc.center,
            g.arc.radius,
            g.arc.startAngle,
            g.arc.endAngle,
            false,
            box.minX,
            box.minY,
            box.maxX,
            box.maxY,
          )
        ) {
          return true;
        }
      } else if (!g.dimLineHidden && segmentIntersectsRect(g.dimLineStart, g.dimLineEnd, box.minX, box.minY, box.maxX, box.maxY)) {
        return true;
      }
      for (const [a, b] of g.extraLines ?? []) {
        if (segmentIntersectsRect(a, b, box.minX, box.minY, box.maxX, box.maxY)) return true;
      }
      if (g.ext1Start && g.ext1End && segmentIntersectsRect(g.ext1Start, g.ext1End, box.minX, box.minY, box.maxX, box.maxY)) {
        return true;
      }
      if (g.ext2Start && g.ext2End && segmentIntersectsRect(g.ext2Start, g.ext2End, box.minX, box.minY, box.maxX, box.maxY)) {
        return true;
      }
      for (const arc of g.arcExtensions ?? []) {
        if (arcIntersectsRect(arc.center, arc.radius, arc.startAngle, arc.endAngle, false, box.minX, box.minY, box.maxX, box.maxY)) return true;
      }
      for (const tk of computeDimensionTicks(entity, g, doc)) {
        if (tk.kind === 'arrow') {
          if (loopsIntersectRect([tk.triangle], box)) return true;
        } else if (tk.kind === 'archtick') {
          if (segmentIntersectsRect(tk.p1, tk.p2, box.minX, box.minY, box.maxX, box.maxY)) return true;
          if (tk.ext && segmentIntersectsRect(tk.ext[0], tk.ext[1], box.minX, box.minY, box.maxX, box.maxY)) return true;
        } else {
          if (loopsIntersectRect([tk.loop], box)) return true;
        }
      }
      const ds = resolveDimStyle(entity, doc);
      const th = Math.max(0.1, ds.textHeight * (entity.dimScale ?? ds.scale ?? 1));
      const tw = Math.max(th, estimateTextWidth(g.label, th));
      // Match canvasRenderer computeDimensionTextPos + textAngle (textAlign='center', textBaseline='alphabetic')!
      const tp = computeDimensionTextPos(g, th);
      const tObb = orientedBoxCorners(tp, g.textAngle, -tw * 0.5, tw * 0.5, -th * 0.12, th * TEXT_ASCENT);
      return loopsIntersectRect([tObb], box);
    }
    case 'insert': {
      let children = resolveInsertEntities(entity, doc);
      if (entity.clipPolygon && entity.clipPolygon.length >= 3) {
        children = clipEntitiesToPolygon(children, entity.clipPolygon, doc);
      }
      for (const ch of children) {
        if (isEntityVisible(ch, doc) && entityMatchesBox(ch, box, true, doc, depth + 1)) return true;
      }
      if (children.length === 0) {
        const pEps = crossingTol(1, bbCoord);
        return (
          entity.position.x >= box.minX - pEps &&
          entity.position.x <= box.maxX + pEps &&
          entity.position.y >= box.minY - pEps &&
          entity.position.y <= box.maxY + pEps
        );
      }
      return false;
    }
    case 'xref': {
      if (!entity.loaded) {
        // Unloaded XREF still renders its placeholder frame outline — allow crossing its frame edges!
        const framePts = xrefFrameCorners(entity, doc, depth + 1);
        if (framePts.length >= 3) {
          for (let i = 0; i < framePts.length; i++) {
            if (segmentIntersectsRect(framePts[i], framePts[(i + 1) % framePts.length], box.minX, box.minY, box.maxX, box.maxY)) {
              return true;
            }
          }
          return false;
        }
        const pEps = crossingTol(1, bbCoord);
        return (
          entity.position.x >= box.minX - pEps &&
          entity.position.x <= box.maxX + pEps &&
          entity.position.y >= box.minY - pEps &&
          entity.position.y <= box.maxY + pEps
        );
      }
      if (entity.entities.length === 0) return false;
      const m = matBlockTransform(entity.position, entity.rotation, entity.scaleX, entity.scaleY, { x: 0, y: 0 });
      let children = entity.entities.map((ch) => transformEntityByMatrix(ch, m));
      if (entity.clipPolygon && entity.clipPolygon.length >= 3) {
        children = clipEntitiesToPolygon(children, entity.clipPolygon, doc);
      }
      const xdoc = xrefChildDoc(doc, entity);
      for (const ch of children) {
        if (isEntityVisible(ch, xdoc) && entityMatchesBox(ch, box, true, xdoc, depth + 1)) return true;
      }
      return false;
    }
    default:
      return bboxIntersects(box, eb);
  }
}

// ---------- CURVE PRIMITIVES EXTRACTION (for TRIM, EXTEND, INTERSECTION OSNAP) ----------

export function entityToPrimitives(entity: CadEntity, doc: CadDocument, depth = 0): CurvePrimitive[] {
  if (depth > 8) return [];
  switch (entity.type) {
    case 'line':
      return [{ kind: 'segment', p1: entity.p1, p2: entity.p2 }];
    case 'xline':
      return [{ kind: 'xline', origin: entity.origin, dir: entity.dir }];
    case 'ray':
      return [{ kind: 'ray', origin: entity.origin, dir: entity.dir }];
    case 'circle':
      return [{ kind: 'circle', center: entity.center, radius: entity.radius }];
    case 'arc':
      return [
        {
          kind: 'arc',
          center: entity.center,
          radius: entity.radius,
          startAngle: entity.startAngle,
          endAngle: entity.endAngle,
          clockwise: entity.clockwise,
        },
      ];
    case 'polyline': {
      const pieces = decomposePolyline(entity.vertices, entity.closed);
      return pieces.map((pc) =>
        pc.kind === 'line'
          ? { kind: 'segment' as const, p1: pc.p1, p2: pc.p2 }
          : {
              kind: 'arc' as const,
              center: pc.arc.center,
              radius: pc.arc.radius,
              startAngle: pc.arc.startAngle,
              endAngle: pc.arc.endAngle,
              clockwise: pc.arc.clockwise,
            },
      );
    }
    case 'ellipse': {
      const pts =
        entity.startAngle !== undefined && entity.endAngle !== undefined
          ? sampleEllipticalArc(entity, 96)
          : sampleEllipse(entity, 96);
      const out: CurvePrimitive[] = [];
      for (let i = 0; i < pts.length - 1; i++) {
        out.push({ kind: 'segment', p1: pts[i], p2: pts[i + 1] });
      }
      return out;
    }
    case 'spline': {
      const pts = sampleSplineEntity(entity, 12);
      const out: CurvePrimitive[] = [];
      for (let i = 0; i < pts.length - 1; i++) {
        out.push({ kind: 'segment', p1: pts[i], p2: pts[i + 1] });
      }
      return out;
    }
    case 'mline': {
      if (entity.joints?.length || entity.openings?.length) {
        return wallSegments(entity,doc).map(([p1,p2]) => ({ kind: 'segment', p1, p2 }));
      }
      const { left, right } = computeMLineOutlines(entity.points, entity.width, entity.justification, entity.closed);
      const out: CurvePrimitive[] = [];
      for (const arr of [left, right]) {
        const count = entity.closed ? arr.length : arr.length - 1;
        for (let i = 0; i < count; i++) {
          out.push({ kind: 'segment', p1: arr[i], p2: arr[(i + 1) % arr.length] });
        }
      }
      if (!entity.closed && entity.caps && left.length >= 2 && right.length >= 2) {
        out.push({ kind: 'segment', p1: left[0], p2: right[0] });
        out.push({ kind: 'segment', p1: left[left.length - 1], p2: right[right.length - 1] });
      }
      return out;
    }
    case 'insert': {
      let children = resolveInsertEntities(entity, doc);
      if (entity.clipPolygon && entity.clipPolygon.length >= 3) {
        children = clipEntitiesToPolygon(children, entity.clipPolygon, doc);
      }
      return children.filter((c) => isEntityVisible(c, doc)).flatMap((c) => entityToPrimitives(c, doc, depth + 1));
    }
    case 'xref': {
      if (!entity.loaded) return [];
      const xm = matBlockTransform(entity.position, entity.rotation, entity.scaleX, entity.scaleY, { x: 0, y: 0 });
      let children = entity.entities.map((ch) => transformEntityByMatrix(ch, xm));
      if (entity.clipPolygon && entity.clipPolygon.length >= 3) {
        children = clipEntitiesToPolygon(children, entity.clipPolygon, doc);
      }
      const xdoc = xrefChildDoc(doc, entity);
      return children.filter((c) => isEntityVisible(c, xdoc)).flatMap((c) => entityToPrimitives(c, xdoc, depth + 1));
    }
    case 'pdfunderlay': {
      if (!entity.snapEnabled) return [];
      const cached = getPdfUnderlayWorldEntities(entity, true, doc);
      return cached.flatMap((c) => entityToPrimitives(c.entity, doc, depth + 1));
    }
    default:
      return [];
  }
}

// ---------- TRANSFORMS (MOVE, ROTATE, SCALE, MIRROR, MATRIX, STRETCH) ----------

function transformEntityV4Meta(
  e: CadEntity,
  mapPoint: (p: Point2D) => Point2D,
  scaleFactor = 1,
): void {
  if ((e.type === 'arc' || e.type === 'line') && e.filletMemory) {
    e.filletMemory = {
      ...e.filletMemory,
      corner: mapPoint(e.filletMemory.corner),
      value1: e.filletMemory.value1 * scaleFactor,
      ...(e.filletMemory.value2 !== undefined ? { value2: e.filletMemory.value2 * scaleFactor } : {}),
    };
  }
  if (e.type === 'polyline' && e.slotMeta) {
    e.slotMeta = {
      ...e.slotMeta,
      center1: mapPoint(e.slotMeta.center1),
      center2: mapPoint(e.slotMeta.center2),
      width: e.slotMeta.width * scaleFactor,
      ...(e.slotMeta.arcCenter ? { arcCenter: mapPoint(e.slotMeta.arcCenter) } : {}),
    };
  }
  // A fixed wood grain turns and mirrors with its part (a line: kept as 0–180°), so the cut list and nesting still
  // read the direction the grain really has in the drawing.
  const grain = e.cutListMeta?.grainAngleDeg;
  if (typeof grain === 'number' && Number.isFinite(grain)) {
    const rad = (grain * Math.PI) / 180;
    const o = mapPoint({ x: 0, y: 0 });
    const q = mapPoint({ x: Math.cos(rad), y: Math.sin(rad) });
    const deg = (Math.atan2(q.y - o.y, q.x - o.x) * 180) / Math.PI;
    const folded = Math.round((((deg % 180) + 180) % 180) * 1e6) / 1e6 % 180;
    if (Number.isFinite(folded) && Math.abs(q.x - o.x) + Math.abs(q.y - o.y) > 0) e.cutListMeta = { ...e.cutListMeta, grainAngleDeg: folded };
  }
  if (e.type === 'mline' && e.openings && scaleFactor !== 1) {
    e.openings = e.openings.map((op) => ({
      ...op,
      offsetAlong: op.offsetAlong * scaleFactor,
      width: op.width * scaleFactor,
    }));
  }
}

export type InsertAttributeOverrides = NonNullable<InsertEntity['attributeOverrides']>;

/**
 * #176: ATTRIB overrides from a DXF or DWG keep their own placement in the space that holds the insert
 * (the drawing for a top-level insert, the parent block for a nested one). Map them with the same affine
 * transform `m` as the insert, so the text follows MOVE, COPY, ROTATE, SCALE, MIRROR and every command built on them.
 *
 * Rotation, height and the readable mirror rule match `resolveBlockAttributeTexts` and plain TEXT:
 * the text direction is mapped through `m`, the height is scaled by the area scale √|det m| (the axis scale for
 * any similarity, and edits in steps multiply: Scale X 2 → 4 then Scale Y 2 → 4 doubles it), and a mirrored text
 * that would read upside down is turned 180° with left/right alignment swapped. Both importers store a
 * left-aligned ATTRIB without `align`, so a missing `align` counts as left here.
 * Width factor, oblique angle, style, layer, colour and visibility stay as they are, like on TEXT.
 */
export function transformAttributeOverrides(overrides: InsertAttributeOverrides, m: Matrix2D): InsertAttributeOverrides {
  // Translation or a uniform positive scale keeps every angle exactly; skip the trigonometry so nothing drifts.
  const keepsAngles = m.b === 0 && m.c === 0 && m.a === m.d && m.a > 0;
  const det = m.a * m.d - m.b * m.c;
  const scale = keepsAngles ? m.a : Math.sqrt(Math.abs(det));
  const flipped = det < 0;
  const out: InsertAttributeOverrides = {};
  // Own properties even for an odd tag such as `__proto__` from a JSON file.
  const put = (tag: string, value: InsertAttributeOverrides[string]) =>
    Object.defineProperty(out, tag, { value, enumerable: true, configurable: true, writable: true });
  for (const tag of Object.keys(overrides)) {
    const ov = overrides[tag];
    if (!ov) {
      put(tag, ov);
      continue;
    }
    const next = { ...ov };
    if (ov.position) next.position = matApply(m, ov.position);
    if (ov.height !== undefined && scale !== 1) next.height = ov.height * scale;
    if (ov.rotation !== undefined && !keepsAngles) {
      const cos = Math.cos(ov.rotation);
      const sin = Math.sin(ov.rotation);
      let rotation = normalizeAngle(Math.atan2(m.b * cos + m.d * sin, m.a * cos + m.c * sin));
      if (flipped && rotation > Math.PI * 0.5 + 1e-4 && rotation <= Math.PI * 1.5 + 1e-4) {
        rotation = normalizeAngle(rotation + Math.PI);
        const align = ov.align ?? 'left';
        if (align !== 'center') next.align = align === 'left' ? 'right' : 'left';
      }
      next.rotation = rotation;
    }
    put(tag, next);
  }
  return out;
}

/** Affine map `T(center) · linear · T(-center)`. */
function matAboutPoint(center: Point2D, a: number, b: number, c: number, d: number): Matrix2D {
  return { a, b, c, d, e: center.x - a * center.x - c * center.y, f: center.y - b * center.x - d * center.y };
}

/** Reflection across the line through `p1` and `p2` (identity for a degenerate axis, like `mirrorPoint`). */
function matMirrorAxis(p1: Point2D, p2: Point2D): Matrix2D {
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  const l2 = dx * dx + dy * dy;
  if (l2 < EPS) return { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  const cos2 = (dx * dx - dy * dy) / l2;
  const sin2 = (2 * dx * dy) / l2;
  return matAboutPoint(p1, cos2, sin2, sin2, -cos2);
}

function insertPlacementMatrix(ins: InsertEntity): Matrix2D {
  const dyn = ins.dynamicValues;
  return matBlockTransform(
    ins.position,
    (ins.rotation || 0) + (dyn?.extraRotation ?? 0),
    ins.scaleX * (dyn?.flipX ? -1 : 1),
    ins.scaleY * (dyn?.flipY ? -1 : 1),
  );
}

/**
 * #176: carry imported ATTRIB overrides along when an insert's own placement is edited directly
 * (Properties X, Y, rotation, scale), by mapping them with `after · before⁻¹`.
 */
export function followInsertPlacement(before: InsertEntity, after: InsertEntity): InsertEntity {
  if (!after.attributeOverrides) return after;
  const mBefore = insertPlacementMatrix(before);
  const mAfter = insertPlacementMatrix(after);
  if (
    mBefore.a === mAfter.a && mBefore.b === mAfter.b && mBefore.c === mAfter.c &&
    mBefore.d === mAfter.d && mBefore.e === mAfter.e && mBefore.f === mAfter.f
  ) return after;
  const inv = matInvert(mBefore);
  if (!inv) return after;
  return { ...after, attributeOverrides: transformAttributeOverrides(after.attributeOverrides, matMultiply(mAfter, inv)) };
}

export function translateEntity<T extends CadEntity>(entity: T, dx: number, dy: number): T {
  const e = cloneEntity(entity);
  const mv = (p: Point2D): Point2D => ({ x: p.x + dx, y: p.y + dy });
  switch (e.type) {
    case 'line':
      e.p1 = mv(e.p1);
      e.p2 = mv(e.p2);
      break;
    case 'polyline':
      e.vertices = e.vertices.map((v) => ({ ...v, x: v.x + dx, y: v.y + dy }));
      break;
    case 'circle':
    case 'arc':
    case 'ellipse':
    case 'donut':
      e.center = mv(e.center);
      break;
    case 'spline':
      e.points = e.points.map(mv);
      break;
    case 'xline':
    case 'ray':
      e.origin = mv(e.origin);
      break;
    case 'point':
    case 'text':
    case 'mtext':
      e.position = mv(e.position);
      break;
    case 'insert':
      e.position = mv(e.position);
      if (e.clipPolygon) e.clipPolygon = e.clipPolygon.map(mv);
      if (e.attributeOverrides) e.attributeOverrides = transformAttributeOverrides(e.attributeOverrides, { a: 1, b: 0, c: 0, d: 1, e: dx, f: dy });
      break;
    case 'hatch':
    case 'gradient':
      transformFillLoops(e, mv);
      break;
    case 'region':
      transformFillLoops(e, mv);
      if (e.curves) e.curves = translateRegionCurves(e.curves, dx, dy);
      break;
    case 'tolerance':
      e.position = mv(e.position);
      break;
    case 'arctext':
      e.center = mv(e.center);
      break;
    case 'xref':
      e.position = mv(e.position);
      if (e.clipPolygon) e.clipPolygon = e.clipPolygon.map(mv);
      if (e.clipOffPolygon) e.clipOffPolygon = e.clipOffPolygon.map(mv);
      break;
    case 'dimension':
      e.p1 = mv(e.p1);
      e.p2 = mv(e.p2);
      if (e.p3) e.p3 = mv(e.p3);
      e.textPos = mv(e.textPos);
      if (e.userTextPos) e.userTextPos = mv(e.userTextPos);
      if (e.jogPoint) e.jogPoint = mv(e.jogPoint);
      if (e.breaks) e.breaks = e.breaks.map(mv);
      transformOrdinateFrame(e, mv);
      break;
    case 'leader':
      e.points = e.points.map(mv);
      if (e.extraLeaders) e.extraLeaders = e.extraLeaders.map((b) => b.map(mv));
      break;
    case 'wipeout':
    case 'mline':
      e.points = e.points.map(mv);
      break;
    case 'table':
      e.position = mv(e.position);
      break;
    case 'image':
    case 'pdfunderlay':
      e.position = mv(e.position);
      if (e.clipPolygon) e.clipPolygon = e.clipPolygon.map(mv);
      if (e.type === 'image' && e.clipOffPolygon) e.clipOffPolygon = e.clipOffPolygon.map(mv);
      break;
  }
  transformEntityV4Meta(e, mv, 1);
  return e;
}

const AREA_FILL_TYPES = new Set<CadEntity['type']>(['hatch', 'gradient', 'region', 'wipeout', 'image', 'pdfunderlay']);

/**
 * Shared 2-pass CAD object picker used by both canvas selection and interactive commands:
 * Pass 1: Prioritize curves, boundaries, dimensions, text, blocks & tables (breaking ties toward topmost entity).
 * Pass 2: Only if no curve/object lies within `pickTol`, pick area fills (hatch/gradient/region/wipeout/image)
 * using a zoom-scaled interior hit tolerance so hatched boundaries & objects inside hatches are ALWAYS pickable!
 */
export function pickBestEntity(
  doc: CadDocument,
  worldPt: Point2D,
  pickTol: number,
  filter?: (e: CadEntity) => boolean,
  pickInterior = false,
  pickCircleCenter = false,
  screenZoom?: number,
): CadEntity | null {
  const modelZoom = doc.activeSpace === 'model' ? screenZoom : undefined;
  let interior: CadEntity | null = null;
  let bestCurve: CadEntity | null = null;
  let bestCurveD = pickTol;
  let bestCurveDimExtOnly = false;
  let bestFill: CadEntity | null = null;
  let bestFillD = pickTol;

  const evaluateCandidate = (e: CadEntity, compiledIns?: CompiledInsert) => {
    if (!isEntityVisible(e, doc)) return;
    if (filter && !filter(e)) return;
    const isFill = AREA_FILL_TYPES.has(e.type);
    let rawD: number;
    let dimExtOnly = false;
    if (compiledIns) {
      if (compiledIns.leaves.length === 0) {
        if (e.type === 'insert' && e.clipPolygon && e.clipPolygon.length >= 3 && !pointInPolygon(worldPt, e.clipPolygon)) {
          rawD = Infinity;
        } else {
          rawD = e.type === 'insert' ? dist(worldPt, e.position) : Infinity;
        }
      } else {
        rawD = Infinity;
        const pad = Math.max(pickTol, 0.5) + 1e-6;
        const qx0 = worldPt.x - pad;
        const qy0 = worldPt.y - pad;
        const qx1 = worldPt.x + pad;
        const qy1 = worldPt.y + pad;
        if (compiledIns.bvh) {
          compiledIns.bvh.forEachIntersecting(qx0, qy0, qx1, qy1, (leafIdx) => {
            const lf = compiledIns.leaves[leafIdx];
            if (!isEntityVisible(lf, doc)) return;
            const d = entityDistanceToPoint(lf, worldPt, doc, 1);
            if (d < rawD) rawD = d;
          });
          for (let k = 0; k < compiledIns.infiniteLeafIndices.length; k++) {
            const lf = compiledIns.leaves[compiledIns.infiniteLeafIndices[k]];
            if (!isEntityVisible(lf, doc)) continue;
            const d = entityDistanceToPoint(lf, worldPt, doc, 1);
            if (d < rawD) rawD = d;
          }
        } else {
          for (let k = 0; k < compiledIns.leaves.length; k++) {
            const lf = compiledIns.leaves[k];
            if (!isEntityVisible(lf, doc)) continue;
            const d = entityDistanceToPoint(lf, worldPt, doc, 1);
            if (d < rawD) rawD = d;
          }
        }
      }
    } else if (e.type === 'dimension') {
      const parts = dimensionDistanceParts(e, worldPt, doc, modelZoom);
      rawD = Math.min(parts.main, parts.ext);
      dimExtOnly = parts.ext < parts.main - 1e-6;
    } else {
      rawD = entityDistanceToPoint(e, worldPt, doc);
      // Radial dimensions can target a centre. Keep the same tolerance, spatial index and tie-breaking as the rim.
      if (pickCircleCenter && e.type === 'circle') rawD = Math.min(rawD, dist(e.center, worldPt));
    }

    // Selection only. Keep command hit tests on the geometry and let any direct hit win.
    if (pickInterior && !bestCurve && !bestFill && !interior && e.nestCopy?.role === 'part' && !e.nestCopy.mark &&
      ((e.type === 'polyline' && e.closed && pointInBulgePolyline(worldPt, e.vertices)) ||
       (e.type === 'circle' && dist(worldPt, e.center) < e.radius))) {
      interior = e;
    }
    if (pickInterior && !bestCurve && !bestFill && !interior && e.type === 'insert' && rawD > pickTol
      && (!e.clipPolygon?.length || pointInPolygon(worldPt, e.clipPolygon))) {
      const children = compiledIns?.leaves ?? resolveInsertEntities(e, doc);
      for (const child of children) {
        if (child.type !== 'polyline' || !child.closed || !isEntityVisible(child, doc)) continue;
        if (child.vertices.some((v) => v.bulge)) continue;
        if (pointInPolygon(worldPt, child.vertices)) {
          interior = e;
          break;
        }
      }
    }
    if (!isFill) {
      // Strictly `<` when iterating back-to-front so exact ties favor the TOPMOST entity!
      // Except a dimension against other geometry (vinkel-broek-og-valg-01): where a line lies exactly under a
      // dimension's extension line (e.g. an angular dimension's leg or linear extension running along a part edge),
      // the click takes the underlying geometry. On text, dimension line, arc, arrows, leader or jog path, the
      // topmost dimension still wins.
      const geometryUnderDimension = bestCurveDimExtOnly && e.type !== 'dimension' && rawD <= bestCurveD + 1e-6;
      if (rawD <= pickTol && (!bestCurve || rawD < bestCurveD - 1e-6 || geometryUnderDimension)) {
        bestCurveD = rawD;
        bestCurve = e;
        bestCurveDimExtOnly = e.type === 'dimension' ? dimExtOnly : false;
      }
    } else {
      // Scale area-fill interior hits with zoom-based pickTol so fills never outrank a nearby curve
      const d = rawD <= 0.5 ? Math.min(rawD, pickTol * 0.85) : rawD;
      if (d <= pickTol && (!bestFill || d < bestFillD - 1e-6)) {
        bestFillD = d;
        bestFill = e;
      }
    }
  };

  if (isLargeDocumentForIndex(doc)) {
    const idx = getDocumentSceneIndex(doc);
    const labelPad = modelZoom && (doc.settings.units === 'in' || doc.settings.units === 'ft') ? 15 / modelZoom : 0;
    const pad = Math.max(pickTol, labelPad, 0.5) + 1e-6;
    const hitIndices = idx.topBvh.query(worldPt.x - pad, worldPt.y - pad, worldPt.x + pad, worldPt.y + pad);
    for (let k = 0; k < idx.infiniteIndices.length; k++) {
      const entIdx = idx.infiniteIndices[k];
      const t = doc.entities[entIdx].type;
      // A block or XREF that draws an XLINE/RAY: only near its finite part or one of its construction lines.
      if (t !== 'xline' && t !== 'ray' && !nearUnboundedEntry(idx, entIdx, doc, worldPt, pad)) continue;
      hitIndices.push(entIdx);
    }
    // Sort descending by index to preserve exact topmost-entity tie-breaking order!
    hitIndices.sort((a, b) => b - a);
    for (let k = 0; k < hitIndices.length; k++) {
      const e = doc.entities[hitIndices[k]];
      evaluateCandidate(e, e.type === 'insert' ? idx.compiledInserts.get(e.id) : undefined);
    }
    return bestCurve ?? bestFill ?? interior;
  }

  for (let i = doc.entities.length - 1; i >= 0; i--) {
    const e = doc.entities[i];
    if (!isEntityVisible(e, doc)) continue;
    evaluateCandidate(e);
  }

  return bestCurve ?? bestFill ?? interior;
}

/** Table outer size, including the title band the renderer adds above the rows. */
function tableSize(t: TableEntity): { w: number; h: number } {
  const w = t.colWidths.reduce((a, b) => a + b, 0);
  const h = t.rowHeights.reduce((a, b) => a + b, 0) + (t.title ? t.textHeight * TABLE_TITLE_ROW : 0);
  return { w, h };
}

/** New top-left corner of a horizontal table whose centre is mapped by `map` and whose size is scaled by sx/sy. */
function moveTableCentre(t: TableEntity, map: (p: Point2D) => Point2D, sx = 1, sy = 1, textScale = 1): Point2D {
  const { w, h } = tableSize(t);
  const c = map({ x: t.position.x + w / 2, y: t.position.y - h / 2 });
  const nw = t.colWidths.reduce((a, b) => a + b * sx, 0);
  const nh = t.rowHeights.reduce((a, b) => a + b * sy, 0) + (t.title ? t.textHeight * textScale * TABLE_TITLE_ROW : 0);
  return { x: c.x - nw / 2, y: c.y + nh / 2 };
}

export function rotateEntity<T extends CadEntity>(
  entity: T,
  center: Point2D,
  angleRad: number,
): T {
  const e = cloneEntity(entity);
  const rt = (p: Point2D) => rotatePoint(p, center, angleRad);
  switch (e.type) {
    case 'line':
      e.p1 = rt(e.p1);
      e.p2 = rt(e.p2);
      break;
    case 'polyline':
      e.vertices = e.vertices.map((v) => {
        const p = rt(v);
        return { ...v, x: p.x, y: p.y };
      });
      break;
    case 'circle':
    case 'donut':
      e.center = rt(e.center);
      break;
    case 'arc':
      e.center = rt(e.center);
      e.startAngle = normalizeAngle(e.startAngle + angleRad);
      e.endAngle = normalizeAngle(e.endAngle + angleRad);
      break;
    case 'ellipse':
      e.center = rt(e.center);
      e.rotation = normalizeAngle(e.rotation + angleRad);
      break;
    case 'spline':
      e.points = e.points.map(rt);
      break;
    case 'xline':
    case 'ray':
      e.origin = rt(e.origin);
      e.dir = rotatePoint(e.dir, { x: 0, y: 0 }, angleRad);
      break;
    case 'point':
      e.position = rt(e.position);
      break;
    case 'text':
    case 'mtext':
      e.position = rt(e.position);
      e.rotation = normalizeAngle(e.rotation + angleRad);
      break;
    case 'insert': {
      e.position = rt(e.position);
      e.rotation = normalizeAngle(e.rotation + angleRad);
      if (e.clipPolygon) e.clipPolygon = e.clipPolygon.map(rt);
      if (e.attributeOverrides) {
        const cos = Math.cos(angleRad);
        const sin = Math.sin(angleRad);
        e.attributeOverrides = transformAttributeOverrides(e.attributeOverrides, matAboutPoint(center, cos, sin, -sin, cos));
      }
      break;
    }
    case 'hatch':
    case 'gradient':
      transformFillLoops(e, rt);
      e.angle = (e.angle + angleRad * RAD2DEG) % 360;
      break;
    case 'region':
      transformFillLoops(e, rt);
      if (e.curves) e.curves = rotateRegionCurves(e.curves, center, angleRad);
      break;
    case 'tolerance':
      e.position = rt(e.position);
      e.rotation = normalizeAngle((e.rotation ?? 0) + angleRad);
      break;
    case 'arctext':
      e.center = rt(e.center);
      e.startAngle = normalizeAngle(e.startAngle + angleRad);
      e.endAngle = normalizeAngle(e.endAngle + angleRad);
      break;
    case 'xref':
      e.position = rt(e.position);
      e.rotation = normalizeAngle(e.rotation + angleRad);
      if (e.clipPolygon) e.clipPolygon = e.clipPolygon.map(rt);
      if (e.clipOffPolygon) e.clipOffPolygon = e.clipOffPolygon.map(rt);
      break;
    case 'dimension': {
      const prevRot = e.dimType === 'linear' ? effectiveLinearRotation(e) : undefined;
      e.p1 = rt(e.p1);
      e.p2 = rt(e.p2);
      if (e.p3) e.p3 = rt(e.p3);
      e.textPos = rt(e.textPos);
      if (e.userTextPos) e.userTextPos = rt(e.userTextPos);
      if (e.jogPoint) e.jogPoint = rt(e.jogPoint);
      if (e.breaks) e.breaks = e.breaks.map(rt);
      if (prevRot !== undefined) {
        const nextRot = normalizeAngle(prevRot + angleRad);
        e.rotation = nextRot;
        const modPi = nextRot % Math.PI;
        e.linearDir =
          Math.abs(modPi) < 1e-4 || Math.abs(modPi - Math.PI) < 1e-4
            ? 'horizontal'
            : Math.abs(modPi - Math.PI * 0.5) < 1e-4
              ? 'vertical'
              : 'auto';
      }
      // The origin and the UCS axes turn with the dimension, so the axis letter and the value stay.
      transformOrdinateFrame(e, rt, (a) => a + angleRad);
      transformArcExtent(e, rt);
      if (e.assocRef2?.pointRole === 'rim') {
        e.assocRef2 = { ...e.assocRef2, angle: angleBetweenPoints(e.p1, e.p2) };
      }
      break;
    }
    case 'leader':
      e.points = e.points.map(rt);
      if (e.extraLeaders) e.extraLeaders = e.extraLeaders.map((b) => b.map(rt));
      // A leader made in a rotated UCS keeps its text along the turned leader; others stay horizontal, as before.
      if (typeof e.textRotation === 'number') e.textRotation += angleRad;
      break;
    case 'wipeout':
    case 'mline':
      e.points = e.points.map(rt);
      break;
    case 'table':
      // gns-rediger-01 (G4): a table has no rotation and always stays horizontal and readable. Its centre follows the
      // rotation, so it stays with the rotated drawing instead of swinging around its top-left corner.
      e.position = moveTableCentre(e, rt);
      break;
    case 'image':
    case 'pdfunderlay':
      e.position = rt(e.position);
      e.rotation = normalizeAngle(e.rotation + angleRad);
      if (e.clipPolygon) e.clipPolygon = e.clipPolygon.map(rt);
      if (e.type === 'image' && e.clipOffPolygon) e.clipOffPolygon = e.clipOffPolygon.map(rt);
      break;
  }
  transformEntityV4Meta(e, rt, 1);
  return e;
}

export function scaleEntity<T extends CadEntity>(
  entity: T,
  center: Point2D,
  factor: number,
): T {
  const f = Math.abs(factor) < 1e-6 ? 1 : factor;
  const absF = Math.abs(f);
  const e = cloneEntity(entity);
  if (e.camDogbone) e.camDogbone = { ...e.camDogbone, bitDiameter: e.camDogbone.bitDiameter * absF };
  const sc = (p: Point2D) => scalePoint(p, center, f, f);
  switch (e.type) {
    case 'line':
      e.p1 = sc(e.p1);
      e.p2 = sc(e.p2);
      break;
    case 'polyline':
      e.vertices = e.vertices.map((v) => {
        const p = sc(v);
        return { ...v, x: p.x, y: p.y };
      });
      if (e.width) e.width *= absF;
      break;
    case 'circle':
    case 'arc':
      e.center = sc(e.center);
      e.radius *= absF;
      break;
    case 'donut':
      e.center = sc(e.center);
      e.innerRadius *= absF;
      e.outerRadius *= absF;
      break;
    case 'ellipse':
      e.center = sc(e.center);
      e.rx *= absF;
      e.ry *= absF;
      break;
    case 'spline':
      e.points = e.points.map(sc);
      break;
    case 'xline':
    case 'ray':
      e.origin = sc(e.origin);
      break;
    case 'point':
      e.position = sc(e.position);
      break;
    case 'text':
      e.position = sc(e.position);
      e.height *= absF;
      break;
    case 'mtext':
      e.position = sc(e.position);
      e.height *= absF;
      e.width *= absF;
      break;
    case 'insert':
      e.position = sc(e.position);
      e.scaleX *= f;
      e.scaleY *= f;
      if (e.clipPolygon) e.clipPolygon = e.clipPolygon.map(sc);
      if (e.attributeOverrides) e.attributeOverrides = transformAttributeOverrides(e.attributeOverrides, matAboutPoint(center, f, 0, 0, f));
      break;
    case 'hatch':
      transformFillLoops(e, sc);
      e.scale *= absF;
      break;
    case 'gradient':
      transformFillLoops(e, sc);
      break;
    case 'region':
      transformFillLoops(e, sc);
      if (e.curves) e.curves = scaleRegionCurves(e.curves, center, f);
      break;
    case 'tolerance':
      e.position = sc(e.position);
      e.height *= absF;
      break;
    case 'arctext':
      e.center = sc(e.center);
      e.radius *= absF;
      e.height *= absF;
      if (e.offsetFromArc) e.offsetFromArc *= absF;
      break;
    case 'xref':
      e.position = sc(e.position);
      e.scaleX *= f;
      e.scaleY *= f;
      if (e.clipPolygon) e.clipPolygon = e.clipPolygon.map(sc);
      if (e.clipOffPolygon) e.clipOffPolygon = e.clipOffPolygon.map(sc);
      break;
    case 'dimension':
      e.p1 = sc(e.p1);
      e.p2 = sc(e.p2);
      if (e.p3) e.p3 = sc(e.p3);
      e.textPos = sc(e.textPos);
      if (e.userTextPos) e.userTextPos = sc(e.userTextPos);
      if (e.jogPoint) e.jogPoint = sc(e.jogPoint);
      if (e.breaks) e.breaks = e.breaks.map(sc);
      transformOrdinateFrame(e, sc);
      // A negative factor turns the dimension half a turn; a positive one keeps the measured arc's angles.
      if (f < 0) transformArcExtent(e, sc);
      break;
    case 'leader':
      e.points = e.points.map(sc);
      if (e.extraLeaders) e.extraLeaders = e.extraLeaders.map((b) => b.map(sc));
      e.textHeight *= absF;
      if (e.arrowSize) e.arrowSize *= absF;
      break;
    case 'wipeout':
      e.points = e.points.map(sc);
      break;
    case 'mline':
      e.points = e.points.map(sc);
      e.width *= absF;
      break;
    case 'table':
      e.position = sc(e.position);
      e.colWidths = e.colWidths.map((w) => w * absF);
      e.rowHeights = e.rowHeights.map((h) => h * absF);
      e.textHeight *= absF;
      break;
    case 'image':
      e.position = sc(e.position);
      e.width *= absF;
      e.height *= absF;
      if (e.clipPolygon) e.clipPolygon = e.clipPolygon.map(sc);
      if (e.clipOffPolygon) e.clipOffPolygon = e.clipOffPolygon.map(sc);
      break;
    case 'pdfunderlay':
      e.position = sc(e.position);
      e.scale *= absF;
      if (e.clipPolygon) e.clipPolygon = e.clipPolygon.map(sc);
      break;
  }
  transformEntityV4Meta(e, sc, absF);
  return e;
}

/**
 * Reparameterize an ImageEntity rectangle from its 4 transformed corners `(q00, q10, q11, q01)`.
 * Under a reflection (`flipped = true`), chooses the right-handed upright corner/axis parameterization
 * that preserves the EXACT world-space rectangular footprint so mirrored/clipped images never vanish!
 */
function reparameterizeImageFromCorners(
  q00: Point2D,
  q10: Point2D,
  q11: Point2D,
  q01: Point2D,
  flipped: boolean,
): { position: Point2D; width: number; height: number; rotation: number } {
  if (!flipped) {
    return {
      position: q00,
      width: Math.max(1e-6, dist(q00, q10)),
      height: Math.max(1e-6, dist(q00, q01)),
      rotation: normalizeAngle(angleBetweenPoints(q00, q10)),
    };
  }
  // Option A: anchor at q10 (+u along q10->q00, +v along q10->q11)
  const rotA = normalizeAngle(angleBetweenPoints(q10, q00));
  // Option B: anchor at q01 (+u along q01->q11, +v along q01->q00)
  const rotB = normalizeAngle(angleBetweenPoints(q01, q11));
  if (Math.cos(rotA) >= -1e-6) {
    return {
      position: q10,
      width: Math.max(1e-6, dist(q10, q00)),
      height: Math.max(1e-6, dist(q10, q11)),
      rotation: rotA,
    };
  }
  return {
    position: q01,
    width: Math.max(1e-6, dist(q01, q11)),
    height: Math.max(1e-6, dist(q01, q00)),
    rotation: rotB,
  };
}

/**
 * Exact 2×2 SVD principal-axis decomposition of the image of the unit circle under
 * the linear map `[[a, c], [b, d]]` (`x' = a cos t + c sin t`, `y' = b cos t + d sin t`).
 * Returns exact orthogonal semiaxes `(rx >= ry)` and major-axis angle `rotation`.
 */
function unitCircleImageEllipse(
  a: number,
  b: number,
  c: number,
  d: number,
): { rx: number; ry: number; rotation: number } {
  const E = a * a + c * c;
  const F = a * b + c * d;
  const H = b * b + d * d;
  const tr = E + H;
  const disc = Math.hypot(E - H, 2 * F);
  const lam1 = Math.max(0, (tr + disc) * 0.5);
  const lam2 = Math.max(0, (tr - disc) * 0.5);
  const rotation =
    Math.abs(F) < 1e-12 && E >= H
      ? 0
      : Math.abs(F) < 1e-12
        ? Math.PI * 0.5
        : normalizeAngle(0.5 * Math.atan2(2 * F, E - H));
  return {
    rx: Math.max(1e-6, Math.sqrt(lam1)),
    ry: Math.max(1e-6, Math.sqrt(lam2)),
    rotation,
  };
}

function ellipseParamAngleForPoint(
  pt: Point2D,
  center: Point2D,
  rx: number,
  ry: number,
  rotation: number,
): number {
  const dx = pt.x - center.x;
  const dy = pt.y - center.y;
  const cos = Math.cos(-rotation);
  const sin = Math.sin(-rotation);
  const lx = dx * cos - dy * sin;
  const ly = dx * sin + dy * cos;
  return normalizeAngle(Math.atan2(ly / Math.max(ry, 1e-9), lx / Math.max(rx, 1e-9)));
}

export function mirrorEntity<T extends CadEntity>(
  entity: T,
  axisP1: Point2D,
  axisP2: Point2D,
): T {
  const e = cloneEntity(entity);
  const mr = (p: Point2D) => mirrorPoint(p, axisP1, axisP2);
  const axisAngle = angleBetweenPoints(axisP1, axisP2);
  const mirrorAngle = (a: number) => normalizeAngle(2 * axisAngle - a);

  switch (e.type) {
    case 'line':
      e.p1 = mr(e.p1);
      e.p2 = mr(e.p2);
      break;
    case 'polyline':
      e.vertices = e.vertices.map((v) => {
        const p = mr(v);
        return { x: p.x, y: p.y, bulge: v.bulge ? -v.bulge : 0 };
      });
      break;
    case 'circle':
    case 'donut':
      e.center = mr(e.center);
      break;
    case 'arc': {
      e.center = mr(e.center);
      const ns = mirrorAngle(e.endAngle);
      const ne = mirrorAngle(e.startAngle);
      e.startAngle = ns;
      e.endAngle = ne;
      break;
    }
    case 'ellipse':
      e.center = mr(e.center);
      e.rotation = mirrorAngle(e.rotation);
      if (e.startAngle !== undefined && e.endAngle !== undefined) {
        const s = e.startAngle;
        const en = e.endAngle;
        e.startAngle = normalizeAngle(-en);
        e.endAngle = normalizeAngle(-s);
      }
      break;
    case 'spline':
      e.points = e.points.map(mr);
      break;
    case 'xline':
    case 'ray': {
      const tip = mr({ x: e.origin.x + e.dir.x, y: e.origin.y + e.dir.y });
      e.origin = mr(e.origin);
      e.dir = unitDir(e.origin, tip);
      break;
    }
    case 'point':
      e.position = mr(e.position);
      break;
    case 'text': {
      e.position = mr(e.position);
      let newRot = mirrorAngle(e.rotation);
      if (newRot > Math.PI * 0.5 + 1e-4 && newRot <= Math.PI * 1.5 + 1e-4) {
        newRot = normalizeAngle(newRot + Math.PI);
        if (e.align === 'left') e.align = 'right';
        else if (e.align === 'right') e.align = 'left';
      }
      e.rotation = newRot;
      break;
    }
    case 'mtext': {
      const lineCount = Math.max(1, e.text.split('\n').length);
      const totalH = mtextShownHeight(lineCount, e.height, e.lineSpacing);
      const p00 = e.position;
      const p10 = polarPoint(p00, e.width, e.rotation);
      const p01 = polarPoint(p00, totalH, e.rotation - Math.PI * 0.5);
      let newRot = mirrorAngle(e.rotation);
      if (newRot > Math.PI * 0.5 + 1e-4 && newRot <= Math.PI * 1.5 + 1e-4) {
        newRot = normalizeAngle(newRot + Math.PI);
        e.position = mr(p10);
      } else {
        e.position = mr(p01);
      }
      e.rotation = newRot;
      break;
    }
    case 'insert':
      e.position = mr(e.position);
      e.scaleY = -e.scaleY;
      e.rotation = mirrorAngle(e.rotation);
      if (e.dynamicValues?.extraRotation) {
        e.dynamicValues = { ...e.dynamicValues, extraRotation: -e.dynamicValues.extraRotation };
      }
      if (e.clipPolygon) e.clipPolygon = e.clipPolygon.map(mr);
      if (e.attributeOverrides) e.attributeOverrides = transformAttributeOverrides(e.attributeOverrides, matMirrorAxis(axisP1, axisP2));
      break;
    case 'hatch':
    case 'gradient':
      transformFillLoops(e, mr);
      e.angle = (2 * axisAngle * RAD2DEG - e.angle + 360) % 360;
      break;
    case 'region':
      transformFillLoops(e, mr);
      if (e.curves) e.curves = mirrorRegionCurves(e.curves, axisP1, axisP2);
      break;
    case 'tolerance':
      e.position = mr(e.position);
      e.rotation = mirrorAngle(e.rotation ?? 0);
      break;
    case 'arctext': {
      e.center = mr(e.center);
      const ns = mirrorAngle(e.endAngle);
      const ne = mirrorAngle(e.startAngle);
      e.startAngle = ns;
      e.endAngle = ne;
      break;
    }
    case 'xref':
      e.position = mr(e.position);
      e.scaleY = -e.scaleY;
      e.rotation = mirrorAngle(e.rotation);
      if (e.clipPolygon) e.clipPolygon = e.clipPolygon.map(mr);
      if (e.clipOffPolygon) e.clipOffPolygon = e.clipOffPolygon.map(mr);
      break;
    case 'pdfunderlay':
      e.position = mr(e.position);
      e.mirrored = !e.mirrored;
      e.rotation = mirrorAngle(e.rotation);
      if (e.clipPolygon) e.clipPolygon = e.clipPolygon.map(mr);
      break;
    case 'dimension': {
      const prevRot = e.dimType === 'linear' ? effectiveLinearRotation(e) : undefined;
      if (e.extensionAngle !== undefined) e.extensionAngle = Math.PI - e.extensionAngle;
      e.p1 = mr(e.p1);
      e.p2 = mr(e.p2);
      if (e.p3) e.p3 = mr(e.p3);
      e.textPos = mr(e.textPos);
      if (e.userTextPos) e.userTextPos = mr(e.userTextPos);
      if (e.jogPoint) e.jogPoint = mr(e.jogPoint);
      if (e.breaks) e.breaks = e.breaks.map(mr);
      if (prevRot !== undefined) {
        const nextRot = mirrorAngle(prevRot);
        e.rotation = nextRot;
        const modPi = nextRot % Math.PI;
        e.linearDir =
          Math.abs(modPi) < 1e-4 || Math.abs(modPi - Math.PI) < 1e-4
            ? 'horizontal'
            : Math.abs(modPi - Math.PI * 0.5) < 1e-4
              ? 'vertical'
              : 'auto';
      }
      if (e.dimType === 'arcLength' && e.p3) {
        // Mirror reverses CCW arc winding; swap p2/p3 so arcLength preserves the same arc sweep!
        const tmp = e.p2;
        e.p2 = e.p3;
        e.p3 = tmp;
      }
      // The origin and the UCS X axis are mirrored too; the value has no sign, so it stays.
      transformOrdinateFrame(e, mr, mirrorAngle);
      transformArcExtent(e, mr);
      if (e.assocRef2?.pointRole === 'rim') {
        e.assocRef2 = { ...e.assocRef2, angle: angleBetweenPoints(e.p1, e.p2) };
      }
      break;
    }
    case 'leader':
      e.points = e.points.map(mr);
      if (e.extraLeaders) e.extraLeaders = e.extraLeaders.map((b) => b.map(mr));
      break;
    case 'wipeout':
    case 'mline':
      e.points = e.points.map(mr);
      break;
    case 'table': {
      const totalW = e.colWidths.reduce((a, b) => a + b, 0);
      const totalH = e.rowHeights.reduce((a, b) => a + b, 0) + (e.title ? e.textHeight * TABLE_TITLE_ROW : 0);
      const corners = [
        e.position,
        { x: e.position.x + totalW, y: e.position.y },
        { x: e.position.x + totalW, y: e.position.y - totalH },
        { x: e.position.x, y: e.position.y - totalH },
      ].map(mr);
      e.position = {
        x: Math.min(...corners.map((c) => c.x)),
        y: Math.max(...corners.map((c) => c.y)),
      };
      break;
    }
    case 'image': {
      const c = Math.cos(e.rotation);
      const s = Math.sin(e.rotation);
      const p00 = e.position;
      const p10 = { x: p00.x + e.width * c, y: p00.y + e.width * s };
      const p01 = { x: p00.x - e.height * s, y: p00.y + e.height * c };
      const p11 = { x: p10.x - e.height * s, y: p10.y + e.height * c };
      const re = reparameterizeImageFromCorners(mr(p00), mr(p10), mr(p11), mr(p01), true);
      e.position = re.position;
      e.width = re.width;
      e.height = re.height;
      e.rotation = re.rotation;
      if (e.clipPolygon) e.clipPolygon = e.clipPolygon.map(mr);
      if (e.clipOffPolygon) e.clipOffPolygon = e.clipOffPolygon.map(mr);
      break;
    }
  }
  transformEntityV4Meta(e, mr, 1);
  return e;
}

/** True when the linear part `a b c d` is a rotation, mirror and uniform scale (a circle stays a circle). */
function isConformalLinear(a: number, b: number, c: number, d: number): boolean {
  const sx = Math.sqrt(a * a + b * b);
  const sy = Math.sqrt(c * c + d * d);
  const maxS = Math.max(sx, sy);
  return maxS < 1e-12 || (Math.abs(sx - sy) <= 1e-6 * maxS && Math.abs(a * c + b * d) <= 1e-6 * sx * sy);
}

/** Result of `mapTextFrame`. One shared object, so mapping a text allocates nothing (block drawing is a hot loop). */
const textFrame = { height: 0, widthFactor: 1, obliqueDeg: 0 };

/**
 * Height, width factor and obliquing of a single-line text after the linear part `a b c d` of a block transform with
 * different X and Y scales, as AutoCAD's EXPLODE computes them (AutoCAD LT 2027): the height is the part of the
 * transformed, slanted up-vector across the new text direction, so it follows the Y scale and the width factor the
 * X scale, seen in the text's own direction. Scale 2,1 keeps height 2.5 and gives width factor 2. A mirror keeps the
 * obliquing. `cu`, `su`: cosine and sine of the text rotation; the new direction is its image, as for any other
 * transform. False when degenerate.
 */
function mapTextFrame(
  a: number,
  b: number,
  c: number,
  d: number,
  cu: number,
  su: number,
  height: number,
  widthFactor: number,
  obliqueDeg: number,
): boolean {
  const lux = a * cu + c * su;
  const luy = b * cu + d * su;
  const ru = Math.sqrt(lux * lux + luy * luy);
  const det = a * d - b * c;
  const phi = (obliqueDeg * Math.PI) / 180;
  const cp = obliqueDeg === 0 ? 1 : Math.cos(phi);
  const sp = obliqueDeg === 0 ? 0 : Math.sin(phi);
  if (ru < 1e-12 || Math.abs(det) < 1e-12 || cp < 1e-9 || !(height > 0)) return false;
  const h = (height * Math.abs(det) * cp) / ru;
  textFrame.height = h;
  textFrame.widthFactor = (widthFactor * height * ru) / h;
  if (det > 0) {
    // Slanted up-vector cos φ·v + sin φ·u, mapped, measured against the new direction u' and its normal v'.
    const yx = cu * sp - su * cp;
    const yy = su * sp + cu * cp;
    const lyx = a * yx + c * yy;
    const lyy = b * yx + d * yy;
    const ux = lux / ru;
    const uy = luy / ru;
    textFrame.obliqueDeg = Math.atan2(lyx * ux + lyy * uy, lyy * ux - lyx * uy) * RAD2DEG;
  } else {
    textFrame.obliqueDeg = obliqueDeg;
  }
  return true;
}

const textStyleMaps = new WeakMap<readonly TextStyle[], Map<string, TextStyle>>();

/** The named text style, case-insensitive like the renderers, from a map built once per style table. */
function findTextStyle(doc: Pick<CadDocument, 'textStyles'> | undefined, name: string | undefined): TextStyle | undefined {
  const styles = doc?.textStyles;
  if (!styles || !name) return undefined;
  let map = textStyleMaps.get(styles);
  if (!map) {
    map = new Map();
    for (let i = styles.length - 1; i >= 0; i--) map.set(styles[i].name.toLowerCase(), styles[i]);
    for (let i = styles.length - 1; i >= 0; i--) map.set(styles[i].name, styles[i]);
    textStyleMaps.set(styles, map);
  }
  return map.get(name) ?? map.get(name.toLowerCase());
}

/**
 * The lines of a plain MTEXT as TEXT, placed as Desk2D draws them (`mtextLineBaselines`). AutoCAD's EXPLODE does the
 * same in a block with different X and Y scales, where a paragraph cannot carry a width factor. Undefined for MTEXT
 * that a TEXT cannot hold: formatting codes, a field or a background mask.
 */
function mtextAsTextLines(e: MTextEntity): TextEntity[] | undefined {
  if (e.fieldExpr || e.backgroundMask) return undefined;
  // Every copy of the block has the same lines: parse them once per block entity. The checked fields guard against
  // a block entity changed in place.
  let hit = mtextLineCache.get(e);
  if (
    !hit ||
    hit.text !== e.text ||
    hit.height !== e.height ||
    hit.rotation !== e.rotation ||
    hit.lineSpacing !== e.lineSpacing ||
    hit.x !== e.position.x ||
    hit.y !== e.position.y
  ) {
    hit = {
      text: e.text,
      height: e.height,
      rotation: e.rotation,
      lineSpacing: e.lineSpacing,
      x: e.position.x,
      y: e.position.y,
      lines: /[\\{}]/.test(e.text) ? undefined : mtextLineBaselines(e),
    };
    mtextLineCache.set(e, hit);
  }
  if (!hit.lines) return undefined;
  const { type: _t, position: _p, text: _x, width: _w, lineSpacing: _l, backgroundMask: _b, maskColor: _m, fieldExpr: _f, ...rest } = e;
  return hit.lines.map((line, i) => ({
    ...rest,
    id: i === 0 ? e.id : `${e.id}_L${i}`,
    type: 'text',
    position: line.pos,
    text: line.text,
    align: 'left',
  }));
}

const mtextLineCache = new WeakMap<
  MTextEntity,
  { text: string; height: number; rotation: number; lineSpacing: number; x: number; y: number; lines: Array<{ text: string; pos: Point2D }> | undefined }
>();

/**
 * `doc` (optional) gives the text styles: a text without its own width factor or obliquing uses its style's, as it is
 * drawn, when a block with different X and Y scales gives it a width factor of its own.
 */
export function transformEntityByMatrix(entity: CadEntity, m: Matrix2D, doc?: Pick<CadDocument, 'textStyles'>): CadEntity {
  return transformOwnEntityByMatrix(cloneEntity(entity), m, doc);
}

/** `transformEntityByMatrix` on an entity the caller owns (a new object nobody else holds): it may be changed. */
function transformOwnEntityByMatrix(e: CadEntity, m: Matrix2D, doc?: Pick<CadDocument, 'textStyles'>): CadEntity {
  const tx = (p: Point2D) => matApply(m, p);
  const sx = Math.hypot(m.a, m.b);
  const sy = Math.hypot(m.c, m.d);
  const avgScale = (sx + sy) * 0.5;
  const rot = Math.atan2(m.b, m.a);
  const det = m.a * m.d - m.b * m.c;
  const flipped = det < 0;
  const maxS = Math.max(sx, sy);
  const isConformal =
    maxS < 1e-12 ||
    (Math.abs(sx - sy) <= 1e-6 * maxS &&
      Math.abs(m.a * m.c + m.b * m.d) <= 1e-6 * sx * sy);

  switch (e.type) {
    case 'line':
      e.p1 = tx(e.p1);
      e.p2 = tx(e.p2);
      break;
    case 'polyline': {
      // Under non-uniform scale or shear, a wide polyline's stroke thickness varies by segment direction
      // (e.g. a horizontal width-2 polyline scaled 2x in X and 1x in Y stays width 2, not 3!).
      // Convert its exact local-space stroked ribbon by affine matrix `m` into a filled SOLID hatch!
      if (!isConformal && e.width && e.width > 1e-6) {
        const localPts = samplePolyline(e.vertices, e.closed);
        const localRibbon = buildWidePolylineRibbonLoops(localPts, e.width, e.closed);
        if (localRibbon.length > 0) {
          const loops = localRibbon.map((loop) => loop.map(tx));
          const { vertices: _v, closed: _cl, width: _w, ...base } = e;
          return {
            ...base,
            type: 'hatch',
            pattern: 'SOLID',
            solidOpacity: 1,
            angle: 0,
            scale: 1,
            loops,
          } as HatchEntity;
        }
      }
      const hasBulge = e.vertices.some((v) => v.bulge && Math.abs(v.bulge) > 1e-7);
      if (!isConformal && hasBulge) {
        // Under non-uniform scale or shear, circular polyline bulges become elliptical arcs;
        // tessellate curved spans smoothly in local space then map every point by exact affine matrix `m`!
        const pieces = decomposePolyline(e.vertices, e.closed);
        const verts: PolylineVertex[] = [];
        for (let i = 0; i < pieces.length; i++) {
          const pc = pieces[i];
          if (pc.kind === 'line') {
            if (i === 0) {
              const p = tx(pc.p1);
              verts.push({ x: p.x, y: p.y, bulge: 0 });
            }
            if (!(e.closed && i === pieces.length - 1)) {
              const p = tx(pc.p2);
              verts.push({ x: p.x, y: p.y, bulge: 0 });
            }
          } else {
            const sweep = pc.arc.clockwise
              ? arcSweepCCW(pc.arc.endAngle, pc.arc.startAngle)
              : arcSweepCCW(pc.arc.startAngle, pc.arc.endAngle);
            const steps = Math.max(24, Math.ceil((sweep / TWO_PI) * 96));
            const sampled = sampleArc(pc.arc, undefined, steps);
            const startIdx = i === 0 ? 0 : 1;
            const endIdx = e.closed && i === pieces.length - 1 ? sampled.length - 1 : sampled.length;
            for (let k = startIdx; k < endIdx; k++) {
              const p = tx(sampled[k]);
              verts.push({ x: p.x, y: p.y, bulge: 0 });
            }
          }
        }
        e.vertices = verts;
      } else {
        e.vertices = e.vertices.map((v) => {
          const p = tx(v);
          return { x: p.x, y: p.y, bulge: v.bulge ? (flipped ? -v.bulge : v.bulge) : 0 };
        });
      }
      if (e.width && e.width > 0) e.width *= avgScale;
      break;
    }
    case 'circle': {
      const nc = tx(e.center);
      if (isConformal) {
        e.center = nc;
        e.radius *= avgScale;
        break;
      }
      // Exact 2x2 SVD ellipse conversion for non-uniformly scaled / sheared circles!
      const svd = unitCircleImageEllipse(m.a * e.radius, m.b * e.radius, m.c * e.radius, m.d * e.radius);
      const { radius: _r, ...base } = e;
      return {
        ...base,
        type: 'ellipse',
        center: nc,
        rx: svd.rx,
        ry: svd.ry,
        rotation: svd.rotation,
      } as EllipseEntity;
    }
    case 'donut': {
      const nc = tx(e.center);
      if (isConformal) {
        e.center = nc;
        e.innerRadius *= avgScale;
        e.outerRadius *= avgScale;
        break;
      }
      // Under non-uniform scale or shear, a circular annulus becomes a filled elliptical ring!
      const outerLoop: Point2D[] = [];
      for (let i = 0; i < 64; i++) {
        const a = (i / 64) * TWO_PI;
        outerLoop.push(tx({ x: e.center.x + e.outerRadius * Math.cos(a), y: e.center.y + e.outerRadius * Math.sin(a) }));
      }
      const loops: Point2D[][] = [outerLoop];
      if (e.innerRadius > 1e-6) {
        const innerLoop: Point2D[] = [];
        for (let i = 63; i >= 0; i--) {
          const a = (i / 64) * TWO_PI;
          innerLoop.push(tx({ x: e.center.x + e.innerRadius * Math.cos(a), y: e.center.y + e.innerRadius * Math.sin(a) }));
        }
        loops.push(innerLoop);
      }
      const { center: _c, innerRadius: _ir, outerRadius: _or, ...base } = e;
      return {
        ...base,
        type: 'hatch',
        pattern: 'SOLID',
        angle: 0,
        scale: 1,
        loops,
      } as HatchEntity;
    }
    case 'arc': {
      const { start, end } = arcEndpoints(e);
      const mid = arcMidpoint(e);
      const nc = tx(e.center);
      const ns = tx(start);
      const nm = tx(mid);
      const ne = tx(end);
      if (!isConformal) {
        // Exact 2x2 SVD elliptical arc conversion for non-uniformly scaled / sheared arcs!
        const svd = unitCircleImageEllipse(m.a * e.radius, m.b * e.radius, m.c * e.radius, m.d * e.radius);
        const t1 = ellipseParamAngleForPoint(ns, nc, svd.rx, svd.ry, svd.rotation);
        const t2 = ellipseParamAngleForPoint(nm, nc, svd.rx, svd.ry, svd.rotation);
        const t3 = ellipseParamAngleForPoint(ne, nc, svd.rx, svd.ry, svd.rotation);
        const s13 = arcSweepCCW(t1, t3);
        const s12 = arcSweepCCW(t1, t2);
        const { radius: _r, clockwise: _cw, ...base } = e;
        return {
          ...base,
          type: 'ellipse',
          center: nc,
          rx: svd.rx,
          ry: svd.ry,
          rotation: svd.rotation,
          startAngle: s12 <= s13 + 1e-4 ? t1 : t3,
          endAngle: s12 <= s13 + 1e-4 ? t3 : t1,
        } as EllipseEntity;
      }
      e.center = nc;
      e.radius *= avgScale;
      const a1 = normalizeAngle(angleBetweenPoints(nc, ns));
      const a2 = normalizeAngle(angleBetweenPoints(nc, nm));
      const a3 = normalizeAngle(angleBetweenPoints(nc, ne));
      // Keep arc passing through transformed midpoint
      const s13 = arcSweepCCW(a1, a3);
      const s12 = arcSweepCCW(a1, a2);
      if (s12 <= s13 + 1e-4) {
        e.startAngle = a1;
        e.endAngle = a3;
      } else {
        e.startAngle = a3;
        e.endAngle = a1;
      }
      e.clockwise = false;
      break;
    }
    case 'ellipse': {
      // Transform major & minor axis vectors linearly; use exact 2x2 SVD when sheared / non-uniformly scaled!
      const ux = e.rx * Math.cos(e.rotation);
      const uy = e.rx * Math.sin(e.rotation);
      const vx = -e.ry * Math.sin(e.rotation);
      const vy = e.ry * Math.cos(e.rotation);
      const ux2 = m.a * ux + m.c * uy;
      const uy2 = m.b * ux + m.d * uy;
      const vx2 = m.a * vx + m.c * vy;
      const vy2 = m.b * vx + m.d * vy;
      const nc = tx(e.center);
      const lenU = Math.hypot(ux2, uy2);
      const lenV = Math.hypot(vx2, vy2);
      const axesOrtho =
        lenU < 1e-12 ||
        lenV < 1e-12 ||
        Math.abs(ux2 * vx2 + uy2 * vy2) <= 1e-6 * lenU * lenV;
      if (axesOrtho) {
        e.center = nc;
        e.rx = Math.max(1e-6, lenU);
        e.ry = Math.max(1e-6, lenV);
        e.rotation = normalizeAngle(Math.atan2(uy2, ux2));
        if (flipped && e.startAngle !== undefined && e.endAngle !== undefined) {
          const s = e.startAngle;
          const en = e.endAngle;
          e.startAngle = normalizeAngle(-en);
          e.endAngle = normalizeAngle(-s);
        }
      } else {
        const svd = unitCircleImageEllipse(ux2, uy2, vx2, vy2);
        const origArc =
          e.startAngle !== undefined && e.endAngle !== undefined
            ? (() => {
                const sw = arcSweepCCW(e.startAngle, e.endAngle);
                return {
                  ns: tx(pointOnEllipse(e, e.startAngle)),
                  nm: tx(pointOnEllipse(e, e.startAngle + sw * 0.5)),
                  ne: tx(pointOnEllipse(e, e.endAngle)),
                };
              })()
            : null;
        e.center = nc;
        e.rx = svd.rx;
        e.ry = svd.ry;
        e.rotation = svd.rotation;
        if (origArc) {
          const t1 = ellipseParamAngleForPoint(origArc.ns, nc, svd.rx, svd.ry, svd.rotation);
          const t2 = ellipseParamAngleForPoint(origArc.nm, nc, svd.rx, svd.ry, svd.rotation);
          const t3 = ellipseParamAngleForPoint(origArc.ne, nc, svd.rx, svd.ry, svd.rotation);
          const s13 = arcSweepCCW(t1, t3);
          const s12 = arcSweepCCW(t1, t2);
          e.startAngle = s12 <= s13 + 1e-4 ? t1 : t3;
          e.endAngle = s12 <= s13 + 1e-4 ? t3 : t1;
        }
      }
      break;
    }
    case 'spline':
      e.points = e.points.map(tx);
      break;
    case 'xline':
    case 'ray': {
      const tip = tx({ x: e.origin.x + e.dir.x, y: e.origin.y + e.dir.y });
      e.origin = tx(e.origin);
      e.dir = unitDir(e.origin, tip);
      break;
    }
    case 'point':
      e.position = tx(e.position);
      break;
    case 'text': {
      e.position = tx(e.position);
      const dx = Math.cos(e.rotation);
      const dy = Math.sin(e.rotation);
      const style =
        isConformal || (e.widthFactor !== undefined && e.obliqueDeg !== undefined) ? undefined : findTextStyle(doc, e.styleName);
      if (
        !isConformal &&
        mapTextFrame(m.a, m.b, m.c, m.d, dx, dy, e.height, e.widthFactor ?? style?.widthFactor ?? 1, e.obliqueDeg ?? style?.obliqueDeg ?? 0)
      ) {
        e.height = textFrame.height;
        e.widthFactor = textFrame.widthFactor;
        if (e.obliqueDeg !== undefined || Math.abs(textFrame.obliqueDeg) > 1e-9) e.obliqueDeg = textFrame.obliqueDeg;
      } else {
        e.height *= avgScale;
      }
      let newRot = normalizeAngle(Math.atan2(m.b * dx + m.d * dy, m.a * dx + m.c * dy));
      // AutoCAD MIRRTEXT=0 readable-orientation rule: mirrored text stays upright and flips horizontal alignment!
      if (flipped && newRot > Math.PI * 0.5 + 1e-4 && newRot <= Math.PI * 1.5 + 1e-4) {
        newRot = normalizeAngle(newRot + Math.PI);
        if (e.align === 'left') e.align = 'right';
        else if (e.align === 'right') e.align = 'left';
      }
      e.rotation = newRot;
      break;
    }
    case 'mtext': {
      const lineCount = Math.max(1, e.text.split('\n').length);
      const totalH = mtextShownHeight(lineCount, e.height, e.lineSpacing);
      const p00 = e.position;
      const p10 = polarPoint(p00, e.width, e.rotation);
      const p01 = polarPoint(p00, totalH, e.rotation - Math.PI * 0.5);
      const q00 = tx(p00);
      const q10 = tx(p10);
      const q01 = tx(p01);
      // A paragraph has no width factor: with different scales its height follows the scale across its lines (a block
      // draws such MTEXT as TEXT lines, see `resolveInsertEntities`).
      const dx = Math.cos(e.rotation);
      const dy = Math.sin(e.rotation);
      if (!isConformal && mapTextFrame(m.a, m.b, m.c, m.d, dx, dy, e.height, 1, 0)) e.height = textFrame.height;
      else e.height *= avgScale;
      e.width = Math.max(1e-3, dist(q00, q10));
      let newRot = normalizeAngle(Math.atan2(m.b * dx + m.d * dy, m.a * dx + m.c * dy));
      if (flipped) {
        if (newRot > Math.PI * 0.5 + 1e-4 && newRot <= Math.PI * 1.5 + 1e-4) {
          newRot = normalizeAngle(newRot + Math.PI);
          e.position = q10;
        } else {
          e.position = q01;
        }
      } else {
        e.position = q00;
      }
      e.rotation = newRot;
      break;
    }
    case 'hatch': {
      transformFillLoops(e, tx);
      // One pattern scale and angle cannot show a pattern stretched by different X and Y scales. As AutoCAD's EXPLODE,
      // the pattern then keeps its scale and angle; only the boundary follows the block.
      if (!isConformal) break;
      e.scale *= avgScale;
      const ha = (e.angle * Math.PI) / 180;
      const hx = Math.cos(ha);
      const hy = Math.sin(ha);
      e.angle = (normalizeAngle(Math.atan2(m.b * hx + m.d * hy, m.a * hx + m.c * hy)) * RAD2DEG) % 360;
      break;
    }
    case 'dimension': {
      const prevRot = e.dimType === 'linear' ? effectiveLinearRotation(e) : undefined;
      e.p1 = tx(e.p1);
      e.p2 = tx(e.p2);
      if (e.p3) e.p3 = tx(e.p3);
      e.textPos = tx(e.textPos);
      if (e.userTextPos) e.userTextPos = tx(e.userTextPos);
      if (e.jogPoint) e.jogPoint = tx(e.jogPoint);
      if (e.breaks) e.breaks = e.breaks.map(tx);
      if (prevRot !== undefined) {
        const ux = Math.cos(prevRot);
        const uy = Math.sin(prevRot);
        const vx = m.a * ux + m.c * uy;
        const vy = m.b * ux + m.d * uy;
        if (Math.hypot(vx, vy) > 1e-9) {
          const nextRot = normalizeAngle(Math.atan2(vy, vx));
          e.rotation = nextRot;
          const modPi = nextRot % Math.PI;
          e.linearDir =
            Math.abs(modPi) < 1e-4 || Math.abs(modPi - Math.PI) < 1e-4
              ? 'horizontal'
              : Math.abs(modPi - Math.PI * 0.5) < 1e-4
                ? 'vertical'
                : 'auto';
        }
      }
      if (flipped && e.dimType === 'arcLength' && e.p3) {
        const tmp = e.p2;
        e.p2 = e.p3;
        e.p3 = tmp;
      }
      transformOrdinateFrame(e, tx, (a) => Math.atan2(m.b * Math.cos(a) + m.d * Math.sin(a), m.a * Math.cos(a) + m.c * Math.sin(a)));
      transformArcExtent(e, tx);
      if (e.assocRef2?.pointRole === 'rim') {
        e.assocRef2 = { ...e.assocRef2, angle: angleBetweenPoints(e.p1, e.p2) };
      }
      break;
    }
    case 'leader':
      e.points = e.points.map(tx);
      if (e.extraLeaders) e.extraLeaders = e.extraLeaders.map((b) => b.map(tx));
      e.textHeight *= avgScale;
      if (e.arrowSize) e.arrowSize *= avgScale;
      break;
    case 'insert':
      e.position = tx(e.position);
      e.scaleX *= sx;
      e.scaleY *= flipped ? -sy : sy;
      e.rotation = normalizeAngle(flipped ? rot - e.rotation : rot + e.rotation);
      if (flipped && e.dynamicValues?.extraRotation) {
        e.dynamicValues = { ...e.dynamicValues, extraRotation: -e.dynamicValues.extraRotation };
      }
      if (e.clipPolygon) e.clipPolygon = e.clipPolygon.map(tx);
      if (e.attributeOverrides) e.attributeOverrides = transformAttributeOverrides(e.attributeOverrides, m);
      break;
    case 'xref': {
      // Compose full 2x3 affine matrix m * mInner directly onto child geometry so mirrored & non-uniformly scaled nested XREFs are exact!
      const mInner = matBlockTransform(e.position, e.rotation, e.scaleX, e.scaleY, { x: 0, y: 0 });
      const mTotal = matMultiply(m, mInner);
      e.entities = e.entities.map((ch) => transformEntityByMatrix(ch, mTotal, doc));
      if (e.clipPolygon) e.clipPolygon = e.clipPolygon.map(tx);
      e.position = { x: 0, y: 0 };
      e.rotation = 0;
      e.scaleX = 1;
      e.scaleY = 1;
      break;
    }
    case 'pdfunderlay': {
      const mInner = getPdfUnderlayMatrix(e);
      const mTotal = matMultiply(m, mInner);
      const len1 = Math.hypot(mTotal.a, mTotal.b);
      const len2 = Math.hypot(mTotal.c, mTotal.d);
      const dot = mTotal.a * mTotal.c + mTotal.b * mTotal.d;
      const isSimilarity =
        len1 > 1e-9 &&
        Math.abs(len1 - len2) / len1 < 1e-4 &&
        Math.abs(dot) / (len1 * len2) < 1e-4;
      if (isSimilarity) {
        const det = mTotal.a * mTotal.d - mTotal.b * mTotal.c;
        e.position = { x: mTotal.e, y: mTotal.f };
        e.scale = len1;
        e.rotation = normalizeAngle(Math.atan2(mTotal.b, mTotal.a));
        e.mirrored = det < 0;
        if (e.clipPolygon) e.clipPolygon = e.clipPolygon.map(tx);
      } else {
        // Non-uniform / sheared transform: compute exact transformed AABB per page (supports mixed page sizes!)
        const curIdx = Math.max(0, Math.min(Math.max(0, e.pages.length - 1), (e.pageNumber || 1) - 1));
        const pageBounds = e.pages.map((_pg, idx) => {
          const dim = e.pageDimensions?.[idx] ?? { width: e.width, height: e.height };
          const c0 = matApply(mTotal, { x: 0, y: 0 });
          const c1 = matApply(mTotal, { x: dim.width, y: 0 });
          const c2 = matApply(mTotal, { x: dim.width, y: dim.height });
          const c3 = matApply(mTotal, { x: 0, y: dim.height });
          const minX = Math.min(c0.x, c1.x, c2.x, c3.x);
          const maxX = Math.max(c0.x, c1.x, c2.x, c3.x);
          const minY = Math.min(c0.y, c1.y, c2.y, c3.y);
          const maxY = Math.max(c0.y, c1.y, c2.y, c3.y);
          return { minX, minY, width: Math.max(1e-3, maxX - minX), height: Math.max(1e-3, maxY - minY) };
        });
        const activeBound = pageBounds[curIdx] ?? { minX: mTotal.e, minY: mTotal.f, width: e.width, height: e.height };
        e.pages = e.pages.map((pg, idx) => {
          const b = pageBounds[idx] ?? activeBound;
          const mShift: Matrix2D = {
            a: mTotal.a,
            b: mTotal.b,
            c: mTotal.c,
            d: mTotal.d,
            e: mTotal.e - b.minX,
            f: mTotal.f - b.minY,
          };
          return pg.map((ch) => transformEntityByMatrix(ch, mShift));
        });
        e.position = { x: activeBound.minX, y: activeBound.minY };
        e.width = activeBound.width;
        e.height = activeBound.height;
        if (e.pageDimensions) {
          e.pageDimensions = pageBounds.map((b) => ({ width: b.width, height: b.height }));
        }
        e.rotation = 0;
        e.scale = 1;
        e.mirrored = false;
        if (e.clipPolygon) e.clipPolygon = e.clipPolygon.map(tx);
      }
      break;
    }
    case 'gradient': {
      transformFillLoops(e, tx);
      const ga = (e.angle * Math.PI) / 180;
      const gx = Math.cos(ga);
      const gy = Math.sin(ga);
      e.angle = (normalizeAngle(Math.atan2(m.b * gx + m.d * gy, m.a * gx + m.c * gy)) * RAD2DEG) % 360;
      break;
    }
    case 'region':
      transformFillLoops(e, tx);
      if (e.curves) e.curves = transformRegionCurvesByMatrix(e.curves, m);
      break;
    case 'tolerance': {
      e.position = tx(e.position);
      e.height *= avgScale;
      const ra = e.rotation ?? 0;
      const rx = Math.cos(ra);
      const ry = Math.sin(ra);
      const txr = m.a * rx + m.c * ry;
      const tyr = m.b * rx + m.d * ry;
      if (Math.hypot(txr, tyr) > 1e-9) {
        e.rotation = Math.atan2(tyr, txr);
      }
      break;
    }
    case 'arctext': {
      const aStart = polarPoint(e.center, e.radius, e.startAngle);
      const aMid = polarPoint(e.center, e.radius, (e.startAngle + e.endAngle) * 0.5);
      const aEnd = polarPoint(e.center, e.radius, e.endAngle);
      const nc = tx(e.center);
      const ns = tx(aStart);
      const nm = tx(aMid);
      const ne = tx(aEnd);
      e.center = nc;
      e.radius *= avgScale;
      e.height *= avgScale;
      if (e.offsetFromArc) e.offsetFromArc *= avgScale;
      const ang1 = normalizeAngle(angleBetweenPoints(nc, ns));
      const ang2 = normalizeAngle(angleBetweenPoints(nc, nm));
      const ang3 = normalizeAngle(angleBetweenPoints(nc, ne));
      if (arcSweepCCW(ang1, ang2) <= arcSweepCCW(ang1, ang3) + 1e-4) {
        e.startAngle = ang1;
        e.endAngle = ang3;
      } else {
        e.startAngle = ang3;
        e.endAngle = ang1;
      }
      break;
    }
    case 'wipeout':
      e.points = e.points.map(tx);
      break;
    case 'mline':
      e.points = e.points.map(tx);
      e.width *= avgScale;
      break;
    case 'table': {
      const totalW = e.colWidths.reduce((a, b) => a + b, 0);
      const totalH = e.rowHeights.reduce((a, b) => a + b, 0) + (e.title ? e.textHeight * TABLE_TITLE_ROW : 0);
      if (flipped) {
        const corners = [
          e.position,
          { x: e.position.x + totalW, y: e.position.y },
          { x: e.position.x + totalW, y: e.position.y - totalH },
          { x: e.position.x, y: e.position.y - totalH },
        ].map(tx);
        e.position = {
          x: Math.min(...corners.map((c) => c.x)),
          y: Math.max(...corners.map((c) => c.y)),
        };
      } else {
        e.position = moveTableCentre(e, tx, sx, sy, avgScale);
      }
      e.colWidths = e.colWidths.map((w) => w * sx);
      e.rowHeights = e.rowHeights.map((h) => h * sy);
      e.textHeight *= avgScale;
      break;
    }
    case 'image': {
      const c = Math.cos(e.rotation);
      const s = Math.sin(e.rotation);
      const p00 = e.position;
      const p10 = { x: p00.x + e.width * c, y: p00.y + e.width * s };
      const p01 = { x: p00.x - e.height * s, y: p00.y + e.height * c };
      const p11 = { x: p10.x - e.height * s, y: p10.y + e.height * c };
      const re = reparameterizeImageFromCorners(tx(p00), tx(p10), tx(p11), tx(p01), flipped);
      e.position = re.position;
      e.width = re.width;
      e.height = re.height;
      e.rotation = re.rotation;
      if (e.clipPolygon) e.clipPolygon = e.clipPolygon.map(tx);
      break;
    }
  }
  transformEntityV4Meta(e, tx, avgScale);
  return e;
}

function pointInAnyBox(p: Point2D, boxes: readonly BBox[]): boolean {
  for (let i = 0; i < boxes.length; i++) {
    if (bboxContainsPoint(boxes[i], p)) return true;
  }
  return false;
}

/**
 * Zero-allocation check: does `entity` have at least one stretchable vertex or anchor inside any of `boxes`?
 * Matches `stretchEntity` / `stretchEntityMulti` 1:1.
 */
export function entityHasStretchPointInBoxes(entity: CadEntity, boxes: readonly BBox[]): boolean {
  if (boxes.length === 0) return false;
  switch (entity.type) {
    case 'line':
      return pointInAnyBox(entity.p1, boxes) || pointInAnyBox(entity.p2, boxes);
    case 'arc': {
      const { start, end } = arcEndpoints(entity);
      return pointInAnyBox(start, boxes) || pointInAnyBox(end, boxes) || pointInAnyBox(entity.center, boxes);
    }
    case 'polyline':
      return entity.vertices.some((v) => pointInAnyBox(v, boxes));
    case 'spline':
      return entity.points.some((p) => pointInAnyBox(p, boxes));
    case 'hatch':
    case 'gradient':
    case 'region':
      if (entity.loops.some((loop) => loop.some((p) => pointInAnyBox(p, boxes)))) return true;
      if (
        entity.type !== 'region' &&
        entity.associativeBoundary?.loops.some((loop) => loop.some((p) => pointInAnyBox(p, boxes)))
      ) {
        return true;
      }
      return false;
    case 'dimension':
      return (
        pointInAnyBox(entity.p1, boxes) ||
        pointInAnyBox(entity.p2, boxes) ||
        (entity.p3 ? pointInAnyBox(entity.p3, boxes) : false) ||
        pointInAnyBox(entity.textPos, boxes) ||
        (entity.userTextPos ? pointInAnyBox(entity.userTextPos, boxes) : false) ||
        (entity.jogPoint ? pointInAnyBox(entity.jogPoint, boxes) : false)
      );
    case 'leader':
      if (entity.points.some((p) => pointInAnyBox(p, boxes))) return true;
      if (entity.extraLeaders?.some((b) => b.some((p) => pointInAnyBox(p, boxes)))) return true;
      return false;
    case 'wipeout':
    case 'mline':
      return entity.points.some((p) => pointInAnyBox(p, boxes));
    default:
      return (
        ('center' in entity && pointInAnyBox(entity.center, boxes)) ||
        ('position' in entity && pointInAnyBox(entity.position, boxes))
      );
  }
}

/**
 * Collect world positions of stretchable vertices/anchors of `entity` that fall inside any of `boxes`.
 * Used for rendering live stretch-vertex markers on the overlay canvas.
 */
export function collectStretchPointsInBoxes(
  entity: CadEntity,
  boxes: readonly BBox[],
  out: Point2D[],
  cap = 120,
): void {
  if (boxes.length === 0 || out.length >= cap) return;
  const pushIf = (p: Point2D) => {
    if (out.length < cap && pointInAnyBox(p, boxes)) out.push(p);
  };
  switch (entity.type) {
    case 'line':
      pushIf(entity.p1);
      pushIf(entity.p2);
      break;
    case 'arc': {
      const { start, end } = arcEndpoints(entity);
      pushIf(start);
      pushIf(end);
      pushIf(entity.center);
      break;
    }
    case 'polyline':
      for (const v of entity.vertices) {
        if (out.length >= cap) break;
        pushIf(v);
      }
      break;
    case 'spline':
      for (const p of entity.points) {
        if (out.length >= cap) break;
        pushIf(p);
      }
      break;
    case 'hatch':
    case 'gradient':
    case 'region':
      for (const loop of entity.loops) {
        for (const p of loop) {
          if (out.length >= cap) return;
          pushIf(p);
        }
      }
      break;
    case 'dimension':
      pushIf(entity.p1);
      pushIf(entity.p2);
      if (entity.p3) pushIf(entity.p3);
      pushIf(entity.textPos);
      if (entity.userTextPos) pushIf(entity.userTextPos);
      if (entity.jogPoint) pushIf(entity.jogPoint);
      break;
    case 'leader':
      for (const p of entity.points) {
        if (out.length >= cap) return;
        pushIf(p);
      }
      if (entity.extraLeaders) {
        for (const b of entity.extraLeaders) {
          for (const p of b) {
            if (out.length >= cap) return;
            pushIf(p);
          }
        }
      }
      break;
    case 'wipeout':
    case 'mline':
      for (const p of entity.points) {
        if (out.length >= cap) break;
        pushIf(p);
      }
      break;
    default:
      if ('center' in entity) pushIf(entity.center);
      else if ('position' in entity) pushIf(entity.position);
      break;
  }
}

// When STRETCH translates a whole fillet, its linked value and arrows move as one, even if the
// window misses the text or includes only one dimension anchor. A one-end reshape is handled
// separately by repairDimensionVertexRefs, which preserves the position along the reshaped arc.
function radialSourceMoves(entity: CadEntity, boxes: readonly BBox[], doc: CadDocument): boolean | undefined {
  if (entity.type !== 'dimension' || (entity.dimType !== 'radius' && entity.dimType !== 'diameter')) return undefined;
  const ref = entity.assocRef1;
  if (ref?.pointRole !== 'center') return undefined;
  const source = getEntityById(doc, ref.entityId);
  if (!source) return undefined;
  if (isEntityLocked(source, doc) || !isEntityVisible(source, doc)) return false;
  if (source.type === 'polyline') {
    const i = ref.vertexIndex;
    if (i === undefined || !polylineSegmentBulge(source, i)) return undefined;
    return pointInAnyBox(source.vertices[i], boxes) && pointInAnyBox(source.vertices[polylineSegmentEnd(source, i)], boxes);
  }
  if (source.type === 'circle') return pointInAnyBox(source.center, boxes);
  if (source.type !== 'arc') return undefined;
  const { start, end } = arcEndpoints(source);
  return pointInAnyBox(source.center, boxes) || (pointInAnyBox(start, boxes) && pointInAnyBox(end, boxes));
}

/** Return IDs of all visible, unlocked entities in `doc` that will be affected by stretching `boxes`. */
export function findStretchAffectedIds(doc: CadDocument, boxes: readonly BBox[]): string[] {
  if (boxes.length === 0) return [];
  const ids: string[] = [];
  for (const e of doc.entities) {
    if (isEntityVisible(e, doc) && !isEntityLocked(e, doc) && (entityHasStretchPointInBoxes(e, boxes) || radialSourceMoves(e, boxes, doc))) {
      ids.push(e.id);
    }
  }
  return ids;
}

/** AutoCAD STRETCH / MSTRETCH: move only vertices inside any of `boxes` by `delta` in one atomic pass. */
export function stretchEntityMulti<T extends CadEntity>(
  entity: T,
  boxes: readonly BBox[],
  delta: Point2D,
  doc?: CadDocument,
): T {
  const radialMove = doc && radialSourceMoves(entity, boxes, doc);
  if (radialMove) return translateEntity(entity, delta.x, delta.y);
  if (!entityHasStretchPointInBoxes(entity, boxes)) return entity;
  const e = cloneEntity(entity);
  const mvIf = (p: Point2D): Point2D =>
    pointInAnyBox(p, boxes) ? { x: p.x + delta.x, y: p.y + delta.y } : p;

  switch (e.type) {
    case 'line':
      e.p1 = mvIf(e.p1);
      e.p2 = mvIf(e.p2);
      break;
    case 'arc': {
      const { start, end } = arcEndpoints(e);
      const startIn = pointInAnyBox(start, boxes);
      const endIn = pointInAnyBox(end, boxes);
      const centerIn = pointInAnyBox(e.center, boxes);
      if ((startIn && endIn) || centerIn) {
        return translateEntity(e, delta.x, delta.y);
      }
      if (startIn || endIn) {
        const oldChord = dist(start, end);
        const newStart = startIn ? { x: start.x + delta.x, y: start.y + delta.y } : start;
        const newEnd = endIn ? { x: end.x + delta.x, y: end.y + delta.y } : end;
        const newChord = dist(newStart, newEnd);
        if (oldChord > EPS && newChord > EPS) {
          const oldBulge = arcToBulge(e.startAngle, e.endAngle, !!e.clockwise);
          const signedSagitta = oldBulge * (oldChord * 0.5);
          const nextArc = bulgeToArc(newStart, newEnd, (2 * signedSagitta) / newChord);
          if (nextArc && Number.isFinite(nextArc.radius) && nextArc.radius > EPS) {
            e.center = nextArc.center;
            e.radius = nextArc.radius;
            e.startAngle = nextArc.startAngle;
            e.endAngle = nextArc.endAngle;
            e.clockwise = nextArc.clockwise;
          }
        }
      }
      break;
    }
    case 'polyline':
      e.vertices = e.vertices.map((v) => {
        const np = mvIf(v);
        return { ...v, x: np.x, y: np.y };
      });
      break;
    case 'spline':
      e.points = e.points.map(mvIf);
      break;
    case 'hatch':
    case 'gradient':
      transformFillLoops(e, mvIf);
      break;
    case 'region':
      if (e.curves && e.curves.length > 0) {
        e.curves = stretchRegionCurves(e.loops, e.curves, (p) => pointInAnyBox(p, boxes), delta.x, delta.y);
      }
      transformFillLoops(e, mvIf);
      break;
    case 'dimension':
      if (e.dimType === 'ordinate' && !e.ordinateAxis) {
        e.ordinateAxis = ordinateMeasurement(e).isY ? 'y' : 'x';
      }
      // vaeg-doer-maal-01: every measured point is in the window, so the whole dimension moves: its line and value
      // keep their distance to the geometry. An ordinate keeps its datum, so it is stretched point by point below.
      // A linked radial dimension follows its source above. An unlinked one moves only its selected points.
      if (e.dimType !== 'radius' && e.dimType !== 'diameter' && e.dimType !== 'ordinate' &&
          pointInAnyBox(e.p1, boxes) && pointInAnyBox(e.p2, boxes) && (!e.p3 || pointInAnyBox(e.p3, boxes))) {
        return translateEntity(entity, delta.x, delta.y);
      }
      const autoAxis = e.dimType === 'linear' && e.rotation === undefined && (e.linearDir ?? 'auto') === 'auto'
        ? effectiveLinearRotation(e) : undefined;
      // A linked centre or rim inside the window is not a vertex of the plate. Moving just
      // that anchor would make associative sync shift the text back by half the displacement.
      if (radialMove === undefined) {
        e.p1 = mvIf(e.p1);
        e.p2 = mvIf(e.p2);
      }
      if (e.p3) e.p3 = mvIf(e.p3);
      e.textPos = mvIf(e.textPos);
      if (e.userTextPos) e.userTextPos = mvIf(e.userTextPos);
      // gns-rediger-01 (G5): the jog vertex and the break marks inside the window move with the dimension.
      if (e.jogPoint) e.jogPoint = mvIf(e.jogPoint);
      if (e.breaks) e.breaks = e.breaks.map(mvIf);
      transformOrdinateFrame(e, mvIf);
      // Stretched at one end only: a linear dimension keeps measuring along the axis it had.
      if (autoAxis !== undefined && effectiveLinearRotation(e) !== autoAxis) e.linearDir = autoAxis === 0 ? 'horizontal' : 'vertical';
      break;
    case 'leader':
      e.points = e.points.map(mvIf);
      if (e.extraLeaders) e.extraLeaders = e.extraLeaders.map((b) => b.map(mvIf));
      break;
    case 'wipeout':
    case 'mline':
      e.points = e.points.map(mvIf);
      break;
    default:
      // For circles, arcs, blocks, text: if center/position inside any box, move whole entity
      if (
        ('center' in e && pointInAnyBox(e.center, boxes)) ||
        ('position' in e && pointInAnyBox(e.position, boxes))
      ) {
        return translateEntity(e, delta.x, delta.y);
      }
  }
  return e;
}

/** AutoCAD STRETCH: move only vertices inside `box` by `delta`, keeping exterior vertices fixed! */
export function stretchEntity<T extends CadEntity>(
  entity: T,
  box: BBox,
  delta: Point2D,
  doc?: CadDocument,
): T {
  return stretchEntityMulti(entity, [box], delta, doc);
}

// ---------- EXPLODE & JOIN ----------

/** Cell text inset in the drawing units used by the table. */
export function tableCellInset(textHeight: number, columnWidth: number): number {
  return Math.min(textHeight / 3, columnWidth / 10);
}

/** What EXPLODE did with one block (`explodeInsertOneLevel`). */
export interface ExplodeOneLevelResult {
  /** The loose objects and the nested INSERTs that replace the block, in drawing order. */
  entities: CadEntity[];
  /** Nested blocks kept as blocks. */
  keptBlocks: number;
  /** Nested blocks broken up because no INSERT can show them: different X and Y scales with a rotation skew them. */
  skewedBlocks: number;
  /** Nested blocks broken up because the clipping boundary of the exploded block cuts them. */
  clippedBlocks: number;
}

/** True when a block, through its nested INSERTs, reaches one of `names` (a block that contains itself). */
function blockReaches(doc: CadDocument, name: string, names: ReadonlySet<string>, seen = new Set<string>(), depth = 0): boolean {
  if (names.has(name)) return true;
  if (seen.has(name) || depth > MAX_BLOCK_RECURSION_DEPTH) return false;
  seen.add(name);
  const block = blockOf(doc, name);
  if (!block || !Array.isArray(block.entities)) return false;
  return block.entities.some((e) => e.type === 'insert' && blockReaches(doc, e.blockName, names, seen, depth + 1));
}

/**
 * The nested INSERT `child` of `ins` (block space, placed by `ins`'s matrix `m`) as one INSERT in the drawing, with
 * the combined position, scale and rotation, or null when no INSERT can show it: different X and Y scales of the
 * outer block with a rotation of the nested one skew it. Its attribute values stay with it; ATTRIB placements read
 * from DXF/DWG (block space of `ins`) are moved into the drawing so the text stays where it was.
 */
function hoistNestedInsert(
  child: InsertEntity,
  ins: InsertEntity,
  m: Matrix2D,
  effParentLayer: string,
  doc: CadDocument,
  block: BlockDefinition | undefined,
): InsertEntity | null {
  const extra = child.dynamicValues?.extraRotation ?? 0;
  const bp = block?.basePoint ?? { x: 0, y: 0 };
  const total = matMultiply(m, matBlockTransform(child.position, (child.rotation || 0) + extra, child.scaleX, child.scaleY, bp));
  const n1 = Math.hypot(total.a, total.b);
  const n2 = Math.hypot(total.c, total.d);
  if (!(n1 > 1e-12) || !(n2 > 1e-12) || Math.abs(total.a * total.c + total.b * total.d) > 1e-10 * n1 * n2) return null;
  // Mirrored: keep the sign on X when the nested or outer block was mirrored in X (−1,1 stays −1,1, not 1,−1 at 180°).
  const mirrored = total.a * total.d - total.b * total.c < 0;
  const sx = mirrored && Math.sign(child.scaleX) * Math.sign(ins.scaleX) < 0 ? -n1 : n1;
  const rot = Math.atan2(total.b / sx, total.a / sx);
  const sy = -Math.sin(rot) * total.c + Math.cos(rot) * total.d;
  const position = matApply(m, child.position);
  const check = matBlockTransform(position, rot, sx, sy, bp);
  const tol = 1e-9 * Math.max(n1, n2);
  if (
    Math.abs(check.a - total.a) > tol || Math.abs(check.b - total.b) > tol ||
    Math.abs(check.c - total.c) > tol || Math.abs(check.d - total.d) > tol ||
    Math.abs(check.e - total.e) > 1e-9 * (1 + Math.abs(total.e)) || Math.abs(check.f - total.f) > 1e-9 * (1 + Math.abs(total.f))
  ) {
    return null;
  }
  const styled = inheritInsertStyle(child, ins, effParentLayer, doc);
  const out: InsertEntity = {
    ...styled,
    id: createId(),
    layer: child.layer === '0' ? effParentLayer : child.layer,
    position,
    scaleX: sx,
    scaleY: sy,
    rotation: normalizeAngle(rot - extra),
  };
  delete out.dxfHandle;
  if (child.clipPolygon) out.clipPolygon = child.clipPolygon.map((p) => matApply(m, p));
  if (child.attributeOverrides) {
    const texts = block ? resolveBlockAttributeTexts(child, block, m, { includeExtraAttributes: true }) : [];
    const overrides: NonNullable<InsertEntity['attributeOverrides']> = {};
    for (const [key, ov] of Object.entries(child.attributeOverrides)) {
      const next = { ...ov };
      const t = texts.find((x) => x.id === `${child.id}_att_${key}`);
      if (ov.position) next.position = matApply(m, ov.position);
      if (t && ov.rotation !== undefined) {
        next.rotation = t.rotation;
        next.align = t.align;
      }
      if (t && ov.height !== undefined) {
        next.height = t.height;
        if (ov.rotation !== undefined) {
          next.widthFactor = t.widthFactor;
          next.obliqueDeg = t.obliqueDeg ?? 0;
        }
      }
      overrides[key] = next;
    }
    out.attributeOverrides = overrides;
  }
  return out;
}

// Record exact input identities across a single edit. No drawing fields, copies
// or exports inherit the mapping; it expires with the replacement object.
const replacementSources = new WeakMap<CadEntity, readonly string[]>();
export function recordReplacementSources(piece: CadEntity, ids: readonly string[]): void {
  replacementSources.set(piece, ids);
}
export function sourcesOfReplacement(piece: CadEntity): readonly string[] | undefined {
  return replacementSources.get(piece);
}

/**
 * EXPLODE of one block: breaks it up one level. Its own objects become loose objects exactly as `explodeEntity` makes
 * them (layer 0 and ByBlock taken from the block, attribute values as text), and each nested block becomes an INSERT
 * in the drawing with the combined position, scale and rotation, so it can be exploded again. A nested block that no
 * INSERT can show (skewed) or that the block's clipping boundary cuts is broken up as before, so the drawing always
 * looks exactly as it did. Other callers that need loose geometry (export, nesting, laser, BURST, MCP) keep using
 * `explodeEntity`, which still breaks up all levels.
 */
export function explodeInsertOneLevel(ins: InsertEntity, doc: CadDocument): ExplodeOneLevelResult {
  const options: ResolveInsertOptions = { applyLayerVisibility: false };
  const clip = ins.clipPolygon && ins.clipPolygon.length >= 3 ? ins.clipPolygon : undefined;
  const kept = new Set<CadEntity>();
  let skewedBlocks = 0;
  let clippedBlocks = 0;
  const hook: NestedInsertHook = (child, m, effParentLayer, ancestors) => {
    if (ancestors.has(child.blockName)) return undefined;
    const block = blockOf(doc, child.blockName);
    if (block && blockReaches(doc, child.blockName, ancestors)) return undefined;
    const hoisted = hoistNestedInsert(child, ins, m, effParentLayer, doc, block);
    if (!hoisted) {
      if (block) skewedBlocks++;
      return undefined;
    }
    if (clip && block) {
      const shown = resolveNestedInsert(child, ins, doc, 0, ancestors, m, effParentLayer, options);
      let bb = emptyBBox();
      for (const e of shown) bb = bboxUnion(bb, entityBBox(e, doc));
      const corners = [
        { x: bb.minX, y: bb.minY }, { x: bb.maxX, y: bb.minY }, { x: bb.maxX, y: bb.maxY }, { x: bb.minX, y: bb.maxY },
      ];
      if (isBBoxValid(bb) && !isPathFullyInsidePolygons(corners, true, [clip])) {
        clippedBlocks++;
        return shown;
      }
    }
    kept.add(hoisted);
    return [hoisted];
  };
  const resolved = resolveInsertLevel(ins, doc, 0, new Set(), undefined, undefined, options, hook);
  let entities: CadEntity[] = resolved;
  if (clip) {
    entities = [];
    let run: CadEntity[] = [];
    const flush = () => {
      if (run.length) entities.push(...clipEntitiesToPolygon(run, clip, doc));
      run = [];
    };
    for (const e of resolved) {
      if (kept.has(e)) {
        flush();
        entities.push(e);
      } else {
        run.push(e);
      }
    }
    flush();
  }
  const idMap = new Map<string, string>();
  const ambiguous = new Set<string>();
  entities = entities.map((c) => {
    if (kept.has(c)) return c;
    const newId = createId();
    if (idMap.has(c.id)) ambiguous.add(c.id);
    else idMap.set(c.id, newId);
    const next = { ...c, id: newId } as CadEntity;
    if (next.type === 'dimension') delete next.blockPaperSpace;
    if ('dxfHandle' in next) delete (next as { dxfHandle?: string }).dxfHandle;
    return next;
  });
  entities = entities.map((e) => (kept.has(e) ? e : remapFilletMemoryIds(e, idMap, ambiguous)));
  for (const dup of ambiguous) idMap.delete(dup);
  if (idMap.size > 0) {
    entities = entities.map((e) => {
      if (e.type !== 'dimension') return e;
      const remapRef = (ref: typeof e.assocRef1) => {
        if (!ref) return undefined;
        const mapped = idMap.get(ref.entityId);
        return mapped ? { ...ref, entityId: mapped } : undefined;
      };
      const remapIds = (ids: readonly string[] | undefined) => {
        if (!ids?.length) return undefined;
        const mapped = ids.map((id) => idMap.get(id)).filter((id): id is string => Boolean(id));
        return mapped.length ? mapped : undefined;
      };
      if (!e.assocRef1 && !e.assocRef2 && !e.assocRef3 && !e.holeCountRefs?.length && !e.holePartIds?.length) return e;
      const holeCountRefs = remapIds(e.holeCountRefs);
      const holePartIds = holeCountRefs ? remapIds(e.holePartIds) : undefined;
      return {
        ...e,
        assocRef1: remapRef(e.assocRef1),
        assocRef2: remapRef(e.assocRef2),
        assocRef3: remapRef(e.assocRef3),
        holeCountRefs,
        holePartIds,
      };
    });
  }
  if (doc.isoLinks?.length) for (const piece of entities) recordReplacementSources(piece, [ins.id]);
  return { entities, keptBlocks: kept.size, skewedBlocks, clippedBlocks };
}

export function explodeEntity(entity: CadEntity, doc: CadDocument, options?: ResolveInsertOptions): CadEntity[] | null {
  const pieces = explodeGeometry(entity, doc, options);
  if (pieces && doc.isoLinks?.length) for (const piece of pieces) recordReplacementSources(piece, [entity.id]);
  return pieces;
}

function explodeGeometry(entity: CadEntity, doc: CadDocument, options?: ResolveInsertOptions): CadEntity[] | null {
  const style = {
    layer: entity.layer,
    color: entity.color,
    linetype: entity.linetype,
    lineweight: entity.lineweight,
    ltscale: entity.ltscale,
    visible: entity.visible,
  };

  if (entity.type === 'polyline') {
    const pieces = decomposePolyline(entity.vertices, entity.closed);
    if (pieces.length === 0) return null;
    return pieces.map((pc) =>
      pc.kind === 'line'
        ? ({ ...style, id: createId(), type: 'line', p1: pc.p1, p2: pc.p2 } as LineEntity)
        : ({
            ...style,
            id: createId(),
            type: 'arc',
            center: pc.arc.center,
            radius: pc.arc.radius,
            startAngle: pc.arc.startAngle,
            endAngle: pc.arc.endAngle,
            clockwise: pc.arc.clockwise,
          } as ArcEntity),
    );
  }

  if (entity.type === 'insert') {
    let children = resolveInsertEntities(entity, doc, 0, new Set(), undefined, undefined, { ...options, applyLayerVisibility: false });
    if (entity.clipPolygon && entity.clipPolygon.length >= 3) {
      children = clipEntitiesToPolygon(children, entity.clipPolygon, doc);
    }
    const paths = options?.blockPaths;
    const idMap = new Map<string, string>();
    const ambiguous = new Set<string>();
    const mapped = children.map((c) => {
      const newId = createId();
      if (idMap.has(c.id)) ambiguous.add(c.id);
      else idMap.set(c.id, newId);
      const next = { ...c, id: newId } as CadEntity;
      if (next.type === 'dimension') delete next.blockPaperSpace;
      if ('dxfHandle' in next) delete (next as { dxfHandle?: string }).dxfHandle;
      return { orig: c, next };
    });
    const out = mapped.map(({ orig, next }) => {
      const finalEnt = remapFilletMemoryIds(next, idMap, ambiguous);
      const path = paths?.get(orig);
      if (path) paths!.set(finalEnt, path);
      return finalEnt;
    });
    for (const dup of ambiguous) idMap.delete(dup);
    return out.map((e) => {
      if (e.type !== 'dimension') return e;
      if (!e.assocRef1 && !e.assocRef2 && !e.assocRef3 && !e.holeCountRefs?.length && !e.holePartIds?.length) return e;
      const remapRef = (ref: typeof e.assocRef1) => {
        if (!ref) return undefined;
        const mapped = idMap.get(ref.entityId);
        return mapped ? { ...ref, entityId: mapped } : undefined;
      };
      const remapIds = (ids: readonly string[] | undefined) => {
        if (!ids?.length) return undefined;
        const mapped = ids.map((id) => idMap.get(id)).filter((id): id is string => Boolean(id));
        return mapped.length ? mapped : undefined;
      };
      const holeCountRefs = remapIds(e.holeCountRefs);
      const holePartIds = holeCountRefs ? remapIds(e.holePartIds) : undefined;
      const nextDim = {
        ...e,
        assocRef1: remapRef(e.assocRef1),
        assocRef2: remapRef(e.assocRef2),
        assocRef3: remapRef(e.assocRef3),
        holeCountRefs,
        holePartIds,
      };
      const path = paths?.get(e);
      if (path) paths!.set(nextDim, path);
      return nextDim;
    });
  }

  if (entity.type === 'donut') {
    const midR = (entity.innerRadius + entity.outerRadius) * 0.5;
    const thick = Math.max(1e-4, entity.outerRadius - entity.innerRadius);
    if (midR > 1e-5) {
      return [
        {
          ...style,
          id: createId(),
          type: 'polyline',
          closed: true,
          width: thick,
          vertices: [
            { x: entity.center.x + midR, y: entity.center.y, bulge: 1 },
            { x: entity.center.x - midR, y: entity.center.y, bulge: 1 },
          ],
        } as PolylineEntity,
      ];
    }
    return [
      { ...style, id: createId(), type: 'circle', center: { ...entity.center }, radius: entity.outerRadius },
    ];
  }

  if (entity.type === 'dimension') {
    const ds = resolveDimStyle(entity, doc);
    const g = computeDimensionGeometry(entity, doc, true);
    const sc = entity.dimScale ?? ds.scale ?? 1;
    const th = ds.textHeight * sc;
    const out: CadEntity[] = [];
    if (g.jogPath && g.jogPath.length >= 2) {
      for (const [a, b] of joggedDimensionSegments(entity, g, doc)) {
        out.push({ ...style, id: createId(), type: 'line', p1: a, p2: b });
      }
    } else if (g.arc) {
      out.push({
        ...style,
        id: createId(),
        type: 'arc',
        center: g.arc.center,
        radius: g.arc.radius,
        startAngle: g.arc.startAngle,
        endAngle: g.arc.endAngle,
      });
    } else if (!g.dimLineHidden) {
      out.push({ ...style, id: createId(), type: 'line', p1: g.dimLineStart, p2: g.dimLineEnd });
    }
    for (const [p1, p2] of g.extraLines ?? []) out.push({ ...style, id: createId(), type: 'line', p1, p2 });
    for (const tk of computeDimensionTicks(entity, g, doc)) {
      if (tk.kind === 'archtick') {
        out.push({ ...style, id: createId(), type: 'line', p1: tk.p1, p2: tk.p2 });
        if (tk.ext) out.push({ ...style, id: createId(), type: 'line', p1: tk.ext[0], p2: tk.ext[1] });
      } else {
        out.push({
          ...style,
          id: createId(),
          type: 'hatch',
          pattern: 'SOLID',
          solidOpacity: 1,
          angle: 0,
          scale: 1,
          loops: [tk.kind === 'dot' ? tk.loop : tk.triangle],
        } as HatchEntity);
      }
    }
    if (g.ext1Start && g.ext1End) {
      out.push({ ...style, id: createId(), type: 'line', p1: g.ext1Start, p2: g.ext1End });
    }
    if (g.ext2Start && g.ext2End) {
      out.push({ ...style, id: createId(), type: 'line', p1: g.ext2Start, p2: g.ext2End });
    }
    // The extension arc of a radius or diameter (maal-hjaelpebue-01): an arc, as in other CAD programs.
    for (const arc of g.arcExtensions ?? []) {
      out.push({ ...style, id: createId(), type: 'arc', center: { ...arc.center }, radius: arc.radius, startAngle: arc.startAngle, endAngle: arc.endAngle, clockwise: false });
    }
    out.push({
      ...style,
      id: createId(),
      type: 'text',
      position: computeDimensionTextPos(g, th),
      text: g.label,
      height: th,
      rotation: g.textAngle,
      align: 'center',
    });
    // DIMINSPECT: the frame and its label and rate, so EXPLODE and DWG keep what the screen shows (maal-hjaelpebue-02 F3).
    const insp = dimensionInspectionLayout(entity, g, th);
    for (const stroke of insp?.strokes ?? []) {
      out.push({ ...style, id: createId(), type: 'polyline', vertices: stroke.map((p) => ({ x: p.x, y: p.y })), closed: false });
    }
    for (const t of insp?.texts ?? []) {
      out.push({ ...style, id: createId(), type: 'text', position: t.pos, text: t.text, height: insp!.fontHeight, rotation: insp!.angle, align: 'center' });
    }
    return out;
  }

  if (entity.type === 'hatch') {
    const out: CadEntity[] = [];
    for (const loop of entity.loops) {
      if (loop.length >= 2) {
        out.push({
          ...style,
          id: createId(),
          type: 'polyline',
          vertices: loop.map((p) => ({ x: p.x, y: p.y })),
          closed: true,
        });
      }
    }
    return out.length > 0 ? out : null;
  }

  if (entity.type === 'leader') {
    const out: CadEntity[] = [];
    const arrSz = entity.arrowSize ?? doc.dimStyle?.arrowSize ?? 4;
    for (const branch of [entity.points, ...(entity.extraLeaders ?? [])]) {
      for (let i = 0; i < branch.length - 1; i++) {
        out.push({ ...style, id: createId(), type: 'line', p1: branch[i], p2: branch[i + 1] });
      }
      if (branch.length >= 2 && arrSz > 1e-4 && dist(branch[0], branch[1]) > 1e-4) {
        out.push({
          ...style,
          id: createId(),
          type: 'hatch',
          pattern: 'SOLID',
          solidOpacity: 1,
          angle: 0,
          scale: 1,
          loops: [makeArrowTriangle(branch[0], angleBetweenPoints(branch[0], branch[1]), arrSz)],
        } as HatchEntity);
      }
    }
    const leaderText = entity.text ? leaderTextPlacement(entity, effectiveLeaderTextHeight(doc, entity)) : null;
    if (leaderText) {
      out.push({
        ...style,
        id: createId(),
        type: 'text',
        position: leaderText.position,
        text: entity.text,
        height: entity.textHeight,
        rotation: leaderText.rotation,
        align: leaderText.align,
        ...(entity.styleName ? { styleName: entity.styleName } : {}),
        ...(entity.fontFamily ? { fontFamily: entity.fontFamily } : {}),
        ...(entity.widthFactor !== undefined ? { widthFactor: entity.widthFactor } : {}),
        ...(entity.obliqueDeg !== undefined ? { obliqueDeg: entity.obliqueDeg } : {}),
        ...(entity.bold !== undefined ? { bold: entity.bold } : {}),
        ...(entity.italic !== undefined ? { italic: entity.italic } : {}),
        ...(entity.annotative ? { annotative: true } : {}),
      });
    }
    return out;
  }

  if (entity.type === 'mline') {
    const { left, right } = computeMLineOutlines(entity.points, entity.width, entity.justification, entity.closed);
    const out: CadEntity[] = [];
    if (entity.joints?.length || entity.openings?.length) {
      for (const [p1, p2] of wallSegments(entity, doc)) {
        out.push({ ...style, id: createId(), type: 'line', p1, p2 });
      }
    } else {
      for (const face of [left, right]) {
        const count = entity.closed ? face.length : face.length - 1;
        for (let i = 0; i < count; i++) {
          out.push({ ...style, id: createId(), type: 'line', p1: face[i], p2: face[(i + 1) % face.length] });
        }
      }
    }
    if (!entity.joints?.length && !entity.openings?.length && !entity.closed && entity.caps && left.length >= 2 && right.length >= 2) {
      out.push({ ...style, id: createId(), type: 'line', p1: left[0], p2: right[0] });
      out.push({ ...style, id: createId(), type: 'line', p1: left[left.length - 1], p2: right[right.length - 1] });
    }
    return out;
  }

  if (entity.type === 'wipeout' && entity.points.length >= 3) {
    return [{ ...style, id: createId(), type: 'polyline', vertices: entity.points.map((p) => ({ x: p.x, y: p.y })), closed: true }];
  }

  if (entity.type === 'pdfunderlay') {
    const cached = getPdfUnderlayWorldEntities(entity, true, doc);
    if (cached.length === 0) return null;
    return cached.map((c) => ({
      ...cloneEntity(c.entity),
      id: createId(),
      layer: entity.layer,
    }));
  }

  if (entity.type === 'table') {
    const out: CadEntity[] = [];
    const totalW = entity.colWidths.reduce((a, b) => a + b, 0);
    const titleH = entity.title ? entity.textHeight * TABLE_TITLE_ROW : 0;
    const totalH = titleH + entity.rowHeights.reduce((a, b) => a + b, 0);
    // Horizontal lines
    let cy = entity.position.y;
    out.push({ ...style, id: createId(), type: 'line', p1: { x: entity.position.x, y: cy }, p2: { x: entity.position.x + totalW, y: cy } });
    if (entity.title) {
      out.push({ ...style, id: createId(), type: 'text', position: { x: entity.position.x + totalW * 0.5, y: tableTextBaseline(cy, titleH, entity.textHeight * TABLE_TITLE_SCALE) }, text: entity.title, height: entity.textHeight * TABLE_TITLE_SCALE, rotation: 0, align: 'center', bold: true });
      cy -= titleH;
      out.push({ ...style, id: createId(), type: 'line', p1: { x: entity.position.x, y: cy }, p2: { x: entity.position.x + totalW, y: cy } });
    }
    for (let r = 0; r < entity.rows; r++) {
      const rh = entity.rowHeights[r] ?? entity.textHeight * 2;
      let cx = entity.position.x;
      for (let c = 0; c < entity.cols; c++) {
        const cw = entity.colWidths[c] ?? 60;
        const val = entity.cells[r]?.[c] ?? '';
        if (val) {
          out.push({ ...style, id: createId(), type: 'text', position: { x: cx + tableCellInset(entity.textHeight, cw), y: tableTextBaseline(cy, rh, entity.textHeight) }, text: val, height: entity.textHeight, rotation: 0, align: 'left' });
        }
        cx += cw;
      }
      cy -= rh;
      out.push({ ...style, id: createId(), type: 'line', p1: { x: entity.position.x, y: cy }, p2: { x: entity.position.x + totalW, y: cy } });
    }
    // Vertical lines
    let vx = entity.position.x;
    for (let c = 0; c <= entity.cols; c++) {
      const startY = c === 0 || c === entity.cols ? entity.position.y : entity.position.y - titleH;
      out.push({ ...style, id: createId(), type: 'line', p1: { x: vx, y: startY }, p2: { x: vx, y: entity.position.y - totalH } });
      if (c < entity.cols) vx += entity.colWidths[c] ?? 60;
    }
    return out;
  }

  return null;
}

// Record traversal while assembling the chain. Endpoint searches after the fact
// cannot distinguish reversed spans or several edges meeting at the same vertex.
export interface JoinSpan { id: string; first: number; forward: boolean }
export type JoinPaths = Map<string, JoinSpan[]>;

/** AutoCAD JOIN: connect touching lines, arcs, and open polylines into continuous LWPolylines in O(N)! */
export function joinEntities(
  entities: readonly CadEntity[],
  tol = 1e-3,
  closedOnly = false,
  paths?: JoinPaths,
): { joined: PolylineEntity[]; consumedIds: Set<string>; consumedIdsByChain: Set<string>[] } {
  if (closedOnly) {
    interface ChainSeg {
      start: Point2D;
      end: Point2D;
      bulge: number;
    }
    interface ChainPiece {
      sourceId: string;
      start: Point2D;
      end: Point2D;
      segs: ChainSeg[];
      template: CadEntity;
    }

    const reversePiece = (p: ChainPiece): ChainPiece => ({
      ...p,
      start: p.end,
      end: p.start,
      segs: p.segs
        .slice()
        .reverse()
        .map((s) => ({ start: s.end, end: s.start, bulge: -s.bulge })),
    });

    const pieces: ChainPiece[] = [];
    for (const e of entities) {
      if (e.type === 'line') {
        pieces.push({
          sourceId: e.id,
          start: e.p1,
          end: e.p2,
          segs: [{ start: e.p1, end: e.p2, bulge: 0 }],
          template: e,
        });
      } else if (e.type === 'arc') {
        const { start, end } = arcEndpoints(e);
        const bulge = arcToBulge(e.startAngle, e.endAngle, !!e.clockwise);
        pieces.push({
          sourceId: e.id,
          start,
          end,
          segs: [{ start, end, bulge }],
          template: e,
        });
      } else if (e.type === 'polyline' && !e.closed) {
        const dec = decomposePolyline(e.vertices, false);
        if (dec.length === 0) continue;
        // Keep an open polyline as ONE atomic chain piece (connecting only at its outer endpoints)
        // so JOIN / Auto-Join never tears a multi-segment polyline apart or drops unconsumed branches!
        const segs: ChainSeg[] = dec.map((pc) => ({
          start: pc.p1,
          end: pc.p2,
          bulge: pc.kind === 'arc' ? arcToBulge(pc.arc.startAngle, pc.arc.endAngle, !!pc.arc.clockwise) : 0,
        }));
        pieces.push({
          sourceId: e.id,
          start: segs[0].start,
          end: segs[segs.length - 1].end,
          segs,
          template: e,
        });
      }
    }

    if (pieces.length < 2) return { joined: [], consumedIds: new Set(), consumedIdsByChain: [] };

    const closedConsumedIdsByChain: Set<string>[] = [];
    const emitJoinedPolyline = (chain: ChainPiece[], closed: boolean, joinedOut: PolylineEntity[], consumedOut: Set<string>) => {
      const allSegs: ChainSeg[] = chain.flatMap((c) => c.segs);
      const vertices: PolylineVertex[] = allSegs.map((s) => ({
        x: s.start.x,
        y: s.start.y,
        bulge: s.bulge || undefined,
      }));
      if (!closed) {
        const last = allSegs[allSegs.length - 1];
        vertices.push({ x: last.end.x, y: last.end.y });
      }
      const tmpl = chain[0].template;
      joinedOut.push({
        id: createId(),
        type: 'polyline',
        layer: tmpl.layer,
        color: tmpl.color,
        linetype: tmpl.linetype,
        lineweight: tmpl.lineweight,
        ltscale: tmpl.ltscale,
        vertices,
        closed,
      });
      const chainSources = new Set<string>();
      for (const c of chain) {
        consumedOut.add(c.sourceId);
        chainSources.add(c.sourceId);
      }
      closedConsumedIdsByChain.push(chainSources);
    };

    // O(N log N) planar exterior-boundary cycle extraction:
    // 1. O(N) quantized spatial clustering of endpoints within `tol`
    // 2. Canonical duplicate-edge filtering
    // 3. O(N) queue-based 2-core spur peeling
    // 4. Canonical geometric (x, y) seed order + CCW exterior-hug angle sweep with path-compressed live-slot pointers
    //    so shared-corner figure-8s, shared-edge diagonals, high-degree hubs, and large coordinates are 100% deterministic & fast!
    const cellSize = Math.max(tol, 1e-6);
    const nodeCoords: Point2D[] = [];
    const grid = new Map<string, number[]>();
    const internNode = (p: Point2D): number => {
      const gx = Math.round(p.x / cellSize);
      const gy = Math.round(p.y / cellSize);
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          const bucket = grid.get(`${gx + dx},${gy + dy}`);
          if (!bucket) continue;
          for (const nid of bucket) {
            if (eqPt(p, nodeCoords[nid], tol)) return nid;
          }
        }
      }
      const nid = nodeCoords.length;
      nodeCoords.push(p);
      const key = `${gx},${gy}`;
      const list = grid.get(key);
      if (list) list.push(nid);
      else grid.set(key, [nid]);
      return nid;
    };

    const startNodes = new Array<number>(pieces.length);
    const endNodes = new Array<number>(pieces.length);
    for (let i = 0; i < pieces.length; i++) {
      startNodes[i] = internNode(pieces[i].start);
      endNodes[i] = internNode(pieces[i].end);
    }

    const qNum = (v: number) => Math.round(v / cellSize);
    const qSegBulge = (s: ChainSeg) => {
      if (!s.bulge || Math.abs(s.bulge) <= 1e-12) return '0';
      const chord = Math.hypot(s.end.x - s.start.x, s.end.y - s.start.y);
      const sagittaQ = Math.round((0.5 * chord * s.bulge) / cellSize);
      const bulgeQ = Math.round(s.bulge * 1e9);
      return `${sagittaQ}:${bulgeQ}`;
    };
    const segSeqKey = (segs: readonly ChainSeg[]) =>
      segs
        .map((s) => `${qNum(s.start.x)},${qNum(s.start.y)}>${qNum(s.end.x)},${qNum(s.end.y)}:${qSegBulge(s)}`)
        .join('|');
    const canonicalPieceKey = (p: ChainPiece, u: number, v: number): string => {
      if (p.segs.length === 1) {
        const s0 = p.segs[0];
        if (u < v) return `1:${u}-${v}:${qSegBulge(s0)}`;
        if (v < u) return `1:${v}-${u}:${qSegBulge({ start: s0.end, end: s0.start, bulge: -s0.bulge })}`;
        const fwd = qSegBulge(s0);
        const rev = qSegBulge({ start: s0.end, end: s0.start, bulge: -s0.bulge });
        return fwd < rev ? `1:${u}-${v}:${fwd}` : `1:${u}-${v}:${rev}`;
      }
      const fwd = segSeqKey(p.segs);
      const rev = segSeqKey(reversePiece(p).segs);
      if (u < v) return `m:${u}-${v}:${fwd}`;
      if (v < u) return `m:${v}-${u}:${rev}`;
      return fwd < rev ? `m:${u}-${v}:${fwd}` : `m:${u}-${v}:${rev}`;
    };

    // Deduplicate identical overlapping edges so a duplicated edge on a square never collapses into a 2-point zero-area loop!
    const eligible = new Array<boolean>(pieces.length).fill(true);
    const seenPieceKeys = new Set<string>();
    for (let i = 0; i < pieces.length; i++) {
      const key = canonicalPieceKey(pieces[i], startNodes[i], endNodes[i]);
      if (seenPieceKeys.has(key)) {
        eligible[i] = false;
      } else {
        seenPieceKeys.add(key);
      }
    }

    const TWO_PI = Math.PI * 2;
    const normAng = (a: number): number => {
      let r = a % TWO_PI;
      if (r < 0) r += TWO_PI;
      if (r >= TWO_PI - 1e-12) r = 0;
      return r;
    };
    const outgoingTangent = (seg: ChainSeg): number => {
      const chord = Math.atan2(seg.end.y - seg.start.y, seg.end.x - seg.start.x);
      return normAng(seg.bulge ? chord - 2 * Math.atan(seg.bulge) : chord);
    };
    const incomingRevTangent = (seg: ChainSeg): number => {
      const chordRev = Math.atan2(seg.start.y - seg.end.y, seg.start.x - seg.end.x);
      return normAng(seg.bulge ? chordRev + 2 * Math.atan(seg.bulge) : chordRev);
    };
    // Exact signed curvature κ = (4 * bulge) / (chord * (1 + bulge²)):
    // negative = curves RIGHT (CW / exterior-hugging), 0 = straight line, positive = curves LEFT (CCW / inward).
    const outgoingCurvature = (seg: ChainSeg): number => {
      if (!seg.bulge || Math.abs(seg.bulge) <= 1e-12) return 0;
      const chord = Math.hypot(seg.end.x - seg.start.x, seg.end.y - seg.start.y);
      if (chord <= 1e-12) return 0;
      return (4 * seg.bulge) / (chord * (1 + seg.bulge * seg.bulge));
    };

    interface AdjEntry {
      pieceIdx: number;
      otherNode: number;
      forward: boolean;
      angle: number;
      curvature: number;
      chordLen: number;
      /** Exact local departure direction φ(s) = θ + 0.5·κ·s at micro-step s (strictly transitive, beats float64 ULP at 1e8!) */
      effAngle: number;
    }

    const adj: AdjEntry[][] = Array.from({ length: nodeCoords.length }, () => []);
    const deg = new Array<number>(nodeCoords.length).fill(0);
    for (let i = 0; i < pieces.length; i++) {
      if (!eligible[i]) continue;
      const u = startNodes[i];
      const v = endNodes[i];
      const p = pieces[i];
      const s0 = p.segs[0];
      const fwdAng = outgoingTangent(s0);
      const fwdCurv = outgoingCurvature(s0);
      const fwdChord = Math.hypot(s0.end.x - s0.start.x, s0.end.y - s0.start.y);
      adj[u].push({ pieceIdx: i, otherNode: v, forward: true, angle: fwdAng, curvature: fwdCurv, chordLen: fwdChord, effAngle: fwdAng });
      deg[u]++;
      if (v !== u) {
        const revSeg0 = reversePiece(p).segs[0];
        const revAng = outgoingTangent(revSeg0);
        const revCurv = outgoingCurvature(revSeg0);
        const revChord = Math.hypot(revSeg0.end.x - revSeg0.start.x, revSeg0.end.y - revSeg0.start.y);
        adj[v].push({ pieceIdx: i, otherNode: u, forward: false, angle: revAng, curvature: revCurv, chordLen: revChord, effAngle: revAng });
        deg[v]++;
      } else {
        deg[u]++;
      }
    }

    const used = new Array<boolean>(pieces.length).fill(false);
    const peelSpurs = (seedNodes?: Iterable<number>) => {
      const queue: number[] = [];
      if (seedNodes) {
        for (const n of seedNodes) {
          if (deg[n] === 1) queue.push(n);
        }
      } else {
        for (let n = 0; n < deg.length; n++) {
          if (deg[n] === 1) queue.push(n);
        }
      }
      let head = 0;
      while (head < queue.length) {
        const n = queue[head++];
        if (deg[n] !== 1) continue;
        for (const entry of adj[n]) {
          const pi = entry.pieceIdx;
          if (!eligible[pi] || used[pi]) continue;
          eligible[pi] = false;
          const u = startNodes[pi];
          const v = endNodes[pi];
          deg[u]--;
          if (v !== u) {
            deg[v]--;
            if (deg[v] === 1) queue.push(v);
          } else {
            deg[u]--;
          }
          if (deg[u] === 1) queue.push(u);
        }
      }
    };
    // Peel dead-end spurs FIRST so tiny open spurs cannot shrink `minChord`/`stepS` at a tangency node!
    peelSpurs();

    // Compute per-node micro-step s ONLY over surviving 2-core eligible edges so curved tangent edges separate cleanly
    // above float64 ULP noise (even at 1e8 coords!) while straight lines (κ = 0) retain exact float64 angular precision!
    const nodeStepS = new Float64Array(adj.length);
    for (let n = 0; n < adj.length; n++) {
      const list = adj[n].filter((e) => eligible[e.pieceIdx]);
      adj[n] = list;
      if (list.length === 0) continue;
      let minChord = Infinity;
      for (const e of list) {
        if (e.chordLen > 1e-12 && e.chordLen < minChord) minChord = e.chordLen;
      }
      if (!Number.isFinite(minChord)) minChord = 1;
      const nc = nodeCoords[n];
      const coordScale = Math.max(Math.abs(nc.x), Math.abs(nc.y), 1);
      const ulpAng = (64 * Number.EPSILON * coordScale) / Math.max(minChord, 1e-9);
      const stepS = Math.min(minChord * 1e-4, Math.max(1e-6, ulpAng * 200));
      nodeStepS[n] = stepS;
      for (const e of list) {
        e.effAngle = e.curvature !== 0 ? normAng(e.angle + 0.5 * e.curvature * stepS) : e.angle;
      }
      list.sort((a, b) => {
        if (a.effAngle !== b.effAngle) return a.effAngle - b.effAngle;
        if (a.angle !== b.angle) return a.angle - b.angle;
        if (a.curvature !== b.curvature) return a.curvature - b.curvature;
        const pa = nodeCoords[a.otherNode];
        const pb = nodeCoords[b.otherNode];
        if (pa.x !== pb.x) return pa.x - pb.x;
        return pa.y - pb.y;
      });
    }

    // Path-compressed circular skip table per node: permanently dead (`!eligible || used`) slots are skipped in amortized O(1)!
    const nextSlot: Int32Array[] = adj.map((list) => {
      const arr = new Int32Array(list.length);
      for (let k = 0; k < list.length; k++) arr[k] = k;
      return arr;
    });
    const findLiveSlot = (node: number, startSlot: number): number => {
      const list = adj[node];
      const len = list.length;
      if (len === 0) return -1;
      const nxt = nextSlot[node];
      let cur = startSlot % len;
      if (cur < 0) cur += len;
      let steps = 0;
      const visited: number[] = [];
      let seen: Set<number> | null = null;
      while (steps < len) {
        const pi = list[cur].pieceIdx;
        if (eligible[pi] && !used[pi]) {
          for (const v of visited) nxt[v] = cur;
          return cur;
        }
        const jump = nxt[cur];
        if (jump === -1) break;
        if (steps === 4) seen = new Set(visited);
        if (seen) {
          if (seen.has(cur)) break;
          seen.add(cur);
        }
        visited.push(cur);
        const nextIdx = jump === cur ? (cur + 1) % len : jump;
        if (nextIdx === cur) break;
        cur = nextIdx;
        steps++;
      }
      // Entire adjacency list is exhausted
      for (const v of visited) nxt[v] = -1;
      return -1;
    };

    const pickNextCcwEdge = (
      node: number,
      refAngle: number,
      inclusive: boolean,
      inStack: Set<number>,
    ): AdjEntry | null => {
      const list = adj[node];
      const len = list.length;
      if (len === 0) return null;
      // Binary search first slot with effAngle > refAngle (or >= refAngle for seed)
      let lo = 0;
      let hi = len;
      const eps = 1e-12;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        const ok = inclusive ? list[mid].effAngle >= refAngle - eps : list[mid].effAngle > refAngle + eps;
        if (ok) hi = mid;
        else lo = mid + 1;
      }
      let slot = lo === len ? 0 : lo;
      // At most 2 incident edges can be in `inStack` (since stack is a simple path), so skipping them is O(1)!
      for (let tries = 0; tries < 4; tries++) {
        const live = findLiveSlot(node, slot);
        if (live === -1) return null;
        const entry = list[live];
        if (!inStack.has(entry.pieceIdx)) return entry;
        slot = (live + 1) % len;
      }
      return null;
    };

    // Coordinate-shifted exact area (chord + circular-segment bulge area) so coordinates at 1e8+ retain full float64 precision!
    const closedChainArea = (chain: readonly ChainPiece[]): number => {
      if (chain.length === 0 || chain[0].segs.length === 0) return 0;
      const ox = chain[0].segs[0].start.x;
      const oy = chain[0].segs[0].start.y;
      let area = 0;
      for (const c of chain) {
        for (const s of c.segs) {
          const ax = s.start.x - ox;
          const ay = s.start.y - oy;
          const bx = s.end.x - ox;
          const by = s.end.y - oy;
          area += 0.5 * (ax * by - bx * ay);
          if (Math.abs(s.bulge) > 1e-9) {
            const chord = Math.hypot(bx - ax, by - ay);
            if (chord > 1e-9) {
              const theta = 4 * Math.atan(s.bulge);
              const sinHalf = Math.sin(Math.abs(theta) / 2);
              if (sinHalf > 1e-9) {
                const r = chord / (2 * sinHalf);
                area += 0.5 * r * r * (theta - Math.sin(theta));
              }
            }
          }
        }
      }
      return Math.abs(area);
    };
    const minLoopArea = tol * tol;

    // Unified strict (minX, minY) exterior seed queue:
    // Includes interior arc leftmost extrema (θ = π) and interior open-polyline vertices alongside all endpoint nodes,
    // so curved outer contours (e.g., 90°+270° circle + chord) and near-collinear interior vertices ALWAYS seed on the true exterior!
    type SeedCandidate =
      | { kind: 'pieceExtreme'; pieceIdx: number; forward: boolean; minX: number; minY: number }
      | { kind: 'node'; node: number; minX: number; minY: number };
    const seeds: SeedCandidate[] = [];
    for (let n = 0; n < nodeCoords.length; n++) {
      seeds.push({ kind: 'node', node: n, minX: nodeCoords[n].x, minY: nodeCoords[n].y });
    }
    for (let i = 0; i < pieces.length; i++) {
      if (!eligible[i]) continue;
      const p = pieces[i];
      let bestX = Math.min(p.start.x, p.end.x);
      let bestY = p.start.x <= p.end.x ? p.start.y : p.end.y;
      let hasInterior = false;
      let bestForward = true;

      for (let k = 0; k < p.segs.length; k++) {
        const s = p.segs[k];
        // Check interior arc leftmost extreme (θ = π)
        if (Math.abs(s.bulge) > 1e-9) {
          const arc = bulgeToArc(s.start, s.end, s.bulge);
          if (arc && isAngleOnArc(Math.PI, arc.startAngle, arc.endAngle, arc.clockwise)) {
            const lx = arc.center.x - arc.radius;
            const ly = arc.center.y;
            if (lx < bestX - 1e-9 || (Math.abs(lx - bestX) <= 1e-9 && ly < bestY - 1e-9)) {
              bestX = lx;
              bestY = ly;
              hasInterior = true;
              // At θ = π, CCW (bulge > 0) travels DOWN (-Y) keeping exterior (-X) on the RIGHT!
              bestForward = s.bulge > 0;
            }
          }
        }
        // Check interior polyline vertex (s.end when k < p.segs.length - 1)
        if (k < p.segs.length - 1) {
          const v = s.end;
          if (v.x < bestX - 1e-9 || (Math.abs(v.x - bestX) <= 1e-9 && v.y < bestY - 1e-9)) {
            const nextSeg = p.segs[k + 1];
            const d1x = v.x - s.start.x;
            const d1y = v.y - s.start.y;
            const d2x = nextSeg.end.x - v.x;
            const d2y = nextSeg.end.y - v.y;
            const cross = d1x * d2y - d1y * d2x;
            bestX = v.x;
            bestY = v.y;
            hasInterior = true;
            // Positive cross product = CCW turn (exterior on RIGHT); tie-break by outgoing Y downward
            bestForward = Math.abs(cross) > 1e-12 ? cross > 0 : d2y < d1y;
          }
        }
      }
      if (hasInterior) {
        seeds.push({ kind: 'pieceExtreme', pieceIdx: i, forward: bestForward, minX: bestX, minY: bestY });
      }
    }
    seeds.sort((a, b) => {
      if (a.minX !== b.minX) return a.minX - b.minX;
      if (a.minY !== b.minY) return a.minY - b.minY;
      return a.kind === b.kind ? 0 : a.kind === 'pieceExtreme' ? -1 : 1;
    });

    const joined: PolylineEntity[] = [];
    const consumedIds = new Set<string>();
    const SOUTH_ANGLE = (3 * Math.PI) / 2;

    const runWalkFromSeed = (seedIdx: number, startNode: number, endNode: number, forward: boolean) => {
      if (!eligible[seedIdx] || used[seedIdx]) return;
      if (endNode === startNode) {
        eligible[seedIdx] = false;
        return;
      }
      const inStack = new Set<number>([seedIdx]);
      const seedPiece = forward ? pieces[seedIdx] : reversePiece(pieces[seedIdx]);
      const stack: { pieceIdx: number; piece: ChainPiece; fromNode: number; toNode: number }[] = [
        { pieceIdx: seedIdx, piece: seedPiece, fromNode: startNode, toNode: endNode },
      ];
      const nodePos = new Map<number, number>([
        [startNode, 0],
        [endNode, 1],
      ]);

      while (stack.length > 0) {
        const top = stack[stack.length - 1];
        const cur = top.toNode;
        const lastSeg = top.piece.segs[top.piece.segs.length - 1];
        const revAngle = incomingRevTangent(lastSeg);
        const revCurv = -outgoingCurvature(lastSeg);
        const revEffAngle = revCurv !== 0 ? normAng(revAngle + 0.5 * revCurv * nodeStepS[cur]) : revAngle;
        const nextEntry = pickNextCcwEdge(cur, revEffAngle, false, inStack);

        if (!nextEntry) {
          const popped = stack.pop()!;
          nodePos.delete(popped.toNode);
          inStack.delete(popped.pieceIdx);
          if (stack.length === 0) nodePos.delete(popped.fromNode);
          eligible[popped.pieceIdx] = false;
          continue;
        }

        const nextIdx = nextEntry.pieceIdx;
        const nextNode = nextEntry.otherNode;
        const nextPiece = nextEntry.forward ? pieces[nextIdx] : reversePiece(pieces[nextIdx]);
        inStack.add(nextIdx);
        stack.push({ pieceIdx: nextIdx, piece: nextPiece, fromNode: cur, toNode: nextNode });

        const hitPos = nodePos.get(nextNode);
        if (hitPos !== undefined) {
          const cycleEntries = stack.splice(hitPos);
          for (const ce of cycleEntries) {
            inStack.delete(ce.pieceIdx);
            if (ce.toNode !== nextNode) nodePos.delete(ce.toNode);
          }
          if (stack.length === 0) nodePos.delete(nextNode);

          const cyclePieces = cycleEntries.map((ce) => ce.piece);
          const uniqueSources = new Set(cyclePieces.map((cp) => cp.sourceId));
          const touchedNodes = new Set<number>();
          if (uniqueSources.size >= 2 && closedChainArea(cyclePieces) > minLoopArea) {
            emitJoinedPolyline(cyclePieces, true, joined, consumedIds);
            for (const ce of cycleEntries) {
              used[ce.pieceIdx] = true;
              const pu = startNodes[ce.pieceIdx];
              const pv = endNodes[ce.pieceIdx];
              deg[pu]--;
              touchedNodes.add(pu);
              if (pv !== pu) {
                deg[pv]--;
                touchedNodes.add(pv);
              } else {
                deg[pu]--;
              }
            }
            peelSpurs(touchedNodes);
          } else {
            // Degenerate zero-area cycle: disable closing edge so the walk cannot loop infinitely
            eligible[nextIdx] = false;
          }
        } else {
          nodePos.set(nextNode, stack.length);
        }
      }
    };

    for (const seedCand of seeds) {
      if (seedCand.kind === 'pieceExtreme') {
        const pi = seedCand.pieceIdx;
        if (!eligible[pi] || used[pi]) continue;
        const fromN = seedCand.forward ? startNodes[pi] : endNodes[pi];
        const toN = seedCand.forward ? endNodes[pi] : startNodes[pi];
        runWalkFromSeed(pi, fromN, toN, seedCand.forward);
      } else {
        for (;;) {
          const seedEntry = pickNextCcwEdge(seedCand.node, SOUTH_ANGLE, true, new Set<number>());
          if (!seedEntry) break;
          runWalkFromSeed(seedEntry.pieceIdx, seedCand.node, seedEntry.otherNode, seedEntry.forward);
        }
      }
    }

    return { joined, consumedIds, consumedIdsByChain: closedConsumedIdsByChain };
  }

  interface ChainUnit {
    sourceId: string;
    reversed?: boolean;
    verts: PolylineVertex[];
    start: Point2D;
    end: Point2D;
    template: CadEntity;
    /** Lines merged into this one because they overlap it: consumed with it. */
    alsoConsumes?: string[];
  }

  const reverseOpenVerts = (verts: readonly PolylineVertex[]): PolylineVertex[] => {
    const n = verts.length;
    const out: PolylineVertex[] = new Array(n);
    for (let i = 0; i < n; i++) {
      const srcIdx = n - 1 - i;
      const prevBulge = srcIdx > 0 ? (verts[srcIdx - 1].bulge ?? 0) : 0;
      out[i] = prevBulge
        ? { x: verts[srcIdx].x, y: verts[srcIdx].y, bulge: -prevBulge }
        : { x: verts[srcIdx].x, y: verts[srcIdx].y };
    }
    return out;
  };

  // An edge drawn as two overlapping lines (0→120 and 80→200) or drawn twice must not make a path that runs back
  // over itself: lines lying on top of each other join as one line, so an outline that meets is closed.
  const overlapMerged = mergeOverlappingJoinLines(entities, tol);

  // Keep each open polyline as ONE atomic unit so JOIN never tears off one segment and deletes the rest!
  const units: ChainUnit[] = [];
  for (const e of entities) {
    if (e.type === 'line') {
      const m = overlapMerged.get(e.id);
      if (m === null) continue;
      const p1 = m?.p1 ?? e.p1;
      const p2 = m?.p2 ?? e.p2;
      units.push({
        sourceId: e.id,
        verts: [{ x: p1.x, y: p1.y }, { x: p2.x, y: p2.y }],
        start: p1,
        end: p2,
        template: e,
        alsoConsumes: m?.alsoConsumes,
      });
    } else if (e.type === 'arc') {
      const { start, end } = arcEndpoints(e);
      const bulge = arcToBulge(e.startAngle, e.endAngle, !!e.clockwise);
      units.push({
        sourceId: e.id,
        verts: [{ x: start.x, y: start.y, bulge: bulge || undefined }, { x: end.x, y: end.y }],
        start,
        end,
        template: e,
      });
    } else if (e.type === 'polyline' && !e.closed && e.vertices.length >= 2) {
      const verts = e.vertices.map((v) => ({ x: v.x, y: v.y, ...(v.bulge ? { bulge: v.bulge } : {}) }));
      units.push({
        sourceId: e.id,
        verts,
        start: verts[0],
        end: verts[verts.length - 1],
        template: e,
      });
    }
  }

  if (units.length < 2) return { joined: [], consumedIds: new Set(), consumedIdsByChain: [] };

  // Spatial endpoint hash index for O(N) chain assembly even on 32,000+ connected segments!
  const cellSize = Math.max(tol * 10, 1e-2);
  const cellKey = (cx: number, cy: number) => `${cx},${cy}`;
  const buckets = new Map<string, number[]>();
  const addToBucket = (p: Point2D, idx: number) => {
    const k = cellKey(Math.floor(p.x / cellSize), Math.floor(p.y / cellSize));
    let arr = buckets.get(k);
    if (!arr) {
      arr = [];
      buckets.set(k, arr);
    }
    arr.push(idx);
  };
  for (let i = 0; i < units.length; i++) {
    addToBucket(units[i].start, i);
    addToBucket(units[i].end, i);
  }

  const used = new Uint8Array(units.length);
  const bucketHeads = new Map<string, number>();
  const joined: PolylineEntity[] = [];
  const consumedIds = new Set<string>();
  const consumedIdsByChain: Set<string>[] = [];

  const findNextMatch = (anchor: Point2D): { idx: number; matchedStart: boolean } | null => {
    const cx = Math.floor(anchor.x / cellSize);
    const cy = Math.floor(anchor.y / cellSize);
    let bestIdx = -1;
    let bestDist = Infinity;
    let bestMatchedStart = true;
    const tieEps = 1e-12;
    // Check the anchor's own cell first and return immediately on an exact coincident endpoint (d <= tieEps)
    // so an n-spoke hub stays amortized O(n) while non-exact near-parallel edges (e.g. narrow meter slots)
    // still yield to an exact corner match in the same or neighboring cell.
    for (const dx of [0, -1, 1]) {
      for (const dy of [0, -1, 1]) {
        const bKey = cellKey(cx + dx, cy + dy);
        const list = buckets.get(bKey);
        if (!list) continue;
        let head = bucketHeads.get(bKey) ?? 0;
        while (head < list.length && used[list[head]]) head++;
        bucketHeads.set(bKey, head);
        for (let k = head; k < list.length; k++) {
          const j = list[k];
          if (used[j]) continue;
          const u = units[j];
          const ds = dist(anchor, u.start);
          const de = dist(anchor, u.end);
          const d = ds <= de ? ds : de;
          if (d <= tieEps) {
            if (k === head) bucketHeads.set(bKey, k + 1);
            return { idx: j, matchedStart: ds <= de };
          }
          if (d <= tol && (d + tieEps < bestDist || (Math.abs(d - bestDist) <= tieEps && (bestIdx === -1 || j < bestIdx)))) {
            bestIdx = j;
            bestDist = d;
            bestMatchedStart = ds <= de;
          }
        }
      }
    }
    return bestIdx !== -1 ? { idx: bestIdx, matchedStart: bestMatchedStart } : null;
  };

  const reverseUnit = (u: ChainUnit): ChainUnit => {
    const revVerts = reverseOpenVerts(u.verts);
    return {
      ...u,
      reversed: true,
      verts: revVerts,
      start: revVerts[0],
      end: revVerts[revVerts.length - 1],
    };
  };

  for (let i = 0; i < units.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    const prefix: ChainUnit[] = [];
    const suffix: ChainUnit[] = [units[i]];
    const sourceIds = new Set<string>([units[i].sourceId]);
    let headPt = units[i].start;
    let tailPt = units[i].end;

    while (true) {
      const mTail = findNextMatch(tailPt);
      if (mTail) {
        used[mTail.idx] = 1;
        const nextUnit = mTail.matchedStart ? units[mTail.idx] : reverseUnit(units[mTail.idx]);
        suffix.push(nextUnit);
        sourceIds.add(nextUnit.sourceId);
        tailPt = nextUnit.end;
        continue;
      }
      const mHead = findNextMatch(headPt);
      if (mHead) {
        used[mHead.idx] = 1;
        const prevUnit = mHead.matchedStart ? reverseUnit(units[mHead.idx]) : units[mHead.idx];
        prefix.push(prevUnit);
        sourceIds.add(prevUnit.sourceId);
        headPt = prevUnit.start;
        continue;
      }
      break;
    }

    if (sourceIds.size >= 2) {
      const ordered: ChainUnit[] = [];
      for (let k = prefix.length - 1; k >= 0; k--) ordered.push(prefix[k]);
      for (let k = 0; k < suffix.length; k++) ordered.push(suffix[k]);

      const closed = eqPt(ordered[0].start, ordered[ordered.length - 1].end, tol);
      const vertices: PolylineVertex[] = [];
      const spans: JoinSpan[] = [];
      for (let k = 0; k < ordered.length; k++) {
        if (paths) spans.push({ id: ordered[k].sourceId, first: vertices.length, forward: !ordered[k].reversed });
        const uv = ordered[k].verts;
        for (let v = 0; v < uv.length - 1; v++) {
          vertices.push(uv[v].bulge ? { x: uv[v].x, y: uv[v].y, bulge: uv[v].bulge } : { x: uv[v].x, y: uv[v].y });
        }
      }
      if (!closed) {
        const lastVerts = ordered[ordered.length - 1].verts;
        const lastV = lastVerts[lastVerts.length - 1];
        vertices.push({ x: lastV.x, y: lastV.y });
      }
      const tmpl = ordered[0].template;
      joined.push({
        id: createId(),
        type: 'polyline',
        layer: tmpl.layer,
        color: tmpl.color,
        linetype: tmpl.linetype,
        lineweight: tmpl.lineweight,
        ltscale: tmpl.ltscale,
        vertices,
        closed,
      });
      paths?.set(joined[joined.length - 1].id, spans);
      for (const u of ordered) for (const extra of u.alsoConsumes ?? []) sourceIds.add(extra);
      for (const sid of sourceIds) consumedIds.add(sid);
      consumedIdsByChain.push(sourceIds);
    }
  }

  return { joined, consumedIds, consumedIdsByChain };
}

/** Maximum physical gap in millimetres that JOIN offers to bridge in one click (all drawing units). */
export const JOIN_GAP_AUTO_MAX_MM = 5;

export interface NearestOpenGap {
  minGap: number;
  points: [Point2D, Point2D];
  entityIds: [string, string];
}

export interface SelfCloseGap {
  entityId: string;
  minGap: number;
  points: [Point2D, Point2D];
}

/** True for open curve types that JOIN can connect (lines, arcs, open polylines with >= 2 vertices). */
export function isJoinableEntity(e: CadEntity): boolean {
  if (e.type === 'line' || e.type === 'arc') return true;
  if (e.type === 'polyline' && !e.closed && e.vertices.length >= 2) return true;
  return false;
}

/**
 * Find the smallest self-closing gap (> `baseTol`) on an open polyline that already forms a near-closed contour
 * (>= 3 segments, or >= 2 segments with at least one arc bulge) where the end-to-end opening is small relative
 * to its perimeter (<= 25%). Keeps open L-shapes and straight segments from being misreported as gaps.
 */
export function measureSelfCloseGap(
  entities: readonly CadEntity[],
  baseTol = 1e-3,
): SelfCloseGap | null {
  let best: SelfCloseGap | null = null;
  for (const e of entities) {
    if (e.type !== 'polyline' || e.closed) continue;
    const verts = e.vertices;
    const hasArc = verts.length >= 3 && verts.slice(0, -1).some((v) => Math.abs(v.bulge ?? 0) > 1e-6);
    if (verts.length < 4 && !hasArc) continue;
    const start = verts[0];
    const end = verts[verts.length - 1];
    const gap = dist(start, end);
    if (!(gap > baseTol)) continue;
    let perimeter = 0;
    for (let i = 0; i < verts.length - 1; i++) {
      perimeter += dist(verts[i], verts[i + 1]);
    }
    if (!(perimeter > baseTol) || gap > perimeter * 0.25) continue;
    if (!best || gap < best.minGap) {
      best = {
        entityId: e.id,
        minGap: gap,
        points: [
          { x: start.x, y: start.y },
          { x: end.x, y: end.y },
        ],
      };
    }
  }
  return best;
}

/**
 * Close an open polyline whose start and end points lie within `tol`. Drops the duplicate closing vertex
 * when the remaining vertices still form a valid closed contour (matching `joinEntities` closure semantics).
 */
export function closePolylineGap(poly: PolylineEntity, tol: number): PolylineEntity | null {
  if (poly.closed || poly.vertices.length < 3) return null;
  const start = poly.vertices[0];
  const end = poly.vertices[poly.vertices.length - 1];
  const gap = dist(start, end);
  if (gap > tol * (1 + 1e-6)) return null;
  const trimmed = poly.vertices.slice(0, -1);
  const canDropLast =
    trimmed.length >= 3 ||
    (trimmed.length === 2 && trimmed.some((v) => Math.abs(v.bulge ?? 0) > 1e-6));
  const vertices = (canDropLast ? trimmed : poly.vertices).map((v) =>
    v.bulge ? { x: v.x, y: v.y, bulge: v.bulge } : { x: v.x, y: v.y },
  );
  return {
    ...poly,
    vertices,
    closed: true,
  };
}

function unitMmFactor(units: CadDocument['settings']['units'] | undefined): number {
  switch (units) {
    case 'in':
      return 25.4;
    case 'ft':
      return 304.8;
    case 'cm':
      return 10;
    case 'm':
      return 1000;
    default:
      return 1;
  }
}

/**
 * Find the smallest open-endpoint gap > `baseTol` between two DIFFERENT joinable entities
 * (lines, arcs, open polylines). Capped at 200 endpoints so large selections stay O(1) instant.
 */
export function measureNearestOpenGap(
  entities: readonly CadEntity[],
  baseTol = 1e-3,
): NearestOpenGap | null {
  const MAX_ENDPOINTS = 200;
  const ends: Array<{ entityId: string; point: Point2D }> = [];
  for (const e of entities) {
    if (ends.length >= MAX_ENDPOINTS) break;
    if (e.type === 'line') {
      ends.push({ entityId: e.id, point: e.p1 }, { entityId: e.id, point: e.p2 });
    } else if (e.type === 'arc') {
      const { start, end } = arcEndpoints(e);
      ends.push({ entityId: e.id, point: start }, { entityId: e.id, point: end });
    } else if (e.type === 'polyline' && !e.closed && e.vertices.length >= 2) {
      ends.push(
        { entityId: e.id, point: e.vertices[0] },
        { entityId: e.id, point: e.vertices[e.vertices.length - 1] },
      );
    }
  }
  if (ends.length < 2) return null;

  const baseTolSq = baseTol * baseTol;
  let bestDistSq = Infinity;
  let bestPair: [number, number] | null = null;
  for (let i = 0; i < ends.length; i++) {
    const a = ends[i];
    for (let j = i + 1; j < ends.length; j++) {
      const b = ends[j];
      if (a.entityId === b.entityId) continue;
      const dx = a.point.x - b.point.x;
      const dy = a.point.y - b.point.y;
      const dSq = dx * dx + dy * dy;
      if (dSq <= baseTolSq) continue;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        bestPair = [i, j];
      }
    }
  }
  if (!bestPair) return null;
  const first = ends[bestPair[0]];
  const second = ends[bestPair[1]];
  return {
    minGap: Math.sqrt(bestDistSq),
    points: [
      { x: first.point.x, y: first.point.y },
      { x: second.point.x, y: second.point.y },
    ],
    entityIds: [first.entityId, second.entityId],
  };
}

/**
 * Clean one-shot join tolerance in drawing units for `measuredGap`, enforcing the 5 mm physical
 * maximum across mm, cm, m, in, and ft. Returns `null` when the gap exceeds 5 mm.
 */
export function suggestJoinGapTolerance(
  measuredGap: number,
  units: CadDocument['settings']['units'] | undefined,
): number | null {
  if (!(measuredGap > 0) || !Number.isFinite(measuredGap)) return null;
  const mmPer = unitMmFactor(units);
  if (measuredGap * mmPer > JOIN_GAP_AUTO_MAX_MM + 1e-9) return null;
  const maxUnits = JOIN_GAP_AUTO_MAX_MM / mmPer;
  const ladders: Record<CadDocument['settings']['units'], readonly number[]> = {
    mm: [0.05, 0.1, 0.2, 0.5, 1, 2, 5],
    cm: [0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.5],
    m: [0.00005, 0.0001, 0.0002, 0.0005, 0.001, 0.002, 0.005],
    in: [0.002, 0.005, 0.01, 0.02, 0.05, 0.1, 0.15, 0.1968],
    ft: [0.0005, 0.001, 0.002, 0.005, 0.01, 0.0164],
  };
  const steps = ladders[units ?? 'mm'] ?? ladders.mm;
  for (const step of steps) {
    if (step + 1e-12 >= measuredGap && step * mmPer <= JOIN_GAP_AUTO_MAX_MM + 1e-9) {
      return step;
    }
  }
  return maxUnits;
}

/** Format a gap or tolerance measurement cleanly in the drawing's unit without trailing zeros. */
export function formatJoinGapValue(
  value: number,
  units: CadDocument['settings']['units'] | undefined,
): string {
  if (!Number.isFinite(value)) return '0';
  const decimals = units === 'm' || units === 'in' || units === 'ft' ? 4 : units === 'cm' ? 3 : value < 0.05 ? 3 : 2;
  const rounded = Number(value.toFixed(decimals));
  return String(rounded);
}

export const joinedEntityStyle = (tmpl: CadEntity) => ({
  layer: tmpl.layer,
  color: tmpl.color,
  ...(tmpl.colorAci !== undefined ? { colorAci: tmpl.colorAci } : {}),
  ...(tmpl.colorTrueColor !== undefined ? { colorTrueColor: tmpl.colorTrueColor } : {}),
  linetype: tmpl.linetype,
  ...(tmpl.linetypeName !== undefined ? { linetypeName: tmpl.linetypeName } : {}),
  lineweight: tmpl.lineweight,
  ltscale: tmpl.ltscale,
  ...(tmpl.visible !== undefined ? { visible: tmpl.visible } : {}),
  ...(tmpl.transparency !== undefined ? { transparency: tmpl.transparency } : {}),
  ...(tmpl.groupId !== undefined ? { groupId: tmpl.groupId } : {}),
  ...(tmpl.url !== undefined ? { url: tmpl.url } : {}),
  ...(tmpl.annotative !== undefined ? { annotative: tmpl.annotative } : {}),
  ...(tmpl.plotStyleName !== undefined ? { plotStyleName: tmpl.plotStyleName } : {}),
});

/**
 * Scale-aware geometric rounding tolerance for JOIN collinear/cocircular simplification:
 * depends ONLY on coordinate magnitude and span (never on drawing units or gap-closing `tol`),
 * so narrow slots (0.1 × 0.00015 m), thin rectangles (100 × 0.001 / 1 × 0.001 m), and flat meter arcs
 * stay polylines while truly collinear/cocircular segments still merge cleanly even at UTM (500000, 6000000).
 */
function joinGeomRoundingTol(points: readonly Point2D[], span = 0): number {
  let maxCoord = 1;
  for (const p of points) {
    const ax = Math.abs(p.x);
    const ay = Math.abs(p.y);
    if (ax > maxCoord) maxCoord = ax;
    if (ay > maxCoord) maxCoord = ay;
  }
  return Math.max(1e-9, maxCoord * 1e-12, span * 1e-6);
}

function joinPolygonAreaAbs(pts: readonly Point2D[]): number {
  let area2 = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    area2 += (a.x - pts[0].x) * (b.y - pts[0].y) - (b.x - pts[0].x) * (a.y - pts[0].y);
  }
  return Math.abs(area2) * 0.5;
}

/**
 * JOIN command wrapper: delegates chain assembly to `joinEntities`, then simplifies open chains
 * made purely of collinear lines into one `LineEntity` and open chains made purely of cocircular
 * arcs (< 360°) into one `ArcEntity`. Keeps `joinEntities` untouched for Laser Clean, Nesting,
 * Hatch, and BOUNDARY.
 */
export function joinEntitiesForCommand(
  entities: readonly CadEntity[],
  tol = 1e-3,
  paths?: JoinPaths,
  retainVertices?: ReadonlySet<string>,
): {
  joined: (PolylineEntity | LineEntity | ArcEntity)[];
  consumedIds: Set<string>;
  consumedIdsByChain: Set<string>[];
} {
  const { joined: rawJoined0, consumedIds: rawConsumed, consumedIdsByChain } = joinEntities(entities, tol, false, paths);
  const byId = new Map<string, CadEntity>();
  for (const e of entities) byId.set(e.id, e);
  // Joined wide or tapered polylines keep the width each piece had (polylineWidth.ts).
  const rawJoined = rawJoined0.map((poly, i) => {
    const wide = [...(consumedIdsByChain[i] ?? [])].map((id) => byId.get(id)).filter((e): e is PolylineEntity => e?.type === 'polyline');
    return wide.length ? transferPolylineWidths(wide, poly) : poly;
  });

  const consumedIds = new Set<string>(rawConsumed);
  const out: (PolylineEntity | LineEntity | ArcEntity)[] = [];
  const outConsumedByChain: Set<string>[] = [];

  for (let i = 0; i < rawJoined.length; i++) {
    const poly = rawJoined[i];
    const chainIds = consumedIdsByChain[i];
    const sources: CadEntity[] = [];
    if (chainIds) {
      for (const id of chainIds) {
        const s = byId.get(id);
        if (s) sources.push(s);
      }
    }
    const tmpl = sources[0] ?? poly;
    const style = joinedEntityStyle(tmpl);

    if (retainVertices && sources.some(s => retainVertices.has(s.id))) {
      out.push({ ...poly, ...style });
      outConsumedByChain.push(chainIds);
      continue;
    }

    // 1. Open chain made solely of collinear LineEntity pieces -> single LineEntity
    if (!poly.closed && sources.length >= 2 && sources.every((s) => s.type === 'line') && poly.vertices.length >= 2) {
      const hasBulge = poly.vertices.some((v) => Math.abs(v.bulge ?? 0) > 1e-7);
      if (!hasBulge) {
        const pStart = poly.vertices[0];
        const pEnd = poly.vertices[poly.vertices.length - 1];
        const span = dist(pStart, pEnd);
        const perpTol = joinGeomRoundingTol(poly.vertices, span);
        const closedArea = poly.vertices.length >= 3 ? joinPolygonAreaAbs(poly.vertices) : 0;
        if (span > perpTol && closedArea <= perpTol * span) {
          const ux = (pEnd.x - pStart.x) / span;
          const uy = (pEnd.y - pStart.y) / span;
          let collinear = true;
          let prevProj = 0;
          for (let k = 1; k < poly.vertices.length - 1; k++) {
            const v = poly.vertices[k];
            const dx = v.x - pStart.x;
            const dy = v.y - pStart.y;
            const perp = Math.abs(dx * uy - dy * ux);
            const proj = dx * ux + dy * uy;
            if (perp > perpTol || proj < prevProj - tol || proj > span + tol) {
              collinear = false;
              break;
            }
            prevProj = proj;
          }
          if (collinear) {
            out.push({
              ...style,
              id: poly.id,
              type: 'line',
              p1: { x: pStart.x, y: pStart.y },
              p2: { x: pEnd.x, y: pEnd.y },
            });
            outConsumedByChain.push(chainIds ?? new Set<string>());
            continue;
          }
        }
      }
    }

    // 2. Open chain made solely of cocircular ArcEntity pieces (< 360°) -> single ArcEntity
    if (!poly.closed && sources.length >= 2 && sources.every((s): s is ArcEntity => s.type === 'arc') && poly.vertices.length >= 2) {
      const ref = sources[0];
      const arcTol = joinGeomRoundingTol([ref.center, ...poly.vertices], ref.radius);
      const sameCircle = sources.every(
        (a) => dist(a.center, ref.center) <= arcTol && Math.abs(a.radius - ref.radius) <= arcTol,
      );
      if (sameCircle && ref.radius > EPS) {
        let sign = 0;
        let totalSweep = 0;
        let consistentArcs = true;
        for (let k = 0; k < poly.vertices.length - 1; k++) {
          const b = poly.vertices[k].bulge ?? 0;
          if (Math.abs(b) <= 1e-7) {
            consistentArcs = false;
            break;
          }
          const s = Math.sign(b);
          if (sign === 0) sign = s;
          else if (s !== sign) {
            consistentArcs = false;
            break;
          }
          totalSweep += 4 * Math.atan(Math.abs(b));
        }
        if (consistentArcs && totalSweep > 1e-4 && totalSweep < Math.PI * 2 - 1e-4) {
          const pStart = poly.vertices[0];
          const pEnd = poly.vertices[poly.vertices.length - 1];
          const aStart = normalizeAngle(angleBetweenPoints(ref.center, pStart));
          const aEnd = normalizeAngle(angleBetweenPoints(ref.center, pEnd));
          const outStart = sign > 0 ? aStart : aEnd;
          const outEnd = sign > 0 ? aEnd : aStart;
          const outSweep = arcSweepCCW(outStart, outEnd);
          const sweepTol = Math.max(1e-2, (tol / ref.radius) * 4);
          if (Math.abs(outSweep - totalSweep) <= sweepTol) {
            out.push({
              ...style,
              id: poly.id,
              type: 'arc',
              center: { ...ref.center },
              radius: ref.radius,
              startAngle: outStart,
              endAngle: outEnd,
              clockwise: false,
            });
            outConsumedByChain.push(chainIds ?? new Set<string>());
            continue;
          }
        }
      }
    }

    // 3. Otherwise keep as PolylineEntity (preserving full style metadata from template)
    out.push({
      ...style,
      id: poly.id,
      type: 'polyline',
      vertices: poly.vertices,
      closed: poly.closed,
      ...(poly.width ? { width: poly.width } : {}),
    });
    outConsumedByChain.push(chainIds ?? new Set<string>());
  }

  // 4. Standalone overlapping collinear line groups not chained to any third object
  const overlapMerged = mergeOverlappingJoinLines(entities, tol);
  for (const [keepId, merged] of overlapMerged) {
    if (!merged || consumedIds.has(keepId)) continue;
    const keepEnt = byId.get(keepId);
    if (!keepEnt || keepEnt.type !== 'line') continue;
    if (merged.alsoConsumes.some((id) => consumedIds.has(id))) continue;
    consumedIds.add(keepId);
    for (const id of merged.alsoConsumes) consumedIds.add(id);
    out.push({
      ...joinedEntityStyle(keepEnt),
      id: createId(),
      type: 'line',
      p1: { x: merged.p1.x, y: merged.p1.y },
      p2: { x: merged.p2.x, y: merged.p2.y },
    });
    outConsumedByChain.push(new Set<string>([keepId, ...merged.alsoConsumes]));
  }

  return { joined: out, consumedIds, consumedIdsByChain: outConsumedByChain };
}

/**
 * JOIN helper: lines that lie on top of a collinear line (overlapping by more than `tol`, or identical) become one
 * line. The map gives, per line id, the merged line (on the first line of a group, with the ids it absorbs) or
 * null for a line absorbed by another. Lines that only touch end to end are not in the map.
 */
function mergeOverlappingJoinLines(
  entities: readonly CadEntity[],
  tol: number,
): Map<string, { p1: Point2D; p2: Point2D; alsoConsumes: string[] } | null> {
  type JoinLine = { id: string; order: number; p1: Point2D; p2: Point2D; s: number; t: number };
  const out = new Map<string, { p1: Point2D; p2: Point2D; alsoConsumes: string[] } | null>();
  const buckets = new Map<string, { ux: number; uy: number; lines: JoinLine[] }>();
  const cell = Math.max(tol, 1e-9) * 100;
  let order = 0;
  for (const e of entities) {
    order++;
    if (e.type !== 'line') continue;
    const dx = e.p2.x - e.p1.x;
    const dy = e.p2.y - e.p1.y;
    const len = Math.hypot(dx, dy);
    if (len <= joinGeomRoundingTol([e.p1, e.p2], len)) continue;
    let theta = Math.atan2(dy, dx);
    if (theta < 0) theta += Math.PI;
    if (theta >= Math.PI - 1e-9) theta = 0;
    const offset = -Math.sin(theta) * e.p1.x + Math.cos(theta) * e.p1.y;
    const key = `${Math.round(theta * 1e4)}:${Math.round(offset / cell)}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { ux: Math.cos(theta), uy: Math.sin(theta), lines: [] };
      buckets.set(key, bucket);
    }
    const a = e.p1.x * bucket.ux + e.p1.y * bucket.uy;
    const b = e.p2.x * bucket.ux + e.p2.y * bucket.uy;
    bucket.lines.push({ id: e.id, order, p1: e.p1, p2: e.p2, s: Math.min(a, b), t: Math.max(a, b) });
  }
  // Sweep each bucket by start along the line: only groups still reaching past the current start can overlap it,
  // so a long touching chain keeps one open group and stays O(n log n).
  type Group = { lines: JoinLine[]; base: Point2D; gx: number; gy: number; glen: number; lo: number; hi: number };
  for (const bucket of buckets.values()) {
    if (bucket.lines.length < 2) continue;
    bucket.lines.sort((l, m) => l.s - m.s || l.order - m.order);
    let open: Group[] = [];
    const groups: Group[] = [];
    for (const line of bucket.lines) {
      const lineLen = Math.hypot(line.p2.x - line.p1.x, line.p2.y - line.p1.y);
      open = open.filter((g) => g.hi > line.s + joinGeomRoundingTol([g.base, line.p1, line.p2], Math.max(g.glen, lineLen)));
      let into: Group | null = null;
      for (const g of open) {
        const lineTol = joinGeomRoundingTol([g.base, line.p1, line.p2], Math.max(g.glen, lineLen));
        const off = (p: Point2D) => Math.abs(g.gx * (p.y - g.base.y) - g.gy * (p.x - g.base.x)) / g.glen;
        if (off(line.p1) > lineTol || off(line.p2) > lineTol) continue;
        if (Math.min(g.hi, line.t) - Math.max(g.lo, line.s) <= lineTol) continue;
        into = g;
        break;
      }
      if (into) {
        into.lines.push(line);
        into.lo = Math.min(into.lo, line.s);
        into.hi = Math.max(into.hi, line.t);
      } else {
        const gx = line.p2.x - line.p1.x;
        const gy = line.p2.y - line.p1.y;
        const g: Group = { lines: [line], base: line.p1, gx, gy, glen: Math.hypot(gx, gy), lo: line.s, hi: line.t };
        open.push(g);
        groups.push(g);
      }
    }
    for (const g of groups) {
      if (g.lines.length < 2) continue;
      const keep = g.lines.reduce((m, l) => (l.order < m.order ? l : m));
      // Extend the kept line along its own direction to cover the whole group.
      const ux = g.gx / g.glen;
      const uy = g.gy / g.glen;
      const along = (p: Point2D) => (p.x - g.base.x) * ux + (p.y - g.base.y) * uy;
      let lo = Infinity;
      let hi = -Infinity;
      for (const l of g.lines) for (const p of [l.p1, l.p2]) {
        const v = along(p);
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
      const ends = [
        { x: g.base.x + ux * lo, y: g.base.y + uy * lo },
        { x: g.base.x + ux * hi, y: g.base.y + uy * hi },
      ];
      // Keep the kept line's own orientation.
      const kDir = (keep.p2.x - keep.p1.x) * ux + (keep.p2.y - keep.p1.y) * uy;
      const [p1, p2] = kDir >= 0 ? ends : [ends[1], ends[0]];
      const others = g.lines.filter((l) => l !== keep).sort((l, m) => l.order - m.order);
      out.set(keep.id, { p1, p2, alsoConsumes: others.map((l) => l.id) });
      for (const l of others) out.set(l.id, null);
    }
  }
  return out;
}

// ---------- INTERACTIVE AUTOCAD GRIPS ----------

export interface EntityGrip {
  entityId: string;
  gripId: string;
  point: Point2D;
  kind: 'vertex' | 'midpoint' | 'center' | 'quadrant';
}

/** Dimensions whose value can be dragged on its own (maal-tekst-udenfor-01). */
/** Linear, aligned, angle and arc length dimensions: their value can be dragged with a grip (maal-tekst-udenfor-01). */
export function dimensionTextMovable(entity: DimensionEntity): boolean {
  return entity.dimType === 'linear' || entity.dimType === 'aligned' || entity.dimType === 'angular' || entity.dimType === 'arcLength';
}

/**
 * The value of a dimension dropped with its middle on `middle`: the value's place in the file's terms (userTextPos,
 * see there) and, when the dimension line moves with it (DIMTMOVE 0), the new dimension line location.
 */
export function moveDimensionText(entity: DimensionEntity, doc: CadDocument, middle: Point2D): DimensionEntity {
  const ds = resolveDimStyle(entity, doc);
  const sc = entity.dimScale ?? ds.scale ?? 1;
  const h = ds.textHeight * sc;
  const move = ds.textMove ?? 0;
  const g = computeDimensionGeometry(entity, doc);
  const up = g.textAngle + Math.PI * 0.5;
  const e = cloneEntity(entity);
  if (g.arc) {
    if (move !== 0) e.userTextPos = { ...middle };
    else {
      // The value stands beside the arc: the arc goes through the point under it.
      const out = entity.dimType === 'arcLength' ? 0.65 : 0.7;
      const base = { x: middle.x, y: middle.y - h * (DIM_TEXT_MIDDLE - 0.35) };
      const r = Math.max(1e-3, dist(entity.p1, base) - h * out);
      const p = polarPoint(entity.p1, r, angleBetweenPoints(entity.p1, base));
      e.userTextPos = p;
      // The arc's own grip keeps its angle, so it stays on the arc (and an angle keeps its side); only its radius follows.
      e.textPos = polarPoint(entity.p1, r, angleBetweenPoints(entity.p1, entity.textPos));
    }
    return e;
  }
  if (move === 2) {
    e.userTextPos = { ...middle };
    return e;
  }
  const onLine = polarPoint(middle, -h * DIM_TEXT_MIDDLE, up);
  if (move === 0) {
    // The dimension line moves through the value. Its own grip (textPos) stays in the middle of the line, so no grip
    // is left out at the value's old place once it is put back, and a linear dimension keeps its direction.
    e.userTextPos = onLine;
    const mid0 = midpoint(g.dimLineStart, g.dimLineEnd);
    const len = dist(g.dimLineStart, g.dimLineEnd);
    const dir = len > 1e-9 ? { x: (g.dimLineEnd.x - g.dimLineStart.x) / len, y: (g.dimLineEnd.y - g.dimLineStart.y) / len } : { x: Math.cos(g.textAngle), y: Math.sin(g.textAngle) };
    const across = (onLine.x - mid0.x) * -dir.y + (onLine.y - mid0.y) * dir.x;
    e.textPos = { x: mid0.x - dir.y * across, y: mid0.y + dir.x * across };
    return e;
  }
  // DIMTMOVE 1: the value stands on the line under it, beside the end of the leader.
  const mid = midpoint(g.dimLineStart, g.dimLineEnd);
  const u = { x: Math.cos(g.textAngle), y: Math.sin(g.textAngle) };
  const side = (onLine.x - mid.x) * u.x + (onLine.y - mid.y) * u.y >= 0 ? 1 : -1;
  const half = dimensionLabelWidth(g.label, ds, sc) / 2;
  const gap = h * DIM_TEXT_GAP;
  e.userTextPos = { x: onLine.x - u.x * side * (half - gap), y: onLine.y - u.y * side * (half - gap) };
  return e;
}

export function getEntityGrips(entity: CadEntity, doc?: CadDocument): EntityGrip[] {
  switch (entity.type) {
    case 'line':
      return [
        { entityId: entity.id, gripId: 'p1', point: entity.p1, kind: 'vertex' },
        { entityId: entity.id, gripId: 'mid', point: midpoint(entity.p1, entity.p2), kind: 'midpoint' },
        { entityId: entity.id, gripId: 'p2', point: entity.p2, kind: 'vertex' },
      ];
    case 'polyline':
      return entity.vertices.map((v, idx) => ({
        entityId: entity.id,
        gripId: `v${idx}`,
        point: { x: v.x, y: v.y },
        kind: 'vertex' as const,
      }));
    case 'circle':
      return [
        { entityId: entity.id, gripId: 'center', point: entity.center, kind: 'center' },
        { entityId: entity.id, gripId: 'q0', point: { x: entity.center.x + entity.radius, y: entity.center.y }, kind: 'quadrant' },
        { entityId: entity.id, gripId: 'q1', point: { x: entity.center.x, y: entity.center.y + entity.radius }, kind: 'quadrant' },
        { entityId: entity.id, gripId: 'q2', point: { x: entity.center.x - entity.radius, y: entity.center.y }, kind: 'quadrant' },
        { entityId: entity.id, gripId: 'q3', point: { x: entity.center.x, y: entity.center.y - entity.radius }, kind: 'quadrant' },
      ];
    case 'arc': {
      const { start, end } = arcEndpoints(entity);
      const mid = arcMidpoint(entity);
      return [
        { entityId: entity.id, gripId: 'center', point: entity.center, kind: 'center' },
        { entityId: entity.id, gripId: 'start', point: start, kind: 'vertex' },
        { entityId: entity.id, gripId: 'mid', point: mid, kind: 'midpoint' },
        { entityId: entity.id, gripId: 'end', point: end, kind: 'vertex' },
      ];
    }
    case 'ellipse':
      return [
        { entityId: entity.id, gripId: 'center', point: entity.center, kind: 'center' },
        { entityId: entity.id, gripId: 'rx', point: polarPoint(entity.center, entity.rx, entity.rotation), kind: 'quadrant' },
        { entityId: entity.id, gripId: 'ry', point: polarPoint(entity.center, entity.ry, entity.rotation + Math.PI * 0.5), kind: 'quadrant' },
      ];
    case 'spline':
      return entity.points.map((p, idx) => ({
        entityId: entity.id,
        gripId: `p${idx}`,
        point: p,
        kind: 'vertex' as const,
      }));
    case 'point':
    case 'text':
    case 'mtext':
    case 'insert':
      return [{ entityId: entity.id, gripId: 'pos', point: entity.position, kind: 'center' }];
    case 'dimension': {
      if (entity.dimType === 'ordinate') {
        return [
          { entityId: entity.id, gripId: 'p1', point: entity.p1, kind: 'vertex' },
          { entityId: entity.id, gripId: 'textPos', point: entity.textPos, kind: 'midpoint' },
        ];
      }
      const grips: EntityGrip[] = [
        { entityId: entity.id, gripId: 'p1', point: entity.p1, kind: 'vertex' },
        { entityId: entity.id, gripId: 'p2', point: entity.p2, kind: 'vertex' },
        { entityId: entity.id, gripId: 'textPos', point: entity.textPos, kind: 'midpoint' },
      ];
      if (entity.p3) grips.push({ entityId: entity.id, gripId: 'p3', point: entity.p3, kind: 'vertex' });
      // The value itself: drag it outside the dimension line (maal-tekst-udenfor-01).
      if (doc && dimensionTextMovable(entity)) {
        const g = computeDimensionGeometry(entity, doc);
        const ds = resolveDimStyle(entity, doc);
        grips.push({ entityId: entity.id, gripId: 'text', point: dimensionTextMiddle(g, ds.textHeight * (entity.dimScale ?? ds.scale ?? 1)), kind: 'midpoint' });
      }
      return grips;
    }
    case 'leader':
      return entity.points.map((p, idx) => ({
        entityId: entity.id,
        gripId: `p${idx}`,
        point: p,
        kind: 'vertex' as const,
      }));
    case 'donut':
      return [{ entityId: entity.id, gripId: 'center', point: entity.center, kind: 'center' }];
    case 'xline':
    case 'ray':
      return [
        { entityId: entity.id, gripId: 'origin', point: entity.origin, kind: 'center' },
      ];
    case 'hatch':
    case 'gradient':
    case 'region': {
      const pts = entity.loops[0];
      if (!pts || pts.length === 0) return [];
      return [{ entityId: entity.id, gripId: 'centroid', point: polygonCentroid(pts), kind: 'center' }];
    }
    case 'pdfunderlay':
      return [{ entityId: entity.id, gripId: 'pos', point: underlayGripCorners(entity).anchor, kind: 'center' }];
    case 'tolerance':
    case 'xref':
      return [{ entityId: entity.id, gripId: 'pos', point: entity.position, kind: 'center' }];
    case 'arctext':
      return [{ entityId: entity.id, gripId: 'center', point: entity.center, kind: 'center' }];
    case 'wipeout':
    case 'mline':
      return entity.points.map((p, idx) => ({ entityId: entity.id, gripId: `p${idx}`, point: p, kind: 'vertex' as const }));
    case 'table': {
      const { w, h } = tableSize(entity);
      return [
        { entityId: entity.id, gripId: 'pos', point: entity.position, kind: 'center' },
        { entityId: entity.id, gripId: 'scale', point: { x: entity.position.x + w, y: entity.position.y - h }, kind: 'vertex' },
      ];
    }
    case 'image': {
      // On the visible edge: after IMAGECLIP the grips no longer hang at the corners of the whole picture.
      const g = underlayGripCorners(entity);
      return [
        { entityId: entity.id, gripId: 'pos', point: g.anchor, kind: 'center' },
        { entityId: entity.id, gripId: 'corner', point: g.far, kind: 'vertex' },
      ];
    }
  }
}

export function applyEntityGripMove(entity: CadEntity, gripId: string, newPos: Point2D, doc?: CadDocument): CadEntity {
  if (gripId === 'text' && entity.type === 'dimension' && doc && dimensionTextMovable(entity)) return moveDimensionText(entity, doc, newPos);
  const e = cloneEntity(entity);
  switch (e.type) {
    case 'line':
      if (gripId === 'p1') e.p1 = { ...newPos };
      else if (gripId === 'p2') e.p2 = { ...newPos };
      else if (gripId === 'mid') {
        const cur = midpoint(e.p1, e.p2);
        return translateEntity(e, newPos.x - cur.x, newPos.y - cur.y);
      }
      break;
    case 'polyline': {
      const idx = Number(gripId.slice(1));
      if (idx >= 0 && idx < e.vertices.length) {
        e.vertices[idx] = { ...e.vertices[idx], x: newPos.x, y: newPos.y };
      }
      break;
    }
    case 'circle':
      if (gripId === 'center') e.center = { ...newPos };
      else {
        const nr = dist(e.center, newPos);
        if (nr > 1e-4) e.radius = nr;
      }
      break;
    case 'arc':
      if (gripId === 'center') e.center = { ...newPos };
      else if (gripId === 'start') {
        e.startAngle = normalizeAngle(angleBetweenPoints(e.center, newPos));
      } else if (gripId === 'end') {
        e.endAngle = normalizeAngle(angleBetweenPoints(e.center, newPos));
      } else if (gripId === 'mid') {
        const nr = dist(e.center, newPos);
        if (nr > 1e-4) e.radius = nr;
      }
      break;
    case 'ellipse':
      if (gripId === 'center') e.center = { ...newPos };
      else if (gripId === 'rx') {
        const d = dist(e.center, newPos);
        if (d > 1e-4) {
          e.rx = d;
          e.rotation = angleBetweenPoints(e.center, newPos);
        }
      } else if (gripId === 'ry') {
        const d = dist(e.center, newPos);
        if (d > 1e-4) e.ry = d;
      }
      break;
    case 'spline': {
      const idx = Number(gripId.slice(1));
      if (idx >= 0 && idx < e.points.length) e.points[idx] = { ...newPos };
      break;
    }
    case 'insert':
      // The insertion grip moves the whole block: clip boundary and imported attribute placement included (#176).
      return { ...translateEntity(e, newPos.x - e.position.x, newPos.y - e.position.y), position: { ...newPos } };
    case 'point':
    case 'text':
    case 'mtext':
      e.position = { ...newPos };
      break;
    case 'dimension':
      if (e.dimType === 'ordinate' && !e.ordinateAxis) {
        e.ordinateAxis = ordinateMeasurement(e).isY ? 'y' : 'x';
      }
      if (gripId === 'p1') {
        e.p1 = { ...newPos };
        if (e.dimType === 'ordinate') {
          e.p2 = { ...newPos };
          delete e.assocRef1;
          delete e.assocRef2;
        }
      } else if (gripId === 'p2') e.p2 = { ...newPos };
      else if (gripId === 'p3') e.p3 = { ...newPos };
      else if (gripId === 'textPos') e.textPos = { ...newPos };
      break;
    case 'leader': {
      const idx = Number(gripId.slice(1));
      if (idx >= 0 && idx < e.points.length) e.points[idx] = { ...newPos };
      break;
    }
    case 'donut':
      e.center = { ...newPos };
      break;
    case 'xline':
    case 'ray':
      e.origin = { ...newPos };
      break;
    case 'hatch':
    case 'gradient':
    case 'region': {
      const c = polygonCentroid(e.loops[0] ?? []);
      return translateEntity(e, newPos.x - c.x, newPos.y - c.y);
    }
    case 'tolerance':
      e.position = { ...newPos };
      break;
    case 'xref':
    case 'pdfunderlay': {
      // A clipped PDF underlay's grip is on its visible corner (billede-placering-01): move by the drag.
      const from = e.type === 'pdfunderlay' ? underlayGripCorners(entity as PdfUnderlayEntity).anchor : e.position;
      const dx = newPos.x - from.x;
      const dy = newPos.y - from.y;
      e.position = { x: e.position.x + dx, y: e.position.y + dy };
      if (e.clipPolygon) e.clipPolygon = e.clipPolygon.map((p) => ({ x: p.x + dx, y: p.y + dy }));
      break;
    }
    case 'arctext':
      e.center = { ...newPos };
      break;
    case 'wipeout':
    case 'mline': {
      const idx = Number(gripId.slice(1));
      if (idx >= 0 && idx < e.points.length) e.points[idx] = { ...newPos };
      break;
    }
    case 'table':
      if (gripId === 'scale') {
        const { w, h } = tableSize(e);
        const denom = w * w + h * h;
        if (denom > 1e-12) {
          const dx = newPos.x - e.position.x;
          const dy = e.position.y - newPos.y;
          const f = Math.max(0.05, (dx * w + dy * h) / denom);
          e.colWidths = e.colWidths.map((cw) => cw * f);
          e.rowHeights = e.rowHeights.map((rh) => rh * f);
          e.textHeight = Math.max(0.001, e.textHeight * f);
        }
      } else {
        e.position = { ...newPos };
      }
      break;
    case 'image':
      if (gripId === 'pos') {
        // The grip sits on the visible corner: move picture and clip by the drag.
        const from = underlayGripCorners(entity as ImageEntity).anchor;
        const dx = newPos.x - from.x;
        const dy = newPos.y - from.y;
        e.position = { x: e.position.x + dx, y: e.position.y + dy };
        if (e.clipPolygon) e.clipPolygon = e.clipPolygon.map((p) => ({ x: p.x + dx, y: p.y + dy }));
      } else if (gripId === 'corner' && e.clipPolygon && e.clipPolygon.length >= 3) {
        // Clipped: the visible part is stretched so its far corner lands on the cursor; its anchor corner stays.
        const { anchor, far, u, v } = underlayGripCorners(entity as ImageEntity);
        const loc = (p: Point2D) => {
          const dx = p.x - anchor.x;
          const dy = p.y - anchor.y;
          return { a: dx * u.x + dy * u.y, b: dx * v.x + dy * v.y };
        };
        const was = loc(far);
        const want = loc(newPos);
        const sx = was.a > 1e-9 ? Math.max(1e-3, want.a / was.a) : 1;
        const sy = was.b > 1e-9 ? Math.max(1e-3, want.b / was.b) : 1;
        const map = (p: Point2D) => {
          const l = loc(p);
          return { x: anchor.x + u.x * l.a * sx + v.x * l.b * sy, y: anchor.y + u.y * l.a * sx + v.y * l.b * sy };
        };
        e.position = map(e.position);
        e.width *= sx;
        e.height *= sy;
        e.clipPolygon = e.clipPolygon.map(map);
      } else if (gripId === 'corner') {
        const local = rotatePoint(newPos, e.position, -e.rotation);
        const nw = Math.max(5, local.x - e.position.x);
        const nh = Math.max(5, local.y - e.position.y);
        e.width = nw;
        e.height = nh;
      }
      break;
  }
  return e;
}

// ---------- HATCH BOUNDARY HELPERS ----------

export function extractClosedLoop(entity: CadEntity): Point2D[] | null {
  if (entity.type === 'polyline') {
    // Also a circle of two half arcs, or one arc and its chord (hatch-to-buer-01): the rule of closedEntityMeasure.
    if (!polylineIsClosedLoop(entity.vertices, entity.closed)) return null;
    return samplePolyline(entity.vertices, true);
  }
  if (entity.type === 'circle') {
    const pts: Point2D[] = [];
    const n = 64;
    for (let i = 0; i < n; i++) {
      const a = (TWO_PI * i) / n;
      pts.push({ x: entity.center.x + entity.radius * Math.cos(a), y: entity.center.y + entity.radius * Math.sin(a) });
    }
    return pts;
  }
  if (entity.type === 'ellipse' && entity.startAngle === undefined) {
    return sampleEllipse(entity, 64);
  }
  if (entity.type === 'spline' && entity.closed && entity.points.length >= 3) {
    return sampleSplineEntity(entity, 12);
  }
  if (entity.type === 'wipeout' && entity.points.length >= 3) {
    return entity.points.map((p) => ({ ...p }));
  }
  return null;
}

const boundaryCandidateCache = new WeakMap<readonly CadEntity[], { blocks: CadDocument['blocks']; list: readonly CadEntity[] }>();

/**
 * The objects that can be a closed boundary or an island of a fill: the drawing's own objects, and the visible
 * objects inside block references in their place in the drawing (hatch-to-buer-01: a hole drawn inside a block is
 * an island, as a loose one is). Block references themselves are left out. Callers still test visibility.
 */
export function boundaryCandidateEntities(doc: CadDocument): readonly CadEntity[] {
  if (!doc.entities.some((e) => e.type === 'insert')) return doc.entities;
  const hit = boundaryCandidateCache.get(doc.entities);
  if (hit && hit.blocks === doc.blocks) return hit.list;
  const list: CadEntity[] = [];
  const add = (e: CadEntity, depth: number, nested: boolean) => {
    if (e.type !== 'insert') {
      list.push(e);
      return;
    }
    // Same children, depth limit and clipping as entityToPrimitives, so islands and traced edges agree.
    if (depth > 8 || (nested && !isEntityVisible(e, doc))) return;
    let children = resolveInsertEntities(e, doc);
    if (e.clipPolygon && e.clipPolygon.length >= 3) children = clipEntitiesToPolygon(children, e.clipPolygon, doc);
    for (const c of children) if (isEntityVisible(c, doc)) add(c, depth + 1, true);
  };
  for (const e of doc.entities) if (e.type !== 'insert' || isEntityVisible(e, doc)) add(e, 0, false);
  boundaryCandidateCache.set(doc.entities, { blocks: doc.blocks, list });
  return list;
}

const tracedLoopSourceIds = new WeakMap<readonly Point2D[], string[]>();

/** Top-level source entity IDs that formed a traced composite loop, if any (for associative fills). */
export function getTracedLoopSourceIds(loop: readonly Point2D[]): string[] | undefined {
  return tracedLoopSourceIds.get(loop);
}

/** Attach top-level source entity IDs to a sampled traced loop (propagates through sort/filter pipelines). */
export function tagTracedLoopSourceIds(loop: readonly Point2D[], ids: string[] | null): void {
  if (ids && ids.length > 0) tracedLoopSourceIds.set(loop, ids);
}

const NON_BOUNDARY_TYPES: ReadonlySet<CadEntity['type']> = new Set([
  'hatch', 'gradient', 'region', 'text', 'mtext', 'dimension', 'image', 'table', 'tolerance', 'leader', 'arctext',
]);

/**
 * Collect exact primitives from visible boundary entities alongside each primitive's top-level entity ID
 * (null for block/xref/underlay children which have no independent top-level document ID).
 */
export function collectBoundaryPrimitives(
  entities: readonly CadEntity[],
  doc?: CadDocument,
): { prims: CurvePrimitive[]; primEntityIds: (string | null)[] } {
  const prims: CurvePrimitive[] = [];
  const primEntityIds: (string | null)[] = [];
  for (const e of entities) {
    if (NON_BOUNDARY_TYPES.has(e.type)) continue;
    if (doc && !isEntityVisible(e, doc)) continue;
    const isCompositeContainer = e.type === 'insert' || e.type === 'xref' || e.type === 'pdfunderlay';
    if (isCompositeContainer && !doc) continue;
    const ep = entityToPrimitives(e, doc as CadDocument);
    const ownerId = isCompositeContainer ? null : e.id;
    for (let i = 0; i < ep.length; i++) {
      prims.push(ep[i]);
      primEntityIds.push(ownerId);
    }
  }
  return { prims, primEntityIds };
}

/** Map a traced face's primitive indices to unique top-level entity IDs (null if any primitive came from a block/xref). */
export function sourceIdsForTracedFace(
  face: TracedFace,
  primEntityIds: readonly (string | null)[],
): string[] | null {
  const seen = new Set<string>();
  const out: string[] = [];
  for (let i = 0; i < face.primIndices.length; i++) {
    const idx = face.primIndices[i];
    if (idx < 0 || idx >= primEntityIds.length) continue; // synthetic gap-bridge segment
    const id = primEntityIds[idx];
    if (id === null) return null;
    if (!seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out.length > 0 ? out : null;
}

function minDistPointToClosedPoly(p: Point2D, poly: readonly Point2D[]): number {
  let best = Infinity;
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const d = distPointToSegment(p, poly[i], poly[(i + 1) % n]);
    if (d < best) best = d;
  }
  return best;
}

/**
 * Filter traced planar-arrangement faces inside `outerLoop` into island loops, deduplicating against
 * already-found single-entity islands (preferring the exact single-entity outline and skipping chord
 * subdivisions of single-entity islands). Shared by standard and gap-tolerant boundary detection.
 */
export function collectTracedIslandLoops(
  outerLoop: readonly Point2D[],
  outerArea: number,
  outerBB: BBox,
  singleIslands: ReadonlyArray<{ entityId: string; loop: Point2D[]; area: number; bbox: BBox }>,
  faces: readonly TracedFace[],
  primEntityIds: readonly (string | null)[],
): Point2D[][] {
  if (faces.length === 0) return [];
  const outerSpan = Math.max(outerBB.maxX - outerBB.minX, outerBB.maxY - outerBB.minY, 1);
  const outerPadded = bboxExpand(outerBB, Math.max(1e-3, outerSpan * 1e-4));
  const out: Point2D[][] = [];

  for (let fi = 0; fi < faces.length; fi++) {
    const face = faces[fi];
    if (face.area >= outerArea - 1e-6) continue;
    if (!bboxContainsBBox(outerPadded, face.bbox)) continue;

    const loop = sampleBulgeLoopForFill(face.vertices);
    if (loop.length < 3) continue;
    const probe = interiorPointOfPolygon(loop) ?? loop[0];
    if (!probe || !pointInPolygon(probe, outerLoop)) continue;

    const faceIds = sourceIdsForTracedFace(face, primEntityIds);
    let skip = false;
    for (let si = 0; si < singleIslands.length; si++) {
      const s = singleIslands[si];
      // 1a. Exact same top-level entity as an already-accepted single-entity island (prefer the exact single entity).
      if (faceIds && faceIds.length === 1 && faceIds[0] === s.entityId) {
        skip = true;
        break;
      }
      const sSpan = Math.max(s.bbox.maxX - s.bbox.minX, s.bbox.maxY - s.bbox.minY, 1);
      // 1b. Coincident outline (e.g. a circle inside a block, or loose arcs directly on top of a closed entity).
      const areaDiff = Math.abs(s.area - face.area) / Math.max(s.area, 1e-6);
      const areaTol = faceIds === null ? 0.005 : 0.002;
      const boxTol = Math.max(1e-3, sSpan * (faceIds === null ? 5e-4 : 1e-4));
      if (
        areaDiff <= areaTol &&
        Math.abs(s.bbox.minX - face.bbox.minX) <= boxTol &&
        Math.abs(s.bbox.maxX - face.bbox.maxX) <= boxTol &&
        Math.abs(s.bbox.minY - face.bbox.minY) <= boxTol &&
        Math.abs(s.bbox.maxY - face.bbox.maxY) <= boxTol
      ) {
        skip = true;
        break;
      }
      // 2. Subdivision of an accepted single-entity island by a crossing chord: interior lies inside `s`
      //    and at least one edge midpoint lies on `s`'s boundary (not a nested independent island).
      const sPadded = bboxExpand(s.bbox, Math.max(1e-3, sSpan * 1e-3));
      if (face.area < s.area && bboxContainsBBox(sPadded, face.bbox) && pointInPolygon(probe, s.loop)) {
        const edgeTol = Math.max(1e-2, sSpan * 2e-3);
        const step = Math.max(1, Math.floor(loop.length / 24));
        for (let k = 0; k < loop.length; k += step) {
          const a = loop[k];
          const b = loop[(k + 1) % loop.length];
          const mid = { x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5 };
          if (minDistPointToClosedPoly(mid, s.loop) <= edgeTol) {
            skip = true;
            break;
          }
        }
        if (skip) break;
      }
    }
    if (skip) continue;

    tagTracedLoopSourceIds(loop, faceIds);
    out.push(loop);
  }
  return out;
}

/**
 * Trace all closed loops formed by loose open curve entities (2+ arcs, slots of arcs+lines, loose lines,
 * spline arcs, elliptical arcs) reusing the exact same planar arrangement tracer used for outer contours.
 */
export function extractLooseClosedLoops(
  entities: readonly CadEntity[],
  doc?: CadDocument,
  gapTolerance = 0,
): { loops: Point2D[][]; usedEntityIds: Set<string> } {
  const { prims, primEntityIds } = collectBoundaryPrimitives(entities, doc);
  const usedEntityIds = new Set<string>();
  if (prims.length < 2) return { loops: [], usedEntityIds };

  const faces = gapTolerance > 1e-6
    ? traceEnclosedFacesWithGapTolerance(prims, null, gapTolerance).faces
    : traceEnclosedFaces(prims, null).faces;

  const loops: Point2D[][] = [];
  for (let i = 0; i < faces.length; i++) {
    const face = faces[i];
    const loop = sampleBulgeLoopForFill(face.vertices);
    if (loop.length < 3) continue;
    const ids = sourceIdsForTracedFace(face, primEntityIds);
    tagTracedLoopSourceIds(loop, ids);
    if (ids) for (const id of ids) usedEntityIds.add(id);
    loops.push(loop);
  }
  return { loops, usedEntityIds };
}

/**
 * Find smallest closed boundary containing `seedPoint` (for HATCH & BOUNDARY!).
 * Uses BOTH closed single entities AND planar-graph minimal cycle tracing across intersecting
 * LINEs, ARCs, POLYLINEs, CIRCLEs, ELLIPSEs, and SPLINEs — including loose-piece islands!
 */
export function detectEnclosedLoops(
  doc: CadDocument,
  seedPoint: Point2D,
  /** Filled with the closed entity each returned loop samples (null for a traced loop), for exact areas. */
  sources?: (CadEntity | null)[],
): Point2D[][] | null {
  const candidates: Array<{ loop: Point2D[]; area: number; isSingleEntity: boolean; source: CadEntity | null }> = [];
  // Each closed object sampled once: outer candidates first, islands below.
  const closedLoops: Array<{ e: CadEntity; loop: Point2D[]; inside: boolean }> = [];
  for (const e of boundaryCandidateEntities(doc)) {
    if (!isEntityVisible(e, doc)) continue;
    const loop = extractClosedLoop(e);
    if (!loop || loop.length < 3) continue;
    const inside = pointInPolygon(seedPoint, loop);
    closedLoops.push({ e, loop, inside });
    if (inside) {
      candidates.push({ loop, area: polygonArea(loop), isSingleEntity: true, source: e });
    }
  }

  // Trace planar-graph faces across separate intersecting lines/arcs/polylines/ellipses/splines in ONE pass!
  const { prims: allPrims, primEntityIds } = collectBoundaryPrimitives(doc.entities, doc);
  const arranged = traceEnclosedFaces(allPrims, seedPoint);
  if (arranged.outer) {
    const traced = sampleBulgeLoopForFill(arranged.outer.vertices);
    if (traced.length >= 3) {
      const tracedArea = polygonArea(traced);
      const tracedBB = bboxFromPoints(traced);
      // Prefer exact single-entity 64-gon loop (circle/ellipse/polyline) over coarser traced cycle of the SAME boundary!
      const duplicatesSingle = candidates.some((c) => {
        if (!c.isSingleEntity) return false;
        const areaDiff = Math.abs(c.area - tracedArea) / Math.max(c.area, 1e-6);
        if (areaDiff > 0.03) return false;
        const cb = bboxFromPoints(c.loop);
        const span = Math.max(cb.maxX - cb.minX, cb.maxY - cb.minY, 1);
        return (
          Math.abs(cb.minX - tracedBB.minX) <= span * 0.04 &&
          Math.abs(cb.maxX - tracedBB.maxX) <= span * 0.04 &&
          Math.abs(cb.minY - tracedBB.minY) <= span * 0.04 &&
          Math.abs(cb.maxY - tracedBB.maxY) <= span * 0.04
        );
      });
      if (!duplicatesSingle) {
        tagTracedLoopSourceIds(traced, sourceIdsForTracedFace(arranged.outer, primEntityIds));
        candidates.push({ loop: traced, area: tracedArea, isSingleEntity: false, source: null });
      }
    }
  }

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => a.area - b.area);
  const outer = candidates[0];

  // Detect interior islands: both closed single entities AND traced loose-piece loops from the same arrangement!
  const islands: Point2D[][] = [];
  const singleIslands: Array<{ entityId: string; loop: Point2D[]; area: number; bbox: BBox }> = [];
  if (sources) {
    sources.length = 0;
    sources.push(outer.source);
  }
  const outerBB = bboxFromPoints(outer.loop);
  const outerAbsArea = Math.abs(outer.area);
  const outerSpan = Math.max(outerBB.maxX - outerBB.minX, outerBB.maxY - outerBB.minY, 1);
  const outerPadded = bboxExpand(outerBB, Math.max(1e-3, outerSpan * 1e-4));
  const outerTracedIds = !outer.isSingleEntity ? getTracedLoopSourceIds(outer.loop) : undefined;
  for (const { e, loop, inside } of closedLoops) {
    if (inside) continue;
    // Skip the single-entity copy of `outer` itself when `outer` came from the traced 96-gon of that exact entity
    // (e.g. a click between a circle's 64-gon chord and its true rim), without confusing distinct close concentric circles.
    if (outerTracedIds && outerTracedIds.length === 1 && outerTracedIds[0] === e.id) continue;
    const loopArea = Math.abs(polygonArea(loop));
    if (loopArea >= outerAbsArea - 1e-6) continue;
    const lb = bboxFromPoints(loop);
    if (!bboxContainsBBox(outerPadded, lb)) continue;
    if (!outer.isSingleEntity && !outerTracedIds) {
      // Block/xref traced outer without top-level ID: skip only a truly coincident alternate sampling of `outer`.
      const areaDiff = Math.abs(outerAbsArea - loopArea) / Math.max(outerAbsArea, 1e-6);
      const boxTol = Math.max(1e-3, outerSpan * 5e-4);
      if (
        areaDiff <= 0.005 &&
        Math.abs(outerBB.minX - lb.minX) <= boxTol &&
        Math.abs(outerBB.maxX - lb.maxX) <= boxTol &&
        Math.abs(outerBB.minY - lb.minY) <= boxTol &&
        Math.abs(outerBB.maxY - lb.maxY) <= boxTol
      ) {
        continue;
      }
    }
    const probe = interiorPointOfPolygon(loop) ?? loop[0];
    if (probe && pointInPolygon(probe, outer.loop)) {
      islands.push(loop);
      singleIslands.push({ entityId: e.id, loop, area: loopArea, bbox: lb });
      sources?.push(e);
    }
  }

  const tracedIslands = collectTracedIslandLoops(
    outer.loop,
    Math.abs(outer.area),
    outerBB,
    singleIslands,
    arranged.faces,
    primEntityIds,
  );
  for (const loop of tracedIslands) {
    islands.push(loop);
    sources?.push(null);
  }

  return [outer.loop, ...islands];
}

/**
 * Extract exact closed `PolylineVertex[]` (preserving true circular arc bulges and original vertices)
 * from a single closed entity for `BOUNDARY`. Full ellipses and closed splines are sampled finely.
 */
export function extractClosedPolylineVertices(entity: CadEntity): PolylineVertex[] | null {
  if (entity.type === 'polyline') {
    if (!polylineIsClosedLoop(entity.vertices, entity.closed)) return null;
    const verts: PolylineVertex[] = entity.vertices.map((v) =>
      v.bulge && Math.abs(v.bulge) > 1e-9 ? { x: v.x, y: v.y, bulge: v.bulge } : { x: v.x, y: v.y },
    );
    const first = verts[0];
    const last = verts[verts.length - 1];
    if (verts.length >= 4 && !last.bulge && first.x === last.x && first.y === last.y) {
      const second = verts.find((p) => p.x !== first.x || p.y !== first.y);
      if (second && verts.some((p) => (p.x !== first.x || p.y !== first.y) && (p.x !== second.x || p.y !== second.y))) {
        verts.pop();
      }
    }
    return verts;
  }
  if (entity.type === 'circle') {
    if (!(entity.radius > 1e-7)) return null;
    return [
      { x: entity.center.x + entity.radius, y: entity.center.y, bulge: 1 },
      { x: entity.center.x - entity.radius, y: entity.center.y, bulge: 1 },
    ];
  }
  if (entity.type === 'ellipse' && (entity.startAngle === undefined || (entity.endAngle !== undefined && isFullEllipseSweep(entity.startAngle, entity.endAngle)))) {
    const pts = sampleEllipse(entity, 256);
    if (pts.length > 3 && eqPt(pts[0], pts[pts.length - 1], 1e-9)) pts.pop();
    return pts.map(({ x, y }) => ({ x, y }));
  }
  if (entity.type === 'spline' && entity.points.length >= 3 && splineIsClosed(entity)) {
    const pts = sampleSplineEntity(entity, 24);
    if (pts.length > 3 && eqPt(pts[0], pts[pts.length - 1], 1e-9)) pts.pop();
    return pts.map(({ x, y }) => ({ x, y }));
  }
  if (entity.type === 'wipeout' && entity.points.length >= 3) {
    return entity.points.map(({ x, y }) => ({ x, y }));
  }
  return null;
}

/**
 * Single-pass exact curved boundary detection for `BOUNDARY` (including `HPGAPTOL` gap bridging).
 * Preserves true circular arcs as polyline bulges and original endpoints across lines, arcs, circles,
 * polylines with bulges, and blocks, while sampling only elliptical/spline spans finely.
 */
export function detectEnclosedBoundary(
  doc: CadDocument,
  seedPoint: Point2D,
  gapTolerance = 0,
): { vertices: PolylineVertex[] | null; leakPoints: Point2D[]; usedGapBridge: boolean } {
  const candidates: Array<{ vertices: PolylineVertex[]; area: number; isSingleEntity: boolean }> = [];
  const allPrims: CurvePrimitive[] = [];

  for (const e of boundaryCandidateEntities(doc)) {
    if (!isEntityVisible(e, doc)) continue;
    if (
      e.type === 'hatch' ||
      e.type === 'gradient' ||
      e.type === 'region' ||
      e.type === 'text' ||
      e.type === 'mtext' ||
      e.type === 'dimension' ||
      e.type === 'image' ||
      e.type === 'table' ||
      e.type === 'tolerance' ||
      e.type === 'leader' ||
      e.type === 'arctext'
    ) {
      continue;
    }

    const single = extractClosedPolylineVertices(e);
    if (single && single.length >= 2 && pointInBulgePolyline(seedPoint, single)) {
      const area = Math.abs(polylineSignedArea(single, true));
      if (area > 1e-6) {
        candidates.push({ vertices: single, area, isSingleEntity: true });
      }
    }

    // Collect exact primitives in the same pass (finer sampling for ellipses & splines only).
    if (e.type === 'ellipse') {
      const pts =
        e.startAngle !== undefined && e.endAngle !== undefined
          ? sampleEllipticalArc(e, 128)
          : sampleEllipse(e, 256);
      for (let i = 0; i < pts.length - 1; i++) {
        allPrims.push({ kind: 'segment', p1: pts[i], p2: pts[i + 1] });
      }
    } else if (e.type === 'spline') {
      const pts = sampleSplineEntity(e, 24);
      for (let i = 0; i < pts.length - 1; i++) {
        allPrims.push({ kind: 'segment', p1: pts[i], p2: pts[i + 1] });
      }
    } else if (e.type === 'wipeout') {
      for (let i = 0; i < e.points.length; i++) {
        allPrims.push({ kind: 'segment', p1: e.points[i], p2: e.points[(i + 1) % e.points.length] });
      }
    } else {
      allPrims.push(...entityToPrimitives(e, doc));
    }
  }

  const traced = traceEnclosedPolyline(allPrims, seedPoint);
  if (traced && traced.length >= 2) {
    const tracedArea = Math.abs(polylineSignedArea(traced, true));
    const tracedBB = bboxFromPoints(sampleBulgeLoopForFill(traced));
    const duplicatesSingle = candidates.some((c) => {
      if (!c.isSingleEntity) return false;
      const areaDiff = Math.abs(c.area - tracedArea) / Math.max(c.area, 1e-6);
      if (areaDiff > 0.01) return false;
      const cb = bboxFromPoints(sampleBulgeLoopForFill(c.vertices));
      const span = Math.max(cb.maxX - cb.minX, cb.maxY - cb.minY, 1);
      return (
        Math.abs(cb.minX - tracedBB.minX) <= span * 0.02 &&
        Math.abs(cb.maxX - tracedBB.maxX) <= span * 0.02 &&
        Math.abs(cb.minY - tracedBB.minY) <= span * 0.02 &&
        Math.abs(cb.maxY - tracedBB.maxY) <= span * 0.02
      );
    });
    if (!duplicatesSingle && tracedArea > 1e-6) {
      candidates.push({ vertices: traced, area: tracedArea, isSingleEntity: false });
    }
  }

  if (candidates.length > 0) {
    candidates.sort((a, b) => a.area - b.area);
    return { vertices: candidates[0].vertices, leakPoints: [], usedGapBridge: false };
  }

  if (gapTolerance > 0) {
    const bridged = traceEnclosedPolylineWithGapTolerance(allPrims, seedPoint, gapTolerance);
    if (bridged.loop && bridged.loop.length >= 2) {
      return { vertices: bridged.loop, leakPoints: [], usedGapBridge: true };
    }
    const leakTol = Math.max(1e-3, gapTolerance * 0.1);
    const leaks = leakTol <= 1.001e-4 ? bridged.leaks : findBoundaryLeakPoints(allPrims, leakTol);
    return { vertices: null, leakPoints: leaks, usedGapBridge: false };
  }

  return { vertices: null, leakPoints: findBoundaryLeakPoints(allPrims, 1e-3), usedGapBridge: false };
}

// ---------- INQUIRY / LIST SUMMARY ----------

export interface EntityMetrics {
  length?: number;
  area?: number;
  perimeter?: number;
  angleDeg?: number;
  radius?: number;
  diameter?: number;
  deltaX?: number;
  deltaY?: number;
}

// ---------- EXACT AREA & LENGTH (area-polylinjebuer-01) ----------
// One formula for every number the user sees: bulge arcs, circles and ellipses exactly, splines to
// SPLINE_MEASURE_TOLERANCE. Sampled loops (fills, detected boundaries) are measured through the entity they sample.

export interface ClosedMeasure {
  /** Signed area (positive counter-clockwise). */
  signedArea: number;
  length: number;
}

const splineMeasureCache = new WeakMap<readonly Point2D[], { key: string; m: CurveMeasure }>();

/** Length (and, closed, signed area) of a spline, refined until within SPLINE_MEASURE_TOLERANCE; cached. */
export function splineMeasure(e: Pick<SplineEntity, 'points' | 'closed' | 'mode' | 'degree' | 'knots' | 'weights'>): CurveMeasure & { closed: boolean } {
  let sx = 0;
  for (let i = 0; i < e.points.length; i++) sx += e.points[i].x * (i + 1) + e.points[i].y * (i + 7);
  const key = `${e.closed}|${e.mode}|${e.degree}|${e.knots?.join(',')}|${e.weights?.join(',')}|${e.points.length}|${sx}`;
  const hit = splineMeasureCache.get(e.points);
  const closed = splineIsClosed(e);
  if (hit && hit.key === key) return { ...hit.m, closed };
  const m = measureSampledCurve((k) => sampleSplineEntity(e, k), closed);
  splineMeasureCache.set(e.points, { key, m });
  return { ...m, closed };
}

/** A closed spline, or one whose ends meet (a clamped NURBS circle). */
function splineIsClosed(e: Pick<SplineEntity, 'points' | 'closed' | 'mode' | 'degree' | 'knots' | 'weights'>): boolean {
  if (e.closed) return true;
  if (e.points.length < 3) return false;
  const pts = sampleSplineEntity(e, 2);
  const a = pts[0], b = pts[pts.length - 1];
  const box = bboxFromPoints(e.points);
  const size = Math.max(box.maxX - box.minX, box.maxY - box.minY);
  return size > 0 && Math.hypot(a.x - b.x, a.y - b.y) <= size * 1e-9;
}

/** Exact signed area and length of a closed curve entity, or null when it encloses nothing. */
export function closedEntityMeasure(entity: CadEntity): ClosedMeasure | null {
  switch (entity.type) {
    case 'polyline': {
      const v = entity.vertices;
      if (!polylineIsClosedLoop(v, entity.closed)) return null;
      return { signedArea: polylineSignedArea(v, true), length: polylineLength(v, entity.closed) };
    }
    case 'circle':
      return { signedArea: Math.PI * entity.radius * entity.radius, length: TWO_PI * entity.radius };
    case 'ellipse':
      if (entity.startAngle !== undefined && entity.endAngle !== undefined && !isFullEllipseSweep(entity.startAngle, entity.endAngle)) return null;
      return { signedArea: ellipseArea(entity.rx, entity.ry), length: ellipsePerimeter(entity.rx, entity.ry) };
    case 'spline': {
      if (entity.points.length < 3) return null;
      const m = splineMeasure(entity);
      return m.closed ? { signedArea: m.signedArea, length: m.length } : null;
    }
    case 'wipeout':
      if (entity.points.length < 3) return null;
      return { signedArea: polygonSignedArea(entity.points), length: closedPathLength(entity.points) };
    default:
      return null;
  }
}

function closedPathLength(loop: readonly Point2D[]): number {
  let s = 0;
  for (let i = 0; i < loop.length; i++) s += dist(loop[i], loop[(i + 1) % loop.length]);
  return s;
}

/** The two loops are the same samples (same points in cyclic order, either direction). */
function sameSampledLoop(a: readonly Point2D[], b: readonly Point2D[]): boolean {
  const n = a.length;
  if (n !== b.length || n < 3) return false;
  const box = bboxFromPoints(a);
  const mag = Math.max(Math.abs(box.minX), Math.abs(box.maxX), Math.abs(box.minY), Math.abs(box.maxY));
  const tol = Math.max(1e-9 * Math.hypot(box.maxX - box.minX, box.maxY - box.minY), mag * 1e-13);
  const near = (p: Point2D, q: Point2D) => Math.abs(p.x - q.x) <= tol && Math.abs(p.y - q.y) <= tol;
  for (let j = 0; j < n; j++) {
    if (!near(a[j], b[0])) continue;
    let fwd = true, back = true;
    for (let k = 1; k < n && (fwd || back); k++) {
      if (fwd && !near(a[(j + k) % n], b[k])) fwd = false;
      if (back && !near(a[(j - k + n) % n], b[k])) back = false;
    }
    if (fwd || back) return true;
  }
  return false;
}

/**
 * Exact signed area (sign of the loop's own direction) and length of a sampled loop: through `source` when the loop
 * is that entity's outline, else through the closed entity in `doc` whose outline it is, else the loop itself.
 */
export function exactLoopMeasure(
  doc: CadDocument | null,
  loop: readonly Point2D[],
  source?: CadEntity | null,
  /** The caller made `loop` with extractClosedLoop(source) (detectEnclosedLoops' sources): no need to compare. */
  fromSource = false,
): ClosedMeasure & { exact: boolean } {
  const sampled = polygonSignedArea(loop);
  const fromEntity = (e: CadEntity): (ClosedMeasure & { exact: boolean }) | null => {
    const m = closedEntityMeasure(e);
    if (!m) return null;
    const sign = sampled < 0 ? -1 : 1;
    return { signedArea: sign * Math.abs(m.signedArea), length: m.length, exact: true };
  };
  if (source) {
    const own = fromSource ? loop : extractClosedLoop(source);
    if (own && (own === loop || sameSampledLoop(own, loop))) {
      const m = fromEntity(source);
      if (m) return m;
    }
  }
  if (doc && loop.length >= 3) {
    const box = bboxFromPoints(loop as Point2D[]);
    const tol = 1e-6 * Math.max(1e-9, Math.hypot(box.maxX - box.minX, box.maxY - box.minY));
    for (const e of boundaryCandidateEntities(doc)) {
      if (!closedCurveNear(e, box, tol)) continue;
      const own = extractClosedLoop(e);
      if (!own || !sameSampledLoop(own, loop)) continue;
      const m = fromEntity(e);
      if (m) return m;
    }
  }
  const tracedExact = getTracedLoopExactMeasure(loop);
  if (tracedExact) {
    const sign = sampled < 0 ? -1 : 1;
    return { signedArea: sign * tracedExact.area, length: tracedExact.length, exact: true };
  }
  return { signedArea: sampled, length: closedPathLength(loop), exact: false };
}

/** Cheap test: a closed curve entity whose extent can hold `box` (the chord samples lie inside the curve). */
function closedCurveNear(e: CadEntity, box: BBox, tol: number): boolean {
  switch (e.type) {
    case 'circle':
      return Math.abs(e.center.x - e.radius - box.minX) <= e.radius * 0.1 + tol && Math.abs(e.center.x + e.radius - box.maxX) <= e.radius * 0.1 + tol
        && Math.abs(e.center.y - e.radius - box.minY) <= e.radius * 0.1 + tol && Math.abs(e.center.y + e.radius - box.maxY) <= e.radius * 0.1 + tol;
    case 'ellipse':
      return Math.abs(e.center.x - (box.minX + box.maxX) / 2) <= Math.max(e.rx, e.ry) * 0.1 + tol
        && Math.abs(e.center.y - (box.minY + box.maxY) / 2) <= Math.max(e.rx, e.ry) * 0.1 + tol;
    case 'polyline':
    case 'spline':
    case 'wipeout': {
      const pts = e.type === 'polyline' ? e.vertices : e.points;
      if (pts.length < 2) return false;
      const p = pts[0];
      // The first vertex is one of the samples (polyline, wipeout) or near the outline (spline).
      const pad = (box.maxX - box.minX + box.maxY - box.minY) * (e.type === 'spline' ? 0.5 : 0) + tol;
      return p.x >= box.minX - pad && p.x <= box.maxX + pad && p.y >= box.minY - pad && p.y <= box.maxY + pad;
    }
    default:
      return false;
  }
}

/** Net area of an outer loop minus its islands (ROOMTAG, quick measure), each loop measured exactly when it can be. */
export function exactLoopsNetArea(
  doc: CadDocument | null,
  loops: readonly Point2D[][],
  /** Sources from detectEnclosedLoops (each loop is that entity's outline). */
  sources?: readonly (CadEntity | null)[],
): number {
  if (!loops.length) return 0;
  // With sources, a loop without one was traced from loose lines and arcs: no entity to look up.
  const one = (i: number) => Math.abs(exactLoopMeasure(sources ? null : doc, loops[i], sources?.[i], Boolean(sources?.[i])).signedArea);
  let area = one(0);
  for (let i = 1; i < loops.length; i++) area -= one(i);
  return Math.max(0, area);
}

/** Exact-area tags for the loops of a new HATCH, GRADIENT or REGION (undefined when no loop samples a known curve). */
export function exactFillLoopTags(
  doc: CadDocument | null,
  loops: readonly Point2D[][],
  sources?: readonly (CadEntity | null | undefined)[],
  /** Tags of fills the loops were copied from: a tag fits any loop of the same shape (up to an affine map). */
  known?: readonly (ExactLoopArea | null | undefined)[],
): (ExactLoopArea | null)[] | undefined {
  if (!loops.length) return undefined;
  const tags = loops.map((loop, i) => {
    if (loop.length < 3) return null;
    const m = exactLoopMeasure(doc, loop, sources?.[i] ?? null);
    if (m.exact) return tagExactLoop(loop, m.signedArea, m.length);
    return known?.find((t) => t && exactLoopTagFits(loop, t)) ?? null;
  });
  return compactExactLoops(tags);
}

/** Tag for a loop known to sample the whole outline of closed entity `e` (at any resolution). */
export function exactTagFromEntity(loop: readonly Point2D[], e: CadEntity): ExactLoopArea | null {
  const m = closedEntityMeasure(e);
  if (!m || loop.length < 3) return null;
  const sign = polygonSignedArea(loop) < 0 ? -1 : 1;
  return tagExactLoop(loop, sign * Math.abs(m.signedArea), m.length);
}

/** The exact tags of every HATCH, GRADIENT and REGION among `entities`, to carry over to fills copied from them. */
export function fillExactTags(entities: readonly CadEntity[]): ExactLoopArea[] {
  const out: ExactLoopArea[] = [];
  for (const e of entities) {
    if ((e.type === 'hatch' || e.type === 'gradient' || e.type === 'region') && e.exactLoops) {
      for (const t of e.exactLoops) if (t) out.push(t);
    }
  }
  return out;
}

/** Perimeter of every loop of a fill (holes included), exact where the loop's tag vouches for it. */
export function fillLoopsPerimeter(entity: HatchEntity | GradientEntity | RegionEntity): number {
  let s = 0;
  entity.loops.forEach((l, i) => (s += exactLoopLength(l, entity.exactLoops?.[i])));
  return s;
}

export function getEntityMetrics(entity: CadEntity, doc: CadDocument): EntityMetrics {
  switch (entity.type) {
    case 'line': {
      const d = sub(entity.p2, entity.p1);
      return {
        length: Math.hypot(d.x, d.y),
        deltaX: d.x,
        deltaY: d.y,
        angleDeg: normalizeAngle(Math.atan2(d.y, d.x)) * RAD2DEG,
      };
    }
    case 'polyline': {
      const len = polylineLength(entity.vertices, entity.closed);
      const isClosed =
        entity.closed ||
        (entity.vertices.length >= 3 &&
          eqPt(entity.vertices[0], entity.vertices[entity.vertices.length - 1], 1e-3));
      return {
        length: len,
        perimeter: isClosed ? len : undefined,
        // Exact bulge segments (area-polylinjebuer-01); a self-crossing outline keeps the signed sum of its lobes.
        area: isClosed ? Math.abs(polylineSignedArea(entity.vertices, true)) : undefined,
      };
    }
    case 'circle':
      return {
        radius: entity.radius,
        diameter: entity.radius * 2,
        perimeter: TWO_PI * entity.radius,
        area: Math.PI * entity.radius * entity.radius,
      };
    case 'arc':
      return {
        radius: entity.radius,
        diameter: entity.radius * 2,
        length: arcLength(entity),
        angleDeg:
          (entity.clockwise
            ? arcSweepCCW(entity.endAngle, entity.startAngle)
            : arcSweepCCW(entity.startAngle, entity.endAngle)) * RAD2DEG,
      };
    case 'ellipse': {
      const full = entity.startAngle === undefined || entity.endAngle === undefined || isFullEllipseSweep(entity.startAngle, entity.endAngle);
      if (!full) {
        // An elliptical arc has a length, not an area or perimeter.
        const start = entity.startAngle!;
        return {
          length: ellipticalArcLength(entity.rx, entity.ry, start, start + ellipseArcSweep(start, entity.endAngle!)),
          angleDeg: entity.rotation * RAD2DEG,
        };
      }
      return {
        perimeter: ellipsePerimeter(entity.rx, entity.ry),
        area: ellipseArea(entity.rx, entity.ry),
        angleDeg: entity.rotation * RAD2DEG,
      };
    }
    case 'spline': {
      if (entity.points.length < 2) return {};
      const m = splineMeasure(entity);
      return m.closed
        ? { length: m.length, perimeter: m.length, area: Math.abs(m.signedArea) }
        : { length: m.length };
    }
    case 'hatch':
    case 'gradient':
    case 'region':
      // As drawn (even-odd): islands on any level, separate pieces, loops in any order (skravering-areal-01),
      // each loop exact when it samples a known curve (area-polylinjebuer-01).
      return entity.loops.length ? { area: fillLoopsArea(entity.loops, entity.exactLoops) } : {};
    case 'dimension': {
      const g = computeDimensionGeometry(entity, doc);
      return { length: g.value };
    }
    case 'donut':
      return {
        area: Math.PI * (entity.outerRadius ** 2 - entity.innerRadius ** 2),
      };
    default:
      return {};
  }
}

export function architecturalReading(inches: number, style: DimStyle): string {
  const approx = Math.abs(inches * 64 - Math.round(inches * 64)) > 1e-8;
  return (approx ? '≈ ' : '') + formatNumberWithDimStyle(inches, { ...style, unitFormat: 4, zeroSuppression: 1 }, 6);
}

export function formatEntityListReport(entity: CadEntity, doc: CadDocument): string[] {
  const m = getEntityMetrics(entity, doc);
  const p = doc.settings.precision;
  const units = doc.settings.units;
  const physical = doc.activeSpace === 'model' && (units === 'in' || units === 'ft') &&
    !(entity.type === 'dimension' && entity.dimType === 'angular');
  const length = m.length === undefined ? undefined : physical && Number(m.length.toFixed(p)) !== m.length
    ? String(Number(m.length.toPrecision(12))) : m.length.toFixed(p);
  const lines = [
    `  ${entity.type.toUpperCase()}  id=${entity.id}  Layer="${entity.layer}"  Color=${entity.color}  Linetype=${entity.linetype}`,
  ];
  if (entity.type === 'line') {
    lines.push(
      `    From (${entity.p1.x.toFixed(p)}, ${entity.p1.y.toFixed(p)}) to (${entity.p2.x.toFixed(p)}, ${entity.p2.y.toFixed(p)})`,
      `    Length=${length}  Angle=${m.angleDeg?.toFixed(2)}°  dX=${m.deltaX?.toFixed(p)}  dY=${m.deltaY?.toFixed(p)}`,
    );
  } else if (entity.type === 'circle') {
    lines.push(
      `    Center (${entity.center.x.toFixed(p)}, ${entity.center.y.toFixed(p)})  R=${entity.radius.toFixed(p)}  Ø=${(entity.radius * 2).toFixed(p)}`,
      `    Circumference=${m.perimeter?.toFixed(p)}  Area=${m.area?.toFixed(p)}`,
    );
  } else if (entity.type === 'arc') {
    lines.push(
      `    Center (${entity.center.x.toFixed(p)}, ${entity.center.y.toFixed(p)})  R=${entity.radius.toFixed(p)}  ArcLen=${length}  Sweep=${m.angleDeg?.toFixed(2)}°`,
    );
  } else if (entity.type === 'polyline') {
    lines.push(
      `    Vertices=${entity.vertices.length}  Closed=${entity.closed}  Length=${length}${m.area !== undefined ? `  Area=${m.area.toFixed(p)}` : ''}`,
    );
  } else if (entity.type === 'spline') {
    // Same exact length as Properties (gns-maal-tekst-02 d).
    lines.push(
      `    Points=${entity.points.length}  Closed=${entity.closed}  Length=${length}${m.area !== undefined ? `  Area=${m.area.toFixed(p)}` : ''}`,
    );
  } else if (entity.type === 'ellipse') {
    lines.push(
      `    Center (${entity.center.x.toFixed(p)}, ${entity.center.y.toFixed(p)})  ` +
        (m.perimeter !== undefined
          ? `Circumference=${m.perimeter.toFixed(p)}  Area=${m.area?.toFixed(p)}`
          : `ArcLen=${length}`),
    );
  } else if (entity.type === 'point') {
    // billede-placering-01 (User Test): an imported survey point says where it is.
    lines.push(`    At (${entity.position.x.toFixed(p)}, ${entity.position.y.toFixed(p)})`);
  } else if (entity.type === 'text' || entity.type === 'mtext') {
    lines.push(`    At (${entity.position.x.toFixed(p)}, ${entity.position.y.toFixed(p)})  Height=${entity.height.toFixed(p)}  "${entity.text}"`);
  } else if (entity.type === 'insert') {
    lines.push(`    Block="${entity.blockName}"  At (${entity.position.x.toFixed(p)}, ${entity.position.y.toFixed(p)})  Scale=(${entity.scaleX}, ${entity.scaleY})  Rot=${(entity.rotation * RAD2DEG).toFixed(1)}°`);
  } else if (entity.type === 'dimension') {
    lines.push(
      `    DimType=${entity.dimType}  Measured=${length}  Text="${computeDimensionGeometry(entity, doc).label}"${entity.textOverride ? `  Override="${entity.textOverride}"` : ''}`,
    );
  } else if (m.area !== undefined) {
    lines.push(`    Area=${m.area.toFixed(p)}`);
  }
  if (physical && m.length !== undefined) {
    const inches = m.length * (units === 'ft' ? 12 : 1);
    lines.push(`    ${length} ${units} · ${architecturalReading(inches, doc.dimStyle)}`);
  }
  return lines;
}

/** Compare layer lists on structural fields only (ignoring view-only `visible`/`frozen` toggles). */
export function layersStructurallyEqual(a: readonly Layer[], b: readonly Layer[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const la = a[i];
    const lb = b[i];
    if (
      la.name !== lb.name ||
      la.color !== lb.color ||
      la.linetype !== lb.linetype ||
      la.lineweight !== lb.lineweight ||
      la.locked !== lb.locked ||
      la.printable !== lb.printable
    ) {
      return false;
    }
  }
  return true;
}

/** Carry current view-only `visible`/`frozen` layer flags onto a restored Undo/Redo snapshot. */
export function preserveViewLayerFlags(targetLayers: readonly Layer[], currentLayers: readonly Layer[]): Layer[] {
  const currentByName = new Map(currentLayers.map((l) => [l.name, l]));
  let changed = false;
  const merged = targetLayers.map((l) => {
    const cur = currentByName.get(l.name);
    if (cur && (cur.visible !== l.visible || cur.frozen !== l.frozen)) {
      changed = true;
      return { ...l, visible: cur.visible, frozen: cur.frozen };
    }
    return l;
  });
  return changed ? merged : (targetLayers as Layer[]);
}

/**
 * Route newly added entities into the active Trace overlay AND protect base-model entities
 * from deletion/mutation while a review Trace is active (non-destructive markup mode).
 */
export function routeAndProtectActiveTrace(
  prevDoc: CadDocument,
  nextDoc: CadDocument,
): { doc: CadDocument; blockedBaseEdit: boolean } {
  const traceId = prevDoc.activeTraceId;
  if (!traceId || nextDoc.activeTraceId !== traceId) return { doc: nextDoc, blockedBaseEdit: false };
  const existingTraces = nextDoc.traces ?? [];
  if (!existingTraces.some((t) => t.id === traceId)) return { doc: nextDoc, blockedBaseEdit: false };

  const prevById = new Map(prevDoc.entities.map((e) => [e.id, e]));
  const added = nextDoc.entities.filter((e) => !prevById.has(e.id));

  const nextBaseEntities = nextDoc.entities.filter((e) => prevById.has(e.id));
  const blocksMutated =
    nextDoc.blocks !== prevDoc.blocks &&
    (Object.keys(prevDoc.blocks).length !== Object.keys(nextDoc.blocks).length ||
      Object.keys(prevDoc.blocks).some((k) => nextDoc.blocks[k] !== prevDoc.blocks[k]));
  const constraintsMutated =
    nextDoc.constraints !== prevDoc.constraints &&
    JSON.stringify(nextDoc.constraints ?? []) !== JSON.stringify(prevDoc.constraints ?? []);
  const parametersMutated =
    nextDoc.parameters !== prevDoc.parameters &&
    JSON.stringify(nextDoc.parameters ?? []) !== JSON.stringify(prevDoc.parameters ?? []);
  const paletteFoldersMutated =
    nextDoc.paletteFolders !== prevDoc.paletteFolders &&
    JSON.stringify(nextDoc.paletteFolders ?? []) !== JSON.stringify(prevDoc.paletteFolders ?? []);
  let blockedBaseEdit =
    nextBaseEntities.length !== prevDoc.entities.length ||
    !layersStructurallyEqual(prevDoc.layers, nextDoc.layers) ||
    blocksMutated ||
    (nextDoc.isoLinks !== prevDoc.isoLinks &&
      JSON.stringify(nextDoc.isoLinks ?? []) !== JSON.stringify(prevDoc.isoLinks ?? [])) ||
    added.some(e => e.isoLinkId) ||
    (added.length === 0 && constraintsMutated) ||
    parametersMutated ||
    paletteFoldersMutated;
  if (!blockedBaseEdit) {
    for (let i = 0; i < nextBaseEntities.length; i++) {
      const nEnt = nextBaseEntities[i];
      const pEnt = prevById.get(nEnt.id);
      if (pEnt !== nEnt) {
        blockedBaseEdit = true;
        break;
      }
    }
  }

  if (added.length === 0 && !blockedBaseEdit) {
    return { doc: nextDoc, blockedBaseEdit: false };
  }

  if (blockedBaseEdit) {
    return { doc: prevDoc, blockedBaseEdit: true };
  }

  return {
    doc: {
      ...nextDoc,
      entities: prevDoc.entities,
      constraints: prevDoc.constraints,
      traces: existingTraces.map((t) =>
        t.id === traceId ? { ...t, visible: true, entities: [...t.entities, ...added] } : t,
      ),
    },
    blockedBaseEdit: false,
  };
}
