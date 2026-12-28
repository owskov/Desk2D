/**
 * Desk2D Feature Maturity & Graduation Registry
 *
 * Controls which feature groups are exposed in the default Core 2D Drafting UI versus
 * gated behind the opt-in "Preview / Experimental Features" toggle in Settings (OPTIONS).
 *
 * IMPORTANT DESIGN INVARIANTS:
 * 1. Core geometry, file I/O (.dwg/.dxf/.f2d/.svg/.pdf), and rendering NEVER turn off —
 *    existing drawings containing preview entities (constraints, tables, xrefs, etc.)
 *    always open, display, and round-trip cleanly.
 * 2. A `'preview'` feature graduates into the default UI only when it satisfies the active
 *    `FEATURE_GRADUATION_POLICY`:
 *      - `'testlab_and_owner'` (current): requires BOTH automated Test Lab L3 flow verification
 *        (`l3TestLabVerified: true`) AND manual owner sign-off (`ownerApproved: true`).
 *      - `'testlab_only'` (future): once Test Lab Suite 08 is proven standalone, flip
 *        `FEATURE_GRADUATION_POLICY` to `'testlab_only'` in this single file.
 */

import { type AppLanguage, trUi } from './i18n';

export type FeatureTier = 'core' | 'preview';

export type FeatureGraduationPolicy = 'testlab_and_owner' | 'testlab_only';

/**
 * Active graduation policy.
 * Flip to `'testlab_only'` once Test Lab L3 flow coverage can stand alone without manual sign-off.
 */
export const FEATURE_GRADUATION_POLICY: FeatureGraduationPolicy = 'testlab_and_owner';

export type FeatureGroupId =
  | 'experimental_ai'
  | 'core_drafting'
  | 'nesting_2d'
  | 'sheet_unfold'
  | 'nesting_remnant'
  | 'parametric_constraints'
  | 'cam_nesting'
  | 'split_parts'
  | 'symbol_library'
  | 'advanced_blocks_xref'
  | 'regions_boolean_curves'
  | 'annotation_styles_qa'
  | 'advanced_annotate_gdt'
  | 'automation_scripting'
  | 'compare_data_qa'
  | 'power_edit_tools'
  | 'sheets_publish_packaging'
  | 'dxf_engrave_filename'
  | 'view_drafting_aids'
  | 'dxf_laser_cleanup'
  | 'ai_laser_studio'
  | 'academy_mode'
  | 'quick_band'
  | 'sketch_dimensions'
  | 'find_blocks'
  | 'laser_box_maker'
  | 'laser_heal'
  | 'linked_iso_views';

export type RibbonTabId = 'home' | 'insert' | 'annotate' | 'parametric' | 'view' | 'tools' | 'poweredit' | 'output';

export interface FeatureGroupSpec {
  readonly id: FeatureGroupId;
  readonly label: string;
  readonly summary: string;
  readonly tier: FeatureTier;
  /** Verified end-to-end by Test Lab Suite 08 (L3 real mouse-first CAD workflow). */
  readonly l3TestLabVerified: boolean;
  /** Manually verified & signed off by product owner. */
  readonly ownerApproved: boolean;
  /** Optional ISO date when the feature graduated to default UI. */
  readonly approvedAt?: string;
  /** Optional relative path to the documented workflow spec or Test Lab run summary. */
  readonly flowDoc?: string;
  /** Canonical uppercase command names belonging to this feature group. */
  readonly commands: readonly string[];
  /**
   * Primary user-facing entry-point command(s) for this group that MUST be discoverable
   * via a visible top-menu / Ribbon button whenever this group graduates to Core UI.
   */
  readonly primaryCommands: readonly string[];
  /**
   * Ribbon tabs where this feature group places UI controls.
   * `getVisibleRibbonTabs()` derives optional tabs (`parametric`, `tools`) directly from this
   * field so graduating a group automatically exposes its top-menu tab(s) with zero manual sync.
   */
  readonly ribbonTabs: readonly RibbonTabId[];
  /** Ribbon tabs that exist exclusively for this group (hidden when inactive). */
  readonly exclusiveRibbonTabs?: readonly RibbonTabId[];
}

