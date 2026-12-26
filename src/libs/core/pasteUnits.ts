import type {
  BlockDefinition,
  CadDocument,
  CadEntity,
  CadUnit,
  DimStyle,
  DimensionEntity,
  DrawingSettings,
  HatchEntity,
  InsertClipFilter,
  InsertEntity,
  TextStyle,
} from './types';
import { scaleEntity } from './entityOps';
import { tableNameKey } from './tableNames';

// kopi-enheder-01: objects copied from one drawing keep their real size when they are pasted into a drawing
// with other units. A drawing whose units were not declared (or not representable) is never converted.

const UNIT_TO_MM: Record<CadUnit, number> = { mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8 };
const UNIT_NAMES: Record<CadUnit, string> = { mm: 'millimeters', cm: 'centimeters', m: 'meters', in: 'inches', ft: 'feet' };

/** The units a copy remembers about the drawing it came from. */
export interface ClipboardUnits {
  units: CadUnit;
  /** False when the drawing's units were assumed on import or could not be represented. */
  declared: boolean;
  /** The tab the objects were copied from: pasting back there never converts or reports anything. */
  sourceKey?: string;
}

/** The units of a drawing as a copy remembers them. */
export function clipboardUnitsOf(settings: DrawingSettings, sourceKey?: string): ClipboardUnits {
  return {
    units: settings.units,
    declared: !settings.importUnitsNote && !settings.unsupportedSourceUnits,
    ...(sourceKey !== undefined ? { sourceKey } : {}),
  };
}

export type PasteUnitsPlan =
  | { kind: 'same'; factor: 1 }
  | { kind: 'undeclared'; factor: 1; side: 'source' | 'target'; line: string }
  | { kind: 'scaled'; factor: number; line: string };

/** Shown factor: "25.4" for a larger result, "1/25.4" for a smaller one (6 significant digits). */
export function formatUnitFactor(fromUnit: CadUnit, toUnit: CadUnit): string {
  const short = (v: number) => String(Number(v.toPrecision(6)));
  const up = UNIT_TO_MM[fromUnit] / UNIT_TO_MM[toUnit];
  if (up >= 1) return short(up);
  const down = UNIT_TO_MM[toUnit] / UNIT_TO_MM[fromUnit];
  // 1/25.4 reads better than 0.0393701; 0.3048 reads better than 1/3.28084.
  return Math.abs(Number(down.toPrecision(6)) - down) <= 1e-9 * down ? `1/${short(down)}` : short(up);
}

/**
 * Whether, and by how much, objects from `source` must be scaled when pasted (or attached, `cmd` XATTACH) into a
 * drawing with `target` settings. The history line is English; appHistoryText translates it when shown.
 */
export function planPasteUnits(
  source: ClipboardUnits | undefined,
  target: DrawingSettings,
  targetKey?: string,
  cmd: 'PASTE' | 'XATTACH' = 'PASTE',
): PasteUnitsPlan {
  if (!source) return { kind: 'same', factor: 1 };
  if (source.sourceKey !== undefined && source.sourceKey === targetKey) return { kind: 'same', factor: 1 };
  const targetUnits = clipboardUnitsOf(target);
  if (!source.declared || !targetUnits.declared) {
    const side = !source.declared ? 'source' : 'target';
    return {
      kind: 'undeclared',
      factor: 1,
      side,
      line: side === 'source'
        ? `${cmd}: Not scaled: the ${cmd === 'PASTE' ? 'copied' : 'attached'} drawing does not declare its units.`
        : `${cmd}: Not scaled: this drawing does not declare its units.`,
    };
  }
  if (source.units === targetUnits.units) return { kind: 'same', factor: 1 };
  const factor = UNIT_TO_MM[source.units] / UNIT_TO_MM[targetUnits.units];
  return {
    kind: 'scaled',
    factor,
    line: `${cmd}: Scaled ${formatUnitFactor(source.units, targetUnits.units)}: ${UNIT_NAMES[source.units]} to ${UNIT_NAMES[targetUnits.units]}.`,
  };
}

