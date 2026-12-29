import { ExactLoopArea, HatchPatternName, Point2D, PolylineVertex, type Projection2DMode } from '@geom/index';
import type { DimDecimalSeparator } from './dimDecimalSeparator';

export type LinetypeName =
  | 'BYLAYER'
  | 'CONTINUOUS'
  | 'DASHED'
  | 'DASHED2'
  | 'CENTER'
  | 'CENTER2'
  | 'HIDDEN'
  | 'PHANTOM'
  | 'DOT'
  | 'DASHDOT'
  | 'BORDER'
  | 'DIVIDE';

/** A DXF group as the file wrote it: code and text value. */
export type DxfRawPair = [number, string];

/** A text or shape style a complex linetype element points to (DXF group 340), as the file wrote its STYLE record. */
export interface LinetypeStyleRecord {
  /** The style name (empty for a shape file, STYLE 70 bit 1). */
  name: string;
  /** The record's groups after the name (70, 40, 41, 50, 71, 42, 3, 4 …). */
  pairs: DxfRawPair[];
}

/** See `DrawingSettings.linetypeDefinitions`. */
export interface LinetypeDefinition {
  /** The name as the file spelled it, when not upper case. */
  name?: string;
  /** LTYPE group 3. */
  description?: string;
  /**
   * The linetype has text or shapes (LTYPE group 74 not 0). Desk2D draws its dashes only. `pairs` (72, 73, 40 and
   * the elements 49/74/75/340/46/50/44/45/9) are the file's definition, written back as they are; a 340 value is
   * `@n`, the index in `styles`. Without `pairs` the reader could not keep it, and a save writes the built-in.
   */
  complex?: { pairs?: DxfRawPair[]; styles?: LinetypeStyleRecord[] };
}

export type EntityColor = 'BYLAYER' | 'BYBLOCK' | string;

export type CadUnit = 'mm' | 'cm' | 'm' | 'in' | 'ft';

export interface Layer {
  name: string;
  /** Optional stable DXF/AutoLISP table-record handle preserved across renames */
  handle?: string;
  color: string; // hex e.g. '#ffffff'
  /** Explicit AutoCAD Color Index, when set by the source file or by an operation. */
  colorAci?: number;
  /** Source true colour paired with the explicit ACI. A colour edit invalidates the pair. */
  sourceTrueColor?: string;
  linetype: Exclude<LinetypeName, 'BYLAYER'>;
  /** The file's own linetype name (upper case) when it differs from `linetype`; see `settings.linetypePatterns`. */
  linetypeName?: string;
  lineweight: number; // in mm e.g. 0.25
  /** The source DWG layer's lineweight was Default (shown as 0.25 mm). A DWG save keeps Default while it stays 0.25. */
  lineweightDefault?: true;
  visible: boolean;
  frozen: boolean;
  locked: boolean;
  printable: boolean;
  /** Layer transparency 0 (opaque) to 0.9 (90% transparent) */
  transparency?: number;
  description?: string;
  /** Optional named STB plot style for this layer (GAP-08) */
  plotStyleName?: string;
}

export interface LayerState {
  id: string;
  name: string;
  layers: Layer[];
  createdAt: string;
  /** Description read from a DXF/DWG layer state. */
  description?: string;
  /**
   * Which layer properties a restore sets, as in a DXF/DWG layer state (1 on, 2 frozen, 4 locked, 8 plot, 32 color,
   * 64 linetype, 128 lineweight, 256 plot style, 1024 transparency). Missing: all of them (a Desk2D layer state).
   */
  mask?: number;
}

/** Name and details of a group (GROUP). Its objects are the ones whose `groupId` is the key of this record. */
export interface GroupInfo {
  name: string;
  description?: string;
  /** False: picking one object of the group does not pick the whole group (DXF/DWG GROUP flag 71 = 0). */
  selectable?: boolean;
  /** An unnamed group (`*A1` in DXF/DWG). */
  unnamed?: boolean;
  /** Order of the objects in the group as read from a file, when it differs from the drawing order (object ids). */
  members?: string[];
}

export interface TextStyle {
  /** Portable CAD font reference captured on import. Never a path or a font download. */
  sourceFont?: { file: string; family?: string; signature: string };
  name: string;
  /** Optional stable DXF/AutoLISP table-record handle preserved across renames */
  handle?: string;
  fontFamily: 'sans' | 'mono' | 'serif';
  /** Optional single-line stroke font for CNC engraving / classic SHX/LFF rendering (FR-023) */
  strokeFont?: 'none' | 'simplex' | 'romans' | 'iso' | 'gothic';
  height: number; // 0 = variable
  widthFactor: number; // 1.0 default
  obliqueDeg: number; // 0 default
  bold: boolean;
  italic: boolean;
  annotative?: boolean;
}

export interface CustomPatLineDef {
  angleDeg: number;
  originX: number;
  originY: number;
  deltaX: number;
  deltaY: number;
  dashes: number[];
}

export interface CustomPatDefinition {
  name: string;
  description?: string;
  lines: CustomPatLineDef[];
}

export interface SectionStyle {
  id: string;
  name: string;
  strokeColor: string;
  lineweight: number;
  fillColor?: string;
  fillOpacity?: number;
  hatchPattern?: HatchPatternName;
  hatchScale?: number;
  hatchAngle?: number;
  description?: string;
}

export interface WirePinRef {
  kind?: never;
  insertId: string;
  pinId: string;
}

export interface WireRailRef {
  kind: 'rail';
  railKey: string;
  /** Fraction along the directed LINE, measured from p1. */
  t: number;
  pinId?: never;
  insertId?: never;
}

export type WireEndpoint = WirePinRef | WireRailRef;

export interface WireNet {
  id: string;
  wireNumber: string;
  entityId: string;
  /** A rail connection always stores its rail first, regardless of click order. */
  from: WireEndpoint;
  to: WirePinRef;
  signalName?: string;
  gauge?: string;
  /** TEXT entity that shows the wire number on the drawing (kept at the wire midpoint on reroute) */
  labelEntityId?: string;
  /**
   * True when the user typed the number (wire list or the label on the drawing), false when Desk2D gave it.
   * Missing in older drawings: then a number other than W001, W002 … counts as the user's own.
   */
  numberSetByUser?: boolean;
}

export interface DimStyle {
  name: string;
  textHeight: number;
  arrowSize: number;
  extOffset: number;
  extExtend: number;
  precision: number;
  unitSuffix: string;
  scale: number;
  tickStyle: 'arrow' | 'archtick' | 'dot';
  textColor: EntityColor;
  lineColor: EntityColor;
  /** Optional alternate unit multiplier (e.g. 1/25.4 for inches in [brackets]) */
  altUnits?: boolean;
  altScale?: number;
  altSuffix?: string;
  /** Explicit decimal places for alternate units ($DIMALTD / DXF 171: 0..8). */
  altPrecision?: number;
  /** Raw AutoCAD DIMAPOST template (DXF 4, e.g. `" in"`, `"approx [] in"`, or `""` to clear a style's suffix). */
  altPost?: string;
  /** Raw AutoCAD DIMPOST prefix/suffix template (DXF 3, e.g. `"CA. <> mm"`, `"mm"`, or `""` to clear a style's suffix). */
  dimPost?: string;
  /** Optional plus/minus tolerance display */
  toleranceMode?: 'none' | 'symmetrical' | 'deviation' | 'limits';
  toleranceUpper?: number;
  toleranceLower?: number;
  /** Explicit decimal places for tolerance/limit values ($DIMTDEC / DXF 272: 0..8). */
  tolerancePrecision?: number;
  /** Angular unit format ($DIMAUNIT / DXF 275: 0=decimal deg, 1=DMS, 2=gradians, 3=radians). */
  angularUnitFormat?: 0 | 1 | 2 | 3;
  /** Angular precision ($DIMADEC / DXF 179: -1=follow DIMDEC, 0..8). */
  angularPrecision?: number;
  /** Angular zero suppression bitmask ($DIMAZIN / DXF 79: 1=leading, 2=trailing). */
  angularZeroSuppression?: number;
  /**
   * Spacing between stacked baseline dimensions ($DIMDLI / DIMSTYLE group 43), before DIMSCALE. Missing in older
   * drawings: DIMBASELINE then uses a spacing at which text and arrows clear the next dimension.
   */
  lineIncrement?: number;
  /** Linear measurement scale factor ($DIMLFAC / DXF 144, e.g. 2 for 1:2 scaled details) */
  linearFactor?: number;
  /** Measurement rounding increment ($DIMRND / DXF 45, 0 = none) */
  roundOff?: number;
  /** Linear unit format ($DIMLUNIT / DXF 277: 2=Decimal, 3=Engineering, 4=Architectural, 5=Fractional) */
  unitFormat?: number;
  /** DIMFRAC (276). Stacked and diagonal values survive the inline preview. */
  fractionFormat?: 0 | 1 | 2;
  /** Zero suppression bitmask ($DIMZIN / DXF 78: 4=leading, 8=trailing) */
  zeroSuppression?: number;
  /** Decimal separator in the dimension text ($DIMDSEP / DXF 278: 44=',', 46='.'). Missing = '.'. */
  decimalSeparator?: DimDecimalSeparator;
  /** Architectural tick mark extension beyond extension line (FR-024) */
  tickExtend?: number;
  /** Auto-wrap width for multiline dimension text (0 = single line) (FR-024) */
  multilineWrapWidth?: number;
  annotative?: boolean;
  /**
   * What happens when the value is moved away from its place (DIMTMOVE / DIMSTYLE group 279): 0 = the dimension line
   * moves with it (missing), 1 = a leader is drawn to it, 2 = it moves freely without a line.
   */
  textMove?: 0 | 1 | 2;
  /**
   * What moves out when value and arrows do not fit between the extension lines (DIMATFIT / group 289): 0 = both,
   * 1 = the arrows first, 2 = the value first, 3 = whichever fits best (missing).
   */
  fit?: 0 | 1 | 2 | 3;
  /** Keep the value between the extension lines, also when it does not fit (DIMTIX / group 174). Missing = no. */
  textInside?: boolean;
  /** Draw the dimension line between the extension lines also when the arrows are outside (DIMTOFL / group 172). Missing = yes. */
  lineInside?: boolean;
  /**
   * First / second extension line off (DIMSE1 / DIMSE2, groups 75 / 76). Missing = drawn. Desk2D uses them for the
   * extension arc of a radius or diameter (first arrow / second arrow) and writes them back unchanged.
   */
  suppressExt1?: boolean;
  suppressExt2?: boolean;
}

