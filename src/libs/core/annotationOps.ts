import { referencedDimStyle } from './dimensionStyleRef';
import { add, dist, dot, EPS, midpoint, scale, sub } from '@geom/index';
import type { Point2D } from '@geom/index';
import { spaceEntities } from './spaceEntities';
import { computeDimensionGeometry, resolveDimStyle, getEntityGrips, makeBaseProps, newLinearDimensionAxis } from './entityOps';
import { createDefaultTextStyles, defaultTextHeightForUnits } from './types';
import type { CadDocument, CadEntity, DimensionEntity, DimStyle, GdtSymbol, TextStyle, ToleranceEntity } from './types';
import { overridesForDimStyle } from './dimensionUnits';
import { COMMAND_CATALOG } from './commands';
import { isEntityLocked } from './colors';
import { splitLocked } from './lockedLayers';
import {
  getLoadedEnglishSpellDictionary,
  popcount32,
  wordLetterMask,
  type EnglishSpellDictionary,
} from './spellDictionary';

export function createJoggedRadiusDim(
  doc: CadDocument,
  center: Point2D,
  rimPoint: Point2D,
  jogCenter: Point2D,
  textPos: Point2D,
): DimensionEntity {
  return {
    ...makeBaseProps(doc),
    type: 'dimension',
    dimType: 'jogged',
    p1: { ...center },
    p2: { ...rimPoint },
    jogPoint: { ...jogCenter },
    textPos: { ...textPos },
    styleName: doc.dimStyle.name,
  };
}

function dimensionNormal(dimension: DimensionEntity, doc: CadDocument): Point2D | undefined {
  if (dimension.dimType !== 'linear' && dimension.dimType !== 'aligned') return undefined;
  const { dimLineStart, dimLineEnd } = computeDimensionGeometry(dimension, doc);
  const direction = sub(dimLineEnd, dimLineStart);
  const length = Math.hypot(direction.x, direction.y);
  if (length <= EPS) return undefined;
  return { x: -direction.y / length, y: direction.x / length };
}

function moveDimensionAlong(dimension: DimensionEntity, delta: Point2D): DimensionEntity {
  // Moving an auto-oriented linear dimension can change the axis inferred from textPos.
  const linearDir = dimension.dimType === 'linear' && (!dimension.linearDir || dimension.linearDir === 'auto')
    ? Math.abs(delta.y) > Math.abs(delta.x) ? 'horizontal' : 'vertical'
    : dimension.linearDir;
  return {
    ...dimension,
    textPos: add(dimension.textPos, delta),
    ...(dimension.userTextPos && { userTextPos: add(dimension.userTextPos, delta) }),
    ...(linearDir && { linearDir }),
    ...(dimension.breaks && { breaks: dimension.breaks.map((point) => add(point, delta)) }),
  };
}

function moveAngularDimension(dimension: DimensionEntity, radius: number, doc: CadDocument): DimensionEntity {
  const arc = computeDimensionGeometry(dimension, doc).arc;
  if (!arc || radius <= EPS || Math.abs(radius - arc.radius) <= EPS) return dimension;
  const radialPoint = (point: Point2D, distance: number) => {
    const direction = sub(point, dimension.p1);
    const length = Math.hypot(direction.x, direction.y);
    return length > EPS ? add(dimension.p1, scale(direction, distance / length)) : point;
  };
  const directionPoint = dist(dimension.textPos, dimension.p1) > EPS ? dimension.textPos : dimension.p2;
  return {
    ...dimension,
    textPos: radialPoint(directionPoint, radius),
    ...(dimension.breaks && {
      breaks: dimension.breaks.map((point) => radialPoint(point, Math.max(0, dist(point, dimension.p1) + radius - arc.radius))),
    }),
  };
}

export function spaceDimensionsEvenly(doc: CadDocument, dimIds: readonly string[], spacing: number): CadDocument {
  if (!Number.isFinite(spacing) || spacing < 0) return doc;
  const dimensionsById = new Map(doc.entities.filter((entity) => entity.type === 'dimension').map((dimension) => [dimension.id, dimension]));
  const dimensions = [...new Set(dimIds)].flatMap((id) => {
    const dimension = dimensionsById.get(id);
    return dimension ? [dimension] : [];
  });
  const base = dimensions[0];
  if (!base || dimensions.length < 2) return doc;
  const normal = dimensionNormal(base, doc);
  const baseArc = base.dimType === 'angular' ? computeDimensionGeometry(base, doc).arc : undefined;
  if (!normal && !baseArc) return doc;

  const position = (dimension: DimensionEntity): number | undefined => {
    if (normal) {
      const candidateNormal = dimensionNormal(dimension, doc);
      if (candidateNormal && Math.abs(normal.x * candidateNormal.y - normal.y * candidateNormal.x) <= 1e-6) {
        return dot(dimension.textPos, normal);
      }
    } else if (dimension.dimType === 'angular' && dist(base.p1, dimension.p1) <= 1e-6) {
      return computeDimensionGeometry(dimension, doc).arc?.radius;
    }
    return undefined;
  };
  const ordered = dimensions.flatMap((dimension) => {
    const offset = position(dimension);
    return offset === undefined ? [] : [{ dimension, offset }];
  }).sort((a, b) => a.offset - b.offset);
  const baseIndex = ordered.findIndex(({ dimension }) => dimension === base);
  const baseOffset = ordered[baseIndex].offset;
  const changed = new Map<string, DimensionEntity>();
  ordered.forEach(({ dimension, offset }, index) => {
    const target = baseOffset + (index - baseIndex) * spacing;
    const delta = target - offset;
    if (dimension === base || Math.abs(delta) <= EPS) return;
    const updated = normal ? moveDimensionAlong(dimension, scale(normal, delta)) : moveAngularDimension(dimension, target, doc);
    if (updated !== dimension) changed.set(dimension.id, updated);
  });
  return changed.size ? { ...doc, entities: doc.entities.map((entity) => changed.get(entity.id) ?? entity) } : doc;
}

function updateDimension(
  doc: CadDocument,
  dimId: string,
  update: (dimension: DimensionEntity) => DimensionEntity,
): CadDocument {
  const index = doc.entities.findIndex((entity) => entity.id === dimId && entity.type === 'dimension');
  const dimension = doc.entities[index];
  if (dimension?.type !== 'dimension') return doc;
  const updated = update(dimension);
  if (updated === dimension) return doc;
  const entities = doc.entities.slice();
  entities[index] = updated;
  return { ...doc, entities };
}

export function addDimensionBreak(doc: CadDocument, dimId: string, breakPoint: Point2D): CadDocument {
  return updateDimension(doc, dimId, (dimension) => {
    const breaks = dimension.breaks ?? [];
    if (breaks.some((point) => dist(point, breakPoint) <= EPS)) return dimension;
    return { ...dimension, breaks: [...breaks, { ...breakPoint }] };
  });
}

/**
 * The axes of the current UCS (maal-ucs-og-stabling-01): QDIM chains along its X or Y axis, as AutoCAD does.
 * Without a rotated UCS both conversions return the point unchanged, so the result is exactly as before.
 */