const scaleP = (p: { x: number; y: number }, f: number) => ({ x: p.x * f, y: p.y * f });
/** 1/25.4 × 25.4 gives 0.9999999999999999: a scale that close to a short decimal is that decimal. */
const tidyScale = (v: number) => {
  const short = Number(v.toPrecision(10));
  return Math.abs(short - v) <= 1e-12 * Math.abs(v) ? short : v;
};

/** Scale the translation column of a 3×4 affine matrix by `f` (conjugation `S · M · S⁻¹` for uniform unit scaling). */
function scale3x4Translation(m: readonly number[], f: number): number[] {
  const out = m.slice();
  if (out.length >= 12) {
    out[3] *= f;
    out[7] *= f;
    out[11] *= f;
  }
  return out;
}

/**
 * Scale a saved SPATIAL_FILTER (`clipFilter`) by `f` for a unit change (keeping the same clip when XCLIP is turned
 * back on or saved to DXF/DWG, also for inverted clips, front/back planes and turned-UCS transforms).
 */
function scaleClipFilter(cf: InsertClipFilter, f: number): InsertClipFilter {
  return {
    ...cf,
    points: cf.points.map((p) => scaleP(p, f)),
    inverse: scale3x4Translation(cf.inverse, f),
    transform: scale3x4Translation(cf.transform, f),
    ...(cf.origin ? { origin: { x: cf.origin.x * f, y: cf.origin.y * f, z: cf.origin.z * f } } : {}),
    ...(cf.normal ? { normal: { ...cf.normal } } : {}),
    ...(cf.front !== undefined ? { front: cf.front * f } : {}),
    ...(cf.back !== undefined ? { back: cf.back * f } : {}),
    ...(cf.inverted ? { inverted: cf.inverted.map((p) => scaleP(p, f)) } : {}),
  };
}

/** Scale unit-dependent base-entity metadata (arrays, CAM kerf/dogbone, nest sheetBox, cut list thickness, importedZ). */
export function scaleBaseUnitMeta<T extends CadEntity>(e: T, f: number): T {
  const absF = Math.abs(f);
  if (e.arrayMeta) {
    const am = e.arrayMeta;
    e.arrayMeta = {
      ...am,
      ...(am.rowSpacing !== undefined ? { rowSpacing: am.rowSpacing * absF } : {}),
      ...(am.colSpacing !== undefined ? { colSpacing: am.colSpacing * absF } : {}),
      ...(am.center ? { center: scaleP(am.center, f) } : {}),
      ...(am.pathSpacing !== undefined ? { pathSpacing: am.pathSpacing * absF } : {}),
    };
  }
  if (e.camKerf) {
    e.camKerf = { ...e.camKerf, width: e.camKerf.width * absF };
  }
  // Other entities have already passed through scaleEntity.
  if (e.type === 'insert' && e.camDogbone) {
    e.camDogbone = { ...e.camDogbone, bitDiameter: e.camDogbone.bitDiameter * absF };
  }
  if (e.nestCopy?.sheetBox) {
    const sb = e.nestCopy.sheetBox;
    e.nestCopy = {
      ...e.nestCopy,
      sheetBox: { x: sb.x * f, y: sb.y * f, w: sb.w * absF, h: sb.h * absF },
    };
  }
  if (e.cutListMeta && (e.cutListMeta.thickness !== undefined || e.cutListMeta.kerf !== undefined)) {
    const m = e.cutListMeta;
    e.cutListMeta = {
      ...m,
      ...(m.thickness !== undefined ? { thickness: m.thickness * absF } : {}),
      ...(m.kerf !== undefined ? { kerf: m.kerf * absF } : {}),
    };
  }
  if (e.importedZ !== undefined) {
    e.importedZ = e.importedZ * absF;
  }
  return e;
}

