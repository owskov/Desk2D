import { getTauriInvoke } from './appPreferences';
import { COMMAND_CATALOG, CommandMeta, resolveCommandName } from './commands';
import {
  FeatureGroupId,
  getPreviewGateForCommand,
  isCommandVisibleInUi,
  isFeatureEnabled,
  RibbonTabId,
} from './featureRegistry';
import { AppLanguage, tUi } from './i18n';

export type RibbonCommandLocationKind = 'qat' | RibbonTabId;

export interface RibbonCommandLocation {
  readonly location: RibbonCommandLocationKind;
  readonly feature?: FeatureGroupId;
  readonly requiresAi?: boolean;
}

export interface FormattedCommandHint {
  /** Canonical command name (e.g. 'LINE', 'UNDO'). */
  readonly cmd: string;
  /** Natural-cased command string shown to the user (e.g. 'Line', 'PLine', 'Rectang', 'U'). */
  readonly displayName: string;
  /** Leading slice of `displayName` to bold when the chosen alias is a strict prefix (e.g. 'L', 'PL', 'Rec'). */
  readonly boldPrefix: string;
  /** Remainder of `displayName` after `boldPrefix` (e.g. 'ine', 'tang'), or full `displayName` if non-prefix. */
  readonly remainder: string;
  /** Non-prefix alias to display beside `displayName` (e.g. 'X' for Explode, 'DLI' for DimLinear), or null. */
  readonly separateAlias: string | null;
  /** Primary short alias chosen for teaching (prefix or separate), or null if none shorter exists. */
  readonly primaryAlias: string | null;
  /** True if typing `cmd` itself resolves back to `cmd` under current `customAliases`. */
  readonly canTypeFullName: boolean;
  /** Optional keyboard shortcut from catalog (e.g. 'Ctrl+Z', 'Ctrl+P', 'F1'). */
  readonly shortcut: string | null;
}

const CATALOG_BY_NAME = new Map<string, CommandMeta>(
  COMMAND_CATALOG.map((meta) => [meta.name.toUpperCase(), meta]),
);

/**
 * Natural human-readable casing for CLI command names so bold prefixes like
 * **L**ine, **PL**ine, **Rec**tang, **Tr**im read cleanly without mid-word ALLCAPS.
 */
const COMMAND_DISPLAY_NAMES: Readonly<Record<string, string>> = {
  LINE: 'Line',
  PLINE: 'PLine',
  MLINE: 'MLine',
  XLINE: 'XLine',
  RECTANG: 'Rectang',
  MTEXT: 'MText',
  ARCTEXT: 'ArcText',
  MATCHPROP: 'MatchProp',
  DRAWORDER: 'DrawOrder',
  DIMLINEAR: 'DimLinear',
  SMARTDIM: 'Smart Dimension',
  DIMALIGNED: 'DimAligned',
  DIMANGULAR: 'DimAngular',
  DIMRADIUS: 'DimRadius',
  DIMDIAMETER: 'DimDiameter',
  DIMARC: 'DimArc',
  DIMORDINATE: 'DimOrdinate',
  DIMCONTINUE: 'DimContinue',
  DIMBASELINE: 'DimBaseline',
  DIMJOGGED: 'DimJogged',
  DIMSPACE: 'DimSpace',
  DIMSTYLE: 'DimStyle',
  QDIM: 'QDim',
  QSELECT: 'QSelect',
  CENTERMARK: 'CenterMark',
  CENTERLINE: 'CenterLine',
  BOLTHOLES: 'BoltHoles',
  PDFIMPORT: 'PDFImport',
  PDFATTACH: 'PDFAttach',
  PDFCLIP: 'PDFClip',
  SVGIMPORT: 'SVGImport',
  AIIMPORT: 'AIImport',
  AILASER: 'AILaser',
  LASERHEAL: 'LaserHeal',
  IMAGEATTACH: 'ImageAttach',
  IMAGECLIP: 'ImageClip',
  IMAGETRACE: 'ImageTrace',
  IMPORTPOINTS: 'ImportPoints',
  STDPART: 'StdPart',
  GEAR: 'Gear',
  REVCLOUD: 'RevCloud',
  HATCHLEAKS: 'Hatch Leaks',
  BEDIT: 'BEdit',
  BSAVE: 'BSave',
  BCLOSE: 'BClose',
  WBLOCK: 'WBlock',
  ATTDEF: 'AttDef',
  ATTEDIT: 'AttEdit',
  ATTSYNC: 'AttSync',
  DWGOUT: 'DWGOut',
  DXFOUT: 'DXFOut',
  SVGOUT: 'SVGOut',
  GCODEOUT: 'GCodeOut',
  ENGRAVETEXT: 'EngraveText',
  LASERCLEAN: 'LaserClean',
  UNFOLD: 'Unfold',
  FINGERBOX: 'FingerBox',
  GEOMDOCTOR: 'GeomDoctor',
  DOGBONE: 'DogBone',
  KERFCOMP: 'KerfComp',
  CUTLIST: 'CutList',
  TILEDPLOT: 'TiledPlot',
  EXPORTALLPDF: 'ExportAllPDF',
  BATCHEXPORT: 'BatchExport',
  SPLITPARTS: 'SplitParts',
  SAVEAS: 'SaveAs',
  SAVEALL: 'SaveAll',
  RENAMEDWG: 'RenameDWG',
  DUPLICATETAB: 'DuplicateTab',
  CLOSEOTHERS: 'CloseOthers',
  CLOSEALL: 'CloseAll',
  SHEETSET: 'SheetSet',
  ETRANSMIT: 'eTransmit',
  DWGCOMPARE: 'DWGCompare',
  DATAEXTRACTION: 'DataExtraction',
  TOOLPALETTES: 'ToolPalettes',
  WALLOPENING: 'WallOpening',
  ROOMTAG: 'RoomTag',
  MAKERAIL: 'MakeRail',
  WIRECONNECT: 'WireConnect',
  WIREREPORT: 'WireReport',
  AUTOWIRENUM: 'AutoWireNum',
  MEASUREGEOM: 'MeasureGeom',
  ISOLATEOBJECTS: 'IsolateObjects',
  HIDEOBJECTS: 'HideObjects',
  UNISOLATEOBJECTS: 'UnisolateObjects',
  LAYERSTATE: 'LayerState',
  CANNOSCALE: 'CAnnoScale',
  DIMLUNIT: 'DimLunit',
  DIMSCALE: 'DimScale',
  DATALINK: 'DataLink',
  DIMBREAK: 'DimBreak',
  DIMINSPECT: 'DimInspect',
  DIMAUTOSPACE: 'DimAutoSpace',
  MLEADERALIGN: 'MLeaderAlign',
  TCOUNT: 'TCount',
  STROKEFONT: 'StrokeFont',
  WORKSHEET: 'Worksheet',
  SECTIONSTYLE: 'SectionStyle',
  APPLOAD: 'AppLoad',
  JSRUN: 'JsRun',
  ...(((typeof __FREE2DCAD_ENABLE_AI__ !== 'undefined' ? __FREE2DCAD_ENABLE_AI__ : true) || (typeof __DESK2D_ENABLE_MCP__ !== 'undefined' && __DESK2D_ENABLE_MCP__)) ? { AICHAT: 'AIChat' } : {}),
  ...((typeof __DESK2D_ENABLE_MCP__ !== 'undefined' ? __DESK2D_ENABLE_MCP__ : true) ? { AICONNECT: 'AIConnect', AISCRIPT: 'AIScript' } : {}),
  ALIASEDIT: 'AliasEdit',
  TXTEXP: 'TxtExp',
  TCASE: 'TCase',
  SUPERHATCH: 'SuperHatch',
  NCOPY: 'NCopy',
  ISOPROJECT: 'IsoProject',
  ISOLINK: 'IsoLink',
  SPLINECV: 'SplineCV',
  ELLIPSEARC: 'EllipseArc',
  BREAKATPOINT: 'BreakAtPoint',
  SELECTSIMILAR: 'SelectSimilar',
  CONSTRAINTINFER: 'ConstraintInfer',
  DOFCHECK: 'DOFCheck',
  AUTOCONSTRAINT: 'AutoConstraint',
  GEOMCONSTRAINT: 'GeomConstraint',
  DIMCONSTRAINT: 'DimConstraint',
  DELCONSTRAINT: 'DelConstraint',
  GCCOINCIDENT: 'GCCoincident',
  GCHORIZONTAL: 'GCHorizontal',
  GCVERTICAL: 'GCVertical',
  GCPERPENDICULAR: 'GCPerpendicular',
  GCPARALLEL: 'GCParallel',
  GCTANGENT: 'GCTangent',
  GCCONCENTRIC: 'GCConcentric',
  GCEQUAL: 'GCEqual',
  GCFIX: 'GCFix',
  GCCOLLINEAR: 'GCCollinear',
  GCSYMMETRIC: 'GCSymmetric',
  GCSMOOTH: 'GCSmooth',
  SKETCHDIM: 'SketchDim',
  DCDISTANCE: 'DCDistance',
  DCHORIZ: 'DCHoriz',
  DCVERT: 'DCVert',
  DCRADIUS: 'DCRadius',
  DCDIAMETER: 'DCDiameter',
  DCANGLE: 'DCAngle',
  ZE: 'ZE',
  ZW: 'ZW',
  ZA: 'ZA',
  UCS: 'UCS',
  ID: 'ID',
  CAL: 'Cal',
  U: 'U',
  VPORTS: 'VPorts',
  ISOPLANE: 'IsoPlane',
  ACADEMY: 'Academy',
  QUICKBAR: 'Quick Bar',
  TEXTSCR: 'TextScr',
  GRAPHSCR: 'GraphScr',
  UNGROUP: 'Ungroup',
  XREF: 'Xref',
  XATTACH: 'XAttach',
  XCLIP: 'XClip',
  XBIND: 'XBind',
  DYNBLOCKEDITOR: 'DynBlockEditor',
  RENAMEANONBLOCKS: 'RenameAnonBlocks',
  FINDBLOCKS: 'FindBlocks',
  RENAME: 'Rename',
};