export const FEATURE_REGISTRY: readonly FeatureGroupSpec[] = [
  {
    id: 'core_drafting',
    label: 'Core 2D Drafting',
    summary: 'Lines, polylines, arcs, circles, hatch, core modify tools, layers, basic blocks, dimensions, text, PDF/DWG/DXF I/O & plot.',
    tier: 'core',
    l3TestLabVerified: true,
    ownerApproved: true,
    commands: [
      // Draw
      'LINE', 'PLINE', 'CIRCLE', 'ARC', 'RECTANG', 'POLYGON', 'ELLIPSE', 'SPLINE',
      'XLINE', 'RAY', 'POINT', 'DONUT', 'HATCH', 'BOUNDARY', 'MLINE', 'WIPEOUT',
      'IMAGEATTACH',
      // Modify
      'MOVE', 'COPY', 'ROTATE', 'SCALE', 'MIRROR', 'OFFSET', 'TRIM', 'EXTEND',
      'FILLET', 'CHAMFER', 'STRETCH', 'ARRAY', 'LENGTHEN', 'OVERKILL', 'GROUP',
      'UNGROUP', 'BREAK', 'JOIN', 'EXPLODE', 'ERASE', 'MATCHPROP', 'ALIGN',
      'DIVIDE', 'MEASURE', 'PEDIT', 'DRAWORDER', 'COPYCLIP', 'CUTCLIP', 'PASTECLIP', 'PASTEORIG',
      // Annotate
      'TEXT', 'MTEXT', 'DIMLINEAR', 'DIMALIGNED', 'DIMEDIT', 'DIMANGULAR', 'DIMRADIUS',
      'DIMDIAMETER', 'DIMARC', 'DIMORDINATE', 'DIMCONTINUE', 'DIMBASELINE',
      'CENTERMARK', 'CENTERLINE', 'BOLTHOLES', 'LEADER', 'REVCLOUD', 'FIND', 'SMARTDIM', 'DIMSCALE', 'DIMLUNIT',
      // Basic Blocks
      'BLOCK', 'INSERT', 'RENAME',
      // Inquiry & View
      'DIST', 'AREA', 'ID', 'LIST', 'MEASUREGEOM',
      'PAN', 'ZOOM', 'ZE', 'ZW', 'ZA', 'VIEW', 'UCS', 'MSPACE', 'PSPACE',
      'ISOLATEOBJECTS', 'HIDEOBJECTS', 'UNISOLATEOBJECTS', 'REGEN',
      // Layers, Selection, Settings & File I/O
      'UNDO', 'REDO', 'SELECT', 'SELECTALL', 'QSELECT',
      'LAYER', 'LAYISO', 'LAYUNISO', 'LAYOFF', 'LAYON', 'LAYLCK', 'LAYULK',
      'LAYFRZ', 'LAYTHW', 'LAYMCUR', 'LAYMRG', 'LAYDEL', 'CETRANSPARENCY', 'LINETYPE', 'PURGE',
      'PROPERTIES', 'UNITS', 'PDMODE', 'PDSIZE', 'OPTIONS', 'DEFAULTAPPS', 'LANGUAGE', 'CAL', 'HELP', 'TEXTSCR', 'GRAPHSCR', 'FEEDBACK', 'CHECKUPDATE',
      'ORTHO', 'GRID', 'SNAP', 'POLAR', 'OSNAP', 'OTRACK', 'DYNMODE', 'LWT',
      'PERSISTSEL', 'GRANULARUNDO', 'HPGAPTOL', 'HATCHLEAKS', 'UNITSWITCH',
      'NEW', 'PLOT', 'TILEDPLOT', 'DWGOUT', 'DXFOUT', 'SVGOUT', 'SAVE',
      'SAVEAS', 'SAVEALL', 'EXPORTALLPDF', 'BATCHEXPORT', 'RENAMEDWG', 'DUPLICATETAB',
      'CLOSE', 'CLOSEOTHERS', 'CLOSEALL',
      'PDFIMPORT', 'PDFATTACH', 'PDFCLIP', 'SVGIMPORT', 'IMAGETRACE', 'IMPORTPOINTS',
      'IMAGECLIP', 'STDPART', 'GEAR',
    ],
    primaryCommands: [
      'LINE', 'PLINE', 'CIRCLE', 'DONUT', 'XLINE', 'RAY', 'MOVE', 'TRIM', 'BREAK', 'OFFSET',
      'DIMLINEAR', 'TEXT', 'HATCH', 'BLOCK', 'INSERT', 'LAYER',
      'PLOT', 'EXPORTALLPDF', 'BATCHEXPORT', 'STDPART', 'GEAR', 'SVGIMPORT', 'IMAGECLIP', 'DRAWORDER',
    ],
    ribbonTabs: ['home', 'insert', 'annotate', 'view', 'tools', 'output'],
  },
  {
    id: 'parametric_constraints',
    label: 'Parametric & 2D Constraints',
    summary: 'Geometric & dimensional constraints, auto-constrain, parametric variables and DOF solver.',
    tier: 'preview',
    l3TestLabVerified: true,
    ownerApproved: true,
    approvedAt: '2026-12-08',
    flowDoc: 'test-lab/e2e/08-groups/parametric_constraints.mjs',
    commands: [
      'GEOMCONSTRAINT', 'DIMCONSTRAINT', 'PARAMETERS', 'AUTOCONSTRAINT', 'DELCONSTRAINT', 'DOFCHECK',
      'CONSTRAINTINFER',
      'GCHORIZONTAL', 'GCVERTICAL', 'GCFIX', 'GCCOINCIDENT', 'GCPARALLEL', 'GCPERPENDICULAR',
      'GCTANGENT', 'GCCONCENTRIC', 'GCEQUAL', 'GCCOLLINEAR', 'GCSYMMETRIC', 'GCSMOOTH',
      'DCDISTANCE', 'DCHORIZ', 'DCVERT', 'DCRADIUS', 'DCDIAMETER', 'DCANGLE',
    ],
    primaryCommands: ['GEOMCONSTRAINT', 'DCDISTANCE', 'PARAMETERS', 'AUTOCONSTRAINT', 'CONSTRAINTINFER'],
    ribbonTabs: ['parametric'],
    exclusiveRibbonTabs: ['parametric'],
  },
  {
    id: 'nesting_2d',
    label: '2D Sheet Nesting Studio',
    summary: 'True-shape multi-sheet 2D nesting with multi-file DXF/DWG/SVG batch import, Excel-style parts spreadsheet, grain/rotation controls & per-sheet DXF export.',
    tier: 'core',
    l3TestLabVerified: true,
    ownerApproved: true,
    approvedAt: '2026-12-06',
    flowDoc: 'test-lab/e2e/08-cad-workflows-e2e.mjs',
    commands: ['NEST'],
    primaryCommands: ['NEST'],
    ribbonTabs: ['tools', 'output'],
  },
  {
    id: 'sheet_unfold',
    label: 'Unfold sheet',
    summary: 'Flat pattern with bend lines',
    tier: 'preview',
    l3TestLabVerified: false,
    ownerApproved: false,
    flowDoc: 'test-lab/e2e/08-groups/sheet_unfold.mjs',
    commands: ['UNFOLD'],
    primaryCommands: ['UNFOLD'],
    ribbonTabs: ['output'],
  },
  {
    id: 'nesting_remnant',
    label: 'Remnant Nesting',
    summary: 'Nest parts inside a leftover plate: pick any closed outline on the canvas (skewed offcut, L-shape, sheet with holes) as the sheet, with edge margin, kerf, rotation and cut-outs kept free.',
    tier: 'preview',
    l3TestLabVerified: true,
    ownerApproved: true,
    approvedAt: '2026-12-25',
    flowDoc: 'test-lab/e2e/08-groups/nesting_remnant.mjs',
    commands: ['NESTREMNANT'],
    primaryCommands: ['NESTREMNANT'],
    ribbonTabs: ['tools', 'output'],
  },
  {
    id: 'cam_nesting',
    label: 'CAM & CNC Fabrication',
    summary: 'Guided CNC workflow: geometry doctor, dog-bone corner reliefs, kerf offset, toolpath simulation & G-code export, plus a panel cut list.',
    tier: 'preview',
    l3TestLabVerified: true,
    ownerApproved: false,
    flowDoc: 'test-lab/e2e/08-groups/cam_nesting.mjs',
    commands: ['GCODEOUT', 'GEOMDOCTOR', 'DOGBONE', 'KERFCOMP', 'CUTLIST'],
    primaryCommands: ['GCODEOUT', 'GEOMDOCTOR', 'DOGBONE', 'KERFCOMP', 'CUTLIST'],
    ribbonTabs: ['output'],
  },
  {
    id: 'split_parts',
    label: 'Split Parts (Multi-Part Sheets)',
    summary: 'Split multi-part customer drawings into individual DXF/DWG/F2D/SVG files with material/qty text cleanup, custom properties & BOM ZIP export.',
    tier: 'preview',
    l3TestLabVerified: true,
    ownerApproved: false,
    flowDoc: 'test-lab/e2e/08-groups/split_parts.mjs',
    commands: ['SPLITPARTS'],
    primaryCommands: ['SPLITPARTS'],
    ribbonTabs: ['tools', 'output'],
  },
  {
    id: 'symbol_library',
    label: 'Symbol Library & Smart Domain Tools',
    summary: 'Tool palettes symbol browser, smart wall openings, room tags & electrical wire routing.',
    tier: 'preview',
    l3TestLabVerified: true,
    ownerApproved: true,
    approvedAt: '2026-12-08',
    flowDoc: 'test-lab/e2e/08-groups/symbol_library.mjs',
    commands: [
      'SCALEBAR', 'NORTHARROW', 'TOOLPALETTES', 'WALLOPENING', 'ROOMTAG', 'MAKERAIL', 'WIRECONNECT', 'AUTOWIRENUM', 'WIREREPORT',
    ],
    primaryCommands: ['TOOLPALETTES', 'SCALEBAR', 'NORTHARROW', 'WALLOPENING', 'ROOMTAG', 'MAKERAIL', 'WIRECONNECT', 'WIREREPORT', 'AUTOWIRENUM'],
    // Home › Floor Plan (Door / Window, Wall Opening, Room Tag), Insert › Symbol Library, Annotate › Wiring
    ribbonTabs: ['home', 'insert', 'annotate'],
  },
  {
    id: 'advanced_blocks_xref',
    label: 'Block Editor, Attributes & XREFs',
    summary: 'In-place block editor, dynamic block authoring, block attributes, WBlock & external references.',
    tier: 'preview',
    l3TestLabVerified: true,
    ownerApproved: true,
    approvedAt: '2026-12-08',
    flowDoc: 'test-lab/e2e/08-groups/advanced_blocks_xref.mjs',
    commands: [
      'BEDIT', 'BSAVE', 'BCLOSE', 'WBLOCK', 'ATTDEF', 'ATTEDIT', 'ATTSYNC',
      'XREF', 'XATTACH', 'XCLIP', 'XBIND', 'DYNBLOCKEDITOR', 'RENAMEANONBLOCKS',
    ],
    primaryCommands: [
      'BEDIT', 'WBLOCK', 'ATTDEF', 'ATTEDIT', 'ATTSYNC', 'XREF', 'XATTACH', 'XCLIP', 'XBIND',
      'DYNBLOCKEDITOR', 'RENAMEANONBLOCKS',
    ],
    ribbonTabs: ['insert'],
  },
  {
    id: 'regions_boolean_curves',
    label: 'Regions, 2D Booleans & Specialty Curves',
    summary: 'Regions & 2D booleans (union/subtract/intersect), gradient fills, SuperHatch item fills, spiral, freehand sketch, CV splines, elliptical arcs & blends.',
    tier: 'preview',
    l3TestLabVerified: true,
    ownerApproved: true,
    approvedAt: '2026-12-09',
    flowDoc: 'test-lab/e2e/08-groups/regions_boolean_curves.mjs',
    commands: [
      'GRADIENT', 'REGION', 'UNION', 'SUBTRACT', 'INTERSECT',
      'SPIRAL', 'SKETCH', 'ELLIPSEARC', 'SPLINECV', 'BLEND', 'SUPERHATCH',
    ],
    primaryCommands: [
      'GRADIENT', 'SUPERHATCH', 'REGION', 'UNION', 'SUBTRACT', 'INTERSECT',
      'SKETCH', 'BLEND', 'SPLINECV', 'ELLIPSEARC', 'SPIRAL',
    ],
    ribbonTabs: ['home', 'insert'],
  },
  {
    id: 'annotation_styles_qa',
    label: 'Text & Dim Styles + Spell Check',
    summary: 'Modeless Text Styles, Dimension Styles (with tolerances & alternate units) and Drawing Spell Checker with workshop dictionary.',
    tier: 'preview',
    l3TestLabVerified: true,
    ownerApproved: true,
    approvedAt: '2026-12-11',
    flowDoc: 'test-lab/e2e/08-groups/annotation_styles_qa.mjs',
    commands: ['STYLE', 'DIMSTYLE', 'SPELL'],
    primaryCommands: ['STYLE', 'DIMSTYLE', 'SPELL'],
    ribbonTabs: ['annotate'],
  },
  {
    id: 'advanced_annotate_gdt',
    label: 'Tables, GD&T, Fields & Batch Annotation',
    summary: 'Schedule tables, GD&T tolerance frames, dynamic fields, section styles, engrave stroke fonts & batch annotation.',
    tier: 'preview',
    l3TestLabVerified: false,
    ownerApproved: false,
    commands: [
      'TABLE', 'DATALINK', 'TOLERANCE', 'FIELD', 'ARCTEXT', 'SECTIONSTYLE',
      'QDIM', 'DIMJOGGED', 'DIMSPACE', 'DIMBREAK', 'DIMINSPECT', 'MLEADERALIGN',
      'CANNOSCALE', 'DIMAUTOSPACE', 'TCOUNT', 'WORKSHEET', 'STROKEFONT',
    ],
    primaryCommands: ['TABLE', 'DATALINK', 'TOLERANCE', 'FIELD', 'QDIM'],
    ribbonTabs: ['home', 'annotate'],
  },
  ...((typeof __DESK2D_ENABLE_MCP__ !== 'undefined' ? __DESK2D_ENABLE_MCP__ : true) ? [{
    id: 'experimental_ai',
    label: 'AI Chat & Agent Connection',
    summary: 'Use an installed AI client with Desk2D, or let a local AI write scripts in the Script Console. Your provider may receive drawing data.',
    tier: 'preview',
    l3TestLabVerified: false,
    ownerApproved: false,
    commands: ['AICHAT', 'AICONNECT', 'AISCRIPT'],
    primaryCommands: ['AICHAT', 'AICONNECT', 'AISCRIPT'],
    ribbonTabs: ['tools'],
  } satisfies FeatureGroupSpec] : []),
  {
    id: 'automation_scripting',
    label: 'Scripts & Macros (LISP, .scr, JavaScript)',
    summary: 'Docked Script Console for .scr command scripts, CAD LISP and isolated JavaScript macros, plus your own command shortcuts.',
    tier: 'preview',
    l3TestLabVerified: true,
    ownerApproved: true,
    approvedAt: '2026-12-25',
    flowDoc: 'test-lab/e2e/08-groups/automation_scripting.mjs',
    commands: [
      'APPLOAD', 'SCRIPT', 'JSRUN', 'ALIASEDIT',
    ],
    primaryCommands: ['SCRIPT', 'APPLOAD', 'JSRUN', 'ALIASEDIT'],
    ribbonTabs: ['tools'],
  },
  {
    id: 'compare_data_qa',
    label: 'Compare, BOM Extraction & Review Trace',
    summary: 'DWG Compare (removed/added/moved), object & block count, parts list / BOM with quantities, review traces, client review pages & pre-export checks.',
    tier: 'preview',
    l3TestLabVerified: true,
    ownerApproved: true,
    approvedAt: '2026-12-08',
    flowDoc: 'test-lab/e2e/08-groups/compare_data_qa.mjs',
    commands: [
      'DWGCOMPARE', 'COUNT', 'DATAEXTRACTION', 'TRACE', 'AUDIT',
      'PREEXPORTAUDIT', 'SHAREVIEWER', 'IMPORTREDLINES',
    ],
    primaryCommands: ['DWGCOMPARE', 'COUNT', 'DATAEXTRACTION', 'TRACE', 'AUDIT', 'PREEXPORTAUDIT', 'SHAREVIEWER', 'IMPORTREDLINES'],
    ribbonTabs: ['view', 'tools'],
  },
  {
    id: 'power_edit_tools',
    label: 'Power Edit & CAD Utilities',
    summary: 'Power Select, Modify, Draw, Text & Blocks and Cleanup tools: lasso/fence/similar/by-layer selection, break-at-point, reverse, multi-stretch, slots, iso projection, nested copy, calibrate & simplify.',
    tier: 'preview',
    l3TestLabVerified: true,
    ownerApproved: true,
    approvedAt: '2026-12-08',
    flowDoc: 'test-lab/e2e/08-groups/power_edit_tools.mjs',
    commands: [
      'BREAKATPOINT', 'REVERSE', 'OOPS', 'SPLINEDIT',
      'LASSO', 'FENCE', 'SELECTSIMILAR', 'SELLAYER', 'SELOPENCRV', 'SELCLOSED', 'SELDUPLICATES', 'SELZERO',
      'TXTEXP', 'BURST', 'TCASE', 'FLATTEN', 'NCOPY', 'ISOPROJECT', 'GOTOURL', 'PURE2D',
      'SYMOFFSET', 'MIDLINE', 'SLOT', 'SLOTEQUAL', 'RESTORECORNER', 'FILLETRAD',
      'MSTRETCH', 'ARRAYEDIT', 'CALIBRATE', 'SIMPLIFYCURVES',
    ],
    // Every Power Edit command has its own button on the Power Edit tab (POWER_EDIT_RIBBON_GROUPS in powerEditCatalog.ts);
    // a separate tab keeps all 30 one-click buttons on screen at 1280 px without crowding the Tools tab.
    primaryCommands: [
      'BREAKATPOINT', 'REVERSE', 'OOPS', 'SPLINEDIT',
      'LASSO', 'FENCE', 'SELECTSIMILAR', 'SELLAYER', 'SELOPENCRV', 'SELCLOSED', 'SELDUPLICATES', 'SELZERO',
      'TXTEXP', 'BURST', 'TCASE', 'FLATTEN', 'NCOPY', 'ISOPROJECT', 'GOTOURL', 'PURE2D',
      'SYMOFFSET', 'MIDLINE', 'SLOT', 'SLOTEQUAL', 'RESTORECORNER', 'FILLETRAD',
      'MSTRETCH', 'ARRAYEDIT', 'CALIBRATE', 'SIMPLIFYCURVES',
    ],
    ribbonTabs: ['poweredit'],
  },
  {
    id: 'sheets_publish_packaging',
    label: 'Sheet Sets, Publish & Packaging',
    summary: 'Paper sheets with mouse-placed viewports, page setup, pen tables, PDF publish & sheet sets, eTransmit ZIP, DWG templates & layer states.',
    tier: 'preview',
    l3TestLabVerified: true,
    ownerApproved: true,
    approvedAt: '2026-12-08',
    flowDoc: 'test-lab/e2e/08-groups/sheets_publish_packaging.mjs',
    commands: [
      'LAYOUT', 'MVIEW', 'PAGESETUP', 'PUBLISH', 'SHEETSET', 'PLOTSTYLE', 'ETRANSMIT', 'TEMPLATE',
      'VPLAYER', 'LAYERSTATE', 'SAVEGIT', 'DWGOUTMODERN',
    ],
    primaryCommands: ['LAYOUT', 'MVIEW', 'PUBLISH', 'SHEETSET', 'ETRANSMIT', 'LAYERSTATE'],
    ribbonTabs: ['view', 'output'],
  },
  {
    id: 'dxf_engrave_filename',
    label: 'Engrave File Name (DXF batch)',
    summary: 'Engrave the file name / free text inside each part on a dedicated engraving layer & pen with single-line stroke text — batch 100+ DXF files with editable list, before/after review and Save.',
    tier: 'preview',
    l3TestLabVerified: true,
    ownerApproved: true,
    approvedAt: '2026-12-08',
    commands: ['ENGRAVETEXT'],
    primaryCommands: ['ENGRAVETEXT'],
    ribbonTabs: ['output'],
    flowDoc: 'test-lab/e2e/08-groups/dxf_engrave_filename.mjs',
  },
  {
    // Split out of `sheets_publish_packaging`: on-screen drafting aids, unrelated to paper sheets.
    id: 'view_drafting_aids',
    label: 'Isometric Grid & Split View',
    summary: 'Isometric drafting grid (top/right/left planes) and split-screen model views.',
    tier: 'preview',
    l3TestLabVerified: true,
    ownerApproved: true,
    approvedAt: '2026-12-08',
    flowDoc: 'test-lab/e2e/08-groups/sheets_publish_packaging.mjs',
    commands: ['ISOPLANE', 'VPORTS'],
    primaryCommands: ['ISOPLANE', 'VPORTS'],
    ribbonTabs: ['view'],
  },
  {
    id: 'dxf_laser_cleanup',
    label: 'DXF Laser Cleanup (Batch)',
    summary: 'Strip title blocks, texts, dimensions, bend lines, countersink & thread symbols from DXF/DWG files for laser cutting — one drawing or 100+ files with list, notes and before/after review.',
    tier: 'preview',
    l3TestLabVerified: true,
    ownerApproved: true,
    approvedAt: '2026-12-25',
    // Workshop proof: dxf_laser_cleanup_workshop.mjs (100 customer files) and dxf_laser_cleanup_nest.mjs (after 2D Nesting).
    flowDoc: 'test-lab/e2e/08-groups/dxf_laser_cleanup.mjs',
    commands: ['LASERCLEAN'],
    primaryCommands: ['LASERCLEAN'],
    ribbonTabs: ['output'],
  },
  {
    id: 'ai_laser_studio',
    label: 'Adobe Illustrator (.ai) & Laser Studio',
    summary: 'Import Adobe Illustrator (.ai) files directly and convert complex .ai, SVG & PDF artwork into laser-ready CUT / SCORE / ENGRAVE files with auto-repair, stencil bridges, layer roles and batch DXF/SVG export.',
    tier: 'preview',
    l3TestLabVerified: true,
    ownerApproved: true,
    approvedAt: '2026-12-09',
    flowDoc: 'test-lab/e2e/08-groups/ai_laser_studio.mjs',
    commands: ['AIIMPORT', 'AILASER'],
    primaryCommands: ['AIIMPORT', 'AILASER'],
    ribbonTabs: ['insert', 'tools', 'output'],
  },  {
    id: 'academy_mode',
    label: 'Academy Mode (Command Videos)',
    summary: 'While you work, a collapsible panel on the right shows the short guide video for the command you start from the Ribbon or the command line. Only the self-hosted poster is shown; YouTube opens in your browser when you click Play.',
    tier: 'preview',
    l3TestLabVerified: true,
    ownerApproved: true,
    approvedAt: '2026-12-25',
    flowDoc: 'test-lab/e2e/08-groups/academy_mode.mjs',
    commands: ['ACADEMY'],
    primaryCommands: ['ACADEMY'],
    ribbonTabs: ['view'],
  },
  {
    id: 'quick_band',
    label: 'Quick Bar (recent, most used, suggested next)',
    summary: 'A row of icon buttons right below the Ribbon: the commands you used last, the ones you use most, and suggestions for the next one. Shown or hidden with one click; the history stays on this computer only.',
    tier: 'preview',
    l3TestLabVerified: false,
    ownerApproved: false,
    flowDoc: 'test-lab/e2e/08-groups/quick_band.mjs',
    commands: ['QUICKBAR'],
    primaryCommands: ['QUICKBAR'],
    ribbonTabs: ['view'],
  },
  {
    id: 'sketch_dimensions',
    label: 'Sketch Dimensions (driving dimensions)',
    summary: 'Draw roughly, click a line, polyline edge, circle or arc (or two lines for an angle), place the dimension and type the value: the dimension drives the geometry through the parametric solver. Driven dimensions in parentheses, double-click to change.',
    tier: 'preview',
    l3TestLabVerified: true,
    ownerApproved: false,
    flowDoc: 'test-lab/e2e/08-groups/sketch_dimensions.mjs',
    commands: ['SKETCHDIM'],
    primaryCommands: ['SKETCHDIM'],
    ribbonTabs: ['parametric'],
  },
  {
    id: 'find_blocks',
    label: 'Find Blocks',
    summary: 'Turn repeated loose geometry (for example exploded blocks in imported DXF/DWG) into inserts of one new block.',
    tier: 'preview',
    l3TestLabVerified: true,
    ownerApproved: true,
    approvedAt: '2026-12-25',
    flowDoc: 'test-lab/e2e/08-groups/find_blocks.mjs',
    commands: ['FINDBLOCKS'],
    primaryCommands: ['FINDBLOCKS'],
    ribbonTabs: ['insert'],
  },
  {
    id: 'laser_box_maker',
    label: 'Finger-Joint Box Generator (Laser / CNC)',
    summary: 'Generate the 5 or 6 plates of a finger-joint box from inside or outside size, material thickness, kerf and finger width — closed, kerf-compensated outlines with live preview, placed on the canvas and ready for NEST and DXF export.',
    tier: 'preview',
    l3TestLabVerified: true,
    ownerApproved: true,
    approvedAt: '2026-12-25',
    flowDoc: 'test-lab/e2e/08-groups/laser_box_maker.mjs',
    commands: ['FINGERBOX'],
    primaryCommands: ['FINGERBOX'],
    ribbonTabs: ['output'],
  },
  {
    // F-002: the kerf-based action plan inside Illustrator → Laser Studio. Ole 22/12: released as Preview only.
    id: 'laser_heal',
    label: 'Laser-Heal action plan (Laser Studio)',
    summary: 'Kerf-based Laser-Heal plan in Laser Studio: finds dust, small gaps, micro-holes, double cuts, ultra-sharp corners, over-detailed curves, thin slits and loose islands, shows each rule with its findings, recommended value and your value, and applies the plan to the drawing in one Undo step.',
    tier: 'preview',
    l3TestLabVerified: true,
    ownerApproved: false,
    flowDoc: 'test-lab/e2e/08-groups/ai_laser_studio.mjs',
    commands: ['LASERHEAL'],
    primaryCommands: ['LASERHEAL'],
    ribbonTabs: ['output'],
  },
  {
    // Associative (linked) iso views. Preview until the owner decides otherwise.
    id: 'linked_iso_views',
    label: 'Linked Iso Views',
    summary: 'Iso views that stay linked to their originals and update in the same undo step. Switch projection, add or remove originals or break the link with one click.',
    tier: 'preview',
    l3TestLabVerified: true,
    ownerApproved: false,
    flowDoc: 'test-lab/e2e/08-groups/linked_iso_views.mjs',
    commands: ['ISOLINK'],
    primaryCommands: ['ISOLINK'],
    ribbonTabs: ['poweredit'],
  },
];