/** Length fields of a dimension style or of one dimension's overrides. Ratios, precision and formats stay. */
export function scaleDimLengths<T extends Partial<DimStyle>>(s: T, f: number): T {
  const out: Partial<DimStyle> = { ...s };
  for (const k of ['textHeight', 'arrowSize', 'extOffset', 'extExtend', 'lineIncrement', 'tickExtend', 'multilineWrapWidth', 'roundOff', 'toleranceUpper', 'toleranceLower'] as const) {
    const v = out[k];
    if (typeof v === 'number') out[k] = v * f;
  }
  return out as T;
}

// indsaet-tommer-rest-01: the number in a dimension text is read in the unit its label names. Pasted into a drawing
// with other units, the label, the alternate factor and the values written in the shown unit follow, so the text
// states the real length in the receiving drawing's unit. The geometry, and so the real length, is never touched here.

/** The source and receiving units of a paste, and the copied dimension styles (to read what an override belongs to). */
export interface DimUnitContext {
  from: CadUnit;
  to: CadUnit;
  styles: readonly DimStyle[];
  /**
   * For a copy of block `name`: by how much its scale and the numbers of the definition it will use change. Missing:
   * the definition is converted with the objects (scale kept, definition numbers × the paste factor), as before.
   */
  blockFactor?: (name: string) => { scale: number; defs: number } | undefined;
}

const DRAWING_LENGTHS = ['textHeight', 'arrowSize', 'extOffset', 'extExtend', 'lineIncrement', 'tickExtend', 'multilineWrapWidth'] as const;
// Added to or rounding the shown number, so written in the shown unit.
const SHOWN_LENGTHS = ['roundOff', 'toleranceUpper', 'toleranceLower'] as const;
const UNIT_TOKEN = String.raw`(mm|cm|m|in|ft|"|')`;
const SUFFIX_RE = new RegExp(String.raw`^(\s*)${UNIT_TOKEN}(\s*)$`, 'i');
const AFTER_VALUE_RE = new RegExp(String.raw`(<>\s*)${UNIT_TOKEN}(?=\s|$)`, 'i');
const AFTER_ALT_RE = new RegExp(String.raw`(\[\]\s*)${UNIT_TOKEN}(?=\s|$)`, 'i');
const unitOfToken = (t: string): CadUnit => (t === '"' ? 'in' : t === "'" ? 'ft' : (t.toLowerCase() as CadUnit));

interface UnitLabel {
  unit: CadUnit;
  token: string;
  /** The same text with another unit token. */
  with: (token: string) => string;
}

function labelBy(text: string, re: RegExp): UnitLabel | null {
  const m = re.exec(text);
  if (!m) return null;
  const at = m.index + m[1].length;
  return { unit: unitOfToken(m[2]), token: m[2], with: (token) => text.slice(0, at) + token + text.slice(at + m[2].length) };
}

/** The unit named after the value: DIMPOST (`<> in`, or a plain suffix) wins over the unit suffix, as in the text. */
function primaryLabel(s: Partial<DimStyle>): { field: 'dimPost' | 'unitSuffix'; label: UnitLabel } | null {
  if (s.dimPost !== undefined) {
    const label = labelBy(s.dimPost, s.dimPost.includes('<>') ? AFTER_VALUE_RE : SUFFIX_RE);
    return label ? { field: 'dimPost', label } : null;
  }
  const label = s.unitSuffix ? labelBy(s.unitSuffix, SUFFIX_RE) : null;
  return label ? { field: 'unitSuffix', label } : null;
}

/** The unit named in the brackets: DIMAPOST (`[] mm`, `<> mm` or a suffix) wins over the alternate suffix. */
function altLabel(s: Partial<DimStyle>): { field: 'altPost' | 'altSuffix'; label: UnitLabel } | null {
  if (s.altPost !== undefined) {
    const post = s.altPost;
    const label = post.includes('[]') ? labelBy(post, AFTER_ALT_RE) : /^<>\s+\S/.test(post) ? labelBy(post, AFTER_VALUE_RE) : labelBy(post, SUFFIX_RE);
    return label ? { field: 'altPost', label } : null;
  }
  const label = s.altSuffix ? labelBy(s.altSuffix, SUFFIX_RE) : null;
  return label ? { field: 'altSuffix', label } : null;
}