/** DimStyle fields a single dimension may override (`ACAD`/`DSTYLE` XDATA). */
export type DimStyleOverrides = Partial<
  Pick<
    DimStyle,
    | 'textHeight'
    | 'arrowSize'
    | 'extOffset'
    | 'extExtend'
    | 'precision'
    | 'linearFactor'
    | 'roundOff'
    | 'unitFormat'
    | 'fractionFormat'
    | 'zeroSuppression'
    | 'textMove'
    | 'fit'
    | 'textInside'
    | 'lineInside'
    | 'suppressExt1'
    | 'suppressExt2'
    | 'decimalSeparator'
    | 'toleranceMode'
    | 'toleranceUpper'
    | 'toleranceLower'
    | 'tolerancePrecision'
    | 'altUnits'
    | 'altScale'
    | 'altPrecision'
    | 'altPost'
    | 'dimPost'
    | 'angularUnitFormat'
    | 'angularPrecision'
    | 'angularZeroSuppression'
  >
>;

export interface OsnapModes {
  endpoint: boolean;
  midpoint: boolean;
  center: boolean;
  geometricCenter: boolean;
  quadrant: boolean;
  intersection: boolean;
  perpendicular: boolean;
  tangent: boolean;
  nearest: boolean;
  node: boolean;
  extension?: boolean;
  parallel?: boolean;
  insertion?: boolean;
}

export interface DrawingSettings {
  units: CadUnit;
  /**
   * Set on import when the source file DECLARED units Desk2D cannot represent (yards, µm…): the
   * drawing is shown in `units` but its numbers are not real `units`. Tools that write
   * dimensioned output (laser cleanup) refuse such a drawing. Reason text for the user.
   */
  unsupportedSourceUnits?: string;
  /** The original unsupported `$INSUNITS` code — written back on DXF/DWG save so units are never laundered into `units`. */
  unsupportedSourceUnitsCode?: number;
  /** Set on import when units were not declared by `$INSUNITS` (assumed or inferred): shown before dimensioned output. */
  importUnitsNote?: string;
  /** Imported LUNITS is independent of model units and DIMLUNIT. */
  lengthFormat?: number;
  precision: number;
  gridVisible: boolean;
  gridSpacing: number;
  gridMajorEvery: number;
  snapEnabled: boolean;
  snapSpacing: number;
  /** Isometric snap mode & active isoplane (Ctrl+E / F5) */
  isometricSnap?: boolean;
  isoplane?: 'left' | 'top' | 'right';
  ortho: boolean;
  polar: boolean;
  polarAngleDeg: number;
  osnapEnabled: boolean;
  osnapModes: OsnapModes;
  otrack: boolean;
  dynInput: boolean;
  showLineweights: boolean;
  /** XCLIP › Frame (blok-beskaering-01): clip boundaries of blocks and Xrefs drawn on screen (never printed). */
  clipFrame?: boolean;
  ltscale: number;
  /**
   * How linetype patterns are sized (`linetypeScale.ts`). `drawing`: in drawing units, as in DXF/DWG (set when one is
   * opened). Missing or `paper` (Desk2D drawings, also older .f2d): one length on paper at any print scale.
   */
  linetypeUnits?: 'paper' | 'drawing';
  /** PSLTSCALE of a DXF/DWG drawing: viewports size its linetypes in paper units (missing = on, as the file default). */
  psltscale?: boolean;
  /** MSLTSCALE 1 with CANNOSCALE 1:N in a DXF: model-space linetypes of a `drawing` drawing are N times longer. */
  linetypeModelScale?: number;
  /**
   * linjetype-skala-03: a DXF/DWG drawing's own LTYPE patterns (group 49, drawing units; + dash, − gap, 0 dot), by the
   * file's upper-case name. Objects and layers drawn with a name Desk2D has no built-in for carry it as `linetypeName`.
   */
  linetypePatterns?: Record<string, number[]>;
  /**
   * linjetyper-bevares-01: what else a DXF/DWG drawing's LTYPE table says about a linetype, by the same upper-case
   * name: its spelling and description, and for a linetype with text or shapes its definition as the file wrote it.
   */
  linetypeDefinitions?: Record<string, LinetypeDefinition>;
  pdmode: number; // 0=dot, 1=none, 2=plus, 3=X, 4=tick, +32 circle, +64 square (see pointMarker.ts)
  /** > 0: size in drawing units; 0 and < 0: relative, see plotPointMarkSizeMm in pointMarker.ts */
  pdsize: number;
  filletRadius: number;
  chamferDist1: number;
  chamferDist2: number;
  offsetDist: number;
  hatchPattern: HatchPatternName;
  /**
   * maal-paa-valgt-lag-01: the layer for new dimensions and leaders, DIMLAYER in DXF/DWG. Missing: Automatic (the
   * current layer unless it is 0 or holds drawing geometry, see annotationLayer.ts). '.': always the current layer.
   * Any other value: that layer.
   */
  dimLayer?: string;
  hatchScale: number;
  hatchAngle: number;
  textHeight: number;
  polygonSides: number;
  donutInner: number;
  donutOuter: number;
  slotWidth?: number;
  mlineWidth: number;
  mlineJustification: 'top' | 'zero' | 'bottom';
  wipeoutFrame: boolean;
  /** Current annotation scale denominator (e.g. 1 = 1:1, 50 = 1:50) */
  annotativeScale?: number;
  /** Default transparency for newly created objects (0..0.9) */
  defaultTransparency?: number;
  /**
   * Linetype of newly drawn objects (CELTYPE), chosen on the Ribbon with nothing selected. Missing: ByLayer, the
   * usual choice: new objects follow their layer (stregtype-indgang-01).
   */
  currentLinetype?: Exclude<LinetypeName, 'BYLAYER'>;
  /** Show parametric constraint icon badges on canvas */
  showConstraints?: boolean;
  /** Live dynamic constraint inference while drawing (CONSTRAINTINFER) */
  inferConstraints?: boolean;
  /** Automatically attach driving dimensional constraints when exact values are typed during drawing */
  autoDimConstraints?: boolean;
  /** Exact AutoCAD OSMODE bitmask (0..32767, bit 16384 suppresses running osnaps) */
  osmode?: number;
  /** Exact AutoCAD AUTOSNAP bitmask (0..63) */
  autosnap?: number;
  /** Exact AutoCAD DYNMODE setting (-3..3) */
  dynmode?: number;
  /** Exact AutoCAD CMDECHO setting (0 or 1) */
  cmdecho?: number;
  /** HPGAPTOL — boundary gap tolerance for HATCH & BOUNDARY (FR-014) */
  hatchGapTolerance?: number;
  /** Hatch island detection mode (FR-014) */
  hatchIslandMode?: 'normal' | 'outer' | 'ignore';
  /** PERSISTSEL: objects stay selected after Move, Scale and similar commands (FR-008) */
  persistentSelection?: boolean;
  /** Granular Undo/Redo: preserve camera, active layer & OSNAP when undoing (FR-012) */
  granularUndo?: boolean;
  /** Enforce strict Z=0 2D geometry on import/audit (FR-005) */
  enforcePure2D?: boolean;
  /** Right-click repeats last command / confirms (FR-013) */
  rightClickRepeat?: boolean;
  /** Suppress floating cursor badges during drafting (FR-013) */
  suppressCursorBadges?: boolean;
  /** Default uniform offset distance when placing dimensions (FR-020) */
  dimDefaultOffset?: number;
  /** Automatically stagger/avoid colliding dimension text (FR-020) */
  dimAvoidOverlap?: boolean;
  /** Palm rejection: stylus draws while touch fingers pan/zoom only (FR-018) */
  stylusOnlyDraw?: boolean;
  /** Legacy drawing setting. The current REGION / boolean command chooses this per operation. */
  keepBooleanSources?: boolean;
  /** GRADIENT defaults (edited in the shared Hatch & Gradient dialog). */
  gradientStyle?: GradientStyle;
  gradientColor1?: string;
  gradientColor2?: string;
  gradientAngle?: number;
  gradientOpacity?: number;
}

export interface UcsState {
  origin: Point2D;
  /** Rotation in radians CCW */
  rotation: number;
}

export interface NamedView {
  id: string;
  name: string;
  camera: CameraState;
}

export interface AssociativeArrayMeta {
  arrayId: string;
  kind: 'rect' | 'polar' | 'path';
  rows?: number;
  cols?: number;
  rowSpacing?: number;
  colSpacing?: number;
  /** Rectangular arrays: angle of the columns in radians CCW, the UCS X axis when it was made. Missing = 0. */
  angle?: number;
  center?: Point2D;
  count?: number;
  fillAngleDeg?: number;
  rotateItems?: boolean;
  pathEntityId?: string;
  /** Ids of the original (source) objects, so ARRAYEDIT rebuilds from them regardless of draw order. */
  sourceIds?: string[];
  /** Path arrays: how items were distributed (Divide by count or Measure by spacing) and the spacing. */
  pathMode?: 'count' | 'distance';
  pathSpacing?: number;
}

/** See `BaseEntity.nestCopy`. */
/** Objects on the packed parts of one layer that the cutting files leave out (texts, open lines, dimensions …). */
export interface NestLeftOutLayer {
  /** Circles included in lines (absent on older nests). */
  circles?: number;
  layer: string;
  texts: number;
  lines: number;
  /** Dimensions, leaders, hatches and other annotation. */
  other: number;
}

export interface NestCopyTag {
  run: string;
  role: 'part' | 'sheet';
  /** Part only: the object(s) in the drawing this packed copy was made from. */
  sourceIds?: readonly string[];
  /** Part only: placement number within the run (one placed part can be several objects). */
  place?: number;
  /** The sheet of the run it lies on (0 = sheet 1). Parts, and the sheet frames and labels of newer nests. */
  sheet?: number;
  /** Part only: human-readable part name (marking text, block name, or label) for sheet summaries and PDFs. */
  partName?: string;
  /** Preserve an explicit name even when it looks exactly like an automatic label. */
  customPartName?: boolean;
  /** Optional material/layer group name when nested per material (nesting-materialer-01). */
  material?: string;
  /**
   * Part only: that sheet's lower-left corner and size in the drawing when it was nested, so CNC / CAM Studio can zero
   * each sheet's file at its corner also without a sheet frame (remnants, frames switched off).
   */
  sheetBox?: { x: number; y: number; w: number; h: number };
  /** Existing stock boundary and cut-outs used by this remnant nest. Never cut them again. */
  remnantIds?: readonly string[];
  /**
   * Part only: a marking that travels with the packed part (engraving, bend line, its text) on its own layer. It is
   * never cut: CNC / CAM Studio, G-code and the cut-path check leave it out (nesting-bukkelinjer-02).
   */
  mark?: boolean;
  /** Sheet only: what the run left off its sheets (parts that did not fit, text and open lines on the parts). */
  left?: { unplaced: number; texts: number; lines: number; other?: number; byLayer?: NestLeftOutLayer[] };
  /**
   * The object's geometry signature when Apply made it, and how many objects the run had then. A later nest of the
   * same parts replaces this run only when both still match (nothing moved, turned, edited or deleted).
   */
  fp?: string;
  members?: number;
}