export function ucsAxes(doc: CadDocument): { turned: boolean; angle: number; toLocal: (p: Point2D) => Point2D; toWorld: (p: Point2D) => Point2D } {
  const raw = doc.ucs?.rotation ?? 0;
  const angle = Number.isFinite(raw) ? ((raw % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2) : 0;
  if (Math.min(angle, Math.PI * 2 - angle) <= 1e-12) return { turned: false, angle: 0, toLocal: (p) => p, toWorld: (p) => p };
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return {
    turned: true,
    angle,
    toLocal: (p) => ({ x: p.x * c + p.y * s, y: -p.x * s + p.y * c }),
    toWorld: (p) => ({ x: p.x * c - p.y * s, y: p.x * s + p.y * c }),
  };
}

export function createQuickDimensions(
  doc: CadDocument,
  entityIds: readonly string[],
  offsetDist: number,
  orientation: 'horizontal' | 'vertical',
): DimensionEntity[] {
  if (!Number.isFinite(offsetDist)) return [];
  const selected = new Set(entityIds);
  const axes = ucsAxes(doc);
  const measurementAxis = orientation === 'horizontal' ? 'x' : 'y';
  const offsetAxis = measurementAxis === 'x' ? 'y' : 'x';
  const side = offsetDist < 0 ? -1 : 1;
  // Positions are compared in the UCS; each dimension keeps the picked point in world coordinates.
  const points = doc.entities.filter((entity) => selected.has(entity.id))
    .flatMap((entity) => getEntityGrips(entity).filter((grip) => grip.kind === 'vertex' || grip.kind === 'center').map((grip) => grip.point))
    .map((world) => ({ ...axes.toLocal(world), world }))
    .sort((a, b) => a[measurementAxis] - b[measurementAxis] || side * (b[offsetAxis] - a[offsetAxis]));
  if (points.length < 2) return [];
  const unique = [points[0]];
  let edge = points[0][offsetAxis];
  for (const point of points.slice(1)) {
    if (side * point[offsetAxis] > side * edge) edge = point[offsetAxis];
    if (Math.abs(point[measurementAxis] - unique[unique.length - 1][measurementAxis]) > EPS) unique.push(point);
  }

  return unique.slice(1).map((p2, index) => {
    const p1 = unique[index];
    const textPos = axes.toWorld({ ...midpoint(p1, p2), [offsetAxis]: edge + offsetDist });
    return {
      ...makeBaseProps(doc),
      type: 'dimension',
      dimType: 'linear',
      linearDir: orientation,
      ...(axes.turned ? newLinearDimensionAxis(p1.world, p2.world, textPos, axes.angle, { axis: orientation === 'horizontal' ? 'H' : 'V' }) : {}),
      p1: { x: p1.world.x, y: p1.world.y },
      p2: { x: p2.world.x, y: p2.world.y },
      textPos,
      styleName: doc.dimStyle.name,
    };
  });
}

export function setDimensionInspection(doc: CadDocument, dimId: string, inspection: DimensionEntity['inspection']): CadDocument {
  return updateDimension(doc, dimId, (dimension) => ({ ...dimension, inspection: inspection && { ...inspection } }));
}

export const GDT_SYMBOL_CHAR: Record<GdtSymbol, string> = {
  position: '⌖',
  perpendicularity: '⊥',
  parallelism: '∥',
  concentricity: '◎',
  flatness: '⏥',
  straightness: '⏤',
  circularity: '○',
  cylindricity: '⌭',
  profileLine: '⌒',
  profileSurface: '⌓',
  angularity: '∠',
  runout: '↗',
  totalRunout: '⌰',
  symmetry: '⌯',
};

export function createToleranceEntity(
  doc: CadDocument,
  opts: Omit<ToleranceEntity, 'id' | 'type' | 'layer' | 'color' | 'linetype' | 'lineweight' | 'ltscale'>,
): ToleranceEntity {
  return { ...makeBaseProps(doc), ...opts, type: 'tolerance', position: { ...opts.position } };
}

function upsertStyle<T extends { name: string }>(styles: T[], style: T): { styles: T[]; saved: T } {
  const existing = styles.find((item) => item.name.toLowerCase() === style.name.toLowerCase());
  const saved = { ...style, name: existing?.name ?? style.name };
  return { styles: existing ? styles.map((item) => item === existing ? saved : item) : [...styles, saved], saved };
}

export function applyTextStyleToDoc(doc: CadDocument, style: TextStyle, setCurrent = false): CadDocument {
  const { styles, saved } = upsertStyle(doc.textStyles ?? createDefaultTextStyles(), style);
  return { ...doc, textStyles: styles, currentTextStyle: setCurrent ? saved.name : doc.currentTextStyle };
}

export interface DimStyleFormValues {
  textHeight: number;
  arrowSize: number;
  precision: number;
  tickStyle: DimStyle['tickStyle'];
  unitSuffix?: string;
  scale?: number;
  toleranceMode: NonNullable<DimStyle['toleranceMode']>;
  toleranceUpper: number;
  toleranceLower: number;
  altUnits: boolean;
  textMove?: 0 | 1 | 2;
  /** The style's own decimal mark (DIMDSEP); undefined leaves it as it is. */
  decimalSeparator?: DimStyle['decimalSeparator'];
}

export function findDimStyleByName(
  doc: Pick<CadDocument, 'dimStyle' | 'dimStyles'>,
  name: string | undefined,
): DimStyle | undefined {
  const key = name?.trim().toLowerCase();
  if (!key) return undefined;
  const fromList = doc.dimStyles?.find((s) => s.name.toLowerCase() === key);
  if (fromList) return fromList;
  return doc.dimStyle.name.toLowerCase() === key ? doc.dimStyle : undefined;
}

export function dimStyleFormValues(ds: DimStyle): DimStyleFormValues {
  return {
    textHeight: ds.textHeight,
    arrowSize: ds.arrowSize,
    precision: ds.precision,
    tickStyle: ds.tickStyle,
    unitSuffix: ds.unitSuffix ?? '',
    scale: ds.scale ?? 1,
    toleranceMode: ds.toleranceMode ?? 'none',
    toleranceUpper: ds.toleranceUpper ?? 0.05,
    toleranceLower: ds.toleranceLower ?? (ds.toleranceMode === 'symmetrical' ? ds.toleranceUpper : undefined) ?? 0.05,
    altUnits: Boolean(ds.altUnits),
    textMove: ds.textMove ?? 0,
    decimalSeparator: ds.decimalSeparator ?? '.',
  };
}

/**
 * Build the next DimStyle from the selected/existing style, applying only fields changed by the user.
 * Hidden style fields (linearFactor, unitFormat, zeroSuppression, extOffset, textColor, fit, textInside,
 * lineInside, lineIncrement, roundOff, altScale, altSuffix, etc.) and untouched optional fields stay intact.
 */
export function buildEditedDimStyle(
  doc: Pick<CadDocument, 'dimStyle' | 'dimStyles'>,
  sourceStyle: DimStyle,
  rawName: string,
  values: DimStyleFormValues,
): DimStyle {
  const targetName = rawName.trim() || 'CustomDim';
  const existingTarget = findDimStyleByName(doc, targetName);
  const base = existingTarget ?? findDimStyleByName(doc, sourceStyle.name) ?? sourceStyle;
  const loaded = dimStyleFormValues(sourceStyle);
  const next: DimStyle = { ...base, name: targetName };

  if (values.textHeight !== loaded.textHeight && Number.isFinite(values.textHeight)) {
    next.textHeight = Math.max(0.001, Math.min(1e9, values.textHeight));
  }
  if (values.arrowSize !== loaded.arrowSize && Number.isFinite(values.arrowSize)) {
    next.arrowSize = Math.max(0, Math.min(1e9, values.arrowSize));
  }
  if (values.precision !== loaded.precision && Number.isFinite(values.precision)) {
    next.precision = Math.max(0, Math.min(8, Math.round(values.precision)));
  }
  if (values.tickStyle !== loaded.tickStyle) {
    next.tickStyle = values.tickStyle;
  }
  if (values.unitSuffix !== undefined && values.unitSuffix !== loaded.unitSuffix) {
    next.unitSuffix = values.unitSuffix;
  }
  if (values.scale !== undefined && values.scale !== loaded.scale && Number.isFinite(values.scale)) {
    next.scale = Math.max(0.001, Math.min(1e6, values.scale));
  }
  if (values.toleranceMode !== loaded.toleranceMode) {
    next.toleranceMode = values.toleranceMode;
    if (values.toleranceMode !== 'none') {
      if (next.toleranceUpper === undefined) next.toleranceUpper = values.toleranceUpper;
      if (values.toleranceMode !== 'symmetrical' && next.toleranceLower === undefined) next.toleranceLower = values.toleranceLower;
    }
  }
  if (values.toleranceUpper !== loaded.toleranceUpper && Number.isFinite(values.toleranceUpper)) {
    next.toleranceUpper = values.toleranceUpper;
  }
  const usesLower = values.toleranceMode === 'deviation' || values.toleranceMode === 'limits';
  if ((usesLower || base.toleranceLower !== undefined) &&
      values.toleranceLower !== loaded.toleranceLower && Number.isFinite(values.toleranceLower)) {
    next.toleranceLower = values.toleranceLower;
  }
  if (values.altUnits !== loaded.altUnits) {
    next.altUnits = values.altUnits;
    if (values.altUnits) {
      if (next.altScale === undefined) next.altScale = 1 / 25.4;
      if (next.altSuffix === undefined) next.altSuffix = 'in';
    }
  }
  if (values.textMove !== undefined && values.textMove !== loaded.textMove) {
    next.textMove = values.textMove;
  }
  // '.' is the default: a style that never chose a comma keeps no value of its own.
  if (values.decimalSeparator !== undefined && values.decimalSeparator !== loaded.decimalSeparator) {
    if (values.decimalSeparator === ',') next.decimalSeparator = ',';
    else delete next.decimalSeparator;
  }
  return next;
}

export function selectedDimStyle(doc: CadDocument, ids: ReadonlySet<string>): DimStyle {
  if (!ids.size) return doc.dimStyle;
  let selected: DimStyle | undefined;
  for (const e of spaceEntities(doc)) {
    if (e.type !== 'dimension' || !ids.has(e.id)) continue;
    const style = (e.styleName && findDimStyleByName(doc, e.styleName)) || doc.dimStyle;
    if (selected && selected !== style) return doc.dimStyle;
    selected = style;
  }
  return selected ?? doc.dimStyle;
}

export function hasMeasuredValue(dim: DimensionEntity): boolean {
  return (!dim.textOverride?.trim() || dim.textOverride.includes('<>')) &&
    ((dim.dimType !== 'angular' && dim.dimType !== 'arcLength') || !!dim.p3);
}

export type DimToleranceField = 'toleranceMode' | 'toleranceUpper' | 'toleranceLower' | 'tolerancePrecision' | 'dimPost';

export function dimSuffix(style: DimStyle): string {
  const post = style.dimPost;
  if (post === undefined) return style.unitSuffix ?? '';
  return post.slice(post.includes('<>') ? post.indexOf('<>') + 2 : 0).trimStart();
}

/** Properties uses signed deviations. DIMTM stores the amount subtracted from the measurement.
 * Undefined removes just this override. A symmetrical amount is a single field backed by both bounds. */
export function editDimTolerance<K extends DimToleranceField>(
  dim: DimensionEntity, doc: CadDocument, key: K, value: DimStyle[K] | undefined,
): DimensionEntity {
  if (!hasMeasuredValue(dim)) return dim;
  const style = resolveDimStyle(dim, doc);
  const own = { ...dim.styleOverrides };
  // DIMADEC governs both the angle and its deviations. Leave any imported DIMTDEC intact.
  if (key === 'tolerancePrecision' && dim.dimType === 'angular') {
    if (value === undefined) {
      if (own.angularPrecision === undefined) return dim;
      delete own.angularPrecision;
    } else {
      if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 8 || value === own.angularPrecision) return dim;
      own.angularPrecision = value;
    }
  } else if (value === undefined) {
    if (own[key] === undefined) return dim;
    delete own[key];
    if (key === 'toleranceUpper' && style.toleranceMode === 'symmetrical') delete own.toleranceLower;
  } else if (key === 'dimPost') {
    const suffix = String(value).trim();
    if (suffix === dimSuffix(style) || suffix.includes('<>')) return dim;
    const post = style.dimPost ?? '';
    const prefix = post.includes('<>') ? post.slice(0, post.indexOf('<>')) : '';
    own.dimPost = prefix + '<>' + (suffix ? ' ' + suffix : '');
  } else if (key === 'toleranceMode') {
    if (value === (style.toleranceMode ?? 'none')) return dim;
    own.toleranceMode = value as DimStyle['toleranceMode'];
    if (value === 'symmetrical') {
      own.toleranceUpper = Math.abs(style.toleranceUpper ?? 0.05);
      own.toleranceLower ??= style.toleranceLower ?? 0;
    } else if (value !== 'none') {
      if (style.toleranceUpper === undefined) own.toleranceUpper = 0.05;
      if (style.toleranceLower === undefined) own.toleranceLower = 0;
    }
  } else {
    if (typeof value !== 'number' || !Number.isFinite(value)) return dim;
    if (key === 'tolerancePrecision') {
      if (!Number.isInteger(value) || value < 0 || value > 8) return dim;
      own.tolerancePrecision = value;
    } else if (style.toleranceMode === 'symmetrical') {
      own.toleranceUpper = Math.abs(value);
      if (own.toleranceMode !== 'symmetrical') own.toleranceLower = own.toleranceUpper;
    } else if (key === 'toleranceLower') {
      own.toleranceLower = -value || 0;
    } else {
      own.toleranceUpper = value;
    }
    if (own[key] === style[key]) return dim;
  }
  const next = { ...dim };
  if (Object.keys(own).length) next.styleOverrides = own;
  else delete next.styleOverrides;
  return next;
}