const near = (a: number, b: number) => Math.abs(a - b) <= 1e-6 * Math.max(Math.abs(a), Math.abs(b));

/**
 * Convert a dimension style, or one dimension's overrides (`part`), from `from` to `to` drawing units. `whole` is
 * what `part` belongs to (the copied style with the overrides on top) and decides which unit the number is in:
 * - labelled with the source unit (or not labelled): the number becomes the receiving unit, and so does the label;
 * - labelled with another unit through DIMLFAC (an mm drawing showing inches): that unit stays, DIMLFAC follows;
 * - an alternate unit that would now repeat the main unit trades places with it (`4.000 in [101.6 mm]` becomes
 *   `101.6 mm [4.000 in]`), with the same digits as before.
 * Only fields `part` has are written, plus the ones a trade of places needs.
 */
export function convertDimStyleUnits<T extends Partial<DimStyle>>(part: T, whole: Partial<DimStyle>, from: CadUnit, to: CadUnit): T {
  const f = UNIT_TO_MM[from] / UNIT_TO_MM[to];
  if (from === to || !Number.isFinite(f) || f <= 0) return part;
  const out: Partial<DimStyle> = { ...part };
  const has = (k: keyof DimStyle) => part[k] !== undefined;
  // A style is converted whole; an override only where it says something of its own.
  const isStyle = (part as Partial<DimStyle>) === whole;
  for (const k of DRAWING_LENGTHS) if (typeof part[k] === 'number') out[k] = part[k]! * f;

  const main = primaryLabel(whole);
  const lfac = whole.linearFactor ?? 1;
  // DIMLFAC that turns the source unit into the labelled one: the label is the shown unit.
  const viaFactor = Boolean(main && main.label.unit !== from && lfac > 0 && near(lfac, UNIT_TO_MM[from] / UNIT_TO_MM[main.label.unit]));
  const shownFrom: CadUnit = viaFactor ? main!.label.unit : from;
  const shownTo: CadUnit = viaFactor ? shownFrom : to;
  const g = UNIT_TO_MM[shownFrom] / UNIT_TO_MM[shownTo];
  for (const k of SHOWN_LENGTHS) if (typeof part[k] === 'number') out[k] = part[k]! * g;
  if (viaFactor && has('linearFactor')) {
    const next = lfac / f;
    out.linearFactor = near(next, 1) ? 1 : next;
  }
  if (!viaFactor && main && main.label.unit === from) {
    const own = primaryLabel(part);
    if (own) out[own.field] = own.label.with(to);
  }
  // Feet-and-inches formats read inches; any other unit is decimal.
  if (has('unitFormat') && (part.unitFormat === 3 || part.unitFormat === 4) && shownTo !== 'in' && shownTo !== 'ft') out.unitFormat = 2;

  const altOwn = isStyle ? Boolean(whole.altUnits || has('altScale')) : has('altScale') || has('altUnits');
  if (whole.altUnits || has('altScale')) {
    const alt = altLabel(whole);
    const trade = Boolean(whole.altUnits && alt && shownFrom !== shownTo && alt.label.unit === shownTo);
    if (trade) {
      if (altOwn) out.altScale = UNIT_TO_MM[shownTo] / UNIT_TO_MM[shownFrom];
      const ownMain = primaryLabel(part);
      const ownAlt = altLabel(part);
      if (ownMain && main) out[ownMain.field] = ownMain.label.with(alt!.label.token);
      if (ownAlt && main) out[ownAlt.field] = ownAlt.label.with(main.label.token);
      else if (ownAlt) out[ownAlt.field] = ownAlt.label.with(shownFrom);
      if (isStyle || has('precision') || has('altPrecision')) {
        const prec = whole.precision ?? 2;
        out.precision = whole.altPrecision ?? Math.max(prec, 2);
        out.altPrecision = prec;
      }
      if ((isStyle || has('unitFormat')) && (whole.unitFormat === 3 || whole.unitFormat === 4)) out.unitFormat = 2;
    } else if (altOwn) {
      out.altScale = (whole.altScale || 1 / 25.4) * (UNIT_TO_MM[shownTo] / UNIT_TO_MM[shownFrom]);
    }
  }
  return out as T;
}