const FEATURE_BY_ID = new Map<FeatureGroupId, FeatureGroupSpec>();
const COMMAND_TO_FEATURE = new Map<string, FeatureGroupSpec>();

for (const spec of FEATURE_REGISTRY) {
  FEATURE_BY_ID.set(spec.id, spec);
  for (const cmd of spec.commands) {
    COMMAND_TO_FEATURE.set(cmd.toUpperCase(), spec);
  }
}

export function getFeatureSpec(id: FeatureGroupId): FeatureGroupSpec {
  const spec = FEATURE_BY_ID.get(id);
  if (!spec) {
    throw new Error(`Unknown feature group id: ${id}`);
  }
  return spec;
}

/**
 * Returns `true` if the feature group has graduated to the default Core UI under the given policy.
 */
export function isFeatureGraduated(
  spec: FeatureGroupSpec,
  policy: FeatureGraduationPolicy = FEATURE_GRADUATION_POLICY,
): boolean {
  if (spec.tier === 'core') return true;
  if (policy === 'testlab_only') return spec.l3TestLabVerified;
  return spec.l3TestLabVerified && spec.ownerApproved;
}

/**
 * Returns `true` if a feature group should be visible in the UI given the user's `showPreviewFeatures` preference.
 */
export function isFeatureEnabled(
  id: FeatureGroupId,
  showPreviewFeatures: boolean,
  policy: FeatureGraduationPolicy = FEATURE_GRADUATION_POLICY,
): boolean {
  if (showPreviewFeatures) return true;
  return isFeatureGraduated(getFeatureSpec(id), policy);
}