/**
 * Update or clear a single numeric override (`textHeight` or `precision`) on a dimension from the Properties panel.
 * Setting the value back to the dimension's base style value removes the per-dimension override so it inherits again.
 */
export function setDimPropertyOverride(
  dim: DimensionEntity,
  doc: Pick<CadDocument, 'dimStyle' | 'dimStyles'>,
  key: 'textHeight' | 'precision',
  value: number,
): DimensionEntity {
  const base = referencedDimStyle(doc, dim.styleName) ?? doc.dimStyle;
  const current = dim.styleOverrides?.[key] ?? base[key];
  if (Math.abs(current - value) <= 1e-9) return dim;
  if (Math.abs(base[key] - value) <= 1e-9) {
    if (!dim.styleOverrides || dim.styleOverrides[key] === undefined) return dim;
    const { [key]: _removed, ...rest } = dim.styleOverrides;
    const next: DimensionEntity = { ...dim };
    if (Object.keys(rest).length > 0) next.styleOverrides = rest;
    else delete next.styleOverrides;
    return next;
  }
  return { ...dim, styleOverrides: { ...(dim.styleOverrides ?? {}), [key]: value } };
}

/**
 * Update or clear a dimension's own `dimScale` override from the Properties panel.
 * Setting it back to the base style's scale removes `dimScale`.
 */
export function setDimScaleOverride(
  dim: DimensionEntity,
  doc: Pick<CadDocument, 'dimStyle' | 'dimStyles'>,
  value: number,
): DimensionEntity {
  const base = referencedDimStyle(doc, dim.styleName) ?? doc.dimStyle;
  const current = dim.dimScale ?? base.scale;
  if (Math.abs(current - value) <= 1e-9) return dim;
  const next: DimensionEntity = { ...dim };
  if (Math.abs(base.scale - value) <= 1e-9) delete next.dimScale;
  else next.dimScale = value;
  return next;
}

export interface TextStyleFormValues {
  bold?: boolean;
  italic?: boolean;
  fontFamily: TextStyle['fontFamily'];
  widthFactor: number;
  obliqueDeg: number;
  strokeFont: NonNullable<TextStyle['strokeFont']>;
}

const DEFAULT_TEXT_STYLE_FORM: TextStyleFormValues = {
  fontFamily: 'mono',
  widthFactor: 1,
  obliqueDeg: 0,
  strokeFont: 'none',
};

export function findTextStyleByName(
  doc: Pick<CadDocument, 'textStyles'>,
  name: string | undefined,
): TextStyle | undefined {
  const key = name?.trim().toLowerCase();
  if (!key) return undefined;
  return doc.textStyles?.find((s) => s.name.toLowerCase() === key);
}

export function textStyleFormValues(ts: TextStyle): TextStyleFormValues {
  return {
    fontFamily: ts.fontFamily,
    widthFactor: ts.widthFactor,
    obliqueDeg: ts.obliqueDeg,
    strokeFont: ts.strokeFont ?? 'none',
  };
}

/**
 * Build the next TextStyle from the selected/existing style, applying only fields changed by the user.
 * Hidden fields (sourceFont, height, handle, annotative) stay intact.
 */
export function buildEditedTextStyle(
  doc: Pick<CadDocument, 'textStyles'>,
  sourceStyle: TextStyle | null,
  rawName: string,
  values: TextStyleFormValues,
): TextStyle {
  const targetName = rawName.trim() || 'Style1';
  const existingTarget = findTextStyleByName(doc, targetName);
  const base = existingTarget ?? (sourceStyle ? (findTextStyleByName(doc, sourceStyle.name) ?? sourceStyle) : undefined);
  if (!base) {
    return {
      name: targetName,
      fontFamily: values.fontFamily,
      height: 0,
      widthFactor: values.widthFactor,
      obliqueDeg: values.obliqueDeg,
      bold: values.bold ?? false,
      italic: values.italic ?? false,
      ...(values.strokeFont !== 'none' ? { strokeFont: values.strokeFont } : {}),
    };
  }
  const loaded = sourceStyle ? textStyleFormValues(sourceStyle) : DEFAULT_TEXT_STYLE_FORM;
  const next: TextStyle = { ...base, name: targetName };
  if (!existingTarget && sourceStyle && targetName.toLowerCase() !== sourceStyle.name.toLowerCase()) {
    delete next.handle;
  }
  if (values.bold !== undefined && values.bold !== !!sourceStyle?.bold) next.bold = values.bold;
  if (values.italic !== undefined && values.italic !== !!sourceStyle?.italic) next.italic = values.italic;
  if (values.fontFamily !== loaded.fontFamily) next.fontFamily = values.fontFamily;
  if (values.widthFactor !== loaded.widthFactor && Number.isFinite(values.widthFactor) && values.widthFactor > 0) {
    next.widthFactor = values.widthFactor;
  }
  if (values.obliqueDeg !== loaded.obliqueDeg && Number.isFinite(values.obliqueDeg)) {
    next.obliqueDeg = values.obliqueDeg;
  }
  if (values.strokeFont !== loaded.strokeFont) {
    if (values.strokeFont === 'none') delete next.strokeFont;
    else next.strokeFont = values.strokeFont;
  }
  return next;
}

export function upsertDimStyle(doc: CadDocument, style: DimStyle, setCurrent = false): CadDocument {
  const { styles, saved } = upsertStyle(doc.dimStyles ?? [doc.dimStyle], style);
  const isCurrent = doc.dimStyle.name.toLowerCase() === saved.name.toLowerCase();
  const nextCurrent = setCurrent || isCurrent;
  const prevScale = doc.dimStyle?.scale > 0 && Number.isFinite(doc.dimStyle.scale) ? doc.dimStyle.scale : 1;
  const nextScale = saved.scale > 0 && Number.isFinite(saved.scale) ? saved.scale : 1;
  const syncAnnoScale = nextCurrent && Math.abs(nextScale - prevScale) > 1e-9;
  const previous = findDimStyleByName(doc, saved.name);
  const savedKey = saved.name.toLowerCase();
  const adjust = (entity: CadEntity): CadEntity => {
    if (entity.type !== 'dimension' || (entity.styleName ?? doc.dimStyle.name).toLowerCase() !== savedKey) return entity;
    const e = entity.styleName && entity.styleName !== saved.name ? { ...entity, styleName: saved.name } : entity;
    if (e.dimType === 'angular' && previous) {
      // DIMTP/DIMTM belong to both kinds of dimensions. An inch conversion of
      // the shared length bounds must not rescale the angle's effective bounds.
      if (previous.toleranceUpper === saved.toleranceUpper && previous.toleranceLower === saved.toleranceLower) return e;
      const { toleranceMode, toleranceUpper, toleranceLower } = resolveDimStyle(e, doc);
      if (!toleranceMode || toleranceMode === 'none' || (toleranceUpper === undefined && toleranceLower === undefined)) return e;
      const lower = toleranceMode === 'symmetrical' ? toleranceUpper : toleranceLower;
      return { ...e, styleOverrides: { ...e.styleOverrides, toleranceUpper: toleranceUpper ?? 0, toleranceLower: lower ?? 0 } };
    }
    const styleOverrides = overridesForDimStyle(e, doc, saved);
    return styleOverrides === e.styleOverrides ? e : { ...e, styleOverrides };
  };
  const changeUnits = doc.settings.units === 'ft' && previous && previous.unitFormat !== saved.unitFormat;
  return {
    ...doc,
    ...(changeUnits ? {
      entities: doc.entities.map(adjust),
      layouts: doc.layouts.map(l => l.paperEntities ? { ...l, paperEntities: l.paperEntities.map(adjust) } : l),
      blocks: Object.fromEntries(Object.entries(doc.blocks).map(([name, block]) =>
        [name, { ...block, entities: block.entities.map(adjust) }])),
    } : {}),
    dimStyles: styles,
    dimStyle: nextCurrent ? saved : doc.dimStyle,
    ...(syncAnnoScale ? { settings: { ...scaledTextSettings(doc, nextScale), annotativeScale: nextScale } } : {}),
  };
}

/** Always derive the next suggestion from the unit baseline, never from a previous suggestion. */
export function scaledTextSettings(doc: CadDocument, factor: number) {
  const textHeight = Number((defaultTextHeightForUnits(doc.settings.units) * factor).toPrecision(12));
  return textHeight > 0 && Number.isFinite(textHeight) && textHeight !== doc.settings.textHeight
    ? { ...doc.settings, textHeight } : doc.settings;
}