/**
 * ISOLINK (Preview): a linked iso view. Its member entities are regenerated from `sourceIds`
 * on every committed edit (same Ctrl+Z step), with a FIXED projection origin so the view never jumps.
 */
export interface IsoLinkDef {
  id: string;
  mode: Projection2DMode;
  cylinderRadius?: number;
  /** Originals, in projection order (block inserts are projected through their block geometry). */
  sourceIds: string[];
  /** Projection origin in world coordinates, fixed when the link was made. */
  sourceOrigin: Point2D;
  /** Where the view sits relative to its projection (moving the whole view only changes this). */
  placementOffset: Point2D;
}

export interface BaseEntity {
  id: string;
  /** Optional preserved DXF object handle (group code 5, uppercase hex) imported from DXF for HANDENT / ENTGET / DXFOUT round-trip. */
  dxfHandle?: string;
  /** Largest |Z| the DXF/DWG import flattened away for this object (kept so PREEXPORTAUDIT can report Z-drift). */
  importedZ?: number;
  type: string;
  layer: string;
  color: EntityColor;
  /** Optional explicit AutoCAD Color Index (1..255) preserved when exact hex collides (e.g. ACI 255 pure white vs ACI 7 adaptive). */
  colorAci?: number;
  /** True when the entity color was explicitly assigned as a 24-bit TrueColor (DXF group 420), even if its RGB matches an ACI palette entry. */
  colorTrueColor?: boolean;
  linetype: LinetypeName;
  /** The file's own linetype name (upper case) when it differs from `linetype`; see `settings.linetypePatterns`. */
  linetypeName?: string;
  /** mm, or -1 ByLayer, -2 ByBlock (the block copy's lineweight), -3 Default (0.25 mm). See `resolveEntityLineweight`. */
  lineweight: number;
  ltscale: number;
  visible?: boolean;
  groupId?: string;
  /** ROOMTAG ownership, independent of user groups. Only intact sets can be replaced. */
  roomTagPart?: { areaId: string; count: number; signature: string };
  /** Per-object transparency 0..0.9 (undefined = BYLAYER) */
  transparency?: number;
  /** Attached hyperlink (GOTOURL) */
  url?: string;
  /** Explicit printed cap height, independent of legacy CANNOSCALE. */
  paperHeightMm?: number;
  /** Annotative flag — scales automatically with annotativeScale */
  annotative?: boolean;
  /** Last automatic model height. A missing or changed height requires explicit plot consent. */
  standardHeight?: number;
  /** Associative array membership metadata */
  arrayMeta?: AssociativeArrayMeta;
  /** ISOLINK: id of the linked iso view this generated object belongs to (never exported to DXF/DWG/PDF). */
  isoLinkId?: string;
  /** Optional named SectionStyle override (FR-015) */
  sectionStyleId?: string;
  /** Optional named STB plot style override on this entity (GAP-08) */
  plotStyleName?: string;
  /** Kerf toolpath bookkeeping (KERFCOMP): which outline it was generated from, for which cutter width, and that outline's geometry signature. */
  camKerf?: {
    sourceId: string;
    /** For chained contours assembled from multiple loose entities: all original entity IDs in the contour. */
    sourceIds?: string[];
    /** Sheets-only toolpath. In DXF/DWG store its verified offset on the source instead of a second cut curve. */
    sheetOffset?: boolean;
    width: number;
    sourceSig: string;
    /** Geometry signature of the toolpath itself when it was made (a moved, copied or edited path is out of date). */
    pathSig: string;
    /** True when the source was an outer outline (offset outwards); a hole that became a part is out of date. */
    outer: boolean;
  };
  /** Dog-bone / T-bone corner relief bookkeeping (DOGBONE): bit diameter in document units used to size the corner arcs. */
  camDogbone?: {
    bitDiameter: number;
    style: 'dogbone' | 'tbone';
  };
  /**
   * 2D Nesting output: the NEST run that made it, whether it is a packed part or the sheet frame/label, and for a
   * part the original object(s) it was copied from. Lets an export of the whole drawing see that it would hold both
   * the originals and their packed copies (a laser would cut every part twice). Also kept as DXF/DWG XDATA.
   */
  nestCopy?: NestCopyTag;
  /** Optional woodworking Cut List / BOM part metadata (FR-041) */
  cutListMeta?: {
    partName?: string;
    material?: string;
    thickness?: number;
    grainAngleDeg?: number;
    quantity?: number;
    /**
     * The outline is already the cut path for this kerf (drawing units): offset outwards by kerf / 2, as the Box
     * Maker draws it. The cut list then shows the finished size (cut path minus kerf) beside the cut size, so the
     * kerf is never added a second time.
     */
    kerf?: number;
  };
}

export interface FilletMemoryMeta {
  kind: 'fillet' | 'chamfer';
  line1Id: string;
  line2Id: string;
  corner: Point2D;
  /** Which endpoint of line1/line2 was trimmed (0 = p1, 1 = p2) */
  line1End: 0 | 1;
  line2End: 0 | 1;
  value1: number;
  value2?: number;
}

export interface LineEntity extends BaseEntity {
  rail?: { key: string; name: string };
  type: 'line';
  p1: Point2D;
  p2: Point2D;
  /** Memory metadata when created by CHAMFER (FR-006) */
  filletMemory?: FilletMemoryMeta;
  /**
   * FR-042: jamb line of a LINE/PLINE wall opening cut by WALLOPENING. Both jambs of one opening share
   * the id; p1 lies on the picked wall face, p2 on the other face. Lets room areas bridge the opening.
   */
  wallJamb?: string;
  /** Circle or arc picked for this arm of a CENTERMARK. */
  centerMarkOf?: string;
}

export interface SlotMeta {
  kind: 'straight' | 'arc';
  center1: Point2D;
  center2: Point2D;
  width: number;
  arcCenter?: Point2D;
}

export interface PolylineEntity extends BaseEntity {
  type: 'polyline';
  vertices: PolylineVertex[];
  closed: boolean;
  width?: number;
  /** Parametric slot metadata for SLOT / SLOTEQUAL (FR-004) */
  slotMeta?: SlotMeta;
  /** Marks generated 2D true-shape nesting output so whole-drawing re-nesting ignores prior packed copies */
  nestedOutput?: boolean;
  /** Single-line stroke generated by Engrave Name, persisted as DXF XDATA. */
  engravingStroke?: true;
}

export interface CircleEntity extends BaseEntity {
  /** An intentional ring, not an inferred countersink symbol. */
  cutFromFill?: true;
  type: 'circle';
  center: Point2D;
  radius: number;
}

export interface ArcEntity extends BaseEntity {
  type: 'arc';
  center: Point2D;
  radius: number;
  startAngle: number; // radians CCW
  endAngle: number;   // radians CCW
  clockwise?: boolean;
  /** Memory metadata when created by FILLET (FR-006) */
  filletMemory?: FilletMemoryMeta;
}

export interface EllipseEntity extends BaseEntity {
  type: 'ellipse';
  center: Point2D;
  rx: number;
  ry: number;
  rotation: number; // radians CCW
  startAngle?: number;
  endAngle?: number;
}

export interface SplineEntity extends BaseEntity {
  type: 'spline';
  points: Point2D[];
  closed: boolean;
  /** 'fit' = Catmull-Rom fit points (default), 'cv' = NURBS Control Vertices */
  mode?: 'fit' | 'cv';
  degree?: number;
  /** Optional explicit NURBS knot vector (length = points.length + degree + 1) */
  knots?: number[];
  /** Optional rational NURBS control-point weights (length = points.length) */
  weights?: number[];
}

export interface XLineEntity extends BaseEntity {
  type: 'xline';
  origin: Point2D;
  dir: Point2D; // unit vector
}

export interface RayEntity extends BaseEntity {
  type: 'ray';
  origin: Point2D;
  dir: Point2D; // unit vector
}

export interface PointEntity extends BaseEntity {
  type: 'point';
  position: Point2D;
  /** Optional DXF group 50 angle in radians */
  angle?: number;
}

export interface TextEntity extends BaseEntity {
  type: 'text';
  position: Point2D;
  text: string;
  height: number;
  rotation: number; // radians CCW
  align: 'left' | 'center' | 'right';
  fontFamily?: 'sans' | 'mono' | 'serif';
  bold?: boolean;
  italic?: boolean;
  styleName?: string;
  widthFactor?: number;
  obliqueDeg?: number;
  /** Dynamic FIELD template string, e.g. "%<\\AcVar Date>%" */
  fieldExpr?: string;
  /** Source ID of a field label in the isolated Block Editor canvas. */
  blockEditorFieldSourceId?: string;
  /**
   * A field made before its block exists (ATTDEF on the drawing). The text shows the field name; BLOCK makes it a
   * field of the new block. Saved as ATTDEF in DXF and DWG.
   */
  attDef?: FreeFieldDef;
}

/** The field part of a free ATTDEF: its name is the text, its place, size and style are those of the text. */
export interface FreeFieldDef {
  tag: string;
  prompt: string;
  defaultValue: string;
  invisible?: boolean;
  constant?: boolean;
  otherFlags?: number;
}

export interface MTextEntity extends BaseEntity {
  type: 'mtext';
  position: Point2D;
  text: string;
  height: number;
  width: number;
  rotation: number; // radians CCW
  lineSpacing: number;
  fontFamily?: 'sans' | 'mono' | 'serif';
  bold?: boolean;
  italic?: boolean;
  styleName?: string;
  backgroundMask?: boolean;
  maskColor?: string;
  fieldExpr?: string;
}

export interface AssociativeFillBoundary {
  loops: Point2D[][];
  pieces: { outer: number; holes: number[] }[];
}

export interface HatchEntity extends BaseEntity {
  /** The source painted a separate stroke in the same operation. */
  importedWithStroke?: true;
  type: 'hatch';
  loops: Point2D[][];
  pattern: HatchPatternName;
  scale: number;
  angle: number; // degrees
  solidOpacity?: number;
  /** Associative boundary source entity IDs (null/empty entries preserve loop index alignment for unmatched loops) */
  associativeIds?: (string | null)[];
  /** Composite boundary source entity ID groups per loop (for loops traced from multiple loose pieces such as half-arcs). */
  associativeLoopGroups?: (string[] | null)[];
  /** Source loops and their original hole ownership when the displayed loops need clipping. */
  associativeBoundary?: AssociativeFillBoundary;
  /** Exact area of each loop whose points sample arcs (null = the points are the outline). */
  exactLoops?: (ExactLoopArea | null)[];
  /** Gap tolerance used when detecting boundaries (HPGAPTOL, FR-014) */
  gapTolerance?: number;
  /** Island detection mode (FR-014) */
  islandMode?: 'normal' | 'outer' | 'ignore';
  /** Optional custom imported .PAT pattern name (FR-015) */
  customPatternName?: string;
}