/**
 * Look up the feature group owning a canonical command name.
 * Commands not explicitly mapped default to `core_drafting` so unknown/new core commands are never silently broken.
 */
export function getFeatureForCommand(commandName: string): FeatureGroupSpec {
  const key = commandName.trim().toUpperCase();
  return COMMAND_TO_FEATURE.get(key) ?? getFeatureSpec('core_drafting');
}

/**
 * Returns `true` if the command should appear in the Ribbon and CommandBar autocomplete.
 */
export function isCommandVisibleInUi(
  commandName: string,
  showPreviewFeatures: boolean,
  policy: FeatureGraduationPolicy = FEATURE_GRADUATION_POLICY,
): boolean {
  if (showPreviewFeatures) return true;
  return isFeatureGraduated(getFeatureForCommand(commandName), policy);
}

/**
 * Returns `true` if the command is currently still in Preview (not yet graduated to default Core UI).
 */
export function isCommandInPreview(
  commandName: string,
  policy: FeatureGraduationPolicy = FEATURE_GRADUATION_POLICY,
): boolean {
  return !isFeatureGraduated(getFeatureForCommand(commandName), policy);
}

/**
 * The single Command Line check for Preview commands: returns the Preview group that keeps `commandName` from starting
 * while Preview is off, or `null` when it may run. It follows the registry, so a command (or an alias resolving to it)
 * is held back only while its group has not graduated; commands that are not in the registry stay Core.
 * Scripts, LISP and MCP do not use it and keep running every command (docs/FEATURE_GRADUATION.md §1.3).
 */