/** A new current style applies to new dimensions. Keep legacy dimensions on their previous style. */
export function setCurrentDimStyle(doc: CadDocument, style: DimStyle): CadDocument {
  const previous = doc.dimStyle;
  const library = doc.dimStyles ?? [];
  const previousKey = previous.name.toLowerCase();
  const sameName = style.name.toLowerCase() === previousKey;
  const savedPrevious = library.find((item) => item.name.toLowerCase() === previousKey);
  // Unnamed inch and foot dimensions should follow the current style's format.
  // Keep the existing snapshot behavior for metric drawings and name collisions.
  const imperial = doc.settings.units === 'in' || doc.settings.units === 'ft';
  const names = new Set(library.map((item) => imperial ? item.name.toLowerCase() : item.name));
  const editInPlace = imperial && sameName && (!savedPrevious || sameDimStyleDefinition(savedPrevious, previous));
  const usesFallback = (entity: CadEntity) => entity.type === 'dimension' &&
    (entity.styleName ? !names.has(imperial ? entity.styleName.toLowerCase() : entity.styleName) : !editInPlace);
  const legacyEntities = doc.entities.some(usesFallback);
  const legacyLayouts = doc.layouts.filter((layout) => layout.paperEntities?.some(usesFallback));
  const legacyBlocks = Object.entries(doc.blocks).filter(([, block]) => block.entities.some(usesFallback));
  if ((!legacyEntities && !legacyLayouts.length && !legacyBlocks.length) || (sameName && sameDimStyleDefinition(previous, style))) {
    return upsertDimStyle(doc, style, true);
  }

  let preservedName = savedPrevious?.name ?? previous.name;
  let base = doc;
  if (sameName || (savedPrevious && !sameDimStyleDefinition(savedPrevious, previous))) {
    // A named style can have a different definition from the active fallback with the same name.
    // Keep the named style intact and give the fallback its own library entry before switching.
    const reserved = new Set([...library.map((item) => item.name.toLowerCase()), style.name.toLowerCase()]);
    preservedName = `${previous.name}-previous`;
    for (let suffix = 2; reserved.has(preservedName.toLowerCase()); suffix++) {
      preservedName = `${previous.name}-previous-${suffix}`;
    }
    base = upsertDimStyle(doc, { ...previous, name: preservedName });
  } else if (!savedPrevious) {
    base = upsertDimStyle(doc, previous);
  }
  const preserveFallback = (entities: CadEntity[]): CadEntity[] => entities.map((entity) =>
    entity.type === 'dimension' && usesFallback(entity)
      ? { ...entity, styleName: preservedName }
      : entity);
  const entities = legacyEntities ? preserveFallback(doc.entities) : doc.entities;
  const layouts = legacyLayouts.length ? doc.layouts.map((layout) =>
    layout.paperEntities && legacyLayouts.includes(layout)
      ? { ...layout, paperEntities: preserveFallback(layout.paperEntities) }
      : layout) : doc.layouts;
  const blocks = legacyBlocks.length ? { ...doc.blocks } : doc.blocks;
  for (const [key, block] of legacyBlocks) {
    blocks[key] = { ...block, entities: preserveFallback(block.entities) };
  }
  return upsertDimStyle({ ...base, entities, layouts, blocks }, style, true);
}

function sameDimStyleDefinition(first: DimStyle, second: DimStyle): boolean {
  const keys = new Set([...Object.keys(first), ...Object.keys(second)] as Array<keyof DimStyle>);
  return [...keys].every((key) => key === 'name' || first[key] === second[key]);
}

/**
 * Active annotation scale denominator (the N in 1:N) shared by the Status Bar, Ribbon, CANNOSCALE,
 * dimensions, and annotative text. Uses `settings.annotativeScale` when explicitly set, otherwise
 * falls back to the active `dimStyle.scale` so saved drawings and DXF/DWG files with `$DIMSCALE`
 * always show and use the exact same scale.
 */
export function getActiveAnnotationScale(doc: Pick<CadDocument, 'settings' | 'dimStyle'>): number {
  const anno = doc.settings?.annotativeScale;
  if (anno !== undefined && Number.isFinite(anno) && anno > 0) return anno;
  const dimScale = doc.dimStyle?.scale;
  if (dimScale !== undefined && Number.isFinite(dimScale) && dimScale > 0) return dimScale;
  return 1;
}

/**
 * Switch the active drawing annotation scale (1:N) while keeping `settings.annotativeScale`,
 * the active `dimStyle.scale` (and its entry in `dimStyles`), and `settings.textHeight` in lockstep.
 */
export function applyAnnotationScale(doc: CadDocument, nextScale: number): CadDocument {
  if (!Number.isFinite(nextScale) || nextScale <= 0 || nextScale > 1e6) return doc;
  const prevScale = getActiveAnnotationScale(doc);
  const rawTextH = doc.settings.textHeight;
  const nextTextHeight =
    Number.isFinite(rawTextH) && rawTextH > 0 && prevScale > 0 && Math.abs(nextScale - prevScale) > 1e-9
      ? Math.max(1e-6, Math.min(1e9, Number((rawTextH * (nextScale / prevScale)).toPrecision(6))))
      : rawTextH;
  // CANNOSCALE preserves the template's paper height, including nonstandard defaults.
  const scaled = upsertDimStyle(doc, { ...doc.dimStyle, scale: nextScale }, true);
  return { ...scaled, settings: { ...scaled.settings, annotativeScale: nextScale, textHeight: nextTextHeight } };
}

export function getAnnotativeScaleFactor(doc: CadDocument, entity: CadEntity): number {
  let annotative = entity.annotative;
  if (annotative === undefined && entity.type === 'dimension') {
    const name = entity.styleName?.toLowerCase();
    const style = name ? doc.dimStyles?.find((item) => item.name.toLowerCase() === name) : undefined;
    annotative = (style ?? doc.dimStyle).annotative;
  }
  const factor = getActiveAnnotationScale(doc);
  return annotative && Number.isFinite(factor) && factor > 0 ? factor : 1;
}

export function alignMultileaders(doc: CadDocument, leaderIds: readonly string[], alignX: number): CadDocument {
  if (!Number.isFinite(alignX)) return doc;
  const ids = new Set(leaderIds);
  let changed = false;
  const entities = doc.entities.map((entity) => {
    if (entity.type !== 'leader' || !ids.has(entity.id) || entity.points.length < 2) return entity;
    const dx = alignX - entity.points[entity.points.length - 1].x;
    if (dx === 0) return entity;
    changed = true;
    const moveLanding = (points: Point2D[]) => points.map((point, index) => (
      index > 0 && index >= points.length - 2 ? { x: point.x + dx, y: point.y } : point
    ));
    return {
      ...entity,
      points: moveLanding(entity.points),
      ...(entity.extraLeaders && { extraLeaders: entity.extraLeaders.map(moveLanding) }),
    };
  });
  return changed ? { ...doc, entities } : doc;
}

export interface SpellIssue {
  entityId: string;
  word: string;
  context: string;
  suggestions: string[];
  /** True when this occurrence sits on a locked (read-only) layer. */
  locked?: boolean;
}

export interface SpellCheckReport {
  issues: SpellIssue[];
  /** Number of text entities skipped because their text appears to be in an unsupported (non-English) language. */
  skippedNonEnglishCount: number;
  /** Distinct language tags detected among skipped texts (e.g. 'sv', 'nl', 'de', 'fr', 'da', 'non-latin', 'other'). */
  skippedLanguages: string[];
  /** Number of text entities checked as English / technical labels. */
  checkedTextCount: number;
  /** Number of issues on locked layers. */
  lockedIssueCount: number;
}

export interface SpellReplaceResult {
  doc: CadDocument;
  changedIds: string[];
  skippedLockedIds: string[];
  lockedLayers: string[];
}

/**
 * Compact core English words + contractions kept inline as an offline fallback when
 * the lazy-loaded 60,388-word 12Dicts English dictionary (`public/dictionaries/en-12dicts-2of4brif.txt`)
 * has not yet been fetched, and for English contractions (which 2of4brif omits).
 */
const ENGLISH_CORE_WORDS = `
  a about above across add added after again against all allow allowed along already also always am amount an and another any are area
  around as at away back be because been before being below beside between beyond both bottom bring build building built but by
  can cannot carry case change check checked close closed common complete connect connected contact contains continue correct count cover
  current cut date day define detail did different do does done down draw drawing drawn due during each edge either end enough entire equal
  every example except existing external face far fast field file fill final finish first fixed flat floor follow following for form found
  four from front full further get give given good great ground group half has have having here high hold home horizontal how i if in include
  included inside install installed into is it its join joined keep kind know label large last later layout lead leader left length less level
  light like line list little local long look lower make mark match material may measure meets middle might more most move must name near
  need new next no none normal not note now number of off often on once one only open opening or order other our out outer outside over own
  part pass past path per plan place point position possible prefer press previous print project provide provided put read ready receive
  record refer reference relative remain remove removed repeat replace report required return review right rise round rule run same save
  say scale second see select selected send set several shall sheet short should show shown side since small so some standard start step
  still stop such sure system take test than that the their them then there these they thing this those three through time title to together
  too top total touch track true turn two under unit until up upon use used using value verify very view visible want was way we well were
  what when where which while white whole will with within without work working would write written year yes yet you your
  according approved approval available avoid brushed careful clean clear carefully construction drawings engineering history main
  manufacturer manufactures manufacturing powder specified specify specification specifications coordinate coordinates document electrical
  engineer general maintain maintenance mechanical minimum maximum nominal observe option original owner permission procedure schedule
  section service technical typical unless warning design studio meeting room archive lab laboratory double glazed single office kitchen
  bath bathroom bedroom living dining entry lobby hall hallway corridor closet storage utility garage porch veranda author units summary
  notes qty quantity item north south east west aluminum aluminium glass swing sliding flange circle
`;