export type GradientStyle = 'linear' | 'radial' | 'cylindrical' | 'spherical';

export interface GradientEntity extends BaseEntity {
  type: 'gradient';
  loops: Point2D[][];
  color1: string;
  color2: string;
  gradientStyle: GradientStyle;
  angle: number; // degrees
  opacity?: number;
  /** Associative boundary source entity IDs per loop (null = loop traced from loose segments), shared with HATCH. */
  associativeIds?: (string | null)[];
  /** Composite boundary source entity ID groups per loop, shared with HATCH. */
  associativeLoopGroups?: (string[] | null)[];
  associativeBoundary?: AssociativeFillBoundary;
  /** Exact area of each loop whose points sample arcs, shared with HATCH. */
  exactLoops?: (ExactLoopArea | null)[];
}

export interface RegionArcSpan {
  kind: 'arc';
  loopIndex: number;
  startVertex: number;
  edgeCount: number;
  center: Point2D;
  radius: number;
  startAngle: number;
  endAngle: number;
  clockwise: boolean;
}

export interface RegionCircleSpan {
  kind: 'circle';
  loopIndex: number;
  center: Point2D;
  radius: number;
}

export interface RegionEllipseSpan {
  kind: 'ellipse';
  loopIndex: number;
  startVertex?: number;
  edgeCount?: number;
  center: Point2D;
  rx: number;
  ry: number;
  rotation: number;
  startAngle?: number;
  endAngle?: number;
}

export interface RegionSmoothSpan {
  kind: 'smooth';
  loopIndex: number;
  startVertex?: number;
  edgeCount?: number;
}

export type RegionCurveSpan = RegionArcSpan | RegionCircleSpan | RegionEllipseSpan | RegionSmoothSpan;

export interface RegionEntity extends BaseEntity {
  type: 'region';
  /** Outer & hole polygon loops (even-odd winding) */
  loops: Point2D[][];
  fillOpacity?: number;
  /** Exact area of each loop whose points sample arcs, shared with HATCH. */
  exactLoops?: (ExactLoopArea | null)[];
  /** Exact source curve spans (circles, circular arcs, ellipses, smooth splines) for accurate OSNAP without guessing. */
  curves?: RegionCurveSpan[];
}

export type DimensionKind =
  | 'linear'
  | 'aligned'
  | 'angular'
  | 'radius'
  | 'diameter'
  | 'ordinate'
  | 'arcLength'
  | 'jogged';

export interface DimensionAssocRef {
  /** Fraction along a straight wall extended to the original corner before a relief. */
  wallFraction?: number;
  entityId: string;
  pointRole: 'p1' | 'p2' | 'center' | 'start' | 'end' | 'vertex' | 'rim' | 'edge' | 'jamb';
  /** Unstretched block coordinates of a jamb corner or its projection onto the wall face. */
  jambPoint?: Point2D;
  /** Optional loop index for multi-loop entities such as `region` */
  loopIndex?: number;
  vertexIndex?: number;
  angle?: number;
  /** Direction along a straight edge (`+1` along p->q, `-1` along q->p) so 2-line angular dims keep their quadrant under ROTATE/STRETCH. */
  edgeSign?: 1 | -1;
}

export interface DimensionEntity extends BaseEntity {
  type: 'dimension';
  dimType: DimensionKind;
  /** Extension line angle relative to the dimension line, in radians (DXF 52). Omitted for perpendicular. */
  extensionAngle?: number;
  /** A dimension taken from paper space into a block keeps its paper-only measurement until exploded. */
  blockPaperSpace?: boolean;
  /** Explicit sketch point pair. Ordinary associative dimensions keep their normal edit flow. */
  sketchPoints?: boolean;
  p1: Point2D; // linear/aligned start, angular vertex, circle/arc center
  p2: Point2D; // linear/aligned end, angular ray1 point, circle rim / arc start
  p3?: Point2D; // angular ray2 point, arcLength end point
  textPos: Point2D; // dimension line location
  /**
   * Where the value was moved to (DXF group 11 with flag 128, DWG text_midpt). Missing = its own place. As in the
   * file: with DIMTMOVE 0 a point on the dimension line (the value stands on it), with 1 the end of the leader (the
   * value starts there), with 2 the middle of the value.
   */
  userTextPos?: Point2D;
  linearDir?: 'auto' | 'horizontal' | 'vertical';
  /** Explicit measurement axis angle in radians for rotated linear dimensions (AutoCAD DXF group 50) */
  rotation?: number;
  /** Explicit axis for ordinate dimensions (from AutoCAD DXF group 70 bit 64: 'x' vs 'y') */
  ordinateAxis?: 'x' | 'y';
  /**
   * Ordinate datum: the UCS origin when the dimension was made (DXF group 10, DWG def_pt), in world coordinates.
   * Missing = 0,0 (older drawings). The value is the distance from this point, without a sign, as in AutoCAD.
   */
  ordinateOrigin?: Point2D;
  /** Ordinate axes: angle of the UCS X axis in radians CCW when the dimension was made (= minus DXF group 51). Missing = 0. */
  ordinateRotation?: number;
  /**
   * True for ordinate dimensions opened from an external CAD file (DXF/DWG), displayed without Desk2D's `X=`/`Y=`
   * prefix so received files look as authored. New Desk2D ordinates leave this unset and keep `X=`/`Y=`.
   */
  ordinatePlain?: boolean;
  textOverride?: string;
  dimScale?: number;
  /** Per-dimension style overrides (AutoCAD `ACAD`/`DSTYLE` XDATA) applied on top of the named style. */
  styleOverrides?: DimStyleOverrides;
  /**
   * DSTYLE override entries Desk2D cannot apply (`[dimvar code, XDATA value code, raw value]`), written back
   * unchanged on DXF save.
   */
  dstyleUnmapped?: Array<[number, number, string]>;
  /** Draw the diameter's radial extension to its external label. */
  diameterLeader?: boolean;
  /**
   * Radius and diameter: the arc it measures, as counter-clockwise start and end angles in radians around `p1`.
   * An arrow outside this arc gets a thin extension arc from the arc's nearer end (maal-hjaelpebue-01). Missing for a
   * whole circle and for dimensions whose arc is not known (received files).
   */
  arcExtent?: { start: number; end: number };
  styleName?: string;
  /** Jog center / bend point for DIMJOGGED / DIMJOGLINE */
  jogPoint?: Point2D;
  /** Dimension break gap markers (DIMBREAK) */
  breaks?: Point2D[];
  /** Inspection pill box (DIMINSPECT) */
  inspection?: { shape: 'round' | 'angular'; label?: string; rate?: string };
  /**
   * Associative attachment refs so dimension updates when geometry moves. On a polyline, `center` / `rim` with a
   * `vertexIndex` mean the curved segment starting at that vertex, and `edge` means a straight edge (line, or the
   * polyline segment starting at `vertexIndex`): a sketch angle dimension (SKETCHDIM) keeps its rays on two edges.
   */
  assocRef1?: DimensionAssocRef;
  assocRef2?: DimensionAssocRef;
  assocRef3?: DimensionAssocRef;
  /**
   * Hole-count link managed by Desk2D (e.g. SMARTDIM's "2x Ø12" / "4x Ø10"): entity IDs of the holes
   * counted by this callout. Unset on user-edited overrides and imported/legacy files so Desk2D never
   * silently changes manual or received hole counts.
   */
  holeCountRefs?: string[];
  /**
   * Optional IDs of the part outline entities surrounding the counted holes (set when SMARTDIM ran on a
   * complete part). Used to drop holes moved off the part and safely count new identical holes inside it.
   */
  holePartIds?: string[];
}

export type GdtSymbol =
  | 'position'
  | 'perpendicularity'
  | 'parallelism'
  | 'concentricity'
  | 'flatness'
  | 'straightness'
  | 'circularity'
  | 'cylindricity'
  | 'profileLine'
  | 'profileSurface'
  | 'angularity'
  | 'runout'
  | 'totalRunout'
  | 'symmetry';

export interface ToleranceEntity extends BaseEntity {
  type: 'tolerance';
  position: Point2D;
  height: number;
  symbol: GdtSymbol;
  diameterSymbol: boolean;
  toleranceValue: string;
  materialCondition: '' | 'M' | 'L' | 'S';
  datum1?: string;
  datum2?: string;
  datum3?: string;
  /** Optional X-direction orientation angle in radians CCW (default 0 = horizontal `(1, 0)`) */
  rotation?: number;
  /** Additional stacked control-frame / datum rows below the primary row */
  extraRows?: string[];
  /** Lossless cell matrix (row -> cells) preserving empty symbol cells, empty datum slots, 6-cell rows, trailing empty cells & blank rows */
  rawRows?: string[][];
  /** The dimension style the frame was read with (DXF 3 / the DWG DIMSTYLE handle), kept when it is saved again. */
  styleName?: string;
}

export interface ArcTextEntity extends BaseEntity {
  type: 'arctext';
  center: Point2D;
  radius: number;
  startAngle: number;
  endAngle: number;
  text: string;
  height: number;
  side: 'convex' | 'concave';
  offsetFromArc?: number;
  /**
   * Letter layout along the arc. `fit` (also when undefined, for older drawings) spreads the letters over the
   * whole arc; `center` / `left` / `right` use normal letter spacing and fall back to `fit` when the text is
   * longer than the arc.
   */
  align?: 'fit' | 'center' | 'left' | 'right';
}

export interface LeaderEntity extends BaseEntity {
  /** A tip attached to a surviving endpoint after a cut. */
  arrowRef?: DimensionAssocRef;
  type: 'leader';
  points: Point2D[];
  /** Optional extra arrow branches for MLEADER */
  extraLeaders?: Point2D[][];
  text: string;
  textHeight: number;
  /**
   * Direction of the text in radians CCW (tekst-i-drejet-ucs-01): the UCS X axis when the leader was made in a
   * rotated UCS, and it turns with ROTATE. Missing = horizontal, as before.
   */
  textRotation?: number;
  arrowSize?: number;
  blockName?: string;
  styleName?: string;
  fontFamily?: 'sans' | 'mono' | 'serif';
  widthFactor?: number;
  obliqueDeg?: number;
  bold?: boolean;
  italic?: boolean;
}