export function getPreviewGateForCommand(
  commandName: string,
  showPreviewFeatures: boolean,
  policy: FeatureGraduationPolicy = FEATURE_GRADUATION_POLICY,
): FeatureGroupSpec | null {
  if (showPreviewFeatures) return null;
  const spec = getFeatureForCommand(commandName);
  return isFeatureGraduated(spec, policy) ? null : spec;
}

export const RIBBON_TAB_ORDER: readonly RibbonTabId[] = [
  'home',
  'insert',
  'annotate',
  'parametric',
  'view',
  'tools',
  'poweredit',
  'output',
];

export interface RibbonTabDisplayInfo {
  readonly id: RibbonTabId;
  readonly labelEn: string;
  readonly labelDa: string;
  readonly summaryEn: string;
  readonly summaryDa: string;
}

export const RIBBON_TAB_DISPLAY_INFO: Readonly<Record<RibbonTabId, RibbonTabDisplayInfo>> = {
  home: {
    id: 'home',
    labelEn: 'Home',
    labelDa: 'Start',
    summaryEn: 'Draw, Modify, Annotate, Layers',
    summaryDa: 'Tegn, Rediger, Mål, Lag',
  },
  insert: {
    id: 'insert',
    labelEn: 'Insert',
    labelDa: 'Indsæt',
    summaryEn: 'Blocks, PDF/SVG/AI, Images, Parts',
    summaryDa: 'Blokke, PDF/SVG/AI, Billeder, Dele',
  },
  annotate: {
    id: 'annotate',
    labelEn: 'Annotate',
    labelDa: 'Noter',
    summaryEn: 'Text, Dimensions, Leaders, Tables',
    summaryDa: 'Tekst, Mål, Henvisninger, Tabeller',
  },
  parametric: {
    id: 'parametric',
    labelEn: 'Parametric',
    labelDa: 'Parametrisk',
    summaryEn: 'Geometric & Dimensional Constraints',
    summaryDa: 'Geometriske & mål-bindinger',
  },
  view: {
    id: 'view',
    labelEn: 'View',
    labelDa: 'Visning',
    summaryEn: 'Zoom, Pan, Panels, Views, UCS',
    summaryDa: 'Zoom, Pan, Paneler, Visninger, UCS',
  },
  tools: {
    id: 'tools',
    labelEn: 'Tools',
    labelDa: 'Værktøjer',
    summaryEn: 'Measure, Nesting, Laser Studio, Scripts',
    summaryDa: 'Mål, Nesting, Laser Studio, Scripts',
  },
  poweredit: {
    id: 'poweredit',
    labelEn: 'Power Edit',
    labelDa: 'Udvidet',
    summaryEn: 'Power Select, Modify & Cleanup',
    summaryDa: 'Power-valg, Rediger & Oprydning',
  },
  output: {
    id: 'output',
    labelEn: 'Output',
    labelDa: 'Eksport',
    summaryEn: 'Plot PDF, DWG/DXF/SVG, Batch, Nesting',
    summaryDa: 'Plot PDF, DWG/DXF/SVG, Batch, Nesting',
  },
};