const ENGLISH_CONTRACTIONS = `
  all's aren't can't couldn't didn't doesn't don't hadn't hasn't haven't he'd he'll he's here's how's i'd i'll i'm i've isn't it's
  let's mustn't shan't she'd she'll she's shouldn't that's there's they'd they'll they're they've wasn't we'd we'll we're we've
  weren't what's where's who's won't wouldn't you'd you'll you're you've
`;

const CAD_WORDS = `
  aci access acrylic adapter adjustable adjacent air align aligned alignment alloy anchor anchorage angle angular angularity annotation annotative
  anodize anodized anodizing aperture arc arch architectural architecture array assembly asphalt axis axes axonometric backing balcony band
  barcode barcodes base baseline basement batten bearing bearings beam bevel beveled bevelled bill bit blade blemish block bolt bolted bolting
  bolts bore bored boring boundary brace bracket brackets brass braze brazed brazing brake brick bronze bulkhead butt cabinet cable cad callout
  callouts cam canopy cantilever cantilevered cap carburize carburized carburizing casing cast casting catwalk ceiling cell cement center
  centerline centerlines centre centreline chamfer chamfered chamfering chamfers channel chase circuit circular circularity clamp clamped
  clamping clearcoat clearance clip clockwise cnc coarse coat coated coating collar column composite concrete concentric concentricity conduit
  connector constrained constraint contour control copper corner corners corrosion counterbore counterbored countersink countersunk
  counterclockwise coupling cross curvature cylinder cylindrical cylindricity damper datasheet datasheets datum datums deburr deburred
  deburring deck deflection degrease degreased degreasing depth diagonal diameter diametrical dimension dimensional dimensioning dimensions
  direction displacement distance door dovetail dowel draft drain drill drilled drilling duct drywall dwg dxf dynamic eccentric ejector ejectors
  elevation ellipse elliptical embed enclosure endpoint engrave engraved engraving equipment escape etch etched etching expansion extension
  extrusion facade fabrication fasten fastened fastener fasteners fastening felt fiber fibre fillet filleted filleting fillets finish finished
  flange flanged flanges flashing flatness flex floorplan flow fold folded folding footing foundation frame framing freeze friction frontgage
  fulcrum fuse galvanize galvanized galvanizing gap gasket gaskets gauge gdt gear geometry girder glazing granite grease grid grind grinding
  groove grout gusset gypsum handrail hanger hatch header heat heating hex hexagon hidden hinge hoist hole holes hollow housing hydraulic
  insulation insert intersection inverter invert iron isometric jamb joist joint junction keyway knurl knurled knurling laminate landing lasso
  latch latitude layer lean ledger lever lift limit lintel lining linear linetype lineweight lip load loadbearing locating locked locknut
  longitudinal loop louver lug machine machined machining manifold markup masonry mating matrix mdf measure mesh meter metre metric midpoint
  mill milled millimeter millimetre milling miter mitered mitre mitred model molding moulding mortise motor mount mounted mounting mullion
  neutral nitride nitrided nitriding notch notched nozzle npt nut nuts offset ordinate orientation osnap orthogonal ortho orthographic outlet
  overlap paint painted painting panel parallel parallelism parapet patio pattern pedestal perimeter perpendicular perpendicularity pier pile
  pin pitch pivot plasma plate plated plates plenum plinth plug plumbing plywood pneumatic pocket polar polymer polygon polyethylene polyline
  polish polished polishing position positional post pour powdercoat powdercoated precast precision pressure primer profile projection pulley
  pump quadrant radius railing ramp ream reamed reaming recess recessed rectangular reducer rebar relief reinforcement render resistor
  retaining retardant reveal revision rib ribbed ridge riser rivet riveted riveting rod roof roofing rotation roughness router routing rubber
  runout saddle safety sanitary sash schematic screw screws seal sealant seam setback section sectional segment seismic shaft shim siding
  sill sketch slab sleeve slip slot slotted snap socket soffit solder soldered soldering spacer spacers bushing bushings span spec spline
  spool sprocket square stainless stair staircase stairwell standard steel stock straight straightness strap stringer structure structural
  stud subassembly substrate surface symmetry tab table tack tangent tank tap tapped tapping taper tapered template tenon terminal termination
  terrace thaw thickness thread threaded throughhole threshold tile timber tolerance tolerances tongue torque torsion tracking transformer
  transverse tread trench trim truss tube tubing turn turned turning undercut undersize unsupported urethane valve vapor vapour vector vent
  ventilation vertical viewport vinyl wall walls washer washers waterproof weatherstrip web weld welded welding weldment weldments width
  window wire wiring wood xref zinc zincplated blackoxide passivate passivated passivating sandblast sandblasted sandblasting bend bending
  form formed forming stamp stamped stamping cut cutting laser thru free2dcad desk2d
  ansi asme astm bim bom bs cad cfm cl dim din dia elec eps ffl grp hvac id iec ip iso ksi lw max mech min mpa nema od pdf pe pem pex psi pvc
  rev rms roi rpm sch sds sld svg ucs ul un unf unc upd uv wcs wip wll mm cm km ft in lbs lb kg hz kw ac dc xy xyz typ npt fov rcp dwgs
`;

/** Common Danish drawing and workshop words (used for Danish workshop labels and compounds such as FLANGEPLADE). */
const DANISH_WORDS = `
  af alle allerede altid andet andre antal arbejde ark bag bagside bemærk bemærkning beskrivelse bestykning blad bolt bolte boring
  boringer brug bruges bund bøjning dato del dele denne der det detalje detaljer dimension dimensioner disse dybde efter eller emne en end er et
  fase fasen faset fra fri flange flanger forside før færdig gevind godkendt grat afgrat afgrates afgratet gælder hjørne hjørner
  hul huller højde i ikke ind inden indvendig kant kanter kontrol kontrolleret kontrolmål konstruktør kunde længde maks mat materiale
  med mellem min mod montage montering møtrik møtrikker navn note noter nr og om omkring op over overflade overflader pakning
  plade plader position positioner pos projekt pumpe radius rev revision rustfri set side sider sidst skal skala skive skiver skrue
  skruer snit som stk stykliste stykke stål svejs svejses svejsning svejsninger tegnet tegning tegninger tegningsnummer til tolerance
  tolerancer tryk tykkelse udvendig uden under vægt vinkel værksted ø
`;

export const CUSTOM_SPELL_DICT_STORAGE_KEY = 'desk2d_spell_custom_dict_v1';

interface SpellStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function defaultSpellStorage(): SpellStorageLike | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
  } catch {
    // Ignore restricted storage contexts
  }
  return null;
}

export function loadCustomSpellDictionary(storage: SpellStorageLike | null = defaultSpellStorage()): string[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(CUSTOM_SPELL_DICT_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: string[] = [];
    const seen = new Set<string>();
    for (const item of parsed) {
      if (typeof item !== 'string') continue;
      const w = normalizeWord(item.trim());
      if (w.length >= 2 && !seen.has(w)) {
        seen.add(w);
        out.push(w);
      }
    }
    return out;
  } catch {
    return [];
  }
}

export function saveCustomSpellDictionary(words: readonly string[], storage: SpellStorageLike | null = defaultSpellStorage()): string[] {
  const seen = new Set<string>();
  const clean: string[] = [];
  for (const item of words) {
    const w = normalizeWord(item.trim());
    if (w.length >= 2 && !seen.has(w)) {
      seen.add(w);
      clean.push(w);
    }
  }
  if (storage) {
    try {
      storage.setItem(CUSTOM_SPELL_DICT_STORAGE_KEY, JSON.stringify(clean));
    } catch {
      // Ignore quota errors
    }
  }
  return clean;
}

export function addCustomSpellWord(word: string, storage: SpellStorageLike | null = defaultSpellStorage()): string[] {
  const current = loadCustomSpellDictionary(storage);
  return saveCustomSpellDictionary([...current, word], storage);
}

export function removeCustomSpellWord(word: string, storage: SpellStorageLike | null = defaultSpellStorage()): string[] {
  const target = normalizeWord(word.trim());
  const current = loadCustomSpellDictionary(storage);
  return saveCustomSpellDictionary(current.filter((w) => w !== target), storage);
}

/**
 * Materials, polymers, alloys, standards, thread codes & engineering drawing abbreviations
 * that must never be flagged as spelling mistakes (kept out of English suggestion candidates).
 */
const CAD_DOMAIN_ABBREVIATIONS = `
  ptfe pom hdpe ldpe epdm nbr fkm peek uhmw uhmwpe abs pmma pet petg pla tpu pvc cpvc pp ps pa pbt pei pps psu pvdf
  frp grp gfrp cfrp mdf hdf osb hpl aisi sae astm asme din iso jis bs ansi nf uni ral ncs
  bsp bspp bspt npt nptf unc unf unef acme whitworth ul ce csa tuv rohs reach ip nema iec ieee awg swg dn pn sdr sch
  typ max min ref req qty mat matl dwg rev thk dia rad tol nts uno cbore csink cb cs shcs fhcs bhcs hhcs shss
  hex sq cl oc bc bcd pcd id od ob fl ffl ssl toc tos tov el elev sect det assy subassy pos item no nr stk pcs ea pr
  bom cnc cam cad edm wedm tig mig mag gmaw gtaw smaw fcaw ndt ut mt pt rt vt qc qa wpi wps pqr wpq
  hvac mep ahu vav cfm lpm gpm bar psi kpa mpa gpa nm kn rpm hz khz mhz vac vdc kw kva mw wh kwh ah mah
  rms ra rz hrc hrb hb hv skf fag ina nsk ntn timken festo smc otrack osnap ortho ucs wcs lwpolyline modelspace paperspace
  mm cm km ft in lbs lb kg xy xyz fov rcp dwgs pdf svg dxf dwg f2d
`;