export function formatCommandDisplayName(cmdUpper: string): string {
  const mapped = COMMAND_DISPLAY_NAMES[cmdUpper];
  if (mapped) return mapped;
  if (cmdUpper.length <= 2) return cmdUpper;
  return cmdUpper.charAt(0) + cmdUpper.slice(1).toLowerCase();
}

/**
 * Single source of truth for which Ribbon tabs and QAT/topbar locations expose each command.
 * Enforced against `src/components/Ribbon.tsx` by an automated Vitest drift test.
 */
export const RIBBON_COMMAND_LOCATIONS: Readonly<Record<string, readonly RibbonCommandLocation[]>> = {
  // QAT & Topbar
  NEW: [{ location: 'qat' }],
  SAVE: [{ location: 'qat' }],
  DWGOUT: [{ location: 'qat' }, { location: 'output' }],
  PLOT: [{ location: 'qat' }, { location: 'output' }],
  U: [{ location: 'qat' }],
  REDO: [{ location: 'qat' }],
  OPTIONS: [{ location: 'qat' }],
  HELP: [{ location: 'qat' }],
  FEEDBACK: [{ location: 'qat' }],
  ...(((typeof __FREE2DCAD_ENABLE_AI__ !== 'undefined' ? __FREE2DCAD_ENABLE_AI__ : true) || (typeof __DESK2D_ENABLE_MCP__ !== 'undefined' && __DESK2D_ENABLE_MCP__))
    ? {
        AICHAT: [
          { location: 'qat', feature: 'experimental_ai', requiresAi: true },
          { location: 'tools', feature: 'experimental_ai', requiresAi: true },
        ],
      }
    : {}),
  ...((typeof __DESK2D_ENABLE_MCP__ !== 'undefined' ? __DESK2D_ENABLE_MCP__ : true)
    ? {
        AICONNECT: [{ location: 'tools' as const, feature: 'experimental_ai' as const, requiresAi: true }],
        AISCRIPT: [{ location: 'tools' as const, feature: 'experimental_ai' as const, requiresAi: true }],
      }
    : {}),

  // Home — Draw
  LINE: [{ location: 'home' }],
  PLINE: [{ location: 'home' }],
  CIRCLE: [{ location: 'home' }],
  ARC: [{ location: 'home' }],
  RECTANG: [{ location: 'home' }],
  SKETCH: [{ location: 'home', feature: 'regions_boolean_curves' }],
  SPLINECV: [{ location: 'home', feature: 'regions_boolean_curves' }],
  ELLIPSEARC: [{ location: 'home', feature: 'regions_boolean_curves' }],
  BLEND: [{ location: 'home', feature: 'regions_boolean_curves' }],
  SPIRAL: [{ location: 'home', feature: 'regions_boolean_curves' }],
  POLYGON: [{ location: 'home' }],
  ELLIPSE: [{ location: 'home' }],
  SPLINE: [{ location: 'home' }],
  HATCH: [{ location: 'home' }, { location: 'insert' }],
  POINT: [{ location: 'home' }],
  MLINE: [{ location: 'home' }],
  BOUNDARY: [{ location: 'home' }, { location: 'insert' }],
  WIPEOUT: [{ location: 'home' }],
  DONUT: [{ location: 'home' }],
  XLINE: [{ location: 'home' }],
  RAY: [{ location: 'home' }],

  // Home — Modify
  MOVE: [{ location: 'home' }],
  COPY: [{ location: 'home' }],
  STRETCH: [{ location: 'home' }],
  ROTATE: [{ location: 'home' }],
  MIRROR: [{ location: 'home' }],
  SCALE: [{ location: 'home' }],
  BREAK: [{ location: 'home' }],
  ALIGN: [{ location: 'home' }],
  DIVIDE: [{ location: 'home' }],
  MEASURE: [{ location: 'home' }],
  TRIM: [{ location: 'home' }],
  EXTEND: [{ location: 'home' }],
  OFFSET: [{ location: 'home' }],
  FILLET: [{ location: 'home' }],
  CHAMFER: [{ location: 'home' }],
  ARRAY: [{ location: 'home' }],
  JOIN: [{ location: 'home' }],
  EXPLODE: [{ location: 'home' }, { location: 'insert' }],
  LENGTHEN: [{ location: 'home' }],
  MATCHPROP: [{ location: 'home' }],
  OVERKILL: [{ location: 'home' }, { location: 'output' }],
  ERASE: [{ location: 'home' }],
  DRAWORDER: [{ location: 'home' }],

  // Home — Annotate / Layers & Blocks / Utilities
  TEXT: [{ location: 'home' }, { location: 'annotate' }],
  DIMLINEAR: [{ location: 'home' }, { location: 'annotate' }],
  SMARTDIM: [{ location: 'annotate' }],
  LEADER: [{ location: 'home' }, { location: 'annotate' }],
  REVCLOUD: [{ location: 'annotate' }],
  TABLE: [
    { location: 'home', feature: 'advanced_annotate_gdt' },
    { location: 'annotate', feature: 'advanced_annotate_gdt' },
  ],
  FIND: [{ location: 'home' }, { location: 'annotate' }],
  LAYER: [{ location: 'home' }, { location: 'view' }],
  LINETYPE: [{ location: 'home' }],
  BLOCK: [{ location: 'home' }, { location: 'insert' }],
  INSERT: [{ location: 'home' }, { location: 'insert' }],
  RENAME: [{ location: 'insert' }],
  DIST: [{ location: 'home' }, { location: 'view' }],
  AREA: [{ location: 'home' }, { location: 'view' }],
  CAL: [{ location: 'home' }, { location: 'view' }],
  GROUP: [{ location: 'home' }],
  UNGROUP: [{ location: 'home' }],
  QSELECT: [{ location: 'home' }],

  // Insert
  SCALEBAR: [{ location: 'insert', feature: 'symbol_library' }],
  NORTHARROW: [{ location: 'insert', feature: 'symbol_library' }],
  TOOLPALETTES: [{ location: 'insert', feature: 'symbol_library' }, { location: 'home', feature: 'symbol_library' }],
  BEDIT: [{ location: 'insert', feature: 'advanced_blocks_xref' }],
  ATTDEF: [{ location: 'insert', feature: 'advanced_blocks_xref' }],
  ATTEDIT: [{ location: 'insert', feature: 'advanced_blocks_xref' }],
  ATTSYNC: [{ location: 'insert', feature: 'advanced_blocks_xref' }],
  DYNBLOCKEDITOR: [{ location: 'insert', feature: 'advanced_blocks_xref' }],
  RENAMEANONBLOCKS: [{ location: 'insert', feature: 'advanced_blocks_xref' }],
  FINDBLOCKS: [{ location: 'insert', feature: 'find_blocks' }],
  WBLOCK: [{ location: 'insert', feature: 'advanced_blocks_xref' }],
  GRADIENT: [{ location: 'insert', feature: 'regions_boolean_curves' }],
  REGION: [{ location: 'insert', feature: 'regions_boolean_curves' }],
  UNION: [{ location: 'home', feature: 'regions_boolean_curves' }, { location: 'insert', feature: 'regions_boolean_curves' }],
  SUBTRACT: [{ location: 'home', feature: 'regions_boolean_curves' }, { location: 'insert', feature: 'regions_boolean_curves' }],
  INTERSECT: [{ location: 'insert', feature: 'regions_boolean_curves' }],
  SUPERHATCH: [{ location: 'insert', feature: 'regions_boolean_curves' }],
  HATCHLEAKS: [{ location: 'insert' }],
  XREF: [{ location: 'insert', feature: 'advanced_blocks_xref' }],
  XATTACH: [{ location: 'insert', feature: 'advanced_blocks_xref' }],
  XCLIP: [{ location: 'insert', feature: 'advanced_blocks_xref' }],
  XBIND: [{ location: 'insert', feature: 'advanced_blocks_xref' }],
  PDFIMPORT: [{ location: 'insert' }],
  IMAGEATTACH: [{ location: 'insert' }],
  PDFATTACH: [{ location: 'insert' }],
  PDFCLIP: [{ location: 'insert' }],
  SVGIMPORT: [{ location: 'insert' }],
  AIIMPORT: [{ location: 'insert' }],
  AILASER: [{ location: 'tools' }, { location: 'output' }],
  LASERHEAL: [{ location: 'output', feature: 'laser_heal' }],
  IMAGECLIP: [{ location: 'insert' }],
  IMAGETRACE: [{ location: 'insert' }],
  IMPORTPOINTS: [{ location: 'insert' }],
  STDPART: [{ location: 'insert' }],
  GEAR: [{ location: 'insert' }],

  // Annotate
  // Home › Floor Plan (with Wall = MLINE and Door / Window = TOOLPALETTES on Doors & Windows)
  WALLOPENING: [{ location: 'home', feature: 'symbol_library' }],
  ROOMTAG: [{ location: 'home', feature: 'symbol_library' }],
  MAKERAIL: [{ location: 'annotate', feature: 'symbol_library' }],
  WIRECONNECT: [{ location: 'annotate', feature: 'symbol_library' }],
  WIREREPORT: [{ location: 'annotate', feature: 'symbol_library' }],
  AUTOWIRENUM: [{ location: 'annotate', feature: 'symbol_library' }],
  MTEXT: [{ location: 'annotate' }],
  TOLERANCE: [{ location: 'annotate', feature: 'advanced_annotate_gdt' }],
  FIELD: [{ location: 'annotate', feature: 'advanced_annotate_gdt' }],
  DATALINK: [{ location: 'annotate', feature: 'advanced_annotate_gdt' }],
  ARCTEXT: [{ location: 'annotate', feature: 'advanced_annotate_gdt' }],
  DIMALIGNED: [{ location: 'annotate' }],
  DIMEDIT: [{ location: 'annotate' }],
  DIMANGULAR: [{ location: 'annotate' }],
  DIMRADIUS: [{ location: 'annotate' }],
  DIMDIAMETER: [{ location: 'annotate' }],
  QDIM: [{ location: 'annotate', feature: 'advanced_annotate_gdt' }],
  DIMARC: [{ location: 'annotate' }],
  DIMORDINATE: [{ location: 'annotate' }],
  DIMCONTINUE: [{ location: 'annotate' }],
  DIMBASELINE: [{ location: 'annotate' }],
  DIMJOGGED: [{ location: 'annotate', feature: 'advanced_annotate_gdt' }],
  CENTERMARK: [{ location: 'annotate' }],
  CENTERLINE: [{ location: 'annotate' }],
  BOLTHOLES: [{ location: 'annotate' }],
  DIMSPACE: [{ location: 'annotate', feature: 'advanced_annotate_gdt' }],
  STYLE: [{ location: 'annotate', feature: 'annotation_styles_qa' }],
  SPELL: [{ location: 'annotate', feature: 'annotation_styles_qa' }],
  CANNOSCALE: [{ location: 'annotate', feature: 'advanced_annotate_gdt' }],
  DIMBREAK: [{ location: 'annotate', feature: 'advanced_annotate_gdt' }],
  DIMINSPECT: [{ location: 'annotate', feature: 'advanced_annotate_gdt' }],
  DIMAUTOSPACE: [{ location: 'annotate', feature: 'advanced_annotate_gdt' }],
  MLEADERALIGN: [{ location: 'annotate', feature: 'advanced_annotate_gdt' }],
  TCOUNT: [{ location: 'annotate', feature: 'advanced_annotate_gdt' }],
  STROKEFONT: [{ location: 'annotate', feature: 'advanced_annotate_gdt' }],
  WORKSHEET: [{ location: 'annotate', feature: 'advanced_annotate_gdt' }],
  DIMSTYLE: [{ location: 'annotate', feature: 'annotation_styles_qa' }],
  SECTIONSTYLE: [{ location: 'annotate', feature: 'advanced_annotate_gdt' }],

  // Parametric
  CONSTRAINTINFER: [{ location: 'parametric', feature: 'parametric_constraints' }],
  DOFCHECK: [{ location: 'parametric', feature: 'parametric_constraints' }],
  GCCOINCIDENT: [{ location: 'parametric', feature: 'parametric_constraints' }],
  GCHORIZONTAL: [{ location: 'parametric', feature: 'parametric_constraints' }],
  GCVERTICAL: [{ location: 'parametric', feature: 'parametric_constraints' }],
  GCPERPENDICULAR: [{ location: 'parametric', feature: 'parametric_constraints' }],
  GCPARALLEL: [{ location: 'parametric', feature: 'parametric_constraints' }],
  GCTANGENT: [{ location: 'parametric', feature: 'parametric_constraints' }],
  GCCONCENTRIC: [{ location: 'parametric', feature: 'parametric_constraints' }],
  GCEQUAL: [{ location: 'parametric', feature: 'parametric_constraints' }],
  GCFIX: [{ location: 'parametric', feature: 'parametric_constraints' }],
  GCCOLLINEAR: [{ location: 'parametric', feature: 'parametric_constraints' }],
  GCSYMMETRIC: [{ location: 'parametric', feature: 'parametric_constraints' }],
  GCSMOOTH: [{ location: 'parametric', feature: 'parametric_constraints' }],
  SKETCHDIM: [{ location: 'parametric', feature: 'sketch_dimensions' }],
  DCDISTANCE: [{ location: 'parametric', feature: 'parametric_constraints' }],
  DCHORIZ: [{ location: 'parametric', feature: 'parametric_constraints' }],
  DCVERT: [{ location: 'parametric', feature: 'parametric_constraints' }],
  DCRADIUS: [{ location: 'parametric', feature: 'parametric_constraints' }],
  DCDIAMETER: [{ location: 'parametric', feature: 'parametric_constraints' }],
  DCANGLE: [{ location: 'parametric', feature: 'parametric_constraints' }],
  AUTOCONSTRAINT: [{ location: 'parametric', feature: 'parametric_constraints' }],
  PARAMETERS: [{ location: 'parametric', feature: 'parametric_constraints' }],
  GEOMCONSTRAINT: [{ location: 'parametric', feature: 'parametric_constraints' }],
  DIMCONSTRAINT: [{ location: 'parametric', feature: 'parametric_constraints' }],
  DELCONSTRAINT: [{ location: 'parametric', feature: 'parametric_constraints' }],

  // View
  ZE: [{ location: 'view' }],
  ZW: [{ location: 'view' }],
  VIEW: [{ location: 'view' }],
  UCS: [{ location: 'view' }],
  ISOPLANE: [{ location: 'view', feature: 'view_drafting_aids' }],
  VPORTS: [{ location: 'view', feature: 'view_drafting_aids' }],
  REGEN: [{ location: 'view' }],
  PROPERTIES: [{ location: 'view' }],
  TRACE: [{ location: 'view', feature: 'compare_data_qa' }],
  ACADEMY: [{ location: 'view', feature: 'academy_mode' }],
  QUICKBAR: [{ location: 'view', feature: 'quick_band' }],
  ISOLATEOBJECTS: [{ location: 'view' }],
  HIDEOBJECTS: [{ location: 'view' }],
  UNISOLATEOBJECTS: [{ location: 'view' }],
  MEASUREGEOM: [{ location: 'view' }],
  ID: [{ location: 'view' }],
  LIST: [{ location: 'view' }],
  LAYERSTATE: [{ location: 'view', feature: 'sheets_publish_packaging' }],

  // Tools
  APPLOAD: [{ location: 'tools', feature: 'automation_scripting' }],
  SCRIPT: [{ location: 'tools', feature: 'automation_scripting' }],
  JSRUN: [{ location: 'tools', feature: 'automation_scripting' }],
  DWGCOMPARE: [{ location: 'tools', feature: 'compare_data_qa' }],
  COUNT: [{ location: 'tools', feature: 'compare_data_qa' }],
  DATAEXTRACTION: [{ location: 'tools', feature: 'compare_data_qa' }],
  NEST: [
    { location: 'output', feature: 'nesting_2d' },
    { location: 'tools', feature: 'nesting_2d' },
  ],
  NESTREMNANT: [
    { location: 'output', feature: 'nesting_remnant' },
    { location: 'tools', feature: 'nesting_remnant' },
  ],
  AUDIT: [{ location: 'tools', feature: 'compare_data_qa' }],
  PREEXPORTAUDIT: [{ location: 'tools', feature: 'compare_data_qa' }],
  SHAREVIEWER: [{ location: 'tools', feature: 'compare_data_qa' }],
  IMPORTREDLINES: [{ location: 'tools', feature: 'compare_data_qa' }],
  BREAKATPOINT: [{ location: 'poweredit', feature: 'power_edit_tools' }],
  REVERSE: [{ location: 'poweredit', feature: 'power_edit_tools' }],
  OOPS: [{ location: 'poweredit', feature: 'power_edit_tools' }],
  LASSO: [{ location: 'poweredit', feature: 'power_edit_tools' }],
  FENCE: [{ location: 'poweredit', feature: 'power_edit_tools' }],
  SELECTSIMILAR: [{ location: 'poweredit', feature: 'power_edit_tools' }],
  TXTEXP: [{ location: 'poweredit', feature: 'power_edit_tools' }],
  BURST: [{ location: 'poweredit', feature: 'power_edit_tools' }],
  TCASE: [{ location: 'poweredit', feature: 'power_edit_tools' }],
  // Power Edit tools (preview group power_edit_tools) — Power Edit tab.
  SPLINEDIT: [{ location: 'poweredit', feature: 'power_edit_tools' }],
  SELLAYER: [{ location: 'poweredit', feature: 'power_edit_tools' }],
  SELOPENCRV: [{ location: 'poweredit', feature: 'power_edit_tools' }],
  SELCLOSED: [{ location: 'poweredit', feature: 'power_edit_tools' }],
  SELDUPLICATES: [{ location: 'poweredit', feature: 'power_edit_tools' }],
  SELZERO: [{ location: 'poweredit', feature: 'power_edit_tools' }],
  GOTOURL: [{ location: 'poweredit', feature: 'power_edit_tools' }],
  PURE2D: [{ location: 'poweredit', feature: 'power_edit_tools' }],
  SYMOFFSET: [{ location: 'poweredit', feature: 'power_edit_tools' }],
  MIDLINE: [{ location: 'poweredit', feature: 'power_edit_tools' }],
  SLOT: [{ location: 'poweredit', feature: 'power_edit_tools' }],
  SLOTEQUAL: [{ location: 'poweredit', feature: 'power_edit_tools' }],
  RESTORECORNER: [{ location: 'poweredit', feature: 'power_edit_tools' }],
  FILLETRAD: [{ location: 'poweredit', feature: 'power_edit_tools' }],
  MSTRETCH: [{ location: 'poweredit', feature: 'power_edit_tools' }],
  ARRAYEDIT: [{ location: 'poweredit', feature: 'power_edit_tools' }],
  CALIBRATE: [{ location: 'poweredit', feature: 'power_edit_tools' }, { location: 'home' }],
  SIMPLIFYCURVES: [{ location: 'poweredit', feature: 'power_edit_tools' }],
  FLATTEN: [{ location: 'poweredit', feature: 'power_edit_tools' }],
  NCOPY: [{ location: 'poweredit', feature: 'power_edit_tools' }],
  ISOPROJECT: [{ location: 'poweredit', feature: 'power_edit_tools' }],
  ISOLINK: [{ location: 'poweredit', feature: 'linked_iso_views' }],
  ALIASEDIT: [{ location: 'tools', feature: 'automation_scripting' }],

  // Output
  LAYOUT: [{ location: 'output', feature: 'sheets_publish_packaging' }],
  EXPORTALLPDF: [{ location: 'output' }],
  TILEDPLOT: [{ location: 'output' }],
  BATCHEXPORT: [{ location: 'output' }],
  SPLITPARTS: [{ location: 'output', feature: 'split_parts' }, { location: 'tools', feature: 'split_parts' }],
  SHEETSET: [{ location: 'output', feature: 'sheets_publish_packaging' }],
  ETRANSMIT: [{ location: 'output', feature: 'sheets_publish_packaging' }],
  PUBLISH: [{ location: 'output', feature: 'sheets_publish_packaging' }],
  DXFOUT: [{ location: 'output' }],
  SVGOUT: [{ location: 'output' }],
  TEMPLATE: [{ location: 'output', feature: 'sheets_publish_packaging' }],
  MVIEW: [{ location: 'output', feature: 'sheets_publish_packaging' }],
  PAGESETUP: [{ location: 'output', feature: 'sheets_publish_packaging' }],
  VPLAYER: [{ location: 'output', feature: 'sheets_publish_packaging' }],
  PLOTSTYLE: [{ location: 'output', feature: 'sheets_publish_packaging' }],
  SAVEGIT: [{ location: 'output', feature: 'sheets_publish_packaging' }],
  DWGOUTMODERN: [{ location: 'output', feature: 'sheets_publish_packaging' }],
  GCODEOUT: [{ location: 'output', feature: 'cam_nesting' }],
  ENGRAVETEXT: [{ location: 'output', feature: 'dxf_engrave_filename' }],
  LASERCLEAN: [{ location: 'output', feature: 'dxf_laser_cleanup' }],
  UNFOLD: [{ location: 'output', feature: 'sheet_unfold' }],
  FINGERBOX: [{ location: 'output', feature: 'laser_box_maker' }],
  GEOMDOCTOR: [{ location: 'output', feature: 'cam_nesting' }],
  DOGBONE: [{ location: 'output', feature: 'cam_nesting' }],
  KERFCOMP: [{ location: 'output', feature: 'cam_nesting' }],
  CUTLIST: [{ location: 'output', feature: 'cam_nesting' }],
  PURGE: [{ location: 'output' }],
  UNITS: [{ location: 'output' }],
};

