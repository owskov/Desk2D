import { type AppLanguage, trUi } from './i18n';
import { isCommandVisibleInUi } from './featureRegistry';
import { isLinetypeWord } from './linetypeWords';

/**
 * Complete AutoCAD-compatible 2D Command Registry & Aliases
 */
export type CommandCategory =
  | 'draw'
  | 'modify'
  | 'annotate'
  | 'parametric'
  | 'inquiry'
  | 'blocks'
  | 'view'
  | 'layers'
  | 'file'
  | 'express'
  | 'settings';

export interface CommandMeta {
  name: string;
  aliases: string[];
  label: string;
  category: CommandCategory;
  description: string;
  shortcut?: string;
}

export const COMMAND_CATALOG: CommandMeta[] = [
  // DRAW
  { name: 'LINE', aliases: ['L'], label: 'Line', category: 'draw', description: 'Draw straight line segments (continuous chain)' },
  { name: 'PLINE', aliases: ['PL', 'POLYLINE'], label: 'Polyline', category: 'draw', description: 'Draw connected 2D polyline with Line/Arc segments & Close' },
  { name: 'CIRCLE', aliases: ['C'], label: 'Circle', category: 'draw', description: 'Draw circle (Center-Radius, Diameter, 2P, 3P)' },
  { name: 'ARC', aliases: ['A'], label: 'Arc', category: 'draw', description: 'Draw 3-point or Center-Start-End arc' },
  { name: 'RECTANG', aliases: ['REC', 'RECT', 'RECTANGLE'], label: 'Rectangle', category: 'draw', description: 'Draw rectangular polyline from two opposite corners or Dimensions' },
  { name: 'POLYGON', aliases: ['POL', 'POLY'], label: 'Polygon', category: 'draw', description: 'Draw regular N-sided polygon (Inscribed/Circumscribed)' },
  { name: 'ELLIPSE', aliases: ['EL'], label: 'Ellipse', category: 'draw', description: 'Draw an ellipse or elliptical arc from its center or from the ends of an axis' },
  { name: 'SPLINE', aliases: ['SPL'], label: 'Spline', category: 'draw', description: 'Draw smooth fit-point cubic spline curve' },
  { name: 'XLINE', aliases: ['XL'], label: 'XLine', category: 'draw', description: 'Draw infinite construction line (2pt, Hor, Ver, Ang)' },
  { name: 'RAY', aliases: ['RAY'], label: 'Ray', category: 'draw', description: 'Draw semi-infinite construction ray' },
  { name: 'POINT', aliases: ['PO'], label: 'Point', category: 'draw', description: 'Place drafting point marker' },
  { name: 'DONUT', aliases: ['DO'], label: 'Donut', category: 'draw', description: 'Draw filled ring with inner & outer diameter' },
  { name: 'HATCH', aliases: ['H', 'BHATCH', 'BH'], label: 'Hatch', category: 'draw', description: 'Fill any closed boundary (or intersecting lines) with CAD hatch pattern or solid fill' },
  { name: 'BOUNDARY', aliases: ['BO', 'BPOLY'], label: 'Boundary', category: 'draw', description: 'Trace enclosed region from intersecting lines/arcs into a closed Polyline' },
  { name: 'MLINE', aliases: ['ML'], label: 'MultiLine', category: 'draw', description: 'Draw parallel double-line architectural walls with mitered corners' },
  { name: 'WIPEOUT', aliases: ['WI'], label: 'Wipeout', category: 'draw', description: 'Create opaque background masking polygon' },
  { name: 'TABLE', aliases: ['TB'], label: 'Table', category: 'draw', description: 'Insert parametric CAD schedule / BOM data table' },
  { name: 'IMAGEATTACH', aliases: ['IM', 'IMAGE', 'IAT'], label: 'Image Underlay', category: 'draw', description: 'Attach raster blueprint image underlay for 2D tracing' },
  { name: 'REVCLOUD', aliases: ['RC'], label: 'RevCloud', category: 'draw', description: 'Draw puffy revision cloud polygon' },

  // MODIFY
  { name: 'MOVE', aliases: ['M'], label: 'Move', category: 'modify', description: 'Move selected objects by displacement vector' },
  { name: 'COPY', aliases: ['CO', 'CP'], label: 'Copy', category: 'modify', description: 'Copy selected objects (supports multiple placements)' },
  { name: 'ROTATE', aliases: ['RO'], label: 'Rotate', category: 'modify', description: 'Rotate selected objects around base point' },
  { name: 'SCALE', aliases: ['SC'], label: 'Scale', category: 'modify', description: 'Scale selected objects uniformly around base point' },
  { name: 'MIRROR', aliases: ['MI'], label: 'Mirror', category: 'modify', description: 'Mirror selected objects across 2-point reflection line' },
  { name: 'OFFSET', aliases: ['O'], label: 'Offset', category: 'modify', description: 'Create parallel/concentric offset copies at exact distance (source layer by default)' },
  { name: 'TRIM', aliases: ['TR'], label: 'Trim', category: 'modify', description: 'Trim lines, arcs, circles & polylines at intersections' },
  { name: 'EXTEND', aliases: ['EX'], label: 'Extend', category: 'modify', description: 'Extend lines, arcs & polylines to nearest boundary' },
  { name: 'FILLET', aliases: ['F'], label: 'Fillet', category: 'modify', description: 'Round the corner between two lines, arcs or polyline segments with a tangent arc (R=0 makes a sharp corner)' },
  { name: 'CHAMFER', aliases: ['CHA'], label: 'Chamfer', category: 'modify', description: 'Bevel corner between two lines with distances D1 & D2' },
  { name: 'STRETCH', aliases: ['S'], label: 'Stretch', category: 'modify', description: 'Stretch vertices inside crossing window by displacement' },
  { name: 'ARRAY', aliases: ['AR', 'ARRAYRECT', 'ARRAYPOLAR', 'ARRAYPATH'], label: 'Array', category: 'modify', description: 'Create Rectangular, Polar, or Path pattern array of selected objects' },
  { name: 'LENGTHEN', aliases: ['LEN'], label: 'Lengthen', category: 'modify', description: 'Change length of lines & arcs by Delta, Percent, or Total' },
  { name: 'OVERKILL', aliases: ['OV'], label: 'Overkill', category: 'modify', description: 'Remove duplicate overlapping geometry and merge collinear lines' },
  { name: 'GROUP', aliases: ['G'], label: 'Group', category: 'modify', description: 'Group selected objects so they select together, and give the group a name' },
  { name: 'UNGROUP', aliases: ['UG'], label: 'Ungroup', category: 'modify', description: 'Ungroup selected grouped objects' },
  { name: 'BREAK', aliases: ['BR'], label: 'Break', category: 'modify', description: 'Break line, circle, or arc between two picked points' },
  { name: 'JOIN', aliases: ['J'], label: 'Join', category: 'modify', description: 'Join connected lines, arcs & open polylines into a single polyline' },
  { name: 'EXPLODE', aliases: ['X'], label: 'Explode', category: 'modify', description: 'Explode polylines, blocks, dimensions, hatches & donuts' },
  { name: 'ERASE', aliases: ['E', 'DEL', 'DELETE'], label: 'Erase', category: 'modify', description: 'Delete selected objects', shortcut: 'Del' },
  { name: 'MATCHPROP', aliases: ['MA', 'PAINTER'], label: 'Match Prop', category: 'modify', description: 'Copy layer, color, linetype & lineweight from source to targets' },
  { name: 'ALIGN', aliases: ['AL'], label: 'Align', category: 'modify', description: 'Align selected objects using 2 source/destination point pairs' },
  { name: 'DIVIDE', aliases: ['DIV'], label: 'Divide', category: 'modify', description: 'Place points dividing an object into N equal segments' },
  { name: 'MEASURE', aliases: ['ME'], label: 'Measure', category: 'modify', description: 'Place points at fixed intervals along an object' },
  { name: 'PEDIT', aliases: ['PE'], label: 'PEdit', category: 'modify', description: 'Toggle Close/Open or set width on selected polyline' },
  { name: 'DRAWORDER', aliases: ['DR', 'FRONT', 'BACK'], label: 'Draw Order', category: 'modify', description: 'Put selected objects in front of or behind other objects: Front, Back, Above objects or Under objects' },

  // ANNOTATE
  { name: 'TEXT', aliases: ['DT', 'DTEXT'], label: 'Single Text', category: 'annotate', description: 'Create single-line CAD text annotation' },
  { name: 'MTEXT', aliases: ['MT', 'T'], label: 'Multiline Text', category: 'annotate', description: 'Pick a placement point, then write multiline text' },
  { name: 'DIMLINEAR', aliases: ['DLI'], label: 'Linear Dim', category: 'annotate', description: 'Create horizontal or vertical linear dimension' },
  { name: 'DIMEDIT', aliases: ['DED', 'DIMOBLIQUE'], label: 'Oblique', category: 'annotate', description: 'Set the extension line direction of linear and aligned dimensions' },
  { name: 'DIMALIGNED', aliases: ['DAL'], label: 'Aligned Dim', category: 'annotate', description: 'Create aligned distance dimension between any two points' },
  { name: 'DIMANGULAR', aliases: ['DAN'], label: 'Angular Dim', category: 'annotate', description: 'Create angular dimension from two lines, an arc, or a vertex and two points' },
  { name: 'DIMRADIUS', aliases: ['DRA', 'DIMRAD'], label: 'Radius Dim', category: 'annotate', description: 'Create radius dimension on circle or arc' },
  { name: 'DIMDIAMETER', aliases: ['DDI', 'DIMDIA'], label: 'Diameter Dim', category: 'annotate', description: 'Create diameter dimension on circle or arc' },
  { name: 'DIMARC', aliases: ['DAR'], label: 'Arc Length Dim', category: 'annotate', description: 'Create arc length dimension on an arc' },
  { name: 'DIMORDINATE', aliases: ['DOR'], label: 'Ordinate Dim', category: 'annotate', description: 'Create X/Y datum ordinate dimension' },
  { name: 'DIMCONTINUE', aliases: ['DCO'], label: 'Continue Dim', category: 'annotate', description: 'Chain continuous linear dimension from last dimension' },
  { name: 'DIMBASELINE', aliases: ['DBA'], label: 'Baseline Dim', category: 'annotate', description: 'Chain stacked baseline dimension from last dimension' },
  { name: 'CENTERMARK', aliases: ['CM', 'DIMCENTER', 'DCE'], label: 'Center Mark', category: 'annotate', description: 'Add crosshair center mark to circle or arc' },
  { name: 'CENTERLINE', aliases: ['CL'], label: 'Centerline', category: 'annotate', description: 'Add a centerline midway between two lines or straight polyline segments' },
  { name: 'BOLTHOLES', aliases: [], label: 'Bolt Holes', category: 'annotate', description: 'Add a pitch circle with radial and main centerlines, or plain center marks, to a bolt pattern in one step' },
  { name: 'LEADER', aliases: ['LE', 'MLEADER', 'QLEADER', 'MLD'], label: 'Leader', category: 'annotate', description: 'Create arrowed callout leader with text note' },
  { name: 'FIND', aliases: ['REPLACE'], label: 'Find & Replace', category: 'annotate', description: 'Search and replace text across annotations, tables, and dimensions' },

  // BLOCKS
  { name: 'BLOCK', aliases: ['B'], label: 'Create Block', category: 'blocks', description: 'Define reusable named block from selected objects' },
  { name: 'INSERT', aliases: ['I'], label: 'Insert Block', category: 'blocks', description: 'Insert block reference with scale & rotation' },
  { name: 'BEDIT', aliases: ['BE'], label: 'Block Editor', category: 'blocks', description: 'Edit block definition properties, entities & geometry' },
  { name: 'BSAVE', aliases: ['BS'], label: 'Save Block', category: 'blocks', description: 'Save current in-canvas Block Editor changes back to block definition' },
  { name: 'BCLOSE', aliases: ['BC'], label: 'Close Block Editor', category: 'blocks', description: 'Close active Block Editor session without saving' },

  // INQUIRY
  { name: 'DIST', aliases: ['DI'], label: 'Distance', category: 'inquiry', description: 'Measure distance, dX, dY & angle between two points' },
  { name: 'AREA', aliases: ['AA'], label: 'Area', category: 'inquiry', description: 'Measure enclosed polygon area & perimeter (pick points or object)' },
  { name: 'ID', aliases: ['ID'], label: 'ID Point', category: 'inquiry', description: 'Display exact X, Y coordinates of picked point' },
  { name: 'LIST', aliases: ['LI', 'LS'], label: 'List Info', category: 'inquiry', description: 'Print detailed geometric report of selected objects' },

  // VIEW
  { name: 'PAN', aliases: ['P'], label: 'Pan', category: 'view', description: 'Pan viewport by dragging' },
  { name: 'ZOOM', aliases: ['Z'], label: 'Zoom', category: 'view', description: 'Zoom Extents (ZE), Window (ZW), All (ZA), In/Out' },
  { name: 'ZE', aliases: ['ZOOMEXTENTS'], label: 'Zoom Extents', category: 'view', description: 'Fit entire drawing to viewport' },
  { name: 'ZW', aliases: ['ZOOMWINDOW'], label: 'Zoom Window', category: 'view', description: 'Zoom to a two-corner rectangular window' },
  { name: 'ZA', aliases: ['ZOOMALL'], label: 'Zoom All', category: 'view', description: 'Zoom to drawing extents and limits' },
  { name: 'VIEW', aliases: ['V'], label: 'Named Views', category: 'view', description: 'Save and restore named viewport camera bookmarks' },
  { name: 'UCS', aliases: ['UCS'], label: '2D UCS', category: 'view', description: 'Set custom 2D User Coordinate System origin & rotation (or World)' },
  { name: 'ISOLATEOBJECTS', aliases: ['ISOLATE'], label: 'Isolate Objects', category: 'view', description: 'Temporarily hide all objects except selected' },
  { name: 'HIDEOBJECTS', aliases: ['HIDEOBJ'], label: 'Hide Objects', category: 'view', description: 'Temporarily hide selected objects' },
  { name: 'UNISOLATEOBJECTS', aliases: ['UNISOLATE'], label: 'Unisolate Objects', category: 'view', description: 'Restore all hidden/isolated objects' },
  { name: 'REGEN', aliases: ['RE', 'REGENALL', 'REA', 'REDRAW', 'REDRAWALL'], label: 'Regen', category: 'view', description: 'Regenerate viewport and display caches' },

  // SELECTION / LAYERS / SETTINGS / FILE
  { name: 'UNDO', aliases: ['U'], label: 'Undo', category: 'settings', description: 'Undo last operation', shortcut: 'Ctrl+Z' },
  { name: 'REDO', aliases: ['REDO'], label: 'Redo', category: 'settings', description: 'Redo undone operation', shortcut: 'Ctrl+Y' },
  { name: 'COPYCLIP', aliases: ['COPYCLIP'], label: 'Copy to Clipboard', category: 'modify', description: 'Copy selected objects to clipboard', shortcut: 'Ctrl+C' },
  { name: 'CUTCLIP', aliases: ['CUT'], label: 'Cut to Clipboard', category: 'modify', description: 'Cut selected objects to clipboard', shortcut: 'Ctrl+X' },
  { name: 'PASTECLIP', aliases: ['PASTE'], label: 'Paste from Clipboard', category: 'modify', description: 'Paste clipboard objects into drawing or active Trace', shortcut: 'Ctrl+V' },
  { name: 'PASTEORIG', aliases: [], label: 'Paste to Original Coordinates', category: 'modify', description: 'Paste objects copied in another drawing at the coordinates they were copied from' },
  { name: 'SELECT', aliases: ['SEL'], label: 'Select Objects', category: 'settings', description: 'Select objects interactively or via ALL/Last/Previous/Window/Crossing' },
  { name: 'SELECTALL', aliases: ['ALL'], label: 'Select All', category: 'settings', description: 'Select all unlocked visible objects', shortcut: 'Ctrl+A' },
  { name: 'QSELECT', aliases: ['QS'], label: 'Quick Select', category: 'settings', description: 'Select objects by type, layer, or color filter' },
  { name: 'LAYER', aliases: ['LA'], label: 'Layers', category: 'layers', description: 'Open Layer Properties Manager' },
  { name: 'LAYISO', aliases: ['LI2'], label: 'Layer Isolate', category: 'layers', description: 'Isolate layer of selected object' },
  { name: 'LAYOFF', aliases: ['LOF'], label: 'Layer Off', category: 'layers', description: 'Turn off layer of selected object' },
  { name: 'LAYON', aliases: ['LON'], label: 'All Layers On', category: 'layers', description: 'Turn on all off layers (keeps frozen layers frozen)' },
  { name: 'LAYLCK', aliases: ['LLK'], label: 'Layer Lock', category: 'layers', description: 'Lock layer of selected object' },
  { name: 'LAYULK', aliases: ['LUK'], label: 'Layer Unlock', category: 'layers', description: 'Unlock layer of selected object' },
  { name: 'PROPERTIES', aliases: ['PR', 'MO', 'CH', 'CHPROP', 'PROPS'], label: 'Properties', category: 'settings', description: 'Toggle Properties Inspector panel', shortcut: 'Ctrl+1' },
  { name: 'UNITS', aliases: ['UN', 'DDPTYPE', 'PTYPE', 'DWGUNITS'], label: 'Units & Styles', category: 'settings', description: 'Configure default drawing format, units, precision, grid & DimStyle' },
  { name: 'PDMODE', aliases: [], label: 'Point Style Number', category: 'settings', description: 'Type the point style number (0 dot, 2 +, 3 X, 34 circle with +), the same number as in Units & Styles' },
  { name: 'PDSIZE', aliases: [], label: 'Point Size', category: 'settings', description: 'Type the point size: 0 = 5% of the view, negative = percent of the view, positive = drawing units (also in Settings)' },
  { name: 'OPTIONS', aliases: ['OP', 'SETTINGS', 'PREFERENCES'], label: 'Settings / Options', category: 'settings', description: 'Configure default new drawing format (DWG/DXF/F2D), file associations, units, grid & DimStyle' },
  { name: 'DEFAULTAPPS', aliases: ['FILEASSOC', 'ASSOCIATE'], label: 'Default App & File Types', category: 'settings', description: 'Register Desk2D as default Windows app for .dwg, .dxf, .f2d, and .dwt files' },
  { name: 'CAL', aliases: ['QC', 'QUICKCALC'], label: 'QuickCalc', category: 'inquiry', description: 'Open QuickCalc: sums with units and a unit converter' },
  { name: 'PURGE', aliases: ['PU'], label: 'Purge', category: 'layers', description: 'Remove unused layers and block definitions' },
  { name: 'NEW', aliases: ['QNEW'], label: 'New Drawing', category: 'file', description: 'Open a new blank DWG, DXF, or F2D drawing tab using Settings default format', shortcut: 'Ctrl+N' },
  { name: 'PLOT', aliases: ['PRINT', 'PDF'], label: 'Plot / PDF', category: 'file', description: 'Export scale vector PDF or print drawing', shortcut: 'Ctrl+P' },
  { name: 'DWGOUT', aliases: ['EXPORTDWG'], label: 'Export DWG', category: 'file', description: 'Export drawing to binary .dwg file' },
  { name: 'DXFOUT', aliases: ['EXPORTDXF'], label: 'Export DXF', category: 'file', description: 'Export drawing to ASCII DXF file' },
  { name: 'SVGOUT', aliases: ['EXPORTSVG'], label: 'Export SVG', category: 'file', description: 'Export drawing to vector SVG file' },
  { name: 'SAVE', aliases: ['QSAVE'], label: 'Save Drawing', category: 'file', description: 'Save active drawing in its current format (.dwg, .dxf, or .f2d)', shortcut: 'Ctrl+S' },
  { name: 'SAVEAS', aliases: ['SA'], label: 'Save As', category: 'file', description: 'Save active drawing with a new filename and format (.dwg, .dxf, .f2d, .svg, .dwt)', shortcut: 'Ctrl+Shift+S' },
  { name: 'SAVEALL', aliases: ['QSAVEALL'], label: 'Save All', category: 'file', description: 'Save all open drawings (single file or .zip bundle)', shortcut: 'Ctrl+Alt+S' },
  { name: 'EXPORTALLPDF', aliases: ['BATCHPDF', 'PDFALL'], label: 'Export All as PDF', category: 'file', description: 'Export all open drawings as one merged multi-page PDF or separate PDFs in a ZIP' },
  { name: 'BATCHEXPORT', aliases: ['EXPORTALL'], label: 'Batch Export All', category: 'file', description: 'Batch export all open drawings as PDF, DWG, DXF, F2D, or SVG' },
  { name: 'SPLITPARTS', aliases: ['SPLIT', 'PARTSPLIT', 'OPDEL'], label: 'Split Parts', category: 'file', description: 'Split a multi-part drawing into individual CAD files with flexible customer material/quantity text cleanup or custom property mapping' },
  { name: 'RENAMEDWG', aliases: ['RENAMETAB'], label: 'Rename Drawing', category: 'file', description: 'Rename the active drawing tab' },
  { name: 'DUPLICATETAB', aliases: ['SAVECOPY', 'CLONEDWG'], label: 'Duplicate Tab', category: 'file', description: 'Duplicate the active drawing into a new independent tab' },
  { name: 'CLOSE', aliases: ['CLOSETAB'], label: 'Close Tab', category: 'file', description: 'Close the active drawing tab' },
  { name: 'CLOSEOTHERS', aliases: ['CLOSEOTHER'], label: 'Close Other Tabs', category: 'file', description: 'Close all open drawing tabs except the active one' },
  { name: 'CLOSEALL', aliases: ['CLOSEALLTABS'], label: 'Close All Tabs', category: 'file', description: 'Close all open drawing tabs with a unified unsaved-changes prompt' },
  { name: 'HELP', aliases: ['?'], label: 'Help', category: 'settings', description: 'Show command reference and keyboard shortcuts', shortcut: 'F1' },
  { name: 'TEXTSCR', aliases: ['CMDHIST', 'HISTORY'], label: 'Command History', category: 'view', description: 'Open expanded Command History text window (F2)', shortcut: 'F2' },
  { name: 'GRAPHSCR', aliases: [], label: 'Graphics Screen', category: 'view', description: 'Close expanded Command History text window and return to canvas (F2)' },
  { name: 'FEEDBACK', aliases: ['BUG', 'BUGREPORT', 'FEATUREREQUEST', 'DIAGNOSTICS'], label: 'Bug / Feature', category: 'settings', description: 'Send a bug report or feature request with optional diagnostics and drawing bundle' },
  { name: 'CHECKUPDATE', aliases: ['UPDATE', 'UPDATES'], label: 'Check for Updates', category: 'settings', description: 'Check for a new Desk2D release, view release notes, install updates, or configure auto-update' },

  // --- v3.0 COMPLETE 2D AUTOCAD COMMANDS ---
  // DRAW v3
  { name: 'GRADIENT', aliases: ['GD'], label: 'Gradient Fill', category: 'draw', description: 'Click inside an area to fill it with a 2-colour gradient (same area detection as HATCH; associative)' },
  { name: 'REGION', aliases: ['REG'], label: 'Region', category: 'draw', description: 'Turn closed shapes into regions: filled closed areas (with holes) you can combine with UNION/SUBTRACT/INTERSECT and measure with AREA' },
  { name: 'UNION', aliases: ['UNI'], label: 'Boolean Union', category: 'modify', description: 'Unite two or more 2D Regions or closed shapes' },
  { name: 'SUBTRACT', aliases: ['SUB', 'SU'], label: 'Boolean Subtract', category: 'modify', description: 'Cut holes: pick the shape to cut FROM first, then the shape(s) to remove' },
  { name: 'INTERSECT', aliases: ['ISECT', 'IN'], label: 'Boolean Intersect', category: 'modify', description: 'Intersect two 2D Regions or closed shapes' },
  { name: 'SPIRAL', aliases: ['HELIX'], label: 'Spiral (2D)', category: 'draw', description: 'Draw a flat 2D spiral: centre, inner and outer radius, with selectable turns and direction' },
  { name: 'SKETCH', aliases: ['FREEHAND'], label: 'Freehand Sketch', category: 'draw', description: 'Hold the mouse button and drag to draw freehand; strokes are smoothed into polylines (or splines)' },
  { name: 'ELLIPSEARC', aliases: ['ELA'], label: 'Elliptical Arc', category: 'draw', description: 'Draw partial elliptical arc' },
  { name: 'SPLINECV', aliases: ['SPLCV'], label: 'NURBS CV Spline', category: 'draw', description: 'Draw NURBS Control Vertex (CV) B-spline curve' },

  // MODIFY v3
  { name: 'BLEND', aliases: ['BLD'], label: 'Blend Curves', category: 'modify', description: 'Create tangent-continuous blend spline between two open curves' },
  { name: 'BREAKATPOINT', aliases: ['BRP'], label: 'Break at Point', category: 'modify', description: 'Split line, polyline, arc, ellipse arc, or spline at one point' },
  { name: 'SPLINEDIT', aliases: ['SPE'], label: 'Edit Spline', category: 'modify', description: 'Toggle spline Fit/CV mode, Close/Open, or add/reverse points' },
  { name: 'OOPS', aliases: ['OOPS'], label: 'Unerase (Oops)', category: 'modify', description: 'Restore last erased objects without undoing later edits' },
  { name: 'REVERSE', aliases: ['REV'], label: 'Reverse Direction', category: 'modify', description: 'Reverse vertex direction on selected lines, polylines & splines' },

  // ANNOTATE v3
  { name: 'STYLE', aliases: ['ST'], label: 'Text Styles', category: 'annotate', description: 'Manage named CAD Text Styles (font, width factor, oblique)' },
  { name: 'DIMSTYLE', aliases: ['D', 'DDIM', 'DST', 'DIMSTY'], label: 'Dimension Styles', category: 'annotate', description: 'Manage named Dimension Styles, tolerances & alt units' },
  { name: 'DIMLUNIT', aliases: [], label: 'Dimension format', category: 'annotate', description: 'Set the linear dimension format' },
  { name: 'DIMSCALE', aliases: [], label: 'Dimension Scale', category: 'annotate', description: 'Set overall scale factor for dimensions (DIMSCALE)' },
  { name: 'SPELL', aliases: ['SP'], label: 'Spell Check', category: 'annotate', description: 'Check spelling across drawing texts, mtexts, leaders & tables' },
  { name: 'DIMJOGGED', aliases: ['DJO', 'JOG'], label: 'Jogged Radius Dim', category: 'annotate', description: 'Create jogged radius dimension on circle or arc' },
  { name: 'DIMSPACE', aliases: ['DSP'], label: 'Dim Space', category: 'annotate', description: 'Evenly space selected parallel linear dimensions' },
  { name: 'DIMBREAK', aliases: ['DBR'], label: 'Dim Break', category: 'annotate', description: 'Add visual break gap on selected dimension' },
  { name: 'DIMINSPECT', aliases: ['DIN'], label: 'Dim Inspect', category: 'annotate', description: 'Add inspection tolerance capsule to selected dimension' },
  { name: 'SMARTDIM', aliases: ['AUTODIM'], label: 'Smart Dimension', category: 'annotate', description: 'Preview overall size and hole dimensions for one flat part' },
  { name: 'QDIM', aliases: ['QD'], label: 'Quick Dimension', category: 'annotate', description: 'Automatically generate chained dimensions for selected geometry' },
  { name: 'TOLERANCE', aliases: ['TOL'], label: 'GD&T Tolerance', category: 'annotate', description: 'Insert ISO/ASME GD&T Feature Control Frame' },
  { name: 'MLEADERALIGN', aliases: ['MLA'], label: 'Align Leaders', category: 'annotate', description: 'Align text endpoints of selected leaders vertically' },
  { name: 'FIELD', aliases: ['FLD'], label: 'Dynamic Field', category: 'annotate', description: 'Insert dynamic auto-updating CAD text field (Date, Filename, Area...)' },
  { name: 'CANNOSCALE', aliases: ['ANNO'], label: 'Annotative Scale', category: 'annotate', description: 'Set active annotative scale denominator (1:1, 1:10, 1:50, 1:100)' },

  // PARAMETRIC CONSTRAINTS
  { name: 'CONSTRAINTINFER', aliases: ['INFER', 'CONSTR', 'CONSTRAIN'], label: 'Live Constraints', category: 'parametric', description: 'Toggle dynamic live constraint inference & auto-dimensioning while drawing', shortcut: 'F6' },
  { name: 'GEOMCONSTRAINT', aliases: ['GCON', 'GC'], label: 'Geom Constraint', category: 'parametric', description: 'Apply 2D geometric constraints (Horizontal, Vertical, Parallel, Perpendicular, Tangent, Concentric, Equal, Fix...)' },
  { name: 'DIMCONSTRAINT', aliases: ['DCON', 'DC'], label: 'Dim Constraint', category: 'parametric', description: 'Apply parametric dimensional constraint driven by formula' },
  { name: 'GCHORIZONTAL', aliases: ['GCH'], label: 'Horizontal', category: 'parametric', description: 'Constrain line/segment horizontal directly on canvas' },
  { name: 'GCVERTICAL', aliases: ['GCV'], label: 'Vertical', category: 'parametric', description: 'Constrain line/segment vertical directly on canvas' },
  { name: 'GCFIX', aliases: ['GCF'], label: 'Fix Lock', category: 'parametric', description: 'Lock entity position/geometry with Fix constraint' },
  { name: 'GCCOINCIDENT', aliases: ['GCCO'], label: 'Coincident', category: 'parametric', description: 'Constrain two endpoints or points coincident on canvas' },
  { name: 'GCPARALLEL', aliases: ['GCPA'], label: 'Parallel', category: 'parametric', description: 'Constrain two lines parallel directly on canvas' },
  { name: 'GCPERPENDICULAR', aliases: ['GCPE'], label: 'Perpendicular', category: 'parametric', description: 'Constrain two lines perpendicular directly on canvas' },
  { name: 'GCTANGENT', aliases: ['GCT'], label: 'Tangent', category: 'parametric', description: 'Constrain line/circle/arc tangent directly on canvas' },
  { name: 'GCCONCENTRIC', aliases: ['GCC'], label: 'Concentric', category: 'parametric', description: 'Constrain two circles/arcs concentric directly on canvas' },
  { name: 'GCEQUAL', aliases: ['GCE'], label: 'Equal', category: 'parametric', description: 'Constrain two lines equal length or two circles/arcs equal radius' },
  { name: 'GCCOLLINEAR', aliases: ['GCCOL'], label: 'Collinear', category: 'parametric', description: 'Constrain two lines collinear directly on canvas' },
  { name: 'GCSYMMETRIC', aliases: ['GCSY'], label: 'Symmetric', category: 'parametric', description: 'Constrain two objects symmetric about an axis line' },
  { name: 'GCSMOOTH', aliases: ['GCSM'], label: 'Smooth', category: 'parametric', description: 'Constrain two curves tangent-continuous (G1 smooth)' },
  { name: 'SKETCHDIM', aliases: ['SDIM'], label: 'Sketch Dimension', category: 'parametric', description: 'Click a line, polyline edge, circle or arc (or two lines for an angle), place the dimension and type the value: the dimension drives the geometry' },
  { name: 'DCDISTANCE', aliases: ['DCD', 'DCLINEAR'], label: 'Dist Constraint', category: 'parametric', description: 'Drive length or distance between features with value or formula' },
  { name: 'DCHORIZ', aliases: ['DCH'], label: 'Horiz Dist', category: 'parametric', description: 'Drive horizontal distance (dX) with value or formula' },
  { name: 'DCVERT', aliases: ['DCV'], label: 'Vert Dist', category: 'parametric', description: 'Drive vertical distance (dY) with value or formula' },
  { name: 'DCRADIUS', aliases: ['DCR'], label: 'Radius Constraint', category: 'parametric', description: 'Drive circle or arc radius with value or formula' },
  { name: 'DCDIAMETER', aliases: ['DCDIA'], label: 'Dia Constraint', category: 'parametric', description: 'Drive circle or arc diameter with value or formula' },
  { name: 'DCANGLE', aliases: ['DCA'], label: 'Angle Constraint', category: 'parametric', description: 'Drive line or two-line angle with value or formula' },
  { name: 'PARAMETERS', aliases: ['PAR'], label: 'Parameters Manager', category: 'parametric', description: 'Manage parametric variables, equations & live constraint solver' },
  { name: 'AUTOCONSTRAINT', aliases: ['ACON'], label: 'Auto Constrain', category: 'parametric', description: 'Automatically detect & apply geometric constraints on selection' },
  { name: 'DELCONSTRAINT', aliases: ['DELCON'], label: 'Delete Constraints', category: 'parametric', description: 'Remove parametric constraints from selected objects (or all)' },

  // PRECISION & SELECTION
  { name: 'ISOPLANE', aliases: ['ISO', 'ISODRAFT', 'ISOMETRIC'], label: 'Isometric Snap', category: 'settings', description: 'Toggle Isometric grid & cycle Isoplane (Left / Top / Right)' },
  { name: 'SELECTSIMILAR', aliases: ['SSIM'], label: 'Select Similar', category: 'settings', description: 'Select all objects of the same type as a picked example; refine by same size, color or layer' },
  { name: 'LASSO', aliases: ['LASO'], label: 'Lasso Select', category: 'settings', description: 'Freehand polygon lasso selection mode' },
  { name: 'FENCE', aliases: ['FS'], label: 'Fence Select', category: 'settings', description: 'Select all objects crossed by a picked fence polyline' },

  // LAYERS v3
  { name: 'LAYUNISO', aliases: ['LUN'], label: 'Layer Unisolate', category: 'layers', description: 'Restore layers turned off by LAYISO' },
  { name: 'LAYFRZ', aliases: ['LFRZ'], label: 'Layer Freeze', category: 'layers', description: 'Freeze layer of selected object' },
  { name: 'LAYTHW', aliases: ['LTHW'], label: 'Layer Thaw All', category: 'layers', description: 'Thaw all frozen layers' },
  { name: 'LAYMCUR', aliases: ['LMC'], label: 'Make Layer Current', category: 'layers', description: 'Set current layer from selected object' },
  { name: 'LAYMRG', aliases: ['LMRG'], label: 'Layer Merge', category: 'layers', description: 'Merge layers into a layer you choose' },
  { name: 'LAYDEL', aliases: ['LDEL'], label: 'Layer Delete Force', category: 'layers', description: 'Delete layer and all entities on it' },
  { name: 'LAYERSTATE', aliases: ['LAS'], label: 'Layer States', category: 'layers', description: 'Save and restore named Layer State snapshots' },
  { name: 'LINETYPE', aliases: ['LT', 'LTYPE'], label: 'Linetype', category: 'layers', description: 'Make lines dashed, dotted or centre lines: choose a linetype for the selected objects, or for the next lines you draw' },
  { name: 'CETRANSPARENCY', aliases: ['TRANSP'], label: 'Transparency', category: 'layers', description: 'Set default object transparency (0-90%)' },

  // BLOCKS, ATTRIBUTES & XREFS v3
  { name: 'WBLOCK', aliases: ['W'], label: 'Write Block', category: 'blocks', description: 'Save a block (with fields & grips), selected objects or the drawing as a new .dwg file (R2000 format)' },
  { name: 'ATTDEF', aliases: ['ATT'], label: 'Block Attributes', category: 'blocks', description: 'Add a field (attribute) to a block and place it on the block with the mouse' },
  { name: 'ATTEDIT', aliases: ['ATE', 'EATTEDIT', 'BATTMAN'], label: 'Edit Attribute Values', category: 'blocks', description: 'Edit the field values of one block copy (click the block if none is selected)' },
  { name: 'ATTSYNC', aliases: ['ASYN'], label: 'Sync Attributes', category: 'blocks', description: 'Show block copies with missing or old fields and sync them' },
  { name: 'COUNT', aliases: ['CNT'], label: 'Count', category: 'inquiry', description: 'Count blocks and objects (whole drawing or selection), find stacked copies, place a count table' },
  { name: 'XREF', aliases: ['XR'], label: 'Xref Manager', category: 'blocks', description: 'Manage external DWG/DXF references (Attach, Reload, Clip, Bind)' },
  { name: 'XATTACH', aliases: ['XA'], label: 'Attach Xref', category: 'blocks', description: 'Attach an external .dwg/.dxf drawing as an Xref and place it with the mouse (Enter = 0,0)' },
  { name: 'XCLIP', aliases: ['XC', 'CLIP'], label: 'Clip Block / Xref / Image', category: 'blocks', description: 'Clip a block, Xref or image to a rectangle or polygon, or delete, turn off or frame its clip (click it if nothing is selected)' },
  { name: 'XBIND', aliases: ['XB'], label: 'Bind Xref', category: 'blocks', description: 'Turn an Xref into a block in this drawing: Insert merges its layers (default), Bind keeps them apart' },
  { name: 'IMAGECLIP', aliases: ['ICL'], label: 'Clip Image', category: 'blocks', description: 'Clip a raster image to a rectangle (click it if nothing is selected)' },
  { name: 'PDFIMPORT', aliases: ['PDFIN'], label: 'Import Vector PDF', category: 'file', description: 'Import vector PDF geometry & text into editable 2D CAD entities' },
  { name: 'PDFATTACH', aliases: ['PDFUNDERLAY'], label: 'Attach PDF Underlay', category: 'blocks', description: 'Attach a live multi-page PDF underlay with OSNAP, opacity & clipping (GAP-07)' },
  { name: 'PDFCLIP', aliases: ['PCLIP'], label: 'Clip PDF Underlay', category: 'blocks', description: 'Clip selected PDF underlay to a rectangular boundary or remove clip (GAP-07)' },
  { name: 'SCALEBAR', aliases: [], label: 'Scale bar', category: 'blocks', description: 'Scale bar' },
  { name: 'NORTHARROW', aliases: [], label: 'North arrow', category: 'blocks', description: 'North arrow' },
  { name: 'TOOLPALETTES', aliases: ['TP', 'ADC', 'DESIGNCENTER', 'SYMBOLS'], label: 'Symbol Library', category: 'blocks', description: 'Browse & interactively place 56+ Arch/Mech/Elec/Plumbing/HVAC symbols, parametric ISO M3–M24 parts & custom folders' },

  // LAYOUTS, VIEWPORTS & PUBLISHING v3
  { name: 'LAYOUT', aliases: ['LO'], label: 'Layout Manager', category: 'file', description: 'Add, rename, duplicate, or delete Paper Space Layouts & MVIEW viewports' },
  { name: 'MVIEW', aliases: ['MV'], label: 'Paper Viewports', category: 'file', description: 'Configure multiple scaled Model Space viewports on Paper Space sheets' },
  { name: 'MSPACE', aliases: ['MS'], label: 'Model Space', category: 'view', description: 'Switch to Model Space' },
  { name: 'PSPACE', aliases: ['PS'], label: 'Paper Space', category: 'view', description: 'Switch to Paper Space Layout' },
  { name: 'PAGESETUP', aliases: ['PSET'], label: 'Page Setup', category: 'file', description: 'Configure layout sheet size, orientation, scale & plot style' },
  { name: 'PUBLISH', aliases: ['PUB'], label: 'Publish Multi-PDF', category: 'file', description: 'Batch plot all or selected layouts into one multi-sheet Vector PDF' },
  { name: 'SHEETSET', aliases: ['SSM', 'SHEETSETMGR'], label: 'Sheet Set Manager', category: 'file', description: 'Manage multi-file drawing sets, auto-numbering, TOC index & combined PDF publish (GAP-09)' },
  { name: 'PLOTSTYLE', aliases: ['CTB', 'STB'], label: 'CTB / STB Plot Styles', category: 'file', description: 'Edit, import & export standard .ctb (color) and .stb (named) plot style tables (GAP-08)' },

  // VIEW, INQUIRY & ANALYSIS v3
  { name: 'VPORTS', aliases: ['VP'], label: 'Tiled Viewports', category: 'view', description: 'Cycle Model Space split-screen viewports (Single / 2V / 2H / 4)' },
  { name: 'ACADEMY', aliases: ['ACADEMYMODE', 'LEARNINGMODE'], label: 'Academy Mode', category: 'view', description: 'Turn Academy Mode on or off: the short guide video for each command you start appears in a collapsible panel on the right' },
  { name: 'QUICKBAR', aliases: ['QUICKBAND'], label: 'Quick Bar', category: 'view', description: 'Show or hide the Quick Bar below the Ribbon: icon buttons for your recently used and most used commands and suggestions for the next one (Preview)' },
  { name: 'MEASUREGEOM', aliases: ['MEA', 'QMEASURE'], label: 'Quick Measure', category: 'inquiry', description: 'Measure Distance, Radius, Angle, Area, or live Quick clearances without drawing — stays active until Esc or Exit' },
  { name: 'DWGCOMPARE', aliases: ['COMPARE'], label: 'DWG Compare', category: 'inquiry', description: 'Visually compare current drawing with another DWG/DXF/F2D revision' },
  { name: 'DATAEXTRACTION', aliases: ['DX', 'ATTEXT'], label: 'Parts List (BOM)', category: 'inquiry', description: 'Parts list / BOM: grouped rows with quantities and attribute columns, as CSV or a table placed on the canvas' },
  { name: 'AUDIT', aliases: ['RECOVER'], label: 'Audit & Fix', category: 'inquiry', description: 'Check the drawing database and repair it; asks before deleting broken objects' },
  { name: 'ETRANSMIT', aliases: ['ET'], label: 'eTransmit ZIP', category: 'file', description: 'Package DWG, DXF, F2D, images & manifest into one ZIP archive' },
  { name: 'TRACE', aliases: ['TRC'], label: 'Review Trace', category: 'view', description: 'Comment layers on top of the drawing — draw review notes without changing the drawing' },
  { name: 'TEMPLATE', aliases: ['DWT'], label: 'Save .dwt Template', category: 'file', description: 'Save current layers, styles & blocks as reusable .dwt template' },

  // AUTOMATION, AI & POWER TOOLS v3
  { name: 'SCRIPT', aliases: ['SCR'], label: 'Run Script', category: 'express', description: 'Run CAD batch command script (.scr)' },
  { name: 'APPLOAD', aliases: ['LISP', 'VLIDE', 'AP'], label: 'CAD LISP Console', category: 'express', description: 'Load and execute open-source CAD LISP (.lsp) scripts & macros' },
  ...(((typeof __FREE2DCAD_ENABLE_AI__ !== 'undefined' ? __FREE2DCAD_ENABLE_AI__ : true) || (typeof __DESK2D_ENABLE_MCP__ !== 'undefined' && __DESK2D_ENABLE_MCP__))
    ? [{ name: 'AICHAT', aliases: ['AI', 'VOICE', 'ASSISTANT'], label: 'AI Chat', category: 'express' as const, description: 'Open the AI assistant panel. On desktop use installed AI clients with the current drawing.' }]
    : []),
  ...((typeof __DESK2D_ENABLE_MCP__ !== 'undefined' ? __DESK2D_ENABLE_MCP__ : true)
    ? [{ name: 'AICONNECT', aliases: ['MCP', 'MCPCONNECT', 'AGENT'], label: 'Connect AI Agent', category: 'express' as const, description: 'Connect a local AI app (T3 Code, Claude Code, Antigravity, Cursor, Codex) so it can work in Desk2D on this computer' }]
    : []),
  ...((typeof __DESK2D_ENABLE_MCP__ !== 'undefined' ? __DESK2D_ENABLE_MCP__ : true)
    ? [{ name: 'AISCRIPT', aliases: ['SCRIPTAI'], label: 'AI Script', category: 'express' as const, description: 'Describe a script or macro in your own words; a local AI writes it in the Script Console for you to check and run' }]
    : []),
  { name: 'ALIASEDIT', aliases: ['CUI'], label: 'Custom Aliases', category: 'settings', description: 'Customize command aliases and shortcuts' },
  { name: 'TXTEXP', aliases: ['TEXTEXPLODE'], label: 'Text to Lines', category: 'express', description: 'Convert selected text (TEXT, MTEXT, arc text) into pure vector polyline strokes' },
  { name: 'BURST', aliases: ['BURST'], label: 'Burst Block', category: 'express', description: 'Explode block while keeping attribute values as standalone text' },
  { name: 'TCASE', aliases: ['TC'], label: 'Text Case', category: 'express', description: 'Change case (UPPER/lower/Title) of selected text objects' },
  { name: 'ARCTEXT', aliases: ['ATXT'], label: 'Arc-Aligned Text', category: 'express', description: 'Place text curved along a selected Arc' },
  { name: 'SUPERHATCH', aliases: ['SHATCH'], label: 'SuperHatch', category: 'draw', description: 'Fill an area (holes respected) with items — blocks, library symbols or your own geometry — as grid or bond pattern, with joint or centre spacing and a material count' },
  { name: 'FLATTEN', aliases: ['FLT'], label: 'Flatten Z', category: 'express', description: 'Remove Z heights from all geometry, including inside block definitions' },
  { name: 'NCOPY', aliases: ['NC'], label: 'Copy Nested', category: 'express', description: 'Copy nested geometry out of a selected Block or Xref' },
  { name: 'GOTOURL', aliases: ['HYPERLINK'], label: 'Hyperlink', category: 'express', description: 'Attach a safe web link to an object, or open / remove its link' },

  // DRAFTING TOGGLE COMMANDS (transparently callable mid-command with leading ')
  { name: 'ORTHO', aliases: ['ORTHOMODE'], label: 'Toggle Ortho', category: 'settings', description: 'Toggle Ortho 90° constraint (F8)', shortcut: 'F8' },
  { name: 'GRID', aliases: ['GRIDMODE'], label: 'Toggle Grid', category: 'settings', description: 'Toggle background grid display (F7)', shortcut: 'F7' },
  { name: 'SNAP', aliases: ['SN', 'SNAPMODE'], label: 'Toggle Grid Snap', category: 'settings', description: 'Toggle snap to grid (F9)', shortcut: 'F9' },
  { name: 'POLAR', aliases: ['POLARTRACKING'], label: 'Toggle Polar', category: 'settings', description: 'Toggle Polar angle tracking (F10)', shortcut: 'F10' },
  { name: 'OSNAP', aliases: ['OS'], label: 'Toggle OSNAP', category: 'settings', description: 'Toggle Object Snap (F3)', shortcut: 'F3' },
  { name: 'OTRACK', aliases: ['AUTOSNAP'], label: 'Toggle OTrack', category: 'settings', description: 'Toggle Object Snap Tracking (F11)', shortcut: 'F11' },
  { name: 'DYNMODE', aliases: ['DYN'], label: 'Toggle Dynamic Input', category: 'settings', description: 'Toggle Dynamic Input HUD (F12)', shortcut: 'F12' },
  { name: 'LWT', aliases: ['LWEIGHT', 'LWDISPLAY'], label: 'Toggle Lineweight', category: 'settings', description: 'Toggle true lineweight display' },

  // v4.0 COMMUNITY & INDUSTRY FEATURE SUITE (FR-001 – FR-046)
  { name: 'SYMOFFSET', aliases: ['SO', 'OFFSET2'], label: 'Two-Side Offset', category: 'modify', description: 'Offset geometry symmetrically to both sides with optional line/arc end caps (FR-001)' },
  { name: 'MIDLINE', aliases: ['MLN'], label: 'Mid-Line', category: 'draw', description: 'Draw a line symmetrically outward from its midpoint (FR-002)' },
  { name: 'SLOT', aliases: ['SLT'], label: 'Slot', category: 'draw', description: 'Draw parametric straight or curved slot profile (FR-004)' },
  { name: 'SLOTEQUAL', aliases: ['SLTEQ'], label: 'Equal Slots', category: 'modify', description: 'Equalize width across multiple selected slots (FR-004)' },
  { name: 'PURE2D', aliases: ['Z0'], label: 'Keep 2D', category: 'express', description: 'Flatten this drawing once (Enter) or also flatten future DXF/DWG imports?' },
  { name: 'RESTORECORNER', aliases: ['UNFILLET'], label: 'Restore Corner', category: 'modify', description: 'Remove smart fillet/chamfer and extend lines back to original corner (FR-006)' },
  { name: 'FILLETRAD', aliases: ['FRAD'], label: 'Fillet Radius', category: 'modify', description: 'Set the radius of the next FILLET, or change the radius of one fillet arc' },
  { name: 'MSTRETCH', aliases: ['MST'], label: 'Multi-Stretch', category: 'modify', description: 'Stretch vertices across multiple disjoint crossing windows at once (FR-007)' },
  { name: 'ARRAYEDIT', aliases: ['AE'], label: 'Edit Array', category: 'modify', description: 'Live-update rows, columns, spacing, or count of an associative array (FR-011)' },
  { name: 'PERSISTSEL', aliases: ['PSEL'], label: 'Persistent Selection', category: 'settings', description: 'Turn on or off: objects stay selected after Move, Scale and similar commands (also in Settings)' },
  { name: 'SELLAYER', aliases: ['SL'], label: 'Select by Layer', category: 'view', description: 'Select every visible object on the layer of a clicked object (or a chosen layer)' },
  { name: 'SELOPENCRV', aliases: ['SOPEN'], label: 'Select Open Curves', category: 'view', description: 'Select all open curves/polylines in the drawing (FR-009)' },
  { name: 'SELCLOSED', aliases: ['SCLOSED'], label: 'Select Closed Shapes', category: 'view', description: 'Select all closed loops/contours in the drawing (FR-009)' },
  { name: 'SELDUPLICATES', aliases: ['SDUP'], label: 'Select Duplicates', category: 'view', description: 'Select duplicate overlapping geometry (FR-009)' },
  { name: 'SELZERO', aliases: ['SZERO'], label: 'Select Zero-Length', category: 'view', description: 'Select degenerate zero-length entities (FR-009)' },
  { name: 'GEOMDOCTOR', aliases: ['GDOC', 'DOCTOR'], label: 'Geometry Doctor', category: 'express', description: 'CNC step 1 — use first, on imported or hand-drawn parts: joins loose lines into closed outlines, closes tiny gaps, removes duplicate & zero-length lines; previews before Apply, on the selection or the whole drawing (FR-010)' },
  { name: 'GRANULARUNDO', aliases: ['GUNDO'], label: 'Granular Undo', category: 'settings', description: 'Turn on or off: Undo changes only the drawing and keeps view, current layer and object snap (also in Settings)' },
  { name: 'HPGAPTOL', aliases: ['GAPTOL'], label: 'Hatch Gap Tolerance', category: 'settings', description: 'Configure boundary gap tolerance for gap-tolerant HATCH (FR-014)' },
  { name: 'HATCHLEAKS', aliases: ['LEAKS'], label: 'Hatch Leak Check', category: 'inquiry', description: 'Diagnose open boundary endpoints preventing closed hatching (FR-014)' },
  { name: 'SECTIONSTYLE', aliases: ['SSTYLE'], label: 'Section & Graphic Styles', category: 'settings', description: 'Manage named graphic/section styles and custom .PAT hatch patterns (FR-015)' },
  { name: 'DOFCHECK', aliases: ['DOF'], label: 'Parametric DOF Check', category: 'inquiry', description: 'Analyze 2D parametric degrees of freedom and constraint conflicts (FR-019)' },
  { name: 'DIMAUTOSPACE', aliases: ['DAS'], label: 'Auto-Space Dimensions', category: 'annotate', description: 'Automatically resolve overlapping dimension text and lines (FR-020)' },
  { name: 'TCOUNT', aliases: ['RENUMBER'], label: 'Auto-Number Objects', category: 'annotate', description: 'Sequentially number or renumber text, leaders, and visible block attributes (Before, After, or Replace existing text)' },
  { name: 'WORKSHEET', aliases: ['WS'], label: 'Live Worksheet', category: 'annotate', description: 'Insert or refresh bidirectional live CAD worksheet table (FR-022)' },
  { name: 'STROKEFONT', aliases: ['SHX', 'LFF'], label: 'Stroke Font Explode', category: 'annotate', description: 'Convert selected text to single-line CNC engraving strokes (FR-023)' },
  { name: 'UNITSWITCH', aliases: ['USW'], label: 'Switch Metric/Imperial', category: 'settings', description: 'Convert drawing units seamlessly between mm/cm/m/in/ft with optional rescaling (FR-024)' },
  { name: 'DYNBLOCKEDITOR', aliases: ['DBEDIT'], label: 'Dynamic Block Grips', category: 'blocks', description: 'Add stretch, flip or rotate grips to a block by clicking on it (FR-025/026)' },
  { name: 'RENAMEANONBLOCKS', aliases: ['RENANON'], label: 'Name Anonymous Blocks', category: 'blocks', description: 'Preview *U... anonymous blocks and give them readable names (FR-027)' },
  { name: 'RENAME', aliases: ['REN'], label: 'Rename', category: 'blocks', description: 'Give a block, layer, text style or dimension style a new name; everything that uses it follows' },
  { name: 'FINDBLOCKS', aliases: [], label: 'Find Blocks', category: 'blocks', description: 'Select one copy of repeated geometry; every exact copy (moved or rotated) becomes an insert of one new block' },
  { name: 'DWGOUTMODERN', aliases: ['DWG2018'], label: 'Modern DWG Export', category: 'file', description: 'Export R2000 (AC1015) with companion DXF. For a 2018 copy use Save As on Windows with a local CAD Core Console.' },
  { name: 'SVGIMPORT', aliases: ['SVGIN'], label: 'Import SVG', category: 'file', description: 'Import vector .svg files directly into editable CAD geometry (FR-031)' },
  { name: 'AIIMPORT', aliases: ['AIIN', 'ILLUSTRATOR'], label: 'Illustrator Import (.ai)', category: 'file', description: 'Import Adobe Illustrator (.ai) vector artwork with layers, smooth circles/arcs & curves into editable 2D CAD geometry' },
  { name: 'AILASER', aliases: ['AILASERSTUDIO', 'AITOLASER', 'LASERAI', 'AI2LASER'], label: 'Laser Studio', category: 'express', description: 'Automatically transform complex Adobe Illustrator (.ai), SVG or PDF files into 100% laser-cut-ready multi-layer DXF/SVG (CUT / SCORE / ENGRAVE) with gap closing, overlap union, stencil bridges & smooth arc fitting' },
  { name: 'LASERHEAL', aliases: [], label: 'Laser-Heal', category: 'express', description: 'Preview: open Laser Studio with the kerf-based Laser-Heal action plan — dust, gaps, micro-holes, double cuts, sharp corners, curves, thin slits & stencil bridges, then Apply plan to drawing (one Undo step)' },
  { name: 'CALIBRATE', aliases: ['CAL2P', 'POWERSCALE'], label: 'Calibrate Scale', category: 'modify', description: 'Scale imported PDF/image/selection to exact true distance between 2 picked points (FR-032)' },
  { name: 'SIMPLIFYCURVES', aliases: ['FITARCS'], label: 'Simplify Curves', category: 'modify', description: 'Simplify micro-segmented curves and fit clean circular arcs (FR-032)' },
  { name: 'SAVEGIT', aliases: ['F2DGIT'], label: 'Save Canonical .f2d', category: 'file', description: 'Save deterministic sorted .f2d file for minimal Git diffs (FR-033)' },
  { name: 'KERFCOMP', aliases: ['KERF'], label: 'Kerf Offset', category: 'express', description: 'CNC step 3 — after dog-bones, before G-code: writes kerf toolpaths on layer CAM_KERF (outer outlines +½ kerf, holes −½ kerf; for a router the kerf is the bit diameter) so parts come out true to size (FR-037)' },
  { name: 'NEST', aliases: ['NESTING'], label: '2D Sheet Nesting', category: 'express', description: 'True-shape multi-sheet 2D nesting for minimal material waste (FR-038)' },
  { name: 'NESTREMNANT', aliases: ['NESTREM', 'REMNANT'], label: 'Nest on Remnant', category: 'express', description: 'Pick a closed outline on the canvas (a leftover plate, L-shaped offcut or sheet with holes) and nest parts inside it with margin, kerf and rotation' },
  { name: 'ENGRAVETEXT', aliases: ['ENGRAVE', 'ENGRAVENAME'], label: 'Engrave File Name', category: 'express', description: 'Engrave the file name or free text inside the part on an engraving layer / pen — open drawing or a batch of 100+ DXF files with before/after review' },
  { name: 'UNFOLD', aliases: ['UDFOLD', 'PLADEUDFOLDNING', 'AFVIKLING', 'BUKKETILLÆG', 'FLATPATTERN'], label: 'Unfold sheet', category: 'express', description: 'Flat pattern with bend lines' },
  { name: 'FINGERBOX', aliases: ['BOX', 'BOXGEN', 'LASERBOX'], label: 'Finger-Joint Box', category: 'express', description: 'Generate the 5 or 6 plates of a finger-joint box for laser/CNC from inside or outside size, material thickness, kerf and finger width, then place them on the canvas' },
  { name: 'LASERCLEAN', aliases: ['DXFCLEAN', 'LASERPREP'], label: 'DXF Laser Cleanup', category: 'express', description: 'Clean DXF/DWG files for laser cutting (title block, text, dimensions, bend lines, countersinks, threads…), one drawing or a batch of 100+ files with before/after review' },
  { name: 'DOGBONE', aliases: ['TBONE'], label: 'Dog-Bone / T-Bone', category: 'express', description: 'CNC step 2 — router only, after Geometry Doctor: adds round bit-size reliefs to inside corners so square tabs and slots fit; auto picks pocket corners vs. outline inside corners (FR-039)' },
  { name: 'GCODEOUT', aliases: ['GCODE', 'CAM'], label: 'CNC / CAM Studio', category: 'file', description: 'CNC step 4 — last: guided CNC / CAM Studio (clean → dog-bones → kerf → G-code); simulate and export router G-code with G2/G3 arcs, passes, feed/spindle and holding tabs (FR-040)' },
  { name: 'CUTLIST', aliases: ['CLIST'], label: 'Cut List', category: 'inquiry', description: 'Before buying or cutting material: place a cut list table (part name, material, thickness, size, grain, qty, holes, area) on the canvas — holes count inside their panel (FR-041)' },
  { name: 'WALLOPENING', aliases: ['WOPEN'], label: 'Smart Wall Opening', category: 'blocks', description: 'Align door/window block to MLINE wall and cut automatic opening (FR-042)' },
  { name: 'ROOMTAG', aliases: ['RTAG'], label: 'Room Area Tag', category: 'annotate', description: 'Click inside a room to show its name and area.' },
  { name: 'SHAREVIEWER', aliases: ['SHAREHTML'], label: 'Share for Review', category: 'file', description: 'Save an offline HTML page your client can open in any browser to draw and comment on the drawing' },
  { name: 'IMPORTREDLINES', aliases: ['REDLINES'], label: 'Import Markups', category: 'file', description: 'Bring a client\'s saved comments (.json from Share for Review) back in as a review layer' },
  { name: 'WIRECONNECT', aliases: ['WIRE'], label: 'Smart Wire Connect', category: 'draw', description: 'Connect electrical block pins with auto-rerouting orthogonal wire (FR-044)' },
  { name: 'AUTOWIRENUM', aliases: ['WNUM'], label: 'Auto Wire Number', category: 'annotate', description: 'Auto-number electrical wire nets and generate cross-reference report (FR-044)' },
  { name: 'WIREREPORT', aliases: ['WREP'], label: 'Electrical Wire Report', category: 'inquiry', description: 'Generate electrical net/pin cross-reference table & CSV report (FR-044)' },
  { name: 'VPLAYER', aliases: ['VPL'], label: 'Viewport Layer Override', category: 'layers', description: 'Override layer color, visibility, or lineweight per Paper Space viewport (FR-029)' },
  { name: 'JSRUN', aliases: ['JSPLUGIN'], label: 'JS Plugin Console', category: 'express', description: 'Run sandboxed JavaScript CAD macros and plugins (FR-045)' },
  { name: 'PREEXPORTAUDIT', aliases: ['PREFLIGHT'], label: 'Pre-Export Check', category: 'inquiry', description: 'Check the drawing before sending or exporting: errors, zero-length objects, height (Z), loose ends, overlapping dimensions — select and fix each finding' },

  // v4.1 / v5.0 COMPETITOR-GAP FEATURE SUITE (GAP-01 – GAP-15)
  { name: 'IMAGETRACE', aliases: ['TRACEBITMAP', 'VECTORIZE'], label: 'Image Tracer', category: 'express', description: 'Trace attached raster blueprint image into closed vector CAD polylines (GAP-01)' },
  { name: 'TILEDPLOT', aliases: ['POSTERPLOT'], label: '1:1 Tiled Plot', category: 'file', description: 'Print full-scale 1:1 drawing tiled across multiple A4/A3/Letter PDF sheets with crop marks (GAP-02)' },
  { name: 'IMPORTPOINTS', aliases: ['ASCIMPORT', 'CSVPOINTS'], label: 'Import ASCII Points', category: 'file', description: 'Import survey/coordinate CSV or TXT points as POINT, PLINE, or labeled points (GAP-04)' },
  { name: 'LANGUAGE', aliases: ['LANG', 'I18N'], label: 'UI Language', category: 'settings', description: 'Switch the application UI language to the next of the 13 languages while keeping CAD commands active (GAP-06)' },
  { name: 'ISOLINK', aliases: ['LINKEDISO', 'ISOVIEWLINK'], label: 'Linked Iso View', category: 'modify', description: 'Linked iso view: like ISOPROJECT, but the view updates itself in the same undo step when the originals change.' },
  { name: 'ISOPROJECT', aliases: ['ISOPROJ', 'PROJ2D'], label: 'Iso Projection', category: 'modify', description: 'Project 2D geometry into Isometric, Dimetric, Cabinet, Cavalier, or Cylinder view preserving arcs as ellipses (GAP-10)' },
  { name: 'DATALINK', aliases: ['XLSXLINK'], label: 'CSV / Excel Data Link', category: 'annotate', description: 'Link and refresh external .csv, .tsv, or .xlsx spreadsheets directly into CAD tables (GAP-11)' },
  { name: 'STDPART', aliases: ['ISOFASTENER', 'TOOLBOX'], label: 'Standard parts, gears and steel sections', category: 'blocks', description: 'Standard parts, gears and steel sections' },
  { name: 'GEAR', aliases: ['SPURGEAR'], label: 'Involute Spur Gear', category: 'blocks', description: 'Insert parametric DIN 867 involute spur gear with bore & keyway (GAP-14)' },
];