/** All canonical Desk2D CAD command names (length >= 3) are valid technical tokens and never flagged. */
let cachedCadCommandSet: ReadonlySet<string> | null = null;
function getCadCommandSet(): ReadonlySet<string> {
  if (!cachedCadCommandSet) {
    const set = new Set<string>();
    for (const cmd of COMMAND_CATALOG) {
      const name = cmd.name.toLowerCase();
      if (name.length >= 3) set.add(name);
    }
    cachedCadCommandSet = set;
  }
  return cachedCadCommandSet;
}

const CAD_ABBREV_SET = new Set(CAD_DOMAIN_ABBREVIATIONS.trim().split(/\s+/));

const ENGLISH_CORE_SET = new Set(ENGLISH_CORE_WORDS.trim().split(/\s+/));
const CONTRACTION_SET = new Set(ENGLISH_CONTRACTIONS.trim().split(/\s+/));
const CAD_WORD_SET = new Set(CAD_WORDS.trim().split(/\s+/));
const DANISH_WORD_SET = new Set(DANISH_WORDS.trim().split(/\s+/));

/** Built-in English + CAD words (used when the lazy 60k dictionary is unavailable, and for ranking priority). */
const BUILTIN_ENGLISH_AND_CAD = new Set<string>([...ENGLISH_CORE_SET, ...CONTRACTION_SET, ...CAD_WORD_SET]);
const CAD_AND_CORE_INDEX: ReadonlyArray<{ word: string; mask: number }> = [...BUILTIN_ENGLISH_AND_CAD].map((word) => ({
  word,
  mask: wordLetterMask(word),
}));

/**
 * High-signal non-English stopwords & drawing words across European languages that are NOT English words.
 * Used strictly to detect texts written in another language so SPELL reports the language instead of
 * flagging the whole drawing as typos.
 */
const FOREIGN_LANGUAGE_WORDS: ReadonlyMap<string, string> = (() => {
  const groups: Record<string, string[]> = {
    nl: ['het', 'een', 'voor', 'zijn', 'worden', 'volgens', 'alle', 'niet', 'naar', 'bij', 'aan', 'deze', 'dit', 'tekening', 'randen', 'scherpe', 'ontbramen', 'maten', 'afwerking', 'materiaal', 'oppervlak', 'lassen', 'boren', 'dikte', 'hoogte', 'breedte', 'lengte', 'schaal', 'onderdeel', 'tenzij', 'anders', 'vermeld', 'aangegeven'],
    sv: ['och', 'att', 'det', 'för', 'med', 'inte', 'ska', 'skall', 'eller', 'från', 'enligt', 'ritning', 'alla', 'skarpa', 'kanter', 'gradas', 'mått', 'ytbehandling', 'svetsning', 'tjocklek', 'längd', 'bredd', 'höjd', 'skala', 'detalj', 'anmärkning', 'före', 'utvändig', 'invändig', 'om', 'ej', 'annat', 'anges'],
    da: ['og', 'ikke', 'skal', 'fra', 'efter', 'ifølge', 'tegning', 'afgrates', 'mål', 'overflade', 'svejsning', 'tykkelse', 'længde', 'bredde', 'højde', 'målestok', 'bemærkning', 'hvis', 'medmindre', 'oplyst', 'angivet', 'ved', 'på', 'før', 'udvendig', 'indvendig', 'emne'],
    no: ['ikke', 'skal', 'fra', 'etter', 'ifølge', 'tegning', 'avgrades', 'målsetting', 'overflate', 'sveising', 'tykkelse', 'lengde', 'bredde', 'høyde', 'målestokk', 'merknad', 'med', 'eller'],
    de: ['und', 'der', 'das', 'mit', 'für', 'von', 'nicht', 'nach', 'alle', 'sind', 'werden', 'zeichnung', 'kanten', 'scharfe', 'scharfen', 'entgraten', 'maße', 'oberfläche', 'schweißen', 'dicke', 'länge', 'breite', 'höhe', 'maßstab', 'hinweis', 'gemäß', 'sofern', 'anders', 'angegeben', 'werkstoff', 'ausführung', 'prüfen'],
    fr: ['les', 'des', 'une', 'pour', 'avec', 'dans', 'sur', 'sont', 'tous', 'toutes', 'selon', 'sans', 'arêtes', 'ébavurer', 'cotes', 'finition', 'matière', 'soudure', 'épaisseur', 'longueur', 'largeur', 'hauteur', 'échelle', 'remarque', 'sauf', 'indication', 'contraire', 'vives', 'dessin'],
    es: ['los', 'las', 'una', 'para', 'por', 'todos', 'todas', 'según', 'plano', 'bordes', 'aristas', 'desbarbar', 'cotas', 'acabado', 'espesor', 'longitud', 'anchura', 'altura', 'escala', 'salvo', 'indicación', 'contraria', 'soldadura', 'dibujo'],
    it: ['gli', 'una', 'nel', 'della', 'delle', 'degli', 'tutti', 'tutte', 'secondo', 'disegno', 'senza', 'spigoli', 'sbavare', 'finitura', 'materiale', 'saldatura', 'spessore', 'lunghezza', 'larghezza', 'altezza', 'scala', 'salvo', 'diversa', 'indicazione'],
    pt: ['uma', 'para', 'com', 'por', 'dos', 'das', 'todos', 'todas', 'conforme', 'desenho', 'sem', 'arestas', 'rebarbar', 'cotas', 'acabamento', 'espessura', 'comprimento', 'largura', 'altura', 'escala', 'salvo', 'indicação', 'soldagem'],
    pl: ['jest', 'nie', 'się', 'oraz', 'dla', 'przez', 'wszystkie', 'według', 'rysunek', 'rysunku', 'krawędzie', 'ostre', 'gratować', 'wymiary', 'powierzchnia', 'materiał', 'spawanie', 'grubość', 'długość', 'szerokość', 'wysokość', 'skala', 'uwaga', 'chyba'],
    tr: ['ve', 'bir', 'için', 'ile', 'tüm', 'göre', 'çizim', 'kenarlar', 'keskin', 'çapak', 'ölçüler', 'yüzey', 'malzeme', 'kaynak', 'kalınlık', 'uzunluk', 'genişlik', 'yükseklik', 'ölçek', 'aksi', 'belirtilmedikçe'],
  };
  const map = new Map<string, string>();
  for (const [lang, words] of Object.entries(groups)) {
    for (const w of words) {
      if (!ENGLISH_CORE_SET.has(w) && !map.has(w)) {
        map.set(w, lang);
      }
    }
  }
  return map;
})();

const NON_LATIN_SCRIPT_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Cyrillic}\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Devanagari}\p{Script=Thai}]/gu;
const GREEK_WORD_RE = /\p{Script=Greek}{3,}/u;
const FOREIGN_DIACRITIC_RE = /[äöåæøüßàâéèêëîïôùûüçñáíóúãõşğışłńśźżćęą]/i;

function normalizeWord(word: string): string {
  return word.toLowerCase().replace(/’/g, "'");
}

function isDanishOrCadCompound(word: string): boolean {
  // Danish (and German-style) workshop compounds: FLANGEPLADE = FLANGE + PLADE, optionally joined by -s- or -e-.
  // Only Danish + CAD stems participate so missing English spaces ("WITHTHE") are never accepted.
  if (word.length < 7) return false;
  for (let i = 3; i <= word.length - 4; i++) {
    const head = word.slice(0, i);
    const tail = word.slice(i);
    const tailKnown = DANISH_WORD_SET.has(tail) || CAD_WORD_SET.has(tail);
    if (!tailKnown) continue;
    const headDirect = DANISH_WORD_SET.has(head) || CAD_WORD_SET.has(head);
    const headJoined =
      /[se]$/.test(head) &&
      (DANISH_WORD_SET.has(head.slice(0, -1)) || CAD_WORD_SET.has(head.slice(0, -1)));
    if (headDirect || headJoined) return true;
  }
  return false;
}

function isEnglishOrCadKnown(
  word: string,
  englishDict: EnglishSpellDictionary | null,
  customSet: ReadonlySet<string>,
): boolean {
  if (englishDict?.words.has(word)) return true;
  if (BUILTIN_ENGLISH_AND_CAD.has(word)) return true;
  if (getCadCommandSet().has(word)) return true;
  if (CAD_ABBREV_SET.has(word)) return true;
  if (customSet.has(word)) return true;
  // Possessive 's (e.g. "manufacturer's", "owner's")
  if (word.length > 3 && word.endsWith("'s")) {
    const stem = word.slice(0, -2);
    if (englishDict?.words.has(stem) || BUILTIN_ENGLISH_AND_CAD.has(stem) || customSet.has(stem)) {
      return true;
    }
  }
  return false;
}

function isKnownWord(
  word: string,
  englishDict: EnglishSpellDictionary | null,
  customSet: ReadonlySet<string>,
): boolean {
  if (isEnglishOrCadKnown(word, englishDict, customSet)) return true;
  if (DANISH_WORD_SET.has(word)) return true;
  if (isDanishOrCadCompound(word)) return true;
  return false;
}

/**
 * Extract checkable word tokens from a line of unformatted drawing text.
 * Skips alphanumeric/hyphenated/underscored codes, part numbers & measurements containing digits
 * (e.g. "PN-4021A", "DW-2026-01", "SKF-6205", "6061-T6", "M8x20", "25mm", "R420", "Ra3.2", "H7", "P-1")
 * while splitting pure-letter hyphenated compounds ("powder-coated", "weldding-note") into individual words.
 */