function isLocationVisible(
  entry: RibbonCommandLocation,
  showPreviewFeatures: boolean,
  aiEnabled: boolean,
  visibleTabs?: readonly RibbonTabId[],
): boolean {
  if (entry.requiresAi && !aiEnabled) return false;
  if (entry.feature && !isFeatureEnabled(entry.feature, showPreviewFeatures)) return false;
  if (entry.location !== 'qat' && visibleTabs && !visibleTabs.includes(entry.location)) return false;
  return true;
}

/** Check whether `cmdName` currently has at least one visible button in the Ribbon or QAT. */
export function hasVisibleRibbonLocation(
  cmdName: string,
  showPreviewFeatures: boolean,
  aiEnabled: boolean,
  visibleTabs?: readonly RibbonTabId[],
): boolean {
  const entries = RIBBON_COMMAND_LOCATIONS[cmdName.toUpperCase()];
  if (!entries || entries.length === 0) return false;
  return entries.some((e) => isLocationVisible(e, showPreviewFeatures, aiEnabled, visibleTabs));
}

/**
 * Resolve whether `cmdName` has a visible button right now (on QAT or `activeTab`),
 * or which off-tab Ribbon tabs should display a subtle indicator.
 * Anti-noise rule: if a matching button is ALREADY visible on QAT or `activeTab`,
 * `highlightTabs` is strictly empty so other tabs never flash unnecessarily.
 */