export interface InsertEntity extends BaseEntity {
  type: 'insert';
  blockName: string;
  position: Point2D;
  scaleX: number;
  scaleY: number;
  rotation: number; // radians CCW
  /**
   * Attribute values by key. The key is the tag, except for a second (third, ...) attribute with the same tag on one
   * copy: it gets its own key, never a field name (see `attributeKey` and `attributeTags`).
   */
  attributes?: Record<string, string>;
  /** The tag written to DXF/DWG for a key that is not the tag itself (a repeated tag on one copy). */
  attributeTags?: Record<string, string>;
  /**
   * Set by DXF/DWG import: the copy carries exactly the attributes in `attributes`, as AutoCAD does. A block field
   * without a value then shows no text and is not saved, and an attribute without a field in the block is shown.
   * Without it (older .f2d files, copies made in Desk2D) a missing field shows and saves its default value.
   */
  exactAttributes?: boolean;
  /** Dynamic block parameter overrides */
  dynamicValues?: {
    stretchX?: number;
    stretchY?: number;
    flipX?: boolean;
    flipY?: boolean;
    extraRotation?: number;
    visibilityState?: string;
  };
  /** Optional world-space clip polygon (XCLIP, a clip read from a file, or kept from XCLIP -> XBIND): what is shown. */
  clipPolygon?: Point2D[];
  /**
   * blok-beskaering-01: the clip as a DWG/DXF file holds it (SPATIAL_FILTER), kept so a save writes it back as it was,
   * also when it is turned off, inverted or has front/back clip planes. `clipPolygon` stays what is shown.
   */
  clipFilter?: InsertClipFilter;
  /** The opened file clipped this copy, but its clip could not be read: shown whole, and a save asks first. */
  clipUnreadable?: boolean;
  /** Optional per-ATTRIB geometry/visibility overrides from imported DXF/DWG INSERT records */
  attributeOverrides?: Record<
    string,
    {
      position?: Point2D;
      height?: number;
      rotation?: number;
      align?: 'left' | 'center' | 'right';
      invisible?: boolean;
      styleName?: string;
      widthFactor?: number;
      obliqueDeg?: number;
      layer?: string;
      color?: EntityColor;
    }
  >;
}

/**
 * A block clip as DWG and DXF store it (SPATIAL_FILTER, blok-beskaering-01). The clip in the block's own coordinates is
 * `inverse · transform⁻¹ · points`, so it moves, turns and scales with the copy without being changed, as in the file.
 */
export interface InsertClipFilter {
  /** The boundary in the clip's own coordinates. Two points are the corners of a rectangle. */
  points: Point2D[];
  /** Drawing (at the time of clipping) → block definition: 3 rows of 4 numbers. */
  inverse: number[];
  /** Drawing (at the time of clipping) → the clip's own coordinates: 3 rows of 4 numbers (identity unless a turned UCS). */
  transform: number[];
  origin?: { x: number; y: number; z: number };
  normal?: { x: number; y: number; z: number };
  /** Clipping turned off (XCLIP OFF): the copy shows whole, the boundary is kept. */
  off?: boolean;
  front?: number;
  back?: number;
  /** An inverted clip: the boundary that was drawn (clip coordinates). `points` is then the outline of what stays visible. */
  inverted?: Point2D[];
}

export interface DonutEntity extends BaseEntity {
  type: 'donut';
  center: Point2D;
  innerRadius: number;
  outerRadius: number;
}

export interface WipeoutEntity extends BaseEntity {
  type: 'wipeout';
  points: Point2D[];
  showFrame: boolean;
}

export interface TableEntity extends BaseEntity {
  type: 'table';
  /** Made by CUTLIST, in this UI language: its CSV opens in Excel in that language (BOM, separator, decimal mark). */
  cutList?: { language: string };
  position: Point2D; // top-left corner
  rows: number;
  cols: number;
  colWidths: number[];
  rowHeights: number[];
  cells: string[][];
  textHeight: number;
  title?: string;
  /** Merged cell spans: [row, col, rowSpan, colSpan] */
  mergedCells?: Array<{ row: number; col: number; rowSpan: number; colSpan: number }>;
  /** Optional raw formula expressions matching cells[r][c] */
  formulas?: Record<string, string>;
  /** Source of a grouped parts list. Omitted on ordinary tables and static per-object reports. */
  bomBinding?: {
    ids?: string[];
    blockNames?: string[];
    includeHidden: boolean;
    blocksOnly: boolean;
    nested: boolean;
    columns: string[];
  };
  /** Optional bidirectional live worksheet binding (FR-022) */
  worksheetBinding?: {
    filterTypes?: EntityType[];
    filterLayer?: string;
    columns: string[];
    /** A Label column was omitted because no row had a label when the worksheet was created. */
    deferredLabel?: boolean;
    bidirectional: boolean;
    rowEntityIds: string[];
  };
  /** Optional external CSV / XLSX data link metadata (GAP-11) */
  dataLinkMeta?: {
    sourceName: string;
    /** Identifies the selected file within the browser session. File handles are never serialized. */
    sessionSourceId?: string;
    format: 'csv' | 'tsv' | 'xlsx';
    sheetName?: string;
    range?: string;
    lastSyncedAt: string;
    rowCount: number;
    colCount: number;
  };
}

export interface MLineOpening {
  id: string;
  insertId: string;
  segmentIndex: number;
  offsetAlong: number;
  width: number;
}

export interface MLineEntity extends BaseEntity {
  type: 'mline';
  points: Point2D[];
  width: number;
  justification: 'top' | 'zero' | 'bottom';
  closed: boolean;
  caps: boolean;
  /** Smart wall openings auto-cut by door/window inserts (FR-042) */
  openings?: MLineOpening[];
  /** Explicit endpoint contacts, stored on both walls. Paths remain editable. */
  joints?: { branch: string; host: string; end: 0 | 1; segment: number }[];
}

export interface ImageEntity extends BaseEntity {
  type: 'image';
  position: Point2D; // bottom-left corner in CAD world
  width: number;
  height: number;
  rotation: number; // radians CCW
  opacity: number;
  dataUrl: string;
  name: string;
  /** Optional world-space clip polygon (IMAGECLIP) */
  clipPolygon?: Point2D[];
  /** Kept clip boundary when XCLIP/IMAGECLIP is turned Off (so On restores it). */
  clipOffPolygon?: Point2D[];
  /**
   * billede-i-dxf-01: the picture file a DXF/DWG IMAGE links to, as the file gave it relative to the drawing
   * (`images/scan.png`), or only its name: never a folder on the user's pc. `dataUrl` is empty while it is not found.
   */
  file?: string;
  /** Pixel size of the linked picture, from the file (kept so the link can be saved again without the picture). */
  pixels?: { w: number; h: number };
  /**
   * Shown as an underlay (default, also when missing): dimmed on the Model Space screen so lines drawn on top stay
   * visible, which suits a scan. `false` shows the picture at its own opacity, as printed (photos, logos).
   * Screen only: print, PDF, SVG and DXF/DWG use `opacity` either way.
   */
  underlay?: boolean;
}

export interface LayerSymbologyOverride {
  color?: string;
  linetype?: Exclude<LinetypeName, 'BYLAYER'>;
  lineweight?: number;
  /** Per-viewport layer transparency override (0..0.9). */
  transparency?: number;
  visible?: boolean;
  /** xref-lag-i-laglisten-01: an Xref layer frozen in this drawing (`x|A`), or in one viewport. */
  frozen?: boolean;
}

export interface XrefEntity extends BaseEntity {
  type: 'xref';
  /** Unit conversion already included in the host's file patterns. Exclude it from block dash scaling on bind. */
  linetypeUnitFactor?: number;
  name: string;
  fileName: string;
  /** Path mode & optional relative/resolved paths (FR-029) */
  pathMode?: 'relative' | 'absolute';
  relativePath?: string;
  autoReload?: boolean;
  visRetain?: boolean;
  lastModifiedMs?: number;
  layerOverrides?: Record<string, LayerSymbologyOverride>;
  /**
   * xbind-lagfarver-01: the referenced drawing's own layers that `entities` use (colour, linetype, lineweight, on,
   * frozen, locked, plot), so its objects are drawn and plotted as in their own drawing and keep these on XBIND.
   * A nested Xref's layers are named `NESTED|LAYER`. Layer 0 and DEFPOINTS are the host's. Missing in drawings saved
   * before Desk2D kept it: the children then use the host drawing's layers of the same name.
   */
  layers?: Layer[];
  position: Point2D;
  scaleX: number;
  scaleY: number;
  rotation: number;
  opacity: number;
  loaded: boolean;
  /** Embedded snapshot of referenced drawing entities */
  entities: CadEntity[];
  /** Optional world-space clipping boundary (XCLIP) */
  clipPolygon?: Point2D[];
  /** Kept clip boundary when XCLIP is turned Off (so On restores it). */
  clipOffPolygon?: Point2D[];
}

export interface PdfUnderlayEntity extends BaseEntity {
  type: 'pdfunderlay';
  name: string;
  fileName: string;
  /** 1-based active page number */
  pageNumber: number;
  /** Total pages in attached PDF */
  pageCount: number;
  position: Point2D;
  scale: number;
  rotation: number;
  /** True when underlay has been mirrored across an axis (applies scaleY = -scale cleanly) */
  mirrored?: boolean;
  opacity: number;
  width: number;
  height: number;
  /** Optional per-page physical dimensions in document units (for mixed-size PDFs) */
  pageDimensions?: Array<{ width: number; height: number }>;
  showFrame: boolean;
  snapEnabled: boolean;
  /** Lightweight vector primitives per page (indexed by 0-based page) for rendering & OSNAP without exploding */
  pages: CadEntity[][];
  /** Optional raster image preview data URL for scanned/raster PDF pages */
  previewDataUrl?: string;
  /** Optional world-space clipping boundary (PDFCLIP) */
  clipPolygon?: Point2D[];
}

export type CadEntity =
  | LineEntity
  | PolylineEntity
  | CircleEntity
  | ArcEntity
  | EllipseEntity
  | SplineEntity
  | XLineEntity
  | RayEntity
  | PointEntity
  | TextEntity
  | MTextEntity
  | HatchEntity
  | GradientEntity
  | RegionEntity
  | DimensionEntity
  | ToleranceEntity
  | ArcTextEntity
  | LeaderEntity
  | InsertEntity
  | DonutEntity
  | WipeoutEntity
  | TableEntity
  | MLineEntity
  | ImageEntity
  | XrefEntity
  | PdfUnderlayEntity;

export type EntityType = CadEntity['type'];