function extractCheckableWords(line: string): string[] {
  const words: string[] = [];
  const chunks = line.matchAll(/[\p{L}\p{N}_'-]+/gu);
  for (const [chunk] of chunks) {
    // Any token containing a digit or underscore is a part number, measurement, thread code or identifier.
    if (/\d|_/.test(chunk)) continue;
    for (const part of chunk.split('-')) {
      const cleaned = part.replace(/^['’]+|['’]+$/g, '');
      if (!cleaned || cleaned.length < 2) continue;
      if (/^[\p{L}]+(?:['’][\p{L}]+)*$/u.test(cleaned)) {
        words.push(cleaned);
      }
    }
  }
  return words;
}

/**
 * Detect whether a drawing text block is written in an unsupported (non-English) language.
 * Returns a language hint tag (e.g. 'sv', 'nl', 'de', 'fr', 'da', 'non-latin', 'other') when non-English,
 * or `null` when the text should be spell-checked as English / technical notation.
 */
function detectUnsupportedLanguage(
  unformattedText: string,
  englishDict: EnglishSpellDictionary | null,
  customSet: ReadonlySet<string>,
): string | null {
  const nonLatinMatches = unformattedText.match(NON_LATIN_SCRIPT_RE);
  if ((nonLatinMatches && nonLatinMatches.length >= 2) || GREEK_WORD_RE.test(unformattedText)) {
    return 'non-latin';
  }

  const allWords: string[] = [];
  for (const line of unformattedText.split(/\r?\n|\\P/)) {
    for (const w of extractCheckableWords(line)) {
      allWords.push(w);
    }
  }
  if (allWords.length === 0) return null;

  let proseTotal = 0;
  let englishHits = 0;
  let foreignHits = 0;
  let diacriticHits = 0;
  let unknownProse: string[] = [];
  const langVotes = new Map<string, number>();

  for (const raw of allWords) {
    const w = normalizeWord(raw);
    if (getCadCommandSet().has(w) || CAD_ABBREV_SET.has(w) || customSet.has(w)) continue;
    proseTotal++;

    const inEnglish =
      Boolean(englishDict?.words.has(w)) ||
      ENGLISH_CORE_SET.has(w) ||
      CONTRACTION_SET.has(w) ||
      CAD_WORD_SET.has(w);

    const foreignLang = FOREIGN_LANGUAGE_WORDS.get(w);
    const hasForeignDiacritic = FOREIGN_DIACRITIC_RE.test(w) && !inEnglish;

    if (foreignLang && !inEnglish) {
      foreignHits++;
      langVotes.set(foreignLang, (langVotes.get(foreignLang) ?? 0) + 1);
    } else if (hasForeignDiacritic) {
      diacriticHits++;
      foreignHits++;
    }

    if (inEnglish) {
      englishHits++;
    } else {
      unknownProse.push(w);
    }
  }

  if (proseTotal === 0) return null;

  const topLang = () => {
    let best = 'other';
    let bestCount = 0;
    for (const [lang, count] of langVotes) {
      if (count > bestCount) {
        best = lang;
        bestCount = count;
      }
    }
    return best;
  };

  // Clear non-English sentence: 2+ foreign stopwords/diacritics and English is a minority.
  if (foreignHits >= 2 && englishHits < proseTotal * 0.6) {
    return topLang();
  }

  // Short non-English phrase (e.g. "Skarpa kanter", "Scherpe randen", "Scharfe Kanten"):
  // at least 2 words, at least 1 unmistakable foreign word/diacritic, 0 English words,
  // and not simply English typos (edit-1).
  if (proseTotal >= 2 && foreignHits >= 1 && englishHits === 0) {
    const edit1EnglishCount = unknownProse.filter(
      (u) => findEdit1Candidates(u, englishDict, customSet).size > 0,
    ).length;
    if (edit1EnglishCount < proseTotal) {
      return topLang();
    }
  }

  // Fallback for languages not in our stopword list (e.g. Finnish, Hungarian, Czech, Romanian):
  // 4+ prose words where almost none are English and most are not 1-edit English typos.
  if (proseTotal >= 4 && englishHits / proseTotal <= 0.3 && unknownProse.length / proseTotal >= 0.65) {
    const edit1EnglishCount = unknownProse.filter(
      (u) => findEdit1Candidates(u, englishDict, customSet).size > 0,
    ).length;
    if (diacriticHits >= 1 || edit1EnglishCount / unknownProse.length < 0.45) {
      return topLang();
    }
  }

  return null;
}

function editDistance(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 2) return Infinity;
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  let beforePrevious: number[] = [];
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + Number(a[i - 1] !== b[j - 1]));
      // Swapped neighbours ("egdes" → "edges") count as one edit (Damerau).
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        current[j] = Math.min(current[j], (beforePrevious[j - 2] ?? Infinity) + 1);
      }
      best = Math.min(best, current[j]);
    }
    if (best > 2) return Infinity;
    beforePrevious = previous;
    previous = current;
  }
  return previous[b.length];
}

const ASCII_ALPHABET = 'abcdefghijklmnopqrstuvwxyz';

/** Fast O(L * 26) Damerau-Levenshtein distance-1 candidate lookup against loaded English + CAD + custom sets. */
function findEdit1Candidates(
  word: string,
  englishDict: EnglishSpellDictionary | null,
  customSet: ReadonlySet<string>,
): Set<string> {
  const hits = new Set<string>();
  const hasWord = (c: string) =>
    Boolean(englishDict?.words.has(c)) || BUILTIN_ENGLISH_AND_CAD.has(c) || customSet.has(c);

  const len = word.length;
  // Deletes
  for (let i = 0; i < len; i++) {
    const c = word.slice(0, i) + word.slice(i + 1);
    if (c.length >= 2 && hasWord(c)) hits.add(c);
  }
  // Adjacent transpositions
  for (let i = 0; i < len - 1; i++) {
    if (word[i] === word[i + 1]) continue;
    const c = word.slice(0, i) + word[i + 1] + word[i] + word.slice(i + 2);
    if (hasWord(c)) hits.add(c);
  }
  // Single-character replacements
  for (let i = 0; i < len; i++) {
    const pre = word.slice(0, i);
    const suf = word.slice(i + 1);
    for (let k = 0; k < 26; k++) {
      const ch = ASCII_ALPHABET[k];
      if (ch === word[i]) continue;
      const c = pre + ch + suf;
      if (hasWord(c)) hits.add(c);
    }
  }
  // Single-character insertions
  for (let i = 0; i <= len; i++) {
    const pre = word.slice(0, i);
    const suf = word.slice(i);
    for (let k = 0; k < 26; k++) {
      const c = pre + ASCII_ALPHABET[k] + suf;
      if (hasWord(c)) hits.add(c);
    }
  }
  return hits;
}

function commonPrefixLen(a: string, b: string): number {
  const n = Math.min(a.length, b.length);
  let i = 0;
  while (i < n && a.charCodeAt(i) === b.charCodeAt(i)) i++;
  return i;
}

function commonSuffixLen(a: string, b: string): number {
  const n = Math.min(a.length, b.length);
  let i = 0;
  while (i < n && a.charCodeAt(a.length - 1 - i) === b.charCodeAt(b.length - 1 - i)) i++;
  return i;
}

/** True when `candidate` fixes an accidental doubled/tripled letter or missing vowel in `typo`. */
function isNaturalTypoFix(typo: string, candidate: string): boolean {
  // Dropped vowel (e.g. "coolng" -> "cooling", "mountng" -> "mounting", "checkd" -> "checked")
  if (candidate.length === typo.length + 1) {
    let ti = 0;
    let ci = 0;
    let inserted = '';
    while (ti < typo.length && ci < candidate.length) {
      if (typo[ti] === candidate[ci]) {
        ti++;
        ci++;
      } else if (!inserted) {
        inserted = candidate[ci];
        ci++;
      } else {
        return false;
      }
    }
    if (!inserted && ci < candidate.length) inserted = candidate[ci];
    if (/[aeiouy]/.test(inserted)) return true;
  }
  // Extra repeated letter (e.g. "weldding" -> "welding", "brusheed" -> "brushed")
  if (typo.length === candidate.length + 1) {
    let ti = 0;
    let ci = 0;
    while (ti < typo.length && ci < candidate.length) {
      if (typo[ti] === candidate[ci]) {
        ti++;
        ci++;
      } else {
        const extra = typo[ti];
        return (ti > 0 && typo[ti - 1] === extra) || (ti + 1 < typo.length && typo[ti + 1] === extra);
      }
    }
    const last = typo[typo.length - 1];
    return typo.length >= 2 && typo[typo.length - 2] === last;
  }
  return false;
}