export function getVisibleRibbonTargets(
  cmdName: string,
  activeTab: RibbonTabId,
  visibleTabs: readonly RibbonTabId[],
  showPreviewFeatures: boolean,
  aiEnabled: boolean,
): { hasVisibleButton: boolean; highlightTabs: RibbonTabId[] } {
  const entries = RIBBON_COMMAND_LOCATIONS[cmdName.toUpperCase()];
  if (!entries || entries.length === 0) {
    return { hasVisibleButton: false, highlightTabs: [] };
  }
  const activeEntries = entries.filter((e) =>
    isLocationVisible(e, showPreviewFeatures, aiEnabled, visibleTabs),
  );
  if (activeEntries.length === 0) {
    return { hasVisibleButton: false, highlightTabs: [] };
  }
  const hasVisibleButton = activeEntries.some(
    (e) => e.location === 'qat' || e.location === activeTab,
  );
  if (hasVisibleButton) {
    return { hasVisibleButton: true, highlightTabs: [] };
  }
  const tabs: RibbonTabId[] = [];
  for (const e of activeEntries) {
    if (e.location !== 'qat' && !tabs.includes(e.location)) {
      tabs.push(e.location);
    }
  }
  return { hasVisibleButton: false, highlightTabs: tabs };
}

/**
 * Fail-closed check for whether a `startCommand(...)` result rejected the invocation
 * without performing an effect (dialog, active state, doc patch, selection, zoom, export,
 * panel toggle, text screen, undo/redo) or explicitly marking `executed: true` (read-only
 * inquiry/status commands like REGEN, LIST with selection, AUDIT, HATCHLEAKS, PREEXPORTAUDIT).
 */