export interface BlockAttributeDef {
  tag: string;
  prompt: string;
  defaultValue: string;
  position: Point2D; // relative to block basePoint
  height: number;
  rotation?: number;
  align?: 'left' | 'center' | 'right';
  /** DXF group 70 bit 1: attribute is hidden (does not render or plot) */
  invisible?: boolean;
  styleName?: string;
  widthFactor?: number;
  obliqueDeg?: number;
  layer?: string;
  color?: EntityColor;
  /** Multiline attribute support (FR-027) */
  multiline?: boolean;
  width?: number;
  /** DXF/DWG group 70 bit 2: constant. Every copy shows `defaultValue`; copies carry no value of their own. */
  constant?: boolean;
  /** The other DXF/DWG group 70 bits of the field (verify 4, preset 8, lock position 16), kept so a save writes them back. */
  otherFlags?: number;
}

export interface DynamicBlockParam {
  id: string;
  kind: 'stretch' | 'flip' | 'rotate' | 'visibility';
  name: string;
  position: Point2D;
  axis?: 'x' | 'y';
  /** For visibility parameters: named visibility states mapping to entity indices */
  states?: Record<string, number[]>;
}

export interface BlockAttrParamLink {
  tag: string;
  paramId: string;
  prop: 'stretchX' | 'stretchY' | 'extraRotation' | 'visibilityState';
  /** Base numeric offset when converting attribute value <-> stretch delta */
  baseValue?: number;
}

export interface BlockConnectionPin {
  id: string;
  name: string;
  position: Point2D; // relative to block basePoint
  direction?: 'left' | 'right' | 'up' | 'down';
  /**
   * Tag of the block field that shows this pin's terminal number on the drawing (e.g. 13, changed to 23). The wire
   * list names the pin by that value, so drawing and list always agree. Without it the pin id is used.
   */
  labelTag?: string;
}

export interface BlockDefinition {
  name: string;
  basePoint: Point2D;
  entities: CadEntity[];
  description?: string;
  attDefs?: BlockAttributeDef[];
  /** Explicit flag set by Split Parts when stripping block text so copies draw no attribute text (distinguished from an empty `attDefs: []`). */
  suppressAttributes?: boolean;
  /**
   * An external reference read from DXF (BLOCK group 70 bit 4, path in group 1, bit 8 = overlay). Kept so a save
   * writes the reference back instead of an empty ordinary block (gns-lag-blokke-01).
   */
  xref?: { path: string; overlay?: boolean };
  dynamicParams?: DynamicBlockParam[];
  /** Auto-generated background wipeout mask behind block (FR-026) */
  autoWipeout?: boolean;
  wipeoutPadding?: number;
  /** Bidirectional attribute <-> dynamic parameter links (FR-025) */
  attrParamLinks?: BlockAttrParamLink[];
  /** Electrical / schematic connection pins for smart wires (FR-044) */
  connectionPins?: BlockConnectionPin[];
  /** IEC 81346 reference designator letter auto-numbered on placement into the `TAG` attribute (e.g. 'F' -> F1, F2) */
  designatorPrefix?: string;
  /** Local Y of the wall centreline for door/window blocks (WALLOPENING centres this line in the wall). Default 0. */
  wallCenterY?: number;
  /**
   * The unit the definition's numbers are in, when Desk2D knows it is not simply the drawing's: standard parts and
   * library symbols are drawn in mm in every drawing and inserted with a unit scale (indsaet-tommer-rest-01). INSERT
   * proposes that scale, and Paste and UNITSWITCH keep the numbers and change the scale of the copies instead.
   * Missing: the drawing's own unit, as before.
   */
  units?: CadUnit;
}

export type GeometricConstraintKind =
  | 'coincident'
  | 'collinear'
  | 'concentric'
  | 'fix'
  | 'parallel'
  | 'perpendicular'
  | 'horizontal'
  | 'vertical'
  | 'tangent'
  | 'smooth'
  | 'symmetric'
  | 'equal';

export type DimensionalConstraintKind =
  | 'distance'
  | 'horizontalDist'
  | 'verticalDist'
  | 'radius'
  | 'diameter'
  | 'angle';

export interface ParametricConstraint {
  id: string;
  category: 'geometric' | 'dimensional';
  kind: GeometricConstraintKind | DimensionalConstraintKind;
  entityIds: string[];
  /** Optional endpoint indices (0=p1/start, 1=p2/end, 2=center) */
  pointIndices?: number[];
  /**
   * Point-level Fix: world positions the points in `pointIndices` are locked to (same order). Without it a `fix`
   * locks the whole entity (legacy behaviour, also for indexed fixes from older drawings).
   */
  anchorPoints?: Array<{ x: number; y: number }>;
  /** For dimensional constraints */
  parameterName?: string;
  expression?: string;
  targetValue?: number;
  /** Distance normal to two parallel straight edges, indexed by segment start. */
  parallelDistance?: boolean;
  /** Maps an angle measured at a joined corner back to the stored edge directions. */
  angleReference?: { direction: 1 | -1; offset: 0 | 180 };
  /**
   * Sketch dimension (SKETCHDIM): the associative DIMENSION entity that shows and edits this driving rule. Deleting
   * that dimension deletes the rule (`pruneOrphanedConstraints`).
   */
  dimensionId?: string;
}

export interface UserParameter {
  name: string;
  expression: string;
  value: number;
  description?: string;
}

export interface PaperViewport {
  id: string;
  /** Sheet coordinates in mm from bottom-left of paper */
  x: number;
  y: number;
  width: number;
  height: number;
  camera: CameraState;
  /** Scale denominator (e.g., 50 means 1:50; 0 = Fit) */
  scale: number;
  /** View twist angle in radians CCW (DXF VIEWPORT group 51 / DWG VIEWTWIST; missing or 0 = unrotated). */
  viewTwistAngle?: number;
  locked: boolean;
  frozenLayers: string[];
  clipPolygon?: Point2D[];
  /** Per-viewport layer symbology overrides (MicroStation-style, FR-029) */
  layerOverrides?: Record<string, LayerSymbologyOverride>;
  /**
   * The layer of the viewport object (DXF group 8, the DWG viewport's layer). A frame on DEFPOINTS or on a layer set
   * not to print is left out of PDF and print; what the viewport shows always prints. Missing = layer 0.
   */
  layer?: string;
  /**
   * Print border: draw the viewport frame in PDF and print. New Desk2D viewports start with false; missing (older
   * sheets, received DXF/DWG) keeps the frame unless its layer does not print (`viewportPrintsBorder`).
   */
  plotBorder?: boolean;
}

export interface PlotStyleEntry {
  sourceColor: string;
  outputColor: string; // 'OBJECT' or hex
  lineweightMm: number; // -1 = object lineweight
  screening: number; // 0..100
  /** Optional AutoCAD ACI index 1..255 for lossless .ctb round-trip */
  aci?: number;
  /** Optional grayscale flag from .ctb */
  grayscale?: boolean;
}

export interface NamedPlotStyleEntry {
  name: string;
  description?: string;
  outputColor: string; // 'OBJECT' or hex
  lineweightMm: number; // -1 = object lineweight
  screening: number; // 0..100
  grayscale?: boolean;
}

export interface TraceOverlay {
  id: string;
  name: string;
  author: string;
  createdAt: string;
  visible: boolean;
  entities: CadEntity[];
}

export type PaperSizeName = 'A4' | 'A3' | 'A2' | 'A1' | 'A0' | 'Letter' | 'ANSI B' | 'ANSI C' | 'ANSI D' | 'ArchD';

/** Transient plot area choice in the PDF dialog (Whole drawing, current selection, or a mouse-picked model window). */
export type PlotAreaChoice =
  | { kind: 'extents' }
  | { kind: 'selection'; ids: string[] }
  | { kind: 'window'; box: { minX: number; minY: number; maxX: number; maxY: number } };

export interface LayoutConfig {
  /** False protects a typed name even when it resembles a generated sheet name. */
  autoName?: boolean;
  id: string;
  name: string;
  paperSize: PaperSizeName;
  orientation: 'landscape' | 'portrait';
  scale: number; // 0 = Fit to paper, otherwise 1:N (e.g. 50 means 1:50)
  /**
   * The scale a drawing template gave its own sheet (Parts and workshop: 1). While the sheet is otherwise untouched and
   * still has this scale, the PDF dialog may suggest a sheet like it does for an untouched sheet at Fit.
   */
  templateScale?: number;
  monochrome: boolean;
  showTitleBlock: boolean;
  /** Outer sheet frame only. Omitted on older sheets, which follow the automatic title-area rule. */
  showSheetBorder?: boolean;
  /** Show the sheet position as n/N in the title block label, above the paper format. */
  sheetFraction?: boolean;
  /**
   * papirrum-skriv: objects the user drew on the sheet lie in the strip of Desk2D's title block. They are notes, not a
   * title block of the sheet's own, so Desk2D's title block stays while `showTitleBlock` is on.
   */
  keepTitleBlock?: boolean;
  title: string;
  author: string;
  drawingNumber: string;
  revision: string;
  /** The material of a workshop drawing ("S235JR, 3 mm"), shown in the title block. Only on the sheet: never in Model. */
  material?: string;
  /** The title a reader or dialog filled in by itself (the file or drawing name). A match is automatic. An empty marker means the user typed a legacy placeholder. */
  autoTitle?: string;
  /** Multiple custom Paper Space viewports (MVIEW) */
  viewports?: PaperViewport[];
  /** Entities drawn directly in Paper Space */
  paperEntities?: CadEntity[];
  /** Optional CTB plot style table name */
  plotStyleName?: string;
  /** Include toggleable PDF Optional Content Group (OCG) layers (GAP-05) */
  includeLayers?: boolean;
  /** Emit PDF/A archival metadata & sRGB OutputIntent (GAP-05) */
  pdfA?: boolean;
  /** Enable 1:1 multi-sheet tiled/poster print across A4/A3/Letter sheets (GAP-02) */
  tiledPrint?: boolean;
  /** Overlap margin in mm between adjacent tiled sheets (default 10) */
  tileOverlapMm?: number;
  /** Draw registration crosshairs, cut marks & tile labels on tiled sheets */
  tileCropMarks?: boolean;
  /** Physical plot scale denominator for tiled print (default 1 = true 1:1) */
  tileScale?: number;
  /** Wave 1B: Automatically darken bright/yellow colors for crisp contrast on white paper (default true when color plotting) */
  autoDarkenLightColors?: boolean;
  /** Sheet margin mode: 'standard' (10 mm border + 4 pt inset) or 'full' (0 mm edge-to-edge full page, no Desk2D outer border). */
  pageMargin?: 'standard' | 'full';
}

/** Model camera scales supported by saved projects and canvas navigation. */
export const MIN_CAMERA_ZOOM = 1e-9;
export const MAX_CAMERA_ZOOM = 1e12;

export interface CameraState {
  /** World X at viewport center */
  x: number;
  /** World Y at viewport center */
  y: number;
  /** Pixels per world unit */
  zoom: number;
}