function findSuggestions(
  normalized: string,
  englishDict: EnglishSpellDictionary | null,
  customSet: ReadonlySet<string>,
): string[] {
  const scored: Array<{ candidate: string; distance: number }> = [];
  const seen = new Set<string>();

  // 1. Exact Damerau distance-1 candidates (blazing fast)
  const d1 = findEdit1Candidates(normalized, englishDict, customSet);
  for (const candidate of d1) {
    seen.add(candidate);
    scored.push({ candidate, distance: 1 });
  }

  // 2. Only search distance-2 when NO distance-1 match exists, and only for words >= 5 chars
  //    so clean typos are never padded with unrelated distance-2 noise.
  if (scored.length === 0 && normalized.length >= 5) {
    const mask = wordLetterMask(normalized);
    const minLen = Math.max(3, normalized.length - 2);
    const maxLen = normalized.length + 2;

    const acceptD2 = (candidate: string) => {
      if (seen.has(candidate)) return;
      const distance = editDistance(normalized, candidate);
      if (distance > 2) return;
      // Reject distant matches where edits exceed 40% of the longer word (prevents random noise).
      if (distance / Math.max(normalized.length, candidate.length) > 0.4) return;
      seen.add(candidate);
      scored.push({ candidate, distance });
    };

    if (englishDict) {
      for (let len = minLen; len <= maxLen; len++) {
        const bucket = englishDict.byLength.get(len);
        if (!bucket) continue;
        const { words, masks } = bucket;
        for (let i = 0; i < words.length; i++) {
          if (popcount32(mask ^ masks[i]) > 4) continue;
          acceptD2(words[i]);
        }
      }
    }

    for (let i = 0; i < CAD_AND_CORE_INDEX.length; i++) {
      const item = CAD_AND_CORE_INDEX[i];
      if (item.word.length < minLen || item.word.length > maxLen) continue;
      if (popcount32(mask ^ item.mask) > 4) continue;
      acceptD2(item.word);
    }

    for (const candidate of customSet) {
      if (candidate.length < minLen || candidate.length > maxLen) continue;
      acceptD2(candidate);
    }
  }

  const maxResults = d1.size > 0 ? 5 : 4;
  return scored
    .sort((a, b) =>
      a.distance - b.distance ||
      Number(b.candidate[0] === normalized[0]) - Number(a.candidate[0] === normalized[0]) ||
      Number(b.candidate[b.candidate.length - 1] === normalized[normalized.length - 1]) -
        Number(a.candidate[a.candidate.length - 1] === normalized[normalized.length - 1]) ||
      Number(isNaturalTypoFix(normalized, b.candidate)) - Number(isNaturalTypoFix(normalized, a.candidate)) ||
      Number(BUILTIN_ENGLISH_AND_CAD.has(b.candidate)) - Number(BUILTIN_ENGLISH_AND_CAD.has(a.candidate)) ||
      (commonPrefixLen(normalized, b.candidate) + commonSuffixLen(normalized, b.candidate)) -
        (commonPrefixLen(normalized, a.candidate) + commonSuffixLen(normalized, a.candidate)) ||
      Math.abs(a.candidate.length - normalized.length) - Math.abs(b.candidate.length - normalized.length) ||
      a.candidate.localeCompare(b.candidate),
    )
    .slice(0, maxResults)
    .map(({ candidate }) => candidate);
}

function applyWordCase(suggestion: string, original: string): string {
  if (original === original.toUpperCase()) return suggestion.toUpperCase();
  if (original[0] === original[0].toUpperCase() && original.slice(1) === original.slice(1).toLowerCase()) {
    return suggestion[0].toUpperCase() + suggestion.slice(1);
  }
  return suggestion;
}

function textForSpelling(entity: CadEntity): string[] {
  switch (entity.type) {
    case 'text':
    case 'mtext':
    case 'arctext':
    case 'leader':
      return [entity.text];
    case 'dimension':
      return [entity.textOverride ?? '', entity.inspection?.label ?? ''];
    case 'insert':
      return Object.values(entity.attributes ?? {});
    default:
      return [];
  }
}

export function spellCheckDocumentReport(
  doc: CadDocument,
  customWords: readonly string[] = [],
  englishDict: EnglishSpellDictionary | null = getLoadedEnglishSpellDictionary(),
): SpellCheckReport {
  const customSet = new Set<string>();
  for (const input of customWords) {
    const word = normalizeWord(input.trim());
    if (word) customSet.add(word);
  }
  const issues: SpellIssue[] = [];
  const suggestions = new Map<string, string[]>();
  const skippedLangs = new Set<string>();
  let skippedNonEnglishCount = 0;
  let checkedTextCount = 0;
  let lockedIssueCount = 0;

  for (const entity of doc.entities) {
    // Field text (file name, date …) is generated, not typed: never flag it.
    if ((entity.type === 'text' || entity.type === 'mtext') && entity.fieldExpr) continue;
    const rawTexts = textForSpelling(entity);
    if (rawTexts.length === 0) continue;

    const locked = isEntityLocked(entity, doc);
    let entityHadText = false;
    let entitySkippedLang: string | null = null;
    let entityCheckedAny = false;

    for (const text of rawTexts) {
      if (!text.trim()) continue;
      entityHadText = true;
      const unformatted = text.replace(/%<[\s\S]*?>%|\\[ACcFfHhQqTtWw][^;]*;|%%[cdop]|\\[LlOoKk~{}]/gi, ' ');
      const unsupportedLang = detectUnsupportedLanguage(unformatted, englishDict, customSet);
      if (unsupportedLang) {
        entitySkippedLang = unsupportedLang;
        skippedLangs.add(unsupportedLang);
        continue;
      }
      entityCheckedAny = true;
      for (const context of unformatted.split(/\r?\n|\\P/)) {
        for (const word of extractCheckableWords(context)) {
          const normalized = normalizeWord(word);
          if (normalized.length < 2) continue;
          if (isKnownWord(normalized, englishDict, customSet)) continue;
          let matches = suggestions.get(normalized);
          if (!matches) {
            matches = findSuggestions(normalized, englishDict, customSet);
            suggestions.set(normalized, matches);
          }
          if (locked) lockedIssueCount++;
          issues.push({
            entityId: entity.id,
            word,
            context,
            suggestions: matches.map((candidate) => applyWordCase(candidate, word)),
            ...(locked ? { locked: true } : {}),
          });
        }
      }
    }

    if (entityHadText) {
      if (entityCheckedAny) checkedTextCount++;
      else if (entitySkippedLang) skippedNonEnglishCount++;
    }
  }

  return {
    issues,
    skippedNonEnglishCount,
    skippedLanguages: [...skippedLangs],
    checkedTextCount,
    lockedIssueCount,
  };
}

export function spellCheckDocument(
  doc: CadDocument,
  customWords: readonly string[] = [],
  englishDict: EnglishSpellDictionary | null = getLoadedEnglishSpellDictionary(),
): SpellIssue[] {
  return spellCheckDocumentReport(doc, customWords, englishDict).issues;
}

/**
 * Replace every occurrence of a flagged word across its target entities while preserving
 * MTEXT formatting codes, word casing, and locked-layer read-only protection.
 */
export function applySpellWordReplacement(
  doc: CadDocument,
  group: readonly SpellIssue[],
  rawFixed: string,
): SpellReplaceResult {
  const fixed = rawFixed.trim();
  if (!fixed) {
    return { doc, changedIds: [], skippedLockedIds: [], lockedLayers: [] };
  }
  const targetIds = new Set(group.map((issue) => issue.entityId));
  const split = splitLocked(doc, targetIds);
  const editableIds = new Set(split.editable.map((e) => e.id));
  const skippedLockedIds = split.locked.map((e) => e.id);
  if (editableIds.size === 0) {
    return {
      doc,
      changedIds: [],
      skippedLockedIds,
      lockedLayers: split.layers,
    };
  }

  const keys = new Set(group.map((issue) => normalizeWord(issue.word)));
  const applyCase = (word: string): string => {
    // Preserve exact user casing when the replacement contains digits, hyphens, spaces or mixed internal capitals (e.g. "iPhone", "Ra3.2"),
    // while adapting uniform-case suggestions ("EDGES", "edges", "Edges") to each occurrence's own casing.
    const isMixedInternalCase = /[a-z]/.test(fixed) && /[A-Z]/.test(fixed.slice(1));
    if (/[\d\s_-]/.test(fixed) || isMixedInternalCase) return fixed;
    if (word === word.toUpperCase()) return fixed.toUpperCase();
    if (word === word.toLowerCase()) return fixed.toLowerCase();
    if (word[0] === word[0].toUpperCase() && word.slice(1) === word.slice(1).toLowerCase()) {
      return fixed[0].toUpperCase() + fixed.slice(1).toLowerCase();
    }
    return fixed;
  };

  const replaceInString = (value: string): string =>
    value.replace(
      /%<[\s\S]*?>%|\\[ACcFfHhQqTtWw][^;]*;|%%[cdop]|\\[LlOoKk~{}]|\\P|[\p{L}\p{N}_'-]+/gu,
      (token) => {
        if (token.startsWith('%<') || token.startsWith('\\') || token.startsWith('%%')) return token;
        if (/\d|_/.test(token)) return token;
        return token
          .split('-')
          .map((part) => {
            const lead = /^['’]+/.exec(part)?.[0] ?? '';
            const trail = /['’]+$/.exec(part)?.[0] ?? '';
            const core = part.slice(lead.length, part.length - trail.length);
            if (!core || !keys.has(normalizeWord(core))) return part;
            return `${lead}${applyCase(core)}${trail}`;
          })
          .join('-');
      },
    );

  const changedIds: string[] = [];
  const nextEntities = doc.entities.map((e) => {
    if (!editableIds.has(e.id)) return e;
    if (e.type === 'text' || e.type === 'mtext' || e.type === 'leader' || e.type === 'arctext') {
      const nextText = replaceInString(e.text);
      if (nextText === e.text) return e;
      changedIds.push(e.id);
      return { ...e, text: nextText };
    }
    if (e.type === 'dimension') {
      const nextOverride = e.textOverride ? replaceInString(e.textOverride) : e.textOverride;
      const nextLabel = e.inspection?.label ? replaceInString(e.inspection.label) : e.inspection?.label;
      if (nextOverride === e.textOverride && nextLabel === e.inspection?.label) return e;
      changedIds.push(e.id);
      return {
        ...e,
        ...(e.textOverride !== undefined ? { textOverride: nextOverride } : {}),
        ...(e.inspection?.label !== undefined ? { inspection: { ...e.inspection, label: nextLabel! } } : {}),
      };
    }
    if (e.type === 'insert' && e.attributes) {
      let attrChanged = false;
      const nextAttrs: Record<string, string> = {};
      for (const [k, v] of Object.entries(e.attributes)) {
        const nv = replaceInString(v);
        if (nv !== v) attrChanged = true;
        nextAttrs[k] = nv;
      }
      if (!attrChanged) return e;
      changedIds.push(e.id);
      return { ...e, attributes: nextAttrs };
    }
    return e;
  });

  return {
    doc: changedIds.length > 0 ? { ...doc, entities: nextEntities } : doc,
    changedIds,
    skippedLockedIds,
    lockedLayers: split.layers,
  };
}