export function isCommandStartRejected(res: {
  nextState?: unknown;
  docPatch?: unknown;
  selection?: unknown;
  openDialog?: unknown;
  zoomAction?: unknown;
  exportAction?: unknown;
  togglePanel?: unknown;
  textScreenAction?: unknown;
  undoRedo?: unknown;
  executed?: boolean;
  rejected?: boolean;
}): boolean {
  if (res.rejected === true) return true;
  if (res.executed === true) return false;
  if (
    res.nextState != null ||
    Boolean(res.docPatch) ||
    Boolean(res.selection) ||
    Boolean(res.openDialog) ||
    Boolean(res.zoomAction) ||
    Boolean(res.exportAction) ||
    Boolean(res.togglePanel) ||
    Boolean(res.textScreenAction) ||
    Boolean(res.undoRedo)
  ) {
    return false;
  }
  return true;
}

export interface VerifiedAutocompleteSuggestion {
  readonly meta: CommandMeta;
  /** Exact CLI token to submit on click/Enter/Tab so execution ALWAYS matches `meta.name`. */
  readonly submitToken: string;
  /** Only aliases that genuinely execute `meta.name` (unshadowed by LISP c:* and customAliases). */
  readonly validAliases: readonly string[];
}

/**
 * Filter autocomplete rows and alias chips using the exact CLI dispatch priority
 * (tab-registered AutoLISP `c:*` > `customAliases` > built-in catalog) so no row can
 * advertise a shadowed alias or submit a token that runs a different command than displayed.
 */
export function filterCommandAutocompleteSuggestions(
  rawSuggestions: readonly CommandMeta[],
  customAliases?: Record<string, string>,
  lispCommands?: Record<string, string>,
): VerifiedAutocompleteSuggestion[] {
  const out: VerifiedAutocompleteSuggestion[] = [];
  for (const meta of rawSuggestions) {
    const canSubmitName =
      !isShadowedByLispCommand(meta.name, lispCommands) &&
      resolveCommandName(meta.name, customAliases) === meta.name;
    const validAliases = meta.aliases.filter((a) => {
      if (!isTypeableCliToken(a)) return false;
      const aUp = a.trim().toUpperCase();
      return (
        !isShadowedByLispCommand(aUp, lispCommands) &&
        resolveCommandName(aUp, customAliases) === meta.name
      );
    });
    if (!canSubmitName && validAliases.length === 0) continue;
    out.push({
      meta,
      submitToken: canSubmitName ? meta.name : validAliases[0],
      validAliases,
    });
  }
  return out;
}

/** Check whether a CLI token is shadowed by a tab-registered AutoLISP `c:*` command (takes priority in CLI dispatch). */
export function isShadowedByLispCommand(
  token: string,
  lispCommands?: Record<string, string>,
): boolean {
  if (!lispCommands) return false;
  const upper = token.trim().toUpperCase();
  if (!upper) return false;
  const key = upper.startsWith('C:') ? upper.slice(2) : upper;
  return Boolean(lispCommands[key] ?? lispCommands[`C:${key}`]);
}

/** Reserved CLI-only command-line layer prompt tokens intercepted before alias resolution in App.tsx. */
export function isReservedDashLayerToken(token: string): boolean {
  return /^'?[_.]*-(LAYER|LA)$/i.test(token.trim());
}

/** -ARRAY / -AR: the typed array prompts (array-fra-script-01), not the Array panel that ARRAY opens. */
export function isDashArrayToken(token: string): boolean {
  return /^'?[_.]*-(ARRAY|AR)$/i.test(token.trim());
}