/**
 * Name/alias → command. When a Core command and a Preview command share a name or alias, Core wins, in any catalog
 * order, so turning Preview on or off never changes what a Core shortcut opens.
 */
export function buildCommandAliasMap(
  catalog: readonly Pick<CommandMeta, 'name' | 'aliases'>[],
  isCore: (name: string) => boolean,
): Map<string, string> {
  const map = new Map<string, string>();
  const put = (token: string, name: string) => {
    const key = token.toUpperCase();
    const prev = map.get(key);
    if (prev && prev !== name && isCore(prev) && !isCore(name)) return;
    map.set(key, name);
  };
  for (const cmd of catalog) {
    put(cmd.name, cmd.name);
    for (const a of cmd.aliases) put(a, cmd.name);
  }
  return map;
}

const ALIAS_MAP = buildCommandAliasMap(COMMAND_CATALOG, (name) => isCommandVisibleInUi(name, false));

export function resolveCommandName(input: string, customAliases?: Record<string, string>): string | null {
  const raw = input.trim().toUpperCase();
  if (!raw) return null;
  // Strip AutoCAD transparent (`'`), international (`_`), built-in (`.`), and command-line (`-`) prefixes (e.g. `'_.ZOOM`, `-LAYER`)
  const key = raw.replace(/^'+/, '').replace(/^[_.-]+/, '');
  if (!key) return null;
  // A "." prefix (".LINE", "_.LINE") forces the built-in command, so user shortcuts are skipped.
  const forcedBuiltin = /^'*_?\./.test(raw);
  if (customAliases && !forcedBuiltin) {
    const mapped = customAliases[raw] ?? customAliases[key];
    if (mapped) return resolveCommandName(mapped);
  }
  if (ALIAS_MAP.has(key)) return ALIAS_MAP.get(key)!;
  if (key === 'ZE' || key === 'ZA' || key === 'ZW') return key;
  if (key === 'LTSCALE' || key === 'LTS' || key === 'SETVAR') return 'UNITS';
  const parts = key.split(/\s+/);
  // GROUP with a name: `GROUP Sofa`, `G Living room` (gruppe-navn-01). The name may have spaces.
  if (parts.length >= 2 && ALIAS_MAP.get(parts[0]) === 'GROUP') return 'GROUP';
  if (parts.length >= 2 && parts.length <= 3) {
    const first =
      ALIAS_MAP.get(parts[0]) ??
      (!forcedBuiltin && customAliases?.[parts[0]] ? resolveCommandName(customAliases[parts[0]]) : null);
    // Accept interactive inline `UNDO <option> [suboption]` (e.g. `UNDO 2`, `UNDO BE`, `UNDO M`, `UNDO B`, `UNDO C NONE`, `UNDO XYZ`)
    if (parts[0] === 'UNDO' && first === 'UNDO') {
      return 'UNDO';
    }
    if (parts.length === 2) {
      if (first === 'DIMLUNIT' || first === 'UNITSWITCH') return first;
      if (first === 'ZOOM') {
        if (parts[1] === 'E' || parts[1] === 'EXTENTS') return 'ZE';
        if (parts[1] === 'A' || parts[1] === 'ALL') return 'ZA';
        if (parts[1] === 'W' || parts[1] === 'WINDOW') return 'ZW';
        if (/^\d*\.?\d+(?:XP|X)?$/i.test(parts[1])) return 'ZOOM';
        if (/^(P|PREVIOUS|O|OBJECT)$/.test(parts[1])) return 'ZOOM';
      }
      // `DRAWORDER F|B|A|U`: the right-click menu items answer the choice in one go (tastatur-valg-01).
      if (first === 'DRAWORDER' && /^(F|FRONT|B|BACK|A|ABOVE|U|UNDER)$/.test(parts[1])) return 'DRAWORDER';
      if (
        first &&
        (first === 'ORTHO' ||
          first === 'GRID' ||
          first === 'SNAP' ||
          first === 'POLAR' ||
          first === 'OSNAP' ||
          first === 'OTRACK' ||
          first === 'DYNMODE' ||
          first === 'LWT') &&
        /^(ON|OFF|1|0|T|F|TOGGLE)$/i.test(parts[1])
      ) {
        return first;
      }
    }
  }
  return null;
}

// Keep former button names searchable without making them executable CLI aliases.
const NO_PREVIOUS_LABELS: readonly string[] = [];
export function previousCommandLabels(name: string, lang: AppLanguage): readonly string[] {
  if (name !== 'AIIMPORT') return NO_PREVIOUS_LABELS;
  const previous = trUi('AI Import', lang, 'search');
  return previous === 'AI Import' ? [previous] : [previous, 'AI Import'];
}

export function searchCommands(
  query: string,
  limit = 8,
  customAliases?: Record<string, string>,
  lang: AppLanguage = 'en',
): CommandMeta[] {
  const q = query.trim().toUpperCase();
  if (!q) return [];
  const exact: CommandMeta[] = [];
  const starts: CommandMeta[] = [];
  const aliasStarts: CommandMeta[] = [];
  const labels: CommandMeta[] = [];
  const contains: CommandMeta[] = [];
  const addedNames = new Set<string>();

  // Custom aliases take top priority in suggestions
  if (customAliases) {
    for (const [alias, target] of Object.entries(customAliases)) {
      const aUp = alias.toUpperCase();
      const targetMeta = COMMAND_CATALOG.find((c) => c.name === target.toUpperCase());
      if (!targetMeta) continue;
      if (aUp === q) {
        const entry: CommandMeta = { ...targetMeta, aliases: [aUp, ...targetMeta.aliases.filter((x) => x !== aUp)] };
        exact.push(entry);
        addedNames.add(targetMeta.name);
      } else if (aUp.startsWith(q) && !addedNames.has(targetMeta.name)) {
        const entry: CommandMeta = { ...targetMeta, aliases: [aUp, ...targetMeta.aliases.filter((x) => x !== aUp)] };
        starts.push(entry);
        addedNames.add(targetMeta.name);
      }
    }
  }

  for (const cmd of COMMAND_CATALOG) {
    if (addedNames.has(cmd.name)) continue;
    if (cmd.name === q || cmd.aliases.includes(q)) {
      exact.push(cmd);
    } else if (cmd.name.startsWith(q)) {
      starts.push(cmd);
    } else if (cmd.aliases.some(a => a.startsWith(q))) {
      // A partial alias such as POLYLINE should not outrank the name POLYGON.
      aliasStarts.push(cmd);
    } else if (
      trUi(cmd.label, lang, 'cmdLabel').toUpperCase().includes(q) ||
      previousCommandLabels(cmd.name, lang).some(label => label.toUpperCase().includes(q))
    ) {
      labels.push(cmd);
    } else if (cmd.name === 'LINETYPE' && isLinetypeWord(q, lang)) {
      // "stiplet", "dashed", "centerline" … lead to the Linetype choice (stregtype-indgang-01).
      labels.push(cmd);
    } else if (
      cmd.name.includes(q) ||
      cmd.label.toUpperCase().includes(q) ||
      cmd.description.toUpperCase().includes(q)
    ) {
      contains.push(cmd);
    }
  }
  return [...exact, ...starts, ...aliasStarts, ...labels, ...contains].slice(0, limit);
}

export function localizeCommandMeta(meta: CommandMeta, lang: AppLanguage = 'en'): CommandMeta {
  if (lang === 'en') return meta;
  return {
    ...meta,
    label: trUi(meta.label, lang, 'cmdLabel'),
    description: trUi(meta.description, lang, 'cmdDesc'),
  };
}

// Search phrases belong to the guide only. Do not feed a sentence or a fuzzy
// match into the command parser. Only return a known command from the catalog.
const dimensionWords = new Set([
  'MÅL', 'MÅLET', 'MÅLSÆT', 'MÅLSÆTTER', 'MÅLSÆTNING', 'MÅLSÆTNINGEN', 'MÅLLINJE', 'MÅLLINJEN',
  'DIM', 'DIMENSION', 'DIMENSIONS', 'DIMENSIONING', 'MEASUREMENT', 'MEASUREMENTS',
]);
const directionWords = new Set([
  'VANDRET', 'VANDRETTE', 'LODRET', 'LODRETTE', 'HORISONTAL', 'HORISONTALT', 'VERTIKAL', 'VERTIKALT',
  'HORIZONTAL', 'HORIZONTALLY', 'VERTICAL', 'VERTICALLY', 'LINEÆR', 'LINEÆRT', 'LINEÆRE', 'LINEAR',
]);
const guideFillers = new Set((
  'VIS MIG HVORDAN KAN JEG VIL GERNE DU HJÆLP MED AT HVOR ER FIND KNAPPEN TIL PÅ PEG LAV LAVER TEGN TEGNER ' +
  'ET EN DEN DET DE SÆT SÆTTE SÆTTER INDSÆT INDSÆTTE INDSÆTTER PLACER PLACERER BRUG BRUGER MAN FOR ' +
  'SHOW ME HOW DO CAN I WANT TO PLEASE HELP WITH WHERE IS FIND THE BUTTON FOR A AN PLACE PUT ' +
  'DRAW MAKE ADD CREATE INSERT USE TOOL COMMAND'
).split(' '));

// Keep translated terms local to the guide so they cannot become executable CLI aliases.
// Uppercasing folds both German Maß and Mass to MASS.
const localDimensions: Partial<Record<AppLanguage, RegExp>> = {
  de: /^(?:(?:HORIZONTAL|VERTIKAL|WAAGERECHT|SENKRECHT|LINEAR)(?:E|ES|EN)? )?(?:MASS|BEMASSUNG|LINEARBEMASSUNG|MASSLINIE|BEMASSEN)$/,
  es: /^(?:COTA|ACOTACIÓN) (?:HORIZONTAL|VERTICAL|LINEAL)$/,
  fr: /^(?:COTE|COTATION) (?:HORIZONTALE|VERTICALE|LINÉAIRE)$/,
  it: /^(?:QUOTA|QUOTATURA) (?:ORIZZONTALE|VERTICALE|LINEARE)$/,
  nl: /^(?:HORIZONTALE|VERTICALE|LINEAIRE) (?:MAAT|MAATVOERING)$/,
  no: /^(?:VANNRETT|LODDRETT|HORISONTAL|VERTIKAL|LINEÆR) (?:MÅL|MÅLSETTING)$/,
  pl: /^WYMIAR (?:POZIOMY|PIONOWY|LINIOWY)$/,
  pt: /^(?:COTA|COTAGEM) (?:HORIZONTAL|VERTICAL|LINEAR)$/,
  sv: /^(?:VÅGRÄTT|LODRÄTT|HORISONTELLT|VERTIKALT|LINJÄRT) MÅTT$/,
  // Turkish keyboards type dotted İ; plain uppercasing of "dikey" gives I.
  tr: /^(?:(?:YATAY|D[İI]KEY|DOĞRUSAL) )?ÖLÇÜ(?:LEND[İI]RME)?$/,
  zh: /^(?:(?:水平|垂直|线性) ?(?:尺寸)?|尺寸)标注$/,
};
const germanGuideFillers = new Set('ZEIG ZEIGE MIR BITTE WIE KANN ICH EIN EINE EINEN DEN DIE DAS MACHE SETZE ERSTELLE ZEICHNE FÜR AUF SCHALTFLÄCHE'.split(' '));

export function resolveGuideCommand(input: string, lang: AppLanguage): string | null {
  const key = input.trim().toUpperCase();
  if (!key) return null;
  const name = resolveCommandName(key);
  if (name && COMMAND_CATALOG.some(c => c.name === name)) return name;
  const words = key.replace(/^POINT TO /, '').match(/[\p{L}\d]+/gu)?.filter(word =>
    !guideFillers.has(word) && !(lang === 'de' && germanGuideFillers.has(word))) ?? [];
  if (!words.length) return null;
  const subject = words.join(' ');
  const copy = words.includes('KOPI') || words.includes('COPY');
  if (copy && words.some(word => ['PARALLEL', 'SIDEN', 'BESIDE', 'NEXT', 'ALONGSIDE'].includes(word))) return 'OFFSET';
  const sizeWords = ['WIDE', 'TALL', 'BRED', 'HØJ', 'WIDTH', 'HEIGHT', 'BREDDE', 'HØJDE'];
  if (words.some(word => sizeWords.includes(word)) && words.every(word => sizeWords.includes(word) ||
    ['OF', 'AF', 'THIS', 'DENNE', 'PART', 'OBJECT', 'EMNET', 'EMNE', 'DEL', 'DELEN', 'OBJEKT'].includes(word))) return 'DIMLINEAR';
  if (subject === trUi('Dim', lang).toUpperCase().replace(/\.$/, '') || localDimensions[lang]?.test(subject)) return 'DIMLINEAR';
  const directed = words.some(word => directionWords.has(word));
  if (words.some(word => dimensionWords.has(word)) || directed) {
    if (words.every(word => directionWords.has(word) || dimensionWords.has(word)
      || (directed && ['MEASURE', 'DISTANCE', 'AFSTAND', 'MÅLE', 'MÅLER'].includes(word)))) return 'DIMLINEAR';
  }
  const match = COMMAND_CATALOG.find(c => c.name === subject || c.label.toUpperCase() === subject
    || trUi(c.label, lang, 'cmdLabel').toUpperCase() === subject);
  if (match) return match.name;
  return null;
}

export function localizeCommandCatalog(catalog: readonly CommandMeta[], lang: AppLanguage = 'en'): CommandMeta[] {
  if (lang === 'en') return [...catalog];
  return catalog.map((m) => localizeCommandMeta(m, lang));
}