export interface LayerIsolationSnapshot {
  /** Layer visibility/freeze/lock flags captured before the first LAYISO in this isolation session. */
  layers: Layer[];
  /** Active layer before the first LAYISO in this isolation session. */
  previousCurrentLayer: string;
  /** A newly created layer with the same name must not take the deleted layer's place. */
  previousLayerDeleted?: boolean;
  /** Active layer set by the latest LAYISO (used to detect manual layer switches during isolation). */
  isolatedCurrentLayer: string;
}

export interface CadDocument {
  id: string;
  name: string;
  /** File origin, independent of title or extension. Older exchange files can lack placement metadata. */
  importedCadFormat?: 'dxf' | 'dwg';
  version: string;
  entities: CadEntity[];
  layers: Layer[];
  /** Older project files recorded only the attribute and sequence-end handles. */
  dxfAttributeHandles?: string[];
  /** Occupied DXF handles that have no corresponding model-space object. */
  dxfAuxiliaryHandles?: string[];
  currentLayer: string;
  blocks: Record<string, BlockDefinition>;
  dimStyle: DimStyle;
  dimStyles?: DimStyle[];
  textStyles?: TextStyle[];
  currentTextStyle?: string;
  layerStates?: LayerState[];
  /** Transient snapshot before LAYISO; follows layer renames/deletes/binds and is restored by LAYUNISO and Undo. Not saved. */
  preIsolateLayers?: Layer[];
  layerIsolation?: LayerIsolationSnapshot;
  groups?: Record<string, GroupInfo>;
  constraints?: ParametricConstraint[];
  parameters?: UserParameter[];
  traces?: TraceOverlay[];
  activeTraceId?: string | null;
  ctbTable?: PlotStyleEntry[];
  /** Named STB plot style table (GAP-08) */
  stbTable?: NamedPlotStyleEntry[];
  /** Active plot style mode: 'ctb' (color-dependent) or 'stb' (named styles) */
  plotStyleMode?: 'ctb' | 'stb';
  /** Imported plot style table filename */
  activePlotStyleTableName?: string;
  customAliases?: Record<string, string>;
  tiledVports?: 'single' | '2v' | '2h' | '4';
  settings: DrawingSettings;
  layouts: LayoutConfig[];
  activeSpace: 'model' | string; // 'model' or layout id
  camera: CameraState;
  ucs: UcsState;
  /** UCS Previous (tekst-i-drejet-ucs-01): the last UCSs set by the UCS command, newest last, at most 10. Not saved. */
  ucsPrevious?: UcsState[];
  namedViews: NamedView[];
  /** Named graphic / section styles (FR-015) */
  sectionStyles?: SectionStyle[];
  /** Custom imported .PAT hatch definitions (FR-015) */
  customHatchPatterns?: CustomPatDefinition[];
  /** Electrical wire netlist connections (FR-044) */
  wireNets?: WireNet[];
  /** Linked iso views (ISOLINK, Preview) */
  isoLinks?: IsoLinkDef[];
  /** User-synced custom symbol palette folders (FR-028) */
  paletteFolders?: Array<{ id: string; name: string; blocks: Record<string, BlockDefinition> }>;
  /** Free-form drawing custom properties (DWGPROPS / DXF $CUSTOMPROPERTY / Split Parts metadata) */
  customProperties?: Record<string, string>;
  createdAt: string;
  modifiedAt: string;
  /**
   * When the DXF/DWG file this drawing was opened from says it was last saved ($TDUPDATE), ISO time. Only set by
   * the importers; DWG Compare uses it to tell the older from the newer revision.
   */
  sourceSavedAt?: string;
}

const FORBIDDEN_CUSTOM_PROP_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export const CUSTOM_PROPERTY_MAX_COUNT = 256;
export const CUSTOM_PROPERTY_MAX_KEY_LEN = 256;
export const CUSTOM_PROPERTY_MAX_VALUE_LEN = 16384;

/** Sanitize a free-form custom properties map (rejects prototype keys, trims keys, and enforces shared schema limits). */
export function sanitizeCustomProperties(
  raw?: Readonly<Record<string, string>> | null,
): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== 'object') return out;
  let count = 0;
  for (const [rawKey, rawVal] of Object.entries(raw)) {
    if (count >= CUSTOM_PROPERTY_MAX_COUNT) break;
    const key = rawKey.trim().slice(0, CUSTOM_PROPERTY_MAX_KEY_LEN);
    if (!key || FORBIDDEN_CUSTOM_PROP_KEYS.has(key) || key in Object.prototype) continue;
    const valStr = typeof rawVal === 'string' ? rawVal : String(rawVal ?? '');
    out[key] = valStr.length > CUSTOM_PROPERTY_MAX_VALUE_LEN ? valStr.slice(0, CUSTOM_PROPERTY_MAX_VALUE_LEN) : valStr;
    count++;
  }
  return out;
}

export const PAPER_SIZES_MM: Record<PaperSizeName, { width: number; height: number }> = {
  A4: { width: 210, height: 297 },
  A3: { width: 297, height: 420 },
  A2: { width: 420, height: 594 },
  A1: { width: 594, height: 841 },
  A0: { width: 841, height: 1189 },
  Letter: { width: 215.9, height: 279.4 },
  // ark-tommer-forkert-01: US sheets keep their size (ANSI B is not A3, ANSI D is not A1).
  'ANSI B': { width: 279.4, height: 431.8 },
  'ANSI C': { width: 431.8, height: 558.8 },
  'ANSI D': { width: 558.8, height: 863.6 },
  ArchD: { width: 609.6, height: 914.4 },
};

export function defaultTextHeightForUnits(units: CadUnit = 'mm'): number {
  switch (units) {
    case 'in':
      return 0.125;
    case 'ft':
      return 0.3;
    case 'cm':
      return 0.35;
    case 'm':
      return 0.35;
    case 'mm':
    default:
      return 3.5;
  }
}

export function defaultOffsetDistance(units: CadUnit = 'mm'): number {
  switch (units) {
    case 'in':
      return 0.5;
    case 'ft':
      return 0.25;
    case 'cm':
      return 1;
    case 'm':
      return 0.5;
    case 'mm':
    default:
      return 10;
  }
}

export function defaultLengthenDelta(units: CadUnit = 'mm'): number {
  switch (units) {
    case 'in':
      return 1;
    case 'ft':
      return 1;
    case 'cm':
      return 2.5;
    case 'm':
      return 0.25;
    case 'mm':
    default:
      return 25;
  }
}

export function defaultCameraZoomForUnits(units: CadUnit = 'mm'): number {
  switch (units) {
    case 'in':
      return 40;
    case 'ft':
      return 30;
    case 'm':
      return 80;
    case 'cm':
      return 15;
    case 'mm':
    default:
      return 2.0;
  }
}

export function createDefaultSettings(units: CadUnit = 'mm'): DrawingSettings {
  const isIn = units === 'in';
  const isFt = units === 'ft';
  const isCm = units === 'cm';
  const isM = units === 'm';
  const s = isIn ? 0.05 : isFt ? 0.025 : isCm ? 0.1 : isM ? 0.01 : 1;
  return {
    units,
    precision: isIn || isFt || isM ? 3 : 2,
    gridVisible: true,
    gridSpacing: isIn ? 1 : isFt ? 1 : isCm ? 1 : isM ? 0.5 : 10,
    gridMajorEvery: 5,
    snapEnabled: false,
    snapSpacing: isIn ? 0.5 : isFt ? 0.25 : isCm ? 0.5 : isM ? 0.1 : 5,
    ortho: false,
    polar: true,
    polarAngleDeg: 45,
    osnapEnabled: true,
    osnapModes: {
      endpoint: true,
      midpoint: true,
      center: true,
      geometricCenter: true,
      quadrant: true,
      intersection: true,
      perpendicular: true,
      tangent: true,
      nearest: false,
      node: true,
      extension: true,
      parallel: false,
      insertion: true,
    },
    otrack: true,
    dynInput: true,
    showLineweights: false,
    ltscale: 1,
    pdmode: 34,
    pdsize: isIn ? 0.125 : Number((6 * s).toFixed(4)),
    filletRadius: isIn ? 0.25 : Number((10 * s).toFixed(4)),
    chamferDist1: isIn ? 0.25 : Number((10 * s).toFixed(4)),
    chamferDist2: isIn ? 0.25 : Number((10 * s).toFixed(4)),
    offsetDist: defaultOffsetDistance(units),
    hatchPattern: 'ANSI31',
    hatchScale: isIn ? 0.25 : isFt ? 0.1 : isCm ? 0.1 : isM ? 0.05 : 1,
    hatchAngle: 0,
    textHeight: defaultTextHeightForUnits(units),
    polygonSides: 6,
    donutInner: isIn ? 0.25 : Number((10 * s).toFixed(4)),
    donutOuter: isIn ? 0.5 : Number((20 * s).toFixed(4)),
    // SLOT previously borrowed the initial MLINE width. Keep its own default independent.
    slotWidth: isIn ? 0.5 : Number((20 * s).toFixed(4)),
    mlineWidth: isIn ? 6 : isFt ? 0.5 : isCm ? 15 : isM ? 0.15 : 150,
    mlineJustification: 'zero',
    wipeoutFrame: true,
  };
}

/**
 * Fallback settings for opening legacy files (.f2d, DXF, DWG, recovery) that omit explicit
 * textHeight/offsetDist fields, so existing drawings open identically to earlier versions.
 */
export function createLegacyImportSettings(units: CadUnit = 'mm'): DrawingSettings {
  const base = createDefaultSettings(units);
  if (units === 'in' || units === 'ft') return base;
  const s = units === 'cm' ? 0.1 : units === 'm' ? 0.01 : 1;
  return {
    ...base,
    offsetDist: Number((10 * s).toFixed(4)),
    textHeight: Number((12 * s).toFixed(4)),
  };
}

/**
 * Single source of truth for metric (mm) dimension text and arrow sizes across blank metric drawings,
 * the 1:1 Parts & Workshop template, and the 1:50 floor plan templates (paper sizes × scale).
 * Keep these values in this one place so future default-size updates apply everywhere consistently.
 */
export const METRIC_DIM_STYLE_DEFAULTS = {
  /** 1:1 blank metric drawings and Parts & Workshop (mm, 1:1) template (ISO 3098-1 / ISO 129-1). */
  standard1to1: {
    textHeight: 2.5,
    arrowSize: 2.5,
    extOffset: 0.625,
    extExtend: 1.25,
  },
  /** 1:50 floor plan sheets (paper sizes in mm; multiplied by dimStyle.scale = 50 -> 160 mm in model). */
  floorPlanPaper: {
    textHeight: 3.2,
    arrowSize: 2.0,
    extOffset: 1.2,
    extExtend: 1.6,
  },
} as const;