/** The command a dash word names when it is not the same as the word without the dash: -LAYER/-LA or -ARRAY/-AR. */
export function dashCommandName(token: string): '-LAYER' | '-ARRAY' | null {
  return isReservedDashLayerToken(token) ? '-LAYER' : isDashArrayToken(token) ? '-ARRAY' : null;
}

/** Reject untypeable or reserved CLI tokens (whitespace submits CLI early; '(' invokes LISP; '\'' invokes transparent mode; -LAYER/-LA are reserved). */
export function isTypeableCliToken(token: string): boolean {
  const trimmed = token.trim();
  if (!trimmed) return false;
  if (/\s/.test(trimmed)) return false;
  if (trimmed.startsWith('(') || trimmed.startsWith("'")) return false;
  if (isReservedDashLayerToken(trimmed) || isDashArrayToken(trimmed)) return false;
  return true;
}

function resolveRuntimeShortcut(cmdUpper: string, catalogShortcut?: string): string | null {
  if (!catalogShortcut) return null;
  // In standard web browsers Chromium reserves Ctrl+N, so Desk2D binds Alt+N in web builds.
  if (cmdUpper === 'NEW' && !getTauriInvoke()) {
    return 'Alt+N';
  }
  return catalogShortcut;
}

function rankAliases(candidates: readonly string[], cmdUpper: string): string[] {
  return [...candidates].sort((a, b) => {
    const aPrefix = cmdUpper.startsWith(a) ? 0 : 1;
    const bPrefix = cmdUpper.startsWith(b) ? 0 : 1;
    if (a.length !== b.length) return a.length - b.length;
    if (aPrefix !== bPrefix) return aPrefix - bPrefix;
    return a.localeCompare(b);
  });
}

/**
 * Format a command name and its best active alias for passive learning hints.
 *
 * Truthfulness guarantees:
 * - Returns `null` for non-catalog commands (e.g. `PNG`, `OPEN`).
 * - Special token `'U'` (QAT single-step Undo) truthfully teaches `U` (`Ctrl+Z`) rather than
 *   multi-step interactive `UNDO`, verified against `customAliases`.
 * - Every suggested alias AND the full command name are verified through `resolveCommandName`
 *   with the active drawing's `customAliases` (and `isTypeableCliToken`) so shadowed, overridden,
 *   or untypeable aliases are never taught.
 * - Built-in aliases longer than or equal to the command name (`ZE -> ZOOMEXTENTS`, `SAVE -> QSAVE`,
 *   `RAY -> RAY`) are skipped.
 */
export function formatCommandAliasHint(
  rawCmd: string,
  customAliases?: Record<string, string>,
  lispCommands?: Record<string, string>,
): FormattedCommandHint | null {
  const key = rawCmd.trim().toUpperCase();
  if (!key) return null;

  // Special truthful QAT single-step Undo token ('U' executes immediate single undo, unlike 'UNDO' prompt)
  if (key === 'U') {
    if (isShadowedByLispCommand('U', lispCommands)) return null;
    const uResolvesToUndo = resolveCommandName('U', customAliases) === 'UNDO';
    if (!uResolvesToUndo) return null;
    const meta = CATALOG_BY_NAME.get('UNDO');
    return {
      cmd: 'U',
      displayName: 'U',
      boldPrefix: 'U',
      remainder: '',
      separateAlias: null,
      primaryAlias: 'U',
      canTypeFullName: true,
      shortcut: resolveRuntimeShortcut('UNDO', meta?.shortcut ?? 'Ctrl+Z'),
    };
  }

  const meta = CATALOG_BY_NAME.get(key);
  if (!meta) return null;
  const cmdUpper = meta.name.toUpperCase();
  const displayName = formatCommandDisplayName(cmdUpper);
  const canTypeFullName =
    !isShadowedByLispCommand(cmdUpper, lispCommands) &&
    resolveCommandName(cmdUpper, customAliases) === cmdUpper;
  const runtimeShortcut = resolveRuntimeShortcut(cmdUpper, meta.shortcut);

  // 1. Collect valid, typeable user-defined custom aliases targeting this command (excluding LISP-shadowed tokens)
  const validCustom: string[] = [];
  if (customAliases) {
    for (const [rawAlias, rawTarget] of Object.entries(customAliases)) {
      if (!isTypeableCliToken(rawAlias)) continue;
      const aUp = rawAlias.trim().toUpperCase();
      if (!aUp || aUp === cmdUpper || isShadowedByLispCommand(aUp, lispCommands)) continue;
      if (resolveCommandName(rawTarget, undefined) !== cmdUpper && rawTarget.trim().toUpperCase() !== cmdUpper) {
        continue;
      }
      if (resolveCommandName(aUp, customAliases) === cmdUpper) {
        validCustom.push(aUp);
      }
    }
  }

  // 2. Collect valid built-in aliases strictly shorter than the command name and not shadowed by customAliases or LISP c:*
  const validBuiltIn: string[] = [];
  for (const a of meta.aliases) {
    if (!isTypeableCliToken(a)) continue;
    const aUp = a.trim().toUpperCase();
    if (!aUp || aUp === cmdUpper || aUp.length >= cmdUpper.length || isShadowedByLispCommand(aUp, lispCommands)) {
      continue;
    }
    if (resolveCommandName(aUp, customAliases) === cmdUpper) {
      validBuiltIn.push(aUp);
    }
  }

  const chosenAlias =
    validCustom.length > 0
      ? rankAliases(validCustom, cmdUpper)[0]
      : validBuiltIn.length > 0
        ? rankAliases(validBuiltIn, cmdUpper)[0]
        : null;

  // If the full command name itself was remapped away by customAliases:
  if (!canTypeFullName) {
    if (!chosenAlias) return null;
    return {
      cmd: cmdUpper,
      displayName: chosenAlias,
      boldPrefix: chosenAlias,
      remainder: '',
      separateAlias: null,
      primaryAlias: chosenAlias,
      canTypeFullName: false,
      shortcut: runtimeShortcut,
    };
  }

  if (chosenAlias && cmdUpper.startsWith(chosenAlias)) {
    return {
      cmd: cmdUpper,
      displayName,
      boldPrefix: displayName.slice(0, chosenAlias.length),
      remainder: displayName.slice(chosenAlias.length),
      separateAlias: null,
      primaryAlias: chosenAlias,
      canTypeFullName: true,
      shortcut: runtimeShortcut,
    };
  }

  if (chosenAlias) {
    return {
      cmd: cmdUpper,
      displayName,
      boldPrefix: '',
      remainder: displayName,
      separateAlias: chosenAlias,
      primaryAlias: chosenAlias,
      canTypeFullName: true,
      shortcut: runtimeShortcut,
    };
  }

  return {
    cmd: cmdUpper,
    displayName,
    boldPrefix: '',
    remainder: displayName,
    separateAlias: null,
    primaryAlias: null,
    canTypeFullName: true,
    shortcut: runtimeShortcut,
  };
}

/** Build a calm, natural-language tooltip explaining what to type in the Command Line. */
export function formatCommandHintTooltip(
  hint: FormattedCommandHint,
  uiLang: AppLanguage = 'en',
): string {
  const prefix = tUi('cli.hint.tooltipPrefix', uiLang, 'Command line');
  const typeVerb = tUi('cli.hint.prefix', uiLang, 'Type');
  const orWord = tUi('cli.hint.or', uiLang, 'or');
  let body: string;
  if (!hint.canTypeFullName || (hint.boldPrefix === hint.displayName && !hint.remainder)) {
    body = `${typeVerb} ${hint.displayName}`;
  } else if (hint.primaryAlias) {
    body = `${typeVerb} ${hint.displayName} ${orWord} ${hint.primaryAlias}`;
  } else {
    body = `${typeVerb} ${hint.displayName}`;
  }
  if (hint.shortcut) {
    body += ` (${hint.shortcut})`;
  }
  return `${prefix}: ${body}`;
}