export function getRibbonTabLabel(tab: RibbonTabId, lang: AppLanguage = 'en'): string {
  const info = RIBBON_TAB_DISPLAY_INFO[tab];
  if (lang === 'en') return info.labelEn;
  const translated = trUi(info.labelEn, lang, 'ribbonTab');
  if (translated !== info.labelEn) return translated;
  return lang === 'da' ? info.labelDa : info.labelEn;
}

export function getRibbonTabSummary(tab: RibbonTabId, lang: AppLanguage = 'en'): string {
  const info = RIBBON_TAB_DISPLAY_INFO[tab];
  if (lang === 'en') return info.summaryEn;
  const translated = trUi(info.summaryEn, lang, 'ribbonTabSummary');
  if (translated !== info.summaryEn) return translated;
  return lang === 'da' ? info.summaryDa : info.summaryEn;
}

export function getFeatureGroupLabel(spec: Pick<FeatureGroupSpec, 'label'>, lang: AppLanguage = 'en'): string {
  return trUi(spec.label, lang, 'featureGroup');
}

export function getFeatureGroupSummary(spec: Pick<FeatureGroupSpec, 'summary'>, lang: AppLanguage = 'en'): string {
  return trUi(spec.summary, lang, 'featureGroupSummary');
}

const ALWAYS_VISIBLE_RIBBON_TABS: ReadonlySet<RibbonTabId> = new Set([
  'home',
  'insert',
  'annotate',
  'view',
  'output',
]);