/**
 * Legacy fallback DimStyle used only when opening existing .f2d, DXF, DWG or recovery files that
 * omit explicit dimension sizing fields, keeping previously created drawings unchanged.
 */
export function createLegacyImportDimStyle(units: CadUnit = 'mm'): DimStyle {
  if (units === 'in' || units === 'ft') return createDefaultDimStyle(units);
  if (units === 'cm') {
    return {
      name: 'ISO-CM',
      textHeight: 1,
      arrowSize: 0.6,
      extOffset: 0.3,
      extExtend: 0.4,
      precision: 2,
      unitSuffix: '',
      scale: 1,
      tickStyle: 'arrow',
      textColor: 'BYLAYER',
      lineColor: 'BYLAYER',
    };
  }
  if (units === 'm') {
    return {
      name: 'ISO-M',
      textHeight: 0.1,
      arrowSize: 0.06,
      extOffset: 0.03,
      extExtend: 0.04,
      precision: 3,
      unitSuffix: '',
      scale: 1,
      tickStyle: 'arrow',
      textColor: 'BYLAYER',
      lineColor: 'BYLAYER',
    };
  }
  return {
    name: 'ISO-25',
    textHeight: 10,
    arrowSize: 6,
    extOffset: 3,
    extExtend: 4,
    precision: 2,
    unitSuffix: '',
    scale: 1,
    tickStyle: 'arrow',
    textColor: 'BYLAYER',
    lineColor: 'BYLAYER',
  };
}
export function createDefaultDimStyle(units: CadUnit = 'mm'): DimStyle {
  if (units === 'in') {
    return {
      name: 'ANSI-IN',
      textHeight: 0.125,
      arrowSize: 0.125,
      extOffset: 0.0625,
      extExtend: 0.125,
      precision: 3,
      unitSuffix: '',
      scale: 1,
      tickStyle: 'arrow',
      textColor: 'BYLAYER',
      lineColor: 'BYLAYER',
    };
  }
  if (units === 'ft') {
    return {
      name: 'ANSI-FT',
      textHeight: 0.25,
      arrowSize: 0.2,
      extOffset: 0.1,
      extExtend: 0.15,
      precision: 3,
      unitSuffix: '',
      scale: 1,
      tickStyle: 'arrow',
      textColor: 'BYLAYER',
      lineColor: 'BYLAYER',
    };
  }
  if (units === 'cm') {
    return {
      name: 'ISO-CM',
      textHeight: 0.25,
      arrowSize: 0.25,
      extOffset: 0.0625,
      extExtend: 0.125,
      precision: 2,
      unitSuffix: '',
      scale: 1,
      tickStyle: 'arrow',
      textColor: 'BYLAYER',
      lineColor: 'BYLAYER',
    };
  }
  if (units === 'm') {
    return {
      name: 'ISO-M',
      textHeight: 0.25,
      arrowSize: 0.25,
      extOffset: 0.0625,
      extExtend: 0.125,
      precision: 2,
      unitSuffix: '',
      scale: 1,
      tickStyle: 'arrow',
      textColor: 'BYLAYER',
      lineColor: 'BYLAYER',
    };
  }
  return {
    name: 'ISO-25',
    ...METRIC_DIM_STYLE_DEFAULTS.standard1to1,
    precision: 2,
    unitSuffix: '',
    scale: 1,
    tickStyle: 'arrow',
    textColor: 'BYLAYER',
    lineColor: 'BYLAYER',
  };
}

export function createDefaultLayers(): Layer[] {
  return [
    {
      name: '0',
      color: '#e6edf3',
      linetype: 'CONTINUOUS',
      lineweight: 0.25,
      visible: true,
      frozen: false,
      locked: false,
      printable: true,
      description: 'Default CAD Layer',
    },
    {
      name: 'DIMENSIONS',
      color: '#38bdf8',
      linetype: 'CONTINUOUS',
      lineweight: 0.18,
      visible: true,
      frozen: false,
      locked: false,
      printable: true,
      description: 'Dimensions & Annotations',
    },
    {
      name: 'CENTER',
      color: '#f87171',
      linetype: 'CENTER',
      lineweight: 0.18,
      visible: true,
      frozen: false,
      locked: false,
      printable: true,
      description: 'Centerlines & Axes',
    },
    {
      name: 'HIDDEN',
      color: '#fbbf24',
      linetype: 'HIDDEN',
      lineweight: 0.18,
      visible: true,
      frozen: false,
      locked: false,
      printable: true,
      description: 'Hidden Geometry',
    },
    {
      name: 'HATCH',
      color: '#94a3b8',
      linetype: 'CONTINUOUS',
      lineweight: 0.13,
      visible: true,
      frozen: false,
      locked: false,
      printable: true,
      description: 'Section Hatches & Fills',
    },
    {
      name: 'TEXT',
      color: '#4ade80',
      linetype: 'CONTINUOUS',
      lineweight: 0.25,
      visible: true,
      frozen: false,
      locked: false,
      printable: true,
      description: 'Labels & Callouts',
    },
    {
      name: 'DEFPOINTS',
      color: '#64748b',
      linetype: 'CONTINUOUS',
      lineweight: 0.13,
      visible: true,
      frozen: false,
      locked: false,
      printable: false,
      description: 'Non-printing Construction Geometry',
    },
  ];
}

/** The layers a new Desk2D drawing has besides 0. Tools that need one create it when it is missing. */
const STARTER_LAYERS = new Set(['DIMENSIONS', 'CENTER', 'HIDDEN', 'HATCH', 'TEXT', 'DEFPOINTS']);

/**
 * An opened DXF or DWG is read into a blank drawing. Leave out the starter layers the file did not have and nothing
 * uses, so the drawing keeps the layers it came with (also DEFPOINTS, gns-lag-blokke-01). Layer 0 stays.
 * `sourceLayers` are upper case.
 */
export function withoutUnusedStarterLayers(doc: CadDocument, sourceLayers: ReadonlySet<string>): Layer[] {
  const candidates = doc.layers.filter((l) => STARTER_LAYERS.has(l.name) && !sourceLayers.has(l.name.toUpperCase()));
  if (!candidates.length) return doc.layers;
  const used = new Set<string>([doc.currentLayer.toUpperCase()]);
  const scan = (list: readonly CadEntity[] | undefined, depth = 0): void => {
    if (!list || depth > 16) return;
    for (const e of list) {
      used.add((e.layer || '0').toUpperCase());
      const nested = (e as { entities?: unknown }).entities;
      if (Array.isArray(nested)) scan(nested as CadEntity[], depth + 1);
    }
  };
  scan(doc.entities);
  for (const layout of doc.layouts) scan(layout.paperEntities);
  for (const block of Object.values(doc.blocks)) {
    scan(block.entities);
    for (const ad of block.attDefs ?? []) if (ad.layer) used.add(ad.layer.toUpperCase());
  }
  const drop = new Set(candidates.filter((l) => !used.has(l.name.toUpperCase())));
  return drop.size ? doc.layers.filter((l) => !drop.has(l)) : doc.layers;
}

export function createDefaultLayouts(units: CadUnit = 'mm'): LayoutConfig[] {
  const isImp = units === 'in' || units === 'ft';
  const sz1: PaperSizeName = isImp ? 'ArchD' : 'A3';
  const sz2: PaperSizeName = isImp ? 'Letter' : 'A4';
  return [
    {
      id: 'layout-1',
      name: `Layout 1 (${sz1})`,
      paperSize: sz1,
      orientation: 'landscape',
      scale: 0,
      monochrome: false,
      showTitleBlock: true,
      title: 'UNTITLED DRAWING',
      // Empty title-block fields: never print demo text ("Desk2D User / DWG-001 / Rev A") on a real sheet.
      author: '',
      drawingNumber: '',
      revision: '',
    },
    {
      id: 'layout-2',
      name: `Layout 2 (${sz2})`,
      paperSize: sz2,
      orientation: 'landscape',
      scale: 0,
      // The same as Layout 1 (ark-sorthvid-standard): a PDF of both sheets must not come out half in black and white.
      monochrome: false,
      showTitleBlock: true,
      title: 'UNTITLED DRAWING',
      // Empty title-block fields: never print demo text ("Desk2D User / DWG-001 / Rev A") on a real sheet.
      author: '',
      drawingNumber: '',
      revision: '',
    },
  ];
}

export function createDefaultTextStyles(): TextStyle[] {
  return [
    { name: 'Standard', fontFamily: 'sans', height: 0, widthFactor: 1, obliqueDeg: 0, bold: false, italic: false },
    { name: 'Technical', fontFamily: 'mono', height: 0, widthFactor: 0.95, obliqueDeg: 0, bold: false, italic: false },
    { name: 'Title', fontFamily: 'sans', height: 0, widthFactor: 1.05, obliqueDeg: 0, bold: true, italic: false },
    { name: 'Architectural', fontFamily: 'serif', height: 0, widthFactor: 1, obliqueDeg: 0, bold: false, italic: false },
  ];
}

export function createBlankDocument(name = 'Drawing1', units: CadUnit = 'mm'): CadDocument {
  const now = new Date().toISOString();
  const defDim = createDefaultDimStyle(units);
  const archTextH = Number((defDim.textHeight * 1.2).toFixed(4));
  const archArrow = Number((defDim.arrowSize * 0.85).toFixed(4));
  const tolUpper = units === 'in' ? 0.005 : units === 'm' ? 0.001 : units === 'cm' ? 0.005 : 0.05;
  const initZoom = defaultCameraZoomForUnits(units);
  return {
    id: `doc-${Math.random().toString(36).slice(2, 10)}`,
    name,
    version: '4.0.0',
    entities: [],
    layers: createDefaultLayers(),
    currentLayer: '0',
    blocks: {},
    dimStyle: defDim,
    dimStyles: [
      defDim,
      { ...defDim, name: 'ARCH-TICK', tickStyle: 'archtick', textHeight: archTextH, arrowSize: archArrow },
      { ...defDim, name: 'MECH-TOL', tickStyle: 'arrow', precision: 3, toleranceMode: 'symmetrical', toleranceUpper: tolUpper },
    ],
    textStyles: createDefaultTextStyles(),
    currentTextStyle: 'Standard',
    layerStates: [],
    groups: {},
    constraints: [],
    parameters: [],
    traces: [],
    activeTraceId: null,
    ctbTable: [],
    customAliases: {},
    tiledVports: 'single',
    settings: createDefaultSettings(units),
    layouts: createDefaultLayouts(units),
    activeSpace: 'model',
    camera: { x: 0, y: 0, zoom: initZoom },
    ucs: { origin: { x: 0, y: 0 }, rotation: 0 },
    namedViews: [],
    createdAt: now,
    modifiedAt: now,
  };
}