/** Enrich a Ribbon button's native `title` attribute with its live alias hint (zero extra chrome). */
export function formatRibbonButtonTitle(
  label: string,
  cmd: string | null,
  uiLang: AppLanguage = 'en',
  customAliases?: Record<string, string>,
  explicitTitle?: string,
  hintsEnabled = true,
  lispCommands?: Record<string, string>,
): string {
  if (explicitTitle) return explicitTitle;
  if (!cmd) return label;
  if (!hintsEnabled) return `${label} (${cmd})`;
  const hint = formatCommandAliasHint(cmd, customAliases, lispCommands);
  // If command & all its aliases are shadowed (e.g. by LISP c:* or customAliases) or non-catalog, keep title clean
  if (!hint) return label;
  const typeVerb = tUi('cli.hint.prefix', uiLang, 'Type');
  const orWord = tUi('cli.hint.or', uiLang, 'or');
  let suffix: string;
  if (!hint.canTypeFullName || (hint.boldPrefix === hint.displayName && !hint.remainder)) {
    suffix = `${typeVerb} ${hint.displayName}`;
  } else if (hint.primaryAlias) {
    suffix = `${typeVerb} ${hint.displayName} ${orWord} ${hint.primaryAlias}`;
  } else {
    suffix = `${typeVerb} ${hint.displayName}`;
  }
  if (hint.shortcut) {
    suffix += ` · ${hint.shortcut}`;
  }
  return `${label} — ${suffix}`;
}

/**
 * Returns true when `rawText` is a short exact alias (e.g. `L`, `LA`, `C`) that is ALSO
 * a prefix of other visible commands or aliases (e.g. `L` -> `LAYER`/`LEADER`/`LIST`).
 * Used to apply a slightly calmer debounce (~340ms vs 160ms) so typing `LAYER` never
 * briefly flashes `Line` on the first keystroke.
 */