function dimForUnits(dim: DimensionEntity, ctx: DimUnitContext): void {
  const key = dim.styleName?.toLowerCase();
  const style = key !== undefined ? ctx.styles.find((s) => s.name.toLowerCase() === key) : undefined;
  const ov = dim.styleOverrides;
  if (!ov) return;
  dim.styleOverrides = convertDimStyleUnits(ov, { ...style, ...ov }, ctx.from, ctx.to);
}

/**
 * Scale one object by `f` about the origin for a unit change. Inserts move but keep their scale, because the block
 * definitions they use are converted too (new ones) or already belong to the target drawing (existing names).
 * Entity ltscale is dimensionless. Paper dashes need no conversion, and planPasteLinetypes converts file patterns.
 */
export function scaleEntityForUnits(e: CadEntity, f: number, dims?: DimUnitContext): CadEntity {
  if (e.type === 'insert') {
    const ins: InsertEntity = { ...e, position: scaleP(e.position, f) };
    // A definition with its own unit is kept, or the drawing has its own of that name: the copy's scale makes up the
    // difference, and stretch values follow the definition's numbers.
    const bf = dims?.blockFactor?.(e.blockName);
    const defs = bf ? bf.defs : f;
    if (bf && bf.scale !== 1) {
      ins.scaleX = tidyScale(e.scaleX * bf.scale);
      ins.scaleY = tidyScale(e.scaleY * bf.scale);
    }
    if (e.dynamicValues) {
      ins.dynamicValues = {
        ...e.dynamicValues,
        ...(e.dynamicValues.stretchX !== undefined ? { stretchX: e.dynamicValues.stretchX * defs } : {}),
        ...(e.dynamicValues.stretchY !== undefined ? { stretchY: e.dynamicValues.stretchY * defs } : {}),
      };
    }
    if (e.attributeOverrides) {
      ins.attributeOverrides = Object.fromEntries(Object.entries(e.attributeOverrides).map(([k, ov]) => [k, {
        ...ov,
        ...(ov.position ? { position: scaleP(ov.position, f) } : {}),
        ...(ov.height !== undefined ? { height: ov.height * f } : {}),
      }]));
    }
    if (e.clipPolygon) ins.clipPolygon = e.clipPolygon.map((p) => scaleP(p, f));
    if (e.clipFilter) ins.clipFilter = scaleClipFilter(e.clipFilter, f);
    return scaleBaseUnitMeta(ins, f);
  }
  const out = scaleEntity(e, { x: 0, y: 0 }, f) as CadEntity;
  // Xref geometry stays in its source units. scaleEntity changes the insertion scale instead.
  if (out.type === 'xref') out.linetypeUnitFactor = (out.linetypeUnitFactor ?? 1) * f;
  if (out.type === 'dimension') {
    const dim = out as DimensionEntity;
    if (dims) dimForUnits(dim, dims);
    else if (dim.styleOverrides) dim.styleOverrides = scaleDimLengths(dim.styleOverrides, f);
  } else if (out.type === 'hatch') {
    const h = out as HatchEntity;
    if (h.gapTolerance !== undefined) h.gapTolerance *= Math.abs(f);
  }
  return scaleBaseUnitMeta(out, f);
}