/**
 * Pure tab derivation over any registry snapshot (also used by graduation simulation tests).
 * Optional tabs (`parametric`, `tools`) appear automatically whenever ANY enabled feature group
 * declares that tab in its `ribbonTabs` — eliminating manual tab-visibility drift.
 */
export function getVisibleRibbonTabsForSpecs(
  specs: readonly FeatureGroupSpec[],
  showPreviewFeatures: boolean,
  policy: FeatureGraduationPolicy = FEATURE_GRADUATION_POLICY,
): RibbonTabId[] {
  const activeTabs = new Set<RibbonTabId>(ALWAYS_VISIBLE_RIBBON_TABS);
  for (const spec of specs) {
    if (showPreviewFeatures || isFeatureGraduated(spec, policy)) {
      for (const tab of spec.ribbonTabs) {
        activeTabs.add(tab);
      }
    }
  }
  return RIBBON_TAB_ORDER.filter((tab) => activeTabs.has(tab));
}

/**
 * Returns the ordered list of Ribbon tabs that are available under the active feature policy.
 */
export function getVisibleRibbonTabs(
  showPreviewFeatures: boolean,
  policy: FeatureGraduationPolicy = FEATURE_GRADUATION_POLICY,
): RibbonTabId[] {
  return getVisibleRibbonTabsForSpecs(FEATURE_REGISTRY, showPreviewFeatures, policy);
}