export function isShortPrefixOfOtherCommand(
  rawText: string,
  resolvedTarget: string,
  customAliases: Record<string, string> | undefined,
  showPreviewFeatures: boolean,
): boolean {
  const q = rawText.trim().toUpperCase();
  if (!q || q.length > 2) return false;
  const targetCanonical = resolvedTarget === 'U' ? 'UNDO' : resolvedTarget.toUpperCase();
  if (customAliases) {
    for (const [rawAlias, rawTarget] of Object.entries(customAliases)) {
      if (!isTypeableCliToken(rawAlias)) continue;
      const aUp = rawAlias.trim().toUpperCase();
      if (aUp.length > q.length && aUp.startsWith(q)) {
        const mapped = resolveCommandName(rawTarget, undefined);
        if (mapped && mapped !== targetCanonical && isCommandVisibleInUi(mapped, showPreviewFeatures)) {
          return true;
        }
      }
    }
  }
  for (const cmd of COMMAND_CATALOG) {
    if (cmd.name === targetCanonical || !isCommandVisibleInUi(cmd.name, showPreviewFeatures)) continue;
    if (
      cmd.name.length > q.length &&
      cmd.name.startsWith(q) &&
      resolveCommandName(cmd.name, customAliases) === cmd.name
    ) {
      return true;
    }
    if (
      cmd.aliases.some((a) => {
        const aUp = a.toUpperCase();
        return aUp.length > q.length && aUp.startsWith(q) && resolveCommandName(aUp, customAliases) === cmd.name;
      })
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Determine which single Ribbon/QAT command (if any) should be highlighted while the user
 * types in the Command Line.
 *
 * Truthfulness & anti-flicker rules:
 * - Never triggers on empty text, whitespace-containing tokens, LISP `(`, or transparent `'`.
 * - Arrow-key-picked autocomplete item (`userPickedAuto`) resolves through `resolveCommandName`
 *   with `customAliases` so the highlighted button ALWAYS matches what Enter will actually execute!
 * - Single-step QAT Undo (`U`) is matched strictly on `U` (not interactive `UNDO` / `UNDO 2`).
 * - Otherwise only matches an EXACT `resolveCommandName` hit OR an UNAMBIGUOUS prefix
 *   (length >= 2 where every visible prefix match collapses to one canonical command).
 * - Never guesses from description substrings (`contains`), preventing cursor/typing disco.
 * - Strictly gated by `isCommandVisibleInUi` and `hasVisibleRibbonLocation`.
 */
export function resolveCliRibbonTarget(params: {
  rawText: string;
  suggestions: readonly CommandMeta[];
  suggestionSubmitTokens?: readonly string[];
  userPickedAuto: boolean;
  selectedAuto: number;
  customAliases?: Record<string, string>;
  lispCommands?: Record<string, string>;
  showPreviewFeatures: boolean;
  aiEnabled: boolean;
  visibleTabs?: readonly RibbonTabId[];
}): string | null {
  const {
    rawText,
    suggestions,
    suggestionSubmitTokens,
    userPickedAuto,
    selectedAuto,
    customAliases,
    lispCommands,
    showPreviewFeatures,
    aiEnabled,
    visibleTabs,
  } = params;

  const isEligible = (cmd: string): boolean => {
    const uiCmd = cmd === 'U' ? 'UNDO' : cmd;
    return (
      isCommandVisibleInUi(uiCmd, showPreviewFeatures) &&
      hasVisibleRibbonLocation(cmd, showPreviewFeatures, aiEnabled, visibleTabs)
    );
  };

  if (userPickedAuto && suggestions.length > 0) {
    const picked = suggestions[selectedAuto];
    if (!picked) return null;
    const token = suggestionSubmitTokens?.[selectedAuto] ?? picked.name;
    // Submit sends `token` through CLI dispatch: LISP c:* takes top priority, then customAliases!
    if (isShadowedByLispCommand(token, lispCommands)) return null;
    const effective = resolveCommandName(token, customAliases);
    if (!effective) return null;
    return isEligible(effective) ? effective : null;
  }

  const trimmed = rawText.trim();
  if (!isTypeableCliToken(trimmed)) return null;
  // CLI dispatch runs tab-registered AutoLISP `c:*` commands BEFORE built-in commands & aliases
  if (isShadowedByLispCommand(trimmed, lispCommands)) return null;
  const q = trimmed.toUpperCase();

  // Special truthful QAT single-step Undo: only 'U' matches the single-step QAT Undo button
  if (q === 'U' && resolveCommandName('U', customAliases) === 'UNDO') {
    return isEligible('U') ? 'U' : null;
  }

  // 1. Exact command or alias match
  const exact = resolveCommandName(trimmed, customAliases);
  if (exact) {
    return isEligible(exact) ? exact : null;
  }

  // 2. Unambiguous prefix match (length >= 2, no description substring guessing)
  if (q.length < 2) return null;

  const matched = new Set<string>();
  if (customAliases) {
    for (const [alias, target] of Object.entries(customAliases)) {
      if (!isTypeableCliToken(alias)) continue;
      const aUp = alias.trim().toUpperCase();
      if (isShadowedByLispCommand(aUp, lispCommands)) continue;
      if (aUp.startsWith(q)) {
        const targetCmd = resolveCommandName(target, undefined);
        if (
          targetCmd &&
          isCommandVisibleInUi(targetCmd, showPreviewFeatures) &&
          resolveCommandName(aUp, customAliases) === targetCmd
        ) {
          matched.add(targetCmd);
          if (matched.size > 1) return null;
        }
      }
    }
  }
  for (const cmd of COMMAND_CATALOG) {
    if (!isCommandVisibleInUi(cmd.name, showPreviewFeatures)) continue;
    const nameStarts =
      cmd.name.startsWith(q) &&
      !isShadowedByLispCommand(cmd.name, lispCommands) &&
      resolveCommandName(cmd.name, customAliases) === cmd.name;
    const aliasStarts =
      !nameStarts &&
      cmd.aliases.some((a) => {
        const aUp = a.toUpperCase();
        return (
          aUp.startsWith(q) &&
          !isShadowedByLispCommand(aUp, lispCommands) &&
          resolveCommandName(aUp, customAliases) === cmd.name
        );
      });
    if (nameStarts || aliasStarts) {
      matched.add(cmd.name);
      if (matched.size > 1) return null;
    }
  }
  if (matched.size === 1) {
    const only = matched.values().next().value as string;
    // Only preview an uncommitted prefix when Tab-completion aligns with that exact command
    const topAuto = suggestions[selectedAuto];
    const topToken = suggestionSubmitTokens?.[selectedAuto] ?? topAuto?.name;
    if (!topToken || isShadowedByLispCommand(topToken, lispCommands)) return null;
    const topResolved = resolveCommandName(topToken, customAliases);
    if (topResolved !== only) return null;
    return isEligible(only) ? only : null;
  }
  return null;
}

export interface ClosestCommandSuggestion {
  readonly label: string;
  readonly submitToken: string;
}

function isAiOnlyCommand(cmdName: string): boolean {
  const locs = RIBBON_COMMAND_LOCATIONS[cmdName.toUpperCase()];
  return Boolean(locs && locs.length > 0 && locs.every((e) => e.requiresAi));
}

/** Optimal string alignment (Damerau-Levenshtein) distance with early exit above `cap`. */
function damerauLevenshtein(a: string, b: string, cap = 2): number {
  const m = a.length;
  const n = b.length;
  if (Math.abs(m - n) > cap) return cap + 1;
  const prev2 = new Array<number>(n + 1).fill(0);
  const prev1 = new Array<number>(n + 1).fill(0);
  const curr = new Array<number>(n + 1).fill(0);
  for (let j = 0; j <= n; j++) prev1[j] = j;
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    let rowMin = curr[0];
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let val = Math.min(prev1[j] + 1, curr[j - 1] + 1, prev1[j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        val = Math.min(val, prev2[j - 2] + 1);
      }
      curr[j] = val;
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > cap) return cap + 1;
    for (let j = 0; j <= n; j++) {
      prev2[j] = prev1[j];
      prev1[j] = curr[j];
    }
  }
  return prev1[n];
}

/**
 * Suggest up to `max` (default 3) closest runnable commands for an unknown CLI word.
 * - Rejects very short (< 3 chars), multi-word, numeric-only, or meaningless inputs.
 * - Never suggests Preview commands while `showPreviewFeatures` is false (or AI commands when `aiEnabled` is false).
 * - Never shadows loaded AutoLISP `c:*` commands or user `customAliases`, and suggests them when mistyped.
 */
export function suggestClosestCommands(
  rawInput: string,
  opts: {
    showPreviewFeatures?: boolean;
    customAliases?: Record<string, string>;
    lispCommands?: Record<string, string>;
    aiEnabled?: boolean;
    max?: number;
  } = {},
): ClosestCommandSuggestion[] {
  const q = rawInput.trim().toUpperCase();
  if (q.length < 3 || /\s/.test(q) || !/^[A-Z0-9_-]+$/.test(q) || !/[A-Z]/.test(q)) {
    return [];
  }
  const showPreviewFeatures = Boolean(opts.showPreviewFeatures);
  const aiEnabled = Boolean(opts.aiEnabled);
  const customAliases = opts.customAliases;
  const lispCommands = opts.lispCommands;
  const max = Math.max(0, Math.min(3, opts.max ?? 3));
  if (max === 0) return [];
  const maxDist = q.length <= 4 ? 1 : 2;

  type Scored = { label: string; submitToken: string; dist: number; prefix: number; lenDiff: number };
  const bestBySubmit = new Map<string, Scored>();

  const consider = (matchWord: string, label: string, submitToken: string) => {
    if (matchWord.length < 3) return;
    const d = damerauLevenshtein(q, matchWord, maxDist);
    if (d > maxDist) return;
    const prefix = matchWord.startsWith(q.slice(0, 2)) ? 0 : 1;
    const lenDiff = Math.abs(matchWord.length - q.length);
    const prev = bestBySubmit.get(submitToken);
    if (
      !prev ||
      d < prev.dist ||
      (d === prev.dist && (prefix < prev.prefix || (prefix === prev.prefix && lenDiff < prev.lenDiff)))
    ) {
      bestBySubmit.set(submitToken, { label, submitToken, dist: d, prefix, lenDiff });
    }
  };

  // 1. Loaded AutoLISP c:* commands (highest dispatch priority — never shadowed)
  if (lispCommands) {
    for (const rawKey of Object.keys(lispCommands)) {
      const clean = rawKey.trim().toUpperCase().replace(/^C:/, '');
      if (clean.length >= 3 && isTypeableCliToken(clean)) {
        consider(clean, clean, clean);
      }
    }
  }

  // 2. User customAliases (only if runnable and not targeting a Preview/AI-disabled command)
  if (customAliases) {
    for (const [rawAlias, rawTarget] of Object.entries(customAliases)) {
      if (!isTypeableCliToken(rawAlias)) continue;
      const alias = rawAlias.trim().toUpperCase();
      if (alias.length < 3 || isShadowedByLispCommand(alias, lispCommands)) continue;
      const targetUpper = rawTarget.trim().toUpperCase().replace(/^C:/, '');
      const targetIsLoadedLisp = Boolean(lispCommands && (lispCommands[targetUpper] ?? lispCommands[`C:${targetUpper}`]));
      const builtinTarget = resolveCommandName(targetUpper, undefined);
      if (!targetIsLoadedLisp) {
        if (!builtinTarget) continue;
        if (!aiEnabled && isAiOnlyCommand(builtinTarget)) continue;
        if (getPreviewGateForCommand(builtinTarget, showPreviewFeatures)) continue;
      }
      consider(alias, alias, alias);
    }
  }

  // 3. Built-in catalog commands (filtered by Preview gate, AI gate, and LISP/customAlias shadowing)
  const visibleCatalog = COMMAND_CATALOG.filter(
    (meta) =>
      (!isAiOnlyCommand(meta.name) || aiEnabled) &&
      !getPreviewGateForCommand(meta.name, showPreviewFeatures),
  );
  const verified = filterCommandAutocompleteSuggestions(visibleCatalog, customAliases, lispCommands);
  for (const row of verified) {
    const cmdName = row.meta.name.toUpperCase();
    const nameIsUnshadowed =
      !isShadowedByLispCommand(cmdName, lispCommands) &&
      resolveCommandName(cmdName, customAliases) === cmdName;
    if (nameIsUnshadowed) {
      consider(cmdName, cmdName, cmdName);
      for (const alias of row.validAliases) {
        const aUp = alias.trim().toUpperCase();
        if (aUp.length >= 4) {
          consider(aUp, cmdName, cmdName);
        }
      }
    } else if (row.submitToken.length >= 3) {
      // Built-in name is shadowed by user alias or LISP; only suggest via its unshadowed valid alias
      const tok = row.submitToken.toUpperCase();
      consider(tok, tok, tok);
    }
  }

  const ranked = Array.from(bestBySubmit.values());
  ranked.sort(
    (a, b) =>
      a.dist - b.dist ||
      a.prefix - b.prefix ||
      a.lenDiff - b.lenDiff ||
      a.label.localeCompare(b.label),
  );
  return ranked.slice(0, max).map(({ label, submitToken }) => ({ label, submitToken }));
}