/** Scale a block definition's geometry, base point, attribute definitions, pins and dynamic parameters. */
export function scaleBlockForUnits(blk: BlockDefinition, f: number, dims?: DimUnitContext): BlockDefinition {
  const absF = Math.abs(f);
  return {
    ...blk,
    basePoint: scaleP(blk.basePoint, f),
    entities: blk.entities.map((e) => scaleEntityForUnits(e, f, dims)),
    ...(blk.attDefs
      ? {
          attDefs: blk.attDefs.map((ad) => ({
            ...ad,
            position: scaleP(ad.position, f),
            height: ad.height * absF,
            ...(ad.width !== undefined ? { width: ad.width * absF } : {}),
          })),
        }
      : {}),
    ...(blk.attrParamLinks
      ? {
          attrParamLinks: blk.attrParamLinks.map((lnk) =>
            lnk.baseValue !== undefined && (lnk.prop === 'stretchX' || lnk.prop === 'stretchY')
              ? { ...lnk, baseValue: lnk.baseValue * f }
              : { ...lnk },
          ),
        }
      : {}),
    ...(blk.connectionPins ? { connectionPins: blk.connectionPins.map((pin) => ({ ...pin, position: scaleP(pin.position, f) })) } : {}),
    ...(blk.dynamicParams ? { dynamicParams: blk.dynamicParams.map((dp) => ({ ...dp, position: scaleP(dp.position, f) })) } : {}),
    ...(blk.wipeoutPadding !== undefined ? { wipeoutPadding: blk.wipeoutPadding * absF } : {}),
    ...(blk.wallCenterY !== undefined ? { wallCenterY: blk.wallCenterY * f } : {}),
  };
}

export interface UnitScalablePayload {
  /** The copied drawing's units: dimension labels follow only when they are known. */
  units?: ClipboardUnits;
  entities: CadEntity[];
  blocks: Record<string, BlockDefinition>;
  textStyles: NonNullable<CadDocument['textStyles']>;
  dimStyles: NonNullable<CadDocument['dimStyles']>;
}

/**
 * Convert copied objects, the block definitions they bring and their new text and dimension styles by `f`.
 * Styles and blocks whose names already exist in the target are kept from the target there (as before), so only
 * the ones that will be added are converted. `f === 1` returns the payload untouched (bit for bit).
 */
export function scalePayloadForUnits<P extends UnitScalablePayload>(
  payload: P,
  f: number,
  target?: Pick<CadDocument, 'blocks'>,
): P {
  if (f === 1 || !Number.isFinite(f) || f <= 0) return payload;
  const scaleTextStyle = (ts: TextStyle): TextStyle => (ts.height > 0 ? { ...ts, height: ts.height * f } : ts);
  // The receiving unit is the one the factor leads to from the copied drawing's unit.
  const from = payload.units?.units;
  const to = from ? (Object.keys(UNIT_TO_MM) as CadUnit[]).find((u) => near(UNIT_TO_MM[from] / UNIT_TO_MM[u], f)) : undefined;
  let dims: DimUnitContext | undefined;
  if (from && to && to !== from) {
    // A copy keeps its real size: scale × mm per definition number ÷ mm per drawing number stays the same. The
    // definition it uses afterwards is the drawing's own of that name, or the copied one (kept when it has its own
    // unit, else converted to the drawing's unit).
    const own = new Map(Object.entries(target?.blocks ?? {}).map(([n, b]) => [tableNameKey(n), b]));
    const mm = (u: CadUnit) => UNIT_TO_MM[u];
    const blockFactor = (name: string) => {
      const copied = payload.blocks[name];
      const there = own.get(tableNameKey(name));
      if (!there && !copied?.units) return undefined;
      const before = copied?.units ?? from;
      const after = there ? there.units ?? to : copied!.units!;
      const defs = mm(before) / mm(after);
      const scale = (mm(from) / mm(to)) / defs;
      return { scale: near(scale, 1) ? 1 : scale, defs };
    };
    dims = { from, to, styles: payload.dimStyles, blockFactor };
  }
  return {
    ...payload,
    entities: payload.entities.map((e) => scaleEntityForUnits(e, f, dims)),
    // A definition with its own unit keeps its numbers in that unit.
    blocks: Object.fromEntries(Object.entries(payload.blocks).map(([name, blk]) => [name, dims && blk.units ? blk : scaleBlockForUnits(blk, f, dims)])),
    textStyles: payload.textStyles.map(scaleTextStyle),
    dimStyles: payload.dimStyles.map((ds) => (dims ? convertDimStyleUnits(ds, ds, from!, to!) : scaleDimLengths(ds, f))),
  };
}