/**
 * Apply the user's hidden-tab customization to the currently available Ribbon tabs.
 * Always guarantees at least one visible tab (falls back to `'home'` or the first available tab)
 * so the Ribbon can never become empty.
 */
export function filterVisibleRibbonTabs(
  availableTabs: readonly RibbonTabId[],
  hiddenTabs?: readonly RibbonTabId[] | null,
): RibbonTabId[] {
  if (!hiddenTabs || hiddenTabs.length === 0) {
    return availableTabs.length > 0 ? [...availableTabs] : ['home'];
  }
  const hiddenSet = new Set<RibbonTabId>(hiddenTabs);
  const filtered = availableTabs.filter((tab) => !hiddenSet.has(tab));
  if (filtered.length > 0) return filtered;
  if (availableTabs.includes('home')) return ['home'];
  return [availableTabs[0] ?? 'home'];
}

/**
 * Convenience helper returning the effective visible Ribbon tabs after applying both
 * feature graduation/preview mode and user tab customization.
 */
export function getEffectiveRibbonTabs(
  showPreviewFeatures: boolean,
  hiddenTabs?: readonly RibbonTabId[] | null,
  policy: FeatureGraduationPolicy = FEATURE_GRADUATION_POLICY,
): RibbonTabId[] {
  return filterVisibleRibbonTabs(getVisibleRibbonTabs(showPreviewFeatures, policy), hiddenTabs);
}

/** Summary stats for Settings UI and release/Test Lab diagnostics. */
export function getFeatureGraduationSummary(
  policy: FeatureGraduationPolicy = FEATURE_GRADUATION_POLICY,
): {
  policy: FeatureGraduationPolicy;
  totalGroups: number;
  coreGroups: number;
  graduatedPreviewGroups: number;
  pendingPreviewGroups: number;
} {
  let coreGroups = 0;
  let graduatedPreviewGroups = 0;
  let pendingPreviewGroups = 0;
  for (const spec of FEATURE_REGISTRY) {
    if (spec.tier === 'core') {
      coreGroups++;
    } else if (isFeatureGraduated(spec, policy)) {
      graduatedPreviewGroups++;
    } else {
      pendingPreviewGroups++;
    }
  }
  return {
    policy,
    totalGroups: FEATURE_REGISTRY.length,
    coreGroups,
    graduatedPreviewGroups,
    pendingPreviewGroups,
  };
}
